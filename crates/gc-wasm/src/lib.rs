//! Browser bindings: OpenSCAD evaluation, sketch solving and expressions,
//! all running locally so interaction never waits on the network.
//!
//! Geometry crosses the boundary as flat typed arrays (no per-vertex JS
//! objects): the CSG tree is JSON whose mesh/polygon leaves point into one
//! `Float64Array` (coordinates) and one `Uint32Array` (triangle indices).

use gc_scad::csg::Node;
use serde::Serialize;
use serde_json::{json, Value as Json};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {}

/// Result of `scad_evaluate`.
#[wasm_bindgen(getter_with_clone)]
pub struct ScadResult {
    /// JSON: `{ root, echoes, diagnostics, params, ok, stats }`.
    pub json: String,
    pub floats: Vec<f64>,
    pub indices: Vec<u32>,
}

struct Packer {
    floats: Vec<f64>,
    indices: Vec<u32>,
}

impl Packer {
    fn node(&mut self, n: &Node) -> Json {
        let kids = |p: &mut Packer, c: &[Node]| Json::Array(c.iter().map(|k| p.node(k)).collect());
        match n {
            Node::Empty => json!({"type": "empty"}),
            Node::Mesh {
                vertices,
                triangles,
                prim,
            } => {
                let v0 = self.floats.len();
                for v in vertices {
                    self.floats.extend_from_slice(v);
                }
                let t0 = self.indices.len();
                for t in triangles {
                    self.indices.extend_from_slice(t);
                }
                json!({"type": "mesh", "v": [v0, vertices.len() * 3], "t": [t0, triangles.len() * 3], "prim": prim})
            }
            Node::Polygon { contours } => {
                let spans: Vec<[usize; 2]> = contours
                    .iter()
                    .map(|c| {
                        let s = self.floats.len();
                        for p in c {
                            self.floats.extend_from_slice(p);
                        }
                        [s, c.len() * 2]
                    })
                    .collect();
                json!({"type": "polygon", "contours": spans})
            }
            other => {
                // Serialise the node's own fields, replacing `children` with packed children.
                let mut obj = serde_json::to_value(StripChildren(other)).unwrap_or(json!({}));
                obj["children"] = kids(self, other.children());
                obj
            }
        }
    }
}

/// Serialises a node without its children (they are packed separately).
struct StripChildren<'a>(&'a Node);

impl Serialize for StripChildren<'_> {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut v = serde_json::to_value(self.0).map_err(serde::ser::Error::custom)?;
        if let Some(o) = v.as_object_mut() {
            o.remove("children");
        }
        v.serialize(s)
    }
}

/// Evaluate OpenSCAD source. `options_json`: `{ "preview": bool, "overrides": {...}, "libraries": {...} }`.
#[wasm_bindgen]
pub fn scad_evaluate(src: &str, options_json: &str) -> ScadResult {
    let opts_v: Json = serde_json::from_str(options_json).unwrap_or(json!({}));
    let mut opts = gc_scad::Options {
        preview: opts_v["preview"].as_bool().unwrap_or(true),
        ..Default::default()
    };
    if let Some(o) = opts_v["overrides"].as_object() {
        opts.overrides = o.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    }
    if let Some(o) = opts_v["libraries"].as_object() {
        opts.libraries = o
            .iter()
            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
            .collect();
    }
    let out = gc_scad::evaluate(src, &opts);
    let mut p = Packer {
        floats: Vec::new(),
        indices: Vec::new(),
    };
    let root = p.node(&out.root);
    let json = json!({
        "root": root,
        "echoes": out.echoes,
        "diagnostics": out.diagnostics,
        "params": out.params,
        "ok": out.ok,
        "stats": { "nodes": out.root.count() },
    })
    .to_string();
    ScadResult {
        json,
        floats: p.floats,
        indices: p.indices,
    }
}

