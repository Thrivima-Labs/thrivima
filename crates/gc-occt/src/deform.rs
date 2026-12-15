//! Free-form deform: what a control cage needs from the kernel.
//!
//! * [`Shape::face_uv`]: a face's (u, v) box sampled on a grid, whether its
//!   outline is the four sides of the patch, and what borders each side;
//! * [`Shape::refit_face`]: the face rebuilt through displaced samples, the
//!   pole rows at each side held so the face meets its old border with
//!   position (G0), tangent (G1) or curvature (G2) kept exactly;
//! * [`Shape::warp`]: every face, edge and vertex moved by a displacement
//!   field (a Bernstein lattice or radial sources) and refitted within a
//!   tolerance.
//!
//! Both edits keep the topology, so face and edge order (and the history the
//! Rust side names faces from) is one to one, and a closed solid stays closed.

use crate::error::Result;
use crate::ffi;
use crate::ops::OpResult;
use crate::shape::{p3, Shape, Vec3};
use crate::topology::SurfaceType;

/// One side of a face's (u, v) box: 0 = u0, 1 = u1, 2 = v0, 3 = v1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UvSide {
    /// The face across it (the longest shared edge); None for a free or seam side.
    pub neighbor: Option<u32>,
    /// Largest angle between the two faces' normals along it, degrees.
    pub crease_deg: Option<f64>,
    pub neighbor_surface: Option<SurfaceType>,
}

/// A face's parameterisation.
#[derive(Debug, Clone, PartialEq)]
pub struct FaceUv {
    pub u: (f64, f64),
    pub v: (f64, f64),
    /// The face closes on itself in u (a seam joins u0 and u1), or in v.
    pub closed_u: bool,
    pub closed_v: bool,
    /// None when the outline is the patch's four sides; otherwise why not.
    pub not_rectangular: Option<String>,
    pub surface: SurfaceType,
    pub ns: u32,
    pub nt: u32,
    /// `ns` × `nt` samples, index j * ns + i (i along u), world space.
    pub points: Vec<Vec3>,
    /// Outward normals at the samples.
    pub normals: Vec<Vec3>,
    pub sides: [UvSide; 4],
}

/// What [`Shape::refit_face`] did.
#[derive(Debug)]
pub struct FaceRefit {
    pub result: OpResult,
    /// The new surface on the check grid, world space.
    pub check: Vec<Vec3>,
    /// Per side: largest angle between new and old normals (None: closed side).
    pub side_gap_deg: [Option<f64>; 4],
    /// Per side: largest change of the curvature across it, 1/mm.
    pub side_curvature_gap: [Option<f64>; 4],
    /// Largest distance of the face's own edges from the new surface, mm.
    pub edge_gap: f64,
}

/// How a radial source's influence falls off with distance.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Falloff {
    /// ½(1 + cos πr).
    #[default]
    Cosine,
    /// 1 − 3r² + 2r³.
    Cubic,
}

/// A displacement at a point, fading to nothing at `radius`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RadialSource {
    pub center: Vec3,
    pub displacement: Vec3,
    pub radius: f64,
}

/// A displacement field over space.
#[derive(Debug, Clone, PartialEq)]
pub enum Field {
    /// Trivariate Bernstein lattice over the box `origin` + `size`: `dims`
    /// points per axis, one displacement each, index (i * ny + j) * nz + k.
    Lattice {
        origin: Vec3,
        size: Vec3,
        dims: [u32; 3],
        moves: Vec<Vec3>,
    },
    Radial {
        sources: Vec<RadialSource>,
        falloff: Falloff,
    },
}

/// Faces a warp must leave exactly where they are (fixtures, mates,
/// keep-outs). The field is zero inside a box around each face (its own
/// bounding box grown by `margin_mm`) and rises to full strength over
/// `blend_mm` outside it; faces and edges inside a box are not touched at
/// all, so their geometry is bit-identical to the input.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Pins {
    pub faces: Vec<u32>,
    pub blend_mm: f64,
    pub margin_mm: f64,
}

/// What [`Shape::warp`] did.
#[derive(Debug)]
pub struct WarpResult {
    pub result: OpResult,
    /// Largest refit deviation over every changed face and edge, mm.
    pub max_deviation: f64,
    pub faces_changed: u32,
    /// Every face and edge refitted within the tolerance.
    pub refit_ok: bool,
}

fn vecs(flat: &[f64]) -> Vec<Vec3> {
    (0..flat.len() / 3)
        .map(|i| [flat[3 * i], flat[3 * i + 1], flat[3 * i + 2]])
        .collect()
}

fn opt(x: f64) -> Option<f64> {
    (x >= 0.0).then_some(x)
}

impl Shape {
    /// Sample face `face` on an `ns` × `nt` grid over its (u, v) box.
    pub fn face_uv(&self, face: u32, ns: u32, nt: u32) -> Result<FaceUv> {
        let o = ffi::deform_face_uv(self.raw(), face, ns, nt)?;
        let side = |k: usize| UvSide {
            neighbor: u32::try_from(o.side_neighbor[k]).ok(),
            crease_deg: opt(o.side_crease_deg[k]),
            neighbor_surface: (o.side_neighbor_surface[k] != 255)
                .then(|| SurfaceType::from_code(o.side_neighbor_surface[k])),
        };
        Ok(FaceUv {
            u: (o.u0, o.u1),
            v: (o.v0, o.v1),
            closed_u: o.closed_u,
            closed_v: o.closed_v,
            not_rectangular: (!o.rectangular).then(|| o.reason.to_string()),
            surface: SurfaceType::from_code(o.surface),
            ns: o.ns,
            nt: o.nt,
            points: vecs(&o.points),
            normals: vecs(&o.normals),
            sides: [side(0), side(1), side(2), side(3)],
        })
    }

