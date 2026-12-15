//! Tangencies keep their side through big dimension changes (F6, R6): two
//! circles stay internally or externally tangent as drawn, and the smooth
//! joint between a line or arc and an elliptical arc or a spline does not
//! turn into a cusp.

use gc_sketch::curve::{ellipse_deriv, ellipse_param, spline_curve};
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
fn ln(id: &str, a: &str, b: &str) -> Entity {
    Entity::Line {
        id: id.into(),
        p1: a.into(),
        p2: b.into(),
    }
}
fn arc(id: &str, c: &str, s: &str, e: &str) -> Entity {
    Entity::Arc {
        id: id.into(),
        center: c.into(),
        start: s.into(),
        end: e.into(),
    }
}
fn circle(id: &str, c: &str, r: f64) -> Entity {
    Entity::Circle {
        id: id.into(),
        center: c.into(),
        r,
    }
}
fn get(s: &Sketch, id: &str) -> [f64; 2] {
    let p = s.points.iter().find(|p| p.id == id).unwrap();
    [p.x, p.y]
}
fn radius(s: &Sketch, id: &str) -> f64 {
    match s.entities.iter().find(|e| e.id() == id).unwrap() {
        Entity::Circle { r, .. } => *r,
        Entity::Arc { center, start, .. } => dist(get(s, center), get(s, start)),
        _ => panic!("{id} is not round"),
    }
}
fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}
fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}
fn unit(a: [f64; 2]) -> [f64; 2] {
    let n = a[0].hypot(a[1]);
    [a[0] / n, a[1] / n]
}
fn tangent(a: &str, b: &str) -> Constraint {
    Constraint::Tangent {
        a: a.into(),
        b: b.into(),
    }
}
fn horizontal(l: &str) -> Constraint {
    Constraint::Horizontal { line: l.into() }
}
fn length(l: &str, d: f64) -> Constraint {
    Constraint::Length { line: l.into(), d }
}
fn rad(c: &str, r: f64) -> Constraint {
    Constraint::Radius {
        circle: c.into(),
        r,
    }
}
fn solved(s: &Sketch) -> Sketch {
    let r = solve(s, SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-8, "not solved: {r:?}");
    assert_ne!(r.status, Status::Conflicting);
    r.sketch
}
/// `s` with the last constraint's value replaced (a dimension edited).
fn edited(s: &Sketch, last: Constraint) -> Sketch {
    let mut s = s.clone();
    s.constraints.pop();
    s.constraints.push(last);
    s
}

// ------------------------------------------------------------ circle–circle

/// A small circle drawn inside a big one, touching it, then made tangent:
/// it stays inside (internal or external tangency is taken from the
/// drawing), and stays inside when the big circle's radius is set
/// ten times larger.
#[test]
fn circle_inside_circle_stays_internally_tangent() {
    let s = Sketch {
        points: vec![fixed("o", 0.0, 0.0), pt("c", 38.0, 3.0)],
        entities: vec![circle("big", "o", 50.0), circle("small", "c", 10.0)],
        constraints: vec![
            tangent("big", "small"),
            rad("small", 10.0),
            rad("big", 50.0),
        ],
    };
    let r = solved(&s);
    let d = dist(get(&r, "c"), [0.0, 0.0]);
    assert!((d - 40.0).abs() < 1e-6, "not inside: centre distance {d}");
    let r = solved(&edited(&r, rad("big", 500.0)));
    let d = dist(get(&r, "c"), [0.0, 0.0]);
    assert!((d - 490.0).abs() < 1e-6, "not inside: centre distance {d}");
    assert!(radius(&r, "small") > 0.0 && radius(&r, "big") > 0.0);
}

