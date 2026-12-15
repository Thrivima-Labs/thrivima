//! Round trip through our own DXF writer (the Drawing tab's export,
//! gc-drawing, R12): every line, polyline, arc and circle comes back where
//! it was drawn, and text and filled shapes are counted as skipped.
//!
//! The writer prints three decimals, so the source geometry sits on a
//! 0.001 mm grid with whole-degree arc angles: then the only error left is
//! the reader's own, which must stay under 1e-6 mm.

use gc_drawing::{to_dxf, Anchor, DisplayList, Item, LineStyle};
use gc_dxf::geom::{dist, polar};
use gc_dxf::{convert, read, Geom, ReadOptions};
use gc_sketch::Entity;

type P2 = [f64; 2];

fn arc_end(c: P2, r: f64, deg: f64) -> P2 {
    [
        c[0] + r * deg.to_radians().cos(),
        c[1] + r * deg.to_radians().sin(),
    ]
}

#[test]
fn drawing_export_round_trips_within_a_nanometre() {
    let lines: &[(P2, P2, LineStyle)] = &[
        ([0.0, 0.0], [120.5, 0.0], LineStyle::Visible),
        ([120.5, 0.0], [120.5, 80.25], LineStyle::Visible),
        ([-12.345, 7.891], [33.333, -44.444], LineStyle::Hidden),
        ([1000.001, 999.999], [-0.001, 0.002], LineStyle::Center),
    ];
    let circles: &[(P2, f64, LineStyle)] = &[
        ([60.0, 40.0], 12.5, LineStyle::Visible),
        ([-7.125, 3.5], 0.75, LineStyle::Thin),
    ];
    // (centre, radius, start°, end°): counter-clockwise; one wraps through 0°.
    let arcs: &[(P2, f64, f64, f64)] = &[
        ([10.0, 10.0], 5.0, 0.0, 90.0),
        ([50.5, -20.25], 17.125, 300.0, 60.0),
        ([0.0, 0.0], 3.0, 135.0, 315.0),
    ];
    let poly: Vec<P2> = vec![
        [200.0, 0.0],
        [260.0, 0.0],
        [260.0, 40.5],
        [230.25, 55.125],
        [200.0, 40.5],
    ];

    let mut dl = DisplayList::default();
    for (a, b, style) in lines {
        dl.push(Item::Line {
            a: *a,
            b: *b,
            style: *style,
        });
    }
    for (c, r, style) in circles {
        dl.push(Item::Circle {
            center: *c,
            radius: *r,
            style: *style,
        });
    }
    for (c, r, s, e) in arcs {
        dl.push(Item::Arc {
            center: *c,
            radius: *r,
            start: *s,
            end: *e,
            style: LineStyle::Visible,
        });
    }
    dl.push(Item::Polyline {
        pts: poly.clone(),
        closed: true,
        style: LineStyle::Phantom,
    });
    dl.push(Item::Text {
        pos: [5.0, 5.0],
        height: 3.5,
        rotation: 0.0,
        anchor: Anchor::BottomLeft,
        text: "Ø20".into(),
        style: LineStyle::Dimension,
    });
    dl.push(Item::FilledPolygon {
        pts: vec![[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]],
        style: LineStyle::Dimension,
    });

    let text = to_dxf(&dl);
    // The end-to-end acceptance run imports this same file through the server and MCP.
    if let Ok(out) = std::env::var("GC_DXF_ROUNDTRIP_OUT") {
        std::fs::write(out, &text).unwrap();
    }
    let d = read(text.as_bytes(), "sheet.dxf", &ReadOptions::default()).expect("our own DXF reads");

    assert_eq!(d.counts.get("LINE"), Some(&lines.len()));
    assert_eq!(d.counts.get("CIRCLE"), Some(&circles.len()));
    assert_eq!(d.counts.get("ARC"), Some(&arcs.len()));
    assert_eq!(d.counts.get("POLYLINE"), Some(&1));
    assert_eq!(d.skipped.get("TEXT"), Some(&1));
    assert_eq!(d.skipped.get("SOLID"), Some(&1));
    // R12 has no $INSUNITS: the writer means mm, and the reader assumes it and says so.
    assert_eq!(d.unit.name, "mm");
    assert!(d.warnings.iter().any(|w| w.contains("millimetres assumed")));

    let max_err = std::cell::Cell::new(0.0f64);
    let check = |a: P2, b: P2| {
        let e = dist(a, b);
        max_err.set(max_err.get().max(e));
        e
    };
    let mut it = d.items.iter().map(|i| &i.geom);
    for (a, b, _) in lines {
        let Some(Geom::Line { a: pa, b: pb }) = it.next() else {
            panic!("line expected")
        };
        assert!(check(*a, *pa) < 1e-6 && check(*b, *pb) < 1e-6);
    }
    for (c, r, _) in circles {
        let Some(Geom::Circle { c: pc, r: pr }) = it.next() else {
            panic!("circle expected")
        };
        assert!(check(*c, *pc) < 1e-6 && (r - pr).abs() < 1e-6);
        max_err.set(max_err.get().max((r - pr).abs()));
    }
    for (c, r, s, e) in arcs {
        let Some(Geom::Arc {
            c: pc,
            r: pr,
            a0,
            a1,
        }) = it.next()
        else {
            panic!("arc expected")
        };
        assert!(check(*c, *pc) < 1e-6 && (r - pr).abs() < 1e-6);
        assert!(
            check(arc_end(*c, *r, *s), polar(*pc, *pr, *a0)) < 1e-6,
            "arc start"
        );
        assert!(
            check(arc_end(*c, *r, *e), polar(*pc, *pr, *a1)) < 1e-6,
            "arc end"
        );
        // Same sweep, so the same side of the circle.
        let sweep = (e - s).rem_euclid(360.0);
        assert!(((a1 - a0).to_degrees() - sweep).abs() < 1e-9);
    }
    for k in 0..poly.len() {
        let Some(Geom::Line { a, b }) = it.next() else {
            panic!("polyline segment expected")
        };
        assert!(check(poly[k], *a) < 1e-6 && check(poly[(k + 1) % poly.len()], *b) < 1e-6);
    }
    assert!(it.next().is_none());

    // The sketch keeps the same coordinates, and the closed polyline is a closed profile.
    let imp = convert(&d);
    let visible = imp
        .layers
        .iter()
        .find(|l| l.name == "VISIBLE")
        .expect("VISIBLE layer");
    let g = &visible.geometry;
    let at = |id: &str| {
        g.points
            .iter()
            .find(|p| p.id == id)
            .map(|p| [p.x, p.y])
            .unwrap()
    };
    for e in &g.entities {
        if let Entity::Arc {
            center, start, end, ..
        } = e
        {
            let c = at(center);
            let src = arcs
                .iter()
                .find(|(sc, ..)| dist(*sc, c) < 1e-6)
                .expect("source arc");
            assert!(check(at(start), arc_end(src.0, src.1, src.2)) < 1e-6);
            assert!(check(at(end), arc_end(src.0, src.1, src.3)) < 1e-6);
        }
    }
    let outline = imp
        .layers
        .iter()
        .find(|l| l.name == "PHANTOM")
        .expect("PHANTOM layer");
    assert!(outline
        .geometry
        .points
        .iter()
        .any(|p| dist([p.x, p.y], [230.25, 55.125]) < 1e-12));
    assert_eq!(
        (
            outline.dxf_entities,
            outline.entities,
            outline.open_ends,
            outline.geometry.points.len()
        ),
        (1, 5, 0, 5)
    );
    let max_err = max_err.get();
    eprintln!("round trip: largest error {max_err:e} mm");
    assert!(max_err < 1e-6, "{max_err}");
}

