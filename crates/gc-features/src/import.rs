//! CAD import for the `import` feature: STEP and IGES files stored as
//! content-addressed blobs, parsed once into a product tree and cached.
//!
//! # Where the bytes come from
//! Regeneration never touches storage. The caller (gc-server) looks up which
//! blobs the document's import features need and are not cached yet
//! ([`uncached`]), fetches them, and runs the regeneration inside
//! [`with_blobs`]. A cache hit needs no bytes at all.
//!
//! # Cache
//! A parsed and healed file is kept as compact binary BRep per part (with a
//! display mesh already computed) keyed by `(hash, heal)`, in a process-wide
//! LRU bounded by size. Shapes are not `Send`, bytes are: every regeneration
//! decodes the few parts it needs (a few milliseconds), which also makes a
//! cold and a warm regeneration produce identical topology order, so face
//! names and body ids are the same before and after a server restart.
//!
//! # Disk cache
//! Reading a large STEP file is single-threaded OCCT work that no machine
//! makes fast (a 75 MB, 650-part assembly: four to five minutes), and the
//! memory cache is lost at every restart. With [`set_disk_cache`] each parse
//! is also written as one file in that directory: the same BRep bytes, and
//! once regenerations have made them, the display meshes and face analyses
//! (together as slow as the parse). A memory miss reads it back in seconds.
//! The shapes come from the same bytes either way, so topology order, and
//! with it face names, survives restarts and upgrades.

use gc_core::{Document, ParamValue, TabKind};
use gc_occt::xde::{CadFormat, ProductTree, Rgba};
use gc_occt::Shape;
use serde::{Deserialize, Serialize};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

/// Why an import could not produce geometry. The messages are shown on the
/// feature as they are.
#[derive(Debug, Clone, thiserror::Error)]
pub enum ImportError {
    #[error("choose a file to import")]
    NoFile,
    #[error("the file {0} is not stored on this server any more; replace it")]
    Missing(String),
    #[error("{0} is not a STEP, IGES or STL file")]
    NotCad(String),
    #[error("{0} could not be read: {1}")]
    Unreadable(String, String),
    #[error("{0} contains no geometry")]
    Empty(String),
    #[error("{0} has no product `{1}`")]
    NoProduct(String, String),
}

/// Blob bytes made available to the regenerations run inside [`with_blobs`],
/// and optionally which hashes the document may use at all.
#[derive(Debug, Default, Clone)]
pub struct Blobs {
    map: HashMap<String, Arc<Vec<u8>>>,
    allowed: Option<std::collections::HashSet<String>>,
}

impl Blobs {
    pub fn new() -> Self {
        Self::default()
    }
    /// Only these hashes resolve, cached or not. The parse cache is shared by
    /// every document; this keeps one document from reading another's file
    /// by naming its hash.
    pub fn restrict_to(&mut self, hashes: impl IntoIterator<Item = String>) {
        self.allowed = Some(hashes.into_iter().collect());
    }
    pub fn insert(&mut self, hash: impl Into<String>, bytes: Arc<Vec<u8>>) {
        self.map.insert(hash.into(), bytes);
    }
    pub fn get(&self, hash: &str) -> Option<Arc<Vec<u8>>> {
        self.map.get(hash).cloned()
    }
    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
    pub fn extend(&mut self, other: Blobs) {
        if let Some(more) = other.allowed {
            match &mut self.allowed {
                Some(a) => a.extend(more),
                None => self.allowed = Some(more),
            }
        }
        self.map.extend(other.map);
    }
}

thread_local! {
    static CURRENT: RefCell<Vec<Blobs>> = const { RefCell::new(Vec::new()) };
}

/// Run `f` (a regeneration, export or drawing) with `blobs` resolvable by hash.
pub fn with_blobs<T>(blobs: &Blobs, f: impl FnOnce() -> T) -> T {
    struct Pop;
    impl Drop for Pop {
        fn drop(&mut self) {
            CURRENT.with(|c| {
                c.borrow_mut().pop();
            });
        }
    }
    CURRENT.with(|c| c.borrow_mut().push(blobs.clone()));
    let _pop = Pop;
    f()
}

/// Bytes of a blob this regeneration may read (`mesh` features).
pub fn blob_bytes(hash: &str) -> Option<Arc<Vec<u8>>> {
    if permitted(hash) {
        resolve(hash)
    } else {
        None
    }
}

fn resolve(hash: &str) -> Option<Arc<Vec<u8>>> {
    CURRENT.with(|c| c.borrow().iter().rev().find_map(|b| b.get(hash)))
}

fn permitted(hash: &str) -> bool {
    CURRENT.with(|c| {
        c.borrow()
            .last()
            .and_then(|b| b.allowed.as_ref())
            .is_none_or(|a| a.contains(hash))
    })
}

/// One product of a parsed file, ready for regeneration.
#[derive(Debug, Serialize)]
pub struct ProductInfo {
    /// Stable within the file (XDE label entry, e.g. `0:1:1:3`).
    pub id: String,
    /// Name as written in the file.
    pub name: String,
    /// What to call it: the file name without version suffixes, or the
    /// enclosing component's name when the file only says "SOLID".
    pub display_name: String,
    pub kind: &'static str,
    pub solids: u32,
    pub shells: u32,
    pub faces: u32,
    /// Faces in the part (all of them, for the dialog).
    pub face_count: u32,
    pub bbox: Option<[[f64; 3]; 2]>,
    /// Not computed while reading (it is the slow part); null in the analysis.
    pub volume: Option<f64>,
    /// sRGB 0..1.
    pub color: Option<[f32; 3]>,
    /// How many placed instances use it.
    pub instances: usize,
    /// Binary BRep, and whether it carries the display mesh yet. The mesh
    /// and `derived` are made by the first regeneration that needs the part,
    /// so reading a 20 MB assembly is not held up by work for parts nobody
    /// opened, and the Components of one import do it in parallel.
    #[serde(skip)]
    brep: RwLock<(Option<Arc<Vec<u8>>>, bool)>,
    #[serde(skip)]
    face_colors: Vec<(u32, Rgba)>,
    /// Face descriptors and mass of a single-solid part in its own
    /// coordinates: the slow part of showing a body, done once per file.
    #[serde(skip)]
    derived: OnceLock<Option<Arc<Derived>>>,
    /// Volume (mm³), measured on first request ([`Parsed::volumes`]).
    #[serde(skip)]
    measured: OnceLock<Option<f64>>,
}

