//! Reader, conversion and plan tests on small hand-written DXF files.

use crate::geom::{dist, ellipse_point, polar, Geom, P2};
use crate::sketch::{spline_repr, Quality};
use crate::*;
use gc_sketch::Entity;
use std::f64::consts::{FRAC_1_SQRT_2, PI};

/// A DXF from (code, value) pairs: the group code right-aligned like
/// AutoCAD writes it, LF line ends.
fn groups(pairs: &[(i32, &str)]) -> String {
    pairs
        .iter()
        .map(|(c, v)| format!("{c:>3}\n{v}\n"))
        .collect()
}

/// A complete file: HEADER with `$INSUNITS` (when given) and ENTITIES.
fn file(insunits: Option<i32>, entities: &[(i32, &str)]) -> String {
    let mut s = String::new();
    if let Some(u) = insunits {
        let u = u.to_string();
        s += &groups(&[
            (0, "SECTION"),
            (2, "HEADER"),
            (9, "$ACADVER"),
            (1, "AC1032"),
            (9, "$INSUNITS"),
            (70, &u),
            (0, "ENDSEC"),
        ]);
    }
    s += &groups(&[(0, "SECTION"), (2, "ENTITIES")]);
    s += &groups(entities);
    s += &groups(&[(0, "ENDSEC"), (0, "EOF")]);
    s
}

fn read_ok(text: &str) -> Drawing {
    read(text.as_bytes(), "part.dxf", &ReadOptions::default()).expect("reads")
}

fn near(a: P2, b: P2) -> bool {
    dist(a, b) < 1e-9
}

const LINE: &[(i32, &str)] = &[
    (0, "LINE"),
    (8, "CUT"),
    (10, "1"),
    (20, "2"),
    (30, "0"),
    (11, "4"),
    (21, "6"),
    (31, "0"),
];

#[test]
fn line() {
    let d = read_ok(&file(Some(4), LINE));
    assert_eq!(d.items.len(), 1);
    assert_eq!(
        d.items[0].geom,
        Geom::Line {
            a: [1.0, 2.0],
            b: [4.0, 6.0]
        }
    );
    assert_eq!(d.items[0].layer, "CUT");
    assert_eq!(d.counts["LINE"], 1);
    assert_eq!(d.unit_source, UnitSource::File);
    assert_eq!(d.version.as_deref(), Some("AC1032"));
    assert!(d.warnings.is_empty(), "{:?}", d.warnings);
}

#[test]
fn arc_and_circle() {
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "ARC"),
            (8, "0"),
            (10, "10"),
            (20, "0"),
            (30, "0"),
            (40, "5"),
            (50, "0"),
            (51, "90"),
            (0, "CIRCLE"),
            (8, "0"),
            (10, "-3"),
            (20, "4"),
            (40, "2.5"),
            (0, "ARC"),
            (10, "0"),
            (20, "0"),
            (40, "1"),
            (50, "270"),
            (51, "45"),
        ],
    ));
    let Geom::Arc { c, r, a0, a1 } = d.items[0].geom else {
        panic!()
    };
    assert!(near(polar(c, r, a0), [15.0, 0.0]) && near(polar(c, r, a1), [10.0, 5.0]));
    assert_eq!(
        d.items[1].geom,
        Geom::Circle {
            c: [-3.0, 4.0],
            r: 2.5
        }
    );
    // 270° → 45° counter-clockwise passes through 0°: a 135° sweep.
    let Geom::Arc { a0, a1, .. } = d.items[2].geom else {
        panic!()
    };
    assert!((a0 - 1.5 * PI).abs() < 1e-12 && (a1 - a0 - 0.75 * PI).abs() < 1e-12);
    assert_eq!((d.counts["ARC"], d.counts["CIRCLE"]), (2, 1));
}

#[test]
fn lwpolyline_with_bulge_closes_into_one_profile() {
    // A 20 × 10 slot-ish outline: bottom edge, right half circle (bulge 1), top edge, closed back with a line.
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "LWPOLYLINE"),
            (8, "OUTLINE"),
            (90, "4"),
            (70, "1"),
            (10, "0"),
            (20, "0"),
            (10, "20"),
            (20, "0"),
            (42, "1"),
            (10, "20"),
            (20, "10"),
            (10, "0"),
            (20, "10"),
        ],
    ));
    assert_eq!(d.counts["LWPOLYLINE"], 1);
    assert_eq!(d.items.len(), 4);
    let Geom::Arc { c, r, a0, a1 } = d.items[1].geom else {
        panic!("{:?}", d.items[1].geom)
    };
    assert!(near(c, [20.0, 5.0]) && (r - 5.0).abs() < 1e-12);
    // Counter-clockwise from (20, 0) round the right to (20, 10).
    assert!(
        near(polar(c, r, a0), [20.0, 0.0])
            && near(polar(c, r, a1), [20.0, 10.0])
            && near(polar(c, r, (a0 + a1) / 2.0), [25.0, 5.0])
    );
    let imp = convert(&d);
    let l = &imp.layers[0];
    assert_eq!(
        (l.name.as_str(), l.dxf_entities, l.entities, l.open_ends),
        ("OUTLINE", 1, 4, 0)
    );
    // Four corners shared, plus the arc's centre.
    assert_eq!(l.geometry.points.len(), 5);
    assert!(l.geometry.constraints.is_empty());
}

