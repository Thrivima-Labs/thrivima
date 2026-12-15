//! R7-H: the hosted MCP endpoint `/api/mcp` (docs/adr/0011-hosted-mcp-endpoint.md).
//!
//! Most tests put a stand-in sidecar behind the gate (`--mcp-upstream`): it
//! does what the real one does with a tool call that changes a document,
//! namely call this server's REST API with the caller's forwarded token, so
//! the tests show the gate's own checks (token, Origin, rate limit, audit)
//! and that REST's permission checks apply unchanged. The last test runs the
//! real TypeScript sidecar when Node and the WASM build are present.

mod common;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode as AxStatus};
use axum::response::IntoResponse;
use axum::routing::post;
use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::path::PathBuf;

const KEY: &str = "test-sidecar-key";

#[derive(Clone)]
struct Fake {
    gc: std::sync::Arc<std::sync::OnceLock<String>>,
}

/// The stand-in sidecar: `tools/call post_op` posts the op as the caller; anything else is echoed.
async fn fake_mcp(
    State(f): State<Fake>,
    uri: axum::http::Uri,
    headers: HeaderMap,
    body: Bytes,
) -> axum::response::Response {
    if headers.get("x-gc-mcp-key").and_then(|v| v.to_str().ok()) != Some(KEY) {
        return (AxStatus::FORBIDDEN, "no key").into_response();
    }
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let msg: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let id = msg["id"].clone();
    let result = if msg["method"] == "tools/call" && msg["params"]["name"] == "post_op" {
        let a = &msg["params"]["arguments"];
        let gc = f.gc.get().expect("gc url").clone();
        let r = reqwest::Client::new()
            .post(format!(
                "{gc}/api/documents/{}/branches/main/ops",
                a["document_id"].as_str().unwrap()
            ))
            .header("authorization", &auth)
            .json(&json!({ "op": a["op"] }))
            .send()
            .await
            .expect("rest");
        json!({ "rest_status": r.status().as_u16() })
    } else {
        json!({ "method": msg["method"], "authorization": auth, "session": headers.get("mcp-session-id").and_then(|v| v.to_str().ok()), "query": uri.query() })
    };
    (
        [
            ("content-type", "text/event-stream"),
            ("mcp-session-id", "fake-session"),
        ],
        format!(
            "event: message\ndata: {}\n\n",
            json!({ "jsonrpc": "2.0", "id": id, "result": result })
        ),
    )
        .into_response()
}

async fn start_fake() -> (String, Fake) {
    let f = Fake {
        gc: Default::default(),
    };
    let app = axum::Router::new()
        .route("/mcp", post(fake_mcp))
        .with_state(f.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await });
    (url, f)
}

/// A server whose `/api/mcp` goes to the stand-in sidecar.
async fn gated(tweak: impl FnOnce(&mut gc_server::Config)) -> TestServer {
    let (up, fake) = start_fake().await;
    let s = TestServer::start_with(|c| {
        c.mcp_upstream = Some(up);
        c.mcp_key = Some(KEY.into());
        c.allowed_origins = vec!["http://app.example".into()];
        tweak(c);
    })
    .await;
    let _ = fake.gc.set(s.url.clone());
    s
}

async fn pat(c: &Client, name: &str) -> (String, String) {
    let v = c.ok_post("/api/auth/tokens", json!({ "name": name })).await;
    (
        v["secret"].as_str().unwrap().to_string(),
        v["token"]["id"].as_str().unwrap().to_string(),
    )
}

fn rpc(method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })
}

async fn mcp(
    base: &str,
    auth: Option<&str>,
    extra: &[(&str, &str)],
    body: Value,
) -> (StatusCode, HeaderMap, String) {
    let mut rb = reqwest::Client::new()
        .post(format!("{base}/api/mcp"))
        .header("accept", "application/json, text/event-stream")
        .json(&body);
    if let Some(a) = auth {
        rb = rb.header("authorization", a);
    }
    for (k, v) in extra {
        rb = rb.header(*k, *v);
    }
    let r = rb.send().await.expect("request");
    let (s, h) = (r.status(), r.headers().clone());
    (s, h, r.text().await.unwrap_or_default())
}

