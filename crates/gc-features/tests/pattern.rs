//! Linear pattern, circular pattern and mirror, the way an engineer uses them:
//! patterned cuts, bosses and parts, several targets, 1D and 2D, directions
//! from axes, edges and faces, flipped, count 1, large counts, instances that
//! miss the part, partial and full circles, and mirrors across planes and faces.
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
fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}
fn status<'a>(rg: &'a Regen, id: &str) -> (&'a str, String) {
    let s = &rg.status[id];
    (s.status, s.message.clone().unwrap_or_default())
}
fn assert_ok(rg: &Regen, id: &str) {
    let (s, m) = status(rg, id);
    assert_eq!(s, "ok", "{id}: {m}");
}
fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

/// A 40 × 20 × 10 plate on Top (z 0..10) and a Ø4 hole sketch at (5, 5).
fn plate() -> Vec<Feature> {
    vec![
        sketch("sk", "A", "plane:top", rect(0.0, 0.0, 40.0, 20.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "blind", "10 mm"),
        sketch("sh", "C", "plane:top", circle(5.0, 5.0, 2.0)),
    ]
}
const PLATE: f64 = 8000.0;
/// One Ø4 through cut in the 10 mm plate.
fn cut() -> f64 {
    PI * 4.0 * 10.0
}

fn pocket() -> Vec<Feature> {
    let mut fs = plate();
    // From Top the plate lies along +Z, and a cut goes against the normal unless flipped.
    let mut cut = extrude("cut", "D", "region:sh:c1", "remove", "through_all", "10 mm");
    cut.params.insert("flip".into(), ParamValue::Bool(true));
    fs.push(cut);
    fs
}

fn linear(id: &str, order: &str, targets: &[&str], extra: Vec<(&str, ParamValue)>) -> Feature {
    let mut params = vec![("targets", refs(targets))];
    params.extend(extra);
    feature(id, "linear_pattern", order, params)
}

#[test]
fn linear_pattern_of_a_cut_1d_and_2d() {
    let mut fs = pocket();
    fs.push(linear(
        "lp",
        "E",
        &["feature:cut"],
        vec![
            ("direction", refs(&["axis:x"])),
            ("count", expr("4")),
            ("spacing", expr("10 mm")),
        ],
    ));
    let rg = run(&fs);
    assert_ok(&rg, "lp");
    assert!(
        close(volume(&rg), PLATE - 4.0 * cut(), 0.5),
        "{}",
        volume(&rg)
    );

    fs.pop();
    fs.push(linear(
        "lp",
        "E",
        &["feature:cut"],
        vec![
            ("direction", refs(&["axis:x"])),
            ("count", expr("3")),
            ("spacing", expr("10 mm")),
            ("direction2", refs(&["axis:y"])),
            ("count2", expr("2")),
            ("spacing2", expr("10 mm")),
        ],
    ));
    let rg = run(&fs);
    assert_ok(&rg, "lp");
    assert!(
        close(volume(&rg), PLATE - 6.0 * cut(), 0.5),
        "{}",
        volume(&rg)
    );
}

fn with(base: &[Feature], f: Feature) -> Vec<Feature> {
    let mut v = base.to_vec();
    v.push(f);
    v
}
fn lin(targets: &[&str], dir: &str, n: &str, spacing: &str) -> Feature {
    linear(
        "lp",
        "E",
        targets,
        vec![
            ("direction", refs(&[dir])),
            ("count", expr(n)),
            ("spacing", expr(spacing)),
        ],
    )
}
fn set(mut f: Feature, key: &str, v: ParamValue) -> Feature {
    f.params.insert(key.into(), v);
    f
}
/// The x of the centre of mass of every part, sorted.
fn centres_x(rg: &Regen) -> Vec<f64> {
    let mut v: Vec<f64> = rg
        .bodies
        .iter()
        .map(|b| b.shape.center_of_mass().unwrap()[0])
        .collect();
    v.sort_by(f64::total_cmp);
    v
}
fn instances(rg: &Regen, id: &str) -> u64 {
    rg.status[id].data.as_ref().unwrap()["instances"]
        .as_u64()
        .unwrap()
}

#[test]
fn count_one_changes_nothing() {
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "axis:x", "1", "10 mm"),
    ));
    assert_ok(&rg, "lp");
    assert!(close(volume(&rg), PLATE - cut(), 0.5));
    assert_eq!(instances(&rg, "lp"), 1);
}