    /// Rebuild face `face` through `targets` (an `ns` × `nt` grid over its
    /// (u, v) box, world space). `orders` per side (u0, u1, v0, v1): `Some(0)`
    /// keeps the border, `Some(1)` its tangent too, `Some(2)` its curvature
    /// too; `None` for a closed (seam) side. `check` is the grid the new
    /// surface is reported on.
    pub fn refit_face(
        &self,
        face: u32,
        (ns, nt): (u32, u32),
        targets: &[Vec3],
        orders: [Option<u8>; 4],
        check: (u32, u32),
    ) -> Result<FaceRefit> {
        let flat: Vec<f64> = targets.iter().flatten().copied().collect();
        let ord: Vec<u8> = orders.iter().map(|o| o.unwrap_or(255)).collect();
        let o = ffi::deform_face(self.raw(), face, ns, nt, &flat, &ord, check.0, check.1)?;
        let four = |v: &[f64]| [opt(v[0]), opt(v[1]), opt(v[2]), opt(v[3])];
        Ok(FaceRefit {
            check: vecs(&o.check),
            side_gap_deg: four(&o.side_gap_deg),
            side_curvature_gap: four(&o.side_curv_gap),
            edge_gap: o.edge_gap,
            result: OpResult::wrap(Ok(o.op), 1)?,
        })
    }

    /// Move the whole shape by `field`, refitting each changed face and edge
    /// within `tolerance` mm.
    pub fn warp(&self, field: &Field, tolerance: f64) -> Result<WarpResult> {
        self.warp_pinned(field, &Pins::default(), tolerance)
    }

    /// [`Shape::warp`] that leaves `pins` exactly in place.
    pub fn warp_pinned(&self, field: &Field, pins: &Pins, tolerance: f64) -> Result<WarpResult> {
        let pin = |mut f: ffi::WarpField| {
            f.pins = pins.faces.clone();
            f.pin_blend = pins.blend_mm;
            f.pin_margin = pins.margin_mm;
            f
        };
        let f = match field {
            Field::Lattice {
                origin,
                size,
                dims,
                moves,
            } => ffi::WarpField {
                kind: 0,
                origin: p3(*origin),
                size: p3(*size),
                nx: dims[0],
                ny: dims[1],
                nz: dims[2],
                moves: moves.iter().flatten().copied().collect(),
                profile: 0,
                pins: Vec::new(),
                pin_blend: 0.0,
                pin_margin: 0.0,
            },
            Field::Radial { sources, falloff } => ffi::WarpField {
                kind: 1,
                origin: p3([0.0; 3]),
                size: p3([0.0; 3]),
                nx: 0,
                ny: 0,
                nz: 0,
                moves: sources
                    .iter()
                    .flat_map(|s| {
                        [
                            s.center[0],
                            s.center[1],
                            s.center[2],
                            s.displacement[0],
                            s.displacement[1],
                            s.displacement[2],
                            s.radius,
                        ]
                    })
                    .collect(),
                profile: match falloff {
                    Falloff::Cosine => 0,
                    Falloff::Cubic => 1,
                },
                pins: Vec::new(),
                pin_blend: 0.0,
                pin_margin: 0.0,
            },
        };
        let o = ffi::deform_warp(self.raw(), &pin(f), tolerance)?;
        Ok(WarpResult {
            max_deviation: o.max_dev,
            faces_changed: o.faces_changed,
            refit_ok: o.refit_ok,
            result: OpResult::wrap(Ok(o.op), 1)?,
        })
    }
}

/// A solid's validity, each part measured ([`Shape::solid_check`]).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SolidCheck {
    pub valid: bool,
    pub solids: u32,
    pub shells: u32,
    pub free_edges: u32,
    pub self_intersections: u32,
    pub collapsed_faces: u32,
    pub volume: f64,
}

impl SolidCheck {
    /// One closed shell bounding one solid, no faults, no crossing faces, no
    /// collapsed faces, positive volume.
    pub fn ok(&self) -> bool {
        self.valid
            && self.solids == 1
            && self.shells == 1
            && self.free_edges == 0
            && self.self_intersections == 0
            && self.collapsed_faces == 0
            && self.volume > 0.0
    }
}

impl Shape {
    /// BRepCheck, shell and solid counts, free edges, collapsed faces, the
    /// volume and (when asked; it costs a boolean-style face intersection)
    /// self-intersections.
    pub fn solid_check(&self, self_intersection: bool) -> Result<SolidCheck> {
        let o = ffi::deform_solid_check(self.raw(), self_intersection)?;
        Ok(SolidCheck {
            valid: o.valid,
            solids: o.solids,
            shells: o.shells,
            free_edges: o.free_edges,
            self_intersections: o.self_intersections,
            collapsed_faces: o.collapsed_faces,
            volume: o.volume,
        })
    }
}
