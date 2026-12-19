mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};

/// Owner with a doc whose Component has feature `f1` (depth 10 mm).
async fn setup(s: &TestServer) -> (Client, String, String, String) {
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    a.op(&doc, "main", add_feature(&tab, "f1", "Extrude 1"))
        .await;
    a.op(&doc, "main", set_param(&tab, "f1", "depth", "10 mm"))
        .await;
    (a, org, doc, tab)
}

#[tokio::test]
async fn versions_micro_versions_and_diff() {
    let s = TestServer::start().await;
    let (a, org, doc, tab) = setup(&s).await;
    let v1 = a
        .ok_post(
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "V1", "description": "first cut" }),
        )
        .await;
    assert_eq!(v1["seq"], 2);
    assert_eq!(v1["branch_name"], "main");
    let head = a.head(&doc, "main").await;
    assert_eq!(v1["content_hash"], head["content_hash"]);

    a.op(&doc, "main", set_param(&tab, "f1", "depth", "20 mm"))
        .await;
    let scad = tab_of(&head["doc"], "scad");
    a.op(
        &doc,
        "main",
        json!({ "op": "set_scad_source", "tab": scad, "source": "cube(10);\nsphere(4);\n" }),
    )
    .await;

    // History summary for the parameter change.
    let h = a
        .ok_get(&format!("/api/documents/{doc}/branches/main/history"))
        .await;
    assert_eq!(h["ops"][1]["summary"], "Set Extrude 1 depth to 20 mm");
    assert_eq!(h["ops"][1]["user"]["name"], "Ada");

    // Micro-version: state at seq 2 equals the version.
    let at2 = a
        .ok_get(&format!("/api/documents/{doc}/branches/main/at/2"))
        .await;
    assert_eq!(at2["content_hash"], v1["content_hash"]);
    assert_eq!(param(&at2["doc"], &tab, "f1", "depth"), "10 mm");
    let (st, _) = a
        .get(&format!("/api/documents/{doc}/branches/main/at/99"))
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Version list/get.
    let list = a.ok_get(&format!("/api/documents/{doc}/versions")).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let got = a
        .ok_get(&format!(
            "/api/documents/{doc}/versions/{}",
            v1["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(param(&got["doc"], &tab, "f1", "depth"), "10 mm");

    // Diff version → branch head.
    let d = a
        .ok_get(&format!(
            "/api/documents/{doc}/diff?from=version:{}&to=branch:main",
            v1["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(d["identical"], false);
    assert_eq!(d["from"]["seq"], 2);
    assert_eq!(d["to"]["seq"], 4);
    let params = d["params"].as_array().unwrap();
    assert_eq!(params.len(), 1);
    assert_eq!(params[0]["feature_name"], "Extrude 1");
    assert_eq!(params[0]["key"], "depth");
    assert_eq!(params[0]["old"], json!({ "t": "expr", "v": "10 mm" }));
    assert_eq!(params[0]["new"], json!({ "t": "expr", "v": "20 mm" }));
    assert_eq!(d["scad"][0]["tab_id"], scad.as_str());
    assert!(d["scad"][0]["unified"]
        .as_str()
        .unwrap()
        .contains("+sphere(4);"));
    // seq refs work too, and identical refs diff to nothing.
    let d = a
        .ok_get(&format!(
            "/api/documents/{doc}/diff?from=seq:main:2&to=version:{}",
            v1["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(d["identical"], true);
    let (st, _) = a
        .get(&format!(
            "/api/documents/{doc}/diff?from=bogus:x&to=branch:main"
        ))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=version.create"))
        .await;
    assert_eq!(log.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn branch_merge_clean_then_conflict_with_resolution() {
    let s = TestServer::start().await;
    let (a, _org, doc, tab) = setup(&s).await;
    let b = a
        .ok_post(
            &format!("/api/documents/{doc}/branches"),
            json!({ "name": "feature/taper", "from": "branch:main" }),
        )
        .await;
    assert_eq!(b["base_seq"], 2);
    let br = "feature%2Ftaper";
    // Different properties on each branch.
    a.op(&doc, br, set_param(&tab, "f1", "taper", "2 deg"))
        .await;
    a.op(
        &doc,
        br,
        json!({ "op": "rename_feature", "tab": tab, "feature": "f1", "name": "Boss" }),
    )
    .await;
    a.op(&doc, br, add_feature(&tab, "f2", "Fillet 1")).await;
    a.op(&doc, "main", set_param(&tab, "f1", "depth", "20 mm"))
        .await;

    let p = a
        .ok_post(
            &format!("/api/documents/{doc}/merge/preview"),
            json!({ "source": "feature/taper", "target": "main" }),
        )
        .await;
    assert_eq!(p["clean"], true, "{p}");
    assert_eq!(p["base"]["branch"], "main");
    assert_eq!(p["base"]["seq"], 2);
    let m = a
        .ok_post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "feature/taper", "target": "main" }),
        )
        .await;
    assert_eq!(m["noop"], false);
    assert_eq!(m["summary"], "Merged branch feature/taper into main");
    let head = a.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f1", "depth"), "20 mm");
    assert_eq!(param(&head["doc"], &tab, "f1", "taper"), "2 deg");
    assert_eq!(
        head["doc"]["tabs"][&tab]["kind"]["features"]["f1"]["name"],
        "Boss"
    );
    assert!(head["doc"]["tabs"][&tab]["kind"]["features"]["f2"].is_object());
    // The merge is a single op in history.
    let merge_seq = m["seq"].as_u64().unwrap();
    assert_eq!(merge_seq, 4);
    let h = a
        .ok_get(&format!(
            "/api/documents/{doc}/branches/main/history?limit=1"
        ))
        .await;
    assert_eq!(
        h["ops"][0]["summary"],
        "Merged branch feature/taper into main"
    );
    assert_eq!(h["ops"][0]["op"]["op"], "batch");

    // Merging again is a no-op (base advanced to the merged source head).
    let m = a
        .ok_post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "feature/taper", "target": "main" }),
        )
        .await;
    assert_eq!(m["noop"], true);

    // Now conflicting edits to the same parameter.
    a.op(&doc, br, set_param(&tab, "f1", "depth", "30 mm"))
        .await;
    a.op(&doc, "main", set_param(&tab, "f1", "depth", "40 mm"))
        .await;
    let path = format!("tabs/{tab}/features/f1/params/depth");
    let p = a
        .ok_post(
            &format!("/api/documents/{doc}/merge/preview"),
            json!({ "source": "feature/taper", "target": "main" }),
        )
        .await;
    assert_eq!(p["clean"], false);
    assert_eq!(p["conflicts"][0]["path"], path.as_str());
    assert_eq!(p["conflicts"][0]["ours"]["v"], "40 mm");
    assert_eq!(p["conflicts"][0]["theirs"]["v"], "30 mm");
    // Base is the source head that was merged last time (git merge-base semantics).
    assert_eq!(p["conflicts"][0]["base"]["v"], "10 mm");

    let (st, v) = a
        .post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "feature/taper", "target": "main" }),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(v["error"]["details"]["unresolved"][0], path.as_str());

    let mut resolutions = serde_json::Map::new();
    resolutions.insert(path.clone(), json!("theirs"));
    let m = a
        .ok_post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "feature/taper", "target": "main", "resolutions": resolutions }),
        )
        .await;
    assert_eq!(m["conflicts_resolved"], 1);
    let head = a.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f1", "depth"), "30 mm");

    // The merge is one undo step for the user who merged.
    let mut ws = a.ws(&doc, "main").await;
    ws.send(json!({ "t": "undo", "cseq": 1 })).await;
    let u = ws.recv_until(|m| m["t"] == "op").await;
    assert!(u["summary"]
        .as_str()
        .unwrap()
        .starts_with("Undo: Merged branch"));
    let head = a.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f1", "depth"), "40 mm");
    ws.close().await;

    // Literal-value resolution of a fresh conflict.
    a.op(&doc, br, set_param(&tab, "f1", "depth", "50 mm"))
        .await;
    a.op(&doc, "main", set_param(&tab, "f1", "depth", "60 mm"))
        .await;
    let mut resolutions = serde_json::Map::new();
    resolutions.insert(path.clone(), json!({ "t": "expr", "v": "35 mm" }));
    a.ok_post(
        &format!("/api/documents/{doc}/merge"),
        json!({ "source": "feature/taper", "target": "main", "resolutions": resolutions }),
    )
    .await;
    let head = a.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f1", "depth"), "35 mm");

    // Branches list + rename.
    let list = a.ok_get(&format!("/api/documents/{doc}/branches")).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    let r = a
        .ok_patch(
            &format!("/api/documents/{doc}/branches/{br}"),
            json!({ "name": "taper" }),
        )
        .await;
    assert_eq!(r["name"], "taper");
    // Branch from a micro-version.
    let old = a
        .ok_post(
            &format!("/api/documents/{doc}/branches"),
            json!({ "name": "old", "from": "seq:main:1" }),
        )
        .await;
    let oh = a.head(&doc, "old").await;
    assert_eq!(old["base_seq"], 1);
    assert!(param(&oh["doc"], &tab, "f1", "depth").is_null());
}

