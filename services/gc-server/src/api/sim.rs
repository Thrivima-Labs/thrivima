//! Physics simulation live-bundle hosting for `https://live.mujoco.org`.
//!
//! `POST /api/sim/live-bundle` stores a short-lived in-memory bundle of MJCF
//! XML + mesh files behind a 128-bit random URL-safe capability token and
//! returns `{ token, scene_url, live_url, expires_in_secs }`.
//!
//! `GET /api/sim/live-bundle/{token}/{*path}` (and `OPTIONS`) serves files
//! publicly with `Access-Control-Allow-Origin: *` and
//! `Cross-Origin-Resource-Policy: cross-origin` so `live.mujoco.org` (which
//! runs with `COEP: require-corp`) can fetch the model and its binary meshes.

use super::Body;
use crate::auth::{authenticate, bearer_token, cookie_token, ClientIp, PublicBase};
use crate::error::{ApiError, ApiResult};
use crate::state::{Limit, RateLimiter};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::header::{self, HeaderName, HeaderValue};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Maximum concurrent in-memory live bundles before evicting the oldest.
pub const MAX_BUNDLES: usize = 64;
/// Lifetime of a live bundle in seconds (15 minutes).
pub const BUNDLE_TTL_SECS: u64 = 900;
/// Maximum total decoded payload size per bundle (32 MiB).
pub const MAX_BUNDLE_BYTES: usize = 32 * 1024 * 1024;
/// HTTP request body limit for `POST /api/sim/live-bundle` (accommodates base64 overhead).
pub const MAX_BODY_BYTES: usize = 48 * 1024 * 1024;
/// Maximum files permitted inside a single live bundle.
pub const MAX_FILES_PER_BUNDLE: usize = 512;

const CORP_HEADER: HeaderName = HeaderName::from_static("cross-origin-resource-policy");

struct StoredBundle {
    files: HashMap<String, Vec<u8>>,
    created_at: Instant,
    expires_at: Instant,
}

/// Short-lived in-memory store for MuJoCo Live bundles.
#[derive(Clone, Default)]
pub struct SimBundleStore {
    inner: Arc<Mutex<HashMap<String, StoredBundle>>>,
}

impl SimBundleStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, StoredBundle>> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn generate_token() -> String {
        let mut bytes = [0u8; 16];
        rand::fill(&mut bytes[..]);
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
    }

    /// Store a validated bundle with a 128-bit random URL-safe token.
    /// Evicts expired bundles first, then oldest entries if at `MAX_BUNDLES`.
    pub fn insert(&self, files: HashMap<String, Vec<u8>>) -> String {
        self.insert_at(files, Instant::now(), Duration::from_secs(BUNDLE_TTL_SECS))
    }

    fn insert_at(&self, files: HashMap<String, Vec<u8>>, now: Instant, ttl: Duration) -> String {
        let mut map = self.lock();
        map.retain(|_, b| b.expires_at > now);
        while map.len() >= MAX_BUNDLES {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, b)| b.created_at)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            } else {
                break;
            }
        }
        let mut token = Self::generate_token();
        while map.contains_key(&token) {
            token = Self::generate_token();
        }
        map.insert(
            token.clone(),
            StoredBundle {
                files,
                created_at: now,
                expires_at: now + ttl,
            },
        );
        token
    }

    /// Fetch a file from an unexpired bundle. Removes expired bundles lazily.
    pub fn get_file(&self, token: &str, path: &str) -> Option<Vec<u8>> {
        self.get_file_at(token, path, Instant::now())
    }

    fn get_file_at(&self, token: &str, path: &str, now: Instant) -> Option<Vec<u8>> {
        let mut map = self.lock();
        let expired = map.get(token).is_some_and(|b| b.expires_at <= now);
        if expired {
            map.remove(token);
            return None;
        }
        map.get(token)?.files.get(path).cloned()
    }

    /// Number of currently stored bundles (diagnostics/tests).
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Validate a bundle-relative file path (e.g. `scene.xml`, `meshes/link_0.stl`).
/// Rejects path traversal (`..`), absolute paths, backslashes, control chars,
/// and URL query/fragment/percent characters.
pub fn validate_bundle_path(path: &str) -> ApiResult<()> {
    if path.is_empty() || path.len() > 256 {
        return Err(ApiError::bad("bundle file path must be 1..=256 bytes"));
    }
    if path.starts_with('/') || path.ends_with('/') || path.contains('\\') || path.contains(':') {
        return Err(ApiError::bad(format!("invalid bundle file path `{path}`")));
    }
    if path
        .bytes()
        .any(|b| b < 0x20 || b == 0x7f || matches!(b, b'?' | b'#' | b'%'))
    {
        return Err(ApiError::bad(format!(
            "invalid characters in bundle file path `{path}`"
        )));
    }
    for seg in path.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(ApiError::bad(format!("unsafe bundle file path `{path}`")));
        }
    }
    Ok(())
}

