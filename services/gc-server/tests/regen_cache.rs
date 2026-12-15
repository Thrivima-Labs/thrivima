//! Incremental regeneration through the endpoint (perf contract 2026-11-17):
//! body hashes, `known_bodies` → `unchanged`, the new timings, previews and
//! the pick model reusing the model's checkpoints, response compression and
//! the kill switch. One test: the kill switch is process-wide.

mod common;

use common::*;
use gc_server::config::Switch;
use gc_server::geometry::OcctGeometry;
use gc_server::Config;
use serde_json::{json, Value};
use std::sync::Arc;

async fn start(tweak: impl FnOnce(&mut Config)) -> TestServer {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut config = Config::for_tests(dir.path().join("test.db"));
    tweak(&mut config);
    let server = gc_server::start_with(config, Arc::new(OcctGeometry::new()))
        .await
        .expect("server starts");
    TestServer {
        url: server.url(),
        server,
        dir,
    }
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

fn hashes(r: &Value) -> Vec<String> {
    r["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["hash"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn regenerations_reuse_checkpoints_and_send_only_changed_bodies() {
    let s = start(|_| {}).await;
    let a = s.register("Ada", "ada@example.com").await;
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

    let r1 = a.ok_post(&url, json!({ "tab_id": tab })).await;
    let t = &r1["timings"];
    assert_eq!(t["cache"], "miss", "{t}");
    assert_eq!(t["features_rebuilt"], 4, "{t}");
    assert_eq!(t["features_reused"], 0, "{t}");
    assert_eq!(t["bodies_sent"], 2, "{t}");
    assert_eq!(t["bodies_unchanged"], 0, "{t}");
    let total = t["total_ms"].as_f64().unwrap();
    assert!(
        total + 0.02 >= t["regen_ms"].as_f64().unwrap() + t["output_ms"].as_f64().unwrap(),
        "{t}"
    );
    // Every phase before the kernel is reported too, and together they fit in the whole: a
    // slow request says where its time went (the wait for a worker, linked documents…).
    let phases = [
        "load_ms",
        "sources_ms",
        "blobs_ms",
        "queued_ms",
        "regen_ms",
        "output_ms",
    ];
    let sum: f64 = phases
        .iter()
        .map(|k| t[*k].as_f64().unwrap_or_else(|| panic!("{k} missing: {t}")))
        .sum();
    assert!(sum <= total + 0.1, "phases {sum} > total {total}: {t}");
    assert!(t.get("joined").is_none(), "{t}");
    assert!(t["workers"].as_u64().is_some_and(|n| n >= 1), "{t}");
    let h1 = hashes(&r1);
    assert_eq!(h1.len(), 2);
    for h in &h1 {
        assert!(
            h.len() == 16
                && h.chars()
                    .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)),
            "{h}"
        );
    }
    assert_ne!(h1[0], h1[1]);

    // The same request knowing both bodies: every feature reused, nothing resent.
    let r2 = a
        .ok_post(&url, json!({ "tab_id": tab, "known_bodies": h1 }))
        .await;
    let t = &r2["timings"];
    assert_eq!(t["cache"], "hit", "{t}");
    assert_eq!(t["features_reused"], 4, "{t}");
    assert_eq!(t["bodies_unchanged"], 2, "{t}");
    assert_eq!(hashes(&r2), h1);
    for b in r2["bodies"].as_array().unwrap() {
        let keys: Vec<&String> = b.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 4, "{b}");
        assert_eq!(b["unchanged"], true);
        assert!(b["name"].is_string() && b["id"].is_string());
    }
    // Without known_bodies the same hashes come with the full bodies.
    let r2b = a.ok_post(&url, json!({ "tab_id": tab })).await;
    assert_eq!(hashes(&r2b), h1);
    assert_eq!(r2b["bodies"], r1["bodies"]);

    // A preview of the last extrude: three features reused, only its body sent.
    let preview = json!([set_param(&tab, "eb", "depth", "7 mm")]);
    let r3 = a
        .ok_post(
            &url,
            json!({ "tab_id": tab, "preview": preview, "known_bodies": h1 }),
        )
        .await;
    let t = &r3["timings"];
    assert_eq!(t["cache"], "partial", "{t}");
    assert_eq!(t["features_reused"], 3, "{t}");
    assert_eq!(t["features_rebuilt"], 1, "{t}");
    assert_eq!(t["bodies_unchanged"], 1, "{t}");
    assert_eq!(t["bodies_sent"], 1, "{t}");
    let sent = r3["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b.get("unchanged").is_none())
        .unwrap();
    assert_eq!(sent["id"], "eb");
    assert!(!h1.contains(&sent["hash"].as_str().unwrap().to_string()));
    // The pick model (rollback before the edited feature) is all reused.
    let r4 = a
        .ok_post(
            &url,
            json!({ "tab_id": tab, "preview": preview, "rollback": "sb" }),
        )
        .await;
    assert_eq!(r4["timings"]["cache"], "hit", "{}", r4["timings"]);
    // Committing the previewed edit finds the preview's checkpoints.
    a.op(&doc, "main", set_param(&tab, "eb", "depth", "7 mm"))
        .await;
    let r5 = a.ok_post(&url, json!({ "tab_id": tab })).await;
    assert_eq!(r5["timings"]["cache"], "hit", "{}", r5["timings"]);
    assert_eq!(hashes(&r5), hashes(&r3));

    // Compressed when the client accepts it.
    let resp = a
        .http
        .post(format!("{}{url}", a.base))
        .header("accept-encoding", "gzip")
        .json(&json!({ "tab_id": tab }))
        .send()
        .await
        .unwrap();
    assert!(resp.status().is_success());
    assert_eq!(
        resp.headers()
            .get("content-encoding")
            .and_then(|v| v.to_str().ok()),
        Some("gzip")
    );
    let resp = a
        .http
        .post(format!("{}{url}", a.base))
        .header("accept-encoding", "br")
        .json(&json!({ "tab_id": tab }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        resp.headers()
            .get("content-encoding")
            .and_then(|v| v.to_str().ok()),
        Some("br")
    );
    drop(s);

    // The kill switch: every feature rebuilt, results identical.
    let s = start(|c| c.regen_cache = Switch::Off).await;
    let a = s.register("Bob", "bob@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab2 = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    for op in [
        sketch(&tab2, "sa", "V1", rect(0.0, 0.0, 20.0, 10.0)),
        extrude(&tab2, "ea", "V2", "sa", "10 mm"),
    ] {
        a.op(&doc, "main", op).await;
    }
    let url = format!("/api/documents/{doc}/branches/main/regenerate");
    for _ in 0..2 {
        let r = a.ok_post(&url, json!({ "tab_id": tab2 })).await;
        assert_eq!(r["timings"]["cache"], "off", "{}", r["timings"]);
        assert_eq!(r["timings"]["features_rebuilt"], 2);
        assert_eq!(
            r["bodies"][0]["hash"], r1["bodies"][0]["hash"],
            "same body, same hash"
        );
    }
    gc_features::regen::cache::set_enabled(true);
}

#[tokio::test]
async fn regenerate_batch_streams_ndjson_for_multiple_tabs() {
    gc_features::regen::cache::set_enabled(true);
    let s = start(|_| {}).await;
    let a = s.register("Cara", "cara@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab1 = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    a.op(
        &doc,
        "main",
        json!({ "op": "create_tab", "tab": { "id": "ps2", "name": "Part 2", "order": "W", "kind": { "type": "part_studio", "variables": {}, "features": {} } } }),
    )
    .await;
    for op in [
        sketch(&tab1, "sa", "V1", rect(0.0, 0.0, 12.0, 8.0)),
        extrude(&tab1, "ea", "V2", "sa", "4 mm"),
        sketch("ps2", "sb", "V1", rect(0.0, 0.0, 6.0, 6.0)),
        extrude("ps2", "eb", "V2", "sb", "9 mm"),
    ] {
        a.op(&doc, "main", op).await;
    }

    let url = format!(
        "{}/api/documents/{doc}/branches/main/regenerate-batch",
        a.base
    );
    let gz_resp = a
        .http
        .post(&url)
        .header("accept-encoding", "gzip")
        .json(&json!({
            "items": [
                { "tab_id": tab1 },
                { "tab_id": "ps2" }
            ]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(gz_resp.status(), 200);
    assert_eq!(
        gz_resp
            .headers()
            .get("content-encoding")
            .and_then(|v| v.to_str().ok()),
        Some("gzip")
    );
    let gz_bytes = gz_resp.bytes().await.unwrap();
    let mut gz_decoder = flate2::read::GzDecoder::new(gz_bytes.as_ref());
    let mut gz_body = String::new();
    std::io::Read::read_to_string(&mut gz_decoder, &mut gz_body).unwrap();
    let gz_rows: Vec<Value> = gz_body
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(gz_rows.len(), 2);
    assert!(gz_rows.iter().all(|r| r["ok"] == true));

    let resp = a
        .http
        .post(&url)
        .json(&json!({
            "items": [
                { "tab_id": tab1 },
                { "tab_id": "ps2" },
                { "tab_id": "no_such_tab" }
            ]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    assert_eq!(
        resp.headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok()),
        Some("application/x-ndjson")
    );
    let body = resp.text().await.unwrap();
    let rows: Vec<Value> = body
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(rows.len(), 3, "{rows:?}");
    let row = |idx: usize| rows.iter().find(|r| r["index"] == idx).unwrap();
    assert_eq!(row(0)["ok"], true);
    assert_eq!(row(0)["result"]["bodies"].as_array().unwrap().len(), 1);
    assert_eq!(row(1)["ok"], true);
    assert_eq!(row(1)["result"]["bodies"].as_array().unwrap().len(), 1);
    assert_eq!(row(2)["ok"], false);
    assert_eq!(row(2)["status"], 404);
}
