//! Unit tests for `Shape::health_check()` — exact B-Rep validity, tolerance,
//! manifoldness, watertightness, inverted volume, and topological Betti numbers.

use gc_occt::{Frame, Shape, TopoKind};

#[test]
fn solid_box_has_betti_1_0_0_and_is_watertight() {
    let b = Shape::cuboid([0.0; 3], [20.0, 10.0, 5.0]).unwrap();
    let h = b.health_check().unwrap();
    assert!(h.valid, "{h:?}");
    assert!(h.is_watertight, "{h:?}");
    assert!(!h.inverted_volume, "{h:?}");
    assert_eq!(h.betti, [1, 0, 0], "{h:?}");
    assert_eq!(h.solids, 1);
    assert_eq!(h.shells, 1);
    assert_eq!(h.faces, 6);
    assert_eq!(h.edges, 12);
    assert_eq!(h.vertices, 8);
    assert_eq!(h.open_edges, 0);
    assert_eq!(h.non_manifold_edges, 0);
    assert!(h.checker_issues.is_empty());
    assert_eq!(h.total_checker_issues, 0);
    assert!((h.volume_mm3 - 1000.0).abs() < 1e-6, "vol {}", h.volume_mm3);
    assert!((h.area_mm2 - 700.0).abs() < 1e-6, "area {}", h.area_mm2);
    assert!(h.max_edge_tol_mm < 1e-5);
    assert!(h.max_vertex_tol_mm < 1e-5);
}

#[test]
fn analytic_primitives_betti_numbers_handle_seams_and_poles() {
    let cyl = Shape::cylinder(5.0, 10.0, None).unwrap();
    let hc = cyl.health_check().unwrap();
    assert!(hc.valid && hc.is_watertight, "{hc:?}");
    assert_eq!(hc.betti, [1, 0, 0], "cylinder {hc:?}");
    assert_eq!(hc.open_edges, 0);
    assert_eq!(hc.non_manifold_edges, 0);

    let sph = Shape::sphere([0.0; 3], 8.0).unwrap();
    let hs = sph.health_check().unwrap();
    assert!(hs.valid && hs.is_watertight, "{hs:?}");
    assert_eq!(hs.betti, [1, 0, 0], "sphere {hs:?}");
    assert_eq!(hs.open_edges, 0);
    assert_eq!(hs.non_manifold_edges, 0);

    let cone = Shape::cone(6.0, 0.0, 12.0, None).unwrap();
    let hco = cone.health_check().unwrap();
    assert!(hco.valid && hco.is_watertight, "{hco:?}");
    assert_eq!(hco.betti, [1, 0, 0], "cone {hco:?}");
    assert_eq!(hco.open_edges, 0);

    let torus = Shape::torus(10.0, 3.0, None).unwrap();
    let ht = torus.health_check().unwrap();
    assert!(ht.valid && ht.is_watertight, "{ht:?}");
    assert_eq!(ht.betti, [1, 1, 0], "torus {ht:?}");
    assert_eq!(ht.open_edges, 0);
}

