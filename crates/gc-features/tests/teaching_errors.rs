//! Refusals that teach the geometry: a fillet, shell or draft that cannot be
//! built says the measured limit and the nearest value that works, and that
//! value then builds. The limit is the kernel's own (bisection of real
//! operations), never an estimate.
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
fn refs(v: &[String]) -> ParamValue {
    ParamValue::Refs(v.to_vec())
}
fn r1(s: &str) -> ParamValue {
    ParamValue::Refs(vec![s.into()])
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

fn run(fs: &[Feature]) -> Regen {
    let mut ps = PartStudio::default();
    for f in fs {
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
    regenerate(&d, "t", None).unwrap()
}

fn status(rg: &Regen, id: &str) -> (&'static str, String) {
    let s = &rg.status[id];
    (s.status, s.message.clone().unwrap_or_default())
}

fn rect_sketch(id: &str, order: &str, plane: &str, x0: f64, y0: f64, x1: f64, y1: f64) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", r1(plane)),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}],
                    "entities": [{"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},{"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}],
                    "constraints": []
                })),
            ),
        ],
    )
}

fn block(w: f64, d: f64, h: f64) -> Vec<Feature> {
    vec![
        rect_sketch("s", "A", "plane:top", 0.0, 0.0, w, d),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", r1("region:s:l1+l2+l3+l4")),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr(&format!("{h} mm"))),
            ],
        ),
    ]
}

/// The number after `Nearest legal: ` (mm or °).
fn legal(msg: &str) -> f64 {
    let i = msg
        .find("Nearest legal: ")
        .unwrap_or_else(|| panic!("no nearest legal value in: {msg}"))
        + 15;
    msg[i..]
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect::<String>()
        .parse()
        .unwrap()
}

/// A rib 4.7 thick: a block 60 × 4.7 × 20 standing on a 60 × 40 × 6 base.
fn ribbed() -> Vec<Feature> {
    let mut fs = block(60.0, 40.0, 6.0);
    fs.push(rect_sketch(
        "rs",
        "C",
        "face:ex.end",
        0.0,
        17.65,
        60.0,
        22.35,
    ));
    fs.push(feature(
        "rib",
        "extrude",
        "D",
        vec![
            ("profiles", r1("region:rs:l1+l2+l3+l4")),
            ("operation", choice("add")),
            ("end", choice("blind")),
            ("depth", expr("20 mm")),
        ],
    ));
    fs
}

/// The rib's two top edges: straight, along X, at z = 26.
fn rib_top_edges(rg: &Regen) -> Vec<String> {
    let b = &rg.bodies[0];
    let names = edge_names(b);
    let out: Vec<String> = b
        .shape
        .edges()
        .unwrap()
        .iter()
        .filter(|e| {
            e.direction.is_some_and(|d| d[0].abs() > 0.999)
                && (e.start[2] - 26.0).abs() < 1e-6
                && (e.end[2] - 26.0).abs() < 1e-6
        })
        .map(|e| format!("edge:{}", names[e.index as usize]))
        .collect();
    assert_eq!(out.len(), 2, "{out:?}");
    out
}

#[test]
fn fillet_past_the_limit_is_refused_with_the_legal_value() {
    let base = ribbed();
    let edges = rib_top_edges(&run(&base));
    let fillet = |r: &str| {
        feature(
            "f",
            "fillet",
            "E",
            vec![("edges", refs(&edges)), ("radius", expr(r))],
        )
    };
    let mut fs = base.clone();
    fs.push(fillet("3 mm"));
    let (st, msg) = status(&run(&fs), "f");
    eprintln!("{msg}");
    assert_eq!(st, "error");
    assert!(
        msg.starts_with("Fillet 3 mm refused: the largest fillet on those 2 edges is 2.3"),
        "{msg}"
    );
    assert!(
        msg.contains("wide)"),
        "the face between the edges, measured: {msg}"
    );
    let v = legal(&msg);
    assert_eq!(v, 2.3, "{msg}");
    // The value it taught builds.
    let mut ok = base.clone();
    ok.push(fillet(&format!("{v} mm")));
    assert_eq!(status(&run(&ok), "f").0, "ok");
}

#[test]
fn shell_thicker_than_the_part_is_refused_with_the_legal_value() {
    let base = block(30.0, 20.0, 4.0);
    let shell = |t: &str| {
        feature(
            "sh",
            "shell",
            "C",
            vec![("faces", r1("face:ex.end")), ("thickness", expr(t))],
        )
    };
    let mut fs = base.clone();
    fs.push(shell("5 mm"));
    let (st, msg) = status(&run(&fs), "sh");
    eprintln!("{msg}");
    assert_eq!(st, "error");
    assert!(
        msg.starts_with("Shell 5 mm refused: the thickest wall that works is "),
        "{msg}"
    );
    assert!(
        msg.contains("the part is 4 mm thick at its thinnest"),
        "wall vs local thickness: {msg}"
    );
    let v = legal(&msg);
    assert!(v > 0.0 && v < 4.0, "{msg}");
    let mut ok = base.clone();
    ok.push(shell(&format!("{v} mm")));
    assert_eq!(status(&run(&ok), "sh").0, "ok", "{v}");
}

#[test]
fn draft_works_and_past_the_limit_is_refused_with_the_legal_value() {
    // A 20 × 20 × 10 block; its four sides drafted about the bottom (the Top plane).
    let base = block(20.0, 20.0, 10.0);
    let rg = run(&base);
    let b = &rg.bodies[0];
    let sides: Vec<String> = b
        .face_descriptors()
        .iter()
        .filter(|d| d.normal.is_some_and(|n| n[2].abs() < 1e-6))
        .map(|d| format!("face:{}", b.faces[d.index as usize]))
        .collect();
    assert_eq!(sides.len(), 4);
    let draft = |a: &str| {
        feature(
            "dr",
            "draft",
            "C",
            vec![
                ("faces", refs(&sides)),
                ("neutral", r1("plane:top")),
                ("angle", expr(a)),
            ],
        )
    };

    // A small draft builds and tapers the block (volume changes, top face shrinks or grows).
    let mut fs = base.clone();
    fs.push(draft("5 deg"));
    let rg5 = run(&fs);
    assert_eq!(status(&rg5, "dr").0, "ok", "{:?}", status(&rg5, "dr"));
    let v0 = rg.bodies[0].shape.volume().unwrap();
    let v5 = rg5.bodies[0].shape.volume().unwrap();
    assert!((v5 - v0).abs() > 1.0, "{v0} → {v5}");
    // Which sign narrows the top: that one runs out at 45°.
    let narrows = if v5 < v0 { "" } else { "-" };
    let mut fs = base.clone();
    fs.push(draft(&format!("{narrows}50 deg")));
    let (st, msg) = status(&run(&fs), "dr");
    eprintln!("{msg}");
    assert_eq!(st, "error");
    assert!(
        msg.contains("refused: the largest draft those 4 faces take is"),
        "{msg}"
    );
    let v = legal(&msg);
    assert!(v.abs() > 30.0 && v.abs() < 45.0, "{msg}");
    let mut ok = base.clone();
    ok.push(draft(&format!("{v} deg")));
    assert_eq!(status(&run(&ok), "dr").0, "ok", "{v}");
}
