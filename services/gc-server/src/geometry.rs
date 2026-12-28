//! Pluggable geometry backend: [`OcctGeometry`] computes exact B-rep with
//! OpenCascade; [`NoopGeometry`] answers without computing anything (tests,
//! servers built without a kernel).

use crate::store::Db;
use async_trait::async_trait;
use gc_core::Document;
use gc_features::import::Blobs;
use gc_features::regen::Sources;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, Weak};

/// R7-F: work on a rebuilt Component, run on a geometry worker thread.
pub type PartStudioFn =
    Box<dyn FnOnce(&gc_features::regen::Regen) -> Result<Value, String> + Send + 'static>;

#[derive(Debug, thiserror::Error)]
pub enum GeometryError {
    #[error("tab `{0}` not found")]
    NoTab(String),
    #[error("geometry regeneration failed: {0}")]
    Failed(String),
}

#[async_trait]
pub trait GeometryService: Send + Sync + 'static {
    /// Called once at start-up with the server's database, for backends
    /// that read stored files (CAD imports) while regenerating.
    fn bind_store(&self, db: Db) {
        let _ = db;
    }

    /// Product tree of an uploaded CAD file for the import dialog (see
    /// `gc_features::import::Parsed::analysis`). Parsing also warms the
    /// cache the first regeneration of the import will use.
    async fn analyze(
        &self,
        hash: &str,
        file_name: &str,
        bytes: Arc<Vec<u8>>,
        heal: bool,
    ) -> Result<Value, GeometryError> {
        let _ = (hash, file_name, bytes, heal);
        Err(GeometryError::Failed(
            "importing CAD files needs the Thrivima server's geometry kernel".into(),
        ))
    }

    /// Volumes of the parts of an uploaded CAD file (`{ volumes: {product
    /// id: mm³}, placed_mm3 }`), measured after the analysis has been shown:
    /// the analysis leaves them out because measuring is the slow part.
    async fn import_volumes(
        &self,
        hash: &str,
        file_name: &str,
        bytes: Arc<Vec<u8>>,
        heal: bool,
    ) -> Result<Value, GeometryError> {
        let _ = (hash, file_name, bytes, heal);
        Err(GeometryError::Failed(
            "measuring CAD files needs the Thrivima server's geometry kernel".into(),
        ))
    }

    /// Regenerate the geometry of one tab of `document` and return a
    /// backend-defined JSON description (bodies, meshes, errors, ...).
    async fn regenerate(&self, document: &Document, tab_id: &str) -> Result<Value, GeometryError>;

    /// Regenerate up to (and including) feature `rollback`, in a configuration.
    async fn regenerate_to(
        &self,
        document: &Document,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
    ) -> Result<Value, GeometryError> {
        let _ = (rollback, configuration);
        self.regenerate(document, tab_id).await
    }

    /// [`GeometryService::regenerate_to`] with the other documents Derived
    /// features read (R6; see `api/derived.rs`). Backends that cannot use
    /// them regenerate without.
    async fn regenerate_derived(
        &self,
        document: &Document,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
    ) -> Result<Value, GeometryError> {
        let _ = sources;
        self.regenerate_to(document, tab_id, rollback, configuration)
            .await
    }

    /// [`GeometryService::regenerate_derived`] for the regenerate endpoint:
    /// `opts` names the branch (the regeneration cache's slot) and the body
    /// hashes the client holds (sent back as `unchanged`).
    async fn regenerate_request(
        &self,
        document: &Document,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
        opts: RegenOptions,
    ) -> Result<Value, GeometryError> {
        let _ = opts;
        self.regenerate_derived(document, tab_id, rollback, configuration, sources)
            .await
    }

    /// [`GeometryService::regenerate_shared`] with pre-loaded `Arc<Document>`.
    async fn regenerate_shared(
        &self,
        document: Arc<Document>,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
        opts: RegenOptions,
    ) -> Result<Value, GeometryError> {
        self.regenerate_request(&document, tab_id, rollback, configuration, sources, opts)
            .await
    }

    /// Regenerate many tabs of one document, sending `(item.index, result)` as each finishes.
    async fn regenerate_batch(
        &self,
        document: Arc<Document>,
        doc_hash: String,
        sources: Sources,
        items: Vec<BatchRegenItem>,
        tx: tokio::sync::mpsc::UnboundedSender<(usize, Result<Value, GeometryError>)>,
    ) {
        for mut item in items {
            if tx.is_closed() {
                break;
            }
            item.opts.doc_hash.get_or_insert_with(|| doc_hash.clone());
            let idx = item.index;
            let res = self
                .regenerate_shared(
                    document.clone(),
                    &item.tab_id,
                    item.rollback.as_deref(),
                    item.configuration.as_deref(),
                    sources.clone(),
                    item.opts,
                )
                .await;
            if tx.send((idx, res)).is_err() {
                break;
            }
        }
    }

    /// [`GeometryService::export`] with Derived features' other documents (R6).
    async fn export_derived(
        &self,
        document: &Document,
        tab_id: &str,
        format: &str,
        body_id: Option<&str>,
        quality: Option<&str>,
        sources: Sources,
    ) -> Result<(Vec<u8>, &'static str, &'static str), GeometryError> {
        let _ = sources;
        self.export(document, tab_id, format, body_id, quality)
            .await
    }

    /// Hidden-line view geometry for one drawing sheet plus model bounding
    /// boxes of `sources` (see `gc_features::views::views_json`).
    async fn drawing_views(
        &self,
        document: &Document,
        drawing: Value,
        sheet_id: Option<String>,
        sources: Vec<Value>,
    ) -> Result<Value, GeometryError> {
        let _ = (document, drawing, sheet_id, sources);
        Err(GeometryError::Failed(
            "drawing views are not available on this server".into(),
        ))
    }

    /// Exact sections of one part at WCS heights for CAM (see
    /// `gc_features::cam::cam_sections`).
    async fn cam_sections(
        &self,
        document: &Document,
        req: crate::api::cam::CamGeometryReq,
    ) -> Result<Value, GeometryError> {
        let _ = (document, req);
        Err(GeometryError::Failed(
            "exact CAM geometry needs the Thrivima server's geometry kernel".into(),
        ))
    }

    /// R7-F: run `f` on the rebuilt Component `tab_id` (analysis, PMI).
    async fn with_part_studio(
        &self,
        document: &Document,
        tab_id: &str,
        configuration: Option<&str>,
        sources: Sources,
        f: PartStudioFn,
    ) -> Result<Value, GeometryError> {
        let _ = (document, tab_id, configuration, sources, f);
        Err(GeometryError::Failed(
            "analysis and PMI need the Thrivima server's geometry kernel".into(),
        ))
    }

    /// Export a tab: `(bytes, mime type, file extension)`.
    async fn export(
        &self,
        document: &Document,
        tab_id: &str,
        format: &str,
        body_id: Option<&str>,
        quality: Option<&str>,
    ) -> Result<(Vec<u8>, &'static str, &'static str), GeometryError> {
        let _ = (document, tab_id, body_id, quality);
        Err(GeometryError::Failed(format!(
            "export to `{format}` is not available on this server"
        )))
    }
}

