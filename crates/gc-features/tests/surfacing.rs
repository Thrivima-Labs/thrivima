//! Surfacing features through regeneration: the numbers each feature
//! reports are asserted, and a seam that misses its continuity must fail.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
use serde_json::{json, Value};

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

fn ok(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
}

fn data(rg: &Regen, f: &str) -> Value {
    rg.status[f].data.clone().unwrap_or(Value::Null)
}

/// A 3D sketch: named points and entities (line: 2 points, arc: 3, spline: 2+).
fn sketch3d(
    id: &str,
    order: &str,
    pts: &[(&str, [f64; 3])],
    ents: &[(&str, &str, &[&str])],
) -> Feature {
    let points: Vec<Value> = pts
        .iter()
        .map(|(n, p)| json!({"id": n, "x": p[0], "y": p[1], "z": p[2]}))
        .collect();
    let entities: Vec<Value> = ents
        .iter()
        .map(|(n, t, ps)| json!({"id": n, "type": t, "points": ps}))
        .collect();
    feature(
        id,
        "sketch3d",
        order,
        vec![(
            "geometry",
            ParamValue::Json(json!({"points": points, "entities": entities, "constraints": []})),
        )],
    )
}

/// The ref of the edge of `body` whose midpoint is nearest `p`.
fn edge_ref(rg: &Regen, body: &str, p: [f64; 3]) -> String {
    let b = rg
        .bodies
        .iter()
        .find(|b| b.id == body)
        .unwrap_or_else(|| panic!("no body {body}"));
    let names = gc_features::regen::edge_names(b);
    let es = b.shape.edges().unwrap();
    let d = |i: usize| {
        let m = es[i].mid;
        (m[0] - p[0]).powi(2) + (m[1] - p[1]).powi(2) + (m[2] - p[2]).powi(2)
    };
    let i = (0..es.len())
        .min_by(|&a, &b| d(a).total_cmp(&d(b)))
        .unwrap();
    format!("edge:{}", names[i])
}

fn body_ids(rg: &Regen) -> Vec<String> {
    rg.bodies.iter().map(|b| b.id.clone()).collect()
}

// ------------------------------------------------------------------ geometry

/// The boundary patch: lines x = 0 and x = 40 along y (0..30), and two
/// arcs sagging 4 mm (R 52) between them at y = 0 and y = 30.
fn patch_curves() -> Vec<Feature> {
    let arc = |id: &str, order: &str, y: f64| {
        sketch3d(
            id,
            order,
            &[
                ("a", [0.0, y, 0.0]),
                ("m", [20.0, y, -4.0]),
                ("b", [40.0, y, 0.0]),
            ],
            &[("c", "arc", &["a", "m", "b"])],
        )
    };
    let line = |id: &str, order: &str, x: f64| {
        sketch3d(
            id,
            order,
            &[("a", [x, 0.0, 0.0]), ("b", [x, 30.0, 0.0])],
            &[("c", "line", &["a", "b"])],
        )
    };
    vec![
        arc("pa", "A0", 0.0),
        arc("pb", "A1", 30.0),
        line("pc", "A2", 0.0),
        line("pd", "A3", 40.0),
    ]
}

fn boundary(id: &str, order: &str) -> Feature {
    feature(
        id,
        "boundary_surface",
        order,
        vec![
            ("direction1", refs(&["curve:pa:c", "curve:pb:c"])),
            ("direction2", refs(&["curve:pc:c", "curve:pd:c"])),
            ("continuity", choice("contact")),
            ("tolerance", expr("0.01 mm")),
        ],
    )
}

