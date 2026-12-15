//! The hosted MCP endpoint, `/api/mcp` (docs/adr/0011-hosted-mcp-endpoint.md).
//!
//! The MCP tools live in TypeScript (`@graphicad/ai-core` and
//! `packages/mcp`). This module does not reimplement them: it is the gate
//! in front of the same server run as a sidecar (`graphicad-mcp --http`).
//!
//! - It checks the caller's personal access token (and the `Origin`, against
//!   DNS rebinding), rate-limits per user, and logs and audits tool calls
//!   by user and tool name.
//! - It reverse-proxies the Streamable HTTP exchange (POST, the GET event
//!   stream, DELETE) to the sidecar on a loopback port, streaming responses
//!   as they come.
//! - The sidecar calls this server's REST API with the caller's own token,
//!   so every tool call is checked by the same handlers, roles and org
//!   policy as the app's requests.
//!
//! The sidecar starts on the first request and restarts if it exits.

use crate::api::{audit, load_doc};
use crate::auth::{authenticate, bearer_token, client_ip, public_base_for};
use crate::error::ApiError;
use crate::state::{Limit, RateLimiter};
use crate::store::users::KIND_API;
use crate::AppState;
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{header, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

/// Request headers the sidecar needs (the Streamable HTTP transport's own).
const FORWARD_REQUEST: [&str; 6] = [
    "content-type",
    "accept",
    "mcp-session-id",
    "mcp-protocol-version",
    "last-event-id",
    "authorization",
];
/// `?tools=everyday` or `?tools=all` on `/api/mcp` picks the tool list the sidecar gives the session
/// (packages/mcp `tiers.ts`). Only that value goes upstream, and only in those spellings.
fn tools_query(query: Option<&str>) -> Option<&'static str> {
    query?
        .split('&')
        .find_map(|kv| match kv.strip_prefix("tools=")? {
            "everyday" | "core" => Some("everyday"),
            "all" => Some("all"),
            _ => None,
        })
}

/// Response headers passed back to the client.
const FORWARD_RESPONSE: [&str; 5] = [
    "content-type",
    "mcp-session-id",
    "cache-control",
    "retry-after",
    "www-authenticate",
];
/// How long a starting sidecar may take to report its port.
const START_TIMEOUT: Duration = Duration::from_secs(30);
/// After a failed start, requests get the same error for this long instead of spawning again.
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(10);

#[derive(Debug, thiserror::Error)]
pub enum McpError {
    #[error("cannot start the MCP sidecar ({node} {script}): {reason}")]
    Spawn {
        node: String,
        script: String,
        reason: String,
    },
    #[error("no MCP server script found; set --mcp-script (GC_MCP_SCRIPT) to graphicad-mcp.mjs from @graphicad/mcp, or --disable-mcp")]
    NoScript,
    #[error("the MCP sidecar is not reachable: {0}")]
    Upstream(String),
}

/// A started sidecar process.
struct Process {
    child: Child,
    /// Held open for the child's lifetime: when this process ends however it ends (SIGKILL included), the pipe
    /// closes and the sidecar exits instead of lingering.
    _stdin: Option<ChildStdin>,
}

enum Sidecar {
    Started { process: Box<Process>, base: String },
    External { base: String },
}

/// The sidecar and how to reach it.
pub struct McpGateway {
    sidecar: Mutex<Option<Sidecar>>,
    failed: Mutex<Option<(Instant, String)>>,
    /// Short-lived cache for `/api/health` so browser boot probes never stall on a busy Node sidecar.
    health_cache: std::sync::Mutex<Option<(Instant, bool)>>,
    key: String,
    /// This server's own address for the sidecar's REST calls (set once bound).
    self_url: OnceLock<String>,
    client: reqwest::Client,
}

impl McpGateway {
    pub fn new(config: &crate::Config) -> Self {
        crate::init_tls();
        let key = config
            .mcp_key
            .clone()
            .filter(|k| !k.is_empty())
            .unwrap_or_else(|| crate::util::new_secret("gcmcp_"));
        // No overall timeout: tool calls can rebuild big models, and the GET stream stays open.
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            // Under the sidecar's 75 s keep-alive (packages/mcp/src/http.ts): a pooled connection
            // the sidecar already closed fails the next request.
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default();
        Self {
            sidecar: Mutex::new(None),
            failed: Mutex::new(None),
            health_cache: std::sync::Mutex::new(None),
            key,
            self_url: OnceLock::new(),
            client,
        }
    }

