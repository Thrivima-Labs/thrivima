//! Shell and fillet failures name what failed and give a way forward: the faces or
//! edges involved, the reason the kernel can determine, and the largest size that works.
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

fn run(features: &[Feature]) -> Regen {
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
    regenerate(&d, "t", None).unwrap()
}

fn status(rg: &Regen, id: &str) -> (&'static str, String) {
    let s = &rg.status[id];
    (s.status, s.message.clone().unwrap_or_default())
}

fn plane(id: &str, order: &str, d: &str) -> Feature {
    feature(
        id,
        "plane",
        order,
        vec![("reference", refs(&["plane:top"])), ("offset", expr(d))],
    )
}

/// A closed interpolated spline (first point repeated last) through `pts`.
fn loop_sketch(id: &str, order: &str, plane: &str, pts: &[(f64, f64)]) -> Feature {
    let p: Vec<serde_json::Value> = pts
        .iter()
        .enumerate()
        .map(|(k, (x, y))| json!({"id": format!("p{k}"), "x": x, "y": y}))
        .collect();
    let mut ids: Vec<String> = (0..pts.len()).map(|k| format!("p{k}")).collect();
    ids.push("p0".into());
    let g = json!({"points": p, "entities": [{"type":"spline","id":"s","points":ids,"interpolate":true}], "constraints": []});
    feature(
        id,
        "sketch",
        order,
        vec![("plane", refs(&[plane])), ("geometry", ParamValue::Json(g))],
    )
}

/// Twelve points round a `w` × `h` rounded rectangle: the spline turns its corners
/// at a radius of a few mm.
fn rrect(w: f64, h: f64) -> Vec<(f64, f64)> {
    let (a, b) = (w / 2.0, h / 2.0);
    vec![
        (a, 0.0),
        (a, b * 0.8),
        (a * 0.8, b),
        (0.0, b),
        (-a * 0.8, b),
        (-a, b * 0.8),
        (-a, 0.0),
        (-a, -b * 0.8),
        (-a * 0.8, -b),
        (0.0, -b),
        (a * 0.8, -b),
        (a, -b * 0.8),
    ]
}

/// The robot-dog body (the MCP session that found these failures): a loft through four
/// closed-spline sections starting at `w0` × `h0`, split at z = 8.
fn rr_loft(w0: f64, h0: f64) -> Vec<Feature> {
    vec![
        loop_sketch("s0", "A0", "plane:top", &rrect(w0, h0)),
        plane("p1", "A1", "15 mm"),
        loop_sketch("s1", "A2", "feature:p1", &rrect(w0 * 1.15, h0 * 1.15)),
        plane("p2", "A3", "30 mm"),
        loop_sketch("s2", "A4", "feature:p2", &rrect(w0 * 1.05, h0 * 1.05)),
        plane("p3", "A5", "45 mm"),
        loop_sketch("s3", "A6", "feature:p3", &rrect(w0 * 0.75, h0 * 0.8)),
        feature(
            "lo",
            "loft",
            "B0",
            vec![
                (
                    "profiles",
                    refs(&["region:s0:s", "region:s1:s", "region:s2:s", "region:s3:s"]),
                ),
                ("operation", choice("new")),
            ],
        ),
        plane("pz", "B1", "8 mm"),
        feature(
            "sp",
            "split",
            "B2",
            vec![
                ("bodies", refs(&["body:lo"])),
                ("tool", refs(&["feature:pz"])),
            ],
        ),
    ]
}

/// The face at z = 8 where the loft was split, on piece `body`.
fn split_face(rg: &Regen, body: &str) -> String {
    let b = rg.bodies.iter().find(|b| b.id == body).unwrap();
    let fs = b.shape.faces().unwrap();
    let i = fs
        .iter()
        .position(|f| (f.centroid[2] - 8.0).abs() < 1e-6)
        .expect("split face");
    format!("face:{}", b.faces[i])
}

fn rect(w: f64, h: f64) -> Feature {
    let g = json!({
        "points": [{"id":"a","x":0,"y":0},{"id":"b","x":w,"y":0},{"id":"c","x":w,"y":h},{"id":"d","x":0,"y":h}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(g)),
        ],
    )
}

/// A `w` × `h` × `d` block from the origin up.
fn block(w: f64, h: f64, d: f64) -> Vec<Feature> {
    vec![
        rect(w, h),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr(&format!("{d} mm"))),
            ],
        ),
    ]
}

