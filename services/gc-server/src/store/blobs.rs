//! Uploaded files (CAD imports): content-addressed bytes plus the per-document
//! list of blobs (see migration 0004).

use crate::error::ApiResult;
use crate::util::now_ms;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct BlobInfo {
    pub hash: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    pub created_by: Option<String>,
    pub created_at: i64,
}

/// blake3 hex of `data`: the blob's id.
pub fn hash(data: &[u8]) -> String {
    blake3::hash(data).to_hex().to_string()
}

/// Media type from the file name (what the download sends back).
pub fn mime_for(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "step" | "stp" | "p21" => "model/step",
        "iges" | "igs" => "model/iges",
        // R7-G: reference images and chat attachments.
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "pdf" => "application/pdf",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "txt" | "md" | "markdown" | "json" | "yaml" | "yml" | "log" | "scad" | "dxf" | "xml"
        | "ini" | "toml" => "text/plain",
        "stl" => "model/stl",
        _ => "application/octet-stream",
    }
}

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<BlobInfo> {
    Ok(BlobInfo {
        hash: r.get(0)?,
        name: r.get(1)?,
        mime: r.get(2)?,
        size: r.get(3)?,
        created_by: r.get(4)?,
        created_at: r.get(5)?,
    })
}

const COLS: &str = "hash, name, mime, size, created_by, created_at";

/// Store `data` for `doc_id`. Idempotent: the same bytes again return the
/// existing entry (with the name it was first uploaded under) and `false`.
pub fn put(
    c: &mut Connection,
    doc_id: &str,
    name: &str,
    data: &[u8],
    user_id: &str,
) -> ApiResult<(BlobInfo, bool)> {
    let tx = c.transaction()?;
    let r = put_in(&tx, doc_id, name, data, user_id)?;
    tx.commit()?;
    Ok(r)
}

/// [`put`] inside the caller's transaction.
pub fn put_in(
    tx: &Connection,
    doc_id: &str,
    name: &str,
    data: &[u8],
    user_id: &str,
) -> ApiResult<(BlobInfo, bool)> {
    let h = hash(data);
    tx.execute(
        "INSERT OR IGNORE INTO blob_data (hash, size, data) VALUES (?1, ?2, ?3)",
        params![h, data.len() as i64, data],
    )?;
    let added = tx.execute(
        "INSERT OR IGNORE INTO document_blobs (document_id, hash, name, mime, size, created_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![doc_id, h, name, mime_for(name), data.len() as i64, user_id, now_ms()],
    )? > 0;
    let info = tx.query_row(
        &format!("SELECT {COLS} FROM document_blobs WHERE document_id = ?1 AND hash = ?2"),
        params![doc_id, h],
        row,
    )?;
    Ok((info, added))
}

/// The document's entry for `hash`, if it owns that blob.
pub fn info(c: &Connection, doc_id: &str, hash: &str) -> ApiResult<Option<BlobInfo>> {
    Ok(c.query_row(
        &format!("SELECT {COLS} FROM document_blobs WHERE document_id = ?1 AND hash = ?2"),
        params![doc_id, hash],
        row,
    )
    .optional()?)
}

/// Which hashes from `wanted` are owned by `doc_id`, in a single query.
pub fn owned_hashes(c: &Connection, doc_id: &str, wanted: &[String]) -> ApiResult<Vec<String>> {
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let want: std::collections::HashSet<&str> = wanted.iter().map(String::as_str).collect();
    let mut st = c.prepare("SELECT hash FROM document_blobs WHERE document_id = ?1")?;
    let rows = st.query_map([doc_id], |r| r.get::<_, String>(0))?;
    let mut owned = Vec::new();
    for h in rows {
        let h = h?;
        if want.contains(h.as_str()) {
            owned.push(h);
        }
    }
    Ok(owned)
}

/// Bytes of `hash`, only when `doc_id` owns it: a document cannot read
/// another document's file by naming its hash.
pub fn bytes(c: &Connection, doc_id: &str, hash: &str) -> ApiResult<Option<Vec<u8>>> {
    Ok(c.query_row(
        "SELECT d.data FROM blob_data d JOIN document_blobs b ON b.hash = d.hash
         WHERE b.document_id = ?1 AND b.hash = ?2",
        params![doc_id, hash],
        |r| r.get(0),
    )
    .optional()?)
}

pub fn list(c: &Connection, doc_id: &str) -> ApiResult<Vec<BlobInfo>> {
    let mut st = c.prepare(&format!(
        "SELECT {COLS} FROM document_blobs WHERE document_id = ?1 ORDER BY created_at, hash"
    ))?;
    let rows = st.query_map([doc_id], row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Give `to` the same blobs as `from` (document duplicate).
pub fn copy_all(c: &Connection, from: &str, to: &str) -> ApiResult<usize> {
    Ok(c.execute(
        "INSERT OR IGNORE INTO document_blobs (document_id, hash, name, mime, size, created_by, created_at)
         SELECT ?2, hash, name, mime, size, created_by, created_at FROM document_blobs WHERE document_id = ?1",
        params![from, to],
    )?)
}

/// Copy only the blobs of `from` whose content hash appears in `content_json`
/// (e.g. when copying a single shared branch so private-branch or unreferenced
/// blobs do not leak).
pub fn copy_referenced(
    c: &Connection,
    from: &str,
    to: &str,
    content_json: &str,
) -> ApiResult<usize> {
    let mut st = c.prepare("SELECT hash FROM document_blobs WHERE document_id = ?1")?;
    let hashes: Vec<String> = st
        .query_map([from], |r| r.get::<_, String>(0))?
        .collect::<Result<_, _>>()?;
    let mut copied = 0;
    for h in hashes {
        if content_json.contains(&h) {
            copied += c.execute(
                "INSERT OR IGNORE INTO document_blobs (document_id, hash, name, mime, size, created_by, created_at)
                 SELECT ?2, hash, name, mime, size, created_by, created_at FROM document_blobs
                 WHERE document_id = ?1 AND hash = ?3",
                params![from, to, h],
            )?;
        }
    }
    Ok(copied)
}

/// Drop bytes that no document lists any more. Returns how many went.
pub fn collect_garbage(c: &Connection) -> ApiResult<usize> {
    Ok(c.execute(
        "DELETE FROM blob_data WHERE hash NOT IN (SELECT hash FROM document_blobs)",
        [],
    )?)
}
