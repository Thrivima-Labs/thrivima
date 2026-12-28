//! Off-the-shelf (COTS) component catalog search, part metadata, and
//! disk-cached, SSRF-safe 3D STEP fetching into a document's blob store.
//!
//! Backed by the open-source MIT-licensed `step.parts` canonical STEP catalog
//! (`https://api.step.parts/v1/parts`, 16,800+ parts) plus verified public
//! HTTPS STEP/IGES/STL URLs. Every download is validated for SSRF, size
//! (`MAX_COTS_BYTES`), optional SHA-256 integrity, and CAD file signature, then
//! persisted into the document blob store and analyzed by the geometry kernel
//! in a single round-trip.

use super::{audit, blobs::sanitize_file_name, load_doc, require};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::store::{blobs, cots_platforms::{self, CotsPlatform}};
use crate::webhooks::{parse_target, read_body_limited, ssrf_checked_client};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::Json;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const STEP_PARTS_API_BASE: &str = "https://api.step.parts/v1";
/// Largest COTS CAD file accepted (25 MB).
const MAX_COTS_BYTES: usize = 25 * 1024 * 1024;
/// Largest JSON metadata answer accepted from upstream catalog (2 MB).
const MAX_META_BYTES: usize = 2 * 1024 * 1024;
/// Largest vendor HTML product page accepted for URL inspection (3 MB).
const MAX_PAGE_BYTES: usize = 3 * 1024 * 1024;
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const PART_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const INSPECT_CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const SEARCH_CACHE_CAP: usize = 128;
const PART_CACHE_CAP: usize = 256;
const INSPECT_CACHE_CAP: usize = 128;
const MAX_REDIRECTS: usize = 4;

/// Allowed download hosts for canonical `step.parts` STEP URLs (including GitHub LFS redirects).
const STEP_PARTS_ALLOWED_HOSTS: &[&str] = &[
    "media.githubusercontent.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "github.com",
    "files.step.parts",
    "api.step.parts",
];

#[derive(Clone)]
struct CacheEntry<T> {
    value: T,
    expires: Instant,
}

static SEARCH_CACHE: OnceLock<Mutex<HashMap<String, CacheEntry<Value>>>> = OnceLock::new();
static PART_CACHE: OnceLock<Mutex<HashMap<String, CacheEntry<CotsPartMeta>>>> = OnceLock::new();
static INSPECT_CACHE: OnceLock<Mutex<HashMap<String, CacheEntry<Value>>>> = OnceLock::new();
static VENDOR_SEARCH_CACHE: OnceLock<Mutex<HashMap<String, CacheEntry<Value>>>> = OnceLock::new();

fn search_cache() -> &'static Mutex<HashMap<String, CacheEntry<Value>>> {
    SEARCH_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn part_cache() -> &'static Mutex<HashMap<String, CacheEntry<CotsPartMeta>>> {
    PART_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn inspect_cache() -> &'static Mutex<HashMap<String, CacheEntry<Value>>> {
    INSPECT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn vendor_search_cache() -> &'static Mutex<HashMap<String, CacheEntry<Value>>> {
    VENDOR_SEARCH_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_get<T: Clone>(cache: &Mutex<HashMap<String, CacheEntry<T>>>, key: &str) -> Option<T> {
    let mut map = cache.lock().ok()?;
    let now = Instant::now();
    if let Some(entry) = map.get(key) {
        if entry.expires > now {
            return Some(entry.value.clone());
        }
    }
    map.remove(key);
    None
}

fn cache_put<T: Clone>(
    cache: &Mutex<HashMap<String, CacheEntry<T>>>,
    cap: usize,
    ttl: Duration,
    key: String,
    value: T,
) {
    if let Ok(mut map) = cache.lock() {
        let now = Instant::now();
        if map.len() >= cap {
            map.retain(|_, v| v.expires > now);
            if map.len() >= cap {
                if let Some(oldest_k) = map
                    .iter()
                    .min_by_key(|(_, v)| v.expires)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_k);
                }
            }
        }
        map.insert(
            key,
            CacheEntry {
                value,
                expires: now + ttl,
            },
        );
    }
}

/// Validate a `step.parts` catalog part identifier (`[a-zA-Z0-9._-]`, 1..=128 chars, no `..`).
pub fn validate_part_id(raw: &str) -> ApiResult<&str> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 128 {
        return Err(ApiError::bad("part_id must be 1 to 128 characters"));
    }
    if id.contains("..")
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    {
        return Err(ApiError::bad(
            "part_id may only contain ASCII letters, digits, '_', '-', and '.'",
        ));
    }
    Ok(id)
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Directory on disk for caching verified STEP downloads by SHA-256.
fn cots_cache_dir(st: &AppState) -> PathBuf {
    let base = st
        .config
        .data_dir
        .clone()
        .or_else(|| {
            st.config
                .db
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(FsPath::to_path_buf)
        })
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("cots-cache")
}

/// Verify that downloaded bytes match a supported CAD file format (STEP, IGES, or STL).
pub fn verify_cad_bytes(bytes: &[u8], file_name: &str, require_step: bool) -> ApiResult<()> {
    if bytes.is_empty() {
        return Err(ApiError::bad("downloaded CAD file is empty"));
    }
    let head_len = bytes.len().min(2048);
    let head = String::from_utf8_lossy(&bytes[..head_len]);
    let is_step = head.contains("ISO-10303-21;");
    if require_step {
        if !is_step {
            return Err(ApiError::upstream(
                "downloaded file is not a valid ISO-10303-21 STEP file",
            ));
        }
        return Ok(());
    }
    if is_step {
        return Ok(());
    }
    let lower = file_name.to_ascii_lowercase();
    let is_iges = (lower.ends_with(".igs") || lower.ends_with(".iges"))
        && head.lines().take(10).any(|l| {
            let b = l.as_bytes();
            b.len() >= 73 && b[72] == b'S'
        });
    if is_iges {
        return Ok(());
    }
    let is_stl = lower.ends_with(".stl")
        && (head.trim_start().starts_with("solid") || bytes.len() >= 84);
    if is_stl {
        return Ok(());
    }
    Err(ApiError::bad(
        "the URL did not return a recognized STEP (ISO-10303-21), IGES, or STL CAD file",
    ))
}

fn host_is_step_parts_allowed(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    STEP_PARTS_ALLOWED_HOSTS
        .iter()
        .any(|allowed| h == *allowed || h.ends_with(&format!(".{allowed}")))
}

/// Perform an HTTPS-only, SSRF-checked GET following up to `MAX_REDIRECTS` redirects,
/// re-validating DNS and IP ranges at every hop.
async fn safe_https_get(
    initial_url: &str,
    max_bytes: usize,
    timeout: Duration,
    restrict_hosts: bool,
    what: &str,
) -> ApiResult<Vec<u8>> {
    let mut url = parse_target(initial_url).map_err(|e| ApiError::bad(e.to_string()))?;
    for hop in 0..=MAX_REDIRECTS {
        if url.scheme() != "https" {
            return Err(ApiError::bad("only https:// URLs are allowed"));
        }
        if restrict_hosts && !host_is_step_parts_allowed(&url) {
            return Err(ApiError::upstream(format!(
                "refusing unexpected catalog download host: {}",
                url.host_str().unwrap_or("<none>")
            )));
        }
        let client = ssrf_checked_client(&url, false, timeout).await?;
        let mut resp = client
            .get(url.clone())
            .header(header::ACCEPT, "*/*")
            .send()
            .await
            .map_err(|e| ApiError::upstream(format!("failed to fetch {what}: {e}")))?;

        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err(ApiError::upstream(format!("too many redirects fetching {what}")));
            }
            let loc = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| ApiError::upstream(format!("redirect without Location for {what}")))?;
            url = url
                .join(loc)
                .map_err(|_| ApiError::upstream(format!("invalid redirect URL for {what}")))?;
            continue;
        }
        if !status.is_success() {
            return Err(ApiError::upstream(format!(
                "upstream returned HTTP {} for {what}",
                status.as_u16()
            )));
        }
        return read_body_limited(&mut resp, max_bytes, what).await;
    }
    Err(ApiError::upstream(format!("too many redirects fetching {what}")))
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CotsPartMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub family: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub standard: Option<String>,
    #[serde(default)]
    pub attributes: Value,
    #[serde(rename = "stepUrl", alias = "step_url", default)]
    pub step_url: String,
    #[serde(rename = "pngUrl", alias = "png_url", default)]
    pub png_url: Option<String>,
    #[serde(rename = "glbUrl", alias = "glb_url", default)]
    pub glb_url: Option<String>,
    #[serde(rename = "pageUrl", alias = "page_url", default)]
    pub page_url: Option<String>,
    #[serde(rename = "productPage", alias = "product_page", default)]
    pub product_page: Option<String>,
    #[serde(rename = "byteSize", alias = "byte_size", default)]
    pub byte_size: Option<u64>,
    #[serde(default)]
    pub sha256: Option<String>,
}

