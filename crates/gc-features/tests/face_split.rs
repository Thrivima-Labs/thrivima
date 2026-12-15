//! A sketch on a face: the face's edges bound its regions (`region_rule` 2), so a line drawn
//! from edge to edge splits the face and each half extrudes on its own. Sketches saved
//! without the stamp keep the regions their own curves make.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, to_json, Regen};
use serde_json::{json, Value};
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

fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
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
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    for (id, st) in &rg.status {
        assert_eq!(st.status, "ok", "{id}: {:?}", st.message);
    }
    rg
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

/// A sketch as the app makes it: world origin projected, and `region_rule` 2 unless `legacy`.
fn sketch(id: &str, order: &str, plane: &str, geometry: Value, legacy: bool) -> Feature {
    let mut params = vec![
        ("plane", refs(&[plane])),
        ("origin", ParamValue::Choice("projected".into())),
        ("geometry", ParamValue::Json(geometry)),
    ];
    if !legacy {
        params.push(("region_rule", ParamValue::Json(2.into())));
    }
    feature(id, "sketch", order, params)
}

fn extrude(id: &str, order: &str, profile: &str, op: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[profile])),
            ("operation", ParamValue::Choice(op.into())),
            ("depth", ParamValue::Expr(depth.into())),
            ("flip_rule", ParamValue::Json(2.into())),
        ],
    )
}

fn lines(pts: &[(&str, f64, f64)], segs: &[(&str, &str, &str)]) -> Value {
    json!({
        "points": pts.iter().map(|(id, x, y)| json!({"id": id, "x": x, "y": y})).collect::<Vec<_>>(),
        "entities": segs.iter().map(|(id, a, b)| json!({"type": "line", "id": id, "p1": a, "p2": b})).collect::<Vec<_>>(),
        "constraints": [],
    })
}

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Value {
    lines(
        &[("a", x0, y0), ("b", x1, y0), ("c", x1, y1), ("d", x0, y1)],
        &[
            ("l0", "a", "b"),
            ("l1", "b", "c"),
            ("l2", "c", "d"),
            ("l3", "d", "a"),
        ],
    )
}

/// A 20 mm cube on Top from (0, 0, 0); its top face is `face:box.end`.
fn cube() -> Vec<Feature> {
    vec![
        sketch("base", "a", "plane:top", rect(0.0, 0.0, 20.0, 20.0), false),
        extrude("box", "b", "region:base:l0+l1+l2+l3", "new", "20 mm"),
    ]
}

/// The region of sketch `sk` whose inside point satisfies `pick`.
fn region_where(rg: &Regen, sk: &str, pick: impl Fn([f64; 2]) -> bool) -> String {
    let r = rg.sketches[sk]
        .regions
        .iter()
        .find(|r| pick(r.inside))
        .unwrap_or_else(|| panic!("no such region in {sk}: {:#?}", rg.sketches[sk].regions));
    format!("region:{sk}:{}", r.id)
}

fn split_line() -> Value {
    lines(
        &[("p1", 10.0, 0.0), ("p2", 10.0, 20.0)],
        &[("cut", "p1", "p2")],
    )
}

#[test]
fn a_line_across_a_face_splits_it_and_one_half_extrudes() {
    let mut fs = cube();
    fs.push(sketch("top", "c", "face:box.end", split_line(), false));
    let rg = regen(&fs);
    let rs = &rg.sketches["top"].regions;
    assert_eq!(rs.len(), 2, "{rs:#?}");
    for r in rs {
        assert!((r.area - 200.0).abs() < 1e-6, "{}", r.area);
    }
    let left = region_where(&rg, "top", |p| p[0] < 10.0);

    // Add: the cube and the left half 10 mm up.
    let mut add = fs.clone();
    add.push(extrude("up", "d", &left, "add", "10 mm"));
    let rg = regen(&add);
    assert!(
        (volume(&rg) - (8000.0 + 200.0 * 10.0)).abs() < 1e-3,
        "{}",
        volume(&rg)
    );
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!((bb.max[2] - 30.0).abs() < 1e-6, "{bb:?}");

    // Remove: a 5 mm step out of the left half.
    let mut cut = fs.clone();
    cut.push(extrude("step", "d", &left, "remove", "5 mm"));
    let rg = regen(&cut);
    assert!(
        (volume(&rg) - (8000.0 - 200.0 * 5.0)).abs() < 1e-3,
        "{}",
        volume(&rg)
    );
}

