//! Per-body output: the JSON a body is sent as, its content hash, and a
//! per-thread cache of both (perf contract 2026-11-17).
//!
//! Meshing, face descriptors, edge names, recognition and mass are most of a
//! result's cost, and an edit usually leaves most bodies as they were: the
//! regeneration cache (regen/cache.rs) hands back the very same OCCT shapes
//! for them. A body's output is cached under its shape's identity (`TShape`
//! and location, see `gc_occt::Shape::identity`) plus everything else the
//! output reads: face names, kind, colour, sheet data, the import's
//! precomputed data, cosmetic threads on it and its pre-thread shape. The
//! entry keeps a clone of each shape, so an address cannot be reused by a new
//! shape while the entry exists.
//!
//! An entry has two parts. Its summary (the content hash and the planar
//! faces' frames) is small and stays; its content (meshes, faces, edges: the
//! bulk) is dropped first when memory runs short. A body the client already
//! holds needs only the summary, so a model of hundreds of parts whose meshes
//! do not all fit still answers an edit with the one part that changed
//! (2026-11-18: a 651-part STEP import re-meshed every part on every rebuild
//! because its 108 MB of output overflowed a per-thread share of the budget).
//!
//! The budgets are global: every thread's entries count against them, and a
//! thread that goes over drops its own least recently used entries. A large
//! model is regenerated on one thread (the pool sends a tab back to the
//! thread that last ran it), so it can use the whole budget.

use super::{Body, Precomputed, Regen};
use crate::thread::ThreadInfo;
use gc_occt::Shape;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

type Hash = [u8; 32];

/// Estimated bytes of cached body content, all threads together.
static BUDGET: AtomicUsize = AtomicUsize::new(512 << 20);
/// Estimated bytes of cached body summaries, all threads together.
static SUMMARY_BUDGET: AtomicUsize = AtomicUsize::new(256 << 20);
/// Estimated bytes of content and of summaries cached now, all threads.
static CONTENT_USED: AtomicUsize = AtomicUsize::new(0);
static SUMMARY_USED: AtomicUsize = AtomicUsize::new(0);

/// Estimated bytes of cached body content (meshes and the rest) all threads may hold together.
pub fn set_budget(bytes: usize) {
    BUDGET.store(bytes.max(64 << 10), Ordering::SeqCst);
    SUMMARY_BUDGET.store((bytes / 2).max(64 << 20), Ordering::SeqCst);
}

/// How [`super::to_json_with`] writes bodies.
#[derive(Debug, Default, Clone, Copy)]
pub struct Options<'a> {
    /// Body hashes the client holds: those bodies are sent as `unchanged`.
    pub known: Option<&'a HashSet<String>>,
    /// Reuse (and fill) this thread's body output cache.
    pub cache: bool,
    /// How finely bodies are meshed for display.
    pub quality: MeshQuality,
}

/// Display mesh quality: deflections and the quality pass, per body (see
/// [`MeshQuality::options`]).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MeshQuality {
    /// Coarse and unrefined: the fastest mesh, for huge models.
    Draft,
    /// The mesh the app shows: today's deflections, graded so no triangle is a sliver on a curved face.
    #[default]
    Standard,
    /// About half the chord error and a stricter grading, for close-ups and pictures to show people.
    Fine,
}

impl MeshQuality {
    /// `draft`, `standard` or `fine`.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "draft" => Some(Self::Draft),
            "standard" => Some(Self::Standard),
            "fine" => Some(Self::Fine),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Standard => "standard",
            Self::Fine => "fine",
        }
    }

    /// Qualities whose output, already made, answers a request for this one.
    /// Only draft takes a finer one: a draft request (a BOM, ghosts, a parts
    /// list) is happy with the standard body the editor already caused, and a
    /// draft of its own costs what standard did, less the meshing (mass and
    /// face descriptors are most of a large part's output and do not depend on
    /// the mesh: 4.2 s and 0.8 s of 5.5 s on an 86-feature part, 2026-11-26).
    /// Standard never takes fine, so the editor's own mesh is always the one
    /// it asked for.
    pub fn accepts_finer(self) -> &'static [MeshQuality] {
        match self {
            Self::Draft => &[Self::Standard, Self::Fine],
            Self::Standard | Self::Fine => &[],
        }
    }

    /// Mesh options for a body whose bounding-box diagonal is `diag` mm.
    /// `import` is the deflection pair an imported part was meshed with when
    /// it was read: standard keeps it (its triangles are reused), the other
    /// levels mesh again at their own.
    ///
    /// Measured on the DualSense deck (a 160 mm B-spline shell with 30
    /// openings, 2026-11-23): standard's refinement takes the deck top from
    /// 48.7 % slivers (aspect > 10, p95 95) to 0.3 % (p95 4.3) for 1.4× the
    /// triangles; fine meshes it to 0.1 % (p95 3).
    pub fn options(self, diag: f64, import: Option<(f64, f64)>) -> gc_occt::MeshOptions {
        let (lin, ang) = match (self, import) {
            (Self::Standard, Some(m)) => m,
            (Self::Standard, None) => ((diag * 0.0008).clamp(0.02, 0.2), 0.12),
            (Self::Draft, _) => ((diag * 0.002).clamp(0.05, 0.5), 0.3),
            (Self::Fine, _) => ((diag * 0.0003).clamp(0.01, 0.08), 0.08),
        };
        let (refine_aspect, max_growth) = match self {
            Self::Draft => (0.0, 1.0),
            Self::Standard => (6.0, 4.0),
            Self::Fine => (4.0, 6.0),
        };
        gc_occt::MeshOptions {
            linear: lin,
            angular: ang,
            refine_aspect,
            min_size: 0.0,
            max_growth,
        }
    }
}

