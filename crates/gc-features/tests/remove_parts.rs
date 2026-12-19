//! Remove parts: drop parts mid-tree, as top-down design does with the
//! Scaffold geometry a part Component derived and used.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
use serde_json::json;

#[path = "common/incremental.rs"]
mod incremental;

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

fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}

fn studio(features: &[Feature]) -> PartStudio {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f.clone());
    }
    ps
}

fn tab(id: &str, name: &str, order: &str, ps: PartStudio) -> Tab {
    Tab {
        id: id.into(),
        name: name.into(),
        order: order.into(),
        kind: TabKind::PartStudio(ps),
    }
}

fn one_tab(features: &[Feature]) -> Document {
    let mut d = Document::new("d", "test");
    d.tabs
        .insert("t".into(), tab("t", "Plate", "A", studio(features)));
    d
}

fn regen(d: &Document) -> Regen {
    regenerate(d, "t", None).unwrap()
}

fn ids(rg: &Regen) -> Vec<&str> {
    rg.bodies.iter().map(|b| b.id.as_str()).collect()
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn ok(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
}

/// A rectangle on Top extruded `depth` as a new part with the extrude's id.
fn block(id: &str, order: &str, x0: f64, y0: f64, x1: f64, y1: f64, depth: &str) -> Vec<Feature> {
    let sk = format!("{id}_sk");
    let g = json!({
        "points": [
            {"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},
            {"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    let s = feature(
        &sk,
        "sketch",
        &format!("{order}0"),
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(g)),
        ],
    );
    let rg = regen(&one_tab(std::slice::from_ref(&s)));
    let region = format!("region:{sk}:{}", rg.sketches[&sk].regions[0].id);
    vec![
        s,
        feature(
            id,
            "extrude",
            &format!("{order}1"),
            vec![
                ("profiles", refs(&[&region])),
                ("operation", ParamValue::Choice("new".into())),
                ("depth", ParamValue::Expr(depth.into())),
            ],
        ),
    ]
}

fn remove(id: &str, order: &str, bodies: &[&str]) -> Feature {
    feature(id, "remove_parts", order, vec![("bodies", refs(bodies))])
}

#[test]
fn removing_one_of_two_boxes_leaves_one_part() {
    let mut fs = block("a", "A", 0.0, 0.0, 10.0, 10.0, "10 mm");
    fs.extend(block("b", "B", 20.0, 0.0, 30.0, 10.0, "5 mm"));
    fs.push(remove("rm", "C", &["body:a"]));
    let d = one_tab(&fs);
    let rg = regen(&d);
    ok(&rg);
    assert_eq!(ids(&rg), vec!["b"]);
    assert!((volume(&rg) - 500.0).abs() < 1e-6);
    // Later features no longer see it: a fourth feature naming it fails.
    let mut later = fs.clone();
    later.push(remove("rm2", "D", &["body:a"]));
    let rg = regen(&one_tab(&later));
    assert_eq!(rg.status["rm2"].status, "error", "{:?}", rg.status["rm2"]);
    assert_eq!(ids(&rg), vec!["b"]);
    // Incremental regeneration (checkpoints, body cache) equals a full rebuild.
    incremental::check(&d, "t", &[]);
}

/// The scaffold case: the part Component derives the Scaffold's part, cuts
/// it out of its own plate, then drops it.
#[test]
fn a_derived_scaffold_part_is_dropped_after_use() {
    let mut d = Document::new("d", "test");
    d.tabs.insert(
        "scaffold".into(),
        tab(
            "scaffold",
            "Scaffold",
            "A",
            studio(&block("pin", "A", 10.0, 10.0, 20.0, 20.0, "30 mm")),
        ),
    );
    let mut part = vec![feature(
        "dv",
        "derived",
        "A",
        vec![("tab", ParamValue::Text("scaffold".into()))],
    )];
    part.extend(block("plate", "B", 0.0, 0.0, 40.0, 40.0, "5 mm"));
    part.push(feature(
        "cut",
        "boolean",
        "C",
        vec![
            ("operation", ParamValue::Choice("subtract".into())),
            ("targets", refs(&["body:plate"])),
            ("tools", refs(&["body:dv.pin"])),
            ("keep_tools", ParamValue::Bool(true)),
        ],
    ));
    d.tabs
        .insert("t".into(), tab("t", "Plate", "B", studio(&part)));
    let rg = regen(&d);
    ok(&rg);
    assert_eq!(ids(&rg), vec!["dv.pin", "plate"]);

    part.push(remove("rm", "D", &["body:dv.pin"]));
    d.tabs
        .insert("t".into(), tab("t", "Plate", "B", studio(&part)));
    let rg = regen(&d);
    ok(&rg);
    assert_eq!(ids(&rg), vec!["plate"]);
    // The plate keeps the hole the scaffold cut.
    assert!((volume(&rg) - (40.0 * 40.0 - 10.0 * 10.0) * 5.0).abs() < 1e-6);
    incremental::check(&d, "t", &[]);
}

#[test]
fn an_unknown_part_is_an_error_that_names_it() {
    let mut fs = block("a", "A", 0.0, 0.0, 10.0, 10.0, "10 mm");
    fs.push(remove("rm", "B", &["body:ghost"]));
    let rg = regen(&one_tab(&fs));
    let st = &rg.status["rm"];
    assert_eq!(st.status, "error", "{st:?}");
    assert!(
        st.message.as_deref().unwrap_or_default().contains("ghost"),
        "{st:?}"
    );
    // Nothing was dropped.
    assert_eq!(ids(&rg), vec!["a"]);
    // A reference that is not a part is refused too.
    fs[2] = remove("rm", "B", &["plane:top"]);
    let rg = regen(&one_tab(&fs));
    assert_eq!(rg.status["rm"].status, "error");
}
