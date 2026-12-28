//! Nonlinear elasto-plastic bilinear yielding (secant-modulus J2 von Mises)
//! and drop-impact shock analysis on 4-node tetrahedral meshes.
//!
//! Units: mm, N, MPa (N/mm²), tonnes/mm³, mm/s² (`G0 = 9806.65 mm/s²`).

use crate::elastic::{element_stiffness, gradients, mul6, strain, von_mises, Elastic};
use crate::linalg::{self, add, dot, norm, scale, unit, Csr, SolveFail, V3};
use crate::material::solid_fraction;
use crate::mesh::TetMesh;
use crate::solve::{self, Fixture, Load, SolveOptions, Solver, Study};
use crate::{FeaError, G0};
use serde::{Deserialize, Serialize};
use std::time::Instant;

const DIRECT_MAX_DOFS: usize = 6_000;
const DIRECT_MAX_ENVELOPE: usize = 6_000_000;

/// Configuration for incremental secant-modulus J2 bilinear elasto-plastic FEA.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NonlinearConfig {
    /// Yield stress `σ_y`, MPa (default: study material's `yield_xy_mpa`).
    pub yield_mpa: Option<f64>,
    /// Post-yield tangent modulus `E_t`, MPa (default: `0.05 * E`).
    pub tangent_modulus_mpa: Option<f64>,
    /// Number of incremental load steps (default 5, clamped 1..=20).
    #[serde(default = "default_n_steps")]
    pub n_steps: usize,
    /// Maximum secant iterations per load step (default 15, clamped 1..=50).
    #[serde(default = "default_max_iter")]
    pub max_iter_per_step: usize,
    /// Convergence tolerance on relative secant-modulus change (default 1e-3).
    #[serde(default = "default_tol")]
    pub tol: f64,
}

fn default_n_steps() -> usize {
    5
}
fn default_max_iter() -> usize {
    15
}
fn default_tol() -> f64 {
    1e-3
}

impl Default for NonlinearConfig {
    fn default() -> Self {
        NonlinearConfig {
            yield_mpa: None,
            tangent_modulus_mpa: None,
            n_steps: default_n_steps(),
            max_iter_per_step: default_max_iter(),
            tol: default_tol(),
        }
    }
}

/// Summary of one incremental load step.
#[derive(Debug, Clone, Serialize)]
pub struct LoadStepSummary {
    pub step: usize,
    pub load_factor: f64,
    pub iterations: usize,
    pub converged: bool,
    pub max_displacement_mm: f64,
    pub max_von_mises_mpa: f64,
    pub peak_plastic_strain: f64,
    pub yielded_volume_pct: f64,
}

/// Elasto-plastic nonlinear structural analysis result.
#[derive(Debug, Clone, Serialize)]
pub struct NonlinearResult {
    pub yield_mpa: f64,
    pub elastic_modulus_mpa: f64,
    pub tangent_modulus_mpa: f64,
    pub max_von_mises_mpa: f64,
    pub max_displacement_mm: f64,
    pub peak_plastic_strain: f64,
    pub yielded_elements: usize,
    pub total_elements: usize,
    pub yielded_volume_pct: f64,
    /// Ratio `yield_mpa / max_von_mises_mpa` (capped at 100.0; `< 1.0` indicates yielding occurred).
    pub yield_safety_factor: f64,
    pub critical_location_mm: V3,
    pub converged: bool,
    pub total_iterations: usize,
    pub steps: Vec<LoadStepSummary>,
    pub ms: f64,
    #[serde(skip_serializing)]
    pub disp: Vec<V3>,
    #[serde(skip_serializing)]
    pub element_plastic_strain: Vec<f64>,
    #[serde(skip_serializing)]
    pub element_von_mises_mpa: Vec<f64>,
}

