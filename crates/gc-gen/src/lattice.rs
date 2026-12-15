//! Graded lattice fill: the printable-output algorithm.
//!
//! The design space keeps a solid skin (and every keep-out); the inside is
//! a periodic cell whose relative density follows the local utilisation:
//!
//!   u_e      = max(sigma_vm / S_xy, sigma_layer / S_z)       (macro stress)
//!   rho_req  = (SF_target * u_e / C_s)^(1/m)                 (strength scaling)
//!   rho_e    = clamp(k * rho_req, rho_min, rho_max)
//!
//! with `k` = 1, or found by bisection when a target mass is set. The
//! stiffness of graded cells is homogenised as `E* = C_E rho^n E`
//! (Gibson-Ashby for bending-dominated TPMS, Deshpande-Ashby-Fleck for the
//! stretch-dominated octet); stresses redistribute when cells soften, so
//! the grade is recomputed from a fresh solve a few times.
//!
//! Cell choice from the stress state of the solid design space:
//! - mostly uniaxial stress along the build axis -> honeycomb (prisms along
//!   Z: stiff that way, no overhangs at all);
//! - mostly uniaxial along a horizontal axis -> Schwarz-P (cubic symmetry,
//!   stiffest along its axes);
//! - highly utilised and multi-axial -> octet (stretch-dominated: about
//!   twice the stiffness per mass of a TPMS at low density);
//! - otherwise -> gyroid (near-isotropic, self-supporting, smooth).

use crate::eval::Density;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::eval::{Eval, Field};
use crate::filter::Samples;
use crate::problem::{to_f32, Problem};
use crate::safety::principal;
use crate::trace::{Control, Stopwatch, Trace};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Cell {
    Gyroid,
    SchwarzP,
    Honeycomb,
    Octet,
}

impl Cell {
    pub fn name(&self) -> &'static str {
        match self {
            Cell::Gyroid => "gyroid",
            Cell::SchwarzP => "Schwarz-P",
            Cell::Honeycomb => "honeycomb",
            Cell::Octet => "octet",
        }
    }
    /// `(C_E, n)`: homogenised stiffness `E* / E = C_E rho^n`.
    pub fn stiffness(&self) -> (f64, f64) {
        match self {
            Cell::Gyroid | Cell::SchwarzP => (1.0, 2.0),
            // Along the prisms it is ~rho; across them much less. A scalar
            // model takes the conservative middle.
            Cell::Honeycomb => (1.0, 1.5),
            Cell::Octet => (1.0 / 3.0, 1.0),
        }
    }
    /// `(C_s, m)`: strength `sigma* / sigma_f = C_s rho^m`.
    pub fn strength(&self) -> (f64, f64) {
        match self {
            Cell::Gyroid | Cell::SchwarzP => (0.3, 1.5),
            Cell::Honeycomb => (0.5, 1.25),
            Cell::Octet => (0.3, 1.0),
        }
    }
    /// Field in cell units (period 1); solid where `field <= level`.
    pub fn field(&self, p: [f64; 3]) -> f64 {
        let tau = 2.0 * std::f64::consts::PI;
        match self {
            Cell::Gyroid => {
                let (x, y, z) = (tau * p[0], tau * p[1], tau * p[2]);
                x.sin() * y.cos() + y.sin() * z.cos() + z.sin() * x.cos()
            }
            Cell::SchwarzP => (tau * p[0]).cos() + (tau * p[1]).cos() + (tau * p[2]).cos(),
            Cell::Honeycomb => hex_wall_distance(p[0], p[1]),
            Cell::Octet => octet_distance(p),
        }
    }
    fn level_range(&self) -> (f64, f64) {
        match self {
            Cell::Gyroid => (-1.5, 1.5),
            Cell::SchwarzP => (-3.0, 3.0),
            Cell::Honeycomb => (0.0, 0.5),
            Cell::Octet => (0.0, 0.5),
        }
    }
    pub fn all() -> [Cell; 4] {
        [Cell::Gyroid, Cell::SchwarzP, Cell::Honeycomb, Cell::Octet]
    }
}

