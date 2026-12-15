//! Threaded document comments with @mentions, resolution and task assignment.
//! Every change is pushed live to the document's WebSocket clients as
//! `{"t": "comment", "event": "created" | "updated" | "deleted", "comment": {...}}`.

use super::{load_doc, require, Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::store::comments::{self, Anchor, Comment, CommentFilter, NewComment};
use crate::store::{access, notify, users};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::json;

const MAX_BODY: usize = 20_000;

#[derive(Debug, Serialize)]
pub struct Warning {
    pub user_id: String,
    pub message: String,
}

#[derive(Serialize)]
pub struct CommentResp {
    pub comment: Comment,
    /// E.g. mentioned users who cannot see the document (they are not notified).
    pub warnings: Vec<Warning>,
}

fn check_body(body: &str) -> ApiResult<()> {
    if body.trim().is_empty() {
        return Err(ApiError::bad("comment body must not be empty"));
    }
    if body.len() > MAX_BODY {
        return Err(ApiError::bad("comment body is too long"));
    }
    Ok(())
}

/// Notify mentioned users who can see the document; warn about the rest.
/// Emails of notified users are appended to `emails` (for mention mail).
pub(super) fn notify_mentions(
    c: &Connection,
    doc_id: &str,
    author: &str,
    comment: &Comment,
    mentions: &[String],
    emails: &mut Vec<String>,
) -> ApiResult<Vec<Warning>> {
    let mut warnings = Vec::new();
    for uid in mentions {
        let Some(user) = users::by_id(c, uid)? else {
            warnings.push(Warning {
                user_id: uid.clone(),
                message: "mentioned user does not exist".into(),
            });
            continue;
        };
        if access::document(c, uid, doc_id)?.is_none() {
            warnings.push(Warning {
                user_id: uid.clone(),
                message:
                    "mentioned user does not have access to this document and was not notified"
                        .into(),
            });
            continue;
        }
        notify::create(
            c,
            uid,
            "mention",
            Some(author),
            Some(doc_id),
            &json!({ "comment_id": comment.id, "excerpt": comment.body.chars().take(200).collect::<String>() }),
        )?;
        if uid != author {
            emails.push(user.email);
        }
    }
    Ok(warnings)
}

/// Email mentioned users (when SMTP is configured).
pub(super) fn mail_mentions(
    st: &AppState,
    emails: &[String],
    author: &str,
    doc_name: &str,
    body: &str,
) {
    if emails.is_empty() || !st.mailer.enabled() {
        return;
    }
    let excerpt: String = body.chars().take(500).collect();
    for to in emails {
        st.mailer.send(
            to,
            &format!("{author} mentioned you in {doc_name}"),
            &format!("{author} mentioned you in a comment on \"{doc_name}\":\n\n{excerpt}\n"),
        );
    }
}

fn check_assignee(c: &Connection, doc_id: &str, assignee: &str) -> ApiResult<()> {
    if access::document(c, assignee, doc_id)?.is_none() {
        return Err(ApiError::bad(
            "assignee does not have access to this document",
        ));
    }
    Ok(())
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Q(f): Q<CommentFilter>,
) -> ApiResult<Json<Vec<Comment>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(st.db.call(move |c| comments::list(c, &id, &f)).await?))
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub body: String,
    pub parent_id: Option<String>,
    #[serde(default)]
    pub anchor: Anchor,
    pub assignee_id: Option<String>,
    pub due_date: Option<String>,
}

pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<CreateReq>,
) -> ApiResult<(StatusCode, Json<CommentResp>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_comment(), "commenter role required to comment")?;
    check_body(&req.body)?;
    let (did, uid) = (id.clone(), ctx.user.id.clone());
    let (resp, emails) = st
        .db
        .call(move |c| {
            // Replies always attach to the thread root.
            let parent = match &req.parent_id {
                Some(p) => {
                    let pc = comments::get(c, &did, p)?;
                    if pc.deleted {
                        return Err(ApiError::not_found("comment"));
                    }
                    Some(pc.parent_id.unwrap_or(pc.id))
                }
                None => None,
            };
            if let Some(a) = &req.assignee_id {
                check_assignee(c, &did, a)?;
            }
            let comment = comments::create(
                c,
                NewComment {
                    doc_id: &did,
                    parent_id: parent.as_deref(),
                    author_id: &uid,
                    body: &req.body,
                    anchor: &req.anchor,
                    assignee_id: req.assignee_id.as_deref(),
                    due_date: req.due_date.as_deref(),
                },
            )?;
            let mentions = comments::parse_mentions(&req.body);
            let mut emails = Vec::new();
            let warnings = notify_mentions(c, &did, &uid, &comment, &mentions, &mut emails)?;
            if let Some(a) = &req.assignee_id {
                notify::create(
                    c,
                    a,
                    "comment_assigned",
                    Some(&uid),
                    Some(&did),
                    &json!({ "comment_id": comment.id, "due_date": comment.due_date }),
                )?;
            }
            Ok((CommentResp { comment, warnings }, emails))
        })
        .await?;
    mail_mentions(&st, &emails, &ctx.user.name, &info.name, &resp.comment.body);
    st.hub.broadcast_doc(
        &id,
        &json!({ "t": "comment", "event": "created", "comment": resp.comment }),
    );
    crate::webhooks::document_event(
        &st,
        &info.org_id,
        &id,
        &info.name,
        &ctx.user,
        "comment.created",
        json!({ "comment": resp.comment }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(resp)))
}

