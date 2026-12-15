//! In-app notifications.

use crate::error::ApiResult;
use crate::store::json_col;
use crate::store::users::UserRef;
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Notification {
    pub id: String,
    /// mention | review_requested | review_approved | review_changes_requested |
    /// review_merged | share | comment_assigned | org_invite
    pub kind: String,
    pub actor: Option<UserRef>,
    pub document_id: Option<String>,
    pub data: serde_json::Value,
    pub created_at: i64,
    pub read_at: Option<i64>,
}

pub fn create(
    c: &Connection,
    user_id: &str,
    kind: &str,
    actor_id: Option<&str>,
    document_id: Option<&str>,
    data: &serde_json::Value,
) -> ApiResult<()> {
    // Never notify people about their own actions.
    if actor_id == Some(user_id) {
        return Ok(());
    }
    c.execute(
        "INSERT INTO notifications (id, user_id, kind, actor_id, document_id, data, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            new_id(),
            user_id,
            kind,
            actor_id,
            document_id,
            data.to_string(),
            now_ms()
        ],
    )?;
    Ok(())
}

pub fn list(
    c: &Connection,
    user_id: &str,
    unread_only: bool,
    limit: i64,
) -> ApiResult<Vec<Notification>> {
    let mut st = c.prepare(
        "SELECT n.id, n.kind, n.actor_id, u.name, n.document_id, n.data, n.created_at, n.read_at
         FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
         WHERE n.user_id = ?1 AND (?2 = 0 OR n.read_at IS NULL)
         ORDER BY n.created_at DESC, n.id DESC LIMIT ?3",
    )?;
    let rows = st.query_map(params![user_id, unread_only, limit], |r| {
        let actor_id: Option<String> = r.get(2)?;
        let actor_name: Option<String> = r.get(3)?;
        Ok(Notification {
            id: r.get(0)?,
            kind: r.get(1)?,
            actor: actor_id.map(|id| UserRef {
                id,
                name: actor_name.unwrap_or_default(),
            }),
            document_id: r.get(4)?,
            data: json_col(r.get(5)?).unwrap_or(serde_json::Value::Null),
            created_at: r.get(6)?,
            read_at: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn unread_count(c: &Connection, user_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND read_at IS NULL",
        [user_id],
        |r| r.get(0),
    )?)
}

pub fn mark_read(c: &Connection, user_id: &str, id: Option<&str>) -> ApiResult<usize> {
    Ok(c.execute(
        "UPDATE notifications SET read_at = ?1 WHERE user_id = ?2 AND read_at IS NULL AND (?3 IS NULL OR id = ?3)",
        params![now_ms(), user_id, id],
    )?)
}
