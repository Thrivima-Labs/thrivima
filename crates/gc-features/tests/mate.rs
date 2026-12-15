//! Component mates (regen/mate.rs): a part placed against another with the
//! assembly's mate types and solver. Block A (40 × 30 × 10 at the origin)
//! stays; block B (20 × 10 × 20, far away) moves.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
use serde_json::json;

fn feature(id: &str, kind: &str, order: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    Feature {
        id: id.into(),
        name: id.into(),
        order: order.into(),
        kind: kind.into(),
        params: params
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        suppressed: false,
    }
}
fn expr(s: &str) -> ParamValue {
    ParamValue::Expr(s.into())
}
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

fn doc(features: &[Feature]) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f.clone());
    }
    let mut d = Document::new("d", "test");
    d.tabs.insert(
        "t".into(),
        Tab {
            id: "t".into(),
            name: "PS".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(ps),
        },
    );
    d
}

fn regen(fs: &[Feature]) -> Regen {
    regenerate(&doc(fs), "t", None).unwrap()
}

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}

fn block(id: &str, order: &str, r: [f64; 4], depth: &str) -> Vec<Feature> {
    let sk = format!("{id}_sk");
    let s = feature(
        &sk,
        "sketch",
        &format!("{order}0"),
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(rect(r[0], r[1], r[2], r[3]))),
        ],
    );
    let rg = regen(std::slice::from_ref(&s));
    let region = format!("region:{sk}:{}", rg.sketches[&sk].regions[0].id);
    vec![
        s,
        feature(
            id,
            "extrude",
            &format!("{order}1"),
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("depth", expr(depth)),
            ],
        ),
    ]
}

fn base() -> Vec<Feature> {
    let mut fs = block("a", "a", [0.0, 0.0, 40.0, 30.0], "10 mm");
    fs.extend(block("b", "b", [100.0, 50.0, 120.0, 60.0], "20 mm"));
    fs
}

/// The face of `body` whose outward normal is `n`, as a ref.
fn face(rg: &Regen, body: usize, n: [f64; 3]) -> String {
    let b = &rg.bodies[body];
    let d = b.shape.faces().unwrap();
    let i = d
        .iter()
        .position(|f| {
            f.normal
                .is_some_and(|m| (0..3).all(|k| (m[k] - n[k]).abs() < 1e-9))
        })
        .unwrap();
    format!("face:{}", b.faces[i])
}

fn bbox(rg: &Regen, body: usize) -> ([f64; 3], [f64; 3]) {
    let b = rg.bodies[body].shape.bounding_box().unwrap().unwrap();
    (b.min, b.max)
}

fn near(a: [f64; 3], b: [f64; 3]) -> bool {
    (0..3).all(|k| (a[k] - b[k]).abs() < 1e-6)
}

fn mate(
    order: &str,
    kind: &str,
    first: &str,
    second: &str,
    extra: Vec<(&str, ParamValue)>,
) -> Feature {
    let mut p = vec![
        ("type", choice(kind)),
        ("first", refs(&[first])),
        ("second", refs(&[second])),
    ];
    p.extend(extra);
    feature("m", "mate", order, p)
}

fn run(m: Feature) -> Regen {
    let mut fs = base();
    fs.push(m);
    let rg = regen(&fs);
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
    rg
}

