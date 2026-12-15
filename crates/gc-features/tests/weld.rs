//! Weldments (R7-C): library profiles, trim/extend, coping, end caps,
//! gussets, weld beads and the cut list, checked against hand calculations;
//! and design tables (feature overrides per configuration).

use gc_core::configs::override_key;
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate_config, to_json, Regen};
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

fn doc_of(ps: PartStudio) -> Document {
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

fn studio(features: &[Feature]) -> PartStudio {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f.clone());
    }
    ps
}

fn regen(fs: &[Feature]) -> Regen {
    regenerate_config(&doc_of(studio(fs)), "t", None, None).unwrap()
}

fn ok(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
}

fn vol(rg: &Regen, id: &str) -> f64 {
    rg.bodies
        .iter()
        .find(|b| b.id == id)
        .unwrap_or_else(|| panic!("no body {id}"))
        .shape
        .volume()
        .unwrap()
}

/// A 3D sketch of straight lines between named points.
fn lines3(
    id: &str,
    order: &str,
    points: &[(&str, [f64; 3])],
    lines: &[(&str, &str, &str)],
) -> Feature {
    let pts: Vec<_> = points
        .iter()
        .map(|(n, p)| json!({"id": n, "x": p[0], "y": p[1], "z": p[2]}))
        .collect();
    let ents: Vec<_> = lines
        .iter()
        .map(|(n, a, b)| json!({"id": n, "type": "line", "points": [a, b]}))
        .collect();
    feature(
        id,
        "sketch3d",
        order,
        vec![(
            "geometry",
            ParamValue::Json(json!({"points": pts, "entities": ents, "constraints": []})),
        )],
    )
}

fn frame(id: &str, order: &str, path: &[String], params: Vec<(&str, ParamValue)>) -> Feature {
    let mut p = vec![("path", ParamValue::Refs(path.to_vec()))];
    p.extend(params);
    feature(id, "frame", order, p)
}

/// EN 10219 SHS b × b × t with outside radius 2t and inside t.
fn shs_area(b: f64, t: f64) -> f64 {
    b * b - (b - 2.0 * t).powi(2) - (4.0 - PI) * ((2.0 * t).powi(2) - t * t)
}

/// The 20-series T-slot section: a 20 mm square less four B-type 6 slots and the bore.
fn area_2020() -> f64 {
    let slot = [
        [3.1, 10.0],
        [3.1, 8.2],
        [5.65, 8.2],
        [5.65, 6.4],
        [3.0, 3.75],
        [-3.0, 3.75],
        [-5.65, 6.4],
        [-5.65, 8.2],
        [-3.1, 8.2],
        [-3.1, 10.0],
    ];
    let notch = (0..slot.len()).map(|i| {
        let (a, b) = (slot[i], slot[(i + 1) % slot.len()]);
        a[0] * b[1] - b[0] * a[1]
    });
    let notch = notch.sum::<f64>().abs() / 2.0;
    400.0 - 4.0 * notch - PI * 2.1 * 2.1
}

#[test]
fn library_members_have_the_tables_section_area() {
    let s = lines3(
        "s",
        "A",
        &[("a", [0.0, 0.0, 0.0]), ("b", [500.0, 0.0, 0.0])],
        &[("l", "a", "b")],
    );
    for (profile, key, size, area) in [
        ("shs", "shs_size", "40x40x3", shs_area(40.0, 3.0)),
        (
            "ibeam",
            "ibeam_size",
            "IPE 100",
            2.0 * 55.0 * 5.7 + (100.0 - 11.4) * 4.1 + 4.0 * (1.0 - PI / 4.0) * 49.0,
        ),
        (
            "chs",
            "chs_size",
            "33.7x2.6",
            PI * (16.85f64.powi(2) - 14.25f64.powi(2)),
        ),
    ] {
        let f = frame(
            "fm",
            "B",
            &["curve:s:l".into()],
            vec![("profile", choice(profile)), (key, choice(size))],
        );
        let rg = regen(&[s.clone(), f]);
        ok(&rg);
        let v = vol(&rg, "fm.m0");
        assert!(
            (v - area * 500.0).abs() / v < 1e-9,
            "{profile}: {v} vs {}",
            area * 500.0
        );
        let m = &to_json(&rg, 0.0)["members"]["fm.m0"];
        assert_eq!(m["length"], 500.0);
        assert_eq!(m["segment"], "curve:s:l");
        assert!(
            rg.bodies[0].faces.contains(&"fm.m0.end".to_string()),
            "{:?}",
            rg.bodies[0].faces
        );
    }
}

