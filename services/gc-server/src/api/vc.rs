//! Version control: branches, op log/history, micro-versions, versions, diff, merge.

use super::{audit, load_doc, require, Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::perm::Access;
use crate::session::{Applied, Edit, SessionError, StepTo, Stepped};
use crate::store::docs::DocInfo;
use crate::store::vcs::{self, Branch, HistoryEntry, Version};
use crate::util::validate_name;
use crate::vcs::diff::{diff as doc_diff, ops_between, DocDiff};
use crate::vcs::merge::{merge3, Conflict, Resolution};
use crate::vcs::refs::{self, Ref};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use gc_core::{Document, Op, TabKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};

pub async fn branch(st: &AppState, doc_id: &str, b: &str) -> ApiResult<Branch> {
    let (d, b) = (doc_id.to_string(), b.to_string());
    st.db.call(move |c| vcs::resolve_branch(c, &d, &b)).await
}

/// A resolved ref: the branch it lives on, the seq, and the document state.
pub struct Resolved {
    pub label: String,
    pub branch: Branch,
    pub seq: u64,
    pub doc: Document,
}

#[derive(Serialize)]
pub struct RefInfo {
    #[serde(rename = "ref")]
    pub label: String,
    pub branch: String,
    pub branch_id: String,
    pub seq: u64,
    pub content_hash: String,
}

impl Resolved {
    fn info(&self) -> RefInfo {
        RefInfo {
            label: self.label.clone(),
            branch: vcs::display_branch_name(self.branch.name.clone()),
            branch_id: self.branch.id.clone(),
            seq: self.seq,
            content_hash: self.doc.content_hash(),
        }
    }
}

pub async fn resolve_ref(st: &AppState, doc_id: &str, r: &str) -> ApiResult<Resolved> {
    let parsed = refs::parse(r).map_err(ApiError::BadRequest)?;
    let d = doc_id.to_string();
    match parsed {
        Ref::Branch(name) => {
            let b = branch(st, doc_id, &name).await?;
            let (seq, doc) = st.hub.head(doc_id, &b.id).await?;
            Ok(Resolved {
                label: format!("branch:{}", b.name),
                branch: b,
                seq,
                doc,
            })
        }
        Ref::Version(id) => {
            let (branch, v, doc) = st
                .db
                .call(move |c| {
                    let v = vcs::get_version(c, &d, &id)?;
                    let doc = vcs::doc_at(c, &v.branch_id, v.seq)?;
                    Ok((vcs::get_branch(c, &v.branch_id)?, v, doc))
                })
                .await?;
            Ok(Resolved {
                label: format!("version:{}", v.id),
                branch,
                seq: v.seq,
                doc,
            })
        }
        Ref::Seq(name, seq) => {
            let (branch, doc) = st
                .db
                .call(move |c| {
                    let b = vcs::resolve_branch(c, &d, &name)?;
                    let doc = vcs::doc_at(c, &b.id, seq)?;
                    Ok((b, doc))
                })
                .await?;
            Ok(Resolved {
                label: format!("seq:{}:{seq}", branch.name),
                branch,
                seq,
                doc,
            })
        }
    }
}

// ------------------------------------------------------------------ branches

pub async fn list_branches(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<Branch>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(st.db.call(move |c| vcs::list_branches(c, &id)).await?))
}

#[derive(Deserialize)]
pub struct CreateBranchReq {
    pub name: String,
    /// Ref to branch from: `branch:<name>` (its current head), `version:<id>`
    /// or `seq:<branch>:<n>`. Default: `branch:main`.
    pub from: Option<String>,
}

pub async fn create_branch(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<CreateBranchReq>,
) -> ApiResult<(StatusCode, Json<Branch>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to create branches")?;
    let name = vcs::validate_branch_name(&req.name)?;
    let from = resolve_ref(&st, &id, req.from.as_deref().unwrap_or("branch:main")).await?;
    let (did, uid) = (id.clone(), ctx.user.id.clone());
    let (base_branch, base_seq) = (from.branch.id.clone(), from.seq);
    let doc = from.doc;
    let b = st
        .db
        .call(move |c| {
            vcs::create_branch(c, &did, &name, &uid, Some((&base_branch, base_seq)), &doc)
        })
        .await?;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "branch.create",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "branch": b.name, "from": from.label }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(b)))
}

#[derive(Serialize)]
pub struct BranchHead {
    #[serde(flatten)]
    pub branch: Branch,
    pub seq: u64,
    pub content_hash: String,
    pub doc: Document,
}

pub async fn get_branch(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
) -> ApiResult<Json<BranchHead>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let (seq, doc) = st.hub.head(&id, &br.id).await?;
    let mut br = br;
    br.head_seq = seq;
    Ok(Json(BranchHead {
        branch: br,
        seq,
        content_hash: doc.content_hash(),
        doc,
    }))
}

#[derive(Deserialize)]
pub struct UpdateBranchReq {
    pub name: Option<String>,
    pub protected: Option<bool>,
}

pub async fn update_branch(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<UpdateBranchReq>,
) -> ApiResult<Json<Branch>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    if req.name.is_some() {
        require(access.can_edit(), "editor role required to rename branches")?;
    }
    if req.protected.is_some() {
        require(
            access.can_manage(),
            "document owner or org admin required to change branch protection",
        )?;
    }
    let name = req
        .name
        .as_deref()
        .map(vcs::validate_branch_name)
        .transpose()?;
    let bid = br.id.clone();
    let n2 = name.clone();
    let updated = st
        .db
        .call(move |c| {
            if let Some(n) = &n2 {
                vcs::rename_branch(c, &bid, n)?;
            }
            if let Some(p) = req.protected {
                vcs::set_protected(c, &bid, p)?;
            }
            vcs::get_branch(c, &bid)
        })
        .await?;
    if let Some(n) = &name {
        st.hub.renamed(&br.id, n).await;
    }
    if let Some(p) = req.protected {
        st.hub.set_protected(&br.id, p).await;
        audit(
            &st,
            Some(info.org_id.clone()),
            Some(ctx.user.id.clone()),
            "branch.protect",
            "document",
            Some(id.clone()),
            &ctx.ip,
            json!({ "branch": updated.name, "protected": p }),
        )
        .await?;
    }
    if let Some(n) = name {
        audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "branch.rename",
            "document",
            Some(id),
            &ctx.ip,
            json!({ "old": br.name, "new": n }),
        )
        .await?;
    }
    Ok(Json(updated))
}