fn edges_where(rg: &Regen, keep: impl Fn(&str) -> bool) -> Vec<String> {
    edge_names(rg.bodies.last().unwrap())
        .into_iter()
        .filter(|n| keep(n))
        .map(|n| format!("edge:{n}"))
        .collect()
}

fn fillet(edges: &[String], r: &str, skip: bool) -> Feature {
    let e: Vec<&str> = edges.iter().map(String::as_str).collect();
    let mut params = vec![("edges", refs(&e)), ("radius", expr(r))];
    if skip {
        params.push(("skip_failing", ParamValue::Bool(true)));
    }
    feature("fi", "fillet", "C", params)
}

/// The number after `prefix` in `msg` (up to " mm").
fn mm_after(msg: &str, prefix: &str) -> f64 {
    let at = msg
        .find(prefix)
        .unwrap_or_else(|| panic!("no `{prefix}` in: {msg}"))
        + prefix.len();
    let rest = &msg[at..];
    rest[..rest.find(" mm").unwrap()].trim().parse().unwrap()
}

/// A block whose vertical edges are rounded at R2, shelled open at the top with a 3 mm wall.
/// The rounds' inward offsets collapse, and OCCT's join handles that for analytic faces: the
/// cavity gets sharp corners. Checked as exact, since a wall thicker than a round is where
/// a shell is most often subtly wrong.
#[test]
fn shell_thicker_than_an_analytic_round_is_exact() {
    let mut fs = block(30.0, 20.0, 15.0);
    let rg = run(&fs);
    let vertical = edges_where(&rg, |n| !n.contains("ex.start") && !n.contains("ex.end"));
    assert_eq!(vertical.len(), 4, "{vertical:?}");
    fs.push(fillet(&vertical, "2 mm", false));
    fs.push(feature(
        "sh",
        "shell",
        "D",
        vec![
            ("faces", refs(&["face:ex.end"])),
            ("thickness", expr("3 mm")),
        ],
    ));
    let rg = run(&fs);
    assert_eq!(status(&rg, "sh"), ("ok", String::new()));
    let outer = 30.0 * 20.0 * 15.0 - 4.0 * (4.0 - std::f64::consts::PI) * 15.0;
    let cavity = 24.0 * 14.0 * 12.0;
    let v = rg.bodies[0].shape.volume().unwrap();
    assert!(
        (v - (outer - cavity)).abs() < 1e-6 * outer,
        "{v} vs {}",
        outer - cavity
    );
}

/// An elliptic block shelled open at the top: at the tips of the 20 × 5 ellipse the side
/// curves at b²/a = 0.625 mm, so a 1.5 mm wall folds over itself there.
#[test]
fn shell_too_thick_for_a_tight_curve_names_the_face_and_the_limit() {
    let g = json!({
        "points": [{"id":"c","x":0,"y":0},{"id":"m","x":10,"y":0}],
        "entities": [{"type":"ellipse","id":"e1","center":"c","major":"m","ratio":0.25}],
        "constraints": []
    });
    let mut fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(g)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:e1"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("10 mm")),
            ],
        ),
        feature(
            "sh",
            "shell",
            "C",
            vec![
                ("faces", refs(&["face:ex.end"])),
                ("thickness", expr("1.5 mm")),
            ],
        ),
    ];
    let rg = run(&fs);
    let (st, msg) = status(&rg, "sh");
    eprintln!("{msg}");
    assert_eq!(st, "error", "{msg}");
    assert!(msg.contains("Shell failed at 1.5 mm: "), "{msg}");
    assert!(
        !msg.contains("The largest thickness that works")
            || msg.starts_with("Shell 1.5 mm refused: the thickest wall that works is "),
        "{msg}"
    );
    assert!(
        msg.contains("The wall is thicker than `face:ex.side.e1` curves"),
        "{msg}"
    );
    let r = mm_after(&msg, "radius of curvature inward (");
    assert!((r - 0.625).abs() < 0.01, "{msg}");
    // Near a tip of the ellipse (±10, 0).
    assert!(
        msg.contains("near (10.0, 0.0,") || msg.contains("near (-10.0, 0.0,"),
        "{msg}"
    );
    let max = mm_after(&msg, "largest thickness that works is about ");
    assert!(max < r && max > 0.95 * r, "{msg}");
    // And that thickness does work.
    let n = fs.len();
    fs[n - 1] = feature(
        "sh",
        "shell",
        "C",
        vec![
            ("faces", refs(&["face:ex.end"])),
            ("thickness", expr(&format!("{max} mm"))),
        ],
    );
    assert_eq!(status(&run(&fs), "sh"), ("ok", String::new()));
}

