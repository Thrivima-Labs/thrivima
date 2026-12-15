//! Generative design studies (gc-gen) on a Component's body.
//!
//! A study is created from face and body references (design space = the
//! source body; keep-outs, avoid bodies, fixtures, loads), planned at once
//! (voxel count and solve budget are checked and refused with the numbers),
//! then run in the background on one shared slot. Clients poll with a
//! bounded `wait_ms` (every call returns within 55 s with progress), fetch
//! candidate meshes as base64 `f32`/`u32` arrays, morph frames and STL, and
//! apply a candidate as a new tab holding a `mesh` feature: one batch op,
//! one undo step, the source never touched.
//!
//! Studies live in memory (they are recomputable from their request); the
//! registry keeps the 24 most recent.

use super::vc::branch;
use super::{audit, load_doc, require, Body, Q};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::session::Edit;
use crate::store::blobs;
use crate::AppState;
use axum::body::Body as RawBody;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine;
use gc_core::{Feature, Op, ParamValue, PartStudio, Tab, TabKind};
use gc_gen::study::{self, Plan, StudyOutput, StudySpec};
use gc_gen::voxel::{GeometryInput, KeepFaces, LoadFaces, Tris};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

/// Longest a single request waits for a running study.
pub(super) const MAX_WAIT_MS: u64 = 55_000;
const KEEP_STUDIES: usize = 24;
const MAX_ORG_STUDIES: usize = 8;
pub(super) const MAX_ACTIVE_PER_USER: usize = 2;
pub(super) const MAX_ACTIVE_PER_ORG: usize = 4;
pub(super) const MAX_ACTIVE_GLOBAL: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Status {
    Planned,
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl Status {
    pub(super) fn as_str(&self) -> &'static str {
        match self {
            Status::Planned => "planned",
            Status::Queued => "queued",
            Status::Running => "running",
            Status::Done => "done",
            Status::Failed => "failed",
            Status::Cancelled => "cancelled",
        }
    }
}

struct Study {
    id: String,
    doc: String,
    org: String,
    branch_id: String,
    branch: String,
    tab: String,
    owner: String,
    created: Instant,
    plan: Arc<Plan>,
    inputs: Value,
    status: Mutex<(Status, String)>,
    phase: Mutex<(String, f64)>,
    started: Mutex<Option<Instant>>,
    finished_ms: Mutex<Option<u64>>,
    solves: AtomicUsize,
    cancel: AtomicBool,
    output: Mutex<Option<Arc<StudyOutput>>>,
    done: tokio::sync::watch::Sender<bool>,
}

static STUDIES: LazyLock<Mutex<Vec<Arc<Study>>>> = LazyLock::new(|| Mutex::new(Vec::new()));
/// One study computes at a time: each solve already uses the cores.
pub(super) static SLOT: LazyLock<tokio::sync::Semaphore> =
    LazyLock::new(|| tokio::sync::Semaphore::new(1));

pub(super) fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn find(doc: &str, sid: &str) -> ApiResult<Arc<Study>> {
    lock(&STUDIES)
        .iter()
        .find(|s| s.id == sid && s.doc == doc)
        .cloned()
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "study `{sid}` (studies are kept in memory; a server restart clears them)"
            ))
        })
}

#[derive(Debug, Deserialize)]
pub struct KeepReq {
    pub faces: Vec<String>,
    /// Material within this distance of the faces must survive, mm.
    #[serde(default = "default_wall")]
    pub wall_mm: f64,
}

fn default_wall() -> f64 {
    3.0
}

