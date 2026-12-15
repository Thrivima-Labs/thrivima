//! R7-I: DFM checks on purpose-built parts, against hand-calculated limits.
//! Each check catches its issue, the fixed variant passes, and applying the
//! fix hint the check returns (as the ai-core planner does) clears it.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::dfm::{self, DfmRequest};
use gc_features::regen::{edge_names, regenerate, Regen};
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
fn poly(pts: &[(f64, f64)], circles: &[(f64, f64, f64)]) -> Value {
    let mut points: Vec<Value> = pts
        .iter()
        .enumerate()
        .map(|(i, (x, y))| json!({"id": format!("p{i}"), "x": x, "y": y}))
        .collect();
    let mut entities: Vec<Value> = (0..pts.len()).map(|i| json!({"type":"line","id":format!("l{}", i + 1),"p1":format!("p{i}"),"p2":format!("p{}", (i + 1) % pts.len())})).collect();
    for (i, (x, y, r)) in circles.iter().enumerate() {
        points.push(json!({"id": format!("k{i}"), "x": x, "y": y}));
        entities
            .push(json!({"type":"circle","id": format!("c{i}"),"center": format!("k{i}"),"r": r}));
    }
    json!({ "points": points, "entities": entities, "constraints": [] })
}
fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Value {
    poly(&[(x0, y0), (x1, y0), (x1, y1), (x0, y1)], &[])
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
fn ps(d: &mut Document) -> &mut PartStudio {
    match &mut d.tabs.get_mut("t").unwrap().kind {
        TabKind::PartStudio(p) => p,
        _ => unreachable!(),
    }
}
fn made_by(d: &mut Document, part: &str, process: &str, material: Option<&str>) {
    let mut v = json!({ "made_by": process });
    if let Some(m) = material {
        v["material"] = json!(m);
    }
    ps(d)
        .collections
        .entry("parts".into())
        .or_default()
        .insert(part.into(), v);
}
fn rebuild(d: &Document) -> Regen {
    let rg = regenerate(d, "t", None).unwrap();
    for (id, s) in &rg.status {
        assert_ne!(s.status, "error", "{id}: {:?}", s.message);
    }
    rg
}
fn run(d: &Document, req: Value) -> Value {
    let rg = rebuild(d);
    let r: DfmRequest = serde_json::from_value(
        json!({ "fresh": true })
            .as_object()
            .unwrap()
            .clone()
            .into_iter()
            .chain(req.as_object().unwrap().clone())
            .collect::<serde_json::Map<_, _>>()
            .into(),
    )
    .unwrap();
    dfm::run(&rg, d, "t", &r, &mut |_| true).unwrap()
}
fn issues<'a>(out: &'a Value, check: &str) -> Vec<&'a Value> {
    out["issues"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["check"] == check)
        .collect()
}
fn close(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() <= tol, "{a} vs {b}");
}
/// Apply a `set_param` / `add_feature` fix hint to the document, as ai-core's planner does.
fn apply_fix(d: &mut Document, fix: &Value, order: &str) {
    match fix["kind"].as_str().unwrap() {
        "set_param" => {
            let f = ps(d)
                .features
                .get_mut(fix["feature"].as_str().unwrap())
                .unwrap();
            f.params.insert(
                fix["key"].as_str().unwrap().into(),
                expr(fix["value"].as_str().unwrap()),
            );
        }
        "add_feature" => {
            let kind = fix["feature_kind"].as_str().unwrap();
            let mut params = Vec::new();
            for (k, v) in fix["params"].as_object().unwrap() {
                let pv = match v {
                    Value::Array(a) => ParamValue::Refs(
                        a.iter().map(|x| x.as_str().unwrap().to_string()).collect(),
                    ),
                    Value::String(s) => expr(s),
                    _ => panic!("{v}"),
                };
                params.push((k.as_str(), pv));
            }
            let id = format!("fix{order}");
            let f = feature(&id, kind, order, params);
            ps(d).features.insert(id, f);
        }
        "set_profile" => {
            let mut prof = ps(d)
                .collections
                .get("dfm")
                .and_then(|c| c.get("profile"))
                .cloned()
                .unwrap_or(json!({}));
            prof[fix["key"].as_str().unwrap()] = fix["value"].clone();
            ps(d)
                .collections
                .entry("dfm".into())
                .or_default()
                .insert("profile".into(), prof);
        }
        other => panic!("no automatic fix: {other} ({fix})"),
    }
}

