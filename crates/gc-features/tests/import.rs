//! The `import` feature: bodies, names, colours, ids, placements and errors.
//!
//! Each test uses its own blob hash: the parse cache is process-wide.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::import::{self, Blobs};
use gc_features::regen::{edge_names, regenerate, to_json, to_step, BodyKind, Regen};
use std::path::PathBuf;
use std::sync::Arc;

fn fixture(name: &str) -> Arc<Vec<u8>> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../testdata/step")
        .join(name);
    Arc::new(std::fs::read(p).unwrap())
}

fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}

fn import_doc(hash: &str, file: &str, extra: Vec<(&str, ParamValue)>) -> Document {
    let mut params: Vec<(String, ParamValue)> = vec![
        ("blob".into(), text(hash)),
        ("file_name".into(), text(file)),
    ];
    params.extend(extra.into_iter().map(|(k, v)| (k.to_string(), v)));
    let f = Feature {
        id: "F1".into(),
        name: "Import 1".into(),
        order: "V".into(),
        kind: "import".into(),
        params: params.into_iter().collect(),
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

fn regen_with(doc: &Document, hash: &str, bytes: Option<Arc<Vec<u8>>>) -> Regen {
    let mut blobs = Blobs::new();
    if let Some(b) = bytes {
        blobs.insert(hash, b);
    }
    import::with_blobs(&blobs, || regenerate(doc, "t", None)).unwrap()
}

fn status(rg: &Regen) -> (String, Option<String>) {
    let s = rg.status.get("F1").unwrap();
    (s.status.to_string(), s.message.clone())
}

#[test]
fn every_instance_becomes_a_placed_named_coloured_body() {
    let h = "test-asm-instances";
    let d = import_doc(h, "bracket.step", vec![]);
    assert_eq!(import::uncached(&d), vec![h.to_string()]);
    let rg = regen_with(&d, h, Some(fixture("assembly_mm.step")));
    assert_eq!(status(&rg).0, "ok", "{:?}", status(&rg));
    assert!(import::uncached(&d).is_empty(), "parsed once, cached");
    let ids: Vec<&str> = rg.bodies.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, ["F1.i0", "F1.i1", "F1.i2"]);
    let names: Vec<&str> = rg.bodies.iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, ["Plate", "Pin", "Pin (2)"]);
    let plate = &rg.bodies[0];
    let c = plate.color.unwrap();
    assert!(
        (c[0] - 0.8).abs() < 0.01 && (c[1] - 0.2).abs() < 0.01,
        "{c:?}"
    );
    assert!(plate.faces.iter().all(|f| f.starts_with("F1.import.i0.")));
    // The second pin sits at x = 30 after the 90° turn, on top of the plate.
    let bb = rg.bodies[2].shape.bounding_box().unwrap().unwrap();
    assert!(
        (bb.center()[0] - 30.0).abs() < 1e-6 && (bb.min[2] - 5.0).abs() < 1e-6,
        "{bb:?}"
    );
    // Edges are named from the import's face names, so fillets can refer to them.
    assert!(edge_names(plate)
        .iter()
        .all(|e| e.contains("F1.import.i0.")));
    let json = to_json(&rg, 0.0);
    assert_eq!(
        json["bodies"][0]["color"][0]
            .as_f64()
            .map(|x| (x * 10.0).round()),
        Some(8.0)
    );
    assert_eq!(
        json["features"]["F1"]["data"]["products"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    // Descriptors known from the import match what the kernel computes for
    // the placed body.
    let pin = &rg.bodies[2];
    let (pre, real) = (pin.face_descriptors(), pin.shape.faces().unwrap());
    assert_eq!(pre.len(), real.len());
    for (a, b) in pre.iter().zip(&real) {
        assert_eq!(a.surface, b.surface);
        for k in 0..3 {
            assert!((a.centroid[k] - b.centroid[k]).abs() < 1e-6, "{a:?} {b:?}");
        }
        // Only a plane's normal is well defined (a cylinder's centroid is on its axis).
        if let (gc_occt::SurfaceType::Plane, Some(x), Some(y)) = (a.surface, a.normal, b.normal) {
            assert!((0..3).all(|k| (x[k] - y[k]).abs() < 1e-6), "{a:?} {b:?}");
        }
        if let (Some(x), Some(y)) = (a.axis, b.axis) {
            let c = (0..3).map(|k| x.dir[k] * y.dir[k]).sum::<f64>().abs();
            assert!((c - 1.0).abs() < 1e-6, "{a:?} {b:?}");
        }
    }
    // Warm: no bytes needed and the same result.
    let warm = regen_with(&d, h, None);
    assert_eq!(warm.bodies.len(), 3);
    for (a, b) in rg.bodies.iter().zip(&warm.bodies) {
        assert_eq!(a.id, b.id);
        assert_eq!(a.faces, b.faces);
    }
    // Exports just work.
    let step = to_step(&rg).unwrap();
    assert!(String::from_utf8_lossy(&step).contains("Pin (2)"));
}

#[test]
fn cold_parses_are_identical() {
    // Two keys for the same bytes: two independent cold parses, as after a restart.
    let bytes = fixture("assembly_mm.step");
    let a = regen_with(
        &import_doc("test-cold-a", "a.step", vec![]),
        "test-cold-a",
        Some(bytes.clone()),
    );
    let b = regen_with(
        &import_doc("test-cold-b", "a.step", vec![]),
        "test-cold-b",
        Some(bytes),
    );
    for (x, y) in a.bodies.iter().zip(&b.bodies) {
        let (fx, fy) = (x.shape.faces().unwrap(), y.shape.faces().unwrap());
        assert_eq!(fx.len(), fy.len());
        for (p, q) in fx.iter().zip(&fy) {
            assert_eq!(p.centroid, q.centroid);
        }
    }
}

#[test]
fn parts_once_and_single_products() {
    let h = "test-asm-parts";
    let bytes = fixture("assembly_mm.step");
    let d = import_doc(
        h,
        "bracket.step",
        vec![("placement", ParamValue::Choice("parts".into()))],
    );
    let rg = regen_with(&d, h, Some(bytes.clone()));
    let names: Vec<&str> = rg.bodies.iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, ["Plate", "Pin"], "{:?}", status(&rg));
    assert!(rg.bodies.iter().all(|b| b.id.starts_with("F1.p")));
    // One product by id: the pin alone, in its own coordinates.
    let parsed = import::parse(h, true, "bracket.step", None, None).unwrap();
    let pin = parsed
        .products
        .iter()
        .find(|p| p.name == "Pin")
        .unwrap()
        .id
        .clone();
    let d = import_doc(h, "bracket.step", vec![("product", text(&pin))]);
    let rg = regen_with(&d, h, None);
    assert_eq!(rg.bodies.len(), 1);
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!(
        bb.min[2].abs() < 1e-6 && (bb.max[2] - 12.0).abs() < 1e-6,
        "{bb:?}"
    );
    // The sub-assembly by id: its two pins relative to it.
    let set = parsed
        .products
        .iter()
        .find(|p| p.name == "Pin set")
        .unwrap()
        .id
        .clone();
    let rg = regen_with(
        &import_doc(h, "bracket.step", vec![("product", text(&set))]),
        h,
        None,
    );
    assert_eq!(rg.bodies.len(), 2);
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!(
        bb.min[2].abs() < 1e-6,
        "relative to the set, not the world: {bb:?}"
    );
    // Unknown product.
    let rg = regen_with(
        &import_doc(h, "bracket.step", vec![("product", text("9/9"))]),
        h,
        None,
    );
    assert_eq!(status(&rg).0, "error");
    assert!(status(&rg).1.unwrap().contains("has no product"));
    // Analysis for the dialog.
    let a = parsed.analysis("bracket.step", bytes.len());
    assert_eq!(a["summary"]["parts"], 2);
    assert_eq!(a["summary"]["instances"], 3);
    assert_eq!(a["unit"], "millimetre");
    let bb = &a["summary"]["bbox"];
    assert!((bb[1][2].as_f64().unwrap() - 17.0).abs() < 1e-3, "{bb}");
}

#[test]
fn units_are_millimetres() {
    let h = "test-block-in";
    let rg = regen_with(
        &import_doc(h, "block.step", vec![]),
        h,
        Some(fixture("block_in.step")),
    );
    let s = rg.bodies[0].shape.bounding_box().unwrap().unwrap().size();
    assert!(
        (s[0] - 10.0).abs() < 1e-3 && (s[2] - 30.0).abs() < 1e-3,
        "{s:?}"
    );
    assert_eq!(rg.bodies[0].name, "Block");
    let h = "test-block-igs";
    let rg = regen_with(
        &import_doc(h, "block.igs", vec![]),
        h,
        Some(fixture("block_in.igs")),
    );
    assert_eq!(status(&rg).0, "ok", "{:?}", status(&rg));
    assert_eq!(rg.bodies.len(), 1);
    assert!(matches!(
        rg.bodies[0].kind,
        gc_features::regen::BodyKind::Solid
    ));
    assert_eq!(rg.bodies[0].name, "block", "IGES has no names: the file's");
}

#[test]
fn clear_errors() {
    let rg = regen_with(&import_doc("", "", vec![]), "", None);
    assert_eq!(
        status(&rg),
        ("error".into(), Some("choose a file to import".into()))
    );
    let rg = regen_with(
        &import_doc("test-missing", "gone.step", vec![]),
        "test-missing",
        None,
    );
    assert!(status(&rg)
        .1
        .unwrap()
        .contains("gone.step is not stored on this server"));
    let h = "test-not-cad";
    let rg = regen_with(
        &import_doc(h, "notes.txt", vec![]),
        h,
        Some(Arc::new(b"hello".to_vec())),
    );
    assert_eq!(
        status(&rg).1.unwrap(),
        "notes.txt is not a STEP, IGES or STL file"
    );
    let h = "test-empty";
    let empty = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
    let rg = regen_with(
        &import_doc(h, "empty.step", vec![]),
        h,
        Some(Arc::new(empty.to_vec())),
    );
    let m = status(&rg).1.unwrap();
    assert!(m.contains("empty.step"), "{m}");
    assert!(rg.bodies.is_empty());
}

/// Cold and warm regeneration times on a real file:
/// `GC_IMPORT_PROBE=<file.step> cargo test --release -p gc-features --test import probe -- --ignored --nocapture`.
#[test]
#[ignore = "needs GC_IMPORT_PROBE"]
fn probe() {
    let Ok(p) = std::env::var("GC_IMPORT_PROBE") else {
        return;
    };
    let bytes = Arc::new(std::fs::read(&p).unwrap());
    let h = format!("probe-{}", bytes.len());
    let placement = std::env::var("GC_IMPORT_PLACEMENT").unwrap_or_else(|_| "instances".into());
    let d = import_doc(&h, &p, vec![("placement", ParamValue::Choice(placement))]);
    let t = std::time::Instant::now();
    let parsed = import::parse(&format!("{h}-parse"), true, &p, None, Some(&bytes)).unwrap();
    println!(
        "parse (the dialog's analysis): {:.0} ms, bbox {:?}",
        t.elapsed().as_secs_f64() * 1e3,
        parsed.analysis(&p, bytes.len())["summary"]["bbox"]
    );
    for round in ["cold", "warm", "warm"] {
        let t0 = std::time::Instant::now();
        let rg = regen_with(&d, &h, Some(bytes.clone()));
        let t1 = t0.elapsed();
        let json = to_json(&rg, 0.0);
        let total = t0.elapsed();
        let tris: usize = json["bodies"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["indices"].as_str().unwrap().len() * 3 / 4 / 12)
            .sum();
        println!("  triangles {tris}");
        if let Some(b) = rg.bodies.first() {
            let t = std::time::Instant::now();
            let _ = b.shape.mesh(0.08, 0.12);
            let m = t.elapsed().as_secs_f64() * 1e3;
            let t = std::time::Instant::now();
            let _ = edge_names(b);
            let e = t.elapsed().as_secs_f64() * 1e3;
            let t = std::time::Instant::now();
            let _ = b.shape.faces();
            let f = t.elapsed().as_secs_f64() * 1e3;
            let t = std::time::Instant::now();
            let _ = b.shape.mass_properties();
            let v = t.elapsed().as_secs_f64() * 1e3;
            println!("  first body: mesh {m:.0} ms, edge names {e:.0} ms, faces {f:.0} ms, mass {v:.0} ms");
        }
        println!(
            "{round}: regen {:.0} ms, regen + mesh/json {:.0} ms, {} bodies, json {} KB, status {:?}",
            t1.as_secs_f64() * 1e3,
            total.as_secs_f64() * 1e3,
            rg.bodies.len(),
            json.to_string().len() / 1024,
            status(&rg)
        );
    }
}

#[test]
fn a_real_part_from_the_so101_arm() {
    let h = "test-so101-plate";
    let d = import_doc(h, "WaveShare_Mounting_Plate_SO101.step", vec![]);
    let rg = regen_with(&d, h, Some(fixture("WaveShare_Mounting_Plate_SO101.step")));
    assert_eq!(status(&rg).0, "ok", "{:?}", status(&rg));
    assert_eq!(rg.bodies.len(), 1);
    assert_eq!(rg.bodies[0].name, "WaveShare_Mounting_Plate_SO101");
    let mut s = rg.bodies[0].shape.bounding_box().unwrap().unwrap().size();
    s.sort_by(f64::total_cmp);
    assert!(
        (s[2] - 51.0).abs() < 0.5 && (s[1] - 42.0).abs() < 0.5 && s[0] < 10.0,
        "{s:?}"
    );
}

#[test]
fn drawings_of_imported_bodies() {
    let h = "test-drawing";
    let d = import_doc(h, "bracket.step", vec![]);
    let mut blobs = Blobs::new();
    blobs.insert(h, fixture("assembly_mm.step"));
    let drawing: gc_drawing::Drawing = serde_json::from_value(serde_json::json!({
        "sheets": [{ "id": "s1", "name": "Sheet 1", "size": "a3", "views": [
            { "id": "top", "position": [150, 150], "scale": 2, "kind": { "type": "base", "source": { "document": "d", "tab": "t" }, "orientation": "top" } },
        ] }]
    }))
    .unwrap();
    let g = import::with_blobs(&blobs, || {
        gc_features::views::sheet_geometry(&d, &drawing, "s1")
    })
    .unwrap();
    // The plate's two holes are circles in the top view, named after the import's faces.
    let holes: Vec<_> = g["top"]
        .circles
        .iter()
        .filter(|c| (c.2 - 3.0).abs() < 1e-6)
        .collect();
    assert!(holes.len() >= 2, "{:?}", g["top"].circles);
    assert!(
        holes.iter().all(|c| c.0.contains("F1.import.")),
        "{holes:?}"
    );
}

fn box_triangles(x0: f32, y0: f32, z0: f32, x1: f32, y1: f32, z1: f32) -> Vec<[[f32; 3]; 3]> {
    let p = [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
    ];
    vec![
        [p[0], p[2], p[1]],
        [p[0], p[3], p[2]],
        [p[4], p[5], p[6]],
        [p[4], p[6], p[7]],
        [p[0], p[1], p[5]],
        [p[0], p[5], p[4]],
        [p[2], p[3], p[7]],
        [p[2], p[7], p[6]],
        [p[0], p[4], p[7]],
        [p[0], p[7], p[3]],
        [p[1], p[2], p[6]],
        [p[1], p[6], p[5]],
    ]
}

fn encode_binary_stl(header: &str, tris: &[[[f32; 3]; 3]]) -> Vec<u8> {
    let mut out = vec![0u8; 84 + 50 * tris.len()];
    let hb = header.as_bytes();
    out[..hb.len().min(80)].copy_from_slice(&hb[..hb.len().min(80)]);
    out[80..84].copy_from_slice(&(tris.len() as u32).to_le_bytes());
    for (i, t) in tris.iter().enumerate() {
        let base = 84 + i * 50 + 12;
        for (v, pt) in t.iter().enumerate() {
            for (a, &c) in pt.iter().enumerate() {
                let o = base + v * 12 + a * 4;
                out[o..o + 4].copy_from_slice(&c.to_le_bytes());
            }
        }
    }
    out
}

fn encode_ascii_stl(solids: &[(&str, Vec<[[f32; 3]; 3]>)]) -> Vec<u8> {
    let mut s = String::new();
    for (name, tris) in solids {
        s.push_str(&format!("solid {name}\n"));
        for t in tris {
            s.push_str("  facet normal 0 0 0\n    outer loop\n");
            for p in t {
                s.push_str(&format!("      vertex {} {} {}\n", p[0], p[1], p[2]));
            }
            s.push_str("    endloop\n  endfacet\n");
        }
        s.push_str(&format!("endsolid {name}\n"));
    }
    s.into_bytes()
}

#[test]
fn binary_and_ascii_stl_import_heal_and_unit_scale() {
    // 1. Binary STL whose 80-byte header misleadingly starts with "solid " (famous real-world trap).
    let bin = Arc::new(encode_binary_stl(
        "solid binary_box",
        &box_triangles(0.0, 0.0, 0.0, 20.0, 10.0, 5.0),
    ));
    let h = "test-stl-bin";
    let d = import_doc(h, "bracket.stl", vec![]);
    let rg = regen_with(&d, h, Some(bin.clone()));
    assert_eq!(status(&rg).0, "ok", "{:?}", status(&rg));
    assert_eq!(rg.bodies.len(), 1);
    assert_eq!(rg.bodies[0].kind, BodyKind::Solid);
    assert_eq!(rg.bodies[0].name, "bracket");
    // Coplanar triangles on each box side merge into 6 clean planar B-rep faces.
    assert_eq!(rg.bodies[0].faces.len(), 6);
    let vol = rg.bodies[0].shape.volume().unwrap();
    assert!((vol - 1000.0).abs() < 1e-2, "vol={vol}");

    // 2. Unit override ("in"): a 1 x 2 x 3 inch STL scales to 25.4 x 50.8 x 76.2 mm.
    let inch_bin = Arc::new(encode_binary_stl(
        "inch_block",
        &box_triangles(0.0, 0.0, 0.0, 1.0, 2.0, 3.0),
    ));
    let h_in = "test-stl-in";
    let d_in = import_doc(
        h_in,
        "block_in.stl",
        vec![("unit", ParamValue::Choice("in".into()))],
    );
    let rg_in = regen_with(&d_in, h_in, Some(inch_bin));
    assert_eq!(status(&rg_in).0, "ok", "{:?}", status(&rg_in));
    let sz = rg_in.bodies[0]
        .shape
        .bounding_box()
        .unwrap()
        .unwrap()
        .size();
    assert!(
        (sz[0] - 25.4).abs() < 1e-2 && (sz[1] - 50.8).abs() < 1e-2 && (sz[2] - 76.2).abs() < 1e-2,
        "{sz:?}"
    );
    let j_in = to_json(&rg_in, 0.0);
    assert_eq!(j_in["features"]["F1"]["data"]["format"], "stl");
    assert_eq!(j_in["features"]["F1"]["data"]["unit"], "inch");

    // 3. Multi-component binary STL splits disconnected shells into 2 separate solids.
    let mut two_boxes = box_triangles(0.0, 0.0, 0.0, 10.0, 10.0, 10.0);
    two_boxes.extend(box_triangles(30.0, 0.0, 0.0, 40.0, 10.0, 10.0));
    let h2 = "test-stl-two-comp";
    let rg2 = regen_with(
        &import_doc(h2, "pair.stl", vec![]),
        h2,
        Some(Arc::new(encode_binary_stl("pair", &two_boxes))),
    );
    assert_eq!(status(&rg2).0, "ok", "{:?}", status(&rg2));
    assert_eq!(rg2.bodies.len(), 2);
    assert!(rg2.bodies.iter().all(|b| b.kind == BodyKind::Solid));

    // 4. Multi-solid ASCII STL produces 2 named products.
    let ascii = Arc::new(encode_ascii_stl(&[
        ("BasePlate", box_triangles(0.0, 0.0, 0.0, 20.0, 20.0, 4.0)),
        ("Cover", box_triangles(0.0, 0.0, 10.0, 20.0, 20.0, 14.0)),
    ]));
    let h_asc = "test-stl-ascii-multi";
    let parsed = import::parse(h_asc, true, "enclosure.stl", None, Some(&ascii)).unwrap();
    assert_eq!(parsed.format, "stl");
    assert_eq!(parsed.leaves.len(), 2);
    let rg_asc = regen_with(
        &import_doc(h_asc, "enclosure.stl", vec![]),
        h_asc,
        Some(ascii),
    );
    assert_eq!(status(&rg_asc).0, "ok", "{:?}", status(&rg_asc));
    assert_eq!(rg_asc.bodies.len(), 2);
    let names: Vec<_> = rg_asc.bodies.iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, vec!["BasePlate", "Cover"]);

    // 5. Open STL mesh comes in cleanly as a Surface body with a warning.
    let open = box_triangles(0.0, 0.0, 0.0, 10.0, 10.0, 10.0)[..10].to_vec();
    let h_open = "test-stl-open";
    let rg_open = regen_with(
        &import_doc(h_open, "open_shell.stl", vec![]),
        h_open,
        Some(Arc::new(encode_binary_stl("open", &open))),
    );
    assert_eq!(status(&rg_open).0, "warning", "{:?}", status(&rg_open));
    assert_eq!(rg_open.bodies.len(), 1);
    assert_eq!(rg_open.bodies[0].kind, BodyKind::Surface);
}