#[test]
fn instances_off_the_part_are_skipped_and_named() {
    // Holes at x = 5, 15, 25, 35, 45, 55: the last two miss the 40 mm plate.
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "axis:x", "6", "10 mm"),
    ));
    let (s, m) = status(&rg, "lp");
    assert_eq!(s, "warning");
    assert_eq!(
        m,
        "Instances 5 and 6 don't touch the part, so they were skipped"
    );
    assert!(close(volume(&rg), PLATE - 4.0 * cut(), 0.5));
    assert_eq!(instances(&rg, "lp"), 4);

    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "axis:x", "2", "100 mm"),
    ));
    let (s, m) = status(&rg, "lp");
    assert_eq!(s, "error");
    assert!(m.starts_with("No instance touches a part"), "{m}");
}

#[test]
fn opposite_direction_and_extent() {
    // From x = 5 going -X misses; flipped back with Opposite it lands.
    let base = lin(&["feature:cut"], "axis:x", "3", "-10 mm");
    let rg = run(&with(&pocket(), base.clone()));
    assert_eq!(status(&rg, "lp").0, "error");
    let rg = run(&with(
        &pocket(),
        set(base, "opposite", ParamValue::Bool(true)),
    ));
    assert_ok(&rg, "lp");
    assert!(close(volume(&rg), PLATE - 3.0 * cut(), 0.5));

    // Extent: 4 instances over 90 mm sit 30 mm apart.
    let ext = set(
        set(
            lin(&["body:ex"], "axis:x", "4", "1 mm"),
            "distance_type",
            choice("extent"),
        ),
        "extent",
        expr("90 mm"),
    );
    let rg = run(&with(&pocket(), ext));
    assert_ok(&rg, "lp");
    let xs = centres_x(&rg);
    assert_eq!(xs.len(), 4);
    for (i, x) in xs.iter().enumerate() {
        assert!(close(x - xs[0], 30.0 * i as f64, 0.05), "{xs:?}");
    }
}

#[test]
fn zero_spacing_is_an_error() {
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "axis:x", "3", "0 mm"),
    ));
    let (s, m) = status(&rg, "lp");
    assert_eq!(s, "error");
    assert!(m.contains("spacing is zero"), "{m}");
}

#[test]
fn too_many_instances_is_an_error() {
    let f = linear(
        "lp",
        "E",
        &["feature:cut"],
        vec![
            ("direction", refs(&["axis:x"])),
            ("count", expr("100")),
            ("spacing", expr("1 mm")),
            ("direction2", refs(&["axis:y"])),
            ("count2", expr("100")),
            ("spacing2", expr("1 mm")),
        ],
    );
    let rg = run(&with(&pocket(), f));
    let (s, m) = status(&rg, "lp");
    assert_eq!(s, "error");
    assert!(m.contains("10000 instances"), "{m}");
}

#[test]
fn large_hole_grid() {
    let mut g = plate();
    g[2] = sketch("sh", "C", "plane:top", circle(1.0, 1.0, 0.5));
    g.push(set(
        extrude("cut", "D", "region:sh:c1", "remove", "through_all", "10 mm"),
        "flip",
        ParamValue::Bool(true),
    ));
    g.push(linear(
        "lp",
        "E",
        &["feature:cut"],
        vec![
            ("direction", refs(&["axis:x"])),
            ("count", expr("30")),
            ("spacing", expr("1.3 mm")),
            ("direction2", refs(&["axis:y"])),
            ("count2", expr("14")),
            ("spacing2", expr("1.3 mm")),
        ],
    ));
    let rg = run(&g);
    assert_ok(&rg, "lp");
    assert!(close(volume(&rg), PLATE - 420.0 * PI * 0.25 * 10.0, 1.0));
}

