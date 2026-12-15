//! Revolve end conditions (regen/revolve.rs): Blind (optionally symmetric),
//! Full, Two directions and Up to a plane, face or point. A 10 × 10 square on
//! Front at x 10…20 revolved about Z sweeps 100 mm² at radius 15, so every
//! degree adds 2π·15·100/360 mm³. Revolves saved before `end` build as before.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
use serde_json::json;
use std::f64::consts::PI;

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

fn regen(fs: &[Feature]) -> Regen {
    let mut ps = PartStudio::default();
    for f in fs {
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
    regenerate(&d, "t", None).unwrap()
}

fn square() -> Feature {
    feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:front"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"a","x":10.0,"y":0.0},{"id":"b","x":20.0,"y":0.0},
                        {"id":"c","x":20.0,"y":10.0},{"id":"d","x":10.0,"y":10.0}
                    ],
                    "entities": [
                        {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                        {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
                    ],
                    "constraints": []
                })),
            ),
        ],
    )
}

/// Volume, and the body's y range, of the square revolved with `params`
/// after the features `before` (between the sketch and the revolve).
fn revolve(before: Vec<Feature>, params: Vec<(&str, ParamValue)>) -> (f64, f64, f64, Regen) {
    let sk = square();
    let first = regen(std::slice::from_ref(&sk));
    let region = format!("region:sk:{}", first.sketches["sk"].regions[0].id);
    let mut all = vec![("profiles", refs(&[&region])), ("axis", refs(&["axis:z"]))];
    all.extend(params);
    let mut fs = vec![sk];
    fs.extend(before);
    fs.push(feature("rv", "revolve", "Z", all));
    let rg = regen(&fs);
    assert_eq!(
        rg.status["rv"].status, "ok",
        "{:?}",
        rg.status["rv"].message
    );
    let b = rg.bodies.last().expect("a body");
    let bb = b.shape.bounding_box().unwrap().unwrap();
    (b.shape.volume().unwrap(), bb.min[1], bb.max[1], rg)
}

fn per_degree() -> f64 {
    2.0 * PI * 15.0 * 100.0 / 360.0
}

fn near(a: f64, b: f64, what: &str) {
    assert!(
        (a - b).abs() < 1e-6 * b.abs().max(1.0),
        "{what}: {a} vs {b}"
    );
}

#[test]
fn blind_full_and_saved_revolves() {
    let (v, ..) = revolve(
        vec![],
        vec![("end", choice("full")), ("angle", expr("90 deg"))],
    );
    near(v, 360.0 * per_degree(), "full ignores the angle");
    let (v, y0, y1, _) = revolve(
        vec![],
        vec![("end", choice("blind")), ("angle", expr("90 deg"))],
    );
    near(v, 90.0 * per_degree(), "blind");
    // Front's normal is −Y, so a turn about +Z from +X goes to +Y.
    assert!(
        y0.abs() < 1e-6 && (y1 - 20.0).abs() < 1e-6,
        "blind spans y {y0}…{y1}"
    );
    let (v, y0, y1, _) = revolve(
        vec![],
        vec![
            ("end", choice("blind")),
            ("angle", expr("90 deg")),
            ("symmetric", ParamValue::Bool(true)),
        ],
    );
    near(v, 90.0 * per_degree(), "symmetric");
    near(y0, -y1, "symmetric about the profile");
    // A revolve saved before `end`: its angle and symmetric switch, as before.
    let (v, y0, y1, _) = revolve(
        vec![],
        vec![
            ("angle", expr("90 deg")),
            ("symmetric", ParamValue::Bool(true)),
        ],
    );
    near(v, 90.0 * per_degree(), "saved symmetric");
    near(y0, -y1, "saved symmetric about the profile");
    let (v, ..) = revolve(vec![], vec![]);
    near(v, 360.0 * per_degree(), "saved default is a full turn");
}

#[test]
fn two_directions_turn_each_way() {
    let (v, y0, y1, _) = revolve(
        vec![],
        vec![
            ("end", choice("two_directions")),
            ("angle", expr("90 deg")),
            ("angle2", expr("30 deg")),
        ],
    );
    near(v, 120.0 * per_degree(), "90 + 30");
    // 90° one way reaches y = 20; 30° the other way reaches y = -20 sin 30°.
    near(y1, 20.0, "first direction");
    near(y0, -10.0, "second direction");
    // More than a full turn in all is refused.
    let sk = square();
    let first = regen(std::slice::from_ref(&sk));
    let region = format!("region:sk:{}", first.sketches["sk"].regions[0].id);
    let rg = regen(&[
        sk,
        feature(
            "rv",
            "revolve",
            "Z",
            vec![
                ("profiles", refs(&[&region])),
                ("axis", refs(&["axis:z"])),
                ("end", choice("two_directions")),
                ("angle", expr("200 deg")),
                ("angle2", expr("200 deg")),
            ],
        ),
    ]);
    assert_eq!(rg.status["rv"].status, "error");
}

