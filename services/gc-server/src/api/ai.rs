//! Chat proxy so the browser can call a user's own model (DeepSeek, OpenAI,
//! Ollama, Anthropic, …) without CORS. The API key is either supplied with
//! the request (used for that request only, never stored) or, when the
//! request omits it, the one the user saved to their account for the
//! request's `provider` ([`super::ai_keys`], docs/security/byok.md). Keys
//! are never logged, and neither path echoes one back.
//!
//! Requests and responses use the OpenAI chat-completions shape, whatever
//! the host. Two dialects carry them upstream:
//!
//! - `openai`: forwarded as is (any OpenAI-compatible host).
//! - `anthropic`: translated to Anthropic's native Messages API
//!   ([`super::ai_anthropic`]), for prompt caching and Claude's thinking,
//!   which the OpenAI-compatible endpoint lacks.
//!
//! With `stream: true` the answer is server-sent events of OpenAI-style
//! `chat.completion.chunk`s in both dialects, so the browser shows text as it
//! is written; without it, one JSON completion.

use super::ai_anthropic as anthropic;
use super::ai_thinking as thinking;
use super::Body;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::state::{Limit, RateLimiter};
use crate::AppState;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::mpsc;
use zeroize::Zeroizing;

fn zeroizing<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Zeroizing<String>, D::Error> {
    String::deserialize(d).map(Zeroizing::new)
}

/// Chat requests per user per minute, counted across all nodes.
fn limiter(st: &AppState) -> RateLimiter {
    RateLimiter::new(
        st.state.clone(),
        "ai.chat",
        Limit::new(40, Duration::from_secs(60)),
    )
}

/// Longest wait for the next piece of a streamed answer. Thinking models can
/// be quiet for a while before their first token.
const STREAM_IDLE: Duration = Duration::from_secs(180);
/// Longest a whole streamed answer may take.
pub const ANSWER_LIMIT: Duration = Duration::from_secs(900);
/// The host was not reached, or was silent until the time ran out.
pub const NO_RESPONSE: &str = "the model host did not respond";
/// It answered, and the answer was lost on the way.
pub const UNREADABLE: &str = "the model host returned an unreadable body";

#[derive(Deserialize)]
pub struct ChatReq {
    /// Provider root, e.g. `https://api.deepseek.com` or `http://127.0.0.1:11434/v1`.
    /// May be empty when a saved key is used: the key's own base URL is.
    #[serde(default)]
    pub base_url: String,
    /// A key for this request only. Empty: the saved key for `provider`.
    #[serde(default, deserialize_with = "zeroizing")]
    pub api_key: Zeroizing<String>,
    /// Which saved key to use when `api_key` is empty: its provider (preset
    /// family such as `openai` or `anthropic`, or `custom`) …
    #[serde(default)]
    pub provider: Option<String>,
    /// … and label (default `default`); or the saved key's id.
    #[serde(default)]
    pub key_label: Option<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    pub model: String,
    pub messages: Vec<Value>,
    #[serde(default)]
    pub tools: Option<Vec<Value>>,
    #[serde(default)]
    pub temperature: Option<f64>,
    /// Answer with server-sent events as the model writes.
    #[serde(default)]
    pub stream: bool,
    /// `openai` or `anthropic`; by default `anthropic` for `*.anthropic.com`
    /// hosts and `openai` for everything else.
    #[serde(default)]
    pub dialect: Option<String>,
    /// Output token ceiling (Anthropic requires one; a default is chosen).
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// How hard to think: none, low, medium, high, xhigh or max, sent as the
    /// host documents it ([`super::ai_thinking`]). Absent or unknown: the
    /// host's own default.
    #[serde(default)]
    pub effort: Option<String>,
    /// R7-G: the model takes images (default true). Attachments and tool
    /// images are sent as text descriptions when it does not.
    #[serde(default)]
    pub vision: Option<bool>,
    /// Sent as `anthropic-workspace-id`: an Anthropic key that is not scoped
    /// to a workspace is refused without it. Forwarded with this request only.
    #[serde(default)]
    pub workspace_id: Option<String>,
}

