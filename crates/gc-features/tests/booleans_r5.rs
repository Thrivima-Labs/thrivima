//! Booleans that silently did nothing (R5 F12, F17) and the warning that
//! now reports a feature which removed or added no material.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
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
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

fn doc(features: &[Feature]) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f.clone());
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

fn regen(fs: &[Feature]) -> Regen {
    regenerate(&doc(fs), "t", None).unwrap()
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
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

fn only_region(rg: &Regen, sk: &str) -> String {
    let regions = &rg.sketches[sk].regions;
    assert_eq!(regions.len(), 1, "{sk} has {} regions", regions.len());
    format!("region:{sk}:{}", regions[0].id)
}

fn extrude(id: &str, order: &str, region: &str, op: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[region])),
            ("operation", choice(op)),
            ("depth", expr(depth)),
        ],
    )
}

/// The Upper Arm's slot: end centres (0,0) and (len,0), width 44, end arcs R22.
fn slot(len: f64) -> serde_json::Value {
    json!({
        "points": [
            {"id":"c0","x":0,"y":0},{"id":"c1","x":len,"y":0},
            {"id":"p1","x":0,"y":-22},{"id":"p2","x":len,"y":-22},
            {"id":"p3","x":len,"y":22},{"id":"p4","x":0,"y":22}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"p1","p2":"p2"},
            {"type":"arc","id":"a1","center":"c1","start":"p2","end":"p3"},
            {"type":"line","id":"l2","p1":"p3","p2":"p4"},
            {"type":"arc","id":"a0","center":"c0","start":"p4","end":"p1"}
        ],
        "constraints": [
            {"type":"fix","p":"c0","x":0,"y":0},{"type":"fix","p":"c1","x":len,"y":0},
            {"type":"fix","p":"p1","x":0,"y":-22},{"type":"fix","p":"p2","x":len,"y":-22},
            {"type":"fix","p":"p3","x":len,"y":22},{"type":"fix","p":"p4","x":0,"y":22}
        ]
    })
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

fn circle_at(x: f64, y: f64, r: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"k","x":x,"y":y}],
        "entities": [{"type":"circle","id":"c","center":"k","r":r}],
        "constraints": []
    })
}

fn point_at(x: f64, y: f64) -> serde_json::Value {
    json!({ "points": [{"id":"h","x":x,"y":y}], "entities": [], "constraints": [] })
}

/// Base part: the slot (or a block) extruded 24 mm up from Top.
fn base(slot_part: bool) -> Vec<Feature> {
    let geom = if slot_part {
        slot(200.0)
    } else {
        rect(-30.0, -20.0, 30.0, 20.0)
    };
    let s = sketch("sk", "A", "plane:top", geom);
    let rg = regen(std::slice::from_ref(&s));
    let region = only_region(&rg, "sk");
    vec![s, extrude("ex", "B", &region, "new", "24 mm")]
}

/// Sketch-plane coordinates of a world point, for a sketch on `plane` after `fs`.
fn plane_coords(fs: &[Feature], plane: &str, world: [f64; 3]) -> [f64; 2] {
    let mut probe = fs.to_vec();
    probe.push(sketch("probe", "Y", plane, point_at(0.0, 0.0)));
    let rg = regen(&probe);
    rg.sketches["probe"].frame.to_plane(world)
}

fn hole_at(fs: &[Feature], plane: &str, world: [f64; 3]) -> Vec<Feature> {
    let mut fs = fs.to_vec();
    let p = plane_coords(&fs, plane, world);
    fs.push(sketch("hs", "C", plane, point_at(p[0], p[1])));
    fs.push(feature(
        "ho",
        "hole",
        "D",
        vec![
            ("points", refs(&["spoint:hs:h"])),
            ("type", choice("drilled")),
            ("diameter", expr("8 mm")),
            ("end", choice("through_all")),
        ],
    ));
    fs
}

