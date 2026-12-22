//! Analytic solids (exact inside test, exact nearest point, exact volume)
//! for the analytic test cases: the same mesher path the kernel's solids
//! take, with no kernel in the loop.

use crate::linalg::{norm, sub, V3};
use crate::mesh::{Domain, Nearest};
use crate::FeaError;

/// An axis-aligned box. Faces: 0 −X, 1 +X, 2 −Y, 3 +Y, 4 −Z, 5 +Z.
pub struct BoxDomain {
    pub lo: V3,
    pub hi: V3,
}

impl BoxDomain {
    pub fn new(size: V3) -> BoxDomain {
        BoxDomain {
            lo: [0.0; 3],
            hi: size,
        }
    }
}

pub const NEG_X: u32 = 0;
pub const POS_X: u32 = 1;
pub const NEG_Y: u32 = 2;
pub const POS_Y: u32 = 3;
pub const NEG_Z: u32 = 4;
pub const POS_Z: u32 = 5;

impl Domain for BoxDomain {
    fn bounds(&self) -> (V3, V3) {
        (self.lo, self.hi)
    }
    fn classify(&self, pts: &[V3]) -> Result<Vec<bool>, FeaError> {
        Ok(pts
            .iter()
            .map(|p| (0..3).all(|a| p[a] >= self.lo[a] && p[a] <= self.hi[a]))
            .collect())
    }
    fn nearest(&self, p: V3) -> Option<Nearest> {
        let inside = (0..3).all(|a| p[a] >= self.lo[a] && p[a] <= self.hi[a]);
        let (face, q) = if inside {
            let mut best = (f64::INFINITY, 0u32);
            for (a, ((&pa, &lo), &hi)) in p.iter().zip(&self.lo).zip(&self.hi).enumerate() {
                let dl = pa - lo;
                let dh = hi - pa;
                if dl < best.0 {
                    best = (dl, (2 * a) as u32);
                }
                if dh < best.0 {
                    best = (dh, (2 * a + 1) as u32);
                }
            }
            let mut q = p;
            let a = (best.1 / 2) as usize;
            q[a] = if best.1 % 2 == 0 {
                self.lo[a]
            } else {
                self.hi[a]
            };
            (best.1, q)
        } else {
            let q = [0, 1, 2].map(|a| p[a].clamp(self.lo[a], self.hi[a]));
            let mut best = (0.0, 0u32);
            for (a, ((&pa, &lo), &hi)) in p.iter().zip(&self.lo).zip(&self.hi).enumerate() {
                let ex = (lo - pa).max(pa - hi);
                if ex > best.0 {
                    best = (ex, (2 * a + usize::from(pa > hi)) as u32);
                }
            }
            (best.1, q)
        };
        let mut normal = [0.0; 3];
        normal[(face / 2) as usize] = if face % 2 == 0 { -1.0 } else { 1.0 };
        Some(Nearest {
            point: q,
            normal,
            face,
            distance: norm(sub(p, q)),
        })
    }
    fn volume(&self) -> Option<f64> {
        Some((0..3).map(|a| self.hi[a] - self.lo[a]).product())
    }
}

/// A quarter of a thick-walled tube about Z (x ≥ 0, y ≥ 0), 0 ≤ z ≤ length.
/// Faces: 0 inner wall, 1 outer wall, 2 the x = 0 cut, 3 the y = 0 cut,
/// 4 the z = 0 end, 5 the z = length end.
pub struct QuarterTube {
    pub ri: f64,
    pub ro: f64,
    pub length: f64,
}

impl QuarterTube {
    fn candidates(&self, p: V3) -> [(u32, V3); 6] {
        let (x, y, z) = (p[0], p[1], p[2]);
        let th = y.atan2(x).clamp(0.0, std::f64::consts::FRAC_PI_2);
        let zc = z.clamp(0.0, self.length);
        let r = (x * x + y * y).sqrt().clamp(self.ri, self.ro);
        let (s, c) = th.sin_cos();
        [
            (0, [self.ri * c, self.ri * s, zc]),
            (1, [self.ro * c, self.ro * s, zc]),
            (2, [0.0, y.clamp(self.ri, self.ro), zc]),
            (3, [x.clamp(self.ri, self.ro), 0.0, zc]),
            (4, [r * c, r * s, 0.0]),
            (5, [r * c, r * s, self.length]),
        ]
    }
}

