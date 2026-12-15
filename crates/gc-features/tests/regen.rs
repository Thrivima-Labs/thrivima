use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{edge_names, flat_pattern, regenerate, to_json, to_step};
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

/// 40×20 plate on Top with width driven by variable `w`, a Ø10 hole circle and a point.
fn plate_sketch() -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":40,"y":0},{"id":"c","x":40,"y":20},{"id":"d","x":0,"y":20},
            {"id":"k","x":30,"y":10},{"id":"h","x":10,"y":10}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
            {"type":"circle","id":"c1","center":"k","r":5}
        ],
        "constraints": [
            {"type":"fix","p":"a","x":0,"y":0},
            {"type":"horizontal","line":"l1"},{"type":"horizontal","line":"l3"},
            {"type":"vertical","line":"l2"},{"type":"vertical","line":"l4"},
            {"type":"length","line":"l1","d":40,"expr":"w"},{"type":"length","line":"l2","d":20}
        ]
    })
}

fn doc(features: Vec<Feature>, w: &str) -> Document {
    let mut ps = PartStudio::default();
    ps.variables.insert("w".into(), w.into());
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

fn base_features(region: &str) -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(plate_sketch())),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![("profiles", refs(&[region])), ("depth", expr("10 mm"))],
        ),
    ]
}

#[test]
fn extrude_plate_with_hole_and_named_faces() {
    let rg = regenerate(
        &doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm"),
        "t",
        None,
    )
    .unwrap();
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    assert_eq!(rg.bodies.len(), 1);
    let v = rg.bodies[0].shape.volume().unwrap();
    let expect = (800.0 - std::f64::consts::PI * 25.0) * 10.0;
    assert!((v - expect).abs() < 1e-3, "{v} vs {expect}");
    let names = &rg.bodies[0].faces;
    for n in [
        "ex.start",
        "ex.end",
        "ex.side.l1",
        "ex.side.l2",
        "ex.side.l3",
        "ex.side.l4",
        "ex.side.c1",
    ] {
        assert!(names.iter().any(|x| x == n), "missing {n} in {names:?}");
    }
    let j = to_json(&rg, 1.0);
    assert!(j["bodies"][0]["faces"].as_array().unwrap().len() >= 7);
    assert!(j["planes"]["face:ex.end"].is_object());
    // The web app and MCP weigh parts from these: the kernel's unit-density tensor about the centre (mm⁵).
    let inertia: Vec<f64> =
        serde_json::from_value(j["bodies"][0]["mass"]["inertia"].clone()).unwrap();
    let exact = rg.bodies[0].shape.mass_properties().unwrap().inertia;
    assert_eq!(inertia.len(), 9);
    for k in 0..9 {
        assert!(
            (inertia[k] - exact[k]).abs() <= 1e-9 * exact[0].abs(),
            "I[{k}]"
        );
    }
    assert!(inertia[0] > 0.0 && inertia[4] > 0.0 && inertia[8] > 0.0);
    assert!((inertia[1] - inertia[3]).abs() <= 1e-9 * inertia[0]);
}

#[test]
fn fillet_reference_survives_upstream_change() {
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    let first = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    let names = edge_names(&first.bodies[0]);
    let target = names
        .iter()
        .find(|n| n.contains("ex.end") && n.contains("ex.side.l2"))
        .expect("top-right edge")
        .clone();
    fs.push(feature(
        "fi",
        "fillet",
        "C",
        vec![
            ("edges", refs(&[&format!("edge:{target}")])),
            ("radius", expr("3 mm")),
        ],
    ));
    let before = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(
        before.status["fi"].status, "ok",
        "{:?}",
        before.status["fi"]
    );
    // Make the plate wider via the variable: the fillet must find its edge again.
    let after = regenerate(&doc(fs, "60 mm"), "t", None).unwrap();
    assert_eq!(after.status["fi"].status, "ok", "{:?}", after.status["fi"]);
    let v0 = before.bodies[0].shape.volume().unwrap();
    let v1 = after.bodies[0].shape.volume().unwrap();
    assert!(v1 > v0 + 199.0 * 10.0, "{v0} → {v1}");
    // Fillet removed (1 - π/4) r² L of material along the 20 mm edge.
    let full = (60.0 * 20.0 - std::f64::consts::PI * 25.0) * 10.0;
    let removed = (1.0 - std::f64::consts::PI / 4.0) * 9.0 * 20.0;
    assert!(
        (v1 - (full - removed)).abs() < 0.05,
        "{v1} vs {}",
        full - removed
    );
    assert!(after.bodies[0]
        .faces
        .iter()
        .any(|f| f.starts_with("fi.fillet.")));
}

