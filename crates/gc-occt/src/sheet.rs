//! R7-B: sheet metal: exact unfolding of a folded sheet and the wrap of a
//! flat strip onto a bend (`cpp/sheet.cpp`).
//!
//! # Conventions
//! A sheet has two sides. *Side A* is the side the fixed face is on; the
//! unfold crosses only tangent edges from it, so it develops exactly the
//! faces of side A (flats and the bend cylinders on that side). A bend is
//! *up* when it folds towards side A (side A is its inside).
//!
//! In the wrap, a flat point at `(s, w, h)` on the strip frame (`s` across
//! the bend from its start, `w` along it, `h ≤ 0` depth below side A) goes to
//! the angle `s / r_neutral` around the bend axis, at the radius that keeps
//! its depth: the inner face at `r_inner`, the outer at `r_inner + t`.

use crate::error::Result;
use crate::ffi;
use crate::shape::{v3, Frame, Shape, Vec3};

/// One bend found by [`Shape::sheet_unfold`].
#[derive(Debug, Clone, PartialEq)]
pub struct UnfoldBend {
    /// Side-A face index of the bend, and the face the unfold reached it from.
    pub face: u32,
    pub parent: u32,
    /// Inner radius (mm).
    pub radius: f64,
    /// Bend angle (radians).
    pub angle: f64,
    /// Folds towards side A.
    pub up: bool,
    pub neutral_radius: f64,
    /// Length along the bend axis.
    pub length: f64,
    /// Area of the bend region in the flat.
    pub flat_area: f64,
    pub axis_origin: Vec3,
    pub axis_dir: Vec3,
    /// Flat boundary line where the bend starts (on the parent's side).
    pub start: [[f64; 2]; 2],
    /// Flat centre line.
    pub center: [[f64; 2]; 2],
    /// Flat boundary line where the bend ends.
    pub end: [[f64; 2]; 2],
    /// Where the bend starts when folded: a side-A point on its start line,
    /// the direction into the bend, side A's normal there.
    pub fold_origin: Vec3,
    pub fold_s: Vec3,
    pub fold_n: Vec3,
    /// The same start in the flat (3D, on the flat's side A).
    pub flat_origin: Vec3,
    pub flat_s: Vec3,
}