#[derive(Debug, Clone)]
pub(crate) struct Derived {
    pub faces: Vec<gc_occt::FaceDescriptor>,
    pub mass: Option<gc_occt::MassProperties>,
}

impl ProductInfo {
    pub fn is_part(&self) -> bool {
        self.kind == "part"
    }
    /// A part with something to show.
    pub fn has_geometry(&self) -> bool {
        self.is_part() && self.solids + self.shells + self.faces > 0
    }
}

/// One placement in the file's tree.
#[derive(Debug, Clone, Serialize)]
pub struct InstanceInfo {
    /// Instance indices from the root, joined with `/` (e.g. `0/3/7`).
    pub path: String,
    /// Path of the parent instance; None at the root.
    pub parent: Option<String>,
    pub product: String,
    pub name: String,
    /// Row-major 4x4, child to parent (mm).
    pub transform: [f64; 16],
}

/// A placed leaf part: what an assembly instance is made from.
#[derive(Debug, Clone, Serialize)]
pub struct LeafInfo {
    pub path: String,
    pub product: String,
    /// Row-major 4x4, part to world (mm).
    pub transform: [f64; 16],
    pub color: Option<[f32; 3]>,
}

/// A parsed, healed file.
#[derive(Debug, Serialize)]
pub struct Parsed {
    pub format: &'static str,
    pub unit: String,
    pub unit_mm: f64,
    pub healed: bool,
    pub products: Vec<ProductInfo>,
    pub instances: Vec<InstanceInfo>,
    pub leaves: Vec<LeafInfo>,
    pub warnings: Vec<String>,
    /// Size of the file in bytes.
    pub file_size: usize,
    #[serde(skip)]
    bytes: usize,
    /// Where this parse lives on disk: set when the disk cache was on as it
    /// was made or read.
    #[serde(skip)]
    disk_key: Option<Key>,
    /// A part was meshed or analysed since the disk copy was written ([`Parsed::persist`]).
    #[serde(skip)]
    dirty: AtomicBool,
    /// One writer at a time: Components of one import mesh in parallel.
    #[serde(skip)]
    saving: Mutex<()>,
}

impl Parsed {
    pub fn product_index(&self, id: &str) -> Option<usize> {
        self.products.iter().position(|p| p.id == id)
    }

    /// The part's shape in its own coordinates (decoded from the cache),
    /// with its display mesh: made and stored back the first time.
    pub fn shape(&self, product: usize) -> Option<Shape> {
        let p = self.products.get(product)?;
        let (bytes, meshed) = p.brep.read().unwrap_or_else(|e| e.into_inner()).clone();
        let s = Shape::from_brep_bin(&bytes?).ok()?;
        if !meshed {
            let _ = s.mesh(import_deflection(&s), IMPORT_ANGLE);
            if let Ok(b) = s.to_brep_bin() {
                *p.brep.write().unwrap_or_else(|e| e.into_inner()) = (Some(Arc::new(b)), true);
                self.dirty.store(true, Ordering::Release);
            }
        }
        Some(s)
    }

    /// Write the display meshes and face analyses made since the disk copy
    /// was saved, so the next server start does not make them again (for a
    /// large assembly they take as long as reading the file). Call after a
    /// regeneration has taken the parts it needs; nothing without the disk cache.
    /// Skipped while inside [`defer_persist`]; [`flush_dirty`] writes all
    /// pending parses once the batch completes.
    pub fn persist(&self) {
        if DEFER_PERSIST.with(|d| d.get() > 0) {
            return;
        }
        self.persist_now();
    }

    pub fn persist_now(&self) {
        let Some(key) = &self.disk_key else { return };
        if !self.dirty.load(Ordering::Acquire) {
            return;
        }
        let _one = self.saving.lock().unwrap_or_else(|p| p.into_inner());
        // Cleared before writing: a part meshed meanwhile marks it again.
        if self.dirty.swap(false, Ordering::AcqRel) {
            disk::save(key, self);
        }
    }

    /// Face descriptors and mass of a single-solid part, computed from its
    /// own-coordinates `shape` the first time any regeneration asks.
    pub(crate) fn derived(&self, product: usize, shape: &Shape) -> Option<Arc<Derived>> {
        let p = self.products.get(product)?;
        p.derived
            .get_or_init(|| {
                self.dirty.store(true, Ordering::Release);
                (p.solids == 1 && p.shells + p.faces == 0).then(|| {
                    Some(Arc::new(Derived {
                        faces: shape.faces().ok()?,
                        mass: shape.mass_properties().ok(),
                    }))
                })?
            })
            .clone()
    }

    /// Volume (mm³) of every product, by index: None for assemblies and parts
    /// that are not closed solids. Measured the first time it is asked (it is
    /// what made reading a large assembly slow), from the cached BRep without
    /// meshing it, then kept with the parse.
    pub fn volumes(&self) -> Vec<Option<f64>> {
        self.products
            .iter()
            .map(|p| {
                *p.measured.get_or_init(|| {
                    if !p.is_part() || p.solids == 0 {
                        return None;
                    }
                    if let Some(m) = p
                        .derived
                        .get()
                        .and_then(|d| d.as_ref())
                        .and_then(|d| d.mass)
                    {
                        return Some(m.volume);
                    }
                    let bytes = p.brep.read().unwrap_or_else(|e| e.into_inner()).0.clone()?;
                    let v = Shape::from_brep_bin(&bytes).ok()?.volume().ok()?;
                    (v.is_finite() && v > 0.0).then_some(v)
                })
            })
            .collect()
    }

    /// Total volume of the placed parts (mm³), each counted per placement.
    pub fn placed_volume(&self, volumes: &[Option<f64>]) -> f64 {
        self.leaves
            .iter()
            .filter_map(|l| self.product_index(&l.product))
            .filter_map(|k| volumes.get(k).copied().flatten())
            .sum()
    }

    pub fn face_colors(&self, product: usize) -> &[(u32, Rgba)] {
        self.products
            .get(product)
            .map(|p| p.face_colors.as_slice())
            .unwrap_or(&[])
    }

