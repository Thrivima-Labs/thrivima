//! Multi-objective parametric inverse design (Pareto optimisation) over a
//! Component's own editable feature-tree variables and parameters.
//!
//! Unlike voxel topology optimisation ([`crate::study`]) or mesh-cage shape
//! deformation ([`crate::shape`]), every candidate here is a real vector of
//! parametric CAD variables / feature dimensions evaluated by rebuilding the
//! exact B-rep, running FEA + DFM + manufacturing cost estimation, and
//! returning an exact non-dominated Pareto frontier that applies straight back
//! to the user's editable feature tree (or a Design Table configuration).
//!
//! Algorithm (sample-efficient for expensive B-rep + FEA evaluations):
//! 1. Evaluate the baseline design (`x0`).
//! 2. Stratified Latin Hypercube Sampling (LHS) + min/max corner extremes to
//!    map the bounded design space evenly.
//! 3. Surrogate-assisted NSGA-II: fit cubic RBF surrogates with linear tail to
//!    each objective and constraint violation, generate a diverse pool via SBX
//!    crossover + polynomial mutation + local polish + exploration, run
//!    constrained non-dominated sorting + crowding distance on the surrogate
//!    predictions, and evaluate the winning batch on the real kernel.
//! 4. Extract the exact non-dominated Pareto frontier, Utopia knee point
//!    (`balanced`), extreme presets (`lightest`, `cheapest`, `stiffest`,
//!    `strongest`), 1D slider ordering (`slider_t` in `0..=1`), and parameter
//!    sensitivity analysis.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Whether a design variable varies continuously or in integer steps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum VarKind {
    #[default]
    Continuous,
    Integer,
}

/// One editable CAD variable or numeric feature parameter to optimise.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesignVar {
    /// Stable identifier (e.g. `"var:wall"`, `"docvar:thickness"`, `"param:f12.radius"`).
    pub id: String,
    /// Human-readable label shown in charts and tables (e.g. `"#wall"`, `"Fillet 1 · radius"`).
    pub label: String,
    /// Lower bound in the variable's physical unit.
    pub min: f64,
    /// Upper bound in the variable's physical unit.
    pub max: f64,
    /// Current value in the baseline model.
    pub baseline: f64,
    /// Optional engineering snap increment (e.g. `0.5` mm, `1.0` count).
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub kind: VarKind,
    /// Optional unit suffix (e.g. `"mm"`, `"deg"`).
    #[serde(default)]
    pub unit: Option<String>,
}

impl DesignVar {
    pub fn validate(&self) -> Result<(), String> {
        if !self.min.is_finite() || !self.max.is_finite() || !self.baseline.is_finite() {
            return Err(format!("variable `{}` has non-finite bounds", self.label));
        }
        if self.max <= self.min {
            return Err(format!(
                "variable `{}` must have max ({}) > min ({})",
                self.label, self.max, self.min
            ));
        }
        if let Some(s) = self.step {
            if !s.is_finite() || s <= 0.0 {
                return Err(format!(
                    "variable `{}` step must be positive, got {s}",
                    self.label
                ));
            }
        }
        Ok(())
    }

    /// Snap a raw value to the variable's bounds and engineering step.
    pub fn snap(&self, x: f64) -> f64 {
        let clamped = x.clamp(self.min, self.max);
        let v = match self.kind {
            VarKind::Integer => {
                let s = self.step.unwrap_or(1.0).max(1.0).round();
                let k = ((clamped - self.min) / s).round();
                (self.min + k * s).round()
            }
            VarKind::Continuous => {
                if let Some(s) = self.step.filter(|s| *s > 0.0) {
                    let k = ((clamped - self.min) / s).round();
                    let snapped = self.min + k * s;
                    // Avoid floating noise like 3.0000000000000004
                    let dec = (-s.log10().floor()).clamp(0.0, 4.0) as i32;
                    let scale = 10f64.powi(dec);
                    (snapped * scale).round() / scale
                } else {
                    // Clean engineering rounding: ~0.01 precision relative to span
                    let span = (self.max - self.min).abs().max(1e-6);
                    let mag = 10f64.powi((span.log10().floor() as i32) - 2);
                    let step = mag.max(1e-4);
                    let snapped = (clamped / step).round() * step;
                    (snapped * 10_000.0).round() / 10_000.0
                }
            }
        };
        v.clamp(self.min, self.max)
    }

    pub fn normalize(&self, x: f64) -> f64 {
        let span = (self.max - self.min).max(1e-12);
        ((x - self.min) / span).clamp(0.0, 1.0)
    }

    pub fn denormalize(&self, u: f64) -> f64 {
        self.snap(self.min + u.clamp(0.0, 1.0) * (self.max - self.min))
    }
}

/// Objectives the Pareto frontier trades off simultaneously.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Objective {
    /// Minimise part mass (g).
    Mass,
    /// Minimise estimated unit manufacturing cost (USD).
    Cost,
    /// Minimise peak FEA deflection (mm) — i.e., maximise stiffness.
    Deflection,
    /// Maximise FEA safety factor.
    SafetyFactor,
    /// Minimise DFM issues (errors weighted heavily, plus warnings).
    Dfm,
}

impl Objective {
    pub fn as_str(self) -> &'static str {
        match self {
            Objective::Mass => "mass",
            Objective::Cost => "cost",
            Objective::Deflection => "deflection",
            Objective::SafetyFactor => "safety_factor",
            Objective::Dfm => "dfm",
        }
    }

    /// True if smaller raw metric values are better.
    pub fn is_minimize(self) -> bool {
        !matches!(self, Objective::SafetyFactor)
    }

    /// Extract a minimisation scalar from `SampleMetrics` (smaller = better).
    pub fn min_value(self, m: &SampleMetrics) -> f64 {
        match self {
            Objective::Mass => m.mass_g,
            Objective::Cost => m.unit_cost_usd,
            Objective::Deflection => m.max_deflection_mm.unwrap_or(1e6),
            // Minimising negative safety factor == maximising safety factor.
            Objective::SafetyFactor => -m.safety_factor.unwrap_or(0.0),
            Objective::Dfm => (m.dfm_errors as f64) * 10.0 + (m.dfm_warnings as f64),
        }
    }
}

/// Hard engineering constraints a feasible candidate must satisfy.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Constraints {
    #[serde(default)]
    pub min_safety_factor: Option<f64>,
    #[serde(default)]
    pub max_deflection_mm: Option<f64>,
    #[serde(default)]
    pub max_mass_g: Option<f64>,
    #[serde(default)]
    pub max_cost_usd: Option<f64>,
    #[serde(default)]
    pub require_dfm_clean: bool,
}