/// Two circles side by side stay externally tangent when one is made forty
/// times larger.
#[test]
fn circles_side_by_side_stay_externally_tangent() {
    let s = Sketch {
        points: vec![fixed("o", 0.0, 0.0), pt("c", 16.0, 1.0)],
        entities: vec![circle("a", "o", 10.0), circle("b", "c", 5.0)],
        constraints: vec![tangent("a", "b"), rad("a", 10.0), rad("b", 5.0)],
    };
    let r = solved(&s);
    assert!((dist(get(&r, "c"), [0.0, 0.0]) - 15.0).abs() < 1e-6);
    let r = solved(&edited(&r, rad("b", 200.0)));
    let d = dist(get(&r, "c"), [0.0, 0.0]);
    assert!((d - 210.0).abs() < 1e-6, "not outside: centre distance {d}");
}

/// A circle with a free radius, tangent to a fixed one and held on a line
/// that crosses it: moving the line far keeps the circle outside (its
/// radius grows) rather than flipping its radius negative, which reads as
/// an internal tangency.
#[test]
fn free_radius_circle_keeps_external_side() {
    let s = Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            pt("c", 20.0, 0.0),
            fixed("q", 0.0, 0.0),
            pt("e", 30.0, 0.0),
        ],
        entities: vec![
            circle("a", "o", 10.0),
            circle("b", "c", 10.0),
            ln("axis", "q", "c"),
            ln("reach", "q", "e"),
        ],
        constraints: vec![
            tangent("a", "b"),
            rad("a", 10.0),
            horizontal("axis"),
            horizontal("reach"),
            Constraint::PointOnCircle {
                p: "e".into(),
                circle: "b".into(),
            },
            length("reach", 30.0),
        ],
    };
    let r = solved(&s);
    let r = solved(&edited(&r, length("reach", 300.0)));
    let (c, rb) = (get(&r, "c"), radius(&r, "b"));
    assert!(rb > 0.0, "radius went negative: {rb}");
    assert!(
        (dist(c, [0.0, 0.0]) - (10.0 + rb)).abs() < 1e-6,
        "not externally tangent: {c:?} r {rb}"
    );
}

/// Two arcs that meet at a point and turn the same way (a C, as the tangent
/// arc tool draws one arc after another) are internally tangent there. The
/// stored constraint is a plain Tangent, which the server solves as is: it
/// must keep the C rather than force an S.
#[test]
fn arcs_meeting_in_a_c_stay_internally_tangent() {
    let s = Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            pt("a0", 10.0, 0.0),
            pt("p", 0.0, 10.0),
            pt("cb", 0.0, 5.0),
            pt("b1", -5.0, 5.0),
        ],
        entities: vec![arc("A", "o", "a0", "p"), arc("B", "cb", "p", "b1")],
        constraints: vec![tangent("A", "B"), rad("A", 10.0), rad("B", 5.0)],
    };
    let r = solved(&s);
    let same_side = |r: &Sketch| {
        dot(
            sub(get(r, "o"), get(r, "p")),
            sub(get(r, "cb"), get(r, "p")),
        )
    };
    assert!(same_side(&r) > 0.0, "flipped to an S: {:?}", r.points);
    let r = solved(&edited(&r, rad("B", 3.0)));
    assert!(same_side(&r) > 0.0, "flipped to an S: {:?}", r.points);
    assert!((dist(get(&r, "cb"), get(&r, "o")) - 7.0).abs() < 1e-6);
}

// ------------------------------------------------------------ ellipse joints

/// Direction an elliptical arc leaves its start (counter-clockwise).
fn ell_start_dir(s: &Sketch, id: &str) -> [f64; 2] {
    let Some(Entity::EllipticalArc {
        center,
        major,
        ratio,
        start,
        ..
    }) = s.entities.iter().find(|e| e.id() == id)
    else {
        panic!("{id} is not an elliptical arc")
    };
    let c = get(s, center);
    let m = sub(get(s, major), c);
    unit(ellipse_deriv(
        m,
        *ratio,
        ellipse_param(c, m, *ratio, get(s, start)),
    ))
}

