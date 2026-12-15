//! XDE import: product trees, placements, names, colours, units and healing.
//!
//! The fixtures in `testdata/step/` are written by `generate_fixtures`
//! (ignored; run it with `--ignored` after changing the writer).

use gc_occt::xde::{self, CadFormat, ProductTree, WriteInstance, WriteProduct, IDENTITY};
use gc_occt::{Frame, Shape};
use std::path::PathBuf;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/step")
}

fn translate(x: f64, y: f64, z: f64) -> [f64; 16] {
    let mut m = IDENTITY;
    m[3] = x;
    m[7] = y;
    m[11] = z;
    m
}

/// 90° about Z, then a translation.
fn rot_z90(x: f64, y: f64, z: f64) -> [f64; 16] {
    [
        0.0, -1.0, 0.0, x, 1.0, 0.0, 0.0, y, 0.0, 0.0, 1.0, z, 0.0, 0.0, 0.0, 1.0,
    ]
}

fn bbox_size(s: &Shape) -> [f64; 3] {
    s.bounding_box().unwrap().unwrap().size()
}

fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

/// Plate (40 x 20 x 5, two 6 mm holes) and pin (r 3, h 12) under a
/// sub-assembly, placed three times: a small product tree with shared parts.
fn write_assembly(path: &std::path::Path, unit: &str, format: CadFormat) {
    // Holes where the pins stand, so a revolute mate has two round faces to meet.
    let holes: Vec<Shape> = [[10.0, 10.0], [30.0, 10.0]]
        .iter()
        .map(|c| {
            Shape::cylinder(
                3.0,
                20.0,
                Some(&Frame::new([c[0], c[1], -5.0], [0.0, 0.0, 1.0])),
            )
            .unwrap()
        })
        .collect();
    let plate = Shape::cuboid([0.0; 3], [40.0, 20.0, 5.0])
        .unwrap()
        .cut(&holes)
        .unwrap()
        .shape;
    let pin = Shape::cylinder(3.0, 12.0, Some(&Frame::new([0.0; 3], [0.0, 0.0, 1.0]))).unwrap();
    let products = vec![
        WriteProduct {
            name: "Bracket assembly".into(),
            shape: None,
            color: None,
        },
        WriteProduct {
            name: "Pin set".into(),
            shape: None,
            color: None,
        },
        WriteProduct {
            name: "Plate".into(),
            shape: Some(plate),
            color: Some([0.8, 0.2, 0.2, 1.0]),
        },
        WriteProduct {
            name: "Pin".into(),
            shape: Some(pin),
            color: Some([0.2, 0.4, 0.9, 1.0]),
        },
    ];
    let instances = vec![
        WriteInstance {
            parent: 0,
            product: 2,
            name: "Plate:1".into(),
            transform: IDENTITY,
        },
        WriteInstance {
            parent: 0,
            product: 1,
            name: "Pin set:1".into(),
            transform: translate(0.0, 0.0, 5.0),
        },
        WriteInstance {
            parent: 1,
            product: 3,
            name: "Pin:1".into(),
            transform: translate(10.0, 10.0, 0.0),
        },
        WriteInstance {
            parent: 1,
            product: 3,
            name: "Pin:2".into(),
            transform: rot_z90(30.0, 10.0, 0.0),
        },
    ];
    xde::write(path, &products, &instances, format, unit).unwrap();
}

fn write_box(path: &std::path::Path, unit: &str, format: CadFormat) {
    let b = Shape::cuboid([0.0; 3], [10.0, 20.0, 30.0]).unwrap();
    xde::write(
        path,
        &[WriteProduct {
            name: "Block".into(),
            shape: Some(b),
            color: None,
        }],
        &[],
        format,
        unit,
    )
    .unwrap();
}

#[test]
#[ignore = "writes testdata/step fixtures"]
fn generate_fixtures() {
    let dir = fixtures();
    std::fs::create_dir_all(&dir).unwrap();
    write_assembly(&dir.join("assembly_mm.step"), "MM", CadFormat::Step);
    write_box(&dir.join("block_m.step"), "M", CadFormat::Step);
    write_box(&dir.join("block_in.step"), "INCH", CadFormat::Step);
    write_box(&dir.join("block_in.igs"), "IN", CadFormat::Iges);
}

