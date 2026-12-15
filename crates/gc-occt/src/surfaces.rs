//! Surface modelling (R7-A): knit (sew) with free-edge reports, trim
//! support (pieces of a split surface, sides of a tool), offset surfaces with
//! a curvature limit, fill and boundary patches with their deviation, and
//! extending a face past one of its edges.
//!
//! The Component features that use these live in
//! `gc-features/src/regen/surfaces.rs`; [`Shape::replace_face`] is the
//! builder direct editing (R7-D) calls for Replace face.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::ops::OpResult;
use crate::shape::{p3, scale, shape_list, v3, Shape, TopoKind, Vec3};

/// What knitting produced.
#[derive(Debug, Clone)]
pub struct KnitResult {
    /// The sewn shell(s), or a solid when one was asked for and the shell
    /// closed. History input `i` is the `i`-th surface given.
    pub op: OpResult,
    /// Edges (indices into the result) still bounded by one face only.
    pub free_edges: Vec<u32>,
    pub shells: u32,
    /// Every edge is shared by two faces.
    pub closed: bool,
    /// The result is a solid.
    pub solid: bool,
}

/// Nearest point on a surface with the face-oriented unit normal there.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Nearest {
    pub point: Vec3,
    pub normal: Vec3,
    pub distance: f64,
}

/// Largest principal curvatures (1/mm) over the faces, split by the side of
/// the face normal the centre of curvature lies on. An offset towards a side
/// collapses (self-intersects) at the radius `1 / k` on that side.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Curvature {
    pub k_front: f64,
    pub k_back: f64,
}

impl Curvature {
    /// The largest offset distance that does not self-intersect in the
    /// direction of `distance` (positive = along the face normals); `None`
    /// when that side is flat or convex (no limit from curvature).
    pub fn max_offset(&self, distance: f64) -> Option<f64> {
        let k = if distance >= 0.0 {
            self.k_front
        } else {
            self.k_back
        };
        (k > 1e-9).then(|| 1.0 / k)
    }
}

/// Continuity of a patch to the face along one of its boundary edges.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Continuity {
    /// Positional (G0): the patch meets the edge.
    #[default]
    Contact,
    /// Tangent (G1) to the face.
    Tangent,
    /// Curvature-continuous (G2) to the face.
    Curvature,
}

impl Continuity {
    fn code(self) -> u8 {
        match self {
            Continuity::Contact => 0,
            Continuity::Tangent => 1,
            Continuity::Curvature => 2,
        }
    }
}

/// One boundary edge of a fill, optionally with the face it should blend into.
#[derive(Debug, Clone)]
pub struct FillEdge {
    pub edge: Shape,
    pub face: Option<Shape>,
    pub continuity: Continuity,
}

/// A fill or boundary patch and how far it strays from its constraints.
#[derive(Debug, Clone)]
pub struct FillResult {
    pub shape: Shape,
    /// Largest distance from the boundary curves (mm).
    pub g0: f64,
    /// Largest angle to the tangent constraints (radians).
    pub g1: f64,
    /// Largest curvature difference at curvature constraints (1/mm).
    pub g2: f64,
}

impl Shape {
    /// Free edges: bounded by one face, not seams, not degenerate.
    pub fn free_edges(&self) -> Result<Vec<u32>> {
        Ok(ffi::surf_free_edges(self.raw())?.into_iter().collect())
    }

    /// Sew surfaces and faces whose edges match within `tolerance` into
    /// shells (`BRepBuilderAPI_Sewing`); with `solid`, a closed shell becomes
    /// a solid with outward normals.
    pub fn knit(surfaces: &[Shape], tolerance: f64, solid: bool) -> Result<KnitResult> {
        let o = ffi::surf_sew(&shape_list(surfaces), tolerance, solid)?;
        Ok(KnitResult {
            op: OpResult::wrap(Ok(o.op), surfaces.len())?,
            free_edges: o.free_edges.into_iter().collect(),
            shells: o.shells,
            closed: o.closed,
            solid: o.solid,
        })
    }

    /// Connected pieces of a split surface: one region id per face (stable
    /// face order), where faces only connect across edges that do not lie on
    /// `tool` (within `tolerance`).
    pub fn surface_regions(&self, tool: &Shape, tolerance: f64) -> Result<Vec<u32>> {
        Ok(ffi::surf_regions(self.raw(), tool.raw(), tolerance)?
            .into_iter()
            .collect())
    }

    /// The point of the surface nearest `p` and the outward (face-oriented)
    /// normal there; `None` when it cannot be evaluated.
    pub fn nearest_with_normal(&self, p: Vec3) -> Result<Option<Nearest>> {
        let n = ffi::surf_nearest(self.raw(), &p3(p))?;
        Ok(n.ok.then(|| Nearest {
            point: v3(n.point),
            normal: v3(n.normal),
            distance: n.distance,
        }))
    }

    /// A point well inside this face (farthest from its edges among samples)
    /// with the face's outward normal there; `None` for a face too thin to sample.
    pub fn inner_point(&self) -> Result<Option<Nearest>> {
        let n = ffi::surf_inner_point(self.raw())?;
        Ok(n.ok.then(|| Nearest {
            point: v3(n.point),
            normal: v3(n.normal),
            distance: n.distance,
        }))
    }

