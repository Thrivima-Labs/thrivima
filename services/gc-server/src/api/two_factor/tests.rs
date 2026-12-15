//! Two-step verification and webhooks over HTTP, against a real server on
//! an ephemeral port (lib tests, so no extra integration-test binary).

use super::*;
use crate::{start, Config, Server};
use reqwest::StatusCode;
use serde_json::Value;
use std::sync::{Arc, Mutex};

const PASSWORD: &str = "correct horse battery";

struct Srv {
    server: Server,
    url: String,
    _dir: tempfile::TempDir,
}

async fn server(tweak: impl FnOnce(&mut Config)) -> Srv {
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = Config::for_tests(dir.path().join("t.db"));
    cfg.disable_mcp = true;
    tweak(&mut cfg);
    let server = start(cfg).await.expect("server starts");
    server.state.mailer.start_capture();
    Srv {
        url: server.url(),
        server,
        _dir: dir,
    }
}

fn client() -> reqwest::Client {
    crate::init_tls();
    reqwest::Client::builder()
        .cookie_store(true)
        .build()
        .unwrap()
}

async fn call(
    http: &reqwest::Client,
    method: reqwest::Method,
    url: String,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut rb = http.request(method, url);
    if let Some(b) = body {
        rb = rb.json(&b);
    }
    let r = rb.send().await.unwrap();
    let st = r.status();
    let text = r.text().await.unwrap_or_default();
    (
        st,
        serde_json::from_str(&text).unwrap_or(Value::String(text)),
    )
}

impl Srv {
    async fn post(&self, http: &reqwest::Client, path: &str, body: Value) -> (StatusCode, Value) {
        call(
            http,
            reqwest::Method::POST,
            format!("{}{path}", self.url),
            Some(body),
        )
        .await
    }
    async fn put(&self, http: &reqwest::Client, path: &str, body: Value) -> (StatusCode, Value) {
        call(
            http,
            reqwest::Method::PUT,
            format!("{}{path}", self.url),
            Some(body),
        )
        .await
    }
    async fn get(&self, http: &reqwest::Client, path: &str) -> (StatusCode, Value) {
        call(
            http,
            reqwest::Method::GET,
            format!("{}{path}", self.url),
            None,
        )
        .await
    }
    async fn register(&self, name: &str, email: &str) -> (reqwest::Client, Value) {
        let http = client();
        let (st, v) = self
            .post(
                &http,
                "/api/auth/register",
                json!({ "name": name, "email": email, "password": PASSWORD }),
            )
            .await;
        assert_eq!(st, StatusCode::CREATED, "{v}");
        (http, v)
    }
    async fn login(&self, email: &str) -> (reqwest::Client, StatusCode, Value) {
        let http = client();
        let (st, v) = self
            .post(
                &http,
                "/api/auth/login",
                json!({ "email": email, "password": PASSWORD }),
            )
            .await;
        (http, st, v)
    }
}