#[test]
fn parts_bosses_and_several_targets() {
    // A part copied up Z twice.
    let rg = run(&with(&pocket(), lin(&["body:ex"], "axis:z", "3", "15 mm")));
    assert_ok(&rg, "lp");
    assert_eq!(rg.bodies.len(), 3);
    assert!(close(volume(&rg), 3.0 * (PLATE - cut()), 1.0));
    // The feature that made the part copies it the same way.
    let rg = run(&with(
        &pocket(),
        lin(&["feature:ex"], "axis:z", "3", "15 mm"),
    ));
    assert_eq!(rg.bodies.len(), 3);

    // A boss on the plate: each instance adds a Ø4 × 5 peg above it.
    let mut b = plate();
    b.push(extrude(
        "boss",
        "D",
        "region:sh:c1",
        "add",
        "blind",
        "15 mm",
    ));
    let peg = PI * 4.0 * 5.0;
    let rg = run(&with(&b, lin(&["feature:boss"], "axis:x", "3", "10 mm")));
    assert_ok(&rg, "lp");
    assert_eq!(rg.bodies.len(), 1, "the pegs join the plate");
    assert!(
        close(volume(&rg), PLATE + 3.0 * peg, 0.5),
        "{}",
        volume(&rg)
    );

    // Part and cut together: the part copy is made first, so the cut reaches it.
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut", "body:ex"], "axis:z", "2", "15 mm"),
    ));
    assert_ok(&rg, "lp");
    assert_eq!(rg.bodies.len(), 2);

    // Two cuts at once.
    let mut two = pocket();
    two.push(sketch("s2", "D1", "plane:top", circle(5.0, 15.0, 2.0)));
    two.push(set(
        extrude(
            "cut2",
            "D2",
            "region:s2:c1",
            "remove",
            "through_all",
            "10 mm",
        ),
        "flip",
        ParamValue::Bool(true),
    ));
    let rg = run(&with(
        &two,
        lin(&["feature:cut", "feature:cut2"], "axis:x", "3", "10 mm"),
    ));
    assert_ok(&rg, "lp");
    assert!(close(volume(&rg), PLATE - 6.0 * cut(), 0.5));
}

#[test]
fn a_pattern_of_a_pattern() {
    let mut fs = with(&pocket(), lin(&["feature:cut"], "axis:x", "3", "10 mm"));
    fs.push(linear(
        "lp2",
        "F",
        &["feature:cut", "feature:lp"],
        vec![
            ("direction", refs(&["axis:y"])),
            ("count", expr("2")),
            ("spacing", expr("10 mm")),
        ],
    ));
    let rg = run(&fs);
    assert_ok(&rg, "lp2");
    assert!(close(volume(&rg), PLATE - 6.0 * cut(), 0.5));
}

#[test]
fn directions_from_edges_and_faces() {
    let rg = run(&pocket());
    let edges = edge_names(&rg.bodies[0]);
    let along_x = edges
        .iter()
        .find(|n| n.contains("ex.end") && n.contains("ex.side.l1"))
        .unwrap();
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], &format!("edge:{along_x}"), "3", "10 mm"),
    ));
    assert_ok(&rg, "lp");
    assert!(close(volume(&rg), PLATE - 3.0 * cut(), 0.5));

    // A flat face points along its outward normal: the right side face is +X.
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "face:ex.side.l2", "3", "10 mm"),
    ));
    assert_ok(&rg, "lp");
    assert!(close(volume(&rg), PLATE - 3.0 * cut(), 0.5));
}

fn disc() -> Vec<Feature> {
    vec![
        sketch("sk", "A", "plane:top", circle(0.0, 0.0, 20.0)),
        extrude("ex", "B", "region:sk:c1", "new", "blind", "10 mm"),
        sketch("sh", "C", "plane:top", circle(12.0, 0.0, 2.0)),
        set(
            extrude("cut", "D", "region:sh:c1", "remove", "through_all", "10 mm"),
            "flip",
            ParamValue::Bool(true),
        ),
    ]
}
const DISC: f64 = PI * 400.0 * 10.0;
fn circular(axis: &str, n: &str, angle: &str) -> Feature {
    feature(
        "cp",
        "circular_pattern",
        "E",
        vec![
            ("targets", refs(&["feature:cut"])),
            ("axis", refs(&[axis])),
            ("count", expr(n)),
            ("angle", expr(angle)),
        ],
    )
}
/// Angles (degrees, 0..360) of the hole centres on the disc, sorted.
fn hole_angles(rg: &Regen) -> Vec<f64> {
    let mut v: Vec<f64> = rg.bodies[0]
        .shape
        .faces()
        .unwrap()
        .iter()
        .filter(|f| f.radius.is_some_and(|r| (r - 2.0).abs() < 1e-6))
        .map(|f| {
            let c = f.centroid;
            (c[1].atan2(c[0]).to_degrees() + 360.0).rem_euclid(360.0)
        })
        .collect();
    v.sort_by(f64::total_cmp);
    v
}
fn near(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| close(*x, *y, 0.01))
}

