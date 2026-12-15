//! Nelder-Mead: [`minimize`] in a box, used to polish a GA candidate (on the
//! same penalised objective, in the normalised gene box [0, 1]) and the best
//! shape-study individual (offsets as fractions of the move bound, [-1, 1]). Standard
//! coefficients: reflection 1, expansion 2, contraction 0.5, shrink 0.5.
//! Gradient-free because the objective is piecewise constant in the genes
//! (elements switch on and off) and noisy at that scale.

use crate::ga::{Evaluator, Individual};
use crate::trace::{Control, Stopwatch, Trace};

pub struct NmResult {
    pub best: Individual,
    pub trace: Trace,
}

pub fn polish(ev: &mut Evaluator, start: &[f64], max_evals: usize, ctl: &Control) -> NmResult {
    let sw = Stopwatch::start();
    let solves0 = ev.solves;
    let iters0 = ev.solver_iterations;
    let mut f = |x: &[f64]| {
        let e = ev.eval_u(x);
        (e.objective, e)
    };
    let (genes, eval, mut trace) = minimize(
        &mut f,
        start,
        0.1,
        (0.0, 1.0),
        max_evals,
        ctl,
        "best penalised mass, g",
    );
    trace.eval_calls = ev.solves - solves0;
    trace.solver_iterations = ev.solver_iterations - iters0;
    trace.wall_ms = sw.ms();
    NmResult {
        best: Individual { genes, eval },
        trace,
    }
}

/// Nelder-Mead in the box `[lo, hi]^n` (points clamped into it), from
/// `start` with an initial simplex of `step` along each axis (stepping back
/// when that would leave the box). `f` returns the objective and whatever
/// the caller wants back for the best point. Stops at `max_evals`, at a
/// collapsed simplex (spread ≤ 1e-4 relative or size < 1e-3), or when `ctl`
/// says so. The trace's objective is the best value per iteration.
pub fn minimize<E: Clone>(
    f: &mut dyn FnMut(&[f64]) -> (f64, E),
    start: &[f64],
    step: f64,
    (lo, hi): (f64, f64),
    max_evals: usize,
    ctl: &Control,
    label: &str,
) -> (Vec<f64>, E, Trace) {
    let n = start.len();
    let mut trace = Trace::new("nelder-mead", label);
    let clamp = |x: Vec<f64>| -> Vec<f64> { x.into_iter().map(|v| v.clamp(lo, hi)).collect() };
    let mut evals = 0usize;
    let mut call = |x: &[f64], evals: &mut usize| {
        *evals += 1;
        f(x)
    };
    let mut simplex: Vec<(Vec<f64>, (f64, E))> = Vec::with_capacity(n + 1);
    let s0 = clamp(start.to_vec());
    let e0 = call(&s0, &mut evals);
    simplex.push((s0.clone(), e0));
    for i in 0..n {
        let mut x = s0.clone();
        x[i] = if x[i] + step <= hi {
            x[i] + step
        } else {
            x[i] - step
        };
        let e = call(&x, &mut evals);
        simplex.push((x, e));
    }
    let mut stop = format!("evaluation limit {max_evals}");
    while evals + 2 <= max_evals {
        if ctl.stop() {
            stop = "stopped (deadline or cancel)".into();
            break;
        }
        simplex.sort_by(|a, b| a.1 .0.total_cmp(&b.1 .0));
        trace.objective.push(simplex[0].1 .0);
        trace.iterations += 1;
        let (fb, fw) = (simplex[0].1 .0, simplex[n].1 .0);
        let size = (1..=n)
            .map(|i| {
                simplex[i]
                    .0
                    .iter()
                    .zip(&simplex[0].0)
                    .map(|(a, b)| (a - b).abs())
                    .fold(0.0, f64::max)
            })
            .fold(0.0, f64::max);
        if (fw - fb).abs() <= 1e-4 * fb.abs().max(1e-9) || size < 1e-3 {
            trace.converged = true;
            stop = format!(
                "simplex collapsed (spread {:.2e}, size {:.1e})",
                fw - fb,
                size
            );
            break;
        }
        let centroid: Vec<f64> = (0..n)
            .map(|j| simplex[..n].iter().map(|s| s.0[j]).sum::<f64>() / n as f64)
            .collect();
        let along = |t: f64, worst: &[f64]| {
            clamp(
                (0..n)
                    .map(|j| centroid[j] + t * (worst[j] - centroid[j]))
                    .collect(),
            )
        };
        let worst = simplex[n].0.clone();
        let xr = along(-1.0, &worst);
        let er = call(&xr, &mut evals);
        if er.0 < simplex[0].1 .0 {
            let xe = along(-2.0, &worst);
            let ee = call(&xe, &mut evals);
            simplex[n] = if ee.0 < er.0 { (xe, ee) } else { (xr, er) };
        } else if er.0 < simplex[n - 1].1 .0 {
            simplex[n] = (xr, er);
        } else {
            let xc = along(0.5, &worst);
            let ec = call(&xc, &mut evals);
            if ec.0 < simplex[n].1 .0 {
                simplex[n] = (xc, ec);
            } else {
                if evals + n > max_evals {
                    stop = format!("evaluation limit {max_evals} (a shrink would need {n} more)");
                    break;
                }
                let best = simplex[0].0.clone();
                for i in 1..=n {
                    let x = clamp(
                        (0..n)
                            .map(|j| best[j] + 0.5 * (simplex[i].0[j] - best[j]))
                            .collect(),
                    );
                    let e = call(&x, &mut evals);
                    simplex[i] = (x, e);
                }
            }
        }
    }
    simplex.sort_by(|a, b| a.1 .0.total_cmp(&b.1 .0));
    trace.stop_reason = stop;
    trace.eval_calls = evals;
    let (x, (_, e)) = simplex.swap_remove(0);
    (x, e, trace)
}
