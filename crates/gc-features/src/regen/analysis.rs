//! R7-F: analysis of a rebuilt Component, as data an agent can act on and
//! as per-vertex values the viewport colours: draft (with undercut) against
//! a pull direction, curvature (exact, from the B-rep), wall thickness (ray
//! cast), deviation between two parts, and edge continuity (G0/G1/G2).
//!
//! Modelled on SolidWorks' Draft Analysis, Curvature and Thickness
//! Analysis. Nothing here changes the document.

pub(crate) mod bvh; // R7-I: DFM casts rays too

use super::{edge_names, Body, BodyKind, Regen, R};
use crate::params::{parse_ref, Ref};
use bvh::Bvh;
use gc_occt::analysis::AnalysisMesh;
use serde::Deserialize;
use serde_json::{json, Value};

type V = [f64; 3];

fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn len(a: V) -> f64 {
    dot(a, a).sqrt()
}
fn add_s(a: V, b: V, s: f64) -> V {
    [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}
fn unit(a: V) -> Option<V> {
    let l = len(a);
    (l > 1e-12).then(|| [a[0] / l, a[1] / l, a[2] / l])
}
fn r3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}
fn r6(x: f64) -> f64 {
    (x * 1e6).round() / 1e6
}

/// One ray `{ origin, direction }` for exact B-Rep raycasting.
#[derive(Debug, Clone, Deserialize)]
pub struct RayInput {
    pub origin: [f64; 3],
    pub direction: [f64; 3],
}

/// Linear multi-station sweep for `section_area`.
#[derive(Debug, Clone, Deserialize)]
pub struct SectionSweep {
    pub end_origin: [f64; 3],
    pub steps: u32,
}

/// What to analyse. Defaults are the ones the Analysis panel starts with.
#[derive(Debug, Clone, Deserialize)]
pub struct AnalysisRequest {
    /// `draft`, `curvature`, `thickness`, `deviation`, `continuity`,
    /// `verify_geometry`, `face_uv`, `feature_status`, `digest`, `raycast`,
    /// `section_area`, `boundary_normals` or `exact_interference`.
    pub kind: String,
    /// Body id or name; every solid part when empty.
    #[serde(default)]
    pub part: Option<String>,
    /// verify_geometry & exact queries (`raycast`, `section_area`, `boundary_normals`): optional list of body ids or names; all bodies when empty.
    #[serde(default)]
    pub bodies: Option<Vec<String>>,
    /// Pull direction: a plane (its normal), a planar face (its normal), a
    /// round face or circular edge (its axis), a straight edge, an axis
    /// (`axis:z`), or a vector `[x, y, z]`. Default `plane:top` (+Z).
    #[serde(default)]
    pub direction: Option<Value>,
    /// Reverse the pull direction.
    #[serde(default)]
    pub flip: bool,
    /// Draft: the smallest acceptable draft angle (degrees, default 1).
    #[serde(default)]
    pub min_angle_deg: Option<f64>,
    /// Draft: also find undercuts (default true).
    #[serde(default)]
    pub undercut: Option<bool>,
    /// Thickness: walls thinner than this are reported (mm).
    #[serde(default)]
    pub min_thickness: Option<f64>,
    /// Continuity: the edge.
    #[serde(default)]
    pub edge: Option<String>,
    /// Deviation: the part compared against `part`.
    #[serde(default)]
    pub other: Option<String>,
    /// Continuity: samples along the edge (default 16).
    #[serde(default)]
    pub samples: Option<u32>,
    /// Return the coloured mesh (base64 arrays) for the viewport.
    #[serde(default)]
    pub mesh: bool,
    /// face_uv: the face whose parameterisation is wanted; comb: the face.
    #[serde(default)]
    pub face: Option<String>,
    /// Comb: iso-curves each way on a face (default 5).
    #[serde(default)]
    pub curves: Option<u32>,
    /// face_uv: the cage grid [u, v] to lay out (default [4, 4]).
    #[serde(default)]
    pub grid: Option<Value>,
    /// feature_status: the feature whose rebuild status and data are wanted
    /// (with `preview` ops on the server: a feature before it is saved).
    #[serde(default)]
    pub feature: Option<String>,
    /// digest: `brief` (default), `normal` or `full` (regen/digest.rs).
    #[serde(default)]
    pub detail: Option<String>,
    /// digest: the `upto` of an earlier digest; only what changed since comes back.
    #[serde(default)]
    pub since: Option<u64>,
    /// digest: face keys (`f3`) to answer with their refs instead of a digest.
    #[serde(default)]
    pub keys: Option<Vec<String>>,
    /// digest: g/cm³ by part id (the caller resolves materials); 1.0 when absent.
    #[serde(default)]
    pub densities: Option<std::collections::HashMap<String, f64>>,
    /// digest: set by the server, never by the caller (which state this is, and its tree).
    #[serde(skip)]
    pub digest: Option<super::digest::DigestCtx>,
    /// raycast: list of rays `{ origin, direction }`.
    #[serde(default)]
    pub rays: Option<Vec<RayInput>>,
    /// section_area: point on the cutting plane (mm).
    #[serde(default)]
    pub origin: Option<[f64; 3]>,
    /// section_area: cutting plane normal vector.
    #[serde(default)]
    pub normal: Option<[f64; 3]>,
    /// section_area: optional multi-station linear sweep to `end_origin` in `steps` stations.
    #[serde(default)]
    pub sweep: Option<SectionSweep>,
    /// boundary_normals: 3D query points (mm).
    #[serde(default)]
    pub points: Option<Vec<[f64; 3]>>,
    /// boundary_normals: proximity tolerance in mm (default 1e-3).
    #[serde(default)]
    pub tolerance_mm: Option<f64>,
    /// exact_interference: first body id or name (omit both for all solid pairs).
    #[serde(default)]
    pub body_a: Option<String>,
    /// exact_interference: second body id or name.
    #[serde(default)]
    pub body_b: Option<String>,
}

