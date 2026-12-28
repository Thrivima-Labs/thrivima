//! S-N High-Cycle Fatigue Life & Mean Stress Correction (Goodman, Gerber, Soderberg).
//!
//! Computes Basquin S-N fatigue life and infinite-life safety factors from
//! per-element stresses (either supplied from an existing static solve or by
//! running linear static FEA directly).

use crate::elastic::von_mises;
use crate::linalg::V3;
use crate::mesh::TetMesh;
use crate::solve::{self, SolveOptions, Study};
use crate::FeaError;
use serde::{Deserialize, Serialize};

/// Safety factor display cap (matches static FEA convention).
const MAX_SF: f64 = 100.0;
/// Cycle count cap for infinite-life elements when serialized as a finite float.
const INFINITE_CYCLES_CAP: f64 = 1e9;

/// Mean-stress fatigue failure criterion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MeanStressCriterion {
    #[default]
    Goodman,
    Gerber,
    Soderberg,
}

/// Configuration for S-N fatigue evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FatigueConfig {
    /// Ultimate tensile strength `S_ut`, MPa.
    pub ultimate_mpa: f64,
    /// Yield strength `S_y`, MPa (used for Soderberg and static yield check).
    pub yield_mpa: f64,
    /// Unmodified endurance limit `S_e'`, MPa (default: `min(0.5 * S_ut, 700)`).
    pub endurance_mpa: Option<f64>,
    /// Mean-stress correction criterion (Goodman, Gerber, or Soderberg).
    #[serde(default)]
    pub criterion: MeanStressCriterion,
    /// Load ratio `R = sigma_min / sigma_max` (default `0.0` pulsating; `-1.0` fully reversed).
    #[serde(default)]
    pub load_ratio_r: f64,
    /// Fatigue stress concentration factor `K_t` / `K_f` (default `1.0`).
    #[serde(default = "default_one")]
    pub kt: f64,
    /// Marin surface factor `k_a` (0..=1, default `1.0`).
    #[serde(default = "default_one")]
    pub k_surface: f64,
    /// Marin size factor `k_b` (0..=1, default `1.0`).
    #[serde(default = "default_one")]
    pub k_size: f64,
    /// Marin reliability factor `k_c` (0..=1, default `1.0`).
    #[serde(default = "default_one")]
    pub k_reliability: f64,
    /// Endurance knee cycle count `N_e` (default `1e6`).
    #[serde(default = "default_ne")]
    pub n_endurance: f64,
    /// Fatigue strength fraction at `10^3` cycles `f` (default `0.9`).
    #[serde(default = "default_f1000")]
    pub f_1000: f64,
}

fn default_one() -> f64 {
    1.0
}
fn default_ne() -> f64 {
    1e6
}
fn default_f1000() -> f64 {
    0.9
}

impl FatigueConfig {
    /// Build a sensible default fatigue configuration from a resolved material.
    pub fn from_material(mat: &crate::material::Resolved) -> Self {
        let y = mat.yield_xy_mpa.value;
        // Typical S_ut/S_y ratio: ~1.15 for wrought Al / polymers, ~1.25 for steel.
        let (ut_ratio, se_ratio) = match mat.key.as_str() {
            "steel1018" => (1.19, 0.50),
            "al6061" => (1.12, 0.35),
            _ => (1.05, 0.30),
        };
        let sut = y * ut_ratio;
        let se = (sut * se_ratio).min(700.0);
        FatigueConfig {
            ultimate_mpa: sut,
            yield_mpa: y,
            endurance_mpa: Some(se),
            criterion: MeanStressCriterion::Goodman,
            load_ratio_r: 0.0,
            kt: 1.0,
            k_surface: 1.0,
            k_size: 1.0,
            k_reliability: 1.0,
            n_endurance: 1e6,
            f_1000: 0.9,
        }
    }
}

