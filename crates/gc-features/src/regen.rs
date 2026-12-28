//! Exact regeneration of a Component with OCCT, with persistent topological
//! naming.
//!
//! # Naming scheme
//! Every face of every body carries a name derived from what created it:
//! - extrude side faces: `{feature}.side.{sketch entity}`, caps `{feature}.start` / `.end`
//! - revolve: `{feature}.rev.{entity}`; fillet/chamfer faces: `{feature}.fillet.{edge name}`
//! - shell inner faces: `{feature}.offset.{face name}`; holes: `{feature}.hole.{point}.{part}`
//! - faces that survive an operation keep their name (OCCT `Modified`/unchanged
//!   history); split faces get `#2`, `#3`… ordered by centroid.
//!
//! Edges are named by their two adjacent faces (`{faceA}|{faceB}`, sorted),
//! vertices are not referenced yet. References in feature parameters are
//! `face:<name>`, `edge:<name>`, `body:<id>`, so a fillet on "the edge
//! between the top cap and the side made by line l3" survives upstream edits
//! that change sizes, add features before it, or reorder unrelated features.

use crate::params::{parse_ref, ParamError, Params, Ref, Variables};
use crate::sketch::{self, EvaluatedSketch, Frame};
use crate::thread::{self, ThreadInfo};
use gc_core::features::{find, FeatureDef};
use gc_core::{Document, Feature, TabKind};
use gc_occt::{BooleanOp, BooleanOptions, OpResult, Profile, Relation, Segment, Shape, TopoKind};
use gc_sketch::regions::{Region, Seg};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

mod blend; // fillet and chamfer: constant, variable, two-distance and distance-angle
mod booleans;
pub mod cache; // incremental regeneration (perf contract 2026-11-17)
mod context;
mod curves;
pub mod deform; // free-form deform (control cage, lattice)
mod derived;
mod diagnostics; // shell and fillet failures: what failed and the size that works
pub mod digest; // geometry digest for agents: budgeted facts, stable labels, deltas
mod direct; // R7-D
mod form; // R7-E
mod frame;
mod hole; // R8-A: Hole wizard
pub mod impact; // pre-edit blast radius & dry-run diff
mod import;
mod mate; // Component mates (gc-assembly's solver)
mod media;
mod merge;
pub mod mesh_body; // generated mesh bodies (gc-gen candidates)
pub mod multiphysics; // thermal, modal, buckling, fatigue, CFD, beam, nonlinear, drop-impact
pub mod print_features; // 3D-printing & mechanical features
pub mod requirements; // persistent document design requirements
pub mod output; // per-body output cache and content hashes (perf contract)
mod pattern;
mod platform; // height_field_slab, full_round, face_fillet, holed loft
mod project;
mod r6;
mod recognize; // R7-D
mod remove_parts; // drop derived scaffold parts mid-tree
mod revolve; // revolve end conditions
pub mod sheet; // R7-B: sheet metal
mod split;
mod spring; // R7-E
mod surfaces; // R7-A
mod surfacing; // match, blend, fair, unstitch, untrim, reverse normal
mod thin; // thin extrude, revolve and sweep walls
pub mod thread_model; // R8-B: modeled threads, representation levels
mod vertices;
// R7-C: weldments (frame profile library, trim/extend, end caps, gussets, weld beads).
mod weld;
// R7-F: surface analysis and 3D PMI (regen/analysis.rs, regen/pmi.rs).
pub mod analysis;
pub mod dfm;
pub mod fea; // structural analysis (gc-fea) with the 3D-printing criterion
pub mod fea_setup; // faces to hold, load and find again after an edit
pub mod pmi;
mod pmi_notes; // R8-A: hole and thread notes in AP242 // R7-I: design for manufacturing
pub use derived::{
    all_sources, linked_instance_sources, loaded_source, referenced as derived_sources, source_key,
    with_sources, Sources,
};
pub use r6::Member;
pub use vertices::{vertex_names, NamedVertex};

type R<T> = Result<T, String>;

fn occ<T>(r: gc_occt::Result<T>) -> R<T> {
    r.map_err(|e| e.to_string())
}

fn perr(e: ParamError) -> String {
    e.to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BodyKind {
    Solid,
    Sheet,
    Surface,
}

/// Sheet-metal data for flat patterns.
#[derive(Debug, Clone, Serialize)]
pub struct SheetMetal {
    pub thickness: f64,
    pub bend_radius: f64,
    pub k_factor: f64,
    pub frame: Frame,
    /// Base outline in the base frame (mm).
    pub outline: Vec<[f64; 2]>,
    pub flanges: Vec<FlangeInfo>,
    /// R7-B: rules, flat pattern, bend table and checks.
    #[serde(flatten)]
    pub model: sheet::Model,
}

#[derive(Debug, Clone, Serialize)]
pub struct FlangeInfo {
    /// Bend line in the base frame.
    pub a: [f64; 2],
    pub b: [f64; 2],
    pub angle_deg: f64,
    pub length: f64,
}

/// Relative tolerance of a regenerated part's volume integrals (the parts
/// list, BOM and mass tools read it): a shelled free-form loft took 134 s to
/// weigh at the measuring tools' 1e-9 and 13 s at this, for the same volume to
/// 7e-9, and every edit of the part paid it.
pub const REGEN_MASS_EPS: f64 = 1e-6;

#[derive(Clone)]
pub struct Body {
    pub id: String,
    pub name: String,
    pub shape: Shape,
    pub faces: Vec<String>,
    pub kind: BodyKind,
    pub sheet: Option<SheetMetal>,
    /// Colour from an imported file (sRGB 0..1); the Component's own
    /// `parts` collection overrides it.
    pub color: Option<[f32; 3]>,
    /// Face descriptors and mass known in advance (imports), valid while
    /// `shape` is still that shape.
    pub pre: Option<std::rc::Rc<Precomputed>>,
}

pub struct Precomputed {
    pub shape: Shape,
    pub faces: Option<Vec<gc_occt::FaceDescriptor>>,
    pub mass: Option<gc_occt::MassProperties>,
    /// Display mesh deflections (linear mm, angular rad) the cached mesh was made with.
    pub mesh: (f64, f64),
    /// Faces the imported file coloured on their own (face index, sRGB 0..1).
    pub face_colors: Vec<(u32, [f32; 3])>,
}

impl Body {
    fn precomputed(&self) -> Option<&Precomputed> {
        self.pre.as_deref().filter(|p| p.shape.is_same(&self.shape))
    }

    /// Face descriptors: precomputed when the body is unchanged since import,
    /// and for the faces it still shares with the import when a feature
    /// changed it since (only the faces it made are measured).
    pub fn face_descriptors(&self) -> Vec<gc_occt::FaceDescriptor> {
        if let Some(f) = self.precomputed().and_then(|p| p.faces.clone()) {
            return f;
        }
        if let Some((p, since)) = self.since_import() {
            if let Some(pre) = &p.faces {
                if let Ok(fresh) = self.shape.faces_at(&since.made) {
                    if fresh.len() == since.made.len() {
                        let mut fresh = fresh.into_iter();
                        let all: Option<Vec<_>> = since
                            .old_of
                            .iter()
                            .enumerate()
                            .map(|(i, o)| match o {
                                Some(o) => pre.get(*o).cloned().map(|mut d| {
                                    d.index = i as u32;
                                    d
                                }),
                                None => fresh.next(),
                            })
                            .collect();
                        if let Some(all) = all {
                            return all;
                        }
                    }
                }
            }
        }
        self.shape.faces().unwrap_or_default()
    }

    /// Volume, area, centre and inertia: the import's when the body is
    /// unchanged since import; when a feature changed it since, the import's
    /// less the faces it lost plus the faces it made (B-rep integration of
    /// a part with hundreds of faces takes about a second; of the few faces a
    /// fillet changes, milliseconds).
    pub fn mass(&self) -> Option<gc_occt::MassProperties> {
        if let Some(p) = self.precomputed() {
            if let Some(m) = p.mass {
                return Some(m);
            }
        }
        // Worth it while fewer faces changed than the part has.
        if let Some((p, since)) = self
            .since_import()
            .filter(|(_, s)| s.gone.len() + s.made.len() <= s.old_of.len())
        {
            if let Some(m) = p.mass.filter(|m| m.volume > 0.0) {
                let gone = p.shape.faces_mass(&since.gone, m.center_of_mass);
                let made = self.shape.faces_mass(&since.made, m.center_of_mass);
                if let (Ok(g), Ok(n)) = (gone, made) {
                    let r = m.with_faces(&g, &n);
                    if r.volume > 0.0 && r.volume.is_finite() {
                        return Some(r);
                    }
                }
            }
        }
        self.shape.mass_properties_with(REGEN_MASS_EPS).ok()
    }

    /// Colours the imported file gave single faces, by this body's face
    /// index: kept on the faces a feature left as they were.
    fn face_colors(&self) -> Vec<(u32, [f32; 3])> {
        if let Some(p) = self.precomputed() {
            return p.face_colors.clone();
        }
        let Some(p) = self.pre.as_deref().filter(|p| !p.face_colors.is_empty()) else {
            return Vec::new();
        };
        let Some((_, since)) = self.since_import() else {
            return Vec::new();
        };
        since
            .old_of
            .iter()
            .enumerate()
            .filter_map(|(i, o)| {
                let o = (*o)? as u32;
                p.face_colors
                    .iter()
                    .find(|(f, _)| *f == o)
                    .map(|(_, c)| (i as u32, *c))
            })
            .collect()
    }

    /// Faces still the import's after features changed the body (None when
    /// it is unchanged since import, not imported, or all new).
    #[doc(hidden)]
    pub fn faces_kept_from_import(&self) -> Option<usize> {
        self.since_import()
            .map(|(_, s)| s.old_of.iter().flatten().count())
    }

    /// How this body's faces relate to the import it came from, when a
    /// feature changed it since and some faces are still the import's.
    fn since_import(&self) -> Option<(&Precomputed, SinceImport)> {
        let p = self.pre.as_deref()?;
        if p.shape.is_same(&self.shape) {
            return None;
        }
        let old = p.shape.face_identities().ok()?;
        let new = self.shape.face_identities().ok()?;
        let index: HashMap<&[u64], usize> = old
            .iter()
            .enumerate()
            .map(|(i, v)| (v.as_slice(), i))
            .collect();
        let old_of: Vec<Option<usize>> = new
            .iter()
            .map(|v| index.get(v.as_slice()).copied())
            .collect();
        if old_of.iter().all(Option::is_none) {
            return None;
        }
        let mut used = vec![false; old.len()];
        for &o in old_of.iter().flatten() {
            used[o] = true;
        }
        let gone = (0..old.len() as u32)
            .filter(|&i| !used[i as usize])
            .collect();
        let made = (0..new.len() as u32)
            .filter(|&i| old_of[i as usize].is_none())
            .collect();
        Some((p, SinceImport { old_of, gone, made }))
    }
}

/// [`Body::since_import`]: face `i` of the body is face `old_of[i]` of the
/// import (`None`: a face a feature made); `gone` are import faces it lost,
/// `made` its faces without an import face.
struct SinceImport {
    old_of: Vec<Option<usize>>,
    gone: Vec<u32>,
    made: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HoleInfo {
    pub feature: String,
    pub point: [f64; 3],
    pub axis: [f64; 3],
    pub standard: String,
    pub size: String,
    pub kind: String,
    pub callout: String,
    /// The hole as a drawing `HoleSpec` (gc-drawing), for automatic callouts.
    pub spec: serde_json::Value,
    // R8-A: the callout as lines (gc-core's formatter), the part a hole
    // series segment cuts, the thread as written and the drill diameter.
    pub callout_lines: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    pub drill: f64,
}

/// Parameters of a cosmetic thread. The curves are rebuilt from the face at
/// output time, so they follow a later move of the body.
#[derive(Default, Clone)]
struct ThreadMark {
    feature: String,
    body: String,
    face: String,
    length: f64,
    designation: String,
    /// Empty uses the standard class for the side the face is on.
    class: String,
    nominal: f64,
    pitch: f64,
    class_internal: &'static str,
    class_external: &'static str,
    // R8-A: a tapped hole's drill direction (the thread starts where the tap
    // enters; `None` measures from the lower end), hand (`right`/`left`, also
    // what a modeled thread winds) and thread family (`iso_metric`, `npt` …,
    // which picks a modeled thread's profile).
    dir: Option<[f64; 3]>,
    hand: &'static str,
    family: &'static str,
    // R8-B: representation, starts, start angle, runout, flip (regen/thread_model.rs).
    model: thread_model::MarkModel,
}

#[derive(Debug, Clone, Serialize)]
pub struct FeatureStatus {
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Feature-specific data for the UI (e.g. a script's declared parameters).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
    /// How long this feature took to rebuild, ms (rounded to 0.01): the
    /// rebuild profile the assistant reads to suggest performance fixes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms: Option<f64>,
}

/// Equal when the outcome is: the timing differs on every run, so it is left out.
impl PartialEq for FeatureStatus {
    fn eq(&self, o: &Self) -> bool {
        self.status == o.status && self.message == o.message && self.data == o.data
    }
}

#[derive(Clone)]
pub struct Regen {
    pub bodies: Vec<Body>,
    pub status: BTreeMap<String, FeatureStatus>,
    /// Shared so a regeneration checkpoint (regen/cache.rs) copies pointers.
    pub sketches: HashMap<String, std::rc::Rc<EvaluatedSketch>>,
    /// Frames of plane features (`feature:<id>`).
    pub planes: HashMap<String, Frame>,
    pub holes: Vec<HoleInfo>,
    /// Cosmetic threads. Realized from the current faces at output time, so a
    /// later transform moves the graphic with the solid.
    thread_marks: Vec<ThreadMark>,
    /// Cutting tools of remove-type features, for patterns and mirrors.
    tools: HashMap<String, Vec<Shape>>,
    /// Tools that add-type features fused into an existing part, for the same.
    adds: HashMap<String, Vec<Shape>>,
    /// Indices into `holes` that each feature made, so a pattern repeats callouts.
    holes_by_feature: HashMap<String, Vec<usize>>,
    /// Feature names, for messages that point at another feature.
    feature_names: FeatureNames,
    /// The order features rebuilt in (a pattern repeats its features' tools in that order).
    seq: HashMap<String, usize>,
    vars: Variables,
    feature_data: HashMap<String, serde_json::Value>,
    /// Booleans that changed nothing, and which sketches lie on faces (regen/booleans.rs).
    book: booleans::Book,
    /// Curves, frames, aliases, contexts and Derived (regen/r6.rs).
    r6: r6::State,
    /// R8-B: modeled threads (regen/thread_model.rs).
    tm: thread_model::State,
}

/// Every feature's name, for messages that point at another feature. A
/// feature can name one that comes after it, so the names it looked up are
/// recorded: a regeneration checkpoint (regen/cache.rs) is reused only while
/// they read the same.
#[derive(Clone, Default)]
pub(crate) struct FeatureNames {
    map: HashMap<String, String>,
    read: std::cell::RefCell<Vec<(String, Option<String>)>>,
}

impl FeatureNames {
    fn new(map: HashMap<String, String>) -> Self {
        FeatureNames {
            map,
            read: Default::default(),
        }
    }

    pub(crate) fn get(&self, id: &str) -> Option<&String> {
        let v = self.map.get(id);
        self.read.borrow_mut().push((id.to_string(), v.cloned()));
        v
    }

    pub(crate) fn contains_key(&self, id: &str) -> bool {
        self.get(id).is_some()
    }

    /// The lookups since the last call.
    fn take_reads(&self) -> Vec<(String, Option<String>)> {
        std::mem::take(&mut *self.read.borrow_mut())
    }

    /// True when every lookup in `reads` gives the same answer here.
    fn agrees(&self, reads: &[(String, Option<String>)]) -> bool {
        reads.iter().all(|(id, v)| self.map.get(id) == v.as_ref())
    }
}

// ---------------------------------------------------------------- naming helpers

fn centroid_key(c: [f64; 3]) -> (i64, i64, i64) {
    (
        (c[0] * 1e4).round() as i64,
        (c[1] * 1e4).round() as i64,
        (c[2] * 1e4).round() as i64,
    )
}

/// Make names unique: duplicates become `name`, `name#2`, … ordered by centroid.
fn dedupe(shape: &Shape, names: &mut [String]) {
    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, n) in names.iter().enumerate() {
        groups.entry(n.clone()).or_default().push(i);
    }
    if groups.values().all(|v| v.len() == 1) {
        return;
    }
    let cents: Vec<[f64; 3]> = shape
        .faces()
        .map(|f| f.iter().map(|d| d.centroid).collect())
        .unwrap_or_default();
    for (name, mut idx) in groups {
        if idx.len() < 2 {
            continue;
        }
        idx.sort_by_key(|&i| cents.get(i).copied().map(centroid_key).unwrap_or_default());
        for (k, &i) in idx.iter().enumerate().skip(1) {
            names[i] = format!("{name}#{}", k + 1);
        }
    }
}

/// Edge names of a body: sorted adjacent face names, deduplicated by midpoint.
pub fn edge_names(body: &Body) -> Vec<String> {
    let n = body.shape.count(TopoKind::Edge);
    let mids: Vec<[f64; 3]> = body
        .shape
        .edges()
        .map(|e| e.iter().map(|d| d.mid).collect())
        .unwrap_or_default();
    let table = body.shape.edge_faces().unwrap_or_default();
    let mut names: Vec<String> = (0..n)
        .map(|e| {
            let mut fs: Vec<&str> = table
                .get(e)
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|f| body.faces.get(f as usize).map(String::as_str))
                .collect();
            fs.sort_unstable();
            fs.dedup();
            fs.join("|")
        })
        .collect();
    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, nme) in names.iter().enumerate() {
        groups.entry(nme.clone()).or_default().push(i);
    }
    for (name, mut idx) in groups {
        if idx.len() < 2 {
            continue;
        }
        idx.sort_by_key(|&i| mids.get(i).copied().map(centroid_key).unwrap_or_default());
        for (k, &i) in idx.iter().enumerate().skip(1) {
            names[i] = format!("{name}#{}", k + 1);
        }
    }
    names
}