/// Per-request options of [`GeometryService::regenerate_request`].
#[derive(Debug, Default, Clone)]
pub struct RegenOptions {
    /// Branch (or `at` reference) the document came from: with the document,
    /// tab and configuration, it names the regeneration cache's slot.
    pub branch: Option<String>,
    /// Body hashes the client already holds (perf contract; at most 4096 are used).
    pub known_bodies: Vec<String>,
    /// Display mesh quality (`draft`, `standard`, `fine`).
    pub mesh_quality: gc_features::regen::output::MeshQuality,
    /// Precomputed `Document::content_hash()` when already known by the caller.
    pub doc_hash: Option<String>,
    /// Longest the rebuild may run before it stops starting features
    /// (`gc_features::regen::with_time_limit`); `None`: no limit.
    pub time_limit: Option<std::time::Duration>,
    /// Authenticated caller email (used by opt-in `GC_KERNEL_CANARY_USERS` allowlist).
    pub user_email: Option<String>,
}

/// One element of [`GeometryService::regenerate_batch`].
#[derive(Debug, Clone)]
pub struct BatchRegenItem {
    pub index: usize,
    pub tab_id: String,
    pub rollback: Option<String>,
    pub configuration: Option<String>,
    pub opts: RegenOptions,
}

/// Most `known_bodies` entries a request may use.
const MAX_KNOWN_BODIES: usize = 4096;

/// Total system RAM in MiB on Linux (`/proc/meminfo`), if readable.
fn system_ram_mb() -> Option<usize> {
    let meminfo = std::fs::read_to_string("/proc/meminfo").ok()?;
    let line = meminfo.lines().find(|l| l.starts_with("MemTotal:"))?;
    let kb: usize = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb / 1024)
}

/// Kill switch and memory for incremental regeneration (`--regen-cache`,
/// `--regen-cache-mb`): half for kept states, split over the geometry
/// workers, and half for body output, shared by them all (a large model is
/// regenerated on one worker and needs the whole of it; output summaries get
/// half as much again, see regen/output.rs). When `total_mb == 0`, uses 25%
/// of system RAM clamped to 2048..=12288 MiB.
pub fn configure_regen_cache(on: bool, total_mb: usize) {
    let resolved_mb = if total_mb == 0 {
        system_ram_mb()
            .map(|ram| (ram / 4).clamp(2048, 12_288))
            .unwrap_or(2048)
    } else {
        total_mb
    };
    gc_features::regen::cache::set_enabled(on);
    let total = resolved_mb << 20;
    gc_features::regen::cache::set_budget(total / 2 / geometry_jobs().max(1));
    gc_features::regen::output::set_budget(total / 2);
}

/// Keep parsed imports in `dir` across restarts (`--import-cache-dir`). A
/// directory that cannot be created leaves it off: imports still work, they
/// are only read again after each restart.
pub fn configure_import_cache(dir: Option<std::path::PathBuf>, mb: u64) {
    let shown = dir.as_ref().map(|d| d.display().to_string());
    match gc_features::import::set_disk_cache(dir, mb << 20) {
        Ok(()) if shown.is_some() => tracing::info!(dir = shown, mb, "import cache on disk"),
        Ok(()) => {}
        Err(e) => {
            let _ = gc_features::import::set_disk_cache(None, 0);
            tracing::warn!(
                dir = shown,
                error = %e,
                "import cache directory unusable; imports are read again after each restart"
            );
        }
    }
}

/// Default backend: validates the tab and reports that no kernel is configured.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopGeometry;

#[async_trait]
impl GeometryService for NoopGeometry {
    async fn regenerate(&self, document: &Document, tab_id: &str) -> Result<Value, GeometryError> {
        if !document.tabs.contains_key(tab_id) {
            return Err(GeometryError::NoTab(tab_id.to_string()));
        }
        Ok(json!({ "tab_id": tab_id, "status": "not_configured", "bodies": [] }))
    }
}

/// Exact geometry with OpenCascade via `gc-features` (persistent naming,
/// per-feature status). OCCT shapes are not `Send`, so each request runs
/// entirely on a blocking thread.
#[derive(Default)]
pub struct OcctGeometry {
    db: OnceLock<Db>,
    /// Blob bytes some request is holding: a burst of regenerations of the
    /// tabs of one import (twenty Components opening at once) shares one
    /// copy of a large file instead of loading it twenty times.
    loading: Mutex<HashMap<String, Weak<Vec<u8>>>>,
    /// Geometry jobs allowed at once (see [`geometry_jobs`]).
    jobs: OnceLock<Arc<tokio::sync::Semaphore>>,
    /// Regenerations running now, by document content, tab, rollback and
    /// configuration: the same request arriving meanwhile (the Component
    /// and the assembly opening one import together) waits for that result
    /// instead of building the same bodies again.
    inflight: Mutex<HashMap<String, Arc<Shared>>>,
    /// Component regenerations run on these threads, a document's on the
    /// same one, because their cache is per thread (see [`Pool`]).
    pool: OnceLock<Arc<Pool>>,
    /// Slots being regenerated behind a result served from disk (see `warm`).
    warming: Arc<Mutex<std::collections::HashSet<String>>>,
    /// Monotonic generation per cache slot so background `warm` tasks never
    /// overwrite a newer foreground rebuild in the incremental cache.
    slot_gen: Arc<Mutex<HashMap<String, u64>>>,
    next_slot_gen: std::sync::atomic::AtomicU64,
}

type PoolJob = Box<dyn FnOnce() + Send + 'static>;

/// Long-lived geometry threads for Component regenerations.
///
/// OCCT shapes are not `Send`, so gc-features keeps regeneration states and
/// body output per thread. A document tab's regenerations go to the worker
/// that ran its last one: when that worker is idle, or busy with the same
/// tab (a preview and the pick model arrive together and then share the
/// cache), the job goes there; when it is busy with something else, the job
/// takes an idle worker (a cache miss, never a wait behind another document).
/// A job holds a geometry permit before it is placed, and there are as many
/// workers as permits, so an idle worker always exists.
struct Pool {
    senders: Vec<std::sync::mpsc::Sender<PoolJob>>,
    state: Mutex<PoolState>,
}

#[derive(Default)]
struct PoolState {
    /// Jobs placed on each worker and not finished.
    pending: Vec<usize>,
    /// The key of the last job placed on each worker.
    last: Vec<Option<String>>,
    /// Worker that ran a key last.
    affinity: HashMap<String, usize>,
}

/// Kept regeneration states unused this long are dropped by an idle worker,
/// seconds (`--regen-idle-min`; 0 keeps them until the memory budget needs
/// the room).
static REGEN_IDLE_SECS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(8 * 60 * 60);

/// See [`REGEN_IDLE_SECS`].
pub fn configure_regen_idle(minutes: u64) {
    REGEN_IDLE_SECS.store(
        minutes.saturating_mul(60),
        std::sync::atomic::Ordering::Relaxed,
    );
}