fn cut_at(fs: &[Feature], plane: &str, world: [f64; 3], depth: &str) -> Vec<Feature> {
    let mut fs = fs.to_vec();
    let p = plane_coords(&fs, plane, world);
    let s = sketch("cs", "C", plane, circle_at(p[0], p[1], 4.0));
    let mut probe = fs.clone();
    probe.push(s.clone());
    let region = only_region(&regen(&probe), "cs");
    fs.push(s);
    fs.push(extrude("cut", "D", &region, "remove", depth));
    fs
}

const HOLE: f64 = PI * 16.0 * 24.0;

fn assert_cut(fs: &[Feature], fid: &str, before: f64, what: &str) {
    let rg = regen(fs);
    let st = &rg.status[fid];
    assert_eq!(st.status, "ok", "{what}: {st:?}");
    assert!(st.message.is_none(), "{what}: unexpected warning {st:?}");
    let v = volume(&rg);
    assert!(
        (before - v - HOLE).abs() < 1e-3 * HOLE,
        "{what}: removed {} instead of {HOLE}",
        before - v
    );
}

#[test]
fn hole_and_cut_at_the_origin_of_a_slot_cut() {
    let b = base(true);
    let before = volume(&regen(&b));
    let top = "face:ex.end";
    for (plane, what) in [(top, "top face"), ("plane:top", "Top plane")] {
        for x in [0.0, 200.0, 10.0] {
            let at = [x, 0.0, if plane == top { 24.0 } else { 0.0 }];
            assert_cut(
                &hole_at(&b, plane, at),
                "ho",
                before,
                &format!("hole at x={x} on {what}"),
            );
            // On Top the sketch is the part's bottom face: a 24 mm cut must
            // go up into the material (F17).
            assert_cut(
                &cut_at(&b, plane, at, "24 mm"),
                "cut",
                before,
                &format!("cut at x={x} on {what}"),
            );
        }
    }
}

#[test]
fn hole_and_cut_at_the_origin_of_a_block() {
    let b = base(false);
    let before = volume(&regen(&b));
    assert_cut(
        &hole_at(&b, "face:ex.end", [0.0, 0.0, 24.0]),
        "ho",
        before,
        "block hole",
    );
    assert_cut(
        &cut_at(&b, "face:ex.end", [0.0, 0.0, 24.0], "24 mm"),
        "cut",
        before,
        "block cut",
    );
}

fn with_params(mut f: Feature, params: Vec<(&str, ParamValue)>) -> Feature {
    for (k, v) in params {
        f.params.insert(k.to_string(), v);
    }
    f
}

fn warning(rg: &Regen, fid: &str) -> String {
    let st = &rg.status[fid];
    assert_eq!(st.status, "warning", "{fid}: {st:?}");
    st.message.clone().unwrap_or_default()
}