/// Delete a branch (document owner / org admin). The default branch and
/// branches with open reviews cannot be deleted.
pub async fn delete_branch(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_manage(),
        "document owner or org admin required to delete branches",
    )?;
    let br = branch(&st, &id, &b).await?;
    let (did, bid) = (id.clone(), br.id.clone());
    st.db
        .call(move |c| {
            let default = vcs::list_branches(c, &did)?.into_iter().next();
            if default.is_some_and(|d| d.id == bid) {
                return Err(ApiError::conflict("the default branch cannot be deleted"));
            }
            let open = vcs::open_reviews_on(c, &bid)?;
            if open > 0 {
                return Err(ApiError::conflict(format!(
                    "the branch has {open} open design review(s); close or merge them first"
                )));
            }
            vcs::delete_branch(c, &bid)
        })
        .await?;
    st.hub.close_branch(&br.id, "branch deleted").await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "branch.delete",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "branch": br.name, "branch_id": br.id, "head_seq": br.head_seq }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PostOpReq {
    pub op: Op,
    /// What history calls the edit (e.g. "Assistant: added 4 holes"),
    /// instead of the generated summary.
    #[serde(default)]
    pub label: Option<String>,
}

/// Apply one op through the branch session (same path as WebSocket ops).
pub async fn post_op(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<PostOpReq>,
) -> ApiResult<Json<Applied>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let applied = st
        .hub
        .edit(
            &id,
            &br.id,
            0,
            ctx.uid(),
            access,
            None,
            Edit::Op {
                op: req.op,
                summary: crate::vcs::summary::clean_label(req.label.as_deref()),
                bypass_protection: false,
                expect_seq: None,
                base: None,
                op_id: None,
            },
        )
        .await?;
    Ok(Json(applied))
}

/// Most records one undo/redo call may revert (the per-user stack depth).
const MAX_STEP: u32 = 500;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct StepReq {
    /// How many of your own edits (default 1).
    #[serde(default)]
    pub count: Option<u32>,
    /// Undo only: undo your edits back to the state at this seq. Refused
    /// (409) when the branch moved past it by someone else's edit.
    #[serde(default)]
    pub to_seq: Option<u64>,
}

#[derive(Serialize)]
pub struct StepResp {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undone: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub redone: Option<usize>,
    pub head_seq: u64,
    /// The records appended, in order: `{seq, kind, of, summary}`.
    pub ops: Vec<crate::session::SteppedOp>,
}

async fn step(
    st: &AppState,
    ctx: &Ctx,
    id: &str,
    b: &str,
    req: StepReq,
    redo: bool,
) -> ApiResult<Json<StepResp>> {
    let (_, access) = load_doc(st, ctx.uid(), id, false).await?;
    let br = branch(st, id, b).await?;
    let to = match (req.count, req.to_seq) {
        (Some(_), Some(_)) => return Err(ApiError::bad("pass count or to_seq, not both")),
        (_, Some(s)) => StepTo::Seq(s),
        (Some(n), None) if n == 0 || n > MAX_STEP => {
            return Err(ApiError::bad(format!("count must be 1..={MAX_STEP}")))
        }
        (n, None) => StepTo::Count(n.unwrap_or(1) as usize),
    };
    let Stepped { head_seq, ops } = st.hub.step(id, &br.id, ctx.uid(), access, redo, to).await?;
    let n = ops.len();
    Ok(Json(StepResp {
        undone: (!redo).then_some(n),
        redone: redo.then_some(n),
        head_seq,
        ops,
    }))
}

/// `POST …/branches/{b}/undo`: your own edits on this branch, newest first,
/// each reverted by its stored inverse as a new record (as Ctrl+Z does over
/// the WebSocket). All or nothing.
pub async fn undo(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    body: axum::body::Bytes,
) -> ApiResult<Json<StepResp>> {
    step(&st, &ctx, &id, &b, step_req(&body)?, false).await
}

/// `POST …/branches/{b}/redo`: re-applies your most recent undos.
pub async fn redo(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    body: axum::body::Bytes,
) -> ApiResult<Json<StepResp>> {
    step(&st, &ctx, &id, &b, step_req(&body)?, true).await
}

/// An empty (or `null`) body means one step.
fn step_req(body: &[u8]) -> ApiResult<StepReq> {
    if body.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(StepReq::default());
    }
    serde_json::from_slice::<Option<StepReq>>(body)
        .map(Option::unwrap_or_default)
        .map_err(|e| ApiError::bad(format!("invalid body: {e}")))
}

#[derive(Deserialize)]
pub struct HistoryQ {
    /// Return ops with `seq < before` (default: from the head).
    pub before: Option<u64>,
    /// Default 50, max 500.
    pub limit: Option<i64>,
}

#[derive(Serialize)]
pub struct HistoryResp {
    pub branch: String,
    pub head_seq: u64,
    /// Newest first.
    pub ops: Vec<HistoryEntry>,
    /// Pass as `before` to fetch the next (older) page; `null` at the start of history.
    pub next_before: Option<u64>,
}

pub async fn history(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Q(q): Q<HistoryQ>,
) -> ApiResult<Json<HistoryResp>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let bid = br.id.clone();
    let ops = st
        .db
        .call(move |c| vcs::history(c, &bid, q.before, limit))
        .await?;
    let next_before = ops
        .last()
        .filter(|e| e.seq > 1 && ops.len() as i64 == limit)
        .map(|e| e.seq);
    let head = st.db.call(move |c| vcs::get_branch(c, &br.id)).await?;
    Ok(Json(HistoryResp {
        branch: head.name,
        head_seq: head.head_seq,
        ops,
        next_before,
    }))
}

pub async fn at_seq(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b, seq)): Path<(String, String, u64)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let bid = br.id.clone();
    let doc = st.db.call(move |c| vcs::doc_at(c, &bid, seq)).await?;
    Ok(Json(json!({
        "branch": br.name,
        "seq": seq,
        "content_hash": doc.content_hash(),
        "doc": doc,
    })))
}

