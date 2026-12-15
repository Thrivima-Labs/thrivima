//! R7-B: sheet metal through the regeneration engine, against hand calculations.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::sheet::{export, Check};
use gc_features::regen::{edge_names, regenerate, Body, Regen};
use serde_json::json;
use std::f64::consts::PI;

fn feature(id: &str, kind: &str, order: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    Feature {
        id: id.into(),
        name: id.into(),
        order: order.into(),
        kind: kind.into(),
        params: params
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        suppressed: false,
    }
}
fn expr(s: &str) -> ParamValue {
    ParamValue::Expr(s.into())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}

/// Rectangle w × h from the origin (lines l1 bottom, l2 right, l3 top, l4 left), plus circles.
fn rect_sketch(w: f64, h: f64, circles: &[(f64, f64, f64)]) -> serde_json::Value {
    let mut points = vec![
        json!({"id":"a","x":0,"y":0}),
        json!({"id":"b","x":w,"y":0}),
        json!({"id":"c","x":w,"y":h}),
        json!({"id":"d","x":0,"y":h}),
    ];
    let mut entities = vec![
        json!({"type":"line","id":"l1","p1":"a","p2":"b"}),
        json!({"type":"line","id":"l2","p1":"b","p2":"c"}),
        json!({"type":"line","id":"l3","p1":"c","p2":"d"}),
        json!({"type":"line","id":"l4","p1":"d","p2":"a"}),
    ];
    for (i, (x, y, r)) in circles.iter().enumerate() {
        points.push(json!({"id": format!("k{i}"), "x": x, "y": y}));
        entities
            .push(json!({"type":"circle","id": format!("c{i}"),"center": format!("k{i}"),"r": r}));
    }
    json!({ "points": points, "entities": entities, "constraints": [] })
}

fn line_sketch(a: [f64; 2], b: [f64; 2]) -> serde_json::Value {
    json!({
        "points": [{"id":"p","x":a[0],"y":a[1]},{"id":"q","x":b[0],"y":b[1]}],
        "entities": [{"type":"line","id":"bl","p1":"p","p2":"q"}],
        "constraints": []
    })
}

fn doc(features: Vec<Feature>) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
    }
    let mut d = Document::new("d", "test");
    d.tabs.insert(
        "t".into(),
        Tab {
            id: "t".into(),
            name: "PS".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(ps),
        },
    );
    d
}

fn base(
    w: f64,
    h: f64,
    circles: &[(f64, f64, f64)],
    extra: Vec<(&str, ParamValue)>,
) -> Vec<Feature> {
    let region = if circles.is_empty() {
        "region:sk:l1+l2+l3+l4".to_string()
    } else {
        format!(
            "region:sk:l1+l2+l3+l4{}",
            (0..circles.len())
                .map(|i| format!("-c{i}"))
                .collect::<String>()
        )
    };
    let mut p = vec![
        ("profiles", refs(&[&region])),
        ("thickness", expr("2 mm")),
        ("bend_radius", expr("2 mm")),
        ("k_factor", expr("0.44")),
    ];
    p.extend(extra);
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect_sketch(w, h, circles))),
            ],
        ),
        feature("sm", "sheet_metal", "B", p),
    ]
}

fn rebuild(fs: &[Feature]) -> Regen {
    let rg = regenerate(&doc(fs.to_vec()), "t", None).unwrap();
    for (k, s) in &rg.status {
        assert_ne!(s.status, "error", "{k}: {:?}", s.message);
    }
    rg
}

fn sheet_body(rg: &Regen) -> &Body {
    rg.bodies
        .iter()
        .find(|b| b.sheet.is_some())
        .expect("a sheet")
}

/// Top edge (on the sheet's top face, sm.end) next to side `line`.
fn top_edge(rg: &Regen, line: &str) -> String {
    let b = sheet_body(rg);
    let e = edge_names(b)
        .into_iter()
        .find(|n| n.contains("sm.end") && n.contains(&format!("sm.side.{line}")))
        .unwrap_or_else(|| panic!("no top edge at {line}: {:?}", edge_names(b)));
    format!("edge:{e}")
}

fn checks(rg: &Regen) -> Vec<Check> {
    sheet_body(rg).sheet.as_ref().unwrap().model.checks.clone()
}

const T: f64 = 2.0;
const R: f64 = 2.0;

fn ba(k: f64, deg: f64) -> f64 {
    deg.to_radians() * (R + k * T)
}

#[test]
fn ninety_degree_flange_flat_length_is_the_hand_calculation() {
    let mut fs = base(40.0, 20.0, &[], vec![]);
    let rg = rebuild(&fs);
    let e = top_edge(&rg, "l2");
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&[&e])), ("length", expr("15 mm"))],
    ));
    let rg = rebuild(&fs);
    let sm = sheet_body(&rg).sheet.as_ref().unwrap();
    let flat = sm.model.flat.as_ref().expect("a flat pattern");
    // Material inside: the outside of the flange is where the edge was, so the
    // part stays 40 long and the flange 15 tall (outside). Flat = 40 + 15 − BD,
    // BD = 2 (r + t) − BA = 8 − π/2 · (2 + 0.44 · 2).
    let bd = 2.0 * (R + T) - ba(0.44, 90.0);
    let expect = 40.0 + 15.0 - bd;
    assert!(
        (flat.size[0] - expect).abs() < 1e-6,
        "flat {} vs {expect}",
        flat.size[0]
    );
    assert!((flat.size[1] - 20.0).abs() < 1e-6);
    let bb = sheet_body(&rg).shape.bounding_box().unwrap().unwrap();
    assert!(
        (bb.max[0] - 40.0).abs() < 1e-6,
        "outside of the flange at the old edge: {bb:?}"
    );
    assert!(
        (bb.max[2] - 15.0).abs() < 1e-6,
        "15 tall from the outside: {bb:?}"
    );
    assert_eq!(flat.bends.len(), 1);
    let b = &flat.bends[0];
    assert_eq!(b.direction, "up");
    assert!((b.angle - 90.0).abs() < 1e-9 && (b.radius - R).abs() < 1e-9);
    assert!((b.allowance - ba(0.44, 90.0)).abs() < 1e-9);
    assert!((b.deduction.unwrap() - bd).abs() < 1e-9);
    assert!(b.face.starts_with("face:fl."), "{}", b.face);
    assert!(checks(&rg).is_empty(), "{:?}", checks(&rg));
}

