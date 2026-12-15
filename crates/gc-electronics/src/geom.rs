//! 2D polygon helpers: plan-view geometry of a board and its enclosure (mm).

use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::style::{LineJoin, OutlineStyle};

pub type P2 = [f64; 2];

pub fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}
pub fn dist(a: P2, b: P2) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}
pub fn cross(a: P2, b: P2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

/// Signed area, positive for counter-clockwise loops.
pub fn signed_area(l: &[P2]) -> f64 {
    let n = l.len();
    (0..n).map(|i| cross(l[i], l[(i + 1) % n])).sum::<f64>() * 0.5
}

/// The loop counter-clockwise, without a repeated closing point.
pub fn normalized(mut l: Vec<P2>) -> Vec<P2> {
    if l.len() > 1 && dist(l[0], l[l.len() - 1]) < 1e-9 {
        l.pop();
    }
    if signed_area(&l) < 0.0 {
        l.reverse();
    }
    l
}

pub fn bbox(l: &[P2]) -> (P2, P2) {
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for p in l {
        for k in 0..2 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    (lo, hi)
}

/// Even-odd point in polygon.
pub fn contains(l: &[P2], p: P2) -> bool {
    let mut inside = false;
    let n = l.len();
    let mut j = n - 1;
    for i in 0..n {
        let (a, b) = (l[i], l[j]);
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Distance from `p` to the segment `a`–`b`.
pub fn seg_dist(p: P2, a: P2, b: P2) -> f64 {
    let ab = sub(b, a);
    let len2 = ab[0] * ab[0] + ab[1] * ab[1];
    let t = if len2 < 1e-18 {
        0.0
    } else {
        ((sub(p, a)[0] * ab[0] + sub(p, a)[1] * ab[1]) / len2).clamp(0.0, 1.0)
    };
    dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t])
}

/// Distance from `p` to the loop's boundary.
pub fn boundary_dist(l: &[P2], p: P2) -> f64 {
    let n = l.len();
    (0..n)
        .map(|i| seg_dist(p, l[i], l[(i + 1) % n]))
        .fold(f64::INFINITY, f64::min)
}

/// Crossings of the ray from `o` along unit `d` with the loop: (distance along the ray, unit outward normal of the loop edge hit),
/// nearest first. Hits behind the origin are dropped.
pub fn ray_hits(l: &[P2], o: P2, d: P2) -> Vec<(f64, P2)> {
    let n = l.len();
    let ccw = signed_area(l) >= 0.0;
    let mut out = Vec::new();
    for i in 0..n {
        let (a, b) = (l[i], l[(i + 1) % n]);
        let e = sub(b, a);
        let denom = cross(d, e);
        if denom.abs() < 1e-12 {
            continue;
        }
        let ao = sub(a, o);
        let t = cross(ao, e) / denom;
        let u = cross(ao, d) / denom;
        if t >= -1e-9 && (-1e-9..=1.0 + 1e-9).contains(&u) {
            let len = (e[0] * e[0] + e[1] * e[1]).sqrt();
            // CCW loop: the outward normal of an edge is its direction turned clockwise.
            let nrm = if ccw {
                [e[1] / len, -e[0] / len]
            } else {
                [-e[1] / len, e[0] / len]
            };
            out.push((t.max(0.0), nrm));
        }
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-6);
    out
}

/// Grow (`d > 0`) or shrink (`d < 0`) a simple polygon. Sharp (mitred) corners, or tessellated round ones.
/// Returns the largest resulting outer loop, counter-clockwise; empty when it vanishes.
pub fn offset(l: &[P2], d: f64, round: bool) -> Vec<P2> {
    if d.abs() < 1e-9 {
        return normalized(l.to_vec());
    }
    let join = if round {
        // Segment length over radius: about 2 mm chords on a 10 mm radius keeps corners smooth without bloating the sketch.
        LineJoin::Round((2.0 * (0.05 / d.abs()).sqrt()).clamp(0.2, 0.6))
    } else {
        LineJoin::Miter(0.35)
    };
    let style = OutlineStyle::new(d).line_join(join);
    let shapes = vec![normalized(l.to_vec())].outline(&style);
    shapes
        .into_iter()
        .filter_map(|s| s.into_iter().next())
        .max_by(|a, b| signed_area(a).abs().total_cmp(&signed_area(b).abs()))
        .map(normalized)
        .unwrap_or_default()
}

pub fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<P2> {
    vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}

/// Rotated rectangle `size` (w, h) centred at `c`, `deg` counter-clockwise.
pub fn rotated_rect(c: P2, size: P2, deg: f64) -> Vec<P2> {
    let (s, co) = deg.to_radians().sin_cos();
    [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]
        .iter()
        .map(|k| {
            let (x, y) = (k[0] * size[0], k[1] * size[1]);
            [c[0] + x * co - y * s, c[1] + x * s + y * co]
        })
        .collect()
}

/// Smallest distance between the boundaries of two loops, 0 when they overlap.
pub fn loop_gap(a: &[P2], b: &[P2]) -> f64 {
    if a.iter().any(|p| contains(b, *p)) || b.iter().any(|p| contains(a, *p)) {
        return 0.0;
    }
    let mut best = f64::INFINITY;
    for p in a {
        best = best.min(boundary_dist(b, *p));
    }
    for p in b {
        best = best.min(boundary_dist(a, *p));
    }
    best
}

pub fn r3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offset_of_a_rectangle_is_a_rectangle() {
        let o = offset(&rect(0.0, 0.0, 60.0, 40.0), 3.0, false);
        let (lo, hi) = bbox(&o);
        assert_eq!(o.len(), 4, "{o:?}");
        assert!(
            (lo[0] + 3.0).abs() < 1e-6
                && (hi[0] - 63.0).abs() < 1e-6
                && (lo[1] + 3.0).abs() < 1e-6
                && (hi[1] - 43.0).abs() < 1e-6
        );
        let i = offset(&rect(0.0, 0.0, 60.0, 40.0), -3.0, false);
        let (lo, hi) = bbox(&i);
        assert!(
            (lo[0] - 3.0).abs() < 1e-6 && (hi[0] - 57.0).abs() < 1e-6,
            "{i:?}"
        );
    }

    #[test]
    fn round_offset_has_the_rounded_area() {
        let o = offset(&rect(0.0, 0.0, 10.0, 10.0), 2.0, true);
        let want = 100.0 + 4.0 * 20.0 + std::f64::consts::PI * 4.0;
        assert!((signed_area(&o) - want).abs() < 0.3, "{}", signed_area(&o));
    }

    #[test]
    fn rays_find_the_wall_and_its_normal() {
        let sq = rect(0.0, 0.0, 10.0, 10.0);
        let h = ray_hits(&sq, [5.0, 5.0], [-1.0, 0.0]);
        assert_eq!(h.len(), 1);
        assert!((h[0].0 - 5.0).abs() < 1e-9 && (h[0].1[0] + 1.0).abs() < 1e-9);
        // Clockwise input gives the same normal.
        let cw: Vec<P2> = sq.iter().rev().copied().collect();
        assert!((ray_hits(&cw, [5.0, 5.0], [0.0, 1.0])[0].1[1] - 1.0).abs() < 1e-9);
    }
}