#[test]
fn pierce_point_and_mirror_move_the_profile() {
    let s = lines3(
        "s",
        "A",
        &[("a", [0.0, 0.0, 0.0]), ("b", [100.0, 0.0, 0.0])],
        &[("l", "a", "b")],
    );
    let f = frame(
        "fm",
        "B",
        &["curve:s:l".into()],
        vec![
            ("profile", choice("flat")),
            ("flat_size", choice("40x5")),
            ("pierce", choice("bottom_left")),
        ],
    );
    let rg = regen(&[s, f]);
    ok(&rg);
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    // The profile's bottom-left corner sits on the line: the bar lies to one side of it.
    let across: Vec<f64> = (0..3).map(|i| bb.max[i] - bb.min[i]).collect();
    assert!((across[0] - 100.0).abs() < 1e-6);
    assert!(bb.min[1].abs() < 1e-6 || bb.max[1].abs() < 1e-6, "{bb:?}");
    assert!(bb.min[2].abs() < 1e-6 || bb.max[2].abs() < 1e-6, "{bb:?}");
}

/// The 3D printer frame: 4 uprights 400 high, 8 rails between them at
/// z = 20 and 380, trimmed to the uprights; two corner gussets and two caps.
fn printer() -> Vec<Feature> {
    let c = [[0.0, 0.0], [400.0, 0.0], [400.0, 400.0], [0.0, 400.0]];
    let mut pts = Vec::new();
    for (i, q) in c.iter().enumerate() {
        pts.push((format!("b{i}"), [q[0], q[1], 0.0]));
        pts.push((format!("t{i}"), [q[0], q[1], 400.0]));
        pts.push((format!("l{i}"), [q[0], q[1], 20.0]));
        pts.push((format!("h{i}"), [q[0], q[1], 380.0]));
    }
    let mut lines = Vec::new();
    for i in 0..4 {
        let j = (i + 1) % 4;
        lines.push((format!("u{i}"), format!("b{i}"), format!("t{i}")));
        lines.push((format!("rl{i}"), format!("l{i}"), format!("l{j}")));
        lines.push((format!("rh{i}"), format!("h{i}"), format!("h{j}")));
    }
    let p: Vec<(&str, [f64; 3])> = pts.iter().map(|(n, q)| (n.as_str(), *q)).collect();
    let l: Vec<(&str, &str, &str)> = lines
        .iter()
        .map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str()))
        .collect();
    let up: Vec<String> = (0..4).map(|i| format!("curve:s:u{i}")).collect();
    let rails: Vec<String> = (0..4)
        .flat_map(|i| [format!("curve:s:rl{i}"), format!("curve:s:rh{i}")])
        .collect();
    let rail_bodies: Vec<String> = (0..8).map(|k| format!("body:rails.m{k}")).collect();
    let up_bodies: Vec<String> = (0..4).map(|k| format!("body:ups.m{k}")).collect();
    vec![
        lines3("s", "A", &p, &l),
        frame(
            "ups",
            "B",
            &up,
            vec![("profile", choice("2020")), ("corner", choice("none"))],
        ),
        frame(
            "rails",
            "C",
            &rails,
            vec![("profile", choice("2020")), ("corner", choice("none"))],
        ),
        feature(
            "trim",
            "trim_extend",
            "D",
            vec![
                ("members", ParamValue::Refs(rail_bodies)),
                ("bodies", ParamValue::Refs(up_bodies)),
            ],
        ),
        feature(
            "g1",
            "gusset",
            "E",
            vec![
                ("members", refs(&["body:rails.m0", "body:ups.m0"])),
                ("d1", expr("30 mm")),
                ("d2", expr("30 mm")),
                ("thickness", expr("3 mm")),
                ("chamfer", expr("0 mm")),
            ],
        ),
        feature(
            "g2",
            "gusset",
            "F",
            vec![
                ("members", refs(&["body:rails.m1", "body:ups.m1"])),
                ("d1", expr("30 mm")),
                ("d2", expr("30 mm")),
                ("thickness", expr("3 mm")),
                ("chamfer", expr("0 mm")),
            ],
        ),
        feature(
            "caps",
            "end_cap",
            "G",
            vec![
                ("faces", refs(&["face:ups.m0.end", "face:ups.m2.end"])),
                ("thickness", expr("3 mm")),
            ],
        ),
    ]
}