#[test]
fn box_with_four_flanges_and_corner_reliefs_unfolds_to_a_cross() {
    let (w, h, len) = (60.0, 40.0, 15.0);
    let mut fs = base(w, h, &[], vec![]);
    let rg = rebuild(&fs);
    let edges: Vec<String> = ["l1", "l2", "l3", "l4"]
        .iter()
        .map(|l| top_edge(&rg, l))
        .collect();
    let er: Vec<&str> = edges.iter().map(String::as_str).collect();
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&er)), ("length", expr("15 mm"))],
    ));
    let rg = rebuild(&fs);
    let sm = sheet_body(&rg).shape.clone();
    let flat = sheet_body(&rg)
        .sheet
        .as_ref()
        .unwrap()
        .model
        .flat
        .clone()
        .unwrap();
    let trim = R + T;
    let arm = ba(0.44, 90.0) + (len - trim);
    // The cross: the trimmed base plus four arms, corners notched by the relief.
    let area = (w - 2.0 * trim) * (h - 2.0 * trim)
        + 2.0 * (w - 2.0 * trim) * arm
        + 2.0 * (h - 2.0 * trim) * arm;
    assert!(
        (flat.area - area).abs() < 1e-6,
        "area {} vs {area}",
        flat.area
    );
    assert!((flat.size[0] - (w - 2.0 * trim + 2.0 * arm)).abs() < 1e-6);
    assert!((flat.size[1] - (h - 2.0 * trim + 2.0 * arm)).abs() < 1e-6);
    let outer: Vec<_> = flat.loops.iter().filter(|l| l.outer).collect();
    assert_eq!(outer.len(), 1);
    assert_eq!(
        outer[0].points.len(),
        12,
        "a cross has 12 corners: {:?}",
        outer[0].points
    );
    assert_eq!(flat.bends.len(), 4);
    assert!(checks(&rg).is_empty(), "{:?}", checks(&rg));
    // Folded: an open box 60 × 40 × 15 outside.
    let bb = sm.bounding_box().unwrap().unwrap();
    assert!((bb.max[0] - bb.min[0] - w).abs() < 1e-6 && (bb.max[1] - bb.min[1] - h).abs() < 1e-6);
    assert!((bb.max[2] - bb.min[2] - len).abs() < 1e-6, "{bb:?}");
    // DXF: closed outline on OUTLINE, four dashed bends.
    let dxf = export::dxf(&flat);
    for layer in ["OUTLINE", "BEND_UP", "BEND_EXTENT", "ANNOTATION"] {
        assert!(dxf.contains(&format!("8\n{layer}\n")), "{layer}");
    }
    assert_eq!(dxf.matches("8\nBEND_UP\n").count(), 4);
    assert!(dxf.contains("UP 90° R2"));
    // Without corner relief the corner material stays and the check says so.
    let mut fs2 = fs.clone();
    fs2[1].params.insert("corner_relief".into(), choice("none"));
    let rg2 = rebuild(&fs2);
    assert!(
        checks(&rg2).iter().any(|c| c.kind == "relief_missing"),
        "{:?}",
        checks(&rg2)
    );
}

#[test]
fn folded_volume_equals_flat_volume() {
    // K = 0.5: the neutral axis is the mid-plane, so bending keeps the volume.
    let mut fs = base(
        60.0,
        40.0,
        &[(30.0, 20.0, 5.0)],
        vec![("k_factor", expr("0.5"))],
    );
    let rg = rebuild(&fs);
    let edges: Vec<String> = ["l1", "l2", "l3", "l4"]
        .iter()
        .map(|l| top_edge(&rg, l))
        .collect();
    let er: Vec<&str> = edges.iter().map(String::as_str).collect();
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&er)), ("length", expr("12 mm"))],
    ));
    fs.push(feature("uf", "unfold", "D", vec![]));
    let folded = rebuild(&fs[..3]);
    let vf = sheet_body(&folded).shape.volume().unwrap();
    let flat = rebuild(&fs);
    let vu = sheet_body(&flat).shape.volume().unwrap();
    assert!((vf - vu).abs() < 1e-6, "folded {vf} vs flat {vu}");
    let flat_area = sheet_body(&folded)
        .sheet
        .as_ref()
        .unwrap()
        .model
        .flat
        .as_ref()
        .unwrap()
        .area;
    assert!((vu - flat_area * T).abs() < 1e-6);
}

#[test]
fn sketched_bend_folds_a_hole_across_the_line_and_unfolds_it_back() {
    let mut fs = base(80.0, 40.0, &[(40.0, 20.0, 4.0)], vec![]);
    fs.push(feature(
        "bs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(line_sketch([40.0, -5.0], [40.0, 45.0])),
            ),
        ],
    ));
    fs.push(feature(
        "sb",
        "sketched_bend",
        "D",
        vec![("line", refs(&["sline:bs:bl"])), ("angle", expr("90 deg"))],
    ));
    let rg = rebuild(&fs);
    let b = sheet_body(&rg);
    let flat = b.sheet.as_ref().unwrap().model.flat.as_ref().unwrap();
    // A sketched bend keeps the flat: 80 × 40 with the Ø8 hole where it was.
    assert!(
        (flat.size[0] - 80.0).abs() < 1e-6 && (flat.size[1] - 40.0).abs() < 1e-6,
        "{:?}",
        flat.size
    );
    let hole = flat.loops.iter().find(|l| !l.outer).expect("the hole");
    for p in &hole.points {
        let r = (p[0] - 40.0).hypot(p[1] - 20.0);
        assert!((r - 4.0).abs() < 1e-5, "hole point {p:?} at r {r}");
    }
    assert!(
        matches!(hole.edges.as_slice(), [gc_features::regen::sheet::FlatSeg::Circle { radius, .. }] if (radius - 4.0).abs() < 1e-5),
        "the hole is one circle again for the laser: {:?}",
        hole.edges
    );
    assert_eq!(flat.bends.len(), 1);
    // Centre line on the sketch line.
    assert!(
        (flat.bends[0].line[0][0] - 40.0).abs() < 1e-6,
        "{:?}",
        flat.bends[0].line
    );
    // Folded: it is no longer flat.
    let bb = b.shape.bounding_box().unwrap().unwrap();
    assert!(bb.max[2] - bb.min[2] > 20.0, "{bb:?}");
}

#[test]
fn jog_offsets_by_the_outside_dimension() {
    let mut fs = base(80.0, 30.0, &[], vec![]);
    fs.push(feature(
        "js",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(line_sketch([50.0, -5.0], [50.0, 35.0])),
            ),
        ],
    ));
    fs.push(feature(
        "jg",
        "jog",
        "D",
        vec![
            ("line", refs(&["sline:js:bl"])),
            ("offset", expr("10 mm")),
            ("flip", ParamValue::Bool(true)),
        ],
    ));
    let rg = rebuild(&fs);
    let b = sheet_body(&rg);
    let bb = b.shape.bounding_box().unwrap().unwrap();
    assert!(
        (bb.max[2] - bb.min[2] - 10.0).abs() < 1e-6,
        "outside offset 10: {bb:?}"
    );
    let flat = b.sheet.as_ref().unwrap().model.flat.as_ref().unwrap();
    assert_eq!(flat.bends.len(), 2);
    assert_ne!(flat.bends[0].direction, flat.bends[1].direction);
    assert!(
        (flat.size[0] - 80.0).abs() < 1e-6,
        "a jog keeps the flat: {:?}",
        flat.size
    );
}