    /// The bound address, for the sidecar's `GC_URL` (a wildcard bind is reached on loopback).
    pub fn set_bound(&self, addr: SocketAddr) {
        let ip = match addr.ip() {
            std::net::IpAddr::V4(v) if v.is_unspecified() => "127.0.0.1".to_string(),
            std::net::IpAddr::V6(v) if v.is_unspecified() => "[::1]".to_string(),
            std::net::IpAddr::V4(v) => v.to_string(),
            std::net::IpAddr::V6(v) => format!("[{v}]"),
        };
        let _ = self.self_url.set(format!("http://{ip}:{}", addr.port()));
    }

    /// Stop a started sidecar.
    pub async fn shutdown(&self) {
        if let Some(Sidecar::Started { mut process, .. }) = self.sidecar.lock().await.take() {
            let _ = process.child.kill().await;
        }
    }

    /// The sidecar's base URL, starting it if needed.
    async fn base(&self, st: &AppState) -> Result<String, McpError> {
        let mut guard = self.sidecar.lock().await;
        match guard.as_mut() {
            Some(Sidecar::External { base }) => return Ok(base.clone()),
            Some(Sidecar::Started { process, base }) => {
                if matches!(process.child.try_wait(), Ok(None)) {
                    return Ok(base.clone());
                }
                tracing::warn!("MCP sidecar exited; starting it again");
            }
            None => {}
        }
        if let Some(up) = st.config.mcp_upstream.as_deref().filter(|u| !u.is_empty()) {
            let base = up.trim_end_matches('/').to_string();
            *guard = Some(Sidecar::External { base: base.clone() });
            return Ok(base);
        }
        if let Some((at, reason)) = self.failed.lock().await.as_ref() {
            if at.elapsed() < RETRY_AFTER_FAILURE {
                return Err(McpError::Upstream(reason.clone()));
            }
        }
        match self.spawn(st).await {
            Ok((mut child, base)) => {
                *self.failed.lock().await = None;
                let stdin = child.stdin.take();
                *guard = Some(Sidecar::Started {
                    process: Box::new(Process {
                        child,
                        _stdin: stdin,
                    }),
                    base: base.clone(),
                });
                Ok(base)
            }
            Err(e) => {
                tracing::error!(error = %e, "MCP sidecar did not start");
                *self.failed.lock().await = Some((Instant::now(), e.to_string()));
                *guard = None;
                Err(e)
            }
        }
    }

