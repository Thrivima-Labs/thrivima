//! R7-A surface modelling: exact numbers against hand calculations.

use gc_occt::surfaces::{Continuity, FillEdge};
use gc_occt::{Frame, Profile, Shape, SurfaceType, TopoKind};
use std::f64::consts::PI;

fn assert_rel(actual: f64, expected: f64, rel: f64) {
    let err = (actual - expected).abs() / expected.abs().max(1e-300);
    assert!(
        err <= rel,
        "expected {expected}, got {actual} (rel err {err:e} > {rel:e})"
    );
}

fn rect(origin: [f64; 3], z: [f64; 3], x: [f64; 3], min: [f64; 2], max: [f64; 2]) -> Shape {
    Profile::new(Frame::with_x(origin, z, x))
        .with_rect(min, max)
        .face()
        .unwrap()
}

/// The six sides of a 10 mm cube as separate faces (nothing shared).
fn cube_faces() -> Vec<Shape> {
    let (o, s) = ([0.0; 3], [0.0, 0.0, 10.0]);
    vec![
        rect(
            o,
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            s,
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            o,
            [0.0, 1.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, -10.0],
            [10.0, 0.0],
        ),
        rect(
            [0.0, 10.0, 0.0],
            [0.0, 1.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, -10.0],
            [10.0, 0.0],
        ),
        rect(
            o,
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            [10.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
    ]
}

#[test]
fn knit_six_faces_into_a_solid_cube() {
    let faces = cube_faces();
    let k = Shape::knit(&faces, 1e-4, true).unwrap();
    assert!(k.closed && k.solid, "closed {} solid {}", k.closed, k.solid);
    assert!(k.free_edges.is_empty());
    assert_eq!(k.op.shape.count(TopoKind::Solid), 1);
    assert_rel(k.op.shape.volume().unwrap(), 1000.0, 1e-9);
    // Every input face maps onto one face of the result (persistent names follow).
    for i in 0..6 {
        let h = k.op.history.face(i, 0).unwrap();
        assert_eq!(h.modified.len(), 1, "face {i}: {h:?}");
    }
}

#[test]
fn knit_reports_the_free_edges_of_an_open_box() {
    let faces = cube_faces();
    let k = Shape::knit(&faces[..5], 1e-4, true).unwrap();
    assert!(!k.closed && !k.solid);
    assert_eq!(k.free_edges.len(), 4);
    let edges = k.op.shape.edges().unwrap();
    let total: f64 = k.free_edges.iter().map(|&e| edges[e as usize].length).sum();
    assert_rel(total, 40.0, 1e-9);
    // Seams are not free edges: a cylinder's side face has none but its two circles.
    let cyl = Shape::cylinder(5.0, 10.0, None).unwrap();
    let side = cyl
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .unwrap();
    let face = cyl.face(side.index).unwrap();
    assert_eq!(face.free_edges().unwrap().len(), 2);
}

#[test]
fn trim_a_plane_by_a_cylinder() {
    let plane = rect(
        [0.0; 3],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [-50.0, -50.0],
        [50.0, 50.0],
    );
    let cyl = Shape::cylinder(
        10.0,
        20.0,
        Some(&Frame::new([0.0, 0.0, -10.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let side = cyl
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .unwrap();
    let tool = cyl.face(side.index).unwrap();
    let split = plane.split(std::slice::from_ref(&tool)).unwrap().shape;
    let regions = split.surface_regions(&tool, 1e-6).unwrap();
    let n = *regions.iter().max().unwrap() as usize + 1;
    assert_eq!(n, 2);
    let faces = split.faces().unwrap();
    let mut area = vec![0.0; n];
    for (f, r) in faces.iter().zip(&regions) {
        area[*r as usize] += f.area;
    }
    area.sort_by(f64::total_cmp);
    assert_rel(area[0], 100.0 * PI, 1e-9);
    assert_rel(area[1], 10_000.0 - 100.0 * PI, 1e-9);
    // Inside the cylinder is behind its outward normal.
    let inner = split
        .faces()
        .unwrap()
        .into_iter()
        .min_by(|a, b| a.area.total_cmp(&b.area))
        .unwrap();
    let near = tool.nearest_with_normal(inner.centroid).unwrap().unwrap();
    let side: f64 = (0..3)
        .map(|k| (inner.centroid[k] - near.point[k]) * near.normal[k])
        .sum();
    assert!(side < 0.0);
}

#[test]
fn offset_a_cylinder_face() {
    let cyl = Shape::cylinder(10.0, 20.0, None).unwrap();
    let side = cyl
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .unwrap();
    let face = cyl.face(side.index).unwrap();
    for (d, r) in [(2.0, 12.0), (-2.0, 8.0), (0.0, 10.0)] {
        let out = face.offset_surface(d).unwrap();
        let f = out.shape.faces().unwrap();
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].surface, SurfaceType::Cylinder);
        assert!(
            (f[0].radius.unwrap() - r).abs() < 1e-9,
            "offset {d}: radius {:?}",
            f[0].radius
        );
        let h = out.history.face(0, 0).unwrap();
        assert!(
            h.modified == vec![0] || h.generated_faces == vec![0],
            "{h:?}"
        );
    }
    // The centre of curvature is behind the outward normal: inwards stops at the radius.
    let k = face.curvature().unwrap();
    assert!(
        (k.k_back - 0.1).abs() < 1e-9 && k.k_front.abs() < 1e-9,
        "{k:?}"
    );
    assert_eq!(k.max_offset(-1.0), Some(1.0 / k.k_back));
    assert_eq!(k.max_offset(1.0), None);
}

#[test]
fn fill_a_four_sided_hole_in_a_sphere_with_tangency() {
    let sphere = Shape::sphere([0.0; 3], 50.0).unwrap();
    let skin = sphere.face(0).unwrap();
    let cutter = Shape::cuboid([-15.0, -15.0, 0.0], [30.0, 30.0, 60.0]).unwrap();
    let split = skin.split(std::slice::from_ref(&cutter)).unwrap().shape;
    let regions = split.surface_regions(&cutter, 1e-6).unwrap();
    let faces = split.faces().unwrap();
    // Keep everything but the square patch under the cutter (the region at the pole).
    let cap = regions[faces
        .iter()
        .max_by(|a, b| a.centroid[2].total_cmp(&b.centroid[2]))
        .unwrap()
        .index as usize];
    let cap_area: f64 = faces
        .iter()
        .zip(&regions)
        .filter(|(_, r)| **r == cap)
        .map(|(f, _)| f.area)
        .sum();
    let kept: Vec<Shape> = faces
        .iter()
        .zip(&regions)
        .filter(|(_, r)| **r != cap)
        .map(|(f, _)| split.face(f.index).unwrap())
        .collect();
    let holed = Shape::knit(&kept, 1e-6, false).unwrap();
    // The square hole; the sphere's seam splits one side in two.
    assert!(
        (4..=5).contains(&holed.free_edges.len()),
        "{:?}",
        holed.free_edges
    );
    let shell = &holed.op.shape;
    let boundary: Vec<FillEdge> = holed
        .free_edges
        .iter()
        .map(|&e| {
            let f = shell.faces_of_edge(e).unwrap()[0];
            FillEdge {
                edge: shell.edge(e).unwrap(),
                face: Some(shell.face(f).unwrap()),
                continuity: Continuity::Tangent,
            }
        })
        .collect();
    let patch = Shape::fill(&boundary, &[]).unwrap();
    eprintln!(
        "tangent fill of a square hole in a sphere: G0 {:.2e} mm, G1 {:.2e} rad",
        patch.g0, patch.g1
    );
    assert!(patch.g0 < 1e-3, "G0 deviation {}", patch.g0);
    assert!(patch.g1 < 1e-2, "G1 deviation {}", patch.g1);
    // A tangent patch over a sphere's square hole is (nearly) the sphere again.
    assert_rel(patch.shape.area().unwrap(), cap_area, 2e-3);
    let whole = Shape::knit(&[shell.clone(), patch.shape.clone()], 1e-3, true).unwrap();
    assert!(whole.solid, "the patched sphere closes");
    assert_rel(
        whole.op.shape.volume().unwrap(),
        4.0 / 3.0 * PI * 50f64.powi(3),
        1e-3,
    );
}

#[test]
fn extend_a_face_past_an_edge() {
    let face = rect(
        [0.0; 3],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0],
        [10.0, 10.0],
    );
    let edges = face.edges().unwrap();
    let e = edges
        .iter()
        .find(|e| (e.mid[0] - 10.0).abs() < 1e-9)
        .unwrap()
        .index;
    let big = face
        .extend_face(&face.edge(e).unwrap(), 5.0, Continuity::Tangent)
        .unwrap();
    assert_rel(big.area().unwrap(), 150.0, 1e-9);
    let bb = big.bounding_box().unwrap().unwrap();
    assert!((bb.max[0] - 15.0).abs() < 1e-6, "{bb:?}");
}

#[test]
fn replace_a_face_with_a_surface() {
    let cube = Shape::cuboid([0.0; 3], [10.0; 3]).unwrap();
    let top = cube
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.centroid[2] > 9.9)
        .unwrap()
        .index;
    for (z, vol) in [(15.0, 1500.0), (6.0, 600.0)] {
        let s = rect(
            [0.0, 0.0, z],
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            [-20.0, -20.0],
            [30.0, 30.0],
        );
        let out = cube.replace_face_with_surface(top, &s, 100.0).unwrap();
        assert_rel(out.volume().unwrap(), vol, 1e-9);
    }
}

#[test]
fn fillet_between_two_crossing_planes() {
    // Floor z = 0 and wall x = 0 crossing; the round goes in the +X +Z quadrant.
    let floor = rect(
        [0.0; 3],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [-20.0, -20.0],
        [20.0, 20.0],
    );
    let wall = rect(
        [0.0; 3],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [-20.0, -20.0],
        [20.0, 20.0],
    );
    let keep = |s: &Shape, tool: &Shape, want: [f64; 3]| -> Shape {
        let split = s.split(std::slice::from_ref(tool)).unwrap().shape;
        let regions = split.surface_regions(tool, 1e-6).unwrap();
        let faces = split.faces().unwrap();
        let pick = faces
            .iter()
            .zip(&regions)
            .find(|(f, _)| (0..3).map(|k| f.centroid[k] * want[k]).sum::<f64>() > 0.0)
            .map(|(_, r)| *r)
            .unwrap();
        let kept: Vec<Shape> = faces
            .iter()
            .zip(&regions)
            .filter(|(_, r)| **r == pick)
            .map(|(f, _)| split.face(f.index).unwrap())
            .collect();
        Shape::compound(&kept).unwrap()
    };
    let a = keep(&floor, &wall, [1.0, 0.0, 0.0]);
    let b = keep(&wall, &floor, [0.0, 0.0, 1.0]);
    // Sewing makes the orientation consistent, so the kept pieces alone decide the corner.
    for ra in [false, true] {
        let a2 = if ra { a.reversed().unwrap() } else { a.clone() };
        let k = Shape::knit(&[a2, b.clone()], 1e-6, false).unwrap();
        let shell = k.op.shape;
        let shared: Vec<u32> = shell
            .edge_faces()
            .unwrap()
            .iter()
            .enumerate()
            .filter(|(_, f)| f.len() == 2)
            .map(|(i, _)| i as u32)
            .collect();
        assert_eq!(shared.len(), 1);
        let r = shell.fillet(&shared, 5.0).unwrap();
        let cyl = r
            .shape
            .faces()
            .unwrap()
            .into_iter()
            .find(|f| f.surface == SurfaceType::Cylinder)
            .unwrap();
        // A quarter cylinder r 5 along the 40 mm crossing.
        assert_rel(cyl.area, 0.25 * 2.0 * PI * 5.0 * 40.0, 1e-9);
        assert!((cyl.radius.unwrap() - 5.0).abs() < 1e-9);
        assert!(
            cyl.centroid[0] > 0.0 && cyl.centroid[2] > 0.0,
            "{:?}",
            cyl.centroid
        );
        // Three outer sides of each piece and the round's two end arcs.
        assert_eq!(r.shape.free_edges().unwrap().len(), 3 + 3 + 2);
    }
}
