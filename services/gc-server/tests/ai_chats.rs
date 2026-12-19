//! The Assistant's saved chats (api/ai_chats.rs): per person and item, private.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::json;

#[tokio::test]
async fn chats_are_saved_per_item_and_private() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let list = |key: &str| format!("/api/ai/chats?document={doc}&key={key}");

    let entries = json!([{ "id": "m1", "role": "user", "content": "Add four M5 holes" }]);
    let saved = a
        .ok_put("/api/ai/chats/c1", json!({ "document_id": doc, "key": "d:t1", "title": "Add four M5 holes", "entries": entries }))
        .await;
    assert_eq!(saved["count"], 1);
    a.ok_put(
        "/api/ai/chats/c2",
        json!({ "document_id": doc, "key": "d:t1", "title": "", "entries": [] }),
    )
    .await;
    a.ok_put(
        "/api/ai/chats/c3",
        json!({ "document_id": doc, "key": "d:t2", "title": "Other tab", "entries": [] }),
    )
    .await;

    // Newest first, only this item's, without entries.
    let l = a.ok_get(&list("d:t1")).await;
    let ids: Vec<_> = l
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["c2", "c1"]);
    assert_eq!(l[0]["title"], "New chat");
    assert!(l[0].get("entries").is_none());

    // Without key, returns all of Ada's chats for the document across tabs.
    let all = a.ok_get(&format!("/api/ai/chats?document={doc}")).await;
    let mut all_ids: Vec<_> = all
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    all_ids.sort();
    assert_eq!(all_ids, ["c1", "c2", "c3"]);

    // Saving again updates in place and moves it to the top.
    let more = json!([{ "id": "m1", "role": "user", "content": "Add four M5 holes" }, { "id": "m2", "role": "assistant", "content": "Done." }]);
    a.ok_put(
        "/api/ai/chats/c1",
        json!({ "document_id": doc, "key": "d:t1", "title": "Add four M5 holes", "entries": more }),
    )
    .await;
    let c = a.ok_get("/api/ai/chats/c1").await;
    assert_eq!(c["entries"][1]["content"], "Done.");
    assert_eq!(c["count"], 2);
    assert_eq!(a.ok_get(&list("d:t1")).await[0]["id"], "c1");

    // Someone else can neither read, overwrite, list nor delete them.
    let b = s.register("Bob", "bob@example.com").await;
    let (st, _) = b.get("/api/ai/chats/c1").await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = b.get(&list("d:t1")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (bpid, bdoc) = b.new_doc(&b.first_org().await, "default").await;
    let _ = bpid;
    let (st, _) = b
        .put(
            "/api/ai/chats/c1",
            json!({ "document_id": bdoc, "key": "d:t1", "title": "x", "entries": [] }),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = b.delete("/api/ai/chats/c1").await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Shared as a viewer, Bob sees the document but still not Ada's chats.
    a.share(&doc, "bob@example.com", "viewer").await;
    assert_eq!(b.ok_get(&list("d:t1")).await.as_array().unwrap().len(), 0);
    assert_eq!(b.ok_get(&format!("/api/ai/chats?document={doc}")).await.as_array().unwrap().len(), 0);

    // Bad input.
    let (st, _) = a
        .put(
            "/api/ai/chats/c9",
            json!({ "document_id": doc, "key": "d:t1", "title": "x", "entries": {} }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = a
        .put(
            "/api/ai/chats/bad%20id",
            json!({ "document_id": doc, "key": "d:t1", "title": "x", "entries": [] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, _) = a.delete("/api/ai/chats/c2").await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert_eq!(a.ok_get(&list("d:t1")).await.as_array().unwrap().len(), 1);
}
