//! Shape studies (gc-gen `shape`): lighten a Component's solid by bending it
//! with a body-cage lattice, every candidate analysed by gc-fea on the
//! deformed B-rep. The output is a solid, not a mesh: applying a candidate
//! adds a new tab holding the source's features plus one `deform` feature
//! with the winning `lattice_moves` (one batch op, one undo step).
//!
//! Same lifecycle as topology studies (api/gen.rs): create plans and
//! refuses with the numbers (solve cap, a body the lattice cannot bend, a
//! pinned-handle conflict), run starts the background job on the shared
//! generative slot, every call returns within 55 s with progress.
//! Transport: base64 little-endian f32 / u32 arrays with byte counts.

use super::gen::{
    body_matches, direction, lock, Status, MAX_ACTIVE_GLOBAL, MAX_ACTIVE_PER_ORG,
    MAX_ACTIVE_PER_USER, MAX_WAIT_MS, SLOT,
};
use super::vc::branch;
use super::{audit, load_doc, require, Body, Q};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::session::Edit;
use crate::AppState;
use axum::body::Body as RawBody;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine;
use gc_core::{Feature, Op, PartStudio, Tab, TabKind};
use gc_features::shape_study::{self, Objective, Setup};
use gc_gen::cma::CmaOptions;
use gc_gen::print::PrintRules;
use gc_gen::shape::{self, Limits, Mirror, Point, ShapeOptions, ShapeOutcome, Variables};
use gc_occt::deform::Pins;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

const KEEP_STUDIES: usize = 12;
const MAX_ORG_STUDIES: usize = 6;
const AXES: [&str; 3] = ["x", "y", "z"];
/// Chord deflection of the exported STL, mm (angular 0.12 rad).
pub const STL_CHORD_MM: f64 = 0.12;
/// Above this many faces a body is a faceted mesh: the lattice refits face
/// by face, so it cannot bend one in reasonable time.
const MAX_FACES: usize = 1500;
/// Tetrahedra an automatic element size aims for per candidate solve.
const AUTO_TETS: usize = 30_000;

#[derive(Debug, Deserialize)]
pub struct CreateReq {
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Source body; else the body of the fixture faces.
    #[serde(default)]
    pub body: Option<String>,
    pub fixtures: Vec<String>,
    pub loads: Vec<super::gen::LoadReq>,
    /// Keep-out faces: pinned like fixtures (they must not move).
    #[serde(default)]
    pub keep: Vec<String>,
    /// Pin the loaded faces too (default true: whatever pushes there is not moving).
    #[serde(default = "yes")]
    pub pin_loads: bool,
    #[serde(default = "petg")]
    pub material: String,
    #[serde(default = "two")]
    pub target_safety_factor: f64,
    /// A mass target instead of "as light as possible": percent lighter than the source.
    #[serde(default)]
    pub mass_reduction_pct: Option<f64>,
    /// Handles per axis, 2–4 (default 3 × 3 × 3).
    #[serde(default)]
    pub lattice: Option<[usize; 3]>,
    /// Bound on each offset component, mm (default 12 % of the bounding-box diagonal).
    #[serde(default)]
    pub max_move_mm: Option<f64>,
    /// "auto" (default: the largest mirror plane, if the part has one),
    /// "none", "x" / "y" / "z" (the plane's normal, through the middle), or
    /// {"axis": "y", "position_mm": -20}.
    #[serde(default)]
    pub symmetry: Option<Value>,
    #[serde(default)]
    pub element_mm: Option<f64>,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub max_solves: Option<usize>,
    #[serde(default)]
    pub generations: Option<usize>,
    #[serde(default)]
    pub nm_evals: Option<usize>,
    #[serde(default)]
    pub greedy_iterations: Option<usize>,
    #[serde(default)]
    pub lambda_f: Option<f64>,
    #[serde(default)]
    pub deadline_s: Option<u64>,
    #[serde(default)]
    pub name: Option<String>,
    /// Bottom-layer handles keep their z (default true): the face the part
    /// is printed on stays a plane on the plate instead of lifting into overhang.
    #[serde(default = "yes")]
    pub keep_plate: bool,
}

fn yes() -> bool {
    true
}
fn petg() -> String {
    "PETG".into()
}
fn two() -> f64 {
    2.0
}

struct Planned {
    setup: Setup,
    vars: Variables,
    limits_partial: (f64, Option<f64>),
    pinned_refs: Vec<String>,
    body_face: String,
    body: Value,
    pins_json: Vec<Value>,
    mirror_json: Value,
    fea_setup: Map<String, Value>,
    source_mesh: (Vec<f32>, Vec<u32>),
    morph_pts: Vec<[f64; 3]>,
}

struct Cand {
    id: String,
    algorithm: String,
    point: Point,
    offsets: Vec<[f64; 3]>,
    stl: Vec<u8>,
    stl_triangles: usize,
    dihedral: gc_gen::dihedral::DihedralStats,
    dihedral_inner: gc_gen::dihedral::DihedralStats,
    check: gc_occt::deform::SolidCheck,
    display: (Vec<f32>, Vec<u32>),
    /// Per source-mesh vertex, the displacement at t = 1 (xyz f32).
    morph: Vec<f32>,
    rank: usize,
    feasible: bool,
    flags: Vec<String>,
}

struct Output {
    outcome: ShapeOutcome,
    cands: Vec<Cand>,
    /// Candidates the kernel could not rebuild for output, and why.
    skipped: Vec<String>,
}

/// (index, pick, built) of the ones that worked, and a line for each that did not.
type Kept<P, B> = (Vec<(usize, P, B)>, Vec<String>);

/// One candidate that cannot be rebuilt costs that candidate, not the study:
/// the minutes of search behind the others are kept. All failing is a failure.
fn keep_built<P, B>(picks: Vec<P>, built: Vec<Result<B, String>>) -> Result<Kept<P, B>, String> {
    let (mut kept, mut skipped) = (Vec::new(), Vec::new());
    for (i, (p, b)) in picks.into_iter().zip(built).enumerate() {
        match b {
            Ok(b) => kept.push((i, p, b)),
            Err(e) => skipped.push(format!("c{} left out: {e}", i + 1)),
        }
    }
    if kept.is_empty() {
        return Err(format!(
            "none of the candidates could be rebuilt: {}",
            skipped.join("; ")
        ));
    }
    Ok((kept, skipped))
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
    name: String,
    plan: Arc<Planned>,
    opts: ShapeOptions,
    limits: Limits,
    planned: usize,
    stages: Vec<(String, usize)>,
    deadline_s: u64,
    inputs: Value,
    status: Mutex<(Status, String)>,
    phase: Mutex<(String, f64)>,
    started: Mutex<Option<Instant>>,
    finished_ms: Mutex<Option<u64>>,
    solves: AtomicUsize,
    cancel: AtomicBool,
    output: Mutex<Option<Arc<Output>>>,
    done: tokio::sync::watch::Sender<bool>,
}