#[tokio::test]
async fn design_review_on_protected_branch() {
    let s = TestServer::start().await;
    let (a, org, doc, tab) = setup(&s).await;
    let b = s.register("Bob", "bob@example.com").await;
    a.share(&doc, "bob@example.com", "editor").await;
    a.ok_patch(
        &format!("/api/documents/{doc}/branches/main"),
        json!({ "protected": true }),
    )
    .await;
    // Editors cannot protect branches.
    let (st, _) = b
        .patch(
            &format!("/api/documents/{doc}/branches/main"),
            json!({ "protected": false }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Direct ops on protected main are rejected for editors.
    let mut ws = b.ws(&doc, "main").await;
    assert_eq!(ws.snapshot["branch"]["protected"], true);
    ws.send(json!({ "t": "op", "cseq": 5, "op": set_param(&tab, "f1", "depth", "1 mm") }))
        .await;
    let r = ws.recv_until(|m| m["t"] == "reject").await;
    assert!(r["error"].as_str().unwrap().contains("protected"));
    ws.close().await;
    // ...but allowed for the document owner.
    a.op(&doc, "main", set_param(&tab, "f1", "note", "owner edit"))
        .await;

    b.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "bob-fix" }),
    )
    .await;
    b.op(&doc, "bob-fix", set_param(&tab, "f1", "depth", "12 mm"))
        .await;
    // Direct merge into a protected branch requires an approved review.
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "bob-fix", "target": "main" }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    let r = b
        .ok_post(
            &format!("/api/documents/{doc}/reviews"),
            json!({ "title": "Thicker boss", "description": "Depth 12", "source": "bob-fix", "target": "main", "reviewers": [a.id] }),
        )
        .await;
    let rid = r["id"].as_str().unwrap().to_string();
    assert_eq!(r["status"], "open");
    assert_eq!(r["reviewers"][0]["state"], "pending");
    let n = a.ok_get("/api/notifications").await;
    assert_eq!(n[0]["kind"], "review_requested");

    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/reviews/{rid}/merge"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "needs an approval first");
    // Authors cannot approve their own review.
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/reviews/{rid}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Review comment thread.
    a.ok_post(
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": "Why 12?", "anchor": { "review_id": rid } }),
    )
    .await;
    let detail = a
        .ok_get(&format!("/api/documents/{doc}/reviews/{rid}"))
        .await;
    assert_eq!(detail["merge_status"]["clean"], true);
    assert_eq!(detail["merge_status"]["approved"], false);
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/reviews/{rid}/approve"),
            json!({ "comment": "LGTM" }),
        )
        .await;
    assert_eq!(r["approvals"], 1);
    let thread = a
        .ok_get(&format!("/api/documents/{doc}/comments?review={rid}"))
        .await;
    assert_eq!(thread.as_array().unwrap().len(), 2);
    let n = b.ok_get("/api/notifications").await;
    assert_eq!(n[0]["kind"], "review_approved");

    let m = b
        .ok_post(
            &format!("/api/documents/{doc}/reviews/{rid}/merge"),
            json!({}),
        )
        .await;
    assert_eq!(m["review"]["status"], "merged");
    assert_eq!(m["merge"]["noop"], false);
    let head = a.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f1", "depth"), "12 mm");
    assert_eq!(param(&head["doc"], &tab, "f1", "note"), "owner edit");
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/reviews/{rid}/merge"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);

    let list = a
        .ok_get(&format!("/api/documents/{doc}/reviews?status=merged"))
        .await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=merge"))
        .await;
    assert_eq!(log[0]["details"]["review_id"], rid.as_str());
}

