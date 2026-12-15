//! Density topology optimisation: SIMP with the optimality-criteria update.
//!
//! minimise   c(x) = F^T U(x)
//! subject to K(x) U = F,  sum(x) = V* n_design,  0 <= x <= 1
//! with E(x_e) = E0 (emin + x_e^p (1 - emin)), p = 3.
//!
//! Sensitivity: dc/dx_e = -p x_e^(p-1) (1 - emin) u_e^T K0 u_e, smoothed by
//! the cone sensitivity filter of radius `rmin` elements (mesh-independent
//! members, and the first line of the minimum-member-size enforcement).
//! OC update: x_e <- clamp(x_e sqrt(-dc_e / lambda)) within a move limit,
//! lambda found by bisection so the volume constraint holds exactly.

use crate::eval::Density;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::eval::Eval;
use crate::filter::ConeFilter;
use crate::problem::{to_f32, Problem};
use crate::trace::{Control, Stopwatch, Trace};

/// Relative residual for the solves inside the loop: OC only needs the
/// sensitivities to a few digits (compliance error goes with its square).
pub const ITER_TOL: f64 = 1e-4;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimpOptions {
    /// Target material fraction of the design space (keep-outs included).
    pub volume_fraction: f64,
    pub penal: f64,
    /// Filter radius, elements.
    pub rmin: f64,
    pub move_limit: f64,
    pub max_iter: usize,
    /// Stop when the largest density change in one iteration is below this.
    pub tol_change: f64,
    /// Raise the penalty from 1 to `penal` in steps of 0.5 (each step after
    /// 12 iterations or once the design settles): the convex p = 1 problem
    /// picks the load paths, the higher penalties then push the field to
    /// 0/1. Off by default: on the MBB and cantilever cases it left more
    /// grey and cost more solves than starting at p = 3.
    pub continuation: bool,
}

impl Default for SimpOptions {
    fn default() -> Self {
        SimpOptions {
            volume_fraction: 0.5,
            penal: 3.0,
            rmin: 1.5,
            move_limit: 0.2,
            max_iter: 100,
            tol_change: 0.01,
            continuation: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SimpResult {
    pub density: Vec<f64>,
    pub compliance: f64,
    pub trace: Trace,
    /// Fraction of design elements with 0.1 < x < 0.9 at the end.
    pub grey_fraction: f64,
}

pub fn run(problem: &Problem, eval: &dyn Eval, opt: &SimpOptions, ctl: &Control) -> SimpResult {
    let sw = Stopwatch::start();
    let g = problem.bcs.grid;
    let ne = g.n_elems();
    let mut trace = Trace::new("simp", "compliance F·u, N·mm");
    let mut x: Vec<f64> = vec![opt.volume_fraction; ne];
    problem.enforce(&mut x);
    problem.symmetrize(&mut x);
    problem.enforce(&mut x);
    let filter = ConeFilter::new(opt.rmin);
    let free: Vec<bool> = (0..ne)
        .map(|e| problem.design[e] && !problem.keep[e])
        .collect();
    let n_design = problem.n_design() as f64;
    let target = opt.volume_fraction * n_design;
    let mut bcs = problem.bcs.clone();
    let mut penal = if opt.continuation {
        1.0f64.min(opt.penal)
    } else {
        opt.penal
    };
    let mut since_raise = 0usize;
    let mut final_from = 0usize;
    let mut compliance = f64::NAN;
    let mut stop_reason = format!("max iterations {}", opt.max_iter);
    for it in 0..opt.max_iter {
        bcs.penal = penal;
        bcs.tol = ITER_TOL;
        if ctl.stop() {
            stop_reason = "stopped (deadline or cancel)".into();
            break;
        }
        let field = eval.solve(Density::Field(&to_f32(&x)), &bcs);
        trace.eval_calls += 1;
        trace.solver_iterations += field.iterations;
        compliance = field.compliance;
        trace.objective.push(compliance);
        trace.iterations = it + 1;
        bcs.warm_start = Some(Arc::new(field.u));
        let dc: Vec<f64> = (0..ne)
            .map(|e| -penal * x[e].powf(penal - 1.0) * (1.0 - bcs.emin) * field.energy[e])
            .collect();
        let dc = filter.sensitivity(&g, &problem.design, &x, &dc);
        // OC bisection on the Lagrange multiplier.
        let (mut l1, mut l2) = (0.0f64, 1e9f64);
        let mut xnew = x.clone();
        // Scale-free upper bracket: grow until the volume drops under target.
        let max_dc = dc
            .iter()
            .zip(&free)
            .filter(|(_, f)| **f)
            .map(|(d, _)| -d)
            .fold(0.0, f64::max);
        if max_dc > 0.0 {
            l2 = max_dc * 1e3;
        }
        for _ in 0..200 {
            let lmid = 0.5 * (l1 + l2);
            for e in 0..ne {
                if !free[e] {
                    continue;
                }
                let be = (-dc[e]).max(0.0) / lmid;
                let cand = x[e] * be.sqrt();
                xnew[e] = cand.clamp(
                    (x[e] - opt.move_limit).max(0.0),
                    (x[e] + opt.move_limit).min(1.0),
                );
            }
            problem.enforce(&mut xnew);
            problem.symmetrize(&mut xnew);
            problem.enforce(&mut xnew);
            let vol: f64 = xnew
                .iter()
                .zip(&problem.design)
                .filter(|(_, d)| **d)
                .map(|(v, _)| v)
                .sum();
            if vol > target {
                l1 = lmid;
            } else {
                l2 = lmid;
            }
            if (l2 - l1) / (l1 + l2).max(1e-300) < 1e-9 {
                break;
            }
        }
        let change = xnew
            .iter()
            .zip(&x)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f64::max);
        x = xnew;
        ctl.report("simp", (it + 1) as f64 / opt.max_iter as f64);
        since_raise += 1;
        if penal < opt.penal {
            if change < 5.0 * opt.tol_change || since_raise >= 12 {
                penal = (penal + 0.5).min(opt.penal);
                since_raise = 0;
                final_from = trace.objective.len();
            }
            continue;
        }
        if change < opt.tol_change {
            trace.converged = true;
            stop_reason = format!("largest density change {change:.4} < {}", opt.tol_change);
            break;
        }
        // OC often leaves a few boundary elements flickering by more than
        // `tol_change` while the objective has stopped moving; accept a
        // stall of the compliance over 10 iterations as convergence too.
        let c = &trace.objective[final_from..];
        if c.len() >= 15 {
            let n = c.len();
            let spread = c[n - 10..].iter().fold(f64::MIN, |a, b| a.max(*b))
                - c[n - 10..].iter().fold(f64::MAX, |a, b| a.min(*b));
            if spread / c[n - 1] < 1e-3 {
                trace.converged = true;
                stop_reason = format!("compliance within 0.1 % over 10 iterations (largest density change {change:.3})");
                break;
            }
        }
    }
    trace.stop_reason = stop_reason;
    trace.wall_ms = sw.ms();
    let grey = x
        .iter()
        .zip(&problem.design)
        .filter(|(v, d)| **d && **v > 0.1 && **v < 0.9)
        .count() as f64
        / n_design.max(1.0);
    SimpResult {
        density: x,
        compliance,
        trace,
        grey_fraction: grey,
    }
}
