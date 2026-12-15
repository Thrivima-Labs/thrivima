//! Arcs keep their orientation (which way they bulge, the side of their chord
//! the centre is on, smooth joints stay smooth) when a dimension is set far
//! from the drawn size and the solver has to move everything at once (F6).

use gc_sketch::regions::regions;
use gc_sketch::{solve, Constraint, Entity, Point, Sketch, SolveOptions, Status};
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
fn arc(id: &str, c: &str, s: &str, e: &str) -> Entity {
    Entity::Arc {
        id: id.into(),
        center: c.into(),
        start: s.into(),
        end: e.into(),
    }
}
fn get(s: &Sketch, id: &str) -> [f64; 2] {
    let p = s.points.iter().find(|p| p.id == id).unwrap();
    [p.x, p.y]
}
fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}
fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn c(kind: &str, a: &str, b: &str) -> Constraint {
    let (a, b) = (a.to_string(), b.to_string());
    match kind {
        "coincident" => Constraint::Coincident { a, b },
        "equal" => Constraint::Equal { a, b },
        "perpendicular" => Constraint::Perpendicular { a, b },
        "tangent" => Constraint::Tangent { a, b },
        "on_line" => Constraint::PointOnLine { p: a, line: b },
        "on_circle" => Constraint::PointOnCircle { p: a, circle: b },
        _ => unreachable!(),
    }
}
fn horizontal(l: &str) -> Constraint {
    Constraint::Horizontal { line: l.into() }
}
fn vertical(l: &str) -> Constraint {
    Constraint::Vertical { line: l.into() }
}
fn length(l: &str, d: f64) -> Constraint {
    Constraint::Length { line: l.into(), d }
}
fn distance(a: &str, b: &str, d: f64) -> Constraint {
    Constraint::Distance {
        a: a.into(),
        b: b.into(),
        d,
    }
}

/// (centre, start, end) of arc `id`.
fn arc_pts(s: &Sketch, id: &str) -> ([f64; 2], [f64; 2], [f64; 2]) {
    match s.entities.iter().find(|e| e.id() == id).unwrap() {
        Entity::Arc {
            center, start, end, ..
        } => (get(s, center), get(s, start), get(s, end)),
        _ => panic!("{id} is not an arc"),
    }
}
/// Counter-clockwise sweep of an arc, radians in (0, 2π).
fn sweep(s: &Sketch, id: &str) -> f64 {
    let (c, a, b) = arc_pts(s, id);
    let (u, v) = (sub(a, c), sub(b, c));
    let t = cross(u, v).atan2(dot(u, v));
    if t <= 0.0 {
        t + 2.0 * PI
    } else {
        t
    }
}
/// The point halfway along an arc.
fn arc_mid(s: &Sketch, id: &str) -> [f64; 2] {
    let (c, a, _) = arc_pts(s, id);
    let r = sub(a, c);
    let h = sweep(s, id) / 2.0;
    [
        c[0] + r[0] * h.cos() - r[1] * h.sin(),
        c[1] + r[0] * h.sin() + r[1] * h.cos(),
    ]
}
fn solved(s: &Sketch) -> Sketch {
    let r = solve(s, SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-8, "not solved: {r:?}");
    assert_ne!(r.status, Status::Conflicting);
    r.sketch
}
/// Areas of the regions the visible curves bound, largest first.
fn areas(s: &Sketch, construction: &[&str]) -> Vec<f64> {
    let cons: Vec<String> = construction.iter().map(|c| c.to_string()).collect();
    let mut a: Vec<f64> = regions(s, &cons).iter().map(|r| r.area).collect();
    a.sort_by(|x, y| y.total_cmp(x));
    a
}
fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol * b.abs().max(1.0)
}

/// The UI's centre–centre slot (shapes.ts `slot`): caps counter-clockwise
/// round the outside, hidden chords through the centres square to the axis.
fn slot(len: f64, width: f64) -> Sketch {
    let h = width / 2.0;
    Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            pt("c1", 0.0, 0.0),
            pt("c2", len, 0.0),
            pt("a1", 0.0, h),
            pt("b1", 0.0, -h),
            pt("a2", len, h),
            pt("b2", len, -h),
        ],
        entities: vec![
            ln("axis", "c1", "c2"),
            arc("cap1", "c1", "a1", "b1"),
            arc("cap2", "c2", "b2", "a2"),
            ln("side1", "a1", "a2"),
            ln("side2", "b1", "b2"),
            ln("chord1", "b1", "a1"),
            ln("chord2", "b2", "a2"),
        ],
        constraints: vec![
            c("coincident", "c1", "o"),
            horizontal("axis"),
            c("equal", "cap1", "cap2"),
            c("on_line", "c1", "chord1"),
            c("perpendicular", "chord1", "axis"),
            c("on_line", "c2", "chord2"),
            c("perpendicular", "chord2", "axis"),
            distance("b1", "a1", width),
        ],
    }
}
const SLOT_HIDDEN: [&str; 3] = ["axis", "chord1", "chord2"];