/// Run one analysis on a rebuilt Component.
pub fn analyze(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    match req.kind.as_str() {
        "draft" => draft(rg, req),
        "curvature" => curvature(rg, req),
        "thickness" => thickness(rg, req),
        "deviation" => deviation(rg, req),
        "continuity" => continuity(rg, req),
        "verify_geometry" => verify_geometry(rg, req),
        "comb" => comb(rg, req),
        "raycast" => raycast(rg, req),
        "section_area" => section_area(rg, req),
        "boundary_normals" => boundary_normals(rg, req),
        "exact_interference" => exact_interference(rg, req),
        "digest" => super::digest::digest(
            rg,
            req.part.as_deref(),
            super::digest::Detail::parse(req.detail.as_deref())?,
            req.since,
            &req.densities.clone().unwrap_or_default(),
            &req.digest.clone().unwrap_or_default(),
            req.keys.as_deref(),
        ),
        // Free-form deform (regen/deform.rs): a face's cage layout, and a feature's rebuild report.
        "face_uv" => super::deform::inspect_face(
            rg,
            req.face.as_deref().ok_or("face_uv needs face (a face ref from find_faces)")?,
            req.grid.as_ref(),
        ),
        "feature_status" => {
            let id = req.feature.as_deref().ok_or("feature_status needs feature (a feature id)")?;
            let id = id.strip_prefix("feature:").unwrap_or(id);
            rg.status
                .get(id)
                .map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
                .ok_or_else(|| format!("no feature `{id}` was rebuilt"))
        }
        other => Err(format!(
            "unknown analysis `{other}`: use draft, curvature, thickness, deviation, continuity, verify_geometry, comb, face_uv, feature_status, digest, raycast, section_area, boundary_normals or exact_interference"
        )),
    }
}

// ---------------------------------------------------------------- helpers

fn bodies<'a>(rg: &'a Regen, part: Option<&str>) -> R<Vec<&'a Body>> {
    match part
        .map(|p| p.strip_prefix("body:").unwrap_or(p))
        .filter(|p| !p.is_empty())
    {
        Some(p) => {
            let b = rg
                .bodies
                .iter()
                .find(|b| b.id == p)
                .or_else(|| rg.bodies.iter().find(|b| b.name.eq_ignore_ascii_case(p)))
                .ok_or_else(|| {
                    format!(
                        "no part `{p}`; parts: {}",
                        rg.bodies
                            .iter()
                            .map(|b| format!("{} ({})", b.name, b.id))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                })?;
            Ok(vec![b])
        }
        None => {
            let v: Vec<&Body> = rg
                .bodies
                .iter()
                .filter(|b| b.kind == BodyKind::Solid)
                .collect();
            if v.is_empty() {
                Err("there is no solid part to analyse; build one first".into())
            } else {
                Ok(v)
            }
        }
    }
}

/// The display tessellation the viewport uses, with exact curvatures.
pub(super) fn mesh_of(b: &Body) -> R<(AnalysisMesh, f64)> {
    shape_mesh(&b.shape)
}

/// The analysis tessellation of a solid (chord deflection 0.08 % of its
/// diagonal, clamped to 0.02–0.2 mm; 0.12 rad), and the diagonal.
pub(crate) fn shape_mesh(shape: &gc_occt::Shape) -> R<(AnalysisMesh, f64)> {
    let b = shape;
    let bb = b.bounding_box_fast().ok().flatten();
    let diag = bb
        .map(|x| {
            (0..3)
                .map(|i| (x.max[i] - x.min[i]).powi(2))
                .sum::<f64>()
                .sqrt()
        })
        .unwrap_or(100.0);
    let lin = (diag * 0.0008).clamp(0.02, 0.2);
    let m = b.analysis_mesh(lin, 0.12).map_err(|e| e.to_string())?;
    Ok((m, diag.max(1e-3)))
}

pub(super) fn face_ref(b: &Body, f: u32) -> String {
    format!(
        "face:{}",
        b.faces
            .get(f as usize)
            .cloned()
            .unwrap_or_else(|| format!("{}.f{f}", b.id))
    )
}

pub(super) fn b64_f32(v: &[f32]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>())
}
pub(super) fn b64_u32(v: &[u32]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>())
}

/// The overlay mesh for the viewport, with named per-vertex channels.
fn mesh_json(b: &Body, m: &AnalysisMesh, channels: &[(&str, Vec<f32>)]) -> Value {
    let mut faces = Vec::new();
    for &(f, s, c) in &m.face_ranges {
        if c > 0 {
            faces.push(json!([face_ref(b, f), s, c]));
        }
    }
    let mut out = json!({
        "positions": b64_f32(&m.positions),
        "normals": b64_f32(&m.normals),
        "indices": b64_u32(&m.indices),
        "faces": faces,
    });
    for (k, v) in channels {
        out[*k] = json!(b64_f32(v));
    }
    out
}

/// Area each vertex stands for (a third of its triangles').
fn vertex_areas(m: &AnalysisMesh) -> Vec<f64> {
    let mut a = vec![0.0; m.vertex_count()];
    for t in m.indices.as_chunks::<3>().0 {
        let (p, q, r) = (
            m.position(t[0] as usize),
            m.position(t[1] as usize),
            m.position(t[2] as usize),
        );
        let ar = len(cross(sub(q, p), sub(r, p))) / 6.0;
        for &i in t {
            a[i as usize] += ar;
        }
    }
    a
}

fn tri_info(m: &AnalysisMesh, t: &[u32; 3]) -> (V, V, f64) {
    let (p, q, r) = (
        m.position(t[0] as usize),
        m.position(t[1] as usize),
        m.position(t[2] as usize),
    );
    let n = cross(sub(q, p), sub(r, p));
    let area = len(n) / 2.0;
    let c = [
        (p[0] + q[0] + r[0]) / 3.0,
        (p[1] + q[1] + r[1]) / 3.0,
        (p[2] + q[2] + r[2]) / 3.0,
    ];
    (c, unit(n).unwrap_or([0.0; 3]), area)
}

/// Pull direction from a reference or a vector (default +Z).
pub(super) fn direction(rg: &Regen, v: Option<&Value>, flip: bool) -> R<(V, String)> {
    let (d, from) = match v {
        None | Some(Value::Null) => ([0.0, 0.0, 1.0], "plane:top".to_string()),
        Some(Value::Array(a)) => {
            let xs: Vec<f64> = a.iter().filter_map(Value::as_f64).collect();
            if xs.len() != 3 {
                return Err("direction: give a reference or three numbers [x, y, z]".into());
            }
            (
                [xs[0], xs[1], xs[2]],
                format!("[{}, {}, {}]", xs[0], xs[1], xs[2]),
            )
        }
        Some(Value::String(s)) => {
            let d = match parse_ref(s) {
                Ref::Plane(_) | Ref::Feature(_) | Ref::Context(_) | Ref::Frame(_) => {
                    rg.plane_frame(s).map(|f| f.n)
                }
                Ref::Axis(_) | Ref::Edge(_) | Ref::Face(_) | Ref::SketchLine { .. } => {
                    rg.axis(s).map(|a| a.1)
                }
                _ => Err(format!("`{s}` is not a plane, face, edge or axis")),
            }
            .map_err(|e| format!("direction {s}: {e}"))?;
            (d, s.clone())
        }
        Some(other) => {
            return Err(format!(
                "direction: expected a reference or [x, y, z], got {other}"
            ))
        }
    };
    let d = unit(d).ok_or("direction: the vector is zero")?;
    Ok((if flip { [-d[0], -d[1], -d[2]] } else { d }, from))
}

