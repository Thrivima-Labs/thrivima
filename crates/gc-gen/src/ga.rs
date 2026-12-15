//! Genetic search over the parametric template.
//!
//! minimise  mass(x) + 2 M_full max(0, 1 - SF(x)/SF_target)   (+ 2 M_full
//!           when the load path is broken), x in the template's box.
//! Real-coded GA on genes normalised to [0, 1]: tournament selection
//! (size 3), blend crossover BLX-alpha (alpha = 0.3, probability 0.9),
//! Gaussian mutation (sigma 0.1, probability 1/n per gene), elitism (the
//! best 2 survive unchanged, so the best objective never gets worse), a
//! fixed-seed SplitMix64 generator, and a stall limit: stop when the best
//! has not improved for `stall` generations. Identical genes are evaluated
//! once (cache), and cache hits are not counted as solves.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::eval::Eval;
use crate::param::{connected, solve_binary, ParamEval, Raster, Template};
use crate::safety::layer_safety;
use crate::trace::{Control, Stopwatch, Trace};

/// SplitMix64: tiny, fast, and the same everywhere.
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed ^ 0x9E37_79B9_7F4A_7C15)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in [0, 1).
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }
    pub fn normal(&mut self) -> f64 {
        let u1 = self.unit().max(1e-300);
        let u2 = self.unit();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GaOptions {
    pub population: usize,
    pub max_generations: usize,
    pub stall: usize,
    pub elite: usize,
    pub seed: u64,
    pub target_sf: f64,
}

impl Default for GaOptions {
    fn default() -> Self {
        GaOptions {
            population: 14,
            max_generations: 25,
            stall: 5,
            elite: 2,
            seed: 1,
            target_sf: 2.0,
        }
    }
}

/// Evaluates parameter vectors on one problem, caching by exact bits.
pub struct Evaluator<'a> {
    pub raster: Raster<'a>,
    pub template: &'a Template,
    pub eval: &'a dyn Eval,
    pub target_sf: f64,
    pub full_mass_g: f64,
    cache: HashMap<Vec<u64>, ParamEval>,
    pub solves: usize,
    pub solver_iterations: usize,
}

impl<'a> Evaluator<'a> {
    pub fn new(
        problem: &'a crate::problem::Problem,
        template: &'a Template,
        eval: &'a dyn Eval,
        target_sf: f64,
    ) -> Self {
        let g = problem.bcs.grid;
        let full_mass_g =
            problem.n_design() as f64 * g.elem_volume() * problem.bcs.material.density_g_cm3
                / 1000.0;
        Evaluator {
            raster: Raster::new(problem),
            template,
            eval,
            target_sf,
            full_mass_g,
            cache: HashMap::new(),
            solves: 0,
            solver_iterations: 0,
        }
    }

    /// Evaluate normalised genes `u`.
    pub fn eval_u(&mut self, u: &[f64]) -> ParamEval {
        let key: Vec<u64> = u.iter().map(|v| v.to_bits()).collect();
        if let Some(r) = self.cache.get(&key) {
            return r.clone();
        }
        let x = self.template.decode(u);
        let r = self.eval_x(&x);
        self.cache.insert(key, r.clone());
        r
    }

