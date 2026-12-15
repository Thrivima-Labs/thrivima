//! R8-B: modeled threads, representation levels, the per-part override,
//! old documents, caches.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::thread_model::{cache_stats, without_modeled_threads};
use gc_features::regen::{regenerate, to_json, Regen};
use serde_json::json;
use std::f64::consts::{PI, TAU};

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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

fn doc(features: Vec<Feature>, parts: Option<serde_json::Value>) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
    }
    if let Some(serde_json::Value::Object(m)) = parts {
        ps.collections
            .insert("parts".into(), m.into_iter().collect());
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

fn circle_sketch(id: &str, r: f64, order: &str, plane: &str) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&[plane])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"o","x":0,"y":0},{"id":"e","x":r,"y":0}],
                    "entities": [{"type":"circle","id":"c1","center":"o","r":r}],
                    "constraints": [{"type":"fix","p":"o","x":0,"y":0}]
                })),
            ),
        ],
    )
}

/// A Ø`2r` shaft `depth` long standing on Top.
fn shaft(r: f64, depth: &str) -> Vec<Feature> {
    vec![
        circle_sketch("sk", r, "A", "plane:top"),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr(depth)),
            ],
        ),
    ]
}

fn thread(face: &str, designation: &str, length: &str, rep: &str) -> Feature {
    feature(
        "th",
        "thread",
        "C",
        vec![
            ("face", refs(&[face])),
            ("designation", text(designation)),
            ("length", expr(length)),
            ("representation", choice(rep)),
        ],
    )
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn report(rg: &Regen) -> serde_json::Value {
    serde_json::to_value(rg.thread_reports()).unwrap()
}

/// ISO 68-1 groove a Ø6 × 1 shaft loses per mm, by hand (Pappus):
/// ∫ (P/4 + 2 tan 30° (r − r₀)) 2π r dr from r₀ = 3 − 5H/8 to 3, ÷ P.
fn m6_groove_per_mm() -> f64 {
    let h = 3f64.sqrt() / 2.0;
    let r0 = 3.0 - 5.0 * h / 8.0;
    let k = 2.0 * 30f64.to_radians().tan();
    let f = |r: f64| (0.25 - k * r0) * r * r / 2.0 + k * r * r * r / 3.0;
    TAU * (f(3.0) - f(r0))
}

#[test]
fn modeled_shaft_thread_cuts_the_pappus_volume_and_switches_back_exactly() {
    let plain = regenerate(&doc(shaft(3.0, "20 mm"), None), "t", None).unwrap();
    let v0 = volume(&plain);
    assert!((v0 - PI * 9.0 * 20.0).abs() < 1e-3);

    // 12 mm from the bottom end (open: the shaft ends there), vanishing 2 mm before the rest of the shank.
    let mut fs = shaft(3.0, "20 mm");
    fs.push(thread("face:ex.side.c1", "M6x1", "12 mm", "modeled"));
    let rg = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    let v1 = volume(&rg);
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    // Full thread over 10 mm, the runout (2 pitches) takes about half of its share.
    let full = m6_groove_per_mm();
    let removed = v0 - v1;
    assert!(
        removed > full * 10.5 && removed < full * 12.0,
        "removed {removed}, full-thread rate {full}/mm"
    );
    let r = report(&rg);
    assert_eq!(r[0]["representation"], "modeled");
    assert_eq!(r[0]["source"], "feature");
    assert_eq!(r[0]["geometry"]["profile"], "iso68");
    assert_eq!(r[0]["geometry"]["open_start"], true);
    assert_eq!(r[0]["geometry"]["open_end"], false);
    assert!((r[0]["geometry"]["minor_mm"].as_f64().unwrap() - 4.917).abs() < 1e-3);
    assert!((r[0]["volume_delta_mm3"].as_f64().unwrap() - removed).abs() < 1e-6);

    // The cosmetic thread is still reported (drawings, PMI), its curves are not drawn.
    assert_eq!(rg.threads().len(), 1);
    let j = to_json(&rg, 1.0);
    let edges = j["bodies"][0]["edges"].as_array().unwrap();
    assert!(!edges
        .iter()
        .any(|e| e["ref"].as_str().unwrap().starts_with("thread:")));
    assert!(j["bodies"][0]["lod"]["triangles"].as_u64().unwrap() > 0);
    assert!(
        j["bodies"][0]["triangles"].as_u64().unwrap()
            > j["bodies"][0]["lod"]["triangles"].as_u64().unwrap()
    );
    assert_eq!(j["thread_models"][0]["representation"], "modeled");
    // The pre-thread solid is the plain shaft.
    assert!((rg.cosmetic_shape("ex").unwrap().volume().unwrap() - v0).abs() < 1e-6);

    // Back to cosmetic (what undo does): exactly the plain volume again.
    let mut back = fs.clone();
    back[2]
        .params
        .insert("representation".into(), choice("cosmetic"));
    let rg = regenerate(&doc(back, None), "t", None).unwrap();
    assert_eq!(volume(&rg), v0);
    let j = to_json(&rg, 1.0);
    assert!(j["bodies"][0]["lod"].is_null());

    // Without modeled threads (drawings, the default STEP): the plain solid.
    let rg = without_modeled_threads(|| regenerate(&doc(fs, None), "t", None).unwrap());
    assert_eq!(volume(&rg), v0);
}

#[test]
fn the_part_override_wins_over_the_feature() {
    let mut fs = shaft(3.0, "10 mm");
    fs.push(thread("face:ex.side.c1", "M6x1", "10 mm", "cosmetic"));
    let v0 = volume(&regenerate(&doc(fs.clone(), None), "t", None).unwrap());
    let rg = regenerate(
        &doc(
            fs.clone(),
            Some(json!({ "ex": { "thread_representation": "modeled" } })),
        ),
        "t",
        None,
    )
    .unwrap();
    let r = report(&rg);
    assert_eq!(r[0]["representation"], "modeled");
    assert_eq!(r[0]["source"], "body");
    assert_eq!(r[0]["feature_representation"], "cosmetic");
    // Open at both ends: the full-thread rate over the whole 10 mm.
    let removed = v0 - volume(&rg);
    assert!(
        (removed - m6_groove_per_mm() * 10.0).abs() / removed < 0.005,
        "{removed}"
    );

    let rg = regenerate(
        &doc(
            fs,
            Some(json!({ "ex": { "thread_representation": "simplified", "name": "Stud" } })),
        ),
        "t",
        None,
    )
    .unwrap();
    assert_eq!(volume(&rg), v0);
    assert!(
        rg.threads().is_empty(),
        "simplified threads have no decoration"
    );
    assert_eq!(report(&rg)[0]["representation"], "simplified");
    let j = to_json(&rg, 1.0);
    assert!(!j["bodies"][0]["edges"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["ref"].as_str().unwrap().starts_with("thread:")));
}

/// 40 × 20 × 10 plate with a point at (10, 10) for holes.
fn plate() -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                (
                    "geometry",
                    ParamValue::Json(json!({
                        "points": [{"id":"a","x":0,"y":0},{"id":"b","x":40,"y":0},{"id":"c","x":40,"y":20},{"id":"d","x":0,"y":20},{"id":"h","x":10,"y":10}],
                        "entities": [
                            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
                        ],
                        "constraints": [{"type":"fix","p":"a","x":0,"y":0},{"type":"fix","p":"c","x":40,"y":20},{"type":"fix","p":"h","x":10,"y":10},
                            {"type":"horizontal","line":"l1"},{"type":"vertical","line":"l2"}]
                    })),
                ),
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

fn tapped(params: Vec<(&str, ParamValue)>) -> Feature {
    let mut p = vec![
        ("points", refs(&["spoint:sk:h"])),
        ("type", choice("tapped")),
        ("size", text("M6")),
        ("standard", choice("iso")),
    ];
    p.extend(params);
    feature("ho", "hole", "C", p)
}

/// Volume an M6 tap adds to a Ø5 tap-drill hole per mm (Pappus), from the bore out to the major.
fn m6_tap_per_mm() -> f64 {
    let k = 2.0 * 30f64.to_radians().tan();
    let f = |r: f64| (0.125 + 3.0 * k) * r * r / 2.0 - k * r * r * r / 3.0;
    TAU * (f(3.0) - f(2.5))
}

#[test]
fn old_documents_load_modeled_thread_true_as_modeled_and_the_rest_as_cosmetic() {
    // A pre-R8 tapped through hole, exactly as it was stored.
    let old_true = tapped(vec![
        ("end", choice("through_all")),
        ("modeled_thread", ParamValue::Bool(true)),
    ]);
    let old_false = tapped(vec![
        ("end", choice("through_all")),
        ("modeled_thread", ParamValue::Bool(false)),
    ]);
    let mut a = plate();
    a.push(old_false);
    let cosmetic = regenerate(&doc(a, None), "t", None).unwrap();
    assert_eq!(
        cosmetic.status["ho"].status, "ok",
        "{:?}",
        cosmetic.status["ho"]
    );
    // Same volume as before R8: the plate minus the Ø5 tap drill.
    let drilled = 800.0 * 10.0 - PI * 6.25 * 10.0;
    assert!(
        (volume(&cosmetic) - drilled).abs() < 1e-3,
        "{}",
        volume(&cosmetic)
    );
    assert_eq!(report(&cosmetic)[0]["representation"], "cosmetic");
    assert_eq!(
        cosmetic.threads().len(),
        1,
        "a tapped hole has a cosmetic thread"
    );
    assert!(cosmetic.threads()[0].internal);

    let mut b = plate();
    b.push(old_true);
    let modeled = regenerate(&doc(b, None), "t", None).unwrap();
    assert_eq!(
        modeled.status["ho"].status, "ok",
        "{:?}",
        modeled.status["ho"]
    );
    let r = report(&modeled);
    assert_eq!(r[0]["representation"], "modeled", "{r}");
    assert_eq!(r[0]["geometry"]["internal"], true);
    assert_eq!(r[0]["geometry"]["open_start"], true);
    assert_eq!(r[0]["geometry"]["open_end"], true);
    let added = drilled - volume(&modeled);
    let want = m6_tap_per_mm() * 10.0;
    assert!(
        (added - want).abs() / want < 0.005,
        "tapped {added} vs Pappus {want}"
    );
    assert!(modeled.bodies[0].shape.is_valid().unwrap());
}

#[test]
fn blind_tapped_hole_runs_out_at_the_bottom() {
    let mut fs = plate();
    fs.push(tapped(vec![
        ("end", choice("blind")),
        ("depth", expr("8 mm")),
        ("thread_depth", expr("6 mm")),
        ("thread_representation", choice("modeled")),
    ]));
    let cos = {
        let mut c = fs.clone();
        c[2].params
            .insert("thread_representation".into(), choice("cosmetic"));
        volume(&regenerate(&doc(c, None), "t", None).unwrap())
    };
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status["ho"]);
    let r = report(&rg);
    assert_eq!(r[0]["geometry"]["open_start"], true, "{r}");
    assert_eq!(r[0]["geometry"]["open_end"], false, "{r}");
    // The hole enters from the sketch plane (the plate's bottom, z = 0) and the thread runs 6 mm in.
    let start = r[0]["geometry"]["start"].as_array().unwrap();
    let end = r[0]["geometry"]["end"].as_array().unwrap();
    assert!(start[2].as_f64().unwrap().abs() < 1e-6, "{r}");
    assert!((end[2].as_f64().unwrap() - 6.0).abs() < 1e-6, "{r}");
    let added = cos - volume(&rg);
    let full = m6_tap_per_mm();
    assert!(
        added > full * 4.5 && added < full * 6.0,
        "added {added}, full rate {full}/mm"
    );
    assert!(rg.bodies[0].shape.is_valid().unwrap());
}

