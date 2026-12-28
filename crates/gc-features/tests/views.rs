use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::views::{sheet_geometry, OcctViews};
use serde_json::json;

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
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}

/// 40×20 plate on Top with width driven by variable `w`, a Ø10 hole circle and a point.
fn plate_sketch() -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":40,"y":0},{"id":"c","x":40,"y":20},{"id":"d","x":0,"y":20},
            {"id":"k","x":30,"y":10},{"id":"h","x":10,"y":10}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
            {"type":"circle","id":"c1","center":"k","r":5}
        ],
        "constraints": [
            {"type":"fix","p":"a","x":0,"y":0},
            {"type":"horizontal","line":"l1"},{"type":"horizontal","line":"l3"},
            {"type":"vertical","line":"l2"},{"type":"vertical","line":"l4"},
            {"type":"length","line":"l1","d":40,"expr":"w"},{"type":"length","line":"l2","d":20}
        ]
    })
}

fn doc(features: Vec<Feature>, w: &str) -> Document {
    let mut ps = PartStudio::default();
    ps.variables.insert("w".into(), w.into());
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

fn base_features(region: &str) -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(plate_sketch())),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![("profiles", refs(&[region])), ("depth", expr("10 mm"))],
        ),
    ]
}

fn drawing() -> gc_drawing::Drawing {
    let src = json!({"document":"d","tab":"t"});
    serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [
                {"id":"top","position":[150,150],"scale":2,"kind":{"type":"base","source":src,"orientation":"top"}},
                {"id":"front","position":[150,60],"scale":2,"show_hidden":true,
                 "kind":{"type":"projected","parent":"top","direction":"down"}},
                {"id":"sec","position":[150,240],"scale":2,
                 "kind":{"type":"section","parent":"top","line":[[30,0],[-30,0]],"label":"A"}}
            ]
        }]
    }))
    .unwrap()
}

fn extent(g: &gc_drawing::ViewGeometry) -> ([f64; 2], [f64; 2]) {
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for p in g.visible.iter().chain(&g.outlines).flatten() {
        for i in 0..2 {
            lo[i] = lo[i].min(p[i]);
            hi[i] = hi[i].max(p[i]);
        }
    }
    (lo, hi)
}

#[test]
fn hidden_line_views_of_a_plate_with_a_hole() {
    let d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    let views = OcctViews::new(&d);
    let bb = views
        .bbox(&serde_json::from_value(json!({"document":"d","tab":"t"})).unwrap())
        .unwrap();
    assert!((bb[1][0] - bb[0][0] - 40.0).abs() < 1e-6);

    let g = sheet_geometry(&d, &drawing(), "s1").unwrap();
    // Top view: 40 × 20 outline centred on the origin, hole seen as a Ø10 circle at x = +10.
    let (lo, hi) = extent(&g["top"]);
    assert!(
        (hi[0] - lo[0] - 40.0).abs() < 1e-3 && (hi[1] - lo[1] - 20.0).abs() < 1e-3,
        "{lo:?} {hi:?}"
    );
    let c = g["top"]
        .circles
        .iter()
        .find(|c| (c.2 - 5.0).abs() < 1e-6)
        .expect("hole circle");
    assert!((c.1[0] - 10.0).abs() < 1e-6 && c.1[1].abs() < 1e-6, "{c:?}");
    assert!(c.0.contains("ex.side.c1"), "persistent edge name: {}", c.0);
    assert!(g["top"].edges.iter().any(|(n, _)| n.contains("ex.end")));

    // Front view (first angle, below the top): 40 × 10 with the hole as hidden lines.
    let (lo, hi) = extent(&g["front"]);
    assert!(
        (hi[0] - lo[0] - 40.0).abs() < 1e-3 && (hi[1] - lo[1] - 10.0).abs() < 1e-3,
        "{lo:?} {hi:?}"
    );
    assert!(g["front"].hidden.len() >= 2, "hole silhouettes hidden");

    // Section through the hole: two hatched rectangles 25 × 10 and 5 × 10.
    let sec = &g["sec"];
    assert_eq!(sec.hatch.len(), 1);
    let area: f64 = sec.hatch[0]
        .iter()
        .map(|l| {
            let n = l.len();
            (0..n)
                .map(|i| l[i][0] * l[(i + 1) % n][1] - l[(i + 1) % n][0] * l[i][1])
                .sum::<f64>()
                .abs()
                / 2.0
        })
        .sum();
    assert!((area - 300.0).abs() < 1e-3, "section area {area}");

    // The whole sheet renders without warnings.
    let props = gc_drawing::PropertyMap::default();
    let list = gc_drawing::render_sheet(&drawing(), "s1", &g, &props).unwrap();
    assert!(list.warnings.is_empty(), "{:?}", list.warnings);
}

#[test]
fn hole_callouts_come_from_hole_metadata() {
    let mut fs = base_features("region:sk:l1+l2+l3+l4-c1");
    fs.push(feature(
        "ho",
        "hole",
        "C",
        vec![
            ("points", refs(&["spoint:sk:h"])),
            ("type", ParamValue::Choice("clearance".into())),
            ("size", ParamValue::Text("M5".into())),
            ("style", ParamValue::Choice("counterbore".into())),
        ],
    ));
    let d = doc(fs, "40 mm");
    let r = gc_features::views::views_json(
        &d,
        &serde_json::to_value(drawing()).unwrap(),
        Some("s1"),
        &[],
    )
    .unwrap();
    // Seen end-on in the top view only: the Hole feature, then the plate's plain Ø10 cut.
    let top = r["holes"]["top"].as_array().expect("holes in top view");
    assert_eq!(top.len(), 2, "{top:?}");
    assert_eq!(top[1]["feature"], "round:10");
    assert_eq!(top[0]["feature"], "ho");
    assert_eq!(top[0]["callout"], "⌀5.5 THRU · ⌴ ⌀10 ↧ 5.4");
    assert_eq!(top[0]["lines"], json!(["⌀5.5 THRU", "⌴ ⌀10 ↧ 5.4"]));
    assert_eq!(top[0]["spec"]["kind"], "clearance");
    assert!(top[0]["spec"]["cbore"]["diameter"].as_f64().unwrap() > 5.5);
    assert!(
        top[0]["edge"].as_str().unwrap().contains("ho.hole."),
        "{}",
        top[0]["edge"]
    );
    assert!(r["holes"].get("front").is_none());
}

