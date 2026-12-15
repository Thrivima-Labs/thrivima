//! Keeping arcs the way they were drawn (F6).
//!
//! A dimension set far from the drawn size makes Levenberg–Marquardt move
//! everything in one jump, and it can land on another solution of the same
//! equations: a slot's caps turned inside out (each cap's ends swapped across
//! its centre), a tangent arc doubling back into a cusp, a fillet swinging
//! out of its corner. The equations cannot tell these apart, so we look at the
//! shape instead: before solving a component we measure a few orientation
//! signs of its arcs, and if the solve turned one over we solve again from the
//! start by continuation, following the solution as the residuals are brought
//! to zero in steps (F(x) = (1 − t)·F(x₀), t from 0 to 1) and refusing any
//! step that turns a sign over. A sign that changes continuously (an arc
//! whose sweep a dimension takes past a half turn) passes through zero on the
//! way and is let through; only a jump is refused.
//!
//! Elliptical arcs and splines take part too: the joint between one and a
//! line or arc it is tangent to stays smooth, an elliptical arc keeps the
//! side of its chord, and an ellipse tangent to a line keeps its centre on
//! the side it was drawn. (Two circles keep internal or external tangency
//! by the equation itself: lib.rs `internal_tangency`.)
//!
//! Normal edits never get here: nothing turns over, so the plain solve's
//! result stands and the cost is a handful of dot products.

use super::*;

/// One orientation measure; its sign is what must not jump.
#[derive(Debug, Clone)]
pub(crate) struct Check {
    kind: Kind,
    params: Vec<usize>,
}

#[derive(Debug, Clone)]
enum Kind {
    /// (π − sweep)/π of an arc (centre, start, end): positive while the arc
    /// is less than a half turn (its centre on the left of start → end).
    Sweep(Pt, Pt, Pt),
    /// Two curves leaving a shared point: the dot (`false`) or cross (`true`)
    /// of their unit directions. Smooth joints read −1; a cusp +1.
    Joint(Dir, Dir, bool),
    /// A circle or arc tangent to a line: which side of the line its centre
    /// is on, as signed distance over radius.
    Side(Pt, Radius, (Pt, Pt)),
    /// As `Sweep`, for an elliptical arc: its carrier, start and end, the
    /// sweep measured in the eccentric angle.
    EllSweep(Ell, Pt, Pt),
    /// An ellipse tangent to a line: the centre's signed distance from the
    /// line over the ellipse's extent across it.
    EllSide(Ell, (Pt, Pt)),
}

/// The direction a curve leaves one of its ends.
#[derive(Debug, Clone)]
enum Dir {
    /// Leaving `.0` towards `.1`.
    Line(Pt, Pt),
    /// Leaving the arc's start (`true`, counter-clockwise) or its end
    /// (`false`, clockwise): centre, the end.
    Arc(Pt, Pt, bool),
    /// As `Arc`, for an elliptical arc.
    EllArc(Ell, Pt, bool),
    /// Leaving the spline's first point (`true`) or its last (`false`).
    Spline(Rc<SplineDef>, bool),
}

/// A sign only counts when it is this far from zero, so that a measure
/// passing smoothly through zero over a few steps is not a jump.
const DECISIVE: f64 = 0.25;
/// Continuation gives up after this many solves, or when steps get this
/// small. A step starts next to its solution, so one that needs more than
/// `STEP_IT` iterations is too long and is halved instead: this bounds the
/// cost of a sketch that cannot be followed (a conflicting one, say).
const MAX_STEPS: usize = 32;
const MIN_STEP: f64 = 1.0 / 1024.0;
const STEP_IT: usize = 20;

fn val(p: P, x: &[f64]) -> f64 {
    match p {
        P::Free(i) => x[i],
        P::Const(k) => k,
    }
}

fn unit(a: [f64; 2]) -> [f64; 2] {
    let n = norm(a).max(1e-300);
    [a[0] / n, a[1] / n]
}

