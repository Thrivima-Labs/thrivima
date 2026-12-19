//! The Assistant's saved chats: each person's own, per document item, so a
//! chat can be reopened and continued later and from another browser.
//!
//! - `GET /api/ai/chats?document=&key=` lists the caller's chats for one
//!   item (the tab's conversation key), newest first, without their entries.
//! - `GET /api/ai/chats/{id}` is one chat with its entries.
//! - `PUT /api/ai/chats/{id}` saves one (made on first save); the caller
//!   needs to be able to open the document.
//! - `DELETE /api/ai/chats/{id}` forgets one.
//!
//! The entries are the web app's own JSON (ai/agent/conversation.ts); the
//! server stores them as they come, within [`MAX_BYTES`]. Only their author
//! reads them: another user's id answers 404.

use super::{load_doc, Body};
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::util::now_ms;
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One chat's entries, as JSON.
const MAX_BYTES: usize = 1024 * 1024;
/// Chats kept per person and item; the oldest go first.
const KEEP_PER_ITEM: i64 = 100;
const MAX_TITLE: usize = 120;
const MAX_KEY: usize = 200;

#[derive(Deserialize)]
pub struct ListQ {
    pub document: String,
    pub key: Option<String>,
}

#[derive(Serialize)]
pub struct ChatMeta {
    pub id: String,
    pub key: String,
    pub title: String,
    pub count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Serialize)]
pub struct Chat {
    #[serde(flatten)]
    pub meta: ChatMeta,
    pub document_id: String,
    pub entries: Value,
}

#[derive(Deserialize)]
pub struct PutChat {
    pub document_id: String,
    pub key: String,
    pub title: String,
    pub entries: Value,
}

fn valid_id(id: &str) -> ApiResult<()> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::bad("chat id: 1 to 64 letters, digits, - or _"));
    }
    Ok(())
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Query(q): Query<ListQ>,
) -> ApiResult<Json<Vec<ChatMeta>>> {
    load_doc(&st, &a.user.id, &q.document, true).await?;
    let uid = a.user.id.clone();
    let key = q.key.filter(|k| !k.is_empty());
    let rows = st
        .db
        .call(move |c| {
            let map_row = |r: &rusqlite::Row<'_>| {
                Ok(ChatMeta {
                    id: r.get(0)?,
                    key: r.get(1)?,
                    title: r.get(2)?,
                    count: r.get(3)?,
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                })
            };
            if let Some(k) = key {
                let mut s = c.prepare(
                    "SELECT id, chat_key, title, count, created_at, updated_at FROM ai_chats
                     WHERE user_id = ?1 AND document_id = ?2 AND chat_key = ?3 ORDER BY updated_at DESC",
                )?;
                let rows = s.query_map(rusqlite::params![uid, q.document, k], map_row)?;
                Ok(rows.collect::<Result<Vec<_>, _>>()?)
            } else {
                let mut s = c.prepare(
                    "SELECT id, chat_key, title, count, created_at, updated_at FROM ai_chats
                     WHERE user_id = ?1 AND document_id = ?2 ORDER BY updated_at DESC",
                )?;
                let rows = s.query_map(rusqlite::params![uid, q.document], map_row)?;
                Ok(rows.collect::<Result<Vec<_>, _>>()?)
            }
        })
        .await?;
    Ok(Json(rows))
}

pub async fn get(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Chat>> {
    let uid = a.user.id.clone();
    let chat = st
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT id, chat_key, title, count, created_at, updated_at, document_id, entries FROM ai_chats
                 WHERE id = ?1 AND user_id = ?2",
                rusqlite::params![id, uid],
                |r| {
                    Ok((
                        ChatMeta {
                            id: r.get(0)?,
                            key: r.get(1)?,
                            title: r.get(2)?,
                            count: r.get(3)?,
                            created_at: r.get(4)?,
                            updated_at: r.get(5)?,
                        },
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()?)
        })
        .await?
        .ok_or_else(|| ApiError::not_found("chat"))?;
    let (meta, document_id, entries) = chat;
    // Access may have been taken away since the chat was saved.
    load_doc(&st, &a.user.id, &document_id, true).await?;
    let entries = serde_json::from_str(&entries).unwrap_or(Value::Array(Vec::new()));
    Ok(Json(Chat {
        meta,
        document_id,
        entries,
    }))
}

pub async fn put(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Body(req): Body<PutChat>,
) -> ApiResult<Json<ChatMeta>> {
    valid_id(&id)?;
    let Value::Array(list) = &req.entries else {
        return Err(ApiError::bad("entries must be an array"));
    };
    let count = list.len() as i64;
    if req.key.is_empty() || req.key.len() > MAX_KEY {
        return Err(ApiError::bad("key: 1 to 200 characters"));
    }
    let entries = serde_json::to_string(&req.entries).map_err(ApiError::internal)?;
    if entries.len() > MAX_BYTES {
        return Err(ApiError::bad("this chat is too long to save (over 1 MiB)"));
    }
    let title: String = req.title.trim().chars().take(MAX_TITLE).collect();
    let title = if title.is_empty() {
        "New chat".to_string()
    } else {
        title
    };
    load_doc(&st, &a.user.id, &req.document_id, false).await?;
    let (uid, now) = (a.user.id.clone(), now_ms());
    let meta = st
        .db
        .call(move |c| {
            // Someone else's chat id is not found, never overwritten.
            let owner: Option<String> = c
                .query_row("SELECT user_id FROM ai_chats WHERE id = ?1", [&id], |r| r.get(0))
                .optional()?;
            if owner.as_ref().is_some_and(|o| o != &uid) {
                return Err(ApiError::not_found("chat"));
            }
            let tx = c.transaction()?;
            tx.execute(
                "INSERT INTO ai_chats (id, user_id, document_id, chat_key, title, entries, count, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
                 ON CONFLICT(id) DO UPDATE SET title = ?5, entries = ?6, count = ?7, updated_at = ?8",
                rusqlite::params![id, uid, req.document_id, req.key, title, entries, count, now],
            )?;
            tx.execute(
                "DELETE FROM ai_chats WHERE id IN (
                   SELECT id FROM ai_chats WHERE user_id = ?1 AND document_id = ?2 AND chat_key = ?3
                   ORDER BY updated_at DESC LIMIT -1 OFFSET ?4)",
                rusqlite::params![uid, req.document_id, req.key, KEEP_PER_ITEM],
            )?;
            let created_at: i64 =
                tx.query_row("SELECT created_at FROM ai_chats WHERE id = ?1", [&id], |r| r.get(0))?;
            tx.commit()?;
            Ok(ChatMeta {
                id,
                key: req.key,
                title,
                count,
                created_at,
                updated_at: now,
            })
        })
        .await?;
    Ok(Json(meta))
}

pub async fn delete(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let uid = a.user.id.clone();
    let n = st
        .db
        .call(move |c| {
            Ok(c.execute(
                "DELETE FROM ai_chats WHERE id = ?1 AND user_id = ?2",
                rusqlite::params![id, uid],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(ApiError::not_found("chat"));
    }
    Ok(StatusCode::NO_CONTENT)
}
