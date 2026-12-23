//! The chat proxy's native Anthropic dialect: OpenAI-shaped requests are
//! sent to the Messages API (`POST /v1/messages`) and its answers come back
//! OpenAI-shaped, streamed or whole.
//!
//! What it adds over Anthropic's OpenAI-compatible endpoint:
//!
//! - **Prompt caching.** Top-level automatic caching, so an assistant
//!   request's long, stable prefix (system prompt, tool catalogue, the turns
//!   so far) is billed at the cache rate on every later turn.
//! - **Thinking.** Claude's thinking blocks must come back unchanged on the
//!   next request of a tool loop. The OpenAI shape has nowhere for them, so
//!   the assistant message carries the native content array as
//!   `anthropic_content`; the client keeps it and sends it back, and it is
//!   replayed verbatim. If the API says replayed thinking no longer matches
//!   (the client edited its history), the thinking is dropped and the
//!   request retried once.
//! - **Refusal fallbacks** on the models that support them (server-side,
//!   `fallbacks: "default"`), so a safety decline is retried on a model the
//!   API picks instead of failing the request.
//!
//! Strict tool schemas are not turned on: GraphiCAD validates every tool
//! call against its full schema before running it (`packages/ai-core`), and
//! strict mode only accepts a subset of JSON Schema (no numeric or length
//! bounds), which the catalogue's schemas use.

use super::ai::{
    is_event_stream, next_chunk, sse_error, sse_response, upstream_message, ChatReq, Egress, Sent,
    ANSWER_LIMIT,
};
use super::ai_thinking as thinking;
use crate::error::{ApiError, ApiResult};
use axum::body::Bytes;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use tokio::sync::mpsc;

/// The Messages API version sent in `anthropic-version`.
pub const API_VERSION: &str = "2026-10-21";
/// Beta for `fallbacks: "default"` (server-side refusal fallback).
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";
/// Output ceilings when the client names none. A streamed answer can be
/// long without risking an HTTP timeout; thinking counts against it.
const MAX_TOKENS_STREAM: u32 = 64_000;
const MAX_TOKENS_WHOLE: u32 = 16_000;

/// `{base}/v1/messages`, whatever form of the base URL the user typed
/// (`https://api.anthropic.com`, `…/v1`, or the OpenAI-compatible
/// `…/v1/chat/completions`).
pub fn messages_url(base: &reqwest::Url) -> String {
    let mut url = base.clone();
    let path = url.path().trim_end_matches('/');
    let path = path.strip_suffix("/chat/completions").unwrap_or(path);
    let next = if path.ends_with("/messages") {
        path.to_string()
    } else if path.ends_with("/v1") {
        format!("{path}/messages")
    } else {
        format!("{path}/v1/messages")
    };
    url.set_path(&next);
    url.into()
}

/// Models that take `fallbacks: "default"`.
fn supports_fallbacks(model: &str) -> bool {
    matches!(
        model,
        "claude-fable-5-1" | "claude-opus-5-5" | "claude-opus-5" | "claude-sonnet-5-5"
    )
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A user turn's content blocks: text, and images given as data URLs or
/// http(s) URLs in the OpenAI `image_url` form.
fn user_blocks(content: &Value) -> Vec<Value> {
    let parts = match content {
        Value::String(s) => return text_block(s).into_iter().collect(),
        Value::Array(parts) => parts,
        _ => return Vec::new(),
    };
    let mut out = Vec::new();
    for p in parts {
        match p.get("type").and_then(Value::as_str) {
            Some("text") => out.extend(text_block(
                p.get("text").and_then(Value::as_str).unwrap_or(""),
            )),
            Some("image_url") => {
                let url = p
                    .pointer("/image_url/url")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(rest) = url.strip_prefix("data:") {
                    if let Some((media, data)) = rest.split_once(";base64,") {
                        out.push(json!({ "type": "image", "source": { "type": "base64", "media_type": media, "data": data } }));
                    }
                } else if url.starts_with("https://") || url.starts_with("http://") {
                    out.push(json!({ "type": "image", "source": { "type": "url", "url": url } }));
                }
            }
            // R7-G: a block already in the native shape (attachments, ai_attach.rs).
            Some("gc_native") => out.extend(p.get("block").cloned()),
            _ => {}
        }
    }
    out
}

/// The API rejects empty text blocks.
fn text_block(s: &str) -> Option<Value> {
    (!s.trim().is_empty()).then(|| json!({ "type": "text", "text": s }))
}

/// An assistant turn: its native content when the client kept it (thinking
/// must be replayed exactly), else built from text and tool calls.
fn assistant_blocks(m: &Value) -> Vec<Value> {
    if let Some(native) = m.get("anthropic_content").and_then(Value::as_array) {
        if !native.is_empty() {
            return native.clone();
        }
    }
    let mut out: Vec<Value> = text_block(&text_of(m.get("content").unwrap_or(&Value::Null)))
        .into_iter()
        .collect();
    for c in m
        .get("tool_calls")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let args = c
            .pointer("/function/arguments")
            .and_then(Value::as_str)
            .unwrap_or("{}");
        let input = serde_json::from_str::<Value>(args)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        out.push(json!({
            "type": "tool_use",
            "id": c.get("id").and_then(Value::as_str).unwrap_or(""),
            "name": c.pointer("/function/name").and_then(Value::as_str).unwrap_or(""),
            "input": input,
        }));
    }
    out
}

