//! Incremental regeneration: the state after every feature is kept, and the
//! next regeneration that starts with the same features resumes from the
//! last one it shares instead of rebuilding from the first.
//!
//! # Keys
//! The state after feature `i` is keyed by a hash chain:
//! - `h(-1)` hashes every input outside the tab's feature list that a feature
//!   can read: the tab id, configuration, document id, units and variables,
//!   the studio's variables, configurations and collections (the `parts`
//!   collection only by the field regeneration reads), whether modeled
//!   threads are on, which imported files can be read, and, when a Derived
//!   feature is present, every other tab of the document and the other
//!   documents' content hashes.
//! - `h(i) = hash(h(i-1), the JSON of feature i as configured)`: id, name,
//!   order key, kind, parameters (configuration overrides applied) and
//!   suppression.
//!
//! A feature may also look up the name of a later feature (a message): those
//! lookups are recorded with the state and must read the same to reuse it.
//!
//! # Why per thread
//! OCCT shapes are not `Send` (gc-occt), so the kept states live in a
//! thread-local cache. gc-server sends a document's regenerations to the same
//! worker thread so they find them. A kept state is never modified: a
//! regeneration clones it (shapes are handle copies) and every OCCT operation
//! leaves its inputs alone (gc-occt `private_copy`; display meshes are made on
//! a copy, `Shape::mesh_fresh`).

use super::{studio, Regen};
use gc_core::{Document, TabKind};
use gc_occt::{Shape, ShapeIdentity, TopoKind};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

type Hash = [u8; 32];

/// Chains kept per slot (document, branch, tab, configuration): the model,
/// a preview of an edit, the rollback bar somewhere else, a second preview.
const MAX_CHAINS: usize = 4;
/// Slots kept per thread (memory is bounded separately by `BUDGET`).
const MAX_SLOTS: usize = 2048;

/// 0: read `GC_REGEN_CACHE` on first use; 1: on; 2: off.
static ENABLED: AtomicU8 = AtomicU8::new(0);
/// Estimated bytes of kept states per thread.
static BUDGET: AtomicUsize = AtomicUsize::new(256 << 20);

/// Turn the cache on or off for every thread (the server's kill switch).
/// Off, every regeneration rebuilds every feature, as before the cache.
pub fn set_enabled(on: bool) {
    ENABLED.store(if on { 1 } else { 2 }, Ordering::SeqCst);
}

/// On unless `GC_REGEN_CACHE` is `off` (or `0`, `false`) or [`set_enabled`] said otherwise.
pub fn enabled() -> bool {
    match ENABLED.load(Ordering::SeqCst) {
        1 => true,
        2 => false,
        _ => {
            let off = std::env::var("GC_REGEN_CACHE")
                .map(|v| {
                    matches!(
                        v.trim().to_ascii_lowercase().as_str(),
                        "off" | "0" | "false" | "no"
                    )
                })
                .unwrap_or(false);
            set_enabled(!off);
            !off
        }
    }
}

/// Estimated bytes of kept states each thread may hold.
pub fn set_budget(bytes: usize) {
    BUDGET.store(bytes.max(1 << 20), Ordering::SeqCst);
}

/// What one regeneration did, for `timings` in the result.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Report {
    /// `hit` (every feature reused), `partial`, `miss` or `off`.
    pub cache: &'static str,
    pub features_rebuilt: usize,
    pub features_reused: usize,
    pub regen_ms: f64,
}

struct Step {
    /// Unique per thread, for tests.
    serial: u64,
    hash: Hash,
    /// Feature names this feature looked up, and what they were.
    reads: Vec<(String, Option<String>)>,
    state: Regen,
    /// Estimated memory this step adds to its chain.
    bytes: usize,
}

struct Chain {
    base: Hash,
    steps: Vec<Rc<Step>>,
}

struct Slot {
    chains: Vec<Chain>,
    tick: u64,
    used: Instant,
}

#[derive(Default)]
struct Cache {
    slots: HashMap<String, Slot>,
    tick: u64,
}