/// The case from the robot-dog session, `Shell 1 (…): OCCT Standard_ConstructionError` with no
/// face and no cause. Its closed spline sections (first point repeated last) are not smooth
/// where they close: the loft's side faces meet there at a 23° crease, where OCCT's offset
/// fails whatever the thickness. The 20 × 12 sections' corners also curve tighter than 2.4 mm.
#[test]
fn robot_dog_shell_names_the_crease_and_the_tight_face() {
    let mut fs = rr_loft(20.0, 12.0);
    let rg = run(&fs);
    let face = split_face(&rg, "lo");
    fs.push(feature(
        "sh",
        "shell",
        "C0",
        vec![("faces", refs(&[&face])), ("thickness", expr("2.4 mm"))],
    ));
    let (st, msg) = status(&run(&fs), "sh");
    eprintln!("{msg}");
    assert_eq!(st, "error", "{msg}");
    assert!(
        msg.starts_with(
            "Shell failed at 2.4 mm: OCCT raised Standard_ConstructionError without a location."
        ),
        "{msg}"
    );
    assert!(
        msg.contains("Also tried thickening face by face (not valid here"),
        "{msg}"
    );
    assert!(
        msg.contains("The wall is thicker than `face:lo.loft."),
        "{msg}"
    );
    let r = mm_after(&msg, "radius of curvature inward (");
    assert!(r > 1.0 && r < 2.4, "{msg}");
    assert!(
        msg.contains("Also, `edge:lo.loft.") && msg.contains("is a crease (2"),
        "{msg}"
    );
    // OCCT 7.6 shells this loft at no thickness; 7.9 manages a thin wall. Either way the
    // message says how thin it can go, or that nothing works, and a thickness it offers works.
    assert!(thinnest_or_none(&msg, 2.4), "{msg}");
    offered_thickness_works(&mut fs, &face, &msg);
}

/// The 40 × 24 version used to shell "fine": OCCT's join failed and the face-by-face fallback
/// returned a body whose inner floor ran out to the skin (walls 0.6 mm thin where 2.4 mm was
/// asked). It is refused now, and the error names the crease.
#[test]
fn robot_dog_shell_is_refused_rather_than_wrong() {
    let mut fs = rr_loft(40.0, 24.0);
    let rg = run(&fs);
    let face = split_face(&rg, "lo");
    fs.push(feature(
        "sh",
        "shell",
        "C0",
        vec![("faces", refs(&[&face])), ("thickness", expr("2.4 mm"))],
    ));
    let (st, msg) = status(&run(&fs), "sh");
    eprintln!("{msg}");
    assert_eq!(st, "error", "{msg}");
    assert!(msg.contains("thickening face by face (not valid here: kept faces meet at an edge that is not tangent)"), "{msg}");
    assert!(
        msg.contains("The likely cause: `edge:lo.loft.") && msg.contains("is a crease (2"),
        "{msg}"
    );
    // 7.6: no thickness works ("so the thickness is not the problem"); 7.9 shells it below 2.4 mm.
    assert!(
        msg.contains("so the thickness is not the problem") || thinnest_or_none(&msg, 2.4),
        "{msg}"
    );
    offered_thickness_works(&mut fs, &face, &msg);
}

/// When the message offers a largest thickness, a shell at it builds.
fn offered_thickness_works(fs: &mut [Feature], face: &str, msg: &str) {
    const OFFER: &str = "The largest thickness that works is about ";
    if !msg.contains(OFFER) {
        return;
    }
    let max = mm_after(msg, OFFER);
    let n = fs.len();
    fs[n - 1] = feature(
        "sh",
        "shell",
        "C0",
        vec![
            ("faces", refs(&[face])),
            ("thickness", expr(&format!("{max} mm"))),
        ],
    );
    assert_eq!(status(&run(fs), "sh"), ("ok", String::new()), "{msg}");
}

/// The message gives the largest thickness that works, below `asked`, or says none does (or that
/// none can be relied on: OCCT 7.9 shells some creased lofts at one thickness and not just below).
fn thinnest_or_none(msg: &str, asked: f64) -> bool {
    if msg.contains("No thickness down to ") || msg.contains("so no thickness can be relied on") {
        return true;
    }
    msg.contains("The largest thickness that works is about ") && {
        let max = mm_after(msg, "The largest thickness that works is about ");
        max > 0.0 && max < asked
    }
}

