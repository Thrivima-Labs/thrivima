//! R7-A surface features through regeneration: knit, trim, offset, surface
//! fillet, boundary surface, fill and extend, with areas and volumes against
//! hand calculations and the structured reports agents read.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, to_json, Regen};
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
fn yes() -> ParamValue {
    ParamValue::Bool(true)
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

fn assert_rel(actual: f64, expected: f64, rel: f64) {
    let err = (actual - expected).abs() / expected.abs();
    assert!(
        err <= rel,
        "expected {expected}, got {actual} (rel err {err:e})"
    );
}

/// A sketch of line segments through the points (closed when `closed`).
fn lines(id: &str, order: &str, plane: &str, pts: &[[f64; 2]], closed: bool) -> Feature {
    let points: Vec<_> = pts
        .iter()
        .enumerate()
        .map(|(i, p)| json!({"id": format!("p{i}"), "x": p[0], "y": p[1]}))
        .collect();
    let n = if closed { pts.len() } else { pts.len() - 1 };
    let entities: Vec<_> = (0..n)
        .map(|i| json!({"type":"line","id": format!("l{i}"),"p1": format!("p{i}"),"p2": format!("p{}", (i + 1) % pts.len())}))
        .collect();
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

fn circle(id: &str, order: &str, plane: &str, r: f64) -> Feature {
    let g = json!({"points":[{"id":"k","x":0,"y":0}],"entities":[{"type":"circle","id":"c","center":"k","r":r}],"constraints":[]});
    feature(
        id,
        "sketch",
        order,
        vec![("plane", refs(&[plane])), ("geometry", ParamValue::Json(g))],
    )
}

fn sline(sk: &str, e: &str) -> String {
    format!("sline:{sk}:{e}")
}

/// A vertical wall y = 0, x in [-50, 50], z in [-20, 20] (4000 mm²).
fn wall() -> Vec<Feature> {
    vec![
        lines("ws", "A0", "plane:top", &[[-50.0, 0.0], [50.0, 0.0]], false),
        feature(
            "w",
            "surface_extrude",
            "A1",
            vec![
                ("curves", refs(&[&sline("ws", "l0")])),
                ("depth", expr("40 mm")),
                ("symmetric", yes()),
            ],
        ),
    ]
}

fn area(rg: &Regen, body: &str) -> f64 {
    rg.bodies
        .iter()
        .find(|b| b.id == body)
        .unwrap_or_else(|| panic!("no body {body}"))
        .shape
        .area()
        .unwrap()
}

fn free_edges(rg: &Regen, body: &str) -> Vec<String> {
    let j = to_json(rg, 0.0);
    let b = j["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == body)
        .unwrap()
        .clone();
    b["edges"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["free"] == true)
        .map(|e| e["ref"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn trim_a_wall_by_a_projected_circle_plane_and_points() {
    let mut fs = wall();
    fs.push(circle("cs", "B0", "plane:front", 10.0));
    let trim = |keep: &str, extra: Vec<(&str, ParamValue)>| {
        let mut params = vec![
            ("surfaces", refs(&["body:w"])),
            ("tool_type", choice("curve")),
            ("curves", refs(&[&sline("cs", "c")])),
            ("keep", choice(keep)),
        ];
        params.extend(extra);
        feature("t", "trim", "B1", params)
    };
    let inside = regen(&[fs.clone(), vec![trim("inside", vec![])]].concat());
    ok(&inside);
    assert_rel(area(&inside, "w"), 100.0 * PI, 1e-9);
    let outside = regen(&[fs.clone(), vec![trim("outside", vec![])]].concat());
    assert_rel(area(&outside, "w"), 4000.0 - 100.0 * PI, 1e-9);
    // The report lists both pieces with a point on each; keeping by that point keeps that piece.
    let pieces = outside.status["t"].data.as_ref().unwrap()["pieces"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(pieces.len(), 2);
    let small = pieces
        .iter()
        .min_by(|a, b| {
            a["area_mm2"]
                .as_f64()
                .unwrap()
                .total_cmp(&b["area_mm2"].as_f64().unwrap())
        })
        .unwrap();
    assert_eq!(small["inside"], true);
    let pt = small["point_mm"].clone();
    let picked = regen(
        &[
            fs.clone(),
            vec![trim(
                "points",
                vec![("points", ParamValue::Json(json!([pt])))],
            )],
        ]
        .concat(),
    );
    assert_rel(area(&picked, "w"), 100.0 * PI, 1e-9);
    // A plane: keep the half above Top.
    let mut by_plane = wall();
    by_plane.push(feature(
        "t",
        "trim",
        "B1",
        vec![
            ("surfaces", refs(&["body:w"])),
            ("tool_type", choice("plane")),
            ("plane", refs(&["plane:top"])),
            ("keep", choice("front")),
        ],
    ));
    let rg = regen(&by_plane);
    ok(&rg);
    assert_rel(area(&rg, "w"), 2000.0, 1e-9);
    assert!(rg.bodies[0].shape.bounding_box().unwrap().unwrap().min[2] > -1e-6);
    // Nothing to keep: the error names the fix.
    let mut none = wall();
    none.push(feature(
        "t",
        "trim",
        "B1",
        vec![
            ("surfaces", refs(&["body:w"])),
            ("tool_type", choice("plane")),
            ("plane", refs(&["plane:top"])),
            ("keep", choice("inside")),
        ],
    ));
    let rg = regen(&none);
    assert_eq!(rg.status["t"].status, "error");
    assert!(rg.status["t"]
        .message
        .as_ref()
        .unwrap()
        .contains("closed tool"));
}

#[test]
fn walls_and_fills_knit_into_a_solid_box() {
    let fs = vec![
        lines(
            "s",
            "A0",
            "plane:top",
            &[[0.0, 0.0], [20.0, 0.0], [20.0, 10.0], [0.0, 10.0]],
            true,
        ),
        feature(
            "tube",
            "surface_extrude",
            "A1",
            vec![
                (
                    "curves",
                    refs(&[
                        &sline("s", "l0"),
                        &sline("s", "l1"),
                        &sline("s", "l2"),
                        &sline("s", "l3"),
                    ]),
                ),
                ("depth", expr("5 mm")),
            ],
        ),
    ];
    let rg = regen(&fs);
    ok(&rg);
    let free = free_edges(&rg, "tube");
    assert_eq!(free.len(), 8, "{free:?}");
    let bottom: Vec<&str> = free
        .iter()
        .map(String::as_str)
        .filter(|e| !e.contains("#2"))
        .collect();
    // Edges of the top and bottom loops: split them by height through the regen's own descriptors.
    let body = rg.bodies.iter().find(|b| b.id == "tube").unwrap();
    let names = gc_features::regen::edge_names(body);
    let descs = body.shape.edges().unwrap();
    let loop_at = |z: f64| -> Vec<String> {
        free.iter()
            .filter(|r| {
                let i = names
                    .iter()
                    .position(|n| format!("edge:{n}") == **r)
                    .unwrap();
                (descs[i].mid[2] - z).abs() < 1e-6
            })
            .cloned()
            .collect()
    };
    let (lo, hi) = (loop_at(0.0), loop_at(5.0));
    assert_eq!((lo.len(), hi.len()), (4, 4), "{bottom:?}");
    let lo_r: Vec<&str> = lo.iter().map(String::as_str).collect();
    let hi_r: Vec<&str> = hi.iter().map(String::as_str).collect();
    let mut all = fs.clone();
    all.push(feature(
        "f1",
        "fill",
        "B0",
        vec![("edges", refs(&lo_r)), ("continuity", choice("contact"))],
    ));
    all.push(feature(
        "f2",
        "fill",
        "B1",
        vec![("edges", refs(&hi_r)), ("continuity", choice("contact"))],
    ));
    // Open knit first: the report gives the free edges, and asking for a solid warns.
    let mut open = all.clone();
    open.truncate(3);
    open.push(feature(
        "k",
        "knit",
        "C0",
        vec![
            ("surfaces", refs(&["body:tube", "body:f1"])),
            ("solid", yes()),
        ],
    ));
    let rg = regen(&open);
    assert_eq!(rg.status["k"].status, "warning");
    let data = rg.status["k"].data.as_ref().unwrap();
    assert_eq!(data["closed"], false);
    assert_eq!(data["free_edges"].as_array().unwrap().len(), 4);
    assert!((data["open_length_mm"].as_f64().unwrap() - 60.0).abs() < 1e-6);
    // Closed: a solid of exactly 20 × 10 × 5.
    all.push(feature(
        "k",
        "knit",
        "C0",
        vec![
            ("surfaces", refs(&["body:tube", "body:f1", "body:f2"])),
            ("solid", yes()),
        ],
    ));
    let rg = regen(&all);
    ok(&rg);
    assert_eq!(rg.bodies.len(), 1, "the three surfaces became one part");
    let b = &rg.bodies[0];
    assert_eq!(b.id, "tube", "the first surface keeps its id");
    assert_rel(b.shape.volume().unwrap(), 1000.0, 1e-6);
    let data = rg.status["k"].data.as_ref().unwrap();
    assert_eq!(
        (data["closed"].clone(), data["solid"].clone()),
        (json!(true), json!(true))
    );
    let fill_dev = rg.status["f1"].data.as_ref().unwrap()["deviation_mm"]
        .as_f64()
        .unwrap();
    assert!(fill_dev < 1e-4, "{fill_dev}");
}

#[test]
fn offset_a_cylinder_surface_and_refuse_past_its_radius() {
    // The side face of a solid cylinder r 10, h 20 (surface extrudes of sketch arcs are faceted).
    let cs = circle("cs", "A0", "plane:top", 10.0);
    let probe = regen(std::slice::from_ref(&cs));
    let region = format!("region:cs:{}", probe.sketches["cs"].regions[0].id);
    let ex = feature(
        "cyl",
        "extrude",
        "A1",
        vec![
            ("profiles", refs(&[&region])),
            ("depth", expr("20 mm")),
            ("operation", choice("new")),
        ],
    );
    let fs = vec![cs, ex];
    let rg = regen(&fs);
    let b = &rg.bodies[0];
    let side = b
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == gc_occt::SurfaceType::Cylinder)
        .unwrap();
    let side_ref = format!("face:{}", b.faces[side.index as usize]);
    let off = |d: &str| {
        feature(
            "o",
            "offset_surface",
            "B0",
            vec![("surfaces", refs(&[&side_ref])), ("distance", expr(d))],
        )
    };
    for (d, r) in [("2 mm", 12.0), ("-3 mm", 7.0), ("0 mm", 10.0)] {
        let rg = regen(&[fs.clone(), vec![off(d)]].concat());
        ok(&rg);
        assert_eq!(rg.bodies.len(), 2, "the original stays");
        assert_rel(area(&rg, "o"), 2.0 * PI * r * 20.0, 1e-6);
    }
    // Which side is "inside" depends on the face orientation; one of ±12 mm must collapse.
    let fails: Vec<String> = ["12 mm", "-12 mm"]
        .iter()
        .map(|d| regen(&[fs.clone(), vec![off(d)]].concat()))
        .filter(|rg| rg.status["o"].status == "error")
        .map(|rg| rg.status["o"].message.clone().unwrap())
        .collect();
    assert_eq!(fails.len(), 1, "{fails:?}");
    assert!(fails[0].contains("radius of 10.0000 mm"), "{}", fails[0]);
}

#[test]
fn surface_fillet_between_a_floor_and_a_wall() {
    let fs = vec![
        lines(
            "fs",
            "A0",
            "plane:front",
            &[[-20.0, 0.0], [20.0, 0.0]],
            false,
        ),
        feature(
            "floor",
            "surface_extrude",
            "A1",
            vec![
                ("curves", refs(&[&sline("fs", "l0")])),
                ("depth", expr("40 mm")),
                ("symmetric", yes()),
            ],
        ),
        lines("ws", "A2", "plane:top", &[[0.0, -20.0], [0.0, 20.0]], false),
        feature(
            "wall",
            "surface_extrude",
            "A3",
            vec![
                ("curves", refs(&[&sline("ws", "l0")])),
                ("depth", expr("40 mm")),
                ("symmetric", yes()),
            ],
        ),
    ];
    let rg = regen(&fs);
    ok(&rg);
    for trim in [true, false] {
        let mut all = fs.clone();
        all.push(feature(
            "sf",
            "surface_fillet",
            "B0",
            vec![
                ("side1", refs(&["body:floor"])),
                ("side2", refs(&["body:wall"])),
                ("radius", expr("5 mm")),
                ("trim", ParamValue::Bool(trim)),
            ],
        ));
        let rg = regen(&all);
        ok(&rg);
        let round: f64 = rg
            .bodies
            .iter()
            .flat_map(|b| b.shape.faces().unwrap())
            .filter(|f| f.surface == gc_occt::SurfaceType::Cylinder)
            .map(|f| f.area)
            .sum();
        // A quarter cylinder r 5 along the 40 mm the floor and wall share.
        assert_rel(round, 0.25 * 2.0 * PI * 5.0 * 40.0, 1e-6);
        assert_eq!(rg.bodies.len(), if trim { 1 } else { 3 });
    }
}

#[test]
fn boundary_surface_in_one_and_two_directions() {
    // Two directions: the four sides of a 10 × 10 square on Top.
    let sq = lines(
        "s",
        "A0",
        "plane:top",
        &[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]],
        true,
    );
    let b = feature(
        "b",
        "boundary_surface",
        "A1",
        vec![
            ("direction1", refs(&[&sline("s", "l0"), &sline("s", "l2")])),
            ("direction2", refs(&[&sline("s", "l1"), &sline("s", "l3")])),
        ],
    );
    let rg = regen(&[sq, b]);
    ok(&rg);
    assert_rel(area(&rg, "b"), 100.0, 1e-6);
    assert!(
        rg.status["b"].data.as_ref().unwrap()["deviation_mm"]
            .as_f64()
            .unwrap()
            < 1e-4
    );
    // One direction: through two parallel lines 10 apart and 5 up (a ruled plane, 10 × √125).
    let l1 = lines("a", "A0", "plane:top", &[[0.0, 0.0], [10.0, 0.0]], false);
    let mut l2 = lines("c", "A1", "plane:top", &[[0.0, 10.0], [10.0, 10.0]], false);
    l2.params.insert("plane".into(), refs(&["feature:pl"]));
    let pl = feature(
        "pl",
        "plane",
        "A05",
        vec![
            ("reference", refs(&["plane:top"])),
            ("offset", expr("5 mm")),
        ],
    );
    let b = feature(
        "b",
        "boundary_surface",
        "A2",
        vec![("direction1", refs(&[&sline("a", "l0"), &sline("c", "l0")]))],
    );
    let rg = regen(&[l1, pl, l2, b]);
    ok(&rg);
    assert_rel(area(&rg, "b"), 10.0 * 125f64.sqrt(), 1e-6);
}

#[test]
fn extend_a_wall_past_its_top_edge() {
    let mut fs = wall();
    let rg = regen(&fs);
    let body = &rg.bodies[0];
    let names = gc_features::regen::edge_names(body);
    let descs = body.shape.edges().unwrap();
    let top = descs
        .iter()
        .position(|d| (d.mid[2] - 20.0).abs() < 1e-6)
        .unwrap();
    let top_ref = format!("edge:{}", names[top]);
    assert!(free_edges(&rg, "w").contains(&top_ref));
    fs.push(feature(
        "x",
        "extend_surface",
        "B0",
        vec![
            ("edges", refs(&[&top_ref])),
            ("distance", expr("5 mm")),
            ("shape", choice("linear")),
        ],
    ));
    let rg = regen(&fs);
    ok(&rg);
    assert_rel(area(&rg, "w"), 4500.0, 1e-9);
}

/// The computer-mouse showcase (the MCP e2e builds the same tree): side walls
/// lofted between two outlines, a top lofted through three splines, a mutual
/// trim, a flat fill underneath, a knit into a solid, a 2 mm shell open at
/// the bottom and a fillet along the top seam.
fn mouse_features() -> Vec<Feature> {
    // A 120 × 64 outline with R20 corners, at z = 0 and on a plane at z = 50.
    let outline = |id: &str, order: &str, plane: &str| {
        let pts = [
            ("a", -40.0, -32.0),
            ("b", 40.0, -32.0),
            ("c", 60.0, -12.0),
            ("d", 60.0, 12.0),
            ("e", 40.0, 32.0),
            ("f", -40.0, 32.0),
            ("g", -60.0, 12.0),
            ("h", -60.0, -12.0),
            ("k1", 40.0, -12.0),
            ("k2", 40.0, 12.0),
            ("k3", -40.0, 12.0),
            ("k4", -40.0, -12.0),
        ];
        let g = json!({
            "points": pts.iter().map(|(i, x, y)| json!({"id": i, "x": x, "y": y})).collect::<Vec<_>>(),
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"}, {"type":"arc","id":"a1","center":"k1","start":"b","end":"c"},
                {"type":"line","id":"l2","p1":"c","p2":"d"}, {"type":"arc","id":"a2","center":"k2","start":"d","end":"e"},
                {"type":"line","id":"l3","p1":"e","p2":"f"}, {"type":"arc","id":"a3","center":"k3","start":"f","end":"g"},
                {"type":"line","id":"l4","p1":"g","p2":"h"}, {"type":"arc","id":"a4","center":"k4","start":"h","end":"a"}
            ],
            "constraints": []
        });
        feature(
            id,
            "sketch",
            order,
            vec![("plane", refs(&[plane])), ("geometry", ParamValue::Json(g))],
        )
    };
    let ids = ["l1", "a1", "l2", "a2", "l3", "a3", "l4", "a4"];
    let all = |sk: &str| ids.iter().map(|e| sline(sk, e)).collect::<Vec<_>>();
    let section = |id: &str, order: &str, plane: &str, h: f64, s: f64| {
        let g = json!({
            "points": [{"id":"p","x":-45,"y":s},{"id":"q","x":0,"y":h},{"id":"r","x":45,"y":s}],
            "entities": [{"type":"spline","id":"s","points":["p","q","r"],"degree":3,"interpolate":true}],
            "constraints": []
        });
        feature(
            id,
            "sketch",
            order,
            vec![("plane", refs(&[plane])), ("geometry", ParamValue::Json(g))],
        )
    };
    let plane = |id: &str, order: &str, from: &str, d: &str| {
        feature(
            id,
            "plane",
            order,
            vec![("reference", refs(&[from])), ("offset", expr(d))],
        )
    };
    let low: Vec<String> = all("o1");
    let high: Vec<String> = all("o2");
    let walls: Vec<&str> = low.iter().chain(&high).map(String::as_str).collect();
    vec![
        outline("o1", "A0", "plane:top"),
        plane("pz", "A1", "plane:top", "50 mm"),
        outline("o2", "A2", "feature:pz"),
        feature(
            "walls",
            "boundary_surface",
            "A3",
            vec![("direction1", refs(&walls))],
        ),
        plane("pb", "B0", "plane:right", "-70 mm"),
        plane("pf", "B1", "plane:right", "70 mm"),
        section("sb", "B2", "feature:pb", 30.0, 10.0),
        section("sm", "B3", "plane:right", 40.0, 14.0),
        section("sf", "B4", "feature:pf", 22.0, 8.0),
        feature(
            "top",
            "boundary_surface",
            "B5",
            vec![(
                "direction1",
                refs(&[&sline("sb", "s"), &sline("sm", "s"), &sline("sf", "s")]),
            )],
        ),
        feature(
            "trim",
            "trim",
            "C0",
            vec![
                ("surfaces", refs(&["body:walls", "body:top"])),
                ("tool_type", choice("mutual")),
                ("keep", choice("points")),
                ("points", ParamValue::Json(json!([[0, -32, 1], [0, 0, 45]]))),
            ],
        ),
    ]
}

#[test]
fn computer_mouse_shell() {
    let fs = mouse_features();
    let rg = regen(&fs);
    ok(&rg);
    assert_eq!(
        rg.bodies.len(),
        1,
        "walls and top trimmed and knitted into one surface"
    );
    let free = free_edges(&rg, "walls");
    let body = &rg.bodies[0];
    let names = gc_features::regen::edge_names(body);
    let descs = body.shape.edges().unwrap();
    let bottom: Vec<String> = free
        .iter()
        .filter(|r| {
            let i = names
                .iter()
                .position(|n| format!("edge:{n}") == **r)
                .unwrap();
            descs[i].mid[2].abs() < 1e-6
        })
        .cloned()
        .collect();
    assert_eq!(
        bottom.len(),
        free.len(),
        "only the bottom is open: {free:?}"
    );
    let mut all = fs.clone();
    all.push(feature(
        "base",
        "fill",
        "D0",
        vec![
            (
                "edges",
                refs(&bottom.iter().map(String::as_str).collect::<Vec<_>>()),
            ),
            ("continuity", choice("contact")),
        ],
    ));
    all.push(feature(
        "k",
        "knit",
        "D1",
        vec![
            ("surfaces", refs(&["body:walls", "body:base"])),
            ("solid", yes()),
        ],
    ));
    let rg = regen(&all);
    ok(&rg);
    assert_eq!(rg.bodies.len(), 1);
    assert_eq!(rg.bodies[0].kind, gc_features::regen::BodyKind::Solid);
    assert_eq!(rg.bodies[0].name, "Part 1", "a knitted solid is a part");
    let solid = rg.bodies[0].shape.volume().unwrap();
    // Footprint area × a height between the lowest and highest crown.
    let foot = 120.0 * 64.0 - (4.0 - PI) * 400.0;
    assert!(solid > foot * 15.0 && solid < foot * 40.0, "{solid}");
    // The top piece kept by the trim keeps the top's own face name.
    let top_face = rg.bodies[0]
        .faces
        .iter()
        .find(|n| n.starts_with("top."))
        .unwrap()
        .clone();
    assert_eq!(top_face, "top.surf.0");
    // Round the seam, then shell (2 mm, open underneath). OCCT's join offset fails on this B-spline
    // top (it is only C0 inside); gc-occt's shell then thickens the skin face by face, which gives the
    // right wall because the rounded skin is smooth and the opening square to it. (Shelling before
    // the round is refused: face by face, the sharp seam made a wall that ran through itself.)
    all.push(feature(
        "fil",
        "fillet",
        "D2",
        vec![
            ("edges", refs(&[&format!("face:{top_face}")])),
            ("radius", expr("3 mm")),
        ],
    ));
    all.push(feature(
        "sh",
        "shell",
        "D3",
        vec![
            ("faces", refs(&["face:base.patch"])),
            ("thickness", expr("2 mm")),
        ],
    ));
    let rg = regen(&all);
    ok(&rg);
    let repair = &rg.status["sh"]
        .data
        .as_ref()
        .expect("the shell records its repair")["repairs"][0]["repair"];
    assert!(
        repair
            .as_str()
            .unwrap()
            .ends_with("rebuilt with the open skin thickened face by face"),
        "{repair}"
    );
    let shell = rg.bodies[0].shape.volume().unwrap();
    assert!(shell > 0.0 && shell < solid * 0.4, "{shell} vs {solid}");
    // The repaired body is the shell: every point of it is on the rounded skin or 2 mm inside it.
    let mut rounded = all.clone();
    rounded.pop();
    let rounded = regen(&rounded);
    let skin = &rounded.bodies[0];
    let open = skin.faces.iter().position(|n| n == "base.patch").unwrap() as u32;
    let kept: Vec<u32> = (0..skin.faces.len() as u32)
        .filter(|k| *k != open)
        .collect();
    let m = rg.bodies[0].shape.mesh(0.5, 0.3).unwrap();
    let (mut on_skin, mut inside) = (0, 0);
    for p in m.positions.chunks(3).step_by(3) {
        let p = [p[0] as f64, p[1] as f64, p[2] as f64];
        let d = kept
            .iter()
            .map(|k| skin.shape.face_distance_to_point(*k, p).unwrap().distance)
            .fold(f64::MAX, f64::min);
        if d < 1e-3 {
            on_skin += 1;
        } else {
            assert!((d - 2.0).abs() < 1e-3, "{p:?} is {d} mm from the skin");
            inside += 1;
        }
    }
    assert!(on_skin > 50 && inside > 50, "{on_skin} {inside}");
    eprintln!("mouse: solid {solid:.1} mm3, shelled {shell:.1} mm3");
}

#[test]
fn trim_by_points_without_points_still_lists_the_pieces() {
    let mut fs = wall();
    fs.push(circle("cs", "B0", "plane:front", 10.0));
    fs.push(feature(
        "t",
        "trim",
        "B1",
        vec![
            ("surfaces", refs(&["body:w"])),
            ("tool_type", choice("curve")),
            ("curves", refs(&[&sline("cs", "c")])),
            ("keep", choice("points")),
        ],
    ));
    let rg = regen(&fs);
    let st = &rg.status["t"];
    assert_eq!(st.status, "error");
    assert!(
        st.message.as_ref().unwrap().contains("none are picked"),
        "{st:?}"
    );
    assert_eq!(
        st.data.as_ref().unwrap()["pieces"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[path = "common/incremental.rs"]
mod incremental;

fn doc_of(fs: &[Feature]) -> Document {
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
    d
}

/// Incremental regeneration equals a full rebuild for surfaces (lofted and
/// extruded walls, trims, knitting into one surface) and for direct edits on
/// an OpenSCAD part (move, offset and replace faces, a fillet deleted again).
#[test]
fn incremental_matches_full_rebuild_surfaces_and_direct_edits() {
    let fs = mouse_features();
    ok(&regen(&fs));
    incremental::check(&doc_of(&fs), "t", &[]);

    let scad = feature("base", "scad", "A", vec![("source", ParamValue::Text("difference(){cube([20,20,10]); translate([10,10,-1]) cylinder(r=1.5,h=12,$fn=64);}".into())), ("operation", choice("new"))]);
    let rg = regen(std::slice::from_ref(&scad));
    let b = &rg.bodies[0];
    let descs = b.face_descriptors();
    let face = |pred: &dyn Fn(&gc_occt::FaceDescriptor) -> bool| {
        format!(
            "face:{}",
            b.faces[descs.iter().position(pred).expect("face")]
        )
    };
    let top = face(&|d| d.centroid[2] > 9.99 && d.surface == gc_occt::SurfaceType::Plane);
    let side = face(&|d| d.centroid[0] > 19.99);
    let edge = format!("edge:{}", gc_features::regen::edge_names(b)[0]);
    let fs = vec![
        scad.clone(),
        feature(
            "m",
            "move_face",
            "B",
            vec![("faces", refs(&[&top])), ("distance", expr("5 mm"))],
        ),
        feature(
            "o",
            "offset_face",
            "C",
            vec![("faces", refs(&[&side])), ("distance", expr("2 mm"))],
        ),
        feature(
            "fi",
            "fillet",
            "D",
            vec![("edges", refs(&[&edge])), ("radius", expr("2 mm"))],
        ),
        feature(
            "p",
            "plane",
            "E",
            vec![
                ("reference", refs(&["plane:top"])),
                ("offset", expr("12 mm")),
            ],
        ),
        feature(
            "r",
            "replace_face",
            "F",
            vec![("faces", refs(&[&top])), ("target", refs(&["feature:p"]))],
        ),
    ];
    let rg = regen(&fs);
    assert!(
        rg.status.values().all(|s| s.status != "error"),
        "{:?}",
        rg.status
    );
    incremental::check(&doc_of(&fs), "t", &[]);
}