/// Keep finished Part Studio results in `dir` across restarts and idle
/// expiry (`--regen-disk-cache-dir`, see regen_disk.rs). A directory that
/// cannot be used leaves it off: every open is then regenerated as before.
pub fn configure_regen_disk_cache(dir: Option<std::path::PathBuf>, mb: u64) {
    let shown = dir.as_ref().map(|d| d.display().to_string());
    match crate::regen_disk::configure(dir, mb << 20) {
        Ok(()) if crate::regen_disk::enabled() => {
            tracing::info!(dir = shown, mb, "Component regen results kept on disk")
        }
        Ok(()) => {}
        Err(e) => tracing::warn!(
            dir = shown,
            error = %e,
            "result cache directory unusable; Part Studios are regenerated after each restart"
        ),
    }
}

impl Pool {
    fn new(n: usize) -> Arc<Pool> {
        let mut senders = Vec::with_capacity(n);
        for i in 0..n {
            let (tx, rx) = std::sync::mpsc::channel::<PoolJob>();
            std::thread::Builder::new()
                .name(format!("gc-regen-{i}"))
                .spawn(move || loop {
                    match rx.recv_timeout(std::time::Duration::from_secs(60)) {
                        Ok(job) => job(),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            let secs = REGEN_IDLE_SECS.load(std::sync::atomic::Ordering::Relaxed);
                            if secs == 0 {
                                continue;
                            }
                            let idle = std::time::Duration::from_secs(secs);
                            let a = gc_features::regen::cache::expire(idle);
                            let b = gc_features::regen::output::expire(idle);
                            let c = gc_features::regen::thread_model::expire_local(idle);
                            if a || b || c {
                                gc_features::release_free_memory();
                            }
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                })
                .expect("spawn a geometry worker");
            senders.push(tx);
        }
        Arc::new(Pool {
            state: Mutex::new(PoolState {
                pending: vec![0; n],
                last: vec![None; n],
                affinity: HashMap::new(),
            }),
            senders,
        })
    }

    /// Choose a worker for `key` and count the job on it.
    fn place(&self, key: &str) -> usize {
        let n = self.senders.len();
        let mut s = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let pref = s.affinity.get(key).copied().filter(|&w| w < n);
        let w = match pref {
            Some(w) if s.pending[w] == 0 || s.last[w].as_deref() == Some(key) => w,
            _ => {
                // Spread new keys: start the search for an idle worker at the key's hash.
                let start = key
                    .bytes()
                    .fold(0usize, |h, b| h.wrapping_mul(31).wrapping_add(b as usize))
                    % n.max(1);
                (0..n)
                    .map(|i| (start + i) % n)
                    .find(|&w| s.pending[w] == 0)
                    .or(pref)
                    .unwrap_or_else(|| (0..n).min_by_key(|&w| s.pending[w]).unwrap_or(0))
            }
        };
        s.pending[w] += 1;
        s.last[w] = Some(key.to_string());
        if s.affinity.len() > 8192 {
            s.affinity.clear();
        }
        s.affinity.insert(key.to_string(), w);
        w
    }

    fn done(&self, w: usize) {
        let mut s = self.state.lock().unwrap_or_else(|p| p.into_inner());
        s.pending[w] = s.pending[w].saturating_sub(1);
    }
}

/// One regeneration's result, awaited by every identical request that came while it ran.
type Shared = tokio::sync::OnceCell<Result<Arc<Value>, String>>;

/// How many geometry jobs run at once: `GC_GEOMETRY_JOBS`, else the cores
/// (2 to 8). Every job holds a whole model's B-rep and meshes; eighty-five
/// Components of one import opening together otherwise run eighty-five at
/// once, each on its own thread with its own malloc arena, and the peaks add
/// up (2.9 GB for the SO-101 arm, R6 measurement).
pub fn geometry_jobs() -> usize {
    std::env::var("GC_GEOMETRY_JOBS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or_else(|| {
            std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .clamp(2, 8)
        })
}

/// The pool key of the Component a drawing shows: its first view source's tab
/// (a `{document, tab}` object), keyed as that tab's regenerations are.
fn drawing_key(doc: &str, drawing: &Value, sources: &[Value]) -> String {
    fn tab_of(v: &Value) -> Option<String> {
        match v {
            Value::Object(m) => match (m.get("tab"), m.get("document")) {
                (Some(Value::String(t)), Some(_)) => Some(t.clone()),
                _ => m.values().find_map(tab_of),
            },
            Value::Array(a) => a.iter().find_map(tab_of),
            _ => None,
        }
    }
    let tab = sources
        .iter()
        .find_map(tab_of)
        .or_else(|| tab_of(drawing))
        .unwrap_or_default();
    format!("{doc}|{tab}")
}

/// Geometry jobs running now, across every request.
static ACTIVE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// RAII guard for `ACTIVE` that guarantees decrementing and memory trim even if
/// a blocking job panics.
struct ActiveGuard {
    t0: std::time::Instant,
}

impl ActiveGuard {
    fn new() -> Self {
        ACTIVE.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Self {
            t0: std::time::Instant::now(),
        }
    }
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        let last = ACTIVE.fetch_sub(1, std::sync::atomic::Ordering::SeqCst) == 1;
        if last || self.t0.elapsed().as_secs_f64() > 2.0 {
            gc_features::release_free_memory();
        }
    }
}

/// RAII guard for `OcctGeometry::inflight` entries so cancelled requests do not
/// leak map entries while still preserving deduplication for concurrent joiners.
struct InflightGuard<'a> {
    inflight: &'a Mutex<HashMap<String, Arc<Shared>>>,
    key: String,
    cell: Arc<Shared>,
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        let mut m = self.inflight.lock().unwrap_or_else(|p| p.into_inner());
        if m.get(&self.key).is_some_and(|c| Arc::ptr_eq(c, &self.cell))
            && (self.cell.initialized() || Arc::strong_count(&self.cell) <= 2)
        {
            m.remove(&self.key);
        }
    }
}

impl OcctGeometry {
    pub fn new() -> Self {
        Self::default()
    }

