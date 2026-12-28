//! NVIDIA SimReady Central (OpenUSD Robotics & AI Factories) catalog indexer,
//! package inspector, and disk-cached OpenUSD → Binary STL + UsdPhysics bridge.
//!
//! Backed by the official ungated Apache-2.0 GitHub mirror
//! (`https://github.com/NVIDIA-Omniverse/simready-central`) pointing to pinned
//! Hugging Face dataset commits across OEMs (FANUC, Franka Robotics, Robotiq,
//! Comau, Teradyne Robotics, Vertiv, Trane, AGIBOT, DeepRobotics, NVIDIA, …).
//!
//! Design highlights:
//! - Fast catalog search: syncs the lightweight `submissions/<OEM>/<repo>` index
//!   once per 24h (persisted in `/data/cots-cache/simready/index.json` + in-memory
//!   cache) so searches run in < 2 ms.
//! - License guardrail: permissive licenses (`cc-by-4.0`, `apache-2.0`, `mit`)
//!   cache & convert automatically; custom OEM licenses require explicit user
//!   acknowledgment (`allow_custom_license: true`).
//! - Selective geometry-only staging: downloads ONLY `.usd/.usda/.usdc/.usdz`
//!   files from the Hugging Face package BOM (skipping 100 MB+ 4K image textures),
//!   converts once via `simready_convert.py` (`usd-core` `pxr.Usd`), caches the
//!   binary STL + `UsdPhysics` JSON permanently by `content_hash`, and stores the
//!   pinned Hugging Face `.usda` URL so `export_usd` emits native OpenUSD references!

use super::{audit, blobs::sanitize_file_name, load_doc, require};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::store::blobs;
use crate::webhooks::{parse_target, read_body_limited, ssrf_checked_client};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::Json;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const GITHUB_TREE_URL: &str =
    "https://api.github.com/repos/NVIDIA-Omniverse/simready-central/git/trees/main?recursive=1";
const GITHUB_RAW_BASE: &str =
    "https://raw.githubusercontent.com/NVIDIA-Omniverse/simready-central/main";
const INDEX_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const DETAIL_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_JSON_BYTES: usize = 4 * 1024 * 1024;
const MAX_USD_FILE_BYTES: usize = 35 * 1024 * 1024;
const MAX_PACKAGE_TOTAL_BYTES: usize = 90 * 1024 * 1024;
const MAX_USD_FILES_PER_PKG: usize = 48;
const MAX_REDIRECTS: usize = 5;

