//! JSON-in / JSON-out entry points used by the WASM facade (`gc-wasm`) and
//! the server. Empty strings stand for "none" in optional arguments.

use crate::geom::ViewGeometry;
use crate::model::{Annotation, Drawing, SourceRef};
use crate::render::PropertyMap;
use crate::{layout, render_sheet, to_dxf, to_pdf, to_svg, DisplayList};
use serde_json::json;
use std::collections::HashMap;

pub type ApiResult<T> = std::result::Result<T, String>;

fn parse<T: serde::de::DeserializeOwned + Default>(s: &str, what: &str) -> ApiResult<T> {
    if s.trim().is_empty() {
        return Ok(T::default());
    }
    serde_json::from_str(s).map_err(|e| format!("{what}: {e}"))
}

fn drawing(s: &str) -> ApiResult<Drawing> {
    serde_json::from_str(s).map_err(|e| format!("drawing: {e}"))
}

fn render(
    drawing_json: &str,
    sheet_id: &str,
    geometry_json: &str,
    properties_json: &str,
) -> ApiResult<(DisplayList, [f64; 2])> {
    let d = drawing(drawing_json)?;
    let geoms: HashMap<String, ViewGeometry> = parse(geometry_json, "view geometry")?;
    let props: PropertyMap = parse(properties_json, "properties")?;
    let dl = render_sheet(&d, sheet_id, &geoms, &props).map_err(|e| e.to_string())?;
    let size = d
        .sheet(sheet_id)
        .map(|s| s.size_mm())
        .unwrap_or([420.0, 297.0]);
    Ok((dl, size))
}

/// Sheet as SVG.
pub fn render_svg(d: &str, sheet_id: &str, geometry: &str, props: &str) -> ApiResult<String> {
    let (dl, size) = render(d, sheet_id, geometry, props)?;
    Ok(to_svg(&dl, size))
}

/// `{ "display_list": DisplayList, "size": [w, h] }` for canvas rendering.
pub fn display_list(d: &str, sheet_id: &str, geometry: &str, props: &str) -> ApiResult<String> {
    let (dl, size) = render(d, sheet_id, geometry, props)?;
    Ok(json!({ "display_list": dl, "size": size }).to_string())
}

/// Sheet as R12 DXF.
pub fn render_dxf(d: &str, sheet_id: &str, geometry: &str, props: &str) -> ApiResult<String> {
    let (dl, _) = render(d, sheet_id, geometry, props)?;
    Ok(to_dxf(&dl))
}

/// Sheet as binary AutoCAD DWG (R12 AC1009, or LibreDWG when available on native targets).
pub fn render_dwg(d: &str, sheet_id: &str, geometry: &str, props: &str) -> ApiResult<Vec<u8>> {
    let (dl, _) = render(d, sheet_id, geometry, props)?;
    Ok(crate::dwg::write_dwg(&dl))
}

/// Several sheets (all when `sheet_ids_json` is empty or `[]`) as one PDF.
pub fn render_pdf(
    d: &str,
    sheet_ids_json: &str,
    geometry: &str,
    props: &str,
) -> ApiResult<Vec<u8>> {
    let dr = drawing(d)?;
    let mut ids: Vec<String> = parse(sheet_ids_json, "sheet ids")?;
    if ids.is_empty() {
        ids = dr.sheets.iter().map(|s| s.id.clone()).collect();
    }
    let geoms: HashMap<String, ViewGeometry> = parse(geometry, "view geometry")?;
    let props: PropertyMap = parse(props, "properties")?;
    let mut pages = Vec::new();
    for id in &ids {
        let dl = render_sheet(&dr, id, &geoms, &props).map_err(|e| e.to_string())?;
        let size = dr.sheet(id).map(|s| s.size_mm()).unwrap_or([420.0, 297.0]);
        pages.push((dl, size));
    }
    Ok(to_pdf(&pages))
}

