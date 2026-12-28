//! End-to-end regeneration integration tests for the new platform features:
//! - `height_field_slab` (new, boolean add on planar face, boolean remove, error validation)
//! - `full_round` (rectangular rib and tapered trapezoidal rib)
//! - `face_fillet` (direct adjacent faces and across an intermediate chamfer)
//! - multi-loop holed `loft` (single-hole hollow frustum and twin-bore duct).

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{edge_names, regenerate, Regen};
use gc_occt::SurfaceType;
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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}

fn doc(features: Vec<Feature>) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
    }
    let mut d = Document::new("d", "platform_features");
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

fn assert_all_ok(rg: &Regen) {
    for (id, st) in &rg.status {
        assert_eq!(
            st.status, "ok",
            "feature {id} failed: {:?} ({:?})",
            st.status, st.message
        );
    }
}

fn approx(a: f64, b: f64, tol: f64) {
    assert!(
        (a - b).abs() <= tol,
        "expected {a} ≈ {b} (diff {}, tol {tol})",
        (a - b).abs()
    );
}

fn rect_sketch_json(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":x0,"y":y0},
            {"id":"b","x":x1,"y":y0},
            {"id":"c","x":x1,"y":y1},
            {"id":"d","x":x0,"y":y1}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},
            {"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},
            {"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}

fn face_ref_by_normal(rg: &Regen, target: [f64; 3]) -> String {
    let b = &rg.bodies[0];
    let f = b
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| {
            f.normal.is_some_and(|n| {
                n[0] * target[0] + n[1] * target[1] + n[2] * target[2] > 0.95
            })
        })
        .expect("face with expected normal");
    format!("face:{}", b.faces[f.index as usize])
}

#[test]
fn height_field_slab_new_add_remove_and_validation() {
    // 1. Standalone curved height_field_slab (new body).
    let heights_json = "[[10,12,10],[12,18,12],[10,12,10]]";
    let hf = feature(
        "hf",
        "height_field_slab",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("width", expr("50 mm")),
            ("depth", expr("40 mm")),
            ("heights", text(heights_json)),
            ("operation", choice("new")),
        ],
    );
    let rg = run(&[hf.clone()]);
    assert_all_ok(&rg);
    assert_eq!(rg.bodies.len(), 1);
    let b = &rg.bodies[0];
    let h = b.shape.health_check().unwrap();
    assert!(h.valid && h.is_watertight && h.solids == 1, "{h:?}");
    let slab_vol = b.shape.volume().unwrap();
    assert!(slab_vol > 22000.0 && slab_vol < 32000.0, "slab_vol={slab_vol}");
    // Semantic persistent face names registered.
    assert!(b.faces.iter().any(|n| n == "hf.top"), "faces={:?}", b.faces);
    assert!(b.faces.iter().any(|n| n == "hf.bottom"));
    let bb = b.shape.bounding_box().unwrap().unwrap();
    approx(bb.max[0] - bb.min[0], 50.0, 1e-3);
    approx(bb.max[1] - bb.min[1], 40.0, 1e-3);
    approx(bb.max[2], 18.0, 1e-2);

    // 2. Boolean ADD onto the top face of a base plate (50 x 40 x 5).
    let base_feats = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect_sketch_json(0.0, 0.0, 50.0, 40.0))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("5 mm")),
            ],
        ),
        feature(
            "hf_add",
            "height_field_slab",
            "C",
            vec![
                ("plane", refs(&["plane:top"])),
                ("width", expr("50 mm")),
                ("depth", expr("40 mm")),
                ("heights", text("[[10,12,10],[12,18,12],[10,12,10]]")),
                ("operation", choice("add")),
            ],
        ),
    ];
    let rg_add = run(&base_feats);
    assert_all_ok(&rg_add);
    assert_eq!(rg_add.bodies.len(), 1);
    let h_add = rg_add.bodies[0].shape.health_check().unwrap();
    assert!(h_add.valid && h_add.is_watertight && h_add.solids == 1);
    // Since slab starts at z=0 and completely contains z in [0,5], fused volume == slab_vol.
    approx(rg_add.bodies[0].shape.volume().unwrap(), slab_vol, 1e-2);

    // 3. Boolean REMOVE: carve a height-field relief pocket out of a 60 x 50 x 30 block.
    let cut_feats = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect_sketch_json(-5.0, -5.0, 55.0, 45.0))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("30 mm")),
            ],
        ),
        feature(
            "hf_cut",
            "height_field_slab",
            "C",
            vec![
                ("plane", refs(&["plane:top"])),
                ("width", expr("50 mm")),
                ("depth", expr("40 mm")),
                ("heights", text(heights_json)),
                ("operation", choice("remove")),
            ],
        ),
    ];
    let rg_cut = run(&cut_feats);
    assert_all_ok(&rg_cut);
    assert_eq!(rg_cut.bodies.len(), 1);
    let h_cut = rg_cut.bodies[0].shape.health_check().unwrap();
    assert!(h_cut.valid && h_cut.is_watertight && h_cut.solids == 1);
    let block_vol = 60.0 * 50.0 * 30.0;
    approx(rg_cut.bodies[0].shape.volume().unwrap(), block_vol - slab_vol, 1e-1);

    // 4. Crisp error messages on malformed height grids.
    for bad in [
        "not json",
        "[[10,10]]",
        "[[10],[10]]",
        "[[10,12],[10,12,14]]",
        "[[10,-1],[10,10]]",
    ] {
        let f_bad = feature(
            "hf_bad",
            "height_field_slab",
            "A",
            vec![("heights", text(bad))],
        );
        let rg_bad = run(&[f_bad]);
        assert_eq!(rg_bad.status["hf_bad"].status, "error", "expected error for {bad}");
    }
}