/// The arm's real F12: hole points placed by signed horizontal distances
/// from a centre point. `-200 mm / 2` used to lose its sign, which put
/// Hole 1 on top of Hole 2 at x = 200, where Hole 2 then removed everything
/// Hole 1 had: no new faces, no volume change, status ok.
#[test]
fn signed_distance_expressions_keep_their_sign() {
    let mut fs = base(true);
    fs.push(sketch(
        "hs",
        "C",
        "plane:top",
        json!({
            "points": [
                {"id":"o","x":100,"y":0,"fixed":true},
                {"id":"h1","x":-100,"y":0},{"id":"h2","x":100,"y":0}
            ],
            "entities": [],
            "constraints": [
                {"type":"fix","p":"o","x":100,"y":0},
                {"type":"h_distance","a":"o","b":"h1","d":-100,"expr":"-200 mm / 2"},
                {"type":"v_distance","a":"o","b":"h1","d":0},
                {"type":"h_distance","a":"o","b":"h2","d":100,"expr":"200 mm / 2"},
                {"type":"v_distance","a":"o","b":"h2","d":0}
            ]
        }),
    ));
    let hole = |id: &str, order: &str, pt: &str| {
        feature(
            id,
            "hole",
            order,
            vec![
                ("points", refs(&[pt])),
                ("type", choice("drilled")),
                ("diameter", expr("8 mm")),
                ("end", choice("through_all")),
            ],
        )
    };
    fs.push(hole("h1", "D", "spoint:hs:h1"));
    fs.push(with_params(
        hole("h2", "E", "spoint:hs:h2"),
        vec![
            ("type", choice("clearance")),
            ("size", ParamValue::Text("M8".into())),
            ("style", choice("counterbore")),
            ("cbore_diameter", expr("22.1 mm")),
            ("cbore_depth", expr("7 mm")),
        ],
    ));
    let rg = regen(&fs);
    let p = rg.holes.iter().find(|h| h.feature == "h1").unwrap().point;
    assert!(p[0].abs() < 1e-6 && p[1].abs() < 1e-6, "hole 1 at {p:?}");
    assert_eq!(rg.status["h1"].status, "ok", "{:?}", rg.status["h1"]);
    assert!(rg.bodies[0].faces.iter().any(|f| f.starts_with("h1.hole.")));
    let mut without = fs.clone();
    without
        .iter_mut()
        .find(|f| f.id == "h1")
        .unwrap()
        .suppressed = true;
    let removed = volume(&regen(&without)) - volume(&rg);
    assert!(
        (removed - HOLE).abs() < 1e-3 * HOLE,
        "hole 1 removed {removed}"
    );
}

#[test]
fn a_cut_that_removes_nothing_warns() {
    // Twice the same hole: the second one finds the material already gone.
    let mut fs = hole_at(&base(false), "face:ex.end", [5.0, 5.0, 24.0]);
    fs.push(feature(
        "ho2",
        "hole",
        "E",
        vec![
            ("points", refs(&["spoint:hs:h"])),
            ("type", choice("drilled")),
            ("diameter", expr("6 mm")),
            ("end", choice("through_all")),
        ],
    ));
    fs.iter_mut().find(|f| f.id == "ho2").unwrap().name = "Hole 2".into();
    let rg = regen(&fs);
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status["ho"]);
    // Followed by where the tool and the part were (regen/booleans.rs `miss_detail`).
    let w = warning(&rg, "ho2");
    assert!(w.starts_with("Hole 2 removed no material: check that it meets the part. The tool does not intersect the target"), "{w}");
    assert!(
        w.contains("Part 1 spans x -30..30, y -20..20, z 0..24 mm"),
        "{w}"
    );
    // The model is still built: a warning, not an error.
    assert_eq!(rg.bodies.len(), 1);
}

#[test]
fn an_add_inside_the_part_and_an_intersect_around_it_warn() {
    let b = base(false);
    let mut fs = b.clone();
    fs.push(sketch("s2", "C", "plane:top", circle_at(0.0, 0.0, 4.0)));
    let region = only_region(&regen(&fs), "s2");
    fs.push(extrude("add", "D", &region, "add", "10 mm"));
    let rg = regen(&fs);
    assert!(
        warning(&rg, "add").contains("added no material"),
        "{:?}",
        rg.status["add"]
    );

    let mut fs = b.clone();
    fs.push(sketch(
        "s2",
        "C",
        "plane:top",
        rect(-50.0, -50.0, 50.0, 50.0),
    ));
    let region = only_region(&regen(&fs), "s2");
    fs.push(extrude("int", "D", &region, "intersect", "30 mm"));
    let rg = regen(&fs);
    assert!(
        warning(&rg, "int").contains("kept the whole part"),
        "{:?}",
        rg.status["int"]
    );

    // A cut that does remove material stays a clean ok.
    let rg = regen(&cut_at(&b, "plane:top", [0.0; 3], "5 mm"));
    assert_eq!(rg.status["cut"].status, "ok", "{:?}", rg.status["cut"]);
    assert!(rg.status["cut"].message.is_none());
}

