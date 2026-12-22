//! Parametric inverse design studies (multi-objective Pareto optimisation on a
//! Component's own editable feature tree).
//!
//! Unlike voxel topology studies (`api/gen.rs`) or mesh-cage shape studies
//! (`api/gen_shape.rs`), every candidate here is a vector of the user's real
//! parametric variables (`PartStudio.variables`, `Document.variables`) and/or
//! numeric feature parameters (`Op::SetParam`), rebuilt with the exact OCCT
//! B-rep kernel and evaluated across:
//! - exact solid mass (g) and surface/volume properties,
//! - manufacturing unit cost (USD) at the requested batch quantity,
//! - DFM manufacturability checks (`gc_features::regen::dfm`), and
//! - optional structural FEA (`gc_features::regen::fea`, with semantic face
//!   fallback when aggressive parametric edits renumber topology).
//!
//! Applying a Pareto candidate writes those exact values straight back to the
//! live feature tree (`mode: "variables"`, one atomic undo step) or saves them
//! as a named Configuration in the Design Table (`mode: "configuration"`).

use super::gen::{
    body_matches, direction, lock, Status, WaitQ, MAX_ACTIVE_GLOBAL, MAX_ACTIVE_PER_ORG,
    MAX_ACTIVE_PER_USER, MAX_WAIT_MS, SLOT,
};
use super::vc::branch;
use super::{load_doc, Body, Q};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::session::Edit;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use base64::Engine;
use gc_core::{Document, Op, ParamValue, PartStudio, TabKind};
use gc_features::regen::dfm::{self, DfmRequest};
use gc_features::regen::fea::{self as regen_fea, FeaRequest};
use gc_features::regen::{BodyKind, Regen, Sources};
use gc_gen::pareto::{
    self, Constraints, CostSplit, DesignVar, EvaluatedPoint, Objective, ParametricOptions,
    ParetoOutcome, SampleMetrics, VarKind,
};
use gc_occt::SurfaceType;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

const KEEP_STUDIES: usize = 16;
const MAX_ORG_STUDIES: usize = 8;

/// Coarse display mesh deflections for fast candidate 3D slider previews.
const PREVIEW_LIN_MM: f64 = 0.45;
const PREVIEW_ANG_RAD: f64 = 0.35;

/// Wire mesh stored per evaluated point (matches `apps/web/src/tabs/generative/render.ts`).
#[derive(Debug, Clone, Serialize)]
pub struct PreviewMesh {
    pub positions: String,
    pub indices: String,
    pub triangles: usize,
    pub bytes: MeshBytes,
}

#[derive(Debug, Clone, Serialize)]
pub struct MeshBytes {
    pub positions: usize,
    pub indices: usize,
}

/// Where a design variable lives in the document so we can build exact `Op`s.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum VarTarget {
    Variable {
        name: String,
        unit: Option<String>,
    },
    DocVariable {
        name: String,
        unit: Option<String>,
    },
    FeatureParam {
        feature_id: String,
        feature_name: String,
        key: String,
        unit: Option<String>,
    },
}

impl VarTarget {
    fn id(&self) -> String {
        match self {
            VarTarget::Variable { name, .. } => format!("var:{name}"),
            VarTarget::DocVariable { name, .. } => format!("docvar:{name}"),
            VarTarget::FeatureParam {
                feature_id, key, ..
            } => format!("param:{feature_id}.{key}"),
        }
    }

    fn unit(&self) -> Option<&str> {
        match self {
            VarTarget::Variable { unit, .. }
            | VarTarget::DocVariable { unit, .. }
            | VarTarget::FeatureParam { unit, .. } => unit.as_deref(),
        }
    }

    fn format_expr(&self, val: f64, kind: VarKind) -> String {
        let num = match kind {
            VarKind::Integer => format!("{}", val.round() as i64),
            VarKind::Continuous => format_clean_f64(val),
        };
        match self.unit() {
            Some(u) if !u.is_empty() => format!("{num} {u}"),
            _ => num,
        }
    }

    fn to_op(&self, tab: &str, val: f64, kind: VarKind) -> Op {
        let expr = self.format_expr(val, kind);
        match self {
            VarTarget::Variable { name, .. } => Op::SetVariable {
                tab: tab.to_string(),
                name: name.clone(),
                expr: Some(expr),
            },
            VarTarget::DocVariable { name, .. } => Op::SetDocVariable {
                name: name.clone(),
                expr: Some(expr),
            },
            VarTarget::FeatureParam {
                feature_id, key, ..
            } => Op::SetParam {
                tab: tab.to_string(),
                feature: feature_id.clone(),
                key: key.clone(),
                value: Some(ParamValue::Expr(expr)),
            },
        }
    }
}

fn format_clean_f64(v: f64) -> String {
    let r = (v * 10_000.0).round() / 10_000.0;
    if (r - r.round()).abs() < 1e-6 {
        format!("{}", r.round() as i64)
    } else {
        let s = format!("{r:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// Recorded geometric signature of a baseline FEA face for topological fallback.
#[derive(Debug, Clone)]
struct FaceAnchor {
    orig_ref: String,
    surface: SurfaceType,
    centroid: [f64; 3],
    normal: Option<[f64; 3]>,
}

#[derive(Debug, Clone)]
struct FeaPlan {
    setup: Map<String, Value>,
    anchors: HashMap<String, FaceAnchor>,
    element_size_mm: Option<f64>,
}

struct ParametricStudy {
    id: String,
    doc: String,
    org: String,
    branch_id: String,
    branch: String,
    tab: String,
    configuration: Option<String>,
    owner: String,
    created: Instant,
    base_doc: Document,
    sources: Sources,
    body_id: String,
    body_name: String,
    material_key: String,
    material_label: String,
    density_g_cm3: f64,
    process: String,
    quantity: usize,
    run_dfm: bool,
    dfm_tier: String,
    fea: Option<FeaPlan>,
    vars: Vec<DesignVar>,
    targets: Vec<VarTarget>,
    objectives: Vec<Objective>,
    constraints: Constraints,
    opts: ParametricOptions,
    deadline_s: u64,
    status: Mutex<(Status, String)>,
    phase: Mutex<(String, f64)>,
    started: Mutex<Option<Instant>>,
    finished_ms: Mutex<Option<u64>>,
    evals: AtomicUsize,
    feasible: AtomicUsize,
    pareto_live: AtomicUsize,
    cancel: AtomicBool,
    output: Mutex<Option<Arc<ParametricOutput>>>,
    done: tokio::sync::watch::Sender<bool>,
}

struct ParametricOutput {
    outcome: ParetoOutcome,
    meshes: HashMap<String, PreviewMesh>,
    wall_ms: u64,
}

static PARAM_STUDIES: LazyLock<Mutex<Vec<Arc<ParametricStudy>>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

fn find(doc: &str, sid: &str) -> ApiResult<Arc<ParametricStudy>> {
    lock(&PARAM_STUDIES)
        .iter()
        .find(|s| s.id == sid && s.doc == doc)
        .cloned()
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "parametric study `{sid}` (studies are kept in memory; a server restart clears them)"
            ))
        })
}

fn geo_err(e: GeometryError) -> ApiError {
    match e {
        GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
        GeometryError::Failed(m) => ApiError::bad(m),
    }
}

fn part_studio<'a>(doc: &'a Document, tab: Option<&str>) -> ApiResult<(String, &'a PartStudio)> {
    match tab {
        Some(t) => {
            if let Some(found) = doc.tabs.get(t) {
                return match &found.kind {
                    TabKind::PartStudio(ps) => Ok((found.id.clone(), ps)),
                    _ => Err(ApiError::bad(format!("tab `{t}` is not a Component"))),
                };
            }
            if let Some(found) = doc
                .ordered_tabs()
                .into_iter()
                .find(|x| x.name.eq_ignore_ascii_case(t))
            {
                return match &found.kind {
                    TabKind::PartStudio(ps) => Ok((found.id.clone(), ps)),
                    _ => Err(ApiError::bad(format!("tab `{t}` is not a Component"))),
                };
            }
            Err(ApiError::not_found(format!("tab `{t}`")))
        }
        None => doc
            .ordered_tabs()
            .into_iter()
            .find_map(|t| match &t.kind {
                TabKind::PartStudio(ps) => Some((t.id.clone(), ps)),
                _ => None,
            })
            .ok_or_else(|| ApiError::bad("the document has no Component tab")),
    }
}

/// Parse a plain numeric literal with an optional trailing unit (`"4.5 mm"`, `"12"`, `"30 deg"`).
/// Returns `None` for derived formula expressions (`"2 * width"`, `"a + b"`).
fn parse_numeric_expr(expr: &str) -> Option<(f64, Option<String>)> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    if matches!(bytes.get(i), Some(b'+' | b'-')) {
        i += 1;
    }
    let mut has_digit = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        has_digit = true;
        i += 1;
    }
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            has_digit = true;
            i += 1;
        }
    }
    if !has_digit {
        return None;
    }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        let mut j = i + 1;
        if matches!(bytes.get(j), Some(b'+' | b'-')) {
            j += 1;
        }
        let mut exp_digits = false;
        while j < bytes.len() && bytes[j].is_ascii_digit() {
            exp_digits = true;
            j += 1;
        }
        if exp_digits {
            i = j;
        }
    }
    let num: f64 = trimmed[..i].parse().ok()?;
    if !num.is_finite() {
        return None;
    }
    let rest = trimmed[i..].trim();
    if rest.is_empty() {
        return Some((num, None));
    }
    // Only accept clean alphabetic/degree unit suffixes (no operators or variable names).
    if rest.len() <= 6
        && rest
            .chars()
            .all(|c| c.is_ascii_alphabetic() || c == '°' || c == '%')
    {
        Some((num, Some(rest.to_string())))
    } else {
        None
    }
}