#[test]
fn full_round_on_rectangular_and_tapered_rib() {
    // 1. Rectangular rib: 10 x 40 x 20.
    let base = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect_sketch_json(0.0, 0.0, 10.0, 40.0))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("20 mm")),
            ],
        ),
    ];
    let rg0 = run(&base);
    assert_all_ok(&rg0);
    let left = face_ref_by_normal(&rg0, [-1.0, 0.0, 0.0]);
    let top = face_ref_by_normal(&rg0, [0.0, 0.0, 1.0]);
    let right = face_ref_by_normal(&rg0, [1.0, 0.0, 0.0]);

    let mut feats = base;
    feats.push(feature(
        "fr",
        "full_round",
        "C",
        vec![
            ("side_a", refs(&[&left])),
            ("middle", refs(&[&top])),
            ("side_b", refs(&[&right])),
        ],
    ));
    let rg = run(&feats);
    assert_all_ok(&rg);
    let b = &rg.bodies[0];
    let h = b.shape.health_check().unwrap();
    assert!(h.valid && h.is_watertight && h.solids == 1, "{h:?}");
    let expected_vol = 10.0 * 40.0 * 15.0 + 0.5 * PI * 25.0 * 40.0;
    approx(b.shape.volume().unwrap(), expected_vol, 1e-2);
    // Persistent naming: bottom face keeps its name; new cylindrical face is owned by `fr`.
    assert!(b.faces.iter().any(|n| n == "ex.start"), "faces={:?}", b.faces);
    assert!(
        b.faces.iter().any(|n| n.starts_with("fr.")),
        "faces={:?}",
        b.faces
    );
    let cyl = b
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .expect("cylindrical full-round face");
    approx(cyl.radius.unwrap(), 5.0, 1e-4);

    // 2. Tapered rib extruded from front plane (trapezoid bottom 16, top 10, height 20, length 30).
    let trap_geom = json!({
        "points": [
            {"id":"a","x":0.0,"y":0.0},
            {"id":"b","x":16.0,"y":0.0},
            {"id":"c","x":13.0,"y":20.0},
            {"id":"d","x":3.0,"y":20.0}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},
            {"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},
            {"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    });
    let t_base = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:front"])),
                ("geometry", ParamValue::Json(trap_geom)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("30 mm")),
            ],
        ),
    ];
    let trg0 = run(&t_base);
    assert_all_ok(&trg0);
    let tb = &trg0.bodies[0];
    let tfaces = tb.shape.faces().unwrap();
    let t_top = face_ref_by_normal(&trg0, [0.0, 0.0, 1.0]);
    let t_left_idx = tfaces
        .iter()
        .find(|f| f.normal.is_some_and(|n| n[0] < -0.5 && n[2] > 0.05))
        .unwrap()
        .index;
    let t_right_idx = tfaces
        .iter()
        .find(|f| f.normal.is_some_and(|n| n[0] > 0.5 && n[2] > 0.05))
        .unwrap()
        .index;
    let t_left = format!("face:{}", tb.faces[t_left_idx as usize]);
    let t_right = format!("face:{}", tb.faces[t_right_idx as usize]);

    let mut t_feats = t_base;
    t_feats.push(feature(
        "fr",
        "full_round",
        "C",
        vec![
            ("side_a", refs(&[&t_left])),
            ("middle", refs(&[&t_top])),
            ("side_b", refs(&[&t_right])),
        ],
    ));
    let trg = run(&t_feats);
    assert_all_ok(&trg);
    let th = trg.bodies[0].shape.health_check().unwrap();
    assert!(th.valid && th.is_watertight && th.solids == 1, "{th:?}");
    let hyp = (3.0_f64 * 3.0 + 20.0 * 20.0).sqrt();
    let expected_r = 5.0 * (20.0 / hyp) / (1.0 - 3.0 / hyp);
    let tcyl = trg.bodies[0]
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .expect("tapered full-round cylinder");
    approx(tcyl.radius.unwrap(), expected_r, 1e-3);
}