/// Both caps bulge away from the slot's middle.
fn assert_slot_caps_out(s: &Sketch) {
    let (c1, c2) = (get(s, "c1"), get(s, "c2"));
    let along = sub(c2, c1);
    assert!(
        dot(sub(arc_mid(s, "cap1"), c1), along) < 0.0,
        "cap1 bulges inward: {:?}",
        s.points
    );
    assert!(
        dot(sub(arc_mid(s, "cap2"), c2), along) > 0.0,
        "cap2 bulges inward: {:?}",
        s.points
    );
}

fn slot_area(len: f64, width: f64) -> f64 {
    len * width + PI * (width / 2.0).powi(2)
}

#[test]
fn slot_side_48_to_200_keeps_caps_outward() {
    let mut s = solved(&slot(48.0, 44.0));
    assert_slot_caps_out(&s);
    s.constraints.push(length("side1", 200.0));
    let r = solve(&s, SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-8, "{r:?}");
    assert_eq!(r.status, Status::FullyConstrained);
    assert_eq!(r.dof, 0);
    assert_slot_caps_out(&r.sketch);
    let a = areas(&r.sketch, &SLOT_HIDDEN);
    assert!(close(a[0], slot_area(200.0, 44.0), 1e-6), "areas {a:?}");
}

#[test]
fn slot_axis_48_to_200_keeps_caps_outward() {
    let mut s = solved(&slot(48.0, 44.0));
    s.constraints.push(length("axis", 200.0));
    let r = solved(&s);
    assert_slot_caps_out(&r);
    let a = areas(&r, &SLOT_HIDDEN);
    assert!(close(a[0], slot_area(200.0, 44.0), 1e-6), "areas {a:?}");
}

#[test]
fn slot_200_to_30_keeps_caps_outward() {
    let mut s = solved(&slot(200.0, 44.0));
    s.constraints.push(length("side1", 30.0));
    let r = solved(&s);
    assert_slot_caps_out(&r);
    let a = areas(&r, &SLOT_HIDDEN);
    assert!(close(a[0], slot_area(30.0, 44.0), 1e-6), "areas {a:?}");
    // And the width the other way: far wider than drawn.
    let mut w = r.clone();
    w.constraints
        .retain(|k| !matches!(k, Constraint::Distance { .. }));
    w.constraints.push(distance("b1", "a1", 300.0));
    let r = solved(&w);
    assert_slot_caps_out(&r);
    let a = areas(&r, &SLOT_HIDDEN);
    assert!(close(a[0], slot_area(30.0, 300.0), 1e-6), "areas {a:?}");
}

/// The overall slot (shapes.ts `overallSlot`): ends on the axis, on the caps.
#[test]
fn overall_slot_10_to_300_keeps_caps_outward() {
    let (l, w) = (30.0, 20.0);
    let h = w / 2.0;
    let s = Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            pt("e1", 0.0, 0.0),
            pt("e2", l, 0.0),
            pt("c1", h, 0.0),
            pt("c2", l - h, 0.0),
            pt("a1", h, h),
            pt("b1", h, -h),
            pt("a2", l - h, h),
            pt("b2", l - h, -h),
        ],
        entities: vec![
            ln("axis", "e1", "e2"),
            arc("cap1", "c1", "a1", "b1"),
            arc("cap2", "c2", "b2", "a2"),
            ln("side1", "a1", "a2"),
            ln("side2", "b1", "b2"),
            ln("chord1", "b1", "a1"),
            ln("chord2", "b2", "a2"),
        ],
        constraints: vec![
            c("coincident", "e1", "o"),
            horizontal("axis"),
            c("on_line", "c1", "axis"),
            c("on_line", "c2", "axis"),
            c("equal", "cap1", "cap2"),
            c("on_line", "c1", "chord1"),
            c("perpendicular", "chord1", "axis"),
            c("on_line", "c2", "chord2"),
            c("perpendicular", "chord2", "axis"),
            c("on_circle", "e1", "cap1"),
            c("on_circle", "e2", "cap2"),
            distance("b1", "a1", w),
            length("axis", 300.0),
        ],
    };
    let r = solved(&s);
    assert_slot_caps_out(&r);
    let a = areas(&r, &SLOT_HIDDEN);
    assert!(close(a[0], slot_area(280.0, 20.0), 1e-6), "areas {a:?}");
    assert!(close(get(&r, "e2")[0], 300.0, 1e-9));
}

