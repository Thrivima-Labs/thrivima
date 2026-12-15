//! Curve math shared by the solver, region detection and the kernel bridge:
//! ellipses and B-splines.
//!
//! An ellipse is its centre, the vector from the centre to the end of its
//! major axis, and the ratio of minor to major radius. It is parameterised by
//! the eccentric angle `t`: `P(t) = c + a·cos t + b·sin t`, where `a` is the
//! major vector and `b` is `a` turned a quarter counter-clockwise and scaled
//! by the ratio. `t` grows counter-clockwise.
//!
//! A spline is a clamped B-spline over the domain [0, 1]. A sketch spline is
//! either its control points (the curve runs through the first and last
//! only) or points it passes through, from which the control points are
//! found by global interpolation. Both modes are linear in the sketch points
//! once the parameters are known, so the solver's finite differences see a
//! smooth function. The TypeScript port (`apps/web/.../sketch/spline.ts`)
//! follows these steps one for one, so the browser draws the curve the
//! kernel builds.

use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;

pub type V2 = [f64; 2];

// ---------------------------------------------------------------- ellipse

/// The minor-axis vector: the major vector turned +90° and scaled by `ratio`.
pub fn ellipse_minor(major: V2, ratio: f64) -> V2 {
    [-major[1] * ratio, major[0] * ratio]
}

pub fn ellipse_point(c: V2, major: V2, ratio: f64, t: f64) -> V2 {
    let b = ellipse_minor(major, ratio);
    let (s, co) = t.sin_cos();
    [
        c[0] + major[0] * co + b[0] * s,
        c[1] + major[1] * co + b[1] * s,
    ]
}

pub fn ellipse_deriv(major: V2, ratio: f64, t: f64) -> V2 {
    let b = ellipse_minor(major, ratio);
    let (s, co) = t.sin_cos();
    [-major[0] * s + b[0] * co, -major[1] * s + b[1] * co]
}

pub fn ellipse_deriv2(major: V2, ratio: f64, t: f64) -> V2 {
    let b = ellipse_minor(major, ratio);
    let (s, co) = t.sin_cos();
    [-major[0] * co - b[0] * s, -major[1] * co - b[1] * s]
}

/// Eccentric angle of `p` (exact for points on the ellipse; the angle of
/// the point scaled onto it otherwise), in (-π, π].
pub fn ellipse_param(c: V2, major: V2, ratio: f64, p: V2) -> f64 {
    let r2 = (major[0] * major[0] + major[1] * major[1]).max(1e-300);
    let d = [p[0] - c[0], p[1] - c[1]];
    let u = (d[0] * major[0] + d[1] * major[1]) / r2;
    let w = (major[0] * d[1] - major[1] * d[0]) / r2;
    (w / ratio.abs().max(1e-300)).atan2(u)
}

// ---------------------------------------------------------------- B-spline

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BSpline {
    pub degree: usize,
    pub poles: Vec<V2>,
    /// Full knot vector (`poles.len() + degree + 1` values), clamped, on [0, 1].
    pub knots: Vec<f64>,
}