const ALLOWED_SIMREADY_HOSTS: &[&str] = &[
    "api.github.com",
    "raw.githubusercontent.com",
    "huggingface.co",
    "hf.co",
    "cdn-lfs.huggingface.co",
    "cdn-lfs-us-1.huggingface.co",
    "cdn-lfs-eu-1.huggingface.co",
    "cdn-lfs.hf.co",
    "cas-bridge.xethub.hf.co",
    "cas-server.xethub.hf.co",
    "transfer.xethub.hf.co",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimReadyIndexItem {
    /// Stable canonical identifier: `<org>/<repo>/<asset_path>`
    pub id: String,
    pub name: String,
    pub oem: String,
    pub category: String,
    pub dataset: String,
    pub asset_path: String,
    pub commit: String,
    pub packaging_url: String,
    pub hf_url: String,
    pub base_resolve_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SimReadyIndexDisk {
    built_at_epoch_s: u64,
    items: Vec<SimReadyIndexItem>,
}

#[derive(Clone)]
struct CachedIndex {
    items: Vec<SimReadyIndexItem>,
    expires: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimReadyPackageDetail {
    pub id: String,
    pub name: String,
    pub oem: String,
    pub category: String,
    pub dataset: String,
    pub asset_path: String,
    pub commit: String,
    pub package_id: String,
    pub license: String,
    pub permissive_cache_ok: bool,
    pub content_hash: String,
    pub hf_url: String,
    pub base_resolve_url: String,
    pub packaging_url: String,
    pub usda_url: Option<String>,
    pub root_usda_rel: Option<String>,
    pub thumbnail_url: Option<String>,
    /// Relative paths of geometry/physics USD files inside the package directory.
    pub usd_files: Vec<String>,
}

#[derive(Clone)]
struct CachedDetail {
    detail: SimReadyPackageDetail,
    expires: Instant,
}

static INDEX_CACHE: OnceLock<Mutex<Option<CachedIndex>>> = OnceLock::new();
static DETAIL_CACHE: OnceLock<Mutex<HashMap<String, CachedDetail>>> = OnceLock::new();

fn index_cache() -> &'static Mutex<Option<CachedIndex>> {
    INDEX_CACHE.get_or_init(|| Mutex::new(None))
}

fn detail_cache() -> &'static Mutex<HashMap<String, CachedDetail>> {
    DETAIL_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn simready_cache_dir(st: &AppState) -> PathBuf {
    let base = st
        .config
        .data_dir
        .clone()
        .or_else(|| FsPath::new(&st.config.db).parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("cots-cache").join("simready")
}

fn host_allowed(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    ALLOWED_SIMREADY_HOSTS
        .iter()
        .any(|allowed| h == *allowed || h.ends_with(&format!(".{allowed}")))
        || h.ends_with(".hf.co")
        || h.ends_with(".huggingface.co")
        || h.ends_with(".amazonaws.com")
        || h.ends_with(".cloudfront.net")
}

async fn simready_https_get(
    raw_url: &str,
    max_bytes: usize,
    timeout: Duration,
    label: &str,
) -> ApiResult<Vec<u8>> {
    let mut current = raw_url.to_string();
    for _ in 0..=MAX_REDIRECTS {
        let parsed = Url::parse(&current)
            .map_err(|e| ApiError::bad(format!("invalid {label} URL: {e}")))?;
        if parsed.scheme() != "https" {
            return Err(ApiError::bad(format!("{label} must use https://")));
        }
        let host = parsed.host_str().unwrap_or_default();
        if !host_allowed(host) {
            return Err(ApiError::bad(format!(
                "{label} host '{host}' is outside the SimReady / Hugging Face allow-list"
            )));
        }
        let target = parse_target(&current)
            .map_err(|e| ApiError::bad(format!("refused {label} URL: {e}")))?;
        let client = ssrf_checked_client(&target, false, timeout)
            .await
            .map_err(|e| ApiError::internal(format!("HTTP client init failed: {e:?}")))?;
        let mut resp = client
            .get(&current)
            .header("User-Agent", "Thrivima-SimReady/1.0 (+https://thrivima.com)")
            .header("Accept", "*/*")
            .send()
            .await
            .map_err(|e| ApiError::upstream(format!("{label} request failed: {e}")))?;

        if resp.status().is_redirection() {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| ApiError::upstream(format!("{label} redirect missing Location")))?;
            let next = parsed
                .join(loc)
                .map_err(|e| ApiError::upstream(format!("bad redirect from {label}: {e}")))?;
            current = next.to_string();
            continue;
        }
        if !resp.status().is_success() {
            return Err(ApiError::upstream(format!(
                "{label} returned HTTP {}",
                resp.status().as_u16()
            )));
        }
        return read_body_limited(&mut resp, max_bytes, label)
            .await
            .map_err(|e| ApiError::upstream(format!("reading {label} failed: {e:?}")));
    }
    Err(ApiError::upstream(format!("{label}: too many redirects")))
}

/// Parse a pinned Hugging Face SimReady packaging URL from `submissions/<OEM>/<repo>`.
pub fn parse_packaging_url(line: &str) -> Option<SimReadyIndexItem> {
    let url = line.trim();
    if url.is_empty() || url.starts_with('#') {
        return None;
    }
    const PREFIX: &str = "https://huggingface.co/datasets/";
    const SUFFIX: &str = "/com.nvidia.simready.packaging.json";
    if !url.starts_with(PREFIX) || !url.ends_with(SUFFIX) {
        return None;
    }
    let inner = &url[PREFIX.len()..url.len() - SUFFIX.len()];
    let (dataset_part, rest) = inner.split_once("/resolve/")?;
    let (commit, asset_path) = rest.split_once('/')?;
    if dataset_part.is_empty() || commit.is_empty() || asset_path.is_empty() {
        return None;
    }
    let (org, _repo) = dataset_part.split_once('/')?;
    let id = format!("{dataset_part}/{asset_path}");
    let oem = humanize_oem(org);
    let leaf = asset_path.rsplit('/').next().unwrap_or(asset_path);
    let name = humanize_asset_name(leaf, &oem);
    let category = infer_category(org, asset_path, &name);
    let base_resolve_url = format!("{PREFIX}{dataset_part}/resolve/{commit}/{asset_path}");
    let hf_url = format!("{PREFIX}{dataset_part}/tree/{commit}/{asset_path}");
    Some(SimReadyIndexItem {
        id,
        name,
        oem,
        category,
        dataset: dataset_part.to_string(),
        asset_path: asset_path.to_string(),
        commit: commit.to_string(),
        packaging_url: url.to_string(),
        hf_url,
        base_resolve_url,
    })
}

fn humanize_oem(org: &str) -> String {
    match org {
        "Robotiq-Official" => "Robotiq".into(),
        "FANUC-CORPORATION" => "FANUC".into(),
        "frankarobotics" => "Franka Robotics".into(),
        "TeradyneRobotics" => "Teradyne Robotics".into(),
        "TraneTechnologies" => "Trane Technologies".into(),
        "LGElectronics" => "LG Electronics".into(),
        "deeproboticslab" => "DeepRobotics".into(),
        "econsystems" => "e-con Systems".into(),
        "AGIBOT-X" | "AGIBOT-Yuanzheng" | "agibot-assets" => "AGIBOT".into(),
        "nvidia" => "NVIDIA".into(),
        other => other.replace('-', " "),
    }
}

fn humanize_asset_name(leaf: &str, oem: &str) -> String {
    let cleaned = leaf.replace('_', " ").replace('-', " ").trim().to_string();
    if cleaned.is_empty() {
        return oem.to_string();
    }
    // Avoid duplicating OEM name if asset already starts with it.
    if cleaned
        .to_ascii_lowercase()
        .starts_with(&oem.to_ascii_lowercase())
    {
        cleaned
    } else {
        format!("{oem} {cleaned}")
    }
}

fn infer_category(org: &str, asset_path: &str, name: &str) -> String {
    let hay = format!("{} {} {}", org, asset_path, name).to_ascii_lowercase();
    if hay.contains("gripper") || hay.contains("hand") || hay.contains("2f") || hay.contains("robotiq") {
        "gripper".into()
    } else if hay.contains("camera") || hay.contains("lidar") || hay.contains("sensor") || hay.contains("econ") {
        "sensor".into()
    } else if hay.contains("rack")
        || hay.contains("chiller")
        || hay.contains("cdu")
        || hay.contains("server")
        || hay.contains("ups")
        || hay.contains("vertiv")
        || hay.contains("trane")
        || hay.contains("hvac")
        || hay.contains("conveyor")
        || hay.contains("pallet")
        || hay.contains("factory")
    {
        "factory".into()
    } else if hay.contains("robot")
        || hay.contains("franka")
        || hay.contains("fr3")
        || hay.contains("fanuc")
        || hay.contains("comau")
        || hay.contains("agibot")
        || hay.contains("ur")
        || hay.contains("mir")
        || hay.contains("quadruped")
        || hay.contains("arm")
        || hay.contains("humanoid")
        || hay.contains("deeprobotics")
    {
        "robot".into()
    } else if hay.contains("table") || hay.contains("chair") || hay.contains("shelf") || hay.contains("desk") {
        "furniture".into()
    } else {
        "prop".into()
    }
}

pub fn is_permissive_license(lic: &str) -> bool {
    let l = lic.trim().to_ascii_lowercase();
    matches!(
        l.as_str(),
        "cc-by-4.0" | "cc-by-3.0" | "cc0-1.0" | "apache-2.0" | "mit" | "bsd-3-clause" | "bsd-2-clause"
    )
}

fn now_epoch_s() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Load the SimReady Central index (in-memory → disk cache → live GitHub mirror sync).
pub async fn load_index(st: &AppState) -> ApiResult<Vec<SimReadyIndexItem>> {
    if let Ok(guard) = index_cache().lock() {
        if let Some(ref cached) = *guard {
            if cached.expires > Instant::now() {
                return Ok(cached.items.clone());
            }
        }
    }

    let cache_path = simready_cache_dir(st).join("index.json");
    let path_read = cache_path.clone();
    if let Ok(Some(disk)) = tokio::task::spawn_blocking(move || -> Option<SimReadyIndexDisk> {
        let raw = std::fs::read(&path_read).ok()?;
        serde_json::from_slice(&raw).ok()
    })
    .await
    {
        let age = now_epoch_s().saturating_sub(disk.built_at_epoch_s);
        if age < INDEX_TTL.as_secs() && !disk.items.is_empty() {
            if let Ok(mut guard) = index_cache().lock() {
                *guard = Some(CachedIndex {
                    items: disk.items.clone(),
                    expires: Instant::now() + INDEX_TTL,
                });
            }
            return Ok(disk.items);
        }
    }

    // Live sync from official ungated GitHub mirror (1 tree API call + lightweight submission files).
    let tree_bytes = simready_https_get(
        GITHUB_TREE_URL,
        MAX_JSON_BYTES,
        Duration::from_secs(15),
        "SimReady GitHub tree",
    )
    .await?;
    let tree_json: Value = serde_json::from_slice(&tree_bytes)
        .map_err(|e| ApiError::upstream(format!("bad SimReady tree JSON: {e}")))?;
    let submission_paths: Vec<String> = tree_json
        .get("tree")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter_map(|node| {
            if node.get("type")?.as_str()? != "blob" {
                return None;
            }
            let p = node.get("path")?.as_str()?;
            if p.starts_with("submissions/") {
                Some(p.to_string())
            } else {
                None
            }
        })
        .collect();

    // Fetch submission lists concurrently in bounded batches so cold sync completes in ~1-2 seconds.
    let mut dedup: BTreeMap<String, SimReadyIndexItem> = BTreeMap::new();
    for chunk in submission_paths.chunks(8) {
        let futs = chunk.iter().map(|rel| {
            let url = format!("{GITHUB_RAW_BASE}/{rel}");
            async move {
                simready_https_get(&url, 512 * 1024, Duration::from_secs(10), "SimReady submission")
                    .await
                    .ok()
            }
        });
        let results = futures_util::future::join_all(futs).await;
        for body in results.into_iter().flatten() {
            let text = String::from_utf8_lossy(&body);
            // Later lines in each submission list represent newer reviewed commits; last wins!
            for line in text.lines() {
                if let Some(item) = parse_packaging_url(line) {
                    dedup.insert(item.id.clone(), item);
                }
            }
        }
    }

    let items: Vec<SimReadyIndexItem> = dedup.into_values().collect();
    if items.is_empty() {
        return Err(ApiError::upstream(
            "SimReady Central mirror returned no indexed asset packages",
        ));
    }

    let disk = SimReadyIndexDisk {
        built_at_epoch_s: now_epoch_s(),
        items: items.clone(),
    };
    let path_write = cache_path.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if let Some(parent) = path_write.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(bytes) = serde_json::to_vec(&disk) {
            let _ = std::fs::write(&path_write, bytes);
        }
    })
    .await;

    if let Ok(mut guard) = index_cache().lock() {
        *guard = Some(CachedIndex {
            items: items.clone(),
            expires: Instant::now() + INDEX_TTL,
        });
    }
    Ok(items)
}

