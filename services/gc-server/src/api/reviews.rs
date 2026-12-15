//! Design reviews: CAD pull requests from a source branch into a target branch.

use super::vc::{branch, perform_merge, preview_merge, MergeResp};
use super::{audit, load_doc, require, Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::store::comments::{self, Anchor, NewComment};
use crate::store::reviews::{self, Review, Verdict};
use crate::store::{access, notify};
use crate::util::validate_name;
use crate::vcs::merge::Resolution;
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex as StdMutex, OnceLock, Weak};
use tokio::sync::Mutex as AsyncMutex;

/// Per-review async mutex serializing merge/close/reopen state transitions so
/// two concurrent requests cannot both run `perform_merge` or race merge vs close.
fn review_lock(rid: &str) -> Arc<AsyncMutex<()>> {
    static LOCKS: OnceLock<StdMutex<HashMap<String, Weak<AsyncMutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| StdMutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|p| p.into_inner());
    if guard.len() > 256 {
        guard.retain(|_, v| v.strong_count() > 0);
    }
    if let Some(existing) = guard.get(rid).and_then(Weak::upgrade) {
        return existing;
    }
    let lock = Arc::new(AsyncMutex::new(()));
    guard.insert(rid.to_string(), Arc::downgrade(&lock));
    lock
}

/// Tell the document's connected clients that a review changed, so an open
/// review page follows verdicts, status changes and edits without
/// reloading. `event`: created | updated | verdict | status.
fn push(st: &AppState, doc_id: &str, event: &str, review: &Review, verdict: Option<&Verdict>) {
    let mut m = json!({ "t": "review", "event": event, "review": review });
    if let Some(v) = verdict {
        m["verdict"] = json!(v);
    }
    st.hub.broadcast_doc(doc_id, &m);
}

#[derive(Deserialize)]
pub struct ListQ {
    /// open | merged | closed
    pub status: Option<String>,
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Q(q): Q<ListQ>,
) -> ApiResult<Json<Vec<Review>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(
        st.db
            .call(move |c| reviews::list(c, &id, q.status.as_deref()))
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub source: String,
    pub target: String,
    #[serde(default)]
    pub reviewers: Vec<String>,
}

pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<CreateReq>,
) -> ApiResult<(StatusCode, Json<Review>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to open a design review",
    )?;
    let title = validate_name("title", &req.title, 300)?;
    let source = branch(&st, &id, &req.source).await?;
    let target = branch(&st, &id, &req.target).await?;
    if source.id == target.id {
        return Err(ApiError::bad("source and target branches must differ"));
    }
    let (did, uid, doc_name) = (id.clone(), ctx.user.id.clone(), info.name.clone());
    let reviewers = req.reviewers.clone();
    let review = st
        .db
        .call(move |c| {
            let mut ok = Vec::new();
            for r in &reviewers {
                if r == &uid {
                    continue;
                }
                if access::document(c, r, &did)?.is_none() {
                    return Err(ApiError::bad(format!(
                        "reviewer {r} does not have access to this document"
                    )));
                }
                ok.push(r.clone());
            }
            let review = reviews::create(
                c,
                &did,
                &source.id,
                &target.id,
                &title,
                &req.description,
                &uid,
                &ok,
            )?;
            for r in &ok {
                notify::create(
                    c,
                    r,
                    "review_requested",
                    Some(&uid),
                    Some(&did),
                    &json!({ "review_id": review.id, "title": review.title, "document_name": doc_name }),
                )?;
            }
            Ok(review)
        })
        .await?;
    push(&st, &id, "created", &review, None);
    crate::webhooks::document_event(
        &st,
        &info.org_id,
        &id,
        &info.name,
        &ctx.user,
        "review.state_changed",
        json!({ "review": review, "previous_status": null, "status": review.status }),
    )
    .await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "review.create",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "review_id": review.id, "source": review.source_branch, "target": review.target_branch }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(review)))
}

#[derive(Serialize)]
pub struct MergeStatus {
    pub clean: bool,
    pub conflicts: usize,
    /// Approval requirement satisfied (target unprotected, or ≥1 approval).
    pub approved: bool,
}

#[derive(Serialize)]
pub struct ReviewDetail {
    #[serde(flatten)]
    pub review: Review,
    /// For open reviews: can it merge cleanly right now?
    pub merge_status: Option<MergeStatus>,
    /// True when an open review's source or target branch has been deleted.
    pub branch_deleted: bool,
    /// Every verdict given, oldest first (`reviewers` has only the latest).
    pub verdicts: Vec<Verdict>,
}

async fn get_review(st: &AppState, doc_id: &str, rid: &str) -> ApiResult<Review> {
    let (d, r) = (doc_id.to_string(), rid.to_string());
    st.db.call(move |c| reviews::get(c, &d, &r)).await
}