#[tokio::test]
async fn comments_mentions_and_notifications() {
    let s = TestServer::start().await;
    let (a, _org, doc, tab) = setup(&s).await;
    let b = s.register("Bob", "bob@example.com").await;
    let c = s.register("Cy", "cy@example.com").await;
    a.share(&doc, "bob@example.com", "commenter").await;
    let mut ws = a.ws(&doc, "main").await;

    let body = format!("Check this @[Bob](user:{}) and @[Cy](user:{})", b.id, c.id);
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/comments"),
            json!({
                "body": body,
                "anchor": { "tab_id": tab, "feature_id": "f1", "geometry": { "face": "F3", "point": [1, 2, 3] } },
                "assignee_id": b.id,
                "due_date": "2026-12-01"
            }),
        )
        .await;
    let cid = r["comment"]["id"].as_str().unwrap().to_string();
    let warnings = r["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 1);
    assert_eq!(warnings[0]["user_id"], c.id.as_str());
    assert_eq!(r["comment"]["anchor"]["geometry"]["face"], "F3");
    assert_eq!(r["comment"]["assignee"]["id"], b.id.as_str());

    // Live update to connected clients.
    let live = ws.recv_until(|m| m["t"] == "comment").await;
    assert_eq!(live["event"], "created");
    assert_eq!(live["comment"]["id"], cid.as_str());

    // Bob got a mention + assignment; Cy (no access) got nothing.
    let n = b.ok_get("/api/notifications?unread=true").await;
    let kinds: Vec<&str> = n
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.contains(&"mention"), "{kinds:?}");
    assert!(kinds.contains(&"comment_assigned"));
    assert_eq!(
        b.ok_get("/api/notifications/unread-count").await["count"],
        3
    ); // share + mention + assignment
    assert_eq!(
        c.ok_get("/api/notifications/unread-count").await["count"],
        0
    );
    let nid = n[0]["id"].as_str().unwrap();
    let (st, _) = b
        .post(&format!("/api/notifications/{nid}/read"), json!({}))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert_eq!(
        b.ok_get("/api/notifications/unread-count").await["count"],
        2
    );
    b.ok_post("/api/notifications/read-all", json!({})).await;
    assert_eq!(
        b.ok_get("/api/notifications/unread-count").await["count"],
        0
    );

    // Reply threads under the root; resolve; filters.
    b.ok_post(
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": "On it", "parent_id": cid }),
    )
    .await;
    let threads = a.ok_get(&format!("/api/documents/{doc}/comments")).await;
    assert_eq!(threads.as_array().unwrap().len(), 1);
    assert_eq!(threads[0]["replies"][0]["body"], "On it");
    a.ok_post(
        &format!("/api/documents/{doc}/comments/{cid}/resolve"),
        json!({}),
    )
    .await;
    let open = a
        .ok_get(&format!("/api/documents/{doc}/comments?status=open"))
        .await;
    assert!(open.as_array().unwrap().is_empty());
    let by_tab = a
        .ok_get(&format!(
            "/api/documents/{doc}/comments?status=resolved&tab={tab}"
        ))
        .await;
    assert_eq!(by_tab.as_array().unwrap().len(), 1);
    let upd = ws
        .recv_until(|m| m["t"] == "comment" && m["comment"]["resolved"] == true)
        .await;
    assert_eq!(upd["event"], "updated");

    // Only the author edits; others cannot delete.
    let (st, _) = b
        .patch(
            &format!("/api/documents/{doc}/comments/{cid}"),
            json!({ "body": "hijack" }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = b
        .delete(&format!("/api/documents/{doc}/comments/{cid}"))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let e = a
        .ok_patch(
            &format!("/api/documents/{doc}/comments/{cid}"),
            json!({ "body": "Edited", "assignee_id": null }),
        )
        .await;
    assert_eq!(e["comment"]["body"], "Edited");
    assert!(e["comment"]["assignee"].is_null());
    let (st, _) = a
        .delete(&format!("/api/documents/{doc}/comments/{cid}"))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    // A deleted root with replies stays as a tombstone.
    let threads = a.ok_get(&format!("/api/documents/{doc}/comments")).await;
    assert_eq!(threads[0]["deleted"], true);
    assert_eq!(threads[0]["body"], "");
    ws.close().await;
}

#[tokio::test]
async fn restart_reloads_from_database() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("persist.db");
    let server = start_server(&db, |c| c.snapshot_every = 5).await;
    let url = server.url();
    let a = Client::register(&url, "Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    let mut ws = a.ws(&doc, "main").await;
    ws.send(json!({ "t": "op", "cseq": 0, "op": add_feature(&tab, "f", "F") }))
        .await;
    for i in 1..=23u64 {
        ws.send(
            json!({ "t": "op", "cseq": i, "op": set_param(&tab, "f", "d", &format!("{i} mm")) }),
        )
        .await;
    }
    ws.recv_until(|m| m["t"] == "op" && m["seq"] == 24).await;
    // Undo once so the reloaded undo stack can be checked too.
    ws.send(json!({ "t": "undo", "cseq": 99 })).await;
    ws.recv_until(|m| m["t"] == "op" && m["seq"] == 25).await;
    ws.close().await;
    let before: Value = a.head(&doc, "main").await;
    assert_eq!(param(&before["doc"], &tab, "f", "d"), "22 mm");
    server.shutdown().await;

    let server = start_server(&db, |c| c.snapshot_every = 5).await;
    let url2 = server.url();
    // Sessions survive restarts (tokens are stored hashed in the DB).
    let mut a2 = Client::login(&url2, "ada@example.com").await;
    a2.token.clone_from(&a.token);
    let after = a2.head(&doc, "main").await;
    assert_eq!(after["seq"], 25);
    assert_eq!(after["content_hash"], before["content_hash"]);
    // Undo/redo state was rebuilt from the op log: redo re-applies the undone edit.
    let mut ws = a2.ws(&doc, "main").await;
    assert_eq!(ws.snapshot["seq"], 25);
    ws.send(json!({ "t": "redo", "cseq": 1 })).await;
    let m = ws.recv_until(|m| m["t"] == "op").await;
    assert_eq!(m["seq"], 26);
    let head = a2.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f", "d"), "23 mm");
    ws.close().await;
    server.shutdown().await;
}

#[tokio::test]
async fn a_client_label_names_the_edit_in_history() {
    let s = TestServer::start().await;
    let (a, _org, doc, tab) = setup(&s).await;
    let batch = json!({ "op": "batch", "ops": [
        add_feature(&tab, "h1", "Hole 1"),
        add_feature(&tab, "h2", "Hole 2"),
        set_param(&tab, "h1", "diameter", "5 mm"),
    ] });
    // Over WebSocket, as the in-app assistant commits.
    let mut ws = a.ws(&doc, "main").await;
    ws.send(json!({ "t": "op", "cseq": 1, "op": batch, "label": "Assistant:\n added 2 holes" }))
        .await;
    let m = ws.recv_until(|m| m["t"] == "op" && m["cseq"] == 1).await;
    assert_eq!(m["summary"], "Assistant: added 2 holes");
    ws.close().await;
    // Over REST, as an agent through the API would.
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/ops"),
            json!({ "op": set_param(&tab, "h2", "diameter", "6 mm"), "label": "Claude: widened Hole 2" }),
        )
        .await;
    assert_eq!(r["summary"], "Claude: widened Hole 2");
    // A blank label leaves the generated summary.
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/ops"),
            json!({ "op": set_param(&tab, "h2", "depth", "3 mm"), "label": "  " }),
        )
        .await;
    assert_eq!(r["summary"], "Set Hole 2 depth to 3 mm");

    // The label is persisted: history after a restart still has it.
    let db = s.db_path();
    let TestServer { server, dir, .. } = s;
    server.shutdown().await;
    let server = start_server(&db, |_| {}).await;
    let a = Client::login(&server.url(), "ada@example.com").await;
    let h = a
        .ok_get(&format!(
            "/api/documents/{doc}/branches/main/history?limit=3"
        ))
        .await;
    let summaries: Vec<&str> = h["ops"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["summary"].as_str().unwrap())
        .collect();
    assert_eq!(
        summaries,
        [
            "Set Hole 2 depth to 3 mm",
            "Claude: widened Hole 2",
            "Assistant: added 2 holes"
        ]
    );
    // Undo names it too.
    let mut ws = a.ws(&doc, "main").await;
    ws.send(json!({ "t": "undo", "cseq": 1 })).await;
    ws.send(json!({ "t": "undo", "cseq": 2 })).await;
    ws.send(json!({ "t": "undo", "cseq": 3 })).await;
    let m = ws.recv_until(|m| m["t"] == "op" && m["cseq"] == 3).await;
    assert_eq!(m["summary"], "Undo: Assistant: added 2 holes");
    ws.close().await;
    server.shutdown().await;
    drop(dir);
}