/// Adds a standard view arrangement to a sheet. `bbox_json` is the model
/// bounding box `[[xmin,ymin,zmin],[xmax,ymax,zmax]]`; `views_json` e.g.
/// `["front","top","right","iso"]`. Returns
/// `{ "drawing": Drawing, "scale": f64, "views": [ids] }`.
pub fn auto_layout(
    d: &str,
    sheet_id: &str,
    source_json: &str,
    bbox_json: &str,
    views_json: &str,
) -> ApiResult<String> {
    let mut dr = drawing(d)?;
    let source: SourceRef =
        serde_json::from_str(source_json).map_err(|e| format!("source: {e}"))?;
    let bbox: [[f64; 3]; 2] = serde_json::from_str(bbox_json).map_err(|e| format!("bbox: {e}"))?;
    let mut names: Vec<String> = parse(views_json, "views")?;
    // The default arrangement picks the base view that shows the largest
    // face; named views are taken as asked.
    let mut base = None;
    if names.is_empty() {
        names = ["front", "top", "right", "iso"].map(String::from).to_vec();
        base = Some(layout::best_base_orientation(&bbox));
    }
    let standard = dr.standard;
    let sheet = dr
        .sheet_mut(sheet_id)
        .ok_or_else(|| format!("sheet not found: {sheet_id}"))?;
    let res = layout::auto_layout_with_base(sheet, standard, source, bbox, &names, base)
        .map_err(|e| e.to_string())?;
    Ok(json!({ "drawing": dr, "scale": res.scale, "views": res.views }).to_string())
}

/// Appends automatic dimensions for one view. Returns
/// `{ "drawing": Drawing, "added": [annotation ids] }`.
pub fn auto_dimension(d: &str, sheet_id: &str, view_id: &str, geometry: &str) -> ApiResult<String> {
    auto_dimension_opts(d, sheet_id, view_id, geometry, "")
}

/// [`auto_dimension`] with options `{ "holes": [HoleGroup], "callouts_only":
/// bool }` (`""` for none): hole features seen end-on get callouts. Running
/// it again replaces what the last run added to the view, and callouts
/// replace the view's earlier hole callouts.
pub fn auto_dimension_opts(
    d: &str,
    sheet_id: &str,
    view_id: &str,
    geometry: &str,
    options: &str,
) -> ApiResult<String> {
    let mut dr = drawing(d)?;
    let mut opts: crate::autodim::AutoDimOptions = if options.trim().is_empty() {
        crate::autodim::AutoDimOptions::default()
    } else {
        serde_json::from_str(options).map_err(|e| format!("options: {e}"))?
    };
    opts.standard = dr.standard;
    opts.font_height = dr.font_height;
    opts.precision = dr.default_precision;
    let geoms: HashMap<String, ViewGeometry> = parse(geometry, "view geometry")?;
    let sheet = dr
        .sheet_mut(sheet_id)
        .ok_or_else(|| format!("sheet not found: {sheet_id}"))?;
    let view = sheet
        .view(view_id)
        .ok_or_else(|| format!("view not found: {view_id}"))?
        .clone();
    let g = geoms
        .get(view_id)
        .ok_or_else(|| format!("no geometry for view {view_id}"))?;
    // Labels stay on the paper, above the title block, and off the other views.
    opts.area = Some(layout::view_area(sheet, opts.standard));
    opts.obstacles = sheet
        .views
        .iter()
        .filter(|v| v.id != view_id)
        .filter_map(|v| {
            let vg = geoms.get(&v.id)?;
            let b = vg.bounds();
            let mut sb = [v.to_sheet(b[0]), v.to_sheet(b[1])];
            if let Some(cb) = crate::render::view_caption_bbox(sheet, v, vg, opts.font_height) {
                sb = crate::geom::bbox_union(Some(sb), Some(cb)).unwrap_or(sb);
            }
            Some(sb)
        })
        .collect();
    let added = crate::autodim::auto_dimension_with(&view, g, &opts);
    let ids: Vec<String> = added.iter().map(|a| a.id().to_string()).collect();
    let auto = format!("{view_id}_auto_");
    let callouts = added
        .iter()
        .any(|a| matches!(a, Annotation::HoleCallout(_)));
    sheet.annotations.retain(|a| {
        let replaced = if opts.callouts_only {
            false
        } else {
            a.id().starts_with(&auto)
        };
        let old_callout = callouts && matches!(a, Annotation::HoleCallout(h) if h.view == view_id);
        !replaced && !old_callout && !ids.iter().any(|i| i == a.id())
    });
    sheet.annotations.extend(added);
    // The new labels keep off what is already on the sheet (R6 layout pass).
    let (dr, arranged) =
        crate::arrange::arrange(&dr, sheet_id, &geoms, &PropertyMap::new(), Some(&ids))
            .map_err(|e| e.to_string())?;
    Ok(json!({ "drawing": dr, "added": ids, "arranged": arranged }).to_string())
}

