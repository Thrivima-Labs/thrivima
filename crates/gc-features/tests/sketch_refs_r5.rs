//! R5 F4 / F5 / F11: stable face-sketch origins, associative projected
//! geometry, and Hole on a whole sketch (or a circular edge).

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, to_json, vertex_names, Regen};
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

/// A w × 20 block outline on Top from the origin, with a Ø10 circle whose
/// centre stays 10 mm in from the right side and a lone point `h` at (10, 10).
fn block_sketch(with_circle: bool) -> serde_json::Value {
    let mut g = json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":40,"y":0},{"id":"c","x":40,"y":20},{"id":"d","x":0,"y":20},
            {"id":"h","x":10,"y":10}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": [
            {"type":"fix","p":"a","x":0,"y":0},{"type":"fix","p":"h","x":10,"y":10},
            {"type":"horizontal","line":"l1"},{"type":"horizontal","line":"l3"},
            {"type":"vertical","line":"l2"},{"type":"vertical","line":"l4"},
            {"type":"length","line":"l1","d":40,"expr":"w"},{"type":"length","line":"l2","d":20}
        ]
    });
    if with_circle {
        g["points"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"k","x":30,"y":10}));
        g["entities"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"circle","id":"c1","center":"k","r":5}));
        let cons = g["constraints"].as_array_mut().unwrap();
        cons.push(json!({"type":"h_distance","a":"k","b":"b","d":10}));
        cons.push(json!({"type":"v_distance","a":"a","b":"k","d":10}));
        cons.push(json!({"type":"radius","circle":"c1","r":5}));
    }
    g
}

fn block(with_circle: bool) -> Vec<Feature> {
    let region = if with_circle {
        "region:sk:l1+l2+l3+l4-c1"
    } else {
        "region:sk:l1+l2+l3+l4"
    };
    vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(block_sketch(with_circle))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![("profiles", refs(&[region])), ("depth", expr("10 mm"))],
        ),
    ]
}

fn doc(features: Vec<Feature>, w: &str) -> Document {
    let mut ps = PartStudio::default();
    ps.variables.insert("w".into(), w.into());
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

fn regen(fs: Vec<Feature>, w: &str) -> Regen {
    regenerate(&doc(fs, w), "t", None).unwrap()
}

fn close(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-6)
}

fn face_sketch(id: &str, order: &str, projected: bool, geometry: serde_json::Value) -> Feature {
    let mut params = vec![
        ("plane", refs(&["face:ex.end"])),
        ("geometry", ParamValue::Json(geometry)),
    ];
    if projected {
        params.push(("origin", choice("projected")));
    }
    feature(id, "sketch", order, params)
}

fn hole(id: &str, order: &str, points: &[&str]) -> Feature {
    hole_d(id, order, points, "3 mm")
}

fn hole_d(id: &str, order: &str, points: &[&str], dia: &str) -> Feature {
    feature(
        id,
        "hole",
        order,
        vec![
            ("points", refs(points)),
            ("type", choice("drilled")),
            ("diameter", expr(dia)),
            ("end", choice("through_all")),
        ],
    )
}

// ---------------------------------------------------------------- F4

