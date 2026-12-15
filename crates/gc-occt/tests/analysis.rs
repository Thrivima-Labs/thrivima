//! R7-F: curvature on the analysis mesh, edge continuity, and semantic PMI
//! through STEP AP242 and back.

use gc_occt::pmi::{self, DimensionType, PmiItem, PmiKind, Targets};
use gc_occt::{Frame, NamedShape, Profile, Segment, Shape, SurfaceType};

fn dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn face_near(s: &Shape, p: [f64; 3]) -> u32 {
    s.faces()
        .unwrap()
        .iter()
        .min_by(|a, b| dist(a.centroid, p).total_cmp(&dist(b.centroid, p)))
        .unwrap()
        .index
}

fn edge_near(s: &Shape, p: [f64; 3]) -> u32 {
    s.edges()
        .unwrap()
        .iter()
        .min_by(|a, b| dist(a.mid, p).total_cmp(&dist(b.mid, p)))
        .unwrap()
        .index
}

#[test]
fn sphere_is_convex_with_curvature_one_over_r() {
    let s = Shape::sphere([0.0; 3], 5.0).unwrap();
    let m = s.analysis_mesh(0.05, 0.2).unwrap();
    let mut n = 0;
    for i in 0..m.vertex_count() {
        if !m.curvature_ok[i] {
            continue;
        }
        n += 1;
        assert!((m.kmin[i] - 0.2).abs() < 1e-6, "kmin {}", m.kmin[i]);
        assert!((m.kmax[i] - 0.2).abs() < 1e-6, "kmax {}", m.kmax[i]);
        // Outward normals.
        let p = m.position(i);
        let nn = m.normal(i);
        assert!(p[0] * nn[0] + p[1] * nn[1] + p[2] * nn[2] > 0.0);
    }
    assert!(n > 50);
}

