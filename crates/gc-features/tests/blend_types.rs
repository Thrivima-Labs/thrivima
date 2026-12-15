//! Fillet and Chamfer types through regeneration: two-distance and
//! distance-angle chamfers, variable-radius fillets, and saved documents
//! without a type rebuilding exactly as before.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{edge_names, regenerate, Regen};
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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}

/// A 40 × 20 × 10 block: sketch `sk` on the top plane, extrude `ex`.
fn block() -> Vec<Feature> {
    let geometry = json!({
        "points": [
            {"id":"a","x":0.0,"y":0.0},{"id":"b","x":40.0,"y":0.0},{"id":"c","x":40.0,"y":20.0},{"id":"d","x":0.0,"y":20.0}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(geometry)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("10 mm")),
            ],
        ),
    ]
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

fn run(features: &[Feature]) -> Regen {
    regenerate(&doc(features.to_vec()), "t", None).unwrap()
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

/// The 40 mm edge along the front of the top face (y = 0, z = 10).
fn front_top_edge(rg: &Regen) -> String {
    let b = rg.bodies.last().unwrap();
    let names = edge_names(b);
    let e = b
        .shape
        .edges()
        .unwrap()
        .into_iter()
        .find(|e| {
            e.start[1].abs() < 1e-6 && e.end[1].abs() < 1e-6 && e.start[2] > 9.99 && e.end[2] > 9.99
        })
        .unwrap();
    format!("edge:{}", names[e.index as usize])
}

/// Area of the part's face whose centroid is nearest `p`.
fn area_near(rg: &Regen, p: [f64; 3]) -> f64 {
    let faces = rg.bodies[0].shape.faces().unwrap();
    let d = |c: [f64; 3]| (c[0] - p[0]).powi(2) + (c[1] - p[1]).powi(2) + (c[2] - p[2]).powi(2);
    faces
        .iter()
        .min_by(|a, b| d(a.centroid).total_cmp(&d(b.centroid)))
        .unwrap()
        .area
}

fn ok(rg: &Regen, id: &str) {
    let s = &rg.status[id];
    assert_eq!(s.status, "ok", "{id}: {:?}", s.message);
}

const BLOCK: f64 = 40.0 * 20.0 * 10.0;

#[test]
fn chamfer_types_cut_the_exact_volume() {
    let base = run(&block());
    let edge = front_top_edge(&base);
    let chamfer = |extra: Vec<(&str, ParamValue)>| {
        let mut ps = vec![("edges", refs(&[&edge])), ("distance", expr("2 mm"))];
        ps.extend(extra);
        let mut fs = block();
        fs.push(feature("ch", "chamfer", "C", ps));
        let rg = run(&fs);
        ok(&rg, "ch");
        assert!(rg.bodies[0].shape.is_valid().unwrap());
        rg
    };
    // Saved before chamfer types: no `type` is an equal-distance chamfer.
    let equal = chamfer(vec![]);
    assert!((volume(&equal) - (BLOCK - 2.0 * 2.0 / 2.0 * 40.0)).abs() < 1e-6);
    let typed = chamfer(vec![("type", choice("equal"))]);
    assert_eq!(volume(&typed), volume(&equal));
    assert_eq!(typed.bodies[0].faces, equal.bodies[0].faces);

    // Two distances: 2 mm on one side, 5 mm on the other; flip swaps them.
    let two = chamfer(vec![("type", choice("two")), ("distance2", expr("5 mm"))]);
    assert!((volume(&two) - (BLOCK - 2.0 * 5.0 / 2.0 * 40.0)).abs() < 1e-6);
    let flipped = chamfer(vec![
        ("type", choice("two")),
        ("distance2", expr("5 mm")),
        ("flip", ParamValue::Bool(true)),
    ]);
    assert!((volume(&flipped) - volume(&two)).abs() < 1e-6);
    let top = |rg: &Regen| area_near(rg, [20.0, 12.0, 10.0]);
    let tops = [top(&two), top(&flipped)];
    let mut sorted = tops;
    sorted.sort_by(f64::total_cmp);
    assert!((sorted[0] - 40.0 * 15.0).abs() < 1e-6, "{tops:?}");
    assert!((sorted[1] - 40.0 * 18.0).abs() < 1e-6, "{tops:?}");
    // The chamfer face is named after the feature, like an equal chamfer's.
    assert!(two.bodies[0].faces.iter().any(|f| f.contains("ch")));

    // Distance and angle: 2 mm on the first side at 60° gives 2·tan 60° on the other.
    let da = chamfer(vec![("type", choice("angle")), ("angle", expr("60 deg"))]);
    let other = 2.0 * 60f64.to_radians().tan();
    assert!((volume(&da) - (BLOCK - 2.0 * other / 2.0 * 40.0)).abs() < 1e-6);
}

#[test]
fn a_picked_face_takes_the_first_distance() {
    let base = run(&block());
    // The top face picked whole: every top edge, 1 mm measured on the top face, 3 mm down the sides.
    let top = base.bodies[0]
        .faces
        .iter()
        .find(|f| f.contains("ex.end"))
        .unwrap()
        .clone();
    let mut fs = block();
    fs.push(feature(
        "ch",
        "chamfer",
        "C",
        vec![
            ("edges", refs(&[&format!("face:{top}")])),
            ("type", choice("two")),
            ("distance", expr("1 mm")),
            ("distance2", expr("3 mm")),
        ],
    ));
    let rg = run(&fs);
    ok(&rg, "ch");
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    // The top shrinks by 1 mm on every side.
    let top_area = area_near(&rg, [20.0, 10.0, 10.0]);
    assert!((top_area - 38.0 * 18.0).abs() < 1e-6, "top {top_area}");
}

#[test]
fn variable_fillet_regenerates_with_its_law() {
    let base = run(&block());
    let edge = front_top_edge(&base);
    let fillet = |extra: Vec<(&str, ParamValue)>| {
        let mut ps = vec![("edges", refs(&[&edge])), ("radius", expr("1 mm"))];
        ps.extend(extra);
        let mut fs = block();
        fs.push(feature("fi", "fillet", "C", ps));
        run(&fs)
    };
    let corner = 1.0 - PI / 4.0;
    // Saved before fillet types: constant.
    let old = fillet(vec![]);
    ok(&old, "fi");
    assert!((BLOCK - volume(&old) - corner * 40.0).abs() < 1e-6);
    let constant = fillet(vec![("type", choice("constant"))]);
    assert_eq!(volume(&constant), volume(&old));
    assert_eq!(constant.bodies[0].faces, old.bodies[0].faces);

    // 1 mm to 3 mm: about corner·L·(1 + 3 + 9)/3.
    let var = fillet(vec![
        ("type", choice("variable")),
        ("radius2", expr("3 mm")),
    ]);
    ok(&var, "fi");
    assert!(var.bodies[0].shape.is_valid().unwrap());
    let removed = BLOCK - volume(&var);
    let linear = corner * 40.0 * 13.0 / 3.0;
    assert!(
        (removed - linear).abs() < 0.05 * linear,
        "{removed} vs {linear}"
    );
    // The rebuild says where the radius starts and ends.
    let ends = &var.status["fi"].data.as_ref().expect("data")["ends"];
    assert_eq!(ends.as_array().unwrap().len(), 1, "{ends}");
    let start = ends[0]["start"].clone();
    // flip swaps them.
    let flipped = fillet(vec![
        ("type", choice("variable")),
        ("radius2", expr("3 mm")),
        ("flip", ParamValue::Bool(true)),
    ]);
    ok(&flipped, "fi");
    assert_eq!(
        flipped.status["fi"].data.as_ref().unwrap()["ends"][0]["end"],
        start
    );
    assert!((volume(&flipped) - volume(&var)).abs() < 1e-3);

    // A bigger radius in the middle, given as text with a variable-free expression.
    let mid = fillet(vec![
        ("type", choice("variable")),
        ("radius2", expr("1 mm")),
        ("radii", text("0.5: 2 mm + 1 mm")),
    ]);
    ok(&mid, "fi");
    let removed_mid = BLOCK - volume(&mid);
    assert!(
        removed_mid > corner * 40.0 * 1.5 && removed_mid < corner * 40.0 * 9.0,
        "{removed_mid}"
    );

    // Bad text is an error that says how to write it.
    let bad = fillet(vec![
        ("type", choice("variable")),
        ("radii", text("1.5: 2 mm")),
    ]);
    let s = &bad.status["fi"];
    assert_eq!(s.status, "error");
    assert!(
        s.message
            .as_deref()
            .unwrap_or("")
            .contains("between 0 and 1"),
        "{:?}",
        s.message
    );
}

#[test]
fn variable_fillet_too_large_reports_like_a_constant_one() {
    let base = run(&block());
    let edge = front_top_edge(&base);
    let mut fs = block();
    fs.push(feature(
        "fi",
        "fillet",
        "C",
        vec![
            ("edges", refs(&[&edge])),
            ("type", choice("variable")),
            ("radius", expr("1 mm")),
            ("radius2", expr("30 mm")),
        ],
    ));
    let rg = run(&fs);
    let s = &rg.status["fi"];
    assert_eq!(s.status, "error");
    let m = s.message.as_deref().unwrap_or("");
    assert!(m.starts_with("Variable fillet"), "{m}");
    assert!(m.contains("largest radius"), "{m}");
}
