mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};

#[tokio::test]
async fn health() {
    let s = TestServer::start().await;
    let v: serde_json::Value = reqwest::get(format!("{}/api/health", s.url))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(v["status"], "ok");
    // The web app sizes its background regeneration queue from it (regenQueue.ts).
    assert!(
        v["geometry_workers"].as_u64().is_some_and(|n| n >= 1),
        "{v}"
    );
    let r = reqwest::get(format!("{}/api/nope", s.url)).await.unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn register_login_logout_and_tokens() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    // First user owns the default organization.
    let me = a.ok_get("/api/auth/me").await;
    assert_eq!(me["user"]["email"], "ada@example.com");
    assert_eq!(me["orgs"][0]["role"], "owner");
    assert_eq!(me["orgs"][0]["name"], "Default organization");

    // Later self-serve users get their own personal workspace.
    let b = s.register("Bob", "bob@example.com").await;
    let me_b = b.ok_get("/api/auth/me").await;
    assert_eq!(me_b["orgs"].as_array().unwrap().len(), 1);
    assert_eq!(me_b["orgs"][0]["name"], "Bob's workspace");
    assert_eq!(me_b["orgs"][0]["role"], "owner");

    // Duplicate email, bad password, bad login.
    let anon = Client::anonymous(&s.url);
    let r = anon
        .post(format!("{}/api/auth/register", s.url))
        .json(&json!({ "name": "X", "email": "ADA@example.com", "password": "longenough" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::CONFLICT);
    let r = anon
        .post(format!("{}/api/auth/register", s.url))
        .json(&json!({ "name": "X", "email": "x@example.com", "password": "short" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let r = anon
        .post(format!("{}/api/auth/login", s.url))
        .json(&json!({ "email": "ada@example.com", "password": "wrong password" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);

    // Bearer auth with the session token works too.
    let r = anon
        .get(format!("{}/api/auth/me", s.url))
        .bearer_auth(&a.token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);

    // Logout invalidates the session (cookie and token).
    let (st, _) = a.post("/api/auth/logout", json!({})).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, _) = a.get("/api/auth/me").await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let r = anon
        .get(format!("{}/api/auth/me", s.url))
        .bearer_auth(&a.token)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);

    // Login again; personal API tokens.
    let a = Client::login(&s.url, "ada@example.com").await;
    let t = a
        .ok_post(
            "/api/auth/tokens",
            json!({ "name": "CI", "expires_in_days": 30 }),
        )
        .await;
    let secret = t["secret"].as_str().unwrap().to_string();
    assert!(secret.starts_with("gcp_"));
    let r = anon
        .get(format!("{}/api/auth/me", s.url))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let list = a.ok_get("/api/auth/tokens").await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert!(list[0].get("secret").is_none());
    let (st, _) = a
        .delete(&format!(
            "/api/auth/tokens/{}",
            t["token"]["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let r = anon
        .get(format!("{}/api/auth/me", s.url))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);

    // Audit log has logins; CSV export works for the org owner.
    let org = a.first_org().await;
    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=login"))
        .await;
    assert!(!log.as_array().unwrap().is_empty());
    let r = a
        .http
        .get(format!("{}/api/orgs/{org}/audit?format=csv", s.url))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let csv = r.text().await.unwrap();
    assert!(csv.starts_with("id,time,actor_id"));
    assert!(csv.contains(",login,"));
    // Non-admins cannot read the audit log.
    let (st, _) = b.get(&format!("/api/orgs/{org}/audit")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn invites_pending_and_direct() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let b = s.register("Bob", "bob@example.com").await;
    let r = a
        .ok_post(
            &format!("/api/orgs/{org}/invites"),
            json!({ "email": "bob@example.com", "role": "member" }),
        )
        .await;
    assert_eq!(r["status"], "added");
    let r = a
        .ok_post(
            &format!("/api/orgs/{org}/invites"),
            json!({ "email": "cy@example.com", "role": "admin" }),
        )
        .await;
    assert_eq!(r["status"], "pending");
    let inv_token = r["invite"]["token"]
        .as_str()
        .expect("pending invite carries a secret token")
        .to_string();
    // Registering with the invite token joins the org as admin.
    let c = s
        .register_with_invite("Cy", "cy@example.com", &inv_token)
        .await;
    let me = c.ok_get("/api/auth/me").await;
    assert_eq!(me["orgs"][0]["id"], org.as_str());
    assert_eq!(me["orgs"][0]["role"], "admin");
    let members = b.ok_get(&format!("/api/orgs/{org}/members")).await;
    assert_eq!(members.as_array().unwrap().len(), 3);
    // Bob was notified about being added.
    let n = b.ok_get("/api/notifications").await;
    assert_eq!(n[0]["kind"], "org_invite");
    // Members cannot invite; the last owner cannot be demoted.
    let (st, _) = b
        .post(
            &format!("/api/orgs/{org}/invites"),
            json!({ "email": "z@example.com" }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = a
        .patch(
            &format!("/api/orgs/{org}/members/{}", a.id),
            json!({ "role": "member" }),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT);
}

#[tokio::test]
async fn permission_enforcement() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (pid, doc) = a.new_doc(&org, "default").await;
    let b = s.register("Bob", "bob@example.com").await;
    let c = s.register("Cy", "cy@example.com").await;

    // Non-members see nothing.
    let (st, _) = b.get(&format!("/api/documents/{doc}")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = b.get(&format!("/api/projects/{pid}")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert!(
        Ws::connect(&s.url, &doc, "main", &format!("token={}", b.token))
            .await
            .is_err(),
        "non-member websocket must be refused"
    );
    let docs = b.ok_get("/api/documents").await;
    assert!(docs.as_array().unwrap().is_empty());

    // Viewer: can read and connect, cannot edit or comment.
    a.share(&doc, "bob@example.com", "viewer").await;
    let d = b.ok_get(&format!("/api/documents/{doc}")).await;
    assert_eq!(d["role"], "viewer");
    assert_eq!(d["can_export"], false);
    let mut ws = b.ws(&doc, "main").await;
    assert_eq!(ws.snapshot["role"], "viewer");
    let tab = tab_of(&ws.snapshot["doc"], "part_studio");
    ws.send(json!({ "t": "op", "cseq": 7, "op": add_feature(&tab, "f1", "Extrude 1") }))
        .await;
    let m = ws.recv().await;
    assert_eq!(m["t"], "reject");
    assert_eq!(m["cseq"], 7);
    ws.send(json!({ "t": "undo", "cseq": 8 })).await;
    let m = ws.recv().await;
    assert_eq!(m["t"], "reject");
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/branches/main/ops"),
            json!({ "op": add_feature(&tab, "f1", "Extrude 1") }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/comments"),
            json!({ "body": "hi" }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // Viewer without export permission: export hook denies and audits.
    let (st, _) = b
        .post(
            &format!("/api/documents/{doc}/export-audit"),
            json!({ "format": "stl" }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=export.denied"))
        .await;
    assert_eq!(log.as_array().unwrap().len(), 1);
    ws.close().await;

    // Commenter: can comment, still cannot edit.
    a.share(&doc, "bob@example.com", "commenter").await;
    b.ok_post(
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": "hi" }),
    )
    .await;
    let mut ws = b.ws(&doc, "main").await;
    assert_eq!(ws.snapshot["role"], "commenter");
    ws.send(json!({ "t": "op", "cseq": 1, "op": add_feature(&tab, "f1", "Extrude 1") }))
        .await;
    assert_eq!(ws.recv().await["t"], "reject");
    ws.close().await;

    // Nested teams: Cy is in a child team; the parent team is editor on the project.
    a.ok_post(
        &format!("/api/orgs/{org}/invites"),
        json!({ "email": "cy@example.com", "role": "member" }),
    )
    .await;
    let parent = a
        .ok_post(
            &format!("/api/orgs/{org}/teams"),
            json!({ "name": "Engineering" }),
        )
        .await;
    let child = a
        .ok_post(
            &format!("/api/orgs/{org}/teams"),
            json!({ "name": "Mechanical", "parent_team_id": parent["id"] }),
        )
        .await;
    a.ok_post(
        &format!("/api/teams/{}/members", child["id"].as_str().unwrap()),
        json!({ "user_id": c.id }),
    )
    .await;
    let (st, _) = c.get(&format!("/api/documents/{doc}")).await;
    assert_eq!(
        st,
        StatusCode::NOT_FOUND,
        "plain org members have no access"
    );
    a.ok_put(
        &format!("/api/projects/{pid}/permissions"),
        json!({ "principal_type": "team", "principal_id": parent["id"], "role": "editor" }),
    )
    .await;
    let d = c.ok_get(&format!("/api/documents/{doc}")).await;
    assert_eq!(d["role"], "editor");
    assert_eq!(d["can_export"], true);
    let seq = c
        .op(&doc, "main", add_feature(&tab, "fc", "Extrude C"))
        .await;
    assert_eq!(seq, 1);
    // Cycles in the team tree are rejected.
    let (st, _) = a
        .patch(
            &format!("/api/teams/{}", parent["id"].as_str().unwrap()),
            json!({ "parent_team_id": child["id"] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Audit trail has the permission changes.
    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=permission.set"))
        .await;
    assert!(log.as_array().unwrap().len() >= 3);
}

#[tokio::test]
async fn share_links_give_read_only_access() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let link = a
        .ok_post(&format!("/api/documents/{doc}/share-links"), json!({}))
        .await;
    let token = link["token"].as_str().unwrap();
    let r = reqwest::get(format!("{}/api/share/{token}", s.url))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let v: serde_json::Value = r.json().await.unwrap();
    assert_eq!(v["role"], "viewer");
    assert_eq!(v["can_export"], false);
    assert_eq!(v["document"]["id"], doc.as_str());

    let mut ws = Ws::connect(&s.url, &doc, "main", &format!("share={token}"))
        .await
        .unwrap();
    assert_eq!(ws.snapshot["role"], "viewer");
    assert_eq!(ws.snapshot["you"]["name"], "Guest");
    let tab = tab_of(&ws.snapshot["doc"], "part_studio");
    ws.send(json!({ "t": "op", "cseq": 1, "op": add_feature(&tab, "f", "F") }))
        .await;
    assert_eq!(ws.recv().await["t"], "reject");
    ws.close().await;

    // The link also builds the document's geometry, with no account (api/public.rs).
    let regen = |token: String| {
        let url = format!("{}/api/share/{token}/regenerate", s.url);
        let body = json!({ "tab_id": tab });
        async move {
            reqwest::Client::new()
                .post(url)
                .json(&body)
                .send()
                .await
                .unwrap()
        }
    };
    let r = regen(token.to_string()).await;
    assert_eq!(r.status(), StatusCode::OK);
    let v: serde_json::Value = r.json().await.unwrap();
    assert_eq!(v["tab_id"], tab.as_str());
    assert_eq!(
        regen("gcl_not_a_link".into()).await.status(),
        StatusCode::NOT_FOUND
    );

    // The owner can copy the link again later.
    let links = a.ok_get(&format!("/api/documents/{doc}/share-links")).await;
    assert_eq!(links[0]["token"], token);

    // A link without export permission cannot be copied.
    let b = s.register("Bob", "bob@example.com").await;
    let (bob_project, _) = b.new_doc(&b.first_org().await, "default").await;
    let (st, _) = b
        .post(
            &format!("/api/share/{token}/copy"),
            json!({ "project_id": bob_project }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "can_export=false blocks copy");

    // A link WITH export permission lets signed-in users copy into their own workspace.
    let exp_link = a
        .ok_post(
            &format!("/api/documents/{doc}/share-links"),
            json!({ "can_export": true }),
        )
        .await;
    let exp_token = exp_link["token"].as_str().unwrap();
    // The page tells a visitor which of the two it is before they sign up for a copy.
    let open: serde_json::Value = reqwest::get(format!("{}/api/share/{exp_token}", s.url))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(open["can_export"], true);
    let r = reqwest::Client::new()
        .post(format!("{}/api/share/{exp_token}/copy", s.url))
        .json(&json!({ "project_id": "x" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let (st, _) = b.get(&format!("/api/documents/{doc}")).await;
    assert!(st == StatusCode::NOT_FOUND || st == StatusCode::FORBIDDEN);
    let (st, _) = b
        .post(
            &format!("/api/share/{exp_token}/copy"),
            json!({ "project_id": a.first_org().await }),
        )
        .await;
    assert!(st.is_client_error(), "a project of someone else's: {st}");
    let copy = b
        .ok_post(
            &format!("/api/share/{exp_token}/copy"),
            json!({ "project_id": bob_project }),
        )
        .await;
    assert_eq!(copy["name"], "Copy of Bracket");
    assert_eq!(copy["project_id"], bob_project.as_str());
    assert_eq!(copy["role"], "owner");
    let mine = b
        .ok_get(&format!(
            "/api/documents/{}/branches/main",
            copy["id"].as_str().unwrap()
        ))
        .await;
    assert!(mine["doc"]["tabs"]
        .as_object()
        .is_some_and(|t| !t.is_empty()));
    let (st, _) = a
        .delete(&format!(
            "/api/documents/{doc}/share-links/{}",
            link["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let r = reqwest::get(format!("{}/api/share/{token}", s.url))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    // A revoked link builds nothing either.
    assert_eq!(
        regen(token.to_string()).await.status(),
        StatusCode::NOT_FOUND
    );
}

/// A ready-made design: the document starts with the whole tab in it.
#[tokio::test]
async fn a_document_can_start_with_a_whole_tab() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (pid, _) = a.new_doc(&org, "blank").await;
    let tab = json!({
        "id": "ps1", "name": "Component 1", "order": "V",
        "kind": { "type": "part_studio", "variables": { "width": "75 mm" }, "features": {
            "f1": { "id": "f1", "name": "Stand side", "order": "V", "kind": "sketch", "suppressed": false, "params": {} }
        } }
    });
    let new = |template: &str, tab: serde_json::Value| json!({ "project_id": pid, "name": "Phone stand", "template": template, "tab": tab });

    let made = a.ok_post("/api/documents", new("blank", tab.clone())).await;
    assert_eq!(made["tab"], "ps1");
    let id = made["id"].as_str().unwrap();
    let head = a.head(id, "main").await;
    let tabs = head["doc"]["tabs"].as_object().unwrap();
    assert_eq!(tabs.len(), 1);
    assert_eq!(tabs["ps1"]["kind"]["variables"]["width"], "75 mm");
    assert_eq!(tabs["ps1"]["kind"]["features"]["f1"]["name"], "Stand side");
    // It is how the document began, not an edit: there is nothing to undo.
    assert_eq!(head["seq"], 0);
    let (st, _) = a
        .post(
            &format!("/api/documents/{id}/branches/main/undo"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Beside a template's own tab, and refused as `create_tab` refuses it.
    let both = a
        .ok_post("/api/documents", new("part_studio", tab.clone()))
        .await;
    let head = a.head(both["id"].as_str().unwrap(), "main").await;
    assert_eq!(head["doc"]["tabs"].as_object().unwrap().len(), 2);
    let bad =
        json!({ "id": "ps1", "name": "Component 1", "order": "V", "kind": { "type": "teapot" } });
    let (st, _) = a.post("/api/documents", new("blank", bad)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Without one the answer says nothing about it.
    let plain = a
        .ok_post(
            "/api/documents",
            json!({ "project_id": pid, "name": "Plain", "template": "blank" }),
        )
        .await;
    assert!(plain.get("tab").is_none());
}

#[tokio::test]
async fn documents_search_star_trash_move_duplicate() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (pid, doc) = a.new_doc(&org, "default").await;
    let d = a.ok_get(&format!("/api/documents/{doc}")).await;
    assert_eq!(d["role"], "owner");
    assert_eq!(d["default_branch"], "main");
    let blank = a
        .ok_post(
            "/api/documents",
            json!({ "project_id": pid, "name": "Gearbox housing", "template": "blank" }),
        )
        .await;
    let blank_id = blank["id"].as_str().unwrap().to_string();
    let head = a.head(&blank_id, "main").await;
    assert!(head["doc"]["tabs"].as_object().unwrap().is_empty());

    let found = a.ok_get("/api/documents?q=gearbox").await;
    assert_eq!(found.as_array().unwrap().len(), 1);
    assert_eq!(found[0]["id"], blank_id.as_str());

    a.ok_put(&format!("/api/documents/{doc}/star"), json!({}))
        .await;
    let starred = a.ok_get("/api/documents?starred=true").await;
    assert_eq!(starred.as_array().unwrap().len(), 1);
    let recent = a.ok_get("/api/documents/recent").await;
    assert_eq!(recent[0]["id"], doc.as_str());

    // Rename, trash, restore.
    let r = a
        .ok_patch(
            &format!("/api/documents/{doc}"),
            json!({ "name": "Bracket v2" }),
        )
        .await;
    assert_eq!(r["name"], "Bracket v2");
    let (st, _) = a.delete(&format!("/api/documents/{doc}")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, _) = a.get(&format!("/api/documents/{doc}/branches")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let trash = a.ok_get("/api/documents?trashed=true").await;
    assert_eq!(trash.as_array().unwrap().len(), 1);
    a.ok_post(&format!("/api/documents/{doc}/restore"), json!({}))
        .await;
    assert_eq!(
        a.ok_get("/api/documents").await.as_array().unwrap().len(),
        2
    );

    // Move to another project, duplicate.
    let p2 = a
        .ok_post("/api/projects", json!({ "org_id": org, "name": "Other" }))
        .await;
    let p2id = p2["id"].as_str().unwrap();
    let moved = a
        .ok_post(
            &format!("/api/documents/{doc}/move"),
            json!({ "project_id": p2id }),
        )
        .await;
    assert_eq!(moved["project_id"], p2id);
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    a.op(&doc, "main", add_feature(&tab, "f1", "Extrude 1"))
        .await;
    let copy = a
        .ok_post(&format!("/api/documents/{doc}/duplicate"), json!({}))
        .await;
    assert_eq!(copy["name"], "Copy of Bracket v2");
    let copy_head = a.head(copy["id"].as_str().unwrap(), "main").await;
    assert_eq!(copy_head["seq"], 0);
    assert!(copy_head["doc"]["tabs"][&tab]["kind"]["features"]["f1"].is_object());
    assert_eq!(copy_head["doc"]["id"], copy["id"]);

    // The copy's assembly shows the copy's own parts. A link to a version of the
    // original stays: the copy has no versions.
    let source = |extra: Value| {
        let mut s = json!({ "document": doc, "tab": tab, "part": "p" });
        s.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        s
    };
    a.op(
        &doc,
        "main",
        json!({ "op": "create_tab", "tab": { "id": "asm", "name": "Assembly 1", "order": "Zz",
            "kind": { "type": "assembly", "collections": { "instances": {
                "own": { "id": "own", "kind": "part", "source": source(json!({})) },
                "live": { "id": "live", "kind": "part", "source": source(json!({ "version": null })) },
                "pinned": { "id": "pinned", "kind": "part", "source": source(json!({ "version": "v1" })) },
            } } } } }),
    )
    .await;
    let copy = a
        .ok_post(&format!("/api/documents/{doc}/duplicate"), json!({}))
        .await;
    let head = a.head(copy["id"].as_str().unwrap(), "main").await;
    let of = |i: &str| {
        head["doc"]["tabs"]["asm"]["kind"]["collections"]["instances"][i]["source"]["document"]
            .clone()
    };
    assert_eq!(of("own"), copy["id"]);
    assert_eq!(of("live"), copy["id"]);
    assert_eq!(of("pinned"), doc);
}