fn solve_spd(k: &Csr, rhs: &[f64], o: &SolveOptions) -> Result<Vec<f64>, FeaError> {
    let direct = match o.solver {
        Solver::Cholesky => true,
        Solver::Cg => false,
        Solver::Auto => k.n <= DIRECT_MAX_DOFS,
    };
    let map_err = |e: SolveFail| match e {
        SolveFail::NotPositiveDefinite => FeaError::NotPositiveDefinite,
        SolveFail::NotConverged {
            iterations,
            residual,
            timed_out,
        } => FeaError::NotConverged {
            iterations,
            residual,
            timed_out,
        },
    };
    if direct {
        let kadj: Vec<Vec<u32>> = (0..k.n)
            .map(|i| k.cols[k.row_ptr[i]..k.row_ptr[i + 1]].to_vec())
            .collect();
        let perm = linalg::rcm(&kadj);
        if o.solver == Solver::Cholesky || linalg::envelope_size(k, &perm) <= DIRECT_MAX_ENVELOPE {
            return linalg::skyline_cholesky(k, rhs, &perm)
                .map(|(x, _)| x)
                .map_err(map_err);
        }
    }
    linalg::pcg(k, rhs, o.tol.max(1e-8), o.max_iter, o.deadline, o.threads)
        .map(|(x, _)| x)
        .map_err(map_err)
}

/// Assemble the full external load vector `f` (size `nn * 3`) matching `solve.rs`.
fn assemble_loads(
    mesh: &TetMesh,
    study: &Study,
    geo: &[([V3; 4], f64)],
    solid: Option<&[f64]>,
) -> Result<Vec<f64>, FeaError> {
    let nn = mesh.nodes.len();
    let el_size = mesh.report.element_size.iter().product::<f64>().cbrt();
    let el_size_r = (el_size * 100.0).round() / 100.0;
    let rho = study.material.density_g_cm3.value * 1e-9;
    let mut f = vec![0.0; nn * 3];

    for load in &study.loads {
        match load {
            Load::Force {
                label,
                faces,
                force,
            } => {
                let tris: Vec<_> = mesh
                    .boundary
                    .iter()
                    .filter(|b| faces.contains(&b.face))
                    .collect();
                let area: f64 = tris.iter().map(|b| norm(b.area)).sum();
                if tris.is_empty() || area <= 0.0 {
                    return Err(FeaError::EmptyFace {
                        what: format!("load `{label}`"),
                        face: faces.first().copied().unwrap_or(0),
                        element_size: el_size_r,
                    });
                }
                for b in &tris {
                    let share = norm(b.area) / area / 3.0;
                    for &v in &b.nodes {
                        for d in 0..3 {
                            f[v as usize * 3 + d] += force[d] * share;
                        }
                    }
                }
            }
            Load::Pressure { label, faces, mpa } => {
                let tris: Vec<_> = mesh
                    .boundary
                    .iter()
                    .filter(|b| faces.contains(&b.face))
                    .collect();
                if tris.is_empty() {
                    return Err(FeaError::EmptyFace {
                        what: format!("pressure `{label}`"),
                        face: faces.first().copied().unwrap_or(0),
                        element_size: el_size_r,
                    });
                }
                for b in &tris {
                    let fv = scale(b.area, -mpa);
                    for &v in &b.nodes {
                        for d in 0..3 {
                            f[v as usize * 3 + d] += fv[d] / 3.0;
                        }
                    }
                }
            }
            Load::Gravity { accel, .. } | Load::Acceleration { accel, .. } => {
                let b = match load {
                    Load::Gravity { .. } => *accel,
                    _ => scale(*accel, -1.0),
                };
                for (t, tet) in mesh.tets.iter().enumerate() {
                    let s = solid.map_or(1.0, |s| s[t]);
                    let w = rho * s * geo[t].1;
                    for &v in tet {
                        for d in 0..3 {
                            f[v as usize * 3 + d] += w * b[d] / 4.0;
                        }
                    }
                }
            }
        }
    }
    if f.iter().all(|&x| x == 0.0) {
        return Err(FeaError::NoLoad);
    }
    Ok(f)
}