impl CotsPartMeta {
    fn to_public_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "category": self.category,
            "family": self.family,
            "tags": self.tags,
            "aliases": self.aliases,
            "standard": self.standard,
            "attributes": self.attributes,
            "png_url": self.png_url,
            "glb_url": self.glb_url,
            "page_url": self.page_url,
            "product_page": self.product_page,
            "byte_size": self.byte_size,
            "sha256": self.sha256,
            "catalog": "step.parts",
            "license": "MIT",
        })
    }
}

async fn fetch_step_parts_meta(part_id: &str) -> ApiResult<CotsPartMeta> {
    let id = validate_part_id(part_id)?;
    if let Some(hit) = cache_get(part_cache(), id) {
        return Ok(hit);
    }
    let url = format!("{STEP_PARTS_API_BASE}/parts/{id}");
    let bytes = safe_https_get(&url, MAX_META_BYTES, Duration::from_secs(12), true, "COTS part metadata").await?;
    let meta: CotsPartMeta = serde_json::from_slice(&bytes)
        .map_err(|e| ApiError::upstream(format!("invalid COTS part metadata JSON: {e}")))?;
    if meta.step_url.is_empty() {
        return Err(ApiError::upstream(format!(
            "catalog part '{id}' has no STEP download URL"
        )));
    }
    cache_put(part_cache(), PART_CACHE_CAP, PART_CACHE_TTL, id.to_string(), meta.clone());
    Ok(meta)
}

#[derive(Debug, Deserialize, Default)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub family: Option<String>,
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub page_size: Option<u32>,
}

/// `GET /api/cots/search?q=&category=&family=&page=&page_size=`
pub async fn search(
    State(st): State<AppState>,
    a: AuthUser,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<Value>> {
    // Respect user's ON/OFF toggle for the built-in step.parts catalog.
    let uid = a.user.id.clone();
    let platforms = st
        .db
        .call(move |c| cots_platforms::list_for_user(c, &uid))
        .await?;
    if let Some(sp) = platforms.iter().find(|p| p.slug == "step_parts") {
        if !sp.enabled {
            return Ok(Json(json!({
                "catalog": { "name": "step.parts", "license": "MIT", "part_count": 0, "disabled": true },
                "page": 1,
                "page_size": 0,
                "total": 0,
                "total_pages": 0,
                "has_next_page": false,
                "items": [],
                "note": "step.parts catalog is toggled OFF in your Platforms settings.",
            })));
        }
    }

    let query = q.q.unwrap_or_default().trim().to_string();
    let category = q.category.unwrap_or_default().trim().to_string();
    let family = q.family.unwrap_or_default().trim().to_string();
    let page = q.page.unwrap_or(1).clamp(1, 500);
    let page_size = q.page_size.unwrap_or(20).clamp(1, 50);

    let cache_key = format!("q={query}|c={category}|f={family}|p={page}|n={page_size}");
    if let Some(hit) = cache_get(search_cache(), &cache_key) {
        return Ok(Json(hit));
    }

    let mut url = Url::parse(&format!("{STEP_PARTS_API_BASE}/parts"))
        .map_err(|e| ApiError::internal(e.to_string()))?;
    {
        let mut pairs = url.query_pairs_mut();
        if !query.is_empty() {
            pairs.append_pair("q", &query);
        }
        if !category.is_empty() {
            pairs.append_pair("category", &category);
        }
        if !family.is_empty() {
            pairs.append_pair("family", &family);
        }
        pairs.append_pair("page", &page.to_string());
        pairs.append_pair("pageSize", &page_size.to_string());
    }

    let bytes = safe_https_get(
        url.as_str(),
        MAX_META_BYTES,
        Duration::from_secs(12),
        true,
        "COTS catalog search",
    )
    .await?;
    let raw: Value = serde_json::from_slice(&bytes)
        .map_err(|e| ApiError::upstream(format!("invalid COTS search JSON: {e}")))?;

    let items: Vec<Value> = raw
        .get("items")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| serde_json::from_value::<CotsPartMeta>(item.clone()).ok())
                .map(|m| {
                    cache_put(part_cache(), PART_CACHE_CAP, PART_CACHE_TTL, m.id.clone(), m.clone());
                    m.to_public_json()
                })
                .collect()
        })
        .unwrap_or_default();

    let out = json!({
        "catalog": {
            "name": "step.parts",
            "license": "MIT",
            "part_count": raw.pointer("/catalog/partCount").and_then(|v| v.as_u64()).unwrap_or(0),
            "last_modified": raw.pointer("/catalog/lastModified").cloned().unwrap_or(Value::Null),
        },
        "page": raw.get("page").and_then(|v| v.as_u64()).unwrap_or(page as u64),
        "page_size": raw.get("pageSize").and_then(|v| v.as_u64()).unwrap_or(page_size as u64),
        "total": raw.get("total").and_then(|v| v.as_u64()).unwrap_or(items.len() as u64),
        "total_pages": raw.get("totalPages").and_then(|v| v.as_u64()).unwrap_or(1),
        "has_next_page": raw.get("hasNextPage").and_then(|v| v.as_bool()).unwrap_or(false),
        "items": items,
    });
    cache_put(search_cache(), SEARCH_CACHE_CAP, SEARCH_CACHE_TTL, cache_key, out.clone());
    Ok(Json(out))
}

/// `GET /api/cots/parts/{part_id}`
pub async fn get_part(_a: AuthUser, Path(part_id): Path<String>) -> ApiResult<Json<Value>> {
    let meta = fetch_step_parts_meta(&part_id).await?;
    Ok(Json(meta.to_public_json()))
}

#[derive(Debug, Deserialize)]
pub struct CotsFetchReq {
    /// Canonical `step.parts` part id (e.g. `bearing_608zz`, `raspberry_pi_5`).
    #[serde(default)]
    pub part_id: Option<String>,
    /// Direct public HTTPS URL to a STEP, IGES, or STL CAD file.
    #[serde(default)]
    pub url: Option<String>,
    /// Optional filename override (defaults to `{part_id}.step` or URL basename).
    #[serde(default)]
    pub file_name: Option<String>,
    /// Heal geometry during analysis (default true).
    #[serde(default)]
    pub heal: Option<bool>,
}

fn read_cached_step(dir: &FsPath, sha256: &str) -> Option<Vec<u8>> {
    if !is_valid_sha256_hex(sha256) {
        return None;
    }
    let path = dir.join(format!("{}.step", sha256.to_ascii_lowercase()));
    let data = std::fs::read(&path).ok()?;
    if sha256_hex(&data).eq_ignore_ascii_case(sha256) {
        Some(data)
    } else {
        let _ = std::fs::remove_file(&path);
        None
    }
}

fn write_cached_step(dir: &FsPath, sha256: &str, bytes: &[u8]) {
    if !is_valid_sha256_hex(sha256) {
        return;
    }
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let final_path = dir.join(format!("{}.step", sha256.to_ascii_lowercase()));
    let tmp_path = dir.join(format!(
        ".{}.{}.tmp",
        sha256.to_ascii_lowercase(),
        std::process::id()
    ));
    if std::fs::write(&tmp_path, bytes).is_ok() {
        let _ = std::fs::rename(&tmp_path, &final_path);
    }
}

fn filename_from_url(raw_url: &str) -> String {
    Url::parse(raw_url)
        .ok()
        .and_then(|u| {
            u.path_segments()
                .and_then(|mut s| s.next_back())
                .map(str::to_string)
        })
        .and_then(|s| sanitize_file_name(&s))
        .unwrap_or_else(|| "cots-part.step".to_string())
}

