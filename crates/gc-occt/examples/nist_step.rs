//! NIST MBE PMI test files through the kernel: each STEP file's parts (valid?
//! volume, faces, read time) and, for the AP242 files, the semantic PMI the
//! XDE reader recovers, by class and kind. Usage: nist_step <dir> [<dir>...]
//! Prints one line per file and part.

use gc_occt::{io, pmi};
use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

fn main() {
    let mut files: Vec<std::path::PathBuf> = Vec::new();
    for d in std::env::args().skip(1) {
        let p = Path::new(&d);
        if p.is_file() {
            files.push(p.to_path_buf());
            continue;
        }
        for e in std::fs::read_dir(p).expect("dir").flatten() {
            let f = e.path();
            if f.extension().is_some_and(|x| x.eq_ignore_ascii_case("stp")) {
                files.push(f);
            }
        }
    }
    files.sort();
    for f in files {
        let name = f.file_name().unwrap().to_string_lossy().to_string();
        let t = Instant::now();
        let parts = io::read_step_file(&f);
        let read_ms = t.elapsed().as_millis();
        let mut out = format!("FILE {name} read_ms={read_ms}");
        match parts {
            Err(e) => out += &format!(" ERROR={e}"),
            Ok(parts) => {
                for p in &parts {
                    let valid = p.shape.is_valid().ok();
                    let volume = p.shape.volume().ok();
                    let faces = p.shape.faces().map(|f| f.len()).ok();
                    let healed = if valid == Some(false) {
                        p.shape.fix(1e-6).ok().and_then(|s| s.is_valid().ok())
                    } else {
                        None
                    };
                    out += &format!(
                        "\n  PART {:?} valid={valid:?} valid_after_fix={healed:?} volume_mm3={:?} faces={faces:?}",
                        p.name.as_deref().unwrap_or(""),
                        volume.map(|v| (v * 10.0).round() / 10.0)
                    );
                }
                out += &format!("\n  PARTS {}", parts.len());
            }
        }
        if name.contains("ap242") {
            let t = Instant::now();
            match std::fs::read(&f)
                .map_err(|e| e.to_string())
                .and_then(|b| pmi::read_step(&b).map_err(|e| e.to_string()))
            {
                Err(e) => out += &format!("\n  PMI_ERROR {e}"),
                Ok(items) => {
                    if std::env::var_os("NIST_VERBOSE").is_some() {
                        for i in &items {
                            let at = |v: &[([f64; 3], bool)]| {
                                v.iter()
                                    .map(|(p, face)| {
                                        format!(
                                            "{}({:.1},{:.1},{:.1})",
                                            if *face { "F" } else { "E" },
                                            p[0],
                                            p[1],
                                            p[2]
                                        )
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ")
                            };
                            out += &format!(
                                "\n  ITEM {}:{} value={} tol={:?} dia={} mat={} name={:?} datums={:?} first=[{}] second=[{}]",
                                i.class, i.kind, i.value, i.tolerance, i.diameter_zone, i.material, i.name, i.datums,
                                at(&i.first), at(&i.second)
                            );
                        }
                    }
                    let mut by: BTreeMap<String, usize> = BTreeMap::new();
                    let (mut with_targets, mut mmc, mut dia, mut tol) = (0, 0, 0, 0);
                    for i in &items {
                        *by.entry(format!("{}:{}", i.class, i.kind)).or_default() += 1;
                        if !i.first.is_empty() {
                            with_targets += 1;
                        }
                        if i.material != 0 {
                            mmc += 1;
                        }
                        if i.diameter_zone {
                            dia += 1;
                        }
                        if i.tolerance.is_some() {
                            tol += 1;
                        }
                    }
                    out += &format!(
                        "\n  PMI items={} with_targets={with_targets} material_modifier={mmc} diameter_zone={dia} dims_with_tolerance={tol} read_ms={}\n  KINDS {:?}",
                        items.len(),
                        t.elapsed().as_millis(),
                        by
                    );
                }
            }
        }
        println!("{out}");
    }
}