static STUDIES: LazyLock<Mutex<Vec<Arc<Study>>>> = LazyLock::new(|| Mutex::new(Vec::new()));

fn find(doc: &str, sid: &str) -> ApiResult<Arc<Study>> {
    lock(&STUDIES)
        .iter()
        .find(|s| s.id == sid && s.doc == doc)
        .cloned()
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "shape study `{sid}` (studies are kept in memory; a server restart clears them)"
            ))
        })
}

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}
fn r3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}
fn v1(v: [f64; 3]) -> [f64; 3] {
    v.map(|x| (x * 10.0).round() / 10.0)
}

fn axis_of(s: &str) -> Result<usize, String> {
    match s
        .trim()
        .trim_start_matches(['+', '-'])
        .to_ascii_lowercase()
        .as_str()
    {
        "x" => Ok(0),
        "y" => Ok(1),
        "z" => Ok(2),
        o => Err(format!(
            "symmetry axis `{o}`: use x, y or z (the plane's normal)"
        )),
    }
}

/// Everything resolved on the rebuilt Component: refs → face indices, the
/// gc-fea study (through the same parser as `POST …/fea`), the lattice,
/// pins, mirror, a deformability probe.
fn plan_on(
    rg: &gc_features::regen::Regen,
    req: &CreateReq,
    loads: &[(Vec<String>, [f64; 3])],
) -> Result<Planned, String> {
    let dims = req.lattice.unwrap_or([3, 3, 3]);
    if dims.iter().any(|d| !(2..=4).contains(d)) {
        return Err(format!("lattice {dims:?}: each axis takes 2 to 4 handles (a shape study stays at most 4 × 4 × 4)"));
    }
    let mut setup = Map::new();
    let mut st = json!({ "kind": "study", "material": req.material.to_ascii_lowercase() });
    if let Some(b) = &req.body {
        st["part"] = json!(b);
    }
    setup.insert("study".into(), st);
    setup.insert(
        "fx".into(),
        json!({ "kind": "fixture", "name": "Fixed faces", "faces": req.fixtures }),
    );
    for (i, (faces, f)) in loads.iter().enumerate() {
        let mag = (f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt();
        setup.insert(format!("ld{}", i + 1), json!({ "kind": "load", "type": "force", "name": format!("Load {}", i + 1), "faces": faces, "force_n": mag, "direction": f.map(|c| c / mag) }));
    }
    let (bi, study, _, _) = gc_features::regen::fea::study_from_setup(rg, &setup)?;
    let body = &rg.bodies[bi];
    if let Some(b) = &req.body {
        if !body_matches(body, b) {
            return Err(format!(
                "the fixture faces are on {}, not on `{b}`",
                body.name
            ));
        }
    }
    let shape = &body.shape;
    let face_count = shape.count(gc_occt::TopoKind::Face);
    if face_count > MAX_FACES {
        return Err(format!(
            "this body cannot be deformed: it has {face_count} faces (a faceted mesh body?), and the lattice refits every face; shape studies need a B-rep with at most {MAX_FACES} faces"
        ));
    }
    let index = |r: &String| -> Result<u32, String> {
        let (b, f) = rg
            .find_face(r)
            .ok_or_else(|| format!("no face `{r}` in this Component"))?;
        if b != bi {
            return Err(format!("`{r}` is on another part than {}", body.name));
        }
        Ok(f)
    };
    let mut pinned_refs: Vec<String> = req.fixtures.clone();
    if req.pin_loads {
        pinned_refs.extend(loads.iter().flat_map(|l| l.0.iter().cloned()));
    }
    pinned_refs.extend(req.keep.iter().cloned());
    pinned_refs.sort();
    pinned_refs.dedup();
    let pin_faces: Vec<u32> = pinned_refs.iter().map(index).collect::<Result<_, _>>()?;
    let cage = shape_study::cage_for(shape, dims)?;
    let diag = cage.size.iter().map(|s| s * s).sum::<f64>().sqrt();
    let max_move = match req.max_move_mm {
        Some(m) if m > 0.0 && m <= 0.5 * diag => m,
        Some(m) => {
            return Err(format!(
            "max_move_mm {m} must be above 0 and at most half the bounding-box diagonal ({:.1} mm)",
            0.5 * diag
        ))
        }
        None => 0.12 * diag,
    };
    let (mirror, mirror_json) = match &req.symmetry {
        None => auto_mirror(shape)?,
        Some(Value::String(s)) if s == "auto" => auto_mirror(shape)?,
        Some(Value::String(s)) if s == "none" => (None, json!({ "mode": "none" })),
        Some(Value::String(s)) => {
            let a = axis_of(s)?;
            let pos = cage.origin[a] + 0.5 * cage.size[a];
            (
                Some(Mirror {
                    axis: a,
                    position_mm: pos,
                }),
                json!({ "mode": "given", "axis": AXES[a], "position_mm": r3(pos) }),
            )
        }
        Some(v @ Value::Object(_)) => {
            let a = axis_of(v["axis"].as_str().ok_or("symmetry.axis: x, y or z")?)?;
            let pos = v["position_mm"]
                .as_f64()
                .ok_or("symmetry.position_mm: a number")?;
            (
                Some(Mirror {
                    axis: a,
                    position_mm: pos,
                }),
                json!({ "mode": "given", "axis": AXES[a], "position_mm": r3(pos) }),
            )
        }
        Some(v) => {
            return Err(format!(
                "symmetry {v}: \"auto\", \"none\", an axis or {{axis, position_mm}}"
            ))
        }
    };
    let pinned = shape_study::pinned_handles(shape, &cage, &pin_faces)?;
    let mut vars = Variables::new(cage.clone(), max_move, pinned.clone(), mirror)
        .map_err(|e| e.to_string())?;
    if req.keep_plate {
        // Printed +Z up: the face on the plate stays a plane on the plate.
        vars = vars.hold_plate(2).map_err(|e| e.to_string())?;
    }
    let cell = (0..3)
        .map(|k| cage.size[k] / (cage.dims[k] - 1) as f64)
        .fold(f64::INFINITY, f64::min);
    let pins = Pins {
        faces: pin_faces.clone(),
        blend_mm: gc_features::regen::deform::default_pin_blend(cell),
        margin_mm: gc_features::regen::deform::PIN_MARGIN_MM,
    };
    // Can the lattice bend this body at all? A small probe move.
    let probe: Vec<f64> = (0..vars.len())
        .map(|i| if i % 2 == 0 { 0.2 } else { -0.2 })
        .collect();
    match shape_study::warp(shape, &cage, &pins, 0.05, &vars.offsets(&probe)) {
        Ok((s, dev)) => {
            let c = s.solid_check(false).map_err(|e| e.to_string())?;
            if !c.ok() || dev > 0.05 {
                return Err(format!("this body cannot be deformed: a probe move of 20 % of the bound gives an invalid solid or a refit {dev:.3} mm off (BRepCheck {}, {} shell(s), {} free edge(s))", c.valid, c.shells, c.free_edges));
            }
        }
        Err(e) => {
            return Err(format!(
                "this body cannot be deformed (no lattice fit): {e}"
            ))
        }
    }
    let element = match req.element_mm {
        Some(e) if e > 0.0 => e,
        Some(e) => return Err(format!("element_mm {e} must be above 0")),
        None => shape_study::auto_element_size(shape, AUTO_TETS)?,
    };
    // gc-gen's presets come from gc-fea's library (the numbers …/fea uses).
    let mat = gc_gen::Material::preset(&req.material).ok_or_else(|| {
        format!(
            "material `{}`: use PLA, PETG, ABS, ASA, PA, resin, al6061 or steel1018",
            req.material
        )
    })?;
    let density = mat.density_g_cm3;
    let vol = shape.volume().map_err(|e| e.to_string())?;
    let source_mass = vol * density / 1000.0;
    let m = shape.mesh(0.05, 0.2).map_err(|e| e.to_string())?;
    // A flat face tessellates to a few large triangles, which a smooth
    // lattice field could not bend: split them to edges of about 2 mm.
    let (mp, mi) = subdivide(&m.positions, &m.indices, 2.0, 120_000);
    let morph_pts: Vec<[f64; 3]> = mp
        .chunks(3)
        .map(|p| [p[0] as f64, p[1] as f64, p[2] as f64])
        .collect();
    let pins_json: Vec<Value> = (0..cage.n())
        .filter(|&h| pinned[h])
        .map(|h| {
            let (lo, hi) = cage.cell(h);
            let by: Vec<&String> = pinned_refs
                .iter()
                .zip(&pin_faces)
                .filter(|(_, f)| {
                    shape
                        .sub_shape(gc_occt::TopoKind::Face, **f)
                        .ok()
                        .and_then(|s| s.bounding_box().ok().flatten())
                        .is_some_and(|bb| (0..3).all(|a| bb.min[a] <= hi[a] && bb.max[a] >= lo[a]))
                })
                .map(|(r, _)| r)
                .collect();
            json!({ "handle": cage.ijk(h), "at_mm": v1(cage.node(h)), "pinned_by": by })
        })
        .collect();
    let key = {
        let mut h = blake3::Hasher::new();
        h.update(&shape.to_brep_bin().map_err(|e| e.to_string())?);
        u64::from_le_bytes(h.finalize().as_bytes()[..8].try_into().expect("8 bytes"))
    };
    let fold = shape_study::fold_points(shape, &cage)?;
    Ok(Planned {
        setup: Setup {
            key,
            brep: shape.to_brep_bin().map_err(|e| e.to_string())?,
            cage,
            pins,
            refit_tolerance_mm: 0.05,
            study,
            element_size_mm: element,
            density_g_cm3: density,
            rules: PrintRules {
                auto_orient: false,
                ..Default::default()
            },
            workers: std::thread::available_parallelism()
                .map(|n| n.get().min(8))
                .unwrap_or(1),
            eval_timeout: Duration::from_secs(50),
            self_intersection_each: false,
            fold_points: fold,
        },
        vars,
        limits_partial: (
            source_mass,
            req.mass_reduction_pct
                .map(|p| source_mass * (1.0 - p / 100.0)),
        ),
        body_face: pinned_refs.first().cloned().unwrap_or_default(),
        pinned_refs,
        body: json!({ "body": format!("body:{}", body.id), "name": body.name, "volume_mm3": r3(vol), "mass_g": r2(source_mass), "faces": face_count }),
        pins_json,
        mirror_json,
        fea_setup: setup,
        source_mesh: (mp, mi),
        morph_pts,
    })
}

/// Each triangle split uniformly into n² (n from its longest edge over
/// `max_edge`), the edge length growing until the result has at most
/// `max_tris` triangles. Shared edges may split differently (T-junctions on
/// a straight edge: no gaps for display).
fn subdivide(pos: &[f32], idx: &[u32], max_edge: f64, max_tris: usize) -> (Vec<f32>, Vec<u32>) {
    let p = |i: u32| {
        [
            pos[3 * i as usize] as f64,
            pos[3 * i as usize + 1] as f64,
            pos[3 * i as usize + 2] as f64,
        ]
    };
    let d = |a: [f64; 3], b: [f64; 3]| {
        ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
    };
    let n_of = |t: &[u32], h: f64| -> usize {
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        ((d(a, b).max(d(b, c)).max(d(c, a)) / h).ceil() as usize).clamp(1, 64)
    };
    let mut h = max_edge;
    while idx.chunks(3).map(|t| n_of(t, h).pow(2)).sum::<usize>() > max_tris && h < 1e6 {
        h *= 1.25;
    }
    let (mut op, mut oi) = (Vec::new(), Vec::new());
    for t in idx.chunks(3) {
        let n = n_of(t, h);
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        let base = (op.len() / 3) as u32;
        let row = |j: usize| (j * (2 * n + 3 - j) / 2) as u32;
        for j in 0..=n {
            for i in 0..=(n - j) {
                let (wb, wc) = (i as f64 / n as f64, j as f64 / n as f64);
                let wa = 1.0 - wb - wc;
                op.extend((0..3).map(|k| (wa * a[k] + wb * b[k] + wc * c[k]) as f32));
            }
        }
        let at = |i: usize, j: usize| base + row(j) + i as u32;
        for j in 0..n {
            for i in 0..(n - j) {
                oi.extend([at(i, j), at(i + 1, j), at(i, j + 1)]);
                if i + j + 1 < n {
                    oi.extend([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
                }
            }
        }
    }
    (op, oi)
}

fn auto_mirror(shape: &gc_occt::Shape) -> Result<(Option<Mirror>, Value), String> {
    Ok(match shape_study::detect_mirror(shape)? {
        Some((a, pos, mis)) => (
            Some(Mirror {
                axis: a,
                position_mm: pos,
            }),
            json!({ "mode": "auto", "axis": AXES[a], "position_mm": r3(pos), "volume_mismatch": mis, "why": "the largest plane through the bounding-box centre that maps the solid onto itself (common volume within 1e-4 of the part's)" }),
        ),
        None => (
            None,
            json!({ "mode": "auto", "found": false, "why": "no axis plane through the centre maps the solid onto itself" }),
        ),
    })
}

fn b64_f32(v: &[f32]) -> (String, usize) {
    let bytes: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
    (
        base64::engine::general_purpose::STANDARD.encode(&bytes),
        bytes.len(),
    )
}
fn b64_u32(v: &[u32]) -> (String, usize) {
    let bytes: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
    (
        base64::engine::general_purpose::STANDARD.encode(&bytes),
        bytes.len(),
    )
}

/// The numbers a card and a list show for one candidate.
fn cand_json(s: &Study, c: &Cand, full: bool) -> Value {
    let e = &c.point.eval;
    let src = s.limits.source_mass_g;
    let vars = &s.plan.vars;
    let mut v = json!({
        "id": c.id,
        "rank": c.rank,
        "algorithm": c.algorithm,
        "kind": "solid",
        "mass_g": r2(e.mass_g),
        "source_mass_g": r2(src),
        "mass_reduction_pct": r2(100.0 * (1.0 - e.mass_g / src)),
        "volume_mm3": r3(e.volume_mm3),
        "fea_mesh_volume_mm3": r3(e.mesh_volume_mm3),
        "volume_difference_pct": r3(100.0 * (e.mesh_volume_mm3 / e.volume_mm3 - 1.0)),
        "safety_factor": r2(e.safety_factor),
        "safety_factor_at_mm": v1(e.sf_at_mm),
        "governing": e.governing,
        "target_safety_factor": s.limits.target_sf,
        "safe": e.safety_factor >= s.limits.target_sf,
        "max_move_mm": r2(Variables::max_move(&c.offsets)),
        "max_displacement_mm": r3(e.max_displacement_mm),
        "stl_triangles": c.stl_triangles,
        "stl_chord_mm": STL_CHORD_MM,
        "dihedral": { "median_deg": r2(c.dihedral.median_deg), "p90_deg": r2(c.dihedral.p90_deg), "over_20_pct": r2(100.0 * c.dihedral.over_20_frac), "edges": c.dihedral.edges },
        "dihedral_inside_faces": { "median_deg": r2(c.dihedral_inner.median_deg), "p90_deg": r2(c.dihedral_inner.p90_deg), "over_20_pct": r2(100.0 * c.dihedral_inner.over_20_frac) },
        "solid": {
            "valid": c.check.ok(),
            "brep_check": c.check.valid,
            "solids": c.check.solids,
            "shells": c.check.shells,
            "free_edges": c.check.free_edges,
            "self_intersections": c.check.self_intersections,
            "collapsed_faces": c.check.collapsed_faces,
        },
        "pinned_move_mm": e.pinned_move_mm,
        "refit_deviation_mm": r3(e.refit_deviation_mm),
        "thinnest_member_mm": r2(e.thinnest_p1_mm),
        "thinnest_member_note": "1st percentile by area of the inward ray thickness; the minimum over facets is set by sliver triangles at the B-rep's sharp edges",
        "thinnest_facet_mm": r3(e.thinnest_mm),
        "overhang_mm2": e.overhang_mm2.round(),
        "overhang_pct": r2(100.0 * e.overhang_frac),
        "extents_mm": v1(e.extents_mm),
        "fits_build_volume": e.fits_build_volume,
        "fairness": {
            "lambda_f": s.opts.lambda_f,
            "laplacian_sum": r3(vars.fairness(&c.offsets)),
            "objective_term": r3(c.point.terms.fairness),
            "max_second_difference": r3(vars.max_second_difference(&c.offsets)),
            "max_second_difference_bound": FAIR_BOUND,
        },
        "objective": c.point.terms,
        "feasible": c.feasible,
        "rejected": !c.point.eval.ok,
        "flags": c.flags,
        "tets": e.tets,
        "summary": format!(
            "{}: {:.1} g ({:.1} % lighter than {:.1} g), safety factor {:.2} at ({:.0}, {:.0}, {:.0}) mm against {:.1}, largest handle move {:.1} mm; solid ({} shell, {} self-intersections); STL {} triangles at {} mm",
            c.algorithm, e.mass_g, 100.0 * (1.0 - e.mass_g / src), src, e.safety_factor, e.sf_at_mm[0], e.sf_at_mm[1], e.sf_at_mm[2], s.limits.target_sf, Variables::max_move(&c.offsets), c.check.shells, c.check.self_intersections, c.stl_triangles, STL_CHORD_MM
        ),
    });
    if full {
        v["lattice_moves"] = json!(vars.lattice_moves(&c.offsets));
        v["x"] = json!(c.point.x);
    }
    v
}

/// The fairness bound the study states up front (gc-gen): no handle's
/// offset may differ from its neighbours' mean by more than half the bound.
use gc_gen::shape::FAIR_BOUND;

fn study_json(s: &Study, full: bool) -> Value {
    let (status, message) = lock(&s.status).clone();
    let (phase, frac) = lock(&s.phase).clone();
    let elapsed =
        lock(&s.finished_ms).or_else(|| lock(&s.started).map(|t| t.elapsed().as_millis() as u64));
    let p = &s.plan;
    let mut v = json!({
        "study_id": s.id,
        "kind": "shape",
        "name": s.name,
        "status": status.as_str(),
        "message": message,
        "phase": phase,
        "progress": (frac * 1000.0).round() / 1000.0,
        "solves_used": s.solves.load(Ordering::Relaxed),
        "planned_solves": s.planned,
        "planned_by_stage": s.stages,
        "max_solves": s.opts.max_solves,
        "elapsed_ms": elapsed,
        "tab": s.tab,
        "branch": s.branch,
        "inputs": s.inputs,
        "source": p.body,
        "source_mass_g": r2(s.limits.source_mass_g),
        "target_mass_g": s.limits.target_mass_g.map(r2),
        "target_safety_factor": s.limits.target_sf,
        "material": s.inputs["material"],
        "density_g_cm3": p.setup.density_g_cm3,
        "cage": { "dims": p.vars.cage.dims, "origin_mm": v1(p.vars.cage.origin), "size_mm": v1(p.vars.cage.size), "handles": p.vars.cage.n() },
        "max_move_mm": r2(p.vars.max_move_mm),
        "variables": p.vars.len(),
        "plate_held": s.inputs["keep_plate"],
        "symmetry": p.mirror_json,
        "pinned_handles": p.pins_json,
        "pinned_faces": p.pinned_refs,
        "pin_blend_mm": r2(p.setup.pins.blend_mm),
        "element_mm": p.setup.element_size_mm,
        "lambda_f": s.opts.lambda_f,
        "seed": s.opts.cma.seed,
        "deadline_s": s.deadline_s,
        "algorithms": ["greedy (stress-driven)", "cma-es", "nelder-mead"],
        "why_these_algorithms": "a few dozen smooth, bounded lattice offsets with no cheap gradient (the variable is geometry, so topology sensitivities do not exist): a deterministic stress-driven start, CMA-ES to learn how handles couple, Nelder–Mead to polish",
    });
    if let Some(out) = lock(&s.output).as_ref() {
        let o = &out.outcome;
        v["eval_calls"] = json!(o.solves);
        v["wall_ms"] = json!(o.wall_ms);
        v["stopped_early"] = json!(o.stopped_early);
        v["candidates"] = json!(out
            .cands
            .iter()
            .map(|c| cand_json(s, c, full))
            .collect::<Vec<_>>());
        v["source_safety_factor"] = json!(r2(o.source.eval.safety_factor));
        v["cma"] = json!({
            "lambda": o.cma_trace.lambda, "mu": o.cma_trace.mu, "mu_eff": r3(o.cma_trace.mu_eff),
            "sigma": o.cma_trace.sigma.iter().map(|x| (x * 1e5).round() / 1e5).collect::<Vec<_>>(),
            "sigma_monotone": o.cma_trace.sigma.windows(2).all(|w| w[1] <= w[0]),
            "sigma_capped_generations": o.cma_trace.sigma_capped,
            "best_non_increasing": o.cma_trace.best.windows(2).all(|w| w[1] <= w[0]),
        });
        v["bound_checks"] = json!(o.bound_checks);
        v["rejects"] = json!(o.rejects);
        if full {
            v["traces"] = json!(o.traces);
            v["cma_trace"] = json!(o.cma_trace);
        }
    }
    v
}

/// `POST /documents/{id}/branches/{b}/gen/shape-studies`.
pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<CreateReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to create shape studies",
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
    if req.target_safety_factor.is_nan() || req.target_safety_factor <= 0.0 {
        return Err(ApiError::bad("target_safety_factor must be above 0"));
    }
    if let Some(pct) = req.mass_reduction_pct {
        if !pct.is_finite() || pct <= 0.0 || pct > 95.0 {
            return Err(ApiError::bad(
                "mass_reduction_pct must be strictly greater than 0 and at most 95",
            ));
        }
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
    let opts = ShapeOptions {
        lambda_f: req
            .lambda_f
            .unwrap_or(ShapeOptions::default().lambda_f)
            .max(0.0),
        greedy_iterations: req.greedy_iterations.unwrap_or(12).min(60),
        // CMA-ES improvements on the bracket came in bursts (generations 7–8
        // after a flat start), so the stall limit is 8 generations.
        cma: CmaOptions {
            max_generations: req.generations.unwrap_or(16).clamp(1, 200),
            stall_generations: 8,
            seed: req.seed.unwrap_or(1),
            ..Default::default()
        },
        nm_evals: req.nm_evals.unwrap_or(60).min(400),
        max_solves: req.max_solves.unwrap_or(600).clamp(10, 3000),
        ..Default::default()
    };
    let sources = super::derived::sources_for(&st, ctx.uid(), &doc).await?;
    let slot: Arc<Mutex<Option<Result<Planned, String>>>> = Arc::new(Mutex::new(None));
    let (slot2, loads2) = (slot.clone(), loads.clone());
    let req = Arc::new(req);
    let req2 = req.clone();
    let geo_res = st
        .geometry
        .with_part_studio(
            &doc,
            &req.tab,
            req.configuration.as_deref(),
            sources,
            Box::new(move |rg| {
                let r = plan_on(rg, &req2, &loads2);
                let ok = r.is_ok();
                *lock(&slot2) = Some(r);
                if ok {
                    Ok(Value::Null)
                } else {
                    Err("see plan".into())
                }
            }),
        )
        .await;
    let planned = match lock(&slot).take() {
        Some(r) => r.map_err(ApiError::bad)?,
        None => match geo_res {
            Err(GeometryError::NoTab(t)) => return Err(ApiError::not_found(format!("tab `{t}`"))),
            Err(GeometryError::Failed(m)) => return Err(ApiError::bad(m)),
            Ok(_) => return Err(ApiError::bad("the Component could not be rebuilt")),
        },
    };
    // Budget: refused with the number.
    let (n_planned, stages) = shape::planned_solves(planned.vars.len(), &opts);
    shape::check_budget(planned.vars.len(), &opts).map_err(|e| {
        ApiError::bad(format!(
            "{e} ({} variables; stages {:?})",
            planned.vars.len(),
            stages
        ))
    })?;
    let base_overhang = 0.05;
    let limits = Limits {
        target_sf: req.target_safety_factor,
        source_mass_g: planned.limits_partial.0,
        target_mass_g: planned.limits_partial.1,
        min_member_mm: 0.8,
        max_overhang_frac: base_overhang,
        require_build_volume: true,
        fair_bound: FAIR_BOUND,
    };
    let inputs = json!({
        "fixtures": req.fixtures, "loads": loads.iter().map(|(f, v)| json!({"faces": f, "force_n": v})).collect::<Vec<_>>(),
        "keep": req.keep, "pin_loads": req.pin_loads, "material": req.material, "keep_plate": req.keep_plate,
    });
    let (done, _) = tokio::sync::watch::channel(false);
    let s = Arc::new(Study {
        id: format!("ss{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
        doc: id.clone(),
        org: info.org_id.clone(),
        branch_id: br.id.clone(),
        branch: br.name.clone(),
        tab: req.tab.clone(),
        owner: ctx.uid().to_string(),
        created: Instant::now(),
        name: req
            .name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| {
                format!(
                    "Shape study on {}",
                    planned.body["name"].as_str().unwrap_or("body")
                )
            }),
        plan: Arc::new(planned),
        opts,
        limits,
        planned: n_planned,
        stages,
        deadline_s: req.deadline_s.unwrap_or(900).clamp(30, 1800),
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

/// Candidates from a finished run: the polished winner, CMA-ES's and the
/// greedy pass's best, and up to three feasible archive points at other
/// masses; each re-built here for its STL, display mesh and morph field.
fn finish(s: &Study, outcome: ShapeOutcome) -> Result<Output, String> {
    let p = &s.plan;
    let mut picks: Vec<(String, Point)> = vec![
        (
            "CMA-ES + Nelder–Mead polish".into(),
            outcome.polished.clone(),
        ),
        ("CMA-ES best".into(), outcome.cma.clone()),
        ("Stress-driven greedy".into(), outcome.greedy.clone()),
    ];
    for (i, e) in outcome.extras.iter().enumerate() {
        picks.push((format!("CMA-ES archive #{}", i + 1), e.clone()));
    }
    // The run's full validity verdicts, in the same order (no second check);
    // exact duplicates dropped (CMA-ES may not have moved off the greedy point).
    let mut seen: Vec<Vec<u64>> = Vec::new();
    let mut verdicts = Vec::new();
    let mut kept = Vec::new();
    for (i, pk) in picks.into_iter().enumerate() {
        let key: Vec<u64> = pk.1.x.iter().map(|v| v.to_bits()).collect();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        verdicts.push(outcome.validated.get(i).is_none_or(|v| v.1));
        kept.push(pk);
    }
    let picks = kept;
    // Each candidate is rebuilt on its own thread with its own copy of the
    // source (`Shape` is not `Send`): the full self-interference test costs
    // tens of seconds on refitted faces, so they run side by side.
    struct Built {
        check: gc_occt::deform::SolidCheck,
        stl: Vec<u8>,
        tris: usize,
        all: gc_gen::dihedral::DihedralStats,
        inner: gc_gen::dihedral::DihedralStats,
        display: (Vec<f32>, Vec<u32>),
        morph: Vec<f32>,
    }
    let build = |offsets: &[[f64; 3]]| -> Result<Built, String> {
        let src = gc_occt::Shape::from_brep_bin(&p.setup.brep).map_err(|e| e.to_string())?;
        let (shape, _) = shape_study::warp(
            &src,
            &p.setup.cage,
            &p.setup.pins,
            p.setup.refit_tolerance_mm,
            offsets,
        )?;
        // BRepCheck, shells, free edges, volume here; the face-pair
        // self-interference result comes from the run's validation step.
        let check = shape.solid_check(false).map_err(|e| e.to_string())?;
        let (m, all, inner) = shape_study::stl_quality(&shape, STL_CHORD_MM)?;
        let disp = shape.mesh(0.05, 0.2).map_err(|e| e.to_string())?;
        let field =
            shape_study::field_at(&src, &p.setup.cage, &p.setup.pins, offsets, &p.morph_pts)?;
        Ok(Built {
            check,
            stl: m.to_stl(),
            tris: m.indices.len() / 3,
            all,
            inner,
            display: (disp.positions.clone(), disp.indices.clone()),
            morph: field.iter().flat_map(|d| d.map(|x| x as f32)).collect(),
        })
    };
    let offs: Vec<Vec<[f64; 3]>> = picks.iter().map(|(_, pt)| p.vars.offsets(&pt.x)).collect();
    let built: Vec<Result<Built, String>> = std::thread::scope(|sc| {
        let hs: Vec<_> = offs.iter().map(|o| sc.spawn(|| build(o))).collect();
        hs.into_iter()
            .map(|h| {
                h.join()
                    .unwrap_or_else(|_| Err("rebuilding a candidate crashed".into()))
            })
            .collect()
    });
    let mut cands = Vec::new();
    let (kept, skipped) = keep_built(picks, built)?;
    for (i, (algo, pt), b) in kept {
        let offsets = p.vars.offsets(&pt.x);
        let mut check = b.check;
        if !verdicts[i] {
            check.self_intersections = check.self_intersections.max(1);
        }
        let feasible = shape::feasible(&pt.eval, &outcome.limits)
            && check.ok()
            && p.vars.max_second_difference(&offsets) <= FAIR_BOUND;
        let mut flags = Vec::new();
        if let Some(r) = &pt.eval.reject {
            flags.push(format!("rejected: {r}"));
        }
        if pt.eval.ok && pt.eval.safety_factor < s.limits.target_sf {
            flags.push(format!(
                "safety factor {:.2} under the target {:.2}",
                pt.eval.safety_factor, s.limits.target_sf
            ));
        }
        let lim = &outcome.limits;
        if pt.eval.ok && pt.eval.thinnest_p1_mm < lim.min_member_mm {
            flags.push(format!(
                "thinnest member {:.2} mm (1st percentile by area) under {:.2} mm",
                pt.eval.thinnest_p1_mm, lim.min_member_mm
            ));
        }
        if pt.eval.ok && pt.eval.overhang_frac > lim.max_overhang_frac {
            flags.push(format!(
                "overhang {:.1} % of the surface beyond 45° (limit {:.1} %)",
                100.0 * pt.eval.overhang_frac,
                100.0 * lim.max_overhang_frac
            ));
        }
        if let Some(t) = s.limits.target_mass_g.filter(|t| *t > 0.0) {
            let off = 100.0 * (pt.eval.mass_g / t - 1.0);
            if off.abs() > 1.0 {
                flags.push(format!(
                    "mass {off:+.2} % off the target {t:.1} g (limit 1 %)"
                ));
            }
        }
        if pt.eval.ok && !pt.eval.fits_build_volume {
            flags.push("does not fit the build volume".into());
        }
        let fair = p.vars.max_second_difference(&offsets);
        if fair > FAIR_BOUND {
            flags.push(format!(
                "second difference {fair:.2} of the bound (stated limit {FAIR_BOUND})"
            ));
        }
        cands.push(Cand {
            id: format!("c{}", i + 1),
            algorithm: algo,
            point: pt,
            offsets,
            stl_triangles: b.tris,
            stl: b.stl,
            dihedral: b.all,
            dihedral_inner: b.inner,
            check,
            display: b.display,
            morph: b.morph,
            rank: 0,
            feasible,
            flags,
        });
    }
    // Rank: valid and feasible first, then the lower objective (mass first).
    let mut order: Vec<usize> = (0..cands.len()).collect();
    order.sort_by(|&a, &b| {
        let (ca, cb) = (&cands[a], &cands[b]);
        cb.feasible
            .cmp(&ca.feasible)
            .then(cb.point.eval.ok.cmp(&ca.point.eval.ok))
            .then(ca.point.terms.total.total_cmp(&cb.point.terms.total))
    });
    for (r, &i) in order.iter().enumerate() {
        cands[i].rank = r + 1;
    }
    cands.sort_by_key(|c| c.rank);
    Ok(Output {
        outcome,
        cands,
        skipped,
    })
}

/// `POST /documents/{id}/shape-studies/{sid}/run?wait_ms=`.
pub async fn run(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
    Q(q): Q<super::gen::WaitQ>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to run shape studies",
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
                let s4 = s3.clone();
                let progress = move |what: &str, f: f64| {
                    *lock(&s4.phase) = (what.to_string(), f);
                };
                let deadline = Instant::now() + Duration::from_secs(s3.deadline_s);
                let ctl = gc_gen::trace::Control {
                    cancel: Some(&s3.cancel),
                    progress: Some(&progress),
                    deadline: Some(deadline),
                    solves: Some(&s3.solves),
                };
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let obj = Objective {
                        setup: s3.plan.setup.clone(),
                    };
                    let out = shape::run(&obj, &s3.plan.vars, &s3.limits, &s3.opts, &ctl)
                        .map_err(|e| e.to_string())?;
                    *lock(&s3.phase) = ("Rebuilding candidates (STL, morph)".into(), 0.98);
                    finish(&s3, out)
                }))
            })
            .await;
            let ms = lock(&s2.started).map(|t| t.elapsed().as_millis() as u64);
            *lock(&s2.finished_ms) = ms;
            let outcome = match res {
                Ok(Ok(Ok(out))) => {
                    let stopped = out.outcome.stopped_early.clone();
                    let skipped = out.skipped.join("; ");
                    *lock(&s2.output) = Some(Arc::new(out));
                    *lock(&s2.phase) = ("done".into(), 1.0);
                    let (status, mut message) = if s2.cancel.load(Ordering::Relaxed) {
                        (
                            Status::Cancelled,
                            "cancelled: the candidates found so far are listed".to_string(),
                        )
                    } else {
                        (Status::Done, stopped.map(|s| format!("stopped early ({s}); the candidates found so far are listed")).unwrap_or_default())
                    };
                    if !skipped.is_empty() {
                        if !message.is_empty() {
                            message.push_str(". ");
                        }
                        message.push_str(&skipped);
                    }
                    (status, message)
                }
                Ok(Ok(Err(e))) => (Status::Failed, e),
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

async fn wait_for(s: &Study, wait_ms: u64) {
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

/// `GET /documents/{id}/shape-studies/{sid}?wait_ms=&full=`.
pub async fn get(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
    Q(q): Q<super::gen::WaitQ>,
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

/// `POST /documents/{id}/shape-studies/{sid}/cancel`.
pub async fn cancel(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to cancel shape studies",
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

fn output(s: &Study) -> ApiResult<Arc<Output>> {
    lock(&s.output).clone().ok_or_else(|| {
        ApiError::conflict(format!(
            "shape study `{}` is {}: no candidates yet",
            s.id,
            lock(&s.status).0.as_str()
        ))
    })
}

fn index_of(out: &Output, cid: &str) -> ApiResult<usize> {
    out.cands.iter().position(|c| c.id == cid).ok_or_else(|| {
        let ids: Vec<&str> = out.cands.iter().map(|c| c.id.as_str()).collect();
        ApiError::not_found(format!(
            "candidate `{cid}`; this study has {}",
            ids.join(", ")
        ))
    })
}

/// `GET …/candidates/{cid}/mesh`: the candidate solid's display tessellation.
pub async fn mesh(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let idx = index_of(&out, &cid)?;
    let v = tokio::task::spawn_blocking(move || {
        let c = &out.cands[idx];
        let (pos, pb) = b64_f32(&c.display.0);
        let (idx_b64, ib) = b64_u32(&c.display.1);
        json!({
            "positions": pos, "indices": idx_b64, "vertices": c.display.0.len() / 3, "triangles": c.display.1.len() / 3,
            "bytes": { "positions": pb, "indices": ib }, "kind": "solid",
            "encoding": "base64 little-endian f32 xyz / u32 triangle indices",
        })
    })
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(v))
}

/// `GET …/candidates/{cid}/morph`: the source tessellation and, per vertex,
/// the lattice displacement at t = 1. A frame at t is `p + t·D(p)` (the
/// field is linear in the offsets), so the client slides the design intent
/// from zero to the winner with no further requests.
pub async fn morph(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let idx = index_of(&out, &cid)?;
    let v = tokio::task::spawn_blocking(move || {
        let c = &out.cands[idx];
        let (pos, pb) = b64_f32(&s.plan.source_mesh.0);
        let (idx_b64, ib) = b64_u32(&s.plan.source_mesh.1);
        let (disp, db) = b64_f32(&c.morph);
        let vars = &s.plan.vars;
        let handles: Vec<f32> = (0..vars.cage.n())
            .flat_map(|h| vars.cage.node(h).map(|x| x as f32))
            .collect();
        let moves: Vec<f32> = c.offsets.iter().flat_map(|o| o.map(|x| x as f32)).collect();
        let (hb64, hb) = b64_f32(&handles);
        let (mb64, mb) = b64_f32(&moves);
        json!({
            "candidate": cid,
            "positions": pos, "indices": idx_b64, "displacement": disp,
            "vertices": s.plan.source_mesh.0.len() / 3, "triangles": s.plan.source_mesh.1.len() / 3,
            "handles": hb64, "moves": mb64, "pinned": vars.pinned,
            "bytes": { "positions": pb, "indices": ib, "displacement": db, "handles": hb, "moves": mb },
            "dims": vars.cage.dims,
            "max_move_mm": r2(Variables::max_move(&c.offsets)),
            "volume_mm3": r3(c.point.eval.volume_mm3),
            "source_volume_mm3": s.plan.body["volume_mm3"],
            "encoding": "base64 little-endian f32 xyz (positions, displacement at t = 1, handle positions, handle moves) / u32 triangle indices; frame(t) = positions + t × displacement",
        })
    })
    .await
    .map_err(ApiError::internal)?;
    Ok(Json(v))
}

/// `GET …/candidates/{cid}/stl`: binary STL at 0.12 mm chord (export permission; audited).
pub async fn stl(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, sid, cid)): Path<(String, String, String)>,
) -> ApiResult<Response> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let s = find(&id, &sid)?;
    let out = output(&s)?;
    let c = &out.cands[index_of(&out, &cid)?];
    let details = json!({ "format": "stl", "shape_study": sid, "candidate": cid });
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
                format!("{:.3}", c.point.eval.mass_g),
            ),
            (
                header::HeaderName::from_static("x-gen-volume-mm3"),
                format!("{:.3}", c.point.eval.volume_mm3),
            ),
            (
                header::HeaderName::from_static("x-gen-triangles"),
                c.stl_triangles.to_string(),
            ),
            (
                header::HeaderName::from_static("x-gen-density"),
                format!("{}", s.plan.setup.density_g_cm3),
            ),
        ],
        RawBody::from(c.stl.clone()),
    )
        .into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct ApplyReq {
    #[serde(default)]
    pub name: Option<String>,
    /// Return the op without applying it (the Assistant applies it in its transaction).
    #[serde(default)]
    pub stage: bool,
}