#[test]
fn filleted_block_min_radius_is_the_fillet_radius_and_a_hole_is_concave() {
    let b = Shape::cuboid([0.0; 3], [40.0, 30.0, 20.0]).unwrap();
    let e = edge_near(&b, [20.0, 0.0, 20.0]);
    let f = b.fillet(&[e], 3.0).unwrap().shape;
    let m = f.analysis_mesh(0.02, 0.12).unwrap();
    let faces = f.faces().unwrap();
    let vf = m.vertex_faces();
    let fillet = faces
        .iter()
        .find(|d| d.surface == SurfaceType::Cylinder)
        .unwrap()
        .index;
    let mut seen = 0;
    for i in 0..m.vertex_count() {
        if vf[i] == fillet {
            seen += 1;
            assert!((m.kmax[i] - 1.0 / 3.0).abs() < 1e-9, "kmax {}", m.kmax[i]);
            assert!(m.kmin[i].abs() < 1e-9);
        } else if faces[vf[i] as usize].surface == SurfaceType::Plane {
            assert!(m.kmax[i].abs() < 1e-12 && m.kmin[i].abs() < 1e-12);
        }
    }
    assert!(seen > 10);

    let cyl = Shape::cylinder(
        2.0,
        40.0,
        Some(&Frame::new([20.0, 15.0, -10.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let holed = f.cut(&[cyl]).unwrap().shape;
    let m = holed.analysis_mesh(0.02, 0.12).unwrap();
    let faces = holed.faces().unwrap();
    let hole = faces
        .iter()
        .find(|d| {
            d.surface == SurfaceType::Cylinder && d.radius.is_some_and(|r| (r - 2.0).abs() < 1e-9)
        })
        .unwrap()
        .index;
    let vf = m.vertex_faces();
    for (i, f) in vf.iter().enumerate() {
        if *f == hole {
            assert!((m.kmin[i] + 0.5).abs() < 1e-9, "hole kmin {}", m.kmin[i]);
        }
    }
}

/// A 10 mm line into a quarter arc (G1) or into a B-spline whose first
/// three poles are on the line (G2), extruded 10 mm.
fn blend(g2: bool) -> Shape {
    let tail = if g2 {
        Segment::BSpline {
            degree: 3,
            poles: vec![
                [10.0, 0.0],
                [12.0, 0.0],
                [14.0, 0.0],
                [16.0, 3.0],
                [16.0, 8.0],
            ],
            knots: vec![0.0, 0.0, 0.0, 0.0, 0.5, 1.0, 1.0, 1.0, 1.0],
            u0: 0.0,
            u1: 1.0,
        }
    } else {
        Segment::ArcCenter {
            center: [10.0, 6.0],
            start: [10.0, 0.0],
            end: [16.0, 6.0],
            ccw: true,
        }
    };
    let end = if g2 { [16.0, 8.0] } else { [16.0, 6.0] };
    let p = Profile::new(Frame::world()).with_loop(vec![
        Segment::Line {
            from: [0.0, 0.0],
            to: [10.0, 0.0],
        },
        tail,
        Segment::Line {
            from: end,
            to: [0.0, end[1]],
        },
        Segment::Line {
            from: [0.0, end[1]],
            to: [0.0, 0.0],
        },
    ]);
    p.face().unwrap().extrude([0.0, 0.0, 10.0]).unwrap().shape
}

#[test]
fn edge_continuity_tells_g1_from_g2() {
    for g2 in [false, true] {
        let s = blend(g2);
        let e = edge_near(&s, [10.0, 0.0, 5.0]);
        let c = s.edge_continuity(e, 8).unwrap();
        assert!(c.face_b.is_some() && !c.seam);
        assert_eq!(c.samples.len(), 8);
        for k in &c.samples {
            assert!(k.gap < 1e-7, "gap {}", k.gap);
            assert!(k.angle_deg < 1e-6, "angle {}", k.angle_deg);
            let jump = (k.curvature_a - k.curvature_b).abs();
            if g2 {
                assert!(jump < 1e-9, "G2 jump {jump}");
            } else {
                assert!((jump - 1.0 / 6.0).abs() < 1e-9, "G1 jump {jump}");
            }
        }
        // A sharp box edge: 90 degrees.
        let corner = edge_near(&s, [0.0, 0.0, 5.0]);
        let c = s.edge_continuity(corner, 4).unwrap();
        assert!(c.samples.iter().all(|k| (k.angle_deg - 90.0).abs() < 1e-6));
    }
}

#[test]
fn pmi_round_trips_through_step_ap242() {
    let b = Shape::cuboid([0.0; 3], [60.0, 40.0, 10.0]).unwrap();
    let cyl = Shape::cylinder(
        3.0,
        30.0,
        Some(&Frame::new([20.0, 20.0, -10.0], [0.0, 0.0, 1.0])),
    )
    .unwrap();
    let part = b.cut(&[cyl]).unwrap().shape;
    let bottom = face_near(&part, [30.0, 20.0, 0.0]);
    let left = face_near(&part, [0.0, 20.0, 5.0]);
    let front = face_near(&part, [30.0, 0.0, 5.0]);
    let right = face_near(&part, [60.0, 20.0, 5.0]);
    let top = face_near(&part, [30.0, 20.0, 10.0]);
    let hole = part
        .faces()
        .unwrap()
        .iter()
        .find(|d| d.surface == SurfaceType::Cylinder)
        .unwrap()
        .index;
    let one = |f: u32| Targets {
        faces: vec![f],
        edges: vec![],
    };
    let items = vec![
        PmiItem {
            part: 0,
            targets: one(bottom),
            kind: PmiKind::Datum { letter: "A".into() },
            label: "A".into(),
            text: None,
        },
        PmiItem {
            part: 0,
            targets: one(left),
            kind: PmiKind::Datum { letter: "B".into() },
            label: "B".into(),
            text: None,
        },
        PmiItem {
            part: 0,
            targets: one(front),
            kind: PmiKind::Datum { letter: "C".into() },
            label: "C".into(),
            text: None,
        },
        PmiItem {
            part: 0,
            targets: one(left),
            kind: PmiKind::Dimension {
                kind: DimensionType::Linear,
                second: one(right),
                value: 60.0,
                tolerance: Some((0.1, -0.1)),
            },
            label: "length".into(),
            text: Some([30.0, -10.0, 10.0]),
        },
        PmiItem {
            part: 0,
            targets: one(hole),
            kind: PmiKind::Dimension {
                kind: DimensionType::Diameter,
                second: Targets::default(),
                value: 6.0,
                tolerance: Some((0.012, 0.0)),
            },
            label: "hole".into(),
            text: None,
        },
        PmiItem {
            part: 0,
            targets: one(top),
            kind: PmiKind::Tolerance {
                symbol: 1,
                value: 0.05,
                diameter_zone: false,
                material: 0,
                datums: vec![],
            },
            label: "flat".into(),
            text: None,
        },
        PmiItem {
            part: 0,
            targets: one(hole),
            kind: PmiKind::Tolerance {
                symbol: 9,
                value: 0.1,
                diameter_zone: true,
                material: 1,
                datums: vec!["A".into(), "B".into(), "C".into()],
            },
            label: "pos".into(),
            text: None,
        },
    ];
    let (bytes, warnings) = pmi::write_step(
        &[NamedShape {
            name: Some("Bracket".into()),
            shape: part.clone(),
        }],
        &items,
    )
    .unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("AP242"), "schema");
    let back = pmi::read_step(&bytes).unwrap();
    let dims: Vec<_> = back.iter().filter(|r| r.class == "dimension").collect();
    let tols: Vec<_> = back.iter().filter(|r| r.class == "tolerance").collect();
    let datums: Vec<_> = back.iter().filter(|r| r.class == "datum").collect();
    assert_eq!(dims.len(), 2, "{back:#?}");
    assert_eq!(tols.len(), 2, "{back:#?}");
    let mut letters: Vec<_> = datums.iter().map(|d| d.name.clone()).collect();
    letters.sort();
    letters.dedup();
    assert_eq!(letters, ["A", "B", "C"]);
    let lin = dims.iter().find(|d| d.kind == "linear").unwrap();
    assert!((lin.value - 60.0).abs() < 1e-9);
    assert_eq!(lin.tolerance, Some((0.1, -0.1)));
    assert_eq!(lin.first.len(), 1);
    assert_eq!(lin.second.len(), 1);
    assert!(
        dist(lin.first[0].0, [0.0, 20.0, 5.0]) < 1e-6
            || dist(lin.second[0].0, [0.0, 20.0, 5.0]) < 1e-6
    );
    let dia = dims.iter().find(|d| d.kind == "diameter").unwrap();
    assert!((dia.value - 6.0).abs() < 1e-9);
    let pos = tols.iter().find(|t| t.kind == "position").unwrap();
    assert!(pos.diameter_zone);
    assert_eq!(pos.material, 1);
    assert!((pos.value - 0.1).abs() < 1e-12);
    assert_eq!(pos.datums, ["A", "B", "C"]);
    assert!(tols
        .iter()
        .any(|t| t.kind == "flatness" && (t.value - 0.05).abs() < 1e-12));
    // The plain STEP writer is unaffected (still AP214).
    let plain = gc_occt::io::write_step(&[NamedShape {
        name: None,
        shape: part,
    }])
    .unwrap();
    assert!(String::from_utf8_lossy(&plain).contains("AUTOMOTIVE_DESIGN"));
}

/// OCCT writes an angle against the one plane-angle unit it declares, SI
/// radians: a 60° dimension used to go out as 60 rad (3437.7° in any other
/// reader) and its ±0.5 as ±0.5 rad. Found by the NIST CTC 1 round trip.
#[test]
fn angular_dimensions_are_written_in_radians_and_read_back_in_degrees() {
    let part = Shape::cuboid([0.0; 3], [60.0, 40.0, 10.0]).unwrap();
    let left = face_near(&part, [0.0, 20.0, 5.0]);
    let top = face_near(&part, [30.0, 20.0, 10.0]);
    let one = |f: u32| Targets {
        faces: vec![f],
        edges: vec![],
    };
    let items = vec![PmiItem {
        part: 0,
        targets: one(left),
        kind: PmiKind::Dimension {
            kind: DimensionType::Angle,
            second: one(top),
            value: 90.0,
            tolerance: Some((0.5, -0.25)),
        },
        label: "corner".into(),
        text: None,
    }];
    let (bytes, warnings) = pmi::write_step(
        &[NamedShape {
            name: Some("Block".into()),
            shape: part.clone(),
        }],
        &items,
    )
    .unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("1.570796"), "the angle in radians: {text}");
    assert!(
        !text.contains("(90.)"),
        "no angle in degrees against a radian unit"
    );
    let back = pmi::read_step(&bytes).unwrap();
    let ang = back
        .iter()
        .find(|r| r.class == "dimension" && r.kind == "angle")
        .unwrap_or_else(|| panic!("{back:#?}"));
    assert!((ang.value - 90.0).abs() < 1e-9, "{}", ang.value);
    let (up, low) = ang.tolerance.unwrap();
    assert!(
        (up - 0.5).abs() < 1e-9 && (low + 0.25).abs() < 1e-9,
        "{up} {low}"
    );
}