#[test]
fn hole_pattern_shell_and_step() {
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    fs.push(feature(
        "ho",
        "hole",
        "C",
        vec![
            ("points", refs(&["spoint:sk:h"])),
            ("type", ParamValue::Choice("clearance".into())),
            ("size", ParamValue::Text("M5".into())),
            ("style", ParamValue::Choice("counterbore".into())),
        ],
    ));
    let rg = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status["ho"]);
    assert_eq!(rg.holes.len(), 1);
    assert_eq!(rg.holes[0].callout, "⌀5.5 THRU · ⌴ ⌀10 ↧ 5.4");
    let with_hole = rg.bodies[0].shape.volume().unwrap();
    let plate = (800.0 - std::f64::consts::PI * 25.0) * 10.0;
    assert!(
        with_hole < plate - std::f64::consts::PI * 2.75f64.powi(2) * 9.0,
        "{with_hole}"
    );

    fs.push(feature(
        "lp",
        "linear_pattern",
        "D",
        vec![
            ("targets", refs(&["feature:ho"])),
            ("direction", refs(&["axis:y"])),
            ("count", expr("2")),
            ("spacing", expr("6 mm")),
        ],
    ));
    let rg2 = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(rg2.status["lp"].status, "ok", "{:?}", rg2.status["lp"]);
    assert!(rg2.bodies[0].shape.volume().unwrap() < with_hole - 100.0);

    let step = to_step(&rg2).unwrap();
    assert!(String::from_utf8_lossy(&step[..200]).contains("ISO-10303-21"));
}

#[test]
fn errors_are_reported_per_feature() {
    let mut fs = base_features("region:sk:missing");
    fs.push(feature(
        "fi",
        "fillet",
        "C",
        vec![("edges", refs(&["edge:nope"])), ("radius", expr("1 mm"))],
    ));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["sk"].status, "ok");
    assert_eq!(rg.status["ex"].status, "error");
    assert!(rg.status["ex"]
        .message
        .as_ref()
        .unwrap()
        .contains("reselect"));
    assert_eq!(rg.status["fi"].status, "error");
}

#[test]
fn sheet_metal_flange_and_flat_pattern() {
    let mut fs = vec![feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(plate_sketch())),
        ],
    )];
    fs.push(feature(
        "sm",
        "sheet_metal",
        "B",
        vec![
            ("profiles", refs(&["region:sk:l1+l2+l3+l4-c1"])),
            ("thickness", expr("2 mm")),
            ("bend_radius", expr("2 mm")),
        ],
    ));
    let rg = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["sm"].status, "ok", "{:?}", rg.status);
    let edge = edge_names(&rg.bodies[0])
        .into_iter()
        .find(|n| n.contains("sm.end") && n.contains("sm.side.l1"))
        .expect("edge");
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&[&format!("edge:{edge}")])),
            ("length", expr("15 mm")),
        ],
    ));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["fl"].status, "ok", "{:?}", rg.status["fl"]);
    let sm = rg.bodies[0].sheet.as_ref().unwrap();
    assert_eq!(sm.flanges.len(), 1);
    let flat = flat_pattern(sm);
    assert_eq!(flat.len(), 2);
    assert!(
        rg.bodies[0].shape.volume().unwrap()
            > (800.0 - std::f64::consts::PI * 25.0) * 2.0 + 40.0 * 2.0 * 5.0
    );
}