#[test]
fn hem_and_partial_flange_with_relief() {
    let mut fs = base(60.0, 40.0, &[], vec![]);
    let rg = rebuild(&fs);
    let (e1, e3) = (top_edge(&rg, "l1"), top_edge(&rg, "l3"));
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&[&e1])),
            ("length", expr("10 mm")),
            ("extent", choice("offsets")),
            ("start_offset", expr("10 mm")),
            ("end_offset", expr("10 mm")),
        ],
    ));
    fs.push(feature(
        "hm",
        "hem",
        "D",
        vec![
            ("edges", refs(&[&e3])),
            ("length", expr("6 mm")),
            ("gap", expr("0 mm")),
        ],
    ));
    let rg = rebuild(&fs);
    let sm = sheet_body(&rg).sheet.as_ref().unwrap();
    let flat = sm.model.flat.as_ref().unwrap();
    assert_eq!(flat.bends.len(), 2);
    let hem = flat.bends.iter().find(|b| b.face.contains("hm.")).unwrap();
    assert!((hem.angle - 180.0).abs() < 1e-6);
    assert!(
        sm.model.checks.iter().all(|c| c.kind != "relief_missing"),
        "{:?}",
        sm.model.checks
    );
    assert!(
        sm.model.checks.iter().all(|c| c.kind != "collision"),
        "{:?}",
        sm.model.checks
    );
}

#[test]
fn short_flange_and_collision_are_reported() {
    let mut fs = base(40.0, 20.0, &[], vec![]);
    let rg = rebuild(&fs);
    let e = top_edge(&rg, "l2");
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&[&e])), ("length", expr("5 mm"))],
    ));
    let rg = rebuild(&fs);
    let c = checks(&rg);
    let short = c
        .iter()
        .find(|c| c.kind == "short_flange")
        .expect("short flange");
    assert!(
        short.message.contains("7.00 mm minimum"),
        "{}",
        short.message
    );
    // Two flanges run past the corner into each other.
    let mut fs = base(40.0, 20.0, &[], vec![]);
    let rg = rebuild(&fs);
    let (a, b) = (top_edge(&rg, "l1"), top_edge(&rg, "l2"));
    fn past<'a>(e: &'a str, key: &'a str) -> Vec<(&'a str, ParamValue)> {
        vec![
            ("edges", refs(&[e])),
            ("length", expr("15 mm")),
            ("position", choice("bend_outside")),
            ("extent", choice("offsets")),
            (key, expr("-10 mm")),
        ]
    }
    fs.push(feature("f1", "flange", "C", past(&a, "end_offset")));
    fs.push(feature("f2", "flange", "D", past(&b, "start_offset")));
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    let c = checks(&rg);
    assert!(c.iter().any(|c| c.kind == "collision"), "{c:?}");
    assert_eq!(rg.status["f2"].status, "warning", "{:?}", rg.status["f2"]);
}

#[test]
fn gauge_and_bend_deduction_rules() {
    let fs = base(
        40.0,
        20.0,
        &[],
        vec![("material", choice("mild_steel")), ("gauge", choice("14"))],
    );
    let rg = rebuild(&fs);
    let sm = sheet_body(&rg).sheet.as_ref().unwrap();
    assert!((sm.thickness - 1.897).abs() < 1e-9 && (sm.k_factor - 0.44).abs() < 1e-9);
    assert!(sm.model.rules.source.contains("14"));
    let bb = sheet_body(&rg).shape.bounding_box().unwrap().unwrap();
    assert!((bb.max[2] - 1.897).abs() < 1e-6);
    // A 90° bend deduction of 3.4 at t 2, r 2: BA = 8 − 3.4 = 4.6 → K = (4.6 / (π/2) − 2) / 2.
    let fs = base(
        40.0,
        20.0,
        &[],
        vec![
            ("allowance", choice("bend_deduction")),
            ("allowance_value", expr("3.4 mm")),
        ],
    );
    let rg = rebuild(&fs);
    let k = sheet_body(&rg).sheet.as_ref().unwrap().k_factor;
    assert!((k - (4.6 / (PI / 2.0) - 2.0) / 2.0).abs() < 1e-12, "{k}");
    let bad = base(
        40.0,
        20.0,
        &[],
        vec![
            ("allowance", choice("bend_allowance")),
            ("allowance_value", expr("1 mm")),
        ],
    );
    let rg = regenerate(&doc(bad), "t", None).unwrap();
    assert!(
        rg.status["sm"]
            .message
            .as_deref()
            .unwrap_or("")
            .contains("K-factor"),
        "{:?}",
        rg.status["sm"]
    );
}

#[test]
fn convert_a_shelled_box_to_sheet_metal() {
    let mut fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect_sketch(60.0, 40.0, &[]))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("depth", expr("20 mm")),
            ],
        ),
        feature(
            "sh",
            "shell",
            "C",
            vec![
                ("faces", refs(&["face:ex.end"])),
                ("thickness", expr("2 mm")),
            ],
        ),
    ];
    let rg = rebuild(&fs);
    let inner = rg.bodies[0]
        .faces
        .iter()
        .find(|n| n.contains("offset") && n.contains("ex.start"))
        .cloned()
        .unwrap_or_else(|| panic!("inner bottom: {:?}", rg.bodies[0].faces));
    fs.push(feature(
        "cv",
        "convert_sheet_metal",
        "D",
        vec![
            ("fixed_face", refs(&[&format!("face:{inner}")])),
            ("bend_radius", expr("1 mm")),
        ],
    ));
    let rg = rebuild(&fs);
    let b = sheet_body(&rg);
    let sm = b.sheet.as_ref().unwrap();
    assert!(
        (sm.thickness - 2.0).abs() < 1e-9,
        "thickness measured: {}",
        sm.thickness
    );
    let flat = sm
        .model
        .flat
        .as_ref()
        .unwrap_or_else(|| panic!("{:?}", sm.model.checks));
    assert_eq!(flat.bends.len(), 4, "{:?}", sm.model.checks);
    assert!(
        sm.model
            .checks
            .iter()
            .all(|c| c.kind != "overlap" && c.kind != "unfold_failed"),
        "{:?}",
        sm.model.checks
    );
    assert_eq!(flat.loops.iter().filter(|l| l.outer).count(), 1);
}