/// Solve a sketch (JSON `gc_sketch::Sketch`) → JSON `SolveResult` or `{ "error": ... }`.
#[wasm_bindgen]
pub fn sketch_solve(sketch_json: &str) -> String {
    match serde_json::from_str::<gc_sketch::Sketch>(sketch_json) {
        Ok(s) => match gc_sketch::solve(&s, Default::default()) {
            Ok(r) => serde_json::to_string(&r).unwrap_or_default(),
            Err(e) => json!({ "error": e.to_string() }).to_string(),
        },
        Err(e) => json!({ "error": e.to_string() }).to_string(),
    }
}

/// Drag a sketch point; `analyse` = compute DOF (use on mouse release).
#[wasm_bindgen]
pub fn sketch_drag(sketch_json: &str, point: &str, x: f64, y: f64, analyse: bool) -> String {
    match serde_json::from_str::<gc_sketch::Sketch>(sketch_json) {
        Ok(s) => match gc_sketch::drag(&s, point, x, y, analyse) {
            Ok(r) => serde_json::to_string(&r).unwrap_or_default(),
            Err(e) => json!({ "error": e.to_string() }).to_string(),
        },
        Err(e) => json!({ "error": e.to_string() }).to_string(),
    }
}

/// Evaluate a unit-aware expression with variables `{name: expr}`.
/// Returns `{ "value": mm|deg|scalar, "dim": ..., "variables": {...} }` or `{ "error": ... }`.
#[wasm_bindgen]
pub fn expr_evaluate(expr: &str, variables_json: &str) -> String {
    use gc_core::expr;
    let defs: std::collections::BTreeMap<String, String> =
        serde_json::from_str(variables_json).unwrap_or_default();
    let vals = expr::eval_variables(&defs);
    let scope: std::collections::BTreeMap<String, gc_core::units::Quantity> = vals
        .iter()
        .filter_map(|(k, v)| v.as_ref().ok().map(|q| (k.clone(), *q)))
        .collect();
    let var_report: serde_json::Map<String, Json> = vals
        .iter()
        .map(|(k, v)| {
            (
                k.clone(),
                match v {
                    Ok(q) => json!({ "value": q.value, "dim": q.dim.to_string() }),
                    Err(e) => json!({ "error": e.to_string() }),
                },
            )
        })
        .collect();
    match expr::parse(expr).and_then(|e| expr::eval(&e, &scope)) {
        Ok(q) => json!({ "value": q.value, "dim": q.dim.to_string(), "variables": var_report })
            .to_string(),
        Err(e) => json!({ "error": e.to_string(), "variables": var_report }).to_string(),
    }
}

/// Closed regions of a sketch (profiles for extrude/revolve) as JSON.
#[wasm_bindgen]
pub fn sketch_regions(sketch_json: &str, construction_json: &str) -> String {
    let construction: Vec<String> = serde_json::from_str(construction_json).unwrap_or_default();
    match serde_json::from_str::<gc_sketch::Sketch>(sketch_json) {
        Ok(s) => serde_json::to_string(&gc_sketch::regions::regions(&s, &construction))
            .unwrap_or_default(),
        Err(e) => json!({ "error": e.to_string() }).to_string(),
    }
}

/// `sketch_regions` of a sketch on a face, with the face's edges (`sketch_bounds` of the
/// rebuild, as a sketch's points and entities) bounding its regions as on the server.
#[wasm_bindgen]
pub fn sketch_regions_within(
    sketch_json: &str,
    construction_json: &str,
    bounds_json: &str,
) -> String {
    let construction: Vec<String> = serde_json::from_str(construction_json).unwrap_or_default();
    let bounds: Option<gc_sketch::Sketch> = serde_json::from_str(bounds_json).ok();
    match serde_json::from_str::<gc_sketch::Sketch>(sketch_json) {
        Ok(s) => serde_json::to_string(&gc_sketch::regions::regions_within(
            &s,
            &construction,
            bounds.as_ref(),
        ))
        .unwrap_or_default(),
        Err(e) => json!({ "error": e.to_string() }).to_string(),
    }
}

/// The Component feature catalogue (drives dialogs and docs).
#[wasm_bindgen]
pub fn feature_catalog() -> String {
    serde_json::to_string(&gc_core::features::catalog()).unwrap_or_default()
}

