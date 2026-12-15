//! R8-A: the Hole wizard on the kernel. Volumes against hand calculations,
//! callouts, cosmetic threads on tapped holes, hole series, up-to
//! terminations, breakout warnings and pre-R8 documents.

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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}

/// A w×20 rectangle with a point at (10, 10).
fn rect(w: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"a","x":0,"y":0},{"id":"b","x":w,"y":0},{"id":"c","x":w,"y":20},{"id":"d","x":0,"y":20},{"id":"h","x":10,"y":10}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": [{"type":"fix","p":"a","x":0,"y":0},{"type":"fix","p":"b","x":w,"y":0},{"type":"fix","p":"c","x":w,"y":20},{"type":"fix","p":"d","x":0,"y":20},{"type":"fix","p":"h","x":10,"y":10}]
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

/// 40×20×10 plate on Top; holes go at (10, 10).
fn plate() -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect(40.0))),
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
    ]
}
const PLATE: f64 = 40.0 * 20.0 * 10.0;

fn with_hole(params: Vec<(&str, ParamValue)>) -> Regen {
    let mut fs = plate();
    let mut all = vec![("points", refs(&["spoint:sk:h"]))];
    all.extend(params);
    fs.push(feature("ho", "hole", "C", all));
    regenerate(&doc(fs), "t", None).unwrap()
}

fn removed(rg: &Regen) -> f64 {
    PLATE
        - rg.bodies
            .iter()
            .map(|b| b.shape.volume().unwrap())
            .sum::<f64>()
}

fn cyl(d: f64, h: f64) -> f64 {
    PI * (d / 2.0).powi(2) * h
}
fn cone(d1: f64, d2: f64, h: f64) -> f64 {
    let (r1, r2) = (d1 / 2.0, d2 / 2.0);
    PI * h / 3.0 * (r1 * r1 + r1 * r2 + r2 * r2)
}
fn tip(d: f64, angle: f64) -> f64 {
    cone(d, 0.0, (d / 2.0) / (angle.to_radians() / 2.0).tan())
}

fn close(got: f64, want: f64, tol: f64, what: &str) {
    assert!(
        (got - want).abs() <= tol,
        "{what}: removed {got} mm³, expected {want} mm³"
    );
}

fn ok(rg: &Regen) {
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
}

#[test]
fn each_hole_type_removes_what_the_tables_say() {
    // Drilled Ø5, blind 6 with a 118° point.
    let rg = with_hole(vec![
        ("type", choice("drilled")),
        ("diameter", expr("5 mm")),
        ("end", choice("blind")),
        ("depth", expr("6 mm")),
    ]);
    ok(&rg);
    close(
        removed(&rg),
        cyl(5.0, 6.0) + tip(5.0, 118.0),
        1e-3,
        "drilled",
    );
    assert_eq!(rg.holes[0].callout, "⌀5 ↧ 6");
    // Flat bottom, 135° point.
    let rg = with_hole(vec![
        ("type", choice("drilled")),
        ("diameter", expr("5 mm")),
        ("end", choice("blind")),
        ("depth", expr("6 mm")),
        ("bottom", choice("flat")),
    ]);
    close(removed(&rg), cyl(5.0, 6.0), 1e-3, "flat bottom");
    let rg = with_hole(vec![
        ("type", choice("drilled")),
        ("diameter", expr("5 mm")),
        ("end", choice("blind")),
        ("depth", expr("6 mm")),
        ("tip_angle", expr("135 deg")),
    ]);
    close(
        removed(&rg),
        cyl(5.0, 6.0) + tip(5.0, 135.0),
        1e-3,
        "135° point",
    );
    // Clearance M5 normal (ISO 273 medium Ø5.5), through.
    let rg = with_hole(vec![("type", choice("clearance")), ("size", text("M5"))]);
    close(removed(&rg), cyl(5.5, 10.0), 1e-3, "clearance");
    // Counterbore for ISO 4762 M5: Ø10 × 5.4.
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M5")),
        ("style", choice("counterbore")),
    ]);
    close(
        removed(&rg),
        cyl(10.0, 5.4) + cyl(5.5, 4.6),
        1e-3,
        "counterbore",
    );
    assert_eq!(rg.holes[0].callout_lines, vec!["⌀5.5 THRU", "⌴ ⌀10 ↧ 5.4"]);
    // ISO 7380 button head M5: Ø10.5 × 3.2.
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M5")),
        ("style", choice("counterbore")),
        ("fastener", choice("iso7380")),
    ]);
    close(
        removed(&rg),
        cyl(10.5, 3.2) + cyl(5.5, 6.8),
        1e-3,
        "button head counterbore",
    );
    // Countersink for ISO 10642 M5: Ø11.2 × 90° (the tool's rim is 1 µm wider).
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M5")),
        ("style", choice("countersink")),
    ]);
    let h = (11.2 - 5.5) / 2.0;
    close(
        removed(&rg),
        cone(11.2, 5.5, h) + cyl(5.5, 10.0 - h),
        0.2,
        "countersink",
    );
    assert_eq!(rg.holes[0].callout_lines[1], "⌵ ⌀11.2 × 90°");
    // Spotface for an ISO 4032 M8 nut: Ø(e + 2 → 17) × 1 over Ø9.
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M8")),
        ("style", choice("spotface")),
    ]);
    close(
        removed(&rg),
        cyl(17.0, 1.0) + cyl(9.0, 9.0),
        1e-3,
        "spotface",
    );
    assert_eq!(rg.holes[0].callout, "⌀9 THRU · SF ⌀17 ↧ 1");
    // Counterdrill Ø10 × 3, 118° shoulder, over Ø5.5.
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M5")),
        ("style", choice("counterdrill")),
    ]);
    let ch = (10.0 - 5.5) / 2.0 / (59f64).to_radians().tan();
    close(
        removed(&rg),
        cyl(10.0, 3.0) + cone(10.0, 5.5, ch) + cyl(5.5, 10.0 - 3.0 - ch),
        1e-3,
        "counterdrill",
    );
}