// ---------------------------------------------------------------- draft

fn draft(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let (d, from) = direction(rg, req.direction.as_ref(), req.flip)?;
    let theta = req.min_angle_deg.unwrap_or(1.0);
    if !(0.0..90.0).contains(&theta) {
        return Err("min_angle_deg must be at least 0 and below 90".into());
    }
    let with_undercut = req.undercut.unwrap_or(true);
    let eps = 1e-6;
    let mut counts = [0usize; 4];
    let mut undercut_faces = 0usize;
    let mut out = Vec::new();
    for b in bodies(rg, req.part.as_deref())? {
        let (m, diag) = mesh_of(b)?;
        let n = m.vertex_count();
        let angle: Vec<f64> = (0..n)
            .map(|i| dot(m.normal(i), d).clamp(-1.0, 1.0).asin().to_degrees())
            .collect();
        let bvh = with_undercut.then(|| Bvh::from_mesh(&m.positions, &m.indices));
        let off = diag * 1e-6;
        // A point is trapped when the mould half it releases into runs into the part.
        let trapped = |p: V, nrm: V| -> bool {
            let s = dot(nrm, d);
            if s.abs() <= 1e-6 {
                return false;
            }
            let dir = if s > 0.0 { d } else { [-d[0], -d[1], -d[2]] };
            bvh.as_ref()
                .is_some_and(|t| t.ray(add_s(p, nrm, off), dir, off).is_some())
        };
        // Rays from triangle centres, not vertices: a vertex on an edge grazes the
        // neighbouring faces. A vertex shows the area-weighted share of its trapped triangles.
        let tris_all = m.indices.as_chunks::<3>().0;
        let tri_trapped: Vec<(bool, f64)> = tris_all
            .iter()
            .map(|t| {
                let (cen, nrm, a) = tri_info(&m, t);
                (with_undercut && trapped(cen, nrm), a)
            })
            .collect();
        let mut v_under = vec![0f32; n];
        if with_undercut {
            let mut w = vec![0f64; n];
            let mut u = vec![0f64; n];
            for (t, &(hit, a)) in tris_all.iter().zip(&tri_trapped) {
                for &i in t {
                    w[i as usize] += a;
                    if hit {
                        u[i as usize] += a;
                    }
                }
            }
            for (v, (wi, ui)) in v_under.iter_mut().zip(w.iter().zip(&u)) {
                *v = if *wi > 0.0 { (ui / wi) as f32 } else { 0.0 };
            }
        }
        let mut faces = Vec::new();
        for &(f, s, c) in &m.face_ranges {
            if c == 0 {
                continue;
            }
            let tris = &m.indices[s as usize..(s + c) as usize];
            let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
            for &i in tris {
                lo = lo.min(angle[i as usize]);
                hi = hi.max(angle[i as usize]);
            }
            let (mut area, mut under) = (0.0, 0.0);
            for &(hit, a) in &tri_trapped[(s / 3) as usize..((s + c) / 3) as usize] {
                area += a;
                if hit {
                    under += a;
                }
            }
            let class = if lo >= theta - eps {
                0
            } else if hi <= -theta + eps {
                1
            } else if hi >= theta - eps && lo <= -theta + eps {
                3
            } else {
                2
            };
            counts[class] += 1;
            let mut fj = json!({
                "ref": face_ref(b, f),
                "class": (["positive", "negative", "requires_draft", "straddle"][class]),
                "min_deg": r3(lo),
                "max_deg": r3(hi),
                "area_mm2": r3(area),
            });
            if with_undercut && under > 1e-9 {
                undercut_faces += 1;
                fj["undercut_area_mm2"] = json!(r3(under));
            }
            faces.push(fj);
        }
        let mut bj = json!({ "id": b.id, "name": b.name, "faces": faces });
        if req.mesh {
            let a32: Vec<f32> = angle.iter().map(|&x| x as f32).collect();
            let mut ch = vec![("values", a32)];
            if with_undercut {
                ch.push(("undercut", v_under));
            }
            bj["mesh"] = mesh_json(b, &m, &ch);
        }
        out.push(bj);
    }
    let needs: Vec<String> = out
        .iter()
        .flat_map(|b| b["faces"].as_array().cloned().unwrap_or_default())
        .filter(|f| f["class"] == "requires_draft" || f["class"] == "straddle")
        .filter_map(|f| f["ref"].as_str().map(str::to_string))
        .collect();
    Ok(json!({
        "ok": true,
        "kind": "draft",
        "direction": d.map(r6),
        "direction_from": from,
        "min_angle_deg": theta,
        "summary": {
            "positive": counts[0], "negative": counts[1], "requires_draft": counts[2], "straddle": counts[3],
            "undercut_faces": undercut_faces,
        },
        "needs_draft": needs,
        "bodies": out,
        "legend": {
            "unit": "deg",
            "classes": ["positive (draft ≥ min, towards the pull)", "negative (draft ≥ min, away from the pull)", "requires draft (|draft| < min)", "straddle (both)"],
        },
        "note": "Draft is the angle between the surface and the pull direction: 90° faces the pull, 0° is a vertical wall. Positive faces release to the pull side, negative to the other half.",
    }))
}

// ---------------------------------------------------------------- curvature

const RADIUS_BINS: [f64; 9] = [0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, f64::INFINITY];

