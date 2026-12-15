//! Polygon regions, offsets and booleans on i_overlay's integer engine.
//!
//! A region is a list of shapes; each shape is an outer loop (counter-
//! clockwise) followed by its holes (clockwise). i_overlay snaps coordinates
//! to an integer grid scaled to the input bounds, which is what makes offsets
//! of offsets (pocketing, adaptive clearing, rest material) robust.

use crate::geom::{cross, dist, P2};
use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::single::SingleFloatOverlay;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::style::{LineJoin, OutlineStyle};

pub type Loop = Vec<P2>;
pub type Shape = Vec<Loop>;
pub type Region = Vec<Shape>;

/// Chord tolerance for arcs made by round joins and circles (mm).
pub const ARC_TOL: f64 = 0.002;

pub fn signed_area(l: &[P2]) -> f64 {
    let n = l.len();
    let mut a = 0.0;
    for i in 0..n {
        a += cross(l[i], l[(i + 1) % n]);
    }
    a * 0.5
}

pub fn region_area(r: &Region) -> f64 {
    r.iter().flatten().map(|l| signed_area(l)).sum()
}

pub fn loop_length(l: &[P2], closed: bool) -> f64 {
    let mut s: f64 = l.windows(2).map(|w| dist(w[0], w[1])).sum();
    if closed && l.len() > 1 {
        s += dist(l[l.len() - 1], l[0]);
    }
    s
}

/// Loops in any orientation, filled even-odd (how a section's loops nest).
pub fn from_loops(loops: &[Loop]) -> Region {
    let v: Vec<Loop> = loops.iter().filter(|l| l.len() >= 3).cloned().collect();
    if v.is_empty() {
        return Vec::new();
    }
    clean(v.overlay(&Vec::<Loop>::new(), OverlayRule::Subject, FillRule::EvenOdd))
}

/// Loops unioned non-zero after making every loop counter-clockwise (a set
/// of possibly overlapping areas, such as a swept tool).
pub fn union_loops(loops: &[Loop]) -> Region {
    let v: Vec<Loop> = loops
        .iter()
        .filter(|l| l.len() >= 3)
        .map(|l| oriented(l, true))
        .collect();
    if v.is_empty() {
        return Vec::new();
    }
    clean(v.overlay(&Vec::<Loop>::new(), OverlayRule::Subject, FillRule::NonZero))
}

fn flat(r: &Region) -> Vec<Loop> {
    r.iter().flatten().cloned().collect()
}

/// Drop needles: a vertex where the loop doubles back on itself (an offset
/// of a nearly degenerate corner can leave a spike out to the original wall,
/// which a tool would follow straight into the part).
fn unneedle(mut l: Loop) -> Loop {
    let mut changed = true;
    while changed && l.len() >= 3 {
        changed = false;
        let n = l.len();
        for i in 0..n {
            let (a, b, c) = (l[(i + n - 1) % n], l[i], l[(i + 1) % n]);
            let (u, v) = (crate::geom::sub(b, a), crate::geom::sub(c, b));
            let (lu, lv) = (crate::geom::len(u), crate::geom::len(v));
            let dup = lu < 1e-7;
            // Turning back by more than 178° within the same line.
            let back = lu > 1e-9 && lv > 1e-9 && crate::geom::dot(u, v) < -0.9994 * lu * lv;
            if dup || back {
                l.remove(i);
                changed = true;
                break;
            }
        }
    }
    l
}

fn clean(r: Region) -> Region {
    r.into_iter()
        .map(|s| {
            s.into_iter()
                .map(unneedle)
                .filter(|l| l.len() >= 3 && signed_area(l).abs() > 1e-9)
                .collect::<Shape>()
        })
        .filter(|s: &Shape| !s.is_empty() && signed_area(&s[0]).abs() > 1e-9)
        .collect()
}

fn boolean(a: &Region, b: &Region, rule: OverlayRule) -> Region {
    let (fa, fb) = (flat(a), flat(b));
    if fa.is_empty() && fb.is_empty() {
        return Vec::new();
    }
    clean(fa.overlay(&fb, rule, FillRule::NonZero))
}

