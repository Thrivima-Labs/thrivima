//! R7-F: analysis (draft, curvature, thickness, continuity, deviation) and
//! 3D PMI (evaluate, auto-propose, STEP AP242 round trip) on rebuilt Part
//! Components, checked against hand calculations.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::analysis::{analyze, AnalysisRequest};
use gc_features::regen::{edge_names, pmi, regenerate, Regen};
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
fn extrude(id: &str, order: &str, region: &str, op: &str, depth: &str, draft: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[region])),
            ("operation", choice(op)),
            ("end", choice("blind")),
            ("depth", expr(depth)),
            ("draft", expr(draft)),
        ],
    )
}
fn doc(features: Vec<Feature>) -> Document {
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
    d
}
fn run(features: Vec<Feature>) -> Regen {
    let rg = regenerate(&doc(features), "t", None).unwrap();
    for (id, s) in &rg.status {
        assert_eq!(s.status, "ok", "{id}: {:?}", s.message);
    }
    rg
}
fn req(v: Value) -> AnalysisRequest {
    serde_json::from_value(v).unwrap()
}
fn face<'a>(out: &'a Value, r: &str) -> &'a Value {
    out["bodies"][0]["faces"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["ref"] == r)
        .unwrap_or_else(|| panic!("no {r} in {out}"))
}
const RECT: &str = "region:sk:l1+l2+l3+l4";

/// A 40 × 30 × 20 block drafted 1° (narrowing upwards) with an undrafted
/// 10 × 10 × 8 boss on top: the boss walls are 0°.
fn moulded() -> Regen {
    run(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 30.0)),
        extrude("ex", "B", RECT, "new", "20 mm", "1 deg"),
        // On a face, sketch (0, 0) is the face's centre.
        sketch("bs", "C", "face:ex.end", rect(-5.0, -5.0, 5.0, 5.0)),
        extrude("boss", "D", "region:bs:l1+l2+l3+l4", "add", "8 mm", "0 deg"),
    ])
}