fn curvature(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let mut out = Vec::new();
    for b in bodies(rg, req.part.as_deref())? {
        let (m, _) = mesh_of(b)?;
        let descs = b.face_descriptors();
        let areas = vertex_areas(&m);
        let mut hist = vec![0.0; RADIUS_BINS.len()];
        let mut flat = 0.0;
        let mut faces = Vec::new();
        let mut best: Option<(f64, String, bool, V)> = None;
        for &(f, s, c) in &m.face_ranges {
            if c == 0 {
                continue;
            }
            let mut seen = std::collections::HashSet::new();
            let (mut kmax_abs, mut convex, mut lo, mut hi) =
                (0.0f64, true, f64::INFINITY, f64::NEG_INFINITY);
            let mut at = [0.0; 3];
            for &i in &m.indices[s as usize..(s + c) as usize] {
                let i = i as usize;
                if !seen.insert(i) || !m.curvature_ok[i] {
                    continue;
                }
                lo = lo.min(m.kmin[i]);
                hi = hi.max(m.kmax[i]);
                let (k, cv) = if m.kmax[i].abs() >= m.kmin[i].abs() {
                    (m.kmax[i].abs(), m.kmax[i] > 0.0)
                } else {
                    (m.kmin[i].abs(), m.kmin[i] > 0.0)
                };
                if k > kmax_abs {
                    kmax_abs = k;
                    convex = cv;
                    at = m.position(i);
                }
                if k < 1e-9 {
                    flat += areas[i];
                } else {
                    let r = 1.0 / k;
                    let bin = RADIUS_BINS
                        .iter()
                        .position(|&e| r < e)
                        .unwrap_or(RADIUS_BINS.len() - 1);
                    hist[bin] += areas[i];
                }
            }
            let rref = face_ref(b, f);
            let min_r = (kmax_abs > 1e-9).then(|| 1.0 / kmax_abs);
            if let Some(r) = min_r {
                if best.as_ref().is_none_or(|x| r < x.0) {
                    best = Some((r, rref.clone(), convex, at));
                }
            }
            faces.push(json!({
                "ref": rref,
                "type": descs.get(f as usize).map(|d| format!("{:?}", d.surface).to_lowercase()),
                "min_radius_mm": min_r.map(r6),
                "convex": min_r.map(|_| convex),
                "kmin": lo.is_finite().then(|| r6(lo)),
                "kmax": hi.is_finite().then(|| r6(hi)),
            }));
        }
        let mut from = 0.0;
        let mut histogram: Vec<Value> = RADIUS_BINS
            .iter()
            .zip(&hist)
            .map(|(&to, &a)| {
                let row = json!({ "from_mm": from, "to_mm": to.is_finite().then_some(to), "area_mm2": r3(a) });
                from = to;
                row
            })
            .collect();
        histogram.push(json!({ "flat": true, "area_mm2": r3(flat) }));
        let mut bj = json!({
            "id": b.id,
            "name": b.name,
            "min_radius_mm": best.as_ref().map(|x| r6(x.0)),
            "min_radius_face": best.as_ref().map(|x| x.1.clone()),
            "min_radius_convex": best.as_ref().map(|x| x.2),
            "min_radius_at": best.as_ref().map(|x| x.3.map(r3)),
            "faces": faces,
            "histogram": histogram,
        });
        if req.mesh {
            let kmin: Vec<f32> = m.kmin.iter().map(|&x| x as f32).collect();
            let kmax: Vec<f32> = m.kmax.iter().map(|&x| x as f32).collect();
            bj["mesh"] = mesh_json(b, &m, &[("kmin", kmin), ("kmax", kmax)]);
        }
        out.push(bj);
    }
    Ok(json!({
        "ok": true,
        "kind": "curvature",
        "bodies": out,
        "legend": { "unit": "1/mm", "sign": "convex positive, concave negative; radius = 1 / |curvature|", "modes": ["gaussian", "mean", "min", "max"] },
        "note": "Principal curvatures are exact (from the B-rep) at the display mesh's vertices. The histogram is surface area by smallest radius of curvature.",
    }))
}

// ---------------------------------------------------------------- thickness

fn thickness(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let limit = req.min_thickness;
    let mut out = Vec::new();
    for b in bodies(rg, req.part.as_deref())? {
        out.push(thickness_of(b, limit, req.mesh)?);
    }
    Ok(json!({
        "ok": true,
        "kind": "thickness",
        "min_thickness_mm": limit,
        "bodies": out,
        "legend": { "unit": "mm", "none": -1 },
        "note": "Wall thickness by ray casting: from each surface point straight inwards to the opposite wall (accurate to the display mesh's chord tolerance). -1 means no opposite wall (an open sheet).",
    }))
}

/// The thinnest wall of a body and where it is (the thickness analysis' own ray cast).
pub(super) fn min_wall(b: &Body) -> Option<(f64, V)> {
    let v = thickness_of(b, None, false).ok()?;
    let at = v["at"].as_array()?;
    Some((
        v["min_mm"].as_f64()?,
        [at[0].as_f64()?, at[1].as_f64()?, at[2].as_f64()?],
    ))
}

fn thickness_of(b: &Body, limit: Option<f64>, with_mesh: bool) -> R<Value> {
    let (m, diag) = mesh_of(b)?;
    let bvh = Bvh::from_mesh(&m.positions, &m.indices);
    let off = diag * 1e-6;
    let wall = |p: V, n: V| -> Option<f64> {
        let inward = [-n[0], -n[1], -n[2]];
        bvh.ray(add_s(p, inward, off), inward, off)
            .map(|(t, _)| t + off)
    };
    let mut faces = Vec::new();
    let mut best: Option<(f64, V, String)> = None;
    let mut thin = 0.0;
    for &(f, s, c) in &m.face_ranges {
        if c == 0 {
            continue;
        }
        let mut fmin = f64::INFINITY;
        for t in m.indices[s as usize..(s + c) as usize].as_chunks::<3>().0 {
            let (cen, n, a) = tri_info(&m, t);
            if let Some(w) = wall(cen, n) {
                fmin = fmin.min(w);
                if limit.is_some_and(|l| w < l) {
                    thin += a;
                }
                if best.as_ref().is_none_or(|x| w < x.0) {
                    best = Some((w, cen, face_ref(b, f)));
                }
            }
        }
        faces.push(json!({ "ref": face_ref(b, f), "min_mm": fmin.is_finite().then(|| r3(fmin)) }));
    }
    let mut bj = json!({
        "id": b.id,
        "name": b.name,
        "min_mm": best.as_ref().map(|x| r3(x.0)),
        "at": best.as_ref().map(|x| x.1.map(r3)),
        "at_face": best.as_ref().map(|x| x.2.clone()),
        "faces": faces,
    });
    if let Some(l) = limit {
        bj["thin_area_mm2"] = json!(r3(thin));
        bj["below_min"] = json!(best.as_ref().is_some_and(|x| x.0 < l));
    }
    if with_mesh {
        let values: Vec<f32> = (0..m.vertex_count())
            .map(|i| {
                wall(m.position(i), m.normal(i))
                    .map(|t| t as f32)
                    .unwrap_or(-1.0)
            })
            .collect();
        bj["mesh"] = mesh_json(b, &m, &[("values", values)]);
    }
    Ok(bj)
}