#[test]
fn graphiscript_custom_feature() {
    let src = r#"
        const params = [{ key: "size", label: "Size", type: "length", default: "10 mm" }];
        function feature(p) { return difference(cube({ size: p.size, center: true }), sphere(p.size * 0.65)); }
    "#;
    let f = feature(
        "sc",
        "script",
        "A",
        vec![
            ("source", ParamValue::Text(src.into())),
            ("values", ParamValue::Json(json!({ "size": "w / 2" }))),
        ],
    );
    let rg = regenerate(&doc(vec![f], "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["sc"].status, "ok", "{:?}", rg.status["sc"]);
    let decl = rg.status["sc"].data.as_ref().unwrap();
    assert_eq!(decl["params"][0]["key"], "size");
    // 20 mm cube minus the sphere caps (r = 13 > half-diagonal of faces? no: 13 > 10 → caps removed).
    let v = rg.bodies[0].shape.volume().unwrap();
    assert!(v > 100.0 && v < 8000.0, "{v}");
}

#[test]
fn graphiscript_placed_on_a_face_at_an_axis() {
    // A 10 × 4 × 2 block in its own frame (z up from 0), set on the Front plane at the
    // point (20, 0, 5) of a sketch on Front, turned 90° about the plane's normal.
    let src = r#"
        const params = [];
        function feature(p) { return cube([10, 4, 2]); }
    "#;
    let sk = feature(
        "pt",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:front"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"p","x":20,"y":5}], "entities": [], "constraints": []
                })),
            ),
        ],
    );
    let place = |flip: bool| {
        feature(
            "sc",
            "script",
            "B",
            vec![
                ("source", ParamValue::Text(src.into())),
                ("placement", refs(&["plane:front"])),
                ("placement_axis", refs(&["spoint:pt:p"])),
                ("placement_angle", expr("90 deg")),
                ("placement_flip", ParamValue::Bool(flip)),
            ],
        )
    };
    for flip in [false, true] {
        let rg = regenerate(&doc(vec![sk.clone(), place(flip)], "40 mm"), "t", None).unwrap();
        assert_eq!(rg.status["sc"].status, "ok", "{:?}", rg.status["sc"]);
        let b = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
        // Front: x = X, y = Z, normal = -Y. Turned 90°: the block's X runs along world +Z,
        let close = |a: f64, b: f64| (a - b).abs() < 1e-6;
        // its Y along world -X, its Z along the normal (-Y). Flipped is a half turn about
        // that X: Y and Z reverse.
        assert!(
            close(b.min[2], 5.0) && close(b.max[2], 15.0),
            "{flip} {b:?}"
        );
        if flip {
            assert!(close(b.min[0], 20.0) && close(b.max[0], 24.0), "{b:?}");
            assert!(close(b.min[1], 0.0) && close(b.max[1], 2.0), "{b:?}");
        } else {
            assert!(close(b.min[0], 16.0) && close(b.max[0], 20.0), "{b:?}");
            assert!(close(b.min[1], -2.0) && close(b.max[1], 0.0), "{b:?}");
        }
    }
}

fn cylinder_sketch(r: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"o","x":0,"y":0},{"id":"e","x":r,"y":0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":r}],
        "constraints": [{"type":"fix","p":"o","x":0,"y":0}]
    })
}

fn shaft(depth: &str, radius: f64) -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(cylinder_sketch(radius))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr(depth)),
            ],
        ),
    ]
}