    async fn spawn(&self, st: &AppState) -> Result<(Child, String), McpError> {
        let script = find_script(&st.config).ok_or(McpError::NoScript)?;
        let node = st.config.mcp_node.clone();
        let fail = |reason: String| McpError::Spawn {
            node: node.clone(),
            script: script.display().to_string(),
            reason,
        };
        let self_url = self
            .self_url
            .get()
            .cloned()
            .unwrap_or_else(|| format!("http://{}", st.config.bind));
        let mut cmd = Command::new(&node);
        cmd.arg(&script)
            .args(["--http", "--host", "127.0.0.1", "--port", "0"])
            // Only what Node needs: the server's own secrets (GC_SECRET_KEY, SMTP) stay out of the child.
            .env_clear()
            .env("GC_URL", &self_url)
            .env("GC_MCP_KEY", &self.key)
            .env("GC_MCP_EXIT_WITH_STDIN", "1")
            // The sidecar runs the same stale-build check (wasm_stamp.rs); the server's choice carries over.
            .env(
                "GC_ALLOW_STALE_WASM",
                if st.config.allow_stale_wasm { "1" } else { "0" },
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // GC_MCP_TOOLS: the tool list sessions get by default (`everyday` or `all`).
        for k in [
            "PATH",
            "HOME",
            "LANG",
            "TZ",
            "NODE_EXTRA_CA_CERTS",
            "GC_MCP_TOOLS",
        ] {
            if let Some(v) = std::env::var_os(k) {
                cmd.env(k, v);
            }
        }
        let mut child = cmd.spawn().map_err(|e| fail(e.to_string()))?;
        if let Some(err) = child.stderr.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    tracing::info!(target: "gc_server::mcp", "{line}");
                }
            });
        }
        let out = child
            .stdout
            .take()
            .ok_or_else(|| fail("no stdout".into()))?;
        let mut lines = BufReader::new(out).lines();
        let port = tokio::time::timeout(START_TIMEOUT, async {
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if v["graphicad_mcp"] == "listening" {
                        return v["port"].as_u64();
                    }
                }
            }
            None
        })
        .await
        .map_err(|_| fail("it did not report its port in time".into()))?
        .ok_or_else(|| fail("it exited before listening (see the log above)".into()))?;
        // Keep draining stdout so the child never blocks on a full pipe.
        tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
        let base = format!("http://127.0.0.1:{port}");
        tracing::info!(%base, script = %script.display(), "MCP sidecar started");
        Ok((child, base))
    }

    /// Forget a sidecar that stopped answering, so the next request starts a new one.
    async fn reset(&self) {
        let mut guard = self.sidecar.lock().await;
        if let Some(Sidecar::Started { mut process, .. }) = guard.take() {
            let _ = process.child.kill().await;
        }
    }

    async fn ping_health_with(&self, base: &str, timeout: Duration) -> bool {
        matches!(
            self.client
                .get(format!("{base}/health"))
                .timeout(timeout)
                .send()
                .await,
            Ok(r) if r.status().is_success()
        )
    }

    async fn ping_health(&self, base: &str) -> bool {
        self.ping_health_with(base, Duration::from_millis(1500))
            .await
    }

    /// True if no sidecar has needed to start yet or the running sidecar responds promptly on `/health`.
    /// Cached for 5 seconds and non-blocking when `base()` is starting the sidecar so `/api/health` stays instant.
    pub async fn is_healthy(&self) -> bool {
        if let Ok(c) = self.health_cache.lock() {
            if let Some((at, ok)) = *c {
                if at.elapsed() < Duration::from_secs(5) {
                    return ok;
                }
            }
        }
        let base = {
            let Ok(mut guard) = self.sidecar.try_lock() else {
                // Sidecar is currently starting or resetting; don't block `/api/health` for up to 30 s.
                return true;
            };
            match guard.as_mut() {
                None => return true,
                Some(Sidecar::External { base }) => base.clone(),
                Some(Sidecar::Started { process, base }) => {
                    if !matches!(process.child.try_wait(), Ok(None)) {
                        if let Ok(mut c) = self.health_cache.lock() {
                            *c = Some((Instant::now(), false));
                        }
                        return false;
                    }
                    base.clone()
                }
            }
        };
        // Keep `/api/health` well under Docker/Kubernetes 3s probe timeouts even if Node is busy.
        let ok = self
            .ping_health_with(&base, Duration::from_millis(800))
            .await;
        if let Ok(mut c) = self.health_cache.lock() {
            *c = Some((Instant::now(), ok));
        }
        ok
    }

    /// If a started sidecar is unresponsive on `/health`, reset it so the next `base()` spawns a clean one.
    async fn reset_if_unhealthy(&self) {
        let base = {
            let mut guard = self.sidecar.lock().await;
            match guard.as_mut() {
                Some(Sidecar::Started { process, base }) => {
                    if !matches!(process.child.try_wait(), Ok(None)) {
                        guard.take();
                        return;
                    }
                    base.clone()
                }
                _ => return,
            }
        };
        if !self.ping_health_with(&base, Duration::from_secs(5)).await {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if !self.ping_health_with(&base, Duration::from_secs(5)).await {
                tracing::warn!(%base, "MCP sidecar stopped answering /health; resetting");
                self.reset().await;
            }
        }
    }
}

pub(crate) fn find_script(config: &crate::Config) -> Option<PathBuf> {
    if let Some(p) = &config.mcp_script {
        return Some(p.clone());
    }
    let mut candidates = Vec::new();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(PathBuf::from))
    {
        candidates.push(dir.join("mcp/graphicad-mcp.mjs"));
    }
    candidates.push(PathBuf::from("packages/mcp/dist/graphicad-mcp.mjs"));
    candidates.push(PathBuf::from("packages/mcp/bin/graphicad-mcp.mjs"));
    candidates.into_iter().find(|p| p.is_file())
}

/// A JSON error in the API's format, with extra headers.
fn error(
    status: StatusCode,
    code: &str,
    message: &str,
    extra: &[(HeaderName, String)],
) -> Response {
    let mut r = (
        status,
        axum::Json(json!({ "error": { "code": code, "message": message } })),
    )
        .into_response();
    for (k, v) in extra {
        if let Ok(v) = HeaderValue::from_str(v) {
            r.headers_mut().insert(k.clone(), v);
        }
    }
    r
}