// ---------------------------------------------------------------- deviation

fn deviation(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let pa =
        req.part.as_deref().filter(|p| !p.is_empty()).ok_or(
            "deviation: name the part to measure (part) and the one to compare with (other)",
        )?;
    let a = *bodies(rg, Some(pa))?
        .first()
        .ok_or("deviation: part not found")?;
    let other = req
        .other
        .as_deref()
        .ok_or("deviation: name the part to compare with (other)")?;
    let b = *bodies(rg, Some(other))?
        .first()
        .ok_or("deviation: other part not found")?;
    if a.id == b.id {
        return Err("deviation: part and other are the same part".into());
    }
    let (ma, _) = mesh_of(a)?;
    let (mb, _) = mesh_of(b)?;
    let bvh = Bvh::from_mesh(&mb.positions, &mb.indices);
    let signed = |p: V| -> Option<f64> {
        let (dist, q, t) = bvh.nearest(p)?;
        // Outside the other part (along its surface normal) is positive.
        let tri = bvh.triangle(t);
        let n = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
        Some(if dot(sub(p, q), n) < 0.0 { -dist } else { dist })
    };
    // Vertices colour the overlay; triangle centres (weighted by area) give
    // the statistics, since a flat face's vertices all sit on its edges.
    let values: Vec<f32> = (0..ma.vertex_count())
        .map(|i| signed(ma.position(i)).unwrap_or(0.0) as f32)
        .collect();
    let (mut max, mut sum, mut sum2, mut wsum) = (0.0f64, 0.0, 0.0, 0.0);
    let mut at = [0.0; 3];
    let mut faces = Vec::new();
    for &(f, s, c) in &ma.face_ranges {
        if c == 0 {
            continue;
        }
        let idx = &ma.indices[s as usize..(s + c) as usize];
        let mut fm = idx
            .iter()
            .map(|&i| values[i as usize].abs() as f64)
            .fold(0.0, f64::max);
        for t in idx.as_chunks::<3>().0 {
            let (cen, _, area) = tri_info(&ma, t);
            let Some(d) = signed(cen) else { continue };
            let d = d.abs();
            fm = fm.max(d);
            if d > max {
                max = d;
                at = cen;
            }
            sum += d * area;
            sum2 += d * d * area;
            wsum += area;
        }
        faces.push(json!({ "ref": face_ref(a, f), "max_mm": r3(fm) }));
    }
    let wsum = wsum.max(1e-12);
    let mut bj = json!({ "id": a.id, "name": a.name, "faces": faces });
    if req.mesh {
        bj["mesh"] = mesh_json(a, &ma, &[("values", values)]);
    }
    Ok(json!({
        "ok": true,
        "kind": "deviation",
        "part": a.id,
        "other": b.id,
        "max_mm": r3(max),
        "at": at.map(r3),
        "mean_mm": r3(sum / wsum),
        "rms_mm": r3((sum2 / wsum).sqrt()),
        "bodies": [bj],
        "legend": { "unit": "mm", "sign": "positive outside the other part" },
        "note": "Distance from each point of the part to the other part's surface, on the display meshes (accurate to their chord tolerance).",
    }))
}

// ---------------------------------------------------------------- continuity

/// Position, tangency and curvature tolerances for G0, G1 and G2.
const GAP_TOL: f64 = 1e-3;
const ANGLE_TOL_DEG: f64 = 0.05;

/// Curvature combs on an edge (`edge`) or a face (`face`, `curves`
/// iso-curves each way, default 5), `samples` points along each (default
/// 64 on an edge, 48 on a face). Each comb: `points` and `dirs` (flat xyz),
/// `k` (1/mm; on a face the normal curvature along the iso-curve, convex
/// positive). `scale` suggests a tooth length per unit curvature: the
/// largest tooth is a fifth of the part's diagonal.
fn comb(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    use gc_occt::analysis::CombOf;
    let (bi, of, what) = match (req.edge.as_deref(), req.face.as_deref()) {
        (Some(e), _) => {
            let (bi, ei) = rg
                .find_edge(e)
                .ok_or_else(|| format!("edge `{e}` does not exist; find_edges lists the edges"))?;
            (bi, CombOf::Edge(ei), e)
        }
        (None, Some(f)) => {
            let (bi, fi) = rg
                .find_face(f)
                .ok_or_else(|| format!("face `{f}` does not exist; find_faces lists the faces"))?;
            let curves = req.curves.unwrap_or(5).clamp(1, 50);
            (bi, CombOf::Face { face: fi, curves }, f)
        }
        (None, None) => return Err("comb: give an edge or a face".into()),
    };
    let b = &rg.bodies[bi];
    let samples = req
        .samples
        .unwrap_or(if matches!(of, CombOf::Edge(_)) {
            64
        } else {
            48
        })
        .clamp(3, 2000);
    let combs = b
        .shape
        .curvature_comb(of, samples)
        .map_err(|e| e.to_string())?;
    let kmax = combs
        .iter()
        .flat_map(|c| c.k.iter())
        .fold(0.0f64, |m, k| m.max(k.abs()));
    let diag = b
        .shape
        .bounding_box_fast()
        .ok()
        .flatten()
        .map(|x| {
            (0..3)
                .map(|i| (x.max[i] - x.min[i]).powi(2))
                .sum::<f64>()
                .sqrt()
        })
        .unwrap_or(100.0);
    let flat = |v: &[[f64; 3]]| v.iter().flatten().copied().collect::<Vec<f64>>();
    let list: Vec<Value> = combs
        .iter()
        .map(|c| json!({ "points": flat(&c.points), "dirs": flat(&c.dirs), "k": c.k }))
        .collect();
    let (kmin_v, kmax_v) = combs
        .iter()
        .flat_map(|c| c.k.iter())
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &k| {
            (a.min(k), b.max(k))
        });
    Ok(json!({
        "ok": true,
        "kind": "comb",
        "of": what,
        "part": b.id,
        "combs": list,
        "k_min": if kmin_v.is_finite() { kmin_v } else { 0.0 },
        "k_max": if kmax_v.is_finite() { kmax_v } else { 0.0 },
        "scale": if kmax > 1e-12 { diag * 0.2 / kmax } else { 0.0 },
    }))
}