#[test]
fn cosmetic_thread_keeps_the_solid_and_records_the_callout() {
    let mut fs = shaft("20 mm", 3.0);
    let plain = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(plain.status["ex"].status, "ok", "{:?}", plain.status["ex"]);
    let volume = plain.bodies[0].shape.volume().unwrap();
    let expect = std::f64::consts::PI * 9.0 * 20.0;
    assert!((volume - expect).abs() < 1e-3, "{volume} vs {expect}");
    assert!(plain.threads().is_empty());

    fs.push(feature(
        "th",
        "thread",
        "C",
        vec![
            ("face", refs(&["face:ex.side.c1"])),
            ("designation", ParamValue::Text("M6x1".into())),
            ("length", expr("10 mm")),
            ("class", ParamValue::Text("6g".into())),
        ],
    ));
    let rg = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    assert!(rg.status["th"].message.is_none(), "{:?}", rg.status["th"]);
    let after = rg.bodies[0].shape.volume().unwrap();
    assert!(
        (after - volume).abs() < 1e-6,
        "volume changed {volume} → {after}"
    );

    let threads = rg.threads();
    assert_eq!(threads.len(), 1);
    let t = &threads[0];
    assert!(!t.internal, "a shaft is an external thread");
    assert_eq!(t.designation, "M6x1");
    assert_eq!(t.class, "6g");
    assert!((t.major - 6.0).abs() < 1e-9);
    assert!((t.minor - (6.0 - 1.226869)).abs() < 1e-6, "{}", t.minor);
    assert!((t.length - 10.0).abs() < 1e-6, "{}", t.length);
    assert!((t.face_radius - 3.0).abs() < 1e-6);
    assert!(
        t.draw_radius > t.face_radius,
        "the graphic sits outside the shaft"
    );
    assert!(t.arc.is_none(), "a full cylinder is not a partial face");

    let j = to_json(&rg, 1.0);
    let edges = j["bodies"][0]["edges"].as_array().unwrap();
    assert!(
        edges
            .iter()
            .any(|e| e["ref"].as_str().unwrap().starts_with("thread:th:")),
        "cosmetic curves are on the body"
    );
    assert_eq!(j["threads"].as_array().unwrap().len(), 1);

    // A later move rebuilds the graphic on the moved face.
    fs.push(feature(
        "mv",
        "transform",
        "D",
        vec![("bodies", refs(&["body:ex"])), ("dz", expr("5 mm"))],
    ));
    let moved = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert_eq!(moved.status["mv"].status, "ok", "{:?}", moved.status["mv"]);
    let mt = &moved.threads()[0];
    let z0 = mt.start[2].min(mt.end[2]);
    assert!(
        (z0 - 5.0).abs() < 1e-4,
        "thread should start at z=5, got {z0}"
    );
    assert!((mt.length - 10.0).abs() < 1e-4);
}

#[test]
fn cosmetic_thread_in_a_hole_is_internal() {
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    let before = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    let volume = before.bodies[0].shape.volume().unwrap();
    fs.push(feature(
        "th",
        "thread",
        "C",
        vec![
            ("face", refs(&["face:ex.side.c1"])),
            ("designation", ParamValue::Text("M10".into())),
            ("length", expr("10 mm")),
        ],
    ));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    let t = &rg.threads()[0];
    assert!(t.internal, "the plate's hole is an internal thread");
    assert_eq!(t.designation, "M10x1.5");
    assert!(
        (t.cosmetic_radius - 5.0).abs() < 1e-6,
        "{}",
        t.cosmetic_radius
    );
    assert!(
        t.draw_radius < t.face_radius,
        "the graphic sits in the hole"
    );
    assert!((rg.bodies[0].shape.volume().unwrap() - volume).abs() < 1e-6);
}

