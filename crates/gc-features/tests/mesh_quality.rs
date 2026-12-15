//! Display mesh quality per request (regen/output.rs): a draft request ships
//! fewer triangles, takes a finer body the client already holds instead of
//! meshing again, and never changes what a standard (editor) request gets.
//!
//! Its own test binary: the body output cache is process-wide, and
//! output_budget.rs shrinks it.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::output::{MeshQuality, Options, Stats};
use gc_features::regen::{cache, regenerate_config, to_json_with, Regen};
use serde_json::{json, Value};
use std::collections::HashSet;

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

/// A tall cylinder: two flat faces and a large curved one.
fn part() -> Document {
    let g = json!({
        "points": [{"id":"o","x":0.0,"y":0.0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":30.0}],
        "constraints": []
    });
    let mut ps = PartStudio::default();
    ps.features.insert(
        "s".into(),
        feature(
            "s",
            "sketch",
            "A0",
            vec![
                ("plane", ParamValue::Refs(vec!["plane:top".into()])),
                ("geometry", ParamValue::Json(g)),
            ],
        ),
    );
    ps.features.insert(
        "e".into(),
        feature(
            "e",
            "extrude",
            "A1",
            vec![
                ("profiles", ParamValue::Refs(vec!["region:s:c1".into()])),
                ("operation", ParamValue::Choice("new".into())),
                ("depth", ParamValue::Expr("60 mm".into())),
            ],
        ),
    );
    let mut d = Document::new("quality", "quality");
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

fn out(rg: &Regen, quality: MeshQuality, known: &HashSet<String>) -> (Value, Stats) {
    to_json_with(
        rg,
        &Options {
            known: Some(known),
            cache: true,
            quality,
        },
    )
}

fn hashes(v: &Value) -> HashSet<String> {
    v["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["hash"].as_str().unwrap().to_string())
        .collect()
}

fn unchanged(v: &Value) -> usize {
    v["bodies"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|b| b["unchanged"] == json!(true))
        .count()
}

#[test]
fn draft_ships_fewer_triangles_and_never_changes_the_editors_mesh() {
    cache::set_enabled(true);
    let rg = regenerate_config(&part(), "t", None, None).expect("regenerates");
    let none = HashSet::new();

    // Nothing made yet: a draft of its own, sent in full.
    let (draft_full, s_draft) = out(&rg, MeshQuality::Draft, &none);
    assert!(s_draft.bodies_sent >= 1);
    assert_eq!(
        draft_full["bodies"][0]["mesh_stats"]["quality"],
        json!("draft")
    );
    assert!(
        s_draft.mesh_ms > 0.0
            && s_draft.mass_ms > 0.0
            && s_draft.mesh_ms + s_draft.mass_ms <= s_draft.output_ms,
        "tessellation and mass are parts of the output time: {s_draft:?}"
    );
    let draft_hashes = hashes(&draft_full);

    // The editor's own (standard) request, holding that draft: its own mesh, in full.
    let (std_full, s_std) = out(&rg, MeshQuality::Standard, &draft_hashes);
    assert_eq!(s_std.bodies_sent, s_draft.bodies_sent);
    assert_eq!(unchanged(&std_full), 0);
    assert_eq!(
        std_full["bodies"][0]["mesh_stats"]["quality"],
        json!("standard")
    );
    assert!(
        s_draft.triangles_sent * 2 < s_std.triangles_sent,
        "draft {} triangles vs standard {}",
        s_draft.triangles_sent,
        s_std.triangles_sent
    );
    let std_hashes = hashes(&std_full);
    assert!(draft_hashes.is_disjoint(&std_hashes));
    assert!(
        serde_json::to_vec(&draft_full).unwrap().len()
            < serde_json::to_vec(&std_full).unwrap().len()
    );

    // Standard again, holding nothing: the same bodies, byte for byte (the same hashes).
    let (again, s_again) = out(&rg, MeshQuality::Standard, &none);
    assert_eq!(s_again.triangles_sent, s_std.triangles_sent);
    assert_eq!(hashes(&again), std_hashes);
}

#[test]
fn draft_takes_the_finer_output_already_made() {
    cache::set_enabled(true);
    let rg = regenerate_config(&part(), "t", None, None).expect("regenerates");
    let none = HashSet::new();
    let (std_full, s_std) = out(&rg, MeshQuality::Standard, &none);
    let std_hashes = hashes(&std_full);

    // The client holds the standard bodies: those, by reference, with nothing made.
    let (reuse, s) = out(&rg, MeshQuality::Draft, &std_hashes);
    assert_eq!(s.bodies_sent, 0, "{s:?}");
    assert_eq!(unchanged(&reuse), s_std.bodies_sent);
    assert_eq!(hashes(&reuse), std_hashes);
    assert_eq!((s.mesh_ms, s.mass_ms), (0.0, 0.0));

    // The client holds something else: the standard bodies in full, still with nothing made again.
    let other: HashSet<String> = ["0123456789abcdef".to_string()].into();
    let (full, s) = out(&rg, MeshQuality::Draft, &other);
    assert_eq!(s.bodies_sent, s_std.bodies_sent);
    assert_eq!(s.triangles_sent, s_std.triangles_sent);
    assert_eq!(hashes(&full), std_hashes);
    assert_eq!(
        full["bodies"][0]["mesh_stats"]["quality"],
        json!("standard")
    );
    assert_eq!((s.mesh_ms, s.mass_ms), (0.0, 0.0));

    // Without the output cache there is nothing made to take: a draft of its own.
    let (own, s) = to_json_with(
        &rg,
        &Options {
            known: Some(&std_hashes),
            cache: false,
            quality: MeshQuality::Draft,
        },
    );
    assert_eq!(s.bodies_unchanged, 0);
    assert_eq!(own["bodies"][0]["mesh_stats"]["quality"], json!("draft"));
}

/// Standard vs draft on real Part Studios, the way gc-server's regenerate
/// runs them (geometry.rs: the regeneration cache, then `to_json_with`).
/// Ignored; run on a document JSON (a branch snapshot's `doc`):
///
/// ```text
/// MESH_BENCH_DOC=doc.json MESH_BENCH_TABS=t1,t2 MESH_BENCH_OUT=/tmp/out \
///   cargo test --release -p gc-features --test mesh_quality -- --ignored --nocapture
/// ```
///
/// Prints one JSON line per tab and case, and writes each response's JSON to
/// `MESH_BENCH_OUT/<tab>-<case>.json` for measuring its compressed size. A
/// tab `coil` is added: 10 turns of a 2 mm section on Ø20, 5 mm pitch.
#[test]
#[ignore]
fn bench_standard_vs_draft() {
    let path = std::env::var("MESH_BENCH_DOC").expect("MESH_BENCH_DOC");
    let out_dir = std::env::var("MESH_BENCH_OUT").unwrap_or_else(|_| "/tmp".into());
    let mut doc: Document =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).expect("a document");
    let mut coil = PartStudio::default();
    coil.features.insert(
        "co".into(),
        feature(
            "co",
            "coil",
            "A",
            vec![
                ("diameter", ParamValue::Expr("20 mm".into())),
                ("turns", ParamValue::Expr("10".into())),
                ("pitch", ParamValue::Expr("5 mm".into())),
                ("section_size", ParamValue::Expr("2 mm".into())),
            ],
        ),
    );
    doc.tabs.insert(
        "coil".into(),
        Tab {
            id: "coil".into(),
            name: "Coil".into(),
            order: "zz".into(),
            kind: TabKind::PartStudio(coil),
        },
    );
    let tabs = std::env::var("MESH_BENCH_TABS").unwrap_or_else(|_| "coil".into());
    cache::set_enabled(true);
    for tab in tabs.split(',') {
        let slot = format!("bench|{tab}");
        let (rg, report) = gc_features::regen::cache::regenerate(&doc, tab, None, None, &slot)
            .expect("regenerates");
        let none = HashSet::new();
        let mut held: HashSet<String> = HashSet::new();
        // Draft first, while no finer output is made (a draft after standard takes the standard one).
        let cases: [(&str, MeshQuality, bool); 7] = [
            ("draft_cold", MeshQuality::Draft, false),
            ("draft_warm", MeshQuality::Draft, false),
            ("std_cold", MeshQuality::Standard, false),
            ("std_warm", MeshQuality::Standard, false),
            ("draft_after_std", MeshQuality::Draft, false),
            ("draft_holding_std", MeshQuality::Draft, true),
            ("std_holding_draft", MeshQuality::Standard, true),
        ];
        let mut std_hashes = HashSet::new();
        let mut draft_hashes = HashSet::new();
        for (name, q, holding) in cases {
            if holding {
                held = if q == MeshQuality::Draft {
                    std_hashes.clone()
                } else {
                    draft_hashes.clone()
                };
            }
            let known = if holding { &held } else { &none };
            let (v, s) = out(&rg, q, known);
            let t = std::time::Instant::now();
            let bytes = serde_json::to_vec(&v).unwrap();
            let ser_ms = t.elapsed().as_secs_f64() * 1000.0;
            match name {
                "std_cold" => std_hashes = hashes(&v),
                "draft_cold" => draft_hashes = hashes(&v),
                _ => {}
            }
            if name.ends_with("_cold") || name.contains("holding") {
                std::fs::write(format!("{out_dir}/{tab}-{name}.json"), &bytes).unwrap();
            }
            println!(
                "{}",
                json!({
                    "tab": tab, "case": name, "regen_ms": report.regen_ms, "features": report.features_rebuilt,
                    "output_ms": s.output_ms, "mesh_ms": s.mesh_ms, "mass_ms": s.mass_ms, "serialise_ms": (ser_ms * 100.0).round() / 100.0,
                    "triangles_sent": s.triangles_sent, "bodies_sent": s.bodies_sent,
                    "bodies_unchanged": s.bodies_unchanged, "json_bytes": bytes.len(),
                })
            );
        }
    }
}

/// A draft mesh's vertices sit far inside the round face, so the box sent with
/// a body is the B-rep's own: Ø60 reads 60 at every quality (the MCP's
/// bbox_mm read 35.992 for a Ø36 collar when it came from the mesh).
#[test]
fn bodies_carry_the_exact_brep_box_not_the_meshs() {
    let rg = regenerate_config(&part(), "t", None, None).expect("regenerates");
    let (v, _) = out(&rg, MeshQuality::Draft, &HashSet::new());
    let b = &v["bodies"][0]["bbox"];
    let get = |k: &str, i: usize| b[k][i].as_f64().expect("bbox min/max are numbers");
    for (i, (lo, hi)) in [(-30.0, 30.0), (-30.0, 30.0), (0.0, 60.0)]
        .into_iter()
        .enumerate()
    {
        assert!(
            (get("min", i) - lo).abs() < 1e-6 && (get("max", i) - hi).abs() < 1e-6,
            "axis {i}: {b}"
        );
    }
}
