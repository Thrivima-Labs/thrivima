//! R7-E form features: Rib, Wrap (emboss, deboss, scribe, text), Coil and
//! Spring, checked against hand-calculated volumes and spring rates.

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

fn ok(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
}

fn status<'a>(rg: &'a Regen, id: &str) -> &'a gc_features::regen::FeatureStatus {
    &rg.status[id]
}

/// A sketch of closed polygons (`loops`) and open polylines (`lines`) on `plane`.
fn sketch(
    id: &str,
    order: &str,
    plane: &str,
    loops: &[&[[f64; 2]]],
    lines: &[&[[f64; 2]]],
) -> Feature {
    let mut points = vec![];
    let mut entities = vec![];
    let mut n = 0;
    for (closed, set) in [(true, loops), (false, lines)] {
        for poly in set {
            let first = n;
            for (i, p) in poly.iter().enumerate() {
                points.push(json!({"id": format!("p{}", n + i), "x": p[0], "y": p[1]}));
            }
            let k = poly.len();
            let segs = if closed { k } else { k - 1 };
            for i in 0..segs {
                entities.push(json!({"type": "line", "id": format!("l{}", first + i), "p1": format!("p{}", first + i), "p2": format!("p{}", first + (i + 1) % k)}));
            }
            n += k;
        }
    }
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&[plane])),
            (
                "geometry",
                ParamValue::Json(
                    json!({"points": points, "entities": entities, "constraints": []}),
                ),
            ),
        ],
    )
}

fn region_of(fs: &[Feature], sk: &str, i: usize) -> String {
    let rg = regen(fs);
    format!("region:{sk}:{}", rg.sketches[sk].regions[i].id)
}

/// An L-bracket on the Front plane: 60 long, 5 thick legs, 40 deep (y −20..20).
fn l_bracket() -> Vec<Feature> {
    let l: &[[f64; 2]] = &[
        [0.0, 0.0],
        [60.0, 0.0],
        [60.0, 5.0],
        [5.0, 5.0],
        [5.0, 60.0],
        [0.0, 60.0],
    ];
    let s = sketch("lsk", "A", "plane:front", &[l], &[]);
    let region = region_of(std::slice::from_ref(&s), "lsk", 0);
    vec![
        s,
        feature(
            "lex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("end", choice("symmetric")),
                ("depth", expr("40 mm")),
            ],
        ),
    ]
}

const L_VOLUME: f64 = (60.0 * 5.0 + 5.0 * 55.0) * 40.0;

fn rib(id: &str, order: &str, profile: &str, extra: Vec<(&str, ParamValue)>) -> Feature {
    let mut params = vec![("profiles", refs(&[profile])), ("thickness", expr("4 mm"))];
    params.extend(extra);
    feature(id, "rib", order, params)
}

#[test]
fn rib_gusset_in_an_l_bracket_is_exact() {
    // A diagonal from leg to leg: a 40 × 40 right triangle, 4 thick.
    let mut fs = l_bracket();
    fs.push(sketch(
        "rsk",
        "C",
        "plane:front",
        &[],
        &[&[[5.0, 45.0], [45.0, 5.0]]],
    ));
    fs.push(rib("rib", "D", "sline:rsk:l0", vec![]));
    let rg = regen(&fs);
    ok(&rg);
    assert_eq!(rg.bodies.len(), 1, "the rib merges into the bracket");
    let want = L_VOLUME + 0.5 * 40.0 * 40.0 * 4.0;
    assert!(
        (volume(&rg) - want).abs() < 1e-6,
        "{} vs {want}",
        volume(&rg)
    );
    // Symmetric about the sketch plane (y = 0).
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!((bb.min[1] + 20.0).abs() < 1e-6);

    // One side only: the same volume, all on +n (the Front plane's normal is −Y).
    let mut one = fs.clone();
    one.pop();
    one.push(rib(
        "rib",
        "D",
        "sline:rsk:l0",
        vec![("sides", choice("side1"))],
    ));
    assert!((volume(&regen(&one)) - want).abs() < 1e-6);
}

