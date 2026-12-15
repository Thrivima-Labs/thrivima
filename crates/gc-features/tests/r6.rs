//! Round 6 modelling: 3D sketches, helix and spiral, composite curves, Pipe,
//! frames, Split part, Derived, in-context references, merged coplanar faces
//! (F15) and vertex points.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, regenerate_config, to_json, with_sources, Regen, Sources};
use serde_json::json;
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::sync::Arc;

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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

fn studio(features: &[Feature]) -> PartStudio {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f.clone());
    }
    ps
}

fn tab(id: &str, name: &str, order: &str, ps: PartStudio) -> Tab {
    Tab {
        id: id.into(),
        name: name.into(),
        order: order.into(),
        kind: TabKind::PartStudio(ps),
    }
}

fn doc(features: &[Feature]) -> Document {
    let mut d = Document::new("d", "test");
    d.tabs
        .insert("t".into(), tab("t", "PS", "V", studio(features)));
    d
}

fn regen(fs: &[Feature]) -> Regen {
    regenerate(&doc(fs), "t", None).unwrap()
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn ok(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
}

fn sketch(id: &str, order: &str, plane: &str, geometry: serde_json::Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&[plane])),
            ("geometry", ParamValue::Json(geometry)),
        ],
    )
}

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},
            {"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}

fn block(id: &str, order: &str, x0: f64, y0: f64, x1: f64, y1: f64, depth: &str) -> Vec<Feature> {
    let sk = format!("{id}_sk");
    let s = sketch(&sk, &format!("{order}0"), "plane:top", rect(x0, y0, x1, y1));
    let rg = regen(std::slice::from_ref(&s));
    let region = format!("region:{sk}:{}", rg.sketches[&sk].regions[0].id);
    vec![
        s,
        feature(
            id,
            "extrude",
            &format!("{order}1"),
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("depth", expr(depth)),
            ],
        ),
    ]
}

fn sketch3d(id: &str, order: &str, g: serde_json::Value) -> Feature {
    feature(
        id,
        "sketch3d",
        order,
        vec![("geometry", ParamValue::Json(g))],
    )
}

#[test]
fn pipe_along_a_3d_sketch_with_bends() {
    // An L in space: 100 up, then 80 along X, with a 20 mm bend.
    let s3 = sketch3d(
        "s3",
        "A",
        json!({
            "points": [{"id":"p1","x":0,"y":0,"z":0},{"id":"p2","x":0,"y":0,"z":100},{"id":"p3","x":80,"y":0,"z":100}],
            "entities": [{"id":"l1","type":"line","points":["p1","p2"]},{"id":"l2","type":"line","points":["p2","p3"]}],
            "constraints": [], "bend_radius": 20
        }),
    );
    let pipe = feature(
        "pp",
        "pipe",
        "B",
        vec![
            ("path", refs(&["curve:s3"])),
            ("diameter", expr("6 mm")),
            ("operation", choice("new")),
        ],
    );
    let rg = regen(&[s3, pipe]);
    ok(&rg);
    // Path length: 80 + 60 straight plus a quarter circle of R20.
    let len = 80.0 + 60.0 + PI * 20.0 / 2.0;
    let want = PI * 9.0 * len;
    let v = volume(&rg);
    assert!((v - want).abs() / want < 2e-3, "{v} vs {want}");
    let j = to_json(&rg, 0.0);
    let curves = j["curves"].as_array().unwrap();
    assert_eq!(curves.len(), 3, "two lines and the bend");
    assert!(curves.iter().any(|c| c["ref"] == "curve:s3:l1~l2"));
}

#[test]
fn a_3d_sketch_point_sits_on_a_model_vertex_and_follows_it() {
    for w in [40.0, 60.0] {
        let mut fs = block("ex", "A", 0.0, 0.0, w, 20.0, "10 mm");
        let rg = regen(&fs);
        let corner = gc_features::regen::vertex_names(&rg.bodies[0])
            .into_iter()
            .find(|v| {
                (v.point[0] - w).abs() < 1e-9
                    && (v.point[1] - 20.0).abs() < 1e-9
                    && (v.point[2] - 10.0).abs() < 1e-9
            })
            .expect("the top far corner");
        fs.push(sketch3d(
            "s3",
            "B",
            json!({
                "points": [{"id":"p1","x":0,"y":0,"z":50},{"id":"p2","x":0,"y":0,"z":0}],
                "entities": [{"id":"l1","type":"line","points":["p1","p2"]}],
                "constraints": [{"type":"coincident","p":"p2","ref":format!("vertex:{}", corner.name)}]
            }),
        ));
        let rg = regen(&fs);
        ok(&rg);
        let j = to_json(&rg, 0.0);
        let p2 = &j["r6"]["points3"]["s3"]["p2"];
        assert_eq!(p2, &json!([w, 20.0, 10.0]), "w = {w}");
    }
}

