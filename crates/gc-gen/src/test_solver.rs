//! TEST SOLVER: a minimal linear-elastic voxel solver behind `Eval`.
//!
//! It exists so the optimisers can be built and tested before gc-fea lands;
//! when it does, gc-fea becomes the default `Eval` and this stays behind the
//! `test-solver` feature. The maths is the textbook one: 8-node trilinear
//! bricks, full 2x2x2 Gauss integration, matrix-free `K u` gathered per node
//! (so the result does not depend on the thread count), Jacobi-preconditioned
//! conjugate gradients. Fully integrated bricks are stiff in bending (shear
//! locking); the beam test states how far that puts us from Euler-Bernoulli.

use crate::eval::{Bcs, Density, Eval, Field, Grid};

/// Unit-cube (h = 1, E = 1) element stiffness, 24 x 24, row-major.
pub fn unit_ke(nu: f64) -> Vec<f64> {
    let d = d_matrix(nu);
    let g = 1.0 / 3f64.sqrt();
    let mut ke = vec![0.0; 24 * 24];
    for gp in 0..8 {
        let xi = [
            if gp & 1 == 1 { g } else { -g },
            if gp & 2 == 2 { g } else { -g },
            if gp & 4 == 4 { g } else { -g },
        ];
        let b = b_matrix(xi, 1.0);
        // detJ = (h/2)^3 = 1/8, Gauss weights are 1.
        for r in 0..24 {
            for c in 0..24 {
                let mut s = 0.0;
                for i in 0..6 {
                    for j in 0..6 {
                        s += b[i][r] * d[i][j] * b[j][c];
                    }
                }
                ke[r * 24 + c] += s / 8.0;
            }
        }
    }
    ke
}

/// Isotropic constitutive matrix for E = 1 (Voigt, engineering shear).
pub fn d_matrix(nu: f64) -> [[f64; 6]; 6] {
    let lam = nu / ((1.0 + nu) * (1.0 - 2.0 * nu));
    let mu = 1.0 / (2.0 * (1.0 + nu));
    let mut d = [[0.0; 6]; 6];
    for i in 0..3 {
        for j in 0..3 {
            d[i][j] = lam;
        }
        d[i][i] = lam + 2.0 * mu;
        d[i + 3][i + 3] = mu;
    }
    d
}

/// Strain-displacement matrix (6 x 24) at natural coordinates `xi` of a cube
/// of edge `h`. Node order: bit 0 = +x, bit 1 = +y, bit 2 = +z.
pub fn b_matrix(xi: [f64; 3], h: f64) -> [[f64; 24]; 6] {
    let mut b = [[0.0; 24]; 6];
    for c in 0..8 {
        let s = [
            if c & 1 == 1 { 1.0 } else { -1.0 },
            if c & 2 == 2 { 1.0 } else { -1.0 },
            if c & 4 == 4 { 1.0 } else { -1.0 },
        ];
        let f = |a: usize| 1.0 + xi[a] * s[a];
        // dN/dx = (2/h) dN/dxi.
        let dx = 2.0 / h * s[0] * f(1) * f(2) / 8.0;
        let dy = 2.0 / h * s[1] * f(0) * f(2) / 8.0;
        let dz = 2.0 / h * s[2] * f(0) * f(1) / 8.0;
        let k = 3 * c;
        b[0][k] = dx;
        b[1][k + 1] = dy;
        b[2][k + 2] = dz;
        b[3][k + 1] = dz;
        b[3][k + 2] = dy;
        b[4][k] = dz;
        b[4][k + 2] = dx;
        b[5][k] = dy;
        b[5][k + 1] = dx;
    }
    b
}

/// The internal solver. `tol` is the relative residual `|r| / |f|`.
pub struct TestSolver {
    pub tol: f64,
    pub max_iter: usize,
    pub threads: usize,
}

impl Default for TestSolver {
    fn default() -> Self {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
            .min(8);
        TestSolver {
            tol: 1e-6,
            max_iter: 20_000,
            threads,
        }
    }
}

/// Element stiffness scale `E(rho) / E0`.
fn stiff(rho: f32, bcs: &Bcs) -> f64 {
    let r = (rho as f64).clamp(0.0, 1.0);
    bcs.emin + r.powf(bcs.penal) * (1.0 - bcs.emin)
}