    /// The analysis the import dialog shows (and the MCP `analyze` tool returns).
    pub fn analysis(&self, file_name: &str, size: usize) -> serde_json::Value {
        let parts: Vec<&ProductInfo> = self.products.iter().filter(|p| p.has_geometry()).collect();
        let used: std::collections::HashSet<&str> =
            self.leaves.iter().map(|l| l.product.as_str()).collect();
        let leaves: Vec<&LeafInfo> = self
            .leaves
            .iter()
            .filter(|l| {
                self.product_index(&l.product)
                    .is_some_and(|i| self.products[i].has_geometry())
            })
            .collect();
        let mut bb: Option<[[f64; 3]; 2]> = None;
        for l in &leaves {
            let Some(p) = self.product_index(&l.product).map(|i| &self.products[i]) else {
                continue;
            };
            let Some(b) = p.bbox else { continue };
            for corner in 0..8 {
                let c = [
                    b[corner & 1][0],
                    b[(corner >> 1) & 1][1],
                    b[(corner >> 2) & 1][2],
                ];
                let w = apply(&l.transform, c);
                let e = bb.get_or_insert([w, w]);
                for k in 0..3 {
                    e[0][k] = e[0][k].min(w[k]);
                    e[1][k] = e[1][k].max(w[k]);
                }
            }
        }
        let (solids, shells, faces) = self
            .products
            .iter()
            .filter(|p| p.is_part())
            .fold((0, 0, 0), |a, p| {
                (a.0 + p.solids, a.1 + p.shells, a.2 + p.faces)
            });
        serde_json::json!({
            "file_name": file_name,
            "size": size,
            "format": self.format,
            "unit": self.unit,
            "unit_mm": self.unit_mm,
            "healed": self.healed,
            "products": self.products,
            "instances": self.instances,
            "leaves": leaves,
            "summary": {
                "parts": parts.iter().filter(|p| used.contains(p.id.as_str())).count(),
                // What an assembly import places: one instance per solid of
                // each placed part (a part with five solids is five parts).
                "instances": leaves
                    .iter()
                    .filter_map(|l| self.product_index(&l.product))
                    .map(|k| self.products[k].solids as usize)
                    .sum::<usize>(),
                "placements": leaves.len(),
                "assemblies": self.products.iter().filter(|p| !p.is_part()).count(),
                "solids": solids,
                "shells": shells,
                "faces": faces,
                "bbox": bb,
            },
            "warnings": self.warnings,
        })
    }
}

fn apply(m: &[f64; 16], p: [f64; 3]) -> [f64; 3] {
    [
        m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
        m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
        m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
    ]
}

/// "SOLID", "Body1", "SOLID (2)", "": names that say nothing about the part.
fn generic(name: &str) -> bool {
    let n = name.trim().to_ascii_lowercase();
    if n.is_empty() || n.starts_with("=>") || n.starts_with("open cascade") {
        return true;
    }
    let base = n
        .trim_end_matches(|c: char| c.is_ascii_digit() || c == '(' || c == ')' || c == ' ')
        .trim();
    matches!(
        base,
        "solid" | "body" | "part" | "shell" | "compound" | "unnamed" | "noname"
    )
}

/// Drop the " v12" that Fusion appends to every component name.
fn tidy(name: &str) -> String {
    let t = name.trim();
    if let Some((head, tail)) = t.rsplit_once(" v") {
        if !head.is_empty() && !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit()) {
            return head.trim().to_string();
        }
    }
    t.to_string()
}

fn rgb(c: Option<Rgba>) -> Option<[f32; 3]> {
    c.map(|c| {
        let r = |x: f32| (x.clamp(0.0, 1.0) * 1000.0).round() / 1000.0;
        [r(c[0]), r(c[1]), r(c[2])]
    })
}

/// Display mesh of an imported part: coarser than a modelled part's
/// (`regen::to_json`), since an assembly shows hundreds of them at once (the
/// SO-101 arm: 1.9 M triangles at the modelling setting). Selection and mate
/// snapping use the exact faces, not this mesh. `to_json` asks for the same
/// values for an unchanged import, so the cached mesh is reused.
pub fn import_deflection(shape: &Shape) -> f64 {
    let diag = shape
        .bounding_box_fast()
        .ok()
        .flatten()
        .map(|x| {
            (0..3)
                .map(|i| (x.max[i] - x.min[i]).powi(2))
                .sum::<f64>()
                .sqrt()
        })
        .unwrap_or(100.0);
    (diag * 0.002).clamp(0.03, 0.5)
}
pub const IMPORT_ANGLE: f64 = 0.25;