/// Counts for `timings` in the result.
#[derive(Debug, Default, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Stats {
    pub output_ms: f64,
    /// The parts of `output_ms` spent tessellating (BRepMesh and the quality
    /// pass) and on mass properties; the rest is face descriptors,
    /// recognition, edges and JSON.
    pub mesh_ms: f64,
    pub mass_ms: f64,
    /// Triangles in the bodies sent in full.
    pub triangles_sent: usize,
    pub bodies_sent: usize,
    pub bodies_unchanged: usize,
}

/// Where a body's output time goes, for [`Stats`].
#[derive(Clone, Copy)]
pub(super) enum Stage {
    Mesh,
    Mass,
}

thread_local! {
    /// Time per [`Stage`] on this thread since the last [`take_times`].
    static TIMES: std::cell::Cell<[Duration; 2]> = const { std::cell::Cell::new([Duration::ZERO; 2]) };
}

/// Runs `f`, counting its time against `stage`.
pub(super) fn timed<T>(stage: Stage, f: impl FnOnce() -> T) -> T {
    let t0 = Instant::now();
    let r = f();
    TIMES.with(|t| {
        let mut v = t.get();
        v[stage as usize] += t0.elapsed();
        t.set(v);
    });
    r
}

/// Time per stage (mesh, mass) since the last call.
pub(super) fn take_times() -> [Duration; 2] {
    TIMES.with(|t| t.replace([Duration::ZERO; 2]))
}

/// Body `b`'s output at `quality` if this thread's cache holds it; never
/// makes one. A draft request takes a finer output this way (see
/// [`MeshQuality::accepts_finer`]).
pub(super) fn cached(
    rg: &Regen,
    b: &Body,
    threads: &[ThreadInfo],
    quality: MeshQuality,
) -> Option<Rc<RefCell<Out>>> {
    let mine: Vec<&ThreadInfo> = threads.iter().filter(|t| t.body == b.id).collect();
    let k = key(rg, b, &mine, quality);
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        c.tick += 1;
        let tick = c.tick;
        c.used = Some(Instant::now());
        c.map
            .get(&k)
            .cloned()
            .inspect(|e| e.borrow_mut().tick = tick)
    })
}

/// One body's output.
pub(super) struct Out {
    /// The body's JSON without `id`, `name` and `hash`; None once dropped for memory (the summary stays).
    content: Option<Value>,
    /// `face:<name>` frames of its planar faces (the result's `planes`).
    pub planes: Vec<(String, Value)>,
    content_hash: Hash,
    /// Shapes and data the key points at, kept alive with the entry.
    _keep: (Shape, Option<Rc<Precomputed>>, Option<Shape>),
    content_bytes: usize,
    summary_bytes: usize,
    tick: u64,
}

impl Out {
    /// The contract's body `hash`: 16 hex digits over everything sent.
    pub fn hash_for(&self, id: &str, name: &str) -> String {
        let mut h = blake3::Hasher::new();
        h.update(&self.content_hash);
        h.update(&(id.len() as u64).to_le_bytes());
        h.update(id.as_bytes());
        h.update(name.as_bytes());
        h.finalize().to_hex()[..16].to_string()
    }

    /// The body's JSON (see [`content`] for one that may have been dropped).
    pub fn content(&self) -> Option<&Value> {
        self.content.as_ref()
    }
}

