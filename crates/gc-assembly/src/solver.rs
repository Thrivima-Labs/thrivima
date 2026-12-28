//! Assembly mate solver.
//!
//! Unknowns: 6 pose parameters per movable rigid body (a rotation vector δθ
//! composed onto the body's current orientation, plus its translation) and
//! one scalar per measurable mate DOF that takes part in a relation, a limit
//! or a drive. After every accepted Levenberg–Marquardt step the rotation
//! increments are folded into the base orientations and reset to zero, so
//! the Jacobian is always taken at δθ = 0 (no gimbal lock, no wrap-around).
//!
//! As in `gc-sketch`, equations are grouped into connected components that
//! are solved independently with sparse normal equations (CscCholesky), and
//! an analysis pass (Gram–Schmidt over Jacobian rows, in mate order) gives
//! the remaining DOF per instance and flags redundant mates. See ADR 0007.

use crate::math::{exp_so3, log_so3, wrap, Frame, M3, V3};
use crate::model::*;
use crate::path;
use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Residual tolerance (mm or rad) below which a mate counts as satisfied.
pub const SATISFIED_TOL: f64 = 1e-6;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SolveOptions {
    #[serde(default)]
    pub max_iterations: usize,
    #[serde(default)]
    pub tolerance: f64,
    /// Compute DOF and redundancy (slower; skip while dragging).
    #[serde(default = "yes")]
    pub analyse: bool,
}

fn yes() -> bool {
    true
}

impl Default for SolveOptions {
    fn default() -> Self {
        SolveOptions {
            max_iterations: 100,
            tolerance: 1e-10,
            analyse: true,
        }
    }
}