/// Core search helper used both by `GET /api/cots/simready/search` and `test_platform`.
pub async fn search_index(
    st: &AppState,
    q: Option<&str>,
    oem: Option<&str>,
    category: Option<&str>,
    page: usize,
    page_size: usize,
) -> ApiResult<Value> {
    let all = load_index(st).await?;
    let mut oems = BTreeSet::new();
    let mut categories = BTreeSet::new();
    for it in &all {
        oems.insert(it.oem.clone());
        categories.insert(it.category.clone());
    }

    let q_tokens: Vec<String> = q
        .unwrap_or("")
        .split_whitespace()
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let oem_filter = oem.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
    let cat_filter = category.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());

    let mut matched: Vec<&SimReadyIndexItem> = all
        .iter()
        .filter(|it| {
            if let Some(ref of) = oem_filter {
                if !it.oem.to_ascii_lowercase().contains(of) && !it.dataset.to_ascii_lowercase().contains(of) {
                    return false;
                }
            }
            if let Some(ref cf) = cat_filter {
                if it.category.to_ascii_lowercase() != *cf {
                    return false;
                }
            }
            if q_tokens.is_empty() {
                return true;
            }
            let hay = format!(
                "{} {} {} {} {}",
                it.name, it.oem, it.category, it.asset_path, it.dataset
            )
            .to_ascii_lowercase();
            q_tokens.iter().all(|tok| hay.contains(tok))
        })
        .collect();

    matched.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));

    let total = matched.len();
    let p = page.max(1);
    let ps = page_size.clamp(1, 50);
    let start = (p - 1) * ps;
    let slice: Vec<&SimReadyIndexItem> = matched.into_iter().skip(start).take(ps).collect();

    Ok(json!({
        "catalog": {
            "name": "NVIDIA SimReady Central",
            "mirror": "https://github.com/NVIDIA-Omniverse/simready-central",
            "space": "https://huggingface.co/spaces/nvidia/simready-central",
            "total_indexed": all.len(),
        },
        "total": total,
        "page": p,
        "page_size": ps,
        "oems": oems.into_iter().collect::<Vec<_>>(),
        "categories": categories.into_iter().collect::<Vec<_>>(),
        "items": slice,
    }))
}

