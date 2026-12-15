//! Regenerate with `preview` ops (UI contract C9): the geometry backend sees
//! the previewed document; the branch, its history and its clients never do.

mod common;

use async_trait::async_trait;
use common::*;
use gc_core::Document;
use gc_server::geometry::GeometryError;
use gc_server::{Config, GeometryService};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// Answers with the tab it was asked to regenerate, so a test can see exactly
/// which document reached the geometry backend.
struct EchoGeometry;

#[async_trait]
impl GeometryService for EchoGeometry {
    async fn regenerate(&self, document: &Document, tab_id: &str) -> Result<Value, GeometryError> {
        let tab = document
            .tabs
            .get(tab_id)
            .ok_or_else(|| GeometryError::NoTab(tab_id.to_string()))?;
        Ok(json!({ "tab": tab }))
    }
}

async fn start() -> TestServer {
    let dir = tempfile::tempdir().expect("tempdir");
    let config = Config::for_tests(dir.path().join("test.db"));
    let server = gc_server::start_with(config, Arc::new(EchoGeometry))
        .await
        .expect("server starts");
    TestServer {
        url: server.url(),
        server,
        dir,
    }
}

/// Owner with a doc whose Component has feature `f1` (depth 10 mm).
async fn setup(s: &TestServer) -> (Client, String, String) {
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    a.op(&doc, "main", add_feature(&tab, "f1", "Extrude 1"))
        .await;
    a.op(&doc, "main", set_param(&tab, "f1", "depth", "10 mm"))
        .await;
    (a, doc, tab)
}

fn regenerate(doc: &str) -> String {
    format!("/api/documents/{doc}/branches/main/regenerate")
}

#[tokio::test]
async fn preview_ops_reach_the_geometry_but_never_the_branch() {
    let s = start().await;
    let (a, doc, tab) = setup(&s).await;
    let before = a.head(&doc, "main").await;
    let mut ws = a.ws(&doc, "main").await;

    let r = a
        .ok_post(
            &regenerate(&doc),
            json!({
                "tab_id": tab,
                "preview": [
                    set_param(&tab, "f1", "depth", "25 mm"),
                    add_feature(&tab, "f2", "Extrude 2"),
                ],
            }),
        )
        .await;
    let features = &r["tab"]["kind"]["features"];
    assert_eq!(features["f1"]["params"]["depth"]["v"], "25 mm", "{r}");
    assert_eq!(features["f2"]["name"], "Extrude 2", "{r}");

    // Not persisted: same head, same content, no new history entry.
    let after = a.head(&doc, "main").await;
    assert_eq!(after["seq"], before["seq"]);
    assert_eq!(after["content_hash"], before["content_hash"]);
    assert_eq!(param(&after["doc"], &tab, "f1", "depth"), "10 mm");
    assert!(after["doc"]["tabs"][&tab]["kind"]["features"]
        .get("f2")
        .is_none());
    let h = a
        .ok_get(&format!("/api/documents/{doc}/branches/main/history"))
        .await;
    assert_eq!(h["head_seq"], before["seq"]);
    assert_eq!(h["ops"].as_array().map(Vec::len), Some(2));

    // Not broadcast: a client on the branch hears no op.
    while let Some(m) = ws.try_recv(Duration::from_millis(400)).await {
        assert_ne!(m["t"], "op", "preview broadcast: {m}");
    }
    ws.close().await;

    // The next plain regeneration sees the branch as it is.
    let plain = a.ok_post(&regenerate(&doc), json!({ "tab_id": tab })).await;
    assert_eq!(
        plain["tab"]["kind"]["features"]["f1"]["params"]["depth"]["v"],
        "10 mm"
    );
}

#[tokio::test]
async fn preview_applies_on_top_of_the_requested_point_in_history() {
    let s = start().await;
    let (a, doc, tab) = setup(&s).await;
    // At seq 1, f1 exists but has no depth yet.
    let r = a
        .ok_post(
            &regenerate(&doc),
            json!({ "tab_id": tab, "at": "seq:main:1", "preview": [set_param(&tab, "f1", "depth", "7 mm")] }),
        )
        .await;
    assert_eq!(
        r["tab"]["kind"]["features"]["f1"]["params"]["depth"]["v"],
        "7 mm"
    );
    assert_eq!(
        param(&a.head(&doc, "main").await["doc"], &tab, "f1", "depth"),
        "10 mm"
    );
}

#[tokio::test]
async fn invalid_preview_ops_are_rejected_with_400() {
    let s = start().await;
    let (a, doc, tab) = setup(&s).await;
    let before = a.head(&doc, "main").await;

    // An op that does not apply names its position and the reason.
    let (st, v) = a
        .post(
            &regenerate(&doc),
            json!({ "tab_id": tab, "preview": [
                set_param(&tab, "f1", "depth", "12 mm"),
                set_param(&tab, "nope", "depth", "1 mm"),
            ] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["error"]["code"], "bad_request");
    assert_eq!(
        v["error"]["message"],
        "preview op 1 is invalid: feature `nope` not found"
    );

    // Something that is not an op at all fails before anything runs.
    let (st, v) = a
        .post(
            &regenerate(&doc),
            json!({ "tab_id": tab, "preview": [{ "op": "explode" }] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert!(
        v["error"]["message"]
            .as_str()
            .is_some_and(|m| m.contains("preview")),
        "{v}"
    );

    let after = a.head(&doc, "main").await;
    assert_eq!(after["seq"], before["seq"]);
    assert_eq!(after["content_hash"], before["content_hash"]);
}

#[tokio::test]
async fn viewers_can_preview_since_nothing_is_written() {
    let s = start().await;
    let (a, doc, tab) = setup(&s).await;
    let v = s.register("Vic", "vic@example.com").await;
    a.share(&doc, "vic@example.com", "viewer").await;
    let r = v
        .ok_post(
            &regenerate(&doc),
            json!({ "tab_id": tab, "preview": [set_param(&tab, "f1", "depth", "3 mm")] }),
        )
        .await;
    assert_eq!(
        r["tab"]["kind"]["features"]["f1"]["params"]["depth"]["v"],
        "3 mm"
    );
    // The same viewer still cannot write.
    let (st, _) = v
        .post(
            &format!("/api/documents/{doc}/branches/main/ops"),
            json!({ "op": set_param(&tab, "f1", "depth", "3 mm") }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert_eq!(
        param(&a.head(&doc, "main").await["doc"], &tab, "f1", "depth"),
        "10 mm"
    );
}

/// Only Components rebuild: an Assembly tab is a 400 that says so, never the bare 500 an MCP
/// suggest_fasteners on an assembly with sub-assemblies used to get (jet-engine run, 2026-12-06).
#[tokio::test]
async fn regenerating_a_tab_that_is_not_a_component_says_so() {
    let s = start().await;
    let (a, doc, _tab) = setup(&s).await;
    a.op(
        &doc,
        "main",
        json!({ "op": "create_tab", "tab": { "id": "asm1", "name": "Engine", "order": "W",
            "kind": { "type": "assembly", "collections": {} } } }),
    )
    .await;
    let (st, v) = a.post(&regenerate(&doc), json!({ "tab_id": "asm1" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(
        v["error"]["message"],
        "`Engine` is an Assembly tab: regenerate rebuilds Components only"
    );
}
