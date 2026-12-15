//! R8-A: DFM checks for holes and threads on a 60 × 30 × 10 plate drilled
//! from its bottom face (z = 0), against hand-calculated numbers; applying a
//! fix hint (as ai-core's planner does) clears its issue.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::dfm::{self, DfmRequest};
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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}

/// The plate, and lone points a (10, 15), b (3.5, 15), c (55.5, 15), d (30, 15).
fn plate(material: &str) -> Document {
    let outline = json!({
        "points": [{"id":"p0","x":0,"y":0},{"id":"p1","x":60,"y":0},{"id":"p2","x":60,"y":30},{"id":"p3","x":0,"y":30}],
        "entities": [{"type":"line","id":"l1","p1":"p0","p2":"p1"},{"type":"line","id":"l2","p1":"p1","p2":"p2"},{"type":"line","id":"l3","p1":"p2","p2":"p3"},{"type":"line","id":"l4","p1":"p3","p2":"p0"}],
        "constraints": []
    });
    let pts = json!({
        "points": [{"id":"a","x":10,"y":15},{"id":"b","x":3.5,"y":15},{"id":"c","x":55.5,"y":15},{"id":"d","x":30,"y":15}],
        "entities": [], "constraints": []
    });
    let hole = |id: &str, order: &str, pt: &str, extra: Vec<(&'static str, ParamValue)>| {
        let mut p = vec![("points", refs(&[&format!("spoint:pts:{pt}")]))];
        p.extend(extra);
        feature(id, "hole", order, p)
    };
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(outline)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("depth", expr("10 mm")),
            ],
        ),
        feature(
            "pts",
            "sketch",
            "C",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(pts)),
            ],
        ),
        hole(
            "ha",
            "D",
            "a",
            vec![
                ("type", choice("tapped")),
                ("size", text("M6")),
                ("end", choice("blind")),
                ("depth", expr("8 mm")),
                ("thread_depth", expr("6 mm")),
            ],
        ),
        hole(
            "hb",
            "E",
            "b",
            vec![
                ("type", choice("tapped")),
                ("size", text("M5")),
                ("end", choice("blind")),
                ("depth", expr("5 mm")),
                ("thread_depth", expr("4 mm")),
            ],
        ),
        hole(
            "hc",
            "F",
            "c",
            vec![
                ("type", choice("clearance")),
                ("size", text("M5")),
                ("style", choice("counterbore")),
            ],
        ),
        hole(
            "hd",
            "G",
            "d",
            vec![("type", choice("tapped")), ("size", text("M8"))],
        ),
    ];
    let mut ps = PartStudio::default();
    for f in fs {
        ps.features.insert(f.id.clone(), f);
    }
    ps.collections.entry("parts".into()).or_default().insert(
        "ex".into(),
        json!({ "made_by": "cnc_milling", "material": material }),
    );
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

fn rebuild(d: &Document) -> Regen {
    let rg = regenerate(d, "t", None).unwrap();
    for (id, s) in &rg.status {
        assert_ne!(s.status, "error", "{id}: {:?}", s.message);
    }
    rg
}
fn run(d: &Document) -> Value {
    let rg = rebuild(d);
    assert_eq!(rg.bodies[0].id, "ex");
    let r: DfmRequest =
        serde_json::from_value(json!({ "fresh": true, "processes": ["cnc_milling"] })).unwrap();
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
fn of<'a>(list: &[&'a Value], feature: &str) -> Option<&'a Value> {
    list.iter().copied().find(|i| i["features"][0] == feature)
}
fn close(a: f64, b: f64, tol: f64) {
    assert!((a - b).abs() <= tol, "{a} vs {b}");
}
fn set(d: &mut Document, feature: &str, key: &str, v: &str) {
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
        ps.features
            .get_mut(feature)
            .unwrap()
            .params
            .insert(key.into(), expr(v));
    }
}

#[test]
fn thread_engagement_by_material() {
    let out = run(&plate("Aluminium 6061"));
    let eng = issues(&out, "cnc.thread_engagement");
    // ha: 6 mm of M6 against 2 × 6 = 12 mm in aluminium; the fix deepens
    // the thread to 12 mm and the drill to 12 + 2 P = 14 mm.
    let a = of(&eng, "ha").expect("ha engagement");
    close(a["measured"].as_f64().unwrap(), 6.0, 1e-6);
    close(a["limit"].as_f64().unwrap(), 12.0, 1e-6);
    assert_eq!(a["rule"], "thread_engagement_soft");
    assert_eq!(a["fix"]["kind"], "set_param");
    assert_eq!(
        (a["fix"]["key"].as_str(), a["fix"]["value"].as_str()),
        (Some("thread_depth"), Some("12 mm"))
    );
    assert_eq!(a["fix"]["params"]["depth"], "14 mm");
    // hd: an M8 through 10 mm of plate, against 16 mm: advice only.
    let dd = of(&eng, "hd").expect("hd engagement");
    close(dd["measured"].as_f64().unwrap(), 10.0, 1e-3);
    assert_eq!(dd["fix"]["kind"], "advice");
    // In steel 1 × d: ha (6 of 6) passes, hb (4 of 5) does not.
    let out = run(&plate("Steel"));
    let eng = issues(&out, "cnc.thread_engagement");
    assert!(of(&eng, "ha").is_none());
    let b = of(&eng, "hb").expect("hb engagement in steel");
    assert_eq!(b["rule"], "thread_engagement_steel");
    close(b["limit"].as_f64().unwrap(), 5.0, 1e-6);
}