#[test]
fn plain_round_cuts_are_holes_too() {
    // No Hole feature: the Ø10 circle is cut out of the extruded plate.
    let d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    let r = gc_features::views::views_json(
        &d,
        &serde_json::to_value(drawing()).unwrap(),
        Some("s1"),
        &[],
    )
    .unwrap();
    let top = r["holes"]["top"].as_array().expect("holes in top view");
    assert_eq!(top.len(), 1, "{top:?}");
    assert_eq!(top[0]["feature"], "round:10");
    assert_eq!(top[0]["callout"], "⌀10 THRU");
    assert_eq!(top[0]["count"], 1);
    assert_eq!(top[0]["spec"]["kind"], "simple");
    assert_eq!(top[0]["spec"]["through"], true);
    let c = &top[0]["center"];
    assert!(
        (c[0].as_f64().unwrap() - 10.0).abs() < 1e-6 && c[1].as_f64().unwrap().abs() < 1e-6,
        "{c}"
    );
    assert!(
        top[0]["edge"].as_str().unwrap().contains("ex.side.c1"),
        "{}",
        top[0]["edge"]
    );
    // The front view sees the bore side-on: not a hole there.
    assert!(r["holes"].get("front").is_none());
}

#[test]
fn cosmetic_thread_lines_follow_the_view() {
    let sketch = json!({
        "points": [{"id":"o","x":0,"y":0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":3}],
        "constraints": [{"type":"fix","p":"o","x":0,"y":0}]
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(sketch)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr("20 mm")),
            ],
        ),
        feature(
            "th",
            "thread",
            "C",
            vec![
                ("face", refs(&["face:ex.side.c1"])),
                ("designation", ParamValue::Text("M6x1".into())),
                ("length", expr("10 mm")),
            ],
        ),
    ];
    let d = doc(fs, "40 mm");
    let src = json!({"document":"d","tab":"t"});
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [
                {"id":"top","position":[80,80],"scale":1,"kind":{"type":"base","source":src.clone(),"orientation":"top"}},
                {"id":"front","position":[80,20],"scale":1,"show_hidden":true,
                 "kind":{"type":"projected","parent":"top","direction":"down"}},
                {"id":"plain","position":[200,80],"scale":1,"show_threads":false,
                 "kind":{"type":"base","source":src.clone(),"orientation":"front"}}
            ]
        }]
    })).unwrap();
    let g = sheet_geometry(&d, &drawing, "s1").unwrap();

    let minor = 6.0 - 1.226869;
    let front = &g["front"].threads;
    assert_eq!(front.len(), 2, "side view: two thin lines, got {front:?}");
    let sep = (front[0][0][0] - front[1][0][0])
        .abs()
        .max((front[0][0][1] - front[1][0][1]).abs());
    assert!(
        (sep - minor).abs() < 0.05,
        "line spacing {sep} vs minor {minor}"
    );
    let len = (front[0][0][0] - front[0][1][0]).hypot(front[0][0][1] - front[0][1][1]);
    assert!(
        (len - 10.0).abs() < 0.05,
        "thread length on the drawing {len}"
    );

    let top = &g["top"].threads;
    assert_eq!(top.len(), 1, "end view: one arc");
    let r = minor / 2.0;
    for p in &top[0] {
        assert!((p[0].hypot(p[1]) - r).abs() < 0.05, "{p:?}");
    }
    assert!(g["plain"].threads.is_empty(), "show_threads off draws none");

    // R8-A: each view gets the thread's note, its leader on the outline.
    let r = gc_features::views::views_json(
        &d,
        &serde_json::to_value(&drawing).unwrap(),
        Some("s1"),
        &[],
    )
    .unwrap();
    let front_notes = r["thread_notes"]["front"]
        .as_array()
        .expect("a note in the side view");
    assert_eq!(front_notes[0]["text"], "M6x1-6g ↧ 10");
    let at = &front_notes[0]["at"];
    // On the shaft's outline (radius 3 in a side view), mid-length.
    assert!(
        (at[0].as_f64().unwrap().abs() - 3.0).abs() < 0.05
            || (at[1].as_f64().unwrap().abs() - 3.0).abs() < 0.05,
        "{at}"
    );
}

fn hatch_area(g: &gc_drawing::ViewGeometry) -> f64 {
    g.hatch
        .iter()
        .flatten()
        .map(|l| {
            let n = l.len();
            (0..n)
                .map(|i| l[i][0] * l[(i + 1) % n][1] - l[(i + 1) % n][0] * l[i][1])
                .sum::<f64>()
                .abs()
                / 2.0
        })
        .sum()
}

