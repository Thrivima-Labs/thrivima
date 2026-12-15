//! Peak memory of regenerating the SO-101 arm as one Component (every part
//! of the file in one import feature, `placement = parts`), which is what the
//! import dialog's "One for all parts" makes. Ignored by default (slow);
//! run with `cargo test -p gc-features --test import_memory -- --ignored --nocapture`.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::import::{self, Blobs};
use gc_features::regen::{regenerate, to_json};
use std::path::PathBuf;
use std::sync::Arc;

fn status_kb(key: &str) -> u64 {
    let s = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    s.lines()
        .find(|l| l.starts_with(key))
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

fn report(stage: &str, t0: std::time::Instant) {
    eprintln!(
        "{stage:<28} {:>7.1} s  rss {:>6} MB  peak {:>6} MB",
        t0.elapsed().as_secs_f64(),
        status_kb("VmRSS:") / 1024,
        status_kb("VmHWM:") / 1024
    );
}

#[test]
#[ignore]
fn so101_single_part_studio_peak_memory() {
    let p =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/step/SO101_Assembly.step");
    let bytes = Arc::new(std::fs::read(p).unwrap());
    let t0 = std::time::Instant::now();
    let hash = "so101-mem";
    let f = Feature {
        id: "F1".into(),
        name: "Import".into(),
        order: "V".into(),
        kind: "import".into(),
        params: [
            ("blob".to_string(), ParamValue::Text(hash.into())),
            (
                "file_name".to_string(),
                ParamValue::Text("SO101_Assembly.step".into()),
            ),
            ("placement".to_string(), ParamValue::Text("parts".into())),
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
    report("start", t0);
    import::parse(hash, true, "SO101_Assembly.step", None, Some(&bytes)).unwrap();
    report("parsed", t0);
    let mut blobs = Blobs::new();
    blobs.insert(hash, bytes.clone());
    for pass in ["cold", "warm"] {
        let t1 = std::time::Instant::now();
        let rg = import::with_blobs(&blobs, || regenerate(&d, "t", None)).unwrap();
        report(
            &format!("{pass}: regenerated ({} bodies)", rg.bodies.len()),
            t0,
        );
        let v = to_json(&rg, 0.0);
        let coloured = v["bodies"]
            .as_array()
            .map(|b| {
                b.iter()
                    .flat_map(|b| b["faces"].as_array().cloned().unwrap_or_default())
                    .filter(|f| f.get("color").is_some())
                    .count()
            })
            .unwrap_or(0);
        report(
            &format!("{pass}: to_json ({coloured} faces with their own colour)"),
            t0,
        );
        let s = serde_json::to_vec(&v).unwrap();
        report(&format!("{pass}: serialized {} MB", s.len() >> 20), t0);
        drop((s, v, rg));
        eprintln!("{pass}: {:.1} s", t1.elapsed().as_secs_f64());
    }
}
