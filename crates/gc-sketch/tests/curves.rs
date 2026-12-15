//! New entities and constraints: point–line and line–line distance, equal
//! angles, ellipses, elliptical arcs and splines. Each checks convergence,
//! the degrees of freedom left, redundancy where it matters, and the regions
//! the curves bound.

use gc_sketch::regions::{regions, Seg};
use gc_sketch::{drag, solve, Constraint, Entity, Point, Sketch, SolveOptions, Status};
use std::f64::consts::PI;

fn pt(id: &str, x: f64, y: f64) -> Point {
    Point {
        id: id.into(),
        x,
        y,
        fixed: false,
    }
}
fn fixed(id: &str, x: f64, y: f64) -> Point {
    Point {
        fixed: true,
        ..pt(id, x, y)
    }
}
fn ln(id: &str, a: &str, b: &str) -> Entity {
    Entity::Line {
        id: id.into(),
        p1: a.into(),
        p2: b.into(),
    }
}
fn get(s: &Sketch, id: &str) -> [f64; 2] {
    let p = s.points.iter().find(|p| p.id == id).unwrap();
    [p.x, p.y]
}
fn fix(p: &str, x: f64, y: f64) -> Constraint {
    Constraint::Fix { p: p.into(), x, y }
}
fn ellipse(id: &str, c: &str, m: &str, ratio: f64) -> Entity {
    Entity::Ellipse {
        id: id.into(),
        center: c.into(),
        major: m.into(),
        ratio,
        minor: None,
    }
}
fn ratio_of(s: &Sketch, id: &str) -> f64 {
    match s.entities.iter().find(|e| e.id() == id).unwrap() {
        Entity::Ellipse { ratio, .. } | Entity::EllipticalArc { ratio, .. } => *ratio,
        _ => panic!("not an ellipse"),
    }
}
fn dist_to_line(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let d = [b[0] - a[0], b[1] - a[1]];
    ((d[0] * (p[1] - a[1]) - d[1] * (p[0] - a[0])) / d[0].hypot(d[1])).abs()
}
fn opts() -> SolveOptions {
    SolveOptions::default()
}

// ---------------------------------------------------------------- distances

#[test]
fn point_to_slanted_line_distance() {
    let s = Sketch {
        points: vec![
            fixed("a", 0.0, 0.0),
            fixed("b", 30.0, 20.0),
            pt("p", 3.0, 12.0),
        ],
        entities: vec![ln("l", "a", "b")],
        constraints: vec![Constraint::PointLineDistance {
            p: "p".into(),
            line: "l".into(),
            d: 7.5,
        }],
    };
    let r = solve(&s, opts()).unwrap();
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    // The point keeps one freedom: it slides along the parallel at 7.5.
    assert_eq!(r.dof, 1);
    let p = get(&r.sketch, "p");
    assert!((dist_to_line(p, [0.0, 0.0], [30.0, 20.0]) - 7.5).abs() < 1e-9);
    // It stays on the side it started on.
    assert!(30.0 * (p[1]) - 20.0 * p[0] > 0.0);
}

#[test]
fn parallel_slanted_lines_distance() {
    // Two slanted lines kept parallel, 12 apart.
    let s = Sketch {
        points: vec![
            fixed("a", 0.0, 0.0),
            fixed("b", 40.0, 30.0),
            pt("c", -5.0, 9.0),
            pt("d", 35.0, 41.0),
        ],
        entities: vec![ln("l1", "a", "b"), ln("l2", "c", "d")],
        constraints: vec![
            Constraint::Parallel {
                a: "l1".into(),
                b: "l2".into(),
            },
            Constraint::LineDistance {
                a: "l1".into(),
                b: "l2".into(),
                d: 12.0,
            },
            Constraint::Length {
                line: "l2".into(),
                d: 50.0,
            },
        ],
    };
    let r = solve(&s, opts()).unwrap();
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    // l2 can still slide along its own direction.
    assert_eq!(r.dof, 1);
    let (c, d) = (get(&r.sketch, "c"), get(&r.sketch, "d"));
    for p in [c, d] {
        assert!(
            (dist_to_line(p, [0.0, 0.0], [40.0, 30.0]) - 12.0).abs() < 1e-8,
            "{p:?}"
        );
    }
}

