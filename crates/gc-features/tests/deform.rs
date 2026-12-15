//! Free-form deform through regeneration: the cube push, the vase, the G2
//! refusal, undo/redo identity, a closed STL, and the rebuild time. Numbers
//! are printed (run with --nocapture) for the summary.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_core::Op;
use gc_features::regen::deform::field;
use gc_features::regen::{regenerate, to_stl, Regen};
use gc_occt::SurfaceType;
use serde_json::{json, Value};
use std::collections::HashMap;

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
fn data(v: Value) -> ParamValue {
    ParamValue::Json(v)
}
fn scad(src: &str) -> Feature {
    feature(
        "base",
        "scad",
        "a",
        vec![
            ("source", ParamValue::Text(src.into())),
            ("operation", choice("new")),
        ],
    )
}

fn doc(fs: &[Feature]) -> Document {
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
fn regen(fs: &[Feature]) -> Regen {
    regenerate(&doc(fs), "t", None).unwrap()
}

fn face_where(rg: &Regen, pred: impl Fn(&gc_occt::FaceDescriptor) -> bool) -> String {
    let b = &rg.bodies[0];
    let i = b.face_descriptors().iter().position(pred).expect("face");
    format!("face:{}", b.faces[i])
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn status<'a>(rg: &'a Regen, id: &str) -> &'a gc_features::regen::FeatureStatus {
    &rg.status[id]
}

/// Open and non-manifold edges of a binary STL, welding equal vertices.
fn stl_open_edges(stl: &[u8]) -> (usize, usize, usize) {
    let n = u32::from_le_bytes(stl[80..84].try_into().unwrap()) as usize;
    let mut ids: HashMap<[u32; 3], u32> = HashMap::new();
    let mut directed: HashMap<(u32, u32), i32> = HashMap::new();
    for t in 0..n {
        let base = 84 + t * 50 + 12;
        let mut v = [0u32; 3];
        for (k, vk) in v.iter_mut().enumerate() {
            let o = base + k * 12;
            let key = [0, 1, 2]
                .map(|c| u32::from_le_bytes(stl[o + c * 4..o + c * 4 + 4].try_into().unwrap()));
            let next = ids.len() as u32;
            *vk = *ids.entry(key).or_insert(next);
        }
        for k in 0..3 {
            let (a, b) = (v[k], v[(k + 1) % 3]);
            *directed.entry((a, b)).or_default() += 1;
        }
    }
    let mut open = 0;
    let mut nonmanifold = 0;
    for (&(a, b), &c) in &directed {
        let back = directed.get(&(b, a)).copied().unwrap_or(0);
        if c != 1 || back != 1 {
            if back == 0 {
                open += 1;
            } else {
                nonmanifold += 1;
            }
        }
    }
    (n, open, nonmanifold)
}

fn cube_push(moves: Value, continuity: &str) -> (Vec<Feature>, String) {
    let base = scad("cube([20,20,10]);");
    let top = face_where(&regen(std::slice::from_ref(&base)), |d| {
        d.centroid[2] > 9.999
    });
    let def = feature(
        "def",
        "deform",
        "b",
        vec![
            ("mode", choice("face_cage")),
            ("faces", refs(&[&top])),
            ("grid", data(json!([4, 4]))),
            ("moves", data(moves)),
            ("continuity", choice(continuity)),
        ],
    );
    (vec![base, def], top)
}

fn centre_four(dn: f64) -> Value {
    json!([
        {"u": 1, "v": 1, "dn": dn}, {"u": 2, "v": 1, "dn": dn},
        {"u": 1, "v": 2, "dn": dn}, {"u": 2, "v": 2, "dn": dn}
    ])
}

