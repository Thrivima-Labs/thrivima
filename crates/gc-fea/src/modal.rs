//! Modal vibration analysis (`K φ = ω² M φ`) and linear buckling analysis
//! (`(K + λ K_g) φ = 0`) on 4-node tetrahedral meshes.
//!
//! Uses Bathe subspace iteration with a reusable RCM envelope Cholesky factor
//! of `K` (falling back to Jacobi-preconditioned CG for large meshes).
//!
//! Units:
//! - Stiffness `K`: N/mm
//! - Lumped mass `M`: tonnes (`rho_g_cm3 * 1e-9 * vol_mm3 / 4` per node)
//! - Eigenvalue `ω² = K / M`: rad²/s², so natural frequency `f = sqrt(ω²) / (2π)` Hz.
//! - Geometric stiffness `K_g`: N/mm (from Cauchy stress in MPa = N/mm²).

use crate::elastic::{element_stiffness, gradients, Elastic, M6};
use crate::linalg::{self, norm, sym_eigen, Csr, SolveFail, V3};
use crate::material::solid_fraction;
use crate::mesh::TetMesh;
use crate::solve::{self, SolveOptions, Solver, Study};
use crate::FeaError;
use serde::Serialize;
use std::time::Instant;

const DIRECT_MAX_DOFS: usize = 6_000;
const DIRECT_MAX_ENVELOPE: usize = 6_000_000;

/// One natural vibration mode.
#[derive(Debug, Clone, Serialize)]
pub struct VibrationMode {
    pub mode: usize,
    pub frequency_hz: f64,
    pub omega_rad_s: f64,
    /// Effective modal mass participation ratios along `[X, Y, Z]` (each in 0..=1).
    pub mass_participation: [f64; 3],
    /// Normalized nodal mode shape (max nodal displacement magnitude = 1.0).
    #[serde(skip_serializing)]
    pub shape: Vec<V3>,
}

/// Modal vibration analysis result.
#[derive(Debug, Clone, Serialize)]
pub struct ModalResult {
    pub modes: Vec<VibrationMode>,
    pub total_mass_kg: f64,
    pub free_mass_kg: f64,
    pub total_participation: [f64; 3],
    pub free_dofs: usize,
    pub subspace_iterations: usize,
    pub converged: bool,
    pub free_free: bool,
    pub ms: f64,
}

/// One linear buckling mode.
#[derive(Debug, Clone, Serialize)]
pub struct BucklingMode {
    pub mode: usize,
    /// Critical buckling load factor `λ_cr` (critical load = `λ_cr × applied load`).
    pub load_factor: f64,
    /// Normalized nodal buckling mode shape (max nodal magnitude = 1.0).
    #[serde(skip_serializing)]
    pub shape: Vec<V3>,
}

/// Linear buckling analysis result.
#[derive(Debug, Clone, Serialize)]
pub struct BucklingResult {
    pub modes: Vec<BucklingMode>,
    /// Lowest positive critical buckling load factor (`None` if structure is purely in tension).
    pub critical_load_factor: Option<f64>,
    pub max_static_von_mises_mpa: f64,
    pub max_static_disp_mm: f64,
    pub free_dofs: usize,
    pub subspace_iterations: usize,
    pub converged: bool,
    pub ms: f64,
}

// ---------------------------------------------------------------- reusable Cholesky factor

struct SkylineFactor {
    n: usize,
    perm: Vec<usize>,
    first: Vec<usize>,
    start: Vec<usize>,
    l: Vec<f64>,
}

impl SkylineFactor {
    fn factorize(a: &Csr, perm: Vec<usize>) -> Result<Self, SolveFail> {
        let n = a.n;
        let mut inv = vec![0usize; n];
        for (new, &old) in perm.iter().enumerate() {
            inv[old] = new;
        }
        let mut first = vec![0usize; n];
        for (new, &old) in perm.iter().enumerate() {
            first[new] = (a.row_ptr[old]..a.row_ptr[old + 1])
                .map(|p| inv[a.cols[p] as usize])
                .min()
                .unwrap_or(new)
                .min(new);
        }
        let mut start = vec![0usize; n + 1];
        for i in 0..n {
            start[i + 1] = start[i] + (i - first[i] + 1);
        }
        let mut l = vec![0.0; start[n]];
        for (new, &old) in perm.iter().enumerate() {
            for p in a.row_ptr[old]..a.row_ptr[old + 1] {
                let c = inv[a.cols[p] as usize];
                if c <= new {
                    l[start[new] + c - first[new]] = a.vals[p];
                }
            }
        }
        let big = a.diag().into_iter().fold(0.0f64, f64::max);
        for i in 0..n {
            let fi = first[i];
            for j in fi..=i {
                let fj = first[j];
                let k0 = fi.max(fj);
                let mut s = l[start[i] + j - fi];
                for k in k0..j {
                    s -= l[start[i] + k - fi] * l[start[j] + k - fj];
                }
                if j == i {
                    if s <= 1e-13 * big || !s.is_finite() {
                        return Err(SolveFail::NotPositiveDefinite);
                    }
                    l[start[i] + i - fi] = s.sqrt();
                } else {
                    l[start[i] + j - fi] = s / l[start[j] + j - fj];
                }
            }
        }
        Ok(SkylineFactor {
            n,
            perm,
            first,
            start,
            l,
        })
    }

