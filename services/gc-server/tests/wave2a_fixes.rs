//! Regression tests for Wave 2A core backend collaboration, realtime WS dedup,
//! reviews, releases, permissions, audit export, and rate limits.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::json;

#[tokio::test]
async fn ws_op_id_deduplication_and_snapshot_recent_op_ids() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");

    let mut wa = a.ws(&doc, "main").await;
    assert_eq!(wa.snapshot["recent_op_ids"], json!([]));

    // Commit an op with an explicit op_id.
    wa.send(json!({
        "t": "op",
        "cseq": 1,
        "op_id": "op-uuid-001",
        "op": add_feature(&tab, "f1", "Extrude 1"),
    }))
    .await;
    let m1 = wa.recv_until(|m| m["t"] == "op" && m["cseq"] == 1).await;
    assert_eq!(m1["seq"], 1);
    assert_eq!(m1["op_id"], "op-uuid-001");

    // Advance state with a newer edit on the same feature.
    wa.send(json!({
        "t": "op",
        "cseq": 2,
        "op_id": "op-uuid-002",
        "op": set_param(&tab, "f1", "depth", "42 mm"),
    }))
    .await;
    let m2 = wa.recv_until(|m| m["t"] == "op" && m["cseq"] == 2).await;
    assert_eq!(m2["seq"], 2);

    // Re-send the earlier op_id with a stale/different payload (simulating a
    // reconnect or lag-resync retry): must ack idempotently without committing
    // a new seq or overwriting newer edits!
    wa.send(json!({
        "t": "op",
        "cseq": 99,
        "op_id": "op-uuid-002",
        "op": set_param(&tab, "f1", "depth", "1 mm"),
    }))
    .await;
    let ack = wa.recv_until(|m| m["t"] == "ack" && m["cseq"] == 99).await;
    assert_eq!(ack["seq"], 2);
    assert_eq!(ack["op_id"], "op-uuid-002");
    assert_eq!(ack["duplicate"], true);

    // Head seq must still be 2 and depth must still be "42 mm".
    let head = a.head(&doc, "main").await;
    assert_eq!(head["seq"], 2);
    assert_eq!(
        head["doc"]["tabs"][&tab]["kind"]["features"]["f1"]["params"]["depth"],
        json!({ "t": "expr", "v": "42 mm" })
    );

    // A reconnecting client sees recent_op_ids in its join snapshot.
    let wb = a.ws(&doc, "main").await;
    let recent = wb.snapshot["recent_op_ids"].as_array().unwrap();
    assert!(recent.contains(&json!("op-uuid-001")), "{recent:?}");
    assert!(recent.contains(&json!("op-uuid-002")), "{recent:?}");
    wa.close().await;
    wb.close().await;
}

#[tokio::test]
async fn ws_receives_branch_rename_and_protection_pushes() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "feat", "from": "main" }),
    )
    .await;

    let mut ws = a.ws(&doc, "feat").await;

    // Rename the branch -> live client receives {"t":"branch","name":"feat-v2","protected":false}.
    a.ok_patch(
        &format!("/api/documents/{doc}/branches/feat"),
        json!({ "name": "feat-v2" }),
    )
    .await;
    let msg = ws.recv_until(|m| m["t"] == "branch").await;
    assert_eq!(msg["name"], "feat-v2");
    assert_eq!(msg["protected"], false);

    // Protect the branch -> live client receives {"t":"branch","name":"feat-v2","protected":true}.
    a.ok_patch(
        &format!("/api/documents/{doc}/branches/feat-v2"),
        json!({ "protected": true }),
    )
    .await;
    let msg2 = ws.recv_until(|m| m["t"] == "branch").await;
    assert_eq!(msg2["name"], "feat-v2");
    assert_eq!(msg2["protected"], true);
    ws.close().await;
}