#[tokio::test]
async fn review_verdicts_keep_their_history_and_arrive_live() {
    let s = TestServer::start().await;
    let (a, _org, doc, tab) = setup(&s).await;
    let b = s.register("Bob", "bob@example.com").await;
    a.share(&doc, "bob@example.com", "editor").await;
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "wider" }),
    )
    .await;
    a.op(&doc, "wider", set_param(&tab, "f1", "depth", "14 mm"))
        .await;
    let mut ws = a.ws(&doc, "main").await;
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/reviews"),
            json!({ "title": "Deeper", "source": "wider", "target": "main", "reviewers": [b.id] }),
        )
        .await;
    let rid = r["id"].as_str().unwrap().to_string();
    let m = ws.recv_until(|m| m["t"] == "review").await;
    assert_eq!(
        (m["event"].as_str(), m["review"]["id"].as_str()),
        (Some("created"), Some(rid.as_str()))
    );

    // Changes requested without a comment: pushed live all the same.
    b.ok_post(
        &format!("/api/documents/{doc}/reviews/{rid}/request-changes"),
        json!({}),
    )
    .await;
    let m = ws.recv_until(|m| m["t"] == "review").await;
    assert_eq!(m["event"], "verdict");
    assert_eq!(m["verdict"]["verdict"], "changes_requested");
    assert_eq!(m["verdict"]["user"]["name"], "Bob");
    assert!(m["verdict"]["comment_id"].is_null());
    assert_eq!(m["review"]["reviewers"][0]["state"], "changes_requested");

    // Then approved with a comment: the comment arrives first, then the verdict naming it.
    b.ok_post(
        &format!("/api/documents/{doc}/reviews/{rid}/approve"),
        json!({ "comment": "Fixed, thanks" }),
    )
    .await;
    let c = ws.recv_until(|m| m["t"] == "comment").await;
    let m = ws.recv_until(|m| m["t"] == "review").await;
    assert_eq!(m["verdict"]["verdict"], "approved");
    assert_eq!(m["verdict"]["comment_id"], c["comment"]["id"]);

    // The detail keeps both, oldest first; reviewers keeps only the latest.
    let d = a
        .ok_get(&format!("/api/documents/{doc}/reviews/{rid}"))
        .await;
    let v = d["verdicts"].as_array().unwrap();
    assert_eq!(v.len(), 2);
    assert_eq!(v[0]["verdict"], "changes_requested");
    assert_eq!(v[1]["verdict"], "approved");
    assert!(v[0]["created_at"].as_i64() <= v[1]["created_at"].as_i64());
    assert_eq!(d["reviewers"][0]["state"], "approved");
    assert_eq!(d["approvals"], 1);

    // Status changes are pushed too.
    a.ok_post(
        &format!("/api/documents/{doc}/reviews/{rid}/close"),
        json!({}),
    )
    .await;
    let m = ws.recv_until(|m| m["t"] == "review").await;
    assert_eq!(
        (m["event"].as_str(), m["review"]["status"].as_str()),
        (Some("status"), Some("closed"))
    );
    ws.close().await;
}