#[derive(Deserialize)]
pub struct RegenReq {
    pub tab_id: String,
    /// Stop after this feature (rollback bar).
    #[serde(default)]
    pub rollback: Option<String>,
    /// Configuration name (`None` = Default).
    #[serde(default)]
    pub configuration: Option<String>,
    /// Regenerate another point in history (a DocRef such as `version:<id>`
    /// or `branch:<name>@<seq>`) instead of this branch's head; used by
    /// visual diffs.
    #[serde(default)]
    pub at: Option<String>,
    /// Ops applied in memory to a copy of that document before regenerating:
    /// a feature dialog's draft, previewed live. Never persisted or broadcast.
    #[serde(default)]
    pub preview: Vec<Op>,
    /// Body hashes the client holds from its last result for this tab and
    /// configuration: those bodies come back as `{id, name, hash, unchanged: true}`.
    #[serde(default)]
    pub known_bodies: Vec<String>,
    /// Display mesh quality: `draft`, `standard` (default) or `fine`.
    #[serde(default)]
    pub mesh_quality: Option<String>,
}

/// Body hashes or tabs past this bound are refused cleanly rather than
/// running unbounded batch work from one request.
const MAX_BATCH_REGEN_ITEMS: usize = 512;

#[derive(Deserialize)]
pub struct RegenBatchItemReq {
    pub tab_id: String,
    #[serde(default)]
    pub rollback: Option<String>,
    #[serde(default)]
    pub configuration: Option<String>,
    #[serde(default)]
    pub known_bodies: Vec<String>,
    #[serde(default)]
    pub mesh_quality: Option<String>,
}

#[derive(Deserialize)]
pub struct RegenBatchReq {
    pub items: Vec<RegenBatchItemReq>,
    #[serde(default)]
    pub at: Option<String>,
    #[serde(default)]
    pub preview: Vec<Op>,
}

fn parse_mesh_quality(q: Option<&str>) -> ApiResult<gc_features::regen::output::MeshQuality> {
    match q {
        None => Ok(gc_features::regen::output::MeshQuality::default()),
        Some(q) => gc_features::regen::output::MeshQuality::parse(q).ok_or_else(|| {
            ApiError::bad(format!(
                "mesh_quality `{q}` is not one of draft, standard, fine"
            ))
        }),
    }
}

async fn resolve_doc_for_regen(
    st: &AppState,
    id: &str,
    b: &str,
    at: Option<&str>,
    preview: &[Op],
) -> ApiResult<(std::sync::Arc<Document>, String, String)> {
    match at {
        Some(r) => {
            let mut doc = resolve_ref(st, id, r).await?.doc;
            apply_preview(&mut doc, preview)?;
            let hash = doc.content_hash();
            Ok((std::sync::Arc::new(doc), hash, format!("at:{r}")))
        }
        None if preview.is_empty() => {
            let br = branch(st, id, b).await?;
            let (_, doc, hash) = st.hub.head_shared(id, &br.id).await?;
            Ok((doc, hash, br.id))
        }
        None => {
            let br = branch(st, id, b).await?;
            let mut doc = st.hub.head(id, &br.id).await?.1;
            apply_preview(&mut doc, preview)?;
            let hash = doc.content_hash();
            Ok((std::sync::Arc::new(doc), hash, br.id))
        }
    }
}

fn insert_request_timings(v: &mut Value, load_ms: f64, sources_ms: f64) {
    // How many run at once: the client sizes its background queue from it (regenQueue.ts),
    // and a headless reader can tell a queue from a slow model.
    if let Some(t) = v.get_mut("timings").and_then(Value::as_object_mut) {
        t.insert("load_ms".into(), json!(load_ms));
        t.insert("sources_ms".into(), json!(sources_ms));
        t.insert("workers".into(), json!(crate::geometry::geometry_jobs()));
    }
}

pub async fn regenerate(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<RegenReq>,
) -> ApiResult<axum::response::Response> {
    let t0 = std::time::Instant::now();
    let mesh_quality = parse_mesh_quality(req.mesh_quality.as_deref())?;
    load_doc(&st, &a.user.id, &id, false).await?;
    // Both sources hand out an owned copy (the live session keeps its own
    // head), so previewing below cannot leak into the branch.
    let (doc, doc_hash, slot) =
        resolve_doc_for_regen(&st, &id, &b, req.at.as_deref(), &req.preview).await?;
    let load_ms = ms_since(t0);
    // Only Components rebuild here. Any other tab used to reach the kernel's "not a Component" and come back as a
    // bare 500 "internal server error" (an MCP suggest_fasteners on an assembly with sub-assemblies, jet-engine run).
    if let Some(t) = doc.tabs.get(&req.tab_id) {
        let kind = match &t.kind {
            gc_core::TabKind::PartStudio(_) => None,
            gc_core::TabKind::Assembly(_) => Some("an Assembly"),
            gc_core::TabKind::Drawing(_) => Some("a Drawing"),
            gc_core::TabKind::Bom(_) => Some("a BOM"),
            gc_core::TabKind::Cam(_) => Some("a Manufacture"),
            gc_core::TabKind::Sim(_) => Some("a Simulation"),
            gc_core::TabKind::Canvas(_) => Some("a Canvas"),
            gc_core::TabKind::Scad(_) => Some("an OpenSCAD"),
        };
        if let Some(kind) = kind {
            return Err(ApiError::bad(format!(
                "`{}` is {kind} tab: regenerate rebuilds Components only",
                t.name
            )));
        }
    }
    // R6: other documents Derived features read, as far as this user may open them.
    let t_sources = std::time::Instant::now();
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let sources_ms = ms_since(t_sources);
    let mut v = st
        .geometry
        .regenerate_shared(
            doc,
            &req.tab_id,
            req.rollback.as_deref(),
            req.configuration.as_deref(),
            sources,
            crate::geometry::RegenOptions {
                branch: Some(slot),
                known_bodies: req.known_bodies,
                mesh_quality,
                doc_hash: Some(doc_hash),
                time_limit: None,
                user_email: Some(a.user.email.clone()),
            },
        )
        .await
        .map_err(|e| match e {
            crate::geometry::GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
            e => ApiError::internal(e),
        })?;
    insert_request_timings(&mut v, load_ms, sources_ms);
    Ok(json_with_total(v, t0))
}

