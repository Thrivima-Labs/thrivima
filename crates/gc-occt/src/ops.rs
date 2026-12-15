//! Feature operations and booleans, with topology history.
//!
//! # History semantics
//!
//! Every operation returns an [`OpResult`]: the result shape plus, for each
//! input (in the order documented on the method), one [`ElementHistory`] per
//! face and per edge of that input, indexed by the input's stable face/edge
//! index. Result indices refer to the result's stable face/edge maps.
//!
//! * `modified`: result elements this element became. OCCT's
//!   `Modified()` answer (e.g. a face trimmed by a boolean, a face shortened
//!   by a fillet). If OCCT reports nothing and the very same element
//!   (`IsSame`) is still in the result, it is reported as `unchanged` with
//!   itself as the single image.
//! * `generated_faces` / `generated_edges`: elements created *from* this one
//!   (`Generated()`): side faces swept by profile edges, fillet faces
//!   rolled along an edge, ...
//! * `deleted`: OCCT's `IsDeleted()`: the element has no image in the
//!   result.
//!
//! For sweeps, the profile face of an extrusion is reused as the start cap
//! (reported `unchanged`, and listed in [`OpResult::first_faces`]); profile
//! edges generate the side faces. An element can also be neither modified,
//! unchanged nor deleted ([`ElementStatus::Consumed`]), e.g. when an
//! algorithm reports only generated elements for it.
//!
//! Removed faces of [`Shape::shell`] are reported as modified into the rim
//! face that closes the wall at the opening.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{cross, norm, p3, scale, shape_list, v3, Shape, Vec3};

/// How one input face or edge maps into the result. See the module docs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ElementHistory {
    /// Result elements (same kind) this element was modified into, or itself
    /// when `unchanged`.
    pub modified: Vec<u32>,
    /// Result faces generated from this element.
    pub generated_faces: Vec<u32>,
    /// Result edges generated from this element.
    pub generated_edges: Vec<u32>,
    /// The element is gone from the result.
    pub deleted: bool,
    /// The identical element is in the result (`modified` holds its index).
    pub unchanged: bool,
}

/// Summary classification of an [`ElementHistory`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ElementStatus {
    Unchanged,
    Modified,
    Deleted,
    /// No image of the same kind (it may still have generated elements).
    Consumed,
}

impl ElementHistory {
    /// Classify the record.
    pub fn status(&self) -> ElementStatus {
        if self.unchanged {
            ElementStatus::Unchanged
        } else if !self.modified.is_empty() {
            ElementStatus::Modified
        } else if self.deleted {
            ElementStatus::Deleted
        } else {
            ElementStatus::Consumed
        }
    }
}

/// History of one input shape.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InputHistory {
    /// Indexed by the input's stable face index.
    pub faces: Vec<ElementHistory>,
    /// Indexed by the input's stable edge index.
    pub edges: Vec<ElementHistory>,
}

/// Relation of a result element to an input element.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Relation {
    Unchanged,
    Modified,
    Generated,
}

/// Where a result element came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Origin {
    pub input: usize,
    /// True for an input face, false for an input edge.
    pub from_face: bool,
    pub index: u32,
    pub relation: Relation,
}

/// Topology history of an operation, per input.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct History {
    pub inputs: Vec<InputHistory>,
}

impl History {
    fn from_records(records: Vec<ffi::HistoryRecord>, n_inputs: usize) -> Self {
        let mut inputs = vec![InputHistory::default(); n_inputs];
        for r in records {
            let i = r.input as usize;
            if i >= inputs.len() {
                inputs.resize(i + 1, InputHistory::default());
            }
            let list = if r.kind == 0 {
                &mut inputs[i].faces
            } else {
                &mut inputs[i].edges
            };
            let idx = r.index as usize;
            if list.len() <= idx {
                list.resize(idx + 1, ElementHistory::default());
            }
            list[idx] = ElementHistory {
                modified: r.modified.into_iter().collect(),
                generated_faces: r.generated_faces.into_iter().collect(),
                generated_edges: r.generated_edges.into_iter().collect(),
                deleted: r.deleted,
                unchanged: r.unchanged,
            };
        }
        History { inputs }
    }