fn infer_var_kind(key: &str, val: f64, unit: Option<&str>) -> VarKind {
    let k = key.to_ascii_lowercase();
    if unit.is_none()
        && (k.contains("count")
            || k.contains("instances")
            || k.contains("num_")
            || k.ends_with("_n")
            || k == "sides"
            || k == "teeth"
            || k == "turns")
        && (val - val.round()).abs() < 1e-6
    {
        VarKind::Integer
    } else {
        VarKind::Continuous
    }
}

fn suggest_bounds(val: f64, kind: VarKind, key: &str) -> (f64, f64, f64) {
    if kind == VarKind::Integer {
        let iv = val.round();
        let lo = (iv - 2.0).max(1.0);
        let hi = (iv + 4.0).max(lo + 2.0);
        return (lo, hi, 1.0);
    }
    let k = key.to_ascii_lowercase();
    if k.contains("k_factor") {
        return (0.25, 0.5, 0.05);
    }
    if val > 0.0 {
        let lo = (val * 0.5).max(if val >= 2.0 { 0.5 } else { 0.1 });
        let hi = val * 1.6;
        let span = hi - lo;
        let step = if span >= 50.0 {
            1.0
        } else if span >= 8.0 {
            0.5
        } else if span >= 2.0 {
            0.25
        } else {
            0.1
        };
        let lo_r = (lo / step).floor().max(1.0) * step;
        let hi_r = (hi / step).ceil() * step;
        (
            (lo_r * 1000.0).round() / 1000.0,
            (hi_r * 1000.0).round() / 1000.0,
            step,
        )
    } else if val < 0.0 {
        let hi = val * 0.5;
        let lo = val * 1.5;
        (lo, hi, 0.5)
    } else {
        (0.0, 10.0, 0.5)
    }
}

fn is_optimisable_param_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    // Skip purely administrative/non-geometric keys.
    !matches!(
        k.as_str(),
        "id" | "seed" | "version" | "order" | "flip" | "symmetric" | "draft_outward"
    )
}

// ---------------------------------------------------------------- discover endpoint

#[derive(Debug, Deserialize, Default)]
pub struct DiscoverQ {
    #[serde(default)]
    pub tab: Option<String>,
}

/// `GET /documents/{id}/branches/{b}/parametric/discover?tab=`:
/// Auto-discover optimisable variables (Part Studio vars, Document vars, and
/// numeric feature parameters) with sensible `[min, max, step]` defaults, plus
/// any existing FEA setup and DFM process on the Component.
pub async fn discover(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Q(q): Q<DiscoverQ>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    let (tab_id, ps) = part_studio(&doc, q.tab.as_deref())?;

    let mut discovered: Vec<Value> = Vec::new();

    // 1. Part Studio variables (highest priority — user's explicit parametric drivers)
    for (name, expr) in &ps.variables {
        if let Some((val, unit)) = parse_numeric_expr(expr) {
            let kind = infer_var_kind(name, val, unit.as_deref());
            let (min, max, step) = suggest_bounds(val, kind, name);
            discovered.push(json!({
                "id": format!("var:{name}"),
                "source": "variable",
                "name": name,
                "label": format!("#{name}"),
                "expr": expr,
                "baseline": val,
                "min": min,
                "max": max,
                "step": step,
                "kind": kind,
                "unit": unit,
                "recommended": true,
            }));
        }
    }

    // 2. Document-level variables (not shadowed by the tab)
    for (name, expr) in &doc.variables {
        if ps.variables.contains_key(name) {
            continue;
        }
        if let Some((val, unit)) = parse_numeric_expr(expr) {
            let kind = infer_var_kind(name, val, unit.as_deref());
            let (min, max, step) = suggest_bounds(val, kind, name);
            discovered.push(json!({
                "id": format!("docvar:{name}"),
                "source": "doc_variable",
                "name": name,
                "label": format!("#{name} (doc)"),
                "expr": expr,
                "baseline": val,
                "min": min,
                "max": max,
                "step": step,
                "kind": kind,
                "unit": unit,
                "recommended": true,
            }));
        }
    }

    // 3. Direct numeric feature parameters (so even models without #variables work out of the box!)
    let mut feats: Vec<_> = ps.features.values().filter(|f| !f.suppressed).collect();
    feats.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    let has_named_vars = !discovered.is_empty();
    for feat in feats {
        if feat.kind == "sketch" || feat.kind == "mesh" || feat.kind == "import" {
            continue;
        }
        for (key, pv) in &feat.params {
            if !is_optimisable_param_key(key) {
                continue;
            }
            if let ParamValue::Expr(expr) = pv {
                if let Some((val, unit)) = parse_numeric_expr(expr) {
                    if val.abs() < 1e-9 && key != "draft_angle" {
                        continue;
                    }
                    let kind = infer_var_kind(key, val, unit.as_deref());
                    let (min, max, step) = suggest_bounds(val, kind, key);
                    discovered.push(json!({
                        "id": format!("param:{}.{}", feat.id, key),
                        "source": "feature_param",
                        "feature_id": feat.id,
                        "feature_name": feat.name,
                        "feature_kind": feat.kind,
                        "key": key,
                        "label": format!("{} · {}", feat.name, key),
                        "expr": expr,
                        "baseline": val,
                        "min": min,
                        "max": max,
                        "step": step,
                        "kind": kind,
                        "unit": unit,
                        "recommended": !has_named_vars,
                    }));
                }
            }
        }
    }

    // Detect existing FEA setup on this tab
    let fea_col = ps.collections.get(regen_fea::COLLECTION);
    let mut fea_fixtures = Vec::<String>::new();
    let mut fea_loads = Vec::<Value>::new();
    let mut fea_material: Option<String> = None;
    let mut fea_target: Option<f64> = None;
    if let Some(col) = fea_col {
        for v in col.values() {
            match v["kind"].as_str() {
                Some("study") => {
                    if let Some(m) = v["material"].as_str() {
                        fea_material = Some(m.to_string());
                    }
                    fea_target = v["target_sf"].as_f64();
                }
                Some("fixture") => {
                    if let Some(arr) = v["faces"].as_array() {
                        for f in arr.iter().filter_map(Value::as_str) {
                            fea_fixtures.push(f.to_string());
                        }
                    } else if let Some(s) = v["faces"].as_str() {
                        fea_fixtures.push(s.to_string());
                    }
                }
                Some("load") => {
                    fea_loads.push(v.clone());
                }
                _ => {}
            }
        }
    }

    // Detect stored DFM process if any
    let dfm_process = ps
        .collections
        .get("parts")
        .and_then(|parts| {
            parts
                .values()
                .find_map(|p| p["made_by"].as_str().map(str::to_string))
        })
        .unwrap_or_else(|| "cnc_milling".to_string());

    Ok(Json(json!({
        "ok": true,
        "tab": tab_id,
        "variables": discovered,
        "fea": {
            "has_setup": !fea_fixtures.is_empty() && !fea_loads.is_empty(),
            "material": fea_material,
            "fixtures": fea_fixtures,
            "loads_count": fea_loads.len(),
            "loads": fea_loads,
            "target_sf": fea_target,
        },
        "default_process": dfm_process,
        "materials": [
            { "key": "al6061", "label": "Aluminium 6061-T6", "density_g_cm3": 2.70 },
            { "key": "steel1018", "label": "Steel 1018", "density_g_cm3": 7.87 },
            { "key": "petg", "label": "PETG", "density_g_cm3": 1.27 },
            { "key": "pla", "label": "PLA", "density_g_cm3": 1.24 },
            { "key": "abs", "label": "ABS", "density_g_cm3": 1.04 },
            { "key": "asa", "label": "ASA", "density_g_cm3": 1.07 },
            { "key": "pa", "label": "Nylon (PA12)", "density_g_cm3": 1.10 },
            { "key": "resin", "label": "SLA Resin", "density_g_cm3": 1.18 },
        ],
        "processes": [
            { "key": "cnc_milling", "label": "CNC Milling (3-axis)" },
            { "key": "fdm", "label": "FDM 3D Print" },
            { "key": "sls", "label": "SLS 3D Print" },
            { "key": "sheet_metal", "label": "Sheet Metal (Laser + Brake)" },
            { "key": "injection_molding", "label": "Injection Molding" },
        ],
    })))
}

// ---------------------------------------------------------------- material & cost model

fn material_info(key: &str) -> (&'static str, &'static str, f64, &'static str) {
    let k = key.trim().to_ascii_lowercase().replace([' ', '-', '_'], "");
    match k.as_str() {
        "al6061" | "aluminium" | "aluminum" | "6061" | "6061t6" | "aluminium6061" => {
            ("al6061", "Aluminium 6061-T6", 2.70, "aluminium")
        }
        "steel1018" | "steel" | "1018" | "aisi1018" | "mildsteel" => {
            ("steel1018", "Steel 1018", 7.87, "steel")
        }
        "pla" => ("pla", "PLA", 1.24, "plastic"),
        "abs" => ("abs", "ABS", 1.04, "plastic"),
        "asa" => ("asa", "ASA", 1.07, "plastic"),
        "pa" | "nylon" | "pa12" | "pa6" | "pacf" => ("pa", "Nylon (PA12)", 1.10, "nylon"),
        "resin" | "sla" => ("resin", "SLA Resin", 1.18, "plastic"),
        _ => ("petg", "PETG", 1.27, "plastic"),
    }
}

fn canonical_process(p: &str) -> &'static str {
    match p.trim().to_ascii_lowercase().replace('-', "_").as_str() {
        "cnc" | "cnc_mill" | "cnc_milling" | "mill" | "milling" => "cnc_milling",
        "fdm" | "fff" | "print" | "3d_print" => "fdm",
        "sls" => "sls",
        "sla" => "sla",
        "sheet" | "sheet_metal" | "laser" => "sheet_metal",
        "im" | "injection" | "injection_molding" | "molding" => "injection_molding",
        _ => "cnc_milling",
    }
}

