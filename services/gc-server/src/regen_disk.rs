//! Finished Part Studio results, kept on disk.
//!
//! The kept regeneration states (gc-features `regen::cache`) live in a
//! worker thread's memory: a restart or an idle expiry drops them, and the
//! next open of a Part Studio pays for every feature and every mesh again
//! (13 s for a 66-feature lamp). The answer to that open is the same JSON as
//! last time, so it is kept here and returned without the kernel.
//!
//! An entry is named by `regen::cache::result_key` (the regeneration's hash
//! chain) and the mesh quality, inside a directory named after this build:
//! a new server binary may regenerate differently, so it starts empty and
//! removes the directories of other builds.

use serde_json::Value;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::RwLock;
use std::time::SystemTime;

/// A result larger than this (as JSON) is not kept: one huge import would
/// push everything else out.
const MAX_ENTRY: usize = 512 << 20;

struct Store {
    dir: PathBuf,
    max_bytes: u64,
}

static STORE: RwLock<Option<Store>> = RwLock::new(None);
/// Bytes written since the last sweep; a sweep runs when this passes a
/// sixteenth of the budget, so the directory is not listed on every write.
static WRITTEN: AtomicU64 = AtomicU64::new(0);
static HITS: AtomicU64 = AtomicU64::new(0);
static MISSES: AtomicU64 = AtomicU64::new(0);
static TEMP: AtomicU64 = AtomicU64::new(0);

/// Identifies the geometry kernel version that produced cached results:
/// `GC_REGEN_DISK_BUILD` override, else the compile-time `GC_KERNEL_ID`
/// fingerprint of `gc-{core,sketch,occt,features}` (so UI/AI/API-only deploys
/// keep cached Part Studio results across restarts), else the binary metadata.
fn build_id() -> String {
    if let Ok(v) = std::env::var("GC_REGEN_DISK_BUILD") {
        let t = v.trim();
        if !t.is_empty()
            && t.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return t.to_string();
        }
    }
    if let Some(k) = option_env!("GC_KERNEL_ID") {
        if !k.is_empty() {
            return format!("k-{}", &k[..k.len().min(16)]);
        }
    }
    let mut h = blake3::Hasher::new();
    if let Ok(meta) = std::env::current_exe().and_then(std::fs::metadata) {
        h.update(&meta.len().to_le_bytes());
        if let Ok(d) = meta.modified().and_then(|t| {
            t.duration_since(SystemTime::UNIX_EPOCH)
                .map_err(std::io::Error::other)
        }) {
            h.update(&d.as_nanos().to_le_bytes());
        }
    }
    if let Ok(c) = std::env::var("GC_GIT_COMMIT") {
        h.update(c.as_bytes());
    }
    h.finalize().to_hex()[..16].to_string()
}

/// Keep results in `root` (None or `max_bytes == 0`: off).
pub fn configure(root: Option<PathBuf>, max_bytes: u64) -> std::io::Result<()> {
    configure_in(&STORE, root, max_bytes, &build_id())
}

