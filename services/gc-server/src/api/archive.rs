//! Document archives: a whole parametric document as one ZIP a customer can
//! keep, audit, or load into another server (self-hosted or ours).
//!
//! ```text
//! manifest.json   format, schema_version, created_at, producer commit,
//!                 sha256 + size of every other file, counts, blob table
//! document.json   name, description, folder, units, project/org, branch,
//!                 tab map, versions, and `initial`: the branch at seq 0
//! ops.ndjson      every record of the branch, in seq order:
//!                 {seq, kind, undo_of, payload, author, time_ms, summary}
//! blobs/<sha256>  each uploaded file the document refers to
//! ```
//!
//! The op log is the content; `initial` is needed because a document's
//! first state (its template tabs, or a duplicate's copy) is a snapshot,
//! not ops. Blobs are named by sha256 so anyone can check them with stock
//! tools; the server's own id (blake3) is in the manifest's blob table and is
//! what the ops refer to.
//!
//! Import makes a new document in one transaction: every file's hash is
//! checked, the ops are replayed through `gc_core::apply` (the same replay
//! `vcs::doc_at` and branch sessions use, which also recomputes each inverse),
//! and the document's own id inside the content is rewritten to the new id.

use super::{audit, load_doc, Q};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::session::SessionError;
use crate::store::blobs;
use crate::store::vcs::{self, NewOp, OpKind};
use crate::util::{new_id, now_ms, validate_name};
use crate::AppState;
use axum::body::Body as RawBody;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use gc_core::{apply, Document, Op};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};

/// What this server writes and reads.
pub const SCHEMA_VERSION: u32 = 1;
const FORMAT: &str = "thrivima-document-archive";
/// Ops read from the database per query while streaming.
const PAGE: i64 = 1000;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

/// The commit this server was built from: `GC_GIT_COMMIT` at run time (set
/// by deployments), else at build time, else the checkout it runs from.
fn producer_commit() -> Option<String> {
    std::env::var("GC_GIT_COMMIT")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| option_env!("GC_GIT_COMMIT").map(str::to_string))
        .or_else(|| {
            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
            crate::wasm_stamp::git_head(&root)
        })
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FileEntry {
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BlobEntry {
    /// The archive file is `blobs/<sha256>`.
    pub sha256: String,
    /// The server's id for it (blake3), as the ops refer to it.
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Manifest {
    pub format: String,
    pub schema_version: u32,
    pub created_at: i64,
    #[serde(default)]
    pub producer: Value,
    pub document_id: String,
    pub branch: String,
    pub head_seq: u64,
    pub counts: BTreeMap<String, u64>,
    pub files: BTreeMap<String, FileEntry>,
    #[serde(default)]
    pub blobs: Vec<BlobEntry>,
}

/// One line of `ops.ndjson`.
#[derive(Serialize, Deserialize, Debug)]
pub struct ArchivedOp {
    pub seq: u64,
    pub kind: OpKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_of: Option<u64>,
    pub payload: Value,
    pub author: Value,
    pub time_ms: i64,
    #[serde(default)]
    pub summary: String,
}

#[derive(Deserialize)]
pub struct ArchiveQ {
    /// Branch to export (default: the document's default branch).
    pub branch: Option<String>,
}

// ------------------------------------------------------------------ export

/// Bytes the ZIP writer produces, sent to the response in chunks.
struct ChanWriter {
    tx: tokio::sync::mpsc::Sender<Result<axum::body::Bytes, std::io::Error>>,
    buf: Vec<u8>,
}

impl ChanWriter {
    const CHUNK: usize = 256 * 1024;

    fn push(&mut self) -> std::io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        let chunk = axum::body::Bytes::from(std::mem::take(&mut self.buf));
        self.tx
            .blocking_send(Ok(chunk))
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "client went away"))
    }
}

impl Write for ChanWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.buf.extend_from_slice(data);
        if self.buf.len() >= Self::CHUNK {
            self.push()?;
        }
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.push()
    }
}

/// A ZIP entry being written, hashed on the way.
struct Hashing<'a> {
    inner: &'a mut ArchiveZip,
    hash: Sha256,
    bytes: u64,
}