/// OpenAI chat messages → the Messages API's `system` and `messages`.
///
/// System messages become the top-level system prompt. Tool results become
/// `tool_result` blocks, and consecutive ones share one user turn, as the
/// API requires. Turns with nothing to say are left out (the API joins
/// consecutive turns of the same role, so leaving one out is safe).
pub(crate) fn to_anthropic(messages: &[Value]) -> ApiResult<(Option<String>, Vec<Value>)> {
    let mut system: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::new();
    let push = |out: &mut Vec<Value>, role: &str, blocks: Vec<Value>| {
        if blocks.is_empty() {
            return;
        }
        // Tool results gather into the user turn before them.
        if role == "user" {
            if let Some(last) = out.last_mut() {
                let joins = last["role"] == "user"
                    && last["content"]
                        .as_array()
                        .and_then(|b| b.last())
                        .is_some_and(|b| b["type"] == "tool_result")
                    && blocks.iter().all(|b| b["type"] == "tool_result");
                if joins {
                    if let Some(arr) = last["content"].as_array_mut() {
                        arr.extend(blocks);
                    }
                    return;
                }
            }
        }
        out.push(json!({ "role": role, "content": blocks }));
    };
    for m in messages {
        let role = m.get("role").and_then(Value::as_str).unwrap_or("");
        let content = m.get("content").unwrap_or(&Value::Null);
        match role {
            "system" | "developer" => {
                let t = text_of(content);
                if !t.trim().is_empty() {
                    system.push(t);
                }
            }
            "user" => push(&mut out, "user", user_blocks(content)),
            "assistant" => push(&mut out, "assistant", assistant_blocks(m)),
            "tool" => {
                let id = m
                    .get("tool_call_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ApiError::bad("a tool message needs tool_call_id"))?;
                let text = text_of(content);
                // R7-G: a tool that returns an image (view_canvas) gets text and image blocks.
                let with_images = content
                    .as_array()
                    .is_some_and(|ps| ps.iter().any(|p| p["type"] == "image_url"));
                let body = if with_images {
                    json!(user_blocks(content))
                } else {
                    json!(if text.is_empty() {
                        "(no output)".to_string()
                    } else {
                        text
                    })
                };
                push(
                    &mut out,
                    "user",
                    vec![json!({
                        "type": "tool_result",
                        "tool_use_id": id,
                        "content": body,
                    })],
                );
            }
            other => return Err(ApiError::bad(format!("unknown message role `{other}`"))),
        }
    }
    let system = (!system.is_empty()).then(|| system.join("\n\n"));
    Ok((system, out))
}

/// OpenAI function tools → Messages API tools.
pub(crate) fn to_anthropic_tools(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .filter_map(|t| {
            let f = t.get("function").unwrap_or(t);
            let name = f.get("name")?.as_str()?;
            let mut tool = Map::new();
            tool.insert("name".into(), json!(name));
            if let Some(d) = f.get("description").and_then(Value::as_str) {
                tool.insert("description".into(), json!(d));
            }
            let schema = f
                .get("parameters")
                .cloned()
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            tool.insert("input_schema".into(), schema);
            Some(Value::Object(tool))
        })
        .collect()
}

/// Drop every thinking block from the history (the one-time recovery when
/// replayed thinking no longer matches its conversation). Also drops any
/// assistant message whose content becomes empty after stripping. True if any
/// was dropped.
pub(crate) fn strip_thinking(messages: &mut Vec<Value>) -> bool {
    let mut any = false;
    for m in messages.iter_mut() {
        if let Some(blocks) = m.get_mut("content").and_then(Value::as_array_mut) {
            let before = blocks.len();
            blocks
                .retain(|b| !matches!(b["type"].as_str(), Some("thinking" | "redacted_thinking")));
            any |= blocks.len() != before;
        }
    }
    if any {
        messages.retain(|m| {
            let empty_assistant = m.get("role").and_then(Value::as_str) == Some("assistant")
                && m.get("content")
                    .and_then(Value::as_array)
                    .is_some_and(Vec::is_empty);
            !empty_assistant
        });
    }
    any
}

/// The API refused replayed thinking because the history around it changed.
fn is_thinking_mismatch(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("thinking") && (m.contains("signature") || m.contains("different conversation"))
}

fn finish_reason(stop: Option<&str>) -> &'static str {
    match stop {
        Some("tool_use") => "tool_calls",
        Some("max_tokens") | Some("model_context_window_exceeded") => "length",
        _ => "stop",
    }
}

