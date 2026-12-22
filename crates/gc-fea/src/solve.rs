//! Boundary conditions, assembly and the static solve.

use crate::elastic::{element_stiffness, gradients, internal_forces, mul6, strain, Elastic, M6};
use crate::linalg::{
    self, add, cross, norm, scale, sub, sym_eigen, Csr, SolveFail, SolveStats, V3,
};
use crate::material::{solid_fraction, Infill, Resolved};
use crate::mesh::TetMesh;
use crate::FeaError;
use serde::Serialize;
use std::time::Instant;

#[derive(Debug, Clone)]
pub struct Fixture {
    pub label: String,
    pub faces: Vec<u32>,
    /// Which part-frame directions are held (all three: a fixed face).
    pub dofs: [bool; 3],
}

#[derive(Debug, Clone)]
pub enum Load {
    /// A resultant force, N, spread over the faces by area.
    Force {
        label: String,
        faces: Vec<u32>,
        force: V3,
    },
    /// Pressure, MPa; positive pushes into the faces.
    Pressure {
        label: String,
        faces: Vec<u32>,
        mpa: f64,
    },
    /// Gravity: the acceleration of gravity as a vector, mm/s² (−Z·g₀ for "down").
    Gravity { label: String, accel: V3 },
    /// The part accelerates at `accel`, mm/s²; the load is its inertia, −ρa.
    Acceleration { label: String, accel: V3 },
}