#[test]
fn projected_origin_stays_put_when_the_face_changes() {
    let empty = json!({"points": [], "entities": [], "constraints": []});
    // Legacy (no `origin`) and projected sketches on the top face, with and
    // without a hole earlier in history and at two block lengths.
    let mut origins_legacy = Vec::new();
    let mut origins_projected = Vec::new();
    for (with_hole, w) in [(false, "40 mm"), (true, "40 mm"), (true, "60 mm")] {
        let mut fs = block(false);
        if with_hole {
            fs.push(hole("ho", "C", &["spoint:sk:h"]));
        }
        fs.push(face_sketch("legacy", "D", false, empty.clone()));
        fs.push(face_sketch("proj", "E", true, empty.clone()));
        let rg = regen(fs, w);
        assert!(
            rg.status.values().all(|s| s.status == "ok"),
            "{:?}",
            rg.status
        );
        let (l, p) = (rg.sketches["legacy"].frame, rg.sketches["proj"].frame);
        // Same axes; only the origin differs.
        assert_eq!((l.x, l.y, l.n), (p.x, p.y, p.n));
        assert!(close(&p.origin, &[0.0, 0.0, 10.0]), "{:?}", p.origin);
        // The legacy origin is the face centroid, as it always was.
        let j = to_json(&rg, 0.0);
        let centroid: Vec<f64> =
            serde_json::from_value(j["planes"]["face:ex.end"]["origin"].clone()).unwrap();
        assert!(
            close(&l.origin, &centroid),
            "{:?} vs {centroid:?}",
            l.origin
        );
        origins_legacy.push(l.origin);
        origins_projected.push(p.origin);
    }
    // The hole moves the centroid (old documents keep that behaviour)…
    assert!(
        (origins_legacy[0][0] - origins_legacy[1][0]).abs() > 0.01,
        "{origins_legacy:?}"
    );
    assert!(
        (origins_legacy[1][0] - origins_legacy[2][0]).abs() > 1.0,
        "{origins_legacy:?}"
    );
    // …the projected origin does not move.
    assert!(origins_projected
        .iter()
        .all(|o| close(o, &origins_projected[0])));
}

#[test]
fn projected_origin_on_a_plane_feature() {
    let mut fs = block(false);
    fs.push(feature(
        "pl",
        "plane",
        "C",
        vec![
            ("reference", refs(&["face:ex.end"])),
            ("offset", expr("5 mm")),
        ],
    ));
    fs.push(feature(
        "s",
        "sketch",
        "D",
        vec![
            ("plane", refs(&["feature:pl"])),
            ("origin", choice("projected")),
        ],
    ));
    let rg = regen(fs, "40 mm");
    assert_eq!(rg.status["s"].status, "ok", "{:?}", rg.status);
    assert!(
        close(&rg.sketches["s"].frame.origin, &[0.0, 0.0, 15.0]),
        "{:?}",
        rg.sketches["s"].frame
    );
    // The plane feature itself keeps its own (centroid-based) origin.
    assert!(rg.planes["pl"].origin[0] > 1.0);
}

// ---------------------------------------------------------------- F5

/// A sketch on the block's top face linking: line `pl` to the right top edge,
/// point `pc` to the hole edge's centre, circle `cc` to the hole edge, point
/// `pv` to the far right corner, and `pm` to an edge that does not exist.
/// Point `f` is dimensioned from projected points: x = pc.x + w/8, y = pv.y − 3.
fn projecting_sketch() -> serde_json::Value {
    json!({
        "points": [
            {"id":"r1","x":39,"y":1},{"id":"r2","x":39,"y":19},
            {"id":"pc","x":0,"y":0},{"id":"pcc","x":1,"y":1},{"id":"pv","x":0,"y":0},
            {"id":"pm","x":1,"y":2},{"id":"f","x":0,"y":0}
        ],
        "entities": [
            {"type":"line","id":"pl","p1":"r1","p2":"r2"},
            {"type":"circle","id":"cc","center":"pcc","r":3}
        ],
        "constraints": [
            {"type":"h_distance","a":"pc","b":"f","d":5,"expr":"w / 8"},
            {"type":"v_distance","a":"f","b":"pv","d":3}
        ],
        "projections": [
            {"ref":"edge:ex.end|ex.side.l2","line":"pl"},
            {"ref":"edge:ex.end|ex.side.c1","center":"pc"},
            {"ref":"edge:ex.end|ex.side.c1","circle":"cc"},
            {"ref":"vertex:ex.end|ex.side.l2|ex.side.l3","point":"pv"},
            {"ref":"edge:does.not|exist","center":"pm"}
        ]
    })
}

