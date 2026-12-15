//! Silent surprises the workbook run hit (usability items 11 and 13): a cut that splits a
//! part says so, a feature pattern whose copies remove nothing says "changed nothing", and
//! two overlapping pockets leave one floor, not two faces with a seam between them.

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

fn regen(fs: &[Feature]) -> Regen {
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

fn sketch(id: &str, order: &str, geometry: serde_json::Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(geometry)),
        ],
    )
}

fn region(fs: &[Feature], sk: &str) -> String {
    let rg = regen(fs);
    let regions = &rg.sketches[sk].regions;
    assert_eq!(regions.len(), 1);
    format!("region:{sk}:{}", regions[0].id)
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

fn extrude(id: &str, order: &str, region: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    let mut all = vec![("profiles", refs(&[region]))];
    all.extend(params);
    all.push(("flip_rule", ParamValue::Json(2.into())));
    feature(id, "extrude", order, all)
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn warning(rg: &Regen, fid: &str) -> Option<String> {
    let st = &rg.status[fid];
    (st.status == "warning").then(|| st.message.clone().unwrap_or_default())
}

/// A 60 x 40 x 10 block on Top (z 0 … 10).
fn block() -> Vec<Feature> {
    let s = sketch("sk", "A", rect(-30.0, -20.0, 30.0, 20.0));
    let r = region(std::slice::from_ref(&s), "sk");
    vec![
        s,
        extrude(
            "ex",
            "B",
            &r,
            vec![("operation", choice("new")), ("depth", expr("10 mm"))],
        ),
    ]
}

fn cut(
    fs: &mut Vec<Feature>,
    id: &str,
    order: &str,
    geometry: serde_json::Value,
    end: &str,
    depth: &str,
) {
    let sk = format!("{id}_s");
    fs.push(sketch(&sk, &format!("{order}0"), geometry));
    let r = region(fs, &sk);
    fs.push(extrude(
        id,
        &format!("{order}1"),
        &r,
        vec![
            ("operation", choice("remove")),
            ("end", choice(end)),
            ("depth", expr(depth)),
            ("flip", ParamValue::Bool(true)),
        ],
    ));
}

fn circle_at(x: f64, y: f64, r: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"k","x":x,"y":y}],
        "entities": [{"type":"circle","id":"c","center":"k","r":r}],
        "constraints": []
    })
}

#[test]
fn a_cut_that_splits_the_part_says_so() {
    let mut fs = block();
    // A slot right across the block, through all from Top's plane upwards.
    cut(
        &mut fs,
        "slot",
        "C",
        rect(-2.0, -30.0, 2.0, 30.0),
        "through_all_both",
        "0 mm",
    );
    let rg = regen(&fs);
    let w = warning(&rg, "slot").unwrap_or_default();
    assert!(
        w.contains("split Part 1 into 2 separate solids"),
        "{w:?} / {:?}",
        rg.status["slot"]
    );
    // A pocket that leaves the part whole says nothing.
    let mut fs = block();
    cut(
        &mut fs,
        "pocket",
        "C",
        rect(-5.0, -5.0, 5.0, 5.0),
        "through_all_both",
        "0 mm",
    );
    let rg = regen(&fs);
    assert_eq!(warning(&rg, "pocket"), None, "{:?}", rg.status["pocket"]);
}

#[test]
fn a_pattern_whose_copies_remove_nothing_says_it_changed_nothing() {
    let mut fs = block();
    // A Ø30 bore through the middle, then a Ø4 hole inside it, patterned round Z: every copy lies in the bore.
    cut(
        &mut fs,
        "bore",
        "C",
        circle_at(0.0, 0.0, 15.0),
        "through_all_both",
        "0 mm",
    );
    cut(
        &mut fs,
        "cut",
        "D",
        circle_at(5.0, 0.0, 2.0),
        "through_all_both",
        "0 mm",
    );
    let pattern = |fs: &[Feature]| {
        let mut fs = fs.to_vec();
        fs.push(feature(
            "cp",
            "circular_pattern",
            "E",
            vec![
                ("targets", refs(&["feature:cut"])),
                ("axis", refs(&["axis:z"])),
                ("count", expr("4")),
                ("angle", expr("360 deg")),
            ],
        ));
        regen(&fs)
    };
    let rg = pattern(&fs);
    let w = warning(&rg, "cp").unwrap_or_default();
    assert!(
        w.starts_with("cp changed nothing: its copies removed no material"),
        "{w:?} / {:?}",
        rg.status["cp"]
    );
    // The same pattern of a hole outside the bore cuts, and says nothing.
    let mut fs = block();
    cut(
        &mut fs,
        "cut",
        "D",
        circle_at(8.0, 0.0, 2.0),
        "through_all_both",
        "0 mm",
    );
    let before = volume(&regen(&fs));
    let rg = pattern(&fs);
    assert_eq!(warning(&rg, "cp"), None, "{:?}", rg.status["cp"]);
    let removed = before - volume(&rg);
    assert!(
        (removed - 3.0 * PI * 4.0 * 10.0).abs() < 0.5,
        "three more holes: {removed}"
    );
}

