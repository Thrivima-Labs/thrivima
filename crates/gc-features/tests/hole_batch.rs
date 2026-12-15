//! perf/hole-patterns: a Hole feature cuts all its holes with one boolean per
//! part. The result must be the one cutting hole by hole gives
//! (`GC_HOLE_BATCH=off`, the old path): the same solid, the same face and
//! edge names, the same holes, threads and messages.
//!
//! One test in its own binary: it switches the environment variable, which
//! every test in a binary would share.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{edge_names, regenerate, Regen};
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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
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

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": [{"type":"fix","p":"a","x":x0,"y":y0},{"type":"fix","p":"b","x":x1,"y":y0},{"type":"fix","p":"c","x":x1,"y":y1},{"type":"fix","p":"d","x":x0,"y":y1}]
    })
}

/// Bare points p0, p1, … for hole locations.
fn points(at: &[[f64; 2]]) -> serde_json::Value {
    let pts: Vec<_> = at
        .iter()
        .enumerate()
        .map(|(i, p)| json!({"id": format!("p{i}"), "x": p[0], "y": p[1]}))
        .collect();
    let fix: Vec<_> = at
        .iter()
        .enumerate()
        .map(|(i, p)| json!({"type": "fix", "p": format!("p{i}"), "x": p[0], "y": p[1]}))
        .collect();
    json!({ "points": pts, "entities": [], "constraints": fix })
}

/// An 80×40×10 plate with a Ø16 boss 12 high on it (a curved face to cut
/// through), a 30×40×6 second part beside it, and a point sketch on the
/// plate's top face.
fn parts(at: &[[f64; 2]]) -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect(0.0, 0.0, 80.0, 40.0))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("depth", expr("10 mm")),
            ],
        ),
        feature(
            "pl",
            "plane",
            "C",
            vec![
                ("reference", refs(&["plane:top"])),
                ("offset", expr("10 mm")),
            ],
        ),
        feature(
            "bs",
            "sketch",
            "D",
            vec![
                ("plane", refs(&["feature:pl"])),
                (
                    "geometry",
                    ParamValue::Json(
                        json!({"points": [{"id":"c","x":60,"y":20}], "entities": [{"type":"circle","id":"k","center":"c","r":8}], "constraints": [{"type":"fix","p":"c","x":60,"y":20}]}),
                    ),
                ),
            ],
        ),
        feature(
            "bo",
            "extrude",
            "E",
            vec![
                ("profiles", refs(&["region:bs:k"])),
                ("depth", expr("12 mm")),
                ("operation", choice("add")),
            ],
        ),
        feature(
            "s2",
            "sketch",
            "F",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect(90.0, 0.0, 120.0, 40.0))),
            ],
        ),
        feature(
            "e2",
            "extrude",
            "G",
            vec![
                ("profiles", refs(&["region:s2:l1+l2+l3+l4"])),
                ("depth", expr("6 mm")),
                ("operation", choice("new")),
            ],
        ),
        feature(
            "ps",
            "sketch",
            "H",
            vec![
                ("plane", refs(&["feature:pl"])),
                ("geometry", ParamValue::Json(points(at))),
            ],
        ),
    ]
}

fn hole(params: Vec<(&str, ParamValue)>, n: usize) -> Feature {
    let pts: Vec<String> = (0..n).map(|i| format!("spoint:ps:p{i}")).collect();
    let pts: Vec<&str> = pts.iter().map(String::as_str).collect();
    let mut all = vec![("points", refs(&pts))];
    all.extend(params);
    feature("ho", "hole", "I", all)
}

/// Everything a later feature, the client or an export can see of the result.
#[derive(Debug, PartialEq)]
struct Seen {
    bodies: Vec<(String, Vec<String>, Vec<String>, usize)>,
    volumes: Vec<f64>,
    boxes: Vec<[f64; 6]>,
    status: Vec<(String, String, Option<String>)>,
    holes: Vec<String>,
    threads: Vec<String>,
}

fn seen(rg: &Regen) -> Seen {
    Seen {
        bodies: rg
            .bodies
            .iter()
            .map(|b| {
                let mut faces = b.faces.clone();
                faces.sort();
                let mut edges = edge_names(b);
                edges.sort();
                (
                    b.id.clone(),
                    faces,
                    edges,
                    b.shape.count(gc_occt::TopoKind::Vertex),
                )
            })
            .collect(),
        volumes: rg
            .bodies
            .iter()
            .map(|b| b.shape.volume().unwrap())
            .collect(),
        boxes: rg
            .bodies
            .iter()
            .map(|b| {
                b.shape
                    .bounding_box()
                    .unwrap()
                    .map(|bb| {
                        [
                            bb.min[0], bb.min[1], bb.min[2], bb.max[0], bb.max[1], bb.max[2],
                        ]
                    })
                    .unwrap()
            })
            .collect(),
        status: rg
            .status
            .iter()
            .map(|(k, s)| (k.clone(), s.status.to_string(), s.message.clone()))
            .collect(),
        holes: rg
            .holes
            .iter()
            .map(|h| format!("{} {:?} {:?} {:?}", h.callout, h.point, h.axis, h.body))
            .collect(),
        threads: rg
            .threads()
            .iter()
            .map(|t| format!("{} {} {} {}", t.body, t.face, t.designation, t.major))
            .collect(),
    }
}

