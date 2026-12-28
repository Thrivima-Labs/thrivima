//! Steady-state 3D thermal FEA on 4-node tetrahedra.
//!
//! Solves `K_th * T = f` for nodal temperatures (°C), supporting:
//! - Fixed temperature faces (Dirichlet)
//! - Prescribed surface heat flux (W/m²) and total face heat power (W)
//! - Convective cooling faces (Robin: `h` in W/(m²·K), `T_amb` in °C)
//! - Volumetric heat generation (W/m³ or total W spread over volume)
//!
//! Internal units: mm, W, °C (so conductivity `k` is W/(mm·K) = `k_W_mK * 1e-3`,
//! heat flux is W/mm² = `q_W_m2 * 1e-6`, convection coefficient `h` is
//! W/(mm²·K) = `h_W_m2K * 1e-6`, volumetric generation is W/mm³ = `q_W_m3 * 1e-9`).

use crate::elastic::gradients;
use crate::linalg::{self, dot, norm, Csr, SolveFail, SolveStats, V3};
use crate::mesh::TetMesh;
use crate::solve::{SolveOptions, Solver};
use crate::FeaError;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const DIRECT_MAX_DOFS: usize = 6_000;
const DIRECT_MAX_ENVELOPE: usize = 6_000_000;

/// Typical bulk thermal conductivity W/(m·K) for built-in material keys.
pub fn default_conductivity_w_mk(material_key: &str) -> f64 {
    let k = material_key
        .trim()
        .to_ascii_lowercase()
        .replace([' ', '-', '_'], "");
    match k.as_str() {
        "al6061" | "aluminum6061" | "aluminium6061" | "6061" | "6061t6" => 167.0,
        "al7075" | "7075" => 130.0,
        "copper" | "cu" | "c110" => 398.0,
        "brass" => 109.0,
        "steel1018" | "1018" | "steel" => 51.9,
        "ss304" | "stainless304" | "304" => 16.2,
        "ss316" | "stainless316" | "316" => 16.3,
        "titanium" | "ti6al4v" => 6.7,
        "pla" => 0.13,
        "petg" => 0.20,
        "abs" => 0.17,
        "asa" => 0.18,
        "pa" | "nylon" | "pa6" | "pa12" => 0.25,
        "resin" => 0.20,
        _ => 50.0,
    }
}

/// Thermal boundary condition applied to a set of B-rep face indices.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ThermalBc {
    /// Fixed surface temperature (°C).
    FixedTemp {
        label: String,
        faces: Vec<u32>,
        temp_c: f64,
    },
    /// Prescribed surface heat flux (W/m²; positive heats the solid).
    HeatFlux {
        label: String,
        faces: Vec<u32>,
        flux_w_m2: f64,
    },
    /// Prescribed total heat power (W) spread uniformly over the faces' area.
    HeatPower {
        label: String,
        faces: Vec<u32>,
        power_w: f64,
    },
    /// Convective heat transfer to ambient fluid (`h` in W/(m²·K), `ambient_c` in °C).
    Convection {
        label: String,
        faces: Vec<u32>,
        h_w_m2k: f64,
        ambient_c: f64,
    },
}

/// Steady-state thermal analysis inputs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThermalStudy {
    /// Isotropic thermal conductivity, W/(m·K).
    pub conductivity_w_mk: f64,
    /// Boundary conditions on B-rep faces.
    pub bcs: Vec<ThermalBc>,
    /// Uniform volumetric heat generation, W/m³ (optional).
    pub heat_gen_w_m3: Option<f64>,
    /// Total uniform internal heat generation, W (divided by mesh volume; optional).
    pub total_power_w: Option<f64>,
}