#[derive(Default)]
struct Cache {
    map: HashMap<Hash, Rc<RefCell<Out>>>,
    /// This thread's share of CONTENT_USED and SUMMARY_USED.
    content_bytes: usize,
    summary_bytes: usize,
    tick: u64,
    used: Option<Instant>,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::new(Cache::default());
}

/// The summary and, when `need_content`, the content of body `b`'s output,
/// from this thread's cache when `cache`. Without `cache` both are made.
pub(super) fn body(
    rg: &Regen,
    b: &Body,
    threads: &[ThreadInfo],
    cache: bool,
    need_content: bool,
    quality: MeshQuality,
) -> Rc<RefCell<Out>> {
    let mine: Vec<&ThreadInfo> = threads.iter().filter(|t| t.body == b.id).collect();
    let key = cache.then(|| key(rg, b, &mine, quality));
    if let Some(k) = &key {
        let hit = CACHE.with(|c| {
            let mut c = c.borrow_mut();
            c.tick += 1;
            let tick = c.tick;
            c.used = Some(Instant::now());
            c.map
                .get(k)
                .cloned()
                .inspect(|e| e.borrow_mut().tick = tick)
        });
        if let Some(e) = hit {
            if need_content && e.borrow().content.is_none() {
                // Dropped for memory: made again (the same inputs give the same JSON, so the summary holds).
                let (content, _) = rg.body_content(b, threads, quality);
                let n = content_size(&content);
                {
                    let mut o = e.borrow_mut();
                    o.content = Some(content);
                    o.content_bytes = n;
                }
                CACHE.with(|c| {
                    let mut c = c.borrow_mut();
                    c.content_bytes += n;
                    CONTENT_USED.fetch_add(n, Ordering::SeqCst);
                    c.evict(Some(k));
                });
            }
            return e;
        }
    }
    let (content, planes) = rg.body_content(b, threads, quality);
    let bytes_json = serde_json::to_vec(&content).unwrap_or_default();
    let content_hash: Hash = blake3::hash(&bytes_json).into();
    let pre_thread = rg.tm_pre_shape(&b.id).cloned();
    let summary_bytes = 512
        + planes
            .iter()
            .map(|(k, v)| k.len() + v.to_string().len() + 64)
            .sum::<usize>();
    let out = Rc::new(RefCell::new(Out {
        content: Some(content),
        planes,
        content_hash,
        _keep: (b.shape.clone(), b.pre.clone(), pre_thread),
        content_bytes: bytes_json.len() + 512,
        summary_bytes,
        tick: 0,
    }));
    if let Some(k) = key {
        CACHE.with(|c| {
            let mut c = c.borrow_mut();
            c.tick += 1;
            let tick = c.tick;
            out.borrow_mut().tick = tick;
            let (cb, sb) = {
                let o = out.borrow();
                (o.content_bytes, o.summary_bytes)
            };
            if let Some(old) = c.map.insert(k, out.clone()) {
                let o = old.borrow();
                let ocb = if o.content.is_some() {
                    o.content_bytes
                } else {
                    0
                };
                c.content_bytes -= ocb;
                c.summary_bytes -= o.summary_bytes;
                CONTENT_USED.fetch_sub(ocb, Ordering::SeqCst);
                SUMMARY_USED.fetch_sub(o.summary_bytes, Ordering::SeqCst);
            }
            c.content_bytes += cb;
            c.summary_bytes += sb;
            CONTENT_USED.fetch_add(cb, Ordering::SeqCst);
            SUMMARY_USED.fetch_add(sb, Ordering::SeqCst);
            c.evict(Some(&k));
        });
    }
    out
}

/// Bytes a body's JSON takes, as the budget counts them.
fn content_size(v: &Value) -> usize {
    serde_json::to_vec(v).map(|b| b.len()).unwrap_or(0) + 512
}

