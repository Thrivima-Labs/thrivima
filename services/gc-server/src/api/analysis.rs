//! R7-F: analysis and 3D PMI on a Component at a branch head. Nothing here
//! changes the document: analysis results and PMI checks come back as data
//! (the Analysis and PMI panels and the agents' tools read the same JSON),
//! and the AP242 export is audited like every other export.

use super::load_doc;
use super::vc::{branch, part_name_in_tab, sanitize_filename_stem};
use super::{Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::store::fea_history::{self, NewFeaRun};
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use gc_core::{Document, Op, TabKind};
use gc_features::regen::analysis::AnalysisRequest;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
pub struct AnalysisReq {
    /// The Component tab.
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Ops applied on top of the head first (an assistant's staged changes); never saved.
    #[serde(default)]
    pub preview: Vec<Op>,
    #[serde(flatten)]
    pub request: AnalysisRequest,
}

#[derive(Debug, Deserialize)]
pub struct PmiReq {
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// `evaluate` (default), `propose` or `export`.
    #[serde(default)]
    pub action: Option<String>,
    /// Items to evaluate instead of the stored ones (id → item), e.g. a
    /// candidate before it is added.
    #[serde(default)]
    pub items: Option<serde_json::Map<String, Value>>,
    /// Propose / export: one part (id or name); every solid part when absent.
    #[serde(default)]
    pub part: Option<String>,
    #[serde(default)]
    pub preview: Vec<Op>,
}

async fn head(st: &AppState, id: &str, b: &str, preview: &[Op]) -> ApiResult<Document> {
    Ok(head_at(st, id, b, preview).await?.2)
}

/// The head with its seq and the branch id (the digest remembers states by them).
async fn head_at(
    st: &AppState,
    id: &str,
    b: &str,
    preview: &[Op],
) -> ApiResult<(u64, String, Document)> {
    let br = branch(st, id, b).await?;
    let (seq, mut doc) = st.hub.head(id, &br.id).await?;
    for (i, op) in preview.iter().enumerate() {
        gc_core::apply(&mut doc, op)
            .map_err(|e| ApiError::bad(format!("preview op {i} is invalid: {e}")))?;
    }
    Ok((seq, br.id, doc))
}

fn part_studio_check(doc: &Document, tab: &str) -> ApiResult<()> {
    match doc.tabs.get(tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(_)) => Ok(()),
        Some(_) => Err(ApiError::bad(format!("tab `{tab}` is not a Component"))),
        None => Err(ApiError::not_found(format!("tab `{tab}`"))),
    }
}

fn geo_err(e: GeometryError) -> ApiError {
    match e {
        GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
        GeometryError::Failed(m) => ApiError::bad(m),
    }
}

/// `POST /documents/{id}/branches/{b}/analysis`: draft, curvature, thickness,
/// deviation, continuity, comb, verify_geometry, exact B-Rep queries (`raycast`,
/// `section_area`, `boundary_normals`, `exact_interference`) or the geometry digest (see
/// `gc_features::regen::analysis`).
pub async fn analysis(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<AnalysisReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (seq, branch_id, doc) = head_at(&st, &id, &b, &req.preview).await?;
    part_studio_check(&doc, &req.tab)?;
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let mut r = req.request;
    if r.kind == "digest" {
        // Which state this is: deltas and labels are remembered per document, branch, tab and
        // configuration by head seq; a preview (staged ops) is never remembered.
        r.digest = Some(gc_features::regen::digest::DigestCtx {
            key: format!(
                "{id}|{branch_id}|{}|{}",
                req.tab,
                req.configuration.as_deref().unwrap_or("")
            ),
            head_seq: req.preview.is_empty().then_some(seq),
            tree: gc_features::regen::digest::tree_of(&doc, &req.tab),
        });
    }
    st.geometry
        .with_part_studio(
            &doc,
            &req.tab,
            req.configuration.as_deref(),
            sources,
            Box::new(move |rg| gc_features::regen::analysis::analyze(rg, &r)),
        )
        .await
        .map(Json)
        .map_err(geo_err)
}

/// `POST /documents/{id}/branches/{b}/pmi`: evaluate the Component's PMI
/// (or given items), propose a scheme, or export STEP AP242 with it.
pub async fn pmi(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<PmiReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let doc = head(&st, &id, &b, &req.preview).await?;
    part_studio_check(&doc, &req.tab)?;
    let stored: Vec<(String, Value)> = match doc.tabs.get(&req.tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps
            .collections
            .get("pmi")
            .map(|c| c.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let items: Vec<(String, Value)> = match req.items {
        Some(m) => m.into_iter().collect(),
        None => stored.clone(),
    };
    let action = req.action.unwrap_or_else(|| "evaluate".into());
    let details = json!({ "format": "step-ap242-pmi", "tab_id": req.tab, "branch": b });
    if action == "export" && !access.can_export {
        super::audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "export.denied",
            "document",
            Some(id),
            &ctx.ip,
            details,
        )
        .await?;
        return Err(ApiError::forbidden(
            "you do not have export permission on this document",
        ));
    }
    let sources = super::derived::sources_for(&st, ctx.uid(), &doc).await?;
    let part = req.part.clone();
    let export_stem = part
        .as_deref()
        .and_then(|p| {
            part_name_in_tab(&doc, &req.tab, p)
                .map(str::to_string)
                .or_else(|| (!p.starts_with('f') || p.len() < 8).then(|| p.to_string()))
        })
        .map(|s| sanitize_filename_stem(&s, "part"))
        .unwrap_or_else(|| sanitize_filename_stem(&doc.name, "export"));
    let act = action.clone();
    let f: crate::geometry::PartStudioFn = Box::new(move |rg| match act.as_str() {
        "evaluate" => Ok(gc_features::regen::pmi::evaluate(rg, &items)),
        "propose" => gc_features::regen::pmi::propose(rg, part.as_deref(), &stored),
        "export" => {
            use base64::Engine;
            let (bytes, mut report) =
                gc_features::regen::pmi::to_step(rg, &items, part.as_deref())?;
            report["ok"] = json!(true);
            report["bytes"] = json!(bytes.len());
            report["filename"] = json!(format!("{export_stem}.step"));
            report["file_base64"] = json!(base64::engine::general_purpose::STANDARD.encode(&bytes));
            Ok(report)
        }
        other => Err(format!(
            "unknown action `{other}`: evaluate, propose or export"
        )),
    });
    let out = st
        .geometry
        .with_part_studio(&doc, &req.tab, req.configuration.as_deref(), sources, f)
        .await
        .map_err(geo_err)?;
    if action == "export" {
        super::audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "export",
            "document",
            Some(id),
            &ctx.ip,
            details,
        )
        .await?;
    }
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub struct FeaReq {
    /// The Component tab.
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Ops applied on top of the head first (an assistant's staged FEA set-up); never saved.
    #[serde(default)]
    pub preview: Vec<Op>,
    /// The set-up to use instead of the tab's stored `fea` collection (a tool
    /// checking an item before it saves it).
    #[serde(default)]
    pub setup: Option<serde_json::Map<String, Value>>,
    /// Origin of this run for history tracking: `panel`, `assistant`, `mcp` or `api`.
    #[serde(default)]
    pub source: Option<String>,
    /// Optional human label stored on the history entry.
    #[serde(default)]
    pub label: Option<String>,
    /// Set to `false` to skip recording this run in `fea_runs` history (default: `true` for `run`).
    #[serde(default)]
    pub record_history: Option<bool>,
    #[serde(flatten)]
    pub request: gc_features::regen::fea::FeaRequest,
}

/// Stops the solve when the request goes away: the client pressed Cancel or
/// left (the handler is dropped), or the time cap answered for it. The solve
/// runs on a kernel worker, which would otherwise finish it for nobody while
/// the next request waits.
struct StopOnDrop(std::sync::Arc<std::sync::atomic::AtomicBool>);
impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Every FEA request answers within this, whatever the kernel is doing.
const FEA_CAP: std::time::Duration = std::time::Duration::from_secs(60);

struct HistoryRecordCtx<'a> {
    doc_id: &'a str,
    branch_id: &'a str,
    tab_id: &'a str,
    seq: u64,
    user_id: &'a str,
    source: &'a str,
    label: Option<String>,
}

fn build_history_record(
    ctx: HistoryRecordCtx<'_>,
    doc: &Document,
    setup: &serde_json::Map<String, Value>,
    out: &Value,
) -> Option<NewFeaRun> {
    let HistoryRecordCtx {
        doc_id,
        branch_id,
        tab_id,
        seq,
        user_id,
        source,
        label,
    } = ctx;
    let min_sf = out
        .get("min_safety_factor")
        .and_then(|v| v.get("value"))
        .and_then(|v| v.as_f64())?;
    if !min_sf.is_finite() {
        return None;
    }
    let max_vm_mpa = out
        .get("max_von_mises")
        .and_then(|v| v.get("mpa"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let max_defl_mm = out
        .get("max_deflection")
        .and_then(|v| v.get("mm"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let governed_by = out
        .get("min_safety_factor")
        .and_then(|v| v.get("governed_by"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let verdict = out
        .get("verdict")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let target_sf = out
        .get("target_safety_factor")
        .and_then(|v| v.as_f64())
        .or_else(|| {
            setup
                .get("study")
                .and_then(|s| s.get("target_safety_factor"))
                .and_then(|v| v.as_f64())
        })
        .unwrap_or(2.0);
    let band = out.get("critical_layer_band");
    let critical_height_mm = band
        .and_then(|b| b.get("height_mm"))
        .and_then(|v| v.as_f64());
    let weak_spot = band
        .and_then(|b| b.get("at_mm"))
        .or_else(|| out.get("min_safety_factor").and_then(|v| v.get("at_mm")))
        .and_then(|v| v.as_array())
        .and_then(|a| {
            if a.len() == 3 {
                Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?])
            } else {
                None
            }
        });
    let part_id = out
        .get("part")
        .and_then(|p| p.get("id"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            setup
                .get("study")
                .and_then(|s| s.get("part"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
    let part_name = part_id
        .as_deref()
        .and_then(|pid| part_name_in_tab(doc, tab_id, pid).map(str::to_string))
        .or_else(|| {
            out.get("part")
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
    let material_key = out
        .get("material")
        .and_then(|m| m.get("key"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            setup
                .get("study")
                .and_then(|s| s.get("material"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
    let material_name = out
        .get("material")
        .and_then(|m| m.get("name"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let print_up = out
        .get("print_settings")
        .and_then(|p| p.get("up"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            setup
                .get("study")
                .and_then(|s| s.get("print"))
                .and_then(|p| p.get("up"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
    let infill = out
        .get("print_settings")
        .and_then(|p| p.get("infill"))
        .and_then(|v| v.as_f64())
        .or_else(|| {
            setup
                .get("study")
                .and_then(|s| s.get("print"))
                .and_then(|p| p.get("infill"))
                .and_then(|v| v.as_f64())
        });
    let field_hash = out
        .get("field_hash")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            out.get("result_id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });

    let mut fixture_count = 0i64;
    let mut load_count = 0i64;
    let mut sorted_setup = BTreeMap::new();
    for (k, v) in setup {
        match v.get("kind").and_then(|x| x.as_str()) {
            Some("fixture") => fixture_count += 1,
            Some("load") => load_count += 1,
            _ => {}
        }
        sorted_setup.insert(k.clone(), v.clone());
    }
    let setup_json = serde_json::to_string(&sorted_setup).unwrap_or_else(|_| "{}".into());

    // Strip the multi-MB raw `field` vertex array before storing the structured report in SQLite.
    let mut compact_result = out.clone();
    if let Some(obj) = compact_result.as_object_mut() {
        obj.remove("field");
        obj.remove("mesh");
    }
    let result_json = serde_json::to_string(&compact_result).unwrap_or_else(|_| "{}".into());

    Some(NewFeaRun {
        document_id: doc_id.to_string(),
        branch_id: branch_id.to_string(),
        tab_id: tab_id.to_string(),
        seq,
        user_id: Some(user_id.to_string()),
        label,
        source: source.to_string(),
        field_hash,
        part_id,
        part_name,
        material_key,
        material_name,
        print_up,
        infill,
        target_sf,
        min_sf,
        max_vm_mpa,
        max_defl_mm,
        governed_by,
        verdict,
        critical_height_mm,
        weak_spot,
        fixture_count,
        load_count,
        setup_json,
        result_json,
    })
}

/// `POST /documents/{id}/branches/{b}/fea`: structural analysis of one part
/// from the tab's `fea` set-up (gc_features::regen::fea): `run`, `check`,
/// `orientation`, `materials`, `propose`, `repair`. Read-only on CAD history; completed `run` solves
/// are automatically recorded in `fea_runs` study history.
pub async fn fea(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<FeaReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (seq, branch_id, doc) = head_at(&st, &id, &b, &req.preview).await?;
    part_studio_check(&doc, &req.tab)?;
    let stored: serde_json::Map<String, Value> = match doc.tabs.get(&req.tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps
            .collections
            .get(gc_features::regen::fea::COLLECTION)
            .map(|c| c.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default(),
        _ => Default::default(),
    };
    let setup = req.setup.unwrap_or(stored);
    let setup_for_history = setup.clone();
    let should_record = req.record_history.unwrap_or(true) && req.request.action == "run";
    let source = req
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "panel" | "assistant" | "mcp" | "api"))
        .unwrap_or("api")
        .to_string();
    let label = req.label.clone();
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let r = req.request;
    let stop = StopOnDrop(Default::default());
    let flag = stop.0.clone();
    let job = st.geometry.with_part_studio(
        &doc,
        &req.tab,
        req.configuration.as_deref(),
        sources,
        Box::new(move |rg| {
            gc_features::regen::fea::cancel::scope(flag, || {
                gc_features::regen::fea::fea(rg, &r, &setup)
            })
        }),
    );
    let mut out = match tokio::time::timeout(FEA_CAP, job).await {
        Ok(res) => res.map_err(geo_err)?,
        Err(_) => {
            return Err(ApiError::bad(
                "the analysis did not finish within 60 s (rebuilding the part and solving): use a larger element size",
            ));
        }
    };
    if should_record {
        if let Some(rec) = build_history_record(
            HistoryRecordCtx {
                doc_id: &id,
                branch_id: &branch_id,
                tab_id: &req.tab,
                seq,
                user_id: &a.user.id,
                source: &source,
                label,
            },
            &doc,
            &setup_for_history,
            &out,
        ) {
            match st.db.call(move |c| fea_history::record(c, &rec)).await {
                Ok(run_id) => {
                    if let Some(obj) = out.as_object_mut() {
                        obj.insert("history_id".into(), json!(run_id));
                    }
                }
                Err(e) => tracing::warn!(err = %e, "failed to record FEA history run"),
            }
        }
    }
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub struct FeaHistoryQuery {
    #[serde(default)]
    pub tab: Option<String>,
    #[serde(default)]
    pub limit: Option<i64>,
}

/// `GET /documents/{id}/branches/{b}/fea-history`: list past FEA studies on this branch/tab.
pub async fn list_fea_history(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Q(q): Q<FeaHistoryQuery>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let doc_id = id.clone();
    let branch_id = br.id.clone();
    let tab = q.tab.clone();
    let limit = q.limit.unwrap_or(50);
    let runs = st
        .db
        .call(move |c| fea_history::list(c, &doc_id, &branch_id, tab.as_deref(), limit))
        .await?;
    Ok(Json(json!({ "ok": true, "runs": runs })))
}

/// `GET /documents/{id}/branches/{b}/fea-history/{run_id}`: fetch full stored result & setup of one past study.
pub async fn get_fea_history_run(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b, run_id)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let doc_id = id.clone();
    let branch_id = br.id.clone();
    let run = st
        .db
        .call(move |c| fea_history::get(c, &doc_id, &branch_id, &run_id))
        .await?;
    Ok(Json(json!({ "ok": true, "run": run })))
}

#[derive(Debug, Deserialize)]
pub struct FeaHistoryPatchReq {
    #[serde(default)]
    pub label: Option<String>,
}

/// `PATCH /documents/{id}/branches/{b}/fea-history/{run_id}`: rename/label a recorded study.
pub async fn update_fea_history_run(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b, run_id)): Path<(String, String, String)>,
    Body(req): Body<FeaHistoryPatchReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, true).await?;
    let br = branch(&st, &id, &b).await?;
    let doc_id = id.clone();
    let branch_id = br.id.clone();
    let label = req.label.clone();
    let run = st
        .db
        .call(move |c| fea_history::rename(c, &doc_id, &branch_id, &run_id, label.as_deref()))
        .await?;
    Ok(Json(json!({ "ok": true, "run": run })))
}

/// `DELETE /documents/{id}/branches/{b}/fea-history/{run_id}`: remove a recorded study.
pub async fn delete_fea_history_run(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b, run_id)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, true).await?;
    let br = branch(&st, &id, &b).await?;
    let doc_id = id.clone();
    let branch_id = br.id.clone();
    st.db
        .call(move |c| fea_history::delete(c, &doc_id, &branch_id, &run_id))
        .await?;
    Ok(Json(json!({ "ok": true })))
}