/// What to tell the user when the model (and any fallback) declined.
fn refusal_text(stop_details: Option<&Value>) -> String {
    let explanation = stop_details
        .and_then(|d| d.get("explanation"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty());
    match explanation {
        Some(e) => format!("The model declined this request: {e}"),
        None => "The model declined this request. Rephrase it, or try another model.".into(),
    }
}

/// A native assistant content array as an OpenAI assistant message, with
/// the native content kept for the next request.
pub(crate) fn to_openai_message(content: &[Value]) -> Value {
    let text: String = content
        .iter()
        .filter(|b| b["type"] == "text")
        .filter_map(|b| b["text"].as_str())
        .collect();
    let calls: Vec<Value> = content
        .iter()
        .filter(|b| b["type"] == "tool_use")
        .map(|b| {
            json!({
                "id": b["id"],
                "type": "function",
                "function": { "name": b["name"], "arguments": b["input"].to_string() },
            })
        })
        .collect();
    let mut m = json!({
        "role": "assistant",
        "content": if text.is_empty() { Value::Null } else { json!(text) },
        "anthropic_content": content,
    });
    if !calls.is_empty() {
        m["tool_calls"] = json!(calls);
    }
    m
}

fn usage_of(u: &Value) -> Value {
    let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
    json!({
        "prompt_tokens": n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens"),
        "completion_tokens": n("output_tokens"),
        "cache_read_input_tokens": n("cache_read_input_tokens"),
        "cache_creation_input_tokens": n("cache_creation_input_tokens"),
    })
}

/// A whole Messages API answer as an OpenAI chat completion.
pub(crate) fn to_openai_completion(msg: &Value) -> ApiResult<Value> {
    let stop = msg.get("stop_reason").and_then(Value::as_str);
    if stop == Some("refusal") {
        return Err(ApiError::upstream(refusal_text(msg.get("stop_details"))));
    }
    let content = msg
        .get("content")
        .and_then(Value::as_array)
        .ok_or_else(|| ApiError::upstream("the model host returned no message"))?;
    Ok(json!({
        "id": msg.get("id").cloned().unwrap_or(Value::Null),
        "object": "chat.completion",
        "model": msg.get("model").cloned().unwrap_or(Value::Null),
        "choices": [{
            "index": 0,
            "message": to_openai_message(content),
            "finish_reason": finish_reason(stop),
        }],
        "usage": usage_of(msg.get("usage").unwrap_or(&Value::Null)),
    }))
}

/// Translates a Messages API event stream into OpenAI chunks while
/// rebuilding the full content array (sent with the last chunk).
#[derive(Default)]
pub(crate) struct StreamState {
    blocks: Vec<Value>,
    partial_json: HashMap<usize, String>,
    /// Content block index → OpenAI tool-call index.
    tool_index: HashMap<usize, usize>,
    stop_reason: Option<String>,
    stop_details: Option<Value>,
    usage: Map<String, Value>,
    done: bool,
}

fn chunk(delta: Value) -> Value {
    json!({ "object": "chat.completion.chunk", "choices": [{ "index": 0, "delta": delta }] })
}

impl StreamState {
    /// Handle one event; returns the chunks to send, or the stream's error.
    pub(crate) fn on_event(&mut self, ev: &Value) -> Result<Vec<Value>, String> {
        let i = ev.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
        match ev.get("type").and_then(Value::as_str).unwrap_or("") {
            "message_start" => {
                if let Some(u) = ev.pointer("/message/usage").and_then(Value::as_object) {
                    self.usage.extend(u.clone());
                }
                Ok(vec![chunk(json!({ "role": "assistant" }))])
            }
            "content_block_start" => {
                let block = ev.get("content_block").cloned().unwrap_or(Value::Null);
                if self.blocks.len() <= i {
                    self.blocks.resize(i + 1, Value::Null);
                }
                let mut out = Vec::new();
                if block["type"] == "tool_use" {
                    let k = self.tool_index.len();
                    self.tool_index.insert(i, k);
                    out.push(chunk(json!({ "tool_calls": [{
                        "index": k, "id": block["id"], "type": "function",
                        "function": { "name": block["name"], "arguments": "" },
                    }] })));
                } else if block["type"] == "text" {
                    if let Some(t) = block["text"].as_str().filter(|t| !t.is_empty()) {
                        out.push(chunk(json!({ "content": t })));
                    }
                }
                self.blocks[i] = block;
                Ok(out)
            }
            "content_block_delta" => {
                let d = ev.get("delta").unwrap_or(&Value::Null);
                let Some(block) = self.blocks.get_mut(i) else {
                    return Ok(Vec::new());
                };
                let append = |b: &mut Value, key: &str, s: &str| {
                    let old = b[key].as_str().unwrap_or("").to_string();
                    b[key] = json!(old + s);
                };
                match d.get("type").and_then(Value::as_str).unwrap_or("") {
                    "text_delta" => {
                        let t = d["text"].as_str().unwrap_or("");
                        append(block, "text", t);
                        Ok(vec![chunk(json!({ "content": t }))])
                    }
                    "input_json_delta" => {
                        let p = d["partial_json"].as_str().unwrap_or("");
                        self.partial_json.entry(i).or_default().push_str(p);
                        let k = self.tool_index.get(&i).copied().unwrap_or(0);
                        Ok(vec![chunk(
                            json!({ "tool_calls": [{ "index": k, "function": { "arguments": p } }] }),
                        )])
                    }
                    "thinking_delta" => {
                        append(block, "thinking", d["thinking"].as_str().unwrap_or(""));
                        Ok(Vec::new())
                    }
                    "signature_delta" => {
                        append(block, "signature", d["signature"].as_str().unwrap_or(""));
                        Ok(Vec::new())
                    }
                    "citations_delta" => {
                        if !block["citations"].is_array() {
                            block["citations"] = json!([]);
                        }
                        if let Some(arr) = block["citations"].as_array_mut() {
                            arr.push(d["citation"].clone());
                        }
                        Ok(Vec::new())
                    }
                    _ => Ok(Vec::new()),
                }
            }
            "content_block_stop" => {
                if let (Some(block), Some(json)) =
                    (self.blocks.get_mut(i), self.partial_json.remove(&i))
                {
                    let input = if json.trim().is_empty() {
                        json!({})
                    } else {
                        // Cut short only by max_tokens; the call is then
                        // invalid and validation reports it.
                        serde_json::from_str(&json).unwrap_or_else(|_| json!({}))
                    };
                    block["input"] = input;
                }
                Ok(Vec::new())
            }
            "message_delta" => {
                if let Some(s) = ev.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    self.stop_reason = Some(s.to_string());
                }
                if let Some(d) = ev.pointer("/delta/stop_details").filter(|d| !d.is_null()) {
                    self.stop_details = Some(d.clone());
                }
                if let Some(u) = ev.get("usage").and_then(Value::as_object) {
                    self.usage.extend(u.clone());
                }
                Ok(Vec::new())
            }
            "message_stop" => self.finish(),
            "error" => Err(ev
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("the model host failed while answering")
                .to_string()),
            _ => Ok(Vec::new()),
        }
    }

    /// The closing chunk: finish reason, usage and the native content.
    fn finish(&mut self) -> Result<Vec<Value>, String> {
        if self.done {
            return Ok(Vec::new());
        }
        self.done = true;
        if self.stop_reason.as_deref() == Some("refusal") {
            return Err(refusal_text(self.stop_details.as_ref()));
        }
        let blocks: Vec<Value> = self
            .blocks
            .iter()
            .filter(|b| !b.is_null())
            .cloned()
            .collect();
        Ok(vec![json!({
            "object": "chat.completion.chunk",
            "choices": [{ "index": 0, "delta": {}, "finish_reason": finish_reason(self.stop_reason.as_deref()) }],
            "usage": usage_of(&Value::Object(self.usage.clone())),
            "anthropic_content": blocks,
        })])
    }

    pub(crate) fn finished(&self) -> bool {
        self.done
    }
}

