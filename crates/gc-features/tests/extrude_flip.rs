//! An extrude's `flip` has one meaning for every operation (`flip_rule` 2):
//! against the sketch normal. Before, Remove read it the other way round, which
//! put a robot dog's knee pocket in a 2 mm wall instead of the space beside it
//! (found through the MCP API, 2026-11-20). Documents saved under the old rule
//! carry no stamp and must build exactly as they did.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{extrude_flip_legacy, regenerate, Regen};
use gc_occt::{BooleanOp, BooleanOptions, Shape};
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

fn regen_doc(d: &Document) -> Regen {
    regenerate(d, "t", None).unwrap()
}

fn regen(fs: &[Feature]) -> Regen {
    regen_doc(&doc(fs))
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn common(a: &Shape, b: &Shape) -> f64 {
    a.boolean(
        BooleanOp::Common,
        std::slice::from_ref(b),
        &BooleanOptions::default(),
    )
    .unwrap()
    .shape
    .volume()
    .unwrap()
}

fn bbox(s: &Shape) -> ([f64; 3], [f64; 3]) {
    let b = s.bounding_box().unwrap().unwrap();
    (b.min, b.max)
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

const R: f64 = 5.0;
const DEPTH: f64 = 20.0;
/// The knee plane: offset from Front (normal −Y) to y = 57.5, as in the robot dog.
const PLANE_Y: f64 = 57.5;

/// A box x −20..20, y 0..98.4, z 0..40 and a plane at y = 57.5 facing −Y, with a
/// circle (r 5 at x 0, z 20) sketched on it.
fn housing(plane_y: f64) -> Vec<Feature> {
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect(-20.0, 0.0, 20.0, 98.4))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("depth", expr("40 mm")),
            ],
        ),
        // Front's normal is −Y: an offset of −57.5 mm puts the plane at y = +57.5.
        feature(
            "pl",
            "plane",
            "C",
            vec![
                ("reference", refs(&["plane:front"])),
                ("offset", expr(&format!("{} mm", -plane_y))),
            ],
        ),
        feature(
            "cs",
            "sketch",
            "D",
            vec![
                ("plane", refs(&["feature:pl"])),
                (
                    "geometry",
                    ParamValue::Json(json!({
                        "points": [{"id":"k","x":0,"y":20}],
                        "entities": [{"type":"circle","id":"c","center":"k","r":R}],
                        "constraints": []
                    })),
                ),
            ],
        ),
    ]
}

/// `None` leaves the stamp out: a document saved before `flip_rule`.
fn knee(op: &str, flip: bool, rule: Option<i64>) -> Feature {
    let mut params = vec![
        ("profiles", refs(&["region:cs:c"])),
        ("operation", choice(op)),
        ("depth", expr(&format!("{DEPTH} mm"))),
        ("flip", ParamValue::Bool(flip)),
    ];
    if let Some(r) = rule {
        params.push(("flip_rule", ParamValue::Json(r.into())));
    }
    feature("cut", "extrude", "E", params)
}

fn with(fs: &[Feature], f: Feature) -> Vec<Feature> {
    let mut v = fs.to_vec();
    v.push(f);
    v
}

/// The cylinder a New extrude with this flip makes: where Remove and Intersect must act.
fn new_cylinder(flip: bool) -> Shape {
    let rg = regen(&with(&housing(PLANE_Y), knee("new", flip, Some(2))));
    assert_eq!(rg.bodies.len(), 2, "{:?}", rg.status["cut"]);
    rg.bodies[1].shape.clone()
}

#[test]
fn the_plane_is_where_the_robot_dog_had_it() {
    let rg = regen(&housing(PLANE_Y));
    let pl = &rg.planes["pl"];
    assert!((pl.origin[1] - PLANE_Y).abs() < 1e-9, "{pl:?}");
    assert!((pl.n[1] + 1.0).abs() < 1e-9, "the plane faces −Y: {pl:?}");
}

#[test]
fn the_app_and_the_mcp_tools_stamp_new_extrudes() {
    // Both fill every catalogue default into a new feature (draft.ts newDraft, ai-core coerceParams).
    let def = gc_core::features::find("extrude").unwrap();
    let stamp = def
        .params
        .iter()
        .find(|p| p.key == "flip_rule")
        .expect("extrude has a flip_rule");
    assert_eq!(stamp.default, ParamValue::Json(2.into()));
    let mut f = knee("remove", true, None);
    assert!(
        extrude_flip_legacy(&f),
        "no stamp: saved under the old rule"
    );
    f.params.insert("flip_rule".into(), stamp.default.clone());
    assert!(!extrude_flip_legacy(&f));
    f.params
        .insert("flip_rule".into(), ParamValue::Json(1.into()));
    assert!(extrude_flip_legacy(&f), "1 names the old rule");
}