#[test]
fn cosmetic_thread_rejects_a_flat_face_and_a_bad_size() {
    let mut flat = base_features("region:sk:l1+l2+l3+l4-c1");
    flat.push(feature(
        "th",
        "thread",
        "C",
        vec![
            ("face", refs(&["face:ex.end"])),
            ("designation", ParamValue::Text("M6x1".into())),
        ],
    ));
    let rg = regenerate(&doc(flat, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "error");
    let msg = rg.status["th"].message.as_deref().unwrap();
    assert!(msg.contains("not a cylinder"), "{msg}");
    assert!(!msg.contains("no geometry change"), "{msg}");
    assert!(rg.threads().is_empty());

    let mut bad = shaft("20 mm", 3.0);
    bad.push(feature(
        "th",
        "thread",
        "C",
        vec![
            ("face", refs(&["face:ex.side.c1"])),
            ("designation", ParamValue::Text("nope".into())),
        ],
    ));
    let rg = regenerate(&doc(bad, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "error");
    assert!(rg.status["th"].message.as_deref().unwrap().contains("M6x1"));
    assert!(rg.threads().is_empty());
}

#[test]
fn plane_methods_offset_mid_three_point_and_point_plane() {
    let mut fs = vec![
        feature(
            "off",
            "plane",
            "A",
            vec![
                ("reference", refs(&["plane:top"])),
                ("offset", expr("20 mm")),
            ],
        ),
        feature(
            "mid",
            "plane",
            "B",
            vec![
                ("method", ParamValue::Choice("mid".into())),
                ("sides", refs(&["plane:top", "feature:off"])),
            ],
        ),
    ];
    let rg = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["off"].status, "ok", "{:?}", rg.status["off"]);
    assert_eq!(rg.status["mid"].status, "ok", "{:?}", rg.status["mid"]);
    assert!((rg.planes["off"].origin[2] - 20.0).abs() < 1e-9);
    assert!((rg.planes["mid"].origin[2] - 10.0).abs() < 1e-9);

    fs = base_features("region:sk:l1+l2+l3+l4-c1");
    fs.push(feature(
        "tri",
        "plane",
        "C",
        vec![
            ("method", ParamValue::Choice("three_point".into())),
            (
                "points",
                refs(&["spoint:sk:a", "spoint:sk:b", "spoint:sk:c"]),
            ),
        ],
    ));
    fs.push(feature(
        "pp",
        "plane",
        "D",
        vec![
            ("method", ParamValue::Choice("point_plane".into())),
            ("point", refs(&["spoint:sk:h"])),
            ("reference", refs(&["plane:front"])),
        ],
    ));
    fs.push(feature(
        "ang",
        "plane",
        "E",
        vec![
            ("method", ParamValue::Choice("angled".into())),
            ("axis", refs(&["axis:x"])),
            ("reference", refs(&["plane:top"])),
            ("angle", expr("90 deg")),
        ],
    ));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["tri"].status, "ok", "{:?}", rg.status["tri"]);
    assert_eq!(rg.status["pp"].status, "ok", "{:?}", rg.status["pp"]);
    assert_eq!(rg.status["ang"].status, "ok", "{:?}", rg.status["ang"]);
    assert!((rg.planes["tri"].n[2].abs() - 1.0).abs() < 1e-6);
    assert!((rg.planes["pp"].origin[1] - 10.0).abs() < 1e-6);
    assert!(rg.planes["ang"].n[1].abs() > 0.99);
}

#[test]
fn tangent_plane_on_cylinder_works_at_angle_flipped_and_rejects_flat_face() {
    // Extrude a vertical cylinder (radius 15 mm, height 30 mm) along +Z from plane:top.
    let cyl_sketch = json!({
        "points": [
            { "id": "o", "x": 0, "y": 0 }
        ],
        "entities": [
            { "type": "circle", "id": "c1", "center": "o", "r": 15 }
        ],
        "constraints": [
            { "type": "fix", "p": "o", "x": 0, "y": 0 }
        ]
    });
    let base = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(cyl_sketch)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr("30 mm")),
                ("operation", ParamValue::Choice("new".into())),
            ],
        ),
    ];
    let first = regenerate(&doc(base.clone(), "30 mm"), "t", None).unwrap();
    let body = &first.bodies[0];
    let descs = body.shape.faces().unwrap();
    let cyl_idx = descs
        .iter()
        .position(|d| d.surface == gc_occt::SurfaceType::Cylinder)
        .expect("cylinder face");
    let flat_idx = descs
        .iter()
        .position(|d| d.surface == gc_occt::SurfaceType::Plane)
        .expect("planar cap face");
    let cyl_face = format!("face:{}", body.faces[cyl_idx]);
    let flat_face = format!("face:{}", body.faces[flat_idx]);

    let mut fs = base;
    fs.push(feature(
        "tp0",
        "plane",
        "C",
        vec![
            ("method", ParamValue::Choice("tangent".into())),
            ("face", refs(&[&cyl_face])),
            ("reference", refs(&["plane:top"])),
            ("angle", expr("0 deg")),
        ],
    ));
    fs.push(feature(
        "tp90",
        "plane",
        "D",
        vec![
            ("method", ParamValue::Choice("tangent".into())),
            ("face", refs(&[&cyl_face])),
            ("reference", refs(&["plane:right"])),
            ("angle", expr("90 deg")),
        ],
    ));
    fs.push(feature(
        "tp_flip",
        "plane",
        "E",
        vec![
            ("method", ParamValue::Choice("tangent".into())),
            ("face", refs(&[&cyl_face])),
            ("reference", refs(&["plane:right"])),
            ("angle", expr("0 deg")),
            ("flip", ParamValue::Bool(true)),
        ],
    ));
    fs.push(feature(
        "tp_bad",
        "plane",
        "F",
        vec![
            ("method", ParamValue::Choice("tangent".into())),
            ("face", refs(&[&flat_face])),
        ],
    ));

    let rg = regenerate(&doc(fs, "30 mm"), "t", None).unwrap();
    assert_eq!(rg.status["tp0"].status, "ok", "{:?}", rg.status["tp0"]);
    assert_eq!(rg.status["tp90"].status, "ok", "{:?}", rg.status["tp90"]);
    assert_eq!(
        rg.status["tp_flip"].status, "ok",
        "{:?}",
        rg.status["tp_flip"]
    );
    assert_eq!(rg.status["tp_bad"].status, "error");

    // tp0: tangent at x = +15, z ≈ 15, normal = +X
    assert!((rg.planes["tp0"].origin[0] - 15.0).abs() < 1e-6);
    assert!((rg.planes["tp0"].n[0] - 1.0).abs() < 1e-6);
    // tp90: rotated 90° from +X around +Z -> tangent at y = +15, normal = +Y
    assert!((rg.planes["tp90"].origin[1] - 15.0).abs() < 1e-6);
    assert!((rg.planes["tp90"].n[1] - 1.0).abs() < 1e-6);
    // tp_flip: opposite side of Right -> tangent at x = -15, normal = -X
    assert!((rg.planes["tp_flip"].origin[0] + 15.0).abs() < 1e-6);
    assert!((rg.planes["tp_flip"].n[0] + 1.0).abs() < 1e-6);
}