/// Run incremental secant-modulus J2 bilinear elasto-plastic FEA.
pub fn solve_nonlinear(
    mesh: &TetMesh,
    study: &Study,
    cfg: &NonlinearConfig,
    o: &SolveOptions,
) -> Result<NonlinearResult, FeaError> {
    let t0 = Instant::now();
    if study.fixtures.is_empty() {
        return Err(FeaError::NoFixture);
    }
    if study.loads.is_empty() {
        return Err(FeaError::NoLoad);
    }
    let e0 = study.material.e_xy_mpa.value;
    let nu0 = study.material.poisson_xy.value;
    let yield_mpa = cfg.yield_mpa.unwrap_or(study.material.yield_xy_mpa.value);
    let e_t = cfg.tangent_modulus_mpa.unwrap_or(0.05 * e0);
    if !(yield_mpa > 0.0 && yield_mpa.is_finite()) {
        return Err(FeaError::Material("yield_mpa must be positive".into()));
    }
    if !(e_t > 0.0 && e_t < e0 && e_t.is_finite()) {
        return Err(FeaError::Material(format!(
            "tangent_modulus_mpa ({e_t}) must be in (0, E={e0})"
        )));
    }
    let eps_y = yield_mpa / e0;
    let n_steps = cfg.n_steps.clamp(1, 20);
    let max_iter = cfg.max_iter_per_step.clamp(1, 50);
    let tol = cfg.tol.clamp(1e-6, 0.1);

    let nn = mesh.nodes.len();
    let ndof = nn * 3;
    let ntets = mesh.tets.len();
    let el_size = mesh.report.element_size.iter().product::<f64>().cbrt();
    let el_size_r = (el_size * 100.0).round() / 100.0;

    // Fixtures
    let mut fixed = vec![false; ndof];
    for fx in &study.fixtures {
        let mut hit = 0usize;
        for f in &mesh.boundary {
            if fx.faces.contains(&f.face) {
                hit += 1;
                for &v in &f.nodes {
                    for d in 0..3 {
                        if fx.dofs[d] {
                            fixed[v as usize * 3 + d] = true;
                        }
                    }
                }
            }
        }
        if hit == 0 {
            return Err(FeaError::EmptyFace {
                what: format!("fixture `{}`", fx.label),
                face: fx.faces.first().copied().unwrap_or(0),
                element_size: el_size_r,
            });
        }
    }

    let mut eq = vec![u32::MAX; ndof];
    let mut nfree = 0u32;
    for (i, e) in eq.iter_mut().enumerate() {
        if !fixed[i] {
            *e = nfree;
            nfree += 1;
        }
    }
    let nfree = nfree as usize;

    let mut geo = Vec::with_capacity(ntets);
    let mut total_vol = 0.0;
    for tet in &mesh.tets {
        let p = tet.map(|v| mesh.nodes[v as usize]);
        let g = gradients(p).ok_or(FeaError::NotPositiveDefinite)?;
        total_vol += g.1;
        geo.push(g);
    }
    let solid: Option<Vec<f64>> = match (&study.infill, &mesh.depth) {
        (Some(m), Some(d)) => Some(d.iter().map(|&x| solid_fraction(m, x, el_size)).collect()),
        _ => None,
    };

    let f_full = assemble_loads(mesh, study, &geo, solid.as_deref())?;
    let rhs_full: Vec<f64> = (0..ndof)
        .filter(|&i| eq[i] != u32::MAX)
        .map(|i| f_full[i])
        .collect();

    // Build CSR sparsity pattern once; values are refreshed on each secant iteration.
    let mut adj: Vec<Vec<u32>> = vec![Vec::new(); nn];
    for tet in &mesh.tets {
        for &a in tet {
            for &b in tet {
                adj[a as usize].push(b);
            }
        }
    }
    for a in adj.iter_mut() {
        a.sort_unstable();
        a.dedup();
    }
    let mut rows: Vec<Vec<u32>> = Vec::with_capacity(nfree);
    for node in 0..nn {
        for d in 0..3 {
            if eq[node * 3 + d] == u32::MAX {
                continue;
            }
            let mut r = Vec::with_capacity(adj[node].len() * 3);
            for &j in &adj[node] {
                for e in 0..3 {
                    let q = eq[j as usize * 3 + e];
                    if q != u32::MAX {
                        r.push(q);
                    }
                }
            }
            rows.push(r);
        }
    }
    let mut k_mat = Csr::from_pattern(rows);

    let mut e_eff = vec![e0; ntets];
    let mut nu_eff = vec![nu0; ntets];
    let mut disp = vec![[0.0; 3]; nn];
    let mut elem_vm = vec![0.0; ntets];
    let mut elem_ep = vec![0.0; ntets];
    let mut steps_out = Vec::with_capacity(n_steps);
    let mut total_iters = 0usize;
    let mut all_converged = true;

    for step in 1..=n_steps {
        let alpha = step as f64 / n_steps as f64;
        let rhs: Vec<f64> = rhs_full.iter().map(|&x| x * alpha).collect();
        let mut step_converged = false;
        let mut step_iters = 0usize;

        for it in 1..=max_iter {
            step_iters = it;
            total_iters += 1;

            // Re-assemble global K using current element secant moduli.
            k_mat.vals.fill(0.0);
            for (t, tet) in mesh.tets.iter().enumerate() {
                let (g, vol) = &geo[t];
                let sf = solid.as_ref().map_or(1.0, |s| s[t]);
                let c = Elastic::isotropic(e_eff[t] * sf, nu_eff[t])
                    .stiffness([0.0, 0.0, 1.0])
                    .ok_or(FeaError::NotPositiveDefinite)?;
                let ke = element_stiffness(g, *vol, &c);
                for a in 0..4 {
                    for da in 0..3 {
                        let r = eq[tet[a] as usize * 3 + da];
                        if r == u32::MAX {
                            continue;
                        }
                        for b in 0..4 {
                            for db in 0..3 {
                                let col = eq[tet[b] as usize * 3 + db];
                                if col == u32::MAX {
                                    continue;
                                }
                                let p = k_mat.pos(r as usize, col).expect("pattern holds coupling");
                                k_mat.vals[p] += ke[a * 3 + da][b * 3 + db];
                            }
                        }
                    }
                }
            }

            let x = solve_spd(&k_mat, &rhs, o)?;
            for i in 0..ndof {
                if eq[i] != u32::MAX {
                    disp[i / 3][i % 3] = x[eq[i] as usize];
                }
            }

            // Evaluate element equivalent stress/strain and update bilinear secant moduli.
            let mut max_rel_change = 0.0f64;
            for (t, tet) in mesh.tets.iter().enumerate() {
                let (g, _) = &geo[t];
                let u = tet.map(|v| disp[v as usize]);
                let eps = strain(g, &u);
                let c_mat = Elastic::isotropic(e_eff[t], nu_eff[t])
                    .stiffness([0.0, 0.0, 1.0])
                    .ok_or(FeaError::NotPositiveDefinite)?;
                let sig = mul6(&c_mat, &eps);
                let vm = von_mises(&sig);
                let eps_eq = vm / e_eff[t];

                let (e_new, ep_new, vm_curve) = if eps_eq > eps_y {
                    let sig_curve = yield_mpa + e_t * (eps_eq - eps_y);
                    let e_sec = (sig_curve / eps_eq).clamp(e_t, e0);
                    let ep = (eps_eq - sig_curve / e0).max(0.0);
                    (e_sec, ep, sig_curve)
                } else {
                    (e0, 0.0, vm)
                };

                let rel = (e_new - e_eff[t]).abs() / e0;
                max_rel_change = max_rel_change.max(rel);

                // Mild relaxation for smooth convergence.
                let e_upd = 0.75 * e_new + 0.25 * e_eff[t];
                e_eff[t] = e_upd;
                nu_eff[t] = (0.5 - (0.5 - nu0) * (e_upd / e0)).clamp(nu0, 0.46);
                elem_vm[t] = vm_curve;
                elem_ep[t] = ep_new;
            }

            if max_rel_change < tol {
                step_converged = true;
                break;
            }
        }
        if !step_converged {
            all_converged = false;
        }

        let max_d = disp.iter().map(|d| norm(*d)).fold(0.0f64, f64::max);
        let max_vm = elem_vm.iter().copied().fold(0.0f64, f64::max);
        let peak_ep = elem_ep.iter().copied().fold(0.0f64, f64::max);
        let y_vol: f64 = elem_ep
            .iter()
            .enumerate()
            .filter(|(_, &ep)| ep > 1e-9)
            .map(|(t, _)| geo[t].1)
            .sum();
        let y_pct = if total_vol > 0.0 {
            (y_vol / total_vol) * 100.0
        } else {
            0.0
        };

        steps_out.push(LoadStepSummary {
            step,
            load_factor: alpha,
            iterations: step_iters,
            converged: step_converged,
            max_displacement_mm: max_d,
            max_von_mises_mpa: max_vm,
            peak_plastic_strain: peak_ep,
            yielded_volume_pct: y_pct,
        });
    }

    let mut max_vm = 0.0f64;
    let mut crit_el = 0usize;
    let mut peak_ep = 0.0f64;
    let mut yielded_elements = 0usize;
    let mut yielded_vol = 0.0f64;
    for t in 0..ntets {
        if elem_vm[t] > max_vm {
            max_vm = elem_vm[t];
            crit_el = t;
        }
        if elem_ep[t] > peak_ep {
            peak_ep = elem_ep[t];
        }
        if elem_ep[t] > 1e-9 {
            yielded_elements += 1;
            yielded_vol += geo[t].1;
        }
    }
    let max_disp = disp.iter().map(|d| norm(*d)).fold(0.0f64, f64::max);
    let yielded_volume_pct = if total_vol > 0.0 {
        (yielded_vol / total_vol) * 100.0
    } else {
        0.0
    };
    let yield_sf = if max_vm > 1e-12 {
        (yield_mpa / max_vm).min(100.0)
    } else {
        100.0
    };

    Ok(NonlinearResult {
        yield_mpa,
        elastic_modulus_mpa: e0,
        tangent_modulus_mpa: e_t,
        max_von_mises_mpa: max_vm,
        max_displacement_mm: max_disp,
        peak_plastic_strain: peak_ep,
        yielded_elements,
        total_elements: ntets,
        yielded_volume_pct,
        yield_safety_factor: yield_sf,
        critical_location_mm: mesh.centroid(crit_el),
        converged: all_converged,
        total_iterations: total_iters,
        steps: steps_out,
        ms: t0.elapsed().as_secs_f64() * 1e3,
        disp,
        element_plastic_strain: elem_ep,
        element_von_mises_mpa: elem_vm,
    })
}