#[test]
fn cube_face_centre_push_is_g1_and_leaves_the_neighbours() {
    let (fs, top) = cube_push(centre_four(5.0), "g1");
    let before = regen(&fs[..1]);
    let rg = regen(&fs);
    let st = status(&rg, "def");
    assert_eq!(st.status, "ok", "{st:?}");
    let d = st.data.as_ref().unwrap();
    // The expected volume: the cage field integrated over the 20 × 20 face.
    let axis = field::Axis {
        n: 4,
        closed: false,
        order: 1,
    };
    let mut nodes = vec![[0.0; 3]; 16];
    for q in [5, 6, 9, 10] {
        nodes[q] = [0.0, 0.0, 5.0];
    }
    let m = 400;
    let mut dv = 0.0;
    for j in 0..m {
        for i in 0..m {
            let (s, t) = ((i as f64 + 0.5) / m as f64, (j as f64 + 0.5) / m as f64);
            dv += field::eval(axis, axis, &nodes, s, t)[2] * 400.0 / (m * m) as f64;
        }
    }
    let got = volume(&rg) - volume(&before);
    eprintln!(
        "cube: volume delta {got:.4} mm³ (field integral {dv:.4}), max_deviation_mm {}, borders {}",
        d["max_deviation_mm"], d["border_tangent_gap_deg"]
    );
    assert!((got - dv).abs() / dv < 0.01, "volume delta {got} vs {dv}");
    let borders = d["border_tangent_gap_deg"].as_array().unwrap();
    assert_eq!(borders.len(), 4);
    for b in borders {
        assert_eq!(b["achieved"], "g1");
        assert!(b["gap_deg"].as_f64().unwrap() < 0.5, "{b}");
    }
    assert_eq!(d["faces_changed"], 1);
    assert_eq!(d["refit_ok"], true, "{d}");
    // Neighbours untouched, every face keeps its name, the top face is still found by its name.
    let (b0, b1) = (&before.bodies[0], &rg.bodies[0]);
    assert_eq!(b0.faces, b1.faces);
    for (i, (x, y)) in b0
        .face_descriptors()
        .iter()
        .zip(b1.face_descriptors())
        .enumerate()
    {
        if format!("face:{}", b0.faces[i]) == top {
            assert_eq!(y.surface, SurfaceType::BSpline);
        } else {
            assert_eq!(x.surface, y.surface);
            assert!(
                (x.area - y.area).abs() < 1e-9 && x.centroid == y.centroid,
                "face {i} moved"
            );
        }
    }
    // The cage the viewport draws.
    let cage = &d["cages"][0];
    assert_eq!(cage["grid"], json!([4, 4]));
    assert_eq!(
        cage["locked"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|x| x.as_bool() == Some(true))
            .count(),
        12
    );
    assert!((cage["offsets"][5][2].as_f64().unwrap() - 5.0).abs() < 1e-9);
    // A closed 2-manifold STL.
    let (tris, open, bad) = stl_open_edges(&to_stl(&rg).unwrap());
    eprintln!("cube: STL {tris} triangles, {open} open edges, {bad} non-manifold edges");
    assert_eq!((open, bad), (0, 0));
}

#[test]
fn g0_kinks_and_border_moves_are_reported() {
    let (fs, _) = cube_push(
        json!([{"u": 1, "v": 1, "dn": 3}, {"u": 0, "v": 0, "dn": 2}]),
        "g0",
    );
    let rg = regen(&fs);
    let st = status(&rg, "def");
    assert_eq!(st.status, "warning", "{st:?}");
    assert!(
        st.message.as_deref().unwrap().contains("Lock border"),
        "{st:?}"
    );
    let d = st.data.as_ref().unwrap();
    assert!(
        d["border_tangent_gap_deg"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["gap_deg"].as_f64().unwrap() > 1.0),
        "{d}"
    );
}

#[test]
fn unlocked_border_stretches_the_neighbours_and_stays_closed() {
    let (mut fs, _) = cube_push(json!([{"u": 0, "v": 1, "dn": 2}]), "g1");
    fs[1]
        .params
        .insert("lock_border".into(), ParamValue::Bool(false));
    fs[1].params.insert("falloff_mm".into(), expr("8 mm"));
    let before = volume(&regen(&fs[..1]));
    let rg = regen(&fs);
    let st = status(&rg, "def");
    assert!(st.status == "ok", "{st:?}");
    let d = st.data.as_ref().unwrap();
    assert!(d["faces_changed"].as_u64().unwrap() >= 2, "{d}");
    assert!(volume(&rg) > before);
    let (_, open, bad) = stl_open_edges(&to_stl(&rg).unwrap());
    assert_eq!((open, bad), (0, 0));
}

