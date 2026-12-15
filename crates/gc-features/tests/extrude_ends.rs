//! Extrude end types the workbook run missed (usability item 5): Through all, both
//! sides cuts through material on both sides of a mid-plane sketch, and a start
//! offset moves where the extrude begins. Documents without `start_offset` build
//! as before.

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

fn sketch(id: &str, order: &str, geometry: serde_json::Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(geometry)),
        ],
    )
}

fn region(fs: &[Feature], sk: &str) -> String {
    let rg = regen(fs);
    let regions = &rg.sketches[sk].regions;
    assert_eq!(regions.len(), 1);
    format!("region:{sk}:{}", regions[0].id)
}

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},
            {"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}

fn circle(r: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"k","x":0,"y":0}],
        "entities": [{"type":"circle","id":"c","center":"k","r":r}],
        "constraints": []
    })
}

fn extrude(id: &str, order: &str, region: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    let mut all = vec![("profiles", refs(&[region]))];
    all.extend(params);
    all.push(("flip_rule", ParamValue::Json(2.into())));
    feature(id, "extrude", order, all)
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

/// A 60 x 40 block 24 thick, symmetric about Top (z -12 … 12), and a Ø10 sketch on Top.
fn block_and_bore() -> (Vec<Feature>, String) {
    let s = sketch("sk", "A", rect(-30.0, -20.0, 30.0, 20.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let fs = vec![
        s,
        extrude(
            "ex",
            "B",
            &r,
            vec![
                ("operation", choice("new")),
                ("end", choice("symmetric")),
                ("depth", expr("24 mm")),
            ],
        ),
        sketch("bs", "C", circle(5.0)),
    ];
    let br = region(&fs, "bs");
    (fs, br)
}

#[test]
fn through_all_both_sides_cuts_the_whole_thickness() {
    let (fs, bore) = block_and_bore();
    let solid = 60.0 * 40.0 * 24.0;
    let hole = PI * 25.0 * 24.0;
    let cut = |end: &str| {
        let mut f = fs.clone();
        f.push(extrude(
            "cut",
            "D",
            &bore,
            vec![("operation", choice("remove")), ("end", choice(end))],
        ));
        volume(&regen(&f))
    };
    let both = cut("through_all_both");
    assert!(
        (both - (solid - hole)).abs() < 0.5,
        "both sides: {both} vs {}",
        solid - hole
    );
    // One-sided Through all takes the half on one side of Top only.
    let one = cut("through_all");
    assert!((one - (solid - hole / 2.0)).abs() < 0.5, "one side: {one}");
}

#[test]
fn start_offset_moves_where_the_extrude_begins() {
    let s = sketch("sk", "A", rect(0.0, 0.0, 10.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let build = |extra: Vec<(&str, ParamValue)>| {
        let mut p = vec![
            ("operation", choice("new")),
            ("end", choice("blind")),
            ("depth", expr("5 mm")),
        ];
        p.extend(extra);
        let rg = regen(&[s.clone(), extrude("ex", "B", &r, p)]);
        let b = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
        (b.min[2], b.max[2], volume(&rg))
    };
    let (z0, z1, v) = build(vec![("start_offset", expr("20 mm"))]);
    assert!(
        (z0 - 20.0).abs() < 1e-3 && (z1 - 25.0).abs() < 1e-3,
        "offset prism spans z {z0}…{z1}"
    );
    assert!((v - 500.0).abs() < 1e-3);
    // Opposite direction: the offset goes the same way as the extrude.
    let (z0, z1, _) = build(vec![
        ("start_offset", expr("20 mm")),
        ("flip", ParamValue::Bool(true)),
    ]);
    assert!(
        (z0 + 25.0).abs() < 1e-3 && (z1 + 20.0).abs() < 1e-3,
        "flipped offset prism spans z {z0}…{z1}"
    );
    // No start_offset at all (older documents): on the sketch plane.
    let (z0, z1, _) = build(vec![]);
    assert!(z0.abs() < 1e-3 && (z1 - 5.0).abs() < 1e-3);
}

/// `offset_rule` 2 (AirPods-style build report): the start offset is measured from the
/// sketch plane along its normal, so Opposite direction turns the extrude about where it
/// starts instead of flipping the offset to the other side of the plane.
#[test]
fn opposite_direction_turns_the_extrude_not_the_offset() {
    let s = sketch("sk", "A", rect(0.0, 0.0, 10.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let build = |flip: bool| {
        let p = vec![
            ("operation", choice("new")),
            ("end", choice("blind")),
            ("depth", expr("5 mm")),
            ("start_offset", expr("20 mm")),
            ("flip", ParamValue::Bool(flip)),
            ("offset_rule", ParamValue::Json(2.into())),
        ];
        let rg = regen(&[s.clone(), extrude("ex", "B", &r, p)]);
        let b = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
        (b.min[2], b.max[2])
    };
    let (z0, z1) = build(false);
    assert!(
        (z0 - 20.0).abs() < 1e-3 && (z1 - 25.0).abs() < 1e-3,
        "z {z0}…{z1}"
    );
    // Flipped: still starts 20 mm up the normal, and goes down from there.
    let (z0, z1) = build(true);
    assert!(
        (z0 - 15.0).abs() < 1e-3 && (z1 - 20.0).abs() < 1e-3,
        "flipped z {z0}…{z1}"
    );
}

/// An arc slot through a thin turbine disc (jet-engine run, 2026-12-06): an 8.29 mm hub web
/// (bore Ø70) and a separate Ø234 shroud ring, 15.5 wide, revolved together as one part. Through all, both
/// sides used to build a ~1,800 mm prism for it; OCCT's boolean lost the slot's
/// intersections at that length, so the cut removed nothing (and on OCCT 7.9.3 returned a
/// 900 mm bar). It must remove what a short symmetric cut removes and never grow the part.
#[test]
fn through_all_both_cuts_an_arc_slot_in_a_thin_disc() {
    let section = feature(
        "sec",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:front"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"v1","x":-8.290078630470495,"y":71.92000000000176},
                        {"id":"v2","x":-8.29,"y":35},{"id":"v3","x":0,"y":35},
                        {"id":"v4","x":0,"y":87.73},{"id":"v5","x":-15.5,"y":87.73},
                        {"id":"v6","x":-15.499289500274742,"y":82.98671894872847},
                        {"id":"ac","x":-20.390078603403605,"y":71.91919068137518},
                        {"id":"e","x":-15.5,"y":114.015},{"id":"f","x":0,"y":114.015},
                        {"id":"g","x":0,"y":117.015},{"id":"h","x":-15.5,"y":117.015}
                    ],
                    "entities": [
                        {"type":"line","id":"l1","p1":"v1","p2":"v2"},{"type":"line","id":"l2","p1":"v2","p2":"v3"},
                        {"type":"line","id":"l3","p1":"v3","p2":"v4"},{"type":"line","id":"l4","p1":"v4","p2":"v5"},
                        {"type":"line","id":"l5","p1":"v5","p2":"v6"},
                        {"type":"arc","id":"a","center":"ac","start":"v1","end":"v6"},
                        {"type":"line","id":"m1","p1":"e","p2":"f"},{"type":"line","id":"m2","p1":"f","p2":"g"},
                        {"type":"line","id":"m3","p1":"g","p2":"h"},{"type":"line","id":"m4","p1":"h","p2":"e"}
                    ],
                    "constraints": []
                })),
            ),
        ],
    );
    let rg = regen(std::slice::from_ref(&section));
    let profiles: Vec<String> = rg.sketches["sec"]
        .regions
        .iter()
        .map(|r| format!("region:sec:{}", r.id))
        .collect();
    assert_eq!(profiles.len(), 2);
    let slot = json!({
        "points": [
            {"id":"c","x":0,"y":0},
            {"id":"s","x":48.22204425950718,"y":-7.017645433771247},
            {"id":"e","x":48.22204425950718,"y":7.017645433771247},
            {"id":"os","x":52.79388592745143,"y":-7.682975249162652},
            {"id":"is","x":43.65020259156293,"y":-6.352315618379842},
            {"id":"oe","x":52.79388592745143,"y":7.682975249162652},
            {"id":"ie","x":43.65020259156293,"y":6.352315618379842}
        ],
        "entities": [
            {"type":"arc","id":"outer","center":"c","start":"os","end":"oe"},
            {"type":"arc","id":"inner","center":"c","start":"is","end":"ie"},
            {"type":"arc","id":"cap1","center":"s","start":"is","end":"os"},
            {"type":"arc","id":"cap2","center":"e","start":"oe","end":"ie"}
        ],
        "constraints": []
    });
    let fs = vec![
        section,
        feature(
            "rev",
            "revolve",
            "B",
            vec![
                ("profiles", ParamValue::Refs(profiles)),
                ("axis", refs(&["axis:x"])),
                ("operation", choice("new")),
                ("end", choice("full")),
                ("angle", expr("360 deg")),
            ],
        ),
        feature(
            "sl",
            "sketch",
            "C",
            vec![
                ("plane", refs(&["plane:right"])),
                ("geometry", ParamValue::Json(slot)),
            ],
        ),
    ];
    let sr = region(&fs, "sl");
    let whole = volume(&regen(&fs));
    let cut = |end: Vec<(&str, ParamValue)>| {
        let mut f = fs.clone();
        let mut p = vec![("operation", choice("remove"))];
        p.extend(end);
        f.push(extrude("cut", "D", &sr, p));
        let rg = regen(&f);
        let mut b = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
        for x in &rg.bodies[1..] {
            let o = x.shape.bounding_box().unwrap().unwrap();
            for k in 0..3 {
                b.min[k] = b.min[k].min(o.min[k]);
                b.max[k] = b.max[k].max(o.max[k]);
            }
        }
        (volume(&rg), b)
    };
    let (short, _) = cut(vec![("end", choice("symmetric")), ("depth", expr("40 mm"))]);
    assert!(
        short < whole - 1000.0,
        "the short cut removes the slot: {short} vs {whole}"
    );
    let (both, b) = cut(vec![("end", choice("through_all_both"))]);
    assert!(
        (both - short).abs() < 0.5,
        "through all, both sides: {both} vs {short}"
    );
    assert!(
        b.max[0] - b.min[0] < 15.6 && b.max[1] - b.min[1] < 234.1,
        "the part grew: {b:?}"
    );
}
