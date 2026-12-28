//! Opt-in, strictly out-of-process `occt-rs` Canary Kernel Router with automatic
//! silent fallback to OCCT 7.9.3.
//!
//! **LGPL-2.1 Compliance:** `occt-rs` is NEVER linked into `gc-server`; all
//! communication goes strictly over HTTP to `GC_KERNEL_CANARY_URL`.
//!
//! **Off by default:** Unless `GC_KERNEL_CANARY_URL` is set and non-empty,
//! [`enabled`] returns `false` and production traffic takes the untouched OCCT
//! code path. Any error, timeout, or ineligibility falls back silently to OCCT.

use gc_core::{Document, TabKind};
use gc_features::regen::Sources;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const DEFAULT_TIMEOUT_MS: u64 = 2000;
const NEGATIVE_CACHE_CAP: usize = 512;

/// Bounded FIFO negative cache of studio fingerprints that `occt-shadow`
/// deterministically declined (`eligible: false`) or timed out on.
/// Any edit to features, sketches, variables, rollback, configuration, or
/// quality changes the BLAKE3 key and immediately bypasses the cache.
struct NegativeCache {
    set: HashSet<[u8; 32]>,
    order: VecDeque<[u8; 32]>,
}

impl NegativeCache {
    fn new() -> Self {
        Self {
            set: HashSet::new(),
            order: VecDeque::new(),
        }
    }

    fn contains(&self, key: &[u8; 32]) -> bool {
        self.set.contains(key)
    }

    fn insert(&mut self, key: [u8; 32]) {
        if self.set.insert(key) {
            self.order.push_back(key);
            while self.order.len() > NEGATIVE_CACHE_CAP {
                if let Some(old) = self.order.pop_front() {
                    self.set.remove(&old);
                }
            }
        }
    }
}

fn negative_cache() -> &'static Mutex<NegativeCache> {
    static CACHE: OnceLock<Mutex<NegativeCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(NegativeCache::new()))
}

fn studio_negative_key(studio_json: &Value, quality: &str) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new();
    hasher.update(quality.as_bytes());
    hasher.update(&[0u8]);
    if let Ok(bytes) = serde_json::to_vec(studio_json) {
        hasher.update(&bytes);
    }
    *hasher.finalize().as_bytes()
}

/// Verified PartStudio feature kinds supported by the out-of-process `occt-rs` worker.
pub const ALLOWED_FEATURES: &[&str] = &[
    "plane",
    "sketch",
    "sketch3d",
    "composite_curve",
    "helix",
    "extrude",
    "revolve",
    "sweep",
    "pipe",
    "hole",
    "boolean",
    "split",
    "transform",
    "linear_pattern",
    "circular_pattern",
    "mirror",
    "loft",
    "fillet",
    "chamfer",
    "full_round",
    "face_fillet",
    "height_field_slab",
    "shell",
    "offset",
    "draft",
    "thicken",
    "delete_face",
    "offset_face",
    "move_face",
    "remove_parts",
    "canvas",
    "sheet_metal",
    "ellipsoid",
    "transition_loft",
    "minkowski_sum",
    "motion_sweep",
    "unify",
    "unify_same_domain",
];

#[derive(Debug, Clone)]
pub struct CanaryConfig {
    pub base_url: String,
    pub percent: u8,
    pub docs: Vec<String>,
    pub users: Vec<String>,
    pub timeout_ms: u64,
}

impl CanaryConfig {
    fn from_env() -> Option<Self> {
        let base_url = std::env::var("GC_KERNEL_CANARY_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())?;
        let percent = std::env::var("GC_KERNEL_CANARY_PERCENT")
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok())
            .map(|p| p.min(100) as u8)
            .unwrap_or(0);
        let docs = std::env::var("GC_KERNEL_CANARY_DOCS")
            .ok()
            .map(|s| {
                s.split(',')
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let users = std::env::var("GC_KERNEL_CANARY_USERS")
            .ok()
            .map(|s| {
                s.split(',')
                    .map(|p| p.trim().to_ascii_lowercase())
                    .filter(|p| !p.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let timeout_ms = std::env::var("GC_KERNEL_CANARY_TIMEOUT_MS")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|&ms| ms > 0)
            .unwrap_or(DEFAULT_TIMEOUT_MS);
        tracing::info!(
            url = %base_url,
            percent,
            doc_prefixes = docs.len(),
            user_allowlist = users.len(),
            timeout_ms,
            "occt-rs kernel canary router enabled"
        );
        Some(Self {
            base_url,
            percent,
            docs,
            users,
            timeout_ms,
        })
    }
}

struct CanaryCounters {
    attempts: AtomicU64,
    served: AtomicU64,
    fallbacks: AtomicU64,
    timeouts: AtomicU64,
    errors: AtomicU64,
}

impl CanaryCounters {
    const fn new() -> Self {
        Self {
            attempts: AtomicU64::new(0),
            served: AtomicU64::new(0),
            fallbacks: AtomicU64::new(0),
            timeouts: AtomicU64::new(0),
            errors: AtomicU64::new(0),
        }
    }
}

static COUNTERS: CanaryCounters = CanaryCounters::new();

fn config() -> Option<&'static CanaryConfig> {
    static CONFIG: OnceLock<Option<CanaryConfig>> = OnceLock::new();
    CONFIG.get_or_init(CanaryConfig::from_env).as_ref()
}

fn http_client() -> Option<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            crate::init_tls();
            reqwest::Client::builder()
                .pool_idle_timeout(Duration::from_secs(30))
                .build()
                .ok()
        })
        .as_ref()
}