#[tokio::test]
async fn reviews_deleted_branch_mentions_payloads_and_atomic_merge() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let b = s.register("Bob", "bob@example.com").await;
    let c = s.register("Cy", "cy@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.share(&doc, "bob@example.com", "editor").await;
    a.share(&doc, "cy@example.com", "commenter").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");

    // 1. Deleted branch on open review -> GET returns 200 with merge_status: null, branch_deleted: true,
    // and reopen after close is rejected with 409.
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "stale", "from": "main" }),
    )
    .await;
    let r_del = a
        .ok_post(
            &format!("/api/documents/{doc}/reviews"),
            json!({ "title": "Stale branch PR", "source": "stale", "target": "main" }),
        )
        .await;
    let rid_del = r_del["id"].as_str().unwrap().to_string();
    let stale_branch_id = r_del["source_branch_id"].as_str().unwrap().to_string();
    s.server
        .state
        .db
        .call(move |c| gc_server::store::vcs::delete_branch(c, &stale_branch_id))
        .await
        .unwrap();

    let (st, detail) = a
        .get(&format!("/api/documents/{doc}/reviews/{rid_del}"))
        .await;
    assert_eq!(st, StatusCode::OK, "{detail}");
    assert!(detail["merge_status"].is_null());
    assert_eq!(detail["branch_deleted"], true);

    a.ok_post(
        &format!("/api/documents/{doc}/reviews/{rid_del}/close"),
        json!({}),
    )
    .await;
    let (st, _) = a
        .post(
            &format!("/api/documents/{doc}/reviews/{rid_del}/reopen"),
            json!({}),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::CONFLICT,
        "cannot reopen deleted-branch review"
    );

    // 2. Verdict @mentions notify mentioned user + review notifications include title & document_name.
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "feat", "from": "main" }),
    )
    .await;
    a.op(&doc, "feat", add_feature(&tab, "f1", "Extrude 1"))
        .await;
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/reviews"),
            json!({ "title": "Add bracket boss", "source": "feat", "target": "main" }),
        )
        .await;
    let rid = r["id"].as_str().unwrap().to_string();
    b.ok_post(
        &format!("/api/documents/{doc}/reviews/{rid}/approve"),
        json!({ "comment": format!("LGTM @[Cy](user:{})", c.id) }),
    )
    .await;
    let cy_notifs = c.ok_get("/api/notifications").await;
    assert!(
        cy_notifs
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["kind"] == "mention"),
        "verdict @mention must notify Cy: {cy_notifs}"
    );

    // 3. Concurrent merge race: only one succeeds, the other gets 409 Conflict.
    let merge_path = format!("/api/documents/{doc}/reviews/{rid}/merge");
    let (res1, res2) = tokio::join!(
        a.post(&merge_path, json!({})),
        b.post(&merge_path, json!({}))
    );
    let statuses = [res1.0, res2.0];
    assert!(
        statuses.contains(&StatusCode::OK) && statuses.contains(&StatusCode::CONFLICT),
        "exactly one concurrent merge must win: {statuses:?}"
    );

    let ada_notifs = a.ok_get("/api/notifications").await;
    let arr = ada_notifs.as_array().unwrap();
    let approved = arr.iter().find(|n| n["kind"] == "review_approved").unwrap();
    assert_eq!(approved["data"]["title"], "Add bracket boss");
    assert_eq!(approved["data"]["document_name"], "Bracket");
    if let Some(merged) = arr.iter().find(|n| n["kind"] == "review_merged") {
        assert_eq!(merged["data"]["title"], "Add bracket boss");
        assert_eq!(merged["data"]["document_name"], "Bracket");
    }
}

#[tokio::test]
async fn deleted_comments_reject_reply_and_resolve() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;

    let c = a
        .ok_post(
            &format!("/api/documents/{doc}/comments"),
            json!({ "body": "Hi" }),
        )
        .await;
    let cid = c["comment"]["id"].as_str().unwrap().to_string();
    let (st, _) = a
        .delete(&format!("/api/documents/{doc}/comments/{cid}"))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    let (st, _) = a
        .post(
            &format!("/api/documents/{doc}/comments"),
            json!({ "body": "Resurrect?", "parent_id": cid }),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::NOT_FOUND,
        "replying to soft-deleted comment must 404"
    );

    let (st, _) = a
        .post(
            &format!("/api/documents/{doc}/comments/{cid}/resolve"),
            json!({}),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::NOT_FOUND,
        "resolving soft-deleted comment must 404"
    );

    let (st, _) = a
        .post(
            &format!("/api/documents/{doc}/comments/{cid}/reopen"),
            json!({}),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::NOT_FOUND,
        "reopening soft-deleted comment must 404"
    );
}