// ---------------------------------------------------------------- drop-impact shock

/// Configuration for half-sine drop-impact shock simulation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DropImpactConfig {
    /// Drop height above rigid impact surface, mm (e.g. `1000.0` for 1 m drop).
    pub drop_height_mm: f64,
    /// Direction of fall/impact (unit vector; default `[0, 0, -1]`).
    #[serde(default = "default_drop_dir")]
    pub impact_direction: V3,
    /// Half-sine shock pulse duration, ms (default `2.0` ms if `contact_stiffness_n_per_mm` is absent).
    pub impact_duration_ms: Option<f64>,
    /// Optional contact stiffness, N/mm; derives `dt = π * sqrt(m / k_contact)` when `impact_duration_ms` is absent.
    pub contact_stiffness_n_per_mm: Option<f64>,
    /// Run elasto-plastic check if peak linear stress exceeds yield (default true).
    #[serde(default = "default_true")]
    pub run_plastic_check: bool,
    /// Post-yield tangent modulus ratio `E_t / E` for plastic check (default 0.05).
    #[serde(default = "default_et_ratio")]
    pub tangent_modulus_ratio: f64,
}

fn default_drop_dir() -> V3 {
    [0.0, 0.0, -1.0]
}
fn default_true() -> bool {
    true
}
fn default_et_ratio() -> f64 {
    0.05
}

