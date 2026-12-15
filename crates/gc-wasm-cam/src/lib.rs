//! CAM in the browser (gc-cam behind wasm-bindgen), run in a Web Worker by
//! the Manufacture tab. Requests and results are JSON; meshes and the
//! simulation's height map cross as typed arrays so large parts are not
//! turned into text.

use gc_cam::job::{Job, Part, PartIn};
use gc_cam::sim::Sim;
use gc_cam::tool::Tool;
use gc_cam::toolpath::Toolpath;
use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn performance_now() -> f64;
}

/// Gives gc-cam the worker's clock for per-operation timings.
#[wasm_bindgen(start)]
pub fn start() {
    gc_cam::set_clock(performance_now);
}

/// Every request is parsed to a `Value` first and then into its type, so
/// each type's deserializer is compiled once (for `Value`) rather than once
/// per input path: this module is lazy but counts against the lazy budget.
fn input<T: serde::de::DeserializeOwned>(s: &str) -> Result<T, String> {
    let v: Value = serde_json::from_str(s).map_err(|e| e.to_string())?;
    serde_json::from_value(v).map_err(|e| e.to_string())
}

fn err(e: impl std::fmt::Display) -> String {
    json!({ "error": e.to_string() }).to_string()
}

fn mesh_in(positions: &[f32], indices: &[u32]) -> PartIn {
    PartIn {
        positions: positions.iter().map(|&v| f64::from(v)).collect(),
        indices: indices.to_vec(),
        sections: Vec::new(),
    }
}

/// Toolpaths for a job (`gc_cam::job::Job` as JSON). The part's mesh comes
/// as arrays (WCS, mm); exact sections, when the server sent them, ride in
/// the JSON's `part.sections`.
#[wasm_bindgen]
pub fn cam_generate(job: &str, positions: &[f32], indices: &[u32]) -> String {
    let mut job: Job = match input(job) {
        Ok(j) => j,
        Err(e) => return err(e),
    };
    if !positions.is_empty() {
        let sections = std::mem::take(&mut job.part.sections);
        job.part = mesh_in(positions, indices);
        job.part.sections = sections;
    }
    match gc_cam::generate(&job) {
        Ok(out) => serde_json::to_string(&out).unwrap_or_else(err),
        Err(e) => err(e),
    }
}

/// Holes, flat levels and box of a part, for the operation dialogs' picks.
#[wasm_bindgen]
pub fn cam_analyze(positions: &[f32], indices: &[u32]) -> String {
    serde_json::to_string(&gc_cam::analyze(&mesh_in(positions, indices))).unwrap_or_else(err)
}

/// Section loops of the part at `z` (for drawing picked contours).
#[wasm_bindgen]
pub fn cam_section(positions: &[f32], indices: &[u32], z: f64) -> String {
    let part = Part::new(&mesh_in(positions, indices));
    serde_json::to_string(&part.section(z)).unwrap_or_else(err)
}

/// Spindle speed and feeds for a material and tool (`gc_cam::feeds::FeedsInput`).
#[wasm_bindgen]
pub fn cam_feeds(input: &str) -> String {
    match self::input::<gc_cam::feeds::FeedsInput>(input) {
        Ok(i) => match gc_cam::feeds::calculate(&i) {
            Some(f) => serde_json::to_string(&f).unwrap_or_else(err),
            None => err(format!("unknown material `{}`", i.material)),
        },
        Err(e) => err(e),
    }
}

/// G-code for a program (`gc_cam::post::Program`) with a post: a built-in id,
/// a full definition or `{ "base": id, …overrides }`.
#[wasm_bindgen]
pub fn cam_post(post: &str, program: &str) -> String {
    let spec: Value = match serde_json::from_str(post) {
        Ok(v) => v,
        Err(e) => return err(e),
    };
    let program: gc_cam::post::Program = match input(program) {
        Ok(p) => p,
        Err(e) => return err(e),
    };
    match gc_cam::post::resolve(&spec).and_then(|def| gc_cam::post::post(&def, &program)) {
        Ok(out) => serde_json::to_string(&out).unwrap_or_else(err),
        Err(e) => err(e),
    }
}

/// Read G-code back into moves per tool (verification: re-simulate a posted file).
#[wasm_bindgen]
pub fn cam_parse_gcode(text: &str) -> String {
    match gc_cam::gcode::parse(text) {
        Ok(p) => serde_json::to_string(&p).unwrap_or_else(err),
        Err(e) => err(e),
    }
}

