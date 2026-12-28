//! 1D Tolerance stack-up calculator (Worst-Case, RSS, Modified RSS, Monte Carlo).
//!
//! Stack-ups are stored inside `PartStudio.collections["stackups"]` via
//! `Op::SetEntry` and evaluated deterministically in pure Rust (zero extra
//! crates, WASM-compatible).

use crate::model::PartStudio;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Collection key under `PartStudio.collections` storing tolerance stack-ups.
pub const STACKUPS_COLLECTION: &str = "stackups";

/// Default Bender k-factor for Modified RSS.
pub const BENDER_K: f64 = 1.5;

fn default_sign() -> i8 {
    1
}

fn default_sigma() -> f64 {
    3.0
}

fn default_mc_samples() -> usize {
    10_000
}

fn default_seed() -> u64 {
    42
}

/// Statistical distribution assumed for a tolerance contributor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Distribution {
    /// Truncated-like Gaussian where the tolerance half-band spans `±sigma` standard deviations.
    #[default]
    Normal,
    /// Uniform distribution over `[nominal - minus_tol, nominal + plus_tol]`.
    Uniform,
}

/// One dimension contributor in a 1D tolerance loop.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToleranceContributor {
    pub name: String,
    /// Nominal dimension in mm (overridden by `variable` when linked and resolved).
    pub nominal_mm: f64,
    /// Optional linked `#variable` name from Component/Document variables.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variable: Option<String>,
    /// Direction in the 1D loop: `+1` (increases gap) or `-1` (decreases gap).
    #[serde(default = "default_sign")]
    pub sign: i8,
    /// Upper tolerance magnitude in mm (positive value, e.g., `0.1` for `+0.1`).
    pub plus_tol: f64,
    /// Lower tolerance magnitude in mm (positive value, e.g., `0.1` for `-0.1`; negative inputs use `.abs()`).
    pub minus_tol: f64,
    #[serde(default)]
    pub distribution: Distribution,
    /// Number of standard deviations representing the half-band for `Normal` contributors (default `3.0`).
    #[serde(default = "default_sigma")]
    pub sigma: f64,
}

/// A persistent 1D tolerance stack-up definition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToleranceStackup {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Lower specification limit (LSL) for the resulting gap in mm.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_min: Option<f64>,
    /// Upper specification limit (USL) for the resulting gap in mm.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_max: Option<f64>,
    pub contributors: Vec<ToleranceContributor>,
    #[serde(default = "default_mc_samples")]
    pub monte_carlo_samples: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
}

/// Per-contributor sensitivity breakdown in a stack-up evaluation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ContributorSensitivity {
    pub name: String,
    pub nominal_mm: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variable: Option<String>,
    pub sign: i8,
    pub plus_tol: f64,
    pub minus_tol: f64,
    pub distribution: Distribution,
    pub mean_contribution_mm: f64,
    pub std_mm: f64,
    /// Share of total statistical variance (0..100, summing to 100 across contributors).
    pub variance_pct: f64,
    /// Share of total worst-case tolerance band (0..100, summing to 100 across contributors).
    pub wc_contribution_pct: f64,
}

/// Full analytical + Monte Carlo report for a 1D tolerance stack-up.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StackupReport {
    pub id: String,
    pub name: String,
    pub nominal_gap: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_max: Option<f64>,
    // Worst-Case
    pub wc_min: f64,
    pub wc_max: f64,
    pub wc_pass: bool,
    // RSS (3σ)
    pub rss_mean: f64,
    pub rss_sigma: f64,
    pub rss_min: f64,
    pub rss_max: f64,
    pub rss_pass: bool,
    // Modified RSS (Bender k = 1.5)
    pub bender_k: f64,
    pub bender_min: f64,
    pub bender_max: f64,
    pub bender_pass: bool,
    // Deterministic Seeded Monte Carlo
    pub mc_samples: usize,
    pub mc_seed: u64,
    pub mc_mean: f64,
    pub mc_std: f64,
    pub mc_min: f64,
    pub mc_max: f64,
    pub mc_p01: f64,
    pub mc_p99: f64,
    pub mc_out_of_spec_pct: f64,
    pub mc_dpmo: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mc_cpk: Option<f64>,
    // Sensitivity sorted largest-contributor first
    pub sensitivity: Vec<ContributorSensitivity>,
}