/// Codes are checked against the server clock in 30 s steps: start a
/// sequence well inside a step so `now - 30 s`, `now` and `now + 30 s` mean
/// the same steps to the test and the server.
async fn settle() -> u64 {
    loop {
        let now = now_secs();
        let into = now % totp::PERIOD;
        if (3..=totp::PERIOD - 6).contains(&into) {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

fn code(secret_b32: &str, at: u64) -> String {
    totp::code_at(&totp::base32_decode(secret_b32).unwrap(), at, totp::DIGITS)
}

#[test]
fn login_state_machine() {
    assert_eq!(after_password(false, false), None);
    assert_eq!(after_password(true, false), Some(Step::Totp));
    assert_eq!(after_password(true, true), Some(Step::Totp));
    assert_eq!(after_password(false, true), Some(Step::Enroll));

    let mut p = Pending::new("u", Step::Totp, 1_000);
    assert!(!p.expired(1_000 + PENDING_TTL_MS - 1));
    assert!(p.expired(1_000 + PENDING_TTL_MS));
    for left in (1..MAX_CODE_ATTEMPTS).rev() {
        assert_eq!(p.wrong_code(), AfterWrongCode::Retry { left });
    }
    assert_eq!(p.wrong_code(), AfterWrongCode::Locked);
    // Survives the state store as JSON.
    let back: Pending = serde_json::from_str(&serde_json::to_string(&p).unwrap()).unwrap();
    assert_eq!((back.step, back.attempts), (Step::Totp, MAX_CODE_ATTEMPTS));
}

#[tokio::test]
async fn totp_enroll_login_recovery_and_disable() {
    let s = server(|_| {}).await;
    let (ada, _) = s.register("Ada", "ada@example.com").await;

    let (st, v) = s.get(&ada, "/api/auth/2fa").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["enabled"], false);
    assert_eq!(v["available"], true);

    // Enrollment asks for the password again.
    let (st, v) = s
        .post(
            &ada,
            "/api/auth/2fa/enroll",
            json!({ "password": "nope nope" }),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "{v}");
    let (st, en) = s
        .post(
            &ada,
            "/api/auth/2fa/enroll",
            json!({ "password": PASSWORD }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{en}");
    let secret = en["secret"].as_str().unwrap().to_string();
    assert!(en["otpauth_uri"]
        .as_str()
        .unwrap()
        .starts_with("otpauth://totp/Thrivima:ada%40example.com?secret="));
    // The secret is sealed at rest, not stored in clear.
    let stored = s
        .server
        .state
        .db
        .call(|c| {
            Ok(
                c.query_row("SELECT pending_secret_sealed FROM user_totp", [], |r| {
                    r.get::<_, String>(0)
                })?,
            )
        })
        .await
        .unwrap();
    assert!(stored.starts_with("v1:") && !stored.contains(&secret));

    // An API token cannot change two-step verification.
    let (_, tok) = s
        .post(&ada, "/api/auth/tokens", json!({ "name": "script" }))
        .await;
    let bearer = tok["secret"].as_str().unwrap().to_string();
    let r = client()
        .post(format!("{}/api/auth/2fa/enroll", s.url))
        .bearer_auth(&bearer)
        .json(&json!({ "password": PASSWORD }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);

    let now = settle().await;
    let (st, v) = s
        .post(&ada, "/api/auth/2fa/confirm", json!({ "code": "000000" }))
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(v["error"]["code"], "invalid_code");
    let (st, rc) = s
        .post(
            &ada,
            "/api/auth/2fa/confirm",
            json!({ "code": code(&secret, now - totp::PERIOD) }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{rc}");
    let recovery: Vec<String> = rc["recovery_codes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c.as_str().unwrap().to_string())
        .collect();
    assert_eq!(recovery.len(), 10);
    let mail = s.server.state.mailer.take_captured();
    assert!(
        mail.iter()
            .any(|m| m.to == "ada@example.com" && m.subject.contains("Two-step verification is on")),
        "{mail:?}"
    );

    // Password sign-in now stops after the password, with no session.
    let (http, st, v) = s.login("ada@example.com").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["mfa_required"], true);
    assert_eq!(v["step"], "totp");
    assert!(v.get("token").is_none() && v.get("user").is_none());
    let pending = v["pending_token"].as_str().unwrap().to_string();
    let (st, _) = s.get(&http, "/api/auth/me").await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, v) = s
        .post(
            &http,
            "/api/auth/login/2fa",
            json!({ "pending_token": pending, "code": "123456" }),
        )
        .await;
    assert_eq!(
        (st, v["error"]["code"].as_str()),
        (StatusCode::UNAUTHORIZED, Some("invalid_code"))
    );
    // The code already used at confirmation does not work twice.
    let (st, _) = s
        .post(
            &http,
            "/api/auth/login/2fa",
            json!({ "pending_token": pending, "code": code(&secret, now - totp::PERIOD) }),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, v) = s
        .post(
            &http,
            "/api/auth/login/2fa",
            json!({ "pending_token": pending, "code": code(&secret, now) }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["token"].as_str().is_some());
    let (st, _) = s.get(&http, "/api/auth/me").await;
    assert_eq!(st, StatusCode::OK);
    // The pending token is spent.
    let (st, v) = s
        .post(
            &http,
            "/api/auth/login/2fa",
            json!({ "pending_token": pending, "code": code(&secret, now + totp::PERIOD) }),
        )
        .await;
    assert_eq!(
        (st, v["error"]["code"].as_str()),
        (StatusCode::UNAUTHORIZED, Some("sign_in_expired"))
    );

    // Same code on a fresh sign-in: refused (replay).
    let (http2, _, v) = s.login("ada@example.com").await;
    let p2 = v["pending_token"].as_str().unwrap().to_string();
    let (st, _) = s
        .post(
            &http2,
            "/api/auth/login/2fa",
            json!({ "pending_token": p2, "code": code(&secret, now) }),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    // A recovery code works once, typed in capitals and without the dash.
    let typed = recovery[0].replace('-', "").to_uppercase();
    let (st, v) = s
        .post(
            &http2,
            "/api/auth/login/2fa",
            json!({ "pending_token": p2, "code": typed }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["recovery_codes_left"], 9);
    assert!(s
        .server
        .state
        .mailer
        .take_captured()
        .iter()
        .any(|m| m.subject.contains("recovery code")));
    let (http3, _, v) = s.login("ada@example.com").await;
    let p3 = v["pending_token"].as_str().unwrap().to_string();
    let (st, _) = s
        .post(
            &http3,
            "/api/auth/login/2fa",
            json!({ "pending_token": p3, "code": recovery[0] }),
        )
        .await;
    assert_eq!(
        st,
        StatusCode::UNAUTHORIZED,
        "a recovery code is single-use"
    );

    // Five wrong codes throw the pending sign-in away.
    let (_, _, v) = s.login("ada@example.com").await;
    let p4 = v["pending_token"].as_str().unwrap().to_string();
    for i in 0..MAX_CODE_ATTEMPTS {
        let (st, v) = s
            .post(
                &http3,
                "/api/auth/login/2fa",
                json!({ "pending_token": p4, "code": "000001" }),
            )
            .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
        let want = if i + 1 < MAX_CODE_ATTEMPTS {
            "invalid_code"
        } else {
            "sign_in_expired"
        };
        assert_eq!(v["error"]["code"], want, "attempt {i}");
    }
    let (st, v) = s
        .post(
            &http3,
            "/api/auth/login/2fa",
            json!({ "pending_token": p4, "code": code(&secret, now + totp::PERIOD) }),
        )
        .await;
    assert_eq!(v["error"]["code"], "sign_in_expired", "{st}");

    // API tokens keep working without a code.
    let r = client()
        .get(format!("{}/api/auth/me", s.url))
        .bearer_auth(&bearer)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);

    // Turning it off needs the password and a code.
    let (st, _) = s
        .post(
            &ada,
            "/api/auth/2fa/disable",
            json!({ "password": PASSWORD, "code": "000002" }),
        )
        .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, v) = s
        .post(
            &ada,
            "/api/auth/2fa/disable",
            json!({ "password": PASSWORD, "code": recovery[1] }),
        )
        .await;
    assert_eq!(st, StatusCode::NO_CONTENT, "{v}");
    assert!(s
        .server
        .state
        .mailer
        .take_captured()
        .iter()
        .any(|m| m.subject.contains("Two-step verification is off")));
    let (_, st, v) = s.login("ada@example.com").await;
    assert_eq!(st, StatusCode::OK);
    assert!(v["token"].is_string(), "{v}");

    let actions: Vec<String> = s
        .server
        .state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT action FROM audit_log ORDER BY id")?;
            let rows = st.query_map([], |r| r.get::<_, String>(0))?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .await
        .unwrap();
    for a in [
        "2fa.enable",
        "login.second_step",
        "login.2fa_failed",
        "2fa.disable",
    ] {
        assert!(actions.iter().any(|x| x == a), "{a} in {actions:?}");
    }
    s.server.shutdown().await;
}

#[tokio::test]
async fn org_requirement_forces_enrollment_at_sign_in() {
    let s = server(|_| {}).await;
    let (owner, reg) = s.register("Olga", "olga@example.com").await;
    let org = reg["orgs"][0]["id"].as_str().unwrap().to_string();
    let (st, v) = s
        .put(
            &owner,
            &format!("/api/orgs/{org}/security"),
            json!({ "require_2fa": true }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["require_2fa"], true);
    assert_eq!(v["members_with_2fa"], 0);
    // Existing sessions go on.
    let (st, _) = s.get(&owner, "/api/auth/me").await;
    assert_eq!(st, StatusCode::OK);

    let (http, st, v) = s.login("olga@example.com").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["step"], "enroll");
    assert_eq!(v["required_by"], reg["orgs"][0]["name"]);
    let pending = v["pending_token"].as_str().unwrap().to_string();
    // A code cannot finish a sign-in that has to enroll.
    let (st, _) = s
        .post(
            &http,
            "/api/auth/login/2fa",
            json!({ "pending_token": pending, "code": "123456" }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, en) = s
        .post(
            &http,
            "/api/auth/login/2fa/enroll",
            json!({ "pending_token": pending }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{en}");
    let secret = en["secret"].as_str().unwrap().to_string();
    let now = settle().await;
    let (st, v) = s
        .post(
            &http,
            "/api/auth/login/2fa/enroll/confirm",
            json!({ "pending_token": pending, "code": code(&secret, now) }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["recovery_codes"].as_array().unwrap().len(), 10);
    assert!(v["token"].is_string());
    let (st, v) = s.get(&http, "/api/auth/2fa").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["enabled"], true);
    assert_eq!(v["required_by"], reg["orgs"][0]["name"]);
    // Required: it cannot be turned off.
    let (st, _) = s
        .post(
            &http,
            "/api/auth/2fa/disable",
            json!({ "password": PASSWORD, "code": code(&secret, now + totp::PERIOD) }),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // The next sign-in asks for a code.
    let (_, _, v) = s.login("olga@example.com").await;
    assert_eq!(v["step"], "totp");

    // Only admins change the setting.
    let (bob, _) = s.register("Bob", "bob@example.com").await;
    let (st, _) = s
        .put(
            &bob,
            &format!("/api/orgs/{org}/security"),
            json!({ "require_2fa": false }),
        )
        .await;
    assert!(
        st == StatusCode::NOT_FOUND || st == StatusCode::FORBIDDEN,
        "{st}"
    );
    s.server.shutdown().await;
}

/// A receiver that records requests and answers with queued statuses (then 200).
#[derive(Clone, Default)]
struct Receiver {
    got: Arc<Mutex<Vec<(axum::http::HeaderMap, String)>>>,
    answers: Arc<Mutex<Vec<u16>>>,
}

async fn receiver() -> (Receiver, String) {
    let rx = Receiver::default();
    let r2 = rx.clone();
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(move |headers: axum::http::HeaderMap, body: String| {
            let r = r2.clone();
            async move {
                r.got.lock().unwrap().push((headers, body));
                let code = {
                    let mut a = r.answers.lock().unwrap();
                    if a.is_empty() {
                        200
                    } else {
                        a.remove(0)
                    }
                };
                (StatusCode::from_u16(code).unwrap(), "thanks")
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (rx, format!("http://{addr}/hook"))
}

async fn wait_for(rx: &Receiver, n: usize) {
    for _ in 0..100 {
        if rx.got.lock().unwrap().len() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!(
        "receiver got {} requests, wanted {n}",
        rx.got.lock().unwrap().len()
    );
}

#[tokio::test]
async fn webhooks_are_guarded_signed_logged_and_retried() {
    let (rx, hook_url) = receiver().await;

    // Default: private targets are refused.
    let guarded = server(|_| {}).await;
    let (g, reg) = guarded.register("Gail", "gail@example.com").await;
    let gorg = reg["orgs"][0]["id"].as_str().unwrap().to_string();
    let (st, v) = guarded
        .post(
            &g,
            &format!("/api/orgs/{gorg}/webhooks"),
            json!({ "url": hook_url, "events": ["comment.created"] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(
        v["error"]["message"].as_str().unwrap().contains("private"),
        "{v}"
    );
    guarded.server.shutdown().await;

    let s = server(|c| c.webhook_allow_private = true).await;
    let (ada, reg) = s.register("Ada", "ada@example.com").await;
    let org = reg["orgs"][0]["id"].as_str().unwrap().to_string();
    let (st, v) = s
        .post(
            &ada,
            &format!("/api/orgs/{org}/webhooks"),
            json!({ "url": hook_url, "events": ["nope"] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    let (st, created) = s
        .post(
            &ada,
            &format!("/api/orgs/{org}/webhooks"),
            json!({ "url": hook_url, "events": ["comment.created", "document.version_created"], "description": "CI" }),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED, "{created}");
    let hook = created["webhook"]["id"].as_str().unwrap().to_string();
    let secret = created["secret"].as_str().unwrap().to_string();
    assert!(secret.starts_with("whsec_"));
    // The secret is never listed.
    let (_, list) = s.get(&ada, &format!("/api/orgs/{org}/webhooks")).await;
    assert!(!list.to_string().contains(&secret));

    // A comment on a document in the org is delivered, signed.
    let (_, p) = s
        .post(&ada, "/api/projects", json!({ "org_id": org, "name": "P" }))
        .await;
    let (_, d) = s
        .post(
            &ada,
            "/api/documents",
            json!({ "project_id": p["id"], "name": "Bracket", "template": "default" }),
        )
        .await;
    let doc = d["id"].as_str().unwrap().to_string();
    let (st, _) = s
        .post(
            &ada,
            &format!("/api/documents/{doc}/comments"),
            json!({ "body": "Looks good" }),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    wait_for(&rx, 1).await;
    let (headers, body) = rx.got.lock().unwrap()[0].clone();
    assert_eq!(headers["x-thrivima-event"], "comment.created");
    let sig = headers["x-thrivima-signature"]
        .to_str()
        .unwrap()
        .to_string();
    assert!(crate::webhooks::verify_signature(
        &sig,
        &secret,
        body.as_bytes(),
        now_ms() / 1000,
        300
    ));
    let payload: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(payload["type"], "comment.created");
    assert_eq!(payload["org_id"], org.as_str());
    assert_eq!(payload["data"]["document"]["id"], doc.as_str());
    assert_eq!(payload["data"]["comment"]["body"], "Looks good");
    assert_eq!(payload["data"]["actor"]["name"], "Ada");

    // The log shows it delivered.
    let mut log = Value::Null;
    for _ in 0..50 {
        log = s
            .get(&ada, &format!("/api/orgs/{org}/webhooks/{hook}/deliveries"))
            .await
            .1;
        if log[0]["status"] == "succeeded" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(log[0]["status"], "succeeded", "{log}");
    assert_eq!(log[0]["response_status"], 200);
    assert_eq!(log[0]["attempts"], 1);

    // A failing receiver: the delivery stays pending with the next attempt scheduled.
    rx.answers.lock().unwrap().push(503);
    let (st, _) = s
        .post(
            &ada,
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "V1" }),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    wait_for(&rx, 2).await;
    let mut failed = Value::Null;
    for _ in 0..50 {
        let (_, l) = s
            .get(&ada, &format!("/api/orgs/{org}/webhooks/{hook}/deliveries"))
            .await;
        if l[0]["attempts"] == 1 {
            failed = l[0].clone();
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(failed["event"], "document.version_created", "{failed}");
    assert_eq!(failed["status"], "pending");
    assert_eq!(failed["response_status"], 503);
    let wait =
        failed["next_attempt_at"].as_i64().unwrap() - failed["last_attempt_at"].as_i64().unwrap();
    assert_eq!(wait, crate::webhooks::retry_delay_ms(1).unwrap());
    // Redeliver at once (the admin's button): succeeds as a new delivery.
    let did = failed["id"].as_str().unwrap();
    let (st, _) = s
        .post(
            &ada,
            &format!("/api/orgs/{org}/webhooks/{hook}/deliveries/{did}/redeliver"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::ACCEPTED);
    wait_for(&rx, 3).await;

    // Rotation: both secrets sign during the grace period.
    let (st, rot) = s
        .post(
            &ada,
            &format!("/api/orgs/{org}/webhooks/{hook}/rotate-secret"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let new_secret = rot["secret"].as_str().unwrap().to_string();
    assert_ne!(new_secret, secret);
    let (st, _) = s
        .post(
            &ada,
            &format!("/api/orgs/{org}/webhooks/{hook}/ping"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::ACCEPTED);
    wait_for(&rx, 4).await;
    let (headers, body) = rx.got.lock().unwrap()[3].clone();
    assert_eq!(headers["x-thrivima-event"], "ping");
    let sig = headers["x-thrivima-signature"]
        .to_str()
        .unwrap()
        .to_string();
    assert_eq!(sig.matches("v1=").count(), 2);
    for k in [&secret, &new_secret] {
        assert!(crate::webhooks::verify_signature(
            &sig,
            k,
            body.as_bytes(),
            now_ms() / 1000,
            300
        ));
    }

    // Turned off: no more deliveries for its events.
    let (st, _) = call(
        &ada,
        reqwest::Method::PATCH,
        format!("{}/api/orgs/{org}/webhooks/{hook}", s.url),
        Some(json!({ "active": false })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    s.post(
        &ada,
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": "again" }),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(rx.got.lock().unwrap().len(), 4);

    // Members who are not admins cannot see webhooks.
    let (bob, _) = s.register("Bob", "bob@example.com").await;
    let (st, _) = s.get(&bob, &format!("/api/orgs/{org}/webhooks")).await;
    assert!(st == StatusCode::NOT_FOUND || st == StatusCode::FORBIDDEN);
    s.server.shutdown().await;
}
