//! Modeled threads and thread representation levels (R8-B).
//!
//! Every thread (a Thread feature, or a tapped Hole) has a representation:
//!
//! - **Cosmetic** (the default, and what every older document has): the solid
//!   is unchanged; the Component draws a helix just off the face and
//!   drawings use the ISO 6410 thin-line convention.
//! - **Modeled**: real helical geometry ([`gc_occt::threads`]) cut into the
//!   solid, so the mass and the STL carry the thread.
//! - **Simplified**: no decoration at all (the feature still records the thread).
//!
//! A part can override the level for every thread on it
//! (`collections.parts[<body>].thread_representation`, written with
//! `Op::SetEntry` like the part's name and material); the part's setting wins.
//!
//! Modeled threads are cut **after the last feature**, from the threads'
//! marks on the final bodies. So later features work on the plain cylinder
//! (fast and robust), the pre-thread solid is exactly the part without its
//! threads (drawings, HLR, the default STEP export and the far assembly LOD
//! use it), and a thread follows a later move of its body like the cosmetic
//! graphic does. The one difference from cutting in place: material a later
//! feature adds over the threaded length is threaded too.
//!
//! Two caches keep rebuilds cheap, both process-wide and shared by every
//! document and user (they hold pure geometry, as bytes, since OCCT shapes
//! stay on one thread): the thread tool by its geometry, and the threaded
//! body by (the pre-thread body's [`Shape::geometry_hash`], the placed
//! tools). An edit elsewhere in the part leaves both keys alone, so it does
//! not rebuild the thread.

use super::{
    add, axial_extent, cross, dot, fmt_mm, norm, scale, sub, FeatureStatus, Regen, ThreadMark, R,
};
use crate::params::Params;
use crate::thread::{self, ThreadInfo};
use gc_core::{Feature, ParamValue};
use gc_occt::threads::{self as kt, Hand, ThreadGeometry, ThreadProfile};
use gc_occt::{BooleanOp, BooleanOptions, Frame, Shape, ShapeIdentity, SurfaceType, TopoKind};
use serde::Serialize;
use std::cell::Cell;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// How a thread is shown and built.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Representation {
    Modeled,
    #[default]
    Cosmetic,
    Simplified,
}

impl Representation {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "modeled" | "modelled" | "full" => Some(Representation::Modeled),
            "cosmetic" => Some(Representation::Cosmetic),
            "simplified" | "none" => Some(Representation::Simplified),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Representation::Modeled => "modeled",
            Representation::Cosmetic => "cosmetic",
            Representation::Simplified => "simplified",
        }
    }
}

/// The part-property key a per-body override is stored under.
pub const BODY_KEY: &str = "thread_representation";

/// R8-B's part of a [`ThreadMark`]. The hand, the family and a hole's entry
/// side are the mark's own (`hand`, `family`, `dir`), shared with the
/// cosmetic thread's note.
#[derive(Debug, Clone, Default)]
pub(crate) struct MarkModel {
    pub representation: Representation,
    pub starts: u32,
    pub start_angle_deg: f64,
    /// `None` = automatic (two pitches).
    pub runout: Option<f64>,
    /// Start at the face's other end.
    pub flip: bool,
    /// The thread belongs to a Hole feature.
    pub hole: bool,
}

impl MarkModel {
    fn from_thread_params(p: &Params) -> R<Self> {
        let representation = Representation::parse(p.choice("representation")).unwrap_or_default();
        let starts = p.count("starts").map_err(|e| e.to_string())?;
        if starts > 8 {
            return Err(format!(
                "{starts} starts is more than a thread has: use 1 to 8"
            ));
        }
        let runout = p.length_opt("runout").map_err(|e| e.to_string())?;
        if runout.is_some_and(|r| r < 0.0) {
            return Err("the runout cannot be negative: use 0 for none, or auto".into());
        }
        Ok(MarkModel {
            representation,
            starts: starts as u32,
            start_angle_deg: p.angle("start_angle").map_err(|e| e.to_string())?,
            runout,
            flip: p.bool("flip"),
            hole: false,
        })
    }
}

/// What the finish step did with one thread, for `thread_models` in the
/// regeneration result (and `get_thread_info`).
#[derive(Debug, Clone, Serialize)]
pub struct Report {
    pub feature: String,
    pub body: String,
    pub face: String,
    pub designation: String,
    /// `thread` (a Thread feature) or `hole` (a tapped Hole).
    pub owner: &'static str,
    /// The level in effect.
    pub representation: Representation,
    /// What decided it: `feature` (its own setting) or `body` (the part's override).
    pub source: &'static str,
    /// The feature's own setting.
    pub feature_representation: Representation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_representation: Option<Representation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geometry: Option<GeometryReport>,
    /// Material the modeled thread removed (mm³).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_delta_mm3: Option<f64>,
    /// `hit` when the thread's tool (and `result_cache` its cut) came from the cache.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_cache: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_cache: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GeometryReport {
    pub profile: &'static str,
    pub internal: bool,
    pub major_mm: f64,
    pub minor_mm: f64,
    pub pitch_mm: f64,
    pub flank_angle_deg: f64,
    /// Diametral change per unit length (0 parallel, 0.0625 = 1:16).
    pub taper: f64,
    pub length_mm: f64,
    pub hand: &'static str,
    pub starts: u32,
    pub start_angle_deg: f64,
    pub runout_mm: f64,
    pub open_start: bool,
    pub open_end: bool,
    pub surface_diameter_mm: f64,
    pub start: [f64; 3],
    pub end: [f64; 3],
}

/// Per-regeneration state.
#[derive(Default, Clone)]
pub(crate) struct State {
    overrides: HashMap<String, Representation>,
    /// Pre-thread shape and face names of each body that got modeled threads.
    pre: HashMap<String, (Shape, Vec<String>)>,
    pub reports: Vec<Report>,
}

