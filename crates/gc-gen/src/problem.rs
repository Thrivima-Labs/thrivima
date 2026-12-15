//! A voxel design problem shared by all algorithms: boundary conditions,
//! which elements may hold material, which must stay solid, and symmetry.

use serde::{Deserialize, Serialize};

use crate::eval::Bcs;

/// A mirror plane normal to `axis` (0 = x, 1 = y, 2 = z). `twice` is twice
/// the plane position in element units from the grid origin, so a plane on
/// a node line (`twice` even) or through element centres (`twice` odd) maps
/// the grid onto itself.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SymPlane {
    pub axis: usize,
    pub twice: i64,
}

impl SymPlane {
    /// Snap a plane at coordinate `pos` mm (along `axis`) to the nearest
    /// half element of `bcs.grid`.
    pub fn snapped(axis: usize, pos: f64, bcs: &Bcs) -> SymPlane {
        let g = &bcs.grid;
        let t = (pos - g.origin[axis]) / g.h;
        SymPlane {
            axis,
            twice: (2.0 * t).round() as i64,
        }
    }
    /// Position of the snapped plane, mm.
    pub fn position(&self, bcs: &Bcs) -> f64 {
        bcs.grid.origin[self.axis] + self.twice as f64 * 0.5 * bcs.grid.h
    }
}

#[derive(Debug, Clone)]
pub struct Problem {
    pub bcs: Bcs,
    /// Element may hold material (design space minus avoid regions).
    pub design: Vec<bool>,
    /// Element must stay solid (keep-outs: bosses, mating faces, bought
    /// parts' seats). Always a subset of `design`.
    pub keep: Vec<bool>,
    pub symmetry: Vec<SymPlane>,
}

impl Problem {
    pub fn new(bcs: Bcs) -> Self {
        let n = bcs.grid.n_elems();
        Problem {
            bcs,
            design: vec![true; n],
            keep: vec![false; n],
            symmetry: Vec::new(),
        }
    }
    pub fn n_design(&self) -> usize {
        self.design.iter().filter(|d| **d).count()
    }
    pub fn n_keep(&self) -> usize {
        self.keep
            .iter()
            .zip(&self.design)
            .filter(|(k, d)| **k && **d)
            .count()
    }
    /// Force keep-outs solid and non-design void.
    pub fn enforce(&self, x: &mut [f64]) {
        for e in 0..x.len() {
            if !self.design[e] {
                x[e] = 0.0;
            } else if self.keep[e] {
                x[e] = 1.0;
            }
        }
    }
    fn mirror(&self, p: &SymPlane, e: usize) -> Option<usize> {
        let g = &self.bcs.grid;
        let (i, j, k) = g.elem_ijk(e);
        let mut ijk = [i as i64, j as i64, k as i64];
        let n = [g.nx as i64, g.ny as i64, g.nz as i64];
        let m = p.twice - 1 - ijk[p.axis];
        if m < 0 || m >= n[p.axis] {
            return None;
        }
        ijk[p.axis] = m;
        Some(g.elem(ijk[0] as usize, ijk[1] as usize, ijk[2] as usize))
    }
    /// Average every element with its mirror image, plane by plane. With
    /// `(a + b) / 2` both partners get the bit-identical value, so the field
    /// is exactly symmetric wherever the masks are.
    pub fn symmetrize(&self, x: &mut [f64]) {
        for p in &self.symmetry {
            for e in 0..x.len() {
                if let Some(m) = self.mirror(p, e) {
                    if m > e {
                        let v = (x[e] + x[m]) / 2.0;
                        x[e] = v;
                        x[m] = v;
                    }
                }
            }
        }
    }
    /// Largest `|x_e - x_mirror(e)|` over all planes (0 means exact).
    pub fn symmetry_error(&self, x: &[f64]) -> f64 {
        let mut worst: f64 = 0.0;
        for p in &self.symmetry {
            for e in 0..x.len() {
                if let Some(m) = self.mirror(p, e) {
                    worst = worst.max((x[e] - x[m]).abs());
                }
            }
        }
        worst
    }
    /// Material volume fraction of the design space for a density field.
    pub fn volume_fraction(&self, x: &[f64]) -> f64 {
        let n = self.n_design().max(1) as f64;
        x.iter()
            .zip(&self.design)
            .filter(|(_, d)| **d)
            .map(|(v, _)| *v)
            .sum::<f64>()
            / n
    }
    /// Keep-out elements whose density is below `solid` (a hard failure).
    pub fn keep_violations(&self, x: &[f64], solid: f64) -> usize {
        x.iter()
            .zip(&self.keep)
            .filter(|(v, k)| **k && **v < solid)
            .count()
    }
}

pub fn to_f32(x: &[f64]) -> Vec<f32> {
    x.iter().map(|v| *v as f32).collect()
}

/// The 0/1 design keeping the `v * n_design` highest-density design
/// elements (keep-outs always kept, ties broken by index).
pub fn threshold_to_volume(problem: &Problem, x: &[f64], v: f64) -> Vec<f64> {
    let mut idx: Vec<usize> = (0..x.len())
        .filter(|&e| problem.design[e] && !problem.keep[e])
        .collect();
    idx.sort_by(|&a, &b| x[b].total_cmp(&x[a]).then(a.cmp(&b)));
    let total = (v * problem.n_design() as f64).round() as usize;
    let free = total.saturating_sub(problem.n_keep());
    let mut b = vec![0.0; x.len()];
    for &e in idx.iter().take(free) {
        b[e] = 1.0;
    }
    problem.enforce(&mut b);
    b
}
