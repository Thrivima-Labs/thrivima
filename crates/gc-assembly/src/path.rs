//! Path drives: the route a belt or chain takes round its nodes.
//!
//! Pure geometry, no solver state, so the numbers the panel, the BOM and the
//! MCP report are the ones the solver couples with. The TypeScript twin used
//! for drawing is `packages/ai-core/src/pathDrive.ts`; keep the two in step.
//!
//! Each node is a circle in the path plane: centre, effective radius and the
//! side of the path it sits on (σ = +1 left of the direction of travel, −1
//! right). Consecutive circles are joined by the tangent that leaves circle i
//! and reaches circle j with each on its own side; each node is wrapped by the
//! arc between the tangent arriving and the one leaving. Length = Σ tangents
//! plus Σ r·wrap. Open paths start leaving the first node and end arriving at the
//! last, with no arc on either.
//!
//! Kinematics: the belt is inextensible, so every node turns at ω = σ·v / r
//! about the plane normal, and the belt advances s by v·dt.

use crate::model::{PathDrive, PathDriveKind, PathNodeKind, Transform, WrapSide};
use std::f64::consts::TAU;

pub type P2 = [f64; 2];
pub type P3 = [f64; 3];

/// The wrap a driving pulley needs before a belt is likely to slip (degrees).
pub const MIN_WRAP_DRIVER_DEG: f64 = 120.0;
/// The wrap below which too few teeth or too little belt carry a driven pulley or sprocket (degrees).
pub const MIN_WRAP_DRIVEN_DEG: f64 = 90.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Circle {
    pub c: P2,
    pub r: f64,
    /// +1: the node is left of the direction of travel (the path turns
    /// counter-clockwise round it, seen from the plane normal); −1: right.
    pub side: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Seg {
    Line {
        p0: P2,
        p1: P2,
        len: f64,
        side: f64,
    },
    Arc {
        c: P2,
        r: f64,
        a0: f64,
        sweep: f64,
        len: f64,
    },
}

impl Seg {
    pub fn len(&self) -> f64 {
        match self {
            Seg::Line { len, .. } | Seg::Arc { len, .. } => *len,
        }
    }
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum PathError {
    #[error("a path needs at least two nodes")]
    TooFew,
    #[error("nodes {0} and {1} overlap: no straight run joins them")]
    Overlap(usize, usize),
}

/// A built path in the plane.
#[derive(Debug, Clone, PartialEq)]
pub struct Path2 {
    pub segs: Vec<Seg>,
    pub starts: Vec<f64>,
    pub length: f64,
    pub closed: bool,
    /// Per circle: the angle the path wraps round it (rad); 0 at open ends.
    pub wraps: Vec<f64>,
}

fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}
fn left(v: P2) -> P2 {
    [-v[1], v[0]]
}
fn norm(v: P2) -> f64 {
    v[0].hypot(v[1])
}
fn ang(v: P2) -> f64 {
    v[1].atan2(v[0])
}

/// The tangent leaving `a` and reaching `b`, each on its own side:
/// (point on a, point on b, length, unit direction).
fn tangent(a: &Circle, b: &Circle) -> Option<(P2, P2, f64, P2)> {
    let d = sub(b.c, a.c);
    let l2 = d[0] * d[0] + d[1] * d[1];
    // d = λ·t + ρ·left(t): the offsets of the two contact points across the line.
    let rho = b.side * b.r - a.side * a.r;
    let h = l2 - rho * rho;
    if l2 < 1e-18 || h <= 1e-12 {
        return None;
    }
    let lambda = h.sqrt();
    let ld = left(d);
    let t = [
        (lambda * d[0] - rho * ld[0]) / l2,
        (lambda * d[1] - rho * ld[1]) / l2,
    ];
    let n = left(t);
    let p = [a.c[0] - a.side * a.r * n[0], a.c[1] - a.side * a.r * n[1]];
    let q = [b.c[0] - b.side * b.r * n[0], b.c[1] - b.side * b.r * n[1]];
    Some((p, q, lambda, t))
}

/// How far the direction of travel turns from `t_in` to `t_out` going round a
/// node on `side`, in [0, 2π).
fn turn(t_in: P2, t_out: P2, side: f64) -> f64 {
    let w = (side * (ang(t_out) - ang(t_in))).rem_euclid(TAU);
    if w > TAU - 1e-9 {
        0.0
    } else {
        w
    }
}

/// +1 when the centres go round counter-clockwise (shoelace area ≥ 0), else −1:
/// the side that puts every node outside the loop.
pub fn orientation(centres: &[P2]) -> f64 {
    let n = centres.len();
    let mut a = 0.0;
    for i in 0..n {
        let (p, q) = (centres[i], centres[(i + 1) % n]);
        a += p[0] * q[1] - q[0] * p[1];
    }
    if a < -1e-9 {
        -1.0
    } else {
        1.0
    }
}

/// The path round `circles` in order.
pub fn build(circles: &[Circle], closed: bool) -> Result<Path2, PathError> {
    let n = circles.len();
    if n < 2 {
        return Err(PathError::TooFew);
    }
    let edges = if closed { n } else { n - 1 };
    let mut tans = Vec::with_capacity(edges);
    for k in 0..edges {
        let (i, j) = (k, (k + 1) % n);
        tans.push(tangent(&circles[i], &circles[j]).ok_or(PathError::Overlap(i, j))?);
    }
    let mut wraps = vec![0.0; n];
    let mut segs = Vec::with_capacity(2 * n);
    let arc = |i: usize, t_in: &(P2, P2, f64, P2), t_out: &(P2, P2, f64, P2)| {
        let c = &circles[i];
        let w = turn(t_in.3, t_out.3, c.side);
        let a0 = ang(sub(t_in.1, c.c));
        (
            w,
            Seg::Arc {
                c: c.c,
                r: c.r,
                a0,
                sweep: c.side * w,
                len: c.r * w,
            },
        )
    };
    for k in 0..edges {
        let (p, q, len, _) = tans[k];
        segs.push(Seg::Line {
            p0: p,
            p1: q,
            len,
            side: circles[k].side,
        });
        let j = (k + 1) % n;
        if closed || k + 1 < edges {
            let (w, s) = arc(j, &tans[k], &tans[(k + 1) % edges]);
            wraps[j] = w;
            segs.push(s);
        }
    }
    let mut starts = Vec::with_capacity(segs.len());
    let mut acc = 0.0;
    for s in &segs {
        starts.push(acc);
        acc += s.len();
    }
    Ok(Path2 {
        segs,
        starts,
        length: acc,
        closed,
        wraps,
    })
}

/// A point on the path: position, unit direction of travel, and the outward
/// normal (away from the nodes: up on a conveyor's top run).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Station {
    pub p: P2,
    pub t: P2,
    pub n: P2,
}