/// Remove from a plane goes into the material (F17), `flip` from a plane
/// keeps its old meaning, and a part on both sides keeps the old default.
#[test]
fn remove_from_a_plane_goes_into_the_material() {
    // Part above Top: the default (−z) has no material, so the cut goes up.
    let b = base(false);
    let full = volume(&regen(&b));
    let area = PI * 16.0;
    let rg = regen(&cut_at(&b, "plane:top", [0.0; 3], "16 mm"));
    assert_eq!(rg.status["cut"].status, "ok", "{:?}", rg.status["cut"]);
    assert!((full - volume(&rg) - area * 16.0).abs() < 1e-6 * full);

    // Existing documents flip such a cut to go up (the arm's J3 pocket): unchanged.
    let mut fs = cut_at(&b, "plane:top", [0.0; 3], "16 mm");
    let cut = fs.iter_mut().find(|f| f.id == "cut").unwrap();
    cut.params.insert("flip".into(), ParamValue::Bool(true));
    let rg = regen(&fs);
    assert!((full - volume(&rg) - area * 16.0).abs() < 1e-6 * full);

    // Part on both sides of Top (z −12..12): the default side (−z) is kept with a
    // warning that offers Flip or Symmetric (R5F-08); flip goes up, as the user chose.
    let s = sketch("sk", "A", "plane:top", rect(-30.0, -20.0, 30.0, 20.0));
    let region = only_region(&regen(std::slice::from_ref(&s)), "sk");
    let mid = vec![
        s,
        with_params(
            extrude("ex", "B", &region, "new", "24 mm"),
            vec![("end", choice("symmetric"))],
        ),
    ];
    for (flip, below) in [(false, true), (true, false)] {
        let mut fs = cut_at(&mid, "plane:top", [0.0; 3], "5 mm");
        let cut = fs.iter_mut().find(|f| f.id == "cut").unwrap();
        cut.params.insert("flip".into(), ParamValue::Bool(flip));
        let rg = regen(&fs);
        let com = rg.bodies[0].shape.center_of_mass().unwrap();
        // Material removed below the plane moves the centre of mass up.
        assert_eq!(com[2] > 1e-6, below, "flip={flip}: centre of mass {com:?}");
        if flip {
            assert!(rg.status["cut"].message.is_none(), "{:?}", rg.status["cut"]);
        } else {
            assert!(
                warning(&rg, "cut").contains("both sides of its sketch plane"),
                "{:?}",
                rg.status["cut"]
            );
            let data = rg.status["cut"]
                .data
                .as_ref()
                .expect("the warning carries what to offer");
            assert_eq!(data["suggest"], json!(["flip", "symmetric"]));
        }
    }

    // Intersect from Top with the part below it goes down to the part.
    let s = sketch("sk", "A", "plane:top", rect(-30.0, -20.0, 30.0, 20.0));
    let region = only_region(&regen(std::slice::from_ref(&s)), "sk");
    let below = vec![
        s,
        with_params(
            extrude("ex", "B", &region, "new", "24 mm"),
            vec![("flip", ParamValue::Bool(true))],
        ),
    ];
    let mut fs = below.clone();
    fs.push(sketch("cs", "C", "plane:top", circle_at(0.0, 0.0, 4.0)));
    let region = only_region(&regen(&fs), "cs");
    fs.push(extrude("int", "D", &region, "intersect", "10 mm"));
    let rg = regen(&fs);
    assert_eq!(rg.status["int"].status, "ok", "{:?}", rg.status["int"]);
    assert!(
        (volume(&rg) - area * 10.0).abs() < 1e-6 * full,
        "{}",
        volume(&rg)
    );
}