/// The layout pass over one sheet: annotations that overlap each other, the
/// views or the title block move to the nearest clear spot. `only_json`: the
/// ids that may move (`""`: all). Returns `{ "drawing", "moved", "crowded" }`.
pub fn arrange_annotations(
    d: &str,
    sheet_id: &str,
    geometry: &str,
    props: &str,
    only_json: &str,
) -> ApiResult<String> {
    let dr = drawing(d)?;
    let geoms: HashMap<String, ViewGeometry> = parse(geometry, "view geometry")?;
    let props: PropertyMap = parse(props, "properties")?;
    let only: Option<Vec<String>> = if only_json.trim().is_empty() {
        None
    } else {
        Some(serde_json::from_str(only_json).map_err(|e| format!("ids: {e}"))?)
    };
    let (dr, rep) = crate::arrange::arrange(&dr, sheet_id, &geoms, &props, only.as_deref())
        .map_err(|e| e.to_string())?;
    Ok(json!({ "drawing": dr, "moved": rep.moved, "crowded": rep.crowded }).to_string())
}

/// View geometry of one sheet from triangle meshes (local mode, no exact
/// kernel): `{ "views": { id: ViewGeometry }, "bboxes": [[min, max] | null],
/// "holes": {} }`, the shape the server's drawing-views endpoint returns.
/// `sources_json` lists SourceRefs whose bounding boxes the caller needs.
pub fn mesh_views(
    provider: &crate::meshhlr::MeshProvider,
    d: &str,
    sheet_id: &str,
    sources_json: &str,
) -> ApiResult<String> {
    let mut views = serde_json::Map::new();
    if !sheet_id.is_empty() {
        let dr = drawing(d)?;
        let sheet = dr
            .sheet(sheet_id)
            .ok_or_else(|| format!("sheet not found: {sheet_id}"))?;
        let g = crate::compute_sheet_geometry(sheet, provider).map_err(|e| e.to_string())?;
        for (k, v) in g {
            views.insert(k, serde_json::to_value(v).map_err(|e| e.to_string())?);
        }
    }
    let sources: Vec<SourceRef> = parse(sources_json, "sources")?;
    let bboxes: Vec<serde_json::Value> = sources
        .iter()
        .map(|s| {
            provider
                .bbox(s)
                .map_or(serde_json::Value::Null, |b| json!(b))
        })
        .collect();
    Ok(json!({ "views": views, "bboxes": bboxes, "holes": {} }).to_string())
}

