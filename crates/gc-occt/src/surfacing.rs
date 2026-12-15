//! Surfacing: exact Coons boundary patches, blend and match surfaces with a
//! stated continuity (G0/G1/G2), fairing within a deviation budget, untrim,
//! reversing faces, and [`seam_continuity`], which measures how two faces
//! meet with the same instrument as the edge-continuity analysis
//! ([`Shape::edge_continuity`]).
//!
//! Blend and match build their result from cross-sections at stations along
//! the edge, so continuity is exact at the stations and approximate between
//! them: callers measure the seam afterwards and refuse a result that misses
//! the requested continuity instead of trusting the construction.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{p3, shape_list, v3, Shape, TopoKind, Vec3};
use crate::surfaces::Continuity;

/// A Coons patch, or where its curves fail to close.
#[derive(Debug, Clone)]
pub struct Coons {
    /// The patch; `None` when the curves do not close within the tolerance.
    pub face: Option<Shape>,
    /// The largest gap between consecutive curve ends (mm), after chaining.
    pub gap: f64,
    /// Midpoint of that gap.
    pub gap_at: Vec3,
    /// The gap is between the end of curve `gap_from` and the start of
    /// `gap_to` (indices into the curves given).
    pub gap_from: usize,
    pub gap_to: usize,
    /// The curves in the order they chain around the loop.
    pub order: Vec<usize>,
    /// Area of the patch (mm²); 0 when open.
    pub area: f64,
}

/// A matched surface.
#[derive(Debug, Clone)]
pub struct Matched {
    pub face: Shape,
    /// How far the matched edge moved at most (mm).
    pub moved: f64,
    pub stations: u32,
}

/// A faired surface and what fairing did.
#[derive(Debug, Clone)]
pub struct Faired {
    pub face: Shape,
    /// Measured distance of the new surface from the old (mm), sampled.
    pub max_deviation: f64,
    pub avg_deviation: f64,
    /// Largest |new − old| at the same parameters on the stopping grid (an
    /// upper bound of the nearest-point deviation there).
    pub bound: f64,
    /// Peak principal curvature (1/mm) before and after.
    pub peak_before: f64,
    pub peak_after: f64,
    pub iterations: u32,
}

impl Faired {
    /// Relative drop of the peak curvature (0.3 = 30 % lower).
    pub fn peak_reduction(&self) -> f64 {
        if self.peak_before <= 0.0 {
            0.0
        } else {
            1.0 - self.peak_after / self.peak_before
        }
    }
}

/// How two faces meet along their shared edge(s), measured after sewing
/// them (the edge-continuity analysis's numbers, summarised).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SeamReport {
    /// Samples taken along the seam.
    pub samples: usize,
    /// Largest distance between the two faces (mm).
    pub max_gap: f64,
    /// Largest angle between their normals (degrees).
    pub max_angle_deg: f64,
    /// Normal curvature across the seam on the second face divided by the
    /// first face's, lowest and highest over the samples (1 where both are
    /// flat).
    pub curvature_ratio_min: f64,
    pub curvature_ratio_max: f64,
    /// Largest |ratio − 1| (0.05 = 5 %).
    pub curvature_deviation: f64,
    /// Where the worst curvature deviation is.
    pub worst_at: Vec3,
    /// Normal curvature there on each side (1/mm).
    pub worst_k: [f64; 2],
}

impl SeamReport {
    /// Whether the seam meets `c` within the house limits: G0 gap ≤ `gap`,
    /// G1 angle < `angle_deg`, G2 curvature within `curvature` (fraction).
    pub fn meets(&self, c: Continuity, gap: f64, angle_deg: f64, curvature: f64) -> bool {
        let g0 = self.samples > 0 && self.max_gap <= gap;
        match c {
            Continuity::Contact => g0,
            Continuity::Tangent => g0 && self.max_angle_deg < angle_deg,
            Continuity::Curvature => {
                g0 && self.max_angle_deg < angle_deg && self.curvature_deviation <= curvature
            }
        }
    }
}

/// Below this (1/mm, a radius over 100 m) a side counts as flat.
const FLAT: f64 = 1e-5;

fn order_of(c: Continuity) -> u8 {
    match c {
        Continuity::Contact => 0,
        Continuity::Tangent => 1,
        Continuity::Curvature => 2,
    }
}

impl Shape {
    /// An exact bilinear Coons patch on 2–4 curves (edges or wires) chained
    /// end to start. Curves whose ends miss each other by more than
    /// `tolerance` (mm) give no face and the largest gap; within it, the
    /// ends are met at their midpoints. Three curves collapse one side to a
    /// point, two curves both.
    pub fn coons(curves: &[Shape], tolerance: f64) -> Result<Coons> {
        let o = ffi::surf_coons(&shape_list(curves), tolerance)?;
        Ok(Coons {
            face: o.closed.then(|| Shape::from_ptr(o.shape)),
            gap: o.gap,
            gap_at: v3(o.gap_at),
            gap_from: o.gap_from as usize,
            gap_to: o.gap_to as usize,
            order: o.order.iter().map(|&i| i as usize).collect(),
            area: o.area,
        })
    }

