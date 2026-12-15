//! The [`Shape`] handle, frames, and shared conversions.

use crate::error::Result;
use crate::ffi;
use cxx::{SharedPtr, UniquePtr};
use std::fmt;

/// A 3D point or vector `[x, y, z]`.
pub type Vec3 = [f64; 3];

/// Opaque, cheaply clonable handle to an OCCT `TopoDS_Shape`
/// (`std::shared_ptr<TopoDS_Shape>` on the C++ side).
///
/// Shapes are treated as immutable values: every operation returns a new
/// shape and leaves its inputs untouched (booleans run in OCCT's
/// non-destructive mode; algorithms that would modify their input, such as
/// offsets and sweeps, work on a private copy). The only in-place side effect
/// is the triangulation cache that [`Shape::mesh`] (and the fast,
/// non-exact [`Shape::hlr_project`]) store on faces.
///
/// `Shape` is deliberately neither `Send` nor `Sync`: OCCT shares
/// sub-shape data between handles and caches meshes inside it, so a shape and
/// everything derived from it must stay on one thread. Move geometry between
/// threads as bytes ([`Shape::to_brep`] / [`Shape::from_brep`]).
#[derive(Clone)]
pub struct Shape {
    ptr: SharedPtr<ffi::TopoDS_Shape>,
}

/// See [`Shape::identity`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ShapeIdentity {
    pub tshape: u64,
    pub orientation: u8,
    /// The location's 3×4 matrix, as `f64` bits.
    pub location: [u64; 12],
}

/// Topological type of a shape (OCCT `TopAbs_ShapeEnum`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShapeType {
    Compound,
    CompSolid,
    Solid,
    Shell,
    Face,
    Wire,
    Edge,
    Vertex,
    /// A null shape.
    Null,
}

impl ShapeType {
    pub(crate) fn from_code(c: u8) -> Self {
        match c {
            0 => ShapeType::Compound,
            1 => ShapeType::CompSolid,
            2 => ShapeType::Solid,
            3 => ShapeType::Shell,
            4 => ShapeType::Face,
            5 => ShapeType::Wire,
            6 => ShapeType::Edge,
            7 => ShapeType::Vertex,
            _ => ShapeType::Null,
        }
    }
}

/// Kinds of sub-shapes that can be enumerated with stable indices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TopoKind {
    Solid,
    Shell,
    Face,
    Wire,
    Edge,
    Vertex,
}

impl TopoKind {
    pub(crate) fn code(self) -> u8 {
        match self {
            TopoKind::Solid => 2,
            TopoKind::Shell => 3,
            TopoKind::Face => 4,
            TopoKind::Wire => 5,
            TopoKind::Edge => 6,
            TopoKind::Vertex => 7,
        }
    }
}

/// A right-handed coordinate frame: `origin`, main direction `z` (axis or
/// normal) and reference direction `x`. `x` is projected to be perpendicular
/// to `z`; when it is zero or parallel to `z` OCCT picks one.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub origin: Vec3,
    pub z: Vec3,
    pub x: Vec3,
}

impl Default for Frame {
    fn default() -> Self {
        Frame::world()
    }
}

impl Frame {
    /// The world frame (origin, +Z, +X).
    pub const fn world() -> Self {
        Frame {
            origin: [0.0; 3],
            z: [0.0, 0.0, 1.0],
            x: [1.0, 0.0, 0.0],
        }
    }

    /// Frame at `origin` with main direction `z`, X chosen automatically.
    pub const fn new(origin: Vec3, z: Vec3) -> Self {
        Frame {
            origin,
            z,
            x: [0.0; 3],
        }
    }

    /// Frame with an explicit X direction.
    pub const fn with_x(origin: Vec3, z: Vec3, x: Vec3) -> Self {
        Frame { origin, z, x }
    }

    pub(crate) fn ax3(&self) -> ffi::Ax3 {
        ffi::Ax3 {
            origin: p3(self.origin),
            dir: p3(self.z),
            xdir: p3(self.x),
        }
    }
}

/// Axis-aligned bounding box.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BBox {
    pub min: Vec3,
    pub max: Vec3,
}

impl BBox {
    /// `max - min`.
    pub fn size(&self) -> Vec3 {
        sub(self.max, self.min)
    }