#[test]
fn negative_bulge_runs_clockwise() {
    let d = read_ok(&file(
        None,
        &[
            (0, "LWPOLYLINE"),
            (90, "2"),
            (70, "0"),
            (10, "0"),
            (20, "0"),
            (42, "-1"),
            (10, "10"),
            (20, "0"),
        ],
    ));
    let Geom::Arc { c, r, a0, a1 } = d.items[0].geom else {
        panic!()
    };
    // Clockwise from (0,0) to (10,0) goes over the top: the counter-clockwise arc runs (10,0) → (0,0) through (5,5).
    assert!(near(polar(c, r, a0), [10.0, 0.0]) && near(polar(c, r, (a0 + a1) / 2.0), [5.0, 5.0]));
}

#[test]
fn polyline_vertex_seqend() {
    let text = file(
        Some(4),
        &[
            (0, "POLYLINE"),
            (8, "P"),
            (66, "1"),
            (10, "0"),
            (20, "0"),
            (30, "0"),
            (70, "1"),
            (0, "VERTEX"),
            (8, "P"),
            (10, "0"),
            (20, "0"),
            (42, "0.41421356237309503"),
            (0, "VERTEX"),
            (8, "P"),
            (10, "10"),
            (20, "10"),
            (0, "VERTEX"),
            (8, "P"),
            (10, "0"),
            (20, "10"),
            (0, "SEQEND"),
            (8, "P"),
            (0, "LINE"),
            (8, "Q"),
            (10, "50"),
            (20, "0"),
            (11, "60"),
            (21, "0"),
        ],
    );
    let d = read_ok(&text);
    assert_eq!(d.counts["POLYLINE"], 1);
    assert_eq!(d.counts["LINE"], 1);
    assert_eq!(d.items.len(), 4);
    // Bulge tan(22.5°): a 90° counter-clockwise arc from (0,0) to (10,10), centre (0, 10).
    let Geom::Arc { c, r, a0, a1 } = d.items[0].geom else {
        panic!()
    };
    assert!(near(c, [0.0, 10.0]) && (r - 10.0).abs() < 1e-9 && (a1 - a0 - PI / 2.0).abs() < 1e-9);
    assert!(near(polar(c, r, a0), [0.0, 0.0]));
    assert_eq!(d.layers, vec!["P".to_string(), "Q".to_string()]);
    let imp = convert(&d);
    assert_eq!(imp.default_layers, LayerMode::PerLayer);
    assert_eq!(imp.layers[0].open_ends, 0);
    assert_eq!(imp.layers[1].open_ends, 2);
    assert!(
        imp.warnings
            .iter()
            .any(|w| w.contains("Layer \"Q\" has 2 open ends")),
        "{:?}",
        imp.warnings
    );
}

#[test]
fn polyline_meshes_are_skipped() {
    let d = read_ok(&file(
        None,
        &[
            (0, "POLYLINE"),
            (70, "16"),
            (0, "VERTEX"),
            (10, "0"),
            (20, "0"),
            (0, "SEQEND"),
            (0, "LINE"),
            (10, "0"),
            (20, "0"),
            (11, "1"),
            (21, "0"),
        ],
    ));
    assert_eq!(d.skipped["POLYLINE (mesh)"], 1);
    assert_eq!(d.items.len(), 1);
}