/// A line with an elliptical arc tangent off its end (the arc carries on
/// forward and turns left), the line set ten times longer: still smooth.
#[test]
fn line_then_elliptical_arc_after_big_length_change() {
    // Centre (20, 10), major (15, 0), ratio 2/3: the bottom is (20, 0),
    // leaving it counter-clockwise goes +x.
    let t1: f64 = 0.4;
    let s = Sketch {
        points: vec![
            fixed("p0", 0.0, 0.0),
            pt("p1", 20.0, 0.0),
            pt("ec", 20.0, 10.0),
            pt("em", 35.0, 10.0),
            pt("p2", 20.0 + 15.0 * t1.cos(), 10.0 + 10.0 * t1.sin()),
        ],
        entities: vec![
            ln("l", "p0", "p1"),
            Entity::EllipticalArc {
                id: "e".into(),
                center: "ec".into(),
                major: "em".into(),
                ratio: 2.0 / 3.0,
                start: "p1".into(),
                end: "p2".into(),
            },
        ],
        constraints: vec![
            horizontal("l"),
            tangent("l", "e"),
            Constraint::MajorRadius {
                ellipse: "e".into(),
                r: 15.0,
            },
            Constraint::MinorRadius {
                ellipse: "e".into(),
                r: 10.0,
            },
            length("l", 20.0),
        ],
    };
    let r = solved(&s);
    assert!(ell_start_dir(&r, "e")[0] > 0.99);
    for len in [200.0, 2.0] {
        let r = solved(&edited(&r, length("l", len)));
        let d = ell_start_dir(&r, "e");
        assert!(
            d[0] > 0.99,
            "{len}: cusp at the line, leaves {d:?}: {:?}",
            r.points
        );
        assert!((get(&r, "p1")[0] - len).abs() < 1e-6);
    }
}

/// An ellipse tangent to a line away from any end keeps its centre on the
/// side of the line it was drawn on when the line turns and the ellipse is
/// made fifteen times larger.
#[test]
fn ellipse_tangent_to_line_keeps_its_side() {
    let (rot, cy) = (0.6f64, 12.0);
    let s = Sketch {
        points: vec![
            fixed("p0", 0.0, 0.0),
            pt("p1", 100.0, 0.0),
            pt("ec", 50.0, cy),
            pt("em", 50.0 + 20.0 * rot.cos(), cy + 20.0 * rot.sin()),
            fixed("r0", 0.0, -10.0),
            fixed("r1", 10.0, -10.0),
        ],
        entities: vec![
            ln("l", "p0", "p1"),
            ln("ref", "r0", "r1"),
            Entity::Ellipse {
                id: "e".into(),
                center: "ec".into(),
                major: "em".into(),
                ratio: 0.5,
                minor: None,
            },
        ],
        constraints: vec![tangent("l", "e")],
    };
    let sized = |s: &Sketch, major: f64, minor: f64, deg: f64| {
        let mut s = s.clone();
        s.constraints.truncate(1);
        s.constraints.extend([
            Constraint::MajorRadius {
                ellipse: "e".into(),
                r: major,
            },
            Constraint::MinorRadius {
                ellipse: "e".into(),
                r: minor,
            },
            Constraint::Angle {
                a: "ref".into(),
                b: "l".into(),
                deg,
            },
        ]);
        s
    };
    let side = |r: &Sketch| {
        let p0 = get(r, "p0");
        cross(sub(get(r, "p1"), p0), sub(get(r, "ec"), p0))
    };
    let r = solved(&sized(&s, 20.0, 10.0, 0.0));
    assert!(side(&r) > 0.0);
    for deg in [60.0, -90.0] {
        let r = solved(&sized(&r, 300.0, 150.0, deg));
        assert!(
            side(&r) > 0.0,
            "{deg}°: centre crossed the line: {:?}",
            r.points
        );
    }
}

// ------------------------------------------------------------ spline joints

