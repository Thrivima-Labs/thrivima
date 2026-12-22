//! Structural analysis of a rebuilt Component's part (gc-fea), set up from
//! the tab's `fea` collection: a `study` entry (part, material, print
//! settings, element size) and one entry per fixture and load, each picking
//! faces by reference as features do. Nothing here changes the document.
//!
//! The volume mesh comes from the solid itself: grid points are classified
//! by OCCT's `BRepClass3d_SolidClassifier`, and boundary nodes are fitted to
//! the kernel's display tessellation (which also carries the face each
//! surface point belongs to). Results are kept for the last few set-ups, so
//! results, fields and the orientation study reuse one solve; the field is
//! sent as base64 f32 arrays under a content hash a client can quote back.

use super::analysis::{b64_f32, b64_u32, direction, face_ref, mesh_of};
use super::{Body, BodyKind, Regen, R};
use gc_fea::linalg::{add, cross, norm, scale, sub, unit, V3};
use gc_fea::material::{self, Overrides, PrintSettings};
use gc_fea::mesh::{Domain, MeshOptions, Nearest};
use gc_fea::print::{self, Candidate};
use gc_fea::run::{DisplayFields, Run};
use gc_fea::solve::{Fixture, Load, SolveOptions, Study};
use gc_fea::trisoup::TriSoup;
use gc_fea::trust::{self, Trust};
use gc_fea::FeaError;
use gc_occt::analysis::AnalysisMesh;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Lets the server stop a run nobody is waiting for any more.
pub use gc_fea::cancel;

/// The tab collection the set-up lives in.
pub const COLLECTION: &str = "fea";
/// Wall-clock budget for one request's FEA work (the server's cap is 60 s).
pub const BUDGET: Duration = Duration::from_secs(55);
/// Tetrahedra an automatic element size aims for (about a second's solve).
pub const AUTO_TETS: usize = 40_000;

#[derive(Debug, Clone, Deserialize, Default)]
pub struct FeaRequest {
    /// `run` (solve or reuse, summary and optionally the field), `check`
    /// (resolve the set-up, no solve), `orientation` (the print-orientation
    /// study), `materials` (the library), `propose` (fixtures and loads read
    /// off the geometry) or `repair` (faces the set-up lost, with the closest
    /// face there is now).
    pub action: String,
    /// Element size for this request, mm (else the study's, else automatic).
    #[serde(default)]
    pub element_size: Option<f64>,
    /// Send the field (overlay mesh and per-vertex values).
    #[serde(default)]
    pub mesh: bool,
    /// The field hash the client already holds: the arrays are not re-sent.
    #[serde(default)]
    pub known: Option<String>,
    /// Orientation candidates beyond the default 90° steps: `{about: "x", deg: 90}`, `{up: [x, y, z]}` or `"+y"`.
    #[serde(default)]
    pub candidates: Option<Vec<Value>>,
    /// Orientation: re-solve the best candidate to measure the stiffness effect (default true).
    #[serde(default)]
    pub verify: Option<bool>,
    /// `propose`: which way the load pushes (default "-z", a hanging or resting weight).
    #[serde(default)]
    pub direction: Option<Value>,
    /// `propose`: the part, when the Component has several.
    #[serde(default)]
    pub part: Option<String>,
}

// ---------------------------------------------------------------- set-up

struct Parsed {
    body: usize,
    study: Study,
    element_size: Option<f64>,
    print: PrintSettings,
    echo: Vec<Value>,
}

pub(super) fn study_entry(setup: &Map<String, Value>) -> Option<&Value> {
    setup
        .get("study")
        .or_else(|| setup.values().find(|v| v["kind"] == "study"))
}

pub(super) fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

pub(super) fn label(id: &str, v: &Value, fallback: &str) -> String {
    v["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{fallback} {id}"))
}

pub(super) fn body_named(rg: &Regen, part: &str) -> R<usize> {
    let p = part.strip_prefix("body:").unwrap_or(part);
    rg.bodies
        .iter()
        .position(|b| b.id == p)
        .or_else(|| {
            rg.bodies
                .iter()
                .position(|b| b.name.eq_ignore_ascii_case(p))
        })
        .ok_or_else(|| format!("no part `{part}`; parts: {}", parts_list(rg)))
}

