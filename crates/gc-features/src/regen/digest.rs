//! The geometry digest: what an agent needs to know about the shape it has
//! drawn, as one small JSON object instead of a picture (a picture costs
//! 1–3 k tokens; a fact costs 15). Every reply states its own cost
//! (`tokens_est`, estimated as JSON characters / 4, the estimator
//! ai-core viewContext uses) and stays inside a hard cap per detail level.
//!
//! Nothing here measures anew what another module measures: volume and
//! area are the kernel's mass properties (`Body::mass`, as
//! `mass_properties` reports them), the thinnest wall is the R7-F
//! thickness analysis (which DFM's wall check reads), the smallest radius
//! the curvature analysis, holes the R7-D recogniser, overhang DFM's
//! overhang measure. What is new: symmetry planes from the face census,
//! validity counts, short face labels that survive a rebuild, and deltas.
//!
//! Labels (`f1`, `f2`, …) are given once per document, branch and tab and
//! kept: a face keeps its key while its persistent name lives, or, when a
//! later feature renamed it, while a face with the same geometry (same
//! plane, same axis and radius) stands where it stood. A face that is not
//! there any more is reported `gone`.
//!
//! Deltas: each digest is remembered by `head_seq` (a few per key); a
//! request `since` an earlier seq gets only what changed.

use super::{analysis, dfm, recognize, Body, BodyKind, Regen, R};
use gc_core::{Document, TabKind};
use gc_occt::{FaceDescriptor, SurfaceType};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};

type V = [f64; 3];

/// Hard caps, tokens (JSON characters / 4).
pub const CAP_BRIEF: usize = 120;
pub const CAP_NORMAL: usize = 400;
pub const CAP_FULL: usize = 1200;
/// What a delta after a one-feature edit may cost (the tests hold it to this).
pub const CAP_ONE_FEATURE_DELTA: usize = 60;

/// Remembered digests per key, and keys remembered.
const SNAPS_PER_KEY: usize = 8;
const KEYS: usize = 256;

/// The server's context for a digest: which document state it describes.
#[derive(Debug, Clone, Default)]
pub struct DigestCtx {
    /// `document|branch|tab|configuration`; empty: nothing is remembered.
    pub key: String,
    /// The branch head the digest describes; `None` for a preview (never remembered).
    pub head_seq: Option<u64>,
    /// The feature tree in order.
    pub tree: Vec<TreeItem>,
}

#[derive(Debug, Clone)]
pub struct TreeItem {
    pub id: String,
    pub name: String,
    pub suppressed: bool,
}

/// The Component's features in tree order.
pub fn tree_of(doc: &Document, tab: &str) -> Vec<TreeItem> {
    let Some(TabKind::PartStudio(ps)) = doc.tabs.get(tab).map(|t| &t.kind) else {
        return Vec::new();
    };
    let mut v: Vec<_> = ps.features.values().collect();
    v.sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
    v.into_iter()
        .map(|f| TreeItem {
            id: f.id.clone(),
            name: f.name.clone(),
            suppressed: f.suppressed,
        })
        .collect()
}

/// Characters (not UTF-8 bytes: `Ø` is one) / 4, rounded up.
pub fn estimate_tokens(s: &str) -> usize {
    s.chars().count().div_ceil(4)
}

// ---------------------------------------------------------------- numbers

fn round(x: f64, d: i32) -> f64 {
    let p = 10f64.powi(d);
    let r = (x * p).round() / p;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

/// A number with at most `d` decimals, written without a trailing `.0`.
fn n(x: f64, d: i32) -> Value {
    let r = round(x, d);
    if r.fract() == 0.0 && r.abs() < 1e15 {
        json!(r as i64)
    } else {
        json!(r)
    }
}

/// `s` significant digits.
fn sig(x: f64, s: i32) -> Value {
    if x == 0.0 || !x.is_finite() {
        return json!(0);
    }
    let d = s - 1 - x.abs().log10().floor() as i32;
    n(x, d.max(0))
}

fn txt(x: f64, d: i32) -> String {
    n(x, d).to_string()
}

fn pt(p: V) -> Value {
    json!([n(p[0], 1), n(p[1], 1), n(p[2], 1)])
}

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn dist(a: V, b: V) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

const AXES: [&str; 3] = ["x", "y", "z"];

/// The axis a unit vector runs along, with its sign, when it does.
fn along(v: V) -> Option<(usize, f64)> {
    (0..3).find_map(|i| (v[i].abs() > 0.99999).then(|| (i, v[i].signum())))
}

/// `+z`, `-y`, or the vector rounded.
fn dir_text(v: V) -> Value {
    match along(v) {
        Some((i, s)) => json!(format!("{}{}", if s > 0.0 { "+" } else { "-" }, AXES[i])),
        None => json!([n(v[0], 2), n(v[1], 2), n(v[2], 2)]),
    }
}

// ---------------------------------------------------------------- facts

#[derive(Debug, Clone)]
struct FaceRow {
    r#ref: String,
    ty: SurfaceType,
    area: f64,
    centroid: V,
    normal: Option<V>,
    axis: Option<(V, V)>,
    radius: Option<f64>,
    label: String,
}

#[derive(Debug, Clone)]
struct HoleRow {
    d: f64,
    through: bool,
    at: Vec<V>,
    /// A bore face of the first hole, for its label.
    face: String,
}

/// Everything measured, at full precision, before labels and caps.
struct Facts {
    bbox: (V, V),
    vol: f64,
    mass: f64,
    rho_assumed: bool,
    bodies: usize,
    edges: usize,
    rows: Vec<FaceRow>,
    thin: Option<(f64, V, String)>,
    min_r: Option<(f64, V, String)>,
    holes: Vec<HoleRow>,
    sym: Vec<String>,
    overhang: Option<(f64, f64)>,
    valid: (usize, usize, usize),
    tree: Vec<String>,
}

fn bodies_of<'a>(rg: &'a Regen, part: Option<&str>) -> R<Vec<&'a Body>> {
    let p = part
        .map(|p| p.strip_prefix("body:").unwrap_or(p))
        .filter(|p| !p.is_empty());
    let v: Vec<&Body> = match p {
        Some(p) => rg
            .bodies
            .iter()
            .filter(|b| b.id == p || b.name.eq_ignore_ascii_case(p))
            .take(1)
            .collect(),
        None => rg
            .bodies
            .iter()
            .filter(|b| b.kind == BodyKind::Solid)
            .collect(),
    };
    if v.is_empty() {
        return Err(match p {
            Some(p) => format!("no part `{p}`"),
            None => "there is no solid part yet: the digest describes solids".into(),
        });
    }
    Ok(v)
}

