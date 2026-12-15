//! 2D geometric constraint solver for sketches.
//!
//! Unknowns are point coordinates, circle radii and ellipse ratios, plus one
//! parameter per point held on a spline (where on the curve it sits). Each
//! constraint contributes
//! residual equations; we minimise ‖r(x)‖² with Levenberg–Marquardt using a
//! Jacobian built per constraint (only the few parameters each touches are
//! perturbed). After solving, an SVD of the Jacobian gives the remaining
//! degrees of freedom, which points are fully constrained, and whether the
//! system is redundant or inconsistent.

pub mod curve;
mod orient;
pub mod regions;

use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::rc::Rc;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub id: String,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub fixed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Entity {
    Line {
        id: String,
        p1: String,
        p2: String,
    },
    Circle {
        id: String,
        center: String,
        r: f64,
    },
    /// Counter-clockwise arc from `start` to `end`; both ends stay on one radius.
    Arc {
        id: String,
        center: String,
        start: String,
        end: String,
    },
    /// Ellipse: `major` is the end of its major axis (the axis can point
    /// anywhere), `ratio` is minor ÷ major radius (a solved value, like a
    /// circle's `r`). `minor`, when present, is a point the solver keeps at
    /// the end of the minor axis, a quarter turn counter-clockwise from
    /// `major`, so it can be dimensioned and snapped to.
    Ellipse {
        id: String,
        center: String,
        major: String,
        ratio: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        minor: Option<String>,
    },
    /// Counter-clockwise piece of an ellipse from `start` to `end`; both ends
    /// stay on the ellipse.
    EllipticalArc {
        id: String,
        center: String,
        major: String,
        ratio: f64,
        start: String,
        end: String,
    },
    /// B-spline through `points` (`interpolate`) or with `points` as its
    /// control polygon. The curve always runs from the first point to the last.
    Spline {
        id: String,
        points: Vec<String>,
        #[serde(default = "default_degree")]
        degree: usize,
        #[serde(default)]
        interpolate: bool,
    },
}

fn default_degree() -> usize {
    3
}