#[derive(Debug, Deserialize)]
pub struct SimReadySearchQuery {
    pub q: Option<String>,
    pub oem: Option<String>,
    pub category: Option<String>,
    pub page: Option<usize>,
    pub page_size: Option<usize>,
}

/// `GET /api/cots/simready/search`
pub async fn search(
    State(st): State<AppState>,
    _a: AuthUser,
    Query(q): Query<SimReadySearchQuery>,
) -> ApiResult<Json<Value>> {
    let out = search_index(
        &st,
        q.q.as_deref(),
        q.oem.as_deref(),
        q.category.as_deref(),
        q.page.unwrap_or(1),
        q.page_size.unwrap_or(24),
    )
    .await?;
    Ok(Json(out))
}

/// Resolve full package metadata (packaging JSON + BOM file list + root `.usda` + thumbnail + license).
pub async fn resolve_package_detail(
    st: &AppState,
    asset_id: &str,
) -> ApiResult<SimReadyPackageDetail> {
    let key = asset_id.trim().to_string();
    if key.is_empty() || key.contains("..") {
        return Err(ApiError::bad("invalid SimReady asset_id"));
    }
    if let Ok(guard) = detail_cache().lock() {
        if let Some(hit) = guard.get(&key) {
            if hit.expires > Instant::now() {
                return Ok(hit.detail.clone());
            }
        }
    }

    let items = load_index(st).await?;
    let item = items
        .iter()
        .find(|it| it.id.eq_ignore_ascii_case(&key) || it.asset_path.eq_ignore_ascii_case(&key))
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "SimReady asset '{key}' not found; call /api/cots/simready/search first"
            ))
        })?
        .clone();

    let pkg_bytes = simready_https_get(
        &item.packaging_url,
        MAX_JSON_BYTES,
        Duration::from_secs(12),
        "SimReady packaging.json",
    )
    .await?;
    let pkg: Value = serde_json::from_slice(&pkg_bytes)
        .map_err(|e| ApiError::upstream(format!("bad packaging.json: {e}")))?;

    let package_id = pkg
        .get("package_id")
        .and_then(|v| v.as_str())
        .unwrap_or(&item.id)
        .to_string();
    let license = pkg
        .get("license")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();
    let content_hash = pkg
        .pointer("/content_hash/sha256")
        .and_then(|v| v.as_str())
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            let mut h = Sha256::new();
            h.update(item.packaging_url.as_bytes());
            h.finalize().iter().map(|b| format!("{b:02x}")).collect()
        });

    // Try `.metadata/com.nvidia.simready.packaging.bom.json` to get the exact file manifest (USD files + thumbnails).
    let bom_url = format!("{}/.metadata/com.nvidia.simready.packaging.bom.json", item.base_resolve_url);
    let mut usd_files: Vec<String> = Vec::new();
    let mut root_usda_rel: Option<String> = None;
    let mut thumbnail_url: Option<String> = None;

    if let Ok(bom_bytes) = simready_https_get(
        &bom_url,
        MAX_JSON_BYTES,
        Duration::from_secs(12),
        "SimReady packaging BOM",
    )
    .await
    {
        if let Ok(bom_val) = serde_json::from_slice::<Value>(&bom_bytes) {
            extract_bom_files(&bom_val, &mut usd_files, &mut root_usda_rel, &mut thumbnail_url, &item.base_resolve_url);
        }
    }

    // Fallback: inspect `simready_usd` folder via HF tree API if BOM didn't list paths in expected shape.
    if root_usda_rel.is_none() || usd_files.is_empty() {
        let hf_tree_url = format!(
            "https://huggingface.co/api/datasets/{}/tree/{}/{}/simready_usd?recursive=true",
            item.dataset, item.commit, item.asset_path
        );
        if let Ok(tb) = simready_https_get(
            &hf_tree_url,
            MAX_JSON_BYTES,
            Duration::from_secs(12),
            "SimReady HF file tree",
        )
        .await
        {
            if let Ok(arr) = serde_json::from_slice::<Vec<Value>>(&tb) {
                let prefix = format!("{}/", item.asset_path.trim_end_matches('/'));
                for entry in arr {
                    if entry.get("type").and_then(|v| v.as_str()) != Some("file") {
                        continue;
                    }
                    let Some(full_path) = entry.get("path").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    let rel = full_path.strip_prefix(&prefix).unwrap_or(full_path);
                    let lower = rel.to_ascii_lowercase();
                    if lower.ends_with(".usda") || lower.ends_with(".usdc") || lower.ends_with(".usd") {
                        if !usd_files.iter().any(|x| x == rel) {
                            usd_files.push(rel.to_string());
                        }
                        // Prefer top-level `simready_usd/<name>.usda` as the root stage.
                        if lower.ends_with(".usda") && rel.matches('/').count() <= 1 && root_usda_rel.is_none() {
                            root_usda_rel = Some(rel.to_string());
                        }
                    } else if thumbnail_url.is_none()
                        && lower.contains(".thumbs/")
                        && (lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".webp"))
                    {
                        thumbnail_url = Some(format!("{}/{}", item.base_resolve_url, rel));
                    }
                }
            }
        }
    }

    if root_usda_rel.is_none() {
        // Pick shallowest `.usda` or `.usd`/`.usdc` file as root stage.
        root_usda_rel = usd_files
            .iter()
            .min_by_key(|p| {
                let depth = p.matches('/').count();
                let ext_rank = if p.to_ascii_lowercase().ends_with(".usda") { 0 } else { 1 };
                (depth, ext_rank, p.len())
            })
            .cloned();
    }

    let usda_url = root_usda_rel
        .as_ref()
        .map(|rel| format!("{}/{}", item.base_resolve_url, rel.trim_start_matches('/')));

    let detail = SimReadyPackageDetail {
        id: item.id,
        name: item.name,
        oem: item.oem,
        category: item.category,
        dataset: item.dataset,
        asset_path: item.asset_path,
        commit: item.commit,
        package_id,
        permissive_cache_ok: is_permissive_license(&license),
        license,
        content_hash,
        hf_url: item.hf_url,
        base_resolve_url: item.base_resolve_url,
        packaging_url: item.packaging_url,
        usda_url,
        root_usda_rel,
        thumbnail_url,
        usd_files,
    };

    if let Ok(mut guard) = detail_cache().lock() {
        guard.insert(
            key,
            CachedDetail {
                detail: detail.clone(),
                expires: Instant::now() + DETAIL_TTL,
            },
        );
    }
    Ok(detail)
}