impl BSpline {
    /// The knot span `i` (degree ≤ i < n) whose interval holds `u`; values
    /// outside the domain use the end spans, so the curve extends smoothly.
    fn span(&self, u: f64) -> usize {
        let p = self.degree;
        let n = self.poles.len();
        if u >= self.knots[n] {
            return n - 1;
        }
        if u <= self.knots[p] {
            return p;
        }
        let (mut lo, mut hi) = (p, n);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if u < self.knots[mid] {
                hi = mid;
            } else {
                lo = mid;
            }
        }
        lo
    }

    /// Non-zero basis functions N_{i-p..=i, p}(u) and their first `nd`
    /// derivatives (The NURBS Book, A2.3), as rows of a (nd+1)×(p+1) table.
    fn basis_derivs(&self, i: usize, u: f64, nd: usize) -> Vec<Vec<f64>> {
        let p = self.degree;
        let k = &self.knots;
        let mut ndu = vec![vec![0.0; p + 1]; p + 1];
        let mut left = vec![0.0; p + 1];
        let mut right = vec![0.0; p + 1];
        ndu[0][0] = 1.0;
        for j in 1..=p {
            left[j] = u - k[i + 1 - j];
            right[j] = k[i + j] - u;
            let mut saved = 0.0;
            for r in 0..j {
                ndu[j][r] = right[r + 1] + left[j - r];
                let temp = if ndu[j][r] != 0.0 {
                    ndu[r][j - 1] / ndu[j][r]
                } else {
                    0.0
                };
                ndu[r][j] = saved + right[r + 1] * temp;
                saved = left[j - r] * temp;
            }
            ndu[j][j] = saved;
        }
        let mut ders = vec![vec![0.0; p + 1]; nd + 1];
        for j in 0..=p {
            ders[0][j] = ndu[j][p];
        }
        let mut a = vec![vec![0.0; p + 1]; 2];
        for r in 0..=p {
            let (mut s1, mut s2) = (0usize, 1usize);
            a[0][0] = 1.0;
            for kk in 1..=nd.min(p) {
                let mut d = 0.0;
                let rk = r as isize - kk as isize;
                let pk = p - kk;
                if r >= kk {
                    a[s2][0] = a[s1][0] / ndu[pk + 1][rk as usize];
                    d = a[s2][0] * ndu[rk as usize][pk];
                }
                let j1 = if rk >= -1 { 1 } else { (-rk) as usize };
                let j2 = if (r as isize) - 1 <= pk as isize {
                    kk - 1
                } else {
                    p - r
                };
                for j in j1..=j2 {
                    let idx = (rk + j as isize) as usize;
                    a[s2][j] = (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][idx];
                    d += a[s2][j] * ndu[idx][pk];
                }
                if r <= pk {
                    a[s2][kk] = -a[s1][kk - 1] / ndu[pk + 1][r];
                    d += a[s2][kk] * ndu[r][pk];
                }
                ders[kk][r] = d;
                std::mem::swap(&mut s1, &mut s2);
            }
        }
        // The k-th derivative carries the factor p·(p−1)·…·(p−k+1).
        let mut f = p as f64;
        for (kk, row) in ders.iter_mut().enumerate().skip(1) {
            for v in row.iter_mut() {
                *v *= f;
            }
            f *= (p as f64 - kk as f64).max(0.0);
        }
        ders
    }

    /// Point and first `nd` derivatives at `u`.
    pub fn derivs(&self, u: f64, nd: usize) -> Vec<V2> {
        let p = self.degree;
        let i = self.span(u);
        let b = self.basis_derivs(i, u, nd);
        (0..=nd)
            .map(|k| {
                let mut out = [0.0, 0.0];
                if k <= p {
                    for (w, pole) in b[k].iter().zip(&self.poles[i - p..=i]) {
                        out[0] += w * pole[0];
                        out[1] += w * pole[1];
                    }
                }
                out
            })
            .collect()
    }

    pub fn point(&self, u: f64) -> V2 {
        self.derivs(u, 0)[0]
    }

    pub fn deriv(&self, u: f64) -> V2 {
        self.derivs(u, 1)[1]
    }

    /// Distinct knot values inside the domain, ends included.
    pub fn breaks(&self) -> Vec<f64> {
        let mut out: Vec<f64> = self.knots[self.degree..=self.poles.len()].to_vec();
        out.dedup_by(|a, b| (*a - *b).abs() < 1e-14);
        out
    }

    /// The parameter of the curve point nearest `q`.
    pub fn closest(&self, q: V2) -> f64 {
        let br = self.breaks();
        let mut best = (f64::MAX, 0.0);
        for w in br.windows(2) {
            for k in 0..=8 {
                let u = w[0] + (w[1] - w[0]) * k as f64 / 8.0;
                let p = self.point(u);
                let d = (p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2);
                if d < best.0 {
                    best = (d, u);
                }
            }
        }
        let mut u = best.1;
        for _ in 0..20 {
            let d = self.derivs(u, 2);
            let r = [d[0][0] - q[0], d[0][1] - q[1]];
            let f = r[0] * d[1][0] + r[1] * d[1][1];
            let df = d[1][0] * d[1][0] + d[1][1] * d[1][1] + r[0] * d[2][0] + r[1] * d[2][1];
            if df.abs() < 1e-300 {
                break;
            }
            let step = f / df;
            u = (u - step).clamp(0.0, 1.0);
            if step.abs() < 1e-14 {
                break;
            }
        }
        u
    }
}

/// Clamped knots with uniformly spaced interior knots, for `n` poles.
fn clamped_uniform(n: usize, p: usize) -> Vec<f64> {
    let mut k = vec![0.0; p + 1];
    let inner = n - p - 1;
    for j in 1..=inner {
        k.push(j as f64 / (inner + 1) as f64);
    }
    k.extend(std::iter::repeat_n(1.0, p + 1));
    k
}

