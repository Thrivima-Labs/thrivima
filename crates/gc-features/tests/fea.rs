//! FEA on a rebuilt Component (regen/fea.rs): an OCCT L-bracket, base fixed,
//! 50 N on the upright, PETG printed Z-up. Checks the bridge (face refs →
//! the mesh, the solid classifier, the field on the display mesh), the
//! numbers' sanity (equilibrium, beam-theory order of magnitude), the
//! orientation study, caching by hash, and the refusals.
use base64::Engine;
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::fea::{fea, FeaRequest};
use gc_features::regen::{regenerate, Regen};
use serde_json::{json, Map, Value};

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
fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Value {
    json!({
        "points": [{"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}
fn sketch(id: &str, order: &str, g: Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", ParamValue::Refs(vec!["plane:top".into()])),
            ("geometry", ParamValue::Json(g)),
        ],
    )
}
fn extrude(id: &str, order: &str, sk: &str, op: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            (
                "profiles",
                ParamValue::Refs(vec![format!("region:{sk}:l1+l2+l3+l4")]),
            ),
            ("operation", ParamValue::Choice(op.into())),
            ("end", ParamValue::Choice("blind".into())),
            ("depth", ParamValue::Expr(depth.into())),
        ],
    )
}

/// Base 60 × 40 × 6 on the XY plane; upright 60 × 6 × 46 along the back edge (y 34…40).
fn bracket() -> Regen {
    let mut ps = PartStudio::default();
    for f in [
        sketch("s1", "a", rect(0.0, 0.0, 60.0, 40.0)),
        extrude("base", "b", "s1", "new", "6 mm"),
        sketch("s2", "c", rect(0.0, 34.0, 60.0, 40.0)),
        extrude("up", "d", "s2", "add", "46 mm"),
    ] {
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
    let rg = regenerate(&d, "t", None).unwrap();
    for (id, s) in &rg.status {
        assert_eq!(s.status, "ok", "{id}: {:?}", s.message);
    }
    assert_eq!(rg.bodies.len(), 1);
    rg
}

/// The planar faces with this outward normal whose centroid has `coord` on that axis.
fn face_refs(rg: &Regen, normal: [f64; 3], axis: usize, coord: f64) -> Vec<String> {
    let b = &rg.bodies[0];
    let out: Vec<String> = b
        .face_descriptors()
        .iter()
        .filter(|f| {
            f.normal
                .is_some_and(|n| (0..3).all(|k| (n[k] - normal[k]).abs() < 1e-6))
                && (f.centroid[axis] - coord).abs() < 1e-6
        })
        .map(|f| format!("face:{}", b.faces[f.index as usize]))
        .collect();
    assert!(!out.is_empty(), "no face with normal {normal:?} at {coord}");
    out
}

fn setup(rg: &Regen) -> Map<String, Value> {
    // The base and the upright both start at z = 0: the bottom is two faces.
    let bottom = face_refs(rg, [0.0, 0.0, -1.0], 2, 0.0);
    let top = face_refs(rg, [0.0, 0.0, 1.0], 2, 46.0);
    let mut m = Map::new();
    m.insert(
        "study".into(),
        json!({ "kind": "study", "material": "petg" }),
    );
    m.insert(
        "fx1".into(),
        json!({ "kind": "fixture", "name": "Base", "faces": bottom }),
    );
    m.insert("ld1".into(), json!({ "kind": "load", "type": "force", "name": "Push", "faces": top, "force_n": 50, "direction": "-y" }));
    m
}

fn req(v: Value) -> FeaRequest {
    serde_json::from_value(v).unwrap()
}

fn f32s(s: &str) -> Vec<f32> {
    let b = base64::engine::general_purpose::STANDARD.decode(s).unwrap();
    b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect()
}

#[test]
fn bracket_end_to_end() {
    let rg = bracket();
    let s = setup(&rg);

    let chk = fea(&rg, &req(json!({ "action": "check" })), &s).unwrap();
    println!("check: {chk}");
    assert_eq!(chk["ready"], true);
    assert!((chk["items"][0]["area_mm2"].as_f64().unwrap() - 2400.0).abs() < 1.0);

    let out = fea(
        &rg,
        &req(json!({ "action": "run", "mesh": true, "element_size": 2.0 })),
        &s,
    )
    .unwrap();
    println!("run: {}", out["sentence"]);
    println!("mesh: {}", out["mesh"]);
    println!("timings: {} solver: {}", out["timings_ms"], out["solver"]);
    println!("equilibrium: {}", out["equilibrium"]);
    println!("band: {}", out["critical_layer_band"]);
    println!("bytes: {}", out["field"]["bytes"]);
    assert_eq!(out["ok"], true);
    assert_eq!(out["reused"], false);
    // The supports carry the 50 N.
    let r = &out["equilibrium"]["reaction_n"];
    assert!((r[1].as_f64().unwrap() - 50.0).abs() < 1e-6, "{r}");
    // Beam check on the upright (cantilever 40 mm above the base, 60 wide, 6 thick): σ = 6 M / (b t²).
    let m = 50.0 * 40.0;
    let beam = 6.0 * m / (60.0 * 36.0);
    let vm = out["max_von_mises"]["mpa"].as_f64().unwrap();
    println!("upright root bending stress (beam) {beam:.3} MPa vs max von Mises {vm:.3} MPa");
    // Three linear tetrahedra through 6 mm are stiff and average the stress over their depth, so
    // the element maximum sits well under beam theory here; a finer mesh closes on it (below).
    assert!(vm > 0.5 * beam && vm < 4.0 * beam, "{vm} vs {beam}");
    // Printed Z-up, the upright's root is pulled across its layers.
    assert_eq!(out["critical_layer_band"]["governed_by"], "layer_tension");
    let h = out["critical_layer_band"]["height_mm"].as_f64().unwrap();
    assert!((4.0..=12.0).contains(&h), "critical height {h}");
    // Field: finite, legends equal the field's extremes.
    let f = &out["field"];
    let vmf = f32s(f["channels"]["von_mises"].as_str().unwrap());
    let sf = f32s(f["channels"]["safety_factor"].as_str().unwrap());
    let dv = f32s(f["channels"]["displacement_vector"].as_str().unwrap());
    let pos = f32s(f["positions"].as_str().unwrap());
    assert_eq!(vmf.len() * 3, pos.len());
    assert_eq!(dv.len(), pos.len());
    assert!(vmf.iter().chain(&sf).chain(&dv).all(|x| x.is_finite()));
    let lmin = f["legends"]["von_mises"]["min"].as_f64().unwrap();
    let lmax = f["legends"]["von_mises"]["max"].as_f64().unwrap();
    let mn = vmf.iter().cloned().fold(f32::INFINITY, f32::min) as f64;
    let mx = vmf.iter().cloned().fold(f32::NEG_INFINITY, f32::max) as f64;
    assert!((lmin - mn).abs() <= 1e-9 && (lmax - mx).abs() <= 1e-9);

    // The same request again: reused, and a client holding the hash gets no arrays.
    let hash = f["hash"].as_str().unwrap().to_string();
    let again = fea(
        &rg,
        &req(json!({ "action": "run", "mesh": true, "element_size": 2.0, "known": hash })),
        &s,
    )
    .unwrap();
    assert_eq!(again["reused"], true);
    assert_eq!(again["field"]["unchanged"], true);
    assert!(again["field"].get("positions").is_none());

    for size in [1.5, 1.0] {
        let fine = fea(
            &rg,
            &req(json!({ "action": "run", "element_size": size })),
            &s,
        )
        .unwrap();
        println!(
            "upright at {size} mm: max von Mises {} MPa ({:.0} % of beam), SF {}, {} tets, mesh {} ms, total {} ms, OCCT classified {} points",
            fine["max_von_mises"]["mpa"], fine["max_von_mises"]["mpa"].as_f64().unwrap() / beam * 100.0, fine["min_safety_factor"]["value"],
            fine["mesh"]["tets"], fine["timings_ms"]["mesh"], fine["timings_ms"]["total"], fine["mesh"]["classified_points"]
        );
    }

    let ori = fea(
        &rg,
        &req(json!({ "action": "orientation", "element_size": 2.0 })),
        &s,
    )
    .unwrap();
    println!("orientation: {}", ori["sentence"]);
    println!("orientation rows: {}", ori["candidates"]);
    println!("orientation verified: {}", ori["verified"]);
    assert_eq!(ori["reused_solve"], true);
    assert!(ori["best"]["improvement"].as_f64().unwrap() > 1.0);
}

#[test]
fn refusals() {
    let rg = bracket();
    let mut s = setup(&rg);
    s.remove("fx1");
    let e = fea(&rg, &req(json!({ "action": "run" })), &s).unwrap_err();
    println!("no fixture: {e}");
    assert!(e.contains("no fixture"));
    let s = setup(&rg);
    let e = fea(
        &rg,
        &req(json!({ "action": "run", "element_size": 0.2 })),
        &s,
    )
    .unwrap_err();
    println!("too fine: {e}");
    assert!(e.contains("tetrahedra at 0.2 mm") && e.contains("over the limit"));
    let mut s = setup(&rg);
    s.remove("study");
    let e = fea(&rg, &req(json!({ "action": "run" })), &s).unwrap_err();
    assert!(e.contains("material"), "{e}");
    let mut s = setup(&rg);
    s.insert(
        "fx1".into(),
        json!({ "kind": "fixture", "faces": ["face:nope"] }),
    );
    let e = fea(&rg, &req(json!({ "action": "run" })), &s).unwrap_err();
    assert!(e.contains("no face `face:nope`"), "{e}");
}

#[test]
fn materials_are_marked_typical() {
    let rg = bracket();
    let out = fea(&rg, &req(json!({ "action": "materials" })), &Map::new()).unwrap();
    let mats = out["materials"].as_array().unwrap();
    assert_eq!(mats.len(), 8);
    for m in mats {
        for k in [
            "e_mpa",
            "poisson",
            "density_g_cm3",
            "yield_mpa",
            "e_z_ratio",
            "yield_z_ratio",
        ] {
            assert_eq!(m[k]["source"], "typical", "{} {k}", m["key"]);
        }
    }
}