/// `POST /api/documents/{id}/cots/fetch`: fetch a COTS 3D STEP/IGES/STL file into the
/// document's blob store and analyze it with the geometry kernel. Editors only.
pub async fn fetch_into_document(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Json(req): Json<CotsFetchReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to import off-the-shelf components",
    )?;

    let part_id = req
        .part_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let direct_url = req
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if part_id.is_some() == direct_url.is_some() {
        return Err(ApiError::bad(
            "provide either part_id (from /api/cots/search) or url (public https:// CAD file)",
        ));
    }

    let heal = req.heal.unwrap_or(true);
    let (data, file_name, cached, part_json): (Vec<u8>, String, bool, Value) =
        if let Some(pid) = part_id {
            let meta = fetch_step_parts_meta(pid).await?;
            let cache_dir = cots_cache_dir(&st);
            let expected_sha = meta
                .sha256
                .as_deref()
                .filter(|s| is_valid_sha256_hex(s));

            let (bytes, was_cached) = if let Some(sha) = expected_sha {
                let dir = cache_dir.clone();
                let sha_owned = sha.to_string();
                let hit = tokio::task::spawn_blocking(move || read_cached_step(&dir, &sha_owned))
                    .await
                    .ok()
                    .flatten();
                if let Some(b) = hit {
                    (b, true)
                } else {
                    let b = safe_https_get(
                        &meta.step_url,
                        MAX_COTS_BYTES,
                        Duration::from_secs(45),
                        true,
                        &format!("STEP for {}", meta.id),
                    )
                    .await?;
                    let actual = sha256_hex(&b);
                    if !actual.eq_ignore_ascii_case(sha) {
                        return Err(ApiError::upstream(format!(
                            "STEP integrity check failed for '{}' (sha256 mismatch)",
                            meta.id
                        )));
                    }
                    verify_cad_bytes(&b, &format!("{}.step", meta.id), true)?;
                    let dir_w = cache_dir.clone();
                    let sha_w = sha.to_string();
                    let b_w = b.clone();
                    let _ = tokio::task::spawn_blocking(move || write_cached_step(&dir_w, &sha_w, &b_w)).await;
                    (b, false)
                }
            } else {
                let b = safe_https_get(
                    &meta.step_url,
                    MAX_COTS_BYTES,
                    Duration::from_secs(45),
                    true,
                    &format!("STEP for {}", meta.id),
                )
                .await?;
                verify_cad_bytes(&b, &format!("{}.step", meta.id), true)?;
                (b, false)
            };

            let fname = req
                .file_name
                .as_deref()
                .and_then(sanitize_file_name)
                .unwrap_or_else(|| format!("{}.step", meta.id));
            (bytes, fname, was_cached, meta.to_public_json())
        } else {
            let raw_url = direct_url.unwrap();
            let fname = req
                .file_name
                .as_deref()
                .and_then(sanitize_file_name)
                .unwrap_or_else(|| filename_from_url(raw_url));
            let bytes = safe_https_get(
                raw_url,
                MAX_COTS_BYTES,
                Duration::from_secs(45),
                false,
                "COTS CAD URL",
            )
            .await?;
            verify_cad_bytes(&bytes, &fname, false)?;
            (
                bytes,
                fname,
                false,
                json!({
                    "id": null,
                    "name": req.file_name.as_deref().unwrap_or("Imported COTS part"),
                    "source_url": raw_url,
                    "catalog": "url",
                }),
            )
        };

    let t0 = Instant::now();
    let (did, uid, n) = (id.clone(), ctx.uid().to_string(), file_name.clone());
    let data_arc = Arc::new(data);
    let data_for_db = Arc::clone(&data_arc);
    let (blob, added) = st
        .db
        .call(move |c| blobs::put(c, &did, &n, &data_for_db, &uid))
        .await?;

    let mut analysis = st
        .geometry
        .analyze(&blob.hash, &blob.name, data_arc, heal)
        .await
        .map_err(|e| match e {
            crate::geometry::GeometryError::Failed(m) => ApiError::bad(m),
            e => ApiError::internal(e),
        })?;
    analysis["hash"] = json!(blob.hash);
    analysis["analyze_ms"] = json!(t0.elapsed().as_millis() as u64);

    if added {
        audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "document.cots_import",
            "document",
            Some(id),
            &ctx.ip,
            json!({
                "hash": blob.hash,
                "name": blob.name,
                "size": blob.size,
                "part_id": part_id,
                "cached": cached,
            }),
        )
        .await?;
    }

    Ok(Json(json!({
        "hash": blob.hash,
        "name": blob.name,
        "size": blob.size,
        "mime": blob.mime,
        "cached": cached,
        "part": part_json,
        "analysis": analysis,
    })))
}

// ---------------------------------------------------------------------------
// Vendor Product URL Inspector (`POST /api/cots/inspect-url`)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct InspectUrlReq {
    pub url: String,
}

fn detect_vendor(host: &str) -> String {
    let h = host.to_ascii_lowercase();
    let known: &[(&str, &str)] = &[
        ("robu.in", "Robu.in"),
        ("sharvielectronics.com", "Sharvi Electronics"),
        ("robocraze.com", "Robocraze"),
        ("evelta.com", "Evelta"),
        ("electronicscomp.com", "ElectronicsComp"),
        ("quartzcomponents.com", "Quartz Components"),
        ("element14.com", "Element14"),
        ("farnell.com", "Farnell"),
        ("newark.com", "Newark"),
        ("digikey.", "DigiKey"),
        ("mouser.", "Mouser"),
        ("rs-online.com", "RS Components"),
        ("igus.", "igus"),
        ("misumi", "MISUMI"),
        ("mcmaster.com", "McMaster-Carr"),
        ("pololu.com", "Pololu"),
        ("adafruit.com", "Adafruit"),
        ("sparkfun.com", "SparkFun"),
        ("waveshare.com", "Waveshare"),
        ("dfrobot.com", "DFRobot"),
        ("seeedstudio.com", "Seeed Studio"),
        ("step.parts", "step.parts"),
        ("github.com", "GitHub"),
        ("githubusercontent.com", "GitHub"),
    ];
    for (needle, label) in known {
        if h.contains(needle) {
            return (*label).to_string();
        }
    }
    h.strip_prefix("www.").unwrap_or(&h).to_string()
}

fn url_extension_lower(url: &Url) -> String {
    let path = url.path().to_ascii_lowercase();
    path.rsplit('.')
        .next()
        .filter(|ext| ext.len() <= 8 && ext.bytes().all(|b| b.is_ascii_alphanumeric()))
        .unwrap_or("")
        .to_string()
}

fn is_direct_cad_url(url: &Url) -> bool {
    matches!(
        url_extension_lower(url).as_str(),
        "step" | "stp" | "p21" | "iges" | "igs" | "stl"
    )
}

fn decode_html_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(rel) = s[i..].find(';') {
                if rel <= 10 {
                    let ent = &s[i + 1..i + rel];
                    let decoded = match ent {
                        "amp" => Some("&".to_string()),
                        "lt" => Some("<".to_string()),
                        "gt" => Some(">".to_string()),
                        "quot" => Some("\"".to_string()),
                        "apos" | "#39" | "#x27" => Some("'".to_string()),
                        "nbsp" | "#160" => Some(" ".to_string()),
                        "times" | "#215" => Some("×".to_string()),
                        "deg" | "#176" => Some("°".to_string()),
                        "plusmn" | "#177" => Some("±".to_string()),
                        "ndash" | "#8211" => Some("–".to_string()),
                        "mdash" | "#8212" => Some("—".to_string()),
                        "rupee" | "#8377" => Some("₹".to_string()),
                        _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                            u32::from_str_radix(&ent[2..], 16)
                                .ok()
                                .and_then(char::from_u32)
                                .map(|c| c.to_string())
                        }
                        _ if ent.starts_with('#') => ent[1..]
                            .parse::<u32>()
                            .ok()
                            .and_then(char::from_u32)
                            .map(|c| c.to_string()),
                        _ => None,
                    };
                    if let Some(rep) = decoded {
                        out.push_str(&rep);
                        i += rel + 1;
                        continue;
                    }
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn strip_html_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() / 2);
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => {
                in_tag = true;
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = decode_html_entities(&out);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn remove_tag_blocks(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find(&open_pat) {
        let start = pos + rel;
        out.push_str(&html[pos..start]);
        if let Some(end_rel) = lower[start..].find(&close_pat) {
            pos = start + end_rel + close_pat.len();
        } else {
            pos = html.len();
            break;
        }
    }
    if pos < html.len() {
        out.push_str(&html[pos..]);
    }
    out
}

fn extract_tag_inner(html: &str, tag: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let start = lower.find(&open)?;
    let gt = lower[start..].find('>')? + start + 1;
    let end = lower[gt..].find(&close)? + gt;
    let text = strip_html_tags(&html[gt..end]);
    if text.is_empty() { None } else { Some(text) }
}

fn extract_attr(tag_html: &str, attr_name: &str) -> Option<String> {
    let lower = tag_html.to_ascii_lowercase();
    let needle = format!("{attr_name}=");
    let mut search_from = 0;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let idx = search_from + rel;
        let prev_ok = idx == 0
            || matches!(
                lower.as_bytes()[idx - 1],
                b' ' | b'\t' | b'\n' | b'\r' | b'<'
            );
        let val_start = idx + needle.len();
        if !prev_ok || val_start >= tag_html.len() {
            search_from = val_start;
            continue;
        }
        let rest = &tag_html[val_start..];
        let mut chars = rest.chars();
        let first = chars.next()?;
        if first == '"' || first == '\'' {
            let inner = &rest[1..];
            let end = inner.find(first)?;
            return Some(decode_html_entities(&inner[..end]).trim().to_string());
        } else {
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '>')
                .unwrap_or(rest.len());
            return Some(decode_html_entities(&rest[..end]).trim().to_string());
        }
    }
    None
}

fn extract_meta_tags(html: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<meta") {
        let start = pos + rel;
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        let key = extract_attr(tag, "property")
            .or_else(|| extract_attr(tag, "name"))
            .map(|s| s.to_ascii_lowercase());
        let content = extract_attr(tag, "content");
        if let (Some(k), Some(v)) = (key, content) {
            if !v.is_empty() {
                map.entry(k).or_insert(v);
            }
        }
        pos = start + end_rel + 1;
    }
    map
}

fn jsonld_type_is_product(v: &Value) -> bool {
    match v.get("@type") {
        Some(Value::String(s)) => s.eq_ignore_ascii_case("product"),
        Some(Value::Array(arr)) => arr
            .iter()
            .any(|x| x.as_str().is_some_and(|s| s.eq_ignore_ascii_case("product"))),
        _ => false,
    }
}