#[derive(Deserialize)]
pub struct UpdateReq {
    pub body: Option<String>,
    /// `null` unassigns; omit to keep.
    #[serde(default, deserialize_with = "double_option")]
    pub assignee_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub due_date: Option<Option<String>>,
}

fn double_option<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::deserialize(d)?))
}

pub async fn update(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, cid)): Path<(String, String)>,
    Body(req): Body<UpdateReq>,
) -> ApiResult<Json<CommentResp>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_comment(), "commenter role required")?;
    if let Some(b) = &req.body {
        check_body(b)?;
    }
    let (did, uid) = (id.clone(), ctx.user.id.clone());
    let (resp, emails) = st
        .db
        .call(move |c| {
            let old = comments::get(c, &did, &cid)?;
            if old.deleted {
                return Err(ApiError::not_found("comment"));
            }
            let mut warnings = Vec::new();
            let mut emails = Vec::new();
            if let Some(body) = &req.body {
                if old.author.id != uid {
                    return Err(ApiError::forbidden("you can only edit your own comments"));
                }
                comments::update_body(c, &cid, body)?;
                let before = comments::parse_mentions(&old.body);
                let new: Vec<String> = comments::parse_mentions(body)
                    .into_iter()
                    .filter(|m| !before.contains(m))
                    .collect();
                let updated = comments::get(c, &did, &cid)?;
                warnings = notify_mentions(c, &did, &uid, &updated, &new, &mut emails)?;
            }
            if req.assignee_id.is_some() || req.due_date.is_some() {
                let assignee = match &req.assignee_id {
                    Some(a) => a.clone(),
                    None => old.assignee.as_ref().map(|u| u.id.clone()),
                };
                let due = match &req.due_date {
                    Some(d) => d.clone(),
                    None => old.due_date.clone(),
                };
                if let Some(a) = &assignee {
                    check_assignee(c, &did, a)?;
                }
                comments::set_assignment(c, &cid, assignee.as_deref(), due.as_deref())?;
                let newly = assignee
                    .as_ref()
                    .filter(|a| old.assignee.as_ref().map(|u| &u.id) != Some(a));
                if let Some(a) = newly {
                    notify::create(
                        c,
                        a,
                        "comment_assigned",
                        Some(&uid),
                        Some(&did),
                        &json!({ "comment_id": cid, "due_date": due }),
                    )?;
                }
            }
            Ok((
                CommentResp {
                    comment: comments::get(c, &did, &cid)?,
                    warnings,
                },
                emails,
            ))
        })
        .await?;
    mail_mentions(&st, &emails, &ctx.user.name, &info.name, &resp.comment.body);
    st.hub.broadcast_doc(
        &id,
        &json!({ "t": "comment", "event": "updated", "comment": resp.comment }),
    );
    Ok(Json(resp))
}

pub async fn delete(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, cid)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let (did, uid) = (id.clone(), ctx.user.id.clone());
    let comment = st
        .db
        .call(move |c| {
            let old = comments::get(c, &did, &cid)?;
            if old.deleted {
                return Err(ApiError::not_found("comment"));
            }
            if old.author.id != uid && !access.can_manage() {
                return Err(ApiError::forbidden("you can only delete your own comments"));
            }
            comments::soft_delete(c, &cid)?;
            comments::get(c, &did, &cid)
        })
        .await?;
    st.hub.broadcast_doc(
        &id,
        &json!({ "t": "comment", "event": "deleted", "comment": comment }),
    );
    Ok(StatusCode::NO_CONTENT)
}

async fn set_resolved(
    st: AppState,
    ctx: Ctx,
    id: String,
    cid: String,
    resolved: bool,
) -> ApiResult<Json<Comment>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_comment(), "commenter role required")?;
    let (did, uid) = (id.clone(), ctx.user.id.clone());
    let comment = st
        .db
        .call(move |c| {
            let cm = comments::get(c, &did, &cid)?;
            if cm.deleted {
                return Err(ApiError::not_found("comment"));
            }
            // Resolution is a thread property.
            let root = cm.parent_id.unwrap_or(cm.id);
            comments::set_resolved(c, &root, resolved, &uid)?;
            comments::get(c, &did, &root)
        })
        .await?;
    st.hub.broadcast_doc(
        &id,
        &json!({ "t": "comment", "event": "updated", "comment": comment }),
    );
    Ok(Json(comment))
}

pub async fn resolve(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, cid)): Path<(String, String)>,
) -> ApiResult<Json<Comment>> {
    set_resolved(st, ctx, id, cid, true).await
}

pub async fn reopen(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, cid)): Path<(String, String)>,
) -> ApiResult<Json<Comment>> {
    set_resolved(st, ctx, id, cid, false).await
}