// ------------------------------------------------------------------ moulding

/// A 40 × 30 × 20 box (centred on the origin), open at the top, shelled to `wall`, drafted `draft`.
fn moulded_box(draft: &str, wall: &str) -> Document {
    let mut d = doc(vec![
        sketch("sk", "A", "plane:top", rect(-20.0, -15.0, 20.0, 15.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "20 mm", draft),
        feature(
            "sh",
            "shell",
            "C",
            vec![("faces", refs(&["face:ex.end"])), ("thickness", expr(wall))],
        ),
    ]);
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "injection_molding", Some("ABS"));
    d
}

#[test]
fn moulded_box_with_square_walls_and_a_thin_shell_fails_draft_and_wall() {
    let d = moulded_box("0 deg", "0.6 mm");
    let out = run(&d, json!({}));
    assert_eq!(out["parts"][0]["process_source"], "made_by");
    // Draft: the four outside walls and the four inside walls stand at 0° (< 0.5°: errors).
    let draft = issues(&out, "im.draft");
    assert_eq!(draft.len(), 8, "{draft:#?}");
    for i in &draft {
        assert_eq!(i["severity"], "error");
        close(i["measured"].as_f64().unwrap(), 0.0, 1e-6);
        assert_eq!(i["limit"], 0.5);
        assert_eq!(i["source"]["publisher"], "Protolabs");
        // Every wall traces back to the extrude's draft parameter.
        assert_eq!(i["fix"]["kind"], "set_param", "{}", i["fix"]);
        assert_eq!(i["fix"]["feature"], "ex");
        assert_eq!(i["fix"]["value"], "2 deg");
    }
    // Wall: 0.6 mm against ABS's 0.045 in = 1.143 mm.
    let wall = issues(&out, "im.wall");
    let thin: Vec<_> = wall.iter().filter(|i| i["rule"] == "wall_min").collect();
    assert!(thin.len() >= 5, "{wall:#?}");
    for i in &thin {
        close(i["measured"].as_f64().unwrap(), 0.6, 2e-3);
        assert_eq!(i["limit"], 1.143);
        assert_eq!(i["fix"]["kind"], "set_param");
        assert_eq!(i["fix"]["feature"], "sh");
        assert_eq!(i["fix"]["value"], "1.2 mm");
    }
    assert_eq!(out["gate"]["mode"], "warn");
    assert!(out["summary"]["errors"].as_u64().unwrap() >= 13);
    // Ids are stable across runs.
    let again = run(&d, json!({}));
    assert_eq!(
        issues(&again, "im.draft")
            .iter()
            .map(|i| i["id"].clone())
            .collect::<Vec<_>>(),
        draft.iter().map(|i| i["id"].clone()).collect::<Vec<_>>()
    );
}

#[test]
fn moulded_box_fixed_passes_and_the_fix_plans_clear_it() {
    let good = moulded_box("2 deg", "1.5 mm");
    let out = run(&good, json!({ "checks": ["im.draft", "im.wall"] }));
    assert!(
        issues(&out, "im.draft").is_empty(),
        "{:#?}",
        issues(&out, "im.draft")
    );
    assert!(
        issues(&out, "im.wall")
            .iter()
            .all(|i| i["rule"] != "wall_min"),
        "{:#?}",
        issues(&out, "im.wall")
    );
    // Apply the hints the bad box returned: draft 2° on ex, shell 1.2 mm.
    let mut d = moulded_box("0 deg", "0.6 mm");
    let out = run(&d, json!({ "checks": ["im.draft", "im.wall"] }));
    let fd = issues(&out, "im.draft")[0]["fix"].clone();
    let fw = issues(&out, "im.wall")
        .iter()
        .find(|i| i["rule"] == "wall_min")
        .unwrap()["fix"]
        .clone();
    apply_fix(&mut d, &fd, "X");
    apply_fix(&mut d, &fw, "Y");
    let after = run(&d, json!({ "checks": ["im.draft", "im.wall"] }));
    assert!(
        issues(&after, "im.draft").is_empty(),
        "{:#?}",
        issues(&after, "im.draft")
    );
    assert!(issues(&after, "im.wall")
        .iter()
        .all(|i| i["rule"] != "wall_min"));
}