/// Split complete SSE events off the front of `buf` and return their
/// `data:` payloads.
pub(crate) fn take_events(buf: &mut String) -> Vec<String> {
    let mut out = Vec::new();
    loop {
        let (end, sep) = match (buf.find("\n\n"), buf.find("\r\n\r\n")) {
            (Some(lf), Some(crlf)) if crlf < lf => (crlf, 4),
            (Some(lf), _) => (lf, 2),
            (None, Some(crlf)) => (crlf, 4),
            (None, None) => break,
        };
        let event: String = buf.drain(..end + sep).collect();
        let data: Vec<&str> = event
            .lines()
            .filter_map(|l| l.strip_prefix("data:"))
            .map(|l| l.strip_prefix(' ').unwrap_or(l))
            .collect();
        if !data.is_empty() {
            out.push(data.join("\n"));
        }
    }
    out
}

fn sse(v: &Value) -> Bytes {
    Bytes::from(format!("data: {v}\n\n"))
}

/// Drain valid UTF-8 from `pending` into `out`, replacing invalid byte sequences
/// with `U+FFFD` while keeping an incomplete trailing multi-byte sequence intact.
fn drain_utf8(pending: &mut Vec<u8>, out: &mut String) {
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                out.push_str(s);
                pending.clear();
                break;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                if valid > 0 {
                    out.push_str(std::str::from_utf8(&pending[..valid]).unwrap_or(""));
                }
                if let Some(err_len) = e.error_len() {
                    out.push('\u{FFFD}');
                    pending.drain(..valid + err_len);
                } else {
                    if valid > 0 {
                        pending.drain(..valid);
                    }
                    break;
                }
            }
        }
    }
}