    /// A surface bridging `edge_a` (bounding `face_a`) and `edge_b`
    /// (bounding `face_b`), leaving each face across its edge in contact
    /// (a ruled surface), tangent (cubic cross-sections) or with the face's
    /// curvature (quintic). `tension` scales the cross tangents (1 = the
    /// gap's length). `stations` along the edges (0 = 41).
    #[allow(clippy::too_many_arguments)]
    pub fn blend_surface(
        edge_a: &Shape,
        face_a: &Shape,
        edge_b: &Shape,
        face_b: &Shape,
        continuity: Continuity,
        tension: [f64; 2],
        stations: u32,
    ) -> Result<Shape> {
        if !(tension[0] > 0.0 && tension[1] > 0.0) {
            return Err(OcctError::InvalidInput(
                "tension must be more than 0".into(),
            ));
        }
        Shape::wrap(ffi::surf_blend(
            edge_a.raw(),
            face_a.raw(),
            edge_b.raw(),
            face_b.raw(),
            order_of(continuity),
            tension[0],
            tension[1],
            stations,
        ))
    }

    /// This face (an untrimmed four-sided surface) rebuilt so its side
    /// `edge` lies on `target_edge` and leaves `target_face` in contact,
    /// tangent or curvature-continuous. The opposite side keeps its position
    /// and tangent. `stations` along the edge (0 = 41).
    pub fn match_to(
        &self,
        edge: &Shape,
        target_edge: &Shape,
        target_face: &Shape,
        continuity: Continuity,
        stations: u32,
    ) -> Result<Matched> {
        let o = ffi::surf_match(
            self.raw(),
            edge.raw(),
            target_edge.raw(),
            target_face.raw(),
            order_of(continuity),
            stations,
        )?;
        Ok(Matched {
            face: Shape::from_ptr(o.shape),
            moved: o.moved,
            stations: o.stations,
        })
    }

    /// Smooth this face (an untrimmed surface) by relaxing its inner control
    /// points, moving none by more than `max_deviation` mm, so the surface
    /// stays within it. `keep_rows` 1 fixes the border, 2 also the tangent
    /// along it.
    pub fn fair(&self, max_deviation: f64, keep_rows: u8) -> Result<Faired> {
        let o = ffi::surf_fair(self.raw(), max_deviation, keep_rows)?;
        Ok(Faired {
            face: Shape::from_ptr(o.shape),
            max_deviation: o.max_dev,
            avg_deviation: o.avg_dev,
            bound: o.bound,
            peak_before: o.k_before,
            peak_after: o.k_after,
            iterations: o.iterations,
        })
    }

    /// This face without its trim: `natural` gives the underlying surface's
    /// own bounds (its parameter box; unbounded directions keep the face's
    /// extent), otherwise only the holes are removed.
    pub fn untrim(&self, natural: bool) -> Result<Shape> {
        Shape::wrap(ffi::surf_untrim(self.raw(), natural))
    }

    /// The same shape with the given faces turned over.
    pub fn reverse_faces(&self, faces: &[u32]) -> Result<Shape> {
        Shape::wrap(ffi::surf_reverse_faces(self.raw(), faces))
    }

    /// A smooth B-spline face through a grid of `nu × nv` points (row-major
    /// in u): test surfaces and imported point grids.
    pub fn grid_surface(points: &[Vec3], nu: u32, nv: u32) -> Result<Shape> {
        let pts: Vec<ffi::P3> = points.iter().map(|&p| p3(p)).collect();
        Shape::wrap(ffi::surf_grid(&pts, nu, nv))
    }
}

/// Sew `a` and `b` (within `tolerance`) and measure every edge they share
/// with the edge-continuity analysis, `samples` per edge. The ratio is `b`'s
/// curvature over `a`'s. Errors when they do not sew along an edge.
pub fn seam_continuity(a: &Shape, b: &Shape, tolerance: f64, samples: u32) -> Result<SeamReport> {
    let k = Shape::knit(&[a.clone(), b.clone()], tolerance, false)?;
    let shell = &k.op.shape;
    // Which input each result face came from.
    let from: Vec<Option<usize>> = (0..shell.count(TopoKind::Face) as u32)
        .map(|f| k.op.history.face_origins(f).first().map(|o| o.input))
        .collect();
    let table = shell.edge_faces()?;
    let mut r = SeamReport {
        curvature_ratio_min: f64::INFINITY,
        curvature_ratio_max: f64::NEG_INFINITY,
        ..Default::default()
    };
    for (e, fs) in table.iter().enumerate() {
        if fs.len() != 2 {
            continue;
        }
        let (fa, fb) = (from[fs[0] as usize], from[fs[1] as usize]);
        if fa.is_none() || fb.is_none() || fa == fb {
            continue;
        }
        let c = shell.edge_continuity(e as u32, samples)?;
        // The ratio is b over a, whichever face the analysis took first.
        let swap = from.get(c.face_a as usize).copied().flatten() == Some(1);
        for s in &c.samples {
            r.samples += 1;
            r.max_gap = r.max_gap.max(s.gap);
            r.max_angle_deg = r.max_angle_deg.max(s.angle_deg);
            let (ka, kb) = if swap {
                (s.curvature_b, s.curvature_a)
            } else {
                (s.curvature_a, s.curvature_b)
            };
            let (ratio, dev) = if ka.abs() < FLAT && kb.abs() < FLAT {
                (1.0, 0.0)
            } else if ka.abs() < FLAT {
                (f64::INFINITY, f64::INFINITY)
            } else {
                let q = kb / ka;
                (q, (q - 1.0).abs())
            };
            r.curvature_ratio_min = r.curvature_ratio_min.min(ratio);
            r.curvature_ratio_max = r.curvature_ratio_max.max(ratio);
            if dev > r.curvature_deviation || r.samples == 1 {
                r.curvature_deviation = r.curvature_deviation.max(dev);
                r.worst_at = s.point;
                r.worst_k = [ka, kb];
            }
        }
    }
    if r.samples == 0 {
        return Err(OcctError::Failed(format!(
            "the two surfaces do not share an edge after sewing within {tolerance} mm"
        )));
    }
    Ok(r)
}