fn unauthorized(message: &str, invalid: bool) -> Response {
    let challenge = if invalid {
        // Header values are ASCII: the description loses the typographic characters the body keeps.
        let ascii: String = message
            .replace('…', "...")
            .replace('›', ">")
            .chars()
            .filter(|c| c.is_ascii() && *c != '"')
            .collect();
        format!(
            "Bearer realm=\"graphicad\", error=\"invalid_token\", error_description=\"{ascii}\""
        )
    } else {
        "Bearer realm=\"graphicad\"".to_string()
    };
    error(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        message,
        &[(header::WWW_AUTHENTICATE, challenge)],
    )
}

/// Browsers send `Origin`; only this app's origins may drive the endpoint (MCP spec: DNS rebinding).
fn origin_allowed(st: &AppState, parts: &axum::http::request::Parts) -> bool {
    let Some(origin) = parts
        .headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
    else {
        return true;
    };
    let peer = parts
        .extensions
        .get::<axum::extract::ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    let origin = origin.trim_end_matches('/');
    origin == public_base_for(st, &parts.headers, peer)
        || st
            .config
            .allowed_origins
            .iter()
            .any(|o| o.trim_end_matches('/') == origin)
}

/// Lightweight JSON-RPC handshake/metadata calls that should respond promptly rather than waiting forever.
fn is_fast_control_request(body: &[u8]) -> bool {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return false;
    };
    let msgs = match &v {
        Value::Array(a) => a.as_slice(),
        one => std::slice::from_ref(one),
    };
    !msgs.is_empty()
        && msgs.iter().all(|m| {
            matches!(
                m["method"].as_str(),
                Some("initialize" | "notifications/initialized" | "tools/list" | "ping")
            )
        })
}

fn is_initialize_request(body: &[u8]) -> bool {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return false;
    };
    match v {
        Value::Array(a) => a.iter().any(|m| m["method"] == "initialize"),
        one => one["method"] == "initialize",
    }
}

/// The tool calls in a JSON-RPC POST body (one message or a batch): (tool name, document id).
fn tool_calls(body: &[u8]) -> Vec<(String, Option<String>)> {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return Vec::new();
    };
    let msgs = match v {
        Value::Array(a) => a,
        one => vec![one],
    };
    msgs.iter()
        .filter(|m| m["method"] == "tools/call")
        .filter_map(|m| {
            let name = m["params"]["name"].as_str()?.to_string();
            let doc = m["params"]["arguments"]["document_id"]
                .as_str()
                .map(str::to_string);
            Some((name, doc))
        })
        .collect()
}

fn limiter(st: &AppState) -> RateLimiter {
    RateLimiter::new(
        st.state.clone(),
        "mcp",
        Limit::new(st.config.mcp_rate_per_min.max(1), Duration::from_secs(60)),
    )
}