#[test]
fn unfold_cut_across_a_bend_and_fold() {
    let mut fs = base(40.0, 20.0, &[], vec![]);
    let rg = rebuild(&fs);
    let e = top_edge(&rg, "l2");
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&[&e])), ("length", expr("15 mm"))],
    ));
    fs.push(feature("uf", "unfold", "D", vec![]));
    let flat = rebuild(&fs);
    let fb = sheet_body(&flat);
    assert!(fb.faces.iter().any(|n| n == "uf.top"), "{:?}", fb.faces);
    let bb = fb.shape.bounding_box().unwrap().unwrap();
    assert!((bb.max[2] - bb.min[2] - T).abs() < 1e-6, "flat: {bb:?}");
    // A slot across the bend region in the flat (x 30..46, y 8..12), cut through.
    fs.push(feature(
        "ss",
        "sketch",
        "E",
        vec![("plane", refs(&["plane:top"])), ("geometry", ParamValue::Json(json!({
            "points": [{"id":"a","x":30,"y":8},{"id":"b","x":46,"y":8},{"id":"c","x":46,"y":12},{"id":"d","x":30,"y":12}],
            "entities": [
                {"type":"line","id":"m1","p1":"a","p2":"b"},{"type":"line","id":"m2","p1":"b","p2":"c"},
                {"type":"line","id":"m3","p1":"c","p2":"d"},{"type":"line","id":"m4","p1":"d","p2":"a"}],
            "constraints": []
        })))],
    ));
    fs.push(feature(
        "cut",
        "extrude",
        "F",
        vec![
            ("profiles", refs(&["region:ss:m1+m2+m3+m4"])),
            ("operation", choice("remove")),
            ("end", choice("through_all")),
        ],
    ));
    fs.push(feature("fo", "fold", "G", vec![]));
    let rg = rebuild(&fs);
    let b = sheet_body(&rg);
    let sm = b.sheet.as_ref().unwrap();
    assert!(sm.model.unfolded_by.is_none());
    let flat = sm.model.flat.as_ref().unwrap();
    // The slot comes back in the flat where it was cut: 16 × 4.
    let hole = flat.loops.iter().find(|l| !l.outer).expect("the slot");
    let (mut lo, mut hi) = ([f64::MAX; 2], [f64::MIN; 2]);
    for p in &hole.points {
        for k in 0..2 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    assert!(
        (hi[0] - lo[0] - 16.0).abs() < 1e-5 && (hi[1] - lo[1] - 4.0).abs() < 1e-5,
        "{lo:?} {hi:?}"
    );
    assert!((lo[0] - 30.0).abs() < 1e-5, "{lo:?}");
    let bb = b.shape.bounding_box().unwrap().unwrap();
    assert!((bb.max[2] - 15.0).abs() < 1e-6, "folded again: {bb:?}");
}

#[test]
fn a_face_flanges_its_outer_edges() {
    // The top face stands for its four outer edges (not the hole's rim), as picking it in the app does.
    let mut fs = base(60.0, 40.0, &[(30.0, 20.0, 5.0)], vec![]);
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&["face:sm.end"])), ("length", expr("15 mm"))],
    ));
    let rg = rebuild(&fs);
    let flat = sheet_body(&rg)
        .sheet
        .as_ref()
        .unwrap()
        .model
        .flat
        .clone()
        .unwrap();
    assert_eq!(flat.bends.len(), 4);
    let arm = ba(0.44, 90.0) + 11.0;
    assert!(
        (flat.size[0] - (52.0 + 2.0 * arm)).abs() < 1e-6,
        "{:?}",
        flat.size
    );
    // A side (thickness) face stands for its top edge.
    let mut fs = base(60.0, 40.0, &[], vec![]);
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&["face:sm.side.l2"])),
            ("length", expr("15 mm")),
        ],
    ));
    let rg = rebuild(&fs);
    let flat = sheet_body(&rg)
        .sheet
        .as_ref()
        .unwrap()
        .model
        .flat
        .clone()
        .unwrap();
    assert_eq!(flat.bends.len(), 1);
    assert_eq!(flat.bends[0].direction, "up");
}

#[test]
fn closed_and_mitred_corners_close_the_box_without_collisions() {
    for corner in ["closed", "miter"] {
        let mut fs = base(60.0, 40.0, &[], vec![]);
        fs.push(feature(
            "fl",
            "flange",
            "C",
            vec![
                ("edges", refs(&["face:sm.end"])),
                ("length", expr("15 mm")),
                ("corner", choice(corner)),
                ("gap", expr("0.2 mm")),
            ],
        ));
        let rg = rebuild(&fs);
        let b = sheet_body(&rg);
        let c = checks(&rg);
        assert!(
            c.iter().all(|c| c.kind != "collision"
                && c.kind != "overlap"
                && c.kind != "extra_material"),
            "{corner}: {c:?}"
        );
        let bb = b.shape.bounding_box().unwrap().unwrap();
        assert!(
            (bb.max[0] - bb.min[0] - 60.0).abs() < 1e-6
                && (bb.max[1] - bb.min[1] - 40.0).abs() < 1e-6,
            "{corner}: {bb:?}"
        );
        let flat = b.sheet.as_ref().unwrap().model.flat.clone().unwrap();
        assert_eq!(flat.bends.len(), 4, "{corner}");
        // The plates reach over the corners, so the flat has tabs past the open cross.
        let open_area = 52.0 * 32.0
            + 2.0 * 52.0 * (ba(0.44, 90.0) + 11.0)
            + 2.0 * 32.0 * (ba(0.44, 90.0) + 11.0);
        assert!(
            flat.area > open_area + 1.0,
            "{corner}: {} vs open {open_area}",
            flat.area
        );
    }
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration equals a full rebuild for sheet metal: a box
/// with four flanges (flat pattern, bend table, checks), and a flange,
/// unfold, cut across the bend and fold.
#[test]
fn incremental_matches_full_rebuild_sheet_metal() {
    let mut fs = base(60.0, 40.0, &[(30.0, 20.0, 4.0)], vec![]);
    let rg = rebuild(&fs);
    let edges: Vec<String> = ["l1", "l2", "l3", "l4"]
        .iter()
        .map(|l| top_edge(&rg, l))
        .collect();
    let er: Vec<&str> = edges.iter().map(String::as_str).collect();
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&er)), ("length", expr("15 mm"))],
    ));
    rebuild(&fs);
    let s = incremental::check(&doc(fs), "t", &[]);
    assert!(s.reused > 0, "{s:?}");

    let mut fs = base(40.0, 20.0, &[], vec![]);
    let rg = rebuild(&fs);
    let e = top_edge(&rg, "l2");
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&[&e])), ("length", expr("15 mm"))],
    ));
    fs.push(feature("uf", "unfold", "D", vec![]));
    fs.push(feature(
        "ss",
        "sketch",
        "E",
        vec![("plane", refs(&["plane:top"])), ("geometry", ParamValue::Json(json!({
            "points": [{"id":"a","x":30,"y":8},{"id":"b","x":46,"y":8},{"id":"c","x":46,"y":12},{"id":"d","x":30,"y":12}],
            "entities": [
                {"type":"line","id":"m1","p1":"a","p2":"b"},{"type":"line","id":"m2","p1":"b","p2":"c"},
                {"type":"line","id":"m3","p1":"c","p2":"d"},{"type":"line","id":"m4","p1":"d","p2":"a"}],
            "constraints": []
        })))],
    ));
    fs.push(feature(
        "cut",
        "extrude",
        "F",
        vec![
            ("profiles", refs(&["region:ss:m1+m2+m3+m4"])),
            ("operation", choice("remove")),
            ("end", choice("through_all")),
        ],
    ));
    fs.push(feature("fo", "fold", "G", vec![]));
    rebuild(&fs);
    incremental::check(&doc(fs), "t", &[]);
}