impl State {
    pub fn new(ps: &gc_core::PartStudio) -> Self {
        let overrides = ps
            .collections
            .get("parts")
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|(id, v)| {
                        let r = Representation::parse(v.get(BODY_KEY)?.as_str()?)?;
                        Some((id.clone(), r))
                    })
                    .collect()
            })
            .unwrap_or_default();
        State {
            overrides,
            ..Default::default()
        }
    }
}

thread_local! {
    static MODELED: Cell<bool> = const { Cell::new(true) };
}

/// Run `f` with modeled threads left out: every thread stays cosmetic, so
/// the bodies are the pre-thread solids (drawings, CAM, the default STEP).
pub fn without_modeled_threads<T>(f: impl FnOnce() -> T) -> T {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            MODELED.with(|m| m.set(self.0));
        }
    }
    let _r = Restore(MODELED.with(|m| m.replace(false)));
    f()
}

/// False inside [`without_modeled_threads`].
pub(crate) fn modeled_enabled() -> bool {
    MODELED.with(|m| m.get())
}

/// [`without_modeled_threads`] when `modeled` is false.
pub fn with_modeled_threads<T>(modeled: bool, f: impl FnOnce() -> T) -> T {
    if modeled {
        f()
    } else {
        without_modeled_threads(f)
    }
}

// ---------------------------------------------------------------- standards adapter

/// The profile and taper a modeled thread takes, from the mark's family
/// (gc-core's `ThreadSpec`, which the mark was resolved through).
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Spec {
    pub designation: String,
    pub profile: ThreadProfile,
    pub major: f64,
    pub pitch: f64,
    pub taper: f64,
}

pub(super) fn spec_for(m: &ThreadMark) -> Spec {
    // ISO 228-1 G and ISO 7-1 R/Rc/Rp are Whitworth 55°; NPT/NPTF the 60°
    // pipe form. BSPT and NPT taper 1:16 on the diameter.
    let (profile, taper) = match m.family {
        "bspp" => (ThreadProfile::Whitworth, 0.0),
        "bspt" => (ThreadProfile::Whitworth, 1.0 / 16.0),
        "bsf" | "me_tpi" => (ThreadProfile::Whitworth, 0.0),
        "npt" | "nptf" => (ThreadProfile::Npt, 1.0 / 16.0),
        "unified" => (ThreadProfile::Unified, 0.0),
        _ => (ThreadProfile::Iso68, 0.0),
    };
    Spec {
        designation: m.designation.clone(),
        profile,
        major: m.nominal,
        pitch: m.pitch,
        taper,
    }
}

// ---------------------------------------------------------------- caches

/// Bounded LRU of byte blobs (BRep), shared by every geometry thread.
struct Lru<V> {
    map: HashMap<String, (Arc<V>, usize)>,
    order: VecDeque<String>,
    bytes: usize,
    cap: usize,
}

impl<V> Lru<V> {
    fn new(cap: usize) -> Self {
        Lru {
            map: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            cap,
        }
    }
    fn get(&mut self, k: &str) -> Option<Arc<V>> {
        let v = self.map.get(k)?.0.clone();
        self.order.retain(|x| x != k);
        self.order.push_back(k.to_string());
        Some(v)
    }
    fn put(&mut self, k: String, v: Arc<V>, size: usize) {
        if let Some((_, s)) = self.map.remove(&k) {
            self.bytes -= s;
            self.order.retain(|x| x != &k);
        }
        self.bytes += size;
        self.map.insert(k.clone(), (v, size));
        self.order.push_back(k);
        while self.bytes > self.cap && self.order.len() > 1 {
            if let Some(old) = self.order.pop_front() {
                if let Some((_, s)) = self.map.remove(&old) {
                    self.bytes -= s;
                }
            }
        }
    }
}

/// A body after its modeled threads were cut.
struct Cut {
    brep: Vec<u8>,
    names: Vec<String>,
    removed: f64,
}

const TOOL_CACHE_BYTES: usize = 128 << 20;
const RESULT_CACHE_BYTES: usize = 384 << 20;
static TOOLS: LazyLock<Mutex<Lru<Vec<u8>>>> =
    LazyLock::new(|| Mutex::new(Lru::new(TOOL_CACHE_BYTES)));
static RESULTS: LazyLock<Mutex<Lru<Cut>>> =
    LazyLock::new(|| Mutex::new(Lru::new(RESULT_CACHE_BYTES)));

/// Per-mark metadata remembered alongside a thread-local cut body so a cache
/// hit populates `Report` without re-probing faces or deserialising B-rep bytes.
#[derive(Clone)]
struct LocalMark {
    geometry: Option<GeometryReport>,
    volume_delta_mm3: Option<f64>,
    warning: Option<String>,
    error: Option<String>,
}

/// Thread-local cut result keeping the exact `Shape` handle (and therefore the
/// exact `ShapeIdentity` pointer) across rebuilds on the same worker thread.
/// Retaining `_keep_pre` ensures the pre-thread `TShape` pointer cannot be
/// recycled while cached, and reusing `shape` keeps `regen::output`'s mesh and
/// mass cache hot on every cache hit or unrelated edit.
struct LocalCut {
    key: (ShapeIdentity, [u8; 32]),
    _keep_pre: Shape,
    shape: Shape,
    faces: Vec<String>,
    marks: Vec<LocalMark>,
    used: Instant,
}