#[test]
fn tapped_holes_cut_the_tap_drill_and_register_a_thread() {
    // M6 blind: Ø5 drill 8 deep with a point, thread 6 deep.
    let rg = with_hole(vec![
        ("type", choice("tapped")),
        ("size", text("M6")),
        ("end", choice("blind")),
        ("depth", expr("8 mm")),
        ("thread_depth", expr("6 mm")),
    ]);
    ok(&rg);
    close(
        removed(&rg),
        cyl(5.0, 8.0) + tip(5.0, 118.0),
        1e-3,
        "tapped blind",
    );
    assert_eq!(rg.holes[0].callout_lines, vec!["M6x1-6H ↧ 6", "⌀5 ↧ 8"]);
    let threads = rg.threads();
    assert_eq!(threads.len(), 1, "a tapped hole marks its thread");
    let t = &threads[0];
    assert!(t.internal && (t.length - 6.0).abs() < 1e-6, "{t:?}");
    assert_eq!(
        (t.designation.as_str(), t.class.as_str(), t.note.as_str()),
        ("M6x1", "6H", "M6x1-6H ↧ 6")
    );
    // The sketch is on the plate's bottom face: the thread starts at the
    // entry (z = 0) and runs up with the drill.
    assert!(
        t.start[2].abs() < 1e-6 && (t.end[2] - 6.0).abs() < 1e-6,
        "{:?} {:?}",
        t.start,
        t.end
    );
    // Through, class 5H, left hand: thread over the whole hole.
    let rg = with_hole(vec![
        ("type", choice("tapped")),
        ("size", text("M6")),
        ("thread_class", text("5H")),
        ("hand", choice("left")),
    ]);
    ok(&rg);
    close(removed(&rg), cyl(5.0, 10.0), 1e-3, "tapped through");
    assert_eq!(rg.holes[0].callout, "M6x1-5H-LH THRU");
    assert!((rg.threads()[0].length - 10.0).abs() < 1e-6);
    // Fine pitch and a thread relief: Ø7 drill, groove Ø8.3 × 3 below the thread.
    let rg = with_hole(vec![
        ("type", choice("tapped")),
        ("size", text("M8x1")),
        ("end", choice("blind")),
        ("depth", expr("9 mm")),
        ("thread_depth", expr("5 mm")),
        ("thread_relief", ParamValue::Bool(true)),
        ("bottom", choice("flat")),
    ]);
    ok(&rg);
    close(
        removed(&rg),
        cyl(7.0, 9.0) + cyl(8.3, 3.0) - cyl(7.0, 3.0),
        1e-3,
        "relief",
    );
    // The thread depth is checked against the drill, naming the fix.
    let rg = with_hole(vec![
        ("type", choice("tapped")),
        ("size", text("M6")),
        ("end", choice("blind")),
        ("depth", expr("6 mm")),
        ("thread_depth", expr("8 mm")),
    ]);
    assert_eq!(rg.status["ho"].status, "error");
    assert_eq!(rg.status["ho"].message.as_deref(), Some("thread depth 8 mm is deeper than the drill depth 6 mm: set thread depth to 6 mm or less, or drill deeper"));
    // A class for the wrong side is refused.
    let rg = with_hole(vec![
        ("type", choice("tapped")),
        ("size", text("M6")),
        ("thread_class", text("6g")),
    ]);
    assert!(rg.status["ho"]
        .message
        .as_deref()
        .unwrap()
        .contains("is an external (bolt) class"));
    // Not an ISO 261 thread: the nearest sizes.
    let rg = with_hole(vec![("type", choice("tapped")), ("size", text("M7x0.3"))]);
    assert_eq!(
        rg.status["ho"].message.as_deref(),
        Some("M7x0.3 is not an ISO 261 thread; nearest: M7x1, M7x0.75")
    );
}