#[test]
fn projected_geometry_follows_the_model() {
    for (w, wv) in [("40 mm", 40.0), ("60 mm", 60.0)] {
        let mut fs = block(true);
        fs.push(face_sketch("s2", "C", true, projecting_sketch()));
        let rg = regen(fs, w);
        assert_eq!(rg.status["ex"].status, "ok", "{:?}", rg.status);
        let st = &rg.status["s2"];
        let msg = st.message.clone().unwrap_or_default();
        assert!(
            msg.contains("Projected edge no longer exists: edge:does.not|exist"),
            "{st:?}"
        );
        let sk = &rg.sketches["s2"];
        let pt = |id: &str| sk.point(id).unwrap();
        // Line ends follow the edge, paired with the nearer stored ends.
        assert!(close(&pt("r1"), &[wv, 0.0]), "{w}: r1 {:?}", pt("r1"));
        assert!(close(&pt("r2"), &[wv, 20.0]), "{w}: r2 {:?}", pt("r2"));
        assert!(
            close(&pt("pc"), &[wv - 10.0, 10.0]),
            "{w}: pc {:?}",
            pt("pc")
        );
        assert!(
            close(&pt("pcc"), &[wv - 10.0, 10.0]),
            "{w}: pcc {:?}",
            pt("pcc")
        );
        assert!(close(&pt("pv"), &[wv, 20.0]), "{w}: pv {:?}", pt("pv"));
        // A missing ref keeps the stored position.
        assert!(close(&pt("pm"), &[1.0, 2.0]), "{w}: pm {:?}", pt("pm"));
        // Dimensions from projected points drive a free point.
        assert!(
            close(&pt("f"), &[wv - 10.0 + wv / 8.0, 17.0]),
            "{w}: f {:?}",
            pt("f")
        );
        let r = sk.sketch.entities.iter().find_map(|e| match e {
            gc_sketch::Entity::Circle { id, r, .. } if id == "cc" => Some(*r),
            _ => None,
        });
        assert!((r.unwrap() - 5.0).abs() < 1e-6, "{r:?}");
        // Projected points are fixed.
        assert!(sk
            .sketch
            .points
            .iter()
            .filter(|p| p.id != "f")
            .all(|p| p.fixed));

        let j = to_json(&rg, 0.0);
        let pj = &j["projections"]["s2"];
        let v: Vec<f64> = serde_json::from_value(pj["points"]["pv"].clone()).unwrap();
        assert!(close(&v, &[wv, 20.0]), "{pj}");
        assert!(
            (pj["radii"]["cc"].as_f64().unwrap() - 5.0).abs() < 1e-6,
            "{pj}"
        );
        assert_eq!(pj["missing"], json!(["edge:does.not|exist"]));
        assert!(pj["points"].get("pm").is_none());
        assert!(
            j["projections"].get("sk").is_none(),
            "sketches without projections are omitted"
        );
        let o: Vec<f64> =
            serde_json::from_value(j["sketch_frames"]["s2"]["origin"].clone()).unwrap();
        assert!(close(&o, &[0.0, 0.0, 10.0]), "{o:?}");
        assert!(j["sketch_frames"]["sk"]["n"].is_array());
    }
}

#[test]
fn projected_arc_refuses_a_full_circle() {
    let mut fs = block(true);
    fs.push(face_sketch(
        "s3",
        "C",
        true,
        json!({
            "points": [{"id":"c","x":0,"y":0},{"id":"s","x":1,"y":0},{"id":"e","x":0,"y":1}],
            "entities": [{"type":"arc","id":"a1","center":"c","start":"s","end":"e"}],
            "constraints": [],
            "projections": [{"ref":"edge:ex.end|ex.side.c1","arc":"a1"}]
        }),
    ));
    let rg = regen(fs, "40 mm");
    let msg = rg.status["s3"].message.clone().unwrap_or_default();
    assert!(msg.contains("not an arc"), "{:?}", rg.status["s3"]);
    // Stored positions, now fixed.
    let sk = &rg.sketches["s3"];
    assert!(close(&sk.point("s").unwrap(), &[1.0, 0.0]));
    assert!(sk.sketch.points.iter().all(|p| p.fixed));
}

