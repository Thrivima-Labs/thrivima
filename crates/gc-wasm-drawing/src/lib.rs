//! Lazily loaded WASM module for the Drawing tab (keeps the core module small).
use serde_json::json;
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

#[allow(dead_code)]
fn error_json(e: impl std::fmt::Display) -> String {
    json!({ "error": e.to_string() }).to_string()
}

// ------------------------------------------------------------------ drawings
//
// Engineering drawings (gc-drawing). JSON shapes are documented in
// crates/gc-drawing/README.md. `views_geometry_json` maps view id →
// ViewGeometry (computed by the server's OCCT hidden-line removal); detail
// views may be omitted. Empty strings mean "none". String-returning
// functions return `{ "error": ... }` on failure.

fn drawing_err(e: String) -> String {
    json!({ "error": e }).to_string()
}

/// Sheet as an SVG document (mm units).
#[wasm_bindgen]
pub fn drawing_render_svg(
    drawing_json: &str,
    sheet_id: &str,
    views_geometry_json: &str,
    properties_json: &str,
) -> String {
    gc_drawing::api::render_svg(drawing_json, sheet_id, views_geometry_json, properties_json)
        .unwrap_or_else(drawing_err)
}

/// Sheet as `{ "display_list": DisplayList, "size": [w, h] }` for canvas
/// rendering and picking (groups map item ranges to view/annotation ids).
#[wasm_bindgen]
pub fn drawing_display_list(
    drawing_json: &str,
    sheet_id: &str,
    views_geometry_json: &str,
    properties_json: &str,
) -> String {
    gc_drawing::api::display_list(drawing_json, sheet_id, views_geometry_json, properties_json)
        .unwrap_or_else(drawing_err)
}

/// Adds a standard arrangement (`views_json`, default
/// `["front","top","right","iso"]`) of `source_json` (SourceRef) whose model
/// bounding box is `model_bbox_json` (`[[x,y,z],[x,y,z]]`) at the largest
/// standard scale that fits. Returns `{ "drawing", "scale", "views" }`.
#[wasm_bindgen]
pub fn drawing_auto_layout(
    drawing_json: &str,
    sheet_id: &str,
    source_json: &str,
    model_bbox_json: &str,
    views_json: &str,
) -> String {
    gc_drawing::api::auto_layout(
        drawing_json,
        sheet_id,
        source_json,
        model_bbox_json,
        views_json,
    )
    .unwrap_or_else(drawing_err)
}

/// Sizes (counted by distinct holes), hole locations, centre marks and,
/// with `options_json` `{ "holes": [...], "callouts_only": bool }`, hole
/// callouts for one view. Returns `{ "drawing", "added": [ids] }`.
#[wasm_bindgen]
pub fn drawing_auto_dimension(
    drawing_json: &str,
    sheet_id: &str,
    view_id: &str,
    views_geometry_json: &str,
    options_json: Option<String>,
) -> String {
    gc_drawing::api::auto_dimension_opts(
        drawing_json,
        sheet_id,
        view_id,
        views_geometry_json,
        options_json.as_deref().unwrap_or(""),
    )
    .unwrap_or_else(drawing_err)
}

/// Moves a view with its attached annotations and aligned projected
/// children. Returns the updated Drawing.
#[wasm_bindgen]
pub fn drawing_move_view(
    drawing_json: &str,
    sheet_id: &str,
    view_id: &str,
    x: f64,
    y: f64,
) -> String {
    gc_drawing::api::move_view(drawing_json, sheet_id, view_id, x, y).unwrap_or_else(drawing_err)
}

/// Layout pass: annotations that overlap each other, the views or the title
/// block move to the nearest clear spot (`ids_json`: the ids that may move,
/// "" for all). Returns `{ "drawing", "moved", "crowded" }`.
#[wasm_bindgen]
pub fn drawing_arrange(
    drawing_json: &str,
    sheet_id: &str,
    views_geometry_json: &str,
    properties_json: &str,
    ids_json: &str,
) -> String {
    gc_drawing::api::arrange_annotations(
        drawing_json,
        sheet_id,
        views_geometry_json,
        properties_json,
        ids_json,
    )
    .unwrap_or_else(drawing_err)
}

/// Sheet as AutoCAD R12 ASCII DXF.
#[wasm_bindgen]
pub fn drawing_dxf(
    drawing_json: &str,
    sheet_id: &str,
    views_geometry_json: &str,
    properties_json: &str,
) -> String {
    gc_drawing::api::render_dxf(drawing_json, sheet_id, views_geometry_json, properties_json)
        .unwrap_or_else(drawing_err)
}