impl Domain for QuarterTube {
    fn bounds(&self) -> (V3, V3) {
        ([0.0, 0.0, 0.0], [self.ro, self.ro, self.length])
    }
    fn classify(&self, pts: &[V3]) -> Result<Vec<bool>, FeaError> {
        Ok(pts
            .iter()
            .map(|p| {
                let r = (p[0] * p[0] + p[1] * p[1]).sqrt();
                p[0] >= 0.0
                    && p[1] >= 0.0
                    && r >= self.ri
                    && r <= self.ro
                    && p[2] >= 0.0
                    && p[2] <= self.length
            })
            .collect())
    }
    fn nearest(&self, p: V3) -> Option<Nearest> {
        let (face, q) = self
            .candidates(p)
            .into_iter()
            .min_by(|a, b| norm(sub(p, a.1)).total_cmp(&norm(sub(p, b.1))))?;
        let normal = match face {
            0 => {
                let r = (q[0] * q[0] + q[1] * q[1]).sqrt().max(1e-12);
                [-q[0] / r, -q[1] / r, 0.0]
            }
            1 => {
                let r = (q[0] * q[0] + q[1] * q[1]).sqrt().max(1e-12);
                [q[0] / r, q[1] / r, 0.0]
            }
            2 => [-1.0, 0.0, 0.0],
            3 => [0.0, -1.0, 0.0],
            4 => [0.0, 0.0, -1.0],
            _ => [0.0, 0.0, 1.0],
        };
        Some(Nearest {
            point: q,
            normal,
            face,
            distance: norm(sub(p, q)),
        })
    }
    fn volume(&self) -> Option<f64> {
        Some(std::f64::consts::FRAC_PI_4 * (self.ro * self.ro - self.ri * self.ri) * self.length)
    }
}

/// A polygon in XY (counter-clockwise) extruded from z = 0 to `height`:
/// L-brackets, dumbbells and thin plates with exact faces. Faces: `i` is the
/// wall on the edge from vertex i to i + 1, `n` the bottom, `n + 1` the top.
pub struct Extrusion {
    pub poly: Vec<[f64; 2]>,
    pub height: f64,
}

impl Extrusion {
    pub fn bottom(&self) -> u32 {
        self.poly.len() as u32
    }
    pub fn top(&self) -> u32 {
        self.poly.len() as u32 + 1
    }
    fn edge(&self, i: usize) -> ([f64; 2], [f64; 2]) {
        (self.poly[i], self.poly[(i + 1) % self.poly.len()])
    }
    fn wall_nearest(&self, p: V3) -> (u32, [f64; 2], f64) {
        let mut best = (0u32, [0.0; 2], f64::INFINITY);
        for i in 0..self.poly.len() {
            let (a, b) = self.edge(i);
            let d = [b[0] - a[0], b[1] - a[1]];
            let t = (((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]))
                .clamp(0.0, 1.0);
            let q = [a[0] + t * d[0], a[1] + t * d[1]];
            let e = ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2)).sqrt();
            if e < best.2 {
                best = (i as u32, q, e);
            }
        }
        best
    }
    /// Inside the polygon, or on its outline.
    fn inside2(&self, p: V3) -> bool {
        if self.wall_nearest(p).2 < 1e-9 {
            return true;
        }
        let mut odd = false;
        for i in 0..self.poly.len() {
            let (a, b) = self.edge(i);
            if (a[1] > p[1]) != (b[1] > p[1])
                && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
            {
                odd = !odd;
            }
        }
        odd
    }
}

impl Domain for Extrusion {
    fn bounds(&self) -> (V3, V3) {
        let mut lo = [f64::INFINITY, f64::INFINITY, 0.0];
        let mut hi = [f64::NEG_INFINITY, f64::NEG_INFINITY, self.height];
        for v in &self.poly {
            for a in 0..2 {
                lo[a] = lo[a].min(v[a]);
                hi[a] = hi[a].max(v[a]);
            }
        }
        (lo, hi)
    }
    fn classify(&self, pts: &[V3]) -> Result<Vec<bool>, FeaError> {
        Ok(pts
            .iter()
            .map(|&p| p[2] >= 0.0 && p[2] <= self.height && self.inside2(p))
            .collect())
    }
    fn nearest(&self, p: V3) -> Option<Nearest> {
        let (wall, q, _) = self.wall_nearest(p);
        let (a, b) = self.edge(wall as usize);
        let l = ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt();
        let zc = p[2].clamp(0.0, self.height);
        // Over or under the polygon the caps are candidates; beside it only the walls are.
        let on = if self.inside2(p) { [p[0], p[1]] } else { q };
        [
            (
                wall,
                [q[0], q[1], zc],
                [(b[1] - a[1]) / l, -(b[0] - a[0]) / l, 0.0],
            ),
            (self.bottom(), [on[0], on[1], 0.0], [0.0, 0.0, -1.0]),
            (self.top(), [on[0], on[1], self.height], [0.0, 0.0, 1.0]),
        ]
        .into_iter()
        .map(|(face, point, normal)| Nearest {
            point,
            normal,
            face,
            distance: norm(sub(p, point)),
        })
        .min_by(|x, y| x.distance.total_cmp(&y.distance))
    }
    fn volume(&self) -> Option<f64> {
        let a: f64 = (0..self.poly.len())
            .map(|i| {
                let (p, q) = self.edge(i);
                p[0] * q[1] - q[0] * p[1]
            })
            .sum();
        Some(0.5 * a.abs() * self.height)
    }
}