impl Dir {
    fn get(&self, v: &dyn Fn(P) -> f64) -> [f64; 2] {
        let flip = |t: [f64; 2], fwd: bool| if fwd { t } else { [-t[0], -t[1]] };
        let d = match self {
            Dir::Line(a, b) => [v(b.x) - v(a.x), v(b.y) - v(a.y)],
            Dir::Arc(c, p, ccw) => flip([-(v(p.y) - v(c.y)), v(p.x) - v(c.x)], *ccw),
            Dir::EllArc(el, p, ccw) => flip(el.tangent_at(v, [v(p.x), v(p.y)]), *ccw),
            Dir::Spline(sp, first) => match sp.curve(v) {
                Some(bs) => flip(bs.deriv(if *first { 0.0 } else { 1.0 }), *first),
                None => [0.0, 0.0],
            },
        };
        unit(d)
    }
    fn params(&self) -> Vec<P> {
        match self {
            Dir::Line(a, b) | Dir::Arc(a, b, _) => vec![a.x, a.y, b.x, b.y],
            Dir::EllArc(el, p, _) => {
                let mut ps = el.params();
                ps.extend([p.x, p.y]);
                ps
            }
            Dir::Spline(sp, _) => sp.params(),
        }
    }
}

impl Check {
    fn value(&self, x: &[f64]) -> f64 {
        let v = |p: P| val(p, x);
        let half_turn = |mut t: f64| {
            if t <= 0.0 {
                t += std::f64::consts::TAU;
            }
            (std::f64::consts::PI - t) / std::f64::consts::PI
        };
        match &self.kind {
            &Kind::Sweep(c, s, e) => {
                let u = [v(s.x) - v(c.x), v(s.y) - v(c.y)];
                let w = [v(e.x) - v(c.x), v(e.y) - v(c.y)];
                half_turn(cross(u, w).atan2(dot(u, w)))
            }
            Kind::Joint(a, b, crossed) => {
                let (a, b) = (a.get(&v), b.get(&v));
                if *crossed {
                    cross(a, b)
                } else {
                    dot(a, b)
                }
            }
            &Kind::Side(c, r, l) => signed_to_line(&v, c, l) / r.get(&v, c).abs().max(1e-12),
            &Kind::EllSweep(el, s, e) => {
                let (c, a, k) = el.get(&v);
                let at = |p: Pt| curve::ellipse_param(c, a, k, [v(p.x), v(p.y)]);
                half_turn((at(e) - at(s)).rem_euclid(std::f64::consts::TAU))
            }
            &Kind::EllSide(el, l) => {
                let (c, ax, k) = el.get(&v);
                let d = dir(&v, l);
                let n = unit([-d[1], d[0]]);
                let r = norm(ax).max(1e-12);
                let u = [ax[0] / r, ax[1] / r];
                let h = (r * dot(n, u)).hypot(r * k * cross(u, n)).max(1e-12);
                dot(n, [c[0] - v(l.0.x), c[1] - v(l.0.y)]) / h
            }
        }
    }
}

fn values(checks: &[Check], x: &[f64]) -> Vec<f64> {
    checks.iter().map(|k| k.value(x)).collect()
}

/// Whether some measure changed sign by a jump.
fn turned(before: &[f64], after: &[f64]) -> bool {
    before
        .iter()
        .zip(after)
        .any(|(a, b)| a * b < 0.0 && a.abs() > DECISIVE && b.abs() > DECISIVE)
}

/// The checks of each component of the compiled sketch.
pub(crate) fn guards(s: &Sketch, c: &Compiled, comps: &[Component]) -> Vec<Vec<Check>> {
    let mut out = vec![Vec::new(); comps.len()];
    // Curves with a side to keep: arcs, elliptical arcs and splines (a
    // spline's only check is at a joint, which it can only make with an end).
    let has_arc = s.entities.iter().any(|e| {
        matches!(
            e,
            Entity::Arc { .. } | Entity::EllipticalArc { .. } | Entity::Spline { .. }
        )
    });
    let has_tangent = s
        .constraints
        .iter()
        .any(|k| matches!(k, Constraint::Tangent { .. }));
    if !has_arc && !has_tangent {
        return out;
    }
    let mut owner = vec![usize::MAX; c.x0.len()];
    for (k, comp) in comps.iter().enumerate() {
        for &p in &comp.params {
            owner[p] = k;
        }
    }
    for check in checks(s, c) {
        let mut ks: Vec<usize> = check
            .params
            .iter()
            .map(|&p| owner[p])
            .filter(|&k| k != usize::MAX)
            .collect();
        ks.sort_unstable();
        ks.dedup();
        for k in ks {
            out[k].push(check.clone());
        }
    }
    out
}