#[test]
fn circular_full_and_partial() {
    let rg = run(&with(&disc(), circular("axis:z", "6", "360 deg")));
    assert_ok(&rg, "cp");
    assert!(close(volume(&rg), DISC - 6.0 * cut(), 0.5));
    assert!(
        near(&hole_angles(&rg), &[0.0, 60.0, 120.0, 180.0, 240.0, 300.0]),
        "{:?}",
        hole_angles(&rg)
    );

    // A part turn puts the last instance at its end: 4 over 90° is 30° apart.
    let rg = run(&with(&disc(), circular("axis:z", "4", "90 deg")));
    assert_ok(&rg, "cp");
    assert!(
        near(&hole_angles(&rg), &[0.0, 30.0, 60.0, 90.0]),
        "{:?}",
        hole_angles(&rg)
    );

    // Opposite turns the other way.
    let rg = run(&with(
        &disc(),
        set(
            circular("axis:z", "4", "90 deg"),
            "opposite",
            ParamValue::Bool(true),
        ),
    ));
    assert!(
        near(&hole_angles(&rg), &[0.0, 270.0, 300.0, 330.0]),
        "{:?}",
        hole_angles(&rg)
    );

    // Without equal spacing the angle is between neighbours.
    let f = set(
        set(
            circular("axis:z", "3", "360 deg"),
            "equal_spacing",
            ParamValue::Bool(false),
        ),
        "step",
        expr("45 deg"),
    );
    let rg = run(&with(&disc(), f));
    assert_ok(&rg, "cp");
    assert!(
        near(&hole_angles(&rg), &[0.0, 45.0, 90.0]),
        "{:?}",
        hole_angles(&rg)
    );

    let rg = run(&with(&disc(), circular("axis:z", "1", "360 deg")));
    assert_ok(&rg, "cp");
    assert!(close(volume(&rg), DISC - cut(), 0.5));
}

#[test]
fn circular_about_an_edge_and_a_round_face() {
    let rg = run(&disc());
    let rim = edge_names(&rg.bodies[0])
        .into_iter()
        .find(|n| n.contains("ex.end") && n.contains("ex.side.c1"))
        .unwrap();
    for axis in [format!("edge:{rim}"), "face:ex.side.c1".to_string()] {
        let rg = run(&with(&disc(), circular(&axis, "6", "360 deg")));
        assert_ok(&rg, "cp");
        assert!(close(volume(&rg), DISC - 6.0 * cut(), 0.5), "{axis}");
    }
}

fn mirror(targets: &[&str], plane: &str) -> Feature {
    feature(
        "mi",
        "mirror",
        "E",
        vec![("targets", refs(targets)), ("plane", refs(&[plane]))],
    )
}

#[test]
fn mirror_across_planes_and_faces() {
    // A plane feature through the middle of the plate (x = 20) mirrors the hole at x = 5 to x = 35.
    let mut fs = pocket();
    fs.push(feature(
        "mid",
        "plane",
        "D5",
        vec![
            ("reference", refs(&["plane:right"])),
            ("offset", expr("20 mm")),
        ],
    ));
    let rg = run(&with(&fs, mirror(&["feature:cut"], "feature:mid")));
    assert_ok(&rg, "mi");
    assert!(close(volume(&rg), PLATE - 2.0 * cut(), 0.5));

    // Across an origin plane the copy lands off the part: a clear error.
    let rg = run(&with(&pocket(), mirror(&["feature:cut"], "plane:right")));
    let (s, m) = status(&rg, "mi");
    assert_eq!(s, "error");
    assert!(
        m.starts_with("The mirrored copy doesn't touch any part"),
        "{m}"
    );

    // A part mirrored across its own right face sits next to it.
    let rg = run(&with(&pocket(), mirror(&["body:ex"], "face:ex.side.l2")));
    assert_ok(&rg, "mi");
    assert_eq!(rg.bodies.len(), 2);
    let xs = centres_x(&rg);
    assert!(close(xs[0] + xs[1], 80.0, 0.05), "{xs:?}");
}