#[test]
fn symmetry_mirrors_a_move() {
    let base = scad("translate([-10,-10,0]) cube([20,20,10]);");
    let top = face_where(&regen(std::slice::from_ref(&base)), |d| {
        d.centroid[2] > 9.999
    });
    let def = feature(
        "def",
        "deform",
        "b",
        vec![
            ("faces", refs(&[&top])),
            ("grid", data(json!([5, 5]))),
            ("moves", data(json!([{"u": 1, "v": 2, "dn": 3}]))),
            ("symmetry", refs(&["plane:right"])),
        ],
    );
    let rg = regen(&[base, def]);
    let d = rg.status["def"].data.clone().unwrap();
    let off = &d["cages"][0]["offsets"];
    // u runs along x or y; either way the mirror of node (1, 2) across X = 0 is moved too.
    let moved: Vec<usize> = (0..25)
        .filter(|&q| off[q][2].as_f64().unwrap() > 1.0)
        .collect();
    assert_eq!(moved.len(), 2, "{off}");
}

#[test]
fn vase_from_a_cylinder_keeps_its_wall_after_shell() {
    let base = scad("cylinder(r=20, h=60);");
    let b0 = regen(std::slice::from_ref(&base));
    let side = face_where(&b0, |d| d.surface == SurfaceType::Cylinder);
    let top = face_where(&b0, |d| {
        d.surface == SurfaceType::Plane && d.centroid[2] > 59.9
    });
    // Waisted then flared: radius scale per z layer, a cubic Bernstein blend.
    let scales = [1.0, 0.6, 0.85, 1.4];
    let mut moves = Vec::new();
    for (i, x) in [-20.0, 0.0, 20.0].iter().enumerate() {
        for (j, y) in [-20.0, 0.0, 20.0].iter().enumerate() {
            for (k, s) in scales.iter().enumerate() {
                if (s - 1.0f64).abs() > 0.0 && (*x != 0.0 || *y != 0.0) {
                    moves.push(
                        json!({"i": i, "j": j, "k": k, "xyz": [x * (s - 1.0), y * (s - 1.0), 0.0]}),
                    );
                }
            }
        }
    }
    let def = feature(
        "def",
        "deform",
        "b",
        vec![
            ("mode", choice("body_cage")),
            ("lattice", data(json!([3, 3, 4]))),
            ("lattice_moves", data(Value::Array(moves))),
            ("refit_tolerance_mm", expr("0.02 mm")),
        ],
    );
    let shell = feature(
        "sh",
        "shell",
        "c",
        vec![("faces", refs(&[&top])), ("thickness", expr("2 mm"))],
    );
    let fs = vec![base.clone(), def.clone()];
    let rg = regen(&fs);
    let st = status(&rg, "def");
    assert_eq!(st.status, "ok", "{st:?}");
    let d = st.data.as_ref().unwrap();
    // λ(t) = Σ B³_k(t) s_k; V = ∫ π (20 λ)² dz.
    let n = 20000;
    let mut v = 0.0;
    for q in 0..n {
        let t = (q as f64 + 0.5) / n as f64;
        let b = [
            (1.0 - t).powi(3),
            3.0 * t * (1.0 - t).powi(2),
            3.0 * t * t * (1.0 - t),
            t.powi(3),
        ];
        let l: f64 = b.iter().zip(scales).map(|(b, s)| b * s).sum();
        v += std::f64::consts::PI * 400.0 * l * l * 60.0 / n as f64;
    }
    let got = volume(&rg);
    eprintln!(
        "vase: volume {got:.3} vs analytic {v:.3} (rel {:.2e}), max_deviation_mm {}, refit_ok {}",
        (got - v).abs() / v,
        d["max_deviation_mm"],
        d["refit_ok"]
    );
    assert!((got - v).abs() / v < 1e-3);
    assert_eq!(d["refit_ok"], true);
    // The side face keeps its name, so the shell after it still finds the top.
    assert!(rg.bodies[0]
        .faces
        .iter()
        .any(|f| format!("face:{f}") == side));

    let rg = regen(&[base, def, shell]);
    assert_eq!(status(&rg, "sh").status, "ok", "{:?}", status(&rg, "sh"));
    let b = &rg.bodies[0];
    let descs = b.face_descriptors();
    let outer = b
        .faces
        .iter()
        .position(|f| format!("face:{f}") == side)
        .expect("outer wall");
    let inner = descs
        .iter()
        .enumerate()
        .filter(|(i, d)| *i != outer && d.surface != SurfaceType::Plane)
        .max_by(|a, b| a.1.area.total_cmp(&b.1.area))
        .map(|(i, _)| i as u32)
        .expect("inner wall");
    let mesh = b.shape.mesh(0.2, 0.3).unwrap();
    let (_, start, count) = mesh
        .face_ranges
        .iter()
        .copied()
        .find(|r| r.0 as usize == outer)
        .unwrap();
    let (mut lo, mut hi, mut samples) = (f64::INFINITY, 0.0f64, 0);
    let mut seen = std::collections::HashSet::new();
    for &ix in &mesh.indices[start as usize..(start + count) as usize] {
        if !seen.insert(ix) {
            continue;
        }
        let p = [0, 1, 2].map(|c| mesh.positions[ix as usize * 3 + c] as f64);
        if p[2] > 57.0 || p[2] < 1.0 {
            continue; // the rim and the floor corner
        }
        let t = b.shape.face_distance_to_point(inner, p).unwrap().distance;
        lo = lo.min(t);
        hi = hi.max(t);
        samples += 1;
    }
    eprintln!("vase: wall thickness over {samples} points: {lo:.4} … {hi:.4} mm (nominal 2)");
    assert!(samples > 50);
    assert!((lo - 2.0).abs() / 2.0 < 0.05 && (hi - 2.0).abs() / 2.0 < 0.05);
    let (_, open, bad) = stl_open_edges(&to_stl(&rg).unwrap());
    eprintln!("vase: shelled STL open edges {open}, non-manifold {bad}");
    assert_eq!((open, bad), (0, 0));
}