/// (a) New, Remove and Intersect go the same way for the same `flip`.
#[test]
fn flip_means_the_same_for_new_remove_and_intersect() {
    let base = housing(PLANE_Y);
    let full = volume(&regen(&base));
    let tool = PI * R * R * DEPTH;
    for flip in [false, true] {
        let grown = new_cylinder(flip);
        let (lo, hi) = bbox(&grown);
        // New: along the normal (−Y) unless flipped; flip grows +Y, into y 57.5..77.5.
        let (y0, y1) = if flip {
            (PLANE_Y, PLANE_Y + DEPTH)
        } else {
            (PLANE_Y - DEPTH, PLANE_Y)
        };
        assert!(
            (lo[1] - y0).abs() < 1e-6 && (hi[1] - y1).abs() < 1e-6,
            "new flip={flip}: y {}..{}",
            lo[1],
            hi[1]
        );

        // Remove takes away exactly the material New would have grown into.
        let rg = regen(&with(&base, knee("remove", flip, Some(2))));
        assert_ne!(rg.status["cut"].status, "error", "{:?}", rg.status["cut"]);
        assert!(
            (full - volume(&rg) - tool).abs() < 1e-6 * full,
            "remove flip={flip}: removed {}",
            full - volume(&rg)
        );
        assert!(
            common(&rg.bodies[0].shape, &grown) < 1e-6 * tool,
            "remove flip={flip} cut the other side"
        );

        // Intersect keeps exactly that cylinder.
        let rg = regen(&with(&base, knee("intersect", flip, Some(2))));
        assert!(
            (volume(&rg) - tool).abs() < 1e-6 * tool,
            "intersect flip={flip}: kept {}",
            volume(&rg)
        );
        assert!(
            (common(&rg.bodies[0].shape, &grown) - tool).abs() < 1e-6 * tool,
            "intersect flip={flip} kept the other side"
        );
    }
    // The robot dog's call: Remove with flip lands in y 57.5..98.4's side, not in the wall below the plane.
    let rg = regen(&with(&base, knee("remove", true, Some(2))));
    assert!(
        rg.status["cut"].message.is_none(),
        "an explicit flip is not second-guessed: {:?}",
        rg.status["cut"]
    );
}

/// Remove from a model face still goes into the part without a flip: the
/// outside has no material, so the other side is taken (F17), and a flip goes
/// in as well (against the face's outward normal).
#[test]
fn remove_from_a_face_still_goes_into_the_part() {
    let mut fs = housing(PLANE_Y);
    fs.truncate(2);
    let full = volume(&regen(&fs));
    fs.push(feature(
        "fs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["face:ex.end"])),
            ("geometry", ParamValue::Json(rect(-5.0, 10.0, 5.0, 20.0))),
        ],
    ));
    let pocket = |flip: bool, end: &str| {
        let mut params = vec![
            ("profiles", refs(&["region:fs:l1+l2+l3+l4"])),
            ("operation", choice("remove")),
            ("depth", expr("8 mm")),
            ("flip", ParamValue::Bool(flip)),
            ("flip_rule", ParamValue::Json(2.into())),
            ("end", choice(end)),
        ];
        if end == "up_to_face" {
            params.push(("up_to", refs(&["face:ex.start"])));
        }
        feature("pk", "extrude", "D", params)
    };
    for flip in [false, true] {
        let rg = regen(&with(&fs, pocket(flip, "blind")));
        assert_eq!(
            rg.status["pk"].status, "ok",
            "flip={flip}: {:?}",
            rg.status["pk"]
        );
        assert!(
            (full - volume(&rg) - 800.0).abs() < 1e-6 * full,
            "flip={flip}: removed {}",
            full - volume(&rg)
        );
    }
    // Up to the bottom face: the face behind the sketch tells the side.
    let rg = regen(&with(&fs, pocket(false, "up_to_face")));
    assert_eq!(rg.status["pk"].status, "ok", "{:?}", rg.status["pk"]);
    assert!(
        (full - volume(&rg) - 100.0 * 40.0).abs() < 1e-6 * full,
        "removed {}",
        full - volume(&rg)
    );
}

fn stl(rg: &Regen) -> Vec<Vec<u8>> {
    rg.bodies
        .iter()
        .map(|b| b.shape.to_stl(0.05, 0.2).unwrap())
        .collect()
}