/// R6: stepped and aligned cutting lines on exact B-rep.
#[test]
fn stepped_and_aligned_sections_of_a_plate() {
    let d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    let mut dr = drawing();
    let src = json!({"document":"d","tab":"t"});
    dr.sheets[0].views = serde_json::from_value(json!([
        {"id":"top","position":[150,150],"scale":2,"kind":{"type":"base","source":src,"orientation":"top"}},
        // Through the hole at y = 0 right of the jog, at y = -6 left of it.
        {"id":"step","position":[150,240],"scale":2,
         "kind":{"type":"section","parent":"top","line":[[30,0],[0,0]],"label":"A",
                 "path":[[30,0],[0,0],[0,-6],[-30,-6]]}},
        // From the left to the centre, then up-right at 45°.
        {"id":"al","position":[150,60],"scale":2,
         "kind":{"type":"section","parent":"top","line":[[-30,0],[0,0]],"label":"B",
                 "path":[[-30,0],[0,0],[20,20]],"aligned":true}}
    ]))
    .unwrap();
    let g = sheet_geometry(&d, &dr, "s1").unwrap();
    // Stepped: 10 of material across the hole's stretch (x 0..20) plus 20 left of the jog, 10 thick.
    let step = &g["step"];
    assert!(
        (hatch_area(step) - 300.0).abs() < 1e-2,
        "stepped area {}",
        hatch_area(step)
    );
    assert!(
        step.hatch[0].len() >= 3,
        "two faces right of the jog, one left"
    );
    // No line along the jog (section-local x = 0).
    assert!(
        !step
            .visible
            .iter()
            .any(|pl| pl.iter().all(|p| p[0].abs() < 1e-3)),
        "the jog draws no line"
    );
    // Aligned: 20 × 10 on the first arm, 10√2 × 10 on the revolved one, on either side of the centre.
    let al = &g["al"];
    let want = 200.0 + 100.0 * 2f64.sqrt();
    assert!(
        (hatch_area(al) - want).abs() < 0.5,
        "aligned area {} vs {want}",
        hatch_area(al)
    );
    let xs: Vec<f64> = al.hatch.iter().flatten().flatten().map(|p| p[0]).collect();
    assert!(
        xs.iter().any(|x| *x < -1.0) && xs.iter().any(|x| *x > 1.0),
        "{xs:?}"
    );
    let props = gc_drawing::PropertyMap::default();
    let list = gc_drawing::render_sheet(&dr, "s1", &g, &props).unwrap();
    assert!(list.warnings.is_empty(), "{:?}", list.warnings);
}

/// Release drawings: annotations on model faces (GD&T, datums from the
/// model's `pmi` datums), sections on a model plane with capped, measured
/// cut faces, and everything following the model when it changes.
#[test]
fn release_annotations_follow_the_model() {
    use gc_drawing::Item;
    let build = |w: &str| {
        let mut feats = base_features("region:sk:l1+l2+l3+l4-c1");
        feats.push(feature(
            "pl",
            "plane",
            "C",
            vec![
                ("method", ParamValue::Choice("offset".into())),
                ("reference", refs(&["plane:right"])),
                ("offset", expr("30 mm")),
            ],
        ));
        let mut d = doc(feats, w);
        if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
            ps.features.get_mut("pl").unwrap().name = "Cut X30".into();
            let pmi = ps.collections.entry("pmi".into()).or_default();
            pmi.insert(
                "da".into(),
                json!({"type":"datum","letter":"A","refs":["face:ex.start"]}),
            );
            pmi.insert(
                "db".into(),
                json!({"type":"datum","letter":"B","refs":["face:ex.side.l1"]}),
            );
        }
        d
    };
    let src = json!({"document":"d","tab":"t"});
    let dr: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "size": "a3",
            "views": [
                {"id":"top","position":[150,200],"scale":2,"kind":{"type":"base","source":src,"orientation":"top"}},
                {"id":"front","position":[150,100],"scale":2,"kind":{"type":"projected","parent":"top","direction":"down"}},
                {"id":"secx","position":[300,100],"scale":2,"caption":"stacked",
                 "kind":{"type":"section","parent":"front","line":[[0,-1],[0,1]],"label":"A",
                         "plane":{"datum":"Cut X30"},"hatches":{"*":{"pattern":"steel"}}}},
                {"id":"secd","position":[300,200],"scale":2,
                 "kind":{"type":"section","parent":"front","line":[[0,-1],[0,1]],"label":"B",
                         "plane":{"point":[30,10,5],"normal":[1,0,0]}}}
            ],
            "annotations": [
                {"type":"gdt","id":"flat","position":[0,0],
                 "attach":{"view":"front","target":{"face":"ex.end"},"offset":[12,14]},
                 "frames":[{"symbol":"flatness","tolerance":0.05}]},
                {"type":"datum","id":"dA","letter":"A","position":[0,0],"offset":[-10,-9],
                 "attach":{"view":"front","target":{"face":"datum:A"}}},
                {"type":"gdt","id":"pos","position":[0,0],"note":"⌀10",
                 "attach":{"view":"top","target":{"face":"ex.side.c1"},"offset":[14,22]},
                 "frames":[{"symbol":"position","diameter_zone":true,"tolerance":0.1,
                            "material_modifier":"mmc","datums":[{"letter":"A"},{"letter":"B"}]}]}
            ]
        }]
    }))
    .unwrap();
    let props = gc_drawing::PropertyMap::default();
    let leader_tip = |dl: &gc_drawing::DisplayList, id: &str| -> [f64; 2] {
        let g = dl.groups.iter().find(|g| g.id == id).expect("group");
        // An arrowhead's first point is its tip; a datum triangle's base
        // (its first two points) sits on the feature.
        dl.items[g.start..g.end]
            .iter()
            .find_map(|i| match i {
                Item::FilledPolygon { pts, .. } if id.starts_with('d') => {
                    Some([(pts[0][0] + pts[1][0]) / 2.0, (pts[0][1] + pts[1][1]) / 2.0])
                }
                Item::FilledPolygon { pts, .. } => Some(pts[0]),
                _ => None,
            })
            .expect("arrow")
    };
    let mut tips = Vec::new();
    for w in ["40 mm", "60 mm"] {
        let d = build(w);
        let g = sheet_geometry(&d, &dr, "s1").unwrap();
        let front = &g["front"];
        assert!(
            front.face("datum:A").is_some(),
            "model datum A shows in the front view"
        );
        assert!(front.face("ex.end").is_some_and(|f| !f.edges.is_empty()));
        let hole = g["top"]
            .face("ex.side.c1")
            .and_then(|f| f.circle)
            .expect("hole seen end-on");
        assert!((hole.1 - 5.0).abs() < 1e-6);
        // Both sections cut x = 30 through the hole: 2 × (5 × 10) of material.
        for id in ["secx", "secd"] {
            let a = gc_drawing::section::section_areas(&g[id]);
            assert_eq!(a.len(), 1, "{id}");
            assert!(
                a[0].closed && (a[0].area - 100.0).abs() < 1e-3,
                "{id}: {a:?}"
            );
            let l = g[id].cut_line.expect("line from the model plane");
            let x = 30.0 - (w.trim_end_matches(" mm").parse::<f64>().unwrap() / 2.0);
            assert!(
                (l[0][0] - x).abs() < 1e-6 && (l[1][0] - x).abs() < 1e-6,
                "{id} {l:?}"
            );
        }
        let dl = gc_drawing::render_sheet(&dr, "s1", &g, &props).unwrap();
        assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
        assert!(dl.texts().any(|t| t == "SCALE 1:1" || t == "SECTION A-A"));
        // The extrude runs down from the sketch: ex.start is the top face
        // (front view y = 100 + 2·5), ex.end the bottom one (100 − 2·5).
        // The flatness leader ends on the bottom face's line…
        let flat = leader_tip(&dl, "flat");
        assert!((flat[1] - 90.0).abs() < 1e-6, "{flat:?}");
        // …and datum A's triangle (model datum on ex.start) on the top one.
        let da = leader_tip(&dl, "dA");
        assert!((da[1] - 110.0).abs() < 1e-6, "{da:?}");
        // The position frame's leader ends on the hole's rim.
        let pos = leader_tip(&dl, "pos");
        let hc = [150.0 + 2.0 * hole.0[0], 200.0 + 2.0 * hole.0[1]];
        let r = ((pos[0] - hc[0]).powi(2) + (pos[1] - hc[1]).powi(2)).sqrt();
        assert!((r - 10.0).abs() < 1e-6, "{pos:?} {hc:?}");
        tips.push((hole.0, pos));
        // DXF: each GD&T callout is one block.
        let dxf = gc_drawing::to_dxf_blocks(&dl);
        for b in ["GDT_FLAT", "GDT_POS", "DATUM_DA"] {
            assert!(dxf.contains(&format!("\n  2\n{b}\n")), "{b}");
        }
    }
    // Widening the plate moves the hole 10 mm left of centre in view space
    // (local x 10 → 0): the frame and its leader moved with it, 20 sheet mm.
    let (h0, p0) = tips[0];
    let (h1, p1) = tips[1];
    assert!(
        (h0[0] - 10.0).abs() < 1e-6 && h1[0].abs() < 1e-6,
        "{h0:?} {h1:?}"
    );
    assert!((p0[0] - p1[0] - 20.0).abs() < 1e-6, "{p0:?} {p1:?}");
}