    fn solve(&self, b: &[f64]) -> Vec<f64> {
        let mut y: Vec<f64> = self.perm.iter().map(|&old| b[old]).collect();
        for i in 0..self.n {
            let fi = self.first[i];
            let mut s = y[i];
            for (k, &yk) in y.iter().enumerate().take(i).skip(fi) {
                s -= self.l[self.start[i] + k - fi] * yk;
            }
            y[i] = s / self.l[self.start[i] + i - fi];
        }
        for i in (0..self.n).rev() {
            let fi = self.first[i];
            y[i] /= self.l[self.start[i] + i - fi];
            let yi = y[i];
            for (k, yk) in y.iter_mut().enumerate().take(i).skip(fi) {
                *yk -= self.l[self.start[i] + k - fi] * yi;
            }
        }
        let mut x = vec![0.0; self.n];
        for (new, &old) in self.perm.iter().enumerate() {
            x[old] = y[new];
        }
        x
    }
}

enum LinearSolver<'a> {
    Direct(SkylineFactor),
    Iterative {
        k: &'a Csr,
        tol: f64,
        max_iter: usize,
        deadline: Option<Instant>,
        threads: usize,
    },
}

impl<'a> LinearSolver<'a> {
    fn build(k: &'a Csr, o: &SolveOptions) -> Result<Self, FeaError> {
        let direct = match o.solver {
            Solver::Cholesky => true,
            Solver::Cg => false,
            Solver::Auto => k.n <= DIRECT_MAX_DOFS,
        };
        if direct {
            let kadj: Vec<Vec<u32>> = (0..k.n)
                .map(|i| k.cols[k.row_ptr[i]..k.row_ptr[i + 1]].to_vec())
                .collect();
            let perm = linalg::rcm(&kadj);
            if o.solver == Solver::Cholesky
                || linalg::envelope_size(k, &perm) <= DIRECT_MAX_ENVELOPE
            {
                let fac = SkylineFactor::factorize(k, perm).map_err(|_| FeaError::NotPositiveDefinite)?;
                return Ok(LinearSolver::Direct(fac));
            }
        }
        Ok(LinearSolver::Iterative {
            k,
            tol: o.tol.max(1e-8),
            max_iter: o.max_iter,
            deadline: o.deadline,
            threads: o.threads,
        })
    }

    fn solve(&self, rhs: &[f64]) -> Result<Vec<f64>, FeaError> {
        match self {
            LinearSolver::Direct(fac) => Ok(fac.solve(rhs)),
            LinearSolver::Iterative {
                k,
                tol,
                max_iter,
                deadline,
                threads,
            } => linalg::pcg(k, rhs, *tol, *max_iter, *deadline, *threads)
                .map(|(x, _)| x)
                .map_err(|e| match e {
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
                }),
        }
    }
}

// ---------------------------------------------------------------- shared assembly helpers

struct AssembledKm {
    k: Csr,
    m_diag: Vec<f64>,
    eq: Vec<u32>,
    nfree: usize,
    geo: Vec<([V3; 4], f64)>,
    total_mass_tonnes: f64,
    free_mass_tonnes: f64,
}

