//! Form features (R7-E): sketch regions wrapped onto a face, and sweeps that
//! keep their section square to an axis (coils with square or triangular
//! sections).
//!
//! Wrapping is length-preserving on developable faces: on a cylinder of
//! radius R a sketch length `s` along the circumference becomes the angle
//! `s / R`, and lengths along the axis stay as they are; a cone is unrolled
//! into its sector. The sketch is laid on the side of the face that the
//! sketch plane looks at (its normal), and it is centred on the plane through
//! the axis and that normal, so sketch x = 0 lands on the face's front.

use crate::error::Result;
use crate::ffi;
use crate::shape::{p3, Shape, Vec3};

impl Shape {
    /// The planar faces of `self` (regions in a sketch plane with normal
    /// `sketch_normal`) wrapped onto `target`, a planar, cylindrical or
    /// conical face: a compound of faces on the target's surface whose
    /// normals point the way the target's outward normal does, so a positive
    /// [`Shape::thicken`] embosses and a negative one debosses.
    pub fn wrap_onto(&self, target: &Shape, sketch_normal: Vec3) -> Result<Shape> {
        Shape::wrap(ffi::form_wrap_faces(
            target.raw(),
            self.raw(),
            &p3(sketch_normal),
        ))
    }

    /// `self` (a face or closed wire, the section) swept along `path` with a
    /// fixed binormal `axis`, so the section keeps its angle to the axis all
    /// the way (a square-section coil stays square to its axis). A solid.
    pub fn sweep_binormal(&self, path: &Shape, axis: Vec3) -> Result<Shape> {
        Shape::wrap(ffi::form_sweep_binormal(self.raw(), path.raw(), &p3(axis)))
    }
}

#[cfg(test)]
mod tests {
    use crate::{Curve3, Frame, Profile, Segment, Shape, TopoKind};
    use std::f64::consts::PI;

    /// A 10 mm square on the Front plane (normal −Y, x along X, y along Z), centred at height 15.
    fn square() -> Shape {
        Profile::new(Frame::with_x(
            [0.0, 0.0, 0.0],
            [0.0, -1.0, 0.0],
            [1.0, 0.0, 0.0],
        ))
        .with_polygon(&[[-5.0, 10.0], [5.0, 10.0], [5.0, 20.0], [-5.0, 20.0]])
        .face()
        .unwrap()
    }

    fn side_face(body: &Shape) -> Shape {
        let faces = body.faces().unwrap();
        let i = faces
            .iter()
            .position(|f| {
                f.surface == crate::SurfaceType::Cylinder || f.surface == crate::SurfaceType::Cone
            })
            .unwrap();
        body.face(i as u32).unwrap()
    }

    #[test]
    fn wrapped_square_keeps_its_lengths_and_debosses_exactly() {
        let cyl = Shape::cylinder(10.0, 30.0, None).unwrap();
        let wrapped = square()
            .wrap_onto(&side_face(&cyl), [0.0, -1.0, 0.0])
            .unwrap();
        assert_eq!(wrapped.count(TopoKind::Face), 1);
        let edges = wrapped.edges().unwrap();
        assert_eq!(edges.len(), 4);
        for e in &edges {
            assert!((e.length - 10.0).abs() < 1e-6, "edge length {}", e.length);
        }
        // On the side the Front plane looks at (−Y), centred on x = 0.
        let bb = wrapped.bounding_box().unwrap().unwrap();
        assert!(bb.min[1] < -9.0 && bb.max[1] < -8.0, "{bb:?}");
        assert!((bb.min[0] + bb.max[0]).abs() < 1e-6, "{bb:?}");
        // Area of the patch: arc 10 × height 10.
        assert!((wrapped.area().unwrap() - 100.0).abs() < 1e-6);
        // Deboss 1 mm: the wedge between R = 10 and 9 over 1 rad, 10 high.
        let tool = wrapped.face(0).unwrap().thicken(-1.0).unwrap().shape;
        let want = 0.5 * (100.0 - 81.0) * 10.0;
        assert!(
            (tool.volume().unwrap() - want).abs() < 1e-3,
            "{}",
            tool.volume().unwrap()
        );
        let cut = cyl
            .boolean(crate::BooleanOp::Cut, &[tool], &Default::default())
            .unwrap()
            .shape;
        let full = PI * 100.0 * 30.0;
        assert!((cut.volume().unwrap() - (full - want)).abs() < 1e-3);
        // Emboss 1 mm: between R = 10 and 11.
        let boss = wrapped.face(0).unwrap().thicken(1.0).unwrap().shape;
        assert!((boss.volume().unwrap() - 0.5 * (121.0 - 100.0) * 10.0).abs() < 1e-3);
    }

    #[test]
    fn wraps_onto_planes_and_cones_and_keeps_holes() {
        // A ring (square with a round hole) onto the top of a box: same area.
        let ring = Profile::new(Frame::with_x(
            [0.0, 0.0, 50.0],
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
        ))
        .with_polygon(&[[-5.0, -5.0], [5.0, -5.0], [5.0, 5.0], [-5.0, 5.0]])
        .with_loop(vec![Segment::Circle {
            center: [0.0, 0.0],
            radius: 2.0,
        }])
        .face()
        .unwrap();
        let bx = Shape::cuboid([-20.0, -20.0, 0.0], [40.0, 40.0, 10.0]).unwrap();
        let top = bx
            .faces()
            .unwrap()
            .iter()
            .position(|f| f.normal.is_some_and(|n| n[2] > 0.9))
            .unwrap();
        let w = ring
            .wrap_onto(&bx.face(top as u32).unwrap(), [0.0, 0.0, 1.0])
            .unwrap();
        assert!((w.area().unwrap() - (100.0 - PI * 4.0)).abs() < 1e-6);
        let bb = w.bounding_box().unwrap().unwrap();
        assert!((bb.max[2] - 10.0).abs() < 1e-6);
        // A cone: the developed patch keeps its area.
        let cone = Shape::cone(12.0, 8.0, 30.0, None).unwrap();
        let w = square()
            .wrap_onto(&side_face(&cone), [0.0, -1.0, 0.0])
            .unwrap();
        let a = w.area().unwrap();
        assert!((a - 100.0).abs() / 100.0 < 0.02, "cone patch area {a}");
    }

    #[test]
    fn square_section_coil() {
        let path = Shape::path_wire(&[Curve3::Helix {
            origin: [0.0; 3],
            axis: [0.0, 0.0, 1.0],
            x: [1.0, 0.0, 0.0],
            radius: 10.0,
            pitch: 5.0,
            turns: 3.0,
            left_handed: false,
            taper: 0.0,
        }])
        .unwrap();
        // 2 × 2 square in the XZ plane at the helix start (10, 0, 0).
        let sec = Profile::new(Frame::with_x(
            [10.0, 0.0, 0.0],
            [0.0, -1.0, 0.0],
            [1.0, 0.0, 0.0],
        ))
        .with_polygon(&[[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]])
        .face()
        .unwrap();
        let coil = sec.sweep_binormal(&path, [0.0, 0.0, 1.0]).unwrap();
        let v = coil.volume().unwrap();
        // Section area × path length in the XY projection (the section is in the axial plane).
        let want = 4.0 * 3.0 * 2.0 * PI * 10.0;
        assert!((v - want).abs() / want < 0.005, "{v} vs {want}");
        let bb = coil.bounding_box().unwrap().unwrap();
        assert!((bb.max[0] - 11.0).abs() < 0.05, "{bb:?}");
    }
}