/// A 3 mm plate: a fillet on its top edges can be at most as big as the side faces are tall.
#[test]
fn fillet_failure_names_the_edges_and_the_largest_radius() {
    let mut fs = block(20.0, 20.0, 3.0);
    let rg = run(&fs);
    let top = edges_where(&rg, |n| n.contains("ex.end"));
    assert_eq!(top.len(), 4, "{top:?}");
    fs.push(fillet(&top, "6 mm", false));
    let (st, msg) = status(&run(&fs), "fi");
    eprintln!("{msg}");
    assert_eq!(st, "error", "{msg}");
    // The refusal leads with the measured limit and the nearest legal radius (diagnostics.rs); the analysis follows.
    assert!(msg.contains("Fillet failed at 6 mm on "), "{msg}");
    assert!(
        !msg.contains("The largest radius that works")
            || msg.starts_with("Fillet 6 mm refused: the largest fillet on "),
        "{msg}"
    );
    assert!(
        top.iter().any(|e| msg.contains(&format!("`{e}`"))),
        "no edge named: {msg}"
    );
    let max = mm_after(
        &msg,
        "The largest radius that works on all 4 edges is about ",
    );
    assert!((max - 3.0).abs() / 3.0 < 0.04, "{max} vs 3: {msg}");
    let n = fs.len();
    fs[n - 1] = fillet(&top, &format!("{max} mm"), false);
    assert_eq!(status(&run(&fs), "fi").0, "ok", "the reported radius works");
}

/// With skip_failing, the edges that take the radius are filleted and the others named
/// in a warning; without it the feature fails, as before.
#[test]
fn fillet_skips_the_edges_that_fail() {
    let mut fs = block(40.0, 20.0, 3.0);
    let rg = run(&fs);
    let top = edges_where(&rg, |n| n.contains("ex.end"));
    let bottom = edges_where(&rg, |n| n.contains("ex.start"));
    let vertical = edges_where(&rg, |n| !n.contains("ex.end") && !n.contains("ex.start"));
    // 4 mm fits round the 3 mm tall corners but not along the 3 mm tall sides.
    let all: Vec<String> = top.iter().chain(&vertical).cloned().collect();
    fs.push(fillet(&all, "4 mm", false));
    assert_eq!(status(&run(&fs), "fi").0, "error");
    let n = fs.len();
    fs[n - 1] = fillet(&all, "4 mm", true);
    let rg = run(&fs);
    let (st, msg) = status(&rg, "fi");
    eprintln!("{msg}");
    assert_eq!(st, "warning", "{msg}");
    assert!(
        msg.starts_with("skipped 4 of 8 edges that cannot take 4 mm: "),
        "{msg}"
    );
    for e in &top {
        assert!(msg.contains(&format!("`{e}`")), "{e} not named: {msg}");
    }
    // The vertical edges are rounded: four quarter-cylinder faces of R4 × 3 mm.
    let b = rg.bodies.last().unwrap();
    let rounds = b
        .shape
        .faces()
        .unwrap()
        .iter()
        .filter(|f| f.radius.is_some_and(|r| (r - 4.0).abs() < 1e-6))
        .count();
    assert_eq!(rounds, 4);
    let lost = 4.0 * (16.0 - std::f64::consts::PI * 4.0) * 3.0;
    assert!((b.shape.volume().unwrap() - (40.0 * 20.0 * 3.0 - lost)).abs() < 1e-6);
    // Bottom edges untouched by any of it.
    assert_eq!(bottom.len(), 4);
    // Nothing that fails needs skipping: no warning.
    fs[n - 1] = fillet(&vertical, "4 mm", true);
    assert_eq!(status(&run(&fs), "fi"), ("ok", String::new()));
}