#[test]
fn on_curve_keeps_its_fraction_of_a_straight_edge() {
    let mut fs = block("ex", "A", 0.0, 0.0, 100.0, 20.0, "10 mm");
    let rg = regen(&fs);
    let names = gc_features::regen::edge_names(&rg.bodies[0]);
    let edges = rg.bodies[0].shape.edges().unwrap();
    let (i, _) = edges
        .iter()
        .enumerate()
        .find(|(_, e)| {
            e.start[1].abs() < 1e-9
                && e.end[1].abs() < 1e-9
                && e.start[2].abs() < 1e-9
                && e.end[2].abs() < 1e-9
        })
        .expect("the bottom front edge");
    fs.push(sketch3d(
        "s3",
        "B",
        json!({
            "points": [{"id":"p1","x":0,"y":0,"z":0}],
            "entities": [],
            "constraints": [{"type":"on_curve","p":"p1","ref":format!("edge:{}", names[i]),"t":0.25}]
        }),
    ));
    let rg = regen(&fs);
    let p = &to_json(&rg, 0.0)["r6"]["points3"]["s3"]["p1"];
    assert_eq!(p, &json!([25.0, 0.0, 0.0]));
}

#[test]
fn spring_from_a_helix_and_a_flat_spiral() {
    let helix = feature(
        "hx",
        "helix",
        "A",
        vec![
            ("axis", refs(&["axis:z"])),
            ("radius", expr("15 mm")),
            ("pitch", expr("8 mm")),
            ("turns", expr("4")),
        ],
    );
    let pipe = feature(
        "pp",
        "pipe",
        "B",
        vec![("path", refs(&["curve:hx"])), ("diameter", expr("2 mm"))],
    );
    let rg = regen(&[helix.clone(), pipe]);
    ok(&rg);
    let len = 4.0 * (2.0 * PI * 15.0f64).hypot(8.0);
    let want = PI * len;
    assert!(
        (volume(&rg) - want).abs() / want < 5e-3,
        "{} vs {want}",
        volume(&rg)
    );
    let bb = rg.bodies[0].shape.bounding_box_fast().unwrap().unwrap();
    // 4 turns of 8 mm, plus up to the wire's radius at each end.
    let h = bb.max[2] - bb.min[2];
    assert!(h > 32.0 && h < 35.5, "height {h}");
    let spiral = feature(
        "sp",
        "helix",
        "C",
        vec![
            ("type", choice("spiral")),
            ("radius", expr("5 mm")),
            ("pitch", expr("4 mm")),
            ("turns", expr("3")),
        ],
    );
    let rg = regen(&[spiral]);
    ok(&rg);
    let e = &rg.bodies;
    assert!(e.is_empty());
    let j = to_json(&rg, 0.0);
    assert_eq!(j["curves"][0]["ref"], "curve:sp:helix");
}

#[test]
fn composite_curve_joins_a_sketch_line_and_a_3d_line_for_a_sweep() {
    let s = sketch(
        "sk",
        "A",
        "plane:top",
        json!({"points":[{"id":"a","x":0,"y":0},{"id":"b","x":50,"y":0}],"entities":[{"type":"line","id":"l1","p1":"a","p2":"b"}],"constraints":[]}),
    );
    let s3 = sketch3d(
        "s3",
        "B",
        json!({"points":[{"id":"p1","x":50,"y":0,"z":0},{"id":"p2","x":50,"y":0,"z":40}],"entities":[{"id":"l1","type":"line","points":["p1","p2"]}],"constraints":[]}),
    );
    let cc = feature(
        "cc",
        "composite_curve",
        "C",
        vec![("curves", refs(&["sline:sk:l1", "curve:s3:l1"]))],
    );
    let pipe = feature(
        "pp",
        "pipe",
        "D",
        vec![
            ("path", refs(&["curve:cc"])),
            ("diameter", expr("4 mm")),
            ("hollow", ParamValue::Bool(true)),
            ("wall", expr("1 mm")),
        ],
    );
    let rg = regen(&[s, s3, cc, pipe]);
    ok(&rg);
    // A sharp corner: the tube volume is close to (area × length), within the corner's overlap.
    let want = PI * (4.0 - 1.0) * 90.0;
    assert!(
        (volume(&rg) - want).abs() / want < 0.05,
        "{} vs {want}",
        volume(&rg)
    );
}