#[test]
fn equal_angle_drives_a_chain() {
    // Three spokes from a fixed hub: the second angle follows the first.
    let s = Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            fixed("a", 10.0, 0.0),
            pt("b", 7.0, 8.0),
            pt("c", -3.0, 9.0),
        ],
        entities: vec![ln("s0", "o", "a"), ln("s1", "o", "b"), ln("s2", "o", "c")],
        constraints: vec![
            Constraint::Angle {
                a: "s0".into(),
                b: "s1".into(),
                deg: 50.0,
            },
            Constraint::EqualAngle {
                a: "s1".into(),
                b: "s2".into(),
                c: "s0".into(),
                d: "s1".into(),
            },
        ],
    };
    let r = solve(&s, opts()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    let ang = |p: [f64; 2]| p[1].atan2(p[0]).to_degrees();
    assert!((ang(get(&r.sketch, "b")) - 50.0).abs() < 1e-6);
    assert!((ang(get(&r.sketch, "c")) - 100.0).abs() < 1e-6);
    // Lengths of the two free spokes are free: 2 DOF.
    assert_eq!(r.dof, 2);
}

// ---------------------------------------------------------------- ellipse

fn base_ellipse() -> Sketch {
    Sketch {
        points: vec![pt("c", 1.0, 2.0), pt("m", 18.0, 5.0)],
        entities: vec![ellipse("e", "c", "m", 0.4)],
        constraints: vec![],
    }
}

#[test]
fn free_ellipse_has_five_dof_and_is_fully_defined_by_five_constraints() {
    let r = solve(&base_ellipse(), opts()).unwrap();
    assert_eq!(r.dof, 5);
    let mut s = base_ellipse();
    s.constraints = vec![
        fix("c", 0.0, 0.0),
        Constraint::VDistance {
            a: "c".into(),
            b: "m".into(),
            d: 0.0,
        },
        Constraint::MajorRadius {
            ellipse: "e".into(),
            r: 20.0,
        },
        Constraint::MinorRadius {
            ellipse: "e".into(),
            r: 8.0,
        },
    ];
    let r = solve(&s, opts()).unwrap();
    assert_eq!(r.status, Status::FullyConstrained, "{r:?}");
    let m = get(&r.sketch, "m");
    assert!((m[0] - 20.0).abs() < 1e-8 && m[1].abs() < 1e-8, "{m:?}");
    assert!((ratio_of(&r.sketch, "e") - 0.4).abs() < 1e-9);
    // A sixth dimension that agrees reads as redundant.
    s.constraints.push(Constraint::Distance {
        a: "c".into(),
        b: "m".into(),
        d: 20.0,
    });
    assert_eq!(solve(&s, opts()).unwrap().status, Status::Redundant);
}

