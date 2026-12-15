//! Parametric rib template for the evolutionary search: a plain bracket
//! family built from the problem's own fixtures, loads and keep-outs, so it
//! applies to any design space.
//!
//! Parameters (mm unless noted):
//! 0 `flange`: material within this distance of the fixture faces;
//! 1 `pad`: material within this distance of the load faces;
//! 2 `boss_wall`: extra wall around keep-outs (screw bosses);
//! 3 `rib_width`: diameter of two straight ribs from fixture to load;
//! 4 `rib_spread` (0..1): rib positions, offset across the bending plane as
//!   a fraction of the half-width (0 merges them into one central rib);
//! 5 `web`: thickness of a web in the bending plane between the ribs.
//! Everything is clipped to the design space; keep-outs are always solid.

use crate::eval::Density;
use serde::{Deserialize, Serialize};

use crate::eval::Field;
use crate::mesh::{cross, dot, normalize, sub};
use crate::problem::Problem;

pub const NAMES: [&str; 6] = [
    "flange_mm",
    "pad_mm",
    "boss_wall_mm",
    "rib_width_mm",
    "rib_spread",
    "web_mm",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Template {
    pub lo: Vec<f64>,
    pub hi: Vec<f64>,
    c_fix: [f64; 3],
    c_load: [f64; 3],
    lateral: [f64; 3],
    web_normal: [f64; 3],
    half_width: f64,
}

/// Per-problem distance fields, computed once.
pub struct Raster<'a> {
    pub problem: &'a Problem,
    d_fix: Vec<f64>,
    d_load: Vec<f64>,
    d_keep: Vec<f64>,
}

fn nearest(points: &[[f64; 3]], c: [f64; 3]) -> f64 {
    points
        .iter()
        .map(|p| {
            let d = sub(*p, c);
            dot(d, d)
        })
        .fold(f64::MAX, f64::min)
        .sqrt()
}

fn centroid(points: &[[f64; 3]]) -> [f64; 3] {
    let mut c = [0.0; 3];
    for p in points {
        for a in 0..3 {
            c[a] += p[a] / points.len().max(1) as f64;
        }
    }
    c
}

fn fixed_nodes(p: &Problem) -> Vec<usize> {
    let mut v: Vec<usize> = p.bcs.fixed_dofs.iter().map(|d| d / 3).collect();
    v.dedup();
    v
}

impl Template {
    pub fn new(p: &Problem) -> Template {
        let g = p.bcs.grid;
        let fix: Vec<[f64; 3]> = fixed_nodes(p).into_iter().map(|n| g.node_pos(n)).collect();
        let load: Vec<[f64; 3]> = p.bcs.loads.iter().map(|(n, _)| g.node_pos(*n)).collect();
        let c_fix = centroid(&fix);
        let c_load = centroid(&load);
        let path = normalize(sub(c_load, c_fix));
        let f = normalize(p.bcs.total_load());
        let mut lateral = normalize(cross(path, f));
        if dot(lateral, lateral) < 0.5 {
            let helper = if path[0].abs() < 0.9 {
                [1.0, 0.0, 0.0]
            } else {
                [0.0, 1.0, 0.0]
            };
            lateral = normalize(cross(path, helper));
        }
        // Half-width of the design space across the bending plane.
        let mut lo = f64::MAX;
        let mut hi = f64::MIN;
        for e in 0..g.n_elems() {
            if p.design[e] {
                let s = dot(sub(g.elem_centre(e), c_fix), lateral);
                lo = lo.min(s);
                hi = hi.max(s);
            }
        }
        let half_width = (0.5 * (hi - lo)).max(g.h);
        let span = dot(sub(c_load, c_fix), sub(c_load, c_fix)).sqrt().max(g.h);
        let h = g.h;
        Template {
            lo: vec![h, h, 0.0, h, 0.0, 0.0],
            hi: vec![0.5 * span, 0.5 * span, 4.0 * h, half_width, 1.0, half_width],
            c_fix,
            c_load,
            lateral,
            web_normal: lateral,
            half_width,
        }
    }
    pub fn decode(&self, u: &[f64]) -> Vec<f64> {
        u.iter()
            .enumerate()
            .map(|(i, v)| self.lo[i] + v.clamp(0.0, 1.0) * (self.hi[i] - self.lo[i]))
            .collect()
    }
}