#[test]
fn tapered_npt_hole_reamed_to_the_taper() {
    // 1/8-27 NPT, reamed 1:16 over the effective thread length L2, flat bottom.
    let rg = with_hole(vec![
        ("type", choice("tapered_tapped")),
        ("standard", choice("npt")),
        ("size", text("1/8")),
        ("end", choice("blind")),
        ("depth", expr("9.5 mm")),
        ("thread_depth", expr("auto")),
        ("taper_bore", choice("reamed")),
        ("bottom", choice("flat")),
    ]);
    ok(&rg);
    let e1 = (0.36351 + 0.1615 / 16.0) * 25.4;
    let top = e1 - 0.8 * 25.4 / 27.0;
    let l2 = 0.2639 * 25.4;
    let bottom = top - l2 / 16.0;
    close(
        removed(&rg),
        cone(top, bottom, l2) + cyl(bottom, 9.5 - l2),
        1e-3,
        "NPT reamed",
    );
    assert_eq!(rg.holes[0].callout_lines[0], "1/8-27 NPT ↧ 6.703");
    // A straight tap drill (R, 0.339 in).
    let rg = with_hole(vec![
        ("type", choice("tapered_tapped")),
        ("standard", choice("npt")),
        ("size", text("1/8")),
        ("end", choice("blind")),
        ("depth", expr("9.5 mm")),
        ("thread_depth", expr("auto")),
        ("bottom", choice("flat")),
    ]);
    close(removed(&rg), cyl(0.339 * 25.4, 9.5), 1e-3, "NPT drilled");
    assert_eq!(rg.threads().len(), 1);
    // Rc1/4 (ISO 7-1) and a parallel size refused as tapered.
    let rg = with_hole(vec![
        ("type", choice("tapered_tapped")),
        ("standard", choice("bsp")),
        ("size", text("1/4")),
        ("bottom", choice("flat")),
    ]);
    ok(&rg);
    assert_eq!(rg.holes[0].callout, "Rc1/4 THRU");
    let rg = with_hole(vec![
        ("type", choice("tapered_tapped")),
        ("standard", choice("bsp")),
        ("size", text("G1/4")),
    ]);
    assert!(rg.status["ho"]
        .message
        .as_deref()
        .unwrap()
        .contains("parallel thread"));
}

#[test]
fn up_to_next_face_and_flip() {
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M5")),
        ("end", choice("up_to_next")),
    ]);
    ok(&rg);
    close(removed(&rg), cyl(5.5, 10.0), 1e-2, "up to next");
    assert_eq!(rg.holes[0].callout, "⌀5.5 THRU");
    let rg = with_hole(vec![
        ("type", choice("clearance")),
        ("size", text("M5")),
        ("end", choice("up_to_face")),
        ("up_to", refs(&["face:ex.end"])),
    ]);
    ok(&rg);
    close(removed(&rg), cyl(5.5, 10.0), 1e-3, "up to face");
    assert_eq!(rg.holes[0].callout, "⌀5.5 ↧ 10");
    let rg = with_hole(vec![
        ("type", choice("drilled")),
        ("diameter", expr("4 mm")),
        ("end", choice("blind")),
        ("depth", expr("3 mm")),
        ("bottom", choice("flat")),
        ("flip", ParamValue::Bool(true)),
    ]);
    // The sketch is on the bottom face (z = 0): unflipped it drills up; flipped it misses.
    assert!(
        rg.status["ho"]
            .message
            .as_deref()
            .unwrap_or("")
            .contains("removed no material"),
        "{:?}",
        rg.status["ho"]
    );
    let rg = with_hole(vec![
        ("type", choice("drilled")),
        ("diameter", expr("4 mm")),
        ("end", choice("blind")),
        ("depth", expr("3 mm")),
        ("bottom", choice("flat")),
    ]);
    close(
        removed(&rg),
        cyl(4.0, 3.0),
        1e-3,
        "drill up from the bottom",
    );
}