/// `POST …/candidates/{cid}/apply`: a new Component tab holding the source
/// tab's features (same ids, so every face keeps its name), one `deform`
/// feature with the winning lattice moves, and an `fea` set-up with the
/// study's fixtures and loads. One batch op = one undo step.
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
    let c = &out.cands[index_of(&out, &cid)?];
    if !c.point.eval.ok || !c.check.ok() {
        return Err(ApiError::bad(format!(
            "candidate {cid} is rejected ({}); it cannot be applied",
            c.flags.join("; ")
        )));
    }
    let br = branch(&st, &id, &s.branch_id).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    let src = match doc.tabs.get(&s.tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps.clone(),
        _ => {
            return Err(ApiError::conflict(format!(
                "the source tab `{}` is gone",
                s.tab
            )))
        }
    };
    let p = &s.plan;
    let last_order = src.features.values().map(|f| f.order.clone()).max();
    let fid = format!("f{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let e = &c.point.eval;
    let feature = Feature {
        id: fid.clone(),
        name: format!(
            "Shape study {cid} ({:.1} g, SF {:.2})",
            e.mass_g, e.safety_factor
        ),
        order: gc_core::order::key_between(last_order.as_deref(), None),
        kind: "deform".into(),
        params: shape_study::deform_params(
            p.vars.cage.dims,
            p.vars.lattice_moves(&c.offsets),
            &p.body_face,
            &p.pinned_refs,
            p.setup.refit_tolerance_mm,
            p.setup.pins.blend_mm,
        ),
        suppressed: false,
    };
    let mut ps = PartStudio {
        variables: src.variables.clone(),
        configurations: src.configurations.clone(),
        features: src.features.clone(),
        collections: BTreeMap::new(),
    };
    if let Some(parts) = src.collections.get("parts") {
        ps.collections.insert("parts".into(), parts.clone());
    }
    let mut fea = p.fea_setup.clone();
    if let Some(stv) = fea.get_mut("study") {
        stv["element_size"] = json!(p.setup.element_size_mm);
        // The new tab reads its result against the target the study was run for.
        stv["target_sf"] = json!(s.limits.target_sf);
    }
    ps.collections.insert(
        gc_features::regen::fea::COLLECTION.into(),
        fea.into_iter().collect(),
    );
    ps.features.insert(fid.clone(), feature);
    let last = doc.tabs.values().map(|t| t.order.clone()).max();
    let tab_id = format!("ps{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let tab_name = req
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| format!("Shape {cid} ({:.1} g)", e.mass_g));
    let tab = Tab {
        id: tab_id.clone(),
        name: tab_name.clone(),
        order: gc_core::order::key_between(last.as_deref(), None),
        kind: TabKind::PartStudio(ps),
    };
    let op = Op::Batch {
        ops: vec![Op::CreateTab { tab }],
    };
    let brief = cand_json(&s, c, false);
    if req.stage {
        return Ok(Json(
            json!({ "ok": true, "staged": true, "op": op, "tab_id": tab_id, "tab_name": tab_name, "feature_id": fid, "candidate": brief }),
        ));
    }
    let label = format!(
        "Shape study: applied {cid} ({}), {:.1} g, safety factor {:.2}",
        c.algorithm, e.mass_g, e.safety_factor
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
        "ok": true, "tab_id": tab_id, "tab_name": tab_name, "feature_id": fid, "seq": applied.seq, "summary": applied.summary,
        "candidate": brief, "lattice_moves": p.vars.lattice_moves(&c.offsets), "pinned_faces": p.pinned_refs,
        "undo": "one undo step removes the tab",
    })))
}

/// `GET /documents/{id}/shape-studies`: this document's shape studies, newest first.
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
        .map(|s| json!({ "study_id": s.id, "kind": "shape", "name": s.name, "status": lock(&s.status).0.as_str(), "tab": s.tab, "created_by_me": s.owner == ctx.uid(), "candidates": lock(&s.output).as_ref().map(|o| o.cands.len()).unwrap_or(0) }))
        .collect();
    Ok(Json(json!({ "studies": out })))
}

#[cfg(test)]
mod tests {
    use super::keep_built;

    #[test]
    fn one_candidate_the_kernel_drops_does_not_lose_the_study() {
        let (kept, skipped) = keep_built(
            vec!["a", "b", "c"],
            vec![Ok(1), Err("rebuilding a candidate crashed".into()), Ok(3)],
        )
        .unwrap();
        assert_eq!(kept, vec![(0, "a", 1), (2, "c", 3)]);
        assert_eq!(skipped, vec!["c2 left out: rebuilding a candidate crashed"]);
        let e = keep_built(vec!["a"], vec![Err::<(), _>("boom".into())]).unwrap_err();
        assert!(e.contains("boom"));
    }
}
