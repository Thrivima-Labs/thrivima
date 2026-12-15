//! Releases: revisioned items (tabs or parts of tabs) pinned to an immutable
//! version, with an approval workflow
//! `pending → approved → released`, `pending → rejected`, `released → obsolete`.

use crate::error::{ApiError, ApiResult};
use crate::store::users::UserRef;
use crate::util::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::cmp::Ordering;

// ------------------------------------------------------------------ revision letters

/// Letter revisions: `A … Z, AA, AB … AZ, BA … ZZ, AAA …` (bijective base 26).
pub fn is_letter_revision(s: &str) -> bool {
    !s.is_empty() && s.len() <= 6 && s.bytes().all(|b| b.is_ascii_uppercase())
}

/// Order revisions: letter revisions by length then alphabetically, so `Z < AA`.
pub fn cmp_revision(a: &str, b: &str) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

/// The revision after `prev` (`None` → `A`).
pub fn next_letter_revision(prev: Option<&str>) -> String {
    let Some(prev) = prev.filter(|p| is_letter_revision(p)) else {
        return "A".into();
    };
    let mut bytes = prev.as_bytes().to_vec();
    for i in (0..bytes.len()).rev() {
        if bytes[i] < b'Z' {
            bytes[i] += 1;
            return String::from_utf8(bytes).expect("ascii");
        }
        bytes[i] = b'A';
    }
    // All Z: one letter longer, all A.
    "A".repeat(prev.len() + 1)
}

/// Revision history key for an item: the tab, or a part within it.
pub fn item_key(tab_id: &str, part_id: Option<&str>) -> String {
    match part_id {
        Some(p) => format!("{tab_id}/{p}"),
        None => tab_id.to_string(),
    }
}

// ------------------------------------------------------------------ model