/// Summary and per-element results of a fatigue evaluation.
#[derive(Debug, Clone, Serialize)]
pub struct FatigueResult {
    pub criterion: MeanStressCriterion,
    pub load_ratio_r: f64,
    pub kt: f64,
    pub ultimate_mpa: f64,
    pub yield_mpa: f64,
    pub modified_endurance_mpa: f64,
    pub basquin_a: f64,
    pub basquin_b: f64,
    /// Minimum predicted cycles to failure across all elements (capped at 1e9 if infinite).
    pub min_cycles: f64,
    pub min_log10_cycles: f64,
    pub infinite_life: bool,
    /// Minimum infinite-life fatigue safety factor (capped at 100.0).
    pub min_fatigue_sf: f64,
    pub critical_element: usize,
    pub critical_location_mm: V3,
    pub max_stress_mpa: f64,
    pub max_alternating_mpa: f64,
    pub max_mean_mpa: f64,
    /// Percentage of elements predicted to have infinite fatigue life.
    pub infinite_life_pct: f64,
    /// Per-element `log10(N)` (9.0 for infinite life).
    #[serde(skip_serializing)]
    pub element_log10_cycles: Vec<f64>,
    /// Per-element infinite-life fatigue safety factor.
    #[serde(skip_serializing)]
    pub element_sf: Vec<f64>,
}

struct BasquinParams {
    se: f64,
    sut: f64,
    sy: f64,
    a: f64,
    b: f64,
    n_endurance: f64,
    criterion: MeanStressCriterion,
}

/// Evaluate one stress point `(sigma_a, sigma_m)` with given Basquin constants.
/// Returns `(fatigue_sf, cycles, is_infinite)`.
fn eval_point(sigma_a: f64, sigma_m: f64, p: &BasquinParams) -> (f64, f64, bool) {
    let BasquinParams {
        se,
        sut,
        sy,
        a,
        b,
        n_endurance,
        criterion,
    } = *p;
    // Compressive mean stress does not penalize fatigue life conservatively.
    let sm = sigma_m.max(0.0);
    let sa = sigma_a.abs();

    if sa <= 1e-12 && sm <= 1e-12 {
        return (MAX_SF, INFINITE_CYCLES_CAP, true);
    }

    let (sf, sigma_rev) = match criterion {
        MeanStressCriterion::Goodman => {
            let denom = sa / se + sm / sut;
            let sf = if denom > 0.0 { 1.0 / denom } else { MAX_SF };
            let srev = if sm >= sut {
                f64::INFINITY
            } else {
                sa / (1.0 - sm / sut)
            };
            (sf, srev)
        }
        MeanStressCriterion::Soderberg => {
            let denom = sa / se + sm / sy;
            let sf = if denom > 0.0 { 1.0 / denom } else { MAX_SF };
            let srev = if sm >= sy {
                f64::INFINITY
            } else {
                sa / (1.0 - sm / sy)
            };
            (sf, srev)
        }
        MeanStressCriterion::Gerber => {
            let qa = (sm / sut).powi(2);
            let qb = sa / se;
            let sf = if qa < 1e-18 {
                if qb > 0.0 {
                    1.0 / qb
                } else {
                    MAX_SF
                }
            } else {
                2.0 / (qb + (qb * qb + 4.0 * qa).sqrt())
            };
            let srev = if sm >= sut {
                f64::INFINITY
            } else {
                sa / (1.0 - qa)
            };
            (sf, srev)
        }
    };

    let sf_clamped = sf.clamp(0.0, MAX_SF);
    if !sigma_rev.is_finite() || sigma_rev >= sut {
        return (sf_clamped, 1.0, false);
    }
    if sigma_rev <= se {
        return (sf_clamped, INFINITE_CYCLES_CAP, true);
    }
    let n = (sigma_rev / a).powf(1.0 / b);
    if !n.is_finite() || n >= n_endurance {
        (sf_clamped, INFINITE_CYCLES_CAP, true)
    } else {
        (sf_clamped, n.clamp(1.0, n_endurance), false)
    }
}