impl Path2 {
    /// `s` wrapped round a closed path, clamped to an open one.
    pub fn norm_s(&self, s: f64) -> f64 {
        if self.length <= 0.0 {
            0.0
        } else if self.closed {
            s.rem_euclid(self.length)
        } else {
            s.clamp(0.0, self.length)
        }
    }

    fn seg_at(&self, s: f64) -> usize {
        let mut best = 0;
        for (i, sg) in self.segs.iter().enumerate() {
            if sg.len() <= 0.0 {
                continue;
            }
            best = i;
            if s <= self.starts[i] + sg.len() {
                break;
            }
        }
        best
    }

    pub fn at(&self, s: f64) -> Station {
        let s = self.norm_s(s);
        let i = self.seg_at(s);
        let l = s - self.starts[i];
        match self.segs[i] {
            Seg::Line { p0, p1, len, side } => {
                let u = if len > 0.0 {
                    (l / len).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let d = sub(p1, p0);
                let t = if len > 0.0 {
                    [d[0] / len, d[1] / len]
                } else {
                    [1.0, 0.0]
                };
                Station {
                    p: [p0[0] + d[0] * u, p0[1] + d[1] * u],
                    t,
                    n: [side * t[1], -side * t[0]],
                }
            }
            Seg::Arc {
                c,
                r,
                a0,
                sweep,
                len,
            } => {
                let a = a0
                    + if len > 0.0 {
                        sweep * (l / len).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                let (sn, cs) = a.sin_cos();
                let side = sweep.signum();
                Station {
                    p: [c[0] + r * cs, c[1] + r * sn],
                    t: [-side * sn, side * cs],
                    n: [cs, sn],
                }
            }
        }
    }

    /// The arc length of the point on the path nearest `p`.
    pub fn closest(&self, p: P2) -> f64 {
        let mut best = (f64::INFINITY, 0.0);
        for (i, sg) in self.segs.iter().enumerate() {
            let len = sg.len();
            if len <= 0.0 {
                continue;
            }
            let (u, q) = match *sg {
                Seg::Line { p0, p1, .. } => {
                    let d = sub(p1, p0);
                    let u = ((p[0] - p0[0]) * d[0] + (p[1] - p0[1]) * d[1]) / (len * len);
                    let u = u.clamp(0.0, 1.0);
                    (u, [p0[0] + d[0] * u, p0[1] + d[1] * u])
                }
                Seg::Arc {
                    c, r, a0, sweep, ..
                } => {
                    let side = sweep.signum();
                    let rel = (side * (ang(sub(p, c)) - a0)).rem_euclid(TAU);
                    let at = |u: f64| {
                        let a = a0 + sweep * u;
                        [c[0] + r * a.cos(), c[1] + r * a.sin()]
                    };
                    let u = if rel <= sweep.abs() {
                        rel / sweep.abs()
                    } else if norm(sub(p, at(0.0))) <= norm(sub(p, at(1.0))) {
                        0.0
                    } else {
                        1.0
                    };
                    (u, at(u))
                }
            };
            let d = norm(sub(p, q));
            if d < best.0 - 1e-12 {
                best = (d, self.starts[i] + u * len);
            }
        }
        best.1
    }
}

/// Whole links for a chain `length` long: ceil(length / pitch), and even on a
/// closed loop, because standard roller chain alternates inner and outer
/// links (an odd count needs a half link).
pub fn link_count(length: f64, pitch: f64, closed: bool) -> u32 {
    if pitch <= 0.0 || length <= 0.0 {
        return 0;
    }
    // A hair of tolerance: 1257.3 / 12.7 is 99 links, not 99.000000001.
    let n = (length / pitch - 1e-7).ceil().max(1.0) as u32;
    if closed && n % 2 == 1 {
        n + 1
    } else {
        n
    }
}

/// True when no circle's wrap angle jumped across the 0/2π seam between two poses.
fn wraps_continuous(a: &Path2, b: &Path2) -> bool {
    a.wraps
        .iter()
        .zip(&b.wraps)
        .all(|(wa, wb)| (wb - wa).abs() < std::f64::consts::PI)
}

/// How far circle `idx` must move along `dir` (unit) for the path to be
/// `target` long; None when no move up to `limit` reaches it.
pub fn take_up(
    circles: &[Circle],
    closed: bool,
    idx: usize,
    dir: P2,
    target: f64,
    limit: f64,
) -> Option<f64> {
    let path_at = |d: f64| {
        let mut cs = circles.to_vec();
        cs[idx].c = [cs[idx].c[0] + dir[0] * d, cs[idx].c[1] + dir[1] * d];
        build(&cs, closed).ok()
    };
    let p0 = path_at(0.0)?;
    let f0 = p0.length - target;
    if f0.abs() < 1e-9 {
        return Some(0.0);
    }
    if limit <= 0.0 || !limit.is_finite() {
        return None;
    }

    let search = |sgn: f64| -> Option<f64> {
        let mut lo = 0.0;
        let mut p_lo = p0.clone();
        let mut hi = 0.0;
        let mut p_hi: Option<Path2> = None;
        let mut step = f0.abs().max(1e-3).min(limit);
        let mut hit_wall = false;
        for _ in 0..200 {
            if lo >= limit - 1e-12 {
                return None;
            }
            let cand = (lo + step).min(limit);
            let mid = 0.5 * (lo + cand);
            let ok = match (path_at(sgn * mid), path_at(sgn * cand)) {
                (Some(pm), Some(pc))
                    if wraps_continuous(&p_lo, &pm) && wraps_continuous(&pm, &pc) =>
                {
                    Some(pc)
                }
                _ => None,
            };
            match ok {
                Some(pc) if (pc.length - target) * f0 <= 0.0 => {
                    hi = cand;
                    p_hi = Some(pc);
                    break;
                }
                Some(pc) => {
                    lo = cand;
                    p_lo = pc;
                    if !hit_wall {
                        step = (step * 2.0).min(limit);
                    }
                }
                None => {
                    hit_wall = true;
                    step *= 0.5;
                    if step < 1e-6 {
                        return None;
                    }
                }
            }
        }
        let mut p_hi = p_hi?;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            let pm = path_at(sgn * mid)?;
            if !wraps_continuous(&p_lo, &pm) || !wraps_continuous(&pm, &p_hi) {
                return None;
            }
            if (pm.length - target) * f0 > 0.0 {
                lo = mid;
                p_lo = pm;
            } else {
                hi = mid;
                p_hi = pm;
            }
        }
        let ans = 0.5 * (lo + hi);
        let pa = path_at(sgn * ans)?;
        if !wraps_continuous(&p_lo, &pa) || !wraps_continuous(&pa, &p_hi) {
            return None;
        }
        if (pa.length - target).abs() > 1e-5 * target.abs().max(1.0) {
            return None;
        }
        Some(sgn * ans)
    };

    // Determine empirically which travel sign moves smoothly toward `target`
    // without crossing a 0°/360° wrap discontinuity (backside tensioners lengthen
    // inward rather than outward).
    let eps = (limit * 0.25).clamp(1e-7_f64.min(limit), 1e-3);
    let probe = |sgn: f64| -> Option<f64> {
        let p = path_at(sgn * eps)?;
        wraps_continuous(&p0, &p).then_some(p.length - p0.length)
    };
    let dp_pos = probe(1.0);
    let dp_neg = probe(-1.0);
    let pos_helps = dp_pos.is_some_and(|dl| dl * f0 < -1e-12);
    let neg_helps = dp_neg.is_some_and(|dl| dl * f0 < -1e-12);
    let order = match (pos_helps, neg_helps) {
        (true, false) => [1.0, -1.0],
        (false, true) => [-1.0, 1.0],
        (true, true) => {
            if dp_neg.unwrap().abs() > dp_pos.unwrap().abs() {
                [-1.0, 1.0]
            } else {
                [1.0, -1.0]
            }
        }
        (false, false) => match (dp_pos.is_some(), dp_neg.is_some()) {
            (true, false) => [1.0, -1.0],
            (false, true) => [-1.0, 1.0],
            _ => {
                let s = if f0 < 0.0 { 1.0 } else { -1.0 };
                [s, -s]
            }
        },
    };
    for sgn in order {
        if let Some(d) = search(sgn) {
            return Some(d);
        }
    }
    None
}

// ------------------------------------------------------------------ in the assembly

/// The path plane: origin, in-plane axes u, v and normal n (u × v = n).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Plane {
    pub o: P3,
    pub u: P3,
    pub v: P3,
    pub n: P3,
}

