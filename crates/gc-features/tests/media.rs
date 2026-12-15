//! R7-G: reference images. A canvas and a decal make no geometry: the
//! volume does not change, the status says what is wrong, and the frame
//! the viewport places the image in is published.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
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
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

/// An axis-aligned rectangle `l1..l4` from (x0, y0) to (x1, y1).
fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}
/// A circle `c1` of radius `r` at (x, y).
#[allow(dead_code)]
fn circle(x: f64, y: f64, r: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"k","x":x,"y":y}],
        "entities": [{"type":"circle","id":"c1","center":"k","r":r}],
        "constraints": []
    })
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
fn extrude(id: &str, order: &str, region: &str, op: &str, end: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[region])),
            ("operation", choice(op)),
            ("end", choice(end)),
            ("depth", expr(depth)),
        ],
    )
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
fn status<'a>(rg: &'a Regen, id: &str) -> (&'a str, String) {
    let s = &rg.status[id];
    (s.status, s.message.clone().unwrap_or_default())
}
fn assert_ok(rg: &Regen, id: &str) {
    let (s, m) = status(rg, id);
    assert_eq!(s, "ok", "{id}: {m}");
}

fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}
fn image(
    id: &str,
    kind: &str,
    order: &str,
    target: (&str, &[&str]),
    extra: Vec<(&str, ParamValue)>,
) -> Feature {
    let mut params = vec![
        (target.0, refs(target.1)),
        ("image", text("abc123")),
        (
            "pixels",
            ParamValue::Json(json!({ "width": 800, "height": 600 })),
        ),
        ("width", expr("80 mm")),
        ("opacity", expr("0.5")),
    ];
    params.extend(extra);
    feature(id, kind, order, params)
}

fn plate() -> Vec<Feature> {
    vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 20.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "blind", "10 mm"),
    ]
}

/// The plate's face whose normal is +Z.
fn top_face(rg: &Regen) -> String {
    let b = &rg.bodies[0];
    let d = b.shape.faces().unwrap();
    let i = d
        .iter()
        .position(|f| f.normal.is_some_and(|n| n[2] > 0.99))
        .unwrap();
    format!("face:{}", b.faces[i])
}

#[test]
fn canvas_on_a_plane_and_a_face_makes_no_geometry() {
    let base = run(&plate());
    let top = top_face(&base);
    let v0: f64 = base.bodies.iter().map(|b| b.shape.volume().unwrap()).sum();
    assert!((v0 - 8000.0).abs() < 1e-6);
    let mut fs = plate();
    fs.push(image(
        "cv",
        "canvas",
        "C",
        ("plane", &["plane:front"]),
        vec![],
    ));
    fs.push(image(
        "cf",
        "canvas",
        "D",
        ("plane", &[top.as_str()]),
        vec![
            ("rotation", expr("30 deg")),
            ("flip_h", ParamValue::Bool(true)),
        ],
    ));
    fs.push(image(
        "dc",
        "decal",
        "E",
        ("faces", &[top.as_str()]),
        vec![],
    ));
    let rg = run(&fs);
    for id in ["cv", "cf", "dc"] {
        assert_ok(&rg, id);
    }
    let v: f64 = rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum();
    assert_eq!(rg.bodies.len(), 1);
    assert!(
        (v - v0).abs() < 1e-9,
        "a reference image changed the volume: {v}"
    );
    let front = rg.status["cv"].data.as_ref().unwrap();
    assert_eq!(front["frame"]["n"], json!([0.0, -1.0, 0.0]));
    // On the top face (z = 10) the origin is the world origin projected: (0, 0, 10).
    let on_face = &rg.status["cf"].data.as_ref().unwrap()["frame"];
    let o: Vec<f64> = on_face["origin"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_f64().unwrap())
        .collect();
    assert!(
        o[0].abs() < 1e-9 && o[1].abs() < 1e-9 && (o[2] - 10.0).abs() < 1e-9,
        "{o:?}"
    );
    let decal = rg.status["dc"].data.as_ref().unwrap();
    assert_eq!(decal["faces"], json!([top]));
    assert!(decal["frame"]["n"][2].as_f64().unwrap() > 0.99);
}

#[test]
fn mistakes_name_the_fix() {
    let mut fs = plate();
    fs.push(feature(
        "none",
        "canvas",
        "C",
        vec![("plane", refs(&["plane:top"]))],
    ));
    fs.push(image(
        "op",
        "canvas",
        "D",
        ("plane", &["plane:top"]),
        vec![("opacity", expr("2"))],
    ));
    fs.push(image(
        "w0",
        "canvas",
        "E",
        ("plane", &["plane:top"]),
        vec![("width", expr("0 mm"))],
    ));
    fs.push(image(
        "gone",
        "decal",
        "F",
        ("faces", &["face:nope"]),
        vec![],
    ));
    let rg = run(&fs);
    let (s, m) = status(&rg, "none");
    assert_eq!(s, "error");
    assert!(m.contains("no image"), "{m}");
    assert!(status(&rg, "op").1.contains("opacity goes from 0 to 1"));
    assert!(status(&rg, "w0").1.contains("more than 0"));
    let (s, m) = status(&rg, "gone");
    assert_eq!(s, "error");
    assert!(m.contains("pick the faces again"), "{m}");
}