/// Steady-state thermal analysis result.
#[derive(Debug, Clone, Serialize)]
pub struct ThermalResult {
    pub min_temp_c: f64,
    pub max_temp_c: f64,
    pub avg_temp_c: f64,
    pub temp_delta_c: f64,
    pub max_temp_at_mm: V3,
    pub min_temp_at_mm: V3,
    pub max_heat_flux_w_m2: f64,
    pub max_heat_flux_at_mm: V3,
    pub total_heat_input_w: f64,
    pub thermal_resistance_c_per_w: Option<f64>,
    pub conductivity_w_mk: f64,
    pub nodes: usize,
    pub tets: usize,
    pub free_dofs: usize,
    pub stats: SolveStats,
    pub assemble_ms: f64,
    pub solve_ms: f64,
    /// Nodal temperatures (°C), one per mesh node.
    #[serde(skip_serializing)]
    pub node_temp_c: Vec<f64>,
    /// Per-element heat flux vector `[qx, qy, qz]` in W/m².
    #[serde(skip_serializing)]
    pub element_flux_w_m2: Vec<V3>,
}

fn map_solve_fail(e: SolveFail) -> FeaError {
    match e {
        SolveFail::NotConverged {
            iterations,
            residual,
            timed_out,
        } => {
            if crate::cancel::cancelled() {
                FeaError::Cancelled
            } else if timed_out {
                FeaError::Timeout {
                    phase: format!("solving thermal system ({iterations} iters, res {residual:.1e})"),
                }
            } else {
                FeaError::NotConverged {
                    iterations,
                    residual,
                    timed_out,
                }
            }
        }
        SolveFail::NotPositiveDefinite => FeaError::NotPositiveDefinite,
    }
}

