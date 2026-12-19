//! Branches, op logs, snapshots, versions and merge records.

use crate::error::{ApiError, ApiResult};
use crate::store::unique_violation;
use crate::store::users::UserRef;
use crate::util::{new_id, now_ms};
use gc_core::{apply, Document, Op};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
pub struct Branch {
    pub id: String,
    pub document_id: String,
    pub name: String,
    pub protected: bool,
    pub head_seq: u64,
    pub base_branch_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch_name: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub base_branch_deleted: bool,
    pub base_seq: Option<u64>,
    pub created_by: String,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_op_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_editor: Option<UserRef>,
}

const BRANCH_SELECT: &str = "SELECT b.*,
    pb.name AS base_branch_name,
    CASE WHEN pb.id IS NOT NULL AND pb.deleted_at IS NOT NULL THEN 1 ELSE 0 END AS base_branch_deleted,
    lo.time_ms AS last_op_at,
    lo.user_id AS last_editor_id,
    COALESCE(lu.name, '') AS last_editor_name
  FROM branches b
  LEFT JOIN branches pb ON pb.id = b.base_branch_id
  LEFT JOIN ops lo ON lo.branch_id = b.id AND lo.seq = b.head_seq AND b.head_seq > 0
  LEFT JOIN users lu ON lu.id = lo.user_id";

fn branch_from_row(r: &Row) -> rusqlite::Result<Branch> {
    let base_branch_name: Option<String> = r
        .get::<_, Option<String>>("base_branch_name")?
        .map(display_branch_name);
    let base_branch_deleted: bool = r.get::<_, i64>("base_branch_deleted")? != 0;
    let last_op_at: Option<i64> = r.get("last_op_at")?;
    let last_editor = match r.get::<_, Option<String>>("last_editor_id")? {
        Some(id) => Some(UserRef {
            id,
            name: r.get("last_editor_name")?,
        }),
        None => None,
    };
    Ok(Branch {
        id: r.get("id")?,
        document_id: r.get("document_id")?,
        name: r.get("name")?,
        protected: r.get("protected")?,
        head_seq: r.get::<_, i64>("head_seq")? as u64,
        base_branch_id: r.get("base_branch_id")?,
        base_branch_name,
        base_branch_deleted,
        base_seq: r.get::<_, Option<i64>>("base_seq")?.map(|v| v as u64),
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        last_op_at,
        last_editor,
    })
}

/// Branch names are path-like (`feature/fillets`) but never contain `:`,
/// which separates parts of a ref (`seq:<branch>:<n>`).
pub fn validate_branch_name(name: &str) -> ApiResult<String> {
    let n = name.trim();
    let ok = !n.is_empty()
        && n.len() <= 100
        && n.chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
        && !n.starts_with('/')
        && !n.ends_with('/');
    if ok {
        Ok(n.to_string())
    } else {
        Err(ApiError::bad(
            "branch names use letters, digits, '-', '_', '.', '/' (max 100 characters)",
        ))
    }
}

/// Create a branch whose initial state (snapshot at seq 0) is `initial`.
pub fn create_branch(
    c: &Connection,
    doc_id: &str,
    name: &str,
    user_id: &str,
    base: Option<(&str, u64)>,
    initial: &Document,
) -> ApiResult<Branch> {
    let id = new_id();
    c.execute(
        "INSERT INTO branches (id, document_id, name, protected, head_seq, base_branch_id, base_seq, created_by, created_at)
         VALUES (?1, ?2, ?3, 0, 0, ?4, ?5, ?6, ?7)",
        params![
            id,
            doc_id,
            name,
            base.map(|b| b.0),
            base.map(|b| b.1 as i64),
            user_id,
            now_ms()
        ],
    )
    .map_err(|e| unique_violation(e, "a branch with this name already exists"))?;
    save_snapshot(c, &id, 0, initial)?;
    crate::store::links::refresh_branch(c, doc_id, &id, initial)?;
    get_branch(c, &id)
}

pub fn get_branch(c: &Connection, id: &str) -> ApiResult<Branch> {
    c.query_row(
        &format!("{BRANCH_SELECT} WHERE b.id = ?1"),
        [id],
        branch_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("branch"))
}

