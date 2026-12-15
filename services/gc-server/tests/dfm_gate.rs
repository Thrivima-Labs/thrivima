//! R7-I: the release gate runs the manufacturability check on the released
//! version itself. These servers have no geometry kernel, so the check cannot
//! run: a warning gate records why and releases, a blocking gate refuses.
//! (The checks themselves are proven in gc-features' tests/dfm.rs and the e2e.)

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::json;

#[tokio::test]
async fn the_gate_is_off_until_a_part_declares_a_process_then_warns_or_blocks() {
    let s = TestServer::start().await;
    let a = s.register("Author", "author@acme.test").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    a.op(&doc, "main", add_feature(&tab, "f1", "Extrude 1"))
        .await;
    let version = |name: &'static str| {
        let (a, doc) = (&a, doc.clone());
        async move {
            a.ok_post(
                &format!("/api/documents/{doc}/versions"),
                json!({ "name": name }),
            )
            .await["id"]
                .as_str()
                .unwrap()
                .to_string()
        }
    };
    let release = |v: String, title: &'static str| {
        let (a, doc, tab) = (&a, doc.clone(), tab.clone());
        async move {
            a.post(
                &format!("/api/documents/{doc}/releases"),
                json!({ "version_id": v, "title": title, "items": [{ "tab_id": tab }] }),
            )
            .await
        }
    };

    // No process declared: no gate, no report.
    let (st, r) = release(version("V1").await, "R1").await;
    assert_eq!(st, StatusCode::CREATED, "{r}");
    assert!(r.get("dfm").is_none(), "{r}");

    // A part made by FDM: the gate warns; the check could not run here, and the report says why.
    a.op(&doc, "main", json!({ "op": "set_entry", "tab": tab, "collection": "parts", "id": "body-1", "value": { "made_by": "fdm" } })).await;
    let (st, r) = release(version("V2").await, "R2").await;
    assert_eq!(st, StatusCode::CREATED, "{r}");
    let hash = r["dfm"]["report"]["hash"]
        .as_str()
        .expect("the report is stored with the release")
        .to_string();
    let blobs = a.ok_get(&format!("/api/documents/{doc}/blobs")).await;
    assert!(
        blobs
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["hash"] == hash.as_str()
                && b["name"].as_str().unwrap().starts_with("DFM report")),
        "{blobs}"
    );

    // Opted in to block: a check that cannot run stops the release.
    a.op(&doc, "main", json!({ "op": "set_entry", "tab": tab, "collection": "dfm", "id": "profile", "value": { "gate": "block" } })).await;
    let (st, r) = release(version("V3").await, "R3").await;
    assert_eq!(st, StatusCode::CONFLICT, "{r}");
    assert!(r.to_string().contains("manufacturability"), "{r}");
}
