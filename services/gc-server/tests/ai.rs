//! Chat proxy: auth, URL checks, and forwarding to an OpenAI-compatible host.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};

#[tokio::test]
async fn chat_requires_sign_in() {
    let s = TestServer::start().await;
    let r = Client::anonymous(&s.url)
        .post(format!("{}/api/ai/chat", s.url))
        .json(&json!({
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-test",
            "model": "deepseek-chat",
            "messages": [{"role": "user", "content": "hi"}]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn chat_rejects_http_to_the_public_internet() {
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            json!({
                "base_url": "http://example.com",
                "api_key": "sk-test",
                "model": "deepseek-chat",
                "messages": [{"role": "user", "content": "hi"}]
            }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(v["error"]["message"]
        .as_str()
        .unwrap_or("")
        .contains("http"));
}

#[tokio::test]
async fn chat_refuses_private_hosts_by_default() {
    // The production default: a shared server must not proxy into its own network.
    let (base, _rx) = mock_llm().await;
    let s = TestServer::start_with(|c| c.ai_allow_private_hosts = false).await;
    let ada = s.register("Ada", "ada@example.com").await;
    for target in [
        base.clone(),
        base.replace("127.0.0.1", "localhost"),
        "https://169.254.169.254/latest/meta-data".to_string(),
    ] {
        let (st, v) = ada
            .post(
                "/api/ai/chat",
                json!({
                    "base_url": target,
                    "api_key": "sk-test",
                    "model": "deepseek-chat",
                    "messages": [{"role": "user", "content": "hi"}]
                }),
            )
            .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{target}: {v}");
    }
}

#[tokio::test]
async fn chat_forwards_to_an_openai_compatible_host() {
    let (base, rx) = mock_llm().await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            json!({
                "base_url": base,
                "api_key": "sk-test",
                "model": "deepseek-chat",
                "messages": [{"role": "user", "content": "create a cube"}],
                "tools": [{"type": "function", "function": {"name": "create_box"}}],
                "temperature": 0.2
            }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(
        v["choices"][0]["message"]["content"],
        "Created a 20 mm cube."
    );
    let (auth, body) = rx.await.expect("mock saw the request");
    assert_eq!(auth.as_deref(), Some("Bearer sk-test"));
    assert_eq!(body["model"], "deepseek-chat");
    assert_eq!(body["tool_choice"], "auto");
}

async fn mock_llm() -> (
    String,
    tokio::sync::oneshot::Receiver<(Option<String>, Value)>,
) {
    use axum::{extract::Json, http::HeaderMap, routing::post, Router};
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let app = Router::new().route(
        "/v1/chat/completions",
        post({
            let tx = tx.clone();
            move |headers: HeaderMap, Json(body): Json<Value>| {
                let tx = tx.clone();
                async move {
                    let auth = headers
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_string);
                    if let Some(t) = tx.lock().unwrap().take() {
                        let _ = t.send((auth, body));
                    }
                    Json(json!({
                        "id": "chatcmpl-test",
                        "choices": [{
                            "index": 0,
                            "message": { "role": "assistant", "content": "Created a 20 mm cube." },
                            "finish_reason": "stop"
                        }]
                    }))
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{addr}/v1"), rx)
}

// ---------------------------------------------------------------- streaming and the native Anthropic dialect

type Seen = std::sync::Arc<std::sync::Mutex<Vec<(axum::http::HeaderMap, Value)>>>;

/// A model host on `path` that records each request and answers with
/// `respond(request number, body)`.
async fn mock_host(
    path: &'static str,
    respond: impl Fn(usize, &Value) -> axum::response::Response + Send + Sync + 'static,
) -> (String, Seen) {
    use axum::{extract::Json, http::HeaderMap, routing::post, Router};
    let seen: Seen = Default::default();
    let respond = std::sync::Arc::new(respond);
    let app = Router::new().route(
        path,
        post({
            let seen = seen.clone();
            move |headers: HeaderMap, Json(body): Json<Value>| {
                let (seen, respond) = (seen.clone(), respond.clone());
                async move {
                    let n = {
                        let mut s = seen.lock().unwrap();
                        s.push((headers, body.clone()));
                        s.len() - 1
                    };
                    respond(n, &body)
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (format!("http://{addr}/v1"), seen)
}

fn sse_body(events: &[Value]) -> axum::response::Response {
    use axum::response::IntoResponse;
    let mut text = String::new();
    for e in events {
        let name = e["type"].as_str().unwrap_or("message");
        text.push_str(&format!("event: {name}\ndata: {e}\n\n"));
    }
    ([("content-type", "text/event-stream")], text).into_response()
}

fn json_body(status: u16, v: Value) -> axum::response::Response {
    use axum::response::IntoResponse;
    (
        axum::http::StatusCode::from_u16(status).unwrap(),
        axum::Json(v),
    )
        .into_response()
}

/// POST /api/ai/chat and read the raw answer.
async fn chat_raw(c: &Client, body: Value) -> (StatusCode, String, String) {
    let r = c
        .http
        .post(format!("{}/api/ai/chat", c.base))
        .json(&body)
        .send()
        .await
        .unwrap();
    let status = r.status();
    let ty = r
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    (status, ty, r.text().await.unwrap())
}

/// The `data:` payloads of an SSE body, parsed (`[DONE]` as a string).
fn sse_data(text: &str) -> Vec<Value> {
    text.split("\n\n")
        .filter_map(|e| e.lines().find_map(|l| l.strip_prefix("data: ")))
        .map(|d| serde_json::from_str(d).unwrap_or(Value::String(d.to_string())))
        .collect()
}

#[tokio::test]
async fn chat_streams_an_openai_compatible_answer_through() {
    let (base, seen) = mock_host("/v1/chat/completions", |_, _| {
        use axum::response::IntoResponse;
        let chunks = [
            json!({ "choices": [{ "index": 0, "delta": { "content": "Hel" } }] }),
            json!({ "choices": [{ "index": 0, "delta": { "content": "lo" } }] }),
        ];
        let mut text: String = chunks.iter().map(|c| format!("data: {c}\n\n")).collect();
        text.push_str("data: [DONE]\n\n");
        ([("content-type", "text/event-stream")], text).into_response()
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, ty, text) = chat_raw(
        &ada,
        json!({
            "base_url": base, "api_key": "sk-test", "model": "deepseek-chat", "stream": true,
            "messages": [
                { "role": "user", "content": "hi" },
                { "role": "assistant", "content": "earlier", "anthropic_content": [{ "type": "text", "text": "earlier" }] },
                { "role": "user", "content": "again" }
            ]
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{text}");
    assert!(ty.starts_with("text/event-stream"), "{ty}");
    let data = sse_data(&text);
    assert_eq!(data[0]["choices"][0]["delta"]["content"], "Hel");
    assert_eq!(data[1]["choices"][0]["delta"]["content"], "lo");
    assert_eq!(data[2], "[DONE]");
    let (_, body) = seen.lock().unwrap()[0].clone();
    assert_eq!(body["stream"], true);
    // The native content stays out of OpenAI-compatible requests.
    assert!(body["messages"][1].get("anthropic_content").is_none());
}

#[tokio::test]
async fn chat_stream_errors_arrive_before_the_stream() {
    let (base, _) = mock_host("/v1/chat/completions", |_, _| {
        json_body(
            401,
            json!({ "error": { "message": "Incorrect API key provided" } }),
        )
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            json!({ "base_url": base, "api_key": "sk-bad", "model": "m", "stream": true, "messages": [{ "role": "user", "content": "hi" }] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert_eq!(v["error"]["message"], "Incorrect API key provided");
}

fn tool_answer() -> Value {
    json!({
        "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
        "stop_reason": "tool_use", "stop_details": null,
        "content": [
            { "type": "thinking", "thinking": "", "signature": "sig-1" },
            { "type": "text", "text": "Adding a cube." },
            { "type": "tool_use", "id": "toolu_1", "name": "create_box", "input": { "size": 20 } }
        ],
        "usage": { "input_tokens": 12, "cache_read_input_tokens": 3000, "cache_creation_input_tokens": 0, "output_tokens": 30 }
    })
}

#[tokio::test]
async fn chat_speaks_the_native_anthropic_dialect() {
    let (base, seen) = mock_host("/v1/messages", |_, _| json_body(200, tool_answer())).await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let tools = json!([{ "type": "function", "function": { "name": "create_box", "description": "A box.", "parameters": { "type": "object", "properties": { "size": { "type": "number" } }, "additionalProperties": false } } }]);
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            json!({
                "base_url": base, "api_key": "sk-ant-test", "model": "claude-opus-5-5", "dialect": "anthropic",
                "effort": "high", "temperature": 0.2, "tools": tools,
                "messages": [
                    { "role": "system", "content": "You are GraphiCAD's assistant." },
                    { "role": "user", "content": "create a cube" }
                ]
            }),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let m = &v["choices"][0]["message"];
    assert_eq!(m["content"], "Adding a cube.");
    assert_eq!(m["tool_calls"][0]["id"], "toolu_1");
    assert_eq!(m["tool_calls"][0]["function"]["arguments"], "{\"size\":20}");
    assert_eq!(m["anthropic_content"], tool_answer()["content"]);
    assert_eq!(v["choices"][0]["finish_reason"], "tool_calls");
    assert_eq!(v["usage"]["cache_read_input_tokens"], 3000);

    let (headers, body) = seen.lock().unwrap()[0].clone();
    assert_eq!(headers["x-api-key"], "sk-ant-test");
    assert!(headers.get("authorization").is_none());
    assert_eq!(headers["anthropic-version"], "2026-10-21");
    assert_eq!(headers["anthropic-beta"], "server-side-fallback-2026-07-01");
    assert_eq!(body["fallbacks"], "default");
    assert_eq!(body["system"], "You are GraphiCAD's assistant.");
    assert_eq!(body["cache_control"], json!({ "type": "ephemeral" }));
    assert_eq!(body["output_config"], json!({ "effort": "high" }));
    assert_eq!(body["max_tokens"], 16000);
    assert!(body.get("temperature").is_none(), "no sampling parameters");
    assert_eq!(body["tools"][0]["name"], "create_box");
    assert_eq!(
        body["tools"][0]["input_schema"]["additionalProperties"],
        false
    );
    assert_eq!(
        body["messages"],
        json!([{ "role": "user", "content": [{ "type": "text", "text": "create a cube" }] }])
    );
}

#[tokio::test]
async fn a_workspace_id_travels_as_the_anthropic_workspace_header() {
    let (base, seen) = mock_host("/v1/messages", |_, _| json_body(200, tool_answer())).await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let ask = |ws: Option<&str>| {
        let mut b = json!({
            "base_url": base, "api_key": "sk-ant-test", "model": "claude-opus-5-5", "dialect": "anthropic",
            "messages": [{ "role": "user", "content": "hi" }]
        });
        if let Some(ws) = ws {
            b["workspace_id"] = json!(ws);
        }
        b
    };

    let (st, v) = ada
        .post("/api/ai/chat", ask(Some(" wrkspc_01AbC-9 ")))
        .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, v) = ada.post("/api/ai/chat", ask(None)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let seen = seen.lock().unwrap().clone();
    assert_eq!(
        seen[0].0["anthropic-workspace-id"], "wrkspc_01AbC-9",
        "trimmed and forwarded"
    );
    assert!(
        seen[1].0.get("anthropic-workspace-id").is_none(),
        "no ID, no header"
    );

    // A value that cannot be a header is refused before anything is sent.
    let (st, v) = ada
        .post("/api/ai/chat", ask(Some("wrkspc\nx-evil: 1")))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{v}");
    assert!(v["error"]["message"]
        .as_str()
        .unwrap_or("")
        .contains("workspace_id"));
}

#[tokio::test]
async fn native_thinking_is_replayed_and_recovered_when_it_no_longer_matches() {
    // The first request is refused for its replayed thinking; the retry has none.
    let (base, seen) = mock_host("/v1/messages", |n, body| {
        let has_thinking = body["messages"].to_string().contains("\"thinking\"");
        if n == 0 {
            assert!(has_thinking, "thinking is replayed: {body}");
            return json_body(400, json!({ "type": "error", "error": { "type": "invalid_request_error",
                "message": "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation." } }));
        }
        assert!(!has_thinking, "dropped on the retry: {body}");
        json_body(200, json!({ "id": "m2", "model": "claude-sonnet-4-6", "stop_reason": "end_turn",
            "content": [{ "type": "text", "text": "Done." }], "usage": { "input_tokens": 1, "output_tokens": 1 } }))
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let v = ada
        .ok_post(
            "/api/ai/chat",
            json!({
                "base_url": base, "api_key": "k", "model": "claude-sonnet-4-6", "dialect": "anthropic",
                "messages": [
                    { "role": "user", "content": "create a cube" },
                    { "role": "assistant", "content": "Adding a cube.", "tool_calls": [{ "id": "toolu_1", "type": "function", "function": { "name": "create_box", "arguments": "{\"size\":20}" } }],
                      "anthropic_content": tool_answer()["content"] },
                    { "role": "tool", "tool_call_id": "toolu_1", "content": "{\"ok\":true}" }
                ]
            }),
        )
        .await;
    assert_eq!(v["choices"][0]["message"]["content"], "Done.");
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    // Verbatim on the first request: thinking first, then text and the call.
    assert_eq!(
        seen[0].1["messages"][1]["content"],
        tool_answer()["content"]
    );
    assert_eq!(
        seen[0].1["messages"][2]["content"][0]["type"],
        "tool_result"
    );
    // No fallbacks for a model without them.
    assert!(seen[0].1.get("fallbacks").is_none());
    assert!(seen[0].0.get("anthropic-beta").is_none());
}

#[tokio::test]
async fn native_fallbacks_are_dropped_where_they_are_not_accepted() {
    let (base, seen) = mock_host("/v1/messages", |_, body| {
        if body.get("fallbacks").is_some() {
            return json_body(400, json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "fallbacks: Extra inputs are not permitted" } }));
        }
        json_body(200, json!({ "id": "m", "model": "claude-opus-5-5", "stop_reason": "end_turn",
            "content": [{ "type": "text", "text": "Hi." }], "usage": {} }))
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let v = ada
        .ok_post(
            "/api/ai/chat",
            json!({ "base_url": base, "api_key": "k", "model": "claude-opus-5-5", "dialect": "anthropic",
                "messages": [{ "role": "user", "content": "hi" }] }),
        )
        .await;
    assert_eq!(v["choices"][0]["message"]["content"], "Hi.");
    assert_eq!(seen.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn native_answers_stream_as_openai_chunks() {
    let (base, seen) = mock_host("/v1/messages", |_, _| {
        sse_body(&[
            json!({ "type": "message_start", "message": { "id": "m", "model": "claude-opus-5-5", "usage": { "input_tokens": 5 } } }),
            json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "thinking", "thinking": "", "signature": "" } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "signature_delta", "signature": "sig" } }),
            json!({ "type": "content_block_stop", "index": 0 }),
            json!({ "type": "ping" }),
            json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "text", "text": "" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "Cube " } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "done." } }),
            json!({ "type": "content_block_stop", "index": 1 }),
            json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" }, "usage": { "output_tokens": 4 } }),
            json!({ "type": "message_stop" }),
        ])
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, ty, text) = chat_raw(
        &ada,
        json!({ "base_url": base, "api_key": "k", "model": "claude-opus-5-5", "dialect": "anthropic", "stream": true,
            "messages": [{ "role": "user", "content": "hi" }] }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{text}");
    assert!(ty.starts_with("text/event-stream"));
    let data = sse_data(&text);
    let words: String = data
        .iter()
        .filter_map(|c| {
            c.pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
        })
        .collect();
    assert_eq!(words, "Cube done.");
    let last = &data[data.len() - 2];
    assert_eq!(last["choices"][0]["finish_reason"], "stop");
    assert_eq!(
        last["anthropic_content"],
        json!([{ "type": "thinking", "thinking": "", "signature": "sig" }, { "type": "text", "text": "Cube done." }])
    );
    assert_eq!(data.last().unwrap(), "[DONE]");
    let (_, body) = seen.lock().unwrap()[0].clone();
    assert_eq!(body["stream"], true);
    assert_eq!(body["max_tokens"], 64000);
}

#[tokio::test]
async fn a_native_stream_cut_short_ends_with_an_error_event() {
    let (base, _) = mock_host("/v1/messages", |_, _| {
        sse_body(&[
            json!({ "type": "message_start", "message": { "id": "m", "usage": {} } }),
            json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Half" } }),
        ])
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (_, _, text) = chat_raw(
        &ada,
        json!({ "base_url": base, "api_key": "k", "model": "claude-haiku-4-5", "dialect": "anthropic", "stream": true,
            "messages": [{ "role": "user", "content": "hi" }] }),
    )
    .await;
    let data = sse_data(&text);
    let last = data.last().unwrap();
    assert!(
        last["error"]["message"]
            .as_str()
            .unwrap_or("")
            .contains("early"),
        "{text}"
    );
}

fn plain_answer() -> Value {
    json!({ "choices": [{ "index": 0, "message": { "role": "assistant", "content": "Hi." }, "finish_reason": "stop" }] })
}

#[tokio::test]
async fn effort_reaches_an_openai_compatible_host_and_an_unknown_word_does_not() {
    let (base, seen) = mock_host("/v1/chat/completions", |_, _| {
        json_body(200, plain_answer())
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    for effort in ["low", "none", "turbo"] {
        ada.ok_post(
            "/api/ai/chat",
            json!({ "base_url": base, "api_key": "k", "model": "m", "effort": effort,
                "messages": [{ "role": "user", "content": "hi" }] }),
        )
        .await;
    }
    let seen = seen.lock().unwrap();
    let sent: Vec<&Value> = seen.iter().map(|(_, b)| &b["reasoning_effort"]).collect();
    assert_eq!(sent, [&json!("low"), &json!("none"), &Value::Null]);
}

#[tokio::test]
async fn a_host_that_refuses_effort_is_asked_once_more_without_it_and_then_left_alone() {
    let (base, seen) = mock_host("/v1/chat/completions", |_, body| {
        if body.get("reasoning_effort").is_some() {
            return json_body(
                400,
                json!({ "error": { "message": "Unrecognized request argument supplied: reasoning_effort" } }),
            );
        }
        // An old host, too: it takes no stream_options either.
        if body.get("stream_options").is_some() {
            return json_body(400, json!({ "error": { "message": "unknown field stream_options" } }));
        }
        json_body(200, plain_answer())
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let ask = |effort: &str| {
        json!({ "base_url": base, "api_key": "k", "model": "gpt-4o-mini", "stream": true, "effort": effort,
            "messages": [{ "role": "user", "content": "hi" }] })
    };
    let v = ada.ok_post("/api/ai/chat", ask("low")).await;
    assert_eq!(v["choices"][0]["message"]["content"], "Hi.");
    assert_eq!(seen.lock().unwrap().len(), 3, "each refused field once");
    // Remembered: the next step of the request does not pay for it again.
    ada.ok_post("/api/ai/chat", ask("low")).await;
    let after = seen.lock().unwrap();
    assert_eq!(after.len(), 5);
    assert!(after[3].1.get("reasoning_effort").is_none());
}

#[tokio::test]
async fn an_error_about_something_else_is_not_hidden_by_the_effort() {
    let (base, seen) = mock_host("/v1/chat/completions", |_, _| {
        json_body(400, json!({ "error": { "message": "The `reasoning_content` in the thinking mode must be passed back to the API." } }))
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, v) = ada
        .post(
            "/api/ai/chat",
            json!({ "base_url": base, "api_key": "k", "model": "m", "effort": "low",
                "messages": [{ "role": "user", "content": "hi" }] }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_GATEWAY);
    assert!(v["error"]["message"]
        .as_str()
        .unwrap()
        .contains("reasoning_content"));
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn an_older_claude_goes_without_effort_and_none_is_low_there() {
    let (base, seen) = mock_host("/v1/messages", |_, body| {
        if body["model"] == "claude-old" && body.get("output_config").is_some() {
            return json_body(400, json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "This model does not support the effort parameter." } }));
        }
        json_body(200, json!({ "id": "m", "model": "x", "stop_reason": "end_turn",
            "content": [{ "type": "text", "text": "Hi." }], "usage": {} }))
    })
    .await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let ask = |model: &str, effort: &str| {
        json!({ "base_url": base, "api_key": "k", "model": model, "dialect": "anthropic", "effort": effort,
            "messages": [{ "role": "user", "content": "hi" }] })
    };
    for _ in 0..2 {
        let v = ada.ok_post("/api/ai/chat", ask("claude-old", "low")).await;
        assert_eq!(v["choices"][0]["message"]["content"], "Hi.");
    }
    ada.ok_post("/api/ai/chat", ask("claude-new", "none")).await;
    ada.ok_post("/api/ai/chat", ask("claude-new", "turbo"))
        .await;
    let seen = seen.lock().unwrap();
    let sent: Vec<&Value> = seen
        .iter()
        .map(|(_, b)| &b["output_config"]["effort"])
        .collect();
    let low = json!("low");
    // Refused, again without, remembered; then the new one, asked for none; then a word nobody knows.
    assert_eq!(sent, [&low, &Value::Null, &Value::Null, &low, &Value::Null]);
}