    /// One regeneration, as JSON (what [`GeometryService::regenerate_to`] shares).
    #[allow(clippy::too_many_arguments)]
    async fn regenerate_now(
        &self,
        doc: Arc<Document>,
        tab: String,
        rb: Option<String>,
        cfg: Option<String>,
        sources: Sources,
        opts: RegenOptions,
        blobs_override: Option<Arc<Blobs>>,
        defer_persist: bool,
    ) -> Result<Value, GeometryError> {
        // A batch is an assembly loading its Components: nobody is about to
        // edit them, so their kept states are not rebuilt behind a disk hit.
        let warm = !defer_persist;
        let t_blobs = std::time::Instant::now();
        let blobs = match blobs_override {
            Some(b) => b,
            None => Arc::new(self.prefetch_for_tabs(&doc, &[tab.as_str()]).await?),
        };
        let blobs_ms = ms(t_blobs.elapsed());
        let known: std::collections::HashSet<String> = opts
            .known_bodies
            .iter()
            .take(MAX_KNOWN_BODIES)
            .cloned()
            .collect();
        // Opt-in out-of-process `occt-rs` canary router (disabled by default).
        // Eligible studios try `occt-rs` FIRST (with its own sub-ms RAM cache).
        // Ineligible studios (e.g. `scad`, `import`, `frame`) reject locally in
        // microseconds with zero HTTP I/O, and BOTH ineligible studios and any
        // runtime fallback still use `/data/regen-cache` below so they never
        // stall waiting on cold C++ OCCT rebuilds.
        if crate::canary::enabled() {
            if let Some(mut v) = crate::canary::try_regenerate(
                &doc,
                &tab,
                rb.as_deref(),
                cfg.as_deref(),
                &sources,
                opts.mesh_quality.name(),
                opts.user_email.as_deref(),
            )
            .await
            {
                if !known.is_empty() {
                    let (sent, unchanged, triangles) =
                        crate::regen_disk::for_client(&mut v, &known);
                    if let Some(t) = v.get_mut("timings").and_then(Value::as_object_mut) {
                        t.insert("bodies_sent".into(), json!(sent));
                        t.insert("bodies_unchanged".into(), json!(unchanged));
                        t.insert("triangles_sent".into(), json!(triangles));
                    }
                }
                if let Some(t) = v.get_mut("timings").and_then(Value::as_object_mut) {
                    t.entry("queued_ms").or_insert_with(|| json!(0.0));
                    t.entry("blobs_ms").or_insert_with(|| json!(blobs_ms));
                }
                return Ok(v);
            }
        }
        // A result kept on disk answers without a worker: after a restart
        // every Part Studio is cold, and an assembly asks for hundreds.
        let disk_key = if crate::regen_disk::enabled() && gc_features::regen::cache::enabled() {
            let quality = opts.mesh_quality.name();
            let t_disk = std::time::Instant::now();
            let found = tokio::task::spawn_blocking({
                let (doc, tab, rb, cfg) = (doc.clone(), tab.clone(), rb.clone(), cfg.clone());
                let (blobs, sources, known) = (blobs.clone(), sources.clone(), known.clone());
                move || {
                    let key = gc_features::import::with_blobs(&blobs, || {
                        gc_features::regen::with_sources(&sources, || {
                            gc_features::regen::cache::result_key(
                                &doc,
                                &tab,
                                rb.as_deref(),
                                cfg.as_deref(),
                            )
                        })
                    })?;
                    let key = format!("{key}-{quality}");
                    let hit = crate::regen_disk::get(&key).map(|mut v| {
                        let counts = crate::regen_disk::for_client(&mut v, &known);
                        (v, counts)
                    });
                    Some((key, hit))
                }
            })
            .await
            .ok()
            .flatten();
            match found {
                Some((_, Some((mut v, (sent, unchanged, triangles))))) => {
                    let disk_ms = ms(t_disk.elapsed());
                    let features = v["features"].as_object().map_or(0, |m| m.len());
                    v["timings"] = json!({
                        "total_ms": disk_ms,
                        "regen_ms": 0.0,
                        "output_ms": disk_ms,
                        "mesh_ms": 0.0,
                        "mass_ms": 0.0,
                        "triangles_sent": triangles,
                        "features_rebuilt": 0,
                        "features_reused": features,
                        "bodies_sent": sent,
                        "bodies_unchanged": unchanged,
                        "cache": "disk",
                        "queued_ms": 0.0,
                        "blobs_ms": blobs_ms,
                    });
                    if warm {
                        self.warm(doc, tab, rb, cfg, sources, opts, blobs);
                    }
                    return Ok(v);
                }
                Some((key, None)) => Some(key),
                None => None,
            }
        } else {
            None
        };
        let slot = format!(
            "{}|{}|{tab}|{}",
            doc.id,
            opts.branch.as_deref().unwrap_or(""),
            cfg.as_deref().unwrap_or("")
        );
        let affinity = format!("{}|{tab}", doc.id);
        let limit = opts.time_limit;
        // Persist a complete result to `/data/regen-cache` whenever this key is
        // not yet on disk — even when the requesting browser already holds some
        // bodies in IndexedDB (`known_bodies` non-empty). Inside the worker the
        // body outputs are already built/cached in RAM, so serialising in full
        // before stripping `known` for the wire costs virtually nothing and
        // ensures returning users populate the disk cache instead of bypassing it.
        let need_disk_put = match (&disk_key, limit.is_none()) {
            (Some(k), true) => {
                let k2 = k.clone();
                !tokio::task::spawn_blocking(move || crate::regen_disk::exists(&k2))
                    .await
                    .unwrap_or(false)
            }
            _ => false,
        };
        self.bump_slot_gen(&slot);
        let shadow_ctx = crate::shadow::enabled().then(|| (Arc::clone(&doc), tab.clone()));
        let ((mut v, kept_for_disk), queued_ms) = self
            .on_worker(affinity, move || {
                // The limit starts when the job does, not while it waits for a worker.
                let run = || {
                    gc_features::regen::with_time_limit(limit, || {
                        gc_features::import::with_blobs(&blobs, || {
                            gc_features::regen::with_sources(&sources, || {
                                let (rg, report) = gc_features::regen::cache::regenerate(
                                    &doc,
                                    &tab,
                                    rb.as_deref(),
                                    cfg.as_deref(),
                                    &slot,
                                )?;
                                let (mut v, stats) = gc_features::regen::to_json_with(
                                    &rg,
                                    &gc_features::regen::output::Options {
                                        known: (!need_disk_put).then_some(&known),
                                        cache: gc_features::regen::cache::enabled(),
                                        quality: opts.mesh_quality,
                                    },
                                );
                                drop(rg);
                                // `total_ms` is replaced by the endpoint with the whole request's time.
                                v["timings"] = json!({
                                    "total_ms": report.regen_ms + stats.output_ms,
                                    "regen_ms": report.regen_ms,
                                    "output_ms": stats.output_ms,
                                    "mesh_ms": stats.mesh_ms,
                                    "mass_ms": stats.mass_ms,
                                    "triangles_sent": stats.triangles_sent,
                                    "features_rebuilt": report.features_rebuilt,
                                    "features_reused": report.features_reused,
                                    "bodies_sent": stats.bodies_sent,
                                    "bodies_unchanged": stats.bodies_unchanged,
                                    "cache": report.cache,
                                });
                                let kept = need_disk_put.then(|| v.clone());
                                if need_disk_put && !known.is_empty() {
                                    let (sent, unchanged, triangles) =
                                        crate::regen_disk::for_client(&mut v, &known);
                                    if let Some(t) =
                                        v.get_mut("timings").and_then(Value::as_object_mut)
                                    {
                                        t.insert("bodies_sent".into(), json!(sent));
                                        t.insert("bodies_unchanged".into(), json!(unchanged));
                                        t.insert("triangles_sent".into(), json!(triangles));
                                    }
                                }
                                Ok((v, kept))
                            })
                        })
                    })
                };
                if defer_persist {
                    gc_features::import::defer_persist(run)
                } else {
                    run()
                }
            })
            .await?;
        if let Some(t) = v.get_mut("timings").and_then(Value::as_object_mut) {
            t.insert("queued_ms".into(), json!(queued_ms));
            t.insert("blobs_ms".into(), json!(blobs_ms));
        }
        if let (Some(key), Some(mut kept)) = (disk_key, kept_for_disk) {
            if let Some(t) = kept.get_mut("timings").and_then(Value::as_object_mut) {
                t.insert("queued_ms".into(), json!(queued_ms));
                t.insert("blobs_ms".into(), json!(blobs_ms));
            }
            tokio::task::spawn_blocking(move || crate::regen_disk::put(&key, &kept));
        }
        if let Some((sdoc, stab)) = shadow_ctx {
            crate::shadow::submit_regen(&sdoc, &stab, &v);
        }
        Ok(v)
    }