pub fn union(a: &Region, b: &Region) -> Region {
    if a.is_empty() {
        return b.clone();
    }
    if b.is_empty() {
        return a.clone();
    }
    boolean(a, b, OverlayRule::Union)
}
pub fn difference(a: &Region, b: &Region) -> Region {
    if b.is_empty() || a.is_empty() {
        return a.clone();
    }
    boolean(a, b, OverlayRule::Difference)
}
pub fn intersection(a: &Region, b: &Region) -> Region {
    if a.is_empty() || b.is_empty() {
        return Vec::new();
    }
    boolean(a, b, OverlayRule::Intersect)
}

/// Grow (`d > 0`) or shrink (`d < 0`) a region with round joins.
pub fn offset(r: &Region, d: f64) -> Region {
    if r.is_empty() {
        return Vec::new();
    }
    if d.abs() < 1e-9 {
        return r.clone();
    }
    // i_overlay's round join takes the ratio of segment length to radius.
    let ratio = (2.0 * (2.0 * ARC_TOL / d.abs()).sqrt()).clamp(0.02, 0.6);
    let style = OutlineStyle::new(d).line_join(LineJoin::Round(ratio));
    clean(r.outline(&style))
}

/// Morphological opening: what a tool of radius `r` can reach in `region`
/// (the area swept by a disc that stays inside it).
pub fn opening(region: &Region, r: f64) -> Region {
    offset(&offset(region, -r), r)
}

pub fn circle(c: P2, r: f64) -> Loop {
    let n = segments_for(r, std::f64::consts::TAU);
    (0..n)
        .map(|i| {
            let a = i as f64 / n as f64 * std::f64::consts::TAU;
            [c[0] + r * a.cos(), c[1] + r * a.sin()]
        })
        .collect()
}

/// Segments that keep a chord of an arc within [`ARC_TOL`].
pub fn segments_for(r: f64, sweep: f64) -> usize {
    if r <= ARC_TOL {
        return 4;
    }
    let step = 2.0 * (1.0 - ARC_TOL / r).clamp(-1.0, 1.0).acos();
    ((sweep.abs() / step.max(1e-3)).ceil() as usize).clamp(4, 2048)
}

pub fn rect(min: P2, max: P2) -> Loop {
    vec![min, [max[0], min[1]], max, [min[0], max[1]]]
}