#[tokio::test]
async fn empty_approver_release_auto_releases_even_when_auto_release_false() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    let v = a
        .ok_post(
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "V1" }),
        )
        .await;

    let (st, r) = a
        .post(
            &format!("/api/documents/{doc}/releases"),
            json!({
                "version_id": v["id"],
                "title": "Direct release",
                "items": [{ "tab_id": tab }],
                "approvers": [],
                "auto_release": false,
            }),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED, "{r}");
    assert_eq!(r["state"], "released");
}

#[tokio::test]
async fn audit_csv_export_exceeds_500_row_json_default() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let oid = org.clone();
    let uid = a.id.clone();
    s.server
        .state
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            for i in 0..550 {
                gc_server::store::audit::record(
                    &tx,
                    gc_server::store::audit::Event {
                        org_id: Some(&oid),
                        actor_id: Some(&uid),
                        action: "test.event",
                        target_type: "org",
                        target_id: Some(&oid),
                        ip: "127.0.0.1",
                        details: json!({ "n": i }),
                    },
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await
        .unwrap();

    // JSON default stays 500.
    let j = a.ok_get(&format!("/api/orgs/{org}/audit")).await;
    assert_eq!(j.as_array().unwrap().len(), 500);

    // CSV export without explicit limit includes all 550+ rows.
    let resp = a
        .http
        .get(format!("{}/api/orgs/{org}/audit?format=csv", s.url))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let csv = resp.text().await.unwrap();
    let lines = csv.lines().count();
    assert!(lines >= 551, "expected header + >=550 rows, got {lines}");
}

#[tokio::test]
async fn permissions_last_owner_project_isolation_like_escape_and_public_rename() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let b = s.register("Bob", "bob@example.com").await;
    let org = a.first_org().await;
    let (pid, doc1) = a.new_doc(&org, "default").await;
    let doc2 = a
        .ok_post(
            "/api/documents",
            json!({ "project_id": pid, "name": "Secret\\Part", "template": "blank" }),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let _ = doc2;

    // 1. SQL LIKE search with trailing backslash returns 200 OK (no 500 error).
    let (st, found) = a.get("/api/documents?q=%5C").await;
    assert_eq!(st, StatusCode::OK, "{found}");
    assert_eq!(found.as_array().unwrap().len(), 1);

    // 2. Single-doc guest sees document_count = 1 (not 2) and gets 403 on project list_permissions.
    a.share(&doc1, "bob@example.com", "viewer").await;
    let proj = b.ok_get(&format!("/api/projects/{pid}")).await;
    assert_eq!(
        proj["document_count"], 1,
        "must hide sibling doc count: {proj}"
    );
    let projs = b.ok_get("/api/projects").await;
    let p_entry = projs
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == pid.as_str())
        .unwrap();
    assert_eq!(p_entry["document_count"], 1);
    let (st, _) = b.get(&format!("/api/projects/{pid}/permissions")).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let perms = b
        .ok_get(&format!("/api/documents/{doc1}/permissions"))
        .await;
    assert_eq!(
        perms["project"],
        json!([]),
        "single-doc guest must not see project ACLs"
    );

    // 3. Org admin cannot demote sole document owner to editor (409 Conflict).
    let (st, _) = a
        .put(
            &format!("/api/documents/{doc1}/permissions"),
            json!({ "principal_id": a.id, "role": "editor" }),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::CONFLICT,
        "org admin must not demote sole doc owner"
    );

    // 4. Rename "main" branch -> public doc & share link regenerate still work + set_public is audited.
    let tab = tab_of(&a.head(&doc1, "main").await["doc"], "part_studio");
    a.ok_put(
        &format!("/api/documents/{doc1}/public"),
        json!({ "public": true }),
    )
    .await;
    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=document.public"))
        .await;
    assert_eq!(
        log.as_array().unwrap().len(),
        1,
        "set_public must be audited: {log}"
    );

    let link = a
        .ok_post(&format!("/api/documents/{doc1}/share-links"), json!({}))
        .await;
    let token = link["token"].as_str().unwrap().to_string();
    a.ok_patch(
        &format!("/api/documents/{doc1}/branches/main"),
        json!({ "name": "trunk" }),
    )
    .await;

    let pub_doc = reqwest::get(format!("{}/api/public/documents/{doc1}", s.url))
        .await
        .unwrap();
    assert_eq!(pub_doc.status(), StatusCode::OK);
    let share_regen = reqwest::Client::new()
        .post(format!("{}/api/share/{token}/regenerate", s.url))
        .json(&json!({ "tab_id": tab }))
        .send()
        .await
        .unwrap();
    assert_eq!(share_regen.status(), StatusCode::OK);
    let pub_regen = reqwest::Client::new()
        .post(format!("{}/api/public/documents/{doc1}/regenerate", s.url))
        .json(&json!({ "tab_id": tab }))
        .send()
        .await
        .unwrap();
    assert_eq!(pub_regen.status(), StatusCode::OK);

    // 5. Electronics rejects Viewer on import_board / generate_enclosure up front.
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc1}/branches/trunk/electronics"),
            json!({ "action": "import_board", "dry_run": true, "sidecar": { "size": [50, 30] } }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc1}/branches/trunk/electronics"),
            json!({ "action": "generate_enclosure", "dry_run": true }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 6. Shape study validates mass_reduction_pct in (0, 95].
    for bad in [0.0, -5.0, 100.0, 120.0] {
        let (st, _) = a
            .post(
                &format!("/api/documents/{doc1}/branches/trunk/gen/shape-studies"),
                json!({
                    "tab": tab,
                    "fixtures": ["face:1"],
                    "loads": [{ "faces": ["face:2"], "force_n": [0.0, 0.0, -10.0] }],
                    "mass_reduction_pct": bad,
                }),
            )
            .await;
        assert_eq!(
            st,
            StatusCode::BAD_REQUEST,
            "mass_reduction_pct={bad} must be 400"
        );
    }
}