fn build(tree: ProductTree, format: CadFormat, file_size: usize, file_name: &str) -> Parsed {
    let mut bytes = 0usize;
    let mut products: Vec<ProductInfo> = tree
        .products
        .iter()
        .map(|p| {
            let (brep, bbox, face_count) = match &p.shape {
                Some(s) => {
                    let b = s.to_brep_bin().ok().map(Arc::new);
                    bytes += b.as_ref().map(|b| b.len()).unwrap_or(0);
                    let bb = s.bounding_box().ok().flatten().map(|b| [b.min, b.max]);
                    (b, bb, s.count(gc_occt::TopoKind::Face) as u32)
                }
                None => (None, None, 0),
            };
            ProductInfo {
                id: p.id.clone(),
                name: p.name.clone(),
                display_name: tidy(&p.name),
                kind: if p.is_assembly { "assembly" } else { "part" },
                solids: p.solids,
                shells: p.shells,
                faces: p.free_faces,
                face_count,
                bbox,
                volume: None,
                color: rgb(p.color),
                instances: 0,
                brep: RwLock::new((brep, false)),
                face_colors: p.face_colors.clone(),
                derived: OnceLock::new(),
                measured: OnceLock::new(),
            }
        })
        .collect();
    // Generic part names take the enclosing component's name.
    for inst in &tree.instances {
        let prod = inst.product;
        if prod >= products.len() || !generic(&products[prod].name) {
            continue;
        }
        if let Some(parent) = inst.parent.filter(|&p| p < products.len()) {
            if !generic(&products[parent].name) {
                products[prod].display_name = tidy(&products[parent].name);
            }
        } else if !generic(&inst.name) {
            products[prod].display_name = tidy(&inst.name);
        }
    }
    // Still nameless (IGES has no product names): a file's only part takes the file's name.
    let stem = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .rsplit_once('.')
        .map(|(a, _)| a)
        .unwrap_or(file_name)
        .trim()
        .to_string();
    let lone = products
        .iter()
        .filter(|p| p.is_part() && p.brep.read().map(|b| b.0.is_some()).unwrap_or(false))
        .count()
        == 1;
    for p in products
        .iter_mut()
        .filter(|p| p.display_name.is_empty() || generic(&p.display_name))
    {
        p.display_name = if p.is_part() && lone && !stem.is_empty() {
            stem.clone()
        } else if p.is_part() {
            "Part".into()
        } else {
            "Assembly".into()
        };
    }
    // Instance paths: indices from the root.
    let mut paths: Vec<Option<String>> = vec![None; tree.instances.len()];
    let leaves = tree.leaves();
    let mut instances = Vec::new();
    {
        // Walk depth first so every path is known before its children.
        let mut children: Vec<Vec<usize>> = vec![Vec::new(); tree.products.len()];
        let mut stack: Vec<(usize, String, Option<String>)> = Vec::new();
        for (i, inst) in tree.instances.iter().enumerate() {
            match inst.parent {
                Some(p) if p < children.len() => children[p].push(i),
                Some(_) => {}
                None => stack.push((i, i.to_string(), None)),
            }
        }
        stack.reverse();
        let mut guard = 0usize;
        while let Some((i, path, parent)) = stack.pop() {
            guard += 1;
            if guard > 100_000 {
                break;
            }
            let inst = &tree.instances[i];
            if paths[i].is_none() {
                paths[i] = Some(path.clone());
            }
            instances.push(InstanceInfo {
                path: path.clone(),
                parent,
                product: tree.products[inst.product].id.clone(),
                name: inst.name.clone(),
                transform: inst.transform,
            });
            for &c in children[inst.product].iter().rev() {
                stack.push((c, format!("{path}/{c}"), Some(path.clone())));
            }
        }
    }
    let leaves: Vec<LeafInfo> = leaves
        .iter()
        .map(|l| LeafInfo {
            path: l
                .path
                .iter()
                .map(|i| i.to_string())
                .collect::<Vec<_>>()
                .join("/"),
            product: tree.products[l.product].id.clone(),
            transform: l.transform,
            color: rgb(l.color),
        })
        .collect();
    for l in &leaves {
        if let Some(p) = products.iter_mut().find(|p| p.id == l.product) {
            p.instances += 1;
        }
    }
    let mut warnings = tree.warnings.clone();
    let (_, shells, faces) = tree.totals();
    if shells + faces > 0 {
        warnings.push(format!(
            "{} could not be closed into solids and come in as surfaces",
            gc_core_plural(shells + faces, "shell or face", "shells or faces")
        ));
    }
    Parsed {
        format: match format {
            CadFormat::Step => "step",
            CadFormat::Iges => "iges",
            CadFormat::Stl => "stl",
        },
        unit: tree.unit.to_ascii_lowercase(),
        unit_mm: tree.unit_mm,
        healed: tree.healed,
        products,
        instances,
        leaves,
        warnings,
        file_size,
        bytes,
        disk_key: None,
        dirty: AtomicBool::new(false),
        saving: Mutex::new(()),
    }
}

fn gc_core_plural(n: u32, one: &str, other: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { other })
}

// ---------------------------------------------------------------- cache

type Key = (String, bool);

struct Cache {
    slots: HashMap<Key, Arc<Mutex<Option<Arc<Parsed>>>>>,
    order: VecDeque<Key>,
}

/// Total cached BRep bytes before the least recently used files are dropped.
/// `GC_IMPORT_CACHE_MEM_MB` overrides it (0 or unset = auto: 12% of RAM, 1024..4096 MiB).
const DEFAULT_CACHE_BYTES: usize = 1024 << 20;
const CACHE_FILES: usize = 256;
static MEM_BUDGET: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Configure the in-memory parsed-import cache limit (bytes).
pub fn set_mem_budget(bytes: usize) {
    MEM_BUDGET.store(bytes.max(16 << 20), Ordering::SeqCst);
}

fn auto_mem_budget() -> usize {
    let mb = std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("MemTotal:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse::<usize>().ok())
        })
        .map(|kb| ((kb / 1024) * 12 / 100).clamp(1024, 4096));
    mb.map(|m| m << 20).unwrap_or(DEFAULT_CACHE_BYTES)
}