struct Op<'a> {
    grid: &'a Grid,
    ke: &'a [f64],
    /// E0 * h * E(rho)/E0 per element; 0 for dropped elements.
    scale: Vec<f64>,
    /// True for constrained (or dropped) dofs.
    fixed: Vec<bool>,
    threads: usize,
}

impl Op<'_> {
    fn apply_node(&self, n: usize, x: &[f64], out: &mut [f64]) {
        let g = self.grid;
        let (i, j, k) = g.node_ijk(n);
        let mut acc = [0.0; 3];
        for c in 0..8usize {
            let (a, b, cc) = (c & 1, (c >> 1) & 1, (c >> 2) & 1);
            // Element whose local corner `c` is this node.
            if i < a || j < b || k < cc {
                continue;
            }
            let (ei, ej, ek) = (i - a, j - b, k - cc);
            if ei >= g.nx || ej >= g.ny || ek >= g.nz {
                continue;
            }
            let e = g.elem(ei, ej, ek);
            let s = self.scale[e];
            if s == 0.0 {
                continue;
            }
            let nodes = g.elem_nodes(e);
            for (m, &nm) in nodes.iter().enumerate() {
                let xm = &x[3 * nm..3 * nm + 3];
                for r in 0..3 {
                    let row = &self.ke[(3 * c + r) * 24 + 3 * m..(3 * c + r) * 24 + 3 * m + 3];
                    acc[r] += s * (row[0] * xm[0] + row[1] * xm[1] + row[2] * xm[2]);
                }
            }
        }
        out.copy_from_slice(&acc);
    }

    /// `y = P K P x + (I - P) x`, P zeroing fixed dofs.
    fn apply(&self, x: &[f64], y: &mut [f64]) {
        const CH: usize = 1024;
        let nn = self.grid.n_nodes();
        let run = |start: usize, ys: &mut [f64]| {
            for (q, out) in ys.chunks_mut(3).enumerate() {
                self.apply_node(start + q, x, out);
            }
        };
        if self.threads <= 1 || nn < 2 * CH {
            run(0, y);
        } else {
            let mut chunks: Vec<(usize, &mut [f64])> = y
                .chunks_mut(3 * CH)
                .enumerate()
                .map(|(c, s)| (c * CH, s))
                .collect();
            let per = chunks.len().div_ceil(self.threads);
            std::thread::scope(|sc| {
                while !chunks.is_empty() {
                    let take = per.min(chunks.len());
                    let batch: Vec<_> = chunks.drain(..take).collect();
                    sc.spawn(move || {
                        for (start, ys) in batch {
                            run(start, ys);
                        }
                    });
                }
            });
        }
        for (d, f) in self.fixed.iter().enumerate() {
            if *f {
                y[d] = x[d];
            }
        }
    }
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    // Fixed-order blocked sum: deterministic and a little more accurate.
    a.chunks(1024)
        .zip(b.chunks(1024))
        .map(|(x, y)| x.iter().zip(y).map(|(p, q)| p * q).sum::<f64>())
        .sum()
}