#[test]
fn printer_frame_cut_list_gussets_and_caps() {
    let rg = regen(&printer());
    ok(&rg);
    let j = to_json(&rg, 0.0);
    let m = j["members"].as_object().unwrap();
    let frame_members: Vec<(&String, f64)> = m
        .iter()
        .filter(|(_, v)| v["kind"] == "member")
        .map(|(k, v)| (k, v["length"].as_f64().unwrap()))
        .collect();
    assert_eq!(frame_members.len(), 12);
    let ups = frame_members
        .iter()
        .filter(|(k, _)| k.starts_with("ups"))
        .map(|x| x.1)
        .collect::<Vec<_>>();
    let rails = frame_members
        .iter()
        .filter(|(k, _)| k.starts_with("rails"))
        .map(|x| x.1)
        .collect::<Vec<_>>();
    assert_eq!(ups, vec![400.0; 4]);
    assert_eq!(
        rails,
        vec![380.0; 8],
        "rails stop at the uprights' faces (400 − 2 × 10)"
    );
    assert_eq!(m["rails.m0"]["trimmed_by"], json!(["trim"]));
    let a = area_2020();
    for k in 0..8 {
        let v = vol(&rg, &format!("rails.m{k}"));
        assert!((v - a * 380.0).abs() / v < 1e-9, "rail {k}: {v}");
    }
    // Gussets: half of 30 × 30, 3 thick; caps: the 20 × 20 hull, 3 thick.
    assert!((vol(&rg, "g1.g") - 1350.0).abs() < 1e-6);
    assert!((vol(&rg, "g2.g") - 1350.0).abs() < 1e-6);
    assert!((vol(&rg, "caps.c0") - 1200.0).abs() < 1e-6);
    let cap = rg
        .bodies
        .iter()
        .find(|b| b.id == "caps.c0")
        .unwrap()
        .shape
        .bounding_box()
        .unwrap()
        .unwrap();
    assert!(
        (cap.min[2] - 400.0).abs() < 1e-6 && (cap.max[2] - 403.0).abs() < 1e-6,
        "{cap:?}"
    );
    assert_eq!(m["caps.c1"]["kind"], "end_cap");
    assert_eq!(m["g1.g"]["designation"], "PL 3 mm");
    // Nothing overlaps: the total is the sum of the parts.
    let total: f64 = rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum();
    let want = a * (4.0 * 400.0 + 8.0 * 380.0) + 2.0 * 1350.0 + 2.0 * 1200.0;
    assert!((total - want).abs() / want < 1e-9, "{total} vs {want}");
}