fn mem_budget() -> usize {
    if let Ok(v) = std::env::var("GC_IMPORT_CACHE_MEM_MB") {
        if let Ok(mb) = v.trim().parse::<usize>() {
            if mb > 0 {
                return (mb << 20).max(16 << 20);
            }
        }
    }
    let set = MEM_BUDGET.load(Ordering::SeqCst);
    if set > 0 {
        return set;
    }
    static AUTO: OnceLock<usize> = OnceLock::new();
    *AUTO.get_or_init(auto_mem_budget)
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

fn slot(key: &Key) -> Arc<Mutex<Option<Arc<Parsed>>>> {
    let mut g = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let c = g.get_or_insert_with(|| Cache {
        slots: HashMap::new(),
        order: VecDeque::new(),
    });
    c.order.retain(|k| k != key);
    c.order.push_back(key.clone());
    c.slots.entry(key.clone()).or_default().clone()
}

fn evict() {
    let mut g = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let Some(c) = g.as_mut() else { return };
    loop {
        let total: usize = c
            .slots
            .values()
            .filter_map(|s| s.try_lock().ok().and_then(|g| g.as_ref().map(|p| p.bytes)))
            .sum();
        if (total <= mem_budget() && c.order.len() <= CACHE_FILES) || c.order.len() <= 1 {
            break;
        }
        if let Some(k) = c.order.pop_front() {
            c.slots.remove(&k);
        }
    }
}

/// Forget every cached parse (tests; memory pressure).
pub fn clear_cache() {
    *CACHE.lock().unwrap_or_else(|p| p.into_inner()) = None;
}

/// True when `(hash, heal)` is parsed already: no bytes needed.
pub fn is_cached(hash: &str, heal: bool) -> bool {
    let g = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    g.as_ref()
        .and_then(|c| c.slots.get(&(hash.to_string(), heal)))
        .is_some_and(|s| s.try_lock().map(|g| g.is_some()).unwrap_or(true))
}

/// Parse `bytes` (or reuse the cached parse) under `(hash, heal)`.
pub fn parse(
    hash: &str,
    heal: bool,
    file_name: &str,
    format: Option<CadFormat>,
    bytes: Option<&[u8]>,
) -> Result<Arc<Parsed>, ImportError> {
    let shown = if file_name.is_empty() {
        "the file".to_string()
    } else {
        file_name.to_string()
    };
    if bytes.is_none() && !permitted(hash) {
        return Err(ImportError::Missing(shown));
    }
    let key = (hash.to_string(), heal);
    let s = slot(&key);
    // One parse per file at a time: concurrent regenerations of the tabs of
    // one import wait for the first instead of parsing twenty times.
    let mut g = s.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(p) = g.as_ref() {
        return Ok(p.clone());
    }
    let on_disk = disk::enabled() && disk::file_name(&key).is_some();
    if on_disk {
        if let Some(parsed) = disk::load(&key) {
            let parsed = Arc::new(parsed);
            *g = Some(parsed.clone());
            drop(g);
            evict();
            return Ok(parsed);
        }
    }
    let owned;
    let data: &[u8] = match bytes {
        Some(b) => b,
        None => {
            owned = resolve(hash).ok_or_else(|| ImportError::Missing(shown.clone()))?;
            &owned
        }
    };
    let format = format
        .or_else(|| CadFormat::sniff(data))
        .or_else(|| CadFormat::from_name(file_name))
        .ok_or_else(|| ImportError::NotCad(shown.clone()))?;
    let tree = ProductTree::read(data, format, heal)
        .map_err(|e| ImportError::Unreadable(shown.clone(), e.to_string()))?;
    let mut parsed = build(tree, format, data.len(), file_name);
    if !parsed.products.iter().any(ProductInfo::has_geometry) {
        return Err(ImportError::Empty(shown));
    }
    if on_disk {
        disk::save(&key, &parsed);
        parsed.disk_key = Some(key.clone());
    }
    let parsed = Arc::new(parsed);
    *g = Some(parsed.clone());
    drop(g);
    evict();
    Ok(parsed)
}

thread_local! {
    static DEFER_PERSIST: Cell<usize> = const { Cell::new(0) };
}

/// Skip per-part disk cache rewrites while running `f`; pair with
/// [`flush_dirty`] after a multi-tab batch so large `.gcimp` files are
/// written once instead of once per part.
pub fn defer_persist<T>(f: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            DEFER_PERSIST.with(|d| d.set(d.get().saturating_sub(1)));
        }
    }
    DEFER_PERSIST.with(|d| d.set(d.get() + 1));
    let _reset = Reset;
    f()
}

/// Write every cached [`Parsed`] that still has unpersisted meshes or
/// derived face analyses to the disk cache.
pub fn flush_dirty() {
    let entries: Vec<Arc<Parsed>> = {
        let g = CACHE.lock().unwrap_or_else(|p| p.into_inner());
        let Some(c) = g.as_ref() else { return };
        c.slots
            .values()
            .filter_map(|s| s.try_lock().ok().and_then(|g| g.as_ref().cloned()))
            .filter(|p| p.disk_key.is_some() && p.dirty.load(Ordering::Acquire))
            .collect()
    };
    for p in entries {
        p.persist_now();
    }
}

fn collect_referenced<'a>(tabs: impl IntoIterator<Item = &'a gc_core::Tab>) -> Vec<(String, bool)> {
    let mut seen: HashSet<(String, bool)> = HashSet::new();
    let mut out = Vec::new();
    for t in tabs {
        let TabKind::PartStudio(ps) = &t.kind else {
            continue;
        };
        for f in ps
            .features
            .values()
            .filter(|f| (f.kind == "import" || f.kind == "mesh") && !f.suppressed)
        {
            let Some(ParamValue::Text(h)) = f.params.get("blob") else {
                continue;
            };
            if h.is_empty() {
                continue;
            }
            let heal = !matches!(f.params.get("heal"), Some(ParamValue::Bool(false)));
            let pair = (h.clone(), heal);
            if seen.insert(pair.clone()) {
                out.push(pair);
            }
        }
    }
    out
}

/// `(hash, heal)` of every import (and `mesh`) feature in every Component of
/// `doc`: the blobs a regeneration must be given.
pub fn referenced(doc: &Document) -> Vec<(String, bool)> {
    collect_referenced(doc.tabs.values())
}

/// `(hash, heal)` of import/mesh features in `tab_id` only.
pub fn referenced_in_tab(doc: &Document, tab_id: &str) -> Vec<(String, bool)> {
    collect_referenced(doc.tabs.get(tab_id))
}

/// `(hash, heal)` of import/mesh features across the named tabs.
pub fn referenced_in_tabs<'a>(
    doc: &'a Document,
    tab_ids: impl IntoIterator<Item = &'a str>,
) -> Vec<(String, bool)> {
    collect_referenced(tab_ids.into_iter().filter_map(|id| doc.tabs.get(id)))
}

/// The files `doc` (or just `tab` when no Derived feature reads others)
/// imports, with whether this regeneration can read each. An import's result
/// depends on it, so the regeneration cache (regen/cache.rs) keys on it.
pub fn availability(doc: &Document) -> Vec<(String, bool, bool)> {
    availability_for(doc, None)
}

pub fn availability_for(doc: &Document, tab: Option<&str>) -> Vec<(String, bool, bool)> {
    let refs = match tab {
        Some(t) => referenced_in_tab(doc, t),
        None => referenced(doc),
    };
    refs.into_iter()
        .map(|(h, heal)| {
            let ok = permitted(&h) && (resolve(&h).is_some() || is_cached(&h, heal));
            (h, heal, ok)
        })
        .collect()
}

/// Blob hashes `doc` (or just `tab`) needs whose parse is not cached.
pub fn uncached(doc: &Document) -> Vec<String> {
    uncached_pairs(&referenced(doc))
}

pub fn uncached_pairs(refs: &[(String, bool)]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut v = Vec::new();
    for (h, heal) in refs {
        if !is_cached(h, *heal) && seen.insert(h.clone()) {
            v.push(h.clone());
        }
    }
    v
}

