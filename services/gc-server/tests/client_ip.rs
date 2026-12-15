//! A client cannot dodge per-IP limits by writing its own `X-Forwarded-For`:
//! the header is only believed from a trusted proxy, and only its right end.
//! Exercised through the login rate limit, the one an attacker would target.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::json;

/// Wrong-password logins for Ada, each claiming to come from a new address
/// through `forged(i)`, until the limit answers 429. The attempt count.
async fn attempts_until_limited(s: &TestServer, forged: impl Fn(u32) -> String) -> u32 {
    let http = Client::anonymous(&s.url);
    for i in 0..10 {
        let r = http
            .post(format!("{}/api/auth/login", s.url))
            .header("x-forwarded-for", forged(i))
            .json(&json!({ "email": "ada@example.com", "password": "wrong password" }))
            .send()
            .await
            .unwrap();
        if r.status() == StatusCode::TOO_MANY_REQUESTS {
            return i;
        }
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED, "attempt {i}");
    }
    panic!("never rate limited");
}

async fn server(trusted: &[&str]) -> TestServer {
    let trusted: Vec<String> = trusted.iter().map(|s| s.to_string()).collect();
    let s = TestServer::start_with(move |c| {
        c.trust_proxy = true;
        c.trusted_proxies = trusted;
        c.login_max_attempts = 3;
    })
    .await;
    s.register("Ada", "ada@example.com").await;
    s
}

#[tokio::test]
async fn a_forged_left_entry_does_not_reset_the_limit() {
    // The test client connects from loopback, a trusted proxy by default.
    // The real client (rightmost) stays the same; only the forged part changes.
    let s = server(&[]).await;
    let n = attempts_until_limited(&s, |i| format!("1.1.1.{i}, 198.51.100.7")).await;
    assert_eq!(n, 3);
}

#[tokio::test]
async fn a_client_that_is_not_a_trusted_proxy_cannot_choose_its_address() {
    // Only 10.9.9.9 is trusted, so this loopback client is a direct visitor:
    // whatever header it sends, it is keyed by its own address.
    let s = server(&["10.9.9.9"]).await;
    let n = attempts_until_limited(&s, |i| format!("198.51.100.{i}")).await;
    assert_eq!(n, 3);
}

#[tokio::test]
async fn behind_a_trusted_proxy_different_clients_are_counted_apart() {
    // Two real visitors behind Caddy do not share a bucket.
    let s = server(&[]).await;
    let a = attempts_until_limited(&s, |_| "198.51.100.1".into()).await;
    let b = attempts_until_limited(&s, |_| "198.51.100.2".into()).await;
    assert_eq!((a, b), (3, 3));
}

#[tokio::test]
async fn a_bad_trusted_proxy_entry_stops_the_server_from_starting() {
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = gc_server::Config::for_tests(dir.path().join("t.db"));
    cfg.trusted_proxies = vec!["caddy".into()];
    let err = gc_server::start(cfg).await.err().expect("refused");
    assert!(err.to_string().contains("GC_TRUSTED_PROXIES"), "{err}");
}
