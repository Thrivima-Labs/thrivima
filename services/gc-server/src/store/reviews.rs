//! Design reviews (CAD pull requests).

use crate::error::{ApiError, ApiResult};
use crate::store::users::UserRef;
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Reviewer {
    pub user: UserRef,
    /// pending | approved | changes_requested
    pub state: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Review {
    pub id: String,
    pub document_id: String,
    pub source_branch_id: String,
    pub source_branch: String,
    pub target_branch_id: String,
    pub target_branch: String,
    pub title: String,
    pub description: String,
    /// open | merged | closed
    pub status: String,
    pub created_by: UserRef,
    pub created_at: i64,
    pub updated_at: i64,
    pub merged_by: Option<String>,
    pub merged_at: Option<i64>,
    pub merge_seq: Option<u64>,
    pub reviewers: Vec<Reviewer>,
    pub approvals: usize,
}

const SELECT: &str = "SELECT r.*, sb.name AS source_name, tb.name AS target_name, COALESCE(u.name, '') AS creator_name
    FROM reviews r JOIN branches sb ON sb.id = r.source_branch_id JOIN branches tb ON tb.id = r.target_branch_id
    LEFT JOIN users u ON u.id = r.created_by";

fn from_row(r: &Row) -> rusqlite::Result<Review> {
    Ok(Review {
        id: r.get("id")?,
        document_id: r.get("document_id")?,
        source_branch_id: r.get("source_branch_id")?,
        source_branch: crate::store::vcs::display_branch_name(r.get("source_name")?),
        target_branch_id: r.get("target_branch_id")?,
        target_branch: crate::store::vcs::display_branch_name(r.get("target_name")?),
        title: r.get("title")?,
        description: r.get("description")?,
        status: r.get("status")?,
        created_by: UserRef {
            id: r.get("created_by")?,
            name: r.get("creator_name")?,
        },
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        merged_by: r.get("merged_by")?,
        merged_at: r.get("merged_at")?,
        merge_seq: r.get::<_, Option<i64>>("merge_seq")?.map(|v| v as u64),
        reviewers: Vec::new(),
        approvals: 0,
    })
}

fn fill_reviewers(c: &Connection, r: &mut Review) -> ApiResult<()> {
    let mut st = c.prepare(
        "SELECT rr.user_id, COALESCE(u.name, ''), rr.state, rr.updated_at FROM review_reviewers rr
         LEFT JOIN users u ON u.id = rr.user_id WHERE rr.review_id = ?1 ORDER BY u.name",
    )?;
    r.reviewers = st
        .query_map([&r.id], |row| {
            Ok(Reviewer {
                user: UserRef {
                    id: row.get(0)?,
                    name: row.get(1)?,
                },
                state: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    r.approvals = r.reviewers.iter().filter(|x| x.state == "approved").count();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn create(
    c: &Connection,
    doc_id: &str,
    source: &str,
    target: &str,
    title: &str,
    description: &str,
    by: &str,
    reviewers: &[String],
) -> ApiResult<Review> {
    let id = new_id();
    let now = now_ms();
    c.execute(
        "INSERT INTO reviews (id, document_id, source_branch_id, target_branch_id, title, description, status, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?8, ?8)",
        params![id, doc_id, source, target, title, description, by, now],
    )?;
    for u in reviewers {
        set_reviewer_state(c, &id, u, "pending")?;
    }
    get(c, doc_id, &id)
}

pub fn get(c: &Connection, doc_id: &str, id: &str) -> ApiResult<Review> {
    let mut r = c
        .query_row(
            &format!("{SELECT} WHERE r.id = ?1 AND r.document_id = ?2"),
            params![id, doc_id],
            from_row,
        )
        .optional()?
        .ok_or_else(|| ApiError::not_found("review"))?;
    fill_reviewers(c, &mut r)?;
    Ok(r)
}

pub fn list(c: &Connection, doc_id: &str, status: Option<&str>) -> ApiResult<Vec<Review>> {
    let mut st = c.prepare(&format!(
        "{SELECT} WHERE r.document_id = ?1 AND (?2 IS NULL OR r.status = ?2) ORDER BY r.created_at DESC"
    ))?;
    let mut out: Vec<Review> = st
        .query_map(params![doc_id, status], from_row)?
        .collect::<Result<_, _>>()?;
    for r in &mut out {
        fill_reviewers(c, r)?;
    }
    Ok(out)
}

pub fn update(
    c: &Connection,
    id: &str,
    title: Option<&str>,
    description: Option<&str>,
) -> ApiResult<()> {
    let now = now_ms();
    if let Some(t) = title {
        c.execute(
            "UPDATE reviews SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![t, now, id],
        )?;
    }
    if let Some(d) = description {
        c.execute(
            "UPDATE reviews SET description = ?1, updated_at = ?2 WHERE id = ?3",
            params![d, now, id],
        )?;
    }
    Ok(())
}

pub fn set_reviewer_state(
    c: &Connection,
    review_id: &str,
    user_id: &str,
    state: &str,
) -> ApiResult<()> {
    let now = now_ms();
    c.execute(
        "INSERT INTO review_reviewers (review_id, user_id, state, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(review_id, user_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
        params![review_id, user_id, state, now],
    )?;
    c.execute(
        "UPDATE reviews SET updated_at = ?1 WHERE id = ?2",
        params![now, review_id],
    )?;
    Ok(())
}

/// One verdict as given: reviewers may change their mind, and each verdict
/// stays in the review's history.
#[derive(Debug, Clone, Serialize)]
pub struct Verdict {
    pub id: String,
    pub user: UserRef,
    /// approved | changes_requested
    pub verdict: String,
    /// The comment posted with the verdict, if any (anchored to the review).
    pub comment_id: Option<String>,
    pub created_at: i64,
}

/// Record a verdict: the reviewer's current state (what the merge gate
/// reads) and a new history entry.
pub fn add_verdict(
    c: &Connection,
    review_id: &str,
    user_id: &str,
    verdict: &str,
    comment_id: Option<&str>,
) -> ApiResult<Verdict> {
    set_reviewer_state(c, review_id, user_id, verdict)?;
    let v = Verdict {
        id: new_id(),
        user: crate::store::users::user_ref(c, user_id)?,
        verdict: verdict.to_string(),
        comment_id: comment_id.map(str::to_string),
        created_at: now_ms(),
    };
    c.execute(
        "INSERT INTO review_verdicts (id, review_id, user_id, verdict, comment_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            v.id,
            review_id,
            user_id,
            v.verdict,
            v.comment_id,
            v.created_at
        ],
    )?;
    Ok(v)
}

/// Every verdict on a review, oldest first.
pub fn verdicts(c: &Connection, review_id: &str) -> ApiResult<Vec<Verdict>> {
    let mut st = c.prepare(
        "SELECT v.id, v.user_id, COALESCE(u.name, ''), v.verdict, v.comment_id, v.created_at
         FROM review_verdicts v LEFT JOIN users u ON u.id = v.user_id
         WHERE v.review_id = ?1 ORDER BY v.created_at, v.rowid",
    )?;
    let rows = st.query_map([review_id], |r| {
        Ok(Verdict {
            id: r.get(0)?,
            user: UserRef {
                id: r.get(1)?,
                name: r.get(2)?,
            },
            verdict: r.get(3)?,
            comment_id: r.get(4)?,
            created_at: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn set_status(c: &Connection, id: &str, from: &str, status: &str) -> ApiResult<()> {
    let changed = c.execute(
        "UPDATE reviews SET status = ?1, updated_at = ?2 WHERE id = ?3 AND status = ?4",
        params![status, now_ms(), id, from],
    )?;
    if changed != 1 {
        return Err(ApiError::conflict("review status changed concurrently"));
    }
    Ok(())
}

pub fn mark_merged(c: &Connection, id: &str, by: &str, seq: u64) -> ApiResult<()> {
    let now = now_ms();
    let changed = c.execute(
        "UPDATE reviews SET status = 'merged', merged_by = ?1, merged_at = ?2, merge_seq = ?3, updated_at = ?2 WHERE id = ?4 AND status = 'open'",
        params![by, now, seq as i64, id],
    )?;
    if changed != 1 {
        return Err(ApiError::conflict("review is no longer open"));
    }
    Ok(())
}
