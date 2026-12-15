//! Release management: revisioned items pinned to a version, approved by
//! named approvers, then released (immutable) and eventually made obsolete.

use super::{audit, load_doc, require, Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::store::releases::{self, item_key, NewRelease, Release, ReleaseItem, RevisionEntry};
use crate::store::{access, notify, vcs};
use crate::util::validate_name;
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeSet;

const MAX_ITEMS: usize = 500;

#[derive(Deserialize)]
pub struct ListQ {
    /// pending | approved | released | rejected | obsolete
    pub state: Option<String>,
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Q(q): Q<ListQ>,
) -> ApiResult<Json<Vec<Release>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(
        st.db
            .call(move |c| releases::list(c, &id, q.state.as_deref()))
            .await?,
    ))
}

pub async fn get(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, rid)): Path<(String, String)>,
) -> ApiResult<Json<Release>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(
        st.db.call(move |c| releases::get(c, &id, &rid)).await?,
    ))
}

#[derive(Deserialize)]
pub struct RevisionsQ {
    pub tab_id: Option<String>,
    pub part_id: Option<String>,
}

pub async fn revisions(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Q(q): Q<RevisionsQ>,
) -> ApiResult<Json<Vec<RevisionEntry>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(
        st.db
            .call(move |c| releases::history(c, &id, q.tab_id.as_deref(), q.part_id.as_deref()))
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct ItemReq {
    pub tab_id: String,
    pub part_id: Option<String>,
    pub part_number: Option<String>,
    /// Default: the next letter revision for this item.
    pub revision: Option<String>,
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub version_id: String,
    pub items: Vec<ItemReq>,
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub approvers: Vec<String>,
    /// Release as soon as everyone approved (default true); otherwise the
    /// release waits in `approved` for `POST …/release`.
    pub auto_release: Option<bool>,
}

fn check_text(what: &str, s: &str, max: usize) -> ApiResult<String> {
    let t = s.trim();
    if t.chars().count() > max {
        return Err(ApiError::bad(format!(
            "{what} must be at most {max} characters"
        )));
    }
    Ok(t.to_string())
}

fn check_revision(r: &str) -> ApiResult<String> {
    let r = r.trim().to_string();
    let ok = !r.is_empty()
        && r.len() <= 20
        && r.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if ok {
        Ok(r)
    } else {
        Err(ApiError::bad(
            "revision must be 1–20 letters, digits, '.', '-' or '_'",
        ))
    }
}

/// Notify `users` (except the actor) about a release event.
fn notify_all(
    c: &Connection,
    users: &[String],
    kind: &str,
    actor: &str,
    r: &Release,
    doc_name: &str,
    comment: Option<&str>,
) -> ApiResult<()> {
    let data = json!({
        "release_id": r.id, "title": r.title, "document_name": doc_name,
        "state": r.state, "comment": comment,
        "revisions": r.items.iter().map(|i| json!({ "item_key": i.item_key, "revision": i.revision })).collect::<Vec<_>>(),
    });
    let mut seen = BTreeSet::new();
    for u in users {
        if seen.insert(u.as_str()) {
            notify::create(c, u, kind, Some(actor), Some(&r.document_id), &data)?;
        }
    }
    Ok(())
}

fn approver_ids(r: &Release) -> Vec<String> {
    r.approvers.iter().map(|a| a.user.id.clone()).collect()
}

/// Everyone involved: the author and every approver.
fn participants(r: &Release) -> Vec<String> {
    let mut v = vec![r.created_by.id.clone()];
    v.extend(approver_ids(r));
    v
}

pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<CreateReq>,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to create releases")?;
    let title = validate_name("title", &req.title, 300)?;
    let notes = check_text("notes", &req.notes, 20_000)?;
    if req.items.is_empty() {
        return Err(ApiError::bad("a release needs at least one item"));
    }
    if req.items.len() > MAX_ITEMS {
        return Err(ApiError::bad(format!(
            "at most {MAX_ITEMS} items per release"
        )));
    }
    let auto_release = req.auto_release.unwrap_or(true);
    // R7-I: the DFM release gate, run here on the released version itself.
    let dfm_report = {
        let (did, vid) = (id.clone(), req.version_id.clone());
        let pinned = st
            .db
            .call(move |c| {
                let v = vcs::get_version(c, &did, &vid)?;
                vcs::doc_at(c, &v.branch_id, v.seq)
            })
            .await?;
        let tabs: Vec<String> = req
            .items
            .iter()
            .map(|i| i.tab_id.trim().to_string())
            .collect();
        super::dfm::gate(&st, ctx.uid(), &pinned, &tabs).await?
    };
    if dfm_report["blocks"] == true {
        return Err(ApiError::conflict(format!(
            "manufacturability: {} error{} block this release (the document's DFM gate is set to block). Fix them or waive them in the Manufacturability panel, or set the gate to warn.",
            dfm_report["errors"], if dfm_report["errors"] == 1 { "" } else { "s" }
        )));
    }
    let (did, uid, doc_name) = (id.clone(), ctx.user.id.clone(), info.name.clone());
    let release = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let version = vcs::get_version(&tx, &did, &req.version_id)?;
            let pinned = vcs::doc_at(&tx, &version.branch_id, version.seq)?;
            let mut keys = BTreeSet::new();
            let mut items = Vec::with_capacity(req.items.len());
            for it in &req.items {
                let tab_id = it.tab_id.trim().to_string();
                if !pinned.tabs.contains_key(&tab_id) {
                    return Err(ApiError::bad(format!(
                        "tab {tab_id} does not exist in version {}",
                        version.name
                    )));
                }
                let part_id = it
                    .part_id
                    .as_deref()
                    .map(|p| check_text("part_id", p, 200))
                    .transpose()?
                    .filter(|p| !p.is_empty());
                let part_number = it
                    .part_number
                    .as_deref()
                    .map(|p| check_text("part_number", p, 200))
                    .transpose()?
                    .filter(|p| !p.is_empty());
                let key = item_key(&tab_id, part_id.as_deref());
                if !keys.insert(key.clone()) {
                    return Err(ApiError::bad(format!("item {key} is listed twice")));
                }
                let revision = match &it.revision {
                    Some(r) => {
                        let r = check_revision(r)?;
                        if releases::used_revisions(&tx, &did, &key)?.contains(&r) {
                            return Err(ApiError::conflict(format!(
                                "revision {r} of {key} already exists"
                            )));
                        }
                        r
                    }
                    None => releases::next_revision(&tx, &did, &key)?,
                };
                items.push(ReleaseItem {
                    item_key: key,
                    tab_id,
                    part_id,
                    part_number,
                    revision,
                });
            }
            let mut approvers = Vec::new();
            for a in &req.approvers {
                if a == &uid {
                    return Err(ApiError::bad("the author cannot approve their own release"));
                }
                if approvers.contains(a) {
                    continue;
                }
                let can = access::document(&tx, a, &did)?.is_some_and(|x| x.can_comment());
                if !can {
                    return Err(ApiError::bad(format!(
                        "approver {a} does not have commenter access to this document"
                    )));
                }
                approvers.push(a.clone());
            }
            let effective_auto_release = auto_release || approvers.is_empty();
            let rid = releases::create(
                &tx,
                NewRelease {
                    doc_id: &did,
                    version_id: &version.id,
                    title: &title,
                    notes: &notes,
                    auto_release: effective_auto_release,
                    created_by: &uid,
                    items: &items,
                    approvers: &approvers,
                },
            )?;
            // Nobody to wait for: approved and released at once.
            if approvers.is_empty() {
                releases::transition(&tx, &rid, "pending", "approved", &uid)?;
                releases::transition(&tx, &rid, "approved", "released", &uid)?;
            }
            let r = releases::get(&tx, &did, &rid)?;
            notify_all(
                &tx,
                &approvers,
                "release_approval_requested",
                &uid,
                &r,
                &doc_name,
                None,
            )?;
            tx.commit()?;
            Ok(r)
        })
        .await?;
    // R7-I: the report goes with the release, as an attachment in the document's blob store.
    let dfm = if dfm_report.is_null() {
        serde_json::Value::Null
    } else {
        let (did, uid, name) = (
            id.clone(),
            ctx.user.id.clone(),
            format!(
                "DFM report {} {}.json",
                release.id,
                release.title.replace(['/', '\\'], "-")
            ),
        );
        let bytes = serde_json::to_vec_pretty(
            &json!({ "release": release.id, "version": release.version_id, "report": dfm_report }),
        )
        .unwrap_or_default();
        let (blob, _) = st
            .db
            .call(move |c| crate::store::blobs::put(c, &did, &name, &bytes, &uid))
            .await?;
        json!({ "errors": dfm_report["errors"], "warnings": dfm_report["warnings"], "waived": dfm_report["waived"], "report": { "hash": blob.hash, "name": blob.name } })
    };
    crate::webhooks::document_event(
        &st,
        &info.org_id,
        &id,
        &info.name,
        &ctx.user,
        "release.state_changed",
        json!({ "release": release, "previous_state": null, "state": release.state }),
    )
    .await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "release.create",
        "document",
        Some(id),
        &ctx.ip,
        json!({
            "release_id": release.id, "version_id": release.version_id, "state": release.state,
            "items": release.items, "approvers": approver_ids(&release), "dfm": dfm,
        }),
    )
    .await?;
    let mut out = serde_json::to_value(&release).map_err(|e| ApiError::Internal(e.to_string()))?;
    if !dfm.is_null() {
        out["dfm"] = dfm;
    }
    Ok((StatusCode::CREATED, Json(out)))
}