#[test]
fn ellipses_full_and_partial() {
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "ELLIPSE"),
            (10, "0"),
            (20, "0"),
            (30, "0"),
            (11, "10"),
            (21, "0"),
            (31, "0"),
            (40, "0.5"),
            (41, "0"),
            (42, "6.283185307179586"),
            (0, "ELLIPSE"),
            (10, "5"),
            (20, "5"),
            (11, "0"),
            (21, "4"),
            (40, "0.25"),
            (41, "0"),
            (42, "1.5707963267948966"),
            // Mirrored: seen from +Z the parameter runs clockwise.
            (0, "ELLIPSE"),
            (10, "0"),
            (20, "0"),
            (11, "10"),
            (21, "0"),
            (40, "0.5"),
            (41, "0"),
            (42, "1.5707963267948966"),
            (210, "0"),
            (220, "0"),
            (230, "-1"),
        ],
    ));
    assert_eq!(
        d.items[0].geom,
        Geom::Ellipse {
            c: [0.0, 0.0],
            major: [10.0, 0.0],
            ratio: 0.5,
            range: None
        }
    );
    let Geom::Ellipse {
        c,
        major,
        ratio,
        range: Some((t0, t1)),
    } = d.items[1].geom
    else {
        panic!()
    };
    // Major axis along +y, minor 1 along −x: a quarter from (5, 9) to (4, 5).
    assert!(
        near(ellipse_point(c, major, ratio, t0), [5.0, 9.0])
            && near(ellipse_point(c, major, ratio, t1), [4.0, 5.0])
    );
    let Geom::Ellipse {
        c,
        major,
        ratio,
        range: Some((t0, t1)),
    } = d.items[2].geom
    else {
        panic!()
    };
    // DXF: from (10, 0) to (0, −5) clockwise. Counter-clockwise: (0, −5) → (10, 0).
    assert!(
        near(ellipse_point(c, major, ratio, t0), [0.0, -5.0])
            && near(ellipse_point(c, major, ratio, t1), [10.0, 0.0])
    );
    assert!(near(
        ellipse_point(c, major, ratio, (t0 + t1) / 2.0),
        [10.0 * FRAC_1_SQRT_2, -5.0 * FRAC_1_SQRT_2]
    ));
    let imp = convert(&d);
    let ents = &imp.layers[0].geometry.entities;
    assert!(matches!(ents[0], Entity::Ellipse { ratio, .. } if ratio == 0.5));
    assert!(matches!(ents[1], Entity::EllipticalArc { .. }));
}

#[test]
fn ellipse_ratio_over_one_is_turned() {
    let d = read_ok(&file(
        None,
        &[
            (0, "ELLIPSE"),
            (10, "0"),
            (20, "0"),
            (11, "2"),
            (21, "0"),
            (40, "2"),
            (41, "0"),
            (42, "1.5707963267948966"),
        ],
    ));
    let Geom::Ellipse {
        c,
        major,
        ratio,
        range: Some((t0, t1)),
    } = d.items[0].geom
    else {
        panic!()
    };
    assert!((ratio - 0.5).abs() < 1e-12 && near(major, [0.0, 4.0]));
    assert!(
        near(ellipse_point(c, major, ratio, t0), [2.0, 0.0])
            && near(ellipse_point(c, major, ratio, t1), [0.0, 4.0])
    );
}

fn spline_groups(
    degree: &str,
    knots: &[&str],
    ctrl: &[(&str, &str)],
    weights: &[&str],
    fit: &[(&str, &str)],
) -> Vec<(i32, String)> {
    let mut g: Vec<(i32, String)> = vec![
        (0, "SPLINE".into()),
        (8, "S".into()),
        (70, "8".into()),
        (71, degree.into()),
    ];
    g.push((72, knots.len().to_string()));
    g.push((73, ctrl.len().to_string()));
    g.push((74, fit.len().to_string()));
    g.extend(knots.iter().map(|k| (40, k.to_string())));
    g.extend(weights.iter().map(|k| (41, k.to_string())));
    for (x, y) in ctrl {
        g.extend([(10, x.to_string()), (20, y.to_string()), (30, "0".into())]);
    }
    for (x, y) in fit {
        g.extend([(11, x.to_string()), (21, y.to_string()), (31, "0".into())]);
    }
    g
}

fn read_groups(g: &[(i32, String)]) -> Drawing {
    let refs: Vec<(i32, &str)> = g.iter().map(|(c, v)| (*c, v.as_str())).collect();
    read_ok(&file(Some(4), &refs))
}

#[test]
fn spline_uniform_is_exact() {
    let ctrl = [
        ("0", "0"),
        ("10", "20"),
        ("20", "0"),
        ("30", "20"),
        ("40", "0"),
    ];
    let d = read_groups(&spline_groups(
        "3",
        &["0", "0", "0", "0", "0.5", "1", "1", "1", "1"],
        &ctrl,
        &[],
        &[],
    ));
    let Geom::Spline(sp) = &d.items[0].geom else {
        panic!()
    };
    let r = spline_repr(sp, 1e-3);
    assert_eq!(r.quality, Quality::Exact);
    assert!(!r.interpolate && r.degree == 3 && r.points.len() == 5);
    let imp = convert(&d);
    assert_eq!(imp.approximated.splines, 0);
    // The ends are curve ends (shared); the inner control points are their own.
    assert_eq!(imp.layers[0].geometry.points.len(), 5);
    assert_eq!(imp.layers[0].open_ends, 2);
}