thread_local! {
    /// Decoded tools on this thread (a few dozen at most).
    static LOCAL_TOOLS: std::cell::RefCell<VecDeque<(String, Shape)>> = const { std::cell::RefCell::new(VecDeque::new()) };
    /// Cut threaded bodies on this thread, preserving `ShapeIdentity` for `regen::output`.
    static LOCAL_RESULTS: std::cell::RefCell<VecDeque<LocalCut>> = const { std::cell::RefCell::new(VecDeque::new()) };
}
const LOCAL_TOOLS_MAX: usize = 48;
const LOCAL_RESULTS_MAX: usize = 64;

#[derive(Default)]
struct Stats {
    tool_hits: AtomicU64,
    tool_misses: AtomicU64,
    result_hits: AtomicU64,
    result_misses: AtomicU64,
    tool_build_us: AtomicU64,
    cut_us: AtomicU64,
}
static STATS: Stats = Stats {
    tool_hits: AtomicU64::new(0),
    tool_misses: AtomicU64::new(0),
    result_hits: AtomicU64::new(0),
    result_misses: AtomicU64::new(0),
    tool_build_us: AtomicU64::new(0),
    cut_us: AtomicU64::new(0),
};

/// Cache counters since the server started, and what the caches hold.
pub fn cache_stats() -> serde_json::Value {
    let ld = |a: &AtomicU64| a.load(Ordering::Relaxed);
    let rate = |h: u64, m: u64| {
        if h + m == 0 {
            0.0
        } else {
            h as f64 / (h + m) as f64
        }
    };
    let (tb, tn) = TOOLS
        .lock()
        .map(|c| (c.bytes, c.map.len()))
        .unwrap_or_default();
    let (rb, rn) = RESULTS
        .lock()
        .map(|c| (c.bytes, c.map.len()))
        .unwrap_or_default();
    serde_json::json!({
        "tool": { "hits": ld(&STATS.tool_hits), "misses": ld(&STATS.tool_misses), "hit_rate": rate(ld(&STATS.tool_hits), ld(&STATS.tool_misses)), "entries": tn, "bytes": tb, "build_ms_total": ld(&STATS.tool_build_us) as f64 / 1000.0 },
        "result": { "hits": ld(&STATS.result_hits), "misses": ld(&STATS.result_misses), "hit_rate": rate(ld(&STATS.result_hits), ld(&STATS.result_misses)), "entries": rn, "bytes": rb, "cut_ms_total": ld(&STATS.cut_us) as f64 / 1000.0 },
    })
}

/// Forget both caches (tests, memory pressure).
pub fn clear_caches() {
    if let Ok(mut c) = TOOLS.lock() {
        *c = Lru::new(TOOL_CACHE_BYTES);
    }
    if let Ok(mut c) = RESULTS.lock() {
        *c = Lru::new(RESULT_CACHE_BYTES);
    }
    clear_local();
}

/// Forget this thread's decoded tools and cut bodies.
pub fn clear_local() {
    LOCAL_TOOLS.with(|l| l.borrow_mut().clear());
    LOCAL_RESULTS.with(|l| l.borrow_mut().clear());
}

/// Drop this thread's cut bodies unused for `idle`; true when any was dropped.
pub fn expire_local(idle: Duration) -> bool {
    LOCAL_RESULTS.with(|l| {
        let mut l = l.borrow_mut();
        let before = l.len();
        l.retain(|e| e.used.elapsed() < idle);
        l.len() != before
    })
}

fn local_marks_hash(
    pre_names: &[String],
    thread_marks: &[ThreadMark],
    marks: &[usize],
) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(b"gc-thread-local 1");
    h.update(&(pre_names.len() as u64).to_le_bytes());
    for n in pre_names {
        h.update(&(n.len() as u64).to_le_bytes());
        h.update(n.as_bytes());
    }
    h.update(&(marks.len() as u64).to_le_bytes());
    for &mi in marks {
        let m = &thread_marks[mi];
        for s in [
            m.feature.as_str(),
            m.body.as_str(),
            m.face.as_str(),
            m.designation.as_str(),
            m.class.as_str(),
            m.hand,
            m.family,
        ] {
            h.update(&(s.len() as u64).to_le_bytes());
            h.update(s.as_bytes());
        }
        h.update(&m.length.to_bits().to_le_bytes());
        h.update(&m.nominal.to_bits().to_le_bytes());
        h.update(&m.pitch.to_bits().to_le_bytes());
        h.update(&[u8::from(m.dir.is_some())]);
        if let Some(d) = m.dir {
            for x in d {
                h.update(&x.to_bits().to_le_bytes());
            }
        }
        h.update(&m.model.starts.to_le_bytes());
        h.update(&m.model.start_angle_deg.to_bits().to_le_bytes());
        h.update(&[u8::from(m.model.runout.is_some())]);
        if let Some(r) = m.model.runout {
            h.update(&r.to_bits().to_le_bytes());
        }
        h.update(&[u8::from(m.model.flip), u8::from(m.model.hole)]);
    }
    h.finalize().into()
}

/// Sweep tolerance: coarse enough to keep the booleans quick, well under
/// the thread's own tolerances (the volume is within 0.01 % at 1 µm).
const SWEEP_TOLERANCE: f64 = 1e-3;

fn tool_key(g: &ThreadGeometry) -> String {
    format!(
        "{:?}|{:.6}|{:.6}|{:.4}|{:.6}|{:.6}|{:?}|{}|{:.6}|{}|{:.6}|{:.6}|{}|{}|{:.6}|{}",
        g.profile,
        g.major,
        g.pitch,
        g.flank_angle_deg,
        g.taper,
        g.length,
        g.hand,
        g.starts,
        g.start_angle,
        g.internal,
        g.runout,
        g.surface_diameter,
        g.open_start,
        g.open_end,
        g.open_margin,
        SWEEP_TOLERANCE
    )
}

