//! Curvature continuity (G2, and G3 with `g3`) where a spline meets another
//! curve: convergence, the residual, the curvature actually reached on the
//! solved geometry, and the degrees of freedom each one removes.

use gc_sketch::curve::{curvature, spline_curve, BSpline};
use gc_sketch::{solve, Constraint, Entity, Point, Sketch, SolveOptions, Status};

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
fn get(s: &Sketch, id: &str) -> [f64; 2] {
    let p = s.points.iter().find(|p| p.id == id).unwrap();
    [p.x, p.y]
}
fn spline(id: &str, pts: &[&str]) -> Entity {
    Entity::Spline {
        id: id.into(),
        points: pts.iter().map(|s| s.to_string()).collect(),
        degree: 3,
        interpolate: true,
    }
}
fn curve_of(s: &Sketch, id: &str) -> BSpline {
    let Some(Entity::Spline {
        points,
        degree,
        interpolate,
        ..
    }) = s.entities.iter().find(|e| e.id() == id)
    else {
        panic!("no spline {id}");
    };
    let pts: Vec<[f64; 2]> = points.iter().map(|p| get(s, p)).collect();
    spline_curve(&pts, *degree, *interpolate).unwrap()
}
/// (unit tangent, signed curvature, d curvature / ds) at parameter `u`.
fn jet(c: &BSpline, u: f64) -> ([f64; 2], f64, f64) {
    let d = c.derivs(u, 3);
    let s = d[1][0].hypot(d[1][1]);
    let k = curvature(d[1], d[2]);
    let cr = |a: [f64; 2], b: [f64; 2]| a[0] * b[1] - a[1] * b[0];
    let dt = |a: [f64; 2], b: [f64; 2]| a[0] * b[0] + a[1] * b[1];
    let dk = (cr(d[1], d[3]) / s.powi(3) - 3.0 * cr(d[1], d[2]) * dt(d[1], d[2]) / s.powi(5)) / s;
    ([d[1][0] / s, d[1][1] / s], k, dk)
}
fn g2(a: &str, b: &str) -> Constraint {
    Constraint::Curvature {
        a: a.into(),
        b: b.into(),
        g3: false,
    }
}

/// A line from (-20, 0) to the origin, fixed, and a spline leaving the origin.
fn line_and_spline() -> Sketch {
    Sketch {
        points: vec![
            fixed("l0", -20.0, 0.0),
            fixed("l1", 0.0, 0.0),
            pt("s0", 0.0, 0.0),
            pt("s1", 10.0, 4.0),
            pt("s2", 20.0, 12.0),
            fixed("s3", 30.0, 25.0),
        ],
        entities: vec![
            Entity::Line {
                id: "l".into(),
                p1: "l0".into(),
                p2: "l1".into(),
            },
            spline("sp", &["s0", "s1", "s2", "s3"]),
        ],
        constraints: vec![Constraint::Coincident {
            a: "s0".into(),
            b: "l1".into(),
        }],
    }
}