// ------------------------------------------------------------------ M1: assembly views, broken-out sections

fn translate(x: f64, y: f64, z: f64) -> serde_json::Value {
    json!([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1])
}

/// The plate (40 × 20 × 10, Ø10 hole) in Component `t`, placed twice in
/// assembly `a`: `i1` at the origin, `i2` 20 mm right and 30 mm behind it,
/// plus a suppressed third copy. One explode step lifts `i2` 50 mm; the
/// display state `Plate only` hides it.
fn assembly_doc() -> (Document, String) {
    let mut d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    let plate = gc_features::regen::regenerate_config(&d, "t", None, None)
        .unwrap()
        .bodies[0]
        .id
        .clone();
    let inst = |id: &str, t: serde_json::Value, suppressed: bool| {
        (
            id.to_string(),
            json!({"id": id, "name": id, "kind": "part", "source": {"document": "d", "tab": "t", "part": plate},
                   "transform": t, "fixed": false, "suppressed": suppressed, "hidden": false}),
        )
    };
    let mut asm = gc_core::model::DataTab::default();
    asm.collections.insert(
        "instances".into(),
        [
            inst("i1", translate(0.0, 0.0, 0.0), false),
            inst("i2", translate(20.0, 30.0, 0.0), false),
            inst("i3", translate(500.0, 0.0, 0.0), true),
        ]
        .into_iter()
        .collect(),
    );
    asm.collections.insert(
        "explode_steps".into(),
        [(
            "e1".to_string(),
            json!({"id": "e1", "instances": ["i2"], "translate": [0, 0, 50], "order": "a"}),
        )]
        .into_iter()
        .collect(),
    );
    asm.collections.insert(
        "display_states".into(),
        [(
            "ds1".to_string(),
            json!({"id": "ds1", "name": "Plate only", "hidden": ["i2"]}),
        )]
        .into_iter()
        .collect(),
    );
    d.tabs.insert(
        "a".into(),
        Tab {
            id: "a".into(),
            name: "Asm".into(),
            order: "W".into(),
            kind: TabKind::Assembly(asm),
        },
    );
    (d, plate)
}

fn one_view(kind: serde_json::Value, extra: serde_json::Value) -> gc_drawing::Drawing {
    let mut v = json!({"id": "v", "position": [200, 150], "scale": 1, "kind": kind});
    if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        o.extend(e.clone());
    }
    serde_json::from_value(
        json!({"sheets": [{"id": "s1", "name": "Sheet 1", "size": "a3", "views": [v]}]}),
    )
    .unwrap()
}