/// Distance to the walls of a hexagonal honeycomb with unit centre spacing
/// (prisms along z).
fn hex_wall_distance(x: f64, y: f64) -> f64 {
    let s3 = 3f64.sqrt();
    // Triangular lattice of centres: i * (1, 0) + j * (1/2, sqrt3/2).
    let j0 = (y / (s3 / 2.0)).floor() as i64;
    let mut d = [(f64::MAX, [0.0; 2]); 2];
    for j in j0 - 1..=j0 + 2 {
        let i0 = (x - 0.5 * j as f64).floor() as i64;
        for i in i0 - 1..=i0 + 2 {
            let c = [i as f64 + 0.5 * j as f64, j as f64 * s3 / 2.0];
            let dd = (x - c[0]).powi(2) + (y - c[1]).powi(2);
            if dd < d[0].0 {
                d[1] = d[0];
                d[0] = (dd, c);
            } else if dd < d[1].0 {
                d[1] = (dd, c);
            }
        }
    }
    let sep = ((d[0].1[0] - d[1].1[0]).powi(2) + (d[0].1[1] - d[1].1[1]).powi(2)).sqrt();
    (d[1].0 - d[0].0) / (2.0 * sep)
}

/// Octet truss struts (FCC nearest neighbours) around the unit cell.
fn octet_segments() -> &'static Vec<([f64; 3], [f64; 3])> {
    static SEGS: OnceLock<Vec<([f64; 3], [f64; 3])>> = OnceLock::new();
    SEGS.get_or_init(|| {
        let mut nodes = Vec::new();
        for i in -1..=2 {
            for j in -1..=2 {
                for k in -1..=2 {
                    let b = [i as f64, j as f64, k as f64];
                    nodes.push(b);
                    nodes.push([b[0] + 0.5, b[1] + 0.5, b[2]]);
                    nodes.push([b[0] + 0.5, b[1], b[2] + 0.5]);
                    nodes.push([b[0], b[1] + 0.5, b[2] + 0.5]);
                }
            }
        }
        let nn = 0.5f64.sqrt();
        let mut segs = Vec::new();
        for a in 0..nodes.len() {
            for b in a + 1..nodes.len() {
                let (p, q) = (nodes[a], nodes[b]);
                let d =
                    ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt();
                let mid = [
                    (p[0] + q[0]) / 2.0,
                    (p[1] + q[1]) / 2.0,
                    (p[2] + q[2]) / 2.0,
                ];
                if (d - nn).abs() < 1e-9 && mid.iter().all(|m| (-0.5..=1.5).contains(m)) {
                    segs.push((p, q));
                }
            }
        }
        segs
    })
}