fn checks(s: &Sketch, c: &Compiled) -> Vec<Check> {
    let pts: HashMap<&str, Pt> = s
        .points
        .iter()
        .zip(&c.point_params)
        .map(|(p, (_, ix, iy))| {
            let pt = match (ix, iy) {
                (Some(ix), Some(iy)) => Pt {
                    x: P::Free(*ix),
                    y: P::Free(*iy),
                },
                _ => Pt {
                    x: P::Const(p.x),
                    y: P::Const(p.y),
                },
            };
            (p.id.as_str(), pt)
        })
        .collect();
    // An ellipse's or elliptical arc's carrier, its ratio a solved value.
    let ell = |ei: usize, e: &Entity| -> Option<Ell> {
        let (Entity::Ellipse { center, major, .. } | Entity::EllipticalArc { center, major, .. }) =
            e
        else {
            return None;
        };
        let (_, slot) = c.ratio_slots.iter().find(|(k, _)| *k == ei)?;
        Some(Ell {
            c: *pts.get(center.as_str())?,
            m: *pts.get(major.as_str())?,
            k: P::Free(*slot),
        })
    };
    let class = coincident_classes(s);
    let cls = |id: &str| class.get(id).cloned().unwrap_or_else(|| id.to_string());
    let mut out = Vec::new();
    let mut push = |kind: Kind, ps: &[P]| {
        let params = free(ps);
        if !params.is_empty() {
            out.push(Check { kind, params });
        }
    };
    // Curve ends by the place they are at: (entity index, how it leaves).
    let mut ends: HashMap<String, Vec<(usize, Dir, bool)>> = HashMap::new();
    for (ei, e) in s.entities.iter().enumerate() {
        match e {
            Entity::Line { p1, p2, .. } => {
                let (Some(&a), Some(&b)) = (pts.get(p1.as_str()), pts.get(p2.as_str())) else {
                    continue;
                };
                ends.entry(cls(p1))
                    .or_default()
                    .push((ei, Dir::Line(a, b), false));
                ends.entry(cls(p2))
                    .or_default()
                    .push((ei, Dir::Line(b, a), false));
            }
            Entity::Arc {
                center, start, end, ..
            } => {
                let (Some(&o), Some(&a), Some(&b)) = (
                    pts.get(center.as_str()),
                    pts.get(start.as_str()),
                    pts.get(end.as_str()),
                ) else {
                    continue;
                };
                push(Kind::Sweep(o, a, b), &[o.x, o.y, a.x, a.y, b.x, b.y]);
                ends.entry(cls(start))
                    .or_default()
                    .push((ei, Dir::Arc(o, a, true), true));
                ends.entry(cls(end))
                    .or_default()
                    .push((ei, Dir::Arc(o, b, false), true));
            }
            Entity::EllipticalArc { start, end, .. } => {
                let (Some(el), Some(&a), Some(&b)) =
                    (ell(ei, e), pts.get(start.as_str()), pts.get(end.as_str()))
                else {
                    continue;
                };
                let mut ps = el.params();
                ps.extend([a.x, a.y, b.x, b.y]);
                push(Kind::EllSweep(el, a, b), &ps);
                ends.entry(cls(start))
                    .or_default()
                    .push((ei, Dir::EllArc(el, a, true), true));
                ends.entry(cls(end))
                    .or_default()
                    .push((ei, Dir::EllArc(el, b, false), true));
            }
            Entity::Spline {
                points,
                degree,
                interpolate,
                ..
            } if points.len() >= 2 => {
                let Some(sp) = points
                    .iter()
                    .map(|p| pts.get(p.as_str()).copied())
                    .collect::<Option<Vec<Pt>>>()
                else {
                    continue;
                };
                let sp = Rc::new(SplineDef {
                    pts: sp,
                    degree: *degree,
                    interpolate: *interpolate,
                });
                ends.entry(cls(&points[0])).or_default().push((
                    ei,
                    Dir::Spline(sp.clone(), true),
                    true,
                ));
                ends.entry(cls(&points[points.len() - 1]))
                    .or_default()
                    .push((ei, Dir::Spline(sp, false), true));
            }
            _ => {}
        }
    }
    for at in ends.values() {
        for (i, (ea, da, arc_a)) in at.iter().enumerate() {
            for (eb, db, arc_b) in &at[i + 1..] {
                if ea == eb || !(*arc_a || *arc_b) {
                    continue;
                }
                let mut ps = da.params();
                ps.extend(db.params());
                push(Kind::Joint(da.clone(), db.clone(), false), &ps);
                push(Kind::Joint(da.clone(), db.clone(), true), &ps);
            }
        }
    }
    // A line tangent to a circle or arc away from their ends: the side the
    // centre is on (the tangency residual takes an absolute value).
    let round = |id: &str| -> Option<(Pt, Radius)> {
        let (ei, e) = s.entities.iter().enumerate().find(|(_, e)| e.id() == id)?;
        match e {
            Entity::Circle { center, .. } => {
                let (_, slot) = c.radius_slots.iter().find(|(k, _)| *k == ei)?;
                Some((*pts.get(center.as_str())?, Radius::Param(P::Free(*slot))))
            }
            Entity::Arc { center, start, .. } => Some((
                *pts.get(center.as_str())?,
                Radius::ToPoint(*pts.get(start.as_str())?),
            )),
            _ => None,
        }
    };
    let line = |id: &str| match s.entities.iter().find(|e| e.id() == id)? {
        Entity::Line { p1, p2, .. } => Some((*pts.get(p1.as_str())?, *pts.get(p2.as_str())?)),
        _ => None,
    };
    let ellipse = |id: &str| {
        let (ei, e) = s.entities.iter().enumerate().find(|(_, e)| e.id() == id)?;
        ell(ei, e)
    };
    for k in &s.constraints {
        let Constraint::Tangent { a, b } = k else {
            continue;
        };
        if let Some((el, l)) = ellipse(a).zip(line(b)).or_else(|| ellipse(b).zip(line(a))) {
            let mut ps = el.params();
            ps.extend([l.0.x, l.0.y, l.1.x, l.1.y]);
            push(Kind::EllSide(el, l), &ps);
            continue;
        }
        let Some(((o, r), l)) = round(a).zip(line(b)).or_else(|| round(b).zip(line(a))) else {
            continue;
        };
        let mut ps = vec![o.x, o.y, l.0.x, l.0.y, l.1.x, l.1.y];
        ps.extend(r.params());
        push(Kind::Side(o, r, l), &ps);
    }
    out
}

