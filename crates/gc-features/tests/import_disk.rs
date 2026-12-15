//! The import disk cache: a restarted server reads a parse back instead of
//! the file, with the same bodies, names and faces, and survives damaged or
//! foreign files. Its own test binary: the cache directory is process-wide.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::import::{self, Blobs};
use gc_features::regen::{regenerate, to_json, Regen};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Tests take turns: each points the process-wide cache at its own directory.
static TURN: Mutex<()> = Mutex::new(());

fn fixture(name: &str) -> Arc<Vec<u8>> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../testdata/step")
        .join(name);
    Arc::new(std::fs::read(p).unwrap())
}

fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("gc-import-disk-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

fn files(dir: &PathBuf) -> Vec<(String, u64)> {
    let mut v: Vec<(String, u64)> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| {
                    let len = e.metadata().map(|m| m.len()).unwrap_or(0);
                    (e.file_name().to_string_lossy().into_owned(), len)
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

fn import_doc(hash: &str, file: &str) -> Document {
    let f = Feature {
        id: "F1".into(),
        name: "Import 1".into(),
        order: "V".into(),
        kind: "import".into(),
        params: [
            ("blob".to_string(), ParamValue::Text(hash.into())),
            ("file_name".to_string(), ParamValue::Text(file.into())),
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

fn regen(doc: &Document, hash: &str, bytes: Option<Arc<Vec<u8>>>) -> Regen {
    let mut blobs = Blobs::new();
    if let Some(b) = bytes {
        blobs.insert(hash, b);
    }
    import::with_blobs(&blobs, || regenerate(doc, "t", None)).unwrap()
}

/// What a client receives for the bodies: ids, names, colours, face names,
/// meshes and mass, exactly.
fn summary(rg: &Regen) -> serde_json::Value {
    let s = rg.status.get("F1").unwrap();
    assert_eq!(s.status.to_string(), "ok", "{:?}", s.message);
    let bodies = to_json(rg, 0.0)["bodies"].clone();
    assert!(bodies.as_array().is_some_and(|b| b.len() == 3), "{bodies}");
    bodies
}

#[test]
fn a_restart_reads_the_parse_back_with_the_same_bodies() {
    let _t = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let dir = scratch("restart");
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let h = "disk-restart";
    let d = import_doc(h, "assembly_mm.step");
    let before = import::disk_stats();

    let first = summary(&regen(&d, h, Some(fixture("assembly_mm.step"))));
    let saved = files(&dir);
    assert_eq!(saved.len(), 1, "{saved:?}");
    assert_eq!(saved[0].0, format!("{h}.heal.gcimp"));

    // A restart: nothing in memory, and no file bytes either.
    import::clear_cache();
    assert_eq!(import::uncached(&d), vec![h.to_string()]);
    let saves = import::disk_stats().saves;
    let again = summary(&regen(&d, h, None));
    assert_eq!(first, again);
    let after = import::disk_stats();
    assert_eq!(after.loads, before.loads + 1);
    // Meshes and face analyses came back too: nothing was made again to save.
    assert_eq!(after.saves, saves);
    assert_eq!(after.errors, before.errors, "{:?}", after.last_error);
    import::set_disk_cache(None, 0).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn display_meshes_are_saved_after_the_first_regeneration() {
    let _t = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let dir = scratch("meshes");
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let h = "disk-meshes";
    let bytes = fixture("assembly_mm.step");
    // The import dialog parses before any regeneration: no meshes yet.
    import::parse(h, true, "assembly_mm.step", None, Some(&bytes)).unwrap();
    let parsed_only = files(&dir)[0].1;
    regen(&import_doc(h, "assembly_mm.step"), h, Some(bytes));
    let meshed = files(&dir)[0].1;
    assert!(meshed > parsed_only, "{parsed_only} -> {meshed}");
    // Nothing new to write the second time.
    let saves = import::disk_stats().saves;
    regen(&import_doc(h, "assembly_mm.step"), h, None);
    assert_eq!(import::disk_stats().saves, saves);
    import::set_disk_cache(None, 0).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_damaged_file_is_parsed_again_and_replaced() {
    let _t = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let dir = scratch("damaged");
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let h = "disk-damaged";
    let bytes = fixture("block_m.step");
    import::parse(h, true, "block_m.step", None, Some(&bytes)).unwrap();
    let path = dir.join(format!("{h}.heal.gcimp"));
    let whole = std::fs::read(&path).unwrap();
    std::fs::write(&path, &whole[..whole.len() / 2]).unwrap();

    import::clear_cache();
    let errors = import::disk_stats().errors;
    // Without the file's bytes there is nothing to fall back on.
    assert!(import::parse(h, true, "block_m.step", None, None).is_err());
    assert_eq!(import::disk_stats().errors, errors + 1);
    assert!(!path.exists(), "the damaged copy is removed");
    // With them, it is parsed and written again.
    import::parse(h, true, "block_m.step", None, Some(&bytes)).unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().len(), whole.len() as u64);
    import::clear_cache();
    import::parse(h, true, "block_m.step", None, None).unwrap();
    import::set_disk_cache(None, 0).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn heal_and_raw_parses_are_separate_and_odd_hashes_stay_in_memory() {
    let _t = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let dir = scratch("keys");
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let bytes = fixture("block_m.step");
    import::parse("disk-keys", true, "b.step", None, Some(&bytes)).unwrap();
    import::parse("disk-keys", false, "b.step", None, Some(&bytes)).unwrap();
    import::parse("../escape", true, "b.step", None, Some(&bytes)).unwrap();
    let names: Vec<String> = files(&dir).into_iter().map(|f| f.0).collect();
    assert_eq!(names, ["disk-keys.heal.gcimp", "disk-keys.raw.gcimp"]);
    assert!(!dir.parent().unwrap().join("escape.heal.gcimp").exists());
    import::set_disk_cache(None, 0).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_least_recently_used_files_go_when_the_budget_is_full() {
    let _t = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let dir = scratch("budget");
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let block = fixture("block_m.step");
    import::parse("disk-old", true, "a.step", None, Some(&block)).unwrap();
    let one = files(&dir)[0].1;
    // Room for one file and a bit: the second write removes the first.
    import::set_disk_cache(Some(dir.clone()), one + one / 2).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    import::parse("disk-new", true, "b.step", None, Some(&block)).unwrap();
    let names: Vec<String> = files(&dir).into_iter().map(|f| f.0).collect();
    assert_eq!(names, ["disk-new.heal.gcimp"]);
    import::set_disk_cache(None, 0).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn defer_persist_coalesces_writes_until_flush_dirty() {
    let _t = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let dir = scratch("defer-persist");
    import::set_disk_cache(Some(dir.clone()), u64::MAX).unwrap();
    let h = "disk-defer";
    let bytes = fixture("assembly_mm.step");
    import::parse(h, true, "assembly_mm.step", None, Some(&bytes)).unwrap();
    let parsed_only = files(&dir)[0].1;
    let saves_before = import::disk_stats().saves;

    let doc = import_doc(h, "assembly_mm.step");
    assert_eq!(
        import::referenced_in_tab(&doc, "t"),
        vec![(h.to_string(), true)]
    );
    assert!(import::referenced_in_tab(&doc, "missing").is_empty());

    import::defer_persist(|| {
        regen(&doc, h, Some(bytes));
    });
    assert_eq!(import::disk_stats().saves, saves_before);
    assert_eq!(files(&dir)[0].1, parsed_only);

    import::flush_dirty();
    assert_eq!(import::disk_stats().saves, saves_before + 1);
    assert!(files(&dir)[0].1 > parsed_only);
    import::set_disk_cache(None, 0).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
