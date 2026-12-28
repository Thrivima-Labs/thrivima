//! Exact B-Rep geometric queries on [`Shape`]:
//! - [`Shape::raycast`]: exact ray-face intersection (`IntCurvesFace_ShapeIntersector`),
//! - [`Shape::section_area`]: exact planar cross-sectional area (`BRepAlgoAPI_Common` + `BRepGProp`),
//! - [`Shape::boundary_normals`]: exact outward face normals & crease detection at 3D points,
//! - [`Shape::exact_interference`]: exact solid clash volume & minimum clearance gap.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{p3, v3, Shape, Vec3};

/// One exact intersection of a ray with a face of a [`Shape`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RayHit {
    /// 3D hit point on the B-Rep surface (mm).
    pub point: Vec3,
    /// Ray parameter `t >= 0` (distance in mm along the unit ray direction).
    pub t: f64,
    /// Stable 0-based face index (`TopoKind::Face`).
    pub face_index: u32,
    /// Outward unit face normal at the hit `(u, v)`.
    pub normal: Vec3,
    /// Surface `u` parameter at the hit point.
    pub u: f64,
    /// Surface `v` parameter at the hit point.
    pub v: f64,
}

/// Outward normal and crease classification for a single queried 3D point.
#[derive(Debug, Clone, PartialEq)]
pub struct BoundaryNormalResult {
    /// True when the point lies within `tol` of at least one face.
    pub on_boundary: bool,
    /// True when more than one distinct outward normal meets at the point (sharp edge/corner).
    pub is_crease: bool,
    /// Deduplicated outward unit normals of faces within `tol`.
    pub normals: Vec<Vec3>,
    /// Stable 0-based indices of all faces within `tol` of the point.
    pub face_indices: Vec<u32>,
    /// Minimum Euclidean distance from the query point to the shape (mm).
    pub distance_mm: f64,
}

/// Classification of the exact spatial relationship between two solids.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InterferenceStatus {
    /// Solids do not touch or overlap (`clearance_gap_mm > 0`).
    Separate,
    /// Solids make surface/edge/vertex contact without volumetric overlap.
    Touching,
    /// Solids share a positive intersection volume (`overlap_volume_mm3 > 0`).
    Overlapping,
}

impl InterferenceStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            InterferenceStatus::Separate => "separate",
            InterferenceStatus::Touching => "touching",
            InterferenceStatus::Overlapping => "overlapping",
        }
    }
}

/// Exact B-Rep interference and clearance result between two solids.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExactInterference {
    pub status: InterferenceStatus,
    /// Exact overlapping solid volume in mm³ (0 when separate or touching).
    pub overlap_volume_mm3: f64,
    /// Exact minimum clearance gap in mm (0 when touching or overlapping).
    pub clearance_gap_mm: f64,
}

impl Shape {
    /// Exact B-Rep ray casting against all faces of `self`.
    ///
    /// Returns one hit list per input ray, with all hits at `t >= 0` sorted
    /// by ascending `t` (mm along the normalized ray direction).
    pub fn raycast(&self, origins: &[[f64; 3]], dirs: &[[f64; 3]]) -> Result<Vec<Vec<RayHit>>> {
        if origins.len() != dirs.len() {
            return Err(OcctError::InvalidInput(
                "raycast origins and dirs must have the same length".into(),
            ));
        }
        let o: Vec<ffi::P3> = origins.iter().copied().map(p3).collect();
        let d: Vec<ffi::P3> = dirs.iter().copied().map(p3).collect();
        let flat = ffi::query_raycast(self.raw(), &o, &d)?;
        let mut grouped: Vec<Vec<RayHit>> = vec![Vec::new(); origins.len()];
        for h in flat {
            let idx = h.ray_index as usize;
            if let Some(bucket) = grouped.get_mut(idx) {
                bucket.push(RayHit {
                    point: v3(h.point),
                    t: h.t,
                    face_index: h.face_index,
                    normal: v3(h.normal),
                    u: h.u,
                    v: h.v,
                });
            }
        }
        for hits in &mut grouped {
            hits.sort_by(|a, b| a.t.total_cmp(&b.t));
        }
        Ok(grouped)
    }

    /// Exact planar cross-sectional area (mm²) of `self` cut by the plane
    /// passing through `origin` with normal `normal`.
    pub fn section_area(&self, origin: [f64; 3], normal: [f64; 3]) -> Result<f64> {
        Ok(ffi::query_section_area(self.raw(), &p3(origin), &p3(normal))?)
    }