#[test]
fn two_overlapping_pockets_leave_one_floor() {
    let mut fs = block();
    // Two 5 deep pockets from the top face (z = 10) down, overlapping in x 0 … 5.
    let top = |id: &str, order: &str, g: serde_json::Value, fs: &mut Vec<Feature>| {
        let sk = format!("{id}_s");
        fs.push(feature(
            &sk,
            "sketch",
            &format!("{order}0"),
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(g)),
            ],
        ));
        let r = region(fs, &sk);
        fs.push(extrude(
            id,
            &format!("{order}1"),
            &r,
            vec![
                ("operation", choice("remove")),
                ("end", choice("blind")),
                ("depth", expr("5 mm")),
                ("start_offset", expr("5 mm")),
            ],
        ));
    };
    top("p1", "C", rect(-15.0, -10.0, 5.0, 10.0), &mut fs);
    top("p2", "D", rect(0.0, -10.0, 20.0, 10.0), &mut fs);
    let rg = regen(&fs);
    assert_eq!(rg.bodies.len(), 1);
    let faces = rg.bodies[0].shape.faces().unwrap();
    // Faces level at z = 5 facing up: the pockets' floor (the block's sides also centre at z = 5).
    let floors: Vec<_> = faces
        .iter()
        .filter(|f| {
            (f.centroid[2] - 5.0).abs() < 1e-6 && f.normal.is_some_and(|n| n[2].abs() > 0.999)
        })
        .collect();
    assert_eq!(floors.len(), 1, "one pocket floor, not {}", floors.len());
    assert!((volume(&rg) - (60.0 * 40.0 * 10.0 - 35.0 * 20.0 * 5.0)).abs() < 1e-3);
}

/// Ex91: a circular pattern of a blind cut sketched on the part's top face removes material in every
/// copy (the workbook saw it "build cleanly" and remove nothing).
#[test]
fn a_circular_pattern_of_a_blind_cut_on_a_face_removes_material() {
    let disc = sketch("dk", "A", circle_at(0.0, 0.0, 50.0));
    let r = region(std::slice::from_ref(&disc), "dk");
    let mut fs = vec![
        disc,
        extrude(
            "ex",
            "B",
            &r,
            vec![("operation", choice("new")), ("depth", expr("10 mm"))],
        ),
    ];
    // A Ø8 pocket 3 deep, sketched on the disc's top face (its own frame: the centre at x 40 in world).
    fs.push(feature(
        "gs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["face:ex.end"])),
            ("geometry", ParamValue::Json(circle_at(0.0, 0.0, 4.0))),
        ],
    ));
    let rg0 = regen(&fs);
    let frame = rg0.sketches["gs"].frame;
    let at = frame.to_plane([40.0, 0.0, 10.0]);
    fs.pop();
    fs.push(feature(
        "gs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["face:ex.end"])),
            ("geometry", ParamValue::Json(circle_at(at[0], at[1], 4.0))),
        ],
    ));
    let gr = region(&fs, "gs");
    fs.push(extrude(
        "cut",
        "D",
        &gr,
        vec![
            ("operation", choice("remove")),
            ("end", choice("blind")),
            ("depth", expr("3 mm")),
        ],
    ));
    let one = regen(&fs);
    let pocket = PI * 16.0 * 3.0;
    let full = PI * 2500.0 * 10.0;
    assert!(
        (volume(&one) - (full - pocket)).abs() < 0.5,
        "the seed pocket: {}",
        full - volume(&one)
    );
    fs.push(feature(
        "cp",
        "circular_pattern",
        "E",
        vec![
            ("targets", refs(&["feature:cut"])),
            ("axis", refs(&["axis:z"])),
            ("count", expr("6")),
            ("angle", expr("360 deg")),
        ],
    ));
    let rg = regen(&fs);
    assert_eq!(rg.status["cp"].status, "ok", "{:?}", rg.status["cp"]);
    let removed = full - volume(&rg);
    assert!(
        (removed - 6.0 * pocket).abs() < 1.0,
        "six pockets: removed {removed:.2} mm³, want {:.2}",
        6.0 * pocket
    );
}

/// The same from Top's plane under the disc: the blind cut finds the material side by itself (F17),
/// and its pattern copies cut there too.
#[test]
fn a_circular_pattern_of_a_blind_cut_from_a_plane_removes_material() {
    let disc = sketch("dk", "A", circle_at(0.0, 0.0, 50.0));
    let r = region(std::slice::from_ref(&disc), "dk");
    // The disc stands on Top, flipped: z −10 … 0, so the cut's default side (+z) has no material.
    let mut fs = vec![
        disc,
        extrude(
            "ex",
            "B",
            &r,
            vec![
                ("operation", choice("new")),
                ("depth", expr("10 mm")),
                ("flip", ParamValue::Bool(true)),
            ],
        ),
    ];
    fs.push(sketch("gs", "C", circle_at(40.0, 0.0, 4.0)));
    let gr = region(&fs, "gs");
    fs.push(extrude(
        "cut",
        "D",
        &gr,
        vec![
            ("operation", choice("remove")),
            ("end", choice("blind")),
            ("depth", expr("3 mm")),
        ],
    ));
    fs.push(feature(
        "cp",
        "circular_pattern",
        "E",
        vec![
            ("targets", refs(&["feature:cut"])),
            ("axis", refs(&["axis:z"])),
            ("count", expr("6")),
            ("angle", expr("360 deg")),
        ],
    ));
    let rg = regen(&fs);
    assert_eq!(rg.status["cp"].status, "ok", "{:?}", rg.status["cp"]);
    let removed = PI * 2500.0 * 10.0 - volume(&rg);
    assert!(
        (removed - 6.0 * PI * 16.0 * 3.0).abs() < 1.0,
        "six pockets: removed {removed:.2} mm³"
    );
}
