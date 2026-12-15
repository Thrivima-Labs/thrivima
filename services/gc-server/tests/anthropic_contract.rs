//! Contract test of the native Anthropic adapter (`api/ai_anthropic.rs`)
//! against fixtures in `tests/fixtures/anthropic/`, written in the Messages
//! API's wire format (anthropic-version 2026-10-21):
//!
//! - `tool_loop.request.json`: what the app posts to `/api/ai/chat` for the
//!   second turn of a tool loop (replayed thinking, a tool result, two tools).
//! - `tool_loop.upstream.json`: the exact Messages API request that must
//!   leave the server for it (headers and the whole body).
//! - `tool_loop.stream.sse`: the event stream the host answers with
//!   (thinking with a signature, pings, text with a multi-byte character,
//!   a tool call whose JSON arrives in fragments), served in 5-byte pieces
//!   so every event, line and UTF-8 boundary is split somewhere.
//! - `overloaded.stream.sse`: a stream that ends in an `error` event.
//!
//! With `ANTHROPIC_API_KEY` set, `live_round_trip` also sends one short
//! request to api.anthropic.com through the same path (the key is never
//! printed).

mod common;

use axum::body::Body;
use axum::extract::Json;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::routing::post;
use axum::Router;
use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/anthropic");

fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{name}")).unwrap_or_else(|e| panic!("{name}: {e}"))
}

type Seen = Arc<Mutex<Vec<(HeaderMap, Value)>>>;

