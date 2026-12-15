//! The 3D-printing strength criterion, in the layer frame.
//!
//! For each element, with n the layer normal (print up) and σ the stress in
//! the printed material:
//!
//! - σ_nn = nᵀσn, the stress across layers; τ = |σn − σ_nn n|, the shear
//!   between layers;
//! - layer bond: u_layer = √((max(σ_nn, 0) / Y_z)² + (τ / S_z)²), with
//!   S_z = Y_z / √3 — a quadratic delamination interaction; compression
//!   across layers does not open the bond, so only tension counts;
//! - filament: u_filament = σ_vm / Y_xy (the 3D von Mises stress against the
//!   in-plane strength, which also covers compression across layers);
//! - utilisation u = max(u_layer, u_filament), safety factor 1/u.
//!
//! In pure tension across layers this is σ/Y_z; along layers σ/Y_xy.
//!
//! The orientation study rotates n, not the stress: loads and fixtures live
//! in the part frame, so σ is the same tensor whichever way the part is
//! printed — exactly so for an isotropic stiffness, and up to the stress
//! redistribution the E_z/E_xy difference causes otherwise (the study
//! re-solves its best candidate to measure that).

use crate::elastic::{traction, von_mises};
use crate::linalg::{dot, norm, scale, sub, unit, V3};
use crate::material::Resolved;
use crate::mesh::TetMesh;
use serde::Serialize;

/// The largest safety factor reported (unloaded material is "≥ 100").
pub const SF_CAP: f64 = 100.0;
/// The largest safety factor the colour field shows: above 10 nothing is near
/// failing, and a range to 100 would squeeze the part that matters into one colour.
pub const SF_FIELD_CAP: f64 = 10.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// The layer bond in tension across layers.
    LayerTension,
    /// The layer bond in shear between layers.
    LayerShear,
    /// The filament itself (von Mises against the in-plane strength).
    Filament,
}