/// The workspace header's value, or none. Checked here so a stray character
/// is a clear 400 rather than a request the HTTP client cannot build.
pub fn workspace_header(id: Option<&str>) -> ApiResult<Option<String>> {
    let Some(id) = id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if id.len() > 128
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(ApiError::bad(
            "workspace_id must be an Anthropic workspace ID (letters, digits, '_' and '-')",
        ));
    }
    Ok(Some(id.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    OpenAi,
    Anthropic,
}

pub fn dialect_for(url: &reqwest::Url, asked: Option<&str>) -> ApiResult<Dialect> {
    match asked.map(str::trim).filter(|s| !s.is_empty()) {
        Some("openai") => Ok(Dialect::OpenAi),
        Some("anthropic") => Ok(Dialect::Anthropic),
        Some(other) => Err(ApiError::bad(format!(
            "unknown dialect `{other}` (use openai or anthropic)"
        ))),
        None => {
            let host = url.host_str().unwrap_or("").to_ascii_lowercase();
            Ok(
                if host == "anthropic.com" || host.ends_with(".anthropic.com") {
                    Dialect::Anthropic
                } else {
                    Dialect::OpenAi
                },
            )
        }
    }
}

/// OpenRouter (openrouter.ai): an OpenAI-compatible gateway to many
/// providers' models, on the user's own OpenRouter key.
pub fn is_openrouter(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "openrouter.ai" || host.ends_with(".openrouter.ai")
}

/// OpenRouter's optional attribution headers: the app's public URL and its
/// name. Never the user's identity; a URL that is not a valid header value
/// is left out rather than failing the request.
pub fn openrouter_headers(app_url: &str) -> Vec<(&'static str, HeaderValue)> {
    let mut out = Vec::with_capacity(3);
    if app_url.starts_with("http://") || app_url.starts_with("https://") {
        if let Ok(v) = HeaderValue::from_str(app_url) {
            out.push(("HTTP-Referer", v));
        }
    }
    // X-Title is the name OpenRouter has long read; X-OpenRouter-Title is
    // the one its current docs give.
    out.push(("X-Title", HeaderValue::from_static("Thrivima")));
    out.push(("X-OpenRouter-Title", HeaderValue::from_static("Thrivima")));
    out
}

/// Where the proxy may connect. A user chooses the model host, so on a shared
/// server an unrestricted proxy would let anyone signed in reach the server's
/// own network (server-side request forgery). Private addresses are therefore
/// refused unless `GC_AI_ALLOW_PRIVATE_HOSTS` is set, which a self-hosted
/// server with models on its LAN (Ollama, vLLM) turns on.
#[derive(Debug, Clone, Copy, Default)]
pub struct Egress {
    pub allow_private: bool,
}

impl Egress {
    pub fn of(st: &AppState) -> Self {
        Egress {
            allow_private: st.config.ai_allow_private_hosts,
        }
    }
}

/// Addresses no model host has a reason to use, whatever the setting: cloud
/// metadata services live on link-local addresses.
fn always_blocked(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_unspecified()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.octets()[0] == 0
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return always_blocked(IpAddr::V4(v4));
            }
            v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xffc0) == 0xfe80
                // AWS's IPv6 metadata endpoint sits inside the ULA range.
                || v6 == Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254)
        }
    }
}

/// Loopback and private-network addresses, reachable only with `allow_private`.
fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || (a == 100 && (64..128).contains(&b)) // carrier-grade NAT, 100.64.0.0/10
                || (a == 198 && (b == 18 || b == 19)) // benchmarking, 198.18.0.0/15
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_private(IpAddr::V4(v4));
            }
            v6.is_loopback()
                || (v6.segments()[0] & 0xfe00) == 0xfc00 // unique local, fc00::/7
                || (v6.segments()[0] & 0xffc0) == 0xfec0 // site-local, fec0::/10
        }
    }
}

/// A name that only means something inside a network: `localhost`, mDNS and
/// `.internal` names, and single-label names such as a Docker service.
fn is_internal_name(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    h == "localhost"
        || h.ends_with(".localhost")
        || h.ends_with(".internal")
        || h.ends_with(".local")
        || !h.contains('.')
}