#[test]
fn spline_uneven_knots_is_approximated_within_tolerance() {
    let ctrl = [
        ("0", "0"),
        ("10", "20"),
        ("20", "0"),
        ("30", "20"),
        ("40", "0"),
        ("50", "10"),
    ];
    let d = read_groups(&spline_groups(
        "3",
        &["0", "0", "0", "0", "0.1", "0.8", "1", "1", "1", "1"],
        &ctrl,
        &[],
        &[],
    ));
    let Geom::Spline(sp) = &d.items[0].geom else {
        panic!()
    };
    let tol = 1e-3;
    let r = spline_repr(sp, tol);
    let Quality::Approximated(dev) = r.quality else {
        panic!("{:?}", r.quality)
    };
    assert!(dev <= tol, "{dev}");
    assert!(r.interpolate);
    // Check independently: the sketch's curve through r.points stays on the original.
    let cand = gc_sketch::curve::spline_curve(&r.points, r.degree, true).unwrap();
    for k in 0..=200 {
        let q = sp.point(k as f64 / 200.0);
        assert!(dist(q, cand.point(cand.closest(q))) < 2.0 * tol);
    }
    let imp = convert(&d);
    assert_eq!(imp.approximated.splines, 1);
    assert!(imp
        .warnings
        .iter()
        .any(|w| w.contains("cannot be held exactly")));
}

#[test]
fn rational_spline_circle_is_approximated() {
    // A rational quadratic half circle (radius 10): two quarter arcs.
    let h = FRAC_1_SQRT_2.to_string();
    let d = read_groups(&spline_groups(
        "2",
        &["0", "0", "0", "0.5", "0.5", "1", "1", "1"],
        &[
            ("10", "0"),
            ("10", "10"),
            ("0", "10"),
            ("-10", "10"),
            ("-10", "0"),
        ],
        &["1", &h, "1", &h, "1"],
        &[],
    ));
    let imp = convert(&d);
    assert_eq!(imp.approximated.splines, 1);
    assert!(imp.approximated.max_deviation_mm <= imp.join_tolerance_mm);
    let g = &imp.layers[0].geometry;
    let Entity::Spline {
        points,
        interpolate,
        ..
    } = &g.entities[0]
    else {
        panic!()
    };
    assert!(*interpolate);
    let p = |id: &String| {
        g.points
            .iter()
            .find(|p| &p.id == id)
            .map(|p| [p.x, p.y])
            .unwrap()
    };
    for id in points {
        assert!(((dist(p(id), [0.0, 0.0])) - 10.0).abs() < 1e-9);
    }
}

#[test]
fn spline_fit_points_only() {
    let d = read_groups(&spline_groups(
        "3",
        &[],
        &[],
        &[],
        &[("0", "0"), ("5", "5"), ("10", "0"), ("15", "5")],
    ));
    let imp = convert(&d);
    let Entity::Spline {
        points,
        interpolate,
        ..
    } = &imp.layers[0].geometry.entities[0]
    else {
        panic!()
    };
    assert!(*interpolate && points.len() == 4);
    assert_eq!(imp.approximated.splines, 1);
    assert!(imp.warnings.iter().any(|w| w.contains("fit points")));
}

#[test]
fn bad_spline_knots_are_skipped_with_a_warning() {
    let d = read_ok(&file(
        None,
        &[
            (0, "SPLINE"),
            (71, "3"),
            (40, "0"),
            (40, "1"),
            (10, "0"),
            (20, "0"),
            (10, "1"),
            (20, "1"),
            (10, "2"),
            (20, "0"),
            (10, "3"),
            (20, "1"),
            (0, "LINE"),
            (10, "0"),
            (20, "0"),
            (11, "1"),
            (21, "0"),
        ],
    ));
    assert_eq!(d.skipped["SPLINE (invalid)"], 1);
    assert!(d.warnings.iter().any(|w| w.contains("knot vector")));
}

#[test]
fn degenerate_rational_spline_with_coincident_control_points_terminates() {
    // Coincident control points with varying weights (rational) previously
    // triggered an unbounded `per_span *= 2` OOM loop because dedup collapsed
    // all samples to 1 point and `pts.len() > 600` never became true.
    let d = read_groups(&spline_groups(
        "3",
        &["0", "0", "0", "0", "1", "1", "1", "1"],
        &[("5", "5"), ("5", "5"), ("5", "5"), ("5", "5")],
        &["1", "2", "3", "1"],
        &[],
    ));
    let Geom::Spline(sp) = &d.items[0].geom else {
        panic!("expected spline")
    };
    let r = spline_repr(sp, 1e-3);
    assert!(r.points.len() < 2);
    let imp = convert(&d);
    assert!(imp.layers.is_empty() || imp.layers[0].geometry.entities.is_empty());
}

