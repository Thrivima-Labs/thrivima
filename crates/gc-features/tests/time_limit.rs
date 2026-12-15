//! A rebuild under a time limit (regen.rs `with_time_limit`, used by
//! gc-server for signed-out guests): once the limit passes, the remaining
//! features are skipped with OUT_OF_TIME, and the cache keeps no state for a
//! skipped feature, so the next rebuild without a limit builds it.
//!
//! Its own test binary: the regeneration cache is per thread, but keep the
//! limit's thread-local away from other tests all the same.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{cache, regenerate_config, with_time_limit, OUT_OF_TIME};
use serde_json::json;
use std::time::Duration;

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

/// A sketched circle extruded into a cylinder.
fn part() -> Document {
    let g = json!({
        "points": [{"id":"o","x":0.0,"y":0.0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":30.0}],
        "constraints": []
    });
    let mut ps = PartStudio::default();
    ps.features.insert(
        "s".into(),
        feature(
            "s",
            "sketch",
            "A0",
            vec![
                ("plane", ParamValue::Refs(vec!["plane:top".into()])),
                ("geometry", ParamValue::Json(g)),
            ],
        ),
    );
    ps.features.insert(
        "e".into(),
        feature(
            "e",
            "extrude",
            "A1",
            vec![
                ("profiles", ParamValue::Refs(vec!["region:s:c1".into()])),
                ("operation", ParamValue::Choice("new".into())),
                ("depth", ParamValue::Expr("60 mm".into())),
            ],
        ),
    );
    let mut d = Document::new("limit", "limit");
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

fn message(rg: &gc_features::regen::Regen, id: &str) -> Option<String> {
    rg.status.get(id).and_then(|s| s.message.clone())
}

#[test]
fn no_limit_builds_everything() {
    let doc = part();
    let rg = with_time_limit(None, || regenerate_config(&doc, "t", None, None)).unwrap();
    assert_eq!(rg.status["e"].status, "ok");
}

#[test]
fn a_spent_limit_skips_the_remaining_features() {
    let doc = part();
    let rg = with_time_limit(Some(Duration::ZERO), || {
        regenerate_config(&doc, "t", None, None)
    })
    .unwrap();
    for id in ["s", "e"] {
        assert_eq!(rg.status[id].status, "error", "{id}");
        assert_eq!(message(&rg, id).as_deref(), Some(OUT_OF_TIME), "{id}");
    }
}

#[test]
fn the_limit_ends_with_its_closure() {
    let doc = part();
    with_time_limit(Some(Duration::ZERO), || ());
    let rg = regenerate_config(&doc, "t", None, None).unwrap();
    assert_eq!(rg.status["e"].status, "ok");
}

#[test]
fn a_skipped_feature_is_not_kept_by_the_cache() {
    let doc = part();
    let slot = "time-limit-test";
    let (skipped, _) = with_time_limit(Some(Duration::ZERO), || {
        cache::regenerate(&doc, "t", None, None, slot)
    })
    .unwrap();
    assert_eq!(message(&skipped, "e").as_deref(), Some(OUT_OF_TIME));
    // The same request without a limit builds the part instead of reusing the skip.
    let (built, report) = cache::regenerate(&doc, "t", None, None, slot).unwrap();
    assert_eq!(built.status["e"].status, "ok");
    assert_eq!(report.features_reused, 0, "nothing skipped was kept");
}