#[tokio::test]
async fn grandchild_branch_lca_merge_deleted_parent_and_merges_list() {
    let s = TestServer::start().await;
    let (a, _org, doc, tab) = setup(&s).await;

    // main -> feat/a (adds Fillet 1) -> feat/b (adds Chamfer 1)
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "feat/a", "from": "branch:main" }),
    )
    .await;
    a.op(&doc, "feat%2Fa", add_feature(&tab, "f_fillet", "Fillet 1"))
        .await;
    let v_deleted = a
        .ok_post(
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "V-feat-a", "branch": "feat/a" }),
        )
        .await;

    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "feat/b", "from": "branch:feat/a" }),
    )
    .await;
    a.op(
        &doc,
        "feat%2Fb",
        add_feature(&tab, "f_chamfer", "Chamfer 1"),
    )
    .await;

    // main advances independently on Extrude 1 depth.
    a.op(&doc, "main", set_param(&tab, "f1", "depth", "25 mm"))
        .await;

    // Delete intermediate parent feat/a; feat/b must still resolve LCA to main@2
    // and keep BOTH Fillet 1 and Chamfer 1 when merged into main.
    let (st, _) = a
        .delete(&format!("/api/documents/{doc}/branches/feat%2Fa"))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // Enriched list_branches reports base_branch_name, base_branch_deleted, last_editor & last_op_at.
    let branches = a.ok_get(&format!("/api/documents/{doc}/branches")).await;
    let fb = branches
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["name"] == "feat/b")
        .unwrap();
    assert_eq!(fb["base_branch_name"], "feat/a");
    assert_eq!(fb["base_branch_deleted"], true);
    assert_eq!(fb["last_editor"]["name"], "Ada");
    assert!(fb["last_op_at"].as_i64().unwrap() > 0);

    // Versions on deleted branches expose branch_deleted = true and clean display name.
    let versions = a.ok_get(&format!("/api/documents/{doc}/versions")).await;
    let vd = versions
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == v_deleted["id"])
        .unwrap();
    assert_eq!(vd["branch_name"], "feat/a");
    assert_eq!(vd["branch_deleted"], true);

    // Diff against a version on a deleted branch returns the clean branch display name (no ~deleted~).
    let d = a
        .ok_get(&format!(
            "/api/documents/{doc}/diff?from=version:{}&to=branch:main",
            v_deleted["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(d["from"]["branch"], "feat/a");

    // Multi-hop LCA preview + merge: base is main@2, NOT feat/b@0!
    let pv = a
        .ok_post(
            &format!("/api/documents/{doc}/merge/preview"),
            json!({ "source": "feat/b", "target": "main" }),
        )
        .await;
    assert_eq!(pv["clean"], true, "{pv}");
    assert_eq!(pv["base"]["branch"], "main");
    assert_eq!(pv["base"]["seq"], 2);

    let m = a
        .ok_post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "feat/b", "target": "main" }),
        )
        .await;
    assert_eq!(m["noop"], false);

    let head = a.head(&doc, "main").await;
    assert_eq!(param(&head["doc"], &tab, "f1", "depth"), "25 mm");
    assert!(head["doc"]["tabs"][&tab]["kind"]["features"]["f_fillet"].is_object());
    assert!(head["doc"]["tabs"][&tab]["kind"]["features"]["f_chamfer"].is_object());

    // GET /merges exposes the recorded merge event with display branch names.
    let merges = a.ok_get(&format!("/api/documents/{doc}/merges")).await;
    let arr = merges.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["source_branch"], "feat/b");
    assert_eq!(arr[0]["target_branch"], "main");
    assert_eq!(arr[0]["source_seq"], 1);
    assert_eq!(arr[0]["target_seq"], m["seq"]);
    assert_eq!(arr[0]["merged_by"]["name"], "Ada");
}