#[test]
fn rib_thicker_than_sixty_percent_of_the_wall_is_flagged_and_thinned() {
    // A 1.5 mm shelled box with a 1.2 mm rib across it: 1.2 / 1.5 = 0.8 > 0.6.
    let mut d = moulded_box("2 deg", "1.5 mm");
    ps(&mut d).features.insert(
        "rs".into(),
        sketch(
            "rs",
            "D",
            "plane:front",
            poly(&[(-18.0, 6.0), (18.0, 6.0)], &[]),
        ),
    );
    let mk = |t: &str| {
        feature(
            "rib",
            "rib",
            "E",
            vec![
                ("profiles", refs(&["sline:rs:l1"])),
                ("thickness", expr(t)),
                ("direction", choice("parallel")),
            ],
        )
    };
    // A two-point polyline closes on itself in poly(); keep only l1.
    if let Some(f) = ps(&mut d).features.get_mut("rs") {
        f.params.insert("geometry".into(), ParamValue::Json(json!({ "points": [{"id":"p0","x":-18.0,"y":6.0},{"id":"p1","x":18.0,"y":6.0}], "entities": [{"type":"line","id":"l1","p1":"p0","p2":"p1"}], "constraints": [] })));
    }
    ps(&mut d).features.insert("rib".into(), mk("1.2 mm"));
    let out = run(&d, json!({ "checks": ["im.rib"], "tier": "cheap" }));
    let rib = issues(&out, "im.rib");
    assert_eq!(rib.len(), 1, "{:#?}", out["checks"]);
    close(rib[0]["measured"].as_f64().unwrap(), 0.8, 1e-4);
    assert_eq!(rib[0]["limit"], 0.6);
    assert_eq!(rib[0]["fix"]["value"], "0.9 mm");
    apply_fix(&mut d, &rib[0]["fix"].clone(), "Z");
    let after = run(&d, json!({ "checks": ["im.rib"], "tier": "cheap" }));
    assert!(issues(&after, "im.rib").is_empty());
}

// ------------------------------------------------------------------ milling

/// A 60 × 40 × 20 block with a 30 × 20 × 6 pocket whose vertical corners are filleted `r`.
fn pocket(r: &str) -> (Document, Regen) {
    let mut d = doc(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 60.0, 40.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "20 mm", "0 deg"),
        sketch("ps", "C", "face:ex.end", rect(-15.0, -10.0, 15.0, 10.0)),
        extrude(
            "cut",
            "D",
            "region:ps:l1+l2+l3+l4",
            "remove",
            "6 mm",
            "0 deg",
        ),
    ]);
    let rg = rebuild(&d);
    let b = &rg.bodies[0];
    let corners: Vec<String> = edge_names(b)
        .into_iter()
        .filter(|n| n.matches("cut.side").count() == 2)
        .map(|n| format!("edge:{n}"))
        .collect();
    assert_eq!(corners.len(), 4, "{:?}", edge_names(b));
    let cr: Vec<&str> = corners.iter().map(String::as_str).collect();
    ps(&mut d).features.insert(
        "fi".into(),
        feature(
            "fi",
            "fillet",
            "E",
            vec![("edges", refs(&cr)), ("radius", expr(r))],
        ),
    );
    let rg = rebuild(&d);
    made_by(
        &mut d,
        &rg.bodies[0].id,
        "cnc_milling",
        Some("Aluminium 6061"),
    );
    (d, rg)
}

#[test]
fn cnc_pocket_with_r1_corners_fails_against_a_6mm_cutter() {
    let (mut d, _) = pocket("1 mm");
    let out = run(&d, json!({ "checks": ["cnc.corner"] }));
    let c = issues(&out, "cnc.corner");
    assert_eq!(c.len(), 4, "{c:#?}");
    for i in &c {
        assert_eq!(i["severity"], "error");
        close(i["measured"].as_f64().unwrap(), 1.0, 1e-6);
        assert_eq!(i["limit"], 3.0);
        assert_eq!(i["fix"]["kind"], "set_param");
        assert_eq!(i["fix"]["feature"], "fi");
        assert_eq!(i["fix"]["value"], "3.2 mm");
    }
    apply_fix(&mut d, &c[0]["fix"].clone(), "F");
    let after = run(&d, json!({ "checks": ["cnc.corner", "cnc.reach"] }));
    assert!(
        issues(&after, "cnc.corner").is_empty(),
        "{:#?}",
        issues(&after, "cnc.corner")
    );
    // Ø6 tool, 6 mm deep: 1× its diameter, well inside 4×.
    assert!(issues(&after, "cnc.reach").is_empty());
}

