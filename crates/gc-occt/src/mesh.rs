//! Tessellation for display and STL export.

use crate::error::Result;
use crate::ffi;
use crate::shape::Shape;

/// Polyline of one B-rep edge, for drawing edges over the mesh.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgePolyline {
    /// Stable edge index.
    pub edge_index: u32,
    /// Flat xyz coordinates.
    pub points: Vec<f32>,
}

/// Triangle mesh of a shape, organised for GPU upload and face picking.
///
/// Vertices are not shared between faces (each face has its own normals).
/// Winding is counter-clockwise seen from outside (reversed faces are
/// flipped), and normals are exact surface normals at the nodes.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Mesh {
    /// Flat xyz positions.
    pub positions: Vec<f32>,
    /// Flat xyz unit normals, one per position.
    pub normals: Vec<f32>,
    /// Triangle vertex indices (3 per triangle).
    pub indices: Vec<u32>,
    /// `(face_index, start, count)`: the face's triangles are
    /// `indices[start .. start + count]` (`count` is a multiple of 3). One
    /// entry per face in stable face order; faces that produced no triangles
    /// have `count == 0`.
    pub face_ranges: Vec<(u32, u32, u32)>,
    /// One polyline per non-degenerated edge.
    pub edges: Vec<EdgePolyline>,
}

/// Shape quality of a set of triangles, as the display reports it next to the picture.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct MeshQuality {
    pub triangles: usize,
    /// Percentage of triangles whose aspect is above [`SLIVER_ASPECT`].
    pub sliver_pct: f64,
    /// 95th percentile aspect.
    pub p95_aspect: f64,
    pub max_aspect: f64,
}

/// Aspect above which a triangle counts as a sliver.
pub const SLIVER_ASPECT: f64 = 10.0;

/// Aspect of a triangle: longest edge over the altitude onto it, scaled so an
/// equilateral triangle is 1. It catches both needles (one short edge) and
/// caps (one angle near 180°), and both shade badly with smooth normals.
/// Zero-area triangles are infinitely bad.
pub fn triangle_aspect(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> f64 {
    let d = |p: [f32; 3], q: [f32; 3]| {
        [
            (q[0] - p[0]) as f64,
            (q[1] - p[1]) as f64,
            (q[2] - p[2]) as f64,
        ]
    };
    let (u, v, w) = (d(a, b), d(b, c), d(c, a));
    let l2 = |x: [f64; 3]| x[0] * x[0] + x[1] * x[1] + x[2] * x[2];
    let lmax2 = l2(u).max(l2(v)).max(l2(w));
    let x = [
        u[1] * w[2] - u[2] * w[1],
        u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0],
    ];
    let area2 = l2(x).sqrt(); // twice the area
    if area2 <= 0.0 {
        return f64::INFINITY;
    }
    // altitude h = area2 / lmax; aspect = lmax / h, equilateral = 2/sqrt(3).
    lmax2 / area2 * (3f64.sqrt() / 2.0)
}

impl Mesh {
    /// Quality of the triangles of the faces in `faces` (all faces when `None`).
    pub fn quality(&self, faces: Option<&[u32]>) -> MeshQuality {
        let p = |i: u32| {
            let k = i as usize * 3;
            [
                self.positions[k],
                self.positions[k + 1],
                self.positions[k + 2],
            ]
        };
        let mut asp: Vec<f64> = Vec::new();
        for &(f, start, count) in &self.face_ranges {
            if faces.is_some_and(|fs| !fs.contains(&f)) {
                continue;
            }
            for t in self.indices[start as usize..(start + count) as usize]
                .as_chunks::<3>()
                .0
            {
                asp.push(triangle_aspect(p(t[0]), p(t[1]), p(t[2])));
            }
        }
        quality_of(asp)
    }
}

fn quality_of(mut asp: Vec<f64>) -> MeshQuality {
    if asp.is_empty() {
        return MeshQuality::default();
    }
    asp.sort_by(f64::total_cmp);
    let n = asp.len();
    let slivers = asp.iter().filter(|&&a| a > SLIVER_ASPECT).count();
    let pick = |q: f64| asp[((n - 1) as f64 * q).round() as usize];
    MeshQuality {
        triangles: n,
        sliver_pct: 100.0 * slivers as f64 / n as f64,
        p95_aspect: pick(0.95),
        max_aspect: asp[n - 1],
    }
}

impl Mesh {
    /// Number of triangles.
    pub fn triangle_count(&self) -> usize {
        self.indices.len() / 3
    }

    /// Face index owning triangle `t` (for picking).
    pub fn face_of_triangle(&self, t: u32) -> Option<u32> {
        let i = t * 3;
        self.face_ranges
            .iter()
            .find(|&&(_, s, c)| i >= s && i < s + c)
            .map(|&(f, _, _)| f)
    }