fn continuity(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let e = req
        .edge
        .as_deref()
        .ok_or("continuity: give the edge (find_edges lists them)")?;
    let (bi, ei) = rg
        .find_edge(e)
        .ok_or_else(|| format!("edge `{e}` does not exist; find_edges lists the edges"))?;
    let b = &rg.bodies[bi];
    let c = b
        .shape
        .edge_continuity(ei, req.samples.unwrap_or(16))
        .map_err(|err| err.to_string())?;
    let enames = edge_names(b);
    let eref = format!(
        "edge:{}",
        enames.get(ei as usize).cloned().unwrap_or_default()
    );
    let Some(fb) = c.face_b else {
        return Ok(
            json!({ "ok": true, "kind": "continuity", "edge": eref, "class": "free", "faces": [face_ref(b, c.face_a)],
            "note": "A free edge of a sheet: only one face meets here." }),
        );
    };
    let (mut gap, mut ang, mut jump) = (0.0f64, 0.0f64, 0.0f64);
    let (mut ka, mut kb) = (
        (f64::INFINITY, f64::NEG_INFINITY),
        (f64::INFINITY, f64::NEG_INFINITY),
    );
    for s in &c.samples {
        gap = gap.max(s.gap);
        ang = ang.max(s.angle_deg);
        jump = jump.max((s.curvature_a - s.curvature_b).abs());
        ka = (ka.0.min(s.curvature_a), ka.1.max(s.curvature_a));
        kb = (kb.0.min(s.curvature_b), kb.1.max(s.curvature_b));
    }
    let scale = ka.0.abs().max(ka.1.abs()).max(kb.0.abs()).max(kb.1.abs());
    let k_tol = 1e-3 * scale + 1e-6;
    let class = if c.seam || c.samples.is_empty() {
        "G2"
    } else if gap > GAP_TOL {
        "gap"
    } else if ang > ANGLE_TOL_DEG {
        "G0"
    } else if jump > k_tol {
        "G1"
    } else {
        "G2"
    };
    let radius = |k: (f64, f64)| -> Value {
        let m = k.0.abs().max(k.1.abs());
        if m < 1e-9 {
            Value::Null
        } else {
            json!(r6(1.0 / m))
        }
    };
    let meaning = match class {
        "gap" => "The faces do not meet: there is a gap along the edge.",
        "G0" => "Position only: the faces meet at an angle (a sharp edge).",
        "G1" => {
            "Tangent: the faces meet smoothly but the curvature jumps (zebra stripes kink here)."
        }
        _ => "Curvature continuous: zebra stripes flow straight across.",
    };
    Ok(json!({
        "ok": true,
        "kind": "continuity",
        "edge": eref,
        "faces": [face_ref(b, c.face_a), face_ref(b, fb)],
        "seam": c.seam,
        "class": class,
        "meaning": meaning,
        "max_gap_mm": r6(gap),
        "max_angle_deg": r6(ang),
        "max_curvature_jump": r6(jump),
        "curvature_a": [r6(ka.0), r6(ka.1)],
        "curvature_b": [r6(kb.0), r6(kb.1)],
        "radius_a_mm": radius(ka),
        "radius_b_mm": radius(kb),
        "samples": c.samples.len(),
        "tolerances": { "gap_mm": GAP_TOL, "angle_deg": ANGLE_TOL_DEG, "curvature_relative": 1e-3 },
    }))
}

// ---------------------------------------------------------------- verify_geometry

fn resolve_body<'a>(rg: &'a Regen, raw: &str) -> R<&'a Body> {
    let p = raw.strip_prefix("body:").unwrap_or(raw).trim();
    rg.bodies
        .iter()
        .find(|b| b.id == p)
        .or_else(|| rg.bodies.iter().find(|b| b.name.eq_ignore_ascii_case(p)))
        .ok_or_else(|| {
            format!(
                "no body `{p}`; bodies: {}",
                rg.bodies
                    .iter()
                    .map(|b| format!("{} ({})", b.name, b.id))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
}

fn verify_geometry(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let selected: Vec<&Body> = match req.bodies.as_deref() {
        Some(list) if !list.is_empty() => {
            let mut v = Vec::with_capacity(list.len());
            for name in list {
                v.push(resolve_body(rg, name)?);
            }
            v
        }
        _ => match req.part.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => vec![resolve_body(rg, p)?],
            None => rg.bodies.iter().collect(),
        },
    };

    let mut all_valid = true;
    let mut out = Vec::with_capacity(selected.len());
    for b in selected {
        let h = b.shape.health_check().map_err(|e| e.to_string())?;
        let mut warnings = Vec::new();
        if !h.valid {
            warnings.push(format!(
                "BRepCheck_Analyzer reported {} validity issue(s).",
                h.total_checker_issues.max(h.checker_issues.len() as u32)
            ));
        }
        if h.inverted_volume {
            warnings.push(format!(
                "Solid orientation is inverted (negative volume: {} mm³).",
                r6(h.volume_mm3)
            ));
        }
        if h.open_edges > 0 {
            warnings.push(format!(
                "{} open (free) edge(s) — geometry is not watertight.",
                h.open_edges
            ));
        }
        if h.non_manifold_edges > 0 {
            warnings.push(format!(
                "{} non-manifold edge(s) shared by more than 2 faces.",
                h.non_manifold_edges
            ));
        }
        let expects_solid = b.kind != BodyKind::Surface;
        if expects_solid && h.solids == 0 {
            warnings.push("Solid body contains no closed solid shell.".into());
        }
        if h.max_edge_tol_mm > 0.05 || h.max_vertex_tol_mm > 0.05 {
            warnings.push(format!(
                "Loose B-Rep tolerance (max edge {:.4} mm, max vertex {:.4} mm) may destabilize downstream booleans or fillets.",
                h.max_edge_tol_mm, h.max_vertex_tol_mm
            ));
        }

        let body_ok = h.valid
            && !h.inverted_volume
            && h.non_manifold_edges == 0
            && (!expects_solid || h.is_watertight);
        if !body_ok {
            all_valid = false;
        }

        let issues: Vec<Value> = h
            .checker_issues
            .iter()
            .map(|i| {
                json!({
                    "kind": i.kind,
                    "index": i.index,
                    "status": i.status,
                })
            })
            .collect();

        out.push(json!({
            "body_id": b.id,
            "name": b.name,
            "kind": match b.kind {
                BodyKind::Solid => "solid",
                BodyKind::Sheet => "sheet",
                BodyKind::Surface => "surface",
            },
            "valid": h.valid,
            "is_watertight": h.is_watertight,
            "inverted_volume": h.inverted_volume,
            "betti": h.betti,
            "volume_mm3": r6(h.volume_mm3),
            "area_mm2": r6(h.area_mm2),
            "max_edge_tol_mm": h.max_edge_tol_mm,
            "max_vertex_tol_mm": h.max_vertex_tol_mm,
            "open_edges": h.open_edges,
            "non_manifold_edges": h.non_manifold_edges,
            "solids": h.solids,
            "shells": h.shells,
            "faces": h.faces,
            "edges": h.edges,
            "vertices": h.vertices,
            "checker_issues": issues,
            "total_checker_issues": h.total_checker_issues,
            "warnings": warnings,
        }));
    }

    Ok(json!({
        "ok": true,
        "kind": "verify_geometry",
        "all_valid": all_valid,
        "bodies": out,
        "note": "Exact B-Rep validity (BRepCheck_Analyzer), watertightness, tolerances, and Betti numbers [beta0 components, beta1 through-holes/genus, beta2 enclosed cavities].",
    }))
}

// ---------------------------------------------------------------- exact B-Rep queries

fn select_bodies<'a>(
    rg: &'a Regen,
    list: Option<&[String]>,
    part: Option<&str>,
) -> R<Vec<&'a Body>> {
    match list {
        Some(names) if !names.is_empty() => {
            let mut out = Vec::new();
            let mut seen = std::collections::HashSet::new();
            for name in names {
                for b in bodies(rg, Some(name.as_str()))? {
                    if seen.insert(b.id.as_str()) {
                        out.push(b);
                    }
                }
            }
            Ok(out)
        }
        _ => bodies(rg, part),
    }
}