/// Read the Messages API stream and send OpenAI chunks, then `[DONE]`.
fn translate(mut resp: reqwest::Response) -> mpsc::Receiver<Bytes> {
    let (tx, rx) = mpsc::channel::<Bytes>(64);
    tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + ANSWER_LIMIT;
        let mut state = StreamState::default();
        let mut buf = String::new();
        let mut pending: Vec<u8> = Vec::new();
        loop {
            let chunk = tokio::select! {
                // Hung up on, even while it is silent: it stops writing then.
                () = tx.closed() => return,
                c = next_chunk(&mut resp, deadline) => c,
            };
            let bytes = match chunk {
                Ok(Some(b)) => b,
                Ok(None) => break,
                Err(msg) => {
                    let _ = tx.send(sse_error(msg)).await;
                    return;
                }
            };
            // A chunk can end inside a UTF-8 character; keep the tail.
            pending.extend_from_slice(&bytes);
            drain_utf8(&mut pending, &mut buf);
            for data in take_events(&mut buf) {
                let Ok(ev) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                match state.on_event(&ev) {
                    Ok(chunks) => {
                        for c in chunks {
                            if tx.send(sse(&c)).await.is_err() {
                                return;
                            }
                        }
                    }
                    Err(msg) => {
                        let _ = tx.send(sse_error(&msg)).await;
                        return;
                    }
                }
            }
        }
        if !state.finished() {
            let _ = tx
                .send(sse_error("the model host ended the answer early"))
                .await;
            return;
        }
        let _ = tx.send(Bytes::from_static(b"data: [DONE]\n\n")).await;
    });
    rx
}