/// One analysis (R7-F) on one body, as its JSON.
fn analysed(rg: &Regen, kind: &str, part: &str) -> R<Value> {
    let req: analysis::AnalysisRequest =
        serde_json::from_value(json!({ "kind": kind, "part": part })).map_err(|e| e.to_string())?;
    let out = analysis::analyze(rg, &req)?;
    Ok(out["bodies"][0].clone())
}

fn v3(v: &Value) -> Option<V> {
    let a = v.as_array()?;
    Some([
        a.first()?.as_f64()?,
        a.get(1)?.as_f64()?,
        a.get(2)?.as_f64()?,
    ])
}

fn label_of(d: &FaceDescriptor, group: Option<&recognize::Group>, role: &str) -> String {
    if let Some(g) = group {
        let p = &g.params;
        match g.kind {
            "hole" => {
                let dia = p["diameter"].as_f64().unwrap_or(0.0);
                let thru = if p["through"].as_bool() == Some(true) {
                    " thru"
                } else {
                    " blind"
                };
                if role != "bore" {
                    return format!("hole Ø{} {role}", txt(dia, 2));
                }
                let at = v3(&p["axis"]["origin"]).unwrap_or(d.centroid);
                let ax = v3(&p["axis"]["dir"]).and_then(along).map(|x| x.0);
                let xy: Vec<String> = (0..3)
                    .filter(|&i| Some(i) != ax)
                    .map(|i| txt(at[i], 1))
                    .collect();
                return format!("hole Ø{}{thru} ({})", txt(dia, 2), xy.join(","));
            }
            "boss" => return format!("boss Ø{}", txt(p["diameter"].as_f64().unwrap_or(0.0), 2)),
            "fillet" => {
                let c = d.centroid;
                return format!(
                    "fillet r{} @{},{},{}",
                    txt(p["radius"].as_f64().unwrap_or(0.0), 2),
                    txt(c[0], 0),
                    txt(c[1], 0),
                    txt(c[2], 0)
                );
            }
            "chamfer" => return format!("chamfer {}", txt(p["width"].as_f64().unwrap_or(0.0), 2)),
            _ => {}
        }
    }
    match d.surface {
        SurfaceType::Plane => {
            let nrm = d.normal.unwrap_or([0.0, 0.0, 1.0]);
            match along(nrm) {
                Some((i, s)) => {
                    let word = match (i, s > 0.0) {
                        (0, true) => "right",
                        (0, false) => "left",
                        (1, true) => "back",
                        (1, false) => "front",
                        (2, true) => "top",
                        _ => "bottom",
                    };
                    let o: Vec<String> = (0..3)
                        .filter(|&k| k != i)
                        .map(|k| txt(d.bbox.max[k] - d.bbox.min[k], 1))
                        .collect();
                    format!(
                        "{word} {}{} {}",
                        AXES[i],
                        txt(d.centroid[i], 1),
                        o.join("×")
                    )
                }
                None => {
                    // Which way it faces (+x+z) and its tilt from flat, where it is.
                    let dirs: String = (0..3)
                        .filter(|&k| nrm[k].abs() > 0.05)
                        .map(|k| format!("{}{}", if nrm[k] > 0.0 { "+" } else { "-" }, AXES[k]))
                        .collect();
                    // Where: the coordinate across its narrowest extent (a rib's top: its y).
                    let ext = |k: usize| d.bbox.max[k] - d.bbox.min[k];
                    let k = (0..3)
                        .min_by(|&a, &b| ext(a).total_cmp(&ext(b)))
                        .unwrap_or(1);
                    format!(
                        "slope {dirs} {}° {}{}",
                        txt(nrm[2].abs().clamp(0.0, 1.0).acos().to_degrees(), 0),
                        AXES[k],
                        txt(d.centroid[k], 1)
                    )
                }
            }
        }
        SurfaceType::Cylinder => format!("cyl r{}", txt(d.radius.unwrap_or(0.0), 2)),
        SurfaceType::Cone => "cone".into(),
        SurfaceType::Sphere => format!("sphere r{}", txt(d.radius.unwrap_or(0.0), 2)),
        SurfaceType::Torus => format!(
            "torus r{}",
            txt(d.minor_radius.or(d.radius).unwrap_or(0.0), 2)
        ),
        _ => format!(
            "freeform @{},{},{}",
            txt(d.centroid[0], 0),
            txt(d.centroid[1], 0),
            txt(d.centroid[2], 0)
        ),
    }
}