#[test]
fn face_fillet_direct_and_across_chamfer() {
    let base = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(rect_sketch_json(0.0, 0.0, 40.0, 20.0))),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("blind")),
                ("depth", expr("10 mm")),
            ],
        ),
    ];
    let rg0 = run(&base);
    assert_all_ok(&rg0);
    let top = face_ref_by_normal(&rg0, [0.0, 0.0, 1.0]);
    let front = face_ref_by_normal(&rg0, [0.0, -1.0, 0.0]);

    // 1. Direct adjacent faces (R = 3 mm).
    let mut direct_feats = base.clone();
    direct_feats.push(feature(
        "ff",
        "face_fillet",
        "C",
        vec![
            ("face_a", refs(&[&top])),
            ("face_b", refs(&[&front])),
            ("radius", expr("3 mm")),
        ],
    ));
    let rg_dir = run(&direct_feats);
    assert_all_ok(&rg_dir);
    let hd = rg_dir.bodies[0].shape.health_check().unwrap();
    assert!(hd.valid && hd.is_watertight && hd.solids == 1);
    approx(
        rg_dir.bodies[0].shape.volume().unwrap(),
        40.0 * 20.0 * 10.0 - 40.0 * (9.0 - 0.25 * PI * 9.0),
        1e-2,
    );

    // 2. Across a 2 mm chamfered corner -> roll R = 4 mm!
    let b0 = &rg0.bodies[0];
    let enames = edge_names(b0);
    let front_top_edge = b0
        .shape
        .edges()
        .unwrap()
        .into_iter()
        .find(|e| e.start[1].abs() < 1e-6 && e.end[1].abs() < 1e-6 && e.start[2] > 9.99)
        .unwrap();
    let edge_ref = format!("edge:{}", enames[front_top_edge.index as usize]);

    let mut bridged_feats = base;
    bridged_feats.push(feature(
        "ch",
        "chamfer",
        "C",
        vec![
            ("edges", refs(&[&edge_ref])),
            ("distance", expr("2 mm")),
        ],
    ));
    bridged_feats.push(feature(
        "ff",
        "face_fillet",
        "D",
        vec![
            ("face_a", refs(&[&top])),
            ("face_b", refs(&[&front])),
            ("radius", expr("4 mm")),
        ],
    ));
    let rg_br = run(&bridged_feats);
    assert_all_ok(&rg_br);
    let hb = rg_br.bodies[0].shape.health_check().unwrap();
    assert!(hb.valid && hb.is_watertight && hb.solids == 1, "{hb:?}");
    let expected_br = 40.0 * 20.0 * 10.0 - 40.0 * (16.0 - 0.25 * PI * 16.0);
    approx(rg_br.bodies[0].shape.volume().unwrap(), expected_br, 1e-2);
    let cyl = rg_br.bodies[0]
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| f.surface == SurfaceType::Cylinder)
        .expect("face_fillet across chamfer should produce a cylinder");
    approx(cyl.radius.unwrap(), 4.0, 1e-4);
}