#[test]
fn draft_flags_the_zero_degree_walls_and_passes_the_drafted_ones() {
    let rg = moulded();
    let out = analyze(&rg, &req(json!({ "kind": "draft", "direction": "plane:top", "min_angle_deg": 1.0, "mesh": true }))).unwrap();
    for s in ["l1", "l2", "l3", "l4"] {
        let f = face(&out, &format!("face:ex.side.{s}"));
        assert_eq!(f["class"], "positive", "{f}");
        assert!((f["min_deg"].as_f64().unwrap() - 1.0).abs() < 1e-3, "{f}");
        let b = face(&out, &format!("face:boss.side.{s}"));
        assert_eq!(b["class"], "requires_draft", "{b}");
        assert!(b["max_deg"].as_f64().unwrap().abs() < 1e-3, "{b}");
    }
    assert_eq!(face(&out, "face:ex.start")["class"], "negative");
    assert!((face(&out, "face:ex.start")["min_deg"].as_f64().unwrap() + 90.0).abs() < 1e-6);
    assert_eq!(out["summary"]["requires_draft"], 4);
    assert_eq!(out["needs_draft"].as_array().unwrap().len(), 4);
    assert_eq!(out["summary"]["undercut_faces"], 0);
    assert!(out["bodies"][0]["mesh"]["values"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    // Pulled the other way, the drafted walls turn negative.
    let out = analyze(&rg, &req(json!({ "kind": "draft", "flip": true }))).unwrap();
    assert_eq!(face(&out, "face:ex.side.l1")["class"], "negative");
    // A bad reference names itself.
    let e = analyze(
        &rg,
        &req(json!({ "kind": "draft", "direction": "face:nope" })),
    )
    .unwrap_err();
    assert!(e.contains("face:nope"), "{e}");
}

#[test]
fn undercut_is_found_in_a_side_notch() {
    // A C profile on Front (a notch opening sideways), extruded 10 mm: the
    // notch's top and bottom faces trap the mould whichever way it pulls.
    let pts = [
        (0.0, 0.0),
        (30.0, 0.0),
        (30.0, 5.0),
        (10.0, 5.0),
        (10.0, 15.0),
        (30.0, 15.0),
        (30.0, 20.0),
        (0.0, 20.0),
    ];
    let points: Vec<Value> = pts
        .iter()
        .enumerate()
        .map(|(i, (x, y))| json!({"id": format!("p{i}"), "x": x, "y": y}))
        .collect();
    let lines: Vec<Value> = (0..pts.len()).map(|i| json!({"type":"line","id":format!("l{i}"),"p1":format!("p{i}"),"p2":format!("p{}", (i + 1) % pts.len())})).collect();
    let g = json!({ "points": points, "entities": lines, "constraints": [] });
    let sk: gc_sketch::Sketch = serde_json::from_value(g.clone()).unwrap();
    let r = format!("region:sk:{}", gc_sketch::regions::regions(&sk, &[])[0].id);
    let rg = run(vec![
        sketch("sk", "A", "plane:front", g),
        extrude("ex", "B", &r, "new", "10 mm", "0 deg"),
    ]);
    for d in [json!([0, 0, 1]), json!([0, 0, -1])] {
        let out = analyze(&rg, &req(json!({ "kind": "draft", "direction": d }))).unwrap();
        assert_eq!(out["summary"]["undercut_faces"], 2, "{}", out["summary"]);
        let under: f64 = out["bodies"][0]["faces"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|f| f["undercut_area_mm2"].as_f64())
            .sum();
        // The notch's two faces, 20 × 10 each.
        assert!((under - 400.0).abs() < 1e-6, "{under}");
    }
    // Pulled sideways (out of the notch) nothing is trapped.
    let out = analyze(&rg, &req(json!({ "kind": "draft", "direction": "axis:x" }))).unwrap();
    assert_eq!(out["summary"]["undercut_faces"], 0);
}

#[test]
fn curvature_min_radius_is_the_fillet_radius() {
    let mut fs = vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 30.0)),
        extrude("ex", "B", RECT, "new", "20 mm", "0 deg"),
    ];
    fs.push(feature(
        "fl",
        "fillet",
        "C",
        vec![
            ("edges", refs(&["edge:ex.end|ex.side.l1"])),
            ("radius", expr("3 mm")),
        ],
    ));
    let rg = run(fs);
    let out = analyze(&rg, &req(json!({ "kind": "curvature" }))).unwrap();
    let b = &out["bodies"][0];
    assert!(
        (b["min_radius_mm"].as_f64().unwrap() - 3.0).abs() < 1e-6,
        "{b}"
    );
    assert_eq!(b["min_radius_convex"], true);
    let hist_area: f64 = b["histogram"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|h| h["flat"].is_null())
        .map(|h| h["area_mm2"].as_f64().unwrap())
        .sum();
    // The fillet is a quarter cylinder r 3, 40 long: area π/2·3·40.
    let expect = std::f64::consts::FRAC_PI_2 * 3.0 * 40.0;
    assert!(
        (hist_area - expect).abs() / expect < 0.02,
        "{hist_area} vs {expect}"
    );
}

#[test]
fn thickness_of_a_plate_is_its_height() {
    let rg = run(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 30.0)),
        extrude("ex", "B", RECT, "new", "2.5 mm", "0 deg"),
    ]);
    let out = analyze(
        &rg,
        &req(json!({ "kind": "thickness", "min_thickness": 3.0 })),
    )
    .unwrap();
    let b = &out["bodies"][0];
    assert!((b["min_mm"].as_f64().unwrap() - 2.5).abs() < 1e-6, "{b}");
    assert_eq!(b["below_min"], true);
    assert!(b["thin_area_mm2"].as_f64().unwrap() > 2.0 * 1200.0 - 1.0);
}

#[test]
fn deviation_between_offset_blocks() {
    let rg = run(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 30.0)),
        extrude("ex", "B", RECT, "new", "10 mm", "0 deg"),
        sketch("s2", "C", "plane:top", rect(0.0, 0.0, 40.0, 30.0)),
        extrude(
            "e2",
            "D",
            "region:s2:l1+l2+l3+l4",
            "new",
            "10.5 mm",
            "0 deg",
        ),
    ]);
    let ids: Vec<String> = rg.bodies.iter().map(|b| b.id.clone()).collect();
    let out = analyze(
        &rg,
        &req(json!({ "kind": "deviation", "part": ids[0], "other": ids[1] })),
    )
    .unwrap();
    assert!(
        (out["max_mm"].as_f64().unwrap() - 0.5).abs() < 1e-6,
        "{out}"
    );
    assert!(analyze(&rg, &req(json!({ "kind": "deviation", "part": ids[0] }))).is_err());
}