/// `/api/mcp`: authenticate, check, audit, then proxy to the sidecar.
pub async fn handle(State(st): State<AppState>, req: Request) -> Response {
    if st.config.disable_mcp {
        return ApiError::not_found("MCP endpoint (turned off on this server)").into_response();
    }
    let (parts, body) = req.into_parts();
    if !origin_allowed(&st, &parts) {
        return error(
            StatusCode::FORBIDDEN,
            "forbidden",
            "this Origin may not use the MCP endpoint",
            &[],
        );
    }
    // Bearer only: a cookie would let any page the user visits drive the endpoint.
    let Some(token) = bearer_token(&parts.headers) else {
        return unauthorized(
            "send Authorization: Bearer <personal access token> (gcp_…); make one in Account settings › Personal access tokens",
            false,
        );
    };
    let user = match authenticate(&st, token).await {
        Ok(Some(u)) if u.token_kind == KIND_API => u,
        Ok(Some(_)) => {
            return unauthorized(
                "the MCP endpoint takes personal access tokens (gcp_…), not session tokens",
                true,
            )
        }
        Ok(None) => return unauthorized("the token is invalid, expired or revoked", true),
        Err(e) => return e.into_response(),
    };
    if let Err(e) = limiter(&st).check(&user.user.id).await {
        return e.into_response();
    }
    let ip = client_ip(&parts, &st.proxy);
    let bytes: Bytes = match axum::body::to_bytes(body, 16 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return ApiError::TooLarge("request body too large".into()).into_response(),
    };
    let session = parts
        .headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if parts.method == Method::POST {
        for (tool, doc) in tool_calls(&bytes) {
            tracing::info!(user = %user.user.email, user_id = %user.user.id, %tool, document = doc.as_deref().unwrap_or(""), "MCP tool call");
            // The audit entry goes to the document's org when the caller can see the document.
            let org = match &doc {
                Some(d) => load_doc(&st, &user.user.id, d, true)
                    .await
                    .ok()
                    .map(|(info, _)| info.org_id),
                None => None,
            };
            let details = json!({ "tool": tool, "session": session, "token_id": user.token_id });
            if let Err(e) = audit(
                &st,
                org,
                Some(user.user.id.clone()),
                "mcp.tool_call",
                if doc.is_some() { "document" } else { "mcp" },
                doc,
                &ip,
                details,
            )
            .await
            {
                tracing::warn!(error = %e, "MCP audit entry not written");
            }
        }
    }
    let gate = &st.mcp;
    if parts.method == Method::POST && is_initialize_request(&bytes) {
        gate.reset_if_unhealthy().await;
    }
    let base = match gate.base(&st).await {
        Ok(b) => b,
        Err(e) => {
            return error(
                StatusCode::SERVICE_UNAVAILABLE,
                "mcp_unavailable",
                &e.to_string(),
                &[(header::RETRY_AFTER, "10".into())],
            )
        }
    };
    let method = match reqwest::Method::from_bytes(parts.method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => return ApiError::bad("unsupported method").into_response(),
    };
    let url = match tools_query(parts.uri.query()) {
        Some(t) => format!("{base}/mcp?tools={t}"),
        None => format!("{base}/mcp"),
    };
    let mut up = gate
        .client
        .request(method, url)
        .header("x-gc-mcp-key", &gate.key)
        .header("x-forwarded-for", &ip);
    if parts.method == Method::POST && is_fast_control_request(&bytes) {
        up = up.timeout(Duration::from_secs(20));
    }
    for name in FORWARD_REQUEST {
        if let Some(v) = parts.headers.get(name) {
            up = up.header(name, v.as_bytes());
        }
    }
    if !bytes.is_empty() {
        up = up.body(bytes.to_vec());
    }
    let resp = match up.send().await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!(error = ?e, "MCP sidecar request failed");
            // Reset if the connection refused, timed out, or the sidecar no longer answers /health.
            let message = if e.is_connect() || e.is_timeout() || !gate.ping_health(&base).await {
                gate.reset().await;
                "the MCP service is restarting; try again"
            } else {
                "the request to the MCP service was interrupted; try again"
            };
            return error(
                StatusCode::SERVICE_UNAVAILABLE,
                "mcp_unavailable",
                message,
                &[(header::RETRY_AFTER, "1".into())],
            );
        }
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut out = Response::builder().status(status);
    for name in FORWARD_RESPONSE {
        if let Some(v) = resp.headers().get(name) {
            out = out.header(name, v.as_bytes());
        }
    }
    // Event streams must reach the client as they are written, through any buffering proxy.
    out = out.header("x-accel-buffering", "no");
    let stream = futures_util::stream::unfold(resp, |mut r| async move {
        match r.chunk().await {
            Ok(Some(c)) => Some((Ok::<Bytes, std::io::Error>(c), r)),
            Ok(None) => None,
            Err(e) => Some((Err(std::io::Error::other(e)), r)),
        }
    });
    out.body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

#[cfg(test)]
mod tests {
    use super::{is_fast_control_request, is_initialize_request, tool_calls};

    #[test]
    fn finds_tool_calls_in_single_and_batched_bodies() {
        let one = br#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_extrude","arguments":{"document_id":"d1"}}}"#;
        assert_eq!(
            tool_calls(one),
            vec![("add_extrude".to_string(), Some("d1".to_string()))]
        );
        let batch = br#"[{"jsonrpc":"2.0","id":1,"method":"tools/list"},{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_documents","arguments":{}}}]"#;
        assert_eq!(
            tool_calls(batch),
            vec![("list_documents".to_string(), None)]
        );
        assert!(tool_calls(b"not json").is_empty());
        assert!(is_fast_control_request(
            br#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#
        ));
        assert!(is_initialize_request(
            br#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#
        ));
        assert!(!is_fast_control_request(one));
        assert!(!is_initialize_request(one));
    }
}