/// Name the faces of an operation result from the inputs' names and history.
/// `edge_names_of[k]` are the edge names of input k (for generated faces).
/// A loft as its `continuity` and `joints` parameters ask: `auto` (or a
/// document from before they existed) lofts as before, ruled or smooth.
fn loft_shape(wires: &[Shape], solid: bool, p: &Params) -> R<OpResult> {
    let cont = p.choice("continuity");
    let joints = p.text("joints").trim();
    if (cont.is_empty() || cont == "auto") && joints.is_empty() {
        return occ(Shape::loft(wires, solid, p.bool("ruled")));
    }
    let parse = |s: &str| {
        gc_occt::LoftContinuity::parse(s.trim())
            .ok_or_else(|| format!("continuity `{}` is not g0, g1 or g2", s.trim()))
    };
    let continuity = if cont.is_empty() || cont == "auto" {
        gc_occt::LoftContinuity::G2
    } else {
        parse(cont)?
    };
    let list: Vec<gc_occt::LoftContinuity> = if joints.is_empty() {
        Vec::new()
    } else {
        joints.split(',').map(parse).collect::<R<_>>()?
    };
    let inner = wires.len().saturating_sub(2);
    if list.len() > inner {
        return Err(format!(
            "joints lists {} continuities but the loft has {inner} inner section{}",
            list.len(),
            if inner == 1 { "" } else { "s" }
        ));
    }
    let smooth = continuity != gc_occt::LoftContinuity::G0
        || list.iter().any(|c| *c != gc_occt::LoftContinuity::G0);
    occ(Shape::loft_with(
        wires,
        solid,
        &gc_occt::LoftOptions {
            continuity,
            joints: list,
            smooth_closures: smooth,
        },
    ))
}

fn propagate(
    res: &OpResult,
    input_faces: &[&[String]],
    input_edges: &[Vec<String>],
    fid: &str,
    generated: &str,
) -> Vec<String> {
    let n = res.shape.count(TopoKind::Face);
    let mut names: Vec<String> = (0..n as u32)
        .map(|f| {
            let origins = res.history.face_origins(f);
            // Prefer a surviving face, then a face generated from a named face/edge.
            let best = origins
                .iter()
                .find(|o| o.from_face && o.relation != Relation::Generated)
                .or_else(|| origins.iter().find(|o| o.from_face))
                .or_else(|| origins.first());
            match best {
                Some(o) if o.from_face && o.relation != Relation::Generated => input_faces
                    .get(o.input)
                    .and_then(|v| v.get(o.index as usize))
                    .cloned()
                    .unwrap_or_else(|| format!("{fid}.f{f}")),
                Some(o) if o.from_face => {
                    let src = input_faces
                        .get(o.input)
                        .and_then(|v| v.get(o.index as usize))
                        .cloned()
                        .unwrap_or_default();
                    format!("{fid}.{generated}.{src}")
                }
                Some(o) => {
                    let src = input_edges
                        .get(o.input)
                        .and_then(|v| v.get(o.index as usize))
                        .cloned()
                        .unwrap_or_default();
                    format!("{fid}.{generated}.{src}")
                }
                None => format!("{fid}.f{f}"),
            }
        })
        .collect();
    for &f in &res.first_faces {
        if let Some(n) = names.get_mut(f as usize) {
            *n = format!("{fid}.start");
        }
    }
    for &f in &res.last_faces {
        if let Some(n) = names.get_mut(f as usize) {
            *n = format!("{fid}.end");
        }
    }
    dedupe(&res.shape, &mut names);
    names
}

// ---------------------------------------------------------------- geometry helpers

fn to_occ_frame(f: &Frame) -> gc_occt::Frame {
    gc_occt::Frame::with_x(f.origin, f.n, f.x)
}