#[derive(Debug, Deserialize)]
pub struct LoadReq {
    pub faces: Vec<String>,
    /// Force vector, N. Or give `magnitude_n` and `direction`.
    #[serde(default)]
    pub force_n: Option<[f64; 3]>,
    #[serde(default)]
    pub magnitude_n: Option<f64>,
    /// "-z", "+x", ... or a vector.
    #[serde(default)]
    pub direction: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct SymReq {
    /// "x", "y" or "z": the plane's normal.
    pub axis: String,
    pub position_mm: f64,
}

#[derive(Debug, Deserialize)]
pub struct CreateReq {
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Source body (`body:<id>`, id or name); the first solid when absent.
    /// It is the design space and the part being lightened.
    #[serde(default)]
    pub body: Option<String>,
    pub fixtures: Vec<String>,
    pub loads: Vec<LoadReq>,
    #[serde(default)]
    pub keep: Vec<KeepReq>,
    #[serde(default)]
    pub keep_bodies: Vec<String>,
    #[serde(default)]
    pub avoid_bodies: Vec<String>,
    #[serde(default)]
    pub symmetry: Vec<SymReq>,
    #[serde(flatten)]
    pub spec: StudySpec,
}

pub(super) fn direction(v: &Value) -> Result<[f64; 3], String> {
    if let Some(s) = v.as_str() {
        let s = s.trim().to_ascii_lowercase();
        let (sign, axis) = match s.as_bytes() {
            [b'-', a] => (-1.0, *a),
            [b'+', a] | [a] => (1.0, *a),
            _ => {
                return Err(format!(
                    "direction `{s}`: use +x, -x, +y, -y, +z, -z or [x, y, z]"
                ))
            }
        };
        let mut d = [0.0; 3];
        match axis {
            b'x' => d[0] = sign,
            b'y' => d[1] = sign,
            b'z' => d[2] = sign,
            _ => {
                return Err(format!(
                    "direction `{s}`: use +x, -x, +y, -y, +z, -z or [x, y, z]"
                ))
            }
        }
        return Ok(d);
    }
    let a: Vec<f64> = serde_json::from_value(v.clone())
        .map_err(|_| "direction must be a string like \"-z\" or [x, y, z]".to_string())?;
    if a.len() != 3 {
        return Err("direction needs 3 components".into());
    }
    let l = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
    if l == 0.0 {
        return Err("direction is the zero vector".into());
    }
    Ok([a[0] / l, a[1] / l, a[2] / l])
}

/// Everything the closure needs to pull meshes out of the rebuilt Component.
#[derive(Clone)]
struct Wanted {
    body: Option<String>,
    fixtures: Vec<String>,
    loads: Vec<(Vec<String>, [f64; 3])>,
    keep: Vec<(Vec<String>, f64)>,
    keep_bodies: Vec<String>,
    avoid_bodies: Vec<String>,
    symmetry: Vec<(usize, f64)>,
}

pub(super) fn body_matches(b: &gc_features::regen::Body, r: &str) -> bool {
    let r = r.strip_prefix("body:").unwrap_or(r);
    b.id == r || b.name == r
}

fn mesh_of(
    rg: &gc_features::regen::Regen,
    cache: &mut HashMap<usize, gc_occt::Mesh>,
    i: usize,
) -> Result<gc_occt::Mesh, String> {
    if let Some(m) = cache.get(&i) {
        return Ok(m.clone());
    }
    let m = rg.bodies[i]
        .shape
        .mesh(0.05, 0.3)
        .map_err(|e| e.to_string())?;
    cache.insert(i, m.clone());
    Ok(m)
}

/// Triangles of the named faces (welded per face), from the bodies' meshes.
fn faces_of(
    rg: &gc_features::regen::Regen,
    cache: &mut HashMap<usize, gc_occt::Mesh>,
    refs: &[String],
) -> Result<Tris, String> {
    let mut t = Tris {
        label: refs.join(", "),
        ..Default::default()
    };
    for r in refs {
        let name = r.strip_prefix("face:").unwrap_or(r);
        let (bi, fi) = rg
            .bodies
            .iter()
            .enumerate()
            .find_map(|(bi, b)| b.faces.iter().position(|f| f == name).map(|fi| (bi, fi)))
            .ok_or_else(|| {
                format!("no face `{r}` in this Component (find faces with find_faces / list_faces)")
            })?;
        let m = mesh_of(rg, cache, bi)?;
        let Some(&(_, start, count)) = m.face_ranges.iter().find(|(f, _, _)| *f as usize == fi)
        else {
            return Err(format!("face `{r}` has no triangles"));
        };
        let base = (t.positions.len() / 3) as u32;
        let mut remap: HashMap<u32, u32> = HashMap::new();
        for &v in &m.indices[start as usize..(start + count) as usize] {
            let next = base + remap.len() as u32;
            let id = *remap.entry(v).or_insert_with(|| {
                let p = v as usize * 3;
                t.positions.extend_from_slice(&m.positions[p..p + 3]);
                next
            });
            t.indices.push(id);
        }
    }
    Ok(t)
}

/// Meshes from a rebuilt Component: the source body is the design space;
/// face references select triangles by the mesh's per-face ranges.
fn extract(rg: &gc_features::regen::Regen, w: &Wanted) -> Result<Value, String> {
    use gc_features::regen::BodyKind;
    let src = match &w.body {
        Some(r) => rg
            .bodies
            .iter()
            .position(|b| body_matches(b, r))
            .ok_or_else(|| format!("no body `{r}` in this Component"))?,
        None => rg
            .bodies
            .iter()
            .position(|b| b.kind == BodyKind::Solid)
            .ok_or("this Component has no solid body to optimise")?,
    };
    let mut cache: HashMap<usize, gc_occt::Mesh> = HashMap::new();
    let whole = |label: &str, m: &gc_occt::Mesh| Tris {
        label: label.into(),
        positions: m.positions.clone(),
        indices: m.indices.clone(),
    };
    let design_mesh = mesh_of(rg, &mut cache, src)?;
    let design = whole(&format!("body:{}", rg.bodies[src].id), &design_mesh);
    let mut input = GeometryInput {
        design,
        ..Default::default()
    };
    for f in &w.fixtures {
        input
            .fixtures
            .push(faces_of(rg, &mut cache, std::slice::from_ref(f))?);
    }
    for (faces, force) in &w.loads {
        input.loads.push(LoadFaces {
            tris: faces_of(rg, &mut cache, faces)?,
            force_n: *force,
        });
    }
    for (faces, wall) in &w.keep {
        input.keep_faces.push(KeepFaces {
            tris: faces_of(rg, &mut cache, faces)?,
            wall_mm: *wall,
        });
    }
    let mut body_tris = |refs: &[String]| -> Result<Vec<Tris>, String> {
        refs.iter()
            .map(|r| {
                let i = rg
                    .bodies
                    .iter()
                    .position(|b| body_matches(b, r))
                    .ok_or_else(|| format!("no body `{r}`"))?;
                let m = mesh_of(rg, &mut cache, i)?;
                Ok(whole(r, &m))
            })
            .collect()
    };
    input.keep_bodies = body_tris(&w.keep_bodies)?;
    input.avoid_bodies = body_tris(&w.avoid_bodies)?;
    input.symmetry = w.symmetry.clone();
    let volume = rg.bodies[src].shape.volume().map_err(|e| e.to_string())?;
    Ok(json!({
        "input": input,
        "source": { "body": format!("body:{}", rg.bodies[src].id), "name": rg.bodies[src].name, "volume_mm3": volume },
    }))
}

fn study_json(s: &Study, with_report: bool) -> Value {
    let (status, message) = lock(&s.status).clone();
    let (phase, frac) = lock(&s.phase).clone();
    let elapsed =
        lock(&s.finished_ms).or_else(|| lock(&s.started).map(|t| t.elapsed().as_millis() as u64));
    let p = &s.plan;
    let mut v = json!({
        "study_id": s.id,
        "status": status.as_str(),
        "message": message,
        "phase": phase,
        "progress": (frac * 1000.0).round() / 1000.0,
        "solves_used": s.solves.load(Ordering::Relaxed),
        "planned_solves": p.planned_evals,
        "max_solves": p.spec.max_evals,
        "elapsed_ms": elapsed,
        "tab": s.tab,
        "branch": s.branch,
        "inputs": s.inputs,
        "algorithms": p.spec.algorithms,
        "material": p.material.name,
        "density_g_cm3": p.material.density_g_cm3,
        "target_safety_factor": p.spec.target_safety_factor,
        "source_mass_g": (p.source_mass_g() * 100.0).round() / 100.0,
        "target_mass_g": p.target_mass_g().map(|m| (m * 100.0).round() / 100.0),
        "voxels": p.voxels,
        "rules": p.spec.rules,
    });
    if let Some(out) = lock(&s.output).as_ref() {
        let r = &out.report;
        v["eval_calls"] = json!(r.eval_calls);
        v["solver"] = json!(r.solver);
        v["wall_ms"] = json!(r.wall_ms);
        v["lattice_recommendation"] = json!(r.lattice_recommendation);
        v["stopped_early"] = json!(r.stopped_early);
        v["candidates"] = if with_report {
            json!(r.candidates)
        } else {
            json!(r.candidates.iter().map(candidate_brief).collect::<Vec<_>>())
        };
        if with_report {
            v["traces"] = json!(r.traces);
        }
    }
    v
}

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// The numbers a list shows for one candidate.
fn candidate_brief(c: &study::Candidate) -> Value {
    json!({
        "id": c.id,
        "rank": c.rank,
        "algorithm": c.algorithm,
        "algorithm_key": c.algorithm_key,
        "mass_g": r2(c.mass_g),
        "volume_mm3": (c.volume_mm3 * 10.0).round() / 10.0,
        "target_mass_g": c.target_mass_g.map(r2),
        "mass_error_pct": c.mass_error_pct.map(r2),
        "safety_factor": r2(c.safety_factor),
        "target_safety_factor": c.target_safety_factor,
        "safe": c.safety_factor >= c.target_safety_factor,
        "governing": c.safety.governing,
        "max_displacement_mm": (c.max_displacement_mm * 1000.0).round() / 1000.0,
        "tier": c.tier,
        "rejected": c.rejected,
        "flags": c.flags,
        "printable": c.flags.iter().all(|f| f.starts_with("safety factor")),
        "orientation": gc_gen::print::orientation_name(c.print.build_dir),
        "thinnest_member_mm": r2(c.print.thinnest_mm),
        "overhang_mm2": c.print.overhang_area_mm2.round(),
        "overhang_pct": r2(100.0 * c.print.overhang_frac),
        "extents_mm": c.print.extents_mm.map(|e| (e * 10.0).round() / 10.0),
        "fits_build_volume": c.print.fits_build_volume,
        "triangles": c.mesh.triangles,
        "watertight": c.mesh.watertight,
        "shells": c.mesh.shells,
        "keep_removed_elements": c.keep_removed_elements,
        "iterations": c.trace.iterations,
        "converged": c.trace.converged,
        "solves": c.trace.eval_calls + c.finish_evals,
        "wall_ms": c.trace.wall_ms,
        "summary": c.summary,
    })
}

/// `POST /documents/{id}/branches/{b}/gen/studies`: resolve references,
/// voxelise and check the caps. Does not run anything yet.
pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<CreateReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to create generative studies",
    )?;
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    match doc.tabs.get(&req.tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(_)) => {}
        Some(_) => {
            return Err(ApiError::bad(format!(
                "tab `{}` is not a Component",
                req.tab
            )))
        }
        None => return Err(ApiError::not_found(format!("tab `{}`", req.tab))),
    }
    if req.fixtures.is_empty() {
        return Err(ApiError::bad(
            "give at least one fixture face (where the part is bolted or clamped)",
        ));
    }
    if req.loads.is_empty() {
        return Err(ApiError::bad(
            "give at least one load: faces and a force in N",
        ));
    }
    let mut loads = Vec::new();
    for l in &req.loads {
        let f = match (l.force_n, l.magnitude_n, &l.direction) {
            (Some(f), _, _) => f,
            (None, Some(m), Some(d)) => direction(d)
                .map(|d| d.map(|c| c * m))
                .map_err(ApiError::bad)?,
            _ => {
                return Err(ApiError::bad(
                    "each load needs force_n [x, y, z] in N, or magnitude_n with direction",
                ))
            }
        };
        if f.iter().all(|c| *c == 0.0) || f.iter().any(|c| !c.is_finite()) {
            return Err(ApiError::bad("a load force must be finite and non-zero"));
        }
        loads.push((l.faces.clone(), f));
    }
    let mut symmetry = Vec::new();
    for s in &req.symmetry {
        let axis = match s.axis.to_ascii_lowercase().trim_start_matches(['+', '-']) {
            "x" => 0,
            "y" => 1,
            "z" => 2,
            other => {
                return Err(ApiError::bad(format!(
                    "symmetry axis `{other}`: use x, y or z (the plane's normal)"
                )))
            }
        };
        symmetry.push((axis, s.position_mm));
    }
    let wanted = Wanted {
        body: req.body.clone(),
        fixtures: req.fixtures.clone(),
        loads,
        keep: req
            .keep
            .iter()
            .map(|k| (k.faces.clone(), k.wall_mm.clamp(0.0, 50.0)))
            .collect(),
        keep_bodies: req.keep_bodies.clone(),
        avoid_bodies: req.avoid_bodies.clone(),
        symmetry,
    };
    let sources = super::derived::sources_for(&st, ctx.uid(), &doc).await?;
    let w = wanted.clone();
    let extracted = st
        .geometry
        .with_part_studio(
            &doc,
            &req.tab,
            req.configuration.as_deref(),
            sources,
            Box::new(move |rg| extract(rg, &w)),
        )
        .await
        .map_err(|e| match e {
            crate::geometry::GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
            crate::geometry::GeometryError::Failed(m) => ApiError::bad(m),
        })?;
    let input: GeometryInput =
        serde_json::from_value(extracted["input"].clone()).map_err(ApiError::internal)?;
    let mut spec = req.spec;
    if spec.source_volume_mm3.is_none() {
        spec.source_volume_mm3 = extracted["source"]["volume_mm3"].as_f64();
    }
    if spec.name.is_empty() {
        spec.name = format!(
            "Study on {}",
            extracted["source"]["name"].as_str().unwrap_or("body")
        );
    }
    spec.deadline_s = spec.deadline_s.clamp(30, 1800);
    let plan = tokio::task::spawn_blocking(move || study::plan(spec, input))
        .await
        .map_err(ApiError::internal)?
        .map_err(|e| ApiError::bad(e.to_string()))?;
    let inputs = json!({
        "source": extracted["source"],
        "fixtures": req.fixtures,
        "loads": req.loads.iter().zip(&wanted.loads).map(|(l, (_, f))| json!({"faces": l.faces, "force_n": f})).collect::<Vec<_>>(),
        "keep": req.keep.iter().map(|k| json!({"faces": k.faces, "wall_mm": k.wall_mm})).collect::<Vec<_>>(),
        "keep_bodies": req.keep_bodies,
        "avoid_bodies": req.avoid_bodies,
    });
    let (done, _) = tokio::sync::watch::channel(false);
    let s = Arc::new(Study {
        id: format!("gs{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
        doc: id.clone(),
        org: info.org_id.clone(),
        branch_id: br.id.clone(),
        branch: br.name.clone(),
        tab: req.tab.clone(),
        owner: ctx.uid().to_string(),
        created: Instant::now(),
        plan: Arc::new(plan),
        inputs,
        status: Mutex::new((Status::Planned, String::new())),
        phase: Mutex::new(("planned".into(), 0.0)),
        started: Mutex::new(None),
        finished_ms: Mutex::new(None),
        solves: AtomicUsize::new(0),
        cancel: AtomicBool::new(false),
        output: Mutex::new(None),
        done,
    });
    {
        let mut all = lock(&STUDIES);
        let is_active =
            |x: &Arc<Study>| matches!(lock(&x.status).0, Status::Running | Status::Queued);
        // Enforce per-org storage cap first (evict oldest non-active study in the same org).
        while all.iter().filter(|x| x.org == s.org).count() >= MAX_ORG_STUDIES {
            if let Some(i) = all.iter().position(|x| x.org == s.org && !is_active(x)) {
                all.remove(i);
            } else {
                return Err(ApiError::TooManyRequests {
                    retry_after_secs: 15,
                });
            }
        }
        // Enforce global cap: prefer evicting same-org finished studies before other orgs.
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

#[derive(Debug, Deserialize, Default)]
pub struct WaitQ {
    #[serde(default)]
    pub wait_ms: Option<u64>,
    #[serde(default)]
    pub full: Option<bool>,
}

async fn wait_for(s: &Study, wait_ms: u64) {
    let mut rx = s.done.subscribe();
    let wait = std::time::Duration::from_millis(wait_ms.min(MAX_WAIT_MS));
    let _ = tokio::time::timeout(wait, async {
        while !*rx.borrow() {
            if rx.changed().await.is_err() {
                break;
            }
        }
    })
    .await;
}

/// `POST /documents/{id}/gen-studies/{sid}/run`: start (or join) the run.
pub async fn run(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
    Q(q): Q<WaitQ>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to run generative studies",
    )?;
    let s = find(&id, &sid)?;
    let start = {
        let all = lock(&STUDIES);
        let mut active_global = 0usize;
        let mut active_org = 0usize;
        let mut active_user = 0usize;
        for x in all.iter() {
            if matches!(lock(&x.status).0, Status::Running | Status::Queued) {
                active_global += 1;
                if x.org == s.org {
                    active_org += 1;
                }
                if x.owner == ctx.uid() {
                    active_user += 1;
                }
            }
        }
        let mut stt = lock(&s.status);
        if stt.0 == Status::Planned {
            if active_user >= MAX_ACTIVE_PER_USER
                || active_org >= MAX_ACTIVE_PER_ORG
                || active_global >= MAX_ACTIVE_GLOBAL
            {
                return Err(ApiError::TooManyRequests {
                    retry_after_secs: 15,
                });
            }
            stt.0 = Status::Queued;
            true
        } else {
            false
        }
    };
    if start {
        let s2 = s.clone();
        tokio::spawn(async move {
            let _permit = SLOT.acquire().await;
            {
                let mut stt = lock(&s2.status);
                if s2.cancel.load(Ordering::SeqCst) || stt.0 != Status::Queued {
                    if stt.0 != Status::Cancelled {
                        *stt = (Status::Cancelled, "cancelled before it started".into());
                    }
                    let _ = s2.done.send(true);
                    return;
                }
                *stt = (Status::Running, String::new());
            }
            *lock(&s2.started) = Some(Instant::now());
            let s3 = s2.clone();
            let res = tokio::task::spawn_blocking(move || {
                let eval = gc_gen::default_eval();
                let s4 = s3.clone();
                let progress = move |what: &str, f: f64| {
                    *lock(&s4.phase) = (what.to_string(), f);
                };
                let deadline =
                    Instant::now() + std::time::Duration::from_secs(s3.plan.spec.deadline_s);
                let ctl = gc_gen::trace::Control {
                    cancel: Some(&s3.cancel),
                    progress: Some(&progress),
                    deadline: Some(deadline),
                    solves: Some(&s3.solves),
                };
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    study::run(&s3.plan, eval.as_ref(), &ctl)
                }))
            })
            .await;
            let ms = lock(&s2.started).map(|t| t.elapsed().as_millis() as u64);
            *lock(&s2.finished_ms) = ms;
            let outcome = match res {
                Ok(Ok(Ok(out))) => {
                    let stopped = out.report.stopped_early.clone();
                    *lock(&s2.output) = Some(Arc::new(out));
                    *lock(&s2.phase) = ("done".into(), 1.0);
                    if s2.cancel.load(Ordering::Relaxed) {
                        (
                            Status::Cancelled,
                            "cancelled: candidates finished so far are listed".into(),
                        )
                    } else {
                        (Status::Done, stopped.map(|s| format!("stopped early ({s}); candidates finished so far are listed")).unwrap_or_default())
                    }
                }
                Ok(Ok(Err(e))) => (Status::Failed, e.to_string()),
                Ok(Err(_)) | Err(_) => (
                    Status::Failed,
                    "the study crashed; nothing was saved".into(),
                ),
            };
            *lock(&s2.status) = outcome;
            let _ = s2.done.send(true);
        });
    }
    if let Some(w) = q.wait_ms {
        wait_for(&s, w).await;
    }
    Ok(Json(study_json(&s, q.full.unwrap_or(false))))
}