impl TestSolver {
    /// Solve with an optional initial guess (warm start between iterations of
    /// an optimiser; deterministic because it is an explicit input).
    pub fn solve_from(&self, density: &[f32], bcs: &Bcs, guess: Option<&[f64]>) -> Field {
        let g = &bcs.grid;
        let ne = g.n_elems();
        let nd = 3 * g.n_nodes();
        assert_eq!(
            density.len(),
            ne,
            "density length must equal the element count"
        );
        let ke = unit_ke(bcs.material.nu);
        let e0h = bcs.material.e_mpa * g.h;
        let mut scale: Vec<f64> = density.iter().map(|&r| e0h * stiff(r, bcs)).collect();
        let mut fixed = vec![false; nd];
        for &d in &bcs.fixed_dofs {
            fixed[d] = true;
        }
        if bcs.void_cut > 0.0 {
            let mut live = vec![false; g.n_nodes()];
            for e in 0..ne {
                if density[e] as f64 > bcs.void_cut {
                    for n in g.elem_nodes(e) {
                        live[n] = true;
                    }
                }
            }
            for e in 0..ne {
                if density[e] as f64 <= bcs.void_cut {
                    scale[e] = 0.0;
                }
            }
            for (n, l) in live.iter().enumerate() {
                if !l {
                    fixed[3 * n] = true;
                    fixed[3 * n + 1] = true;
                    fixed[3 * n + 2] = true;
                }
            }
        }
        let mut f = vec![0.0; nd];
        for (n, v) in &bcs.loads {
            for a in 0..3 {
                f[3 * n + a] += v[a];
            }
        }
        for d in 0..nd {
            if fixed[d] {
                f[d] = 0.0;
            }
        }
        let op = Op {
            grid: g,
            ke: &ke,
            scale,
            fixed,
            threads: self.threads,
        };
        // Jacobi diagonal.
        let mut diag = vec![0.0; nd];
        for e in 0..ne {
            let s = op.scale[e];
            if s == 0.0 {
                continue;
            }
            for (c, n) in g.elem_nodes(e).iter().enumerate() {
                for r in 0..3 {
                    diag[3 * n + r] += s * ke[(3 * c + r) * 25];
                }
            }
        }
        for d in 0..nd {
            if op.fixed[d] || diag[d] <= 0.0 {
                diag[d] = 1.0;
            }
        }
        let mut u = match guess {
            Some(x) if x.len() == nd => x
                .iter()
                .enumerate()
                .map(|(d, v)| if op.fixed[d] { 0.0 } else { *v })
                .collect(),
            _ => vec![0.0; nd],
        };
        let fnorm = dot(&f, &f).sqrt();
        let mut iterations = 0;
        let mut residual = 0.0;
        if fnorm > 0.0 {
            let mut r = vec![0.0; nd];
            op.apply(&u, &mut r);
            for d in 0..nd {
                r[d] = f[d] - r[d];
            }
            let mut z: Vec<f64> = r.iter().zip(&diag).map(|(a, b)| a / b).collect();
            let mut p = z.clone();
            let mut rz = dot(&r, &z);
            let mut q = vec![0.0; nd];
            residual = dot(&r, &r).sqrt() / fnorm;
            let tol = if bcs.tol > 0.0 { bcs.tol } else { self.tol };
            while residual > tol && iterations < self.max_iter {
                op.apply(&p, &mut q);
                let alpha = rz / dot(&p, &q);
                for d in 0..nd {
                    u[d] += alpha * p[d];
                    r[d] -= alpha * q[d];
                }
                for d in 0..nd {
                    z[d] = r[d] / diag[d];
                }
                let rz2 = dot(&r, &z);
                let beta = rz2 / rz;
                rz = rz2;
                for d in 0..nd {
                    p[d] = z[d] + beta * p[d];
                }
                iterations += 1;
                residual = dot(&r, &r).sqrt() / fnorm;
            }
        }
        let compliance = dot(&f, &u);
        // Per-element energy at unit density and centroid stress.
        let dmat = d_matrix(bcs.material.nu);
        let bc = b_matrix([0.0; 3], g.h);
        let mut energy = vec![0.0; ne];
        let mut stress = vec![[0.0; 6]; ne];
        for e in 0..ne {
            let nodes = g.elem_nodes(e);
            let mut ue = [0.0; 24];
            for (c, n) in nodes.iter().enumerate() {
                ue[3 * c..3 * c + 3].copy_from_slice(&u[3 * n..3 * n + 3]);
            }
            let mut en = 0.0;
            for rr in 0..24 {
                let row = &ke[rr * 24..rr * 24 + 24];
                let kv: f64 = row.iter().zip(&ue).map(|(a, b)| a * b).sum();
                en += ue[rr] * kv;
            }
            energy[e] = e0h * en;
            let mut eps = [0.0; 6];
            for (i, ep) in eps.iter_mut().enumerate() {
                *ep = bc[i].iter().zip(&ue).map(|(a, b)| a * b).sum();
            }
            let es = bcs.material.e_mpa * stiff(density[e], bcs);
            for i in 0..6 {
                stress[e][i] = es * (0..6).map(|j| dmat[i][j] * eps[j]).sum::<f64>();
            }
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

impl Eval for TestSolver {
    fn solve(&self, density: Density<'_>, bcs: &Bcs) -> Field {
        let rho = density.to_vec(bcs.grid.n_elems());
        self.solve_from(&rho, bcs, bcs.warm_start.as_deref().map(|v| v.as_slice()))
    }
    fn name(&self) -> &'static str {
        "gc-gen test solver (trilinear hex, Jacobi PCG)"
    }
}
