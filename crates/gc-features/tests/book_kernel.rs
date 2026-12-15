//! Kernel cases from the book exercises (survey 2026-11-30): parts a person drew
//! through the app that came out wrong, rebuilt here headlessly on OCCT.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{edge_names, regenerate, to_json, Regen};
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

fn bbox(rg: &Regen) -> ([f64; 3], [f64; 3]) {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for b in &rg.bodies {
        let bb = b.shape.bounding_box().unwrap().unwrap();
        for i in 0..3 {
            lo[i] = lo[i].min(bb.min[i]);
            hi[i] = hi[i].max(bb.max[i]);
        }
    }
    (lo, hi)
}

fn close(a: f64, b: f64, rel: f64, what: &str) {
    assert!(
        (a - b).abs() <= rel * b.abs().max(1.0),
        "{what}: {a} vs {b}"
    );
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
const RECT: &str = "l1+l2+l3+l4";

fn circles(cs: &[(&str, f64, f64, f64)]) -> serde_json::Value {
    let points: Vec<_> = cs
        .iter()
        .map(|(id, x, y, _)| json!({"id": format!("{id}c"), "x": x, "y": y}))
        .collect();
    let entities: Vec<_> = cs
        .iter()
        .map(|(id, _, _, r)| json!({"type":"circle","id":id,"center":format!("{id}c"),"r":r}))
        .collect();
    json!({"points": points, "entities": entities, "constraints": []})
}

/// The id of the sketch region whose area is `area` (within 0.1%).
fn region_by_area(fs: &[Feature], sk: &str, area: f64) -> String {
    let rg = regen(fs);
    let s = &rg.sketches[sk];
    let r = s
        .regions
        .iter()
        .find(|r| (r.area - area).abs() < 1e-3 * area)
        .unwrap_or_else(|| {
            panic!(
                "no region of {area} in {sk}: {:?}",
                s.regions
                    .iter()
                    .map(|r| (&r.id, r.area))
                    .collect::<Vec<_>>()
            )
        });
    format!("region:{sk}:{}", r.id)
}

fn extrude(id: &str, order: &str, profile: &str, op: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[profile])),
            ("operation", choice(op)),
            ("depth", expr(depth)),
            ("flip_rule", ParamValue::Json(2.into())),
            ("draft_rule", ParamValue::Json(2.into())),
        ],
    )
}

// ------------------------------------------------------------------ 3D-33 auger (3d-c-03)