    fn bump_slot_gen(&self, slot: &str) -> u64 {
        let g = self
            .next_slot_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        let mut m = self.slot_gen.lock().unwrap_or_else(|p| p.into_inner());
        if m.len() > 8192 {
            m.clear();
        }
        m.insert(slot.to_string(), g);
        g
    }

    /// After a result came from disk, regenerate it on its worker anyway,
    /// with nobody waiting: the kept states and meshes are what make the
    /// first edit incremental instead of a rebuild of every feature. One at a
    /// time per tab; the result is dropped.
    #[allow(clippy::too_many_arguments)]
    fn warm(
        &self,
        doc: Arc<Document>,
        tab: String,
        rb: Option<String>,
        cfg: Option<String>,
        sources: Sources,
        opts: RegenOptions,
        blobs: Arc<Blobs>,
    ) {
        let slot = format!(
            "{}|{}|{tab}|{}",
            doc.id,
            opts.branch.as_deref().unwrap_or(""),
            cfg.as_deref().unwrap_or("")
        );
        let expected_gen = self
            .slot_gen
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&slot)
            .copied()
            .unwrap_or(0);
        if !self
            .warming
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(slot.clone())
        {
            return;
        }
        let warming = self.warming.clone();
        let slot_gen = self.slot_gen.clone();
        let (sem, pool) = self.workers();
        tokio::spawn(async move {
            let affinity = format!("{}|{tab}", doc.id);
            let quality = opts.mesh_quality;
            let job_slot = slot.clone();
            let stale_now = || {
                slot_gen
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .get(&slot)
                    .copied()
                    .unwrap_or(0)
                    != expected_gen
            };
            if !stale_now() {
                let slot_gen_worker = slot_gen.clone();
                let _ = Self::run_on(sem, pool, affinity, move || {
                    let cur = slot_gen_worker
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .get(&job_slot)
                        .copied()
                        .unwrap_or(0);
                    if cur != expected_gen {
                        // A newer foreground edit already populated/claimed this slot; skip warming.
                        return Ok(());
                    }
                    gc_features::import::with_blobs(&blobs, || {
                        gc_features::regen::with_sources(&sources, || {
                            let (rg, _) = gc_features::regen::cache::regenerate(
                                &doc,
                                &tab,
                                rb.as_deref(),
                                cfg.as_deref(),
                                &job_slot,
                            )?;
                            gc_features::regen::to_json_with(
                                &rg,
                                &gc_features::regen::output::Options {
                                    known: None,
                                    cache: true,
                                    quality,
                                },
                            );
                            Ok(())
                        })
                    })
                })
                .await;
            }
            warming
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .remove(&slot);
        });
    }

    /// Runs `f` on the pool worker for `key` once a job slot is free (see
    /// [`Pool`]), with [`OcctGeometry::job`]'s memory release. Also returns how
    /// long the job waited before it started, in ms: for a permit, then on the
    /// worker's channel. That wait is invisible otherwise, and on a page that
    /// opens twenty tabs at once it is most of the time.
    async fn on_worker<T: Send + 'static>(
        &self,
        key: String,
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<(T, f64), GeometryError> {
        let (sem, pool) = self.workers();
        Self::run_on(sem, pool, key, f).await
    }

    fn workers(&self) -> (Arc<tokio::sync::Semaphore>, Arc<Pool>) {
        (
            self.jobs
                .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(geometry_jobs())))
                .clone(),
            self.pool.get_or_init(|| Pool::new(geometry_jobs())).clone(),
        )
    }

    /// [`OcctGeometry::on_worker`] without borrowing the service, for work
    /// that outlives the request.
    async fn run_on<T: Send + 'static>(
        sem: Arc<tokio::sync::Semaphore>,
        pool: Arc<Pool>,
        key: String,
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<(T, f64), GeometryError> {
        let asked = std::time::Instant::now();
        let permit = sem
            .acquire_owned()
            .await
            .map_err(|e| GeometryError::Failed(e.to_string()))?;
        let w = pool.place(&key);
        let (tx, rx) = tokio::sync::oneshot::channel();
        let p = pool.clone();
        let job: PoolJob = Box::new(move || {
            // Move the semaphore permit into the worker closure so cancelling
            // the request future never releases the permit while OCCT is still running.
            let _permit = permit;
            // Nobody waits for this result any more (the request was dropped:
            // a client that gave up, an MCP call past its timeout). A tab's
            // jobs queue on one worker, so running it anyway would keep the
            // next request for that tab waiting behind work nobody reads.
            if tx.is_closed() {
                p.done(w);
                return;
            }
            let active = ActiveGuard::new();
            let waited = ms(active.t0.duration_since(asked));
            let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
                .map(|r| r.map(|v| (v, waited)));
            if out.is_err() {
                // A panic may have left this thread's caches half written.
                gc_features::regen::cache::clear();
                gc_features::regen::output::clear();
            }
            drop(active);
            p.done(w);
            let _ = tx.send(out);
        });
        if pool.senders[w].send(job).is_err() {
            pool.done(w);
            return Err(GeometryError::Failed("geometry worker stopped".into()));
        }
        let out = match rx.await {
            Ok(Ok(r)) => r.map_err(GeometryError::Failed),
            Ok(Err(_)) => Err(GeometryError::Failed("geometry worker crashed".into())),
            Err(_) => Err(GeometryError::Failed("geometry worker stopped".into())),
        };
        if ACTIVE.load(std::sync::atomic::Ordering::SeqCst) == 0 {
            tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if ACTIVE.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                    let _ = tokio::task::spawn_blocking(gc_features::release_free_memory).await;
                }
            });
        }
        out
    }

    /// Runs `f` on a blocking thread once a job slot is free. The last job of
    /// a burst, or any long one, hands the memory it freed back to the system.
    async fn job<T: Send + 'static>(
        &self,
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, GeometryError> {
        let sem = self
            .jobs
            .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(geometry_jobs())))
            .clone();
        let permit = sem
            .acquire_owned()
            .await
            .map_err(|e| GeometryError::Failed(e.to_string()))?;
        let out = run_blocking(move || {
            let _permit = permit;
            let _active = ActiveGuard::new();
            f()
        })
        .await;
        // The response is serialised after the job: trim once more when the server has gone quiet.
        if ACTIVE.load(std::sync::atomic::Ordering::SeqCst) == 0 {
            tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if ACTIVE.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                    let _ = tokio::task::spawn_blocking(gc_features::release_free_memory).await;
                }
            });
        }
        out
    }

    /// Bytes of the blobs `wanted` needs that the parse cache does not hold.
    /// Only blobs the document owns are found, so naming another document's
    /// hash in a feature gives "not stored", not its file.
    async fn prefetch_refs(
        &self,
        doc_id: &str,
        wanted: Vec<(String, bool)>,
    ) -> Result<Blobs, GeometryError> {
        let mut blobs = Blobs::new();
        if wanted.is_empty() {
            return Ok(blobs);
        }
        let Some(db) = self.db.get() else {
            return Ok(blobs);
        };
        let hashes: Vec<String> = {
            let mut v = Vec::with_capacity(wanted.len());
            for (h, _) in &wanted {
                if !v.contains(h) {
                    v.push(h.clone());
                }
            }
            v
        };
        let id = doc_id.to_string();
        let owned = db
            .call(move |c| crate::store::blobs::owned_hashes(c, &id, &hashes))
            .await
            .map_err(|e| GeometryError::Failed(e.to_string()))?;
        let owned_set: std::collections::HashSet<&str> = owned.iter().map(String::as_str).collect();
        let owned_wanted: Vec<(String, bool)> = wanted
            .into_iter()
            .filter(|(h, _)| owned_set.contains(h.as_str()))
            .collect();
        blobs.restrict_to(owned.iter().cloned());
        let missing = gc_features::import::uncached_pairs(&owned_wanted);
        for hash in missing {
            let shared = self
                .loading
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .get(&hash)
                .and_then(Weak::upgrade);
            if let Some(b) = shared {
                blobs.insert(hash, b);
                continue;
            }
            let (id, h) = (doc_id.to_string(), hash.clone());
            let bytes = db
                .call(move |c| crate::store::blobs::bytes(c, &id, &h))
                .await
                .map_err(|e| GeometryError::Failed(e.to_string()))?;
            if let Some(b) = bytes {
                let b = Arc::new(b);
                let mut l = self.loading.lock().unwrap_or_else(|p| p.into_inner());
                l.retain(|_, w| w.strong_count() > 0);
                l.insert(hash.clone(), Arc::downgrade(&b));
                blobs.insert(hash, b);
            }
        }
        Ok(blobs)
    }

    async fn prefetch_for_tabs(
        &self,
        doc: &Document,
        tabs: &[&str],
    ) -> Result<Blobs, GeometryError> {
        let any_derived = tabs.iter().any(|tab_id| {
            doc.tabs.get(*tab_id).is_some_and(|t| {
                matches!(&t.kind, gc_core::TabKind::PartStudio(ps)
                    if ps.features.values().any(|f| f.kind == "derived" && !f.suppressed))
            })
        });
        let wanted = if any_derived {
            gc_features::import::referenced(doc)
        } else {
            gc_features::import::referenced_in_tabs(doc, tabs.iter().copied())
        };
        self.prefetch_refs(&doc.id, wanted).await
    }

    async fn prefetch(&self, doc: &Document) -> Result<Blobs, GeometryError> {
        self.prefetch_refs(&doc.id, gc_features::import::referenced(doc))
            .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn regenerate_shared_with(
        &self,
        document: Arc<Document>,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
        mut opts: RegenOptions,
        blobs_override: Option<Arc<Blobs>>,
        defer_persist: bool,
    ) -> Result<Value, GeometryError> {
        if !document.tabs.contains_key(tab_id) {
            return Err(GeometryError::NoTab(tab_id.to_string()));
        }
        let doc_hash = opts
            .doc_hash
            .take()
            .unwrap_or_else(|| document.content_hash());
        let (tab, rb, cfg) = (
            tab_id.to_string(),
            rollback.map(str::to_string),
            configuration.map(str::to_string),
        );
        // Derived parts read other documents: their content is part of the result.
        let mut src: Vec<String> = sources
            .iter()
            .map(|(k, d)| format!("{k}={}", d.content_hash()))
            .collect();
        src.sort();
        // The bodies the client holds change which are sent in full.
        let mut known: Vec<&str> = opts
            .known_bodies
            .iter()
            .take(MAX_KNOWN_BODIES)
            .map(String::as_str)
            .collect();
        known.sort_unstable();
        let key = format!(
            "{doc_hash}|{tab}|{:?}|{:?}|{}|{:?}|{}|{}|{:?}",
            rb.as_deref(),
            cfg.as_deref(),
            src.join(","),
            opts.branch.as_deref(),
            blake3::hash(known.join(",").as_bytes()).to_hex(),
            opts.mesh_quality.name(),
            opts.time_limit,
        );
        let cell = self
            .inflight
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .entry(key.clone())
            .or_default()
            .clone();
        let guard = InflightGuard {
            inflight: &self.inflight,
            key,
            cell,
        };
        let asked = std::time::Instant::now();
        let ran = std::sync::atomic::AtomicBool::new(false);
        let doc = document.clone();
        let out = guard
            .cell
            .get_or_init(|| async {
                ran.store(true, std::sync::atomic::Ordering::Relaxed);
                self.regenerate_now(
                    doc,
                    tab,
                    rb,
                    cfg,
                    sources,
                    opts,
                    blobs_override,
                    defer_persist,
                )
                .await
                .map(Arc::new)
                .map_err(|e| e.to_string())
            })
            .await
            .clone();
        drop(guard);
        let mut v = out.map(|v| (*v).clone()).map_err(GeometryError::Failed)?;
        if !ran.load(std::sync::atomic::Ordering::Relaxed) {
            // Joined a run another request started: its own wait is everything but
            // that run's work, not the wait the other request had.
            if let Some(t) = v.get_mut("timings").and_then(Value::as_object_mut) {
                let work: f64 = ["regen_ms", "output_ms"]
                    .iter()
                    .filter_map(|k| t.get(*k).and_then(Value::as_f64))
                    .sum();
                t.insert(
                    "queued_ms".into(),
                    json!((ms(asked.elapsed()) - work).max(0.0)),
                );
                t.insert("blobs_ms".into(), json!(0.0));
                t.insert("joined".into(), json!(true));
            }
        }
        Ok(v)
    }
}