fn find_jsonld_product(v: &Value) -> Option<&Value> {
    match v {
        Value::Object(map) => {
            if jsonld_type_is_product(v) {
                return Some(v);
            }
            if let Some(graph) = map.get("@graph") {
                if let Some(found) = find_jsonld_product(graph) {
                    return Some(found);
                }
            }
            for child in map.values() {
                if let Some(found) = find_jsonld_product(child) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => arr.iter().find_map(find_jsonld_product),
        _ => None,
    }
}

#[derive(Default)]
struct JsonLdProduct {
    name: Option<String>,
    sku: Option<String>,
    mpn: Option<String>,
    brand: Option<String>,
    description: Option<String>,
    image: Option<String>,
    price: Option<f64>,
    currency: Option<String>,
    availability: Option<String>,
}

fn extract_jsonld_product(html: &str) -> JsonLdProduct {
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<script") {
        let start = pos + rel;
        let Some(gt_rel) = lower[start..].find('>') else {
            break;
        };
        let open_tag = &html[start..=start + gt_rel];
        let body_start = start + gt_rel + 1;
        let Some(close_rel) = lower[body_start..].find("</script>") else {
            break;
        };
        let body_end = body_start + close_rel;
        pos = body_end + 9;
        let is_ld = open_tag
            .to_ascii_lowercase()
            .contains("application/ld+json");
        if !is_ld {
            continue;
        }
        let raw_json = html[body_start..body_end].trim();
        let Ok(parsed) = serde_json::from_str::<Value>(raw_json) else {
            continue;
        };
        let Some(prod) = find_jsonld_product(&parsed) else {
            continue;
        };
        let str_field = |obj: &Value, k: &str| {
            obj.get(k)
                .and_then(|v| v.as_str())
                .map(|s| decode_html_entities(s).trim().to_string())
                .filter(|s| !s.is_empty())
        };
        let brand = prod.get("brand").and_then(|b| {
            b.as_str()
                .map(|s| s.trim().to_string())
                .or_else(|| str_field(b, "name"))
        });
        let image = prod.get("image").and_then(|img| match img {
            Value::String(s) => Some(s.clone()),
            Value::Array(arr) => arr.first().and_then(|x| {
                x.as_str()
                    .map(str::to_string)
                    .or_else(|| str_field(x, "url"))
            }),
            Value::Object(_) => str_field(img, "url"),
            _ => None,
        });
        let offer = prod.get("offers").and_then(|o| match o {
            Value::Array(arr) => arr.first(),
            Value::Object(_) => Some(o),
            _ => None,
        });
        let parse_price = |v: &Value| -> Option<f64> {
            v.as_f64().or_else(|| {
                v.as_str()
                    .and_then(|s| s.replace(',', "").trim().parse::<f64>().ok())
            })
        };
        let price = offer.and_then(|o| {
            o.get("price")
                .and_then(parse_price)
                .or_else(|| o.get("lowPrice").and_then(parse_price))
        });
        let currency = offer.and_then(|o| str_field(o, "priceCurrency"));
        let availability = offer
            .and_then(|o| str_field(o, "availability"))
            .map(|a| a.rsplit('/').next().unwrap_or(&a).to_string());
        return JsonLdProduct {
            name: str_field(prod, "name"),
            sku: str_field(prod, "sku"),
            mpn: str_field(prod, "mpn"),
            brand,
            description: str_field(prod, "description").map(|d| strip_html_tags(&d)),
            image,
            price,
            currency,
            availability,
        };
    }
    JsonLdProduct::default()
}

fn extract_links(html: &str, base: &Url) -> (Vec<String>, Vec<String>) {
    let mut cad_urls: Vec<String> = Vec::new();
    let mut pdf_ranked: Vec<(u8, String)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<a") {
        let start = pos + rel;
        let next_b = lower.as_bytes().get(start + 2).copied().unwrap_or(b' ');
        if !matches!(next_b, b' ' | b'\t' | b'\n' | b'\r' | b'>') {
            pos = start + 2;
            continue;
        }
        let Some(gt_rel) = lower[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + gt_rel];
        let text_start = start + gt_rel + 1;
        let close_rel = lower[text_start..].find("</a>").unwrap_or(0);
        let anchor_text = if close_rel > 0 && close_rel < 400 {
            strip_html_tags(&html[text_start..text_start + close_rel]).to_ascii_lowercase()
        } else {
            String::new()
        };
        pos = text_start + close_rel;

        let Some(href) = extract_attr(tag, "href") else {
            continue;
        };
        let Ok(resolved) = base.join(&href) else {
            continue;
        };
        if resolved.scheme() != "https" {
            continue;
        }
        let abs = resolved.to_string();
        if !seen.insert(abs.clone()) {
            continue;
        }
        let ext = url_extension_lower(&resolved);
        let url_low = abs.to_ascii_lowercase();
        if matches!(ext.as_str(), "step" | "stp" | "p21" | "iges" | "igs" | "stl") {
            if cad_urls.len() < 10 {
                cad_urls.push(abs);
            }
        } else if ext == "pdf" {
            let priority = if url_low.contains("datasheet")
                || anchor_text.contains("datasheet")
                || url_low.contains("drawing")
                || anchor_text.contains("drawing")
                || anchor_text.contains("dimension")
            {
                0
            } else if url_low.contains("spec")
                || anchor_text.contains("spec")
                || anchor_text.contains("manual")
            {
                1
            } else {
                2
            };
            pdf_ranked.push((priority, abs));
        }
    }
    pdf_ranked.sort_by_key(|(p, _)| *p);
    let datasheet_urls = pdf_ranked.into_iter().take(10).map(|(_, u)| u).collect();
    (cad_urls, datasheet_urls)
}

fn extract_spec_table_rows(html: &str) -> Vec<(String, String)> {
    let mut rows = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<tr") {
        let start = pos + rel;
        let Some(end_rel) = lower[start..].find("</tr>") else {
            break;
        };
        let row_html = &html[start..start + end_rel];
        let row_low = &lower[start..start + end_rel];
        pos = start + end_rel + 5;

        let mut cells = Vec::new();
        let mut cpos = 0;
        while cpos < row_low.len() && cells.len() < 3 {
            let next_th = row_low[cpos..].find("<th");
            let next_td = row_low[cpos..].find("<td");
            let (cell_off, close_tag) = match (next_th, next_td) {
                (Some(a), Some(b)) if a < b => (a, "</th>"),
                (Some(a), None) => (a, "</th>"),
                (_, Some(b)) => (b, "</td>"),
                (None, None) => break,
            };
            let cs = cpos + cell_off;
            let Some(gt) = row_low[cs..].find('>') else {
                break;
            };
            let inner_s = cs + gt + 1;
            let Some(ce) = row_low[inner_s..].find(close_tag) else {
                break;
            };
            cells.push(strip_html_tags(&row_html[inner_s..inner_s + ce]));
            cpos = inner_s + ce + close_tag.len();
        }
        if cells.len() == 2 {
            let k = cells[0].trim().trim_end_matches(':').to_string();
            let v = cells[1].trim().to_string();
            if !k.is_empty()
                && !v.is_empty()
                && k.len() <= 80
                && v.len() <= 240
                && seen.insert(k.to_ascii_lowercase())
            {
                rows.push((k, v));
                if rows.len() >= 40 {
                    break;
                }
            }
        }
    }
    rows
}

fn looks_like_bot_challenge(html: &str) -> bool {
    let head = &html[..html.len().min(16_384)].to_ascii_lowercase();
    head.contains("cf-challenge")
        || head.contains("cdn-cgi/challenge-platform")
        || head.contains("just a moment...")
        || head.contains("attention required! | cloudflare")
        || head.contains("verify you are human")
        || head.contains("px-captcha")
}

/// Parse a fetched vendor product HTML document into normalized metadata, CAD/PDF links,
/// spec tables, and a compact readable excerpt.
pub fn parse_vendor_html(html: &str, url: &Url) -> Value {
    let vendor = detect_vendor(url.host_str().unwrap_or_default());
    if looks_like_bot_challenge(html) {
        return json!({
            "url": url.as_str(),
            "vendor": vendor,
            "blocked": true,
            "reason": "The vendor site presented an interactive human-verification page.",
            "guidance": "Ask the user to paste the dimensions/specifications from the page or attach the datasheet PDF / STEP file directly in chat.",
        });
    }

    let ld = extract_jsonld_product(html);
    let metas = extract_meta_tags(html);
    let (cad_urls, datasheet_urls) = extract_links(html, url);
    let specs_vec = extract_spec_table_rows(html);

    let title = ld
        .name
        .or_else(|| metas.get("og:title").cloned())
        .or_else(|| extract_tag_inner(html, "h1"))
        .or_else(|| extract_tag_inner(html, "title"))
        .unwrap_or_else(|| filename_from_url(url.as_str()));

    let description = ld
        .description
        .or_else(|| metas.get("og:description").cloned())
        .or_else(|| metas.get("description").cloned())
        .unwrap_or_default();

    let image = ld.image.or_else(|| metas.get("og:image").cloned());
    let price = ld.price.or_else(|| {
        metas
            .get("product:price:amount")
            .or_else(|| metas.get("og:price:amount"))
            .and_then(|s| s.replace(',', "").trim().parse::<f64>().ok())
    });
    let currency = ld.currency.or_else(|| {
        metas
            .get("product:price:currency")
            .or_else(|| metas.get("og:price:currency"))
            .cloned()
    });

    let mut specs = serde_json::Map::new();
    for (k, v) in specs_vec {
        specs.insert(k, Value::String(v));
    }

    // Build clean compact text excerpt for the AI to read any non-table specs/dimensions.
    let cleaned = remove_tag_blocks(html, "script");
    let cleaned = remove_tag_blocks(&cleaned, "style");
    let cleaned = remove_tag_blocks(&cleaned, "svg");
    let cleaned = remove_tag_blocks(&cleaned, "noscript");
    let cleaned = remove_tag_blocks(&cleaned, "nav");
    let cleaned = remove_tag_blocks(&cleaned, "footer");
    let full_text = strip_html_tags(&cleaned);
    let excerpt: String = full_text.chars().take(3200).collect();

    json!({
        "url": url.as_str(),
        "vendor": vendor,
        "blocked": false,
        "is_direct_cad": false,
        "title": title,
        "description": description.chars().take(600).collect::<String>(),
        "sku": ld.sku,
        "mpn": ld.mpn,
        "brand": ld.brand,
        "price": price,
        "currency": currency,
        "availability": ld.availability,
        "image_url": image,
        "cad_urls": cad_urls,
        "datasheet_urls": datasheet_urls,
        "specs": Value::Object(specs),
        "text_excerpt": excerpt,
    })
}