pub async fn chat(
    mut req: ChatReq,
    base: reqwest::Url,
    egress: Egress,
    sent: &Sent,
) -> ApiResult<Response> {
    let url = messages_url(&base);
    let model = req.model.trim().to_string();
    let (system, messages) = to_anthropic(&req.messages)?;
    req.messages = Vec::new();
    if messages.is_empty() {
        return Err(ApiError::bad("messages need at least one user turn"));
    }
    let max_tokens = req.max_tokens.unwrap_or(if req.stream {
        MAX_TOKENS_STREAM
    } else {
        MAX_TOKENS_WHOLE
    });
    // No temperature: this API version rejects sampling parameters.
    let mut body = json!({
        "model": model,
        "max_tokens": max_tokens,
        "cache_control": { "type": "ephemeral" },
    });
    // Moved: the macro would copy them, and they can be megabytes of pictures.
    body["messages"] = Value::Array(messages);
    if let Some(s) = system {
        body["system"] = json!(s);
    }
    if let Some(tools) = req.tools.as_deref().filter(|t| !t.is_empty()) {
        body["tools"] = json!(to_anthropic_tools(tools));
    }
    if req.stream {
        body["stream"] = json!(true);
    }
    let mut effort = thinking::wanted(&url, &model, req.effort.as_deref());
    if let Some(e) = effort {
        body["output_config"] = json!({ "effort": thinking::anthropic_effort(e) });
    }
    let mut refused_effort = None;
    let key = zeroize::Zeroizing::new(req.api_key.trim().to_string());
    let workspace = super::ai::workspace_header(req.workspace_id.as_deref())?;
    let http = super::ai::vetted_client(&base, req.stream, egress).await?;
    let mut fallbacks = supports_fallbacks(&model);
    let mut stripped = false;
    let resp = loop {
        let mut builder = http
            .post(&url)
            .header("anthropic-version", API_VERSION)
            .header("content-type", "application/json");
        if fallbacks {
            body["fallbacks"] = json!("default");
            builder = builder.header("anthropic-beta", FALLBACK_BETA);
        } else if let Some(o) = body.as_object_mut() {
            o.remove("fallbacks");
        }
        if !key.is_empty() {
            builder = builder.header("x-api-key", key.as_str());
        }
        if let Some(ws) = &workspace {
            builder = builder.header("anthropic-workspace-id", ws);
        }
        let resp = builder
            .body(sent.wire(body)?)
            .send()
            .await
            .map_err(|_| ApiError::upstream(super::ai::NO_RESPONSE))?;
        if resp.status().is_success() {
            if let Some(e) = refused_effort {
                thinking::remember_refusal(&url, &model, e);
            }
            break resp;
        }
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let msg = upstream_message(&text);
        body = match sent.again() {
            Some(b) => b,
            None => return Err(ApiError::upstream(msg)),
        };
        if status == reqwest::StatusCode::BAD_REQUEST {
            // A gateway or account without refusal fallbacks: go without.
            if fallbacks && msg.to_ascii_lowercase().contains("fallback") {
                fallbacks = false;
                continue;
            }
            if !stripped && is_thinking_mismatch(&msg) {
                stripped = true;
                if let Some(ms) = body["messages"].as_array_mut() {
                    if strip_thinking(ms) {
                        continue;
                    }
                }
            }
            // An older Claude, or a gateway, that takes no effort: its own default.
            let lower = msg.to_ascii_lowercase();
            if effort.is_some() && (lower.contains("effort") || lower.contains("output_config")) {
                refused_effort = effort.take();
                if let Some(o) = body.as_object_mut() {
                    o.remove("output_config");
                }
                continue;
            }
        }
        return Err(ApiError::upstream(msg));
    };
    sent.forget();
    if req.stream && is_event_stream(&resp) {
        return Ok(sse_response(translate(resp)));
    }
    let msg: Value = resp
        .json()
        .await
        .map_err(|_| ApiError::upstream(super::ai::UNREADABLE))?;
    Ok(Json(to_openai_completion(&msg)?).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_url_from_any_base() {
        let u = |s: &str| messages_url(&reqwest::Url::parse(s).unwrap());
        assert_eq!(
            u("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            u("https://api.anthropic.com/v1"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            u("https://api.anthropic.com/v1/"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            u("https://api.anthropic.com/v1/chat/completions"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            u("http://127.0.0.1:9000/v1/messages"),
            "http://127.0.0.1:9000/v1/messages"
        );
        assert_eq!(
            u("https://proxy.example.com/v1?api-version=2026-01"),
            "https://proxy.example.com/v1/messages?api-version=2026-01"
        );
        assert_eq!(
            u("https://proxy.example.com/v1/chat/completions?api-version=2026-01"),
            "https://proxy.example.com/v1/messages?api-version=2026-01"
        );
    }

    #[test]
    fn a_tool_loop_in_the_native_shape() {
        let thinking = json!({ "type": "thinking", "thinking": "", "signature": "sig" });
        let native = json!([thinking, { "type": "tool_use", "id": "t1", "name": "create_box", "input": { "size": 20 } }]);
        let (system, m) = to_anthropic(&[
            json!({ "role": "system", "content": "You are GraphiCAD." }),
            json!({ "role": "user", "content": "a cube" }),
            json!({ "role": "assistant", "content": null, "tool_calls": [{ "id": "t1", "type": "function", "function": { "name": "create_box", "arguments": "{\"size\":20}" } }], "anthropic_content": native }),
            json!({ "role": "tool", "tool_call_id": "t1", "content": "{\"ok\":true}" }),
            json!({ "role": "assistant", "content": "", "tool_calls": [{ "id": "t2", "type": "function", "function": { "name": "a", "arguments": "{}" } }, { "id": "t3", "type": "function", "function": { "name": "b", "arguments": "not json" } }] }),
            json!({ "role": "tool", "tool_call_id": "t2", "content": "" }),
            json!({ "role": "tool", "tool_call_id": "t3", "content": "fine" }),
        ])
        .unwrap();
        assert_eq!(system.as_deref(), Some("You are GraphiCAD."));
        assert_eq!(m.len(), 5, "{m:#?}");
        assert_eq!(
            m[0],
            json!({ "role": "user", "content": [{ "type": "text", "text": "a cube" }] })
        );
        // The native content comes back verbatim, thinking first.
        assert_eq!(m[1]["content"], native);
        assert_eq!(m[2]["content"][0]["tool_use_id"], "t1");
        // Built from tool calls; arguments that are not JSON become {}.
        assert_eq!(m[3]["content"][1]["input"], json!({}));
        assert_eq!(m[3]["content"][0]["input"], json!({}));
        // Both results in one user turn, an empty one marked.
        let results = m[4]["content"].as_array().unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0]["content"], "(no output)");
    }

    #[test]
    fn stripping_thinking_keeps_text_and_tools() {
        let mut m = vec![json!({ "role": "assistant", "content": [
            { "type": "thinking", "thinking": "", "signature": "s" },
            { "type": "redacted_thinking", "data": "x" },
            { "type": "text", "text": "ok" },
        ] })];
        assert!(strip_thinking(&mut m));
        assert_eq!(m[0]["content"], json!([{ "type": "text", "text": "ok" }]));
        assert!(!strip_thinking(&mut m));
        assert!(is_thinking_mismatch("messages.5.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation."));
        assert!(!is_thinking_mismatch("max_tokens: too large"));
        // Thinking-only assistant turns are dropped rather than leaving empty content: [].
        let mut thinking_only = vec![
            json!({ "role": "user", "content": [{ "type": "text", "text": "hi" }] }),
            json!({ "role": "assistant", "content": [
                { "type": "thinking", "thinking": "cut off", "signature": "s" },
            ] }),
        ];
        assert!(strip_thinking(&mut thinking_only));
        assert_eq!(thinking_only.len(), 1);
        assert_eq!(thinking_only[0]["role"], "user");
    }

    #[test]
    fn drain_utf8_recovers_from_invalid_bytes_and_preserves_split_sequences() {
        // Invalid byte 0xFF between valid text, followed by the first 2 bytes of a 3-byte UTF-8 char (€ = E2 82 AC).
        let mut pending = vec![b'a', 0xFF, b'b', 0xE2, 0x82];
        let mut out = String::new();
        drain_utf8(&mut pending, &mut out);
        assert_eq!(out, "a\u{FFFD}b");
        assert_eq!(pending, vec![0xE2, 0x82]);
        // Completing the UTF-8 sequence drains cleanly.
        pending.push(0xAC);
        drain_utf8(&mut pending, &mut out);
        assert_eq!(out, "a\u{FFFD}b€");
        assert!(pending.is_empty());
    }

    #[test]
    fn tools_take_the_native_shape() {
        let t = to_anthropic_tools(&[json!({ "type": "function", "function": {
            "name": "create_box", "description": "A box.", "parameters": { "type": "object", "properties": { "size": { "type": "number" } } }
        } })]);
        assert_eq!(
            t,
            vec![
                json!({ "name": "create_box", "description": "A box.", "input_schema": { "type": "object", "properties": { "size": { "type": "number" } } } })
            ]
        );
    }

    #[test]
    fn a_whole_answer_becomes_a_completion() {
        let c = to_openai_completion(&json!({
            "id": "msg_1", "model": "claude-opus-5-5", "stop_reason": "tool_use",
            "content": [
                { "type": "thinking", "thinking": "", "signature": "s" },
                { "type": "text", "text": "Adding a box." },
                { "type": "tool_use", "id": "t1", "name": "create_box", "input": { "size": 20 } },
            ],
            "usage": { "input_tokens": 10, "cache_read_input_tokens": 90, "output_tokens": 5 },
        }))
        .unwrap();
        let m = &c["choices"][0]["message"];
        assert_eq!(m["content"], "Adding a box.");
        assert_eq!(m["tool_calls"][0]["function"]["arguments"], "{\"size\":20}");
        assert_eq!(m["anthropic_content"].as_array().unwrap().len(), 3);
        assert_eq!(c["choices"][0]["finish_reason"], "tool_calls");
        assert_eq!(c["usage"]["prompt_tokens"], 100);
        let e = to_openai_completion(&json!({ "stop_reason": "refusal", "content": [], "stop_details": { "type": "refusal", "category": "cyber", "explanation": null } }))
            .unwrap_err();
        assert!(e.to_string().contains("declined"), "{e}");
    }

    #[test]
    fn a_stream_becomes_chunks_and_the_native_content() {
        let events = [
            json!({ "type": "message_start", "message": { "id": "m", "usage": { "input_tokens": 3 } } }),
            json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "thinking", "thinking": "", "signature": "" } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": "hmm" } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "signature_delta", "signature": "abc" } }),
            json!({ "type": "content_block_stop", "index": 0 }),
            json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "text", "text": "" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "Hel" } }),
            json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "lo" } }),
            json!({ "type": "content_block_stop", "index": 1 }),
            json!({ "type": "content_block_start", "index": 2, "content_block": { "type": "tool_use", "id": "t1", "name": "f", "input": {} } }),
            json!({ "type": "content_block_delta", "index": 2, "delta": { "type": "input_json_delta", "partial_json": "{\"a\":" } }),
            json!({ "type": "content_block_delta", "index": 2, "delta": { "type": "input_json_delta", "partial_json": "1}" } }),
            json!({ "type": "content_block_stop", "index": 2 }),
            json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" }, "usage": { "output_tokens": 7 } }),
            json!({ "type": "message_stop" }),
        ];
        let mut s = StreamState::default();
        let chunks: Vec<Value> = events.iter().flat_map(|e| s.on_event(e).unwrap()).collect();
        let text: String = chunks
            .iter()
            .filter_map(|c| {
                c.pointer("/choices/0/delta/content")
                    .and_then(Value::as_str)
            })
            .collect();
        assert_eq!(text, "Hello");
        let args: String = chunks
            .iter()
            .filter_map(|c| {
                c.pointer("/choices/0/delta/tool_calls/0/function/arguments")
                    .and_then(Value::as_str)
            })
            .collect();
        assert_eq!(args, "{\"a\":1}");
        let last = chunks.last().unwrap();
        assert_eq!(last["choices"][0]["finish_reason"], "tool_calls");
        assert_eq!(
            last["anthropic_content"],
            json!([
                { "type": "thinking", "thinking": "hmm", "signature": "abc" },
                { "type": "text", "text": "Hello" },
                { "type": "tool_use", "id": "t1", "name": "f", "input": { "a": 1 } },
            ])
        );
        assert_eq!(last["usage"]["completion_tokens"], 7);
        assert!(s.finished());
        // A refusal ends the stream with an error.
        let mut r = StreamState::default();
        r.on_event(&json!({ "type": "message_delta", "delta": { "stop_reason": "refusal" } }))
            .unwrap();
        assert!(r.on_event(&json!({ "type": "message_stop" })).is_err());
        // So does an error event.
        let mut e = StreamState::default();
        assert_eq!(
            e.on_event(&json!({ "type": "error", "error": { "type": "overloaded_error", "message": "Overloaded" } }))
                .unwrap_err(),
            "Overloaded"
        );
    }

    #[test]
    fn sse_events_split_on_blank_lines() {
        let mut buf = String::from("event: ping\ndata: {\"type\":\"ping\"}\n\nevent: x\r\ndata: 1\r\n\r\nevent: partial\ndata: {");
        let ev = take_events(&mut buf);
        assert_eq!(ev, vec!["{\"type\":\"ping\"}".to_string(), "1".to_string()]);
        assert_eq!(buf, "event: partial\ndata: {");
    }
}