/// A duration in milliseconds, to two decimals (the precision `timings` uses).
fn ms(d: std::time::Duration) -> f64 {
    (d.as_secs_f64() * 100_000.0).round() / 100.0
}

async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, GeometryError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| GeometryError::Failed(format!("geometry worker crashed: {e}")))?
        .map_err(GeometryError::Failed)
}

#[async_trait]
impl GeometryService for OcctGeometry {
    fn bind_store(&self, db: Db) {
        let _ = self.db.set(db);
    }

    async fn analyze(
        &self,
        hash: &str,
        file_name: &str,
        bytes: Arc<Vec<u8>>,
        heal: bool,
    ) -> Result<Value, GeometryError> {
        let (hash, name) = (hash.to_string(), file_name.to_string());
        self.job(move || {
            let parsed =
                gc_features::import::parse(&hash, heal, &name, None, Some(bytes.as_slice()))
                    .map_err(|e| e.to_string())?;
            Ok(parsed.analysis(&name, bytes.len()))
        })
        .await
    }

    async fn import_volumes(
        &self,
        hash: &str,
        file_name: &str,
        bytes: Arc<Vec<u8>>,
        heal: bool,
    ) -> Result<Value, GeometryError> {
        let (hash, name) = (hash.to_string(), file_name.to_string());
        self.job(move || {
            // A cache hit right after the analysis: the bytes are only read on a miss.
            let parsed =
                gc_features::import::parse(&hash, heal, &name, None, Some(bytes.as_slice()))
                    .map_err(|e| e.to_string())?;
            let volumes = parsed.volumes();
            let by_id: serde_json::Map<String, Value> = parsed
                .products
                .iter()
                .zip(&volumes)
                .filter_map(|(p, v)| Some((p.id.clone(), json!((*v)?))))
                .collect();
            Ok(json!({ "volumes": by_id, "placed_mm3": parsed.placed_volume(&volumes) }))
        })
        .await
    }

