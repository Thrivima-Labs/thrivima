//! A releaseable drawing sheet from a document snapshot, end to end on the
//! exact kernel: section on a model plane, detail, break view, GD&T on model
//! faces, PDF + DXF (with GD&T blocks), then a model edit and a re-projection
//! that proves the annotations follow the geometry.
//!
//! ```text
//! cargo run -p gc-features --example release_drawing -- probe <doc.json> <tab name>
//! cargo run -p gc-features --example release_drawing -- build <doc.json> <spec.json> <out dir>
//! ```
//!
//! `doc.json` is `{ "doc": Document, "ops": [{ "op": Op }] }` (a server
//! snapshot and the ops after it). `spec.json` is
//! `{ "drawing": Drawing, "datums": {tab: {letter: face}}, "edit": [Op], "check": [...] }`.

use gc_core::model::{Document, TabKind};
use gc_drawing::{
    render_sheet, to_dxf_blocks, to_pdf, to_svg, Annotation, DisplayList, Drawing, GeomTarget,
    Item, PropertyMap, ViewGeometry,
};
use gc_features::regen;
use gc_features::views::sheet_geometry;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;

fn load(path: &str) -> Document {
    let v: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("read doc")).expect("json");
    let mut doc: Document = serde_json::from_value(v["doc"].clone()).expect("document");
    for o in v["ops"].as_array().into_iter().flatten() {
        let op: gc_core::ops::Op = serde_json::from_value(o["op"].clone()).expect("op");
        gc_core::ops::apply(&mut doc, &op).expect("apply");
    }
    doc
}

fn tab_id(doc: &Document, name: &str) -> String {
    doc.tabs
        .values()
        .find(|t| t.name == name || t.id == name)
        .map(|t| t.id.clone())
        .unwrap_or_else(|| panic!("no tab {name}"))
}

fn r3(v: [f64; 3]) -> [f64; 3] {
    v.map(|x| (x * 1000.0).round() / 1000.0)
}

fn probe(doc: &Document, tab: &str) {
    let id = tab_id(doc, tab);
    let t0 = std::time::Instant::now();
    let rg = regen::regenerate_config(doc, &id, None, None).expect("regen");
    eprintln!("regen {tab}: {:?}", t0.elapsed());
    for b in &rg.bodies {
        let bb = b.shape.bounding_box().ok().flatten();
        println!(
            "body {} {:?} bbox {:?}",
            b.id,
            b.name,
            bb.map(|x| (r3(x.min), r3(x.max)))
        );
        for (i, d) in b.shape.faces().unwrap_or_default().iter().enumerate() {
            println!(
                "  face {:<50} {:?} area {:.1} c {:?} n {:?} axis {:?} r {:?}",
                b.faces.get(i).cloned().unwrap_or_default(),
                d.surface,
                d.area,
                r3(d.centroid),
                d.normal.map(r3),
                d.axis.map(|a| (r3(a.origin), r3(a.dir))),
                d.radius
            );
        }
    }
    let TabKind::PartStudio(ps) = &doc.tabs[&id].kind else {
        return;
    };
    for (k, f) in &rg.planes {
        let name = ps
            .features
            .get(k)
            .map(|f| f.name.clone())
            .unwrap_or_default();
        println!("plane {k} {name:?} o {:?} n {:?}", r3(f.origin), r3(f.n));
    }
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    match a.first().map(String::as_str) {
        Some("probe") => probe(&load(&a[1]), &a[2]),
        Some("build") => build(&a[1], &a[2], &a[3]),
        _ => eprintln!("usage: probe <doc.json> <tab> | build <doc.json> <spec.json> <out>"),
    }
}

fn ops(v: &Value) -> Vec<gc_core::ops::Op> {
    v.as_array()
        .into_iter()
        .flatten()
        .map(|o| serde_json::from_value(o.clone()).expect("op"))
        .collect()
}

/// One revision: geometry, display list and the three output files.
fn render(
    doc: &Document,
    d: &Drawing,
    out: &Path,
    tag: &str,
) -> (HashMap<String, ViewGeometry>, DisplayList) {
    let sheet = &d.sheets[0];
    let t0 = std::time::Instant::now();
    let g = sheet_geometry(doc, d, &sheet.id).expect("geometry");
    eprintln!("{tag}: geometry {:?}", t0.elapsed());
    let props = PropertyMap::default();
    let dl = render_sheet(d, &sheet.id, &g, &props).expect("render");
    let size = sheet.size_mm();
    std::fs::write(out.join(format!("{tag}.svg")), to_svg(&dl, size)).unwrap();
    std::fs::write(
        out.join(format!("{tag}.pdf")),
        to_pdf(&[(dl.clone(), size)]),
    )
    .unwrap();
    std::fs::write(out.join(format!("{tag}.dxf")), to_dxf_blocks(&dl)).unwrap();
    std::fs::write(
        out.join(format!("{tag}.drawing.json")),
        serde_json::to_string_pretty(d).unwrap(),
    )
    .unwrap();
    std::fs::write(
        out.join(format!("{tag}.geometry.json")),
        serde_json::to_string(&g).unwrap(),
    )
    .unwrap();
    (g, dl)
}