fn read(name: &str, heal: bool) -> ProductTree {
    let data = std::fs::read(fixtures().join(name)).unwrap();
    let format = CadFormat::sniff(&data).unwrap();
    assert_eq!(Some(format), CadFormat::from_name(name));
    ProductTree::read(&data, format, heal).unwrap()
}

#[test]
fn assembly_tree_names_colours_and_placements() {
    let t = read("assembly_mm.step", true);
    assert!(t.unit.to_ascii_uppercase().contains("MILLI"), "{}", t.unit);
    assert!(close(t.unit_mm, 1.0, 1e-12));
    let names: Vec<&str> = t.products.iter().map(|p| p.name.as_str()).collect();
    for n in ["Bracket assembly", "Pin set", "Plate", "Pin"] {
        assert!(names.contains(&n), "{names:?}");
    }
    let parts: Vec<_> = t.products.iter().filter(|p| !p.is_assembly).collect();
    assert_eq!(parts.len(), 2, "shared product read once");
    for p in &parts {
        assert_eq!((p.solids, p.shells, p.free_faces), (1, 0, 0), "{}", p.name);
        assert!(p.shape.is_some());
    }
    let plate = parts.iter().find(|p| p.name == "Plate").unwrap();
    let c = plate.color.expect("plate colour");
    assert!(
        close(c[0] as f64, 0.8, 0.01) && close(c[1] as f64, 0.2, 0.01),
        "{c:?}"
    );
    let leaves = t.leaves();
    assert_eq!(leaves.len(), 3);
    // World positions: the second pin is rotated and sits under the
    // sub-assembly's +5 Z.
    let pin = t.products.iter().position(|p| p.name == "Pin").unwrap();
    let pins: Vec<_> = leaves.iter().filter(|l| l.product == pin).collect();
    assert_eq!(pins.len(), 2);
    assert!(close(pins[0].transform[3], 10.0, 1e-9) && close(pins[0].transform[11], 5.0, 1e-9));
    assert!(close(pins[1].transform[3], 30.0, 1e-9) && close(pins[1].transform[4], 1.0, 1e-9));
    let placed = t.products[pin]
        .shape
        .as_ref()
        .unwrap()
        .located(&pins[1].transform)
        .unwrap();
    let bb = placed.bounding_box().unwrap().unwrap();
    assert!(
        close(bb.min[2], 5.0, 1e-6) && close(bb.max[2], 17.0, 1e-6),
        "{bb:?}"
    );
    assert!(close(bb.center()[0], 30.0, 1e-6), "{bb:?}");
    assert_eq!(leaves[0].path.len(), 2, "root → plate");
    assert_eq!(t.totals(), (2, 0, 0));
}

#[test]
fn reads_are_deterministic() {
    let a = read("assembly_mm.step", true);
    let b = read("assembly_mm.step", true);
    let ids = |t: &ProductTree| t.products.iter().map(|p| p.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&a), ids(&b));
    for (p, q) in a.products.iter().zip(&b.products) {
        if let (Some(s), Some(r)) = (&p.shape, &q.shape) {
            let (fs, fr) = (s.faces().unwrap(), r.faces().unwrap());
            assert_eq!(fs.len(), fr.len());
            for (x, y) in fs.iter().zip(&fr) {
                assert!(close(x.area, y.area, 1e-9));
            }
        }
    }
}

#[test]
fn metres_and_inches_come_in_as_millimetres() {
    for (file, unit_mm) in [
        ("block_m.step", 1000.0),
        ("block_in.step", 25.4),
        ("block_in.igs", 25.4),
    ] {
        let t = read(file, false);
        assert!(
            close(t.unit_mm, unit_mm, 1e-9),
            "{file}: {} {}",
            t.unit,
            t.unit_mm
        );
        let part = t.products.iter().find(|p| !p.is_assembly).unwrap();
        let size = bbox_size(part.shape.as_ref().unwrap());
        for (got, want) in size.iter().zip([10.0, 20.0, 30.0]) {
            assert!(close(*got, want, 1e-3), "{file}: {size:?}");
        }
    }
}

