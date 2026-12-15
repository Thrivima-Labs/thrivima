//! Drawing support: hidden-line removal and planar sections.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::ops::unit_cross;
use crate::primitives::Vec2;
use crate::shape::{norm, p3, scale, Frame, Shape, Vec3};

/// One projected line of a drawing view.
#[derive(Debug, Clone, PartialEq)]
pub struct HlrLine {
    /// Points in view-plane coordinates (see [`Shape::hlr_project`]).
    pub points: Vec<Vec2>,
    /// Source edge index (stable) when the line is the projection of a
    /// model edge; `None` for silhouettes or when no edge matches. Matched
    /// geometrically (projected source edge through two interior points).
    pub source_edge: Option<u32>,
}

/// Lines of one visibility class, split by edge type.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HlrSet {
    /// Sharp edges (C0 between faces, free edges).
    pub sharp: Vec<HlrLine>,
    /// Smooth (G1/tangent) edges, e.g. fillet boundaries.
    pub smooth: Vec<HlrLine>,
    /// Sewn (G2+) edges such as seams.
    pub sewn: Vec<HlrLine>,
    /// Outlines: silhouettes of curved faces.
    pub outline: Vec<HlrLine>,
}

impl HlrSet {
    /// All lines of the set.
    pub fn all(&self) -> impl Iterator<Item = &HlrLine> {
        self.sharp
            .iter()
            .chain(&self.smooth)
            .chain(&self.sewn)
            .chain(&self.outline)
    }
}

/// Result of [`Shape::hlr_project`].
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HlrResult {
    pub visible: HlrSet,
    pub hidden: HlrSet,
    /// View-plane X axis in model space.
    pub x_axis: Vec3,
    /// View-plane Y axis in model space.
    pub y_axis: Vec3,
}

/// One connected piece of a planar section.
#[derive(Debug, Clone, PartialEq)]
pub struct SectionWire {
    pub closed: bool,
    /// Exact length of the section curves.
    pub length: f64,
    /// Discretized points in the plane frame (u along `frame.x`, v along
    /// `frame.z × frame.x`).
    pub points: Vec<Vec2>,
}

fn pairs(v: &[f64]) -> Vec<Vec2> {
    v.as_chunks::<2>().0.to_vec()
}

impl Shape {
    /// Hidden-line projection for drawings.
    ///
    /// `view_dir` points from the model towards the viewer (a top view is
    /// `[0, 0, 1]`); `up_dir` is the model direction that appears as +Y on
    /// the sheet. View coordinates: x = model · (up × view), y = model · up'
    /// (up made perpendicular to the view direction), origin at the model
    /// origin. `exact` selects `HLRBRep_Algo` (exact curves) over
    /// `HLRBRep_PolyAlgo` (on the tessellation; much faster for big models).
    pub fn hlr_project(&self, view_dir: Vec3, up_dir: Vec3, exact: bool) -> Result<HlrResult> {
        self.hlr_project_with(view_dir, up_dir, exact, 0.0)
    }

    /// [`Shape::hlr_project`] with an explicit discretization deflection for
    /// curved lines (≤ 0: 0.1% of the model size).
    pub fn hlr_project_with(
        &self,
        view_dir: Vec3,
        up_dir: Vec3,
        exact: bool,
        deflection: f64,
    ) -> Result<HlrResult> {
        let n = norm(view_dir);
        if n.is_nan() || n <= 1e-12 {
            return Err(OcctError::InvalidInput(
                "view direction must be non-zero".into(),
            ));
        }
        let z = scale(view_dir, 1.0 / n);
        let x = unit_cross(up_dir, z).ok_or_else(|| {
            OcctError::InvalidInput(
                "up direction must not be parallel to the view direction".into(),
            )
        })?;
        let y = unit_cross(z, x).expect("orthonormal");
        let lines = ffi::hlr_project(self.raw(), &p3(z), &p3(x), exact, deflection)?;
        let mut out = HlrResult {
            x_axis: x,
            y_axis: y,
            ..HlrResult::default()
        };
        for l in lines {
            let set = if l.visible {
                &mut out.visible
            } else {
                &mut out.hidden
            };
            let line = HlrLine {
                points: pairs(&l.points),
                source_edge: u32::try_from(l.source_edge).ok(),
            };
            match l.kind {
                0 => set.sharp.push(line),
                1 => set.smooth.push(line),
                2 => set.sewn.push(line),
                _ => set.outline.push(line),
            }
        }
        Ok(out)
    }

    /// Intersection curves with the plane `plane` (origin, normal `z`,
    /// in-plane `x`), chained into wires and discretized in plane
    /// coordinates.
    pub fn section(&self, plane: &Frame) -> Result<Vec<SectionWire>> {
        self.section_with(plane, 0.0)
    }

    /// [`Shape::section`] with an explicit deflection (≤ 0: 0.1% of size).
    pub fn section_with(&self, plane: &Frame, deflection: f64) -> Result<Vec<SectionWire>> {
        Ok(ffi::section(self.raw(), &plane.ax3(), deflection)?
            .into_iter()
            .map(|s| SectionWire {
                closed: s.closed,
                length: s.length,
                points: pairs(&s.points),
            })
            .collect())
    }

    /// The material cross-section as planar faces (for hatching).
    pub fn section_faces(&self, plane: &Frame) -> Result<Shape> {
        Shape::wrap(ffi::section_faces(self.raw(), &plane.ax3()))
    }
}