#[test]
fn left_hand_two_start_and_flipped_threads() {
    let mut fs = shaft(4.0, "16 mm");
    let mut th = thread("face:ex.side.c1", "M8x1.25", "16 mm", "modeled");
    th.params.insert("hand".into(), choice("left"));
    fs.push(th);
    let lh = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(lh.status["th"].status, "ok", "{:?}", lh.status["th"]);
    assert_eq!(report(&lh)[0]["geometry"]["hand"], "left");
    fs[2].params.insert("hand".into(), choice("right"));
    let rh = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    let (a, b) = (volume(&lh), volume(&rh));
    assert!((a - b).abs() / a < 1e-4, "LH {a} vs RH {b}");
    fs[2].params.insert("starts".into(), expr("2"));
    let two = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(report(&two)[0]["geometry"]["starts"], 2);
    assert!(
        (volume(&two) - b).abs() / b < 1e-3,
        "two starts remove what one does"
    );
    // From the other end, 6 mm: the thread sits at the top of the shaft.
    fs[2].params.insert("starts".into(), expr("1"));
    fs[2].params.insert("flip".into(), ParamValue::Bool(true));
    fs[2].params.insert("length".into(), expr("6 mm"));
    let top = regenerate(&doc(fs, None), "t", None).unwrap();
    let r = report(&top);
    let a = r[0]["geometry"]["start"][2].as_f64().unwrap();
    let b = r[0]["geometry"]["end"][2].as_f64().unwrap();
    assert!(
        (a.min(b) - 10.0).abs() < 1e-6 && (a.max(b) - 16.0).abs() < 1e-6,
        "{r}"
    );
    // It leaves through the top end and vanishes 6 mm down.
    assert_eq!(r[0]["geometry"]["open_start"], false, "{r}");
    assert_eq!(r[0]["geometry"]["open_end"], true, "{r}");
}