fn content_type_for(path: &str) -> &'static str {
    let ext = path
        .rsplit('.')
        .next()
        .filter(|_| path.contains('.'))
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("xml") => "application/xml",
        Some("stl") => "model/stl",
        Some("mjz") | Some("zip") => "application/zip",
        Some("obj") | Some("txt") => "text/plain; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        _ => "application/octet-stream",
    }
}

fn choose_entry(files: &HashMap<String, Vec<u8>>, requested: Option<&str>) -> ApiResult<String> {
    if let Some(entry) = requested {
        validate_bundle_path(entry)?;
        if !files.contains_key(entry) {
            return Err(ApiError::bad(format!(
                "entry file `{entry}` is not present in bundle"
            )));
        }
        return Ok(entry.to_string());
    }
    if files.contains_key("scene.xml") {
        return Ok("scene.xml".to_string());
    }
    let mut keys: Vec<&String> = files.keys().collect();
    keys.sort();
    // Prefer a top-level .xml, then any .xml, then .mjz/.zip, then first file.
    if let Some(k) = keys
        .iter()
        .find(|k| !k.contains('/') && k.to_ascii_lowercase().ends_with(".xml"))
    {
        return Ok((*k).clone());
    }
    if let Some(k) = keys
        .iter()
        .find(|k| k.to_ascii_lowercase().ends_with(".xml"))
    {
        return Ok((*k).clone());
    }
    if let Some(k) = keys.iter().find(|k| {
        let lower = k.to_ascii_lowercase();
        lower.ends_with(".mjz") || lower.ends_with(".zip")
    }) {
        return Ok((*k).clone());
    }
    keys.first()
        .map(|k| (*k).clone())
        .ok_or_else(|| ApiError::bad("files must not be empty"))
}

#[derive(Deserialize)]
pub struct CreateLiveBundleReq {
    pub files: HashMap<String, String>,
    /// Optional entry scene filename (defaults to `scene.xml` or the first `.xml`).
    #[serde(default)]
    pub entry: Option<String>,
}

#[derive(Serialize)]
pub struct CreateLiveBundleResp {
    pub token: String,
    pub scene_url: String,
    pub live_url: String,
    pub expires_in_secs: u64,
}

