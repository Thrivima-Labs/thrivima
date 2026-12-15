//! Evaluating a DXF SPLINE exactly (any knots, rational or not), so its
//! sketch stand-in can be checked against it.

use crate::geom::{Spline, P2};

impl Spline {
    /// Number of control points.
    fn n(&self) -> usize {
        self.ctrl.len()
    }

    /// True when the knots and weights describe a curve on the control points.
    pub fn is_valid(&self) -> bool {
        let n = self.n();
        let p = self.degree;
        p >= 1
            && n > p
            && self.knots.len() == n + p + 1
            && self.knots.windows(2).all(|w| w[1] >= w[0])
            && self.knots[n] > self.knots[p]
            && (self.weights.is_empty()
                || (self.weights.len() == n && self.weights.iter().all(|w| *w > 0.0)))
    }

    /// The parameter range the curve is defined on.
    pub fn domain(&self) -> (f64, f64) {
        (self.knots[self.degree], self.knots[self.n()])
    }

    pub fn is_rational(&self) -> bool {
        let Some(&w0) = self.weights.first() else {
            return false;
        };
        self.weights
            .iter()
            .any(|w| (w - w0).abs() > 1e-12 * w0.abs().max(1.0))
    }

    /// First and last `degree + 1` knots repeated: the curve starts on the
    /// first control point and ends on the last.
    pub fn is_clamped(&self) -> bool {
        let p = self.degree;
        let k = &self.knots;
        let span = (k[k.len() - 1] - k[0]).abs().max(1e-300);
        let eq = |a: f64, b: f64| (a - b).abs() <= 1e-10 * span;
        (1..=p).all(|i| eq(k[i], k[0])) && (1..=p).all(|i| eq(k[k.len() - 1 - i], k[k.len() - 1]))
    }

    /// Clamped with evenly spaced interior knots: the knot vector the sketch
    /// spline uses for a control polygon (gc_sketch::curve::spline_curve).
    pub fn has_uniform_clamped_knots(&self) -> bool {
        if !self.is_clamped() {
            return false;
        }
        let (n, p) = (self.n(), self.degree);
        let (a, b) = self.domain();
        let inner = n - p - 1;
        (1..=inner).all(|j| {
            let want = j as f64 / (inner + 1) as f64;
            ((self.knots[p + j] - a) / (b - a) - want).abs() <= 1e-9
        })
    }

    /// The knot span holding `u`.
    fn span(&self, u: f64) -> usize {
        let (n, p) = (self.n(), self.degree);
        if u >= self.knots[n] {
            // The last non-empty span.
            let mut k = n - 1;
            while k > p && self.knots[k] >= self.knots[n] {
                k -= 1;
            }
            return k;
        }
        let mut k = p;
        while k + 1 < n && self.knots[k + 1] <= u {
            k += 1;
        }
        k
    }

    /// The point at parameter `u` (de Boor in homogeneous coordinates).
    pub fn point(&self, u: f64) -> P2 {
        let p = self.degree;
        let (a, b) = self.domain();
        let u = u.clamp(a, b);
        let k = self.span(u);
        let w = |i: usize| self.weights.get(i).copied().unwrap_or(1.0);
        let mut d: Vec<[f64; 3]> = (0..=p)
            .map(|j| {
                let i = k - p + j;
                let wi = w(i);
                [self.ctrl[i][0] * wi, self.ctrl[i][1] * wi, wi]
            })
            .collect();
        for r in 1..=p {
            for j in (r..=p).rev() {
                let i = k - p + j;
                let den = self.knots[i + p + 1 - r] - self.knots[i];
                let alpha = if den.abs() < 1e-300 {
                    0.0
                } else {
                    (u - self.knots[i]) / den
                };
                let prev = d[j - 1];
                for (v, w) in d[j].iter_mut().zip(prev) {
                    *v = (1.0 - alpha) * w + alpha * *v;
                }
            }
        }
        let q = d[p];
        [q[0] / q[2], q[1] / q[2]]
    }

    /// Points along the curve: `per_span` for every non-empty knot span, ends included.
    pub fn samples(&self, per_span: usize) -> Vec<P2> {
        let (a, b) = self.domain();
        let mut breaks: Vec<f64> = self.knots[self.degree..=self.n()].to_vec();
        breaks.dedup_by(|x, y| (*x - *y).abs() <= 1e-14 * (b - a).abs().max(1e-300));
        let mut out = Vec::new();
        for w in breaks.windows(2) {
            for s in 0..per_span {
                out.push(self.point(w[0] + (w[1] - w[0]) * s as f64 / per_span as f64));
            }
        }
        out.push(self.point(b));
        out
    }

    /// Number of non-empty knot spans.
    pub fn spans(&self) -> usize {
        let (a, b) = self.domain();
        let tol = 1e-14 * (b - a).abs().max(1e-300);
        self.knots[self.degree..=self.n()]
            .windows(2)
            .filter(|w| w[1] - w[0] > tol)
            .count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quarter_circle() -> Spline {
        // A rational quadratic quarter circle of radius 1.
        let h = std::f64::consts::FRAC_1_SQRT_2;
        Spline {
            degree: 2,
            knots: vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0],
            ctrl: vec![[1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            weights: vec![1.0, h, 1.0],
            fit: vec![],
            closed: false,
        }
    }

    #[test]
    fn rational_circle_is_exact() {
        let s = quarter_circle();
        assert!(s.is_valid() && s.is_rational() && s.is_clamped());
        for q in s.samples(16) {
            assert!(((q[0] * q[0] + q[1] * q[1]).sqrt() - 1.0).abs() < 1e-12);
        }
        assert_eq!(s.point(0.0), [1.0, 0.0]);
        let e = s.point(1.0);
        assert!(e[0].abs() < 1e-15 && (e[1] - 1.0).abs() < 1e-15);
    }

    #[test]
    fn uniform_knots_detected() {
        let s = Spline {
            degree: 3,
            knots: vec![0.0, 0.0, 0.0, 0.0, 5.0, 10.0, 10.0, 10.0, 10.0],
            ctrl: vec![[0.0, 0.0], [1.0, 1.0], [2.0, 0.0], [3.0, 1.0], [4.0, 0.0]],
            weights: vec![],
            fit: vec![],
            closed: false,
        };
        assert!(s.is_valid() && s.has_uniform_clamped_knots() && !s.is_rational());
        let mut t = s.clone();
        t.knots[4] = 3.0;
        assert!(!t.has_uniform_clamped_knots());
        // The sketch's own curve on the same control points is the same curve.
        let sk = gc_sketch::curve::spline_curve(&s.ctrl, 3, false).unwrap();
        for k in 0..=20 {
            let u = k as f64 / 20.0;
            let (a, b) = (s.point(u * 10.0), sk.point(u));
            assert!((a[0] - b[0]).abs() < 1e-12 && (a[1] - b[1]).abs() < 1e-12);
        }
    }
}