/// The arc slot (shapes.ts `arcSlot`) drawn at radius 40, set to 200.
#[test]
fn arc_slot_radius_40_to_200_keeps_every_arc() {
    let (r0, w, sw) = (40.0, 10.0, 60f64.to_radians());
    let h = w / 2.0;
    let at = |rad: f64, ang: f64| (rad * ang.cos(), rad * ang.sin());
    let p = |id: &str, (x, y): (f64, f64)| pt(id, x, y);
    let s = Sketch {
        points: vec![
            fixed("o", 0.0, 0.0),
            p("io", (0.0, 0.0)),
            p("first", at(r0, 0.0)),
            p("last", at(r0, sw)),
            p("of", at(r0 + h, 0.0)),
            p("inf", at(r0 - h, 0.0)),
            p("ol", at(r0 + h, sw)),
            p("inl", at(r0 - h, sw)),
        ],
        entities: vec![
            arc("outer", "io", "of", "ol"),
            arc("inner", "io", "inf", "inl"),
            arc("capF", "first", "inf", "of"),
            arc("capL", "last", "ol", "inl"),
            ln("rf", "io", "first"),
            ln("rl", "io", "last"),
        ],
        constraints: vec![
            c("coincident", "io", "o"),
            c("on_line", "of", "rf"),
            c("on_line", "inf", "rf"),
            c("on_line", "ol", "rl"),
            c("on_line", "inl", "rl"),
            horizontal("rf"),
            Constraint::Angle {
                a: "rf".into(),
                b: "rl".into(),
                deg: 60.0,
            },
            distance("inf", "of", w),
            length("rf", 200.0),
        ],
    };
    let before: Vec<f64> = ["outer", "inner", "capF", "capL"]
        .iter()
        .map(|a| sweep(&s, a))
        .collect();
    let r = solved(&s);
    for (a, b) in ["outer", "inner", "capF", "capL"].iter().zip(&before) {
        let now = sweep(&r, a);
        assert!((now - b).abs() < 1e-4, "{a}: sweep {b} became {now}");
    }
    let a = areas(&r, &["rf", "rl"]);
    let want = sw * 200.0 * w + PI * h * h;
    assert!(close(a[0], want, 1e-6), "areas {a:?}, want {want}");
}

/// A line with a tangent arc off its end (the tangent-arc tool), the line set
/// ten times longer: the joint stays smooth and the arc keeps its quarter turn.
#[test]
fn tangent_arc_after_big_length_change() {
    let s = Sketch {
        points: vec![
            fixed("p0", 0.0, 0.0),
            pt("p1", 20.0, 0.0),
            pt("ac", 20.0, 10.0),
            pt("p2", 30.0, 10.0),
            pt("p3", 30.0, 40.0),
        ],
        entities: vec![
            ln("l", "p0", "p1"),
            arc("a", "ac", "p1", "p2"),
            ln("up", "p2", "p3"),
        ],
        constraints: vec![
            horizontal("l"),
            c("tangent", "l", "a"),
            c("tangent", "up", "a"),
            vertical("up"),
            Constraint::Radius {
                circle: "a".into(),
                r: 10.0,
            },
            length("up", 30.0),
            length("l", 200.0),
        ],
    };
    let r = solved(&s);
    let (c, a, b) = arc_pts(&r, "a");
    // Leaves the line forward (+x) and turns left to go up.
    let t0 = [-(a[1] - c[1]), a[0] - c[0]];
    assert!(t0[0] > 0.0, "cusp at the line: {:?}", r.points);
    let t1 = [-(b[1] - c[1]), b[0] - c[0]];
    assert!(t1[1] > 0.0, "cusp at the upright: {:?}", r.points);
    assert!(
        (sweep(&r, "a") - PI / 2.0).abs() < 1e-4,
        "{}",
        sweep(&r, "a")
    );
    assert!(close(get(&r, "p1")[0], 200.0, 1e-9));
}

/// A rectangle with its top-right corner filleted (r 3), resized from 20×10
/// to 200×100: the fillet stays a quarter turn inside the corner.
fn filleted(w: f64, h: f64) -> Sketch {
    Sketch {
        points: vec![
            fixed("a", 0.0, 0.0),
            pt("b", 20.0, 0.0),
            pt("f1", 20.0, 7.0),
            pt("fc", 17.0, 7.0),
            pt("f2", 17.0, 10.0),
            pt("d", 0.0, 10.0),
        ],
        entities: vec![
            ln("bottom", "a", "b"),
            ln("right", "b", "f1"),
            arc("fillet", "fc", "f1", "f2"),
            ln("top", "f2", "d"),
            ln("left", "d", "a"),
        ],
        constraints: vec![
            horizontal("bottom"),
            vertical("right"),
            horizontal("top"),
            vertical("left"),
            c("tangent", "right", "fillet"),
            c("tangent", "top", "fillet"),
            Constraint::Radius {
                circle: "fillet".into(),
                r: 3.0,
            },
            length("bottom", w),
            length("left", h),
        ],
    }
}