fn seg_to_occ(s: &Seg) -> Segment {
    match s {
        Seg::Line { a, b, .. } => Segment::Line { from: *a, to: *b },
        Seg::Arc {
            a, b, center, ccw, ..
        } => {
            if (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9 {
                Segment::Circle {
                    center: *center,
                    radius: (a[0] - center[0]).hypot(a[1] - center[1]),
                }
            } else {
                Segment::ArcCenter {
                    center: *center,
                    start: *a,
                    end: *b,
                    ccw: *ccw,
                }
            }
        }
        Seg::Ellipse {
            a,
            b,
            center,
            major,
            ratio,
            ccw,
            ..
        } => Segment::EllipseArc {
            center: *center,
            major: *major,
            ratio: *ratio,
            start: *a,
            end: *b,
            ccw: *ccw,
        },
        Seg::Spline {
            degree,
            poles,
            knots,
            u0,
            u1,
            ..
        } => Segment::BSpline {
            degree: *degree,
            poles: poles.clone(),
            knots: knots.clone(),
            u0: *u0,
            u1: *u1,
        },
    }
}

/// A sketch region as an OCCT face plus the sketch entity behind each face edge.
fn region_face(sk: &EvaluatedSketch, r: &Region) -> R<(Shape, Vec<String>)> {
    // Full circles and ellipses come out of region detection as two halves
    // of one entity; merge them back into one closed curve so OCCT gets a
    // clean loop (and the side face one edge).
    let to_loop = |segs: &[Seg]| -> Vec<Segment> {
        if segs.len() == 2 && segs[0].entity() == segs[1].entity() {
            match (&segs[0], &segs[1]) {
                (Seg::Arc { center, r, .. }, Seg::Arc { .. }) => {
                    return vec![Segment::Circle {
                        center: *center,
                        radius: *r,
                    }];
                }
                (
                    Seg::Ellipse {
                        center,
                        major,
                        ratio,
                        ..
                    },
                    Seg::Ellipse { .. },
                ) => {
                    return vec![Segment::Ellipse {
                        center: *center,
                        major: *major,
                        ratio: *ratio,
                    }];
                }
                _ => {}
            }
        }
        segs.iter().map(seg_to_occ).collect()
    };
    let mut p = Profile::new(to_occ_frame(&sk.frame)).with_loop(to_loop(&r.outer.segs));
    for h in &r.holes {
        p = p.with_loop(to_loop(&h.segs));
    }
    let face = occ(p.face())?;
    // Tag face edges with the closest sketch segment (by edge midpoint).
    let all: Vec<&Seg> = r
        .outer
        .segs
        .iter()
        .chain(r.holes.iter().flat_map(|h| h.segs.iter()))
        .collect();
    let edges = occ(face.edges())?;
    let tags = edges
        .iter()
        .map(|e| {
            let m = sk.frame.to_plane(e.mid);
            all.iter()
                .min_by(|x, y| seg_dist(x, m).total_cmp(&seg_dist(y, m)))
                .map(|s| s.entity().to_string())
                .unwrap_or_default()
        })
        .collect();
    Ok((face, tags))
}

fn seg_dist(s: &Seg, p: [f64; 2]) -> f64 {
    match s {
        Seg::Line { a, b, .. } => {
            let d = [b[0] - a[0], b[1] - a[1]];
            let l2 = (d[0] * d[0] + d[1] * d[1]).max(1e-300);
            let t = (((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2).clamp(0.0, 1.0);
            (p[0] - a[0] - d[0] * t).hypot(p[1] - a[1] - d[1] * t)
        }
        Seg::Arc { center, r, .. } => ((p[0] - center[0]).hypot(p[1] - center[1]) - r).abs(),
        Seg::Ellipse { .. } | Seg::Spline { .. } => {
            // Distance to the piece sampled densely: enough to tell which
            // sketch curve an edge midpoint lies on.
            let mut pts = gc_sketch::regions::Loop {
                segs: vec![s.clone()],
            }
            .polyline();
            pts.push(s.end());
            pts.windows(2)
                .map(|w| {
                    seg_dist(
                        &Seg::Line {
                            a: w[0],
                            b: w[1],
                            entity: String::new(),
                        },
                        p,
                    )
                })
                .fold(f64::MAX, f64::min)
        }
    }
}

/// R7-B: length of a vector.
fn norm_len3(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}

fn norm(v: [f64; 3]) -> [f64; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-300);
    [v[0] / l, v[1] / l, v[2] / l]
}
fn scale(v: [f64; 3], s: f64) -> [f64; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}
fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Whether extrude `f` reads `flip` with the old rule.
///
/// SAVED-DOCUMENT BEHAVIOUR. Before `flip_rule` (gc-core features.rs) a Remove
/// extrude went against the sketch normal by default and `flip` sent it along
/// the normal: the opposite of New, Add and Intersect, where `flip` means
/// against it. Callers of the MCP API found out only from bounding boxes. Rule
/// 2 gives `flip` one meaning, "against the sketch normal", for every
/// operation (what the app's preview arrow always drew). An extrude without
/// the stamp, or with 1, was saved under the old rule and keeps it, so its
/// geometry does not move; the app and the MCP tools write 2 into new ones
/// (they fill every catalogue default). Features made from sparse parameters
/// (raw `apply_ops`, the Python SDK, generated trees) stay on the old rule.
pub fn extrude_flip_legacy(f: &Feature) -> bool {
    !matches!(f.params.get("flip_rule"), Some(gc_core::ParamValue::Json(v)) if v.as_i64().is_some_and(|n| n >= 2))
}

/// A rule stamp's value: 1 when the feature was saved without it.
///
/// SAVED-DOCUMENT BEHAVIOUR, as `flip_rule`: a fix that moves geometry is read only
/// from features stamped with its rule. The app and the MCP tools fill every catalogue
/// default into a new feature, so new ones get the fix; saved and sparse ones (raw
/// `apply_ops`, the Python SDK) keep the geometry they had. `draft_rule` 2: a draft
/// against the sketch normal narrows too (it widened). `plane_rule` 2: an offset plane
/// with an angle turns, then moves along its own normal (it moved, then turned).
pub fn rule_stamp(f: &Feature, key: &str) -> i64 {
    match f.params.get(key) {
        Some(gc_core::ParamValue::Json(v)) => v.as_i64().unwrap_or(1),
        _ => 1,
    }
}

fn bbox_overlap(a: &Shape, b: &Shape) -> bool {
    match (a.bounding_box_fast(), b.bounding_box_fast()) {
        (Ok(Some(x)), Ok(Some(y))) => {
            (0..3).all(|i| x.min[i] <= y.max[i] + 1e-6 && y.min[i] <= x.max[i] + 1e-6)
        }
        _ => true,
    }
}

impl Frame {
    /// World point → plane coordinates.
    pub fn to_plane(&self, w: [f64; 3]) -> [f64; 2] {
        let d = sub(w, self.origin);
        [dot(d, self.x), dot(d, self.y)]
    }
}

// ---------------------------------------------------------------- regeneration

impl Regen {
    fn body_index(&self, id: &str) -> Option<usize> {
        self.bodies.iter().position(|b| b.id == id)
    }

    /// (body index, face index) of a face ref (`face:<name>` or a known alias).
    pub fn find_face(&self, name: &str) -> Option<(usize, u32)> {
        let name = name.strip_prefix("face:").unwrap_or(name);
        self.find_face_named(name)
            .or_else(|| self.face_alias(name).and_then(|a| self.find_face_named(a)))
    }

    fn find_face_named(&self, name: &str) -> Option<(usize, u32)> {
        self.bodies.iter().enumerate().find_map(|(bi, b)| {
            b.faces
                .iter()
                .position(|f| f == name)
                .map(|fi| (bi, fi as u32))
        })
    }

    fn find_edge(&self, name: &str) -> Option<(usize, u32)> {
        let name = name.strip_prefix("edge:").unwrap_or(name);
        self.find_edge_named(name).or_else(|| {
            self.edge_aliases(name)
                .iter()
                .find_map(|a| self.find_edge_named(a))
        })
    }

    fn find_edge_named(&self, name: &str) -> Option<(usize, u32)> {
        // An edge's name starts with the name of one of its body's faces
        // (edge_names): only bodies with such a face are named, not every
        // body before it (naming the edges of an imported assembly's
        // hundreds of parts took most of a fillet's rebuild).
        let anonymous = name.is_empty() || name.starts_with('#');
        self.bodies.iter().enumerate().find_map(|(bi, b)| {
            if !anonymous
                && !b
                    .faces
                    .iter()
                    .any(|f| !f.is_empty() && name.starts_with(f.as_str()))
            {
                return None;
            }
            edge_names(b)
                .iter()
                .position(|e| e == name)
                .map(|ei| (bi, ei as u32))
        })
    }

    /// Frame for a plane reference: principal planes, plane features, planar faces.
    pub fn plane_frame(&self, r: &str) -> R<Frame> {
        match parse_ref(r) {
            Ref::Plane(p) => Frame::principal(p).ok_or_else(|| format!("unknown plane `{p}`")),
            Ref::Frame(f) => Frame::parse(f),
            Ref::Feature(f) => self
                .planes
                .get(f)
                .copied()
                .ok_or_else(|| "plane feature not found".to_string()),
            Ref::Face(f) => {
                let (bi, fi) = self
                    .find_face(f)
                    .ok_or_else(|| format!("face `{f}` no longer exists"))?;
                let d = occ(self.bodies[bi].shape.faces())?;
                let fd = &d[fi as usize];
                let n = fd.normal.ok_or("face is not planar")?;
                if !matches!(fd.surface, gc_occt::SurfaceType::Plane) {
                    return Err("sketches need a planar face".into());
                }
                Ok(Frame::from_normal(fd.centroid, n))
            }
            Ref::Context(c) => self.context_plane(c),
            _ => Err(format!("`{r}` is not a plane")),
        }
    }

    /// World millimetre of a point reference: sketch points, and since R6
    /// vertices, circle centres, 3D sketch and in-context points (r6.rs).
    fn point_at(&self, r: &str) -> R<[f64; 3]> {
        self.world_point(r)
    }

    fn first_ref<'a>(p: &'a Params<'a>, key: &str) -> R<&'a str> {
        p.required_refs(key)
            .map_err(perr)?
            .first()
            .map(String::as_str)
            .ok_or_else(|| format!("{key} is empty"))
    }

    /// Construction plane from the Plane feature's method.
    fn plane_feature(&self, p: &Params<'_>, plane_rule: i64) -> R<Frame> {
        let method = match p.choice("method") {
            "" => "offset",
            m => m,
        };
        match method {
            "offset" | "" => {
                let base = self.plane_frame(
                    p.refs("reference")
                        .first()
                        .map(String::as_str)
                        .unwrap_or("plane:top"),
                )?;
                let (d, angle) = (
                    p.length("offset").map_err(perr)?,
                    p.angle("angle").map_err(perr)?,
                );
                Ok(if plane_rule >= 2 {
                    base.offset(d, angle)
                } else {
                    base.offset_then_turn(d, angle)
                })
            }
            "angled" => {
                let (o, d) = self.axis(Self::first_ref(p, "axis")?)?;
                let reference = self.plane_frame(Self::first_ref(p, "reference")?)?;
                Frame::angled(
                    o,
                    d,
                    &reference,
                    p.angle("angle").map_err(perr)?,
                    p.bool("flip"),
                )
            }
            "tangent" => self.tangent_plane(p),
            "mid" => {
                let sides = p.required_refs("sides").map_err(perr)?;
                if sides.len() < 2 {
                    return Err("mid plane needs two planes".into());
                }
                let a = self.plane_frame(&sides[0])?;
                let b = self.plane_frame(&sides[1])?;
                Frame::midway(&a, &b, p.bool("flip"))
            }
            "three_point" => {
                let pts = p.required_refs("points").map_err(perr)?;
                if pts.len() < 3 {
                    return Err("three-point plane needs three points".into());
                }
                Frame::through_points(
                    self.point_at(&pts[0])?,
                    self.point_at(&pts[1])?,
                    self.point_at(&pts[2])?,
                )
            }
            "point_line" => {
                let at = self.point_at(Self::first_ref(p, "point")?)?;
                let (o, d) = self.axis(Self::first_ref(p, "axis")?)?;
                Frame::through_point_and_line(at, o, d)
            }
            "point_plane" => {
                let at = self.point_at(Self::first_ref(p, "point")?)?;
                let other = self.plane_frame(Self::first_ref(p, "reference")?)?;
                Ok(Frame::parallel_through(at, &other))
            }
            "normal" => {
                let at = self.point_at(Self::first_ref(p, "point")?)?;
                let (_, d) = self.axis(Self::first_ref(p, "axis")?)?;
                Frame::normal_to(at, d)
            }
            other => Err(format!("unknown plane method `{other}`")),
        }
    }

    /// Tangent plane on a curved face (cylinder, cone, sphere, torus or freeform surface),
    /// oriented by `reference` + `angle` + `flip`, or passing through `tangent_point`.
    fn tangent_plane(&self, p: &Params<'_>) -> R<Frame> {
        let face_ref = Self::first_ref(p, "face")?;
        let face_name = match parse_ref(face_ref) {
            Ref::Face(name) => name,
            _ => return Err("tangent plane needs a curved face".into()),
        };
        let (bi, fi) = self
            .find_face(face_name)
            .ok_or_else(|| format!("face `{face_name}` no longer exists"))?;
        let faces = occ(self.bodies[bi].shape.faces())?;
        let fd = faces
            .get(fi as usize)
            .ok_or_else(|| format!("face `{face_name}` no longer exists"))?;
        let reference = self.plane_frame(
            p.refs("reference")
                .first()
                .map(String::as_str)
                .unwrap_or("plane:top"),
        )?;
        let angle = p.angle("angle").map_err(perr)?;
        let flip = p.bool("flip");
        let through_point = match p.refs("tangent_point").first() {
            Some(r) => Some(self.point_at(r)?),
            None => None,
        };

        use gc_occt::SurfaceType as S;
        match fd.surface {
            S::Plane => Err(
                "tangent plane needs a curved face (cylinder, cone, sphere, torus or curved surface); use Offset for a flat face"
                    .into(),
            ),
            S::Cylinder => {
                let ax = fd.axis.ok_or("cylindrical face has no axis")?;
                let radius = fd.radius.ok_or("cylindrical face has no radius")?;
                Frame::tangent_cylinder(
                    ax.origin,
                    ax.dir,
                    radius,
                    fd.centroid,
                    &reference,
                    through_point,
                    angle,
                    flip,
                )
            }
            S::Cone => {
                let ax = fd.axis.ok_or("conical face has no axis")?;
                let radius = fd.radius.ok_or("conical face has no radius")?;
                let semi_angle = fd.semi_angle.ok_or("conical face has no semi-angle")?;
                Frame::tangent_cone(
                    ax.origin,
                    ax.dir,
                    radius,
                    semi_angle,
                    fd.centroid,
                    &reference,
                    through_point,
                    angle,
                    flip,
                )
            }
            S::Sphere => {
                let ax = fd.axis.ok_or("spherical face has no centre")?;
                let radius = fd.radius.ok_or("spherical face has no radius")?;
                Frame::tangent_sphere(ax.origin, radius, &reference, through_point, angle, flip)
            }
            S::Torus => {
                let ax = fd.axis.ok_or("toroidal face has no axis")?;
                let major = fd.radius.ok_or("toroidal face has no major radius")?;
                let minor = fd.minor_radius.ok_or("toroidal face has no minor radius")?;
                Frame::tangent_torus(
                    ax.origin,
                    ax.dir,
                    major,
                    minor,
                    &reference,
                    through_point,
                    angle,
                    flip,
                )
            }
            _ => {
                // Freeform curved face (BSpline, SurfaceOfRevolution, Extrusion, Offset):
                // project probe point onto the exact face and evaluate its normal.
                let probe = through_point.unwrap_or(fd.centroid);
                let origin = self.bodies[bi]
                    .shape
                    .face_distance_to_point(fi, probe)
                    .map(|d| d.point_on_a)
                    .unwrap_or(fd.centroid);
                let sampled_normal = if through_point.is_some() {
                    self.bodies[bi]
                        .shape
                        .face_uv(fi, 9, 9)
                        .ok()
                        .and_then(|uv| {
                            uv.points
                                .iter()
                                .zip(uv.normals.iter())
                                .min_by(|(a, _), (b, _)| {
                                    let da = (a[0] - origin[0]).powi(2)
                                        + (a[1] - origin[1]).powi(2)
                                        + (a[2] - origin[2]).powi(2);
                                    let db = (b[0] - origin[0]).powi(2)
                                        + (b[1] - origin[1]).powi(2)
                                        + (b[2] - origin[2]).powi(2);
                                    da.total_cmp(&db)
                                })
                                .map(|(_, n)| *n)
                        })
                } else {
                    None
                };
                let mut n = sampled_normal
                    .or(fd.normal)
                    .ok_or("could not compute a surface normal on this face")?;
                if flip {
                    n = [-n[0], -n[1], -n[2]];
                }
                Ok(Frame::from_normal(origin, n))
            }
        }
    }

    /// Axis (point, unit direction) for an axis reference.
    fn axis(&self, r: &str) -> R<([f64; 3], [f64; 3])> {
        match parse_ref(r) {
            Ref::Axis("x") => Ok(([0.0; 3], [1.0, 0.0, 0.0])),
            Ref::Axis("y") => Ok(([0.0; 3], [0.0, 1.0, 0.0])),
            Ref::Axis("z") => Ok(([0.0; 3], [0.0, 0.0, 1.0])),
            Ref::SketchLine { sketch, entity } => {
                let sk = self.sketches.get(sketch).ok_or("sketch not found")?;
                let (p, d) = sk.line_axis(entity).ok_or("not a sketch line")?;
                Ok((p, norm(d)))
            }
            Ref::Edge(e) => {
                let (bi, ei) = self
                    .find_edge(e)
                    .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                let d = occ(self.bodies[bi].shape.edges())?;
                let ed = &d[ei as usize];
                if let Some(dir) = ed.direction {
                    Ok((ed.start, norm(dir)))
                } else if let Some(c) = &ed.circle {
                    Ok((c.center, norm(c.axis)))
                } else {
                    Err("axis edge must be straight or circular".into())
                }
            }
            // A round face turns about its axis; a flat one points along its normal.
            Ref::Face(f) => {
                let (bi, fi) = self
                    .find_face(f)
                    .ok_or_else(|| format!("face `{f}` no longer exists"))?;
                let d = occ(self.bodies[bi].shape.faces())?;
                let fd = &d[fi as usize];
                match (&fd.axis, fd.normal, fd.surface) {
                    (Some(a), _, _) => Ok((a.origin, norm(a.dir))),
                    (None, Some(n), gc_occt::SurfaceType::Plane) => Ok((fd.centroid, norm(n))),
                    _ => {
                        Err("pick a flat face for its normal, or a round face for its axis".into())
                    }
                }
            }
            _ => Err(format!("`{r}` is not an axis")),
        }
    }

    /// Profile faces (with side-face tags) for region / face references.
    fn profiles(&self, refs: &[String]) -> R<Vec<(Shape, Vec<String>, Frame)>> {
        let mut out = Vec::new();
        for r in refs {
            match parse_ref(r) {
                Ref::Region { sketch, region } => {
                    let sk = self
                        .sketches
                        .get(sketch)
                        .ok_or("sketch not found (is it suppressed?)")?;
                    let reg = sk.region(region).ok_or_else(|| {
                        format!("region `{region}` no longer exists — reselect it")
                    })?;
                    let (f, tags) = region_face(sk, reg)?;
                    out.push((f, tags, sk.frame));
                }
                Ref::Face(name) => {
                    let (bi, fi) = self
                        .find_face(name)
                        .ok_or_else(|| format!("face `{name}` no longer exists"))?;
                    let frame = self.plane_frame(r)?;
                    let face = occ(self.bodies[bi].shape.face(fi))?;
                    let n = face.count(TopoKind::Edge);
                    out.push((
                        face,
                        (0..n).map(|i| format!("{name}.e{i}")).collect(),
                        frame,
                    ));
                }
                _ => return Err(format!("`{r}` cannot be extruded")),
            }
        }
        Ok(out)
    }

    /// A revolve profile must lie in a plane through the axis, on one side of it. OCCT
    /// does not refuse the others: a Top-plane region revolved about Z kept a regeneration
    /// worker at 100% CPU for good (book 3D-39), and one crossing the axis makes a solid
    /// that passes through itself.
    fn revolvable(&self, r: &str, face: &Shape, frame: &Frame, o: [f64; 3], d: [f64; 3]) -> R<()> {
        let what = || match parse_ref(r) {
            Ref::Region { sketch, .. } => format!(
                "the region of {}",
                self.feature_names
                    .get(sketch)
                    .map(String::as_str)
                    .unwrap_or("its sketch")
            ),
            // Thin profiles are walls built from the picks, not a pick themselves.
            _ if r.is_empty() => "the thin wall".to_string(),
            _ => "the face".to_string(),
        };
        let pts: Vec<[f64; 3]> = occ(face.edge_samples(0.05))?
            .into_iter()
            .flatten()
            .collect();
        let size = pts
            .iter()
            .map(|q| dot(sub(*q, o), sub(*q, o)).sqrt())
            .fold(1.0, f64::max);
        let tol = 1e-6 * size;
        let off_plane = dot(sub(o, frame.origin), frame.n).abs();
        if dot(frame.n, d).abs() > 1e-6 || off_plane > tol {
            return Err(format!(
                "{} is not in a plane through the axis, so it cannot revolve about it: sketch the profile on a plane that contains the axis, or pick an axis in the profile's plane",
                what()
            ));
        }
        // Signed distance from the axis, across it in the profile's plane.
        let across = cross(frame.n, d);
        let (lo, hi) = pts.iter().fold((0.0f64, 0.0f64), |(lo, hi), q| {
            let s = dot(sub(*q, o), across);
            (lo.min(s), hi.max(s))
        });
        if lo < -tol && hi > tol {
            return Err(format!(
                "{} crosses the axis: a revolved profile must stay on one side of it (it may touch it)",
                what()
            ));
        }
        Ok(())
    }

    fn push_new(
        &mut self,
        fid: &str,
        name_hint: &str,
        shape: Shape,
        names: Vec<String>,
        kind: BodyKind,
    ) -> R<()> {
        let solids = shape.count(TopoKind::Solid);
        if solids <= 1 || kind != BodyKind::Solid {
            let n = self.bodies.len() + 1;
            self.bodies.push(Body {
                id: fid.to_string(),
                name: format!("{name_hint} {n}"),
                shape,
                faces: names,
                kind,
                sheet: None,
                color: None,
                pre: None,
            });
            return Ok(());
        }
        // Split compounds into one body per solid, mapping names by face identity.
        let all_faces: Vec<Shape> = (0..shape.count(TopoKind::Face) as u32)
            .filter_map(|i| shape.face(i).ok())
            .collect();
        for s in 0..solids as u32 {
            let solid = occ(shape.sub_shape(TopoKind::Solid, s))?;
            let fnames = (0..solid.count(TopoKind::Face) as u32)
                .map(|i| {
                    let f = solid.face(i).ok();
                    f.and_then(|f| all_faces.iter().position(|g| g.is_same(&f)))
                        .and_then(|k| names.get(k).cloned())
                        .unwrap_or_else(|| format!("{fid}.f{i}"))
                })
                .collect();
            let n = self.bodies.len() + 1;
            self.bodies.push(Body {
                id: format!("{fid}.{s}"),
                name: format!("{name_hint} {n}"),
                shape: solid,
                faces: fnames,
                kind,
                sheet: None,
                color: None,
                pre: None,
            });
        }
        Ok(())
    }

    /// Combine a tool solid with existing bodies according to `op`.
    fn apply_op(
        &mut self,
        fid: &str,
        op: &str,
        tool: Shape,
        tool_names: Vec<String>,
        scope: &[String],
    ) -> R<()> {
        if op == "new" {
            return self.push_new(fid, "Part", tool, tool_names, BodyKind::Solid);
        }
        let mut targets: Vec<usize> = if scope.is_empty() {
            (0..self.bodies.len())
                .filter(|&i| {
                    self.bodies[i].kind != BodyKind::Surface
                        && bbox_overlap(&self.bodies[i].shape, &tool)
                })
                .collect()
        } else {
            scope
                .iter()
                .filter_map(|r| match parse_ref(r) {
                    Ref::Body(b) => self.body_index(b),
                    _ => None,
                })
                .collect()
        };
        if op == "remove" {
            self.tools
                .entry(fid.to_string())
                .or_default()
                .push(tool.clone());
        }
        if targets.is_empty() {
            return match op {
                "add" => self.push_new(fid, "Part", tool, tool_names, BodyKind::Solid),
                "remove" | "intersect" => {
                    // Name where the tool went and where the parts are: "does not touch" alone
                    // sent API callers to bounding boxes to find a cut aimed the wrong way.
                    let parts: Vec<(String, Shape)> = self
                        .bodies
                        .iter()
                        .filter(|b| b.kind != BodyKind::Surface)
                        .map(|b| (b.name.clone(), b.shape.clone()))
                        .collect();
                    Err(format!(
                        "{}: {}",
                        booleans::NO_TOUCH,
                        booleans::miss_detail(&tool, &parts)
                    ))
                }
                _ => Err(format!("unknown operation `{op}`")),
            };
        }
        if op == "add" {
            self.adds
                .entry(fid.to_string())
                .or_default()
                .push(tool.clone());
        }
        let opts = BooleanOptions::default();
        // F12: measure the targets so a boolean that changes nothing is reported.
        let volumes: Vec<Option<f64>> = targets.iter().map(|&i| self.body_volume(i)).collect();
        let before: Option<f64> = volumes.iter().copied().sum();
        let largest = volumes.iter().flatten().fold(0.0, |m: f64, v| m.max(*v));
        let tool_volume = tool.volume().ok();
        match op {
            "add" => {
                targets.sort_unstable();
                let first = targets[0];
                let others: Vec<usize> = targets[1..].to_vec();
                let mut tools: Vec<Shape> = others
                    .iter()
                    .map(|&i| self.bodies[i].shape.clone())
                    .collect();
                tools.push(tool);
                let res = occ(self.bodies[first]
                    .shape
                    .boolean(BooleanOp::Fuse, &tools, &opts))?;
                let mut in_faces: Vec<&[String]> = vec![&self.bodies[first].faces];
                for &i in &others {
                    in_faces.push(&self.bodies[i].faces);
                }
                in_faces.push(&tool_names);
                // Integrated once: on a part of B-spline faces this is most of the boolean's cost.
                let res_volume = res.shape.volume().ok();
                if let (Some(b), Some(a), Some(t)) = (before, res_volume, tool_volume) {
                    booleans::check_conservation(op, b, a, t)?;
                    booleans::check_add_kept(a, largest, t)?;
                }
                let names = propagate(&res, &in_faces, &[], fid, "gen");
                // A tool face lying on a part face (a floor filled from the plane the part
                // stands on) splits it along the tool's outline, and every later edge across
                // it comes in pieces: a recess rim in 16 (book 3D-49). Merged here; the
                // pieces' names become aliases, so references to them still resolve.
                let (shape, names, aliases) = merge::unify_named(&res.shape, &names, fid)?;
                self.r6.aliases.extend(aliases);
                let id = self.bodies[first].id.clone();
                let after = self.result_volume(&id, &shape, res_volume);
                self.note_effect(fid, op, before, after, tool_volume, String::new);
                self.bodies[first].shape = shape;
                self.bodies[first].faces = names;
                for i in others.into_iter().rev() {
                    self.bodies.remove(i);
                }
            }
            "remove" | "intersect" => {
                let bop = if op == "remove" {
                    BooleanOp::Cut
                } else {
                    BooleanOp::Common
                };
                // The targets as they were, for the message when the tool misses them.
                let pre: Vec<(String, Shape)> = targets
                    .iter()
                    .map(|&i| (self.bodies[i].name.clone(), self.bodies[i].shape.clone()))
                    .collect();
                let mut after = Some(0.0);
                for &i in &targets {
                    let solids_before = self.bodies[i].shape.count(TopoKind::Solid);
                    let res =
                        occ(self.bodies[i]
                            .shape
                            .boolean(bop, std::slice::from_ref(&tool), &opts))?;
                    let part = self.bodies[i].name.clone();
                    self.note_split(
                        fid,
                        op,
                        &part,
                        solids_before,
                        res.shape.count(TopoKind::Solid),
                    );
                    let res_volume = res.shape.volume().ok();
                    if let (Some(b), Some(a), Some(t)) =
                        (self.body_volume(i), res_volume, tool_volume)
                    {
                        booleans::check_conservation(op, b, a, t)?;
                    }
                    let names =
                        propagate(&res, &[&self.bodies[i].faces, &tool_names], &[], fid, "gen");
                    // Faces a cut leaves split along one surface (two pockets' floors, a slot
                    // across a seam) are merged, as after an Add: seams read as a modelling error
                    // and stop later fillets (usability run, Ex9, Ex62).
                    let (shape, names, aliases) = merge::unify_named(&res.shape, &names, fid)?;
                    self.r6.aliases.extend(aliases);
                    let id = self.bodies[i].id.clone();
                    after = after
                        .zip(self.result_volume(&id, &shape, res_volume))
                        .map(|(a, v)| a + v);
                    self.bodies[i].shape = shape;
                    self.bodies[i].faces = names;
                }
                self.note_effect(fid, op, before, after, tool_volume, || {
                    booleans::miss_detail(&tool, &pre)
                });
                self.bodies.retain(|b| b.shape.count(TopoKind::Face) > 0);
            }
            _ => return Err(format!("unknown operation `{op}`")),
        }
        Ok(())
    }

    fn through_length(&self) -> f64 {
        let mut d: f64 = 100.0;
        for b in &self.bodies {
            if let Ok(Some(bb)) = b.shape.bounding_box_fast() {
                d = d.max(
                    (0..3)
                        .map(|i| (bb.max[i] - bb.min[i]).powi(2))
                        .sum::<f64>()
                        .sqrt()
                        * 2.0
                        + bb.max
                            .iter()
                            .chain(&bb.min)
                            .map(|v| v.abs())
                            .fold(0.0, f64::max)
                            * 2.0,
                );
            }
        }
        d
    }

    /// How far a through-all extrude from `origin` along `dir` must reach to leave every body:
    /// the farthest box corner ahead plus a margin. `through_length` is far longer (about four
    /// times the model, so ~900 mm on a 234 mm disc), and OCCT's boolean loses some
    /// intersections between a thin part and a prism that long: an arc slot cut through a
    /// 15.5 mm disc with a 1,200 or 1,794 mm tool removed nothing locally and returned a
    /// 900 mm bar on OCCT 7.9.3, while every tool from 32 to 600 mm cut it (jet-engine run,
    /// 2026-12-06). The margin keeps the far cap clear of the part, so the result is the same.
    fn through_reach(&self, origin: [f64; 3], dir: [f64; 3]) -> f64 {
        let mut ahead: Option<f64> = None;
        for b in &self.bodies {
            if let Ok(Some(bb)) = b.shape.bounding_box_fast() {
                for i in 0..8 {
                    let c = [
                        if i & 1 == 0 { bb.min[0] } else { bb.max[0] },
                        if i & 2 == 0 { bb.min[1] } else { bb.max[1] },
                        if i & 4 == 0 { bb.min[2] } else { bb.max[2] },
                    ];
                    let d = dot(sub(c, origin), dir);
                    ahead = Some(ahead.map_or(d, |a| a.max(d)));
                }
            }
        }
        match ahead {
            // Nothing to cut yet: the old fixed floor.
            None => 100.0,
            Some(a) => {
                let a = a.max(0.0);
                a + (0.1 * a).max(1.0)
            }
        }
    }

    // ------------------------------------------------------------ features

    fn feature(&mut self, f: &Feature, def: &FeatureDef) -> R<Option<String>> {
        let vars = std::mem::replace(
            &mut self.vars,
            Variables {
                values: Default::default(),
                errors: Default::default(),
            },
        );
        let r = self.feature_inner(f, def, &vars);
        self.vars = vars;
        match (r, self.after_feature(f)) {
            (Ok(w), Some(none)) => Ok(Some(match w {
                Some(w) => format!("{w}; {none}"),
                None => none,
            })),
            (r, _) => r,
        }
    }

    fn feature_inner(
        &mut self,
        f: &Feature,
        def: &FeatureDef,
        vars: &Variables,
    ) -> R<Option<String>> {
        let p = Params {
            feature: f,
            def,
            vars,
        };
        let fid = f.id.as_str();
        match f.kind.as_str() {
            "sketch" => {
                // Frame (F4 origin rule) and projected geometry (F5): regen/project.rs.
                let ev = self.evaluate_sketch(&p, vars)?;
                let warn = (!ev.warnings.is_empty()).then(|| ev.warnings.join("; "));
                self.sketches.insert(fid.to_string(), std::rc::Rc::new(ev));
                Ok(warn)
            }
            "plane" => {
                let frame = self.plane_feature(&p, rule_stamp(f, "plane_rule"))?;
                self.planes.insert(fid.to_string(), frame);
                Ok(None)
            }
            "extrude" | "sheet_metal" => {
                let sheet = f.kind == "sheet_metal";
                let profiles = match self.thin_profiles(&p)? {
                    Some(walls) => walls,
                    None => self.profiles(p.required_refs("profiles").map_err(perr)?)?,
                };
                let op = if sheet { "new" } else { p.choice("operation") };
                let end = if sheet { "blind" } else { p.choice("end") };
                let depth = if sheet {
                    sheet::Rules::from_params(&p)?.thickness
                } else if matches!(end, "blind" | "symmetric") {
                    p.length("depth").map_err(perr)?
                } else {
                    0.0
                };
                if depth < 0.0 {
                    return Err("depth must be positive".into());
                }
                let draft = if sheet {
                    0.0
                } else {
                    p.angle("draft").map_err(perr)?
                };
                let flip = p.bool("flip");
                // Absent in documents saved before it: 0, the profile's own plane.
                let start_offset = if sheet || !p.feature.params.contains_key("start_offset") {
                    0.0
                } else {
                    p.length("start_offset").map_err(perr)?
                };
                let legacy = extrude_flip_legacy(f);
                let offset_rule2 = rule_stamp(f, "offset_rule") >= 2;
                // Rule 2: `flip` sends every operation against the sketch normal. A remove or
                // intersect that is not flipped may still land on the other side, but only when
                // its own side has no material (F17, below) or the up-to face lies behind.
                let auto_side = !legacy && !flip && matches!(op, "remove" | "intersect");
                // `reverse` builds the tool on the other side (F17, below).
                let build = |reverse: bool| -> R<(Shape, Vec<String>)> {
                    let mut solids = Vec::new();
                    let mut names: Vec<String> = Vec::new();
                    for (face, tags, frame) in &profiles {
                        // Old rule (documents saved before `flip_rule`): Remove goes against
                        // the normal by default, so its `flip` meant "along the normal".
                        let against = if legacy {
                            (op == "remove") != flip
                        } else {
                            flip
                        };
                        let mut dir = frame.n;
                        if against != reverse {
                            dir = scale(dir, -1.0);
                        }
                        // Where the prism starts once a start offset has moved it (below).
                        let along0 = if offset_rule2 { frame.n } else { dir };
                        let start = add(frame.origin, scale(along0, start_offset));
                        let len = match end {
                            "through_all" => self.through_reach(start, dir),
                            // Both ways from the sketch plane: a symmetric prism reaching out of the part each way.
                            "through_all_both" => {
                                2.0 * self
                                    .through_reach(start, dir)
                                    .max(self.through_reach(start, scale(dir, -1.0)))
                            }
                            "up_to_face" => {
                                let target = p.required_refs("up_to").map_err(perr)?[0].clone();
                                let (bi, fi) = self
                                    .find_face(&target)
                                    .ok_or("target face no longer exists")?;
                                let fd = occ(self.bodies[bi].shape.faces())?;
                                let mut d = dot(sub(fd[fi as usize].centroid, start), dir);
                                if d <= 1e-9 && auto_side && -d > 1e-9 {
                                    dir = scale(dir, -1.0);
                                    d = -d;
                                }
                                if d <= 1e-9 {
                                    return Err(format!(
                                        "target face is behind the sketch plane{}",
                                        if flip {
                                            " (Opposite direction is on)"
                                        } else {
                                            ""
                                        }
                                    ));
                                }
                                d
                            }
                            _ => depth,
                        };
                        let res = if matches!(end, "symmetric" | "through_all_both") {
                            occ(face.extrude_symmetric(scale(dir, len)))?
                        } else if draft.abs() > 1e-9 {
                            let flipped = if dot(dir, frame.n) < 0.0 { -1.0 } else { 1.0 };
                            // The kernel's taper follows the sign of the height, so a draft
                            // against the normal widened where "positive narrows" (book 3D-34);
                            // extrudes saved before `draft_rule` 2 keep that.
                            let sense = if rule_stamp(f, "draft_rule") >= 2 {
                                flipped
                            } else {
                                1.0
                            };
                            occ(face.extrude_draft(len * flipped, sense * draft.to_radians()))?
                        } else {
                            occ(face.extrude(scale(dir, len)))?
                        };
                        let edge_tags: Vec<String> = tags.clone();
                        let mut n = propagate(
                            &res,
                            &[&[]],
                            &[edge_tags.iter().map(|t| t.to_string()).collect()],
                            fid,
                            "side",
                        );
                        // `propagate` names generated faces "{fid}.side.{entity}" ✓; caps set by first/last.
                        dedupe(&res.shape, &mut n);
                        // A start offset moves the finished prism: a translation keeps the face order the names follow.
                        // `offset_rule` 2: it is measured from the sketch plane along the sketch's normal, so
                        // Opposite direction (or F17's other side) turns the tool without moving where it
                        // starts. Extrudes saved before it moved along the extrude, which flipped its sign.
                        let along = if offset_rule2 { frame.n } else { dir };
                        let shape = if start_offset.abs() > 1e-12 {
                            occ(res.shape.translated(scale(along, start_offset)))?
                        } else {
                            res.shape
                        };
                        solids.push(shape);
                        names.extend(n);
                    }
                    if solids.len() == 1 {
                        Ok((solids.pop().expect("one"), names))
                    } else {
                        // Fuse multiple regions into one tool, carrying names.
                        let first = solids.remove(0);
                        let res = occ(first.boolean(
                            BooleanOp::Fuse,
                            &solids,
                            &BooleanOptions::default(),
                        ))?;
                        let n = propagate(&res, &[&names], &[], fid, "gen");
                        Ok((res.shape, n))
                    }
                };
                let (mut tool, mut tool_names) = build(false)?;
                let scope = p.refs("merge_scope").to_vec();
                // F17: from a plane (not a face) "into the material" is not known
                // up front. When the default side has no material and the other
                // side has, cut there. A default that meets material is kept, so
                // existing documents keep their geometry. A flipped extrude is
                // never moved: Opposite direction is what the user asked for.
                // R5F-08: material on both sides is not a guess either way: the default side is
                // kept (existing documents keep their geometry) and a warning offers Flip or Symmetric.
                // Rule 2 (`flip_rule`): the default side is along the normal for every
                // operation, which from a model face is outside the part, so face sketches
                // take part in F17 too; the old rule kept them out (Remove already went in).
                let mut side_note = if matches!(end, "symmetric" | "through_all_both") && draft.abs() > 1e-9 {
                    Some("Draft angle is not yet applied to symmetric/both-sides extrudes; use Blind or Through all.".into())
                } else {
                    None
                };
                if matches!(op, "remove" | "intersect")
                    && !flip
                    && matches!(end, "blind" | "through_all")
                    && (auto_side || !p.refs("profiles").iter().any(|r| self.profile_on_face(r)))
                {
                    let (other, other_names) = build(true)?;
                    let (use_other, note) =
                        self.side_with_material(fid, &f.name, &tool, &other, &scope)?;
                    if use_other {
                        tool = other;
                        tool_names = other_names;
                    }
                    side_note = note;
                }
                // F15: several regions extruded together give one face per cap, not seams.
                if profiles.len() > 1 && !sheet {
                    let (t, n, aliases) = merge::unify_named(&tool, &tool_names, fid)?;
                    tool = t;
                    tool_names = n;
                    self.r6.aliases.extend(aliases);
                }
                if sheet {
                    let (_, _, frame) = &profiles[0];
                    let outline = match parse_ref(&p.refs("profiles")[0]) {
                        Ref::Region { sketch, region } => self
                            .sketches
                            .get(sketch)
                            .and_then(|s| s.region(region))
                            .map(|r| r.outer.polyline())
                            .unwrap_or_default(),
                        _ => vec![],
                    };
                    let sm = sheet::base_sheet(&p, fid, *frame, outline)?;
                    self.push_new(fid, "Sheet", tool, tool_names, BodyKind::Sheet)?;
                    if let Some(b) = self.bodies.last_mut() {
                        b.sheet = Some(sm);
                    }
                    return Ok(None);
                }
                self.apply_op(fid, op, tool, tool_names, &scope)?;
                Ok(side_note)
            }
            "revolve" => {
                let (o, d) = self.axis(&p.required_refs("axis").map_err(perr)?[0])?;
                let profiles = match self.thin_profiles(&p)? {
                    Some(walls) => {
                        for (face, _, frame) in &walls {
                            self.revolvable("", face, frame, o, d)?;
                        }
                        walls
                    }
                    None => {
                        let prefs = p.required_refs("profiles").map_err(perr)?;
                        let profiles = self.profiles(prefs)?;
                        for (r, (face, _, frame)) in prefs.iter().zip(&profiles) {
                            self.revolvable(r, face, frame, o, d)?;
                        }
                        profiles
                    }
                };
                // Degrees: where the revolve starts from the profile, and how far it turns.
                let (start, angle) = self.revolve_span(&p, &profiles, o, d)?;
                let mut out = Vec::new();
                let mut names = Vec::new();
                for (face, tags, _) in &profiles {
                    let face = if start != 0.0 {
                        occ(face.rotated(o, d, start.to_radians()))?
                    } else {
                        face.clone()
                    };
                    let res = occ(face.revolve(o, d, angle.to_radians()))?;
                    names.extend(propagate(
                        &res,
                        &[&[]],
                        std::slice::from_ref(tags),
                        fid,
                        "rev",
                    ));
                    out.push(res.shape);
                }
                let (tool, names) = if out.len() == 1 {
                    (out.pop().expect("one"), names)
                } else {
                    // Fused into one tool, as Extrude does: regions that share an edge turn
                    // into solids that touch, and a compound of touching solids is not a
                    // valid boolean argument (a Remove then cut only one of them and still
                    // reported success).
                    let first = out.remove(0);
                    let res =
                        occ(first.boolean(BooleanOp::Fuse, &out, &BooleanOptions::default()))?;
                    let n = propagate(&res, &[&names], &[], fid, "gen");
                    (res.shape, n)
                };
                self.apply_op(fid, p.choice("operation"), tool, names, &p.refs("merge_scope").to_vec())?;
                Ok(None)
            }
            "sweep" => {
                let refs = p.required_refs("path").map_err(perr)?;
                let profiles = match self.thin_profiles(&p)? {
                    Some(walls) => walls,
                    None => self.profiles(p.required_refs("profiles").map_err(perr)?)?,
                };
                // The exact curves, joined end to end whatever order they were picked in: the
                // sampled polyline chained in pick order jumped across gaps and turned arcs
                // into kinks the section did not follow (book 3D-15 elbow).
                let path = self.exact_path(refs)?;
                let mode = if p.bool("keep_orientation") {
                    gc_occt::SweepMode::Fixed
                } else if self.helix_path(refs) {
                    gc_occt::SweepMode::Frenet
                } else {
                    gc_occt::SweepMode::CorrectedFrenet
                };
                let twist = p.angle("twist").map_err(perr)?;
                let end_scale = p.scalar("scale").map_err(perr)?;
                let law = twist.abs() > 1e-12 || (end_scale - 1.0).abs() > 1e-12;
                if law && mode == gc_occt::SweepMode::Fixed {
                    return Err("Twist and End scale turn and grow the profile as it follows the path: turn Keep profile orientation off".into());
                }
                if end_scale <= 0.0 {
                    return Err("End scale must be more than 0".into());
                }
                let mut solids = Vec::new();
                let mut names = Vec::new();
                for (face, tags, _) in &profiles {
                    let res = if law {
                        occ(face.sweep_law(
                            &path,
                            mode == gc_occt::SweepMode::Frenet,
                            twist.to_radians(),
                            end_scale,
                        ))?
                    } else {
                        occ(face.sweep(&path, mode))?
                    };
                    // An inside-out or empty sweep fused into a part emptied it (book 3D-33).
                    if res.shape.volume().is_ok_and(|v| v <= 1e-6) {
                        return Err("the sweep made no solid: check that the profile and the path meet, and that the profile is not too big for the path's bends".into());
                    }
                    names.extend(propagate(
                        &res,
                        &[&[]],
                        std::slice::from_ref(tags),
                        fid,
                        "sweep",
                    ));
                    solids.push(res.shape);
                }
                let tool = if solids.len() == 1 {
                    solids.pop().expect("one")
                } else {
                    // Thin walls from several picks: one tool, as an extrude of several regions.
                    let first = solids.remove(0);
                    let res =
                        occ(first.boolean(BooleanOp::Fuse, &solids, &BooleanOptions::default()))?;
                    names = propagate(&res, &[&names], &[], fid, "gen");
                    res.shape
                };
                self.apply_op(fid, p.choice("operation"), tool, names, &p.refs("merge_scope").to_vec())?;
                Ok(None)
            }
            "loft" => {
                let thin = thin::thin_sides(&p)?.is_some();
                let profiles = match self.thin_profiles(&p)? {
                    Some(walls) => walls,
                    None => self.profiles(p.required_refs("profiles").map_err(perr)?)?,
                };
                let wires: Vec<Shape> = profiles
                    .iter()
                    .map(|(f, _, _)| occ(f.outer_wire()))
                    .collect::<R<_>>()?;
                let path = p.refs("path");
                let spine = if path.is_empty() {
                    None
                } else {
                    Some(self.exact_path(path)?)
                };
                let loft = |wires: &[Shape]| -> R<OpResult> {
                    match &spine {
                        None => loft_shape(wires, true, &p),
                        // Along a path the profiles are sections of a sweep whose shape changes
                        // from one to the next (book 3D-35's tapering arch): ruled sides and
                        // continuity apply to a free loft only.
                        Some(spine) => occ(Shape::loft_along(wires, spine, true)),
                    }
                };
                let res = loft(&wires)?;
                let mut note = res.repair.clone();
                if spine.is_some() && (p.bool("ruled") || p.choice("continuity") != "auto" || !p.text("joints").trim().is_empty()) {
                    let msg = "Centerline path loft ignores Ruled/Continuity/Joints settings.";
                    note = Some(match note { Some(prev) => format!("{prev}; {msg}"), None => msg.into() });
                }
                let mut names = propagate(&res, &[], &[], fid, "loft");
                let mut shape = res.shape;
                // A thin loft: the walls' inner loops lofted too and cut out, a hollow loft.
                // A non-thin loft whose sections all share the same count of inner hole loops:
                // loft each matched hole loop and cut them cleanly from the outer solid.
                if thin {
                    let inner = thin::inner_loops(&profiles)?;
                    if !inner.is_empty() {
                        let hole = loft(&inner)?;
                        let hole_names: Vec<String> = (0..hole.shape.count(TopoKind::Face))
                            .map(|i| format!("{fid}.thin.{i}"))
                            .collect();
                        let cut = occ(shape.boolean(
                            BooleanOp::Cut,
                            &[hole.shape],
                            &BooleanOptions::default(),
                        ))?;
                        names = propagate(&cut, &[&names, &hole_names], &[], fid, "loft");
                        shape = cut.shape;
                    }
                } else {
                    let (hole_chains, hole_warn) = platform::loft_hole_chains(&profiles)?;
                    if let Some(msg) = hole_warn {
                        note = Some(match note {
                            Some(prev) => format!("{prev}; {msg}"),
                            None => msg,
                        });
                    }
                    if !hole_chains.is_empty() {
                        let mut hole_solids = Vec::with_capacity(hole_chains.len());
                        let mut hole_name_vecs: Vec<Vec<String>> =
                            Vec::with_capacity(hole_chains.len());
                        for (hi, chain) in hole_chains.iter().enumerate() {
                            let hres = loft(chain)?;
                            let hnames: Vec<String> = (0..hres.shape.count(TopoKind::Face))
                                .map(|i| format!("{fid}.hole.{hi}.{i}"))
                                .collect();
                            hole_solids.push(hres.shape);
                            hole_name_vecs.push(hnames);
                        }
                        let cut = occ(shape.boolean(
                            BooleanOp::Cut,
                            &hole_solids,
                            &BooleanOptions::default(),
                        ))?;
                        let mut in_faces: Vec<&[String]> = Vec::with_capacity(1 + hole_name_vecs.len());
                        in_faces.push(&names);
                        for hn in &hole_name_vecs {
                            in_faces.push(hn);
                        }
                        names = propagate(&cut, &in_faces, &[], fid, "loft");
                        shape = cut.shape;
                    }
                }
                self.apply_op(fid, p.choice("operation"), shape, names, &p.refs("merge_scope").to_vec())?;
                Ok(note)
            }
            "fillet" | "chamfer" => self.edge_blend(fid, f, &p),
            "height_field_slab" => self.height_field_slab(fid, &p),
            "full_round" => self.full_round(fid, &p),
            "face_fillet" => self.face_fillet(fid, &p),
            "shell" => {
                let t = p.length("thickness").map_err(perr)?;
                let t = if p.bool("outward") { -t } else { t };
                let mut by_body: BTreeMap<usize, Vec<u32>> = BTreeMap::new();
                for r in p.refs("faces") {
                    let (bi, fi) = self
                        .find_face(r)
                        .ok_or_else(|| format!("face `{r}` no longer exists"))?;
                    by_body.entry(bi).or_default().push(fi);
                }
                if by_body.is_empty() {
                    if let Some(bi) = self.bodies.iter().rposition(|b| b.kind == BodyKind::Solid) {
                        by_body.insert(bi, vec![]);
                    }
                }
                let mut repairs = Vec::new();
                for (bi, faces) in by_body {
                    let b = &self.bodies[bi];
                    let res = b
                        .shape
                        .shell(&faces, t)
                        .map_err(|e| diagnostics::shell_failure(b, &faces, t, &e))?;
                    // A repaired shell passed the same soundness checks: no warning, but the UI and
                    // the assistant can see that OCCT's default offset needed help.
                    if let Some(r) = &res.repair {
                        repairs.push(serde_json::json!({ "part": b.id, "repair": r }));
                    }
                    let names = propagate(&res, &[&b.faces], &[], fid, "offset");
                    self.bodies[bi].shape = res.shape;
                    self.bodies[bi].faces = names;
                }
                if !repairs.is_empty() {
                    self.feature_data
                        .insert(fid.to_string(), serde_json::json!({ "repairs": repairs }));
                }
                Ok(None)
            }
            "hole" => self.hole(f, &p), // R8-A wizard; tapped holes register thread marks with their representation
            "thread" => self.thread_feature(f, &p), // R8-B: representation, cones, modeled options
            "linear_pattern" | "circular_pattern" | "curve_pattern" | "mirror" => {
                self.pattern(f, &p)
            }
            "boolean" => {
                let ids = |key: &str| -> Vec<usize> {
                    p.refs(key)
                        .iter()
                        .filter_map(|r| match parse_ref(r) {
                            Ref::Body(b) => self.body_index(b),
                            _ => None,
                        })
                        .collect()
                };
                let targets = ids("targets");
                let mut tools = ids("tools");
                let op = p.choice("operation");
                if targets.is_empty() {
                    return Err("select target parts".into());
                }
                let (first, others) = (targets[0], &targets[1..]);
                if op == "union" {
                    tools.extend_from_slice(others);
                }
                tools.retain(|t| *t != first);
                if tools.is_empty() {
                    return Err("select tool parts".into());
                }
                let shapes: Vec<Shape> = tools
                    .iter()
                    .map(|&i| self.bodies[i].shape.clone())
                    .collect();
                let bop = match op {
                    "union" => BooleanOp::Fuse,
                    "subtract" => BooleanOp::Cut,
                    _ => BooleanOp::Common,
                };
                let res = occ(self.bodies[first].shape.boolean(
                    bop,
                    &shapes,
                    &BooleanOptions::default(),
                ))?;
                let mut inputs: Vec<&[String]> = vec![&self.bodies[first].faces];
                for &t in &tools {
                    inputs.push(&self.bodies[t].faces);
                }
                let names = propagate(&res, &inputs, &[], fid, "gen");
                self.bodies[first].shape = res.shape;
                self.bodies[first].faces = names;
                if !p.bool("keep_tools") || op == "union" {
                    let mut rm = tools;
                    rm.sort_unstable();
                    for i in rm.into_iter().rev() {
                        self.bodies.remove(i);
                    }
                }
                Ok(None)
            }
            "transform" => {
                let (dx, dy, dz) = (
                    p.length("dx").map_err(perr)?,
                    p.length("dy").map_err(perr)?,
                    p.length("dz").map_err(perr)?,
                );
                let (rx, ry, rz) = (
                    p.angle("rx").map_err(perr)?,
                    p.angle("ry").map_err(perr)?,
                    p.angle("rz").map_err(perr)?,
                );
                for r in p.required_refs("bodies").map_err(perr)?.to_vec() {
                    let Ref::Body(id) = parse_ref(&r) else {
                        continue;
                    };
                    let bi = self.body_index(id).ok_or("part not found")?;
                    let mut s = self.bodies[bi].shape.clone();
                    for (ang, axis) in [
                        (rx, [1.0, 0.0, 0.0]),
                        (ry, [0.0, 1.0, 0.0]),
                        (rz, [0.0, 0.0, 1.0]),
                    ] {
                        if ang != 0.0 {
                            s = occ(s.rotated([0.0; 3], axis, ang.to_radians()))?;
                        }
                    }
                    s = occ(s.translated([dx, dy, dz]))?;
                    if p.bool("copy") {
                        let names = self.bodies[bi]
                            .faces
                            .iter()
                            .map(|n| format!("{fid}.{n}"))
                            .collect();
                        self.push_new(
                            &format!("{fid}.{bi}"),
                            "Part",
                            s,
                            names,
                            self.bodies[bi].kind,
                        )?;
                    } else {
                        self.bodies[bi].shape = s;
                    }
                }
                Ok(None)
            }
            "scad" => {
                let src = p.text("source");
                let mut opts = gc_scad::Options {
                    preview: false,
                    ..Default::default()
                };
                if let Some(serde_json::Value::Object(o)) = p.json("overrides") {
                    opts.overrides = o.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                }
                let out = gc_scad::evaluate_big_stack(src, &opts);
                if !out.ok {
                    return Err(out
                        .diagnostics
                        .iter()
                        .map(|d| format!("line {}: {}", d.line, d.message))
                        .collect::<Vec<_>>()
                        .join("; "));
                }
                match occ(gc_occt::scad::convert(
                    &out.root,
                    &gc_occt::scad::ScadOptions::default(),
                ))? {
                    gc_occt::scad::ScadGeometry::Solid(s) => {
                        let names = (0..s.count(TopoKind::Face))
                            .map(|i| format!("{fid}.scad.{i}"))
                            .collect();
                        self.apply_op(fid, p.choice("operation"), s, names, &[])?;
                        Ok(None)
                    }
                    gc_occt::scad::ScadGeometry::Planar(_) => {
                        Err("the OpenSCAD code produced 2D geometry; extrude it in code".into())
                    }
                    gc_occt::scad::ScadGeometry::Empty => {
                        Ok(Some("the OpenSCAD code produced no geometry".into()))
                    }
                }
            }
            "flange" | "hem" => self.sheet_flange(f, &p),
            "thicken" => {
                let t = p.length("thickness").map_err(perr)?;
                let mut faces = Vec::new();
                for r in p.required_refs("faces").map_err(perr)? {
                    let (bi, fi) = self.find_face(r).ok_or("face no longer exists")?;
                    faces.push(occ(self.bodies[bi].shape.face(fi))?);
                }
                let shell = if faces.len() == 1 {
                    faces.pop().expect("one")
                } else {
                    occ(Shape::sew(&faces, 1e-6))?
                };
                let res = occ(shell.thicken(t))?;
                let names = propagate(&res, &[], &[], fid, "thicken");
                self.apply_op(fid, p.choice("operation"), res.shape, names, &p.refs("merge_scope").to_vec())?;
                Ok(None)
            }
            "surface_extrude" => {
                let path = self.exact_path(p.required_refs("curves").map_err(perr)?)?;
                let frame = self.sketch_frame_of(&p.refs("curves")[0])?;
                let d = p.length("depth").map_err(perr)?;
                let res = if p.bool("symmetric") {
                    occ(path.extrude_symmetric(scale(frame.n, d)))?
                } else {
                    occ(path.extrude(scale(frame.n, d)))?
                };
                let names = (0..res.shape.count(TopoKind::Face))
                    .map(|i| format!("{fid}.surf.{i}"))
                    .collect();
                self.push_new(fid, "Surface", res.shape, names, BodyKind::Surface)?;
                Ok(None)
            }
            "surface_loft" => {
                let mut wires = Vec::new();
                let curves = p.required_refs("curves").map_err(perr)?;
                for r in curves {
                    wires.push(self.exact_path(std::slice::from_ref(r))?);
                }
                let res = loft_shape(&wires, false, &p)?;
                let note = res.repair.clone();
                let names = (0..res.shape.count(TopoKind::Face))
                    .map(|i| format!("{fid}.surf.{i}"))
                    .collect();
                self.push_new(fid, "Surface", res.shape, names, BodyKind::Surface)?;
                Ok(note)
            }
            "script" => {
                let values = match p.json("values") {
                    Some(serde_json::Value::Object(o)) => o.clone(),
                    _ => Default::default(),
                };
                let run = crate::script::run(p.text("source"), &values, vars);
                let (node, decls) = match run {
                    Ok(r) => r,
                    Err(e) => return Err(format!("script: {e}")),
                };
                // A placed script (a servo mount, a library feature template) is built in its own
                // frame and then set on the picked face, so it follows the face when the part changes.
                let node = match self.script_placement(&p)? {
                    Some(matrix) => gc_scad::csg::Node::Transform {
                        matrix,
                        children: vec![node],
                    },
                    None => node,
                };
                self.feature_data
                    .insert(fid.to_string(), serde_json::json!({ "params": decls }));
                match occ(gc_occt::scad::convert(
                    &node,
                    &gc_occt::scad::ScadOptions::default(),
                ))? {
                    gc_occt::scad::ScadGeometry::Solid(s) => {
                        let names = (0..s.count(TopoKind::Face))
                            .map(|i| format!("{fid}.script.{i}"))
                            .collect();
                        self.apply_op(fid, p.choice("operation"), s, names, &[])?;
                        Ok(None)
                    }
                    gc_occt::scad::ScadGeometry::Planar(_) => {
                        Err("the script returned 2D geometry — wrap it in extrude()".into())
                    }
                    gc_occt::scad::ScadGeometry::Empty => {
                        Ok(Some("the script returned no geometry".into()))
                    }
                }
            }
            "import" => self.import(fid, &p),
            "mesh" => self.mesh_body(fid, &p),
            "draft" => {
                let angle = p.angle("angle").map_err(perr)?;
                let neutral = p
                    .refs("neutral")
                    .first()
                    .ok_or("draft needs a neutral plane")?;
                let fr = self.plane_frame(neutral)?;
                let mut by_body: BTreeMap<usize, Vec<u32>> = BTreeMap::new();
                for r in p.refs("faces") {
                    let (bi, fi) = self
                        .find_face(r)
                        .ok_or_else(|| format!("face `{r}` no longer exists"))?;
                    by_body.entry(bi).or_default().push(fi);
                }
                if by_body.is_empty() {
                    return Err("draft needs the faces to tilt".into());
                }
                for (bi, faces) in by_body {
                    let b = &self.bodies[bi];
                    let res = b
                        .shape
                        .draft(&faces, fr.origin, fr.n, angle.to_radians())
                        .map_err(|e| {
                            diagnostics::draft_failure(b, &faces, angle, fr.origin, fr.n, &e)
                        })?;
                    let names = propagate(&res, &[&b.faces], &[], fid, "draft");
                    self.bodies[bi].shape = res.shape;
                    self.bodies[bi].faces = names;
                }
                Ok(None)
            }
            k if surfaces::handles(k) => self.surface_feature(f, &p), // R7-A
            k if surfacing::handles(k) => self.surfacing_feature(f, &p),
            // R7-E: form features (regen/form.rs, regen/spring.rs).
            "rib" => self.rib(f, &p),
            "wrap" => self.wrap(f, &p),
            "coil" => self.coil(f, &p),
            "spring" => self.spring(f, &p),
            k if r6::handles(k) => self.r6_feature(f, &p),
            "remove_parts" => self.remove_parts(f, &p),
            k if direct::handles(k) => self.direct_feature(f, &p), // R7-D
            "deform" => self.deform(f, &p),
            k if sheet::handles(k) => self.sheet_feature(f, &p),
            k if weld::handles(k) => self.weld_feature(f, &p),
            k if print_features::handles(k) => self.print_feature(f, &p),
            // R7-G: reference images (regen/media.rs).
            "canvas" | "decal" => self.media_feature(fid, &f.kind, &p),
            "mate" => self.mate(f, &p),
            other => Err(format!("unknown feature type `{other}`")),
        }
    }

    /// The frame a script feature is placed in, as a row-major matrix: `placement` (a planar
    /// face or a plane) gives the XY plane, `placement_axis` (a round edge or face, an axis,
    /// or a sketch point) the origin where it meets that plane, `placement_angle` turns X
    /// about the normal and `placement_flip` reverses the normal. None when unplaced.
    fn script_placement(&self, p: &Params<'_>) -> R<Option<gc_scad::csg::Mat4>> {
        let Some(at) = p.refs("placement").first() else {
            return Ok(None);
        };
        let f = self.plane_frame(at)?;
        let mut origin = f.origin;
        if let Some(r) = p.refs("placement_axis").first() {
            let point = match parse_ref(r) {
                Ref::SketchPoint { .. } => self.point_at(r)?,
                _ => {
                    let (o, d) = self.axis(r)?;
                    // Where the axis meets the plane; an axis lying in the plane keeps its own point.
                    let den = dot(d, f.n);
                    if den.abs() > 1e-9 {
                        add(o, scale(d, dot(sub(f.origin, o), f.n) / den))
                    } else {
                        o
                    }
                }
            };
            // Projected onto the plane, so the template's z = 0 is always the picked face.
            origin = sub(point, scale(f.n, dot(sub(point, f.origin), f.n)));
        }
        let angle = match p.feature.params.get("placement_angle") {
            Some(_) => p.angle("placement_angle").map_err(perr)?,
            None => 0.0,
        };
        let (s, c) = angle.to_radians().sin_cos();
        let x = add(scale(f.x, c), scale(f.y, s));
        // Flipped: a half turn about X, so X stays and the normal (and Y) reverse.
        let n = if p.bool("placement_flip") {
            scale(f.n, -1.0)
        } else {
            f.n
        };
        let y = sketch::cross(n, x);
        Ok(Some([
            x[0], y[0], n[0], origin[0], x[1], y[1], n[1], origin[1], x[2], y[2], n[2], origin[2],
            0.0, 0.0, 0.0, 1.0,
        ]))
    }

    fn sketch_frame_of(&self, r: &str) -> R<Frame> {
        match parse_ref(r) {
            Ref::SketchLine { sketch, .. }
            | Ref::Region { sketch, .. }
            | Ref::SketchPoint { sketch, .. } => self
                .sketches
                .get(sketch)
                .map(|s| s.frame)
                .ok_or_else(|| "sketch not found".into()),
            _ => Err("select sketch curves".into()),
        }
    }

    /// A wire from sketch lines/arcs (chained in selection order) or edges.
    #[allow(dead_code)]
    fn path(&self, refs: &[String]) -> R<Shape> {
        let mut pts: Vec<[f64; 3]> = Vec::new();
        for r in refs {
            let seg: Vec<[f64; 3]> = match parse_ref(r) {
                Ref::SketchLine { sketch, entity } => {
                    let sk = self.sketches.get(sketch).ok_or("sketch not found")?;
                    let e = sk
                        .sketch
                        .entities
                        .iter()
                        .find(|e| e.id() == entity)
                        .ok_or("curve not found")?;
                    match e {
                        gc_sketch::Entity::Line { p1, p2, .. } => vec![
                            sk.frame.to_world(sk.point(p1).ok_or("pt")?),
                            sk.frame.to_world(sk.point(p2).ok_or("pt")?),
                        ],
                        gc_sketch::Entity::Arc {
                            center, start, end, ..
                        } => {
                            let (c, a, b) = (
                                sk.point(center).ok_or("pt")?,
                                sk.point(start).ok_or("pt")?,
                                sk.point(end).ok_or("pt")?,
                            );
                            let r = (a[0] - c[0]).hypot(a[1] - c[1]);
                            let a0 = (a[1] - c[1]).atan2(a[0] - c[0]);
                            let mut a1 = (b[1] - c[1]).atan2(b[0] - c[0]);
                            while a1 <= a0 {
                                a1 += std::f64::consts::TAU;
                            }
                            (0..=48)
                                .map(|k| {
                                    let t = a0 + (a1 - a0) * k as f64 / 48.0;
                                    sk.frame.to_world([c[0] + r * t.cos(), c[1] + r * t.sin()])
                                })
                                .collect()
                        }
                        gc_sketch::Entity::Circle { center, r, .. } => {
                            let c = sk.point(center).ok_or("pt")?;
                            (0..=96)
                                .map(|k| {
                                    let t = std::f64::consts::TAU * k as f64 / 96.0;
                                    sk.frame.to_world([c[0] + r * t.cos(), c[1] + r * t.sin()])
                                })
                                .collect()
                        }
                        gc_sketch::Entity::Ellipse {
                            center,
                            major,
                            ratio,
                            ..
                        } => {
                            let (c, m) =
                                (sk.point(center).ok_or("pt")?, sk.point(major).ok_or("pt")?);
                            let a = [m[0] - c[0], m[1] - c[1]];
                            (0..=96)
                                .map(|k| {
                                    let t = std::f64::consts::TAU * k as f64 / 96.0;
                                    sk.frame
                                        .to_world(gc_sketch::curve::ellipse_point(c, a, *ratio, t))
                                })
                                .collect()
                        }
                        gc_sketch::Entity::EllipticalArc {
                            center,
                            major,
                            ratio,
                            start,
                            end,
                            ..
                        } => {
                            let (c, m) =
                                (sk.point(center).ok_or("pt")?, sk.point(major).ok_or("pt")?);
                            let (s0, s1) =
                                (sk.point(start).ok_or("pt")?, sk.point(end).ok_or("pt")?);
                            let a = [m[0] - c[0], m[1] - c[1]];
                            let t0 = gc_sketch::curve::ellipse_param(c, a, *ratio, s0);
                            let mut t1 = gc_sketch::curve::ellipse_param(c, a, *ratio, s1);
                            while t1 <= t0 {
                                t1 += std::f64::consts::TAU;
                            }
                            (0..=64)
                                .map(|k| {
                                    let t = t0 + (t1 - t0) * k as f64 / 64.0;
                                    sk.frame
                                        .to_world(gc_sketch::curve::ellipse_point(c, a, *ratio, t))
                                })
                                .collect()
                        }
                        gc_sketch::Entity::Spline {
                            points,
                            degree,
                            interpolate,
                            ..
                        } => {
                            let ps = points
                                .iter()
                                .map(|p| sk.point(p).ok_or("pt"))
                                .collect::<Result<Vec<_>, _>>()?;
                            let bs = gc_sketch::curve::spline_curve(&ps, *degree, *interpolate)
                                .ok_or("a spline needs at least two points")?;
                            let n = (bs.breaks().len() * 16).max(32);
                            (0..=n)
                                .map(|k| sk.frame.to_world(bs.point(k as f64 / n as f64)))
                                .collect()
                        }
                    }
                }
                Ref::Edge(e) => {
                    let (bi, ei) = self.find_edge(e).ok_or("edge no longer exists")?;
                    let d = occ(self.bodies[bi].shape.edges())?;
                    let ed = &d[ei as usize];
                    vec![ed.start, ed.mid, ed.end]
                }
                _ => return Err(format!("`{r}` is not a curve")),
            };
            // Chain: reverse the piece if its end is closer to the current end.
            let mut seg = seg;
            if let Some(last) = pts.last() {
                let d0 = sub(seg[0], *last);
                let d1 = sub(*seg.last().expect("non-empty"), *last);
                if dot(d1, d1) < dot(d0, d0) {
                    seg.reverse();
                }
                if dot(sub(seg[0], *last), sub(seg[0], *last)) < 1e-12 {
                    seg.remove(0);
                }
            }
            pts.extend(seg);
        }
        let closed = pts.len() > 2
            && dot(
                sub(pts[0], *pts.last().expect("non-empty")),
                sub(pts[0], *pts.last().expect("non-empty")),
            ) < 1e-12;
        if closed {
            pts.pop();
        }
        occ(Shape::polyline(&pts, closed))
    }

    // R8-A: `fn hole` lives in regen/hole.rs.

    fn cosmetic_thread(&mut self, f: &Feature, p: &Params) -> R<Option<String>> {
        let refs = p.required_refs("face").map_err(perr)?;
        if refs.len() != 1 {
            return Err("select one cylindrical or conical face".into());
        }
        let Ref::Face(raw) = parse_ref(&refs[0]) else {
            return Err("cosmetic threads need a cylindrical face".into());
        };
        let face_name = raw.strip_prefix("face:").unwrap_or(raw);
        let (bi, fi) = self
            .find_face(face_name)
            .ok_or_else(|| format!("face `{face_name}` no longer exists — reselect it"))?;
        let spec =
            gc_core::standards::parse_thread(p.text("designation")).map_err(|e| e.message)?;
        let length = p.length("length").map_err(perr)?;
        if length <= 0.0 {
            return Err("thread length must be positive".into());
        }
        let faces = occ(self.bodies[bi].shape.faces())?;
        let fd = faces
            .get(fi as usize)
            .ok_or_else(|| format!("face `{face_name}` no longer exists — reselect it"))?;
        // R8-B: a cone takes a taper thread (or a thread following the face).
        if !matches!(
            fd.surface,
            gc_occt::SurfaceType::Cylinder | gc_occt::SurfaceType::Cone
        ) {
            return Err(format!(
                "`{face_name}` is not a cylinder or a cone — threads follow a cylindrical or conical face"
            ));
        }
        let class = if spec.class.is_empty() {
            p.text("class").trim().to_string()
        } else {
            spec.class.clone()
        };
        let mark = ThreadMark {
            feature: f.id.clone(),
            body: self.bodies[bi].id.clone(),
            face: face_name.to_string(),
            length,
            designation: spec.designation.clone(),
            class: String::new(),
            nominal: spec.major,
            pitch: spec.pitch,
            class_internal: spec.internal_class,
            class_external: spec.external_class,
            dir: None,
            hand: spec.hand,
            family: spec.family,
            ..Default::default() // R8-B: `model` is set by thread_feature (regen/thread_model.rs)
        };
        // Fail now if the face has no usable axis, rather than storing a mark
        // that never draws.
        let Some(info) = self.realize_thread(&mark) else {
            return Err("could not place a cosmetic thread on that face".into());
        };
        // The catalogue's default 6g means "6g on a shaft, 6H in a hole".
        let class = if class == "6g" && (info.internal || spec.family != "iso_metric") {
            String::new()
        } else {
            class
        };
        let (class, warning) = thread::checked_class(&spec, &class, info.internal)?;
        let mut mark = mark;
        mark.class = class;
        self.thread_marks.push(mark);
        Ok(warning)
    }

    /// Cosmetic threads as they sit on the model right now.
    pub fn threads(&self) -> Vec<ThreadInfo> {
        self.thread_marks
            .iter()
            .filter(|m| self.thread_decorated(m)) // R8-B: simplified threads have no decoration
            .filter_map(|m| self.realize_thread(m))
            .collect()
    }

    fn realize_thread(&self, m: &ThreadMark) -> Option<ThreadInfo> {
        // R8-B: the pre-thread body once the thread is modeled; cones too.
        let (shape, fi) = self.thread_face(m)?;
        let faces = shape.faces().ok()?;
        let fd = faces.get(fi as usize)?;
        if !matches!(
            fd.surface,
            gc_occt::SurfaceType::Cylinder | gc_occt::SurfaceType::Cone
        ) {
            return None;
        }
        let axis = fd.axis?;
        // Point the axis toward +Z (or +X / +Y when it lies in a horizontal
        // plane) so the length always starts at the lower end of the face.
        let mut dir = norm(axis.dir);
        let dominant = (0..3)
            .max_by(|&i, &j| dir[i].abs().total_cmp(&dir[j].abs()))
            .unwrap_or(2);
        if dir[dominant] < 0.0 {
            dir = scale(dir, -1.0);
        }
        // R8-A: a tapped hole's thread runs from where the tap enters.
        if let Some(d) = m.dir {
            if dot(d, dir) < 0.0 {
                dir = scale(dir, -1.0);
            }
        }
        let origin = axis.origin;
        let (t0, t1) = axial_extent(shape, fi, origin, dir).ok()?;
        let span = t1 - t0;
        if span < 1e-4 {
            return None;
        }
        let radius =
            Some(thread_model::face_radius(fd, origin, dir, t0, t1)).filter(|r| *r > 1e-6)?; // R8-B
        let len = m.length.min(span);
        if len < 1e-4 {
            return None;
        }
        let t0 = self.thread_start(m, t0, t1, len); // R8-B: flipped (a hole's entry is t0 by `dir`)
        let internal = cylinder_is_internal(shape, fi, origin, dir, radius).unwrap_or_else(|| {
            // No tessellation: a face nearer the minor diameter is a hole.
            let d = radius * 2.0;
            let minor = thread::minor_diameter(m.nominal, m.pitch);
            (d - minor).abs() + 0.15 < (d - m.nominal).abs()
        });
        // Just clear of the shaded surface. The ISO diameter is inside an
        // external solid (or outside a hole wall), so it would not be seen.
        let offset = (radius * 0.015).clamp(0.12, 0.6);
        let draw_radius = if internal {
            (radius - offset).max(radius * 0.85)
        } else {
            radius + offset
        };
        let minor = thread::minor_diameter(m.nominal, m.pitch);
        let cosmetic_radius = if internal {
            m.nominal * 0.5
        } else {
            minor * 0.5
        };
        if cosmetic_radius <= 0.1 {
            return None;
        }
        let class = if m.class.is_empty() {
            if internal {
                m.class_internal
            } else {
                m.class_external
            }
        } else {
            m.class.as_str()
        };
        Some(ThreadInfo {
            feature: m.feature.clone(),
            body: m.body.clone(),
            face: m.face.clone(),
            designation: m.designation.clone(),
            class: class.to_string(),
            internal,
            major: m.nominal,
            minor,
            pitch: m.pitch,
            face_radius: radius,
            draw_radius,
            cosmetic_radius,
            axis_origin: origin,
            axis_dir: dir,
            start: add(origin, scale(dir, t0)),
            end: add(origin, scale(dir, t0 + len)),
            length: len,
            arc: face_arc(shape, fi, origin, dir, radius),
            note: thread::note(
                m.family,
                &m.designation,
                class,
                m.hand,
                len,
                m.length >= 1e8,
            ),
            hand: m.hand.to_string(),
            family: m.family.to_string(),
        })
    }

    fn face_on(&self, body: &str, face: &str) -> Option<(usize, u32)> {
        let bi = self.body_index(body)?;
        let fi = self.bodies[bi].faces.iter().position(|f| f == face)?;
        Some((bi, fi as u32))
    }
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    sketch::cross(a, b)
}

/// Extent of a face along a unit axis, from the boundary edges.
fn axial_extent(shape: &Shape, face: u32, origin: [f64; 3], dir: [f64; 3]) -> R<(f64, f64)> {
    let edges = occ(shape.edges())?;
    let mut ts = Vec::new();
    for id in occ(shape.edges_of_face(face))? {
        let Some(e) = edges.get(id as usize) else {
            continue;
        };
        if e.degenerated {
            continue;
        }
        for p in [e.start, e.end, e.mid] {
            ts.push(dot(sub(p, origin), dir));
        }
        if let Some(c) = e.circle {
            ts.push(dot(sub(c.center, origin), dir));
        }
    }
    if ts.len() < 2 {
        return Err("could not measure the cylindrical face".into());
    }
    let t0 = ts.iter().copied().fold(f64::INFINITY, f64::min);
    let t1 = ts.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if t1 - t0 < 1e-6 {
        return Err("could not measure the cylindrical face".into());
    }
    Ok((t0, t1))
}

/// Outward normal toward the axis means the cylinder is a hole.
fn cylinder_is_internal(
    shape: &Shape,
    face: u32,
    origin: [f64; 3],
    dir: [f64; 3],
    radius: f64,
) -> Option<bool> {
    // Only this face, meshed on a copy: nothing stays on the (kept) shape.
    let mesh = shape.face(face).ok()?.mesh_fresh(0.8, 0.6).ok()?;
    let range = mesh.face_ranges.iter().find(|r| r.2 >= 3)?;
    let end = (range.1 + range.2) as usize;
    let step = ((range.2 as usize) / 8).max(1);
    let mut score = 0.0;
    let mut n = 0;
    let mut i = range.1 as usize;
    while i < end && n < 8 {
        let vi = mesh.indices.get(i).copied().unwrap_or(0) as usize * 3;
        if vi + 2 < mesh.positions.len() && vi + 2 < mesh.normals.len() {
            let p = [
                f64::from(mesh.positions[vi]),
                f64::from(mesh.positions[vi + 1]),
                f64::from(mesh.positions[vi + 2]),
            ];
            let normal = [
                f64::from(mesh.normals[vi]),
                f64::from(mesh.normals[vi + 1]),
                f64::from(mesh.normals[vi + 2]),
            ];
            let rel = sub(p, origin);
            let radial = sub(rel, scale(dir, dot(rel, dir)));
            let rl = dot(radial, radial).sqrt();
            if rl > radius * 0.5 {
                score += dot(normal, scale(radial, 1.0 / rl));
                n += 1;
            }
        }
        i += step;
    }
    (n > 0).then_some(score < 0.0)
}

/// `None` when the face goes all the way around its axis.
fn face_arc(
    shape: &Shape,
    face: u32,
    origin: [f64; 3],
    dir: [f64; 3],
    radius: f64,
) -> Option<thread::ThreadArc> {
    let edges = shape.edges().ok()?;
    let ids = shape.edges_of_face(face).ok()?;
    let (u, v) = {
        let tmp = if dir[2].abs() < 0.9 {
            [0.0, 0.0, 1.0]
        } else {
            [1.0, 0.0, 0.0]
        };
        let u = norm(cross(dir, tmp));
        (u, cross(dir, u))
    };
    let mut angs: Vec<f64> = Vec::new();
    for id in ids {
        let Some(e) = edges.get(id as usize) else {
            continue;
        };
        if e.degenerated {
            continue;
        }
        if e.closed {
            if let Some(c) = e.circle {
                if (c.radius - radius).abs() <= (0.02 * radius).max(1e-4) {
                    return None;
                }
            }
        }
        angs.extend(edge_angles(e, origin, dir, u, v));
    }
    if angs.len() < 2 {
        return None;
    }
    angs.sort_by(f64::total_cmp);
    let mut max_gap = 0.0;
    let mut gap_at = angs[0];
    for i in 0..angs.len() {
        let a = angs[i];
        let b = if i + 1 == angs.len() {
            angs[0] + std::f64::consts::TAU
        } else {
            angs[i + 1]
        };
        if b - a > max_gap {
            max_gap = b - a;
            gap_at = a;
        }
    }
    let sweep = std::f64::consts::TAU - max_gap;
    // A few degrees of gap is a seam in a full cylinder, not a partial face.
    if sweep > std::f64::consts::TAU - 40_f64.to_radians() || sweep < 1e-3 {
        return None;
    }
    let start = gap_at + max_gap;
    let u2 = norm(add(scale(u, start.cos()), scale(v, start.sin())));
    Some(thread::ThreadArc {
        u: u2,
        v: cross(dir, u2),
        sweep,
    })
}

fn edge_angles(
    e: &gc_occt::EdgeDescriptor,
    origin: [f64; 3],
    dir: [f64; 3],
    u: [f64; 3],
    v: [f64; 3],
) -> Vec<f64> {
    let polar = |p: [f64; 3]| -> Option<f64> {
        let rel = sub(p, origin);
        let radial = sub(rel, scale(dir, dot(rel, dir)));
        let rl = dot(radial, radial).sqrt();
        (rl > 1e-6).then(|| dot(radial, v).atan2(dot(radial, u)))
    };
    if e.circle.is_none() {
        return [e.start, e.mid, e.end]
            .into_iter()
            .filter_map(polar)
            .collect();
    }
    let (Some(a0), Some(am), Some(a1)) = (polar(e.start), polar(e.mid), polar(e.end)) else {
        return Vec::new();
    };
    if e.closed {
        return (0..16)
            .map(|i| i as f64 * std::f64::consts::TAU / 16.0)
            .collect();
    }
    let ccw = |from: f64, to: f64| {
        let mut d = to - from;
        while d < 0.0 {
            d += std::f64::consts::TAU;
        }
        while d >= std::f64::consts::TAU {
            d -= std::f64::consts::TAU;
        }
        d
    };
    let d_end = ccw(a0, a1);
    let d_mid = ccw(a0, am);
    let sweep = if d_mid <= d_end + 1e-3 {
        d_end
    } else {
        d_end - std::f64::consts::TAU
    };
    (0..=8).map(|i| a0 + sweep * i as f64 / 8.0).collect()
}

/// Regenerate a Component tab. `rollback`: stop after this feature.
pub fn regenerate(doc: &Document, tab: &str, rollback: Option<&str>) -> Result<Regen, String> {
    regenerate_config(doc, tab, rollback, None)
}

thread_local! {
    /// When this thread stops starting features; `None`: no limit.
    static DEADLINE: std::cell::Cell<Option<std::time::Instant>> = const { std::cell::Cell::new(None) };
}

/// The status message of a feature skipped because the time ran out.
pub const OUT_OF_TIME: &str = "not rebuilt: the time allowed for this rebuild ran out";

/// Run `f` with a time limit on this thread's rebuilds: once `limit` has
/// passed, each remaining feature is recorded as [`OUT_OF_TIME`] instead of
/// being built. gc-server sets one for signed-out guests, so a crafted model
/// cannot hold a geometry worker for minutes. A feature already running still
/// finishes: OCCT cannot be stopped in the middle of an operation.
pub fn with_time_limit<T>(limit: Option<std::time::Duration>, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<std::time::Instant>);
    impl Drop for Restore {
        fn drop(&mut self) {
            DEADLINE.with(|d| d.set(self.0));
        }
    }
    let at = limit.map(|l| std::time::Instant::now() + l);
    let _restore = Restore(DEADLINE.with(|d| d.replace(at)));
    f()
}

/// Whether this thread's time limit (see [`with_time_limit`]) has passed.
pub(crate) fn out_of_time() -> bool {
    DEADLINE.with(|d| d.get().is_some_and(|t| std::time::Instant::now() >= t))
}

/// Regenerate in a configuration (variable overrides; `None` = Default).
pub fn regenerate_config(
    doc: &Document,
    tab: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
) -> Result<Regen, String> {
    let ps = studio(doc, tab, configuration)?;
    let mut rg = Regen::start(doc, tab, &ps, configuration);
    for f in ps.ordered_features() {
        rg.step(f);
        if rollback == Some(f.id.as_str()) {
            break;
        }
    }
    rg.finish();
    Ok(rg)
}

/// The Component `tab` as configured (design tables applied).
fn studio<'a>(
    doc: &'a Document,
    tab: &str,
    configuration: Option<&str>,
) -> Result<std::borrow::Cow<'a, gc_core::PartStudio>, String> {
    let t = doc.tabs.get(tab).ok_or("tab not found")?;
    let TabKind::PartStudio(ps) = &t.kind else {
        return Err("not a Component".into());
    };
    if let Some(c) = configuration {
        if !ps.configurations.contains_key(c) {
            return Err(format!("configuration `{c}` does not exist"));
        }
    }
    // Design tables (R7-C): a configuration can override feature parameters and suppression.
    Ok(ps.configured(configuration))
}

