//! CMA-ES (covariance matrix adaptation evolution strategy), the standard
//! (μ/μ_w, λ) form of Hansen's tutorial (arXiv:1604.00772): full covariance
//! with rank-one and rank-μ updates, cumulative step-size adaptation (CSA),
//! population λ = 4 + ⌊3 ln n⌋.
//!
//! Why this for shape studies: the variables are a few dozen smooth lattice
//! offsets, the objective (mass plus penalties from a re-meshed FEA) is
//! continuous but has no cheap gradient, and evaluations batch well (a
//! generation is evaluated in parallel). CMA-ES learns the variables'
//! coupling (moving a handle and its neighbour together) in the covariance,
//! which coordinate methods and Nelder–Mead cannot at this dimension.
//!
//! Box bounds [lo, hi]: a sample is evaluated at its projection into the box
//! plus a quadratic penalty on the distance outside (the usual repair that
//! keeps the distribution's own statistics unbiased).
//!
//! Step size: `monotone_sigma` (the shape study's setting) never lets σ grow,
//! σ ← min(σ, σ_CSA). Plain CSA may raise σ when successive steps line up;
//! the trace records CSA's own proposal next to the σ used, and how many
//! generations the cap held, so the effect of the cap is visible.

use crate::trace::{Control, Stopwatch, Trace};
use serde::{Deserialize, Serialize};

/// Deterministic pseudo-random numbers (SplitMix64), normals by Box–Muller.
pub struct Rng {
    state: u64,
    spare: Option<f64>,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
            spare: None,
        }
    }
    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in (0, 1).
    pub fn uniform(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    pub fn normal(&mut self) -> f64 {
        if let Some(s) = self.spare.take() {
            return s;
        }
        let (u, v) = (self.uniform(), self.uniform());
        let r = (-2.0 * u.ln()).sqrt();
        let t = 2.0 * std::f64::consts::PI * v;
        self.spare = Some(r * t.sin());
        r * t.cos()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CmaOptions {
    /// Initial step size, in the variables' units.
    pub sigma0: f64,
    /// 0: the default 4 + ⌊3 ln n⌋.
    pub lambda: usize,
    pub max_generations: usize,
    /// Stop when the best objective has not improved by more than
    /// `stall_tol` (relative) for this many generations.
    pub stall_generations: usize,
    pub stall_tol: f64,
    /// Stop when σ falls below this.
    pub min_sigma: f64,
    pub seed: u64,
    pub monotone_sigma: bool,
    pub bounds: (f64, f64),
}

impl Default for CmaOptions {
    fn default() -> Self {
        CmaOptions {
            sigma0: 0.25,
            lambda: 0,
            max_generations: 20,
            stall_generations: 5,
            stall_tol: 1e-4,
            min_sigma: 1e-3,
            seed: 1,
            monotone_sigma: true,
            bounds: (-1.0, 1.0),
        }
    }
}

pub fn default_lambda(n: usize) -> usize {
    4 + (3.0 * (n.max(1) as f64).ln()).floor() as usize
}

/// Per generation: what a reader needs to judge the run.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct CmaTrace {
    pub n: usize,
    pub lambda: usize,
    pub mu: usize,
    pub mu_eff: f64,
    /// σ used in each generation (the one samples were drawn with).
    pub sigma: Vec<f64>,
    /// What CSA alone would have set after each generation.
    pub sigma_csa: Vec<f64>,
    /// Generations in which the monotone cap held σ below CSA's proposal.
    pub sigma_capped: usize,
    /// Best objective so far, after each generation.
    pub best: Vec<f64>,
    /// Best objective within each generation.
    pub generation_best: Vec<f64>,
    /// Condition number of C at the end (largest / smallest eigenvalue).
    pub condition: f64,
}

pub struct CmaResult<E> {
    pub x: Vec<f64>,
    pub f: f64,
    pub extra: E,
    pub trace: Trace,
    pub cma: CmaTrace,
    /// Every evaluated point (projected into the box) with its objective,
    /// in evaluation order: the study picks extra candidates from it.
    pub archive: Vec<(Vec<f64>, f64, E)>,
}

/// Symmetric eigen-decomposition (cyclic Jacobi): eigenvalues and the
/// eigenvectors as columns (`v[row][col]`).
pub fn sym_eigen(a: &[Vec<f64>]) -> (Vec<f64>, Vec<Vec<f64>>) {
    let n = a.len();
    let mut m = a.to_vec();
    let mut v = vec![vec![0.0; n]; n];
    for (i, row) in v.iter_mut().enumerate() {
        row[i] = 1.0;
    }
    for _sweep in 0..60 {
        let mut off = 0.0;
        let mut diag = 0.0;
        for i in 0..n {
            diag += m[i][i] * m[i][i];
            for j in (i + 1)..n {
                off += m[i][j] * m[i][j];
            }
        }
        if off <= 1e-24 * diag.max(1e-300) {
            break;
        }
        for p in 0..n {
            for q in (p + 1)..n {
                if m[p][q].abs() < 1e-300 {
                    continue;
                }
                let theta = (m[q][q] - m[p][p]) / (2.0 * m[p][q]);
                let t = if theta == 0.0 {
                    1.0
                } else {
                    theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt())
                };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let (mkp, mkq) = (m[k][p], m[k][q]);
                    m[k][p] = c * mkp - s * mkq;
                    m[k][q] = s * mkp + c * mkq;
                }
                for k in 0..n {
                    let (mpk, mqk) = (m[p][k], m[q][k]);
                    m[p][k] = c * mpk - s * mqk;
                    m[q][k] = s * mpk + c * mqk;
                }
                for row in v.iter_mut() {
                    let (vp, vq) = (row[p], row[q]);
                    row[p] = c * vp - s * vq;
                    row[q] = s * vp + c * vq;
                }
            }
        }
    }
    ((0..n).map(|i| m[i][i]).collect(), v)
}