/// Sheet as AutoCAD binary DWG (R12 AC1009). Throws on invalid input.
#[wasm_bindgen]
pub fn drawing_dwg(
    drawing_json: &str,
    sheet_id: &str,
    views_geometry_json: &str,
    properties_json: &str,
) -> Result<Vec<u8>, JsError> {
    gc_drawing::api::render_dwg(drawing_json, sheet_id, views_geometry_json, properties_json)
        .map_err(|e| JsError::new(&e))
}

/// Multi-page vector PDF of the given sheets (`sheet_ids_json`: `[]` or ""
/// for all). Throws on invalid input.
#[wasm_bindgen]
pub fn drawing_pdf(
    drawing_json: &str,
    sheet_ids_json: &str,
    views_geometry_json: &str,
    properties_json: &str,
) -> Result<Vec<u8>, JsError> {
    gc_drawing::api::render_pdf(
        drawing_json,
        sheet_ids_json,
        views_geometry_json,
        properties_json,
    )
    .map_err(|e| JsError::new(&e))
}

// ------------------------------------------------------------------ local mode
//
// Without a server there is no exact kernel: views come from the tessellated
// models the browser already has (gc_drawing::meshhlr). The caller sets each
// source's mesh, then asks for a sheet's views.

thread_local! {
    static MESHES: RefCell<gc_drawing::meshhlr::MeshProvider> = RefCell::default();
}

/// Sets the mesh of a tab (`part` "" for the whole tab): flat `positions`
/// (x, y, z per vertex) and triangle `indices` (empty: consecutive triples).
#[wasm_bindgen]
pub fn drawing_mesh_set(tab: &str, part: &str, positions: &[f32], indices: &[u32]) {
    let mesh = gc_drawing::meshhlr::Mesh::from_soup(positions, indices);
    let part = (!part.is_empty()).then_some(part);
    MESHES.with(|m| m.borrow_mut().insert(tab, part, mesh));
}

/// Forgets every mesh.
#[wasm_bindgen]
pub fn drawing_mesh_clear() {
    MESHES.with(|m| m.borrow_mut().clear());
}

/// Approximate hidden-line views of a sheet from the meshes set, shaped like
/// the server's drawing-views response: `{ "views", "bboxes", "holes" }`.
#[wasm_bindgen]
pub fn drawing_mesh_views(drawing_json: &str, sheet_id: &str, sources_json: &str) -> String {
    MESHES.with(|m| {
        gc_drawing::api::mesh_views(&m.borrow(), drawing_json, sheet_id, sources_json)
            .unwrap_or_else(drawing_err)
    })
}

// R8-A: the standards tables (gc-core `standards::api`), here rather than in
// the first-load module: the Hole dialog and the AI tools load this module
// lazily, and gc_wasm stays inside its budget.

/// Every screw-thread hole size (the pre-R8 `hole_standards` rows).
#[wasm_bindgen]
pub fn hole_standards() -> String {
    serde_json::to_string(&gc_core::standards::api::hole_sizes()).unwrap_or_default()
}

/// `lookup_thread`: a designation's row, drills, classes and heads, or the
/// error naming the nearest sizes. `standard` may be "" or a hole standard.
#[wasm_bindgen]
pub fn standards_lookup_thread(designation: &str, standard: &str) -> String {
    gc_core::standards::api::lookup(designation, standard).to_string()
}

/// `list_hole_sizes`: `filter_json` `{ standard?, family?, series?, fastener? }`.
#[wasm_bindgen]
pub fn standards_list_sizes(filter_json: &str) -> String {
    let filter = serde_json::from_str(filter_json).unwrap_or(serde_json::Value::Null);
    gc_core::standards::api::list(&filter).to_string()
}

/// What the Hole dialog's pickers offer: standards and their sizes, fasteners, classes.
#[wasm_bindgen]
pub fn standards_catalog() -> String {
    gc_core::standards::api::catalog().to_string()
}

/// Resolve a Hole request (lengths in mm): drill, head, thread, callout, or
/// the error and the field it belongs to. `depth` < 0 means unknown.
#[wasm_bindgen]
pub fn standards_resolve_hole(request_json: &str, depth: f64, through: bool) -> String {
    let req = serde_json::from_str(request_json).unwrap_or(serde_json::Value::Null);
    gc_core::standards::api::resolve(&req, (depth >= 0.0).then_some(depth), through).to_string()
}