#[test]
fn walls_floors_heads_and_runout() {
    let mut d = plate("Steel");
    let out = run(&d);
    // hb: the M5 thread's major Ø (5) at x = 3.5 leaves 1 mm to the edge, under 0.5 × 5 = 2.5 mm;
    // ha's M6 (x = 10) is 10 − 3 − (3.5 + 2.1) = 1.4 mm from hb's Ø4.2 drill, under 3 mm.
    let w = issues(&out, "cnc.tap_wall");
    assert_eq!(w.len(), 2, "{w:?}");
    close(
        of(&w, "ha").unwrap()["measured"].as_f64().unwrap(),
        1.4,
        1e-3,
    );
    let b = of(&w, "hb").unwrap();
    close(b["measured"].as_f64().unwrap(), 1.0, 1e-3);
    close(b["limit"].as_f64().unwrap(), 2.5, 1e-9);
    assert!(b["faces"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f.as_str().unwrap().starts_with("face:hb.hole.")));
    // ha: drilled 8 deep with a 118° point (Ø5: 2.5 / tan 59° = 1.502 mm) in a 10 mm plate leaves 0.498 mm, under 0.8 mm.
    let floor = issues(&out, "cnc.drill_floor");
    let a = of(&floor, "ha").expect("ha floor");
    close(
        a["measured"].as_f64().unwrap(),
        10.0 - 8.0 - 2.5 / 59f64.to_radians().tan(),
        1e-3,
    );
    close(a["limit"].as_f64().unwrap(), 0.8, 1e-9);
    assert_eq!(a["fix"]["value"], "7.65 mm");
    // A shallower drill takes the thread with it, keeping 2 P of runout: 7.65 − 2 → 5.5 mm.
    assert_eq!(a["fix"]["params"]["thread_depth"], "5.5 mm");
    assert_eq!(floor.len(), 1);
    // hc: the ISO 4762 M5 counterbore (Ø10) at x = 55.5 runs past the edge at 60.
    let heads = issues(&out, "cnc.head_wall");
    let c = of(&heads, "hc").expect("hc breakout");
    assert_eq!(c["severity"], "error");
    close(c["measured"].as_f64().unwrap(), 0.0, 1e-6);
    assert!(c["title"].as_str().unwrap().contains("breaks out"));
    // hb: thread 4 in a 5 mm drill: 1 mm runout, under 2 × 0.8 = 1.6 mm.
    let run_out = issues(&out, "cnc.tap_runout");
    let rb = of(&run_out, "hb").expect("hb runout");
    close(rb["measured"].as_f64().unwrap(), 1.0, 1e-9);
    close(rb["limit"].as_f64().unwrap(), 1.6, 1e-9);
    assert_eq!(rb["fix"]["value"], "5.6 mm");
    assert!(of(&run_out, "ha").is_none(), "ha keeps 2 mm = 2 P");

    // The fixes clear their issues.
    set(&mut d, "ha", "depth", a["fix"]["value"].as_str().unwrap());
    set(
        &mut d,
        "ha",
        "thread_depth",
        a["fix"]["params"]["thread_depth"].as_str().unwrap(),
    );
    set(&mut d, "hb", "depth", rb["fix"]["value"].as_str().unwrap());
    let out = run(&d);
    assert!(of(&issues(&out, "cnc.drill_floor"), "ha").is_none());
    assert!(issues(&out, "cnc.tap_runout").is_empty());
    // A thread relief needs no runout.
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
        let hb = ps.features.get_mut("hb").unwrap();
        hb.params.insert("depth".into(), expr("8 mm"));
        hb.params.insert("thread_depth".into(), expr("5 mm"));
        hb.params
            .insert("thread_relief".into(), ParamValue::Bool(true));
    }
    let out = run(&d);
    assert!(issues(&out, "cnc.tap_runout").is_empty());
}

#[test]
fn the_catalogue_lists_the_hole_checks_with_their_rules() {
    let cat = dfm::catalog(None, None);
    let ids: Vec<&str> = cat["checks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    for p in ["im", "cnc", "fdm", "sla", "sls"] {
        for k in ["tap_wall", "thread_engagement", "drill_floor", "head_wall"] {
            assert!(ids.contains(&format!("{p}.{k}").as_str()), "{p}.{k}");
        }
    }
    assert!(ids.contains(&"cnc.tap_runout"));
    // Every rule a check names is in its process's pack.
    for c in cat["checks"].as_array().unwrap() {
        let pack = dfm::packs::pack(c["process"].as_str().unwrap()).unwrap();
        for r in c["rules"].as_array().unwrap() {
            assert!(
                pack.rules.contains_key(r.as_str().unwrap()),
                "{} {}",
                c["id"],
                r
            );
        }
    }
}