    /// History of face `index` of input `input`.
    pub fn face(&self, input: usize, index: u32) -> Option<&ElementHistory> {
        self.inputs.get(input)?.faces.get(index as usize)
    }

    /// History of edge `index` of input `input`.
    pub fn edge(&self, input: usize, index: u32) -> Option<&ElementHistory> {
        self.inputs.get(input)?.edges.get(index as usize)
    }

    /// Reverse lookup: every input element that result face `face` came from.
    pub fn face_origins(&self, face: u32) -> Vec<Origin> {
        let mut out = Vec::new();
        for (input, h) in self.inputs.iter().enumerate() {
            for (from_face, list) in [(true, &h.faces), (false, &h.edges)] {
                for (index, e) in list.iter().enumerate() {
                    let relation = if e.modified.contains(&face) {
                        Some(if e.unchanged {
                            Relation::Unchanged
                        } else {
                            Relation::Modified
                        })
                    } else if e.generated_faces.contains(&face) {
                        Some(Relation::Generated)
                    } else {
                        None
                    };
                    // `modified` of an edge lists result edges, not faces.
                    if let Some(relation) = relation {
                        if from_face || relation == Relation::Generated {
                            out.push(Origin {
                                input,
                                from_face,
                                index: index as u32,
                                relation,
                            });
                        }
                    }
                }
            }
        }
        out
    }
}

/// Result of a modelling operation: the shape and its topology history.
#[derive(Debug, Clone)]
pub struct OpResult {
    pub shape: Shape,
    pub history: History,
    /// Result faces forming the start cap of a sweep (extrude, revolve,
    /// sweep, loft); empty otherwise.
    pub first_faces: Vec<u32>,
    /// Result faces forming the end cap of a sweep; empty otherwise.
    pub last_faces: Vec<u32>,
    /// When OCCT's default run failed and a standard repair gave a sound
    /// result instead ([`Shape::shell`]): what failed and which repair was
    /// used; for [`Shape::loft_with`], which sections were refitted.
    pub repair: Option<String>,
}

impl OpResult {
    fn from_ffi(o: ffi::OpOut, n_inputs: usize) -> Self {
        OpResult {
            shape: Shape::from_ptr(o.shape),
            history: History::from_records(o.history, n_inputs),
            first_faces: o.first.into_iter().collect(),
            last_faces: o.last.into_iter().collect(),
            repair: (!o.note.is_empty()).then(|| o.note.to_string()),
        }
    }

    pub(crate) fn wrap(
        r: std::result::Result<ffi::OpOut, cxx::Exception>,
        n_inputs: usize,
    ) -> Result<Self> {
        Ok(OpResult::from_ffi(r?, n_inputs))
    }
}

/// How a chamfer is sized besides its first distance.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ChamferSize {
    /// The distance on the other side.
    TwoDistances(f64),
    /// The angle (radians) between the chamfer face and the first side.
    DistanceAngle(f64),
}

/// How a loft joins its sections at an inner section.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoftContinuity {
    /// Position only: the loft may crease there (each side lofted on its own).
    G0 = 0,
    /// Tangent-continuous; the curvature may change.
    G1 = 1,
    /// Curvature-continuous.
    G2 = 2,
}

impl LoftContinuity {
    /// `g0`, `g1` or `g2` (any case).
    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "g0" => Some(Self::G0),
            "g1" => Some(Self::G1),
            "g2" => Some(Self::G2),
            _ => None,
        }
    }
}

/// Options of [`Shape::loft_with`].
#[derive(Debug, Clone, PartialEq)]
pub struct LoftOptions {
    /// At every inner section without its own entry in `joints`.
    pub continuity: LoftContinuity,
    /// Per inner section (the first inner section is `joints[0]`).
    pub joints: Vec<LoftContinuity>,
    /// Refit closed sections whose only kink is where a spline closes.
    pub smooth_closures: bool,
}