#[test]
fn coplanar_and_tapered_cut_flange_edges_stay_selectable() {
    // Ex 12 style: U-bracket whose side walls have thickness faces coplanar with the base y=0 face,
    // then clipped by an angled side cut on plane:right.
    let mut fs = base(
        70.4,
        50.0,
        &[],
        vec![
            ("thickness", expr("2.6 mm")),
            ("bend_radius", expr("2.6 mm")),
        ],
    );
    let rg = rebuild(&fs);
    let (el, er) = (top_edge(&rg, "l4"), top_edge(&rg, "l2"));
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![("edges", refs(&[&el, &er])), ("length", expr("50 mm"))],
    ));
    let rg1 = rebuild(&fs);
    let sm1 = sheet_body(&rg1).sheet.as_ref().unwrap();
    // Both outer vertical edges on the flush y=0 coplanar thickness face must be present.
    let flush_verts: Vec<_> = sm1
        .model
        .edges
        .iter()
        .filter(|e| e.mid[1].abs() < 0.2 && e.dir[2].abs() > 0.9 && e.length > 5.0)
        .collect();
    assert!(
        flush_verts.len() >= 2,
        "expected coplanar flush vertical edges near y=0, got: {:?}",
        sm1.model.edges
    );

    // Cut the side walls diagonally from y=0,z=12 to y=40,z=50 (blind into left/right walls).
    fs.push(feature(
        "pl",
        "plane",
        "D",
        vec![
            ("method", choice("offset")),
            ("reference", refs(&["plane:right"])),
            ("offset", expr("-1 mm")),
        ],
    ));
    let diag = json!({
        "points": [{"id":"a","x":0,"y":12},{"id":"b","x":38,"y":50},{"id":"c","x":0,"y":50}],
        "entities": [
            {"type":"line","id":"d1","p1":"a","p2":"b"},
            {"type":"line","id":"d2","p1":"b","p2":"c"},
            {"type":"line","id":"d3","p1":"c","p2":"a"}
        ],
        "constraints": []
    });
    fs.push(feature(
        "sc",
        "sketch",
        "E",
        vec![
            ("plane", refs(&["feature:pl"])),
            ("geometry", ParamValue::Json(diag)),
        ],
    ));
    fs.push(feature(
        "ex",
        "extrude",
        "F",
        vec![
            ("profiles", refs(&["region:sc:d1+d2+d3"])),
            ("operation", choice("remove")),
            ("end", choice("through_all")),
        ],
    ));
    let rg2 = rebuild(&fs);
    let sm2 = sheet_body(&rg2).sheet.as_ref().unwrap();
    let short_verts: Vec<_> = sm2
        .model
        .edges
        .iter()
        .filter(|e| e.mid[1].abs() < 0.2 && e.dir[2].abs() > 0.9 && e.length > 5.0)
        .collect();
    assert!(
        short_verts.len() >= 2,
        "expected shortened front vertical edges after diagonal cut, got: {:?}",
        sm2.model.edges
    );
    // Add an inward tab on the shortened outer front vertical edge at x=0 (start past bend r+t=5.2).
    let front_edge = short_verts
        .iter()
        .min_by(|a, b| a.mid[0].total_cmp(&b.mid[0]))
        .unwrap();
    let from_bot = front_edge.dir[2] > 0.0;
    fs.push(feature(
        "tb",
        "flange",
        "G",
        vec![
            ("edges", refs(&[&front_edge.r#ref])),
            ("length", expr("15 mm")),
            ("extent", choice("offsets")),
            ("start_offset", expr(if from_bot { "6 mm" } else { "0 mm" })),
            ("end_offset", expr(if from_bot { "0 mm" } else { "6 mm" })),
        ],
    ));
    let rg3 = rebuild(&fs);
    assert!(
        checks(&rg3).iter().all(|c| c.kind != "unfold_failed"),
        "{:?}",
        checks(&rg3)
    );
}

#[test]
fn polygon_and_downward_miters_and_slanted_miters_have_no_false_checks() {
    // 1) Downward 4-wall mitered box (Ex 36 style): Side A outside must not trigger false collision.
    let mut fs_lid = base(
        100.0,
        100.0,
        &[],
        vec![
            ("thickness", expr("2.6 mm")),
            ("bend_radius", expr("2.6 mm")),
        ],
    );
    fs_lid.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&["face:sm.end"])),
            ("length", expr("18 mm")),
            ("flip", ParamValue::Bool(true)),
            ("corner", choice("miter")),
            ("gap", expr("0.2 mm")),
        ],
    ));
    let rg_lid = rebuild(&fs_lid);
    assert!(
        checks(&rg_lid).is_empty(),
        "downward miter lid checks: {:?}",
        checks(&rg_lid)
    );

    // 2) 120-degree hexagonal mitered lid (Ex 27 style): no spikes, no relief_missing, no collision.
    let r_hex = 100.0 / (PI / 6.0).cos();
    let hex_pts: Vec<(f64, f64)> = (0..6)
        .map(|i| {
            let a = (i as f64) * PI / 3.0;
            (r_hex * a.cos(), r_hex * a.sin())
        })
        .collect();
    let hex_geom = json!({
        "points": hex_pts.iter().enumerate().map(|(i, (x, y))| json!({"id": format!("p{i}"), "x": x, "y": y})).collect::<Vec<_>>(),
        "entities": (0..6).map(|i| json!({"type": "line", "id": format!("h{i}"), "p1": format!("p{i}"), "p2": format!("p{}", (i+1)%6)})).collect::<Vec<_>>(),
        "constraints": []
    });
    let fs_hex = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(hex_geom)),
            ],
        ),
        feature(
            "sm",
            "sheet_metal",
            "B",
            vec![
                ("profiles", refs(&["region:sk:h0+h1+h2+h3+h4+h5"])),
                ("thickness", expr("2.6 mm")),
                ("bend_radius", expr("2.6 mm")),
                ("k_factor", expr("0.44")),
            ],
        ),
        feature(
            "fl",
            "flange",
            "C",
            vec![
                ("edges", refs(&["face:sm.end"])),
                ("length", expr("60 mm")),
                ("flip", ParamValue::Bool(true)),
                ("corner", choice("miter")),
                ("gap", expr("0.5 mm")),
            ],
        ),
    ];
    let rg_hex = rebuild(&fs_hex);
    let hex_sm = sheet_body(&rg_hex).sheet.as_ref().unwrap();
    assert!(
        checks(&rg_hex).is_empty(),
        "hex miter checks: {:?}",
        checks(&rg_hex)
    );
    assert_eq!(hex_sm.model.flat.as_ref().unwrap().bends.len(), 6);

    // 3) 60-degree outward slanted mitered tray.
    let mut fs_60 = base(
        80.0,
        60.0,
        &[],
        vec![("thickness", expr("2 mm")), ("bend_radius", expr("2 mm"))],
    );
    fs_60.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&["face:sm.end"])),
            ("length", expr("25 mm")),
            ("angle", expr("60 deg")),
            ("corner", choice("miter")),
            ("gap", expr("0.2 mm")),
        ],
    ));
    let rg_60 = rebuild(&fs_60);
    assert!(
        checks(&rg_60).is_empty(),
        "60-deg miter checks: {:?}",
        checks(&rg_60)
    );

    // 4) Guard: an actual extra solid boss on a sheet MUST still trigger extra_material!
    let mut fs_boss = base(60.0, 40.0, &[], vec![]);
    fs_boss.push(feature(
        "sb",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(rect_sketch(10.0, 10.0, &[]))),
        ],
    ));
    fs_boss.push(feature(
        "ex",
        "extrude",
        "D",
        vec![
            ("profiles", refs(&["region:sb:l1+l2+l3+l4"])),
            ("operation", choice("add")),
            ("depth", expr("8 mm")),
        ],
    ));
    let rg_boss = rebuild(&fs_boss);
    assert!(
        checks(&rg_boss).iter().any(|c| c.kind == "extra_material"),
        "expected extra_material for solid boss: {:?}",
        checks(&rg_boss)
    );
}