#[test]
fn rib_extends_a_short_profile_to_the_part_or_names_the_gap() {
    // The same diagonal drawn short of both legs (x + y = 50 from (10, 40) to (40, 10)).
    let mut fs = l_bracket();
    fs.push(sketch(
        "rsk",
        "C",
        "plane:front",
        &[],
        &[&[[10.0, 40.0], [40.0, 10.0]]],
    ));
    fs.push(rib("rib", "D", "sline:rsk:l0", vec![]));
    let rg = regen(&fs);
    ok(&rg);
    let want = L_VOLUME + 0.5 * 40.0 * 40.0 * 4.0;
    assert!(
        (volume(&rg) - want).abs() < 1e-6,
        "{} vs {want}",
        volume(&rg)
    );
    // Without Extend to part: the 5 mm gap at each end is named.
    fs.pop();
    fs.push(rib(
        "rib",
        "D",
        "sline:rsk:l0",
        vec![("extend", ParamValue::Bool(false))],
    ));
    let rg = regen(&fs);
    let s = status(&rg, "rib");
    assert_eq!(s.status, "error");
    let m = s.message.as_deref().unwrap();
    assert!(
        m.contains("(10, 40) is 5 mm from the part") && m.contains("Extend to part"),
        "{m}"
    );
}

#[test]
fn rib_that_nothing_stops_names_where() {
    // A line above the bracket's top, beyond its end: the rib would grow off into space either way.
    let mut fs = l_bracket();
    fs.push(sketch(
        "rsk",
        "C",
        "plane:front",
        &[],
        &[&[[70.0, 70.0], [90.0, 70.0]]],
    ));
    fs.push(rib(
        "rib",
        "D",
        "sline:rsk:l0",
        vec![("extend", ParamValue::Bool(false))],
    ));
    let rg = regen(&fs);
    let s = status(&rg, "rib");
    assert_eq!(s.status, "error");
    let m = s.message.as_deref().unwrap();
    assert!(
        m.contains("from the part") || m.contains("nothing stops") || m.contains("does not meet"),
        "{m}"
    );
}

#[test]
fn normal_ribs_from_one_sketch_grow_down_to_the_floor() {
    // A 60 × 40 × 5 plate and two 30 mm lines on a plane 20 above: two ribs 2 thick, 15 tall.
    let plate: &[[f64; 2]] = &[[0.0, -20.0], [60.0, -20.0], [60.0, 20.0], [0.0, 20.0]];
    let s = sketch("psk", "A", "plane:top", &[plate], &[]);
    let region = region_of(std::slice::from_ref(&s), "psk", 0);
    let fs = vec![
        s,
        feature(
            "pex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("depth", expr("5 mm")),
            ],
        ),
        feature(
            "pl",
            "plane",
            "C",
            vec![
                ("method", choice("offset")),
                ("reference", refs(&["plane:top"])),
                ("offset", expr("20 mm")),
            ],
        ),
        sketch(
            "rsk",
            "D",
            "feature:pl",
            &[],
            &[
                &[[10.0, -15.0], [10.0, 15.0]],
                &[[30.0, -15.0], [30.0, 15.0]],
            ],
        ),
        feature(
            "rib",
            "rib",
            "E",
            vec![
                ("profiles", refs(&["feature:rsk"])),
                ("thickness", expr("2 mm")),
                ("direction", choice("normal")),
                ("extend", ParamValue::Bool(false)),
            ],
        ),
    ];
    let rg = regen(&fs);
    ok(&rg);
    let want = 60.0 * 40.0 * 5.0 + 2.0 * 30.0 * 2.0 * 15.0;
    assert!(
        (volume(&rg) - want).abs() < 1e-6,
        "{} vs {want}",
        volume(&rg)
    );
    // Drafted: thinner at the floor, so less material.
    let mut d = fs.clone();
    d.pop();
    d.push(feature(
        "rib",
        "rib",
        "E",
        vec![
            ("profiles", refs(&["feature:rsk"])),
            ("thickness", expr("2 mm")),
            ("direction", choice("normal")),
            ("extend", ParamValue::Bool(false)),
            ("draft", expr("1 deg")),
        ],
    ));
    let rg = regen(&d);
    ok(&rg);
    assert!(
        volume(&rg) < want - 1.0 && volume(&rg) > 60.0 * 40.0 * 5.0,
        "drafted {} vs {want}",
        volume(&rg)
    );
}