// R8-A: `hole_standards` moved to gc-wasm-drawing (loaded lazily) with the
// rest of the standards tables.

/// Apply an op to a document (optimistic local editing).
/// Returns `{ "doc": Document, "inverse": Op }` or `{ "error": ... }`.
#[wasm_bindgen]
pub fn doc_apply(doc_json: &str, op_json: &str) -> String {
    let doc: Result<gc_core::Document, _> = serde_json::from_str(doc_json);
    let op: Result<gc_core::Op, _> = serde_json::from_str(op_json);
    match (doc, op) {
        (Ok(mut d), Ok(o)) => match gc_core::apply(&mut d, &o) {
            Ok(inv) => json!({ "doc": d, "inverse": inv }).to_string(),
            Err(e) => json!({ "error": e.to_string() }).to_string(),
        },
        (Err(e), _) | (_, Err(e)) => json!({ "error": e.to_string() }).to_string(),
    }
}

/// Generate a fractional order key between two keys (either may be empty = open end).
#[wasm_bindgen]
pub fn order_key_between(a: &str, b: &str) -> String {
    let a = (!a.is_empty()).then_some(a);
    let b = (!b.is_empty()).then_some(b);
    gc_core::order::key_between(a, b)
}

/// Register a font for OpenSCAD `text()` (e.g. name "Liberation Sans").
#[wasm_bindgen]
pub fn scad_register_font(name: &str, bytes: &[u8]) {
    gc_scad::text::register_font(name, bytes.to_vec());
}

/// True when at least one font is registered.
#[wasm_bindgen]
pub fn scad_has_fonts() -> bool {
    gc_scad::text::has_fonts()
}

/// Register a file for OpenSCAD `import()` / `surface()` (STL, OFF, .dat).
#[wasm_bindgen]
pub fn scad_register_file(name: &str, bytes: &[u8]) {
    gc_scad::files::register_file(name, bytes.to_vec());
}

// ---------------------------------------------------------------- assemblies

fn error_json(e: impl std::fmt::Display) -> String {
    json!({ "error": e.to_string() }).to_string()
}

fn to_json_string<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_else(error_json)
}

/// Solve an assembly (JSON `gc_assembly::Assembly`) → JSON `SolveResult` or `{ "error": ... }`.
#[wasm_bindgen]
pub fn assembly_solve(assembly_json: &str) -> String {
    match serde_json::from_str::<gc_assembly::Assembly>(assembly_json) {
        Ok(a) => to_json_string(&gc_assembly::solve(&a)),
        Err(e) => error_json(e),
    }
}

/// Drag an instance. `target_json` is a 16-number row-major transform, or
/// `{ "grab": [x,y,z] (instance coords), "target": [x,y,z] }`, or a tagged
/// `gc_assembly::DragTarget`. `analyse` = compute DOF (use on mouse release).
#[wasm_bindgen]
pub fn assembly_drag(
    assembly_json: &str,
    instance: &str,
    target_json: &str,
    analyse: bool,
) -> String {
    let asm = match serde_json::from_str::<gc_assembly::Assembly>(assembly_json) {
        Ok(a) => a,
        Err(e) => return error_json(e),
    };
    let v: Json = match serde_json::from_str(target_json) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };
    let target = if v.is_array() {
        serde_json::from_value::<gc_assembly::Transform>(v)
            .map(|transform| gc_assembly::DragTarget::Transform { transform })
    } else if v.get("type").is_some() {
        serde_json::from_value::<gc_assembly::DragTarget>(v)
    } else {
        serde_json::from_value::<[f64; 3]>(v["grab"].clone()).and_then(|grab| {
            serde_json::from_value::<[f64; 3]>(v["target"].clone())
                .map(|target| gc_assembly::DragTarget::Point { grab, target })
        })
    };
    match target {
        Ok(t) => match gc_assembly::drag(&asm, instance, &t, analyse) {
            Ok(r) => to_json_string(&r),
            Err(e) => error_json(e),
        },
        Err(e) => error_json(e),
    }
}