#[test]
fn insunits_inches_scale_to_mm() {
    let d = read_ok(&file(
        Some(1),
        &[
            (0, "LINE"),
            (10, "1"),
            (20, "0"),
            (11, "2"),
            (21, "0.5"),
            (0, "CIRCLE"),
            (10, "0"),
            (20, "0"),
            (40, "0.25"),
        ],
    ));
    assert_eq!(d.unit.name, "in");
    assert_eq!(d.unit.mm, 25.4);
    assert_eq!(
        d.items[0].geom,
        Geom::Line {
            a: [25.4, 0.0],
            b: [50.8, 12.7]
        }
    );
    assert_eq!(
        d.items[1].geom,
        Geom::Circle {
            c: [0.0, 0.0],
            r: 6.35
        }
    );
    let imp = convert(&d);
    assert_eq!((imp.unit, imp.scale_to_mm), ("in", 25.4));
    let b = imp.bbox.unwrap();
    assert!(near(b.min, [-6.35, -6.35]) && near(b.max, [50.8, 12.7]));
}

#[test]
fn other_units_and_override() {
    for (code, mm) in [
        (2, 304.8),
        (5, 10.0),
        (6, 1000.0),
        (9, 0.0254),
        (13, 0.001),
        (14, 100.0),
    ] {
        let d = read_ok(&file(Some(code), LINE));
        assert_eq!(d.unit.mm, mm, "code {code}");
        assert_eq!(
            d.items[0].geom,
            Geom::Line {
                a: [mm, 2.0 * mm],
                b: [4.0 * mm, 6.0 * mm]
            }
        );
    }
    let d = read(
        file(Some(4), LINE).as_bytes(),
        "x.dxf",
        &ReadOptions {
            unit: Unit::from_name("cm"),
        },
    )
    .unwrap();
    assert_eq!((d.unit.name, d.unit_source), ("cm", UnitSource::Override));
    assert_eq!(
        d.items[0].geom,
        Geom::Line {
            a: [10.0, 20.0],
            b: [40.0, 60.0]
        }
    );
}

#[test]
fn unitless_assumes_mm_and_says_so() {
    let d = read_ok(&file(Some(0), LINE));
    assert_eq!((d.unit.name, d.unit_source), ("mm", UnitSource::Assumed));
    assert!(
        d.warnings[0].contains("millimetres assumed"),
        "{:?}",
        d.warnings
    );
    let d = read_ok(&file(None, LINE));
    assert_eq!(d.unit_source, UnitSource::Assumed);
}

#[test]
fn crlf_leading_whitespace_and_no_header() {
    let text = "  0\r\nSECTION\r\n  2\r\nENTITIES\r\n  0\r\nLINE\r\n  8\r\n  0\r\n 10\r\n0.0\r\n 20\r\n0.0\r\n 11\r\n 3.5 \r\n 21\r\n0\r\n0\r\nENDSEC\r\n0\r\nEOF\r\n";
    let d = read_ok(text);
    assert_eq!(
        d.items[0].geom,
        Geom::Line {
            a: [0.0, 0.0],
            b: [3.5, 0.0]
        }
    );
    // Without the trailing EOF, or ENDSEC, and with comments.
    let d = read_ok("999\ncomment\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n1\n20\n1\n11\n2\n21\n2\n");
    assert_eq!(d.items.len(), 1);
    // A UTF-8 byte order mark.
    let d = read_ok(&format!("\u{feff}{}", file(Some(4), LINE)));
    assert_eq!(d.items.len(), 1);
}

#[test]
fn block_references_refuse_the_import() {
    let mut ents: Vec<(i32, &str)> = LINE.to_vec();
    for _ in 0..12 {
        ents.extend([(0, "INSERT"), (8, "0"), (2, "BOLT"), (10, "0"), (20, "0")]);
    }
    ents.extend([(0, "INSERT"), (2, "NUT"), (10, "0"), (20, "0")]);
    let e = read("drawing.dxf".as_bytes(), "x", &ReadOptions::default()).unwrap_err();
    assert!(matches!(e, DxfError::NotDxf { .. }));
    let e = read(
        file(Some(4), &ents).as_bytes(),
        "drawing.dxf",
        &ReadOptions::default(),
    )
    .unwrap_err();
    assert_eq!(e.to_string(), "drawing.dxf places 13 block references (INSERT of BOLT, NUT); explode the blocks in your CAD tool and export again. Nothing was imported.");
    // Blocks placed in paper space (a title block) do not stop the import.
    let d = read_ok(&file(
        Some(4),
        &[
            LINE,
            &[
                (0, "INSERT"),
                (67, "1"),
                (2, "TITLE"),
                (0, "TEXT"),
                (67, "1"),
                (1, "Sheet 1"),
            ],
        ]
        .concat(),
    ));
    assert_eq!(d.skipped["(paper space)"], 2);
    assert!(d
        .warnings
        .iter()
        .any(|w| w.contains("2 paper-space entities")));
}