/// Respectful, SSRF-hardened GET for inspecting a public vendor product page.
async fn fetch_vendor_page(initial_url: &str) -> ApiResult<(Url, u16, Vec<u8>)> {
    let mut url = parse_target(initial_url).map_err(|e| ApiError::bad(e.to_string()))?;
    for hop in 0..=MAX_REDIRECTS {
        if url.scheme() != "https" {
            return Err(ApiError::bad("only https:// vendor URLs are allowed"));
        }
        let client = ssrf_checked_client(&url, false, Duration::from_secs(15)).await?;
        let mut resp = client
            .get(url.clone())
            .header(
                header::ACCEPT,
                "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
            )
            .header(header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .send()
            .await
            .map_err(|e| ApiError::upstream(format!("failed to fetch vendor page: {e}")))?;
        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err(ApiError::upstream("too many redirects fetching vendor page"));
            }
            let loc = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| ApiError::upstream("redirect without Location"))?;
            url = url
                .join(loc)
                .map_err(|_| ApiError::upstream("invalid redirect URL"))?;
            continue;
        }
        let code = status.as_u16();
        if matches!(code, 401 | 403 | 429 | 503) {
            return Ok((url, code, Vec::new()));
        }
        if !status.is_success() {
            return Err(ApiError::upstream(format!(
                "vendor page returned HTTP {code}"
            )));
        }
        let bytes = read_body_limited(&mut resp, MAX_PAGE_BYTES, "vendor product page").await?;
        return Ok((url, code, bytes));
    }
    Err(ApiError::upstream("too many redirects fetching vendor page"))
}

/// `POST /api/cots/inspect-url`: extract product name, SKU/MPN, price, specs,
/// datasheet PDF links, and direct 3D CAD links from any public vendor URL
/// (Robu.in, Sharvi Electronics, igus, MISUMI, DigiKey, Mouser, Pololu, etc.).
pub async fn inspect_url(
    _a: AuthUser,
    Json(req): Json<InspectUrlReq>,
) -> ApiResult<Json<Value>> {
    let raw = req.url.trim();
    if raw.is_empty() {
        return Err(ApiError::bad("url is required"));
    }
    let parsed = parse_target(raw).map_err(|e| ApiError::bad(e.to_string()))?;
    if parsed.scheme() != "https" {
        return Err(ApiError::bad("only https:// vendor URLs are allowed"));
    }
    let cache_key = parsed.as_str().to_string();
    if let Some(hit) = cache_get(inspect_cache(), &cache_key) {
        return Ok(Json(hit));
    }

    // Shortcut when the user pasted a direct .step/.stp/.iges/.stl download link!
    if is_direct_cad_url(&parsed) {
        let vendor = detect_vendor(parsed.host_str().unwrap_or_default());
        let fname = filename_from_url(parsed.as_str());
        let out = json!({
            "url": parsed.as_str(),
            "vendor": vendor,
            "blocked": false,
            "is_direct_cad": true,
            "title": fname,
            "cad_urls": [parsed.as_str()],
            "datasheet_urls": [],
            "specs": {},
            "text_excerpt": "",
        });
        cache_put(inspect_cache(), INSPECT_CACHE_CAP, INSPECT_CACHE_TTL, cache_key, out.clone());
        return Ok(Json(out));
    }

    let (final_url, status, bytes) = fetch_vendor_page(parsed.as_str()).await?;
    let out = if matches!(status, 401 | 403 | 429 | 503) {
        let vendor = detect_vendor(final_url.host_str().unwrap_or_default());
        json!({
            "url": final_url.as_str(),
            "vendor": vendor,
            "blocked": true,
            "http_status": status,
            "reason": format!("{vendor} returned HTTP {status} (login or anti-bot gate)."),
            "guidance": "Ask the user to copy-paste the product dimensions/specs or attach the datasheet PDF / STEP file directly in chat.",
        })
    } else {
        let html = String::from_utf8_lossy(&bytes);
        parse_vendor_html(&html, &final_url)
    };

    cache_put(inspect_cache(), INSPECT_CACHE_CAP, INSPECT_CACHE_TTL, cache_key, out.clone());
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Live India Storefront Search (`GET /api/cots/vendors/search`)
// Official public storefront endpoints:
//   - Sharvi Electronics: WooCommerce Store API (/wp-json/wc/store/v1/products)
//   - Robocraze: Shopify Predictive Search JSON (/search/suggest.json)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize, Default)]
pub struct VendorSearchQuery {
    #[serde(default)]
    pub q: Option<String>,
    /// Comma-separated list of vendor ids (`sharvi`, `robocraze`). Default: all supported.
    #[serde(default)]
    pub vendors: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub in_stock_only: Option<bool>,
}

pub fn parse_woocommerce_products(
    raw: &Value,
    vendor_name: &str,
    vendor_id: &str,
    default_currency: &str,
    limit: usize,
) -> Vec<Value> {
    let Some(arr) = raw.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .take(limit)
        .filter_map(|p| {
            let title = p.get("name").and_then(|v| v.as_str()).map(decode_html_entities)?;
            let url = p.get("permalink").and_then(|v| v.as_str())?.to_string();
            let sku = p
                .get("sku")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let prices = p.get("prices");
            let minor_unit = prices
                .and_then(|pr| pr.get("currency_minor_unit"))
                .and_then(|v| v.as_i64())
                .unwrap_or(2)
                .clamp(0, 4) as i32;
            let raw_price = prices
                .and_then(|pr| pr.get("price"))
                .and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                });
            let price = raw_price.map(|v| {
                let scale = 10_f64.powi(minor_unit);
                (v / scale * 100.0).round() / 100.0
            });
            let currency = prices
                .and_then(|pr| pr.get("currency_code"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(default_currency);
            let in_stock = p.get("is_in_stock").and_then(|v| v.as_bool()).unwrap_or(true);
            let image_url = p
                .pointer("/images/0/src")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let desc = p
                .get("short_description")
                .and_then(|v| v.as_str())
                .map(strip_html_tags)
                .unwrap_or_default();
            Some(json!({
                "vendor": vendor_name,
                "vendor_id": vendor_id,
                "title": title,
                "sku": sku,
                "price": price,
                "currency": currency,
                "in_stock": in_stock,
                "url": url,
                "image_url": image_url,
                "description": desc.chars().take(240).collect::<String>(),
            }))
        })
        .collect()
}

pub fn parse_sharvi_products(raw: &Value, limit: usize) -> Vec<Value> {
    parse_woocommerce_products(raw, "Sharvi Electronics", "sharvi", "INR", limit)
}

pub fn parse_shopify_products(
    raw: &Value,
    base_url: &str,
    vendor_name: &str,
    vendor_id: &str,
    default_currency: &str,
    limit: usize,
) -> Vec<Value> {
    let Some(arr) = raw
        .pointer("/resources/results/products")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let origin = base_url.trim_end_matches('/');
    arr.iter()
        .take(limit)
        .filter_map(|p| {
            let title = p.get("title").and_then(|v| v.as_str()).map(decode_html_entities)?;
            let rel_url = p.get("url").and_then(|v| v.as_str())?;
            let clean_path = rel_url.split('?').next().unwrap_or(rel_url);
            let url = if clean_path.starts_with("https://") {
                clean_path.to_string()
            } else {
                format!("{origin}{clean_path}")
            };
            let handle = p
                .get("handle")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let brand = p
                .get("vendor")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let price = p.get("price").and_then(|v| {
                v.as_f64()
                    .or_else(|| v.as_str().and_then(|s| s.replace(',', "").parse::<f64>().ok()))
            });
            let in_stock = p.get("available").and_then(|v| v.as_bool()).unwrap_or(true);
            let image_url = p
                .get("image")
                .and_then(|v| v.as_str())
                .or_else(|| p.pointer("/featured_image/url").and_then(|v| v.as_str()))
                .map(|s| {
                    if s.starts_with("//") {
                        format!("https:{s}")
                    } else {
                        s.to_string()
                    }
                });
            let desc = p
                .pointer("/featured_image/alt")
                .and_then(|v| v.as_str())
                .or_else(|| p.get("type").and_then(|v| v.as_str()))
                .unwrap_or("");
            Some(json!({
                "vendor": vendor_name,
                "vendor_id": vendor_id,
                "title": title,
                "sku": handle,
                "brand": brand,
                "price": price,
                "currency": default_currency,
                "in_stock": in_stock,
                "url": url,
                "image_url": image_url,
                "description": desc.chars().take(240).collect::<String>(),
            }))
        })
        .collect()
}

pub fn parse_robocraze_products(raw: &Value, limit: usize) -> Vec<Value> {
    parse_shopify_products(raw, "https://robocraze.com", "Robocraze", "robocraze", "INR", limit)
}

async fn query_woocommerce_store(
    base_url: &str,
    vendor_name: &str,
    vendor_id: &str,
    currency: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let endpoint = format!("{}/wp-json/wc/store/v1/products", base_url.trim_end_matches('/'));
    let mut url = Url::parse(&endpoint).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("search", query)
        .append_pair("per_page", &limit.to_string());
    let bytes = safe_https_get(
        url.as_str(),
        MAX_META_BYTES,
        Duration::from_secs(9),
        false,
        &format!("{vendor_name} WooCommerce Store API"),
    )
    .await
    .map_err(|e| format!("{vendor_name}: {e:?}"))?;
    let parsed: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("{vendor_name}: non-JSON WooCommerce response ({e})"))?;
    if !parsed.is_array() {
        return Err(format!("{vendor_name}: WooCommerce Store API returned non-array payload"));
    }
    Ok(parse_woocommerce_products(&parsed, vendor_name, vendor_id, currency, limit))
}