/// Where each attached annotation's leader ends, and how far that is from
/// its feature (sheet mm): 0 means the leader lands on the model feature.
fn landings(d: &Drawing, g: &HashMap<String, ViewGeometry>, dl: &DisplayList) -> Vec<Value> {
    let sheet = &d.sheets[0];
    let mut out = Vec::new();
    for a in &sheet.annotations {
        let (view, target) = match a {
            Annotation::Gdt(x) => match &x.attach {
                Some(at) => (at.view.clone(), at.target.clone()),
                None => continue,
            },
            Annotation::Note(x) => match &x.attach {
                Some(at) => (at.view.clone(), at.target.clone()),
                None => continue,
            },
            Annotation::Datum(x) => (x.attach.view.clone(), x.attach.target.clone()),
            _ => continue,
        };
        let Some(grp) = dl.groups.iter().find(|gr| gr.id == a.id()) else {
            out.push(json!({"id": a.id(), "error": "not drawn"}));
            continue;
        };
        let items = &dl.items[grp.start..grp.end];
        let tip = items.iter().find_map(|i| match (i, a) {
            (Item::FilledPolygon { pts, .. }, Annotation::Datum(_)) => {
                Some([(pts[0][0] + pts[1][0]) / 2.0, (pts[0][1] + pts[1][1]) / 2.0])
            }
            (Item::FilledPolygon { pts, .. }, _) => Some(pts[0]),
            _ => None,
        });
        // The feature in sheet coordinates (drawn, i.e. broken, geometry).
        let v = sheet.view(&view).unwrap();
        let vg = gc_drawing::render::prepared(sheet, g);
        let geo = &vg[&view];
        let s = v.effective_scale();
        let GeomTarget::Face(fid) = &target else {
            continue;
        };
        let Some(f) = geo.face(fid) else {
            out.push(json!({"id": a.id(), "error": format!("face {fid} not in view {view}")}));
            continue;
        };
        let dist = tip.map(|t| match f.circle {
            Some((c, r)) => {
                let c = v.to_sheet(c);
                ((t[0] - c[0]).hypot(t[1] - c[1]) - r * s).abs()
            }
            None => geo
                .face_lines(f)
                .iter()
                .map(|pl| {
                    let pl: Vec<[f64; 2]> = pl.iter().map(|p| v.to_sheet(*p)).collect();
                    let q = gc_drawing::geom::nearest_on_polyline(&pl, t).unwrap_or(t);
                    (q[0] - t[0]).hypot(q[1] - t[1])
                })
                .fold(f64::INFINITY, f64::min),
        });
        out.push(json!({"id": a.id(), "kind": a.kind(), "view": view, "face": fid, "tip": tip, "distance_to_feature": dist}));
    }
    out
}

fn build(doc_path: &str, spec_path: &str, out: &str) {
    let out = Path::new(out);
    std::fs::create_dir_all(out).unwrap();
    let spec: Value = serde_json::from_str(&std::fs::read_to_string(spec_path).unwrap()).unwrap();
    let mut doc = load(doc_path);
    for op in ops(&spec["setup"]) {
        gc_core::ops::apply(&mut doc, &op).expect("setup op");
    }
    let mut d: Drawing = serde_json::from_value(spec["drawing"].clone()).expect("drawing");
    let (g1, dl1) = render(&doc, &d, out, "rev_b");
    let l1 = landings(&d, &g1, &dl1);

    // The model change, then a drawing revision (only the title block and
    // the revision table: no annotation is touched).
    for op in ops(&spec["edit"]) {
        gc_core::ops::apply(&mut doc, &op).expect("edit op");
    }
    let sheet = &mut d.sheets[0];
    sheet.title_block.revision = spec["revision2"]["rev"].as_str().unwrap_or("C").into();
    sheet
        .revision_table
        .push(serde_json::from_value(spec["revision2"].clone()).unwrap());
    let (g2, dl2) = render(&doc, &d, out, "rev_c");
    let l2 = landings(&d, &g2, &dl2);

    let areas = |g: &HashMap<String, ViewGeometry>| -> Value {
        g.iter()
            .filter(|(_, v)| !v.hatch.is_empty())
            .map(|(k, v)| (k.clone(), json!(gc_drawing::section::section_areas(v))))
            .collect::<serde_json::Map<_, _>>()
            .into()
    };
    let report = json!({
        "rev_b": {"warnings": dl1.warnings, "landings": l1, "section_areas": areas(&g1), "texts": dl1.texts().collect::<Vec<_>>()},
        "rev_c": {"warnings": dl2.warnings, "landings": l2, "section_areas": areas(&g2), "texts": dl2.texts().collect::<Vec<_>>()},
    });
    std::fs::write(
        out.join("report.json"),
        serde_json::to_string_pretty(&report).unwrap(),
    )
    .unwrap();
    for (tag, l, w) in [
        ("rev_b", &report["rev_b"]["landings"], &dl1.warnings),
        ("rev_c", &report["rev_c"]["landings"], &dl2.warnings),
    ] {
        println!("{tag}: {} warnings", w.len());
        for x in w {
            println!("  warning: {x}");
        }
        for x in l.as_array().unwrap() {
            println!(
                "  {:<10} {:<6} tip {:<40} off-feature {}",
                x["id"].as_str().unwrap_or(""),
                x["kind"].as_str().unwrap_or(""),
                x["tip"].to_string(),
                x["distance_to_feature"]
            );
        }
    }
}