/// Keep parses on disk in `dir` (created if missing), at most `max_bytes` in
/// all: the least recently used files go first. `None` turns it off.
pub fn set_disk_cache(dir: Option<PathBuf>, max_bytes: u64) -> std::io::Result<()> {
    let cfg = match dir {
        Some(dir) => {
            std::fs::create_dir_all(&dir)?;
            disk::sweep_temp(&dir);
            Some(Arc::new(disk::Config { dir, max_bytes }))
        }
        None => None,
    };
    *disk::CONFIG.write().unwrap_or_else(|p| p.into_inner()) = cfg;
    Ok(())
}

/// What the disk cache has done since the process started.
#[derive(Debug, Clone, Default, Serialize)]
pub struct DiskStats {
    /// Parses read back from disk instead of the file.
    pub loads: u64,
    /// Parses (or their new meshes) written.
    pub saves: u64,
    /// Writes or reads that failed; the parse was kept in memory regardless.
    pub errors: u64,
    pub last_error: Option<String>,
}

pub fn disk_stats() -> DiskStats {
    let mut s = disk::STATS
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone();
    s.loads = disk::LOADS.load(Ordering::Relaxed);
    s.saves = disk::SAVES.load(Ordering::Relaxed);
    s
}

mod disk {
    //! One file per `(hash, heal)`:
    //! `MAGIC, version u32, meta length u64, meta JSON, each product's BRep
    //! in product order, END`. Written to a temporary name and renamed, so a
    //! reader sees a whole file or none; END catches anything shorter.

    use super::*;
    use std::io::Write;

    /// Bump when reading a file, [`build`] or the BRep encoding change what a
    /// parse produces: files of another version are parsed again and replaced.
    const VERSION: u32 = 1;
    const MAGIC: &[u8; 8] = b"GCIMPORT";
    const END: &[u8; 8] = b"GCIMPEND";
    const EXT: &str = "gcimp";

    pub(super) struct Config {
        pub dir: PathBuf,
        pub max_bytes: u64,
    }

    pub(super) static CONFIG: RwLock<Option<Arc<Config>>> = RwLock::new(None);
    pub(super) static LOADS: AtomicU64 = AtomicU64::new(0);
    pub(super) static SAVES: AtomicU64 = AtomicU64::new(0);
    pub(super) static STATS: Mutex<DiskStats> = Mutex::new(DiskStats {
        loads: 0,
        saves: 0,
        errors: 0,
        last_error: None,
    });
    static TEMP: AtomicU64 = AtomicU64::new(0);

    /// A float as its bits. serde_json's default parser can be one unit in
    /// the last place off; a placement or face centroid read back must be
    /// exactly what a fresh parse gives, or a restart could move a body.
    #[derive(Serialize, Deserialize, Clone, Copy)]
    #[serde(transparent)]
    struct F(u64);
    #[derive(Serialize, Deserialize, Clone, Copy)]
    #[serde(transparent)]
    struct G(u32);

    impl From<f64> for F {
        fn from(x: f64) -> F {
            F(x.to_bits())
        }
    }
    impl From<F> for f64 {
        fn from(x: F) -> f64 {
            f64::from_bits(x.0)
        }
    }
    impl From<f32> for G {
        fn from(x: f32) -> G {
            G(x.to_bits())
        }
    }
    impl From<G> for f32 {
        fn from(x: G) -> f32 {
            f32::from_bits(x.0)
        }
    }

    fn fs<const N: usize, A: Copy, B: From<A>>(a: [A; N]) -> [B; N] {
        a.map(B::from)
    }

    #[derive(Serialize, Deserialize)]
    struct Meta {
        hash: String,
        heal: bool,
        format: String,
        unit: String,
        unit_mm: F,
        healed: bool,
        file_size: usize,
        warnings: Vec<String>,
        instances: Vec<Instance>,
        leaves: Vec<Leaf>,
        products: Vec<ProductMeta>,
    }

    #[derive(Serialize, Deserialize)]
    struct Instance {
        path: String,
        parent: Option<String>,
        product: String,
        name: String,
        transform: [F; 16],
    }

    #[derive(Serialize, Deserialize)]
    struct Leaf {
        path: String,
        product: String,
        transform: [F; 16],
        color: Option<[G; 3]>,
    }

    #[derive(Serialize, Deserialize)]
    struct ProductMeta {
        id: String,
        name: String,
        display_name: String,
        assembly: bool,
        solids: u32,
        shells: u32,
        faces: u32,
        face_count: u32,
        bbox: Option<[[F; 3]; 2]>,
        color: Option<[G; 3]>,
        instances: usize,
        face_colors: Vec<(u32, [G; 4])>,
        /// Length of its BRep in the data that follows the meta.
        brep: Option<u64>,
        meshed: bool,
        /// Volume, once measured (`measured` says whether it was).
        measured: bool,
        volume: Option<F>,
        /// Face analysis and mass, once made (`analysed` says whether it was;
        /// `None` after it is a part that has none).
        analysed: bool,
        derived: Option<SavedDerived>,
    }

    #[derive(Serialize, Deserialize)]
    struct SavedDerived {
        faces: Vec<SavedFace>,
        /// Volume, area, centre of mass (3) and inertia (9).
        mass: Option<[F; 14]>,
    }

    #[derive(Serialize, Deserialize)]
    struct SavedFace {
        index: u32,
        surface: u8,
        area: F,
        centroid: [F; 3],
        normal: Option<[F; 3]>,
        axis: Option<[[F; 3]; 2]>,
        radius: Option<F>,
        minor_radius: Option<F>,
        semi_angle: Option<F>,
        bbox: [[F; 3]; 2],
        reversed: bool,
    }

    fn surface_code(s: gc_occt::SurfaceType) -> u8 {
        use gc_occt::SurfaceType::*;
        match s {
            Plane => 0,
            Cylinder => 1,
            Cone => 2,
            Sphere => 3,
            Torus => 4,
            BSpline => 5,
            SurfaceOfRevolution => 6,
            SurfaceOfExtrusion => 7,
            Offset => 8,
            Other => 9,
        }
    }

    fn surface_of(c: u8) -> gc_occt::SurfaceType {
        use gc_occt::SurfaceType::*;
        [
            Plane,
            Cylinder,
            Cone,
            Sphere,
            Torus,
            BSpline,
            SurfaceOfRevolution,
            SurfaceOfExtrusion,
            Offset,
        ]
        .get(c as usize)
        .copied()
        .unwrap_or(Other)
    }