/// Three plates: z 0–10 (40 wide), 12–18 and 20–26, and a point above them.
fn stack() -> Vec<Feature> {
    let mut fs = plate();
    for (i, (z, h)) in [(12.0, 6.0), (20.0, 6.0)].iter().enumerate() {
        let pl = format!("pl{i}");
        let sk = format!("s{i}");
        fs.push(feature(
            &pl,
            "plane",
            &format!("C{i}"),
            vec![
                ("reference", refs(&["plane:top"])),
                ("offset", expr(&format!("{z} mm"))),
            ],
        ));
        fs.push(feature(
            &sk,
            "sketch",
            &format!("D{i}"),
            vec![
                ("plane", refs(&[&format!("feature:{pl}")])),
                ("geometry", ParamValue::Json(rect(40.0))),
            ],
        ));
        fs.push(feature(
            &format!("e{i}"),
            "extrude",
            &format!("E{i}"),
            vec![
                ("profiles", refs(&[&format!("region:{sk}:l1+l2+l3+l4")])),
                ("depth", expr(&format!("{h} mm"))),
                ("operation", choice("new")),
            ],
        ));
    }
    fs.push(feature(
        "top",
        "plane",
        "F",
        vec![
            ("reference", refs(&["plane:top"])),
            ("offset", expr("36 mm")),
        ],
    ));
    fs.push(feature(
        "ps",
        "sketch",
        "G",
        vec![
            ("plane", refs(&["feature:top"])),
            ("geometry", ParamValue::Json(rect(40.0))),
        ],
    ));
    fs
}

#[test]
fn hole_series_through_three_parts() {
    let mut fs = stack();
    fs.push(feature(
        "ho",
        "hole",
        "H",
        vec![
            ("points", refs(&["spoint:ps:h"])),
            ("series", ParamValue::Bool(true)),
            ("type", choice("tapped")),
            ("size", text("M5")),
            ("style", choice("counterbore")),
            ("end", choice("blind")),
            ("depth", expr("8 mm")),
            ("thread_depth", expr("6 mm")),
        ],
    ));
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    ok(&rg);
    assert_eq!(rg.bodies.len(), 3);
    let vol = |z: f64| {
        rg.bodies
            .iter()
            .find(|b| {
                b.shape.bounding_box_fast().unwrap().unwrap().max[2] > z - 0.1
                    && b.shape.bounding_box_fast().unwrap().unwrap().max[2] < z + 0.1
            })
            .unwrap()
            .shape
            .volume()
            .unwrap()
    };
    let slab = |t: f64| 40.0 * 20.0 * t;
    close(
        slab(6.0) - vol(26.0),
        cyl(10.0, 5.4) + cyl(5.5, 0.6),
        1e-3,
        "first part: counterbore + clearance",
    );
    close(
        slab(6.0) - vol(18.0),
        cyl(5.5, 6.0),
        1e-3,
        "middle part: clearance",
    );
    close(
        slab(10.0) - vol(10.0),
        cyl(4.2, 8.0) + tip(4.2, 118.0),
        1e-3,
        "last part: tapped",
    );
    let segs: Vec<&str> = rg.holes.iter().map(|h| h.callout.as_str()).collect();
    assert_eq!(
        segs,
        vec![
            "⌀5.5 THRU · ⌴ ⌀10 ↧ 5.4",
            "⌀5.5 THRU",
            "M5x0.8-6H ↧ 6 · ⌀4.2 ↧ 8"
        ]
    );
    assert!(rg.holes.iter().all(|h| h.body.is_some()));
    assert_eq!(rg.threads().len(), 1);
}