/// One edge of the flat outline, in flat (x, y).
#[derive(Debug, Clone, PartialEq)]
pub enum FlatCurve {
    Line([f64; 2], [f64; 2]),
    Arc {
        start: [f64; 2],
        mid: [f64; 2],
        end: [f64; 2],
        center: [f64; 2],
        radius: f64,
    },
    Circle {
        center: [f64; 2],
        radius: f64,
    },
    /// Free-form (a hole drilled through a bend): its polyline only.
    Other,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlatEdge {
    pub curve: FlatCurve,
    /// On the outer boundary (not a hole).
    pub outer: bool,
    pub loop_index: u32,
    /// Polyline in traversal order.
    pub points: Vec<[f64; 2]>,
}

/// One developed face of side A.
#[derive(Debug, Clone, PartialEq)]
pub struct UnfoldFace {
    pub face: u32,
    /// The face the unfold reached it from (`None` for the fixed face).
    pub parent: Option<u32>,
    pub bend: bool,
    /// Flats: flat → folded, row-major 4x4.
    pub to_folded: Option<[f64; 16]>,
}

/// Result of [`Shape::sheet_unfold`].
#[derive(Clone)]
pub struct Unfolded {
    /// The flat solid: side A on the fixed face's plane, `t` deep behind it.
    pub flat: Shape,
    /// Every developed side-A face (a compound, in `faces` order).
    pub faces_flat: Shape,
    /// Flat frame: origin, side-A normal (`z`) and X.
    pub frame: Frame,
    pub bends: Vec<UnfoldBend>,
    pub edges: Vec<FlatEdge>,
    pub faces: Vec<UnfoldFace>,
    pub warnings: Vec<String>,
    /// Sum of the developed faces' areas, and the area of their union: more
    /// in the sum means the flat overlaps itself.
    pub faces_area: f64,
    pub area: f64,
}

fn pt(v: &[f64], i: usize) -> [f64; 2] {
    [v[2 * i], v[2 * i + 1]]
}

fn v3s(v: &[f64], i: usize) -> Vec3 {
    [v[3 * i], v[3 * i + 1], v[3 * i + 2]]
}

impl Shape {
    /// Develop this sheet-metal solid flat from its face `fixed_face` (which
    /// stays where it is). `frame` gives the flat (x, y) axes: its origin is
    /// projected onto the fixed face's plane and its X onto that plane. Bends
    /// use the neutral radius `r_inner + k_factor * thickness`.
    pub fn sheet_unfold(
        &self,
        fixed_face: u32,
        frame: &Frame,
        thickness: f64,
        k_factor: f64,
    ) -> Result<Unfolded> {
        let o = ffi::sheet_unfold(self.raw(), fixed_face, &frame.ax3(), thickness, k_factor)?;
        let bends = o
            .bends
            .iter()
            .map(|b| UnfoldBend {
                face: b.face,
                parent: b.parent,
                radius: b.radius,
                angle: b.angle,
                up: b.up,
                neutral_radius: b.neutral,
                length: b.length,
                flat_area: b.area,
                axis_origin: v3(b.axis_origin),
                axis_dir: v3(b.axis_dir),
                start: [pt(&b.lines, 0), pt(&b.lines, 1)],
                center: [pt(&b.lines, 2), pt(&b.lines, 3)],
                end: [pt(&b.lines, 4), pt(&b.lines, 5)],
                fold_origin: v3s(&b.fold, 0),
                fold_s: v3s(&b.fold, 1),
                fold_n: v3s(&b.fold, 2),
                flat_origin: v3s(&b.fold, 3),
                flat_s: v3s(&b.fold, 4),
            })
            .collect();
        let edges = o
            .edges
            .iter()
            .map(|e| {
                let d = &e.data;
                let curve = match e.kind {
                    0 if d.len() >= 4 => FlatCurve::Line(pt(d, 0), pt(d, 1)),
                    1 if d.len() >= 9 => FlatCurve::Arc {
                        start: pt(d, 0),
                        mid: pt(d, 1),
                        end: pt(d, 2),
                        center: pt(d, 3),
                        radius: d[8],
                    },
                    3 if d.len() >= 9 => FlatCurve::Circle {
                        center: pt(d, 3),
                        radius: d[8],
                    },
                    _ => FlatCurve::Other,
                };
                FlatEdge {
                    curve,
                    outer: e.outer,
                    loop_index: e.loop_index,
                    points: (0..e.points.len() / 2).map(|i| pt(&e.points, i)).collect(),
                }
            })
            .collect();
        let faces = o
            .faces
            .iter()
            .map(|f| UnfoldFace {
                face: f.face,
                parent: u32::try_from(f.parent).ok(),
                bend: f.bend,
                to_folded: (f.to_folded.len() == 12).then(|| {
                    let mut m = crate::ops::IDENTITY;
                    m[..12].copy_from_slice(&f.to_folded);
                    m
                }),
            })
            .collect();
        Ok(Unfolded {
            flat: Shape::from_ptr(o.flat),
            faces_flat: Shape::from_ptr(o.faces_flat),
            frame: Frame::with_x(v3(o.frame.origin), v3(o.frame.dir), v3(o.frame.xdir)),
            bends,
            edges,
            faces,
            warnings: o.warnings.iter().map(|s| s.to_string()).collect(),
            faces_area: o.faces_area,
            area: o.area,
        })
    }

    /// Wrap the side-A face(s) of a flat strip (`self`, lying on the plane of
    /// `flat`: origin on the bend's start line, `z` = side-A normal, `x` =
    /// across the bend) onto a bend whose start is `bend` (same meaning, where
    /// it is folded). Returns the bend solid(s). See the module docs.
    pub fn sheet_wrap(
        &self,
        flat: &Frame,
        bend: &Frame,
        r_inner: f64,
        thickness: f64,
        r_neutral: f64,
        up: bool,
    ) -> Result<Shape> {
        Ok(Shape::from_ptr(ffi::sheet_wrap(
            self.raw(),
            &flat.ax3(),
            &bend.ax3(),
            r_inner,
            thickness,
            r_neutral,
            up,
        )?))
    }
}