/// True when `GC_KERNEL_CANARY_URL` is configured and non-empty.
#[inline]
pub fn enabled() -> bool {
    config().is_some()
}

/// Deterministic bucket in `0..100` derived from `doc_id` via BLAKE3.
pub fn doc_bucket(doc_id: &str) -> u8 {
    let hash = blake3::hash(doc_id.as_bytes());
    let b = hash.as_bytes();
    let n = u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
    (n % 100) as u8
}

/// Returns `true` if the request (`doc_id`, optional caller `user_email`) should
/// be routed to the `occt-rs` canary under `cfg`.
pub fn should_route(cfg: &CanaryConfig, doc_id: &str, user_email: Option<&str>) -> bool {
    if let Some(email) = user_email {
        let normalized = email.trim();
        if !normalized.is_empty()
            && cfg
                .users
                .iter()
                .any(|u| !u.is_empty() && u.eq_ignore_ascii_case(normalized))
        {
            return true;
        }
    }
    if cfg
        .docs
        .iter()
        .any(|prefix| !prefix.is_empty() && doc_id.starts_with(prefix))
    {
        return true;
    }
    if cfg.percent == 0 {
        return false;
    }
    if cfg.percent >= 100 {
        return true;
    }
    doc_bucket(doc_id) < cfg.percent
}

/// True when the request is both targeted by the canary router AND locally
/// eligible for `occt-rs`, so it should try `occt-rs` instead of serving a
/// cached C++ OCCT result from disk.
pub fn should_bypass_disk_cache(
    doc: &Document,
    tab_id: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
    sources: &Sources,
    user_email: Option<&str>,
) -> bool {
    config().is_some_and(|cfg| {
        should_route(cfg, &doc.id, user_email)
            && is_studio_eligible(doc, tab_id, rollback, configuration, sources).is_ok()
    })
}

/// Fast local pre-flight check (microseconds, zero network I/O) verifying whether
/// a regeneration request is eligible for the out-of-process `occt-rs` worker.
pub fn is_studio_eligible(
    doc: &Document,
    tab_id: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
    sources: &Sources,
) -> Result<(), String> {
    if !sources.is_empty() {
        return Err("external derived sources present".to_string());
    }
    let Some(tab) = doc.tabs.get(tab_id) else {
        return Err(format!("tab `{tab_id}` not found"));
    };
    let TabKind::PartStudio(ps) = &tab.kind else {
        return Err("tab is not a PartStudio".to_string());
    };
    if let Some(c) = configuration {
        if !ps.configurations.contains_key(c) {
            return Err(format!("configuration `{c}` does not exist"));
        }
    }
    let ps_eff = ps.configured(configuration);
    for feat in ps_eff.ordered_features() {
        if !feat.suppressed && !ALLOWED_FEATURES.contains(&feat.kind.as_str()) {
            return Err(format!("unsupported active feature `{}`", feat.kind));
        }
        if rollback == Some(feat.id.as_str()) {
            break;
        }
    }
    Ok(())
}

