//! Regression test: a cold rebuild requested by a returning browser that
//! sends `known_bodies` (from IndexedDB) must STILL persist the full result to
//! `regen_disk` so subsequent opens after restart/idle get a disk hit.

mod common;

use common::*;
use gc_server::geometry::OcctGeometry;
use gc_server::Config;
use serde_json::{json, Value};
use std::sync::Arc;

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

fn sketch(tab: &str, id: &str, order: &str, g: Value) -> Value {
    json!({ "op": "add_feature", "tab": tab, "feature": {
        "id": id, "name": id, "order": order, "kind": "sketch", "suppressed": false,
        "params": { "plane": { "t": "refs", "v": ["plane:top"] }, "geometry": { "t": "json", "v": g } }
    }})
}

fn extrude(tab: &str, id: &str, order: &str, sk: &str, depth: &str) -> Value {
    json!({ "op": "add_feature", "tab": tab, "feature": {
        "id": id, "name": id, "order": order, "kind": "extrude", "suppressed": false,
        "params": {
            "profiles": { "t": "refs", "v": [format!("region:{sk}:l1+l2+l3+l4")] },
            "operation": { "t": "choice", "v": "new" },
            "depth": { "t": "expr", "v": depth }
        }
    }})
}

#[tokio::test]
async fn disk_cache_populates_even_when_client_sends_known_bodies() {
    gc_features::regen::cache::set_enabled(true);
    let dir = tempfile::tempdir().expect("tempdir");
    let disk = tempfile::tempdir().expect("disk cache dir");
    let mut config = Config::for_tests(dir.path().join("test.db"));
    config.regen_disk_cache_dir = Some(disk.path().to_path_buf());
    config.regen_disk_cache_mb = 64;
    let server = gc_server::start_with(config, Arc::new(OcctGeometry::new()))
        .await
        .expect("server starts");
    let s = TestServer {
        url: server.url(),
        server,
        dir,
    };
    let a = s.register("Dana", "dana@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    for op in [
        sketch(&tab, "sa", "V1", rect(0.0, 0.0, 20.0, 10.0)),
        extrude(&tab, "ea", "V2", "sa", "10 mm"),
        sketch(&tab, "sb", "V3", rect(40.0, 0.0, 50.0, 10.0)),
        extrude(&tab, "eb", "V4", "sb", "5 mm"),
    ] {
        a.op(&doc, "main", op).await;
    }
    let url = format!("/api/documents/{doc}/branches/main/regenerate");
    let seed = a.ok_post(&url, json!({ "tab_id": tab })).await;
    let h_first = seed["bodies"][0]["hash"].as_str().unwrap().to_string();

    // Edit only the second body so this revision is not on disk yet, while the
    // returning client already holds `h_first` in IndexedDB.
    a.op(&doc, "main", set_param(&tab, "eb", "depth", "8 mm"))
        .await;
    let r_client = a
        .ok_post(&url, json!({ "tab_id": tab, "known_bodies": [h_first] }))
        .await;
    assert_eq!(
        r_client["timings"]["bodies_unchanged"], 1,
        "{}",
        r_client["timings"]
    );
    assert_eq!(
        r_client["timings"]["bodies_sent"], 1,
        "{}",
        r_client["timings"]
    );

    // Wait briefly for the background disk write, then request with empty
    // `known_bodies` and confirm a disk hit returning BOTH full bodies.
    let mut disk_hit = None;
    for _ in 0..40 {
        let r = a.ok_post(&url, json!({ "tab_id": tab })).await;
        if r["timings"]["cache"] == "disk" {
            disk_hit = Some(r);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let hit = disk_hit.expect("cold rebuild with known_bodies must still populate disk cache");
    assert_eq!(hit["timings"]["bodies_sent"], 2, "{}", hit["timings"]);
    assert_eq!(hit["timings"]["bodies_unchanged"], 0, "{}", hit["timings"]);
    for b in hit["bodies"].as_array().unwrap() {
        assert!(
            b.get("unchanged").is_none(),
            "disk entry must hold full bodies: {b}"
        );
        assert!(
            b.get("positions").is_some() && b.get("indices").is_some(),
            "disk entry must hold full geometry: {b}"
        );
    }
}