impl Constraints {
    /// Compute normalized violation (`0.0` iff strictly feasible) and human-readable reasons.
    pub fn evaluate(&self, m: &SampleMetrics) -> (bool, f64, Vec<String>) {
        if !m.rebuild_ok {
            let reason = m
                .error
                .clone()
                .unwrap_or_else(|| "B-rep rebuild failed".into());
            return (false, 100.0, vec![reason]);
        }
        let mut viol = 0.0;
        let mut reasons = Vec::new();
        if let Some(min_sf) = self.min_safety_factor.filter(|v| *v > 0.0) {
            match m.safety_factor {
                Some(sf) if sf.is_finite() => {
                    if sf < min_sf {
                        viol += (min_sf - sf) / min_sf;
                        reasons.push(format!("safety factor {sf:.2} < {min_sf:.2}"));
                    }
                }
                _ => {
                    viol += 5.0;
                    reasons.push("FEA did not solve".into());
                }
            }
        }
        if let Some(max_d) = self.max_deflection_mm.filter(|v| *v > 0.0) {
            match m.max_deflection_mm {
                Some(d) if d.is_finite() => {
                    if d > max_d {
                        viol += (d - max_d) / max_d;
                        reasons.push(format!("deflection {d:.3} mm > {max_d:.3} mm"));
                    }
                }
                _ => {
                    viol += 5.0;
                    reasons.push("deflection unavailable (FEA did not solve)".into());
                }
            }
        }
        if let Some(max_m) = self.max_mass_g.filter(|v| *v > 0.0) {
            if m.mass_g > max_m {
                viol += (m.mass_g - max_m) / max_m;
                reasons.push(format!("mass {:.1} g > {:.1} g", m.mass_g, max_m));
            }
        }
        if let Some(max_c) = self.max_cost_usd.filter(|v| *v > 0.0) {
            if m.unit_cost_usd > max_c {
                viol += (m.unit_cost_usd - max_c) / max_c;
                reasons.push(format!("cost ${:.2} > ${:.2}", m.unit_cost_usd, max_c));
            }
        }
        if self.require_dfm_clean && m.dfm_errors > 0 {
            viol += m.dfm_errors as f64;
            reasons.push(format!(
                "{} DFM error{}",
                m.dfm_errors,
                if m.dfm_errors == 1 { "" } else { "s" }
            ));
        }
        (reasons.is_empty(), viol, reasons)
    }
}

/// Cost breakdown per unit (USD).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CostSplit {
    pub material: f64,
    pub machine: f64,
    pub setup: f64,
    pub programming: f64,
}

/// Engineering measurements returned for one candidate parameter vector.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SampleMetrics {
    pub rebuild_ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    pub mass_g: f64,
    pub volume_mm3: f64,
    pub area_mm2: f64,
    pub unit_cost_usd: f64,
    #[serde(default)]
    pub cost_split: CostSplit,
    #[serde(default)]
    pub setups: usize,
    #[serde(default)]
    pub safety_factor: Option<f64>,
    #[serde(default)]
    pub max_von_mises_mpa: Option<f64>,
    #[serde(default)]
    pub max_deflection_mm: Option<f64>,
    #[serde(default)]
    pub dfm_errors: usize,
    #[serde(default)]
    pub dfm_warnings: usize,
    #[serde(default)]
    pub dfm_issues: Vec<String>,
    #[serde(default)]
    pub eval_ms: u64,
}

/// One evaluated parametric design point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvaluatedPoint {
    pub index: usize,
    pub id: String,
    pub values: Vec<f64>,
    pub metrics: SampleMetrics,
    pub feasible: bool,
    pub violation: f64,
    pub violation_reasons: Vec<String>,
    pub pareto: bool,
    pub pareto_rank: usize,
    pub crowding: f64,
    /// Continuous position `0.0..=1.0` along the ordered Pareto frontier (for the UI trade-off slider).
    pub slider_t: Option<f64>,
    /// Semantic badges (`"baseline"`, `"lightest"`, `"cheapest"`, `"stiffest"`, `"strongest"`, `"balanced"`, `"dfm_clean"`).
    pub badges: Vec<String>,
    /// How the optimiser proposed this point (`"baseline"`, `"lhs"`, `"corner"`, `"surrogate_nsga2"`, `"local_polish"`).
    pub origin: String,
}

/// How strongly one design variable drives each engineering metric.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensitivityRow {
    pub var_id: String,
    pub label: String,
    /// Pearson correlation with mass (`-1..=1`).
    pub mass_corr: f64,
    /// Pearson correlation with unit cost (`-1..=1`).
    pub cost_corr: f64,
    /// Pearson correlation with peak deflection (`-1..=1`), if FEA ran.
    pub deflection_corr: Option<f64>,
    /// Pearson correlation with safety factor (`-1..=1`), if FEA ran.
    pub safety_factor_corr: Option<f64>,
    /// Normalized overall importance across active objectives (`0..=1`).
    pub importance: f64,
    /// Plain-English summary of the variable's dominant effect.
    pub summary: String,
}

/// Search options for the surrogate-assisted multi-objective optimiser.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParametricOptions {
    /// Total evaluations including baseline (clamped to `4..=200`, default `32`).
    pub max_evals: usize,
    /// Fraction of budget spent on initial LHS + corner space-filling exploration.
    pub lhs_fraction: f64,
    /// Number of real kernel evaluations selected per surrogate-NSGA-II round.
    pub batch_size: usize,
    /// Deterministic PRNG seed.
    pub seed: u64,
    /// Virtual surrogate pool evaluated per generation.
    pub surrogate_pool: usize,
}

impl Default for ParametricOptions {
    fn default() -> Self {
        Self {
            max_evals: 32,
            lhs_fraction: 0.42,
            batch_size: 4,
            seed: 42,
            surrogate_pool: 400,
        }
    }
}

/// Live progress event emitted after each candidate evaluation.
#[derive(Debug, Clone)]
pub struct Progress {
    pub phase: String,
    pub evals_used: usize,
    pub planned_evals: usize,
    pub feasible_count: usize,
    pub pareto_count: usize,
}

/// Complete outcome of a parametric inverse optimisation run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParetoOutcome {
    pub baseline: EvaluatedPoint,
    pub all: Vec<EvaluatedPoint>,
    /// IDs of Pareto-optimal candidates ordered cleanly along `slider_t = 0..=1`.
    pub pareto_ids: Vec<String>,
    pub feasible_count: usize,
    pub rebuild_failed_count: usize,
    pub has_strict_feasible: bool,
    /// Quick-pick presets (`"lightest"`, `"balanced"`, `"cheapest"`, `"stiffest"`, `"strongest"` -> candidate id).
    pub presets: BTreeMap<String, String>,
    pub sensitivity: Vec<SensitivityRow>,
    pub evals_used: usize,
    pub cancelled: bool,
}

// ---------------------------------------------------------------- deterministic PRNG