#[test]
fn g2_spline_leaves_a_line_straight() {
    let mut s = line_and_spline();
    let before = solve(&s, SolveOptions::default()).unwrap();
    s.constraints.push(g2("sp", "l"));
    let r = solve(&s, SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    assert!(r.unsatisfied.is_empty());
    // Tangency and curvature: two freedoms gone.
    assert_eq!(before.dof - r.dof, 2, "{} -> {}", before.dof, r.dof);
    let c = curve_of(&r.sketch, "sp");
    let (t, k, _) = jet(&c, 0.0);
    assert!(t[1].abs() < 1e-7 && t[0] > 0.0, "tangent {t:?}");
    assert!(k.abs() < 1e-7, "curvature at the joint {k}");
    // Away from the joint it still bends (the fixed end is off the line).
    assert!(jet(&c, 0.6).1.abs() > 1e-3);
}

/// G3 against a line takes the first four poles onto it, so a cubic through
/// points cannot do it without its whole first piece going straight: this
/// uses a degree-4 control polygon, as such joints call for.
#[test]
fn g3_spline_leaves_a_line_with_no_curvature_change() {
    let mut s = line_and_spline();
    s.points.pop();
    s.points.extend([
        pt("s3", 30.0, 18.0),
        pt("s4", 40.0, 25.0),
        fixed("s5", 50.0, 40.0),
    ]);
    s.entities[1] = Entity::Spline {
        id: "sp".into(),
        points: ["s0", "s1", "s2", "s3", "s4", "s5"]
            .map(String::from)
            .to_vec(),
        degree: 4,
        interpolate: false,
    };
    let before = solve(&s, SolveOptions::default()).unwrap();
    s.constraints.push(Constraint::Curvature {
        a: "sp".into(),
        b: "l".into(),
        g3: true,
    });
    let r = solve(&s, SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    assert_eq!(before.dof - r.dof, 3);
    let c = curve_of(&r.sketch, "sp");
    let (t, k, dk) = jet(&c, 0.0);
    assert!(t[1].abs() < 1e-7, "tangent {t:?}");
    assert!(k.abs() < 1e-7, "curvature {k}");
    assert!(dk.abs() < 1e-7, "curvature rate {dk}");
    for p in ["s1", "s2", "s3"] {
        assert!(
            get(&r.sketch, p)[1].abs() < 1e-6,
            "{p} off the line: {:?}",
            r.sketch.points
        );
    }
}

#[test]
fn g2_spline_matches_an_arc_end() {
    // Arc of radius 10 about the origin, counter-clockwise from (10, 0) to
    // (0, 10); the spline carries on from (0, 10) towards -x.
    let s = Sketch {
        points: vec![
            fixed("c", 0.0, 0.0),
            fixed("a0", 10.0, 0.0),
            fixed("a1", 0.0, 10.0),
            pt("s0", 0.0, 10.0),
            pt("s1", -6.0, 9.0),
            pt("s2", -14.0, 6.0),
            fixed("s3", -22.0, 2.0),
        ],
        entities: vec![
            Entity::Arc {
                id: "a".into(),
                center: "c".into(),
                start: "a0".into(),
                end: "a1".into(),
            },
            spline("sp", &["s0", "s1", "s2", "s3"]),
        ],
        constraints: vec![
            Constraint::Coincident {
                a: "s0".into(),
                b: "a1".into(),
            },
            g2("a", "sp"),
        ],
    };
    let r = solve(&s, SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-9, "{r:?}");
    let (t, k, _) = jet(&curve_of(&r.sketch, "sp"), 0.0);
    // Leaving the arc's end the way the arc runs (-x), turning left as it does.
    assert!(t[0] < -0.999999, "tangent {t:?}");
    assert!((k - 0.1).abs() < 1e-7, "curvature {k}");
}

#[test]
fn g2_and_g3_between_two_splines_end_to_end() {
    // Two splines meeting end to end (the second reversed): the joint must
    // read smooth whichever way each runs.
    let mut s = Sketch {
        points: vec![
            fixed("a0", 0.0, 0.0),
            fixed("a1", 10.0, 8.0),
            pt("a2", 20.0, 9.0),
            pt("a3", 30.0, 5.0),
            fixed("b0", 60.0, 20.0),
            pt("b1", 50.0, 2.0),
            pt("b2", 40.0, 0.0),
            pt("b3", 30.0, 5.0),
        ],
        entities: vec![
            spline("sa", &["a0", "a1", "a2", "a3"]),
            spline("sb", &["b0", "b1", "b2", "b3"]),
        ],
        constraints: vec![Constraint::Coincident {
            a: "a3".into(),
            b: "b3".into(),
        }],
    };
    for g3 in [false, true] {
        s.constraints.truncate(1);
        s.constraints.push(Constraint::Curvature {
            a: "sa".into(),
            b: "sb".into(),
            g3,
        });
        let r = solve(&s, SolveOptions::default()).unwrap();
        assert!(r.max_residual < 1e-9, "g3 {g3}: {r:?}");
        let (ta, ka, da) = jet(&curve_of(&r.sketch, "sa"), 1.0);
        let (tb, kb, db) = jet(&curve_of(&r.sketch, "sb"), 1.0);
        // Antiparallel: the second runs back into the joint.
        assert!(ta[0] * tb[0] + ta[1] * tb[1] < -0.999999, "{ta:?} {tb:?}");
        assert!((ka + kb).abs() < 1e-7, "curvatures {ka} {kb}");
        if g3 {
            assert!((da - db).abs() < 1e-7, "rates {da} {db}");
        }
    }
}

#[test]
fn curvature_needs_the_curves_to_meet() {
    let mut s = line_and_spline();
    s.constraints.clear();
    s.constraints.push(g2("sp", "l"));
    assert!(solve(&s, SolveOptions::default()).is_err());
}

#[test]
fn curvature_against_a_fixed_curve_with_too_little_freedom_conflicts() {
    // Only the joint is free on a two-point spline: it is a straight line
    // and cannot take an arc's curvature.
    let s = Sketch {
        points: vec![
            fixed("c", 0.0, 0.0),
            fixed("a0", 10.0, 0.0),
            fixed("a1", 0.0, 10.0),
            fixed("s0", 0.0, 10.0),
            fixed("s1", -10.0, 10.0),
        ],
        entities: vec![
            Entity::Arc {
                id: "a".into(),
                center: "c".into(),
                start: "a0".into(),
                end: "a1".into(),
            },
            spline("sp", &["s0", "s1"]),
        ],
        constraints: vec![
            Constraint::Coincident {
                a: "s0".into(),
                b: "a1".into(),
            },
            g2("a", "sp"),
        ],
    };
    let r = solve(&s, SolveOptions::default()).unwrap();
    assert_eq!(r.status, Status::Conflicting, "{r:?}");
}

#[test]
fn curvature_round_trips_through_json_and_omits_g3_when_off() {
    let c = g2("a", "b");
    let j = serde_json::to_string(&c).unwrap();
    assert_eq!(j, r#"{"type":"curvature","a":"a","b":"b"}"#);
    let back: Constraint = serde_json::from_str(&j).unwrap();
    assert_eq!(back, c);
    let g3: Constraint =
        serde_json::from_str(r#"{"type":"curvature","a":"a","b":"b","g3":true}"#).unwrap();
    assert!(matches!(g3, Constraint::Curvature { g3: true, .. }));
}

#[test]
fn dragging_a_spline_point_keeps_the_joint_curvature_continuous() {
    let mut s = line_and_spline();
    s.constraints.push(g2("sp", "l"));
    let mut cur = solve(&s, SolveOptions::default()).unwrap().sketch;
    for k in 0..10 {
        let d = gc_sketch::drag(&cur, "s2", 20.0 + k as f64, 12.0 + 0.5 * k as f64, false).unwrap();
        assert!(d.max_residual < 1e-8, "step {k}: {}", d.max_residual);
        cur = d.sketch;
        let (t, kk, _) = jet(&curve_of(&cur, "sp"), 0.0);
        assert!(t[1].abs() < 1e-6 && kk.abs() < 1e-6, "step {k}: {t:?} {kk}");
    }
}