#[test]
fn fastened_puts_face_on_face_without_twisting() {
    let rg0 = regen(&base());
    let (top, bottom) = (
        face(&rg0, 0, [0.0, 0.0, 1.0]),
        face(&rg0, 1, [0.0, 0.0, -1.0]),
    );
    let rg = run(mate("c", "fastened", &top, &bottom, vec![]));
    // B's bottom centre (110, 55) lands on A's top centre (20, 15, 10); 20 × 10 stays 20 × 10.
    assert!(
        near(bbox(&rg, 1).0, [10.0, 10.0, 10.0]) && near(bbox(&rg, 1).1, [30.0, 20.0, 30.0]),
        "{:?}",
        bbox(&rg, 1)
    );
    assert!(near(bbox(&rg, 0).0, [0.0; 3]), "A stays");

    let rg = run(mate(
        "c",
        "fastened",
        &top,
        &bottom,
        vec![("offset", expr("5 mm"))],
    ));
    assert!(
        near(bbox(&rg, 1).0, [10.0, 10.0, 15.0]),
        "offset {:?}",
        bbox(&rg, 1)
    );

    // Flipped: the part turns over and goes into A.
    let rg = run(mate(
        "c",
        "fastened",
        &top,
        &bottom,
        vec![("flip", ParamValue::Bool(true))],
    ));
    assert!(
        (bbox(&rg, 1).0[2] - -10.0).abs() < 1e-6 && (bbox(&rg, 1).1[2] - 10.0).abs() < 1e-6,
        "flip {:?}",
        bbox(&rg, 1)
    );

    // Angle: 90° about the normal swaps B's footprint.
    let rg = run(mate(
        "c",
        "fastened",
        &top,
        &bottom,
        vec![("angle", expr("90 deg"))],
    ));
    assert!(
        near(bbox(&rg, 1).0, [15.0, 5.0, 10.0]),
        "angle {:?}",
        bbox(&rg, 1)
    );
}

#[test]
fn free_motion_stays_put_and_turn_and_slide_drive_it() {
    let rg0 = regen(&base());
    let (top, bottom) = (
        face(&rg0, 0, [0.0, 0.0, 1.0]),
        face(&rg0, 1, [0.0, 0.0, -1.0]),
    );
    // Planar: only z changes; x and y stay where B was.
    let rg = run(mate("c", "planar", &top, &bottom, vec![]));
    assert!(
        near(bbox(&rg, 1).0, [100.0, 50.0, 10.0]),
        "planar {:?}",
        bbox(&rg, 1)
    );
    // Revolute: centred, no twist, then a quarter turn.
    let rg = run(mate("c", "revolute", &top, &bottom, vec![]));
    assert!(
        near(bbox(&rg, 1).0, [10.0, 10.0, 10.0]),
        "revolute {:?}",
        bbox(&rg, 1)
    );
    let rg = run(mate(
        "c",
        "revolute",
        &top,
        &bottom,
        vec![("turn", expr("90 deg"))],
    ));
    assert!(
        near(bbox(&rg, 1).0, [15.0, 5.0, 10.0]),
        "turned {:?}",
        bbox(&rg, 1)
    );
    // Distance: B's bottom 7 mm above A's top plane, nothing else moves.
    let rg = run(mate(
        "c",
        "distance",
        &top,
        &bottom,
        vec![("distance", expr("7 mm"))],
    ));
    assert!(
        near(bbox(&rg, 1).0, [100.0, 50.0, 17.0]),
        "distance {:?}",
        bbox(&rg, 1)
    );
    // Slider along A's top normal through its centre, then 12 mm up from where it lands.
    let rg = run(mate("c", "slider", &top, &bottom, vec![]));
    let z0 = bbox(&rg, 1).0[2];
    let rg = run(mate(
        "c",
        "slider",
        &top,
        &bottom,
        vec![("slide", expr("12 mm"))],
    ));
    assert!(
        (bbox(&rg, 1).0[2] - z0).abs() > 11.99 && (bbox(&rg, 1).0[2] - z0).abs() < 12.01,
        "slide {z0} → {:?}",
        bbox(&rg, 1)
    );
}

#[test]
fn width_centres_and_a_plane_places_against_the_origin() {
    let rg0 = regen(&base());
    let (left, right) = (
        face(&rg0, 0, [-1.0, 0.0, 0.0]),
        face(&rg0, 0, [1.0, 0.0, 0.0]),
    );
    let b_left = face(&rg0, 1, [-1.0, 0.0, 0.0]);
    let mut m = mate("c", "width", &left, &b_left, vec![]);
    m.params.insert("third".into(), refs(&[&right]));
    let rg = run(m);
    // B's left face centre goes to x = 20, midway between x = 0 and x = 40.
    assert!(
        (bbox(&rg, 1).0[0] - 20.0).abs() < 1e-6,
        "width {:?}",
        bbox(&rg, 1)
    );

    let bottom = face(&rg0, 1, [0.0, 0.0, -1.0]);
    let rg = run(mate("c", "fastened", "plane:top", &bottom, vec![]));
    let (lo, hi) = bbox(&rg, 1);
    assert!(
        (lo[2]).abs() < 1e-6
            && near(
                [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, 0.0],
                [0.0; 3]
            ),
        "on Top at the origin {lo:?} {hi:?}"
    );
}