fn rect_path_sketch() -> Feature {
    sketch("fr", "A", "plane:top", rect(0.0, 0.0, 300.0, 200.0))
}

#[test]
fn a_mitred_2020_frame_has_four_members_with_45_degree_cuts() {
    let frame = feature(
        "fm",
        "frame",
        "B",
        vec![
            (
                "path",
                refs(&["sline:fr:l1", "sline:fr:l2", "sline:fr:l3", "sline:fr:l4"]),
            ),
            ("profile", choice("2020")),
            ("corner", choice("miter")),
        ],
    );
    let rg = regen(&[rect_path_sketch(), frame]);
    ok(&rg);
    assert_eq!(rg.bodies.len(), 4);
    let j = to_json(&rg, 0.0);
    let m = &j["members"];
    let lens: Vec<f64> = rg
        .bodies
        .iter()
        .map(|b| m[&b.id]["length"].as_f64().unwrap())
        .collect();
    assert_eq!(lens, vec![320.0, 220.0, 320.0, 220.0]);
    for b in &rg.bodies {
        assert_eq!(m[&b.id]["angles"], json!([45.0, 45.0]));
        assert_eq!(m[&b.id]["label"], "2020 extrusion");
    }
    // Members touch but do not overlap: the total is the profile area times the centre-line length.
    let profile_area = rg.bodies[0].shape.volume().unwrap() / 300.0; // a mitred member has the centre-line length's volume
    let total: f64 = volume(&rg);
    assert!(
        (total - profile_area * 1000.0).abs() / total < 1e-6,
        "{total}"
    );
}

#[test]
fn butt_joints_and_square_tube() {
    let frame = feature(
        "fm",
        "frame",
        "B",
        vec![
            (
                "path",
                refs(&["sline:fr:l1", "sline:fr:l2", "sline:fr:l3", "sline:fr:l4"]),
            ),
            ("profile", choice("square_tube")),
            ("size", expr("30 mm")),
            ("wall", expr("2 mm")),
            ("corner", choice("butt")),
        ],
    );
    let rg = regen(&[rect_path_sketch(), frame]);
    ok(&rg);
    let j = to_json(&rg, 0.0);
    let lens: Vec<f64> = rg
        .bodies
        .iter()
        .map(|b| j["members"][&b.id]["length"].as_f64().unwrap())
        .collect();
    // l1 runs through both its corners; l2 and l4 stop at l1 and l3 (one runs through, one stops).
    assert_eq!(lens[0], 330.0, "{lens:?}");
    assert_eq!(
        lens.iter().sum::<f64>(),
        330.0 + 185.0 + 300.0 + 185.0,
        "{lens:?}"
    );
    // No two members overlap.
    let area = 30.0 * 30.0 - 26.0 * 26.0;
    let want = area * (lens.iter().sum::<f64>());
    assert!(
        (volume(&rg) - want).abs() / want < 1e-6,
        "{} vs {want}",
        volume(&rg)
    );
}