/// Attempt regeneration via the out-of-process `occt-rs` canary worker.
///
/// Returns `Some(result)` only on a verified HTTP 200 response with
/// `eligible == true` and an array `result.bodies`. Returns `None` on any
/// ineligibility, routing miss, timeout, or error so the caller silently falls
/// back to OCCT 7.9.3.
pub async fn try_regenerate(
    doc: &Document,
    tab_id: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
    sources: &Sources,
    quality: &str,
    user_email: Option<&str>,
) -> Option<Value> {
    let cfg = config()?;
    let client = http_client()?;
    try_regenerate_with(
        cfg,
        client,
        &COUNTERS,
        Some(negative_cache()),
        doc,
        tab_id,
        rollback,
        configuration,
        sources,
        quality,
        user_email,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn try_regenerate_with(
    cfg: &CanaryConfig,
    client: &reqwest::Client,
    counters: &CanaryCounters,
    neg_cache: Option<&Mutex<NegativeCache>>,
    doc: &Document,
    tab_id: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
    sources: &Sources,
    quality: &str,
    user_email: Option<&str>,
) -> Option<Value> {
    if !should_route(cfg, &doc.id, user_email) {
        return None;
    }
    if let Err(reason) = is_studio_eligible(doc, tab_id, rollback, configuration, sources) {
        tracing::debug!(
            doc_id = %doc.id,
            tab_id = %tab_id,
            reason = %reason,
            "occt-rs canary skipped: studio ineligible"
        );
        return None;
    }
    let studio_json = match crate::shadow::prepare_studio_json(doc, tab_id, rollback, configuration)
    {
        Ok(v) => v,
        Err(e) => {
            tracing::debug!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                error = %e,
                "occt-rs canary failed to prepare studio; falling back to OCCT"
            );
            return None;
        }
    };

    let neg_key = studio_negative_key(&studio_json, quality);
    if let Some(nc) = neg_cache {
        if nc.lock().unwrap_or_else(|p| p.into_inner()).contains(&neg_key) {
            tracing::debug!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                quality = %quality,
                "occt-rs canary negative-cache hit; fast fallback to OCCT/disk-cache"
            );
            return None;
        }
    }

    // Offload 2D sketch constraint solving to a blocking thread so large multi-sketch
    // studios never stall the Tokio async runtime.
    let solved_sketches = {
        let doc_owned = doc.clone();
        let tab_owned = tab_id.to_string();
        let cfg_owned = configuration.map(str::to_string);
        tokio::task::spawn_blocking(move || {
            crate::shadow::solve_studio_sketches_for(&doc_owned, &tab_owned, cfg_owned.as_deref())
        })
        .await
        .unwrap_or_else(|_| Value::Object(serde_json::Map::new()))
    };

    counters.attempts.fetch_add(1, Ordering::Relaxed);
    let url = format!("{}/worker/rebuild", cfg.base_url.trim_end_matches('/'));
    let timeout = Duration::from_millis(cfg.timeout_ms.max(1));
    let payload = json!({
        "doc_id": doc.id,
        "tab_id": tab_id,
        "studio": studio_json,
        "solved_sketches": solved_sketches,
        "quality": quality,
        "timeout_ms": cfg.timeout_ms,
    });
    let started = Instant::now();

    let req_fut = async {
        let resp = client
            .post(&url)
            .timeout(timeout)
            .json(&payload)
            .send()
            .await?;
        let status = resp.status();
        if status != reqwest::StatusCode::OK {
            return Ok((status, None));
        }
        let body = resp.json::<Value>().await?;
        Ok::<_, reqwest::Error>((status, Some(body)))
    };

    match tokio::time::timeout(timeout, req_fut).await {
        Err(_) => {
            counters.timeouts.fetch_add(1, Ordering::Relaxed);
            counters.fallbacks.fetch_add(1, Ordering::Relaxed);
            if let Some(nc) = neg_cache {
                nc.lock().unwrap_or_else(|p| p.into_inner()).insert(neg_key);
            }
            tracing::debug!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                timeout_ms = cfg.timeout_ms,
                "occt-rs canary timed out; falling back to OCCT"
            );
            None
        }
        Ok(Err(e)) => {
            if e.is_timeout() {
                counters.timeouts.fetch_add(1, Ordering::Relaxed);
                if let Some(nc) = neg_cache {
                    nc.lock().unwrap_or_else(|p| p.into_inner()).insert(neg_key);
                }
            } else {
                counters.errors.fetch_add(1, Ordering::Relaxed);
            }
            counters.fallbacks.fetch_add(1, Ordering::Relaxed);
            tracing::debug!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                error = %e,
                "occt-rs canary request failed; falling back to OCCT"
            );
            None
        }
        Ok(Ok((status, None))) => {
            counters.errors.fetch_add(1, Ordering::Relaxed);
            counters.fallbacks.fetch_add(1, Ordering::Relaxed);
            tracing::debug!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                status = status.as_u16(),
                "occt-rs canary non-200 response; falling back to OCCT"
            );
            None
        }
        Ok(Ok((_, Some(mut body)))) => {
            if body.get("eligible").and_then(Value::as_bool) != Some(true) {
                let reason = body
                    .get("reason")
                    .or_else(|| body.get("fallback_reason"))
                    .and_then(Value::as_str)
                    .unwrap_or("worker reported ineligible");
                counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                if let Some(nc) = neg_cache {
                    nc.lock().unwrap_or_else(|p| p.into_inner()).insert(neg_key);
                }
                tracing::debug!(
                    doc_id = %doc.id,
                    tab_id = %tab_id,
                    reason = %reason,
                    "occt-rs canary declined studio; falling back to OCCT"
                );
                return None;
            }
            let has_bodies = body
                .get("result")
                .and_then(|r| r.get("bodies"))
                .is_some_and(Value::is_array);
            if !has_bodies {
                counters.errors.fetch_add(1, Ordering::Relaxed);
                counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                tracing::debug!(
                    doc_id = %doc.id,
                    tab_id = %tab_id,
                    "occt-rs canary response missing result.bodies array; falling back to OCCT"
                );
                return None;
            }
            let result = body.get_mut("result").map(Value::take)?;
            let body_count = result
                .get("bodies")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let elapsed_ms = (started.elapsed().as_secs_f64() * 100_000.0).round() / 100.0;
            counters.served.fetch_add(1, Ordering::Relaxed);
            tracing::info!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                quality = %quality,
                bodies = body_count,
                elapsed_ms,
                "occt-rs canary served regeneration"
            );
            Some(result)
        }
    }
}