#[test]
fn assembly_views_place_parts_and_hide_lines_across_them() {
    let (d, _) = assembly_doc();
    let asm_src = json!({"document": "d", "tab": "a"});
    let front = json!({"type": "base", "source": asm_src, "orientation": "front"});
    let g = sheet_geometry(
        &d,
        &one_view(front.clone(), json!({"show_hidden": true})),
        "s1",
    )
    .unwrap();
    let v = &g["v"];
    // i1 spans x 0..40, i2 20..60: 60 wide, 10 high (the suppressed copy at x 500 is left out).
    let (lo, hi) = extent(v);
    assert!(
        (hi[0] - lo[0] - 60.0).abs() < 1e-3 && (hi[1] - lo[1] - 10.0).abs() < 1e-3,
        "{lo:?} {hi:?}"
    );
    // Edge names carry the instance, so balloons and dimensions tell the parts apart.
    assert!(v.edges.iter().any(|(n, _)| n.starts_with("i1/")));
    assert!(v.edges.iter().any(|(n, _)| n.starts_with("i2/")));
    assert!(!v.edges.iter().any(|(n, _)| n.starts_with("i3/")));
    // i2's left end (model x 20, local -10) is behind i1: drawn hidden, not visible.
    let vertical_at = |pls: &[gc_drawing::Polyline], x: f64| {
        pls.iter().any(|pl| {
            pl.len() >= 2
                && pl.iter().all(|p| (p[0] - x).abs() < 1e-3)
                && (pl[0][1] - pl[pl.len() - 1][1]).abs() > 5.0
        })
    };
    assert!(vertical_at(&v.hidden, -10.0), "i2's hidden end edge");
    assert!(!vertical_at(&v.visible, -10.0));
    // The parts' edge count is the two plates', each named once.
    let names: std::collections::HashSet<&str> = v.edges.iter().map(|(n, _)| n.as_str()).collect();
    assert!(names
        .iter()
        .all(|n| n.starts_with("i1/") || n.starts_with("i2/")));

    // Exploded: i2 rises 50 mm, so the view is 60 high.
    let g = sheet_geometry(
        &d,
        &one_view(front.clone(), json!({"exploded": "all"})),
        "s1",
    )
    .unwrap();
    let (lo, hi) = extent(&g["v"]);
    assert!((hi[1] - lo[1] - 60.0).abs() < 1e-3, "{lo:?} {hi:?}");
    // Half a step: 25 mm.
    let g = sheet_geometry(
        &d,
        &one_view(front.clone(), json!({"exploded": "0.5"})),
        "s1",
    )
    .unwrap();
    let (lo, hi) = extent(&g["v"]);
    assert!((hi[1] - lo[1] - 35.0).abs() < 1e-3, "{lo:?} {hi:?}");

    // A display state that hides i2: only the 40-wide plate.
    let hidden = json!({"type": "base", "source": {"document": "d", "tab": "a", "display_state": "Plate only"}, "orientation": "front"});
    let g = sheet_geometry(&d, &one_view(hidden, json!({})), "s1").unwrap();
    let (lo, hi) = extent(&g["v"]);
    assert!((hi[0] - lo[0] - 40.0).abs() < 1e-3, "{lo:?} {hi:?}");
    let missing = json!({"type": "base", "source": {"document": "d", "tab": "a", "display_state": "nope"}, "orientation": "front"});
    assert!(sheet_geometry(&d, &one_view(missing, json!({})), "s1").is_err());

    // The model box for layout comes from the server too.
    let r = gc_features::views::views_json(
        &d,
        &serde_json::to_value(one_view(front.clone(), json!({}))).unwrap(),
        None,
        &[asm_src],
    )
    .unwrap();
    let bb = &r["bboxes"][0];
    assert!(
        (bb[1][0].as_f64().unwrap() - bb[0][0].as_f64().unwrap() - 60.0).abs() < 1e-6,
        "{bb}"
    );
    // An exploded layout needs the exploded box: 60 high instead of 10.
    let r = gc_features::views::views_json(
        &d,
        &serde_json::to_value(one_view(front, json!({}))).unwrap(),
        None,
        &[json!({"document": "d", "tab": "a", "exploded": "all"})],
    )
    .unwrap();
    let bb = &r["bboxes"][0];
    let dz = bb[1][2].as_f64().unwrap() - bb[0][2].as_f64().unwrap();
    assert!((dz - 60.0).abs() < 1e-3, "exploded box {bb}");
}

#[test]
fn assembly_section_hatches_each_part() {
    let (d, _) = assembly_doc();
    let src = json!({"document": "d", "tab": "a"});
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({"sheets": [{"id": "s1", "name": "S", "size": "a3", "views": [
        {"id": "top", "position": [150, 150], "scale": 1, "kind": {"type": "base", "source": src, "orientation": "top"}},
        // A horizontal cut through model y = 35 in the top view crosses i2 only;
        // one at y = 5 crosses i1 only; through x = 30 (local 0) both.
        {"id": "sec", "position": [150, 60], "scale": 1, "kind": {"type": "section", "parent": "top", "line": [[0, 40], [0, -40]], "label": "A"}}
    ]}]})).unwrap();
    let g = sheet_geometry(&d, &drawing, "s1").unwrap();
    let sec = &g["sec"];
    assert_eq!(sec.hatch.len(), 2, "one region per part");
    let mut bodies = sec.hatch_bodies.clone();
    bodies.sort();
    assert_eq!(bodies, vec!["i1".to_string(), "i2".to_string()]);
    // Both cut faces are 20 × 10 (through x = 30: i1 has its hole at x 25..35, so it is cut through the hole).
    let area = |loops: &[gc_drawing::Polyline]| -> f64 {
        loops
            .iter()
            .map(|l| {
                let n = l.len();
                (0..n)
                    .map(|i| l[i][0] * l[(i + 1) % n][1] - l[(i + 1) % n][0] * l[i][1])
                    .sum::<f64>()
                    / 2.0
            })
            .map(f64::abs)
            .sum()
    };
    let areas: Vec<f64> = sec.hatch.iter().map(|r| area(r)).collect();
    assert!(
        areas.iter().any(|a| (a - 100.0).abs() < 1e-3),
        "i1 through the hole: {areas:?}"
    );
    assert!(
        areas.iter().any(|a| (a - 200.0).abs() < 1e-3),
        "i2 solid at x 30: {areas:?}"
    );
    // Each part's edges keep its instance path, cut edges included, so an
    // assembly section can be dimensioned and ballooned.
    let names: Vec<&String> = sec.edges.iter().map(|(n, _)| n).collect();
    assert!(
        names.iter().any(|n| n.starts_with("i1/")),
        "the hole's rim behind the plane keeps its name: {names:?}"
    );
    for inst in ["i1/", "i2/"] {
        assert!(
            names.iter().any(|n| n.starts_with(&format!("cut:{inst}"))),
            "{inst} cut edges are named: {names:?}"
        );
    }
}