/// A loft through three lines along y, starting 3 mm right of and 2 mm above the patch's x = 40 edge.
fn loft() -> Vec<Feature> {
    vec![
        sketch3d(
            "ls",
            "B0",
            &[
                ("a1", [43.0, 0.0, 2.0]),
                ("b1", [43.0, 30.0, 2.0]),
                ("a2", [55.0, 0.0, 10.0]),
                ("b2", [55.0, 30.0, 10.0]),
                ("a3", [62.0, 0.0, 25.0]),
                ("b3", [62.0, 30.0, 25.0]),
            ],
            &[
                ("s1", "line", &["a1", "b1"]),
                ("s2", "line", &["a2", "b2"]),
                ("s3", "line", &["a3", "b3"]),
            ],
        ),
        feature(
            "lf",
            "surface_loft",
            "B1",
            vec![(
                "curves",
                refs(&["curve:ls:s1", "curve:ls:s2", "curve:ls:s3"]),
            )],
        ),
    ]
}

#[test]
fn boundary_coons_area_and_gap_refusal() {
    let mut fs = patch_curves();
    fs.push(boundary("bd", "A5"));
    let rg = regen(&fs);
    ok(&rg);
    let d = data(&rg, "bd");
    assert_eq!(d["mode"], "coons");
    // Two congruent arcs joined by lines: a cylinder strip, area = 30 · R · θ.
    let exact = 30.0 * 52.0 * 2.0 * (20.0f64 / 52.0).asin();
    let area = d["area_mm2"].as_f64().unwrap();
    println!("boundary: area {area} mm², analytic {exact:.4}");
    assert!((area - exact).abs() / exact < 0.005);

    // Move one line 0.5 mm away along y: refused, naming the gap.
    let mut fs = patch_curves();
    fs[2] = sketch3d(
        "pc",
        "A2",
        &[("a", [0.0, 0.5, 0.0]), ("b", [0.0, 30.0, 0.0])],
        &[("c", "line", &["a", "b"])],
    );
    fs.push(boundary("bd", "A5"));
    let rg = regen(&fs);
    let st = &rg.status["bd"];
    println!("boundary gap: {}", st.message.clone().unwrap_or_default());
    assert_eq!(st.status, "error");
    let msg = st.message.clone().unwrap_or_default();
    assert!(msg.contains("0.500 mm gap"), "{msg}");
    assert!(msg.contains("curve:pc:c"), "{msg}");
}

/// The whole body: boundary patch, loft, G2 match, blend, stitch, thicken.
fn chain(rg0: &Regen) -> Vec<Feature> {
    let _ = rg0;
    let mut fs = patch_curves();
    fs.push(boundary("bd", "A5"));
    fs.extend(loft());
    fs
}

