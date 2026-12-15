//! Bimodal (0/1) shape update with a perimeter term: the cheap level-set
//! style variant. Instead of advecting a signed distance function, every
//! iteration ranks elements by a smoothed strain-energy sensitivity plus a
//! perimeter reward and keeps the best `V_k` of them (soft-kill BESO,
//! Huang & Xie). The volume shrinks by `evolution_rate` per iteration until
//! it reaches the target, then the boundary keeps moving until compliance
//! settles.
//!
//! alpha_e = filtered( x_e^(p-1) * u_e^T K0 u_e ), averaged with the previous
//!           iteration's alpha (damps oscillation), then
//! alpha_e += kappa * mean(alpha) * (2 n_solid_faces(e) - 6) / 6
//! where the last term is minus the change in exposed faces if `e` flipped:
//! a perimeter penalty that removes jagged one-element features.

use crate::eval::Density;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::eval::Eval;
use crate::filter::ConeFilter;
use crate::problem::{to_f32, Problem};
use crate::trace::{Control, Stopwatch, Trace};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BesoOptions {
    pub volume_fraction: f64,
    pub evolution_rate: f64,
    pub rmin: f64,
    /// Perimeter weight relative to the mean sensitivity.
    pub kappa: f64,
    pub max_iter: usize,
    /// Converged when the last 5 compliances differ from the 5 before by
    /// less than this fraction (and the volume is on target).
    pub tol: f64,
    pub penal: f64,
}

impl Default for BesoOptions {
    fn default() -> Self {
        BesoOptions {
            volume_fraction: 0.5,
            evolution_rate: 0.03,
            rmin: 2.0,
            kappa: 0.25,
            max_iter: 70,
            tol: 0.002,
            penal: 3.0,
        }
    }
}

pub struct BesoResult {
    pub density: Vec<f64>,
    pub compliance: f64,
    pub trace: Trace,
}

const XMIN: f64 = 1e-3;

pub fn run(problem: &Problem, eval: &dyn Eval, opt: &BesoOptions, ctl: &Control) -> BesoResult {
    run_from(problem, eval, opt, None, ctl)
}

/// Polish an existing 0/1 design (e.g. a thresholded SIMP field) with the
/// same update, at its current volume or shrinking toward the target.
pub fn run_from(
    problem: &Problem,
    eval: &dyn Eval,
    opt: &BesoOptions,
    start: Option<&[f64]>,
    ctl: &Control,
) -> BesoResult {
    let sw = Stopwatch::start();
    let g = problem.bcs.grid;
    let ne = g.n_elems();
    let mut trace = Trace::new(
        if start.is_some() {
            "bimodal polish"
        } else {
            "beso"
        },
        "compliance F·u, N·mm",
    );
    let mut x: Vec<f64> = match start {
        Some(s) => s.iter().map(|v| if *v > 0.5 { 1.0 } else { 0.0 }).collect(),
        None => problem
            .design
            .iter()
            .map(|d| if *d { 1.0 } else { 0.0 })
            .collect(),
    };
    problem.enforce(&mut x);
    let filter = ConeFilter::new(opt.rmin);
    let n_design = problem.n_design();
    let n_keep = problem.n_keep();
    let target = ((opt.volume_fraction * n_design as f64).round() as usize).max(n_keep);
    let mut vol = x
        .iter()
        .zip(&problem.design)
        .filter(|(v, d)| **d && **v > 0.5)
        .count();
    let mut bcs = problem.bcs.clone();
    bcs.penal = opt.penal;
    // Drop pure-void regions: a 1e-9 stiffness contrast stalls Jacobi-PCG.
    bcs.void_cut = 2.0 * XMIN;
    bcs.tol = crate::simp::ITER_TOL;
    let mut prev_alpha: Option<Vec<f64>> = None;
    let mut compliance = f64::NAN;
    let mut stop_reason = format!("max iterations {}", opt.max_iter);
    let mut at_target_since = usize::MAX;
    for it in 0..opt.max_iter {
        if ctl.stop() {
            stop_reason = "stopped (deadline or cancel)".into();
            break;
        }
        let dens: Vec<f64> = x.iter().map(|v| v.max(XMIN)).collect();
        let field = eval.solve(Density::Field(&to_f32(&dens)), &bcs);
        trace.eval_calls += 1;
        trace.solver_iterations += field.iterations;
        compliance = field.compliance;
        trace.objective.push(compliance);
        trace.iterations = it + 1;
        bcs.warm_start = Some(Arc::new(field.u));
        let raw: Vec<f64> = (0..ne)
            .map(|e| dens[e].powf(opt.penal - 1.0) * field.energy[e])
            .collect();
        let mut alpha = filter.average(&g, &problem.design, &raw);
        if let Some(p) = &prev_alpha {
            for e in 0..ne {
                alpha[e] = 0.5 * (alpha[e] + p[e]);
            }
        }
        prev_alpha = Some(alpha.clone());
        let mean = alpha
            .iter()
            .zip(&problem.design)
            .filter(|(_, d)| **d)
            .map(|(a, _)| a)
            .sum::<f64>()
            / n_design.max(1) as f64;
        let mut score = alpha.clone();
        for e in 0..ne {
            if !problem.design[e] {
                continue;
            }
            let (i, j, k) = g.elem_ijk(e);
            let mut solid = 0;
            let nb = [
                (i > 0).then(|| g.elem(i - 1, j, k)),
                (i + 1 < g.nx).then(|| g.elem(i + 1, j, k)),
                (j > 0).then(|| g.elem(i, j - 1, k)),
                (j + 1 < g.ny).then(|| g.elem(i, j + 1, k)),
                (k > 0).then(|| g.elem(i, j, k - 1)),
                (k + 1 < g.nz).then(|| g.elem(i, j, k + 1)),
            ];
            for n in nb.into_iter().flatten() {
                if x[n] > 0.5 {
                    solid += 1;
                }
            }
            score[e] += opt.kappa * mean * (2.0 * solid as f64 - 6.0) / 6.0;
        }
        problem.symmetrize(&mut score);
        vol = ((vol as f64 * (1.0 - opt.evolution_rate)).round() as usize).max(target);
        // Keep the `vol` best design elements; keep-outs always survive.
        let mut ranked: Vec<usize> = (0..ne)
            .filter(|&e| problem.design[e] && !problem.keep[e])
            .collect();
        ranked.sort_by(|&a, &b| score[b].total_cmp(&score[a]).then(a.cmp(&b)));
        let free_slots = vol.saturating_sub(n_keep);
        let mut xnew = vec![0.0; ne];
        for &e in ranked.iter().take(free_slots) {
            xnew[e] = 1.0;
        }
        problem.enforce(&mut xnew);
        x = xnew;
        ctl.report("beso", (it + 1) as f64 / opt.max_iter as f64);
        if vol == target {
            at_target_since = at_target_since.min(it);
            let c = &trace.objective;
            if it >= at_target_since + 10 && c.len() >= 10 {
                let n = c.len();
                let a: f64 = c[n - 5..].iter().sum();
                let b: f64 = c[n - 10..n - 5].iter().sum();
                if (a - b).abs() / a < opt.tol {
                    trace.converged = true;
                    stop_reason = format!(
                        "compliance settled within {:.1} % over 10 iterations",
                        100.0 * opt.tol
                    );
                    break;
                }
            }
        }
    }
    trace.stop_reason = stop_reason;
    trace.wall_ms = sw.ms();
    BesoResult {
        density: x,
        compliance,
        trace,
    }
}