/// A part named in the section's `uncut` is drawn whole: no hatch for it, and
/// its edges in front of the plane are still there.
#[test]
fn assembly_section_leaves_named_parts_uncut() {
    let (d, _) = assembly_doc();
    let src = json!({"document": "d", "tab": "a"});
    let sheet = |uncut: serde_json::Value| -> gc_drawing::Drawing {
        serde_json::from_value(json!({"sheets": [{"id": "s1", "name": "S", "size": "a3", "views": [
            {"id": "top", "position": [150, 150], "scale": 1, "kind": {"type": "base", "source": src, "orientation": "top"}},
            {"id": "sec", "position": [150, 60], "scale": 1, "kind": {"type": "section", "parent": "top", "line": [[0, 40], [0, -40]], "label": "A", "uncut": uncut}}
        ]}]})).unwrap()
    };
    let cut = sheet_geometry(&d, &sheet(json!([])), "s1").unwrap();
    let whole = sheet_geometry(&d, &sheet(json!(["i2"])), "s1").unwrap();
    assert_eq!(cut["sec"].hatch_bodies.len(), 2);
    assert_eq!(whole["sec"].hatch_bodies, vec!["i1".to_string()]);
    let width = |g: &gc_drawing::ViewGeometry| {
        let (lo, hi) = extent(g);
        hi[0] - lo[0]
    };
    assert!(
        width(&whole["sec"]) >= width(&cut["sec"]) - 1e-6,
        "the whole part is at least as wide as its kept half"
    );
    assert!(
        whole["sec"].edges.iter().any(|(n, _)| n.starts_with("i2/")),
        "the uncut part keeps its edge names"
    );
    assert!(
        !whole["sec"]
            .edges
            .iter()
            .any(|(n, _)| n.starts_with("cut:i2/")),
        "and has no cut edges"
    );
}

fn loops_area(loops: &[gc_drawing::Polyline]) -> f64 {
    loops
        .iter()
        .map(|l| {
            let n = l.len();
            ((0..n)
                .map(|i| l[i][0] * l[(i + 1) % n][1] - l[(i + 1) % n][0] * l[i][1])
                .sum::<f64>()
                / 2.0)
                .abs()
        })
        .sum()
}

#[test]
fn broken_out_section_cuts_to_depth_and_hatches_the_floor() {
    let d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    let src = json!({"document": "d", "tab": "t"});
    // Top view (origin the box centre 20, 10, 5): a 10 × 10 window over solid
    // material at model x 5..15, cut 4 mm down.
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({"sheets": [{"id": "s1", "name": "S", "size": "a3", "views": [
        {"id": "top", "position": [150, 200], "scale": 1, "kind": {"type": "base", "source": src, "orientation": "top"},
         "broken_out": [{"region": [[-15, -5], [-5, -5], [-5, 5], [-15, 5]], "depth": 4}]},
        // Depth 0: half way through (y = 10), over solid material at model x 5..15.
        {"id": "mid", "position": [300, 100], "scale": 1, "kind": {"type": "base", "source": src, "orientation": "front"},
         "broken_out": [{"region": [[-15, -5], [-5, -5], [-5, 5], [-15, 5]]}]},
        {"id": "front", "position": [150, 100], "scale": 1, "kind": {"type": "base", "source": src, "orientation": "front"},
         // Over the hole's half of the plate (model x 20..40), as deep as the hole's centre in the top view.
         "broken_out": [{"region": [[0, -10], [20, -10], [20, 10], [0, 10]], "depth": 0,
                         "to": {"view": "top", "target": {"point": [10, 0]}}}]}
    ]}]})).unwrap();
    let g = sheet_geometry(&d, &drawing, "s1").unwrap();
    let top = &g["top"];
    assert_eq!(top.hatch.len(), 1);
    assert!(
        (loops_area(&top.hatch[0]) - 100.0).abs() < 1e-3,
        "{}",
        loops_area(&top.hatch[0])
    );
    // Names survive the cut: the hole circle and the top face's edges.
    assert!(top
        .circles
        .iter()
        .any(|(n, _, r)| n.contains("ex.side.c1") && (r - 5.0).abs() < 1e-6));
    assert!(
        top.edges.iter().any(|(n, _)| n.contains("ex.end")),
        "{:?}",
        top.edges.iter().map(|e| &e.0).collect::<Vec<_>>()
    );
    // The window's floor is drawn: a 10 mm line at local x -15..-5 exists.
    assert!(top
        .visible
        .iter()
        .any(|pl| pl.iter().any(|p| (p[0] + 15.0).abs() < 1e-3)));
    // Front: cut to y = 10 (the hole axis), so the floor is the plate's
    // section there: x 20..40 minus the Ø10 hole, 10 high.
    let front = &g["front"];
    assert_eq!(front.hatch.len(), 1);
    assert!(
        (loops_area(&front.hatch[0]) - 100.0).abs() < 1e-3,
        "{}",
        loops_area(&front.hatch[0])
    );
    assert!((loops_area(&g["mid"].hatch[0]) - 100.0).abs() < 1e-3);
    // Without broken-outs the views have no hatch (older drawings unchanged).
    let plain = sheet_geometry(&d, &drawing_without_broken_out(&drawing), "s1").unwrap();
    assert!(plain.values().all(|g| g.hatch.is_empty()));
}