#[derive(Deserialize, Default)]
pub struct CommentReq {
    pub comment: Option<String>,
}

fn comment_of(body: Option<Json<CommentReq>>) -> ApiResult<Option<String>> {
    body.and_then(|b| b.0.comment)
        .map(|c| check_text("comment", &c, 5000))
        .transpose()
        .map(|c| c.filter(|c| !c.is_empty()))
}

pub async fn approve(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    body: Option<Json<CommentReq>>,
) -> ApiResult<Json<Release>> {
    let comment = comment_of(body)?;
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_comment(), "commenter role required to approve")?;
    let (did, uid, doc_name) = (id.clone(), ctx.user.id.clone(), info.name.clone());
    let c2 = comment.clone();
    let (release, completed) = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let r = releases::get(&tx, &did, &rid)?;
            if !r.approvers.iter().any(|a| a.user.id == uid) {
                return Err(ApiError::forbidden(
                    "only the release's approvers can approve it",
                ));
            }
            if r.state != "pending" {
                return Err(ApiError::conflict(format!("release is {}", r.state)));
            }
            releases::set_approver_state(&tx, &r.id, &uid, "approved", c2.as_deref())?;
            let r = releases::get(&tx, &did, &r.id)?;
            let all = r.approvers.iter().all(|a| a.state == "approved");
            notify_all(
                &tx,
                std::slice::from_ref(&r.created_by.id),
                "release_approved",
                &uid,
                &r,
                &doc_name,
                c2.as_deref(),
            )?;
            if all {
                releases::transition(&tx, &r.id, "pending", "approved", &uid)?;
                if r.auto_release {
                    releases::transition(&tx, &r.id, "approved", "released", &uid)?;
                    let done = releases::get(&tx, &did, &r.id)?;
                    notify_all(
                        &tx,
                        &participants(&done),
                        "release_released",
                        &uid,
                        &done,
                        &doc_name,
                        None,
                    )?;
                }
            }
            let r = releases::get(&tx, &did, &r.id)?;
            tx.commit()?;
            Ok((r, all))
        })
        .await?;
    audit(
        &st,
        Some(info.org_id.clone()),
        Some(ctx.user.id.clone()),
        "release.approve",
        "document",
        Some(id.clone()),
        &ctx.ip,
        json!({ "release_id": release.id, "comment": comment, "state": release.state }),
    )
    .await?;
    if completed {
        state_changed(&st, &info, &ctx, &release, "pending").await;
    }
    if completed && release.state == "released" {
        audit_released(&st, &ctx, &info.org_id, &id, &release).await?;
    }
    Ok(Json(release))
}