/// Point id → a representative of the points coincident with it.
fn coincident_classes(s: &Sketch) -> HashMap<String, String> {
    let mut parent: HashMap<&str, &str> = HashMap::new();
    fn find<'a>(p: &HashMap<&'a str, &'a str>, mut a: &'a str) -> &'a str {
        while let Some(&n) = p.get(a) {
            if n == a {
                break;
            }
            a = n;
        }
        a
    }
    for k in &s.constraints {
        if let Constraint::Coincident { a, b } = k {
            let (ra, rb) = (find(&parent, a), find(&parent, b));
            if ra != rb {
                parent.insert(ra, rb);
            }
        }
    }
    s.points
        .iter()
        .map(|p| (p.id.clone(), find(&parent, &p.id).to_string()))
        .collect()
}

/// The unknowns of `c` with the points where they are in `s` (the same
/// sketch before some points were moved).
pub(crate) fn start_at(c: &Compiled, s: &Sketch) -> Vec<f64> {
    let mut x = c.x0.clone();
    for (p, (id, ix, iy)) in s.points.iter().zip(&c.point_params) {
        if let (true, Some(ix), Some(iy)) = (p.id == *id, ix, iy) {
            (x[*ix], x[*iy]) = (p.x, p.y);
        }
    }
    x
}