#[test]
fn split_part_keeps_the_id_on_the_back_piece() {
    let mut fs = block("ex", "A", 0.0, 0.0, 100.0, 20.0, "10 mm");
    fs.push(feature(
        "pl",
        "plane",
        "B",
        vec![
            ("reference", refs(&["plane:right"])),
            ("offset", expr("30 mm")),
        ],
    ));
    fs.push(feature(
        "sp",
        "split",
        "C",
        vec![
            ("bodies", refs(&["body:ex"])),
            ("tool", refs(&["feature:pl"])),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let ids: Vec<&str> = rg.bodies.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, vec!["ex", "ex.sp"]);
    let v: Vec<f64> = rg
        .bodies
        .iter()
        .map(|b| (b.shape.volume().unwrap() * 1e6).round() / 1e6)
        .collect();
    assert_eq!(v, vec![30.0 * 200.0, 70.0 * 200.0]);
    fs[3] = feature(
        "sp",
        "split",
        "C",
        vec![
            ("bodies", refs(&["body:ex"])),
            ("tool", refs(&["feature:pl"])),
            ("keep", choice("front")),
        ],
    );
    let rg = regen(&fs);
    assert_eq!(rg.bodies.len(), 1);
    assert_eq!(rg.bodies[0].id, "ex");
    assert!((rg.bodies[0].shape.volume().unwrap() - 14000.0).abs() < 1e-6);
}

fn two_studios(source: &[Feature], derived_params: Vec<(&str, ParamValue)>) -> Document {
    let mut d = Document::new("d", "test");
    d.tabs
        .insert("src".into(), tab("src", "Motor", "A", studio(source)));
    let der = feature("dv", "derived", "A", derived_params);
    d.tabs
        .insert("t".into(), tab("t", "Plate", "B", studio(&[der])));
    d
}

#[test]
fn derived_parts_follow_their_source_and_loops_are_refused() {
    let mut d = two_studios(
        &block("ex", "A", 0.0, 0.0, 42.0, 42.0, "len"),
        vec![("tab", text("src"))],
    );
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("src").unwrap().kind {
        ps.variables.insert("len".into(), "48 mm".into());
        ps.configurations.insert(
            "short".into(),
            BTreeMap::from([("len".to_string(), "40 mm".to_string())]),
        );
    }
    let rg = regenerate(&d, "t", None).unwrap();
    ok(&rg);
    assert_eq!(rg.bodies[0].id, "dv.ex");
    assert!(rg.bodies[0].faces.iter().all(|f| f.starts_with("dv.")));
    assert!((volume(&rg) - 42.0 * 42.0 * 48.0).abs() < 1e-6);
    let data = &rg.status["dv"].data.as_ref().unwrap();
    assert_eq!(data["parts"][0]["id"], "ex");
    assert_eq!(data["configurations"], json!(["short"]));
    // The configuration is a parameter of the derived feature.
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
        ps.features
            .get_mut("dv")
            .unwrap()
            .params
            .insert("configuration".into(), text("short"));
    }
    let rg = regenerate(&d, "t", None).unwrap();
    assert!((volume(&rg) - 42.0 * 42.0 * 40.0).abs() < 1e-6);
    // A loop: the source derives from the plate.
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("src").unwrap().kind {
        ps.features.insert(
            "back".into(),
            feature("back", "derived", "Z", vec![("tab", text("t"))]),
        );
    }
    let rg = regenerate(&d, "t", None).unwrap();
    let err = rg.status["dv"].message.clone().unwrap_or_default();
    assert!(
        rg.status["dv"].status == "warning" || err.contains("itself"),
        "{:?}",
        rg.status["dv"]
    );
    let rg = regenerate(&d, "src", None).unwrap();
    assert_eq!(
        rg.status["back"].status, "warning",
        "{:?}",
        rg.status["back"]
    );
}

#[test]
fn derived_from_another_document_needs_it_in_the_sources() {
    let mut other = Document::new("other", "Motors");
    other.tabs.insert(
        "m".into(),
        tab(
            "m",
            "NEMA",
            "A",
            studio(&block("ex", "A", 0.0, 0.0, 10.0, 10.0, "10 mm")),
        ),
    );
    let d = two_studios(
        &[],
        vec![
            ("document", text("other")),
            ("version", text("v1")),
            ("tab", text("m")),
        ],
    );
    let rg = regenerate(&d, "t", None).unwrap();
    assert_eq!(rg.status["dv"].status, "error");
    let mut sources = Sources::new();
    sources.insert(
        gc_features::regen::source_key("other", "v1"),
        Arc::new(other),
    );
    let rg = with_sources(&sources, || regenerate(&d, "t", None)).unwrap();
    ok(&rg);
    assert!((volume(&rg) - 1000.0).abs() < 1e-6);
    assert_eq!(
        gc_features::regen::derived_sources(&d),
        vec![("other".to_string(), "v1".to_string())]
    );
}

#[test]
fn derived_sketch_regions_can_be_extruded() {
    let src = vec![sketch("sk", "A", "plane:top", rect(0.0, 0.0, 30.0, 10.0))];
    let mut d = two_studios(
        &src,
        vec![
            ("tab", text("src")),
            ("sketches", ParamValue::Json(json!(["sk"]))),
        ],
    );
    let rg = regenerate(&d, "t", None).unwrap();
    let region = format!("region:dv.sk:{}", rg.sketches["dv.sk"].regions[0].id);
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
        ps.features.insert(
            "ex".into(),
            feature(
                "ex",
                "extrude",
                "B",
                vec![
                    ("profiles", refs(&[&region])),
                    ("operation", choice("new")),
                    ("depth", expr("5 mm")),
                ],
            ),
        );
    }
    let rg = regenerate(&d, "t", None).unwrap();
    ok(&rg);
    assert!((volume(&rg) - 1500.0).abs() < 1e-6);
}