/// Sketch + extrude of one region, regenerated; returns the regen result.
fn extrude_sketch(
    geometry: serde_json::Value,
    region: &str,
    depth: &str,
) -> gc_features::regen::Regen {
    let features = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(geometry)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![("profiles", refs(&[region])), ("depth", expr(depth))],
        ),
    ];
    let rg = regenerate(&doc(features, "40 mm"), "t", None).unwrap();
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    assert_eq!(rg.bodies.len(), 1);
    rg
}

#[test]
fn extrude_ellipse_names_its_side_face() {
    // Major radius 20 (slanted), minor 10, fully constrained.
    let g = json!({
        "points": [{"id":"c","x":0,"y":0},{"id":"m","x":16,"y":12}],
        "entities": [{"type":"ellipse","id":"e1","center":"c","major":"m","ratio":0.4}],
        "constraints": [
            {"type":"fix","p":"c","x":0,"y":0},
            {"type":"major_radius","ellipse":"e1","r":20},
            {"type":"minor_radius","ellipse":"e1","r":10}
        ]
    });
    let rg = extrude_sketch(g, "region:sk:e1", "5 mm");
    let v = rg.bodies[0].shape.volume().unwrap();
    let expect = 5.0 * std::f64::consts::PI * 200.0;
    assert!(((v - expect) / expect).abs() < 1e-6, "{v} vs {expect}");
    let names = &rg.bodies[0].faces;
    for n in ["ex.start", "ex.end", "ex.side.e1"] {
        assert!(names.iter().any(|x| x == n), "missing {n} in {names:?}");
    }
}

#[test]
fn extrude_spline_and_line_profile() {
    let g = json!({
        "points": [
            {"id":"p0","x":0,"y":0},{"id":"p1","x":10,"y":25},{"id":"p2","x":22,"y":8},
            {"id":"p3","x":30,"y":30},{"id":"p4","x":40,"y":0}
        ],
        "entities": [
            {"type":"spline","id":"sp","points":["p0","p1","p2","p3","p4"],"interpolate":true},
            {"type":"line","id":"base","p1":"p4","p2":"p0"}
        ],
        "constraints": [{"type":"fix","p":"p0","x":0,"y":0}]
    });
    let sk: gc_sketch::Sketch = serde_json::from_value(g.clone()).unwrap();
    let regions = gc_sketch::regions::regions(&sk, &[]);
    assert!(!regions.is_empty());
    let r = &regions[0];
    let rg = extrude_sketch(g, &format!("region:sk:{}", r.id), "4 mm");
    let v = rg.bodies[0].shape.volume().unwrap();
    let expect = r.area * 4.0;
    assert!(((v - expect) / expect).abs() < 1e-6, "{v} vs {expect}");
    let names = &rg.bodies[0].faces;
    for n in ["ex.side.sp", "ex.side.base"] {
        assert!(names.iter().any(|x| x == n), "missing {n} in {names:?}");
    }

    // An elliptical arc closed by a line, too.
    let g = json!({
        "points": [{"id":"c","x":0,"y":0},{"id":"m","x":20,"y":0},{"id":"s","x":20,"y":0},{"id":"e","x":-20,"y":0}],
        "entities": [
            {"type":"elliptical_arc","id":"ea","center":"c","major":"m","ratio":0.5,"start":"s","end":"e"},
            {"type":"line","id":"d","p1":"e","p2":"s"}
        ],
        "constraints": []
    });
    let rg = extrude_sketch(g, "region:sk:d+ea", "2 mm");
    let v = rg.bodies[0].shape.volume().unwrap();
    let expect = 2.0 * std::f64::consts::PI * 100.0;
    assert!(((v - expect) / expect).abs() < 1e-6, "{v} vs {expect}");
}