/// Evaluate S-N fatigue life from per-element Voigt stresses (MPa).
pub fn evaluate_fatigue(
    mesh: &TetMesh,
    element_stresses: &[[f64; 6]],
    cfg: &FatigueConfig,
) -> Result<FatigueResult, FeaError> {
    if element_stresses.len() != mesh.tets.len() || element_stresses.is_empty() {
        return Err(FeaError::Input(
            "element_stresses length must match mesh tetrahedra count".into(),
        ));
    }
    if !(cfg.ultimate_mpa.is_finite() && cfg.ultimate_mpa > 0.0) {
        return Err(FeaError::Material(
            "ultimate_mpa must be positive".into(),
        ));
    }
    if !(cfg.yield_mpa.is_finite() && cfg.yield_mpa > 0.0) {
        return Err(FeaError::Material("yield_mpa must be positive".into()));
    }
    if !(cfg.load_ratio_r.is_finite() && cfg.load_ratio_r >= -10.0 && cfg.load_ratio_r < 1.0) {
        return Err(FeaError::Input(format!(
            "load_ratio_r must be < 1.0, got {}",
            cfg.load_ratio_r
        )));
    }
    if !(cfg.kt.is_finite() && cfg.kt > 0.0) {
        return Err(FeaError::Input("kt must be positive".into()));
    }
    for (name, v) in [
        ("k_surface", cfg.k_surface),
        ("k_size", cfg.k_size),
        ("k_reliability", cfg.k_reliability),
    ] {
        if !(v.is_finite() && v > 0.0 && v <= 1.0) {
            return Err(FeaError::Input(format!(
                "{name} must be in (0, 1], got {v}"
            )));
        }
    }
    if !(cfg.n_endurance.is_finite() && cfg.n_endurance > 1000.0) {
        return Err(FeaError::Input("n_endurance must be > 1000".into()));
    }
    if !(cfg.f_1000.is_finite() && cfg.f_1000 > 0.0 && cfg.f_1000 <= 1.0) {
        return Err(FeaError::Input("f_1000 must be in (0, 1]".into()));
    }

    let se_prime = cfg
        .endurance_mpa
        .unwrap_or_else(|| (0.5 * cfg.ultimate_mpa).min(700.0));
    if !(se_prime.is_finite() && se_prime > 0.0) {
        return Err(FeaError::Material("endurance_mpa must be positive".into()));
    }
    let se = se_prime * cfg.k_surface * cfg.k_size * cfg.k_reliability;
    let s1000 = (cfg.f_1000 * cfg.ultimate_mpa).max(se * 1.01);

    // Basquin S_f(N) = a * N^b passing through (1e3, s1000) and (N_e, se).
    let b = (se / s1000).log10() / (cfg.n_endurance / 1000.0).log10();
    let a = s1000 / 1000.0_f64.powf(b);

    let r = cfg.load_ratio_r;
    let mut min_sf = MAX_SF;
    let mut min_cycles = INFINITE_CYCLES_CAP;
    let mut all_infinite = true;
    let mut crit_el = 0usize;
    let mut max_stress = 0.0f64;
    let mut max_sa = 0.0f64;
    let mut max_sm = 0.0f64;
    let mut inf_count = 0usize;

    let mut element_log10_cycles = Vec::with_capacity(element_stresses.len());
    let mut element_sf = Vec::with_capacity(element_stresses.len());

    let bp = BasquinParams {
        se,
        sut: cfg.ultimate_mpa,
        sy: cfg.yield_mpa,
        a,
        b,
        n_endurance: cfg.n_endurance,
        criterion: cfg.criterion,
    };

    for (t, s) in element_stresses.iter().enumerate() {
        let smax = cfg.kt * von_mises(s);
        let smin = r * smax;
        let sa = 0.5 * (smax - smin);
        let sm = 0.5 * (smax + smin);
        if smax > max_stress {
            max_stress = smax;
            max_sa = sa;
            max_sm = sm;
        }
        let (sf, cycles, is_inf) = eval_point(sa, sm, &bp);
        if is_inf {
            inf_count += 1;
        } else {
            all_infinite = false;
        }
        if sf < min_sf || (sf == min_sf && cycles < min_cycles) {
            min_sf = sf;
            min_cycles = cycles;
            crit_el = t;
        }
        element_log10_cycles.push(cycles.max(1.0).log10());
        element_sf.push(sf);
    }

    let infinite_life_pct = (inf_count as f64 / element_stresses.len() as f64) * 100.0;

    Ok(FatigueResult {
        criterion: cfg.criterion,
        load_ratio_r: r,
        kt: cfg.kt,
        ultimate_mpa: cfg.ultimate_mpa,
        yield_mpa: cfg.yield_mpa,
        modified_endurance_mpa: se,
        basquin_a: a,
        basquin_b: b,
        min_cycles,
        min_log10_cycles: min_cycles.max(1.0).log10(),
        infinite_life: all_infinite,
        min_fatigue_sf: min_sf,
        critical_element: crit_el,
        critical_location_mm: mesh.centroid(crit_el),
        max_stress_mpa: max_stress,
        max_alternating_mpa: max_sa,
        max_mean_mpa: max_sm,
        infinite_life_pct,
        element_log10_cycles,
        element_sf,
    })
}