impl Regen {
    /// The state before the first feature. `ps` is the configured Component.
    fn start(
        doc: &Document,
        tab: &str,
        ps: &gc_core::PartStudio,
        configuration: Option<&str>,
    ) -> Regen {
        let base = match doc.tabs.get(tab).map(|t| &t.kind) {
            Some(TabKind::PartStudio(p)) => p,
            _ => ps,
        };
        let vars = Variables::evaluate_scoped(&doc.variables, &base.variables_for(configuration));
        Regen {
            bodies: Vec::new(),
            status: BTreeMap::new(),
            sketches: HashMap::new(),
            planes: HashMap::new(),
            holes: Vec::new(),
            thread_marks: Vec::new(),
            tools: HashMap::new(),
            adds: HashMap::new(),
            holes_by_feature: HashMap::new(),
            seq: HashMap::new(),
            feature_names: FeatureNames::new(
                ps.features
                    .values()
                    .map(|f| (f.id.clone(), f.name.clone()))
                    .collect(),
            ),
            vars,
            feature_data: HashMap::new(),
            book: Default::default(),
            r6: r6::State::new(doc, tab, ps, configuration),
            tm: thread_model::State::new(ps), // R8-B
        }
    }

    /// Rebuild one feature (or record it as suppressed).
    fn step(&mut self, f: &Feature) {
        let n = self.seq.len();
        self.seq.entry(f.id.clone()).or_insert(n);
        if f.suppressed {
            self.status.insert(
                f.id.clone(),
                FeatureStatus {
                    status: "ok",
                    message: Some("suppressed".into()),
                    data: None,
                    ms: None,
                },
            );
            return;
        }
        if out_of_time() {
            self.status.insert(
                f.id.clone(),
                FeatureStatus {
                    status: "error",
                    message: Some(OUT_OF_TIME.into()),
                    data: None,
                    ms: None,
                },
            );
            return;
        }
        let t0 = std::time::Instant::now();
        let def = find(&f.kind).or_else(|| (f.kind == "mesh").then(mesh_body::def));
        let (status, message) = match def {
            None => ("error", Some(format!("unknown feature type `{}`", f.kind))),
            Some(def) => match self.feature(f, &def) {
                Ok(None) => ("ok", None),
                Ok(Some(w)) => ("warning", Some(w)),
                // An exception without text (OCCT can throw one) still tells the user which feature and why to look.
                Err(e) if e.trim().is_empty() => ("error", Some(format!("{} failed to rebuild and the geometry kernel gave no reason; check its references and sizes", f.name))),
                Err(e) => ("error", Some(e)),
            },
        };
        let ms = (t0.elapsed().as_secs_f64() * 100_000.0).round() / 100.0;
        let data = self.feature_data.remove(&f.id);
        self.status.insert(
            f.id.clone(),
            FeatureStatus {
                status,
                message,
                data,
                ms: Some(ms),
            },
        );
    }