#[test]
fn cnc_corners_are_checked_against_the_cam_tool_library() {
    // With a Ø4 flat end mill in a CAM tab that machines this Component, R1 < R2 still fails, R2.5 passes.
    for (r, n) in [("1 mm", 4), ("2.5 mm", 0)] {
        let (mut d, _) = pocket(r);
        let mut cam = gc_core::model::DataTab::default();
        cam.collections.entry("setups".into()).or_default().insert(
            "s1".into(),
            json!({ "name": "Op1", "source": { "tab": "t" } }),
        );
        cam.collections.entry("tools".into()).or_default().insert(
            "t1".into(),
            json!({ "name": "Ø4 flat", "kind": "flat", "diameter": 4.0, "stickout": 20.0 }),
        );
        d.tabs.insert(
            "cam".into(),
            Tab {
                id: "cam".into(),
                name: "CAM".into(),
                order: "W".into(),
                kind: TabKind::Cam(cam),
            },
        );
        let out = run(&d, json!({ "checks": ["cnc.corner"] }));
        let c = issues(&out, "cnc.corner");
        assert_eq!(c.len(), n, "{r}: {c:#?}");
        if n > 0 {
            assert_eq!(c[0]["limit"], 2.0);
            assert!(c[0]["message"].as_str().unwrap().contains("Ø4 flat"));
        }
        assert_eq!(out["cutters"][0]["diameter"], 4.0);
    }
}

#[test]
fn cnc_holes_deeper_than_ten_diameters_are_errors() {
    // Ø2 hole 25 mm deep in a 30 mm block: 12.5×.
    let mut d = doc(vec![
        sketch(
            "sk",
            "A",
            "plane:top",
            poly(
                &[(0.0, 0.0), (20.0, 0.0), (20.0, 20.0), (0.0, 20.0)],
                &[(10.0, 10.0, 1.0)],
            ),
        ),
        extrude(
            "ex",
            "B",
            "region:sk:l1+l2+l3+l4-c0",
            "new",
            "25 mm",
            "0 deg",
        ),
    ]);
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "cnc_milling", None);
    let out = run(&d, json!({ "checks": ["cnc.hole"] }));
    let h = issues(&out, "cnc.hole");
    assert_eq!(h.len(), 1, "{h:#?}");
    close(h[0]["measured"].as_f64().unwrap(), 12.5, 1e-6);
    assert_eq!(h[0]["severity"], "error");
    assert_eq!(h[0]["limit"], 10.0);
    assert_eq!(h[0]["source"]["publisher"], "Protolabs Network (Hubs)");
}

// ------------------------------------------------------------------ printing

/// An L in the Front plane, extruded 10 mm: a 15 mm cantilever with a flat
/// underside 10 mm above the bed (overhang 90°), or sloped at 45° when `fixed`.
fn bracket(fixed: bool) -> Document {
    let pts: Vec<(f64, f64)> = if fixed {
        vec![(0.0, 0.0), (10.0, 0.0), (25.0, 15.0), (0.0, 15.0)]
    } else {
        vec![
            (0.0, 0.0),
            (10.0, 0.0),
            (10.0, 10.0),
            (25.0, 10.0),
            (25.0, 15.0),
            (0.0, 15.0),
        ]
    };
    let region = format!(
        "region:sk:{}",
        (1..=pts.len())
            .map(|i| format!("l{i}"))
            .collect::<Vec<_>>()
            .join("+")
    );
    let mut d = doc(vec![
        sketch("sk", "A", "plane:front", poly(&pts, &[])),
        extrude("ex", "B", &region, "new", "10 mm", "0 deg"),
    ]);
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "fdm", Some("PLA"));
    d
}