/// Mirror planes normal to X, Y or Z: every face has its mirror image (same
/// kind, area, radius; reflected centroid and normal) in the census.
fn symmetry(rows: &[FaceRow], bbox: (V, V)) -> Vec<String> {
    let diag = dist(bbox.0, bbox.1).max(1e-6);
    let tol = 1e-4 * diag;
    let mut out = Vec::new();
    for a in 0..3 {
        let c = (bbox.0[a] + bbox.1[a]) / 2.0;
        let all = rows.iter().all(|f| {
            let mut p = f.centroid;
            p[a] = 2.0 * c - p[a];
            let nrm = f.normal.map(|mut v| {
                v[a] = -v[a];
                v
            });
            rows.iter().any(|g| {
                g.ty == f.ty
                    && (g.area - f.area).abs() <= 1e-4 * f.area.max(1.0)
                    && dist(g.centroid, p) <= tol
                    && match (g.radius, f.radius) {
                        (Some(x), Some(y)) => (x - y).abs() <= 1e-6 * x.max(1.0),
                        (None, None) => true,
                        _ => false,
                    }
                    && match (g.normal, nrm) {
                        (Some(x), Some(y)) => dot(x, y) > 0.9999,
                        _ => true,
                    }
            })
        });
        if all && !rows.is_empty() {
            out.push(format!("{}={}", AXES[a], txt(c, 2)));
        }
    }
    out
}

fn facts(
    rg: &Regen,
    part: Option<&str>,
    densities: &HashMap<String, f64>,
    ctx: &DigestCtx,
) -> R<Facts> {
    let bodies = bodies_of(rg, part)?;
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    let (mut vol, mut mass, mut rho_assumed, mut edges) = (0.0, 0.0, false, 0usize);
    let mut rows = Vec::new();
    let mut holes: Vec<HoleRow> = Vec::new();
    let mut thin: Option<(f64, V, String)> = None;
    let mut min_r: Option<(f64, V, String)> = None;
    let (mut over_area, mut total_area, mut worst) = (0.0, 0.0, 0.0f64);
    let mut valid = (0usize, 0usize, 0usize);
    for b in &bodies {
        if let Ok(Some(bb)) = b.shape.bounding_box() {
            for i in 0..3 {
                lo[i] = lo[i].min(bb.min[i]);
                hi[i] = hi[i].max(bb.max[i]);
            }
        }
        let m = b.mass();
        let v = m.map(|m| m.volume).unwrap_or(0.0);
        vol += v;
        let rho = match densities.get(&b.id) {
            Some(r) if *r > 0.0 => *r,
            _ => {
                rho_assumed = true;
                1.0
            }
        };
        mass += v / 1000.0 * rho;
        total_area += m.map(|m| m.area).unwrap_or(0.0);

        let descs = b.face_descriptors();
        let rec = recognize::recognize(&b.shape, &descs);
        let group_of = |f: u32| {
            rec.groups
                .iter()
                .find_map(|g| g.faces.iter().find(|x| x.0 == f).map(|x| (g, x.1)))
        };
        let fref = |f: u32| analysis::face_ref(b, f);
        for d in &descs {
            let (g, role) = match group_of(d.index) {
                Some((g, role)) => (Some(g), role),
                None => (None, ""),
            };
            rows.push(FaceRow {
                r#ref: fref(d.index),
                ty: d.surface,
                area: d.area,
                centroid: d.centroid,
                normal: d.normal,
                axis: d.axis.map(|a| (a.origin, a.dir)),
                radius: d.radius,
                label: label_of(d, g, role),
            });
        }
        for g in rec.groups.iter().filter(|g| g.kind == "hole") {
            let d = g.params["diameter"].as_f64().unwrap_or(0.0);
            let through = g.params["through"].as_bool().unwrap_or(false);
            let at = v3(&g.params["axis"]["origin"]).unwrap_or([0.0; 3]);
            let bore = g
                .faces
                .iter()
                .find(|x| x.1 == "bore")
                .or(g.faces.first())
                .map(|x| fref(x.0))
                .unwrap_or_default();
            match holes
                .iter_mut()
                .find(|h| (h.d - d).abs() < 1e-3 && h.through == through)
            {
                Some(h) => h.at.push(at),
                None => holes.push(HoleRow {
                    d,
                    through,
                    at: vec![at],
                    face: bore,
                }),
            }
        }

        let t = analysed(rg, "thickness", &b.id)?;
        if let (Some(w), Some(at)) = (t["min_mm"].as_f64(), v3(&t["at"])) {
            if thin.as_ref().is_none_or(|x| w < x.0) {
                thin = Some((w, at, t["at_face"].as_str().unwrap_or("").to_string()));
            }
        }
        let c = analysed(rg, "curvature", &b.id)?;
        if let (Some(r), Some(at)) = (c["min_radius_mm"].as_f64(), v3(&c["min_radius_at"])) {
            if min_r.as_ref().is_none_or(|x| r < x.0) {
                min_r = Some((
                    r,
                    at,
                    c["min_radius_face"].as_str().unwrap_or("").to_string(),
                ));
            }
        }

        // Overhang for printing Z up, past 45°, small holes bridging: DFM's measure and its exclusions.
        let skip: Vec<u32> = rec
            .groups
            .iter()
            .filter(|g| {
                g.kind == "hole"
                    && g.params["diameter"]
                        .as_f64()
                        .is_some_and(|d| d <= dfm::BRIDGE_HOLE)
            })
            .flat_map(|g| g.faces.iter().map(|x| x.0))
            .collect();
        // Fresh: a mesh left on the shape would change the analyses' tessellation (and the thinnest wall's place on a plateau).
        if let Ok(mesh) = dfm::dfm_mesh(b, true) {
            for (_, bad, w) in dfm::overhangs(&mesh, [0.0, 0.0, 1.0], 45.0, &skip) {
                over_area += bad;
                worst = worst.max(w);
            }
        }

        let es = b.shape.edges().map(|e| e.len()).unwrap_or(0);
        edges += es;
        if !b.shape.is_valid().unwrap_or(false) {
            valid.0 += 1;
        }
        valid.1 += b.shape.free_edges().map(|v| v.len()).unwrap_or(0);
        valid.2 += b
            .shape
            .edge_faces()
            .map(|v| v.iter().filter(|f| f.len() > 2).count())
            .unwrap_or(0);
    }
    let bbox = (lo, hi);
    let sym = symmetry(&rows, bbox);
    let tree = ctx
        .tree
        .iter()
        .map(|t| {
            let st = rg.status.get(&t.id).map(|s| s.status).unwrap_or("ok");
            match (t.suppressed, st) {
                (true, _) => format!("~{}", t.name),
                (_, "error") => format!("{}!", t.name),
                (_, "warning") => format!("{}?", t.name),
                _ => t.name.clone(),
            }
        })
        .collect();
    Ok(Facts {
        bbox,
        vol,
        mass,
        rho_assumed,
        bodies: bodies.len(),
        edges,
        rows,
        thin,
        min_r,
        holes,
        sym,
        overhang: (total_area > 0.0).then_some((worst, 100.0 * over_area / total_area)),
        valid,
        tree,
    })
}