/// Result of a drop-impact shock analysis.
#[derive(Debug, Clone, Serialize)]
pub struct DropImpactResult {
    pub drop_height_mm: f64,
    pub impact_direction: V3,
    pub impact_velocity_m_s: f64,
    pub impact_duration_ms: f64,
    pub peak_deceleration_g: f64,
    pub peak_deceleration_m_s2: f64,
    pub part_mass_kg: f64,
    pub max_von_mises_mpa: f64,
    pub max_displacement_mm: f64,
    pub yield_mpa: f64,
    pub safety_factor: f64,
    pub yielded: bool,
    pub peak_plastic_strain: f64,
    pub yielded_volume_pct: f64,
    pub critical_location_mm: V3,
    pub auto_impact_face_fixture: bool,
    pub verdict: String,
    pub ms: f64,
}

/// Find the B-rep face(s) on the extreme leading side in `impact_dir` to act as
/// the ground contact support when the user did not supply explicit fixtures.
fn detect_impact_faces(mesh: &TetMesh, impact_dir: V3) -> Vec<u32> {
    let mut max_proj = f64::NEG_INFINITY;
    for p in &mesh.nodes {
        max_proj = max_proj.max(dot(*p, impact_dir));
    }
    let h = mesh.report.element_size.iter().product::<f64>().cbrt();
    let tol = (0.75 * h).max(0.5);
    let mut faces = Vec::new();
    for f in &mesh.boundary {
        if f.face == u32::MAX {
            continue;
        }
        let c = scale(
            add(
                add(mesh.nodes[f.nodes[0] as usize], mesh.nodes[f.nodes[1] as usize]),
                mesh.nodes[f.nodes[2] as usize],
            ),
            1.0 / 3.0,
        );
        if dot(c, impact_dir) >= max_proj - tol && !faces.contains(&f.face) {
            faces.push(f.face);
        }
    }
    faces
}