/// `POST /api/sim/live-bundle`
///
/// Requires an authenticated user, OR an anonymous guest when `guest_geometry`
/// is enabled by the active plugin (rate-limited per client IP).
pub async fn create_live_bundle(
    State(st): State<AppState>,
    PublicBase(base): PublicBase,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Body(req): Body<CreateLiveBundleReq>,
) -> ApiResult<Json<CreateLiveBundleResp>> {
    let authed = match bearer_token(&headers).or_else(|| cookie_token(&headers)) {
        Some(tok) => authenticate(&st, tok).await?,
        None => None,
    };
    if authed.is_none() {
        let guest_ok = st
            .plugin
            .health_extras(&st)
            .await
            .get("guest_geometry")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !guest_ok {
            return Err(ApiError::Unauthorized);
        }
        RateLimiter::new(
            st.state.clone(),
            "sim.live_bundle.guest",
            Limit::new(20, Duration::from_secs(60)),
        )
        .check(&ip)
        .await?;
    }

    if req.files.is_empty() {
        return Err(ApiError::bad("files must not be empty"));
    }
    if req.files.len() > MAX_FILES_PER_BUNDLE {
        return Err(ApiError::bad(format!(
            "too many files in live bundle (max {MAX_FILES_PER_BUNDLE})"
        )));
    }

    let mut decoded: HashMap<String, Vec<u8>> = HashMap::with_capacity(req.files.len());
    let mut total_bytes: usize = 0;

    for (path, content) in req.files {
        validate_bundle_path(&path)?;
        let bytes = if let Some(b64) = content.strip_prefix("base64:") {
            base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| ApiError::bad(format!("invalid base64 for `{path}`: {e}")))?
        } else {
            content.into_bytes()
        };
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_BUNDLE_BYTES {
            return Err(ApiError::TooLarge(format!(
                "live bundle exceeds maximum size of {} MiB",
                MAX_BUNDLE_BYTES / (1024 * 1024)
            )));
        }
        decoded.insert(path, bytes);
    }

    let entry = choose_entry(&decoded, req.entry.as_deref())?;
    let token = st.sim_bundles.insert(decoded);
    let scene_url = format!("{base}/api/sim/live-bundle/{token}/{entry}");
    let live_url = format!("https://live.mujoco.org/?model={}", scene_url);

    Ok(Json(CreateLiveBundleResp {
        token,
        scene_url,
        live_url,
        expires_in_secs: BUNDLE_TTL_SECS,
    }))
}

fn cors_corp_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
            (
                header::ACCESS_CONTROL_ALLOW_ORIGIN,
                HeaderValue::from_static("*"),
            ),
            (CORP_HEADER, HeaderValue::from_static("cross-origin")),
        ],
        json!({ "error": { "code": "not_found", "message": "live bundle file not found" } })
            .to_string(),
    )
        .into_response()
}

/// `GET /api/sim/live-bundle/{token}/{*path}`
///
/// Public read-only access gated by the 128-bit random capability `token`,
/// with CORS + CORP headers required by `https://live.mujoco.org`.
pub async fn get_live_bundle_file(
    State(st): State<AppState>,
    Path((token, raw_path)): Path<(String, String)>,
) -> Response {
    let path = raw_path.strip_prefix('/').unwrap_or(&raw_path);
    if token.is_empty()
        || token.len() > 64
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        || validate_bundle_path(path).is_err()
    {
        return cors_corp_not_found();
    }
    let Some(bytes) = st.sim_bundles.get_file(&token, path) else {
        return cors_corp_not_found();
    };
    let ct = content_type_for(path);
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(ct)),
            (
                header::ACCESS_CONTROL_ALLOW_ORIGIN,
                HeaderValue::from_static("*"),
            ),
            (CORP_HEADER, HeaderValue::from_static("cross-origin")),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=600"),
            ),
        ],
        bytes,
    )
        .into_response()
}