/// Solve one component; if that turned an arc over (or, for an `edit`, did
/// not reach a solution), solve it again by continuation from where it
/// started (or from `before`, the sketch as it was before a drag moved a
/// point) and keep that when it gets at least as close.
pub(crate) fn solve_kept(
    c: &Compiled,
    comp: &Component,
    x: &mut [f64],
    (max_it, tol): (usize, f64),
    checks: &[Check],
    before: Option<&[f64]>,
    edit: bool,
) -> usize {
    if checks.is_empty() {
        return solve_component(c, comp, x, max_it, tol);
    }
    let from = before.unwrap_or(x);
    let start: Vec<f64> = comp.params.iter().map(|&p| from[p]).collect();
    let before = values(checks, from);
    let it = solve_component(c, comp, x, max_it, tol);
    // A big change can also leave Levenberg–Marquardt stuck short of a
    // solution the steps reach (a tangent elliptical arc, its line set ten
    // times longer). Not in a drag, which runs every frame and is often
    // pinned out of reach by design; and a conflicting sketch, which no
    // steps can solve, pays at most twice the plain solve for the try.
    let flipped = turned(&before, &values(checks, x));
    let stuck = edit && comp_residuals(c, comp, x).amax() > tol.max(1e-8);
    if !stuck && !flipped {
        return it;
    }
    let budget = if flipped { usize::MAX } else { 2 * max_it };
    // Where the constraints cannot all be met (always so for a drag pinned
    // off the reachable path), continuation need only do as well as this.
    let reached = comp_residuals(c, comp, x).amax();
    let mut y = x.to_vec();
    for (&p, &v) in comp.params.iter().zip(&start) {
        y[p] = v;
    }
    match follow(c, comp, &mut y, (max_it, tol, budget), reached, checks) {
        Some(more) => {
            for &p in &comp.params {
                x[p] = y[p];
            }
            it + more
        }
        None => it,
    }
}

/// Continuation from `x` (the start) to a solution, refusing steps that turn
/// a check over. `None` when it cannot get as close as `reached` (the
/// largest residual the plain solve left) within `budget` iterations.
fn follow(
    c: &Compiled,
    comp: &Component,
    x: &mut [f64],
    (max_it, tol, budget): (usize, f64, usize),
    reached: f64,
    checks: &[Check],
) -> Option<usize> {
    let f0 = comp_residuals(c, comp, x);
    let ok_tol = tol.max(1e-8);
    // Part way, an inconsistent system can be somewhat further off than at
    // the end; the end must be as good as the plain solve.
    let (step_tol, end_tol) = (ok_tol + 1.5 * reached, ok_tol + reached * (1.0 + 1e-6));
    let (mut t, mut dt, mut it) = (0.0f64, 0.25f64, 0);
    let mut now = values(checks, x);
    for _ in 0..MAX_STEPS {
        let tn = (t + dt).min(1.0);
        let shift = (tn < 1.0).then(|| &f0 * (1.0 - tn));
        let mut y = x.to_vec();
        let step_it = if tn < 1.0 {
            max_it.min(STEP_IT)
        } else {
            max_it
        };
        if it >= budget {
            return None;
        }
        it += solve_component_shifted(c, comp, &mut y, step_it, tol, shift.as_ref());
        let mut r = comp_residuals(c, comp, &y);
        if let Some(s) = &shift {
            r -= s;
        }
        let next = values(checks, &y);
        let good = if tn < 1.0 { step_tol } else { end_tol };
        if r.amax() <= good && !turned(&now, &next) {
            x.copy_from_slice(&y);
            if tn >= 1.0 {
                return Some(it);
            }
            (t, now) = (tn, next);
            dt *= 2.0;
        } else {
            dt /= 2.0;
            if dt < MIN_STEP {
                return None;
            }
        }
    }
    None
}
