//! Topology enumeration with stable indices, and per-element descriptors.
//!
//! # Index stability
//!
//! Indices are 0-based positions in OCCT's `TopExp::MapShapes(shape, kind)`
//! map. `MapShapes` walks the shape depth-first with `TopoDS_Iterator`
//! (sub-shapes in the order they were added to their parent) and appends
//! every sub-shape of the requested kind the first time it is met, comparing
//! with `IsSame` (same `TShape` + location, orientation ignored). So:
//!
//! * the order is a pure function of the shape's data structure: the same
//!   shape (or a copy read back from [`Shape::to_brep`] bytes) always yields
//!   the same indices;
//! * a shared sub-shape (an edge between two faces, a seam edge used twice)
//!   gets one index;
//! * indices are **not** preserved across modelling operations, which rebuild
//!   the structure. Use the [`crate::History`] returned by each operation to
//!   follow elements from inputs to results.

use crate::error::Result;
use crate::ffi;
use crate::shape::{v3, BBox, Shape, TopoKind, Vec3};

/// Geometric type of a face's underlying surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SurfaceType {
    Plane,
    Cylinder,
    Cone,
    Sphere,
    Torus,
    /// B-spline or Bézier surface.
    BSpline,
    SurfaceOfRevolution,
    SurfaceOfExtrusion,
    Offset,
    Other,
}

impl SurfaceType {
    pub(crate) fn from_code(c: u8) -> Self {
        match c {
            0 => SurfaceType::Plane,
            1 => SurfaceType::Cylinder,
            2 => SurfaceType::Cone,
            3 => SurfaceType::Sphere,
            4 => SurfaceType::Torus,
            5 => SurfaceType::BSpline,
            6 => SurfaceType::SurfaceOfRevolution,
            7 => SurfaceType::SurfaceOfExtrusion,
            8 => SurfaceType::Offset,
            _ => SurfaceType::Other,
        }
    }
}

/// Geometric type of an edge's 3D curve.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CurveType {
    Line,
    Circle,
    Ellipse,
    /// B-spline or Bézier curve.
    BSpline,
    Hyperbola,
    Parabola,
    Other,
}

impl CurveType {
    pub(crate) fn from_code(c: u8) -> Self {
        match c {
            0 => CurveType::Line,
            1 => CurveType::Circle,
            2 => CurveType::Ellipse,
            3 => CurveType::BSpline,
            4 => CurveType::Hyperbola,
            5 => CurveType::Parabola,
            _ => CurveType::Other,
        }
    }
}

/// A located axis (origin + unit direction).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Axis {
    pub origin: Vec3,
    pub dir: Vec3,
}

/// Geometric summary of one face.
#[derive(Debug, Clone, PartialEq)]
pub struct FaceDescriptor {
    /// Stable index (see the module docs).
    pub index: u32,
    pub surface: SurfaceType,
    pub area: f64,
    /// Area centroid.
    pub centroid: Vec3,
    /// Outward unit normal at the surface point closest to the centroid
    /// (accounts for face orientation). Exact for planes.
    pub normal: Option<Vec3>,
    /// Axis of cylinders, cones, tori and surfaces of revolution; for
    /// spheres, the centre and polar axis.
    pub axis: Option<Axis>,
    /// Cylinder/sphere radius, cone reference radius, torus major radius.
    pub radius: Option<f64>,
    /// Torus minor radius.
    pub minor_radius: Option<f64>,
    /// Cone semi-angle (radians).
    pub semi_angle: Option<f64>,
    pub bbox: BBox,
    /// The face uses its surface with reversed orientation.
    pub reversed: bool,
}

/// Circle parameters of a circular edge.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CircleInfo {
    pub center: Vec3,
    pub axis: Vec3,
    pub radius: f64,
}

/// Geometric summary of one edge. `start`/`end`/`mid` follow the curve's
/// parameter direction.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgeDescriptor {
    /// Stable index (see the module docs).
    pub index: u32,
    pub curve: CurveType,
    pub length: f64,
    pub start: Vec3,
    pub end: Vec3,
    /// Point at the middle parameter.
    pub mid: Vec3,
    pub circle: Option<CircleInfo>,
    /// Unit direction for straight edges.
    pub direction: Option<Vec3>,
    /// Start and end vertex are the same vertex.
    pub closed: bool,
    /// Degenerated edge (e.g. a sphere pole); has no 3D curve.
    pub degenerated: bool,
}

impl Shape {
    /// Number of distinct sub-shapes of `kind`.
    pub fn count(&self, kind: TopoKind) -> usize {
        ffi::shape_count(self.raw(), kind.code()) as usize
    }

    /// The `index`-th sub-shape of `kind` (stable index, see module docs).
    pub fn sub_shape(&self, kind: TopoKind, index: u32) -> Result<Shape> {
        Shape::wrap(ffi::sub_shape(self.raw(), kind.code(), index))
    }

    /// Face by stable index.
    pub fn face(&self, index: u32) -> Result<Shape> {
        self.sub_shape(TopoKind::Face, index)
    }

    /// Edge by stable index.
    pub fn edge(&self, index: u32) -> Result<Shape> {
        self.sub_shape(TopoKind::Edge, index)
    }

