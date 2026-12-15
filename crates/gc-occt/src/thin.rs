//! Thin features: the planar wall a thin extrude, revolve or sweep is built
//! from, so the solid operation itself stays the one a full profile uses.
//! Also sweeps that twist or scale along their path.

use crate::error::Result;
use crate::ffi;
use crate::ops::OpResult;
use crate::shape::{Frame, Shape};

impl Shape {
    /// The thin wall of a profile in the plane `plane` (its origin and
    /// normal; the curves must lie in it), as a compound of faces.
    ///
    /// Faces and closed chains of curves give a band along every boundary,
    /// `side1` thick inside the profile and `side2` outside. Open chains
    /// give a strip with square ends, `side1` to the left of the chain's
    /// direction looking down the normal and `side2` to the right. Edges
    /// are joined into chains in any order.
    pub fn thin_wall(&self, plane: &Frame, side1: f64, side2: f64) -> Result<Shape> {
        Shape::wrap(ffi::thin_wall_2d(self.raw(), &plane.ax3(), side1, side2))
    }

    /// This profile face (holes allowed) swept along `path`, turning
    /// `twist` radians about the path in step with the distance along it
    /// and scaling linearly about the path from 1 to `scale` at the end.
    /// The frame it turns from does not turn by itself (rotation
    /// minimising), or is the Frenet frame with `frenet` (helices). History
    /// inputs: 0 = profile (its edges generate the side faces), 1 = path.
    pub fn sweep_law(
        &self,
        path: &Shape,
        frenet: bool,
        twist: f64,
        scale: f64,
    ) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_sweep_law(self.raw(), path.raw(), frenet, twist, scale),
            2,
        )
    }
}

#[cfg(test)]
mod tests {
    use crate::{Curve3, Frame, Profile, Shape, TopoKind};

    fn area(s: &Shape) -> f64 {
        s.mass_properties().unwrap().area
    }

    fn square(size: f64) -> Shape {
        let h = size / 2.0;
        Profile::new(Frame::world())
            .with_polygon(&[[-h, -h], [h, -h], [h, h], [-h, h]])
            .face()
            .unwrap()
    }

    #[test]
    fn closed_profile_walls_keep_sharp_corners() {
        let sq = square(20.0);
        // Inside: the outer size stays 20.
        let a = area(&sq.thin_wall(&Frame::world(), 2.0, 0.0).unwrap());
        assert!((a - (400.0 - 256.0)).abs() < 1e-6, "{a}");
        // Outside: 24 square, sharp corners.
        let a = area(&sq.thin_wall(&Frame::world(), 0.0, 2.0).unwrap());
        assert!((a - (576.0 - 400.0)).abs() < 1e-6, "{a}");
        // Both: 22 outside, 18 inside.
        let a = area(&sq.thin_wall(&Frame::world(), 1.0, 1.0).unwrap());
        assert!((a - (484.0 - 324.0)).abs() < 1e-6, "{a}");
        // Too thick: the wall would fill it.
        assert!(sq.thin_wall(&Frame::world(), 12.0, 0.0).is_err());
    }

    #[test]
    fn open_chain_becomes_a_strip_with_square_ends() {
        // An L: (0,0) → (30,0) → (30,20).
        let l = Shape::path_wire(&[
            Curve3::Line([0.0, 0.0, 0.0], [30.0, 0.0, 0.0]),
            Curve3::Line([30.0, 0.0, 0.0], [30.0, 20.0, 0.0]),
        ])
        .unwrap();
        // Left of the travel direction is inside the L's corner.
        let left = l.thin_wall(&Frame::world(), 2.0, 0.0).unwrap();
        assert_eq!(left.count(TopoKind::Face), 1);
        let a = area(&left);
        // 30×2 along the bottom + 2×18 up the side.
        assert!((a - (30.0 * 2.0 + 2.0 * 18.0)).abs() < 1e-6, "{a}");
        let bb = left.bounding_box().unwrap().unwrap();
        assert!(bb.min[1].abs() < 1e-6 && (bb.max[0] - 30.0).abs() < 1e-6);
        // Right side: outside the corner, the mitred corner square included.
        let a = area(&l.thin_wall(&Frame::world(), 0.0, 2.0).unwrap());
        assert!((a - (32.0 * 2.0 + 2.0 * 20.0)).abs() < 1e-6, "{a}");
        // Midplane.
        let a = area(&l.thin_wall(&Frame::world(), 1.0, 1.0).unwrap());
        assert!((a - (31.0 * 2.0 + 2.0 * 19.0)).abs() < 1e-6, "{a}");
    }