#[test]
fn whitworth_g_quarter_and_npt_on_a_cone() {
    // G1/4: major 13.157 mm, 19 tpi (ISO 228-1).
    let mut fs = shaft(13.157 / 2.0, "10 mm");
    fs.push(thread("face:ex.side.c1", "G1/4", "10 mm", "modeled"));
    let v0 = PI * (13.157f64 / 2.0).powi(2) * 10.0;
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    let r = report(&rg);
    assert_eq!(r[0]["geometry"]["profile"], "whitworth");
    assert_eq!(r[0]["geometry"]["flank_angle_deg"], 55.0);
    let removed = v0 - volume(&rg);
    // Hand calculation: flats of P/6, depth 0.640327 P, 27.5° flanks.
    let p = 25.4 / 19.0;
    let (h, w0, k) = (0.640327 * p, p / 6.0, 2.0 * 27.5f64.to_radians().tan());
    let (r1, r0) = (13.157 / 2.0, 13.157 / 2.0 - h);
    let f = |r: f64| (w0 - k * r0) * r * r / 2.0 + k * r * r * r / 3.0;
    let want = TAU * (f(r1) - f(r0)) / p * 10.0;
    assert!(
        (removed - want).abs() / want < 0.005,
        "G1/4 {removed} vs {want}"
    );

    // 1/8 NPT on a 1:16 cone (an extrude with a 1.7899° draft), 10 mm long.
    let draft = (1.0f64 / 32.0).atan().to_degrees();
    let r_big = 0.405 * 25.4 / 2.0;
    let mut fs = vec![
        circle_sketch("sk", r_big, "A", "plane:top"),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr("10 mm")),
                ("draft", expr(&format!("{draft} deg"))),
            ],
        ),
    ];
    let cone = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(cone.status["ex"].status, "ok", "{:?}", cone.status["ex"]);
    let face = cone.bodies[0]
        .faces
        .iter()
        .zip(cone.bodies[0].shape.faces().unwrap())
        .find(|(_, d)| d.surface == gc_occt::SurfaceType::Cone)
        .map(|(n, _)| format!("face:{n}"))
        .expect("the drafted side is a cone");
    let v_cone = volume(&cone);
    fs.push(thread(&face, "1/8 NPT", "10 mm", "modeled"));
    let rg = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    let r = report(&rg);
    assert_eq!(r[0]["geometry"]["profile"], "npt");
    let taper = r[0]["geometry"]["taper"].as_f64().unwrap();
    assert!((taper.abs() - 1.0 / 16.0).abs() < 1e-6, "{r}");
    let removed = v_cone - volume(&rg);
    // h = 0.8 P, flats 0.033 P: the groove at the mid diameter (Pappus, linear in the radius).
    let p = 25.4 / 27.0;
    let rm = r_big - 5.0 / 32.0;
    let (w0, kk) = (
        2.0 * 0.033 * p * 30f64.to_radians().tan(),
        2.0 * 30f64.to_radians().tan(),
    );
    let r0 = rm - (3f64.sqrt() / 2.0 - 0.066) * p;
    let f = |r: f64| (w0 - kk * r0) * r * r / 2.0 + kk * r * r * r / 3.0;
    let want = TAU * (f(rm) - f(r0)) / p * 10.0;
    assert!(
        (removed - want).abs() / want < 0.01,
        "NPT {removed} vs {want}"
    );
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    // Cosmetic on the cone: the curves follow the taper.
    fs[2]
        .params
        .insert("representation".into(), choice("cosmetic"));
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    let j = to_json(&rg, 1.0);
    assert!(j["bodies"][0]["edges"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["ref"].as_str().unwrap().starts_with("thread:th:")));
    // A tapered thread on a cylinder names the fix.
    let mut bad = shaft(5.0, "10 mm");
    bad.push(thread("face:ex.side.c1", "1/8 NPT", "10 mm", "modeled"));
    let rg = regenerate(&doc(bad, None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "error");
    assert!(
        rg.status["th"]
            .message
            .as_deref()
            .unwrap()
            .contains("conical face"),
        "{:?}",
        rg.status["th"]
    );
}