#[test]
fn g2_next_to_a_cone_is_refused_with_a_warning_not_dropped_to_g0() {
    let base = scad("union(){cylinder(r=20,h=30); translate([0,0,30]) cylinder(r1=20,r2=5,h=15);}");
    let b0 = regen(std::slice::from_ref(&base));
    let wall = face_where(&b0, |d| d.surface == SurfaceType::Cylinder);
    let def = feature(
        "def",
        "deform",
        "b",
        vec![
            ("faces", refs(&[&wall])),
            ("grid", data(json!([4, 3]))),
            ("moves", data(json!([{"u": 1, "v": 1, "dn": 2}]))),
            ("continuity", choice("g2")),
        ],
    );
    let rg = regen(&[base, def]);
    let st = status(&rg, "def");
    assert_eq!(st.status, "warning", "{st:?}");
    let msg = st.message.as_deref().unwrap();
    eprintln!("g2 refusal: {msg}");
    assert!(msg.contains("G2") && msg.contains("cone"), "{msg}");
    let d = st.data.as_ref().unwrap();
    let rows = d["border_tangent_gap_deg"].as_array().unwrap();
    let cone = rows
        .iter()
        .find(|r| r["neighbor_type"] == "cone")
        .expect("cone border");
    assert_eq!(cone["requested"], "g2");
    assert_eq!(cone["achieved"], "g1");
    for r in rows {
        assert_ne!(r["achieved"], "g0", "never silently G0: {r}");
        assert!(r["gap_deg"].as_f64().unwrap() < 0.5, "{r}");
    }
    assert!(!d["warnings"].as_array().unwrap().is_empty());
}

#[test]
fn a_trimmed_face_gets_a_specific_sentence() {
    let base = scad("difference(){cube([20,20,10]); translate([10,10,-1]) cylinder(r=3,h=12);}");
    let top = face_where(&regen(std::slice::from_ref(&base)), |d| {
        d.centroid[2] > 9.999
    });
    let def = feature(
        "def",
        "deform",
        "b",
        vec![
            ("faces", refs(&[&top])),
            ("moves", data(json!([{"u": 1, "v": 1, "dn": 1}]))),
        ],
    );
    let st = regen(&[base, def]).status["def"].clone();
    assert_eq!(st.status, "error");
    let m = st.message.unwrap();
    assert!(
        m.contains("cannot take a cage") && m.contains("inner loop"),
        "{m}"
    );
}