/// The `release.state_changed` webhook event.
async fn state_changed(
    st: &AppState,
    info: &crate::store::docs::DocInfo,
    ctx: &Ctx,
    r: &Release,
    previous: &str,
) {
    crate::webhooks::document_event(
        st,
        &info.org_id,
        &info.id,
        &info.name,
        &ctx.user,
        "release.state_changed",
        json!({ "release": r, "previous_state": previous, "state": r.state }),
    )
    .await;
}

async fn audit_released(
    st: &AppState,
    ctx: &Ctx,
    org_id: &str,
    doc_id: &str,
    r: &Release,
) -> ApiResult<()> {
    audit(
        st,
        Some(org_id.to_string()),
        Some(ctx.user.id.clone()),
        "release.release",
        "document",
        Some(doc_id.to_string()),
        &ctx.ip,
        json!({
            "release_id": r.id, "version_id": r.version_id,
            "revisions": r.items.iter().map(|i| json!({ "item_key": i.item_key, "revision": i.revision })).collect::<Vec<_>>(),
        }),
    )
    .await?;
    Ok(())
}

#[derive(Deserialize)]
pub struct RejectReq {
    pub comment: String,
}

pub async fn reject(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    Body(req): Body<RejectReq>,
) -> ApiResult<Json<Release>> {
    let comment = check_text("comment", &req.comment, 5000)?;
    if comment.is_empty() {
        return Err(ApiError::bad("a rejection needs a comment"));
    }
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_comment(), "commenter role required to reject")?;
    let (did, uid, doc_name) = (id.clone(), ctx.user.id.clone(), info.name.clone());
    let c2 = comment.clone();
    let release = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let r = releases::get(&tx, &did, &rid)?;
            if !r.approvers.iter().any(|a| a.user.id == uid) {
                return Err(ApiError::forbidden(
                    "only the release's approvers can reject it",
                ));
            }
            if r.state != "pending" {
                return Err(ApiError::conflict(format!("release is {}", r.state)));
            }
            releases::set_approver_state(&tx, &r.id, &uid, "rejected", Some(&c2))?;
            releases::transition(&tx, &r.id, "pending", "rejected", &uid)?;
            let r = releases::get(&tx, &did, &r.id)?;
            notify_all(
                &tx,
                &participants(&r),
                "release_rejected",
                &uid,
                &r,
                &doc_name,
                Some(&c2),
            )?;
            tx.commit()?;
            Ok(r)
        })
        .await?;
    state_changed(&st, &info, &ctx, &release, "pending").await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "release.reject",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "release_id": release.id, "comment": comment }),
    )
    .await?;
    Ok(Json(release))
}

