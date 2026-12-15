//! The body output cache under memory pressure (regen/output.rs): when the
//! meshes of a many-part model do not all fit, the bodies the client holds
//! are still answered as unchanged from their kept summaries, without being
//! meshed again, and without their face frames; a body whose content was
//! dropped and is needed again comes back byte for byte the same.
//!
//! Its own test binary: the budget is process-wide.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{cache, output, regenerate_config, to_json_with};
use serde_json::{json, Value};
use std::collections::HashSet;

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

/// `n` separate parts: square plates with a round boss each, so every part has flat and round faces.
fn parts(n: usize) -> Document {
    let mut ps = PartStudio::default();
    for i in 0..n {
        let (x, y) = ((i % 12) as f64 * 60.0, (i / 12) as f64 * 60.0);
        let g = json!({
            "points": [{"id":"a","x":x,"y":y},{"id":"b","x":x+40.0,"y":y},{"id":"c","x":x+40.0,"y":y+40.0},{"id":"d","x":x,"y":y+40.0},{"id":"o","x":x+20.0,"y":y+20.0}],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
                {"type":"circle","id":"c1","center":"o","r":12.0}
            ],
            "constraints": []
        });
        let sk = format!("s{i:03}");
        ps.features.insert(
            sk.clone(),
            feature(
                &sk,
                "sketch",
                &format!("A{i:03}0"),
                vec![
                    ("plane", ParamValue::Refs(vec!["plane:top".into()])),
                    ("geometry", ParamValue::Json(g)),
                ],
            ),
        );
        let ex = format!("e{i:03}");
        ps.features.insert(
            ex.clone(),
            feature(
                &ex,
                "extrude",
                &format!("A{i:03}1"),
                vec![
                    (
                        "profiles",
                        ParamValue::Refs(vec![
                            format!("region:{sk}:l1+l2+l3+l4"),
                            format!("region:{sk}:c1"),
                        ]),
                    ),
                    ("operation", ParamValue::Choice("new".into())),
                    ("depth", ParamValue::Expr("8 mm".into())),
                ],
            ),
        );
    }
    let mut d = Document::new("budget", "budget");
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

fn hashes(v: &Value) -> HashSet<String> {
    v["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["hash"].as_str().unwrap().to_string())
        .collect()
}

fn face_planes(v: &Value) -> usize {
    v["planes"]
        .as_object()
        .unwrap()
        .keys()
        .filter(|k| k.starts_with("face:"))
        .count()
}

#[test]
fn unchanged_bodies_need_no_content_when_the_meshes_do_not_fit() {
    cache::set_enabled(true);
    // The least the budget takes (64 kB) for meshes: far less than these parts' output.
    output::set_budget(1);
    let doc = parts(96);
    let rg = regenerate_config(&doc, "t", None, None).expect("regenerates");
    let n = rg.bodies.len();
    assert!(n >= 96, "one body per part at least, got {n}");

    let (full, s1) = to_json_with(
        &rg,
        &output::Options {
            known: None,
            cache: true,
            ..Default::default()
        },
    );
    assert_eq!(s1.bodies_sent, n);
    let bytes = serde_json::to_vec(&full["bodies"]).unwrap().len();
    assert!(
        bytes > 256 << 10,
        "the parts' output ({bytes} bytes) must overflow the budget for this test to mean anything"
    );
    let held = output::contents_held();
    assert!(
        held < n,
        "some meshes were dropped for memory ({held} of {n} held)"
    );
    assert!(face_planes(&full) > 0);

    // Every body known: all unchanged, nothing meshed again, no face frames sent.
    let known = hashes(&full);
    let (delta, s2) = to_json_with(
        &rg,
        &output::Options {
            known: Some(&known),
            cache: true,
            ..Default::default()
        },
    );
    assert_eq!((s2.bodies_sent, s2.bodies_unchanged), (0, n));
    assert_eq!(
        output::contents_held(),
        held,
        "an unchanged body's content was made again"
    );
    assert_eq!(
        face_planes(&delta),
        0,
        "face frames of unchanged bodies are left to the client"
    );
    assert_eq!(hashes(&delta), known);

    // Asked for in full again: dropped contents are made again, identical to the first time.
    let (again, s3) = to_json_with(
        &rg,
        &output::Options {
            known: None,
            cache: true,
            ..Default::default()
        },
    );
    assert_eq!(s3.bodies_sent, n);
    assert_eq!(again["bodies"], full["bodies"]);
    assert_eq!(again["planes"], full["planes"]);

    // And the same as with no cache at all.
    let (plain, _) = to_json_with(
        &rg,
        &output::Options {
            known: None,
            cache: false,
            ..Default::default()
        },
    );
    assert_eq!(plain["bodies"], full["bodies"]);
}