fn drawing_without_broken_out(d: &gc_drawing::Drawing) -> gc_drawing::Drawing {
    let mut d = d.clone();
    for v in &mut d.sheets[0].views {
        v.broken_out.clear();
    }
    d
}

#[test]
fn arched_surface_loft_and_extrude_are_exact_not_faceted() {
    let arc_sketch = |id: &str, order: &str, plane: &str, r: f64| {
        let g = json!({
            "points": [
                {"id": "c", "x": 0.0, "y": 0.0},
                {"id": "s", "x": -r, "y": 0.0},
                {"id": "e", "x": r, "y": 0.0}
            ],
            "entities": [
                {"type": "arc", "id": "a1", "center": "c", "start": "s", "end": "e", "ccw": false}
            ],
            "constraints": []
        });
        feature(
            id,
            "sketch",
            order,
            vec![("plane", refs(&[plane])), ("geometry", ParamValue::Json(g))],
        )
    };
    let fs = vec![
        arc_sketch("sk1", "A", "plane:front", 50.0),
        feature(
            "pl2",
            "plane",
            "B",
            vec![
                ("base", refs(&["plane:front"])),
                ("offset", ParamValue::Expr("40 mm".into())),
            ],
        ),
        arc_sketch("sk2", "C", "feature:pl2", 35.0),
        feature(
            "s_ex",
            "surface_extrude",
            "D",
            vec![
                ("curves", refs(&["sline:sk1:a1"])),
                ("depth", ParamValue::Expr("30 mm".into())),
            ],
        ),
        feature(
            "s_lf",
            "surface_loft",
            "E",
            vec![("curves", refs(&["sline:sk1:a1", "sline:sk2:a1"]))],
        ),
    ];
    let d = doc(fs.clone(), "100 mm");
    let rg = gc_features::regen::regenerate_config(&d, "t", None, None).unwrap();
    let ex_body = rg.bodies.iter().find(|b| b.id == "s_ex").unwrap();
    let lf_body = rg.bodies.iter().find(|b| b.id == "s_lf").unwrap();
    assert_eq!(
        ex_body.shape.faces().unwrap().len(),
        1,
        "surface_extrude on sketch arc must be 1 smooth face"
    );
    assert_eq!(
        lf_body.shape.faces().unwrap().len(),
        1,
        "surface_loft on sketch arcs must be 1 smooth face, not 32 facets"
    );
    let mut fs_solid = fs;
    let face_ref = format!("face:{}", lf_body.faces[0]);
    fs_solid.push(feature(
        "th",
        "thicken",
        "F",
        vec![
            ("faces", refs(&[&face_ref])),
            ("thickness", ParamValue::Expr("2 mm".into())),
            ("operation", ParamValue::Choice("new".into())),
        ],
    ));
    let d_solid = doc(fs_solid, "100 mm");
    let rg_solid = gc_features::regen::regenerate_config(&d_solid, "t", None, None).unwrap();
    let solid_id = rg_solid
        .bodies
        .iter()
        .find(|b| matches!(b.kind, gc_features::regen::BodyKind::Solid))
        .expect("thickened solid")
        .id
        .clone();
    let src_th = json!({"document": "d", "tab": "t", "part": solid_id});
    let g = sheet_geometry(
        &d_solid,
        &one_view(
            json!({"type": "base", "source": src_th, "orientation": "front"}),
            json!({}),
        ),
        "s1",
    )
    .unwrap();
    assert!(
        g["v"].visible.len() < 12,
        "exact thickened loft must not draw faceted vertical stripes: {:?}",
        g["v"].visible.len()
    );
}

#[test]
fn curved_cylinder_hlr_extrema_within_thousandths_of_mm() {
    let g = json!({
        "points": [{"id": "c", "x": 0.0, "y": 0.0}],
        "entities": [{"type": "circle", "id": "k", "center": "c", "r": 65.0}],
        "constraints": []
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(g)),
            ],
        ),
        feature(
            "cyl",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:k"])),
                ("depth", ParamValue::Expr("20 mm".into())),
            ],
        ),
    ];
    let d = doc(fs, "130 mm");
    let mut dr = drawing();
    dr.sheets[0].views = vec![gc_drawing::View::new(
        "top",
        gc_drawing::ViewKind::Base {
            source: gc_drawing::SourceRef {
                document: "d".into(),
                tab: "t".into(),
                part: None,
                configuration: None,
                version: None,
                flat: false,
                display_state: None,
            },
            orientation: gc_drawing::Orientation::Top,
        },
        [150.0, 150.0],
        1.0,
    )];
    let res = sheet_geometry(&d, &dr, "s1").unwrap();
    let (lo, hi) = extent(&res["top"]);
    assert!(
        (hi[0] - lo[0] - 130.0).abs() < 0.005 && (hi[1] - lo[1] - 130.0).abs() < 0.005,
        "D=130 cylinder HLR extent drifted: w={} h={}",
        hi[0] - lo[0],
        hi[1] - lo[1]
    );
}