/// Even-odd point in loop.
pub fn in_loop(l: &[P2], p: P2) -> bool {
    let mut inside = false;
    let n = l.len();
    if n == 0 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let (a, b) = (l[i], l[j]);
        if (a[1] > p[1]) != (b[1] > p[1]) {
            let x = a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
            if p[0] < x {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

pub fn shape_contains(s: &Shape, p: P2) -> bool {
    !s.is_empty() && in_loop(&s[0], p) && !s[1..].iter().any(|h| in_loop(h, p))
}

pub fn contains(r: &Region, p: P2) -> bool {
    r.iter().any(|s| shape_contains(s, p))
}

/// Distance from `p` to the nearest boundary of a loop.
pub fn loop_dist(l: &[P2], p: P2) -> f64 {
    let n = l.len();
    let mut best = f64::INFINITY;
    for i in 0..n {
        let (d, _) = crate::geom::seg_dist(p, l[i], l[(i + 1) % n]);
        best = best.min(d);
    }
    best
}

/// Distance from `p` to the nearest boundary of `r`.
pub fn boundary_dist(r: &Region, p: P2) -> f64 {
    r.iter()
        .flatten()
        .map(|l| loop_dist(l, p))
        .fold(f64::INFINITY, f64::min)
}

pub fn bounds(r: &Region) -> Option<(P2, P2)> {
    loops_bounds(r.iter().flatten())
}

pub fn loops_bounds<'a>(it: impl Iterator<Item = &'a Loop>) -> Option<(P2, P2)> {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for p in it.flatten() {
        min = [min[0].min(p[0]), min[1].min(p[1])];
        max = [max[0].max(p[0]), max[1].max(p[1])];
    }
    (min[0] <= max[0]).then_some((min, max))
}

/// Remove vertices closer than `tol` to the line through their neighbours
/// (Douglas–Peucker on a closed or open polyline).
pub fn simplify(l: &[P2], tol: f64, closed: bool) -> Loop {
    if l.len() < 3 {
        return l.to_vec();
    }
    if closed {
        // Split at the vertex farthest from the first so both halves are open.
        let far = (1..l.len())
            .max_by(|&a, &b| dist(l[0], l[a]).total_cmp(&dist(l[0], l[b])))
            .unwrap_or(1);
        let mut a: Vec<P2> = l[..=far].to_vec();
        let mut b: Vec<P2> = l[far..].to_vec();
        b.push(l[0]);
        a = simplify(&a, tol, false);
        b = simplify(&b, tol, false);
        a.pop();
        b.pop();
        a.extend(b);
        return a;
    }
    let mut keep = vec![false; l.len()];
    keep[0] = true;
    keep[l.len() - 1] = true;
    let mut stack = vec![(0usize, l.len() - 1)];
    while let Some((i, j)) = stack.pop() {
        let mut best = (0.0, 0);
        for (k, p) in l.iter().enumerate().take(j).skip(i + 1) {
            let (d, _) = crate::geom::seg_dist(*p, l[i], l[j]);
            if d > best.0 {
                best = (d, k);
            }
        }
        if best.0 > tol {
            keep[best.1] = true;
            stack.push((i, best.1));
            stack.push((best.1, j));
        }
    }
    l.iter()
        .zip(keep)
        .filter_map(|(p, k)| k.then_some(*p))
        .collect()
}

/// Rotate a closed loop so it starts at the vertex nearest `p`.
pub fn start_near(l: &[P2], p: P2) -> Loop {
    if l.is_empty() {
        return Vec::new();
    }
    let i = (0..l.len())
        .min_by(|&a, &b| dist(l[a], p).total_cmp(&dist(l[b], p)))
        .unwrap_or(0);
    let mut v = l[i..].to_vec();
    v.extend_from_slice(&l[..i]);
    v
}

/// The loop with counter-clockwise (`ccw`) or clockwise orientation.
pub fn oriented(l: &[P2], ccw: bool) -> Loop {
    let mut v = l.to_vec();
    if (signed_area(&v) > 0.0) != ccw {
        v.reverse();
    }
    v
}

/// Fit a circle to a closed loop: centre and radius when every vertex lies
/// within `tol` of it. The centre is the area centroid, which is exact for a
/// regular polygon however its vertices are spread.
pub fn fit_circle(l: &[P2], tol: f64) -> Option<(P2, f64)> {
    if l.len() < 8 {
        return None;
    }
    let a = signed_area(l);
    if a.abs() < 1e-12 {
        return None;
    }
    let n = l.len();
    let (mut cx, mut cy) = (0.0, 0.0);
    for i in 0..n {
        let (p, q) = (l[i], l[(i + 1) % n]);
        let c = cross(p, q);
        cx += (p[0] + q[0]) * c;
        cy += (p[1] + q[1]) * c;
    }
    let c = [cx / (6.0 * a), cy / (6.0 * a)];
    let r = l.iter().map(|p| dist(*p, c)).sum::<f64>() / n as f64;
    let ok = l.iter().all(|p| (dist(*p, c) - r).abs() <= tol);
    ok.then_some((c, r))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offset_square_in_and_out() {
        let sq = vec![vec![rect([0.0, 0.0], [10.0, 10.0])]];
        let inner = offset(&sq, -1.0);
        assert!((region_area(&inner) - 64.0).abs() < 1e-3);
        let outer = offset(&sq, 1.0);
        let expect = 100.0 + 40.0 + std::f64::consts::PI;
        assert!(
            (region_area(&outer) - expect).abs() < 0.02,
            "{}",
            region_area(&outer)
        );
    }

    #[test]
    fn holes_and_containment() {
        let r = from_loops(&[rect([0.0, 0.0], [10.0, 10.0]), circle([5.0, 5.0], 2.0)]);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].len(), 2);
        assert!(contains(&r, [1.0, 1.0]));
        assert!(!contains(&r, [5.0, 5.0]));
        let (c, rad) = fit_circle(&r[0][1], 1e-3).expect("circle");
        assert!(dist(c, [5.0, 5.0]) < 1e-3 && (rad - 2.0).abs() < 1e-3);
    }

    #[test]
    fn opening_removes_narrow_slot() {
        let r = vec![vec![rect([0.0, 0.0], [20.0, 1.0])]];
        assert!(opening(&r, 1.0).is_empty());
        let wide = vec![vec![rect([0.0, 0.0], [20.0, 4.0])]];
        assert!((region_area(&opening(&wide, 1.0)) - region_area(&wide)).abs() < 2.0);
    }
}