fn dot3(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross3(a: P3, b: P3) -> P3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn unit3(a: P3) -> Option<P3> {
    let l = dot3(a, a).sqrt();
    (l > 1e-12 && l.is_finite()).then(|| [a[0] / l, a[1] / l, a[2] / l])
}
fn apply(t: &Transform, p: P3) -> P3 {
    [
        t[0] * p[0] + t[1] * p[1] + t[2] * p[2] + t[3],
        t[4] * p[0] + t[5] * p[1] + t[6] * p[2] + t[7],
        t[8] * p[0] + t[9] * p[1] + t[10] * p[2] + t[11],
    ]
}

impl Plane {
    pub fn to2(&self, p: P3) -> P2 {
        let d = [p[0] - self.o[0], p[1] - self.o[1], p[2] - self.o[2]];
        [dot3(d, self.u), dot3(d, self.v)]
    }
    pub fn to3(&self, p: P2) -> P3 {
        [0, 1, 2].map(|k| self.o[k] + self.u[k] * p[0] + self.v[k] * p[1])
    }
    pub fn dir3(&self, d: P2) -> P3 {
        [0, 1, 2].map(|k| self.u[k] * d[0] + self.v[k] * d[1])
    }
    pub fn dir2(&self, d: P3) -> P2 {
        [dot3(d, self.u), dot3(d, self.v)]
    }
}

/// A path drive resolved at one pose.
#[derive(Debug, Clone, PartialEq)]
pub struct Resolved {
    pub plane: Plane,
    pub circles: Vec<Circle>,
    /// The node each circle belongs to (a rail has two).
    pub owner: Vec<usize>,
    /// Effective radius per node (pitch radius, or rim + half the belt).
    pub radius: Vec<f64>,
    /// Per node: σ, the side it is on.
    pub side: Vec<f64>,
    /// The route as placed, before the tensioner moves.
    pub path_length: f64,
    /// The route with the tensioner moved to take up the slack.
    pub path: Path2,
    /// Chains: whole links (even when closed).
    pub links: Option<u32>,
    /// Chain length minus the route as placed (mm, ≥ 0).
    pub slack: f64,
    /// How far the tensioner moved to take the slack up (mm).
    pub tensioner_travel: f64,
    /// The tensioner's move as a world vector (mm); zero when it did not move.
    pub tensioner_shift: P3,
    pub warnings: Vec<String>,
}

/// The effective radius of node `i`: pitch radius teeth·pitch/2π for a chain
/// sprocket, the rim plus half the belt thickness for a belt.
pub fn node_radius(d: &PathDrive, i: usize) -> f64 {
    let n = &d.nodes[i];
    match (d.kind, n.teeth) {
        (PathDriveKind::Chain, Some(t)) if t > 0 => t as f64 * d.pitch / TAU,
        (PathDriveKind::Chain, _) => n.radius.max(0.0),
        (PathDriveKind::Belt, _) => n.radius.max(0.0) + d.thickness.max(0.0) / 2.0,
    }
}

/// Resolve a drive at the instance poses `pose(id)`; `name(id)` names nodes in messages.
pub fn resolve(
    d: &PathDrive,
    pose: &dyn Fn(&str) -> Option<Transform>,
    name: &dyn Fn(usize) -> String,
) -> Result<Resolved, String> {
    if d.nodes.len() < 2 && !(d.nodes.len() == 1 && d.nodes[0].kind == PathNodeKind::Rail) {
        return Err("a path needs at least two nodes".into());
    }
    let mut world: Vec<(P3, Option<P3>)> = Vec::with_capacity(d.nodes.len());
    for (i, n) in d.nodes.iter().enumerate() {
        let t =
            match &n.instance {
                Some(id) => Some(pose(id).ok_or_else(|| {
                    format!("{}: its part `{id}` is not in the assembly", name(i))
                })?),
                None => None,
            };
        let w = |p: P3| t.as_ref().map(|t| apply(t, p)).unwrap_or(p);
        world.push((w(n.center), n.end.map(w)));
    }
    let first_z = d.nodes[0]
        .instance
        .as_ref()
        .and_then(|id| pose(id))
        .map(|t| [t[2], t[6], t[10]]);
    let nrm = d
        .normal
        .and_then(unit3)
        .or_else(|| first_z.and_then(unit3))
        .unwrap_or([0.0, 0.0, 1.0]);
    let o = world[0].0;
    let off = |p: P3| {
        let dd = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
        let k = dot3(dd, nrm);
        [dd[0] - nrm[0] * k, dd[1] - nrm[1] * k, dd[2] - nrm[2] * k]
    };
    let towards = world
        .iter()
        .flat_map(|(c, e)| std::iter::once(*c).chain(*e))
        .map(off)
        .find(|v| dot3(*v, *v) > 1e-12);
    let u = towards.and_then(unit3).unwrap_or_else(|| {
        let a = if nrm[0].abs() < 0.9 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        unit3(cross3(a, nrm)).expect("not parallel")
    });
    let plane = Plane {
        o,
        u,
        v: cross3(nrm, u),
        n: nrm,
    };
    // One circle per node, two per rail.
    let mut centres = Vec::new();
    let mut owner = Vec::new();
    for (i, (c, e)) in world.iter().enumerate() {
        centres.push(plane.to2(*c));
        owner.push(i);
        if d.nodes[i].kind == PathNodeKind::Rail {
            if let Some(e) = e {
                centres.push(plane.to2(*e));
                owner.push(i);
            }
        }
    }
    let outside = orientation(&centres);
    let radius: Vec<f64> = (0..d.nodes.len()).map(|i| node_radius(d, i)).collect();
    let side: Vec<f64> = d
        .nodes
        .iter()
        .map(|n| match n.side {
            Some(WrapSide::Left) => 1.0,
            Some(WrapSide::Right) => -1.0,
            None => outside,
        })
        .collect();
    let mut circles: Vec<Circle> = centres
        .iter()
        .zip(&owner)
        .map(|(c, &i)| Circle {
            c: *c,
            r: radius[i],
            side: side[i],
        })
        .collect();
    let placed = build(&circles, d.closed).map_err(|e| match e {
        PathError::TooFew => "a path needs at least two nodes".to_string(),
        PathError::Overlap(a, b) => format!(
            "{} and {} overlap: no straight run joins them",
            name(owner[a]),
            name(owner[b])
        ),
    })?;
    let path_length = placed.length;
    let mut warnings = Vec::new();
    let (mut links, mut slack, mut travel, mut path) = (None, 0.0, 0.0, placed);
    let mut shift = [0.0; 3];
    if d.kind == PathDriveKind::Chain {
        let nl = link_count(path_length, d.pitch, d.closed);
        links = Some(nl);
        let chain = nl as f64 * d.pitch;
        slack = chain - path_length;
        let tens = d
            .tensioner
            .as_ref()
            .and_then(|t| d.nodes.iter().position(|n| &n.id == t));
        match tens {
            Some(ti) if slack > 1e-9 => {
                let ci = owner.iter().position(|&o| o == ti).expect("every node has a circle");
                let m = circles.len();
                let explicit_travel = d.nodes[ti]
                    .travel
                    .and_then(unit3)
                    .map(|t| plane.dir2(t))
                    .filter(|t| norm(*t) > 1e-9)
                    .map(|t| [t[0] / norm(t), t[1] / norm(t)]);
                let dir = explicit_travel.unwrap_or_else(|| {
                    let (a, b) = (circles[(ci + m - 1) % m].c, circles[(ci + 1) % m].c);
                    let away = sub(circles[ci].c, [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0]);
                    if norm(away) > 1e-9 {
                        [away[0] / norm(away), away[1] / norm(away)]
                    } else {
                        let perp = left(sub(b, a));
                        if norm(perp) > 1e-9 {
                            [perp[0] / norm(perp), perp[1] / norm(perp)]
                        } else {
                            [0.0, 1.0]
                        }
                    }
                });
                match take_up(&circles, d.closed, ci, dir, chain, 10.0 * chain.max(1.0)) {
                    Some(delta) => {
                        travel = if explicit_travel.is_some() {
                            delta
                        } else {
                            delta.abs()
                        };
                        shift = plane.dir3([dir[0] * delta, dir[1] * delta]);
                        circles[ci].c = [circles[ci].c[0] + dir[0] * delta, circles[ci].c[1] + dir[1] * delta];
                        path = build(&circles, d.closed).map_err(|_| format!("{} cannot take up the slack", name(ti)))?;
                    }
                    None => warnings.push(format!("{} cannot move far enough to take up {:.1} mm of slack.", name(ti), slack)),
                }
            }
            Some(_) => {}
            None if slack > d.pitch / 2.0 => warnings.push(format!(
                "{nl} links are {slack:.1} mm longer than the path, with no tensioner to take it up: add one or move a sprocket."
            )),
            None => {}
        }
    }
    // Wrap per node; a rail's two ends together.
    let driver = driver_index(d);
    for (i, n) in d.nodes.iter().enumerate() {
        let wrap: f64 = owner
            .iter()
            .zip(&path.wraps)
            .filter(|(o, _)| **o == i)
            .map(|(_, w)| *w)
            .sum::<f64>()
            .to_degrees();
        let ends = !d.closed && (i == 0 || i + 1 == d.nodes.len());
        if ends
            || matches!(
                n.kind,
                PathNodeKind::Idler | PathNodeKind::Tensioner | PathNodeKind::Rail
            )
        {
            continue;
        }
        let what = if d.kind == PathDriveKind::Chain {
            "chain"
        } else {
            "belt"
        };
        if Some(i) == driver && wrap < MIN_WRAP_DRIVER_DEG {
            warnings.push(format!(
                "{} (driving) has {wrap:.0}° of wrap, under the {MIN_WRAP_DRIVER_DEG:.0}° a driving pulley needs: the {what} may slip. Add an idler to wrap it further.",
                name(i)
            ));
        } else if Some(i) != driver && wrap < MIN_WRAP_DRIVEN_DEG {
            warnings.push(format!("{} has {wrap:.0}° of wrap, under {MIN_WRAP_DRIVEN_DEG:.0}°: too little {what} carries it.", name(i)));
        }
    }
    Ok(Resolved {
        plane,
        circles,
        owner,
        radius,
        side,
        path_length,
        path,
        links,
        slack,
        tensioner_travel: travel,
        tensioner_shift: shift,
        warnings,
    })
}

/// The driving node: `driver`, else the first node with a joint.
pub fn driver_index(d: &PathDrive) -> Option<usize> {
    d.driver
        .as_ref()
        .and_then(|id| d.nodes.iter().position(|n| &n.id == id))
        .or_else(|| d.nodes.iter().position(|n| n.mate.is_some()))
}

impl Resolved {
    /// Wrap of node `i` in degrees (a rail's two ends together).
    pub fn wrap_deg(&self, i: usize) -> f64 {
        self.owner
            .iter()
            .zip(&self.path.wraps)
            .filter(|(o, _)| **o == i)
            .map(|(_, w)| *w)
            .sum::<f64>()
            .to_degrees()
    }

    /// The path frame at `s` (row-major): x along the travel, y outward, z = x × y, at the path point.
    pub fn frame(&self, s: f64) -> Transform {
        let st = self.path.at(s);
        let x = self.plane.dir3(st.t);
        let y = self.plane.dir3(st.n);
        let z = cross3(x, y);
        let o = self.plane.to3(st.p);
        [
            x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0.0, 0.0, 0.0,
            1.0,
        ]
    }

    /// Where on the path the point `p` (world) is nearest.
    pub fn closest(&self, p: P3) -> f64 {
        self.path.closest(self.plane.to2(p))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{PathDrive, PathNode};
    use std::f64::consts::PI;

    fn c(x: f64, y: f64, r: f64) -> Circle {
        Circle {
            c: [x, y],
            r,
            side: 1.0,
        }
    }

    #[test]
    fn two_equal_pulleys_are_a_stadium() {
        let p = build(&[c(0.0, 0.0, 10.0), c(100.0, 0.0, 10.0)], true).unwrap();
        assert!(
            (p.length - (200.0 + TAU * 10.0)).abs() < 1e-9,
            "{}",
            p.length
        );
        assert!((p.wraps[0] - PI).abs() < 1e-9 && (p.wraps[1] - PI).abs() < 1e-9);
        // s = 0 leaves pulley 0 along its bottom, heading +x; the outward normal points down.
        let st = p.at(0.0);
        assert!(
            (st.p[0]).abs() < 1e-9
                && (st.p[1] + 10.0).abs() < 1e-9
                && (st.t[0] - 1.0).abs() < 1e-12
                && (st.n[1] + 1.0).abs() < 1e-12,
            "{st:?}"
        );
        // Half way round is the top run, heading −x, outward up.
        let st = p.at(p.length / 2.0);
        assert!(
            (st.p[1] - 10.0).abs() < 1e-9
                && (st.t[0] + 1.0).abs() < 1e-12
                && (st.n[1] - 1.0).abs() < 1e-12,
            "{st:?}"
        );
        // The nearest point round-trips.
        for s in [3.0, 50.0, 110.0, 150.0, 240.0] {
            let q = p.at(s);
            let out = [q.p[0] + q.n[0] * 4.0, q.p[1] + q.n[1] * 4.0];
            assert!((p.closest(out) - s).abs() < 1e-6, "{s}");
        }
    }

    #[test]
    fn unequal_pulleys_match_the_open_belt_formula() {
        let (r1, r2, cd): (f64, f64, f64) = (10.0, 30.0, 120.0);
        let p = build(&[c(0.0, 0.0, r1), c(cd, 0.0, r2)], true).unwrap();
        let a = ((r2 - r1) / cd).asin();
        let want = 2.0 * cd * a.cos() + PI * (r1 + r2) + 2.0 * a * (r2 - r1);
        assert!((p.length - want).abs() < 1e-9, "{} vs {want}", p.length);
        // The big pulley wraps more than half a turn, the small one less.
        assert!(
            (p.wraps[0] - (PI - 2.0 * a)).abs() < 1e-9
                && (p.wraps[1] - (PI + 2.0 * a)).abs() < 1e-9
        );
        // Clockwise order puts the nodes on the right: same length.
        let cw = build(
            &[
                Circle {
                    side: -1.0,
                    ..c(0.0, 0.0, r1)
                },
                Circle {
                    side: -1.0,
                    ..c(cd, 0.0, r2)
                },
            ],
            true,
        )
        .unwrap();
        assert!((cw.length - want).abs() < 1e-9);
    }

    #[test]
    fn open_paths_and_crossed_wraps() {
        let p = build(
            &[c(0.0, 0.0, 10.0), c(100.0, 0.0, 10.0), c(200.0, 0.0, 10.0)],
            false,
        )
        .unwrap();
        // Bottom tangents straight across: no wrap on the middle node, none at the ends.
        assert!((p.length - 200.0).abs() < 1e-9, "{}", p.length);
        assert_eq!(p.wraps, vec![0.0, 0.0, 0.0]);
        // A node on the other side makes an S: the crossed tangents are longer.
        let s = build(
            &[
                c(0.0, 0.0, 10.0),
                Circle {
                    side: -1.0,
                    ..c(100.0, 0.0, 10.0)
                },
                c(200.0, 0.0, 10.0),
            ],
            false,
        )
        .unwrap();
        let crossed = 2.0 * (100.0f64 * 100.0 - 20.0 * 20.0).sqrt() + 10.0 * s.wraps[1];
        assert!(
            s.wraps[1] > 0.0 && (s.length - crossed).abs() < 1e-9,
            "{s:?}"
        );
        assert!(matches!(
            build(
                &[
                    c(0.0, 0.0, 10.0),
                    Circle {
                        side: -1.0,
                        ..c(15.0, 0.0, 10.0)
                    }
                ],
                true
            ),
            Err(PathError::Overlap(0, 1))
        ));
    }

    #[test]
    fn links_round_up_to_even() {
        assert_eq!(link_count(1270.0, 12.7, true), 100);
        assert_eq!(link_count(1270.1, 12.7, true), 102);
        assert_eq!(link_count(1257.3, 12.7, true), 100, "99 → 100");
        assert_eq!(link_count(1257.3, 12.7, false), 99);
    }

    fn node(
        id: &str,
        kind: PathNodeKind,
        x: f64,
        y: f64,
        teeth: Option<u32>,
        radius: f64,
    ) -> PathNode {
        PathNode {
            id: id.into(),
            kind,
            instance: None,
            mate: Some(format!("m{id}")),
            center: [x, y, 0.0],
            end: None,
            radius,
            teeth,
            side: None,
            travel: None,
        }
    }

    fn drive(kind: PathDriveKind, nodes: Vec<PathNode>) -> PathDrive {
        PathDrive {
            id: "p".into(),
            name: "P".into(),
            kind,
            closed: true,
            nodes,
            pitch: 12.7,
            width: 20.0,
            thickness: 2.0,
            cleats: None,
            tread: None,
            tensioner: None,
            driver: None,
            phase: 0.0,
            attached: vec![],
            normal: None,
            suppressed: false,
        }
    }

    #[test]
    fn chain_tensioner_closes_whole_links() {
        let mut d = drive(
            PathDriveKind::Chain,
            vec![
                node("ring", PathNodeKind::Sprocket, 0.0, 0.0, Some(44), 0.0),
                node("cog", PathNodeKind::Sprocket, 400.0, 0.0, Some(11), 0.0),
                PathNode {
                    mate: None,
                    ..node("jockey", PathNodeKind::Tensioner, 300.0, -60.0, None, 15.0)
                },
            ],
        );
        d.tensioner = Some("jockey".into());
        let r = resolve(&d, &|_| None, &|i| format!("node {i}")).unwrap();
        // Pitch radius = teeth · pitch / 2π.
        assert!(
            (r.radius[0] - 44.0 * 12.7 / TAU).abs() < 1e-12
                && (r.radius[1] - 11.0 * 12.7 / TAU).abs() < 1e-12
        );
        let n = r.links.unwrap();
        assert_eq!(n % 2, 0);
        assert_eq!(n, link_count(r.path_length, 12.7, true));
        assert!(r.slack >= 0.0 && r.slack < 2.0 * 12.7, "{}", r.slack);
        assert!(
            (r.path.length - n as f64 * 12.7).abs() < 1e-6,
            "the tensioner closes the loop at {} links: {}",
            n,
            r.path.length
        );
        assert!(r.tensioner_travel > 0.0);
    }

    #[test]
    fn a_rail_is_a_straight_run() {
        let rr = 44.0 * 12.7 / TAU;
        let rail = PathNode {
            mate: None,
            end: Some([100.0, rr, 0.0]),
            ..node("r", PathNodeKind::Rail, 300.0, rr, None, 0.0)
        };
        let d = drive(
            PathDriveKind::Chain,
            vec![
                node("a", PathNodeKind::Sprocket, 0.0, 0.0, Some(44), 0.0),
                node("b", PathNodeKind::Sprocket, 400.0, 0.0, Some(44), 0.0),
                rail,
            ],
        );
        // On the top run's tangent: the stadium's length, no wrap at the rail.
        let r = resolve(&d, &|_| None, &|i| format!("n{i}")).unwrap();
        assert!(
            (r.path_length - (800.0 + TAU * rr)).abs() < 1e-9,
            "{}",
            r.path_length
        );
        assert!(r.wrap_deg(2).abs() < 1e-9);
        assert_eq!(
            r.owner,
            vec![0, 1, 2, 2],
            "a rail is two circles of one node"
        );
    }

    #[test]
    fn wrap_warning_names_the_driving_pulley() {
        // A small driver far from a big pulley, with an idler pinching its wrap down.
        let mut d = drive(
            PathDriveKind::Belt,
            vec![
                node("a", PathNodeKind::Pulley, 0.0, 0.0, None, 10.0),
                PathNode {
                    mate: None,
                    ..node("i", PathNodeKind::Idler, 0.0, -60.0, None, 5.0)
                },
                node("b", PathNodeKind::Pulley, 300.0, 0.0, None, 40.0),
            ],
        );
        let names = |i: usize| ["Motor pulley", "Idler", "Drum"][i].to_string();
        let r = resolve(&d, &|_| None, &names).unwrap();
        let w = r.wrap_deg(0);
        assert!(w < MIN_WRAP_DRIVER_DEG, "{w}");
        assert!(
            r.warnings.iter().any(
                |m| m.starts_with("Motor pulley (driving) has") && m.contains("under the 120°")
            ),
            "{:?}",
            r.warnings
        );
        // Two plain pulleys: half a turn each, no warning.
        d.nodes.remove(1);
        let r = resolve(&d, &|_| None, &names).unwrap();
        assert!(r.warnings.is_empty(), "{:?}", r.warnings);
        // A belt's centre line runs half its thickness off the rim.
        assert!((r.radius[0] - 11.0).abs() < 1e-12);
    }

    #[test]
    fn backside_chain_tensioner_takes_up_slack_smoothly() {
        // Backside tensioner sits below the bottom chain run and pushes inward (+y)
        // with side opposite the loop orientation; default `away` points -y.
        let mut d = drive(
            PathDriveKind::Chain,
            vec![
                node("ring", PathNodeKind::Sprocket, 0.0, 0.0, Some(44), 0.0),
                node("cog", PathNodeKind::Sprocket, 400.0, 0.0, Some(11), 0.0),
                PathNode {
                    mate: None,
                    side: Some(WrapSide::Left),
                    ..node("jockey", PathNodeKind::Tensioner, 200.0, -55.0, None, 15.0)
                },
            ],
        );
        d.tensioner = Some("jockey".into());
        let r = resolve(&d, &|_| None, &|i| format!("node {i}")).unwrap();
        let n = r.links.unwrap();
        let target = n as f64 * 12.7;
        assert!(
            (r.path.length - target).abs() < 1e-5,
            "backside tensioner closes loop: {} vs {target}",
            r.path.length
        );
        // Must have moved inward (+y), not outward onto a 360° wrap cliff.
        assert!(r.tensioner_shift[1] > 0.0, "shift={:?}", r.tensioner_shift);
        assert!(r.tensioner_travel > 0.0, "travel={}", r.tensioner_travel);
        assert!(
            r.wrap_deg(2) < 180.0,
            "tensioner wrap should remain smooth, not ~360°: {}",
            r.wrap_deg(2)
        );
    }
}