/// Instant manufacturing unit-cost estimator mirroring `packages/ai-core/src/manufacture/quote.ts`.
#[allow(clippy::too_many_arguments)]
fn estimate_unit_cost(
    process: &str,
    family: &str,
    density: f64,
    volume_mm3: f64,
    area_mm2: f64,
    bbox_size: [f64; 3],
    faces: &[gc_occt::FaceDescriptor],
    quantity: usize,
) -> (f64, CostSplit, usize) {
    let q = quantity.max(1) as f64;
    let mat_per_kg = match family {
        "aluminium" => 6.0,
        "steel" => 2.0,
        "nylon" => 90.0,
        "plastic" => 8.0,
        _ => 10.0,
    };

    match process {
        "fdm" | "sla" => {
            // 0.8 mm perimeter shell + 20% infill (mirrors quote.ts solidRow)
            let shell = volume_mm3.min(area_mm2 * 0.8);
            let infill = 0.2 * (volume_mm3 - shell).max(0.0);
            let mass_g = ((shell + infill) / 1000.0) * density;
            let print_h = mass_g / 12.0 + 0.2;
            let rate_h = if process == "sla" { 12.0 } else { 6.0 };
            let kg_price = if process == "sla" { 60.0 } else { 25.0 };
            let material = (mass_g / 1000.0) * kg_price;
            let machine = print_h * rate_h;
            let setup = (0.1 * rate_h) / q;
            let unit = r2(material + machine + setup);
            (
                unit,
                CostSplit {
                    material: r2(material),
                    machine: r2(machine),
                    setup: r2(setup),
                    programming: 0.0,
                },
                1,
            )
        }
        "sls" => {
            let mass_kg = (volume_mm3 / 1e6) * density * 1.3;
            let print_h = volume_mm3 / 1000.0 / 60.0 + 0.5;
            let material = mass_kg * 90.0;
            let machine = print_h * 25.0;
            let setup = (0.25 * 25.0) / q;
            let unit = r2(material + machine + setup);
            (
                unit,
                CostSplit {
                    material: r2(material),
                    machine: r2(machine),
                    setup: r2(setup),
                    programming: 0.0,
                },
                1,
            )
        }
        "sheet_metal" => {
            // Laser cut perimeter approximated from surface area / thickness + bends from planar transitions
            let mut dims = bbox_size;
            dims.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let thick = dims[0].clamp(0.5, 12.0);
            let blank_area = (dims[1] * dims[2]).max(area_mm2 * 0.5);
            let perim_mm = 2.0 * (dims[1] + dims[2])
                + faces
                    .iter()
                    .filter(|f| f.surface == SurfaceType::Cylinder)
                    .map(|f| 2.0 * std::f64::consts::PI * f.radius.unwrap_or(3.0))
                    .sum::<f64>();
            let pierces = 1.0
                + faces
                    .iter()
                    .filter(|f| f.surface == SurfaceType::Cylinder)
                    .count() as f64;
            let k = match family {
                "aluminium" => 0.8,
                "plastic" | "nylon" => 1.5,
                _ => 1.0,
            };
            let speed = (20_000.0 * thick.powf(-1.3) * k).min(30_000.0);
            let cut_min = perim_mm / speed + (pierces * (0.5 + 0.1 * thick)) / 60.0;
            let material_kg = (blank_area * thick / 1e6) * density / 0.8;
            let material = material_kg * mat_per_kg;
            let machine = (cut_min / 60.0) * 120.0;
            let setup = (0.25 * 120.0) / q;
            let unit = r2(material + machine + setup);
            (
                unit,
                CostSplit {
                    material: r2(material),
                    machine: r2(machine),
                    setup: r2(setup),
                    programming: 0.0,
                },
                1,
            )
        }
        "injection_molding" => {
            // Part shot weight + cycle time + amortised aluminium/steel mold tooling
            let shot_kg = (volume_mm3 / 1e6) * density * 1.1; // +10% runner
            let max_wall = (volume_mm3 / (area_mm2 * 0.5).max(1.0)).clamp(1.0, 10.0);
            let cycle_s = 12.0 + 2.8 * max_wall * max_wall;
            let mold_cost = 1800.0 + (area_mm2 / 100.0) * 12.0;
            let material = shot_kg * mat_per_kg;
            let machine = (cycle_s / 3600.0) * 55.0;
            let setup = (mold_cost + 2.0 * 55.0) / q;
            let unit = r2(material + machine + setup);
            (
                unit,
                CostSplit {
                    material: r2(material),
                    machine: r2(machine),
                    setup: r2(setup),
                    programming: 0.0,
                },
                1,
            )
        }
        _ => {
            // CNC 3-axis milling (exact mirror of quote.ts solidRow)
            let stock = (bbox_size[0] + 6.0) * (bbox_size[1] + 6.0) * (bbox_size[2] + 3.0);
            let removed = (stock - volume_mm3).max(0.0);
            let mut dirs = std::collections::HashSet::from(["z"]);
            let mut round = 0usize;
            for f in faces {
                if f.surface != SurfaceType::Cylinder {
                    continue;
                }
                round += 1;
                if let Some(ax) = f.axis {
                    let a = [ax.dir[0].abs(), ax.dir[1].abs(), ax.dir[2].abs()];
                    let tag = if a[0] > 0.9 {
                        "x"
                    } else if a[1] > 0.9 {
                        "y"
                    } else if a[2] > 0.9 {
                        "z"
                    } else {
                        "angled"
                    };
                    dirs.insert(tag);
                }
            }
            let setups = (dirs.len() + 1).min(4);
            let mrr = match family {
                "aluminium" => 25.0,
                "plastic" | "nylon" => 40.0,
                "steel" => 6.0,
                _ => 8.0,
            };
            let finish = match family {
                "aluminium" => 20.0,
                "plastic" | "nylon" => 25.0,
                "steel" => 8.0,
                _ => 8.0,
            };
            let machine_min = removed / 1000.0 / mrr
                + area_mm2 / 100.0 / finish
                + (round as f64) * 0.3
                + (setups as f64) * 2.0;
            let stock_kg = (stock / 1e6) * density;
            let material = stock_kg * mat_per_kg;
            let machine = (machine_min / 60.0) * 80.0;
            let setup = ((0.5 * setups as f64) * 80.0) / q;
            let programming = (1.0 * 80.0) / q;
            let unit = r2(material + machine + setup + programming);
            (
                unit,
                CostSplit {
                    material: r2(material),
                    machine: r2(machine),
                    setup: r2(setup),
                    programming: r2(programming),
                },
                setups,
            )
        }
    }
}

fn r2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

// ---------------------------------------------------------------- semantic face fallback for FEA

fn capture_anchors(rg: &Regen, body_idx: usize, refs: &[String]) -> HashMap<String, FaceAnchor> {
    let mut map = HashMap::new();
    let descs = rg.bodies[body_idx].face_descriptors();
    for r in refs {
        if let Some((bi, fi)) = rg.find_face(r) {
            if bi == body_idx {
                if let Some(d) = descs.iter().find(|d| d.index == fi) {
                    map.insert(
                        r.clone(),
                        FaceAnchor {
                            orig_ref: r.clone(),
                            surface: d.surface,
                            centroid: d.centroid,
                            normal: d.normal,
                        },
                    );
                }
            }
        }
    }
    map
}

fn resolve_face_ref(
    rg: &Regen,
    body_idx: usize,
    orig: &str,
    anchors: &HashMap<String, FaceAnchor>,
    descs: &[gc_occt::FaceDescriptor],
) -> String {
    if let Some((bi, _)) = rg.find_face(orig) {
        if bi == body_idx {
            return orig.to_string();
        }
    }
    let Some(anchor) = anchors.get(orig) else {
        return orig.to_string();
    };
    let body = &rg.bodies[body_idx];
    let best = descs.iter().min_by(|a, b| {
        let score = |d: &gc_occt::FaceDescriptor| -> f64 {
            let mut s = 0.0;
            if d.surface != anchor.surface {
                s += 1000.0;
            }
            if let (Some(n1), Some(n2)) = (anchor.normal, d.normal) {
                let dot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
                s += (1.0 - dot) * 200.0;
            }
            let dx = d.centroid[0] - anchor.centroid[0];
            let dy = d.centroid[1] - anchor.centroid[1];
            let dz = d.centroid[2] - anchor.centroid[2];
            s + (dx * dx + dy * dy + dz * dz).sqrt()
        };
        score(a)
            .partial_cmp(&score(b))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if let Some(d) = best {
        if let Some(name) = body.faces.get(d.index as usize) {
            return format!("face:{name}");
        }
    }
    anchor.orig_ref.clone()
}

fn resolve_fea_setup(rg: &Regen, body_idx: usize, plan: &FeaPlan) -> Map<String, Value> {
    let descs = rg.bodies[body_idx].face_descriptors();
    let mut out = plan.setup.clone();
    if let Some(st) = out.get_mut("study").and_then(Value::as_object_mut) {
        st.insert("part".into(), json!(rg.bodies[body_idx].id));
    }
    for v in out.values_mut() {
        let kind = v["kind"].as_str().unwrap_or("");
        if kind != "fixture" && kind != "load" {
            continue;
        }
        if let Some(arr) = v.get_mut("faces").and_then(Value::as_array_mut) {
            for item in arr.iter_mut() {
                if let Some(s) = item.as_str() {
                    *item = Value::String(resolve_face_ref(rg, body_idx, s, &plan.anchors, &descs));
                }
            }
        }
    }
    out
}

// ---------------------------------------------------------------- create request

#[derive(Debug, Deserialize)]
pub struct ParamVarReq {
    /// Variable identifier: `"var:<name>"`, `"docvar:<name>"`, `"param:<fid>.<key>"`, or bare `"<name>"`.
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    pub min: f64,
    pub max: f64,
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub kind: Option<VarKind>,
}

#[derive(Debug, Deserialize)]
pub struct CreateReq {
    #[serde(default)]
    pub tab: Option<String>,
    #[serde(default)]
    pub configuration: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    /// Variables or feature parameters to vary (1–12).
    pub variables: Vec<ParamVarReq>,
    /// Objectives: `mass`, `cost`, `deflection`, `safety_factor`, `dfm`.
    #[serde(default)]
    pub objectives: Vec<Objective>,
    #[serde(default)]
    pub constraints: Constraints,
    /// Material key: `al6061`, `steel1018`, `petg`, `pla`, `abs`, `asa`, `pa`, `resin`.
    #[serde(default = "default_material")]
    pub material: String,
    /// Manufacturing process for cost & DFM: `cnc_milling`, `fdm`, `sls`, `sheet_metal`, `injection_molding`.
    #[serde(default = "default_process")]
    pub process: String,
    /// Production batch quantity for unit-cost amortisation (default 10).
    #[serde(default = "default_qty")]
    pub quantity: usize,
    /// Run DFM manufacturability checks on every candidate (default true).
    #[serde(default = "yes")]
    pub run_dfm: bool,
    /// DFM tier: `"cheap"` (default, fast) or `"all"` (includes ray-cast wall/access checks).
    #[serde(default = "default_dfm_tier")]
    pub dfm_tier: String,
    /// Optional explicit FEA fixtures; if empty and `use_tab_fea` is true, reuses tab's stored FEA setup.
    #[serde(default)]
    pub fixtures: Vec<String>,
    /// Optional explicit FEA loads.
    #[serde(default)]
    pub loads: Vec<super::gen::LoadReq>,
    /// Automatically reuse the tab's stored FEA setup when `fixtures`/`loads` are omitted (default true).
    #[serde(default = "yes")]
    pub use_tab_fea: bool,
    /// FEA voxel element size, mm (default automatic ~18k tets for fast multi-candidate solving).
    #[serde(default)]
    pub element_mm: Option<f64>,
    /// Total candidate evaluations including baseline (4–120, default 28).
    #[serde(default = "default_max_evals")]
    pub max_evals: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default = "default_deadline")]
    pub deadline_s: u64,
}