#[test]
fn projected_arc_from_a_half_circle_edge() {
    // A D-shaped block: the right side is a half circle (arc from (40,0) to
    // (40,20) through (50,10)), so the top face has a half-circle edge.
    let g = json!({
        "points": [
            {"id":"a","x":0,"y":0},{"id":"b","x":40,"y":0},{"id":"c","x":40,"y":20},{"id":"d","x":0,"y":20},
            {"id":"m","x":40,"y":10}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},
            {"type":"arc","id":"r","center":"m","start":"b","end":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    let fs = vec![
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
                ("profiles", refs(&["region:sk:l1+l3+l4+r"])),
                ("depth", expr("10 mm")),
            ],
        ),
        face_sketch(
            "s3",
            "C",
            true,
            json!({
                // Stored the wrong way round: the CCW rule must put start at (40,0).
                "points": [{"id":"c","x":40,"y":10},{"id":"s","x":40,"y":20},{"id":"e","x":40,"y":0}],
                "entities": [{"type":"arc","id":"a1","center":"c","start":"s","end":"e"}],
                "constraints": [],
                "projections": [{"ref":"edge:ex.end|ex.side.r","arc":"a1"}]
            }),
        ),
    ];
    let rg = regen(fs, "40 mm");
    assert_eq!(rg.status["s3"].status, "ok", "{:?}", rg.status);
    let sk = &rg.sketches["s3"];
    assert!(close(&sk.point("c").unwrap(), &[40.0, 10.0]));
    assert!(
        close(&sk.point("s").unwrap(), &[40.0, 0.0]),
        "{:?}",
        sk.point("s")
    );
    assert!(
        close(&sk.point("e").unwrap(), &[40.0, 20.0]),
        "{:?}",
        sk.point("e")
    );
}

#[test]
fn vertex_names_follow_the_web_rule_on_a_box() {
    let rg = regen(block(false), "40 mm");
    let v = vertex_names(&rg.bodies[0]);
    assert_eq!(v.len(), 8, "{v:?}");
    let at = |p: [f64; 3]| {
        v.iter()
            .find(|x| close(&x.point, &p))
            .map(|x| x.name.as_str())
    };
    assert_eq!(at([40.0, 0.0, 10.0]), Some("ex.end|ex.side.l1|ex.side.l2"));
    assert_eq!(at([40.0, 20.0, 10.0]), Some("ex.end|ex.side.l2|ex.side.l3"));
    assert_eq!(at([0.0, 0.0, 0.0]), Some("ex.side.l1|ex.side.l4|ex.start"));
    // Sorted by name, all distinct, three faces each.
    let names: Vec<&str> = v.iter().map(|x| x.name.as_str()).collect();
    let mut sorted = names.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(names, sorted);
    assert!(v.iter().all(|x| x.faces.len() == 3));
}

/// A line-for-line port of the web's `bodyVertices` over the f32 mesh edge
/// polylines that `to_json` sends, to check the kernel's names against what
/// the viewport computes on bodies with circles and seams.
fn web_body_vertices(rg: &Regen, body: usize) -> Vec<(String, [f64; 3])> {
    use std::collections::{BTreeSet, HashMap};
    let b = &rg.bodies[body];
    let names = gc_features::regen::edge_names(b);
    let mesh = b.shape.mesh(0.05, 0.12).unwrap();
    let round = |v: f64| (v / 1e-4 + 0.5).floor() as i64;
    let key = |p: [f64; 3]| [round(p[0]), round(p[1]), round(p[2])];
    let mut at: HashMap<[i64; 3], ([f64; 3], BTreeSet<String>, bool)> = HashMap::new();
    for e in &mesh.edges {
        let p: Vec<f64> = e.points.iter().map(|&x| x as f64).collect();
        let n = p.len() / 3;
        if n < 2 {
            continue;
        }
        let name = &names[e.edge_index as usize];
        let faces: Vec<&str> = name
            .split('#')
            .next()
            .unwrap()
            .split('|')
            .filter(|s| !s.is_empty())
            .collect();
        if faces.is_empty() {
            continue;
        }
        let l = (n - 1) * 3;
        let closed = (0..3).all(|i| (p[i] - p[l + i]).abs() < 1e-4);
        let corner = !closed && faces.len() >= 2;
        let mut visit = |q: [f64; 3]| {
            let g = at.entry(key(q)).or_insert((q, BTreeSet::new(), false));
            g.1.extend(faces.iter().map(|f| f.to_string()));
            g.2 |= corner;
        };
        visit([p[0], p[1], p[2]]);
        if !closed {
            visit([p[l], p[l + 1], p[l + 2]]);
        }
    }
    let mut named: Vec<(String, [f64; 3])> = at
        .into_values()
        .filter(|g| g.2)
        .map(|g| (g.1.into_iter().collect::<Vec<_>>().join("|"), g.0))
        .collect();
    named.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| key(a.1).cmp(&key(b.1))));
    let mut seen: HashMap<String, usize> = HashMap::new();
    named
        .into_iter()
        .map(|(name, p)| {
            let k = seen.entry(name.clone()).or_insert(0);
            *k += 1;
            (if *k > 1 { format!("{name}#{k}") } else { name }, p)
        })
        .collect()
}