fn raycast(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let rays = req
        .rays
        .as_deref()
        .filter(|r| !r.is_empty())
        .ok_or("raycast: give at least one ray in `rays` ({ origin, direction })")?;
    if rays.len() > 10_000 {
        return Err("raycast: at most 10,000 rays per request".into());
    }
    let selected = select_bodies(rg, req.bodies.as_deref(), req.part.as_deref())?;
    let origins: Vec<V> = rays.iter().map(|r| r.origin).collect();
    let dirs: Vec<V> = rays
        .iter()
        .enumerate()
        .map(|(i, r)| {
            unit(r.direction).ok_or_else(|| format!("raycast: ray {i} direction vector is zero"))
        })
        .collect::<R<Vec<V>>>()?;

    struct MergedHit {
        t: f64,
        json: Value,
    }
    let mut per_ray: Vec<Vec<MergedHit>> = (0..rays.len()).map(|_| Vec::new()).collect();
    for b in &selected {
        let bhits = b
            .shape
            .raycast(&origins, &dirs)
            .map_err(|e| e.to_string())?;
        for (i, hits) in bhits.into_iter().enumerate() {
            for h in hits {
                per_ray[i].push(MergedHit {
                    t: h.t,
                    json: json!({
                        "body_id": b.id,
                        "body_name": b.name,
                        "face": face_ref(b, h.face_index),
                        "t_mm": r6(h.t),
                        "point": h.point.map(r6),
                        "normal": h.normal.map(r6),
                        "uv": [r6(h.u), r6(h.v)],
                    }),
                });
            }
        }
    }

    let mut ray_out = Vec::with_capacity(rays.len());
    for (i, mut hits) in per_ray.into_iter().enumerate() {
        hits.sort_by(|a, b| a.t.total_cmp(&b.t));
        let hit_vals: Vec<Value> = hits.into_iter().map(|h| h.json).collect();
        let nearest = hit_vals.first().cloned().unwrap_or(Value::Null);
        ray_out.push(json!({
            "index": i,
            "origin": origins[i].map(r6),
            "direction": dirs[i].map(r6),
            "hit_count": hit_vals.len(),
            "nearest": nearest,
            "hits": hit_vals,
        }));
    }

    Ok(json!({
        "ok": true,
        "kind": "raycast",
        "body_count": selected.len(),
        "rays": ray_out,
    }))
}

fn section_area(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let origin = req
        .origin
        .ok_or("section_area: give `origin` [x, y, z] on the cutting plane")?;
    let raw_normal = req
        .normal
        .ok_or("section_area: give `normal` [nx, ny, nz] for the cutting plane")?;
    let normal = unit(raw_normal).ok_or("section_area: `normal` vector is zero")?;
    let selected = select_bodies(rg, req.bodies.as_deref(), req.part.as_deref())?;

    if let Some(sw) = &req.sweep {
        if sw.steps < 1 || sw.steps > 500 {
            return Err("section_area: sweep.steps must be between 1 and 500".into());
        }
        let mut stations = Vec::with_capacity(sw.steps as usize);
        let mut min_a = f64::INFINITY;
        let mut max_a = 0.0f64;
        let mut sum_a = 0.0f64;
        for k in 0..sw.steps {
            let frac = if sw.steps == 1 {
                0.0
            } else {
                k as f64 / (sw.steps - 1) as f64
            };
            let pos = [
                origin[0] + (sw.end_origin[0] - origin[0]) * frac,
                origin[1] + (sw.end_origin[1] - origin[1]) * frac,
                origin[2] + (sw.end_origin[2] - origin[2]) * frac,
            ];
            let dist = len(sub(pos, origin));
            let mut total = 0.0;
            let mut per_body = Vec::with_capacity(selected.len());
            for b in &selected {
                let a = b
                    .shape
                    .section_area(pos, normal)
                    .map_err(|e| e.to_string())?;
                total += a;
                per_body.push(json!({ "id": b.id, "name": b.name, "area_mm2": r6(a) }));
            }
            min_a = min_a.min(total);
            max_a = max_a.max(total);
            sum_a += total;
            stations.push(json!({
                "step": k,
                "fraction": r6(frac),
                "distance_mm": r6(dist),
                "origin": pos.map(r6),
                "total_area_mm2": r6(total),
                "bodies": per_body,
            }));
        }
        let mean_a = sum_a / sw.steps as f64;
        return Ok(json!({
            "ok": true,
            "kind": "section_area",
            "origin": origin.map(r6),
            "end_origin": sw.end_origin.map(r6),
            "normal": normal.map(r6),
            "steps": sw.steps,
            "summary": {
                "min_area_mm2": r6(if min_a.is_finite() { min_a } else { 0.0 }),
                "max_area_mm2": r6(max_a),
                "mean_area_mm2": r6(mean_a),
            },
            "stations": stations,
        }));
    }

    let mut total = 0.0;
    let mut per_body = Vec::with_capacity(selected.len());
    for b in &selected {
        let a = b
            .shape
            .section_area(origin, normal)
            .map_err(|e| e.to_string())?;
        total += a;
        per_body.push(json!({ "id": b.id, "name": b.name, "area_mm2": r6(a) }));
    }
    Ok(json!({
        "ok": true,
        "kind": "section_area",
        "origin": origin.map(r6),
        "normal": normal.map(r6),
        "total_area_mm2": r6(total),
        "bodies": per_body,
    }))
}