/// Evaluates a whole generation: objective and extra data per point.
pub type Batch<'a, E> = dyn FnMut(&[Vec<f64>]) -> Vec<(f64, E)> + 'a;

/// Minimise `f` from `x0`. `f` takes a whole generation (so it can evaluate
/// in parallel) and returns objective and extra data per point.
pub fn minimize<E: Clone>(
    f: &mut Batch<'_, E>,
    x0: &[f64],
    o: &CmaOptions,
    max_evals: usize,
    ctl: &Control,
    label: &str,
) -> CmaResult<E> {
    let sw = Stopwatch::start();
    let n = x0.len();
    let lambda = if o.lambda > 0 {
        o.lambda
    } else {
        default_lambda(n)
    };
    let mu = lambda / 2;
    let mut w: Vec<f64> = (0..mu)
        .map(|i| (mu as f64 + 0.5).ln() - ((i + 1) as f64).ln())
        .collect();
    let ws: f64 = w.iter().sum();
    w.iter_mut().for_each(|x| *x /= ws);
    let mu_eff = 1.0 / w.iter().map(|x| x * x).sum::<f64>();
    let nf = n as f64;
    let cs = (mu_eff + 2.0) / (nf + mu_eff + 5.0);
    let ds = 1.0 + 2.0 * (((mu_eff - 1.0) / (nf + 1.0)).sqrt() - 1.0).max(0.0) + cs;
    let cc = (4.0 + mu_eff / nf) / (nf + 4.0 + 2.0 * mu_eff / nf);
    let c1 = 2.0 / ((nf + 1.3).powi(2) + mu_eff);
    let cmu = (1.0 - c1).min(2.0 * (mu_eff - 2.0 + 1.0 / mu_eff) / ((nf + 2.0).powi(2) + mu_eff));
    let chi_n = nf.sqrt() * (1.0 - 1.0 / (4.0 * nf) + 1.0 / (21.0 * nf * nf));
    let (lo, hi) = o.bounds;

    let mut rng = Rng::new(o.seed);
    let mut m = x0.to_vec();
    let mut sigma = o.sigma0;
    let mut c = vec![vec![0.0; n]; n];
    for (i, row) in c.iter_mut().enumerate() {
        row[i] = 1.0;
    }
    let mut b = c.clone();
    let mut d = vec![1.0; n];
    let mut ps = vec![0.0; n];
    let mut pc = vec![0.0; n];

    let mut trace = Trace::new("cma-es", label);
    let mut ct = CmaTrace {
        n,
        lambda,
        mu,
        mu_eff,
        ..Default::default()
    };
    let mut best: Option<(Vec<f64>, f64, E)> = None;
    let mut archive = Vec::new();
    let mut evals = 0usize;
    let mut stall = 0usize;
    let mut stop = format!("generation limit {}", o.max_generations);

    for gen in 0..o.max_generations {
        if ctl.stop() {
            stop = "stopped (deadline or cancel)".into();
            break;
        }
        if evals + lambda > max_evals {
            stop = format!(
                "evaluation budget ({evals} of {max_evals} used; a generation needs {lambda})"
            );
            break;
        }
        // Sample.
        let mut ys = Vec::with_capacity(lambda);
        let mut xs = Vec::with_capacity(lambda);
        let mut proj = Vec::with_capacity(lambda);
        for _ in 0..lambda {
            let z: Vec<f64> = (0..n).map(|_| rng.normal()).collect();
            let y: Vec<f64> = (0..n)
                .map(|i| (0..n).map(|j| b[i][j] * d[j] * z[j]).sum())
                .collect();
            let x: Vec<f64> = (0..n).map(|i| m[i] + sigma * y[i]).collect();
            proj.push(x.iter().map(|v| v.clamp(lo, hi)).collect::<Vec<f64>>());
            ys.push(y);
            xs.push(x);
        }
        ct.sigma.push(sigma);
        let vals = f(&proj);
        evals += lambda;
        let mut scored: Vec<(usize, f64)> = vals
            .iter()
            .enumerate()
            .map(|(k, (fv, _))| {
                let out: f64 = xs[k]
                    .iter()
                    .zip(&proj[k])
                    .map(|(a, p)| (a - p) * (a - p))
                    .sum();
                (k, fv + out)
            })
            .collect();
        for (k, (fv, e)) in vals.iter().enumerate() {
            archive.push((proj[k].clone(), *fv, e.clone()));
        }
        scored.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)));
        // Best so far is judged on the projected point's own objective.
        let gen_best = vals
            .iter()
            .enumerate()
            .min_by(|a, b| a.1 .0.total_cmp(&b.1 .0).then(a.0.cmp(&b.0)))
            .map(|(k, v)| (k, v.0))
            .expect("lambda > 0");
        ct.generation_best.push(gen_best.1);
        let prev = best.as_ref().map(|b| b.1);
        if prev.is_none_or(|p| gen_best.1 < p) {
            best = Some((
                proj[gen_best.0].clone(),
                gen_best.1,
                vals[gen_best.0].1.clone(),
            ));
        }
        let now = best.as_ref().map(|b| b.1).expect("set above");
        match prev {
            Some(p) if p - now <= o.stall_tol * p.abs().max(1e-12) => stall += 1,
            _ => stall = 0,
        }
        ct.best.push(now);
        trace.objective.push(now);
        trace.iterations = gen + 1;

        // Recombination.
        let m_old = m.clone();
        for i in 0..n {
            m[i] = (0..mu).map(|r| w[r] * xs[scored[r].0][i]).sum();
        }
        let yw: Vec<f64> = (0..n).map(|i| (m[i] - m_old[i]) / sigma).collect();
        // C^{-1/2} yw = B D^{-1} B^T yw
        let bty: Vec<f64> = (0..n)
            .map(|j| (0..n).map(|i| b[i][j] * yw[i]).sum::<f64>() / d[j])
            .collect();
        let cinv_y: Vec<f64> = (0..n)
            .map(|i| (0..n).map(|j| b[i][j] * bty[j]).sum())
            .collect();
        let k_s = (cs * (2.0 - cs) * mu_eff).sqrt();
        for i in 0..n {
            ps[i] = (1.0 - cs) * ps[i] + k_s * cinv_y[i];
        }
        let ps_norm = ps.iter().map(|x| x * x).sum::<f64>().sqrt();
        let hs = ps_norm / (1.0 - (1.0 - cs).powi(2 * (gen as i32 + 1))).sqrt()
            < (1.4 + 2.0 / (nf + 1.0)) * chi_n;
        let hsf = if hs { 1.0 } else { 0.0 };
        let k_c = (cc * (2.0 - cc) * mu_eff).sqrt();
        for i in 0..n {
            pc[i] = (1.0 - cc) * pc[i] + hsf * k_c * yw[i];
        }
        let keep = 1.0 - c1 - cmu + (1.0 - hsf) * c1 * cc * (2.0 - cc);
        for i in 0..n {
            for j in 0..=i {
                let mut v = keep * c[i][j] + c1 * pc[i] * pc[j];
                for r in 0..mu {
                    let y = &ys[scored[r].0];
                    v += cmu * w[r] * y[i] * y[j];
                }
                c[i][j] = v;
                c[j][i] = v;
            }
        }
        let s_csa = sigma * ((cs / ds) * (ps_norm / chi_n - 1.0)).exp();
        ct.sigma_csa.push(s_csa);
        if o.monotone_sigma && s_csa > sigma {
            ct.sigma_capped += 1;
        } else {
            sigma = s_csa;
        }
        let (vals_c, vecs) = sym_eigen(&c);
        for j in 0..n {
            d[j] = vals_c[j].max(1e-20).sqrt();
        }
        b = vecs;
        if stall >= o.stall_generations {
            trace.converged = true;
            stop = format!(
                "stall limit: best objective moved by at most {:.0e} (relative) in {} generations",
                o.stall_tol, o.stall_generations
            );
            break;
        }
        if sigma < o.min_sigma {
            trace.converged = true;
            stop = format!("σ {sigma:.2e} under {:.0e}", o.min_sigma);
            break;
        }
    }
    let dmax = d.iter().cloned().fold(0.0, f64::max);
    let dmin = d.iter().cloned().fold(f64::INFINITY, f64::min);
    ct.condition = (dmax / dmin.max(1e-300)).powi(2);
    trace.stop_reason = stop;
    trace.eval_calls = evals;
    trace.wall_ms = sw.ms();
    let (x, fbest, extra) = match best {
        Some(b) => b,
        None => {
            let v = f(&[x0.to_vec()]);
            trace.eval_calls += 1;
            let (fv, e) = v.into_iter().next().expect("one point evaluated");
            (x0.to_vec(), fv, e)
        }
    };
    CmaResult {
        x,
        f: fbest,
        extra,
        trace,
        cma: ct,
        archive,
    }
}