// ---------------------------------------------------------------- labels

/// Where a labelled face was, to find it again when a later feature renamed it.
#[derive(Debug, Clone)]
struct Seen {
    key: String,
    r#ref: String,
    ty: SurfaceType,
    centroid: V,
    normal: Option<V>,
    axis: Option<(V, V)>,
    radius: Option<f64>,
}

#[derive(Default)]
struct Book {
    next: u32,
    seen: Vec<Seen>,
}

impl Book {
    /// A key per row: kept by persistent name, else by geometry; new keys in
    /// a fixed order (planar faces by area, then the rest by area), so the
    /// first digest's `f1` is the largest flat face.
    fn assign(&mut self, rows: &[FaceRow]) -> Vec<String> {
        let mut keys = vec![String::new(); rows.len()];
        let mut taken = vec![false; self.seen.len()];
        for (i, r) in rows.iter().enumerate() {
            if let Some(j) = self.seen.iter().position(|s| s.r#ref == r.r#ref) {
                if !taken[j] {
                    taken[j] = true;
                    keys[i] = self.seen[j].key.clone();
                }
            }
        }
        // Renamed but where it stood: the same plane, or the same axis and radius.
        for (i, r) in rows.iter().enumerate() {
            if !keys[i].is_empty() {
                continue;
            }
            let best = self
                .seen
                .iter()
                .enumerate()
                .filter(|(j, s)| !taken[*j] && same_place(s, r))
                .min_by(|a, b| {
                    dist(a.1.centroid, r.centroid).total_cmp(&dist(b.1.centroid, r.centroid))
                })
                .map(|(j, _)| j);
            if let Some(j) = best {
                taken[j] = true;
                keys[i] = self.seen[j].key.clone();
            }
        }
        let mut fresh: Vec<usize> = (0..rows.len()).filter(|&i| keys[i].is_empty()).collect();
        fresh.sort_by(|&a, &b| {
            let pa = rows[a].ty == SurfaceType::Plane;
            let pb = rows[b].ty == SurfaceType::Plane;
            pb.cmp(&pa).then(rows[b].area.total_cmp(&rows[a].area))
        });
        for i in fresh {
            self.next += 1;
            keys[i] = format!("f{}", self.next);
        }
        // Remember the latest geometry of every key, keeping gone ones (a later feature may restore them).
        for (i, r) in rows.iter().enumerate() {
            let s = Seen {
                key: keys[i].clone(),
                r#ref: r.r#ref.clone(),
                ty: r.ty,
                centroid: r.centroid,
                normal: r.normal,
                axis: r.axis,
                radius: r.radius,
            };
            match self.seen.iter_mut().find(|x| x.key == s.key) {
                Some(x) => *x = s,
                None => self.seen.push(s),
            }
        }
        keys
    }
}

fn same_place(s: &Seen, r: &FaceRow) -> bool {
    if s.ty != r.ty {
        return false;
    }
    match s.ty {
        SurfaceType::Plane => match (s.normal, r.normal) {
            (Some(a), Some(b)) => {
                dot(a, b) > 0.99999 && (dot(a, s.centroid) - dot(b, r.centroid)).abs() < 1e-4
            }
            _ => false,
        },
        SurfaceType::Cylinder | SurfaceType::Cone | SurfaceType::Sphere | SurfaceType::Torus => {
            match (s.axis, r.axis, s.radius, r.radius) {
                (Some((o1, d1)), Some((o2, d2)), Some(r1), Some(r2)) => {
                    let w = [o2[0] - o1[0], o2[1] - o1[1], o2[2] - o1[2]];
                    let along = dot(w, d1);
                    let off = (dot(w, w) - along * along).max(0.0).sqrt();
                    dot(d1, d2).abs() > 0.99999
                        && off < 1e-4
                        && (r1 - r2).abs() < 1e-6
                        && dist(s.centroid, r.centroid) < 1e-3
                }
                _ => false,
            }
        }
        _ => dist(s.centroid, r.centroid) < 1e-4,
    }
}

// ---------------------------------------------------------------- memory

/// One remembered digest: its comparable values, keys and labels.
#[derive(Clone)]
struct Snap {
    seq: u64,
    vol: f64,
    mass: f64,
    values: Map<String, Value>,
    tree: Vec<String>,
    labels: HashMap<String, String>,
}

#[derive(Default)]
struct Hist {
    book: Book,
    snaps: VecDeque<Snap>,
}

fn memory() -> &'static Mutex<HashMap<String, Hist>> {
    static M: OnceLock<Mutex<HashMap<String, Hist>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

/// Forget everything remembered for `key` (tests; a document deleted).
pub fn forget(key: &str) {
    if let Ok(mut m) = memory().lock() {
        m.retain(|k, _| k != key && !k.starts_with(&format!("{key}#")));
    }
}

// ---------------------------------------------------------------- rendering

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Detail {
    Brief,
    Normal,
    Full,
}