/// Parse all valid stack-ups stored in `studio.collections["stackups"]`.
pub fn parse_stackups(studio: &PartStudio) -> Vec<ToleranceStackup> {
    let Some(map) = studio.collections.get(STACKUPS_COLLECTION) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(map.len());
    for (key, val) in map {
        let mut cloned = val.clone();
        if let Some(obj) = cloned.as_object_mut() {
            let missing_id = obj
                .get("id")
                .and_then(|v| v.as_str())
                .is_none_or(|s| s.trim().is_empty());
            if missing_id {
                obj.insert("id".to_string(), serde_json::Value::String(key.clone()));
            }
        }
        if let Ok(stack) = serde_json::from_value::<ToleranceStackup>(cloned) {
            out.push(stack);
        }
    }
    out
}

/// Pure-Rust deterministic xorshift64* PRNG with Box-Muller standard normal sampling.
struct Rng {
    state: u64,
    spare: Option<f64>,
}

impl Rng {
    fn new(seed: u64) -> Self {
        let state = if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        };
        Self { state, spare: None }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    /// Uniform float in `(0, 1)`.
    fn next_f64(&mut self) -> f64 {
        // Use top 53 bits for full IEEE-754 mantissa precision, strictly in (0, 1).
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) / ((1u64 << 53) as f64)
    }

    /// Standard normal `N(0, 1)` via Box-Muller transform.
    fn next_normal(&mut self) -> f64 {
        if let Some(z) = self.spare.take() {
            return z;
        }
        let u1 = self.next_f64().max(1e-15);
        let u2 = self.next_f64();
        let r = (-2.0 * u1.ln()).sqrt();
        let theta = std::f64::consts::TAU * u2;
        self.spare = Some(r * theta.sin());
        r * theta.cos()
    }
}

fn in_spec(lo: f64, hi: f64, target_min: Option<f64>, target_max: Option<f64>) -> bool {
    let min_ok = target_min.is_none_or(|mn| lo >= mn - 1e-12);
    let max_ok = target_max.is_none_or(|mx| hi <= mx + 1e-12);
    min_ok && max_ok
}

fn percentile_sorted(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let idx = p.clamp(0.0, 1.0) * (sorted.len() - 1) as f64;
    let lo = idx.floor() as usize;
    let hi = idx.ceil() as usize;
    let frac = idx - lo as f64;
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

struct ResolvedContributor<'a> {
    raw: &'a ToleranceContributor,
    nominal: f64,
    sign: i8,
    plus: f64,
    minus: f64,
    mu_raw: f64,
    half_band: f64,
    std: f64,
}