fn assemble_km(mesh: &TetMesh, study: &Study, mass_shift: f64) -> Result<AssembledKm, FeaError> {
    let nn = mesh.nodes.len();
    let ndof = nn * 3;
    let el_size = mesh.report.element_size.iter().product::<f64>().cbrt();
    let el_size_r = (el_size * 100.0).round() / 100.0;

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
    if nfree == 0 {
        return Err(FeaError::Input("all DOFs are fixed; no free modes exist".into()));
    }

    let rho = study.material.density_g_cm3.value * 1e-9; // t/mm³
    if !(rho > 0.0 && rho.is_finite()) {
        return Err(FeaError::Material(
            "density_g_cm3 must be positive for modal analysis".into(),
        ));
    }
    let el = Elastic {
        e_xy: study.material.e_xy_mpa.value,
        e_z: study.material.e_z_mpa.value,
        nu_xy: study.material.poisson_xy.value,
        nu_xz: study.material.poisson_xz.value,
        g_xz: study.material.g_xz_mpa.value,
    };
    let c: M6 = el
        .stiffness(study.up)
        .ok_or_else(|| FeaError::Material("non-positive-definite elastic constants".into()))?;

    let mut geo = Vec::with_capacity(mesh.tets.len());
    for tet in &mesh.tets {
        let p = tet.map(|v| mesh.nodes[v as usize]);
        geo.push(gradients(p).ok_or(FeaError::NotPositiveDefinite)?);
    }

    let solid: Option<Vec<f64>> = match (&study.infill, &mesh.depth) {
        (Some(m), Some(d)) => Some(d.iter().map(|&x| solid_fraction(m, x, el_size)).collect()),
        _ => None,
    };

    // CSR pattern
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
    let mut k = Csr::from_pattern(rows);
    let mut m_diag = vec![0.0; nfree];
    let mut total_mass_tonnes = 0.0;

    for (t, tet) in mesh.tets.iter().enumerate() {
        let (g, vol) = &geo[t];
        let sf = solid.as_ref().map_or(1.0, |s| s[t]);
        let mut cc = c;
        if sf != 1.0 {
            for row in cc.iter_mut() {
                for x in row.iter_mut() {
                    *x *= sf;
                }
            }
        }
        let ke = element_stiffness(g, *vol, &cc);
        let tet_mass = rho * sf * vol;
        total_mass_tonnes += tet_mass;
        let node_mass = tet_mass * 0.25;

        for a in 0..4 {
            for da in 0..3 {
                let r = eq[tet[a] as usize * 3 + da];
                if r == u32::MAX {
                    continue;
                }
                m_diag[r as usize] += node_mass;
                for b in 0..4 {
                    for db in 0..3 {
                        let col = eq[tet[b] as usize * 3 + db];
                        if col == u32::MAX {
                            continue;
                        }
                        let p = k.pos(r as usize, col).expect("pattern holds coupling");
                        k.vals[p] += ke[a * 3 + da][b * 3 + db];
                    }
                }
            }
        }
    }

    if mass_shift > 0.0 {
        for (i, &mi) in m_diag.iter().enumerate() {
            if let Some(p) = k.pos(i, i as u32) {
                k.vals[p] += mass_shift * mi;
            }
        }
    }

    // Free mass: average across the 3 directions of free DOFs.
    let mut dir_mass = [0.0; 3];
    for node in 0..nn {
        for d in 0..3 {
            let r = eq[node * 3 + d];
            if r != u32::MAX {
                dir_mass[d] += m_diag[r as usize];
            }
        }
    }
    let free_mass_tonnes = (dir_mass[0] + dir_mass[1] + dir_mass[2]) / 3.0;

    Ok(AssembledKm {
        k,
        m_diag,
        eq,
        nfree,
        geo,
        total_mass_tonnes,
        free_mass_tonnes,
    })
}

/// Deterministic linearly independent initial subspace vectors.
fn init_subspace(n: usize, q: usize) -> Vec<Vec<f64>> {
    let mut cols = Vec::with_capacity(q);
    for j in 0..q {
        let mut v = vec![0.0; n];
        for (i, vi) in v.iter_mut().enumerate() {
            // Mix low-frequency spatial harmonics with prime-stepped pseudo-randomness so every mode is excited.
            let t = (i as f64 + 0.5) / (n as f64);
            let k = (j + 1) as f64;
            let h = (((i.wrapping_mul(2654435761) ^ j.wrapping_mul(2246822519)) & 0xFFFF) as f64)
                / 65535.0
                - 0.5;
            *vi = (k * std::f64::consts::PI * t).sin() + 0.35 * h;
        }
        cols.push(v);
    }
    cols
}

/// Weighted inner product `a^T * diag(w) * b`.
fn wdot(a: &[f64], b: &[f64], w: &[f64]) -> f64 {
    a.iter()
        .zip(b)
        .zip(w)
        .map(|((x, y), m)| x * y * m)
        .sum()
}