#[test]
fn fdm_overhang_is_found_and_a_45_degree_slope_passes() {
    let mut d = bracket(false);
    let out = run(&d, json!({ "checks": ["fdm.overhang"] }));
    let o = issues(&out, "fdm.overhang");
    assert_eq!(o.len(), 1, "{o:#?}");
    close(o[0]["measured"].as_f64().unwrap(), 90.0, 1e-6);
    assert_eq!(o[0]["limit"], 45.0);
    assert_eq!(o[0]["severity"], "warning");
    let good = run(&bracket(true), json!({ "checks": ["fdm.overhang"] }));
    assert!(
        issues(&good, "fdm.overhang").is_empty(),
        "{:#?}",
        issues(&good, "fdm.overhang")
    );
    // The fix turns the print: a build direction with no overhang.
    let fix = o[0]["fix"].clone();
    assert_eq!(fix["kind"], "set_profile", "{fix}");
    apply_fix(&mut d, &fix, "Q");
    let after = run(&d, json!({ "checks": ["fdm.overhang"] }));
    assert!(
        issues(&after, "fdm.overhang").is_empty(),
        "{:#?}",
        issues(&after, "fdm.overhang")
    );
}

#[test]
fn fdm_build_volume_and_small_holes() {
    // 300 × 20 × 10 does not fit 250 × 210 × 220 as modelled nor turned; a Ø1 hole is under Ø2.
    let mut d = doc(vec![
        sketch(
            "sk",
            "A",
            "plane:top",
            poly(
                &[(0.0, 0.0), (300.0, 0.0), (300.0, 20.0), (0.0, 20.0)],
                &[(10.0, 10.0, 0.5)],
            ),
        ),
        extrude(
            "ex",
            "B",
            "region:sk:l1+l2+l3+l4-c0",
            "new",
            "10 mm",
            "0 deg",
        ),
    ]);
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "fdm", None);
    let out = run(&d, json!({ "checks": ["fdm.fit", "fdm.feature"] }));
    let fit = issues(&out, "fdm.fit");
    assert_eq!(fit.len(), 1);
    assert_eq!(fit[0]["severity"], "error");
    close(fit[0]["measured"].as_f64().unwrap(), 300.0, 1e-3);
    assert_eq!(fit[0]["limit"], 250.0);
    let small = issues(&out, "fdm.feature");
    assert_eq!(small.len(), 1, "{small:#?}");
    close(small[0]["measured"].as_f64().unwrap(), 1.0, 1e-6);
    assert_eq!(small[0]["limit"], 2.0);
    assert_eq!(small[0]["fix"]["kind"], "add_feature");
    assert_eq!(small[0]["fix"]["params"]["distance"], "-0.5 mm");
    // 240 × 20 × 10 fits as modelled.
    let ok = doc(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 240.0, 20.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "10 mm", "0 deg"),
    ]);
    let out = run(&ok, json!({ "processes": ["fdm"], "checks": ["fdm.fit"] }));
    assert!(issues(&out, "fdm.fit").is_empty());
    assert_eq!(out["parts"][0]["process_source"], "request");
}

// ------------------------------------------------------------------ sheet metal

/// 60 × 40 base, t = 2, r = 2, with a 15 mm flange on the right edge
/// (material inside: the bend starts at x = 60 - t - r = 56) and a Ø4 hole at x = `hx`.
fn sheet(hx: f64) -> Document {
    let mut d = doc(vec![
        sketch(
            "sk",
            "A",
            "plane:top",
            poly(
                &[(0.0, 0.0), (60.0, 0.0), (60.0, 40.0), (0.0, 40.0)],
                &[(hx, 20.0, 2.0)],
            ),
        ),
        feature(
            "sm",
            "sheet_metal",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4-c0"])),
                ("thickness", expr("2 mm")),
                ("bend_radius", expr("2 mm")),
                ("k_factor", expr("0.44")),
            ],
        ),
    ]);
    let rg = rebuild(&d);
    let b = rg.bodies.iter().find(|b| b.sheet.is_some()).unwrap();
    let e = edge_names(b)
        .into_iter()
        .find(|n| n.contains("sm.end") && n.contains("sm.side.l2"))
        .unwrap();
    ps(&mut d).features.insert(
        "fl".into(),
        feature(
            "fl",
            "flange",
            "C",
            vec![
                ("edges", refs(&[&format!("edge:{e}")])),
                ("length", expr("15 mm")),
            ],
        ),
    );
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "sheet_metal", None);
    d
}

