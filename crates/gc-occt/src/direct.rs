//! R7-D: direct editing of faces (delete with heal, cap or leave open; offset;
//! turn into a plane; replace by another surface), the Dome solid, and the
//! face and edge measures feature recognition reads.
//!
//! Every edit returns an [`OpResult`] whose history input 0 is `self`, so the
//! faces it keeps keep their persistent names.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::ops::OpResult;
use crate::shape::{p3, Shape, Vec3};

/// What feature recognition needs to know about a face beyond its descriptor.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FaceMeasure {
    /// Angle swept about the axis, radians (revolved surfaces only).
    pub sweep: Option<f64>,
    /// The material is on the axis side (a hole, a concave fillet), or the
    /// face is hollow seen from outside (other curved faces).
    pub concave: bool,
    /// Extent along the axis, measured from the axis origin.
    pub span: Option<(f64, f64)>,
    /// Principal curvatures (min, max) at the middle of the face, signed
    /// against the outward normal (positive bends towards it).
    pub curvature: Option<(f64, f64)>,
}

/// The face indices a delete was blocked by, when the error says so.
pub fn blocked_faces(err: &OcctError) -> Vec<u32> {
    let OcctError::Failed(msg) = err else {
        return vec![];
    };
    msg.split_once("blocked:")
        .map(|(_, list)| {
            list.split(',')
                .filter_map(|s| s.trim().parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

impl Shape {
    /// Remove faces and extend their neighbours to close the gap (OCCT
    /// defeaturing): a fillet, a chamfer, a hole or a boss disappears.
    /// [`blocked_faces`] names the faces that could not be removed.
    pub fn defeature(&self, faces: &[u32]) -> Result<OpResult> {
        OpResult::wrap(ffi::op_defeature(self.raw(), faces), 1)
    }

    /// Remove faces without healing: `cap` closes the opening with a patch
    /// (planar where it can be) and returns a solid; otherwise the open
    /// shell is returned (a surface body).
    pub fn remove_faces(&self, faces: &[u32], cap: bool) -> Result<OpResult> {
        OpResult::wrap(ffi::op_remove_faces(self.raw(), faces, cap), 1)
    }

    /// Offset faces along their outward normals by per-face distances
    /// (positive adds material); neighbours extend or trim to meet them.
    pub fn offset_faces(&self, faces: &[u32], offsets: &[f64]) -> Result<OpResult> {
        OpResult::wrap(ffi::op_offset_faces(self.raw(), faces, offsets), 1)
    }

    /// Offset an entire solid uniformly along all face normals (positive grows,
    /// negative shrinks) with either rolling-ball (`arc_join = true`) or sharp
    /// mitered (`arc_join = false`) corners.
    pub fn offset_solid(&self, distance: f64, arc_join: bool) -> Result<OpResult> {
        OpResult::wrap(ffi::op_offset_solid(self.raw(), distance, arc_join), 1)
    }

    /// Turn a planar face about the line where it meets the plane through
    /// `origin` with `normal`, so it lies in that plane (not parallel to it).
    pub fn tilt_face(&self, face: u32, origin: Vec3, normal: Vec3) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_tilt_face(self.raw(), face, &p3(origin), &p3(normal)),
            1,
        )
    }

    /// Replace a planar face by the surface of `target` (a face): inside the
    /// face's footprint the part grows out to the surface and is cut beyond
    /// it. `reach` bounds the search along the normal (mm). Inputs: 0 =
    /// `self`, 1 = `target`.
    pub fn replace_face(&self, face: u32, target: &Shape, reach: f64) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_replace_face(self.raw(), face, target.raw(), reach),
            2,
        )
    }

    /// The dome solid standing on planar face `face` (to fuse, or to cut
    /// when `reverse`): a spherical cap, or a half-ellipsoid when
    /// `elliptical`, on a circular face; a smooth fill through the apex on
    /// any other outline, tangent to the side faces when `continuous`.
    pub fn dome(
        &self,
        face: u32,
        height: f64,
        elliptical: bool,
        continuous: bool,
        reverse: bool,
    ) -> Result<Shape> {
        Shape::wrap(ffi::make_dome(
            self.raw(),
            face,
            height,
            elliptical,
            continuous,
            reverse,
        ))
    }

    /// [`FaceMeasure`] of every face, in stable face order.
    pub fn face_measures(&self) -> Result<Vec<FaceMeasure>> {
        Ok(ffi::face_extras(self.raw())?
            .into_iter()
            .map(|x| FaceMeasure {
                sweep: x.has_axis.then_some(x.sweep),
                concave: x.concave,
                span: x.has_axis.then_some((x.t0, x.t1)),
                curvature: x.has_curvature.then_some((x.kmin, x.kmax)),
            })
            .collect())
    }

    /// Signed angle between the outward normals across every edge, degrees
    /// (stable edge order): positive convex, negative concave, about zero
    /// tangent; `None` where the edge does not join two faces.
    pub fn edge_dihedrals(&self) -> Result<Vec<Option<f64>>> {
        Ok(ffi::edge_dihedrals(self.raw())?
            .into_iter()
            .map(|a| a.is_finite().then_some(a))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BooleanOp, BooleanOptions, Frame, SurfaceType, TopoKind};
    use std::f64::consts::PI;

    fn close(a: f64, b: f64, tol: f64) {
        assert!((a - b).abs() <= tol * b.abs().max(1.0), "{a} vs {b}");
    }

    fn face_where(s: &Shape, f: impl Fn(&crate::FaceDescriptor) -> bool) -> u32 {
        s.faces()
            .unwrap()
            .iter()
            .find(|d| f(d))
            .expect("face")
            .index
    }

    fn plate_with_hole() -> Shape {
        let plate = Shape::cuboid([-10.0, -10.0, 0.0], [20.0, 20.0, 5.0]).unwrap();
        let pin = Shape::cylinder(
            1.5,
            7.0,
            Some(&Frame::with_x(
                [0.0, 0.0, -1.0],
                [0.0, 0.0, 1.0],
                [1.0, 0.0, 0.0],
            )),
        )
        .unwrap();
        plate
            .boolean(BooleanOp::Cut, &[pin], &BooleanOptions::default())
            .unwrap()
            .shape
    }

    #[test]
    fn delete_fillet_heals_back_to_the_box() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let f = b.fillet(&[0], 2.0).unwrap().shape;
        assert!(f.volume().unwrap() < 4000.0 - 1.0);
        let round = face_where(&f, |d| d.surface == SurfaceType::Cylinder);
        let healed = b_volume(&f.defeature(&[round]).unwrap().shape);
        close(healed, 4000.0, 1e-9);
    }

    fn b_volume(s: &Shape) -> f64 {
        s.volume().unwrap()
    }

    #[test]
    fn a_face_that_cannot_heal_is_named() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let top = face_where(&b, |d| d.centroid[2] > 9.9);
        let e = b.defeature(&[top]).unwrap_err();
        assert_eq!(blocked_faces(&e), vec![top], "{e}");
    }

    #[test]
    fn cap_and_leave_open() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let top = face_where(&b, |d| d.centroid[2] > 9.9);
        let open = b.remove_faces(&[top], false).unwrap().shape;
        assert_eq!(open.count(TopoKind::Face), 5);
        assert_eq!(open.count(TopoKind::Solid), 0);
        let capped = b.remove_faces(&[top], true).unwrap().shape;
        close(capped.volume().unwrap(), 4000.0, 1e-9);
    }

    #[test]
    fn offset_bore_is_exact_and_concentric() {
        let p = plate_with_hole();
        let bore = face_where(&p, |d| d.surface == SurfaceType::Cylinder);
        // Negative removes material: the Ø3 bore becomes Ø3.4.
        let r = p.offset_faces(&[bore], &[-0.2]).unwrap();
        close(
            r.shape.volume().unwrap(),
            400.0 * 5.0 - PI * 1.7 * 1.7 * 5.0,
            1e-9,
        );
        let d = r.shape.faces().unwrap();
        let cyl = d
            .iter()
            .find(|d| d.surface == SurfaceType::Cylinder)
            .unwrap();
        close(cyl.radius.unwrap(), 1.7, 1e-12);
        let a = cyl.axis.unwrap();
        assert!(a.origin[0].abs() < 1e-9 && a.origin[1].abs() < 1e-9);
        // The bore keeps its identity through the history.
        assert_eq!(r.history.face(0, bore).unwrap().modified.len(), 1);
    }

    #[test]
    fn move_top_face_by_five() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let top = face_where(&b, |d| d.centroid[2] > 9.9);
        let r = b.offset_faces(&[top], &[5.0]).unwrap();
        close(r.shape.volume().unwrap(), 20.0 * 20.0 * 15.0, 1e-9);
        let down = b.offset_faces(&[top], &[-3.0]).unwrap();
        close(down.shape.volume().unwrap(), 20.0 * 20.0 * 7.0, 1e-9);
    }

    #[test]
    fn tilt_top_face_into_a_plane() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let top = face_where(&b, |d| d.centroid[2] > 9.9);
        // z = 12 + 0.1 x over x in 0..20: mean height 13.
        let r = b
            .tilt_face(top, [0.0, 0.0, 12.0], [-0.1, 0.0, 1.0])
            .unwrap();
        close(r.shape.volume().unwrap(), 400.0 * 13.0, 1e-9);
    }

    #[test]
    fn replace_top_by_a_plane_face() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let top = face_where(&b, |d| d.centroid[2] > 9.9);
        let other = Shape::cuboid([-50.0, -50.0, 0.0], [100.0, 100.0, 14.0]).unwrap();
        let t = other
            .face(face_where(&other, |d| d.centroid[2] > 13.9))
            .unwrap();
        let r = b.replace_face(top, &t, 200.0).unwrap();
        close(r.shape.volume().unwrap(), 400.0 * 14.0, 1e-9);
        let lower = Shape::cuboid([-50.0, -50.0, 0.0], [100.0, 100.0, 4.0]).unwrap();
        let t = lower
            .face(face_where(&lower, |d| d.centroid[2] > 3.9))
            .unwrap();
        close(
            b.replace_face(top, &t, 200.0)
                .unwrap()
                .shape
                .volume()
                .unwrap(),
            400.0 * 4.0,
            1e-9,
        );
    }

    #[test]
    fn dome_cap_volume() {
        // Ø40 disc, height 10: the cap is πh(3a² + h²)/6.
        let disc = Shape::cylinder(20.0, 5.0, None).unwrap();
        let top = face_where(&disc, |d| {
            d.centroid[2] > 4.9 && d.surface == SurfaceType::Plane
        });
        let cap = disc.dome(top, 10.0, false, false, false).unwrap();
        close(
            cap.volume().unwrap(),
            PI * 10.0 * (3.0 * 400.0 + 100.0) / 6.0,
            1e-9,
        );
        // Half-ellipsoid with semi-axes 20, 20, 10.
        let el = disc.dome(top, 10.0, true, false, false).unwrap();
        close(el.volume().unwrap(), 2.0 / 3.0 * PI * 400.0 * 10.0, 1e-9);
        // Into the part: same volume, below the face.
        let inward = disc.dome(top, 3.0, false, false, true).unwrap();
        close(
            inward.volume().unwrap(),
            PI * 3.0 * (3.0 * 400.0 + 9.0) / 6.0,
            1e-9,
        );
        let bb = inward.bounding_box().unwrap().unwrap();
        assert!(bb.max[2] <= 5.0 + 1e-6 && bb.min[2] >= 2.0 - 1e-6);
    }

    #[test]
    fn dome_on_a_square_face() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let top = face_where(&b, |d| d.centroid[2] > 9.9);
        let d = b.dome(top, 4.0, false, false, false).unwrap();
        let bb = d.bounding_box().unwrap().unwrap();
        close(bb.max[2], 14.0, 1e-3);
        assert!(d.volume().unwrap() > 0.0);
    }

    #[test]
    fn measures_tell_holes_fillets_and_corners() {
        let p = plate_with_hole();
        let m = p.face_measures().unwrap();
        let d = p.faces().unwrap();
        let bore = d
            .iter()
            .position(|d| d.surface == SurfaceType::Cylinder)
            .unwrap();
        assert!(m[bore].concave);
        close(m[bore].sweep.unwrap(), 2.0 * PI, 1e-9);
        let (t0, t1) = m[bore].span.unwrap();
        close(t1 - t0, 5.0, 1e-9);
        // Box edges are convex right angles.
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        for a in b.edge_dihedrals().unwrap() {
            close(a.unwrap(), 90.0, 1e-9);
        }
        // A fillet meets its neighbours tangentially; a convex round is not concave.
        let f = b.fillet(&[0], 2.0).unwrap().shape;
        let fm = f.face_measures().unwrap();
        let fd = f.faces().unwrap();
        let round = fd
            .iter()
            .position(|d| d.surface == SurfaceType::Cylinder)
            .unwrap();
        assert!(!fm[round].concave);
        close(fm[round].sweep.unwrap(), PI / 2.0, 1e-9);
        let tangent = f
            .edge_dihedrals()
            .unwrap()
            .into_iter()
            .flatten()
            .filter(|a| a.abs() < 1e-6)
            .count();
        assert_eq!(tangent, 2);
        // The bore's rim edges are concave seen from the plate? No: convex 90°.
        let rims: Vec<f64> = p
            .edges_of_face(bore as u32)
            .unwrap()
            .into_iter()
            .filter_map(|e| p.edge_dihedrals().unwrap()[e as usize])
            .collect();
        assert!(rims.iter().all(|a| (a - 90.0).abs() < 1e-6), "{rims:?}");
        // An inside corner is concave.
        let l = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0])
            .unwrap()
            .boolean(
                BooleanOp::Cut,
                &[Shape::cuboid([10.0, -1.0, 5.0], [11.0, 22.0, 6.0]).unwrap()],
                &BooleanOptions::default(),
            )
            .unwrap()
            .shape;
        let concave = l
            .edge_dihedrals()
            .unwrap()
            .into_iter()
            .flatten()
            .filter(|a| *a < -89.0)
            .count();
        assert_eq!(concave, 1);
    }
}