#[test]
fn undo_redo_and_deform_again_give_an_identical_body() {
    let (fs, _) = cube_push(centre_four(4.0), "g2");
    let mut d = doc(&fs[..1]);
    let snapshot = |d: &Document| {
        let rg = regenerate(d, "t", None).unwrap();
        let b = &rg.bodies[0];
        (
            serde_json::to_string(
                &b.face_descriptors()
                    .iter()
                    .map(|x| (x.area, x.centroid))
                    .collect::<Vec<_>>(),
            )
            .unwrap(),
            b.faces.clone(),
            b.shape.volume().unwrap(),
        )
    };
    let empty = serde_json::to_value(&d).unwrap();
    let add = Op::AddFeature {
        tab: "t".into(),
        feature: fs[1].clone(),
    };
    let undo = gc_core::apply(&mut d, &add).unwrap();
    let a = snapshot(&d);
    let redo = gc_core::apply(&mut d, &undo).unwrap();
    assert_eq!(
        serde_json::to_value(&d).unwrap(),
        empty,
        "undo restores the document exactly"
    );
    gc_core::apply(&mut d, &redo).unwrap();
    let b = snapshot(&d);
    assert_eq!(a, b, "redo rebuilds the identical body");
    // Deform again (one undoable edit of the moves) and back.
    let edit = Op::SetParam {
        tab: "t".into(),
        feature: "def".into(),
        key: "moves".into(),
        value: Some(data(centre_four(-2.0))),
    };
    let back = gc_core::apply(&mut d, &edit).unwrap();
    let c = snapshot(&d);
    assert!(c.2 < a.2);
    gc_core::apply(&mut d, &back).unwrap();
    assert_eq!(
        snapshot(&d),
        a,
        "undoing the edit gives the first body back"
    );
}

#[test]
fn rebuild_time_of_a_4x4_cage_on_a_22_face_body() {
    // An extruded comb: 20 side faces + 2 caps; the cage goes on the flat back (y = 0).
    let src = "linear_extrude(height=20) polygon([[0,0],[60,0],[60,12],[54,12],[54,6],[48,6],[48,12],[42,12],[42,6],[36,6],[36,12],[30,12],[30,6],[24,6],[24,12],[18,12],[18,6],[12,6],[12,12],[0,12]]);";
    let base = scad(src);
    let rg0 = regen(std::slice::from_ref(&base));
    assert_eq!(rg0.bodies[0].faces.len(), 22);
    let back = face_where(&rg0, |d| {
        d.surface == SurfaceType::Plane && d.centroid[1].abs() < 1e-9
    });
    let def = feature(
        "def",
        "deform",
        "b",
        vec![("faces", refs(&[&back])), ("moves", data(centre_four(3.0)))],
    );
    let fs = vec![base, def];
    let mut best = f64::INFINITY;
    let v0 = volume(&rg0);
    for _ in 0..3 {
        let rg = regen(&fs);
        assert_eq!(rg.status["def"].status, "ok", "{:?}", rg.status["def"]);
        best = best.min(rg.status["def"].ms.unwrap());
        // The back is pushed outwards (−y): the part grows, stays one closed solid.
        assert!(volume(&rg) > v0 + 100.0, "{} vs {v0}", volume(&rg));
        assert!(rg.bodies[0].shape.is_valid().unwrap());
        let (_, open, bad) = stl_open_edges(&to_stl(&rg).unwrap());
        assert_eq!((open, bad), (0, 0));
    }
    eprintln!(
        "perf: 4×4 cage on a 22-face body: {best:.1} ms warm ({} build)",
        if cfg!(debug_assertions) {
            "debug"
        } else {
            "release"
        }
    );
    let budget = if cfg!(debug_assertions) {
        2000.0
    } else {
        400.0
    };
    assert!(best < budget, "{best} ms");
}