/// The JSON-RPC message in an SSE body (or a plain JSON body).
fn message(body: &str) -> Value {
    body.lines()
        .find_map(|l| l.strip_prefix("data: "))
        .map(|d| serde_json::from_str(d).expect("json"))
        .unwrap_or_else(|| serde_json::from_str(body).unwrap_or(Value::Null))
}

fn challenge(h: &HeaderMap) -> String {
    h.get("www-authenticate")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

#[tokio::test]
async fn auth_matrix_no_bad_revoked_expired_session_and_cookie_tokens() {
    let s = gated(|_| {}).await;
    let alice = s.register("Alice", "alice@example.com").await;
    let list = rpc("tools/list", json!({}));

    // No token: 401 with a Bearer challenge.
    let (st, h, _) = mcp(&s.url, None, &[], list.clone()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(challenge(&h), "Bearer realm=\"graphicad\"");

    // A token nobody issued.
    let (st, h, _) = mcp(&s.url, Some("Bearer gcp_0000"), &[], list.clone()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert!(challenge(&h).contains("error=\"invalid_token\""), "{h:?}");

    // A good token goes through, as its user.
    let (token, token_id) = pat(&alice, "mcp").await;
    let bearer = format!("Bearer {token}");
    let (st, h, body) = mcp(&s.url, Some(&bearer), &[], list.clone()).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_eq!(h.get("mcp-session-id").unwrap(), "fake-session");
    assert_eq!(h.get("content-type").unwrap(), "text/event-stream");
    assert_eq!(message(&body)["result"]["authorization"], bearer);

    // Revoked: 401 at once.
    let (st, _) = alice.delete(&format!("/api/auth/tokens/{token_id}")).await;
    assert!(st.is_success());
    let (st, h, _) = mcp(&s.url, Some(&bearer), &[], list.clone()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert!(challenge(&h).contains("invalid_token"));

    // Expired.
    let (expiring, expiring_id) = pat(&alice, "short").await;
    let db = rusqlite::Connection::open(s.db_path()).unwrap();
    db.execute(
        "UPDATE tokens SET expires_at = 1 WHERE id = ?1",
        [&expiring_id],
    )
    .unwrap();
    let (st, _, _) = mcp(
        &s.url,
        Some(&format!("Bearer {expiring}")),
        &[],
        list.clone(),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // A login session token is not a personal access token.
    let (st, h, _) = mcp(
        &s.url,
        Some(&format!("Bearer {}", alice.token)),
        &[],
        list.clone(),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert!(challenge(&h).contains("personal access tokens"));

    // The session cookie alone is not enough either (no ambient authority for cross-site pages).
    let r = alice
        .http
        .post(format!("{}/api/mcp", s.url))
        .json(&list)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn calls_run_as_the_token_user_viewer_cannot_write_stranger_cannot_see() {
    let s = gated(|_| {}).await;
    let alice = s.register("Alice", "alice@example.com").await;
    let bob = s.register("Bob", "bob@example.com").await;
    let carol = s.register("Carol", "carol@example.com").await;
    let org = alice.first_org().await;
    let (_, doc) = alice.new_doc(&org, "part_studio").await;
    alice.share(&doc, "bob@example.com", "viewer").await;
    let tab = tab_of(&alice.head(&doc, "main").await["doc"], "part_studio");

    let call = |op: Value| {
        rpc(
            "tools/call",
            json!({ "name": "post_op", "arguments": { "document_id": doc, "op": op } }),
        )
    };
    let rest_status = |body: &str| message(body)["result"]["rest_status"].as_u64().unwrap();

    let (a, _) = pat(&alice, "a").await;
    let (_, _, body) = mcp(
        &s.url,
        Some(&format!("Bearer {a}")),
        &[],
        call(add_feature(&tab, "f1", "Extrude 1")),
    )
    .await;
    assert_eq!(rest_status(&body), 200, "the editor's change is saved");

    let (b, _) = pat(&bob, "b").await;
    let (_, _, body) = mcp(
        &s.url,
        Some(&format!("Bearer {b}")),
        &[],
        call(add_feature(&tab, "f2", "Extrude 2")),
    )
    .await;
    assert_eq!(
        rest_status(&body),
        403,
        "a viewer cannot change the document"
    );

    let (c, _) = pat(&carol, "c").await;
    let (_, _, body) = mcp(
        &s.url,
        Some(&format!("Bearer {c}")),
        &[],
        call(add_feature(&tab, "f3", "Extrude 3")),
    )
    .await;
    assert_eq!(
        rest_status(&body),
        404,
        "someone without access cannot even see it"
    );

    let head = alice.head(&doc, "main").await;
    let features = head["doc"]["tabs"][&tab]["kind"]["features"]
        .as_object()
        .unwrap();
    assert!(
        features.contains_key("f1") && !features.contains_key("f2") && !features.contains_key("f3")
    );

    // Every tool call is audited with its user and tool; the document's org gets it when the caller can see it.
    let db = rusqlite::Connection::open(s.db_path()).unwrap();
    let rows: Vec<(String, Option<String>, String, Option<String>)> = db
        .prepare("SELECT actor_id, org_id, details, target_id FROM audit_log WHERE action = 'mcp.tool_call' ORDER BY id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].0, alice.id);
    assert_eq!(rows[0].1.as_deref(), Some(org.as_str()));
    assert_eq!(rows[1].0, bob.id);
    assert_eq!(rows[2].0, carol.id);
    assert_eq!(rows[2].1, None, "no org leaks to someone without access");
    for r in &rows {
        assert_eq!(
            serde_json::from_str::<Value>(&r.2).unwrap()["tool"],
            "post_op"
        );
        assert_eq!(r.3.as_deref(), Some(doc.as_str()));
    }
}

#[tokio::test]
async fn the_tools_choice_reaches_the_sidecar_and_nothing_else_of_the_query_does() {
    let s = gated(|_| {}).await;
    let alice = s.register("Alice", "alice@example.com").await;
    let (token, _) = pat(&alice, "mcp").await;
    let ask = |query: &'static str| {
        let (url, token) = (s.url.clone(), token.clone());
        async move {
            let r = reqwest::Client::new()
                .post(format!("{url}/api/mcp{query}"))
                .header("accept", "application/json, text/event-stream")
                .header("authorization", format!("Bearer {token}"))
                .json(&rpc("tools/list", json!({})))
                .send()
                .await
                .expect("request");
            assert_eq!(r.status(), StatusCode::OK);
            message(&r.text().await.unwrap())["result"]["query"].clone()
        }
    };
    assert_eq!(ask("").await, Value::Null);
    assert_eq!(ask("?tools=everyday").await, "tools=everyday");
    assert_eq!(ask("?x=1&tools=all&y=2").await, "tools=all");
    // An older spelling is passed on as the one the sidecar documents; anything else is dropped.
    assert_eq!(ask("?tools=core").await, "tools=everyday");
    assert_eq!(ask("?tools=..%2Fadmin").await, Value::Null);
    assert_eq!(ask("?debug=1").await, Value::Null);
}

#[tokio::test]
async fn origin_check_rate_limit_and_off_switch() {
    let s = gated(|c| c.mcp_rate_per_min = 3).await;
    let alice = s.register("Alice", "alice@example.com").await;
    let (t, _) = pat(&alice, "a").await;
    let bearer = format!("Bearer {t}");
    let list = rpc("tools/list", json!({}));

    // A page on another site (DNS rebinding) is refused; the app's own origin is fine.
    let (st, _, _) = mcp(
        &s.url,
        Some(&bearer),
        &[("origin", "http://evil.example")],
        list.clone(),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _, _) = mcp(
        &s.url,
        Some(&bearer),
        &[("origin", "http://app.example")],
        list.clone(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = mcp(&s.url, Some(&bearer), &[], list.clone()).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = mcp(&s.url, Some(&bearer), &[], list.clone()).await;
    assert_eq!(st, StatusCode::OK);
    // Three a minute, as configured: the fourth waits.
    let (st, h, _) = mcp(&s.url, Some(&bearer), &[], list.clone()).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    assert!(h.get("retry-after").is_some());

    let off = gated(|c| c.disable_mcp = true).await;
    let bob = off.register("Bob", "bob@example.com").await;
    let (t, _) = pat(&bob, "b").await;
    let (st, _, body) = mcp(&off.url, Some(&format!("Bearer {t}")), &[], list).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{body}");
    assert_eq!(off.ok_get_health().await["mcp"], false);
}

trait Health {
    async fn ok_get_health(&self) -> Value;
}
impl Health for TestServer {
    async fn ok_get_health(&self) -> Value {
        reqwest::get(format!("{}/api/health", self.url))
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    }
}

/// The real sidecar: gc-server starts `graphicad-mcp --http` from the repository and proxies to it.
#[tokio::test]
async fn real_sidecar_serves_the_tools_and_enforces_viewer_access() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = root.join("packages/mcp/bin/graphicad-mcp.mjs");
    let wasm = root.join("packages/wasm/pkg/gc_wasm_bg.wasm");
    let deps = root.join("packages/mcp/node_modules/@modelcontextprotocol/sdk");
    let node_ok = std::process::Command::new("node")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success());
    if !(node_ok && wasm.is_file() && deps.is_dir()) {
        eprintln!("skipped: needs node, `pnpm install` and `node tools/build-wasm.mjs` (packages/wasm/pkg)");
        return;
    }
    let s = TestServer::start_with(|c| c.mcp_script = Some(script)).await;
    let alice = s.register("Alice", "alice@example.com").await;
    let bob = s.register("Bob", "bob@example.com").await;
    let org = alice.first_org().await;
    let (_, doc) = alice.new_doc(&org, "part_studio").await;
    alice.share(&doc, "bob@example.com", "viewer").await;
    let (b, _) = pat(&bob, "b").await;
    let bearer = format!("Bearer {b}");

    let (st, h, body) = mcp(
        &s.url,
        Some(&bearer),
        &[],
        rpc(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "cargo-test", "version": "1" } }),
        ),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{body}");
    let sid = h
        .get("mcp-session-id")
        .expect("session id")
        .to_str()
        .unwrap()
        .to_string();
    assert_eq!(message(&body)["result"]["serverInfo"]["name"], "graphicad");
    let session = [
        ("mcp-session-id", sid.as_str()),
        ("mcp-protocol-version", "2025-06-18"),
    ];
    let (st, _, _) = mcp(
        &s.url,
        Some(&bearer),
        &session,
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    )
    .await;
    assert_eq!(st, StatusCode::ACCEPTED);

    let (_, _, body) = mcp(
        &s.url,
        Some(&bearer),
        &session,
        rpc("tools/list", json!({})),
    )
    .await;
    let tools = message(&body)["result"]["tools"].as_array().unwrap().len();
    let listed = std::process::Command::new("node")
        .arg(root.join("packages/mcp/bin/graphicad-mcp.mjs"))
        .arg("--list-tools")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&listed.stdout);
    let stdio_count: usize = stdout
        .lines()
        .rev()
        .find_map(|l| l.strip_suffix(" tools").and_then(|n| n.trim().parse().ok()))
        .expect("tool count");
    assert_eq!(
        tools, stdio_count,
        "the hosted endpoint serves the stdio server's tools"
    );

    // Bob is a viewer: the tool refuses before anything is posted, and nothing changes.
    let (_, _, body) = mcp(
        &s.url,
        Some(&bearer),
        &session,
        rpc(
            "tools/call",
            json!({ "name": "set_variable", "arguments": { "document_id": doc, "name": "w", "value": "10 mm" } }),
        ),
    )
    .await;
    let res = &message(&body)["result"];
    assert_eq!(res["isError"], true, "{body}");
    assert!(
        res["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("viewer"),
        "{body}"
    );

    // The session belongs to Bob's token: Alice's token cannot use it.
    let (a, _) = pat(&alice, "a").await;
    let (st, _, _) = mcp(
        &s.url,
        Some(&format!("Bearer {a}")),
        &session,
        rpc("tools/list", json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let r = reqwest::Client::new()
        .delete(format!("{}/api/mcp", s.url))
        .header("authorization", &bearer)
        .header("mcp-session-id", &sid)
        .send()
        .await
        .unwrap();
    assert!(r.status().is_success());
    s.server.shutdown().await;
}