impl Write for Hashing<'_> {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(data)?;
        self.hash.update(&data[..n]);
        self.bytes += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

fn zerr(e: impl std::fmt::Display) -> ApiError {
    ApiError::internal(format!("archive: {e}"))
}

/// `GET /documents/{id}/archive[?branch=]`: the document as a ZIP, streamed.
/// Needs export permission (it is the whole model), and is audited.
pub async fn export(
    State(st): State<AppState>,
    ctx: Ctx,
    axum::extract::Path(id): axum::extract::Path<String>,
    Q(q): Q<ArchiveQ>,
) -> ApiResult<Response> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    if !access.can_export {
        audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "export.denied",
            "document",
            Some(id),
            &ctx.ip,
            json!({ "format": "archive" }),
        )
        .await?;
        return Err(ApiError::forbidden(
            "you do not have export permission on this document",
        ));
    }
    let did = id.clone();
    let want = q.branch.clone();
    let br = st
        .db
        .call(move |c| match want {
            Some(b) => vcs::resolve_branch(c, &did, &b),
            None => vcs::list_branches(c, &did)?
                .into_iter()
                .next()
                .ok_or_else(|| ApiError::not_found("branch")),
        })
        .await?;
    // The session's head, so ops still in flight are not half-included.
    let (head_seq, head) = st
        .hub
        .head(&id, &br.id)
        .await
        .map_err(|e: SessionError| ApiError::from(e))?;
    let (bid, did) = (br.id.clone(), id.clone());
    let (initial, versions, doc_blobs) = st
        .db
        .call(move |c| {
            let initial = vcs::doc_at(c, &bid, 0)?;
            let versions: Vec<Value> = vcs::list_versions(c, &did)?
                .into_iter()
                .filter(|v| v.branch_id == bid && v.seq <= head_seq)
                .map(|v| json!({ "name": v.name, "description": v.description, "seq": v.seq }))
                .collect();
            Ok((initial, versions, blobs::list(c, &did)?))
        })
        .await?;
    audit(
        &st,
        Some(info.org_id.clone()),
        Some(ctx.user.id.clone()),
        "export",
        "document",
        Some(id.clone()),
        &ctx.ip,
        json!({ "format": "archive", "branch": br.name, "seq": head_seq }),
    )
    .await?;

    let mut tabs: Vec<_> = head.tabs.values().collect();
    tabs.sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
    let tab_map: Vec<Value> = tabs
        .iter()
        .map(|t| {
            let kind = serde_json::to_value(&t.kind).unwrap_or(Value::Null);
            json!({ "id": t.id, "name": t.name, "type": kind.get("type").cloned().unwrap_or(Value::Null), "order": t.order })
        })
        .collect();
    let document = json!({
        "schema_version": SCHEMA_VERSION,
        "id": id,
        "name": info.name,
        "description": info.description,
        "folder": info.folder,
        "units": head.units,
        "variables": head.variables,
        "project": { "id": info.project_id, "name": info.project_name },
        "org": { "id": info.org_id },
        "branch": { "name": br.name, "head_seq": head_seq, "protected": br.protected },
        "tabs": tab_map,
        "versions": versions,
        "initial": initial,
    });
    let file_name = format!(
        "{}.thrivima.zip",
        info.name
            .replace(|c: char| !c.is_alphanumeric() && c != '-' && c != '_', "_")
    );

    let (tx, rx) = tokio::sync::mpsc::channel(4);
    let db = st.db.clone();
    let rt = tokio::runtime::Handle::current();
    let (doc_id, branch_id, branch_name) = (id.clone(), br.id.clone(), br.name.clone());
    let err_tx = tx.clone();
    tokio::task::spawn_blocking(move || {
        let run = || -> ApiResult<()> {
            let mut zip = zip::ZipWriter::new_stream(ChanWriter {
                tx,
                buf: Vec::with_capacity(ChanWriter::CHUNK),
            });
            let mut files = BTreeMap::new();
            put_entry(&mut zip, &mut files, "document.json", |w| {
                serde_json::to_writer_pretty(w, &document)?;
                Ok(())
            })?;

            // Ops, page by page; meanwhile note which blobs they name.
            let mut referenced: BTreeSet<String> = BTreeSet::new();
            let note_refs = |text: &str, referenced: &mut BTreeSet<String>| {
                for b in &doc_blobs {
                    if !referenced.contains(&b.hash) && text.contains(&b.hash) {
                        referenced.insert(b.hash.clone());
                    }
                }
            };
            note_refs(
                &serde_json::to_string(&document["initial"])?,
                &mut referenced,
            );
            let mut n_ops = 0u64;
            put_entry(&mut zip, &mut files, "ops.ndjson", |w| {
                let mut after = 0u64;
                while after < head_seq {
                    let (bid, upto) = (branch_id.clone(), head_seq);
                    let page = rt.block_on(db.call(move |c| op_page(c, &bid, after, upto)))?;
                    if page.is_empty() {
                        return Err(ApiError::internal(format!(
                            "op log has a gap after seq {after}"
                        )));
                    }
                    for (rec, raw) in page {
                        if rec.seq != after + 1 {
                            return Err(ApiError::internal(format!(
                                "op log has a gap: seq {} follows {after}",
                                rec.seq
                            )));
                        }
                        note_refs(&raw, &mut referenced);
                        serde_json::to_writer(&mut *w, &rec)?;
                        w.write_all(b"\n").map_err(zerr)?;
                        after = rec.seq;
                        n_ops += 1;
                    }
                }
                Ok(())
            })?;

            // One blob in memory at a time.
            let mut blob_table = Vec::new();
            for b in doc_blobs.iter().filter(|b| referenced.contains(&b.hash)) {
                let (did, h) = (doc_id.clone(), b.hash.clone());
                let data = rt
                    .block_on(db.call(move |c| blobs::bytes(c, &did, &h)))?
                    .ok_or_else(|| ApiError::internal(format!("blob {} is missing", b.hash)))?;
                let sha = sha256_hex(&data);
                let name = format!("blobs/{sha}");
                if !files.contains_key(&name) {
                    put_entry(&mut zip, &mut files, &name, |w| {
                        w.write_all(&data).map_err(zerr)
                    })?;
                }
                blob_table.push(BlobEntry {
                    sha256: sha,
                    id: b.hash.clone(),
                    name: b.name.clone(),
                    mime: b.mime.clone(),
                    size: data.len() as u64,
                });
            }

            let manifest = Manifest {
                format: FORMAT.into(),
                schema_version: SCHEMA_VERSION,
                created_at: now_ms(),
                producer: json!({
                    "server": concat!("gc-server ", env!("CARGO_PKG_VERSION")),
                    "commit": producer_commit(),
                }),
                document_id: doc_id.clone(),
                branch: branch_name.clone(),
                head_seq,
                counts: BTreeMap::from([
                    ("ops".into(), n_ops),
                    ("blobs".into(), blob_table.len() as u64),
                    ("tabs".into(), tabs_len(&document)),
                    (
                        "versions".into(),
                        document["versions"]
                            .as_array()
                            .map_or(0, |v| v.len() as u64),
                    ),
                ]),
                files,
                blobs: blob_table,
            };
            // Last, so it can list every other file's hash.
            zip.start_file("manifest.json", entry_options())
                .map_err(zerr)?;
            serde_json::to_writer_pretty(&mut zip, &manifest)?;
            let mut w = zip.finish().map_err(zerr)?;
            w.flush().map_err(zerr)?;
            Ok(())
        };
        if let Err(e) = run() {
            tracing::warn!(error = %e, "document archive export failed mid-stream");
            // The client sees a broken download, not a valid-looking ZIP.
            let _ = err_tx.blocking_send(Err(std::io::Error::other(e.to_string())));
        }
    });
    let stream =
        futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|x| (x, rx)) });
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{file_name}\""),
            ),
        ],
        RawBody::from_stream(stream),
    )
        .into_response())
}

