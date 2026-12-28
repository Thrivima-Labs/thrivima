//! Platform solid features on [`Shape`]:
//! - [`Shape::make_height_field_slab`]: watertight B-Rep solid with a smooth bicubic
//!   B-spline height-field top surface, planar bottom at `z = 0`, and 4 planar side walls.
//! - [`Shape::full_round_fillet`] / [`Shape::full_round_fillet_op`]: full-round fillet
//!   replacing `middle` face with a round tangent to `side_a`, `middle`, and `side_b`.
//! - [`Shape::face_fillet`] / [`Shape::face_fillet_op`]: constant-radius rolling-ball
//!   fillet between two faces (adjacent or separated by an intermediate chamfer/bridge face).

use crate::error::Result;
use crate::ffi;
use crate::ops::OpResult;
use crate::shape::Shape;

impl Shape {
    /// Build a watertight closed B-Rep solid over `[0, width] × [0, depth]` with a planar
    /// bottom at `z = 0`, a smooth bicubic B-spline top surface interpolating `heights`
    /// (row-major `rows × cols`: `heights[r * cols + c] = z(x_c, y_r)`), and 4 planar side walls.
    pub fn make_height_field_slab(
        width: f64,
        depth: f64,
        rows: u32,
        cols: u32,
        heights: &[f64],
    ) -> Result<Shape> {
        Shape::wrap(ffi::make_height_field_slab(width, depth, rows, cols, heights))
    }

    /// Full-round fillet replacing `middle` face between `side_a` and `side_b`
    /// with a smooth round tangent to all three faces. Returns the new solid.
    pub fn full_round_fillet(&self, side_a: u32, middle: u32, side_b: u32) -> Result<Shape> {
        Ok(self.full_round_fillet_op(side_a, middle, side_b)?.shape)
    }

    /// [`Shape::full_round_fillet`] with full face/edge topology history (input 0 = `self`).
    pub fn full_round_fillet_op(&self, side_a: u32, middle: u32, side_b: u32) -> Result<OpResult> {
        OpResult::wrap(
            ffi::op_full_round_fillet(self.raw(), side_a, middle, side_b),
            1,
        )
    }

    /// Constant-radius rolling-ball fillet of `radius` between `face_a` and `face_b`,
    /// whether they share an edge or are separated by an intermediate chamfer/bridge face.
    pub fn face_fillet(&self, face_a: u32, face_b: u32, radius: f64) -> Result<Shape> {
        Ok(self.face_fillet_op(face_a, face_b, radius)?.shape)
    }

    /// [`Shape::face_fillet`] with full face/edge topology history (input 0 = `self`).
    pub fn face_fillet_op(&self, face_a: u32, face_b: u32, radius: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_face_fillet(self.raw(), face_a, face_b, radius), 1)
    }
}

#[cfg(test)]
mod tests {
    use crate::{Shape, SurfaceType, TopoKind};
    use std::f64::consts::PI;

    fn approx(a: f64, b: f64, tol: f64) {
        assert!(
            (a - b).abs() <= tol,
            "expected {a} ≈ {b} (diff {}, tol {tol})",
            (a - b).abs()
        );
    }

    fn face_with_normal(s: &Shape, target: [f64; 3]) -> u32 {
        s.faces()
            .unwrap()
            .into_iter()
            .find(|f| {
                f.normal.is_some_and(|n| {
                    n[0] * target[0] + n[1] * target[1] + n[2] * target[2] > 0.95
                })
            })
            .expect("face with expected normal")
            .index
    }