/// Attempt STEP or binary STL export via the out-of-process `occt-rs` canary
/// worker (`POST /worker/export`).
///
/// Only handles full-PartStudio `step`/`stp`/`stl` exports without modeled
/// threads for routed canary users/docs. Returns `None` on any bypass,
/// ineligibility, timeout, or error so the caller silently falls back to OCCT.
#[allow(clippy::too_many_arguments)]
pub async fn try_export(
    doc: &Document,
    tab_id: &str,
    format: &str,
    body_id: Option<&str>,
    quality: Option<&str>,
    thread_geometry: bool,
    sources: &Sources,
    user_email: Option<&str>,
) -> Option<(Vec<u8>, &'static str, &'static str)> {
    let cfg = config()?;
    let client = http_client()?;
    try_export_with(
        cfg,
        client,
        &COUNTERS,
        doc,
        tab_id,
        format,
        body_id,
        quality,
        thread_geometry,
        sources,
        user_email,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn try_export_with(
    cfg: &CanaryConfig,
    client: &reqwest::Client,
    counters: &CanaryCounters,
    doc: &Document,
    tab_id: &str,
    format: &str,
    body_id: Option<&str>,
    quality: Option<&str>,
    thread_geometry: bool,
    sources: &Sources,
    user_email: Option<&str>,
) -> Option<(Vec<u8>, &'static str, &'static str)> {
    use base64::Engine as _;

    if thread_geometry {
        return None;
    }
    let fmt_lc = format.to_ascii_lowercase();
    let (worker_fmt, mime, ext) = match fmt_lc.as_str() {
        "step" | "stp" => ("step", "model/step", "step"),
        "stl" => ("stl_binary", "model/stl", "stl"),
        _ => return None,
    };
    if !should_route(cfg, &doc.id, user_email) {
        return None;
    }
    if is_studio_eligible(doc, tab_id, None, None, sources).is_err() {
        return None;
    }
    let tab = doc.tabs.get(tab_id)?;
    let studio_json = crate::shadow::prepare_studio_json(doc, tab_id, None, None).ok()?;
    let solved_sketches = {
        let doc_owned = doc.clone();
        let tab_owned = tab_id.to_string();
        tokio::task::spawn_blocking(move || {
            crate::shadow::solve_studio_sketches(&doc_owned, &tab_owned)
        })
        .await
        .unwrap_or_else(|_| Value::Object(serde_json::Map::new()))
    };

    let (lin_defl, ang_defl) = if quality == Some("fine") {
        (0.02_f64, 0.2_f64)
    } else {
        (0.05_f64, 0.35_f64)
    };

    counters.attempts.fetch_add(1, Ordering::Relaxed);
    let url = format!("{}/worker/export", cfg.base_url.trim_end_matches('/'));
    let timeout = Duration::from_millis(cfg.timeout_ms.max(1));
    let mut payload = json!({
        "studio": studio_json,
        "solved_sketches": solved_sketches,
        "format": worker_fmt,
        "name": tab.name,
        "linear_deflection": lin_defl,
        "angular_deflection": ang_defl,
    });
    if let Some(bid) = body_id.filter(|s| !s.is_empty()) {
        payload["body_id"] = json!(bid);
    }
    let started = Instant::now();

    let req_fut = async {
        let resp = client
            .post(&url)
            .timeout(timeout)
            .json(&payload)
            .send()
            .await?;
        let status = resp.status();
        if status != reqwest::StatusCode::OK {
            return Ok((status, None));
        }
        let body = resp.json::<Value>().await?;
        Ok::<_, reqwest::Error>((status, Some(body)))
    };

    match tokio::time::timeout(timeout, req_fut).await {
        Err(_) => {
            counters.timeouts.fetch_add(1, Ordering::Relaxed);
            counters.fallbacks.fetch_add(1, Ordering::Relaxed);
            None
        }
        Ok(Err(e)) => {
            if e.is_timeout() {
                counters.timeouts.fetch_add(1, Ordering::Relaxed);
            } else {
                counters.errors.fetch_add(1, Ordering::Relaxed);
            }
            counters.fallbacks.fetch_add(1, Ordering::Relaxed);
            None
        }
        Ok(Ok((_, None))) => {
            counters.errors.fetch_add(1, Ordering::Relaxed);
            counters.fallbacks.fetch_add(1, Ordering::Relaxed);
            None
        }
        Ok(Ok((_, Some(body)))) => {
            if body.get("eligible").and_then(Value::as_bool) != Some(true) {
                counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                return None;
            }
            let Some(data_str) = body.get("data").and_then(Value::as_str) else {
                counters.errors.fetch_add(1, Ordering::Relaxed);
                counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                return None;
            };
            let encoding = body
                .get("encoding")
                .and_then(Value::as_str)
                .unwrap_or("utf8");
            let bytes = match encoding {
                "utf8" | "utf-8" => data_str.as_bytes().to_vec(),
                "base64" => match base64::engine::general_purpose::STANDARD.decode(data_str) {
                    Ok(b) => b,
                    Err(_) => {
                        counters.errors.fetch_add(1, Ordering::Relaxed);
                        counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                        return None;
                    }
                },
                _ => {
                    counters.errors.fetch_add(1, Ordering::Relaxed);
                    counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                    return None;
                }
            };
            if bytes.is_empty() {
                counters.errors.fetch_add(1, Ordering::Relaxed);
                counters.fallbacks.fetch_add(1, Ordering::Relaxed);
                return None;
            }
            let elapsed_ms = (started.elapsed().as_secs_f64() * 100_000.0).round() / 100.0;
            counters.served.fetch_add(1, Ordering::Relaxed);
            tracing::info!(
                doc_id = %doc.id,
                tab_id = %tab_id,
                format = %worker_fmt,
                bytes = bytes.len(),
                elapsed_ms,
                "occt-rs canary served export"
            );
            Some((bytes, mime, ext))
        }
    }
}

/// Snapshot of canary router status and atomic counters for health/metrics endpoints.
pub fn stats() -> Value {
    let cfg = config();
    json!({
        "enabled": cfg.is_some(),
        "percent": cfg.map_or(0, |c| c.percent),
        "timeout_ms": cfg.map_or(DEFAULT_TIMEOUT_MS, |c| c.timeout_ms),
        "canary_attempts": COUNTERS.attempts.load(Ordering::Relaxed),
        "canary_served": COUNTERS.served.load(Ordering::Relaxed),
        "canary_fallbacks": COUNTERS.fallbacks.load(Ordering::Relaxed),
        "canary_timeouts": COUNTERS.timeouts.load(Ordering::Relaxed),
        "canary_errors": COUNTERS.errors.load(Ordering::Relaxed),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use axum::routing::post;
    use axum::{Json, Router};
    use gc_core::model::{DataTab, ScadFile};
    use gc_core::{Feature, PartStudio, Tab};
    use std::collections::BTreeMap;

    fn make_feature(id: &str, order: &str, kind: &str, suppressed: bool) -> Feature {
        Feature {
            id: id.to_string(),
            name: format!("{kind}_{id}"),
            order: order.to_string(),
            kind: kind.to_string(),
            params: BTreeMap::new(),
            suppressed,
        }
    }

    fn make_doc_with_features(doc_id: &str, features: Vec<Feature>) -> Document {
        let mut doc = Document::new(doc_id, "Test Doc");
        let mut ps = PartStudio::default();
        for f in features {
            ps.features.insert(f.id.clone(), f);
        }
        doc.tabs.insert(
            "t1".to_string(),
            Tab {
                id: "t1".to_string(),
                name: "Part Studio 1".to_string(),
                order: "a".to_string(),
                kind: TabKind::PartStudio(ps),
            },
        );
        doc
    }

    #[test]
    fn eligibility_allowlist_and_exclusions() {
        let sources = Sources::new();

        // Eligible: plane + sketch + extrude + revolve + sweep + pipe + split + helix + fillet + sheet_metal + suppressed import
        let doc = make_doc_with_features(
            "doc-1",
            vec![
                make_feature("f1", "a", "plane", false),
                make_feature("f2", "b", "sketch", false),
                make_feature("f3", "c", "extrude", false),
                make_feature("f4", "d", "revolve", false),
                make_feature("f4b", "d2", "sweep", false),
                make_feature("f4c", "d3", "pipe", false),
                make_feature("f4d", "d4", "split", false),
                make_feature("f4e", "d5", "helix", false),
                make_feature("f4f", "d6", "sketch3d", false),
                make_feature("f4g", "d7", "composite_curve", false),
                make_feature("f4h", "d8", "sheet_metal", false),
                make_feature("f5", "e", "fillet", false),
                make_feature("f6", "f", "import", true),
            ],
        );
        assert!(is_studio_eligible(&doc, "t1", None, None, &sources).is_ok());

        // Allows rollback (including rolling back before an unsupported feature) and known configurations
        assert!(is_studio_eligible(&doc, "t1", Some("f3"), None, &sources).is_ok());
        // Unknown configuration falls back cleanly to OCCT
        assert!(is_studio_eligible(&doc, "t1", None, Some("M5"), &sources).is_err());

        // Eligible when an unsupported feature lies strictly after the rollback bar
        let doc_with_late_import = make_doc_with_features(
            "doc-rb",
            vec![
                make_feature("f1", "a", "sketch", false),
                make_feature("f2", "b", "extrude", false),
                make_feature("f3", "c", "import", false),
            ],
        );
        assert!(is_studio_eligible(&doc_with_late_import, "t1", Some("f2"), None, &sources).is_ok());
        assert!(is_studio_eligible(&doc_with_late_import, "t1", None, None, &sources).is_err());

        // New mainstream features are allowed
        let doc_mainstream = make_doc_with_features(
            "doc-ms",
            vec![
                make_feature("f1", "a", "height_field_slab", false),
                make_feature("f2", "b", "full_round", false),
                make_feature("f3", "c", "face_fillet", false),
                make_feature("f4", "d", "move_face", false),
            ],
        );
        assert!(is_studio_eligible(&doc_mainstream, "t1", None, None, &sources).is_ok());

        // Rejects non-empty external derived sources
        let mut non_empty_sources = Sources::new();
        non_empty_sources.insert(
            "other-doc".to_string(),
            std::sync::Arc::new(Document::new("other-doc", "Other")),
        );
        assert!(is_studio_eligible(&doc, "t1", None, None, &non_empty_sources).is_err());

        // Rejects active unsupported feature kinds: import, derived, scad, script
        for unsupported in ["import", "derived", "scad", "script"] {
            let bad_doc = make_doc_with_features(
                "doc-bad",
                vec![
                    make_feature("f1", "a", "sketch", false),
                    make_feature("f2", "b", unsupported, false),
                ],
            );
            let err = is_studio_eligible(&bad_doc, "t1", None, None, &sources)
                .expect_err("should reject unsupported active feature");
            assert!(
                err.contains(unsupported),
                "expected reason to mention `{unsupported}`, got: {err}"
            );
        }

        // Rejects non-PartStudio tabs (Scad / Assembly)
        let mut non_ps = Document::new("doc-scad", "SCAD Doc");
        non_ps.tabs.insert(
            "t_scad".to_string(),
            Tab {
                id: "t_scad".to_string(),
                name: "Script".to_string(),
                order: "a".to_string(),
                kind: TabKind::Scad(ScadFile::default()),
            },
        );
        non_ps.tabs.insert(
            "t_asm".to_string(),
            Tab {
                id: "t_asm".to_string(),
                name: "Asm".to_string(),
                order: "b".to_string(),
                kind: TabKind::Assembly(DataTab::default()),
            },
        );
        assert!(is_studio_eligible(&non_ps, "t_scad", None, None, &sources).is_err());
        assert!(is_studio_eligible(&non_ps, "t_asm", None, None, &sources).is_err());
    }

    #[test]
    fn deterministic_routing_and_doc_prefix_override() {
        let cfg_zero = CanaryConfig {
            base_url: "http://127.0.0.1:8090".to_string(),
            percent: 0,
            docs: vec!["canary-".to_string(), "vip_123".to_string()],
            users: vec!["tester@example.com".to_string()],
            timeout_ms: 2000,
        };
        assert!(!should_route(&cfg_zero, "regular-doc-1", None));
        assert!(!should_route(&cfg_zero, "regular-doc-2", Some("other@example.com")));
        assert!(should_route(&cfg_zero, "regular-doc-2", Some("tester@example.com")));
        assert!(should_route(&cfg_zero, "regular-doc-2", Some("TESTER@EXAMPLE.COM")));
        assert!(should_route(&cfg_zero, "canary-abc", None));
        assert!(should_route(&cfg_zero, "vip_123456", Some("other@example.com")));

        let cfg_full = CanaryConfig {
            base_url: "http://127.0.0.1:8090".to_string(),
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 2000,
        };
        for i in 0..50 {
            assert!(should_route(&cfg_full, &format!("doc-{i}"), None));
        }

        let cfg_half = CanaryConfig {
            base_url: "http://127.0.0.1:8090".to_string(),
            percent: 50,
            docs: vec!["forced-".to_string()],
            users: vec![],
            timeout_ms: 2000,
        };
        assert!(should_route(&cfg_half, "forced-any-doc", None));
        let mut routed = 0usize;
        for i in 0..200 {
            let id = format!("sample-doc-{i}");
            let first = should_route(&cfg_half, &id, None);
            let second = should_route(&cfg_half, &id, None);
            assert_eq!(first, second, "routing must be deterministic for `{id}`");
            if first {
                routed += 1;
            }
        }
        assert!(
            (60..=140).contains(&routed),
            "expected ~50% of 200 docs routed, got {routed}"
        );
    }

    async fn spawn_mock_worker(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock worker");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn mock_worker_served_declined_error_and_timeout() {
        let doc = make_doc_with_features(
            "doc-canary-1",
            vec![
                make_feature("f1", "a", "sketch", false),
                make_feature("f2", "b", "extrude", false),
            ],
        );
        let sources = Sources::new();
        let client = http_client().expect("reqwest client");

        // 1. Valid `eligible: true` response returns Some(result)
        let ok_app = Router::new().route(
            "/worker/rebuild",
            post(|Json(req): Json<Value>| async move {
                assert_eq!(req["doc_id"], "doc-canary-1");
                assert_eq!(req["tab_id"], "t1");
                assert_eq!(req["quality"], "standard");
                assert!(req["studio"].is_object());
                assert!(req["solved_sketches"].is_object());
                assert_eq!(req["timeout_ms"], 1000);
                (
                    StatusCode::OK,
                    Json(json!({
                        "eligible": true,
                        "result": {
                            "bodies": [{ "id": "b1", "name": "Part 1", "hash": "h1" }],
                            "features": {},
                            "timings": { "regen_ms": 1.25 }
                        }
                    })),
                )
            }),
        );
        let ok_url = spawn_mock_worker(ok_app).await;
        let counters = CanaryCounters::new();
        let cfg = CanaryConfig {
            base_url: ok_url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 1000,
        };
        let res = try_regenerate_with(
            &cfg, client, &counters, None, &doc, "t1", None, None, &sources, "standard", None,
        )
        .await;
        let val = res.expect("valid canary response should return Some");
        assert_eq!(val["bodies"][0]["id"], "b1");
        assert_eq!(counters.attempts.load(Ordering::Relaxed), 1);
        assert_eq!(counters.served.load(Ordering::Relaxed), 1);
        assert_eq!(counters.fallbacks.load(Ordering::Relaxed), 0);
        assert_eq!(counters.errors.load(Ordering::Relaxed), 0);
        assert_eq!(counters.timeouts.load(Ordering::Relaxed), 0);

        // 2. `eligible: false` returns None (clean fallback)
        let declined_app = Router::new().route(
            "/worker/rebuild",
            post(|| async {
                (
                    StatusCode::OK,
                    Json(json!({
                        "eligible": false,
                        "reason": "unsupported sketch constraint"
                    })),
                )
            }),
        );
        let declined_url = spawn_mock_worker(declined_app).await;
        let counters = CanaryCounters::new();
        let cfg = CanaryConfig {
            base_url: declined_url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 1000,
        };
        let res = try_regenerate_with(
            &cfg, client, &counters, None, &doc, "t1", None, None, &sources, "standard", None,
        )
        .await;
        assert!(res.is_none());
        assert_eq!(counters.attempts.load(Ordering::Relaxed), 1);
        assert_eq!(counters.served.load(Ordering::Relaxed), 0);
        assert_eq!(counters.fallbacks.load(Ordering::Relaxed), 1);
        assert_eq!(counters.errors.load(Ordering::Relaxed), 0);
        assert_eq!(counters.timeouts.load(Ordering::Relaxed), 0);

        // 3. HTTP 500 returns None (error fallback)
        let err_app = Router::new().route(
            "/worker/rebuild",
            post(|| async { (StatusCode::INTERNAL_SERVER_ERROR, "boom") }),
        );
        let err_url = spawn_mock_worker(err_app).await;
        let counters = CanaryCounters::new();
        let cfg = CanaryConfig {
            base_url: err_url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 1000,
        };
        let res = try_regenerate_with(
            &cfg, client, &counters, None, &doc, "t1", None, None, &sources, "standard", None,
        )
        .await;
        assert!(res.is_none());
        assert_eq!(counters.attempts.load(Ordering::Relaxed), 1);
        assert_eq!(counters.fallbacks.load(Ordering::Relaxed), 1);
        assert_eq!(counters.errors.load(Ordering::Relaxed), 1);
        assert_eq!(counters.timeouts.load(Ordering::Relaxed), 0);

        // 4. Malformed `eligible: true` without `result.bodies` array returns None (error fallback)
        let malformed_app = Router::new().route(
            "/worker/rebuild",
            post(|| async {
                (
                    StatusCode::OK,
                    Json(json!({
                        "eligible": true,
                        "result": { "bodies": "not-an-array" }
                    })),
                )
            }),
        );
        let malformed_url = spawn_mock_worker(malformed_app).await;
        let counters = CanaryCounters::new();
        let cfg = CanaryConfig {
            base_url: malformed_url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 1000,
        };
        let res = try_regenerate_with(
            &cfg, client, &counters, None, &doc, "t1", None, None, &sources, "standard", None,
        )
        .await;
        assert!(res.is_none());
        assert_eq!(counters.attempts.load(Ordering::Relaxed), 1);
        assert_eq!(counters.fallbacks.load(Ordering::Relaxed), 1);
        assert_eq!(counters.errors.load(Ordering::Relaxed), 1);
        assert_eq!(counters.timeouts.load(Ordering::Relaxed), 0);

        // 5. Timeout returns None (timeout fallback)
        let slow_app = Router::new().route(
            "/worker/rebuild",
            post(|| async {
                tokio::time::sleep(Duration::from_millis(400)).await;
                (
                    StatusCode::OK,
                    Json(json!({
                        "eligible": true,
                        "result": { "bodies": [] }
                    })),
                )
            }),
        );
        let slow_url = spawn_mock_worker(slow_app).await;
        let counters = CanaryCounters::new();
        let cfg = CanaryConfig {
            base_url: slow_url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 50,
        };
        let res = try_regenerate_with(
            &cfg, client, &counters, None, &doc, "t1", None, None, &sources, "standard", None,
        )
        .await;
        assert!(res.is_none());
        assert_eq!(counters.attempts.load(Ordering::Relaxed), 1);
        assert_eq!(counters.fallbacks.load(Ordering::Relaxed), 1);
        assert_eq!(counters.timeouts.load(Ordering::Relaxed), 1);
        assert_eq!(counters.errors.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn mock_worker_export_step_stl_and_fallback() {
        use base64::Engine as _;

        let doc = make_doc_with_features(
            "doc-exp-1",
            vec![
                make_feature("f1", "a", "sketch", false),
                make_feature("f2", "b", "extrude", false),
            ],
        );
        let sources = Sources::new();
        let client = http_client().expect("reqwest client");

        let app = Router::new().route(
            "/worker/export",
            post(|Json(req): Json<Value>| async move {
                match req["format"].as_str() {
                    Some("step") => (
                        StatusCode::OK,
                        Json(json!({
                            "eligible": true,
                            "format": "step",
                            "encoding": "utf8",
                            "data": "ISO-10303-21;\nEND-ISO-10303-21;\n"
                        })),
                    ),
                    Some("stl_binary") => {
                        let raw = b"STL_BINARY_PAYLOAD";
                        let b64 = base64::engine::general_purpose::STANDARD.encode(raw);
                        (
                            StatusCode::OK,
                            Json(json!({
                                "eligible": true,
                                "format": "stl_binary",
                                "encoding": "base64",
                                "data": b64
                            })),
                        )
                    }
                    _ => (
                        StatusCode::OK,
                        Json(json!({ "eligible": false })),
                    ),
                }
            }),
        );
        let url = spawn_mock_worker(app).await;
        let cfg = CanaryConfig {
            base_url: url,
            percent: 0,
            docs: vec![],
            users: vec!["hello@example.com".to_string()],
            timeout_ms: 1000,
        };
        let counters = CanaryCounters::new();

        // Non-canary user bypasses cleanly
        assert!(try_export_with(
            &cfg, client, &counters, &doc, "t1", "step", None, None, false, &sources,
            Some("other@example.com"),
        )
        .await
        .is_none());
        assert_eq!(counters.attempts.load(Ordering::Relaxed), 0);

        // Canary user gets STEP export
        let (step_bytes, mime, ext) = try_export_with(
            &cfg, client, &counters, &doc, "t1", "step", None, None, false, &sources,
            Some("hello@example.com"),
        )
        .await
        .expect("STEP export should succeed");
        assert_eq!(mime, "model/step");
        assert_eq!(ext, "step");
        assert!(std::str::from_utf8(&step_bytes)
            .unwrap()
            .starts_with("ISO-10303-21;"));

        // Canary user gets binary STL export decoded from base64
        let (stl_bytes, mime, ext) = try_export_with(
            &cfg, client, &counters, &doc, "t1", "stl", None, Some("fine"), false, &sources,
            Some("hello@example.com"),
        )
        .await
        .expect("STL export should succeed");
        assert_eq!(mime, "model/stl");
        assert_eq!(ext, "stl");
        assert_eq!(stl_bytes, b"STL_BINARY_PAYLOAD");

        // Single-body export is routed with body_id; thread_geometry still bypasses to OCCT
        let (single_step, mime, ext) = try_export_with(
            &cfg, client, &counters, &doc, "t1", "step", Some("b1"), None, false, &sources,
            Some("hello@example.com"),
        )
        .await
        .expect("single-body STEP export should succeed");
        assert_eq!(mime, "model/step");
        assert_eq!(ext, "step");
        assert!(std::str::from_utf8(&single_step)
            .unwrap()
            .starts_with("ISO-10303-21;"));

        assert!(try_export_with(
            &cfg, client, &counters, &doc, "t1", "step", None, None, true, &sources,
            Some("hello@example.com"),
        )
        .await
        .is_none());
        assert_eq!(counters.served.load(Ordering::Relaxed), 3);
    }

    #[tokio::test]
    async fn prepares_doc_variables_configuration_and_rollback_for_worker() {
        let mut doc = make_doc_with_features(
            "doc-vars",
            vec![
                make_feature("f1", "a", "sketch", false),
                make_feature("f2", "b", "extrude", false),
                make_feature("f3", "c", "fillet", false),
            ],
        );
        doc.variables.insert("plate".to_string(), "12 mm".to_string());
        doc.variables.insert("override_me".to_string(), "1 mm".to_string());
        if let Some(TabKind::PartStudio(ps)) = doc.tabs.get_mut("t1").map(|t| &mut t.kind) {
            ps.variables.insert("override_me".to_string(), "5 mm".to_string());
            let mut cfg_m5 = BTreeMap::new();
            cfg_m5.insert("override_me".to_string(), "9 mm".to_string());
            ps.configurations.insert("M5".to_string(), cfg_m5);
        }

        let sources = Sources::new();
        assert!(is_studio_eligible(&doc, "t1", Some("f2"), Some("M5"), &sources).is_ok());

        let app = Router::new().route(
            "/worker/rebuild",
            post(|Json(req): Json<Value>| async move {
                assert_eq!(req["studio"]["variables"]["plate"], "12 mm");
                assert_eq!(req["studio"]["variables"]["override_me"], "9 mm");
                let feats = req["studio"]["features"].as_object().unwrap();
                assert!(feats.contains_key("f1"));
                assert!(feats.contains_key("f2"));
                assert!(!feats.contains_key("f3"), "f3 should be excluded by rollback=f2");
                (
                    StatusCode::OK,
                    Json(json!({
                        "eligible": true,
                        "result": { "bodies": [], "features": {}, "timings": { "kernel": "occt-rs" } }
                    })),
                )
            }),
        );
        let url = spawn_mock_worker(app).await;
        let cfg = CanaryConfig {
            base_url: url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 1000,
        };
        let counters = CanaryCounters::new();
        let client = http_client().expect("reqwest client");
        let res = try_regenerate_with(
            &cfg,
            client,
            &counters,
            None,
            &doc,
            "t1",
            Some("f2"),
            Some("M5"),
            &sources,
            "standard",
            None,
        )
        .await;
        assert!(res.is_some());
        assert_eq!(counters.served.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn negative_cache_skips_repeat_declined_studio_and_invalidates_on_edit() {
        let mut doc = make_doc_with_features(
            "doc-neg",
            vec![
                make_feature("f1", "a", "sketch", false),
                make_feature("f2", "b", "extrude", false),
            ],
        );
        let sources = Sources::new();
        let client = http_client().expect("reqwest client");
        let hits = std::sync::Arc::new(AtomicU64::new(0));
        let hits_clone = hits.clone();
        let app = Router::new().route(
            "/worker/rebuild",
            post(move || {
                let h = hits_clone.clone();
                async move {
                    h.fetch_add(1, Ordering::Relaxed);
                    (
                        StatusCode::OK,
                        Json(json!({
                            "eligible": false,
                            "fallback_reason": "draft offset collapsed"
                        })),
                    )
                }
            }),
        );
        let url = spawn_mock_worker(app).await;
        let cfg = CanaryConfig {
            base_url: url,
            percent: 100,
            docs: vec![],
            users: vec![],
            timeout_ms: 1000,
        };
        let counters = CanaryCounters::new();
        let neg = Mutex::new(NegativeCache::new());

        // First call hits worker and populates negative cache.
        assert!(try_regenerate_with(
            &cfg, client, &counters, Some(&neg), &doc, "t1", None, None, &sources, "standard", None,
        )
        .await
        .is_none());
        assert_eq!(hits.load(Ordering::Relaxed), 1);

        // Second identical call skips worker completely (<1 ms fast fallback).
        assert!(try_regenerate_with(
            &cfg, client, &counters, Some(&neg), &doc, "t1", None, None, &sources, "standard", None,
        )
        .await
        .is_none());
        assert_eq!(hits.load(Ordering::Relaxed), 1);

        // Editing a variable invalidates the negative cache key and retries the worker.
        doc.variables.insert("draft_deg".to_string(), "5 deg".to_string());
        assert!(try_regenerate_with(
            &cfg, client, &counters, Some(&neg), &doc, "t1", None, None, &sources, "standard", None,
        )
        .await
        .is_none());
        assert_eq!(hits.load(Ordering::Relaxed), 2);
    }
}