/// Drive a mate's primary DOF to `value` (deg or mm) and propagate through relations.
#[wasm_bindgen]
pub fn assembly_animate(assembly_json: &str, mate: &str, value: f64) -> String {
    match serde_json::from_str::<gc_assembly::Assembly>(assembly_json) {
        Ok(a) => match gc_assembly::animate_mate(&a, mate, value) {
            Ok(r) => to_json_string(&r),
            Err(e) => error_json(e),
        },
        Err(e) => error_json(e),
    }
}

/// Like `assembly_animate` for a specific DOF (`"tx"`, `"ty"`, `"tz"`, `"rz"`).
#[wasm_bindgen]
pub fn assembly_animate_dof(assembly_json: &str, mate: &str, dof: &str, value: f64) -> String {
    let dof = match serde_json::from_value::<gc_assembly::Dof>(json!(dof)) {
        Ok(d) => d,
        Err(e) => return error_json(e),
    };
    match serde_json::from_str::<gc_assembly::Assembly>(assembly_json) {
        Ok(a) => {
            match gc_assembly::animate_mate_dof(&a, mate, Some(dof), value, &Default::default()) {
                Ok(r) => to_json_string(&r),
                Err(e) => error_json(e),
            }
        }
        Err(e) => error_json(e),
    }
}