/// Regenerate many tabs of one document in a single request and stream each
/// finished tab as one NDJSON line (`application/x-ndjson`), saving repeated
/// document clones, content hashing and blob checks when opening an assembly.
pub async fn regenerate_batch(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<RegenBatchReq>,
) -> ApiResult<axum::response::Response> {
    use axum::http::header;
    use axum::response::IntoResponse;

    let t0 = std::time::Instant::now();
    if req.items.len() > MAX_BATCH_REGEN_ITEMS {
        return Err(ApiError::bad(format!(
            "too many tabs in one batch ({}, max {MAX_BATCH_REGEN_ITEMS})",
            req.items.len()
        )));
    }
    let mut parsed_qualities = Vec::with_capacity(req.items.len());
    for item in &req.items {
        parsed_qualities.push(parse_mesh_quality(item.mesh_quality.as_deref())?);
    }
    load_doc(&st, &a.user.id, &id, false).await?;
    let (doc, doc_hash, slot) =
        resolve_doc_for_regen(&st, &id, &b, req.at.as_deref(), &req.preview).await?;
    let load_ms = ms_since(t0);
    let t_sources = std::time::Instant::now();
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let sources_ms = ms_since(t_sources);

    // Kept for the log lines below: the items move into the geometry service.
    let item_tabs: Vec<String> = req.items.iter().map(|i| i.tab_id.clone()).collect();
    let total = item_tabs.len();
    let doc_id = id.clone();
    let items: Vec<crate::geometry::BatchRegenItem> = req
        .items
        .into_iter()
        .zip(parsed_qualities)
        .enumerate()
        .map(
            |(index, (item, mesh_quality))| crate::geometry::BatchRegenItem {
                index,
                tab_id: item.tab_id,
                rollback: item.rollback,
                configuration: item.configuration,
                opts: crate::geometry::RegenOptions {
                    branch: Some(slot.clone()),
                    known_bodies: item.known_bodies,
                    mesh_quality,
                    doc_hash: Some(doc_hash.clone()),
                    time_limit: None,
                    user_email: Some(a.user.email.clone()),
                },
            },
        )
        .collect();

    let (line_tx, line_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let geom = st.geometry.clone();
    tokio::spawn(async move {
        let (res_tx, mut res_rx) = tokio::sync::mpsc::unbounded_channel();
        let batch_fut = geom.regenerate_batch(doc, doc_hash, sources, items, res_tx);
        let forward_fut = async move {
            let mut sent = 0usize;
            let mut failed = 0usize;
            loop {
                tokio::select! {
                    biased;
                    _ = line_tx.closed() => {
                        // A page that cancels its batches over and over (an assembly reloading on every edit) is
                        // invisible otherwise: successful batches are not logged.
                        tracing::info!(document = %doc_id, sent, failed, total, ms = ms_since(t0), "regenerate-batch cancelled by the client");
                        break;
                    }
                    recv = res_rx.recv() => match recv {
                        Some((index, res)) => {
                            let tab = item_tabs.get(index).map(String::as_str).unwrap_or("?");
                            if let Err(e) = &res {
                                // The page only shows the part as missing; the reason would otherwise be lost.
                                failed += 1;
                                tracing::warn!(document = %doc_id, tab, error = %e, "regenerate-batch item failed");
                            }
                            let mut row = match res {
                                Ok(mut v) => {
                                    insert_request_timings(&mut v, load_ms, sources_ms);
                                    if let Some(t) = v.get_mut("timings").and_then(Value::as_object_mut) {
                                        t.insert("total_ms".into(), json!(ms_since(t0)));
                                    }
                                    match serde_json::to_string(&json!({ "index": index, "ok": true, "result": v })) {
                                        Ok(s) => s,
                                        Err(e) => serde_json::to_string(&json!({ "index": index, "ok": false, "status": 500, "message": e.to_string() })).unwrap_or_default(),
                                    }
                                }
                                Err(crate::geometry::GeometryError::NoTab(t)) => {
                                    serde_json::to_string(&json!({ "index": index, "ok": false, "status": 404, "message": format!("tab `{t}` not found") })).unwrap_or_default()
                                }
                                Err(e) => {
                                    serde_json::to_string(&json!({ "index": index, "ok": false, "status": 500, "message": e.to_string() })).unwrap_or_default()
                                }
                            };
                            row.push('\n');
                            if line_tx.send(row).is_err() {
                                break;
                            }
                            sent += 1;
                        }
                        None => {
                            if failed > 0 {
                                tracing::info!(document = %doc_id, sent, failed, total, ms = ms_since(t0), "regenerate-batch finished with failures");
                            }
                            break;
                        }
                    }
                }
            }
        };
        tokio::join!(batch_fut, forward_fut);
    });

    use futures_util::StreamExt;
    let mut line_rx = line_rx;
    let stream = futures_util::stream::poll_fn(move |cx| {
        line_rx
            .poll_recv(cx)
            .map(|opt| opt.map(|s| Ok::<_, std::io::Error>(axum::body::Bytes::from(s))))
    })
    .fuse();
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        axum::body::Body::from_stream(stream),
    )
        .into_response())
}

fn ms_since(t: std::time::Instant) -> f64 {
    (t.elapsed().as_secs_f64() * 100_000.0).round() / 100.0
}

/// The regenerate response, serialised here so `timings.total_ms` covers
/// the whole request: loading, regeneration, output and serialisation (the
/// timings object is written last, after everything else is serialised).
fn json_with_total(mut v: Value, t0: std::time::Instant) -> axum::response::Response {
    use axum::response::IntoResponse;
    let timings = v.as_object_mut().and_then(|m| m.remove("timings"));
    let mut body = match serde_json::to_vec(&v) {
        Ok(b) => b,
        Err(e) => return ApiError::internal(e).into_response(),
    };
    if let (Some(mut t), Some(b'}')) = (timings, body.last().copied()) {
        t["total_ms"] = json!(ms_since(t0));
        body.pop();
        if body.len() > 1 {
            body.push(b',');
        }
        body.extend_from_slice(b"\"timings\":");
        body.extend_from_slice(&serde_json::to_vec(&t).unwrap_or_else(|_| b"{}".to_vec()));
        body.push(b'}');
    }
    (
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        body,
    )
        .into_response()
}