#[test]
fn touching_assembly_section_has_outlines_and_distinct_bodies() {
    let mut d = doc(base_features("region:sk:l1+l2+l3+l4"), "40 mm");
    let body = gc_features::regen::regenerate_config(&d, "t", None, None)
        .unwrap()
        .bodies[0]
        .id
        .clone();
    let mut asm = gc_core::model::DataTab::default();
    let inst = |id: &str, tx: f64| {
        (
            id.to_string(),
            json!({"id": id, "name": id, "kind": "part", "source": {"document": "d", "tab": "t", "part": body},
                   "transform": translate(tx, 0.0, 0.0), "fixed": false, "suppressed": false, "hidden": false}),
        )
    };
    asm.collections.insert(
        "instances".into(),
        [inst("i1", 0.0), inst("i2", 40.0)].into_iter().collect(),
    );
    d.tabs.insert(
        "a".into(),
        Tab {
            id: "a".into(),
            name: "Asm".into(),
            order: "W".into(),
            kind: TabKind::Assembly(asm),
        },
    );
    let src = json!({"document": "d", "tab": "a"});
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({"sheets": [{"id": "s1", "name": "S", "size": "a3", "views": [
        {"id": "top", "position": [150, 150], "scale": 1, "kind": {"type": "base", "source": src, "orientation": "top"}},
        {"id": "sec", "position": [150, 60], "scale": 1, "kind": {"type": "section", "parent": "top", "line": [[-50, 0], [50, 0]], "label": "A"}}
    ]}]})).unwrap();
    let g = sheet_geometry(&d, &drawing, "s1").unwrap();
    let sec = &g["sec"];
    assert_eq!(
        sec.hatch.len(),
        2,
        "touching bodies both hatched: {:?}",
        sec.hatch_bodies
    );
    let mut bodies = sec.hatch_bodies.clone();
    bodies.sort();
    assert_eq!(bodies, vec!["i1".to_string(), "i2".to_string()]);
    assert!(
        !sec.visible.is_empty(),
        "section cut outlines must be present"
    );
}

/// The pictorial view of a three-view sheet is drawn shaded in the part's colour
/// (as exercise books print it), in the SVG and the PDF alike.
#[test]
fn shaded_isometric_view_carries_a_coloured_picture() {
    let mut d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    if let Some(TabKind::PartStudio(ps)) = d.tabs.get_mut("t").map(|t| &mut t.kind) {
        let parts = ps.collections.entry("parts".into()).or_default();
        for id in ["ex", "ex.body", "body:ex"] {
            parts.insert(id.into(), json!({"material": "Brass"}));
        }
    }
    let src = json!({"document": "d", "tab": "t"});
    let dw: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [
                {"id":"front","position":[100,200],"scale":2,"kind":{"type":"base","source":src,"orientation":"front"}},
                {"id":"iso","position":[300,200],"scale":2,"shaded":true,
                 "kind":{"type":"projected","parent":"front","direction":"up_right"}},
                {"id":"plain","position":[300,80],"scale":2,
                 "kind":{"type":"projected","parent":"front","direction":"down_right"}}
            ]
        }]
    }))
    .unwrap();
    let g = sheet_geometry(&d, &dw, "s1").unwrap();
    assert!(g["front"].shade.is_none() && g["plain"].shade.is_none());
    let img = g["iso"].shade.as_ref().expect("shaded picture");
    // The picture covers the view's outline.
    let (lo, hi) = extent(&g["iso"]);
    assert!(
        img.min[0] <= lo[0] + 1e-6 && img.min[1] <= lo[1] + 1e-6,
        "{img:?} {lo:?}"
    );
    assert!(
        img.max[0] >= hi[0] - 1e-6 && img.max[1] >= hi[1] - 1e-6,
        "{hi:?}"
    );
    assert!(img.png.len() > 1000);

    let props = gc_drawing::PropertyMap::default();
    let list = gc_drawing::render_sheet(&dw, "s1", &g, &props).unwrap();
    assert!(list.warnings.is_empty(), "{:?}", list.warnings);
    let images = list
        .items
        .iter()
        .filter(|i| matches!(i, gc_drawing::Item::Image { .. }))
        .count();
    assert_eq!(images, 1);
    let svg = gc_drawing::to_svg(&list, [420.0, 297.0]);
    assert!(svg.contains("data:image/png;base64,"));
    let pdf = gc_drawing::to_pdf(&[(list, [420.0, 297.0])]);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Subtype /Image") && text.contains("/Im0 Do"));
    if let Ok(dir) = std::env::var("GC_SHADE_OUT") {
        std::fs::write(format!("{dir}/shade.svg"), svg).unwrap();
        std::fs::write(format!("{dir}/shade.pdf"), &pdf).unwrap();
    }
}

/// A section's geometry is named, so it can be dimensioned: edges the cut
/// left keep the model's names, and a line the plane makes on a face is
/// `cut:<face>`: the hole's wall shows as two named lines Ø10 apart.
#[test]
fn section_edges_and_faces_are_named() {
    let d = doc(base_features("region:sk:l1+l2+l3+l4-c1"), "40 mm");
    let g = sheet_geometry(&d, &drawing(), "s1").unwrap();
    let sec = &g["sec"];
    let wall: Vec<&(String, gc_drawing::Polyline)> = sec
        .edges
        .iter()
        // The plane through the axis meets the wall's own seam on one side,
        // which keeps its model name; the other line is the cut's.
        .filter(|(n, _)| n == "cut:ex.side.c1" || n == "ex.side.c1")
        .collect();
    assert_eq!(
        wall.len(),
        2,
        "the hole wall is cut twice: {:?}",
        sec.edges.iter().map(|(n, _)| n).collect::<Vec<_>>()
    );
    assert_ne!(wall[0].0, wall[1].0, "each cut line has its own name");
    let x = |l: &gc_drawing::Polyline| l.iter().map(|p| p[0]).sum::<f64>() / l.len() as f64;
    assert!(
        ((x(&wall[0].1) - x(&wall[1].1)).abs() - 10.0).abs() < 1e-3,
        "the wall lines are the hole's diameter apart"
    );
    assert!(
        sec.edges.iter().any(|(n, _)| !n.starts_with("cut:")),
        "edges behind the plane keep the model's names"
    );
    assert!(
        sec.faces.iter().any(|f| f.id.contains("ex.side.c1")),
        "faces are named: {:?}",
        sec.faces.iter().map(|f| &f.id).collect::<Vec<_>>()
    );
}