impl LoftOptions {
    /// Every inner section joined with `c`; closures smoothed unless G0.
    pub fn all(c: LoftContinuity) -> Self {
        LoftOptions {
            continuity: c,
            joints: Vec::new(),
            smooth_closures: c != LoftContinuity::G0,
        }
    }
}

/// Boolean operation kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BooleanOp {
    Fuse,
    Cut,
    Common,
    /// Split the argument by the tools (all pieces are kept).
    Split,
}

/// Boolean options.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BooleanOptions {
    /// Fuzzy tolerance (`SetFuzzyValue`): treat near-coincident geometry
    /// within this distance as coincident. `None` = exact.
    pub fuzzy: Option<f64>,
    /// Run the boolean on OCCT's thread pool.
    pub parallel: bool,
}

impl Default for BooleanOptions {
    fn default() -> Self {
        BooleanOptions {
            fuzzy: None,
            parallel: true,
        }
    }
}

/// Orientation law of a sweep's profile along the path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum SweepMode {
    /// Corrected Frenet frame (minimal twist; the usual choice).
    #[default]
    CorrectedFrenet,
    /// Frenet frame (follows curvature, e.g. helices).
    Frenet,
    /// Constant orientation.
    Fixed,
    /// Discrete trihedron (robust for paths with C1 breaks).
    Discrete,
}