/// Line into a tangent arc (G1), or into a spline whose first three control
/// points lie on the line (G2), extruded.
fn blend(g2: bool) -> Regen {
    let g = if g2 {
        json!({
            "points": [{"id":"a","x":0,"y":0},{"id":"b","x":10,"y":0},{"id":"q1","x":12,"y":0},{"id":"q2","x":14,"y":0},
                       {"id":"q3","x":16,"y":3},{"id":"e","x":16,"y":8},{"id":"f","x":0,"y":8}],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},
                {"type":"spline","id":"sp","points":["b","q1","q2","q3","e"],"interpolate":false},
                {"type":"line","id":"l2","p1":"e","p2":"f"},{"type":"line","id":"l3","p1":"f","p2":"a"}
            ],
            "constraints": []
        })
    } else {
        json!({
            "points": [{"id":"a","x":0,"y":0},{"id":"b","x":10,"y":0},{"id":"c","x":10,"y":6},{"id":"e","x":16,"y":6},{"id":"f","x":0,"y":6}],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},
                {"type":"arc","id":"sp","center":"c","start":"b","end":"e"},
                {"type":"line","id":"l2","p1":"e","p2":"f"},{"type":"line","id":"l3","p1":"f","p2":"a"}
            ],
            "constraints": []
        })
    };
    let sk: gc_sketch::Sketch = serde_json::from_value(g.clone()).unwrap();
    let regions = gc_sketch::regions::regions(&sk, &[]);
    let r = format!("region:sk:{}", regions[0].id);
    run(vec![
        sketch("sk", "A", "plane:top", g),
        extrude("ex", "B", &r, "new", "10 mm", "0 deg"),
    ])
}

#[test]
fn continuity_is_g1_for_an_arc_and_g2_for_a_flat_start_spline() {
    for g2 in [false, true] {
        let rg = blend(g2);
        let names = edge_names(&rg.bodies[0]);
        let e = names
            .iter()
            .find(|n| n.contains("ex.side.l1") && n.contains("ex.side.sp"))
            .unwrap();
        let out = analyze(
            &rg,
            &req(json!({ "kind": "continuity", "edge": format!("edge:{e}") })),
        )
        .unwrap();
        assert_eq!(out["class"], if g2 { "G2" } else { "G1" }, "{out}");
        if !g2 {
            assert!(
                (out["radius_b_mm"]
                    .as_f64()
                    .or(out["radius_a_mm"].as_f64())
                    .unwrap()
                    - 6.0)
                    .abs()
                    < 1e-6,
                "{out}"
            );
        }
        // A sharp edge: G0.
        let e = names
            .iter()
            .find(|n| n.contains("ex.end") && n.contains("ex.side.l1"))
            .unwrap();
        let out = analyze(
            &rg,
            &req(json!({ "kind": "continuity", "edge": format!("edge:{e}") })),
        )
        .unwrap();
        assert_eq!(out["class"], "G0");
        assert!((out["max_angle_deg"].as_f64().unwrap() - 90.0).abs() < 1e-6);
    }
}

/// A 60 × 40 × 10 bracket with two Ø6 through holes.
fn bracket() -> Regen {
    let holes = json!({
        "points": [{"id":"k1","x":-15,"y":0},{"id":"k2","x":15,"y":0}],
        "entities": [{"type":"circle","id":"c1","center":"k1","r":3},{"type":"circle","id":"c2","center":"k2","r":3}],
        "constraints": []
    });
    let mut cut1 = extrude("h1", "D", "region:hs:c1", "remove", "10 mm", "0 deg");
    cut1.params.insert("end".into(), choice("through_all"));
    let mut cut2 = extrude("h2", "E", "region:hs:c2", "remove", "10 mm", "0 deg");
    cut2.params.insert("end".into(), choice("through_all"));
    run(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 60.0, 40.0)),
        extrude("ex", "B", RECT, "new", "10 mm", "0 deg"),
        sketch("hs", "C", "face:ex.end", holes),
        cut1,
        cut2,
    ])
}