#[test]
fn internal_cutout_flange_gets_automatic_bend_relief() {
    // Ex 34 style: 100x100 base with centered 40x40 cutout, flange bent from an internal hole edge.
    let geom = json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":100,"y":0},{"id":"c","x":100,"y":100},{"id":"d","x":0,"y":100},
            {"id":"e","x":30,"y":30},{"id":"f","x":70,"y":30},{"id":"g","x":70,"y":70},{"id":"h","x":30,"y":70}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
            {"type":"line","id":"i1","p1":"e","p2":"f"},{"type":"line","id":"i2","p1":"f","p2":"g"},
            {"type":"line","id":"i3","p1":"g","p2":"h"},{"type":"line","id":"i4","p1":"h","p2":"e"}
        ],
        "constraints": []
    });
    let mut fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(geom)),
            ],
        ),
        feature(
            "sm",
            "sheet_metal",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4-i1-i2-i3-i4"])),
                ("thickness", expr("2.6 mm")),
                ("bend_radius", expr("2.6 mm")),
                ("k_factor", expr("0.44")),
            ],
        ),
    ];
    let rg = rebuild(&fs);
    let sm = sheet_body(&rg).sheet.as_ref().unwrap();
    // Perimeter edges must sort ahead of internal cutout edges.
    let first_hole_idx = sm.model.edges.iter().position(|e| !e.outline).unwrap();
    let last_outer_idx = sm.model.edges.iter().rposition(|e| e.outline).unwrap();
    assert!(last_outer_idx < first_hole_idx);

    let inner_right = sm
        .model
        .edges
        .iter()
        .find(|e| !e.outline && e.side == "a" && (e.mid[0] - 70.0).abs() < 0.1)
        .unwrap();
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&[&inner_right.r#ref])),
            ("length", expr("25 mm")),
        ],
    ));
    let rg2 = rebuild(&fs);
    assert!(
        checks(&rg2).is_empty(),
        "internal cutout flange should get auto bend relief: {:?}",
        checks(&rg2)
    );
}