/// Direction a spline leaves its first point.
fn spline_start_dir(s: &Sketch, id: &str) -> [f64; 2] {
    let Some(Entity::Spline {
        points,
        degree,
        interpolate,
        ..
    }) = s.entities.iter().find(|e| e.id() == id)
    else {
        panic!("{id} is not a spline")
    };
    let pts: Vec<[f64; 2]> = points.iter().map(|p| get(s, p)).collect();
    unit(
        spline_curve(&pts, *degree, *interpolate)
            .unwrap()
            .deriv(0.0),
    )
}

/// A spline through three points, tangent to a line at the line's end, its
/// far end fixed: the line turned nearly round (and shortened) keeps the
/// joint smooth (the spline still leaves straight on from the line, not
/// back over it).
///
/// Not covered: a line made so long that its end passes the spline's next
/// point. Following the change, the solver moves that point sideways rather
/// than ahead, so no step keeps the joint smooth; the plain solve's cusp is
/// what is left, as before.
#[test]
fn line_then_spline_after_big_angle_change() {
    let s = Sketch {
        points: vec![
            fixed("p0", 0.0, 0.0),
            pt("p1", 20.0, 0.0),
            pt("s1", 40.0, 5.0),
            fixed("s2", 100.0, 30.0),
            fixed("r0", 0.0, -10.0),
            fixed("r1", 10.0, -10.0),
        ],
        entities: vec![
            ln("l", "p0", "p1"),
            ln("ref", "r0", "r1"),
            Entity::Spline {
                id: "sp".into(),
                points: vec!["p1".into(), "s1".into(), "s2".into()],
                degree: 3,
                interpolate: true,
            },
        ],
        constraints: vec![
            tangent("l", "sp"),
            length("l", 20.0),
            Constraint::Angle {
                a: "ref".into(),
                b: "l".into(),
                deg: 0.0,
            },
        ],
    };
    let r = solved(&s);
    assert!(spline_start_dir(&r, "sp")[0] > 0.99);
    for (deg, len) in [(179.0, 20.0), (-170.0, 20.0), (150.0, 2.0), (-120.0, 2.0)] {
        let mut s = r.clone();
        s.constraints.truncate(1);
        s.constraints.push(length("l", len));
        s.constraints.push(Constraint::Angle {
            a: "ref".into(),
            b: "l".into(),
            deg,
        });
        let r = solved(&s);
        let along = unit(sub(get(&r, "p1"), get(&r, "p0")));
        let k = dot(along, spline_start_dir(&r, "sp"));
        assert!(k > 0.99, "{deg}°: cusp at the line ({k}): {:?}", r.points);
    }
}

/// An arc followed by a spline tangent to it at their shared point: the
/// arc's radius set ten times larger keeps the joint smooth.
#[test]
fn arc_then_spline_after_big_radius_change() {
    let s = Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            pt("a0", 10.0, 0.0),
            pt("p", 0.0, 10.0),
            pt("s1", -10.0, 12.0),
            fixed("s2", -300.0, 40.0),
        ],
        entities: vec![
            arc("A", "o", "a0", "p"),
            Entity::Spline {
                id: "sp".into(),
                points: vec!["p".into(), "s1".into(), "s2".into()],
                degree: 3,
                interpolate: true,
            },
        ],
        constraints: vec![tangent("A", "sp"), rad("A", 10.0)],
    };
    let r = solved(&s);
    let smooth = |r: &Sketch| {
        // The arc arrives at p going counter-clockwise; the spline leaves on.
        let p = get(r, "p");
        let along = unit([-(p[1] - 0.0), p[0] - 0.0]);
        dot(along, spline_start_dir(r, "sp"))
    };
    assert!(smooth(&r) > 0.99);
    let r = solved(&edited(&r, rad("A", 100.0)));
    let k = smooth(&r);
    assert!(k > 0.99, "cusp at the arc ({k}): {:?}", r.points);
}