impl Entity {
    pub fn id(&self) -> &str {
        match self {
            Entity::Line { id, .. }
            | Entity::Circle { id, .. }
            | Entity::Arc { id, .. }
            | Entity::Ellipse { id, .. }
            | Entity::EllipticalArc { id, .. }
            | Entity::Spline { id, .. } => id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Constraint {
    Coincident {
        a: String,
        b: String,
    },
    Fix {
        p: String,
        x: f64,
        y: f64,
    },
    Horizontal {
        line: String,
    },
    Vertical {
        line: String,
    },
    Parallel {
        a: String,
        b: String,
    },
    Perpendicular {
        a: String,
        b: String,
    },
    /// Angle from line `a` to line `b`, degrees (counter-clockwise).
    Angle {
        a: String,
        b: String,
        deg: f64,
    },
    Distance {
        a: String,
        b: String,
        d: f64,
    },
    HDistance {
        a: String,
        b: String,
        d: f64,
    },
    VDistance {
        a: String,
        b: String,
        d: f64,
    },
    Length {
        line: String,
        d: f64,
    },
    /// Equal length (lines) or equal radius (circles/arcs).
    Equal {
        a: String,
        b: String,
    },
    Radius {
        circle: String,
        r: f64,
    },
    Diameter {
        circle: String,
        d: f64,
    },
    PointOnLine {
        p: String,
        line: String,
    },
    PointOnCircle {
        p: String,
        circle: String,
    },
    Midpoint {
        p: String,
        line: String,
    },
    /// `a` and `b` mirror each other across `line`.
    Symmetric {
        a: String,
        b: String,
        line: String,
    },
    Concentric {
        a: String,
        b: String,
    },
    /// Line–circle or circle–circle tangency; two circles touch internally
    /// or externally, whichever the drawing is nearer when solved (the side
    /// then stays: orient.rs); line–ellipse tangency anywhere along the line. Where one of the two is
    /// an elliptical arc or a spline, the tangency is at the end it shares
    /// with the other (same point, coincident, or on it).
    Tangent {
        a: String,
        b: String,
    },
    /// Distance from point `p` to the (infinite) line through `line`.
    PointLineDistance {
        p: String,
        line: String,
        d: f64,
    },
    /// Distance between two lines, measured from the middle of `b` to the
    /// line through `a`; the distance between parallel lines.
    LineDistance {
        a: String,
        b: String,
        d: f64,
    },
    /// The angle from line `a` to `b` equals the angle from `c` to `d`
    /// (counter-clockwise, as `Angle` measures it).
    EqualAngle {
        a: String,
        b: String,
        c: String,
        d: String,
    },
    /// Major radius of an ellipse or elliptical arc.
    MajorRadius {
        ellipse: String,
        r: f64,
    },
    /// Minor radius of an ellipse or elliptical arc.
    MinorRadius {
        ellipse: String,
        r: f64,
    },
    /// `p` lies on curve `curve`: a line, circle, arc, ellipse, elliptical
    /// arc (on its whole ellipse) or spline (within its ends).
    PointOnCurve {
        p: String,
        curve: String,
    },
    /// Curvature continuity (G2) where `a` and `b` meet (an end of one on an
    /// end of the other, or on it): tangent there with the same curvature.
    /// `g3` also matches the rate the curvature changes along the curve. For
    /// a spline against a line, arc, circle, ellipse or another spline.
    Curvature {
        a: String,
        b: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        g3: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Sketch {
    pub points: Vec<Point>,
    pub entities: Vec<Entity>,
    pub constraints: Vec<Constraint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// All constraints satisfied, some freedom left.
    UnderConstrained,
    /// All constraints satisfied, no freedom left.
    FullyConstrained,
    /// Constraints satisfied but some are redundant (fine to keep, worth flagging).
    Redundant,
    /// Constraints contradict each other; the solver could not satisfy them.
    Conflicting,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SolveResult {
    pub status: Status,
    /// Remaining degrees of freedom.
    pub dof: usize,
    pub sketch: Sketch,
    /// Largest absolute residual after solving.
    pub max_residual: f64,
    pub iterations: usize,
    /// Indices of constraints that are not satisfied (conflict candidates).
    pub unsatisfied: Vec<usize>,
    /// Point ids whose position is fully determined.
    pub constrained_points: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum SketchError {
    #[error("unknown reference `{0}`")]
    UnknownRef(String),
    #[error("`{0}` has the wrong type for this constraint")]
    WrongType(String),
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct SolveOptions {
    pub max_iterations: usize,
    pub tolerance: f64,
}

// ---------------------------------------------------------------- compiled form

/// A parameter is either free (index into the unknown vector) or a constant.
#[derive(Debug, Clone, Copy)]
enum P {
    Free(usize),
    Const(f64),
}

#[derive(Debug, Clone, Copy)]
struct Pt {
    x: P,
    y: P,
}

#[derive(Debug, Clone)]
enum Ent {
    Line(Pt, Pt),
    Circle(Pt, P),
    /// Centre, start, end.
    Arc(Pt, Pt, Pt),
    /// Centre, major-axis end, ratio, and the ends of an elliptical arc.
    Ellipse(Pt, Pt, P, Option<(Pt, Pt)>),
    Spline(Rc<SplineDef>),
}

#[derive(Debug)]
struct SplineDef {
    pts: Vec<Pt>,
    degree: usize,
    interpolate: bool,
}

impl SplineDef {
    fn curve(&self, v: &dyn Fn(P) -> f64) -> Option<curve::BSpline> {
        let pts: Vec<[f64; 2]> = self.pts.iter().map(|p| [v(p.x), v(p.y)]).collect();
        curve::spline_curve(&pts, self.degree, self.interpolate)
    }
    fn params(&self) -> Vec<P> {
        self.pts.iter().flat_map(|p| [p.x, p.y]).collect()
    }
}

/// An ellipse's carrier, read through the parameter accessor.
#[derive(Debug, Clone, Copy)]
struct Ell {
    c: Pt,
    m: Pt,
    k: P,
}

impl Ell {
    fn params(&self) -> Vec<P> {
        vec![self.c.x, self.c.y, self.m.x, self.m.y, self.k]
    }
    /// (centre, major vector, ratio)
    fn get(&self, v: &dyn Fn(P) -> f64) -> ([f64; 2], [f64; 2], f64) {
        let c = [v(self.c.x), v(self.c.y)];
        (c, [v(self.m.x) - c[0], v(self.m.y) - c[1]], v(self.k))
    }
    /// Signed distance-like residual of `q` from the ellipse: zero on it.
    fn on(&self, v: &dyn Fn(P) -> f64, q: Pt) -> f64 {
        let (c, a, k) = self.get(v);
        let r = norm(a).max(1e-12);
        let d = [v(q.x) - c[0], v(q.y) - c[1]];
        let u = dot(d, a) / r;
        let w = cross(a, d) / r;
        u.hypot(w / k.abs().max(1e-12)) - r
    }
    /// Tangent direction at the point of the ellipse at `q`'s angle.
    fn tangent_at(&self, v: &dyn Fn(P) -> f64, q: [f64; 2]) -> [f64; 2] {
        let (c, a, k) = self.get(v);
        curve::ellipse_deriv(a, k, curve::ellipse_param(c, a, k, q))
    }
}

/// Residuals of one constraint, given a parameter accessor.
type ResidualFn = Box<dyn Fn(&dyn Fn(P) -> f64) -> Vec<f64>>;

/// One residual group with the free parameters it depends on.
struct Eqn {
    constraint: usize,
    params: Vec<usize>,
    f: ResidualFn,
}

struct Compiled {
    x0: Vec<f64>,
    eqns: Vec<Eqn>,
    point_params: Vec<(String, Option<usize>, Option<usize>)>,
    radius_slots: Vec<(usize, usize)>, // (entity index, param index)
    ratio_slots: Vec<(usize, usize)>,  // (entity index, param index)
}

/// `drawn` is the sketch whose geometry decides the kind of each two-circle
/// tangency (internal or external): `s` itself, or the sketch before a drag.
fn compile(s: &Sketch, drawn: &Sketch) -> Result<Compiled, SketchError> {
    let mut x0 = Vec::new();
    let mut pts: HashMap<&str, Pt> = HashMap::new();
    let mut point_params = Vec::new();
    for p in &s.points {
        let pt = if p.fixed {
            point_params.push((p.id.clone(), None, None));
            Pt {
                x: P::Const(p.x),
                y: P::Const(p.y),
            }
        } else {
            x0.push(p.x);
            x0.push(p.y);
            let i = x0.len() - 2;
            point_params.push((p.id.clone(), Some(i), Some(i + 1)));
            Pt {
                x: P::Free(i),
                y: P::Free(i + 1),
            }
        };
        pts.insert(&p.id, pt);
    }
    let pt = |id: &str| {
        pts.get(id)
            .copied()
            .ok_or_else(|| SketchError::UnknownRef(id.to_string()))
    };
    let mut ents: HashMap<&str, Ent> = HashMap::new();
    let mut radius_slots = Vec::new();
    let mut ratio_slots = Vec::new();
    let mut eqns: Vec<Eqn> = Vec::new();
    for (ei, e) in s.entities.iter().enumerate() {
        let ent = match e {
            Entity::Line { p1, p2, .. } => Ent::Line(pt(p1)?, pt(p2)?),
            Entity::Circle { center, r, .. } => {
                x0.push(*r);
                radius_slots.push((ei, x0.len() - 1));
                Ent::Circle(pt(center)?, P::Free(x0.len() - 1))
            }
            Entity::Arc {
                center, start, end, ..
            } => {
                let (c, a, b) = (pt(center)?, pt(start)?, pt(end)?);
                // Implicit: both ends on the same radius.
                eqns.push(Eqn {
                    constraint: usize::MAX,
                    params: free(&[c.x, c.y, a.x, a.y, b.x, b.y]),
                    f: Box::new(move |v| vec![dist(v, a, c) - dist(v, b, c)]),
                });
                Ent::Arc(c, a, b)
            }
            Entity::Ellipse {
                center,
                major,
                ratio,
                minor,
                ..
            } => {
                x0.push(*ratio);
                ratio_slots.push((ei, x0.len() - 1));
                let el = Ell {
                    c: pt(center)?,
                    m: pt(major)?,
                    k: P::Free(x0.len() - 1),
                };
                if let Some(minor) = minor {
                    // Implicit: the minor point sits at the end of the minor axis.
                    let q = pt(minor)?;
                    let mut ps = el.params();
                    ps.extend([q.x, q.y]);
                    eqns.push(Eqn {
                        constraint: usize::MAX,
                        params: free(&ps),
                        f: Box::new(move |v| {
                            let (c, a, k) = el.get(v);
                            let b = curve::ellipse_minor(a, k);
                            vec![v(q.x) - (c[0] + b[0]), v(q.y) - (c[1] + b[1])]
                        }),
                    });
                }
                Ent::Ellipse(el.c, el.m, el.k, None)
            }
            Entity::EllipticalArc {
                center,
                major,
                ratio,
                start,
                end,
                ..
            } => {
                x0.push(*ratio);
                ratio_slots.push((ei, x0.len() - 1));
                let el = Ell {
                    c: pt(center)?,
                    m: pt(major)?,
                    k: P::Free(x0.len() - 1),
                };
                let (a, b) = (pt(start)?, pt(end)?);
                // Implicit: both ends on the ellipse.
                let mut ps = el.params();
                ps.extend([a.x, a.y, b.x, b.y]);
                eqns.push(Eqn {
                    constraint: usize::MAX,
                    params: free(&ps),
                    f: Box::new(move |v| vec![el.on(v, a), el.on(v, b)]),
                });
                Ent::Ellipse(el.c, el.m, el.k, Some((a, b)))
            }
            Entity::Spline {
                points,
                degree,
                interpolate,
                ..
            } => Ent::Spline(Rc::new(SplineDef {
                pts: points.iter().map(|p| pt(p)).collect::<Result<_, _>>()?,
                degree: *degree,
                interpolate: *interpolate,
            })),
        };
        ents.insert(e.id(), ent);
    }
    let ent = |id: &str| {
        ents.get(id)
            .cloned()
            .ok_or_else(|| SketchError::UnknownRef(id.to_string()))
    };
    let line = |id: &str| match ent(id)? {
        Ent::Line(a, b) => Ok((a, b)),
        _ => Err(SketchError::WrongType(id.to_string())),
    };
    // Circle-like: (center, radius accessor)
    let round = |id: &str| -> Result<(Pt, Radius), SketchError> {
        match ent(id)? {
            Ent::Circle(c, r) => Ok((c, Radius::Param(r))),
            Ent::Arc(c, a, _) => Ok((c, Radius::ToPoint(a))),
            _ => Err(SketchError::WrongType(id.to_string())),
        }
    };
    let ellipse = |id: &str| match ent(id)? {
        Ent::Ellipse(c, m, k, _) => Ok(Ell { c, m, k }),
        _ => Err(SketchError::WrongType(id.to_string())),
    };
    let centre = |id: &str| match ent(id)? {
        Ent::Circle(c, _) | Ent::Arc(c, ..) | Ent::Ellipse(c, ..) => Ok(c),
        _ => Err(SketchError::WrongType(id.to_string())),
    };
    // Only tangencies with the newer curve kinds need it: build it on first use.
    let shared = std::cell::OnceCell::new();

    for (ci, c) in s.constraints.iter().enumerate() {
        let (params, f): (Vec<P>, ResidualFn) = match c.clone() {
            Constraint::Coincident { a, b } => {
                let (a, b) = (pt(&a)?, pt(&b)?);
                (
                    vec![a.x, a.y, b.x, b.y],
                    Box::new(move |v| vec![v(a.x) - v(b.x), v(a.y) - v(b.y)]),
                )
            }
            Constraint::Fix { p, x, y } => {
                let p = pt(&p)?;
                (
                    vec![p.x, p.y],
                    Box::new(move |v| vec![v(p.x) - x, v(p.y) - y]),
                )
            }
            Constraint::Horizontal { line: l } => {
                let (a, b) = line(&l)?;
                (vec![a.y, b.y], Box::new(move |v| vec![v(a.y) - v(b.y)]))
            }
            Constraint::Vertical { line: l } => {
                let (a, b) = line(&l)?;
                (vec![a.x, b.x], Box::new(move |v| vec![v(a.x) - v(b.x)]))
            }
            Constraint::Parallel { a, b } => {
                let (l1, l2) = (line(&a)?, line(&b)?);
                (
                    pts4(l1, l2),
                    Box::new(move |v| {
                        let (d1, d2) = (dir(v, l1), dir(v, l2));
                        vec![cross(d1, d2) / (norm(d1) * norm(d2)).max(1e-12)]
                    }),
                )
            }
            Constraint::Perpendicular { a, b } => {
                let (l1, l2) = (line(&a)?, line(&b)?);
                (
                    pts4(l1, l2),
                    Box::new(move |v| {
                        let (d1, d2) = (dir(v, l1), dir(v, l2));
                        vec![dot(d1, d2) / (norm(d1) * norm(d2)).max(1e-12)]
                    }),
                )
            }
            Constraint::Angle { a, b, deg } => {
                let (l1, l2) = (line(&a)?, line(&b)?);
                let target = deg.to_radians();
                (
                    pts4(l1, l2),
                    Box::new(move |v| vec![wrap_pi(angle_between(v, l1, l2) - target)]),
                )
            }
            Constraint::EqualAngle { a, b, c, d } => {
                let (l1, l2, l3, l4) = (line(&a)?, line(&b)?, line(&c)?, line(&d)?);
                let mut ps = pts4(l1, l2);
                ps.extend(pts4(l3, l4));
                (
                    ps,
                    Box::new(move |v| {
                        vec![wrap_pi(angle_between(v, l1, l2) - angle_between(v, l3, l4))]
                    }),
                )
            }
            Constraint::Distance { a, b, d } => {
                let (a, b) = (pt(&a)?, pt(&b)?);
                (
                    vec![a.x, a.y, b.x, b.y],
                    Box::new(move |v| vec![dist(v, a, b) - d]),
                )
            }
            Constraint::HDistance { a, b, d } => {
                let (a, b) = (pt(&a)?, pt(&b)?);
                (
                    vec![a.x, b.x],
                    Box::new(move |v| vec![(v(b.x) - v(a.x)) - d]),
                )
            }
            Constraint::VDistance { a, b, d } => {
                let (a, b) = (pt(&a)?, pt(&b)?);
                (
                    vec![a.y, b.y],
                    Box::new(move |v| vec![(v(b.y) - v(a.y)) - d]),
                )
            }
            Constraint::PointLineDistance { p, line: l, d } => {
                let p = pt(&p)?;
                let (a, b) = line(&l)?;
                (
                    vec![p.x, p.y, a.x, a.y, b.x, b.y],
                    Box::new(move |v| vec![signed_to_line(v, p, (a, b)).abs() - d]),
                )
            }
            Constraint::LineDistance { a, b, d } => {
                let (l1, l2) = (line(&a)?, line(&b)?);
                (
                    pts4(l1, l2),
                    Box::new(move |v| {
                        let s = (signed_to_line(v, l2.0, l1) + signed_to_line(v, l2.1, l1)) / 2.0;
                        vec![s.abs() - d]
                    }),
                )
            }
            Constraint::Length { line: l, d } => {
                let (a, b) = line(&l)?;
                (
                    vec![a.x, a.y, b.x, b.y],
                    Box::new(move |v| vec![dist(v, a, b) - d]),
                )
            }
            Constraint::Equal { a, b } => match (ent(&a)?, ent(&b)?) {
                (Ent::Line(a1, a2), Ent::Line(b1, b2)) => (
                    pts4((a1, a2), (b1, b2)),
                    Box::new(move |v| vec![dist(v, a1, a2) - dist(v, b1, b2)]),
                ),
                _ => {
                    let ((c1, r1), (c2, r2)) = (round(&a)?, round(&b)?);
                    let mut ps = vec![c1.x, c1.y, c2.x, c2.y];
                    ps.extend(r1.params());
                    ps.extend(r2.params());
                    (ps, Box::new(move |v| vec![r1.get(v, c1) - r2.get(v, c2)]))
                }
            },
            Constraint::Radius { circle, r } | Constraint::Diameter { circle, d: r } => {
                let r = if matches!(c, Constraint::Diameter { .. }) {
                    r / 2.0
                } else {
                    r
                };
                let (cc, rad) = round(&circle)?;
                let mut ps = vec![cc.x, cc.y];
                ps.extend(rad.params());
                (ps, Box::new(move |v| vec![rad.get(v, cc) - r]))
            }
            Constraint::MajorRadius { ellipse: e, r } => {
                let el = ellipse(&e)?;
                (
                    el.params(),
                    Box::new(move |v| vec![dist(v, el.m, el.c) - r]),
                )
            }
            Constraint::MinorRadius { ellipse: e, r } => {
                let el = ellipse(&e)?;
                (
                    el.params(),
                    Box::new(move |v| vec![dist(v, el.m, el.c) * v(el.k).abs() - r]),
                )
            }
            Constraint::PointOnLine { p, line: l } => {
                let p = pt(&p)?;
                let (a, b) = line(&l)?;
                (
                    vec![p.x, p.y, a.x, a.y, b.x, b.y],
                    Box::new(move |v| {
                        let d = dir(v, (a, b));
                        vec![cross(d, [v(p.x) - v(a.x), v(p.y) - v(a.y)]) / norm(d).max(1e-12)]
                    }),
                )
            }
            Constraint::PointOnCircle { p, circle } => {
                let p = pt(&p)?;
                let (cc, rad) = round(&circle)?;
                let mut ps = vec![p.x, p.y, cc.x, cc.y];
                ps.extend(rad.params());
                (ps, Box::new(move |v| vec![dist(v, p, cc) - rad.get(v, cc)]))
            }
            Constraint::PointOnCurve { p, curve: cv } => {
                let q = pt(&p)?;
                match ent(&cv)? {
                    Ent::Line(a, b) => (
                        vec![q.x, q.y, a.x, a.y, b.x, b.y],
                        Box::new(move |v| vec![signed_to_line(v, q, (a, b))]),
                    ),
                    Ent::Circle(..) | Ent::Arc(..) => {
                        let (cc, rad) = round(&cv)?;
                        let mut ps = vec![q.x, q.y, cc.x, cc.y];
                        ps.extend(rad.params());
                        (ps, Box::new(move |v| vec![dist(v, q, cc) - rad.get(v, cc)]))
                    }
                    Ent::Ellipse(c, m, k, _) => {
                        let el = Ell { c, m, k };
                        let mut ps = el.params();
                        ps.extend([q.x, q.y]);
                        (ps, Box::new(move |v| vec![el.on(v, q)]))
                    }
                    Ent::Spline(sp) => {
                        // Where on the curve the point sits is an unknown of its own.
                        let u0 = {
                            let start = |pp: P| match pp {
                                P::Free(i) => x0[i],
                                P::Const(k) => k,
                            };
                            sp.curve(&start)
                                .map(|bs| bs.closest([start(q.x), start(q.y)]))
                                .unwrap_or(0.5)
                        };
                        x0.push(u0);
                        let u = P::Free(x0.len() - 1);
                        let mut ps = sp.params();
                        ps.extend([q.x, q.y, u]);
                        (
                            ps,
                            Box::new(move |v| match sp.curve(v) {
                                Some(bs) => {
                                    let at = bs.point(v(u));
                                    vec![at[0] - v(q.x), at[1] - v(q.y)]
                                }
                                None => vec![0.0, 0.0],
                            }),
                        )
                    }
                }
            }
            Constraint::Midpoint { p, line: l } => {
                let p = pt(&p)?;
                let (a, b) = line(&l)?;
                (
                    vec![p.x, p.y, a.x, a.y, b.x, b.y],
                    Box::new(move |v| {
                        vec![
                            v(p.x) - (v(a.x) + v(b.x)) / 2.0,
                            v(p.y) - (v(a.y) + v(b.y)) / 2.0,
                        ]
                    }),
                )
            }
            Constraint::Symmetric { a, b, line: l } => {
                let (p, q) = (pt(&a)?, pt(&b)?);
                let (l1, l2) = line(&l)?;
                (
                    vec![p.x, p.y, q.x, q.y, l1.x, l1.y, l2.x, l2.y],
                    Box::new(move |v| {
                        let d = dir(v, (l1, l2));
                        let n = norm(d).max(1e-12);
                        let m = [
                            (v(p.x) + v(q.x)) / 2.0 - v(l1.x),
                            (v(p.y) + v(q.y)) / 2.0 - v(l1.y),
                        ];
                        let pq = [v(q.x) - v(p.x), v(q.y) - v(p.y)];
                        vec![cross(d, m) / n, dot(d, pq) / n]
                    }),
                )
            }
            Constraint::Concentric { a, b } => {
                let (c1, c2) = (centre(&a)?, centre(&b)?);
                (
                    vec![c1.x, c1.y, c2.x, c2.y],
                    Box::new(move |v| vec![v(c1.x) - v(c2.x), v(c1.y) - v(c2.y)]),
                )
            }
            Constraint::Curvature { a, b, g3 } => {
                let (ea, eb) = (ent(&a)?, ent(&b)?);
                let shared = shared.get_or_init(|| SharedEnds::new(s));
                let Some((p, ia, ib)) = shared.meet(&a, &b) else {
                    return Err(SketchError::WrongType(format!(
                        "{a}/{b}: curvature is matched only where the two curves meet"
                    )));
                };
                let q = pt(&p)?;
                let mut ps = ent_params(&ea);
                ps.extend(ent_params(&eb));
                ps.extend([q.x, q.y]);
                (
                    ps,
                    Box::new(move |v| {
                        let at = [v(q.x), v(q.y)];
                        let (ta, ka, da, la) = jet(&ea, v, at, ia);
                        let (tb, kb, db, lb) = jet(&eb, v, at, ib);
                        // Signed curvature flips with the direction of travel; its rate
                        // along the curve does not (both signs turn over together).
                        let sg = if dot(ta, tb) < 0.0 { -1.0 } else { 1.0 };
                        // Made dimensionless by the curves' size, so a residual near
                        // zero means a joint smooth to the eye at any scale.
                        let l = (la + lb) / 2.0;
                        let mut r = vec![cross(ta, tb), (ka - sg * kb) * l];
                        if g3 {
                            r.push((da - db) * l * l);
                        }
                        r
                    }),
                )
            }
            Constraint::Tangent { a, b } => {
                let (ea, eb) = (ent(&a)?, ent(&b)?);
                let new_kind = |e: &Ent| matches!(e, Ent::Ellipse(..) | Ent::Spline(..));
                if new_kind(&ea) || new_kind(&eb) {
                    let shared = shared.get_or_init(|| SharedEnds::new(s));
                    tangent_new(&a, &ea, &b, &eb, shared, &pt)?
                } else {
                    match (ea, eb) {
                        (Ent::Line(l1, l2), _) | (_, Ent::Line(l1, l2)) => {
                            let other = if matches!(ent(&a)?, Ent::Line(..)) {
                                b
                            } else {
                                a
                            };
                            let (cc, rad) = round(&other)?;
                            let mut ps = vec![l1.x, l1.y, l2.x, l2.y, cc.x, cc.y];
                            ps.extend(rad.params());
                            (
                                ps,
                                Box::new(move |v| {
                                    let d = dir(v, (l1, l2));
                                    let dist_line =
                                        (cross(d, [v(cc.x) - v(l1.x), v(cc.y) - v(l1.y)])
                                            / norm(d).max(1e-12))
                                        .abs();
                                    vec![dist_line - rad.get(v, cc)]
                                }),
                            )
                        }
                        _ => {
                            let ((c1, r1), (c2, r2)) = (round(&a)?, round(&b)?);
                            let mut ps = vec![c1.x, c1.y, c2.x, c2.y];
                            ps.extend(r1.params());
                            ps.extend(r2.params());
                            // A radius solved negative still draws its size.
                            let inside = internal_tangency(drawn, &a, &b);
                            (
                                ps,
                                Box::new(move |v| {
                                    let (r1, r2) = (r1.get(v, c1).abs(), r2.get(v, c2).abs());
                                    let touch = if inside { (r1 - r2).abs() } else { r1 + r2 };
                                    vec![dist(v, c1, c2) - touch]
                                }),
                            )
                        }
                    }
                }
            }
        };
        eqns.push(Eqn {
            constraint: ci,
            params: free(&params),
            f,
        });
    }
    Ok(Compiled {
        x0,
        eqns,
        point_params,
        radius_slots,
        ratio_slots,
    })
}

/// Whether circles or arcs `a` and `b` of `s` are nearer touching inside
/// than outside: a new tangency keeps the side it was drawn on. A sketch
/// solved before reads the same, since its centres are then exactly one or
/// the other distance apart.
fn internal_tangency(s: &Sketch, a: &str, b: &str) -> bool {
    let at = |id: &str| s.points.iter().find(|p| p.id == id).map(|p| [p.x, p.y]);
    let round = |id: &str| -> Option<([f64; 2], f64)> {
        match s.entities.iter().find(|e| e.id() == id)? {
            Entity::Circle { center, r, .. } => Some((at(center)?, r.abs())),
            Entity::Arc { center, start, .. } => {
                let (c, p) = (at(center)?, at(start)?);
                Some((c, norm([p[0] - c[0], p[1] - c[1]])))
            }
            _ => None,
        }
    };
    let (Some((c1, r1)), Some((c2, r2))) = (round(a), round(b)) else {
        return false;
    };
    let d = norm([c2[0] - c1[0], c2[1] - c1[1]]);
    (d - (r1 - r2).abs()).abs() < (d - (r1 + r2)).abs()
}

/// Which points of the sketch are the same place by construction: tied by a
/// coincidence, or held on a curve. Read once per compile so a tangency with
/// an elliptical arc or a spline can find the end it is meant at.
struct SharedEnds {
    class: HashMap<String, String>,
    /// (point class, entity id) for every point held on an entity.
    on: Vec<(String, String)>,
    ends: HashMap<String, Vec<String>>,
}

impl SharedEnds {
    fn new(s: &Sketch) -> Self {
        let mut parent: HashMap<String, String> = HashMap::new();
        fn find(p: &HashMap<String, String>, a: &str) -> String {
            let mut r = a.to_string();
            while let Some(n) = p.get(&r) {
                if *n == r {
                    break;
                }
                r = n.clone();
            }
            r
        }
        for c in &s.constraints {
            if let Constraint::Coincident { a, b } = c {
                let (ra, rb) = (find(&parent, a), find(&parent, b));
                if ra != rb {
                    parent.insert(ra, rb);
                }
            }
        }
        let class: HashMap<String, String> = s
            .points
            .iter()
            .map(|p| (p.id.clone(), find(&parent, &p.id)))
            .collect();
        let cls = |id: &str| class.get(id).cloned().unwrap_or_else(|| id.to_string());
        let on = s
            .constraints
            .iter()
            .filter_map(|c| match c {
                Constraint::PointOnLine { p, line } => Some((cls(p), line.clone())),
                Constraint::PointOnCircle { p, circle } => Some((cls(p), circle.clone())),
                Constraint::PointOnCurve { p, curve } => Some((cls(p), curve.clone())),
                _ => None,
            })
            .collect();
        let ends = s
            .entities
            .iter()
            .map(|e| {
                let v = match e {
                    Entity::Line { p1, p2, .. } => vec![p1.clone(), p2.clone()],
                    Entity::Arc { start, end, .. } | Entity::EllipticalArc { start, end, .. } => {
                        vec![start.clone(), end.clone()]
                    }
                    Entity::Spline { points, .. } if points.len() >= 2 => {
                        vec![points[0].clone(), points[points.len() - 1].clone()]
                    }
                    _ => vec![],
                };
                (e.id().to_string(), v)
            })
            .collect();
        SharedEnds { class, on, ends }
    }

    fn cls(&self, id: &str) -> String {
        self.class
            .get(id)
            .cloned()
            .unwrap_or_else(|| id.to_string())
    }

    /// A point where `x` and `y` meet by construction: an end of one that is
    /// an end of the other or held on it. Returns the point id and, for each
    /// of x and y, which end it is (0 start, 1 end), if it is one.
    fn meet(&self, x: &str, y: &str) -> Option<(String, Option<usize>, Option<usize>)> {
        let none = Vec::new();
        let (xe, ye) = (
            self.ends.get(x).unwrap_or(&none),
            self.ends.get(y).unwrap_or(&none),
        );
        for (i, p) in xe.iter().enumerate() {
            let c = self.cls(p);
            if let Some(j) = ye.iter().position(|q| self.cls(q) == c) {
                return Some((p.clone(), Some(i), Some(j)));
            }
        }
        for (i, p) in xe.iter().enumerate() {
            let c = self.cls(p);
            if self.on.iter().any(|(pc, e)| *pc == c && e == y) {
                return Some((p.clone(), Some(i), None));
            }
        }
        for (j, q) in ye.iter().enumerate() {
            let c = self.cls(q);
            if self.on.iter().any(|(pc, e)| *pc == c && e == x) {
                return Some((q.clone(), None, Some(j)));
            }
        }
        None
    }
}

/// Unit tangent of entity `e` at the point `q` (on it), or at its end `end`.
fn tangent_of(e: &Ent, v: &dyn Fn(P) -> f64, q: [f64; 2], end: Option<usize>) -> [f64; 2] {
    let t = match e {
        Ent::Line(a, b) => dir(v, (*a, *b)),
        Ent::Circle(c, _) | Ent::Arc(c, ..) => [-(q[1] - v(c.y)), q[0] - v(c.x)],
        Ent::Ellipse(c, m, k, _) => Ell {
            c: *c,
            m: *m,
            k: *k,
        }
        .tangent_at(v, q),
        Ent::Spline(sp) => match sp.curve(v) {
            Some(bs) => {
                let u = match end {
                    Some(0) => 0.0,
                    Some(_) => 1.0,
                    None => bs.closest(q),
                };
                bs.deriv(u)
            }
            None => [1.0, 0.0],
        },
    };
    let n = norm(t).max(1e-12);
    [t[0] / n, t[1] / n]
}

/// Unit tangent, signed curvature and its rate per unit length of entity `e`
/// at `q` (on it) or at its end `end`, all in the entity's own direction,
/// and the speed of its parameter there (its size, roughly).
fn jet(
    e: &Ent,
    v: &dyn Fn(P) -> f64,
    q: [f64; 2],
    end: Option<usize>,
) -> ([f64; 2], f64, f64, f64) {
    let (d1, d2, d3) = match e {
        Ent::Line(a, b) => (dir(v, (*a, *b)), [0.0; 2], [0.0; 2]),
        Ent::Circle(c, _) | Ent::Arc(c, ..) => {
            let r = [q[0] - v(c.x), q[1] - v(c.y)];
            // Sketch circles and arcs run counter-clockwise.
            ([-r[1], r[0]], [-r[0], -r[1]], [r[1], -r[0]])
        }
        Ent::Ellipse(c, m, k, _) => {
            let (c, a, k) = Ell {
                c: *c,
                m: *m,
                k: *k,
            }
            .get(v);
            let t = curve::ellipse_param(c, a, k, q);
            let d1 = curve::ellipse_deriv(a, k, t);
            (d1, curve::ellipse_deriv2(a, k, t), [-d1[0], -d1[1]])
        }
        Ent::Spline(sp) => match sp.curve(v) {
            Some(bs) => {
                let u = match end {
                    Some(0) => 0.0,
                    Some(_) => 1.0,
                    None => bs.closest(q),
                };
                let d = bs.derivs(u, 3);
                (d[1], d[2], d[3])
            }
            None => ([1.0, 0.0], [0.0; 2], [0.0; 2]),
        },
    };
    let s = norm(d1).max(1e-12);
    let k = cross(d1, d2) / s.powi(3);
    let dk = (cross(d1, d3) / s.powi(3) - 3.0 * cross(d1, d2) * dot(d1, d2) / s.powi(5)) / s;
    ([d1[0] / s, d1[1] / s], k, dk, s)
}

fn ent_params(e: &Ent) -> Vec<P> {
    match e {
        Ent::Line(a, b) => vec![a.x, a.y, b.x, b.y],
        Ent::Circle(c, r) => vec![c.x, c.y, *r],
        Ent::Arc(c, a, b) => vec![c.x, c.y, a.x, a.y, b.x, b.y],
        Ent::Ellipse(c, m, k, ends) => {
            let mut v = vec![c.x, c.y, m.x, m.y, *k];
            if let Some((a, b)) = ends {
                v.extend([a.x, a.y, b.x, b.y]);
            }
            v
        }
        Ent::Spline(sp) => sp.params(),
    }
}

/// A tangency where one side is an ellipse, an elliptical arc or a spline.
fn tangent_new(
    a: &str,
    ea: &Ent,
    b: &str,
    eb: &Ent,
    shared: &SharedEnds,
    pt: &dyn Fn(&str) -> Result<Pt, SketchError>,
) -> Result<(Vec<P>, ResidualFn), SketchError> {
    let mut ps = ent_params(ea);
    ps.extend(ent_params(eb));
    if let Some((p, ia, ib)) = shared.meet(a, b) {
        // Tangent where they meet: the directions there are parallel. One
        // equation with a gradient of its own, so a shared end reads as one
        // degree of freedom removed rather than as a redundancy.
        let q = pt(&p)?;
        ps.extend([q.x, q.y]);
        let (ea, eb) = (ea.clone(), eb.clone());
        return Ok((
            ps,
            Box::new(move |v| {
                let at = [v(q.x), v(q.y)];
                vec![cross(
                    tangent_of(&ea, v, at, ia),
                    tangent_of(&eb, v, at, ib),
                )]
            }),
        ));
    }
    let (l, el) = match (ea, eb) {
        (Ent::Line(p1, p2), Ent::Ellipse(c, m, k, _))
        | (Ent::Ellipse(c, m, k, _), Ent::Line(p1, p2)) => (
            (*p1, *p2),
            Ell {
                c: *c,
                m: *m,
                k: *k,
            },
        ),
        _ => {
            return Err(SketchError::WrongType(format!(
                "{a}/{b}: a spline or elliptical arc is tangent only where it meets the other curve"
            )))
        }
    };
    // A line touches an ellipse where its distance from the centre equals the
    // ellipse's extent along the line's normal (its support function).
    Ok((
        ps,
        Box::new(move |v| {
            let (c, ax, k) = el.get(v);
            let d = dir(v, l);
            let nd = norm(d).max(1e-12);
            let n = [-d[1] / nd, d[0] / nd];
            let r = norm(ax).max(1e-12);
            let u = [ax[0] / r, ax[1] / r];
            let (nu, nw) = (dot(n, u), cross(u, n));
            let h = (r * nu).hypot(r * k * nw);
            let off = dot(n, [v(l.0.x) - c[0], v(l.0.y) - c[1]]);
            vec![off.abs() - h]
        }),
    ))
}

/// Counter-clockwise angle from line `l1` to `l2`, in (-π, π].
fn angle_between(v: &dyn Fn(P) -> f64, l1: (Pt, Pt), l2: (Pt, Pt)) -> f64 {
    let (d1, d2) = (dir(v, l1), dir(v, l2));
    cross(d1, d2).atan2(dot(d1, d2))
}

fn wrap_pi(mut e: f64) -> f64 {
    while e > std::f64::consts::PI {
        e -= std::f64::consts::TAU;
    }
    while e < -std::f64::consts::PI {
        e += std::f64::consts::TAU;
    }
    e
}

/// Signed distance from `p` to the line through `l` (positive on its left).
fn signed_to_line(v: &dyn Fn(P) -> f64, p: Pt, l: (Pt, Pt)) -> f64 {
    let d = dir(v, l);
    cross(d, [v(p.x) - v(l.0.x), v(p.y) - v(l.0.y)]) / norm(d).max(1e-12)
}

#[derive(Debug, Clone, Copy)]
enum Radius {
    Param(P),
    ToPoint(Pt),
}

impl Radius {
    fn get(&self, v: &dyn Fn(P) -> f64, center: Pt) -> f64 {
        match *self {
            Radius::Param(r) => v(r),
            Radius::ToPoint(p) => dist(v, p, center),
        }
    }
    fn params(&self) -> Vec<P> {
        match *self {
            Radius::Param(r) => vec![r],
            Radius::ToPoint(p) => vec![p.x, p.y],
        }
    }
}

fn free(ps: &[P]) -> Vec<usize> {
    let mut out: Vec<usize> = ps
        .iter()
        .filter_map(|p| if let P::Free(i) = p { Some(*i) } else { None })
        .collect();
    out.sort_unstable();
    out.dedup();
    out
}

fn pts4(a: (Pt, Pt), b: (Pt, Pt)) -> Vec<P> {
    vec![a.0.x, a.0.y, a.1.x, a.1.y, b.0.x, b.0.y, b.1.x, b.1.y]
}

fn dir(v: &dyn Fn(P) -> f64, l: (Pt, Pt)) -> [f64; 2] {
    [v(l.1.x) - v(l.0.x), v(l.1.y) - v(l.0.y)]
}
fn dist(v: &dyn Fn(P) -> f64, a: Pt, b: Pt) -> f64 {
    (v(a.x) - v(b.x)).hypot(v(a.y) - v(b.y))
}
fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn norm(a: [f64; 2]) -> f64 {
    a[0].hypot(a[1])
}

// ---------------------------------------------------------------- solver

fn eval_eqn(e: &Eqn, x: &[f64]) -> Vec<f64> {
    let v = |p: P| match p {
        P::Free(i) => x[i],
        P::Const(k) => k,
    };
    (e.f)(&v)
}

/// Independent sub-problem: equations that share parameters (transitively).
struct Component {
    params: Vec<usize>,
    eqns: Vec<usize>,
}

fn components(c: &Compiled, n: usize) -> (Vec<Component>, Vec<usize>) {
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(p: &mut [usize], mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i];
        }
        i
    }
    for e in &c.eqns {
        for w in e.params.windows(2) {
            let (a, b) = (find(&mut parent, w[0]), find(&mut parent, w[1]));
            if a != b {
                parent[a] = b;
            }
        }
    }
    let mut by_root: HashMap<usize, Component> = HashMap::new();
    let mut constant_eqns = Vec::new();
    for (ei, e) in c.eqns.iter().enumerate() {
        match e.params.first() {
            Some(&p0) => {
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
            None => constant_eqns.push(ei),
        }
    }
    for i in 0..n {
        let r = find(&mut parent, i);
        if let Some(comp) = by_root.get_mut(&r) {
            comp.params.push(i);
        }
    }
    let mut comps: Vec<Component> = by_root.into_values().collect();
    comps.sort_by_key(|c| c.params[0]);
    (comps, constant_eqns)
}

/// Jacobian of a component (rows: its equations' residuals, cols: its params).
fn jacobian(
    c: &Compiled,
    comp: &Component,
    col: &HashMap<usize, usize>,
    x: &mut [f64],
    rows: usize,
) -> DMatrix<f64> {
    let mut j = DMatrix::zeros(rows, comp.params.len());
    let mut row = 0;
    for &ei in &comp.eqns {
        let e = &c.eqns[ei];
        let mut m = 0;
        for &pi in &e.params {
            let h = 1e-7 * x[pi].abs().max(1.0);
            let orig = x[pi];
            x[pi] = orig + h;
            let fp = eval_eqn(e, x);
            x[pi] = orig - h;
            let fm = eval_eqn(e, x);
            x[pi] = orig;
            m = fp.len();
            for k in 0..m {
                j[(row + k, col[&pi])] = (fp[k] - fm[k]) / (2.0 * h);
            }
        }
        if e.params.is_empty() {
            m = eval_eqn(e, x).len();
        }
        row += m;
    }
    j
}

fn comp_residuals(c: &Compiled, comp: &Component, x: &[f64]) -> DVector<f64> {
    DVector::from_vec(
        comp.eqns
            .iter()
            .flat_map(|&ei| eval_eqn(&c.eqns[ei], x))
            .collect(),
    )
}

/// Sparse Jacobian of a component as (row, local col, value) triplets.
fn jacobian_triplets(
    c: &Compiled,
    comp: &Component,
    col: &HashMap<usize, usize>,
    x: &mut [f64],
) -> Vec<(usize, usize, f64)> {
    let mut out = Vec::new();
    let mut row = 0;
    for &ei in &comp.eqns {
        let e = &c.eqns[ei];
        let mut m = 0;
        for &pi in &e.params {
            let h = 1e-7 * x[pi].abs().max(1.0);
            let orig = x[pi];
            x[pi] = orig + h;
            let fp = eval_eqn(e, x);
            x[pi] = orig - h;
            let fm = eval_eqn(e, x);
            x[pi] = orig;
            m = fp.len();
            for k in 0..m {
                let d = (fp[k] - fm[k]) / (2.0 * h);
                if d != 0.0 {
                    out.push((row + k, col[&pi], d));
                }
            }
        }
        if e.params.is_empty() {
            m = eval_eqn(e, x).len();
        }
        row += m;
    }
    out
}

/// Levenberg–Marquardt on one component; updates `x` in place.
///
/// Normal equations are accumulated from the sparse Jacobian and solved with
/// a sparse Cholesky factorisation, so cost scales with constraint locality
/// rather than n³.
fn solve_component(
    c: &Compiled,
    comp: &Component,
    x: &mut [f64],
    max_it: usize,
    tol: f64,
) -> usize {
    solve_component_shifted(c, comp, x, max_it, tol, None)
}

/// As `solve_component`, solving F(x) = `shift` instead of F(x) = 0: one
/// step of orient.rs's continuation. The Jacobian does not depend on it.
fn solve_component_shifted(
    c: &Compiled,
    comp: &Component,
    x: &mut [f64],
    max_it: usize,
    tol: f64,
    shift: Option<&DVector<f64>>,
) -> usize {
    use nalgebra_sparse::{factorization::CscCholesky, CooMatrix, CscMatrix};
    let col: HashMap<usize, usize> = comp
        .params
        .iter()
        .enumerate()
        .map(|(k, &p)| (p, k))
        .collect();
    let n = comp.params.len();
    let res = |x: &[f64]| match shift {
        Some(s) => comp_residuals(c, comp, x) - s,
        None => comp_residuals(c, comp, x),
    };
    let mut r = res(x);
    let mut lambda = 1e-3;
    let mut it = 0;
    while it < max_it && r.amax() > tol {
        it += 1;
        let trip = jacobian_triplets(c, comp, &col, x);
        // Group entries by row, then accumulate JᵀJ (as a map) and Jᵀr.
        let mut by_row: HashMap<usize, Vec<(usize, f64)>> = HashMap::new();
        for &(rw, cl, v) in &trip {
            by_row.entry(rw).or_default().push((cl, v));
        }
        let mut jtj: HashMap<(usize, usize), f64> = HashMap::new();
        let mut g = DVector::zeros(n);
        for (rw, entries) in &by_row {
            for &(a, va) in entries {
                g[a] += va * r[*rw];
                for &(b, vb) in entries {
                    *jtj.entry((a, b)).or_insert(0.0) += va * vb;
                }
            }
        }
        let diag: Vec<f64> = (0..n)
            .map(|i| jtj.get(&(i, i)).copied().unwrap_or(0.0))
            .collect();
        let mut improved = false;
        for _ in 0..10 {
            let mut coo = CooMatrix::new(n, n);
            for (&(a, b), &v) in &jtj {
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
            let saved: Vec<f64> = comp.params.iter().map(|&p| x[p]).collect();
            for (k, &p) in comp.params.iter().enumerate() {
                x[p] += delta[(k, 0)];
            }
            let rn = res(x);
            if rn.norm_squared() < r.norm_squared() {
                r = rn;
                lambda = (lambda / 3.0).max(1e-12);
                improved = true;
                break;
            }
            for (k, &p) in comp.params.iter().enumerate() {
                x[p] = saved[k];
            }
            lambda *= 4.0;
        }
        if !improved {
            break;
        }
    }
    it
}

/// Solve the sketch, starting from its current positions.
pub fn solve(sketch: &Sketch, opts: SolveOptions) -> Result<SolveResult, SketchError> {
    solve_inner(sketch, opts, true)
}

fn solve_inner(
    sketch: &Sketch,
    opts: SolveOptions,
    analyse: bool,
) -> Result<SolveResult, SketchError> {
    solve_from(sketch, opts, analyse, None, true)
}

/// `before`, when given, is where the points were before the caller moved
/// some (a drag): arcs keep the orientation they had there (orient.rs).
/// `edit`: a one-off solve (not a drag frame), where a solve that stops
/// short is worth retrying in steps (orient.rs).
fn solve_from(
    sketch: &Sketch,
    opts: SolveOptions,
    analyse: bool,
    before: Option<&Sketch>,
    edit: bool,
) -> Result<SolveResult, SketchError> {
    let max_it = if opts.max_iterations == 0 {
        100
    } else {
        opts.max_iterations
    };
    let tol = if opts.tolerance == 0.0 {
        1e-10
    } else {
        opts.tolerance
    };
    let c = compile(sketch, before.unwrap_or(sketch))?;
    let n = c.x0.len();
    let mut x = c.x0.clone();
    let (comps, constant_eqns) = components(&c, n);
    let mut iterations = 0;
    let x_before = before.map(|b| orient::start_at(&c, b));
    for (comp, guard) in comps.iter().zip(orient::guards(sketch, &c, &comps)) {
        let it = orient::solve_kept(
            &c,
            comp,
            &mut x,
            (max_it, tol),
            &guard,
            x_before.as_deref(),
            edit,
        );
        iterations = iterations.max(it);
    }

    // Satisfaction per constraint.
    let sat_tol = tol.max(1e-8);
    let mut unsatisfied = Vec::new();
    let mut max_residual = 0.0f64;
    for e in &c.eqns {
        let worst = eval_eqn(e, &x).iter().fold(0.0f64, |m, r| m.max(r.abs()));
        max_residual = max_residual.max(worst);
        if worst > sat_tol
            && e.constraint != usize::MAX
            && unsatisfied.last() != Some(&e.constraint)
        {
            unsatisfied.push(e.constraint);
        }
    }
    let _ = constant_eqns;

    // Rank / null-space analysis per component.
    let mut dof = n - comps.iter().map(|k| k.params.len()).sum::<usize>(); // untouched params are free
    let mut redundant = false;
    let mut moving: Vec<bool> = (0..n)
        .map(|i| !comps.iter().any(|k| k.params.contains(&i)))
        .collect();
    if analyse {
        for comp in &comps {
            let col: HashMap<usize, usize> = comp
                .params
                .iter()
                .enumerate()
                .map(|(k, &p)| (p, k))
                .collect();
            let rows = comp_residuals(&c, comp, &x).len();
            let j = jacobian(&c, comp, &col, &mut x, rows);
            let (rank, null) = rank_and_null_space(&j);
            dof += comp.params.len() - rank;
            redundant |= rows > rank;
            for (k, &p) in comp.params.iter().enumerate() {
                moving[p] = (0..null.ncols()).any(|q| null[(k, q)].abs() > 1e-6);
            }
        }
    }
    let status = if max_residual > sat_tol {
        Status::Conflicting
    } else if redundant {
        Status::Redundant
    } else if dof == 0 {
        Status::FullyConstrained
    } else {
        Status::UnderConstrained
    };
    let constrained_points = if analyse {
        c.point_params
            .iter()
            .filter(|(_, ix, iy)| !ix.is_some_and(|i| moving[i]) && !iy.is_some_and(|i| moving[i]))
            .map(|(id, _, _)| id.clone())
            .collect()
    } else {
        Vec::new()
    };

    let mut out = sketch.clone();
    for (p, (_, ix, iy)) in out.points.iter_mut().zip(&c.point_params) {
        if let (Some(ix), Some(iy)) = (ix, iy) {
            p.x = x[*ix];
            p.y = x[*iy];
        }
    }
    for (ei, pi) in &c.radius_slots {
        if let Entity::Circle { r, .. } = &mut out.entities[*ei] {
            *r = x[*pi];
        }
    }
    for (ei, pi) in &c.ratio_slots {
        if let Entity::Ellipse { ratio, .. } | Entity::EllipticalArc { ratio, .. } =
            &mut out.entities[*ei]
        {
            *ratio = x[*pi];
        }
    }
    Ok(SolveResult {
        status,
        dof,
        sketch: out,
        max_residual,
        iterations,
        unsatisfied,
        constrained_points,
    })
}

/// Numerical rank of `j` and an orthonormal basis (columns) of its null space.
fn rank_and_null_space(j: &DMatrix<f64>) -> (usize, DMatrix<f64>) {
    let n = j.ncols();
    let jtj = j.transpose() * j;
    let eig = jtj.symmetric_eigen();
    let max_ev = eig.eigenvalues.iter().cloned().fold(0.0f64, f64::max);
    let tol = (max_ev * 1e-12).max(1e-14);
    let mut null_cols = Vec::new();
    let mut rank = 0;
    for k in 0..n {
        if eig.eigenvalues[k] > tol {
            rank += 1;
        } else {
            null_cols.push(eig.eigenvectors.column(k).into_owned());
        }
    }
    let basis = if null_cols.is_empty() {
        DMatrix::zeros(n, 0)
    } else {
        DMatrix::from_columns(&null_cols)
    };
    (rank, basis)
}

/// Move point `id` toward (`x`, `y`) while keeping all constraints satisfied:
/// solves with a temporary fix on the dragged point. Falls back to the
/// closest reachable position when the target is over-constrained.
/// `analyse: false` skips the DOF analysis (use while the mouse moves; analyse on release).
pub fn drag(
    sketch: &Sketch,
    id: &str,
    x: f64,
    y: f64,
    analyse: bool,
) -> Result<SolveResult, SketchError> {
    let mut s = sketch.clone();
    if let Some(p) = s.points.iter_mut().find(|p| p.id == id) {
        p.x = x;
        p.y = y;
    } else {
        return Err(SketchError::UnknownRef(id.to_string()));
    }
    s.constraints.push(Constraint::Fix {
        p: id.to_string(),
        x,
        y,
    });
    let res = solve_from(&s, SolveOptions::default(), false, Some(sketch), false)?;
    let mut s2 = res.sketch;
    s2.constraints.pop();
    // Re-solve without the drag pin: a no-op when the target was reachable,
    // otherwise settles at the closest consistent position.
    let mut out = solve_from(&s2, SolveOptions::default(), analyse, None, false)?;
    out.sketch.constraints.truncate(sketch.constraints.len());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pt(id: &str, x: f64, y: f64) -> Point {
        Point {
            id: id.into(),
            x,
            y,
            fixed: false,
        }
    }
    fn ln(id: &str, a: &str, b: &str) -> Entity {
        Entity::Line {
            id: id.into(),
            p1: a.into(),
            p2: b.into(),
        }
    }

    /// A rough quadrilateral that should become a 40×20 rectangle at the origin.
    fn rectangle() -> Sketch {
        Sketch {
            points: vec![
                pt("a", 0.3, -0.2),
                pt("b", 37.0, 1.0),
                pt("c", 41.0, 23.0),
                pt("d", -2.0, 18.0),
            ],
            entities: vec![
                ln("l1", "a", "b"),
                ln("l2", "b", "c"),
                ln("l3", "c", "d"),
                ln("l4", "d", "a"),
            ],
            constraints: vec![
                Constraint::Fix {
                    p: "a".into(),
                    x: 0.0,
                    y: 0.0,
                },
                Constraint::Horizontal { line: "l1".into() },
                Constraint::Horizontal { line: "l3".into() },
                Constraint::Vertical { line: "l2".into() },
                Constraint::Vertical { line: "l4".into() },
                Constraint::Length {
                    line: "l1".into(),
                    d: 40.0,
                },
                Constraint::Length {
                    line: "l2".into(),
                    d: 20.0,
                },
            ],
        }
    }

    fn get(s: &Sketch, id: &str) -> (f64, f64) {
        let p = s.points.iter().find(|p| p.id == id).unwrap();
        (p.x, p.y)
    }

    #[test]
    fn rectangle_fully_constrained() {
        let r = solve(&rectangle(), SolveOptions::default()).unwrap();
        assert_eq!(r.status, Status::FullyConstrained, "{r:?}");
        assert_eq!(r.dof, 0);
        let (cx, cy) = get(&r.sketch, "c");
        assert!(
            (cx - 40.0).abs() < 1e-8 && (cy - 20.0).abs() < 1e-8,
            "{cx} {cy}"
        );
        assert_eq!(r.constrained_points.len(), 4);
    }

    #[test]
    fn dof_counts_and_partial_constraint() {
        let mut s = rectangle();
        s.constraints.pop(); // drop height → 1 DOF left
        let r = solve(&s, SolveOptions::default()).unwrap();
        assert_eq!(r.status, Status::UnderConstrained);
        assert_eq!(r.dof, 1);
        // a and b are determined, c and d can still slide vertically.
        assert!(r.constrained_points.contains(&"a".to_string()));
        assert!(r.constrained_points.contains(&"b".to_string()));
        assert!(!r.constrained_points.contains(&"c".to_string()));
    }

    #[test]
    fn conflicting_and_redundant() {
        let mut s = rectangle();
        s.constraints.push(Constraint::Length {
            line: "l3".into(),
            d: 55.0,
        }); // contradicts l1 = 40
        let r = solve(&s, SolveOptions::default()).unwrap();
        assert_eq!(r.status, Status::Conflicting);
        assert!(!r.unsatisfied.is_empty());

        let mut s = rectangle();
        s.constraints.push(Constraint::Length {
            line: "l3".into(),
            d: 40.0,
        }); // consistent but redundant
        let r = solve(&s, SolveOptions::default()).unwrap();
        assert_eq!(r.status, Status::Redundant);
    }

    #[test]
    fn circle_tangent_to_line_with_radius() {
        let s = Sketch {
            points: vec![
                Point {
                    id: "a".into(),
                    x: 0.0,
                    y: 0.0,
                    fixed: true,
                },
                Point {
                    id: "b".into(),
                    x: 50.0,
                    y: 0.0,
                    fixed: true,
                },
                pt("c", 10.0, 9.0),
            ],
            entities: vec![
                ln("base", "a", "b"),
                Entity::Circle {
                    id: "k".into(),
                    center: "c".into(),
                    r: 3.0,
                },
            ],
            constraints: vec![
                Constraint::Radius {
                    circle: "k".into(),
                    r: 5.0,
                },
                Constraint::Tangent {
                    a: "base".into(),
                    b: "k".into(),
                },
                Constraint::HDistance {
                    a: "a".into(),
                    b: "c".into(),
                    d: 10.0,
                },
            ],
        };
        let r = solve(&s, SolveOptions::default()).unwrap();
        assert_eq!(r.status, Status::FullyConstrained, "{r:?}");
        let (x, y) = get(&r.sketch, "c");
        assert!(
            (x - 10.0).abs() < 1e-8 && (y.abs() - 5.0).abs() < 1e-8,
            "{x} {y}"
        );
    }

    #[test]
    fn drag_keeps_constraints() {
        let mut s = rectangle();
        s.constraints
            .retain(|c| !matches!(c, Constraint::Length { .. }));
        let r = drag(&s, "c", 60.0, 30.0, true).unwrap();
        let (bx, by) = get(&r.sketch, "b");
        let (cx, cy) = get(&r.sketch, "c");
        assert!((cx - 60.0).abs() < 1e-6 && (cy - 30.0).abs() < 1e-6);
        assert!(
            (bx - 60.0).abs() < 1e-6 && by.abs() < 1e-6,
            "b follows: {bx} {by}"
        );
        assert_eq!(r.sketch.constraints.len(), s.constraints.len());
    }

    /// A typical part sketch with every curve kind: dragging a point must fit
    /// the 8 ms frame budget (CLAUDE.md), checked in release builds.
    #[test]
    fn typical_sketch_drag_budget() {
        let mut s = rectangle();
        s.points.extend([
            pt("ec", 20.0, 10.0),
            pt("em", 28.0, 10.0),
            pt("s0", 0.0, 20.0),
            pt("s1", 8.0, 30.0),
            pt("s2", 25.0, 28.0),
            pt("s3", 40.0, 20.0),
            pt("q", 20.0, 29.0),
        ]);
        s.entities.extend([
            Entity::Ellipse {
                id: "e".into(),
                center: "ec".into(),
                major: "em".into(),
                ratio: 0.5,
                minor: None,
            },
            Entity::Spline {
                id: "sp".into(),
                points: ["s0", "s1", "s2", "s3"].map(String::from).to_vec(),
                degree: 3,
                interpolate: true,
            },
        ]);
        s.constraints.extend([
            Constraint::Coincident {
                a: "s0".into(),
                b: "d".into(),
            },
            Constraint::Coincident {
                a: "s3".into(),
                b: "c".into(),
            },
            Constraint::Tangent {
                a: "sp".into(),
                b: "l2".into(),
            },
            Constraint::PointOnCurve {
                p: "q".into(),
                curve: "sp".into(),
            },
            Constraint::MajorRadius {
                ellipse: "e".into(),
                r: 8.0,
            },
            Constraint::HDistance {
                a: "a".into(),
                b: "ec".into(),
                d: 20.0,
            },
        ]);
        let r = solve(&s, SolveOptions::default()).unwrap();
        assert!(r.max_residual < 1e-9, "{r:?}");
        let mut worst = 0.0f64;
        let mut cur = r.sketch;
        for k in 0..20 {
            let t = std::time::Instant::now();
            let d = drag(
                &cur,
                "s1",
                8.0 + k as f64 * 0.3,
                30.0 + k as f64 * 0.2,
                false,
            )
            .unwrap();
            worst = worst.max(t.elapsed().as_secs_f64() * 1000.0);
            assert!(d.max_residual < 1e-8, "{}", d.max_residual);
            cur = d.sketch;
        }
        eprintln!("typical sketch drag: worst {worst:.2} ms");
        if !cfg!(debug_assertions) {
            assert!(worst < 8.0, "drag took {worst:.2} ms");
        }
    }

    #[test]
    fn performance_many_constraints() {
        // 100 chained horizontal/vertical segments with lengths: 400 unknowns.
        let mut s = Sketch::default();
        for i in 0..=200 {
            s.points
                .push(pt(&format!("p{i}"), i as f64 * 1.1, (i % 3) as f64 * 0.3));
        }
        s.constraints.push(Constraint::Fix {
            p: "p0".into(),
            x: 0.0,
            y: 0.0,
        });
        for i in 0..200 {
            let l = format!("l{i}");
            s.entities
                .push(ln(&l, &format!("p{i}"), &format!("p{}", i + 1)));
            s.constraints.push(if i % 2 == 0 {
                Constraint::Horizontal { line: l.clone() }
            } else {
                Constraint::Vertical { line: l.clone() }
            });
            s.constraints.push(Constraint::Length { line: l, d: 2.0 });
        }
        let t = std::time::Instant::now();
        let fast = solve_inner(&s, SolveOptions::default(), false).unwrap();
        let ms_fast = t.elapsed().as_secs_f64() * 1000.0;
        let t = std::time::Instant::now();
        let r = solve(&s, SolveOptions::default()).unwrap();
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        eprintln!("without analysis: {ms_fast:.1} ms ({} it)", fast.iterations);
        // Typical interactive case: drag one point of the already-solved sketch.
        let t = std::time::Instant::now();
        let d = drag(&r.sketch, "p200", 250.0, 10.0, false).unwrap();
        eprintln!(
            "drag (no analysis): {:.1} ms, residual {:e}",
            t.elapsed().as_secs_f64() * 1000.0,
            d.max_residual
        );
        assert!(r.max_residual < 1e-8, "{}", r.max_residual);
        eprintln!(
            "solve 400 unknowns / 401 constraints: {ms:.1} ms, {} iterations",
            r.iterations
        );
    }
}