#[tokio::test]
async fn merge_document_with_cam_tab() {
    let s = TestServer::start().await;
    let (a, _org, doc, _tab) = setup(&s).await;

    // Add a Manufacture (cam) tab on main.
    a.op(
        &doc,
        "main",
        json!({
            "op": "create_tab",
            "tab": {
                "id": "cam1",
                "name": "Manufacture 1",
                "order": "z",
                "kind": { "type": "cam", "collections": {} }
            }
        }),
    )
    .await;
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "cam-ops", "from": "branch:main" }),
    )
    .await;
    a.op(
        &doc,
        "cam-ops",
        json!({
            "op": "set_entry",
            "tab": "cam1",
            "collection": "operations",
            "id": "op1",
            "value": { "id": "op1", "name": "Face 1", "kind": "face" }
        }),
    )
    .await;

    let pv = a
        .ok_post(
            &format!("/api/documents/{doc}/merge/preview"),
            json!({ "source": "cam-ops", "target": "main" }),
        )
        .await;
    assert_eq!(pv["clean"], true, "{pv}");
    let m = a
        .ok_post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "cam-ops", "target": "main" }),
        )
        .await;
    assert_eq!(m["noop"], false);

    let head = a.head(&doc, "main").await;
    assert_eq!(
        head["doc"]["tabs"]["cam1"]["kind"]["collections"]["operations"]["op1"]["name"],
        "Face 1"
    );
}