/// Apply preview ops in order; the first one that does not apply fails the
/// request, since a preview of anything else would show the wrong model.
fn apply_preview(doc: &mut Document, ops: &[Op]) -> ApiResult<()> {
    for (i, op) in ops.iter().enumerate() {
        gc_core::apply(doc, op)
            .map_err(|e| ApiError::bad(format!("preview op {i} is invalid: {e}")))?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct DrawingViewsReq {
    /// A `gc_drawing::Drawing` (the client assembles it from the drawing tab).
    #[serde(default)]
    pub drawing: Value,
    #[serde(default)]
    pub sheet_id: Option<String>,
    /// Source refs whose model bounding boxes are wanted (auto layout).
    #[serde(default)]
    pub sources: Vec<Value>,
}

/// Hidden-line-removed view geometry for a drawing sheet at the branch head.
pub async fn drawing_views(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<DrawingViewsReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    st.geometry
        .drawing_views(&doc, req.drawing, req.sheet_id, req.sources)
        .await
        .map(Json)
        .map_err(|e| ApiError::bad(e.to_string()))
}

// ------------------------------------------------------------------ versions

pub async fn list_versions(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<Version>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(st.db.call(move |c| vcs::list_versions(c, &id)).await?))
}

#[derive(Deserialize)]
pub struct CreateVersionReq {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Default: `main`.
    pub branch: Option<String>,
    /// Default: the branch head.
    pub seq: Option<u64>,
}

pub async fn create_version(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<CreateVersionReq>,
) -> ApiResult<(StatusCode, Json<Version>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to create versions")?;
    let name = validate_name("version name", &req.name, 200)?;
    let br = branch(&st, &id, req.branch.as_deref().unwrap_or("main")).await?;
    let (head_seq, head) = st.hub.head(&id, &br.id).await?;
    let seq = req.seq.unwrap_or(head_seq);
    if seq > head_seq {
        return Err(ApiError::bad(format!(
            "seq {seq} is beyond the branch head ({head_seq})"
        )));
    }
    let (did, uid, bid) = (id.clone(), ctx.user.id.clone(), br.id.clone());
    let v = st
        .db
        .call(move |c| {
            let doc = if seq == head_seq {
                head
            } else {
                vcs::doc_at(c, &bid, seq)?
            };
            vcs::create_version(c, &did, &bid, seq, &name, &req.description, &uid, &doc)
        })
        .await?;
    crate::webhooks::document_event(
        &st,
        &info.org_id,
        &id,
        &info.name,
        &ctx.user,
        "document.version_created",
        json!({ "version": v }),
    )
    .await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "version.create",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "version_id": v.id, "name": v.name, "branch": v.branch_name, "seq": v.seq, "content_hash": v.content_hash }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(v)))
}

#[derive(Serialize)]
pub struct VersionWithDoc {
    #[serde(flatten)]
    pub version: Version,
    pub doc: Document,
}

pub async fn get_version(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, v)): Path<(String, String)>,
) -> ApiResult<Json<VersionWithDoc>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(
        st.db
            .call(move |c| {
                let version = vcs::get_version(c, &id, &v)?;
                let doc = vcs::doc_at(c, &version.branch_id, version.seq)?;
                Ok(VersionWithDoc { version, doc })
            })
            .await?,
    ))
}

// ------------------------------------------------------------------ diff

#[derive(Deserialize)]
pub struct DiffQ {
    pub from: String,
    pub to: String,
}

#[derive(Serialize)]
pub struct DiffResp {
    pub from: RefInfo,
    pub to: RefInfo,
    #[serde(flatten)]
    pub diff: DocDiff,
}

pub async fn diff(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Q(q): Q<DiffQ>,
) -> ApiResult<Json<DiffResp>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let from = resolve_ref(&st, &id, &q.from).await?;
    let to = resolve_ref(&st, &id, &q.to).await?;
    Ok(Json(DiffResp {
        diff: doc_diff(&from.doc, &to.doc),
        from: from.info(),
        to: to.info(),
    }))
}

// ------------------------------------------------------------------ merge

/// Compute maximal reachable `(branch_id -> max_seq)` ancestors of `(start_branch, start_seq)`
/// over the branch-fork and merge DAG.
fn reachable_ancestors(
    start_branch: &str,
    start_seq: u64,
    lineages: &HashMap<String, (Option<String>, Option<u64>)>,
    merges_into: &HashMap<String, Vec<(String, u64, u64)>>,
) -> HashMap<String, u64> {
    let mut best: HashMap<String, u64> = HashMap::new();
    let mut q: VecDeque<(String, u64)> = VecDeque::new();
    q.push_back((start_branch.to_string(), start_seq));
    while let Some((b, seq)) = q.pop_front() {
        if let Some(&prev) = best.get(&b) {
            if prev >= seq {
                continue;
            }
        }
        best.insert(b.clone(), seq);
        if let Some((Some(pb), pseq)) = lineages.get(&b) {
            q.push_back((pb.clone(), pseq.unwrap_or(0)));
        }
        if let Some(ms) = merges_into.get(&b) {
            for (src_id, src_seq, tgt_seq) in ms {
                if *tgt_seq <= seq {
                    q.push_back((src_id.clone(), *src_seq));
                }
            }
        }
    }
    best
}

