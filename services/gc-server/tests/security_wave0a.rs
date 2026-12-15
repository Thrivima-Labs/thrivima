//! Wave 0A P0 core security, multi-tenancy, and WebSocket regression tests.

mod common;

use common::*;
use futures_util::StreamExt;
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

async fn recv_until_close(ws: &mut Ws) -> (Vec<Value>, bool) {
    let mut msgs = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        if rem.is_zero() {
            return (msgs, false);
        }
        match tokio::time::timeout(rem, ws.stream.next()).await {
            Ok(Some(Ok(Message::Text(t)))) => {
                if let Ok(v) = serde_json::from_str::<Value>(&t) {
                    msgs.push(v);
                }
            }
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => {
                return (msgs, true);
            }
            Ok(Some(Ok(_))) => continue,
            Err(_) => return (msgs, false),
        }
    }
}

#[tokio::test]
async fn invites_require_token_and_unilateral_invite_cannot_sabotage_byok_or_audit() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@corp-a.test").await;
    let org_a = ada.first_org().await;
    let mallory = s.register("Mallory", "mallory@evil.test").await;
    let org_evil = mallory.first_org().await;

    // 1.4: Pending invite requires invite_token on registration.
    let inv = ada
        .ok_post(
            &format!("/api/orgs/{org_a}/invites"),
            json!({ "email": "carol@corp-a.test", "role": "admin" }),
        )
        .await;
    assert_eq!(inv["status"], "pending");
    let token = inv["invite"]["token"].as_str().unwrap().to_string();

    // Registering Carol WITHOUT the invite token must NOT join org_a!
    let carol = s.register("Carol", "carol@corp-a.test").await;
    let (st, _) = carol.get(&format!("/api/orgs/{org_a}/members")).await;
    assert_eq!(
        st,
        StatusCode::NOT_FOUND,
        "tokenless register must not join org"
    );

    // Accepting with the valid secret token joins org_a.
    let accepted = carol
        .ok_post("/api/invites/accept", json!({ "token": token }))
        .await;
    assert_eq!(accepted["org_id"], org_a);
    assert_eq!(accepted["role"], "admin");
    let (st, _) = carol.get(&format!("/api/orgs/{org_a}/members")).await;
    assert_eq!(st, StatusCode::OK);

    // 1.12 & 1.11: Mallory unilaterally invites Ada and disables BYOK + requires 2FA on org_evil.
    let r = mallory
        .ok_post(
            &format!("/api/orgs/{org_evil}/invites"),
            json!({ "email": "ada@corp-a.test", "role": "guest" }),
        )
        .await;
    assert_eq!(r["status"], "added");
    mallory
        .ok_put(
            &format!("/api/orgs/{org_evil}/ai-policy"),
            json!({ "byok_enabled": false, "allowed_hosts": [] }),
        )
        .await;

    // Ada has NOT consented to org_evil, so her effective BYOK policy is NOT sabotaged!
    let pol = ada.ok_get("/api/ai/policy").await;
    assert_eq!(
        pol["byok_enabled"], true,
        "unilateral invite must not disable BYOK: {pol}"
    );

    // Ada creates a personal API token (personal event with org_id = NULL).
    let _tok = ada
        .ok_post("/api/auth/tokens", json!({ "name": "personal-cli" }))
        .await;

    // 1.11: Mallory's org audit log must NEVER leak Ada's personal account events.
    let evil_audit = mallory.ok_get(&format!("/api/orgs/{org_evil}/audit")).await;
    let items = evil_audit["items"]
        .as_array()
        .or_else(|| evil_audit.as_array())
        .unwrap();
    assert!(
        !items.iter().any(|e| e["action"] == "api_token.create"),
        "cross-org audit leaked personal event: {evil_audit}"
    );

    // Once Ada explicitly consents to org_evil, org_evil's policy takes effect.
    ada.ok_post(&format!("/api/orgs/{org_evil}/accept"), json!({}))
        .await;
    let pol = ada.ok_get("/api/ai/policy").await;
    assert_eq!(
        pol["byok_enabled"], false,
        "consented membership applies policy: {pol}"
    );
}