/// The tool for `g`, from this thread's cache, the shared cache, or built.
fn tool(g: &ThreadGeometry) -> R<(Shape, bool)> {
    let key = tool_key(g);
    if let Some(s) = LOCAL_TOOLS.with(|l| {
        l.borrow()
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, s)| s.clone())
    }) {
        STATS.tool_hits.fetch_add(1, Ordering::Relaxed);
        return Ok((s, true));
    }
    let shared = TOOLS.lock().ok().and_then(|mut c| c.get(&key));
    let (shape, hit) = match shared {
        Some(bytes) => (
            Shape::from_brep_bin(&bytes).map_err(|e| e.to_string())?,
            true,
        ),
        None => {
            let t0 = Instant::now();
            let t = kt::build(g, SWEEP_TOLERANCE).map_err(kernel_message)?;
            STATS
                .tool_build_us
                .fetch_add(t0.elapsed().as_micros() as u64, Ordering::Relaxed);
            if let Ok(bytes) = t.shape.to_brep_bin() {
                let n = bytes.len();
                if let Ok(mut c) = TOOLS.lock() {
                    c.put(key.clone(), Arc::new(bytes), n);
                }
            }
            (t.shape, false)
        }
    };
    if hit {
        STATS.tool_hits.fetch_add(1, Ordering::Relaxed);
    } else {
        STATS.tool_misses.fetch_add(1, Ordering::Relaxed);
    }
    LOCAL_TOOLS.with(|l| {
        let mut l = l.borrow_mut();
        l.push_back((key, shape.clone()));
        while l.len() > LOCAL_TOOLS_MAX {
            l.pop_front();
        }
    });
    Ok((shape, hit))
}

/// Kernel messages without the error-kind prefix: they already say what to change.
fn kernel_message(e: gc_occt::OcctError) -> String {
    match e {
        gc_occt::OcctError::InvalidInput(m) | gc_occt::OcctError::Failed(m) => m,
        other => other.to_string(),
    }
}

// ---------------------------------------------------------------- features

impl Regen {
    /// The level in effect for a mark, and what decided it.
    pub(super) fn thread_representation(&self, m: &ThreadMark) -> (Representation, &'static str) {
        match self.tm.overrides.get(&m.body) {
            Some(r) => (*r, "body"),
            None => (m.model.representation, "feature"),
        }
    }

    /// Whether a realized thread draws its cosmetic curves in the Component.
    pub(super) fn thread_draws_cosmetic(&self, t: &ThreadInfo) -> bool {
        self.thread_marks
            .iter()
            .find(|m| m.feature == t.feature && m.body == t.body && m.face == t.face)
            .is_none_or(|m| {
                let r = self.thread_representation(m).0;
                r == Representation::Cosmetic
                    || (r == Representation::Modeled && !self.tm.pre.contains_key(&m.body))
            })
    }

    /// Whether a mark appears at all (drawings, PMI, the curves): simplified threads do not.
    pub(super) fn thread_decorated(&self, m: &ThreadMark) -> bool {
        self.thread_representation(m).0 != Representation::Simplified
    }

    /// The shape and face a mark refers to: the pre-thread body once its
    /// threads are modeled, so the mark's face is the plain cylinder.
    pub(super) fn thread_face(&self, m: &ThreadMark) -> Option<(&Shape, u32)> {
        if let Some((shape, names)) = self.tm.pre.get(&m.body) {
            let fi = names.iter().position(|f| *f == m.face)?;
            return Some((shape, fi as u32));
        }
        let (bi, fi) = self.face_on(&m.body, &m.face)?;
        Some((&self.bodies[bi].shape, fi))
    }

    /// Where along the face a mark's thread starts (axial parameter), given
    /// the face's extent `[t0, t1]` along the mark's axis and the thread's length.
    pub(super) fn thread_start(&self, m: &ThreadMark, t0: f64, t1: f64, len: f64) -> f64 {
        // A hole's mark has `dir` along the drill, so its entry is already t0.
        if m.model.flip {
            t1 - len
        } else {
            t0
        }
    }

    /// The Thread feature: the cosmetic path (R8-A's parser, class check and
    /// note; cylinders and cones), plus representation and the modeled options.
    pub(super) fn thread_feature(&mut self, f: &Feature, p: &Params) -> R<Option<String>> {
        let model = MarkModel::from_thread_params(p)?;
        let modeled = model.representation == Representation::Modeled;
        let before = self.thread_marks.len();
        let warning = self.cosmetic_thread(f, p)?;
        if self.thread_marks.len() == before {
            return Ok(warning);
        }
        let i = self.thread_marks.len() - 1;
        let m = &mut self.thread_marks[i];
        m.model = model;
        if p.choice("hand") == "left" {
            m.hand = "left";
        }
        // A cosmetic taper thread may sit on a cylinder (drawings only); a
        // modeled one has nothing to follow there.
        let taper = spec_for(&self.thread_marks[i]).taper > 0.0;
        let on_cylinder = self
            .thread_face(&self.thread_marks[i])
            .and_then(|(shape, fi)| {
                shape
                    .faces()
                    .ok()?
                    .get(fi as usize)
                    .map(|d| d.surface == SurfaceType::Cylinder)
            })
            .unwrap_or(false);
        if modeled && taper && on_cylinder {
            let d = self
                .thread_marks
                .pop()
                .map(|m| m.designation)
                .unwrap_or_default();
            return Err(format!(
                "{d} is a tapered thread (1:16 on the diameter): put it on a conical face — or use a parallel pipe thread such as G1/4 on a cylinder"
            ));
        }
        // The cosmetic thread starts at the lower end; a flipped one must still fit.
        if self.realize_thread(&self.thread_marks[i]).is_none() {
            self.thread_marks.pop();
            return Err("could not place the thread on that face".into());
        }
        Ok(warning)
    }