/// Moves a view (and annotations attached only to it, and aligned
/// projected children). Returns the updated drawing.
pub fn move_view(d: &str, sheet_id: &str, view_id: &str, x: f64, y: f64) -> ApiResult<String> {
    let mut dr = drawing(d)?;
    let sheet = dr
        .sheet_mut(sheet_id)
        .ok_or_else(|| format!("sheet not found: {sheet_id}"))?;
    layout::move_view(sheet, view_id, [x, y]).map_err(|e| e.to_string())?;
    serde_json::to_string(&dr).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn default_layout_shows_a_plate_face_on() {
        use crate::model::*;
        let mut d = Drawing::default();
        d.sheets
            .push(Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle));
        let dj = serde_json::to_string(&d).unwrap();
        let src = r#"{"document":"d","tab":"t"}"#;
        let base = |bbox: &str, views: &str| {
            let out = super::auto_layout(&dj, "s1", src, bbox, views).unwrap();
            let v: serde_json::Value = serde_json::from_str(&out).unwrap();
            let d: Drawing = serde_json::from_value(v["drawing"].clone()).unwrap();
            match &d.sheets[0].view("v_front").unwrap().kind {
                ViewKind::Base { orientation, .. } => *orientation,
                k => panic!("{k:?}"),
            }
        };
        // A plate sketched on Top: 120 × 80 × 6 (Z thin).
        assert_eq!(base("[[0,0,0],[120,80,6]]", ""), Orientation::Top);
        // Sketched on Right: X thin.
        assert_eq!(base("[[0,0,0],[6,80,120]]", ""), Orientation::Right);
        // Sketched on Front, or blocky: Front as before.
        assert_eq!(base("[[0,0,0],[120,6,80]]", ""), Orientation::Front);
        assert_eq!(base("[[0,0,0],[50,45,42]]", ""), Orientation::Front);
        // Asked for by name: taken as asked.
        assert_eq!(
            base("[[0,0,0],[120,80,6]]", r#"["front","top"]"#),
            Orientation::Front
        );
    }

    use super::*;
    use crate::model::*;
    use crate::{compute_sheet_geometry, MockProvider};

    #[test]
    fn json_round_trip_through_api() {
        let mut d = Drawing::default();
        d.sheets
            .push(Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle));
        let dj = serde_json::to_string(&d).unwrap();
        let src = r#"{"document":"d","tab":"t"}"#;
        let out = auto_layout(&dj, "s1", src, "[[0,0,0],[40,20,10]]", "").unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["views"].as_array().unwrap().len(), 4);
        let d2: Drawing = serde_json::from_value(v["drawing"].clone()).unwrap();
        let provider = MockProvider::cuboid([40.0, 20.0, 10.0]);
        let geoms = compute_sheet_geometry(&d2.sheets[0], &provider).unwrap();
        let gj = serde_json::to_string(&geoms).unwrap();
        let dj2 = serde_json::to_string(&d2).unwrap();
        let dim = auto_dimension(&dj2, "s1", "v_front", &gj).unwrap();
        let v: serde_json::Value = serde_json::from_str(&dim).unwrap();
        assert_eq!(v["added"].as_array().unwrap().len(), 2);
        let dj3 = serde_json::to_string(&v["drawing"]).unwrap();
        let svg = render_svg(&dj3, "s1", &gj, "").unwrap();
        // The 40 × 20 × 10 block lies flat, so its Front view looks down Z.
        assert!(svg.contains(">40<") && svg.contains(">20<"));
        assert!(render_dxf(&dj3, "s1", &gj, "{}")
            .unwrap()
            .ends_with("EOF\n"));
        assert!(render_pdf(&dj3, "[]", &gj, "")
            .unwrap()
            .starts_with(b"%PDF"));
        assert!(display_list(&dj3, "s1", &gj, "")
            .unwrap()
            .contains("\"size\""));
        let moved = move_view(&dj3, "s1", "v_front", 100.0, 100.0).unwrap();
        let d4: Drawing = serde_json::from_str(&moved).unwrap();
        let top = d4.sheets[0].view("v_top").unwrap();
        assert_eq!(top.position[0], 100.0, "aligned child follows");
        assert!(render_svg("{", "s1", "", "").is_err());
        // Auto-dimension again replaces its own annotations, never stacks them.
        let again = auto_dimension(&dj3, "s1", "v_front", &gj).unwrap();
        let v: serde_json::Value = serde_json::from_str(&again).unwrap();
        let n = v["drawing"]["sheets"][0]["annotations"]
            .as_array()
            .unwrap()
            .len();
        assert_eq!(n, 2);
        assert!(render_svg(&dj3, "nope", "", "").is_err());
    }
}