/// Common ancestor `(branch_id, seq)` for merging `src` into `tgt`.
///
/// Traverses the full fork + merge DAG (including multi-hop ancestry such as
/// `main -> featA -> featB` and soft-deleted intermediate branches) to find
/// the lowest (maximal) common ancestor.
fn merge_base(
    c: &rusqlite::Connection,
    src: &Branch,
    src_seq: u64,
    tgt: &Branch,
    tgt_seq: u64,
) -> ApiResult<(String, u64)> {
    let all_lineages = vcs::all_branch_lineages(c, &src.document_id)?;
    let all_merges = vcs::all_merges(c, &src.document_id)?;

    let mut lineages: HashMap<String, (Option<String>, Option<u64>)> = HashMap::new();
    for l in &all_lineages {
        lineages.insert(l.id.clone(), (l.base_branch_id.clone(), l.base_seq));
    }
    let mut merges_into: HashMap<String, Vec<(String, u64, u64)>> = HashMap::new();
    // Latest timestamp at which a `(branch_id, seq)` appeared as a merge source (tie-breaker for criss-cross merges).
    let mut recency: HashMap<(String, u64), i64> = HashMap::new();
    for m in &all_merges {
        merges_into
            .entry(m.target_branch_id.clone())
            .or_default()
            .push((m.source_branch_id.clone(), m.source_seq, m.target_seq));
        let entry = recency
            .entry((m.source_branch_id.clone(), m.source_seq))
            .or_insert(i64::MIN);
        if m.created_at > *entry {
            *entry = m.created_at;
        }
    }

    let anc_src = reachable_ancestors(&src.id, src_seq, &lineages, &merges_into);
    let anc_tgt = reachable_ancestors(&tgt.id, tgt_seq, &lineages, &merges_into);

    let mut candidates: Vec<(String, u64)> = anc_src
        .iter()
        .filter_map(|(b, &s_seq)| anc_tgt.get(b).map(|&t_seq| (b.clone(), s_seq.min(t_seq))))
        .collect();
    if candidates.is_empty() {
        return Ok((src.id.clone(), 0));
    }

    // Keep only maximal (lowest) common ancestors: drop any candidate reachable from another.
    let cand_ancs: Vec<HashMap<String, u64>> = candidates
        .iter()
        .map(|(b, s)| reachable_ancestors(b, *s, &lineages, &merges_into))
        .collect();
    let mut best_candidates: Vec<(String, u64)> = Vec::new();
    for (i, (bi, si)) in candidates.iter().enumerate() {
        let dominated = cand_ancs.iter().enumerate().any(|(j, anc_j)| {
            if i == j {
                return false;
            }
            let reaches_i = anc_j.get(bi).is_some_and(|&s| s >= *si);
            if !reaches_i {
                return false;
            }
            // If mutually reachable (cycle guard), break symmetry by index.
            let reaches_j = cand_ancs[i]
                .get(&candidates[j].0)
                .is_some_and(|&s| s >= candidates[j].1);
            !reaches_j || j < i
        });
        if !dominated {
            best_candidates.push((bi.clone(), *si));
        }
    }
    if best_candidates.is_empty() {
        best_candidates.push(candidates.remove(0));
    }
    // Deterministic tie-breaker for criss-cross merges: newest merge-source timestamp, then highest seq, then id.
    best_candidates.sort_by(|a, b| {
        let ra = recency.get(a).copied().unwrap_or(i64::MIN);
        let rb = recency.get(b).copied().unwrap_or(i64::MIN);
        rb.cmp(&ra)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.0.cmp(&b.0))
    });
    Ok(best_candidates.into_iter().next().unwrap())
}

#[derive(Serialize)]
pub struct MergeSide {
    pub branch: String,
    pub branch_id: String,
    pub seq: u64,
}

#[derive(Serialize)]
pub struct MergePreview {
    pub source: MergeSide,
    pub target: MergeSide,
    pub base: MergeSide,
    /// True when there are no conflicts.
    pub clean: bool,
    pub conflicts: Vec<Conflict>,
    /// Conflict paths that the given resolutions do not cover.
    pub unresolved: Vec<String>,
    /// Merged document (unresolved conflicts take the target's value).
    pub doc: Document,
    /// What the merge would change on the target.
    pub changes: DocDiff,
}

struct Prepared {
    preview: MergePreview,
    target_seq: u64,
    target_doc: Document,
    source_seq: u64,
}

async fn prepare_merge(
    st: &AppState,
    doc_id: &str,
    source: &Branch,
    target: &Branch,
    resolutions: &BTreeMap<String, Resolution>,
) -> ApiResult<Prepared> {
    if source.id == target.id {
        return Err(ApiError::bad("cannot merge a branch into itself"));
    }
    let (target_seq, target_doc) = st.hub.head(doc_id, &target.id).await?;
    let (source_seq, source_doc) = st.hub.head(doc_id, &source.id).await?;
    let (s, t) = (source.clone(), target.clone());
    let (base_branch, base_seq, base_doc) = st
        .db
        .call(move |c| {
            let (bb, bs) = merge_base(c, &s, source_seq, &t, target_seq)?;
            let doc = vcs::doc_at(c, &bb, bs)?;
            let name = vcs::display_branch_name(vcs::get_branch(c, &bb)?.name);
            Ok(((bb, name), bs, doc))
        })
        .await?;
    let r =
        merge3(&base_doc, &target_doc, &source_doc, resolutions).map_err(ApiError::BadRequest)?;
    Ok(Prepared {
        preview: MergePreview {
            source: MergeSide {
                branch: source.name.clone(),
                branch_id: source.id.clone(),
                seq: source_seq,
            },
            target: MergeSide {
                branch: target.name.clone(),
                branch_id: target.id.clone(),
                seq: target_seq,
            },
            base: MergeSide {
                branch: base_branch.1,
                branch_id: base_branch.0,
                seq: base_seq,
            },
            clean: r.conflicts.is_empty(),
            changes: doc_diff(&target_doc, &r.doc),
            conflicts: r.conflicts,
            unresolved: r.unresolved,
            doc: r.doc,
        },
        target_seq,
        target_doc,
        source_seq,
    })
}

pub async fn preview_merge(
    st: &AppState,
    doc_id: &str,
    source: &Branch,
    target: &Branch,
    resolutions: &BTreeMap<String, Resolution>,
) -> ApiResult<MergePreview> {
    Ok(prepare_merge(st, doc_id, source, target, resolutions)
        .await?
        .preview)
}

#[derive(Deserialize)]
pub struct MergeReq {
    /// Source branch name or id (merged from).
    pub source: String,
    /// Target branch name or id (merged into).
    pub target: String,
    /// `{conflict path: "ours" | "theirs" | <literal value>}`; ours = target, theirs = source.
    #[serde(default)]
    pub resolutions: BTreeMap<String, Resolution>,
}

pub async fn merge_preview(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Body(req): Body<MergeReq>,
) -> ApiResult<Json<MergePreview>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let source = branch(&st, &id, &req.source).await?;
    let target = branch(&st, &id, &req.target).await?;
    Ok(Json(
        prepare_merge(&st, &id, &source, &target, &req.resolutions)
            .await?
            .preview,
    ))
}

#[derive(Serialize)]
pub struct MergeResp {
    /// Target branch seq after the merge (the merge op's seq, or the unchanged head for a no-op).
    pub seq: u64,
    pub summary: String,
    /// True when the target already contained everything (no op was written).
    pub noop: bool,
    pub conflicts_resolved: usize,
}