#[test]
fn three_wall_hemmed_tray_miters_cleanly_and_preserves_body() {
    let build_tray = || {
        let mut fs = vec![
            feature(
                "sk",
                "sketch",
                "A",
                vec![
                    ("plane", refs(&["plane:top"])),
                    ("geometry", ParamValue::Json(rect_sketch(140.0, 80.0, &[]))),
                ],
            ),
            feature(
                "sm",
                "sheet_metal",
                "B",
                vec![
                    ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                    ("thickness", expr("2.6 mm")),
                    ("bend_radius", expr("2.6 mm")),
                    ("k_factor", expr("0.44")),
                ],
            ),
        ];
        let rg = rebuild(&fs);
        let es = ["l2", "l3", "l4"].map(|l| top_edge(&rg, l));
        fs.push(feature(
            "fl",
            "flange",
            "C",
            vec![
                ("edges", refs(&[&es[0], &es[1], &es[2]])),
                ("length", expr("40 mm")),
                ("corner", choice("miter")),
                ("gap", expr("0.5 mm")),
            ],
        ));
        let rg = rebuild(&fs);
        let top_inner: Vec<String> = sheet_body(&rg)
            .sheet
            .as_ref()
            .unwrap()
            .model
            .edges
            .iter()
            .filter(|e| {
                e.mid[2] > 35.0
                    && ((e.mid[0] - 2.6).abs() < 0.4
                        || (e.mid[0] - 137.4).abs() < 0.4
                        || (e.mid[1] - 77.4).abs() < 0.4)
            })
            .map(|e| e.r#ref.clone())
            .collect();
        (fs, top_inner)
    };

    // 1) Mitered hems fold cleanly around all 3 walls with zero collisions and unfold cleanly.
    let (mut fs_m, top_in) = build_tray();
    fs_m.push(feature(
        "hm",
        "hem",
        "D",
        vec![
            (
                "edges",
                refs(&top_in.iter().map(String::as_str).collect::<Vec<_>>()),
            ),
            ("length", expr("13 mm")),
            ("gap", expr("0.5 mm")),
            ("position", choice("material_inside")),
            ("corner", choice("miter")),
            ("corner_gap", expr("0.2 mm")),
        ],
    ));
    let rg_m = rebuild(&fs_m);
    assert!(
        checks(&rg_m).is_empty(),
        "mitered 3-wall hem checks: {:?}",
        checks(&rg_m)
    );
    let bb_m = sheet_body(&rg_m).shape.bounding_box().unwrap().unwrap();
    assert!((bb_m.max[2] - bb_m.min[2] - 40.0).abs() < 1e-4, "{bb_m:?}");

    // 2) Open colliding hems keep the tray floor/walls instead of dropping base, and report collisions.
    let (mut fs_o, top_in_o) = build_tray();
    fs_o.push(feature(
        "hm",
        "hem",
        "D",
        vec![
            (
                "edges",
                refs(&top_in_o.iter().map(String::as_str).collect::<Vec<_>>()),
            ),
            ("length", expr("13 mm")),
            ("gap", expr("0.5 mm")),
            ("position", choice("material_inside")),
            ("corner", choice("open")),
        ],
    ));
    let rg_o = regenerate(&doc(fs_o), "t", None).unwrap();
    let bb_o = sheet_body(&rg_o).shape.bounding_box().unwrap().unwrap();
    assert!((bb_o.max[2] - bb_o.min[2] - 40.0).abs() < 1e-4, "{bb_o:?}");
    assert!(checks(&rg_o).iter().any(|c| c.kind == "collision"));
}

#[test]
fn edge_dir_matches_offsets_and_opposite_edge_pairs_are_rejected() {
    // Vertical edge offset orientation (Ex 37 style): start -> end along `dir` must match start_offset -> end_offset.
    let mut fs = base(
        80.0,
        30.0,
        &[],
        vec![
            ("thickness", expr("2.6 mm")),
            ("bend_radius", expr("2.6 mm")),
        ],
    );
    let rg = rebuild(&fs);
    let left = top_edge(&rg, "l4");
    fs.push(feature(
        "fl1",
        "flange",
        "C",
        vec![("edges", refs(&[&left])), ("length", expr("70 mm"))],
    ));
    let rg1 = rebuild(&fs);
    let vert_edge = sheet_body(&rg1)
        .sheet
        .as_ref()
        .unwrap()
        .model
        .edges
        .iter()
        .filter(|e| e.dir[2].abs() > 0.9 && (e.mid[1] - 30.0).abs() < 0.2 && e.length > 30.0)
        .min_by(|a, b| a.mid[0].total_cmp(&b.mid[0]))
        .unwrap()
        .clone();
    // Place the 20 mm ear exclusively at the TOP (z = 50..70) using start/end relative to `dir`.
    let from_bot = vert_edge.dir[2] > 0.0;
    let mut fs_ear = fs.clone();
    fs_ear.push(feature(
        "fl2",
        "flange",
        "D",
        vec![
            ("edges", refs(&[&vert_edge.r#ref])),
            ("length", expr("30 mm")),
            ("extent", choice("offsets")),
            (
                "start_offset",
                expr(if from_bot { "44.8 mm" } else { "0 mm" }),
            ),
            (
                "end_offset",
                expr(if from_bot { "0 mm" } else { "44.8 mm" }),
            ),
        ],
    ));
    let rg_ear = rebuild(&fs_ear);
    assert!(
        checks(&rg_ear).is_empty(),
        "top ear checks: {:?}",
        checks(&rg_ear)
    );

    // Selecting both opposite edges of the same free end face (Ex 42/43 pitfall) must fail clearly.
    let pair: Vec<String> = sheet_body(&rg1)
        .sheet
        .as_ref()
        .unwrap()
        .model
        .edges
        .iter()
        .filter(|e| e.mid[2] > 69.0 && e.dir[1].abs() > 0.9)
        .map(|e| e.r#ref.clone())
        .collect();
    assert_eq!(pair.len(), 2);
    let mut fs_bad = fs;
    fs_bad.push(feature(
        "bad",
        "flange",
        "D",
        vec![
            ("edges", refs(&[&pair[0], &pair[1]])),
            ("length", expr("20 mm")),
        ],
    ));
    let rg_bad = regenerate(&doc(fs_bad), "t", None).unwrap();
    assert_eq!(
        rg_bad.status["bad"].status, "error",
        "{:?}",
        rg_bad.status["bad"]
    );
}

fn points_sketch(pts: &[(&str, f64, f64)]) -> serde_json::Value {
    let points: Vec<serde_json::Value> = pts
        .iter()
        .map(|(id, x, y)| json!({"id": id, "x": x, "y": y}))
        .collect();
    json!({ "points": points, "entities": [], "constraints": [] })
}

#[test]
fn sheet_form_louvers_on_flanged_panel_preserve_flat_pattern() {
    // 120 × 80 × 2 mm sheet-metal panel with two downward edge flanges and 3 stamped louvers.
    let mut fs = base(120.0, 80.0, &[], vec![]);
    let rg0 = rebuild(&fs);
    let (e1, e3) = (top_edge(&rg0, "l1"), top_edge(&rg0, "l3"));
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&[&e1, &e3])),
            ("length", expr("15 mm")),
            ("flip", ParamValue::Bool(true)),
        ],
    ));
    let rg_pre = rebuild(&fs);
    let bb_pre = sheet_body(&rg_pre).shape.bounding_box().unwrap().unwrap();
    let vol_pre = sheet_body(&rg_pre).shape.volume().unwrap();
    assert!(
        (bb_pre.max[2] - T).abs() < 1e-6,
        "pre-louver top: {bb_pre:?}"
    );

    fs.push(feature(
        "lsk",
        "sketch",
        "D",
        vec![
            ("plane", refs(&["face:sm.end"])),
            ("origin", choice("projected")),
            (
                "geometry",
                ParamValue::Json(points_sketch(&[
                    ("p1", 60.0, 22.0),
                    ("p2", 60.0, 40.0),
                    ("p3", 60.0, 58.0),
                ])),
            ),
        ],
    ));
    fs.push(feature(
        "lv",
        "sheet_form",
        "E",
        vec![
            ("form_type", choice("louver")),
            ("face", refs(&["face:sm.end"])),
            (
                "points",
                refs(&["spoint:lsk:p1", "spoint:lsk:p2", "spoint:lsk:p3"]),
            ),
            ("length", expr("30 mm")),
            ("width", expr("8 mm")),
            ("height", expr("5 mm")),
            ("angle", expr("30 deg")),
            ("direction_angle", expr("0 deg")),
            ("flip", ParamValue::Bool(false)),
        ],
    ));

    let rg = rebuild(&fs);
    let b = sheet_body(&rg);
    assert!(
        b.shape.is_valid().unwrap(),
        "stamped louver solid must pass BRepCheck_Analyzer"
    );
    assert_eq!(
        b.shape.count(gc_occt::TopoKind::Solid),
        1,
        "louvers must fuse into one single solid"
    );
    let bb = b.shape.bounding_box().unwrap().unwrap();
    assert!(
        (bb.max[2] - (T + 5.0)).abs() < 1e-4,
        "louver hoods must raise top bbox by 5 mm (got {} vs {})",
        bb.max[2],
        T + 5.0
    );
    let vol_post = b.shape.volume().unwrap();
    assert!(
        vol_post > vol_pre + 100.0,
        "stamped louver hoods add hood wall material above sheet ({vol_post} vs {vol_pre})"
    );
    // Verify hollow open-mouth louver hood around middle louver at (60, 40):
    assert!(
        b.shape.classify_point([60.0, 43.0, 5.2]).unwrap() > 0,
        "point inside louver roof wall must be solid"
    );
    assert!(
        b.shape.classify_point([60.0, 43.0, 2.8]).unwrap() < 0,
        "point inside louver open front mouth cavity must be air"
    );
    assert!(
        b.shape.classify_point([60.0, 40.0, 1.0]).unwrap() < 0,
        "point inside louver through-slot must be air"
    );

    let sm = b.sheet.as_ref().unwrap();
    let flat = sm.model.flat.as_ref().unwrap_or_else(|| {
        panic!(
            "flat pattern must succeed after louvers: {:?}",
            sm.model.checks
        )
    });
    assert_eq!(flat.bends.len(), 2, "flange bends preserved in flat");
    let holes: Vec<_> = flat.loops.iter().filter(|l| !l.outer).collect();
    assert_eq!(holes.len(), 3, "3 louver punch slots in flat pattern");
    for h in &holes {
        let (mut lo, mut hi) = ([f64::MAX; 2], [f64::MIN; 2]);
        for p in &h.points {
            for k in 0..2 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        assert!(
            (hi[0] - lo[0] - 30.0).abs() < 1e-3 && (hi[1] - lo[1] - 8.0).abs() < 1e-3,
            "louver cutout size expected 30x8, got {:?}",
            [hi[0] - lo[0], hi[1] - lo[1]]
        );
    }
    assert!(
        sm.model.checks.iter().all(|c| c.kind != "unfold_failed"
            && c.kind != "collision"
            && c.kind != "extra_material"),
        "unexpected checks after louvers: {:?}",
        sm.model.checks
    );
    let dxf = export::dxf(flat);
    assert!(dxf.contains("8\nOUTLINE\n") && dxf.contains("8\nINNER\n"));
    let inc = incremental::check(&doc(fs), "t", &[]);
    assert!(inc.reused > 0, "incremental rebuild for louvers: {inc:?}");

    // Also test a rotated, flipped trapezoidal louver (steep 55° slope + flat roof) via whole sketch.
    let mut fs2 = base(100.0, 80.0, &[], vec![]);
    fs2.push(feature(
        "fsk",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["face:sm.end"])),
            ("origin", choice("projected")),
            (
                "geometry",
                ParamValue::Json(points_sketch(&[("q1", 35.0, 40.0), ("q2", 65.0, 40.0)])),
            ),
        ],
    ));
    fs2.push(feature(
        "lv2",
        "sheet_form",
        "D",
        vec![
            ("form_type", choice("louver")),
            ("face", refs(&["face:sm.end"])),
            ("points", refs(&["feature:fsk"])),
            ("length", expr("26 mm")),
            ("width", expr("10 mm")),
            ("height", expr("4 mm")),
            ("angle", expr("55 deg")),
            ("direction_angle", expr("90 deg")),
            ("flip", ParamValue::Bool(true)),
        ],
    ));
    let rg2 = rebuild(&fs2);
    let b2 = sheet_body(&rg2);
    assert!(
        b2.shape.is_valid().unwrap(),
        "flipped rotated louver solid must be valid"
    );
    assert_eq!(b2.shape.count(gc_occt::TopoKind::Solid), 1);
    let bb2 = b2.shape.bounding_box().unwrap().unwrap();
    assert!(
        (bb2.min[2] - (-4.0)).abs() < 1e-4,
        "flipped louver must protrude 4 mm below z=0: {bb2:?}"
    );
    let flat2 = b2
        .sheet
        .as_ref()
        .unwrap()
        .model
        .flat
        .as_ref()
        .expect("flat pattern for flipped louver");
    assert_eq!(flat2.loops.iter().filter(|l| !l.outer).count(), 2);
}