#[test]
fn blended_body_g2_match_blend_stitch_thicken() {
    let base = chain(&regen(&[]));
    let rg = regen(&base);
    ok(&rg);
    assert_eq!(body_ids(&rg), vec!["bd", "lf"]);
    let near = edge_ref(&rg, "lf", [43.0, 15.0, 2.0]);
    let seam = edge_ref(&rg, "bd", [40.0, 15.0, 0.0]);
    let mut fs = base.clone();
    fs.push(feature(
        "mt",
        "match_surface",
        "C0",
        vec![
            ("edge", refs(&[&near])),
            ("target", refs(&[&seam])),
            ("continuity", choice("curvature")),
            ("tolerance", expr("0.01 mm")),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let m = data(&rg, "mt");
    println!("match: {m}");
    assert!(m["seam"]["tangent_deg"].as_f64().unwrap() < 0.1);
    assert!(m["seam"]["curvature_deviation_pct"].as_f64().unwrap() <= 5.0);
    assert!(m["seam"]["gap_mm"].as_f64().unwrap() <= 0.01);
    // The patch curves with R 52 across that edge; the matched loft does too.
    let k = m["seam"]["k_per_mm"].as_array().unwrap();
    assert!(
        (k[0].as_f64().unwrap().abs() - 1.0 / 52.0).abs() < 1e-3,
        "{k:?}"
    );

    // Blend the loft's far edge back to the patch's other edge.
    let far = edge_ref(&rg, "lf", [62.0, 15.0, 25.0]);
    let other = edge_ref(&rg, "bd", [0.0, 15.0, 0.0]);
    fs.push(feature(
        "bl",
        "blend_surface",
        "C1",
        vec![
            ("edge1", refs(&[&far])),
            ("edge2", refs(&[&other])),
            ("continuity", choice("curvature")),
            ("tension1", expr("1")),
            ("tension2", expr("1")),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let b = data(&rg, "bl");
    println!("blend: {b}");
    for s in ["seam1", "seam2"] {
        assert!(b[s]["tangent_deg"].as_f64().unwrap() < 0.1);
        assert!(b[s]["curvature_deviation_pct"].as_f64().unwrap() <= 5.0);
    }

    // Stitch the three into one shell.
    fs.push(feature(
        "st",
        "knit",
        "C2",
        vec![
            ("surfaces", refs(&["body:bd", "body:lf", "body:bl"])),
            ("tolerance", expr("0.01 mm")),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let k = data(&rg, "st");
    println!("stitch: {k}");
    assert_eq!(k["shells"], 1);
    assert_eq!(k["seams_stitched"], 3);
    assert_eq!(k["open_edges_before"], 12);
    // Open only at the two ends (y = 0 and y = 30), three edges each.
    assert_eq!(k["open_edges_after"], 6);
    assert_eq!(body_ids(&rg), vec!["bd"]);

    // The matched seam inside the stitched shell, read with the edge-continuity analysis.
    let shell = &rg.bodies[0].shape;
    let edges = shell.edges().unwrap();
    let ei = (0..edges.len())
        .min_by(|&a, &b| {
            let d = |i: usize| {
                let m = edges[i].mid;
                (m[0] - 40.0).powi(2) + (m[1] - 15.0).powi(2) + m[2].powi(2)
            };
            d(a).total_cmp(&d(b))
        })
        .unwrap();
    let c = shell.edge_continuity(ei as u32, 40).unwrap();
    let worst = c.samples.iter().map(|s| s.angle_deg).fold(0.0, f64::max);
    let kdev = c
        .samples
        .iter()
        .map(|s| (s.curvature_b / s.curvature_a - 1.0).abs())
        .fold(0.0, f64::max);
    println!(
        "stitched seam: angle {worst:.5}°, curvature dev {:.3} %",
        100.0 * kdev
    );
    assert!(worst < 0.1 && kdev <= 0.05);

    // Thicken the shell into a solid.
    let faces: Vec<String> = rg.bodies[0]
        .faces
        .iter()
        .map(|f| format!("face:{f}"))
        .collect();
    let face_refs: Vec<&str> = faces.iter().map(String::as_str).collect();
    fs.push(feature(
        "th",
        "thicken",
        "C3",
        vec![
            ("faces", refs(&face_refs)),
            ("thickness", expr("2 mm")),
            ("operation", choice("new")),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    let solid = rg.bodies.iter().find(|b| b.id == "th").expect("solid");
    let v = solid.shape.volume().unwrap();
    let a = rg.bodies[0].shape.area().unwrap();
    println!(
        "thicken: volume {v:.1} mm³, shell area {a:.1} mm² (area × 2 = {:.1})",
        2.0 * a
    );
    // A 2 mm skin on a smooth shell holds close to area × thickness.
    assert!((v - 2.0 * a).abs() / (2.0 * a) < 0.05, "{v} vs {}", 2.0 * a);
}

#[test]
fn match_g2_refuses_when_the_seam_misses_and_names_the_pair() {
    // A target whose curvature across its edge flips sign every 3 mm along
    // it: 41 stations along 30 mm cannot follow it to 5 %.
    let wave = |x: f64, amp: f64| -> Vec<(String, [f64; 3])> {
        (0..=60)
            .map(|i| {
                let y = i as f64 * 0.5;
                (
                    format!("p{i}"),
                    [x, y, amp * (2.0 * std::f64::consts::PI * y / 3.0).sin()],
                )
            })
            .collect()
    };
    let mut pts: Vec<(String, [f64; 3])> = Vec::new();
    let mut ents: Vec<(String, Vec<String>)> = Vec::new();
    for (k, (x, amp)) in [(0.0, 0.0), (10.0, 1.5), (20.0, 0.0)].iter().enumerate() {
        let w = wave(*x, *amp);
        let names: Vec<String> = w.iter().map(|(n, _)| format!("s{k}{n}")).collect();
        pts.extend(w.into_iter().map(|(n, p)| (format!("s{k}{n}"), p)));
        ents.push((format!("w{k}"), names));
    }
    let ptsr: Vec<(&str, [f64; 3])> = pts.iter().map(|(n, p)| (n.as_str(), *p)).collect();
    let entr: Vec<(String, Vec<&str>)> = ents
        .iter()
        .map(|(n, ps)| (n.clone(), ps.iter().map(String::as_str).collect()))
        .collect();
    let entr2: Vec<(&str, &str, &[&str])> = entr
        .iter()
        .map(|(n, ps)| (n.as_str(), "spline", ps.as_slice()))
        .collect();
    let mut fs = vec![
        sketch3d("ws", "A0", &ptsr, &entr2),
        feature(
            "wv",
            "surface_loft",
            "A1",
            vec![(
                "curves",
                refs(&["curve:ws:w0", "curve:ws:w1", "curve:ws:w2"]),
            )],
        ),
        sketch3d(
            "ps",
            "A2",
            &[
                ("a", [21.0, 0.0, 1.0]),
                ("b", [21.0, 30.0, 1.0]),
                ("c", [41.0, 0.0, 1.0]),
                ("d", [41.0, 30.0, 1.0]),
            ],
            &[("l1", "line", &["a", "b"]), ("l2", "line", &["c", "d"])],
        ),
        feature(
            "pn",
            "surface_loft",
            "A3",
            vec![("curves", refs(&["curve:ps:l1", "curve:ps:l2"]))],
        ),
    ];
    let rg = regen(&fs);
    ok(&rg);
    let near = edge_ref(&rg, "pn", [21.0, 15.0, 1.0]);
    let target = edge_ref(&rg, "wv", [20.0, 15.0, 0.0]);
    fs.push(feature(
        "mt",
        "match_surface",
        "B0",
        vec![
            ("edge", refs(&[&near])),
            ("target", refs(&[&target])),
            ("continuity", choice("curvature")),
            ("tolerance", expr("0.01 mm")),
        ],
    ));
    let rg = regen(&fs);
    let st = &rg.status["mt"];
    let msg = st.message.clone().unwrap_or_default();
    println!("G2 refusal: {msg}\nreport: {}", data(&rg, "mt"));
    assert_eq!(st.status, "error");
    assert!(msg.starts_with("G2 not achieved for"), "{msg}");
    assert!(msg.contains(" → "), "names the pair: {msg}");
    assert!(
        msg.contains("% apart") || msg.contains("one side flat"),
        "{msg}"
    );
    // The measured residual is in the report too.
    let d = data(&rg, "mt");
    assert!(d["seam"]["curvature_deviation_pct"]
        .as_f64()
        .is_none_or(|x| x > 5.0));
}

#[test]
fn fill_per_edge_and_points_unstitch_untrim_reverse_fair_offset() {
    // A flat 40 × 40 boundary and a patch through a point 5 mm up.
    let sq = sketch3d(
        "sq",
        "A0",
        &[
            ("a", [0.0, 0.0, 0.0]),
            ("b", [40.0, 0.0, 0.0]),
            ("c", [40.0, 40.0, 0.0]),
            ("d", [0.0, 40.0, 0.0]),
        ],
        &[
            ("l1", "line", &["a", "b"]),
            ("l2", "line", &["b", "c"]),
            ("l3", "line", &["c", "d"]),
            ("l4", "line", &["d", "a"]),
        ],
    );
    let fill = feature(
        "fl",
        "fill",
        "A1",
        vec![
            (
                "edges",
                refs(&["curve:sq:l1", "curve:sq:l2", "curve:sq:l3", "curve:sq:l4"]),
            ),
            ("continuity", choice("contact")),
            ("per_edge", ParamValue::Text(String::new())),
            ("points", ParamValue::Json(json!([[20.0, 20.0, 5.0]]))),
        ],
    );
    let rg = regen(&[sq.clone(), fill.clone()]);
    ok(&rg);
    let d = data(&rg, "fl");
    println!("fill: {d}");
    assert!(d["guide_deviation_mm"].as_f64().unwrap() <= 0.05);

    // Per edge asks tangency of a sketch curve: refused.
    let mut bad = fill.clone();
    bad.params
        .insert("per_edge".into(), ParamValue::Text("g1, g0, g0, g0".into()));
    let rg = regen(&[sq.clone(), bad]);
    assert_eq!(rg.status["fl"].status, "error");

    // Fair the patch within 0.05 mm.
    let fair = feature(
        "fa",
        "fair_surface",
        "A2",
        vec![
            ("surfaces", refs(&["body:fl"])),
            ("max_deviation", expr("0.05 mm")),
            ("keep", choice("position")),
        ],
    );
    let rg = regen(&[sq.clone(), fill.clone(), fair]);
    ok(&rg);
    let d = data(&rg, "fa");
    println!("fair: {d}");
    let row = &d["faces"][0];
    assert!(row["max_deviation_mm"].as_f64().unwrap() <= 0.05);
    assert!(
        row["peak_curvature_after"].as_f64().unwrap()
            <= row["peak_curvature_before"].as_f64().unwrap()
    );

    // Reverse normal flips the patch.
    let n0 = regen(&[sq.clone(), fill.clone()]).bodies[0]
        .shape
        .inner_point()
        .unwrap();
    let _ = n0;
    let face_normal = |rg: &Regen| {
        rg.bodies[0]
            .shape
            .face(0)
            .unwrap()
            .inner_point()
            .unwrap()
            .unwrap()
            .normal
    };
    let before = face_normal(&regen(&[sq.clone(), fill.clone()]));
    let rv = feature(
        "rv",
        "reverse_normal",
        "A2",
        vec![("surfaces", refs(&["body:fl"]))],
    );
    let rg = regen(&[sq.clone(), fill.clone(), rv]);
    ok(&rg);
    let after = face_normal(&rg);
    assert!(before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < -0.999);

    // Offset reports its measured error.
    let off = feature(
        "of",
        "offset_surface",
        "A2",
        vec![
            ("surfaces", refs(&["body:fl"])),
            ("distance", expr("3 mm")),
            ("tolerance", expr("0.01 mm")),
        ],
    );
    let rg = regen(&[sq.clone(), fill.clone(), off]);
    ok(&rg);
    let e = data(&rg, "of")["measured_error_mm"].as_f64().unwrap();
    println!("offset measured error {e:.2e} mm");
    assert!(e <= 0.01);

    // Two strips knitted, then unstitched back into two bodies.
    let st = sketch3d(
        "ss",
        "B0",
        &[
            ("a", [0.0, 0.0, 0.0]),
            ("b", [0.0, 10.0, 0.0]),
            ("c", [10.0, 0.0, 0.0]),
            ("d", [10.0, 10.0, 0.0]),
            ("e", [20.0, 0.0, 3.0]),
            ("f", [20.0, 10.0, 3.0]),
        ],
        &[
            ("l1", "line", &["a", "b"]),
            ("l2", "line", &["c", "d"]),
            ("l3", "line", &["e", "f"]),
        ],
    );
    let s1 = feature(
        "s1",
        "surface_loft",
        "B1",
        vec![
            ("curves", refs(&["curve:ss:l1", "curve:ss:l2"])),
            ("ruled", ParamValue::Bool(true)),
        ],
    );
    let s2 = feature(
        "s2",
        "surface_loft",
        "B2",
        vec![
            ("curves", refs(&["curve:ss:l2", "curve:ss:l3"])),
            ("ruled", ParamValue::Bool(true)),
        ],
    );
    let kn = feature(
        "kn",
        "knit",
        "B3",
        vec![
            ("surfaces", refs(&["body:s1", "body:s2"])),
            ("tolerance", expr("0.01 mm")),
        ],
    );
    let un = feature(
        "un",
        "unstitch",
        "B4",
        vec![("surfaces", refs(&["body:s1"]))],
    );
    let rg = regen(&[st.clone(), s1.clone(), s2.clone(), kn.clone()]);
    ok(&rg);
    assert_eq!(data(&rg, "kn")["seams_stitched"], 1);
    assert_eq!(rg.bodies.len(), 1);
    let rg = regen(&[st, s1, s2, kn, un]);
    ok(&rg);
    println!("unstitch: {}", data(&rg, "un"));
    assert_eq!(rg.bodies.len(), 2);
    assert!(rg
        .bodies
        .iter()
        .all(|b| b.shape.free_edges().unwrap().len() == 4));
}

#[test]
fn extend_up_to_a_surface_and_trim_by_a_solid() {
    // A 20 × 10 strip at z = 0 and a wall x = 35 standing across its path.
    let sk = sketch3d(
        "es",
        "A0",
        &[
            ("a", [0.0, 0.0, 0.0]),
            ("b", [0.0, 10.0, 0.0]),
            ("c", [20.0, 0.0, 0.0]),
            ("d", [20.0, 10.0, 0.0]),
            ("e", [35.0, -20.0, -20.0]),
            ("f", [35.0, 30.0, -20.0]),
            ("g", [35.0, -20.0, 20.0]),
            ("h", [35.0, 30.0, 20.0]),
        ],
        &[
            ("l1", "line", &["a", "b"]),
            ("l2", "line", &["c", "d"]),
            ("w1", "line", &["e", "f"]),
            ("w2", "line", &["g", "h"]),
        ],
    );
    let strip = feature(
        "sp",
        "surface_loft",
        "A1",
        vec![
            ("curves", refs(&["curve:es:l1", "curve:es:l2"])),
            ("ruled", ParamValue::Bool(true)),
        ],
    );
    let wall = feature(
        "wl",
        "surface_loft",
        "A2",
        vec![
            ("curves", refs(&["curve:es:w1", "curve:es:w2"])),
            ("ruled", ParamValue::Bool(true)),
        ],
    );
    let rg = regen(&[sk.clone(), strip.clone(), wall.clone()]);
    ok(&rg);
    let e = edge_ref(&rg, "sp", [20.0, 5.0, 0.0]);
    let ext = feature(
        "ex",
        "extend_surface",
        "A3",
        vec![
            ("edges", refs(&[&e])),
            ("end", choice("surface")),
            ("target", refs(&["body:wl"])),
            ("shape", choice("linear")),
        ],
    );
    let rg = regen(&[sk.clone(), strip.clone(), wall.clone(), ext]);
    ok(&rg);
    let b = rg.bodies.iter().find(|b| b.id == "sp").unwrap();
    let bb = b.shape.bounding_box().unwrap().unwrap();
    let area = b.shape.area().unwrap();
    println!(
        "extend to wall: x {:.4}..{:.4}, area {area:.3}",
        bb.min[0], bb.max[0]
    );
    assert!((bb.max[0] - 35.0).abs() < 1e-3 && (area - 350.0).abs() < 1e-2);

    // Trim by a solid: a 6 × 6 block through the strip, keep what is outside it.
    let block = feature(
        "bk",
        "scad",
        "B0",
        vec![
            (
                "source",
                ParamValue::Text("translate([5,2,-5]) cube([6,6,10]);".into()),
            ),
            ("operation", choice("new")),
        ],
    );
    let tr = feature(
        "tr",
        "trim",
        "B1",
        vec![
            ("surfaces", refs(&["body:sp"])),
            ("tool_type", choice("surface")),
            ("tool", refs(&["body:bk"])),
            ("keep", choice("outside")),
        ],
    );
    let rg = regen(&[sk, strip, wall, block, tr]);
    ok(&rg);
    let a = rg
        .bodies
        .iter()
        .find(|b| b.id == "sp")
        .unwrap()
        .shape
        .area()
        .unwrap();
    println!("trim by a solid: area {a:.3} (200 - 36 = 164)");
    assert!((a - 164.0).abs() < 1e-3);
}