#[test]
fn document_variables_drive_part_studios_and_local_ones_shadow_them() {
    let hole = std::f64::consts::PI * 25.0;
    let mut feats = base_features("region:sk:l1+l2+l3+l4-c1");
    feats[1].params.insert("depth".into(), expr("thick"));
    // The studio's `w` uses a document variable; `thick` is only in the document.
    let mut d = doc(feats, "plate_w");
    d.variables.insert("plate_w".into(), "50 mm".into());
    d.variables.insert("thick".into(), "8 mm".into());
    let rg = regenerate(&d, "t", None).unwrap();
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    let v = rg.bodies[0].shape.volume().unwrap();
    let expect = (50.0 * 20.0 - hole) * 8.0;
    assert!((v - expect).abs() < 1e-3, "{v} vs {expect}");

    // Changing the document variable rebuilds the Component with the new value.
    d.variables.insert("thick".into(), "4 mm".into());
    let v = regenerate(&d, "t", None).unwrap().bodies[0]
        .shape
        .volume()
        .unwrap();
    let expect = (50.0 * 20.0 - hole) * 4.0;
    assert!((v - expect).abs() < 1e-3, "{v} vs {expect}");

    // A Component variable of the same name shadows the document's.
    let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind else {
        panic!()
    };
    ps.variables.insert("thick".into(), "6 mm".into());
    ps.configurations.insert(
        "Thin".into(),
        [("thick".to_string(), "2 mm".to_string())].into(),
    );
    let v = regenerate(&d, "t", None).unwrap().bodies[0]
        .shape
        .volume()
        .unwrap();
    let expect = (50.0 * 20.0 - hole) * 6.0;
    assert!((v - expect).abs() < 1e-3, "{v} vs {expect}");
    // And a configuration still overrides the local value.
    let rg = gc_features::regen::regenerate_config(&d, "t", None, Some("Thin")).unwrap();
    let v = rg.bodies[0].shape.volume().unwrap();
    let expect = (50.0 * 20.0 - hole) * 2.0;
    assert!((v - expect).abs() < 1e-3, "{v} vs {expect}");

    // Without the document variable the feature fails and says why.
    d.variables.remove("plate_w");
    let rg = regenerate(&d, "t", None).unwrap();
    let sk = &rg.status["sk"];
    assert_ne!(sk.status, "ok", "{:?}", rg.status);
}