/// `OPTIONS /api/sim/live-bundle/{token}/{*path}`
///
/// CORS preflight response for cross-origin fetches from `https://live.mujoco.org`.
pub async fn options_live_bundle_file() -> Response {
    (
        StatusCode::NO_CONTENT,
        [
            (
                header::ACCESS_CONTROL_ALLOW_ORIGIN,
                HeaderValue::from_static("*"),
            ),
            (
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, HEAD, OPTIONS"),
            ),
            (
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("*"),
            ),
            (
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static("600"),
            ),
            (CORP_HEADER, HeaderValue::from_static("cross-origin")),
        ],
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_validation_blocks_traversal_and_allows_nested_assets() {
        assert!(validate_bundle_path("scene.xml").is_ok());
        assert!(validate_bundle_path("robot.xml").is_ok());
        assert!(validate_bundle_path("meshes/link_0.stl").is_ok());
        assert!(validate_bundle_path("assets/sub/arm-1.mjz").is_ok());

        for bad in [
            "",
            "/scene.xml",
            "scene.xml/",
            "../secret.xml",
            "meshes/../secret.stl",
            "./scene.xml",
            "meshes//link.stl",
            "meshes\\link.stl",
            "C:scene.xml",
            "scene.xml?x=1",
            "scene.xml#top",
            "scene%2e%2e.xml",
            "bad\0name.xml",
        ] {
            assert!(
                validate_bundle_path(bad).is_err(),
                "expected `{bad}` to be rejected"
            );
        }
    }

    #[test]
    fn store_ttl_and_lru_eviction() {
        let store = SimBundleStore::new();
        let t0 = Instant::now();
        let tok0 = store.insert_at(
            HashMap::from([("scene.xml".into(), b"<mujoco/>".to_vec())]),
            t0,
            Duration::from_secs(10),
        );
        assert_eq!(tok0.len(), 22);
        assert_eq!(
            store.get_file_at(&tok0, "scene.xml", t0 + Duration::from_secs(5)),
            Some(b"<mujoco/>".to_vec())
        );
        assert_eq!(
            store.get_file_at(&tok0, "scene.xml", t0 + Duration::from_secs(11)),
            None
        );

        // Fill past MAX_BUNDLES: oldest entry evicted cleanly.
        let mut tokens = Vec::new();
        for i in 0..(MAX_BUNDLES + 3) {
            let tok = store.insert_at(
                HashMap::from([("scene.xml".into(), format!("m{i}").into_bytes())]),
                t0 + Duration::from_millis(i as u64),
                Duration::from_secs(900),
            );
            tokens.push(tok);
        }
        assert_eq!(store.len(), MAX_BUNDLES);
        assert!(store
            .get_file_at(&tokens[0], "scene.xml", t0 + Duration::from_secs(1))
            .is_none());
        assert!(store
            .get_file_at(
                tokens.last().unwrap(),
                "scene.xml",
                t0 + Duration::from_secs(1)
            )
            .is_some());
    }

    #[test]
    fn content_types_match_mujoco_assets() {
        assert_eq!(content_type_for("scene.xml"), "application/xml");
        assert_eq!(content_type_for("meshes/link_0.STL"), "model/stl");
        assert_eq!(content_type_for("bundle.mjz"), "application/zip");
        assert_eq!(content_type_for("bundle.zip"), "application/zip");
        assert_eq!(content_type_for("raw.bin"), "application/octet-stream");
    }

    #[tokio::test]
    async fn live_bundle_http_cors_corp_and_auth() {
        use crate::plugin::CloudPlugin;
        use std::any::Any;
        use std::future::Future;
        use std::pin::Pin;

        #[derive(Clone, Copy)]
        struct GuestPlugin(bool);

        impl CloudPlugin for GuestPlugin {
            fn as_any(&self) -> &dyn Any {
                self
            }
            fn health_extras<'a>(
                &'a self,
                _state: &'a AppState,
            ) -> Pin<Box<dyn Future<Output = serde_json::Map<String, Value>> + Send + 'a>>
            {
                let guest = self.0;
                Box::pin(async move {
                    let mut m = serde_json::Map::new();
                    m.insert("guest_geometry".into(), Value::Bool(guest));
                    m
                })
            }
        }

        // 1. Default server (guest_geometry = false): unauthenticated POST is rejected with 401.
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = crate::Config::for_tests(dir.path().join("a.db"));
        cfg.disable_mcp = true;
        cfg.allowed_origins = vec!["http://localhost:5173".into()];
        let srv = crate::start(cfg).await.unwrap();
        let base = srv.url();
        let client = reqwest::Client::new();

        let res = client
            .post(format!("{base}/api/sim/live-bundle"))
            .json(&json!({ "files": { "scene.xml": "<mujoco/>" } }))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // Register a user to get a session bearer/cookie token.
        let reg = client
            .post(format!("{base}/api/auth/register"))
            .json(&json!({
                "email": "sim@example.com",
                "password": "Password1234!",
                "name": "Sim User"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(reg.status(), StatusCode::CREATED);
        let reg_body: Value = reg.json().await.unwrap();
        let session_token = reg_body["token"].as_str().unwrap().to_string();

        // Reject path traversal in POST.
        let bad = client
            .post(format!("{base}/api/sim/live-bundle"))
            .bearer_auth(&session_token)
            .json(&json!({ "files": { "../evil.xml": "<mujoco/>" } }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        // Create bundle with XML + base64 binary STL.
        let stl_bytes = b"solid_binary_payload_1234";
        let stl_b64 = format!(
            "base64:{}",
            base64::engine::general_purpose::STANDARD.encode(stl_bytes)
        );
        let created = client
            .post(format!("{base}/api/sim/live-bundle"))
            .bearer_auth(&session_token)
            .json(&json!({
                "files": {
                    "scene.xml": "<mujoco model=\"arm\"/>",
                    "meshes/link_0.stl": stl_b64,
                }
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(created.status(), StatusCode::OK);
        let body: Value = created.json().await.unwrap();
        let token = body["token"].as_str().unwrap();
        let scene_url = body["scene_url"].as_str().unwrap();
        let live_url = body["live_url"].as_str().unwrap();
        assert_eq!(body["expires_in_secs"], BUNDLE_TTL_SECS);
        assert!(scene_url.ends_with(&format!("/api/sim/live-bundle/{token}/scene.xml")));
        assert_eq!(
            live_url,
            format!("https://live.mujoco.org/?model={scene_url}")
        );

        // CORS preflight OPTIONS from https://live.mujoco.org (not in allowed_origins!).
        let opt = client
            .request(reqwest::Method::OPTIONS, scene_url)
            .header("Origin", "https://live.mujoco.org")
            .header("Access-Control-Request-Method", "GET")
            .send()
            .await
            .unwrap();
        assert_eq!(opt.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            opt.headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            opt.headers()
                .get("cross-origin-resource-policy")
                .and_then(|v| v.to_str().ok()),
            Some("cross-origin")
        );

        // Public GET for XML with Origin: https://live.mujoco.org.
        let xml_res = client
            .get(scene_url)
            .header("Origin", "https://live.mujoco.org")
            .send()
            .await
            .unwrap();
        assert_eq!(xml_res.status(), StatusCode::OK);
        assert_eq!(
            xml_res
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("application/xml")
        );
        assert_eq!(
            xml_res
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            xml_res
                .headers()
                .get("cross-origin-resource-policy")
                .and_then(|v| v.to_str().ok()),
            Some("cross-origin")
        );
        assert_eq!(
            xml_res
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("private, max-age=600")
        );
        assert_eq!(xml_res.text().await.unwrap(), "<mujoco model=\"arm\"/>");

        // Public GET for binary STL asset.
        let stl_url = format!("{base}/api/sim/live-bundle/{token}/meshes/link_0.stl");
        let stl_res = client
            .get(&stl_url)
            .header("Origin", "https://live.mujoco.org")
            .send()
            .await
            .unwrap();
        assert_eq!(stl_res.status(), StatusCode::OK);
        assert_eq!(
            stl_res
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("model/stl")
        );
        assert_eq!(stl_res.bytes().await.unwrap().as_ref(), stl_bytes);

        // Missing file returns 404 with CORS+CORP headers.
        let miss = client
            .get(format!("{base}/api/sim/live-bundle/{token}/nope.xml"))
            .header("Origin", "https://live.mujoco.org")
            .send()
            .await
            .unwrap();
        assert_eq!(miss.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            miss.headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            miss.headers()
                .get("cross-origin-resource-policy")
                .and_then(|v| v.to_str().ok()),
            Some("cross-origin")
        );

        srv.shutdown().await;

        // 2. Server with guest_geometry = true allows unauthenticated guest bundle creation.
        let mut cfg2 = crate::Config::for_tests(dir.path().join("b.db"));
        cfg2.disable_mcp = true;
        let srv2 = crate::start_with_plugin(
            cfg2,
            Arc::new(crate::NoopGeometry),
            Arc::new(GuestPlugin(true)),
        )
        .await
        .unwrap();
        let guest_res = client
            .post(format!("{}/api/sim/live-bundle", srv2.url()))
            .json(&json!({ "files": { "robot.xml": "<mujoco/>" } }))
            .send()
            .await
            .unwrap();
        assert_eq!(guest_res.status(), StatusCode::OK);
        let gb: Value = guest_res.json().await.unwrap();
        assert!(gb["scene_url"].as_str().unwrap().ends_with("/robot.xml"));
        srv2.shutdown().await;
    }
}