    pub fn eval_x(&mut self, x: &[f64]) -> ParamEval {
        let p = self.raster.problem;
        let g = p.bcs.grid;
        let mut rho = self.raster.density(self.template, x);
        let (reach, loads_ok) = connected(p, &rho);
        for e in 0..rho.len() {
            if !reach[e] && !p.keep[e] {
                rho[e] = 0.0;
            }
        }
        let solid = rho.iter().filter(|v| **v > 0.5).count();
        let mass_g = solid as f64 * g.elem_volume() * p.bcs.material.density_g_cm3 / 1000.0;
        if !loads_ok {
            return ParamEval {
                mass_g,
                safety_factor: 0.0,
                compliance: f64::INFINITY,
                connected: false,
                objective: mass_g + 4.0 * self.full_mass_g,
            };
        }
        let f = solve_binary(p, self.eval, &rho);
        self.solves += 1;
        self.solver_iterations += f.iterations;
        let scale: Vec<f64> = rho
            .iter()
            .map(|v| if *v > 0.5 { 1.0 } else { 0.0 })
            .collect();
        let ones = vec![1.0; rho.len()];
        let s = layer_safety(&f, &p.bcs.material, [0.0, 0.0, 1.0], &scale, &ones, |e| {
            g.elem_centre(e)
        });
        let deficit = (1.0 - s.safety_factor / self.target_sf).max(0.0);
        ParamEval {
            mass_g,
            safety_factor: s.safety_factor,
            compliance: f.compliance,
            connected: true,
            objective: mass_g + 2.0 * self.full_mass_g * deficit,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Individual {
    pub genes: Vec<f64>,
    pub eval: ParamEval,
}

pub struct GaResult {
    /// Final population sorted best first (distinct genes).
    pub ranked: Vec<Individual>,
    pub trace: Trace,
    /// Best objective after each generation (monotone non-increasing).
    pub best_per_generation: Vec<f64>,
}

pub fn run(ev: &mut Evaluator, opt: &GaOptions, ctl: &Control) -> GaResult {
    let sw = Stopwatch::start();
    let n = ev.template.lo.len();
    let mut rng = Rng::new(opt.seed);
    let mut trace = Trace::new("ga", "best penalised mass, g");
    let solves0 = ev.solves;
    let iters0 = ev.solver_iterations;
    let mut pop: Vec<Vec<f64>> = Vec::with_capacity(opt.population);
    // One maximal individual guarantees a feasible start when one exists.
    pop.push(vec![1.0; n]);
    while pop.len() < opt.population {
        pop.push((0..n).map(|_| rng.unit()).collect());
    }
    let mut best_hist: Vec<f64> = Vec::new();
    let mut stall = 0;
    let mut stop = format!("max generations {}", opt.max_generations);
    let mut scored: Vec<Individual> = Vec::new();
    for gen in 0..opt.max_generations {
        if ctl.stop() {
            stop = "stopped (deadline or cancel)".into();
            break;
        }
        scored = pop
            .iter()
            .map(|u| Individual {
                genes: u.clone(),
                eval: ev.eval_u(u),
            })
            .collect();
        scored.sort_by(|a, b| a.eval.objective.total_cmp(&b.eval.objective));
        let best = scored[0].eval.objective;
        let improved = best_hist
            .last()
            .is_none_or(|prev| best < prev - 1e-9 * prev.abs());
        best_hist.push(best);
        trace.objective.push(best);
        trace.iterations = gen + 1;
        ctl.report("ga", (gen + 1) as f64 / opt.max_generations as f64);
        stall = if improved { 0 } else { stall + 1 };
        if stall >= opt.stall {
            trace.converged = true;
            stop = format!("stall limit: no improvement in {} generations", opt.stall);
            break;
        }
        // Next generation.
        let mut next: Vec<Vec<f64>> = scored
            .iter()
            .take(opt.elite)
            .map(|i| i.genes.clone())
            .collect();
        let tournament = |rng: &mut Rng| {
            let mut w = rng.below(scored.len());
            for _ in 1..3 {
                let c = rng.below(scored.len());
                if scored[c].eval.objective < scored[w].eval.objective {
                    w = c;
                }
            }
            w
        };
        while next.len() < opt.population {
            let a = tournament(&mut rng);
            let b = tournament(&mut rng);
            let (pa, pb) = (&scored[a].genes, &scored[b].genes);
            let mut child: Vec<f64> = if rng.unit() < 0.9 {
                (0..n)
                    .map(|i| {
                        let (lo, hi) = (pa[i].min(pb[i]), pa[i].max(pb[i]));
                        let d = hi - lo;
                        (lo - 0.3 * d + rng.unit() * (d + 0.6 * d)).clamp(0.0, 1.0)
                    })
                    .collect()
            } else {
                pa.clone()
            };
            for g in child.iter_mut() {
                if rng.unit() < 1.0 / n as f64 {
                    *g = (*g + 0.1 * rng.normal()).clamp(0.0, 1.0);
                }
            }
            next.push(child);
        }
        pop = next;
    }
    trace.stop_reason = stop;
    trace.eval_calls = ev.solves - solves0;
    trace.solver_iterations = ev.solver_iterations - iters0;
    trace.wall_ms = sw.ms();
    // Distinct individuals, best first.
    let mut ranked: Vec<Individual> = Vec::new();
    for i in scored {
        if !ranked.iter().any(|r| r.genes == i.genes) {
            ranked.push(i);
        }
    }
    GaResult {
        ranked,
        trace,
        best_per_generation: best_hist,
    }
}