thread_local! {
    static CACHE: RefCell<Cache> = RefCell::new(Cache::default());
    static SERIAL: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// Regenerate like [`super::regenerate_config`], resuming from the longest
/// kept state that matches. `slot` names the cache entry (gc-server: document,
/// branch, tab and configuration); any string works, since every reuse is
/// checked against the hash chain.
pub fn regenerate(
    doc: &Document,
    tab: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
    slot: &str,
) -> Result<(Regen, Report), String> {
    let t0 = Instant::now();
    let ps = studio(doc, tab, configuration)?;
    let features = ps.ordered_features();
    let end = features
        .iter()
        .position(|f| rollback == Some(f.id.as_str()))
        .map(|i| i + 1)
        .unwrap_or(features.len());
    let fresh = Regen::start(doc, tab, &ps, configuration);
    if !enabled() {
        let mut rg = fresh;
        for f in &features[..end] {
            rg.step(f);
        }
        rg.finish();
        return Ok((rg, report("off", end, 0, t0)));
    }
    let base = base_hash(doc, tab, &ps, configuration);
    let mut hashes = Vec::with_capacity(end);
    let mut h = base;
    for f in &features[..end] {
        let mut x = blake3::Hasher::new();
        x.update(&h);
        x.update(&serde_json::to_vec(f).unwrap_or_default());
        h = x.finalize().into();
        hashes.push(h);
    }
    let mut steps = CACHE.with(|c| c.borrow().lookup(slot, &base, &hashes, &fresh));
    let reused = steps.len();
    let mut rg = match steps.last() {
        Some(s) => restore(&s.state, fresh),
        None => fresh,
    };
    for (i, f) in features[..end].iter().enumerate().skip(reused) {
        rg.step(f);
        if rg.status.get(&f.id).and_then(|s| s.message.as_deref()) == Some(super::OUT_OF_TIME) {
            // Skipped for lack of time, not built: keep no state for it (nor,
            // as the limit has passed, for any feature after it), so the next
            // request builds it instead of reusing the skip.
            continue;
        }
        let reads = rg.feature_names.take_reads();
        let bytes = estimate(steps.last().map(|s| &s.state), &rg, &f.id);
        steps.push(Rc::new(Step {
            serial: SERIAL.with(|n| {
                n.set(n.get() + 1);
                n.get()
            }),
            hash: hashes[i],
            reads,
            state: rg.clone(),
            bytes,
        }));
    }
    CACHE.with(|c| c.borrow_mut().store(slot, base, steps));
    rg.finish();
    let state = if reused == end {
        "hit"
    } else if reused == 0 {
        "miss"
    } else {
        "partial"
    };
    Ok((rg, report(state, end - reused, reused, t0)))
}

/// A key for the finished result of this regeneration, or None when it must
/// not be kept outside this process. It is the last link of the hash chain
/// (so it changes exactly when a kept state would not be reused), plus what a
/// state is checked against separately: the rollback position and the names
/// of all features, which a feature's message may read.
///
/// Call it inside the same `import::with_blobs` and `with_sources` scopes as
/// the regeneration. A tab with an import that cannot be read has no key:
/// whether it can be read differs between threads (each has its own parsed
/// imports), and a result built without it must not outlive the moment.
pub fn result_key(
    doc: &Document,
    tab: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
) -> Option<String> {
    let ps = studio(doc, tab, configuration).ok()?;
    let has_derived = ps
        .features
        .values()
        .any(|f| f.kind == "derived" && !f.suppressed);
    if crate::import::availability_for(doc, (!has_derived).then_some(tab))
        .iter()
        .any(|(_, _, ok)| !ok)
    {
        return None;
    }
    let features = ps.ordered_features();
    let end = features
        .iter()
        .position(|f| rollback == Some(f.id.as_str()))
        .map(|i| i + 1)
        .unwrap_or(features.len());
    let mut h = blake3::Hasher::new();
    h.update(b"gc-regen-result 1");
    h.update(&base_hash(doc, tab, &ps, configuration));
    for f in &features[..end] {
        let json = serde_json::to_vec(f).ok()?;
        h.update(&(json.len() as u64).to_le_bytes());
        h.update(&json);
    }
    h.update(&(end as u64).to_le_bytes());
    for f in &features[end..] {
        for part in [&f.id, &f.name] {
            h.update(&(part.len() as u64).to_le_bytes());
            h.update(part.as_bytes());
        }
    }
    Some(h.finalize().to_hex().to_string())
}

fn report(cache: &'static str, rebuilt: usize, reused: usize, t0: Instant) -> Report {
    Report {
        cache,
        features_rebuilt: rebuilt,
        features_reused: reused,
        regen_ms: (t0.elapsed().as_secs_f64() * 100_000.0).round() / 100.0,
    }
}

/// A kept state, with this request's inputs (equal by the hash chain, but
/// the current objects: the names map covers the current feature list).
fn restore(saved: &Regen, fresh: Regen) -> Regen {
    let mut rg = saved.clone();
    rg.feature_names = fresh.feature_names;
    rg.vars = fresh.vars;
    rg.r6.doc = fresh.r6.doc;
    rg.r6.contexts = fresh.r6.contexts;
    rg.r6.tab = fresh.r6.tab;
    rg.r6.configuration = fresh.r6.configuration;
    rg.r6.weld.library = fresh.r6.weld.library;
    rg
}

/// `h(-1)`: everything outside the feature list a feature can read.
fn base_hash(
    doc: &Document,
    tab: &str,
    ps: &gc_core::PartStudio,
    configuration: Option<&str>,
) -> Hash {
    let mut h = blake3::Hasher::new();
    let mut put = |label: &str, bytes: &[u8]| {
        h.update(label.as_bytes());
        h.update(&(bytes.len() as u64).to_le_bytes());
        h.update(bytes);
    };
    let json = |v: &dyn erased::Json| v.bytes();
    put("version", b"gc-regen-cache 1");
    put("document", doc.id.as_bytes());
    put("tab", tab.as_bytes());
    put("configuration", &json(&configuration));
    put(
        "modeled",
        &[u8::from(super::thread_model::modeled_enabled())],
    );
    put("units", &json(&doc.units));
    put("variables", &json(&doc.variables));
    if let Some(TabKind::PartStudio(raw)) = doc.tabs.get(tab).map(|t| &t.kind) {
        put("studio.variables", &json(&raw.variables));
        put("studio.configurations", &json(&raw.configurations));
        for (name, entries) in &raw.collections {
            if name == "parts" {
                // Name, material and colour are applied by the client; the
                // regeneration reads only the thread representation.
                let reduced: Vec<(&String, Option<&serde_json::Value>)> = entries
                    .iter()
                    .map(|(id, v)| (id, v.get(super::thread_model::BODY_KEY)))
                    .collect();
                put("collection.parts", &json(&reduced));
            } else if matches!(
                name.as_str(),
                "pmi" | "pmi_views" | "dfm" | "feature_colors" | "library" | "settings"
            ) {
                // UI / analysis / display-only collections never affect Part Studio geometry.
                continue;
            } else {
                put(&format!("collection.{name}"), &json(entries));
            }
        }
    }
    let has_derived = ps
        .features
        .values()
        .any(|f| f.kind == "derived" && !f.suppressed);
    if has_derived {
        for (id, t) in doc.tabs.iter().filter(|(id, _)| id.as_str() != tab) {
            put(&format!("tab.{id}"), &json(t));
        }
        put("sources", &json(&super::derived::sources_fingerprint()));
    }
    put(
        "imports",
        &json(&crate::import::availability_for(
            doc,
            (!has_derived).then_some(tab),
        )),
    );
    h.finalize().into()
}

mod erased {
    /// Serialise anything to JSON bytes through one closure type.
    pub trait Json {
        fn bytes(&self) -> Vec<u8>;
    }
    impl<T: serde::Serialize> Json for T {
        fn bytes(&self) -> Vec<u8> {
            serde_json::to_vec(self).unwrap_or_default()
        }
    }
}

/// A rough size of an OCCT shape: topology and geometry per face and edge.
fn shape_bytes(s: &Shape) -> usize {
    256 + s.count(TopoKind::Face) * 2048 + s.count(TopoKind::Edge) * 512
}

/// Memory one kept state adds: its own copies of names and status, and the
/// shapes feature `fid` made (bodies it changed, its tools and curves).
fn estimate(prev: Option<&Regen>, rg: &Regen, fid: &str) -> usize {
    let old: HashSet<ShapeIdentity> = prev
        .map(|p| p.bodies.iter().map(|b| b.shape.identity()).collect())
        .unwrap_or_default();
    let mut n = 2048 + rg.status.len() * 160 + (rg.sketches.len() + rg.planes.len()) * 64;
    for b in &rg.bodies {
        n += 160 + b.faces.iter().map(|f| f.len() + 32).sum::<usize>();
        if !old.contains(&b.shape.identity()) {
            n += shape_bytes(&b.shape);
        }
    }
    for s in rg
        .tools
        .get(fid)
        .into_iter()
        .chain(rg.adds.get(fid))
        .flatten()
    {
        n += shape_bytes(s);
    }
    if let Some(c) = rg.r6.curves.get(fid) {
        n += c.len() * 1024;
    }
    if rg.sketches.contains_key(fid) {
        n += 16 << 10;
    }
    n
}

impl Cache {
    /// The longest kept prefix of `hashes` whose name lookups still agree.
    fn lookup(&self, slot: &str, base: &Hash, hashes: &[Hash], fresh: &Regen) -> Vec<Rc<Step>> {
        let Some(s) = self.slots.get(slot) else {
            return Vec::new();
        };
        let mut best: &[Rc<Step>] = &[];
        for c in s.chains.iter().filter(|c| c.base == *base) {
            let k = c
                .steps
                .iter()
                .zip(hashes)
                .take_while(|(st, h)| st.hash == **h && fresh.feature_names.agrees(&st.reads))
                .count();
            if k > best.len() {
                best = &c.steps[..k];
            }
        }
        best.to_vec()
    }

    fn store(&mut self, slot: &str, base: Hash, steps: Vec<Rc<Step>>) {
        self.tick += 1;
        let tick = self.tick;
        let s = self.slots.entry(slot.to_string()).or_insert_with(|| Slot {
            chains: Vec::new(),
            tick,
            used: Instant::now(),
        });
        s.tick = tick;
        s.used = Instant::now();
        if !steps.is_empty() {
            // A chain that is a prefix of the new one adds nothing.
            s.chains.retain(|c| {
                !(c.base == base
                    && c.steps.len() <= steps.len()
                    && c.steps
                        .last()
                        .is_none_or(|l| Rc::ptr_eq(l, &steps[c.steps.len() - 1])))
            });
            s.chains.insert(0, Chain { base, steps });
            s.chains.truncate(MAX_CHAINS);
        }
        self.evict(slot);
    }

    /// Estimated bytes of everything kept (a step shared by chains counts once).
    fn bytes(&self) -> usize {
        let mut seen: HashSet<*const Step> = HashSet::new();
        let mut n = 0;
        for s in self.slots.values() {
            for c in &s.chains {
                for st in &c.steps {
                    if seen.insert(Rc::as_ptr(st)) {
                        n += st.bytes;
                    }
                }
            }
        }
        n
    }

    /// Drop least recently used slots (never `keep`) until within budget,
    /// then `keep`'s older chains. The newest chain always stays.
    fn evict(&mut self, keep: &str) {
        let budget = BUDGET.load(Ordering::SeqCst);
        loop {
            let over = self.bytes() > budget || self.slots.len() > MAX_SLOTS;
            if !over {
                break;
            }
            let lru = self
                .slots
                .iter()
                .filter(|(k, _)| k.as_str() != keep)
                .min_by_key(|(_, s)| s.tick)
                .map(|(k, _)| k.clone());
            if let Some(k) = lru {
                self.slots.remove(&k);
                continue;
            }
            match self.slots.get_mut(keep) {
                Some(s) if s.chains.len() > 1 => {
                    s.chains.pop();
                }
                _ => break,
            }
        }
    }
}

/// Forget every kept state on this thread.
pub fn clear() {
    CACHE.with(|c| *c.borrow_mut() = Cache::default());
    super::thread_model::clear_local();
}

/// Drop this thread's slots unused for `idle`; true when any was dropped.
pub fn expire(idle: Duration) -> bool {
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        let before = c.slots.len();
        c.slots.retain(|_, s| s.used.elapsed() < idle);
        c.slots.len() != before
    })
}