/// Evaluate a 1D tolerance stack-up analytically (Worst-Case, RSS, Bender Modified RSS)
/// and via deterministic seeded Monte Carlo simulation.
pub fn evaluate_stackup(
    stack: &ToleranceStackup,
    variables: &BTreeMap<String, f64>,
) -> StackupReport {
    let resolved: Vec<ResolvedContributor<'_>> = stack
        .contributors
        .iter()
        .map(|c| {
            let nominal = c
                .variable
                .as_deref()
                .and_then(|v| {
                    let clean = v.trim().trim_start_matches('#');
                    variables.get(clean).copied().or_else(|| variables.get(v).copied())
                })
                .unwrap_or(c.nominal_mm);
            let sign: i8 = if c.sign < 0 { -1 } else { 1 };
            let plus = c.plus_tol.abs();
            let minus = c.minus_tol.abs();
            let mu_raw = nominal + 0.5 * (plus - minus);
            let half_band = 0.5 * (plus + minus);
            let std = match c.distribution {
                Distribution::Normal => {
                    let s = if c.sigma.is_finite() && c.sigma > 1e-12 {
                        c.sigma
                    } else {
                        3.0
                    };
                    half_band / s
                }
                Distribution::Uniform => half_band / 3.0_f64.sqrt(),
            };
            ResolvedContributor {
                raw: c,
                nominal,
                sign,
                plus,
                minus,
                mu_raw,
                half_band,
                std,
            }
        })
        .collect();

    let mut nominal_gap = 0.0;
    let mut rss_mean = 0.0;
    let mut total_half_band = 0.0;
    let mut total_variance = 0.0;

    for r in &resolved {
        let s = f64::from(r.sign);
        nominal_gap += s * r.nominal;
        rss_mean += s * r.mu_raw;
        total_half_band += r.half_band;
        total_variance += r.std * r.std;
    }

    let wc_min = rss_mean - total_half_band;
    let wc_max = rss_mean + total_half_band;
    let wc_pass = in_spec(wc_min, wc_max, stack.target_min, stack.target_max);

    let rss_sigma = total_variance.sqrt();
    let rss_half = 3.0 * rss_sigma;
    let rss_min = rss_mean - rss_half;
    let rss_max = rss_mean + rss_half;
    let rss_pass = in_spec(rss_min, rss_max, stack.target_min, stack.target_max);

    let bender_half = BENDER_K * rss_half;
    let bender_min = rss_mean - bender_half;
    let bender_max = rss_mean + bender_half;
    let bender_pass = in_spec(bender_min, bender_max, stack.target_min, stack.target_max);

    // Deterministic seeded Monte Carlo
    let mc_samples = stack.monte_carlo_samples.clamp(1, 1_000_000);
    let mut rng = Rng::new(stack.seed);
    let mut samples = Vec::with_capacity(mc_samples);
    let mut sum = 0.0;
    let mut out_of_spec: usize = 0;

    for _ in 0..mc_samples {
        let mut g = 0.0;
        for r in &resolved {
            let draw = if r.half_band <= 0.0 {
                r.mu_raw
            } else {
                match r.raw.distribution {
                    Distribution::Normal => r.mu_raw + rng.next_normal() * r.std,
                    Distribution::Uniform => r.mu_raw + (2.0 * rng.next_f64() - 1.0) * r.half_band,
                }
            };
            g += f64::from(r.sign) * draw;
        }
        sum += g;
        let below = stack.target_min.is_some_and(|mn| g < mn);
        let above = stack.target_max.is_some_and(|mx| g > mx);
        if below || above {
            out_of_spec += 1;
        }
        samples.push(g);
    }

    let n_f = mc_samples as f64;
    let mc_mean = sum / n_f;
    let mc_var = if mc_samples > 1 {
        samples
            .iter()
            .map(|&x| {
                let d = x - mc_mean;
                d * d
            })
            .sum::<f64>()
            / (n_f - 1.0)
    } else {
        0.0
    };
    let mc_std = mc_var.sqrt();

    samples.sort_by(f64::total_cmp);
    let mc_min = samples[0];
    let mc_max = samples[samples.len() - 1];
    let mc_p01 = percentile_sorted(&samples, 0.01);
    let mc_p99 = percentile_sorted(&samples, 0.99);
    let oos_ratio = (out_of_spec as f64) / n_f;
    let mc_out_of_spec_pct = oos_ratio * 100.0;
    let mc_dpmo = oos_ratio * 1_000_000.0;

    let mc_cpk = if mc_std > 1e-12 {
        let cpu = stack.target_max.map(|usl| (usl - mc_mean) / (3.0 * mc_std));
        let cpl = stack.target_min.map(|lsl| (mc_mean - lsl) / (3.0 * mc_std));
        match (cpl, cpu) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    } else {
        None
    };

    let mut sensitivity: Vec<ContributorSensitivity> = resolved
        .iter()
        .map(|r| {
            let variance_pct = if total_variance > 1e-24 {
                (r.std * r.std / total_variance) * 100.0
            } else {
                0.0
            };
            let wc_contribution_pct = if total_half_band > 1e-24 {
                (r.half_band / total_half_band) * 100.0
            } else {
                0.0
            };
            ContributorSensitivity {
                name: r.raw.name.clone(),
                nominal_mm: r.nominal,
                variable: r.raw.variable.clone(),
                sign: r.sign,
                plus_tol: r.plus,
                minus_tol: r.minus,
                distribution: r.raw.distribution,
                mean_contribution_mm: f64::from(r.sign) * r.mu_raw,
                std_mm: r.std,
                variance_pct,
                wc_contribution_pct,
            }
        })
        .collect();

    sensitivity.sort_by(|a, b| {
        b.variance_pct
            .total_cmp(&a.variance_pct)
            .then_with(|| b.wc_contribution_pct.total_cmp(&a.wc_contribution_pct))
            .then_with(|| a.name.cmp(&b.name))
    });

    StackupReport {
        id: stack.id.clone(),
        name: stack.name.clone(),
        nominal_gap,
        target_min: stack.target_min,
        target_max: stack.target_max,
        wc_min,
        wc_max,
        wc_pass,
        rss_mean,
        rss_sigma,
        rss_min,
        rss_max,
        rss_pass,
        bender_k: BENDER_K,
        bender_min,
        bender_max,
        bender_pass,
        mc_samples,
        mc_seed: stack.seed,
        mc_mean,
        mc_std,
        mc_min,
        mc_max,
        mc_p01,
        mc_p99,
        mc_out_of_spec_pct,
        mc_dpmo,
        mc_cpk,
        sensitivity,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_stack() -> ToleranceStackup {
        // Housing pocket 50.0 ± 0.10, shaft 49.0 ± 0.08, spacer 0.5 ± 0.06
        // Gap = Housing - Shaft - Spacer = 0.50 nominal
        ToleranceStackup {
            id: "st1".into(),
            name: "Axial Clearance".into(),
            description: Some("Housing to shaft+spacer gap".into()),
            target_min: Some(0.10),
            target_max: Some(0.90),
            contributors: vec![
                ToleranceContributor {
                    name: "Housing pocket".into(),
                    nominal_mm: 50.0,
                    variable: None,
                    sign: 1,
                    plus_tol: 0.10,
                    minus_tol: 0.10,
                    distribution: Distribution::Normal,
                    sigma: 3.0,
                },
                ToleranceContributor {
                    name: "Shaft length".into(),
                    nominal_mm: 49.0,
                    variable: None,
                    sign: -1,
                    plus_tol: 0.08,
                    minus_tol: 0.08,
                    distribution: Distribution::Normal,
                    sigma: 3.0,
                },
                ToleranceContributor {
                    name: "Spacer thickness".into(),
                    nominal_mm: 0.5,
                    variable: None,
                    sign: -1,
                    plus_tol: 0.06,
                    minus_tol: 0.06,
                    distribution: Distribution::Normal,
                    sigma: 3.0,
                },
            ],
            monte_carlo_samples: 50_000,
            seed: 42,
        }
    }

    #[test]
    fn exact_wc_rss_bender_and_sensitivity() {
        let stack = sample_stack();
        let rep = evaluate_stackup(&stack, &BTreeMap::new());

        assert!((rep.nominal_gap - 0.50).abs() < 1e-12);
        // Worst-case: ±(0.10 + 0.08 + 0.06) = ±0.24 => [0.26, 0.74]
        assert!((rep.wc_min - 0.26).abs() < 1e-12);
        assert!((rep.wc_max - 0.74).abs() < 1e-12);
        assert!(rep.wc_pass);

        // RSS half-band = sqrt(0.10^2 + 0.08^2 + 0.06^2) = sqrt(0.02) = 0.1414213562...
        let expected_rss_half = (0.10_f64.powi(2) + 0.08_f64.powi(2) + 0.06_f64.powi(2)).sqrt();
        assert!((rep.rss_mean - 0.50).abs() < 1e-12);
        assert!((rep.rss_sigma - expected_rss_half / 3.0).abs() < 1e-12);
        assert!((rep.rss_min - (0.50 - expected_rss_half)).abs() < 1e-12);
        assert!((rep.rss_max - (0.50 + expected_rss_half)).abs() < 1e-12);
        assert!(rep.rss_pass);

        // Bender (k = 1.5)
        let expected_bender_half = 1.5 * expected_rss_half;
        assert!((rep.bender_min - (0.50 - expected_bender_half)).abs() < 1e-12);
        assert!((rep.bender_max - (0.50 + expected_bender_half)).abs() < 1e-12);
        assert!(rep.bender_pass);

        // Sensitivity: 0.01 / 0.02 = 50%, 0.0064 / 0.02 = 32%, 0.0036 / 0.02 = 18%
        assert_eq!(rep.sensitivity.len(), 3);
        assert_eq!(rep.sensitivity[0].name, "Housing pocket");
        assert!((rep.sensitivity[0].variance_pct - 50.0).abs() < 1e-9);
        assert_eq!(rep.sensitivity[1].name, "Shaft length");
        assert!((rep.sensitivity[1].variance_pct - 32.0).abs() < 1e-9);
        assert_eq!(rep.sensitivity[2].name, "Spacer thickness");
        assert!((rep.sensitivity[2].variance_pct - 18.0).abs() < 1e-9);

        let var_sum: f64 = rep.sensitivity.iter().map(|s| s.variance_pct).sum();
        let wc_sum: f64 = rep.sensitivity.iter().map(|s| s.wc_contribution_pct).sum();
        assert!((var_sum - 100.0).abs() < 1e-9);
        assert!((wc_sum - 100.0).abs() < 1e-9);

        // Monte Carlo convergence and determinism
        assert!((rep.mc_mean - rep.rss_mean).abs() < 0.003);
        assert!((rep.mc_std - rep.rss_sigma).abs() < 0.002);
        assert!(rep.mc_p01 < rep.mc_mean && rep.mc_p99 > rep.mc_mean);
        // Cpk = (0.90 - 0.50) / (3 * rss_sigma) ~= 0.40 / 0.14142 ~= 2.828
        let cpk = rep.mc_cpk.expect("cpk present");
        assert!((cpk - (0.40 / expected_rss_half)).abs() < 0.15);

        // Deterministic repeat with same seed produces identical report
        let rep2 = evaluate_stackup(&stack, &BTreeMap::new());
        assert_eq!(rep, rep2);
    }

    #[test]
    fn variable_linked_nominal_asymmetric_and_uniform() {
        let stack = ToleranceStackup {
            id: "st2".into(),
            name: "Linked Asymmetric".into(),
            description: None,
            target_min: Some(0.0),
            target_max: Some(1.0),
            contributors: vec![
                ToleranceContributor {
                    name: "Slot".into(),
                    nominal_mm: 999.0, // overridden by variable
                    variable: Some("#slot_w".into()),
                    sign: 1,
                    plus_tol: 0.20,
                    minus_tol: 0.00, // mean = 10.10, half_band = 0.10
                    distribution: Distribution::Uniform,
                    sigma: 3.0,
                },
                ToleranceContributor {
                    name: "Tab".into(),
                    nominal_mm: 9.60,
                    variable: None,
                    sign: -1,
                    plus_tol: 0.10,
                    minus_tol: 0.10, // mean = 9.60, half_band = 0.10
                    distribution: Distribution::Normal,
                    sigma: 3.0,
                },
            ],
            monte_carlo_samples: 20_000,
            seed: 7,
        };
        let vars = BTreeMap::from([("slot_w".to_string(), 10.0)]);
        let rep = evaluate_stackup(&stack, &vars);

        // Nominal gap = 10.0 - 9.60 = 0.40
        assert!((rep.nominal_gap - 0.40).abs() < 1e-12);
        // Asymmetric mean gap = 10.10 - 9.60 = 0.50
        assert!((rep.rss_mean - 0.50).abs() < 1e-12);
        // WC: min = 10.0 - 9.70 = 0.30, max = 10.20 - 9.50 = 0.70
        assert!((rep.wc_min - 0.30).abs() < 1e-12);
        assert!((rep.wc_max - 0.70).abs() < 1e-12);
        // Uniform std = 0.10 / sqrt(3) > Normal std = 0.10 / 3, so Slot dominates variance
        assert_eq!(rep.sensitivity[0].name, "Slot");
        assert!((rep.sensitivity[0].variance_pct - 75.0).abs() < 1e-9);
        assert!((rep.sensitivity[1].variance_pct - 25.0).abs() < 1e-9);
    }

    #[test]
    fn parse_stackups_from_studio() {
        let mut ps = PartStudio::default();
        let mut map = BTreeMap::new();
        map.insert(
            "s1".to_string(),
            json!({
                "name": "Gap check",
                "target_min": 0.1,
                "target_max": 0.5,
                "contributors": [
                    { "name": "A", "nominal_mm": 10.0, "sign": 1, "plus_tol": 0.05, "minus_tol": 0.05 }
                ]
            }),
        );
        ps.collections.insert(STACKUPS_COLLECTION.to_string(), map);
        let parsed = parse_stackups(&ps);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, "s1");
        assert_eq!(parsed[0].monte_carlo_samples, 10_000);
        assert_eq!(parsed[0].seed, 42);
    }
}