#[test]
fn surface_normal_on_a_cylinder_and_breakout_warnings() {
    // A Ø30 × 40 shaft lying along X; a point on a sketch above it drills
    // square to the curved face with a spotface seated at the axis point.
    let circle = json!({
        "points": [{"id":"o","x":0,"y":0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":15}],
        "constraints": [{"type":"fix","p":"o","x":0,"y":0}]
    });
    let point = json!({
        "points": [{"id":"q","x":20,"y":6}],
        "entities": [], "constraints": [{"type":"fix","p":"q","x":20,"y":6}]
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:right"])),
                ("geometry", ParamValue::Json(circle)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr("40 mm")),
            ],
        ),
        feature(
            "up",
            "plane",
            "C",
            vec![
                ("reference", refs(&["plane:top"])),
                ("offset", expr("30 mm")),
            ],
        ),
        feature(
            "pk",
            "sketch",
            "D",
            vec![
                ("plane", refs(&["feature:up"])),
                ("geometry", ParamValue::Json(point)),
            ],
        ),
        feature(
            "ho",
            "hole",
            "E",
            vec![
                ("points", refs(&["spoint:pk:q"])),
                ("type", choice("clearance")),
                ("size", text("M5")),
                ("style", choice("spotface")),
                ("spotface_depth", expr("2 mm")),
                ("axis", choice("surface")),
                ("end", choice("blind")),
                ("depth", expr("8 mm")),
                ("bottom", choice("flat")),
            ],
        ),
    ];
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status["ho"]);
    let h = &rg.holes[0];
    let n = [0.0, 6.0 / 15.0, (225.0f64 - 36.0).sqrt() / 15.0];
    assert!(
        (h.axis[1] + n[1]).abs() < 1e-3 && (h.axis[2] + n[2]).abs() < 1e-3,
        "drills along the surface normal: {:?}",
        h.axis
    );
    // The entry is on the cylinder's top line.
    let r = (h.point[1].powi(2) + h.point[2].powi(2)).sqrt();
    assert!((r - 15.0).abs() < 1e-3, "{:?}", h.point);
    // A counterbore near the plate's edge breaks out: a structured warning.
    let mut fs = plate();
    let mut sk = rect(40.0);
    sk["points"][4] = json!({"id":"h","x":3,"y":10});
    sk["constraints"][4] = json!({"type":"fix","p":"h","x":3,"y":10});
    fs[0] = feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(sk)),
        ],
    );
    fs.push(feature(
        "ho",
        "hole",
        "C",
        vec![
            ("points", refs(&["spoint:sk:h"])),
            ("type", choice("clearance")),
            ("size", text("M5")),
            ("style", choice("counterbore")),
        ],
    ));
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    assert_eq!(rg.status["ho"].status, "warning", "{:?}", rg.status["ho"]);
    assert!(rg.status["ho"]
        .message
        .as_deref()
        .unwrap()
        .contains("counterbore (Ø 10 mm) breaks out"));
    let data = rg.status["ho"].data.as_ref().unwrap();
    assert!(data["warnings"][0].as_str().unwrap().contains("breaks out"));
}