    async fn regenerate(&self, document: &Document, tab_id: &str) -> Result<Value, GeometryError> {
        self.regenerate_to(document, tab_id, None, None).await
    }

    async fn regenerate_to(
        &self,
        document: &Document,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
    ) -> Result<Value, GeometryError> {
        self.regenerate_derived(document, tab_id, rollback, configuration, Sources::new())
            .await
    }

    async fn regenerate_derived(
        &self,
        document: &Document,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
    ) -> Result<Value, GeometryError> {
        self.regenerate_request(
            document,
            tab_id,
            rollback,
            configuration,
            sources,
            RegenOptions::default(),
        )
        .await
    }

    async fn regenerate_request(
        &self,
        document: &Document,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
        opts: RegenOptions,
    ) -> Result<Value, GeometryError> {
        self.regenerate_shared(
            Arc::new(document.clone()),
            tab_id,
            rollback,
            configuration,
            sources,
            opts,
        )
        .await
    }

    async fn regenerate_shared(
        &self,
        document: Arc<Document>,
        tab_id: &str,
        rollback: Option<&str>,
        configuration: Option<&str>,
        sources: Sources,
        opts: RegenOptions,
    ) -> Result<Value, GeometryError> {
        self.regenerate_shared_with(
            document,
            tab_id,
            rollback,
            configuration,
            sources,
            opts,
            None,
            false,
        )
        .await
    }

    async fn regenerate_batch(
        &self,
        document: Arc<Document>,
        doc_hash: String,
        sources: Sources,
        items: Vec<BatchRegenItem>,
        tx: tokio::sync::mpsc::UnboundedSender<(usize, Result<Value, GeometryError>)>,
    ) {
        if items.is_empty() {
            return;
        }
        let blobs = {
            let tab_refs: Vec<&str> = items.iter().map(|i| i.tab_id.as_str()).collect();
            match self.prefetch_for_tabs(&document, &tab_refs).await {
                Ok(b) => Arc::new(b),
                Err(e) => {
                    let msg = e.to_string();
                    for item in items {
                        let _ = tx.send((item.index, Err(GeometryError::Failed(msg.clone()))));
                    }
                    return;
                }
            }
        };
        let limit = geometry_jobs()
            .saturating_sub(1)
            .max(2)
            .min(items.len().max(1));
        use futures_util::stream::{FuturesUnordered, StreamExt};
        let mut iter = items.into_iter();
        let mut set = FuturesUnordered::new();
        let make_fut = |mut item: BatchRegenItem| {
            let doc = document.clone();
            let hash = doc_hash.clone();
            let srcs = sources.clone();
            let blobs = blobs.clone();
            item.opts.doc_hash.get_or_insert(hash);
            async move {
                let idx = item.index;
                let res = self
                    .regenerate_shared_with(
                        doc,
                        &item.tab_id,
                        item.rollback.as_deref(),
                        item.configuration.as_deref(),
                        srcs,
                        item.opts,
                        Some(blobs),
                        true,
                    )
                    .await;
                (idx, res)
            }
        };
        for _ in 0..limit {
            if tx.is_closed() {
                break;
            }
            if let Some(item) = iter.next() {
                set.push(make_fut(item));
            }
        }
        while let Some((idx, res)) = set.next().await {
            if tx.send((idx, res)).is_err() || tx.is_closed() {
                break;
            }
            if let Some(item) = iter.next() {
                set.push(make_fut(item));
            }
        }
        tokio::task::spawn_blocking(gc_features::import::flush_dirty);
    }

    async fn drawing_views(
        &self,
        document: &Document,
        drawing: Value,
        sheet_id: Option<String>,
        sources: Vec<Value>,
    ) -> Result<Value, GeometryError> {
        let doc = document.clone();
        let blobs = self.prefetch(document).await?;
        // On the worker that keeps the drawn Component's regeneration states
        // (and its views' hidden-line projections): on a blocking thread of its
        // own every drawing edit rebuilt the model and projected every view
        // again, about 15 s a call for a shelled free-form part.
        let key = drawing_key(&doc.id, &drawing, &sources);
        let (v, _) = self
            .on_worker(key, move || {
                gc_features::import::with_blobs(&blobs, || {
                    gc_features::views::views_json(&doc, &drawing, sheet_id.as_deref(), &sources)
                })
            })
            .await?;
        Ok(v)
    }

    async fn cam_sections(
        &self,
        document: &Document,
        req: crate::api::cam::CamGeometryReq,
    ) -> Result<Value, GeometryError> {
        if !document.tabs.contains_key(&req.tab) {
            return Err(GeometryError::NoTab(req.tab));
        }
        let doc = document.clone();
        let blobs = self.prefetch(document).await?;
        self.job(move || {
            gc_features::import::with_blobs(&blobs, || {
                gc_features::cam::cam_sections(
                    &doc,
                    &req.tab,
                    req.configuration.as_deref(),
                    &req.part,
                    &req.wcs,
                    &req.levels,
                    req.deflection.unwrap_or(0.002),
                )
            })
        })
        .await
    }

    async fn with_part_studio(
        &self,
        document: &Document,
        tab_id: &str,
        configuration: Option<&str>,
        sources: Sources,
        f: PartStudioFn,
    ) -> Result<Value, GeometryError> {
        if !document.tabs.contains_key(tab_id) {
            return Err(GeometryError::NoTab(tab_id.to_string()));
        }
        let (doc, tab, cfg) = (
            document.clone(),
            tab_id.to_string(),
            configuration.map(str::to_string),
        );
        let blobs = self.prefetch(document).await?;
        self.job(move || {
            gc_features::import::with_blobs(&blobs, || {
                gc_features::regen::with_sources(&sources, || {
                    // R8-B: analysis, PMI and DFM work on the pre-thread solid.
                    let rg = gc_features::regen::thread_model::without_modeled_threads(|| {
                        gc_features::regen::regenerate_config(&doc, &tab, None, cfg.as_deref())
                    })?;
                    f(&rg)
                })
            })
        })
        .await
    }

    async fn export(
        &self,
        document: &Document,
        tab_id: &str,
        format: &str,
        body_id: Option<&str>,
        quality: Option<&str>,
    ) -> Result<(Vec<u8>, &'static str, &'static str), GeometryError> {
        self.export_derived(document, tab_id, format, body_id, quality, Sources::new())
            .await
    }