/// Release an `approved` release created with `auto_release: false`.
pub async fn release(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
) -> ApiResult<Json<Release>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to release")?;
    let (did, uid, doc_name) = (id.clone(), ctx.user.id.clone(), info.name.clone());
    let manage = access.can_manage();
    let release = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let r = releases::get(&tx, &did, &rid)?;
            if r.created_by.id != uid && !manage {
                return Err(ApiError::forbidden(
                    "only the author or a document owner can release",
                ));
            }
            if r.state != "approved" {
                return Err(ApiError::conflict(format!(
                    "only approved releases can be released (this one is {})",
                    r.state
                )));
            }
            releases::transition(&tx, &r.id, "approved", "released", &uid)?;
            let r = releases::get(&tx, &did, &r.id)?;
            notify_all(
                &tx,
                &participants(&r),
                "release_released",
                &uid,
                &r,
                &doc_name,
                None,
            )?;
            tx.commit()?;
            Ok(r)
        })
        .await?;
    state_changed(&st, &info, &ctx, &release, "approved").await;
    audit_released(&st, &ctx, &info.org_id, &id, &release).await?;
    Ok(Json(release))
}

pub async fn obsolete(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    body: Option<Json<CommentReq>>,
) -> ApiResult<Json<Release>> {
    let comment = comment_of(body)?;
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to mark a release obsolete",
    )?;
    let (did, uid, doc_name) = (id.clone(), ctx.user.id.clone(), info.name.clone());
    let c2 = comment.clone();
    let release = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let r = releases::get(&tx, &did, &rid)?;
            if r.state != "released" {
                return Err(ApiError::conflict(format!(
                    "only released revisions can be made obsolete (this one is {})",
                    r.state
                )));
            }
            releases::transition(&tx, &r.id, "released", "obsolete", &uid)?;
            let r = releases::get(&tx, &did, &r.id)?;
            notify_all(
                &tx,
                &participants(&r),
                "release_obsoleted",
                &uid,
                &r,
                &doc_name,
                c2.as_deref(),
            )?;
            tx.commit()?;
            Ok(r)
        })
        .await?;
    state_changed(&st, &info, &ctx, &release, "released").await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "release.obsolete",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "release_id": release.id, "comment": comment }),
    )
    .await?;
    Ok(Json(release))
}