impl Detail {
    pub fn parse(s: Option<&str>) -> R<Detail> {
        match s.unwrap_or("brief") {
            "brief" => Ok(Detail::Brief),
            "normal" => Ok(Detail::Normal),
            "full" => Ok(Detail::Full),
            o => Err(format!("detail `{o}`: use brief, normal or full")),
        }
    }
    pub fn cap(self) -> usize {
        match self {
            Detail::Brief => CAP_BRIEF,
            Detail::Normal => CAP_NORMAL,
            Detail::Full => CAP_FULL,
        }
    }
    /// A delta's cap: a brief one is what an agent pays to check every step.
    pub fn delta_cap(self) -> usize {
        match self {
            Detail::Brief => CAP_ONE_FEATURE_DELTA,
            Detail::Normal => 150,
            Detail::Full => CAP_NORMAL,
        }
    }
}

fn holes_json(f: &Facts, keys: &HashMap<&str, &str>, with_at: bool) -> Value {
    Value::Array(
        f.holes
            .iter()
            .map(|h| {
                let mut o = Map::new();
                o.insert("d".into(), n(h.d, 2));
                o.insert("thru".into(), json!(u8::from(h.through)));
                o.insert("n".into(), json!(h.at.len()));
                if with_at {
                    o.insert(
                        "at".into(),
                        Value::Array(h.at.iter().map(|p| pt(*p)).collect()),
                    );
                    if let Some(k) = keys.get(h.face.as_str()) {
                        o.insert("f".into(), json!(k));
                    }
                }
                Value::Object(o)
            })
            .collect(),
    )
}

/// The values a delta compares, at the precision a digest shows them.
fn comparable(f: &Facts, keys: &HashMap<&str, &str>) -> Map<String, Value> {
    let mut m = Map::new();
    let size = [
        f.bbox.1[0] - f.bbox.0[0],
        f.bbox.1[1] - f.bbox.0[1],
        f.bbox.1[2] - f.bbox.0[2],
    ];
    m.insert(
        "bbox".into(),
        json!([n(size[0], 2), n(size[1], 2), n(size[2], 2)]),
    );
    m.insert("min".into(), pt(f.bbox.0));
    if f.bodies != 1 {
        m.insert("bodies".into(), json!(f.bodies));
    }
    m.insert("faces".into(), json!(f.rows.len()));
    m.insert("edges".into(), json!(f.edges));
    let key = |r: &str| keys.get(r).map(|k| json!(k)).unwrap_or(Value::Null);
    if let Some((t, at, r)) = &f.thin {
        m.insert("thin".into(), json!([n(*t, 3), pt(*at), key(r)]));
    }
    if let Some((r, at, fr)) = &f.min_r {
        m.insert("minR".into(), json!([n(*r, 3), pt(*at), key(fr)]));
    }
    if !f.holes.is_empty() {
        m.insert("holes".into(), holes_json(f, keys, true));
    }
    // Round faces that are not holes, grouped by radius and axis: fillets and bosses.
    let mut cyl: Vec<(f64, Value, usize)> = Vec::new();
    for r in f
        .rows
        .iter()
        .filter(|r| r.ty == SurfaceType::Cylinder && !r.label.starts_with("hole"))
    {
        let rad = round(r.radius.unwrap_or(0.0), 2);
        let ax = r.axis.map(|a| match along(a.1) {
            Some((i, _)) => json!(AXES[i]),
            None => dir_text(a.1),
        });
        let ax = ax.unwrap_or(Value::Null);
        match cyl.iter_mut().find(|c| c.0 == rad && c.1 == ax) {
            Some(c) => c.2 += 1,
            None => cyl.push((rad, ax, 1)),
        }
    }
    if !cyl.is_empty() {
        m.insert(
            "cyl".into(),
            Value::Array(
                cyl.into_iter()
                    .map(|(r, a, c)| json!([n(r, 2), a, c]))
                    .collect(),
            ),
        );
    }
    if !f.sym.is_empty() {
        m.insert("sym".into(), json!(f.sym));
    }
    if let Some((w, pct)) = f.overhang {
        m.insert(
            "overhang".into(),
            json!({ "dir": "+z", "worst_deg": n(w, 1), "area_pct": n(pct, 1) }),
        );
    }
    m.insert(
        "valid".into(),
        json!({ "bad": f.valid.0, "open": f.valid.1, "nm": f.valid.2 }),
    );
    m
}

/// Every label key referenced anywhere in `v` (strings and object keys `f<digits>`).
fn referenced(v: &Value, out: &mut BTreeSet<String>) {
    let is_key =
        |s: &str| s.len() > 1 && s.starts_with('f') && s[1..].bytes().all(|c| c.is_ascii_digit());
    match v {
        Value::String(s) if is_key(s) => {
            out.insert(s.clone());
        }
        Value::Array(a) => a.iter().for_each(|x| referenced(x, out)),
        Value::Object(o) => {
            for (k, x) in o {
                if is_key(k) {
                    out.insert(k.clone());
                }
                referenced(x, out);
            }
        }
        _ => {}
    }
}

/// `L`: labels of the keys the rest of the object mentions, in key order.
fn refresh_labels(m: &mut Map<String, Value>, labels: &HashMap<String, String>, field: &str) {
    let mut used = BTreeSet::new();
    for (k, v) in m.iter() {
        if k != field {
            referenced(v, &mut used);
        }
    }
    let mut ks: Vec<String> = used
        .into_iter()
        .filter(|k| labels.contains_key(k))
        .collect();
    ks.sort_by_key(|k| k[1..].parse::<u32>().unwrap_or(0));
    let l: Map<String, Value> = ks
        .into_iter()
        .map(|k| (k.clone(), json!(labels[&k])))
        .collect();
    if l.is_empty() {
        m.remove(field);
    } else {
        m.insert(field.into(), Value::Object(l));
    }
}

/// Serialised with `tokens_est` set to its own cost.
fn finish(m: &mut Map<String, Value>) -> usize {
    m.insert("tokens_est".into(), json!(0));
    let mut t = 0;
    for _ in 0..3 {
        m.insert("tokens_est".into(), json!(t));
        let now = estimate_tokens(&Value::Object(m.clone()).to_string());
        if now == t {
            break;
        }
        t = now;
    }
    t
}

