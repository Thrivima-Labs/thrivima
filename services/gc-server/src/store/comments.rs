//! Threaded comments with anchors (tab, feature, geometry, region, version, review).

use crate::error::{ApiError, ApiResult};
use crate::store::json_col;
use crate::store::users::UserRef;
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Anchor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feature_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_id: Option<String>,
    /// Opaque geometry reference, e.g. `{"face": "...", "point": [x, y, z], "camera": {...}}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry: Option<serde_json::Value>,
    /// Opaque drawing region.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Comment {
    pub id: String,
    pub document_id: String,
    pub parent_id: Option<String>,
    pub author: UserRef,
    /// Markdown. Mentions are written `@[Name](user:<id>)`.
    pub body: String,
    pub anchor: Anchor,
    pub resolved: bool,
    pub resolved_by: Option<String>,
    pub resolved_at: Option<i64>,
    pub assignee: Option<UserRef>,
    /// ISO date (`YYYY-MM-DD`) or date-time chosen by the client.
    pub due_date: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted: bool,
    /// Replies (only on thread roots in list responses).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replies: Option<Vec<Comment>>,
}

const SELECT: &str = "SELECT c.*, COALESCE(a.name, '') AS author_name, s.name AS assignee_name
    FROM comments c LEFT JOIN users a ON a.id = c.author_id LEFT JOIN users s ON s.id = c.assignee_id";

fn from_row(r: &Row) -> rusqlite::Result<Comment> {
    let deleted = r.get::<_, Option<i64>>("deleted_at")?.is_some();
    let assignee_id: Option<String> = r.get("assignee_id")?;
    Ok(Comment {
        id: r.get("id")?,
        document_id: r.get("document_id")?,
        parent_id: r.get("parent_id")?,
        author: UserRef {
            id: r.get("author_id")?,
            name: r.get("author_name")?,
        },
        body: if deleted {
            String::new()
        } else {
            r.get("body")?
        },
        anchor: Anchor {
            tab_id: r.get("tab_id")?,
            feature_id: r.get("feature_id")?,
            branch_id: r.get("branch_id")?,
            version_id: r.get("version_id")?,
            review_id: r.get("review_id")?,
            geometry: json_col(r.get("geometry")?),
            region: json_col(r.get("region")?),
        },
        resolved: r.get("resolved")?,
        resolved_by: r.get("resolved_by")?,
        resolved_at: r.get("resolved_at")?,
        assignee: assignee_id.map(|id| UserRef {
            id,
            name: r
                .get::<_, Option<String>>("assignee_name")
                .ok()
                .flatten()
                .unwrap_or_default(),
        }),
        due_date: r.get("due_date")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        deleted,
        replies: None,
    })
}

pub struct NewComment<'a> {
    pub doc_id: &'a str,
    pub parent_id: Option<&'a str>,
    pub author_id: &'a str,
    pub body: &'a str,
    pub anchor: &'a Anchor,
    pub assignee_id: Option<&'a str>,
    pub due_date: Option<&'a str>,
}

pub fn create(c: &Connection, n: NewComment<'_>) -> ApiResult<Comment> {
    let id = new_id();
    let now = now_ms();
    let a = n.anchor;
    c.execute(
        "INSERT INTO comments (id, document_id, parent_id, author_id, body, tab_id, feature_id, branch_id, version_id,
            review_id, geometry, region, assignee_id, due_date, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
        params![
            id,
            n.doc_id,
            n.parent_id,
            n.author_id,
            n.body,
            a.tab_id,
            a.feature_id,
            a.branch_id,
            a.version_id,
            a.review_id,
            a.geometry.as_ref().map(|v| v.to_string()),
            a.region.as_ref().map(|v| v.to_string()),
            n.assignee_id,
            n.due_date,
            now
        ],
    )?;
    get(c, n.doc_id, &id)
}

pub fn get(c: &Connection, doc_id: &str, id: &str) -> ApiResult<Comment> {
    c.query_row(
        &format!("{SELECT} WHERE c.id = ?1 AND c.document_id = ?2"),
        params![id, doc_id],
        from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("comment"))
}

pub fn author_of(c: &Connection, id: &str) -> ApiResult<Option<String>> {
    Ok(c.query_row(
        "SELECT author_id FROM comments WHERE id = ?1 AND deleted_at IS NULL",
        [id],
        |r| r.get(0),
    )
    .optional()?)
}