    #[test]
    fn height_field_slab_flat_and_curved() {
        // 1. Flat 2x2 slab: exact box volume 40 * 30 * 10 = 12000 mm^3.
        let flat = Shape::make_height_field_slab(40.0, 30.0, 2, 2, &[10.0, 10.0, 10.0, 10.0])
            .unwrap();
        let health = flat.health_check().unwrap();
        assert!(health.valid, "flat slab invalid: {:?}", health.checker_issues);
        assert!(health.is_watertight);
        assert_eq!(health.open_edges, 0);
        assert_eq!(health.solids, 1);
        assert_eq!(flat.count(TopoKind::Face), 6);
        approx(flat.volume().unwrap(), 12000.0, 1e-3);
        approx(flat.area().unwrap(), 2.0 * (40.0 * 30.0 + 40.0 * 10.0 + 30.0 * 10.0), 1e-2);

        // 2. Smooth 3x3 domed height field: peak at center (18 mm), edges 12 mm, corners 10 mm.
        let heights = [
            10.0, 12.0, 10.0,
            12.0, 18.0, 12.0,
            10.0, 12.0, 10.0,
        ];
        let dome = Shape::make_height_field_slab(50.0, 50.0, 3, 3, &heights).unwrap();
        let h2 = dome.health_check().unwrap();
        assert!(h2.valid, "curved slab invalid: {:?}", h2.checker_issues);
        assert!(h2.is_watertight);
        assert_eq!(h2.open_edges, 0);
        assert_eq!(h2.solids, 1);
        assert_eq!(dome.count(TopoKind::Face), 6);
        let vol = dome.volume().unwrap();
        // Strictly between flat@10 (25000) and flat@18 (45000).
        assert!(vol > 28000.0 && vol < 40000.0, "unexpected volume {vol}");
        // Bounding box matches [0,50] x [0,50] x [0,18].
        let bb = dome.bounding_box().unwrap().unwrap();
        approx(bb.min[0], 0.0, 1e-4);
        approx(bb.min[1], 0.0, 1e-4);
        approx(bb.min[2], 0.0, 1e-4);
        approx(bb.max[0], 50.0, 1e-4);
        approx(bb.max[1], 50.0, 1e-4);
        approx(bb.max[2], 18.0, 1e-2);

        // 3. Invalid inputs return crisp errors.
        assert!(Shape::make_height_field_slab(0.0, 10.0, 2, 2, &[1.0; 4]).is_err());
        assert!(Shape::make_height_field_slab(10.0, 10.0, 1, 2, &[1.0; 2]).is_err());
        assert!(Shape::make_height_field_slab(10.0, 10.0, 2, 2, &[1.0, 0.0, 1.0, 1.0]).is_err());
        assert!(Shape::make_height_field_slab(10.0, 10.0, 2, 2, &[1.0, 1.0, 1.0]).is_err());
    }

    #[test]
    fn full_round_fillet_rectangular_and_tapered_rib() {
        // 1. Rectangular rib: 10 x 40 x 20 -> full round R = 5 on top (z = 20).
        let rib = Shape::cuboid([0.0, 0.0, 0.0], [10.0, 40.0, 20.0]).unwrap();
        let left = face_with_normal(&rib, [-1.0, 0.0, 0.0]);
        let top = face_with_normal(&rib, [0.0, 0.0, 1.0]);
        let right = face_with_normal(&rib, [1.0, 0.0, 0.0]);

        let rounded = rib.full_round_fillet(left, top, right).unwrap();
        let health = rounded.health_check().unwrap();
        assert!(health.valid, "full_round invalid: {:?}", health.checker_issues);
        assert!(health.is_watertight);
        assert_eq!(health.solids, 1);

        // Exact volume = 10 * 40 * 15 + 0.5 * pi * 5^2 * 40
        let expected_vol = 10.0 * 40.0 * 15.0 + 0.5 * PI * 25.0 * 40.0;
        approx(rounded.volume().unwrap(), expected_vol, 1e-3);

        // Has a cylindrical face of radius 5.0 replacing the flat top.
        let cyls: Vec<_> = rounded
            .faces()
            .unwrap()
            .into_iter()
            .filter(|f| f.surface == SurfaceType::Cylinder)
            .collect();
        assert_eq!(cyls.len(), 1);
        approx(cyls[0].radius.unwrap(), 5.0, 1e-4);

        // 2. Tapered rib: trapezoidal prism (bottom width 16, top width 10, height 20, length 30).
        let wire = Shape::polyline(
            &[
                [0.0, 0.0, 0.0],
                [16.0, 0.0, 0.0],
                [13.0, 0.0, 20.0],
                [3.0, 0.0, 20.0],
            ],
            true,
        )
        .unwrap();
        let trap = Shape::faces_from_wires(&wire)
            .unwrap()
            .sub_shape(TopoKind::Face, 0)
            .unwrap()
            .extrude([0.0, 30.0, 0.0])
            .unwrap()
            .shape;
        let faces = trap.faces().unwrap();
        let t_top = face_with_normal(&trap, [0.0, 0.0, 1.0]);
        // Left sloped wall normal has n.x < -0.5 and n.z > 0; right has n.x > 0.5 and n.z > 0.
        let t_left = faces
            .iter()
            .find(|f| f.normal.is_some_and(|n| n[0] < -0.5 && n[2] > 0.05))
            .unwrap()
            .index;
        let t_right = faces
            .iter()
            .find(|f| f.normal.is_some_and(|n| n[0] > 0.5 && n[2] > 0.05))
            .unwrap()
            .index;

        let t_rounded = trap.full_round_fillet(t_left, t_top, t_right).unwrap();
        let th = t_rounded.health_check().unwrap();
        assert!(th.valid, "tapered full_round invalid: {:?}", th.checker_issues);
        assert!(th.is_watertight);
        assert_eq!(th.solids, 1);
        assert!(t_rounded.volume().unwrap() < trap.volume().unwrap());
        // Exact tangent radius for slope dx=3, dz=20 -> sin(alpha) = 3/sqrt(409), cos(alpha) = 20/sqrt(409),
        // half top width w = 5 -> R = w * cos(alpha) / (1 - sin(alpha)).
        let hyp = (3.0_f64 * 3.0 + 20.0 * 20.0).sqrt();
        let expected_r = 5.0 * (20.0 / hyp) / (1.0 - 3.0 / hyp);
        let t_cyl = t_rounded
            .faces()
            .unwrap()
            .into_iter()
            .find(|f| f.surface == SurfaceType::Cylinder)
            .expect("tapered full round should create a cylinder");
        approx(t_cyl.radius.unwrap(), expected_r, 1e-3);
    }