#[test]
fn binary_dxf_is_refused() {
    let mut b = b"AutoCAD Binary DXF\r\n\x1a\x00".to_vec();
    b.extend([0u8, 0, 1, 2, 3]);
    let e = read(&b, "plate.dxf", &ReadOptions::default()).unwrap_err();
    assert_eq!(
        e,
        DxfError::BinaryDxf {
            file: "plate.dxf".into()
        }
    );
    assert!(e.to_string().starts_with("plate.dxf is a binary DXF."));
}

#[test]
fn dwg_is_refused_by_signature() {
    let mut b = b"AC1032".to_vec();
    b.extend([0u8, 0, 0, 0, 0, 0x1f, 0x8b, 0xff, 0x00, 0x42]);
    // The name says DXF: the content decides.
    let e = read(&b, "bracket.dxf", &ReadOptions::default()).unwrap_err();
    assert_eq!(
        e.to_string(),
        "bracket.dxf is a DWG drawing (AC1032, AutoCAD 2018 format). Thrivima imports DXF, not DWG: open it in the CAD tool it came from, export it as DXF (ASCII), and import that file."
    );
    let e = read(b"AC1015\x00\x00junk", "old.dwg", &ReadOptions::default()).unwrap_err();
    assert!(
        matches!(e, DxfError::Dwg { ref version, release: "AutoCAD 2000", .. } if version == "AC1015")
    );
}

#[test]
fn unsupported_entities_are_counted() {
    let d = read_ok(&file(
        Some(4),
        &[
            LINE,
            &[
                (0, "TEXT"),
                (1, "hello"),
                (0, "MTEXT"),
                (1, "x"),
                (0, "DIMENSION"),
                (0, "DIMENSION"),
                (0, "HATCH"),
                (0, "POINT"),
                (10, "1"),
                (20, "1"),
                (0, "3DFACE"),
                (0, "SOLID"),
                (0, "3DSOLID"),
            ],
        ]
        .concat(),
    ));
    assert_eq!(d.items.len(), 1);
    for (k, n) in [
        ("TEXT", 1),
        ("MTEXT", 1),
        ("DIMENSION", 2),
        ("HATCH", 1),
        ("POINT", 1),
        ("3DFACE", 1),
        ("SOLID", 1),
        ("3DSOLID", 1),
    ] {
        assert_eq!(d.skipped.get(k), Some(&n), "{k}");
    }
    assert!(
        d.warnings.iter().any(|w| w
            .starts_with("Not imported (no sketch equivalent): 1 3DFACE, 1 3DSOLID, 2 DIMENSION")),
        "{:?}",
        d.warnings
    );
}

#[test]
fn nothing_to_import() {
    let e = read(
        file(Some(4), &[(0, "TEXT"), (1, "a"), (0, "POINT")]).as_bytes(),
        "notes.dxf",
        &ReadOptions::default(),
    )
    .unwrap_err();
    assert_eq!(e.to_string(), "notes.dxf has no lines, arcs, circles, polylines, ellipses or splines in model space to import (skipped: 1 POINT, 1 TEXT)");
    let e = read(
        b"0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n",
        "h.dxf",
        &ReadOptions::default(),
    )
    .unwrap_err();
    assert_eq!(
        e,
        DxfError::NoEntities {
            file: "h.dxf".into()
        }
    );
    let e = read(b"\n\n", "e.dxf", &ReadOptions::default()).unwrap_err();
    assert_eq!(
        e,
        DxfError::Empty {
            file: "e.dxf".into()
        }
    );
    let e = read(
        file(Some(4), &[(0, "LINE"), (10, "abc")]).as_bytes(),
        "m.dxf",
        &ReadOptions::default(),
    )
    .unwrap_err();
    assert!(matches!(e, DxfError::Malformed { .. }), "{e}");
}