#[test]
fn pre_r8_hole_documents_rebuild_to_the_same_volume() {
    // Exactly the parameters a pre-R8 UI stored (every key of the old
    // catalogue, no R8 key), for each old type and style.
    let old = |kind: &str,
               standard: &str,
               size: &str,
               style: &str,
               end: &str|
     -> Vec<(&'static str, ParamValue)> {
        vec![
            ("style", choice(style)),
            ("type", choice(kind)),
            ("standard", choice(standard)),
            ("size", text(size)),
            ("fit", choice("normal")),
            ("diameter", expr("5 mm")),
            ("end", choice(end)),
            ("depth", expr("8 mm")),
            ("thread_depth", expr("6 mm")),
            ("thread_class", text("6H")),
            ("modeled_thread", ParamValue::Bool(false)),
            ("cbore_diameter", expr("auto")),
            ("cbore_depth", expr("auto")),
            ("csink_diameter", expr("auto")),
            ("csink_angle", expr("90 deg")),
            ("tip_angle", expr("118 deg")),
        ]
    };
    let inch = 25.4;
    let cases: Vec<(Vec<(&str, ParamValue)>, f64)> = vec![
        (
            old("drilled", "iso", "M5", "simple", "blind"),
            cyl(5.0, 8.0) + tip(5.0, 118.0),
        ),
        (
            old("clearance", "iso", "M5", "simple", "through_all"),
            cyl(5.5, 10.0),
        ),
        (
            old("tapped", "iso", "M5", "simple", "blind"),
            cyl(4.2, 8.0) + tip(4.2, 118.0),
        ),
        (
            old("tapped", "ansi_inch", "1/4-20", "simple", "through_all"),
            cyl(0.201 * inch, 10.0),
        ),
        (
            old("clearance", "iso", "M5", "counterbore", "through_all"),
            cyl(10.0, 5.4) + cyl(5.5, 4.6),
        ),
        (
            old("drilled", "iso", "M5", "counterbore", "through_all"),
            cyl(10.0, 5.4) + cyl(5.0, 4.6),
        ),
        (
            old(
                "clearance",
                "ansi_inch",
                "#10-24",
                "counterbore",
                "through_all",
            ),
            cyl(0.375 * inch, 0.19 * inch) + cyl(0.201 * inch, 10.0 - 0.19 * inch),
        ),
    ];
    for (params, want) in cases {
        let what = format!("{:?}", &params[..4]);
        let rg = with_hole(params);
        assert_eq!(
            rg.status["ho"].status, "ok",
            "{what}: {:?}",
            rg.status["ho"]
        );
        close(removed(&rg), want, 1e-3, &what);
    }
    // The inch countersink keeps its stored 90° (the 82° default is for new holes).
    let rg = with_hole(old(
        "clearance",
        "ansi_inch",
        "1/4-20",
        "countersink",
        "through_all",
    ));
    let (d, s) = (0.507 * inch, 0.266 * inch);
    let h = (d - s) / 2.0;
    close(
        removed(&rg),
        cone(d, s, h) + cyl(s, 10.0 - h),
        0.2,
        "inch countersink",
    );
}

#[test]
fn ap242_export_carries_hole_and_thread_notes_and_reads_them_back() {
    let mut fs = plate();
    let mut sk = rect(40.0);
    sk["points"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"g","x":30,"y":10}));
    sk["constraints"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"fix","p":"g","x":30,"y":10}));
    fs[0] = feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(sk)),
        ],
    );
    fs.push(feature(
        "ho",
        "hole",
        "C",
        vec![
            ("points", refs(&["spoint:sk:h"])),
            ("type", choice("tapped")),
            ("size", text("M6")),
            ("end", choice("blind")),
            ("depth", expr("8 mm")),
            ("thread_depth", expr("6 mm")),
        ],
    ));
    fs.push(feature(
        "cb",
        "hole",
        "D",
        vec![
            ("points", refs(&["spoint:sk:g"])),
            ("type", choice("clearance")),
            ("size", text("M5")),
            ("style", choice("counterbore")),
        ],
    ));
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    ok(&rg);
    let (bytes, report) = gc_features::regen::pmi::to_step(&rg, &[], None).unwrap();
    assert!(
        String::from_utf8_lossy(&bytes).contains("M6x1-6H"),
        "the note text is in the file"
    );
    let rt = &report["roundtrip"];
    assert_eq!(rt["ok"], true, "{rt}");
    let notes = rt["notes"].as_array().unwrap();
    let texts: Vec<&str> = notes.iter().map(|n| n["text"].as_str().unwrap()).collect();
    assert_eq!(
        texts,
        vec!["M6x1-6H ↧ 6 · ⌀5 ↧ 8", "⌀5.5 THRU · ⌴ ⌀10 ↧ 5.4"],
        "the tapped hole's thread is in its callout, written once"
    );
    assert!(notes
        .iter()
        .all(|n| n["read_back"] == true && n["face"].as_str().unwrap().starts_with("face:")));
    // Read back from the bytes alone, attached to the drilled faces.
    let back = gc_occt::pmi::read_step(&bytes).unwrap();
    let m6 = back
        .iter()
        .find(|r| r.name == "M6x1-6H ↧ 6 · ⌀5 ↧ 8")
        .unwrap();
    assert_eq!((m6.class, m6.kind.as_str()), ("dimension", "diameter"));
    assert!((m6.value - 5.0).abs() < 1e-9 && m6.first.len() == 1 && m6.first[0].1);
}