#[test]
fn sheet_form_lances_cpu_rear_panel_preserve_flat_pattern() {
    // Inventor Book CPU Rear Panel p31: 4 lances (length=35, width=14, height=5, angle=25)
    // on a flanged sheet-metal panel.
    let t = 1.5;
    let mut fs = base(
        160.0,
        120.0,
        &[],
        vec![
            ("thickness", expr("1.5 mm")),
            ("bend_radius", expr("1.5 mm")),
        ],
    );
    let rg0 = rebuild(&fs);
    let (e2, e4) = (top_edge(&rg0, "l2"), top_edge(&rg0, "l4"));
    fs.push(feature(
        "fl",
        "flange",
        "C",
        vec![
            ("edges", refs(&[&e2, &e4])),
            ("length", expr("18 mm")),
            ("flip", ParamValue::Bool(true)),
        ],
    ));
    fs.push(feature(
        "psk",
        "sketch",
        "D",
        vec![
            ("plane", refs(&["face:sm.end"])),
            ("origin", choice("projected")),
            (
                "geometry",
                ParamValue::Json(points_sketch(&[
                    ("p1", 80.0, 24.0),
                    ("p2", 80.0, 48.0),
                    ("p3", 80.0, 72.0),
                    ("p4", 80.0, 96.0),
                ])),
            ),
        ],
    ));
    fs.push(feature(
        "ln",
        "sheet_form",
        "E",
        vec![
            ("form_type", choice("lance")),
            ("face", refs(&["face:sm.end"])),
            (
                "points",
                refs(&[
                    "spoint:psk:p1",
                    "spoint:psk:p2",
                    "spoint:psk:p3",
                    "spoint:psk:p4",
                ]),
            ),
            ("length", expr("35 mm")),
            ("width", expr("14 mm")),
            ("height", expr("5 mm")),
            ("angle", expr("25 deg")),
            ("direction_angle", expr("0 deg")),
            ("flip", ParamValue::Bool(false)),
        ],
    ));

    let rg = rebuild(&fs);
    let b = sheet_body(&rg);
    assert!(
        b.shape.is_valid().unwrap(),
        "stamped lance solid must pass BRepCheck_Analyzer"
    );
    assert_eq!(
        b.shape.count(gc_occt::TopoKind::Solid),
        1,
        "lances must fuse into one single solid"
    );
    let bb = b.shape.bounding_box().unwrap().unwrap();
    assert!(
        (bb.max[2] - (t + 5.0)).abs() < 1e-4,
        "lance tabs must rise 5 mm above sheet face (got {} vs {})",
        bb.max[2],
        t + 5.0
    );
    // Verify angled bent tab above sheet and open slot underneath at p2 = (80, 48):
    assert!(
        b.shape.classify_point([80.0, 48.0, 3.9]).unwrap() > 0,
        "point inside raised lance tab must be solid"
    );
    assert!(
        b.shape.classify_point([80.0, 48.0, 0.75]).unwrap() < 0,
        "point inside lance through-slot beneath tab must be air"
    );

    let sm = b.sheet.as_ref().unwrap();
    let flat = sm.model.flat.as_ref().unwrap_or_else(|| {
        panic!(
            "flat pattern must succeed after lances: {:?}",
            sm.model.checks
        )
    });
    assert_eq!(flat.bends.len(), 2, "flange bends preserved in flat");
    let holes: Vec<_> = flat.loops.iter().filter(|l| !l.outer).collect();
    assert_eq!(
        holes.len(),
        4,
        "4 lance rectangular cutouts in flat pattern"
    );
    for h in &holes {
        let (mut lo, mut hi) = ([f64::MAX; 2], [f64::MIN; 2]);
        for p in &h.points {
            for k in 0..2 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        assert!(
            (hi[0] - lo[0] - 35.0).abs() < 1e-3 && (hi[1] - lo[1] - 14.0).abs() < 1e-3,
            "lance cutout size expected 35x14, got {:?}",
            [hi[0] - lo[0], hi[1] - lo[1]]
        );
    }
    assert!(
        sm.model.checks.iter().all(|c| c.kind != "unfold_failed"
            && c.kind != "collision"
            && c.kind != "extra_material"),
        "unexpected checks after lances: {:?}",
        sm.model.checks
    );
}