    /// A Hole's new thread marks (R8-A's `mark_tapped`) take the hole's
    /// representation.
    pub(super) fn model_hole_threads(&mut self, f: &Feature, marks: std::ops::Range<usize>) {
        let representation = hole_representation(f);
        for m in &mut self.thread_marks[marks] {
            m.model = MarkModel {
                representation,
                starts: 1,
                hole: true,
                ..Default::default()
            };
        }
    }

    // ------------------------------------------------------------ finish

    /// Cut every modeled thread into its body (after the last feature).
    pub(super) fn model_threads(&mut self) {
        let enabled = MODELED.with(|m| m.get());
        let mut reports = Vec::new();
        let mut by_body: Vec<(usize, Vec<usize>)> = Vec::new();
        for (mi, m) in self.thread_marks.iter().enumerate() {
            let (rep, source) = self.thread_representation(m);
            reports.push(Report {
                feature: m.feature.clone(),
                body: m.body.clone(),
                face: m.face.clone(),
                designation: m.designation.clone(),
                owner: if m.model.hole { "hole" } else { "thread" },
                representation: rep,
                source,
                feature_representation: m.model.representation,
                body_representation: self.tm.overrides.get(&m.body).copied(),
                geometry: None,
                volume_delta_mm3: None,
                tool_cache: None,
                result_cache: None,
                build_ms: None,
                warning: None,
                error: None,
            });
            if rep != Representation::Modeled || !enabled {
                continue;
            }
            let Some(bi) = self.body_index(&m.body) else {
                continue;
            };
            match by_body.iter_mut().find(|(b, _)| *b == bi) {
                Some((_, v)) => v.push(mi),
                None => by_body.push((bi, vec![mi])),
            }
        }
        for (bi, marks) in by_body {
            self.model_body(bi, &marks, &mut reports);
        }
        // Problems show on the feature, with the cause and the fix.
        for r in &reports {
            let Some(msg) = r.error.as_ref().or(r.warning.as_ref()) else {
                continue;
            };
            let st = self
                .status
                .entry(r.feature.clone())
                .or_insert(FeatureStatus {
                    status: "ok",
                    message: None,
                    data: None,
                    ms: None,
                });
            if st.status == "error" {
                continue;
            }
            let text = if r.error.is_some() {
                format!("modeled thread: {msg}; it is shown cosmetic until fixed")
            } else {
                format!("modeled thread: {msg}")
            };
            st.status = "warning";
            st.message = Some(match &st.message {
                Some(m) if !m.is_empty() => format!("{m}; {text}"),
                _ => text,
            });
        }
        self.tm.reports = reports;
    }