#[test]
fn errors_and_warnings_name_the_cause_and_the_fix() {
    let mut fs = shaft(3.0, "10 mm");
    fs.push(thread("face:ex.side.c1", "M6x1", "14 mm", "modeled"));
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "warning");
    let m = rg.status["th"].message.as_deref().unwrap();
    assert!(
        m.contains("thread longer than the face: 14 mm on a 10 mm face — shorten it to ≤ 10 mm"),
        "{m}"
    );
    // A shaft much bigger than the thread: kept cosmetic, with the fix.
    let mut fs = shaft(3.5, "10 mm");
    fs.push(thread("face:ex.side.c1", "M6x1", "10 mm", "modeled"));
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "warning");
    let m = rg.status["th"].message.as_deref().unwrap();
    assert!(
        m.contains("bigger than the thread's major diameter Ø6") && m.contains("shown cosmetic"),
        "{m}"
    );
    assert!((volume(&rg) - PI * 12.25 * 10.0).abs() < 1e-3);
}

#[test]
fn a_rebuild_and_an_unrelated_edit_reuse_the_thread() {
    let mut fs = shaft(3.0, "10 mm");
    fs.push(thread("face:ex.side.c1", "M6x1", "8 mm", "modeled"));
    let first = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    let v1 = volume(&first);
    let again = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    let r = report(&again);
    assert_eq!(r[0]["tool_cache"], "hit", "{r}");
    assert_eq!(r[0]["result_cache"], "hit", "{r}");
    assert_eq!(volume(&again), v1);
    // A second body elsewhere: the shaft's thread is not rebuilt.
    fs.push(circle_sketch("sk2", 2.0, "D", "plane:front"));
    fs.push(feature(
        "ex2",
        "extrude",
        "E",
        vec![
            ("profiles", refs(&["region:sk2:c1"])),
            ("depth", expr("5 mm")),
            ("operation", choice("new")),
        ],
    ));
    let edited = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(edited.bodies.len(), 2, "{:?}", edited.status);
    let r = report(&edited);
    assert_eq!(r[0]["result_cache"], "hit", "{r}");
    let stats = cache_stats();
    assert!(stats["result"]["hits"].as_u64().unwrap() >= 2, "{stats}");
}