impl Mode {
    pub fn words(self) -> &'static str {
        match self {
            Mode::LayerTension => "the layer bond in tension across layers",
            Mode::LayerShear => "the layer bond in shear between layers",
            Mode::Filament => "the material along the layers (von Mises)",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Strengths {
    pub y_xy: f64,
    pub y_z: f64,
    pub s_z: f64,
}

impl Strengths {
    pub fn of(m: &Resolved) -> Strengths {
        Strengths {
            y_xy: m.yield_xy_mpa.value,
            y_z: m.yield_z_mpa.value,
            s_z: m.shear_z_mpa.value,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Utilisation {
    pub u: f64,
    pub u_layer: f64,
    pub u_filament: f64,
    pub sigma_nn: f64,
    pub tau: f64,
    pub von_mises: f64,
    pub mode: Mode,
}

pub fn utilisation(s: &[f64; 6], n: V3, k: &Strengths) -> Utilisation {
    let t = traction(s, n);
    let snn = dot(t, n);
    let tau = norm(sub(t, scale(n, snn)));
    let vm = von_mises(s);
    let a = snn.max(0.0) / k.y_z;
    let b = tau / k.s_z;
    let u_layer = (a * a + b * b).sqrt();
    let u_fil = vm / k.y_xy;
    let (u, mode) = if u_layer > u_fil {
        (
            u_layer,
            if a >= b {
                Mode::LayerTension
            } else {
                Mode::LayerShear
            },
        )
    } else {
        (u_fil, Mode::Filament)
    };
    Utilisation {
        u,
        u_layer,
        u_filament: u_fil,
        sigma_nn: snn,
        tau,
        von_mises: vm,
        mode,
    }
}

pub fn safety(u: f64) -> f64 {
    if u > 0.0 {
        (1.0 / u).min(SF_CAP)
    } else {
        SF_CAP
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Spot {
    pub element: usize,
    /// Element centroid, part frame, mm.
    pub at: V3,
    /// Height above the bed in this orientation, mm.
    pub print_height_mm: f64,
    pub von_mises_mpa: f64,
    pub sigma_across_layers_mpa: f64,
    pub shear_between_layers_mpa: f64,
    pub utilisation: f64,
    pub safety_factor: f64,
    pub mode: Mode,
}

#[derive(Debug, Clone, Serialize)]
pub struct Band {
    /// Print height of the band, mm above the bed: [from, to].
    pub from_mm: f64,
    pub to_mm: f64,
    pub worst: Spot,
}

#[derive(Debug, Clone, Serialize)]
pub struct Evaluation {
    pub up: V3,
    pub min_safety_factor: f64,
    pub critical: Spot,
    pub critical_band: Band,
    /// Total print height in this orientation, mm.
    pub print_height_mm: f64,
    pub band_mm: f64,
    pub worst: Vec<Spot>,
    /// Per element (for fields).
    #[serde(skip)]
    pub per_element: Vec<Utilisation>,
}

fn spot(mesh: &TetMesh, e: usize, u: &Utilisation, n: V3, zmin: f64) -> Spot {
    let c = mesh.centroid(e);
    Spot {
        element: e,
        at: c,
        print_height_mm: dot(c, n) - zmin,
        von_mises_mpa: u.von_mises,
        sigma_across_layers_mpa: u.sigma_nn,
        shear_between_layers_mpa: u.tau,
        utilisation: u.u,
        safety_factor: safety(u.u),
        mode: u.mode,
    }
}

/// The criterion over every element for print-up `n`.
pub fn evaluate(mesh: &TetMesh, material_stress: &[[f64; 6]], n: V3, k: &Strengths) -> Evaluation {
    let n = unit(n).unwrap_or([0.0, 0.0, 1.0]);
    let per: Vec<Utilisation> = material_stress
        .iter()
        .map(|s| utilisation(s, n, k))
        .collect();
    let (zmin, zmax) = mesh
        .nodes
        .iter()
        .map(|p| dot(*p, n))
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), z| {
            (a.min(z), b.max(z))
        });
    let band = mesh.report.element_size.iter().product::<f64>().cbrt();
    let crit = (0..per.len())
        .max_by(|&a, &b| per[a].u.total_cmp(&per[b].u))
        .unwrap_or(0);
    let critical = spot(mesh, crit, &per[crit], n, zmin);
    let bi = ((critical.print_height_mm / band).floor()).max(0.0);
    let critical_band = Band {
        from_mm: bi * band,
        to_mm: ((bi + 1.0) * band).min(zmax - zmin),
        worst: critical.clone(),
    };
    let mut order: Vec<usize> = (0..per.len()).collect();
    order.sort_by(|&a, &b| per[b].u.total_cmp(&per[a].u));
    let worst = order
        .iter()
        .take(5)
        .map(|&e| spot(mesh, e, &per[e], n, zmin))
        .collect();
    Evaluation {
        up: n,
        min_safety_factor: safety(per[crit].u),
        critical,
        critical_band,
        print_height_mm: zmax - zmin,
        band_mm: band,
        worst,
        per_element: per,
    }
}

/// A way to put the part on the bed: a rotation from the part as modelled
/// (its +Z up), or a part-frame up direction.
#[derive(Debug, Clone, Serialize)]
pub struct Candidate {
    pub label: String,
    /// The part-frame direction that ends up pointing up.
    pub up: V3,
}

fn rot_axis(axis: usize, deg: f64) -> [[f64; 3]; 3] {
    let (s, c) = deg.to_radians().sin_cos();
    let (s, c) = (
        if s.abs() < 1e-15 { 0.0 } else { s },
        if c.abs() < 1e-15 { 0.0 } else { c },
    );
    match axis {
        0 => [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]],
        1 => [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]],
        _ => [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]],
    }
}

/// The part-frame up after rotating the part by `deg` about printer axis `axis` (0 = X).
pub fn up_after(axis: usize, deg: f64) -> V3 {
    // World up in part coordinates is Rᵀ e_z: row 2 of R.
    let r = rot_axis(axis, deg);
    [r[2][0], r[2][1], r[2][2]]
}

fn axis_label(v: V3) -> String {
    for (k, n) in ["X", "Y", "Z"].iter().enumerate() {
        if (v[k].abs() - 1.0).abs() < 1e-9 {
            return format!("{}{n}", if v[k] > 0.0 { "+" } else { "−" });
        }
    }
    format!("[{:.3}, {:.3}, {:.3}]", v[0], v[1], v[2])
}

/// As modelled, and 90° steps about the printer's X and Y (turning about Z
/// keeps the same layers, so it is not a separate candidate).
pub fn default_candidates() -> Vec<Candidate> {
    let mut v = vec![Candidate {
        label: "as modelled (part +Z up)".into(),
        up: [0.0, 0.0, 1.0],
    }];
    for (axis, name) in [(0, "X"), (1, "Y")] {
        for deg in [90.0, 180.0, -90.0] {
            let up = up_after(axis, deg);
            v.push(Candidate {
                label: format!("rotate {deg}° about {name} (part {} up)", axis_label(up)),
                up,
            });
        }
    }
    v
}

pub fn candidate(label: Option<String>, up: V3) -> Candidate {
    let up = unit(up).unwrap_or([0.0, 0.0, 1.0]);
    Candidate {
        label: label.unwrap_or_else(|| format!("part {} up", axis_label(up))),
        up,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StudyRow {
    pub label: String,
    pub up: V3,
    pub min_safety_factor: f64,
    pub critical_height_mm: f64,
    pub print_height_mm: f64,
    pub mode: Mode,
    /// Labels of other candidates with the same layer planes (up = ±this up).
    pub same_layers_as: Option<String>,
}

pub struct OrientationStudy {
    pub rows: Vec<StudyRow>,
    pub current: StudyRow,
    pub best: usize,
}

pub fn orientation_study(
    mesh: &TetMesh,
    material_stress: &[[f64; 6]],
    k: &Strengths,
    current_up: V3,
    candidates: &[Candidate],
) -> OrientationStudy {
    let row = |label: &str, up: V3| {
        let ev = evaluate(mesh, material_stress, up, k);
        StudyRow {
            label: label.into(),
            up: ev.up,
            min_safety_factor: ev.min_safety_factor,
            critical_height_mm: ev.critical.print_height_mm,
            print_height_mm: ev.print_height_mm,
            mode: ev.critical.mode,
            same_layers_as: None,
        }
    };
    let current = row("as set up", current_up);
    let mut rows: Vec<StudyRow> = Vec::new();
    for c in candidates {
        let mut r = row(&c.label, c.up);
        if let Some(prev) = rows
            .iter()
            .find(|p| dot(p.up, r.up).abs() > 1.0 - 1e-9 && p.same_layers_as.is_none())
        {
            r.same_layers_as = Some(prev.label.clone());
        }
        rows.push(r);
    }
    // The first of equally good candidates (ties are common: ±90° about X and Y
    // often both put a load in the layer plane), so the answer is stable.
    let top = rows
        .iter()
        .filter(|r| r.same_layers_as.is_none())
        .map(|r| r.min_safety_factor)
        .fold(0.0, f64::max);
    let best = (0..rows.len())
        .find(|&i| {
            rows[i].same_layers_as.is_none() && rows[i].min_safety_factor >= top * (1.0 - 1e-9)
        })
        .unwrap_or(0);
    OrientationStudy {
        rows,
        current,
        best,
    }
}
