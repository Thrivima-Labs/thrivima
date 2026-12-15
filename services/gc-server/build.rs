//! Compute a deterministic fingerprint (`GC_KERNEL_ID`) of the geometry kernel
//! sources (`gc-core`, `gc-sketch`, `gc-occt`, `gc-features`) so `regen_disk`
//! only invalidates cached Part Studio results on disk when the kernel itself
//! changes — never on frontend, AI, TTS, or server API-only deploys.

use std::fs;
use std::path::{Path, PathBuf};

const SCHEMA_TAG: &[u8] = b"gc-regen-disk-kernel-v1";

const KERNEL_INPUTS: &[&str] = &[
    "../../crates/gc-core/src",
    "../../crates/gc-sketch/src",
    "../../crates/gc-occt/src",
    "../../crates/gc-occt/cpp",
    "../../crates/gc-features/src",
    "../../crates/gc-features/Cargo.toml",
];

fn collect(path: &Path, out: &mut Vec<PathBuf>) {
    if path.is_file() {
        out.push(path.to_path_buf());
        return;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return;
    };
    let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    children.sort();
    for child in children {
        collect(&child, out);
    }
}

fn fnv1a_update(h: &mut u64, bytes: &[u8]) {
    const PRIME: u64 = 0x100000001b3;
    for &b in bytes {
        *h ^= u64::from(b);
        *h = h.wrapping_mul(PRIME);
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let mut files = Vec::new();
    for rel in KERNEL_INPUTS {
        let full = manifest_dir.join(rel);
        println!("cargo:rerun-if-changed={}", full.display());
        collect(&full, &mut files);
    }
    files.sort();
    // Two independent 64-bit FNV-1a lanes (different offsets/salts) → 128-bit hex digest.
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0x84222325cbf29ce4;
    fnv1a_update(&mut h1, SCHEMA_TAG);
    fnv1a_update(&mut h2, SCHEMA_TAG);
    for file in files {
        let rel = file
            .strip_prefix(&manifest_dir)
            .unwrap_or(&file)
            .to_string_lossy()
            .replace('\\', "/");
        println!("cargo:rerun-if-changed={}", file.display());
        fnv1a_update(&mut h1, rel.as_bytes());
        fnv1a_update(&mut h1, &[0]);
        fnv1a_update(&mut h2, &[0xff]);
        fnv1a_update(&mut h2, rel.as_bytes());
        if let Ok(bytes) = fs::read(&file) {
            fnv1a_update(&mut h1, &bytes);
            fnv1a_update(&mut h2, &bytes);
        }
    }
    println!("cargo:rustc-env=GC_KERNEL_ID={h1:016x}{h2:016x}");
}