#[test]
fn bad_picks_say_what_to_do() {
    let rg0 = regen(&base());
    let top = face(&rg0, 0, [0.0, 0.0, 1.0]);
    let side = face(&rg0, 0, [1.0, 0.0, 0.0]);
    let mut fs = base();
    fs.push(mate("c", "fastened", &top, &side, vec![]));
    let rg = regen(&fs);
    let s = &rg.status["m"];
    assert_eq!(s.status, "error");
    assert!(
        s.message.as_deref().unwrap_or("").contains("same part"),
        "{s:?}"
    );
}

fn pin(id: &str, order: &str, x: f64, y: f64, r: f64, depth: &str) -> Vec<Feature> {
    let sk = format!("{id}_sk");
    let g = json!({"points":[{"id":"k","x":x,"y":y}],"entities":[{"type":"circle","id":"c","center":"k","r":r}],"constraints":[]});
    let s = feature(
        &sk,
        "sketch",
        &format!("{order}0"),
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(g)),
        ],
    );
    let rg = regen(std::slice::from_ref(&s));
    let region = format!("region:{sk}:{}", rg.sketches[&sk].regions[0].id);
    vec![
        s,
        feature(
            id,
            "extrude",
            &format!("{order}1"),
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("depth", expr(depth)),
            ],
        ),
    ]
}

#[test]
fn concentric_puts_a_pin_on_a_round_face_axis_and_a_circular_edge_works_too() {
    // Two cylinders, Ø10 × 30 at (0, 0) and Ø6 × 12 far away.
    let mut fs = pin("p", "a", 0.0, 0.0, 5.0, "30 mm");
    fs.extend(pin("q", "b", 80.0, 40.0, 3.0, "12 mm"));
    let rg0 = regen(&fs);
    let round = |bi: usize| {
        let b = &rg0.bodies[bi];
        let d = b.shape.faces().unwrap();
        format!(
            "face:{}",
            b.faces[d.iter().position(|f| f.radius.is_some()).unwrap()]
        )
    };
    let (big, small) = (round(0), round(1));
    let mut with = fs.clone();
    with.push(mate("c", "concentric", &big, &small, vec![]));
    let rg = regen(&with);
    assert_eq!(rg.status["m"].status, "ok", "{:?}", rg.status["m"]);
    let (lo, hi) = bbox(&rg, 1);
    assert!(
        ((lo[0] + hi[0]) / 2.0).abs() < 1e-6 && ((lo[1] + hi[1]) / 2.0).abs() < 1e-6,
        "on the axis {lo:?} {hi:?}"
    );
    assert!(
        (hi[2] - lo[2] - 12.0).abs() < 1e-6,
        "still upright {lo:?} {hi:?}"
    );

    // A circular edge as the stay pick: the pin's top rim.
    let b = &rg0.bodies[0];
    let edges = b.shape.edges().unwrap();
    let rim = edges
        .iter()
        .position(|e| e.circle.is_some_and(|c| (c.center[2] - 30.0).abs() < 1e-9))
        .unwrap();
    let rim_ref = format!("edge:{}", gc_features::regen::edge_names(b)[rim]);
    let bottom = {
        let q = &rg0.bodies[1];
        let d = q.shape.faces().unwrap();
        format!(
            "face:{}",
            q.faces[d
                .iter()
                .position(|f| f.normal.is_some_and(|n| n[2] < -0.9))
                .unwrap()]
        )
    };
    let mut with = fs.clone();
    with.push(mate("c", "fastened", &rim_ref, &bottom, vec![]));
    let rg = regen(&with);
    assert_eq!(rg.status["m"].status, "ok", "{:?}", rg.status["m"]);
    let (lo, _) = bbox(&rg, 1);
    assert!((lo[2] - 30.0).abs() < 1e-6, "sits on the rim {lo:?}");
}
