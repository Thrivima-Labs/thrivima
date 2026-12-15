//! gc-fea behind gc-gen's [`Eval`]: the default structural evaluator.
//!
//! Each voxel of the design grid is split into the same six Kuhn
//! tetrahedra gc-fea's own mesher uses (they share the cube's main diagonal,
//! so neighbours conform), the element matrices come from gc-fea's
//! `element_stiffness`, and the system is solved by gc-fea's Jacobi PCG over
//! a CSR matrix of the free degrees of freedom. Densities scale each voxel's
//! stiffness by `emin + rho^p (1 - emin)` (SIMP); [`Density::Solid`] is unit
//! density everywhere, nothing interpolated.
//!
//! The grid path is isotropic (E, ν of the material in the layer plane): the
//! voxel grid has no build direction of its own. Safety factors are computed
//! by gc-fea's print criterion in [`crate::safety`], from this stress.
//!
//! Shape studies do not come through here: they mesh the deformed B-rep with
//! gc-fea's voxel mesher (`Shape::classify_points` on the server) and solve
//! it with `gc_fea::run`, so a candidate's stress is the stress of the body
//! that would ship (gc-features `shape_study`).

use crate::eval::{Bcs, Density, Eval, Field};
use gc_fea::elastic::{element_stiffness, gradients, mul6, strain, Elastic};
use gc_fea::linalg::{pcg, Csr, V3};

#[derive(Debug, Clone)]
pub struct FeaEval {
    pub threads: usize,
    pub max_iter: usize,
}

impl Default for FeaEval {
    fn default() -> Self {
        FeaEval {
            threads: std::thread::available_parallelism()
                .map(|n| n.get().min(8))
                .unwrap_or(1),
            max_iter: 20_000,
        }
    }
}

/// The six Kuhn tetrahedra of the unit cube, local corners (bit 0 = +x,
/// bit 1 = +y, bit 2 = +z), each positively oriented.
pub fn kuhn_tets() -> [[usize; 4]; 6] {
    let corner =
        |c: usize| -> V3 { [(c & 1) as f64, ((c >> 1) & 1) as f64, ((c >> 2) & 1) as f64] };
    let perms = [
        [1, 2, 4],
        [1, 4, 2],
        [2, 1, 4],
        [2, 4, 1],
        [4, 1, 2],
        [4, 2, 1],
    ];
    let mut out = [[0usize; 4]; 6];
    for (t, p) in perms.iter().enumerate() {
        let mut tet = [0, p[0], p[0] + p[1], 7];
        if gradients(tet.map(corner)).is_none() {
            tet.swap(1, 2);
        }
        out[t] = tet;
    }
    out
}

struct Unit {
    /// 24 × 24 stiffness of the unit cube (h = 1, E = 1), node order as
    /// `Grid::elem_nodes`.
    ke: Vec<f64>,
    /// Per tetrahedron: local corners, gradients at h = 1.
    tets: Vec<([usize; 4], [V3; 4])>,
    /// E = 1 constitutive matrix.
    c: gc_fea::elastic::M6,
}

fn unit(nu: f64) -> Unit {
    let corner =
        |c: usize| -> V3 { [(c & 1) as f64, ((c >> 1) & 1) as f64, ((c >> 2) & 1) as f64] };
    let c = Elastic::isotropic(1.0, nu)
        .stiffness([0.0, 0.0, 1.0])
        .expect("isotropic constants with ν < 0.5 are positive definite");
    let mut ke = vec![0.0; 24 * 24];
    let mut tets = Vec::with_capacity(6);
    for tet in kuhn_tets() {
        let (g, vol) = gradients(tet.map(corner)).expect("Kuhn tetrahedra are oriented");
        let k = element_stiffness(&g, vol, &c);
        for a in 0..4 {
            for da in 0..3 {
                for b in 0..4 {
                    for db in 0..3 {
                        ke[(3 * tet[a] + da) * 24 + 3 * tet[b] + db] += k[3 * a + da][3 * b + db];
                    }
                }
            }
        }
        tets.push((tet, g));
    }
    Unit { ke, tets, c }
}

fn stiff(rho: f32, bcs: &Bcs) -> f64 {
    let r = (rho as f64).clamp(0.0, 1.0);
    bcs.emin + r.powf(bcs.penal) * (1.0 - bcs.emin)
}

