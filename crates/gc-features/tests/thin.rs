//! Thin extrude, revolve and sweep (regen/thin.rs): a profile becomes a wall
//! of the given thickness, on one side, the other, both (midplane) or two
//! thicknesses, from closed regions and from open sketch chains. Volumes are
//! checked against the analytic ones. Features without `thin` build as before.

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

fn try_regen(fs: &[Feature]) -> Regen {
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

/// Regenerates and fails on any feature error.
fn regen(fs: &[Feature]) -> Regen {
    let rg = try_regen(fs);
    for (id, st) in &rg.status {
        assert_ne!(st.status, "error", "{id}: {:?}", st.message);
    }
    rg
}

fn sketch_on(id: &str, order: &str, plane: &str, geometry: serde_json::Value) -> Feature {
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

/// Open polyline through `pts`: lines l1, l2, … between points p0, p1, ….
fn polyline(pts: &[[f64; 2]]) -> serde_json::Value {
    let points: Vec<_> = pts
        .iter()
        .enumerate()
        .map(|(i, p)| json!({"id": format!("p{i}"), "x": p[0], "y": p[1]}))
        .collect();
    let entities: Vec<_> = (1..pts.len())
        .map(|i| json!({"type":"line","id":format!("l{i}"),"p1":format!("p{}", i - 1),"p2":format!("p{i}")}))
        .collect();
    json!({"points": points, "entities": entities, "constraints": []})
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn near(a: f64, b: f64, tol: f64, what: &str) {
    assert!((a - b).abs() <= tol, "{what}: {a} vs {b}");
}

fn extrude(id: &str, order: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    let mut all = vec![
        ("flip_rule", ParamValue::Json(2.into())),
        ("end", choice("blind")),
    ];
    all.extend(params);
    feature(id, "extrude", order, all)
}

/// A 20 × 20 square on Top, extruded 10 thin with `side`, `t` and `t2`.
fn thin_square(side: &str, t: &str, t2: &str) -> Regen {
    let s = sketch_on("sk", "A", "plane:top", rect(-10.0, -10.0, 10.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    regen(&[
        s,
        extrude(
            "ex",
            "B",
            vec![
                ("profiles", refs(&[&r])),
                ("depth", expr("10 mm")),
                ("thin", choice(side)),
                ("thickness", expr(t)),
                ("thickness2", expr(t2)),
            ],
        ),
    ])
}

#[test]
fn thin_extrude_of_a_square_matches_the_ring_volume() {
    // One side: inside the profile, so the outer size stays 20.
    let rg = thin_square("one_side", "2 mm", "0 mm");
    near(volume(&rg), (400.0 - 256.0) * 10.0, 1e-6, "one side");
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    near(bb.max[0] - bb.min[0], 20.0, 1e-6, "outer width kept");
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    // Other side: outside, sharp corners.
    near(
        volume(&thin_square("other_side", "2 mm", "0 mm")),
        (576.0 - 400.0) * 10.0,
        1e-6,
        "other side",
    );
    near(
        volume(&thin_square("midplane", "2 mm", "0 mm")),
        (484.0 - 324.0) * 10.0,
        1e-6,
        "midplane",
    );
    // Two thicknesses: 2 in, 1 out.
    near(
        volume(&thin_square("two_sides", "2 mm", "1 mm")),
        (484.0 - 256.0) * 10.0,
        1e-6,
        "two thicknesses",
    );
    // A wall that fills the profile is an error, not a solid block.
    let s = sketch_on("sk", "A", "plane:top", rect(-10.0, -10.0, 10.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let rg = try_regen(&[
        s,
        extrude(
            "ex",
            "B",
            vec![
                ("profiles", refs(&[&r])),
                ("thin", choice("one_side")),
                ("thickness", expr("15 mm")),
            ],
        ),
    ]);
    assert_eq!(rg.status["ex"].status, "error");
}

#[test]
fn thin_off_and_absent_build_the_full_profile() {
    let full = 400.0 * 10.0;
    near(
        volume(&thin_square("off", "2 mm", "0 mm")),
        full,
        1e-6,
        "off",
    );
    let s = sketch_on("sk", "A", "plane:top", rect(-10.0, -10.0, 10.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let rg = regen(&[
        s,
        extrude(
            "ex",
            "B",
            vec![("profiles", refs(&[&r])), ("depth", expr("10 mm"))],
        ),
    ]);
    near(volume(&rg), full, 1e-6, "no thin parameter");
}

#[test]
fn thin_wall_faces_are_named_after_the_sketch_curves() {
    let rg = thin_square("one_side", "2 mm", "0 mm");
    let faces = &rg.bodies[0].faces;
    assert_eq!(faces.len(), 10, "{faces:?}");
    let mut sorted = faces.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), faces.len(), "names are unique: {faces:?}");
    for l in ["l1", "l2", "l3", "l4"] {
        assert!(faces.contains(&format!("ex.side.{l}")), "{faces:?}");
        assert!(faces.contains(&format!("ex.side.{l}.thin")), "{faces:?}");
    }
}

#[test]
fn an_open_chain_becomes_a_wall() {
    // An L on Top: (0,0) → (30,0) → (30,20); a 2 mm wall, 10 high.
    let s = sketch_on(
        "sk",
        "A",
        "plane:top",
        polyline(&[[0.0, 0.0], [30.0, 0.0], [30.0, 20.0]]),
    );
    let build = |side: &str| {
        let rg = regen(&[
            s.clone(),
            extrude(
                "ex",
                "B",
                vec![
                    ("profiles", refs(&[])),
                    ("thin_curves", refs(&["sline:sk:l1", "sline:sk:l2"])),
                    ("depth", expr("10 mm")),
                    ("thin", choice(side)),
                    ("thickness", expr("2 mm")),
                ],
            ),
        ]);
        assert!(rg.bodies[0].shape.is_valid().unwrap());
        rg
    };
    // Midplane: 1 mm each side, the corner mitred.
    near(
        volume(&build("midplane")),
        (31.0 * 2.0 + 2.0 * 19.0) * 10.0,
        1e-6,
        "midplane",
    );
    // The two sides: one inside the corner, one outside it.
    let a = volume(&build("one_side"));
    let b = volume(&build("other_side"));
    let inside = (30.0 * 2.0 + 2.0 * 18.0) * 10.0;
    let outside = (32.0 * 2.0 + 2.0 * 20.0) * 10.0;
    assert!(
        ((a - inside).abs() < 1e-6 && (b - outside).abs() < 1e-6)
            || ((a - outside).abs() < 1e-6 && (b - inside).abs() < 1e-6),
        "sides {a}, {b}"
    );
    // A single line, picked alone, is a plain wall.
    let rg = regen(&[
        s.clone(),
        extrude(
            "ex",
            "B",
            vec![
                ("thin_curves", refs(&["sline:sk:l1"])),
                ("depth", expr("10 mm")),
                ("thin", choice("midplane")),
                ("thickness", expr("3 mm")),
            ],
        ),
    ]);
    near(volume(&rg), 30.0 * 3.0 * 10.0, 1e-6, "one line");
    // Without Thin, curves alone are not a profile.
    let rg = try_regen(&[
        s,
        extrude(
            "ex",
            "B",
            vec![
                ("thin_curves", refs(&["sline:sk:l1"])),
                ("depth", expr("10 mm")),
            ],
        ),
    ]);
    assert_eq!(rg.status["ex"].status, "error");
}

#[test]
fn thin_remove_cuts_a_groove() {
    // A 40 × 40 × 10 block from z = -10 to 0, and a thin square wall cut 3 deep into its top.
    let base = sketch_on("b", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0));
    let br = region(std::slice::from_ref(&base), "b");
    let s = sketch_on("sk", "C", "plane:top", rect(-10.0, -10.0, 10.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let rg = regen(&[
        base,
        extrude(
            "blk",
            "B",
            vec![
                ("profiles", refs(&[&br])),
                ("depth", expr("10 mm")),
                ("flip", ParamValue::Bool(true)),
            ],
        ),
        s,
        extrude(
            "cut",
            "D",
            vec![
                ("profiles", refs(&[&r])),
                ("operation", choice("remove")),
                ("depth", expr("3 mm")),
                ("thin", choice("one_side")),
                ("thickness", expr("1 mm")),
            ],
        ),
    ]);
    assert_eq!(rg.bodies.len(), 1);
    near(
        volume(&rg),
        16000.0 - (400.0 - 324.0) * 3.0,
        1e-6,
        "block minus the groove",
    );
}

#[test]
fn thin_revolve_of_a_line_is_a_tube_and_of_a_region_a_hollow_ring() {
    // On Front (x along X, y along Z): a line at x = 10 from z 0 to 20, about Z.
    let s = sketch_on(
        "sk",
        "A",
        "plane:front",
        polyline(&[[10.0, 0.0], [10.0, 20.0]]),
    );
    let rg = regen(&[
        s,
        feature(
            "rv",
            "revolve",
            "B",
            vec![
                ("axis", refs(&["axis:z"])),
                ("thin_curves", refs(&["sline:sk:l1"])),
                ("thin", choice("midplane")),
                ("thickness", expr("2 mm")),
            ],
        ),
    ]);
    near(volume(&rg), PI * (121.0 - 81.0) * 20.0, 1e-6, "tube");
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    // A 10 × 10 square region at x 10…20: the 1 mm band inside it, revolved.
    let s = sketch_on("sk", "A", "plane:front", rect(10.0, 0.0, 20.0, 10.0));
    let r = region(std::slice::from_ref(&s), "sk");
    let rg = regen(&[
        s,
        feature(
            "rv",
            "revolve",
            "B",
            vec![
                ("profiles", refs(&[&r])),
                ("axis", refs(&["axis:z"])),
                ("thin", choice("one_side")),
                ("thickness", expr("1 mm")),
            ],
        ),
    ]);
    // Pappus: band area 36 at centroid radius 15.
    near(volume(&rg), 2.0 * PI * 15.0 * 36.0, 1e-6, "hollow ring");
}

#[test]
fn a_closed_curve_picked_as_open_profile_is_a_wall_too() {
    let s = sketch_on(
        "sk",
        "A",
        "plane:top",
        json!({
            "points": [{"id":"k","x":0,"y":0}],
            "entities": [{"type":"circle","id":"c","center":"k","r":10.0}],
            "constraints": []
        }),
    );
    let rg = regen(&[
        s,
        extrude(
            "ex",
            "B",
            vec![
                ("thin_curves", refs(&["sline:sk:c"])),
                ("depth", expr("10 mm")),
                ("thin", choice("one_side")),
                ("thickness", expr("2 mm")),
            ],
        ),
    ]);
    // Side 1 of a closed loop is inside it, as for a region.
    near(
        volume(&rg),
        PI * (100.0 - 64.0) * 10.0,
        1e-6,
        "tube from a circle",
    );
}

/// A quarter arc of radius 30 on Top from (30, 0) to (0, 30), and a profile
/// sketch on Front (x along X, y along Z) where the arc starts, square to it.
fn arc_path_and(profile: serde_json::Value) -> Vec<Feature> {
    vec![
        sketch_on(
            "pth",
            "A",
            "plane:top",
            json!({
                "points": [{"id":"o","x":0,"y":0},{"id":"s","x":30,"y":0},{"id":"e","x":0,"y":30}],
                "entities": [{"type":"arc","id":"a","center":"o","start":"s","end":"e"}],
                "constraints": []
            }),
        ),
        sketch_on("pf", "B", "plane:front", profile),
    ]
}

fn sweep(fs: &[Feature], params: Vec<(&str, ParamValue)>) -> Regen {
    let mut all = vec![("path", refs(&["sline:pth:a"]))];
    all.extend(params);
    let mut v = fs.to_vec();
    v.push(feature("sw", "sweep", "C", all));
    try_regen(&v)
}

#[test]
fn twisted_and_scaled_sweeps() {
    // A 4 × 10 bar centred on the path: every twist keeps the volume A·L (Pappus).
    let fs = arc_path_and(rect(28.0, -5.0, 32.0, 5.0));
    let r = region(&fs, "pf");
    let quarter = 15.0 * PI;
    let plain = sweep(&fs, vec![("profiles", refs(&[&r]))]);
    near(
        volume(&plain),
        40.0 * quarter,
        1e-3,
        "plain sweep, saved without twist",
    );
    let twisted = sweep(
        &fs,
        vec![("profiles", refs(&[&r])), ("twist", expr("90 deg"))],
    );
    assert_eq!(
        twisted.status["sw"].status, "ok",
        "{:?}",
        twisted.status["sw"].message
    );
    near(volume(&twisted), 40.0 * quarter, 1e-2, "twisted sweep");
    assert!(twisted.bodies[0].shape.is_valid().unwrap());
    // The end face lies on Right (x = 0), turned a quarter: 10 wide in y, 4 high.
    let b = &twisted.bodies[0];
    let end = b
        .faces
        .iter()
        .position(|n| n == "sw.end")
        .expect("an end face");
    let bb = b
        .shape
        .sub_shape(gc_occt::TopoKind::Face, end as u32)
        .unwrap()
        .bounding_box()
        .unwrap()
        .unwrap();
    near(
        bb.max[1] - bb.min[1],
        10.0,
        1e-2,
        "end turned: width along y",
    );
    near(bb.max[2] - bb.min[2], 4.0, 1e-2, "end turned: height");
    // Names: one side face per sketch line, a start and an end.
    for n in [
        "sw.start",
        "sw.end",
        "sw.sweep.l1",
        "sw.sweep.l2",
        "sw.sweep.l3",
        "sw.sweep.l4",
    ] {
        assert!(b.faces.iter().any(|f| f == n), "{n} in {:?}", b.faces);
    }
    // End scale 2 on a straight path: a frustum.
    let up = vec![
        sketch_on(
            "pth",
            "A",
            "plane:front",
            polyline(&[[0.0, 0.0], [0.0, 50.0]]),
        ),
        sketch_on("pf", "B", "plane:top", rect(-5.0, -5.0, 5.0, 5.0)),
    ];
    let r2 = region(&up, "pf");
    let scaled = try_regen(
        &[
            up.clone(),
            vec![feature(
                "sw",
                "sweep",
                "C",
                vec![
                    ("profiles", refs(&[&r2])),
                    ("path", refs(&["sline:pth:l1"])),
                    ("scale", expr("2")),
                ],
            )],
        ]
        .concat(),
    );
    assert_eq!(
        scaled.status["sw"].status, "ok",
        "{:?}",
        scaled.status["sw"].message
    );
    near(
        volume(&scaled),
        50.0 / 3.0 * (100.0 + 400.0 + 200.0),
        1e-2,
        "scaled to 2",
    );
    // Keep profile orientation cannot twist.
    let fixed = sweep(
        &fs,
        vec![
            ("profiles", refs(&[&r])),
            ("twist", expr("90 deg")),
            ("keep_orientation", ParamValue::Bool(true)),
        ],
    );
    assert_eq!(fixed.status["sw"].status, "error");
}

#[test]
fn thin_sweeps_from_a_line_and_from_a_region() {
    // A 10 long line across the path at x = 30: a 2 thick wall swept a quarter turn.
    let fs = arc_path_and(polyline(&[[30.0, -5.0], [30.0, 5.0]]));
    let rg = sweep(
        &fs,
        vec![
            ("thin_curves", refs(&["sline:pf:l1"])),
            ("thin", choice("midplane")),
            ("thickness", expr("2 mm")),
        ],
    );
    assert_eq!(
        rg.status["sw"].status, "ok",
        "{:?}",
        rg.status["sw"].message
    );
    near(volume(&rg), 20.0 * 15.0 * PI, 1e-3, "thin wall from a line");
    // The 4 × 10 bar's 1 mm band inside it (area 40 − 2 × 8 = 24), twisted: a twisted tube.
    let fs = arc_path_and(rect(28.0, -5.0, 32.0, 5.0));
    let r = region(&fs, "pf");
    let rg = sweep(
        &fs,
        vec![
            ("profiles", refs(&[&r])),
            ("thin", choice("one_side")),
            ("thickness", expr("1 mm")),
            ("twist", expr("45 deg")),
        ],
    );
    assert_eq!(
        rg.status["sw"].status, "ok",
        "{:?}",
        rg.status["sw"].message
    );
    near(volume(&rg), 24.0 * 15.0 * PI, 1e-2, "twisted thin tube");
    assert!(rg.bodies[0].shape.is_valid().unwrap());
}

/// Two sketches for a loft: `lower` on Top and `upper` on a plane 30 above it.
fn loft_sections(lower: serde_json::Value, upper: serde_json::Value) -> Vec<Feature> {
    vec![
        sketch_on("s1", "A", "plane:top", lower),
        feature(
            "pl",
            "plane",
            "B",
            vec![
                ("reference", refs(&["plane:top"])),
                ("offset", expr("30 mm")),
            ],
        ),
        sketch_on("s2", "C", "feature:pl", upper),
    ]
}

#[test]
fn thin_loft_is_hollow() {
    // 20 square up to a 10 square, ruled: a square frustum, hollowed 1 mm inside.
    let fs = loft_sections(rect(-10.0, -10.0, 10.0, 10.0), rect(-5.0, -5.0, 5.0, 5.0));
    let r1 = region(&fs, "s1");
    let r2 = region(&fs, "s2");
    let frustum = |a0: f64, a1: f64| 30.0 / 3.0 * (a0 + a1 + (a0 * a1).sqrt());
    let mut all = fs.clone();
    all.push(feature(
        "lf",
        "loft",
        "D",
        vec![
            ("profiles", refs(&[&r1, &r2])),
            ("ruled", ParamValue::Bool(true)),
            ("thin", choice("one_side")),
            ("thickness", expr("1 mm")),
        ],
    ));
    let rg = regen(&all);
    near(
        volume(&rg),
        frustum(400.0, 100.0) - frustum(324.0, 64.0),
        1e-3,
        "hollow frustum",
    );
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    // Thin off: the full frustum, as before.
    all.pop();
    all.push(feature(
        "lf",
        "loft",
        "D",
        vec![
            ("profiles", refs(&[&r1, &r2])),
            ("ruled", ParamValue::Bool(true)),
        ],
    ));
    near(
        volume(&regen(&all)),
        frustum(400.0, 100.0),
        1e-3,
        "full frustum",
    );
    // Two open lines lofted into a 2 mm plate.
    let fs = loft_sections(
        polyline(&[[-10.0, 0.0], [10.0, 0.0]]),
        polyline(&[[-10.0, 0.0], [10.0, 0.0]]),
    );
    let mut all = fs;
    all.push(feature(
        "lf",
        "loft",
        "D",
        vec![
            ("thin_curves", refs(&["sline:s1:l1", "sline:s2:l1"])),
            ("ruled", ParamValue::Bool(true)),
            ("thin", choice("midplane")),
            ("thickness", expr("2 mm")),
        ],
    ));
    near(
        volume(&regen(&all)),
        20.0 * 2.0 * 30.0,
        1e-3,
        "plate from two lines",
    );
}