#[test]
fn point_on_ellipse_and_minor_axis_point() {
    let mut s = base_ellipse();
    s.points.push(pt("q", 5.0, 9.0));
    s.points.push(pt("n", 0.0, 6.0));
    s.entities[0] = Entity::Ellipse {
        id: "e".into(),
        center: "c".into(),
        major: "m".into(),
        ratio: 0.4,
        minor: Some("n".into()),
    };
    s.constraints = vec![
        fix("c", 0.0, 0.0),
        fix("m", 20.0, 0.0),
        Constraint::PointOnCurve {
            p: "q".into(),
            curve: "e".into(),
        },
        // Drive the ellipse by its minor point.
        Constraint::Distance {
            a: "c".into(),
            b: "n".into(),
            d: 6.0,
        },
    ];
    let r = solve(&s, opts()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    let q = get(&r.sketch, "q");
    let k = ratio_of(&r.sketch, "e");
    assert!((k - 0.3).abs() < 1e-8, "{k}");
    assert!(((q[0] / 20.0).powi(2) + (q[1] / 6.0).powi(2) - 1.0).abs() < 1e-8);
    let n = get(&r.sketch, "n");
    assert!(n[0].abs() < 1e-8 && (n[1] - 6.0).abs() < 1e-8, "{n:?}");
    // q slides on the curve: 1 DOF.
    assert_eq!(r.dof, 1);
}

#[test]
fn line_tangent_to_ellipse() {
    let mut s = base_ellipse();
    s.points.extend([pt("a", -30.0, 14.0), pt("b", 30.0, 12.0)]);
    s.entities.push(ln("l", "a", "b"));
    s.constraints = vec![
        fix("c", 0.0, 0.0),
        fix("m", 20.0, 0.0),
        Constraint::MinorRadius {
            ellipse: "e".into(),
            r: 10.0,
        },
        Constraint::Horizontal { line: "l".into() },
        Constraint::Tangent {
            a: "l".into(),
            b: "e".into(),
        },
    ];
    let r = solve(&s, opts()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    let a = get(&r.sketch, "a");
    assert!((a[1] - 10.0).abs() < 1e-7, "{a:?}");
    // Slanted: the tangent line's distance equals the support function.
    let mut s2 = s.clone();
    s2.constraints[3] = Constraint::Angle {
        a: "l".into(),
        b: "l".into(),
        deg: 0.0,
    };
    s2.constraints.push(fix("a", -30.0, 25.0));
    let r = solve(&s2, opts()).unwrap();
    assert!(r.max_residual < 1e-8, "{r:?}");
    let (a, b) = (get(&r.sketch, "a"), get(&r.sketch, "b"));
    // Brute force: the line's closest approach to the ellipse is zero.
    let mut best = f64::MAX;
    for k in 0..20000 {
        let t = k as f64 / 20000.0 * 2.0 * PI;
        best = best.min(dist_to_line([20.0 * t.cos(), 10.0 * t.sin()], a, b));
    }
    assert!(best < 1e-5, "{best}");
}

#[test]
fn elliptical_arc_dof_and_tangent_line_at_shared_end() {
    let s = Sketch {
        points: vec![
            pt("c", 0.0, 0.0),
            pt("m", 20.0, 0.0),
            pt("s", 20.0, 0.0),
            pt("e", 0.0, 10.0),
            pt("x", 25.0, -12.0),
        ],
        entities: vec![
            Entity::EllipticalArc {
                id: "ea".into(),
                center: "c".into(),
                major: "m".into(),
                ratio: 0.5,
                start: "s".into(),
                end: "e".into(),
            },
            ln("l", "x", "s"),
        ],
        constraints: vec![],
    };
    let r = solve(&s, opts()).unwrap();
    // Ellipse 5 + two ends sliding on it 2 + the line's free end 2.
    assert_eq!(r.dof, 9, "{r:?}");
    let mut s = s;
    s.constraints = vec![
        fix("c", 0.0, 0.0),
        fix("m", 20.0, 0.0),
        Constraint::MinorRadius {
            ellipse: "ea".into(),
            r: 10.0,
        },
        Constraint::Tangent {
            a: "l".into(),
            b: "ea".into(),
        },
    ];
    let r = solve(&s, opts()).unwrap();
    assert_ne!(r.status, Status::Redundant, "{r:?}");
    assert!(r.max_residual < 1e-9, "{r:?}");
    // Arc start slides, arc end slides, line end: 3 DOF minus the tangency.
    assert_eq!(r.dof, 3, "{r:?}");
    let (x, st) = (get(&r.sketch, "x"), get(&r.sketch, "s"));
    // At the start (on the ellipse) the line runs along the ellipse's tangent.
    let t = (st[1] / 10.0).atan2(st[0] / 20.0);
    let tan = [-20.0 * t.sin(), 10.0 * t.cos()];
    let d = [x[0] - st[0], x[1] - st[1]];
    assert!(
        (tan[0] * d[1] - tan[1] * d[0]).abs() / (d[0].hypot(d[1]) * tan[0].hypot(tan[1])) < 1e-8
    );
}

// ---------------------------------------------------------------- spline

fn spline(id: &str, pts: &[&str], interpolate: bool) -> Entity {
    Entity::Spline {
        id: id.into(),
        points: pts.iter().map(|p| p.to_string()).collect(),
        degree: 3,
        interpolate,
    }
}

#[test]
fn spline_dof_point_on_spline_and_end_tangent() {
    for interpolate in [false, true] {
        let s = Sketch {
            points: vec![
                pt("p0", 0.0, 0.0),
                pt("p1", 10.0, 12.0),
                pt("p2", 25.0, 8.0),
                pt("p3", 40.0, 0.0),
                pt("q", 20.0, 9.0),
                pt("x", 55.0, -5.0),
            ],
            entities: vec![
                spline("sp", &["p0", "p1", "p2", "p3"], interpolate),
                ln("l", "p3", "x"),
            ],
            constraints: vec![],
        };
        let r = solve(&s, opts()).unwrap();
        assert_eq!(r.dof, 12, "{interpolate}");
        let mut s = s;
        s.constraints = vec![
            Constraint::PointOnCurve {
                p: "q".into(),
                curve: "sp".into(),
            },
            Constraint::Tangent {
                a: "sp".into(),
                b: "l".into(),
            },
            Constraint::Horizontal { line: "l".into() },
        ];
        let r = solve(&s, opts()).unwrap();
        assert!(r.max_residual < 1e-9, "{interpolate}: {r:?}");
        assert_ne!(r.status, Status::Redundant, "{interpolate}: {r:?}");
        // 12 + 1 (q's place on the curve) − 2 (on curve) − 1 (tangent) − 1 (horizontal).
        assert_eq!(r.dof, 9, "{interpolate}: {r:?}");
        let ps: Vec<[f64; 2]> = ["p0", "p1", "p2", "p3"]
            .iter()
            .map(|p| get(&r.sketch, p))
            .collect();
        let bs = gc_sketch::curve::spline_curve(&ps, 3, interpolate).unwrap();
        let q = get(&r.sketch, "q");
        let on = bs.point(bs.closest(q));
        assert!((on[0] - q[0]).hypot(on[1] - q[1]) < 1e-8, "{interpolate}");
        let d = bs.deriv(1.0);
        assert!(d[1].abs() / d[0].hypot(d[1]) < 1e-8, "end tangent {d:?}");
    }
}

#[test]
fn spline_drag_converges() {
    let s = Sketch {
        points: vec![
            fixed("p0", 0.0, 0.0),
            pt("p1", 10.0, 12.0),
            pt("p2", 25.0, 8.0),
            fixed("p3", 40.0, 0.0),
            pt("q", 20.0, 9.0),
        ],
        entities: vec![spline("sp", &["p0", "p1", "p2", "p3"], true)],
        constraints: vec![Constraint::PointOnCurve {
            p: "q".into(),
            curve: "sp".into(),
        }],
    };
    let r = drag(&s, "p1", 12.0, 20.0, true).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    let p1 = get(&r.sketch, "p1");
    assert!((p1[0] - 12.0).abs() < 1e-9 && (p1[1] - 20.0).abs() < 1e-9);
}

// ---------------------------------------------------------------- regions

fn rect(s: &mut Sketch, pre: &str, x0: f64, y0: f64, x1: f64, y1: f64) {
    let ids = ["a", "b", "c", "d"].map(|k| format!("{pre}{k}"));
    s.points.extend([
        pt(&ids[0], x0, y0),
        pt(&ids[1], x1, y0),
        pt(&ids[2], x1, y1),
        pt(&ids[3], x0, y1),
    ]);
    for i in 0..4 {
        s.entities
            .push(ln(&format!("{pre}l{i}"), &ids[i], &ids[(i + 1) % 4]));
    }
}

#[test]
fn ellipse_region_and_hole() {
    let mut s = Sketch::default();
    rect(&mut s, "r", -30.0, -20.0, 30.0, 20.0);
    s.points.extend([pt("c", 0.0, 0.0), pt("m", 0.0, 15.0)]);
    // Major axis vertical: 15 up, minor 15 × 0.5 = 7.5 across.
    s.entities.push(ellipse("e", "c", "m", 0.5));
    let rs = regions(&s, &[]);
    assert_eq!(rs.len(), 2, "{rs:#?}");
    let ell = PI * 15.0 * 7.5;
    assert!((rs[0].area - (2400.0 - ell)).abs() < 1e-6, "{}", rs[0].area);
    assert_eq!(rs[0].holes.len(), 1);
    assert!((rs[1].area - ell).abs() < 1e-6, "{}", rs[1].area);
    assert!(rs[1]
        .outer
        .segs
        .iter()
        .all(|g| matches!(g, Seg::Ellipse { .. })));
}

#[test]
fn half_ellipse_closed_by_a_line() {
    // The upper half of x²/20² + y²/10² = 1, from (20, 0) round to (-20, 0), and the diameter.
    let s = Sketch {
        points: vec![
            pt("c", 0.0, 0.0),
            pt("m", 20.0, 0.0),
            pt("s", 20.0, 0.0),
            pt("e", -20.0, 0.0),
        ],
        entities: vec![
            Entity::EllipticalArc {
                id: "ea".into(),
                center: "c".into(),
                major: "m".into(),
                ratio: 0.5,
                start: "s".into(),
                end: "e".into(),
            },
            ln("d", "e", "s"),
        ],
        constraints: vec![],
    };
    let rs = regions(&s, &[]);
    assert_eq!(rs.len(), 1, "{rs:#?}");
    assert!((rs[0].area - PI * 100.0).abs() < 1e-6, "{}", rs[0].area);
}

#[test]
fn line_crossing_an_ellipse_splits_it() {
    let mut s = Sketch::default();
    s.points.extend([
        pt("c", 0.0, 0.0),
        pt("m", 20.0, 0.0),
        pt("a", 5.0, -30.0),
        pt("b", 5.0, 30.0),
    ]);
    s.entities.push(ellipse("e", "c", "m", 0.5));
    s.entities.push(ln("l", "a", "b"));
    let rs = regions(&s, &[]);
    assert_eq!(
        rs.len(),
        2,
        "{:?}",
        rs.iter().map(|r| r.area).collect::<Vec<_>>()
    );
    let total: f64 = rs.iter().map(|r| r.area).sum();
    assert!((total - PI * 200.0).abs() < 1e-6, "{total}");
    // The piece right of x = 5: ab(θ − sinθcosθ) with cosθ = 5/20.
    let th = (5.0f64 / 20.0).acos();
    let right = 20.0 * 10.0 * (th - th.sin() * th.cos());
    assert!(rs.iter().any(|r| (r.area - right).abs() < 1e-6), "{right}");
}

#[test]
fn spline_closed_by_a_line_and_crossing_a_rectangle() {
    // A control-point spline over a base line: area = exact polygon integral.
    let mut s = Sketch {
        points: vec![
            pt("p0", 0.0, 0.0),
            pt("p1", 10.0, 30.0),
            pt("p2", 30.0, 30.0),
            pt("p3", 40.0, 0.0),
        ],
        entities: vec![
            spline("sp", &["p0", "p1", "p2", "p3"], false),
            ln("base", "p3", "p0"),
        ],
        constraints: vec![],
    };
    let rs = regions(&s, &[]);
    assert_eq!(rs.len(), 1, "{rs:#?}");
    // Bezier area under P0..P3 with P0, P3 on the axis: 3/20·(…) by Green; check numerically.
    let bs = gc_sketch::curve::spline_curve(
        &[[0.0, 0.0], [10.0, 30.0], [30.0, 30.0], [40.0, 0.0]],
        3,
        false,
    )
    .unwrap();
    let n = 200_000;
    let mut num = 0.0;
    for k in 0..n {
        let (a, b) = (
            bs.point(k as f64 / n as f64),
            bs.point((k + 1) as f64 / n as f64),
        );
        num += (b[0] - a[0]) * (a[1] + b[1]) / 2.0;
    }
    assert!(
        (rs[0].area - num.abs()).abs() < 1e-4,
        "{} vs {num}",
        rs[0].area
    );
    // A rectangle across the top of the hump splits it in two and adds one region.
    rect(&mut s, "r", 15.0, 10.0, 25.0, 40.0);
    let rs = regions(&s, &[]);
    assert_eq!(
        rs.len(),
        3,
        "{:?}",
        rs.iter().map(|r| r.area).collect::<Vec<_>>()
    );
}

#[test]
fn closed_interpolated_spline_is_a_region() {
    // A spline that comes back to its first point bounds a region on its own.
    let s = Sketch {
        points: vec![
            pt("p0", 0.0, 0.0),
            pt("p1", 20.0, -5.0),
            pt("p2", 25.0, 15.0),
            pt("p3", 5.0, 20.0),
        ],
        entities: vec![spline("sp", &["p0", "p1", "p2", "p3", "p0"], true)],
        constraints: vec![],
    };
    let rs = regions(&s, &[]);
    assert_eq!(rs.len(), 1, "{rs:#?}");
    let bs = gc_sketch::curve::spline_curve(
        &[
            [0.0, 0.0],
            [20.0, -5.0],
            [25.0, 15.0],
            [5.0, 20.0],
            [0.0, 0.0],
        ],
        3,
        true,
    )
    .unwrap();
    let n = 200_000;
    let mut num = 0.0;
    for k in 0..n {
        let (a, b) = (
            bs.point(k as f64 / n as f64),
            bs.point((k + 1) as f64 / n as f64),
        );
        num += (a[0] * b[1] - b[0] * a[1]) / 2.0;
    }
    assert!((rs[0].area - num).abs() < 1e-4, "{} vs {num}", rs[0].area);
    assert!(rs[0].outer.signed_area() > 0.0);
}

#[test]
fn old_sketches_solve_as_before() {
    // A JSON sketch with only the original entity kinds parses and solves.
    let json = r#"{"points":[{"id":"a","x":0,"y":0},{"id":"b","x":10,"y":0.4},{"id":"c","x":5,"y":5}],
        "entities":[{"type":"line","id":"l","p1":"a","p2":"b"},{"type":"circle","id":"k","center":"c","r":2},
                    {"type":"arc","id":"ar","center":"c","start":"a","end":"b"}],
        "constraints":[{"type":"horizontal","line":"l"},{"type":"tangent","a":"l","b":"k"},{"type":"fix","p":"a","x":0,"y":0}]}"#;
    let s: Sketch = serde_json::from_str(json).unwrap();
    let r = solve(&s, opts()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    // New fields stay out of old entities' JSON.
    let out = serde_json::to_string(&r.sketch).unwrap();
    assert!(!out.contains("minor") && !out.contains("degree"), "{out}");
}