/// Merge `source` into `target` as one `Op::Batch` (a single undo step).
/// Authorisation (editor role, protection, review approval) is the caller's job.
#[allow(clippy::too_many_arguments)]
pub async fn perform_merge(
    st: &AppState,
    ctx: &Ctx,
    info: &DocInfo,
    access: Access,
    source: &Branch,
    target: &Branch,
    resolutions: &BTreeMap<String, Resolution>,
    review_id: Option<&str>,
) -> ApiResult<MergeResp> {
    // Retry if the target moves between computing and applying the merge.
    for _ in 0..5 {
        let p = prepare_merge(st, &info.id, source, target, resolutions).await?;
        if !p.preview.unresolved.is_empty() {
            return Err(ApiError::ConflictWith {
                message: format!(
                    "merge has {} unresolved conflict(s)",
                    p.preview.unresolved.len()
                ),
                details: json!({ "conflicts": p.preview.conflicts, "unresolved": p.preview.unresolved }),
            });
        }
        let ops = ops_between(&p.target_doc, &p.preview.doc);
        let summary = format!("Merged branch {} into {}", source.name, target.name);
        let (seq, noop) = if ops.is_empty() {
            (p.target_seq, true)
        } else {
            match st
                .hub
                .edit(
                    &info.id,
                    &target.id,
                    0,
                    ctx.uid(),
                    access,
                    None,
                    Edit::Op {
                        op: Op::Batch { ops },
                        summary: Some(summary.clone()),
                        bypass_protection: true,
                        expect_seq: Some(p.target_seq),
                        base: None,
                        op_id: None,
                    },
                )
                .await
            {
                Ok(a) => (a.seq, false),
                Err(SessionError::Stale) => continue,
                Err(e) => return Err(e.into()),
            }
        };
        let (did, sid, tid, by) = (
            info.id.clone(),
            source.id.clone(),
            target.id.clone(),
            ctx.user.id.clone(),
        );
        let (ssq, rid) = (p.source_seq, review_id.map(str::to_string));
        st.db
            .call(move |c| vcs::record_merge(c, &did, &sid, &tid, ssq, seq, rid.as_deref(), &by))
            .await?;
        audit(
            st,
            Some(info.org_id.clone()),
            Some(ctx.user.id.clone()),
            "merge",
            "document",
            Some(info.id.clone()),
            &ctx.ip,
            json!({
                "source": source.name, "target": target.name, "source_seq": p.source_seq,
                "target_seq": seq, "review_id": review_id, "noop": noop,
                "conflicts_resolved": p.preview.conflicts.len(),
            }),
        )
        .await?;
        return Ok(MergeResp {
            seq,
            summary,
            noop,
            conflicts_resolved: p.preview.conflicts.len(),
        });
    }
    Err(ApiError::conflict(
        "target branch is changing too quickly; retry the merge",
    ))
}

pub async fn list_merges(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<vcs::MergeEvent>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(st.db.call(move |c| vcs::list_merges(c, &id)).await?))
}

pub async fn merge(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<MergeReq>,
) -> ApiResult<Json<MergeResp>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to merge")?;
    let source = branch(&st, &id, &req.source).await?;
    let target = branch(&st, &id, &req.target).await?;
    if target.protected && !access.can_manage() {
        return Err(ApiError::forbidden(format!(
            "branch `{}` is protected: merge through an approved design review",
            target.name
        )));
    }
    Ok(Json(
        perform_merge(
            &st,
            &ctx,
            &info,
            access,
            &source,
            &target,
            &req.resolutions,
            None,
        )
        .await?,
    ))
}

#[derive(Deserialize)]
pub struct ExportFileReq {
    pub tab_id: String,
    /// `step`, `stl`, `dxf` (sheet-metal flat pattern), `flat_svg` or `flat_json`.
    pub format: String,
    /// Export only this Component body.
    #[serde(default)]
    pub body_id: Option<String>,
    /// `print` (default) or `fine` for STL tessellation.
    #[serde(default)]
    pub quality: Option<String>,
    /// R8-B: a STEP with the modeled threads' real geometry (default: the
    /// pre-thread solid, the threads described by PMI notes).
    #[serde(default)]
    pub thread_geometry: bool,
    /// Optional client-suggested filename stem (without extension), used as a fallback
    /// when exporting a part that has no custom name in `collections.parts` or a single-part tab.
    #[serde(default)]
    pub filename: Option<String>,
    /// R7-B: ops applied to a copy of the head first (an assistant's staged changes, as
    /// regenerate's `preview`). Never persisted or broadcast.
    #[serde(default)]
    pub preview: Vec<Op>,
}

/// Sanitize a download filename stem while preserving readable spaces and hyphens.
pub(crate) fn sanitize_filename_stem(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for c in raw.chars() {
        let bad =
            c.is_control() || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|');
        let ch = if bad { ' ' } else { c };
        if ch.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    let trimmed = out.trim().trim_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn strip_known_ext(s: &str, ext: &str) -> String {
    let trimmed = s.trim();
    let suffix = format!(".{ext}");
    if trimmed.len() > suffix.len()
        && trimmed[trimmed.len() - suffix.len()..].eq_ignore_ascii_case(&suffix)
    {
        return trimmed[..trimmed.len() - suffix.len()].to_string();
    }
    trimmed.to_string()
}

/// Look up the user-assigned name of `body_id` in `tab_id`'s `collections.parts`.
pub(crate) fn part_name_in_tab<'a>(
    doc: &'a Document,
    tab_id: &str,
    body_id: &str,
) -> Option<&'a str> {
    match doc.tabs.get(tab_id).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps
            .collections
            .get("parts")
            .and_then(|c| c.get(body_id))
            .and_then(|v| v.get("name"))
            .and_then(|s| s.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        _ => None,
    }
}