#[test]
fn sketch_on_an_explicit_frame() {
    // A plane given as numbers: origin (5, 0, 7), normal +Z, x along +X. The
    // plate lands there with nothing else in the Component to lean on.
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    fs[0]
        .params
        .insert("plane".into(), refs(&["frame:5,0,7;0,0,1;1,0,0"]));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    let b = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    let close = |a: f64, e: f64| (a - e).abs() < 1e-3;
    assert!(close(b.min[0], 5.0) && close(b.max[0], 45.0), "{b:?}");
    assert!(close(b.min[2], 7.0) && close(b.max[2], 17.0), "{b:?}");
    // A tilted frame: normal +Y, so the plate stands up and the extrude runs along +Y.
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    fs[0]
        .params
        .insert("plane".into(), refs(&["frame:0,3,0;0,1,0;1,0,0"]));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    let b = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!(close(b.min[1], 3.0) && close(b.max[1], 13.0), "{b:?}");
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration (regen/cache.rs) gives exactly a full rebuild's
/// result: a plate with a hole, a fillet found by name, a counterbored hole,
/// a chamfer, a shell and a pattern of the hole. (The shell comes before the
/// pattern: the two ⌀10 counterbores 6 mm apart overlap and break out of the
/// plate, which OCCT's offset cannot follow; shelled after them, the plate used
/// to "rebuild" through face-by-face thickening with walls under 1.45 mm.)
#[test]
fn incremental_matches_full_rebuild_plate_fillet_hole_pattern_shell() {
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    let first = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    let target = edge_names(&first.bodies[0])
        .into_iter()
        .find(|n| n.contains("ex.end") && n.contains("ex.side.l2"))
        .expect("top-right edge");
    fs.push(feature(
        "fi",
        "fillet",
        "C",
        vec![
            ("edges", refs(&[&format!("edge:{target}")])),
            ("radius", expr("3 mm")),
        ],
    ));
    fs.push(feature(
        "ho",
        "hole",
        "D",
        vec![
            ("points", refs(&["spoint:sk:h"])),
            ("type", ParamValue::Choice("clearance".into())),
            ("size", ParamValue::Text("M5".into())),
            ("style", ParamValue::Choice("counterbore".into())),
        ],
    ));
    fs.push(feature(
        "lp",
        "linear_pattern",
        "E",
        vec![
            ("targets", refs(&["feature:ho"])),
            ("direction", refs(&["axis:y"])),
            ("count", expr("2")),
            ("spacing", expr("6 mm")),
        ],
    ));
    fs.push(feature(
        "ch",
        "chamfer",
        "D2",
        vec![
            ("edges", refs(&["edge:ex.end|ex.side.l4"])),
            ("distance", expr("1 mm")),
        ],
    ));
    fs.push(feature(
        "sh",
        "shell",
        "D5",
        vec![
            ("faces", refs(&["face:ex.start"])),
            ("thickness", expr("1.5 mm")),
        ],
    ));
    let d = doc(fs, "40 mm");
    let rg = regenerate(&d, "t", None).unwrap();
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    incremental::deterministic(&d, "t");
    let mut d2 = d.clone();
    if let TabKind::PartStudio(ps) = &mut d2.tabs.get_mut("t").unwrap().kind {
        ps.variables.insert("w".into(), "42.8 mm".into());
    }
    incremental::deterministic(&d2, "t");
    let s = incremental::check(&d, "t", &[]);
    assert!(s.reused > s.rebuilt, "{s:?}");
}

#[test]
fn chamfer_refusal_reports_largest_working_size() {
    let tube_sketch = json!({
        "points": [{"id":"c","x":0,"y":0}],
        "entities": [
            {"type":"circle","id":"od","center":"c","r":16.9},
            {"type":"circle","id":"id","center":"c","r":14.9}
        ],
        "constraints": []
    });
    let mut fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(tube_sketch)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:od-id"])),
                ("depth", expr("20 mm")),
            ],
        ),
    ];
    let first = regenerate(&doc(fs.clone(), "40 mm"), "t", None).unwrap();
    let outer_top = edge_names(&first.bodies[0])
        .into_iter()
        .find(|n| n.contains("ex.end") && n.contains("od"))
        .expect("outer top edge");
    fs.push(feature(
        "ch",
        "chamfer",
        "C",
        vec![
            ("edges", refs(&[&format!("edge:{outer_top}")])),
            ("distance", expr("2 mm")),
        ],
    ));
    let rg = regenerate(&doc(fs, "40 mm"), "t", None).unwrap();
    assert_eq!(rg.status["ch"].status, "error");
    let msg = rg.status["ch"]
        .message
        .as_ref()
        .expect("chamfer of exact 2 mm wall width fails in OCCT");
    eprintln!("chamfer diagnostic: {msg}");
    assert!(
        msg.contains("Chamfer 2 mm refused")
            && msg.contains("1.99 mm")
            && msg.contains("Nearest legal:"),
        "unexpected chamfer diagnostic: {msg}"
    );
}