async fn query_shopify_store(
    base_url: &str,
    vendor_name: &str,
    vendor_id: &str,
    currency: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let endpoint = format!("{}/search/suggest.json", base_url.trim_end_matches('/'));
    let mut url = Url::parse(&endpoint).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("resources[type]", "product")
        .append_pair("resources[limit]", &limit.to_string());
    let bytes = safe_https_get(
        url.as_str(),
        MAX_META_BYTES,
        Duration::from_secs(9),
        false,
        &format!("{vendor_name} Shopify storefront search"),
    )
    .await
    .map_err(|e| format!("{vendor_name}: {e:?}"))?;
    let parsed: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("{vendor_name}: non-JSON Shopify response ({e})"))?;
    if parsed.pointer("/resources/results/products").and_then(|v| v.as_array()).is_none() {
        return Err(format!("{vendor_name}: Shopify suggest payload missing products array"));
    }
    Ok(parse_shopify_products(&parsed, base_url, vendor_name, vendor_id, currency, limit))
}

async fn query_platform_store(p: &CotsPlatform, query: &str, limit: usize) -> Result<Vec<Value>, String> {
    match p.adapter.as_str() {
        "shopify" => {
            query_shopify_store(&p.base_url, &p.name, &p.slug, &p.currency, query, limit).await
        }
        "woocommerce" => {
            query_woocommerce_store(&p.base_url, &p.name, &p.slug, &p.currency, query, limit).await
        }
        "auto" => {
            if let Ok(items) =
                query_shopify_store(&p.base_url, &p.name, &p.slug, &p.currency, query, limit).await
            {
                return Ok(items);
            }
            query_woocommerce_store(&p.base_url, &p.name, &p.slug, &p.currency, query, limit).await
        }
        _ => Ok(Vec::new()),
    }
}

/// `GET /api/cots/vendors/search?q=&vendors=&limit=&in_stock_only=`
/// Dynamically searches all enabled storefront platforms in the user's platform registry.
pub async fn search_vendors(
    State(st): State<AppState>,
    a: AuthUser,
    Query(q): Query<VendorSearchQuery>,
) -> ApiResult<Json<Value>> {
    let query = q.q.unwrap_or_default().trim().to_string();
    if query.is_empty() {
        return Err(ApiError::bad("q (search query) is required"));
    }
    let limit = q.limit.unwrap_or(8).clamp(1, 20) as usize;
    let in_stock_only = q.in_stock_only.unwrap_or(false);

    let uid = a.user.id.clone();
    let all_platforms = st
        .db
        .call(move |c| cots_platforms::list_for_user(c, &uid))
        .await?;

    let filter_slugs: Option<Vec<String>> = q.vendors.as_deref().map(|s| {
        s.split(',')
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty())
            .collect()
    });

    let targets: Vec<CotsPlatform> = all_platforms
        .into_iter()
        .filter(|p| p.enabled && matches!(p.adapter.as_str(), "shopify" | "woocommerce" | "auto"))
        .filter(|p| {
            filter_slugs
                .as_ref()
                .map(|fs| fs.is_empty() || fs.iter().any(|f| f == &p.slug || f == &p.id))
                .unwrap_or(true)
        })
        .collect();

    if targets.is_empty() {
        return Ok(Json(json!({
            "query": query,
            "region": "IN",
            "currency": "INR",
            "vendors_queried": [],
            "total": 0,
            "items": [],
            "warnings": ["No live storefront platforms are currently enabled. Enable or add a platform in the Platforms tab."],
        })));
    }

    let slugs: Vec<String> = targets.iter().map(|p| p.slug.clone()).collect();
    let cache_key = format!(
        "q={}|v={}|n={}|s={}",
        query.to_ascii_lowercase(),
        targets
            .iter()
            .map(|p| format!("{}:{}:{}", p.slug, p.adapter, p.base_url))
            .collect::<Vec<_>>()
            .join(","),
        limit,
        in_stock_only
    );
    if let Some(hit) = cache_get(vendor_search_cache(), &cache_key) {
        return Ok(Json(hit));
    }

    let mut set = tokio::task::JoinSet::new();
    for p in targets {
        let q_owned = query.clone();
        set.spawn(async move {
            let slug = p.slug.clone();
            let res = query_platform_store(&p, &q_owned, limit).await;
            (slug, res)
        });
    }

    let mut items: Vec<Value> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok((_slug, Ok(mut list))) => items.append(&mut list),
            Ok((_slug, Err(w))) => warnings.push(w),
            Err(e) => warnings.push(format!("vendor search task error: {e}")),
        }
    }

    if in_stock_only {
        items.retain(|it| it.get("in_stock").and_then(|v| v.as_bool()).unwrap_or(false));
    }
    items.sort_by_key(|it| !it.get("in_stock").and_then(|v| v.as_bool()).unwrap_or(false));

    let out = json!({
        "query": query,
        "region": "IN",
        "currency": "INR",
        "vendors_queried": slugs,
        "total": items.len(),
        "items": items,
        "warnings": warnings,
    });
    cache_put(
        vendor_search_cache(),
        SEARCH_CACHE_CAP,
        SEARCH_CACHE_TTL,
        cache_key,
        out.clone(),
    );
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Configurable Vendor Platform Registry CRUD + Live Test API
// ---------------------------------------------------------------------------

fn normalize_base_url(raw: &str) -> ApiResult<String> {
    let trimmed = raw.trim();
    let with_scheme = if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = parse_target(&with_scheme).map_err(|e| ApiError::bad(e.to_string()))?;
    if parsed.scheme() != "https" {
        return Err(ApiError::bad("platform URL must use https://"));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| ApiError::bad("platform URL must have a valid host"))?;
    let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    Ok(format!("https://{host}{port}"))
}

fn slugify_platform(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('_');
            prev_dash = true;
        }
        if out.len() >= 36 {
            break;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "custom_vendor".to_string()
    } else {
        trimmed
    }
}