/// `GET /documents/{id}/gen-studies/{sid}?wait_ms=&full=`.
pub async fn get(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
    Q(q): Q<WaitQ>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    if let Some(w) = q.wait_ms {
        if matches!(lock(&s.status).0, Status::Running | Status::Queued) {
            wait_for(&s, w).await;
        }
    }
    Ok(Json(study_json(&s, q.full.unwrap_or(false))))
}

/// `GET /documents/{id}/gen-studies`: this document's studies, newest first.
pub async fn list(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let all = lock(&STUDIES).clone();
    let mut v: Vec<&Arc<Study>> = all.iter().filter(|s| s.doc == id).collect();
    v.sort_by_key(|s| std::cmp::Reverse(s.created));
    let out: Vec<Value> = v
        .iter()
        .map(|s| {
            json!({
                "study_id": s.id, "name": s.plan.spec.name, "status": lock(&s.status).0.as_str(),
                "tab": s.tab, "created_by_me": s.owner == ctx.uid(),
                "candidates": lock(&s.output).as_ref().map(|o| o.report.candidates.len()).unwrap_or(0),
            })
        })
        .collect();
    Ok(Json(json!({ "studies": out })))
}

/// `POST /documents/{id}/gen-studies/{sid}/cancel`.
pub async fn cancel(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to cancel generative studies",
    )?;
    let s = find(&id, &sid)?;
    s.cancel.store(true, Ordering::SeqCst);
    let mut stt = lock(&s.status);
    if matches!(stt.0, Status::Planned | Status::Queued) {
        *stt = (Status::Cancelled, "cancelled before it started".into());
        let _ = s.done.send(true);
    }
    drop(stt);
    Ok(Json(study_json(&s, false)))
}

