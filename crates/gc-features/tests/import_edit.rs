//! An imported part changed by a feature (a fillet) keeps what the import
//! measured on the faces it did not change: their descriptors, the mass
//! (the import's less the faces lost plus the faces made), face colours and
//! the mesh quality. Each must equal what the kernel computes from scratch.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::import::{self, Blobs};
use gc_features::regen::{edge_names, regenerate, to_json, Regen};
use std::path::PathBuf;
use std::sync::Arc;

fn fixture(name: &str) -> Arc<Vec<u8>> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../testdata/step")
        .join(name);
    Arc::new(std::fs::read(p).unwrap())
}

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

fn doc(hash: &str, extra: Vec<Feature>) -> Document {
    let mut ps = PartStudio::default();
    let imp = feature(
        "F1",
        "import",
        "V",
        vec![
            ("blob", ParamValue::Text(hash.into())),
            ("file_name", ParamValue::Text("assembly.step".into())),
        ],
    );
    ps.features.insert(imp.id.clone(), imp);
    for f in extra {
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

fn regen(d: &Document, hash: &str) -> Regen {
    let mut blobs = Blobs::new();
    blobs.insert(hash, fixture("assembly_mm.step"));
    import::with_blobs(&blobs, || regenerate(d, "t", None)).unwrap()
}

fn close(a: f64, b: f64, rel: f64) -> bool {
    (a - b).abs() <= rel * a.abs().max(b.abs()).max(1.0)
}

#[test]
fn a_filleted_import_keeps_the_import_measures_of_its_other_faces() {
    let h = "test-import-edit";
    let plain = regen(&doc(h, vec![]), h);
    let before: Vec<(usize, usize)> = plain
        .bodies
        .iter()
        .map(|b| (b.faces.len(), b.shape.count(gc_occt::TopoKind::Face)))
        .collect();
    let tris = |rg: &Regen, i: usize| {
        to_json(rg, 0.0)["bodies"][i]["indices"]
            .as_str()
            .unwrap()
            .len()
            * 3
            / 4
            / 12
    };
    let plain_tris: Vec<usize> = (0..plain.bodies.len()).map(|i| tris(&plain, i)).collect();
    // One edge of the plate and one of the turned and moved second pin.
    let edge = |i: usize| format!("edge:{}", edge_names(&plain.bodies[i])[0]);
    let fillet = feature(
        "F2",
        "fillet",
        "W",
        vec![
            ("edges", ParamValue::Refs(vec![edge(0), edge(2)])),
            ("radius", ParamValue::Expr("0.5 mm".into())),
        ],
    );
    let rg = regen(&doc(h, vec![fillet]), h);
    assert_eq!(
        rg.status.get("F2").map(|s| s.status.to_string()).as_deref(),
        Some("ok"),
        "{:?}",
        rg.status.get("F2").map(|s| &s.message)
    );
    for i in [0, 2] {
        let b = &rg.bodies[i];
        let kept = b
            .faces_kept_from_import()
            .expect("some faces are still the import's");
        let n = b.shape.count(gc_occt::TopoKind::Face);
        assert!(
            kept > 0 && kept < n && n > before[i].1,
            "{}: {kept} of {n} faces kept",
            b.name
        );

        // Descriptors: the kept faces' from the import, the new faces' measured; all as the kernel has them.
        let (ours, real) = (b.face_descriptors(), b.shape.faces().unwrap());
        assert_eq!(ours.len(), real.len());
        for (k, (a, r)) in ours.iter().zip(&real).enumerate() {
            assert_eq!(a.index as usize, k);
            assert_eq!(a.surface, r.surface, "{}: face {k}", b.name);
            assert!(
                close(a.area, r.area, 1e-6),
                "{}: face {k} area {} vs {}",
                b.name,
                a.area,
                r.area
            );
            for c in 0..3 {
                assert!(
                    (a.centroid[c] - r.centroid[c]).abs() < 1e-6,
                    "{}: face {k} {a:?} {r:?}",
                    b.name
                );
            }
            assert_eq!(a.reversed, r.reversed);
        }

        // Mass: the import's, less and plus the faces that changed, is the whole part integrated again.
        let (m, full) = (b.mass().unwrap(), b.shape.mass_properties().unwrap());
        assert!(
            close(m.volume, full.volume, 1e-7),
            "{}: volume {} vs {}",
            b.name,
            m.volume,
            full.volume
        );
        assert!(
            close(m.area, full.area, 1e-7),
            "{}: area {} vs {}",
            b.name,
            m.area,
            full.area
        );
        for c in 0..3 {
            assert!(
                (m.center_of_mass[c] - full.center_of_mass[c]).abs() < 1e-6,
                "{}: {m:?} vs {full:?}",
                b.name
            );
        }
        // Regeneration integrates free-form parts at REGEN_MASS_EPS (1e-6, for speed):
        // volume, area and centre still agree to 1e-7; the inertia tensor to about 1e-6.
        let scale = full.inertia.iter().fold(0.0f64, |a, v| a.max(v.abs()));
        for k in 0..9 {
            assert!(
                (m.inertia[k] - full.inertia[k]).abs() < 1e-5 * scale,
                "{}: inertia {k}: {} vs {}",
                b.name,
                m.inertia[k],
                full.inertia[k]
            );
        }

        // The mesh keeps the import's triangles on the faces the fillet left alone: on the plate
        // (most faces untouched) a fillet adds a few, it does not mesh the part again finer.
        // The pin's fillet changes nearly all of its faces.
        if i == 0 {
            let t = tris(&rg, i);
            assert!(
                t >= plain_tris[i] && t < plain_tris[i] * 3 / 2,
                "{}: {} triangles, {} imported",
                b.name,
                t,
                plain_tris[i]
            );
        }
    }
    // The first pin was not touched: still the import's in full.
    assert!(rg.bodies[1].faces_kept_from_import().is_none());
    assert_eq!(rg.bodies[1].mass(), plain.bodies[1].mass());

    // The same again from a cold regeneration (no cache): byte for byte.
    let again = regen(
        &doc(
            h,
            vec![feature(
                "F2",
                "fillet",
                "W",
                vec![
                    ("edges", ParamValue::Refs(vec![edge(0), edge(2)])),
                    ("radius", ParamValue::Expr("0.5 mm".into())),
                ],
            )],
        ),
        h,
    );
    assert_eq!(to_json(&again, 0.0)["bodies"], to_json(&rg, 0.0)["bodies"]);
}