/// Standard dot product.
fn vdot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Modified Gram-Schmidt orthonormalization with respect to positive diagonal weights `w`.
fn m_orthonormalize(cols: &mut [Vec<f64>], w: &[f64]) {
    let q = cols.len();
    for j in 0..q {
        for pass in 0..2 {
            let _ = pass;
            for i in 0..j {
                let proj = wdot(&cols[i], &cols[j], w);
                let ci = cols[i].clone();
                for (xj, &xi) in cols[j].iter_mut().zip(&ci) {
                    *xj -= proj * xi;
                }
            }
        }
        let nrm = wdot(&cols[j], &cols[j], w).sqrt();
        if nrm > 1e-30 {
            for x in cols[j].iter_mut() {
                *x /= nrm;
            }
        }
    }
}

/// Solve small generalized symmetric eigenproblem `A z = λ B z` with `B` SPD.
/// Returns eigenvalues (ascending) and eigenvectors as columns `Z[row][col]` normalized so `Z^T B Z = I`.
fn gen_sym_eigen(a: &[Vec<f64>], b: &[Vec<f64>]) -> Result<(Vec<f64>, Vec<Vec<f64>>), FeaError> {
    let q = a.len();
    let (b_vals, b_vecs) = sym_eigen(b);
    let b_max = b_vals.last().copied().unwrap_or(0.0);
    if b_max <= 0.0 || !b_max.is_finite() {
        return Err(FeaError::NotPositiveDefinite);
    }
    // Keep well-conditioned subspace basis directions.
    let inv_sqrt: Vec<f64> = b_vals
        .iter()
        .map(|&v| {
            if v > 1e-13 * b_max {
                1.0 / v.sqrt()
            } else {
                0.0
            }
        })
        .collect();
    // P = Q * D^{-1/2}
    let mut p = vec![vec![0.0; q]; q];
    for r in 0..q {
        for c in 0..q {
            p[r][c] = b_vecs[r][c] * inv_sqrt[c];
        }
    }
    // S = P^T A P
    let mut ap = vec![vec![0.0; q]; q];
    for i in 0..q {
        for j in 0..q {
            let mut s = 0.0;
            for k in 0..q {
                s += a[i][k] * p[k][j];
            }
            ap[i][j] = s;
        }
    }
    let mut s_mat = vec![vec![0.0; q]; q];
    for i in 0..q {
        for j in i..q {
            let mut val = 0.0;
            for k in 0..q {
                val += p[k][i] * ap[k][j];
            }
            s_mat[i][j] = val;
            s_mat[j][i] = val;
        }
    }
    let (vals, s_vecs) = sym_eigen(&s_mat);
    // Z = P * V_S
    let mut z = vec![vec![0.0; q]; q];
    for i in 0..q {
        for j in 0..q {
            let mut s = 0.0;
            for k in 0..q {
                s += p[i][k] * s_vecs[k][j];
            }
            z[i][j] = s;
        }
    }
    Ok((vals, z))
}

/// Expand a free-DOF vector to full nodal `[V3; nn]` and normalize max nodal magnitude to 1.0.
fn expand_and_normalize_shape(vec_free: &[f64], eq: &[u32], nn: usize) -> Vec<V3> {
    let mut shape = vec![[0.0; 3]; nn];
    let mut max_m = 0.0f64;
    for node in 0..nn {
        let mut u = [0.0; 3];
        for d in 0..3 {
            let r = eq[node * 3 + d];
            if r != u32::MAX {
                u[d] = vec_free[r as usize];
            }
        }
        max_m = max_m.max(norm(u));
        shape[node] = u;
    }
    if max_m > 1e-30 {
        for u in shape.iter_mut() {
            for x in u.iter_mut() {
                *x /= max_m;
            }
        }
    }
    shape
}

// ---------------------------------------------------------------- modal vibration

