//! Integration tests for the OCCT bindings.

use gc_occt::{
    BooleanOp, BooleanOptions, CurveType, ElementStatus, Frame, OcctError, Profile, Relation,
    Segment, Shape, ShapeType, SurfaceType, SweepMode, TopoKind,
};
use std::f64::consts::PI;

fn assert_rel(actual: f64, expected: f64, rel: f64) {
    let err = (actual - expected).abs() / expected.abs().max(1e-300);
    assert!(
        err <= rel,
        "expected {expected}, got {actual} (rel err {err:e} > {rel:e})"
    );
}

fn cube10() -> Shape {
    Shape::cuboid([0.0; 3], [10.0; 3]).unwrap()
}

/// Index of the face whose centroid is closest to `p`.
fn face_near(s: &Shape, p: [f64; 3]) -> u32 {
    let faces = s.faces().unwrap();
    faces
        .iter()
        .min_by(|a, b| dist(a.centroid, p).total_cmp(&dist(b.centroid, p)))
        .unwrap()
        .index
}

fn dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

/// Box with a vertical through-hole of radius 2 at its centre.
fn box_with_hole() -> Shape {
    let cyl = Shape::cylinder(
        2.0,
        20.0,
        Some(&Frame::new([5.0, 5.0, -5.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    cube10().cut(&[cyl]).unwrap().shape
}

// ------------------------------------------------------------------ primitives

#[test]
fn box_volume_and_bbox() {
    let b = Shape::cuboid([1.0, 2.0, 3.0], [10.0, 20.0, 30.0]).unwrap();
    assert_eq!(b.shape_type(), ShapeType::Solid);
    assert_rel(b.volume().unwrap(), 6000.0, 1e-12);
    assert_rel(b.area().unwrap(), 2.0 * (200.0 + 300.0 + 600.0), 1e-12);
    let c = b.center_of_mass().unwrap();
    assert!(dist(c, [6.0, 12.0, 18.0]) < 1e-9);
    let bb = b.bounding_box().unwrap().unwrap();
    assert!(dist(bb.min, [1.0, 2.0, 3.0]) < 1e-7 && dist(bb.max, [11.0, 22.0, 33.0]) < 1e-7);
    assert_eq!(b.count(TopoKind::Face), 6);
    assert_eq!(b.count(TopoKind::Edge), 12);
    assert_eq!(b.count(TopoKind::Vertex), 8);
    assert!(b.is_valid().unwrap());
    assert!(format!("{b:?}").contains("faces=6"));
}

#[test]
fn analytic_primitive_volumes() {
    let (r, h) = (3.0, 7.0);
    assert_rel(
        Shape::cylinder(r, h, None).unwrap().volume().unwrap(),
        PI * r * r * h,
        1e-6,
    );
    let cone = Shape::cone(3.0, 1.0, 6.0, None).unwrap();
    assert_rel(
        cone.volume().unwrap(),
        PI * 6.0 / 3.0 * (9.0 + 3.0 + 1.0),
        1e-6,
    );
    let tip = Shape::cone(2.0, 0.0, 3.0, None).unwrap();
    assert_rel(tip.volume().unwrap(), PI * 4.0 * 3.0 / 3.0, 1e-6);
    assert_rel(
        Shape::sphere([1.0, 2.0, 3.0], 2.0)
            .unwrap()
            .volume()
            .unwrap(),
        4.0 / 3.0 * PI * 8.0,
        1e-6,
    );
    let torus = Shape::torus(5.0, 1.0, None).unwrap();
    assert_rel(torus.volume().unwrap(), 2.0 * PI * PI * 5.0 * 1.0, 1e-6);
    // Tilted frame: same volume, bbox follows the axis.
    let tilted = Shape::cylinder(1.0, 10.0, Some(&Frame::new([0.0; 3], [1.0, 0.0, 0.0]))).unwrap();
    let bb = tilted.bounding_box().unwrap().unwrap();
    assert!((bb.max[0] - 10.0).abs() < 1e-6 && (bb.max[2] - 1.0).abs() < 1e-6);
}

#[test]
fn invalid_primitive_arguments_are_errors() {
    assert!(matches!(
        Shape::cuboid([0.0; 3], [0.0, 1.0, 1.0]),
        Err(OcctError::InvalidInput(_))
    ));
    assert!(matches!(
        Shape::sphere([0.0; 3], -1.0),
        Err(OcctError::InvalidInput(_))
    ));
    assert!(matches!(
        Shape::cylinder(1.0, 1.0, Some(&Frame::new([0.0; 3], [0.0; 3]))),
        Err(OcctError::InvalidInput(_))
    ));
    assert!(matches!(cube10().face(6), Err(OcctError::InvalidInput(_))));
    assert!(Shape::null().volume().is_err());
    assert!(!Shape::null().is_valid().unwrap());
}

// ------------------------------------------------------------------ topology

#[test]
fn topology_descriptors() {
    let c = Shape::cylinder(2.0, 5.0, None).unwrap();
    let faces = c.faces().unwrap();
    assert_eq!(faces.len(), 3);
    let lateral = faces
        .iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .unwrap();
    assert_rel(lateral.radius.unwrap(), 2.0, 1e-12);
    assert_rel(lateral.area, 2.0 * PI * 2.0 * 5.0, 1e-9);
    let axis = lateral.axis.unwrap();
    assert!(dist(axis.dir, [0.0, 0.0, 1.0]) < 1e-12);
    let top = faces
        .iter()
        .find(|f| f.surface == SurfaceType::Plane && f.centroid[2] > 4.0)
        .unwrap();
    assert!(dist(top.normal.unwrap(), [0.0, 0.0, 1.0]) < 1e-9);
    let bottom = faces
        .iter()
        .find(|f| f.surface == SurfaceType::Plane && f.centroid[2] < 1.0)
        .unwrap();
    assert!(dist(bottom.normal.unwrap(), [0.0, 0.0, -1.0]) < 1e-9);
    assert_rel(bottom.bbox.max[0], 2.0, 1e-6);

    let edges = c.edges().unwrap();
    let circles: Vec<_> = edges
        .iter()
        .filter(|e| e.curve == CurveType::Circle)
        .collect();
    assert_eq!(circles.len(), 2);
    for e in &circles {
        assert_rel(e.circle.unwrap().radius, 2.0, 1e-12);
        assert_rel(e.length, 4.0 * PI, 1e-9);
        assert!(e.closed);
    }
    let seam = edges.iter().find(|e| e.curve == CurveType::Line).unwrap();
    assert_rel(seam.length, 5.0, 1e-12);
    // The seam borders the lateral face only (twice → deduplicated).
    assert_eq!(c.faces_of_edge(seam.index).unwrap(), vec![lateral.index]);
    assert_eq!(c.edges_of_face(lateral.index).unwrap().len(), 3);

    // Box adjacency: every edge has two faces, every face four edges.
    let b = cube10();
    for e in 0..12 {
        assert_eq!(b.faces_of_edge(e).unwrap().len(), 2);
    }
    for f in 0..6 {
        assert_eq!(b.edges_of_face(f).unwrap().len(), 4);
    }
    assert_eq!(b.vertices().unwrap().len(), 8);
    assert_eq!(
        b.adjacent(TopoKind::Vertex, 0, TopoKind::Edge)
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn indices_are_stable_across_brep_roundtrip() {
    let s = box_with_hole();
    let bytes = s.to_brep().unwrap();
    let back = Shape::from_brep(&bytes).unwrap();
    assert_rel(back.volume().unwrap(), s.volume().unwrap(), 1e-12);
    let (fa, fb) = (s.faces().unwrap(), back.faces().unwrap());
    assert_eq!(fa.len(), fb.len());
    for (a, b) in fa.iter().zip(&fb) {
        assert_eq!(a.surface, b.surface);
        assert!(dist(a.centroid, b.centroid) < 1e-9);
    }
    let (ea, eb) = (s.edges().unwrap(), back.edges().unwrap());
    for (a, b) in ea.iter().zip(&eb) {
        assert!(dist(a.mid, b.mid) < 1e-9);
    }
    // Enumerating twice gives the same order too.
    assert_eq!(s.faces().unwrap(), fa);
    assert!(Shape::from_brep(b"garbage").is_err());
}

// ------------------------------------------------------------------ booleans + history

#[test]
fn box_minus_cylinder_volume() {
    let s = box_with_hole();
    assert_rel(s.volume().unwrap(), 1000.0 - PI * 4.0 * 10.0, 1e-9);
    assert!(s.is_valid().unwrap());
    assert_eq!(s.count(TopoKind::Face), 7);
}

#[test]
fn fuse_history_maps_faces() {
    let b = cube10();
    // Cylinder standing on the box centre, sticking out of the top face.
    let cyl = Shape::cylinder(
        2.0,
        10.0,
        Some(&Frame::new([5.0, 5.0, 5.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let r = b.fuse(std::slice::from_ref(&cyl)).unwrap();
    assert_rel(r.shape.volume().unwrap(), 1000.0 + PI * 4.0 * 5.0, 1e-9);
    let rf = r.shape.faces().unwrap();
    let h = &r.history;
    assert_eq!(h.inputs.len(), 2);
    assert_eq!(h.inputs[0].faces.len(), 6);
    assert_eq!(h.inputs[0].edges.len(), 12);
    assert_eq!(h.inputs[1].faces.len(), 3);

    // Untouched box faces map to exactly one, identical result face.
    let bottom = face_near(&b, [5.0, 5.0, 0.0]);
    let eh = h.face(0, bottom).unwrap();
    assert_eq!(eh.status(), ElementStatus::Unchanged);
    assert_eq!(eh.modified.len(), 1);
    let img = &rf[eh.modified[0] as usize];
    assert!(dist(img.centroid, [5.0, 5.0, 0.0]) < 1e-9);
    for side in [
        [0.0, 5.0, 5.0],
        [10.0, 5.0, 5.0],
        [5.0, 0.0, 5.0],
        [5.0, 10.0, 5.0],
    ] {
        let f = face_near(&b, side);
        assert_eq!(
            h.face(0, f).unwrap().modified.len(),
            1,
            "side face {side:?}"
        );
        assert!(!h.face(0, f).unwrap().deleted);
    }

    // The top face gets a hole: Modified into one face with a smaller area.
    let top = face_near(&b, [5.0, 5.0, 10.0]);
    let th = h.face(0, top).unwrap();
    assert_eq!(th.status(), ElementStatus::Modified);
    assert_eq!(th.modified.len(), 1);
    let top_img = &rf[th.modified[0] as usize];
    assert_rel(top_img.area, 100.0 - PI * 4.0, 1e-9);
    assert!(dist(top_img.normal.unwrap(), [0.0, 0.0, 1.0]) < 1e-9);

    // The cylinder's bottom cap is inside the box: deleted.
    let cyl_bottom = face_near(&cyl, [5.0, 5.0, 5.0]);
    let cb = h.face(1, cyl_bottom).unwrap();
    assert!(cb.deleted && cb.modified.is_empty(), "{cb:?}");
    assert_eq!(cb.status(), ElementStatus::Deleted);
    // Its lateral face is trimmed to the part above the box.
    let lateral = cyl
        .faces()
        .unwrap()
        .iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .unwrap()
        .index;
    let lh = h.face(1, lateral).unwrap();
    assert_eq!(lh.modified.len(), 1);
    assert_rel(rf[lh.modified[0] as usize].area, 2.0 * PI * 2.0 * 5.0, 1e-9);

    // Every result face has at least one origin; the top face comes from the
    // box top.
    for f in &rf {
        assert!(
            !h.face_origins(f.index).is_empty(),
            "face {} has no origin",
            f.index
        );
    }
    let origins = h.face_origins(th.modified[0]);
    assert!(origins.iter().any(|o| o.input == 0
        && o.from_face
        && o.index == top
        && o.relation == Relation::Modified));

    // Edges: the box's bottom edges are untouched.
    let bottom_edges = b.edges_of_face(bottom).unwrap();
    for e in bottom_edges {
        assert_eq!(h.edge(0, e).unwrap().status(), ElementStatus::Unchanged);
    }
}

#[test]
fn boolean_options_split_and_common() {
    let b = cube10();
    let other = Shape::cuboid([5.0, 5.0, 5.0], [10.0; 3]).unwrap();
    let opts = BooleanOptions {
        fuzzy: Some(1e-5),
        parallel: true,
    };
    let c = b
        .boolean(BooleanOp::Common, std::slice::from_ref(&other), &opts)
        .unwrap();
    assert_rel(c.shape.volume().unwrap(), 125.0, 1e-9);
    // Split by a plane face: two solids, total volume preserved.
    let plane = Profile::new(Frame::new([0.0, 0.0, 4.0], [0.0, 0.0, 1.0]))
        .with_rect([-20.0, -20.0], [20.0, 20.0])
        .face()
        .unwrap();
    let s = b.split(&[plane]).unwrap();
    assert_eq!(s.shape.count(TopoKind::Solid), 2);
    assert_rel(s.shape.volume().unwrap(), 1000.0, 1e-9);
    assert!(b.fuse(&[]).is_err());
}

// ------------------------------------------------------------------ features

#[test]
fn fillet_volume_and_history() {
    let b = cube10();
    let r = 2.0;
    // Edge 0, whatever it is, has length 10.
    let res = b.fillet(&[0], r).unwrap();
    assert_rel(
        res.shape.volume().unwrap(),
        1000.0 - (1.0 - PI / 4.0) * r * r * 10.0,
        1e-6,
    );
    assert!(res.shape.is_valid().unwrap());
    assert_eq!(res.shape.count(TopoKind::Face), 7);
    let eh = res.history.edge(0, 0).unwrap();
    assert_eq!(eh.generated_faces.len(), 1, "{eh:?}");
    let ff = &res.shape.faces().unwrap()[eh.generated_faces[0] as usize];
    assert_eq!(ff.surface, SurfaceType::Cylinder);
    assert_rel(ff.radius.unwrap(), r, 1e-9);
    // The two faces adjacent to the edge shrink; the opposite ones are unchanged.
    let adj = b.faces_of_edge(0).unwrap();
    for f in 0..6 {
        let fh = res.history.face(0, f).unwrap();
        if adj.contains(&f) {
            assert_eq!(fh.status(), ElementStatus::Modified, "face {f}");
        } else {
            assert_eq!(fh.modified.len(), 1, "face {f}");
        }
    }
}

#[test]
fn invalid_fillet_radius_is_an_error_not_a_crash() {
    let b = cube10();
    let err = b.fillet(&[0], 20.0).unwrap_err();
    assert!(
        matches!(err, OcctError::Failed(_) | OcctError::Occt { .. }),
        "{err:?}"
    );
    assert!(matches!(
        b.fillet(&[0], -1.0),
        Err(OcctError::InvalidInput(_))
    ));
    assert!(matches!(
        b.fillet(&[99], 1.0),
        Err(OcctError::InvalidInput(_))
    ));
    // The kernel is still usable afterwards.
    assert_rel(
        b.fillet(&[0], 1.0).unwrap().shape.volume().unwrap(),
        1000.0 - (1.0 - PI / 4.0) * 10.0,
        1e-6,
    );
}

#[test]
fn chamfer_volume() {
    let d = 1.5;
    let res = cube10().chamfer(&[0, 1], d).unwrap();
    // Two edges meeting at a corner: each removes d²/2·L, minus the corner overlap.
    let v = res.shape.volume().unwrap();
    assert!(
        v < 1000.0 - d * d / 2.0 * 10.0 && v > 1000.0 - d * d * 10.0,
        "{v}"
    );
    let single = cube10().chamfer(&[0], d).unwrap();
    assert_rel(
        single.shape.volume().unwrap(),
        1000.0 - d * d / 2.0 * 10.0,
        1e-9,
    );
}

#[test]
fn shell_volume() {
    let b = cube10();
    let top = face_near(&b, [5.0, 5.0, 10.0]);
    let res = b.shell(&[top], 1.0).unwrap();
    // Inner cavity 8 × 8 × 9 (open at the top).
    assert_rel(res.shape.volume().unwrap(), 1000.0 - 8.0 * 8.0 * 9.0, 1e-6);
    assert!(res.shape.is_valid().unwrap());
    // The removed face becomes the rim of the opening (10×10 minus 8×8).
    let th = res.history.face(0, top).unwrap();
    assert_eq!(th.status(), ElementStatus::Modified);
    let rf = res.shape.faces().unwrap();
    assert_rel(rf[th.modified[0] as usize].area, 36.0, 1e-9);
    // The bottom face stays the outer skin.
    let bottom = face_near(&b, [5.0, 5.0, 0.0]);
    let bh = res.history.face(0, bottom).unwrap();
    assert_eq!(bh.modified.len(), 1);
    assert_rel(rf[bh.modified[0] as usize].area, 100.0, 1e-9);
}

#[test]
fn profile_extrude_with_hole_and_history() {
    let frame = Frame::world();
    // Outer square drawn clockwise on purpose; hole is a circle.
    let prof = Profile::new(frame)
        .with_polygon(&[[0.0, 0.0], [0.0, 10.0], [10.0, 10.0], [10.0, 0.0]])
        .with_circle([5.0, 5.0], 2.0);
    let face = prof.face().unwrap();
    assert_eq!(face.shape_type(), ShapeType::Face);
    assert_rel(face.area().unwrap(), 100.0 - 4.0 * PI, 1e-9);
    let fd = &face.faces().unwrap()[0];
    assert!(dist(fd.normal.unwrap(), [0.0, 0.0, 1.0]) < 1e-9);

    let res = face.extrude([0.0, 0.0, 5.0]).unwrap();
    // The profile face itself becomes the start cap.
    let ph = res.history.face(0, 0).unwrap();
    assert_eq!(ph.status(), ElementStatus::Unchanged);
    assert_eq!(ph.modified, res.first_faces);
    assert_rel(res.shape.volume().unwrap(), (100.0 - 4.0 * PI) * 5.0, 1e-9);
    assert_eq!(res.first_faces.len(), 1);
    assert_eq!(res.last_faces.len(), 1);
    let rf = res.shape.faces().unwrap();
    assert!(rf[res.last_faces[0] as usize].centroid[2] > 4.9);
    // Each profile edge generates exactly one side face.
    let n_edges = face.count(TopoKind::Edge) as u32;
    let mut sides = Vec::new();
    for e in 0..n_edges {
        let g = &res.history.edge(0, e).unwrap().generated_faces;
        assert_eq!(g.len(), 1, "edge {e}");
        sides.push(g[0]);
    }
    sides.sort_unstable();
    sides.dedup();
    assert_eq!(sides.len(), n_edges as usize);
    assert_eq!(rf.len(), n_edges as usize + 2);

    let sym = face.extrude_symmetric([0.0, 0.0, 4.0]).unwrap();
    let bb = sym.shape.bounding_box().unwrap().unwrap();
    assert!((bb.min[2] + 2.0).abs() < 1e-6 && (bb.max[2] - 2.0).abs() < 1e-6);
    assert_eq!(sym.history.edge(0, 0).unwrap().generated_faces.len(), 1);
}

#[test]
fn profile_arcs_and_errors() {
    // Slot: two lines and two half circles (one by three points, one by centre).
    let prof = Profile::new(Frame::new([0.0, 0.0, 3.0], [0.0, 0.0, 1.0])).with_loop(vec![
        Segment::Line {
            from: [0.0, -1.0],
            to: [4.0, -1.0],
        },
        Segment::Arc3 {
            start: [4.0, -1.0],
            mid: [5.0, 0.0],
            end: [4.0, 1.0],
        },
        Segment::Line {
            from: [4.0, 1.0],
            to: [0.0, 1.0],
        },
        Segment::ArcCenter {
            center: [0.0, 0.0],
            start: [0.0, 1.0],
            end: [0.0, -1.0],
            ccw: true,
        },
    ]);
    let f = prof.face().unwrap();
    assert_rel(f.area().unwrap(), 8.0 + PI, 1e-9);
    let wires = prof.wires().unwrap();
    assert_eq!(wires.shape_type(), ShapeType::Wire);

    let open = Profile::new(Frame::world()).with_loop(vec![
        Segment::Line {
            from: [0.0, 0.0],
            to: [1.0, 0.0],
        },
        Segment::Line {
            from: [1.0, 0.0],
            to: [1.0, 1.0],
        },
    ]);
    assert!(matches!(open.face(), Err(OcctError::InvalidInput(_))));
    assert!(Profile::new(Frame::world()).face().is_err());
}

#[test]
fn draft_extrude_volume() {
    let face = Profile::new(Frame::world())
        .with_rect([0.0, 0.0], [10.0, 10.0])
        .face()
        .unwrap();
    let (h, a) = (5.0_f64, 5.0_f64.to_radians());
    let res = face.extrude_draft(h, a).unwrap();
    let top = 10.0 - 2.0 * h * a.tan();
    let (a1, a2) = (100.0, top * top);
    assert_rel(
        res.shape.volume().unwrap(),
        h / 3.0 * (a1 + a2 + (a1 * a2).sqrt()),
        1e-6,
    );
    assert!(!res.last_faces.is_empty());
    assert!(res.history.edge(0, 0).unwrap().generated_faces.len() == 1);
}

#[test]
fn revolve_sweep_loft() {
    // Rectangle in the XZ plane at x ∈ [2, 3], z ∈ [0, 4] → tube.
    let rect = Profile::new(Frame::with_x([0.0; 3], [0.0, -1.0, 0.0], [1.0, 0.0, 0.0]))
        .with_rect([2.0, 0.0], [3.0, 4.0])
        .face()
        .unwrap();
    let full = rect.revolve([0.0; 3], [0.0, 0.0, 1.0], 2.0 * PI).unwrap();
    assert_rel(full.shape.volume().unwrap(), PI * (9.0 - 4.0) * 4.0, 1e-9);
    let half = rect.revolve([0.0; 3], [0.0, 0.0, 1.0], -PI).unwrap();
    assert_rel(half.shape.volume().unwrap(), PI * (9.0 - 4.0) * 2.0, 1e-9);
    assert_eq!(half.first_faces.len(), 1);
    assert_eq!(half.last_faces.len(), 1);

    // Sweep a circle along an L-shaped path... first a straight one.
    let disk = Profile::new(Frame::world())
        .with_circle([0.0, 0.0], 1.0)
        .face()
        .unwrap();
    let path = Shape::polyline(&[[0.0, 0.0, 0.0], [0.0, 0.0, 10.0]], false).unwrap();
    let swept = disk.sweep(&path, SweepMode::CorrectedFrenet).unwrap();
    assert_rel(swept.shape.volume().unwrap(), PI * 10.0, 1e-6);
    assert_eq!(swept.history.inputs.len(), 2);

    // Ruled loft between two squares = frustum.
    let s0 = Profile::new(Frame::world())
        .with_rect([-2.0, -2.0], [2.0, 2.0])
        .wires()
        .unwrap();
    let s1 = Profile::new(Frame::new([0.0, 0.0, 3.0], [0.0, 0.0, 1.0]))
        .with_rect([-1.0, -1.0], [1.0, 1.0])
        .wires()
        .unwrap();
    let loft = Shape::loft(&[s0, s1], true, true).unwrap();
    let (a1, a2) = (16.0_f64, 4.0_f64);
    assert_rel(
        loft.shape.volume().unwrap(),
        3.0 / 3.0 * (a1 + a2 + (a1 * a2).sqrt()),
        1e-6,
    );
    assert_eq!(loft.history.inputs.len(), 2);
    // Loft to an apex = pyramid.
    let base = Profile::new(Frame::world())
        .with_rect([-1.0, -1.0], [1.0, 1.0])
        .wires()
        .unwrap();
    let apex = Shape::point([0.0, 0.0, 3.0]).unwrap();
    let pyr = Shape::loft(&[base, apex], true, true).unwrap();
    assert_rel(pyr.shape.volume().unwrap(), 4.0 * 3.0 / 3.0, 1e-6);
}

#[test]
fn thicken_face() {
    let face = Profile::new(Frame::world())
        .with_rect([0.0, 0.0], [10.0, 10.0])
        .face()
        .unwrap();
    let res = face.thicken(2.0).unwrap();
    assert_rel(res.shape.volume().unwrap(), 200.0, 1e-9);
}

#[test]
fn transforms_mirror_and_patterns() {
    let c = Shape::cylinder(1.0, 4.0, None).unwrap();
    let m = c.mirror([0.0, 0.0, 0.0], [0.0, 0.0, 1.0]).unwrap();
    assert_rel(m.shape.volume().unwrap(), PI * 4.0, 1e-9);
    let bb = m.shape.bounding_box().unwrap().unwrap();
    assert!((bb.min[2] + 4.0).abs() < 1e-6 && bb.max[2].abs() < 1e-6);
    assert_eq!(m.history.face(0, 0).unwrap().modified.len(), 1);

    // Non-uniform scale: goes through GTransform.
    let s = c
        .transform(&[
            2., 0., 0., 1., 0., 3., 0., 0., 0., 0., 0.5, 0., 0., 0., 0., 1.,
        ])
        .unwrap();
    assert_rel(s.shape.volume().unwrap(), PI * 4.0 * 3.0, 1e-5);
    let bb = s.shape.bounding_box().unwrap().unwrap();
    assert!((bb.min[0] + 1.0).abs() < 1e-5 && (bb.max[0] - 3.0).abs() < 1e-5);
    assert!((bb.max[2] - 2.0).abs() < 1e-5);
    // Reflection as a matrix keeps analytic geometry and positive volume.
    let r = c
        .transform(&[
            -1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ])
        .unwrap();
    assert_rel(r.shape.volume().unwrap(), PI * 4.0, 1e-9);
    assert!(r
        .shape
        .faces()
        .unwrap()
        .iter()
        .any(|f| f.surface == SurfaceType::Cylinder));
    assert!(matches!(
        c.transform(&[1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 1., 0., 0., 1.]),
        Err(OcctError::Unsupported(_))
    ));

    let b = Shape::cuboid([0.0; 3], [1.0; 3]).unwrap();
    let lin = b.linear_pattern([2.0, 0.0, 0.0], 3, false).unwrap();
    assert_eq!(lin.shape_type(), ShapeType::Compound);
    assert_rel(lin.volume().unwrap(), 3.0, 1e-9);
    let fused = b.linear_pattern([0.5, 0.0, 0.0], 3, true).unwrap();
    assert_rel(fused.volume().unwrap(), 2.0, 1e-9);
    let circ = Shape::cuboid([3.0, -0.5, 0.0], [1.0; 3])
        .unwrap()
        .circular_pattern([0.0; 3], [0.0, 0.0, 1.0], 6, 2.0 * PI, true)
        .unwrap();
    assert_rel(circ.volume().unwrap(), 6.0, 1e-9);
    assert_eq!(circ.count(TopoKind::Solid), 6);
}

// ------------------------------------------------------------------ mesh

#[test]
fn tessellation_face_ranges_cover_everything() {
    let s = box_with_hole();
    let m = s.mesh(0.05, 0.3).unwrap();
    let nv = m.positions.len() / 3;
    assert_eq!(m.positions.len(), m.normals.len());
    assert!(m.indices.iter().all(|&i| (i as usize) < nv));
    assert_eq!(m.indices.len() % 3, 0);
    let nf = s.count(TopoKind::Face);
    assert_eq!(m.face_ranges.len(), nf);
    let mut seen = vec![false; nf];
    let mut next = 0u32;
    for &(f, start, count) in &m.face_ranges {
        assert!(!seen[f as usize], "face {f} twice");
        seen[f as usize] = true;
        assert_eq!(start, next, "ranges are contiguous");
        assert!(count > 0 && count % 3 == 0);
        next = start + count;
    }
    assert!(seen.iter().all(|&x| x));
    assert_eq!(next as usize, m.indices.len());

    // Winding agrees with the stored normals (outward).
    let p = |i: u32| {
        let k = i as usize * 3;
        [
            m.positions[k] as f64,
            m.positions[k + 1] as f64,
            m.positions[k + 2] as f64,
        ]
    };
    for t in m.indices.as_chunks::<3>().0 {
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        let k = t[0] as usize * 3;
        let sn = [
            m.normals[k] as f64,
            m.normals[k + 1] as f64,
            m.normals[k + 2] as f64,
        ];
        assert!(n[0] * sn[0] + n[1] * sn[1] + n[2] * sn[2] > -1e-9);
    }
    // Mesh volume (divergence theorem) ≈ exact volume.
    let vol: f64 = m
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum();
    assert_rel(vol, s.volume().unwrap(), 2e-3);

    // One polyline per (non-degenerated) edge.
    let degenerate = s.edges().unwrap().iter().filter(|e| e.degenerated).count();
    assert_eq!(m.edges.len(), s.count(TopoKind::Edge) - degenerate);
    assert!(m
        .edges
        .iter()
        .all(|e| e.points.len() >= 6 && e.points.len() % 3 == 0));
    assert!(m.face_of_triangle(0).is_some());

    let stl = s.to_stl(0.05, 0.3).unwrap();
    assert_eq!(stl.len(), 84 + 50 * m.triangle_count());
}

#[test]
fn sphere_mesh_has_singular_points_handled() {
    let s = Shape::sphere([0.0; 3], 1.0).unwrap();
    let m = s.mesh(0.01, 0.2).unwrap();
    for n in m.normals.as_chunks::<3>().0 {
        let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        assert!((l - 1.0).abs() < 1e-4, "normal length {l}");
    }
}

// ------------------------------------------------------------------ measurement

#[test]
fn distances() {
    let a = cube10();
    let b = Shape::cuboid([15.0, 0.0, 0.0], [1.0; 3]).unwrap();
    let d = a.distance_to(&b).unwrap();
    assert_rel(d.distance, 5.0, 1e-9);
    assert!((d.point_on_a[0] - 10.0).abs() < 1e-9 && (d.point_on_b[0] - 15.0).abs() < 1e-9);
    assert_rel(
        a.distance_to_point([5.0, 5.0, 20.0]).unwrap().distance,
        10.0,
        1e-9,
    );
    let bottom = face_near(&a, [5.0, 5.0, 0.0]);
    assert_rel(
        a.face_distance_to_point(bottom, [5.0, 5.0, 20.0])
            .unwrap()
            .distance,
        20.0,
        1e-9,
    );
    let e = a.edges().unwrap()[0].clone();
    let probe = [
        e.mid[0] + 3.0 * (if e.mid[0] > 5.0 { 1.0 } else { -1.0 }),
        e.mid[1],
        e.mid[2],
    ];
    assert!(a.edge_distance_to_point(0, probe).unwrap().distance <= 3.0 + 1e-9);
}

// ------------------------------------------------------------------ validity

#[test]
fn sew_and_solid_from_shell() {
    let b = cube10();
    let faces: Vec<Shape> = (0..6).map(|i| b.face(i).unwrap()).collect();
    // Rebuild from copies so the faces share no edges.
    let copies: Vec<Shape> = faces
        .iter()
        .map(|f| Shape::from_brep(&f.to_brep().unwrap()).unwrap())
        .collect();
    let shell = Shape::sew(&copies, 1e-6).unwrap();
    assert_eq!(shell.shape_type(), ShapeType::Shell);
    let solid = shell.solid_from_shell().unwrap();
    assert_rel(solid.volume().unwrap(), 1000.0, 1e-9);
    assert!(solid.is_valid().unwrap());
    let fixed = solid.fix(0.0).unwrap();
    assert_rel(fixed.volume().unwrap(), 1000.0, 1e-9);
    assert!(cube10().solid_from_shell().is_ok());
    assert!(Shape::point([0.0; 3]).unwrap().solid_from_shell().is_err());
}

#[test]
fn polyhedron_from_mesh() {
    // Tetrahedron, outward winding.
    let pts = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
    ];
    let faces = vec![vec![0, 2, 1], vec![0, 1, 3], vec![0, 3, 2], vec![1, 2, 3]];
    let t = Shape::polyhedron(&pts, &faces).unwrap();
    assert_eq!(t.shape_type(), ShapeType::Solid);
    assert_rel(t.volume().unwrap(), 1.0 / 6.0, 1e-12);
    assert!(t.is_valid().unwrap());
    // Inside-out winding is fixed.
    let rev: Vec<Vec<u32>> = faces
        .iter()
        .map(|f| f.iter().rev().copied().collect())
        .collect();
    assert_rel(
        Shape::polyhedron(&pts, &rev).unwrap().volume().unwrap(),
        1.0 / 6.0,
        1e-12,
    );
    // Open surface → shell.
    let open = Shape::polyhedron(&pts, &faces[..3]).unwrap();
    assert_eq!(open.shape_type(), ShapeType::Shell);
    assert!(Shape::polyhedron(&pts, &[vec![0, 1, 9]]).is_err());
}

// ------------------------------------------------------------------ exchange

#[test]
fn step_roundtrip_keeps_volume_and_names() {
    let s = box_with_hole();
    let bytes = s.to_step(Some("bracket")).unwrap();
    assert!(bytes.starts_with(b"ISO-10303-21"));
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("AUTOMOTIVE_DESIGN"), "AP214 schema");
    let parts = gc_occt::io::read_step(&bytes).unwrap();
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].name.as_deref(), Some("bracket"));
    assert_rel(parts[0].shape.volume().unwrap(), s.volume().unwrap(), 1e-6);

    // Several named parts.
    let two = gc_occt::io::write_step(&[
        gc_occt::NamedShape {
            name: Some("a".into()),
            shape: cube10(),
        },
        gc_occt::NamedShape {
            name: Some("b".into()),
            shape: Shape::sphere([20.0, 0.0, 0.0], 1.0).unwrap(),
        },
    ])
    .unwrap();
    let back = gc_occt::io::read_step(&two).unwrap();
    let names: Vec<_> = back.iter().filter_map(|p| p.name.clone()).collect();
    assert_eq!(names, vec!["a".to_string(), "b".to_string()]);
    let merged = Shape::from_step(&two).unwrap();
    assert_rel(merged.volume().unwrap(), 1000.0 + 4.0 / 3.0 * PI, 1e-6);
    assert!(gc_occt::io::read_step(b"not a step file").is_err());
}

#[test]
fn iges_roundtrip_keeps_area() {
    let s = box_with_hole();
    let bytes = s.to_iges().unwrap();
    let back = Shape::from_iges(&bytes).unwrap();
    assert_rel(back.area().unwrap(), s.area().unwrap(), 1e-6);
}

// ------------------------------------------------------------------ drawings

fn line_len(l: &gc_occt::HlrLine) -> f64 {
    l.points
        .windows(2)
        .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
        .sum()
}

#[test]
fn hlr_box_top_view_is_a_square() {
    let b = cube10();
    for exact in [true, false] {
        let r = b
            .hlr_project([0.0, 0.0, 1.0], [0.0, 1.0, 0.0], exact)
            .unwrap();
        let vis: Vec<_> = r.visible.sharp.iter().chain(&r.visible.outline).collect();
        assert_eq!(vis.len(), 4, "exact={exact}: {:?}", r.visible);
        let top = face_near(&b, [5.0, 5.0, 10.0]);
        let top_edges = b.edges_of_face(top).unwrap();
        let mut sources = Vec::new();
        for l in &vis {
            assert_rel(line_len(l), 10.0, 1e-6);
            for p in &l.points {
                assert!(
                    p[0] > -1e-6 && p[0] < 10.0 + 1e-6 && p[1] > -1e-6 && p[1] < 10.0 + 1e-6,
                    "{p:?}"
                );
            }
            if exact {
                let e = l.source_edge.expect("source edge");
                assert!(top_edges.contains(&e), "edge {e} not on the top face");
                sources.push(e);
            }
        }
        if exact {
            sources.sort_unstable();
            sources.dedup();
            assert_eq!(sources.len(), 4);
            // Hidden lines are the bottom edges, behind the top ones.
            let bottom = b.edges_of_face(face_near(&b, [5.0, 5.0, 0.0])).unwrap();
            assert_eq!(r.hidden.sharp.len(), 4, "{:?}", r.hidden);
            for l in &r.hidden.sharp {
                assert!(bottom.contains(&l.source_edge.expect("hidden source")));
            }
        }
        assert!(dist(r.x_axis, [1.0, 0.0, 0.0]) < 1e-12 && dist(r.y_axis, [0.0, 1.0, 0.0]) < 1e-12);
    }
    assert!(b
        .hlr_project([0.0, 0.0, 1.0], [0.0, 0.0, 2.0], true)
        .is_err());
}

#[test]
fn hlr_hides_what_is_behind() {
    // A small block under a big one: hidden from above, visible from below.
    let big = cube10();
    let small = Shape::cuboid([3.0, 3.0, -3.0], [4.0, 4.0, 3.0]).unwrap();
    let s = big.fuse(&[small]).unwrap().shape;
    let inside = |l: &gc_occt::HlrLine, sign: f64| {
        l.points.iter().all(|p| {
            let x = p[0] * sign; // the view from below mirrors X
            (3.0 - 1e-6..=7.0 + 1e-6).contains(&x) && (3.0 - 1e-6..=7.0 + 1e-6).contains(&p[1])
        })
    };
    let top = s
        .hlr_project([0.0, 0.0, 1.0], [0.0, 1.0, 0.0], true)
        .unwrap();
    assert!(top.hidden.sharp.iter().any(|l| inside(l, 1.0)));
    assert!(!top.visible.sharp.iter().any(|l| inside(l, 1.0)));
    let bottom = s
        .hlr_project([0.0, 0.0, -1.0], [0.0, 1.0, 0.0], true)
        .unwrap();
    assert!(bottom.visible.sharp.iter().any(|l| inside(l, -1.0)));

    // A cylinder seen from the side has silhouette outlines.
    let c = Shape::cylinder(2.0, 5.0, None).unwrap();
    let side = c
        .hlr_project([1.0, 0.0, 0.0], [0.0, 0.0, 1.0], true)
        .unwrap();
    assert_eq!(side.visible.outline.len(), 2, "{:?}", side.visible);
    assert!(side.visible.outline.iter().all(|l| l.source_edge.is_none()));
}

#[test]
fn section_of_cylinder_is_a_circle() {
    let c = Shape::cylinder(3.0, 10.0, None).unwrap();
    let plane = Frame::with_x([0.0, 0.0, 4.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
    let wires = c.section(&plane).unwrap();
    assert_eq!(wires.len(), 1);
    let w = &wires[0];
    assert!(w.closed);
    assert_rel(w.length, 2.0 * PI * 3.0, 1e-6);
    for p in &w.points {
        assert!(((p[0] * p[0] + p[1] * p[1]).sqrt() - 3.0).abs() < 1e-3);
    }
    let faces = c.section_faces(&plane).unwrap();
    assert_rel(faces.area().unwrap(), PI * 9.0, 1e-6);
    // Missing the shape: nothing.
    assert!(c
        .section(&Frame::new([0.0, 0.0, 50.0], [0.0, 0.0, 1.0]))
        .unwrap()
        .is_empty());
    // Box with hole: two loops.
    let two = box_with_hole().section(&plane).unwrap();
    assert_eq!(two.len(), 2);
    let mut lens: Vec<f64> = two.iter().map(|w| w.length).collect();
    lens.sort_by(f64::total_cmp);
    assert_rel(lens[0], 4.0 * PI, 1e-6);
    assert_rel(lens[1], 40.0, 1e-9);
}

#[test]
fn shapes_are_not_mutated_by_operations() {
    let b = cube10();
    let before = b.to_brep().unwrap();
    let _ = b.fuse(&[Shape::sphere([10.0; 3], 3.0).unwrap()]).unwrap();
    let _ = b.cut(&[Shape::sphere([10.0; 3], 3.0).unwrap()]).unwrap();
    let _ = b.fillet(&[0, 1, 2], 1.0).unwrap();
    let _ = b.chamfer(&[0, 1, 2], 1.0).unwrap();
    let _ = b.shell(&[0], 1.0).unwrap();
    let _ = b
        .transform(&[
            2., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ])
        .unwrap();
    let _ = b.mirror([0.0; 3], [1.0, 0.0, 0.0]).unwrap();
    let _ = b
        .section(&Frame::new([0.0, 0.0, 5.0], [0.0, 0.0, 1.0]))
        .unwrap();
    let _ = b
        .hlr_project([1.0, 1.0, 1.0], [0.0, 0.0, 1.0], true)
        .unwrap();
    let _ = b.mass_properties().unwrap();
    assert_eq!(
        before,
        b.to_brep().unwrap(),
        "solid ops mutated their input"
    );

    let face = Profile::new(Frame::world())
        .with_rect([0.0, 0.0], [10.0, 10.0])
        .face()
        .unwrap();
    let before = face.to_brep().unwrap();
    let _ = face.extrude([0.0, 0.0, 1.0]).unwrap();
    let _ = face.extrude_draft(2.0, 0.1).unwrap();
    let _ = face.thicken(1.0).unwrap();
    let _ = face
        .revolve([-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 1.0)
        .unwrap();
    let _ = face.offset_2d(1.0, true).unwrap();
    let path =
        Shape::polyline(&[[0.0, 0.0, 0.0], [0.0, 0.0, 5.0], [0.0, 5.0, 10.0]], false).unwrap();
    let path_before = path.to_brep().unwrap();
    let _ = face.sweep(&path, SweepMode::CorrectedFrenet).unwrap();
    let top = face.translated([0.0, 0.0, 5.0]).unwrap();
    let _ = Shape::loft(&[face.clone(), top], true, false).unwrap();
    assert_eq!(
        before,
        face.to_brep().unwrap(),
        "profile ops mutated their input"
    );
    assert_eq!(
        path_before,
        path.to_brep().unwrap(),
        "sweep mutated its path"
    );
}

#[test]
fn profile_full_and_half_ellipse() {
    // Major 20 along a slanted axis, minor 10: area πab.
    let major = [16.0, 12.0];
    let full = Profile::new(Frame::world()).with_loop(vec![Segment::Ellipse {
        center: [3.0, -2.0],
        major,
        ratio: 0.5,
    }]);
    let f = full.face().unwrap();
    assert_rel(f.area().unwrap(), PI * 200.0, 1e-9);
    // A ratio above 1 swaps the axes: same ellipse turned a quarter.
    let tall = Profile::new(Frame::world()).with_loop(vec![Segment::Ellipse {
        center: [0.0, 0.0],
        major: [10.0, 0.0],
        ratio: 2.0,
    }]);
    let t = tall.face().unwrap();
    assert_rel(t.area().unwrap(), PI * 200.0, 1e-9);
    let bb = t.bounding_box().unwrap().unwrap();
    assert!(
        (bb.max[1] - 20.0).abs() < 1e-6 && (bb.max[0] - 10.0).abs() < 1e-6,
        "{bb:?}"
    );
    // Extruded: an elliptic cylinder.
    let solid = f.extrude([0.0, 0.0, 5.0]).unwrap();
    assert_rel(solid.shape.volume().unwrap(), 5.0 * PI * 200.0, 1e-9);

    // Upper half of x²/20² + y²/10² = 1, both directions of travel.
    for ccw in [true, false] {
        let (s, e) = if ccw {
            ([20.0, 0.0], [-20.0, 0.0])
        } else {
            ([-20.0, 0.0], [20.0, 0.0])
        };
        let half = Profile::new(Frame::new([0.0, 0.0, 2.0], [0.0, 0.0, 1.0])).with_loop(vec![
            Segment::EllipseArc {
                center: [0.0, 0.0],
                major: [20.0, 0.0],
                ratio: 0.5,
                start: s,
                end: e,
                ccw,
            },
            Segment::Line { from: e, to: s },
        ]);
        let h = half.face().unwrap();
        // Clockwise from (-20, 0) to (20, 0) also runs over the top.
        assert_rel(h.area().unwrap(), PI * 100.0, 1e-9);
        let bb = h.bounding_box().unwrap().unwrap();
        assert!(
            (bb.max[1] - 10.0).abs() < 1e-6 && bb.min[1].abs() < 1e-6,
            "{ccw}: {bb:?}"
        );
    }
    let bad = Profile::new(Frame::world()).with_loop(vec![Segment::Ellipse {
        center: [0.0, 0.0],
        major: [0.0, 0.0],
        ratio: 0.5,
    }]);
    assert!(matches!(bad.face(), Err(OcctError::InvalidInput(_))));
}

#[test]
fn profile_bspline_matches_sketch_region() {
    use gc_sketch::regions::{regions, Seg};
    use gc_sketch::{Entity, Point, Sketch};
    let pts = [
        (0.0, 0.0),
        (10.0, 25.0),
        (22.0, 8.0),
        (30.0, 30.0),
        (40.0, 0.0),
    ];
    let sk = Sketch {
        points: pts
            .iter()
            .enumerate()
            .map(|(i, &(x, y))| Point {
                id: format!("p{i}"),
                x,
                y,
                fixed: false,
            })
            .collect(),
        entities: vec![
            Entity::Spline {
                id: "sp".into(),
                points: (0..5).map(|i| format!("p{i}")).collect(),
                degree: 3,
                interpolate: true,
            },
            Entity::Line {
                id: "base".into(),
                p1: "p4".into(),
                p2: "p0".into(),
            },
        ],
        constraints: vec![],
    };
    let rs = regions(&sk, &[]);
    assert!(!rs.is_empty());
    for r in &rs {
        let segs: Vec<Segment> = r
            .outer
            .segs
            .iter()
            .map(|s| match s {
                Seg::Line { a, b, .. } => Segment::Line { from: *a, to: *b },
                Seg::Spline {
                    degree,
                    poles,
                    knots,
                    u0,
                    u1,
                    ..
                } => Segment::BSpline {
                    degree: *degree,
                    poles: poles.clone(),
                    knots: knots.clone(),
                    u0: *u0,
                    u1: *u1,
                },
                other => panic!("unexpected {other:?}"),
            })
            .collect();
        let face = Profile::new(Frame::world()).with_loop(segs).face().unwrap();
        assert_rel(face.area().unwrap(), r.area, 1e-7);
        let prism = face.extrude([0.0, 0.0, 4.0]).unwrap();
        assert_rel(prism.shape.volume().unwrap(), r.area * 4.0, 1e-9);
    }
    // A whole spline backwards (u1 < u0) closed by its chord.
    let bs = gc_sketch::curve::spline_curve(
        &[[0.0, 0.0], [10.0, 20.0], [30.0, 20.0], [40.0, 0.0]],
        3,
        false,
    )
    .unwrap();
    let rev = Profile::new(Frame::world()).with_loop(vec![
        Segment::Line {
            from: [0.0, 0.0],
            to: [40.0, 0.0],
        },
        Segment::BSpline {
            degree: 3,
            poles: bs.poles.clone(),
            knots: bs.knots.clone(),
            u0: 1.0,
            u1: 0.0,
        },
    ]);
    // Check against Green's theorem on a fine polyline.
    let mut green = 0.0;
    let n = 100_000;
    for k in 0..n {
        let (a, b) = (
            bs.point(k as f64 / n as f64),
            bs.point((k + 1) as f64 / n as f64),
        );
        green += (b[0] - a[0]) * (a[1] + b[1]) / 2.0;
    }
    assert_rel(rev.face().unwrap().area().unwrap(), green.abs(), 1e-6);
}

/// `mesh_fresh` leaves no triangulation on the shape (the state hash, which
/// sees triangulations and tolerances, is unchanged) and gives the same
/// mesh whatever was meshed before; `mesh` stores one, and the hash notices.
#[test]
fn fresh_mesh_leaves_the_shape_alone_and_identity_follows_the_handle() {
    let a = Shape::cylinder(5.0, 10.0, None).unwrap();
    let h0 = a.state_hash().unwrap();
    let m1 = a.mesh_fresh(0.05, 0.12).unwrap();
    assert_eq!(a.state_hash().unwrap(), h0, "mesh_fresh changed the shape");
    a.mesh(0.8, 0.6).unwrap();
    assert_ne!(
        a.state_hash().unwrap(),
        h0,
        "the state hash must see a stored triangulation"
    );
    let m2 = a.mesh_fresh(0.05, 0.12).unwrap();
    assert_eq!(
        m1.positions, m2.positions,
        "a stored coarse mesh changed the fresh mesh"
    );
    assert_eq!(m1.face_ranges, m2.face_ranges);
    assert_eq!(m1.edges.len(), m2.edges.len());
    // Identity: a clone is the same B-rep; a moved copy or another solid is not.
    let b = a.clone();
    assert_eq!(a.identity(), b.identity());
    let c = Shape::cylinder(5.0, 10.0, None).unwrap();
    assert_ne!(a.identity(), c.identity());
    let moved = a.translated([1.0, 0.0, 0.0]).unwrap();
    assert_ne!(a.identity(), moved.identity());
}