/// Find a (live) branch of `doc_id` by id or by name.
pub fn resolve_branch(c: &Connection, doc_id: &str, id_or_name: &str) -> ApiResult<Branch> {
    c.query_row(
        &format!(
            "{BRANCH_SELECT} WHERE b.document_id = ?1 AND (b.id = ?2 OR b.name = ?2)
               AND b.deleted_at IS NULL
             ORDER BY (b.id = ?2) DESC LIMIT 1"
        ),
        params![doc_id, id_or_name],
        branch_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found(format!("branch `{id_or_name}`")))
}

pub fn list_branches(c: &Connection, doc_id: &str) -> ApiResult<Vec<Branch>> {
    let mut st = c.prepare(&format!(
        "{BRANCH_SELECT} WHERE b.document_id = ?1 AND b.deleted_at IS NULL ORDER BY b.created_at, b.name"
    ))?;
    let rows = st.query_map([doc_id], branch_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Minimal lineage record for DAG merge-base traversal (includes soft-deleted branches).
#[derive(Debug, Clone)]
pub struct BranchLineage {
    pub id: String,
    pub base_branch_id: Option<String>,
    pub base_seq: Option<u64>,
    pub created_at: i64,
}

pub fn all_branch_lineages(c: &Connection, doc_id: &str) -> ApiResult<Vec<BranchLineage>> {
    let mut st = c.prepare(
        "SELECT id, base_branch_id, base_seq, created_at FROM branches WHERE document_id = ?1",
    )?;
    let rows = st.query_map([doc_id], |r| {
        Ok(BranchLineage {
            id: r.get(0)?,
            base_branch_id: r.get(1)?,
            base_seq: r.get::<_, Option<i64>>(2)?.map(|v| v as u64),
            created_at: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Marker inserted into the name of a deleted branch.
const DELETED_MARK: &str = "~deleted~";

/// A branch name for display: deleted branches show their original name.
pub fn display_branch_name(name: String) -> String {
    match name.split_once(DELETED_MARK) {
        Some((n, _)) => n.to_string(),
        None => name,
    }
}

pub fn is_deleted(c: &Connection, branch_id: &str) -> ApiResult<bool> {
    Ok(c.query_row(
        "SELECT deleted_at IS NOT NULL FROM branches WHERE id = ?1",
        [branch_id],
        |r| r.get(0),
    )
    .optional()?
    .unwrap_or(false))
}

/// Soft-delete: the row, ops and snapshots stay (versions, reviews, merges
/// and branches forked from it reference them), the name is freed (`~` is
/// not valid in branch names) and the branch disappears from lookups.
pub fn delete_branch(c: &Connection, branch_id: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE branches SET deleted_at = ?1, name = name || ?2 || id WHERE id = ?3 AND deleted_at IS NULL",
        params![now_ms(), DELETED_MARK, branch_id],
    )?;
    crate::store::links::delete_branch(c, branch_id)?;
    Ok(())
}

/// Open design reviews from or into a branch.
pub fn open_reviews_on(c: &Connection, branch_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM reviews WHERE status = 'open' AND (source_branch_id = ?1 OR target_branch_id = ?1)",
        [branch_id],
        |r| r.get(0),
    )?)
}

pub fn rename_branch(c: &Connection, id: &str, name: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE branches SET name = ?1 WHERE id = ?2",
        params![name, id],
    )
    .map_err(|e| unique_violation(e, "a branch with this name already exists"))?;
    Ok(())
}

pub fn set_protected(c: &Connection, id: &str, protected: bool) -> ApiResult<()> {
    c.execute(
        "UPDATE branches SET protected = ?1 WHERE id = ?2",
        params![protected, id],
    )?;
    Ok(())
}

// ------------------------------------------------------------------ op log

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OpKind {
    /// A normal edit.
    Do,
    /// Reverts an earlier `do`/`redo` record (`undo_of`).
    Undo,
    /// Reverts an earlier `undo` record (`undo_of`).
    Redo,
}

impl OpKind {
    pub fn as_str(self) -> &'static str {
        match self {
            OpKind::Do => "do",
            OpKind::Undo => "undo",
            OpKind::Redo => "redo",
        }
    }
    pub(crate) fn parse(s: &str) -> Self {
        match s {
            "undo" => OpKind::Undo,
            "redo" => OpKind::Redo,
            _ => OpKind::Do,
        }
    }
}

#[derive(Debug, Clone)]
pub struct NewOp {
    pub seq: u64,
    pub client: u32,
    pub user_id: String,
    pub time_ms: i64,
    pub op: Op,
    pub inverse: Op,
    pub undo_of: Option<u64>,
    pub kind: OpKind,
    pub summary: String,
}

/// Append one op (and optionally a snapshot of the resulting state) atomically.
pub fn append_op(
    c: &mut Connection,
    branch_id: &str,
    doc_id: &str,
    rec: &NewOp,
    snapshot: Option<&Document>,
) -> ApiResult<()> {
    let tx = c.transaction()?;
    write_op(&tx, branch_id, doc_id, rec, snapshot)?;
    tx.commit()?;
    Ok(())
}

/// [`append_op`] inside the caller's transaction (archive import writes a
/// whole document in one).
pub fn write_op(
    tx: &Connection,
    branch_id: &str,
    doc_id: &str,
    rec: &NewOp,
    snapshot: Option<&Document>,
) -> ApiResult<()> {
    tx.execute(
        "INSERT INTO ops (branch_id, seq, client, user_id, time_ms, op, inverse, undo_of, kind, summary)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            branch_id,
            rec.seq as i64,
            rec.client,
            rec.user_id,
            rec.time_ms,
            serde_json::to_string(&rec.op)?,
            serde_json::to_string(&rec.inverse)?,
            rec.undo_of.map(|v| v as i64),
            rec.kind.as_str(),
            rec.summary
        ],
    )?;
    let n = tx.execute(
        "UPDATE branches SET head_seq = ?1 WHERE id = ?2 AND head_seq = ?3",
        params![rec.seq as i64, branch_id, rec.seq as i64 - 1],
    )?;
    if n != 1 {
        return Err(ApiError::internal("branch head moved concurrently"));
    }
    tx.execute(
        "UPDATE documents SET updated_at = ?1 WHERE id = ?2",
        params![rec.time_ms, doc_id],
    )?;
    if let Some(d) = snapshot {
        save_snapshot(tx, branch_id, rec.seq, d)?;
    }
    Ok(())
}

pub fn save_snapshot(c: &Connection, branch_id: &str, seq: u64, doc: &Document) -> ApiResult<()> {
    c.execute(
        "INSERT INTO snapshots (branch_id, seq, doc, hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(branch_id, seq) DO NOTHING",
        params![
            branch_id,
            seq as i64,
            serde_json::to_string(doc)?,
            doc.content_hash(),
            now_ms()
        ],
    )?;
    Ok(())
}

fn latest_snapshot(
    c: &Connection,
    branch_id: &str,
    at_or_before: u64,
) -> ApiResult<(u64, Document)> {
    let (seq, json): (i64, String) = c
        .query_row(
            "SELECT seq, doc FROM snapshots WHERE branch_id = ?1 AND seq <= ?2 ORDER BY seq DESC LIMIT 1",
            params![branch_id, at_or_before as i64],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| ApiError::internal(format!("branch {branch_id} has no snapshot")))?;
    Ok((seq as u64, serde_json::from_str(&json)?))
}

/// Ops with `after < seq <= upto`, in order.
pub fn ops_between(
    c: &Connection,
    branch_id: &str,
    after: u64,
    upto: u64,
) -> ApiResult<Vec<(u64, Op)>> {
    let mut st = c.prepare(
        "SELECT seq, op FROM ops WHERE branch_id = ?1 AND seq > ?2 AND seq <= ?3 ORDER BY seq",
    )?;
    let rows = st.query_map(params![branch_id, after as i64, upto as i64], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (seq, json) = row?;
        out.push((seq as u64, serde_json::from_str(&json)?));
    }
    Ok(out)
}

/// Document state of a branch after `seq` ops: nearest snapshot + replay.
pub fn doc_at(c: &Connection, branch_id: &str, seq: u64) -> ApiResult<Document> {
    let b = get_branch(c, branch_id)?;
    if seq > b.head_seq {
        return Err(ApiError::not_found(format!(
            "seq {seq} (branch head is {})",
            b.head_seq
        )));
    }
    let (snap_seq, mut doc) = latest_snapshot(c, branch_id, seq)?;
    for (s, op) in ops_between(c, branch_id, snap_seq, seq)? {
        apply(&mut doc, &op)
            .map_err(|e| ApiError::internal(format!("replay failed at seq {s}: {e}")))?;
    }
    Ok(doc)
}

/// Everything needed to open a branch session.
pub struct LoadedBranch {
    pub branch: Branch,
    pub head: Document,
    pub undo_meta: Vec<UndoMeta>,
    pub last_snapshot_seq: u64,
}

#[derive(Debug, Clone)]
pub struct UndoMeta {
    pub seq: u64,
    pub user_id: String,
    pub kind: OpKind,
    pub undo_of: Option<u64>,
}

pub fn load_branch(c: &Connection, branch_id: &str, undo_window: u64) -> ApiResult<LoadedBranch> {
    if is_deleted(c, branch_id)? {
        return Err(ApiError::not_found("branch"));
    }
    let branch = get_branch(c, branch_id)?;
    let (snap_seq, mut head) = latest_snapshot(c, branch_id, branch.head_seq)?;
    for (s, op) in ops_between(c, branch_id, snap_seq, branch.head_seq)? {
        apply(&mut head, &op)
            .map_err(|e| ApiError::internal(format!("replay failed at seq {s}: {e}")))?;
    }
    let from = branch.head_seq.saturating_sub(undo_window);
    let undo_meta = undo_meta_between(c, branch_id, from, branch.head_seq)?;
    Ok(LoadedBranch {
        branch,
        head,
        undo_meta,
        last_snapshot_seq: snap_seq,
    })
}

/// Who made each record with `after < seq <= upto`, and what it reverts.
pub fn undo_meta_between(
    c: &Connection,
    branch_id: &str,
    after: u64,
    upto: u64,
) -> ApiResult<Vec<UndoMeta>> {
    let mut st = c.prepare(
        "SELECT seq, user_id, kind, undo_of FROM ops
         WHERE branch_id = ?1 AND seq > ?2 AND seq <= ?3 ORDER BY seq",
    )?;
    let rows = st.query_map(params![branch_id, after as i64, upto as i64], |r| {
        Ok(UndoMeta {
            seq: r.get::<_, i64>(0)? as u64,
            user_id: r.get(1)?,
            kind: OpKind::parse(&r.get::<_, String>(2)?),
            undo_of: r.get::<_, Option<i64>>(3)?.map(|v| v as u64),
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryEntry {
    pub seq: u64,
    pub user: UserRef,
    pub client: u32,
    pub time_ms: i64,
    pub kind: OpKind,
    pub undo_of: Option<u64>,
    pub summary: String,
    pub op: Op,
    /// The op that undoes it, for edits of collection entities only: their
    /// old value lets a client word the change ("Moved Upper Arm").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inverse: Option<Op>,
}

/// Newest-first page of history with `seq < before`.
pub fn history(
    c: &Connection,
    branch_id: &str,
    before: Option<u64>,
    limit: i64,
) -> ApiResult<Vec<HistoryEntry>> {
    let mut st = c.prepare(
        "SELECT o.seq, o.user_id, COALESCE(u.name, 'Unknown user'), o.client, o.time_ms, o.kind, o.undo_of, o.summary, o.op,
                CASE WHEN instr(o.op, '\"set_entry\"') > 0 THEN o.inverse END
         FROM ops o LEFT JOIN users u ON u.id = o.user_id
         WHERE o.branch_id = ?1 AND o.seq < ?2 ORDER BY o.seq DESC LIMIT ?3",
    )?;
    let before = before.map(|b| b as i64).unwrap_or(i64::MAX);
    let rows = st.query_map(params![branch_id, before, limit], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, u32>(3)?,
            r.get::<_, i64>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, Option<i64>>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, String>(8)?,
            r.get::<_, Option<String>>(9)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (seq, uid, uname, client, time_ms, kind, undo_of, summary, op, inverse) = row?;
        out.push(HistoryEntry {
            seq: seq as u64,
            user: UserRef {
                id: uid,
                name: uname,
            },
            client,
            time_ms,
            kind: OpKind::parse(&kind),
            undo_of: undo_of.map(|v| v as u64),
            summary,
            op: serde_json::from_str(&op)?,
            inverse: inverse.map(|i| serde_json::from_str(&i)).transpose()?,
        });
    }
    Ok(out)
}

// ------------------------------------------------------------------ versions

#[derive(Debug, Clone, Serialize)]
pub struct Version {
    pub id: String,
    pub document_id: String,
    pub branch_id: String,
    pub branch_name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub branch_deleted: bool,
    pub seq: u64,
    pub name: String,
    pub description: String,
    pub content_hash: String,
    pub created_by: UserRef,
    pub created_at: i64,
}

const VERSION_SELECT: &str =
    "SELECT v.*, b.name AS branch_name, (b.deleted_at IS NOT NULL) AS branch_deleted, COALESCE(u.name, '') AS creator_name
    FROM versions v JOIN branches b ON b.id = v.branch_id LEFT JOIN users u ON u.id = v.created_by";

fn version_from_row(r: &Row) -> rusqlite::Result<Version> {
    Ok(Version {
        id: r.get("id")?,
        document_id: r.get("document_id")?,
        branch_id: r.get("branch_id")?,
        branch_name: display_branch_name(r.get("branch_name")?),
        branch_deleted: r.get::<_, i64>("branch_deleted")? != 0,
        seq: r.get::<_, i64>("seq")? as u64,
        name: r.get("name")?,
        description: r.get("description")?,
        content_hash: r.get("content_hash")?,
        created_by: UserRef {
            id: r.get("created_by")?,
            name: r.get("creator_name")?,
        },
        created_at: r.get("created_at")?,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn create_version(
    c: &mut Connection,
    doc_id: &str,
    branch_id: &str,
    seq: u64,
    name: &str,
    description: &str,
    user_id: &str,
    doc: &Document,
) -> ApiResult<Version> {
    let tx = c.transaction()?;
    let id = write_version(&tx, doc_id, branch_id, seq, name, description, user_id, doc)?;
    tx.commit()?;
    get_version(c, doc_id, &id)
}

/// [`create_version`] inside the caller's transaction; returns the new id.
#[allow(clippy::too_many_arguments)]
pub fn write_version(
    tx: &Connection,
    doc_id: &str,
    branch_id: &str,
    seq: u64,
    name: &str,
    description: &str,
    user_id: &str,
    doc: &Document,
) -> ApiResult<String> {
    let id = new_id();
    tx.execute(
        "INSERT INTO versions (id, document_id, branch_id, seq, name, description, content_hash, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![id, doc_id, branch_id, seq as i64, name, description, doc.content_hash(), user_id, now_ms()],
    )?;
    // Versions are pinned snapshots: loading one never needs a replay.
    save_snapshot(tx, branch_id, seq, doc)?;
    Ok(id)
}

pub fn get_version(c: &Connection, doc_id: &str, id: &str) -> ApiResult<Version> {
    c.query_row(
        &format!("{VERSION_SELECT} WHERE v.id = ?1 AND v.document_id = ?2"),
        params![id, doc_id],
        version_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("version"))
}

pub fn list_versions(c: &Connection, doc_id: &str) -> ApiResult<Vec<Version>> {
    let mut st = c.prepare(&format!(
        "{VERSION_SELECT} WHERE v.document_id = ?1 ORDER BY v.created_at DESC"
    ))?;
    let rows = st.query_map([doc_id], version_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

// ------------------------------------------------------------------ merges

#[derive(Debug, Clone)]
pub struct MergeRecord {
    pub source_branch_id: String,
    pub target_branch_id: String,
    pub source_seq: u64,
    pub target_seq: u64,
    pub created_at: i64,
}

#[allow(clippy::too_many_arguments)]
pub fn record_merge(
    c: &Connection,
    doc_id: &str,
    source: &str,
    target: &str,
    source_seq: u64,
    target_seq: u64,
    review_id: Option<&str>,
    by: &str,
) -> ApiResult<()> {
    c.execute(
        "INSERT INTO merges (id, document_id, source_branch_id, target_branch_id, source_seq, target_seq, review_id, merged_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![new_id(), doc_id, source, target, source_seq as i64, target_seq as i64, review_id, by, now_ms()],
    )?;
    Ok(())
}

/// All merge records of a document, oldest first, for DAG merge-base traversal.
pub fn all_merges(c: &Connection, doc_id: &str) -> ApiResult<Vec<MergeRecord>> {
    let mut st = c.prepare(
        "SELECT source_branch_id, target_branch_id, source_seq, target_seq, created_at
         FROM merges WHERE document_id = ?1 ORDER BY created_at ASC, rowid ASC",
    )?;
    let rows = st.query_map([doc_id], |r| {
        Ok(MergeRecord {
            source_branch_id: r.get(0)?,
            target_branch_id: r.get(1)?,
            source_seq: r.get::<_, i64>(2)? as u64,
            target_seq: r.get::<_, i64>(3)? as u64,
            created_at: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Public merge event returned by `GET /documents/{id}/merges`.
#[derive(Debug, Clone, Serialize)]
pub struct MergeEvent {
    pub id: String,
    pub source_branch_id: String,
    pub source_branch: String,
    pub target_branch_id: String,
    pub target_branch: String,
    pub source_seq: u64,
    pub target_seq: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review_id: Option<String>,
    pub merged_by: UserRef,
    pub created_at: i64,
}

pub fn list_merges(c: &Connection, doc_id: &str) -> ApiResult<Vec<MergeEvent>> {
    let mut st = c.prepare(
        "SELECT m.id, m.source_branch_id, COALESCE(sb.name, '') AS source_name,
                m.target_branch_id, COALESCE(tb.name, '') AS target_name,
                m.source_seq, m.target_seq, m.review_id,
                m.merged_by, COALESCE(u.name, '') AS merger_name, m.created_at
         FROM merges m
         LEFT JOIN branches sb ON sb.id = m.source_branch_id
         LEFT JOIN branches tb ON tb.id = m.target_branch_id
         LEFT JOIN users u ON u.id = m.merged_by
         WHERE m.document_id = ?1
         ORDER BY m.created_at DESC, m.rowid DESC",
    )?;
    let rows = st.query_map([doc_id], |r| {
        Ok(MergeEvent {
            id: r.get(0)?,
            source_branch_id: r.get(1)?,
            source_branch: display_branch_name(r.get(2)?),
            target_branch_id: r.get(3)?,
            target_branch: display_branch_name(r.get(4)?),
            source_seq: r.get::<_, i64>(5)? as u64,
            target_seq: r.get::<_, i64>(6)? as u64,
            review_id: r.get(7)?,
            merged_by: UserRef {
                id: r.get(8)?,
                name: r.get(9)?,
            },
            created_at: r.get(10)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Most recent merge between two branches in either direction.
pub fn last_merge_between(c: &Connection, a: &str, b: &str) -> ApiResult<Option<MergeRecord>> {
    Ok(c.query_row(
        "SELECT source_branch_id, target_branch_id, source_seq, target_seq, created_at FROM merges
         WHERE (source_branch_id = ?1 AND target_branch_id = ?2) OR (source_branch_id = ?2 AND target_branch_id = ?1)
         ORDER BY created_at DESC, rowid DESC LIMIT 1",
        params![a, b],
        |r| {
            Ok(MergeRecord {
                source_branch_id: r.get(0)?,
                target_branch_id: r.get(1)?,
                source_seq: r.get::<_, i64>(2)? as u64,
                target_seq: r.get::<_, i64>(3)? as u64,
                created_at: r.get(4)?,
            })
        },
    )
    .optional()?)
}