/// Run drop-impact shock analysis on `mesh`.
pub fn solve_drop_impact(
    mesh: &TetMesh,
    base_study: &Study,
    cfg: &DropImpactConfig,
    o: &SolveOptions,
) -> Result<DropImpactResult, FeaError> {
    let t0 = Instant::now();
    if !(cfg.drop_height_mm.is_finite() && cfg.drop_height_mm > 0.0) {
        return Err(FeaError::Input("drop_height_mm must be positive".into()));
    }
    let dir = unit(cfg.impact_direction)
        .ok_or_else(|| FeaError::Input("impact_direction must be non-zero".into()))?;

    let rho = base_study.material.density_g_cm3.value * 1e-9; // t/mm³
    let total_vol = mesh.report.mesh_volume;
    let mass_tonnes = rho * total_vol;

    let dt_ms = if let Some(dt) = cfg.impact_duration_ms {
        if !(dt.is_finite() && dt > 0.0) {
            return Err(FeaError::Input("impact_duration_ms must be positive".into()));
        }
        dt
    } else if let Some(k_c) = cfg.contact_stiffness_n_per_mm {
        if !(k_c.is_finite() && k_c > 0.0) {
            return Err(FeaError::Input(
                "contact_stiffness_n_per_mm must be positive".into(),
            ));
        }
        // dt = pi * sqrt(m / k), with m in tonnes and k in N/mm -> seconds.
        std::f64::consts::PI * (mass_tonnes / k_c).sqrt() * 1000.0
    } else {
        2.0
    };

    // Impact velocity v = sqrt(2 * g * h) (mm/s).
    let v_mm_s = (2.0 * G0 * cfg.drop_height_mm).sqrt();
    let v_m_s = v_mm_s / 1000.0;
    let dt_s = dt_ms / 1000.0;

    // Half-sine shock pulse: integral_0^dt a_peak sin(pi t / dt) dt = v => a_peak = pi * v / (2 * dt).
    let a_peak_mm_s2 = std::f64::consts::PI * v_mm_s / (2.0 * dt_s);
    let peak_g = a_peak_mm_s2 / G0;
    let peak_m_s2 = a_peak_mm_s2 / 1000.0;

    let mut study = base_study.clone();
    let auto_fixture = study.fixtures.is_empty();
    if auto_fixture {
        let faces = detect_impact_faces(mesh, dir);
        if faces.is_empty() {
            return Err(FeaError::NoFixture);
        }
        study.fixtures.push(Fixture {
            label: "Impact contact face".into(),
            faces,
            dofs: [true; 3],
        });
    }
    // Equivalent inertia load acts along the impact direction (pushes mass into the impact stop).
    study.loads = vec![Load::Gravity {
        label: "Drop impact shock inertia".into(),
        accel: scale(dir, a_peak_mm_s2),
    }];

    let lin_sol = solve::solve(mesh, &study, o)?;
    let mut max_vm = 0.0f64;
    let mut crit_el = 0usize;
    for (t, s) in lin_sol.material_stress.iter().enumerate() {
        let vm = von_mises(s);
        if vm > max_vm {
            max_vm = vm;
            crit_el = t;
        }
    }
    let mut max_disp = lin_sol.disp.iter().map(|d| norm(*d)).fold(0.0f64, f64::max);
    let yield_mpa = study.material.yield_xy_mpa.value;
    let mut crit_loc = mesh.centroid(crit_el);
    let mut peak_ep = 0.0;
    let mut yielded_vol_pct = 0.0;
    let yielded = max_vm > yield_mpa;

    if yielded && cfg.run_plastic_check {
        let e0 = study.material.e_xy_mpa.value;
        let nl_cfg = NonlinearConfig {
            yield_mpa: Some(yield_mpa),
            tangent_modulus_mpa: Some((e0 * cfg.tangent_modulus_ratio.clamp(0.005, 0.5)).min(e0 * 0.9)),
            n_steps: 4,
            max_iter_per_step: 10,
            tol: 2e-3,
        };
        if let Ok(nl) = solve_nonlinear(mesh, &study, &nl_cfg, o) {
            max_vm = nl.max_von_mises_mpa;
            max_disp = nl.max_displacement_mm;
            peak_ep = nl.peak_plastic_strain;
            yielded_vol_pct = nl.yielded_volume_pct;
            crit_loc = nl.critical_location_mm;
        }
    }

    let sf = if max_vm > 1e-12 {
        (yield_mpa / max_vm).min(100.0)
    } else {
        100.0
    };
    let verdict = if !yielded && sf >= 1.5 {
        format!(
            "PASS: survives {:.0} mm drop ({:.1} G peak) elastically with safety factor {:.2}",
            cfg.drop_height_mm, peak_g, sf
        )
    } else if !yielded {
        format!(
            "MARGINAL: survives {:.0} mm drop ({:.1} G peak) elastically, low safety factor {:.2}",
            cfg.drop_height_mm, peak_g, sf
        )
    } else {
        format!(
            "YIELDED: {:.0} mm drop ({:.1} G peak) exceeds yield ({:.1} MPa), peak plastic strain {:.4} ({:.1}% volume yielded)",
            cfg.drop_height_mm, peak_g, yield_mpa, peak_ep, yielded_vol_pct
        )
    };

    Ok(DropImpactResult {
        drop_height_mm: cfg.drop_height_mm,
        impact_direction: dir,
        impact_velocity_m_s: v_m_s,
        impact_duration_ms: dt_ms,
        peak_deceleration_g: peak_g,
        peak_deceleration_m_s2: peak_m_s2,
        part_mass_kg: mass_tonnes * 1000.0,
        max_von_mises_mpa: max_vm,
        max_displacement_mm: max_disp,
        yield_mpa,
        safety_factor: sf,
        yielded,
        peak_plastic_strain: peak_ep,
        yielded_volume_pct: yielded_vol_pct,
        critical_location_mm: crit_loc,
        auto_impact_face_fixture: auto_fixture,
        verdict,
        ms: t0.elapsed().as_secs_f64() * 1e3,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material::{self, Overrides};
    use crate::mesh::{build, MeshOptions};
    use crate::shapes::{BoxDomain, NEG_X, POS_X};

    #[test]
    fn elasto_plastic_bar_yields_above_yield_and_stays_elastic_below() {
        // 40 × 10 × 10 mm bar (cross-section 100 mm²). Al6061 yield = 276 MPa.
        let dom = BoxDomain::new([40.0, 10.0, 10.0]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 10.0,
                ..Default::default()
            },
        )
        .unwrap();
        let mat = material::resolve("al6061", &Overrides::default()).unwrap();

        // Elastic case: 10,000 N -> 100 MPa < 276 MPa.
        let study_el = Study {
            material: mat.clone(),
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![Fixture {
                label: "Fixed".into(),
                faces: vec![NEG_X],
                dofs: [true; 3],
            }],
            loads: vec![Load::Force {
                label: "Tension".into(),
                faces: vec![POS_X],
                force: [10_000.0, 0.0, 0.0],
            }],
        };
        let res_el = solve_nonlinear(
            &mesh,
            &study_el,
            &NonlinearConfig::default(),
            &SolveOptions::default(),
        )
        .unwrap();
        assert_eq!(res_el.peak_plastic_strain, 0.0);
        assert_eq!(res_el.yielded_elements, 0);

        // Plastic case: 40,000 N -> nominal 400 MPa > 276 MPa yield!
        let mut study_pl = study_el;
        study_pl.loads = vec![Load::Force {
            label: "Heavy Tension".into(),
            faces: vec![POS_X],
            force: [40_000.0, 0.0, 0.0],
        }];
        let res_pl = solve_nonlinear(
            &mesh,
            &study_pl,
            &NonlinearConfig {
                tangent_modulus_mpa: Some(6890.0), // 10% E
                n_steps: 5,
                max_iter_per_step: 20,
                tol: 1e-3,
                ..Default::default()
            },
            &SolveOptions::default(),
        )
        .unwrap();
        assert!(
            res_pl.peak_plastic_strain > 0.0,
            "expected positive plastic strain above yield"
        );
        assert!(
            res_pl.yielded_volume_pct > 50.0,
            "expected majority of bar yielded, got {}%",
            res_pl.yielded_volume_pct
        );
        // Plastic displacement must exceed linear elastic displacement (which would be 400/68900 * 40 ≈ 0.232 mm).
        assert!(res_pl.max_displacement_mm > 0.25);
    }

    #[test]
    fn drop_impact_peak_g_scales_with_sqrt_height() {
        let dom = BoxDomain::new([30.0, 30.0, 30.0]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 10.0,
                ..Default::default()
            },
        )
        .unwrap();
        let mat = material::resolve("al6061", &Overrides::default()).unwrap();
        let study = Study {
            material: mat,
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![], // auto-detect bottom impact face!
            loads: vec![],
        };

        let r1 = solve_drop_impact(
            &mesh,
            &study,
            &DropImpactConfig {
                drop_height_mm: 250.0,
                impact_direction: [0.0, 0.0, -1.0],
                impact_duration_ms: Some(2.0),
                contact_stiffness_n_per_mm: None,
                run_plastic_check: false,
                tangent_modulus_ratio: 0.05,
            },
            &SolveOptions::default(),
        )
        .unwrap();
        let r2 = solve_drop_impact(
            &mesh,
            &study,
            &DropImpactConfig {
                drop_height_mm: 1000.0, // 4x drop height => 2x velocity & 2x peak G
                impact_direction: [0.0, 0.0, -1.0],
                impact_duration_ms: Some(2.0),
                contact_stiffness_n_per_mm: None,
                run_plastic_check: false,
                tangent_modulus_ratio: 0.05,
            },
            &SolveOptions::default(),
        )
        .unwrap();

        assert!(r1.auto_impact_face_fixture);
        assert!(
            ((r2.peak_deceleration_g / r1.peak_deceleration_g) - 2.0).abs() < 1e-9,
            "peak G ratio got {}",
            r2.peak_deceleration_g / r1.peak_deceleration_g
        );
        assert!(
            ((r2.max_von_mises_mpa / r1.max_von_mises_mpa) - 2.0).abs() < 1e-6,
            "elastic stress ratio got {}",
            r2.max_von_mises_mpa / r1.max_von_mises_mpa
        );
    }
}