/// This thread's cache: (slots, chains, distinct kept states, estimated bytes).
pub fn stats() -> (usize, usize, usize, usize) {
    CACHE.with(|c| {
        let c = c.borrow();
        let chains = c.slots.values().map(|s| s.chains.len()).sum();
        let mut seen: HashSet<*const Step> = HashSet::new();
        for s in c.slots.values() {
            for ch in &s.chains {
                for st in &ch.steps {
                    seen.insert(Rc::as_ptr(st));
                }
            }
        }
        (c.slots.len(), chains, seen.len(), c.bytes())
    })
}

/// Test hook: for every state kept on this thread, its serial number and
/// `Shape::state_hash` of every shape it holds, to prove kept states are
/// never modified.
#[doc(hidden)]
pub fn kept_states_fingerprint() -> Vec<(u64, Vec<u64>)> {
    CACHE.with(|c| {
        let c = c.borrow();
        let mut seen: HashSet<u64> = HashSet::new();
        let mut out = Vec::new();
        for s in c.slots.values() {
            for ch in &s.chains {
                for st in &ch.steps {
                    if seen.insert(st.serial) {
                        let hashes = st
                            .state
                            .held_shapes()
                            .into_iter()
                            .map(|s| s.state_hash().unwrap_or(0))
                            .collect();
                        out.push((st.serial, hashes));
                    }
                }
            }
        }
        out
    })
}