#[test]
fn sheet_hole_too_close_to_a_bend() {
    // Hole edge at x = 52: 4 mm from the bend at 56; the limit is 2.5 t + r = 7 mm.
    let d = sheet(50.0);
    let out = run(
        &d,
        json!({ "checks": ["sm.hole_bend", "sm.hole_size", "sm.bend_radius", "sm.flat"] }),
    );
    let h = issues(&out, "sm.hole_bend");
    assert_eq!(h.len(), 1, "{:#?}", out["checks"]);
    close(h[0]["measured"].as_f64().unwrap(), 4.0, 1e-3);
    close(h[0]["limit"].as_f64().unwrap(), 7.0, 1e-9);
    assert_eq!(h[0]["severity"], "error");
    assert_eq!(h[0]["source"]["typical"], true);
    let fix = &h[0]["fix"];
    assert_eq!(fix["kind"], "move_hole", "{fix}");
    assert!(fix["faces"][0].as_str().unwrap().contains("c0"), "{fix}");
    close(fix["distance"].as_f64().unwrap(), 3.1, 1e-9);
    // Away from the bend is -X.
    close(fix["direction"][0].as_f64().unwrap(), -1.0, 1e-3);
    assert!(issues(&out, "sm.hole_size").is_empty());
    assert!(issues(&out, "sm.bend_radius").is_empty());
    // The fixed variant (and the hint applied: 3.1 mm further, x = 46.9) passes.
    for x in [45.0, 50.0 - 3.1] {
        let out = run(&sheet(x), json!({ "checks": ["sm.hole_bend"] }));
        assert!(
            issues(&out, "sm.hole_bend").is_empty(),
            "x = {x}: {:#?}",
            issues(&out, "sm.hole_bend")
        );
    }
}

// ------------------------------------------------------------------ the run