#[test]
fn pmi_evaluates_proposes_and_round_trips_through_step_ap242() {
    let rg = bracket();
    let items: Vec<(String, Value)> = vec![
        (
            "d1".into(),
            json!({ "type": "datum", "letter": "A", "refs": ["face:ex.start"] }),
        ),
        (
            "d2".into(),
            json!({ "type": "datum", "letter": "B", "refs": ["face:ex.side.l4"] }),
        ),
        (
            "d3".into(),
            json!({ "type": "datum", "letter": "C", "refs": ["face:ex.side.l1"] }),
        ),
        (
            "len".into(),
            json!({ "type": "dimension", "dim": "linear", "refs": ["face:ex.side.l4"], "refs2": ["face:ex.side.l2"], "tolerance": { "type": "symmetric", "value": 0.1 } }),
        ),
        (
            "dia".into(),
            json!({ "type": "dimension", "dim": "diameter", "refs": ["face:h1.side.c1"], "tolerance": { "type": "deviation", "upper": 0.012, "lower": 0 } }),
        ),
        (
            "loc".into(),
            json!({ "type": "dimension", "dim": "linear", "refs": ["face:ex.side.l4"], "refs2": ["face:h1.side.c1"] }),
        ),
        (
            "flat".into(),
            json!({ "type": "gdt", "refs": ["face:ex.end"], "frames": [{ "symbol": "flatness", "tolerance": 0.05 }] }),
        ),
        (
            "pos".into(),
            json!({ "type": "gdt", "refs": ["face:h1.side.c1", "face:h2.side.c2"], "frames": [{ "symbol": "position", "diameter_zone": true, "tolerance": 0.1, "material_modifier": "mmc", "datums": [{"letter":"A"},{"letter":"B"},{"letter":"C"}] }] }),
        ),
        (
            "ra".into(),
            json!({ "type": "surface_finish", "refs": ["face:ex.end"], "ra": 1.6 }),
        ),
        (
            "note".into(),
            json!({ "type": "note", "text": "Break sharp edges" }),
        ),
    ];
    let ev = pmi::evaluate(&rg, &items);
    assert_eq!(ev["errors"], 0, "{ev:#}");
    assert_eq!(ev["warnings"], 0, "{ev:#}");
    let row = |id: &str| {
        ev["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()
            .clone()
    };
    assert!((row("len")["measured"].as_f64().unwrap() - 60.0).abs() < 1e-9);
    assert_eq!(row("len")["text"], "60 ±0.1");
    assert!((row("dia")["measured"].as_f64().unwrap() - 6.0).abs() < 1e-9);
    assert_eq!(row("dia")["text"], "⌀6 +0.012/0");
    assert!((row("loc")["measured"].as_f64().unwrap() - 15.0).abs() < 1e-9);
    assert!(row("pos")["text"].as_str().unwrap().contains("|A|B|C"));
    assert!(row("flat")["position"].is_array());

    // Broken and inconsistent items say why.
    let bad = pmi::evaluate(
        &rg,
        &[
            (
                "x".into(),
                json!({ "type": "dimension", "dim": "diameter", "refs": ["face:ex.end"] }),
            ),
            (
                "y".into(),
                json!({ "type": "gdt", "refs": ["face:ex.end"], "frames": [{ "symbol": "parallelism", "tolerance": 0.1, "datums": [{"letter":"Z"}] }] }),
            ),
            (
                "z".into(),
                json!({ "type": "dimension", "dim": "linear", "refs": ["face:ex.side.l4"], "refs2": ["face:ex.side.l2"], "value": 61 }),
            ),
        ],
    );
    let rows = bad["items"].as_array().unwrap();
    assert_eq!(rows[0]["status"], "error");
    assert!(rows[0]["message"].as_str().unwrap().contains("round face"));
    assert_eq!(rows[1]["status"], "warning");
    assert!(rows[1]["warnings"][0].as_str().unwrap().contains("datum Z"));
    assert!(rows[2]["warnings"][0]
        .as_str()
        .unwrap()
        .contains("measures 60"));

    // STEP AP242: the dimensions, tolerances and datums come back, on the right faces.
    let (bytes, report) = pmi::to_step(&rg, &items, None).unwrap();
    assert!(String::from_utf8_lossy(&bytes).contains("AP242"));
    let rt = &report["roundtrip"];
    assert_eq!(rt["ok"], true, "{report:#}");
    assert_eq!(rt["dimensions"], 3);
    assert_eq!(rt["tolerances"], 2);
    assert_eq!(rt["datums"], json!(["A", "B", "C"]));
    let pos = rt["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["kind"] == "position")
        .unwrap();
    assert_eq!(pos["datums"], json!(["A", "B", "C"]));
    let mut t: Vec<String> = pos["targets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_str().unwrap().to_string())
        .collect();
    t.sort();
    assert_eq!(t, ["face:h1.side.c1", "face:h2.side.c2"]);
    let skipped: Vec<&str> = report["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(skipped, ["ra"]);

    // Auto-dimension: datums on the largest faces, overall size, the hole pattern.
    let p = pmi::propose(&rg, None, &[]).unwrap();
    let props = p["proposals"].as_array().unwrap();
    let kinds: Vec<&str> = props
        .iter()
        .map(|x| x["item"]["type"].as_str().unwrap())
        .collect();
    assert_eq!(kinds.iter().filter(|k| **k == "datum").count(), 3, "{p:#}");
    assert!(
        props
            .iter()
            .any(|x| x["item"]["dim"] == "diameter" && x["item"]["text"] == "2× <>"),
        "{p:#}"
    );
    assert!(props
        .iter()
        .any(|x| x["item"]["frames"][0]["symbol"] == "position"
            && x["item"]["refs"].as_array().unwrap().len() == 2));
    let sizes: Vec<f64> = {
        let as_items: Vec<(String, Value)> = props
            .iter()
            .enumerate()
            .map(|(i, x)| (format!("p{i}"), x["item"].clone()))
            .collect();
        let ev = pmi::evaluate(&rg, &as_items);
        assert_eq!(ev["errors"], 0, "{ev:#}");
        assert_eq!(ev["warnings"], 0, "{ev:#}");
        let mut v: Vec<f64> = ev["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["dim"] == "linear")
            .map(|r| r["measured"].as_f64().unwrap())
            .collect();
        v.sort_by(f64::total_cmp);
        let (_, rep) = pmi::to_step(&rg, &as_items, None).unwrap();
        assert_eq!(rep["roundtrip"]["ok"], true, "{rep:#}");
        v
    };
    assert_eq!(sizes, [10.0, 40.0, 60.0]);
    // Proposing again with the scheme applied adds nothing new for the same features.
    let applied: Vec<(String, Value)> = props
        .iter()
        .enumerate()
        .map(|(i, x)| (format!("p{i}"), x["item"].clone()))
        .collect();
    let again = pmi::propose(&rg, None, &applied).unwrap();
    assert!(
        again["proposals"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["item"]["type"] == "gdt"),
        "{again:#}"
    );
}

#[test]
fn verify_geometry_reports_health_and_betti_numbers() {
    // Plain box: [1, 0, 0]
    let box_rg = run(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 20.0, 10.0)),
        extrude("ex", "B", RECT, "new", "5 mm", "0 deg"),
    ]);
    let out = analyze(&box_rg, &req(json!({ "kind": "verify_geometry" }))).unwrap();
    assert_eq!(out["ok"], true);
    assert_eq!(out["kind"], "verify_geometry");
    assert_eq!(out["all_valid"], true, "{out:#}");
    let bodies = out["bodies"].as_array().unwrap();
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["body_id"], "ex");
    assert_eq!(bodies[0]["valid"], true);
    assert_eq!(bodies[0]["is_watertight"], true);
    assert_eq!(bodies[0]["betti"], json!([1, 0, 0]));
    assert_eq!(bodies[0]["open_edges"], 0);
    assert_eq!(bodies[0]["non_manifold_edges"], 0);
    assert!((bodies[0]["volume_mm3"].as_f64().unwrap() - 1000.0).abs() < 1e-4);
    assert!(bodies[0]["checker_issues"].as_array().unwrap().is_empty());
    assert!(bodies[0]["warnings"].as_array().unwrap().is_empty());

    // Bracket with 2 through-holes: [1, 2, 0]
    let br = bracket();
    let out2 = analyze(
        &br,
        &req(json!({ "kind": "verify_geometry", "bodies": ["ex"] })),
    )
    .unwrap();
    assert_eq!(out2["all_valid"], true, "{out2:#}");
    let b2 = &out2["bodies"][0];
    assert_eq!(b2["betti"], json!([1, 2, 0]), "{out2:#}");
    assert_eq!(b2["is_watertight"], true);
    assert_eq!(b2["open_edges"], 0);
    assert_eq!(b2["non_manifold_edges"], 0);

    // Unknown body returns an error.
    let err = analyze(
        &br,
        &req(json!({ "kind": "verify_geometry", "bodies": ["missing_body"] })),
    );
    assert!(err.is_err());
}