pub(super) fn parts_list(rg: &Regen) -> String {
    rg.bodies
        .iter()
        .filter(|b| b.kind == BodyKind::Solid)
        .map(|b| format!("{} ({})", b.name, b.id))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Face refs → (body, face indices), all on one body.
fn faces_of(
    rg: &Regen,
    what: &str,
    refs: &[String],
    anchors: &Value,
    body: &mut Option<usize>,
) -> R<Vec<u32>> {
    if refs.is_empty() {
        return Err(format!(
            "{what} has no faces: give face refs from find_faces"
        ));
    }
    let mut out = Vec::new();
    for r in refs {
        let (bi, fi) = rg.find_face(r).ok_or_else(|| {
            let found = super::fea_setup::suggest(rg, *body, r, anchors)
                .map(|s| format!("; the closest match now is `{}` ({})", s.face, s.why))
                .unwrap_or_else(|| "; pick the face again".into());
            format!("{what}: no face `{r}` in this Component any more (it may have changed){found}")
        })?;
        if rg.bodies[bi].kind != BodyKind::Solid {
            return Err(format!(
                "{what}: `{r}` is on {}, which is not a solid part",
                rg.bodies[bi].name
            ));
        }
        match body {
            Some(b) if *b != bi => {
                return Err(format!(
                    "{what}: `{r}` is on {}, but the study analyses {}; one part at a time (no contact between parts)",
                    rg.bodies[bi].name, rg.bodies[*b].name
                ))
            }
            _ => *body = Some(bi),
        }
        out.push(fi);
    }
    Ok(out)
}

fn axis_or_ref(rg: &Regen, v: &Value) -> R<V3> {
    if let Value::String(s) = v {
        if let Ok(d) = material::parse_up(v) {
            return Ok(d);
        }
        return direction(rg, Some(&Value::String(s.clone())), false).map(|d| d.0);
    }
    if v.is_array() {
        return material::parse_up(v);
    }
    Err(format!(
        "direction: expected \"-z\", a face/plane ref or [x, y, z], got {v}"
    ))
}

/// Σ outward area vectors of the faces' display triangles.
fn area_vector(m: &AnalysisMesh, faces: &[u32]) -> (V3, f64) {
    let mut a = [0.0; 3];
    let mut area = 0.0;
    for &(f, s, c) in &m.face_ranges {
        if !faces.contains(&f) {
            continue;
        }
        for t in m.indices[s as usize..(s + c) as usize]
            .as_chunks::<3>()
            .0
            .iter()
        {
            let (p, q, r) = (
                m.position(t[0] as usize),
                m.position(t[1] as usize),
                m.position(t[2] as usize),
            );
            let n = scale(cross(sub(q, p), sub(r, p)), 0.5);
            a = add(a, n);
            area += norm(n);
        }
    }
    (a, area)
}

pub(super) fn num(v: &Value, key: &str) -> R<Option<f64>> {
    match &v[key] {
        Value::Null => Ok(None),
        x => x
            .as_f64()
            .filter(|f| f.is_finite())
            .map(Some)
            .ok_or_else(|| format!("{key} must be a number, got {x}")),
    }
}

/// The analysis set-up a tab's `fea` collection describes: the body index,
/// the gc-fea study (fixtures and loads on face indices of that body) and
/// the element size it asks for. Shape studies build theirs through this, so
/// a study and `POST …/fea` read fixtures and loads the same way.
pub fn study_from_setup(
    rg: &Regen,
    setup: &Map<String, Value>,
) -> R<(usize, Study, Option<f64>, Vec<Value>)> {
    let mut meshes = MeshCache::default();
    let p = parse(rg, setup, &mut meshes)?;
    Ok((p.body, p.study, p.element_size, p.echo))
}

fn parse(rg: &Regen, setup: &Map<String, Value>, meshes: &mut MeshCache) -> R<Parsed> {
    let st = study_entry(setup)
        .ok_or("no study yet: set a material first (fea_material, e.g. material \"petg\")")?;
    let mkey = st["material"].as_str().ok_or("the study has no material: set one with fea_material (pla, petg, abs, asa, pa, resin, al6061, steel1018)")?;
    let overrides: Overrides = match &st["overrides"] {
        Value::Null => Overrides::default(),
        v => serde_json::from_value(v.clone()).map_err(|e| format!("material overrides: {e}"))?,
    };
    let mat = material::resolve(mkey, &overrides)?;
    let print: PrintSettings = match &st["print"] {
        Value::Null => PrintSettings::default(),
        v => serde_json::from_value(v.clone()).map_err(|e| format!("print settings: {e}"))?,
    };
    let up = material::parse_up(&print.up)?;
    let infill = print.infill_model()?;
    let element_size = num(st, "element_size")?;
    let mut body = match st["part"].as_str() {
        Some(p) if !p.is_empty() => Some(body_named(rg, p)?),
        _ => None,
    };
    let mut fixtures = Vec::new();
    let mut loads_raw = Vec::new();
    let mut echo = Vec::new();
    for (id, v) in setup {
        match v["kind"].as_str() {
            Some("fixture") => {
                let name = label(id, v, "Fixture");
                let faces = faces_of(
                    rg,
                    &format!("fixture `{name}`"),
                    &strings(&v["faces"]),
                    &v["anchors"],
                    &mut body,
                )?;
                let fix = strings(&v["fix"]);
                let mut dofs = [fix.is_empty(); 3];
                for f in &fix {
                    match f.trim().to_ascii_lowercase().as_str() {
                        "x" => dofs[0] = true,
                        "y" => dofs[1] = true,
                        "z" => dofs[2] = true,
                        "all" => dofs = [true; 3],
                        other => {
                            return Err(format!(
                                "fixture `{name}`: fix `{other}`: use x, y, z or all"
                            ))
                        }
                    }
                }
                let holds: Vec<&str> = ["x", "y", "z"]
                    .iter()
                    .zip(dofs)
                    .filter(|(_, d)| *d)
                    .map(|(a, _)| *a)
                    .collect();
                echo.push(json!({ "id": id, "kind": "fixture", "name": name, "faces": strings(&v["faces"]), "holds": holds }));
                fixtures.push(Fixture {
                    label: name,
                    faces,
                    dofs,
                });
            }
            Some("load") => loads_raw.push((id.clone(), v.clone())),
            Some("study") | None => {}
            Some(other) => return Err(format!("unknown FEA entry kind `{other}` ({id})")),
        }
    }
    // Loads need the body (for "into the face"), so they come second.
    let mut pending = Vec::new();
    for (id, v) in &loads_raw {
        let name = label(id, v, "Load");
        let ty = v["type"].as_str().unwrap_or("force");
        let faces = match ty {
            "force" | "pressure" => Some(faces_of(
                rg,
                &format!("load `{name}`"),
                &strings(&v["faces"]),
                &v["anchors"],
                &mut body,
            )?),
            _ => None,
        };
        pending.push((id.clone(), v.clone(), name, ty.to_string(), faces));
    }
    let body = match body {
        Some(b) => b,
        None => {
            let solids: Vec<usize> = (0..rg.bodies.len())
                .filter(|&i| rg.bodies[i].kind == BodyKind::Solid)
                .collect();
            match solids.as_slice() {
                [one] => *one,
                [] => return Err("there is no solid part to analyse".into()),
                _ => return Err(format!("which part? This Component has several: {}. Name one in the study (fea_material part) or fix a face on it", parts_list(rg))),
            }
        }
    };
    let mut loads = Vec::new();
    for (id, v, name, ty, faces) in pending {
        let load = match ty.as_str() {
            "force" => {
                let faces = faces.unwrap_or_default();
                let mag = num(&v, "force_n")?.ok_or_else(|| format!("load `{name}`: force_n (N) is required"))?;
                if !(mag > 0.0 && mag < 1e9) {
                    return Err(format!("load `{name}`: force_n {mag} must be a positive number of newtons"));
                }
                let dir = match &v["direction"] {
                    Value::Null => {
                        let m = meshes.get(&rg.bodies[body])?;
                        let (a, _) = area_vector(m, &faces);
                        unit(scale(a, -1.0)).ok_or_else(|| format!("load `{name}`: its faces face every way (a full cylinder?), so \"into the face\" has no direction: give direction, e.g. \"-z\""))?
                    }
                    d => unit(axis_or_ref(rg, d).map_err(|e| format!("load `{name}`: {e}"))?).ok_or_else(|| format!("load `{name}`: zero direction"))?,
                };
                let force = scale(dir, mag);
                echo.push(json!({ "id": id, "kind": "load", "type": "force", "name": name, "faces": strings(&v["faces"]), "force_n": mag, "direction": dir.map(|x| (x * 1e4).round() / 1e4) }));
                Load::Force { label: name, faces, force }
            }
            "pressure" => {
                let mpa = num(&v, "mpa")?.ok_or_else(|| format!("load `{name}`: mpa is required (1 MPa = 1 N/mm²; 0.1 MPa = 1 bar)"))?;
                if mpa.abs() >= 1e5 {
                    return Err(format!("load `{name}`: {mpa} MPa is out of range"));
                }
                echo.push(json!({ "id": id, "kind": "load", "type": "pressure", "name": name, "faces": strings(&v["faces"]), "mpa": mpa }));
                Load::Pressure { label: name, faces: faces.unwrap_or_default(), mpa }
            }
            "gravity" => {
                let g = num(&v, "g_m_s2")?.unwrap_or(9.80665);
                let dir = match &v["direction"] {
                    Value::Null => [0.0, 0.0, -1.0],
                    d => unit(axis_or_ref(rg, d).map_err(|e| format!("load `{name}`: {e}"))?).ok_or("gravity: zero direction")?,
                };
                echo.push(json!({ "id": id, "kind": "load", "type": "gravity", "name": name, "g_m_s2": g, "direction": dir }));
                Load::Gravity { label: name, accel: scale(dir, g * 1000.0) }
            }
            "acceleration" => {
                let a = &v["vector_m_s2"];
                let xs: Vec<f64> = a.as_array().map(|x| x.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
                if xs.len() != 3 {
                    return Err(format!("load `{name}`: vector_m_s2 must be [x, y, z] in m/s²"));
                }
                echo.push(json!({ "id": id, "kind": "load", "type": "acceleration", "name": name, "vector_m_s2": xs }));
                Load::Acceleration { label: name, accel: [xs[0] * 1000.0, xs[1] * 1000.0, xs[2] * 1000.0] }
            }
            other => return Err(format!("load `{name}`: unknown type `{other}`: use force, pressure, gravity or acceleration")),
        };
        loads.push(load);
    }
    Ok(Parsed {
        body,
        study: Study {
            material: mat,
            up,
            infill,
            fixtures,
            loads,
        },
        element_size,
        print,
        echo,
    })
}

// ---------------------------------------------------------------- the solid as a gc-fea domain

/// Display meshes per body, made once per request.
#[derive(Default)]
struct MeshCache {
    meshes: Vec<(String, AnalysisMesh)>,
}

impl MeshCache {
    fn get(&mut self, b: &Body) -> R<&AnalysisMesh> {
        if let Some(i) = self.meshes.iter().position(|(id, _)| *id == b.id) {
            return Ok(&self.meshes[i].1);
        }
        let (m, _) = mesh_of(b)?;
        self.meshes.push((b.id.clone(), m));
        Ok(&self.meshes.last().expect("pushed").1)
    }
}

pub(crate) struct BodyDomain<'a> {
    shape: &'a gc_occt::Shape,
    /// Classify against the tessellation (ray parity) instead of OCCT's
    /// solid classifier: for free-form (refitted B-spline) faces, where the
    /// classifier costs tens of milliseconds a point.
    parity: Option<gc_fea::trisoup::Parity>,
    soup: TriSoup,
    lo: V3,
    hi: V3,
    volume: f64,
    deadline: Instant,
}

impl<'a> BodyDomain<'a> {
    pub(crate) fn new(
        shape: &'a gc_occt::Shape,
        m: &AnalysisMesh,
        deadline: Instant,
    ) -> BodyDomain<'a> {
        let mut face_of_tri = vec![0u32; m.indices.len() / 3];
        for &(f, s, c) in &m.face_ranges {
            for t in (s / 3)..((s + c) / 3) {
                face_of_tri[t as usize] = f;
            }
        }
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for i in 0..m.vertex_count() {
            let p = m.position(i);
            for a in 0..3 {
                lo[a] = lo[a].min(p[a]);
                hi[a] = hi[a].max(p[a]);
            }
        }
        // Divergence theorem over the closed tessellation.
        let mut volume = 0.0;
        for t in m.indices.as_chunks::<3>().0.iter() {
            let (p, q, r) = (
                m.position(t[0] as usize),
                m.position(t[1] as usize),
                m.position(t[2] as usize),
            );
            volume += gc_fea::linalg::dot(p, cross(q, r)) / 6.0;
        }
        BodyDomain {
            shape,
            parity: None,
            soup: TriSoup::new(&m.positions, &m.indices, &face_of_tri),
            lo,
            hi,
            volume: volume.abs(),
            deadline,
        }
    }
}

