//! Linear elasticity on 4-node tetrahedra.
//!
//! Voigt order [xx, yy, zz, yz, xz, xy] with engineering shear strains, so
//! the 6×6 stiffness entries equal the tensor's C_ijkl.
//!
//! The material is transversely isotropic about the layer normal n: E_xy and
//! ν in the layer plane, E_z across it, ν_xz for the across-layer
//! contraction under in-plane load and G_xz for shear between layers. The
//! compliance is built in the layer frame, inverted, and rotated into the
//! part frame by the full fourth-order rotation (exact for any n).

use crate::linalg::{cross, invert, sub, sym_eigen, unit, V3};

pub type M6 = [[f64; 6]; 6];

/// Voigt index of tensor pair (i, j).
pub const fn voigt(i: usize, j: usize) -> usize {
    match (i, j) {
        (0, 0) => 0,
        (1, 1) => 1,
        (2, 2) => 2,
        (1, 2) | (2, 1) => 3,
        (0, 2) | (2, 0) => 4,
        _ => 5,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Elastic {
    pub e_xy: f64,
    pub e_z: f64,
    pub nu_xy: f64,
    pub nu_xz: f64,
    pub g_xz: f64,
}

/// An orthonormal frame [e1, e2, n] with n the layer normal.
pub fn layer_frame(n: V3) -> [V3; 3] {
    let n = unit(n).unwrap_or([0.0, 0.0, 1.0]);
    let helper = if n[2].abs() < 0.9 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let e1 = unit(cross(helper, n)).unwrap_or([1.0, 0.0, 0.0]);
    let e2 = cross(n, e1);
    [e1, e2, n]
}

impl Elastic {
    pub fn isotropic(e: f64, nu: f64) -> Elastic {
        Elastic {
            e_xy: e,
            e_z: e,
            nu_xy: nu,
            nu_xz: nu,
            g_xz: e / (2.0 * (1.0 + nu)),
        }
    }

    /// The 6×6 stiffness in the part frame for layer normal `n`; `None` when
    /// the constants are not positive definite (no physical material).
    pub fn stiffness(&self, n: V3) -> Option<M6> {
        let (e, ez, nu, nxz, g) = (self.e_xy, self.e_z, self.nu_xy, self.nu_xz, self.g_xz);
        let mut s = vec![vec![0.0; 6]; 6];
        s[0][0] = 1.0 / e;
        s[1][1] = 1.0 / e;
        s[2][2] = 1.0 / ez;
        s[0][1] = -nu / e;
        s[1][0] = -nu / e;
        s[0][2] = -nxz / e;
        s[2][0] = -nxz / e;
        s[1][2] = -nxz / e;
        s[2][1] = -nxz / e;
        s[3][3] = 1.0 / g;
        s[4][4] = 1.0 / g;
        s[5][5] = 2.0 * (1.0 + nu) / e;
        let c = invert(&s)?;
        let (vals, _) = sym_eigen(&c);
        if vals[0] <= 0.0 {
            return None;
        }
        // Rotate C_abcd (layer frame) into C_ijkl (part frame): R[a] is local axis a in part coordinates.
        let r = layer_frame(n);
        let full = |m: &Vec<Vec<f64>>, a: usize, b: usize, cc: usize, d: usize| {
            m[voigt(a, b)][voigt(cc, d)]
        };
        let mut out = [[0.0; 6]; 6];
        let pairs = [(0, 0), (1, 1), (2, 2), (1, 2), (0, 2), (0, 1)];
        for (big_i, &(i, j)) in pairs.iter().enumerate() {
            for (big_j, &(k, l)) in pairs.iter().enumerate() {
                let mut sum = 0.0;
                for a in 0..3 {
                    let ria = r[a][i];
                    if ria == 0.0 {
                        continue;
                    }
                    for b in 0..3 {
                        let rjb = r[b][j];
                        if rjb == 0.0 {
                            continue;
                        }
                        for cc in 0..3 {
                            let rkc = r[cc][k];
                            if rkc == 0.0 {
                                continue;
                            }
                            for (d, rd) in r.iter().enumerate() {
                                sum += ria * rjb * rkc * rd[l] * full(&c, a, b, cc, d);
                            }
                        }
                    }
                }
                out[big_i][big_j] = sum;
            }
        }
        Some(out)
    }
}

/// Shape-function gradients of a tetrahedron (rows: nodes) and its volume.
pub fn gradients(p: [V3; 4]) -> Option<([V3; 4], f64)> {
    let j = [sub(p[1], p[0]), sub(p[2], p[0]), sub(p[3], p[0])];
    // Columns of J are the edge vectors; grad N1..N3 are the rows of J⁻¹.
    let det = crate::linalg::dot(j[0], cross(j[1], j[2]));
    let vol = det / 6.0;
    if vol.is_nan() || vol <= 0.0 {
        return None;
    }
    // grad Nₐ is the dual basis vector: (e2 × e3)/det for N1, and so on.
    let g1 = cross(j[1], j[2]).map(|x| x / det);
    let g2 = cross(j[2], j[0]).map(|x| x / det);
    let g3 = cross(j[0], j[1]).map(|x| x / det);
    let g0 = [
        -(g1[0] + g2[0] + g3[0]),
        -(g1[1] + g2[1] + g3[1]),
        -(g1[2] + g2[2] + g3[2]),
    ];
    Some(([g0, g1, g2, g3], vol))
}

/// Strain (Voigt, engineering shear) from nodal displacements.
pub fn strain(g: &[V3; 4], u: &[V3; 4]) -> [f64; 6] {
    let mut e = [0.0; 6];
    for a in 0..4 {
        let (b, d) = (g[a], u[a]);
        e[0] += b[0] * d[0];
        e[1] += b[1] * d[1];
        e[2] += b[2] * d[2];
        e[3] += b[2] * d[1] + b[1] * d[2];
        e[4] += b[2] * d[0] + b[0] * d[2];
        e[5] += b[1] * d[0] + b[0] * d[1];
    }
    e
}

pub fn mul6(c: &M6, e: &[f64; 6]) -> [f64; 6] {
    let mut s = [0.0; 6];
    for i in 0..6 {
        s[i] = (0..6).map(|j| c[i][j] * e[j]).sum();
    }
    s
}

/// B matrix columns for node a: the strain from a unit displacement of node
/// a along each axis.
fn b_cols(g: V3) -> [[f64; 6]; 3] {
    [
        [g[0], 0.0, 0.0, 0.0, g[2], g[1]],
        [0.0, g[1], 0.0, g[2], 0.0, g[0]],
        [0.0, 0.0, g[2], g[1], g[0], 0.0],
    ]
}

/// The consistent 12×12 element stiffness V Bᵀ C B.
pub fn element_stiffness(g: &[V3; 4], vol: f64, c: &M6) -> [[f64; 12]; 12] {
    let mut bt = [[0.0; 6]; 12];
    for a in 0..4 {
        let cols = b_cols(g[a]);
        for d in 0..3 {
            bt[a * 3 + d] = cols[d];
        }
    }
    // CB columns
    let cb: Vec<[f64; 6]> = bt.iter().map(|col| mul6(c, col)).collect();
    let mut k = [[0.0; 12]; 12];
    for i in 0..12 {
        for j in i..12 {
            let v: f64 = (0..6).map(|q| bt[i][q] * cb[j][q]).sum::<f64>() * vol;
            k[i][j] = v;
            k[j][i] = v;
        }
    }
    k
}

/// Internal nodal forces V Bᵀ σ.
pub fn internal_forces(g: &[V3; 4], vol: f64, s: &[f64; 6]) -> [V3; 4] {
    let mut f = [[0.0; 3]; 4];
    for a in 0..4 {
        let cols = b_cols(g[a]);
        for d in 0..3 {
            f[a][d] = vol * (0..6).map(|q| cols[d][q] * s[q]).sum::<f64>();
        }
    }
    f
}

/// Von Mises equivalent of a Voigt stress.
pub fn von_mises(s: &[f64; 6]) -> f64 {
    let (a, b, c) = (s[0] - s[1], s[1] - s[2], s[2] - s[0]);
    (0.5 * (a * a + b * b + c * c) + 3.0 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5])).sqrt()
}