    /// 1 inside the solid, -1 outside, 0 on its boundary.
    pub fn classify_point(&self, p: Vec3) -> Result<i8> {
        Ok(ffi::surf_classify(self.raw(), &p3(p))?)
    }

    /// [`Shape::classify_point`] for many points, with the classifier built
    /// once (on a part of many faces, building it is most of the cost).
    pub fn classify_points(&self, points: &[Vec3]) -> Result<Vec<i8>> {
        let pts: Vec<ffi::P3> = points.iter().map(|&p| p3(p)).collect();
        Ok(ffi::surf_classify_many(self.raw(), &pts)?)
    }

    /// The same shape with every face's orientation flipped.
    pub fn reversed(&self) -> Result<Shape> {
        Shape::wrap(ffi::surf_reversed(self.raw()))
    }

    /// Offset surface along the face normals by `distance` (negative: the
    /// other side). Zero copies the surface. History input 0 = `self`.
    pub fn offset_surface(&self, distance: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::surf_offset(self.raw(), distance), 1)
    }

    /// Largest curvatures on either side of the faces (sampled).
    pub fn curvature(&self) -> Result<Curvature> {
        let c = ffi::surf_curvature(self.raw())?;
        Ok(Curvature {
            k_front: c.k_front,
            k_back: c.k_back,
        })
    }

    /// A patch filling a closed loop of edges (`BRepFill_Filling`), each
    /// edge in contact with, tangent to or curvature-continuous with its face;
    /// `guides` are curves the patch also passes through.
    pub fn fill(boundary: &[FillEdge], guides: &[Shape]) -> Result<FillResult> {
        Shape::fill_through(boundary, guides, &[])
    }

    /// [`Shape::fill`] that also passes through `points`.
    pub fn fill_through(
        boundary: &[FillEdge],
        guides: &[Shape],
        points: &[Vec3],
    ) -> Result<FillResult> {
        if boundary.is_empty() {
            return Err(OcctError::InvalidInput(
                "a fill needs a closed loop of boundary edges".into(),
            ));
        }
        let null = Shape::null();
        let edges: Vec<&Shape> = boundary.iter().map(|b| &b.edge).collect();
        let faces: Vec<&Shape> = boundary
            .iter()
            .map(|b| b.face.as_ref().unwrap_or(&null))
            .collect();
        let orders: Vec<u8> = boundary
            .iter()
            .map(|b| {
                if b.face.is_some() {
                    b.continuity.code()
                } else {
                    0
                }
            })
            .collect();
        let o = ffi::surf_fill(
            &shape_list(edges),
            &shape_list(faces),
            &orders,
            &shape_list(guides),
            &points.iter().map(|&p| p3(p)).collect::<Vec<_>>(),
        )?;
        Ok(FillResult {
            shape: Shape::from_ptr(o.shape),
            g0: o.g0,
            g1: o.g1,
            g2: o.g2,
        })
    }

    /// This face extended by `length` past `edge` (one of its edges lying on
    /// the surface's own boundary). [`Continuity::Curvature`] continues the
    /// surface's curvature ("Same surface"); otherwise the extension leaves
    /// tangent (C1, "Linear"). Returns the new, larger face.
    pub fn extend_face(&self, edge: &Shape, length: f64, continuity: Continuity) -> Result<Shape> {
        Shape::wrap(ffi::surf_extend(
            self.raw(),
            edge.raw(),
            length,
            continuity.code(),
        ))
    }

    /// Replace face `face` of this solid by `surface` (SolidWorks' Replace
    /// face): the neighbouring faces are carried up to the
    /// new surface, or cut back to it. The surface must cross the whole
    /// face's footprint; its normal side is taken as the outside (flip it
    /// with [`Shape::reversed`]).
    ///
    /// The part is grown by the face's prism along its outward normal, then
    /// cut by the surface and the pieces behind the surface are kept, so the
    /// side faces extend straight along the old face's normal (exact for
    /// side walls perpendicular to the face).
    pub fn replace_face_with_surface(
        &self,
        face: u32,
        surface: &Shape,
        reach: f64,
    ) -> Result<Shape> {
        let f = self.face(face)?;
        let d = f.faces()?;
        let n = d
            .first()
            .and_then(|x| x.normal)
            .ok_or_else(|| OcctError::InvalidInput("replace face needs a planar face".into()))?;
        let prism = f.extrude(scale(n, reach))?.shape;
        let grown = self.fuse(std::slice::from_ref(&prism))?.shape.unify()?;
        let split = grown.split(std::slice::from_ref(surface))?.shape;
        let mut keep = Vec::new();
        for i in 0..split.count(TopoKind::Solid) as u32 {
            let piece = split.sub_shape(TopoKind::Solid, i)?;
            let c = piece.mass_properties()?.center_of_mass;
            let Some(near) = surface.nearest_with_normal(c)? else {
                continue;
            };
            let side = (0..3)
                .map(|k| (c[k] - near.point[k]) * near.normal[k])
                .sum::<f64>();
            if side < 0.0 {
                keep.push(piece);
            }
        }
        match keep.len() {
            0 => Err(OcctError::Failed(
                "nothing of the part lies behind the new surface: flip the surface".into(),
            )),
            1 => Ok(keep.pop().expect("one")),
            _ => {
                let first = keep.remove(0);
                Ok(first.fuse(&keep)?.shape)
            }
        }
    }
}