/// Integration of R8-A and R8-B: one mark carries the hand and family of
/// gc-core's ThreadSpec, and the modeled thread is built from them.
#[test]
fn the_mark_hand_and_family_drive_the_modeled_thread() {
    // LH in the designation winds a left-hand modeled thread and prints -LH.
    let mut fs = shaft(4.0, "16 mm");
    fs.push(thread("face:ex.side.c1", "M8x1 LH", "10 mm", "modeled"));
    let rg = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);
    assert_eq!(report(&rg)[0]["geometry"]["hand"], "left");
    assert!(
        rg.threads()[0].note.contains("LH"),
        "{}",
        rg.threads()[0].note
    );
    // The Hand option does the same for a right-hand designation, cosmetic too.
    fs[2] = thread("face:ex.side.c1", "M8x1", "10 mm", "cosmetic");
    fs[2].params.insert("hand".into(), choice("left"));
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.threads()[0].hand, "left");
    assert!(
        rg.threads()[0].note.contains("-LH"),
        "{}",
        rg.threads()[0].note
    );

    // A cosmetic taper thread on a cylinder stays allowed (R8-A: drawings only).
    let mut fs = shaft(5.0, "10 mm");
    fs.push(thread("face:ex.side.c1", "1/8 NPT", "10 mm", "cosmetic"));
    let rg = regenerate(&doc(fs, None), "t", None).unwrap();
    assert_eq!(rg.status["th"].status, "ok", "{:?}", rg.status["th"]);

    // A reamed 1/8-27 NPT Hole, modeled: R8-A's mark on the cone, R8-B's NPT profile.
    let mut fs = plate();
    fs.push(tapped(vec![
        ("type", choice("tapered_tapped")),
        ("standard", choice("npt")),
        ("size", text("1/8")),
        ("end", choice("blind")),
        ("depth", expr("9.5 mm")),
        ("thread_depth", expr("auto")),
        ("taper_bore", choice("reamed")),
        ("bottom", choice("flat")),
        ("thread_representation", choice("modeled")),
    ]));
    let rg = regenerate(&doc(fs.clone(), None), "t", None).unwrap();
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status["ho"]);
    let r = report(&rg);
    assert_eq!(r[0]["owner"], "hole", "{r}");
    assert_eq!(r[0]["geometry"]["profile"], "npt", "{r}");
    assert_eq!(r[0]["geometry"]["internal"], true, "{r}");
    assert!(r[0]["volume_delta_mm3"].as_f64().unwrap() > 0.0, "{r}");
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    let cosmetic = without_modeled_threads(|| regenerate(&doc(fs, None), "t", None).unwrap());
    assert!(volume(&cosmetic) > volume(&rg));
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration equals a full rebuild with modeled threads: a
/// modeled shaft thread, a modeled blind tapped hole in a second part, a
/// cosmetic thread, and a part override of the representation.
#[test]
fn incremental_matches_full_rebuild_with_modeled_threads() {
    let mut fs = shaft(3.0, "12 mm");
    fs.push(thread("face:ex.side.c1", "M6x1", "8 mm", "modeled"));
    let mut p = plate();
    for f in &mut p {
        f.id = format!("p{}", f.id);
        f.order = format!("D{}", f.order);
    }
    p[1].params
        .insert("profiles".into(), refs(&["region:psk:l1+l2+l3+l4"]));
    p[1].params.insert("operation".into(), choice("new"));
    p[0].params.insert("plane".into(), refs(&["plane:front"]));
    fs.extend(p);
    let mut ho = tapped(vec![
        ("end", choice("blind")),
        ("depth", expr("8 mm")),
        ("thread_depth", expr("6 mm")),
        ("thread_representation", choice("modeled")),
    ]);
    ho.order = "E".into();
    ho.params.insert("points".into(), refs(&["spoint:psk:h"]));
    fs.push(ho);
    let d = doc(fs.clone(), None);
    let rg = regenerate(&d, "t", None).unwrap();
    assert!(
        rg.status.values().all(|s| s.status != "error"),
        "{:?}",
        rg.status
    );
    let s = incremental::check(&d, "t", &[]);
    assert!(s.reused > 0, "{s:?}");
    // The part override (outside the feature list) switches the shaft thread.
    let d = doc(
        fs,
        Some(json!({ "ex": { "thread_representation": "simplified" } })),
    );
    incremental::check(&d, "t", &[]);
}