#[test]
fn ap242_export_carries_a_cosmetic_thread_note() {
    let shaft = json!({
        "points": [{"id":"o","x":0,"y":0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":4}],
        "constraints": [{"type":"fix","p":"o","x":0,"y":0}]
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(shaft)),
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
                ("designation", text("M8x1 LH")),
                ("length", expr("12 mm")),
            ],
        ),
    ];
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    ok(&rg);
    assert_eq!(rg.threads()[0].note, "M8x1-6g-LH ↧ 12");
    let (_, report) = gc_features::regen::pmi::to_step(&rg, &[], None).unwrap();
    assert_eq!(report["roundtrip"]["notes"][0]["text"], "M8x1-6g-LH ↧ 12");
    assert_eq!(report["roundtrip"]["ok"], true, "{}", report["roundtrip"]);
}

#[test]
fn angled_entry_drills_along_the_axis_given() {
    // A 45° sketch line as the axis: through a 10 mm plate, a Ø4 cylinder
    // removes π r² t / cos 45°.
    let line = json!({
        "points": [{"id":"a","x":0,"y":0},{"id":"b","x":10,"y":10}],
        "entities": [{"type":"line","id":"l","p1":"a","p2":"b"}],
        "constraints": [{"type":"fix","p":"a","x":0,"y":0},{"type":"fix","p":"b","x":10,"y":10}]
    });
    let point = json!({ "points": [{"id":"q","x":20,"y":10}], "entities": [], "constraints": [{"type":"fix","p":"q","x":20,"y":10}] });
    let mut fs = plate();
    fs.push(feature(
        "ax",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:front"])),
            ("geometry", ParamValue::Json(line)),
        ],
    ));
    fs.push(feature(
        "up",
        "plane",
        "D",
        vec![
            ("reference", refs(&["plane:top"])),
            ("offset", expr("10 mm")),
        ],
    ));
    fs.push(feature(
        "pt",
        "sketch",
        "E",
        vec![
            ("plane", refs(&["feature:up"])),
            ("geometry", ParamValue::Json(point)),
        ],
    ));
    fs.push(feature(
        "ho",
        "hole",
        "F",
        vec![
            ("points", refs(&["spoint:pt:q"])),
            ("type", choice("drilled")),
            ("diameter", expr("4 mm")),
            ("direction", refs(&["sline:ax:l"])),
        ],
    ));
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    ok(&rg);
    close(
        removed(&rg),
        cyl(4.0, 10.0) / (PI / 4.0).cos(),
        1e-3,
        "45° hole",
    );
    let a = rg.holes[0].axis;
    assert!(
        (a[2] + (0.5f64).sqrt()).abs() < 1e-9,
        "into the plate at 45°: {a:?}"
    );
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration equals a full rebuild for a tapped, counterbored
/// hole series through three parts (callouts, threads, several bodies).
#[test]
fn incremental_matches_full_rebuild_hole_series() {
    let mut fs = stack();
    fs.push(feature(
        "ho",
        "hole",
        "H",
        vec![
            ("points", refs(&["spoint:ps:h"])),
            ("series", ParamValue::Bool(true)),
            ("type", choice("tapped")),
            ("size", text("M5")),
            ("style", choice("counterbore")),
            ("end", choice("blind")),
            ("depth", expr("8 mm")),
            ("thread_depth", expr("6 mm")),
        ],
    ));
    let d = doc(fs);
    ok(&regenerate(&d, "t", None).unwrap());
    let s = incremental::check(&d, "t", &[]);
    assert!(s.reused > 0, "{s:?}");
}