fn validate_adapter(raw: &str) -> ApiResult<&str> {
    let a = raw.trim();
    match a {
        "auto" | "shopify" | "woocommerce" | "url_only" | "step_parts" | "simready" => Ok(a),
        _ => Err(ApiError::bad(
            "adapter must be one of: auto, shopify, woocommerce, url_only, simready",
        )),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreatePlatformReq {
    pub name: String,
    pub base_url: String,
    #[serde(default)]
    pub adapter: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub region: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpdatePlatformReq {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub adapter: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub region: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct TestPlatformReq {
    /// Existing saved platform id or slug to test (optional; omit to test an unsaved URL).
    #[serde(default)]
    pub id: Option<String>,
    /// Website URL to test when not referencing an existing id.
    #[serde(default)]
    pub base_url: Option<String>,
    /// Adapter hint (`auto`, `shopify`, `woocommerce`, `step_parts`, `url_only`).
    #[serde(default)]
    pub adapter: Option<String>,
    /// Currency hint (e.g. `INR`, `USD`).
    #[serde(default)]
    pub currency: Option<String>,
    /// Optional search term to run during the live test (default `"raspberry pi"`).
    #[serde(default)]
    pub query: Option<String>,
}

/// `GET /api/cots/platforms`: list all built-in and custom COTS/vendor platforms for this user.
pub async fn list_platforms(
    State(st): State<AppState>,
    a: AuthUser,
) -> ApiResult<Json<Value>> {
    let uid = a.user.id.clone();
    let platforms = st
        .db
        .call(move |c| cots_platforms::list_for_user(c, &uid))
        .await?;
    Ok(Json(json!({ "platforms": platforms })))
}

/// `POST /api/cots/platforms`: add a new vendor platform to this user's registry.
pub async fn create_platform(
    State(st): State<AppState>,
    a: AuthUser,
    Json(req): Json<CreatePlatformReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let name = req.name.trim().to_string();
    if name.is_empty() || name.len() > 80 {
        return Err(ApiError::bad("platform name must be 1 to 80 characters"));
    }
    let base_url = normalize_base_url(&req.base_url)?;
    let adapter = validate_adapter(req.adapter.as_deref().unwrap_or("auto"))?.to_string();
    if adapter == "step_parts" {
        return Err(ApiError::bad("step_parts adapter is reserved for the built-in catalog"));
    }
    let currency = req
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 8)
        .unwrap_or("INR")
        .to_ascii_uppercase();
    let region = req
        .region
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 16)
        .unwrap_or("IN")
        .to_ascii_uppercase();
    let enabled = req.enabled.unwrap_or(true);
    let slug = slugify_platform(&name);
    let uid = a.user.id.clone();

    let created = st
        .db
        .call(move |c| {
            cots_platforms::create(c, &uid, &slug, &name, &base_url, &adapter, &currency, &region, enabled)
        })
        .await?;
    Ok((StatusCode::CREATED, Json(json!({ "platform": created }))))
}

/// `PATCH /api/cots/platforms/{id}`: toggle `enabled` ON/OFF or update a platform.
pub async fn update_platform(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Json(req): Json<UpdatePlatformReq>,
) -> ApiResult<Json<Value>> {
    let name = match req.name {
        Some(n) => {
            let t = n.trim().to_string();
            if t.is_empty() || t.len() > 80 {
                return Err(ApiError::bad("platform name must be 1 to 80 characters"));
            }
            Some(t)
        }
        None => None,
    };
    let base_url = match req.base_url {
        Some(u) => Some(normalize_base_url(&u)?),
        None => None,
    };
    let adapter = match req.adapter {
        Some(ad) => Some(validate_adapter(&ad)?.to_string()),
        None => None,
    };
    let currency = req
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 8)
        .map(|s| s.to_ascii_uppercase());
    let region = req
        .region
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 16)
        .map(|s| s.to_ascii_uppercase());
    let enabled = req.enabled;
    let uid = a.user.id.clone();

    let updated = st
        .db
        .call(move |c| {
            cots_platforms::update(
                c,
                &uid,
                &id,
                name.as_deref(),
                base_url.as_deref(),
                adapter.as_deref(),
                currency.as_deref(),
                region.as_deref(),
                enabled,
            )
        })
        .await?;
    Ok(Json(json!({ "platform": updated })))
}

