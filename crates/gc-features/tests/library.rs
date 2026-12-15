//! Standard parts library: the parts the browser inserts are rebuilt here with
//! OCCT, and their volumes and bounding boxes are checked against values worked
//! out by hand. The tabs and the expected values come from
//! `testdata/library/parts.json`, which `packages/ai-core/src/library/library.test.ts`
//! generates from the library's own recipes (and fails when it is stale).

use gc_core::model::{Document, Tab};
use gc_features::regen::regenerate_config;
use serde::Deserialize;

#[derive(Deserialize)]
struct Expected {
    /// None: the box (and holes) only, for parts measured against a reference file.
    volume: Option<f64>,
    min: [f64; 3],
    max: [f64; 3],
}

#[derive(Deserialize)]
struct Part {
    name: String,
    configuration: Option<String>,
    part: String,
    tab: Tab,
    expected: Expected,
}

#[derive(Deserialize)]
struct Fixture {
    parts: Vec<Part>,
}

fn fixture() -> Fixture {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../testdata/library/parts.json"
    );
    let text = std::fs::read_to_string(path).expect("testdata/library/parts.json");
    serde_json::from_str(&text).expect("valid fixture")
}

#[test]
fn library_parts_match_hand_computed_volumes_and_boxes() {
    let fx = fixture();
    assert_eq!(
        fx.parts.len(),
        6,
        "STS3215, M2.5 spacer, NEMA 17, 608, M3×10 and a 20T pulley"
    );
    for p in &fx.parts {
        let mut doc = Document::new("d", "library");
        let id = p.tab.id.clone();
        doc.tabs.insert(id.clone(), p.tab.clone());
        let rg = regenerate_config(&doc, &id, None, p.configuration.as_deref())
            .unwrap_or_else(|e| panic!("{}: {e}", p.name));
        for (f, st) in &rg.status {
            assert_eq!(st.status, "ok", "{}: feature {f}: {:?}", p.name, st.message);
        }
        assert_eq!(rg.bodies.len(), 1, "{}: one part", p.name);
        let body = &rg.bodies[0];
        assert_eq!(
            body.id, p.part,
            "{}: the part id instances point at",
            p.name
        );
        let mass = body.shape.mass_properties().expect("mass");
        if let Some(expected) = p.expected.volume {
            let rel = (mass.volume - expected).abs() / expected;
            println!(
                "{}: volume {:.3} mm³ (by hand {:.3}, {:+.4} %)",
                p.name,
                mass.volume,
                expected,
                (mass.volume / expected - 1.0) * 100.0
            );
            assert!(
                rel < 1e-3,
                "{}: volume {:.3} mm³, expected {:.3} (off by {:.4} %)",
                p.name,
                mass.volume,
                expected,
                rel * 100.0
            );
        }
        let bb = body.shape.bounding_box().expect("box").expect("non-empty");
        for k in 0..3 {
            assert!(
                (bb.min[k] - p.expected.min[k]).abs() < 0.01
                    && (bb.max[k] - p.expected.max[k]).abs() < 0.01,
                "{}: box {:?}..{:?}, expected {:?}..{:?}",
                p.name,
                bb.min,
                bb.max,
                p.expected.min,
                p.expected.max
            );
        }
    }
}

#[test]
fn library_screw_thread_and_motor_holes_are_real_features() {
    let fx = fixture();
    let screw = fx
        .parts
        .iter()
        .find(|p| p.name == "ISO 4762 M3×10")
        .expect("M3×10");
    let mut doc = Document::new("d", "library");
    doc.tabs.insert(screw.tab.id.clone(), screw.tab.clone());
    let rg = regenerate_config(&doc, &screw.tab.id, None, screw.configuration.as_deref()).unwrap();
    let threads = rg.threads();
    assert_eq!(threads.len(), 1, "a cosmetic thread on the shank");

    let motor = fx
        .parts
        .iter()
        .find(|p| p.name.starts_with("NEMA 17"))
        .expect("NEMA 17");
    let mut doc = Document::new("d", "library");
    doc.tabs.insert(motor.tab.id.clone(), motor.tab.clone());
    let rg = regenerate_config(&doc, &motor.tab.id, None, motor.configuration.as_deref()).unwrap();
    assert_eq!(rg.holes.len(), 4, "four tapped mounting holes");
    for h in &rg.holes {
        assert_eq!((h.size.as_str(), h.kind.as_str()), ("M3", "tapped"));
        assert!(
            (h.axis[2] + 1.0).abs() < 1e-9,
            "drilled down into the body: {:?}",
            h.axis
        );
        assert!((h.point[0].abs() - 15.5).abs() < 1e-9 && (h.point[1].abs() - 15.5).abs() < 1e-9);
    }
}

#[test]
fn sts3215_screw_pilots_and_horn_axis_match_the_reference_step() {
    let fx = fixture();
    let servo = fx
        .parts
        .iter()
        .find(|p| p.name == "Feetech STS3215 servo")
        .expect("STS3215");
    let mut doc = Document::new("d", "library");
    doc.tabs.insert(servo.tab.id.clone(), servo.tab.clone());
    let rg = regenerate_config(&doc, &servo.tab.id, None, servo.configuration.as_deref()).unwrap();
    // STS3215_03a.step, as GraphiCAD imports it: Ø1.5 pilots at x = 4.2 and -16.5 (top, z = 15.9) and
    // x = 4.2 and -20.3 (bottom, z = -15.9), y = ±10.25, the output axis at x = 12.5 and the case's top
    // face at z = 14.4. The library frame puts the output axis on the origin and that face at z = 0.
    let mut want: Vec<([f64; 3], f64)> = Vec::new();
    for y in [10.25, -10.25] {
        for x in [4.2, -16.5] {
            want.push(([x - 12.5, y, 15.9 - 14.4], -1.0));
        }
        for x in [4.2, -20.3] {
            want.push(([x - 12.5, y, -15.9 - 14.4], 1.0));
        }
    }
    assert_eq!(rg.holes.len(), 8, "four pilots on top, four underneath");
    for (p, dz) in &want {
        let h = rg
            .holes
            .iter()
            .find(|h| (0..3).all(|k| (h.point[k] - p[k]).abs() < 0.05))
            .unwrap_or_else(|| {
                panic!(
                    "no hole at {p:?}: {:?}",
                    rg.holes.iter().map(|h| h.point).collect::<Vec<_>>()
                )
            });
        assert!(
            (h.axis[2] - dz).abs() < 1e-9,
            "drilled into the case: {:?}",
            h.axis
        );
        assert_eq!(h.kind, "drilled");
    }
    // The horn's threaded holes: Ø2.5 on a Ø14 circle at 45° round the output axis.
    let faces = rg.bodies[0].shape.faces().unwrap();
    let ring: Vec<_> = faces
        .iter()
        .filter_map(|f| f.axis.as_ref().map(|a| (a, f.radius.unwrap_or(0.0))))
        .filter(|(a, r)| {
            (r - 1.25).abs() < 1e-6 && a.origin[2] > 0.0 && a.origin[0].hypot(a.origin[1]) > 1.0
        })
        .collect();
    assert_eq!(ring.len(), 4, "four horn holes");
    for (a, _) in ring {
        let (x, y) = (a.origin[0], a.origin[1]);
        assert!(
            ((x * x + y * y).sqrt() - 7.0).abs() < 0.05 && (x.abs() - y.abs()).abs() < 0.05,
            "{x} {y}"
        );
    }
}