#[test]
fn the_app_gets_the_edges_and_finds_the_same_regions() {
    let mut fs = cube();
    fs.push(sketch("top", "c", "face:box.end", split_line(), false));
    let rg = regen(&fs);
    let out = to_json(&rg, 0.0);
    let bounds = &out["sketch_bounds"]["top"];
    assert_eq!(
        bounds["entities"].as_array().map(Vec::len),
        Some(4),
        "{bounds}"
    );
    assert!(
        out["sketch_bounds"].get("base").is_none(),
        "a plane sketch has none"
    );
    // What the app does with them (gc-wasm sketch_regions_within).
    let b: gc_sketch::Sketch = serde_json::from_value(bounds.clone()).unwrap();
    let ev = &rg.sketches["top"];
    let again = gc_sketch::regions::regions_within(&ev.sketch, &ev.construction, Some(&b));
    let ids =
        |rs: &[gc_sketch::regions::Region]| rs.iter().map(|r| r.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&again), ids(&ev.regions));
}

#[test]
fn sketches_saved_before_the_stamp_keep_their_regions() {
    let mut fs = cube();
    fs.push(sketch("top", "c", "face:box.end", split_line(), true));
    let rg = regen(&fs);
    assert!(rg.sketches["top"].regions.is_empty());
    assert!(rg.sketches["top"].bounds.is_none());
    assert!(to_json(&rg, 0.0)["sketch_bounds"].get("top").is_none());
}

#[test]
fn shapes_inside_the_face_and_an_empty_sketch_are_as_before() {
    for g in [
        json!({"points": [], "entities": [], "constraints": []}),
        rect(4.0, 4.0, 8.0, 9.0),
    ] {
        let mut old = cube();
        old.push(sketch("top", "c", "face:box.end", g.clone(), true));
        let mut new = cube();
        new.push(sketch("top", "c", "face:box.end", g, false));
        let ids = |rg: &Regen| {
            rg.sketches["top"]
                .regions
                .iter()
                .map(|r| (r.id.clone(), r.area))
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(&regen(&new)), ids(&regen(&old)));
    }
}

#[test]
fn a_round_face_and_a_face_with_a_hole_split_too() {
    // A disc of radius 10 extruded 10: its top face is bounded by one circle.
    let disc = json!({
        "points": [{"id": "c", "x": 0.0, "y": 0.0}],
        "entities": [{"type": "circle", "id": "k", "center": "c", "r": 10.0}],
        "constraints": [],
    });
    let mut fs = vec![
        sketch("base", "a", "plane:top", disc, false),
        extrude("puck", "b", "region:base:k", "new", "10 mm"),
    ];
    fs.push(sketch(
        "top",
        "c",
        "face:puck.end",
        lines(
            &[("p1", 0.0, -10.0), ("p2", 0.0, 10.0)],
            &[("cut", "p1", "p2")],
        ),
        false,
    ));
    let rg = regen(&fs);
    let rs = &rg.sketches["top"].regions;
    assert_eq!(rs.len(), 2, "{rs:#?}");
    for r in rs {
        assert!((r.area - 50.0 * PI).abs() < 1e-3, "{}", r.area);
    }
    let right = region_where(&rg, "top", |p| p[0] > 0.0);
    fs.push(extrude("half", "d", &right, "add", "5 mm"));
    let rg = regen(&fs);
    assert!(
        (volume(&rg) - (1000.0 * PI + 250.0 * PI)).abs() < 1e-2,
        "{}",
        volume(&rg)
    );

    // A 20 mm cube with a 4 mm bore at (15, 15): the half round it keeps the bore.
    let mut fs = cube();
    let bore = json!({
        "points": [{"id": "c", "x": 15.0, "y": 15.0}],
        "entities": [{"type": "circle", "id": "k", "center": "c", "r": 2.0}],
        "constraints": [],
    });
    fs.push(sketch("bs", "c", "face:box.end", bore, false));
    fs.push(feature(
        "bore",
        "extrude",
        "d",
        vec![
            ("profiles", refs(&["region:bs:k"])),
            ("operation", ParamValue::Choice("remove".into())),
            ("end", ParamValue::Choice("through_all".into())),
            ("flip_rule", ParamValue::Json(2.into())),
        ],
    ));
    fs.push(sketch("top", "e", "face:box.end", split_line(), false));
    let rg = regen(&fs);
    assert!(
        (volume(&rg) - (8000.0 - 4.0 * PI * 20.0)).abs() < 1e-2,
        "{}",
        volume(&rg)
    );
    let right = rg.sketches["top"]
        .regions
        .iter()
        .find(|r| r.inside[0] > 10.0)
        .unwrap();
    assert_eq!(right.holes.len(), 1, "{right:#?}");
    let right = format!("region:top:{}", right.id);
    fs.push(extrude("up", "f", &right, "add", "10 mm"));
    let rg = regen(&fs);
    let want = 8000.0 - 4.0 * PI * 20.0 + (200.0 - 4.0 * PI) * 10.0;
    assert!(
        (volume(&rg) - want).abs() < 1e-2,
        "{} vs {want}",
        volume(&rg)
    );
}