/// The starter tool library and the materials the calculator knows.
#[wasm_bindgen]
pub fn cam_library() -> String {
    #[derive(serde::Serialize)]
    struct Library {
        tools: std::collections::BTreeMap<String, Tool>,
        materials: &'static [gc_cam::feeds::Material],
        posts: Vec<PostName>,
    }
    #[derive(serde::Serialize)]
    struct PostName {
        id: String,
        name: String,
    }
    let lib = Library {
        tools: gc_cam::tool::starter_library().into_iter().collect(),
        materials: gc_cam::feeds::MATERIALS,
        posts: gc_cam::post::builtin()
            .into_iter()
            .map(|(id, name)| PostName { id, name })
            .collect(),
    };
    serde_json::to_string(&lib).unwrap_or_else(err)
}

thread_local! {
    static SIM: RefCell<Option<(Sim, Option<Part>)>> = const { RefCell::new(None) };
}

#[derive(Deserialize)]
struct SimRequest {
    stock: gc_cam::job::Stock,
    toolpaths: Vec<Toolpath>,
    tools: std::collections::BTreeMap<String, Tool>,
    #[serde(default = "d_cell")]
    cell: f64,
}
fn d_cell() -> f64 {
    0.25
}

/// Start a simulation of `toolpaths` (each with its `tool` id in `tools`)
/// on the stock; returns the grid's shape and the number of moves.
#[wasm_bindgen]
pub fn sim_new(request: &str, positions: &[f32], indices: &[u32]) -> String {
    let req: SimRequest = match input(request) {
        Ok(r) => r,
        Err(e) => return err(e),
    };
    let part = (!positions.is_empty()).then(|| Part::new(&mesh_in(positions, indices)));
    let mut paths = Vec::new();
    for tp in req.toolpaths {
        let Some(tool) = req.tools.get(&tp.tool).cloned() else {
            return err(format!(
                "toolpath `{}` uses tool `{}`, which is not in the library",
                tp.op, tp.tool
            ));
        };
        paths.push((tp, tool));
    }
    let sim = Sim::new(&req.stock, part.as_ref(), paths, req.cell.max(0.02));
    let info = json!({ "nx": sim.hm.nx, "ny": sim.hm.ny, "x0": sim.hm.x0, "y0": sim.hm.y0, "cell": sim.hm.cell, "total": sim.total, "bottom": sim.stock_bottom, "top": sim.stock_top });
    SIM.with_borrow_mut(|s| *s = Some((sim, part)));
    info.to_string()
}

/// Play to global move `index` (back or forward); returns the frame's events and position.
#[wasm_bindgen]
pub fn sim_seek(index: usize) -> String {
    SIM.with_borrow_mut(|s| match s {
        Some((sim, _)) => serde_json::to_string(&sim.seek(index)).unwrap_or_else(err),
        None => err("no simulation"),
    })
}

/// Stock heights of the current frame, row by row (NaN where no stock).
#[wasm_bindgen]
pub fn sim_heights() -> Vec<f32> {
    SIM.with_borrow(|s| {
        s.as_ref()
            .map(|(sim, _)| {
                sim.hm
                    .z
                    .iter()
                    .map(|&z| if z.is_finite() { z } else { f32::NAN })
                    .collect()
            })
            .unwrap_or_default()
    })
}

/// Which toolpath last cut each cell (0: untouched; n: toolpath n-1).
#[wasm_bindgen]
pub fn sim_ops() -> Vec<u16> {
    SIM.with_borrow(|s| {
        s.as_ref()
            .map(|(sim, _)| sim.ops.clone())
            .unwrap_or_default()
    })
}

/// Seconds of machining before global move `index`.
#[wasm_bindgen]
pub fn sim_time(index: usize, rapid_rate: f64) -> f64 {
    SIM.with_borrow(|s| {
        s.as_ref()
            .map(|(sim, _)| sim.time_at(index, rapid_rate))
            .unwrap_or(0.0)
    })
}

/// Compare the current stock with the part (`gc_cam::sim::Deviation`).
#[wasm_bindgen]
pub fn sim_deviation(tolerance: f64) -> String {
    SIM.with_borrow(|s| match s {
        Some((sim, Some(part))) => {
            serde_json::to_string(&gc_cam::sim::deviation(sim, part, tolerance)).unwrap_or_else(err)
        }
        Some((_, None)) => err("the simulation has no part to compare with"),
        None => err("no simulation"),
    })
}
