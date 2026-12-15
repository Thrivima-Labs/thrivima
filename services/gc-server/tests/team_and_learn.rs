//! Team pages and Learn: member activity, invitation resends, the audit
//! log's paging cursor, and per-account lesson progress.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};

fn member<'a>(list: &'a Value, id: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|m| m["user"]["id"] == id)
        .unwrap_or_else(|| panic!("{id} not in {list}"))
}

#[tokio::test]
async fn last_active_is_recorded_and_shown_to_admins_only() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let org = ada.first_org().await;
    let bob = s.register("Bob", "bob@example.com").await;
    ada.ok_post(
        &format!("/api/orgs/{org}/invites"),
        json!({ "email": "bob@example.com" }),
    )
    .await;

    let before = gc_server::util::now_ms();
    bob.ok_get("/api/auth/me").await;
    let list = ada.ok_get(&format!("/api/orgs/{org}/members")).await;
    let seen = member(&list, &bob.id)["last_active_at"]
        .as_i64()
        .expect("admins see when a member was last active");
    assert!(seen >= before - 1000, "{seen} vs {before}");
    assert!(member(&list, &ada.id)["last_active_at"].is_i64());

    // Refreshed at most once a minute: another request keeps the time.
    bob.ok_get("/api/notifications").await;
    let again = ada.ok_get(&format!("/api/orgs/{org}/members")).await;
    assert_eq!(member(&again, &bob.id)["last_active_at"], seen);

    // Members do not see it at all.
    let as_bob = bob.ok_get(&format!("/api/orgs/{org}/members")).await;
    assert!(member(&as_bob, &ada.id).get("last_active_at").is_none());
}

#[tokio::test]
async fn invitations_are_emailed_and_resent_or_hand_over_a_link() {
    let s = TestServer::start_with(|c| c.public_url = Some("https://cad.example.com".into())).await;
    let ada = s.register("Ada", "ada@example.com").await;
    let org = ada.first_org().await;

    // Without mail, the invitation waits with a sign-up link to share.
    let r = ada
        .ok_post(
            &format!("/api/orgs/{org}/invites"),
            json!({ "email": "Carol@Example.com", "role": "admin" }),
        )
        .await;
    assert_eq!(r["status"], "pending");
    assert_eq!(r["emailed"], false);
    let inv = &r["invite"];
    let carol_tok = inv["token"]
        .as_str()
        .expect("invite carries a token")
        .to_string();
    assert_eq!(
        inv["signup_url"],
        format!("https://cad.example.com/?signup=carol%40example.com&invite={carol_tok}")
    );
    assert!(inv["sent_at"].is_null());
    let id = inv["id"].as_str().unwrap().to_string();
    let resent = ada
        .ok_post(&format!("/api/orgs/{org}/invites/{id}/resend"), json!({}))
        .await;
    assert_eq!(resent["emailed"], false);
    assert_eq!(resent["invite"]["signup_url"], inv["signup_url"]);
    let listed = ada.ok_get(&format!("/api/orgs/{org}/invites")).await;
    assert_eq!(listed[0]["signup_url"], inv["signup_url"]);

    // With mail, inviting and resending send it.
    s.server.state.mailer.start_capture();
    let r = ada
        .ok_post(
            &format!("/api/orgs/{org}/invites"),
            json!({ "email": "dan@example.com" }),
        )
        .await;
    assert_eq!(r["emailed"], true);
    assert!(r["invite"]["sent_at"].is_i64());
    let mails = s.server.state.mailer.take_captured();
    assert_eq!(mails.len(), 1);
    assert_eq!(mails[0].to, "dan@example.com");
    assert!(mails[0].subject.contains("Ada"), "{}", mails[0].subject);
    assert!(
        mails[0]
            .body
            .contains("https://cad.example.com/?signup=dan%40example.com"),
        "{}",
        mails[0].body
    );
    let dan = r["invite"]["id"].as_str().unwrap().to_string();
    let resent = ada
        .ok_post(&format!("/api/orgs/{org}/invites/{dan}/resend"), json!({}))
        .await;
    assert_eq!(resent["emailed"], true);
    assert_eq!(s.server.state.mailer.take_captured().len(), 1);
    // A burst of resends is limited.
    for _ in 0..2 {
        ada.ok_post(&format!("/api/orgs/{org}/invites/{dan}/resend"), json!({}))
            .await;
    }
    let (st, _) = ada
        .post(&format!("/api/orgs/{org}/invites/{dan}/resend"), json!({}))
        .await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);

    // Admins only, and only pending invitations.
    let bob = s.register("Bob", "bob@example.com").await;
    ada.ok_post(
        &format!("/api/orgs/{org}/invites"),
        json!({ "email": "bob@example.com" }),
    )
    .await;
    let (st, _) = bob
        .post(&format!("/api/orgs/{org}/invites/{id}/resend"), json!({}))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    s.register_with_invite("Carol", "carol@example.com", &carol_tok)
        .await;
    let (st, _) = ada
        .post(&format!("/api/orgs/{org}/invites/{id}/resend"), json!({}))
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND, "accepted on registration");

    let log = ada
        .ok_get(&format!("/api/orgs/{org}/audit?action=org.invite.resend"))
        .await;
    assert_eq!(log.as_array().unwrap().len(), 4);
}