impl<'a> BodyDomain<'a> {
    /// Classify grid points by ray parity on the tessellation `m`.
    pub(crate) fn with_parity(mut self, m: &AnalysisMesh) -> BodyDomain<'a> {
        self.parity = Some(gc_fea::trisoup::Parity::new(&m.positions, &m.indices));
        self
    }
    pub(crate) fn uses_parity(&self) -> bool {
        self.parity.is_some()
    }
}

/// A solid with free-form faces (B-spline, Bézier, offset or other): OCCT's
/// point classifier is slow on them, so the mesher classifies by parity.
pub(crate) fn freeform(shape: &gc_occt::Shape) -> bool {
    use gc_occt::SurfaceType::*;
    shape
        .faces()
        .map(|fs| {
            fs.iter()
                .any(|f| !matches!(f.surface, Plane | Cylinder | Cone | Sphere | Torus))
        })
        .unwrap_or(false)
}

impl Domain for BodyDomain<'_> {
    fn bounds(&self) -> (V3, V3) {
        (self.lo, self.hi)
    }
    fn classify(&self, pts: &[V3]) -> Result<Vec<bool>, FeaError> {
        if let Some(p) = &self.parity {
            return Ok(pts.iter().map(|&x| p.inside(x)).collect());
        }
        let mut out = Vec::with_capacity(pts.len());
        for chunk in pts.chunks(20_000) {
            if cancel::cancelled() {
                return Err(FeaError::Cancelled);
            }
            if Instant::now() > self.deadline {
                return Err(FeaError::Timeout {
                    phase: "classifying grid points against the solid".into(),
                });
            }
            let c = self
                .shape
                .classify_points(chunk)
                .map_err(|e| FeaError::Kernel(e.to_string()))?;
            out.extend(c.into_iter().map(|s| s >= 0));
        }
        Ok(out)
    }
    fn nearest(&self, p: V3) -> Option<Nearest> {
        self.soup.nearest(p)
    }
    fn volume(&self) -> Option<f64> {
        Some(self.volume)
    }
}