fn configure_in(
    slot: &RwLock<Option<Store>>,
    root: Option<PathBuf>,
    max_bytes: u64,
    build: &str,
) -> std::io::Result<()> {
    let mut store = slot.write().unwrap_or_else(|p| p.into_inner());
    *store = None;
    let Some(root) = root.filter(|_| max_bytes > 0) else {
        return Ok(());
    };
    let dir = root.join(build);
    std::fs::create_dir_all(&dir)?;
    for e in std::fs::read_dir(&root)?.flatten() {
        if e.path() != dir && e.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    // Temp files of a process that died while writing.
    for e in std::fs::read_dir(&dir)?.flatten() {
        if e.file_name().to_string_lossy().ends_with(".tmp") {
            let _ = std::fs::remove_file(e.path());
        }
    }
    *store = Some(Store { dir, max_bytes });
    Ok(())
}

pub fn enabled() -> bool {
    STORE.read().unwrap_or_else(|p| p.into_inner()).is_some()
}

/// Fast existence check for `key` on disk (does not read or decompress).
pub fn exists(key: &str) -> bool {
    let file = {
        let store = STORE.read().unwrap_or_else(|p| p.into_inner());
        match store.as_ref() {
            Some(s) => path(&s.dir, key),
            None => return false,
        }
    };
    file.exists()
}

/// (hits, misses) since start.
pub fn stats() -> (u64, u64) {
    (HITS.load(Ordering::Relaxed), MISSES.load(Ordering::Relaxed))
}

fn path(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{key}.json.gz"))
}

/// The kept result for `key`. Blocking: call it off the async threads.
pub fn get(key: &str) -> Option<Value> {
    get_in(&STORE, key)
}

fn get_in(slot: &RwLock<Option<Store>>, key: &str) -> Option<Value> {
    let file = {
        let store = slot.read().unwrap_or_else(|p| p.into_inner());
        path(&store.as_ref()?.dir, key)
    };
    let read = || -> Option<Value> {
        let f = std::fs::File::open(&file).ok()?;
        let mut json = Vec::new();
        flate2::read::GzDecoder::new(std::io::BufReader::new(&f))
            .read_to_end(&mut json)
            .ok()?;
        let v = serde_json::from_slice(&json).ok()?;
        // The sweep removes the least recently used first.
        let _ = f.set_modified(SystemTime::now());
        Some(v)
    };
    let out = read();
    match out {
        Some(_) => HITS.fetch_add(1, Ordering::Relaxed),
        None => MISSES.fetch_add(1, Ordering::Relaxed),
    };
    out
}

/// Keep `value` under `key`. Blocking. Failures only cost the next open its
/// shortcut, so they are logged and dropped.
pub fn put(key: &str, value: &Value) {
    put_in(&STORE, key, value);
}

fn put_in(slot: &RwLock<Option<Store>>, key: &str, value: &Value) {
    let (dir, max_bytes) = {
        let store = slot.read().unwrap_or_else(|p| p.into_inner());
        match store.as_ref() {
            Some(s) => (s.dir.clone(), s.max_bytes),
            None => return,
        }
    };
    let file = path(&dir, key);
    if file.exists() {
        return;
    }
    let write = || -> std::io::Result<u64> {
        let json = serde_json::to_vec(value)?;
        if json.len() > MAX_ENTRY {
            return Ok(0);
        }
        // Written under another name first: a reader never sees half a file.
        let tmp = dir.join(format!(
            "{key}.{}.{}.tmp",
            std::process::id(),
            TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let done = (|| {
            let mut gz = flate2::write::GzEncoder::new(
                std::io::BufWriter::new(std::fs::File::create(&tmp)?),
                flate2::Compression::fast(),
            );
            gz.write_all(&json)?;
            gz.finish()?.flush()?;
            let bytes = std::fs::metadata(&tmp)?.len();
            std::fs::rename(&tmp, &file)?;
            Ok(bytes)
        })();
        if done.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        done
    };
    match write() {
        Ok(bytes) => {
            let since = WRITTEN.fetch_add(bytes, Ordering::Relaxed) + bytes;
            if since > max_bytes / 16 {
                WRITTEN.store(0, Ordering::Relaxed);
                sweep(&dir, max_bytes);
            }
        }
        Err(e) => tracing::warn!(error = %e, "could not keep a Component regen result on disk"),
    }
}

/// Removes the least recently used entries until the directory is under
/// nine tenths of `max_bytes`.
fn sweep(dir: &Path, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(SystemTime, u64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            // Skip concurrent staging files written by `put` so sweeping never
            // deletes an in-progress `.tmp` before `rename`.
            if p.extension().and_then(|s| s.to_str()) == Some("tmp") {
                return None;
            }
            let m = e.metadata().ok()?;
            m.is_file()
                .then(|| (m.modified().unwrap_or(SystemTime::UNIX_EPOCH), m.len(), p))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= max_bytes {
        return;
    }
    files.sort();
    for (_, len, p) in files {
        if total <= max_bytes / 10 * 9 {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total -= len;
        }
    }
}

/// What a request with `known` body hashes gets from a result kept in full:
/// a body the client holds goes by reference, as `regen::to_json_with` sends
/// it. Returns (bodies sent, bodies unchanged, triangles sent).
pub fn for_client(v: &mut Value, known: &std::collections::HashSet<String>) -> (usize, usize, u64) {
    let (mut sent, mut unchanged, mut triangles) = (0, 0, 0);
    for b in v
        .get_mut("bodies")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        let held = b["hash"].as_str().is_some_and(|h| known.contains(h));
        if held {
            unchanged += 1;
            *b = serde_json::json!({
                "id": b["id"], "name": b["name"], "hash": b["hash"], "unchanged": true,
            });
        } else {
            sent += 1;
            triangles += b["mesh_stats"]["all"]["triangles"].as_u64().unwrap_or(0);
        }
    }
    (sent, unchanged, triangles)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_results_per_build_and_within_budget() {
        let slot: RwLock<Option<Store>> = RwLock::new(None);
        let root = tempfile::tempdir().expect("temp dir");
        configure_in(&slot, Some(root.path().into()), 1 << 20, "build-a").expect("configure");
        assert!(slot.read().unwrap().is_some());
        assert!(get_in(&slot, "k1").is_none());
        let v = json!({ "bodies": [{ "id": "b", "name": "Part 1", "hash": "h1", "mesh": "x".repeat(1000) }] });
        put_in(&slot, "k1", &v);
        assert_eq!(get_in(&slot, "k1"), Some(v.clone()));

        // A restart of the same build still has it; another build does not,
        // and removes the old build's directory.
        configure_in(&slot, Some(root.path().into()), 1 << 20, "build-a").expect("configure");
        assert_eq!(get_in(&slot, "k1"), Some(v.clone()));
        configure_in(&slot, Some(root.path().into()), 1 << 20, "build-b").expect("configure");
        assert!(get_in(&slot, "k1").is_none());
        assert!(!root.path().join("build-a").exists());

        // Over budget, the least recently used entries go.
        let dir = root.path().join("build-b");
        for i in 0..40u64 {
            // Incompressible, ~64 KiB each.
            let noise: String = (0..2048)
                .map(|j| {
                    blake3::hash(&(i * 4096 + j).to_le_bytes())
                        .to_hex()
                        .to_string()
                })
                .collect();
            put_in(&slot, &format!("n{i}"), &json!({ "noise": noise }));
        }
        sweep(&dir, 1 << 20);
        let total: u64 = std::fs::read_dir(&dir)
            .expect("dir")
            .flatten()
            .map(|e| e.metadata().map(|m| m.len()).unwrap_or(0))
            .sum();
        assert!(total <= 1 << 20, "{total} bytes kept");
        assert!(get_in(&slot, "n39").is_some(), "the newest entry survives");

        configure_in(&slot, None, 0, "build-b").expect("off");
        assert!(slot.read().unwrap().is_none());
        assert!(get_in(&slot, "n39").is_none());
    }

    #[test]
    fn held_bodies_go_by_reference() {
        let mut v = json!({ "bodies": [
            { "id": "a", "name": "Part 1", "hash": "h1", "mesh": [1, 2, 3], "mesh_stats": { "all": { "triangles": 7 } } },
            { "id": "b", "name": "Part 2", "hash": "h2", "mesh": [4], "mesh_stats": { "all": { "triangles": 5 } } },
        ] });
        let known = ["h1".to_string()].into_iter().collect();
        assert_eq!(for_client(&mut v, &known), (1, 1, 5));
        assert_eq!(
            v["bodies"][0],
            json!({ "id": "a", "name": "Part 1", "hash": "h1", "unchanged": true })
        );
        assert_eq!(v["bodies"][1]["mesh"], json!([4]));
    }

    #[test]
    fn sweep_preserves_in_progress_tmp_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        let tmp = dir.path().join("inprogress.123.0.tmp");
        let old = dir.path().join("old.json.gz");
        std::fs::write(&tmp, vec![1u8; 4096]).unwrap();
        std::fs::write(&old, vec![2u8; 4096]).unwrap();
        sweep(dir.path(), 1024);
        assert!(tmp.exists(), ".tmp staging file must never be swept");
        assert!(!old.exists(), "expired cache entry should be swept");
    }
}