/// A Ø20 × 30 cylinder on the Top plane.
fn cylinder() -> Vec<Feature> {
    let circle = json!({
        "points": [{"id":"c","x":0,"y":0}],
        "entities": [{"type":"circle","id":"k","center":"c","r":10}],
        "constraints": []
    });
    let s = feature(
        "csk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(circle)),
        ],
    );
    let region = region_of(std::slice::from_ref(&s), "csk", 0);
    vec![
        s,
        feature(
            "cyl",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("depth", expr("30 mm")),
            ],
        ),
    ]
}

fn side_face(fs: &[Feature]) -> String {
    let rg = regen(fs);
    let b = &rg.bodies[0];
    let faces = b.shape.faces().unwrap();
    let i = faces
        .iter()
        .position(|f| f.surface == gc_occt::SurfaceType::Cylinder)
        .unwrap();
    format!("face:{}", b.faces[i])
}

#[test]
fn wrapped_square_debosses_embosses_and_scribes_exactly() {
    let mut fs = cylinder();
    let face = side_face(&fs);
    let sq: &[[f64; 2]] = &[[-5.0, 10.0], [5.0, 10.0], [5.0, 20.0], [-5.0, 20.0]];
    fs.push(sketch("wsk", "C", "plane:front", &[sq], &[]));
    let region = region_of(&fs, "wsk", 0);
    let cyl = PI * 100.0 * 30.0;
    // The 10 mm arc is 1 rad on R10: between R10 and R9 that is 0.5 (100 − 81) × 10.
    for (mode, want) in [
        ("deboss", cyl - 95.0),
        ("emboss", cyl + 105.0),
        ("scribe", cyl),
    ] {
        let mut w = fs.clone();
        w.push(feature(
            "wr",
            "wrap",
            "D",
            vec![
                ("profiles", refs(&[&region])),
                ("face", refs(&[&face])),
                ("mode", choice(mode)),
                ("depth", expr("1 mm")),
            ],
        ));
        let rg = regen(&w);
        ok(&rg);
        assert_eq!(rg.bodies.len(), 1);
        assert!(
            (volume(&rg) - want).abs() < 1e-3,
            "{mode}: {} vs {want}",
            volume(&rg)
        );
        if mode == "scribe" {
            assert_eq!(
                rg.bodies[0].shape.faces().unwrap().len(),
                4,
                "the side face is split in two"
            );
        }
    }
}