#[tokio::test]
async fn removed_org_member_loses_direct_doc_and_project_acls() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let bob = s.register("Bob", "bob@example.com").await;
    let org = ada.first_org().await;
    let (pid, doc) = ada.new_doc(&org, "blank").await;

    ada.ok_post(
        &format!("/api/orgs/{org}/invites"),
        json!({ "email": "bob@example.com", "role": "member" }),
    )
    .await;
    ada.ok_put(
        &format!("/api/projects/{pid}/permissions"),
        json!({ "email": "bob@example.com", "role": "editor" }),
    )
    .await;
    ada.share(&doc, "bob@example.com", "editor").await;
    assert_eq!(
        bob.get(&format!("/api/documents/{doc}")).await.0,
        StatusCode::OK
    );

    // Remove Bob from the org.
    let (st, _) = ada
        .delete(&format!("/api/orgs/{org}/members/{}", bob.id))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // Bob immediately loses access to both the project and the document.
    assert_eq!(
        bob.get(&format!("/api/projects/{pid}")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.get(&format!("/api/documents/{doc}")).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn two_factor_reenroll_requires_current_code() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;

    // Initial enroll (2FA not yet enabled): password alone works.
    let en = ada
        .ok_post("/api/auth/2fa/enroll", json!({ "password": PASSWORD }))
        .await;
    let secret = en["secret"].as_str().unwrap().to_string();
    let code = gc_server::totp::code_at(
        &gc_server::totp::base32_decode(&secret).unwrap(),
        (gc_server::util::now_ms() / 1000) as u64,
        6,
    );
    let confirmed = ada
        .ok_post("/api/auth/2fa/confirm", json!({ "code": code }))
        .await;
    let recovery = confirmed["recovery_codes"][0].as_str().unwrap().to_string();

    // 1.7: Re-enrolling while 2FA is already enabled MUST fail without current TOTP/recovery code.
    let (st, v) = ada
        .post("/api/auth/2fa/enroll", json!({ "password": PASSWORD }))
        .await;
    assert!(
        st == StatusCode::BAD_REQUEST || st == StatusCode::UNAUTHORIZED,
        "re-enroll without TOTP must be rejected: {st} {v}"
    );

    // Re-enrolling WITH a valid recovery code succeeds (and avoids same-step TOTP replay).
    let (st, v) = ada
        .post(
            "/api/auth/2fa/enroll",
            json!({ "password": PASSWORD, "code": recovery }),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::OK,
        "re-enroll with valid 2FA code should succeed: {v}"
    );
}

#[tokio::test]
async fn host_header_and_forwarded_host_injection_blocked() {
    let s = TestServer::start().await; // trust_proxy = false by default
    let ada = s.register("Ada", "ada@example.com").await;
    let org = ada.first_org().await;
    ada.ok_post(
        &format!("/api/orgs/{org}/invites"),
        json!({ "email": "new@example.com" }),
    )
    .await;

    // Untrusted X-Forwarded-Host must be ignored.
    let r = ada
        .http
        .get(format!("{}/api/orgs/{org}/invites", s.url))
        .header("x-forwarded-host", "evil.attacker.test")
        .header("x-forwarded-proto", "https")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let list: Value = r.json().await.unwrap();
    let url = list[0]["signup_url"].as_str().unwrap();
    assert!(
        !url.contains("evil.attacker.test"),
        "untrusted X-Forwarded-Host poisoned signup_url: {url}"
    );
}

#[tokio::test]
async fn cross_org_move_archive_preauth_and_admin_purge_overflow() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let org_a = ada.first_org().await;
    let (pid_a, doc_a) = ada.new_doc(&org_a, "blank").await;

    let org_b = ada.ok_post("/api/orgs", json!({ "name": "Org B" })).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (pid_b, _) = ada.new_doc(&org_b, "blank").await;

    // 1.10: Cross-org document move is forbidden.
    let (st, v) = ada
        .post(
            &format!("/api/documents/{doc_a}/move"),
            json!({ "project_id": pid_b }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "cross-org move must fail: {v}");

    // 1.15: archive::import rejects unauthorized project BEFORE unpacking ZIP.
    let bob = s.register("Bob", "bob@example.com").await;
    let r = bob
        .http
        .post(format!(
            "{}/api/documents/import-archive?project_id={pid_a}",
            s.url
        ))
        .body(b"definitely-not-a-zip".to_vec())
        .send()
        .await
        .unwrap();
    assert_eq!(
        r.status(),
        StatusCode::NOT_FOUND,
        "auth must run before ZIP unpacking"
    );

    // 1.19: Viewer cannot create generative or shape studies.
    let (_pid_ps, doc_ps) = ada.new_doc(&org_a, "part_studio").await;
    let base_doc = ada.head(&doc_ps, "main").await["doc"].clone();
    let ps_tab = tab_of(&base_doc, "part_studio");
    ada.share(&doc_ps, "bob@example.com", "viewer").await;
    let (st, v) = bob
        .post(
            &format!("/api/documents/{doc_ps}/branches/main/gen/studies"),
            json!({
                "tab": ps_tab,
                "fixtures": ["face:1"],
                "loads": [{ "faces": ["face:2"], "force_n": [0.0, 0.0, -10.0] }]
            }),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::FORBIDDEN,
        "viewer cannot create gen study: {v}"
    );
    let (st, v) = bob
        .post(
            &format!("/api/documents/{doc_ps}/branches/main/gen/shape-studies"),
            json!({
                "tab": ps_tab,
                "fixtures": ["face:1"],
                "loads": [{ "faces": ["face:2"], "force_n": [0.0, 0.0, -10.0] }]
            }),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::FORBIDDEN,
        "viewer cannot create shape study: {v}"
    );

    // 1.21: purge-trash rejects huge days without integer overflow.
    let (st, v) = ada
        .post(
            &format!("/api/admin/purge-trash?days={}", i64::MAX),
            json!({}),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::BAD_REQUEST,
        "huge days must return 400: {v}"
    );
}

#[tokio::test]
async fn websockets_enforce_close_and_live_permissions() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let bob = s.register("Bob", "bob@example.com").await;
    let org = ada.first_org().await;
    let (_, doc) = ada.new_doc(&org, "part_studio").await;

    // 2.1: Deleting a branch immediately closes an idle connected WebSocket.
    let b = ada
        .ok_post(
            &format!("/api/documents/{doc}/branches"),
            json!({ "name": "feature" }),
        )
        .await;
    let bid = b["id"].as_str().unwrap().to_string();
    let mut ws_branch = ada.ws(&doc, &bid).await;
    let (st, _) = ada
        .delete(&format!("/api/documents/{doc}/branches/{bid}"))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (msgs, closed) = recv_until_close(&mut ws_branch).await;
    assert!(closed, "deleting branch must close idle WS immediately");
    assert!(
        msgs.iter().any(|m| m["t"] == "error"),
        "expected error message before close: {msgs:?}"
    );

    // 2.2: Live role downgrade blocks subsequent WS ops immediately.
    ada.share(&doc, "bob@example.com", "editor").await;
    let mut ws_bob = bob.ws(&doc, "main").await;
    let tab = tab_of(&ws_bob.snapshot["doc"], "part_studio");

    // Downgrade Bob from editor to viewer while socket stays open.
    ada.share(&doc, "bob@example.com", "viewer").await;
    ws_bob
        .send(json!({ "t": "op", "cseq": 1, "op": add_feature(&tab, "f1", "Extrude") }))
        .await;
    let reply = ws_bob.recv().await;
    assert_eq!(
        reply["t"], "reject",
        "downgraded viewer op must be rejected: {reply}"
    );

    // 2.2: Revoking Bob's permission immediately disconnects Bob's idle WS.
    let (st, _) = ada
        .delete(&format!("/api/documents/{doc}/permissions/user/{}", bob.id))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (msgs, closed) = recv_until_close(&mut ws_bob).await;
    assert!(
        closed,
        "permission revocation must close live WS immediately"
    );
    assert!(
        msgs.iter().any(|m| m["t"] == "error"),
        "expected error frame on permission revoke: {msgs:?}"
    );

    // 2.2: Revoking a share link immediately disconnects a share-link WS.
    let link = ada
        .ok_post(&format!("/api/documents/{doc}/share-links"), json!({}))
        .await;
    let link_id = link["id"].as_str().unwrap();
    let share_tok = link["token"].as_str().unwrap();
    let mut ws_share = Ws::connect(&s.url, &doc, "main", &format!("share={share_tok}"))
        .await
        .unwrap();
    let (st, _) = ada
        .delete(&format!("/api/documents/{doc}/share-links/{link_id}"))
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (msgs, closed) = recv_until_close(&mut ws_share).await;
    assert!(closed, "revoking share link must close live WS immediately");
    assert!(
        msgs.iter().any(|m| m["t"] == "error"),
        "expected error frame on share revoke: {msgs:?}"
    );

    // 2.1/2.2: Trashing document closes Ada's live WS immediately.
    let mut ws_ada = ada.ws(&doc, "main").await;
    let (st, _) = ada.delete(&format!("/api/documents/{doc}")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (msgs, closed) = recv_until_close(&mut ws_ada).await;
    assert!(closed, "trashing document must close live WS immediately");
    assert!(
        msgs.iter().any(|m| m["t"] == "error"),
        "expected error frame on trash: {msgs:?}"
    );
}