#[derive(serde::Deserialize)]
struct Drive {
    mate: String,
    #[serde(default)]
    dof: Option<gc_assembly::Dof>,
    value: f64,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum DriveRequest {
    List(Vec<Drive>),
    WithOptions {
        drives: Vec<Drive>,
        #[serde(default)]
        analyse: bool,
    },
}

/// Drive several mates at once (joint sliders, named poses) in one solve:
/// `drives_json` = `[{ "mate": "m1", "dof": "rz" (optional), "value": 30 }]`
/// (deg or mm; limits clamp), or `{ "drives": [...], "analyse": true }`.
/// Without `analyse` (the per-frame case) the DOF fields come back empty.
#[wasm_bindgen]
pub fn assembly_drive(assembly_json: &str, drives_json: &str) -> String {
    let (drives, analyse) = match serde_json::from_str(drives_json) {
        Ok(DriveRequest::List(d)) => (d, false),
        Ok(DriveRequest::WithOptions { drives, analyse }) => (drives, analyse),
        Err(e) => return error_json(e),
    };
    let drives: Vec<(String, Option<gc_assembly::Dof>, f64)> = drives
        .into_iter()
        .map(|d| (d.mate, d.dof, d.value))
        .collect();
    let opts = gc_assembly::SolveOptions {
        analyse,
        ..Default::default()
    };
    match serde_json::from_str::<gc_assembly::Assembly>(assembly_json) {
        Ok(a) => match gc_assembly::animate_mates(&a, &drives, &opts) {
            Ok(r) => to_json_string(&r),
            Err(e) => error_json(e),
        },
        Err(e) => error_json(e),
    }
}

/// Exploded transforms `{ instance id: [16] }` at `t` ∈ [0, explode_steps.len()].
#[wasm_bindgen]
pub fn assembly_explode(assembly_json: &str, t: f64) -> String {
    match serde_json::from_str::<gc_assembly::Assembly>(assembly_json) {
        Ok(a) => to_json_string(&gc_assembly::exploded_transforms(&a, t)),
        Err(e) => error_json(e),
    }
}

// Interference is opt-in (feature `interference`): parry adds ~380 KiB of
// code, and with the wasm name section kept the default build would exceed
// the 2 MiB budget. Enable it once the build strips names
// (`wasm-bindgen --remove-name-section`), see crates/gc-assembly/README.md.
#[cfg(feature = "interference")]
#[derive(serde::Deserialize)]
struct MeshSpan {
    id: String,
    /// [start, length] into `positions` (floats).
    positions: [usize; 2],
    /// [start, length] into `indices`.
    indices: [usize; 2],
    transform: gc_assembly::Transform,
}

#[cfg(feature = "interference")]
#[derive(serde::Deserialize)]
struct InterferenceRequest {
    meshes: Vec<MeshSpan>,
    #[serde(default)]
    options: Option<gc_assembly::interference::InterferenceOptions>,
    /// Pairs `[a, b]` for which to report clearance (minimum distance).
    #[serde(default)]
    clearance: Vec<[String; 2]>,
}

/// Clash detection. Geometry arrives as two flat typed arrays; `request_json`:
/// `{ meshes: [{ id, positions: [start, len], indices: [start, len], transform: [16] }],
///    options?: { resolution, tolerance }, clearance?: [[a, b], ...] }`
/// → `{ clashes: [Clash], clearance: [{ a, b, distance, point_a, point_b }] }`.
#[cfg(feature = "interference")]
#[wasm_bindgen]
pub fn assembly_interference(request_json: &str, positions: &[f64], indices: &[u32]) -> String {
    use gc_assembly::interference::{CollisionSet, MeshInstance};
    let req: InterferenceRequest = match serde_json::from_str(request_json) {
        Ok(r) => r,
        Err(e) => return error_json(e),
    };
    let slice = |s: [usize; 2], len: usize| s[0].min(len)..(s[0] + s[1]).min(len);
    let meshes: Vec<MeshInstance> = req
        .meshes
        .iter()
        .map(|m| MeshInstance {
            id: &m.id,
            positions: &positions[slice(m.positions, positions.len())],
            indices: &indices[slice(m.indices, indices.len())],
            transform: m.transform,
        })
        .collect();
    let set = CollisionSet::new(&meshes);
    let clashes = set.clashes(&req.options.unwrap_or_default());
    let clearance: Vec<Json> = req
        .clearance
        .iter()
        .filter_map(|[a, b]| {
            set.min_distance(a, b).map(|c| {
                json!({ "a": a, "b": b, "distance": c.distance, "point_a": c.point_a, "point_b": c.point_b })
            })
        })
        .collect();
    json!({ "clashes": clashes, "clearance": clearance }).to_string()
}

// ---------------------------------------------------------------- BOM

/// Generate a BOM: `input_json` = `gc_bom::BomInput`, `options_json` =
/// `gc_bom::BomOptions` (`""`/`{}` for defaults) → JSON `Bom` or `{ "error": ... }`.
#[wasm_bindgen]
pub fn bom_generate(input_json: &str, options_json: &str) -> String {
    let input = match serde_json::from_str::<gc_bom::BomInput>(input_json) {
        Ok(i) => i,
        Err(e) => return error_json(e),
    };
    let opts = if options_json.trim().is_empty() {
        gc_bom::BomOptions::default()
    } else {
        match serde_json::from_str::<gc_bom::BomOptions>(options_json) {
            Ok(o) => o,
            Err(e) => return error_json(e),
        }
    };
    match gc_bom::generate_from_input(&input, &opts) {
        Ok(b) => gc_bom::to_json(&b),
        Err(e) => error_json(e),
    }
}

/// CSV text of a generated BOM (`bom_json` from `bom_generate`);
/// `csv_options_json`: `{ "utf8_bom": bool, "totals": bool, "indent": bool }`.
/// Returns `""` if the BOM JSON is invalid.
#[wasm_bindgen]
pub fn bom_csv(bom_json: &str, csv_options_json: &str) -> String {
    let opts: gc_bom::CsvOptions = serde_json::from_str(csv_options_json).unwrap_or_default();
    match serde_json::from_str::<gc_bom::Bom>(bom_json) {
        Ok(b) => gc_bom::to_csv(&b, &opts),
        Err(_) => String::new(),
    }
}

/// Differences between two generated BOMs → JSON `gc_bom::BomDiff`.
#[wasm_bindgen]
pub fn bom_diff(old_bom_json: &str, new_bom_json: &str) -> String {
    match (
        serde_json::from_str::<gc_bom::Bom>(old_bom_json),
        serde_json::from_str::<gc_bom::Bom>(new_bom_json),
    ) {
        (Ok(a), Ok(b)) => to_json_string(&gc_bom::diff(&a, &b)),
        (Err(e), _) | (_, Err(e)) => error_json(e),
    }
}