fn default_material() -> String {
    "al6061".into()
}
fn default_process() -> String {
    "cnc_milling".into()
}
fn default_qty() -> usize {
    10
}
fn default_dfm_tier() -> String {
    "cheap".into()
}
fn default_max_evals() -> usize {
    28
}
fn default_seed() -> u64 {
    42
}
fn default_deadline() -> u64 {
    300
}
fn yes() -> bool {
    true
}

fn resolve_var_req(
    doc: &Document,
    ps: &PartStudio,
    req: &ParamVarReq,
) -> ApiResult<(DesignVar, VarTarget)> {
    let raw = req.id.trim();
    let (target, baseline, default_label, default_kind) = if let Some(name) =
        raw.strip_prefix("var:")
    {
        let expr = ps
            .variables
            .get(name)
            .ok_or_else(|| ApiError::bad(format!("Component variable `{name}` not found")))?;
        let (val, unit) = parse_numeric_expr(expr).ok_or_else(|| {
            ApiError::bad(format!(
                "variable `{name}` = `{expr}` is not a plain numeric value"
            ))
        })?;
        let kind = req
            .kind
            .unwrap_or_else(|| infer_var_kind(name, val, unit.as_deref()));
        (
            VarTarget::Variable {
                name: name.to_string(),
                unit,
            },
            val,
            format!("#{name}"),
            kind,
        )
    } else if let Some(name) = raw.strip_prefix("docvar:") {
        let expr = doc
            .variables
            .get(name)
            .ok_or_else(|| ApiError::bad(format!("document variable `{name}` not found")))?;
        let (val, unit) = parse_numeric_expr(expr).ok_or_else(|| {
            ApiError::bad(format!(
                "document variable `{name}` = `{expr}` is not a plain numeric value"
            ))
        })?;
        let kind = req
            .kind
            .unwrap_or_else(|| infer_var_kind(name, val, unit.as_deref()));
        (
            VarTarget::DocVariable {
                name: name.to_string(),
                unit,
            },
            val,
            format!("#{name} (doc)"),
            kind,
        )
    } else if let Some(rest) = raw.strip_prefix("param:") {
        let (fid, key) = rest.split_once('.').ok_or_else(|| {
            ApiError::bad(format!(
                "invalid feature param `{raw}`: use param:<feature_id>.<key>"
            ))
        })?;
        let feat = ps
            .features
            .get(fid)
            .ok_or_else(|| ApiError::bad(format!("feature `{fid}` not found")))?;
        let pv = feat.params.get(key).ok_or_else(|| {
            ApiError::bad(format!("feature `{}` has no parameter `{key}`", feat.name))
        })?;
        let expr = match pv {
            ParamValue::Expr(s) => s,
            _ => {
                return Err(ApiError::bad(format!(
                    "parameter `{}.{key}` is not numeric",
                    feat.name
                )))
            }
        };
        let (val, unit) = parse_numeric_expr(expr).ok_or_else(|| {
            ApiError::bad(format!(
                "parameter `{}.{key}` = `{expr}` is not a plain numeric literal",
                feat.name
            ))
        })?;
        let kind = req
            .kind
            .unwrap_or_else(|| infer_var_kind(key, val, unit.as_deref()));
        (
            VarTarget::FeatureParam {
                feature_id: fid.to_string(),
                feature_name: feat.name.clone(),
                key: key.to_string(),
                unit,
            },
            val,
            format!("{} · {key}", feat.name),
            kind,
        )
    } else {
        // Convenience: bare variable name resolves tab variable first, then document variable.
        let clean = raw.trim_start_matches('#');
        if let Some(expr) = ps.variables.get(clean) {
            let (val, unit) = parse_numeric_expr(expr).ok_or_else(|| {
                ApiError::bad(format!("variable `{clean}` = `{expr}` is not numeric"))
            })?;
            let kind = req
                .kind
                .unwrap_or_else(|| infer_var_kind(clean, val, unit.as_deref()));
            (
                VarTarget::Variable {
                    name: clean.to_string(),
                    unit,
                },
                val,
                format!("#{clean}"),
                kind,
            )
        } else if let Some(expr) = doc.variables.get(clean) {
            let (val, unit) = parse_numeric_expr(expr).ok_or_else(|| {
                ApiError::bad(format!(
                    "document variable `{clean}` = `{expr}` is not numeric"
                ))
            })?;
            let kind = req
                .kind
                .unwrap_or_else(|| infer_var_kind(clean, val, unit.as_deref()));
            (
                VarTarget::DocVariable {
                    name: clean.to_string(),
                    unit,
                },
                val,
                format!("#{clean} (doc)"),
                kind,
            )
        } else {
            return Err(ApiError::bad(format!(
                "variable `{raw}` not found; call discover_parametric_vars to list variables and feature parameters"
            )));
        }
    };

    let dv = DesignVar {
        id: target.id(),
        label: req
            .label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(default_label),
        min: req.min,
        max: req.max,
        baseline,
        step: req.step,
        kind: default_kind,
        unit: target.unit().map(str::to_string),
    };
    dv.validate().map_err(ApiError::bad)?;
    Ok((dv, target))
}

/// An FEA study setup and the face references its fixtures and loads name.
type FeaSetup = (Map<String, Value>, Vec<String>);