#[test]
fn f15_multi_region_extrude_has_one_top_face_and_old_names_resolve() {
    // A rectangle and an overlapping circle: three regions extruded together.
    let g = json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":60,"y":0},{"id":"c","x":60,"y":40},{"id":"d","x":0,"y":40},{"id":"k","x":60,"y":20}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
            {"type":"circle","id":"ci","center":"k","r":15}
        ],
        "constraints": []
    });
    let s = sketch("sk", "A", "plane:top", g);
    let rg = regen(std::slice::from_ref(&s));
    let regions: Vec<String> = rg.sketches["sk"]
        .regions
        .iter()
        .map(|r| format!("region:sk:{}", r.id))
        .collect();
    assert_eq!(regions.len(), 3);
    let rr: Vec<&str> = regions.iter().map(String::as_str).collect();
    let ex = feature(
        "ex",
        "extrude",
        "B",
        vec![
            ("profiles", refs(&rr)),
            ("operation", choice("new")),
            ("depth", expr("8 mm")),
        ],
    );
    let rg = regen(&[s.clone(), ex.clone()]);
    ok(&rg);
    let b = &rg.bodies[0];
    let tops: Vec<&String> = b.faces.iter().filter(|f| f.starts_with("ex.end")).collect();
    assert_eq!(tops, vec!["ex.end"], "{:?}", b.faces);
    // The bottom keeps its meaningful name too.
    assert!(b.faces.iter().any(|f| f == "ex.start"), "{:?}", b.faces);
    // A sketch on a piece's old name (what older documents stored) lands on the merged face.
    let aliases = to_json(&rg, 0.0)["r6"]["aliases"].clone();
    let old = aliases
        .as_object()
        .unwrap()
        .iter()
        .find(|(_, v)| *v == "ex.end")
        .map(|(k, _)| k.clone())
        .expect("an alias of the top");
    let probe = sketch(
        "p",
        "C",
        &format!("face:{old}"),
        json!({"points":[],"entities":[],"constraints":[]}),
    );
    let rg = regen(&[s, ex, probe]);
    assert_eq!(rg.status["p"].status, "ok", "{:?}", rg.status["p"]);
    assert!((rg.sketches["p"].frame.origin[2] - 8.0).abs() < 1e-9);
}