    #[test]
    fn a_single_line_and_an_arc_thicken() {
        let line = Shape::curves(&[Curve3::Line([0.0, 0.0, 0.0], [50.0, 0.0, 0.0])]).unwrap();
        let a = area(&line.thin_wall(&Frame::world(), 1.5, 1.5).unwrap());
        assert!((a - 150.0).abs() < 1e-6, "{a}");
        // Counter-clockwise half circle: its left is the centre.
        let arc = Shape::path_wire(&[Curve3::Arc3(
            [10.0, 0.0, 0.0],
            [0.0, 10.0, 0.0],
            [-10.0, 0.0, 0.0],
        )])
        .unwrap();
        // Half annulus 10…12.
        let a = area(&arc.thin_wall(&Frame::world(), 0.0, 2.0).unwrap());
        let want = std::f64::consts::PI / 2.0 * (144.0 - 100.0);
        assert!((a - want).abs() < 1e-4, "{a} vs {want}");
    }

    fn square_at_origin(size: f64) -> Shape {
        let h = size / 2.0;
        Profile::new(Frame::world())
            .with_polygon(&[[-h, -h], [h, -h], [h, h], [-h, h]])
            .face()
            .unwrap()
    }

    fn up(len: f64) -> Shape {
        Shape::path_wire(&[Curve3::Line([0.0, 0.0, 0.0], [0.0, 0.0, len])]).unwrap()
    }

    #[test]
    fn scaled_sweep_is_a_frustum() {
        // 10 square, 50 up, end scale 2: a square frustum.
        let r = square_at_origin(10.0)
            .sweep_law(&up(50.0), false, 0.0, 2.0)
            .unwrap();
        let v = r.shape.volume().unwrap();
        let (a0, a1) = (100.0, 400.0);
        let want = 50.0 / 3.0 * (a0 + a1 + f64::sqrt(a0 * a1));
        assert!((v - want).abs() < 1e-3 * want, "{v} vs {want}");
        assert!(r.shape.is_valid().unwrap());
        assert!(!r.first_faces.is_empty() && !r.last_faces.is_empty());
        let bb = r.shape.bounding_box().unwrap().unwrap();
        assert!(
            (bb.max[0] - 10.0).abs() < 1e-3,
            "end half-width {}",
            bb.max[0]
        );
        // The same straight path in two pieces, or as a spline, scales the same way.
        let two = Shape::path_wire(&[
            Curve3::Line([0.0, 0.0, 0.0], [0.0, 0.0, 20.0]),
            Curve3::Line([0.0, 0.0, 20.0], [0.0, 0.0, 50.0]),
        ])
        .unwrap();
        let spline = Shape::path_wire(&[Curve3::Spline {
            points: (0..=5).map(|i| [0.0, 0.0, 10.0 * i as f64]).collect(),
            closed: false,
        }])
        .unwrap();
        for path in [two, spline] {
            let v = square_at_origin(10.0)
                .sweep_law(&path, false, 0.0, 2.0)
                .unwrap()
                .shape
                .volume()
                .unwrap();
            assert!((v - want).abs() < 1e-3 * want, "{v} vs {want}");
        }
    }

    #[test]
    fn twisted_sweep_keeps_the_volume_and_turns_the_end() {
        // A 20 × 4 bar twisted a quarter turn over 40: the volume of a prism, the end turned 90°.
        let bar = Profile::new(Frame::world())
            .with_polygon(&[[-10.0, -2.0], [10.0, -2.0], [10.0, 2.0], [-10.0, 2.0]])
            .face()
            .unwrap();
        let r = bar
            .sweep_law(&up(40.0), false, std::f64::consts::FRAC_PI_2, 1.0)
            .unwrap();
        let v = r.shape.volume().unwrap();
        assert!((v - 80.0 * 40.0).abs() < 1e-3 * 3200.0, "{v}");
        assert!(r.shape.is_valid().unwrap());
        let end = &r.last_faces;
        assert_eq!(end.len(), 1);
        let f = r.shape.sub_shape(TopoKind::Face, end[0]).unwrap();
        let bb = f.bounding_box().unwrap().unwrap();
        // Turned a quarter: 4 wide in x, 20 in y.
        assert!((bb.max[0] - bb.min[0] - 4.0).abs() < 1e-2, "{bb:?}");
        assert!((bb.max[1] - bb.min[1] - 20.0).abs() < 1e-2, "{bb:?}");
    }

    #[test]
    fn twisted_and_scaled_tube_keeps_its_hole() {
        let ring = square_at_origin(20.0)
            .thin_wall(&Frame::world(), 2.0, 0.0)
            .unwrap()
            .sub_shape(TopoKind::Face, 0)
            .unwrap();
        let r = ring
            .sweep_law(&up(30.0), false, std::f64::consts::FRAC_PI_4, 1.0)
            .unwrap();
        let v = r.shape.volume().unwrap();
        assert!((v - 144.0 * 30.0).abs() < 1e-3 * 4320.0, "{v}");
        assert!(r.shape.is_valid().unwrap());
        assert_eq!(r.shape.count(TopoKind::Solid), 1);
    }
}