impl FeaEval {
    fn run(&self, density: Density<'_>, bcs: &Bcs) -> Field {
        let g = &bcs.grid;
        let ne = g.n_elems();
        let nn = g.n_nodes();
        let nd = 3 * nn;
        if let Density::Field(d) = density {
            assert_eq!(d.len(), ne, "density length must equal the element count");
        }
        let u1 = unit(bcs.material.nu);
        let e0h = bcs.material.e_mpa * g.h;
        let rho = |e: usize| density.at(e);
        // Solid density needs no interpolation: stiffness 1 exactly.
        let factor = |e: usize| match density {
            Density::Solid => 1.0,
            Density::Field(_) => stiff(rho(e), bcs),
        };
        let mut active = vec![true; ne];
        let mut fixed = vec![false; nd];
        for &d in &bcs.fixed_dofs {
            fixed[d] = true;
        }
        if bcs.void_cut > 0.0 {
            let mut live = vec![false; nn];
            for e in 0..ne {
                if rho(e) as f64 > bcs.void_cut {
                    for n in g.elem_nodes(e) {
                        live[n] = true;
                    }
                } else {
                    active[e] = false;
                }
            }
            for (n, l) in live.iter().enumerate() {
                if !l {
                    fixed[3 * n..3 * n + 3].fill(true);
                }
            }
        }
        // Free equation numbers.
        let mut eq = vec![u32::MAX; nd];
        let mut nfree = 0u32;
        for d in 0..nd {
            if !fixed[d] {
                eq[d] = nfree;
                nfree += 1;
            }
        }
        // Pattern: node-to-node through active elements.
        let mut adj: Vec<Vec<u32>> = vec![Vec::new(); nn];
        for e in 0..ne {
            if !active[e] {
                continue;
            }
            let ns = g.elem_nodes(e);
            for &a in &ns {
                adj[a].extend(ns.iter().map(|&b| b as u32));
            }
        }
        let mut rows: Vec<Vec<u32>> = Vec::with_capacity(nfree as usize);
        for (n, a) in adj.iter_mut().enumerate() {
            a.sort_unstable();
            a.dedup();
            for d in 0..3 {
                if eq[3 * n + d] == u32::MAX {
                    continue;
                }
                let mut r = Vec::with_capacity(a.len() * 3);
                for &m in a.iter() {
                    for k in 0..3 {
                        let q = eq[3 * m as usize + k];
                        if q != u32::MAX {
                            r.push(q);
                        }
                    }
                }
                rows.push(r);
            }
        }
        let mut k = Csr::from_pattern(rows);
        for e in 0..ne {
            if !active[e] {
                continue;
            }
            let s = e0h * factor(e);
            let ns = g.elem_nodes(e);
            for (a, &na) in ns.iter().enumerate() {
                for da in 0..3 {
                    let r = eq[3 * na + da];
                    if r == u32::MAX {
                        continue;
                    }
                    for (b, &nb) in ns.iter().enumerate() {
                        for db in 0..3 {
                            let c = eq[3 * nb + db];
                            if c == u32::MAX {
                                continue;
                            }
                            let p = k
                                .pos(r as usize, c)
                                .expect("pattern holds every element coupling");
                            k.vals[p] += s * u1.ke[(3 * a + da) * 24 + 3 * b + db];
                        }
                    }
                }
            }
        }
        let mut f = vec![0.0; nd];
        for (n, v) in &bcs.loads {
            for a in 0..3 {
                f[3 * n + a] += v[a];
            }
        }
        let rhs: Vec<f64> = (0..nd)
            .filter(|&d| eq[d] != u32::MAX)
            .map(|d| f[d])
            .collect();
        let tol = if bcs.tol > 0.0 { bcs.tol } else { 1e-6 };
        let (x, iterations, residual) = match pcg(&k, &rhs, tol, self.max_iter, None, self.threads)
        {
            Ok((x, st)) => (x, st.iterations, st.relative_residual),
            // Not converged within the limit: the optimisers read the residual
            // and decide; a non-positive-definite system (a floating island)
            // gives zero displacement and an infinite residual.
            Err(gc_fea::linalg::SolveFail::NotConverged {
                iterations,
                residual,
                ..
            }) => (vec![0.0; nfree as usize], iterations, residual),
            Err(gc_fea::linalg::SolveFail::NotPositiveDefinite) => {
                (vec![0.0; nfree as usize], 0, f64::INFINITY)
            }
        };
        let mut u = vec![0.0; nd];
        for d in 0..nd {
            if eq[d] != u32::MAX {
                u[d] = x[eq[d] as usize];
            }
        }
        let compliance: f64 = (0..nd).map(|d| f[d] * u[d]).sum();
        let mut energy = vec![0.0; ne];
        let mut stress = vec![[0.0; 6]; ne];
        for e in 0..ne {
            let ns = g.elem_nodes(e);
            let mut ue = [0.0; 24];
            for (c, &n) in ns.iter().enumerate() {
                ue[3 * c..3 * c + 3].copy_from_slice(&u[3 * n..3 * n + 3]);
            }
            let mut en = 0.0;
            for r in 0..24 {
                let row = &u1.ke[r * 24..r * 24 + 24];
                en += ue[r] * row.iter().zip(&ue).map(|(a, b)| a * b).sum::<f64>();
            }
            energy[e] = e0h * en;
            // Centroid stress: the six tetrahedra have equal volume, so the
            // element's average strain is their mean (gradients scale 1/h).
            let mut eps = [0.0; 6];
            for (tet, gr) in &u1.tets {
                let gs = gr.map(|v| v.map(|x| x / g.h));
                let ut = tet.map(|c| [ue[3 * c], ue[3 * c + 1], ue[3 * c + 2]]);
                let s = strain(&gs, &ut);
                for i in 0..6 {
                    eps[i] += s[i] / 6.0;
                }
            }
            let es = bcs.material.e_mpa * factor(e);
            stress[e] = mul6(&u1.c, &eps).map(|v| v * es);
        }
        Field {
            compliance,
            u,
            energy,
            stress,
            iterations,
            residual,
        }
    }
}

impl Eval for FeaEval {
    fn solve(&self, density: Density<'_>, bcs: &Bcs) -> Field {
        self.run(density, bcs)
    }
    fn name(&self) -> &'static str {
        "gc-fea (six Kuhn tetrahedra per voxel, Jacobi PCG)"
    }
}