fn boundary_normals(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let points = req
        .points
        .as_deref()
        .filter(|p| !p.is_empty())
        .ok_or("boundary_normals: give at least one point in `points` ([[x, y, z], ...])")?;
    if points.len() > 10_000 {
        return Err("boundary_normals: at most 10,000 points per request".into());
    }
    let tol = req.tolerance_mm.unwrap_or(1e-3);
    if !(tol > 0.0) || !tol.is_finite() {
        return Err("boundary_normals: tolerance_mm must be finite and > 0".into());
    }
    let selected = select_bodies(rg, req.bodies.as_deref(), req.part.as_deref())?;

    // cos(0.5 deg) for deduplicating smooth normals across bodies/seams.
    const SMOOTH_COS: f64 = 0.9999619230641713;
    let mut min_dists = vec![f64::INFINITY; points.len()];
    let mut all_normals: Vec<Vec<V>> = vec![Vec::new(); points.len()];
    let mut all_faces: Vec<Vec<String>> = vec![Vec::new(); points.len()];
    let mut all_bodies: Vec<Vec<String>> = vec![Vec::new(); points.len()];

    for b in &selected {
        let res = b
            .shape
            .boundary_normals(points, tol)
            .map_err(|e| e.to_string())?;
        for (i, r) in res.into_iter().enumerate() {
            if r.distance_mm < min_dists[i] {
                min_dists[i] = r.distance_mm;
            }
            if r.on_boundary {
                if !all_bodies[i].contains(&b.id) {
                    all_bodies[i].push(b.id.clone());
                }
                for fi in r.face_indices {
                    all_faces[i].push(face_ref(b, fi));
                }
                for n in r.normals {
                    let dup = all_normals[i].iter().any(|prev| dot(*prev, n) >= SMOOTH_COS);
                    if !dup {
                        all_normals[i].push(n);
                    }
                }
            }
        }
    }

    let out: Vec<Value> = (0..points.len())
        .map(|i| {
            let on_boundary = !all_faces[i].is_empty();
            let is_crease = all_normals[i].len() > 1;
            json!({
                "index": i,
                "point": points[i].map(r6),
                "on_boundary": on_boundary,
                "is_crease": is_crease,
                "distance_mm": if min_dists[i].is_finite() { json!(r6(min_dists[i])) } else { Value::Null },
                "normals": all_normals[i].iter().map(|n| n.map(r6)).collect::<Vec<_>>(),
                "faces": all_faces[i],
                "bodies": all_bodies[i],
            })
        })
        .collect();

    Ok(json!({
        "ok": true,
        "kind": "boundary_normals",
        "tolerance_mm": tol,
        "points": out,
    }))
}

fn exact_interference(rg: &Regen, req: &AnalysisRequest) -> R<Value> {
    let pairs: Vec<(&Body, &Body)> = match (
        req.body_a.as_deref().filter(|s| !s.is_empty()),
        req.body_b.as_deref().filter(|s| !s.is_empty()),
    ) {
        (Some(ka), Some(kb)) => {
            let a = *bodies(rg, Some(ka))?
                .first()
                .ok_or("exact_interference: body_a not found")?;
            let b = *bodies(rg, Some(kb))?
                .first()
                .ok_or("exact_interference: body_b not found")?;
            if a.id == b.id {
                return Err("exact_interference: body_a and body_b are the same body".into());
            }
            vec![(a, b)]
        }
        (Some(k), None) | (None, Some(k)) => {
            let a = *bodies(rg, Some(k))?
                .first()
                .ok_or("exact_interference: body not found")?;
            rg.bodies
                .iter()
                .filter(|b| b.kind == BodyKind::Solid && b.id != a.id)
                .map(|b| (a, b))
                .collect()
        }
        (None, None) => {
            let solids: Vec<&Body> = rg
                .bodies
                .iter()
                .filter(|b| b.kind == BodyKind::Solid)
                .collect();
            let mut p = Vec::new();
            for i in 0..solids.len() {
                for j in (i + 1)..solids.len() {
                    p.push((solids[i], solids[j]));
                }
            }
            p
        }
    };

    if pairs.is_empty() {
        return Ok(json!({
            "ok": true,
            "kind": "exact_interference",
            "summary": {
                "pairs_checked": 0,
                "overlapping": 0,
                "touching": 0,
                "separate": 0,
                "total_overlap_volume_mm3": 0.0,
                "min_clearance_gap_mm": Value::Null,
            },
            "pairs": [],
            "note": "Need at least two solid bodies in the Component to check interference.",
        }));
    }

    let mut overlapping = 0usize;
    let mut touching = 0usize;
    let mut separate = 0usize;
    let mut total_vol = 0.0f64;
    let mut min_gap = f64::INFINITY;
    let mut out_pairs = Vec::with_capacity(pairs.len());

    for (a, b) in pairs {
        let r = a
            .shape
            .exact_interference(&b.shape)
            .map_err(|e| e.to_string())?;
        match r.status {
            gc_occt::InterferenceStatus::Overlapping => overlapping += 1,
            gc_occt::InterferenceStatus::Touching => touching += 1,
            gc_occt::InterferenceStatus::Separate => separate += 1,
        }
        total_vol += r.overlap_volume_mm3;
        min_gap = min_gap.min(r.clearance_gap_mm);
        out_pairs.push(json!({
            "body_a": { "id": a.id, "name": a.name },
            "body_b": { "id": b.id, "name": b.name },
            "status": r.status.as_str(),
            "overlap_volume_mm3": r6(r.overlap_volume_mm3),
            "clearance_gap_mm": r6(r.clearance_gap_mm),
        }));
    }

    Ok(json!({
        "ok": true,
        "kind": "exact_interference",
        "summary": {
            "pairs_checked": out_pairs.len(),
            "overlapping": overlapping,
            "touching": touching,
            "separate": separate,
            "total_overlap_volume_mm3": r6(total_vol),
            "min_clearance_gap_mm": if min_gap.is_finite() { json!(r6(min_gap)) } else { Value::Null },
        },
        "pairs": out_pairs,
    }))
}