/// The spline a sketch entity's points define: their control polygon, or
/// the curve through them. `degree` is capped by the point count; two
/// points make a straight line. None for fewer than two points.
pub fn spline_curve(points: &[V2], degree: usize, interpolate: bool) -> Option<BSpline> {
    let n = points.len();
    if n < 2 {
        return None;
    }
    let p = degree.clamp(1, n - 1);
    if !interpolate || n == 2 {
        return Some(BSpline {
            degree: p,
            poles: points.to_vec(),
            knots: clamped_uniform(n, p),
        });
    }
    // Centripetal parameters: they follow sharp turns without overshoot.
    let mut d: Vec<f64> = points
        .windows(2)
        .map(|w| ((w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1])).sqrt())
        .collect();
    let total: f64 = d.iter().sum();
    if total <= 1e-300 {
        return None;
    }
    // Two points in the same place would share a parameter: keep them apart.
    for v in &mut d {
        *v = v.max(total * 1e-9);
    }
    let total: f64 = d.iter().sum();
    let mut ub = vec![0.0; n];
    for k in 1..n {
        ub[k] = ub[k - 1] + d[k - 1] / total;
    }
    ub[n - 1] = 1.0;
    // Knots by averaging the parameters (The NURBS Book, eq. 9.8).
    let mut knots = vec![0.0; p + 1];
    for j in 1..n - p {
        knots.push(ub[j..j + p].iter().sum::<f64>() / p as f64);
    }
    knots.extend(std::iter::repeat_n(1.0, p + 1));
    let shape = BSpline {
        degree: p,
        poles: vec![[0.0; 2]; n],
        knots,
    };
    let mut a = vec![vec![0.0; n]; n];
    for (k, &u) in ub.iter().enumerate() {
        let i = shape.span(u);
        let b = shape.basis_derivs(i, u, 0);
        for (j, w) in b[0].iter().enumerate() {
            a[k][i - p + j] = *w;
        }
    }
    let x = solve_dense(a.clone(), points.iter().map(|q| q[0]).collect())?;
    let y = solve_dense(a, points.iter().map(|q| q[1]).collect())?;
    Some(BSpline {
        poles: x.into_iter().zip(y).map(|(x, y)| [x, y]).collect(),
        ..shape
    })
}

/// Solves `a x = b` by Gaussian elimination with partial pivoting: the
/// interpolation systems are small and banded, and the TypeScript port does
/// the same steps, so both find the same poles.
fn solve_dense(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for c in 0..n {
        let piv = (c..n).max_by(|&i, &j| a[i][c].abs().total_cmp(&a[j][c].abs()))?;
        if a[piv][c].abs() < 1e-300 {
            return None;
        }
        a.swap(c, piv);
        b.swap(c, piv);
        for r in c + 1..n {
            let f = a[r][c] / a[c][c];
            if f != 0.0 {
                let (top, rest) = a.split_at_mut(r);
                for (x, y) in rest[0][c..].iter_mut().zip(&top[c][c..]) {
                    *x -= f * y;
                }
                b[r] -= f * b[c];
            }
        }
    }
    let mut x = vec![0.0; n];
    for r in (0..n).rev() {
        let s: f64 = (r + 1..n).map(|k| a[r][k] * x[k]).sum();
        x[r] = (b[r] - s) / a[r][r];
    }
    Some(x)
}

/// Signed curvature of a parametric curve from its first two derivatives.
pub fn curvature(d1: V2, d2: V2) -> f64 {
    let s = d1[0].hypot(d1[1]);
    if s < 1e-300 {
        return 0.0;
    }
    (d1[0] * d2[1] - d1[1] * d2[0]) / (s * s * s)
}

/// Five-point Gauss–Legendre nodes and weights on [-1, 1].
pub const GAUSS5: [(f64, f64); 5] = [
    (0.0, 0.568_888_888_888_888_9),
    (-0.538_469_310_105_683_1, 0.478_628_670_499_366_5),
    (0.538_469_310_105_683_1, 0.478_628_670_499_366_5),
    (-0.906_179_845_938_664, 0.236_926_885_056_189_1),
    (0.906_179_845_938_664, 0.236_926_885_056_189_1),
];

