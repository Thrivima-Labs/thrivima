//! Closed-region (profile) detection for sketches.
//!
//! Non-construction lines, arcs and circles form a planar arrangement. We
//! split every curve at all intersections, prune dangling edges, trace the
//! faces of the arrangement with a half-edge walk, and nest connected
//! components so an inner loop becomes a hole of the smallest face around it.
//! Each region boundary remembers which sketch entity every segment came
//! from, so extruded side faces can be named after their source entity.
//!
//! Lines, circles and arcs meet in closed form; a line meets an ellipse in
//! closed form too. Every other pair with an ellipse or a spline is found on
//! sampled polylines and refined with Newton's method on both curves.

use crate::curve::{self, BSpline};
use crate::{Entity, Sketch};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::TAU;

const EPS: f64 = 1e-9;
/// Curves that miss or overlap by less than this (sketch units) touch at a single point. A
/// solved tangency is off by ~1e-12: a hair's miss left no vertex at the contact (the touching
/// circle became a hole whose boundary met the outline), and a hair's overlap gave two vertices
/// ~1e-5 apart with a sliver face between them. Well under the 1e-7 vertex merge distance.
const TOUCH: f64 = 1e-8;
/// An open curve's end this close (sketch units) to another curve, or to another curve's end,
/// joins it there. Typed coordinates are rounded (3 decimals: up to 5e-4 per coordinate, and
/// both curves' ends are typed), and a solve leaves a hair more: a line typed to end on an edge
/// missed it by ~1e-4, did not split the region, and nothing said why (2D-44, 3D-15).
const SNAP: f64 = 2e-3;
/// Crossings of two curves this close to where one ends on the other are that joint seen again:
/// a nearly tangent end crosses back within 2·r·(angle error) of it, and left a sliver.
const NEAR: f64 = 10.0 * SNAP;
/// How far along the curves leaving a vertex their order around it is read (sketch units): far
/// enough that a joined, nearly tangent end is seen on the side it really runs on.
const PROBE: f64 = 1.0;
/// Faces smaller than this (sketch units²) are seams between touching curves, not regions.
const SLIVER: f64 = 1e-6;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Seg {
    Line {
        a: [f64; 2],
        b: [f64; 2],
        entity: String,
    },
    /// Arc from `a` to `b` around `center`; `ccw` gives the direction of travel.
    Arc {
        a: [f64; 2],
        b: [f64; 2],
        center: [f64; 2],
        r: f64,
        ccw: bool,
        entity: String,
    },
    /// Piece of the ellipse (`center`, `major` vector, `ratio`, see
    /// `curve`) from `a` to `b`; `ccw` gives the direction of travel.
    Ellipse {
        a: [f64; 2],
        b: [f64; 2],
        center: [f64; 2],
        major: [f64; 2],
        ratio: f64,
        ccw: bool,
        entity: String,
    },
    /// Piece of a B-spline from parameter `u0` (at `a`) to `u1` (at `b`);
    /// `u1 < u0` runs against the curve.
    Spline {
        a: [f64; 2],
        b: [f64; 2],
        degree: usize,
        poles: Vec<[f64; 2]>,
        knots: Vec<f64>,
        u0: f64,
        u1: f64,
        entity: String,
    },
}

impl Seg {
    pub fn start(&self) -> [f64; 2] {
        match self {
            Seg::Line { a, .. }
            | Seg::Arc { a, .. }
            | Seg::Ellipse { a, .. }
            | Seg::Spline { a, .. } => *a,
        }
    }
    pub fn end(&self) -> [f64; 2] {
        match self {
            Seg::Line { b, .. }
            | Seg::Arc { b, .. }
            | Seg::Ellipse { b, .. }
            | Seg::Spline { b, .. } => *b,
        }
    }
    pub fn entity(&self) -> &str {
        match self {
            Seg::Line { entity, .. }
            | Seg::Arc { entity, .. }
            | Seg::Ellipse { entity, .. }
            | Seg::Spline { entity, .. } => entity,
        }
    }
    /// The eccentric angles an ellipse piece runs between, in its direction of travel.
    fn ellipse_span(&self) -> Option<(f64, f64)> {
        let Seg::Ellipse {
            a,
            b,
            center,
            major,
            ratio,
            ccw,
            ..
        } = self
        else {
            return None;
        };
        let t0 = curve::ellipse_param(*center, *major, *ratio, *a);
        let t1 = curve::ellipse_param(*center, *major, *ratio, *b);
        let mut d = t1 - t0;
        if *ccw {
            while d <= EPS {
                d += TAU;
            }
        } else {
            while d >= -EPS {
                d -= TAU;
            }
        }
        Some((t0, t0 + d))
    }
    /// Point, first and second derivative at `s` ∈ [0, 1] along the travel
    /// direction (ellipse and spline pieces).
    fn eval(&self, s: f64) -> ([f64; 2], [f64; 2], [f64; 2]) {
        match self {
            Seg::Ellipse {
                center,
                major,
                ratio,
                ..
            } => {
                let (t0, t1) = self.ellipse_span().unwrap_or((0.0, TAU));
                let sw = t1 - t0;
                let t = t0 + sw * s;
                let d1 = curve::ellipse_deriv(*major, *ratio, t);
                let d2 = curve::ellipse_deriv2(*major, *ratio, t);
                (
                    curve::ellipse_point(*center, *major, *ratio, t),
                    [d1[0] * sw, d1[1] * sw],
                    [d2[0] * sw * sw, d2[1] * sw * sw],
                )
            }
            Seg::Spline {
                degree,
                poles,
                knots,
                u0,
                u1,
                ..
            } => {
                let bs = BSpline {
                    degree: *degree,
                    poles: poles.clone(),
                    knots: knots.clone(),
                };
                let du = u1 - u0;
                let d = bs.derivs(u0 + du * s, 2);
                (
                    d[0],
                    [d[1][0] * du, d[1][1] * du],
                    [d[2][0] * du * du, d[2][1] * du * du],
                )
            }
            // Lines and arcs are never evaluated this way (their callers work in closed form).
            Seg::Line { a, .. } | Seg::Arc { a, .. } => (*a, [0.0; 2], [0.0; 2]),
        }
    }
    /// Sweep angle (signed, radians) of an arc, in its travel direction.
    fn sweep(&self) -> f64 {
        match self {
            Seg::Line { .. } | Seg::Ellipse { .. } | Seg::Spline { .. } => 0.0,
            Seg::Arc {
                a, b, center, ccw, ..
            } => {
                let a0 = (a[1] - center[1]).atan2(a[0] - center[0]);
                let a1 = (b[1] - center[1]).atan2(b[0] - center[0]);
                let mut d = a1 - a0;
                if *ccw {
                    while d <= EPS {
                        d += TAU;
                    }
                } else {
                    while d >= -EPS {
                        d -= TAU;
                    }
                }
                d
            }
        }
    }
    /// Points along the segment (inclusive of start, exclusive of end).
    fn sample(&self, out: &mut Vec<[f64; 2]>) {
        match self {
            Seg::Line { a, .. } => out.push(*a),
            Seg::Arc { a, center, r, .. } => {
                let a0 = (a[1] - center[1]).atan2(a[0] - center[0]);
                let sw = self.sweep();
                let n = ((sw.abs() / TAU) * 64.0).ceil().max(2.0) as usize;
                for k in 0..n {
                    let t = a0 + sw * k as f64 / n as f64;
                    out.push([center[0] + r * t.cos(), center[1] + r * t.sin()]);
                }
            }
            Seg::Ellipse { .. } => {
                let (t0, t1) = self.ellipse_span().unwrap_or((0.0, TAU));
                let n = (((t1 - t0).abs() / TAU) * 64.0).ceil().max(2.0) as usize;
                for k in 0..n {
                    out.push(self.eval(k as f64 / n as f64).0);
                }
            }
            Seg::Spline { knots, u0, u1, .. } => {
                let (lo, hi) = (u0.min(*u1), u0.max(*u1));
                let spans = knots
                    .windows(2)
                    .filter(|w| w[1] > w[0] && w[1] > lo && w[0] < hi)
                    .count()
                    .max(1);
                let n = (spans * 12).max(2);
                for k in 0..n {
                    out.push(self.eval(k as f64 / n as f64).0);
                }
            }
        }
    }
    fn reversed(&self) -> Seg {
        match self.clone() {
            Seg::Line { a, b, entity } => Seg::Line { a: b, b: a, entity },
            Seg::Arc {
                a,
                b,
                center,
                r,
                ccw,
                entity,
            } => Seg::Arc {
                a: b,
                b: a,
                center,
                r,
                ccw: !ccw,
                entity,
            },
            Seg::Ellipse {
                a,
                b,
                center,
                major,
                ratio,
                ccw,
                entity,
            } => Seg::Ellipse {
                a: b,
                b: a,
                center,
                major,
                ratio,
                ccw: !ccw,
                entity,
            },
            Seg::Spline {
                a,
                b,
                degree,
                poles,
                knots,
                u0,
                u1,
                entity,
            } => Seg::Spline {
                a: b,
                b: a,
                degree,
                poles,
                knots,
                u0: u1,
                u1: u0,
                entity,
            },
        }
    }
    /// Signed curvature at the start (for ordering tangent ties).
    fn curvature(&self) -> f64 {
        match self {
            Seg::Line { .. } => 0.0,
            Seg::Arc { r, ccw, .. } => {
                if *ccw {
                    1.0 / r
                } else {
                    -1.0 / r
                }
            }
            Seg::Ellipse { .. } | Seg::Spline { .. } => {
                let (_, d1, d2) = self.eval(0.0);
                curve::curvature(d1, d2)
            }
        }
    }
    fn length(&self) -> f64 {
        match self {
            Seg::Line { a, b, .. } => dist(*a, *b),
            Seg::Arc { r, .. } => r * self.sweep().abs(),
            // Only to place a probe point: the chord will do.
            _ => dist(self.start(), self.end()),
        }
    }
    /// The point `s` along the segment (ellipse and spline pieces: that share of the parameter).
    fn point_along(&self, s: f64) -> [f64; 2] {
        match self {
            Seg::Line { a, b, .. } => {
                let d = norm2([b[0] - a[0], b[1] - a[1]]);
                [a[0] + d[0] * s, a[1] + d[1] * s]
            }
            Seg::Arc {
                a, center, r, ccw, ..
            } => {
                let t =
                    (a[1] - center[1]).atan2(a[0] - center[0]) + if *ccw { s / r } else { -s / r };
                [center[0] + r * t.cos(), center[1] + r * t.sin()]
            }
            _ => self.eval((s / self.length().max(1e-300)).min(1.0)).0,
        }
    }
    /// The segment with its ends moved to joints. An arc keeps its radius and turns its centre
    /// so both ends lie on it: OCCT builds the edge on the circle through the start and needs
    /// the end vertex on it too.
    fn moved(mut self, na: Option<[f64; 2]>, nb: Option<[f64; 2]>) -> Seg {
        match &mut self {
            Seg::Line { a, b, .. } | Seg::Ellipse { a, b, .. } | Seg::Spline { a, b, .. } => {
                *a = na.unwrap_or(*a);
                *b = nb.unwrap_or(*b);
            }
            Seg::Arc {
                a, b, center, r, ..
            } => {
                *a = na.unwrap_or(*a);
                *b = nb.unwrap_or(*b);
                let m = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
                let h2 = *r * *r - (dist(*a, *b) / 2.0).powi(2);
                if h2 >= 0.0 {
                    // On the side of the chord the centre was on.
                    let n = norm2([a[1] - b[1], b[0] - a[0]]);
                    let h = h2
                        .sqrt()
                        .copysign(n[0] * (center[0] - m[0]) + n[1] * (center[1] - m[1]));
                    *center = [m[0] + n[0] * h, m[1] + n[1] * h];
                }
            }
        }
        self
    }
    /// ∫ (x dy − y dx) / 2 along the segment.
    fn area_term(&self) -> f64 {
        let (a, b) = (self.start(), self.end());
        let chord = (a[0] * b[1] - b[0] * a[1]) / 2.0;
        match self {
            Seg::Line { .. } => chord,
            Seg::Arc { r, .. } => {
                let th = self.sweep();
                chord + r * r / 2.0 * (th - th.sin())
            }
            Seg::Ellipse { .. } => {
                let (t0, t1) = self.ellipse_span().unwrap_or((0.0, TAU));
                let n = (((t1 - t0).abs() / TAU) * 32.0).ceil().max(4.0) as usize;
                let br: Vec<f64> = (1..n).map(|k| k as f64 / n as f64).collect();
                curve::green_area(
                    |t| {
                        let (p, d, _) = self.eval(t);
                        (p, d)
                    },
                    0.0,
                    1.0,
                    &br,
                )
            }
            Seg::Spline { knots, u0, u1, .. } => {
                // Exact per knot span: the integrand is a polynomial there.
                let du = u1 - u0;
                let br: Vec<f64> = if du.abs() < 1e-300 {
                    vec![]
                } else {
                    knots.iter().map(|k| (k - u0) / du).collect()
                };
                curve::green_area(
                    |t| {
                        let (p, d, _) = self.eval(t);
                        (p, d)
                    },
                    0.0,
                    1.0,
                    &br,
                )
            }
        }
    }
}

fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Union-find root, halving the path.
fn root(p: &mut [usize], mut i: usize) -> usize {
    while p[i] != i {
        p[i] = p[p[i]];
        i = p[i];
    }
    i
}

fn norm2(v: [f64; 2]) -> [f64; 2] {
    let n = v[0].hypot(v[1]).max(1e-300);
    [v[0] / n, v[1] / n]
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Loop {
    pub segs: Vec<Seg>,
}

impl Loop {
    pub fn polyline(&self) -> Vec<[f64; 2]> {
        let mut pts = Vec::new();
        for s in &self.segs {
            s.sample(&mut pts);
        }
        pts
    }
    /// Signed area: exact for lines, arcs and splines (Gauss quadrature per
    /// knot span); ellipse pieces are integrated to machine precision.
    pub fn signed_area(&self) -> f64 {
        self.segs.iter().map(Seg::area_term).sum()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Region {
    /// Stable id: sorted entity ids of the outer boundary (+ holes), so the
    /// same region keeps its id while dimensions change.
    pub id: String,
    /// Counter-clockwise outer boundary.
    pub outer: Loop,
    /// Clockwise inner boundaries.
    pub holes: Vec<Loop>,
    pub area: f64,
    /// A point strictly inside the region (for picking).
    pub inside: [f64; 2],
}

fn point_in_polygon(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = poly.len();
    let mut j = n - 1;
    for i in 0..n {
        let (a, b) = (poly[i], poly[j]);
        if (a[1] > pt[1]) != (b[1] > pt[1])
            && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

// ---------------------------------------------------------------- curves

#[derive(Debug, Clone)]
enum Curve {
    Line {
        a: [f64; 2],
        b: [f64; 2],
    },
    /// CCW arc from angle a0 sweeping `sweep` (>0) radians; full circle: sweep = TAU.
    Arc {
        c: [f64; 2],
        r: f64,
        a0: f64,
        sweep: f64,
    },
    /// CCW piece of an ellipse from eccentric angle t0 sweeping `sweep` (>0).
    Ellipse {
        c: [f64; 2],
        major: [f64; 2],
        ratio: f64,
        t0: f64,
        sweep: f64,
    },
    /// A whole spline, parameter = the spline's own (domain [0, 1]).
    Spline(BSpline),
}

impl Curve {
    fn at(&self, t: f64) -> [f64; 2] {
        match self {
            Curve::Line { a, b } => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
            Curve::Arc { c, r, a0, sweep } => {
                let ang = a0 + sweep * t;
                [c[0] + r * ang.cos(), c[1] + r * ang.sin()]
            }
            Curve::Ellipse {
                c,
                major,
                ratio,
                t0,
                sweep,
            } => curve::ellipse_point(*c, *major, *ratio, t0 + sweep * t),
            Curve::Spline(bs) => bs.point(t),
        }
    }
    /// Derivative with respect to the curve parameter.
    fn deriv(&self, t: f64) -> [f64; 2] {
        match self {
            Curve::Line { a, b } => [b[0] - a[0], b[1] - a[1]],
            Curve::Arc { r, a0, sweep, .. } => {
                let ang = a0 + sweep * t;
                [-r * sweep * ang.sin(), r * sweep * ang.cos()]
            }
            Curve::Ellipse {
                major,
                ratio,
                t0,
                sweep,
                ..
            } => {
                let d = curve::ellipse_deriv(*major, *ratio, t0 + sweep * t);
                [d[0] * sweep, d[1] * sweep]
            }
            Curve::Spline(bs) => bs.deriv(t),
        }
    }
    /// Parameter of a point known to lie on the curve.
    fn param(&self, p: [f64; 2]) -> f64 {
        let angular = |ang: f64, a0: f64, sweep: f64| {
            let mut ang = ang - a0;
            while ang < -EPS {
                ang += TAU;
            }
            while ang > TAU + EPS {
                ang -= TAU;
            }
            ang / sweep
        };
        match self {
            Curve::Line { a, b } => {
                let d = [b[0] - a[0], b[1] - a[1]];
                ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1])
                    / (d[0] * d[0] + d[1] * d[1]).max(1e-300)
            }
            Curve::Arc { c, a0, sweep, .. } => {
                angular((p[1] - c[1]).atan2(p[0] - c[0]), *a0, *sweep)
            }
            Curve::Ellipse {
                c,
                major,
                ratio,
                t0,
                sweep,
            } => angular(curve::ellipse_param(*c, *major, *ratio, p), *t0, *sweep),
            Curve::Spline(bs) => bs.closest(p),
        }
    }
    fn piece(&self, t0: f64, t1: f64, entity: &str) -> Seg {
        let (a, b) = (self.at(t0), self.at(t1));
        match self {
            Curve::Line { .. } => Seg::Line {
                a,
                b,
                entity: entity.to_string(),
            },
            Curve::Arc { c, r, .. } => Seg::Arc {
                a,
                b,
                center: *c,
                r: *r,
                ccw: true,
                entity: entity.to_string(),
            },
            Curve::Ellipse {
                c, major, ratio, ..
            } => Seg::Ellipse {
                a,
                b,
                center: *c,
                major: *major,
                ratio: *ratio,
                ccw: true,
                entity: entity.to_string(),
            },
            Curve::Spline(bs) => Seg::Spline {
                a,
                b,
                degree: bs.degree,
                poles: bs.poles.clone(),
                knots: bs.knots.clone(),
                u0: t0,
                u1: t1,
                entity: entity.to_string(),
            },
        }
    }
    fn closed(&self) -> bool {
        match self {
            Curve::Line { .. } => false,
            Curve::Arc { sweep, .. } | Curve::Ellipse { sweep, .. } => *sweep >= TAU - 1e-12,
            Curve::Spline(bs) => {
                let (a, b) = (bs.point(0.0), bs.point(1.0));
                (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9
            }
        }
    }
    fn analytic(&self) -> bool {
        matches!(self, Curve::Line { .. } | Curve::Arc { .. })
    }
    /// Samples (parameter, point), ends included.
    fn samples(&self) -> Vec<(f64, [f64; 2])> {
        let n = match self {
            Curve::Line { .. } => 1,
            Curve::Arc { sweep, .. } | Curve::Ellipse { sweep, .. } => {
                ((sweep / TAU) * 96.0).ceil().max(8.0) as usize
            }
            Curve::Spline(bs) => (bs.breaks().len() * 16).max(16),
        };
        (0..=n)
            .map(|k| {
                let t = k as f64 / n as f64;
                (t, self.at(t))
            })
            .collect()
    }
    /// The point of the curve nearest `p`, as a parameter within [0, 1].
    fn nearest(&self, p: [f64; 2]) -> f64 {
        if let Curve::Spline(bs) = self {
            return bs.closest(p);
        }
        let mut best = (f64::MAX, 0.0);
        for (t, q) in self.samples() {
            let d = (q[0] - p[0]).hypot(q[1] - p[1]);
            if d < best.0 {
                best = (d, t);
            }
        }
        let mut t = best.1;
        for _ in 0..30 {
            let q = self.at(t);
            let d = self.deriv(t);
            let r = [q[0] - p[0], q[1] - p[1]];
            let dd = d[0] * d[0] + d[1] * d[1];
            if dd < 1e-300 {
                break;
            }
            let step = (r[0] * d[0] + r[1] * d[1]) / dd;
            t = (t - step).clamp(0.0, 1.0);
            if step.abs() < 1e-15 {
                break;
            }
        }
        t
    }
    /// The parameter of the point of the curve nearest `p`, and that point.
    fn foot(&self, p: [f64; 2]) -> (f64, [f64; 2]) {
        let t = match self {
            Curve::Line { .. } => self.param(p).clamp(0.0, 1.0),
            _ => self.nearest(p),
        };
        (t, self.at(t))
    }
}

/// Where open curves' ends join: ends of different curves within SNAP of each other become one
/// point, and that point, within SNAP of another curve, moves onto it and cuts it there.
struct Joints {
    /// Where each moved end goes: at 2k (start of curve k) or 2k + 1 (its end).
    ends: Vec<Option<[f64; 2]>>,
    /// Cuts (curve, parameter) where an end joins a curve between its ends.
    cuts: Vec<(usize, f64)>,
    /// (curve, curve, joint): crossings of the two within NEAR of the joint are the joint itself.
    pairs: Vec<(usize, usize, [f64; 2])>,
}

fn joints(curves: &[(String, Curve)]) -> Joints {
    let ends: Vec<(usize, [f64; 2])> = curves
        .iter()
        .enumerate()
        .filter(|(_, (_, c))| !c.closed())
        .flat_map(|(k, (_, c))| [(2 * k, c.at(0.0)), (2 * k + 1, c.at(1.0))])
        .collect();
    let mut up: Vec<usize> = (0..ends.len()).collect();
    for i in 0..ends.len() {
        for j in i + 1..ends.len() {
            if ends[i].0 / 2 != ends[j].0 / 2 && dist(ends[i].1, ends[j].1) < SNAP {
                let (a, b) = (root(&mut up, i), root(&mut up, j));
                up[a] = b;
            }
        }
    }
    let mut groups: Vec<Vec<usize>> = vec![Vec::new(); ends.len()];
    for i in 0..ends.len() {
        let r = root(&mut up, i);
        groups[r].push(i);
    }
    let mut out = Joints {
        ends: vec![None; 2 * curves.len()],
        cuts: Vec::new(),
        pairs: Vec::new(),
    };
    for g in groups.into_iter().filter(|g| !g.is_empty()) {
        let own: Vec<usize> = g.iter().map(|&i| ends[i].0 / 2).collect();
        // A line bends to meet an arc's end; an arc keeps its own.
        let lead = g
            .iter()
            .find(|&&i| !matches!(curves[ends[i].0 / 2].1, Curve::Line { .. }))
            .unwrap_or(&g[0]);
        let mut at = ends[*lead].1;
        let mut best: Option<(f64, usize, f64, [f64; 2])> = None;
        for (j, (_, c)) in curves.iter().enumerate() {
            if own.contains(&j) {
                continue;
            }
            let (t, f) = c.foot(at);
            let d = dist(f, at);
            if d < SNAP && best.is_none_or(|b| d < b.0) {
                best = Some((d, j, t, f));
            }
        }
        if let Some((_, j, t, f)) = best {
            at = f;
            out.cuts.push((j, t));
            out.pairs.extend(own.iter().map(|&k| (k, j, f)));
        }
        for (x, &k) in own.iter().enumerate() {
            out.pairs.extend(own[x + 1..].iter().map(|&m| (k, m, at)));
        }
        for &i in &g {
            out.ends[ends[i].0] = Some(at);
        }
    }
    out
}

fn bbox(pts: &[(f64, [f64; 2])]) -> [f64; 4] {
    pts.iter()
        .fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, (_, p)| {
            [
                b[0].min(p[0]),
                b[1].min(p[1]),
                b[2].max(p[0]),
                b[3].max(p[1]),
            ]
        })
}

/// Crossings of two curves found on their sampled polylines, refined by
/// Newton's method on P(t) = Q(s), plus ends of either lying on the other.
fn numeric_intersections(p: &Curve, q: &Curve) -> Vec<[f64; 2]> {
    let (sp, sq) = (p.samples(), q.samples());
    let (bp, bq) = (bbox(&sp), bbox(&sq));
    let pad = 1e-6;
    if bp[0] > bq[2] + pad || bq[0] > bp[2] + pad || bp[1] > bq[3] + pad || bq[1] > bp[3] + pad {
        return vec![];
    }
    let mut out: Vec<[f64; 2]> = Vec::new();
    let push = |pt: [f64; 2], out: &mut Vec<[f64; 2]>| {
        if !out
            .iter()
            .any(|o| (o[0] - pt[0]).hypot(o[1] - pt[1]) < 1e-7)
        {
            out.push(pt);
        }
    };
    for i in 0..sp.len() - 1 {
        let (a, b) = (sp[i].1, sp[i + 1].1);
        for j in 0..sq.len() - 1 {
            let (c, d) = (sq[j].1, sq[j + 1].1);
            let r = [b[0] - a[0], b[1] - a[1]];
            let s = [d[0] - c[0], d[1] - c[1]];
            let den = r[0] * s[1] - r[1] * s[0];
            if den.abs() < 1e-300 {
                continue;
            }
            let w = [c[0] - a[0], c[1] - a[1]];
            let u = (w[0] * s[1] - w[1] * s[0]) / den;
            let v = (w[0] * r[1] - w[1] * r[0]) / den;
            // A little slack: a crossing right at a sample is found from both sides.
            if !(-0.05..=1.05).contains(&u) || !(-0.05..=1.05).contains(&v) {
                continue;
            }
            let mut t = sp[i].0 + (sp[i + 1].0 - sp[i].0) * u;
            let mut z = sq[j].0 + (sq[j + 1].0 - sq[j].0) * v;
            let mut ok = false;
            for _ in 0..40 {
                let (pp, qq) = (p.at(t), q.at(z));
                let f = [pp[0] - qq[0], pp[1] - qq[1]];
                if f[0].hypot(f[1]) < 1e-12 {
                    ok = true;
                    break;
                }
                let (dp, dq) = (p.deriv(t), q.deriv(z));
                // Solve [dp, -dq] [dt, dz]ᵀ = -f.
                let det = dp[0] * -dq[1] - dp[1] * -dq[0];
                if det.abs() < 1e-300 {
                    break;
                }
                let dt = (-f[0] * -dq[1] - -f[1] * -dq[0]) / det;
                let dz = (dp[0] * -f[1] - dp[1] * -f[0]) / det;
                t += dt;
                z += dz;
                if dt.abs() < 1e-15 && dz.abs() < 1e-15 {
                    let (pp, qq) = (p.at(t), q.at(z));
                    ok = (pp[0] - qq[0]).hypot(pp[1] - qq[1]) < 1e-9;
                    break;
                }
            }
            if ok && (-1e-9..=1.0 + 1e-9).contains(&t) && (-1e-9..=1.0 + 1e-9).contains(&z) {
                push(p.at(t.clamp(0.0, 1.0)), &mut out);
            }
        }
    }
    // Ends that touch the other curve (a T-junction, or a tangent touch at an end).
    for (x, y) in [(p, q), (q, p)] {
        if x.closed() {
            continue;
        }
        for t in [0.0, 1.0] {
            let e = x.at(t);
            let z = y.nearest(e);
            let f = y.at(z);
            if (e[0] - f[0]).hypot(e[1] - f[1]) < 1e-7 {
                push(e, &mut out);
            }
        }
    }
    out
}

/// A line meets an ellipse where, in the frame that maps the ellipse onto
/// the unit circle, it meets the unit circle (the map is affine, so the
/// line's parameter carries over).
fn line_ellipse(
    a: [f64; 2],
    b: [f64; 2],
    c: [f64; 2],
    major: [f64; 2],
    ratio: f64,
) -> Vec<[f64; 2]> {
    let r2 = (major[0] * major[0] + major[1] * major[1]).max(1e-300);
    let local = |p: [f64; 2]| {
        let d = [p[0] - c[0], p[1] - c[1]];
        [
            (d[0] * major[0] + d[1] * major[1]) / r2,
            (major[0] * d[1] - major[1] * d[0]) / r2 / ratio.abs().max(1e-300),
        ]
    };
    let (la, lb) = (local(a), local(b));
    let d = [lb[0] - la[0], lb[1] - la[1]];
    let aa = d[0] * d[0] + d[1] * d[1];
    let bb = 2.0 * (la[0] * d[0] + la[1] * d[1]);
    let cc = la[0] * la[0] + la[1] * la[1] - 1.0;
    let disc = bb * bb - 4.0 * aa * cc;
    if disc < -1e-12 * aa.max(1.0) {
        return vec![];
    }
    let sq = disc.max(0.0).sqrt();
    [(-bb - sq) / (2.0 * aa), (-bb + sq) / (2.0 * aa)]
        .iter()
        .map(|t| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
        .collect()
}

fn intersections(p: &Curve, q: &Curve) -> Vec<[f64; 2]> {
    let on = |cv: &Curve, pt: [f64; 2]| {
        let t = cv.param(pt);
        let close = {
            let x = cv.at(t.clamp(0.0, 1.0));
            (x[0] - pt[0]).hypot(x[1] - pt[1]) < 1e-7
        };
        (-1e-9..=1.0 + 1e-9).contains(&t) && close
    };
    let raw: Vec<[f64; 2]> = match (p, q) {
        (Curve::Line { a, b }, Curve::Line { a: c, b: d }) => {
            let r = [b[0] - a[0], b[1] - a[1]];
            let s = [d[0] - c[0], d[1] - c[1]];
            let den = r[0] * s[1] - r[1] * s[0];
            // Relative: two solved lines meant to be collinear differ in direction by ~1e-15 rad,
            // which an absolute 1e-14 missed on long lines, so which line owned the shared piece
            // (and the region's id) flipped as a variable changed (R5F-19).
            if den.abs() <= 1e-10 * r[0].hypot(r[1]) * s[0].hypot(s[1]) {
                // Collinear overlaps: endpoints lying on the other segment.
                vec![*a, *b, *c, *d]
            } else {
                let t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
                vec![[a[0] + r[0] * t, a[1] + r[1] * t]]
            }
        }
        (Curve::Line { a, b }, Curve::Arc { c, r, .. })
        | (Curve::Arc { c, r, .. }, Curve::Line { a, b }) => {
            let d = [b[0] - a[0], b[1] - a[1]];
            let f = [a[0] - c[0], a[1] - c[1]];
            let aa = d[0] * d[0] + d[1] * d[1];
            let bb = 2.0 * (f[0] * d[0] + f[1] * d[1]);
            let cc = f[0] * f[0] + f[1] * f[1] - r * r;
            let disc = bb * bb - 4.0 * aa * cc;
            let foot = [a[0] - d[0] * bb / (2.0 * aa), a[1] - d[1] * bb / (2.0 * aa)];
            if ((foot[0] - c[0]).hypot(foot[1] - c[1]) - r).abs() <= TOUCH {
                vec![foot]
            } else if disc < 0.0 {
                vec![]
            } else {
                let sq = disc.max(0.0).sqrt();
                [(-bb - sq) / (2.0 * aa), (-bb + sq) / (2.0 * aa)]
                    .iter()
                    .map(|t| [a[0] + d[0] * t, a[1] + d[1] * t])
                    .collect()
            }
        }
        (Curve::Arc { c: c1, r: r1, .. }, Curve::Arc { c: c2, r: r2, .. }) => {
            let dx = c2[0] - c1[0];
            let dy = c2[1] - c1[1];
            let d = dx.hypot(dy);
            let touch = (d - (r1 + r2)).abs() <= TOUCH || (d - (r1 - r2).abs()).abs() <= TOUCH;
            if d < 1e-12 || (!touch && (d > r1 + r2 || d < (r1 - r2).abs())) {
                vec![]
            } else {
                let a = (r1 * r1 - r2 * r2 + d * d) / (2.0 * d);
                let m = [c1[0] + a * dx / d, c1[1] + a * dy / d];
                if touch {
                    vec![m]
                } else {
                    let h = (r1 * r1 - a * a).max(0.0).sqrt();
                    vec![
                        [m[0] + h * dy / d, m[1] - h * dx / d],
                        [m[0] - h * dy / d, m[1] + h * dx / d],
                    ]
                }
            }
        }
        (
            Curve::Line { a, b },
            Curve::Ellipse {
                c, major, ratio, ..
            },
        )
        | (
            Curve::Ellipse {
                c, major, ratio, ..
            },
            Curve::Line { a, b },
        ) => line_ellipse(*a, *b, *c, *major, *ratio),
        _ => {
            debug_assert!(!(p.analytic() && q.analytic()));
            numeric_intersections(p, q)
        }
    };
    raw.into_iter()
        .filter(|pt| on(p, *pt) && on(q, *pt))
        .collect()
}

// ---------------------------------------------------------------- arrangement

/// Find all closed regions formed by the sketch's non-construction curves.
/// `construction` lists entity ids to ignore.
pub fn regions(sketch: &Sketch, construction: &[String]) -> Vec<Region> {
    regions_within(sketch, construction, None)
}

/// [`regions`] of a sketch on a face, with the face's edges (`bounds`: points and entities in
/// sketch coordinates, ids apart from the sketch's) as boundaries the user never drew. A line
/// from edge to edge splits the face in two regions, and an arc across a corner or a shape
/// touching an edge cuts its piece off. The edges only bound what the sketch's own curves
/// reach: a region of edges alone (the face itself, a hole in it) is not one, and edges no
/// sketch curve touches leave the regions as [`regions`] finds them (a lone circle on the
/// face is one region, and nothing becomes a hole of the face). They stay a hole only of a
/// region they bound (a hole in the face, in the half around it).
pub fn regions_within(
    sketch: &Sketch,
    construction: &[String],
    bounds: Option<&Sketch>,
) -> Vec<Region> {
    let mut pts: HashMap<&str, [f64; 2]> = sketch
        .points
        .iter()
        .map(|p| (p.id.as_str(), [p.x, p.y]))
        .collect();
    let empty = Sketch::default();
    let bounds = bounds.unwrap_or(&empty);
    pts.extend(bounds.points.iter().map(|p| (p.id.as_str(), [p.x, p.y])));
    let mut curves: Vec<(String, Curve)> = Vec::new();
    // The sketch's curves first: where one overlaps an edge of the face, the piece is the
    // sketch's (duplicates keep the first), so its region keeps the id it had.
    let user = sketch.entities.len();
    let mut n_user = 0;
    for (i, e) in sketch.entities.iter().chain(&bounds.entities).enumerate() {
        if i == user {
            n_user = curves.len();
        }
        if i < user && construction.iter().any(|c| c == e.id()) {
            continue;
        }
        match e {
            Entity::Line { id, p1, p2 } => {
                if let (Some(&a), Some(&b)) = (pts.get(p1.as_str()), pts.get(p2.as_str())) {
                    if (a[0] - b[0]).hypot(a[1] - b[1]) > EPS {
                        curves.push((id.clone(), Curve::Line { a, b }));
                    }
                }
            }
            Entity::Circle { id, center, r } => {
                if let Some(&c) = pts.get(center.as_str()) {
                    if *r > EPS {
                        curves.push((
                            id.clone(),
                            Curve::Arc {
                                c,
                                r: *r,
                                a0: 0.0,
                                sweep: TAU,
                            },
                        ));
                    }
                }
            }
            Entity::Arc {
                id,
                center,
                start,
                end,
            } => {
                if let (Some(&c), Some(&s), Some(&t)) = (
                    pts.get(center.as_str()),
                    pts.get(start.as_str()),
                    pts.get(end.as_str()),
                ) {
                    let r = (s[0] - c[0]).hypot(s[1] - c[1]);
                    let a0 = (s[1] - c[1]).atan2(s[0] - c[0]);
                    let mut sw = (t[1] - c[1]).atan2(t[0] - c[0]) - a0;
                    while sw <= EPS {
                        sw += TAU;
                    }
                    if r > EPS {
                        curves.push((
                            id.clone(),
                            Curve::Arc {
                                c,
                                r,
                                a0,
                                sweep: sw,
                            },
                        ));
                    }
                }
            }
            Entity::Ellipse {
                id,
                center,
                major,
                ratio,
                ..
            } => {
                if let (Some(&c), Some(&m)) = (pts.get(center.as_str()), pts.get(major.as_str())) {
                    let a = [m[0] - c[0], m[1] - c[1]];
                    if a[0].hypot(a[1]) > EPS && ratio.abs() > EPS {
                        curves.push((
                            id.clone(),
                            Curve::Ellipse {
                                c,
                                major: a,
                                ratio: ratio.abs(),
                                t0: 0.0,
                                sweep: TAU,
                            },
                        ));
                    }
                }
            }
            Entity::EllipticalArc {
                id,
                center,
                major,
                ratio,
                start,
                end,
            } => {
                if let (Some(&c), Some(&m), Some(&s), Some(&t)) = (
                    pts.get(center.as_str()),
                    pts.get(major.as_str()),
                    pts.get(start.as_str()),
                    pts.get(end.as_str()),
                ) {
                    let a = [m[0] - c[0], m[1] - c[1]];
                    let k = ratio.abs();
                    if a[0].hypot(a[1]) > EPS && k > EPS {
                        let t0 = curve::ellipse_param(c, a, k, s);
                        let mut sw = curve::ellipse_param(c, a, k, t) - t0;
                        while sw <= EPS {
                            sw += TAU;
                        }
                        curves.push((
                            id.clone(),
                            Curve::Ellipse {
                                c,
                                major: a,
                                ratio: k,
                                t0,
                                sweep: sw,
                            },
                        ));
                    }
                }
            }
            Entity::Spline {
                id,
                points,
                degree,
                interpolate,
            } => {
                let ps: Option<Vec<[f64; 2]>> = points
                    .iter()
                    .map(|p| pts.get(p.as_str()).copied())
                    .collect();
                if let Some(bs) = ps.and_then(|ps| curve::spline_curve(&ps, *degree, *interpolate))
                {
                    curves.push((id.clone(), Curve::Spline(bs)));
                }
            }
        }
    }

    if bounds.entities.is_empty() {
        n_user = curves.len();
    }

    // Split parameters per curve.
    let mut splits: Vec<Vec<f64>> = curves
        .iter()
        .map(|(_, c)| match c {
            // Closed curves get extra cuts so no edge starts and ends at one vertex.
            c if c.closed() => vec![0.0, 0.5, 1.0],
            _ => vec![0.0, 1.0],
        })
        .collect();
    let jn = joints(&curves);
    for &(k, t) in &jn.cuts {
        splits[k].push(t);
    }
    for i in 0..curves.len() {
        for j in i + 1..curves.len() {
            for p in intersections(&curves[i].1, &curves[j].1) {
                if jn.pairs.iter().any(|&(a, b, f)| {
                    ((a == i && b == j) || (a == j && b == i)) && dist(p, f) < NEAR
                }) {
                    continue;
                }
                splits[i].push(curves[i].1.param(p).clamp(0.0, 1.0));
                splits[j].push(curves[j].1.param(p).clamp(0.0, 1.0));
            }
        }
    }

    // Vertices (merged by tolerance) and edges.
    let tol = 1e-7;
    let mut verts: Vec<[f64; 2]> = Vec::new();
    let vid = |p: [f64; 2], verts: &mut Vec<[f64; 2]>| -> usize {
        if let Some(i) = verts
            .iter()
            .position(|v| (v[0] - p[0]).hypot(v[1] - p[1]) < tol)
        {
            return i;
        }
        verts.push(p);
        verts.len() - 1
    };
    struct Edge {
        u: usize,
        v: usize,
        seg: Seg,
        /// From an edge of the face (`bounds`), not a sketch curve.
        bound: bool,
    }
    let mut edges: Vec<Edge> = Vec::new();
    for (k, (id, c)) in curves.iter().enumerate() {
        let mut ts = splits[k].clone();
        ts.sort_by(f64::total_cmp);
        ts.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
        for w in ts.windows(2) {
            let mut seg = c.piece(w[0], w[1], id);
            if !c.closed() {
                let a = jn.ends[2 * k].filter(|_| w[0] <= 1e-9);
                let b = jn.ends[2 * k + 1].filter(|_| w[1] >= 1.0 - 1e-9);
                if a.is_some() || b.is_some() {
                    seg = seg.moved(a, b);
                }
            }
            let (u, v) = (vid(seg.start(), &mut verts), vid(seg.end(), &mut verts));
            // A piece that starts and ends at one vertex is either a closed curve's own loop (kept)
            // or a sliver left by an intersection within `tol` of an end: a curve met almost
            // tangentially at its end point splits there, and the zero-length piece would reach
            // OCCT, which cannot build an edge from it (so the extrude failed).
            if u == v && {
                let mut s = Vec::new();
                seg.sample(&mut s);
                let a = seg.start();
                s.iter().all(|q| (q[0] - a[0]).hypot(q[1] - a[1]) < 1e-6)
            } {
                continue;
            }
            // Drop duplicate overlapping edges (same endpoints, same midpoint).
            let mid = c.at((w[0] + w[1]) / 2.0);
            let dup = edges.iter().any(|e| {
                ((e.u == u && e.v == v) || (e.u == v && e.v == u)) && {
                    let mut s = Vec::new();
                    e.seg.sample(&mut s);
                    let em = match &e.seg {
                        Seg::Line { a, b, .. } => [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0],
                        Seg::Arc { .. } => s[s.len() / 2],
                        other => other.eval(0.5).0,
                    };
                    (em[0] - mid[0]).hypot(em[1] - mid[1]) < 1e-6
                }
            });
            if !dup {
                edges.push(Edge {
                    u,
                    v,
                    seg,
                    bound: k >= n_user,
                });
            }
        }
    }

    // Prune dangling edges (degree-1 vertices) repeatedly.
    let mut alive = vec![true; edges.len()];
    loop {
        let mut deg = vec![0usize; verts.len()];
        for (e, ok) in edges.iter().zip(&alive) {
            if *ok {
                deg[e.u] += 1;
                deg[e.v] += 1;
            }
        }
        let mut changed = false;
        for (k, e) in edges.iter().enumerate() {
            if alive[k] && (deg[e.u] < 2 || deg[e.v] < 2) {
                alive[k] = false;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }

    // Half-edges: 2k = forward, 2k+1 = backward.
    let he_seg = |h: usize| -> Seg {
        let e = &edges[h / 2];
        if h.is_multiple_of(2) {
            e.seg.clone()
        } else {
            e.seg.reversed()
        }
    };
    let he_to = |h: usize| {
        if h.is_multiple_of(2) {
            edges[h / 2].v
        } else {
            edges[h / 2].u
        }
    };
    let mut out_of: Vec<Vec<usize>> = vec![Vec::new(); verts.len()];
    for (k, ok) in alive.iter().enumerate() {
        if *ok {
            out_of[edges[k].u].push(2 * k);
            out_of[edges[k].v].push(2 * k + 1);
        }
    }
    // Sort outgoing half-edges counter-clockwise by the direction to a point a little way along
    // each (all at one distance; curvature breaks exact ties). Tangent directions alone tie for
    // curves that leave tangentially, and a tolerance on them could not tell a joined, nearly
    // tangent end (a line typed to touch a circle, off by 1e-5 rad) from a real crossing; read
    // further out, each curve is on the side it really runs on. The list is cyclic, so the cut
    // of atan2 at ±π needs no care.
    for list in &mut out_of {
        let segs: Vec<Seg> = list.iter().map(|&h| he_seg(h)).collect();
        let s = segs.iter().map(|g| g.length() / 2.0).fold(PROBE, f64::min);
        let keys: Vec<(f64, f64)> = segs
            .iter()
            .map(|g| {
                let (a, q) = (g.start(), g.point_along(s));
                ((q[1] - a[1]).atan2(q[0] - a[0]), g.curvature())
            })
            .collect();
        // Insertion sort: a vertex has a handful of edges, and a library sort here costs kilobytes
        // of WASM.
        let mut ix: Vec<usize> = (0..keys.len()).collect();
        for i in 1..ix.len() {
            let mut j = i;
            while j > 0 && keys[ix[j]] < keys[ix[j - 1]] {
                ix.swap(j, j - 1);
                j -= 1;
            }
        }
        *list = ix.iter().map(|&i| list[i]).collect();
    }
    // next(h): at the end vertex, take the outgoing edge just clockwise of twin(h)
    // → traces faces with the face on the left (CCW for bounded faces).
    let next = |h: usize| -> usize {
        let v = he_to(h);
        let twin = h ^ 1;
        let list = &out_of[v];
        let i = list.iter().position(|&x| x == twin).expect("twin present");
        list[(i + list.len() - 1) % list.len()]
    };
    let mut used = vec![false; edges.len() * 2];
    let mut faces: Vec<Vec<usize>> = Vec::new();
    for (k, ok) in alive.iter().enumerate() {
        if !ok {
            continue;
        }
        for h in [2 * k, 2 * k + 1] {
            if used[h] {
                continue;
            }
            let mut cycle = Vec::new();
            let mut cur = h;
            let mut guard = 0;
            while !used[cur] && guard < 100_000 {
                used[cur] = true;
                cycle.push(cur);
                cur = next(cur);
                guard += 1;
            }
            if cur == h {
                faces.push(cycle);
            }
        }
    }

    let loops: Vec<Loop> = faces
        .iter()
        .map(|f| Loop {
            segs: f.iter().map(|&h| he_seg(h)).collect(),
        })
        .collect();
    let areas: Vec<f64> = loops.iter().map(Loop::signed_area).collect();
    let polys: Vec<Vec<[f64; 2]>> = loops.iter().map(Loop::polyline).collect();
    let bounded: Vec<usize> = (0..loops.len()).filter(|&i| areas[i] > SLIVER).collect();
    let outer_bounds: Vec<usize> = (0..loops.len()).filter(|&i| areas[i] < -1e-10).collect();

    // Connected components of the arrangement, by vertex. Sharing an edge is not enough to
    // tell: curves touching only at a point (a circle tangent inside another, a half disc
    // whose corners sit on a rectangle's) are one component, and their outer boundary passes
    // through that point, where a probe on it reads as inside the touching face.
    let mut comp: Vec<usize> = (0..verts.len()).collect();
    for (e, ok) in edges.iter().zip(&alive) {
        if *ok {
            let (a, b) = (root(&mut comp, e.u), root(&mut comp, e.v));
            comp[a] = b;
        }
    }
    let face_comp: Vec<usize> = faces
        .iter()
        .map(|f| root(&mut comp, edges[f[0] / 2].u))
        .collect();
    // The face's edges (regions_within): a face of edges alone is no region and holds no hole,
    // and a component of edges alone (no sketch curve reaches it) is a hole only of a region
    // they bound, never of one the sketch's curves close by themselves.
    let all_bound = |f: usize| faces[f].iter().all(|&h| edges[h / 2].bound);
    let some_bound = |f: usize| faces[f].iter().any(|&h| edges[h / 2].bound);
    let mut drawn = vec![false; verts.len()];
    for (e, ok) in edges.iter().zip(&alive) {
        if *ok && !e.bound {
            drawn[root(&mut comp, e.u)] = true;
        }
    }
    let bounded: Vec<usize> = bounded.into_iter().filter(|&f| !all_bound(f)).collect();
    let mut holes: HashMap<usize, Vec<usize>> = HashMap::new();
    for &ob in &outer_bounds {
        // The component's outer boundary is a hole of the smallest bounded
        // face (from another component) that contains it.
        let probe = polys[ob][0];
        let container = bounded
            .iter()
            .copied()
            .filter(|&f| face_comp[f] != face_comp[ob] && point_in_polygon(probe, &polys[f]))
            .min_by(|&a, &b| areas[a].total_cmp(&areas[b]));
        if let Some(c) = container {
            if drawn[face_comp[ob]] || some_bound(c) {
                holes.entry(c).or_default().push(ob);
            }
        }
    }

    let mut out: Vec<Region> = bounded
        .iter()
        .map(|&f| {
            let hs: Vec<Loop> = holes
                .get(&f)
                .map(|v| v.iter().map(|&h| loops[h].clone()).collect())
                .unwrap_or_default();
            let area = areas[f] + hs.iter().map(Loop::signed_area).sum::<f64>();
            let mut ids: Vec<&str> = loops[f].segs.iter().map(Seg::entity).collect();
            ids.sort_unstable();
            ids.dedup();
            let mut hid: Vec<&str> = hs
                .iter()
                .flat_map(|l| l.segs.iter().map(Seg::entity))
                .collect();
            hid.sort_unstable();
            hid.dedup();
            let id = if hid.is_empty() {
                ids.join("+")
            } else {
                format!("{}-{}", ids.join("+"), hid.join("+"))
            };
            let inside = interior_point(
                &polys[f],
                &hs.iter().map(Loop::polyline).collect::<Vec<_>>(),
            );
            Region {
                id,
                outer: loops[f].clone(),
                holes: hs,
                area,
                inside,
            }
        })
        .collect();
    // Disambiguate identical ids (e.g. two lens regions bounded by the same two circles).
    let mut seen: HashMap<String, usize> = HashMap::new();
    for r in &mut out {
        let n = seen.entry(r.id.clone()).or_insert(0);
        if *n > 0 {
            r.id = format!("{}#{}", r.id, n);
        }
        *n += 1;
    }
    out.sort_by(|a, b| b.area.total_cmp(&a.area));
    out
}

/// A point inside `outer` but outside every hole: scan horizontal lines.
fn interior_point(outer: &[[f64; 2]], holes: &[Vec<[f64; 2]>]) -> [f64; 2] {
    let (ymin, ymax) = outer.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| {
        (lo.min(p[1]), hi.max(p[1]))
    });
    let mut best = (0.0, outer[0]);
    for k in 1..32 {
        let y = ymin + (ymax - ymin) * k as f64 / 32.0;
        let mut xs: Vec<f64> = Vec::new();
        for poly in std::iter::once(outer).chain(holes.iter().map(Vec::as_slice)) {
            let n = poly.len();
            for i in 0..n {
                let (a, b) = (poly[i], poly[(i + 1) % n]);
                if (a[1] > y) != (b[1] > y) {
                    xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
                }
            }
        }
        xs.sort_by(f64::total_cmp);
        for w in xs.chunks(2) {
            if w.len() == 2 && w[1] - w[0] > best.0 {
                best = (w[1] - w[0], [(w[0] + w[1]) / 2.0, y]);
            }
        }
    }
    best.1
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Entity, Point, Sketch};

    fn p(id: &str, x: f64, y: f64) -> Point {
        Point {
            id: id.into(),
            x,
            y,
            fixed: false,
        }
    }
    fn l(id: &str, a: &str, b: &str) -> Entity {
        Entity::Line {
            id: id.into(),
            p1: a.into(),
            p2: b.into(),
        }
    }

    fn rect(s: &mut Sketch, pre: &str, x0: f64, y0: f64, x1: f64, y1: f64) {
        let ids = ["a", "b", "c", "d"].map(|k| format!("{pre}{k}"));
        s.points.extend([
            p(&ids[0], x0, y0),
            p(&ids[1], x1, y0),
            p(&ids[2], x1, y1),
            p(&ids[3], x0, y1),
        ]);
        for i in 0..4 {
            s.entities
                .push(l(&format!("{pre}l{i}"), &ids[i], &ids[(i + 1) % 4]));
        }
    }

    #[test]
    fn rectangle_with_hole() {
        let mut s = Sketch::default();
        rect(&mut s, "r", 0.0, 0.0, 40.0, 20.0);
        s.points.push(p("c", 20.0, 10.0));
        s.entities.push(Entity::Circle {
            id: "k".into(),
            center: "c".into(),
            r: 5.0,
        });
        let rs = regions(&s, &[]);
        assert_eq!(rs.len(), 2, "{rs:#?}");
        let plate = &rs[0];
        assert_eq!(plate.holes.len(), 1);
        assert!(
            (plate.area - (800.0 - std::f64::consts::PI * 25.0)).abs() < 0.5,
            "{}",
            plate.area
        );
        assert!(plate.outer.signed_area() > 0.0 && plate.holes[0].signed_area() < 0.0);
        let disk = &rs[1];
        assert!((disk.area - std::f64::consts::PI * 25.0).abs() < 0.1);
        assert!(point_in_polygon(plate.inside, &plate.outer.polyline()));
        assert!(!point_in_polygon(plate.inside, &plate.holes[0].polyline()));
    }

    /// The SO-101 upper arm's side profile (R5F-19): a slot from the origin down
    /// `l_upper`, and a head rectangle whose right side lies on the slot's right
    /// side. Solved at 136 mm the two sides differ in direction by ~1e-16 rad;
    /// the region inside both must keep the id it had at 116 mm.
    #[test]
    #[allow(clippy::excessive_precision)] // the solver's values, as printed
    fn collinear_overlap_keeps_region_ids_when_solved_values_drift() {
        let build = |pts: &[(&str, f64, f64)]| {
            let mut s = Sketch::default();
            s.points.extend(pts.iter().map(|&(id, x, y)| p(id, x, y)));
            s.entities.push(Entity::Arc {
                id: "a1".into(),
                center: "p1".into(),
                start: "p3".into(),
                end: "p4".into(),
            });
            s.entities.push(Entity::Arc {
                id: "a2".into(),
                center: "p2".into(),
                start: "p6".into(),
                end: "p5".into(),
            });
            for (id, a, b) in [
                ("l2", "p3", "p5"),
                ("l3", "p4", "p6"),
                ("l4", "p7", "p9"),
                ("l5", "p9", "p8"),
                ("l6", "p8", "p10"),
                ("l7", "p10", "p7"),
            ] {
                s.entities.push(l(id, a, b));
            }
            let mut ids: Vec<String> = regions(&s, &[]).into_iter().map(|r| r.id).collect();
            ids.sort();
            ids
        };
        let at116 = build(&[
            ("p1", 0.0, 0.0),
            ("p2", 0.0, -116.0),
            ("p3", 14.0, 0.0),
            ("p4", -14.0, 0.0),
            ("p5", 14.0, -116.0),
            ("p6", -14.0, -116.0),
            ("p7", -38.7, -15.75),
            ("p8", 14.0, 15.75),
            ("p9", 14.0, -15.75),
            ("p10", -38.7, 15.75),
        ]);
        let at136 = build(&[
            ("p1", -9.2154734476684017e-15, 2.5094879189238289e-12),
            ("p2", -1.3787615782907306e-14, -135.99999999999702),
            ("p3", 13.999999999999993, 2.5972727903172034e-12),
            ("p4", -14.000000000000009, 2.7810066463331214e-12),
            ("p5", 13.999999999999989, -135.99999999999801),
            ("p6", -14.000000000000016, -135.99999999999559),
            ("p7", -38.700000000000017, -15.749999999995952),
            ("p8", 13.999999999999986, 15.750000000006079),
            ("p9", 13.999999999999986, -15.749999999994730),
            ("p10", -38.700000000000017, 15.750000000006413),
        ]);
        assert_eq!(
            at116,
            vec!["a1+l2+l3+l4", "a1+l3+l4+l5+l6+l7", "a2+l2+l3+l4"]
        );
        assert_eq!(at136, at116);
    }

    #[test]
    fn overlapping_rectangles_and_dangling_line() {
        let mut s = Sketch::default();
        rect(&mut s, "a", 0.0, 0.0, 10.0, 10.0);
        rect(&mut s, "b", 5.0, 5.0, 15.0, 15.0);
        s.points.extend([p("x", 20.0, 0.0), p("y", 30.0, 0.0)]);
        s.entities.push(l("dangling", "x", "y"));
        let rs = regions(&s, &[]);
        assert_eq!(
            rs.len(),
            3,
            "{:?}",
            rs.iter().map(|r| r.area).collect::<Vec<_>>()
        );
        let total: f64 = rs.iter().map(|r| r.area).sum();
        assert!((total - 175.0).abs() < 1e-6);
    }

    #[test]
    fn slot_from_lines_and_arcs() {
        // Obround: two lines + two semicircular arcs.
        let mut s = Sketch::default();
        s.points.extend([
            p("c1", 0.0, 0.0),
            p("c2", 20.0, 0.0),
            p("a", 0.0, -5.0),
            p("b", 20.0, -5.0),
            p("c", 20.0, 5.0),
            p("d", 0.0, 5.0),
        ]);
        s.entities.push(l("bottom", "a", "b"));
        s.entities.push(Entity::Arc {
            id: "right".into(),
            center: "c2".into(),
            start: "b".into(),
            end: "c".into(),
        });
        s.entities.push(l("top", "c", "d"));
        s.entities.push(Entity::Arc {
            id: "left".into(),
            center: "c1".into(),
            start: "d".into(),
            end: "a".into(),
        });
        let rs = regions(&s, &[]);
        assert_eq!(rs.len(), 1);
        let expect = 200.0 + std::f64::consts::PI * 25.0;
        assert!((rs[0].area - expect).abs() < 0.2, "{}", rs[0].area);
        let ents: Vec<&str> = rs[0].outer.segs.iter().map(Seg::entity).collect();
        for e in ["bottom", "right", "top", "left"] {
            assert!(ents.contains(&e));
        }
    }

    #[test]
    fn construction_is_ignored() {
        let mut s = Sketch::default();
        rect(&mut s, "r", 0.0, 0.0, 10.0, 10.0);
        let rs = regions(&s, &["rl0".to_string()]);
        assert!(rs.is_empty());
    }

    /// A closed spline is split in two where it meets nothing; as a hole its halves run backwards, and the
    /// outer region's area must still be the outline less the spline's own area (it was off by the
    /// unsorted, descending knot breaks of the reversed pieces).
    #[test]
    fn a_closed_spline_hole_takes_its_own_area_from_the_outline() {
        let n = 24;
        let mut points = vec![
            Point {
                id: "a".into(),
                x: -50.0,
                y: -50.0,
                fixed: false,
            },
            Point {
                id: "b".into(),
                x: 50.0,
                y: -50.0,
                fixed: false,
            },
            Point {
                id: "c".into(),
                x: 50.0,
                y: 50.0,
                fixed: false,
            },
            Point {
                id: "d".into(),
                x: -50.0,
                y: 50.0,
                fixed: false,
            },
        ];
        let mut ids = Vec::new();
        for k in 0..n {
            let t = k as f64 / n as f64 * std::f64::consts::TAU;
            let r = 8.0 + 1.5 * (5.0 * t).cos();
            let id = format!("s{k}");
            points.push(Point {
                id: id.clone(),
                x: r * t.cos(),
                y: r * t.sin(),
                fixed: false,
            });
            ids.push(id);
        }
        ids.push("s0".into());
        let line = |id: &str, p1: &str, p2: &str| Entity::Line {
            id: id.into(),
            p1: p1.into(),
            p2: p2.into(),
        };
        let sketch = Sketch {
            points,
            entities: vec![
                line("l1", "a", "b"),
                line("l2", "b", "c"),
                line("l3", "c", "d"),
                line("l4", "d", "a"),
                Entity::Spline {
                    id: "f".into(),
                    points: ids,
                    degree: 3,
                    interpolate: true,
                },
            ],
            constraints: vec![],
        };
        let rs = regions(&sketch, &[]);
        let flower = rs.iter().find(|r| r.holes.is_empty()).unwrap();
        let plate = rs.iter().find(|r| r.holes.len() == 1).unwrap();
        assert!(
            (plate.area + flower.area - 10_000.0).abs() < 1e-6,
            "plate {} + flower {} != 10000",
            plate.area,
            flower.area
        );
    }

    fn circle(s: &mut Sketch, id: &str, x: f64, y: f64, r: f64) {
        let c = format!("{id}c");
        s.points.push(p(&c, x, y));
        s.entities.push(Entity::Circle {
            id: id.into(),
            center: c,
            r,
        });
    }

    fn areas(rs: &[Region]) -> Vec<f64> {
        rs.iter().map(|r| r.area).collect()
    }

    /// 3D-14: a circle whose diameter is the rectangle's right side touches the top and
    /// bottom edges tangentially at the rectangle's corners.
    #[test]
    fn rectangle_and_circle_tangent_at_its_corners() {
        let mut s = Sketch::default();
        rect(&mut s, "r", 0.0, -60.0, 112.0, 0.0);
        circle(&mut s, "k", 112.0, -30.0, 30.0);
        let rs = regions(&s, &[]);
        let half = std::f64::consts::PI * 900.0 / 2.0;
        let want = [112.0 * 60.0 - half, half, half];
        assert_eq!(rs.len(), 3, "{:?}", areas(&rs));
        for (r, w) in rs.iter().zip(want) {
            assert!((r.area - w).abs() < 1e-6, "{:?}", areas(&rs));
        }
    }

    /// 3D-28: the classic slot drawn as a rectangle plus two circles whose diameters are the
    /// rectangle's short sides; the long sides are tangent to both circles at the corners.
    #[test]
    fn rectangle_and_two_circles_slot() {
        let mut s = Sketch::default();
        rect(&mut s, "r", 153.0, -9.0, 207.0, 9.0);
        circle(&mut s, "k1", 153.0, 0.0, 9.0);
        circle(&mut s, "k2", 207.0, 0.0, 9.0);
        let rs = regions(&s, &[]);
        let half = std::f64::consts::PI * 81.0 / 2.0;
        let want = [54.0 * 18.0 - 2.0 * half, half, half, half, half];
        assert_eq!(rs.len(), 5, "{:?}", areas(&rs));
        for (r, w) in rs.iter().zip(want) {
            assert!((r.area - w).abs() < 1e-6, "{:?}", areas(&rs));
        }
    }

    /// Rotations and mirrors that put tangent directions on atan2's ±π cut and add
    /// rounding noise to coordinates that were exact.
    fn poses() -> Vec<(f64, bool)> {
        let mut v = Vec::new();
        for deg in [0.0, 90.0, 180.0, 270.0, 17.0, 123.4, 200.0, 333.3] {
            v.push((deg, false));
            v.push((deg, true));
        }
        v
    }

    fn posed(s: &Sketch, deg: f64, mirror: bool) -> Sketch {
        let (sn, cs) = deg.to_radians().sin_cos();
        let mut out = s.clone();
        for q in &mut out.points {
            let x = if mirror { -q.x } else { q.x };
            (q.x, q.y) = (x * cs - q.y * sn + 3.0, x * sn + q.y * cs - 7.0);
        }
        if mirror {
            // An arc runs counter-clockwise from start to end; mirrored, it runs the other way.
            for e in &mut out.entities {
                if let Entity::Arc { start, end, .. } = e {
                    std::mem::swap(start, end);
                }
            }
        }
        out
    }

    /// Every pose of `s` gives regions with these areas (in any order).
    fn assert_areas_in_every_pose(s: &Sketch, want: &[f64]) {
        assert_areas_within(s, want, 1e-6);
    }

    /// As `assert_areas_in_every_pose`, to a relative tolerance.
    fn assert_areas_within(s: &Sketch, want: &[f64], tol: f64) {
        let mut want = want.to_vec();
        want.sort_by(|a, b| b.total_cmp(a));
        for (deg, mirror) in poses() {
            let rs = regions(&posed(s, deg, mirror), &[]);
            let got = areas(&rs);
            assert_eq!(got.len(), want.len(), "{deg}° mirror={mirror}: {got:?}");
            for (g, w) in got.iter().zip(&want) {
                assert!(
                    (g - w).abs() < tol * w.max(1.0),
                    "{deg}° mirror={mirror}: {got:?} != {want:?}"
                );
            }
            for r in &rs {
                assert!(r.outer.signed_area() > 0.0);
                let poly = r.outer.polyline();
                assert!(point_in_polygon(r.inside, &poly), "{deg}° {mirror}: {r:?}");
            }
        }
    }

    #[test]
    fn tangency_repros_hold_in_every_pose() {
        let pi = std::f64::consts::PI;
        let mut s = Sketch::default();
        rect(&mut s, "r", 0.0, -60.0, 112.0, 0.0);
        circle(&mut s, "k", 112.0, -30.0, 30.0);
        let half = pi * 900.0 / 2.0;
        assert_areas_in_every_pose(&s, &[112.0 * 60.0 - half, half, half]);

        let mut s = Sketch::default();
        rect(&mut s, "r", 153.0, -9.0, 207.0, 9.0);
        circle(&mut s, "k1", 153.0, 0.0, 9.0);
        circle(&mut s, "k2", 207.0, 0.0, 9.0);
        let half = pi * 81.0 / 2.0;
        assert_areas_in_every_pose(&s, &[54.0 * 18.0 - 2.0 * half, half, half, half, half]);
    }

    /// A circle touching a rectangle's top and bottom edges between their ends pinches the
    /// rest of the rectangle into a left and a right part.
    #[test]
    fn circle_tangent_to_lines_between_their_ends() {
        let pi = std::f64::consts::PI;
        let mut s = Sketch::default();
        rect(&mut s, "r", 0.0, 0.0, 40.0, 20.0);
        circle(&mut s, "k", 20.0, 10.0, 10.0);
        let side = 400.0 - 50.0 * pi;
        assert_areas_in_every_pose(&s, &[side, side, 100.0 * pi]);
    }

    /// A line ending where it touches a circle tangentially, closed into a D by the diameter.
    #[test]
    fn line_tangent_to_a_circle_at_its_end() {
        let pi = std::f64::consts::PI;
        let mut s = Sketch::default();
        s.points.extend([
            p("a", -30.0, 10.0),
            p("b", 0.0, 10.0),
            p("c", 0.0, -10.0),
            p("d", -30.0, -10.0),
        ]);
        for (id, a, b) in [
            ("top", "a", "b"),
            ("dia", "b", "c"),
            ("bot", "c", "d"),
            ("left", "d", "a"),
        ] {
            s.entities.push(l(id, a, b));
        }
        circle(&mut s, "k", 0.0, 0.0, 10.0);
        let half = pi * 50.0;
        assert_areas_in_every_pose(&s, &[600.0 - half, half, half]);
    }

    /// Two circles touching from outside and two touching from inside.
    #[test]
    fn circles_tangent_to_each_other() {
        let pi = std::f64::consts::PI;
        let mut s = Sketch::default();
        circle(&mut s, "a", 0.0, 0.0, 10.0);
        circle(&mut s, "b", 15.0, 0.0, 5.0);
        assert_areas_in_every_pose(&s, &[100.0 * pi, 25.0 * pi]);
        let mut s = Sketch::default();
        circle(&mut s, "a", 0.0, 0.0, 10.0);
        circle(&mut s, "b", -5.0, 0.0, 5.0);
        assert_areas_in_every_pose(&s, &[75.0 * pi, 25.0 * pi]);
    }

    /// Arcs meeting tangentially at their ends: an S of two half circles closed by a line,
    /// and a rounded rectangle from lines and quarter arcs.
    #[test]
    fn arcs_tangent_at_their_ends() {
        let pi = std::f64::consts::PI;
        let mut s = Sketch::default();
        s.points.extend([
            p("c1", 0.0, 0.0),
            p("c2", 20.0, 0.0),
            p("a", -10.0, 0.0),
            p("m", 10.0, 0.0),
            p("b", 30.0, 0.0),
        ]);
        s.entities.push(Entity::Arc {
            id: "up".into(),
            center: "c1".into(),
            start: "m".into(),
            end: "a".into(),
        });
        s.entities.push(Entity::Arc {
            id: "down".into(),
            center: "c2".into(),
            start: "m".into(),
            end: "b".into(),
        });
        s.entities.push(l("base", "a", "b"));
        // The upper half circle over [-10, 10] and the lower one under [10, 30].
        assert_areas_in_every_pose(&s, &[50.0 * pi, 50.0 * pi]);

        let (w, h, r) = (40.0, 30.0, 5.0);
        let mut s = Sketch::default();
        s.points.extend([
            p("s0", r, 0.0),
            p("s1", w - r, 0.0),
            p("e0", w, r),
            p("e1", w, h - r),
            p("n0", w - r, h),
            p("n1", r, h),
            p("w0", 0.0, h - r),
            p("w1", 0.0, r),
            p("csw", r, r),
            p("cse", w - r, r),
            p("cne", w - r, h - r),
            p("cnw", r, h - r),
        ]);
        for (id, a, b) in [
            ("ls", "s0", "s1"),
            ("le", "e0", "e1"),
            ("ln", "n0", "n1"),
            ("lw", "w0", "w1"),
        ] {
            s.entities.push(l(id, a, b));
        }
        for (id, c, a, b) in [
            ("ase", "cse", "s1", "e0"),
            ("ane", "cne", "e1", "n0"),
            ("anw", "cnw", "n1", "w0"),
            ("asw", "csw", "w1", "s0"),
        ] {
            s.entities.push(Entity::Arc {
                id: id.into(),
                center: c.into(),
                start: a.into(),
                end: b.into(),
            });
        }
        assert_areas_in_every_pose(&s, &[w * h - (4.0 - pi) * r * r]);
    }

    /// The textbook rounded rectangle: two crossing rectangles and a circle at each corner,
    /// tangent to both rectangles' sides at their corners.
    #[test]
    fn rounded_rectangle_from_circles() {
        let pi = std::f64::consts::PI;
        let (w, h, r) = (40.0, 30.0, 5.0);
        let mut s = Sketch::default();
        rect(&mut s, "a", 0.0, r, w, h - r);
        rect(&mut s, "b", r, 0.0, w - r, h);
        for (id, x, y) in [
            ("k1", r, r),
            ("k2", w - r, r),
            ("k3", w - r, h - r),
            ("k4", r, h - r),
        ] {
            circle(&mut s, id, x, y, r);
        }
        let q = pi * r * r / 4.0;
        let mut want = vec![q; 16];
        want.extend([
            r * (h - 2.0 * r) - 2.0 * q,
            r * (h - 2.0 * r) - 2.0 * q,
            r * (w - 2.0 * r) - 2.0 * q,
            r * (w - 2.0 * r) - 2.0 * q,
            (w - 2.0 * r) * (h - 2.0 * r) - 4.0 * q,
        ]);
        assert_areas_in_every_pose(&s, &want);
    }

    /// A solved tangency is off by a hair either way; it must still touch at one point.
    #[test]
    fn near_tangency_touches_at_one_point() {
        let pi = std::f64::consts::PI;
        for e in [-1e-10, 1e-10, -3e-9, 3e-9] {
            let mut s = Sketch::default();
            rect(&mut s, "r", 0.0, 0.0, 40.0, 20.0);
            circle(&mut s, "k", 20.0, 10.0, 10.0 + e);
            let rs = regions(&s, &[]);
            assert_eq!(rs.len(), 3, "{e}: {:?}", areas(&rs));
            assert!(rs.iter().all(|r| r.holes.is_empty()), "{e}");
            assert!(
                (rs[0].area - 100.0 * pi).abs() < 1e-6,
                "{e}: {:?}",
                areas(&rs)
            );

            let mut s = Sketch::default();
            circle(&mut s, "a", 0.0, 0.0, 10.0);
            circle(&mut s, "b", 15.0 + e, 0.0, 5.0);
            circle(&mut s, "c", -5.0 + e, 0.0, 5.0);
            let rs = regions(&s, &[]);
            let got = areas(&rs);
            assert_eq!(got.len(), 3, "{e}: {got:?}");
            for (g, w) in got.iter().zip([75.0 * pi, 25.0 * pi, 25.0 * pi]) {
                assert!((g - w).abs() < 1e-6, "{e}: {got:?}");
            }
        }
    }

    /// 3D-02: a pentagon, its 0.4 inward offset, and a ten-point star whose tips are the inner
    /// pentagon's corners. The star meets the inner outline only at those points: the inner
    /// outline was nested as a hole of the star (a probe on a tip read as inside it), not of the rim.
    #[test]
    fn star_touching_an_inner_outline_at_its_tips() {
        let d = |a: f64| a.to_radians();
        let (r, notch) = (10.0, 3.9);
        let ri = (r * d(36.0).cos() - 0.4) / d(36.0).cos();
        let mut s = Sketch::default();
        for k in 0..5 {
            let t = d(90.0 + 72.0 * k as f64);
            s.points.push(p(&format!("o{k}"), r * t.cos(), r * t.sin()));
            s.points
                .push(p(&format!("i{k}"), ri * t.cos(), ri * t.sin()));
            let n = d(126.0 + 72.0 * k as f64);
            s.points
                .push(p(&format!("n{k}"), notch * n.cos(), notch * n.sin()));
        }
        for k in 0..5 {
            let j = (k + 1) % 5;
            s.entities
                .push(l(&format!("lo{k}"), &format!("o{k}"), &format!("o{j}")));
            s.entities
                .push(l(&format!("li{k}"), &format!("i{k}"), &format!("i{j}")));
            // Notch k sits between tips k and k+1.
            s.entities
                .push(l(&format!("sa{k}"), &format!("i{k}"), &format!("n{k}")));
            s.entities
                .push(l(&format!("sb{k}"), &format!("n{k}"), &format!("i{j}")));
        }
        let pent = |rr: f64| 2.5 * rr * rr * d(72.0).sin();
        let star = 5.0 * ri * notch * d(36.0).sin();
        let gap = (pent(ri) - star) / 5.0;
        let mut want = vec![star, pent(r) - pent(ri)];
        want.extend([gap; 5]);
        assert_areas_in_every_pose(&s, &want);
        let rim = regions(&s, &[])
            .into_iter()
            .find(|r| !r.holes.is_empty())
            .expect("the rim has the inner outline as its hole");
        assert!((rim.area - (pent(r) - pent(ri))).abs() < 1e-9);
    }

    /// Areas of `s`'s regions, largest first.
    fn areas_of(s: &Sketch) -> Vec<f64> {
        areas(&regions(s, &[]))
    }

    fn round3(v: f64) -> f64 {
        (v * 1000.0).round() / 1000.0
    }

    /// 2D-44 (2d-d-01): a line from a point on one side of a quad to the opposite side, its end
    /// typed with 3 decimals (1e-4 short of the edge). It splits the quad as the exact one does.
    #[test]
    fn a_line_ending_a_hair_off_an_edge_splits_the_region() {
        let c30 = (std::f64::consts::PI / 6.0).cos();
        let quad = |e: [f64; 2]| {
            let mut s = Sketch::default();
            s.points.extend([
                p("a", -75.98076211353316, -25.0),
                p("b", -93.30127018922192, -35.0),
                p("c", -85.80127018922192, -47.99038105676659),
                p("d", -45.98076211353316, -25.0),
                p("s", -80.31088913245534, -27.5),
                p("e", e[0], e[1]),
            ]);
            for (id, a, b) in [("l1", "a", "b"), ("l2", "b", "c"), ("l3", "c", "d")] {
                s.entities.push(l(id, a, b));
            }
            s.entities.push(l("l4", "d", "a"));
            s.entities.push(l("l5", "s", "e"));
            s
        };
        let exact = [-80.31088913245534 + 7.5, -27.5 - 15.0 * c30];
        let want = areas_of(&quad(exact));
        assert_eq!(want.len(), 2, "{want:?}");
        // Short of the edge (typed), past it (overshoot), and a hair off sideways.
        for e in [
            [round3(exact[0]), round3(exact[1])],
            [exact[0] + 0.0005, exact[1] - 0.000866],
            [exact[0] - 0.0012, exact[1] + 0.0002],
        ] {
            assert_areas_within(&quad(e), &want, 1e-4);
        }
        // Far enough off to be a real gap: no split.
        assert_eq!(
            areas_of(&quad([exact[0] - 0.05, exact[1] + 0.0866])).len(),
            1
        );
    }

    /// 3da-10 / 3D-27: an arc's end and the next line's start, typed, are 1e-5 apart: one
    /// closed outline, and the arc keeps its radius.
    #[test]
    fn ends_a_hair_apart_join() {
        let pi = std::f64::consts::PI;
        let mut s = Sketch::default();
        s.points.extend([
            p("c", 0.0, 0.0),
            p("a", 10.0, 0.0),
            p("b", -10.0, 0.0),
            p("b2", -10.0 + 1e-5, 3e-6),
            p("a2", 10.0 - 4e-6, -6e-6),
        ]);
        s.entities.push(Entity::Arc {
            id: "arc".into(),
            center: "c".into(),
            start: "a".into(),
            end: "b".into(),
        });
        s.entities.push(l("base", "b2", "a2"));
        assert_areas_within(&s, &[50.0 * pi], 1e-5);
        let rs = regions(&s, &[]);
        for g in &rs[0].outer.segs {
            if let Seg::Arc {
                a, b, center, r, ..
            } = g
            {
                assert!((dist(*a, *center) - r).abs() < 1e-9);
                assert!((dist(*b, *center) - r).abs() < 1e-9);
            }
        }
    }

    /// 3D-15 foot flange (3d-b-06): a Ø70 boss and two Ø30 lobes joined by four tangent
    /// lines whose ends are typed to 3 decimals. The lines bound the outline as the exact
    /// tangent lines do.
    #[test]
    fn tangent_lines_typed_onto_circles_bound_the_outline() {
        let flange = |round: bool| {
            let (sn, cs) = (20.0 / 29.0, 21.0 / 29.0);
            let q = |v: f64| if round { round3(v) } else { v };
            let mut s = Sketch::default();
            circle(&mut s, "boss", 35.0, 0.0, 35.0);
            circle(&mut s, "west", 6.0, 0.0, 15.0);
            circle(&mut s, "east", 64.0, 0.0, 15.0);
            for (k, (sx, sy)) in [(1.0, 1.0), (1.0, -1.0), (-1.0, 1.0), (-1.0, -1.0)]
                .into_iter()
                .enumerate()
            {
                // The lobe at 35 + 29·sx; the outward normal (−sx·sin, sy·cos) of the tangent.
                let n = [sx * sn, sy * cs];
                let (lc, bc) = (35.0 + 29.0 * sx, 35.0);
                let a = [lc + 15.0 * n[0], 15.0 * n[1]];
                let b = [bc + 35.0 * n[0], 35.0 * n[1]];
                let (pa, pb) = (format!("t{k}a"), format!("t{k}b"));
                s.points.push(p(&pa, q(a[0]), q(a[1])));
                s.points.push(p(&pb, q(b[0]), q(b[1])));
                s.entities.push(l(&format!("t{k}"), &pa, &pb));
            }
            s
        };
        let exact = regions(&flange(false), &[]);
        let webs = exact
            .iter()
            .filter(|r| r.id.split('+').any(|e| e.len() == 2 && e.starts_with('t')))
            .count();
        assert_eq!(webs, 4, "{exact:?}");
        assert_areas_within(&flange(true), &areas(&exact), 1e-4);
        assert!(exact.iter().all(|r| r.area > 1.0), "{:?}", areas(&exact));
    }

    /// 3D-12 cam plate (3da-05): R80 and R40 circles, an R180 circle around both touching
    /// each from outside it, an R75 touching both from outside them. The plate's middle is
    /// one region between all four, and every disc piece is its own.
    #[test]
    fn cam_plate_of_tangent_circles() {
        let b: [f64; 2] = [181.865, 105.0];
        let d = b[0].hypot(b[1]);
        let u = [b[0] / d, b[1] / d];
        let centre = |d1: f64, d2: f64, side: f64| {
            let x = (d1 * d1 - d2 * d2 + d * d) / (2.0 * d);
            let h = (d1 * d1 - x * x).sqrt() * side;
            [x * u[0] - h * u[1], x * u[1] + h * u[0]]
        };
        let (big, small) = (centre(100.0, 140.0, -1.0), centre(155.0, 115.0, -1.0));
        let mut s = Sketch::default();
        circle(&mut s, "c1", 0.0, 0.0, 80.0);
        circle(&mut s, "c3", b[0], b[1], 40.0);
        circle(&mut s, "c5", big[0], big[1], 180.0);
        circle(&mut s, "c6", small[0], small[1], 75.0);
        let rs = regions(&s, &[]);
        let ids: Vec<&str> = rs.iter().map(|r| r.id.as_str()).collect();
        let pi = std::f64::consts::PI;
        let middle = rs
            .iter()
            .find(|r| r.id == "c1+c3+c5+c6")
            .unwrap_or_else(|| panic!("{ids:?}"));
        // The outline less the two discs (the outline traced as a 400-point polygon: 44437.9).
        assert!(
            (middle.area + 6400.0 * pi + 1600.0 * pi - 44440.0).abs() < 10.0,
            "{}",
            middle.area
        );
        assert!(rs.iter().all(|r| r.area > 1.0), "{ids:?} {:?}", areas(&rs));
        let total: f64 = rs.iter().map(|r| r.area).sum();
        let mut pieces = areas(&rs);
        pieces.sort_by(f64::total_cmp);
        assert_areas_within(&s, &pieces, 1e-6);
        assert!((total - 32400.0 * pi).abs() < 1e-6 * total, "{total}");
    }

    /// 3D-03 (3da-05): an arc ending where it touches a circle, its centre a solve's hair too
    /// close (the two cross twice, 3e-3 apart). No sliver between them, same regions as exact.
    #[test]
    fn an_arc_ending_tangent_on_a_circle_leaves_no_sliver() {
        let shape = |off: f64| {
            let mut s = Sketch::default();
            circle(&mut s, "hub", 0.0, 0.0, 10.0);
            s.points.extend([
                p("ac", 25.0 - off, 0.0),
                p("a0", 25.0 - off, 15.0),
                p("a1", 10.0, 0.0),
                p("top", 0.0, 15.0),
                p("rim", 0.0, 10.0),
            ]);
            s.entities.push(Entity::Arc {
                id: "arc".into(),
                center: "ac".into(),
                start: "a0".into(),
                end: "a1".into(),
            });
            s.entities.push(l("lt", "a0", "top"));
            s.entities.push(l("ll", "top", "rim"));
            s
        };
        let want = areas_of(&shape(0.0));
        assert_eq!(want.len(), 2, "{want:?}");
        assert_areas_within(&shape(2e-7), &want, 1e-6);
    }

    // ------------------------------------------------------------ regions_within (face edges)

    /// The edges of a 20 × 20 face from (0, 0), as `regions_within` takes them (ids apart from
    /// the sketch's), optionally with a round hole of radius `hole` at (15, 15).
    fn face(hole: Option<f64>) -> Sketch {
        let mut b = Sketch::default();
        rect(&mut b, "~", 0.0, 0.0, 20.0, 20.0);
        if let Some(r) = hole {
            circle(&mut b, "~h", 15.0, 15.0, r);
        }
        b
    }

    fn line(s: &mut Sketch, id: &str, a: [f64; 2], b: [f64; 2]) {
        let (pa, pb) = (format!("{id}a"), format!("{id}b"));
        s.points.extend([p(&pa, a[0], a[1]), p(&pb, b[0], b[1])]);
        s.entities.push(l(id, &pa, &pb));
    }

    fn sorted_areas(rs: &[Region]) -> Vec<f64> {
        let mut a = areas(rs);
        a.sort_by(f64::total_cmp);
        a
    }

    #[test]
    fn a_line_from_edge_to_edge_splits_the_face() {
        let mut s = Sketch::default();
        line(&mut s, "cut", [10.0, 0.0], [10.0, 20.0]);
        assert!(regions(&s, &[]).is_empty());
        let rs = regions_within(&s, &[], Some(&face(None)));
        assert_eq!(rs.len(), 2, "{rs:#?}");
        for r in &rs {
            assert!((r.area - 200.0).abs() < 1e-9, "{}", r.area);
            assert!(r.holes.is_empty());
            assert!(r.id.split('+').any(|e| e == "cut"), "{}", r.id);
            assert!(r.id.split('+').any(|e| e.starts_with('~')), "{}", r.id);
        }
        assert_ne!(rs[0].id, rs[1].id);
        // Each half's point is inside it, so a click there picks it.
        let xs: Vec<f64> = rs.iter().map(|r| r.inside[0]).collect();
        assert!(
            xs.iter().any(|&x| x < 10.0) && xs.iter().any(|&x| x > 10.0),
            "{xs:?}"
        );
    }

    #[test]
    fn crossing_lines_make_four_pieces_and_a_typed_hair_short_end_still_cuts() {
        let mut s = Sketch::default();
        line(&mut s, "v", [10.0, 0.0004], [10.0, 19.9996]);
        line(&mut s, "h", [0.0, 5.0], [20.0, 5.0]);
        let rs = regions_within(&s, &[], Some(&face(None)));
        let a = sorted_areas(&rs);
        assert_eq!(a.len(), 4, "{a:?}");
        for (got, want) in a.iter().zip([50.0, 50.0, 150.0, 150.0]) {
            assert!((got - want).abs() < 1e-2, "{a:?}");
        }
    }

    #[test]
    fn an_arc_across_a_corner_cuts_the_corner_off() {
        let mut s = Sketch::default();
        // Counter-clockwise from (15, 20) round (20, 20) to (20, 15): through the face.
        s.points
            .extend([p("o", 20.0, 20.0), p("s", 15.0, 20.0), p("e", 20.0, 15.0)]);
        s.entities.push(Entity::Arc {
            id: "arc".into(),
            center: "o".into(),
            start: "s".into(),
            end: "e".into(),
        });
        let rs = regions_within(&s, &[], Some(&face(None)));
        let a = sorted_areas(&rs);
        let quarter = std::f64::consts::PI * 25.0 / 4.0;
        assert_eq!(a.len(), 2, "{rs:#?}");
        assert!(
            (a[0] - quarter).abs() < 1e-6 && (a[1] - (400.0 - quarter)).abs() < 1e-6,
            "{a:?}"
        );
    }

    #[test]
    fn a_shape_on_an_edge_keeps_its_id_and_cuts_the_rest_off() {
        let mut s = Sketch::default();
        rect(&mut s, "r", 5.0, 0.0, 10.0, 6.0);
        let alone = regions(&s, &[]);
        let rs = regions_within(&s, &[], Some(&face(None)));
        assert_eq!(rs.len(), 2, "{rs:#?}");
        let tab = rs
            .iter()
            .find(|r| (r.area - 30.0).abs() < 1e-9)
            .expect("the rectangle");
        assert_eq!(
            tab.id, alone[0].id,
            "the side on the edge stays the sketch's"
        );
        let rest = rs
            .iter()
            .find(|r| (r.area - 370.0).abs() < 1e-9)
            .expect("the rest of the face");
        assert!(rest.holes.is_empty());
    }

    #[test]
    fn edges_no_curve_reaches_change_nothing() {
        let b = face(Some(2.0));
        // Nothing drawn: no region (the face itself stays a face pick).
        assert!(regions_within(&Sketch::default(), &[], Some(&b)).is_empty());
        // A lone circle, a rectangle with a hole, and a rectangle round the whole face.
        let mut s = Sketch::default();
        circle(&mut s, "k", 5.0, 5.0, 2.0);
        rect(&mut s, "p", 2.0, 10.0, 9.0, 18.0);
        circle(&mut s, "q", 5.0, 14.0, 1.0);
        rect(&mut s, "big", -10.0, -10.0, 30.0, 30.0);
        let want = regions(&s, &[]);
        assert_eq!(want.len(), 4, "{want:#?}");
        assert_eq!(regions_within(&s, &[], Some(&b)), want);
    }

    #[test]
    fn a_hole_in_the_face_stays_a_hole_of_the_half_around_it() {
        let mut s = Sketch::default();
        line(&mut s, "cut", [10.0, 0.0], [10.0, 20.0]);
        let rs = regions_within(&s, &[], Some(&face(Some(2.0))));
        assert_eq!(rs.len(), 2, "{rs:#?}");
        let right = rs.iter().find(|r| r.inside[0] > 10.0).unwrap();
        let left = rs.iter().find(|r| r.inside[0] < 10.0).unwrap();
        assert_eq!(right.holes.len(), 1);
        assert!(
            (right.area - (200.0 - std::f64::consts::PI * 4.0)).abs() < 1e-6,
            "{}",
            right.area
        );
        assert!(left.holes.is_empty() && (left.area - 200.0).abs() < 1e-9);
        // A line into the hole: the hole's disk is no region; the face round it is one, as if
        // its edges were drawn.
        let mut s = Sketch::default();
        line(&mut s, "in", [15.0, 0.0], [15.0, 13.0]);
        let rs = regions_within(&s, &[], Some(&face(Some(2.0))));
        assert_eq!(rs.len(), 1, "{rs:#?}");
        assert!((rs[0].area - (400.0 - std::f64::consts::PI * 4.0)).abs() < 1e-6);
    }
}
