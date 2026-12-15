//! R7-F: surface analysis on the exact B-rep: a display mesh carrying the
//! principal curvatures at every node, and edge continuity (G0/G1/G2)
//! sampled along an edge. Draft, thickness, undercut and deviation build on
//! the mesh in gc-features.

use crate::error::Result;
use crate::ffi;
use crate::shape::{Shape, Vec3};

/// A tessellation with exact surface data at its nodes. Like [`crate::Mesh`]:
/// nodes are not shared between faces, normals are outward.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AnalysisMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    /// `(face_index, start, count)` into `indices`, one per face.
    pub face_ranges: Vec<(u32, u32, u32)>,
    /// Principal curvatures (1/mm) per node; convex positive, concave negative.
    pub kmin: Vec<f64>,
    pub kmax: Vec<f64>,
    /// False where the curvature is undefined (a cone apex).
    pub curvature_ok: Vec<bool>,
}

impl AnalysisMesh {
    pub fn vertex_count(&self) -> usize {
        self.positions.len() / 3
    }

    pub fn position(&self, i: usize) -> Vec3 {
        let k = i * 3;
        [
            self.positions[k] as f64,
            self.positions[k + 1] as f64,
            self.positions[k + 2] as f64,
        ]
    }

    pub fn normal(&self, i: usize) -> Vec3 {
        let k = i * 3;
        [
            self.normals[k] as f64,
            self.normals[k + 1] as f64,
            self.normals[k + 2] as f64,
        ]
    }

    /// The face each vertex belongs to.
    pub fn vertex_faces(&self) -> Vec<u32> {
        let mut out = vec![u32::MAX; self.vertex_count()];
        for &(f, s, c) in &self.face_ranges {
            for &i in &self.indices[s as usize..(s + c) as usize] {
                out[i as usize] = f;
            }
        }
        out
    }
}

/// One sample of [`EdgeContinuity`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ContinuitySample {
    pub point: Vec3,
    /// Distance between the two faces' points (mm).
    pub gap: f64,
    /// Angle between their normals (degrees).
    pub angle_deg: f64,
    /// Normal curvature across the edge on each side (1/mm, convex positive).
    pub curvature_a: f64,
    pub curvature_b: f64,
}

/// How two faces meet along an edge.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgeContinuity {
    pub face_a: u32,
    /// None for a free edge of a sheet.
    pub face_b: Option<u32>,
    /// The edge is the seam of one closed face (always smooth).
    pub seam: bool,
    pub samples: Vec<ContinuitySample>,
}

impl Shape {
    /// Tessellate (as [`Shape::mesh`]) and evaluate the principal curvatures
    /// exactly at every node (`BRepLProp_SLProps` at the node's UV).
    pub fn analysis_mesh(
        &self,
        linear_deflection: f64,
        angular_deflection: f64,
    ) -> Result<AnalysisMesh> {
        let m = ffi::analysis_mesh(self.raw(), linear_deflection, angular_deflection)?;
        Ok(AnalysisMesh {
            face_ranges: m
                .face_ranges
                .as_chunks::<3>()
                .0
                .iter()
                .map(|c| (c[0], c[1], c[2]))
                .collect(),
            positions: m.positions.into_iter().collect(),
            normals: m.normals.into_iter().collect(),
            indices: m.indices.into_iter().collect(),
            kmin: m.kmin.into_iter().collect(),
            kmax: m.kmax.into_iter().collect(),
            curvature_ok: m.curvature_ok.into_iter().map(|b| b != 0).collect(),
        })
    }

    /// Position, tangency and curvature of the two faces at `samples` points
    /// inside edge `edge`.
    pub fn edge_continuity(&self, edge: u32, samples: u32) -> Result<EdgeContinuity> {
        let c = ffi::edge_continuity(self.raw(), edge, samples)?;
        Ok(EdgeContinuity {
            face_a: c.face_a.max(0) as u32,
            face_b: (c.face_b >= 0).then_some(c.face_b as u32),
            seam: c.seam,
            samples: c
                .samples
                .as_chunks::<7>()
                .0
                .iter()
                .map(|s| ContinuitySample {
                    point: [s[0], s[1], s[2]],
                    gap: s[3],
                    angle_deg: s[4],
                    curvature_a: s[5],
                    curvature_b: s[6],
                })
                .collect(),
        })
    }
}

/// What a curvature comb is drawn along.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CombOf {
    /// An edge's 3D curve.
    Edge(u32),
    /// A face's iso-curves, `curves` in each parameter direction.
    Face { face: u32, curves: u32 },
}

/// One comb polyline: base points, unit tooth directions and curvatures
/// (1/mm). A tooth is `point + scale * k * dir`; the comb's outline joins the
/// tips. On an edge, `k` is the curve's curvature (never negative) and `dir`
/// points away from the centre of curvature; on a face, `k` is the normal
/// curvature along the iso-curve (convex positive) and `dir` the outward
/// normal.
#[derive(Debug, Clone, PartialEq)]
pub struct Comb {
    pub points: Vec<Vec3>,
    pub dirs: Vec<Vec3>,
    pub k: Vec<f64>,
}

impl Shape {
    /// Curvature combs with `samples` points along each curve (exact,
    /// `BRepLProp`); a face's iso-curves are cut where they leave the face.
    pub fn curvature_comb(&self, of: CombOf, samples: u32) -> Result<Vec<Comb>> {
        let (kind, index, curves) = match of {
            CombOf::Edge(e) => (0, e, 0),
            CombOf::Face { face, curves } => (1, face, curves),
        };
        let c = ffi::curvature_comb(self.raw(), kind, index, curves, samples)?;
        let v3 = |a: &[f64], i: usize| [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
        Ok(c.offsets
            .windows(2)
            .map(|w| {
                let r = w[0] as usize..w[1] as usize;
                Comb {
                    points: r.clone().map(|i| v3(&c.points, i)).collect(),
                    dirs: r.clone().map(|i| v3(&c.dirs, i)).collect(),
                    k: c.k[r].to_vec(),
                }
            })
            .collect())
    }
}