#[derive(Clone)]
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9e37_79b9_7f4a_7c15))
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn f64(&mut self) -> f64 {
        // 53 bits of uniform mantissa in [0, 1)
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn usize(&mut self, n: usize) -> usize {
        if n <= 1 {
            0
        } else {
            (self.next_u64() as usize) % n
        }
    }

    fn shuffle<T>(&mut self, slice: &mut [T]) {
        for i in (1..slice.len()).rev() {
            let j = self.usize(i + 1);
            slice.swap(i, j);
        }
    }

    /// Standard normal draw (Box-Muller).
    fn normal(&mut self) -> f64 {
        let u1 = self.f64().max(1e-12);
        let u2 = self.f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

// ---------------------------------------------------------------- cubic RBF surrogate

/// Cubic Radial Basis Function surrogate with linear polynomial tail:
/// `f(u) = sum_j w_j * ||u - u_j||^3 + c_0 + c^T u` on `[0, 1]^d`.
#[derive(Debug, Clone)]
pub struct RbfSurrogate {
    centers: Vec<Vec<f64>>,
    weights: Vec<f64>,
    poly: Vec<f64>,
    dim: usize,
    fallback_mean: f64,
    fallback_y: Vec<f64>,
    use_rbf: bool,
}

impl RbfSurrogate {
    /// Fit a cubic RBF surrogate to normalized points `centers` in `[0, 1]^d` and targets `y`.
    pub fn fit(centers: &[Vec<f64>], y: &[f64]) -> Self {
        let n = centers.len().min(y.len());
        let dim = centers.first().map(|c| c.len()).unwrap_or(0);
        let fallback_mean = if n == 0 {
            0.0
        } else {
            y[..n].iter().sum::<f64>() / n as f64
        };
        if n < dim + 2 || dim == 0 {
            return Self {
                centers: centers[..n].to_vec(),
                weights: Vec::new(),
                poly: Vec::new(),
                dim,
                fallback_mean,
                fallback_y: y[..n].to_vec(),
                use_rbf: false,
            };
        }
        // Standardize y for numerical conditioning.
        let y_mean = fallback_mean;
        let y_std = (y[..n].iter().map(|v| (v - y_mean).powi(2)).sum::<f64>() / n as f64).sqrt();
        if !y_std.is_finite() || y_std < 1e-12 {
            return Self {
                centers: centers[..n].to_vec(),
                weights: vec![0.0; n],
                poly: {
                    let mut p = vec![0.0; dim + 1];
                    p[0] = y_mean;
                    p
                },
                dim,
                fallback_mean,
                fallback_y: y[..n].to_vec(),
                use_rbf: true,
            };
        }

        let m = n + dim + 1;
        let mut a = vec![vec![0.0; m]; m];
        let mut b = vec![0.0; m];
        let ridge = 1e-5;
        for i in 0..n {
            b[i] = (y[i] - y_mean) / y_std;
            a[i][i] = ridge;
            for j in (i + 1)..n {
                let r = dist(&centers[i], &centers[j]);
                let phi = r * r * r;
                a[i][j] = phi;
                a[j][i] = phi;
            }
            // Linear polynomial tail: [1, u_0, ..., u_{d-1}]
            a[i][n] = 1.0;
            a[n][i] = 1.0;
            for k in 0..dim {
                a[i][n + 1 + k] = centers[i][k];
                a[n + 1 + k][i] = centers[i][k];
            }
        }
        // Tiny regularisation on bottom-right block prevents singularity when
        // all samples lie on a lower-dimensional affine subspace.
        for k in n..m {
            a[k][k] = 1e-8;
        }

        match solve_linear(&mut a, &mut b) {
            Some(sol) => {
                let weights: Vec<f64> = sol[..n].iter().map(|w| w * y_std).collect();
                let mut poly: Vec<f64> = sol[n..m].iter().map(|c| c * y_std).collect();
                poly[0] += y_mean;
                Self {
                    centers: centers[..n].to_vec(),
                    weights,
                    poly,
                    dim,
                    fallback_mean,
                    fallback_y: y[..n].to_vec(),
                    use_rbf: true,
                }
            }
            None => Self {
                centers: centers[..n].to_vec(),
                weights: Vec::new(),
                poly: Vec::new(),
                dim,
                fallback_mean,
                fallback_y: y[..n].to_vec(),
                use_rbf: false,
            },
        }
    }

    pub fn predict(&self, u: &[f64]) -> f64 {
        if self.centers.is_empty() {
            return self.fallback_mean;
        }
        if !self.use_rbf {
            // Smooth inverse-distance weighting fallback for tiny sample counts.
            let mut num = 0.0;
            let mut den = 0.0;
            for (c, &yv) in self.centers.iter().zip(&self.fallback_y) {
                let d2 = dist_sq(u, c);
                if d2 < 1e-12 {
                    return yv;
                }
                let w = 1.0 / (d2 + 1e-4);
                num += w * yv;
                den += w;
            }
            return if den > 0.0 {
                num / den
            } else {
                self.fallback_mean
            };
        }
        let mut val = self.poly[0];
        for k in 0..self.dim {
            val += self.poly[k + 1] * u[k];
        }
        for (c, &w) in self.centers.iter().zip(&self.weights) {
            let r = dist(u, c);
            val += w * r * r * r;
        }
        if val.is_finite() {
            val
        } else {
            self.fallback_mean
        }
    }
}

fn dist_sq(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum()
}

fn dist(a: &[f64], b: &[f64]) -> f64 {
    dist_sq(a, b).sqrt()
}

fn solve_linear(a: &mut [Vec<f64>], b: &mut [f64]) -> Option<Vec<f64>> {
    let n = b.len();
    for col in 0..n {
        let mut pivot = col;
        let mut max_abs = a[col][col].abs();
        for row in (col + 1)..n {
            let v = a[row][col].abs();
            if v > max_abs {
                max_abs = v;
                pivot = row;
            }
        }
        if max_abs < 1e-13 || !max_abs.is_finite() {
            return None;
        }
        if pivot != col {
            a.swap(col, pivot);
            b.swap(col, pivot);
        }
        let diag = a[col][col];
        for row in (col + 1)..n {
            let factor = a[row][col] / diag;
            if factor.abs() < 1e-15 {
                continue;
            }
            a[row][col] = 0.0;
            for k in (col + 1)..n {
                a[row][k] -= factor * a[col][k];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[i][j] * x[j];
        }
        let v = sum / a[i][i];
        if !v.is_finite() {
            return None;
        }
        x[i] = v;
    }
    Some(x)
}

// ---------------------------------------------------------------- LHS & NSGA-II

/// Stratified Latin Hypercube samples in `[0, 1]^dim`.
fn latin_hypercube(n: usize, dim: usize, rng: &mut Rng) -> Vec<Vec<f64>> {
    if n == 0 || dim == 0 {
        return Vec::new();
    }
    let mut pts = vec![vec![0.0; dim]; n];
    for d in 0..dim {
        let mut strata: Vec<usize> = (0..n).collect();
        rng.shuffle(&mut strata);
        for i in 0..n {
            let u = (strata[i] as f64 + rng.f64()) / n as f64;
            pts[i][d] = u.clamp(0.0, 1.0);
        }
    }
    pts
}

/// Constrained Pareto dominance: `a` dominates `b` when:
/// - `a` is feasible and `b` is infeasible, OR
/// - both infeasible and `a.viol < b.viol`, OR
/// - both feasible and `a.obj[k] <= b.obj[k]` for all `k`, strictly `<` for at least one.
fn dominates(
    a_feas: bool,
    a_viol: f64,
    a_obj: &[f64],
    b_feas: bool,
    b_viol: f64,
    b_obj: &[f64],
) -> bool {
    match (a_feas, b_feas) {
        (true, false) => true,
        (false, true) => false,
        (false, false) => a_viol + 1e-12 < b_viol,
        (true, true) => {
            let mut better = false;
            for (x, y) in a_obj.iter().zip(b_obj) {
                if *x > *y + 1e-12 {
                    return false;
                }
                if *x + 1e-12 < *y {
                    better = true;
                }
            }
            better
        }
    }
}

/// Fast non-dominated sorting (NSGA-II) returning `(rank, crowding_distance)` per item.
fn non_dominated_sort(feas: &[bool], viol: &[f64], objs: &[Vec<f64>]) -> (Vec<usize>, Vec<f64>) {
    let n = feas.len();
    if n == 0 {
        return (Vec::new(), Vec::new());
    }
    let mut dom_count = vec![0usize; n];
    let mut dom_set: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut fronts: Vec<Vec<usize>> = Vec::new();
    let mut first = Vec::new();

    for i in 0..n {
        for j in (i + 1)..n {
            if dominates(feas[i], viol[i], &objs[i], feas[j], viol[j], &objs[j]) {
                dom_set[i].push(j);
                dom_count[j] += 1;
            } else if dominates(feas[j], viol[j], &objs[j], feas[i], viol[i], &objs[i]) {
                dom_set[j].push(i);
                dom_count[i] += 1;
            }
        }
        if dom_count[i] == 0 {
            first.push(i);
        }
    }
    if !first.is_empty() {
        fronts.push(first);
    }

    let mut ranks = vec![usize::MAX; n];
    let mut r = 0;
    while r < fronts.len() {
        let mut next = Vec::new();
        for &p in &fronts[r] {
            ranks[p] = r;
            for &q in &dom_set[p] {
                dom_count[q] = dom_count[q].saturating_sub(1);
                if dom_count[q] == 0 {
                    next.push(q);
                }
            }
        }
        if !next.is_empty() {
            fronts.push(next);
        }
        r += 1;
    }

    let mut crowd = vec![0.0; n];
    let m = objs.first().map(|v| v.len()).unwrap_or(0);
    for front in &fronts {
        let k = front.len();
        if k <= 2 {
            for &idx in front {
                crowd[idx] = f64::INFINITY;
            }
            continue;
        }
        for obj_idx in 0..m {
            let mut order = front.clone();
            order.sort_by(|&a, &b| {
                objs[a][obj_idx]
                    .partial_cmp(&objs[b][obj_idx])
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            crowd[order[0]] = f64::INFINITY;
            crowd[order[k - 1]] = f64::INFINITY;
            let lo = objs[order[0]][obj_idx];
            let hi = objs[order[k - 1]][obj_idx];
            let span = hi - lo;
            if span > 1e-12 && span.is_finite() {
                for pos in 1..(k - 1) {
                    if crowd[order[pos]].is_finite() {
                        crowd[order[pos]] +=
                            (objs[order[pos + 1]][obj_idx] - objs[order[pos - 1]][obj_idx]) / span;
                    }
                }
            }
        }
    }
    (ranks, crowd)
}

/// Simulated Binary Crossover (SBX) + Polynomial Mutation in `[0, 1]^d`.
fn sbx_mutate(p1: &[f64], p2: &[f64], rng: &mut Rng) -> Vec<f64> {
    let dim = p1.len();
    let eta_c = 15.0;
    let eta_m = 20.0;
    let mut child = vec![0.0; dim];
    for i in 0..dim {
        let mut x = if rng.f64() < 0.9 && (p1[i] - p2[i]).abs() > 1e-12 {
            let u = rng.f64();
            let beta = if u <= 0.5 {
                (2.0 * u).powf(1.0 / (eta_c + 1.0))
            } else {
                (1.0 / (2.0 * (1.0 - u))).powf(1.0 / (eta_c + 1.0))
            };
            if rng.f64() < 0.5 {
                0.5 * ((1.0 + beta) * p1[i] + (1.0 - beta) * p2[i])
            } else {
                0.5 * ((1.0 - beta) * p1[i] + (1.0 + beta) * p2[i])
            }
        } else if rng.f64() < 0.5 {
            p1[i]
        } else {
            p2[i]
        };
        // Polynomial mutation with probability 1/dim (at least 0.25)
        let pm = (1.0 / dim.max(1) as f64).max(0.25);
        if rng.f64() < pm {
            let r = rng.f64();
            let delta = if r < 0.5 {
                (2.0 * r).powf(1.0 / (eta_m + 1.0)) - 1.0
            } else {
                1.0 - (2.0 * (1.0 - r)).powf(1.0 / (eta_m + 1.0))
            };
            x += delta * 0.35;
        }
        child[i] = x.clamp(0.0, 1.0);
    }
    child
}

fn is_duplicate(existing: &[Vec<f64>], cand: &[f64]) -> bool {
    existing
        .iter()
        .any(|e| e.len() == cand.len() && e.iter().zip(cand).all(|(a, b)| (a - b).abs() <= 1e-7))
}

fn min_dist_norm(existing_u: &[Vec<f64>], u: &[f64]) -> f64 {
    existing_u
        .iter()
        .map(|e| dist(e, u))
        .fold(f64::INFINITY, f64::min)
}

// ---------------------------------------------------------------- sensitivity

fn pearson(xs: &[f64], ys: &[f64]) -> f64 {
    let n = xs.len().min(ys.len());
    if n < 3 {
        return 0.0;
    }
    let mx = xs[..n].iter().sum::<f64>() / n as f64;
    let my = ys[..n].iter().sum::<f64>() / n as f64;
    let mut num = 0.0;
    let mut dx2 = 0.0;
    let mut dy2 = 0.0;
    for i in 0..n {
        let dx = xs[i] - mx;
        let dy = ys[i] - my;
        num += dx * dy;
        dx2 += dx * dx;
        dy2 += dy * dy;
    }
    let den = (dx2 * dy2).sqrt();
    if den < 1e-12 || !den.is_finite() {
        0.0
    } else {
        (num / den).clamp(-1.0, 1.0)
    }
}

fn compute_sensitivity(
    vars: &[DesignVar],
    all: &[EvaluatedPoint],
    objectives: &[Objective],
) -> Vec<SensitivityRow> {
    let valid: Vec<&EvaluatedPoint> = all.iter().filter(|p| p.metrics.rebuild_ok).collect();
    if valid.len() < 3 {
        return vars
            .iter()
            .map(|v| SensitivityRow {
                var_id: v.id.clone(),
                label: v.label.clone(),
                mass_corr: 0.0,
                cost_corr: 0.0,
                deflection_corr: None,
                safety_factor_corr: None,
                importance: 0.0,
                summary: "Need at least 3 valid rebuilds for sensitivity".into(),
            })
            .collect();
    }
    let masses: Vec<f64> = valid.iter().map(|p| p.metrics.mass_g).collect();
    let costs: Vec<f64> = valid.iter().map(|p| p.metrics.unit_cost_usd).collect();
    let fea_pts: Vec<&EvaluatedPoint> = valid
        .iter()
        .copied()
        .filter(|p| p.metrics.safety_factor.is_some() && p.metrics.max_deflection_mm.is_some())
        .collect();
    let has_fea = fea_pts.len() >= 3;
    let defls: Vec<f64> = fea_pts
        .iter()
        .filter_map(|p| p.metrics.max_deflection_mm)
        .collect();
    let sfs: Vec<f64> = fea_pts
        .iter()
        .filter_map(|p| p.metrics.safety_factor)
        .collect();

    let mut raw_scores = Vec::with_capacity(vars.len());
    let mut rows = Vec::with_capacity(vars.len());
    for (vi, v) in vars.iter().enumerate() {
        let xs: Vec<f64> = valid.iter().map(|p| p.values[vi]).collect();
        let mc = pearson(&xs, &masses);
        let cc = pearson(&xs, &costs);
        let (dc, sfc) = if has_fea {
            let fxs: Vec<f64> = fea_pts.iter().map(|p| p.values[vi]).collect();
            (Some(pearson(&fxs, &defls)), Some(pearson(&fxs, &sfs)))
        } else {
            (None, None)
        };
        let mut imp = 0.0;
        let mut count = 0.0;
        for &obj in objectives {
            let c = match obj {
                Objective::Mass => mc.abs(),
                Objective::Cost => cc.abs(),
                Objective::Deflection => dc.map(f64::abs).unwrap_or(0.0),
                Objective::SafetyFactor => sfc.map(f64::abs).unwrap_or(0.0),
                Objective::Dfm => 0.0,
            };
            imp += c;
            count += 1.0;
        }
        let score = if count > 0.0 {
            imp / count
        } else {
            mc.abs().max(cc.abs())
        };
        raw_scores.push(score);

        // Build plain-English summary of dominant effects.
        let mut effects: Vec<(&str, f64)> = vec![("mass", mc), ("cost", cc)];
        if let Some(s) = sfc {
            effects.push(("safety factor", s));
        }
        if let Some(d) = dc {
            effects.push(("stiffness", -d));
        }
        effects.sort_by(|a, b| {
            b.1.abs()
                .partial_cmp(&a.1.abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let summary = match effects.first() {
            Some(&(name, r)) if r.abs() >= 0.25 => {
                let verb = if r > 0.0 { "increases" } else { "reduces" };
                let strength = if r.abs() >= 0.65 {
                    "Strongly"
                } else {
                    "Moderately"
                };
                if let Some(&(n2, r2)) = effects.get(1).filter(|x| x.1.abs() >= 0.35) {
                    let v2 = if r2 > 0.0 { "increases" } else { "reduces" };
                    format!("{strength} {verb} {name} ({r:+.2}) and {v2} {n2} ({r2:+.2})")
                } else {
                    format!("{strength} {verb} {name} ({r:+.2})")
                }
            }
            _ => "Weak sensitivity across tested bounds".into(),
        };

        rows.push(SensitivityRow {
            var_id: v.id.clone(),
            label: v.label.clone(),
            mass_corr: (mc * 100.0).round() / 100.0,
            cost_corr: (cc * 100.0).round() / 100.0,
            deflection_corr: dc.map(|x| (x * 100.0).round() / 100.0),
            safety_factor_corr: sfc.map(|x| (x * 100.0).round() / 100.0),
            importance: score,
            summary,
        });
    }
    let total: f64 = raw_scores.iter().sum();
    if total > 1e-9 {
        for r in &mut rows {
            r.importance = ((r.importance / total) * 1000.0).round() / 1000.0;
        }
    }
    rows.sort_by(|a, b| {
        b.importance
            .partial_cmp(&a.importance)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    rows
}

// ---------------------------------------------------------------- main optimiser

/// Run surrogate-assisted multi-objective parametric inverse optimisation.
///
/// - `vars`: editable CAD variables / parameters with bounds.
/// - `objectives`: 1 or more objectives (typically 2–4: e.g. Mass, Cost, Deflection/SF).
/// - `constraints`: hard feasibility constraints.
/// - `opts`: evaluation budget, batch size, seed.
/// - `eval_fn`: callback evaluating a physical snapped parameter vector on the real CAD kernel.
/// - `is_cancelled`: returns `true` to stop cleanly and return the best Pareto front so far.
/// - `on_progress`: called after each evaluation with live progress metrics.
pub fn optimize<F, C, P>(
    vars: &[DesignVar],
    objectives: &[Objective],
    constraints: &Constraints,
    opts: &ParametricOptions,
    mut eval_fn: F,
    mut is_cancelled: C,
    mut on_progress: P,
) -> Result<ParetoOutcome, String>
where
    F: FnMut(usize, &[f64]) -> SampleMetrics,
    C: FnMut() -> bool,
    P: FnMut(Progress),
{
    if vars.is_empty() {
        return Err("select at least one design variable to optimise".into());
    }
    for v in vars {
        v.validate()?;
    }
    let objectives: Vec<Objective> = if objectives.is_empty() {
        vec![Objective::Mass, Objective::Cost]
    } else {
        objectives.to_vec()
    };
    let max_evals = opts.max_evals.clamp(4, 200);
    let batch_size = opts.batch_size.clamp(1, 8);
    let dim = vars.len();
    let mut rng = Rng::new(opts.seed);

    let mut all: Vec<EvaluatedPoint> = Vec::with_capacity(max_evals);
    let mut seen_phys: Vec<Vec<f64>> = Vec::with_capacity(max_evals);
    let mut cancelled = false;

    let mut evaluate_one = |phys: Vec<f64>,
                            origin: &str,
                            phase: &str,
                            all: &mut Vec<EvaluatedPoint>,
                            seen_phys: &mut Vec<Vec<f64>>| {
        let idx = all.len();
        let id = if idx == 0 {
            "base".to_string()
        } else {
            format!("p{idx}")
        };
        let metrics = eval_fn(idx, &phys);
        let (feasible, violation, violation_reasons) = constraints.evaluate(&metrics);
        seen_phys.push(phys.clone());
        all.push(EvaluatedPoint {
            index: idx,
            id,
            values: phys,
            metrics,
            feasible,
            violation,
            violation_reasons,
            pareto: false,
            pareto_rank: usize::MAX,
            crowding: 0.0,
            slider_t: None,
            badges: if idx == 0 {
                vec!["baseline".into()]
            } else {
                Vec::new()
            },
            origin: origin.to_string(),
        });

        let feasible_count = all.iter().filter(|p| p.feasible).count();
        let pareto_count = count_pareto_now(all, &objectives);
        on_progress(Progress {
            phase: phase.to_string(),
            evals_used: all.len(),
            planned_evals: max_evals,
            feasible_count,
            pareto_count,
        });
    };

    // 1. Always evaluate baseline first (index 0).
    let base_vals: Vec<f64> = vars
        .iter()
        .map(|v| v.baseline.clamp(v.min, v.max))
        .collect();
    evaluate_one(
        base_vals,
        "baseline",
        "Evaluating baseline design",
        &mut all,
        &mut seen_phys,
    );

    // 2. Initial space-filling plan: corner extremes + stratified Latin Hypercube.
    let mut initial_plan: Vec<(Vec<f64>, &'static str)> = Vec::new();
    let min_corner: Vec<f64> = vars.iter().map(|v| v.snap(v.min)).collect();
    let max_corner: Vec<f64> = vars.iter().map(|v| v.snap(v.max)).collect();
    if max_evals >= 6 {
        initial_plan.push((min_corner, "corner"));
        initial_plan.push((max_corner, "corner"));
    }
    let remaining_after_base = max_evals.saturating_sub(1);
    let lhs_target = ((remaining_after_base as f64) * opts.lhs_fraction.clamp(0.25, 0.75))
        .round()
        .max((dim + 2) as f64) as usize;
    let lhs_n = lhs_target
        .saturating_sub(initial_plan.len())
        .min(remaining_after_base.saturating_sub(initial_plan.len()));
    for u in latin_hypercube(lhs_n, dim, &mut rng) {
        let phys: Vec<f64> = vars
            .iter()
            .enumerate()
            .map(|(i, v)| v.denormalize(u[i]))
            .collect();
        initial_plan.push((phys, "lhs"));
    }

    for (phys, origin) in initial_plan {
        if all.len() >= max_evals {
            break;
        }
        if is_cancelled() {
            cancelled = true;
            break;
        }
        if is_duplicate(&seen_phys, &phys) {
            continue;
        }
        evaluate_one(
            phys,
            origin,
            "Exploring parametric design space (LHS)",
            &mut all,
            &mut seen_phys,
        );
    }

    // 3. Surrogate-assisted NSGA-II rounds.
    let mut round = 0usize;
    while all.len() < max_evals && !cancelled {
        if is_cancelled() {
            cancelled = true;
            break;
        }
        round += 1;
        let next_batch = propose_batch(
            vars,
            &objectives,
            &all,
            &seen_phys,
            batch_size.min(max_evals - all.len()),
            opts.surrogate_pool.max(120),
            &mut rng,
        );
        if next_batch.is_empty() {
            break;
        }
        let phase = format!("Pareto surrogate optimisation (round {round})");
        for (phys, origin) in next_batch {
            if all.len() >= max_evals {
                break;
            }
            if is_cancelled() {
                cancelled = true;
                break;
            }
            if is_duplicate(&seen_phys, &phys) {
                continue;
            }
            evaluate_one(phys, origin, &phase, &mut all, &mut seen_phys);
        }
    }

    Ok(finalize_outcome(vars, &objectives, all, cancelled))
}

fn count_pareto_now(all: &[EvaluatedPoint], objectives: &[Objective]) -> usize {
    let feas: Vec<bool> = all.iter().map(|p| p.feasible).collect();
    let viol: Vec<f64> = all.iter().map(|p| p.violation).collect();
    let objs: Vec<Vec<f64>> = all
        .iter()
        .map(|p| objectives.iter().map(|o| o.min_value(&p.metrics)).collect())
        .collect();
    let (ranks, _) = non_dominated_sort(&feas, &viol, &objs);
    let any_feas = feas.iter().any(|&f| f);
    ranks
        .iter()
        .enumerate()
        .filter(|&(i, &r)| r == 0 && (!any_feas || feas[i]))
        .count()
}

fn propose_batch(
    vars: &[DesignVar],
    objectives: &[Objective],
    all: &[EvaluatedPoint],
    seen_phys: &[Vec<f64>],
    k: usize,
    pool_size: usize,
    rng: &mut Rng,
) -> Vec<(Vec<f64>, &'static str)> {
    let dim = vars.len();
    let all_u: Vec<Vec<f64>> = all
        .iter()
        .map(|p| {
            vars.iter()
                .enumerate()
                .map(|(i, v)| v.normalize(p.values[i]))
                .collect()
        })
        .collect();

    // Fit surrogates on rebuilt samples for each objective & constraint violation.
    let valid_idx: Vec<usize> = all
        .iter()
        .enumerate()
        .filter(|(_, p)| p.metrics.rebuild_ok)
        .map(|(i, _)| i)
        .collect();
    let valid_u: Vec<Vec<f64>> = valid_idx.iter().map(|&i| all_u[i].clone()).collect();

    let obj_surrogates: Vec<RbfSurrogate> = objectives
        .iter()
        .map(|&obj| {
            let ys: Vec<f64> = valid_idx
                .iter()
                .map(|&i| obj.min_value(&all[i].metrics))
                .collect();
            RbfSurrogate::fit(&valid_u, &ys)
        })
        .collect();

    let viol_y: Vec<f64> = all.iter().map(|p| p.violation).collect();
    let viol_surr = RbfSurrogate::fit(&all_u, &viol_y);

    // Identify good parents via current non-dominated sort.
    let cur_feas: Vec<bool> = all.iter().map(|p| p.feasible).collect();
    let cur_viol: Vec<f64> = all.iter().map(|p| p.violation).collect();
    let cur_objs: Vec<Vec<f64>> = all
        .iter()
        .map(|p| objectives.iter().map(|o| o.min_value(&p.metrics)).collect())
        .collect();
    let (cur_ranks, cur_crowd) = non_dominated_sort(&cur_feas, &cur_viol, &cur_objs);
    let mut parent_order: Vec<usize> = (0..all.len()).collect();
    parent_order.sort_by(|&a, &b| {
        cur_ranks[a]
            .cmp(&cur_ranks[b])
            .then_with(|| {
                cur_crowd[b]
                    .partial_cmp(&cur_crowd[a])
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| {
                cur_viol[a]
                    .partial_cmp(&cur_viol[b])
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });
    let top_parents = parent_order.len().clamp(1, 10);

    // Generate candidate pool: 50% SBX+mutation, 25% local polish around Pareto front, 25% random exploration.
    let mut pool_u: Vec<Vec<f64>> = Vec::with_capacity(pool_size);
    let mut pool_phys: Vec<Vec<f64>> = Vec::with_capacity(pool_size);
    let mut pool_origin: Vec<&'static str> = Vec::with_capacity(pool_size);

    for slot in 0..pool_size {
        let (raw_u, origin) = if slot < pool_size / 2 && top_parents >= 2 {
            // Tournament selection among top parents
            let a = parent_order[rng.usize(top_parents)];
            let b = parent_order[rng.usize(top_parents)];
            (sbx_mutate(&all_u[a], &all_u[b], rng), "surrogate_nsga2")
        } else if slot < (pool_size * 3) / 4 {
            let p = parent_order[rng.usize(top_parents.min(5))];
            let sigma = if slot % 2 == 0 { 0.08 } else { 0.18 };
            let mut u = all_u[p].clone();
            for x in &mut u {
                *x = (*x + rng.normal() * sigma).clamp(0.0, 1.0);
            }
            (u, "local_polish")
        } else {
            let u: Vec<f64> = (0..dim).map(|_| rng.f64()).collect();
            (u, "surrogate_nsga2")
        };

        let phys: Vec<f64> = vars
            .iter()
            .enumerate()
            .map(|(i, v)| v.denormalize(raw_u[i]))
            .collect();
        if is_duplicate(seen_phys, &phys) || is_duplicate(&pool_phys, &phys) {
            continue;
        }
        let snapped_u: Vec<f64> = vars
            .iter()
            .enumerate()
            .map(|(i, v)| v.normalize(phys[i]))
            .collect();
        pool_u.push(snapped_u);
        pool_phys.push(phys);
        pool_origin.push(origin);
    }

    if pool_u.is_empty() {
        return Vec::new();
    }

    // Objective spans for mild exploration bonus (prevents surrogate over-exploitation).
    let obj_spans: Vec<f64> = objectives
        .iter()
        .map(|&obj| {
            let mut lo = f64::INFINITY;
            let mut hi = f64::NEG_INFINITY;
            for &i in &valid_idx {
                let v = obj.min_value(&all[i].metrics);
                lo = lo.min(v);
                hi = hi.max(v);
            }
            let s = hi - lo;
            if s.is_finite() && s > 1e-9 {
                s
            } else {
                1.0
            }
        })
        .collect();

    let mut p_feas = Vec::with_capacity(pool_u.len());
    let mut p_viol = Vec::with_capacity(pool_u.len());
    let mut p_objs = Vec::with_capacity(pool_u.len());
    for u in &pool_u {
        let pv = viol_surr.predict(u).max(0.0);
        // Mildly tolerant threshold so boundary candidates are explored.
        p_feas.push(pv <= 0.02);
        p_viol.push(pv);
        let d_explore = min_dist_norm(&all_u, u).min(1.0);
        let pred: Vec<f64> = obj_surrogates
            .iter()
            .enumerate()
            .map(|(oi, s)| s.predict(u) - 0.06 * obj_spans[oi] * d_explore)
            .collect();
        p_objs.push(pred);
    }

    let (ranks, crowd) = non_dominated_sort(&p_feas, &p_viol, &p_objs);
    let mut order: Vec<usize> = (0..pool_u.len()).collect();
    order.sort_by(|&a, &b| {
        ranks[a]
            .cmp(&ranks[b])
            .then_with(|| {
                crowd[b]
                    .partial_cmp(&crowd[a])
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| {
                p_viol[a]
                    .partial_cmp(&p_viol[b])
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    // Greedily pick `k` well-spaced points from the top ranked pool so a batch
    // explores multiple regions of the Pareto frontier in parallel.
    let mut chosen: Vec<(Vec<f64>, &'static str)> = Vec::with_capacity(k);
    let mut chosen_u: Vec<Vec<f64>> = Vec::with_capacity(k);
    for &idx in &order {
        if chosen.len() >= k {
            break;
        }
        let min_batch_sep = if chosen_u.is_empty() {
            f64::INFINITY
        } else {
            min_dist_norm(&chosen_u, &pool_u[idx])
        };
        if min_batch_sep < 0.08 && order.len() > k * 2 {
            continue;
        }
        chosen.push((pool_phys[idx].clone(), pool_origin[idx]));
        chosen_u.push(pool_u[idx].clone());
    }
    // Top up if diversity filter skipped too many.
    for &idx in &order {
        if chosen.len() >= k {
            break;
        }
        if !is_duplicate(
            &chosen.iter().map(|c| c.0.clone()).collect::<Vec<_>>(),
            &pool_phys[idx],
        ) {
            chosen.push((pool_phys[idx].clone(), pool_origin[idx]));
        }
    }
    chosen
}

fn finalize_outcome(
    vars: &[DesignVar],
    objectives: &[Objective],
    mut all: Vec<EvaluatedPoint>,
    cancelled: bool,
) -> ParetoOutcome {
    let feas: Vec<bool> = all.iter().map(|p| p.feasible).collect();
    let viol: Vec<f64> = all.iter().map(|p| p.violation).collect();
    let objs: Vec<Vec<f64>> = all
        .iter()
        .map(|p| objectives.iter().map(|o| o.min_value(&p.metrics)).collect())
        .collect();
    let (ranks, crowd) = non_dominated_sort(&feas, &viol, &objs);
    let has_strict_feasible = feas.iter().any(|&f| f);

    for i in 0..all.len() {
        all[i].pareto_rank = ranks[i];
        all[i].crowding = if crowd[i].is_finite() {
            (crowd[i] * 1000.0).round() / 1000.0
        } else {
            999.0
        };
        if all[i].metrics.rebuild_ok
            && all[i].metrics.dfm_errors == 0
            && !all[i].badges.iter().any(|b| b == "dfm_clean")
        {
            all[i].badges.push("dfm_clean".into());
        }
    }

    // Extract Pareto frontier: rank-0 feasible points, OR if zero strictly feasible,
    // up to 6 lowest-violation valid rebuilds so the user still sees how close they got.
    let mut pareto_indices: Vec<usize> = if has_strict_feasible {
        (0..all.len())
            .filter(|&i| all[i].feasible && ranks[i] == 0)
            .collect()
    } else {
        let mut valid: Vec<usize> = (0..all.len())
            .filter(|&i| all[i].metrics.rebuild_ok)
            .collect();
        valid.sort_by(|&a, &b| {
            all[a]
                .violation
                .partial_cmp(&all[b].violation)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        valid.truncate(6);
        valid
    };

    // Order Pareto frontier cleanly along 1D slider_t (0.0 = lightest/primary min -> 1.0 = heaviest/opposite trade-off).
    let primary = objectives.first().copied().unwrap_or(Objective::Mass);
    let secondary = objectives.get(1).copied().unwrap_or(Objective::Cost);
    pareto_indices.sort_by(|&a, &b| {
        primary
            .min_value(&all[a].metrics)
            .partial_cmp(&primary.min_value(&all[b].metrics))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                secondary
                    .min_value(&all[a].metrics)
                    .partial_cmp(&secondary.min_value(&all[b].metrics))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let pn = pareto_indices.len();
    for (pos, &idx) in pareto_indices.iter().enumerate() {
        all[idx].pareto = true;
        all[idx].slider_t = Some(if pn <= 1 {
            0.5
        } else {
            ((pos as f64) / ((pn - 1) as f64) * 1000.0).round() / 1000.0
        });
    }

    // Assign presets & badges across the Pareto set.
    let mut presets: BTreeMap<String, String> = BTreeMap::new();
    let mut add_badge = |all: &mut [EvaluatedPoint], idx: usize, badge: &str| {
        if !all[idx].badges.iter().any(|b| b == badge) {
            all[idx].badges.push(badge.to_string());
        }
        presets.insert(badge.to_string(), all[idx].id.clone());
    };

    if !pareto_indices.is_empty() {
        // Lightest
        if let Some(&idx) = pareto_indices.iter().min_by(|&&a, &&b| {
            all[a]
                .metrics
                .mass_g
                .partial_cmp(&all[b].metrics.mass_g)
                .unwrap_or(std::cmp::Ordering::Equal)
        }) {
            add_badge(&mut all, idx, "lightest");
        }
        // Cheapest
        if let Some(&idx) = pareto_indices.iter().min_by(|&&a, &&b| {
            all[a]
                .metrics
                .unit_cost_usd
                .partial_cmp(&all[b].metrics.unit_cost_usd)
                .unwrap_or(std::cmp::Ordering::Equal)
        }) {
            add_badge(&mut all, idx, "cheapest");
        }
        // Stiffest (lowest deflection) if FEA ran
        if let Some(&idx) = pareto_indices
            .iter()
            .filter(|&&i| all[i].metrics.max_deflection_mm.is_some())
            .min_by(|&&a, &&b| {
                all[a]
                    .metrics
                    .max_deflection_mm
                    .unwrap_or(f64::INFINITY)
                    .partial_cmp(&all[b].metrics.max_deflection_mm.unwrap_or(f64::INFINITY))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        {
            add_badge(&mut all, idx, "stiffest");
        }
        // Strongest (highest safety factor) if FEA ran
        if let Some(&idx) = pareto_indices
            .iter()
            .filter(|&&i| all[i].metrics.safety_factor.is_some())
            .max_by(|&&a, &&b| {
                all[a]
                    .metrics
                    .safety_factor
                    .unwrap_or(0.0)
                    .partial_cmp(&all[b].metrics.safety_factor.unwrap_or(0.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        {
            add_badge(&mut all, idx, "strongest");
        }
        // Balanced (Utopia Knee Point): smallest Euclidean distance to (0, ..., 0) in normalized active-objective space.
        let mut obj_lo = vec![f64::INFINITY; objectives.len()];
        let mut obj_hi = vec![f64::NEG_INFINITY; objectives.len()];
        for &idx in &pareto_indices {
            for (oi, o) in objectives.iter().enumerate() {
                let v = o.min_value(&all[idx].metrics);
                obj_lo[oi] = obj_lo[oi].min(v);
                obj_hi[oi] = obj_hi[oi].max(v);
            }
        }
        if let Some(&knee) = pareto_indices.iter().min_by(|&&a, &&b| {
            let d = |idx: usize| -> f64 {
                objectives
                    .iter()
                    .enumerate()
                    .map(|(oi, o)| {
                        let span = (obj_hi[oi] - obj_lo[oi]).max(1e-12);
                        let n = (o.min_value(&all[idx].metrics) - obj_lo[oi]) / span;
                        n * n
                    })
                    .sum::<f64>()
                    .sqrt()
            };
            d(a).partial_cmp(&d(b)).unwrap_or(std::cmp::Ordering::Equal)
        }) {
            add_badge(&mut all, knee, "balanced");
        }
    }

    let pareto_ids: Vec<String> = pareto_indices.iter().map(|&i| all[i].id.clone()).collect();
    let feasible_count = all.iter().filter(|p| p.feasible).count();
    let rebuild_failed_count = all.iter().filter(|p| !p.metrics.rebuild_ok).count();
    let sensitivity = compute_sensitivity(vars, &all, objectives);
    let baseline = all[0].clone();
    let evals_used = all.len();

    ParetoOutcome {
        baseline,
        all,
        pareto_ids,
        feasible_count,
        rebuild_failed_count,
        has_strict_feasible,
        presets,
        sensitivity,
        evals_used,
        cancelled,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Analytical cantilever beam benchmark:
    /// width `b` (mm), height `h` (mm), rib count `n` (integer).
    /// Mass ∝ b * h + n * 2; Deflection ∝ 1 / (b * h^3); SF ∝ b * h^2;
    /// Cost increases with material + extra machining setup per rib.
    fn eval_beam(x: &[f64]) -> SampleMetrics {
        let (b, h, n) = (x[0], x[1], x[2]);
        let vol = 100.0 * b * h + n * 250.0;
        let mass_g = vol * 0.0027; // aluminium 2.7 g/cm³
        let inertia = b * h.powi(3) / 12.0 + n * 80.0;
        let deflection = 2500.0 / inertia;
        let sf = (b * h * h + n * 15.0) / 120.0;
        let cost = 5.0 + mass_g * 0.04 + n * 1.8 + (40.0 - h).max(0.0) * 0.08;
        SampleMetrics {
            rebuild_ok: true,
            error: None,
            mass_g,
            volume_mm3: vol,
            area_mm2: 200.0 * (b + h),
            unit_cost_usd: cost,
            cost_split: CostSplit {
                material: mass_g * 0.04,
                machine: 5.0 + n * 1.8,
                setup: 1.0,
                programming: 0.5,
            },
            setups: 2,
            safety_factor: Some(sf),
            max_von_mises_mpa: Some(276.0 / sf.max(0.01)),
            max_deflection_mm: Some(deflection),
            dfm_errors: if b < 2.0 { 1 } else { 0 },
            dfm_warnings: 0,
            dfm_issues: if b < 2.0 {
                vec!["Thin wall under 2 mm".into()]
            } else {
                vec![]
            },
            eval_ms: 1,
        }
    }

    #[test]
    fn cantilever_finds_clean_pareto_frontier_and_beats_baseline() {
        let vars = vec![
            DesignVar {
                id: "var:b".into(),
                label: "#width".into(),
                min: 1.5,
                max: 12.0,
                baseline: 8.0,
                step: Some(0.5),
                kind: VarKind::Continuous,
                unit: Some("mm".into()),
            },
            DesignVar {
                id: "var:h".into(),
                label: "#height".into(),
                min: 6.0,
                max: 24.0,
                baseline: 12.0,
                step: Some(0.5),
                kind: VarKind::Continuous,
                unit: Some("mm".into()),
            },
            DesignVar {
                id: "var:ribs".into(),
                label: "#ribs".into(),
                min: 0.0,
                max: 4.0,
                baseline: 2.0,
                step: Some(1.0),
                kind: VarKind::Integer,
                unit: None,
            },
        ];
        let objectives = vec![Objective::Mass, Objective::Cost, Objective::Deflection];
        let constraints = Constraints {
            min_safety_factor: Some(2.0),
            max_deflection_mm: Some(1.5),
            require_dfm_clean: true,
            ..Default::default()
        };
        let opts = ParametricOptions {
            max_evals: 36,
            seed: 7,
            ..Default::default()
        };
        let mut progress_seen = 0usize;
        let out = optimize(
            &vars,
            &objectives,
            &constraints,
            &opts,
            |_, x| eval_beam(x),
            || false,
            |_| progress_seen += 1,
        )
        .expect("optimise");

        assert_eq!(out.evals_used, progress_seen);
        assert!(out.has_strict_feasible, "must find feasible designs");
        assert!(
            out.pareto_ids.len() >= 3,
            "expected multi-point Pareto trade-off, got {}",
            out.pareto_ids.len()
        );
        // Every Pareto point must be strictly feasible and non-dominated.
        let pareto_pts: Vec<&EvaluatedPoint> = out.all.iter().filter(|p| p.pareto).collect();
        for p in &pareto_pts {
            assert!(p.feasible, "Pareto point {} must be feasible", p.id);
            assert!(p.metrics.safety_factor.unwrap() >= 2.0);
            assert!(p.metrics.max_deflection_mm.unwrap() <= 1.5);
            assert_eq!(p.metrics.dfm_errors, 0);
            // Engineering snapping respected
            assert!((p.values[0] * 2.0 - (p.values[0] * 2.0).round()).abs() < 1e-9);
            assert!((p.values[2] - p.values[2].round()).abs() < 1e-9);
            assert!(p.slider_t.is_some());
        }
        // Lightest Pareto point should be lighter than baseline.
        let lightest_id = out.presets.get("lightest").expect("lightest preset");
        let lightest = out.all.iter().find(|p| &p.id == lightest_id).unwrap();
        assert!(
            lightest.metrics.mass_g < out.baseline.metrics.mass_g,
            "lightest ({:.2} g) should beat baseline ({:.2} g)",
            lightest.metrics.mass_g,
            out.baseline.metrics.mass_g
        );
        // Balanced, cheapest, stiffest presets all populated.
        assert!(out.presets.contains_key("balanced"));
        assert!(out.presets.contains_key("cheapest"));
        assert!(out.presets.contains_key("stiffest"));
        // Sensitivity identifies width & height as strong drivers of mass/stiffness.
        assert_eq!(out.sensitivity.len(), 3);
        let h_sens = out
            .sensitivity
            .iter()
            .find(|s| s.var_id == "var:h")
            .unwrap();
        assert!(
            h_sens.mass_corr > 0.3,
            "height increases mass: {}",
            h_sens.mass_corr
        );
    }

    #[test]
    fn rbf_surrogate_recovers_smooth_function() {
        let mut rng = Rng::new(123);
        let centers = latin_hypercube(18, 2, &mut rng);
        let f = |u: &[f64]| 2.0 * u[0] * u[0] + 3.0 * u[1] - u[0] * u[1] + 1.0;
        let ys: Vec<f64> = centers.iter().map(|c| f(c)).collect();
        let surr = RbfSurrogate::fit(&centers, &ys);
        // Exact interpolation at training centers
        for (c, &y) in centers.iter().zip(&ys) {
            assert!((surr.predict(c) - y).abs() < 1e-3);
        }
        // Good prediction at unseen midpoint
        let mid = [0.5, 0.5];
        assert!((surr.predict(&mid) - f(&mid)).abs() < 0.15);
    }

    #[test]
    fn handles_rebuild_failures_and_cancellation() {
        let vars = vec![DesignVar {
            id: "var:r".into(),
            label: "#fillet".into(),
            min: 0.5,
            max: 10.0,
            baseline: 2.0,
            step: Some(0.5),
            kind: VarKind::Continuous,
            unit: Some("mm".into()),
        }];
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let out = optimize(
            &vars,
            &[Objective::Mass, Objective::Cost],
            &Constraints::default(),
            &ParametricOptions {
                max_evals: 20,
                seed: 1,
                ..Default::default()
            },
            |_, x| {
                calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if x[0] > 6.0 {
                    SampleMetrics {
                        rebuild_ok: false,
                        error: Some("fillet radius exceeds wall".into()),
                        ..Default::default()
                    }
                } else {
                    SampleMetrics {
                        rebuild_ok: true,
                        mass_g: 50.0 - x[0] * 2.0,
                        unit_cost_usd: 10.0 + x[0] * 0.5,
                        ..Default::default()
                    }
                }
            },
            || calls.load(std::sync::atomic::Ordering::Relaxed) >= 10,
            |_| {},
        )
        .expect("optimise");

        assert!(out.cancelled);
        assert!(out.evals_used <= 11);
        assert!(out.has_strict_feasible);
        assert!(out.rebuild_failed_count >= 1);
    }
}