#[test]
fn text_embossed_on_a_cylinder_and_too_long_text_is_refused() {
    let mut fs = cylinder();
    let face = side_face(&fs);
    fs.push(feature(
        "tx",
        "wrap",
        "C",
        vec![
            ("source", choice("text")),
            ("text", ParamValue::Text("GC".into())),
            ("size", expr("6 mm")),
            ("y", expr("15 mm")),
            ("face", refs(&[&face])),
            ("mode", choice("emboss")),
            ("depth", expr("0.5 mm")),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let v = volume(&rg) - PI * 100.0 * 30.0;
    // Two bold capitals about 6 × 4.5 mm each, raised 0.5: tens of mm³.
    assert!(v > 5.0 && v < 30.0, "text volume {v}");
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!(
        bb.min[1] < -10.3,
        "raised on the side the Front plane looks at: {bb:?}"
    );
    fs.pop();
    fs.push(feature(
        "tx",
        "wrap",
        "C",
        vec![
            ("source", choice("text")),
            ("text", ParamValue::Text("A VERY LONG LABEL".into())),
            ("size", expr("8 mm")),
            ("y", expr("15 mm")),
            ("face", refs(&[&face])),
        ],
    ));
    let rg = regen(&fs);
    let s = status(&rg, "tx");
    assert_eq!(s.status, "error");
    assert!(s.message.as_deref().unwrap().contains("round"), "{s:?}");
}

#[test]
fn coil_volume_matches_pappus() {
    // Round section d = 2 on D = 20, 5 turns: V = π² d² D n / 4.
    let fs = vec![feature(
        "co",
        "coil",
        "A",
        vec![
            ("diameter", expr("20 mm")),
            ("turns", expr("5")),
            ("pitch", expr("5 mm")),
            ("section_size", expr("2 mm")),
        ],
    )];
    let rg = regen(&fs);
    ok(&rg);
    let want = PI * PI * 4.0 * 20.0 * 5.0 / 4.0;
    let v = volume(&rg);
    assert!((v - want).abs() / want < 0.005, "{v} vs {want}");
    // Square section outside a Ø20 rod: the coil's inside is at R10.
    let fs = vec![feature(
        "co",
        "coil",
        "A",
        vec![
            ("diameter", expr("20 mm")),
            ("spec", choice("turns_height")),
            ("turns", expr("4")),
            ("height", expr("16 mm")),
            ("section", choice("square")),
            ("section_size", expr("2 mm")),
            ("position", choice("outside")),
        ],
    )];
    let rg = regen(&fs);
    ok(&rg);
    let want = 4.0 * 2.0 * PI * 11.0 * 4.0;
    assert!((volume(&rg) - want).abs() / want < 0.005, "{}", volume(&rg));
    // Too tight a pitch is refused with the numbers.
    let fs = vec![feature(
        "co",
        "coil",
        "A",
        vec![("pitch", expr("1 mm")), ("section_size", expr("2 mm"))],
    )];
    let rg = regen(&fs);
    assert!(status(&rg, "co")
        .message
        .as_deref()
        .unwrap()
        .contains("pitch (1 mm) is less than the section (2 mm)"));
}

fn spring(params: Vec<(&str, ParamValue)>) -> Regen {
    regen(&[feature("sp", "spring", "A", params)])
}

#[test]
fn compression_spring_ground_ends_at_two_newtons_per_mm() {
    // Music wire d = 1.2, D = 10: Nₐ = G d⁴ / (8 D³ k) for k = 2 N/mm.
    let na = 81_700.0 * 1.2f64.powi(4) / (8.0 * 1000.0 * 2.0);
    let rg = spring(vec![
        ("wire_d", expr("1.2 mm")),
        ("mean_d", expr("10 mm")),
        ("active_coils", expr(&format!("{na}"))),
        ("free_length", expr("35 mm")),
        ("ends", choice("closed_ground")),
    ]);
    ok(&rg);
    let data = &status(&rg, "sp").data.as_ref().unwrap()["spring"];
    assert!(
        (data["rate_n_per_mm"].as_f64().unwrap() - 2.0).abs() < 1e-9,
        "{data}"
    );
    assert!((data["solid_height_mm"].as_f64().unwrap() - 1.2 * (na + 2.0)).abs() < 1e-9);
    assert!(
        data["stress_at_solid_mpa"].as_f64().unwrap()
            < data["allowable_stress_mpa"].as_f64().unwrap()
    );
    // Ground flat to exactly the free length, within the outside diameter.
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!(
        bb.min[2].abs() < 1e-6 && (bb.max[2] - 35.0).abs() < 1e-6,
        "{bb:?}"
    );
    assert!(bb.max[0] < 5.6 + 1e-3 && bb.max[0] > 5.4, "{bb:?}");
    // About wire area × length, less what grinding took.
    let wire = data["wire_length_mm"].as_f64().unwrap();
    let v = volume(&rg);
    let full = PI * 0.36 * wire;
    assert!(v < full && v > full * 0.9, "{v} vs {full}");
    // Overstressed and slender springs say so.
    let rg = spring(vec![
        ("wire_d", expr("1 mm")),
        ("mean_d", expr("8 mm")),
        ("active_coils", expr("5")),
        ("free_length", expr("40 mm")),
    ]);
    let s = status(&rg, "sp");
    assert_eq!(s.status, "warning");
    let m = s.message.as_deref().unwrap();
    assert!(m.contains("without setting") && m.contains("buckle"), "{m}");
}

#[test]
fn extension_and_torsion_springs_build_in_one_piece() {
    for (kind, extra) in [
        ("extension", vec![("hooks", choice("loop"))]),
        ("extension", vec![("hooks", choice("hook"))]),
        ("torsion", vec![("leg_length", expr("20 mm"))]),
    ] {
        let mut params = vec![
            ("type", choice(kind)),
            ("wire_d", expr("1 mm")),
            ("mean_d", expr("10 mm")),
            ("active_coils", expr("6")),
        ];
        params.extend(extra);
        let rg = spring(params);
        ok(&rg);
        assert_eq!(rg.bodies.len(), 1, "{kind}");
        assert!(rg.bodies[0].shape.is_valid().unwrap(), "{kind}");
        let data = &status(&rg, "sp").data.as_ref().unwrap()["spring"];
        let wire = data["wire_length_mm"].as_f64().unwrap();
        let v = volume(&rg);
        assert!(
            (v - PI / 4.0 * wire).abs() / v < 0.01,
            "{kind}: {v} vs {}",
            PI / 4.0 * wire
        );
        if kind == "torsion" {
            let want = 203_400.0 / (64.0 * 10.0 * 6.0) * PI / 180.0;
            assert!((data["rate_nmm_per_deg"].as_f64().unwrap() - want).abs() < 1e-9);
        }
    }
}

#[test]
fn every_compression_end_type_builds_for_stock_sizes() {
    for (d, dm, l0, na) in [
        (0.5, 4.0, 10.0, 6.0),
        (1.0, 8.0, 25.0, 8.0),
        (2.0, 16.0, 50.0, 8.0),
    ] {
        for ends in ["closed_ground", "closed", "open_ground", "open"] {
            let rg = spring(vec![
                ("wire_d", expr(&format!("{d} mm"))),
                ("mean_d", expr(&format!("{dm} mm"))),
                ("active_coils", expr(&format!("{na}"))),
                ("free_length", expr(&format!("{l0} mm"))),
                ("ends", choice(ends)),
                ("handedness", choice(if d > 1.5 { "left" } else { "right" })),
            ]);
            assert_ne!(
                status(&rg, "sp").status,
                "error",
                "{d}/{dm}/{ends}: {:?}",
                status(&rg, "sp")
            );
            assert_eq!(rg.bodies.len(), 1);
            let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
            let h = bb.max[2] - bb.min[2];
            assert!((h - l0).abs() < 0.02 * l0, "{d}/{ends}: height {h} vs {l0}");
        }
    }
}

#[test]
fn drafted_gusset_thins_away_from_the_profile() {
    let mut fs = l_bracket();
    fs.push(sketch(
        "rsk",
        "C",
        "plane:front",
        &[],
        &[&[[5.0, 45.0], [45.0, 5.0]]],
    ));
    fs.push(rib(
        "rib",
        "D",
        "sline:rsk:l0",
        vec![("draft", expr("3 deg"))],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let full = L_VOLUME + 0.5 * 40.0 * 40.0 * 4.0;
    let v = volume(&rg);
    assert!(v < full - 10.0 && v > L_VOLUME + 1000.0, "{v} vs {full}");
}