fn octet_distance(p: [f64; 3]) -> f64 {
    let q = p.map(|v| v - v.floor());
    let mut best = f64::MAX;
    for (a, b) in octet_segments() {
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ap = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
        let t = ((ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / 0.5).clamp(0.0, 1.0);
        let d = [ap[0] - t * ab[0], ap[1] - t * ab[1], ap[2] - t * ab[2]];
        best = best.min(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    }
    best.sqrt()
}

/// Relative density as a function of level, sampled on one cell.
fn calibration(cell: Cell) -> &'static Vec<(f64, f64)> {
    static TABLES: OnceLock<Vec<Vec<(f64, f64)>>> = OnceLock::new();
    let all = TABLES.get_or_init(|| {
        Cell::all()
            .iter()
            .map(|c| {
                let n = 24;
                let mut vals = Vec::new();
                let ylen = if *c == Cell::Honeycomb {
                    3f64.sqrt()
                } else {
                    1.0
                };
                for k in 0..n {
                    for j in 0..n {
                        for i in 0..n {
                            let p = [
                                (i as f64 + 0.5) / n as f64,
                                ylen * (j as f64 + 0.5) / n as f64,
                                (k as f64 + 0.5) / n as f64,
                            ];
                            vals.push(c.field(p));
                        }
                    }
                }
                vals.sort_by(|a, b| a.total_cmp(b));
                let (lo, hi) = c.level_range();
                (0..=64)
                    .map(|s| {
                        let t = lo + (hi - lo) * s as f64 / 64.0;
                        let inside = vals.partition_point(|v| *v <= t);
                        (t, inside as f64 / vals.len() as f64)
                    })
                    .collect()
            })
            .collect()
    });
    &all[Cell::all().iter().position(|c| *c == cell).unwrap()]
}

/// Level giving relative density `rho` (linear interpolation of the table).
pub fn level_for(cell: Cell, rho: f64) -> f64 {
    let t = calibration(cell);
    let rho = rho.clamp(0.0, 1.0);
    for w in t.windows(2) {
        let ((t0, r0), (t1, r1)) = (w[0], w[1]);
        if rho >= r0 && rho <= r1 {
            return if r1 > r0 {
                t0 + (rho - r0) / (r1 - r0) * (t1 - t0)
            } else {
                t0
            };
        }
    }
    t.last().unwrap().0
}

/// The cell type recommended for a stress field, with the reason.
pub fn recommend(field: &Field, problem: &Problem, build_dir: [f64; 3]) -> (Cell, String) {
    let mat = &problem.bcs.material;
    let (mut w_sum, mut uni, mut along_z, mut util_max) = (0.0, 0.0, 0.0, 0.0f64);
    for e in 0..field.stress.len() {
        if !problem.design[e] {
            continue;
        }
        let s = &field.stress[e];
        let vm = crate::eval::von_mises(s);
        if vm <= 0.0 {
            continue;
        }
        let (vals, vecs) = principal(s);
        let (i1, i2) = if vals[0].abs() >= vals[2].abs() {
            (0, 1)
        } else {
            (2, 1)
        };
        let ratio = vals[i2].abs().max(if i1 == 0 {
            vals[2].abs()
        } else {
            vals[0].abs()
        }) / vals[i1].abs().max(1e-30);
        let w = vm * vm;
        w_sum += w;
        uni += w * (1.0 - ratio.min(1.0));
        let v = vecs[i1];
        along_z += w * (v[0] * build_dir[0] + v[1] * build_dir[1] + v[2] * build_dir[2]).abs();
        let u = crate::safety::utilisation(s, build_dir, mat);
        util_max = util_max.max(u);
    }
    let (u, a) = if w_sum > 0.0 {
        (uni / w_sum, along_z / w_sum)
    } else {
        (0.0, 0.0)
    };
    let stats = format!(
        "uniaxiality {:.2}, alignment with build axis {:.2}, peak utilisation {:.2}",
        u, a, util_max
    );
    if u > 0.6 && a > 0.7 {
        (Cell::Honeycomb, format!("stress is mostly uniaxial along the build axis ({stats}): honeycomb prisms carry it with no overhangs"))
    } else if u > 0.6 {
        (Cell::SchwarzP, format!("stress is mostly uniaxial in the layer plane ({stats}): Schwarz-P is stiffest along its axes"))
    } else if util_max > 0.5 {
        (Cell::Octet, format!("highly utilised, multi-axial stress ({stats}): the stretch-dominated octet is about twice as stiff per gram"))
    } else {
        (Cell::Gyroid, format!("multi-axial, moderate stress ({stats}): the gyroid is near-isotropic and self-supporting"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LatticeOptions {
    pub cell: Cell,
    pub cell_mm: f64,
    pub rho_min: f64,
    pub rho_max: f64,
    pub skin_mm: f64,
    pub target_sf: f64,
    /// Target material volume (mm^3); `None` grades to the safety target.
    pub target_volume: Option<f64>,
    pub grading_steps: usize,
    /// Sample spacing for the output surface, mm.
    pub sample_mm: f64,
}

pub struct LatticeResult {
    pub cell: Cell,
    /// Element relative densities (1 for skin and keep-outs).
    pub rho: Vec<f64>,
    /// Elements filled with the lattice (others are solid or void).
    pub is_lattice: Vec<bool>,
    pub samples: Samples,
    pub trace: Trace,
}

/// Element distance (in elements, chamfer 6-neighbour) to the nearest
/// non-design element or the grid boundary.
fn depth(problem: &Problem) -> Vec<f64> {
    let g = problem.bcs.grid;
    let mut d = vec![f64::MAX; g.n_elems()];
    let mut queue = std::collections::VecDeque::new();
    for e in 0..g.n_elems() {
        if !problem.design[e] {
            d[e] = 0.0;
            queue.push_back(e);
            continue;
        }
        let (i, j, k) = g.elem_ijk(e);
        if i == 0 || j == 0 || k == 0 || i + 1 == g.nx || j + 1 == g.ny || k + 1 == g.nz {
            d[e] = 1.0;
            queue.push_back(e);
        }
    }
    while let Some(e) = queue.pop_front() {
        let (i, j, k) = g.elem_ijk(e);
        let nb = [
            (i > 0).then(|| g.elem(i - 1, j, k)),
            (i + 1 < g.nx).then(|| g.elem(i + 1, j, k)),
            (j > 0).then(|| g.elem(i, j - 1, k)),
            (j + 1 < g.ny).then(|| g.elem(i, j + 1, k)),
            (k > 0).then(|| g.elem(i, j, k - 1)),
            (k + 1 < g.nz).then(|| g.elem(i, j, k + 1)),
        ];
        for n in nb.into_iter().flatten() {
            if d[n] > d[e] + 1.0 {
                d[n] = d[e] + 1.0;
                queue.push_back(n);
            }
        }
    }
    d
}

/// Stiffness fraction passed to `Eval` with penal 1.
pub fn stiffness_fraction(cell: Cell, rho: &[f64], is_lattice: &[bool]) -> Vec<f64> {
    let (ce, n) = cell.stiffness();
    rho.iter()
        .zip(is_lattice)
        .map(|(r, l)| if *l { ce * r.powf(n) } else { *r })
        .collect()
}

pub fn run(
    problem: &Problem,
    eval: &dyn Eval,
    solid: &Field,
    opt: &LatticeOptions,
    ctl: &Control,
) -> LatticeResult {
    let sw = Stopwatch::start();
    let g = problem.bcs.grid;
    let ne = g.n_elems();
    let mat = problem.bcs.material.clone();
    let mut trace = Trace::new("lattice", "estimated mass after each grading step, g");
    let skin_el = (opt.skin_mm / g.h).max(1.0);
    let dep = depth(problem);
    let is_lattice: Vec<bool> = (0..ne)
        .map(|e| problem.design[e] && !problem.keep[e] && dep[e] > skin_el)
        .collect();
    let (cs, m) = opt.cell.strength();
    let mut field = solid.clone();
    let mut rho = vec![0.0; ne];
    let mut bcs = problem.bcs.clone();
    bcs.penal = 1.0;
    let density_g = mat.density_g_cm3 / 1000.0;
    for step in 0..opt.grading_steps.max(1) {
        if ctl.stop() {
            break;
        }
        let req: Vec<f64> = (0..ne)
            .map(|e| {
                if !is_lattice[e] {
                    return 0.0;
                }
                let s = &field.stress[e];
                let u = crate::safety::utilisation(s, [0.0, 0.0, 1.0], &mat);
                (opt.target_sf * u / cs).max(0.0).powf(1.0 / m)
            })
            .collect();
        let grade = |k: f64| -> Vec<f64> {
            (0..ne)
                .map(|e| {
                    if !problem.design[e] {
                        0.0
                    } else if is_lattice[e] {
                        (k * req[e]).clamp(opt.rho_min, opt.rho_max)
                    } else {
                        1.0
                    }
                })
                .collect()
        };
        let vol = |r: &[f64]| r.iter().sum::<f64>() * g.elem_volume();
        rho = match opt.target_volume {
            None => grade(1.0),
            Some(tv) => {
                let (mut lo, mut hi) = (0.0f64, 1.0f64);
                while vol(&grade(hi)) < tv && hi < 1e6 {
                    hi *= 2.0;
                }
                for _ in 0..60 {
                    let mid = 0.5 * (lo + hi);
                    if vol(&grade(mid)) < tv {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                grade(hi)
            }
        };
        trace.objective.push(vol(&rho) * density_g);
        trace.iterations = step + 1;
        let s = stiffness_fraction(opt.cell, &rho, &is_lattice);
        field = eval.solve(Density::Field(&to_f32(&s)), &bcs);
        trace.eval_calls += 1;
        trace.solver_iterations += field.iterations;
        ctl.report(
            "lattice",
            (step + 1) as f64 / opt.grading_steps.max(1) as f64,
        );
    }
    trace.converged = true;
    trace.stop_reason = format!("{} grading steps (fixed)", trace.iterations);
    let samples = sample_field(problem, opt, &rho, &is_lattice);
    trace.wall_ms = sw.ms();
    LatticeResult {
        cell: opt.cell,
        rho,
        is_lattice,
        samples,
        trace,
    }
}

/// The lattice part as a sample field: 1 in skin and keep-outs, 0 outside
/// the design space, and `0.5 + (level(rho) - field) * scale` in graded
/// cells, so the 0.5 isosurface is the lattice surface.
fn sample_field(
    problem: &Problem,
    opt: &LatticeOptions,
    rho: &[f64],
    is_lattice: &[bool],
) -> Samples {
    let g = problem.bcs.grid;
    let hs = opt.sample_mm.min(g.h);
    let n = [g.nx, g.ny, g.nz].map(|c| ((c as f64 * g.h) / hs).round() as usize + 1);
    let (lo, hi) = opt.cell.level_range();
    let scale = 0.5 / (hi - lo);
    let mut v = vec![0f32; n[0] * n[1] * n[2]];
    // Node-averaged lattice density for a smooth grade.
    let mut node_rho = vec![0.0; g.n_nodes()];
    let mut node_w = vec![0.0; g.n_nodes()];
    for e in 0..g.n_elems() {
        if is_lattice[e] {
            for nn in g.elem_nodes(e) {
                node_rho[nn] += rho[e];
                node_w[nn] += 1.0;
            }
        }
    }
    for (r, w) in node_rho.iter_mut().zip(&node_w) {
        if *w > 0.0 {
            *r /= w;
        }
    }
    for k in 0..n[2] {
        for j in 0..n[1] {
            for i in 0..n[0] {
                let p = [i as f64 * hs, j as f64 * hs, k as f64 * hs];
                let f = [p[0] / g.h, p[1] / g.h, p[2] / g.h];
                // Elements whose closure holds the sample: a sample on a face
                // shared with a solid (skin, keep-out) element is solid, so
                // keep-outs never lose their boundary.
                let mut solid = false;
                let mut lat: Option<usize> = None;
                let rng = |a: usize, n: usize| {
                    let fl = f[a].floor();
                    let lo = if (f[a] - fl).abs() < 1e-9 {
                        fl - 1.0
                    } else {
                        fl
                    };
                    (lo.max(0.0) as usize, (fl as usize).min(n - 1))
                };
                let (x0, x1) = rng(0, g.nx);
                let (y0, y1) = rng(1, g.ny);
                let (z0, z1) = rng(2, g.nz);
                for ek in z0..=z1 {
                    for ej in y0..=y1 {
                        for ei in x0..=x1 {
                            let e = g.elem(ei, ej, ek);
                            if problem.design[e] && !is_lattice[e] {
                                solid = true;
                            } else if is_lattice[e] && lat.is_none() {
                                lat = Some(e);
                            }
                        }
                    }
                }
                let val = if solid {
                    1.0
                } else if let Some(e) = lat {
                    let (ei, ej, ek) = g.elem_ijk(e);
                    // Trilinear node interpolation.
                    let (tx, ty, tz) = (
                        (f[0] - ei as f64).clamp(0.0, 1.0),
                        (f[1] - ej as f64).clamp(0.0, 1.0),
                        (f[2] - ek as f64).clamp(0.0, 1.0),
                    );
                    let mut r = 0.0;
                    let mut wsum = 0.0;
                    for (c, nn) in g.elem_nodes(e).iter().enumerate() {
                        let w = (if c & 1 == 1 { tx } else { 1.0 - tx })
                            * (if c & 2 == 2 { ty } else { 1.0 - ty })
                            * (if c & 4 == 4 { tz } else { 1.0 - tz });
                        if node_w[*nn] > 0.0 {
                            r += w * node_rho[*nn];
                            wsum += w;
                        }
                    }
                    let r = if wsum > 0.0 { r / wsum } else { rho[e] };
                    let world = [g.origin[0] + p[0], g.origin[1] + p[1], g.origin[2] + p[2]];
                    let cp = world.map(|w| w / opt.cell_mm);
                    let t = level_for(opt.cell, r);
                    (0.5 + (t - opt.cell.field(cp)) * scale).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                v[i + n[0] * (j + n[1] * k)] = val as f32;
            }
        }
    }
    Samples {
        nx: n[0],
        ny: n[1],
        nz: n[2],
        h: hs,
        origin: g.origin,
        v,
    }
}