fn output(s: &Study) -> ApiResult<Arc<StudyOutput>> {
    lock(&s.output).clone().ok_or_else(|| {
        ApiError::conflict(format!(
            "study `{}` is {}: no candidates yet",
            s.id,
            lock(&s.status).0.as_str()
        ))
    })
}

fn index_of(out: &StudyOutput, cid: &str) -> ApiResult<usize> {
    out.report
        .candidates
        .iter()
        .position(|c| c.id == cid)
        .ok_or_else(|| {
            let ids: Vec<&str> = out
                .report
                .candidates
                .iter()
                .map(|c| c.id.as_str())
                .collect();
            ApiError::not_found(format!(
                "candidate `{cid}`; this study has {}",
                ids.join(", ")
            ))
        })
}

fn mesh_json(m: &gc_gen::mesh::Mesh) -> Value {
    let b64 = base64::engine::general_purpose::STANDARD;
    let pos: Vec<u8> = m.positions.iter().flat_map(|v| v.to_le_bytes()).collect();
    let idx: Vec<u8> = m.indices.iter().flat_map(|v| v.to_le_bytes()).collect();
    json!({
        "positions": b64.encode(&pos),
        "indices": b64.encode(&idx),
        "vertices": m.positions.len() / 3,
        "triangles": m.n_tris(),
        "bytes": { "positions": pos.len(), "indices": idx.len() },
        "encoding": "base64 little-endian f32 xyz / u32 triangle indices",
    })
}