/// Choose the download filename stem for an export:
/// - Single-body export (`body_id` set): stored part name → client-provided filename → tab name → doc name.
/// - Whole-tab export (`body_id` absent): client-provided filename → doc name → tab name.
pub(crate) fn resolve_export_stem(
    doc: &Document,
    tab_id: &str,
    body_id: Option<&str>,
    requested: Option<&str>,
    ext: &str,
) -> String {
    let req_clean = requested
        .map(|r| strip_known_ext(r, ext))
        .map(|r| sanitize_filename_stem(&r, ""))
        .filter(|s| !s.is_empty());

    let raw = if let Some(bid) = body_id {
        part_name_in_tab(doc, tab_id, bid)
            .map(str::to_string)
            .or(req_clean)
            .or_else(|| {
                doc.tabs
                    .get(tab_id)
                    .map(|t| t.name.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| doc.name.clone())
    } else {
        req_clean
            .or_else(|| {
                let d = doc.name.trim();
                (!d.is_empty()).then(|| d.to_string())
            })
            .or_else(|| {
                doc.tabs
                    .get(tab_id)
                    .map(|t| t.name.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| "export".to_string())
    };
    sanitize_filename_stem(&raw, "export")
}

fn rfc5987_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        let ok = b.is_ascii_alphanumeric()
            || matches!(
                *b,
                b'!' | b'#' | b'$' | b'&' | b'+' | b'-' | b'.' | b'^' | b'_' | b'`' | b'|' | b'~'
            );
        if ok {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub(crate) fn content_disposition_attachment(stem: &str, ext: &str) -> String {
    let full = format!("{stem}.{ext}");
    let ascii_stem: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii() && !c.is_control() && c != '"' && c != '\\' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ascii = format!("{}.{ext}", sanitize_filename_stem(&ascii_stem, "export"));
    if ascii == full {
        format!("attachment; filename=\"{ascii}\"")
    } else {
        format!(
            "attachment; filename=\"{ascii}\"; filename*=UTF-8''{}",
            rfc5987_encode(&full)
        )
    }
}

/// Export geometry of a branch head (requires export permission; audited).
pub async fn export_file(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<ExportFileReq>,
) -> ApiResult<axum::response::Response> {
    use axum::response::IntoResponse;
    let (info, access) = load_doc(&st, &a.user.id, &id, false).await?;
    let details = json!({ "format": req.format, "tab_id": req.tab_id, "branch": b });
    if !access.can_export {
        super::audit(
            &st,
            Some(info.org_id),
            Some(a.user.id.clone()),
            "export.denied",
            "document",
            Some(id),
            "",
            details,
        )
        .await?;
        return Err(ApiError::forbidden(
            "you do not have export permission on this document",
        ));
    }
    let br = branch(&st, &id, &b).await?;
    let (_, mut doc) = st.hub.head(&id, &br.id).await?;
    apply_preview(&mut doc, &req.preview)?;
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let canary_export = if crate::canary::enabled() {
        crate::canary::try_export(
            &doc,
            &req.tab_id,
            &req.format,
            req.body_id.as_deref(),
            req.quality.as_deref(),
            req.thread_geometry,
            &sources,
            Some(a.user.email.as_str()),
        )
        .await
    } else {
        None
    };
    let (bytes, mime, ext) = match canary_export {
        Some(out) => out,
        None => st
            .geometry
            .export_derived(
                &doc,
                &req.tab_id,
                &req.format,
                req.body_id.as_deref(),
                if req.thread_geometry && matches!(req.format.as_str(), "step" | "stp") {
                    Some("thread_geometry") // R8-B
                } else {
                    req.quality.as_deref()
                },
                sources,
            )
            .await
            .map_err(|e| match e {
                crate::geometry::GeometryError::NoTab(t) => {
                    ApiError::not_found(format!("tab `{t}`"))
                }
                e => ApiError::bad(e.to_string()),
            })?,
    };
    super::audit(
        &st,
        Some(info.org_id),
        Some(a.user.id.clone()),
        "export",
        "document",
        Some(id),
        "",
        details,
    )
    .await?;
    let stem = resolve_export_stem(
        &doc,
        &req.tab_id,
        req.body_id.as_deref(),
        req.filename.as_deref(),
        ext,
    );
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, mime.to_string()),
            (
                axum::http::header::CONTENT_DISPOSITION,
                content_disposition_attachment(&stem, ext),
            ),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod export_filename_tests {
    use super::*;
    use gc_core::{PartStudio, Tab};

    fn sample_doc() -> Document {
        let mut doc = Document::new("doc1", "Scooter Phone Mount");
        let mut ps = PartStudio::default();
        let mut parts = BTreeMap::new();
        parts.insert(
            "fmxk3w9863zff".to_string(),
            json!({ "name": "Mirror Stem Arm", "material": "PETG" }),
        );
        parts.insert("fmxk3vhpjb4zk".to_string(), json!({ "material": "ABS" }));
        ps.collections.insert("parts".to_string(), parts);
        doc.tabs.insert(
            "ps1".to_string(),
            Tab {
                id: "ps1".to_string(),
                name: "Component 3".to_string(),
                order: "a0".to_string(),
                kind: TabKind::PartStudio(ps),
            },
        );
        doc
    }

    #[test]
    fn single_body_export_uses_stored_part_name() {
        let doc = sample_doc();
        assert_eq!(
            resolve_export_stem(&doc, "ps1", Some("fmxk3w9863zff"), None, "step"),
            "Mirror Stem Arm"
        );
        // Stored custom name takes precedence over generic kernel name from client
        assert_eq!(
            resolve_export_stem(&doc, "ps1", Some("fmxk3w9863zff"), Some("Part 2"), "stl"),
            "Mirror Stem Arm"
        );
    }

    #[test]
    fn unnamed_body_uses_client_part_name_before_tab_name() {
        let doc = sample_doc();
        assert_eq!(
            resolve_export_stem(
                &doc,
                "ps1",
                Some("fmxk3vhpjb4zk"),
                Some("Part 1.stl"),
                "stl"
            ),
            "Part 1"
        );
        assert_eq!(
            resolve_export_stem(&doc, "ps1", Some("fmxk3vhpjb4zk"), None, "step"),
            "Component 3"
        );
    }

    #[test]
    fn whole_tab_export_prefers_requested_or_doc_name() {
        let doc = sample_doc();
        assert_eq!(
            resolve_export_stem(&doc, "ps1", None, None, "step"),
            "Scooter Phone Mount"
        );
        assert_eq!(
            resolve_export_stem(&doc, "ps1", None, Some("Single Bracket"), "step"),
            "Single Bracket"
        );
    }

    #[test]
    fn sanitizes_illegal_chars_and_encodes_unicode_disposition() {
        assert_eq!(
            sanitize_filename_stem("Arm: A/B* <1> ", "part"),
            "Arm A B 1"
        );
        assert_eq!(
            content_disposition_attachment("Mirror Stem Arm", "step"),
            "attachment; filename=\"Mirror Stem Arm.step\""
        );
        let uni = content_disposition_attachment("Pièce Ø10", "stl");
        assert!(uni.contains("filename=\"Pi_ce _10.stl\""));
        assert!(uni.contains("filename*=UTF-8''Pi%C3%A8ce%20%C3%9810.stl"));
    }
}