/// (b) A document saved under the old rule (no stamp) builds what it always did:
/// Remove's flip goes along the normal there, so a flipped knee pocket still cuts
/// the wall side (−Y), and the result is byte for byte the one rule 2 builds for
/// the opposite flip.
#[test]
fn a_document_saved_under_the_old_rule_builds_the_same() {
    let fixture = include_str!("../../../testdata/flip/legacy_remove_flip.json");
    let old: Document = serde_json::from_str(fixture).unwrap();
    let TabKind::PartStudio(ps) = &old.tabs["t"].kind else {
        panic!("fixture is a Component")
    };
    assert!(
        !ps.features["cut"].params.contains_key("flip_rule"),
        "the fixture predates the stamp"
    );
    assert!(extrude_flip_legacy(&ps.features["cut"]));

    let rg = regen_doc(&old);
    assert_eq!(rg.status["cut"].status, "ok", "{:?}", rg.status["cut"]);
    let full = volume(&regen(&housing(PLANE_Y)));
    let tool = PI * R * R * DEPTH;
    assert!(
        (full - volume(&rg) - tool).abs() < 1e-6 * full,
        "removed {}",
        full - volume(&rg)
    );
    // Old meaning: the flipped Remove cut −Y, where an unflipped New grows.
    assert!(
        common(&rg.bodies[0].shape, &new_cylinder(false)) < 1e-6 * tool,
        "the old document's cut moved"
    );
    let (lo, hi) = bbox(&rg.bodies[0].shape);
    let want = ([-20.0, 0.0, 0.0], [20.0, 98.4, 40.0]);
    for i in 0..3 {
        assert!(
            (lo[i] - want.0[i]).abs() < 1e-6 && (hi[i] - want.1[i]).abs() < 1e-6,
            "bbox {lo:?}..{hi:?}"
        );
    }

    // The same cut written under rule 2 is the unflipped one: identical geometry, bytes and names.
    let mut fs = housing(PLANE_Y);
    fs.push(knee("remove", false, Some(2)));
    let now = regen(&fs);
    assert_eq!(
        stl(&rg),
        stl(&now),
        "old flip=true and new flip=false must be the same solid"
    );
    assert_eq!(rg.bodies[0].faces, now.bodies[0].faces);
    assert_eq!(volume(&rg).to_bits(), volume(&now).to_bits());

    // And every operation pairs up the same way: old (op, flip) is new (op, flip') with
    // flip' = !flip for Remove, flip for the others.
    for op in ["new", "add", "remove", "intersect"] {
        for flip in [false, true] {
            let then = regen(&with(&housing(PLANE_Y), knee(op, flip, None)));
            let now = regen(&with(
                &housing(PLANE_Y),
                knee(op, if op == "remove" { !flip } else { flip }, Some(2)),
            ));
            assert_eq!(stl(&then), stl(&now), "{op} flip={flip}");
            // Remove's default side moved, and the both-sides warning (R5F-08) is the default's.
            if op != "remove" {
                assert_eq!(
                    then.status["cut"].message, now.status["cut"].message,
                    "{op} flip={flip}"
                );
            }
        }
    }
}

/// The fixture is what a saved document looks like: regenerate it with
/// `cargo test -p gc-features --test extrude_flip -- --ignored write_fixture`.
#[test]
#[ignore]
fn write_fixture() {
    let d = doc(&with(&housing(PLANE_Y), knee("remove", true, None)));
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../testdata/flip/legacy_remove_flip.json"
    );
    std::fs::create_dir_all(std::path::Path::new(path).parent().unwrap()).unwrap();
    std::fs::write(path, serde_json::to_string_pretty(&d).unwrap() + "\n").unwrap();
}

/// (c) A remove whose tool meets no part says where both were and what to check.
#[test]
fn a_tool_that_misses_names_both_boxes_and_the_direction() {
    // A plane at y = 140, beyond the housing's far end (98.4): neither side meets it.
    let fs = with(&housing(140.0), knee("remove", false, Some(2)));
    let rg = regen(&fs);
    let st = &rg.status["cut"];
    assert_eq!(st.status, "error", "{st:?}");
    let msg = st.message.clone().unwrap_or_default();
    for want in [
        "the feature does not touch any part",
        "the tool does not intersect the target — check the direction/flip and the plane offset",
        // The tool: along −Y from y 140.
        "The tool spans x -5..5, y 120..140, z 15..25 mm",
        "Part 1 spans x -20..20, y 0..98.4, z 0..40 mm",
    ] {
        assert!(msg.contains(want), "missing {want:?} in {msg:?}");
    }

    // Limited to the part by Merge with, the boolean runs and removes nothing: a warning that says the same.
    let mut cut = knee("remove", false, Some(2));
    cut.params.insert("merge_scope".into(), refs(&["body:ex"]));
    let rg = regen(&with(&housing(140.0), cut));
    let st = &rg.status["cut"];
    assert_eq!(st.status, "warning", "{st:?}");
    let msg = st.message.clone().unwrap_or_default();
    assert!(
        msg.starts_with("cut removed no material: check that it meets the part."),
        "{msg}"
    );
    assert!(
        msg.contains("check the direction/flip and the plane offset"),
        "{msg}"
    );
    assert!(
        msg.contains("y 120..140") && msg.contains("Part 1 spans x -20..20, y 0..98.4, z 0..40 mm"),
        "{msg}"
    );

    // An intersect that misses used to delete the part without a word.
    let mut int = knee("intersect", false, Some(2));
    int.params.insert("merge_scope".into(), refs(&["body:ex"]));
    let rg = regen(&with(&housing(140.0), int));
    let st = &rg.status["cut"];
    assert_eq!(st.status, "warning", "{st:?}");
    let msg = st.message.clone().unwrap_or_default();
    assert!(
        msg.contains("left no material") && msg.contains("check the direction/flip"),
        "{msg}"
    );
    assert!(
        msg.contains("Part 1 spans x -20..20, y 0..98.4, z 0..40 mm"),
        "{msg}"
    );
}