impl SolveOptions {
    fn max_it(&self) -> usize {
        if self.max_iterations == 0 {
            100
        } else {
            self.max_iterations
        }
    }
    fn tol(&self) -> f64 {
        if self.tolerance <= 0.0 {
            1e-10
        } else {
            self.tolerance
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// All mates satisfied, some freedom left.
    UnderConstrained,
    /// All mates satisfied, no freedom left.
    FullyConstrained,
    /// All mates satisfied but some are redundant.
    OverConstrained,
    /// Some mates or relations could not be satisfied.
    Conflicting,
    /// All mates satisfied; DOF were not analysed (`analyse: false`).
    Solved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MateStatus {
    Satisfied,
    Unsatisfied,
    /// Satisfied, but (partly) implied by earlier mates.
    Redundant,
    Suppressed,
    /// Bad references (unknown connector, wrong DOF type, …); see `message`.
    Invalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DofValue {
    pub dof: Dof,
    /// mm or degrees.
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MateResult {
    pub id: String,
    pub status: MateStatus,
    /// Largest absolute residual (mm / rad).
    pub residual: f64,
    /// Current values of the mate's measurable DOF.
    pub values: Vec<DofValue>,
    /// DOF currently held at a limit.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub at_limit: Vec<Dof>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelationResult {
    pub id: String,
    pub status: MateStatus,
    pub residual: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// What a rotational coupling does as a mechanism (gears, belts,
    /// planetary and cycloidal stages), for the gear-train readouts; `None`
    /// for slides and screws.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mechanism: Option<MechanismReport>,
}

/// A rotational relation read as one stage of a gear train. Members are
/// named by role ("sun", "carrier", "ring", "input", "output", "a", "b").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MechanismReport {
    /// The relation's kind: "gear", "belt", "planetary" or "cycloidal".
    pub kind: String,
    /// The member held to the frame (a planetary stage's empty mate).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed: Option<String>,
    /// Driving member and its mate id ("" when the member is held).
    pub input: (String, String),
    pub output: (String, String),
    /// Signed speed reduction i = ω_in / ω_out; `None` when the stage has
    /// two inputs (a planetary differential with nothing held).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ratio: Option<f64>,
    /// Facts about the stage that are not errors: a ring whose teeth do not
    /// fit the sun and planets, two held members locking it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

/// One node of a path drive as solved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathNodeResult {
    pub id: String,
    /// Effective radius (mm): the pitch radius, or the rim plus half the belt.
    pub radius: f64,
    /// Degrees the path wraps round it.
    pub wrap: f64,
    /// Its joint's turn per turn of the driving joint (signed), when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ratio: Option<f64>,
}

/// A path drive as solved: its route, length and how far the belt moved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathDriveResult {
    pub id: String,
    pub status: MateStatus,
    pub residual: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Belt or chain length (mm): the route with the tensioner moved.
    pub length: f64,
    /// The route as the nodes are placed (mm).
    pub path_length: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<u32>,
    /// Chain length minus the route as placed (mm).
    pub slack: f64,
    pub tensioner_travel: f64,
    /// How far the belt moved from the input pose (mm).
    pub travel: f64,
    /// Where the belt's pattern is (mm): `phase` plus the driving joint's turn times its radius.
    pub phase: f64,
    /// Belt travel per radian of the driving joint (mm, signed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub travel_per_rad: Option<f64>,
    pub nodes: Vec<PathNodeResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SolveResult {
    pub status: Status,
    /// Remaining DOF of the whole assembly (0 when not analysed).
    pub dof: usize,
    /// Solved transform of every instance (row-major 4×4).
    pub transforms: BTreeMap<String, Transform>,
    /// Remaining DOF per active instance through the whole mate chain
    /// (empty when not analysed): a jaw at the end of a 6-joint arm has 6.
    pub instance_dof: BTreeMap<String, usize>,
    /// DOF each active instance has on its own, with every other body held
    /// still (empty when not analysed): a link on one revolute has 1.
    #[serde(default)]
    pub instance_local_dof: BTreeMap<String, usize>,
    pub mates: Vec<MateResult>,
    pub relations: Vec<RelationResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub path_drives: Vec<PathDriveResult>,
    pub max_residual: f64,
    pub iterations: usize,
    pub warnings: Vec<String>,
}

impl SolveResult {
    pub fn transform(&self, id: &str) -> Option<&Transform> {
        self.transforms.get(id)
    }
    pub fn mate(&self, id: &str) -> Option<&MateResult> {
        self.mates.iter().find(|m| m.id == id)
    }
}

/// Write solved transforms back into a copy of the assembly.
pub fn apply_result(asm: &Assembly, r: &SolveResult) -> Assembly {
    let mut out = asm.clone();
    for i in &mut out.instances {
        if let Some(t) = r.transforms.get(&i.id) {
            i.transform = *t;
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum AssemblyError {
    #[error("unknown instance `{0}`")]
    UnknownInstance(String),
    #[error("instance `{0}` is suppressed")]
    SuppressedInstance(String),
    #[error("unknown mate `{0}`")]
    UnknownMate(String),
    #[error("mate `{0}` is suppressed or invalid")]
    InactiveMate(String),
    #[error("mate `{0}` has no measurable DOF `{1:?}`")]
    NoSuchDof(String, Option<Dof>),
}

/// Where a dragged instance should go.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DragTarget {
    /// Desired instance transform.
    Transform { transform: Transform },
    /// Pull the instance-local point `grab` toward the assembly point `target`.
    Point { grab: [f64; 3], target: [f64; 3] },
}

// ---------------------------------------------------------------- compiled system

#[derive(Debug, Clone, Copy)]
struct ConnRef {
    body: usize,
    /// Frame in body coordinates.
    local: Frame,
}

#[derive(Debug, Clone)]
enum EqKind {
    Mate {
        kind: MateKind,
        /// A' (offset/flip applied) in body coordinates.
        a: ConnRef,
        b: ConnRef,
        c: Option<ConnRef>,
        /// Target angle (rad) for `Angle`.
        angle: f64,
    },
    /// wrap(measure(dof) − q) = 0.
    Measure {
        dof: Dof,
        a: ConnRef,
        b: ConnRef,
        q: usize,
    },
    /// Σ c·(q − q_ref) = 0 over the first `n` terms (q, c): a pairwise
    /// coupling has two terms, Willis' equation three.
    Relation { terms: [(usize, f64); 3], n: usize },
    /// The tip (`body` coordinates) lies on cam profile `c` (its frame on `cam`).
    Cam {
        cam: ConnRef,
        body: usize,
        tip: V3,
        c: usize,
    },
    /// q_b − F(q_a) = 0 along motion record `t`.
    Link {
        qa: usize,
        qb: usize,
        t: usize,
        wrap_b: bool,
    },
    /// External Geneva drive: q_b − G(q_a) = 0 (mod 2π).
    Geneva { qa: usize, qb: usize, g: usize },
    DragPoint {
        body: usize,
        local: V3,
        target: V3,
        w: f64,
    },
    DragPose {
        body: usize,
        target: Frame,
        w: f64,
        lever: f64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Owner {
    Mate(usize),
    Relation(usize),
    Path(usize),
    Drag,
}

/// (driving mate, its dof, node mate, its dof, k): θ_node changes k times θ_driver.
type PathCoupling = (usize, Dof, usize, Dof, f64);

/// A path drive as compiled: the route at the input pose and its couplings.
struct PathCompiled {
    resolved: path::Resolved,
    /// Driving joint: (mate, dof, joint rad per mm of travel).
    driver: Option<(usize, Dof, f64)>,
    couplings: Vec<PathCoupling>,
    /// Joint ratio per node.
    ratios: Vec<Option<f64>>,
}

#[derive(Debug, Clone)]
struct Eqn {
    kind: EqKind,
    owner: Owner,
    rows: usize,
    /// Every parameter the equation can depend on (free or not).
    params: Vec<usize>,
}

#[derive(Debug, Clone)]
struct Body {
    /// First of six parameter indices (rotation vector, translation); `None` if fixed.
    param: Option<usize>,
    members: Vec<usize>,
    /// Typical connector distance from the body origin (weights rotation in pose drags).
    lever: f64,
}

#[derive(Debug, Clone)]
struct LimitSlot {
    mate: usize,
    dof: Dof,
    q: usize,
    min: f64,
    max: f64,
    /// True if `q` participates in a relation, link, Geneva, or path coupling
    /// (where multi-turn winding must be preserved rather than wrapped mod 2π).
    coupled: bool,
}

#[derive(Debug, Clone)]
enum Activity {
    Active,
    Suppressed(String),
    Invalid(String),
}

struct System {
    bodies: Vec<Body>,
    /// Per assembly instance: (body, instance pose in body coordinates).
    inst_body: Vec<Option<(usize, Frame)>>,
    eqns: Vec<Eqn>,
    n: usize,
    q_index: HashMap<(usize, Dof), usize>,
    /// Reference values for relations (input pose).
    q_ref: Vec<f64>,
    mate_state: Vec<Activity>,
    rel_state: Vec<Activity>,
    path_state: Vec<Activity>,
    paths: Vec<Option<PathCompiled>>,
    /// Per relation: its mechanism readout, when it is a rotational stage.
    rel_mech: Vec<Option<MechanismReport>>,
    limits: Vec<LimitSlot>,
    /// Cam profiles, motion records, and Geneva drives the `Cam` / `Link` / `Geneva` equations read.
    cams: Vec<crate::cam::CamProfile>,
    links: Vec<LinkSpec>,
    genevas: Vec<(u32, f64, f64, f64, f64)>,
    warnings: Vec<String>,
}

type LinkSpec = (Vec<f64>, Vec<f64>, Option<f64>, Option<f64>);

#[derive(Clone)]
struct State {
    /// Base orientation per body (movable bodies add exp(δθ) on the left).
    base: Vec<M3>,
    /// Pose of fixed bodies.
    fixed: Vec<Frame>,
    x: Vec<f64>,
    free: Vec<bool>,
}

/// Fixed-capacity residual vector (no allocation in the inner loop).
#[derive(Clone, Copy, Default)]
struct Res {
    v: [f64; 6],
    n: usize,
}

impl Res {
    fn of(vals: &[f64]) -> Res {
        let mut r = Res::default();
        r.v[..vals.len()].copy_from_slice(vals);
        r.n = vals.len();
        r
    }
    fn s(&self) -> &[f64] {
        &self.v[..self.n]
    }
}

/// Rotation residual aligning `R`'s z column with e_z (2 rows). It is the
/// rotation vector of the shortest rotation e_z → z_b, so it vanishes only
/// when the axes point the same way (antiparallel is a maximum, not a root).
fn z_align(r: &M3) -> [f64; 2] {
    let z = r.column(2);
    let s = z.x.hypot(z.y);
    if s < 1e-15 {
        return if z.z > 0.0 {
            [0.0, 0.0]
        } else {
            [std::f64::consts::PI, 0.0]
        };
    }
    let k = s.atan2(z.z) / s;
    [-z.y * k, z.x * k]
}

fn measure(dof: Dof, r: &M3, p: &V3) -> f64 {
    match dof {
        Dof::Tx => p.x,
        Dof::Ty => p.y,
        Dof::Tz => p.z,
        // Swing-twist Z angle: R = R_swing * R_z(theta) satisfies
        // (r[1,0] - r[0,1], r[0,0] + r[1,1]) = (1 + r[2,2]) * (sin theta, cos theta).
        // Invariant to tilting z_b off z_a, avoiding the 90° gimbal-lock singularity
        // of atan2(r[1,0], r[0,0]) where LM can satisfy Measure by tipping the hinge.
        Dof::Rz => {
            let s = r[(1, 0)] - r[(0, 1)];
            let c = r[(0, 0)] + r[(1, 1)];
            if s.hypot(c) > 1e-12 {
                s.atan2(c)
            } else {
                r[(1, 0)].atan2(r[(0, 0)])
            }
        }
        // Not measurable (no mate exposes them); kept total for robustness.
        Dof::Rx => r[(2, 1)].atan2(r[(1, 1)]),
        Dof::Ry => r[(0, 2)].atan2(r[(2, 2)]),
    }
}

/// Map a raw angle `v` onto an equivalent angle `v + 2πk` inside `[min, max]`
/// if one exists (so limits crossing ±180°, like [0°, 190°], do not misclassify
/// valid poses as out of bounds); otherwise return `v` unchanged.
fn unwrap_into_limit(v: f64, min: f64, max: f64) -> f64 {
    if v >= min - 1e-9 && v <= max + 1e-9 {
        return v;
    }
    let tau = std::f64::consts::TAU;
    let anchor = if min.is_finite() && max.is_finite() {
        0.5 * (min + max)
    } else if min.is_finite() {
        min + std::f64::consts::PI
    } else if max.is_finite() {
        max - std::f64::consts::PI
    } else {
        return v;
    };
    let k = ((anchor - v) / tau).round();
    let cand = v + k * tau;
    if cand >= min - 1e-9 && cand <= max + 1e-9 {
        cand
    } else {
        v
    }
}

/// Relative pose of B in A': (rotation, position).
fn relative(a: &Frame, b: &Frame) -> (M3, V3) {
    let rt = a.r.transpose();
    (rt * b.r, rt * (b.o - a.o))
}

fn mate_residual(kind: MateKind, a: &Frame, b: &Frame, c: Option<&Frame>, angle: f64) -> Res {
    use MateKind::*;
    if kind == Width {
        // `a` here is the raw connector a; width direction is b's z.
        let n = b.r.column(2).into_owned();
        let mid = match c {
            Some(c) => (b.o + c.o) * 0.5,
            None => b.o,
        };
        return Res::of(&[(a.o - mid).dot(&n)]);
    }
    let (r, p) = relative(a, b);
    match kind {
        Fastened | Lock => {
            let w = log_so3(&r);
            Res::of(&[p.x, p.y, p.z, w.x, w.y, w.z])
        }
        Revolute => {
            let z = z_align(&r);
            Res::of(&[p.x, p.y, p.z, z[0], z[1]])
        }
        Slider => {
            let w = log_so3(&r);
            Res::of(&[p.x, p.y, w.x, w.y, w.z])
        }
        Cylindrical | Concentric => {
            let z = z_align(&r);
            Res::of(&[p.x, p.y, z[0], z[1]])
        }
        PinSlot => {
            let z = z_align(&r);
            Res::of(&[p.y, p.z, z[0], z[1]])
        }
        Planar => {
            let z = z_align(&r);
            Res::of(&[p.z, z[0], z[1]])
        }
        Ball | Coincident => Res::of(&[p.x, p.y, p.z]),
        Parallel => Res::of(&z_align(&r)),
        // Hooke joint: cross arms along a.x and b.y stay perpendicular (no twist).
        Universal => Res::of(&[p.x, p.y, p.z, r[(0, 1)]]),
        Tangent | Distance => Res::of(&[p.z]),
        Angle => {
            let z = r.column(2);
            Res::of(&[z.x.hypot(z.y).atan2(z.z) - angle])
        }
        Perpendicular => Res::of(&[r[(2, 2)]]),
        Width => unreachable!(),
    }
}

impl System {
    fn body_frame(&self, st: &State, x: &[f64], b: usize) -> Frame {
        match self.bodies[b].param {
            Some(p) => Frame {
                r: exp_so3(V3::new(x[p], x[p + 1], x[p + 2])) * st.base[b],
                o: V3::new(x[p + 3], x[p + 4], x[p + 5]),
            },
            None => st.fixed[b],
        }
    }

    fn world(&self, st: &State, x: &[f64], c: &ConnRef) -> Frame {
        self.body_frame(st, x, c.body).mul(&c.local)
    }

    fn eval(&self, e: &Eqn, st: &State, x: &[f64]) -> Res {
        match &e.kind {
            EqKind::Mate {
                kind,
                a,
                b,
                c,
                angle,
            } => {
                let fa = self.world(st, x, a);
                let fb = self.world(st, x, b);
                let fc = c.as_ref().map(|c| self.world(st, x, c));
                mate_residual(*kind, &fa, &fb, fc.as_ref(), *angle)
            }
            EqKind::Measure { dof, a, b, q } => {
                let (r, p) = relative(&self.world(st, x, a), &self.world(st, x, b));
                let d = measure(*dof, &r, &p) - x[*q];
                Res::of(&[if dof.is_rotation() { wrap(d) } else { d }])
            }
            EqKind::Relation { terms, n } => Res::of(&[terms[..*n]
                .iter()
                .map(|&(q, c)| c * (x[q] - self.q_ref[q]))
                .sum()]),
            EqKind::Cam { cam, body, tip, c } => {
                let f = self.world(st, x, cam);
                let p = f.r.transpose() * (self.body_frame(st, x, *body).point(*tip) - f.o);
                Res::of(&[p.x.hypot(p.y) - self.cams[*c].radius(p.y.atan2(p.x))])
            }
            EqKind::Link { qa, qb, t, wrap_b } => {
                let (xs, ys, period, cycle_step) = &self.links[*t];
                let d = x[*qb] - crate::cam::link_value(xs, ys, *period, *cycle_step, x[*qa]);
                Res::of(&[if *wrap_b { wrap(d) } else { d }])
            }
            EqKind::Geneva { qa, qb, g } => {
                let (slots, crank_ratio, phase, offset, sign) = self.genevas[*g];
                let target =
                    offset + sign * crate::cam::geneva_value(slots, crank_ratio, phase, x[*qa]);
                Res::of(&[wrap(x[*qb] - target)])
            }
            EqKind::DragPoint {
                body,
                local,
                target,
                w,
            } => {
                let d = (self.body_frame(st, x, *body).point(*local) - target) * *w;
                Res::of(&[d.x, d.y, d.z])
            }
            EqKind::DragPose {
                body,
                target,
                w,
                lever,
            } => {
                let f = self.body_frame(st, x, *body);
                let d = (f.o - target.o) * *w;
                let rot = log_so3(&(target.r.transpose() * f.r)) * (*w * *lever);
                Res::of(&[d.x, d.y, d.z, rot.x, rot.y, rot.z])
            }
        }
    }

    fn free_params(&self, e: &Eqn, st: &State) -> Vec<usize> {
        e.params.iter().copied().filter(|&p| st.free[p]).collect()
    }

    /// Fold rotation increments into the base orientations.
    fn rebase(&self, st: &mut State, bodies: &[usize]) {
        for &b in bodies {
            if let Some(p) = self.bodies[b].param {
                let w = V3::new(st.x[p], st.x[p + 1], st.x[p + 2]);
                if w != V3::zeros() {
                    st.base[b] = exp_so3(w) * st.base[b];
                    st.x[p] = 0.0;
                    st.x[p + 1] = 0.0;
                    st.x[p + 2] = 0.0;
                }
            }
        }
    }

    fn param_body(&self, p: usize) -> Option<usize> {
        let b = p / 6;
        (b < self.bodies.len() && self.bodies[b].param == Some(b * 6)).then_some(b)
    }

    /// If a mate sits on the 180° singularity of its rotation residual
    /// (axes exactly flipped), the body to rotate and a world axis that
    /// moves it off. Any rotation residual with a single root must have such
    /// a point, and finite differences are meaningless there.
    fn flip_escape(&self, e: &Eqn, st: &State) -> Option<(usize, V3)> {
        use MateKind::*;
        let EqKind::Mate { kind, a, b, .. } = &e.kind else {
            return None;
        };
        let fa = self.world(st, &st.x, a);
        let (r, _) = relative(&fa, &self.world(st, &st.x, b));
        let local = match kind {
            Fastened | Lock | Slider => {
                let w = log_so3(&r);
                (w.norm() > std::f64::consts::PI - 1e-3).then(|| w.normalize())?
            }
            Revolute | Cylindrical | Concentric | PinSlot | Planar | Parallel => {
                (r[(2, 2)] < -1.0 + 1e-6).then(V3::x)?
            }
            _ => return None,
        };
        let body = [b.body, a.body]
            .into_iter()
            .find(|&bd| self.bodies[bd].param.is_some())?;
        Some((body, fa.r * local))
    }

    /// Nudge bodies off flip singularities; true if anything moved.
    fn escape_flips(&self, comp: &Component, st: &mut State) -> bool {
        let mut moved = false;
        for &ei in &comp.eqns {
            if let Some((body, axis)) = self.flip_escape(&self.eqns[ei], st) {
                st.base[body] = crate::math::rot_axis(axis, 0.05) * st.base[body];
                moved = true;
            }
        }
        moved
    }
}

// ---------------------------------------------------------------- compile

fn conn_ref(
    asm: &Assembly,
    conns: &HashMap<&str, usize>,
    inst_ix: &HashMap<&str, usize>,
    inst_body: &[Option<(usize, Frame)>],
    id: &str,
) -> Result<ConnRef, Activity> {
    let c = conns
        .get(id)
        .map(|&i| &asm.connectors[i])
        .ok_or_else(|| Activity::Invalid(format!("unknown connector `{id}`")))?;
    let &ii = inst_ix.get(c.instance.as_str()).ok_or_else(|| {
        Activity::Invalid(format!(
            "connector `{id}` refers to unknown instance `{}`",
            c.instance
        ))
    })?;
    let (body, in_body) = inst_body[ii]
        .ok_or_else(|| Activity::Suppressed(format!("instance `{}` is suppressed", c.instance)))?;
    Ok(ConnRef {
        body,
        local: in_body.mul(&Frame::from_axes(c.origin, c.x_axis, c.z_axis)),
    })
}

/// Measurable DOF of a mate used by a relation: rotational or translational.
fn pick_dof(kind: MateKind, rotational: bool) -> Option<Dof> {
    kind.measurable_dofs()
        .iter()
        .copied()
        .find(|d| d.is_rotation() == rotational)
}

/// One term of a resolved relation equation: (mate, its DOF, coefficient).
type RelTerm = (usize, Dof, f64);
/// A resolved relation: its linear equations (each Σ c·Δq = 0, at most three
/// terms) and its mechanism readout.
struct RelSpec {
    eqs: Vec<Vec<RelTerm>>,
    mechanism: Option<MechanismReport>,
    special: Option<Special>,
}

/// A relation that is not linear in the joint values.
enum Special {
    Cam {
        cam: ConnRef,
        body: usize,
        tip: V3,
        profile: crate::cam::CamProfile,
    },
    /// (mate, dof) of each side, the record in radians or mm, its period and optional cycle step.
    Link {
        a: (usize, Dof),
        b: (usize, Dof),
        xs: Vec<f64>,
        ys: Vec<f64>,
        period: Option<f64>,
        cycle_step: Option<f64>,
        wrap_b: bool,
    },
    Geneva {
        a: (usize, Dof),
        b: (usize, Dof),
        slots: u32,
        crank_ratio: f64,
        phase: f64,
        offset: f64,
        sign: f64,
    },
}

/// Pairwise coupling q_b = k·q_a as an equation.
fn pair(ma: usize, da: Dof, mb: usize, db: Dof, k: f64) -> RelSpec {
    RelSpec {
        eqs: vec![vec![(mb, db, 1.0), (ma, da, -k)]],
        mechanism: None,
        special: None,
    }
}

/// The member (by role) a planetary stage reads through `ids` = [sun, carrier, ring].
fn planetary_roles(ids: [&str; 3], k: f64) -> MechanismReport {
    let role = ["sun", "carrier", "ring"];
    let held: Vec<usize> = (0..3).filter(|&i| ids[i].is_empty()).collect();
    let member = |i: usize| (role[i].to_string(), ids[i].to_string());
    let mut notes = Vec::new();
    // ω_s + k·ω_r − (1 + k)·ω_c = 0 with one member held: the usual
    // driver and driven, and i = ω_in / ω_out.
    let (input, output, ratio) = match held.as_slice() {
        [2] => (0, 1, Some(1.0 + k)),
        [1] => (0, 2, Some(-k)),
        [0] => (1, 2, Some(k / (1.0 + k))),
        [] => (0, 1, None),
        _ => {
            notes.push(format!(
                "{} are held: the stage is locked",
                held.iter()
                    .map(|&i| role[i])
                    .collect::<Vec<_>>()
                    .join(" and ")
            ));
            (0, 1, None)
        }
    };
    MechanismReport {
        kind: "planetary".into(),
        fixed: (held.len() == 1).then(|| role[held[0]].to_string()),
        input: member(input),
        output: member(output),
        ratio,
        notes,
    }
}

fn compile(asm: &Assembly, driven: &[usize], collapse_fastened: bool) -> (System, State) {
    let mut warnings = Vec::new();
    let ni = asm.instances.len();
    let inst_ix: HashMap<&str, usize> = asm
        .instances
        .iter()
        .enumerate()
        .map(|(i, x)| (x.id.as_str(), i))
        .collect();

    // Rigid groups → union-find over active instances.
    let mut parent: Vec<usize> = (0..ni).collect();
    fn find(p: &mut [usize], mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i];
        }
        i
    }
    for g in asm.groups.iter().filter(|g| !g.suppressed) {
        let mut first: Option<usize> = None;
        for m in &g.instances {
            match inst_ix.get(m.as_str()) {
                Some(&i) if !asm.instances[i].suppressed => {
                    if let Some(f) = first {
                        let (a, b) = (find(&mut parent, f), find(&mut parent, i));
                        if a != b {
                            parent[a] = b;
                        }
                    } else {
                        first = Some(i);
                    }
                }
                Some(_) => {}
                None => warnings.push(format!("group `{}`: unknown instance `{m}`", g.id)),
            }
        }
    }

    let mut conns: HashMap<&str, usize> = HashMap::new();
    for (i, c) in asm.connectors.iter().enumerate() {
        conns.entry(c.id.as_str()).or_insert(i);
    }

    let frames: Vec<Frame> = asm
        .instances
        .iter()
        .map(|i| Frame::from_transform(&i.transform))
        .collect();
    // When DOF redundancy analysis is skipped (!analyse, e.g. during drag/animate),
    // weld already-satisfied Fastened mates (residual <= SATISFIED_TOL) into rigid
    // clusters just like explicit groups so locked subassemblies solve as one rigid body.
    if collapse_fastened {
        for m in &asm.mates {
            if m.suppressed || !matches!(m.kind, MateKind::Fastened) || !m.limits.is_empty() {
                continue;
            }
            let (Some(&cia), Some(&cib)) = (conns.get(m.a.as_str()), conns.get(m.b.as_str()))
            else {
                continue;
            };
            let (ca, cb) = (&asm.connectors[cia], &asm.connectors[cib]);
            let (Some(&ia), Some(&ib)) = (
                inst_ix.get(ca.instance.as_str()),
                inst_ix.get(cb.instance.as_str()),
            ) else {
                continue;
            };
            if asm.instances[ia].suppressed || asm.instances[ib].suppressed {
                continue;
            }
            let (ra, rb) = (find(&mut parent, ia), find(&mut parent, ib));
            if ra == rb {
                continue;
            }
            let off = m.offset_frame();
            let fa = frames[ia]
                .mul(&Frame::from_axes(ca.origin, ca.x_axis, ca.z_axis))
                .mul(&off);
            let fb = frames[ib].mul(&Frame::from_axes(cb.origin, cb.x_axis, cb.z_axis));
            let err = mate_residual(MateKind::Fastened, &fa, &fb, None, 0.0)
                .s()
                .iter()
                .fold(0.0f64, |acc, v| acc.max(v.abs()));
            if err <= SATISFIED_TOL {
                parent[ra] = rb;
            }
        }
    }
    let mut root_body: HashMap<usize, usize> = HashMap::new();
    let mut bodies: Vec<Body> = Vec::new();
    for (i, inst) in asm.instances.iter().enumerate().take(ni) {
        if inst.suppressed {
            continue;
        }
        let r = find(&mut parent, i);
        let b = *root_body.entry(r).or_insert_with(|| {
            bodies.push(Body {
                param: None,
                members: vec![],
                lever: 1.0,
            });
            bodies.len() - 1
        });
        bodies[b].members.push(i);
    }
    let mut n = 0;
    let mut base = Vec::new();
    let mut fixed = Vec::new();
    let mut x0 = Vec::new();
    let mut inst_body: Vec<Option<(usize, Frame)>> = vec![None; ni];
    // Movable bodies take parameter slots 6·b … so `param_body` can invert it;
    // fixed bodies come after all movable ones in that index space.
    bodies.sort_by_key(|b| b.members.iter().any(|&m| asm.instances[m].fixed));
    for (bi, b) in bodies.iter_mut().enumerate() {
        let is_fixed = b.members.iter().any(|&m| asm.instances[m].fixed);
        let anchor = *b
            .members
            .iter()
            .find(|&&m| asm.instances[m].fixed)
            .unwrap_or(&b.members[0]);
        let f = frames[anchor];
        for &m in &b.members {
            inst_body[m] = Some((bi, f.inverse().mul(&frames[m])));
        }
        if !is_fixed {
            b.param = Some(n);
            n += 6;
            x0.extend_from_slice(&[0.0, 0.0, 0.0, f.o.x, f.o.y, f.o.z]);
        }
        base.push(f.r);
        fixed.push(f);
    }

    // Connector levers (for pose-drag weighting).
    let mut lever_sum = vec![(0.0, 0usize); bodies.len()];
    for c in &asm.connectors {
        if let Some(&ii) = inst_ix.get(c.instance.as_str()) {
            if let Some((b, f)) = inst_body[ii] {
                lever_sum[b].0 += f.point(V3::from(c.origin)).norm();
                lever_sum[b].1 += 1;
            }
        }
    }
    for (b, (s, k)) in bodies.iter_mut().zip(lever_sum) {
        if k > 0 {
            b.lever = (s / k as f64).max(1.0);
        }
    }

    let mut sys = System {
        bodies,
        inst_body,
        eqns: Vec::new(),
        n,
        q_index: HashMap::new(),
        q_ref: Vec::new(),
        mate_state: Vec::new(),
        rel_state: Vec::new(),
        path_state: Vec::new(),
        paths: Vec::new(),
        rel_mech: Vec::new(),
        limits: Vec::new(),
        cams: Vec::new(),
        links: Vec::new(),
        genevas: Vec::new(),
        warnings,
    };
    let st0 = State {
        base,
        fixed,
        x: x0,
        free: vec![true; n],
    };

    // Mates.
    struct MateEq {
        kind: MateKind,
        a: ConnRef,
        b: ConnRef,
        c: Option<ConnRef>,
        araw: ConnRef,
        angle: f64,
    }
    let mut mate_eqs: Vec<Option<MateEq>> = Vec::new();
    for m in &asm.mates {
        if m.suppressed {
            sys.mate_state
                .push(Activity::Suppressed("suppressed".into()));
            mate_eqs.push(None);
            continue;
        }
        let refs = (|| {
            let a = conn_ref(asm, &conns, &inst_ix, &sys.inst_body, &m.a)?;
            let b = conn_ref(asm, &conns, &inst_ix, &sys.inst_body, &m.b)?;
            let c = match (&m.c, m.kind) {
                (Some(c), MateKind::Width) => {
                    Some(conn_ref(asm, &conns, &inst_ix, &sys.inst_body, c)?)
                }
                _ => None,
            };
            Ok((a, b, c))
        })();
        match refs {
            Ok((a, b, c)) => {
                let off = m.offset_frame();
                let aprime = ConnRef {
                    body: a.body,
                    local: a.local.mul(&off),
                };
                sys.mate_state.push(Activity::Active);
                mate_eqs.push(Some(MateEq {
                    kind: m.kind,
                    a: if m.kind == MateKind::Width { a } else { aprime },
                    araw: aprime,
                    b,
                    c,
                    angle: m.angle_offset.to_radians(),
                }));
            }
            Err(act) => {
                if let Activity::Invalid(msg) = &act {
                    sys.warnings.push(format!("mate `{}`: {msg}", m.id));
                }
                sys.mate_state.push(act);
                mate_eqs.push(None);
            }
        }
    }

    // Which mates get DOF variables: limits, relations, drives.
    let mut involved = vec![false; asm.mates.len()];
    for (mi, m) in asm.mates.iter().enumerate() {
        involved[mi] = !m.limits.is_empty() && mate_eqs[mi].is_some();
    }
    for &d in driven {
        involved[d] = mate_eqs[d].is_some();
    }
    let mate_ix: HashMap<&str, usize> = asm
        .mates
        .iter()
        .enumerate()
        .map(|(i, m)| (m.id.as_str(), i))
        .collect();
    // Resolve relation endpoints first: (q mate a, dof a, q mate b, dof b, k).
    let mut rel_specs: Vec<Option<RelSpec>> = Vec::new();
    for r in &asm.relations {
        let spec = (|| -> Result<RelSpec, Activity> {
            if r.suppressed {
                return Err(Activity::Suppressed("suppressed".into()));
            }
            let get = |id: &str| -> Result<usize, Activity> {
                let &mi = mate_ix
                    .get(id)
                    .ok_or_else(|| Activity::Invalid(format!("unknown mate `{id}`")))?;
                match &sys.mate_state[mi] {
                    Activity::Active => Ok(mi),
                    _ => Err(Activity::Suppressed(format!("mate `{id}` is inactive"))),
                }
            };
            let s = if r.reverse { -1.0 } else { 1.0 };
            let need = |mi: usize, rot: bool| {
                pick_dof(asm.mates[mi].kind, rot).ok_or_else(|| {
                    Activity::Invalid(format!(
                        "mate `{}` has no {} DOF",
                        asm.mates[mi].id,
                        if rot { "rotational" } else { "translational" }
                    ))
                })
            };
            // A rotating member: its mate and DOF, or None when it is held (empty id).
            let member = |id: &str| -> Result<Option<(usize, Dof)>, Activity> {
                if id.is_empty() {
                    return Ok(None);
                }
                let mi = get(id)?;
                Ok(Some((mi, need(mi, true)?)))
            };
            if let RelationKind::Planetary {
                sun_teeth,
                ring_teeth,
                ring,
                planet_teeth,
                planets,
            } = &r.kind
            {
                let (zs, zr) = (*sun_teeth as f64, *ring_teeth as f64);
                if *sun_teeth == 0 || ring_teeth <= sun_teeth {
                    return Err(Activity::Invalid(format!(
                        "a planetary stage needs more ring teeth than sun teeth (sun {sun_teeth}, ring {ring_teeth})"
                    )));
                }
                let k = zr / zs;
                let (sun, carrier, ring_m) =
                    (member(&r.mate_a)?, member(&r.mate_b)?, member(ring)?);
                let mut mech = planetary_roles([&r.mate_a, &r.mate_b, ring], k);
                let mut eqs = Vec::new();
                let willis: Vec<RelTerm> = [(sun, 1.0), (ring_m, k), (carrier, -(1.0 + k))]
                    .into_iter()
                    .filter_map(|(m, c)| m.map(|(mi, d)| (mi, d, c)))
                    .collect();
                if !willis.is_empty() {
                    eqs.push(willis);
                }
                if !planets.is_empty() {
                    let Some(zp) = planet_teeth.filter(|&z| z > 0) else {
                        return Err(Activity::Invalid("planet mates need `planet_teeth`".into()));
                    };
                    let q = zs / zp as f64;
                    for p in planets {
                        let (pm, pd) = member(p)?
                            .ok_or_else(|| Activity::Invalid("empty planet mate".into()))?;
                        let mut e = vec![(pm, pd, 1.0)];
                        e.extend(sun.map(|(mi, d)| (mi, d, q)));
                        e.extend(carrier.map(|(mi, d)| (mi, d, -q)));
                        eqs.push(e);
                    }
                }
                if let Some(zp) = planet_teeth {
                    if sun_teeth + 2 * zp != *ring_teeth {
                        mech.notes.push(format!(
                            "ring {ring_teeth}T ≠ sun {sun_teeth}T + 2 × planet {zp}T: the planets mesh both only with profile shift or a non-standard centre distance"
                        ));
                    }
                }
                return Ok(RelSpec {
                    eqs,
                    mechanism: Some(mech),
                    special: None,
                });
            }
            let ma = get(&r.mate_a)?;
            let ka = asm.mates[ma].kind;
            let rotary = |kind: &str, k: f64, roles: [&str; 2]| MechanismReport {
                kind: kind.into(),
                fixed: None,
                input: (roles[0].into(), r.mate_a.clone()),
                output: (roles[1].into(), r.mate_b.clone()),
                ratio: (k != 0.0).then(|| 1.0 / k),
                notes: Vec::new(),
            };
            match &r.kind {
                RelationKind::Gear { ratio } | RelationKind::Belt { ratio, .. } => {
                    let mb = get(&r.mate_b)?;
                    let mut sp = pair(ma, need(ma, true)?, mb, need(mb, true)?, s * ratio);
                    let kind = if matches!(r.kind, RelationKind::Gear { .. }) {
                        "gear"
                    } else {
                        "belt"
                    };
                    sp.mechanism = Some(rotary(kind, s * ratio, ["a", "b"]));
                    Ok(sp)
                }
                RelationKind::Cycloidal { pins, lobes, disc } => {
                    if *lobes == 0 || pins <= lobes {
                        return Err(Activity::Invalid(format!(
                            "a cycloidal stage needs more ring pins than lobes (pins {pins}, lobes {lobes})"
                        )));
                    }
                    let mb = get(&r.mate_b)?;
                    let (da, db) = (need(ma, true)?, need(mb, true)?);
                    let k = -s * (pins - lobes) as f64 / *lobes as f64;
                    let mut sp = pair(ma, da, mb, db, k);
                    if let Some((dm, dd)) = member(disc)? {
                        // θ_disc = θ_in + θ_disc/eccentric = θ_out.
                        sp.eqs
                            .push(vec![(dm, dd, 1.0), (mb, db, -1.0), (ma, da, 1.0)]);
                    }
                    let mut mech = rotary("cycloidal", k, ["input", "output"]);
                    if pins - lobes != 1 {
                        mech.notes.push(format!(
                            "{pins} pins and {lobes} lobes: a cycloidal disc usually has one lobe fewer than the pins"
                        ));
                    }
                    sp.mechanism = Some(mech);
                    Ok(sp)
                }
                RelationKind::Linear { ratio } => {
                    let mb = get(&r.mate_b)?;
                    Ok(pair(ma, need(ma, false)?, mb, need(mb, false)?, s * ratio))
                }
                RelationKind::RackPinion { distance_per_rev } => {
                    let mb = get(&r.mate_b)?;
                    let k = s * distance_per_rev / std::f64::consts::TAU;
                    // The pinion is whichever mate rotates.
                    if pick_dof(ka, true).is_some() {
                        Ok(pair(ma, need(ma, true)?, mb, need(mb, false)?, k))
                    } else {
                        Ok(pair(mb, need(mb, true)?, ma, need(ma, false)?, k))
                    }
                }
                RelationKind::Screw { pitch } => {
                    let k = s * pitch / std::f64::consts::TAU;
                    Ok(pair(ma, need(ma, true)?, ma, need(ma, false)?, k))
                }
                RelationKind::Cam { .. } => {
                    let (cam, profile, follower) =
                        crate::cam::cam_of(&r.kind).expect("a cam relation");
                    let mb = get(&r.mate_b)?;
                    need(ma, true)?;
                    need(mb, follower.kind == crate::cam::CamFollowerKind::Rotating)?;
                    let body_of = |id: &str| -> Result<(usize, Frame), Activity> {
                        let &ii = inst_ix
                            .get(id)
                            .ok_or_else(|| Activity::Invalid(format!("unknown instance `{id}`")))?;
                        sys.inst_body[ii].ok_or_else(|| {
                            Activity::Suppressed(format!("instance `{id}` is suppressed"))
                        })
                    };
                    let (cb, cin) = body_of(cam)?;
                    let (fb, fin) = body_of(&follower.instance)?;
                    if cb == fb {
                        return Err(Activity::Invalid(
                            "the cam and its follower are one rigid body".into(),
                        ));
                    }
                    if profile.radii.is_empty() {
                        return Err(Activity::Invalid("the cam has no profile".into()));
                    }
                    Ok(RelSpec {
                        eqs: Vec::new(),
                        mechanism: None,
                        special: Some(Special::Cam {
                            cam: ConnRef {
                                body: cb,
                                local: cin.mul(&profile.frame.frame()),
                            },
                            body: fb,
                            tip: fin.point(V3::from(follower.tip)),
                            profile,
                        }),
                    })
                }
                RelationKind::MotionLink {
                    a,
                    b,
                    period,
                    cycle_step,
                } => {
                    let mb = get(&r.mate_b)?;
                    let primary = |mi: usize| {
                        asm.mates[mi]
                            .kind
                            .measurable_dofs()
                            .first()
                            .copied()
                            .ok_or_else(|| {
                                Activity::Invalid(format!(
                                    "mate `{}` has nothing to drive",
                                    asm.mates[mi].id
                                ))
                            })
                    };
                    let (da, db) = (primary(ma)?, primary(mb)?);
                    if a.len() < 2 || a.len() != b.len() || a.windows(2).any(|w| w[1] <= w[0]) {
                        return Err(Activity::Invalid(
                            "a motion link needs two or more samples with the driver's value rising"
                                .into(),
                        ));
                    }
                    let conv = |d: Dof, v: f64| if d.is_rotation() { v.to_radians() } else { v };
                    Ok(RelSpec {
                        eqs: Vec::new(),
                        mechanism: None,
                        special: Some(Special::Link {
                            a: (ma, da),
                            b: (mb, db),
                            xs: a.iter().map(|&v| conv(da, v)).collect(),
                            ys: b.iter().map(|&v| conv(db, v)).collect(),
                            period: period.map(|p| conv(da, p)),
                            cycle_step: cycle_step.map(|c| conv(db, c)),
                            wrap_b: db.is_rotation(),
                        }),
                    })
                }
                RelationKind::Geneva {
                    slots,
                    crank_ratio,
                    phase,
                    offset,
                } => {
                    if *slots < 3 {
                        return Err(Activity::Invalid(format!(
                            "a Geneva drive needs at least 3 slots (got {slots})"
                        )));
                    }
                    let ratio =
                        crank_ratio.unwrap_or_else(|| (std::f64::consts::PI / *slots as f64).sin());
                    if !ratio.is_finite() || ratio <= 0.0 || ratio >= 1.0 {
                        return Err(Activity::Invalid(format!(
                            "Geneva crank ratio R_pin / C must be between 0 and 1 (got {ratio})"
                        )));
                    }
                    let mb = get(&r.mate_b)?;
                    let (da, db) = (need(ma, true)?, need(mb, true)?);
                    Ok(RelSpec {
                        eqs: Vec::new(),
                        mechanism: None,
                        special: Some(Special::Geneva {
                            a: (ma, da),
                            b: (mb, db),
                            slots: *slots,
                            crank_ratio: ratio,
                            phase: phase.to_radians(),
                            offset: offset.to_radians(),
                            sign: s,
                        }),
                    })
                }
                RelationKind::Planetary { .. } => unreachable!("handled above"),
            }
        })();
        match spec {
            Ok(sp) => {
                for &(mi, _, _) in sp.eqs.iter().flatten() {
                    involved[mi] = true;
                }
                if let Some(Special::Link { a, b, .. } | Special::Geneva { a, b, .. }) = &sp.special
                {
                    involved[a.0] = true;
                    involved[b.0] = true;
                }
                sys.rel_state.push(Activity::Active);
                sys.rel_mech.push(sp.mechanism.clone());
                rel_specs.push(Some(sp));
            }
            Err(act) => {
                if let Activity::Invalid(msg) = &act {
                    sys.warnings.push(format!("relation `{}`: {msg}", r.id));
                }
                sys.rel_state.push(act);
                sys.rel_mech.push(None);
                rel_specs.push(None);
            }
        }
    }

    let refs: Vec<Option<(ConnRef, ConnRef)>> = mate_eqs
        .iter()
        .map(|me| me.as_ref().map(|me| (me.araw, me.b)))
        .collect();
    compile_paths(
        asm,
        &mut sys,
        &st0,
        &inst_ix,
        &mate_ix,
        &mut involved,
        &refs,
    );

    let mut st = st0;
    let body_params = |sys: &System, b: usize| -> Vec<usize> {
        sys.bodies[b]
            .param
            .map(|p| (p..p + 6).collect())
            .unwrap_or_default()
    };
    // Measure equations first (analysis order: measures, mates, relations).
    for (mi, me) in mate_eqs.iter().enumerate() {
        let Some(me) = me else { continue };
        if !involved[mi] {
            continue;
        }
        for &dof in asm.mates[mi].kind.measurable_dofs() {
            let fa = sys.world(&st, &st.x, &me.araw);
            let fb = sys.world(&st, &st.x, &me.b);
            let (r, p) = relative(&fa, &fb);
            let q = st.x.len();
            st.x.push(measure(dof, &r, &p));
            st.free.push(true);
            sys.q_ref.resize(q + 1, 0.0);
            sys.q_ref[q] = st.x[q];
            sys.q_index.insert((mi, dof), q);
            let mut params = body_params(&sys, me.araw.body);
            params.extend(body_params(&sys, me.b.body));
            params.push(q);
            params.sort_unstable();
            params.dedup();
            sys.eqns.push(Eqn {
                kind: EqKind::Measure {
                    dof,
                    a: me.araw,
                    b: me.b,
                    q,
                },
                owner: Owner::Mate(mi),
                rows: 1,
                params,
            });
        }
        for l in &asm.mates[mi].limits {
            if let Some(&q) = sys.q_index.get(&(mi, l.dof)) {
                let conv = |v: f64| {
                    if l.dof.is_rotation() {
                        v.to_radians()
                    } else {
                        v
                    }
                };
                if l.min.is_some_and(|v| !v.is_finite()) || l.max.is_some_and(|v| !v.is_finite()) {
                    sys.warnings.push(format!(
                        "mate `{}`: non-finite limit on DOF {:?} ignored",
                        asm.mates[mi].id, l.dof
                    ));
                    continue;
                }
                let min = l.min.map(conv).unwrap_or(f64::NEG_INFINITY);
                let max = l.max.map(conv).unwrap_or(f64::INFINITY);
                if min > max {
                    sys.warnings.push(format!(
                        "mate `{}`: inverted limit (min > max) on DOF {:?} ignored",
                        asm.mates[mi].id, l.dof
                    ));
                    continue;
                }
                if l.dof.is_rotation() {
                    let unwrapped = unwrap_into_limit(st.x[q], min, max);
                    st.x[q] = unwrapped;
                    sys.q_ref[q] = unwrapped;
                }
                sys.limits.push(LimitSlot {
                    mate: mi,
                    dof: l.dof,
                    q,
                    min,
                    max,
                    coupled: false,
                });
            } else {
                sys.warnings.push(format!(
                    "mate `{}`: limit on non-measurable DOF {:?} ignored",
                    asm.mates[mi].id, l.dof
                ));
            }
        }
    }
    // DOF variables were appended after the body parameters.
    sys.n = st.x.len();
    for (mi, me) in mate_eqs.iter().enumerate() {
        let Some(me) = me else { continue };
        if collapse_fastened && matches!(me.kind, MateKind::Fastened) && me.a.body == me.b.body {
            continue;
        }
        let mut params = body_params(&sys, me.a.body);
        params.extend(body_params(&sys, me.b.body));
        if let Some(c) = &me.c {
            params.extend(body_params(&sys, c.body));
        }
        params.sort_unstable();
        params.dedup();
        sys.eqns.push(Eqn {
            kind: EqKind::Mate {
                kind: me.kind,
                a: me.a,
                b: me.b,
                c: me.c,
                angle: me.angle,
            },
            owner: Owner::Mate(mi),
            rows: me.kind.equation_count(),
            params,
        });
    }
    for (ri, spec) in rel_specs.iter().enumerate() {
        let Some(spec) = spec else {
            continue;
        };
        match &spec.special {
            Some(Special::Cam {
                cam,
                body,
                tip,
                profile,
            }) => {
                let mut params = body_params(&sys, cam.body);
                params.extend(body_params(&sys, *body));
                params.sort_unstable();
                params.dedup();
                sys.cams.push(profile.clone());
                sys.eqns.push(Eqn {
                    kind: EqKind::Cam {
                        cam: *cam,
                        body: *body,
                        tip: *tip,
                        c: sys.cams.len() - 1,
                    },
                    owner: Owner::Relation(ri),
                    rows: 1,
                    params,
                });
            }
            Some(Special::Link {
                a,
                b,
                xs,
                ys,
                period,
                cycle_step,
                wrap_b,
            }) => {
                let (qa, qb) = (sys.q_index[a], sys.q_index[b]);
                let mut params = vec![qa, qb];
                params.sort_unstable();
                params.dedup();
                sys.links
                    .push((xs.clone(), ys.clone(), *period, *cycle_step));
                sys.eqns.push(Eqn {
                    kind: EqKind::Link {
                        qa,
                        qb,
                        t: sys.links.len() - 1,
                        wrap_b: *wrap_b,
                    },
                    owner: Owner::Relation(ri),
                    rows: 1,
                    params,
                });
            }
            Some(Special::Geneva {
                a,
                b,
                slots,
                crank_ratio,
                phase,
                offset,
                sign,
            }) => {
                let (qa, qb) = (sys.q_index[a], sys.q_index[b]);
                let mut params = vec![qa, qb];
                params.sort_unstable();
                params.dedup();
                sys.genevas
                    .push((*slots, *crank_ratio, *phase, *offset, *sign));
                sys.eqns.push(Eqn {
                    kind: EqKind::Geneva {
                        qa,
                        qb,
                        g: sys.genevas.len() - 1,
                    },
                    owner: Owner::Relation(ri),
                    rows: 1,
                    params,
                });
            }
            None => {}
        }
        for eq in &spec.eqs {
            let mut terms = [(0usize, 0.0f64); 3];
            for (t, &(mi, d, c)) in terms.iter_mut().zip(eq) {
                *t = (sys.q_index[&(mi, d)], c);
            }
            let n = eq.len().min(3);
            let mut params: Vec<usize> = terms[..n].iter().map(|t| t.0).collect();
            params.sort_unstable();
            params.dedup();
            sys.eqns.push(Eqn {
                kind: EqKind::Relation { terms, n },
                owner: Owner::Relation(ri),
                rows: 1,
                params,
            });
        }
    }
    for (pi, pc) in sys.paths.iter().enumerate() {
        let Some(pc) = pc else { continue };
        for &(md, dd, mi, di, k) in &pc.couplings {
            let (qa, qb) = (sys.q_index[&(md, dd)], sys.q_index[&(mi, di)]);
            let mut params = vec![qa, qb];
            params.sort_unstable();
            params.dedup();
            sys.eqns.push(Eqn {
                // (q_b − ref) − k·(q_a − ref) = 0: the pairwise coupling as two terms.
                kind: EqKind::Relation {
                    terms: [(qb, 1.0), (qa, -k), (0, 0.0)],
                    n: 2,
                },
                owner: Owner::Path(pi),
                rows: 1,
                params,
            });
        }
    }
    for l in &mut sys.limits {
        l.coupled = sys.eqns.iter().any(|e| {
            matches!(
                e.kind,
                EqKind::Relation { .. } | EqKind::Link { .. } | EqKind::Geneva { .. }
            ) && e.params.contains(&l.q)
        });
    }
    (sys, st)
}

/// Path drives: every jointed node is coupled to the driving node so that
/// ω·r is the same belt speed at each (θ_i changes k_i times θ_driver, with
/// k_i = g_i / g_d and g = β·σ / r joint radians per mm of belt: σ the side
/// the node is on, β = ±(joint axis · plane normal), negative when the node's
/// part is the mate's first connector, whose joint value runs the other way).
fn compile_paths(
    asm: &Assembly,
    sys: &mut System,
    st0: &State,
    inst_ix: &HashMap<&str, usize>,
    mate_ix: &HashMap<&str, usize>,
    involved: &mut [bool],
    refs: &[Option<(ConnRef, ConnRef)>],
) {
    let pose = |id: &str| inst_ix.get(id).map(|&i| asm.instances[i].transform);
    for d in &asm.path_drives {
        if d.suppressed {
            sys.path_state
                .push(Activity::Suppressed("suppressed".into()));
            sys.paths.push(None);
            continue;
        }
        let name = |i: usize| node_name(asm, d, i);
        let resolved = match path::resolve(d, &pose, &name) {
            Ok(r) => r,
            Err(msg) => {
                sys.warnings.push(format!("path drive `{}`: {msg}", d.id));
                sys.path_state.push(Activity::Invalid(msg));
                sys.paths.push(None);
                continue;
            }
        };
        // Joint radians per mm of belt for each jointed node.
        let mut g: Vec<Option<(usize, Dof, f64)>> = vec![None; d.nodes.len()];
        for (i, n) in d.nodes.iter().enumerate() {
            let Some(mid) = &n.mate else { continue };
            let Some(&mi) = mate_ix.get(mid.as_str()) else {
                sys.warnings.push(format!(
                    "path drive `{}`: {} turns on unknown mate `{mid}`",
                    d.id,
                    name(i)
                ));
                continue;
            };
            let (Activity::Active, Some((a, b)), Some(dof)) = (
                &sys.mate_state[mi],
                refs[mi],
                pick_dof(asm.mates[mi].kind, true),
            ) else {
                sys.warnings.push(format!(
                    "path drive `{}`: {}'s joint `{mid}` is inactive or does not turn",
                    d.id,
                    name(i)
                ));
                continue;
            };
            let r = resolved.radius[i];
            if r <= 1e-9 {
                continue;
            }
            let z = sys.world(st0, &st0.x, &a).r.column(2).into_owned();
            let along = z.dot(&V3::from(resolved.plane.n));
            if along.abs() < 0.9 {
                sys.warnings.push(format!(
                    "path drive `{}`: {}'s joint axis is not square to the path plane",
                    d.id,
                    name(i)
                ));
            }
            let body = n
                .instance
                .as_deref()
                .and_then(|id| inst_ix.get(id))
                .and_then(|&ii| sys.inst_body[ii])
                .map(|(b, _)| b);
            let on_a = body.is_some_and(|bb| bb == a.body && bb != b.body);
            let beta = along.signum() * if on_a { -1.0 } else { 1.0 };
            g[i] = Some((mi, dof, beta * resolved.side[i] / r));
        }
        let driver = path::driver_index(d).and_then(|i| g[i]);
        let mut couplings: Vec<PathCoupling> = Vec::new();
        let mut ratios = vec![None; d.nodes.len()];
        if let Some((md, dd, gd)) = driver {
            involved[md] = true;
            for (i, gi) in g.iter().enumerate() {
                let Some((mi, di, gi)) = *gi else { continue };
                let k = gi / gd;
                ratios[i] = Some(k);
                if mi == md || couplings.iter().any(|c| c.2 == mi) {
                    continue;
                }
                involved[mi] = true;
                couplings.push((md, dd, mi, di, k));
            }
        }
        sys.warnings.extend(
            resolved
                .warnings
                .iter()
                .map(|w| format!("path drive `{}`: {w}", d.id)),
        );
        sys.path_state.push(Activity::Active);
        sys.paths.push(Some(PathCompiled {
            resolved,
            driver,
            couplings,
            ratios,
        }));
    }
}

/// A node as people know it: its part's name, else its id.
fn node_name(asm: &Assembly, d: &PathDrive, i: usize) -> String {
    let n = &d.nodes[i];
    n.instance
        .as_deref()
        .and_then(|id| asm.instance(id))
        .map(|x| {
            if x.name.is_empty() {
                x.id.clone()
            } else {
                x.name.clone()
            }
        })
        .unwrap_or_else(|| n.id.clone())
}

/// Each path drive's report, and the parts it carries moved along with the belt.
fn finish_paths(
    asm: &Assembly,
    sys: &System,
    st: &State,
    res: &[f64],
    dep: &[bool],
    transforms: &mut BTreeMap<String, Transform>,
) -> Vec<PathDriveResult> {
    let mut out = Vec::new();
    for (pi, d) in asm.path_drives.iter().enumerate() {
        let (status, message) = status_of(&sys.path_state[pi], res[pi], dep[pi]);
        let mut r = PathDriveResult {
            id: d.id.clone(),
            status,
            residual: res[pi],
            message,
            length: 0.0,
            path_length: 0.0,
            links: None,
            slack: 0.0,
            tensioner_travel: 0.0,
            travel: 0.0,
            phase: d.phase,
            travel_per_rad: None,
            nodes: vec![],
            warnings: vec![],
        };
        let Some(pc) = &sys.paths[pi] else {
            out.push(r);
            continue;
        };
        if let Some((md, dd, gd)) = pc.driver {
            if let Some(&q) = sys.q_index.get(&(md, dd)) {
                r.travel = (st.x[q] - sys.q_ref[q]) / gd;
                r.phase = d.phase + st.x[q] / gd;
            }
            r.travel_per_rad = Some(1.0 / gd);
        }
        // The route where the solve left the parts (a tensioner or pulley may have moved).
        let name = |i: usize| node_name(asm, d, i);
        let now = path::resolve(d, &|id: &str| transforms.get(id).copied(), &name)
            .unwrap_or_else(|_| pc.resolved.clone());
        if r.travel.abs() > 1e-9 {
            // Each item keeps its offset from the path frame at the point nearest it, and that point moves with the belt.
            for a in &d.attached {
                let Some(inst) = asm.instance(&a.instance).filter(|i| !i.suppressed) else {
                    continue;
                };
                let t_in = Frame::from_transform(&inst.transform);
                let s_in = pc.resolved.closest([t_in.o.x, t_in.o.y, t_in.o.z]);
                let local = Frame::from_transform(&pc.resolved.frame(s_in))
                    .inverse()
                    .mul(&t_in);
                let t_out = Frame::from_transform(&now.frame(s_in + r.travel)).mul(&local);
                transforms.insert(a.instance.clone(), t_out.to_transform());
            }
        }
        // A tensioner part that nothing else holds moves where it takes up the slack, so the part sits under the
        // chain; the next solve then finds the loop closed at whole links and leaves it there.
        if let Some(inst) = d
            .tensioner
            .as_ref()
            .and_then(|t| d.nodes.iter().find(|n| &n.id == t))
            .and_then(|n| n.instance.as_deref())
            .and_then(|id| asm.instance(id))
            .filter(|i| {
                !i.fixed
                    && !i.suppressed
                    && now.tensioner_travel.abs() > 1e-9
                    && free_part(asm, &i.id)
            })
        {
            if let Some(t) = transforms.get_mut(&inst.id) {
                for k in 0..3 {
                    t[k * 4 + 3] += now.tensioner_shift[k];
                }
            }
        }
        r.length = now.path.length;
        r.path_length = now.path_length;
        r.links = now.links;
        r.slack = now.slack;
        r.tensioner_travel = now.tensioner_travel;
        r.nodes = d
            .nodes
            .iter()
            .enumerate()
            .map(|(i, n)| PathNodeResult {
                id: n.id.clone(),
                radius: now.radius[i],
                wrap: now.wrap_deg(i),
                ratio: pc.ratios[i],
            })
            .collect();
        r.warnings = now.warnings.clone();
        out.push(r);
    }
    out
}

/// In no active mate or rigid group: nothing but a path drive places it.
fn free_part(asm: &Assembly, id: &str) -> bool {
    let on = |c: &str| asm.connector(c).is_some_and(|c| c.instance == id);
    !asm.mates
        .iter()
        .any(|m| !m.suppressed && (on(&m.a) || on(&m.b) || m.c.as_deref().is_some_and(on)))
        && !asm
            .groups
            .iter()
            .any(|g| !g.suppressed && g.instances.iter().any(|x| x == id))
}

fn status_of(act: &Activity, res: f64, dep: bool) -> (MateStatus, Option<String>) {
    match act {
        Activity::Suppressed(m) => (MateStatus::Suppressed, Some(m.clone())),
        Activity::Invalid(m) => (MateStatus::Invalid, Some(m.clone())),
        Activity::Active if res > SATISFIED_TOL => (MateStatus::Unsatisfied, None),
        Activity::Active if dep => (MateStatus::Redundant, None),
        Activity::Active => (MateStatus::Satisfied, None),
    }
}

// ---------------------------------------------------------------- LM

struct Component {
    params: Vec<usize>,
    eqns: Vec<usize>,
}

fn components(sys: &System, st: &State, active: &[bool]) -> (Vec<Component>, Vec<Vec<usize>>) {
    let n = sys.n;
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(p: &mut [usize], mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i];
        }
        i
    }
    let free: Vec<Vec<usize>> = sys.eqns.iter().map(|e| sys.free_params(e, st)).collect();
    for (ei, f) in free.iter().enumerate() {
        if !active[ei] {
            continue;
        }
        for w in f.windows(2) {
            let (a, b) = (find(&mut parent, w[0]), find(&mut parent, w[1]));
            if a != b {
                parent[a] = b;
            }
        }
    }
    let mut by_root: HashMap<usize, Component> = HashMap::new();
    for (ei, f) in free.iter().enumerate() {
        if !active[ei] {
            continue;
        }
        if let Some(&p0) = f.first() {
            let r = find(&mut parent, p0);
            by_root
                .entry(r)
                .or_insert_with(|| Component {
                    params: vec![],
                    eqns: vec![],
                })
                .eqns
                .push(ei);
        }
    }
    for (i, &is_free) in st.free.iter().enumerate().take(n) {
        if !is_free {
            continue;
        }
        let r = find(&mut parent, i);
        if let Some(c) = by_root.get_mut(&r) {
            c.params.push(i);
        }
    }
    let mut comps: Vec<Component> = by_root.into_values().collect();
    comps.sort_by_key(|c| c.params[0]);
    (comps, free)
}

/// Central-difference Jacobian block of one equation w.r.t. its free params
/// (row-major, `rows × params.len()`).
fn eqn_jacobian(sys: &System, e: &Eqn, params: &[usize], st: &mut State, out: &mut Vec<f64>) {
    let k = params.len();
    out.clear();
    out.resize(e.rows * k, 0.0);
    for (j, &p) in params.iter().enumerate() {
        // Rotation parameters are dimensionless; translations/q in mm or rad.
        let h = if sys.param_body(p).is_some() && p % 6 < 3 {
            1e-6
        } else {
            1e-6 * st.x[p].abs().max(1.0)
        };
        let orig = st.x[p];
        st.x[p] = orig + h;
        let fp = sys.eval(e, st, &st.x);
        st.x[p] = orig - h;
        let fm = sys.eval(e, st, &st.x);
        st.x[p] = orig;
        let wrap_res = matches!(e.kind, EqKind::Measure { dof, .. } if dof.is_rotation())
            || matches!(
                e.kind,
                EqKind::Link { wrap_b: true, .. } | EqKind::Geneva { .. }
            );
        for r in 0..e.rows.min(fp.n) {
            let diff = fp.v[r] - fm.v[r];
            out[r * k + j] = (if wrap_res { wrap(diff) } else { diff }) / (2.0 * h);
        }
    }
}

fn comp_residuals(sys: &System, comp: &Component, st: &State) -> DVector<f64> {
    let mut v = Vec::new();
    for &ei in &comp.eqns {
        v.extend_from_slice(sys.eval(&sys.eqns[ei], st, &st.x).s());
    }
    DVector::from_vec(v)
}

fn comp_bodies(sys: &System, comp: &Component) -> Vec<usize> {
    let mut b: Vec<usize> = comp
        .params
        .iter()
        .filter_map(|&p| sys.param_body(p))
        .collect();
    b.dedup();
    b
}

/// Levenberg–Marquardt on one component; returns iterations used.
fn solve_component(
    sys: &System,
    comp: &Component,
    free: &[Vec<usize>],
    st: &mut State,
    max_it: usize,
    tol: f64,
) -> usize {
    use nalgebra_sparse::{factorization::CscCholesky, CooMatrix, CscMatrix};
    let mut col = vec![usize::MAX; sys.n];
    for (k, &p) in comp.params.iter().enumerate() {
        col[p] = k;
    }
    let bodies = comp_bodies(sys, comp);
    let n = comp.params.len();
    let mut escapes = usize::from(sys.escape_flips(comp, st));
    let mut r = comp_residuals(sys, comp, st);
    let mut cost = r.norm_squared();
    let mut lambda = 1e-3;
    let mut it = 0;
    let mut block = Vec::new();
    let mut trip: Vec<(usize, usize, f64)> = Vec::new();
    while it < max_it && r.amax() > tol {
        it += 1;
        trip.clear();
        let mut g = DVector::zeros(n);
        let mut diag = vec![0.0; n];
        let mut row0 = 0;
        for &ei in &comp.eqns {
            let e = &sys.eqns[ei];
            let ps = &free[ei];
            eqn_jacobian(sys, e, ps, st, &mut block);
            let k = ps.len();
            for (ja, &pa) in ps.iter().enumerate() {
                let ca = col[pa];
                let mut gv = 0.0;
                for rr in 0..e.rows {
                    gv += block[rr * k + ja] * r[row0 + rr];
                }
                g[ca] += gv;
                for (jb, &pb) in ps.iter().enumerate() {
                    let mut s = 0.0;
                    for rr in 0..e.rows {
                        s += block[rr * k + ja] * block[rr * k + jb];
                    }
                    if s != 0.0 {
                        trip.push((ca, col[pb], s));
                        if ca == col[pb] {
                            diag[ca] += s;
                        }
                    }
                }
            }
            row0 += e.rows;
        }
        if g.amax() < 1e-30 {
            break; // stationary: the remaining residual cannot be reduced
        }
        let mut improved = false;
        let mut new_cost = cost;
        for _ in 0..12 {
            let mut coo = CooMatrix::new(n, n);
            for &(a, b, v) in &trip {
                coo.push(a, b, v);
            }
            for (i, d) in diag.iter().enumerate() {
                coo.push(i, i, lambda * (1.0 + d));
            }
            let csc = CscMatrix::from(&coo);
            let Ok(chol) = CscCholesky::factor(&csc) else {
                lambda *= 10.0;
                continue;
            };
            let rhs = DMatrix::from_column_slice(n, 1, (-&g).as_slice());
            let delta = chol.solve(&rhs);
            let saved: Vec<f64> = comp.params.iter().map(|&p| st.x[p]).collect();
            for (k, &p) in comp.params.iter().enumerate() {
                st.x[p] += delta[(k, 0)];
            }
            let rn = comp_residuals(sys, comp, st);
            let cn = rn.norm_squared();
            if cn < cost {
                r = rn;
                new_cost = cn;
                lambda = (lambda / 3.0).max(1e-12);
                improved = true;
                break;
            }
            for (k, &p) in comp.params.iter().enumerate() {
                st.x[p] = saved[k];
            }
            lambda *= 4.0;
        }
        if improved {
            sys.rebase(st, &bodies);
        }
        let stalled = !improved || cost - new_cost <= 1e-15 * cost;
        cost = new_cost;
        if stalled {
            // A flip singularity can stall the descent; nudge off it and retry.
            if escapes < 3 && r.amax() > tol && sys.escape_flips(comp, st) {
                escapes += 1;
                r = comp_residuals(sys, comp, st);
                cost = r.norm_squared();
                lambda = 1e-3;
                continue;
            }
            break;
        }
    }
    sys.rebase(st, &bodies);
    it
}

impl System {
    fn run(&self, st: &mut State, active: &[bool], opts: &SolveOptions) -> usize {
        let (comps, free) = components(self, st, active);
        let mut it = 0;
        for c in &comps {
            it = it.max(solve_component(
                self,
                c,
                &free,
                st,
                opts.max_it(),
                opts.tol(),
            ));
        }
        it
    }

    /// Solve, then clamp DOF that left their limits and re-solve with them
    /// held (active set). Clamped values stay held for this call.
    fn run_with_limits(&self, st: &mut State, active: &[bool], opts: &SolveOptions) -> usize {
        let mut it = 0;
        for _ in 0..8 {
            it += self.run(st, active, opts);
            let mut clamped = false;
            for l in &self.limits {
                if !st.free[l.q] {
                    continue;
                }
                let v = st.x[l.q];
                if v >= l.min - 1e-9 && v <= l.max + 1e-9 {
                    continue;
                }
                let target = if !l.coupled
                    && l.dof.is_rotation()
                    && l.min.is_finite()
                    && l.max.is_finite()
                    && l.max - l.min < std::f64::consts::TAU - 1e-6
                {
                    let eq = unwrap_into_limit(v, l.min, l.max);
                    if eq >= l.min - 1e-9 && eq <= l.max + 1e-9 {
                        st.x[l.q] = eq;
                        continue;
                    }
                    if wrap(v - l.min).abs() <= wrap(v - l.max).abs() {
                        l.min
                    } else {
                        l.max
                    }
                } else if v < l.min - 1e-9 {
                    l.min
                } else {
                    l.max
                };
                st.x[l.q] = target;
                st.free[l.q] = false;
                clamped = true;
            }
            if !clamped {
                break;
            }
        }
        it
    }
}

// ---------------------------------------------------------------- analysis

struct Analysis {
    dof: usize,
    body_dof: Vec<usize>,
    body_local_dof: Vec<usize>,
    /// Per equation: some row is implied by earlier rows.
    dependent: Vec<bool>,
}

/// Incremental sparse pivoted row-echelon builder for normalized Jacobian rows.
///
/// Matches two-pass Modified Gram–Schmidt's `1e-6` rank test on well-scaled
/// assembly Jacobians while running in O(nnz) instead of O(n^3) on large
/// mate graphs.
struct SparseEchelon {
    n: usize,
    pivot_cols: Vec<usize>,
    pivot_rows: Vec<Vec<(usize, f64)>>,
    pivot_at_col: Vec<usize>,
    work: Vec<f64>,
    in_touched: Vec<bool>,
    in_heap: Vec<bool>,
    touched: Vec<usize>,
}

impl SparseEchelon {
    fn new(n: usize) -> Self {
        Self {
            n,
            pivot_cols: Vec::new(),
            pivot_rows: Vec::new(),
            pivot_at_col: vec![usize::MAX; n],
            work: vec![0.0; n],
            in_touched: vec![false; n],
            in_heap: vec![false; n],
            touched: Vec::new(),
        }
    }

    /// Insert a sparse row `(col, val)`. Returns `true` if independent, `false` if dependent.
    fn push_sparse(&mut self, row: &[(usize, f64)]) -> bool {
        use std::cmp::Reverse;
        use std::collections::BinaryHeap;

        let norm2: f64 = row.iter().map(|&(_, v)| v * v).sum();
        let norm = norm2.sqrt();
        if norm < 1e-12 {
            return false;
        }
        let inv_norm = 1.0 / norm;
        let mut heap: BinaryHeap<Reverse<usize>> = BinaryHeap::new();
        for &(c, v) in row {
            if v == 0.0 {
                continue;
            }
            if !self.in_touched[c] {
                self.in_touched[c] = true;
                self.touched.push(c);
                let step = self.pivot_at_col[c];
                if step != usize::MAX && !self.in_heap[step] {
                    self.in_heap[step] = true;
                    heap.push(Reverse(step));
                }
            }
            self.work[c] += v * inv_norm;
        }

        while let Some(Reverse(step)) = heap.pop() {
            self.in_heap[step] = false;
            let pcol = self.pivot_cols[step];
            let factor = self.work[pcol];
            if factor.abs() > 1e-14 {
                for &(col, pval) in &self.pivot_rows[step] {
                    if !self.in_touched[col] {
                        self.in_touched[col] = true;
                        self.touched.push(col);
                        let next_step = self.pivot_at_col[col];
                        if next_step != usize::MAX && !self.in_heap[next_step] {
                            self.in_heap[next_step] = true;
                            heap.push(Reverse(next_step));
                        }
                    }
                    self.work[col] -= factor * pval;
                }
                self.work[pcol] = 0.0;
            }
        }

        let mut rn2 = 0.0;
        let mut pcol = usize::MAX;
        let mut pmax = 0.0;
        for &c in &self.touched {
            let v = self.work[c];
            let av = v.abs();
            rn2 += v * v;
            if av > pmax && self.pivot_at_col[c] == usize::MAX {
                pmax = av;
                pcol = c;
            }
        }
        let rn = rn2.sqrt();
        let independent = rn >= 1e-6 && pcol != usize::MAX && pmax > 1e-12;
        if independent {
            let inv_p = 1.0 / self.work[pcol];
            let mut prow = Vec::new();
            for &c in &self.touched {
                let v = self.work[c];
                if v.abs() > 1e-15 {
                    prow.push((c, if c == pcol { 1.0 } else { v * inv_p }));
                }
            }
            let step = self.pivot_rows.len();
            self.pivot_at_col[pcol] = step;
            self.pivot_cols.push(pcol);
            self.pivot_rows.push(prow);
        }
        for c in self.touched.drain(..) {
            self.work[c] = 0.0;
            self.in_touched[c] = false;
        }
        independent
    }

    fn rank(&self) -> usize {
        self.pivot_rows.len()
    }

    /// Basis of `null(J)` by back-substituting each free column in reverse pivot order,
    /// then orthonormalizing the `n - rank` null vectors.
    fn null_space(&self) -> Vec<DVector<f64>> {
        let mut basis: Vec<DVector<f64>> = Vec::with_capacity(self.n.saturating_sub(self.rank()));
        for fc in 0..self.n {
            if self.pivot_at_col[fc] != usize::MAX {
                continue;
            }
            let mut v = DVector::zeros(self.n);
            v[fc] = 1.0;
            for step in (0..self.pivot_rows.len()).rev() {
                let pcol = self.pivot_cols[step];
                let mut sum = 0.0;
                for &(c, val) in &self.pivot_rows[step] {
                    if c != pcol {
                        sum += val * v[c];
                    }
                }
                v[pcol] = -sum;
            }
            for _ in 0..2 {
                for q in &basis {
                    let d = q.dot(&v);
                    v.axpy(-d, q, 1.0);
                }
            }
            let rn = v.norm();
            if rn > 1e-6 {
                basis.push(v / rn);
            }
        }
        basis
    }
}

fn analyse(sys: &System, st: &mut State, active: &[bool]) -> Analysis {
    // Released limit clamps: a DOF resting on its limit still counts as free.
    let mut ast = st.clone();
    for l in &sys.limits {
        ast.free[l.q] = true;
    }
    let (comps, free) = components(sys, &ast, active);
    let mut dependent = vec![false; sys.eqns.len()];
    for (ei, f) in free.iter().enumerate() {
        // Equations with nothing free constrain nothing: redundant if satisfied.
        if active[ei] && f.is_empty() {
            dependent[ei] = true;
        }
    }
    let mut body_dof: Vec<usize> = sys
        .bodies
        .iter()
        .map(|b| if b.param.is_some() { 6 } else { 0 })
        .collect();
    let mut covered = vec![false; sys.n];
    let mut dof = 0;
    let mut block = Vec::new();
    let mut col = vec![usize::MAX; sys.n];
    let mut sparse_row: Vec<(usize, f64)> = Vec::new();
    for comp in &comps {
        let n = comp.params.len();
        for (k, &p) in comp.params.iter().enumerate() {
            col[p] = k;
            covered[p] = true;
        }
        let mut eq_order = comp.eqns.clone();
        eq_order.sort_unstable(); // compile order: measures, mates, relations
        let mut ech = SparseEchelon::new(n);
        for &ei in &eq_order {
            let e = &sys.eqns[ei];
            let ps = &free[ei];
            eqn_jacobian(sys, e, ps, &mut ast, &mut block);
            let k = ps.len();
            for rr in 0..e.rows {
                sparse_row.clear();
                for (j, &p) in ps.iter().enumerate() {
                    let v = block[rr * k + j];
                    if v != 0.0 {
                        sparse_row.push((col[p], v));
                    }
                }
                if !ech.push_sparse(&sparse_row) {
                    dependent[ei] = true;
                }
            }
        }
        let rank = ech.rank();
        dof += n - rank;
        let null = ech.null_space();
        for b in comp_bodies(sys, comp) {
            let p0 = sys.bodies[b].param.expect("movable");
            let mut m = DMatrix::zeros(6, null.len());
            for (qi, v) in null.iter().enumerate() {
                for i in 0..6 {
                    if col[p0 + i] != usize::MAX {
                        m[(i, qi)] = v[col[p0 + i]];
                    }
                }
            }
            let g = &m * m.transpose();
            let eig = g.symmetric_eigen();
            body_dof[b] = eig.eigenvalues.iter().filter(|&&e| e > 1e-8).count();
        }
        for &p in &comp.params {
            col[p] = usize::MAX;
        }
    }
    // Movable bodies untouched by any equation keep all 6 DOF.
    for b in &sys.bodies {
        if let Some(p) = b.param {
            if !covered[p] {
                dof += 6;
            }
        }
    }
    let body_local_dof = local_dofs(sys, &mut ast, &free, active);
    Analysis {
        dof,
        body_dof,
        body_local_dof,
        dependent,
    }
}

/// Rank of sparse `(col, val)` rows (used by `local_dofs`).
fn sparse_rank(width: usize, rows: &[Vec<(usize, f64)>]) -> usize {
    let mut ech = SparseEchelon::new(width);
    for row in rows {
        ech.push_sparse(row);
    }
    ech.rank()
}

/// Per body: the DOF it has relative to the rest of the assembly, for the
/// "this part moves on its own joint" readout.
///
/// Bodies that still reach a fixed body when this one is taken out of the
/// mate graph are held still; bodies that only hang off it (its children)
/// stay free and move with it, so every link of a serial chain reports its
/// own joint. The mate-DOF variables stay free as auxiliaries (holding them
/// would turn every limit into a lock). The count is the projection of
/// null(J) onto the body's six columns, with J over [body | children | q]:
/// 6 − rank(J) + rank(J_children,q). Relations (gears, belts, screws) are
/// left out: the readout says what the body's mates leave it, so a joint
/// driven through a gear from a motor still reports its one rotation. In an
/// assembly with no fixed part every connected body hangs off every other,
/// so the count equals `instance_dof` there (without relations).
fn local_dofs(sys: &System, st: &mut State, free: &[Vec<usize>], active: &[bool]) -> Vec<usize> {
    let nb = sys.bodies.len();
    let qs: Vec<usize> = (0..sys.n)
        .filter(|&p| st.free[p] && sys.param_body(p).is_none())
        .collect();
    // Bodies each equation ties together (relations through their mates).
    let mut q_bodies: Vec<Option<[usize; 2]>> = vec![None; sys.n];
    for e in &sys.eqns {
        if let EqKind::Measure { a, b, q, .. } = &e.kind {
            q_bodies[*q] = Some([a.body, b.body]);
        }
    }
    let mut body_eqs: Vec<Vec<usize>> = vec![Vec::new(); nb];
    let mut eq_bodies: Vec<Vec<usize>> = vec![Vec::new(); sys.eqns.len()];
    for (ei, e) in sys.eqns.iter().enumerate() {
        if !active[ei]
            || matches!(
                e.kind,
                EqKind::Relation { .. }
                    | EqKind::Cam { .. }
                    | EqKind::Link { .. }
                    | EqKind::Geneva { .. }
            )
        {
            continue;
        }
        let mut bs = match &e.kind {
            EqKind::Mate { a, b, c, .. } => {
                let mut v = vec![a.body, b.body];
                v.extend(c.map(|c| c.body));
                v
            }
            EqKind::Measure { a, b, .. } => vec![a.body, b.body],
            EqKind::Relation { terms, n } => terms[..*n]
                .iter()
                .filter_map(|&(q, _)| q_bodies[q])
                .flatten()
                .collect(),
            EqKind::DragPoint { body, .. } | EqKind::DragPose { body, .. } => vec![*body],
            EqKind::Cam { .. } | EqKind::Link { .. } | EqKind::Geneva { .. } => {
                unreachable!("skipped above")
            }
        };
        bs.sort_unstable();
        bs.dedup();
        for &b in &bs {
            body_eqs[b].push(ei);
        }
        eq_bodies[ei] = bs;
    }
    let with_q: Vec<usize> = (0..sys.eqns.len())
        .filter(|&ei| {
            active[ei]
                && !matches!(
                    sys.eqns[ei].kind,
                    EqKind::Relation { .. }
                        | EqKind::Cam { .. }
                        | EqKind::Link { .. }
                        | EqKind::Geneva { .. }
                )
                && free[ei].iter().any(|p| qs.binary_search(p).is_ok())
        })
        .collect();
    // Breadth-first walk over bodies linked by equations, never entering `skip`.
    let walk = |starts: &[usize], skip: usize, seen: &mut [bool]| {
        let mut stack: Vec<usize> = starts.iter().copied().filter(|&s| s != skip).collect();
        for &s in &stack {
            seen[s] = true;
        }
        while let Some(x) = stack.pop() {
            for &ei in &body_eqs[x] {
                for &y in &eq_bodies[ei] {
                    if y != skip && !seen[y] {
                        seen[y] = true;
                        stack.push(y);
                    }
                }
            }
        }
    };
    let grounds: Vec<usize> = (0..nb).filter(|&b| sys.bodies[b].param.is_none()).collect();
    let is_q: Vec<bool> = (0..sys.n)
        .map(|p| st.free[p] && sys.param_body(p).is_none())
        .collect();
    let _ = &qs;
    let _ = &with_q;
    let mut block = Vec::new();
    let mut out = vec![0; nb];
    let mut cols = vec![usize::MAX; sys.n];
    let mut held = vec![false; nb];
    let mut reach = vec![false; nb];
    let mut rank_all_cache: HashMap<(Vec<usize>, Vec<usize>), usize> = HashMap::new();
    for (b, body) in sys.bodies.iter().enumerate() {
        if body.param.is_none() {
            continue;
        }
        if body_eqs[b].is_empty() {
            out[b] = 6;
            continue;
        }
        held.fill(false);
        walk(&grounds, b, &mut held);
        // Children: what b reaches without passing through a held body.
        reach.copy_from_slice(&held);
        walk(&[b], usize::MAX, &mut reach);
        let mut width = 0;
        let mut order: Vec<usize> = vec![b];
        order.extend((0..nb).filter(|&c| c != b && reach[c] && !held[c]));
        for &c in &order {
            let p0 = sys.bodies[c].param.expect("movable");
            for k in 0..6 {
                cols[p0 + k] = width;
                width += 1;
            }
        }
        let mut eqs: Vec<usize> = order
            .iter()
            .flat_map(|&c| body_eqs[c].iter().copied())
            .collect();
        eqs.sort_unstable();
        eqs.dedup();
        // Only assign columns to auxiliary `q` parameters actually touched by `eqs`.
        let mut used_qs: Vec<usize> = Vec::new();
        for &ei in &eqs {
            for &p in &free[ei] {
                if is_q[p] && cols[p] == usize::MAX {
                    cols[p] = width;
                    width += 1;
                    used_qs.push(p);
                }
            }
        }
        let mut rows_all: Vec<Vec<(usize, f64)>> = Vec::new();
        let mut rows_rest: Vec<Vec<(usize, f64)>> = Vec::new();
        for &ei in &eqs {
            let ps: Vec<usize> = free[ei]
                .iter()
                .copied()
                .filter(|&p| cols[p] != usize::MAX)
                .collect();
            if ps.is_empty() {
                continue;
            }
            let e = &sys.eqns[ei];
            eqn_jacobian(sys, e, &ps, st, &mut block);
            for rr in 0..e.rows {
                let mut ra = Vec::new();
                let mut rr_vec = Vec::new();
                for (j, &p) in ps.iter().enumerate() {
                    let v = block[rr * ps.len() + j];
                    if v == 0.0 {
                        continue;
                    }
                    let c = cols[p];
                    ra.push((c, v));
                    if c >= 6 {
                        rr_vec.push((c - 6, v));
                    }
                }
                if !ra.is_empty() {
                    rows_all.push(ra);
                }
                if !rr_vec.is_empty() {
                    rows_rest.push(rr_vec);
                }
            }
        }
        for &c in &order {
            let p0 = sys.bodies[c].param.expect("movable");
            for k in 0..6 {
                cols[p0 + k] = usize::MAX;
            }
        }
        for q in used_qs {
            cols[q] = usize::MAX;
        }
        let mut order_key = order.clone();
        order_key.sort_unstable();
        let cache_key = (order_key, eqs);
        let rank_all = if let Some(&cached) = rank_all_cache.get(&cache_key) {
            cached
        } else {
            let r = sparse_rank(width, &rows_all);
            if order.len() > 8 {
                rank_all_cache.insert(cache_key, r);
            }
            r
        };
        let rank_rest = sparse_rank(width.saturating_sub(6), &rows_rest);
        out[b] = (6 + rank_rest).saturating_sub(rank_all).min(6);
    }
    out
}

// ---------------------------------------------------------------- results

fn finish(
    asm: &Assembly,
    sys: &System,
    st: &mut State,
    active: &[bool],
    analyse_dof: bool,
    iterations: usize,
) -> SolveResult {
    let mut transforms = BTreeMap::new();
    for (i, inst) in asm.instances.iter().enumerate() {
        let t = match sys.inst_body[i] {
            Some((b, in_body)) => sys.body_frame(st, &st.x, b).mul(&in_body).to_transform(),
            None => inst.transform,
        };
        transforms.insert(inst.id.clone(), t);
    }
    let an = analyse_dof.then(|| analyse(sys, st, active));

    // Residuals per owner.
    let mut mate_res = vec![0.0f64; asm.mates.len()];
    let mut mate_dep = vec![false; asm.mates.len()];
    let mut rel_res = vec![0.0f64; asm.relations.len()];
    let mut rel_dep = vec![false; asm.relations.len()];
    let mut path_res = vec![0.0f64; asm.path_drives.len()];
    let mut path_dep = vec![false; asm.path_drives.len()];
    let mut max_residual = 0.0f64;
    for (ei, e) in sys.eqns.iter().enumerate() {
        if !active[ei] {
            continue;
        }
        let worst = sys
            .eval(e, st, &st.x)
            .s()
            .iter()
            .fold(0.0f64, |m, r| m.max(r.abs()));
        max_residual = max_residual.max(worst);
        let dep = an.as_ref().is_some_and(|a| a.dependent[ei]);
        match e.owner {
            Owner::Mate(m) => {
                mate_res[m] = mate_res[m].max(worst);
                // Measure rows always add a column of their own, so only the
                // mate's own rows decide redundancy.
                if matches!(e.kind, EqKind::Mate { .. }) {
                    mate_dep[m] |= dep;
                }
            }
            Owner::Relation(r) => {
                rel_res[r] = rel_res[r].max(worst);
                rel_dep[r] |= dep;
            }
            Owner::Path(p) => {
                path_res[p] = path_res[p].max(worst);
                path_dep[p] |= dep;
            }
            Owner::Drag => {}
        }
    }

    let mut mate_eqn: Vec<Option<usize>> = vec![None; asm.mates.len()];
    for (ei, e) in sys.eqns.iter().enumerate() {
        if let (Owner::Mate(m), EqKind::Mate { .. }) = (e.owner, &e.kind) {
            mate_eqn[m].get_or_insert(ei);
        }
    }
    let mut mates = Vec::new();
    for (mi, m) in asm.mates.iter().enumerate() {
        let (status, message) = status_of(&sys.mate_state[mi], mate_res[mi], mate_dep[mi]);
        let mut values = Vec::new();
        let mut at_limit = Vec::new();
        if matches!(sys.mate_state[mi], Activity::Active) {
            // Measure in A' from the solved frames.
            let mate_eq = mate_eqn[mi].map(|ei| &sys.eqns[ei]);
            if let Some(Eqn {
                kind: EqKind::Mate { a, b, kind, .. },
                ..
            }) = mate_eq
            {
                let fa = if *kind == MateKind::Width {
                    None
                } else {
                    Some(sys.world(st, &st.x, a))
                };
                if let Some(fa) = fa {
                    let (r, p) = relative(&fa, &sys.world(st, &st.x, b));
                    for &dof in m.kind.measurable_dofs() {
                        let raw = match sys.q_index.get(&(mi, dof)) {
                            Some(&q) => st.x[q],
                            None => measure(dof, &r, &p),
                        };
                        let value = if dof.is_rotation() {
                            raw.to_degrees()
                        } else {
                            raw
                        };
                        values.push(DofValue { dof, value });
                    }
                }
            }
            for l in sys.limits.iter().filter(|l| l.mate == mi) {
                let v = st.x[l.q];
                if (v - l.min).abs() < 1e-9 || (v - l.max).abs() < 1e-9 {
                    at_limit.push(l.dof);
                }
            }
        }
        mates.push(MateResult {
            id: m.id.clone(),
            status,
            residual: mate_res[mi],
            values,
            at_limit,
            message,
        });
    }
    let relations: Vec<RelationResult> = asm
        .relations
        .iter()
        .enumerate()
        .map(|(ri, r)| {
            let (status, mut message) = status_of(&sys.rel_state[ri], rel_res[ri], rel_dep[ri]);
            if status == MateStatus::Unsatisfied && matches!(r.kind, RelationKind::Cam { .. }) {
                // The angle and the value it demands come from `cam::cam_explain`,
                // kept out of the solver so the browser's core module stays small.
                message = Some("the follower cannot keep touching the cam here".into());
            }
            RelationResult {
                id: r.id.clone(),
                status,
                residual: rel_res[ri],
                message,
                mechanism: sys.rel_mech.get(ri).cloned().flatten(),
            }
        })
        .collect();

    let path_drives = finish_paths(asm, sys, st, &path_res, &path_dep, &mut transforms);
    let conflicting = mates.iter().any(|m| m.status == MateStatus::Unsatisfied)
        || relations
            .iter()
            .any(|r| r.status == MateStatus::Unsatisfied)
        || path_drives
            .iter()
            .any(|p| p.status == MateStatus::Unsatisfied);
    let redundant = mates.iter().any(|m| m.status == MateStatus::Redundant)
        || relations.iter().any(|r| r.status == MateStatus::Redundant);
    let mut instance_dof = BTreeMap::new();
    let mut instance_local_dof = BTreeMap::new();
    let (status, dof) = match &an {
        None => (
            if conflicting {
                Status::Conflicting
            } else {
                Status::Solved
            },
            0,
        ),
        Some(a) => {
            for (i, inst) in asm.instances.iter().enumerate() {
                if let Some((b, _)) = sys.inst_body[i] {
                    instance_dof.insert(inst.id.clone(), a.body_dof[b]);
                    instance_local_dof.insert(inst.id.clone(), a.body_local_dof[b]);
                }
            }
            let s = if conflicting {
                Status::Conflicting
            } else if redundant {
                Status::OverConstrained
            } else if a.dof == 0 {
                Status::FullyConstrained
            } else {
                Status::UnderConstrained
            };
            (s, a.dof)
        }
    };
    SolveResult {
        status,
        dof,
        transforms,
        instance_dof,
        instance_local_dof,
        mates,
        relations,
        path_drives,
        max_residual,
        iterations,
        warnings: sys.warnings.clone(),
    }
}

// ---------------------------------------------------------------- public API

/// Solve all mates from the instances' current transforms.
pub fn solve(asm: &Assembly) -> SolveResult {
    solve_with(asm, &SolveOptions::default())
}

pub fn solve_with(asm: &Assembly, opts: &SolveOptions) -> SolveResult {
    let (sys, mut st) = compile(asm, &[], !opts.analyse);
    let active = vec![true; sys.eqns.len()];
    let it = sys.run_with_limits(&mut st, &active, opts);
    finish(asm, &sys, &mut st, &active, opts.analyse, it)
}

/// Move `instance` toward `target` while keeping mates satisfied: first a
/// weighted least-squares pull toward the target (mates dominate), then a
/// mates-only solve that settles on the closest consistent pose.
/// `analyse: false` skips the DOF analysis (use while the mouse moves).
pub fn drag(
    asm: &Assembly,
    instance: &str,
    target: &DragTarget,
    analyse: bool,
) -> Result<SolveResult, AssemblyError> {
    let ii = asm
        .instances
        .iter()
        .position(|i| i.id == instance)
        .ok_or_else(|| AssemblyError::UnknownInstance(instance.into()))?;
    let (mut sys, mut st) = compile(asm, &[], !analyse);
    let (body, in_body) =
        sys.inst_body[ii].ok_or_else(|| AssemblyError::SuppressedInstance(instance.into()))?;
    let opts = SolveOptions {
        analyse,
        ..Default::default()
    };
    if sys.bodies[body].param.is_none() {
        sys.warnings.push(format!(
            "instance `{instance}` is fixed and cannot be dragged"
        ));
        let active = vec![true; sys.eqns.len()];
        let it = sys.run_with_limits(&mut st, &active, &opts);
        return Ok(finish(asm, &sys, &mut st, &active, analyse, it));
    }
    let p = sys.bodies[body].param.expect("movable");
    const W: f64 = 0.02;
    let kind = match target {
        DragTarget::Transform { transform } => EqKind::DragPose {
            body,
            target: Frame::from_transform(transform).mul(&in_body.inverse()),
            w: W,
            lever: sys.bodies[body].lever,
        },
        DragTarget::Point { grab, target } => EqKind::DragPoint {
            body,
            local: in_body.point(V3::from(*grab)),
            target: V3::from(*target),
            w: W,
        },
    };
    let rows = if matches!(kind, EqKind::DragPose { .. }) {
        6
    } else {
        3
    };
    sys.eqns.push(Eqn {
        kind,
        owner: Owner::Drag,
        rows,
        params: (p..p + 6).collect(),
    });
    let mut active = vec![true; sys.eqns.len()];
    let phase1 = SolveOptions {
        max_iterations: 30,
        tolerance: 1e-9,
        analyse,
    };
    let mut it = sys.run_with_limits(&mut st, &active, &phase1);
    // Release limit clamps; phase 2 re-detects them from the new pose.
    for l in &sys.limits {
        st.free[l.q] = true;
    }
    *active.last_mut().expect("drag eqn") = false;
    it += sys.run_with_limits(&mut st, &active, &opts);
    Ok(finish(asm, &sys, &mut st, &active, analyse, it))
}

/// Drive a mate's primary DOF to `value` (degrees or mm) and propagate
/// through relations (motion studies). For `Distance`/`Angle` mates the
/// value replaces the mate's distance/angle.
pub fn animate_mate(asm: &Assembly, mate: &str, value: f64) -> Result<SolveResult, AssemblyError> {
    animate_mate_dof(asm, mate, None, value, &SolveOptions::default())
}

/// Like [`animate_mate`] for a specific measurable DOF (`None` = primary).
/// Rotations move by the shortest angle from the input pose to `value`.
pub fn animate_mate_dof(
    asm: &Assembly,
    mate: &str,
    dof: Option<Dof>,
    value: f64,
    opts: &SolveOptions,
) -> Result<SolveResult, AssemblyError> {
    animate_mates(asm, &[(mate.to_string(), dof, value)], opts)
}

/// Drive several mate DOF at once (joint sliders, named poses): every
/// `(mate, dof, value)` is held at its value (clamped to the mate's limits;
/// `None` = primary DOF; degrees or mm) in one solve, and relations
/// propagate. Rotations move by the shortest angle from the input pose. For
/// `Distance`/`Angle` mates with `None` the value replaces the mate's
/// distance/angle. A later drive of the same DOF overrides an earlier one.
pub fn animate_mates(
    asm: &Assembly,
    drives: &[(String, Option<Dof>, f64)],
    opts: &SolveOptions,
) -> Result<SolveResult, AssemblyError> {
    let mate_ix: HashMap<&str, usize> = asm
        .mates
        .iter()
        .enumerate()
        .map(|(i, m)| (m.id.as_str(), i))
        .collect();
    let mut edited: Option<Assembly> = None;
    let mut targets: Vec<(usize, Dof, f64)> = Vec::new();
    for (mate, dof, value) in drives {
        let &mi = mate_ix
            .get(mate.as_str())
            .ok_or_else(|| AssemblyError::UnknownMate(mate.clone()))?;
        let m = &asm.mates[mi];
        if dof.is_none() && matches!(m.kind, MateKind::Distance | MateKind::Angle) {
            let a = edited.get_or_insert_with(|| asm.clone());
            match m.kind {
                MateKind::Distance => a.mates[mi].offset[2] = *value,
                _ => a.mates[mi].angle_offset = *value,
            }
            continue;
        }
        let d = match dof {
            Some(d) if m.kind.measurable_dofs().contains(d) => *d,
            None if !m.kind.measurable_dofs().is_empty() => m.kind.measurable_dofs()[0],
            _ => return Err(AssemblyError::NoSuchDof(mate.clone(), *dof)),
        };
        match targets.iter_mut().find(|t| (t.0, t.1) == (mi, d)) {
            Some(t) => t.2 = *value,
            None => targets.push((mi, d, *value)),
        }
    }
    let asm = edited.as_ref().unwrap_or(asm);
    let mut driven: Vec<usize> = targets.iter().map(|t| t.0).collect();
    driven.sort_unstable();
    driven.dedup();
    let (mut sys, mut st) = compile(asm, &driven, !opts.analyse);
    for &(mi, d, value) in &targets {
        let q = *sys
            .q_index
            .get(&(mi, d))
            .ok_or_else(|| AssemblyError::InactiveMate(asm.mates[mi].id.clone()))?;
        let mut t = if d.is_rotation() {
            value.to_radians()
        } else {
            value
        };
        if let Some(l) = sys.limits.iter().find(|l| l.q == q) {
            if !l.min.is_nan() && !l.max.is_nan() && l.min <= l.max {
                t = t.clamp(l.min, l.max);
            }
        }
        let meas = st.x[q];
        if d.is_rotation() {
            sys.q_ref[q] = t - wrap(t - meas);
        }
        st.x[q] = t;
        st.free[q] = false;
    }
    let active = vec![true; sys.eqns.len()];
    let it = sys.run_with_limits(&mut st, &active, opts);
    Ok(finish(asm, &sys, &mut st, &active, opts.analyse, it))
}