/// A URL's host as a literal address or a name. The URL parser has already
/// normalised it (`0x7f.1` is `127.0.0.1`), and brackets mark IPv6.
enum HostKind<'a> {
    Ip(IpAddr),
    Name(&'a str),
}

fn host_kind(url: &reqwest::Url) -> Option<HostKind<'_>> {
    let h = url.host_str()?;
    let bare = h.trim_start_matches('[').trim_end_matches(']');
    Some(match bare.parse::<IpAddr>() {
        Ok(ip) => HostKind::Ip(ip),
        Err(_) => HostKind::Name(h),
    })
}

fn private_refused() -> ApiError {
    ApiError::bad(
        "this server does not connect to localhost or private-network addresses \
         (an administrator can allow it with GC_AI_ALLOW_PRIVATE_HOSTS)",
    )
}

/// Whether `ip` may be used; `Ok(true)` when it is a private address that the
/// setting allows.
fn check_ip(ip: IpAddr, egress: Egress) -> ApiResult<bool> {
    if always_blocked(ip) {
        Err(ApiError::bad("that host is not allowed"))
    } else if is_private(ip) {
        if egress.allow_private {
            Ok(true)
        } else {
            Err(private_refused())
        }
    } else {
        Ok(false)
    }
}

/// The checks that need no DNS: scheme, literal addresses and internal names.
/// Plain http is only for a private host, since a key sent over it to the
/// internet travels in the clear.
fn check_host(url: &reqwest::Url, egress: Egress) -> ApiResult<()> {
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(ApiError::bad("base_url must be http or https"));
    }
    let private = match host_kind(url) {
        None => return Err(ApiError::bad("base_url must include a host")),
        Some(HostKind::Ip(ip)) => check_ip(ip, egress)?,
        Some(HostKind::Name(d)) => {
            if d.trim_end_matches('.')
                .eq_ignore_ascii_case("metadata.google.internal")
            {
                return Err(ApiError::bad("that host is not allowed"));
            }
            let internal = is_internal_name(d);
            if internal && !egress.allow_private {
                return Err(private_refused());
            }
            internal
        }
    };
    if scheme == "http" && !private {
        return Err(ApiError::bad(if egress.allow_private {
            "http is only allowed for localhost or a private network"
        } else {
            "base_url must use https"
        }));
    }
    Ok(())
}

pub fn parse_base(base: &str, egress: Egress) -> ApiResult<reqwest::Url> {
    let url = reqwest::Url::parse(base.trim())
        .map_err(|_| ApiError::bad("base_url must be a valid http or https URL"))?;
    check_host(&url, egress)?;
    Ok(url)
}

/// The HTTP client for requests to `url`'s host. It resolves the host now,
/// refuses it if any address is not allowed, and pins the connection to the
/// addresses it checked, so a second DNS answer cannot point somewhere else
/// (DNS rebinding).
pub async fn vetted_client(
    url: &reqwest::Url,
    streaming: bool,
    egress: Egress,
) -> ApiResult<reqwest::Client> {
    check_host(url, egress)?;
    let builder = client_builder(streaming);
    let Some(HostKind::Name(domain)) = host_kind(url) else {
        // A literal address: check_host has judged it already.
        return builder.build().map_err(ApiError::internal);
    };
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((domain, port))
        .await
        .map_err(|_| ApiError::upstream("the model host's name could not be resolved"))?
        .collect();
    check_resolved(&addrs, egress)?;
    builder
        .resolve_to_addrs(domain, &addrs)
        .build()
        .map_err(ApiError::internal)
}

/// Every address a name resolved to must pass: one public answer among
/// private ones would otherwise let a crafted name reach the private one.
fn check_resolved(addrs: &[SocketAddr], egress: Egress) -> ApiResult<()> {
    if addrs.is_empty() {
        return Err(ApiError::upstream(
            "the model host's name could not be resolved",
        ));
    }
    for a in addrs {
        check_ip(a.ip(), egress)?;
    }
    Ok(())
}

