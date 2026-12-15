//! Where a cold import's time goes, on any STEP file: parse, first
//! regeneration (meshes and face analysis), warm regeneration. Ignored by
//! default; run with
//! `GC_IMPORT_PROBE=/path/file.step cargo test --release -p gc-features --test import_probe -- --ignored --nocapture`.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::import::{self, Blobs};
use gc_features::regen::{regenerate, to_json};
use std::sync::Arc;

fn doc(hash: &str, name: &str) -> Document {
    let f = Feature {
        id: "F1".into(),
        name: "Import".into(),
        order: "V".into(),
        kind: "import".into(),
        params: [
            ("blob".to_string(), ParamValue::Text(hash.into())),
            ("file_name".to_string(), ParamValue::Text(name.into())),
            ("colors".to_string(), ParamValue::Bool(true)),
        ]
        .into_iter()
        .collect(),
        suppressed: false,
    };
    let mut ps = PartStudio::default();
    ps.features.insert(f.id.clone(), f);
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

#[test]
#[ignore]
fn probe() {
    let Ok(path) = std::env::var("GC_IMPORT_PROBE") else {
        eprintln!("set GC_IMPORT_PROBE to a STEP file");
        return;
    };
    let bytes = Arc::new(std::fs::read(&path).unwrap());
    let hash = "probe";
    let name = path.rsplit('/').next().unwrap_or("probe.step").to_string();
    let dir = std::env::temp_dir().join(format!("gc-import-probe-{}", std::process::id()));
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let size = || {
        std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok()?.metadata().ok())
            .map(|m| m.len())
            .sum::<u64>()
    };
    let t = std::time::Instant::now();
    let parsed = import::parse(hash, true, &name, None, Some(&bytes)).unwrap();
    eprintln!(
        "parse + save     {:>8.1} s  ({} products, {} leaves, {} MB on disk)",
        t.elapsed().as_secs_f64(),
        parsed.products.len(),
        parsed.leaves.len(),
        size() >> 20
    );
    drop(parsed);
    let d = doc(hash, &name);
    let regen = |pass: &str, blobs: &Blobs| {
        let t = std::time::Instant::now();
        let rg = import::with_blobs(blobs, || regenerate(&d, "t", None)).unwrap();
        let r = t.elapsed().as_secs_f64();
        let t = std::time::Instant::now();
        let v = to_json(&rg, 0.0);
        eprintln!(
            "{pass:<16} {r:>8.1} s  to_json {:>6.1} s  ({} bodies, {} MB json, {} MB on disk)",
            t.elapsed().as_secs_f64(),
            rg.bodies.len(),
            v.to_string().len() >> 20,
            size() >> 20
        );
    };
    let mut blobs = Blobs::new();
    blobs.insert(hash, bytes.clone());
    regen("first regen", &blobs);
    regen("second regen", &blobs);
    // A restart: memory is gone, and the server finds the parse on disk.
    import::clear_cache();
    let t = std::time::Instant::now();
    import::parse(hash, true, &name, None, None).unwrap();
    eprintln!("load from disk   {:>8.1} s", t.elapsed().as_secs_f64());
    import::clear_cache();
    regen("regen, restarted", &Blobs::new());
    regen("again", &Blobs::new());
    eprintln!("{:?}", import::disk_stats());
    let _ = std::fs::remove_dir_all(&dir);
}