    /// Exact outward unit normals and crease detection for each 3D query point
    /// within `tol` mm of the boundary of `self`.
    pub fn boundary_normals(
        &self,
        points: &[[f64; 3]],
        tol: f64,
    ) -> Result<Vec<BoundaryNormalResult>> {
        let pts: Vec<ffi::P3> = points.iter().copied().map(p3).collect();
        let raw = ffi::query_boundary_normals(self.raw(), &pts, tol)?;
        Ok(raw
            .into_iter()
            .map(|r| BoundaryNormalResult {
                on_boundary: r.on_boundary,
                is_crease: r.is_crease,
                normals: r.normals.into_iter().map(v3).collect(),
                face_indices: r.face_indices,
                distance_mm: r.distance_mm,
            })
            .collect())
    }

    /// Exact B-Rep interference volume (mm³) and minimum clearance gap (mm)
    /// between `self` and `other`.
    pub fn exact_interference(&self, other: &Shape) -> Result<ExactInterference> {
        let r = ffi::query_exact_interference(self.raw(), other.raw())?;
        let status = match r.status {
            2 => InterferenceStatus::Overlapping,
            1 => InterferenceStatus::Touching,
            _ => InterferenceStatus::Separate,
        };
        Ok(ExactInterference {
            status,
            overlap_volume_mm3: r.overlap_volume_mm3,
            clearance_gap_mm: r.clearance_gap_mm,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Shape;

    fn approx(a: f64, b: f64, tol: f64) {
        assert!(
            (a - b).abs() <= tol,
            "expected {a} ≈ {b} (diff {}, tol {tol})",
            (a - b).abs()
        );
    }

    #[test]
    fn raycast_box_and_cylinder() {
        let bx = Shape::cuboid([0.0, 0.0, 0.0], [10.0, 20.0, 30.0]).unwrap();
        let hits = bx
            .raycast(
                &[[-5.0, 10.0, 15.0], [5.0, 10.0, 100.0]],
                &[[1.0, 0.0, 0.0], [1.0, 0.0, 0.0]],
            )
            .unwrap();
        assert_eq!(hits.len(), 2);
        // Ray 0 enters at x=0 (t=5) and exits at x=10 (t=15).
        assert_eq!(hits[0].len(), 2);
        approx(hits[0][0].t, 5.0, 1e-6);
        approx(hits[0][0].point[0], 0.0, 1e-6);
        approx(hits[0][0].point[1], 10.0, 1e-6);
        approx(hits[0][0].point[2], 15.0, 1e-6);
        approx(hits[0][0].normal[0], -1.0, 1e-6);
        approx(hits[0][0].normal[1], 0.0, 1e-6);
        approx(hits[0][0].normal[2], 0.0, 1e-6);

        approx(hits[0][1].t, 15.0, 1e-6);
        approx(hits[0][1].point[0], 10.0, 1e-6);
        approx(hits[0][1].normal[0], 1.0, 1e-6);
        assert_ne!(hits[0][0].face_index, hits[0][1].face_index);
        // Ray 1 misses completely.
        assert!(hits[1].is_empty());

        // Cylinder of radius 5, height 20 along +Z at origin.
        let cyl = Shape::cylinder(5.0, 20.0, None).unwrap();
        let chits = cyl
            .raycast(&[[-10.0, 0.0, 10.0]], &[[1.0, 0.0, 0.0]])
            .unwrap();
        assert_eq!(chits[0].len(), 2);
        approx(chits[0][0].t, 5.0, 1e-6);
        approx(chits[0][0].point[0], -5.0, 1e-6);
        approx(chits[0][0].normal[0], -1.0, 1e-6);
        approx(chits[0][1].t, 15.0, 1e-6);
        approx(chits[0][1].point[0], 5.0, 1e-6);
        approx(chits[0][1].normal[0], 1.0, 1e-6);
        // Both hits are on the same cylindrical lateral face.
        assert_eq!(chits[0][0].face_index, chits[0][1].face_index);
    }

    #[test]
    fn section_area_box_and_cylinder() {
        let bx = Shape::cuboid([0.0, 0.0, 0.0], [10.0, 20.0, 30.0]).unwrap();
        // XY plane at z = 15: area = 10 * 20 = 200.
        approx(
            bx.section_area([0.0, 0.0, 15.0], [0.0, 0.0, 1.0]).unwrap(),
            200.0,
            1e-6,
        );
        // YZ plane at x = 5 (even with origin far away on the plane): area = 20 * 30 = 600.
        approx(
            bx.section_area([5.0, 500.0, -200.0], [1.0, 0.0, 0.0])
                .unwrap(),
            600.0,
            1e-6,
        );
        // Plane outside the box: area = 0.
        approx(
            bx.section_area([0.0, 0.0, 50.0], [0.0, 0.0, 1.0]).unwrap(),
            0.0,
            1e-9,
        );

        // Cylinder r = 5, h = 20: horizontal cut area = pi * 25.
        let cyl = Shape::cylinder(5.0, 20.0, None).unwrap();
        let expected = std::f64::consts::PI * 25.0;
        approx(
            cyl.section_area([0.0, 0.0, 10.0], [0.0, 0.0, 1.0]).unwrap(),
            expected,
            1e-5,
        );
    }

    #[test]
    fn boundary_normals_smooth_vs_crease() {
        let bx = Shape::cuboid([0.0, 0.0, 0.0], [10.0, 20.0, 30.0]).unwrap();
        let res = bx
            .boundary_normals(
                &[
                    [5.0, 10.0, 30.0],  // interior of top face (+Z)
                    [10.0, 10.0, 30.0], // sharp edge between +X and +Z faces
                    [10.0, 20.0, 30.0], // sharp corner (+X, +Y, +Z)
                    [5.0, 10.0, 35.0],  // outside by 5 mm
                ],
                1e-3,
            )
            .unwrap();
        assert_eq!(res.len(), 4);

        // Smooth interior face point
        assert!(res[0].on_boundary);
        assert!(!res[0].is_crease);
        assert_eq!(res[0].normals.len(), 1);
        assert_eq!(res[0].face_indices.len(), 1);
        approx(res[0].normals[0][2], 1.0, 1e-6);
        approx(res[0].distance_mm, 0.0, 1e-6);

        // Sharp edge: 2 faces, 2 orthogonal normals
        assert!(res[1].on_boundary);
        assert!(res[1].is_crease);
        assert_eq!(res[1].normals.len(), 2);
        assert_eq!(res[1].face_indices.len(), 2);
        let dot = res[1].normals[0][0] * res[1].normals[1][0]
            + res[1].normals[0][1] * res[1].normals[1][1]
            + res[1].normals[0][2] * res[1].normals[1][2];
        approx(dot, 0.0, 1e-6);

        // Sharp corner: 3 faces, 3 normals
        assert!(res[2].on_boundary);
        assert!(res[2].is_crease);
        assert_eq!(res[2].normals.len(), 3);
        assert_eq!(res[2].face_indices.len(), 3);

        // Off-boundary point
        assert!(!res[3].on_boundary);
        assert!(!res[3].is_crease);
        assert!(res[3].normals.is_empty());
        approx(res[3].distance_mm, 5.0, 1e-6);

        // Smooth cylindrical seam point (x=5, y=0, z=10 on cylinder r=5): single normal, not a crease
        let cyl = Shape::cylinder(5.0, 20.0, None).unwrap();
        let cres = cyl.boundary_normals(&[[5.0, 0.0, 10.0]], 1e-3).unwrap();
        assert!(cres[0].on_boundary);
        assert!(!cres[0].is_crease);
        assert_eq!(cres[0].normals.len(), 1);
        approx(cres[0].normals[0][0], 1.0, 1e-6);
    }

    #[test]
    fn exact_interference_separate_touching_overlapping() {
        let a = Shape::cuboid([0.0, 0.0, 0.0], [10.0, 10.0, 10.0]).unwrap();

        // Separate by 5 mm along +X
        let b_sep = Shape::cuboid([15.0, 0.0, 0.0], [10.0, 10.0, 10.0]).unwrap();
        let sep = a.exact_interference(&b_sep).unwrap();
        assert_eq!(sep.status, InterferenceStatus::Separate);
        approx(sep.overlap_volume_mm3, 0.0, 1e-9);
        approx(sep.clearance_gap_mm, 5.0, 1e-6);

        // Touching along x = 10 plane
        let b_touch = Shape::cuboid([10.0, 0.0, 0.0], [10.0, 10.0, 10.0]).unwrap();
        let touch = a.exact_interference(&b_touch).unwrap();
        assert_eq!(touch.status, InterferenceStatus::Touching);
        approx(touch.overlap_volume_mm3, 0.0, 1e-9);
        approx(touch.clearance_gap_mm, 0.0, 1e-6);

        // Overlapping by 3 x 10 x 10 = 300 mm^3
        let b_ov = Shape::cuboid([7.0, 0.0, 0.0], [10.0, 10.0, 10.0]).unwrap();
        let ov = a.exact_interference(&b_ov).unwrap();
        assert_eq!(ov.status, InterferenceStatus::Overlapping);
        approx(ov.overlap_volume_mm3, 300.0, 1e-5);
        approx(ov.clearance_gap_mm, 0.0, 1e-9);

        // Fully contained smaller box (2 x 2 x 2 = 8 mm^3) inside a
        let b_in = Shape::cuboid([4.0, 4.0, 4.0], [2.0, 2.0, 2.0]).unwrap();
        let inside = a.exact_interference(&b_in).unwrap();
        assert_eq!(inside.status, InterferenceStatus::Overlapping);
        approx(inside.overlap_volume_mm3, 8.0, 1e-5);
        approx(inside.clearance_gap_mm, 0.0, 1e-9);
    }
}