type ArchiveZip = zip::ZipWriter<zip::write::StreamWriter<ChanWriter>>;

fn entry_options() -> zip::write::SimpleFileOptions {
    zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .large_file(true)
}

/// Write one ZIP entry and record its sha256 and size for the manifest.
fn put_entry(
    zip: &mut ArchiveZip,
    files: &mut BTreeMap<String, FileEntry>,
    name: &str,
    write: impl FnOnce(&mut Hashing<'_>) -> ApiResult<()>,
) -> ApiResult<()> {
    zip.start_file(name, entry_options()).map_err(zerr)?;
    let mut h = Hashing {
        inner: zip,
        hash: Sha256::new(),
        bytes: 0,
    };
    write(&mut h)?;
    files.insert(
        name.to_string(),
        FileEntry {
            sha256: hex(&h.hash.finalize()),
            bytes: h.bytes,
        },
    );
    Ok(())
}

fn tabs_len(document: &Value) -> u64 {
    document["tabs"].as_array().map_or(0, |t| t.len() as u64)
}

/// One page of the op log as archive lines, with each op's raw JSON (for
/// spotting blob references without re-serialising).
fn op_page(
    c: &mut rusqlite::Connection,
    branch_id: &str,
    after: u64,
    upto: u64,
) -> ApiResult<Vec<(ArchivedOp, String)>> {
    let mut st = c.prepare(
        "SELECT o.seq, o.kind, o.undo_of, o.op, o.user_id, COALESCE(u.name, ''), o.time_ms, o.summary
         FROM ops o LEFT JOIN users u ON u.id = o.user_id
         WHERE o.branch_id = ?1 AND o.seq > ?2 AND o.seq <= ?3 ORDER BY o.seq LIMIT ?4",
    )?;
    let rows = st.query_map(
        rusqlite::params![branch_id, after as i64, upto as i64, PAGE],
        |r| {
            Ok((
                r.get::<_, i64>(0)? as u64,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, String>(7)?,
            ))
        },
    )?;
    let mut out = Vec::new();
    for row in rows {
        let (seq, kind, undo_of, op, uid, uname, time_ms, summary) = row?;
        let rec = ArchivedOp {
            seq,
            kind: OpKind::parse(&kind),
            undo_of: undo_of.map(|v| v as u64),
            payload: serde_json::from_str(&op)?,
            author: json!({ "id": uid, "name": uname }),
            time_ms,
            summary,
        };
        out.push((rec, op));
    }
    Ok(out)
}

// ------------------------------------------------------------------ import

#[derive(Deserialize)]
pub struct ImportQ {
    /// Project to create the document in.
    pub project_id: String,
    /// Name for the new document (default: the archived name).
    pub name: Option<String>,
}

/// Everything an archive holds, checked and replayed, ready to insert.
pub struct Prepared {
    pub manifest: Manifest,
    pub name: String,
    pub description: String,
    pub folder: String,
    pub initial: Document,
    pub records: Vec<NewOp>,
    pub head: Document,
    pub blobs: Vec<(BlobEntry, Vec<u8>)>,
    pub versions: Vec<(String, String, u64)>,
}

fn bad(msg: impl Into<String>) -> ApiError {
    ApiError::bad(msg.into())
}

/// The file part of a `multipart/form-data` body (the first part with a
/// filename, else one named `file` or `archive`).
fn multipart_file(content_type: &str, body: &[u8]) -> ApiResult<Vec<u8>> {
    let boundary = content_type
        .split(';')
        .find_map(|p| {
            let (k, v) = p.trim().split_once('=')?;
            k.trim()
                .eq_ignore_ascii_case("boundary")
                .then_some(v.trim())
        })
        .map(|b| b.trim_matches('"'))
        .filter(|b| !b.is_empty())
        .ok_or_else(|| bad("multipart body without a boundary"))?;
    let delim = format!("--{boundary}");
    let find = |hay: &[u8], needle: &[u8], from: usize| -> Option<usize> {
        hay.get(from..)?
            .windows(needle.len())
            .position(|w| w == needle)
            .map(|p| p + from)
    };
    let mut at = find(body, delim.as_bytes(), 0).ok_or_else(|| bad("empty multipart body"))?;
    let mut fallback = None;
    loop {
        let start = at + delim.len();
        if body.get(start..start + 2) == Some(b"--") {
            break;
        }
        let head_end = find(body, b"\r\n\r\n", start).ok_or_else(|| bad("bad multipart part"))?;
        let headers = String::from_utf8_lossy(&body[start..head_end]).to_ascii_lowercase();
        let data_start = head_end + 4;
        let next = find(body, format!("\r\n{delim}").as_bytes(), data_start)
            .ok_or_else(|| bad("unterminated multipart part"))?;
        let data = &body[data_start..next];
        if headers.contains("filename=") {
            return Ok(data.to_vec());
        }
        if headers.contains("name=\"file\"") || headers.contains("name=\"archive\"") {
            fallback = Some(data.to_vec());
        }
        at = next + 2;
    }
    fallback.ok_or_else(|| bad("the multipart body has no file part"))
}

/// A server document id: a UUID in its 36-character text form.
fn is_doc_id(s: &str) -> bool {
    uuid::Uuid::parse_str(s).is_ok() && s.len() == 36
}

fn read_entry<R: Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    name: &str,
    limit: u64,
) -> ApiResult<Vec<u8>> {
    let f = zip
        .by_name(name)
        .map_err(|_| bad(format!("the archive has no {name}")))?;
    if f.size() > limit {
        return Err(ApiError::TooLarge(format!(
            "{name} unpacks to {} bytes, more than this server accepts",
            f.size()
        )));
    }
    let cap = usize::try_from(f.size())
        .unwrap_or(usize::MAX)
        .min(64 * 1024);
    let mut out = Vec::with_capacity(cap);
    f.take(limit.saturating_add(1))
        .read_to_end(&mut out)
        .map_err(|e| bad(format!("{name} cannot be unpacked: {e}")))?;
    if out.len() as u64 > limit {
        return Err(ApiError::TooLarge(format!(
            "{name} unpacks to more than {limit} bytes, more than this server accepts"
        )));
    }
    Ok(out)
}