/// Row-major 4x4 identity.
pub const IDENTITY: [f64; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

/// Row-major rotation matrix of `angle` radians about the axis through
/// `origin` along `dir` (right-hand rule).
pub fn rotation_matrix(origin: Vec3, dir: Vec3, angle: f64) -> Result<[f64; 16]> {
    let n = norm(dir);
    if n.is_nan() || n <= 1e-12 {
        return Err(OcctError::InvalidInput(
            "rotation axis must be non-zero".into(),
        ));
    }
    let [x, y, z] = scale(dir, 1.0 / n);
    let (s, c) = angle.sin_cos();
    let t = 1.0 - c;
    let r = [
        [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
    ];
    let mut m = IDENTITY;
    for i in 0..3 {
        for j in 0..3 {
            m[i * 4 + j] = r[i][j];
        }
        // p' = R (p - o) + o
        m[i * 4 + 3] = origin[i] - (0..3).map(|j| r[i][j] * origin[j]).sum::<f64>();
    }
    Ok(m)
}

/// Row-major translation matrix.
pub fn translation_matrix(v: Vec3) -> [f64; 16] {
    let mut m = IDENTITY;
    m[3] = v[0];
    m[7] = v[1];
    m[11] = v[2];
    m
}

impl Shape {
    // ------------------------------------------------------------ sweeps

    /// Linear extrusion (prism) of a face, wire, edge or vertex along `v`.
    /// History input 0 = `self`; profile edges generate the side faces, the
    /// start/end caps are in `first_faces`/`last_faces`.
    pub fn extrude(&self, v: Vec3) -> Result<OpResult> {
        OpResult::wrap(ffi::op_extrude(self.raw(), &p3(v), false), 1)
    }

    /// Symmetric extrusion: total length |v|, half on each side of the
    /// profile plane. History as [`Shape::extrude`].
    pub fn extrude_symmetric(&self, v: Vec3) -> Result<OpResult> {
        OpResult::wrap(ffi::op_extrude(self.raw(), &p3(v), true), 1)
    }

    /// Extrude a planar face by `height` along its normal with a draft:
    /// side faces lean inwards by `draft_angle` radians (negative: outwards).
    /// History input 0 = the face (edges generate the drafted side faces).
    pub fn extrude_draft(&self, height: f64, draft_angle: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_extrude_draft(self.raw(), height, draft_angle), 1)
    }

    /// Revolve around the axis (`origin`, `dir`) by `angle` radians (sign
    /// follows the right-hand rule; |angle| ≥ 2π gives a full revolution).
    /// History input 0 = `self`.
    pub fn revolve(&self, origin: Vec3, dir: Vec3, angle: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_revolve(self.raw(), &p3(origin), &p3(dir), angle), 1)
    }

    /// Sweep this profile (face/wire) along `path` (wire or edge).
    /// History inputs: 0 = profile, 1 = path wire.
    pub fn sweep(&self, path: &Shape, mode: SweepMode) -> Result<OpResult> {
        let m = match mode {
            SweepMode::CorrectedFrenet => 0,
            SweepMode::Frenet => 1,
            SweepMode::Fixed => 2,
            SweepMode::Discrete => 3,
        };
        OpResult::wrap(ffi::op_sweep(self.raw(), path.raw(), m), 2)
    }

    /// Loft through `sections` (wires, faces → outer wire, edges, or vertices
    /// at either end). `solid` closes the ends; `ruled` uses straight
    /// rulings between consecutive sections instead of a smooth skin.
    /// History inputs: one per section (as wires).
    pub fn loft(sections: &[Shape], solid: bool, ruled: bool) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_loft(&shape_list(sections), solid, ruled),
            sections.len(),
        )
    }

    /// A loft along a path: the sections (wires, or faces → outer wire), in
    /// order along `path`, each placed where it lies on the path, blended
    /// along it with a corrected Frenet frame. `solid` closes the ends.
    /// History inputs: one per section, then the path.
    pub fn loft_along(sections: &[Shape], path: &Shape, solid: bool) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_loft_path(&shape_list(sections), path.raw(), solid),
            sections.len() + 1,
        )
    }

    /// A loft whose inner sections are each joined G0, G1 or G2
    /// ([`LoftOptions`]). G0 sections split the loft into pieces lofted on
    /// their own (they may crease there); within a piece the surface is C2,
    /// or C1 where a joint asks only G1. With `smooth_closures`, a closed
    /// section whose only kink is where a sketch spline closes is refitted
    /// as one periodic curve, so the seam the loft gets there is smooth;
    /// [`OpResult::repair`] says how far a section moved.
    pub fn loft_with(sections: &[Shape], solid: bool, o: &LoftOptions) -> Result<OpResult> {
        let inner = sections.len().saturating_sub(2);
        let joints: Vec<u8> = (0..inner)
            .map(|i| o.joints.get(i).copied().unwrap_or(o.continuity) as u8)
            .collect();
        OpResult::wrap(
            ffi::op_loft_cont(&shape_list(sections), solid, &joints, o.smooth_closures),
            sections.len(),
        )
    }

    // ------------------------------------------------------------ local ops

    /// Constant-radius fillet on the given edges (stable edge indices).
    /// Errors (never crashes) when the radius does not fit.
    /// History input 0 = `self`; filleted edges generate the fillet faces.
    pub fn fillet(&self, edges: &[u32], radius: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_fillet(self.raw(), edges, radius), 1)
    }

    /// Symmetric chamfer of `distance` on the given edges.
    /// History input 0 = `self`.
    pub fn chamfer(&self, edges: &[u32], distance: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_chamfer(self.raw(), edges, distance), 1)
    }

    /// Chamfer sized by two distances or a distance and an angle
    /// ([`ChamferSize`]); `d1` is measured on each edge's first side. That is
    /// `first_side[i]` (a face index) when it is beside `edges[i]`, else the
    /// edge's lower-indexed face; `flip` takes the other side throughout.
    /// History input 0 = `self`.
    pub fn chamfer_sized(
        &self,
        edges: &[u32],
        first_side: &[Option<u32>],
        d1: f64,
        size: ChamferSize,
        flip: bool,
    ) -> Result<OpResult> {
        let faces: Vec<i32> = (0..edges.len())
            .map(|i| {
                first_side
                    .get(i)
                    .copied()
                    .flatten()
                    .map_or(-1, |f| f as i32)
            })
            .collect();
        let (mode, v2) = match size {
            ChamferSize::TwoDistances(d2) => (1, d2),
            ChamferSize::DistanceAngle(a) => (2, a),
        };
        OpResult::wrap(
            ffi::op_chamfer_two(self.raw(), edges, &faces, mode, d1, v2, flip),
            1,
        )
    }

    /// Fillet whose radius follows `law` along each contour (a chain of
    /// tangent edges): (position 0..1, radius) pairs, rising from 0 to 1,
    /// interpolated smoothly. Where each contour starts:
    /// [`Shape::fillet_law_ends`]. History input 0 = `self`.
    pub fn fillet_law(&self, edges: &[u32], law: &[(f64, f64)]) -> Result<OpResult> {
        let flat: Vec<f64> = law.iter().flat_map(|&(t, r)| [t, r]).collect();
        OpResult::wrap(ffi::op_fillet_law(self.raw(), edges, &flat), 1)
    }

    /// Where each contour [`Shape::fillet_law`] makes on `edges` starts
    /// (position 0) and ends (position 1).
    pub fn fillet_law_ends(&self, edges: &[u32]) -> Result<Vec<(Vec3, Vec3)>> {
        let pts = ffi::fillet_law_ends(self.raw(), edges)?;
        Ok(pts.chunks(2).map(|c| (v3(c[0]), v3(c[1]))).collect())
    }

    /// Draft `faces` (stable indices) by `angle` radians about the neutral
    /// plane through `origin` with `normal`, which is also the pull direction.
    pub fn draft(&self, faces: &[u32], origin: Vec3, normal: Vec3, angle: f64) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_draft(self.raw(), faces, &p3(origin), &p3(normal), angle),
            1,
        )
    }

    /// Hollow the solid: remove `faces` (stable indices) and keep a wall of
    /// `thickness` inside the original skin (negative: wall grows outwards).
    /// History input 0 = `self`.
    ///
    /// When OCCT's default offset fails, the standard repairs are tried
    /// (complete intersection mode, ShapeFix + SameParameter on the input,
    /// thickening the open skin face by face); a repaired result must be a
    /// valid single solid that does not intersect itself, and says which
    /// repair it took in [`OpResult::repair`]. The error after all of them
    /// failed says what each ran into; [`Shape::shell_diagnosis`] finds where.
    pub fn shell(&self, faces: &[u32], thickness: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_shell(self.raw(), faces, thickness, 1e-6), 1)
    }

    /// Thicken a face or shell into a solid by offsetting it by `thickness`
    /// along its normal (negative: opposite side). History input 0 = `self`.
    pub fn thicken(&self, thickness: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_thicken(self.raw(), thickness), 1)
    }

    // ------------------------------------------------------------ transforms

    /// General affine transform, row-major 4x4 (last row must be 0 0 0 1).
    /// Similarities (rotation/reflection × uniform scale + translation) keep
    /// analytic geometry; other matrices go through `BRepBuilderAPI_GTransform`
    /// and convert curved surfaces to B-splines. History input 0 = `self`.
    pub fn transform(&self, m: &[f64; 16]) -> Result<OpResult> {
        OpResult::wrap(ffi::op_transform(self.raw(), m), 1)
    }

    /// Mirror across the plane through `origin` with `normal`.
    /// History input 0 = `self`.
    pub fn mirror(&self, origin: Vec3, normal: Vec3) -> Result<OpResult> {
        OpResult::wrap(ffi::op_mirror(self.raw(), &p3(origin), &p3(normal)), 1)
    }

    /// Translated copy.
    pub fn translated(&self, v: Vec3) -> Result<Shape> {
        Ok(self.transform(&translation_matrix(v))?.shape)
    }

    /// Rotated copy (`angle` radians about the axis through `origin`).
    pub fn rotated(&self, origin: Vec3, dir: Vec3, angle: f64) -> Result<Shape> {
        Ok(self.transform(&rotation_matrix(origin, dir, angle)?)?.shape)
    }

    /// `count` copies spaced by `step` (the first is `self`), returned as a
    /// compound or, with `fuse`, fused into one shape.
    pub fn linear_pattern(&self, step: Vec3, count: u32, fuse: bool) -> Result<Shape> {
        let copies = (0..count)
            .map(|i| self.translated(scale(step, f64::from(i))))
            .collect::<Result<Vec<_>>>()?;
        combine(copies, fuse)
    }

    /// `count` copies rotated about the axis (`origin`, `dir`). With
    /// `total_angle` a full turn (2π) the copies are spread evenly around it;
    /// otherwise the first is `self` and the last is at `total_angle`.
    pub fn circular_pattern(
        &self,
        origin: Vec3,
        dir: Vec3,
        count: u32,
        total_angle: f64,
        fuse: bool,
    ) -> Result<Shape> {
        let full = (total_angle.abs() - std::f64::consts::TAU).abs() < 1e-9;
        let step = if full || count < 2 {
            total_angle / f64::from(count.max(1))
        } else {
            total_angle / f64::from(count - 1)
        };
        let copies = (0..count)
            .map(|i| self.rotated(origin, dir, step * f64::from(i)))
            .collect::<Result<Vec<_>>>()?;
        combine(copies, fuse)
    }

    // ------------------------------------------------------------ booleans

    /// Boolean of `self` (argument, history input 0) with `tools` (history
    /// inputs 1..). Runs non-destructively; see [`BooleanOptions`].
    pub fn boolean(
        &self,
        op: BooleanOp,
        tools: &[Shape],
        opts: &BooleanOptions,
    ) -> Result<OpResult> {
        let code = match op {
            BooleanOp::Fuse => 0,
            BooleanOp::Cut => 1,
            BooleanOp::Common => 2,
            BooleanOp::Split => 3,
        };
        OpResult::wrap(
            ffi::op_boolean(
                code,
                self.raw(),
                &shape_list(tools),
                opts.fuzzy.unwrap_or(0.0),
                opts.parallel,
            ),
            1 + tools.len(),
        )
    }

    /// Union with all `tools` (default options).
    pub fn fuse(&self, tools: &[Shape]) -> Result<OpResult> {
        self.boolean(BooleanOp::Fuse, tools, &BooleanOptions::default())
    }

    /// Subtract all `tools` (default options).
    pub fn cut(&self, tools: &[Shape]) -> Result<OpResult> {
        self.boolean(BooleanOp::Cut, tools, &BooleanOptions::default())
    }

    /// Intersection with the `tools` (default options).
    pub fn common(&self, tools: &[Shape]) -> Result<OpResult> {
        self.boolean(BooleanOp::Common, tools, &BooleanOptions::default())
    }

    /// Split by the `tools`, keeping every piece (default options).
    pub fn split(&self, tools: &[Shape]) -> Result<OpResult> {
        self.boolean(BooleanOp::Split, tools, &BooleanOptions::default())
    }

    /// Merge coplanar/co-cylindrical faces and collinear edges
    /// (`ShapeUpgrade_UnifySameDomain`). Changes topology indices.
    pub fn unify(&self) -> Result<Shape> {
        Shape::wrap(ffi::unify_same_domain(self.raw()))
    }

    /// [`Shape::unify`] with face/edge history (input 0 = `self`), so names
    /// of merged faces can follow them.
    pub fn unify_with_history(&self) -> Result<OpResult> {
        OpResult::wrap(ffi::op_unify(self.raw()), 1)
    }

    /// 2D offset of planar faces by `distance` (negative shrinks), with
    /// round (`round = true`) or sharp (intersection) corners.
    pub fn offset_2d(&self, distance: f64, round: bool) -> Result<Shape> {
        Shape::wrap(ffi::offset_2d(
            self.raw(),
            distance,
            if round { 0 } else { 1 },
        ))
    }
}

fn combine(copies: Vec<Shape>, fuse: bool) -> Result<Shape> {
    match copies.split_first() {
        None => Err(OcctError::InvalidInput("pattern count must be > 0".into())),
        Some((first, [])) => Ok(first.clone()),
        Some((first, rest)) if fuse => Ok(first.fuse(rest)?.shape),
        Some(_) => Shape::compound(&copies),
    }
}

/// Unit vector perpendicular to both (helper for view frames).
pub(crate) fn unit_cross(a: Vec3, b: Vec3) -> Option<Vec3> {
    let c = cross(a, b);
    let n = norm(c);
    (n > 1e-12).then(|| scale(c, 1.0 / n))
}