    /// Vertex by stable index.
    pub fn vertex(&self, index: u32) -> Result<Shape> {
        self.sub_shape(TopoKind::Vertex, index)
    }

    /// Descriptors of all faces, in stable index order.
    pub fn faces(&self) -> Result<Vec<FaceDescriptor>> {
        let infos = ffi::face_infos(self.raw())?;
        Ok(infos
            .into_iter()
            .enumerate()
            .map(|(i, f)| face_descriptor(i as u32, f))
            .collect())
    }

    /// Descriptors of the faces at `indices` (as [`Shape::faces`] gives
    /// them), in that order; indices past the last face are left out.
    pub fn faces_at(&self, indices: &[u32]) -> Result<Vec<FaceDescriptor>> {
        let n = self.count(TopoKind::Face) as u32;
        let ok: Vec<u32> = indices.iter().copied().filter(|&i| i < n).collect();
        let infos = ffi::face_infos_of(self.raw(), &ok)?;
        Ok(ok
            .into_iter()
            .zip(infos)
            .map(|(i, f)| face_descriptor(i, f))
            .collect())
    }

    /// Each face's identity, in face index order: equal identities in two
    /// shapes are the same face (same B-rep, placement and orientation), so
    /// what was measured on it in one holds in the other.
    pub fn face_identities(&self) -> Result<Vec<Vec<u64>>> {
        Ok(ffi::face_identities(self.raw())?
            .chunks(14)
            .map(<[u64]>::to_vec)
            .collect())
    }
}

fn face_descriptor(i: u32, f: ffi::FaceInfo) -> FaceDescriptor {
    let surface = SurfaceType::from_code(f.surface);
    let has_radius = matches!(
        surface,
        SurfaceType::Cylinder | SurfaceType::Cone | SurfaceType::Sphere | SurfaceType::Torus
    );
    FaceDescriptor {
        index: i,
        surface,
        area: f.area,
        centroid: v3(f.centroid),
        normal: f.has_normal.then(|| v3(f.normal)),
        axis: f.has_axis.then(|| Axis {
            origin: v3(f.axis_origin),
            dir: v3(f.axis_dir),
        }),
        radius: has_radius.then_some(f.radius),
        minor_radius: (surface == SurfaceType::Torus).then_some(f.radius2),
        semi_angle: (surface == SurfaceType::Cone).then_some(f.radius2),
        bbox: BBox {
            min: v3(f.bbox_min),
            max: v3(f.bbox_max),
        },
        reversed: f.reversed,
    }
}

impl Shape {
    /// Descriptors of all edges, in stable index order.
    pub fn edges(&self) -> Result<Vec<EdgeDescriptor>> {
        let infos = ffi::edge_infos(self.raw())?;
        Ok(infos
            .into_iter()
            .enumerate()
            .map(|(i, e)| {
                let curve = CurveType::from_code(e.curve);
                EdgeDescriptor {
                    index: i as u32,
                    curve,
                    length: e.length,
                    start: v3(e.start),
                    end: v3(e.end),
                    mid: v3(e.mid),
                    circle: e.has_circle.then(|| CircleInfo {
                        center: v3(e.center),
                        axis: v3(e.axis),
                        radius: e.radius,
                    }),
                    direction: (curve == CurveType::Line && !e.degenerated).then(|| v3(e.axis)),
                    closed: e.closed,
                    degenerated: e.degenerated,
                }
            })
            .collect())
    }

    /// Positions of all vertices, in stable index order.
    pub fn vertices(&self) -> Result<Vec<Vec3>> {
        Ok(ffi::vertex_points(self.raw())?
            .into_iter()
            .map(v3)
            .collect())
    }

    /// Indices (of kind `to`) adjacent to sub-shape `index` of kind `from`:
    /// sub-shapes when `to` is lower in the hierarchy (edges of a face),
    /// ancestors when higher (faces around an edge). Sorted, deduplicated.
    pub fn adjacent(&self, from: TopoKind, index: u32, to: TopoKind) -> Result<Vec<u32>> {
        Ok(ffi::adjacent(self.raw(), from.code(), index, to.code())?
            .into_iter()
            .collect())
    }

    /// Edges bounding face `face`.
    pub fn edges_of_face(&self, face: u32) -> Result<Vec<u32>> {
        self.adjacent(TopoKind::Face, face, TopoKind::Edge)
    }

    /// Faces sharing edge `edge`.
    pub fn faces_of_edge(&self, edge: u32) -> Result<Vec<u32>> {
        self.adjacent(TopoKind::Edge, edge, TopoKind::Face)
    }

    /// `faces_of_edge` for every edge at once (one adjacency pass).
    pub fn edge_faces(&self) -> Result<Vec<Vec<u32>>> {
        let flat = ffi::edge_face_table(self.raw())?;
        let mut out = Vec::with_capacity(self.count(TopoKind::Edge));
        let mut i = 0;
        while i < flat.len() {
            let n = flat[i] as usize;
            out.push(flat.get(i + 1..i + 1 + n).unwrap_or(&[]).to_vec());
            i += 1 + n;
        }
        Ok(out)
    }
}