#[test]
fn a_feature_that_changes_faces_in_place_says_so() {
    let mut fs = pocket();
    let rg = run(&fs);
    let edge = edge_names(&rg.bodies[0])
        .into_iter()
        .find(|n| n.contains("ex.end") && n.contains("ex.side.l2"))
        .unwrap();
    let mut fillet = feature(
        "fi",
        "fillet",
        "D5",
        vec![
            ("edges", refs(&[&format!("edge:{edge}")])),
            ("radius", expr("1 mm")),
        ],
    );
    fillet.name = "Fillet 1".into();
    fs.push(fillet);
    let rg = run(&with(&fs, lin(&["feature:fi"], "axis:x", "2", "10 mm")));
    let (s, m) = status(&rg, "lp");
    assert_eq!(s, "error");
    assert!(m.starts_with("Fillet 1 changes the part in place"), "{m}");
}

#[test]
fn patterned_holes_keep_their_callouts() {
    let mut fs = plate();
    fs[2] = sketch(
        "sh",
        "C",
        "plane:top",
        json!({"points":[{"id":"h","x":5,"y":5}],"entities":[],"constraints":[]}),
    );
    fs.push(feature(
        "ho",
        "hole",
        "D",
        vec![
            ("points", refs(&["spoint:sh:h"])),
            ("type", choice("clearance")),
            ("size", ParamValue::Text("M5".into())),
        ],
    ));
    let rg = run(&fs);
    assert_ok(&rg, "ho");
    assert_eq!(rg.holes.len(), 1);
    let rg = run(&with(&fs, lin(&["feature:ho"], "axis:x", "3", "10 mm")));
    assert_ok(&rg, "lp");
    assert_eq!(rg.holes.len(), 3);
    // Drawings group callouts by the hole feature: "3X ⌀5.5 THRU".
    assert!(rg.holes.iter().all(|h| h.feature == "ho"));
    let mut xs: Vec<f64> = rg.holes.iter().map(|h| h.point[0]).collect();
    xs.sort_by(f64::total_cmp);
    assert!(near(&xs, &[5.0, 15.0, 25.0]), "{xs:?}");
}

#[test]
fn the_status_carries_the_resolved_directions() {
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "axis:x", "6", "10 mm"),
    ));
    let data = rg.status["lp"].data.clone().unwrap();
    assert_eq!(data["instances"], 4);
    assert_eq!(data["skipped"], json!(["5", "6"]));
    let g = &data["guide"];
    assert_eq!(g["kind"], "linear");
    assert_eq!(g["dirs"][0]["dir"], json!([1.0, 0.0, 0.0]));
    assert_eq!(g["dirs"][0]["step"], 10.0);
    // The cut's tool reaches far above the plate; the arrow starts at the hole, inside the plate.
    let at: Vec<f64> = serde_json::from_value(g["anchor"].clone()).unwrap();
    assert!(close(at[0], 5.0, 1e-6) && close(at[1], 5.0, 1e-6), "{at:?}");
    assert!((0.0..=10.0).contains(&at[2]), "{at:?}");

    // A pattern that fails still says where it points.
    let rg = run(&with(
        &pocket(),
        lin(&["feature:cut"], "axis:x", "2", "-100 mm"),
    ));
    assert_eq!(rg.status["lp"].status, "error");
    assert_eq!(
        rg.status["lp"].data.as_ref().unwrap()["guide"]["dirs"][0]["step"],
        -100.0
    );
}