pub async fn get(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, rid)): Path<(String, String)>,
) -> ApiResult<Json<ReviewDetail>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (d, r) = (id.clone(), rid.clone());
    let (review, verdicts) = st
        .db
        .call(move |c| Ok((reviews::get(c, &d, &r)?, reviews::verdicts(c, &r)?)))
        .await?;
    let mut merge_status = None;
    let mut branch_deleted = false;
    if review.status == "open" {
        match (
            branch(&st, &id, &review.source_branch_id).await,
            branch(&st, &id, &review.target_branch_id).await,
        ) {
            (Ok(source), Ok(target)) => {
                if let Ok(p) = preview_merge(&st, &id, &source, &target, &BTreeMap::new()).await {
                    merge_status = Some(MergeStatus {
                        clean: p.clean,
                        conflicts: p.conflicts.len(),
                        approved: !target.protected || review.approvals > 0,
                    });
                }
            }
            (Err(ApiError::NotFound(_)), _) | (_, Err(ApiError::NotFound(_))) => {
                branch_deleted = true;
            }
            (Err(e), _) | (_, Err(e)) => return Err(e),
        }
    }
    Ok(Json(ReviewDetail {
        review,
        merge_status,
        branch_deleted,
        verdicts,
    }))
}

#[derive(Deserialize)]
pub struct UpdateReq {
    pub title: Option<String>,
    pub description: Option<String>,
}

pub async fn update(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    Body(req): Body<UpdateReq>,
) -> ApiResult<Json<Review>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let review = get_review(&st, &id, &rid).await?;
    require(
        review.created_by.id == ctx.user.id || access.can_manage(),
        "only the author can edit a design review",
    )?;
    let title = req
        .title
        .as_deref()
        .map(|t| validate_name("title", t, 300))
        .transpose()?;
    let (d, r) = (id.clone(), rid.clone());
    let updated = st
        .db
        .call(move |c| {
            reviews::update(c, &r, title.as_deref(), req.description.as_deref())?;
            reviews::get(c, &d, &r)
        })
        .await?;
    push(&st, &id, "updated", &updated, None);
    Ok(Json(updated))
}

#[derive(Deserialize, Default)]
pub struct VerdictReq {
    /// Optional comment posted on the review thread.
    pub comment: Option<String>,
}

async fn verdict(
    st: AppState,
    ctx: Ctx,
    id: String,
    rid: String,
    body: Option<VerdictReq>,
    state: &'static str,
) -> ApiResult<Json<Review>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_comment(), "commenter role required to review")?;
    let review = get_review(&st, &id, &rid).await?;
    if review.status != "open" {
        return Err(ApiError::conflict(format!("review is {}", review.status)));
    }
    if review.created_by.id == ctx.user.id {
        return Err(ApiError::forbidden(
            "authors cannot review their own design review",
        ));
    }
    let (d, r, uid, author, review_title, doc_name) = (
        id.clone(),
        rid.clone(),
        ctx.user.id.clone(),
        review.created_by.id.clone(),
        review.title.clone(),
        info.name.clone(),
    );
    let comment = body
        .and_then(|b| b.comment)
        .filter(|c| !c.trim().is_empty());
    let (updated, new_comment, given, mention_emails) = st
        .db
        .call(move |c| {
            // The comment first, so the verdict can point at it.
            let mut mention_emails = Vec::new();
            let new_comment = match comment {
                Some(body) => {
                    let cm = comments::create(
                        c,
                        NewComment {
                            doc_id: &d,
                            parent_id: None,
                            author_id: &uid,
                            body: &body,
                            anchor: &Anchor {
                                review_id: Some(r.clone()),
                                ..Default::default()
                            },
                            assignee_id: None,
                            due_date: None,
                        },
                    )?;
                    let mentions = comments::parse_mentions(&body);
                    let _ = super::comments::notify_mentions(
                        c,
                        &d,
                        &uid,
                        &cm,
                        &mentions,
                        &mut mention_emails,
                    )?;
                    Some(cm)
                }
                None => None,
            };
            let given = reviews::add_verdict(
                c,
                &r,
                &uid,
                state,
                new_comment.as_ref().map(|cm| cm.id.as_str()),
            )?;
            let kind = if state == "approved" {
                "review_approved"
            } else {
                "review_changes_requested"
            };
            notify::create(
                c,
                &author,
                kind,
                Some(&uid),
                Some(&d),
                &json!({ "review_id": r, "title": review_title, "document_name": doc_name }),
            )?;
            Ok((reviews::get(c, &d, &r)?, new_comment, given, mention_emails))
        })
        .await?;
    if let Some(cm) = new_comment {
        super::comments::mail_mentions(&st, &mention_emails, &ctx.user.name, &info.name, &cm.body);
        st.hub.broadcast_doc(
            &id,
            &json!({ "t": "comment", "event": "created", "comment": cm }),
        );
    }
    push(&st, &id, "verdict", &updated, Some(&given));
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        if state == "approved" {
            "review.approve"
        } else {
            "review.request_changes"
        },
        "document",
        Some(id),
        &ctx.ip,
        json!({ "review_id": rid }),
    )
    .await?;
    Ok(Json(updated))
}