/// Halve an array field (keeping its head), removing it when it has one item left.
fn halve(m: &mut Map<String, Value>, k: &str) -> bool {
    let Some(Value::Array(a)) = m.get_mut(k) else {
        return false;
    };
    if a.len() > 1 {
        a.truncate(a.len() / 2);
    } else {
        m.remove(k);
    }
    true
}

/// The reductions, in the order they are applied until the reply fits its
/// cap. First to go: the per-face census; never dropped: `u`, `bbox`, `vol`,
/// `mass`, `faces`, `valid`, `thin`, `minR` (and `upto`, `tokens_est`).
pub const DROP_ORDER: [&str; 12] = [
    "F (per-face rows, smallest first)",
    "planar (largest kept longest)",
    "holes[].at",
    "overhang",
    "cyl",
    "edges",
    "min",
    "sym",
    "tree (to its length and last two)",
    "holes (to a count)",
    "tree",
    "L",
];

fn reduce(m: &mut Map<String, Value>, step: usize) -> bool {
    match step {
        0 => halve(m, "F"),
        1 => match m.get_mut("planar") {
            Some(Value::Object(o)) => {
                let keep = o.len() / 2;
                let ks: Vec<String> = o.keys().skip(keep).cloned().collect();
                ks.iter().for_each(|k| {
                    o.remove(k);
                });
                if o.is_empty() {
                    m.remove("planar");
                }
                true
            }
            _ => false,
        },
        2 => {
            let mut any = false;
            if let Some(Value::Array(hs)) = m.get_mut("holes") {
                for h in hs.iter_mut().filter_map(Value::as_object_mut) {
                    any |= h.remove("at").is_some() | h.remove("f").is_some();
                }
            }
            any
        }
        3 => m.remove("overhang").is_some(),
        4 => m.remove("cyl").is_some(),
        5 => m.remove("edges").is_some(),
        6 => m.remove("min").is_some(),
        7 => m.remove("sym").is_some(),
        8 => match m.get("tree").and_then(Value::as_array) {
            Some(a) if a.len() > 3 => {
                let tail: Vec<Value> = a[a.len() - 2..].to_vec();
                let mut v = vec![json!(format!("{} features…", a.len()))];
                v.extend(tail);
                m.insert("tree".into(), Value::Array(v));
                true
            }
            _ => false,
        },
        9 => match m.get("holes").and_then(Value::as_array) {
            Some(a) => {
                let c: usize = a
                    .iter()
                    .map(|h| h["n"].as_u64().unwrap_or(0) as usize)
                    .sum();
                m.insert("holes".into(), json!(c));
                true
            }
            None => false,
        },
        10 => m.remove("tree").is_some(),
        11 => m.remove("L").is_some(),
        _ => false,
    }
}

/// Fit `m` under `cap` by the reductions above; its labels follow what is left.
fn fit(
    m: &mut Map<String, Value>,
    cap: usize,
    labels: &HashMap<String, String>,
    field: &str,
) -> usize {
    refresh_labels(m, labels, field);
    let mut t = finish(m);
    let mut step = 0;
    while t > cap && step < DROP_ORDER.len() {
        if !reduce(m, step) {
            step += 1;
            continue;
        }
        if step < DROP_ORDER.len() - 1 {
            refresh_labels(m, labels, field);
        }
        t = finish(m);
    }
    t
}