    /// Every OCCT shape this state holds (tests: kept states stay unmodified).
    pub(crate) fn held_shapes(&self) -> Vec<&Shape> {
        let mut v: Vec<&Shape> = self.bodies.iter().map(|b| &b.shape).collect();
        v.extend(self.tools.values().flatten());
        v.extend(self.adds.values().flatten());
        v.extend(self.r6.curves.values().flatten().map(|c| &c.shape));
        v
    }

    /// After the last feature (or the rollback bar).
    fn finish(&mut self) {
        self.sheet_finish();
        self.model_threads(); // R8-B: modeled threads, after the last feature
    }
}

// ---------------------------------------------------------------- output

/// JSON shape consumed by the web Component (`RegenResult` in the UI).
pub fn to_json(rg: &Regen, timings_ms: f64) -> serde_json::Value {
    let mut v = to_json_with(rg, &output::Options::default()).0;
    v["timings"] = serde_json::json!({ "total_ms": timings_ms });
    v
}

/// [`to_json`] with the perf contract's options: bodies the client holds
/// (`known`) are sent as `{id, name, hash, unchanged: true}`, and each body's
/// output can come from this thread's body cache (regen/output.rs). `timings`
/// holds `output_ms`, `bodies_sent` and `bodies_unchanged`; the caller adds
/// the rest.
pub fn to_json_with(rg: &Regen, opts: &output::Options) -> (serde_json::Value, output::Stats) {
    let t0 = std::time::Instant::now();
    let mut planes = serde_json::Map::new();
    for (k, v) in &rg.planes {
        planes.insert(format!("feature:{k}"), frame_json(v));
    }
    // Additive (R5 F4/F5): the frame each sketch used, and its resolved projections.
    let sketch_frames: serde_json::Map<String, serde_json::Value> = rg
        .sketches
        .iter()
        .map(|(k, v)| (k.clone(), frame_json(&v.frame)))
        .collect();
    let projections: serde_json::Map<String, serde_json::Value> = rg
        .sketches
        .iter()
        .filter_map(|(k, v)| {
            Some((
                k.clone(),
                serde_json::to_value(v.projections.as_ref()?).ok()?,
            ))
        })
        .collect();
    // The edges bounding each face sketch's regions (`region_rule` 2): the app finds the
    // same regions from them.
    let sketch_bounds: serde_json::Map<String, serde_json::Value> = rg
        .sketches
        .iter()
        .filter_map(|(k, v)| Some((k.clone(), serde_json::to_value(v.bounds.as_ref()?).ok()?)))
        .collect();
    let thread_infos = rg.threads();
    let mut stats = output::Stats::default();
    output::take_times();
    let bodies: Vec<serde_json::Value> = rg
        .bodies
        .iter()
        .map(|b| {
            let held = |o: &std::rc::Rc<std::cell::RefCell<output::Out>>| {
                opts.known.is_some_and(|k| k.contains(&o.borrow().hash_for(&b.id, &b.name)))
            };
            // An output already made at a finer quality answers a coarser request: by reference when the client
            // holds it, else in full (more bytes once, but no mass, descriptors or mesh made again).
            let finer = || {
                let mut have: Vec<_> = opts.quality.accepts_finer().iter().filter_map(|&q| output::cached(rg, b, &thread_infos, q)).collect();
                let i = have.iter().position(&held).or_else(|| have.iter().position(|o| o.borrow().content().is_some()))?;
                Some(have.swap_remove(i))
            };
            // The summary (hash, face frames) first: a body the client holds needs nothing more, and its face
            // frames stay with the client too (perf contract: `planes` carries the frames of bodies sent in full).
            let out = opts.cache.then(finer).flatten().unwrap_or_else(|| output::body(rg, b, &thread_infos, opts.cache, false, opts.quality));
            let hash = out.borrow().hash_for(&b.id, &b.name);
            if held(&out) {
                stats.bodies_unchanged += 1;
                return serde_json::json!({ "id": b.id, "name": b.name, "hash": hash, "unchanged": true });
            }
            let out = if out.borrow().content().is_some() { out } else { output::body(rg, b, &thread_infos, opts.cache, true, opts.quality) };
            let out = out.borrow();
            for (k, v) in &out.planes {
                planes.insert(k.clone(), v.clone());
            }
            stats.bodies_sent += 1;
            let mut body = serde_json::Map::new();
            body.insert("id".into(), serde_json::json!(b.id));
            body.insert("name".into(), serde_json::json!(b.name));
            body.insert("hash".into(), serde_json::json!(hash));
            if let Some(serde_json::Value::Object(m)) = out.content() {
                stats.triangles_sent += m
                    .get("mesh_stats")
                    .and_then(|s| s["all"]["triangles"].as_u64())
                    .unwrap_or(0) as usize;
                for (k, v) in m {
                    body.insert(k.clone(), v.clone());
                }
            }
            serde_json::Value::Object(body)
        })
        .collect();
    let (curves, members, r6_extra) = r6::json_extras(rg);
    let mut v = serde_json::json!({
        "bodies": bodies,
        "curves": curves,
        "members": members,
        "r6": r6_extra,
        "features": rg.status,
        "planes": planes,
        "sketch_frames": sketch_frames,
        "projections": projections,
        "sketch_bounds": sketch_bounds,
        "holes": rg.holes,
        "threads": thread_infos,
        "thread_models": thread_model::report_json(rg), // R8-B
        "thread_cache": thread_model::cache_stats(), // R8-B
    });
    let ms = |d: std::time::Duration| (d.as_secs_f64() * 100_000.0).round() / 100.0;
    stats.output_ms = ms(t0.elapsed());
    let [mesh, mass] = output::take_times();
    stats.mesh_ms = ms(mesh);
    stats.mass_ms = ms(mass);
    v["timings"] = serde_json::json!({
        "output_ms": stats.output_ms,
        "mesh_ms": stats.mesh_ms,
        "mass_ms": stats.mass_ms,
        "triangles_sent": stats.triangles_sent,
        "bodies_sent": stats.bodies_sent,
        "bodies_unchanged": stats.bodies_unchanged,
    });
    (v, stats)
}

