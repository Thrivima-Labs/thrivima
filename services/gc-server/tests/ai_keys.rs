//! BYOK: provider keys saved to the account, sealed at rest, used by the chat
//! proxy, revocable, governed by org policy (docs/security/byok.md).

mod common;

use base64::Engine;
use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const KEY: &str = "sk-saved-0123456789abcdefSAVE";
const OTHER: &str = "sk-request-0123456789abcdefREQ";

/// What the fake host saw: (path, Authorization header).
type Seen = Arc<Mutex<Vec<(String, Option<String>)>>>;

/// An OpenAI-compatible host on loopback. Chat answers anything; `/models`
/// accepts only [`KEY`] and, like some real hosts, quotes a wrong key back.
async fn mock_host() -> (String, Seen) {
    use axum::http::{HeaderMap, StatusCode as S, Uri};
    use axum::routing::{get, post};
    use axum::{Json, Router};
    let seen: Seen = Arc::default();
    let auth = |h: &HeaderMap| {
        h.get("authorization")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let app = Router::new()
        .route(
            "/v1/chat/completions",
            post({
                let seen = seen.clone();
                move |uri: Uri, h: HeaderMap| {
                    let seen = seen.clone();
                    async move {
                        let a = auth(&h);
                        seen.lock().unwrap().push((uri.path().to_string(), a.clone()));
                        if a.as_deref() == Some("Bearer bad-key-0123456789") {
                            return (
                                S::UNAUTHORIZED,
                                Json(json!({"error": {"message": "Incorrect API key provided: bad-key-0123456789"}})),
                            );
                        }
                        (
                            S::OK,
                            Json(json!({"choices": [{"index": 0, "message": {"role": "assistant", "content": "hello"}, "finish_reason": "stop"}]})),
                        )
                    }
                }
            }),
        )
        .route(
            "/v1/models",
            get({
                let seen = seen.clone();
                move |uri: Uri, h: HeaderMap| {
                    let seen = seen.clone();
                    async move {
                        let a = auth(&h);
                        seen.lock().unwrap().push((uri.path().to_string(), a.clone()));
                        match a.as_deref().and_then(|a| a.strip_prefix("Bearer ")) {
                            Some(KEY) => (S::OK, Json(json!({"data": []}))),
                            Some(k) => (
                                S::UNAUTHORIZED,
                                Json(json!({"error": {"message": format!("Incorrect API key provided: {k}")}})),
                            ),
                            None => (S::UNAUTHORIZED, Json(json!({"error": "no key"}))),
                        }
                    }
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}/v1"), seen)
}

fn chat_body(extra: Value) -> Value {
    let mut b = json!({
        "model": "m",
        "messages": [{"role": "user", "content": "hi"}],
    });
    for (k, v) in extra.as_object().unwrap() {
        b[k] = v.clone();
    }
    b
}

async fn save(c: &Client, base: &str, key: &str) -> Value {
    c.ok_put(
        "/api/ai/keys",
        json!({"provider": "custom", "base_url": base, "model": "m", "api_key": key}),
    )
    .await
}

/// Every byte the server keeps: the database and its WAL.
fn db_bytes(db: &std::path::Path) -> Vec<u8> {
    let mut all = std::fs::read(db).unwrap();
    if let Ok(w) = std::fs::read(db.with_extension("db-wal")) {
        all.extend(w);
    }
    all
}

fn contains(hay: &[u8], needle: &str) -> bool {
    hay.windows(needle.len()).any(|w| w == needle.as_bytes())
}

#[tokio::test]
async fn saved_key_is_write_only_and_used_by_chat() {
    let (base, seen) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;

    // Save: the response is metadata only.
    let saved = save(&ada, &base, KEY).await;
    let text = saved.to_string();
    assert!(
        !text.contains(KEY) && !text.contains("0123456789abcdef"),
        "{text}"
    );
    assert_eq!(saved["provider"], "custom");
    assert_eq!(saved["label"], "default");
    assert_eq!(saved["last4"], "SAVE");
    assert_eq!(saved["fingerprint"].as_str().unwrap().len(), 16);
    for field in [
        "api_key",
        "secret",
        "secret_cipher",
        "secret_nonce",
        "cipher",
    ] {
        assert!(saved.get(field).is_none(), "{field} in {text}");
    }
    let id = saved["id"].as_str().unwrap().to_string();

    // List: metadata only.
    let list = ada.ok_get("/api/ai/keys").await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert!(!list.to_string().contains(KEY));
    assert_eq!(list[0]["last_used_at"], Value::Null);

    // Chat without a key: the saved one goes upstream, base URL included.
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(!v.to_string().contains(KEY));
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.1.as_deref(), Some(format!("Bearer {KEY}").as_str()));
    // By id too.
    let (st, _) = ada
        .post("/api/ai/chat", chat_body(json!({"key_id": id})))
        .await;
    assert_eq!(st, StatusCode::OK);
    let list = ada.ok_get("/api/ai/keys").await;
    assert!(list[0]["last_used_at"].as_i64().is_some());

    // Nothing at rest holds the plaintext: not the row, not the audit log.
    assert!(!contains(&db_bytes(&s.db_path()), KEY));
    let c = rusqlite::Connection::open(s.db_path()).unwrap();
    let details: Vec<String> = c
        .prepare("SELECT details FROM audit_log WHERE action LIKE 'ai_key.%'")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(!details.is_empty());
    assert!(details.iter().all(|d| !d.contains(KEY)), "{details:?}");
}

#[tokio::test]
async fn request_key_wins_and_is_not_persisted() {
    let (base, seen) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let saved = save(&ada, &base, KEY).await;

    let (st, _) = ada
        .post(
            "/api/ai/chat",
            chat_body(json!({"provider": "custom", "base_url": base, "api_key": OTHER})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.1.as_deref(), Some(format!("Bearer {OTHER}").as_str()));
    // The saved key is unchanged and the request key is nowhere on disk.
    let list = ada.ok_get("/api/ai/keys").await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["fingerprint"], saved["fingerprint"]);
    assert_eq!(list[0]["last_used_at"], Value::Null);
    assert!(!contains(&db_bytes(&s.db_path()), OTHER));

    // A user with no saved key keeps the old per-request behaviour.
    let bob = s.register("Bob", "bob@example.com").await;
    let (st, _) = bob
        .post(
            "/api/ai/chat",
            chat_body(json!({"base_url": base, "api_key": OTHER})),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn saved_key_only_goes_to_its_own_origin() {
    let (base, seen) = mock_host().await;
    let (elsewhere, seen2) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    save(&ada, &base, KEY).await;
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            chat_body(json!({"provider": "custom", "base_url": elsewhere})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert!(seen.lock().unwrap().is_empty());
    assert!(
        seen2.lock().unwrap().is_empty(),
        "the key went to another host"
    );
    // A different path on the same origin is fine.
    let (st, _) = ada
        .post(
            "/api/ai/chat",
            chat_body(
                json!({"provider": "custom", "base_url": format!("{base}/chat/completions")}),
            ),
        )
        .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn revoke_stops_use_and_zeroes_the_ciphertext() {
    let (base, _seen) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let bob = s.register("Bob", "bob@example.com").await;
    let id = save(&ada, &base, KEY).await["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Not Bob's: invisible, not revocable, not testable, not usable.
    assert_eq!(bob.ok_get("/api/ai/keys").await, json!([]));
    assert_eq!(
        bob.delete(&format!("/api/ai/keys/{id}")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.post(&format!("/api/ai/keys/{id}/test"), json!({}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (st, _) = bob
        .post("/api/ai/chat", chat_body(json!({"key_id": id})))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, _) = ada.delete(&format!("/api/ai/keys/{id}")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert_eq!(ada.ok_get("/api/ai/keys").await, json!([]));
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(
        ada.delete(&format!("/api/ai/keys/{id}")).await.0,
        StatusCode::NOT_FOUND
    );
    // The row stays for audit, its ciphertext zeroed.
    let c = rusqlite::Connection::open(s.db_path()).unwrap();
    let (revoked, cipher): (Option<i64>, Vec<u8>) = c
        .query_row(
            "SELECT revoked_at, secret_cipher FROM ai_provider_keys WHERE id = ?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(revoked.is_some());
    assert!(cipher.iter().all(|b| *b == 0));

    // Saving the same label again replaces, rather than adds.
    let a = save(&ada, &base, KEY).await;
    let b = save(&ada, &base, OTHER).await;
    assert_ne!(a["id"], b["id"]);
    let list = ada.ok_get("/api/ai/keys").await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], b["id"]);
}

#[tokio::test]
async fn test_endpoint_reports_without_echoing_the_key() {
    let (base, _seen) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let good = save(&ada, &base, KEY).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let v = ada
        .ok_post(&format!("/api/ai/keys/{good}/test"), json!({}))
        .await;
    assert_eq!(v["ok"], true, "{v}");
    assert!(!v.to_string().contains(KEY));

    let bad = ada
        .ok_put(
            "/api/ai/keys",
            json!({"provider": "custom", "label": "spare", "base_url": base, "model": "m", "api_key": "bad-key-0123456789"}),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let v = ada
        .ok_post(&format!("/api/ai/keys/{bad}/test"), json!({}))
        .await;
    assert_eq!(v["ok"], false);
    assert_eq!(v["status"], 401);
    assert!(!v.to_string().contains("bad-key-0123456789"), "{v}");
    assert!(v["message"].as_str().unwrap().contains("[redacted key]"));

    // The chat proxy redacts an echoed key in upstream errors too.
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            chat_body(json!({"provider": "custom", "key_label": "spare"})),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert!(!v.to_string().contains("bad-key-0123456789"), "{v}");
}

#[tokio::test]
async fn keys_survive_logout_other_devices_and_password_reset() {
    let (base, seen) = mock_host().await;
    let s = TestServer::start().await;
    s.server.state.mailer.start_capture();
    let ada = s.register("Ada", "ada@example.com").await;
    save(&ada, &base, KEY).await;
    let (st, _) = ada.post("/api/auth/logout", json!({})).await;
    assert!(st.is_success());

    // Another device: a fresh login with no browser state.
    let laptop = Client::login(&s.url, "ada@example.com").await;
    let (st, _) = laptop
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::OK);

    // Password reset ends sessions but keeps the keys.
    let anon = Client::anonymous(&s.url);
    anon.post(format!("{}/api/auth/password-reset", s.url))
        .json(&json!({"email": "ada@example.com"}))
        .send()
        .await
        .unwrap();
    let mail = s.server.state.mailer.take_captured().pop().unwrap();
    let token = mail
        .body
        .split("token=")
        .nth(1)
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap();
    let r = anon
        .post(format!("{}/api/auth/password-reset/confirm", s.url))
        .json(&json!({"token": token, "password": PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let phone = Client::login(&s.url, "ada@example.com").await;
    assert_eq!(
        phone.ok_get("/api/ai/keys").await.as_array().unwrap().len(),
        1
    );
    let (st, _) = phone
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::OK);
    let n = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, a)| a.as_deref() == Some(&format!("Bearer {KEY}")))
        .count();
    assert_eq!(n, 2);
}

#[tokio::test]
async fn org_policy_refuses_use_without_deleting_keys() {
    let (base, seen) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let org = ada.first_org().await;
    save(&ada, &base, KEY).await;
    let bob = s.register("Bob", "bob@example.com").await;
    // Not a member: cannot see or change Ada's org policy.
    assert_eq!(
        bob.get(&format!("/api/orgs/{org}/ai-policy")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.put(
            &format!("/api/orgs/{org}/ai-policy"),
            json!({"byok_enabled": false})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        ada.ok_get(&format!("/api/orgs/{org}/ai-policy")).await["byok_enabled"],
        true
    );

    ada.ok_put(
        &format!("/api/orgs/{org}/ai-policy"),
        json!({"byok_enabled": false}),
    )
    .await;
    let before = seen.lock().unwrap().len();
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{v}");
    // A request key is BYOK too: refused as well, or the switch means nothing.
    let (st, _) = ada
        .post(
            "/api/ai/chat",
            chat_body(json!({"base_url": base, "api_key": OTHER})),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = ada
        .put(
            "/api/ai/keys",
            json!({"provider": "openai", "base_url": "https://api.openai.com/v1", "model": "m", "api_key": OTHER}),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert_eq!(seen.lock().unwrap().len(), before, "nothing went upstream");
    // The saved key is still there, and works again once BYOK is back on.
    assert_eq!(
        ada.ok_get("/api/ai/keys").await.as_array().unwrap().len(),
        1
    );
    assert_eq!(ada.ok_get("/api/ai/policy").await["byok_enabled"], false);

    // An allowlist that does not include the host.
    ada.ok_put(
        &format!("/api/orgs/{org}/ai-policy"),
        json!({"byok_enabled": true, "allowed_hosts": ["api.openai.com", "*.anthropic.com"]}),
    )
    .await;
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{v}");
    ada.ok_put(
        &format!("/api/orgs/{org}/ai-policy"),
        json!({"byok_enabled": true, "allowed_hosts": ["127.0.0.1"]}),
    )
    .await;
    let (st, _) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::OK);
}

fn b64(bytes: [u8; 32]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Lost master key: saved keys fail closed (a clear 409, never a key, never
/// a 5xx); a rotation with the previous key re-seals them.
#[tokio::test]
async fn master_key_loss_fails_closed_and_rotation_reseals() {
    let (base, _seen) = mock_host().await;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("test.db");
    let with = |key: [u8; 32], prev: Option<[u8; 32]>| {
        move |c: &mut gc_server::Config| {
            c.ai_master_key = Some(gc_server::config::Secret(b64(key)));
            c.ai_master_key_previous = prev.map(|p| gc_server::config::Secret(b64(p)));
        }
    };

    let server = start_server(&db, with([1; 32], None)).await;
    let ada = Client::register(&server.url(), "Ada", "ada@example.com").await;
    save(&ada, &base, KEY).await;
    server.shutdown().await;

    // Started with another master key and no previous one.
    let server = start_server(&db, with([2; 32], None)).await;
    let ada = Client::login(&server.url(), "ada@example.com").await;
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::CONFLICT, "{v}");
    assert!(v["error"]["message"]
        .as_str()
        .unwrap()
        .contains("save it again"));
    assert!(!v.to_string().contains(KEY));
    // Metadata is still listed, so the user knows what to re-enter.
    assert_eq!(
        ada.ok_get("/api/ai/keys").await.as_array().unwrap().len(),
        1
    );
    server.shutdown().await;

    // Rotation: new key with the old one as previous re-seals at startup …
    let server = start_server(&db, with([2; 32], Some([1; 32]))).await;
    server.shutdown().await;
    // … after which the old key is no longer needed.
    let server = start_server(&db, with([2; 32], None)).await;
    let ada = Client::login(&server.url(), "ada@example.com").await;
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "custom"})))
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    server.shutdown().await;

    // A malformed master key refuses to start rather than run without one.
    let mut cfg = gc_server::Config::for_tests(&db);
    cfg.ai_master_key = Some(gc_server::config::Secret("too-short".into()));
    assert!(gc_server::start(cfg).await.is_err());
}

#[tokio::test]
async fn bad_input_is_rejected_without_echo() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    for (body, what) in [
        (
            json!({"provider": "openai", "base_url": "https://api.openai.com/v1", "model": "m", "api_key": "sk has spaces 123"}),
            "spaces",
        ),
        (
            json!({"provider": "../x", "base_url": "https://api.openai.com/v1", "model": "m", "api_key": "sk-123"}),
            "provider",
        ),
        (
            json!({"provider": "openai", "base_url": "http://example.com", "model": "m", "api_key": "sk-123"}),
            "http",
        ),
        (
            json!({"provider": "openai", "base_url": "https://api.openai.com/v1", "model": "", "api_key": "sk-123"}),
            "model",
        ),
    ] {
        let (st, v) = ada.put("/api/ai/keys", body).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{what}: {v}");
        assert!(!v.to_string().contains("sk has spaces"), "{v}");
    }
    let anon = Client::anonymous(&s.url);
    let r = anon
        .get(format!("{}/api/ai/keys", s.url))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn openrouter_keys_are_sealed_used_and_governed_like_any_provider() {
    let (base, seen) = mock_host().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let org = ada.first_org().await;

    // Saved under its own family; the answer is metadata only.
    let saved = ada
        .ok_put(
            "/api/ai/keys",
            json!({"provider": "openrouter", "base_url": base, "model": "anthropic/claude-sonnet-5.5", "api_key": KEY}),
        )
        .await;
    assert_eq!(saved["provider"], "openrouter");
    assert_eq!(saved["model"], "anthropic/claude-sonnet-5.5");
    assert!(!saved.to_string().contains(KEY), "{saved}");
    assert!(!contains(&db_bytes(&s.db_path()), KEY));

    // A chat naming the provider carries the saved key as a bearer token; a
    // vendor/model id goes through as it is.
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            chat_body(json!({"provider": "openrouter", "model": "anthropic/claude-sonnet-5.5"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(!v.to_string().contains(KEY));
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.0, "/v1/chat/completions");
    assert_eq!(last.1.as_deref(), Some(format!("Bearer {KEY}").as_str()));

    // Only to the origin it was saved with.
    let before = seen.lock().unwrap().len();
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            chat_body(
                json!({"provider": "openrouter", "base_url": "https://openrouter.ai/api/v1"}),
            ),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(seen.lock().unwrap().len(), before, "nothing went upstream");

    // An org allowlist that names openrouter.ai lets keys for it be saved,
    // and refuses every other host, this loopback one included.
    ada.ok_put(
        &format!("/api/orgs/{org}/ai-policy"),
        json!({"byok_enabled": true, "allowed_hosts": ["openrouter.ai"]}),
    )
    .await;
    let (st, v) = ada
        .post("/api/ai/chat", chat_body(json!({"provider": "openrouter"})))
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{v}");
    assert!(v.to_string().contains("does not allow"), "{v}");
    let (st, v) = ada
        .put(
            "/api/ai/keys",
            json!({"provider": "openai", "base_url": "https://api.openai.com/v1", "model": "m", "api_key": OTHER}),
        )
        .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{v}");
    let replaced = ada
        .ok_put(
            "/api/ai/keys",
            json!({"provider": "openrouter", "base_url": "https://openrouter.ai/api/v1", "model": "openai/gpt-5.5", "api_key": OTHER}),
        )
        .await;
    assert_eq!(replaced["base_url"], "https://openrouter.ai/api/v1");
    assert_eq!(replaced["last4"], "fREQ");
    assert_eq!(seen.lock().unwrap().len(), before, "saving calls no host");
    // One key per provider and label: the OpenRouter one was replaced.
    let list = ada.ok_get("/api/ai/keys").await;
    assert_eq!(list.as_array().unwrap().len(), 1, "{list}");
}

#[tokio::test]
async fn anthropic_saved_key_sends_workspace_id_on_test_and_chat() {
    use axum::http::{HeaderMap, StatusCode as S};
    use axum::routing::{get, post};
    use axum::{Json, Router};

    type SeenAnthropic = Arc<Mutex<Vec<(String, Option<String>, Option<String>)>>>;
    let seen: SeenAnthropic = Arc::default();
    let ws_of = |h: &HeaderMap| {
        h.get("anthropic-workspace-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let key_of = |h: &HeaderMap| {
        h.get("x-api-key")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let app = Router::new()
        .route(
            "/v1/models",
            get({
                let seen = seen.clone();
                move |h: HeaderMap| {
                    let seen = seen.clone();
                    async move {
                        let ws = ws_of(&h);
                        seen.lock()
                            .unwrap()
                            .push(("/v1/models".into(), key_of(&h), ws.clone()));
                        if ws.as_deref() == Some("wrkspc_01AbC") {
                            (S::OK, Json(json!({"data": []})))
                        } else {
                            (
                                S::BAD_REQUEST,
                                Json(json!({"error": {"message": "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header"}})),
                            )
                        }
                    }
                }
            }),
        )
        .route(
            "/v1/messages",
            post({
                let seen = seen.clone();
                move |h: HeaderMap| {
                    let seen = seen.clone();
                    async move {
                        let ws = ws_of(&h);
                        seen.lock()
                            .unwrap()
                            .push(("/v1/messages".into(), key_of(&h), ws.clone()));
                        if ws.as_deref() == Some("wrkspc_01AbC") {
                            (
                                S::OK,
                                Json(json!({
                                    "id": "msg_1",
                                    "type": "message",
                                    "role": "assistant",
                                    "content": [{"type": "text", "text": "OK"}],
                                    "stop_reason": "end_turn",
                                    "usage": {"input_tokens": 5, "output_tokens": 2}
                                })),
                            )
                        } else {
                            (
                                S::BAD_REQUEST,
                                Json(json!({"error": {"message": "missing anthropic-workspace-id"}})),
                            )
                        }
                    }
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let base = format!("http://{addr}/v1");

    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada-ws@example.com").await;

    // 1. Save an Anthropic key without workspace_id -> test fails with workspace error.
    let saved = ada
        .ok_put(
            "/api/ai/keys",
            json!({"provider": "anthropic", "base_url": base, "model": "claude-sonnet-5-5", "api_key": KEY}),
        )
        .await;
    let id = saved["id"].as_str().unwrap().to_string();
    assert!(saved.get("workspace_id").is_none());

    let res = ada
        .ok_post(&format!("/api/ai/keys/{id}/test"), json!({}))
        .await;
    assert_eq!(res["ok"], false, "{res}");
    assert!(res["message"]
        .as_str()
        .unwrap()
        .contains("anthropic-workspace-id"));

    // 2. Testing with an inline workspace_id override works immediately.
    let res = ada
        .ok_post(
            &format!("/api/ai/keys/{id}/test"),
            json!({"workspace_id": "wrkspc_01AbC"}),
        )
        .await;
    assert_eq!(res["ok"], true, "{res}");

    // 3. PATCH updates workspace_id on the saved key without re-sending the secret.
    let (st, _) = ada
        .patch(
            &format!("/api/ai/keys/{id}"),
            json!({"workspace_id": "bad workspace\r\n"}),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, patched) = ada
        .patch(
            &format!("/api/ai/keys/{id}"),
            json!({"workspace_id": " wrkspc_01AbC "}),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{patched}");
    assert_eq!(patched["workspace_id"], "wrkspc_01AbC");

    // 4. Subsequent test and chat (from any device, without passing workspace_id) send the header.
    let res = ada
        .ok_post(&format!("/api/ai/keys/{id}/test"), json!({}))
        .await;
    assert_eq!(res["ok"], true, "{res}");

    let (st, chat) = ada
        .post(
            "/api/ai/chat",
            chat_body(json!({"provider": "anthropic", "dialect": "anthropic", "model": "claude-sonnet-5-5"})),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{chat}");

    // 5. Clearing workspace_id removes it from metadata.
    let (st, cleared) = ada
        .patch(&format!("/api/ai/keys/{id}"), json!({"workspace_id": null}))
        .await;
    assert_eq!(st, StatusCode::OK, "{cleared}");
    assert!(cleared.get("workspace_id").is_none());

    let log = seen.lock().unwrap();
    assert_eq!(log.last().unwrap().0, "/v1/messages");
    assert_eq!(log.last().unwrap().1.as_deref(), Some(KEY));
    assert_eq!(log.last().unwrap().2.as_deref(), Some("wrkspc_01AbC"));
}
