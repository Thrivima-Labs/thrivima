//! Safety factor with a 3D-print layer criterion: gc-fea's own
//! ([`gc_fea::print::utilisation`]), so a generative study and `POST …/fea`
//! compute the same number from the same stress. Per element:
//!   u = max( √((max(σ_nn, 0)/Y_z)² + (τ_layer/S_z)²),  σ_vm / Y_xy )
//! with n the build direction (the layer normal), and SF_e = 1/u, capped at
//! [`gc_fea::print::SF_CAP`]. The part's safety factor is the smallest SF_e
//! over solid elements. (gc-gen used to carry its own stand-in without the
//! shear term; it is gone, so there is one implementation and one answer.)

use serde::{Deserialize, Serialize};

use crate::eval::{Field, Material};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Safety {
    pub safety_factor: f64,
    /// "in-layer (von Mises)" or "inter-layer (normal across layers)".
    pub governing: String,
    pub max_von_mises_mpa: f64,
    pub max_layer_tension_mpa: f64,
    /// Centre of the critical element, mm.
    pub critical_at: [f64; 3],
    pub critical_element: usize,
}

/// Stress tensor component along unit direction `d`: d^T sigma d.
pub fn normal_along(s: &[f64; 6], d: [f64; 3]) -> f64 {
    let [xx, yy, zz, yz, xz, xy] = *s;
    d[0] * d[0] * xx
        + d[1] * d[1] * yy
        + d[2] * d[2] * zz
        + 2.0 * (d[1] * d[2] * yz + d[0] * d[2] * xz + d[0] * d[1] * xy)
}

/// `scale[e]` multiplies element strengths (1 for solid; a lattice's
/// knock-down `C rho^m` for graded cells). Elements with `scale == 0` are
/// skipped (void). `stress_div[e]` converts the element's average stress to
/// the stress in its material (1 for solid, the solid fraction for partly
/// filled boundary elements).
pub fn layer_safety(
    field: &Field,
    material: &Material,
    build_dir: [f64; 3],
    scale: &[f64],
    stress_div: &[f64],
    centre: impl Fn(usize) -> [f64; 3],
) -> Safety {
    let k = material.strengths();
    let mut best = Safety {
        safety_factor: f64::INFINITY,
        ..Default::default()
    };
    for e in 0..field.stress.len() {
        if scale[e] <= 0.0 {
            continue;
        }
        let div = stress_div[e].max(1e-6);
        let s: [f64; 6] = field.stress[e].map(|v| v / div);
        let ut = gc_fea::print::utilisation(&s, build_dir, &k);
        best.max_von_mises_mpa = best.max_von_mises_mpa.max(ut.von_mises);
        best.max_layer_tension_mpa = best.max_layer_tension_mpa.max(ut.sigma_nn.max(0.0));
        // A lattice cell's strength is knocked down by `scale`.
        let sf = gc_fea::print::safety(ut.u / scale[e]);
        if sf < best.safety_factor {
            best.safety_factor = sf;
            best.governing = governing_words(ut.mode).into();
            best.critical_at = centre(e);
            best.critical_element = e;
        }
    }
    if !best.safety_factor.is_finite() {
        best.safety_factor = gc_fea::print::SF_CAP;
        best.governing = "unloaded".into();
    }
    best
}

/// Utilisation (1 / safety factor) of one stress state, gc-fea's criterion.
pub fn utilisation(s: &[f64; 6], build_dir: [f64; 3], material: &Material) -> f64 {
    gc_fea::print::utilisation(s, build_dir, &material.strengths()).u
}

pub fn governing_words(m: gc_fea::print::Mode) -> &'static str {
    match m {
        gc_fea::print::Mode::Filament => "in-layer (von Mises)",
        gc_fea::print::Mode::LayerTension => "inter-layer (tension across layers)",
        gc_fea::print::Mode::LayerShear => "inter-layer (shear between layers)",
    }
}

/// Eigenvalues (descending) and eigenvectors of a symmetric 3x3 stress
/// tensor, by cyclic Jacobi rotations.
pub fn principal(s: &[f64; 6]) -> ([f64; 3], [[f64; 3]; 3]) {
    let [xx, yy, zz, yz, xz, xy] = *s;
    let mut a = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..30 {
        let off = a[0][1].abs() + a[0][2].abs() + a[1][2].abs();
        if off < 1e-12 * (a[0][0].abs() + a[1][1].abs() + a[2][2].abs() + 1e-30) {
            break;
        }
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            if a[p][q].abs() < 1e-300 {
                continue;
            }
            let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
            let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
            let t = if theta == 0.0 { 1.0 } else { t };
            let c = 1.0 / (t * t + 1.0).sqrt();
            let sn = t * c;
            for k in 0..3 {
                let (akp, akq) = (a[k][p], a[k][q]);
                a[k][p] = c * akp - sn * akq;
                a[k][q] = sn * akp + c * akq;
            }
            for k in 0..3 {
                let (apk, aqk) = (a[p][k], a[q][k]);
                a[p][k] = c * apk - sn * aqk;
                a[q][k] = sn * apk + c * aqk;
            }
            for row in v.iter_mut() {
                let (vp, vq) = (row[p], row[q]);
                row[p] = c * vp - sn * vq;
                row[q] = sn * vp + c * vq;
            }
        }
    }
    let mut idx = [0usize, 1, 2];
    idx.sort_by(|&i, &j| a[j][j].total_cmp(&a[i][i]));
    let vals = idx.map(|i| a[i][i]);
    let vecs = idx.map(|i| [v[0][i], v[1][i], v[2][i]]);
    (vals, vecs)
}