impl Regen {
    /// One body's output, as [`to_json`] sends it (without `id`, `name`, `hash`).
    fn body_content(
        &self,
        b: &Body,
        thread_infos: &[ThreadInfo],
        quality: output::MeshQuality,
    ) -> (serde_json::Value, Vec<(String, serde_json::Value)>) {
        use base64::Engine;
        let rg = self;
        let b64 = base64::engine::general_purpose::STANDARD;
        let f32b =
            |v: &[f32]| b64.encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
        let u32b =
            |v: &[u32]| b64.encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
        let mut planes: Vec<(String, serde_json::Value)> = Vec::new();
        let bb = b.shape.bounding_box_fast().ok().flatten();
        let diag = bb
            .map(|x| {
                (0..3)
                    .map(|i| (x.max[i] - x.min[i]).powi(2))
                    .sum::<f64>()
                    .sqrt()
            })
            .unwrap_or(100.0);
        // Tight angular deflection so holes stay round in the view, not N-gons.
        // A part that came from an import keeps the import's mesh quality
        // after features change it (a fillet, a cut), so its unchanged faces
        // keep the triangles they were imported with and only new faces are
        // meshed: finer deflections would mesh the whole part again, at
        // several times the triangles of the part as imported.
        let mopts = quality.options(diag, b.pre.as_deref().map(|p| p.mesh));
        let (lin, ang) = (mopts.linear, mopts.angular);
        let reuse = b.pre.as_deref().is_some_and(|p| p.mesh == (lin, ang));
        // An import's mesh is made once with the import (on the shape); any
        // other body is meshed on a copy, so no triangulation stays on shapes
        // the regeneration cache keeps (it would change later bounding boxes).
        // A part changed since its import keeps the import's triangulations
        // on the faces it still shares with it (mesh_keep, also on a copy).
        // At another quality than the import's, an import is meshed on a copy too.
        let mode = if b.precomputed().is_some() && reuse {
            gc_occt::MeshMode::Shape
        } else if b.pre.is_some() {
            gc_occt::MeshMode::Keep
        } else {
            gc_occt::MeshMode::Fresh
        };
        let mesh = output::timed(output::Stage::Mesh, || {
            b.shape.mesh_with(&mopts, mode).unwrap_or_default()
        });
        let descs = b.face_descriptors();
        let face_colors = b.face_colors();
        let enames = edge_names(b);
        let free = surfaces::free_edge_set(b); // R7-A
        let mut faces: Vec<serde_json::Value> = mesh
            .face_ranges
            .iter()
            .map(|&(fi, start, count)| {
                let name = b.faces.get(fi as usize).cloned().unwrap_or_default();
                let d = descs.get(fi as usize);
                let planar = d.is_some_and(|d| matches!(d.surface, gc_occt::SurfaceType::Plane));
                if planar {
                    if let Some(n) = d.and_then(|d| d.normal) {
                        planes.push((format!("face:{name}"), frame_json(&Frame::from_normal(d.map(|d| d.centroid).unwrap_or_default(), n))));
                    }
                }
                // Additive (R6): a face the imported file coloured on its own.
                let color = face_colors.iter().find(|(i, _)| *i == fi).map(|(_, c)| *c);
                let mut face = serde_json::json!({
                    "ref": format!("face:{name}"),
                    "start": start, "count": count,
                    "type": d.map(|d| format!("{:?}", d.surface).to_lowercase()).unwrap_or_default(),
                    "area": d.map(|d| d.area),
                    "origin": d.map(|d| d.centroid),
                    "normal": d.and_then(|d| d.normal),
                    "axis": d.and_then(|d| d.axis.as_ref()).map(|a| serde_json::json!({ "origin": a.origin, "dir": a.dir })),
                    "radius": d.and_then(|d| d.radius),
                });
                if let Some(c) = color {
                    face["color"] = serde_json::json!(c);
                }
                face
            })
            .collect();
        // R7-D: holes, fillets, chamfers and bosses, recognised on every body.
        recognize::annotate(&b.shape, &descs, &b.faces, &mut faces);
        let mut edges: Vec<serde_json::Value> = mesh
            .edges
            .iter()
            .map(|e| {
                let mut j = serde_json::json!({ "ref": format!("edge:{}", enames.get(e.edge_index as usize).cloned().unwrap_or_default()), "points": f32b(&e.points) });
                // R7-A: an open edge of a surface (Fill and Extend pick these).
                if free.contains(&e.edge_index) {
                    j["free"] = serde_json::json!(true);
                }
                j
            })
            .collect();
        // Cosmetic curves ride along as edges the viewport draws apart from
        // the solid. The `thread:` prefix is what keeps them out of picks.
        for t in thread_infos
            .iter()
            .filter(|t| t.body == b.id && rg.thread_draws_cosmetic(t))
        {
            // R8-B
            for (i, curve) in thread_model::display_curves(rg, t).into_iter().enumerate() {
                // R8-B: cones
                edges.push(serde_json::json!({
                    "ref": format!("thread:{}:{i}", t.feature),
                    "points": f32b(&curve),
                }));
            }
        }
        let mass = output::timed(output::Stage::Mass, || b.mass());
        // The display mesh's vertices sit on chords, so a box taken from them reads Ø35.992 for a Ø36
        // collar; the B-rep's own box is exact. An unchanged import keeps the mesh box (clients fall back
        // to it): its parts can have thousands of faces and the cold-load budget has no room for them.
        let bbox = if b.precomputed().is_some() {
            None
        } else {
            output::timed(output::Stage::Mass, || {
                b.shape.bounding_box().ok().flatten()
            })
        };
        let mut body = serde_json::json!({
            "kind": b.kind,
            "positions": f32b(&mesh.positions),
            "normals": f32b(&mesh.normals),
            "indices": u32b(&mesh.indices),
            "faces": faces,
            "edges": edges,
            // `inertia`: row-major, about `com`, unit density (mm⁵); only for solids (gc_occt::MassProperties).
            "mass": mass.map(|m| {
                let mut j = serde_json::json!({ "volume": m.volume, "area": m.area, "com": m.center_of_mass });
                if m.volume > 0.0 {
                    j["inertia"] = serde_json::json!(m.inertia);
                }
                j
            }),
            "bbox": bbox.map(|bb| serde_json::json!({ "min": bb.min, "max": bb.max })),
            "sheet": b.sheet,
            "color": b.color,
            "mesh_stats": mesh_stats_json(&mesh, &descs, quality, &mopts),
        });
        // R8-B: a part with modeled threads also sends its pre-thread mesh (assembly far LOD).
        if let Some(lod) = thread_model::lod_json(rg, b, lin, ang) {
            body["lod"] = lod;
            body["triangles"] = serde_json::json!(mesh.indices.len() / 3);
        }
        (body, planes)
    }
}