    fn save_derived(d: &Derived) -> SavedDerived {
        SavedDerived {
            faces: d
                .faces
                .iter()
                .map(|f| SavedFace {
                    index: f.index,
                    surface: surface_code(f.surface),
                    area: f.area.into(),
                    centroid: fs(f.centroid),
                    normal: f.normal.map(fs),
                    axis: f.axis.map(|a| [fs(a.origin), fs(a.dir)]),
                    radius: f.radius.map(F::from),
                    minor_radius: f.minor_radius.map(F::from),
                    semi_angle: f.semi_angle.map(F::from),
                    bbox: [fs(f.bbox.min), fs(f.bbox.max)],
                    reversed: f.reversed,
                })
                .collect(),
            mass: d.mass.map(|m| {
                let mut a = [F(0); 14];
                a[0] = m.volume.into();
                a[1] = m.area.into();
                a[2..5].copy_from_slice(&fs::<3, f64, F>(m.center_of_mass));
                a[5..].copy_from_slice(&fs::<9, f64, F>(m.inertia));
                a
            }),
        }
    }

    fn load_derived(d: SavedDerived) -> Derived {
        Derived {
            faces: d
                .faces
                .into_iter()
                .map(|f| gc_occt::FaceDescriptor {
                    index: f.index,
                    surface: surface_of(f.surface),
                    area: f.area.into(),
                    centroid: fs(f.centroid),
                    normal: f.normal.map(fs),
                    axis: f.axis.map(|[o, d]| gc_occt::Axis {
                        origin: fs(o),
                        dir: fs(d),
                    }),
                    radius: f.radius.map(f64::from),
                    minor_radius: f.minor_radius.map(f64::from),
                    semi_angle: f.semi_angle.map(f64::from),
                    bbox: gc_occt::BBox {
                        min: fs(f.bbox[0]),
                        max: fs(f.bbox[1]),
                    },
                    reversed: f.reversed,
                })
                .collect(),
            mass: d.mass.map(|a| {
                let a: [f64; 14] = fs(a);
                gc_occt::MassProperties {
                    volume: a[0],
                    area: a[1],
                    center_of_mass: [a[2], a[3], a[4]],
                    inertia: a[5..].try_into().unwrap_or([0.0; 9]),
                }
            }),
        }
    }