#[derive(Debug, Deserialize, Default)]
pub struct MeshQ {
    /// Morph parameter 0 (source) .. 1 (candidate).
    #[serde(default)]
    pub t: Option<f64>,
}

/// `GET /documents/{id}/gen-studies/{sid}/candidates/{cid}/mesh?t=`.
pub async fn mesh(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
    Q(q): Q<MeshQ>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let i = index_of(&out, &cid)?;
    let v = tokio::task::spawn_blocking(move || match q.t {
        Some(t) if t < 1.0 => mesh_json(&study::morph_frame(
            &out.source_samples,
            &out.geometry[i],
            t,
        )),
        _ => mesh_json(&out.geometry[i].mesh),
    })
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(v))
}

#[derive(Debug, Deserialize, Default)]
pub struct MorphQ {
    #[serde(default)]
    pub frames: Option<usize>,
}

/// `GET /documents/{id}/gen-studies/{sid}/candidates/{cid}/morph?frames=`:
/// source-to-candidate frames (blend of the density fields, re-surfaced).
pub async fn morph(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
    Q(q): Q<MorphQ>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let i = index_of(&out, &cid)?;
    let n = q.frames.unwrap_or(8).clamp(2, 16);
    let v = tokio::task::spawn_blocking(move || {
        let frames: Vec<Value> = (0..n)
            .map(|k| {
                let t = k as f64 / (n - 1) as f64;
                let m = if k + 1 == n {
                    out.geometry[i].mesh.clone()
                } else {
                    study::morph_frame(&out.source_samples, &out.geometry[i], t)
                };
                let mut v = mesh_json(&m);
                v["t"] = json!(t);
                v["volume_mm3"] = json!(m.volume().round());
                v
            })
            .collect();
        json!({ "candidate": cid, "frames": frames })
    })
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(v))
}