#[test]
fn up_to_a_plane_or_a_point_stops_there() {
    // Right plane (x = 0) holds the axis: its nearer half, +Y, is a quarter turn away.
    let (v, ..) = revolve(
        vec![],
        vec![("end", choice("up_to")), ("up_to", refs(&["plane:right"]))],
    );
    near(v, 90.0 * per_degree(), "up to the Right plane");
    // A sketch point on −X: half a turn.
    let pt = feature(
        "pt",
        "sketch",
        "B",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"q","x":-30.0,"y":0.0}],
                    "entities": [],
                    "constraints": []
                })),
            ),
        ],
    );
    let (v, ..) = revolve(
        vec![pt],
        vec![("end", choice("up_to")), ("up_to", refs(&["spoint:pt:q"]))],
    );
    near(v, 180.0 * per_degree(), "up to a point on −X");
    // A face: the side of a block standing on −Y (y −30…−20) whose +Y face is a plane
    // square to Y, off the axis: the revolve reaches its centre at 270°.
    let blk = feature(
        "bs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"a","x":-5.0,"y":-30.0},{"id":"b","x":5.0,"y":-30.0},
                        {"id":"c","x":5.0,"y":-20.0},{"id":"d","x":-5.0,"y":-20.0}
                    ],
                    "entities": [
                        {"type":"line","id":"m1","p1":"a","p2":"b"},{"type":"line","id":"m2","p1":"b","p2":"c"},
                        {"type":"line","id":"m3","p1":"c","p2":"d"},{"type":"line","id":"m4","p1":"d","p2":"a"}
                    ],
                    "constraints": []
                })),
            ),
        ],
    );
    let rg0 = regen(std::slice::from_ref(&blk));
    let breg = format!("region:bs:{}", rg0.sketches["bs"].regions[0].id);
    let ex = feature(
        "bx",
        "extrude",
        "D",
        vec![
            ("profiles", refs(&[&breg])),
            ("depth", expr("5 mm")),
            ("flip_rule", ParamValue::Json(2.into())),
        ],
    );
    let (v, _, _, rg) = revolve(
        vec![blk, ex],
        vec![
            ("end", choice("up_to")),
            ("up_to", refs(&["face:bx.side.m3"])),
            ("operation", choice("new")),
        ],
    );
    assert!(rg.bodies.len() == 2);
    near(v, 270.0 * per_degree(), "up to a face on −Y");
}

/// Two regions that share an edge (a 10 × 20 strip split across its middle)
/// revolve into one solid: left as a compound of two touching solids, a
/// Remove cut only one of them and still reported success.
#[test]
fn regions_sharing_an_edge_revolve_into_one_solid() {
    let sk = feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:front"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"a","x":10.0,"y":0.0},{"id":"b","x":20.0,"y":0.0},
                        {"id":"c","x":20.0,"y":10.0},{"id":"d","x":10.0,"y":10.0},
                        {"id":"e","x":20.0,"y":20.0},{"id":"f","x":10.0,"y":20.0}
                    ],
                    "entities": [
                        {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                        {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
                        {"type":"line","id":"l5","p1":"c","p2":"e"},{"type":"line","id":"l6","p1":"e","p2":"f"},
                        {"type":"line","id":"l7","p1":"f","p2":"d"}
                    ],
                    "constraints": []
                })),
            ),
        ],
    );
    let first = regen(std::slice::from_ref(&sk));
    let regions: Vec<String> = first.sketches["sk"]
        .regions
        .iter()
        .map(|r| format!("region:sk:{}", r.id))
        .collect();
    assert_eq!(regions.len(), 2, "the strip splits into two regions");
    let region_refs: Vec<&str> = regions.iter().map(String::as_str).collect();
    let rv = feature(
        "rv",
        "revolve",
        "Z",
        vec![
            ("profiles", refs(&region_refs)),
            ("axis", refs(&["axis:z"])),
            ("end", choice("full")),
        ],
    );
    let rg = regen(&[sk, rv]);
    assert_eq!(
        rg.status["rv"].status, "ok",
        "{:?}",
        rg.status["rv"].message
    );
    let b = rg.bodies.last().expect("a body");
    near(
        b.shape.volume().unwrap(),
        2.0 * 360.0 * per_degree(),
        "both regions",
    );
    assert_eq!(
        b.shape.count(gc_occt::TopoKind::Solid),
        1,
        "one solid, not two touching ones"
    );
}
