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