/// The robot-dog fillet: 6 mm on the four cap edges of the split loft's 8 mm tall piece was
/// `fillet failed (radius too large for the adjacent faces?)` with no edge named. Now the edges
/// are named, the largest radius that works is given (and works), and skip_failing is offered.
#[test]
fn robot_dog_fillet_names_the_edges_and_the_largest_radius() {
    let mut fs = rr_loft(20.0, 12.0);
    let rg = run(&fs);
    let piece = rg.bodies.iter().find(|b| b.id == "lo").unwrap();
    let caps: Vec<String> = edge_names(piece)
        .into_iter()
        .filter(|n| n.matches("lo.loft").count() == 1)
        .map(|n| format!("edge:{n}"))
        .collect();
    assert_eq!(caps.len(), 4, "{caps:?}");
    fs.push(fillet(&caps, "6 mm", false));
    let (st, msg) = status(&run(&fs), "fi");
    eprintln!("{msg}");
    assert_eq!(st, "error", "{msg}");
    // The refusal leads with the measured limit and the nearest legal radius (diagnostics.rs); the analysis follows.
    assert!(msg.contains("Fillet failed at 6 mm on "), "{msg}");
    assert!(
        !msg.contains("The largest radius that works")
            || msg.starts_with("Fillet 6 mm refused: the largest fillet on "),
        "{msg}"
    );
    assert!(
        caps.iter().any(|e| msg.contains(&format!("`{e}`"))),
        "no edge named: {msg}"
    );
    let max = mm_after(
        &msg,
        "The largest radius that works on all 4 edges is about ",
    );
    assert!(max > 0.5 && max < 6.0, "{msg}");
    let n = fs.len();
    fs[n - 1] = fillet(&caps, &format!("{max} mm"), false);
    assert_eq!(status(&run(&fs), "fi").0, "ok", "the reported radius works");
}

/// An impossible R6 on a 3 mm plate's top edges (the vertical edges take it): the error gives
/// "Max viable R = …" on each failing edge, and each value works; with skip_failing the
/// feature builds, the warning names every skipped edge, with its own limit where the
/// search's time budget allows, and the status data lists them for agents.
#[test]
fn fillet_failure_gives_each_edges_max_viable_radius_and_skip_reports_them() {
    let mut fs = block(40.0, 20.0, 3.0);
    let rg = run(&fs);
    let top = edges_where(&rg, |n| n.contains("ex.end"));
    let vertical = edges_where(&rg, |n| !n.contains("ex.end") && !n.contains("ex.start"));
    let all: Vec<String> = top.iter().chain(&vertical).cloned().collect();
    fs.push(fillet(&all, "6 mm", false));
    let (st, msg) = status(&run(&fs), "fi");
    eprintln!("{msg}");
    assert_eq!(st, "error", "{msg}");
    let viable = msg
        .split("Max viable R = ")
        .nth(1)
        .unwrap_or_else(|| panic!("no max viable R: {msg}"));
    // "2.9 mm on `edge:…`; 2.9 mm on `edge:…`; …"
    let first: Vec<&str> = viable.split(';').next().unwrap().split(" on ").collect();
    let r: f64 = first[0].trim().trim_end_matches(" mm").parse().unwrap();
    assert!(r > 2.5 && r <= 3.0, "{r}: {msg}");
    let edge = first[1].trim().trim_end_matches('.').trim_matches('`');
    assert!(
        top.iter().any(|e| e == edge),
        "{edge} is not a top edge: {msg}"
    );
    // That radius works on that edge.
    let n = fs.len();
    fs[n - 1] = fillet(&[edge.to_string()], &format!("{r} mm"), false);
    assert_eq!(status(&run(&fs), "fi").0, "ok", "the offered radius works");

    fs[n - 1] = fillet(&all, "6 mm", true);
    let rg = run(&fs);
    let (st, msg) = status(&rg, "fi");
    eprintln!("{msg}");
    assert_eq!(st, "warning", "{msg}");
    assert!(
        msg.starts_with("skipped 4 of 8 edges that cannot take 6 mm: "),
        "{msg}"
    );
    // Every skipped edge is named. Their limits share one 1.2 s budget
    // (regen/diagnostics.rs) so a rebuild never waits on them: on a loaded machine,
    // such as this file's other tests running alongside, some or all come back
    // without a limit. Every limit that is given must be right. (The error above,
    // with its 8 s budget, is where a limit is required.)
    let mut limits = 0;
    for e in &top {
        assert!(msg.contains(&format!("`{e}`")), "{e} not named: {msg}");
        if msg.contains(&format!("`{e}` (max viable R = 2.")) {
            limits += 1;
        } else {
            assert!(
                !msg.contains(&format!("`{e}` (max viable R")),
                "{e}'s limit is off: {msg}"
            );
        }
    }
    let data = rg.status["fi"].data.as_ref().expect("status data");
    let skipped = data["skipped"].as_array().expect("skipped list");
    assert_eq!(skipped.len(), 4);
    let mut found = 0;
    for s in skipped {
        assert!(top.iter().any(|e| s["edge"] == e.as_str()), "{s}");
        if let Some(m) = s["max_radius_mm"].as_f64() {
            assert!(m > 2.5 && m <= 3.0, "{s}");
            found += 1;
        }
    }
    assert_eq!(found, limits, "the status data and the message agree");
}