pub async fn approve(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    body: Option<Json<VerdictReq>>,
) -> ApiResult<Json<Review>> {
    verdict(st, ctx, id, rid, body.map(|b| b.0), "approved").await
}

pub async fn request_changes(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    body: Option<Json<VerdictReq>>,
) -> ApiResult<Json<Review>> {
    verdict(st, ctx, id, rid, body.map(|b| b.0), "changes_requested").await
}

#[derive(Deserialize, Default)]
pub struct MergeReq {
    #[serde(default)]
    pub resolutions: BTreeMap<String, Resolution>,
}

#[derive(Serialize)]
pub struct ReviewMergeResp {
    pub review: Review,
    pub merge: MergeResp,
}

pub async fn merge(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
    body: Option<Json<MergeReq>>,
) -> ApiResult<Json<ReviewMergeResp>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to merge")?;
    let lock = review_lock(&rid);
    let _guard = lock.lock().await;
    let review = get_review(&st, &id, &rid).await?;
    if review.status != "open" {
        return Err(ApiError::conflict(format!("review is {}", review.status)));
    }
    let source = branch(&st, &id, &review.source_branch_id).await?;
    let target = branch(&st, &id, &review.target_branch_id).await?;
    if target.protected && review.approvals == 0 {
        return Err(ApiError::forbidden(format!(
            "branch `{}` is protected: the review needs at least one approval",
            target.name
        )));
    }
    let resolutions = body.map(|b| b.0.resolutions).unwrap_or_default();
    let m = perform_merge(
        &st,
        &ctx,
        &info,
        access,
        &source,
        &target,
        &resolutions,
        Some(&rid),
    )
    .await?;
    let (d, r, uid, author, seq, review_title, doc_name) = (
        id.clone(),
        rid.clone(),
        ctx.user.id.clone(),
        review.created_by.id.clone(),
        m.seq,
        review.title.clone(),
        info.name.clone(),
    );
    let review = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            reviews::mark_merged(&tx, &r, &uid, seq)?;
            notify::create(
                &tx,
                &author,
                "review_merged",
                Some(&uid),
                Some(&d),
                &json!({ "review_id": r, "title": review_title, "document_name": doc_name }),
            )?;
            let updated = reviews::get(&tx, &d, &r)?;
            tx.commit()?;
            Ok(updated)
        })
        .await?;
    drop(_guard);
    push(&st, &id, "status", &review, None);
    crate::webhooks::document_event(
        &st,
        &info.org_id,
        &id,
        &info.name,
        &ctx.user,
        "review.state_changed",
        json!({ "review": review, "previous_status": "open", "status": review.status }),
    )
    .await;
    Ok(Json(ReviewMergeResp { review, merge: m }))
}

async fn set_status(
    st: AppState,
    ctx: Ctx,
    id: String,
    rid: String,
    from: &str,
    to: &str,
) -> ApiResult<Json<Review>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let lock = review_lock(&rid);
    let _guard = lock.lock().await;
    let review = get_review(&st, &id, &rid).await?;
    require(
        review.created_by.id == ctx.user.id || access.can_manage(),
        "only the author or a document owner can do this",
    )?;
    if review.status != from {
        return Err(ApiError::conflict(format!("review is {}", review.status)));
    }
    if to == "open" {
        for bid in [&review.source_branch_id, &review.target_branch_id] {
            match branch(&st, &id, bid).await {
                Ok(_) => {}
                Err(ApiError::NotFound(_)) => {
                    return Err(ApiError::conflict(
                        "cannot reopen review because its source or target branch was deleted",
                    ));
                }
                Err(e) => return Err(e),
            }
        }
    }
    let (d, r, from2, to2) = (id.clone(), rid.clone(), from.to_string(), to.to_string());
    let updated = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            reviews::set_status(&tx, &r, &from2, &to2)?;
            let updated = reviews::get(&tx, &d, &r)?;
            tx.commit()?;
            Ok(updated)
        })
        .await?;
    drop(_guard);
    push(&st, &id, "status", &updated, None);
    crate::webhooks::document_event(
        &st,
        &info.org_id,
        &id,
        &info.name,
        &ctx.user,
        "review.state_changed",
        json!({ "review": updated, "previous_status": from, "status": to }),
    )
    .await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "review.status",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "review_id": rid, "status": to }),
    )
    .await?;
    Ok(Json(updated))
}

pub async fn close(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
) -> ApiResult<Json<Review>> {
    set_status(st, ctx, id, rid, "open", "closed").await
}

pub async fn reopen(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, rid)): Path<(String, String)>,
) -> ApiResult<Json<Review>> {
    set_status(st, ctx, id, rid, "closed", "open").await
}