fn both(fs: Vec<Feature>) -> (Seen, Seen) {
    let d = doc(fs);
    std::env::set_var("GC_HOLE_BATCH", "off");
    let one_by_one = regenerate(&d, "t", None).unwrap();
    std::env::remove_var("GC_HOLE_BATCH");
    let batched = regenerate(&d, "t", None).unwrap();
    (seen(&one_by_one), seen(&batched))
}

fn assert_same(what: &str, (a, b): (Seen, Seen)) {
    for (x, y) in a.volumes.iter().zip(&b.volumes) {
        assert!(
            (x - y).abs() <= 1e-9 * x.abs().max(1.0),
            "{what}: volume {x} vs {y}"
        );
    }
    for (x, y) in a.boxes.iter().zip(&b.boxes) {
        assert!(
            x.iter().zip(y).all(|(p, q)| (p - q).abs() <= 1e-9),
            "{what}: box {x:?} vs {y:?}"
        );
    }
    assert_eq!(a.bodies, b.bodies, "{what}: names");
    assert_eq!(a.status, b.status, "{what}: status");
    assert_eq!(a.holes, b.holes, "{what}: holes");
    assert_eq!(a.threads, b.threads, "{what}: threads");
}

#[test]
fn batched_holes_match_hole_by_hole() {
    // A 4×3 grid of counterbored M4 clearance holes through the plate, two
    // of them through the boss's flank, plus two holes whose walls overlap
    // and one at the plate's edge (a notch).
    let mut at: Vec<[f64; 2]> = Vec::new();
    for x in [8.0, 22.0, 36.0, 50.0] {
        for y in [8.0, 20.0, 32.0] {
            at.push([x, y]);
        }
    }
    at.extend([
        [60.0, 26.0],
        [60.0, 14.0],
        [72.0, 8.0],
        [74.5, 9.0],
        [80.0, 34.0],
    ]);
    let n = at.len();
    let mut fs = parts(&at);
    fs.push(hole(
        vec![
            ("type", choice("clearance")),
            ("size", text("M4")),
            ("style", choice("counterbore")),
        ],
        n,
    ));
    let (a, b) = both(fs);
    assert_eq!(a.holes.len(), n);
    assert_same("counterbored clearance grid", (a, b));

    // Tapped, blind, through the boss: cosmetic threads on the walls the tools name.
    let mut fs = parts(&at);
    fs.push(hole(
        vec![
            ("type", choice("tapped")),
            ("size", text("M3")),
            ("end", choice("blind")),
            ("depth", expr("8 mm")),
            ("thread_depth", expr("6 mm")),
        ],
        n,
    ));
    let (a, b) = both(fs);
    assert_eq!(a.threads.len(), n);
    assert_same("tapped blind", (a, b));

    // A location off every part is skipped with the same warning; a hole
    // that reaches the second part only through its box is cut there too.
    let mut off = at.clone();
    off.extend([[200.0, 200.0], [95.0, 20.0]]);
    let mut fs = parts(&off);
    fs.push(hole(
        vec![
            ("type", choice("drilled")),
            ("diameter", expr("3 mm")),
            ("end", choice("through_all")),
        ],
        off.len(),
    ));
    let (a, b) = both(fs);
    let h = a.status.iter().find(|(k, _, _)| k == "ho").unwrap();
    assert!(h.2.as_deref().unwrap_or("").contains("1 of"), "{:?}", h);
    assert_same("one location off the part", (a, b));

    // Every location misses: the same error.
    let far = [[200.0, 200.0], [220.0, 200.0]];
    let mut fs = parts(&far);
    fs.push(hole(
        vec![
            ("type", choice("drilled")),
            ("diameter", expr("3 mm")),
            ("end", choice("through_all")),
        ],
        far.len(),
    ));
    let (a, b) = both(fs);
    let h = a.status.iter().find(|(k, _, _)| k == "ho").unwrap();
    assert_eq!(h.1, "error");
    assert_same("all locations off the part", (a, b));
}