    fn config() -> Option<Arc<Config>> {
        CONFIG.read().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub(super) fn enabled() -> bool {
        config().is_some()
    }

    /// The file for `key`, or None for a hash that is not a plain name (blob
    /// hashes are hex; anything else never becomes a path).
    pub(super) fn file_name(key: &Key) -> Option<String> {
        let (hash, heal) = key;
        let plain = !hash.is_empty()
            && hash.len() <= 128
            && hash
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        plain.then(|| format!("{hash}.{}.{EXT}", if *heal { "heal" } else { "raw" }))
    }

    fn failed(what: &str, path: &Path, e: impl std::fmt::Display) {
        let msg = format!("import cache: {what} {}: {e}", path.display());
        eprintln!("{msg}");
        let mut s = STATS.lock().unwrap_or_else(|p| p.into_inner());
        s.errors += 1;
        s.last_error = Some(msg);
    }

    pub(super) fn save(key: &Key, parsed: &Parsed) {
        let (Some(cfg), Some(name)) = (config(), file_name(key)) else {
            return;
        };
        let path = cfg.dir.join(&name);
        let tmp = cfg.dir.join(format!(
            ".tmp-{}-{}.{EXT}",
            std::process::id(),
            TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        match write(&tmp, key, parsed).and_then(|_| std::fs::rename(&tmp, &path)) {
            Ok(()) => {
                SAVES.fetch_add(1, Ordering::Relaxed);
                prune(&cfg, &path);
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                failed("could not write", &path, e);
            }
        }
    }

    fn write(tmp: &Path, key: &Key, p: &Parsed) -> std::io::Result<()> {
        // Snapshot each BRep once: a part meshed while this runs is written next time.
        let breps: Vec<(Option<Arc<Vec<u8>>>, bool)> = p
            .products
            .iter()
            .map(|x| x.brep.read().unwrap_or_else(|e| e.into_inner()).clone())
            .collect();
        let meta = Meta {
            hash: key.0.clone(),
            heal: key.1,
            format: p.format.to_string(),
            unit: p.unit.clone(),
            unit_mm: p.unit_mm.into(),
            healed: p.healed,
            file_size: p.file_size,
            warnings: p.warnings.clone(),
            instances: p
                .instances
                .iter()
                .map(|i| Instance {
                    path: i.path.clone(),
                    parent: i.parent.clone(),
                    product: i.product.clone(),
                    name: i.name.clone(),
                    transform: fs(i.transform),
                })
                .collect(),
            leaves: p
                .leaves
                .iter()
                .map(|l| Leaf {
                    path: l.path.clone(),
                    product: l.product.clone(),
                    transform: fs(l.transform),
                    color: l.color.map(fs),
                })
                .collect(),
            products: p
                .products
                .iter()
                .zip(&breps)
                .map(|(x, (b, meshed))| ProductMeta {
                    id: x.id.clone(),
                    name: x.name.clone(),
                    display_name: x.display_name.clone(),
                    assembly: !x.is_part(),
                    solids: x.solids,
                    shells: x.shells,
                    faces: x.faces,
                    face_count: x.face_count,
                    bbox: x.bbox.map(|[a, b]| [fs(a), fs(b)]),
                    color: x.color.map(fs),
                    instances: x.instances,
                    face_colors: x.face_colors.iter().map(|(i, c)| (*i, fs(*c))).collect(),
                    brep: b.as_ref().map(|b| b.len() as u64),
                    meshed: *meshed,
                    measured: x.measured.get().is_some(),
                    volume: x.measured.get().copied().flatten().map(F::from),
                    analysed: x.derived.get().is_some(),
                    derived: x.derived.get().and_then(|d| d.as_deref()).map(save_derived),
                })
                .collect(),
        };
        let meta = serde_json::to_vec(&meta).map_err(std::io::Error::other)?;
        let file = std::fs::File::create(tmp)?;
        let mut w = std::io::BufWriter::with_capacity(1 << 20, file);
        w.write_all(MAGIC)?;
        w.write_all(&VERSION.to_le_bytes())?;
        w.write_all(&(meta.len() as u64).to_le_bytes())?;
        w.write_all(&meta)?;
        for b in breps.iter().filter_map(|(b, _)| b.as_ref()) {
            w.write_all(b)?;
        }
        w.write_all(END)?;
        // On disk before the rename makes it visible: a crash leaves the old file or none.
        w.into_inner().map_err(|e| e.into_error())?.sync_all()
    }

    /// The parse stored for `key`; None (and the file removed) when it is
    /// missing, of another version, or damaged.
    pub(super) fn load(key: &Key) -> Option<Parsed> {
        let cfg = config()?;
        let path = cfg.dir.join(file_name(key)?);
        let data = match std::fs::read(&path) {
            Ok(d) => d,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
            Err(e) => {
                failed("could not read", &path, e);
                return None;
            }
        };
        match decode(&data, key) {
            Ok(mut p) => {
                p.disk_key = Some(key.clone());
                LOADS.fetch_add(1, Ordering::Relaxed);
                // Recently used: pruning removes the oldest files first.
                if let Ok(f) = std::fs::File::options().write(true).open(&path) {
                    let _ = f.set_modified(std::time::SystemTime::now());
                }
                Some(p)
            }
            Err(e) => {
                // Another version is expected after an upgrade; anything else is worth a line.
                if e != "version" {
                    failed("ignored", &path, e);
                }
                let _ = std::fs::remove_file(&path);
                None
            }
        }
    }

    fn decode(data: &[u8], key: &Key) -> Result<Parsed, String> {
        let take = |at: usize, n: usize| data.get(at..at.checked_add(n)?);
        if take(0, 8) != Some(MAGIC.as_slice()) {
            return Err("not an import cache file".into());
        }
        let version = take(8, 4).ok_or("truncated")?;
        if u32::from_le_bytes(version.try_into().map_err(|_| "truncated")?) != VERSION {
            return Err("version".into());
        }
        if data.len() < 28 || &data[data.len() - 8..] != END.as_slice() {
            return Err("truncated".into());
        }
        let len = take(12, 8).ok_or("truncated")?;
        let len = u64::from_le_bytes(len.try_into().map_err(|_| "truncated")?) as usize;
        let meta: Meta = serde_json::from_slice(take(20, len).ok_or("truncated")?)
            .map_err(|e| format!("meta: {e}"))?;
        if meta.hash != key.0 || meta.heal != key.1 {
            return Err("written for another file".into());
        }
        let mut at = 20 + len;
        let mut bytes = 0usize;
        let mut products = Vec::with_capacity(meta.products.len());
        for m in meta.products {
            let brep = match m.brep {
                Some(n) => {
                    let n = usize::try_from(n).map_err(|_| "truncated")?;
                    let b = take(at, n).ok_or("truncated")?.to_vec();
                    at += n;
                    bytes += n;
                    Some(Arc::new(b))
                }
                None => None,
            };
            let measured = OnceLock::new();
            if m.measured {
                let _ = measured.set(m.volume.map(f64::from));
            }
            let derived = OnceLock::new();
            if m.analysed {
                let _ = derived.set(m.derived.map(|d| Arc::new(load_derived(d))));
            }
            products.push(ProductInfo {
                id: m.id,
                name: m.name,
                display_name: m.display_name,
                kind: if m.assembly { "assembly" } else { "part" },
                solids: m.solids,
                shells: m.shells,
                faces: m.faces,
                face_count: m.face_count,
                bbox: m.bbox.map(|[a, b]| [fs(a), fs(b)]),
                volume: None,
                color: m.color.map(fs),
                instances: m.instances,
                brep: RwLock::new((brep, m.meshed)),
                face_colors: m.face_colors.into_iter().map(|(i, c)| (i, fs(c))).collect(),
                derived,
                measured,
            });
        }
        if at + 8 != data.len() {
            return Err("sizes do not add up".into());
        }
        Ok(Parsed {
            format: match meta.format.as_str() {
                "iges" => "iges",
                "stl" => "stl",
                _ => "step",
            },
            unit: meta.unit,
            unit_mm: meta.unit_mm.into(),
            healed: meta.healed,
            products,
            instances: meta
                .instances
                .into_iter()
                .map(|i| InstanceInfo {
                    path: i.path,
                    parent: i.parent,
                    product: i.product,
                    name: i.name,
                    transform: fs(i.transform),
                })
                .collect(),
            leaves: meta
                .leaves
                .into_iter()
                .map(|l| LeafInfo {
                    path: l.path,
                    product: l.product,
                    transform: fs(l.transform),
                    color: l.color.map(fs),
                })
                .collect(),
            warnings: meta.warnings,
            file_size: meta.file_size,
            bytes,
            disk_key: None,
            dirty: AtomicBool::new(false),
            saving: Mutex::new(()),
        })
    }

    /// Remove the least recently used files until the rest fit, never `keep`.
    fn prune(cfg: &Config, keep: &Path) {
        let Ok(dir) = std::fs::read_dir(&cfg.dir) else {
            return;
        };
        let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = dir
            .filter_map(|e| e.ok())
            .filter(|e| {
                let n = e.file_name();
                let n = n.to_string_lossy();
                !n.starts_with('.') && n.ends_with(EXT)
            })
            .filter_map(|e| {
                let m = e.metadata().ok()?;
                Some((m.modified().ok()?, m.len(), e.path()))
            })
            .collect();
        let mut total: u64 = files.iter().map(|f| f.1).sum();
        files.sort_by_key(|f| f.0);
        for (_, len, path) in files {
            if total <= cfg.max_bytes {
                break;
            }
            if path != keep && std::fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(len);
            }
        }
    }

    /// Temporary files a crash left behind. Only old ones: another server
    /// sharing the directory may be writing the young ones.
    pub(super) fn sweep_temp(dir: &Path) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        let hour = std::time::Duration::from_secs(3600);
        for e in rd.filter_map(|e| e.ok()) {
            let old = e
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t.elapsed().is_ok_and(|a| a > hour));
            if old && e.file_name().to_string_lossy().starts_with(".tmp-") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(generic("SOLID"));
        assert!(generic("SOLID (3)"));
        assert!(generic("Body1"));
        assert!(generic(""));
        assert!(!generic("Base_SO101 v2"));
        assert_eq!(tidy("Base_SO101 v12"), "Base_SO101");
        assert_eq!(tidy("Bracket"), "Bracket");
        assert_eq!(tidy("M3 v"), "M3 v");
    }
}