#[derive(Debug, Clone)]
pub struct Study {
    pub material: Resolved,
    /// Print up (the layer normal), part frame, unit.
    pub up: V3,
    pub infill: Option<Infill>,
    pub fixtures: Vec<Fixture>,
    pub loads: Vec<Load>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Solver {
    Auto,
    Cg,
    Cholesky,
}

#[derive(Debug, Clone)]
pub struct SolveOptions {
    pub solver: Solver,
    pub tol: f64,
    pub max_iter: usize,
    pub deadline: Option<Instant>,
    pub threads: usize,
}

impl Default for SolveOptions {
    fn default() -> Self {
        SolveOptions {
            solver: Solver::Auto,
            tol: 1e-9,
            max_iter: 50_000,
            deadline: None,
            threads: std::thread::available_parallelism()
                .map(|n| n.get().min(8))
                .unwrap_or(1),
        }
    }
}

/// Free DOFs at or under which the envelope Cholesky is used (Auto).
const DIRECT_MAX_DOFS: usize = 6_000;
const DIRECT_MAX_ENVELOPE: usize = 6_000_000;

#[derive(Debug, Clone, Serialize)]
pub struct Timings {
    pub assemble_ms: f64,
    pub solve_ms: f64,
    pub stress_ms: f64,
}

pub struct Solution {
    /// Nodal displacement, mm.
    pub disp: Vec<V3>,
    /// Element stress, MPa (smeared over infill when the infill model is on).
    pub stress: Vec<[f64; 6]>,
    /// Element stress in the printed material itself (σ / solid fraction), MPa.
    pub material_stress: Vec<[f64; 6]>,
    /// Volume-weighted nodal average of `material_stress`, MPa.
    pub node_stress: Vec<[f64; 6]>,
    pub solid_fraction: Option<Vec<f64>>,
    pub stats: SolveStats,
    pub free_dofs: usize,
    pub nnz: usize,
    /// Σ applied loads, N.
    pub applied: V3,
    /// Σ support reactions, N (equal and opposite to `applied` in equilibrium).
    pub reaction: V3,
    pub timings: Timings,
    /// Facet counts and areas each load and fixture landed on.
    pub coverage: Vec<Coverage>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Coverage {
    pub label: String,
    pub facets: usize,
    /// Mesh area the item acts on, mm².
    pub area_mm2: f64,
    pub nodes: usize,
    /// Force and pressure loads: how much of the load lands on nodes held in
    /// its direction and so goes straight into the support, %.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub held_pct: Option<f64>,
}

fn deadline_hit(d: Option<Instant>) -> bool {
    crate::cancel::cancelled() || d.is_some_and(|d| Instant::now() > d)
}

/// The share of a surface load that held nodes take, %. A load held entirely
/// stresses nothing: the run would report a perfectly safe part, so it is refused.
fn held_share(label: &str, held: f64, total: f64) -> Result<Option<f64>, FeaError> {
    let pct = if total > 0.0 {
        held / total * 100.0
    } else {
        0.0
    };
    if pct > 99.0 {
        return Err(FeaError::LoadHeld { load: label.into() });
    }
    Ok(Some((pct * 10.0).round() / 10.0))
}

/// Rigid motions the fixtures leave free, in words; empty when held.
fn free_motions(mesh: &TetMesh, fixed: &[bool]) -> Vec<String> {
    let nn = mesh.nodes.len();
    let mut c = [0.0; 3];
    for p in &mesh.nodes {
        c = add(c, *p);
    }
    c = scale(c, 1.0 / nn as f64);
    let rad = mesh
        .nodes
        .iter()
        .map(|p| norm(sub(*p, c)))
        .fold(0.0, f64::max)
        .max(1e-9);
    let mut g = vec![vec![0.0; 6]; 6];
    for (node, p) in mesh.nodes.iter().enumerate() {
        let r = scale(sub(*p, c), 1.0 / rad);
        for d in 0..3 {
            if !fixed[node * 3 + d] {
                continue;
            }
            // Displacement component d of each rigid mode at this node.
            let mut m = [0.0; 6];
            m[d] = 1.0;
            for (w, k) in (3..6).zip(0..3) {
                let mut omega = [0.0; 3];
                omega[k] = 1.0;
                m[w] = cross(omega, r)[d];
            }
            for a in 0..6 {
                for b in 0..6 {
                    g[a][b] += m[a] * m[b];
                }
            }
        }
    }
    let (vals, vecs) = sym_eigen(&g);
    let top = vals.last().copied().unwrap_or(0.0).max(1e-300);
    let axis_name = |v: V3| -> String {
        let n = norm(v).max(1e-300);
        let u = scale(v, 1.0 / n);
        for (k, name) in ["X", "Y", "Z"].iter().enumerate() {
            if u[k].abs() > 0.995 {
                return name.to_string();
            }
        }
        format!("[{:.2}, {:.2}, {:.2}]", u[0], u[1], u[2])
    };
    let mut out = Vec::new();
    for (i, &l) in vals.iter().enumerate() {
        if l > 1e-9 * top {
            continue;
        }
        let v: Vec<f64> = (0..6).map(|r| vecs[r][i]).collect();
        let t = [v[0], v[1], v[2]];
        let w = [v[3], v[4], v[5]];
        out.push(if norm(t) >= norm(w) {
            format!("slide along {}", axis_name(t))
        } else {
            format!("turn about {}", axis_name(w))
        });
    }
    out.sort();
    out.dedup();
    out
}

/// Nodes of boundary facets on any of `faces`.
fn face_nodes(mesh: &TetMesh, faces: &[u32]) -> (Vec<u32>, usize, f64) {
    let mut seen = vec![false; mesh.nodes.len()];
    let mut out = Vec::new();
    let (mut count, mut area) = (0, 0.0);
    for f in &mesh.boundary {
        if faces.contains(&f.face) {
            count += 1;
            area += norm(f.area);
            for &v in &f.nodes {
                if !seen[v as usize] {
                    seen[v as usize] = true;
                    out.push(v);
                }
            }
        }
    }
    (out, count, area)
}

pub fn solve(mesh: &TetMesh, study: &Study, o: &SolveOptions) -> Result<Solution, FeaError> {
    let nn = mesh.nodes.len();
    let ndof = nn * 3;
    let el_size = mesh.report.element_size.iter().product::<f64>().cbrt();
    let el_size_r = (el_size * 100.0).round() / 100.0;
    if study.fixtures.is_empty() {
        return Err(FeaError::NoFixture);
    }
    if study.loads.is_empty() {
        return Err(FeaError::NoLoad);
    }
    let mut coverage = Vec::new();

    // Fixtures
    let mut fixed = vec![false; ndof];
    for fx in &study.fixtures {
        if !fx.dofs.iter().any(|&d| d) {
            return Err(FeaError::Input(format!(
                "fixture `{}` holds no direction",
                fx.label
            )));
        }
        let (nodes, facets, area) = face_nodes(mesh, &fx.faces);
        if nodes.is_empty() {
            return Err(FeaError::EmptyFace {
                what: format!("fixture `{}`", fx.label),
                face: fx.faces.first().copied().unwrap_or(0),
                element_size: el_size_r,
            });
        }
        for v in &nodes {
            for d in 0..3 {
                if fx.dofs[d] {
                    fixed[*v as usize * 3 + d] = true;
                }
            }
        }
        coverage.push(Coverage {
            label: fx.label.clone(),
            facets,
            area_mm2: area,
            nodes: nodes.len(),
            held_pct: None,
        });
    }
    let motions = free_motions(mesh, &fixed);
    if !motions.is_empty() {
        return Err(FeaError::Floating { motions });
    }

    // Element data and material
    let rho = study.material.density_g_cm3.value * 1e-9; // t/mm³
    let el = Elastic {
        e_xy: study.material.e_xy_mpa.value,
        e_z: study.material.e_z_mpa.value,
        nu_xy: study.material.poisson_xy.value,
        nu_xz: study.material.poisson_xz.value,
        g_xz: study.material.g_xz_mpa.value,
    };
    let c: M6 = el
        .stiffness(study.up)
        .ok_or_else(|| FeaError::Material("these elastic constants describe no physical material (the stiffness is not positive definite): check E across layers and Poisson's ratio".into()))?;
    let t_asm = Instant::now();
    let mut geo = Vec::with_capacity(mesh.tets.len());
    for t in 0..mesh.tets.len() {
        let p = mesh.tets[t].map(|v| mesh.nodes[v as usize]);
        geo.push(gradients(p).ok_or(FeaError::NotPositiveDefinite)?);
    }
    let solid: Option<Vec<f64>> = match (&study.infill, &mesh.depth) {
        (Some(m), Some(d)) => Some(d.iter().map(|&x| solid_fraction(m, x, el_size)).collect()),
        (Some(_), None) => {
            return Err(FeaError::Input(
                "the infill model needs element depths: mesh with depth on".into(),
            ))
        }
        _ => None,
    };

    // Loads
    let mut f = vec![0.0; ndof];
    let mut applied = [0.0; 3];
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
                let mut nodes = std::collections::BTreeSet::new();
                let (mut held, mut total) = (0.0, 0.0);
                for b in &tris {
                    let share = norm(b.area) / area / 3.0;
                    for &v in &b.nodes {
                        nodes.insert(v);
                        for d in 0..3 {
                            let x = force[d] * share;
                            f[v as usize * 3 + d] += x;
                            total += x.abs();
                            if fixed[v as usize * 3 + d] {
                                held += x.abs();
                            }
                        }
                    }
                }
                applied = add(applied, *force);
                coverage.push(Coverage {
                    label: label.clone(),
                    facets: tris.len(),
                    area_mm2: area,
                    nodes: nodes.len(),
                    held_pct: held_share(label, held, total)?,
                });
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
                let mut nodes = std::collections::BTreeSet::new();
                let mut area = 0.0;
                let (mut held, mut total) = (0.0, 0.0);
                for b in &tris {
                    // The facet's own area vector: a staircase still gets the projected areas right.
                    let fv = scale(b.area, -mpa);
                    area += norm(b.area);
                    for &v in &b.nodes {
                        nodes.insert(v);
                        for d in 0..3 {
                            f[v as usize * 3 + d] += fv[d] / 3.0;
                            total += fv[d].abs() / 3.0;
                            if fixed[v as usize * 3 + d] {
                                held += fv[d].abs() / 3.0;
                            }
                        }
                    }
                    applied = add(applied, fv);
                }
                coverage.push(Coverage {
                    label: label.clone(),
                    facets: tris.len(),
                    area_mm2: area,
                    nodes: nodes.len(),
                    held_pct: held_share(label, held, total)?,
                });
            }
            Load::Gravity { accel, .. } | Load::Acceleration { accel, .. } => {
                let b = match load {
                    Load::Gravity { .. } => *accel,
                    _ => scale(*accel, -1.0),
                };
                for (t, tet) in mesh.tets.iter().enumerate() {
                    let s = solid.as_ref().map_or(1.0, |s| s[t]);
                    let w = rho * s * geo[t].1;
                    for &v in tet {
                        for d in 0..3 {
                            f[v as usize * 3 + d] += w * b[d] / 4.0;
                        }
                    }
                    applied = add(applied, scale(b, w));
                }
            }
        }
    }
    if f.iter().all(|&x| x == 0.0) {
        return Err(FeaError::NoLoad);
    }

    // Equation numbers for free DOFs
    let mut eq = vec![u32::MAX; ndof];
    let mut nfree = 0u32;
    for (i, e) in eq.iter_mut().enumerate() {
        if !fixed[i] {
            *e = nfree;
            nfree += 1;
        }
    }
    let nfree = nfree as usize;

    // Node adjacency → CSR pattern over free DOFs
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
    for (t, tet) in mesh.tets.iter().enumerate() {
        let (g, vol) = &geo[t];
        let mut cc = c;
        if let Some(s) = &solid {
            for row in cc.iter_mut() {
                for x in row.iter_mut() {
                    *x *= s[t];
                }
            }
        }
        let ke = element_stiffness(g, *vol, &cc);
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
                        let p = k
                            .pos(r as usize, col)
                            .expect("pattern holds every element coupling");
                        k.vals[p] += ke[a * 3 + da][b * 3 + db];
                    }
                }
            }
        }
        if t % 20_000 == 0 && deadline_hit(o.deadline) {
            if crate::cancel::cancelled() {
                return Err(FeaError::Cancelled);
            }
            return Err(FeaError::Timeout {
                phase: "assembling the stiffness matrix".into(),
            });
        }
    }
    let rhs: Vec<f64> = (0..ndof)
        .filter(|&i| eq[i] != u32::MAX)
        .map(|i| f[i])
        .collect();
    let assemble_ms = t_asm.elapsed().as_secs_f64() * 1e3;

    // Solve
    let t_solve = Instant::now();
    let direct = match o.solver {
        Solver::Cholesky => true,
        Solver::Cg => false,
        Solver::Auto => nfree <= DIRECT_MAX_DOFS,
    };
    let fail = |e: SolveFail| match e {
        SolveFail::NotConverged {
            iterations,
            residual,
            timed_out,
        } => {
            if crate::cancel::cancelled() {
                FeaError::Cancelled
            } else if timed_out {
                FeaError::Timeout {
                    phase: format!(
                        "iterating the solver ({iterations} iterations, residual {residual:.1e})"
                    ),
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
    };
    let (x, stats) = if direct {
        let kadj: Vec<Vec<u32>> = (0..k.n)
            .map(|i| k.cols[k.row_ptr[i]..k.row_ptr[i + 1]].to_vec())
            .collect();
        let perm = linalg::rcm(&kadj);
        if o.solver == Solver::Auto && linalg::envelope_size(&k, &perm) > DIRECT_MAX_ENVELOPE {
            linalg::pcg(&k, &rhs, o.tol, o.max_iter, o.deadline, o.threads).map_err(fail)?
        } else {
            linalg::skyline_cholesky(&k, &rhs, &perm).map_err(fail)?
        }
    } else {
        linalg::pcg(&k, &rhs, o.tol, o.max_iter, o.deadline, o.threads).map_err(fail)?
    };
    let solve_ms = t_solve.elapsed().as_secs_f64() * 1e3;
    if x.iter().any(|v| !v.is_finite()) {
        return Err(FeaError::NonFinite("the displacements".into()));
    }
    let mut disp = vec![[0.0; 3]; nn];
    for i in 0..ndof {
        if eq[i] != u32::MAX {
            disp[i / 3][i % 3] = x[eq[i] as usize];
        }
    }

    // Stresses, reactions, nodal recovery
    let t_st = Instant::now();
    let mut stress = Vec::with_capacity(mesh.tets.len());
    let mut material_stress = Vec::with_capacity(mesh.tets.len());
    let mut fint = vec![0.0; ndof];
    let mut node_acc = vec![[0.0; 6]; nn];
    let mut node_w = vec![0.0; nn];
    for (t, tet) in mesh.tets.iter().enumerate() {
        let (g, vol) = &geo[t];
        let u = tet.map(|v| disp[v as usize]);
        let s0 = mul6(&c, &strain(g, &u));
        let sf = solid.as_ref().map_or(1.0, |s| s[t]);
        let s = s0.map(|x| x * sf);
        let fi = internal_forces(g, *vol, &s);
        for a in 0..4 {
            for d in 0..3 {
                fint[tet[a] as usize * 3 + d] += fi[a][d];
            }
            for q in 0..6 {
                node_acc[tet[a] as usize][q] += s0[q] * vol;
            }
            node_w[tet[a] as usize] += vol;
        }
        stress.push(s);
        material_stress.push(s0);
    }
    // What the supports push on the part: K u − f at the held DOFs (Σ = −applied in equilibrium).
    let mut reaction = [0.0; 3];
    for i in 0..ndof {
        if fixed[i] {
            reaction[i % 3] += fint[i] - f[i];
        }
    }
    let node_stress: Vec<[f64; 6]> = node_acc
        .iter()
        .zip(&node_w)
        .map(|(a, w)| if *w > 0.0 { a.map(|x| x / w) } else { [0.0; 6] })
        .collect();
    if stress.iter().flatten().any(|v| !v.is_finite()) {
        return Err(FeaError::NonFinite("the stresses".into()));
    }
    let stress_ms = t_st.elapsed().as_secs_f64() * 1e3;
    Ok(Solution {
        disp,
        stress,
        material_stress,
        node_stress,
        solid_fraction: solid,
        stats,
        free_dofs: nfree,
        nnz: k.nnz(),
        applied,
        reaction,
        timings: Timings {
            assemble_ms,
            solve_ms,
            stress_ms,
        },
        coverage,
    })
}