#[derive(Debug, Default, Clone, Deserialize)]
pub struct CommentFilter {
    /// open | resolved | all (default all)
    pub status: Option<String>,
    pub tab: Option<String>,
    pub feature: Option<String>,
    pub review: Option<String>,
    pub version: Option<String>,
}

/// Threads (roots with `replies`), oldest first. Filters apply to roots.
pub fn list(c: &Connection, doc_id: &str, f: &CommentFilter) -> ApiResult<Vec<Comment>> {
    let mut st = c.prepare(&format!(
        "{SELECT} WHERE c.document_id = ?1 ORDER BY c.created_at, c.id"
    ))?;
    let all: Vec<Comment> = st
        .query_map([doc_id], from_row)?
        .collect::<Result<_, _>>()?;
    let (roots, replies): (Vec<_>, Vec<_>) = all.into_iter().partition(|c| c.parent_id.is_none());
    let mut out = Vec::new();
    for mut root in roots {
        let keep = match f.status.as_deref() {
            Some("open") => !root.resolved,
            Some("resolved") => root.resolved,
            _ => true,
        } && f
            .tab
            .as_ref()
            .is_none_or(|t| root.anchor.tab_id.as_ref() == Some(t))
            && f.feature
                .as_ref()
                .is_none_or(|t| root.anchor.feature_id.as_ref() == Some(t))
            && f.review
                .as_ref()
                .is_none_or(|t| root.anchor.review_id.as_ref() == Some(t))
            && f.version
                .as_ref()
                .is_none_or(|t| root.anchor.version_id.as_ref() == Some(t));
        if !keep {
            continue;
        }
        let rs: Vec<Comment> = replies
            .iter()
            .filter(|r| r.parent_id.as_deref() == Some(&root.id) && !r.deleted)
            .cloned()
            .collect();
        if root.deleted && rs.is_empty() {
            continue;
        }
        root.replies = Some(rs);
        out.push(root);
    }
    Ok(out)
}

pub fn update_body(c: &Connection, id: &str, body: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE comments SET body = ?1, updated_at = ?2 WHERE id = ?3",
        params![body, now_ms(), id],
    )?;
    Ok(())
}

pub fn set_assignment(
    c: &Connection,
    id: &str,
    assignee: Option<&str>,
    due: Option<&str>,
) -> ApiResult<()> {
    c.execute(
        "UPDATE comments SET assignee_id = ?1, due_date = ?2, updated_at = ?3 WHERE id = ?4",
        params![assignee, due, now_ms(), id],
    )?;
    Ok(())
}

pub fn set_resolved(c: &Connection, id: &str, resolved: bool, by: &str) -> ApiResult<()> {
    let now = now_ms();
    c.execute(
        "UPDATE comments SET resolved = ?1, resolved_by = ?2, resolved_at = ?3, updated_at = ?4 WHERE id = ?5",
        params![
            resolved,
            resolved.then_some(by),
            resolved.then_some(now),
            now,
            id
        ],
    )?;
    Ok(())
}

pub fn soft_delete(c: &Connection, id: &str) -> ApiResult<()> {
    let now = now_ms();
    c.execute(
        "UPDATE comments SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    Ok(())
}

/// Parse `@[Name](user:<id>)` mentions; returns unique user ids in order.
pub fn parse_mentions(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.find("@[") {
        rest = &rest[start + 2..];
        let Some(close) = rest.find("](user:") else {
            break;
        };
        // Names cannot contain `]`.
        if rest[..close].contains(']') {
            continue;
        }
        let after = &rest[close + 7..];
        let Some(end) = after.find(')') else {
            break;
        };
        let id = after[..end].trim();
        if !id.is_empty() && !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
        rest = &after[end + 1..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::parse_mentions;

    #[test]
    fn mentions() {
        assert_eq!(
            parse_mentions("hi @[Ann Lee](user:u1) and @[Bob](user:u2), again @[Ann](user:u1)"),
            vec!["u1", "u2"]
        );
        assert!(parse_mentions("email me@[x] no").is_empty());
        assert_eq!(parse_mentions("@[a] b @[C](user:c)"), vec!["c"]);
    }
}