#[test]
fn vertex_names_match_the_web_on_holes_and_arcs() {
    let mut with_hole = block(true);
    with_hole.push(hole("ho", "C", &["spoint:sk:h"]));
    for rg in [regen(block(false), "40 mm"), regen(with_hole, "50 mm")] {
        let web = web_body_vertices(&rg, 0);
        let ours = vertex_names(&rg.bodies[0]);
        assert_eq!(web.len(), ours.len(), "{web:?}\n{ours:?}");
        for ((wn, wp), o) in web.iter().zip(&ours) {
            assert_eq!(wn, &o.name);
            assert!(
                (0..3).all(|i| (wp[i] - o.point[i]).abs() < 1e-5),
                "{wn}: {wp:?} vs {:?}",
                o.point
            );
        }
    }
}

// ---------------------------------------------------------------- F11

#[test]
fn hole_on_a_whole_sketch_drills_every_lone_point() {
    let points = json!({
        "points": [
            {"id":"p1","x":5,"y":5},{"id":"p2","x":15,"y":5},{"id":"p3","x":5,"y":15},
            // Same place as p1: one hole, not two.
            {"id":"p4","x":5,"y":5},
            // A construction line's ends are not holes while lone points exist.
            {"id":"q1","x":25,"y":5},{"id":"q2","x":25,"y":15}
        ],
        "entities": [{"type":"line","id":"cl","p1":"q1","p2":"q2"}],
        "constraints": []
    });
    let mut fs = block(false);
    fs.push(feature(
        "hs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["face:ex.end"])),
            ("origin", choice("projected")),
            ("geometry", ParamValue::Json(points)),
            ("construction", ParamValue::Json(json!(["cl"]))),
        ],
    ));
    fs.push(hole("ho", "D", &["feature:hs"]));
    let rg = regen(fs, "40 mm");
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status);
    assert_eq!(rg.holes.len(), 3, "{:?}", rg.holes);
    let mut at: Vec<[f64; 2]> = rg.holes.iter().map(|h| [h.point[0], h.point[1]]).collect();
    at.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert_eq!(at, [[5.0, 5.0], [5.0, 15.0], [15.0, 5.0]]);
    assert!(rg
        .holes
        .iter()
        .all(|h| (h.point[2] - 10.0).abs() < 1e-9 && h.axis[2] < -0.99));
    let vol = rg.bodies[0].shape.volume().unwrap();
    let expect = 40.0 * 20.0 * 10.0 - 3.0 * std::f64::consts::PI * 1.5f64.powi(2) * 10.0;
    assert!((vol - expect).abs() < 1e-2, "{vol} vs {expect}");
}

#[test]
fn hole_on_a_construction_rectangle_and_on_a_circular_edge() {
    let rect = json!({
        "points": [{"id":"a","x":5,"y":5},{"id":"b","x":35,"y":5},{"id":"c","x":35,"y":15},{"id":"d","x":5,"y":15}],
        "entities": [
            {"type":"line","id":"k1","p1":"a","p2":"b"},{"type":"line","id":"k2","p1":"b","p2":"c"},
            {"type":"line","id":"k3","p1":"c","p2":"d"},{"type":"line","id":"k4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    let mut fs = block(false);
    fs.push(feature(
        "hs",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["face:ex.end"])),
            ("origin", choice("projected")),
            ("geometry", ParamValue::Json(rect)),
            (
                "construction",
                ParamValue::Json(json!(["k1", "k2", "k3", "k4"])),
            ),
        ],
    ));
    fs.push(hole("ho", "D", &["feature:hs"]));
    let rg = regen(fs, "40 mm");
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status);
    assert_eq!(rg.holes.len(), 4);

    let mut fs = block(true);
    // Wider than the Ø10 hole it is centred on, so it removes material.
    fs.push(hole_d("ho", "C", &["edge:ex.end|ex.side.c1"], "14 mm"));
    let rg = regen(fs, "40 mm");
    assert_eq!(rg.status["ho"].status, "ok", "{:?}", rg.status);
    assert_eq!(rg.holes.len(), 1);
    assert!(
        close(&rg.holes[0].point, &[30.0, 10.0, 10.0]),
        "{:?}",
        rg.holes[0]
    );
    assert!(rg.holes[0].axis[2] < -0.99);
}