#[derive(Debug, Clone, Serialize)]
pub struct ReleaseItem {
    pub item_key: String,
    pub tab_id: String,
    pub part_id: Option<String>,
    pub part_number: Option<String>,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReleaseApprover {
    pub user: UserRef,
    /// pending | approved | rejected
    pub state: String,
    pub comment: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Release {
    pub id: String,
    pub document_id: String,
    pub version_id: String,
    pub version_name: String,
    pub title: String,
    pub notes: String,
    /// pending | approved | released | rejected | obsolete
    pub state: String,
    /// Move to `released` as soon as every approver has approved.
    pub auto_release: bool,
    pub created_by: UserRef,
    pub created_at: i64,
    pub updated_at: i64,
    pub approved_at: Option<i64>,
    pub released_at: Option<i64>,
    pub released_by: Option<String>,
    pub rejected_at: Option<i64>,
    pub obsoleted_at: Option<i64>,
    pub obsoleted_by: Option<String>,
    pub items: Vec<ReleaseItem>,
    pub approvers: Vec<ReleaseApprover>,
}

const SELECT: &str = "SELECT r.*, COALESCE(v.name, '') AS version_name, COALESCE(u.name, '') AS creator_name
    FROM releases r LEFT JOIN versions v ON v.id = r.version_id LEFT JOIN users u ON u.id = r.created_by";

fn from_row(r: &Row) -> rusqlite::Result<Release> {
    Ok(Release {
        id: r.get("id")?,
        document_id: r.get("document_id")?,
        version_id: r.get("version_id")?,
        version_name: r.get("version_name")?,
        title: r.get("title")?,
        notes: r.get("notes")?,
        state: r.get("state")?,
        auto_release: r.get("auto_release")?,
        created_by: UserRef {
            id: r.get("created_by")?,
            name: r.get("creator_name")?,
        },
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        approved_at: r.get("approved_at")?,
        released_at: r.get("released_at")?,
        released_by: r.get("released_by")?,
        rejected_at: r.get("rejected_at")?,
        obsoleted_at: r.get("obsoleted_at")?,
        obsoleted_by: r.get("obsoleted_by")?,
        items: Vec::new(),
        approvers: Vec::new(),
    })
}

fn fill(c: &Connection, r: &mut Release) -> ApiResult<()> {
    let mut st = c.prepare(
        "SELECT item_key, tab_id, part_id, part_number, revision FROM release_items
         WHERE release_id = ?1 ORDER BY position",
    )?;
    r.items = st
        .query_map([&r.id], |row| {
            Ok(ReleaseItem {
                item_key: row.get(0)?,
                tab_id: row.get(1)?,
                part_id: row.get(2)?,
                part_number: row.get(3)?,
                revision: row.get(4)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    let mut st = c.prepare(
        "SELECT a.user_id, COALESCE(u.name, ''), a.state, a.comment, a.updated_at FROM release_approvers a
         LEFT JOIN users u ON u.id = a.user_id WHERE a.release_id = ?1 ORDER BY u.name, a.user_id",
    )?;
    r.approvers = st
        .query_map([&r.id], |row| {
            Ok(ReleaseApprover {
                user: UserRef {
                    id: row.get(0)?,
                    name: row.get(1)?,
                },
                state: row.get(2)?,
                comment: row.get(3)?,
                updated_at: row.get(4)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(())
}

pub struct NewRelease<'a> {
    pub doc_id: &'a str,
    pub version_id: &'a str,
    pub title: &'a str,
    pub notes: &'a str,
    pub auto_release: bool,
    pub created_by: &'a str,
    pub items: &'a [ReleaseItem],
    pub approvers: &'a [String],
}

/// Insert a release in state `pending` (call inside a transaction).
pub fn create(c: &Connection, n: NewRelease<'_>) -> ApiResult<String> {
    let id = new_id();
    let now = now_ms();
    c.execute(
        "INSERT INTO releases (id, document_id, version_id, title, notes, state, auto_release, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7, ?8, ?8)",
        params![id, n.doc_id, n.version_id, n.title, n.notes, n.auto_release, n.created_by, now],
    )?;
    for (pos, it) in n.items.iter().enumerate() {
        c.execute(
            "INSERT INTO release_items (release_id, document_id, item_key, tab_id, part_id, part_number, revision, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, n.doc_id, it.item_key, it.tab_id, it.part_id, it.part_number, it.revision, pos as i64],
        )?;
    }
    for a in n.approvers {
        c.execute(
            "INSERT INTO release_approvers (release_id, user_id, state, updated_at) VALUES (?1, ?2, 'pending', ?3)",
            params![id, a, now],
        )?;
    }
    Ok(id)
}

pub fn get(c: &Connection, doc_id: &str, id: &str) -> ApiResult<Release> {
    let mut r = c
        .query_row(
            &format!("{SELECT} WHERE r.document_id = ?1 AND r.id = ?2"),
            params![doc_id, id],
            from_row,
        )
        .optional()?
        .ok_or_else(|| ApiError::not_found("release"))?;
    fill(c, &mut r)?;
    Ok(r)
}

pub fn list(c: &Connection, doc_id: &str, state: Option<&str>) -> ApiResult<Vec<Release>> {
    let mut st = c.prepare(&format!(
        "{SELECT} WHERE r.document_id = ?1 AND (?2 IS NULL OR r.state = ?2) ORDER BY r.created_at DESC, r.id DESC"
    ))?;
    let mut out: Vec<Release> = st
        .query_map(params![doc_id, state], from_row)?
        .collect::<Result<_, _>>()?;
    for r in &mut out {
        fill(c, r)?;
    }
    Ok(out)
}

/// Revisions already used by an item (rejected releases free theirs).
pub fn used_revisions(c: &Connection, doc_id: &str, key: &str) -> ApiResult<Vec<String>> {
    let mut st = c.prepare(
        "SELECT i.revision FROM release_items i JOIN releases r ON r.id = i.release_id
         WHERE i.document_id = ?1 AND i.item_key = ?2 AND r.state <> 'rejected'",
    )?;
    let rows = st.query_map(params![doc_id, key], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The next letter revision for an item.
pub fn next_revision(c: &Connection, doc_id: &str, key: &str) -> ApiResult<String> {
    let latest = used_revisions(c, doc_id, key)?
        .into_iter()
        .filter(|r| is_letter_revision(r))
        .max_by(|a, b| cmp_revision(a, b));
    Ok(next_letter_revision(latest.as_deref()))
}

pub fn set_approver_state(
    c: &Connection,
    release_id: &str,
    user_id: &str,
    state: &str,
    comment: Option<&str>,
) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE release_approvers SET state = ?1, comment = ?2, updated_at = ?3 WHERE release_id = ?4 AND user_id = ?5",
        params![state, comment, now_ms(), release_id, user_id],
    )? > 0)
}

/// Move to `state`, stamping the matching timestamp. `from` guards the transition.
pub fn transition(
    c: &Connection,
    release_id: &str,
    from: &str,
    to: &str,
    by: &str,
) -> ApiResult<()> {
    let now = now_ms();
    let (stamp, by_col) = match to {
        "approved" => ("approved_at", None),
        "released" => ("released_at", Some("released_by")),
        "rejected" => ("rejected_at", None),
        "obsolete" => ("obsoleted_at", Some("obsoleted_by")),
        _ => return Err(ApiError::internal(format!("bad release state {to}"))),
    };
    let n = c.execute(
        &format!(
            "UPDATE releases SET state = ?2, updated_at = ?1, {stamp} = ?1 WHERE id = ?3 AND state = ?4"
        ),
        params![now, to, release_id, from],
    )?;
    if n == 0 {
        return Err(ApiError::conflict(format!(
            "release is not {from} any more"
        )));
    }
    if let Some(col) = by_col {
        c.execute(
            &format!("UPDATE releases SET {col} = ?1 WHERE id = ?2"),
            params![by, release_id],
        )?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct RevisionEntry {
    pub item_key: String,
    pub tab_id: String,
    pub part_id: Option<String>,
    pub part_number: Option<String>,
    pub revision: String,
    /// State of the release that carries this revision.
    pub state: String,
    pub release_id: String,
    pub release_title: String,
    pub version_id: String,
    pub created_by: UserRef,
    pub created_at: i64,
    pub released_at: Option<i64>,
    pub obsoleted_at: Option<i64>,
}

/// Revision history, per item in revision order. `part_id = None` with a
/// `tab_id` lists the tab and all its parts.
pub fn history(
    c: &Connection,
    doc_id: &str,
    tab_id: Option<&str>,
    part_id: Option<&str>,
) -> ApiResult<Vec<RevisionEntry>> {
    let mut st = c.prepare(
        "SELECT i.item_key, i.tab_id, i.part_id, i.part_number, i.revision, r.state, r.id, r.title,
                r.version_id, r.created_by, COALESCE(u.name, ''), r.created_at, r.released_at, r.obsoleted_at
         FROM release_items i JOIN releases r ON r.id = i.release_id LEFT JOIN users u ON u.id = r.created_by
         WHERE i.document_id = ?1 AND (?2 IS NULL OR i.tab_id = ?2) AND (?3 IS NULL OR i.part_id = ?3)",
    )?;
    let mut out: Vec<RevisionEntry> = st
        .query_map(params![doc_id, tab_id, part_id], |r| {
            Ok(RevisionEntry {
                item_key: r.get(0)?,
                tab_id: r.get(1)?,
                part_id: r.get(2)?,
                part_number: r.get(3)?,
                revision: r.get(4)?,
                state: r.get(5)?,
                release_id: r.get(6)?,
                release_title: r.get(7)?,
                version_id: r.get(8)?,
                created_by: UserRef {
                    id: r.get(9)?,
                    name: r.get(10)?,
                },
                created_at: r.get(11)?,
                released_at: r.get(12)?,
                obsoleted_at: r.get(13)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    out.sort_by(|a, b| {
        a.item_key
            .cmp(&b.item_key)
            .then_with(|| cmp_revision(&a.revision, &b.revision))
            .then(a.created_at.cmp(&b.created_at))
    });
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letter_sequence() {
        assert_eq!(next_letter_revision(None), "A");
        assert_eq!(next_letter_revision(Some("A")), "B");
        assert_eq!(next_letter_revision(Some("Y")), "Z");
        assert_eq!(next_letter_revision(Some("Z")), "AA");
        assert_eq!(next_letter_revision(Some("AA")), "AB");
        assert_eq!(next_letter_revision(Some("AZ")), "BA");
        assert_eq!(next_letter_revision(Some("ZZ")), "AAA");
        assert_eq!(next_letter_revision(Some("01")), "A");
        assert_eq!(cmp_revision("Z", "AA"), Ordering::Less);
        assert_eq!(cmp_revision("AB", "AA"), Ordering::Greater);
        // Walk the sequence: the 27th revision is AA, the 703rd is AAA.
        let mut r = next_letter_revision(None);
        for _ in 1..26 {
            r = next_letter_revision(Some(&r));
        }
        assert_eq!(r, "Z");
        let mut r = "A".to_string();
        for _ in 1..703 {
            r = next_letter_revision(Some(&r));
        }
        assert_eq!(r, "AAA");
    }
}