fn completions_url(base: &str, egress: Egress) -> ApiResult<String> {
    let mut url = parse_base(base, egress)?;
    let path = url.path().trim_end_matches('/');
    let next = if path.ends_with("/chat/completions") {
        path.to_string()
    } else if path.ends_with("/v1") || path.ends_with("/openai") {
        // `/openai`: Google's OpenAI-compatible Gemini root (…/v1beta/openai).
        format!("{path}/chat/completions")
    } else {
        format!("{path}/v1/chat/completions")
    };
    url.set_path(&next);
    Ok(url.into())
}

/// HTTP client for model hosts. A streamed answer has no overall timeout on
/// the client: the proxy enforces [`ANSWER_LIMIT`] and [`STREAM_IDLE`].
pub fn client(streaming: bool) -> Result<reqwest::Client, ApiError> {
    client_builder(streaming)
        .build()
        .map_err(ApiError::internal)
}

fn client_builder(streaming: bool) -> reqwest::ClientBuilder {
    crate::init_tls();
    let b = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("graphicad-server/", env!("CARGO_PKG_VERSION")));
    if streaming {
        b.read_timeout(STREAM_IDLE)
    } else {
        // Thinking models can take minutes on a hard request.
        b.timeout(Duration::from_secs(300))
    }
}