#[test]
fn filleted_corner_after_big_size_change() {
    for (w, h) in [(200.0, 100.0), (2.0e3, 5.0), (6.0, 4.0)] {
        let r = solved(&filleted(w, h));
        let (c, _, _) = arc_pts(&r, "fillet");
        assert!(
            (sweep(&r, "fillet") - PI / 2.0).abs() < 1e-4,
            "{w}×{h}: sweep {}",
            sweep(&r, "fillet")
        );
        assert!(
            c[0] < w && c[1] < h,
            "{w}×{h}: fillet centre outside the corner: {c:?}"
        );
        // Not the region area: a line–arc tangency is only met to about
        // √tolerance at the touching point, so the arc can graze through the
        // line there and split the region (independent of orientation).
        let (f1, f2) = (get(&r, "f1"), get(&r, "f2"));
        assert!(
            close(f1[0], w, 1e-9) && close(f2[1], h, 1e-9),
            "{f1:?} {f2:?}"
        );
        assert!(f1[1] < h && f2[0] < w, "{w}×{h}: {f1:?} {f2:?}");
    }
}

/// An arc whose sweep a dimension legitimately takes past a half turn still
/// gets there: the guard only rejects jumps, not continuous change.
#[test]
fn legitimate_sweep_change_through_half_turn() {
    let s = Sketch {
        points: vec![fixed("c", 0.0, 0.0), pt("s", 10.0, 0.0), pt("e", 0.0, 10.0)],
        entities: vec![
            arc("a", "c", "s", "e"),
            ln("ls", "c", "s"),
            ln("le", "c", "e"),
        ],
        constraints: vec![
            horizontal("ls"),
            length("ls", 10.0),
            Constraint::Angle {
                a: "ls".into(),
                b: "le".into(),
                deg: -100.0,
            },
        ],
    };
    let r = solved(&s);
    assert!(
        (sweep(&r, "a") - 260f64.to_radians()).abs() < 1e-6,
        "{}",
        sweep(&r, "a").to_degrees()
    );
}

/// A slot that cannot be made (width fixed, cap radius dimensioned to
/// something else) is still reported as conflicting.
#[test]
fn conflicts_still_reported() {
    let mut s = solved(&slot(48.0, 44.0));
    s.constraints.push(length("side1", 200.0));
    s.constraints.push(Constraint::Radius {
        circle: "cap1".into(),
        r: 5.0,
    });
    let r = solve(&s, SolveOptions::default()).unwrap();
    assert_eq!(r.status, Status::Conflicting);
    assert!(!r.unsatisfied.is_empty());
}

/// Dragging a slot's second centre far out in one move: the caps follow
/// without turning inside out. The axis is horizontal, so it lands near `x`
/// (off the axis, the drag settles at the closest consistent place).
#[test]
fn slot_drag_far_keeps_caps_outward() {
    let s = solved(&slot(48.0, 44.0));
    for (x, y) in [(200.0, 0.0), (400.0, 30.0), (60.0, -250.0)] {
        let r = gc_sketch::drag(&s, "c2", x, y, true).unwrap();
        assert!(r.max_residual < 1e-8, "{r:?}");
        assert_slot_caps_out(&r.sketch);
        let c2 = get(&r.sketch, "c2");
        assert!(close(c2[0], x, 0.02) && c2[1].abs() < 1e-9, "{x}: {c2:?}");
    }
}

/// The guard costs next to nothing on ordinary drags of a sketch full of
/// arcs, and a far drag that needs the continuation stays within a frame
/// (release builds; CLAUDE.md's 8 ms).
#[test]
fn slot_drag_budget() {
    let mut cur = solved(&slot(48.0, 44.0));
    let mut worst = 0.0f64;
    for k in 0..20 {
        let t = std::time::Instant::now();
        let d = gc_sketch::drag(&cur, "c2", 48.0 + k as f64 * 0.5, 0.3, false).unwrap();
        worst = worst.max(t.elapsed().as_secs_f64() * 1000.0);
        cur = d.sketch;
    }
    let t = std::time::Instant::now();
    let d = gc_sketch::drag(&cur, "c2", 400.0, 30.0, false).unwrap();
    let far = t.elapsed().as_secs_f64() * 1000.0;
    assert_slot_caps_out(&d.sketch);
    eprintln!("slot drag: worst small step {worst:.2} ms, far jump {far:.2} ms");
    if !cfg!(debug_assertions) {
        assert!(worst < 8.0 && far < 8.0, "{worst:.2} ms / {far:.2} ms");
    }
}