#[test]
fn multi_loop_holed_loft_single_and_twin_bore() {
    // 1. Hollow tapered circular duct:
    //    z = 0:  outer R = 20, inner R = 10
    //    z = 30: outer R = 15, inner R = 8
    //    Exact frustum volume = (pi * h / 3) * (R1^2 + R1*R2 + R2^2)
    let ring = |r_out: f64, r_in: f64| {
        json!({
            "points": [{"id":"c","x":0.0,"y":0.0}],
            "entities": [
                {"type":"circle","id":"co","center":"c","r":r_out},
                {"type":"circle","id":"ci","center":"c","r":r_in}
            ],
            "constraints": []
        })
    };
    let sketches_ring = vec![
        feature(
            "sk1",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(ring(20.0, 10.0))),
            ],
        ),
        feature(
            "pl",
            "plane",
            "B",
            vec![
                ("method", choice("offset")),
                ("reference", refs(&["plane:top"])),
                ("offset", expr("30 mm")),
            ],
        ),
        feature(
            "sk2",
            "sketch",
            "C",
            vec![
                ("plane", refs(&["feature:pl"])),
                ("geometry", ParamValue::Json(ring(15.0, 8.0))),
            ],
        ),
    ];
    let rg_sk = run(&sketches_ring);
    assert_all_ok(&rg_sk);
    let ring_ref = |sk: &str| {
        let r = rg_sk.sketches[sk]
            .regions
            .iter()
            .find(|r| r.holes.len() == 1)
            .expect("ring region with 1 hole");
        format!("region:{sk}:{}", r.id)
    };
    let r1 = ring_ref("sk1");
    let r2 = ring_ref("sk2");
    let mut feats_ring = sketches_ring;
    feats_ring.push(feature(
        "lf",
        "loft",
        "D",
        vec![
            ("profiles", refs(&[&r1, &r2])),
            ("operation", choice("new")),
            ("ruled", ParamValue::Bool(true)),
        ],
    ));
    let rg = run(&feats_ring);
    assert_all_ok(&rg);
    assert_eq!(rg.bodies.len(), 1);
    let h = rg.bodies[0].shape.health_check().unwrap();
    assert!(h.valid && h.is_watertight && h.solids == 1, "{h:?}");
    // Genus 1 (one through-hole!).
    assert_eq!(h.betti, [1, 1, 0], "expected hollow duct Betti [1,1,0], got {:?}", h.betti);
    let frustum = |r1: f64, r2: f64, height: f64| {
        (PI * height / 3.0) * (r1 * r1 + r1 * r2 + r2 * r2)
    };
    let expected_vol = frustum(20.0, 15.0, 30.0) - frustum(10.0, 8.0, 30.0);
    approx(rg.bodies[0].shape.volume().unwrap(), expected_vol, 1e-1);

    // 2. Twin-bore rectangular duct (2 inner holes matched across sections):
    //    z = 0:  outer [-30,30] x [-15,15], holes at (-12, 0) r=6 and (+12, 0) r=5
    //    z = 25: outer [-24,24] x [-12,12], holes at (-10, 0) r=4 and (+10, 0) r=3
    let twin = |hx: f64, hy: f64, x_l: f64, r_l: f64, x_r: f64, r_r: f64| {
        json!({
            "points": [
                {"id":"a","x":-hx,"y":-hy},
                {"id":"b","x":hx,"y":-hy},
                {"id":"c","x":hx,"y":hy},
                {"id":"d","x":-hx,"y":hy},
                {"id":"cl","x":x_l,"y":0.0},
                {"id":"cr","x":x_r,"y":0.0}
            ],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},
                {"type":"line","id":"l2","p1":"b","p2":"c"},
                {"type":"line","id":"l3","p1":"c","p2":"d"},
                {"type":"line","id":"l4","p1":"d","p2":"a"},
                {"type":"circle","id":"hl","center":"cl","r":r_l},
                {"type":"circle","id":"hr","center":"cr","r":r_r}
            ],
            "constraints": []
        })
    };
    let sketches_twin = vec![
        feature(
            "sk1",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(twin(30.0, 15.0, -12.0, 6.0, 12.0, 5.0))),
            ],
        ),
        feature(
            "pl",
            "plane",
            "B",
            vec![
                ("method", choice("offset")),
                ("reference", refs(&["plane:top"])),
                ("offset", expr("25 mm")),
            ],
        ),
        feature(
            "sk2",
            "sketch",
            "C",
            vec![
                ("plane", refs(&["feature:pl"])),
                ("geometry", ParamValue::Json(twin(24.0, 12.0, -10.0, 4.0, 10.0, 3.0))),
            ],
        ),
    ];
    let rg_tsk = run(&sketches_twin);
    assert_all_ok(&rg_tsk);
    let twin_ref = |sk: &str| {
        let r = rg_tsk.sketches[sk]
            .regions
            .iter()
            .find(|r| r.holes.len() == 2)
            .expect("twin-bore region with 2 holes");
        format!("region:{sk}:{}", r.id)
    };
    let tr1 = twin_ref("sk1");
    let tr2 = twin_ref("sk2");
    let mut feats_twin = sketches_twin;
    feats_twin.push(feature(
        "lf",
        "loft",
        "D",
        vec![
            ("profiles", refs(&[&tr1, &tr2])),
            ("operation", choice("new")),
            ("ruled", ParamValue::Bool(true)),
        ],
    ));
    let rg_twin = run(&feats_twin);
    assert_all_ok(&rg_twin);
    let ht = rg_twin.bodies[0].shape.health_check().unwrap();
    assert!(ht.valid && ht.is_watertight && ht.solids == 1, "{ht:?}");
    // Genus 2 (two through-bores!).
    assert_eq!(ht.betti, [1, 2, 0], "expected twin-bore Betti [1,2,0], got {:?}", ht.betti);
    // Outer rectangular frustum volume: (h/3) * (A1 + sqrt(A1*A2) + A2) since similar rectangles!
    let a1: f64 = 60.0 * 30.0;
    let a2: f64 = 48.0 * 24.0;
    let v_outer = (25.0 / 3.0) * (a1 + (a1 * a2).sqrt() + a2);
    let v_hl = frustum(6.0, 4.0, 25.0);
    let v_hr = frustum(5.0, 3.0, 25.0);
    approx(rg_twin.bodies[0].shape.volume().unwrap(), v_outer - v_hl - v_hr, 1.0);
}