fn dist_segment(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let ab = sub(b, a);
    let l2 = dot(ab, ab);
    let t = if l2 > 0.0 {
        (dot(sub(p, a), ab) / l2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let q = [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]];
    let d = sub(p, q);
    dot(d, d).sqrt()
}

impl<'a> Raster<'a> {
    pub fn new(problem: &'a Problem) -> Self {
        let g = problem.bcs.grid;
        let fix: Vec<[f64; 3]> = fixed_nodes(problem)
            .into_iter()
            .map(|n| g.node_pos(n))
            .collect();
        let load: Vec<[f64; 3]> = problem
            .bcs
            .loads
            .iter()
            .map(|(n, _)| g.node_pos(*n))
            .collect();
        let keep: Vec<[f64; 3]> = (0..g.n_elems())
            .filter(|&e| problem.keep[e])
            .map(|e| g.elem_centre(e))
            .collect();
        let mut d_fix = vec![f64::MAX; g.n_elems()];
        let mut d_load = vec![f64::MAX; g.n_elems()];
        let mut d_keep = vec![f64::MAX; g.n_elems()];
        for e in 0..g.n_elems() {
            if problem.design[e] {
                let c = g.elem_centre(e);
                d_fix[e] = nearest(&fix, c);
                d_load[e] = nearest(&load, c);
                if !keep.is_empty() {
                    d_keep[e] = nearest(&keep, c);
                }
            }
        }
        Raster {
            problem,
            d_fix,
            d_load,
            d_keep,
        }
    }

    /// 0/1 density for physical parameters `x` (see [`NAMES`]), with pieces
    /// not connected to a fixture removed.
    pub fn density(&self, t: &Template, x: &[f64]) -> Vec<f64> {
        let p = self.problem;
        let g = p.bcs.grid;
        let path = sub(t.c_load, t.c_fix);
        let plen2 = dot(path, path).max(1e-12);
        let off = x[4] * t.half_width;
        let ribs = [
            (
                [0, 1, 2].map(|a| t.c_fix[a] + off * t.lateral[a]),
                [0, 1, 2].map(|a| t.c_load[a] + off * t.lateral[a]),
            ),
            (
                [0, 1, 2].map(|a| t.c_fix[a] - off * t.lateral[a]),
                [0, 1, 2].map(|a| t.c_load[a] - off * t.lateral[a]),
            ),
        ];
        let mut rho = vec![0.0; g.n_elems()];
        for e in 0..g.n_elems() {
            if !p.design[e] {
                continue;
            }
            let c = g.elem_centre(e);
            let along = dot(sub(c, t.c_fix), path) / plen2;
            let on = p.keep[e]
                || self.d_fix[e] <= x[0]
                || self.d_load[e] <= x[1]
                || self.d_keep[e] <= x[2] + 0.5 * g.h
                || ribs
                    .iter()
                    .any(|(a, b)| dist_segment(c, *a, *b) <= 0.5 * x[3])
                || (x[5] > 0.0
                    && (-0.05..=1.05).contains(&along)
                    && dot(sub(c, t.c_fix), t.web_normal).abs() <= 0.5 * x[5].max(0.0)
                    && dot(sub(c, t.c_fix), t.lateral).abs() <= off + 0.5 * x[3]);
            if on {
                rho[e] = 1.0;
            }
        }
        rho
    }
}

/// Solid elements reachable from the fixtures (6-neighbour), and whether
/// every loaded node touches one of them.
pub fn connected(p: &Problem, rho: &[f64]) -> (Vec<bool>, bool) {
    let g = p.bcs.grid;
    let mut seen = vec![false; g.n_elems()];
    let mut fixed_node = vec![false; g.n_nodes()];
    for d in &p.bcs.fixed_dofs {
        fixed_node[d / 3] = true;
    }
    let mut stack: Vec<usize> = (0..g.n_elems())
        .filter(|&e| rho[e] > 0.5 && g.elem_nodes(e).iter().any(|n| fixed_node[*n]))
        .collect();
    for &e in &stack {
        seen[e] = true;
    }
    while let Some(e) = stack.pop() {
        let (i, j, k) = g.elem_ijk(e);
        let nb = [
            (i > 0).then(|| g.elem(i.wrapping_sub(1), j, k)),
            (i + 1 < g.nx).then(|| g.elem(i + 1, j, k)),
            (j > 0).then(|| g.elem(i, j.wrapping_sub(1), k)),
            (j + 1 < g.ny).then(|| g.elem(i, j + 1, k)),
            (k > 0).then(|| g.elem(i, j, k.wrapping_sub(1))),
            (k + 1 < g.nz).then(|| g.elem(i, j, k + 1)),
        ];
        for n in nb.into_iter().flatten() {
            if !seen[n] && rho[n] > 0.5 {
                seen[n] = true;
                stack.push(n);
            }
        }
    }
    let mut node_ok = vec![false; g.n_nodes()];
    for e in 0..g.n_elems() {
        if seen[e] {
            for n in g.elem_nodes(e) {
                node_ok[n] = true;
            }
        }
    }
    let loads_ok = p.bcs.loads.iter().all(|(n, _)| node_ok[*n]);
    (seen, loads_ok)
}

/// Result of evaluating one parameter vector.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParamEval {
    pub mass_g: f64,
    pub safety_factor: f64,
    pub compliance: f64,
    pub connected: bool,
    /// Penalised objective: mass + 2 M_full max(0, 1 - SF/target), plus
    /// 2 M_full if the load is not connected to a fixture.
    pub objective: f64,
}

/// Solve a 0/1 density (void dropped) and return the field.
pub fn solve_binary(p: &Problem, eval: &dyn crate::eval::Eval, rho: &[f64]) -> Field {
    let mut bcs = p.bcs.clone();
    bcs.penal = 1.0;
    bcs.void_cut = 0.5;
    let dens: Vec<f32> = rho
        .iter()
        .map(|v| if *v > 0.5 { 1.0 } else { 1e-3 })
        .collect();
    eval.solve(Density::Field(&dens), &bcs)
}