#[test]
fn off_grid_values_lose_only_the_writers_rounding() {
    // The writer's three decimals are the only loss: within half a micrometre.
    let (a, b) = ([1.0 / 3.0, 2.0 / 7.0], [100.0 / 9.0, -5.0 / 11.0]);
    let dl = DisplayList {
        items: vec![Item::Line {
            a,
            b,
            style: LineStyle::Visible,
        }],
        ..Default::default()
    };
    let d = read(to_dxf(&dl).as_bytes(), "x.dxf", &ReadOptions::default()).unwrap();
    let Geom::Line { a: pa, b: pb } = d.items[0].geom else {
        panic!()
    };
    assert!(
        dist(a, pa) <= 5e-4 * std::f64::consts::SQRT_2 + 1e-12
            && dist(b, pb) <= 5e-4 * std::f64::consts::SQRT_2 + 1e-12
    );
}

#[test]
fn closed_fit_point_spline_without_repeated_start_imports_closed() {
    // Group 70 = 1 (closed flag) with 4 distinct fit points (start point not repeated).
    let dxf = "\
0\nSECTION\n2\nENTITIES\n\
0\nSPLINE\n8\n0\n70\n1\n71\n3\n72\n0\n73\n0\n74\n4\n\
11\n0\n21\n0\n\
11\n10\n21\n0\n\
11\n10\n21\n10\n\
11\n0\n21\n10\n\
0\nENDSEC\n0\nEOF\n";
    let drawing = read(dxf.as_bytes(), "closed.dxf", &ReadOptions::default()).unwrap();
    let imported = convert(&drawing);
    assert_eq!(imported.layers.len(), 1);
    let layer = &imported.layers[0];
    assert_eq!(layer.open_ends, 0, "closed spline must have zero open ends");
    assert_eq!(layer.geometry.entities.len(), 1);
    match &layer.geometry.entities[0] {
        Entity::Spline { points, .. } => {
            assert_eq!(
                points.first(),
                points.last(),
                "first and last point IDs must match"
            );
            assert_eq!(points.len(), 5);
        }
        other => panic!("expected Spline, got {other:?}"),
    }
}