/// What the display mesh is made of, sent next to it: the quality asked for,
/// its deflections, and triangle shape over all faces and over the curved
/// ones (planes, cylinders and cones shade alike however thin their
/// triangles are, and keep BRepMesh's long strips).
fn mesh_stats_json(
    mesh: &gc_occt::Mesh,
    descs: &[gc_occt::FaceDescriptor],
    quality: output::MeshQuality,
    o: &gc_occt::MeshOptions,
) -> serde_json::Value {
    use gc_occt::SurfaceType as S;
    let curved: Vec<u32> = descs
        .iter()
        .filter(|d| !matches!(d.surface, S::Plane | S::Cylinder | S::Cone))
        .map(|d| d.index)
        .collect();
    let q = |m: gc_occt::MeshQuality| {
        let r1 = |v: f64| (v * 10.0).round() / 10.0;
        serde_json::json!({ "triangles": m.triangles, "sliver_pct": r1(m.sliver_pct), "p95_aspect": r1(m.p95_aspect) })
    };
    serde_json::json!({
        "quality": quality.name(),
        "linear_mm": o.linear,
        "angular_rad": o.angular,
        "all": q(mesh.quality(None)),
        "curved": q(mesh.quality(Some(&curved))),
    })
}

fn frame_json(f: &Frame) -> serde_json::Value {
    serde_json::json!({ "origin": f.origin, "x": f.x, "y": f.y, "n": f.n })
}