/// Compute the lowest `n_modes` natural vibration frequencies and mode shapes.
pub fn solve_modal(
    mesh: &TetMesh,
    study: &Study,
    n_modes: usize,
    o: &SolveOptions,
) -> Result<ModalResult, FeaError> {
    let t0 = Instant::now();
    let n_modes = n_modes.clamp(1, 30);
    let free_free = study.fixtures.is_empty();
    let shift = if free_free { 1.0 } else { 0.0 };

    let km = assemble_km(mesh, study, shift)?;
    let n = km.nfree;
    let n_req = n_modes.min(n);
    let q = (n_req + 6).min(n);

    let lin = LinearSolver::build(&km.k, o)?;

    let mut x = init_subspace(n, q);
    m_orthonormalize(&mut x, &km.m_diag);

    let max_subspace_iter = 50;
    let tol = 1e-5;
    let mut prev_vals = vec![0.0; n_req];
    let mut cur_vals = vec![0.0; q];
    let mut converged = false;
    let mut iters = 0usize;

    for it in 1..=max_subspace_iter {
        iters = it;
        // 1. Solve K_s * Y = M * X
        let mut mx = Vec::with_capacity(q);
        let mut y = Vec::with_capacity(q);
        for xj in &x {
            let rhs: Vec<f64> = xj.iter().zip(&km.m_diag).map(|(v, m)| v * m).collect();
            let yj = lin.solve(&rhs)?;
            mx.push(rhs);
            y.push(yj);
        }

        // 2. Projected matrices: K_hat = Y^T K_s Y = Y^T (M X), M_hat = Y^T M Y.
        let mut k_hat = vec![vec![0.0; q]; q];
        let mut m_hat = vec![vec![0.0; q]; q];
        for i in 0..q {
            for j in i..q {
                let kij = 0.5 * (vdot(&y[i], &mx[j]) + vdot(&y[j], &mx[i]));
                let mij = wdot(&y[i], &y[j], &km.m_diag);
                k_hat[i][j] = kij;
                k_hat[j][i] = kij;
                m_hat[i][j] = mij;
                m_hat[j][i] = mij;
            }
        }

        // 3. Solve reduced eigenproblem K_hat z = λ M_hat z.
        let (vals, z) = gen_sym_eigen(&k_hat, &m_hat)?;
        cur_vals = vals;

        // 4. Update X = Y * Z.
        let mut x_new = vec![vec![0.0; n]; q];
        for col in 0..q {
            for k_idx in 0..q {
                let zkc = z[k_idx][col];
                if zkc == 0.0 {
                    continue;
                }
                for row in 0..n {
                    x_new[col][row] += zkc * y[k_idx][row];
                }
            }
        }
        m_orthonormalize(&mut x_new, &km.m_diag);
        x = x_new;

        if it >= 2 {
            let mut max_rel = 0.0f64;
            for i in 0..n_req {
                let denom = cur_vals[i].abs().max(1e-6);
                let rel = (cur_vals[i] - prev_vals[i]).abs() / denom;
                max_rel = max_rel.max(rel);
            }
            if max_rel < tol {
                converged = true;
                break;
            }
        }
        prev_vals[..n_req].copy_from_slice(&cur_vals[..n_req]);
    }

    // Modal mass participation ratios along X, Y, Z.
    let nn = mesh.nodes.len();
    let mut r_tot_m = [0.0; 3];
    for node in 0..nn {
        for (d, rm) in r_tot_m.iter_mut().enumerate() {
            let r = km.eq[node * 3 + d];
            if r != u32::MAX {
                *rm += km.m_diag[r as usize];
            }
        }
    }

    let mut modes = Vec::with_capacity(n_req);
    let mut total_participation = [0.0; 3];
    for i in 0..n_req {
        let omega2 = (cur_vals[i] - shift).max(0.0);
        let omega = omega2.sqrt();
        let freq_hz = omega / (2.0 * std::f64::consts::PI);

        let mut gamma = [0.0; 3];
        for node in 0..nn {
            for (d, gd) in gamma.iter_mut().enumerate() {
                let r = km.eq[node * 3 + d];
                if r != u32::MAX {
                    *gd += x[i][r as usize] * km.m_diag[r as usize];
                }
            }
        }
        let mut part = [0.0; 3];
        for d in 0..3 {
            part[d] = if r_tot_m[d] > 1e-30 {
                (gamma[d] * gamma[d] / r_tot_m[d]).clamp(0.0, 1.0)
            } else {
                0.0
            };
            total_participation[d] += part[d];
        }

        modes.push(VibrationMode {
            mode: i + 1,
            frequency_hz: freq_hz,
            omega_rad_s: omega,
            mass_participation: part,
            shape: expand_and_normalize_shape(&x[i], &km.eq, nn),
        });
    }

    Ok(ModalResult {
        modes,
        total_mass_kg: km.total_mass_tonnes * 1000.0,
        free_mass_kg: km.free_mass_tonnes * 1000.0,
        total_participation,
        free_dofs: n,
        subspace_iterations: iters,
        converged,
        free_free,
        ms: t0.elapsed().as_secs_f64() * 1e3,
    })
}