fn build_fea_setup_from_req(
    req: &CreateReq,
    ps: &PartStudio,
    mat_key: &str,
    body_id: &str,
) -> ApiResult<Option<FeaSetup>> {
    if !req.fixtures.is_empty() && !req.loads.is_empty() {
        let mut setup = Map::new();
        setup.insert(
            "study".into(),
            json!({ "kind": "study", "material": mat_key, "part": body_id }),
        );
        setup.insert(
            "fix_0".into(),
            json!({ "kind": "fixture", "name": "Fixed", "faces": req.fixtures }),
        );
        let mut all_refs = req.fixtures.clone();
        for (i, l) in req.loads.iter().enumerate() {
            if l.faces.is_empty() {
                return Err(ApiError::bad(format!("load {i} has no faces")));
            }
            all_refs.extend(l.faces.iter().cloned());
            let (mag, dir_v) = match (l.force_n, l.magnitude_n, &l.direction) {
                (Some(f), _, _) => {
                    let m = (f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt();
                    if m <= 0.0 {
                        return Err(ApiError::bad(format!("load {i} force_n is zero")));
                    }
                    (m, json!([f[0] / m, f[1] / m, f[2] / m]))
                }
                (None, Some(m), Some(d)) => {
                    let dv = direction(d).map_err(ApiError::bad)?;
                    (m, json!(dv))
                }
                (None, Some(m), None) => (m, json!([0.0, 0.0, -1.0])),
                _ => {
                    return Err(ApiError::bad(format!(
                        "load {i}: give force_n or magnitude_n + direction"
                    )))
                }
            };
            setup.insert(
                format!("load_{i}"),
                json!({
                    "kind": "load",
                    "type": "force",
                    "name": format!("Load {}", i + 1),
                    "faces": l.faces,
                    "force_n": mag,
                    "direction": dir_v,
                }),
            );
        }
        return Ok(Some((setup, all_refs)));
    }
    if req.use_tab_fea {
        if let Some(col) = ps.collections.get(regen_fea::COLLECTION) {
            let mut setup = Map::new();
            let mut refs = Vec::new();
            let mut has_fix = false;
            let mut has_load = false;
            for (k, v) in col {
                match v["kind"].as_str() {
                    Some("fixture") => {
                        has_fix = true;
                        if let Some(a) = v["faces"].as_array() {
                            refs.extend(a.iter().filter_map(Value::as_str).map(str::to_string));
                        }
                    }
                    Some("load") => {
                        has_load = true;
                        if let Some(a) = v["faces"].as_array() {
                            refs.extend(a.iter().filter_map(Value::as_str).map(str::to_string));
                        }
                    }
                    _ => {}
                }
                setup.insert(k.clone(), v.clone());
            }
            if has_fix && has_load {
                if !setup.contains_key("study") {
                    setup.insert(
                        "study".into(),
                        json!({ "kind": "study", "material": mat_key, "part": body_id }),
                    );
                }
                return Ok(Some((setup, refs)));
            }
        }
    }
    Ok(None)
}

/// `POST /documents/{id}/branches/{b}/gen/parametric-studies`: plan a parametric inverse study.
pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<CreateReq>,
) -> ApiResult<Json<Value>> {
    let (info, _) = load_doc(&st, ctx.uid(), &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    let (tab_id, ps) = part_studio(&doc, req.tab.as_deref())?;

    if req.variables.is_empty() || req.variables.len() > 12 {
        return Err(ApiError::bad(
            "choose between 1 and 12 variables/parameters to optimise",
        ));
    }
    let mut vars = Vec::with_capacity(req.variables.len());
    let mut targets = Vec::with_capacity(req.variables.len());
    let mut seen_ids = std::collections::HashSet::new();
    for vr in &req.variables {
        let (dv, tgt) = resolve_var_req(&doc, ps, vr)?;
        if !seen_ids.insert(dv.id.clone()) {
            return Err(ApiError::bad(format!("duplicate variable `{}`", dv.id)));
        }
        vars.push(dv);
        targets.push(tgt);
    }

    let (mat_key, mat_label, density, _) = material_info(&req.material);
    let process = canonical_process(&req.process).to_string();
    let quantity = req.quantity.clamp(1, 1_000_000);
    let dfm_tier = if req.dfm_tier.eq_ignore_ascii_case("all") {
        "all".to_string()
    } else {
        "cheap".to_string()
    };

    let sources = super::derived::sources_for(&st, ctx.uid(), &doc).await?;
    let want_body = req.body.clone();
    let cfg = req.configuration.clone();

    // Probe baseline rebuild once to resolve body id/name and capture FEA face anchors.
    let raw_fea = build_fea_setup_from_req(&req, ps, mat_key, "")?;
    let fea_refs_probe: Vec<String> = raw_fea.as_ref().map(|x| x.1.clone()).unwrap_or_default();
    let raw_setup_probe = raw_fea.as_ref().map(|x| x.0.clone());
    let req_elem = req.element_mm;

    let probe = st
        .geometry
        .with_part_studio(
            &doc,
            &tab_id,
            cfg.as_deref(),
            sources.clone(),
            Box::new(move |rg| {
                let bi = match want_body.as_deref() {
                    Some(w) => rg
                        .bodies
                        .iter()
                        .position(|b| b.kind == BodyKind::Solid && body_matches(b, w))
                        .ok_or_else(|| format!("part `{w}` not found"))?,
                    None => rg
                        .bodies
                        .iter()
                        .position(|b| b.kind == BodyKind::Solid)
                        .ok_or_else(|| "the Component has no solid body to optimise".to_string())?,
                };
                let body = &rg.bodies[bi];
                let anchors = capture_anchors(rg, bi, &fea_refs_probe);
                let anchors_json: Vec<Value> = anchors
                    .values()
                    .map(|a| {
                        json!({
                            "orig_ref": a.orig_ref,
                            "surface": format!("{:?}", a.surface),
                            "centroid": a.centroid,
                            "normal": a.normal,
                        })
                    })
                    .collect();
                // Check FEA auto element size once so all candidates use a consistent mesh scale.
                let mut auto_elem = req_elem;
                if auto_elem.is_none() {
                    if let Some(mut setup) = raw_setup_probe {
                        if let Some(s) = setup.get_mut("study").and_then(Value::as_object_mut) {
                            s.insert("part".into(), json!(body.id));
                        }
                        if let Ok(chk) = regen_fea::fea(
                            rg,
                            &FeaRequest {
                                action: "check".into(),
                                ..Default::default()
                            },
                            &setup,
                        ) {
                            if let Some(sz) = chk["auto_element_size_mm"].as_f64() {
                                // ~1.25x coarser than single-solve default -> ~2x faster (~20k tets)
                                auto_elem = Some(((sz * 1.25) * 100.0).round() / 100.0);
                            }
                        }
                    }
                }
                Ok(json!({
                    "body_id": body.id,
                    "body_name": body.name,
                    "anchors": anchors_json,
                    "element_mm": auto_elem,
                }))
            }),
        )
        .await
        .map_err(geo_err)?;

    let body_id = probe["body_id"].as_str().unwrap_or("").to_string();
    let body_name = probe["body_name"].as_str().unwrap_or("Part").to_string();
    let fea_plan = if let Some((mut setup, _)) = raw_fea {
        if let Some(s) = setup.get_mut("study").and_then(Value::as_object_mut) {
            s.insert("part".into(), json!(body_id));
        }
        let mut anchors = HashMap::new();
        if let Some(arr) = probe["anchors"].as_array() {
            for a in arr {
                let orig = a["orig_ref"].as_str().unwrap_or("").to_string();
                let surface = match a["surface"].as_str().unwrap_or("Plane") {
                    "Cylinder" => SurfaceType::Cylinder,
                    "Cone" => SurfaceType::Cone,
                    "Sphere" => SurfaceType::Sphere,
                    "Torus" => SurfaceType::Torus,
                    "BSpline" => SurfaceType::BSpline,
                    "Other" => SurfaceType::Other,
                    _ => SurfaceType::Plane,
                };
                let c = a["centroid"].as_array().map(|v| {
                    [
                        v.first().and_then(Value::as_f64).unwrap_or(0.0),
                        v.get(1).and_then(Value::as_f64).unwrap_or(0.0),
                        v.get(2).and_then(Value::as_f64).unwrap_or(0.0),
                    ]
                });
                let n = a["normal"].as_array().map(|v| {
                    [
                        v.first().and_then(Value::as_f64).unwrap_or(0.0),
                        v.get(1).and_then(Value::as_f64).unwrap_or(0.0),
                        v.get(2).and_then(Value::as_f64).unwrap_or(0.0),
                    ]
                });
                if !orig.is_empty() {
                    anchors.insert(
                        orig.clone(),
                        FaceAnchor {
                            orig_ref: orig,
                            surface,
                            centroid: c.unwrap_or([0.0; 3]),
                            normal: n,
                        },
                    );
                }
            }
        }
        Some(FeaPlan {
            setup,
            anchors,
            element_size_mm: probe["element_mm"].as_f64(),
        })
    } else {
        None
    };

    // Determine active objectives: if none passed, default to Mass + Cost (+ Deflection if FEA active).
    let mut objectives = req.objectives;
    if objectives.is_empty() {
        objectives.push(Objective::Mass);
        objectives.push(Objective::Cost);
        if fea_plan.is_some() {
            objectives.push(Objective::Deflection);
        }
    } else if fea_plan.is_none() {
        objectives.retain(|o| !matches!(o, Objective::Deflection | Objective::SafetyFactor));
        if objectives.is_empty() {
            objectives = vec![Objective::Mass, Objective::Cost];
        }
    }

    let mut constraints = req.constraints;
    if fea_plan.is_none() {
        constraints.min_safety_factor = None;
        constraints.max_deflection_mm = None;
    }

    let opts = ParametricOptions {
        max_evals: req.max_evals.clamp(4, 120),
        seed: req.seed,
        ..Default::default()
    };

    let (done, _) = tokio::sync::watch::channel(false);
    let s = Arc::new(ParametricStudy {
        id: format!("ps{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
        doc: id.clone(),
        org: info.org_id.clone(),
        branch_id: br.id.clone(),
        branch: br.name.clone(),
        tab: tab_id,
        configuration: cfg,
        owner: ctx.uid().to_string(),
        created: Instant::now(),
        base_doc: doc,
        sources,
        body_id,
        body_name,
        material_key: mat_key.to_string(),
        material_label: mat_label.to_string(),
        density_g_cm3: density,
        process,
        quantity,
        run_dfm: req.run_dfm,
        dfm_tier,
        fea: fea_plan,
        vars,
        targets,
        objectives,
        constraints,
        opts,
        deadline_s: req.deadline_s.clamp(20, 1200),
        status: Mutex::new((Status::Planned, String::new())),
        phase: Mutex::new(("planned".into(), 0.0)),
        started: Mutex::new(None),
        finished_ms: Mutex::new(None),
        evals: AtomicUsize::new(0),
        feasible: AtomicUsize::new(0),
        pareto_live: AtomicUsize::new(0),
        cancel: AtomicBool::new(false),
        output: Mutex::new(None),
        done,
    });

    {
        let mut all = lock(&PARAM_STUDIES);
        let is_active = |x: &Arc<ParametricStudy>| {
            matches!(lock(&x.status).0, Status::Running | Status::Queued)
        };
        while all.iter().filter(|x| x.org == s.org).count() >= MAX_ORG_STUDIES {
            if let Some(i) = all.iter().position(|x| x.org == s.org && !is_active(x)) {
                all.remove(i);
            } else {
                return Err(ApiError::TooManyRequests {
                    retry_after_secs: 15,
                });
            }
        }
        while all.len() >= KEEP_STUDIES {
            let victim = all
                .iter()
                .position(|x| x.org == s.org && !is_active(x))
                .or_else(|| all.iter().position(|x| !is_active(x)));
            if let Some(i) = victim {
                all.remove(i);
            } else {
                return Err(ApiError::TooManyRequests {
                    retry_after_secs: 15,
                });
            }
        }
        all.push(s.clone());
    }

    Ok(Json(study_json(&s, false)))
}

// ---------------------------------------------------------------- candidate evaluation

fn encode_f32(v: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(v.len() * 4);
    for &x in v {
        bytes.extend_from_slice(&x.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn encode_u32(v: &[u32]) -> String {
    let mut bytes = Vec::with_capacity(v.len() * 4);
    for &x in v {
        bytes.extend_from_slice(&x.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

async fn evaluate_point(
    st: &AppState,
    study: &ParametricStudy,
    values: &[f64],
) -> (SampleMetrics, Option<PreviewMesh>) {
    let t0 = Instant::now();
    let mut doc = study.base_doc.clone();
    for ((tgt, var), &val) in study.targets.iter().zip(&study.vars).zip(values) {
        let op = tgt.to_op(&study.tab, val, var.kind);
        if let Err(e) = gc_core::apply(&mut doc, &op) {
            return (
                SampleMetrics {
                    rebuild_ok: false,
                    error: Some(format!("parameter op failed: {e}")),
                    eval_ms: t0.elapsed().as_millis() as u64,
                    ..Default::default()
                },
                None,
            );
        }
    }

    let body_id = study.body_id.clone();
    let tab = study.tab.clone();
    let tab_for_dfm = tab.clone();
    let cfg = study.configuration.clone();
    let mat_key = study.material_key.clone();
    let (_, _, density, family) = material_info(&mat_key);
    let process = study.process.clone();
    let qty = study.quantity;
    let run_dfm = study.run_dfm;
    let dfm_tier = study.dfm_tier.clone();
    let fea_plan = study.fea.clone();
    let doc_for_dfm = doc.clone();

    let res = st
        .geometry
        .with_part_studio(
            &doc,
            &tab,
            cfg.as_deref(),
            study.sources.clone(),
            Box::new(move |rg| {
                // Check for feature rebuild errors first.
                if let Some((fid, fst)) = rg.status.iter().find(|(_, s)| s.status == "error") {
                    let msg = fst
                        .message
                        .clone()
                        .unwrap_or_else(|| format!("feature `{fid}` failed to rebuild"));
                    return Ok(json!({ "rebuild_ok": false, "error": msg }));
                }
                let bi = rg
                    .bodies
                    .iter()
                    .position(|b| b.kind == BodyKind::Solid && b.id == body_id)
                    .or_else(|| rg.bodies.iter().position(|b| b.kind == BodyKind::Solid));
                let Some(bi) = bi else {
                    return Ok(json!({
                        "rebuild_ok": false,
                        "error": "solid body vanished under these parameters"
                    }));
                };
                let body = &rg.bodies[bi];
                let Some(mp) = body
                    .mass()
                    .filter(|m| m.volume > 1e-6 && m.volume.is_finite())
                else {
                    return Ok(json!({
                        "rebuild_ok": false,
                        "error": "solid has zero or invalid volume"
                    }));
                };

                let mesh = body.shape.mesh(PREVIEW_LIN_MM, PREVIEW_ANG_RAD).ok();
                let mut bmin = [f64::INFINITY; 3];
                let mut bmax = [f64::NEG_INFINITY; 3];
                let preview = if let Some(m) = &mesh {
                    for chunk in m.positions.as_chunks::<3>().0 {
                        for a in 0..3 {
                            let v = chunk[a] as f64;
                            bmin[a] = bmin[a].min(v);
                            bmax[a] = bmax[a].max(v);
                        }
                    }
                    Some(json!({
                        "positions": encode_f32(&m.positions),
                        "indices": encode_u32(&m.indices),
                        "triangles": m.indices.len() / 3,
                        "bytes": {
                            "positions": m.positions.len() * 4,
                            "indices": m.indices.len() * 4,
                        }
                    }))
                } else {
                    None
                };
                let bbox_size = if bmin[0].is_finite() {
                    [
                        (bmax[0] - bmin[0]).max(0.1),
                        (bmax[1] - bmin[1]).max(0.1),
                        (bmax[2] - bmin[2]).max(0.1),
                    ]
                } else {
                    let s = mp.volume.cbrt();
                    [s, s, s]
                };

                let faces = body.face_descriptors();
                let mass_g = r2(mp.volume * density / 1000.0);
                let (unit_cost, split, setups) = estimate_unit_cost(
                    &process, family, density, mp.volume, mp.area, bbox_size, &faces, qty,
                );

                // Optional DFM check
                let mut dfm_errors = 0usize;
                let mut dfm_warnings = 0usize;
                let mut dfm_issues = Vec::<String>::new();
                if run_dfm {
                    let dfm_req = DfmRequest {
                        parts: vec![body.id.clone()],
                        processes: vec![process.clone()],
                        tier: Some(dfm_tier.clone()),
                        fresh: true,
                        ..Default::default()
                    };
                    if let Ok(rep) =
                        dfm::run(rg, &doc_for_dfm, &tab_for_dfm, &dfm_req, &mut |_| true)
                    {
                        dfm_errors = rep["summary"]["errors"].as_u64().unwrap_or(0) as usize;
                        dfm_warnings = rep["summary"]["warnings"].as_u64().unwrap_or(0) as usize;
                        if let Some(arr) = rep["issues"].as_array() {
                            for iss in arr.iter().take(5) {
                                let sev = iss["severity"].as_str().unwrap_or("warning");
                                let title = iss["title"]
                                    .as_str()
                                    .or_else(|| iss["message"].as_str())
                                    .unwrap_or("DFM issue");
                                dfm_issues.push(format!("[{sev}] {title}"));
                            }
                        }
                    }
                }

                // Optional FEA check
                let mut safety_factor: Option<f64> = None;
                let mut max_vm: Option<f64> = None;
                let mut max_defl: Option<f64> = None;
                let mut fea_error: Option<String> = None;
                if let Some(ref fp) = fea_plan {
                    let resolved = resolve_fea_setup(rg, bi, fp);
                    let freq = FeaRequest {
                        action: "run".into(),
                        element_size: fp.element_size_mm,
                        mesh: false,
                        ..Default::default()
                    };
                    match regen_fea::fea(rg, &freq, &resolved) {
                        Ok(out) => {
                            safety_factor = out["min_safety_factor"]["value"].as_f64();
                            max_vm = out["max_von_mises"]["mpa"].as_f64();
                            max_defl = out["max_deflection"]["mm"].as_f64();
                        }
                        Err(e) => {
                            fea_error = Some(e);
                        }
                    }
                }

                Ok(json!({
                    "rebuild_ok": true,
                    "error": fea_error,
                    "mass_g": mass_g,
                    "volume_mm3": r2(mp.volume),
                    "area_mm2": r2(mp.area),
                    "unit_cost_usd": unit_cost,
                    "cost_split": split,
                    "setups": setups,
                    "safety_factor": safety_factor,
                    "max_von_mises_mpa": max_vm,
                    "max_deflection_mm": max_defl,
                    "dfm_errors": dfm_errors,
                    "dfm_warnings": dfm_warnings,
                    "dfm_issues": dfm_issues,
                    "preview": preview,
                }))
            }),
        )
        .await;

    let elapsed = t0.elapsed().as_millis() as u64;
    match res {
        Ok(v) => {
            let rebuild_ok = v["rebuild_ok"].as_bool().unwrap_or(false);
            let preview = v.get("preview").and_then(|p| {
                if p.is_null() {
                    return None;
                }
                Some(PreviewMesh {
                    positions: p["positions"].as_str()?.to_string(),
                    indices: p["indices"].as_str()?.to_string(),
                    triangles: p["triangles"].as_u64().unwrap_or(0) as usize,
                    bytes: MeshBytes {
                        positions: p["bytes"]["positions"].as_u64().unwrap_or(0) as usize,
                        indices: p["bytes"]["indices"].as_u64().unwrap_or(0) as usize,
                    },
                })
            });
            let metrics = SampleMetrics {
                rebuild_ok,
                error: v["error"].as_str().map(str::to_string),
                mass_g: v["mass_g"].as_f64().unwrap_or(0.0),
                volume_mm3: v["volume_mm3"].as_f64().unwrap_or(0.0),
                area_mm2: v["area_mm2"].as_f64().unwrap_or(0.0),
                unit_cost_usd: v["unit_cost_usd"].as_f64().unwrap_or(0.0),
                cost_split: serde_json::from_value(v["cost_split"].clone()).unwrap_or_default(),
                setups: v["setups"].as_u64().unwrap_or(1) as usize,
                safety_factor: v["safety_factor"].as_f64(),
                max_von_mises_mpa: v["max_von_mises_mpa"].as_f64(),
                max_deflection_mm: v["max_deflection_mm"].as_f64(),
                dfm_errors: v["dfm_errors"].as_u64().unwrap_or(0) as usize,
                dfm_warnings: v["dfm_warnings"].as_u64().unwrap_or(0) as usize,
                dfm_issues: v["dfm_issues"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default(),
                eval_ms: elapsed,
            };
            (metrics, preview)
        }
        Err(e) => (
            SampleMetrics {
                rebuild_ok: false,
                error: Some(e.to_string()),
                eval_ms: elapsed,
                ..Default::default()
            },
            None,
        ),
    }
}

// ---------------------------------------------------------------- run / status / cancel / mesh / apply

async fn wait_for(s: &ParametricStudy, wait_ms: u64) {
    let mut rx = s.done.subscribe();
    let wait = Duration::from_millis(wait_ms.min(MAX_WAIT_MS));
    let _ = tokio::time::timeout(wait, async {
        while !*rx.borrow() {
            if rx.changed().await.is_err() {
                break;
            }
        }
    })
    .await;
}

/// Atomically checks concurrency limits and transitions a `Planned` study to
/// `Queued`. Caller MUST hold `&PARAM_STUDIES` (`all`) and MUST NOT hold any
/// study's `status` mutex so lock ordering is strictly `PARAM_STUDIES -> study`.
fn try_queue_study(all: &[Arc<ParametricStudy>], s: &Arc<ParametricStudy>) -> ApiResult<bool> {
    if lock(&s.status).0 != Status::Planned {
        return Ok(false);
    }
    let is_active = |x: &Arc<ParametricStudy>| {
        !Arc::ptr_eq(x, s) && matches!(lock(&x.status).0, Status::Running | Status::Queued)
    };
    let user_active = all
        .iter()
        .filter(|x| x.owner == s.owner && is_active(x))
        .count();
    let org_active = all
        .iter()
        .filter(|x| x.org == s.org && is_active(x))
        .count();
    let global_active = all.iter().filter(|x| is_active(x)).count();
    if user_active >= MAX_ACTIVE_PER_USER
        || org_active >= MAX_ACTIVE_PER_ORG
        || global_active >= MAX_ACTIVE_GLOBAL
    {
        return Err(ApiError::TooManyRequests {
            retry_after_secs: 15,
        });
    }
    *lock(&s.status) = (Status::Queued, String::new());
    *lock(&s.phase) = ("queued".into(), 0.0);
    Ok(true)
}

/// `POST /documents/{id}/parametric-studies/{sid}/run?wait_ms=`: start or join the study.
pub async fn run(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
    Q(q): Q<WaitQ>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let start = {
        let all = lock(&PARAM_STUDIES);
        try_queue_study(&all, &s)?
    };

    if start {
        let s2 = s.clone();
        let st2 = st.clone();
        tokio::spawn(async move {
            let _permit = SLOT.acquire().await.ok();
            let t0 = Instant::now();
            *lock(&s2.started) = Some(t0);
            *lock(&s2.status) = (Status::Running, String::new());
            *lock(&s2.phase) = ("Evaluating baseline design".into(), 0.02);

            let deadline = t0 + Duration::from_secs(s2.deadline_s);
            let s_work = s2.clone();
            let st_work = st2.clone();

            let res = tokio::task::spawn_blocking(move || {
                let handle = tokio::runtime::Handle::current();
                let mut meshes: HashMap<String, PreviewMesh> = HashMap::new();
                let out = pareto::optimize(
                    &s_work.vars,
                    &s_work.objectives,
                    &s_work.constraints,
                    &s_work.opts,
                    |idx, vals| {
                        let cid = if idx == 0 {
                            "base".to_string()
                        } else {
                            format!("p{idx}")
                        };
                        let (metrics, mesh) =
                            handle.block_on(evaluate_point(&st_work, &s_work, vals));
                        if let Some(m) = mesh {
                            meshes.insert(cid, m);
                        }
                        metrics
                    },
                    || s_work.cancel.load(Ordering::Relaxed) || Instant::now() >= deadline,
                    |prog| {
                        s_work.evals.store(prog.evals_used, Ordering::Relaxed);
                        s_work
                            .feasible
                            .store(prog.feasible_count, Ordering::Relaxed);
                        s_work
                            .pareto_live
                            .store(prog.pareto_count, Ordering::Relaxed);
                        let frac = (prog.evals_used as f64 / prog.planned_evals.max(1) as f64)
                            .clamp(0.0, 0.99);
                        *lock(&s_work.phase) = (prog.phase, frac);
                    },
                );
                out.map(|outcome| (outcome, meshes))
            })
            .await;

            let wall_ms = t0.elapsed().as_millis() as u64;
            *lock(&s2.finished_ms) = Some(wall_ms);
            match res {
                Ok(Ok((outcome, meshes))) => {
                    let was_cancelled = s2.cancel.load(Ordering::Relaxed);
                    let msg = if was_cancelled {
                        format!(
                            "stopped early after {} evaluations; {} Pareto candidate{} kept",
                            outcome.evals_used,
                            outcome.pareto_ids.len(),
                            if outcome.pareto_ids.len() == 1 {
                                ""
                            } else {
                                "s"
                            }
                        )
                    } else if Instant::now() >= deadline && outcome.cancelled {
                        format!(
                            "reached {} s deadline after {} evaluations; best Pareto front kept",
                            s2.deadline_s, outcome.evals_used
                        )
                    } else if !outcome.has_strict_feasible {
                        "no design met every hard constraint — showing closest valid candidates"
                            .into()
                    } else {
                        String::new()
                    };
                    *lock(&s2.output) = Some(Arc::new(ParametricOutput {
                        outcome,
                        meshes,
                        wall_ms,
                    }));
                    *lock(&s2.status) = (
                        if was_cancelled {
                            Status::Cancelled
                        } else {
                            Status::Done
                        },
                        msg,
                    );
                    *lock(&s2.phase) = ("done".into(), 1.0);
                }
                Ok(Err(e)) => {
                    *lock(&s2.status) = (Status::Failed, e);
                }
                Err(e) => {
                    *lock(&s2.status) = (Status::Failed, e.to_string());
                }
            }
            let _ = s2.done.send(true);
        });
    }

    if let Some(w) = q.wait_ms.filter(|&w| w > 0) {
        wait_for(&s, w).await;
    }
    Ok(Json(study_json(&s, q.full.unwrap_or(false))))
}

/// `GET /documents/{id}/parametric-studies/{sid}?wait_ms=&full=`.
pub async fn get(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
    Q(q): Q<WaitQ>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    if let Some(w) = q.wait_ms.filter(|&w| w > 0) {
        wait_for(&s, w).await;
    }
    Ok(Json(study_json(&s, q.full.unwrap_or(false))))
}

/// `GET /documents/{id}/parametric-studies`: document's parametric studies, newest first.
pub async fn list(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let all = lock(&PARAM_STUDIES).clone();
    let list: Vec<Value> = all
        .iter()
        .rev()
        .filter(|s| s.doc == id)
        .map(|s| study_json(s, false))
        .collect();
    Ok(Json(json!({ "studies": list })))
}

/// `POST /documents/{id}/parametric-studies/{sid}/cancel`.
pub async fn cancel(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    s.cancel.store(true, Ordering::Relaxed);
    Ok(Json(study_json(&s, false)))
}

/// `GET /documents/{id}/parametric-studies/{sid}/candidates/{cid}/mesh`:
/// Compact base64 f32/u32 mesh of a candidate for instant 3D slider preview.
pub async fn mesh(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = lock(&s.output)
        .clone()
        .ok_or_else(|| ApiError::conflict("study has not finished yet"))?;
    let m = out
        .meshes
        .get(&cid)
        .ok_or_else(|| ApiError::not_found(format!("preview mesh for candidate `{cid}`")))?;
    Ok(Json(serde_json::to_value(m).map_err(ApiError::internal)?))
}

#[derive(Debug, Deserialize, Default)]
pub struct ApplyReq {
    /// `"variables"` (default: apply directly to the live editable feature tree)
    /// or `"configuration"` (save as a new named Configuration in the Design Table).
    #[serde(default)]
    pub mode: Option<String>,
    /// Configuration name when `mode == "configuration"`.
    #[serde(default)]
    pub name: Option<String>,
    /// Return the `Op` without committing it so the Assistant can stage it in one undo step.
    #[serde(default)]
    pub stage: bool,
}

/// `POST /documents/{id}/parametric-studies/{sid}/candidates/{cid}/apply`:
/// Applies winning parametric values directly to the live editable feature tree
/// (`Op::Batch` = one atomic undo step), or saves them as a named Configuration.
pub async fn apply(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
    Body(req): Body<ApplyReq>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    if !access.can_edit() {
        return Err(ApiError::forbidden(
            "you can view this document but not edit it",
        ));
    }
    let s = find(&id, &sid)?;
    let out = lock(&s.output)
        .clone()
        .ok_or_else(|| ApiError::conflict("study has not finished yet"))?;
    let pt = out
        .outcome
        .all
        .iter()
        .find(|p| p.id == cid)
        .ok_or_else(|| ApiError::not_found(format!("candidate `{cid}`")))?;
    if !pt.metrics.rebuild_ok {
        return Err(ApiError::bad(format!(
            "candidate `{cid}` failed to rebuild and cannot be applied"
        )));
    }

    let mode = req
        .mode
        .as_deref()
        .unwrap_or("variables")
        .to_ascii_lowercase();

    let (op, label, config_name) = if mode == "configuration" {
        let non_tab_var = s
            .targets
            .iter()
            .find(|t| !matches!(t, VarTarget::Variable { .. }));
        if non_tab_var.is_some() {
            return Err(ApiError::bad(
                "saving as a Configuration requires Component variables (#name); use mode=\"variables\" to apply feature parameters directly",
            ));
        }
        let badge = pt
            .badges
            .iter()
            .find(|b| {
                matches!(
                    b.as_str(),
                    "balanced" | "lightest" | "cheapest" | "stiffest" | "strongest"
                )
            })
            .map(String::as_str)
            .unwrap_or(&cid);
        let cname = req
            .name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| format!("Pareto {badge} ({cid})"));
        let ops: Vec<Op> = s
            .targets
            .iter()
            .zip(&s.vars)
            .zip(&pt.values)
            .filter_map(|((tgt, var), &val)| match tgt {
                VarTarget::Variable { name, .. } => Some(Op::SetConfigValue {
                    tab: s.tab.clone(),
                    configuration: cname.clone(),
                    name: name.clone(),
                    expr: Some(tgt.format_expr(val, var.kind)),
                }),
                _ => None,
            })
            .collect();
        let lbl = format!(
            "Parametric Pareto: saved configuration `{cname}` ({:.1} g, ${:.2})",
            pt.metrics.mass_g, pt.metrics.unit_cost_usd
        );
        (Op::Batch { ops }, lbl, Some(cname))
    } else {
        let ops: Vec<Op> = s
            .targets
            .iter()
            .zip(&s.vars)
            .zip(&pt.values)
            .map(|((tgt, var), &val)| tgt.to_op(&s.tab, val, var.kind))
            .collect();
        let lbl = format!(
            "Parametric Pareto: applied {cid} ({:.1} g, ${:.2}{})",
            pt.metrics.mass_g,
            pt.metrics.unit_cost_usd,
            pt.metrics
                .safety_factor
                .map(|sf| format!(", SF {sf:.2}"))
                .unwrap_or_default()
        );
        (Op::Batch { ops }, lbl, None)
    };

    let param_map = param_values_json(&s, pt);
    if req.stage {
        return Ok(Json(json!({
            "ok": true,
            "staged": true,
            "mode": mode,
            "tab_id": s.tab,
            "configuration": config_name,
            "op": op,
            "candidate": candidate_json(&s, pt, &out.outcome.baseline),
            "parameters": param_map,
        })));
    }

    let br = branch(&st, &id, &s.branch_id).await?;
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
                op,
                summary: crate::vcs::summary::clean_label(Some(&label)),
                bypass_protection: false,
                expect_seq: None,
                base: None,
                op_id: None,
            },
        )
        .await?;

    Ok(Json(json!({
        "ok": true,
        "mode": mode,
        "tab_id": s.tab,
        "configuration": config_name,
        "seq": applied.seq,
        "summary": applied.summary,
        "candidate": candidate_json(&s, pt, &out.outcome.baseline),
        "parameters": param_map,
        "undo": "one undo step restores all previous parameters",
    })))
}

// ---------------------------------------------------------------- JSON projection

fn param_values_json(s: &ParametricStudy, pt: &EvaluatedPoint) -> Value {
    let mut m = Map::new();
    for ((var, tgt), &val) in s.vars.iter().zip(&s.targets).zip(&pt.values) {
        let delta = val - var.baseline;
        let delta_pct = if var.baseline.abs() > 1e-9 {
            r2((delta / var.baseline) * 100.0)
        } else {
            0.0
        };
        m.insert(
            var.id.clone(),
            json!({
                "label": var.label,
                "value": val,
                "expr": tgt.format_expr(val, var.kind),
                "baseline": var.baseline,
                "delta": (delta * 10_000.0).round() / 10_000.0,
                "delta_pct": delta_pct,
                "unit": var.unit,
            }),
        );
    }
    Value::Object(m)
}

fn candidate_json(s: &ParametricStudy, pt: &EvaluatedPoint, base: &EvaluatedPoint) -> Value {
    let mass_delta_pct = if base.metrics.mass_g > 1e-6 {
        r2(((pt.metrics.mass_g - base.metrics.mass_g) / base.metrics.mass_g) * 100.0)
    } else {
        0.0
    };
    let cost_delta_pct = if base.metrics.unit_cost_usd > 1e-6 {
        r2(
            ((pt.metrics.unit_cost_usd - base.metrics.unit_cost_usd) / base.metrics.unit_cost_usd)
                * 100.0,
        )
    } else {
        0.0
    };
    let defl_delta_pct = match (pt.metrics.max_deflection_mm, base.metrics.max_deflection_mm) {
        (Some(d), Some(bd)) if bd > 1e-9 => Some(r2(((d - bd) / bd) * 100.0)),
        _ => None,
    };

    json!({
        "id": pt.id,
        "index": pt.index,
        "origin": pt.origin,
        "values": pt.values,
        "parameters": param_values_json(s, pt),
        "rebuild_ok": pt.metrics.rebuild_ok,
        "error": pt.metrics.error,
        "feasible": pt.feasible,
        "violation": r2(pt.violation),
        "violation_reasons": pt.violation_reasons,
        "pareto": pt.pareto,
        "pareto_rank": pt.pareto_rank,
        "slider_t": pt.slider_t,
        "badges": pt.badges,
        "mass_g": r2(pt.metrics.mass_g),
        "mass_delta_pct": mass_delta_pct,
        "volume_mm3": r2(pt.metrics.volume_mm3),
        "area_mm2": r2(pt.metrics.area_mm2),
        "unit_cost_usd": r2(pt.metrics.unit_cost_usd),
        "cost_delta_pct": cost_delta_pct,
        "cost_split": pt.metrics.cost_split,
        "setups": pt.metrics.setups,
        "safety_factor": pt.metrics.safety_factor.map(r2),
        "max_von_mises_mpa": pt.metrics.max_von_mises_mpa.map(r2),
        "max_deflection_mm": pt.metrics.max_deflection_mm.map(|v| (v * 10_000.0).round() / 10_000.0),
        "deflection_delta_pct": defl_delta_pct,
        "dfm_errors": pt.metrics.dfm_errors,
        "dfm_warnings": pt.metrics.dfm_warnings,
        "dfm_clean": pt.metrics.rebuild_ok && pt.metrics.dfm_errors == 0,
        "dfm_issues": pt.metrics.dfm_issues,
        "eval_ms": pt.metrics.eval_ms,
    })
}

fn study_json(s: &ParametricStudy, _full: bool) -> Value {
    let (status, msg) = lock(&s.status).clone();
    let (phase, prog) = lock(&s.phase).clone();
    let elapsed_ms =
        lock(&s.finished_ms).or_else(|| lock(&s.started).map(|t| t.elapsed().as_millis() as u64));
    let can_save_config = s
        .targets
        .iter()
        .all(|t| matches!(t, VarTarget::Variable { .. }));
    let mut out = json!({
        "study_id": s.id,
        "kind": "parametric",
        "document_id": s.doc,
        "branch": s.branch,
        "tab": s.tab,
        "body_id": s.body_id,
        "body_name": s.body_name,
        "status": status.as_str(),
        "message": (!msg.is_empty()).then_some(msg),
        "phase": phase,
        "progress": prog,
        "evals_used": s.evals.load(Ordering::Relaxed),
        "planned_evals": s.opts.max_evals,
        "feasible_count": s.feasible.load(Ordering::Relaxed),
        "pareto_count": s.pareto_live.load(Ordering::Relaxed),
        "elapsed_ms": elapsed_ms,
        "material": s.material_label,
        "material_key": s.material_key,
        "density_g_cm3": s.density_g_cm3,
        "process": s.process,
        "quantity": s.quantity,
        "has_fea": s.fea.is_some(),
        "run_dfm": s.run_dfm,
        "can_save_config": can_save_config,
        "variables": s.vars,
        "objectives": s.objectives,
        "constraints": s.constraints,
    });
    if let Some(o) = lock(&s.output).clone() {
        let base = &o.outcome.baseline;
        let pareto: Vec<Value> = o
            .outcome
            .pareto_ids
            .iter()
            .filter_map(|pid| o.outcome.all.iter().find(|p| &p.id == pid))
            .map(|p| candidate_json(s, p, base))
            .collect();
        let all_pts: Vec<Value> = o
            .outcome
            .all
            .iter()
            .map(|p| candidate_json(s, p, base))
            .collect();
        out["wall_ms"] = json!(o.wall_ms);
        out["baseline"] = candidate_json(s, base, base);
        out["pareto"] = json!(pareto);
        out["pareto_count"] = json!(pareto.len());
        out["feasible_count"] = json!(o.outcome.feasible_count);
        out["rebuild_failed_count"] = json!(o.outcome.rebuild_failed_count);
        out["has_strict_feasible"] = json!(o.outcome.has_strict_feasible);
        out["presets"] = json!(o.outcome.presets);
        out["sensitivity"] = json!(o.outcome.sensitivity);
        // Every explored design, so the Pareto chart can plot them all. Both views
        // send the same points: the `full` view adds no per-point fields (yet).
        out["all_points"] = json!(all_pts);
        let _ = s.created;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_numeric_exprs_and_rejects_formulas() {
        assert_eq!(parse_numeric_expr("4.5 mm"), Some((4.5, Some("mm".into()))));
        assert_eq!(parse_numeric_expr("-12"), Some((-12.0, None)));
        assert_eq!(
            parse_numeric_expr("30 deg"),
            Some((30.0, Some("deg".into())))
        );
        assert_eq!(parse_numeric_expr("2 * wall"), None);
        assert_eq!(parse_numeric_expr("width + 4 mm"), None);
        assert_eq!(parse_numeric_expr(""), None);
    }

    #[test]
    fn cost_model_scales_with_volume_and_quantity() {
        let (c1, s1, _) = estimate_unit_cost(
            "cnc_milling",
            "aluminium",
            2.7,
            40_000.0,
            12_000.0,
            [60.0, 40.0, 25.0],
            &[],
            1,
        );
        let (c100, s100, _) = estimate_unit_cost(
            "cnc_milling",
            "aluminium",
            2.7,
            40_000.0,
            12_000.0,
            [60.0, 40.0, 25.0],
            &[],
            100,
        );
        assert!(
            c1 > c100,
            "qty 100 (${c100}) should amortise setup below qty 1 (${c1})"
        );
        assert!(s1.setup > s100.setup);
    }

    fn dummy_study(id: &str, owner: &str, status: Status) -> Arc<ParametricStudy> {
        let (done, _) = tokio::sync::watch::channel(false);
        Arc::new(ParametricStudy {
            id: id.into(),
            doc: "doc-1".into(),
            branch: "main".into(),
            branch_id: "br-1".into(),
            tab: "tab-1".into(),
            configuration: None,
            owner: owner.into(),
            org: "org-1".into(),
            body_id: "b1".into(),
            body_name: "Part 1".into(),
            base_doc: Document::new("doc-1", "test"),
            sources: Sources::new(),
            vars: vec![],
            targets: vec![],
            objectives: vec![],
            constraints: Constraints::default(),
            opts: ParametricOptions::default(),
            material_key: "aluminum_6061".into(),
            material_label: "Aluminum 6061-T6".into(),
            density_g_cm3: 2.7,
            process: "cnc_milling".into(),
            quantity: 1,
            run_dfm: false,
            dfm_tier: "standard".into(),
            fea: None,
            deadline_s: 30,
            created: Instant::now(),
            started: Mutex::new(None),
            finished_ms: Mutex::new(None),
            status: Mutex::new((status, String::new())),
            phase: Mutex::new(("planned".into(), 0.0)),
            evals: AtomicUsize::new(0),
            feasible: AtomicUsize::new(0),
            pareto_live: AtomicUsize::new(0),
            cancel: AtomicBool::new(false),
            output: Mutex::new(None),
            done,
        })
    }

    #[test]
    fn try_queue_study_does_not_deadlock_and_enforces_limits() {
        let s1 = dummy_study("s1", "u1", Status::Planned);
        let s2 = dummy_study("s2", "u1", Status::Planned);
        let s3 = dummy_study("s3", "u1", Status::Planned);
        let all = vec![s1.clone(), s2.clone(), s3.clone()];

        // First call transitions Planned -> Queued without deadlocking on self in `all`.
        assert!(try_queue_study(&all, &s1).unwrap());
        assert_eq!(lock(&s1.status).0, Status::Queued);

        // Second call on same study is an idempotent join (returns false).
        assert!(!try_queue_study(&all, &s1).unwrap());

        // Second study for same user fits within MAX_ACTIVE_PER_USER (2).
        assert!(try_queue_study(&all, &s2).unwrap());
        assert_eq!(lock(&s2.status).0, Status::Queued);

        // Third concurrent study for same user is rejected with 429 and stays Planned.
        let err = try_queue_study(&all, &s3).unwrap_err();
        assert!(matches!(err, ApiError::TooManyRequests { .. }));
        assert_eq!(lock(&s3.status).0, Status::Planned);
    }
}