fn extract_bom_files(
    val: &Value,
    usd_files: &mut Vec<String>,
    root_usda_rel: &mut Option<String>,
    thumbnail_url: &mut Option<String>,
    base_resolve_url: &str,
) {
    let mut stack = vec![val];
    while let Some(cur) = stack.pop() {
        match cur {
            Value::Array(arr) => {
                for v in arr {
                    stack.push(v);
                }
            }
            Value::Object(map) => {
                for key in ["path", "file", "name", "uri", "relative_path"] {
                    if let Some(s) = map.get(key).and_then(|v| v.as_str()) {
                        let rel = s.trim_start_matches("./").trim_start_matches('/');
                        if rel.is_empty() || rel.contains("..") {
                            continue;
                        }
                        let lower = rel.to_ascii_lowercase();
                        if lower.ends_with(".usda") || lower.ends_with(".usdc") || lower.ends_with(".usd") {
                            if !usd_files.iter().any(|x| x == rel) {
                                usd_files.push(rel.to_string());
                            }
                            if lower.ends_with(".usda") && rel.matches('/').count() <= 1 && root_usda_rel.is_none() {
                                *root_usda_rel = Some(rel.to_string());
                            }
                        } else if thumbnail_url.is_none()
                            && lower.contains(".thumbs")
                            && (lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".webp"))
                        {
                            *thumbnail_url = Some(format!("{base_resolve_url}/{rel}"));
                        }
                    }
                }
                for v in map.values() {
                    if v.is_object() || v.is_array() {
                        stack.push(v);
                    }
                }
            }
            _ => {}
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct SimReadyAssetQuery {
    pub id: String,
}

/// `GET /api/cots/simready/asset?id=<asset_id>`
pub async fn get_asset(
    State(st): State<AppState>,
    _a: AuthUser,
    Query(q): Query<SimReadyAssetQuery>,
) -> ApiResult<Json<Value>> {
    let detail = resolve_package_detail(&st, &q.id).await?;
    Ok(Json(serde_json::to_value(detail).unwrap_or(Value::Null)))
}

#[derive(Debug, Deserialize)]
pub struct SimReadyFetchReq {
    pub asset_id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub allow_custom_license: Option<bool>,
    #[serde(default)]
    pub max_tris: Option<usize>,
}

fn find_converter() -> (String, PathBuf) {
    let python = std::env::var("GC_SIMREADY_PYTHON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if FsPath::new("/opt/simready-venv/bin/python3").exists() {
                "/opt/simready-venv/bin/python3".to_string()
            } else {
                "python3".to_string()
            }
        });
    let script = std::env::var("GC_SIMREADY_CONVERTER")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let installed = PathBuf::from("/usr/local/bin/simready-convert.py");
            if installed.exists() {
                installed
            } else {
                PathBuf::from("tools/simready_convert.py")
            }
        });
    (python, script)
}