/// `GET /documents/{id}/gen-studies/{sid}/candidates/{cid}/stl`: binary STL
/// (needs export permission; audited).
pub async fn stl(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
) -> ApiResult<Response> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let i = index_of(&out, &cid)?;
    let details = json!({ "format": "stl", "study": sid, "candidate": cid });
    if !access.can_export {
        audit(
            &st,
            Some(info.org_id.clone()),
            Some(ctx.uid().to_string()),
            "export.denied",
            "document",
            Some(id.clone()),
            &ctx.ip,
            details,
        )
        .await?;
        return Err(ApiError::forbidden(
            "you do not have export permission on this document",
        ));
    }
    let c = out.report.candidates[i].clone();
    let header = format!("Thrivima generative {} {} {:.2} g", sid, cid, c.mass_g);
    let out_for_stl = out.clone();
    let bytes = tokio::task::spawn_blocking(move || out_for_stl.geometry[i].mesh.to_stl(&header))
        .await
        .map_err(ApiError::internal)?;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.uid().to_string()),
        "export",
        "document",
        Some(id),
        &ctx.ip,
        details,
    )
    .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "model/stl".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{sid}-{cid}.stl\""),
            ),
            (
                header::HeaderName::from_static("x-gen-mass-g"),
                format!("{:.3}", c.mass_g),
            ),
            (
                header::HeaderName::from_static("x-gen-volume-mm3"),
                format!("{:.3}", c.volume_mm3),
            ),
            (
                header::HeaderName::from_static("x-gen-triangles"),
                c.mesh.triangles.to_string(),
            ),
        ],
        RawBody::from(bytes),
    )
        .into_response())
}