    fn model_body(&mut self, bi: usize, marks: &[usize], reports: &mut [Report]) {
        let t_body = Instant::now();
        let pre_id = self.bodies[bi].shape.identity();
        let local_key = (
            pre_id,
            local_marks_hash(&self.bodies[bi].faces, &self.thread_marks, marks),
        );
        let local_hit = LOCAL_RESULTS.with(|l| {
            let mut l = l.borrow_mut();
            let pos = l.iter().position(|e| e.key == local_key)?;
            let mut entry = l.remove(pos)?;
            entry.used = Instant::now();
            let out = (
                entry.shape.clone(),
                entry.faces.clone(),
                entry.marks.clone(),
            );
            l.push_back(entry);
            Some(out)
        });
        if let Some((shape, faces, cached_marks)) = local_hit {
            STATS.result_hits.fetch_add(1, Ordering::Relaxed);
            STATS
                .tool_hits
                .fetch_add(marks.len() as u64, Ordering::Relaxed);
            let ms = t_body.elapsed().as_secs_f64() * 1000.0;
            for (&mi, cm) in marks.iter().zip(cached_marks) {
                let r = &mut reports[mi];
                r.geometry = cm.geometry;
                r.volume_delta_mm3 = cm.volume_delta_mm3;
                r.warning = cm.warning;
                r.error = cm.error;
                r.tool_cache = Some("hit");
                r.result_cache = Some("hit");
                r.build_ms = Some(ms);
            }
            let b = &mut self.bodies[bi];
            let pre_shape = b.shape.clone();
            let pre_names = b.faces.clone();
            self.tm.pre.insert(b.id.clone(), (pre_shape, pre_names));
            b.shape = shape;
            b.faces = faces;
            return;
        }
        let mut tools: Vec<Shape> = Vec::new();
        let mut names: Vec<Vec<String>> = Vec::new();
        let mut keys: Vec<String> = Vec::new();
        let mut done: Vec<usize> = Vec::new();
        let mut estimates: Vec<f64> = Vec::new();
        for &mi in marks {
            let t0 = Instant::now();
            match self.thread_tool(mi) {
                Ok(t) => {
                    let rep = &mut reports[mi];
                    rep.tool_cache = Some(if t.hit { "hit" } else { "miss" });
                    rep.warning = t.warning;
                    rep.build_ms = Some(t0.elapsed().as_secs_f64() * 1000.0);
                    let fid = &self.thread_marks[mi].feature;
                    let n = t.placed.count(TopoKind::Face);
                    names.push((0..n).map(|k| format!("{fid}.thread.{k}")).collect());
                    keys.push(format!("{}@{}", tool_key(&t.g), t.frame_key));
                    estimates.push(t.g.removed_per_length() * t.g.length);
                    rep.geometry = Some(geometry_report(&t.g, t.start, t.dir));
                    tools.push(t.placed);
                    done.push(mi);
                }
                Err(e) => reports[mi].error = Some(e),
            }
        }
        if tools.is_empty() {
            return;
        }
        let body = &self.bodies[bi];
        let pre_shape = body.shape.clone();
        let pre_names = body.faces.clone();
        let key = match pre_shape.geometry_hash() {
            Ok(h) => format!("{h:016x}|{}", keys.join(";")),
            Err(_) => String::new(),
        };
        let cached = (!key.is_empty())
            .then(|| RESULTS.lock().ok().and_then(|mut c| c.get(&key)))
            .flatten();
        let (shape, faces, removed, hit) = match cached.and_then(|c| {
            Shape::from_brep_bin(&c.brep)
                .ok()
                .filter(|s| s.count(TopoKind::Face) == c.names.len())
                .map(|s| (s, c.names.clone(), c.removed))
        }) {
            Some((s, n, removed)) => {
                STATS.result_hits.fetch_add(1, Ordering::Relaxed);
                (s, n, removed, true)
            }
            None => {
                STATS.result_misses.fetch_add(1, Ordering::Relaxed);
                let t0 = Instant::now();
                let out = cut_threads(&pre_shape, &pre_names, &tools, &names);
                STATS
                    .cut_us
                    .fetch_add(t0.elapsed().as_micros() as u64, Ordering::Relaxed);
                match out {
                    Ok((s, n, removed)) => {
                        if !key.is_empty() {
                            if let Ok(brep) = s.to_brep_bin() {
                                let size = brep.len() + n.iter().map(String::len).sum::<usize>();
                                if let Ok(mut c) = RESULTS.lock() {
                                    c.put(
                                        key,
                                        Arc::new(Cut {
                                            brep,
                                            names: n.clone(),
                                            removed,
                                        }),
                                        size,
                                    );
                                }
                            }
                        }
                        (s, n, removed, false)
                    }
                    Err(e) => {
                        for &mi in &done {
                            reports[mi].error = Some(e.clone());
                            reports[mi].geometry = None;
                        }
                        return;
                    }
                }
            }
        };
        let total: f64 = estimates.iter().sum::<f64>().max(1e-12);
        let ms = t_body.elapsed().as_secs_f64() * 1000.0;
        for (k, &mi) in done.iter().enumerate() {
            let r = &mut reports[mi];
            r.volume_delta_mm3 = Some(removed * estimates[k] / total);
            r.result_cache = Some(if hit { "hit" } else { "miss" });
            if done.len() == 1 {
                r.build_ms = Some(ms);
            }
        }
        let cached_marks: Vec<LocalMark> = marks
            .iter()
            .map(|&mi| {
                let r = &reports[mi];
                LocalMark {
                    geometry: r.geometry.clone(),
                    volume_delta_mm3: r.volume_delta_mm3,
                    warning: r.warning.clone(),
                    error: r.error.clone(),
                }
            })
            .collect();
        LOCAL_RESULTS.with(|l| {
            let mut l = l.borrow_mut();
            l.retain(|e| e.key != local_key);
            l.push_back(LocalCut {
                key: local_key,
                _keep_pre: pre_shape.clone(),
                shape: shape.clone(),
                faces: faces.clone(),
                marks: cached_marks,
                used: Instant::now(),
            });
            while l.len() > LOCAL_RESULTS_MAX {
                l.pop_front();
            }
        });
        let b = &mut self.bodies[bi];
        self.tm.pre.insert(b.id.clone(), (pre_shape, pre_names));
        b.shape = shape;
        b.faces = faces;
    }