#[tokio::test]
async fn audit_paging_never_skips_events_in_the_same_millisecond() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let org = ada.first_org().await;
    {
        let c = rusqlite::Connection::open(s.db_path()).unwrap();
        for i in 0..5 {
            c.execute(
                "INSERT INTO audit_log (org_id, actor_id, action, target_type, target_id, ip, details, created_at)
                 VALUES (?1, ?2, 'burst', 'org', ?3, '127.0.0.1', '{}', 1000)",
                rusqlite::params![org, ada.id, format!("t{i}")],
            )
            .unwrap();
        }
    }
    let mut seen = Vec::new();
    let mut before: Option<i64> = None;
    loop {
        let q = match before {
            Some(b) => format!("/api/orgs/{org}/audit?action=burst&limit=2&before={b}"),
            None => format!("/api/orgs/{org}/audit?action=burst&limit=2"),
        };
        let page = ada.ok_get(&q).await;
        let page = page.as_array().unwrap();
        if page.is_empty() {
            break;
        }
        seen.extend(
            page.iter()
                .map(|e| e["target_id"].as_str().unwrap().to_string()),
        );
        before = page.last().unwrap()["id"].as_i64();
    }
    assert_eq!(seen, ["t4", "t3", "t2", "t1", "t0"]);
    // `until` stays a time filter: nothing before 1000 ms.
    let none = ada
        .ok_get(&format!("/api/orgs/{org}/audit?action=burst&until=1000"))
        .await;
    assert!(none.as_array().unwrap().is_empty());
}

#[tokio::test]
async fn lesson_progress_follows_the_account() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    assert_eq!(ada.ok_get("/api/me/lessons").await, json!({}));

    let r = ada
        .ok_put(
            "/api/me/lessons/first-part",
            json!({ "done": 2, "total": 5 }),
        )
        .await;
    assert_eq!(
        (r["done"].as_i64(), r["total"].as_i64()),
        (Some(2), Some(5))
    );
    assert!(r["completed_at"].is_null());
    // A shorter run keeps the best one.
    let r = ada
        .ok_put(
            "/api/me/lessons/first-part",
            json!({ "done": 1, "total": 5 }),
        )
        .await;
    assert_eq!(r["done"], 2);
    let r = ada
        .ok_put(
            "/api/me/lessons/first-part",
            json!({ "done": 5, "total": 5 }),
        )
        .await;
    let done_at = r["completed_at"].as_i64().expect("completed");
    ada.ok_put("/api/me/lessons/sketch", json!({ "done": 1, "total": 3 }))
        .await;

    // Another browser (a new session) sees the same progress.
    let other = Client::login(&s.url, "ada@example.com").await;
    let all = other.ok_get("/api/me/lessons").await;
    assert_eq!(all["first-part"]["completed_at"], done_at);
    assert_eq!(all["sketch"]["done"], 1);
    // Finishing again keeps the first completion.
    let r = other
        .ok_put(
            "/api/me/lessons/first-part",
            json!({ "done": 5, "total": 5 }),
        )
        .await;
    assert_eq!(r["completed_at"], done_at);

    // It is per account, and checked.
    let bob = s.register("Bob", "bob@example.com").await;
    assert_eq!(bob.ok_get("/api/me/lessons").await, json!({}));
    let (st, _) = bob
        .put("/api/me/lessons/bad%20id", json!({ "done": 1, "total": 2 }))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = bob
        .put("/api/me/lessons/x", json!({ "done": 1, "total": 100000 }))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = Client::anonymous(&s.url)
        .get(format!("{}/api/me/lessons", s.url))
        .send()
        .await
        .map(|r| (r.status(), ()))
        .unwrap();
    assert_eq!(st, StatusCode::UNAUTHORIZED);
}