#[test]
fn mirrored_extrusion() {
    let n = [(210, "0"), (220, "0"), (230, "-1")];
    let d = read_ok(&file(
        Some(4),
        &[
            &[(0, "CIRCLE"), (10, "5"), (20, "1"), (40, "2")][..],
            &n,
            &[
                (0, "ARC"),
                (10, "2"),
                (20, "1"),
                (40, "1"),
                (50, "0"),
                (51, "90"),
            ],
            &n,
            &[
                (0, "LWPOLYLINE"),
                (90, "2"),
                (70, "0"),
                (10, "1"),
                (20, "0"),
                (42, "0.41421356237309503"),
                (10, "0"),
                (20, "1"),
            ],
            &n,
        ]
        .concat(),
    ));
    assert_eq!(
        d.items[0].geom,
        Geom::Circle {
            c: [-5.0, 1.0],
            r: 2.0
        }
    );
    let Geom::Arc { c, r, a0, a1 } = d.items[1].geom else {
        panic!()
    };
    assert!(near(c, [-2.0, 1.0]));
    let ends = [polar(c, r, a0), polar(c, r, a1)];
    assert!(
        near(ends[0], [-2.0, 2.0]) && near(ends[1], [-3.0, 1.0]),
        "{ends:?}"
    );
    // OCS quarter circle (1,0) → (0,1) about the origin, mirrored: (−1,0) and (0,1), still about the origin.
    let Geom::Arc { c, r, a0, a1 } = d.items[2].geom else {
        panic!()
    };
    assert!(
        near(c, [0.0, 0.0])
            && near(polar(c, r, a0), [0.0, 1.0])
            && near(polar(c, r, a1), [-1.0, 0.0])
    );
}

#[test]
fn tilted_extrusion_is_skipped_and_counted() {
    let d = read_ok(&file(
        None,
        &[
            LINE,
            &[
                (0, "CIRCLE"),
                (10, "0"),
                (20, "0"),
                (40, "1"),
                (210, "1"),
                (220, "0"),
                (230, "0"),
            ],
        ]
        .concat(),
    ));
    assert_eq!(d.skipped["CIRCLE (not parallel to XY)"], 1);
    assert!(
        d.warnings
            .iter()
            .any(|w| w.contains("1 CIRCLE is not in a plane parallel to XY")),
        "{:?}",
        d.warnings
    );
}

#[test]
fn elevated_and_non_flat_are_flattened_with_warnings() {
    let d = read_ok(&file(
        None,
        &[
            (0, "LINE"),
            (10, "0"),
            (20, "0"),
            (30, "5"),
            (11, "1"),
            (21, "0"),
            (31, "5"),
            (0, "LINE"),
            (10, "0"),
            (20, "0"),
            (30, "0"),
            (11, "1"),
            (21, "1"),
            (31, "3"),
        ],
    ));
    assert_eq!(d.items.len(), 2);
    assert!(d
        .warnings
        .iter()
        .any(|w| w.contains("1 entity is at a Z other than 0")));
    assert!(d
        .warnings
        .iter()
        .any(|w| w.contains("1 entity is not flat")));
}

#[test]
fn near_ends_share_a_point_and_duplicates_go() {
    // A triangle whose corners miss by 1e-4 mm, and one edge drawn twice.
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "LINE"),
            (10, "0"),
            (20, "0"),
            (11, "10"),
            (21, "0"),
            (0, "LINE"),
            (10, "10.0001"),
            (20, "0"),
            (11, "0"),
            (21, "10"),
            (0, "LINE"),
            (10, "0"),
            (20, "10.0001"),
            (11, "0.0001"),
            (21, "0"),
            (0, "LINE"),
            (10, "10"),
            (20, "0"),
            (11, "0"),
            (21, "0"),
        ],
    ));
    let imp = convert(&d);
    let l = &imp.layers[0];
    assert_eq!(
        (l.geometry.points.len(), l.entities, l.open_ends),
        (3, 3, 0)
    );
    assert!(imp.warnings.iter().any(|w| w.contains("1 duplicate curve")));
}

#[test]
fn single_mode_joins_across_layers() {
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "LINE"),
            (8, "A"),
            (10, "0"),
            (20, "0"),
            (11, "1"),
            (21, "0"),
            (0, "LINE"),
            (8, "B"),
            (10, "1"),
            (20, "0"),
            (11, "1"),
            (21, "1"),
        ],
    ));
    let imp = convert(&d);
    assert_eq!(imp.layers.len(), 2);
    let parts = sketches(&d, &imp, LayerMode::Single);
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].geometry.points.len(), 3);
    assert_eq!(parts[0].layers, vec!["A".to_string(), "B".to_string()]);
    assert_eq!(sketches(&d, &imp, LayerMode::PerLayer).len(), 2);
}

#[test]
fn only_the_chosen_layers_come_in() {
    use crate::sketches_of;
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "LINE"),
            (8, "OUTLINE"),
            (10, "0"),
            (20, "0"),
            (11, "1"),
            (21, "0"),
            (0, "LINE"),
            (8, "DIMS"),
            (10, "5"),
            (20, "5"),
            (11, "6"),
            (21, "5"),
        ],
    ));
    let imp = convert(&d);
    let keep = vec!["OUTLINE".to_string()];
    let one = sketches_of(&d, &imp, LayerMode::Single, Some(&keep));
    assert_eq!(one.len(), 1);
    assert_eq!(one[0].layers, keep);
    assert_eq!(one[0].geometry.points.len(), 2);
    let per = sketches_of(&d, &imp, LayerMode::PerLayer, Some(&keep));
    assert_eq!(
        per.iter().map(|p| p.layers.clone()).collect::<Vec<_>>(),
        vec![keep.clone()]
    );
    assert!(sketches_of(&d, &imp, LayerMode::Single, Some(&["NONE".to_string()])).is_empty());
    assert_eq!(sketches_of(&d, &imp, LayerMode::PerLayer, None).len(), 2);
}