#[test]
fn mirror_lands_as_far_past_the_plane_as_the_part_is_before_it() {
    // The plate spans x 0..40 (centre 20). A copy mirrored across a plane at x = p has centre 2p − 20,
    // for planes offset from an origin plane or a face, and mid planes between a face or plane and a plane.
    let plane = |id: &str, order: &str, params: Vec<(&str, ParamValue)>| {
        feature(id, "plane", order, params)
    };
    let cases: Vec<(&str, Vec<Feature>, f64)> = vec![
        (
            "offset right 60",
            vec![plane(
                "p1",
                "D5",
                vec![
                    ("reference", refs(&["plane:right"])),
                    ("offset", expr("60 mm")),
                ],
            )],
            60.0,
        ),
        (
            "offset face l2 10",
            vec![plane(
                "p1",
                "D5",
                vec![
                    ("reference", refs(&["face:ex.side.l2"])),
                    ("offset", expr("10 mm")),
                ],
            )],
            50.0,
        ),
        (
            "mid face l2 / right+100",
            vec![
                plane(
                    "p0",
                    "D4",
                    vec![
                        ("reference", refs(&["plane:right"])),
                        ("offset", expr("100 mm")),
                    ],
                ),
                plane(
                    "p1",
                    "D5",
                    vec![
                        ("method", choice("mid")),
                        ("sides", refs(&["face:ex.side.l2", "feature:p0"])),
                    ],
                ),
            ],
            70.0,
        ),
        (
            "mid right / right+100",
            vec![
                plane(
                    "p0",
                    "D4",
                    vec![
                        ("reference", refs(&["plane:right"])),
                        ("offset", expr("100 mm")),
                    ],
                ),
                plane(
                    "p1",
                    "D5",
                    vec![
                        ("method", choice("mid")),
                        ("sides", refs(&["plane:right", "feature:p0"])),
                    ],
                ),
            ],
            50.0,
        ),
    ];
    for (name, extra, px) in cases {
        let mut fs = plate();
        fs.extend(extra);
        let rg = run(&with(&fs, mirror(&["body:ex"], "feature:p1")));
        assert_ok(&rg, "mi");
        let xs = centres_x(&rg);
        assert!(
            close(xs[0], 20.0, 1e-6) && close(xs[1], 2.0 * px - 20.0, 1e-6),
            "{name}: {xs:?}"
        );
    }
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration equals a full rebuild: a pocket, a boss, a
/// linear pattern of both, a mirror across a plane feature, a pattern of a
/// part (several bodies), and a circular pattern on a disc.
#[test]
fn incremental_matches_full_rebuild_patterns_mirrors_bodies() {
    let mut fs = pocket();
    fs.push(extrude(
        "boss",
        "D1",
        "region:sh:c1",
        "add",
        "blind",
        "15 mm",
    ));
    fs.push(feature(
        "mid",
        "plane",
        "D5",
        vec![
            ("reference", refs(&["plane:right"])),
            ("offset", expr("20 mm")),
        ],
    ));
    fs.push(linear(
        "lp",
        "D7",
        &["feature:cut"],
        vec![
            ("direction", refs(&["axis:y"])),
            ("count", expr("2")),
            ("spacing", expr("8 mm")),
        ],
    ));
    fs.push(mirror(&["feature:cut", "feature:lp"], "feature:mid"));
    fs.push(linear(
        "lp2",
        "F",
        &["body:ex"],
        vec![
            ("direction", refs(&["axis:z"])),
            ("count", expr("2")),
            ("spacing", expr("30 mm")),
        ],
    ));
    let d = doc(fs.clone());
    let rg = run(&fs);
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    assert_eq!(rg.bodies.len(), 2);
    let s = incremental::check(&d, "t", &[]);
    assert!(s.reused > s.rebuilt, "{s:?}");

    let disc = with(&disc(), circular("axis:z", "6", "360 deg"));
    let s = incremental::check(&doc(disc), "t", &[]);
    assert!(s.reused > 0, "{s:?}");
}

// ---------------------------------------------------------------- skip instances

/// The x of every Ø4 hole's wall in the plate, sorted.
fn hole_xs(rg: &Regen) -> Vec<f64> {
    let mut v: Vec<f64> = rg.bodies[0]
        .shape
        .faces()
        .unwrap()
        .iter()
        .filter(|f| f.radius.is_some_and(|r| (r - 2.0).abs() < 1e-6))
        .map(|f| f.axis.as_ref().unwrap().origin[0])
        .collect();
    v.sort_by(f64::total_cmp);
    v
}

#[test]
fn skipped_instances_are_not_made() {
    // A row of 4 at x = 5, 15, 25, 35 without the 2nd and 4th.
    let f = set(
        lin(&["feature:cut"], "axis:x", "4", "10 mm"),
        "skip",
        ParamValue::Text("2, 4".into()),
    );
    let rg = run(&with(&pocket(), f));
    assert_ok(&rg, "lp");
    assert!(
        close(volume(&rg), PLATE - 2.0 * cut(), 0.5),
        "{}",
        volume(&rg)
    );
    assert!(near(&hole_xs(&rg), &[5.0, 25.0]), "{:?}", hole_xs(&rg));
    assert_eq!(instances(&rg, "lp"), 2);
    let data = rg.status["lp"].data.as_ref().unwrap();
    assert_eq!(data["guide"]["skip"], json!(["2", "4"]));
    assert_eq!(data["skipped"], json!([]));

    // A range, and spaces as separators.
    let f = set(
        lin(&["feature:cut"], "axis:x", "4", "10 mm"),
        "skip",
        ParamValue::Text("3-4".into()),
    );
    let rg = run(&with(&pocket(), f));
    assert!(near(&hole_xs(&rg), &[5.0, 15.0]), "{:?}", hole_xs(&rg));

    // Past the count: nothing to leave out, nothing fails.
    let f = set(
        lin(&["feature:cut"], "axis:x", "3", "10 mm"),
        "skip",
        ParamValue::Text("7".into()),
    );
    let rg = run(&with(&pocket(), f));
    assert_ok(&rg, "lp");
    assert_eq!(instances(&rg, "lp"), 3);
}

#[test]
fn skipped_grid_and_circular_instances() {
    let grid = linear(
        "lp",
        "E",
        &["feature:cut"],
        vec![
            ("direction", refs(&["axis:x"])),
            ("count", expr("3")),
            ("spacing", expr("10 mm")),
            ("direction2", refs(&["axis:y"])),
            ("count2", expr("2")),
            ("spacing2", expr("10 mm")),
            ("skip", ParamValue::Text("2x2 3 × 1".into())),
        ],
    );
    let rg = run(&with(&pocket(), grid));
    assert_ok(&rg, "lp");
    assert!(
        close(volume(&rg), PLATE - 4.0 * cut(), 0.5),
        "{}",
        volume(&rg)
    );
    assert_eq!(instances(&rg, "lp"), 4);

    let f = set(
        circular("axis:z", "6", "360 deg"),
        "skip",
        ParamValue::Text("2; 5".into()),
    );
    let rg = run(&with(&disc(), f));
    assert_ok(&rg, "cp");
    assert!(close(volume(&rg), DISC - 4.0 * cut(), 0.5));
    assert!(
        near(&hole_angles(&rg), &[0.0, 120.0, 180.0, 300.0]),
        "{:?}",
        hole_angles(&rg)
    );
}

#[test]
fn skip_instances_says_what_it_cannot_read() {
    let cases = [
        ("1", "1 is the original"),
        ("2×1", "names a grid instance"),
        ("two", "is not an instance number"),
        ("5-3", "is not a range"),
    ];
    for (text, want) in cases {
        let f = set(
            lin(&["feature:cut"], "axis:x", "3", "10 mm"),
            "skip",
            ParamValue::Text(text.into()),
        );
        let rg = run(&with(&pocket(), f));
        let (s, m) = status(&rg, "lp");
        assert_eq!(s, "error", "{text}");
        assert!(m.contains(want), "{text}: {m}");
    }
    let grid = set(
        set(
            set(
                lin(&["feature:cut"], "axis:x", "3", "10 mm"),
                "direction2",
                refs(&["axis:y"]),
            ),
            "count2",
            expr("2"),
        ),
        "skip",
        ParamValue::Text("3".into()),
    );
    let rg = run(&with(&pocket(), grid));
    let (s, m) = status(&rg, "lp");
    assert_eq!(s, "error");
    assert!(m.contains("column×row"), "{m}");
}

// ---------------------------------------------------------------- curve pattern

fn curve_pattern(path: &str, n: &str, extra: Vec<(&str, ParamValue)>) -> Feature {
    let mut params = vec![
        ("targets", refs(&["feature:cut"])),
        ("path", refs(&[path])),
        ("count", expr(n)),
    ];
    params.extend(extra);
    feature("cv", "curve_pattern", "F", params)
}
fn line_sketch(id: &str, order: &str, a: [f64; 2], b: [f64; 2]) -> Feature {
    sketch(
        id,
        order,
        "plane:top",
        json!({
            "points": [{"id":"a","x":a[0],"y":a[1]},{"id":"b","x":b[0],"y":b[1]}],
            "entities": [{"type":"line","id":"l1","p1":"a","p2":"b"}],
            "constraints": []
        }),
    )
}

#[test]
fn curve_pattern_along_a_line_fits_or_spaces() {
    let mut fs = pocket();
    fs.push(line_sketch("pl", "E", [5.0, 5.0], [35.0, 5.0]));
    let rg = run(&with(&fs, curve_pattern("sline:pl:l1", "4", vec![])));
    assert_ok(&rg, "cv");
    assert!(
        close(volume(&rg), PLATE - 4.0 * cut(), 0.5),
        "{}",
        volume(&rg)
    );
    assert!(
        near(&hole_xs(&rg), &[5.0, 15.0, 25.0, 35.0]),
        "{:?}",
        hole_xs(&rg)
    );
    assert_eq!(instances(&rg, "cv"), 4);

    // A line drawn from x = 35 back to 5 runs the copies off the plate; from its other end they land on it.
    let mut back = pocket();
    back.push(line_sketch("pl", "E", [35.0, 5.0], [5.0, 5.0]));
    let spaced = |reverse: bool| {
        curve_pattern(
            "sline:pl:l1",
            "3",
            vec![
                ("reverse", ParamValue::Bool(reverse)),
                ("distance_type", choice("spacing")),
                ("spacing", expr("10 mm")),
            ],
        )
    };
    let rg = run(&with(&back, spaced(true)));
    assert_ok(&rg, "cv");
    assert!(
        near(&hole_xs(&rg), &[5.0, 15.0, 25.0]),
        "{:?}",
        hole_xs(&rg)
    );
    let rg = run(&with(&back, spaced(false)));
    let (s, m) = status(&rg, "cv");
    assert_eq!(s, "error");
    assert!(m.starts_with("No instance touches a part"), "{m}");

    // More curve than there is.
    let rg = run(&with(
        &fs,
        curve_pattern(
            "sline:pl:l1",
            "5",
            vec![
                ("distance_type", choice("spacing")),
                ("spacing", expr("10 mm")),
            ],
        ),
    ));
    let (s, m) = status(&rg, "cv");
    assert_eq!(s, "error");
    assert!(m.contains("need 40.000 mm of curve"), "{m}");
}

#[test]
fn curve_pattern_round_a_closed_curve_with_skips() {
    let mut fs = disc();
    fs.push(sketch("pc", "E", "plane:top", circle(0.0, 0.0, 12.0)));
    let rg = run(&with(&fs, curve_pattern("sline:pc:c1", "6", vec![])));
    assert_ok(&rg, "cv");
    assert!(
        close(volume(&rg), DISC - 6.0 * cut(), 0.5),
        "{}",
        volume(&rg)
    );
    assert!(
        near(&hole_angles(&rg), &[0.0, 60.0, 120.0, 180.0, 240.0, 300.0]),
        "{:?}",
        hole_angles(&rg)
    );
    let rg = run(&with(
        &fs,
        curve_pattern(
            "sline:pc:c1",
            "6",
            vec![("skip", ParamValue::Text("4".into()))],
        ),
    ));
    assert!(close(volume(&rg), DISC - 5.0 * cut(), 0.5));
    assert_eq!(instances(&rg, "cv"), 5);
}

/// A radial slot 4 long and 2 wide at (12, 0) in the disc, patterned a
/// quarter turn round a circle through it: with Follow the copy at 90°
/// stays radial (its long walls at x = ±1), kept fixed it lies across.
#[test]
fn curve_pattern_follows_the_curve_or_keeps_orientation() {
    let slot = |follow: bool| {
        let mut fs = disc();
        fs.retain(|f| f.id != "sh" && f.id != "cut");
        fs.push(sketch("sh", "C", "plane:top", rect(10.0, -1.0, 14.0, 1.0)));
        fs.push(set(
            extrude(
                "cut",
                "D",
                "region:sh:l1+l2+l3+l4",
                "remove",
                "through_all",
                "10 mm",
            ),
            "flip",
            ParamValue::Bool(true),
        ));
        fs.push(sketch("pc", "E", "plane:top", circle(0.0, 0.0, 12.0)));
        fs.push(curve_pattern(
            "sline:pc:c1",
            "4",
            vec![(
                "orientation",
                choice(if follow { "follow" } else { "fixed" }),
            )],
        ));
        run(&fs)
    };
    for follow in [true, false] {
        let rg = slot(follow);
        assert_ok(&rg, "cv");
        assert!(
            close(volume(&rg), DISC - 4.0 * 8.0 * 10.0, 0.5),
            "{}",
            volume(&rg)
        );
        let faces = rg.bodies[0].shape.faces().unwrap();
        let long_wall_at = |x: f64, y: f64| {
            faces.iter().any(|f| {
                f.normal.is_some()
                    && (f.area - 40.0).abs() < 1e-6
                    && (f.centroid[0] - x).abs() < 1e-6
                    && (f.centroid[1] - y).abs() < 1e-6
            })
        };
        // The copy a quarter turn on, at (0, 12).
        assert_eq!(
            long_wall_at(1.0, 12.0) && long_wall_at(-1.0, 12.0),
            follow,
            "follow {follow}"
        );
        assert_eq!(
            long_wall_at(0.0, 11.0) && long_wall_at(0.0, 13.0),
            !follow,
            "follow {follow}"
        );
    }
}