/// Run static linear FEA on `mesh` and evaluate S-N fatigue in one call.
pub fn run_fatigue(
    mesh: &TetMesh,
    study: &Study,
    cfg: &FatigueConfig,
    o: &SolveOptions,
) -> Result<(solve::Solution, FatigueResult), FeaError> {
    let sol = solve::solve(mesh, study, o)?;
    let fat = evaluate_fatigue(mesh, &sol.material_stress, cfg)?;
    Ok((sol, fat))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{build, MeshOptions};
    use crate::shapes::BoxDomain;

    #[test]
    fn goodman_and_basquin_match_hand_calculation() {
        let dom = BoxDomain::new([10.0, 10.0, 10.0]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 10.0,
                ..Default::default()
            },
        )
        .unwrap();

        // Steel: Sut = 600 MPa, Sy = 450 MPa, Se' = 300 MPa, k_surface = 0.8 -> Se = 240 MPa.
        // Basquin: f = 0.9 -> S_1000 = 540 MPa, N_e = 1e6 -> b = log10(240/540)/3, a = 540 / 1000^b.
        // Applied uniaxial stress = 300 MPa, R = 0 (pulsating), Kt = 1.2 -> smax = 360 MPa.
        // sigma_a = 180 MPa, sigma_m = 180 MPa.
        // Goodman SF = 1 / (180/240 + 180/600) = 1 / (0.75 + 0.30) = 1 / 1.05 = 0.95238095...
        // Equivalent reversed stress = 180 / (1 - 180/600) = 180 / 0.7 = 257.142857... MPa.
        // N = (sigma_rev / a)^(1/b).
        let cfg = FatigueConfig {
            ultimate_mpa: 600.0,
            yield_mpa: 450.0,
            endurance_mpa: Some(300.0),
            criterion: MeanStressCriterion::Goodman,
            load_ratio_r: 0.0,
            kt: 1.2,
            k_surface: 0.8,
            k_size: 1.0,
            k_reliability: 1.0,
            n_endurance: 1e6,
            f_1000: 0.9,
        };
        let stresses = vec![[300.0, 0.0, 0.0, 0.0, 0.0, 0.0]; mesh.tets.len()];
        let res = evaluate_fatigue(&mesh, &stresses, &cfg).unwrap();

        let expected_se = 240.0;
        let expected_sf = 1.0 / (180.0 / 240.0 + 180.0 / 600.0);
        let expected_b = (240.0_f64 / 540.0).log10() / 3.0;
        let expected_a = 540.0 / 1000.0_f64.powf(expected_b);
        let expected_srev = 180.0 / (1.0 - 180.0 / 600.0);
        let expected_n = (expected_srev / expected_a).powf(1.0 / expected_b);

        assert!((res.modified_endurance_mpa - expected_se).abs() < 1e-12);
        assert!((res.min_fatigue_sf - expected_sf).abs() < 1e-12);
        assert!((res.min_cycles - expected_n).abs() / expected_n < 1e-12);
        assert!(!res.infinite_life);
        assert_eq!(res.infinite_life_pct, 0.0);

        // Gerber is less conservative than Goodman, Soderberg is more conservative than Goodman.
        let mut gerber_cfg = cfg.clone();
        gerber_cfg.criterion = MeanStressCriterion::Gerber;
        let g = evaluate_fatigue(&mesh, &stresses, &gerber_cfg).unwrap();

        let mut soder_cfg = cfg;
        soder_cfg.criterion = MeanStressCriterion::Soderberg;
        let s = evaluate_fatigue(&mesh, &stresses, &soder_cfg).unwrap();

        assert!(s.min_fatigue_sf < res.min_fatigue_sf);
        assert!(res.min_fatigue_sf < g.min_fatigue_sf);
    }
}