#[test]
fn waivers_profile_overrides_tiers_and_the_catalogue() {
    let mut d = moulded_box("0 deg", "0.6 mm");
    let out = run(&d, json!({ "checks": ["im.draft"] }));
    let first = issues(&out, "im.draft")[0].clone();
    // A waiver by the issue's faces: greyed, not counted.
    ps(&mut d).collections.entry("dfm".into()).or_default().insert(
        format!("waiver:{}", first["id"].as_str().unwrap()),
        json!({ "check": "im.draft", "part": first["part"], "refs": first["faces"], "reason": "texture side", "author": "test" }),
    );
    let out = run(&d, json!({ "checks": ["im.draft"] }));
    let w: Vec<_> = issues(&out, "im.draft")
        .into_iter()
        .filter(|i| i["waived"] == true)
        .collect();
    assert_eq!(w.len(), 1);
    assert_eq!(w[0]["waiver"]["reason"], "texture side");
    assert_eq!(out["summary"]["errors"], 7);
    assert_eq!(out["summary"]["waived"], 1);
    // An override in the profile changes the limit and cites the document.
    ps(&mut d)
        .collections
        .entry("dfm".into())
        .or_default()
        .insert(
            "profile".into(),
            json!({ "overrides": { "injection_molding.wall_min": 0.5 }, "gate": "block" }),
        );
    let out = run(&d, json!({ "checks": ["im.wall"] }));
    assert!(issues(&out, "im.wall")
        .iter()
        .all(|i| i["rule"] != "wall_min"));
    assert_eq!(out["gate"]["mode"], "block");
    // Cheap tier: wall thickness is left stale.
    let out = run(&d, json!({ "tier": "cheap" }));
    let wall = out["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["check"] == "im.wall")
        .unwrap();
    assert_eq!(wall["status"], "stale");
    // Streaming: one row per check, cancellable.
    let rg = rebuild(&d);
    let mut rows = 0;
    let r = dfm::run(
        &rg,
        &d,
        "t",
        &serde_json::from_value(json!({ "tier": "cheap" })).unwrap(),
        &mut |v| {
            if v["type"] == "check" {
                rows += 1;
            }
            rows < 2
        },
    );
    assert_eq!(r.unwrap_err(), "cancelled");
    assert_eq!(rows, 2);
    // A second run is served from the cache.
    let req: DfmRequest = serde_json::from_value(json!({ "checks": ["im.draft"] })).unwrap();
    dfm::run(&rg, &d, "t", &req, &mut |_| true).unwrap();
    let again = dfm::run(&rg, &d, "t", &req, &mut |_| true).unwrap();
    assert_eq!(again["checks"][0]["cached"], true);
    // Catalogue.
    let cat = dfm::catalog(Some(&d), Some("t"));
    assert_eq!(cat["processes"].as_array().unwrap().len(), 6);
    assert!(cat["checks"].as_array().unwrap().len() >= 25);
    for p in cat["packs"].as_array().unwrap() {
        for r in p["rules"].as_array().unwrap() {
            assert!(
                r["source"]["title"].as_str().is_some_and(|s| !s.is_empty()),
                "{r}"
            );
        }
    }
    assert_eq!(cat["studio"]["gate"], "block");
    // Unknown names say what exists.
    let rg = rebuild(&d);
    let e = dfm::run(
        &rg,
        &d,
        "t",
        &serde_json::from_value(json!({ "processes": ["casting"] })).unwrap(),
        &mut |_| true,
    )
    .unwrap_err();
    assert!(e.contains("injection_molding"), "{e}");
}

#[test]
fn the_suggested_process_follows_material_and_kind() {
    let d = moulded_box("0 deg", "0.6 mm");
    let rg = rebuild(&d);
    let b = &rg.bodies[0];
    assert_eq!(dfm::suggest(b, Some("ABS")).0, "injection_molding");
    assert_eq!(dfm::suggest(b, Some("Aluminium 6061")).0, "cnc_milling");
    assert_eq!(dfm::suggest(b, Some("PLA")).0, "fdm");
    assert_eq!(dfm::suggest(b, Some("Nylon PA12")).0, "sls");
    assert_eq!(dfm::suggest(b, None).0, "fdm");
    let s = sheet(30.0);
    let rg = rebuild(&s);
    assert_eq!(dfm::suggest(&rg.bodies[0], None).0, "sheet_metal");
}

// ------------------------------------------------------------------ more checks

#[test]
fn sharp_inside_corners_at_a_boss_are_moulding_warnings_and_a_fillet_clears_them() {
    let mut d = doc(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 30.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "10 mm", "2 deg"),
        sketch("bs", "C", "face:ex.end", rect(-5.0, -5.0, 5.0, 5.0)),
        extrude("boss", "D", "region:bs:l1+l2+l3+l4", "add", "8 mm", "2 deg"),
    ]);
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "injection_molding", Some("PC"));
    let out = run(&d, json!({ "checks": ["im.corner"] }));
    let c = issues(&out, "im.corner");
    assert_eq!(c.len(), 4, "{c:#?}");
    for i in &c {
        assert_eq!(i["measured"], 0.0);
        assert_eq!(i["limit"], 0.5);
        assert_eq!(i["severity"], "warning");
        assert_eq!(i["source"]["typical"], true);
    }
    // One Fillet for the four edges, as the planner merges them.
    let edges: Vec<String> = c
        .iter()
        .map(|i| i["edges"][0].as_str().unwrap().to_string())
        .collect();
    let mut fix = c[0]["fix"].clone();
    fix["params"]["edges"] = json!(edges);
    apply_fix(&mut d, &fix, "E");
    let after = run(&d, json!({ "checks": ["im.corner"] }));
    assert!(
        issues(&after, "im.corner").is_empty(),
        "{:#?}",
        issues(&after, "im.corner")
    );
}

/// A C profile on Front extruded 10 mm: a notch 20 deep and 10 high opening towards +X.
fn notched() -> Document {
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
    let region = format!(
        "region:sk:{}",
        (1..=8)
            .map(|i| format!("l{i}"))
            .collect::<Vec<_>>()
            .join("+")
    );
    doc(vec![
        sketch("sk", "A", "plane:front", poly(&pts, &[])),
        extrude("ex", "B", &region, "new", "10 mm", "0 deg"),
    ])
}