#[test]
fn a_hole_location_off_the_part_is_skipped_with_a_warning() {
    // Two points on Top: one under the block, one far off it (a stray point of a whole sketch).
    let mut fs = base(false);
    fs.push(sketch(
        "hs",
        "C",
        "plane:top",
        json!({ "points": [{"id":"a","x":0,"y":0},{"id":"b","x":200,"y":200}], "entities": [], "constraints": [] }),
    ));
    let before = volume(&regen(&fs));
    fs.push(feature(
        "ho",
        "hole",
        "D",
        vec![
            ("points", refs(&["feature:hs"])),
            ("type", choice("drilled")),
            ("diameter", expr("8 mm")),
            ("end", choice("through_all")),
        ],
    ));
    let rg = regen(&fs);
    assert_eq!(rg.status["ho"].status, "warning", "{:?}", rg.status["ho"]);
    assert!(
        warning(&rg, "ho").contains("1 of 2 locations miss the part"),
        "{:?}",
        rg.status["ho"]
    );
    assert_eq!(rg.holes.len(), 1, "only the hole that was made is recorded");
    let cut = before - volume(&rg);
    let expect = std::f64::consts::PI * 16.0 * 24.0;
    assert!(
        (cut - expect).abs() < 1e-3 * expect,
        "cut {cut}, expected {expect}"
    );
}

/// R5F-09, the wrist's +Y plate: a hole sketched on a plane through the
/// plate's outer face (Front: normal −Y, the material on the −Y side) used to
/// drill outward whenever another part's bounding box covered the outside of
/// the face, removing nothing with status ok. It drills into the plate now.
#[test]
fn a_hole_on_a_plates_outer_face_drills_into_the_plate() {
    let l_shape = json!({
        "points": [
            {"id":"a","x":50,"y":0},{"id":"b","x":60,"y":0},{"id":"c","x":60,"y":30},
            {"id":"d","x":0,"y":30},{"id":"e","x":0,"y":25},{"id":"f","x":50,"y":25}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"e"},
            {"type":"line","id":"l5","p1":"e","p2":"f"},{"type":"line","id":"l6","p1":"f","p2":"a"}
        ],
        "constraints": []
    });
    // The plate: y −3..0 (Front extrudes along −Y). The other part: an L at y 0..20 whose box covers the plate's outside.
    let plate = sketch("ps", "A", "plane:front", rect(0.0, 0.0, 20.0, 20.0));
    let pr = only_region(&regen(std::slice::from_ref(&plate)), "ps");
    let other = sketch("os", "C", "plane:front", l_shape);
    let or = only_region(&regen(std::slice::from_ref(&other)), "os");
    let mut fs = vec![
        plate,
        extrude("pe", "B", &pr, "new", "3 mm"),
        other,
        with_params(
            extrude("oe", "D", &or, "new", "20 mm"),
            vec![("flip", ParamValue::Bool(true))],
        ),
    ];
    let before = volume(&regen(&fs));
    fs.push(sketch("hs", "E", "plane:front", point_at(10.0, 10.0)));
    fs.push(feature(
        "ho",
        "hole",
        "F",
        vec![
            ("points", refs(&["spoint:hs:h"])),
            ("type", choice("drilled")),
            ("diameter", expr("4 mm")),
            ("end", choice("blind")),
            ("depth", expr("2 mm")),
            ("tip_angle", expr("180 deg")),
        ],
    ));
    let rg = regen(&fs);
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status["ho"]);
    let removed = before - volume(&rg);
    assert!(
        (removed - PI * 4.0 * 2.0).abs() < 0.05,
        "removed {removed} mm³, expected a 4 × 2 mm hole into the plate"
    );
}

/// R5F-08: a cut that misses the part is a warning that offers Flip, never ok.
#[test]
fn a_cut_aimed_away_from_the_part_offers_flip() {
    let b = base(false);
    let mut fs = cut_at(&b, "face:ex.end", [0.0, 0.0, 24.0], "5 mm");
    fs.iter_mut()
        .find(|f| f.id == "cut")
        .unwrap()
        .params
        .insert("flip".into(), ParamValue::Bool(true));
    let rg = regen(&fs);
    assert!(
        warning(&rg, "cut").contains("removed no material"),
        "{:?}",
        rg.status["cut"]
    );
    assert_eq!(
        rg.status["cut"].data.as_ref().map(|d| d["suggest"].clone()),
        Some(json!(["flip"]))
    );
}