/// `DELETE /api/cots/platforms/{id}`: delete a custom platform.
pub async fn delete_platform(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let uid = a.user.id.clone();
    st.db
        .call(move |c| cots_platforms::delete(c, &uid, &id))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/cots/platforms/test`: live-test whether a platform supports automatic search
/// (auto-detecting Shopify, WooCommerce, step.parts, or URL-only / blocked) and return
/// sample products + latency.
pub async fn test_platform(
    State(st): State<AppState>,
    a: AuthUser,
    Json(req): Json<TestPlatformReq>,
) -> ApiResult<Json<Value>> {
    let query = req
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("motor")
        .to_string();

    let saved: Option<CotsPlatform> = if let Some(ref pid) = req.id {
        let uid = a.user.id.clone();
        let pid_owned = pid.clone();
        st.db
            .call(move |c| cots_platforms::get_for_user(c, &uid, &pid_owned))
            .await?
    } else {
        None
    };

    let (base_url, name, slug, adapter, currency) = if let Some(ref p) = saved {
        (
            p.base_url.clone(),
            p.name.clone(),
            p.slug.clone(),
            req.adapter.clone().unwrap_or_else(|| p.adapter.clone()),
            p.currency.clone(),
        )
    } else {
        let raw_url = req
            .base_url
            .as_deref()
            .ok_or_else(|| ApiError::bad("provide id or base_url to test"))?;
        let norm = normalize_base_url(raw_url)?;
        let parsed = Url::parse(&norm).map_err(|e| ApiError::bad(e.to_string()))?;
        let detected_name = detect_vendor(parsed.host_str().unwrap_or_default());
        let ad = validate_adapter(req.adapter.as_deref().unwrap_or("auto"))?.to_string();
        let cur = req
            .currency
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("INR")
            .to_ascii_uppercase();
        (norm, detected_name.clone(), slugify_platform(&detected_name), ad, cur)
    };

    let t0 = Instant::now();
    let (ok, supports_live_search, detected_adapter, samples, message): (
        bool,
        bool,
        String,
        Vec<Value>,
        String,
    ) = match adapter.as_str() {
        "simready" => match super::simready::search_index(&st, Some(&query), None, None, 1, 3).await {
            Ok(v) => {
                let arr = v.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default();
                let samples: Vec<Value> = arr.iter().take(3).map(|it| json!({
                    "title": it.get("name").and_then(|x| x.as_str()).unwrap_or(""),
                    "sku": it.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                    "url": it.get("hf_url").and_then(|x| x.as_str()).unwrap_or(""),
                    "in_stock": true,
                })).collect();
                let total = v.get("total").and_then(|x| x.as_u64()).unwrap_or(samples.len() as u64);
                (true, true, "simready".into(), samples, format!("Live NVIDIA SimReady Central index search succeeded ({total} matching assets for \"{query}\")."))
            }
            Err(e) => (false, false, "simready".into(), vec![], format!("SimReady Central unreachable: {e:?}")),
        },
        "step_parts" => {
            let mut url = Url::parse(&format!("{STEP_PARTS_API_BASE}/parts"))
                .map_err(|e| ApiError::internal(e.to_string()))?;
            url.query_pairs_mut()
                .append_pair("q", &query)
                .append_pair("pageSize", "3");
            match safe_https_get(url.as_str(), MAX_META_BYTES, Duration::from_secs(10), true, "step.parts test").await {
                Ok(bytes) => {
                    let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
                    let arr = v.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default();
                    let samples: Vec<Value> = arr.iter().take(3).map(|it| json!({
                        "title": it.get("name").and_then(|x| x.as_str()).unwrap_or(""),
                        "sku": it.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                        "url": it.get("pageUrl").and_then(|x| x.as_str()).unwrap_or(""),
                        "in_stock": true,
                    })).collect();
                    let n = samples.len();
                    (true, true, "step_parts".into(), samples, format!("Live STEP catalog search succeeded ({n} sample parts for \"{query}\")."))
                }
                Err(e) => (false, false, "step_parts".into(), vec![], format!("step.parts unreachable: {e:?}")),
            }
        }
        "shopify" => {
            match query_shopify_store(&base_url, &name, &slug, &currency, &query, 4).await {
                Ok(items) => {
                    let n = items.len();
                    (true, true, "shopify".into(), items.into_iter().take(3).collect(), format!("Live Shopify search succeeded ({n} products found for \"{query}\")."))
                }
                Err(e) => (false, false, "shopify".into(), vec![], format!("Shopify search failed: {e}")),
            }
        }
        "woocommerce" => {
            match query_woocommerce_store(&base_url, &name, &slug, &currency, &query, 4).await {
                Ok(items) => {
                    let n = items.len();
                    (true, true, "woocommerce".into(), items.into_iter().take(3).collect(), format!("Live WooCommerce Store API search succeeded ({n} products found for \"{query}\")."))
                }
                Err(e) => (false, false, "woocommerce".into(), vec![], format!("WooCommerce search failed: {e}")),
            }
        }
        "url_only" => match fetch_vendor_page(&base_url).await {
            Ok((_u, code, bytes)) => {
                if matches!(code, 401 | 403 | 429 | 503) || looks_like_bot_challenge(&String::from_utf8_lossy(&bytes)) {
                    (false, false, "blocked".into(), vec![], format!("{name} returned HTTP {code} / bot challenge — paste specs or PDF datasheets directly in chat."))
                } else {
                    (true, false, "url_only".into(), vec![], format!("{name} is reachable for single product URL inspection (manual link paste)."))
                }
            }
            Err(e) => (false, false, "url_only".into(), vec![], format!("Could not reach {name}: {e:?}")),
        },
        _ => {
            // `auto`: try Shopify predictive search, then WooCommerce Store API, then page reachability check.
            if let Ok(items) = query_shopify_store(&base_url, &name, &slug, &currency, &query, 4).await {
                let n = items.len();
                (true, true, "shopify".into(), items.into_iter().take(3).collect(), format!("Auto-detected Shopify storefront! Live search works ({n} products for \"{query}\")."))
            } else if let Ok(items) = query_woocommerce_store(&base_url, &name, &slug, &currency, &query, 4).await {
                let n = items.len();
                (true, true, "woocommerce".into(), items.into_iter().take(3).collect(), format!("Auto-detected WooCommerce Store API! Live search works ({n} products for \"{query}\")."))
            } else {
                match fetch_vendor_page(&base_url).await {
                    Ok((_u, code, bytes)) => {
                        if matches!(code, 401 | 403 | 429 | 503) || looks_like_bot_challenge(&String::from_utf8_lossy(&bytes)) {
                            (false, false, "blocked".into(), vec![], format!("{name} blocks automated search (HTTP {code} / Cloudflare challenge). Users can still paste specs or datasheet PDFs directly in chat."))
                        } else {
                            (false, false, "url_only".into(), vec![], format!("{name} is reachable, but does not expose public Shopify or WooCommerce search APIs. Individual product URL inspection works via 'Inspect link'."))
                        }
                    }
                    Err(e) => (false, false, "unreachable".into(), vec![], format!("Could not connect to {name}: {e:?}")),
                }
            }
        }
    };

    let latency_ms = t0.elapsed().as_millis() as u64;
    let updated_platform = if let Some(p) = saved {
        let uid = a.user.id.clone();
        let pid = p.id.clone();
        let da = detected_adapter.clone();
        let msg = message.clone();
        st.db
            .call(move |c| cots_platforms::record_test_result(c, &uid, &pid, ok, &da, &msg))
            .await?
    } else {
        None
    };

    Ok(Json(json!({
        "ok": ok,
        "supports_live_search": supports_live_search,
        "detected_adapter": detected_adapter,
        "latency_ms": latency_ms,
        "query": query,
        "sample_count": samples.len(),
        "samples": samples,
        "message": message,
        "platform": updated_platform,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::webhooks::is_forbidden_ip;
    use std::net::IpAddr;

    #[test]
    fn validates_part_ids() {
        assert_eq!(validate_part_id("bearing_608zz").unwrap(), "bearing_608zz");
        assert_eq!(
            validate_part_id("raspberry_pi_5").unwrap(),
            "raspberry_pi_5"
        );
        assert_eq!(
            validate_part_id("iso-4762_m3x10.v1").unwrap(),
            "iso-4762_m3x10.v1"
        );
        assert!(validate_part_id("").is_err());
        assert!(validate_part_id("../etc/passwd").is_err());
        assert!(validate_part_id("foo/bar").is_err());
        assert!(validate_part_id("foo?bar=1").is_err());
        assert!(validate_part_id(&"a".repeat(129)).is_err());
    }

    #[test]
    fn verifies_step_and_rejects_html() {
        let step = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
        assert!(verify_cad_bytes(step, "bearing_608zz.step", true).is_ok());
        assert!(verify_cad_bytes(step, "part.step", false).is_ok());
        assert!(verify_cad_bytes(b"<html>404</html>", "bearing.step", true).is_err());
        assert!(verify_cad_bytes(b"<html>404</html>", "bearing.step", false).is_err());
        assert!(verify_cad_bytes(b"solid cube\nendsolid cube\n", "cube.stl", false).is_ok());
        assert!(verify_cad_bytes(b"solid cube\nendsolid cube\n", "cube.stl", true).is_err());
    }

    #[test]
    fn ssrf_blocks_private_and_metadata_ips() {
        for ip in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "::1",
            "fc00::1",
            "fe80::1",
        ] {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(is_forbidden_ip(parsed), "{ip} must be forbidden");
        }
        assert!(!is_forbidden_ip("1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn disk_cache_round_trip_and_tamper_rejection() {
        let dir = std::env::temp_dir().join(format!("gc-cots-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let payload = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
        let sha = sha256_hex(payload);
        assert!(read_cached_step(&dir, &sha).is_none());
        write_cached_step(&dir, &sha, payload);
        assert_eq!(read_cached_step(&dir, &sha).as_deref(), Some(payload.as_slice()));

        // Tamper with cached file -> must detect mismatch and evict
        let path = dir.join(format!("{sha}.step"));
        std::fs::write(&path, b"corrupted").unwrap();
        assert!(read_cached_step(&dir, &sha).is_none());
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn host_allowlist_checks_step_parts_domains() {
        let ok = Url::parse("https://media.githubusercontent.com/media/earthtojake/step.parts/main/a.step").unwrap();
        assert!(host_is_step_parts_allowed(&ok));
        let ok2 = Url::parse("https://files.step.parts/preview/a.step").unwrap();
        assert!(host_is_step_parts_allowed(&ok2));
        let bad = Url::parse("https://evil.example.com/a.step").unwrap();
        assert!(!host_is_step_parts_allowed(&bad));
    }

    #[test]
    fn parses_indian_vendor_jsonld_specs_and_links() {
        let html = r#"
        <html><head>
          <title>NEMA 17 Stepper Motor 4.2 kg-cm | Robu.in</title>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org/",
            "@type": "Product",
            "name": "NEMA 17 4.2 kg-cm Bipolar Stepper Motor",
            "sku": "ROBU-12345",
            "mpn": "17HS4401",
            "brand": { "@type": "Brand", "name": "StepperOnline" },
            "description": "42x42x40mm bipolar stepper motor with 5mm D-shaft.",
            "offers": {
              "@type": "Offer",
              "price": "899.00",
              "priceCurrency": "INR",
              "availability": "https://schema.org/InStock"
            }
          }
          </script>
        </head><body>
          <h1>NEMA 17 4.2 kg-cm Bipolar Stepper Motor</h1>
          <table>
            <tr><th>Shaft Diameter</th><td>5 mm</td></tr>
            <tr><th>Dimensions</th><td>42 &times; 42 &times; 40 mm</td></tr>
            <tr><th>Holding Torque</th><td>4.2 kg-cm</td></tr>
          </table>
          <a href="/downloads/17HS4401-datasheet.pdf">Download Datasheet PDF</a>
          <a href="https://cdn.example.com/cad/17hs4401.step">3D STEP File</a>
        </body></html>
        "#;
        let url = Url::parse("https://robu.in/product/nema17-17hs4401/").unwrap();
        let out = parse_vendor_html(html, &url);
        assert_eq!(out["vendor"], "Robu.in");
        assert_eq!(out["blocked"], false);
        assert_eq!(out["sku"], "ROBU-12345");
        assert_eq!(out["mpn"], "17HS4401");
        assert_eq!(out["price"], 899.0);
        assert_eq!(out["currency"], "INR");
        assert_eq!(out["availability"], "InStock");
        assert_eq!(out["specs"]["Shaft Diameter"], "5 mm");
        assert_eq!(out["specs"]["Dimensions"], "42 × 42 × 40 mm");
        assert_eq!(out["cad_urls"][0], "https://cdn.example.com/cad/17hs4401.step");
        assert_eq!(out["datasheet_urls"][0], "https://robu.in/downloads/17HS4401-datasheet.pdf");
    }

    #[test]
    fn detects_bot_challenge_without_bypassing() {
        let html = "<html><title>Just a moment...</title><script src='/cdn-cgi/challenge-platform/h/b/scripts.js'></script></html>";
        let url = Url::parse("https://www.digikey.in/en/products/detail/test/123").unwrap();
        let out = parse_vendor_html(html, &url);
        assert_eq!(out["vendor"], "DigiKey");
        assert_eq!(out["blocked"], true);
    }

    #[test]
    fn detects_direct_cad_urls_and_vendors() {
        let u = Url::parse("https://files.example.com/parts/igus_rj4jp.stp?download=1").unwrap();
        assert!(is_direct_cad_url(&u));
        assert_eq!(detect_vendor("sharvielectronics.com"), "Sharvi Electronics");
        assert_eq!(detect_vendor("www.igus.in"), "igus");
        assert_eq!(detect_vendor("in.misumi-ec.com"), "MISUMI");
    }

    #[test]
    fn parses_sharvi_minor_units_and_robocraze_products() {
        let sharvi_json = json!([
            {
                "id": 66054,
                "name": "NEMA 17 Mounting L Bracket &amp; Screws",
                "sku": "ST2101RO0272",
                "permalink": "https://sharvielectronics.com/product/nema-17-l-bracket/",
                "prices": { "price": "7854", "currency_code": "INR", "currency_minor_unit": 2 },
                "is_in_stock": true,
                "short_description": "<ul><li>3mm steel bracket</li></ul>",
                "images": [{ "src": "https://sharvielectronics.com/img.jpg" }]
            }
        ]);
        let s = parse_sharvi_products(&sharvi_json, 5);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0]["vendor"], "Sharvi Electronics");
        assert_eq!(s[0]["price"], 78.54);
        assert_eq!(s[0]["currency"], "INR");
        assert_eq!(s[0]["sku"], "ST2101RO0272");
        assert_eq!(s[0]["in_stock"], true);

        let robo_json = json!({
            "resources": {
                "results": {
                    "products": [
                        {
                            "title": "Raspberry Pi 5 4GB",
                            "handle": "raspberry-pi-5-4gb",
                            "url": "/products/raspberry-pi-5-4gb?_pos=1&_ss=e",
                            "price": "13455.00",
                            "available": true,
                            "vendor": "Core Raspberry Pi",
                            "image": "https://cdn.shopify.com/rpi5.png"
                        }
                    ]
                }
            }
        });
        let r = parse_robocraze_products(&robo_json, 5);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0]["vendor"], "Robocraze");
        assert_eq!(r[0]["price"], 13455.0);
        assert_eq!(r[0]["url"], "https://robocraze.com/products/raspberry-pi-5-4gb");
        assert_eq!(r[0]["in_stock"], true);
    }
}