#[test]
fn three_point_plane_through_model_vertices() {
    let mut fs = block("ex", "A", 0.0, 0.0, 40.0, 20.0, "10 mm");
    let rg = regen(&fs);
    let vs = gc_features::regen::vertex_names(&rg.bodies[0]);
    let top: Vec<String> = vs
        .iter()
        .filter(|v| (v.point[2] - 10.0).abs() < 1e-9)
        .map(|v| format!("vertex:{}", v.name))
        .collect();
    assert!(top.len() >= 3);
    fs.push(feature(
        "pl",
        "plane",
        "B",
        vec![
            ("method", choice("three_point")),
            ("points", refs(&[&top[0], &top[1], &top[2]])),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    assert!((rg.planes["pl"].origin[2] - 10.0).abs() < 1e-9);
}

/// A context with one face, one circle and one line of another part, in this studio's coordinates.
fn context(z: f64) -> serde_json::Value {
    json!({
        "name": "Arm", "assembly": "asm", "instance": "plate1",
        "refs": {
            "face": {"instance":"m1","ref":"face:x","geom":{"type":"plane","origin":[5.0,5.0,z],"normal":[0.0,0.0,1.0]}},
            "hole": {"instance":"m1","ref":"edge:y","geom":{"type":"circle","center":[15.5,15.5,z],"axis":[0.0,0.0,1.0],"radius":1.5}},
            "edge": {"instance":"m1","ref":"edge:z","geom":{"type":"line","start":[-21.0,-21.0,z],"end":[21.0,-21.0,z]}}
        }
    })
}

#[test]
fn in_context_sketch_plane_projection_and_hole_follow_the_snapshot() {
    for z in [48.0, 40.0] {
        let g = json!({
            "points": [{"id":"a","x":-21,"y":-21},{"id":"b","x":21,"y":-21},{"id":"c","x":21,"y":21},{"id":"d","x":-21,"y":21}],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
            ],
            "constraints": [],
            "projections": [{"ref":"ctx:c1:edge","line":"l1"}]
        });
        let s = sketch("sk", "A", "ctx:c1:face", g);
        let mut ps = studio(std::slice::from_ref(&s));
        ps.collections.insert(
            "contexts".into(),
            BTreeMap::from([("c1".to_string(), context(z))]),
        );
        let mut d = Document::new("d", "test");
        d.tabs
            .insert("t".into(), tab("t", "Plate", "A", ps.clone()));
        let rg = regenerate(&d, "t", None).unwrap();
        ok(&rg);
        let sk = &rg.sketches["sk"];
        assert!(
            (sk.frame.origin[2] - z).abs() < 1e-9 && sk.frame.origin[0].abs() < 1e-9,
            "{:?}",
            sk.frame
        );
        // The projected line pinned l1 onto the motor's edge.
        let a = sk.frame.to_world(sk.point("a").unwrap());
        assert!(
            (a[1] + 21.0).abs() < 1e-6 && (a[2] - z).abs() < 1e-9,
            "{a:?}"
        );
        // Extrude the plate down 5 mm and drill the captured hole.
        let region = format!("region:sk:{}", sk.regions[0].id);
        ps.features.insert(
            "ex".into(),
            feature(
                "ex",
                "extrude",
                "B",
                vec![
                    ("profiles", refs(&[&region])),
                    ("operation", choice("new")),
                    ("depth", expr("5 mm")),
                    ("flip", ParamValue::Bool(true)),
                ],
            ),
        );
        ps.features.insert(
            "ho".into(),
            feature(
                "ho",
                "hole",
                "C",
                vec![
                    ("points", refs(&["ctx:c1:hole"])),
                    ("type", choice("drilled")),
                    ("diameter", expr("3 mm")),
                    ("end", choice("through_all")),
                ],
            ),
        );
        d.tabs.insert("t".into(), tab("t", "Plate", "A", ps));
        let rg = regenerate(&d, "t", None).unwrap();
        ok(&rg);
        assert_eq!(rg.holes.len(), 1);
        assert!(
            (rg.holes[0].point[2] - z).abs() < 1e-6,
            "{:?}",
            rg.holes[0].point
        );
        let bb = rg.bodies[0].shape.bounding_box_fast().unwrap().unwrap();
        assert!(
            (bb.max[2] - z).abs() < 1e-3 && (bb.min[2] - (z - 5.0)).abs() < 1e-3,
            "{bb:?}"
        );
    }
}

#[test]
fn a_deleted_context_reference_is_an_error_not_a_crash() {
    let s = sketch(
        "sk",
        "A",
        "ctx:gone:face",
        json!({"points":[],"entities":[],"constraints":[]}),
    );
    let rg = regen(&[s]);
    assert_eq!(rg.status["sk"].status, "error");
    assert!(rg.status["sk"]
        .message
        .as_deref()
        .unwrap_or("")
        .contains("context"));
}

#[test]
fn configurations_rebuild_with_r6_features() {
    let fs = block("ex", "A", 0.0, 0.0, 10.0, 10.0, "h");
    let mut d = doc(&fs);
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
        ps.variables.insert("h".into(), "10 mm".into());
        ps.configurations.insert(
            "tall".into(),
            BTreeMap::from([("h".to_string(), "20 mm".to_string())]),
        );
    }
    let rg = regenerate_config(&d, "t", None, Some("tall")).unwrap();
    assert!((volume(&rg) - 2000.0).abs() < 1e-6);
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration with inputs outside the feature list: a Derived
/// part follows edits of its source tab, and an in-context sketch follows its
/// snapshot; every result equals a full rebuild.
#[test]
fn incremental_follows_derived_sources_and_contexts() {
    let mut src = block("ex", "A", 0.0, 0.0, 42.0, 42.0, "len");
    let mut d = two_studios(&src, vec![("tab", text("src"))]);
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("src").unwrap().kind {
        ps.variables.insert("len".into(), "48 mm".into());
    }
    if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind {
        for f in block("cap", "B", 0.0, 0.0, 10.0, 10.0, "60 mm") {
            ps.features.insert(f.id.clone(), f);
        }
    }
    ok(&regen_doc(&d));
    let r = incremental::compare(&d, "t", None, None, "derived: first");
    assert_eq!(r.cache, "miss");
    assert_eq!(
        incremental::compare(&d, "t", None, None, "derived: again").cache,
        "hit"
    );
    // The source's variable changes: nothing may be reused.
    let mut d2 = d.clone();
    if let TabKind::PartStudio(ps) = &mut d2.tabs.get_mut("src").unwrap().kind {
        ps.variables.insert("len".into(), "50 mm".into());
    }
    assert_eq!(
        incremental::compare(&d2, "t", None, None, "derived: source variable").features_reused,
        0
    );
    // A source feature changes.
    src[1].params.insert("depth".into(), expr("30 mm"));
    let mut d3 = d.clone();
    if let TabKind::PartStudio(ps) = &mut d3.tabs.get_mut("src").unwrap().kind {
        ps.features.insert("ex".into(), src[1].clone());
    }
    assert_eq!(
        incremental::compare(&d3, "t", None, None, "derived: source feature").features_reused,
        0
    );
    assert_eq!(
        incremental::compare(&d, "t", None, None, "derived: back").cache,
        "hit"
    );
    incremental::check(&d, "t", &[]);

    // In context: the snapshot moves the sketch plane.
    let g = json!({
        "points": [{"id":"a","x":-21,"y":-21},{"id":"b","x":21,"y":-21},{"id":"c","x":21,"y":21},{"id":"d","x":-21,"y":21}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": [],
        "projections": [{"ref":"ctx:c1:edge","line":"l1"}]
    });
    let s = sketch("sk", "A", "ctx:c1:face", g);
    let mut ps = studio(std::slice::from_ref(&s));
    ps.collections.insert(
        "contexts".into(),
        BTreeMap::from([("c1".to_string(), context(48.0))]),
    );
    let mut d = Document::new("d", "test");
    d.tabs
        .insert("t".into(), tab("t", "Plate", "A", ps.clone()));
    let rg = regen_doc(&d);
    let region = format!("region:sk:{}", rg.sketches["sk"].regions[0].id);
    ps.features.insert(
        "ex".into(),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("depth", expr("5 mm")),
                ("flip", ParamValue::Bool(true)),
            ],
        ),
    );
    ps.features.insert(
        "ho".into(),
        feature(
            "ho",
            "hole",
            "C",
            vec![
                ("points", refs(&["ctx:c1:hole"])),
                ("type", choice("drilled")),
                ("diameter", expr("3 mm")),
                ("end", choice("through_all")),
            ],
        ),
    );
    d.tabs
        .insert("t".into(), tab("t", "Plate", "A", ps.clone()));
    ok(&regen_doc(&d));
    incremental::compare(&d, "t", None, None, "context: first");
    ps.collections.insert(
        "contexts".into(),
        BTreeMap::from([("c1".to_string(), context(40.0))]),
    );
    let mut d2 = d.clone();
    d2.tabs.insert("t".into(), tab("t", "Plate", "A", ps));
    let r = incremental::compare(&d2, "t", None, None, "context: snapshot moved");
    assert_eq!(r.features_reused, 0);
    incremental::check(&d, "t", &[]);
}

fn regen_doc(d: &Document) -> Regen {
    regenerate(d, "t", None).unwrap()
}