/// The "where used" index: document B uses A through a linked instance at a
/// version and a Derived feature on A's main branch. Rows follow edits,
/// branches and the trash; a reader of A who cannot read B sees only a count.
#[tokio::test]
async fn used_by_lists_linked_documents_by_permission() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc_a) = a.new_doc(&org, "default").await;
    let tab_a = tab_of(&a.head(&doc_a, "main").await["doc"], "part_studio");
    let v1 = a
        .ok_post(
            &format!("/api/documents/{doc_a}/versions"),
            json!({ "name": "V1" }),
        )
        .await;
    let v1 = v1["id"].as_str().unwrap().to_string();

    let (_, doc_b) = a.new_doc(&org, "default").await;
    a.ok_patch(&format!("/api/documents/{doc_b}"), json!({ "name": "Arm" }))
        .await;
    let tab_b = tab_of(&a.head(&doc_b, "main").await["doc"], "part_studio");
    a.op(
        &doc_b,
        "main",
        json!({ "op": "create_tab", "tab": { "id": "asm1", "name": "Main assembly", "order": "W",
            "kind": { "type": "assembly", "collections": {} } } }),
    )
    .await;
    let instance = |id: &str| {
        json!({ "op": "set_entry", "tab": "asm1", "collection": "instances", "id": id,
            "value": { "id": id, "name": "Plate", "kind": "part",
                "source": { "document": doc_a, "tab": tab_a, "part": "body1", "version": v1 } } })
    };
    a.op(&doc_b, "main", instance("i1")).await;
    // A second instance of the same source is one row.
    a.op(&doc_b, "main", instance("i2")).await;
    a.op(
        &doc_b,
        "main",
        json!({ "op": "add_feature", "tab": tab_b, "feature": { "id": "d1", "name": "Derived 1",
            "order": "V1", "kind": "derived", "suppressed": false, "params": {
                "document": { "t": "text", "v": doc_a },
                "tab": { "t": "text", "v": tab_a },
                "version": { "t": "text", "v": "" } } } }),
    )
    .await;

    let used = a.ok_get(&format!("/api/documents/{doc_a}/used-by")).await;
    assert_eq!(used["hidden"], 0);
    let rows = used["used_by"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "{used}");
    let row = |kind: &str| {
        rows.iter()
            .find(|r| r["kind"] == kind)
            .unwrap_or_else(|| panic!("no {kind} row in {used}"))
            .clone()
    };
    let inst = row("instance");
    assert_eq!(inst["document"], doc_b.as_str());
    assert_eq!(inst["name"], "Arm");
    assert_eq!(inst["consumer_tab"], "asm1");
    assert_eq!(inst["consumer_tab_name"], "Main assembly");
    assert_eq!(inst["source_tab"], tab_a.as_str());
    assert_eq!(inst["version"], v1.as_str());
    let der = row("derived");
    assert_eq!(der["consumer_tab"], tab_b.as_str());
    assert_eq!(der["version"], "");
    // B itself is used by nothing.
    let none = a.ok_get(&format!("/api/documents/{doc_b}/used-by")).await;
    assert_eq!(none, json!({ "used_by": [], "hidden": 0 }));

    // A branch copies the links; rows are deduplicated across branches.
    a.ok_post(
        &format!("/api/documents/{doc_b}/branches"),
        json!({ "name": "dev" }),
    )
    .await;
    for i in ["i1", "i2"] {
        a.op(
            &doc_b,
            "main",
            json!({ "op": "set_entry", "tab": "asm1", "collection": "instances", "id": i, "value": null }),
        )
        .await;
    }
    let used = a.ok_get(&format!("/api/documents/{doc_a}/used-by")).await;
    assert_eq!(used["used_by"].as_array().unwrap().len(), 2, "{used}");
    let (st, _) = a
        .delete(&format!("/api/documents/{doc_b}/branches/dev"))
        .await;
    assert!(st.is_success(), "{st}");
    let used = a.ok_get(&format!("/api/documents/{doc_a}/used-by")).await;
    let rows = used["used_by"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "{used}");
    assert_eq!(rows[0]["kind"], "derived");

    // Bob reads A but not B: a count, no names. B is not his to ask about.
    let b = s.register("Bob", "bob@example.com").await;
    a.share(&doc_a, "bob@example.com", "viewer").await;
    let used = b.ok_get(&format!("/api/documents/{doc_a}/used-by")).await;
    assert_eq!(used, json!({ "used_by": [], "hidden": 1 }));
    let (st, _) = b.get(&format!("/api/documents/{doc_b}/used-by")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // A suppressed Derived no longer reads A; the trash hides B entirely.
    a.op(
        &doc_b,
        "main",
        json!({ "op": "set_suppressed", "tab": tab_b, "feature": "d1", "suppressed": true }),
    )
    .await;
    let used = a.ok_get(&format!("/api/documents/{doc_a}/used-by")).await;
    assert_eq!(used, json!({ "used_by": [], "hidden": 0 }));
    a.op(
        &doc_b,
        "main",
        json!({ "op": "set_suppressed", "tab": tab_b, "feature": "d1", "suppressed": false }),
    )
    .await;
    assert_eq!(
        b.ok_get(&format!("/api/documents/{doc_a}/used-by")).await["hidden"],
        1
    );
    let (st, _) = a.delete(&format!("/api/documents/{doc_b}")).await;
    assert!(st.is_success(), "{st}");
    let used = b.ok_get(&format!("/api/documents/{doc_a}/used-by")).await;
    assert_eq!(used, json!({ "used_by": [], "hidden": 0 }));
}