/// Solve steady-state 3D heat conduction on `mesh`.
pub fn solve_thermal(
    mesh: &TetMesh,
    study: &ThermalStudy,
    o: &SolveOptions,
) -> Result<ThermalResult, FeaError> {
    if !(study.conductivity_w_mk.is_finite() && study.conductivity_w_mk > 0.0) {
        return Err(FeaError::Material(format!(
            "thermal conductivity must be positive W/(m·K), got {}",
            study.conductivity_w_mk
        )));
    }
    let nn = mesh.nodes.len();
    if nn == 0 || mesh.tets.is_empty() {
        return Err(FeaError::Input("thermal mesh is empty".into()));
    }
    let el_size = mesh.report.element_size.iter().product::<f64>().cbrt();
    let el_size_r = (el_size * 100.0).round() / 100.0;

    // 1. Identify Dirichlet (fixed temperature) nodes and check well-posedness.
    let mut fixed = vec![false; nn];
    let mut fixed_temp = vec![0.0; nn];
    let mut has_temp_anchor = false;
    let mut min_sink_temp = f64::INFINITY;

    for bc in &study.bcs {
        match bc {
            ThermalBc::FixedTemp {
                label,
                faces,
                temp_c,
            } => {
                if !temp_c.is_finite() {
                    return Err(FeaError::Input(format!(
                        "thermal BC `{label}`: non-finite temperature"
                    )));
                }
                let mut hit = 0usize;
                for f in &mesh.boundary {
                    if faces.contains(&f.face) {
                        hit += 1;
                        for &v in &f.nodes {
                            fixed[v as usize] = true;
                            fixed_temp[v as usize] = *temp_c;
                        }
                    }
                }
                if hit == 0 {
                    return Err(FeaError::EmptyFace {
                        what: format!("fixed temperature `{label}`"),
                        face: faces.first().copied().unwrap_or(0),
                        element_size: el_size_r,
                    });
                }
                has_temp_anchor = true;
                min_sink_temp = min_sink_temp.min(*temp_c);
            }
            ThermalBc::Convection {
                label,
                faces,
                h_w_m2k,
                ambient_c,
            } => {
                if !(h_w_m2k.is_finite() && *h_w_m2k >= 0.0 && ambient_c.is_finite()) {
                    return Err(FeaError::Input(format!(
                        "convection `{label}`: h must be >= 0 and ambient finite"
                    )));
                }
                let hit = mesh
                    .boundary
                    .iter()
                    .filter(|f| faces.contains(&f.face))
                    .count();
                if hit == 0 {
                    return Err(FeaError::EmptyFace {
                        what: format!("convection `{label}`"),
                        face: faces.first().copied().unwrap_or(0),
                        element_size: el_size_r,
                    });
                }
                if *h_w_m2k > 0.0 {
                    has_temp_anchor = true;
                    min_sink_temp = min_sink_temp.min(*ambient_c);
                }
            }
            ThermalBc::HeatFlux {
                label,
                faces,
                flux_w_m2,
            } => {
                if !flux_w_m2.is_finite() {
                    return Err(FeaError::Input(format!(
                        "heat flux `{label}`: non-finite value"
                    )));
                }
                let hit = mesh
                    .boundary
                    .iter()
                    .filter(|f| faces.contains(&f.face))
                    .count();
                if hit == 0 {
                    return Err(FeaError::EmptyFace {
                        what: format!("heat flux `{label}`"),
                        face: faces.first().copied().unwrap_or(0),
                        element_size: el_size_r,
                    });
                }
            }
            ThermalBc::HeatPower {
                label,
                faces,
                power_w,
            } => {
                if !power_w.is_finite() {
                    return Err(FeaError::Input(format!(
                        "heat power `{label}`: non-finite value"
                    )));
                }
                let hit = mesh
                    .boundary
                    .iter()
                    .filter(|f| faces.contains(&f.face))
                    .count();
                if hit == 0 {
                    return Err(FeaError::EmptyFace {
                        what: format!("heat power `{label}`"),
                        face: faces.first().copied().unwrap_or(0),
                        element_size: el_size_r,
                    });
                }
            }
        }
    }

    if !has_temp_anchor {
        return Err(FeaError::Input(
            "thermal study has no temperature reference: add at least one fixed_temp or convection (h > 0) boundary condition".into(),
        ));
    }

    let t_asm = Instant::now();

    // 2. Equation numbering for free temperature DOFs (1 DOF per node).
    let mut eq = vec![u32::MAX; nn];
    let mut nfree = 0u32;
    for (i, e) in eq.iter_mut().enumerate() {
        if !fixed[i] {
            *e = nfree;
            nfree += 1;
        }
    }
    let nfree = nfree as usize;

    // Precompute shape gradients & total volume.
    let mut geo = Vec::with_capacity(mesh.tets.len());
    let mut total_vol = 0.0;
    for tet in &mesh.tets {
        let p = tet.map(|v| mesh.nodes[v as usize]);
        let g = gradients(p).ok_or(FeaError::NotPositiveDefinite)?;
        total_vol += g.1;
        geo.push(g);
    }

    // Special case: every node is fixed.
    let (node_temp_c, stats, assemble_ms, solve_ms) = if nfree == 0 {
        let asm = t_asm.elapsed().as_secs_f64() * 1e3;
        (
            fixed_temp.clone(),
            SolveStats {
                method: "direct",
                iterations: 0,
                relative_residual: 0.0,
                ms: 0.0,
            },
            asm,
            0.0,
        )
    } else {
        // 3. Build CSR sparsity pattern over free nodes.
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
            if eq[node] == u32::MAX {
                continue;
            }
            let mut r = Vec::with_capacity(adj[node].len());
            for &j in &adj[node] {
                let q = eq[j as usize];
                if q != u32::MAX {
                    r.push(q);
                }
            }
            rows.push(r);
        }
        let mut k_mat = Csr::from_pattern(rows);
        let mut rhs = vec![0.0; nfree];

        // 4. Assemble bulk thermal conductivity K_th and Dirichlet RHS shift.
        let k_mm = study.conductivity_w_mk * 1e-3; // W/(mm·K)
        for (t, tet) in mesh.tets.iter().enumerate() {
            let (g, vol) = &geo[t];
            for a in 0..4 {
                let ra = eq[tet[a] as usize];
                if ra == u32::MAX {
                    continue;
                }
                for b in 0..4 {
                    let val = k_mm * vol * dot(g[a], g[b]);
                    let cb = eq[tet[b] as usize];
                    if cb != u32::MAX {
                        let p = k_mat
                            .pos(ra as usize, cb)
                            .expect("CSR holds every tet pair");
                        k_mat.vals[p] += val;
                    } else {
                        rhs[ra as usize] -= val * fixed_temp[tet[b] as usize];
                    }
                }
            }
        }

        // 5. Volumetric heat generation.
        let mut q_mm3 = study.heat_gen_w_m3.unwrap_or(0.0) * 1e-9;
        if let Some(p_w) = study.total_power_w {
            if !p_w.is_finite() {
                return Err(FeaError::Input("total_power_w must be finite".into()));
            }
            if total_vol > 0.0 {
                q_mm3 += p_w / total_vol;
            }
        }
        if q_mm3 != 0.0 {
            for (t, tet) in mesh.tets.iter().enumerate() {
                let q_node = q_mm3 * geo[t].1 / 4.0;
                for &v in tet {
                    let r = eq[v as usize];
                    if r != u32::MAX {
                        rhs[r as usize] += q_node;
                    }
                }
            }
        }

        // 6. Surface BCs (flux, power, convection).
        for bc in &study.bcs {
            match bc {
                ThermalBc::FixedTemp { .. } => {}
                ThermalBc::HeatFlux {
                    faces, flux_w_m2, ..
                } => {
                    let q_mm2 = flux_w_m2 * 1e-6;
                    for f in &mesh.boundary {
                        if !faces.contains(&f.face) {
                            continue;
                        }
                        let q_node = q_mm2 * norm(f.area) / 3.0;
                        for &v in &f.nodes {
                            let r = eq[v as usize];
                            if r != u32::MAX {
                                rhs[r as usize] += q_node;
                            }
                        }
                    }
                }
                ThermalBc::HeatPower { faces, power_w, .. } => {
                    let area = mesh.face_area(faces);
                    if area > 0.0 {
                        for f in &mesh.boundary {
                            if !faces.contains(&f.face) {
                                continue;
                            }
                            let q_node = power_w * (norm(f.area) / area) / 3.0;
                            for &v in &f.nodes {
                                let r = eq[v as usize];
                                if r != u32::MAX {
                                    rhs[r as usize] += q_node;
                                }
                            }
                        }
                    }
                }
                ThermalBc::Convection {
                    faces,
                    h_w_m2k,
                    ambient_c,
                    ..
                } => {
                    if *h_w_m2k <= 0.0 {
                        continue;
                    }
                    let h_mm = h_w_m2k * 1e-6; // W/(mm²·K)
                    for f in &mesh.boundary {
                        if !faces.contains(&f.face) {
                            continue;
                        }
                        let area = norm(f.area);
                        // Consistent linear triangle boundary mass matrix: A/6 diag, A/12 off-diag.
                        for a in 0..3 {
                            let ra = eq[f.nodes[a] as usize];
                            if ra == u32::MAX {
                                continue;
                            }
                            rhs[ra as usize] += h_mm * ambient_c * area / 3.0;
                            for b in 0..3 {
                                let m_ab = if a == b { area / 6.0 } else { area / 12.0 };
                                let val = h_mm * m_ab;
                                let cb = eq[f.nodes[b] as usize];
                                if cb != u32::MAX {
                                    let p = k_mat
                                        .pos(ra as usize, cb)
                                        .expect("boundary triangle nodes belong to a tet");
                                    k_mat.vals[p] += val;
                                } else {
                                    rhs[ra as usize] -= val * fixed_temp[f.nodes[b] as usize];
                                }
                            }
                        }
                    }
                }
            }
        }
        let assemble_ms = t_asm.elapsed().as_secs_f64() * 1e3;

        // 7. Solve K_th * T_free = rhs.
        let t_solve = Instant::now();
        let direct = match o.solver {
            Solver::Cholesky => true,
            Solver::Cg => false,
            Solver::Auto => nfree <= DIRECT_MAX_DOFS,
        };
        let (x, stats) = if direct {
            let kadj: Vec<Vec<u32>> = (0..k_mat.n)
                .map(|i| k_mat.cols[k_mat.row_ptr[i]..k_mat.row_ptr[i + 1]].to_vec())
                .collect();
            let perm = linalg::rcm(&kadj);
            if o.solver == Solver::Auto && linalg::envelope_size(&k_mat, &perm) > DIRECT_MAX_ENVELOPE
            {
                linalg::pcg(&k_mat, &rhs, o.tol, o.max_iter, o.deadline, o.threads)
                    .map_err(map_solve_fail)?
            } else {
                linalg::skyline_cholesky(&k_mat, &rhs, &perm).map_err(map_solve_fail)?
            }
        } else {
            linalg::pcg(&k_mat, &rhs, o.tol, o.max_iter, o.deadline, o.threads)
                .map_err(map_solve_fail)?
        };
        let solve_ms = t_solve.elapsed().as_secs_f64() * 1e3;

        if x.iter().any(|v| !v.is_finite()) {
            return Err(FeaError::NonFinite("temperatures".into()));
        }

        let mut temps = vec![0.0; nn];
        for i in 0..nn {
            temps[i] = if eq[i] != u32::MAX {
                x[eq[i] as usize]
            } else {
                fixed_temp[i]
            };
        }
        (temps, stats, assemble_ms, solve_ms)
    };

    // 8. Post-process temperatures, heat flux, and thermal resistance.
    let mut min_t = f64::INFINITY;
    let mut max_t = f64::NEG_INFINITY;
    let mut min_node = 0usize;
    let mut max_node = 0usize;
    for (i, &t) in node_temp_c.iter().enumerate() {
        if t < min_t {
            min_t = t;
            min_node = i;
        }
        if t > max_t {
            max_t = t;
            max_node = i;
        }
    }

    let mut vol_temp_sum = 0.0;
    let mut element_flux_w_m2 = Vec::with_capacity(mesh.tets.len());
    let mut max_flux = 0.0f64;
    let mut max_flux_el = 0usize;
    let k_flux_scale = -study.conductivity_w_mk * 1000.0; // grad T is K/mm -> *1000 = K/m
    for (t, tet) in mesh.tets.iter().enumerate() {
        let (g, vol) = &geo[t];
        let mut t_avg = 0.0;
        let mut grad_t = [0.0; 3];
        for a in 0..4 {
            let ta = node_temp_c[tet[a] as usize];
            t_avg += ta;
            for d in 0..3 {
                grad_t[d] += g[a][d] * ta;
            }
        }
        vol_temp_sum += (t_avg * 0.25) * vol;
        let q = [
            k_flux_scale * grad_t[0],
            k_flux_scale * grad_t[1],
            k_flux_scale * grad_t[2],
        ];
        let q_mag = norm(q);
        if q_mag > max_flux {
            max_flux = q_mag;
            max_flux_el = t;
        }
        element_flux_w_m2.push(q);
    }
    let avg_temp_c = if total_vol > 0.0 {
        vol_temp_sum / total_vol
    } else {
        0.5 * (min_t + max_t)
    };

    // Compute total positive heat input (W) for thermal resistance R_th = (T_max - T_sink) / Q_in.
    let mut total_heat_input_w = 0.0;
    if let Some(q_v) = study.heat_gen_w_m3 {
        if q_v > 0.0 {
            total_heat_input_w += q_v * 1e-9 * total_vol;
        }
    }
    if let Some(p_w) = study.total_power_w {
        if p_w > 0.0 {
            total_heat_input_w += p_w;
        }
    }
    for bc in &study.bcs {
        match bc {
            ThermalBc::HeatFlux {
                faces, flux_w_m2, ..
            } if *flux_w_m2 > 0.0 => {
                total_heat_input_w += flux_w_m2 * 1e-6 * mesh.face_area(faces);
            }
            ThermalBc::HeatPower { power_w, .. } if *power_w > 0.0 => {
                total_heat_input_w += *power_w;
            }
            _ => {}
        }
    }
    let ref_sink = if min_sink_temp.is_finite() {
        min_sink_temp
    } else {
        min_t
    };
    let thermal_resistance_c_per_w = if total_heat_input_w > 1e-12 {
        Some((max_t - ref_sink).max(0.0) / total_heat_input_w)
    } else {
        None
    };

    Ok(ThermalResult {
        min_temp_c: min_t,
        max_temp_c: max_t,
        avg_temp_c,
        temp_delta_c: max_t - min_t,
        max_temp_at_mm: mesh.nodes[max_node],
        min_temp_at_mm: mesh.nodes[min_node],
        max_heat_flux_w_m2: max_flux,
        max_heat_flux_at_mm: mesh.centroid(max_flux_el),
        total_heat_input_w,
        thermal_resistance_c_per_w,
        conductivity_w_mk: study.conductivity_w_mk,
        nodes: nn,
        tets: mesh.tets.len(),
        free_dofs: nfree,
        stats,
        assemble_ms,
        solve_ms,
        node_temp_c,
        element_flux_w_m2,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{build, MeshOptions};
    use crate::shapes::{BoxDomain, NEG_X, POS_X};

    #[test]
    fn bar_1d_conduction_exact_gradient_and_flux() {
        let len_mm = 100.0;
        let dom = BoxDomain::new([len_mm, 20.0, 20.0]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 10.0,
                ..Default::default()
            },
        )
        .unwrap();

        let k = 167.0; // Al 6061 W/(m·K)
        let t_hot = 100.0;
        let t_cold = 20.0;
        let study = ThermalStudy {
            conductivity_w_mk: k,
            bcs: vec![
                ThermalBc::FixedTemp {
                    label: "Hot end".into(),
                    faces: vec![NEG_X],
                    temp_c: t_hot,
                },
                ThermalBc::FixedTemp {
                    label: "Cold end".into(),
                    faces: vec![POS_X],
                    temp_c: t_cold,
                },
            ],
            heat_gen_w_m3: None,
            total_power_w: None,
        };

        let res = solve_thermal(&mesh, &study, &SolveOptions::default()).unwrap();
        assert!((res.max_temp_c - 100.0).abs() < 1e-6);
        assert!((res.min_temp_c - 20.0).abs() < 1e-6);
        assert!((res.avg_temp_c - 60.0).abs() < 1e-3);

        // Check every node lies on the exact linear profile T(x) = 100 - 0.8 * x.
        for (i, p) in mesh.nodes.iter().enumerate() {
            let expected = t_hot + (t_cold - t_hot) * (p[0] / len_mm);
            assert!(
                (res.node_temp_c[i] - expected).abs() < 1e-5,
                "node {i} at x={}: got {} expected {}",
                p[0],
                res.node_temp_c[i],
                expected
            );
        }

        // Exact heat flux: q = k * dT / L_m = 167 * 80 / 0.1 = 133,600 W/m².
        let expected_flux = k * (t_hot - t_cold) / (len_mm * 1e-3);
        let rel_err = (res.max_heat_flux_w_m2 - expected_flux).abs() / expected_flux;
        assert!(
            rel_err < 0.01,
            "flux got {} expected {} (rel err {})",
            res.max_heat_flux_w_m2,
            expected_flux,
            rel_err
        );
    }

    #[test]
    fn heat_power_with_convection_matches_energy_balance() {
        // 20 × 20 × 20 mm aluminum block: 10 W into -X, convection h = 500 W/(m²·K) on +X, T_amb = 25°C.
        // Area = 400 mm² = 4e-4 m². Convection resistance = 1/(h*A) = 5.0 °C/W.
        // Conduction resistance = L/(k*A) = 0.02/(167*4e-4) = 0.2994 °C/W.
        // Total R_th = 5.2994 °C/W => T_max ≈ 25 + 10 * 5.2994 = 77.99 °C.
        let dom = BoxDomain::new([20.0, 20.0, 20.0]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 5.0,
                ..Default::default()
            },
        )
        .unwrap();
        let study = ThermalStudy {
            conductivity_w_mk: 167.0,
            bcs: vec![
                ThermalBc::HeatPower {
                    label: "Heater".into(),
                    faces: vec![NEG_X],
                    power_w: 10.0,
                },
                ThermalBc::Convection {
                    label: "Air cooling".into(),
                    faces: vec![POS_X],
                    h_w_m2k: 500.0,
                    ambient_c: 25.0,
                },
            ],
            heat_gen_w_m3: None,
            total_power_w: None,
        };
        let res = solve_thermal(&mesh, &study, &SolveOptions::default()).unwrap();
        let expected_r_th = 1.0 / (500.0 * 4e-4) + 0.02 / (167.0 * 4e-4);
        let r_th = res.thermal_resistance_c_per_w.unwrap();
        assert!(
            (r_th - expected_r_th).abs() / expected_r_th < 0.02,
            "R_th got {r_th} expected {expected_r_th}"
        );
        assert!((res.max_temp_c - (25.0 + 10.0 * expected_r_th)).abs() < 1.0);
    }
}
