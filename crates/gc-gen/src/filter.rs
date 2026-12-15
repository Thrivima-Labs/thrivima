//! Neighbourhood filters on the element grid, and grey-scale morphology on
//! sample grids (used to enforce the minimum member size on output).

use crate::eval::Grid;

/// Cone-weighted neighbourhood `w = rmin - dist` (in elements), restricted to
/// elements where `mask` is true.
pub struct ConeFilter {
    offsets: Vec<(i32, i32, i32, f64)>,
    pub rmin: f64,
}

impl ConeFilter {
    pub fn new(rmin: f64) -> Self {
        let r = rmin.ceil() as i32;
        let mut offsets = Vec::new();
        for dz in -r..=r {
            for dy in -r..=r {
                for dx in -r..=r {
                    let d = ((dx * dx + dy * dy + dz * dz) as f64).sqrt();
                    let w = rmin - d;
                    if w > 0.0 {
                        offsets.push((dx, dy, dz, w));
                    }
                }
            }
        }
        ConeFilter { offsets, rmin }
    }

    fn each(&self, g: &Grid, e: usize, mask: &[bool], mut f: impl FnMut(usize, f64)) {
        let (i, j, k) = g.elem_ijk(e);
        for &(dx, dy, dz, w) in &self.offsets {
            let (a, b, c) = (i as i32 + dx, j as i32 + dy, k as i32 + dz);
            if a < 0 || b < 0 || c < 0 || a >= g.nx as i32 || b >= g.ny as i32 || c >= g.nz as i32 {
                continue;
            }
            let n = g.elem(a as usize, b as usize, c as usize);
            if mask[n] {
                f(n, w);
            }
        }
    }

    /// Sigmund's sensitivity filter:
    /// `dc_e <- sum_f w_ef rho_f dc_f / (max(1e-3, rho_e) sum_f w_ef)`.
    pub fn sensitivity(&self, g: &Grid, mask: &[bool], rho: &[f64], dc: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; dc.len()];
        for e in 0..dc.len() {
            if !mask[e] {
                continue;
            }
            let (mut num, mut den) = (0.0, 0.0);
            self.each(g, e, mask, |n, w| {
                num += w * rho[n] * dc[n];
                den += w;
            });
            out[e] = num / (rho[e].max(1e-3) * den);
        }
        out
    }

    /// Plain weighted average (density filter / smoothing).
    pub fn average(&self, g: &Grid, mask: &[bool], x: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; x.len()];
        for e in 0..x.len() {
            if !mask[e] {
                continue;
            }
            let (mut num, mut den) = (0.0, 0.0);
            self.each(g, e, mask, |n, w| {
                num += w * x[n];
                den += w;
            });
            out[e] = num / den;
        }
        out
    }
}

/// A scalar field on an `nx * ny * nz` sample lattice (x fastest).
#[derive(Debug, Clone)]
pub struct Samples {
    pub nx: usize,
    pub ny: usize,
    pub nz: usize,
    /// Sample spacing, mm, and the position of sample (0,0,0).
    pub h: f64,
    pub origin: [f64; 3],
    pub v: Vec<f32>,
}

impl Samples {
    #[inline]
    pub fn idx(&self, i: usize, j: usize, k: usize) -> usize {
        i + self.nx * (j + self.ny * k)
    }
    pub fn get(&self, i: usize, j: usize, k: usize) -> f32 {
        self.v[self.idx(i, j, k)]
    }
}

/// Integer offsets of a discrete ball of radius `r` samples.
fn ball(r: f64) -> Vec<(i32, i32, i32)> {
    let ri = r.floor() as i32;
    let mut out = Vec::new();
    for dz in -ri..=ri {
        for dy in -ri..=ri {
            for dx in -ri..=ri {
                if ((dx * dx + dy * dy + dz * dz) as f64) <= r * r + 1e-9 {
                    out.push((dx, dy, dz));
                }
            }
        }
    }
    out
}

/// Grey-scale erosion (min) or dilation (max) with a ball. Samples outside
/// the lattice count as 0 (void), so erosion eats into the boundary.
fn morph(s: &Samples, r: f64, dilate: bool) -> Samples {
    let b = ball(r);
    let mut out = s.clone();
    for k in 0..s.nz {
        for j in 0..s.ny {
            for i in 0..s.nx {
                let mut m = if dilate { f32::MIN } else { f32::MAX };
                for &(dx, dy, dz) in &b {
                    let (a, bb, c) = (i as i32 + dx, j as i32 + dy, k as i32 + dz);
                    let v = if a < 0
                        || bb < 0
                        || c < 0
                        || a >= s.nx as i32
                        || bb >= s.ny as i32
                        || c >= s.nz as i32
                    {
                        0.0
                    } else {
                        s.get(a as usize, bb as usize, c as usize)
                    };
                    m = if dilate { m.max(v) } else { m.min(v) };
                }
                let id = s.idx(i, j, k);
                out.v[id] = m;
            }
        }
    }
    out
}

/// Opening (erode then dilate) with a ball of radius `r` samples: removes
/// every feature a ball of that radius cannot pass through, i.e. members
/// thinner than about `2 r` sample spacings. Commutes with thresholding.
pub fn open(s: &Samples, r: f64) -> Samples {
    if r < 1.0 {
        return s.clone();
    }
    morph(&morph(s, r, false), r, true)
}