/// Shaft Ø2.8 (with a cone tip) revolved about Z, helix r 5 pitch 26/3 × 3
/// turns, and a 0.8 × 7.6 blade on `plane`, radial from the axis. A helix about Z
/// starts on +Y (Right); a blade on Front is a quarter turn away from the start.
fn auger(op: &str, plane: &str) -> Vec<Feature> {
    let shaft = json!({
        "points": [
            {"id":"a","x":0,"y":42.6},{"id":"b","x":0,"y":0},
            {"id":"c","x":1.4,"y":0},{"id":"d","x":1.4,"y":37}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    vec![
        sketch("s1", "A", "plane:front", shaft),
        feature(
            "rev",
            "revolve",
            "B",
            vec![
                ("profiles", refs(&["region:s1:l1+l2+l3+l4"])),
                ("axis", refs(&["axis:z"])),
                ("angle", expr("360 deg")),
                ("operation", choice("new")),
            ],
        ),
        feature(
            "hx",
            "helix",
            "C",
            vec![
                ("axis", refs(&["axis:z"])),
                ("radius", expr("5 mm")),
                ("pitch", expr("26 mm / 3")),
                ("turns", expr("3")),
            ],
        ),
        sketch("s2", "D", plane, rect(1.2, -0.4, 8.8, 0.4)),
        feature(
            "sw",
            "sweep",
            "E",
            vec![
                ("profiles", refs(&[&format!("region:s2:{RECT}")])),
                ("path", refs(&["curve:hx"])),
                ("operation", choice(op)),
            ],
        ),
    ]
}

/// What the script's oracle expects: a screw motion keeps the blade's area.
fn auger_volume() -> f64 {
    let blade = 3.0 * 2.0 * PI * 5.0 * (7.6 * 0.8);
    let shaft = PI * 1.96 * 37.0 + PI * 1.96 * 5.6 / 3.0;
    // The blade's inner 0.2 mm (r 1.2..1.4) lies in the shaft.
    let overlap = 3.0 * 2.0 * PI * 1.3 * 0.16;
    blade + shaft - overlap
}

#[test]
fn auger_blade_swept_along_a_helix_is_added_to_the_shaft() {
    for plane in ["plane:right", "plane:front"] {
        let rg = regen(&auger("add", plane));
        ok(&rg);
        assert_eq!(rg.bodies.len(), 1);
        close(volume(&rg), auger_volume(), 0.01, "auger volume");
        let (lo, hi) = bbox(&rg);
        close(hi[0] - lo[0], 17.6, 0.01, "auger width");
        if plane == "plane:right" {
            // From the helix start: the blade begins at the shaft's back end.
            assert!(hi[2] <= 42.6 + 1e-6 && lo[2] > -0.5, "{lo:?} {hi:?}");
        }
    }
}

#[test]
fn a_blade_swept_along_a_helix_as_a_new_part_has_the_blade_volume() {
    let rg = regen(&auger("new", "plane:front"));
    ok(&rg);
    assert_eq!(rg.bodies.len(), 2);
    let blade = rg.bodies[1].shape.volume().unwrap();
    close(blade, 3.0 * 2.0 * PI * 5.0 * (7.6 * 0.8), 0.01, "blade");
}

// ------------------------------------------------------------------ 3D-15 elbow (3d-b-03)

/// A Ø40/Ø26 ring on Right at z 58, and a path on Front: line (0,58)→(53,58),
/// R35 arc about (53,23) to (88,23), line down to (88,0).
fn elbow(path_order: &[&str]) -> Vec<Feature> {
    let ring = sketch(
        "ring",
        "A",
        "plane:right",
        circles(&[("c1", 0.0, 58.0, 20.0), ("c2", 0.0, 58.0, 13.0)]),
    );
    let path = sketch(
        "path",
        "B",
        "plane:front",
        json!({
            "points": [
                {"id":"a","x":0,"y":58},{"id":"b","x":53,"y":58},{"id":"m","x":53,"y":23},
                {"id":"c","x":88,"y":23},{"id":"d","x":88,"y":0}
            ],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},
                {"type":"arc","id":"ar","center":"m","start":"c","end":"b"},
                {"type":"line","id":"l2","p1":"c","p2":"d"}
            ],
            "constraints": []
        }),
    );
    let profile = region_by_area(std::slice::from_ref(&ring), "ring", PI * (400.0 - 169.0));
    let path_refs: Vec<String> = path_order
        .iter()
        .map(|e| format!("sline:path:{e}"))
        .collect();
    let path_refs: Vec<&str> = path_refs.iter().map(String::as_str).collect();
    vec![
        ring,
        path,
        feature(
            "sw",
            "sweep",
            "C",
            vec![
                ("profiles", refs(&[&profile])),
                ("path", refs(&path_refs)),
                ("operation", choice("new")),
            ],
        ),
    ]
}

#[test]
fn elbow_sweep_turns_the_ring_along_line_arc_line_in_any_pick_order() {
    let length = 53.0 + 35.0 * PI / 2.0 + 23.0;
    let want = PI * (400.0 - 169.0) * length;
    for order in [
        ["l1", "ar", "l2"],
        ["l1", "l2", "ar"],
        ["l2", "ar", "l1"],
        ["ar", "l2", "l1"],
    ] {
        let rg = regen(&elbow(&order));
        ok(&rg);
        assert_eq!(rg.bodies.len(), 1, "{order:?}");
        close(volume(&rg), want, 0.005, &format!("elbow {order:?}"));
        let (lo, hi) = bbox(&rg);
        // Starts on Right (x 0), ends on Top (z 0); the ring's outside reaches 20 past the path.
        close(lo[0], 0.0, 1e-3, "x min");
        close(hi[0], 108.0, 1e-3, "x max");
        close(lo[2], 0.0, 1e-3, "z min");
        close(hi[2], 78.0, 1e-3, "z max");
    }
}

#[test]
fn a_path_with_a_gap_is_an_error_not_a_silent_partial_sweep() {
    let mut fs = elbow(&["l1", "l2"]);
    fs.truncate(3);
    let rg = regen(&fs);
    let st = &rg.status["sw"];
    assert_eq!(st.status, "error", "{st:?}");
}

// ------------------------------------------------------------------ 3D-27 stand (3d-c-02)

/// A Ø40 × 10 hub, an arm added beside it, a Ø6 hole cut through the arm,
/// then a ×3 circular pattern of [hole, arm] (picked in that order).
fn stand(targets: &[&str]) -> Vec<Feature> {
    let mut hole = extrude("hole", "F", "region:sh:h", "remove", "10 mm");
    hole.params.insert("end".into(), choice("through_all"));
    vec![
        sketch("sk", "A", "plane:top", circles(&[("c", 0.0, 0.0, 20.0)])),
        extrude("hub", "B", "region:sk:c", "new", "10 mm"),
        sketch("sa", "C", "plane:top", rect(15.0, -5.0, 60.0, 5.0)),
        extrude("arm", "D", &format!("region:sa:{RECT}"), "add", "10 mm"),
        sketch("sh", "E", "plane:top", circles(&[("h", 50.0, 0.0, 3.0)])),
        hole,
        feature(
            "cp",
            "circular_pattern",
            "G",
            vec![
                ("targets", refs(targets)),
                ("axis", refs(&["axis:z"])),
                ("count", expr("3")),
                ("angle", expr("360 deg")),
            ],
        ),
    ]
}

#[test]
fn a_pattern_of_an_add_and_a_cut_gives_copies_with_their_holes() {
    let rg0 = regen(&stand(&["feature:arm", "feature:hole"])[..6]);
    ok(&rg0);
    let one_arm = volume(&rg0) - PI * 400.0 * 10.0;
    for targets in [
        ["feature:arm", "feature:hole"],
        ["feature:hole", "feature:arm"],
    ] {
        let rg = regen(&stand(&targets));
        ok(&rg);
        let want = PI * 400.0 * 10.0 + 3.0 * one_arm;
        close(volume(&rg), want, 1e-4, &format!("{targets:?}"));
        // Three Ø6 holes: their walls are faces of radius 3.
        let holes = rg.bodies[0]
            .shape
            .faces()
            .unwrap()
            .iter()
            .filter(|f| f.radius.is_some_and(|r| (r - 3.0).abs() < 1e-6))
            .count();
        assert_eq!(holes, 3, "{targets:?}");
    }
}

// ------------------------------------------------------------------ 3D-34 drafted cut (3d-c-06)

#[test]
fn a_positive_draft_narrows_the_extrude_in_either_direction() {
    let frustum = |flip: bool| {
        let mut ex = extrude("ex", "B", &format!("region:sk:{RECT}"), "new", "10 mm");
        ex.params.insert("draft".into(), expr("10 deg"));
        ex.params.insert("flip".into(), ParamValue::Bool(flip));
        let rg = regen(&[
            sketch("sk", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
            ex,
        ]);
        ok(&rg);
        let (lo, hi) = bbox(&rg);
        (volume(&rg), lo, hi)
    };
    // Each side moves in by 10·tan 10° over the 10 mm.
    let d = 10.0 * 10f64.to_radians().tan();
    let (a0, a1) = (40.0f64, 40.0 - 2.0 * d);
    let want = 10.0 / 3.0 * (a0 * a0 + a1 * a1 + a0 * a1);
    let (v, lo, hi) = frustum(false);
    close(v, want, 1e-6, "along the normal");
    assert!(lo[2].abs() < 1e-6 && (hi[2] - 10.0).abs() < 1e-6);
    let (v, lo, hi) = frustum(true);
    close(v, want, 1e-6, "opposite direction");
    assert!((lo[2] + 10.0).abs() < 1e-6 && hi[2].abs() < 1e-6);
    // The wide end stays on the sketch plane.
    assert!((hi[0] - 20.0).abs() < 1e-6 && (lo[0] + 20.0).abs() < 1e-6);
}

#[test]
fn a_drafted_remove_with_opposite_direction_narrows_into_the_part() {
    // A 2-deep 45° cut from the top face of a 40×40×10 block, as a 2×2 chamfer-like
    // pocket: the sketch is on a plane at z 10, cutting down (Opposite direction).
    let block = |extra: Vec<Feature>| {
        let mut fs = vec![
            sketch("sk", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
            extrude("ex", "B", &format!("region:sk:{RECT}"), "new", "10 mm"),
            feature(
                "pl",
                "plane",
                "C",
                vec![
                    ("reference", refs(&["plane:top"])),
                    ("offset", expr("10 mm")),
                ],
            ),
            sketch("sc", "D", "feature:pl", rect(-10.0, -10.0, 10.0, 10.0)),
        ];
        fs.extend(extra);
        regen(&fs)
    };
    let before = volume(&block(vec![]));
    let mut cut = extrude("cut", "E", &format!("region:sc:{RECT}"), "remove", "2 mm");
    cut.params.insert("draft".into(), expr("45 deg"));
    cut.params.insert("flip".into(), ParamValue::Bool(true));
    let rg = block(vec![cut]);
    ok(&rg);
    // A pocket 20×20 at the top narrowing to 16×16 at 2 deep.
    let want = 2.0 / 3.0 * (400.0 + 256.0 + 320.0);
    close(before - volume(&rg), want, 1e-6, "removed");
}

#[test]
fn a_sweep_that_comes_out_wrong_is_an_error_never_an_empty_part() {
    // Keep orientation slides the off-start blade along the helix without turning it: a
    // self-crossing shape. Whatever the kernel makes of it, the shaft is never lost silently.
    let mut fs = auger("add", "plane:front");
    fs.last_mut()
        .unwrap()
        .params
        .insert("keep_orientation".into(), ParamValue::Bool(true));
    let rg = regen(&fs);
    let shaft = PI * 1.96 * 37.0 + PI * 1.96 * 5.6 / 3.0;
    if rg.status["sw"].status == "ok" {
        assert!(volume(&rg) > shaft, "{}", volume(&rg));
    }
}

// ------------------------------------------------------------------ 3D-39 revolve (3d-d-01)

/// A Ø50 disc on Top extruded 10, and a rectangle x 30..40, z 0..20 on Front.
fn flanged(profiles: &[&str]) -> Vec<Feature> {
    vec![
        sketch("s1", "A", "plane:top", circles(&[("c", 0.0, 0.0, 25.0)])),
        extrude("ex", "B", "region:s1:c", "new", "10 mm"),
        sketch("s2", "C", "plane:front", rect(30.0, 0.0, 40.0, 20.0)),
        feature(
            "rv",
            "revolve",
            "D",
            vec![
                ("profiles", refs(profiles)),
                ("axis", refs(&["axis:z"])),
                ("angle", expr("360 deg")),
                ("operation", choice("add")),
            ],
        ),
    ]
}

#[test]
fn a_region_off_the_axis_plane_is_refused_before_the_kernel_spins() {
    let t0 = std::time::Instant::now();
    let rg = regen(&flanged(&["region:s1:c", &format!("region:s2:{RECT}")]));
    let st = &rg.status["rv"];
    assert_eq!(st.status, "error", "{st:?}");
    let msg = st.message.as_deref().unwrap_or_default();
    assert!(
        msg.contains("s1") && msg.contains("plane through the axis"),
        "{msg}"
    );
    assert!(t0.elapsed().as_secs() < 20);
    // The right profile alone revolves: a ring r 30..40, 20 high.
    let rg = regen(&flanged(&[&format!("region:s2:{RECT}")]));
    ok(&rg);
    close(
        volume(&rg),
        PI * 625.0 * 10.0 + PI * (1600.0 - 900.0) * 20.0,
        1e-6,
        "flange",
    );
}

#[test]
fn a_profile_across_the_axis_is_refused() {
    let mut fs = flanged(&["region:s3:l1+l2+l3+l4"]);
    fs.push(sketch(
        "s3",
        "CC",
        "plane:front",
        rect(-10.0, 0.0, 10.0, 5.0),
    ));
    let rg = regen(&fs);
    let st = &rg.status["rv"];
    assert_eq!(st.status, "error", "{st:?}");
    assert!(st
        .message
        .as_deref()
        .unwrap_or_default()
        .contains("crosses the axis"));
}

// ------------------------------------------------------------------ 3D-49 floor fill (3d-d-15)

/// A 40×40 tube 20 high with a 30×30 bore (a mug wall), a 34×34×3 floor added from Top
/// (its bottom on the wall's bottom), then a Ø32 recess 1.5 deep cut up from below,
/// across the bore's outline.
fn floor_fill(recess: bool) -> Vec<Feature> {
    let mut fs = vec![
        sketch("s1", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
        extrude("ex", "B", &format!("region:s1:{RECT}"), "new", "20 mm"),
        sketch("s0", "B1", "plane:top", rect(-15.0, -15.0, 15.0, 15.0)),
        extrude(
            "bore",
            "B2",
            &format!("region:s0:{RECT}"),
            "remove",
            "20 mm",
        ),
        sketch("s2", "C", "plane:top", rect(-17.0, -17.0, 17.0, 17.0)),
        extrude("fill", "D", &format!("region:s2:{RECT}"), "add", "3 mm"),
    ];
    if recess {
        fs.push(sketch(
            "s3",
            "E",
            "plane:top",
            circles(&[("c", 0.0, 0.0, 16.0)]),
        ));
        fs.push(extrude("rc", "F", "region:s3:c", "remove", "1.5 mm"));
    }
    fs
}

#[test]
fn a_coplanar_add_leaves_one_bottom_face_and_a_whole_recess_edge() {
    let rg = regen(&floor_fill(false));
    ok(&rg);
    close(volume(&rg), 700.0 * 20.0 + 900.0 * 3.0, 1e-6, "filled");
    let bottoms = rg.bodies[0]
        .shape
        .faces()
        .unwrap()
        .iter()
        .filter(|f| f.centroid[2].abs() < 1e-6)
        .count();
    assert_eq!(bottoms, 1, "the bottom is one face");
    let rg = regen(&floor_fill(true));
    ok(&rg);
    close(
        volume(&rg),
        700.0 * 20.0 + 900.0 * 3.0 - PI * 256.0 * 1.5,
        1e-6,
        "recessed",
    );
    // The recess rim: every edge on the Ø32 circle at z 0, counted.
    let rim = rg.bodies[0]
        .shape
        .edges()
        .unwrap()
        .iter()
        .filter(|e| {
            e.circle
                .as_ref()
                .is_some_and(|c| (c.radius - 16.0).abs() < 1e-6 && c.center[2].abs() < 1e-6)
        })
        .count();
    assert!(rim <= 2, "the recess rim comes in {rim} pieces");
}

// ------------------------------------------------------------------ 3D-35 arch (3d-c-16)

/// An R40 arch on Front, 4×12 at the feet (on Top) and 6 thick × 20 wide at the crown
/// (on Right), lofted along the arch.
fn arch(path: bool) -> Vec<Feature> {
    let mut loft = vec![
        (
            "profiles",
            refs(&[
                &format!("region:e1:{RECT}"),
                &format!("region:mid:{RECT}"),
                &format!("region:e2:{RECT}"),
            ]),
        ),
        ("operation", choice("new")),
    ];
    if path {
        loft.push(("path", refs(&["sline:pa:ar"])));
    }
    vec![
        sketch(
            "pa",
            "A",
            "plane:front",
            json!({
                "points": [{"id":"o","x":0,"y":0},{"id":"s","x":40,"y":0},{"id":"e","x":-40,"y":0}],
                "entities": [{"type":"arc","id":"ar","center":"o","start":"s","end":"e"}],
                "constraints": []
            }),
        ),
        sketch("e1", "B", "plane:top", rect(-42.0, -6.0, -38.0, 6.0)),
        sketch("mid", "C", "plane:right", rect(-10.0, 37.0, 10.0, 43.0)),
        sketch("e2", "D", "plane:top", rect(38.0, -6.0, 42.0, 6.0)),
        feature("lf", "loft", "E", loft),
    ]
}

#[test]
fn a_loft_along_a_path_follows_the_arch() {
    let rg = regen(&arch(true));
    ok(&rg);
    let len = PI * 40.0;
    let v = volume(&rg);
    assert!(v > 48.0 * len && v < 120.0 * len, "{v}");
    let (lo, hi) = bbox(&rg);
    assert!(
        (lo[0] + 42.0).abs() < 0.5 && (hi[0] - 42.0).abs() < 0.5,
        "{lo:?} {hi:?}"
    );
    assert!(
        lo[2].abs() < 0.5 && (hi[2] - 43.0).abs() < 0.5,
        "{lo:?} {hi:?}"
    );
    assert!((hi[1] - 10.0).abs() < 0.5, "{lo:?} {hi:?}");
    // Without the path the three sections are joined straight through the arch's inside.
    let free = regen(&arch(false));
    if free.status["lf"].status == "ok" {
        let (_, hi) = bbox(&free);
        assert!(hi[2] <= 43.5);
        assert!((volume(&free) - v).abs() > 1.0);
    }
}

// ------------------------------------------------------------------ 3D-16 turned plane (3d-b minor)

#[test]
fn a_turned_plane_sits_its_offset_away_along_its_own_normal() {
    let rg = regen(&[feature(
        "pl",
        "plane",
        "A",
        vec![
            ("reference", refs(&["plane:right"])),
            ("offset", expr("47 mm")),
            ("angle", expr("45 deg")),
            ("plane_rule", ParamValue::Json(2.into())),
        ],
    )]);
    ok(&rg);
    let f = &rg.planes["pl"];
    let along: f64 = (0..3).map(|i| f.origin[i] * f.n[i]).sum();
    close(along, 47.0, 1e-9, "distance along the turned normal");
    // Turned 45° about Right's x (world Y): the normal leans from +X towards ∓Z.
    close(f.n[0], 0.5f64.sqrt(), 1e-9, "n.x");
    assert!(f.n[1].abs() < 1e-12);
}

// ------------------------------------------------------------------ saved documents keep their geometry

#[test]
fn an_extrude_saved_without_draft_rule_keeps_the_old_taper() {
    let frustum = |stamp: Option<i64>| {
        let mut ex = extrude("ex", "B", &format!("region:sk:{RECT}"), "new", "10 mm");
        ex.params.insert("draft".into(), expr("10 deg"));
        ex.params.insert("flip".into(), ParamValue::Bool(true));
        match stamp {
            Some(n) => ex
                .params
                .insert("draft_rule".into(), ParamValue::Json(n.into())),
            None => ex.params.remove("draft_rule"),
        };
        let rg = regen(&[
            sketch("sk", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
            ex,
        ]);
        ok(&rg);
        volume(&rg)
    };
    let d = 10.0 * 10f64.to_radians().tan();
    let v = |a1: f64| 10.0 / 3.0 * (1600.0 + a1 * a1 + 40.0 * a1);
    close(
        frustum(Some(2)),
        v(40.0 - 2.0 * d),
        1e-6,
        "draft_rule 2 narrows",
    );
    // Saved before the stamp (or stamped 1): it widened, and still gives exactly what the
    // code before draft_rule gave.
    let old = 17_443.174_478_491_972;
    close(frustum(None), old, 1e-9, "no stamp widens");
    close(frustum(Some(1)), old, 1e-9, "rule 1 widens");
    assert!(old > 16_000.0 && v(40.0 + 2.0 * d) > old);
    // The catalogue stamps new extrudes.
    let def = gc_core::features::find("extrude").unwrap();
    let stamp = def.params.iter().find(|p| p.key == "draft_rule").unwrap();
    assert_eq!(stamp.default, ParamValue::Json(2.into()));
}

#[test]
fn a_plane_saved_without_plane_rule_keeps_the_old_offset() {
    let plane = |stamp: Option<i64>| {
        let mut params = vec![
            ("reference", refs(&["plane:right"])),
            ("offset", expr("47 mm")),
            ("angle", expr("45 deg")),
        ];
        if let Some(n) = stamp {
            params.push(("plane_rule", ParamValue::Json(n.into())));
        }
        let rg = regen(&[feature("pl", "plane", "A", params)]);
        ok(&rg);
        let f = rg.planes["pl"];
        (f.origin, (0..3).map(|i| f.origin[i] * f.n[i]).sum::<f64>())
    };
    let (_, along) = plane(Some(2));
    close(along, 47.0, 1e-9, "plane_rule 2");
    let (o, along) = plane(None);
    close(along, 47.0 * 0.5f64.sqrt(), 1e-9, "no stamp: d cos(angle)");
    assert!(
        (o[0] - 47.0).abs() < 1e-9 && o[1].abs() < 1e-12 && o[2].abs() < 1e-12,
        "{o:?}"
    );
    let def = gc_core::features::find("plane").unwrap();
    let stamp = def.params.iter().find(|p| p.key == "plane_rule").unwrap();
    assert_eq!(stamp.default, ParamValue::Json(2.into()));
}

#[test]
fn a_fillet_on_a_face_or_edge_that_merged_away_still_rebuilds() {
    // A document saved before adds merged their faces named the pieces of the split
    // bottom. Those names are aliases now: a fillet on one (by face, and by an edge
    // named with it) must find the merged face.
    let fs = floor_fill(false);
    let rg = regen(&fs);
    ok(&rg);
    let j = to_json(&rg, 0.0);
    let aliases = j["r6"]["aliases"].as_object().expect("aliases").clone();
    let body = &rg.bodies[0];
    let faces = body.shape.faces().unwrap();
    let bottom = faces
        .iter()
        .position(|f| f.centroid[2].abs() < 1e-6)
        .expect("a bottom face");
    let merged = &body.faces[bottom];
    let (old, _) = aliases
        .iter()
        .find(|(_, v)| v.as_str() == Some(merged.as_str()))
        .unwrap_or_else(|| panic!("a piece merged into {merged}: {aliases:?}"));
    // The bottom's outer edge at x = 20, named as the old document had it: with the piece.
    let edges = body.shape.edges().unwrap();
    let names = edge_names(body);
    let k = edges
        .iter()
        .position(|e| (e.mid[0] - 20.0).abs() < 1e-6 && e.mid[2].abs() < 1e-6)
        .expect("the bottom edge at x 20");
    assert!(names[k].split('|').any(|p| p == merged), "{}", names[k]);
    let mut parts: Vec<String> = names[k]
        .split('|')
        .map(|p| {
            if p == merged {
                old.clone()
            } else {
                p.to_string()
            }
        })
        .collect();
    parts.sort();
    let old_edge = parts.join("|");
    for target in [format!("edge:{old_edge}"), format!("face:{old}")] {
        let mut with = fs.clone();
        with.push(feature(
            "fl",
            "fillet",
            "Z",
            vec![("edges", refs(&[&target])), ("radius", expr("1 mm"))],
        ));
        let rg = regen(&with);
        ok(&rg);
        assert!(
            volume(&rg) < 700.0 * 20.0 + 900.0 * 3.0,
            "{target} rounded nothing"
        );
    }
}

// ------------------------------------------------------------------ phase 3 kernel (fix/book-kernel2)

/// One piece of a closed sketch chain: a line to a point, or an arc about `c` to a
/// point (the short way round, or counter-clockwise when `ccw` says so).
enum Step {
    L([f64; 2]),
    A([f64; 2], [f64; 2], Option<bool>),
}

/// A closed chain from `start` through `steps`; the last step ends back at `start`.
fn chain(start: [f64; 2], steps: &[Step]) -> serde_json::Value {
    let mut points = vec![json!({"id":"p0","x":start[0],"y":start[1]})];
    let mut entities = vec![];
    let mut prev = start;
    for (i, s) in steps.iter().enumerate() {
        let last = i + 1 == steps.len();
        let (a, b) = (
            format!("p{i}"),
            if last {
                "p0".to_string()
            } else {
                format!("p{}", i + 1)
            },
        );
        let to = match s {
            Step::L(p) | Step::A(_, p, _) => *p,
        };
        if !last {
            points.push(json!({"id":b,"x":to[0],"y":to[1]}));
        }
        match s {
            Step::L(_) => entities.push(json!({"type":"line","id":format!("e{i}"),"p1":a,"p2":b})),
            Step::A(c, _, ccw) => {
                let cross = (prev[0] - c[0]) * (to[1] - c[1]) - (prev[1] - c[1]) * (to[0] - c[0]);
                let ccw = ccw.unwrap_or(cross > 0.0);
                points.push(json!({"id":format!("c{i}"),"x":c[0],"y":c[1]}));
                let (s0, s1) = if ccw { (a, b) } else { (b, a) };
                entities.push(json!({"type":"arc","id":format!("e{i}"),"center":format!("c{i}"),"start":s0,"end":s1}));
            }
        }
        prev = to;
    }
    json!({"points": points, "entities": entities, "constraints": []})
}

/// The id of the only region of `sk` (or the one with `holes` holes).
fn region_with_holes(fs: &[Feature], sk: &str, holes: usize) -> String {
    let rg = regen(fs);
    let rs: Vec<_> = rg.sketches[sk]
        .regions
        .iter()
        .filter(|r| r.holes.len() == holes)
        .collect();
    assert_eq!(
        rs.len(),
        1,
        "{sk}: {:?}",
        rg.sketches[sk]
            .regions
            .iter()
            .map(|r| (&r.id, r.holes.len()))
            .collect::<Vec<_>>()
    );
    format!("region:{sk}:{}", rs[0].id)
}

fn revolve(id: &str, order: &str, profile: &str, axis: &str, op: &str) -> Feature {
    feature(
        id,
        "revolve",
        order,
        vec![
            ("profiles", refs(&[profile])),
            ("axis", refs(&[axis])),
            ("angle", expr("360 deg")),
            ("operation", choice(op)),
        ],
    )
}

/// The ref of the face of the last body whose centroid is within 1e-3 of `p`.
fn face_at(rg: &Regen, p: [f64; 3]) -> String {
    let b = rg.bodies.last().unwrap();
    let fs = b.shape.faces().unwrap();
    let i = fs
        .iter()
        .position(|f| (0..3).all(|k| (f.centroid[k] - p[k]).abs() < 1e-3))
        .unwrap_or_else(|| {
            panic!(
                "no face at {p:?}: {:?}",
                fs.iter().map(|f| f.centroid).collect::<Vec<_>>()
            )
        });
    format!("face:{}", b.faces[i])
}

/// Refs of the edges of the last body whose midpoint passes `keep`.
fn edges_at(rg: &Regen, keep: impl Fn([f64; 3]) -> bool) -> Vec<String> {
    let b = rg.bodies.last().unwrap();
    let names = edge_names(b);
    b.shape
        .edges()
        .unwrap()
        .iter()
        .enumerate()
        .filter(|(_, e)| keep(e.mid))
        .map(|(i, _)| format!("edge:{}", names[i]))
        .collect()
}

/// No feature failed (warnings, such as a cut that also had material behind it, pass).
fn no_errors(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_ne!(s.status, "error", "{k}: {s:?}");
    }
}

fn err_of(rg: &Regen, id: &str) -> String {
    let st = &rg.status[id];
    format!(
        "{} {}",
        st.status,
        st.message.as_deref().unwrap_or_default()
    )
}

// ---- 3D-24 vase: Shell 4.4 of a revolved profile with the flat top removed

/// The vase's right half on Front (r across, z up): the points from the e2e script
/// (3d-24.v2.mjs, its vase.json), revolved about Z.
fn vase() -> Vec<Feature> {
    let tf = [36.25761048184464, 10.0];
    let tf2 = [27.883185398388108, 22.296817332151456];
    let tb = [60.68278938132407, 69.4887443552634];
    let tc1 = [57.282918773292025, 95.64637126224186];
    let tc4 = [21.937810920030984, 113.71522155331861];
    let c2 = [144.00854655565186, -23.41904967368209];
    let c3 = [36.25761048184464, 19.0];
    use Step::*;
    let steps = [
        L([39.3, 0.0]),
        A([39.3, 5.0], [39.3, 10.0], Some(true)),
        L(tf),
        A(c3, tf2, None),
        A(c2, tb, None),
        A([50.0, 81.4], tc1, None),
        L(tc4),
        A([27.4, 124.4], [15.4, 124.4], None),
        L([15.4, 138.0]),
        A([27.4, 138.0], [27.4, 150.0], None),
        L([30.0, 150.0]),
        A([30.0, 155.0], [30.0, 160.0], Some(true)),
        L([0.0, 160.0]),
        L([0.0, 0.0]),
    ];
    let g = chain([0.0, 0.0], &steps);
    let s = sketch("s1", "A", "plane:front", g);
    let prof = region_with_holes(std::slice::from_ref(&s), "s1", 0);
    vec![s, revolve("rv", "B", &prof, "axis:z", "new")]
}

/// The rim's R5 full round meets the flat top tangentially, so the opening runs along a
/// tangent edge: OCCT's join offset fails there at any thickness ("an unknown error").
#[test]
fn a_revolved_vase_shells_open_at_its_flat_top() {
    let fs = vase();
    let rg = regen(&fs);
    ok(&rg);
    assert_eq!(rg.bodies.len(), 1);
    // OpenSCAD rotate_extrude of the same profile ($fn 512): 859,571.70, under-reading ~22.
    let solid = volume(&rg);
    close(solid, 859_603.0, 1e-4, "vase solid");
    let top = face_at(&rg, [0.0, 0.0, 160.0]);
    for (t, cavity) in [(4.4, 608_176.0), (1.0, 0.0)] {
        let mut with = fs.clone();
        with.push(feature(
            "sh",
            "shell",
            "C",
            vec![
                ("faces", refs(&[&top])),
                ("thickness", expr(&format!("{t} mm"))),
            ],
        ));
        let rs = regen(&with);
        assert_eq!(
            rs.status["sh"].status,
            "ok",
            "shell {t}: {}",
            err_of(&rs, "sh")
        );
        let b = &rs.bodies[0].shape;
        assert_eq!(
            b.count(gc_occt::TopoKind::Shell),
            1,
            "shell {t}: a closed cavity"
        );
        if cavity > 0.0 {
            // The cavity is the section offset 4.4 inwards (OpenSCAD offset(r=-4.4) of the
            // section, revolved: 608,176 closed), opened by the r 30 cap 4.4 deep.
            let want = solid - cavity - PI * 900.0 * t;
            close(volume(&rs), want, 2e-3, "shelled vase");
        }
        // The opening's wall: a cylinder r 30 from the inner offset up to the rim.
        let opening = b.faces().unwrap().iter().any(|f| {
            f.radius.is_some_and(|r| (r - 30.0).abs() < 1e-6)
                && f.surface == gc_occt::SurfaceType::Cylinder
                && (f.bbox.max[2] - 160.0).abs() < 1e-6
                && (f.bbox.min[2] - (160.0 - t)).abs() < 1e-3
        });
        assert!(
            opening,
            "shell {t}: no r 30 opening wall: {:?}",
            b.faces()
                .unwrap()
                .iter()
                .map(|f| (f.surface, f.radius, f.bbox.min[2], f.bbox.max[2]))
                .collect::<Vec<_>>()
        );
    }
}

// ---- 3D-46 lever: a Ø30/Ø15 boss added as a ring across the arm's flat end

/// The arm (tangent lines from (0, ±30) to the Ø120 ring at x 160, closed by the ring's far
/// arc as drawn, window inset 10 with an R70 end about the ring centre, R5 window corners),
/// the ring Ø120/Ø100 × 30 and its Ø100 bore, and the
/// boss on Front at the origin, 80 long along Y: `ring` adds it as Ø30 with the Ø15 hole,
/// else solid and then bored.
fn lever(ring: bool) -> Vec<Feature> {
    let ann_or = |fs: &[Feature]| region_with_holes(fs, "s3", 1);
    let (cx, r) = (160.0f64, 60.0f64);
    // Tangent points from (0, ±30) on the ring circle.
    let d = (cx * cx + 30.0f64.powi(2)).sqrt();
    let a = (30.0f64).atan2(-cx) - (r / d).acos();
    let t1 = [cx + r * a.cos(), r * a.sin()];
    let (w1, w2) = ([25.0, 24.676], [102.364, 39.725]);
    let arm = json!({
        "points": [
            {"id":"rc","x":cx,"y":0},{"id":"a","x":0,"y":30},{"id":"b","x":0,"y":-30},
            {"id":"t1","x":t1[0],"y":t1[1]},{"id":"t2","x":t1[0],"y":-t1[1]},
            {"id":"w1","x":w1[0],"y":w1[1]},{"id":"w2","x":w2[0],"y":w2[1]},
            {"id":"w3","x":w1[0],"y":-w1[1]},{"id":"w4","x":w2[0],"y":-w2[1]}
        ],
        "entities": [
            {"type":"arc","id":"ring","center":"rc","start":"t2","end":"t1"},
            {"type":"line","id":"end","p1":"a","p2":"b"},
            {"type":"line","id":"up","p1":"a","p2":"t1"},
            {"type":"line","id":"dn","p1":"b","p2":"t2"},
            {"type":"line","id":"wa","p1":"w2","p2":"w1"},
            {"type":"line","id":"wb","p1":"w1","p2":"w3"},
            {"type":"line","id":"wc","p1":"w3","p2":"w4"},
            {"type":"arc","id":"wr","center":"rc","start":"w2","end":"w4"}
        ],
        "constraints": []
    });
    let s1 = sketch("s1", "A", "plane:top", arm);
    let arm_region = region_with_holes(std::slice::from_ref(&s1), "s1", 1);
    let mut ex1 = extrude("ex1", "B", &arm_region, "new", "20 mm");
    ex1.params.insert("end".into(), choice("symmetric"));
    let mut fs = vec![s1, ex1];
    let rg = regen(&fs);
    let corners = edges_at(&rg, |m| {
        m[2].abs() < 1e-6
            && [w1, w2]
                .iter()
                .any(|w| (m[0] - w[0]).abs() < 1e-3 && (m[1].abs() - w[1]).abs() < 1e-3)
    });
    assert_eq!(corners.len(), 4, "{corners:?}");
    let cr: Vec<&str> = corners.iter().map(String::as_str).collect();
    fs.push(feature(
        "r5",
        "fillet",
        "C",
        vec![("edges", refs(&cr)), ("radius", expr("5 mm"))],
    ));
    fs.push(sketch(
        "s2",
        "D",
        "plane:top",
        circles(&[("o", cx, 0.0, 60.0), ("i", cx, 0.0, 50.0)]),
    ));
    let ann = region_with_holes(&fs, "s2", 1);
    let mut ex2 = extrude("ex2", "E", &ann, "add", "30 mm");
    ex2.params.insert("end".into(), choice("symmetric"));
    let mut ex3 = extrude("ex3", "F", "region:s2:i", "remove", "40 mm");
    ex3.params.insert("end".into(), choice("symmetric"));
    fs.extend([ex2, ex3]);
    fs.push(sketch(
        "s3",
        "G",
        "plane:front",
        circles(&[("bo", 0.0, 0.0, 15.0), ("bi", 0.0, 0.0, 7.5)]),
    ));
    if ring {
        let boss = region_with_holes(&fs, "s3", 1);
        let mut ex4 = extrude("ex4", "H", &boss, "add", "80 mm");
        ex4.params.insert("end".into(), choice("symmetric"));
        fs.push(ex4);
    } else {
        let disc = region_with_holes(&fs, "s3", 0);
        let mut ex4 = extrude("ex4", "H", &ann_or(&fs), "add", "80 mm");
        ex4.params
            .insert("profiles".into(), refs(&[&ann_or(&fs), &disc]));
        ex4.params.insert("end".into(), choice("symmetric"));
        let mut ex5 = extrude("ex5", "I", &disc, "remove", "100 mm");
        ex5.params.insert("end".into(), choice("symmetric"));
        fs.extend([ex4, ex5]);
    }
    fs
}

#[test]
fn a_boss_added_as_a_ring_across_the_arms_end_face() {
    let rg = regen(&lever(false));
    no_errors(&rg);
    // survey/3d-d/oracle/3d-46.scad: 221,931.58.
    let bored = volume(&rg);
    close(bored, 221_931.58, 1e-4, "solid boss then bored");
    let rg = regen(&lever(true));
    assert_eq!(rg.status["ex4"].status, "ok", "{}", err_of(&rg, "ex4"));
    no_errors(&rg);
    assert_eq!(rg.bodies.len(), 1);
    // The ring leaves the arm's end in the bore: half a Ø15 disc, as wide as the arm
    // (60, widening 0.195 per mm along X to the tangent points).
    let k = (58.9 - 30.0) / 148.54;
    let kept = PI * 56.25 / 2.0 * 60.0 + 2.0 * k * (2.0 / 3.0) * 7.5f64.powi(3);
    close(volume(&rg), bored + kept, 1e-4, "ring boss");
}
// ---- 3D-48 cup: R2 on the handle's outer R9 edges

/// The cup (R58 side about (−34, 30.5), R5 foot, revolved, shelled 2.5 open at the rim,
/// R1 on both rim edges when `rim_rounds`) and the loop handle 2 thick × 5 wide added
/// symmetric about Front, its bar's top flush with the rim.
fn cup(rim_rounds: bool) -> Vec<Feature> {
    use Step::*;
    // The R5 foot round: tangent to the bottom and inside the R58 circle.
    let (bc, br, fr) = ([-34.0f64, 30.5f64], 58.0f64, 5.0f64);
    let fx = bc[0] + ((br - fr).powi(2) - (fr - bc[1]).powi(2)).sqrt();
    let k = br / (br - fr);
    let ft = [bc[0] + k * (fx - bc[0]), bc[1] + k * (fr - bc[1])];
    let body = chain(
        [0.0, 0.0],
        &[
            L([fx, 0.0]),
            A([fx, fr], ft, None),
            A(bc, [24.0, 30.5], None),
            L([0.0, 30.5]),
            L([0.0, 0.0]),
        ],
    );
    let s1 = sketch("s1", "A", "plane:front", body);
    let prof = region_with_holes(std::slice::from_ref(&s1), "s1", 0);
    let mut fs = vec![s1, revolve("rv", "B", &prof, "axis:z", "new")];
    let rg = regen(&fs);
    let rim = face_at(&rg, [0.0, 0.0, 30.5]);
    fs.push(feature(
        "sh",
        "shell",
        "C",
        vec![("faces", refs(&[&rim])), ("thickness", expr("2.5 mm"))],
    ));
    let rg = regen(&fs);
    ok(&rg);
    if rim_rounds {
        let rim_edges = edges_at(&rg, |m| (m[2] - 30.5).abs() < 1e-6);
        assert_eq!(rim_edges.len(), 2, "{rim_edges:?}");
        let re: Vec<&str> = rim_edges.iter().map(String::as_str).collect();
        fs.push(feature(
            "r1",
            "fillet",
            "D",
            vec![("edges", refs(&re)), ("radius", expr("1 mm"))],
        ));
    }
    // The handle: bar, R9 about (30, 21.5) turning 153°, a leg 18 down at 207°, 2 across,
    // 18 back, R7 back round to the bar's underside.
    let c = [30.0f64, 21.5f64];
    let u = [(-63f64).to_radians().cos(), (-63f64).to_radians().sin()];
    let t = [207f64.to_radians().cos(), 207f64.to_radians().sin()];
    let at = |r: f64, s: f64| [c[0] + r * u[0] + s * t[0], c[1] + r * u[1] + s * t[1]];
    let handle = chain(
        [22.0, 30.5],
        &[
            L([30.0, 30.5]),
            A(c, at(9.0, 0.0), None),
            L(at(9.0, 18.0)),
            L(at(7.0, 18.0)),
            L(at(7.0, 0.0)),
            A(c, [30.0, 28.5], None),
            L([22.0, 28.5]),
            L([22.0, 30.5]),
        ],
    );
    fs.push(sketch("s2", "E", "plane:front", handle));
    let hp = region_with_holes(&fs, "s2", 0);
    let mut ex = extrude("hd", "F", &hp, "add", "5 mm");
    ex.params.insert("end".into(), choice("symmetric"));
    fs.push(ex);
    fs
}

/// The cup with a fillet of `r` on the handle's outer R9 edges at y = ±2.5.
fn cup_tip(rim_rounds: bool, r: &str) -> (Regen, f64) {
    let fs = cup(rim_rounds);
    let rg = regen(&fs);
    ok(&rg);
    let before = volume(&rg);
    let tips = edges_at(&rg, |m| {
        (m[0] - 38.75).abs() < 0.1 && (m[1].abs() - 2.5).abs() < 1e-6 && (m[2] - 23.6).abs() < 0.1
    });
    assert_eq!(tips.len(), 2, "{tips:?}");
    let e: Vec<&str> = tips.iter().map(String::as_str).collect();
    let mut with = fs;
    with.push(feature(
        "r2",
        "fillet",
        "G",
        vec![("edges", refs(&e)), ("radius", expr(r))],
    ));
    (regen(&with), before)
}

/// The R9 edges' blends run on along the tangent bar and leg edges. R2 is the handle's
/// whole 2 mm thickness (the blend would reach the R7 edge), so it is refused for real;
/// just under it works on both sides (here without the rim's R1 rounds).
#[test]
fn the_cups_handle_tip_rounds_up_to_its_thickness() {
    let (rg, before) = cup_tip(false, "1.9 mm");
    assert_eq!(rg.status["r2"].status, "ok", "{}", err_of(&rg, "r2"));
    // r²(1 − π/4) along both chains (bar 6 + R9 arc 24 + leg 18 into the wall).
    let removed = before - volume(&rg);
    assert!((60.0..80.0).contains(&removed), "{removed}");
    let (rg, _) = cup_tip(false, "2 mm");
    assert_eq!(rg.status["r2"].status, "error");
}

/// Open (3D-48 as drawn): with the rim's R1 rounds, the bar's top edge (flush with the
/// rim) ends at a vertex on the outer rim round, which is tangent to the merged top face;
/// the blend on one side ("the blended body is not a valid solid") fails at any radius.
#[test]
#[ignore = "OCCT cannot end a blend at a vertex where the next faces are tangent"]
fn the_cups_handle_tip_rounds_with_the_rim_rounded() {
    let (rg, _) = cup_tip(true, "1.9 mm");
    assert_eq!(rg.status["r2"].status, "ok", "{}", err_of(&rg, "r2"));
}

// ---- 3D-30 tee: R1 where the Ø20 branch meets the Ø20 run

/// The run (Ø20/Ø15 tube along X with Ø25 × 2.5 flanges and R1 inside them), the branch
/// (radius `br` up to z 24 with its flange) added, then the Ø15 bores.
fn tee(br: f64) -> Vec<Feature> {
    use Step::*;
    let run = chain(
        [-25.0, 7.5],
        &[
            L([-25.0, 12.5]),
            L([-22.5, 12.5]),
            L([-22.5, 11.0]),
            A([-21.5, 11.0], [-21.5, 10.0], None),
            L([21.5, 10.0]),
            A([21.5, 11.0], [22.5, 11.0], None),
            L([22.5, 12.5]),
            L([25.0, 12.5]),
            L([25.0, 7.5]),
            L([-25.0, 7.5]),
        ],
    );
    let branch = chain(
        [0.0, 24.0],
        &[
            L([0.0, 0.0]),
            L([br, 0.0]),
            L([br, 20.5]),
            A([br + 1.0, 20.5], [br + 1.0, 21.5], None),
            L([12.5, 21.5]),
            L([12.5, 24.0]),
            L([0.0, 24.0]),
        ],
    );
    let s1 = sketch("s1", "A", "plane:front", run);
    let s2 = sketch("s2", "C", "plane:front", branch);
    let p1 = region_with_holes(std::slice::from_ref(&s1), "s1", 0);
    let p2 = region_with_holes(std::slice::from_ref(&s2), "s2", 0);
    let mut bore = extrude("b1", "F", "region:s3:c", "remove", "60 mm");
    bore.params.insert("end".into(), choice("symmetric"));
    vec![
        s1,
        revolve("rv1", "B", &p1, "axis:x", "new"),
        s2,
        revolve("rv2", "D", &p2, "axis:z", "add"),
        sketch("s3", "E", "plane:right", circles(&[("c", 0.0, 0.0, 7.5)])),
        bore,
        sketch("s4", "G", "plane:top", circles(&[("c", 0.0, 0.0, 7.5)])),
        extrude("b2", "H", "region:s4:c", "remove", "30 mm"),
    ]
}

/// The tee with R1 on the edges where the branch (radius `br`) meets the run.
fn tee_blend(br: f64) -> (Regen, f64) {
    let fs = tee(br);
    let rg = regen(&fs);
    // The branch bore also cuts into the run below its sketch plane: a warning, not an error.
    no_errors(&rg);
    let before = volume(&rg);
    let edges = edges_at(&rg, |m| {
        ((m[1] * m[1] + m[2] * m[2]).sqrt() - 10.0).abs() < 1e-3
            && ((m[0] * m[0] + m[1] * m[1]).sqrt() - br).abs() < 1e-3
    });
    assert!(!edges.is_empty());
    let e: Vec<&str> = edges.iter().map(String::as_str).collect();
    let mut with = fs;
    with.push(feature(
        "r1",
        "fillet",
        "I",
        vec![("edges", refs(&e)), ("radius", expr("1 mm"))],
    ));
    (regen(&with), before)
}

/// The 0.199 mm limit of the drawn tee is the geometry's: two Ø20 cylinders are tangent
/// at (0, ±10, 0), where the four edge pieces cross and the blend's width must fall to
/// zero, and OCCT cannot build a blend that vanishes. Moving the seams (the branch turned
/// 0°, 45° or 90° before the union) does not change it; a Ø19.8 branch takes the R1.
#[test]
fn a_tee_blend_works_once_the_branch_is_not_tangent_to_the_run() {
    let (rg, before) = tee_blend(10.0);
    close(
        before,
        9_995.09,
        1e-3,
        "tee (survey/3d-c/ref/3d-30.scad, without R1)",
    );
    assert_eq!(rg.status["r1"].status, "error");
    let (rg, before) = tee_blend(9.9);
    no_errors(&rg);
    assert_eq!(rg.status["r1"].status, "ok", "{}", err_of(&rg, "r1"));
    assert!(volume(&rg) > before, "a concave blend adds material");
}