/// The welded table: an 800 × 500 apron of SHS 40×40×3 at z = 700, mitred;
/// four legs trimmed up to it; a stretcher coped between two legs.
fn table() -> Vec<Feature> {
    let c = [[0.0, 0.0], [800.0, 0.0], [800.0, 500.0], [0.0, 500.0]];
    let mut pts: Vec<(String, [f64; 3])> = Vec::new();
    let mut lines = Vec::new();
    for (i, q) in c.iter().enumerate() {
        pts.push((format!("a{i}"), [q[0], q[1], 700.0]));
        pts.push((format!("f{i}"), [q[0], q[1], 0.0]));
        lines.push((
            format!("ap{i}"),
            format!("a{i}"),
            format!("a{}", (i + 1) % 4),
        ));
        lines.push((format!("leg{i}"), format!("f{i}"), format!("a{i}")));
    }
    pts.push(("s0".into(), [0.0, 0.0, 150.0]));
    pts.push(("s1".into(), [800.0, 0.0, 150.0]));
    lines.push(("st".into(), "s0".into(), "s1".into()));
    let p: Vec<(&str, [f64; 3])> = pts.iter().map(|(n, q)| (n.as_str(), *q)).collect();
    let l: Vec<(&str, &str, &str)> = lines
        .iter()
        .map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str()))
        .collect();
    let shs = || vec![("profile", choice("shs")), ("shs_size", choice("40x40x3"))];
    let mut legs = shs();
    legs.push(("corner", choice("none")));
    let mut st = shs();
    st.push(("corner", choice("none")));
    vec![
        lines3("s", "A", &p, &l),
        frame(
            "apron",
            "B",
            &(0..4).map(|i| format!("curve:s:ap{i}")).collect::<Vec<_>>(),
            shs(),
        ),
        frame(
            "legs",
            "C",
            &(0..4)
                .map(|i| format!("curve:s:leg{i}"))
                .collect::<Vec<_>>(),
            legs,
        ),
        feature(
            "lt",
            "trim_extend",
            "D",
            vec![
                (
                    "members",
                    refs(&[
                        "body:legs.m0",
                        "body:legs.m1",
                        "body:legs.m2",
                        "body:legs.m3",
                    ]),
                ),
                (
                    "bodies",
                    refs(&[
                        "body:apron.m0",
                        "body:apron.m1",
                        "body:apron.m2",
                        "body:apron.m3",
                    ]),
                ),
            ],
        ),
        frame("str", "E", &["curve:s:st".into()], st),
        feature(
            "cope",
            "trim_extend",
            "F",
            vec![
                ("members", refs(&["body:str.m0"])),
                ("type", choice("cope")),
                ("bodies", refs(&["body:legs.m0", "body:legs.m1"])),
            ],
        ),
        feature(
            "weld",
            "weld_bead",
            "G",
            vec![
                (
                    "members",
                    refs(&[
                        "body:legs.m0",
                        "body:legs.m1",
                        "body:legs.m2",
                        "body:legs.m3",
                        "body:apron.m0",
                        "body:apron.m1",
                        "body:apron.m2",
                        "body:apron.m3",
                    ]),
                ),
                ("size", expr("3 mm")),
            ],
        ),
    ]
}

#[test]
fn welded_table_mitred_trimmed_coped_and_welded() {
    let rg = regen(&table());
    ok(&rg);
    let j = to_json(&rg, 0.0);
    let m = &j["members"];
    // Apron: mitred, outside length 800 + 40 and 500 + 40.
    assert_eq!(m["apron.m0"]["length"], 840.0);
    assert_eq!(m["apron.m1"]["length"], 540.0);
    assert_eq!(m["apron.m0"]["angles"], json!([45.0, 45.0]));
    // Legs stop under the apron (700 − 20); the stretcher between the legs' faces (800 − 40).
    for k in 0..4 {
        assert_eq!(m[format!("legs.m{k}")]["length"], 680.0);
    }
    // Coped to the legs' outside: the stretcher's edges reach into the legs'
    // rounded corners (r = 2t = 6), so its stock is 800 − 2 × (20 − 6).
    assert!(
        (m["str.m0"]["length"].as_f64().unwrap() - 772.0).abs() < 1e-3,
        "{}",
        m["str.m0"]
    );
    let a = shs_area(40.0, 3.0);
    assert!((vol(&rg, "legs.m0") - a * 680.0).abs() / (a * 680.0) < 1e-9);
    let vs = vol(&rg, "str.m0");
    assert!(vs > a * 760.0 && vs < a * 772.0, "{vs}");
    // Weld beads, 3 mm fillets on the flats (40 − 2 × 6 = 28) of every
    // concave corner: each leg's two inner faces under the apron (its outer
    // faces sit under the apron's rounded edges) and the inside of each mitre.
    let data = rg.status["weld"].data.as_ref().unwrap();
    let total = data["total_length_mm"].as_f64().unwrap();
    assert!(
        (total - (4.0 * 2.0 * 28.0 + 4.0 * 28.0)).abs() < 1e-6,
        "{total} {data}"
    );
    let v = vol(&rg, "weld.w");
    assert!((v - 4.5 * total).abs() / v < 1e-9, "{v}");
    // The mitres are butt seams, listed but not filleted.
    assert!(data["butt_seam_mm"].as_f64().unwrap() > 0.0);
}