/// A Messages API host that records the request and streams `sse` back in
/// `piece`-byte chunks.
async fn host(sse: String, piece: usize) -> (String, Seen) {
    let seen: Seen = Default::default();
    let s2 = seen.clone();
    let app = Router::new().route(
        "/v1/messages",
        post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let (seen, sse) = (s2.clone(), sse.clone());
            async move {
                seen.lock().unwrap().push((headers, body));
                let chunks: Vec<Result<Vec<u8>, std::io::Error>> = sse
                    .into_bytes()
                    .chunks(piece)
                    .map(|c| Ok(c.to_vec()))
                    .collect();
                (
                    [("content-type", "text/event-stream; charset=utf-8")],
                    Body::from_stream(futures_util::stream::iter(chunks)),
                )
                    .into_response()
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}"), seen)
}

async fn chat(c: &Client, body: &Value) -> (StatusCode, String) {
    let r = c
        .http
        .post(format!("{}/api/ai/chat", c.base))
        .json(body)
        .send()
        .await
        .unwrap();
    (r.status(), r.text().await.unwrap())
}

fn data_lines(text: &str) -> Vec<Value> {
    text.split("\n\n")
        .filter_map(|e| e.lines().find_map(|l| l.strip_prefix("data: ")))
        .map(|d| serde_json::from_str(d).unwrap_or(Value::String(d.to_string())))
        .collect()
}

#[tokio::test]
async fn request_and_stream_match_the_recorded_contract() {
    let (base, seen) = host(fixture("tool_loop.stream.sse"), 5).await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let mut req: Value = serde_json::from_str(&fixture("tool_loop.request.json")).unwrap();
    req["base_url"] = json!(base);
    req["api_key"] = json!("sk-ant-contract");
    let (st, text) = chat(&ada, &req).await;
    assert_eq!(st, StatusCode::OK, "{text}");

    // The request that left the server, field for field.
    let want: Value = serde_json::from_str(&fixture("tool_loop.upstream.json")).unwrap();
    let (headers, body) = seen.lock().unwrap()[0].clone();
    assert_eq!(body, want["body"], "upstream body");
    for (k, v) in want["headers"].as_object().unwrap() {
        assert_eq!(headers[k.as_str()], v.as_str().unwrap(), "header {k}");
    }
    assert_eq!(headers["x-api-key"], "sk-ant-contract");
    assert!(
        headers.get("authorization").is_none(),
        "the key goes in x-api-key only"
    );

    // The stream the app reads: OpenAI chunks, then [DONE].
    let data = data_lines(&text);
    assert_eq!(data.last().unwrap(), "[DONE]");
    assert_eq!(data[0]["choices"][0]["delta"]["role"], "assistant");
    let words: String = data
        .iter()
        .filter_map(|c| {
            c.pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
        })
        .collect();
    assert_eq!(
        words,
        "Box 1 is in. Now rounding its edges by 2 mm — 12 edges."
    );
    let calls: Vec<&Value> = data
        .iter()
        .filter_map(|c| c.pointer("/choices/0/delta/tool_calls/0"))
        .collect();
    assert_eq!(calls[0]["id"], "toolu_01B");
    assert_eq!(calls[0]["function"]["name"], "fillet_edges");
    assert!(
        calls.iter().all(|c| c["index"] == 0),
        "one tool call, index 0"
    );
    let args: String = calls
        .iter()
        .filter_map(|c| c.pointer("/function/arguments").and_then(Value::as_str))
        .collect();
    assert_eq!(
        serde_json::from_str::<Value>(&args).unwrap(),
        json!({ "feature": "f1", "radius": "2 mm" })
    );
    let last = &data[data.len() - 2];
    assert_eq!(last["choices"][0]["finish_reason"], "tool_calls");
    assert_eq!(
        last["usage"],
        json!({ "prompt_tokens": 3532, "completion_tokens": 87, "cache_read_input_tokens": 3120, "cache_creation_input_tokens": 0 })
    );
    // The native content the next turn must replay, rebuilt from the deltas.
    assert_eq!(
        last["anthropic_content"],
        json!([
            { "type": "thinking", "thinking": "", "signature": "EqQBCkYIBhgCKkA1c2lnbmF0dXJlLWZvci10dXJuLXR3bw==" },
            { "type": "text", "text": "Box 1 is in. Now rounding its edges by 2 mm — 12 edges." },
            { "type": "tool_use", "id": "toolu_01B", "name": "fillet_edges", "input": { "feature": "f1", "radius": "2 mm" } }
        ])
    );
    // Pings and thinking deltas produce no chunks of their own.
    assert!(
        data.iter().all(|c| c.get("type").is_none()),
        "no raw Anthropic events leak through"
    );
}

#[tokio::test]
async fn an_error_event_ends_the_stream_with_its_message() {
    let (base, _) = host(fixture("overloaded.stream.sse"), 7).await;
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, text) = chat(
        &ada,
        &json!({ "base_url": base, "api_key": "k", "model": "claude-opus-5-5", "dialect": "anthropic", "stream": true,
                 "messages": [{ "role": "user", "content": "hi" }] }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let data = data_lines(&text);
    let words: String = data
        .iter()
        .filter_map(|c| {
            c.pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
        })
        .collect();
    assert_eq!(words, "Working");
    let last = data.last().unwrap();
    assert_eq!(last["error"]["message"], "Overloaded", "{text}");
    assert!(
        !data.iter().any(|d| d == "[DONE]"),
        "a failed answer never says [DONE]"
    );
}

/// Runs only with ANTHROPIC_API_KEY set: one short streamed request to the
/// real API through the proxy. Skipped (passes) without a key.
#[tokio::test]
async fn live_round_trip() {
    let Ok(key) = std::env::var("ANTHROPIC_API_KEY") else {
        eprintln!("ANTHROPIC_API_KEY is not set: live round trip skipped");
        return;
    };
    let s = TestServer::start().await;
    let ada = s.register("Ada", "ada@example.com").await;
    let (st, text) = chat(
        &ada,
        &json!({ "base_url": "https://api.anthropic.com", "api_key": key, "model": "claude-opus-5-5",
                 "dialect": "anthropic", "stream": true, "max_tokens": 2000, "effort": "low",
                 "messages": [{ "role": "user", "content": "Reply with the single word: ready" }] }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "status");
    let data = data_lines(&text);
    assert_eq!(data.last().unwrap(), "[DONE]", "the stream completes");
    let words: String = data
        .iter()
        .filter_map(|c| {
            c.pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
        })
        .collect();
    assert!(words.to_lowercase().contains("ready"), "answer: {words}");
}
