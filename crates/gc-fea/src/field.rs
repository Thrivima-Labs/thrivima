//! Fields for the viewport: nodal values sampled at display-mesh vertices,
//! with legends and probes.
//!
//! Displacement is nodal in the element itself, so its value at a display
//! vertex is the element's own (linear) interpolation. Stresses are constant
//! per element; they are averaged to nodes by volume first, then
//! interpolated the same way. A display vertex just outside the staircase is
//! given the nearest element's values (barycentric weights clamped).

use crate::elastic::von_mises;
use crate::linalg::{norm, V3};
use crate::mesh::TetMesh;
use crate::print::{safety, utilisation, Strengths, SF_FIELD_CAP};
use crate::FeaError;
use serde::Serialize;

/// Per-node scalar and vector fields.
pub struct NodalFields {
    pub von_mises: Vec<f64>,
    pub displacement: Vec<V3>,
    pub displacement_mag: Vec<f64>,
    pub safety_factor: Vec<f64>,
    /// Stress across layers (σ_nn), MPa.
    pub sigma_layer: Vec<f64>,
}

pub fn nodal(node_stress: &[[f64; 6]], disp: &[V3], up: V3, k: &Strengths) -> NodalFields {
    NodalFields {
        von_mises: node_stress.iter().map(von_mises).collect(),
        displacement: disp.to_vec(),
        displacement_mag: disp.iter().map(|d| norm(*d)).collect(),
        safety_factor: node_stress
            .iter()
            .map(|s| safety(utilisation(s, up, k).u).min(SF_FIELD_CAP))
            .collect(),
        sigma_layer: node_stress
            .iter()
            .map(|s| utilisation(s, up, k).sigma_nn)
            .collect(),
    }
}

/// Where each display vertex sits in the tetrahedral mesh.
pub struct Sampler {
    pub hits: Vec<(usize, [f64; 4])>,
}

impl Sampler {
    pub fn new(mesh: &TetMesh, positions: &[f32]) -> Result<Sampler, FeaError> {
        let mut hits = Vec::with_capacity(positions.len() / 3);
        for p in positions.as_chunks::<3>().0 {
            let q = [p[0] as f64, p[1] as f64, p[2] as f64];
            hits.push(mesh.locate(q).ok_or_else(|| {
                FeaError::Input(format!(
                    "display vertex ({:.2}, {:.2}, {:.2}) is not near the analysed mesh",
                    q[0], q[1], q[2]
                ))
            })?);
        }
        Ok(Sampler { hits })
    }

    pub fn scalar(&self, mesh: &TetMesh, values: &[f64]) -> Vec<f32> {
        self.hits
            .iter()
            .map(|(t, w)| {
                let tet = mesh.tets[*t];
                (0..4).map(|i| w[i] * values[tet[i] as usize]).sum::<f64>() as f32
            })
            .collect()
    }

    pub fn vector(&self, mesh: &TetMesh, values: &[V3]) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.hits.len() * 3);
        for (t, w) in &self.hits {
            let tet = mesh.tets[*t];
            out.extend((0..3).map(|d| {
                (0..4)
                    .map(|i| w[i] * values[tet[i] as usize][d])
                    .sum::<f64>() as f32
            }));
        }
        out
    }
}

/// A field's colour legend.
#[derive(Debug, Clone, Serialize)]
pub struct Legend {
    pub field: String,
    pub label: String,
    pub units: String,
    pub min: f64,
    pub max: f64,
    /// Five evenly spaced tick values, min to max.
    pub ticks: Vec<f64>,
    /// Colour map: low → high.
    pub colormap: &'static str,
    /// For safety factor: red is low (bad); for the rest red is high.
    pub reversed: bool,
}

pub fn legend(
    field: &str,
    label: &str,
    units: &str,
    values: &[f32],
    reversed: bool,
) -> Result<Legend, FeaError> {
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for &v in values {
        if !v.is_finite() {
            return Err(FeaError::NonFinite(format!("the {label} field")));
        }
        lo = lo.min(v as f64);
        hi = hi.max(v as f64);
    }
    if !lo.is_finite() {
        lo = 0.0;
        hi = 0.0;
    }
    let ticks = (0..5).map(|i| lo + (hi - lo) * i as f64 / 4.0).collect();
    Ok(Legend {
        field: field.into(),
        label: label.into(),
        units: units.into(),
        min: lo,
        max: hi,
        ticks,
        colormap: "turbo",
        reversed,
    })
}

/// The value at a point of a display triangle from its vertex values and
/// barycentric weights (what the viewport's probe shows under the cursor).
pub fn probe(values: &[f32], tri: [u32; 3], w: [f64; 3]) -> f64 {
    (0..3).map(|i| w[i] * values[tri[i] as usize] as f64).sum()
}