#[test]
fn iges_heals_into_a_solid() {
    let t = read("block_in.igs", true);
    let part = t.products.iter().find(|p| !p.is_assembly).unwrap();
    assert_eq!(part.solids, 1, "{part:?}");
    let v = part.shape.as_ref().unwrap().volume().unwrap();
    assert!(close(v, 6000.0, 1.0), "{v}");
}

#[test]
fn bad_data_is_an_error() {
    assert!(ProductTree::read(b"not a step file", CadFormat::Step, true).is_err());
    assert_eq!(CadFormat::sniff(b"hello"), None);
}

#[test]
fn binary_brep_keeps_topology_order() {
    let t = read("assembly_mm.step", true);
    let s = t.products.iter().find_map(|p| p.shape.clone()).unwrap();
    let back = Shape::from_brep_bin(&s.to_brep_bin().unwrap()).unwrap();
    let (a, b) = (s.faces().unwrap(), back.faces().unwrap());
    assert_eq!(a.len(), b.len());
    for (x, y) in a.iter().zip(&b) {
        assert!(close(x.area, y.area, 1e-9) && x.centroid == y.centroid);
    }
}

/// Timing probe on real files: `GC_IMPORT_PROBE=<dir or file> cargo test -p gc-occt --test xde probe -- --ignored --nocapture`.
#[test]
#[ignore = "needs GC_IMPORT_PROBE"]
fn probe() {
    let Ok(p) = std::env::var("GC_IMPORT_PROBE") else {
        return;
    };
    let p = PathBuf::from(p);
    let files: Vec<PathBuf> = if p.is_dir() {
        let mut v: Vec<_> = std::fs::read_dir(&p)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        v.sort();
        v
    } else {
        vec![p]
    };
    for f in files {
        let data = std::fs::read(&f).unwrap();
        let Some(fmt) = CadFormat::sniff(&data) else {
            continue;
        };
        let t0 = std::time::Instant::now();
        let t = ProductTree::read(&data, fmt, true).unwrap();
        let read_ms = t0.elapsed().as_secs_f64() * 1e3;
        let leaves = t.leaves();
        let parts = t.products.iter().filter(|p| !p.is_assembly).count();
        let mut bb = [f64::MAX, f64::MAX, f64::MAX, f64::MIN, f64::MIN, f64::MIN];
        for l in &leaves {
            if let Some(s) = &t.products[l.product].shape {
                if let Ok(Some(b)) = s.located(&l.transform).unwrap().bounding_box_fast() {
                    for i in 0..3 {
                        bb[i] = bb[i].min(b.min[i]);
                        bb[i + 3] = bb[i + 3].max(b.max[i]);
                    }
                }
            }
        }
        let t1 = std::time::Instant::now();
        let mut bytes = 0;
        for p in &t.products {
            if let Some(s) = &p.shape {
                let b = s.to_brep_bin().unwrap();
                bytes += b.len();
                Shape::from_brep_bin(&b).unwrap();
            }
        }
        println!(
            "{}: {:.0} ms read+heal, unit {} ({}), {} products ({} parts), {} instances, {} leaves, totals {:?}, size {:.1} x {:.1} x {:.1} mm, bin brep {} KB round trip {:.0} ms, warnings {:?}",
            f.file_name().unwrap().to_string_lossy(),
            read_ms,
            t.unit,
            t.unit_mm,
            t.products.len(),
            parts,
            t.instances.len(),
            leaves.len(),
            t.totals(),
            bb[3] - bb[0],
            bb[4] - bb[1],
            bb[5] - bb[2],
            bytes / 1024,
            t1.elapsed().as_secs_f64() * 1e3,
            t.warnings
        );
        for p in t.products.iter().filter(|p| !p.is_assembly).take(40) {
            println!(
                "   part {} {:?} solids {} shells {} faces {} colour {:?} facecolours {}",
                p.id,
                p.name,
                p.solids,
                p.shells,
                p.free_faces,
                p.color,
                p.face_colors.len()
            );
        }
    }
}