/// The host's error message from an error body, in the shapes OpenAI,
/// Anthropic and Ollama use.
pub fn upstream_message(text: &str) -> String {
    let parsed: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    parsed
        .pointer("/error/message")
        .and_then(Value::as_str)
        .or_else(|| parsed.get("error").and_then(Value::as_str))
        .or_else(|| parsed.get("message").and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(|| {
            let t = text.trim();
            if t.is_empty() || t.starts_with('<') {
                "the model host rejected the request".to_string()
            } else {
                t.chars().take(300).collect()
            }
        })
}

/// Messages as an OpenAI-compatible host accepts them: without the
/// `anthropic_content` the native dialect hands back (strict hosts reject
/// unknown fields).
fn openai_messages(messages: Vec<Value>) -> Vec<Value> {
    messages
        .into_iter()
        .map(|mut m| {
            if let Some(o) = m.as_object_mut() {
                o.remove("anthropic_content");
            }
            m
        })
        .collect()
}

pub async fn chat(
    State(st): State<AppState>,
    a: AuthUser,
    headers: HeaderMap,
    Body(req): Body<ChatReq>,
) -> ApiResult<Response> {
    limiter(&st).check(&a.user.id).await?;
    if req.model.trim().is_empty() {
        return Err(ApiError::bad("model is required"));
    }
    if req.messages.is_empty() {
        return Err(ApiError::bad("messages are required"));
    }
    let mut req = req;
    super::ai_keys::resolve(&st, &a.user.id, &mut req).await?;
    if req.base_url.trim().is_empty() {
        return Err(ApiError::bad("base_url is required"));
    }
    let egress = Egress::of(&st);
    let base = parse_base(&req.base_url, egress)?;
    super::ai_keys::enforce(&super::ai_keys::effective(&st, &a.user.id).await?, &base)?;
    // check_host lets plain http through only to a private host.
    let local = base.scheme() == "http";
    if req.api_key.trim().is_empty() && !local {
        return Err(ApiError::bad(
            "api_key is required (or save a key for this provider in the Assistant's settings)",
        ));
    }
    let dialect = dialect_for(&base, req.dialect.as_deref())?;
    workspace_header(req.workspace_id.as_deref())?;
    // Some hosts quote the key they were given in their error text.
    let key = req.api_key.clone();
    let redact = move |e: ApiError| match e {
        ApiError::Upstream(m) => ApiError::Upstream(crate::ai_vault::redact(&m, &key)),
        other => other,
    };
    // R7-G: attachments are read here, and shaped for the dialect (ai_attach.rs).
    let vision = req.vision.unwrap_or(true);
    let messages = std::mem::take(&mut req.messages);
    req.messages = super::ai_attach::expand(&st, &a.user.id, messages, dialect, vision).await?;
    match dialect {
        Dialect::Anthropic => anthropic::chat(req, base, egress, &Sent::default())
            .await
            .map_err(redact),
        Dialect::OpenAi => {
            req.messages =
                super::ai_attach::openai_tool_images(std::mem::take(&mut req.messages), vision);
            let app_url = is_openrouter(&base).then(|| crate::auth::public_base(&st, &headers));
            openai_chat(req, app_url.as_deref(), egress, &Sent::default())
                .await
                .map_err(redact)
        }
    }
}

/// The body of a chat on its way. A host may turn down a field it does not know
/// and is then asked once more without it, so the body is kept until it answers.
/// One that is silent for minutes would keep it in memory for as long: whoever
/// asked lets go of it when nobody waits for the answer any more.
#[derive(Clone, Default)]
pub struct Sent(Arc<Mutex<Kept>>);

#[derive(Default)]
struct Kept {
    body: Option<Value>,
    gone: bool,
}

impl Sent {
    /// Nothing is sent from now on, and what was is not kept.
    pub fn forget(&self) {
        *self.lock() = Kept {
            body: None,
            gone: true,
        };
    }

    /// What goes out, if anyone still waits for the answer.
    pub(super) fn wire(&self, body: Value) -> ApiResult<Vec<u8>> {
        let wire = serde_json::to_vec(&body)?;
        let mut kept = self.lock();
        if kept.gone {
            return Err(ApiError::upstream("nobody waits for the answer any more"));
        }
        kept.body = Some(body);
        Ok(wire)
    }

    /// The body, to be changed and sent once more.
    pub(super) fn again(&self) -> Option<Value> {
        self.lock().body.take()
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// `app_url`: this app's public URL, for OpenRouter's attribution headers
/// (sent only to an OpenRouter host).
pub async fn openai_chat(
    req: ChatReq,
    app_url: Option<&str>,
    egress: Egress,
    sent: &Sent,
) -> ApiResult<Response> {
    let url = completions_url(&req.base_url, egress)?;
    let http = vetted_client(&parse_base(&url, egress)?, req.stream, egress).await?;
    let mut body = json!({ "model": req.model.trim() });
    // Moved: the macro would copy them, and they can be megabytes of pictures.
    body["messages"] = Value::Array(openai_messages(req.messages));
    if let Some(t) = req.temperature {
        body["temperature"] = json!(t);
    }
    if let Some(n) = req.max_tokens {
        body["max_tokens"] = json!(n);
    }
    if let Some(tools) = req.tools.filter(|t| !t.is_empty()) {
        body["tools"] = json!(tools);
        body["tool_choice"] = json!("auto");
    }
    if req.stream {
        body["stream"] = json!(true);
        // The token counts (cached input included) in the last chunk, for the console's AI usage page.
        body["stream_options"] = json!({ "include_usage": true });
    }
    let model = req.model.trim();
    let effort = thinking::wanted(&url, model, req.effort.as_deref());
    // The field added for it, so a host that turns it down can go without.
    let mut effort_field = None;
    if let Some(e) = effort {
        let (field, value) = thinking::openai_field(&parse_base(&url, egress)?, model, e);
        body[field] = value;
        effort_field = Some(field);
    }
    let ws = workspace_header(req.workspace_id.as_deref())?;
    let attribution = match app_url {
        Some(app) if is_openrouter(&parse_base(&req.base_url, egress)?) => openrouter_headers(app),
        _ => Vec::new(),
    };
    let send = |wire: Vec<u8>| {
        let json = HeaderValue::from_static("application/json");
        let mut builder = http.post(&url).header(CONTENT_TYPE, json).body(wire);
        if !req.api_key.trim().is_empty() {
            builder = builder.bearer_auth(req.api_key.trim());
        }
        // Anthropic's OpenAI-compatible endpoint takes the same workspace header.
        if let Some(ws) = &ws {
            builder = builder.header("anthropic-workspace-id", ws.clone());
        }
        for (name, value) in &attribution {
            builder = builder.header(*name, value.clone());
        }
        Ok::<_, ApiError>(builder.send())
    };
    let mut refused_effort = None;
    let mut wire = sent.wire(body)?;
    let resp = loop {
        let resp = send(wire)?
            .await
            .map_err(|_| ApiError::upstream(NO_RESPONSE))?;
        if !matches!(
            resp.status(),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
        ) {
            break resp;
        }
        // A host may refuse a field it does not know: ask once more without the one it names.
        let text = resp.text().await.unwrap_or_default();
        let Some(mut body) = sent.again() else {
            return Err(ApiError::upstream(upstream_message(&text)));
        };
        let drop = if body.get("stream_options").is_some() && text.contains("stream_options") {
            "stream_options"
        } else if let Some(field) = effort_field.filter(|_| thinking::is_refusal(&text)) {
            effort_field = None;
            refused_effort = effort;
            field
        } else {
            return Err(ApiError::upstream(upstream_message(&text)));
        };
        if let Some(o) = body.as_object_mut() {
            o.remove(drop);
        }
        wire = sent.wire(body)?;
    };
    sent.forget();
    let status = resp.status();
    if let Some(e) = refused_effort.filter(|_| status.is_success()) {
        thinking::remember_refusal(&url, model, e);
    }
    if status.is_success() && req.stream && is_event_stream(&resp) {
        return Ok(sse_response(pass_through(resp)));
    }
    let text = resp
        .text()
        .await
        .map_err(|_| ApiError::upstream(UNREADABLE))?;
    if !status.is_success() {
        return Err(ApiError::upstream(upstream_message(&text)));
    }
    // A host that ignored `stream` answers with one JSON body; the client
    // reads either.
    let parsed: Value = serde_json::from_str(&text).map_err(|_| ApiError::upstream(UNREADABLE))?;
    Ok(Json(parsed).into_response())
}

pub fn is_event_stream(resp: &reqwest::Response) -> bool {
    resp.headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.contains("event-stream"))
}

/// An SSE response whose body is fed by a task through `rx`. When the
/// browser goes away the receiver is dropped, the task sees that and drops the
/// upstream request.
pub fn sse_response(rx: mpsc::Receiver<Bytes>) -> Response {
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv()
            .await
            .map(|b| (Ok::<Bytes, std::convert::Infallible>(b), rx))
    });
    let mut r = axum::body::Body::from_stream(stream).into_response();
    *r.status_mut() = StatusCode::OK;
    let h = r.headers_mut();
    h.insert(CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    // Reverse proxies (nginx) must not buffer the stream.
    h.insert("x-accel-buffering", HeaderValue::from_static("no"));
    r
}

/// One SSE `data:` event carrying an error, in the shape the client reads
/// from a chunk (`{"error": {"message"}}`).
pub fn sse_error(message: &str) -> Bytes {
    Bytes::from(format!(
        "data: {}\n\n",
        json!({ "error": { "message": message } })
    ))
}

/// The next body chunk, within the idle and overall limits.
pub async fn next_chunk(
    resp: &mut reqwest::Response,
    deadline: tokio::time::Instant,
) -> Result<Option<Bytes>, &'static str> {
    let left = deadline.saturating_duration_since(tokio::time::Instant::now());
    match tokio::time::timeout(STREAM_IDLE.min(left), resp.chunk()).await {
        Ok(Ok(c)) => Ok(c),
        Ok(Err(_)) => Err("the model host stopped responding"),
        Err(_) if tokio::time::Instant::now() >= deadline => {
            Err("the answer took too long and was stopped")
        }
        Err(_) => Err("the model host stopped responding"),
    }
}