#[test]
fn design_table_overrides_params_and_suppression() {
    // A 60 × 40 plate (depth = t) with a 10 × 10 pocket 2 deep; five sizes.
    let plate = feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"a","x":0,"y":0},{"id":"b","x":60,"y":0},{"id":"c","x":60,"y":40},{"id":"d","x":0,"y":40},
                               {"id":"e","x":20,"y":10},{"id":"f","x":30,"y":10},{"id":"g","x":30,"y":20},{"id":"h","x":20,"y":20}],
                    "entities": [{"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                                 {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"},
                                 {"type":"line","id":"m1","p1":"e","p2":"f"},{"type":"line","id":"m2","p1":"f","p2":"g"},
                                 {"type":"line","id":"m3","p1":"g","p2":"h"},{"type":"line","id":"m4","p1":"h","p2":"e"}],
                    "constraints": []
                })),
            ),
        ],
    );
    let mut ps = studio(&[plate]);
    ps.variables.insert("t".into(), "5 mm".into());
    let mut d = doc_of(ps);
    let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("t").unwrap().kind else {
        panic!()
    };
    // Regions: the outer one with the pocket as a hole, and the pocket.
    let rg0 = regenerate_config(&doc_of(ps.clone()), "t", None, None).unwrap();
    let regions = &rg0.sketches["sk"].regions;
    let outer = regions
        .iter()
        .find(|r| !r.holes.is_empty())
        .unwrap()
        .id
        .clone();
    let inner = regions
        .iter()
        .find(|r| r.holes.is_empty())
        .unwrap()
        .id
        .clone();
    let both = vec![format!("region:sk:{outer}"), format!("region:sk:{inner}")];
    ps.features.insert(
        "ex".into(),
        feature(
            "ex",
            "extrude",
            "B",
            vec![("profiles", ParamValue::Refs(both)), ("depth", expr("t"))],
        ),
    );
    ps.features.insert(
        "pk".into(),
        feature(
            "pk",
            "extrude",
            "C",
            vec![
                (
                    "profiles",
                    ParamValue::Refs(vec![format!("region:sk:{inner}")]),
                ),
                ("operation", choice("remove")),
                ("depth", expr("2 mm")),
                ("flip", ParamValue::Bool(true)),
                ("end", choice("blind")),
            ],
        ),
    );
    // Rows: t and the pocket depth; the largest size drops the pocket.
    let rows = [
        ("XS", "3 mm", "1 mm", false),
        ("S", "4 mm", "1.5 mm", false),
        ("M", "5 mm", "2 mm", false),
        ("L", "6 mm", "3 mm", false),
        ("XL", "8 mm", "3 mm", true),
    ];
    for (name, t, depth, suppress) in rows {
        let c = ps.configurations.entry(name.into()).or_default();
        c.insert("t".into(), t.into());
        c.insert(override_key("pk", "depth"), depth.into());
        c.insert(override_key("pk", "suppressed"), suppress.to_string());
    }
    // Incremental regeneration equals a full rebuild in these configurations
    // (design-table overrides of parameters and suppression).
    incremental::check(&d, "t", &["S", "XL"]);
    for (name, t, depth, suppress) in rows {
        let rg = regenerate_config(&d, "t", None, Some(name)).unwrap();
        ok(&rg);
        let t: f64 = t.trim_end_matches(" mm").parse().unwrap();
        let depth: f64 = depth.trim_end_matches(" mm").parse().unwrap();
        let want = 60.0 * 40.0 * t - if suppress { 0.0 } else { 100.0 * depth };
        let v: f64 = rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum();
        assert!((v - want).abs() < 1e-6, "{name}: {v} vs {want}");
        assert_eq!(
            rg.status["pk"].message.as_deref() == Some("suppressed"),
            suppress,
            "{name}"
        );
    }
}