#[tokio::test]
async fn register_and_webhook_rate_limits() {
    let s = TestServer::start().await;
    let owner = s.register("Owner", "owner@acme.test").await;
    let org = owner.first_org().await;

    // 1. Webhook ping rate-limiting (10/min per org -> 11th returns 429).
    let wh = owner
        .ok_post(
            &format!("/api/orgs/{org}/webhooks"),
            json!({ "url": "https://93.184.216.34/hook", "events": ["comment.created"] }),
        )
        .await;
    let wid = wh["webhook"]["id"].as_str().unwrap();
    for i in 0..10 {
        let (st, v) = owner
            .post(&format!("/api/orgs/{org}/webhooks/{wid}/ping"), json!({}))
            .await;
        assert_eq!(st, StatusCode::ACCEPTED, "ping {i}: {v}");
    }
    let (st, _) = owner
        .post(&format!("/api/orgs/{org}/webhooks/{wid}/ping"), json!({}))
        .await;
    assert_eq!(
        st,
        StatusCode::TOO_MANY_REQUESTS,
        "11th webhook ping must 429"
    );

    // 2. POST /api/auth/register rate-limits after 20 attempts per IP.
    let anon = Client::anonymous(&s.url);
    let mut hit_429 = false;
    for i in 0..25 {
        let r = anon
            .post(format!("{}/api/auth/register", s.url))
            .json(&json!({
                "name": format!("User {i}"),
                "email": format!("u{i}@rate.test"),
                "password": "short",
            }))
            .send()
            .await
            .unwrap();
        if r.status() == StatusCode::TOO_MANY_REQUESTS {
            hit_429 = true;
            break;
        }
    }
    assert!(
        hit_429,
        "register endpoint must rate-limit repeated calls from one IP"
    );
}