    #[test]
    fn face_fillet_adjacent_and_across_chamfer() {
        // 1. Adjacent faces on a 40 x 20 x 10 box: fillet top & front with R = 3.
        let bx = Shape::cuboid([0.0, 0.0, 0.0], [40.0, 20.0, 10.0]).unwrap();
        let top = face_with_normal(&bx, [0.0, 0.0, 1.0]);
        let front = face_with_normal(&bx, [0.0, -1.0, 0.0]);

        let adj = bx.face_fillet(top, front, 3.0).unwrap();
        let h1 = adj.health_check().unwrap();
        assert!(h1.valid, "adjacent face_fillet invalid: {:?}", h1.checker_issues);
        assert!(h1.is_watertight);
        let expected_adj = 40.0 * 20.0 * 10.0 - 40.0 * (9.0 - 0.25 * PI * 9.0);
        approx(adj.volume().unwrap(), expected_adj, 1e-3);

        // 2. Across an intermediate 2 mm chamfer on the top-front edge, roll R = 4 mm!
        let shared_edge = bx
            .edges()
            .unwrap()
            .into_iter()
            .find(|e| e.start[1].abs() < 1e-6 && e.end[1].abs() < 1e-6 && e.start[2] > 9.99)
            .unwrap()
            .index;
        let ch = bx.chamfer(&[shared_edge], 2.0).unwrap().shape;
        let ch_top = face_with_normal(&ch, [0.0, 0.0, 1.0]);
        let ch_front = face_with_normal(&ch, [0.0, -1.0, 0.0]);

        let bridged = ch.face_fillet(ch_top, ch_front, 4.0).unwrap();
        let h2 = bridged.health_check().unwrap();
        assert!(h2.valid, "chamfer-bridged face_fillet invalid: {:?}", h2.checker_issues);
        assert!(h2.is_watertight);
        assert_eq!(h2.solids, 1);
        // Exact volume must equal box with R = 4 fillet on that edge!
        let expected_bridged = 40.0 * 20.0 * 10.0 - 40.0 * (16.0 - 0.25 * PI * 16.0);
        approx(bridged.volume().unwrap(), expected_bridged, 1e-3);
        let cyl = bridged
            .faces()
            .unwrap()
            .into_iter()
            .find(|f| f.surface == SurfaceType::Cylinder)
            .expect("face_fillet across chamfer should produce a cylindrical fillet");
        approx(cyl.radius.unwrap(), 4.0, 1e-4);
    }
}
