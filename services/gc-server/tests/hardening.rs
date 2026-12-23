//! Login rate limiting, password reset, mention email, branch deletion, trash
//! purge and how the web app's files are served.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};

async fn login(base: &str, email: &str, password: &str) -> reqwest::Response {
    Client::anonymous(base)
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn sign_in_says_whether_the_account_or_the_password_is_wrong() {
    let s = TestServer::start().await;
    s.register("Ada", "ada@example.com").await;
    let r = login(&s.url, "nobody@example.com", PASSWORD).await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    let v: Value = r.json().await.unwrap();
    assert_eq!(v["error"]["code"], "no_account");
    let r = login(&s.url, "ada@example.com", "wrong password").await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let v: Value = r.json().await.unwrap();
    assert_eq!(v["error"]["code"], "wrong_password");
}

/// The server with a built web app: a start page and one part of it.
async fn with_the_app() -> (TestServer, tempfile::TempDir) {
    let web = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir(web.path().join("assets")).unwrap();
    std::fs::write(web.path().join("index.html"), "<!doctype html>start").unwrap();
    std::fs::write(web.path().join("assets/part-1a2b.js"), "export {}").unwrap();
    let dir = web.path().to_path_buf();
    let s = TestServer::start_with(|c| c.static_dir = Some(dir)).await;
    (s, web)
}

/// Its status, how long it may be kept, and what it says.
async fn file(
    s: &TestServer,
    path: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, String, String) {
    let mut rb = Client::anonymous(&s.url).get(format!("{}{path}", s.url));
    for (name, value) in headers {
        rb = rb.header(*name, *value);
    }
    let r = rb.send().await.unwrap();
    let kept = r.headers().get("cache-control");
    let kept = kept.map_or("", |v| v.to_str().unwrap()).to_string();
    (r.status(), kept, r.text().await.unwrap())
}

#[tokio::test]
async fn a_missing_part_of_the_app_is_not_the_start_page() {
    let (s, _web) = with_the_app().await;
    let (status, kept, body) = file(&s, "/assets/part-1a2b.js", &[]).await;
    assert_eq!((status, body.as_str()), (StatusCode::OK, "export {}"));
    assert_eq!(kept, "public, max-age=31536000, immutable");
    for path in [
        "/assets/missing-3c4d.js",
        "/assets/missing/deeper.css",
        "/assets/missing",
    ] {
        // Asked for the first time, and by a browser that kept the start page as this.
        let kept_it = [("if-modified-since", "Fri, 01 Jan 2100 00:00:00 GMT")];
        for headers in [&[][..], &kept_it] {
            let (status, kept, body) = file(&s, path, headers).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
            assert_eq!(kept, "no-store", "{path}");
            assert!(!body.contains("start"), "{path}: {body}");
        }
    }
}

#[tokio::test]
async fn any_other_unknown_path_is_the_start_page() {
    let (s, _web) = with_the_app().await;
    for path in [
        "/",
        "/d/1234",
        "/pricing",
        "/part-1a2b.js",
        "/assetsandmore",
    ] {
        let (status, kept, body) = file(&s, path, &[]).await;
        assert_eq!(
            (status, kept.as_str()),
            (StatusCode::OK, "no-cache"),
            "{path}"
        );
        assert_eq!(body, "<!doctype html>start", "{path}");
    }
}

#[tokio::test]
async fn no_account_answers_are_limited_per_ip() {
    let s = TestServer::start_with(|c| c.login_max_attempts = 3).await;
    s.register("Ada", "ada@example.com").await;
    // A new address each time: only the per-IP count of "no account" answers can stop a scan.
    for i in 0..3 {
        let email = format!("probe{i}@example.com");
        assert_eq!(
            login(&s.url, &email, PASSWORD).await.status(),
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        login(&s.url, "probe9@example.com", PASSWORD).await.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    // A password reset for an unknown address counts against the same limit.
    let r = Client::anonymous(&s.url)
        .post(format!("{}/api/auth/password-reset", s.url))
        .json(&json!({ "email": "probe10@example.com" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    // Real accounts still sign in from that IP.
    assert_eq!(
        login(&s.url, "ada@example.com", PASSWORD).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn login_rate_limit_per_ip_and_email() {
    let s = TestServer::start_with(|c| c.login_max_attempts = 3).await;
    s.register("Ada", "ada@example.com").await;
    s.register("Bob", "bob@example.com").await;

    // Successful logins do not use up the budget.
    for _ in 0..5 {
        assert_eq!(
            login(&s.url, "ada@example.com", PASSWORD).await.status(),
            StatusCode::OK
        );
    }
    for _ in 0..3 {
        assert_eq!(
            login(&s.url, "ada@example.com", "wrong password")
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let r = login(&s.url, "ada@example.com", "wrong password").await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry: u64 = r.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(retry > 0 && retry <= 900);
    let v: Value = r.json().await.unwrap();
    assert_eq!(v["error"]["code"], "rate_limited");
    // Even the right password is refused while limited.
    assert_eq!(
        login(&s.url, "ADA@example.com", PASSWORD).await.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    // Other accounts from the same IP are unaffected.
    assert_eq!(
        login(&s.url, "bob@example.com", PASSWORD).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn password_reset_flow() {
    let s = TestServer::start().await;
    s.server.state.mailer.start_capture();
    let ada = s.register("Ada", "ada@example.com").await;
    let anon = Client::anonymous(&s.url);
    let reset = |email: &'static str| {
        let (anon, url) = (anon.clone(), s.url.clone());
        async move {
            anon.post(format!("{url}/api/auth/password-reset"))
                .json(&json!({ "email": email }))
                .send()
                .await
                .unwrap()
                .status()
        }
    };
    // It says when no account uses the email, or the address is not one, and sends nothing.
    assert_eq!(reset("nobody@example.com").await, StatusCode::NOT_FOUND);
    assert_eq!(reset("not-an-address").await, StatusCode::BAD_REQUEST);
    assert!(s.server.state.mailer.take_captured().is_empty());
    assert_eq!(reset("Ada@Example.com").await, StatusCode::NO_CONTENT);
    let mails = s.server.state.mailer.take_captured();
    assert_eq!(mails.len(), 1);
    assert_eq!(mails[0].to, "ada@example.com");
    let token = mails[0]
        .body
        .split("token=")
        .nth(1)
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .to_string();
    assert!(token.starts_with("gcr_"));
    assert!(mails[0]
        .body
        .contains(&format!("{}/reset-password?token=", s.url)));

    let confirm = |token: String, password: &'static str| {
        let (anon, url) = (anon.clone(), s.url.clone());
        async move {
            anon.post(format!("{url}/api/auth/password-reset/confirm"))
                .json(&json!({ "token": token, "password": password }))
                .send()
                .await
                .unwrap()
                .status()
        }
    };
    assert_eq!(
        confirm(token.clone(), "short").await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        confirm("gcr_forged".into(), "a brand new password").await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        confirm(token.clone(), "a brand new password").await,
        StatusCode::NO_CONTENT
    );
    // Single use; existing sessions ended; new password works.
    assert_eq!(
        confirm(token, "another new password").await,
        StatusCode::BAD_REQUEST
    );
    let (st, _) = ada.get("/api/auth/me").await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(
        login(&s.url, "ada@example.com", PASSWORD).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        login(&s.url, "ada@example.com", "a brand new password")
            .await
            .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn mentions_are_emailed_when_mail_is_enabled() {
    let s = TestServer::start().await;
    s.server.state.mailer.start_capture();
    let a = s.register("Ada", "ada@example.com").await;
    let b = s.register("Bob", "bob@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.share(&doc, "bob@example.com", "commenter").await;
    a.ok_post(
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": format!("@[Bob](user:{}) please check the fillet", b.id) }),
    )
    .await;
    let mails = s.server.state.mailer.take_captured();
    assert_eq!(mails.len(), 1);
    assert_eq!(mails[0].to, "bob@example.com");
    assert!(mails[0].subject.contains("Ada mentioned you"));
    assert!(mails[0].body.contains("please check the fillet"));
}

#[tokio::test]
async fn branch_deletion() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let ed = s.register("Ed", "ed@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.share(&doc, "ed@example.com", "editor").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "feature/x" }),
    )
    .await;
    a.op(&doc, "feature%2Fx", add_feature(&tab, "f1", "Boss"))
        .await;
    let v = a
        .ok_post(
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "on feature", "branch": "feature/x" }),
        )
        .await;
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/reviews"),
            json!({ "title": "Boss", "source": "feature/x", "target": "main" }),
        )
        .await;
    let rid = r["id"].as_str().unwrap();
    let del = format!("/api/documents/{doc}/branches/feature%2Fx");

    let (st, _) = ed.delete(&del).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "editors cannot delete branches");
    let (st, v2) = a.delete(&del).await;
    assert_eq!(st, StatusCode::CONFLICT, "open review: {v2}");
    a.ok_post(
        &format!("/api/documents/{doc}/reviews/{rid}/close"),
        json!({}),
    )
    .await;
    let (st, _) = a
        .delete(&format!("/api/documents/{doc}/branches/main"))
        .await;
    assert_eq!(st, StatusCode::CONFLICT, "default branch");

    let mut ws = a.ws(&doc, "feature%2Fx").await;
    let (st, _) = a.delete(&del).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let m = ws.recv_until(|m| m["t"] == "error").await;
    assert_eq!(m["error"], "branch deleted");

    let branches = a.ok_get(&format!("/api/documents/{doc}/branches")).await;
    assert_eq!(branches.as_array().unwrap().len(), 1);
    let (st, _) = a.get(&del).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = a.delete(&del).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    // The name is free again; history that referenced it still reads.
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "feature/x" }),
    )
    .await;
    let review = a
        .ok_get(&format!("/api/documents/{doc}/reviews/{rid}"))
        .await;
    assert_eq!(review["source_branch"], "feature/x");
    let version = a
        .ok_get(&format!(
            "/api/documents/{doc}/versions/{}",
            v["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(version["branch_name"], "feature/x");
    assert!(version["doc"]["tabs"][&tab]["kind"]["features"]["f1"].is_object());

    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=branch.delete"))
        .await;
    assert_eq!(log[0]["details"]["branch"], "feature/x");
}

#[tokio::test]
async fn purge_trash() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, keep) = a.new_doc(&org, "default").await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.ok_post(
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": "note" }),
    )
    .await;
    a.ok_post(
        &format!("/api/documents/{doc}/versions"),
        json!({ "name": "V1" }),
    )
    .await;
    let (st, _) = a.delete(&format!("/api/documents/{doc}")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // A member who is not an owner cannot purge.
    let m = s.register("Mem", "mem@example.com").await;
    a.ok_post(
        &format!("/api/orgs/{org}/invites"),
        json!({ "email": "mem@example.com" }),
    )
    .await;
    let (st, _) = m
        .post(&format!("/api/admin/purge-trash?org_id={org}"), json!({}))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Too recent for the default 30 days.
    let r = a.ok_post("/api/admin/purge-trash", json!({})).await;
    assert_eq!(r["purged"].as_array().unwrap().len(), 0);
    let r = a
        .ok_post(
            &format!("/api/admin/purge-trash?days=0&org_id={org}"),
            json!({}),
        )
        .await;
    assert_eq!(r["purged"].as_array().unwrap().len(), 1);
    assert_eq!(r["purged"][0]["id"], doc.as_str());

    let (st, _) = a.get(&format!("/api/documents/{doc}")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let trash = a.ok_get("/api/documents?trashed=true").await;
    assert_eq!(trash.as_array().unwrap().len(), 0);
    a.ok_get(&format!("/api/documents/{keep}")).await;
    let n: i64 = rusqlite::Connection::open(s.db_path())
        .unwrap()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM documents WHERE id = ?1) + (SELECT COUNT(*) FROM branches WHERE document_id = ?1)
               + (SELECT COUNT(*) FROM acl WHERE resource_id = ?1) + (SELECT COUNT(*) FROM comments WHERE document_id = ?1)",
            [&doc],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0);
    let log = a
        .ok_get(&format!("/api/orgs/{org}/audit?action=document.purge"))
        .await;
    assert_eq!(log[0]["target_id"], doc.as_str());
}

#[tokio::test]
async fn background_purge_uses_retention_setting() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("test.db");
    let server = start_server(&db, |_| {}).await;
    let a = Client::register(&server.url(), "Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let (st, _) = a.delete(&format!("/api/documents/{doc}")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    server.shutdown().await;

    // Restart with a retention of 0 days: the hourly task's first run is at start-up.
    let server = start_server(&db, |c| c.trash_retention_days = Some(0)).await;
    let a = Client::login(&server.url(), "ada@example.com").await;
    let mut gone = false;
    for _ in 0..100 {
        let (st, _) = a.get(&format!("/api/documents/{doc}")).await;
        if st == StatusCode::NOT_FOUND {
            gone = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(gone, "trashed document purged by the background task");
    server.shutdown().await;
}