// ---------------------------------------------------------------- pierce

fn plane_sketch(id: &str, order: &str, plane: &str, geometry: serde_json::Value) -> Feature {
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

/// Sketch points pierced by model edges follow the model: a straight edge
/// (the block's vertical right-back edge) through a plane across it, the
/// hole's top circle through a plane along its diameter (the crossing nearer
/// the stored point), and an edge parallel to the plane reports it misses.
#[test]
fn pierce_points_follow_the_model() {
    for (w, wv) in [("40 mm", 40.0), ("60 mm", 60.0)] {
        let mut fs = block(true);
        // Across the block at half height.
        fs.push(plane_sketch(
            "s2",
            "C",
            "frame:0,0,5;0,0,1",
            json!({
                "points": [{"id":"p","x":0,"y":0},{"id":"m","x":1,"y":2},{"id":"z","x":0,"y":0}],
                "entities": [],
                "constraints": [{"type":"h_distance","a":"p","b":"z","d":7},{"type":"v_distance","a":"p","b":"z","d":0}],
                "projections": [
                    {"ref":"edge:ex.side.l2|ex.side.l3","pierce":"p"},
                    {"ref":"edge:ex.end|ex.side.c1","pierce":"m"}
                ]
            }),
        ));
        let rg0 = regen(fs.clone(), w);
        // Through the hole's axis, normal +y: its top circle crosses at x = w − 15 and w − 5.
        let f3 = |near: [f64; 2]| {
            plane_sketch(
                "s3",
                "D",
                "frame:0,10,5;0,1,0",
                json!({
                    "points": [{"id":"a","x":near[0],"y":near[1]}],
                    "entities": [],
                    "constraints": [],
                    "projections": [{"ref":"edge:ex.end|ex.side.c1","pierce":"a"}]
                }),
            )
        };
        let mut with3 = fs.clone();
        with3.push(f3([0.0, 0.0]));
        let frame = regen(with3, w).sketches["s3"].frame;
        for (target, side) in [
            ([wv - 15.0, 10.0, 10.0], "near"),
            ([wv - 5.0, 10.0, 10.0], "far"),
        ] {
            // Stored a little off the crossing it should pick.
            let mut near = frame.to_plane(target);
            near[0] += 0.7;
            let mut fs3 = fs.clone();
            fs3.push(f3(near));
            let rg = regen(fs3, w);
            let a = rg.sketches["s3"].point("a").unwrap();
            assert!(close(&a, &frame.to_plane(target)), "{w} {side}: {a:?}");
            assert!(rg.sketches["s3"].sketch.points[0].fixed);
        }

        let sk = &rg0.sketches["s2"];
        let p = sk.point("p").unwrap();
        let want = sk.frame.to_plane([wv, 20.0, 5.0]);
        assert!(close(&p, &want), "{w}: p {p:?} want {want:?}");
        // A dimension from the pierce point drives a free point.
        let z = sk.point("z").unwrap();
        assert!(close(&z, &[want[0] + 7.0, want[1]]), "{w}: z {z:?}");
        let msg = rg0.status["s2"].message.clone().unwrap_or_default();
        assert!(
            msg.contains("Pierce curve does not cross this sketch plane: edge:ex.end|ex.side.c1"),
            "{:?}",
            rg0.status["s2"]
        );
        // The miss keeps its stored place.
        assert!(close(&sk.point("m").unwrap(), &[1.0, 2.0]));
        let j = to_json(&rg0, 0.0);
        let v: Vec<f64> =
            serde_json::from_value(j["projections"]["s2"]["points"]["p"].clone()).unwrap();
        assert!(close(&v, &want), "{v:?}");
    }
}