/// Everything the body's output depends on.
fn key(rg: &Regen, b: &Body, threads: &[&ThreadInfo], quality: MeshQuality) -> Hash {
    let mut h = blake3::Hasher::new();
    h.update(quality.name().as_bytes());
    let id = |h: &mut blake3::Hasher, s: &Shape| {
        let i = s.identity();
        h.update(&i.tshape.to_le_bytes());
        h.update(&[i.orientation]);
        for v in i.location {
            h.update(&v.to_le_bytes());
        }
    };
    id(&mut h, &b.shape);
    // An import's measures (and mesh quality) stay with the part after features change it.
    let pre = b
        .pre
        .as_deref()
        .map(|p| p as *const Precomputed as usize)
        .unwrap_or(0);
    h.update(&pre.to_le_bytes());
    let json = |h: &mut blake3::Hasher, v: &dyn erased::Json| {
        let b = v.bytes();
        h.update(&(b.len() as u64).to_le_bytes());
        h.update(&b);
    };
    json(&mut h, &b.faces);
    json(&mut h, &b.kind);
    json(&mut h, &b.color);
    json(&mut h, &b.sheet);
    let drawn: Vec<(&ThreadInfo, bool)> = threads
        .iter()
        .map(|t| (*t, rg.thread_draws_cosmetic(t)))
        .collect();
    json(&mut h, &drawn);
    match rg.tm_pre(&b.id) {
        Some((s, names)) => {
            h.update(b"pre");
            id(&mut h, s);
            json(&mut h, names);
        }
        None => {
            h.update(b"none");
        }
    }
    h.finalize().into()
}

mod erased {
    pub trait Json {
        fn bytes(&self) -> Vec<u8>;
    }
    impl<T: serde::Serialize> Json for T {
        fn bytes(&self) -> Vec<u8> {
            serde_json::to_vec(self).unwrap_or_default()
        }
    }
}

impl Cache {
    /// Within the global budgets: first this thread's least recently used
    /// contents are dropped (their summaries stay), then whole entries. The
    /// entry just used (`keep`) goes last.
    fn evict(&mut self, keep: Option<&Hash>) {
        let budget = BUDGET.load(Ordering::SeqCst);
        if CONTENT_USED.load(Ordering::SeqCst) > budget && self.content_bytes > 0 {
            let mut lru: Vec<(u64, Hash)> = self
                .map
                .iter()
                .filter(|(k, e)| Some(*k) != keep && e.borrow().content.is_some())
                .map(|(k, e)| (e.borrow().tick, *k))
                .collect();
            lru.sort_unstable();
            for (_, k) in lru {
                if CONTENT_USED.load(Ordering::SeqCst) <= budget {
                    break;
                }
                if let Some(e) = self.map.get(&k) {
                    let mut o = e.borrow_mut();
                    if o.content.take().is_some() {
                        self.content_bytes -= o.content_bytes;
                        CONTENT_USED.fetch_sub(o.content_bytes, Ordering::SeqCst);
                    }
                }
            }
        }
        let budget = SUMMARY_BUDGET.load(Ordering::SeqCst);
        if SUMMARY_USED.load(Ordering::SeqCst) > budget && self.map.len() > 1 {
            let mut lru: Vec<(u64, Hash)> = self
                .map
                .iter()
                .filter(|(k, _)| Some(*k) != keep)
                .map(|(k, e)| (e.borrow().tick, *k))
                .collect();
            lru.sort_unstable();
            for (_, k) in lru {
                if SUMMARY_USED.load(Ordering::SeqCst) <= budget {
                    break;
                }
                if let Some(e) = self.map.remove(&k) {
                    self.forget(&e.borrow());
                }
            }
        }
    }

    /// Takes an entry's bytes off this thread's and the global counts.
    fn forget(&mut self, o: &Out) {
        if o.content.is_some() {
            self.content_bytes -= o.content_bytes;
            CONTENT_USED.fetch_sub(o.content_bytes, Ordering::SeqCst);
        }
        self.summary_bytes -= o.summary_bytes;
        SUMMARY_USED.fetch_sub(o.summary_bytes, Ordering::SeqCst);
    }

    /// Empties this thread's cache, giving its bytes back to the global counts.
    fn reset(&mut self) {
        CONTENT_USED.fetch_sub(self.content_bytes, Ordering::SeqCst);
        SUMMARY_USED.fetch_sub(self.summary_bytes, Ordering::SeqCst);
        *self = Cache::default();
    }
}

/// Forget this thread's cached body output.
pub fn clear() {
    CACHE.with(|c| c.borrow_mut().reset());
}

/// Forget it when unused for `idle`; true when something was dropped.
pub fn expire(idle: Duration) -> bool {
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.used.is_some_and(|u| u.elapsed() >= idle) && !c.map.is_empty() {
            c.reset();
            return true;
        }
        false
    })
}

/// This thread's cache: (bodies, estimated bytes of content and summaries).
pub fn stats() -> (usize, usize) {
    CACHE.with(|c| {
        let c = c.borrow();
        (c.map.len(), c.content_bytes + c.summary_bytes)
    })
}

/// This thread's cache: bodies whose content is held.
pub fn contents_held() -> usize {
    CACHE.with(|c| {
        c.borrow()
            .map
            .values()
            .filter(|e| e.borrow().content.is_some())
            .count()
    })
}
