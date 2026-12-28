//! End-to-end tests for exact B-Rep analysis queries (`raycast`, `section_area`,
//! `boundary_normals`, `exact_interference`) on regenerated Part Studio bodies.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::analysis::{analyze, AnalysisRequest};
use gc_features::regen::{regenerate, Regen};
use serde_json::{json, Value};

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
fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Value {
    json!({
        "points": [{"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}
fn sketch(id: &str, order: &str, plane: &str, g: Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![("plane", refs(&[plane])), ("geometry", ParamValue::Json(g))],
    )
}
fn extrude(id: &str, order: &str, region: &str, op: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[region])),
            ("operation", choice(op)),
            ("end", choice("blind")),
            ("depth", expr(depth)),
        ],
    )
}
fn run(features: Vec<Feature>) -> Regen {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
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
    let rg = regenerate(&d, "t", None).unwrap();
    for (id, s) in &rg.status {
        assert_eq!(s.status, "ok", "{id}: {:?}", s.message);
    }
    rg
}
fn req(v: Value) -> AnalysisRequest {
    serde_json::from_value(v).unwrap()
}

#[test]
fn raycast_section_area_and_boundary_normals_on_extruded_box() {
    let rg = run(vec![
        sketch("sk", "a", "plane:top", rect(0.0, 0.0, 10.0, 20.0)),
        extrude("ex", "b", "region:sk:l1+l2+l3+l4", "new", "30 mm"),
    ]);

    // Raycast through the 10 x 20 x 30 box along +Z
    let rc = analyze(
        &rg,
        &req(json!({
            "kind": "raycast",
            "rays": [{ "origin": [5.0, 10.0, -5.0], "direction": [0.0, 0.0, 1.0] }]
        })),
    )
    .unwrap();
    assert_eq!(rc["ok"], true);
    let hits = rc["rays"][0]["hits"].as_array().unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0]["face"], "face:ex.start");
    assert!((hits[0]["t_mm"].as_f64().unwrap() - 5.0).abs() < 1e-5);
    assert_eq!(hits[1]["face"], "face:ex.end");
    assert!((hits[1]["t_mm"].as_f64().unwrap() - 35.0).abs() < 1e-5);

    // Section area single plane and multi-station sweep
    let sa = analyze(
        &rg,
        &req(json!({
            "kind": "section_area",
            "origin": [0.0, 0.0, 15.0],
            "normal": [0.0, 0.0, 1.0]
        })),
    )
    .unwrap();
    assert!((sa["total_area_mm2"].as_f64().unwrap() - 200.0).abs() < 1e-4);

    let sw = analyze(
        &rg,
        &req(json!({
            "kind": "section_area",
            "origin": [0.0, 0.0, 5.0],
            "normal": [0.0, 0.0, 1.0],
            "sweep": { "end_origin": [0.0, 0.0, 25.0], "steps": 3 }
        })),
    )
    .unwrap();
    assert_eq!(sw["stations"].as_array().unwrap().len(), 3);
    assert!((sw["summary"]["mean_area_mm2"].as_f64().unwrap() - 200.0).abs() < 1e-4);

    // Boundary normals: smooth face vs sharp edge
    let bn = analyze(
        &rg,
        &req(json!({
            "kind": "boundary_normals",
            "points": [[5.0, 10.0, 30.0], [10.0, 10.0, 30.0]],
            "tolerance_mm": 0.001
        })),
    )
    .unwrap();
    let pts = bn["points"].as_array().unwrap();
    assert_eq!(pts[0]["on_boundary"], true);
    assert_eq!(pts[0]["is_crease"], false);
    assert_eq!(pts[0]["faces"], json!(["face:ex.end"]));
    assert_eq!(pts[1]["on_boundary"], true);
    assert_eq!(pts[1]["is_crease"], true);
    assert_eq!(pts[1]["normals"].as_array().unwrap().len(), 2);
}

#[test]
fn exact_interference_between_two_part_studio_bodies() {
    // Two overlapping 10x10x10 cubes overlapping by 3x10x10 = 300 mm^3
    let rg = run(vec![
        sketch("sk1", "a", "plane:top", rect(0.0, 0.0, 10.0, 10.0)),
        extrude("ex1", "b", "region:sk1:l1+l2+l3+l4", "new", "10 mm"),
        sketch("sk2", "c", "plane:top", rect(7.0, 0.0, 17.0, 10.0)),
        extrude("ex2", "d", "region:sk2:l1+l2+l3+l4", "new", "10 mm"),
    ]);

    let out = analyze(&rg, &req(json!({ "kind": "exact_interference" }))).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["summary"]["pairs_checked"], 1);
    assert_eq!(out["summary"]["overlapping"], 1);
    let pair = &out["pairs"][0];
    assert_eq!(pair["status"], "overlapping");
    assert!((pair["overlap_volume_mm3"].as_f64().unwrap() - 300.0).abs() < 1e-3);
    assert!((pair["clearance_gap_mm"].as_f64().unwrap() - 0.0).abs() < 1e-6);
}