/// An `up_to_next` tapped hole (`thread_through: true`) over a smaller concentric
/// pilot hole and breaking into an internal cylindrical cavity must succeed,
/// clear the curved cavity wall cleanly, and honour `thread_through: true`.
#[test]
fn up_to_next_tapped_over_pilot_and_curved_cavity() {
    let block = json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":20,"y":0},
            {"id":"c","x":20,"y":20},{"id":"d","x":0,"y":20}
        ],
        "entities": [
            {"id":"e1","type":"line","p1":"a","p2":"b"},
            {"id":"e2","type":"line","p1":"b","p2":"c"},
            {"id":"e3","type":"line","p1":"c","p2":"d"},
            {"id":"e4","type":"line","p1":"d","p2":"a"}
        ],
        "constraints": [
            {"type":"fix","p":"a","x":0,"y":0},
            {"type":"fix","p":"b","x":20,"y":0},
            {"type":"fix","p":"c","x":20,"y":20},
            {"type":"fix","p":"d","x":0,"y":20}
        ]
    });
    let cross = json!({
        "points": [{"id":"c","x":10,"y":10}],
        "entities": [{"id":"ci","type":"circle","center":"c","r":4.0}],
        "constraints": [{"type":"fix","p":"c","x":10,"y":10},{"type":"diameter","circle":"ci","d":8.0}]
    });
    let pt = json!({
        "points": [{"id":"h","x":10,"y":10}],
        "entities": [],
        "constraints": [{"type":"fix","p":"h","x":10,"y":10}]
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "a",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(block)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "b",
            vec![
                ("profiles", refs(&["region:sk:e1+e2+e3+e4"])),
                ("depth", expr("20 mm")),
            ],
        ),
        feature(
            "sk_x",
            "sketch",
            "c",
            vec![
                ("plane", refs(&["plane:front"])),
                ("geometry", ParamValue::Json(cross)),
            ],
        ),
        feature(
            "ex_x",
            "extrude",
            "d",
            vec![
                ("profiles", refs(&["region:sk_x:ci"])),
                ("operation", choice("remove")),
                ("end", choice("symmetric")),
                ("depth", expr("30 mm")),
            ],
        ),
        feature(
            "sk_p",
            "sketch",
            "e",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(pt)),
            ],
        ),
        feature(
            "pilot",
            "hole",
            "f",
            vec![
                ("points", refs(&["spoint:sk_p:h"])),
                ("type", choice("drilled")),
                ("diameter", expr("2.5 mm")),
                ("end", choice("up_to_next")),
            ],
        ),
        feature(
            "tap",
            "hole",
            "g",
            vec![
                ("points", refs(&["spoint:sk_p:h"])),
                ("type", choice("tapped")),
                ("size", text("M4")),
                ("end", choice("up_to_next")),
                ("thread_through", ParamValue::Bool(true)),
            ],
        ),
    ];
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    ok(&rg);
    assert_eq!(rg.threads().len(), 1);
}

/// An offset construction plane outside a solid (> 1 mm away) still aims holes
/// into the solid, and `axis: "surface"` picks the nearest entry instead of
/// jumping across to an opposite rim.
#[test]
fn hole_on_offset_plane_drills_toward_solid() {
    let ring = json!({
        "points": [{"id":"c","x":0,"y":0}],
        "entities": [
            {"id":"o","type":"circle","center":"c","r":20.0},
            {"id":"i","type":"circle","center":"c","r":6.0}
        ],
        "constraints": [
            {"type":"fix","p":"c","x":0,"y":0},
            {"type":"diameter","circle":"o","d":40.0},
            {"type":"diameter","circle":"i","d":12.0}
        ]
    });
    let pt = json!({
        "points": [{"id":"q","x":0,"y":5}],
        "entities": [],
        "constraints": [{"type":"fix","p":"q","x":0,"y":5}]
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "a",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(ring)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "b",
            vec![
                ("profiles", refs(&["region:sk:o-i"])),
                ("depth", expr("10 mm")),
            ],
        ),
        feature(
            "pl",
            "plane",
            "c",
            vec![
                ("reference", refs(&["plane:front"])),
                ("offset", expr("-22 mm")),
            ],
        ),
        feature(
            "sk_h",
            "sketch",
            "d",
            vec![
                ("plane", refs(&["feature:pl"])),
                ("geometry", ParamValue::Json(pt)),
            ],
        ),
        feature(
            "ho",
            "hole",
            "e",
            vec![
                ("points", refs(&["spoint:sk_h:q"])),
                ("axis", choice("surface")),
                ("type", choice("drilled")),
                ("diameter", expr("3 mm")),
                ("end", choice("blind")),
                ("depth", expr("4 mm")),
            ],
        ),
    ];
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    ok(&rg);
    // Entry must be on the +Y side (y = +20), not the far -Y side (y = -20).
    let hole = &rg.holes[0];
    assert!(
        hole.point[1] > 19.0,
        "expected +Y entry near 20, got {:?}",
        hole.point
    );
    assert!(
        hole.axis[1] < -0.9,
        "expected -Y drill direction, got {:?}",
        hole.axis
    );
}
