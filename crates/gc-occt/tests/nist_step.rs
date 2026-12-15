//! NIST MBE PMI test models (https://www.nist.gov/document/nist-pmi-step-files,
//! "can be used without any restrictions"). Not committed (14 MB): set
//! NIST_STEP_DIR to the unzipped NIST-PMI-STEP-Files folder and run with
//! `--ignored`.

use gc_occt::io::read_step_file;
use gc_occt::pmi;
use std::path::PathBuf;
use std::time::{Duration, Instant};

fn nist(rel: &str) -> Option<PathBuf> {
    let dir = std::env::var_os("NIST_STEP_DIR")?;
    let p = PathBuf::from(dir).join(rel);
    p.exists().then_some(p)
}

/// One 44-span B-spline face of CTC 2 made the adaptive volume integral run
/// for good (an import that held a geometry worker at 100% CPU).
#[test]
#[ignore = "needs NIST_STEP_DIR"]
fn ctc_02_ap203_volume_finishes() {
    let Some(p) = nist("AP203 with PMI/nist_ctc_02_asme1_ap203.stp") else {
        eprintln!("NIST_STEP_DIR not set or file missing: skipped");
        return;
    };
    let parts = read_step_file(&p).unwrap();
    let t = Instant::now();
    let v: f64 = parts.iter().map(|s| s.shape.volume().unwrap()).sum();
    assert!(t.elapsed() < Duration::from_secs(30), "{:?}", t.elapsed());
    assert!(v > 1e6, "{v}");
}

/// NIST writes angles against a conversion-based DEGREE unit.
#[test]
#[ignore = "needs NIST_STEP_DIR"]
fn ctc_01_ap242_angle_reads_in_degrees() {
    let Some(p) = nist("nist_ctc_01_asme1_ap242-e1.stp") else {
        eprintln!("NIST_STEP_DIR not set or file missing: skipped");
        return;
    };
    let back = pmi::read_step(&std::fs::read(p).unwrap()).unwrap();
    let ang = back
        .iter()
        .find(|r| r.class == "dimension" && r.kind == "angle")
        .unwrap();
    assert!((ang.value - 60.0).abs() < 1e-9, "{}", ang.value);
    assert_eq!(ang.tolerance, Some((0.5, -0.5)));
}