#[test]
fn box_with_through_hole_has_betti_1_1_0_and_two_holes_has_1_2_0() {
    let b = Shape::cuboid([0.0; 3], [40.0, 30.0, 10.0]).unwrap();
    let hole1 = Shape::cylinder(
        4.0,
        20.0,
        Some(&Frame::new([12.0, 15.0, -5.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let drilled = b.cut(&[hole1]).unwrap().shape;
    let h1 = drilled.health_check().unwrap();
    assert!(h1.valid && h1.is_watertight && !h1.inverted_volume, "{h1:?}");
    assert_eq!(h1.betti, [1, 1, 0], "{h1:?}");
    assert_eq!(h1.open_edges, 0);
    assert_eq!(h1.non_manifold_edges, 0);

    let hole2 = Shape::cylinder(
        3.0,
        20.0,
        Some(&Frame::new([28.0, 15.0, -5.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let drilled2 = drilled.cut(&[hole2]).unwrap().shape;
    let h2 = drilled2.health_check().unwrap();
    assert!(h2.valid && h2.is_watertight, "{h2:?}");
    assert_eq!(h2.betti, [1, 2, 0], "{h2:?}");

    // Blind hole (does not break through bottom): genus remains 0.
    let blind = Shape::cylinder(
        4.0,
        5.0,
        Some(&Frame::new([20.0, 15.0, 5.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let pocketed = b.cut(&[blind]).unwrap().shape;
    let hp = pocketed.health_check().unwrap();
    assert!(hp.valid && hp.is_watertight, "{hp:?}");
    assert_eq!(hp.betti, [1, 0, 0], "blind hole {hp:?}");
}

#[test]
fn hollow_box_with_internal_cavity_has_betti_1_0_1() {
    let outer = Shape::cuboid([0.0; 3], [20.0, 20.0, 20.0]).unwrap();
    let inner = Shape::cuboid([5.0, 5.0, 5.0], [10.0, 10.0, 10.0]).unwrap();
    let hollow = outer.cut(&[inner]).unwrap().shape;
    let h = hollow.health_check().unwrap();
    assert!(h.valid, "{h:?}");
    assert!(h.is_watertight, "{h:?}");
    assert!(!h.inverted_volume, "{h:?}");
    assert_eq!(h.solids, 1);
    assert_eq!(h.shells, 2);
    assert_eq!(h.betti, [1, 0, 1], "{h:?}");
    assert_eq!(h.open_edges, 0);
    assert_eq!(h.non_manifold_edges, 0);
    assert!(
        (h.volume_mm3 - 7000.0).abs() < 1e-4,
        "expected 7000, got {}",
        h.volume_mm3
    );
}

#[test]
fn two_disjoint_solids_have_betti_2_0_0() {
    let a = Shape::cuboid([0.0; 3], [10.0, 10.0, 10.0]).unwrap();
    let b = Shape::cuboid([30.0, 0.0, 0.0], [10.0, 10.0, 10.0]).unwrap();
    let comp = Shape::compound(&[a, b]).unwrap();
    let h = comp.health_check().unwrap();
    assert!(h.valid && h.is_watertight, "{h:?}");
    assert_eq!(h.solids, 2);
    assert_eq!(h.betti, [2, 0, 0], "{h:?}");
}

#[test]
fn open_shell_reports_open_edges_and_not_watertight() {
    let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 20.0]).unwrap();
    let five_faces: Vec<Shape> = (0..5)
        .map(|i| b.sub_shape(TopoKind::Face, i).unwrap())
        .collect();
    let open = Shape::sew(&five_faces, 1e-6).unwrap();
    let h = open.health_check().unwrap();
    assert!(h.valid, "{h:?}");
    assert!(!h.is_watertight, "{h:?}");
    assert_eq!(h.solids, 0);
    assert_eq!(h.faces, 5);
    assert_eq!(h.open_edges, 4, "{h:?}");
    assert_eq!(h.non_manifold_edges, 0);
    assert_eq!(h.betti, [1, 0, 0], "{h:?}");
}

#[test]
fn invalid_open_solid_reports_structured_checker_issues_and_inverted_solid_flags_volume() {
    // Making a TopoDS_Solid from a 5-face open shell yields an invalid solid.
    let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 20.0]).unwrap();
    let five_faces: Vec<Shape> = (0..5)
        .map(|i| b.sub_shape(TopoKind::Face, i).unwrap())
        .collect();
    let open_shell = Shape::sew(&five_faces, 1e-6).unwrap();
    let bad_solid = open_shell.solid_from_shell().unwrap();
    let h = bad_solid.health_check().unwrap();
    assert!(!h.valid, "open solid must fail BRepCheck: {h:?}");
    assert!(!h.is_watertight, "{h:?}");
    assert_eq!(h.open_edges, 4, "{h:?}");
    assert!(!h.checker_issues.is_empty(), "{h:?}");
    assert!(h.total_checker_issues >= h.checker_issues.len() as u32);
    assert!(
        h.checker_issues
            .iter()
            .any(|i| i.status.contains("NotClosed") || i.status.contains("Orientation")),
        "expected NotClosed or Orientation issue, got {:?}",
        h.checker_issues
    );

    // Reversed solid reports inverted_volume.
    let inv = b.reversed().unwrap();
    let hi = inv.health_check().unwrap();
    assert!(hi.inverted_volume, "{hi:?}");
    assert!(hi.volume_mm3 < 0.0, "{hi:?}");
}