/// ∫ (x dy − y dx) / 2 along `f` (point, derivative) from t0 to t1, split at `breaks`.
pub fn green_area(f: impl Fn(f64) -> (V2, V2), t0: f64, t1: f64, breaks: &[f64]) -> f64 {
    let (lo, hi) = (t0.min(t1), t0.max(t1));
    let mut cuts: Vec<f64> = vec![lo];
    cuts.extend(breaks.iter().copied().filter(|b| *b > lo && *b < hi));
    // A spline piece run backwards (a hole's boundary) maps its knots to descending breaks:
    // unsorted, the spans overlapped and ran backwards and the area came out wrong.
    cuts.sort_by(f64::total_cmp);
    cuts.dedup();
    cuts.push(hi);
    let mut sum = 0.0;
    for w in cuts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let h = (b - a) / 2.0;
        for (x, wt) in GAUSS5 {
            let (p, d) = f(a + h * (x + 1.0));
            sum += wt * h * (p[0] * d[1] - p[1] * d[0]) / 2.0;
        }
    }
    if t1 < t0 {
        -sum
    } else {
        sum
    }
}

/// Uniform breaks for integrating a smooth periodic function over `sweep`.
pub fn angle_breaks(t0: f64, t1: f64) -> Vec<f64> {
    let n = (((t1 - t0).abs() / TAU) * 32.0).ceil().max(4.0) as usize;
    (1..n)
        .map(|k| t0 + (t1 - t0) * k as f64 / n as f64)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolated_spline_passes_through_points() {
        let pts = [
            [0.0, 0.0],
            [10.0, 5.0],
            [20.0, -3.0],
            [30.0, 4.0],
            [42.0, 0.0],
        ];
        let s = spline_curve(&pts, 3, true).unwrap();
        assert_eq!(s.knots.len(), s.poles.len() + 4);
        for q in pts {
            let u = s.closest(q);
            let p = s.point(u);
            assert!((p[0] - q[0]).hypot(p[1] - q[1]) < 1e-9, "{q:?} {p:?}");
        }
    }

    #[test]
    fn control_spline_ends_and_derivative() {
        let pts = [[0.0, 0.0], [10.0, 10.0], [20.0, 10.0], [30.0, 0.0]];
        let s = spline_curve(&pts, 3, false).unwrap();
        assert_eq!(s.point(0.0), [0.0, 0.0]);
        let e = s.point(1.0);
        assert!((e[0] - 30.0).abs() < 1e-12 && e[1].abs() < 1e-12);
        // Clamped: the end tangent runs along the first leg of the polygon (×degree).
        let d = s.deriv(0.0);
        assert!(
            (d[0] - 30.0).abs() < 1e-9 && (d[1] - 30.0).abs() < 1e-9,
            "{d:?}"
        );
        // Finite-difference check of the derivative inside.
        let h = 1e-6;
        let (a, b) = (s.point(0.4 - h), s.point(0.4 + h));
        let fd = [(b[0] - a[0]) / (2.0 * h), (b[1] - a[1]) / (2.0 * h)];
        let d = s.deriv(0.4);
        assert!(
            (fd[0] - d[0]).abs() < 1e-5 && (fd[1] - d[1]).abs() < 1e-5,
            "{fd:?} {d:?}"
        );
        let d2 = s.derivs(0.4, 2)[2];
        let (a, b) = (s.deriv(0.4 - h), s.deriv(0.4 + h));
        let fd2 = [(b[0] - a[0]) / (2.0 * h), (b[1] - a[1]) / (2.0 * h)];
        assert!(
            (fd2[0] - d2[0]).abs() < 1e-3 && (fd2[1] - d2[1]).abs() < 1e-3,
            "{fd2:?} {d2:?}"
        );
    }

    #[test]
    fn ellipse_param_roundtrip_and_area() {
        let (c, a, k) = ([3.0, -2.0], [8.0, 6.0], 0.5);
        for t in [-3.0, -1.0, 0.0, 0.7, 2.9] {
            let p = ellipse_point(c, a, k, t);
            assert!((ellipse_param(c, a, k, p) - t).abs() < 1e-12);
        }
        let area = green_area(
            |t| (ellipse_point(c, a, k, t), ellipse_deriv(a, k, t)),
            0.0,
            TAU,
            &angle_breaks(0.0, TAU),
        );
        let expect = std::f64::consts::PI * 10.0 * 5.0;
        assert!((area - expect).abs() < 1e-9, "{area}");
    }
}