    /// Binary STL bytes of the mesh.
    pub fn to_stl(&self) -> Vec<u8> {
        let tris = self.triangle_count();
        let mut out = Vec::with_capacity(84 + tris * 50);
        let mut header = [0u8; 80];
        let tag = b"GraphiCAD gc-occt binary STL";
        header[..tag.len()].copy_from_slice(tag);
        out.extend_from_slice(&header);
        out.extend_from_slice(&(tris as u32).to_le_bytes());
        let p = |i: u32| {
            let k = i as usize * 3;
            [
                self.positions[k],
                self.positions[k + 1],
                self.positions[k + 2],
            ]
        };
        for t in self.indices.as_chunks::<3>().0 {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let mut n = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            if l > 0.0 {
                n = [n[0] / l, n[1] / l, n[2] / l];
            }
            for x in n.iter().chain(&a).chain(&b).chain(&c) {
                out.extend_from_slice(&x.to_le_bytes());
            }
            out.extend_from_slice(&0u16.to_le_bytes());
        }
        out
    }
}

/// How a display mesh is made: deflections, then the quality pass.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MeshOptions {
    /// Maximum chordal distance, model units.
    pub linear: f64,
    /// Maximum angle between adjacent segments, radians.
    pub angular: f64,
    /// Refine each face until no triangle's aspect ([`triangle_aspect`]) is
    /// above this; 0 leaves BRepMesh's triangles as they are.
    pub refine_aspect: f64,
    /// Smallest edge the refinement splits (and BRepMesh's `MinSize`); 0
    /// picks a tenth of `linear` and leaves BRepMesh's default.
    pub min_size: f64,
    /// Most triangles the refinement may make on a face, as a multiple of
    /// what BRepMesh gave it.
    pub max_growth: f64,
}

impl MeshOptions {
    /// BRepMesh's triangles as they come (STL export, analysis).
    pub fn plain(linear: f64, angular: f64) -> Self {
        MeshOptions {
            linear,
            angular,
            refine_aspect: 0.0,
            min_size: 0.0,
            max_growth: 1.0,
        }
    }
}

/// Which triangulations a display mesh starts from (see [`Shape::mesh_with`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MeshMode {
    /// The shape itself (an existing finer triangulation is reused and a new one stays on it).
    Shape,
    /// A copy, meshed from scratch ([`Shape::mesh_fresh`]).
    Fresh,
    /// A copy that keeps the shape's triangulations ([`Shape::mesh_keep`]).
    Keep,
}

impl Shape {
    /// A display mesh made as `o` says, from the triangulations `mode` names.
    pub fn mesh_with(&self, o: &MeshOptions, mode: MeshMode) -> Result<Mesh> {
        let p = ffi::MeshParams {
            linear: o.linear,
            angular: o.angular,
            parallel: true,
            refine_aspect: o.refine_aspect,
            min_size: o.min_size,
            max_growth: o.max_growth,
        };
        let m = match mode {
            MeshMode::Shape => 0,
            MeshMode::Fresh => 1,
            MeshMode::Keep => 2,
        };
        Ok(Mesh::from_raw(ffi::mesh_display(self.raw(), &p, m)?))
    }

    /// Tessellate with `BRepMesh_IncrementalMesh` (parallel). `linear_deflection`
    /// is the maximum chordal distance in model units, `angular_deflection`
    /// the maximum angle (radians) between adjacent segments. An existing,
    /// finer triangulation stored on the shape is reused.
    pub fn mesh(&self, linear_deflection: f64, angular_deflection: f64) -> Result<Mesh> {
        Ok(Mesh::from_raw(ffi::mesh(
            self.raw(),
            linear_deflection,
            angular_deflection,
            true,
        )?))
    }

    /// [`Shape::mesh`] made from scratch on a copy of the topology: the result
    /// does not depend on triangulations already stored on the shape, and none
    /// is left on it (its bounding box and later meshes stay as they were).
    pub fn mesh_fresh(&self, linear_deflection: f64, angular_deflection: f64) -> Result<Mesh> {
        Ok(Mesh::from_raw(ffi::mesh_fresh(
            self.raw(),
            linear_deflection,
            angular_deflection,
            true,
        )?))
    }

    /// [`Shape::mesh`] on a copy that keeps the triangulations the shape
    /// already has (faces of an imported part, meshed with the import) and
    /// meshes only the faces without one. Nothing is left on the shape. Give
    /// the deflections those triangulations were made with: finer ones mesh
    /// those faces again.
    pub fn mesh_keep(&self, linear_deflection: f64, angular_deflection: f64) -> Result<Mesh> {
        Ok(Mesh::from_raw(ffi::mesh_keep(
            self.raw(),
            linear_deflection,
            angular_deflection,
            true,
        )?))
    }

    /// Binary STL of the shape tessellated with the given deflections.
    pub fn to_stl(&self, linear_deflection: f64, angular_deflection: f64) -> Result<Vec<u8>> {
        Ok(self.mesh(linear_deflection, angular_deflection)?.to_stl())
    }
}

impl Mesh {
    fn from_raw(m: ffi::MeshOut) -> Mesh {
        let face_ranges = m
            .face_ranges
            .as_chunks::<3>()
            .0
            .iter()
            .map(|c| (c[0], c[1], c[2]))
            .collect();
        let edges = m
            .edge_index
            .iter()
            .zip(m.edge_offsets.windows(2))
            .map(|(&edge_index, w)| EdgePolyline {
                edge_index,
                points: m.edge_points[w[0] as usize..w[1] as usize].to_vec(),
            })
            .collect();
        Mesh {
            positions: m.positions.into_iter().collect(),
            normals: m.normals.into_iter().collect(),
            indices: m.indices.into_iter().collect(),
            face_ranges,
            edges,
        }
    }
}