/// σ·n (traction on the plane with normal n).
pub fn traction(s: &[f64; 6], n: V3) -> V3 {
    [
        s[0] * n[0] + s[5] * n[1] + s[4] * n[2],
        s[5] * n[0] + s[1] * n[1] + s[3] * n[2],
        s[4] * n[0] + s[3] * n[1] + s[2] * n[2],
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isotropic_is_frame_free() {
        let el = Elastic::isotropic(200_000.0, 0.3);
        let a = el.stiffness([0.0, 0.0, 1.0]).unwrap();
        let b = el.stiffness([0.3, -0.5, 0.8]).unwrap();
        for i in 0..6 {
            for j in 0..6 {
                assert!(
                    (a[i][j] - b[i][j]).abs() < 1e-6 * a[0][0],
                    "{i}{j}: {} vs {}",
                    a[i][j],
                    b[i][j]
                );
            }
        }
        // λ + 2μ
        let lam = 200_000.0 * 0.3 / (1.3 * 0.4);
        let mu = 200_000.0 / 2.6;
        assert!((a[0][0] - (lam + 2.0 * mu)).abs() < 1e-6 * a[0][0]);
        assert!((a[3][3] - mu).abs() < 1e-6 * mu);
    }

    #[test]
    fn uniaxial_compliance_along_and_across() {
        let el = Elastic {
            e_xy: 2000.0,
            e_z: 1600.0,
            nu_xy: 0.35,
            nu_xz: 0.35,
            g_xz: 500.0,
        };
        for (n, axis, e) in [
            ([0.0, 0.0, 1.0], 2, 1600.0),
            ([0.0, 0.0, 1.0], 0, 2000.0),
            ([1.0, 0.0, 0.0], 0, 1600.0),
        ] {
            let c = el.stiffness(n).unwrap();
            let cv: Vec<Vec<f64>> = c.iter().map(|r| r.to_vec()).collect();
            let s = invert(&cv).unwrap();
            assert!((1.0 / s[axis][axis] - e).abs() < 1e-9 * e);
        }
    }
}