    /// Centre of the box.
    pub fn center(&self) -> Vec3 {
        [
            0.5 * (self.min[0] + self.max[0]),
            0.5 * (self.min[1] + self.max[1]),
            0.5 * (self.min[2] + self.max[2]),
        ]
    }
}

pub(crate) fn p3(v: Vec3) -> ffi::P3 {
    ffi::P3 {
        x: v[0],
        y: v[1],
        z: v[2],
    }
}

pub(crate) fn v3(p: ffi::P3) -> Vec3 {
    [p.x, p.y, p.z]
}

pub(crate) fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(crate) fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub(crate) fn norm(a: Vec3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

pub(crate) fn scale(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

/// Build a C++ `ShapeList` from Rust shapes.
pub(crate) fn shape_list<'a>(
    shapes: impl IntoIterator<Item = &'a Shape>,
) -> UniquePtr<ffi::ShapeList> {
    let mut list = ffi::shape_list_new();
    for s in shapes {
        ffi::shape_list_push(list.pin_mut(), s.raw());
    }
    list
}

impl Shape {
    pub(crate) fn from_ptr(ptr: SharedPtr<ffi::TopoDS_Shape>) -> Self {
        debug_assert!(!ptr.is_null());
        Shape { ptr }
    }

    pub(crate) fn wrap(
        r: std::result::Result<SharedPtr<ffi::TopoDS_Shape>, cxx::Exception>,
    ) -> Result<Self> {
        Ok(Shape::from_ptr(r?))
    }

    pub(crate) fn raw(&self) -> &ffi::TopoDS_Shape {
        self.ptr
            .as_ref()
            .expect("Shape always holds a non-null shared_ptr")
    }

    /// The null shape (no geometry). Useful as the neutral element when
    /// accumulating results; most operations reject it with
    /// [`OcctError::InvalidInput`](crate::OcctError::InvalidInput).
    pub fn null() -> Self {
        Shape::from_ptr(ffi::null_shape())
    }

    /// True for the null shape.
    pub fn is_null(&self) -> bool {
        ffi::shape_is_null(self.raw())
    }

    /// Topological type of the shape itself.
    pub fn shape_type(&self) -> ShapeType {
        ShapeType::from_code(ffi::shape_type(self.raw()))
    }

    /// True when both handles refer to the same topological entity
    /// (same underlying `TShape` and location, orientation ignored).
    pub fn is_same(&self, other: &Shape) -> bool {
        ffi::shape_is_same(self.raw(), other.raw())
    }

    /// Identity of this handle: the underlying `TShape`, orientation and
    /// location. Two shapes with equal identities are the same B-rep at the
    /// same place. Keep a clone of the shape alongside a stored identity, so
    /// the `TShape` stays alive and its address is not reused.
    pub fn identity(&self) -> ShapeIdentity {
        let v = ffi::shape_identity(self.raw());
        let mut location = [0u64; 12];
        for (d, s) in location.iter_mut().zip(v.iter().skip(2)) {
            *d = *s;
        }
        ShapeIdentity {
            tshape: v.first().copied().unwrap_or(0),
            orientation: v.get(1).copied().unwrap_or(0) as u8,
            location,
        }
    }

    /// Hash of everything an algorithm could change in place on this shape's
    /// sub-shapes (tolerances, flags, geometry handles, pcurves,
    /// triangulations). Equal before and after an operation means the
    /// operation left its input alone.
    pub fn state_hash(&self) -> Result<u64> {
        Ok(ffi::shape_state_hash(self.raw())?)
    }

    /// A compound containing `shapes` (null shapes are skipped).
    pub fn compound(shapes: &[Shape]) -> Result<Shape> {
        Shape::wrap(ffi::make_compound(&shape_list(shapes)))
    }
}

impl fmt::Debug for Shape {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_null() {
            return f.write_str("Shape(null)");
        }
        write!(
            f,
            "Shape({:?}, solids={}, faces={}, edges={}, vertices={})",
            self.shape_type(),
            self.count(TopoKind::Solid),
            self.count(TopoKind::Face),
            self.count(TopoKind::Edge),
            self.count(TopoKind::Vertex)
        )
    }
}