/// Most triangles the coloured overlay may have.
const OVERLAY_MAX_TRIS: usize = 300_000;

/// The display mesh subdivided so no triangle edge is much longer than an
/// element: a planar face tessellates to two triangles, which could not show
/// a stress gradient. Each triangle is split uniformly into n² (n from its
/// longest edge); positions and normals are interpolated. Neighbouring
/// triangles may split differently, which leaves T-junctions on straight
/// edges (no gaps; colours meet within a sub-triangle).
fn refine_overlay(m: &AnalysisMesh, h: f64) -> AnalysisMesh {
    let tri_n = |t: &[u32]| -> usize {
        let p = [
            m.position(t[0] as usize),
            m.position(t[1] as usize),
            m.position(t[2] as usize),
        ];
        let e = norm(sub(p[1], p[0]))
            .max(norm(sub(p[2], p[1])))
            .max(norm(sub(p[0], p[2])));
        ((e / h).ceil() as usize).clamp(1, 64)
    };
    let mut total: usize = m
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| tri_n(t).pow(2))
        .sum();
    let mut hh = h;
    while total > OVERLAY_MAX_TRIS && hh < 1e6 {
        hh *= 1.5;
        total = m
            .indices
            .as_chunks::<3>()
            .0
            .iter()
            .map(|t| {
                let p = [
                    m.position(t[0] as usize),
                    m.position(t[1] as usize),
                    m.position(t[2] as usize),
                ];
                let e = norm(sub(p[1], p[0]))
                    .max(norm(sub(p[2], p[1])))
                    .max(norm(sub(p[0], p[2])));
                ((e / hh).ceil() as usize).clamp(1, 64).pow(2)
            })
            .sum();
    }
    let h = hh;
    let tri_n = |t: &[u32]| -> usize {
        let p = [
            m.position(t[0] as usize),
            m.position(t[1] as usize),
            m.position(t[2] as usize),
        ];
        let e = norm(sub(p[1], p[0]))
            .max(norm(sub(p[2], p[1])))
            .max(norm(sub(p[0], p[2])));
        ((e / h).ceil() as usize).clamp(1, 64)
    };
    let mut out = AnalysisMesh::default();
    for &(f, s, c) in &m.face_ranges {
        let start = out.indices.len() as u32;
        for t in m.indices[s as usize..(s + c) as usize]
            .as_chunks::<3>()
            .0
            .iter()
        {
            let n = tri_n(t);
            let base = (out.positions.len() / 3) as u32;
            let p = [
                m.position(t[0] as usize),
                m.position(t[1] as usize),
                m.position(t[2] as usize),
            ];
            let q = [
                m.normal(t[0] as usize),
                m.normal(t[1] as usize),
                m.normal(t[2] as usize),
            ];
            // Vertices row by row: (i, j) with i + j ≤ n, weights (n−i−j, i, j)/n.
            let mut id = vec![0u32; (n + 1) * (n + 2) / 2];
            let mut k = 0u32;
            for j in 0..=n {
                for i in 0..=(n - j) {
                    let w = [
                        (n - i - j) as f64 / n as f64,
                        i as f64 / n as f64,
                        j as f64 / n as f64,
                    ];
                    out.positions.extend(
                        (0..3).map(|a| (w[0] * p[0][a] + w[1] * p[1][a] + w[2] * p[2][a]) as f32),
                    );
                    let nn =
                        unit([0, 1, 2].map(|a| w[0] * q[0][a] + w[1] * q[1][a] + w[2] * q[2][a]))
                            .unwrap_or(q[0]);
                    out.normals.extend(nn.map(|x| x as f32));
                    let row = j * (2 * n + 3 - j) / 2;
                    id[row + i] = base + k;
                    k += 1;
                }
            }
            let at = |i: usize, j: usize| id[j * (2 * n + 3 - j) / 2 + i];
            for j in 0..n {
                for i in 0..(n - j) {
                    out.indices.extend([at(i, j), at(i + 1, j), at(i, j + 1)]);
                    if i + j + 1 < n {
                        out.indices
                            .extend([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
                    }
                }
            }
        }
        out.face_ranges
            .push((f, start, out.indices.len() as u32 - start));
    }
    out
}

// ---------------------------------------------------------------- runs, kept

pub struct Kept {
    key: String,
    body_id: String,
    body_name: String,
    element_size: f64,
    auto_size: bool,
    run: Run,
    overlay: AnalysisMesh,
    face_refs: Vec<Value>,
    fields: DisplayFields,
    field_hash: String,
    echo: Vec<Value>,
    print: PrintSettings,
    solved_ms: f64,
    trust: Trust,
    /// How grid points were classified against the solid.
    classifier: &'static str,
}

static KEPT: Mutex<Vec<Arc<Kept>>> = Mutex::new(Vec::new());
const KEEP: usize = 3;

fn hex16(h: &blake3::Hash) -> String {
    h.to_hex()[..16].to_string()
}

fn hash_f32s(h: &mut blake3::Hasher, v: &[f32]) {
    for x in v {
        h.update(&x.to_le_bytes());
    }
}

fn solve_kept(
    rg: &Regen,
    req: &FeaRequest,
    setup: &Map<String, Value>,
    deadline: Instant,
) -> R<(Arc<Kept>, bool)> {
    let mut meshes = MeshCache::default();
    let p = parse(rg, setup, &mut meshes)?;
    let body = &rg.bodies[p.body];
    let overlay = meshes.get(body)?.clone();
    let mut h = blake3::Hasher::new();
    h.update(serde_json::to_string(setup).unwrap_or_default().as_bytes());
    h.update(body.id.as_bytes());
    h.update(&req.element_size.unwrap_or(-1.0).to_le_bytes());
    hash_f32s(&mut h, &overlay.positions);
    for i in &overlay.indices {
        h.update(&i.to_le_bytes());
    }
    let key = hex16(&h.finalize());
    if let Some(k) = KEPT
        .lock()
        .map_err(|e| e.to_string())?
        .iter()
        .find(|k| k.key == key)
    {
        return Ok((k.clone(), true));
    }
    let t0 = Instant::now();
    let mut domain = BodyDomain::new(&body.shape, &overlay, deadline);
    if freeform(&body.shape) {
        domain = domain.with_parity(&overlay);
    }
    let mut mo = MeshOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let classifier = if domain.uses_parity() {
        "ray parity on the solid's tessellation (it has free-form faces, where OCCT's classifier costs tens of ms a point)"
    } else {
        "OCCT BRepClass3d_SolidClassifier"
    };
    let (run, size, auto_size) = match req.element_size.or(p.element_size) {
        Some(s) => {
            mo.element_size = s;
            let r = gc_fea::run::run(&domain, p.study, &mo, &so).map_err(|e| e.to_string())?;
            (r, s, false)
        }
        None => {
            let s = gc_fea::mesh::size_for(&domain, AUTO_TETS);
            let (r, s) =
                trust::run_auto(&domain, &p.study, s, &mo, &so).map_err(|e| e.to_string())?;
            (r, s, true)
        }
    };
    mo.element_size = size;
    let compared = trust::compare(&domain, &run, &mo, &so).map_err(|e| e.to_string())?;
    let judged = trust::judge(&run, compared);
    let overlay = refine_overlay(&overlay, size);
    let fields = run
        .fields_on(&overlay.positions)
        .map_err(|e| e.to_string())?;
    let mut fh = blake3::Hasher::new();
    fh.update(key.as_bytes());
    for v in [
        &fields.von_mises,
        &fields.displacement_mag,
        &fields.safety_factor,
        &fields.sigma_layer,
        &fields.displacement,
    ] {
        hash_f32s(&mut fh, v);
    }
    let face_refs = overlay
        .face_ranges
        .iter()
        .filter(|r| r.2 > 0)
        .map(|&(f, s, c)| json!([face_ref(body, f), s, c]))
        .collect();
    let kept = Arc::new(Kept {
        key,
        body_id: body.id.clone(),
        body_name: body.name.clone(),
        element_size: size,
        auto_size,
        run,
        overlay,
        face_refs,
        fields,
        field_hash: hex16(&fh.finalize()),
        echo: p.echo,
        print: p.print,
        trust: judged,
        solved_ms: t0.elapsed().as_secs_f64() * 1e3,
        classifier,
    });
    let mut all = KEPT.lock().map_err(|e| e.to_string())?;
    all.insert(0, kept.clone());
    all.truncate(KEEP);
    Ok((kept, false))
}

fn legend_json(k: &Kept) -> R<Value> {
    use gc_fea::field::legend;
    let f = &k.fields;
    let l = |field: &str, label: &str, units: &str, v: &[f32], rev: bool| {
        legend(field, label, units, v, rev).map_err(|e| e.to_string())
    };
    Ok(json!({
        "von_mises": l("von_mises", "von Mises stress", "MPa", &f.von_mises, false)?,
        "displacement": l("displacement", "Displacement", "mm", &f.displacement_mag, false)?,
        "safety_factor": l("safety_factor", "Safety factor", "", &f.safety_factor, true)?,
        "layer_stress": l("layer_stress", "Stress across layers", "MPa", &f.sigma_layer, false)?,
    }))
}

fn field_json(k: &Kept, known: Option<&str>) -> R<Value> {
    let m = &k.overlay;
    let f = &k.fields;
    let verts = m.vertex_count();
    let tris = m.indices.len() / 3;
    let (_, dmax) = k.run.max_deflection();
    let mut bl = [f64::INFINITY; 3];
    let mut bh = [f64::NEG_INFINITY; 3];
    for i in 0..verts {
        let p = m.position(i);
        for a in 0..3 {
            bl[a] = bl[a].min(p[a]);
            bh[a] = bh[a].max(p[a]);
        }
    }
    let diag = norm(sub(bh, bl));
    let default_scale = if dmax > 0.0 { 0.1 * diag / dmax } else { 1.0 };
    let deform = json!({ "bbox_diagonal_mm": diag, "max_displacement_mm": dmax, "default_scale": default_scale, "rule": "default scale shows the largest displacement as 10 % of the bounding-box diagonal" });
    let legends = legend_json(k)?;
    // Binary payload: positions, normals (3 f32), indices (u32), four scalar channels and the displacement (3 f32).
    let binary = (verts * 3 * 4) * 2 + m.indices.len() * 4 + verts * 4 * 4 + verts * 3 * 4;
    if known == Some(k.field_hash.as_str()) {
        return Ok(
            json!({ "hash": k.field_hash, "unchanged": true, "legends": legends, "deform": deform, "bytes": { "binary": 0, "base64": 0 } }),
        );
    }
    let out = json!({
        "hash": k.field_hash,
        "positions": b64_f32(&m.positions),
        "normals": b64_f32(&m.normals),
        "indices": b64_u32(&m.indices),
        "faces": k.face_refs,
        "channels": {
            "von_mises": b64_f32(&f.von_mises),
            "displacement": b64_f32(&f.displacement_mag),
            "safety_factor": b64_f32(&f.safety_factor),
            "layer_stress": b64_f32(&f.sigma_layer),
            "displacement_vector": b64_f32(&f.displacement),
        },
        "legends": legends,
        "deform": deform,
    });
    let b64 = binary.div_ceil(3) * 4;
    // What the same arrays would cost as JSON numbers (the format this replaces).
    let json_len = |v: &[f32]| serde_json::to_string(v).map(|s| s.len()).unwrap_or(0);
    let json_equivalent = json_len(&m.positions)
        + json_len(&m.normals)
        + serde_json::to_string(&m.indices)
            .map(|s| s.len())
            .unwrap_or(0)
        + [
            &f.von_mises,
            &f.displacement_mag,
            &f.safety_factor,
            &f.sigma_layer,
            &f.displacement,
        ]
        .iter()
        .map(|v| json_len(v))
        .sum::<usize>();
    let mut out = out;
    out["bytes"] = json!({
        "vertices": verts,
        "triangles": tris,
        "binary": binary,
        "base64": b64,
        "per_triangle": (b64 as f64 / tris.max(1) as f64 * 10.0).round() / 10.0,
        "json_equivalent": json_equivalent,
        "json_per_triangle": (json_equivalent as f64 / tris.max(1) as f64 * 10.0).round() / 10.0,
        "channels": 5,
        "layout": "positions, normals: 3 × f32 per vertex; indices: u32; von_mises, displacement, safety_factor, layer_stress: f32 per vertex; displacement_vector: 3 × f32 per vertex; little-endian, base64",
    });
    Ok(out)
}

fn run_json(k: &Kept, reused: bool, req: &FeaRequest) -> R<Value> {
    let mut s = k.run.summary();
    s["ok"] = json!(true);
    s["part"] = json!({ "id": k.body_id, "name": k.body_name });
    s["setup"] = json!(k.echo);
    s["loads"] = json!(k.run.loads_in_words());
    s["element_size_mm"] = json!(k.element_size);
    s["element_size_auto"] = json!(k.auto_size);
    s["print_settings"] = serde_json::to_value(&k.print).unwrap_or(Value::Null);
    s["trust"] = json!(k.trust);
    s["reused"] = json!(reused);
    s["result_id"] = json!(k.key);
    s["solved_ms"] = json!((k.solved_ms * 10.0).round() / 10.0);
    s["classifier"] = json!(k.classifier);
    s["field_hash"] = json!(k.field_hash);
    if req.mesh {
        s["field"] = field_json(k, req.known.as_deref())?;
    } else {
        s["legends"] = legend_json(k)?;
    }
    Ok(s)
}

fn candidates(extra: Option<&Vec<Value>>) -> R<Vec<Candidate>> {
    let mut c = print::default_candidates();
    for v in extra.into_iter().flatten() {
        let cand = match v {
            Value::String(_) | Value::Array(_) => print::candidate(None, material::parse_up(v)?),
            Value::Object(o) => {
                let lbl = o.get("label").and_then(Value::as_str).map(str::to_string);
                if let Some(up) = o.get("up") {
                    print::candidate(lbl, material::parse_up(up)?)
                } else {
                    let about = o
                        .get("about")
                        .and_then(Value::as_str)
                        .unwrap_or("x")
                        .to_ascii_lowercase();
                    let axis = match about.trim_start_matches(['+', '-']) {
                        "x" => 0,
                        "y" => 1,
                        "z" => 2,
                        other => return Err(format!("candidate about `{other}`: use x, y or z")),
                    };
                    let deg = o
                        .get("deg")
                        .and_then(Value::as_f64)
                        .ok_or("a candidate {about, deg} needs deg")?;
                    let up = print::up_after(axis, deg);
                    Candidate {
                        label: lbl.unwrap_or_else(|| {
                            format!("rotate {deg}° about {}", about.to_uppercase())
                        }),
                        up,
                    }
                }
            }
            other => {
                return Err(format!(
                    "candidate: expected \"+y\", [x, y, z], {{up}} or {{about, deg}}, got {other}"
                ))
            }
        };
        c.push(cand);
    }
    Ok(c)
}

fn materials_json() -> Value {
    json!({
        "ok": true,
        "materials": material::LIBRARY,
        "provenance": "Every library value is typical for its class (source: typical), not read from a datasheet: set your filament's datasheet values as overrides (they are then marked user).",
        "layer_model": "Printed materials: E across layers = 0.8 × E in plane and strength across layers = 0.5 × in-plane strength (FDM, typical, conservative); resin 1.0 and 0.9; metals 1.0 (isotropic).",
    })
}

/// Resolve the set-up without solving: what each fixture and load landed on.
fn check(rg: &Regen, setup: &Map<String, Value>) -> R<Value> {
    let mut meshes = MeshCache::default();
    let p = parse(rg, setup, &mut meshes)?;
    let body = &rg.bodies[p.body];
    let m = meshes.get(body)?;
    let mut items = Vec::new();
    for e in &p.echo {
        let faces: Vec<u32> = strings(&e["faces"])
            .iter()
            .filter_map(|r| rg.find_face(r).map(|x| x.1))
            .collect();
        let (_, area) = area_vector(m, &faces);
        let mut it = e.clone();
        it["area_mm2"] = json!((area * 100.0).round() / 100.0);
        if !faces.is_empty() {
            it["anchors"] = super::fea_setup::anchors(rg, &strings(&e["faces"]));
        }
        items.push(it);
    }
    let size_auto = gc_fea::mesh::size_for(
        &BodyDomain::new(&body.shape, m, Instant::now() + BUDGET),
        AUTO_TETS,
    );
    Ok(json!({
        "ok": true,
        "part": { "id": body.id, "name": body.name },
        "material": p.study.material,
        "print_up": p.study.up,
        "items": items,
        "fixtures": p.study.fixtures.len(),
        "loads": p.study.loads.len(),
        "ready": !p.study.fixtures.is_empty() && !p.study.loads.is_empty(),
        "auto_element_size_mm": (size_auto * 100.0).round() / 100.0,
    }))
}

/// Run one FEA request on a rebuilt Component; `setup` is the tab's `fea` collection.
pub fn fea(rg: &Regen, req: &FeaRequest, setup: &Map<String, Value>) -> R<Value> {
    let deadline = Instant::now() + BUDGET;
    match req.action.as_str() {
        "materials" => Ok(materials_json()),
        "check" => check(rg, setup),
        "propose" => super::fea_setup::propose(rg, req, setup),
        "repair" => Ok(super::fea_setup::repair(rg, setup)),
        "run" | "results" => {
            let (k, reused) = solve_kept(rg, req, setup, deadline)?;
            run_json(&k, reused, req)
        }
        "orientation" => {
            let (k, reused) = solve_kept(rg, req, setup, deadline)?;
            let cands = candidates(req.candidates.as_ref())?;
            let so = SolveOptions {
                deadline: Some(deadline),
                ..Default::default()
            };
            let mut out = k
                .run
                .orientation_study(&cands, req.verify.unwrap_or(true), &so)
                .map_err(|e| e.to_string())?;
            out["ok"] = json!(true);
            out["part"] = json!({ "id": k.body_id, "name": k.body_name });
            out["result_id"] = json!(k.key);
            out["reused_solve"] = json!(reused);
            out["material"] = json!({ "name": k.run.study.material.name, "yield_xy_mpa": k.run.study.material.yield_xy_mpa, "yield_z_mpa": k.run.study.material.yield_z_mpa });
            Ok(out)
        }
        other => Err(format!(
            "unknown FEA action `{other}`: use run, check, propose, repair, orientation or materials"
        )),
    }
}