/// Relay an OpenAI-compatible event stream unchanged, ending with an error
/// event if the host stalls or drops the connection. When nobody listens any
/// more the host is hung up on, even while it is silent: most stop writing then.
fn pass_through(mut resp: reqwest::Response) -> mpsc::Receiver<Bytes> {
    let (tx, rx) = mpsc::channel::<Bytes>(32);
    tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + ANSWER_LIMIT;
        loop {
            let chunk = tokio::select! {
                () = tx.closed() => return,
                c = next_chunk(&mut resp, deadline) => c,
            };
            match chunk {
                Ok(Some(b)) => {
                    if tx.send(b).await.is_err() {
                        return;
                    }
                }
                Ok(None) => return,
                Err(msg) => {
                    let _ = tx.send(sse_error(msg)).await;
                    return;
                }
            }
        }
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAN: Egress = Egress {
        allow_private: true,
    };
    const SHARED: Egress = Egress {
        allow_private: false,
    };

    #[test]
    fn a_body_nobody_waits_for_is_neither_kept_nor_sent() {
        let (sent, body) = (Sent::default(), json!({ "model": "a" }));
        assert_eq!(sent.wire(body.clone()).unwrap(), br#"{"model":"a"}"#);
        assert_eq!(sent.again(), Some(body.clone()));
        assert_eq!(sent.again(), None);
        sent.wire(body.clone()).unwrap();
        sent.clone().forget();
        assert_eq!(sent.again(), None);
        assert!(sent.wire(body).is_err());
    }

    #[test]
    fn completions_url_appends_the_openai_path() {
        assert_eq!(
            completions_url("https://api.deepseek.com", SHARED).unwrap(),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            completions_url("https://api.openai.com/v1", SHARED).unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            completions_url("http://127.0.0.1:11434/v1", LAN).unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            completions_url("http://localhost:11434/v1/chat/completions", LAN).unwrap(),
            "http://localhost:11434/v1/chat/completions"
        );
    }

    #[test]
    fn http_to_the_public_internet_is_rejected() {
        assert_eq!(
            completions_url(
                "https://generativelanguage.googleapis.com/v1beta/openai/",
                SHARED
            )
            .unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
        for egress in [SHARED, LAN] {
            assert!(completions_url("http://example.com", egress).is_err());
            assert!(completions_url("https://api.deepseek.com", egress).is_ok());
            assert!(completions_url("file:///etc/passwd", egress).is_err());
        }
        assert!(completions_url("http://192.168.1.10:11434/v1", LAN).is_ok());
    }

    #[test]
    fn private_hosts_need_the_setting() {
        for base in [
            "http://127.0.0.1:11434/v1",
            "https://127.0.0.1/v1",
            "http://localhost:11434/v1",
            "https://ollama/v1",
            "https://gpu.internal/v1",
            "https://printer.local/v1",
            "http://10.0.0.5:8000/v1",
            "https://172.16.0.5/v1",
            "https://192.168.1.10/v1",
            "https://100.64.0.1/v1",
            "https://[::1]/v1",
            "https://[fd12:3456::1]/v1",
            "https://[::ffff:10.0.0.1]/v1",
            // Alternative spellings the URL parser normalises to 127.0.0.1.
            "https://0x7f.1/v1",
            "https://2130706433/v1",
        ] {
            let e = parse_base(base, SHARED).expect_err(base).to_string();
            assert!(e.contains("GC_AI_ALLOW_PRIVATE_HOSTS"), "{base}: {e}");
            assert!(parse_base(base, LAN).is_ok(), "{base} with the setting on");
        }
    }

    #[test]
    fn metadata_addresses_are_refused_even_on_a_lan() {
        for egress in [SHARED, LAN] {
            for base in [
                "http://169.254.169.254/latest/meta-data",
                "https://169.254.169.254/",
                "http://metadata.google.internal/computeMetadata/v1",
                "https://metadata.google.internal./",
                "https://[fd00:ec2::254]/",
                "https://[fe80::1]/",
                "https://[::ffff:169.254.169.254]/",
                "https://0.0.0.0/",
                "https://[::]/",
            ] {
                assert!(parse_base(base, egress).is_err(), "{base}");
            }
        }
    }

    #[test]
    fn address_classes() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert!(always_blocked(ip("169.254.0.1")));
        assert!(always_blocked(ip("224.0.0.1")));
        assert!(always_blocked(ip("255.255.255.255")));
        assert!(!always_blocked(ip("8.8.8.8")));
        assert!(is_private(ip("10.1.2.3")));
        assert!(is_private(ip("198.18.0.1")));
        assert!(is_private(ip("fc00::1")));
        assert!(!is_private(ip("100.128.0.1")));
        assert!(!is_private(ip("2606:4700::1111")));
        assert!(!is_private(ip("1.1.1.1")));
    }

    #[test]
    fn a_public_name_that_resolves_privately_is_refused() {
        let sa = |s: &str| s.parse::<SocketAddr>().unwrap();
        let public = [sa("93.184.215.14:443")];
        let mixed = [sa("93.184.215.14:443"), sa("10.0.0.7:443")];
        let metadata = [sa("169.254.169.254:80")];
        assert!(check_resolved(&public, SHARED).is_ok());
        assert!(check_resolved(&mixed, SHARED).is_err());
        assert!(check_resolved(&mixed, LAN).is_ok());
        assert!(check_resolved(&metadata, LAN).is_err());
        assert!(check_resolved(&[], LAN).is_err());
    }

    #[test]
    fn anthropic_hosts_default_to_the_native_dialect() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert_eq!(
            dialect_for(&u("https://api.anthropic.com/v1"), None).unwrap(),
            Dialect::Anthropic
        );
        assert_eq!(
            dialect_for(&u("https://api.deepseek.com"), None).unwrap(),
            Dialect::OpenAi
        );
        assert_eq!(
            dialect_for(&u("https://api.anthropic.com/v1"), Some("openai")).unwrap(),
            Dialect::OpenAi
        );
        assert_eq!(
            dialect_for(&u("http://127.0.0.1:9/v1"), Some("anthropic")).unwrap(),
            Dialect::Anthropic
        );
        // Not fooled by look-alike hosts.
        assert_eq!(
            dialect_for(&u("https://notanthropic.com/v1"), None).unwrap(),
            Dialect::OpenAi
        );
        assert!(dialect_for(&u("https://x.y"), Some("gemini")).is_err());
    }

    #[test]
    fn upstream_messages_in_every_shape() {
        assert_eq!(
            upstream_message(r#"{"error":{"message":"bad key"}}"#),
            "bad key"
        );
        assert_eq!(
            upstream_message(r#"{"error":"model not found"}"#),
            "model not found"
        );
        assert_eq!(
            upstream_message(
                r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#
            ),
            "Overloaded"
        );
        assert_eq!(
            upstream_message("<html>502</html>"),
            "the model host rejected the request"
        );
    }

    #[test]
    fn openrouter_is_its_host_and_nothing_like_it() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert!(is_openrouter(&u("https://openrouter.ai/api/v1")));
        assert!(is_openrouter(&u(
            "https://OpenRouter.ai/api/v1/chat/completions"
        )));
        assert!(!is_openrouter(&u(
            "https://openrouter.ai.evil.example/api/v1"
        )));
        assert!(!is_openrouter(&u("https://notopenrouter.ai/api/v1")));
        assert!(!is_openrouter(&u("https://api.openai.com/v1")));
        assert_eq!(
            completions_url("https://openrouter.ai/api/v1", SHARED).unwrap(),
            "https://openrouter.ai/api/v1/chat/completions"
        );
        // OpenRouter's error body is OpenAI's shape with a numeric code.
        assert_eq!(
            upstream_message(r#"{"error":{"code":402,"message":"Insufficient credits"}}"#),
            "Insufficient credits"
        );
    }

    #[test]
    fn openrouter_attribution_names_the_app_only() {
        let h = openrouter_headers("https://thrivima.com");
        let names: Vec<_> = h.iter().map(|(n, v)| (*n, v.to_str().unwrap())).collect();
        assert_eq!(
            names,
            [
                ("HTTP-Referer", "https://thrivima.com"),
                ("X-Title", "Thrivima"),
                ("X-OpenRouter-Title", "Thrivima"),
            ]
        );
        // No referer that is not a web URL or not a valid header value.
        for bad in ["", "thrivima.com", "https://x\ny"] {
            assert!(
                openrouter_headers(bad)
                    .iter()
                    .all(|(n, _)| *n != "HTTP-Referer"),
                "{bad}"
            );
        }
    }

    #[test]
    fn openai_messages_drop_the_native_content() {
        let m = openai_messages(vec![json!({
            "role": "assistant", "content": "hi", "anthropic_content": [{"type": "text", "text": "hi"}]
        })]);
        assert_eq!(m[0], json!({ "role": "assistant", "content": "hi" }));
    }

    #[test]
    fn completions_url_preserves_query_parameters() {
        assert_eq!(
            completions_url(
                "https://my.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-02-01",
                SHARED
            )
            .unwrap(),
            "https://my.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-02-01"
        );
        assert_eq!(
            completions_url("https://proxy.example.com/v1?api-version=2025-01", SHARED).unwrap(),
            "https://proxy.example.com/v1/chat/completions?api-version=2025-01"
        );
    }
}
