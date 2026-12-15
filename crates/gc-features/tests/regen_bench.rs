//! Rebuild benchmark: full regeneration vs incremental (regen/cache.rs and
//! the body output cache) on a ~60-feature part. Ignored by default; run:
//!
//! ```text
//! cargo test --release -p gc-features --test regen_bench -- --ignored --nocapture
//! ```

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{cache, output, regenerate_config, to_json_with};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Instant;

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
fn circle(x: f64, y: f64, r: f64) -> Value {
    json!({ "points": [{"id":"o","x":x,"y":y}], "entities": [{"type":"circle","id":"c1","center":"o","r":r}], "constraints": [] })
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
    let mut f = feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[region])),
            ("operation", choice(op)),
            ("depth", expr(depth)),
        ],
    );
    if op == "remove" {
        f.params.insert("end".into(), choice("through_all"));
        f.params.insert("flip".into(), ParamValue::Bool(true));
    }
    f
}

/// A housing: a filleted, shelled 200 × 120 × 30 box with a chamfered rim,
/// six rows of patterned holes, mirrored slots and two bosses, plus two
/// brackets (separate parts) with their own fillets, chamfers and hole
/// patterns.
fn part() -> Document {
    let mut fs = vec![
        sketch("base_sk", "A00", "plane:top", rect(0.0, 0.0, 200.0, 120.0)),
        extrude("base", "A01", "region:base_sk:l1+l2+l3+l4", "new", "30 mm"),
    ];
    for (i, (a, b)) in [("l1", "l2"), ("l2", "l3"), ("l3", "l4"), ("l1", "l4")]
        .iter()
        .enumerate()
    {
        fs.push(feature(
            &format!("vf{i}"),
            "fillet",
            &format!("A1{i}"),
            vec![
                (
                    "edges",
                    refs(&[&format!("edge:base.side.{a}|base.side.{b}")]),
                ),
                ("radius", expr("8 mm")),
            ],
        ));
    }
    fs.push(feature(
        "shell",
        "shell",
        "A20",
        vec![
            ("faces", refs(&["face:base.start"])),
            ("thickness", expr("3 mm")),
        ],
    ));
    for (i, l) in ["l1"].iter().enumerate() {
        fs.push(feature(
            &format!("rim{i}"),
            "chamfer",
            &format!("A3{i}"),
            vec![
                ("edges", refs(&[&format!("edge:base.end|base.side.{l}")])),
                ("distance", expr("1.5 mm")),
            ],
        ));
    }
    // Six rows of three holes in the top.
    for i in 0..6 {
        let x = 25.0 + 30.0 * i as f64;
        fs.push(sketch(
            &format!("hs{i}"),
            &format!("B{i}0"),
            "plane:top",
            circle(x, 30.0, 3.0),
        ));
        fs.push(extrude(
            &format!("h{i}"),
            &format!("B{i}1"),
            &format!("region:hs{i}:c1"),
            "remove",
            "10 mm",
        ));
        fs.push(feature(
            &format!("hp{i}"),
            "linear_pattern",
            &format!("B{i}2"),
            vec![
                ("targets", refs(&[&format!("feature:h{i}")])),
                ("direction", refs(&["axis:y"])),
                ("count", expr("3")),
                ("spacing", expr("15 mm")),
            ],
        ));
    }
    // Slots near one end mirrored to the other across the middle.
    fs.push(feature(
        "mid",
        "plane",
        "C00",
        vec![
            ("reference", refs(&["plane:right"])),
            ("offset", expr("100 mm")),
        ],
    ));
    for i in 0..3 {
        let y = 30.0 + 30.0 * i as f64;
        fs.push(sketch(
            &format!("ss{i}"),
            &format!("C{i}1"),
            "plane:top",
            rect(8.0, y, 14.0, y + 12.0),
        ));
        fs.push(extrude(
            &format!("slot{i}"),
            &format!("C{i}2"),
            &format!("region:ss{i}:l1+l2+l3+l4"),
            "remove",
            "10 mm",
        ));
    }
    fs.push(feature(
        "mi",
        "mirror",
        "C90",
        vec![
            (
                "targets",
                refs(&["feature:slot0", "feature:slot1", "feature:slot2"]),
            ),
            ("plane", refs(&["feature:mid"])),
        ],
    ));
    // Two brackets beside the housing: block, fillets, chamfer, holes, pattern.
    for (k, x0) in [(0, 230.0), (1, 300.0)] {
        let p = |s: &str| format!("k{k}{s}");
        fs.push(sketch(
            &p("sk"),
            &format!("D{k}0"),
            "plane:top",
            rect(x0, 0.0, x0 + 50.0, 40.0),
        ));
        fs.push(extrude(
            &p("blk"),
            &format!("D{k}1"),
            &format!("region:{}:l1+l2+l3+l4", p("sk")),
            "new",
            "12 mm",
        ));
        let b = p("blk");
        fs.push(feature(
            &p("f1"),
            "fillet",
            &format!("D{k}2"),
            vec![
                (
                    "edges",
                    refs(&[
                        &format!("edge:{b}.side.l1|{b}.side.l2"),
                        &format!("edge:{b}.side.l2|{b}.side.l3"),
                    ]),
                ),
                ("radius", expr("5 mm")),
            ],
        ));
        fs.push(feature(
            &p("c1"),
            "chamfer",
            &format!("D{k}3"),
            vec![
                ("edges", refs(&[&format!("edge:{b}.end|{b}.side.l4")])),
                ("distance", expr("2 mm")),
            ],
        ));
        fs.push(sketch(
            &p("hs"),
            &format!("D{k}4"),
            "plane:top",
            circle(x0 + 10.0, 10.0, 2.5),
        ));
        fs.push(extrude(
            &p("h"),
            &format!("D{k}5"),
            &format!("region:{}:c1", p("hs")),
            "remove",
            "10 mm",
        ));
        fs.push(feature(
            &p("hp"),
            "linear_pattern",
            &format!("D{k}6"),
            vec![
                ("targets", refs(&[&format!("feature:{}", p("h"))])),
                ("direction", refs(&["axis:x"])),
                ("count", expr("3")),
                ("spacing", expr("14 mm")),
            ],
        ));
        fs.push(feature(
            &p("f2"),
            "fillet",
            &format!("D{k}7"),
            vec![
                ("edges", refs(&[&format!("edge:{b}.end|{b}.side.l2")])),
                ("radius", expr("1 mm")),
            ],
        ));
    }
    // Bosses inside the housing, filleted.
    for i in 0..2 {
        let x = 60.0 + 80.0 * i as f64;
        fs.push(sketch(
            &format!("bs{i}"),
            &format!("C9{i}0"),
            "plane:top",
            circle(x, 105.0, 5.0),
        ));
        fs.push(extrude(
            &format!("boss{i}"),
            &format!("C9{i}1"),
            &format!("region:bs{i}:c1"),
            "add",
            "28 mm",
        ));
    }
    let mut ps = PartStudio::default();
    for f in fs {
        ps.features.insert(f.id.clone(), f);
    }
    let mut d = Document::new("bench", "bench");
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

fn studio(d: &mut Document) -> &mut PartStudio {
    match &mut d.tabs.get_mut("t").unwrap().kind {
        TabKind::PartStudio(ps) => ps,
        _ => unreachable!(),
    }
}

fn set(d: &Document, id: &str, key: &str, v: &str) -> Document {
    let mut d = d.clone();
    studio(&mut d)
        .features
        .get_mut(id)
        .unwrap()
        .params
        .insert(key.into(), expr(v));
    d
}

#[derive(Default, Clone, Copy)]
struct Row {
    regen: f64,
    output: f64,
    sent: usize,
    unchanged: usize,
    reused: usize,
}

fn full(d: &Document, rb: Option<&str>) -> Row {
    let t0 = Instant::now();
    let rg = regenerate_config(d, "t", rb, None).unwrap();
    let regen = t0.elapsed().as_secs_f64() * 1000.0;
    let (_, st) = to_json_with(
        &rg,
        &output::Options {
            known: None,
            cache: false,
            ..Default::default()
        },
    );
    Row {
        regen,
        output: st.output_ms,
        sent: st.bodies_sent,
        unchanged: 0,
        reused: 0,
    }
}

fn incremental(d: &Document, rb: Option<&str>, known: &mut HashSet<String>) -> Row {
    let (rg, rep) = cache::regenerate(d, "t", rb, None, "bench").unwrap();
    let (v, st) = to_json_with(
        &rg,
        &output::Options {
            known: Some(known),
            cache: true,
            ..Default::default()
        },
    );
    // The client keeps the bodies of this result.
    *known = v["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["hash"].as_str().unwrap().to_string())
        .collect();
    Row {
        regen: rep.regen_ms,
        output: st.output_ms,
        sent: st.bodies_sent,
        unchanged: st.bodies_unchanged,
        reused: rep.features_reused,
    }
}

#[test]
#[ignore]
fn rebuild_benchmark() {
    let d = part();
    let rg = regenerate_config(&d, "t", None, None).unwrap();
    let bad: Vec<_> = rg
        .status
        .iter()
        .filter(|(_, s)| s.status == "error")
        .collect();
    assert!(bad.is_empty(), "{bad:?}");
    let n = rg.status.len();
    let faces: usize = rg.bodies.iter().map(|b| b.faces.len()).sum();
    println!("\n{n} features, {} bodies, {faces} faces", rg.bodies.len());
    drop(rg);
    cache::set_enabled(true);
    cache::clear();
    output::clear();
    let mut known = HashSet::new();
    let ordered: Vec<String> = match &d.tabs["t"].kind {
        TabKind::PartStudio(ps) => ps.ordered_features().iter().map(|f| f.id.clone()).collect(),
        _ => unreachable!(),
    };
    let middle = ordered[ordered.len() / 2].clone();
    let fillet_before = ordered[ordered.iter().position(|f| f == "k0f1").unwrap() - 1].clone();
    assert_eq!(ordered.last().map(String::as_str), Some("k1f2"));
    let scenarios: Vec<(&str, Document, Option<String>)> = vec![
        ("first build", d.clone(), None),
        ("unchanged re-request", d.clone(), None),
        (
            "edit last feature (k1f2 radius)",
            set(&d, "k1f2", "radius", "1.5 mm"),
            None,
        ),
        ("back to the model", d.clone(), None),
        (
            "edit middle feature (hp3 spacing)",
            set(&d, "hp3", "spacing", "16 mm"),
            None,
        ),
        ("back to the model", d.clone(), None),
        (
            "edit first feature (base depth)",
            set(&d, "base", "depth", "32 mm"),
            None,
        ),
        ("back to the model", d.clone(), None),
        ("rollback bar to the middle", d.clone(), Some(middle)),
        ("rollback bar back to the end", d.clone(), None),
        (
            "fillet preview: pick model",
            set(&d, "k0f1", "radius", "6 mm"),
            Some(fillet_before),
        ),
        (
            "fillet preview (k0f1 radius)",
            set(&d, "k0f1", "radius", "6 mm"),
            None,
        ),
        ("unchanged re-request", d.clone(), None),
    ];
    println!(
        "| scenario | full regen ms | full output ms | full total ms | incr regen ms | incr output ms | incr total ms | features reused | bodies sent / unchanged |"
    );
    println!("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (name, doc, rb) in scenarios {
        let f = full(&doc, rb.as_deref());
        let i = incremental(&doc, rb.as_deref(), &mut known);
        println!(
            "| {name} | {:.1} | {:.1} | {:.1} | {:.1} | {:.1} | {:.1} | {} | {} / {} |",
            f.regen,
            f.output,
            f.regen + f.output,
            i.regen,
            i.output,
            i.regen + i.output,
            i.reused,
            i.sent,
            i.unchanged
        );
    }
    let (slots, chains, states, bytes) = cache::stats();
    let (bodies, obytes) = output::stats();
    println!("\ncache: {slots} slots, {chains} chains, {states} states, ~{} MB; body output: {bodies} entries, ~{} MB", bytes >> 20, obytes >> 20);
}

/// The key a finished result is kept under on disk (gc-server regen_disk.rs)
/// must change with anything a regeneration reads, and with nothing else.
#[test]
fn result_key_follows_what_regeneration_reads() {
    let d = part();
    let key = |d: &Document, rb: Option<&str>| cache::result_key(d, "t", rb, None).expect("a key");
    let base = key(&d, None);
    assert_eq!(base, key(&d.clone(), None), "the same document");
    assert_ne!(
        base,
        key(&set(&d, "k1f2", "radius", "1.5 mm"), None),
        "a parameter"
    );
    assert_ne!(base, key(&d, Some("base")), "the rollback bar");
    assert_ne!(key(&d, Some("base")), key(&d, Some("k0f1")));

    // A later feature's name can be read by an earlier feature's message.
    let mut renamed = d.clone();
    studio(&mut renamed).features.get_mut("k1f2").unwrap().name = "Another name".into();
    assert_ne!(
        key(&d, Some("base")),
        key(&renamed, Some("base")),
        "a later feature's name"
    );

    // The tab's own name, and another tab, are not read.
    let mut other = d.clone();
    other.tabs.get_mut("t").unwrap().name = "Renamed".into();
    let mut extra = other.tabs["t"].clone();
    extra.id = "t2".into();
    other.tabs.insert("t2".into(), extra);
    assert_eq!(base, key(&other, None), "the tab's name and another tab");
    assert!(cache::result_key(&d, "missing", None, None).is_none());
}