    /// One mark's tool, placed on its face.
    fn thread_tool(&self, mi: usize) -> R<PlacedTool> {
        let m = &self.thread_marks[mi];
        let info = self.realize_thread(m).ok_or_else(|| {
            format!(
                "face `{}` no longer exists or is not round — reselect it",
                m.face
            )
        })?;
        let (shape, fi) = self
            .thread_face(m)
            .ok_or_else(|| format!("face `{}` no longer exists — reselect it", m.face))?;
        let faces = shape.faces().map_err(|e| e.to_string())?;
        let fd = faces.get(fi as usize).ok_or("the thread's face is gone")?;
        let dir = norm(sub(info.end, info.start));
        let origin = info.axis_origin;
        let (t0, t1) = axial_extent(shape, fi, origin, info.axis_dir)?;
        let span = t1 - t0;
        let mut warning = None;
        // 1e8 and above is a through hole's "whole wall" (regen/hole.rs).
        if m.length < 1e8 && m.length > span + 1e-6 {
            let len = fmt_mm(m.length);
            warning = Some(format!(
                "thread longer than the face: {len} mm on a {} mm face — shorten it to ≤ {} mm or pick the other face",
                fmt_mm(span),
                fmt_mm(span)
            ));
        }
        // Radius of the face at the thread's start, and its taper along the thread.
        let along = |p: [f64; 3]| dot(sub(p, origin), info.axis_dir);
        let (r_start, taper) = match fd.surface {
            SurfaceType::Cone => {
                let a = fd.axis.as_ref().ok_or("the cone has no axis")?;
                let semi = fd.semi_angle.unwrap_or(0.0);
                let r_ref = fd.radius.unwrap_or(0.0);
                let ad = norm(a.dir);
                // Radius grows along the cone's own axis by tan(semi) per unit.
                let r_at = |p: [f64; 3]| r_ref + semi.tan() * dot(sub(p, a.origin), ad);
                let sgn = dot(dir, ad).signum();
                (r_at(info.start), 2.0 * semi.tan() * sgn)
            }
            _ => (info.face_radius, 0.0),
        };
        let spec = spec_for(m);
        if spec.taper > 0.0 && fd.surface != SurfaceType::Cone {
            return Err(format!(
                "{} is a tapered thread: put it on a conical face with a 1:16 taper",
                spec.designation
            ));
        }
        let internal = info.internal;
        let mut g =
            ThreadGeometry::basic(spec.profile, spec.major, spec.pitch, info.length, internal);
        g.taper = taper;
        g.surface_diameter = 2.0 * r_start;
        if fd.surface == SurfaceType::Cone {
            // The thread follows the face: its crest (shaft) or root (hole) is the face.
            g.major = if internal {
                2.0 * r_start + 2.0 * g.depth()
            } else {
                2.0 * r_start
            };
        }
        g.hand = if m.hand == "left" {
            Hand::Left
        } else {
            Hand::Right
        };
        g.starts = m.model.starts.max(1);
        g.start_angle = m.model.start_angle_deg.to_radians();
        g.runout = m.model.runout.unwrap_or(2.0 * spec.pitch);
        // Open ends: the material stops at the face's end (perhaps after a chamfer).
        let x = frame_x(dir, &info);
        let r_probe = if internal {
            r_start + 0.5 * g.depth()
        } else {
            r_start - 0.5 * g.depth()
        };
        let body_shape = &self.bodies[self
            .body_index(&m.body)
            .ok_or("the thread's part is gone")?]
        .shape;
        let (ts, te) = (along(info.start), along(info.end));
        let at_face_start = (ts - t0).abs() < 1e-6 || (ts - t1).abs() < 1e-6;
        let at_face_end = (te - t0).abs() < 1e-6 || (te - t1).abs() < 1e-6;
        let r_end = r_probe + 0.5 * taper * info.length;
        const PROBE_DS: [f64; 6] = [0.25, 0.5, 1.0, 1.5, 2.0, 3.0];
        let mut probe_pts: Vec<[f64; 3]> = Vec::with_capacity(12);
        if at_face_start {
            let back = scale(dir, -1.0);
            for d in PROBE_DS {
                probe_pts.push(add(
                    add(info.start, scale(back, d * g.pitch)),
                    scale(x, r_probe),
                ));
            }
        }
        let end_off = probe_pts.len();
        if at_face_end {
            for d in PROBE_DS {
                probe_pts.push(add(add(info.end, scale(dir, d * g.pitch)), scale(x, r_end)));
            }
        }
        let probe_states = if probe_pts.is_empty() {
            Vec::new()
        } else {
            body_shape
                .classify_points(&probe_pts)
                .unwrap_or_else(|_| vec![1; probe_pts.len()])
        };
        let first_open = |slice: &[i8]| -> Option<f64> {
            for (&d, &st) in PROBE_DS.iter().zip(slice) {
                if st != 1 {
                    return Some(if d <= 0.25 { 0.0 } else { d * g.pitch });
                }
            }
            None
        };
        let start_open = if at_face_start {
            first_open(&probe_states[..end_off])
        } else {
            None
        };
        let end_open = if at_face_end {
            first_open(&probe_states[end_off..])
        } else {
            None
        };
        g.open_start = start_open.is_some();
        g.open_end = end_open.is_some();
        g.open_margin = start_open.unwrap_or(0.0).max(end_open.unwrap_or(0.0));
        let (tool, hit) = tool(&g)?;
        let frame = Frame::with_x(info.start, dir, x);
        let placed = kt::ThreadTool { shape: tool }
            .placed(&frame)
            .map_err(kernel_message)?;
        let fk = format!(
            "{:.6},{:.6},{:.6}|{:.9},{:.9},{:.9}|{:.9},{:.9},{:.9}",
            info.start[0], info.start[1], info.start[2], dir[0], dir[1], dir[2], x[0], x[1], x[2]
        );
        Ok(PlacedTool {
            placed,
            g,
            frame_key: fk,
            hit,
            warning,
            start: info.start,
            dir,
        })
    }

    /// The pre-thread solid of a body (itself when it has no modeled thread).
    pub fn cosmetic_shape(&self, body: &str) -> Option<&Shape> {
        self.tm
            .pre
            .get(body)
            .map(|(s, _)| s)
            .or_else(|| self.body_index(body).map(|i| &self.bodies[i].shape))
    }

    /// What `get_thread_info` reports, per thread.
    pub fn thread_reports(&self) -> &[Report] {
        &self.tm.reports
    }
}

/// A cylinder's radius, or a cone's halfway along `[t0, t1]` on the axis (`origin`, `dir`).
pub(crate) fn face_radius(
    fd: &gc_occt::FaceDescriptor,
    origin: [f64; 3],
    dir: [f64; 3],
    t0: f64,
    t1: f64,
) -> f64 {
    let r = fd.radius.unwrap_or(0.0);
    match (fd.surface, fd.axis.as_ref(), fd.semi_angle) {
        (SurfaceType::Cone, Some(a), Some(semi)) => {
            let mid = add(origin, scale(dir, 0.5 * (t0 + t1)));
            r + semi.tan() * dot(sub(mid, a.origin), norm(a.dir))
        }
        _ => r,
    }
}

/// Where a thread's start angle is measured from: a fixed direction square to
/// the axis (so the same face gives the same thread every time).
fn frame_x(dir: [f64; 3], info: &ThreadInfo) -> [f64; 3] {
    if let Some(a) = &info.arc {
        return a.u;
    }
    let tmp = if dir[2].abs() < 0.9 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let u = norm(cross(dir, tmp));
    // Off the seam a primitive cylinder has along its X: the boolean is happier.
    let v = cross(dir, u);
    norm(add(scale(u, 0.3f64.cos()), scale(v, 0.3f64.sin())))
}

struct PlacedTool {
    placed: Shape,
    g: ThreadGeometry,
    frame_key: String,
    hit: bool,
    warning: Option<String>,
    start: [f64; 3],
    dir: [f64; 3],
}