/// STEP (AP214) of all solid bodies, named.
pub fn to_step(rg: &Regen) -> Result<Vec<u8>, String> {
    to_step_filtered(rg, None)
}

/// STEP of `body_id`, or every solid when omitted.
pub fn to_step_filtered(rg: &Regen, body_id: Option<&str>) -> Result<Vec<u8>, String> {
    let parts: Vec<gc_occt::NamedShape> = rg
        .bodies
        .iter()
        .filter(|b| body_id.map(|id| b.id == id).unwrap_or(true))
        .map(|b| gc_occt::NamedShape {
            name: Some(b.name.clone()),
            shape: b.shape.clone(),
        })
        .collect();
    if parts.is_empty() {
        return Err(body_id
            .map(|id| format!("no body `{id}` to export"))
            .unwrap_or_else(|| "no solid to export".into()));
    }
    occ(gc_occt::io::write_step(&parts))
}

/// Binary STL of all bodies (print tessellation).
pub fn to_stl(rg: &Regen) -> Result<Vec<u8>, String> {
    to_stl_filtered(rg, None, StlQuality::Print)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StlQuality {
    /// Default print mesh (~0.05 mm / 7°).
    Print,
    /// Finer mesh so holes are round in a slicer (~0.015 mm / 3.5°).
    Fine,
}

/// Binary STL of `body_id` (or every solid) at `quality`.
pub fn to_stl_filtered(
    rg: &Regen,
    body_id: Option<&str>,
    quality: StlQuality,
) -> Result<Vec<u8>, String> {
    let shapes: Vec<Shape> = rg
        .bodies
        .iter()
        .filter(|b| body_id.map(|id| b.id == id).unwrap_or(true))
        .map(|b| b.shape.clone())
        .collect();
    if shapes.is_empty() {
        return Err(body_id
            .map(|id| format!("no body `{id}` to export"))
            .unwrap_or_else(|| "no solid to export".into()));
    }
    let (lin, ang) = match quality {
        StlQuality::Print => (0.05, 0.12),
        StlQuality::Fine => (0.015, 0.06),
    };
    let c = occ(Shape::compound(&shapes))?;
    occ(c.to_stl(lin, ang))
}

/// Sheet-metal flat pattern outline (base + unfolded flanges) for DXF export:
/// returns closed polylines in the base frame.
pub fn flat_pattern(sm: &SheetMetal) -> Vec<Vec<[f64; 2]>> {
    // R7-B: the exact flat (developed from the folded part) when there is one.
    if let Some(flat) = &sm.model.flat {
        return flat.loops.iter().map(|l| l.points.clone()).collect();
    }
    let mut out = vec![sm.outline.clone()];
    for fl in &sm.flanges {
        // Bend allowance (K-factor) + flat flange length beyond the bend.
        let ba = fl.angle_deg.to_radians() * (sm.bend_radius + sm.k_factor * sm.thickness);
        let flat = ba + (fl.length - (sm.bend_radius + sm.thickness)).max(0.0);
        let d = [fl.b[0] - fl.a[0], fl.b[1] - fl.a[1]];
        let l = d[0].hypot(d[1]).max(1e-12);
        // Outward normal: away from the outline's centroid.
        let c = sm
            .outline
            .iter()
            .fold([0.0, 0.0], |acc, p| [acc[0] + p[0], acc[1] + p[1]]);
        let c = [
            c[0] / sm.outline.len().max(1) as f64,
            c[1] / sm.outline.len().max(1) as f64,
        ];
        let mut nrm = [-d[1] / l, d[0] / l];
        let mid = [(fl.a[0] + fl.b[0]) / 2.0, (fl.a[1] + fl.b[1]) / 2.0];
        if (mid[0] - c[0]) * nrm[0] + (mid[1] - c[1]) * nrm[1] < 0.0 {
            nrm = [-nrm[0], -nrm[1]];
        }
        out.push(vec![
            fl.a,
            fl.b,
            [fl.b[0] + nrm[0] * flat, fl.b[1] + nrm[1] * flat],
            [fl.a[0] + nrm[0] * flat, fl.a[1] + nrm[1] * flat],
        ]);
    }
    out
}

/// Millimetres for callout text: at most 3 decimals, no trailing zeros.
fn fmt_mm(v: f64) -> String {
    let s = format!("{v:.3}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}