#[test]
fn round_and_intermittent_welds() {
    // A CHS 48.3 × 3.2 post standing on a 100 × 10 flat bar (top at z = 5).
    let s = lines3(
        "s",
        "A",
        &[
            ("a", [0.0, 0.0, 0.0]),
            ("b", [200.0, 0.0, 0.0]),
            ("c", [100.0, 0.0, 5.0]),
            ("d", [100.0, 0.0, 105.0]),
        ],
        &[("bar", "a", "b"), ("post", "c", "d")],
    );
    let bar = frame(
        "bar",
        "B",
        &["curve:s:bar".into()],
        vec![("profile", choice("flat")), ("flat_size", choice("100x10"))],
    );
    let post = frame(
        "post",
        "C",
        &["curve:s:post".into()],
        vec![("profile", choice("chs")), ("chs_size", choice("48.3x3.2"))],
    );
    let weld = |id: &str, extra: Vec<(&str, ParamValue)>| {
        let mut p = vec![
            ("members", refs(&["body:bar.m0", "body:post.m0"])),
            ("size", expr("4 mm")),
        ];
        p.extend(extra);
        feature(id, "weld_bead", "D", p)
    };
    let rg = regen(&[s.clone(), bar.clone(), post.clone(), weld("w", vec![])]);
    ok(&rg);
    // Pappus: the triangle (s²/2) about the post's axis at r + s/3.
    let r = 48.3 / 2.0;
    let want = 8.0 * 2.0 * PI * (r + 4.0 / 3.0);
    let v = vol(&rg, "w.w");
    let bb = rg
        .bodies
        .iter()
        .find(|b| b.id == "w.w")
        .unwrap()
        .shape
        .bounding_box()
        .unwrap();
    assert!(
        (v - want).abs() / want < 1e-6,
        "{v} vs {want} {bb:?} {:?}",
        rg.status["w"].data
    );
    // Intermittent 20 every 50 on the full circle (151.7 mm): 3 beads, centred.
    let rg = regen(&[
        s,
        bar,
        post,
        weld(
            "w",
            vec![
                ("intermittent", ParamValue::Bool(true)),
                ("length", expr("20 mm")),
                ("pitch", expr("50 mm")),
            ],
        ),
    ]);
    ok(&rg);
    let d = rg.status["w"].data.as_ref().unwrap();
    assert_eq!(d["welds"][0]["beads"], 3);
    assert!(
        (d["total_length_mm"].as_f64().unwrap() - 60.0).abs() < 1e-6,
        "{d}"
    );
    let v = vol(&rg, "w.w");
    let want = 8.0 * (60.0 / r) * (r + 4.0 / 3.0);
    assert!((v - want).abs() / want < 1e-6, "{v} vs {want}");
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration equals a full rebuild for a welded frame:
/// members, trims, end caps, gussets and the cut list.
#[test]
fn incremental_matches_full_rebuild_welded_frame() {
    let fs = printer();
    let d = doc_of(studio(&fs));
    ok(&regen(&fs));
    incremental::check(&d, "t", &[]);
}