// ---------------------------------------------------------------- linear buckling

/// Compute the lowest `n_modes` positive linear buckling load factors `λ_cr`
/// for `(K + λ K_g) φ = 0` using the static stress field from `study`.
pub fn solve_buckling(
    mesh: &TetMesh,
    study: &Study,
    n_modes: usize,
    o: &SolveOptions,
) -> Result<BucklingResult, FeaError> {
    let t0 = Instant::now();
    let n_modes = n_modes.clamp(1, 12);

    // 1. Static pre-stress solve.
    let static_sol = solve::solve(mesh, study, o)?;
    let max_vm = static_sol
        .material_stress
        .iter()
        .map(crate::elastic::von_mises)
        .fold(0.0f64, f64::max);
    let max_disp = static_sol
        .disp
        .iter()
        .map(|d| norm(*d))
        .fold(0.0f64, f64::max);

    // 2. Assemble elastic K (unshifted, SPD since static solve succeeded).
    let km = assemble_km(mesh, study, 0.0)?;
    let n = km.nfree;

    // 3. Assemble negative geometric stiffness matrix `G = -K_g` in the same CSR pattern.
    // Element geometric stiffness block (a, b): `vol * (g[a]^T * S * g[b]) * I_3`.
    let mut neg_kg = Csr {
        n: km.k.n,
        row_ptr: km.k.row_ptr.clone(),
        cols: km.k.cols.clone(),
        vals: vec![0.0; km.k.vals.len()],
    };
    for (t, tet) in mesh.tets.iter().enumerate() {
        let (g, vol) = &km.geo[t];
        let s = &static_sol.stress[t];
        // Symmetric 3×3 Cauchy stress tensor from Voigt [xx, yy, zz, yz, xz, xy].
        let smat = [
            [s[0], s[5], s[4]],
            [s[5], s[1], s[3]],
            [s[4], s[3], s[2]],
        ];
        for a in 0..4 {
            // s_ga = S * g[a]
            let sga = [
                smat[0][0] * g[a][0] + smat[0][1] * g[a][1] + smat[0][2] * g[a][2],
                smat[1][0] * g[a][0] + smat[1][1] * g[a][1] + smat[1][2] * g[a][2],
                smat[2][0] * g[a][0] + smat[2][1] * g[a][1] + smat[2][2] * g[a][2],
            ];
            for b in 0..4 {
                let g_ab = vol * (g[b][0] * sga[0] + g[b][1] * sga[1] + g[b][2] * sga[2]);
                // Negate so buckling corresponds to positive eigenvalues μ = 1/λ of (-K_g) φ = μ K φ.
                let val = -g_ab;
                for d in 0..3 {
                    let r = km.eq[tet[a] as usize * 3 + d];
                    let c = km.eq[tet[b] as usize * 3 + d];
                    if r != u32::MAX && c != u32::MAX {
                        let p = neg_kg.pos(r as usize, c).expect("pattern holds coupling");
                        neg_kg.vals[p] += val;
                    }
                }
            }
        }
    }

    // 4. Subspace iteration for largest-magnitude eigenvalues `μ = 1/λ` of `(-K_g) φ = μ K φ`.
    let n_req = n_modes.min(n);
    let q = (n_req + 6).min(n);
    let lin = LinearSolver::build(&km.k, o)?;

    let mut x = init_subspace(n, q);
    // Orthonormalize initial vectors in standard Euclidean norm first.
    let ones = vec![1.0; n];
    m_orthonormalize(&mut x, &ones);

    let max_iter = 50;
    let tol = 1e-4;
    let mut prev_mu = vec![0.0; n_req];
    let mut cur_mu = vec![0.0; q];
    let mut converged = false;
    let mut iters = 0usize;

    for it in 1..=max_iter {
        iters = it;
        let mut w_cols = Vec::with_capacity(q);
        let mut y_cols = Vec::with_capacity(q);
        for xj in &x {
            let mut w = vec![0.0; n];
            neg_kg.mul(xj, &mut w, o.threads);
            let yj = lin.solve(&w)?;
            w_cols.push(w);
            y_cols.push(yj);
        }

        // Reduced matrices: A_hat = Y^T (-K_g) Y, B_hat = Y^T K Y = Y^T W (Wait: K Y = W => Y^T K Y = Y^T W).
        // Compute (-K_g) * Y explicitly for exact symmetry of A_hat.
        let mut gy_cols = Vec::with_capacity(q);
        for yj in &y_cols {
            let mut gy = vec![0.0; n];
            neg_kg.mul(yj, &mut gy, o.threads);
            gy_cols.push(gy);
        }
        let mut ky_cols = Vec::with_capacity(q);
        for yj in &y_cols {
            let mut ky = vec![0.0; n];
            km.k.mul(yj, &mut ky, o.threads);
            ky_cols.push(ky);
        }
        let _ = w_cols;

        let mut a_hat = vec![vec![0.0; q]; q];
        let mut b_hat = vec![vec![0.0; q]; q];
        for i in 0..q {
            for j in i..q {
                let aij = 0.5 * (vdot(&y_cols[i], &gy_cols[j]) + vdot(&y_cols[j], &gy_cols[i]));
                let bij = 0.5 * (vdot(&y_cols[i], &ky_cols[j]) + vdot(&y_cols[j], &ky_cols[i]));
                a_hat[i][j] = aij;
                a_hat[j][i] = aij;
                b_hat[i][j] = bij;
                b_hat[j][i] = bij;
            }
        }

        // Check if B_hat is degenerate (zero stress field).
        let b_trace: f64 = (0..q).map(|i| b_hat[i][i]).sum();
        if b_trace <= 1e-30 {
            break;
        }

        let (vals_asc, z_asc) = gen_sym_eigen(&a_hat, &b_hat)?;
        // Sort by descending μ (largest positive μ = smallest positive buckling load factor λ = 1/μ),
        // keeping dominant |μ| modes in the subspace for power-iteration convergence.
        let mut order: Vec<usize> = (0..q).collect();
        order.sort_by(|&i, &j| {
            let vi = vals_asc[i];
            let vj = vals_asc[j];
            // Prioritize positive μ (descending), then largest |μ|.
            match (vi > 0.0, vj > 0.0) {
                (true, false) => std::cmp::Ordering::Less,
                (false, true) => std::cmp::Ordering::Greater,
                (true, true) => vj.total_cmp(&vi),
                (false, false) => vj.abs().total_cmp(&vi.abs()),
            }
        });

        let mut x_new = vec![vec![0.0; n]; q];
        for (new_c, &old_c) in order.iter().enumerate() {
            cur_mu[new_c] = vals_asc[old_c];
            for k_idx in 0..q {
                let zkc = z_asc[k_idx][old_c];
                if zkc == 0.0 {
                    continue;
                }
                for row in 0..n {
                    x_new[new_c][row] += zkc * y_cols[k_idx][row];
                }
            }
        }
        // Re-orthonormalize X_new so subspace stays full rank.
        m_orthonormalize(&mut x_new, &ones);
        x = x_new;

        if it >= 2 {
            let mut max_rel = 0.0f64;
            let mut any_pos = false;
            for i in 0..n_req {
                if cur_mu[i] > 1e-15 {
                    any_pos = true;
                    let rel = (cur_mu[i] - prev_mu[i]).abs() / cur_mu[i].abs();
                    max_rel = max_rel.max(rel);
                }
            }
            if !any_pos || max_rel < tol {
                converged = true;
                break;
            }
        }
        prev_mu[..n_req].copy_from_slice(&cur_mu[..n_req]);
    }

    let nn = mesh.nodes.len();
    let mut modes = Vec::new();
    for i in 0..q {
        if cur_mu[i] > 1e-12 && modes.len() < n_req {
            let lambda_cr = 1.0 / cur_mu[i];
            if lambda_cr.is_finite() {
                modes.push(BucklingMode {
                    mode: modes.len() + 1,
                    load_factor: lambda_cr,
                    shape: expand_and_normalize_shape(&x[i], &km.eq, nn),
                });
            }
        }
    }
    modes.sort_by(|a, b| a.load_factor.total_cmp(&b.load_factor));
    for (idx, m) in modes.iter_mut().enumerate() {
        m.mode = idx + 1;
    }

    Ok(BucklingResult {
        critical_load_factor: modes.first().map(|m| m.load_factor),
        modes,
        max_static_von_mises_mpa: max_vm,
        max_static_disp_mm: max_disp,
        free_dofs: n,
        subspace_iterations: iters,
        converged,
        ms: t0.elapsed().as_secs_f64() * 1e3,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material::{self, Overrides};
    use crate::mesh::{build, MeshOptions};
    use crate::shapes::{BoxDomain, NEG_X, POS_X};
    use crate::solve::{Fixture, Load};

    #[test]
    fn cantilever_first_bending_frequency_matches_euler_bernoulli() {
        // Steel cantilever: L = 120 mm, width = 12 mm, height = 12 mm.
        // 3 cells through thickness (4 mm) keeps linear-tet bending stiffening under 20%.
        let len = 120.0;
        let b = 12.0;
        let h = 12.0;
        let dom = BoxDomain::new([len, b, h]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 4.0,
                ..Default::default()
            },
        )
        .unwrap();

        let mat = material::resolve("steel1018", &Overrides::default()).unwrap();
        let study = Study {
            material: mat.clone(),
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![Fixture {
                label: "Root".into(),
                faces: vec![NEG_X],
                dofs: [true; 3],
            }],
            loads: vec![],
        };

        let res = solve_modal(&mesh, &study, 4, &SolveOptions::default()).unwrap();
        assert!(res.converged);
        assert_eq!(res.modes.len(), 4);

        // Analytical Euler-Bernoulli 1st bending frequency:
        // f1 = (1.8751^2 / (2*pi*L^2)) * sqrt(E*I / (rho*A))
        let e = mat.e_xy_mpa.value;
        let rho = mat.density_g_cm3.value * 1e-9; // t/mm³
        let area = b * h;
        let i_val = b * h.powi(3) / 12.0;
        let f1_exact = (1.875104_f64.powi(2) / (2.0 * std::f64::consts::PI * len * len))
            * (e * i_val / (rho * area)).sqrt();

        let f1_fem = res.modes[0].frequency_hz;
        let rel_err = (f1_fem - f1_exact).abs() / f1_exact;
        assert!(
            rel_err < 0.25,
            "cantilever f1 FEM={f1_fem:.1} Hz vs analytical={f1_exact:.1} Hz (rel_err={:.1}%)",
            rel_err * 100.0
        );
        // Frequencies must be non-decreasing.
        for w in res.modes.windows(2) {
            assert!(w[1].frequency_hz >= w[0].frequency_hz - 1e-6);
        }
    }

    #[test]
    fn euler_column_buckling_factor_and_load_scaling() {
        let len = 120.0;
        let b = 12.0;
        let h = 12.0;
        let dom = BoxDomain::new([len, b, h]);
        let mesh = build(
            &dom,
            &MeshOptions {
                element_size: 6.0,
                ..Default::default()
            },
        )
        .unwrap();

        let mat = material::resolve("steel1018", &Overrides::default()).unwrap();
        let p = 1000.0; // N axial compression (-X on +X face)
        let study = Study {
            material: mat.clone(),
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![Fixture {
                label: "Base".into(),
                faces: vec![NEG_X],
                dofs: [true; 3],
            }],
            loads: vec![Load::Force {
                label: "Axial compression".into(),
                faces: vec![POS_X],
                force: [-p, 0.0, 0.0],
            }],
        };

        let res = solve_buckling(&mesh, &study, 2, &SolveOptions::default()).unwrap();
        let lam = res.critical_load_factor.expect("compression must buckle");
        assert!(lam > 0.0 && res.converged);

        // Analytical Euler fixed-free critical load: P_cr = pi^2 * E * I / (4 * L^2).
        let i_val = b * h.powi(3) / 12.0;
        let p_cr_euler =
            std::f64::consts::PI.powi(2) * mat.e_xy_mpa.value * i_val / (4.0 * len * len);
        let lam_euler = p_cr_euler / p;
        let ratio = lam / lam_euler;
        // Linear tets are stiffer in bending (especially 2 cells across thickness),
        // so FEM buckling load factor is above Euler by ~1.05x..1.6x.
        assert!(
            (0.8..=1.8).contains(&ratio),
            "buckling lam={lam:.2} vs Euler={lam_euler:.2} (ratio={ratio:.2})"
        );

        // Doubling the applied compressive load must halve lambda_cr exactly.
        let mut study2 = study;
        study2.loads = vec![Load::Force {
            label: "2x Axial".into(),
            faces: vec![POS_X],
            force: [-2.0 * p, 0.0, 0.0],
        }];
        let res2 = solve_buckling(&mesh, &study2, 1, &SolveOptions::default()).unwrap();
        let lam2 = res2.critical_load_factor.unwrap();
        assert!(
            ((lam / lam2) - 2.0).abs() < 1e-3,
            "expected 2x scaling, got {}",
            lam / lam2
        );
    }
}