#[test]
fn a_side_notch_is_an_undercut_and_unreachable_from_top_and_bottom() {
    let mut d = notched();
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "injection_molding", None);
    let out = run(&d, json!({ "checks": ["im.undercut"] }));
    let u = issues(&out, "im.undercut");
    assert!(!u.is_empty(), "{:#?}", out["checks"]);
    assert!(u
        .iter()
        .all(|i| i["measured"].as_f64().unwrap() > 0.0 && i["limit"] == 0.0));
    // Milling from ±Z cannot reach the notch's back wall; adding +X reaches everything.
    let out = run(
        &d,
        json!({ "processes": ["cnc_milling"], "checks": ["cnc.access"] }),
    );
    let a = issues(&out, "cnc.access");
    assert!(!a.is_empty(), "{:#?}", out["checks"]);
    assert!(
        a.iter()
            .any(|i| i["faces"][0].as_str().unwrap().contains("l4")),
        "{a:#?}"
    );
    ps(&mut d)
        .collections
        .entry("dfm".into())
        .or_default()
        .insert("profile".into(), json!({ "access": ["+z", "-z", "+x"] }));
    let out = run(
        &d,
        json!({ "processes": ["cnc_milling"], "checks": ["cnc.access"] }),
    );
    assert!(
        issues(&out, "cnc.access").is_empty(),
        "{:#?}",
        issues(&out, "cnc.access")
    );
}

#[test]
fn a_deep_narrow_pocket_is_beyond_tool_reach() {
    // 12 × 12 pocket, 40 deep, corners R3.2: a Ø6 tool 40 deep is 6.7× its diameter (> 4×).
    let mut d = doc(vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 40.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "50 mm", "0 deg"),
        sketch("ps", "C", "face:ex.end", rect(-6.0, -6.0, 6.0, 6.0)),
        extrude(
            "cut",
            "D",
            "region:ps:l1+l2+l3+l4",
            "remove",
            "40 mm",
            "0 deg",
        ),
    ]);
    let rg = rebuild(&d);
    let corners: Vec<String> = edge_names(&rg.bodies[0])
        .into_iter()
        .filter(|n| n.matches("cut.side").count() == 2)
        .map(|n| format!("edge:{n}"))
        .collect();
    let cr: Vec<&str> = corners.iter().map(String::as_str).collect();
    ps(&mut d).features.insert(
        "fi".into(),
        feature(
            "fi",
            "fillet",
            "E",
            vec![("edges", refs(&cr)), ("radius", expr("3.2 mm"))],
        ),
    );
    let rg = rebuild(&d);
    made_by(&mut d, &rg.bodies[0].id, "cnc_milling", None);
    let out = run(&d, json!({ "checks": ["cnc.reach", "cnc.corner"] }));
    let r = issues(&out, "cnc.reach");
    assert_eq!(r.len(), 4, "{r:#?}");
    close(r[0]["measured"].as_f64().unwrap(), 40.0 / 6.0, 1e-3);
    assert_eq!(r[0]["limit"], 4.0);
    // The same corners are under a third of the 40 mm depth: warnings, not errors.
    let c = issues(&out, "cnc.corner");
    assert_eq!(c.len(), 4);
    assert!(c
        .iter()
        .all(|i| i["severity"] == "warning" && i["rule"] == "corner_radius_depth_ratio"));
    close(c[0]["limit"].as_f64().unwrap(), 40.0 / 3.0, 1e-3);
}

#[test]
fn a_tight_sheet_bend_radius_is_raised_on_the_base_feature() {
    let mut d = sheet(20.0);
    if let Some(f) = ps(&mut d).features.get_mut("sm") {
        f.params.insert("bend_radius".into(), expr("1 mm"));
    }
    let out = run(&d, json!({ "checks": ["sm.bend_radius"] }));
    let b = issues(&out, "sm.bend_radius");
    assert_eq!(b.len(), 1, "{:#?}", out["checks"]);
    assert_eq!(b[0]["measured"], 1.0);
    assert_eq!(b[0]["limit"], 2.0);
    assert_eq!(b[0]["fix"]["feature"], "sm");
    assert_eq!(b[0]["fix"]["value"], "2 mm");
    apply_fix(&mut d, &b[0]["fix"].clone(), "Z");
    let after = run(&d, json!({ "checks": ["sm.bend_radius"] }));
    assert!(issues(&after, "sm.bend_radius").is_empty());
}