#[test]
fn plan_is_one_undoable_batch_with_a_folder() {
    use gc_core::{model::Tab, Document, Op, PartStudio, TabKind};
    let mut doc = Document::new("d1", "Doc");
    let tab = Tab {
        id: "t1".into(),
        name: "Component 1".into(),
        order: "V".into(),
        kind: TabKind::PartStudio(PartStudio::default()),
    };
    gc_core::apply(&mut doc, &Op::CreateTab { tab }).unwrap();
    let d = read_ok(&file(
        Some(4),
        &[
            (0, "LINE"),
            (8, "CUT"),
            (10, "0"),
            (20, "0"),
            (11, "1"),
            (21, "0"),
            (0, "CIRCLE"),
            (8, "ENGRAVE"),
            (10, "5"),
            (20, "5"),
            (40, "1"),
        ],
    ));
    let imp = convert(&d);
    let before = doc.clone();
    let TabKind::PartStudio(ps) = &doc.tabs["t1"].kind else {
        panic!()
    };
    let mut n = 0;
    let p = plan::plan(
        ps,
        "t1",
        "plane:front",
        "panel.dxf",
        LayerMode::PerLayer,
        sketches(&d, &imp, LayerMode::PerLayer),
        &mut || {
            n += 1;
            format!("f{n}")
        },
    );
    assert_eq!(
        p.sketches
            .iter()
            .map(|s| s.name.as_str())
            .collect::<Vec<_>>(),
        ["panel · CUT", "panel · ENGRAVE"]
    );
    assert_eq!(p.folder.as_ref().unwrap().name, "panel");
    let Op::Batch { ops } = &p.op else { panic!() };
    assert_eq!(ops.len(), 3);
    let inverse = gc_core::apply(&mut doc, &p.op).unwrap();
    let TabKind::PartStudio(ps) = &doc.tabs["t1"].kind else {
        panic!()
    };
    assert_eq!(ps.features.len(), 2);
    assert_eq!(
        ps.features["f1"].params["plane"],
        gc_core::ParamValue::Refs(vec!["plane:front".into()])
    );
    let folders = ps.feature_folders();
    assert_eq!(
        folders.values().next().unwrap().members,
        vec!["f1".to_string(), "f2".to_string()]
    );
    // The geometry parses back as a sketch.
    let gc_core::ParamValue::Json(g) = &ps.features["f2"].params["geometry"] else {
        panic!()
    };
    let sk: gc_sketch::Sketch = serde_json::from_value(g.clone()).unwrap();
    assert!(matches!(sk.entities[0], Entity::Circle { r, .. } if r == 1.0));
    // A second import goes after the first, with fresh ids.
    let mut m = 0;
    let p2 = plan::plan(
        ps,
        "t1",
        "plane:top",
        "panel.dxf",
        LayerMode::Single,
        sketches(&d, &imp, LayerMode::Single),
        &mut || {
            m += 1;
            format!("f{m}")
        },
    );
    assert!(p2.folder.is_none() && p2.sketches[0].name == "panel" && p2.sketches[0].id == "f3");
    let Op::Batch { ops } = &p2.op else { panic!() };
    let Op::AddFeature { feature, .. } = &ops[0] else {
        panic!()
    };
    assert!(feature.order > ps.features["f2"].order);
    gc_core::apply(&mut doc, &inverse).unwrap();
    assert_eq!(doc, before);
}

#[test]
fn plane_refs() {
    assert_eq!(plan::plane_ref("Top").as_deref(), Some("plane:top"));
    assert_eq!(plan::plane_ref("front").as_deref(), Some("plane:front"));
    assert_eq!(plan::plane_ref("plane:fp1").as_deref(), Some("plane:fp1"));
    assert_eq!(plan::plane_ref("sideways"), None);
    assert_eq!(plan::file_stem("dir/sub/Bracket v2.DXF"), "Bracket v2");
}

#[test]
fn full_arc_angles_make_a_circle() {
    let d = read_ok(&file(
        None,
        &[
            (0, "ARC"),
            (10, "0"),
            (20, "0"),
            (40, "3"),
            (50, "30"),
            (51, "30"),
        ],
    ));
    assert_eq!(
        d.items[0].geom,
        Geom::Circle {
            c: [0.0, 0.0],
            r: 3.0
        }
    );
}