fn geometry_report(g: &ThreadGeometry, start: [f64; 3], dir: [f64; 3]) -> GeometryReport {
    let end = add(start, scale(dir, g.length));
    GeometryReport {
        profile: g.profile.name(),
        internal: g.internal,
        major_mm: g.major,
        minor_mm: g.minor(),
        pitch_mm: g.pitch,
        flank_angle_deg: g.flank_angle_deg,
        taper: g.taper,
        length_mm: g.length,
        hand: if g.hand == Hand::Left {
            "left"
        } else {
            "right"
        },
        starts: g.starts,
        start_angle_deg: g.start_angle.to_degrees(),
        runout_mm: if g.open_start && g.open_end {
            0.0
        } else {
            g.runout.min(g.length)
        },
        open_start: g.open_start,
        open_end: g.open_end,
        surface_diameter_mm: g.surface_diameter,
        start,
        end,
    }
}

/// Cut the placed tools from a body, naming the faces: surviving faces keep
/// their names, the thread's faces are `{feature}.thread.{k}`.
fn cut_threads(
    body: &Shape,
    body_names: &[String],
    tools: &[Shape],
    tool_names: &[Vec<String>],
) -> R<(Shape, Vec<String>, f64)> {
    let before = body.volume().map_err(|e| e.to_string())?;
    let solids = body.count(TopoKind::Solid);
    let res = body
        .boolean(BooleanOp::Cut, tools, &BooleanOptions::default())
        .map_err(kernel_message)?;
    let after = res.shape.volume().map_err(|e| e.to_string())?;
    let removed = before - after;
    if res.shape.count(TopoKind::Solid) != solids
        || removed <= 1e-9
        || !res.shape.is_valid().unwrap_or(false)
    {
        return Err("the thread did not cut cleanly into the part (the kernel's boolean failed) — try another start angle or a slightly smaller face diameter".into());
    }
    let mut inputs: Vec<&[String]> = vec![body_names];
    inputs.extend(tool_names.iter().map(Vec::as_slice));
    let names = super::propagate(&res, &inputs, &[], "thread", "thread");
    Ok((res.shape, names, removed))
}

/// A hole's thread level: `thread_representation`, or a pre-R8 document's
/// `modeled_thread: true` (which then meant a modeled thread).
fn hole_representation(f: &Feature) -> Representation {
    match f.params.get("thread_representation") {
        Some(ParamValue::Choice(c) | ParamValue::Text(c)) => {
            Representation::parse(c).unwrap_or_default()
        }
        _ => match f.params.get("modeled_thread") {
            Some(ParamValue::Bool(true)) => Representation::Modeled,
            _ => Representation::Cosmetic,
        },
    }
}

// ---------------------------------------------------------------- output

/// Curves of a cosmetic thread for the viewport: on a cone they follow the taper.
pub(super) fn display_curves(rg: &Regen, t: &ThreadInfo) -> Vec<Vec<f32>> {
    let curves = thread::display_curves(t);
    let Some(m) = rg
        .thread_marks
        .iter()
        .find(|m| m.feature == t.feature && m.body == t.body && m.face == t.face)
    else {
        return curves;
    };
    let Some((shape, fi)) = rg.thread_face(m) else {
        return curves;
    };
    let Some(fd) = shape.faces().ok().and_then(|f| f.get(fi as usize).cloned()) else {
        return curves;
    };
    if fd.surface != SurfaceType::Cone {
        return curves;
    }
    let (Some(a), Some(semi), Some(r_ref)) = (fd.axis.as_ref(), fd.semi_angle, fd.radius) else {
        return curves;
    };
    let ad = norm(a.dir);
    let off = t.draw_radius - t.face_radius;
    curves
        .into_iter()
        .map(|c| {
            c.chunks(3)
                .flat_map(|p| {
                    let q = [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])];
                    let rel = sub(q, t.axis_origin);
                    let ax = dot(rel, t.axis_dir);
                    let radial = sub(rel, scale(t.axis_dir, ax));
                    let rl = dot(radial, radial).sqrt();
                    if rl < 1e-9 {
                        return [p[0], p[1], p[2]];
                    }
                    let want = r_ref + semi.tan() * dot(sub(q, a.origin), ad) + off;
                    let k = want / rl;
                    let n = add(add(t.axis_origin, scale(t.axis_dir, ax)), scale(radial, k));
                    [n[0] as f32, n[1] as f32, n[2] as f32]
                })
                .collect()
        })
        .collect()
}

/// The far-LOD mesh of a body with modeled threads (its pre-thread solid).
pub(crate) fn lod_json(
    rg: &Regen,
    body: &super::Body,
    lin: f64,
    ang: f64,
) -> Option<serde_json::Value> {
    use base64::Engine;
    let (pre, _) = rg.tm.pre.get(&body.id)?;
    let mesh = pre.mesh_fresh(lin, ang).ok()?; // nothing stays on the kept shape (regen/cache.rs)
    let b64 = base64::engine::general_purpose::STANDARD;
    let f32b = |v: &[f32]| b64.encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
    let u32b = |v: &[u32]| b64.encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
    Some(serde_json::json!({
        "kind": "cosmetic",
        "positions": f32b(&mesh.positions),
        "normals": f32b(&mesh.normals),
        "indices": u32b(&mesh.indices),
        "triangles": mesh.indices.len() / 3,
    }))
}

impl Regen {
    /// Pre-thread shape and face names of a body with modeled threads.
    pub(super) fn tm_pre(&self, body: &str) -> Option<(&Shape, &Vec<String>)> {
        self.tm.pre.get(body).map(|(s, n)| (s, n))
    }

    pub(super) fn tm_pre_shape(&self, body: &str) -> Option<&Shape> {
        self.tm.pre.get(body).map(|(s, _)| s)
    }
}

/// `thread_models` and `thread_cache` in the regeneration result.
pub(crate) fn report_json(rg: &Regen) -> serde_json::Value {
    serde_json::to_value(&rg.tm.reports).unwrap_or_default()
}