/// `GET /documents/{id}/gen-studies/{sid}/candidates/{cid}/explain`.
pub async fn explain(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let i = index_of(&out, &cid)?;
    let text = study::explain(&out.report, &cid).unwrap_or_default();
    Ok(Json(
        json!({ "candidate": candidate_brief(&out.report.candidates[i]), "explanation": text, "trace": out.report.candidates[i].trace }),
    ))
}

#[derive(Debug, Deserialize, Default)]
pub struct ApplyReq {
    /// Name of the new tab; "Generated <candidate>" by default.
    #[serde(default)]
    pub name: Option<String>,
    /// Store the mesh and return the op without applying it (the app's
    /// Assistant applies it inside its own transaction: one undo step for
    /// everything it did).
    #[serde(default)]
    pub stage: bool,
}

/// `POST /documents/{id}/gen-studies/{sid}/candidates/{cid}/apply`: a new
/// Component tab with the candidate as a mesh body. One batch op = one undo
/// step; the source tab is not touched.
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
    let out = output(&s)?;
    let i = index_of(&out, &cid)?;
    let c = out.report.candidates[i].clone();
    if c.rejected {
        return Err(ApiError::bad(format!(
            "candidate {cid} is rejected ({}); it cannot be applied",
            c.flags.join("; ")
        )));
    }
    let br = branch(&st, &id, &s.branch_id).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    let stl_header = format!("Thrivima generative {sid} {cid}");
    let out_for_stl = out.clone();
    let stl = tokio::task::spawn_blocking(move || out_for_stl.geometry[i].mesh.to_stl(&stl_header))
        .await
        .map_err(ApiError::internal)?;
    let fname = format!("generated-{sid}-{cid}.stl");
    let (d, uid, data, n) = (
        id.clone(),
        ctx.uid().to_string(),
        stl.clone(),
        fname.clone(),
    );
    let (blob, _) = st
        .db
        .call(move |conn| blobs::put(conn, &d, &n, &data, &uid))
        .await?;
    let last = doc.tabs.values().map(|t| t.order.clone()).max();
    let tab_id = format!("ps{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let fid = format!("f{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let tab_name = req
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| format!("Generated {} ({})", cid, short_algo(&c.algorithm)));
    let mut params = BTreeMap::new();
    params.insert("blob".to_string(), ParamValue::Text(blob.hash.clone()));
    params.insert(
        "name".to_string(),
        ParamValue::Text(format!("Generated {cid}")),
    );
    params.insert("file_name".to_string(), ParamValue::Text(fname.clone()));
    params.insert(
        "source".to_string(),
        ParamValue::Json(json!({
            "study": sid, "candidate": cid, "algorithm": c.algorithm, "from_tab": s.tab,
            "mass_g": r2(c.mass_g), "safety_factor": r2(c.safety_factor), "target_safety_factor": c.target_safety_factor,
            "material": out.report.material.name, "triangles": c.mesh.triangles, "watertight": c.mesh.watertight,
            "note": "faceted mesh body from a generative study; not a fitted B-rep",
        })),
    );
    let feature = Feature {
        id: fid.clone(),
        name: format!(
            "Generated mesh ({cid}, {:.1} g, SF {:.2})",
            c.mass_g, c.safety_factor
        ),
        order: gc_core::order::key_between(None, None),
        kind: "mesh".into(),
        params,
        suppressed: false,
    };
    let tab = Tab {
        id: tab_id.clone(),
        name: tab_name.clone(),
        order: gc_core::order::key_between(last.as_deref(), None),
        kind: TabKind::PartStudio(PartStudio {
            variables: BTreeMap::new(),
            configurations: BTreeMap::new(),
            features: BTreeMap::new(),
            collections: BTreeMap::new(),
        }),
    };
    let op = Op::Batch {
        ops: vec![
            Op::CreateTab { tab },
            Op::AddFeature {
                tab: tab_id.clone(),
                feature,
            },
        ],
    };
    if req.stage {
        return Ok(Json(json!({
            "ok": true, "staged": true, "op": op, "tab_id": tab_id, "tab_name": tab_name, "feature_id": fid,
            "blob": blob.hash, "stl_bytes": stl.len(), "candidate": candidate_brief(&c),
        })));
    }
    let label = format!(
        "Generative design: applied {cid} ({}), {:.1} g, safety factor {:.2}",
        c.algorithm, c.mass_g, c.safety_factor
    );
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
        "tab_id": tab_id,
        "tab_name": tab_name,
        "feature_id": fid,
        "seq": applied.seq,
        "summary": applied.summary,
        "blob": blob.hash,
        "stl_bytes": stl.len(),
        "candidate": candidate_brief(&c),
        "undo": "one undo step removes the tab and its body",
    })))
}

fn short_algo(a: &str) -> String {
    a.split([',', '(']).next().unwrap_or(a).trim().to_string()
}