fn full_digest(
    f: &Facts,
    keys: &HashMap<&str, &str>,
    labels: &HashMap<String, String>,
    detail: Detail,
    seq: Option<u64>,
) -> Map<String, Value> {
    let c = comparable(f, keys);
    let mut m = Map::new();
    m.insert("ok".into(), json!(true));
    m.insert(
        "u".into(),
        json!(if f.rho_assumed { "mm,g@1g/cc" } else { "mm,g" }),
    );
    for k in ["bbox", "min"] {
        if detail >= Detail::Normal || k == "bbox" {
            m.insert(k.into(), c[k].clone());
        }
    }
    m.insert("vol".into(), sig(f.vol, 6));
    m.insert("mass".into(), sig(f.mass, 6));
    for k in ["bodies", "faces", "edges"] {
        if let Some(v) = c.get(k) {
            if detail >= Detail::Normal || k != "edges" {
                m.insert(k.into(), v.clone());
            }
        }
    }
    if detail >= Detail::Normal {
        // The largest flat faces (key → mm²): what to sketch on.
        let mut planar: Vec<&FaceRow> = f
            .rows
            .iter()
            .filter(|r| r.ty == SurfaceType::Plane)
            .collect();
        planar.sort_by(|a, b| b.area.total_cmp(&a.area));
        let top = if detail == Detail::Full { 8 } else { 4 };
        let o: Map<String, Value> = planar
            .iter()
            .take(top)
            .filter_map(|r| {
                keys.get(r.r#ref.as_str())
                    .map(|k| (k.to_string(), sig(r.area, 4)))
            })
            .collect();
        if !o.is_empty() {
            m.insert("planar".into(), Value::Object(o));
        }
    }
    for k in ["thin", "minR"] {
        if let Some(v) = c.get(k) {
            m.insert(k.into(), v.clone());
        }
    }
    if !f.holes.is_empty() {
        m.insert(
            "holes".into(),
            holes_json(f, keys, detail >= Detail::Normal),
        );
    }
    for k in ["cyl", "overhang"] {
        if detail >= Detail::Normal {
            if let Some(v) = c.get(k) {
                m.insert(k.into(), v.clone());
            }
        }
    }
    if let Some(v) = c.get("sym") {
        m.insert("sym".into(), v.clone());
    }
    m.insert("valid".into(), c["valid"].clone());
    if !f.tree.is_empty() {
        m.insert("tree".into(), json!(f.tree));
    }
    if detail == Detail::Full {
        // Per face: [key, kind, area, radius or normal], largest first.
        let mut rows: Vec<&FaceRow> = f.rows.iter().collect();
        rows.sort_by(|a, b| b.area.total_cmp(&a.area));
        let ty = |t: SurfaceType| match t {
            SurfaceType::Plane => "p",
            SurfaceType::Cylinder => "c",
            SurfaceType::Cone => "k",
            SurfaceType::Sphere => "s",
            SurfaceType::Torus => "t",
            _ => "b",
        };
        let v: Vec<Value> = rows
            .iter()
            .filter_map(|r| {
                let k = keys.get(r.r#ref.as_str())?;
                let p = match (r.ty, r.radius, r.normal) {
                    (SurfaceType::Plane, _, Some(nv)) => dir_text(nv),
                    (_, Some(rad), _) => n(rad, 3),
                    _ => Value::Null,
                };
                Some(json!([k, ty(r.ty), sig(r.area, 4), p]))
            })
            .collect();
        m.insert("F".into(), Value::Array(v));
    }
    if let Some(s) = seq {
        m.insert("upto".into(), json!(s));
    }
    let _ = labels;
    m
}

/// The part of a comparable value a delta at `detail` looks at: a brief
/// one shows no edge count, bbox corner, round faces or overhang, holes as
/// size and count, and the thinnest wall and smallest radius by value to
/// 0.01 mm (which of several equally thin walls the ray cast met first is not
/// a change).
fn shown(k: &str, v: &Value, detail: Detail) -> Option<Value> {
    match (detail, k) {
        (Detail::Brief, "edges" | "min" | "cyl" | "overhang") => None,
        (Detail::Brief, "holes") => Some(Value::Array(
            v.as_array()?
                .iter()
                .map(|h| {
                    let mut h = h.clone();
                    if let Some(o) = h.as_object_mut() {
                        o.remove("at");
                        o.remove("f");
                    }
                    h
                })
                .collect(),
        )),
        // To 0.01 mm: a re-tessellated face moves a ray-cast wall by a micron, which is not a change.
        (Detail::Brief, "thin" | "minR") => Some(n(v[0].as_f64()?, 2)),
        (_, "thin" | "minR") => Some(json!([v[0], v[1]])),
        _ => Some(v.clone()),
    }
}

/// What changed since `old`, as a delta object.
fn delta(
    old: &Snap,
    now: &Snap,
    labels: &HashMap<String, String>,
    keys_now: &BTreeSet<String>,
    detail: Detail,
) -> Map<String, Value> {
    let mut chg = Map::new();
    let dv = now.vol - old.vol;
    if sig(now.vol, 6) != sig(old.vol, 6) {
        chg.insert("vol".into(), sig(dv, 4));
    }
    let dm = now.mass - old.mass;
    if sig(now.mass, 6) != sig(old.mass, 6) {
        chg.insert("mass".into(), sig(dm, 4));
    }
    let mut ks: Vec<&String> = now.values.keys().chain(old.values.keys()).collect();
    ks.sort();
    ks.dedup();
    for k in ks {
        let a = old.values.get(k).and_then(|v| shown(k, v, detail));
        let b = now.values.get(k).and_then(|v| shown(k, v, detail));
        if a != b && (a.is_some() || b.is_some() || !matches!(detail, Detail::Brief)) {
            chg.insert(k.clone(), now.values.get(k).cloned().unwrap_or(Value::Null));
        }
    }
    if now.tree != old.tree {
        if now.tree.len() > old.tree.len() && now.tree.starts_with(&old.tree) {
            chg.insert("tree+".into(), json!(now.tree[old.tree.len()..]));
        } else {
            chg.insert("tree".into(), json!(now.tree));
        }
    }
    let mut m = Map::new();
    m.insert("ok".into(), json!(true));
    m.insert("d".into(), json!(1));
    m.insert("upto".into(), json!(now.seq));
    m.insert("chg".into(), Value::Object(chg));
    let num = |k: &String| k[1..].parse::<u32>().unwrap_or(0);
    let mut gone: Vec<&String> = old
        .labels
        .keys()
        .filter(|k| !keys_now.contains(*k))
        .collect();
    gone.sort_by_key(|k| num(k));
    if !gone.is_empty() {
        m.insert("gone".into(), json!(gone));
    }
    // New faces, then faces whose label changed (moved or resized).
    let mut new: Vec<&String> = keys_now
        .iter()
        .filter(|k| !old.labels.contains_key(*k))
        .collect();
    let mut mv: Vec<&String> = keys_now
        .iter()
        .filter(|k| {
            old.labels
                .get(*k)
                .is_some_and(|l| Some(l) != labels.get(*k))
        })
        .collect();
    new.sort_by_key(|k| num(k));
    mv.sort_by_key(|k| num(k));
    for (field, list) in [("new", new), ("mv", mv)] {
        if !list.is_empty() {
            m.insert(
                field.into(),
                Value::Object(
                    list.into_iter()
                        .filter_map(|k| labels.get(k).map(|l| (k.clone(), json!(l))))
                        .collect(),
                ),
            );
        }
    }
    m
}

/// Fit a delta under `cap`: relabels go first (to a count), then the tree
/// (to a count and its flagged entries), then labels of new faces the change
/// does not mention, then `gone` to a count.
fn fit_delta(m: &mut Map<String, Value>, cap: usize) -> usize {
    let mut t = finish(m);
    let mut step = 0;
    while t > cap && step < 5 {
        match step {
            0 => {
                if let Some(Value::Object(o)) = m.remove("mv") {
                    m.insert("mv_n".into(), json!(o.len()));
                }
            }
            1 => {
                // The caller named what it added: a count says it rebuilt, and only flagged entries keep their names.
                if let Some(Value::Object(c)) = m.get_mut("chg") {
                    for k in ["tree", "tree+"] {
                        if let Some(Value::Array(a)) = c.get(k) {
                            let flagged: Vec<Value> = a
                                .iter()
                                .filter(|v| {
                                    v.as_str().is_some_and(|s| {
                                        s.starts_with('~') || s.ends_with('!') || s.ends_with('?')
                                    })
                                })
                                .cloned()
                                .collect();
                            let v = if flagged.is_empty() {
                                json!(a.len())
                            } else {
                                let mut x = vec![json!(format!("{} ok", a.len() - flagged.len()))];
                                x.extend(flagged);
                                Value::Array(x)
                            };
                            c.insert(k.into(), v);
                        }
                    }
                }
            }
            2 => {
                let mut used = BTreeSet::new();
                referenced(&m["chg"], &mut used);
                if let Some(Value::Object(o)) = m.get_mut("new") {
                    let drop: Vec<String> =
                        o.keys().filter(|k| !used.contains(*k)).cloned().collect();
                    if !drop.is_empty() {
                        drop.iter().for_each(|k| {
                            o.remove(k);
                        });
                        if o.is_empty() {
                            m.remove("new");
                        }
                        m.insert("new_n".into(), json!(drop.len()));
                    }
                }
            }
            3 => {
                if let Some(Value::Array(a)) = m.get("gone") {
                    let l = a.len();
                    m.insert("gone".into(), json!(l));
                }
            }
            _ => {
                m.remove("new");
            }
        }
        step += 1;
        t = finish(m);
    }
    t
}

/// The edge two labelled faces share, as the ref the feature tools take.
fn edge_between(
    rg: &Regen,
    part: Option<&str>,
    keys: &HashMap<&str, &str>,
    a: &str,
    b: &str,
) -> Option<String> {
    for body in bodies_of(rg, part).ok()? {
        let table = body.shape.edge_faces().ok()?;
        let names = super::edge_names(body);
        let key = |f: u32| keys.get(analysis::face_ref(body, f).as_str()).copied();
        for (e, fs) in table.iter().enumerate() {
            let ks: Vec<&str> = fs.iter().filter_map(|&f| key(f)).collect();
            if ks.len() == 2 && ((ks[0] == a && ks[1] == b) || (ks[0] == b && ks[1] == a)) {
                return names.get(e).map(|n| format!("edge:{n}"));
            }
        }
    }
    None
}

/// The digest (or, with `since` a remembered seq, the delta; with `keys`,
/// those face keys' refs, for tools that take refs) for a rebuilt Component.
pub fn digest(
    rg: &Regen,
    part: Option<&str>,
    detail: Detail,
    since: Option<u64>,
    densities: &HashMap<String, f64>,
    ctx: &DigestCtx,
    keys_wanted: Option<&[String]>,
) -> R<Value> {
    let f = facts(rg, part, densities, ctx)?;
    let remember = !ctx.key.is_empty() && ctx.head_seq.is_some();
    let mut mem = memory().lock().map_err(|_| "digest memory poisoned")?;
    let mut scratch = Hist::default();
    // One part's labels are not another's: a part-scoped digest has its own memory.
    let mkey = format!(
        "{}{}",
        ctx.key,
        part.map(|p| format!("#{p}")).unwrap_or_default()
    );
    let hist = if ctx.key.is_empty() {
        &mut scratch
    } else {
        if !mem.contains_key(&mkey) && mem.len() >= KEYS {
            if let Some(k) = mem.keys().next().cloned() {
                mem.remove(&k);
            }
        }
        mem.entry(mkey).or_default()
    };
    let key_list = hist.book.assign(&f.rows);
    let keys: HashMap<&str, &str> = f
        .rows
        .iter()
        .zip(&key_list)
        .map(|(r, k)| (r.r#ref.as_str(), k.as_str()))
        .collect();
    let labels: HashMap<String, String> = f
        .rows
        .iter()
        .zip(&key_list)
        .map(|(r, k)| (k.clone(), r.label.clone()))
        .collect();
    let snap = Snap {
        seq: ctx.head_seq.unwrap_or(0),
        vol: f.vol,
        mass: f.mass,
        values: comparable(&f, &keys),
        tree: f.tree.clone(),
        labels: labels.clone(),
    };
    if let Some(want) = keys_wanted {
        let key_of_ref: HashMap<&str, &str> = keys.clone();
        let mut refs = Map::new();
        for k in want {
            let r = match k.split_once('|') {
                // `f22|f20`: the edge where those two faces meet.
                Some((a, b)) => edge_between(rg, part, &key_of_ref, a.trim(), b.trim()),
                None => f
                    .rows
                    .iter()
                    .zip(&key_list)
                    .find(|(_, kk)| *kk == k)
                    .map(|(r, _)| r.r#ref.clone()),
            };
            refs.insert(
                k.clone(),
                r.map(Value::String).unwrap_or_else(|| json!("none")),
            );
        }
        let mut m = Map::new();
        m.insert("ok".into(), json!(true));
        m.insert("refs".into(), Value::Object(refs));
        finish(&mut m);
        return Ok(Value::Object(m));
    }
    let old = since.and_then(|s| hist.snaps.iter().find(|x| x.seq == s).cloned());
    if remember && !hist.snaps.iter().any(|x| x.seq == snap.seq) {
        hist.snaps.push_back(snap.clone());
        while hist.snaps.len() > SNAPS_PER_KEY {
            hist.snaps.pop_front();
        }
    }
    drop(mem);
    if let (Some(old), Some(_)) = (old, ctx.head_seq) {
        let keys_now: BTreeSet<String> = key_list.iter().cloned().collect();
        let mut m = delta(&old, &snap, &labels, &keys_now, detail);
        fit_delta(&mut m, detail.delta_cap());
        return Ok(Value::Object(m));
    }
    let mut m = full_digest(&f, &keys, &labels, detail, ctx.head_seq);
    if let Some(s) = since {
        m.insert(
            "note".into(),
            json!(format!(
                "no digest at {s} is remembered: this is the whole part"
            )),
        );
    }
    fit(&mut m, detail.cap(), &labels, "L");
    Ok(Value::Object(m))
}