/// `POST /api/documents/{id}/simready/fetch`: download a pinned NVIDIA SimReady
/// OpenUSD package (geometry + physics files only), convert once via `usd-core`
/// to binary STL + `UsdPhysics` metadata (permanently cached by `content_hash`),
/// store in the document's blob store, and analyze with the geometry kernel.
pub async fn fetch_into_document(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Json(req): Json<SimReadyFetchReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(
        access.can_edit(),
        "editor role required to import SimReady assets",
    )?;

    let detail = resolve_package_detail(&st, &req.asset_id).await?;
    if !detail.permissive_cache_ok && !req.allow_custom_license.unwrap_or(false) {
        return Err(ApiError::bad(format!(
            "SimReady asset '{}' uses custom OEM license '{}'. Review terms at {} and pass allow_custom_license: true to import.",
            detail.name, detail.license, detail.hf_url
        )));
    }

    let root_rel = detail.root_usda_rel.clone().ok_or_else(|| {
        ApiError::upstream(format!(
            "SimReady package '{}' has no discoverable OpenUSD root stage (.usda/.usdc)",
            detail.id
        ))
    })?;

    // Bump cache suffix (`v2`) whenever the OpenUSD -> STL converter improves mesh quality
    // so older cached STLs (e.g. v1 strided-decimated meshes) are cleanly reconverted.
    const CONVERTER_CACHE_VER: &str = "v2";
    let cache_root = simready_cache_dir(&st);
    let conv_dir = cache_root.join("converted");
    let cached_stl_path = conv_dir.join(format!("{}.{}.stl", detail.content_hash, CONVERTER_CACHE_VER));
    let cached_meta_path = conv_dir.join(format!("{}.{}.meta.json", detail.content_hash, CONVERTER_CACHE_VER));

    let stl_r = cached_stl_path.clone();
    let meta_r = cached_meta_path.clone();
    let cached_hit = tokio::task::spawn_blocking(move || -> Option<(Vec<u8>, Value)> {
        let stl = std::fs::read(&stl_r).ok()?;
        let meta_raw = std::fs::read(&meta_r).ok()?;
        let meta: Value = serde_json::from_slice(&meta_raw).ok()?;
        if stl.len() >= 84 {
            Some((stl, meta))
        } else {
            None
        }
    })
    .await
    .ok()
    .flatten();

    let (stl_bytes, physics_meta, was_cached): (Vec<u8>, Value, bool) =
        if let Some((b, m)) = cached_hit {
            (b, m, true)
        } else {
            // Stage only geometry/physics USD files in a scratch directory under cache_root.
            let stage_dir = cache_root.join("stage").join(&detail.content_hash);
            let files_to_fetch: Vec<String> = if detail.usd_files.is_empty() {
                vec![root_rel.clone()]
            } else {
                detail
                    .usd_files
                    .iter()
                    .take(MAX_USD_FILES_PER_PKG)
                    .cloned()
                    .collect()
            };

            let mut total_downloaded: usize = 0;
            for rel in &files_to_fetch {
                let clean_rel = rel.trim_start_matches("./").trim_start_matches('/');
                if clean_rel.is_empty() || clean_rel.contains("..") {
                    continue;
                }
                let file_url = format!("{}/{}", detail.base_resolve_url, clean_rel);
                let bytes = match simready_https_get(
                    &file_url,
                    MAX_USD_FILE_BYTES,
                    Duration::from_secs(30),
                    &format!("SimReady USD {clean_rel}"),
                )
                .await
                {
                    Ok(b) => b,
                    Err(_) if clean_rel != root_rel.trim_start_matches('/') => continue,
                    Err(e) => return Err(e),
                };
                total_downloaded = total_downloaded.saturating_add(bytes.len());
                if total_downloaded > MAX_PACKAGE_TOTAL_BYTES {
                    return Err(ApiError::bad(
                        "SimReady package USD geometry exceeds 90 MB limit",
                    ));
                }
                let dest = stage_dir.join(clean_rel);
                let b_write = bytes;
                tokio::task::spawn_blocking(move || -> std::io::Result<()> {
                    if let Some(p) = dest.parent() {
                        std::fs::create_dir_all(p)?;
                    }
                    std::fs::write(&dest, &b_write)
                })
                .await
                .map_err(|e| ApiError::internal(format!("stage write join error: {e}")))?
                .map_err(|e| ApiError::internal(format!("stage write failed: {e}")))?;
            }

            let root_local = stage_dir.join(root_rel.trim_start_matches("./").trim_start_matches('/'));
            let (python, script) = find_converter();
            let max_tris = req.max_tris.unwrap_or(85_000).clamp(10_000, 150_000);

            let conv_dir_mk = conv_dir.clone();
            let _ = tokio::task::spawn_blocking(move || std::fs::create_dir_all(&conv_dir_mk)).await;

            let tmp_stl = conv_dir.join(format!("{}.{}.tmp.stl", detail.content_hash, CONVERTER_CACHE_VER));
            let tmp_meta = conv_dir.join(format!("{}.{}.tmp.meta.json", detail.content_hash, CONVERTER_CACHE_VER));

            let output = tokio::time::timeout(
                Duration::from_secs(90),
                tokio::process::Command::new(&python)
                    .arg(&script)
                    .arg("--usd")
                    .arg(&root_local)
                    .arg("--out-stl")
                    .arg(&tmp_stl)
                    .arg("--out-meta")
                    .arg(&tmp_meta)
                    .arg("--max-tris")
                    .arg(max_tris.to_string())
                    .output(),
            )
            .await
            .map_err(|_| ApiError::upstream("SimReady OpenUSD conversion timed out (90s)"))?
            .map_err(|e| {
                ApiError::internal(format!(
                    "failed to launch SimReady OpenUSD converter ({python}): {e}"
                ))
            })?;

            // Clean up staged raw USD files immediately to keep /data slim.
            let stage_rm = stage_dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = std::fs::remove_dir_all(&stage_rm);
            })
            .await;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(ApiError::upstream(format!(
                    "OpenUSD conversion failed for '{}': {}",
                    detail.name,
                    stderr.trim()
                )));
            }

            let stl_r2 = tmp_stl.clone();
            let meta_r2 = tmp_meta.clone();
            let final_stl = cached_stl_path.clone();
            let final_meta = cached_meta_path.clone();
            let permissive = detail.permissive_cache_ok;
            let (stl_data, meta_val) = tokio::task::spawn_blocking(move || -> ApiResult<(Vec<u8>, Value)> {
                let stl = std::fs::read(&stl_r2)
                    .map_err(|e| ApiError::internal(format!("read converted STL: {e}")))?;
                let meta_raw = std::fs::read(&meta_r2)
                    .map_err(|e| ApiError::internal(format!("read converted meta: {e}")))?;
                let meta: Value = serde_json::from_slice(&meta_raw)
                    .map_err(|e| ApiError::internal(format!("parse converted meta: {e}")))?;
                if permissive {
                    let _ = std::fs::rename(&stl_r2, &final_stl);
                    let _ = std::fs::rename(&meta_r2, &final_meta);
                } else {
                    // Custom OEM license: do NOT retain cached redistribution copies on disk.
                    let _ = std::fs::remove_file(&stl_r2);
                    let _ = std::fs::remove_file(&meta_r2);
                }
                Ok((stl, meta))
            })
            .await
            .map_err(|e| ApiError::internal(format!("read converted join: {e}")))??;

            (stl_data, meta_val, false)
        };

    let t0 = Instant::now();
    let stem = req
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&detail.name);
    let safe_base = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ' ') { c } else { '_' })
        .collect::<String>();
    let file_name = sanitize_file_name(&format!("{}.stl", safe_base.trim()))
        .unwrap_or_else(|| "simready_asset.stl".to_string());

    let (did, uid, n) = (id.clone(), ctx.uid().to_string(), file_name.clone());
    let data_arc = Arc::new(stl_bytes);
    let data_for_db = Arc::clone(&data_arc);
    let (blob, added) = st
        .db
        .call(move |c| blobs::put(c, &did, &n, &data_for_db, &uid))
        .await?;

    let mut analysis = st
        .geometry
        .analyze(&blob.hash, &blob.name, data_arc, false)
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
            "document.simready_import",
            "document",
            Some(id),
            &ctx.ip,
            json!({
                "hash": blob.hash,
                "name": blob.name,
                "size": blob.size,
                "asset_id": detail.id,
                "oem": detail.oem,
                "license": detail.license,
                "cached": was_cached,
            }),
        )
        .await?;
    }

    Ok(Json(json!({
        "hash": blob.hash,
        "name": blob.name,
        "size": blob.size,
        "cached": was_cached,
        "part": {
            "id": detail.id,
            "name": detail.name,
            "description": format!("NVIDIA SimReady Central OpenUSD asset by {} ({})", detail.oem, detail.license),
            "category": detail.category,
            "family": "simready-usd",
            "page_url": detail.hf_url,
            "source_url": detail.usda_url.clone().unwrap_or_else(|| detail.hf_url.clone()),
            "catalog": "NVIDIA SimReady Central",
            "license": detail.license,
        },
        "simready": {
            "asset_id": detail.id,
            "package_id": detail.package_id,
            "oem": detail.oem,
            "category": detail.category,
            "license": detail.license,
            "permissive_cache_ok": detail.permissive_cache_ok,
            "hf_url": detail.hf_url,
            "usda_url": detail.usda_url,
            "thumbnail_url": detail.thumbnail_url,
            "physics": physics_meta,
        },
        "analysis": analysis,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pinned_hf_packaging_urls_and_infers_oem_category() {
        let franka = parse_packaging_url(
            "https://huggingface.co/datasets/frankarobotics/simready-assets/resolve/b54ce583ec4266d4b980c3bbc55c1019107311af/fr3v2_1/com.nvidia.simready.packaging.json",
        )
        .expect("franka url");
        assert_eq!(franka.id, "frankarobotics/simready-assets/fr3v2_1");
        assert_eq!(franka.oem, "Franka Robotics");
        assert_eq!(franka.category, "robot");
        assert_eq!(franka.commit, "b54ce583ec4266d4b980c3bbc55c1019107311af");

        let robotiq = parse_packaging_url(
            "https://huggingface.co/datasets/Robotiq-Official/simready-assets/resolve/3c296ea93075d743e8ef9a0324d37426f4c48/Robotiq_2F_85/com.nvidia.simready.packaging.json",
        )
        .expect("robotiq url");
        assert_eq!(robotiq.oem, "Robotiq");
        assert_eq!(robotiq.category, "gripper");
        assert_eq!(robotiq.name, "Robotiq 2F 85");

        let vertiv = parse_packaging_url(
            "https://huggingface.co/datasets/Vertiv/simready-assets/resolve/abcdef123456/CDU_Rack_01/com.nvidia.simready.packaging.json",
        )
        .expect("vertiv url");
        assert_eq!(vertiv.oem, "Vertiv");
        assert_eq!(vertiv.category, "factory");
    }

    #[test]
    fn license_allowlist_checks_permissive_terms() {
        assert!(is_permissive_license("cc-by-4.0"));
        assert!(is_permissive_license("Apache-2.0"));
        assert!(is_permissive_license("MIT"));
        assert!(!is_permissive_license("other"));
        assert!(!is_permissive_license("nvidia-proprietary"));
    }

    #[test]
    fn host_allowlist_blocks_arbitrary_hosts() {
        assert!(host_allowed("huggingface.co"));
        assert!(host_allowed("cdn-lfs-us-1.huggingface.co"));
        assert!(host_allowed("raw.githubusercontent.com"));
        assert!(!host_allowed("169.254.169.254"));
        assert!(!host_allowed("evil.example.com"));
    }
}