    async fn export_derived(
        &self,
        document: &Document,
        tab_id: &str,
        format: &str,
        body_id: Option<&str>,
        quality: Option<&str>,
        sources: Sources,
    ) -> Result<(Vec<u8>, &'static str, &'static str), GeometryError> {
        if !document.tabs.contains_key(tab_id) {
            return Err(GeometryError::NoTab(tab_id.to_string()));
        }
        let (doc, tab, fmt, body, q) = (
            document.clone(),
            tab_id.to_string(),
            format.to_ascii_lowercase(),
            body_id.map(str::to_string),
            quality.map(str::to_string),
        );
        let mut blobs = self.prefetch(document).await?;
        for src in sources.values() {
            blobs.extend(self.prefetch(src).await?);
        }
        let assembly = matches!(
            document.tabs.get(tab_id).map(|t| &t.kind),
            Some(gc_core::TabKind::Assembly(_))
        );
        let drawing_tab = matches!(
            document.tabs.get(tab_id).map(|t| &t.kind),
            Some(gc_core::TabKind::Drawing(_))
        );
        // R8-B: a STEP carries the pre-thread solid unless asked for the thread geometry
        // (`quality: "thread_geometry"`); STL keeps modeled threads (they print).
        let modeled =
            !matches!(fmt.as_str(), "step" | "stp") || q.as_deref() == Some("thread_geometry");
        self.job(move || {
            gc_features::regen::thread_model::with_modeled_threads(modeled, || {
                // Drawing tab export (native binary DWG).
                if drawing_tab {
                    return match fmt.as_str() {
                        "dwg" => {
                            let dt = match doc.tabs.get(&tab).map(|t| &t.kind) {
                                Some(gc_core::TabKind::Drawing(d)) => d,
                                _ => return Err(format!("tab `{tab}` is not a Drawing")),
                            };
                            let dr_val = dt
                                .collections
                                .get("drawing")
                                .and_then(|m| m.get("root").or_else(|| m.values().next()))
                                .cloned()
                                .unwrap_or_else(|| serde_json::json!({}));
                            let dr_json = serde_json::to_string(&dr_val)
                                .map_err(|e| format!("drawing json: {e}"))?;
                            let sheet_id = q.clone().unwrap_or_default();
                            let views_val = gc_features::import::with_blobs(&blobs, || {
                                gc_features::regen::with_sources(&sources, || {
                                    gc_features::views::views_json(
                                        &doc,
                                        &dr_val,
                                        (!sheet_id.is_empty()).then_some(sheet_id.as_str()),
                                        &[],
                                    )
                                })
                            })
                            .unwrap_or_else(|_| serde_json::json!({ "views": {} }));
                            let geom_json = serde_json::to_string(
                                views_val.get("views").unwrap_or(&serde_json::json!({})),
                            )
                            .unwrap_or_else(|_| "{}".into());
                            let bytes = gc_drawing::api::render_dwg(
                                &dr_json,
                                &sheet_id,
                                &geom_json,
                                "{}",
                            )?;
                            Ok((bytes, "application/acad", "dwg"))
                        }
                        other => Err(format!("drawing tab supports `dwg` export here, not `{other}`")),
                    };
                }
                // An assembly writes its product structure: one product per part, placed by every instance.
                if assembly {
                    return match fmt.as_str() {
                        "step" | "stp" => gc_features::import::with_blobs(&blobs, || {
                            gc_features::regen::with_sources(&sources, || {
                                gc_features::assembly_step::assembly_to_step(&doc, &tab)
                            })
                        })
                        .map(|out| (out.bytes, "model/step", "step")),
                        "glb" => gc_features::import::with_blobs(&blobs, || {
                            gc_features::regen::with_sources(&sources, || {
                                let mut meshes = Vec::new();
                                for (tid, t) in &doc.tabs {
                                    if matches!(t.kind, gc_core::TabKind::PartStudio(_)) {
                                        if let Ok(rg) = gc_features::regen::regenerate(&doc, tid, None) {
                                            for b in &rg.bodies {
                                                if let Ok(m) = b.shape.mesh(0.15, 0.35) {
                                                    let positions: Vec<[f32; 3]> = m
                                                        .positions
                                                        .chunks_exact(3)
                                                        .map(|c| [c[0], c[1], c[2]])
                                                        .collect();
                                                    let normals: Vec<[f32; 3]> = m
                                                        .normals
                                                        .chunks_exact(3)
                                                        .map(|c| [c[0], c[1], c[2]])
                                                        .collect();
                                                    if !positions.is_empty() && !m.indices.is_empty() {
                                                        meshes.push(gc_features::glb::GlbMesh::new(
                                                            format!("{}::{}", t.name, b.name),
                                                            positions,
                                                            normals,
                                                            m.indices,
                                                            gc_features::glb::DEFAULT_BASE_COLOR,
                                                        ));
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                gc_features::glb::export_glb(
                                    &meshes,
                                    gc_features::glb::GlbOptions::default(),
                                )
                                .map(|bytes| (bytes, "model/gltf-binary", "glb"))
                            })
                        }),
                        other => Err(format!("an assembly exports as STEP or GLB, not `{other}`")),
                    };
                }
                let rg = gc_features::import::with_blobs(&blobs, || {
                    gc_features::regen::with_sources(&sources, || {
                        gc_features::regen::regenerate(&doc, &tab, None)
                    })
                })?;
                let bid = body.as_deref();
                let fine = q.as_deref() == Some("fine");
                match fmt.as_str() {
                    "step" | "stp" => Ok((
                        gc_features::regen::to_step_filtered(&rg, bid)?,
                        "model/step",
                        "step",
                    )),
                    "stl" => Ok((
                        gc_features::regen::to_stl_filtered(
                            &rg,
                            bid,
                            if fine {
                                gc_features::regen::StlQuality::Fine
                            } else {
                                gc_features::regen::StlQuality::Print
                            },
                        )?,
                        "model/stl",
                        "stl",
                    )),
                    "glb" => {
                        let appearances = std::collections::BTreeMap::new();
                        let opts = gc_features::glb::GlbOptions {
                            linear_deflection: if fine { 0.05 } else { 0.15 },
                            ..gc_features::glb::GlbOptions::default()
                        };
                        let bytes =
                            gc_features::glb::export_regen_glb_with(&rg, bid, &appearances, opts)?;
                        Ok((bytes, "model/gltf-binary", "glb"))
                    }
                    // R7-B: the flat pattern, developed from the folded part (layers, bend table).
                    "dxf" | "flat_dxf" | "flat_svg" | "flat_json" => {
                        let kind = match fmt.as_str() {
                            "flat_svg" => "svg",
                            "flat_json" => "json",
                            _ => "dxf",
                        };
                        gc_features::regen::sheet::export::flat_file(&rg, bid, kind)
                    }
                    other => Err(format!(
                        "unsupported export format `{other}` (step, stl, glb, dxf, flat_svg, flat_json, dwg)"
                    )),
                }
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// A request dropped while its job waited behind another on the tab's
    /// worker (an MCP call past its timeout): the job never runs, so the next
    /// request for that tab does not wait for it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_dropped_request_is_not_run_behind_another() {
        let g = OcctGeometry::new();
        let ran = Arc::new(AtomicBool::new(false));
        let flag = ran.clone();
        let first = g.on_worker("doc|tab".into(), || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            Ok(1)
        });
        let second = tokio::time::timeout(
            std::time::Duration::from_millis(100),
            g.on_worker("doc|tab".into(), move || {
                flag.store(true, Ordering::SeqCst);
                Ok(2)
            }),
        );
        let (a, b) = tokio::join!(first, second);
        assert_eq!(a.unwrap().0, 1);
        assert!(b.is_err(), "the second request gave up while queued");
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!ran.load(Ordering::SeqCst), "the abandoned job ran");
        // The worker is free again: a new request runs at once.
        let (v, _) = g.on_worker("doc|tab".into(), || Ok(3)).await.unwrap();
        assert_eq!(v, 3);
    }
}