/// Unpack, verify and replay an archive. `new_id` replaces the archived
/// document id wherever the content names it (instances of the document's
/// own parts carry it). Pure: no database.
pub fn prepare(bytes: &[u8], new_id: &str, user_id: &str, limit: u64) -> ApiResult<Prepared> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|e| bad(format!("not a ZIP archive: {e}")))?;
    let mbytes = read_entry(&mut zip, "manifest.json", 64 << 20)?;
    let head: Value = serde_json::from_slice(&mbytes)
        .map_err(|e| bad(format!("manifest.json is not JSON: {e}")))?;
    if head.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err(bad(format!(
            "this is not a {FORMAT} (manifest.json format)"
        )));
    }
    let v = head.get("schema_version").and_then(Value::as_u64);
    if v != Some(SCHEMA_VERSION as u64) {
        return Err(bad(format!(
            "the archive is schema_version {}, and this server reads schema_version {SCHEMA_VERSION}",
            v.map_or("(missing)".to_string(), |v| v.to_string())
        )));
    }
    let manifest: Manifest =
        serde_json::from_value(head).map_err(|e| bad(format!("manifest.json: {e}")))?;

    // Each file may unpack to `limit`, all of them together to 4 × that:
    // room for well-compressing STEP files, not for a ZIP bomb.
    let mut budget = limit.saturating_mul(4);
    let mut checked = |name: &str| -> ApiResult<Vec<u8>> {
        let want = manifest
            .files
            .get(name)
            .ok_or_else(|| bad(format!("manifest.json does not list {name}")))?;
        let data = read_entry(&mut zip, name, limit.min(budget))?;
        budget = budget.saturating_sub(data.len() as u64);
        let got = sha256_hex(&data);
        if got != want.sha256 {
            return Err(bad(format!(
                "{name} is damaged: sha256 {got}, manifest says {}",
                want.sha256
            )));
        }
        Ok(data)
    };
    let doc_bytes = checked("document.json")?;
    let ops_bytes = checked("ops.ndjson")?;
    let mut blob_data = Vec::new();
    for b in &manifest.blobs {
        let data = checked(&format!("blobs/{}", b.sha256))?;
        // The ops name the blob by the server's id: it has to match too.
        if blobs::hash(&data) != b.id {
            return Err(bad(format!(
                "blobs/{} does not match its id {} (ops refer to it by that id)",
                b.sha256, b.id
            )));
        }
        blob_data.push((b.clone(), data));
    }

    // Only a real document id is rewritten: a short one ("a") would rewrite
    // every occurrence of that text in the content.
    let old_id = manifest.document_id.clone();
    if !is_doc_id(&old_id) {
        return Err(bad(format!(
            "manifest.json document_id {old_id:?} is not a document id"
        )));
    }
    let rewrite = |text: &str| -> String { text.replace(&old_id, new_id) };
    let document: Value =
        serde_json::from_slice(&doc_bytes).map_err(|e| bad(format!("document.json: {e}")))?;
    let initial_text = rewrite(&serde_json::to_string(&document["initial"])?);
    let mut initial: Document = serde_json::from_str(&initial_text)
        .map_err(|e| bad(format!("document.json initial: {e}")))?;
    initial.id = new_id.to_string();

    let mut head_doc = initial.clone();
    let mut records = Vec::new();
    let text = std::str::from_utf8(&ops_bytes).map_err(|_| bad("ops.ndjson is not UTF-8"))?;
    for (i, line) in text.lines().filter(|l| !l.trim().is_empty()).enumerate() {
        let rec: ArchivedOp = serde_json::from_str(line)
            .map_err(|e| bad(format!("ops.ndjson line {}: {e}", i + 1)))?;
        let want = i as u64 + 1;
        if rec.seq != want {
            return Err(bad(format!(
                "ops.ndjson line {} has seq {}, expected {want}: the log must be complete and in order",
                i + 1,
                rec.seq
            )));
        }
        let op: Op = serde_json::from_str(&rewrite(&rec.payload.to_string()))
            .map_err(|e| bad(format!("op seq {} is not a valid op here: {e}", rec.seq)))?;
        let inverse = apply(&mut head_doc, &op)
            .map_err(|e| bad(format!("op seq {} does not apply: {e}", rec.seq)))?;
        records.push(NewOp {
            seq: rec.seq,
            client: 0,
            // History belongs to whoever imports it; the archive keeps the
            // original authors.
            user_id: user_id.to_string(),
            time_ms: rec.time_ms,
            op,
            inverse,
            undo_of: rec.undo_of,
            kind: rec.kind,
            summary: rec.summary,
        });
    }
    if records.len() as u64 != manifest.head_seq {
        return Err(bad(format!(
            "ops.ndjson has {} records but the manifest's head_seq is {}",
            records.len(),
            manifest.head_seq
        )));
    }
    let versions = document["versions"]
        .as_array()
        .map(|vs| {
            vs.iter()
                .filter_map(|v| {
                    Some((
                        v["name"].as_str()?.to_string(),
                        v["description"].as_str().unwrap_or("").to_string(),
                        v["seq"].as_u64().filter(|&s| s <= manifest.head_seq)?,
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let s = |k: &str| document[k].as_str().unwrap_or("").to_string();
    Ok(Prepared {
        name: s("name"),
        description: s("description"),
        folder: s("folder"),
        initial,
        records,
        head: head_doc,
        blobs: blob_data,
        versions,
        manifest,
    })
}

/// `POST /documents/import-archive?project_id=…[&name=…]`: the ZIP as the
/// raw body (or a multipart file part). Creates a new document.
pub async fn import(
    State(st): State<AppState>,
    ctx: Ctx,
    Q(q): Q<ImportQ>,
    headers: HeaderMap,
    body: RawBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    // Check project permissions and billing quota BEFORE reading/unpacking the archive body.
    {
        let (uid, pid, st2) = (ctx.uid().to_string(), q.project_id.clone(), st.clone());
        st.db
            .call(move |c| {
                let pa = crate::store::access::project(c, &uid, &pid)?;
                if pa.is_none() && !crate::store::access::project_visible(c, &uid, &pid)? {
                    return Err(ApiError::not_found("project"));
                }
                if !pa.is_some_and(|a| a.can_edit()) {
                    return Err(ApiError::forbidden(
                        "project editor role required to create documents",
                    ));
                }
                let org_id: String =
                    c.query_row("SELECT org_id FROM projects WHERE id = ?1", [&pid], |r| {
                        r.get(0)
                    })?;
                st2.plugin.check_can_create_doc(
                    c,
                    &uid,
                    Some(&org_id),
                    &crate::plugin::TabCounts::default(),
                )
            })
            .await?;
    }
    // An archive holds several uploads' worth of files.
    let limit_mb = st.config.max_upload_mb.saturating_mul(4);
    let limit = usize::try_from(limit_mb.saturating_mul(1 << 20)).unwrap_or(usize::MAX);
    let raw = axum::body::to_bytes(body, limit).await.map_err(|_| {
        ApiError::TooLarge(format!(
            "the archive is larger than this server accepts ({limit_mb} MB)"
        ))
    })?;
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let new = new_id();
    let (nid, uid) = (new.clone(), ctx.uid().to_string());
    let p = tokio::task::spawn_blocking(move || {
        let owned;
        let bytes: &[u8] = if ct
            .trim_start()
            .to_ascii_lowercase()
            .starts_with("multipart/form-data")
        {
            owned = multipart_file(&ct, &raw)?;
            &owned
        } else {
            &raw
        };
        if bytes.is_empty() {
            return Err(bad("the archive is empty"));
        }
        prepare(bytes, &nid, &uid, limit as u64)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))??;

    let name = validate_name(
        "document name",
        q.name.as_deref().unwrap_or(if p.name.is_empty() {
            "Imported document"
        } else {
            &p.name
        }),
        200,
    )?;
    // No op renames a document, so the name is the same at every seq.
    let mut initial = p.initial;
    initial.name = name.clone();
    let mut head = p.head;
    head.name = name.clone();
    let source = json!({
        "document_id": p.manifest.document_id,
        "branch": p.manifest.branch,
        "schema_version": p.manifest.schema_version,
        "producer": p.manifest.producer,
    });
    let (n_ops, n_blobs, n_versions) = (p.records.len(), p.blobs.len(), p.versions.len());
    let tabs = head.tabs.len();
    let every = st.config.snapshot_every.max(1);
    let (records, blob_data, versions) = (p.records, p.blobs, p.versions);
    let (did, uid) = (new.clone(), ctx.uid().to_string());
    let detail = super::documents::insert_doc_with(
        &st,
        ctx.uid(),
        &q.project_id,
        &name,
        &p.description,
        &p.folder,
        initial.clone(),
        move |tx, main| {
            for (b, data) in &blob_data {
                let safe_name = super::blobs::sanitize_file_name(&b.name)
                    .unwrap_or_else(|| "file.bin".to_string());
                blobs::put_in(tx, &did, &safe_name, data, &uid)?;
            }
            // Re-walk the states for snapshots and versions: cheaper than
            // keeping every intermediate document.
            let wanted: BTreeSet<u64> = versions.iter().map(|v| v.2).collect();
            let mut doc = initial;
            let mut at: BTreeMap<u64, Document> = BTreeMap::new();
            if wanted.contains(&0) {
                at.insert(0, doc.clone());
            }
            let last = records.len() as u64;
            for rec in &records {
                apply(&mut doc, &rec.op).map_err(|e| {
                    ApiError::internal(format!("replay diverged at seq {}: {e}", rec.seq))
                })?;
                let snap = rec.seq.is_multiple_of(every) || rec.seq == last;
                vcs::write_op(tx, &main.id, &did, rec, snap.then_some(&doc))?;
                if wanted.contains(&rec.seq) {
                    at.insert(rec.seq, doc.clone());
                }
            }
            debug_assert_eq!(doc.content_hash(), head.content_hash());
            crate::store::links::refresh_branch(tx, &did, &main.id, &doc)?;
            for (name, desc, seq) in &versions {
                if let Some(d) = at.get(seq) {
                    vcs::write_version(tx, &did, &main.id, *seq, name, desc, &uid, d)?;
                }
            }
            Ok(())
        },
    )
    .await?;
    audit(
        &st,
        Some(detail.info.org_id.clone()),
        Some(ctx.user.id.clone()),
        "document.import_archive",
        "document",
        Some(new.clone()),
        &ctx.ip,
        json!({ "source": source, "ops": n_ops, "blobs": n_blobs }),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "document_id": new,
            "name": name,
            "branch": "main",
            "head_seq": n_ops,
            "tabs": tabs,
            "ops": n_ops,
            "blobs": n_blobs,
            "versions": n_versions,
            "verified": true,
            "source": source,
        })),
    ))
}
