//! Assembly STEP export: product structure and placements survive a write
//! and a read back through XDE.

use gc_core::model::{DataTab, Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::assembly_step::assembly_to_step;
use gc_features::import::{self, Blobs};
use gc_features::regen::regenerate;
use gc_occt::xde::{mat_mul, CadFormat, ProductTree};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;

fn studio(hash: &str) -> Tab {
    let f = Feature {
        id: "F1".into(),
        name: "Import".into(),
        order: "V".into(),
        kind: "import".into(),
        params: [
            ("blob".to_string(), ParamValue::Text(hash.into())),
            (
                "file_name".to_string(),
                ParamValue::Text("assembly_mm.step".into()),
            ),
            ("placement".to_string(), ParamValue::Text("parts".into())),
        ]
        .into_iter()
        .collect(),
        suppressed: false,
    };
    let mut ps = PartStudio::default();
    ps.features.insert(f.id.clone(), f);
    Tab {
        id: String::new(),
        name: String::new(),
        order: "V".into(),
        kind: TabKind::PartStudio(ps),
    }
}

fn translate_rot(x: f64, y: f64, z: f64, quarter_turns: u32) -> [f64; 16] {
    let a = quarter_turns as f64 * std::f64::consts::FRAC_PI_2;
    let (s, c) = a.sin_cos();
    [
        c, -s, 0.0, x, s, c, 0.0, y, 0.0, 0.0, 1.0, z, 0.0, 0.0, 0.0, 1.0,
    ]
}

#[test]
fn product_structure_and_placements_round_trip() {
    let hash = "asm-step-export";
    let bytes = Arc::new(
        std::fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/step/assembly_mm.step"),
        )
        .unwrap(),
    );
    let mut blobs = Blobs::new();
    blobs.insert(hash, bytes);

    let mut d = Document::new("doc1", "Export test");
    for (id, name) in [("psA", "Studio A"), ("psB", "Studio B")] {
        let mut t = studio(hash);
        t.id = id.into();
        t.name = name.into();
        d.tabs.insert(id.into(), t);
    }
    let rg = import::with_blobs(&blobs, || regenerate(&d, "psA", None)).unwrap();
    let plate = rg
        .bodies
        .iter()
        .find(|b| b.name == "Plate")
        .unwrap()
        .id
        .clone();
    let pin = rg
        .bodies
        .iter()
        .find(|b| b.name == "Pin")
        .unwrap()
        .id
        .clone();

    let placements = [
        (
            "i1",
            "Plate",
            "psA",
            plate.as_str(),
            translate_rot(0.0, 0.0, 0.0, 0),
            None,
        ),
        (
            "i2",
            "Pin",
            "psA",
            pin.as_str(),
            translate_rot(10.0, 10.0, 5.0, 0),
            None,
        ),
        (
            "i3",
            "Pin (2)",
            "psA",
            pin.as_str(),
            translate_rot(30.0, 10.0, 5.0, 1),
            Some("g1"),
        ),
        (
            "i4",
            "Pin B",
            "psB",
            pin.as_str(),
            translate_rot(-20.0, 4.0, 7.5, 3),
            Some("g2"),
        ),
    ];
    let mut instances = serde_json::Map::new();
    for (id, name, tab, part, m, folder) in &placements {
        let mut v = json!({
            "id": id, "name": name, "kind": "part",
            "source": { "document": "doc1", "tab": tab, "part": part },
            "transform": m, "fixed": false, "suppressed": false, "hidden": false,
        });
        if let Some(f) = folder {
            v["folder"] = json!(f);
        }
        instances.insert(id.to_string(), v);
    }
    // Left out: suppressed, and from another document.
    instances.insert("i5".into(), json!({ "id": "i5", "name": "Gone", "source": { "document": "doc1", "tab": "psA", "part": plate }, "suppressed": true }));
    instances.insert("i6".into(), json!({ "id": "i6", "name": "Elsewhere", "source": { "document": "other", "tab": "x", "part": "y" } }));
    let mut asm = DataTab::default();
    asm.collections
        .insert("instances".into(), instances.into_iter().collect());
    asm.collections.insert(
        "folders".into(),
        [
            ("g1".to_string(), json!({ "id": "g1", "name": "Pin set" })),
            (
                "g2".to_string(),
                json!({ "id": "g2", "name": "Inner", "parent": "g1" }),
            ),
        ]
        .into_iter()
        .collect(),
    );
    d.tabs.insert(
        "asm".into(),
        Tab {
            id: "asm".into(),
            name: "Bracket".into(),
            order: "W".into(),
            kind: TabKind::Assembly(asm),
        },
    );

    let out = import::with_blobs(&blobs, || assembly_to_step(&d, "asm")).unwrap();
    assert_eq!(out.instances, 4);
    assert_eq!(
        out.parts, 3,
        "Plate, Pin of A (shared by two instances), Pin of B"
    );
    assert_eq!(out.warnings.len(), 1, "{:?}", out.warnings);
    assert!(out.warnings[0].contains("other documents"));

    let tree = ProductTree::read(&out.bytes, CadFormat::Step, false).unwrap();
    let parts: Vec<_> = tree.products.iter().filter(|p| !p.is_assembly).collect();
    assert_eq!(
        parts.len(),
        3,
        "{:?}",
        tree.products.iter().map(|p| &p.name).collect::<Vec<_>>()
    );
    let names: Vec<&str> = tree.products.iter().map(|p| p.name.as_str()).collect();
    for n in ["Bracket", "Pin set", "Inner", "Plate", "Pin"] {
        assert!(names.contains(&n), "{names:?}");
    }
    let leaves = tree.leaves();
    assert_eq!(leaves.len(), 4);
    // A part keeps its own frame: an imported body is its file's part at its
    // first placement there, so the written placement is the instance's
    // transform times that one.
    let fixture = ProductTree::read(
        &std::fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/step/assembly_mm.step"),
        )
        .unwrap(),
        CadFormat::Step,
        false,
    )
    .unwrap();
    let first = |name: &str| {
        let k = fixture
            .products
            .iter()
            .position(|p| p.name == name)
            .unwrap();
        fixture
            .leaves()
            .into_iter()
            .find(|l| l.product == k)
            .unwrap()
            .transform
    };
    let expected =
        |part: &str, m: &[f64; 16]| mat_mul(m, &first(if part == plate { "Plate" } else { "Pin" }));
    let find = |want: [f64; 16]| {
        leaves.iter().find(|l| {
            l.transform
                .iter()
                .zip(want.iter())
                .all(|(a, b)| (a - b).abs() < 1e-6)
        })
    };
    // The two Pins of Component A are one product.
    let a1 = find(expected(&pin, &placements[1].4)).expect("first pin");
    let a2 = find(expected(&pin, &placements[2].4)).expect("second pin");
    assert_eq!(
        a1.product, a2.product,
        "a repeated part is one shared product"
    );
    // Every placement comes back within 1e-6 mm, under its folder.
    for (_, name, _, part, m, folder) in &placements {
        let l = find(expected(part, m)).unwrap_or_else(|| panic!("{name} placement not found"));
        let inst = &tree.instances[*l.path.last().unwrap()];
        assert_eq!(&inst.name, name);
        let depth = match folder {
            None => 2,
            Some("g1") => 3,
            _ => 4,
        };
        assert_eq!(l.path.len(), depth, "{name} under its folders");
    }
    // The placed solids are where the assembly put them.
    let pin_b = find(expected(&pin, &placements[3].4)).unwrap();
    let placed = tree.products[pin_b.product]
        .shape
        .as_ref()
        .unwrap()
        .located(&pin_b.transform)
        .unwrap();
    let bb = placed.bounding_box().unwrap().unwrap();
    let pin_body = rg.bodies.iter().find(|b| b.id == pin).unwrap();
    let want = pin_body
        .shape
        .located(&placements[3].4)
        .unwrap()
        .bounding_box()
        .unwrap()
        .unwrap();
    for k in 0..3 {
        assert!(
            (bb.min[k] - want.min[k]).abs() < 1e-6 && (bb.max[k] - want.max[k]).abs() < 1e-6,
            "{bb:?} vs {want:?}"
        );
    }
}

#[test]
fn not_an_assembly_or_empty() {
    let mut d = Document::new("d", "x");
    d.tabs.insert(
        "a".into(),
        Tab {
            id: "a".into(),
            name: "A".into(),
            order: "V".into(),
            kind: TabKind::Assembly(DataTab::default()),
        },
    );
    assert!(assembly_to_step(&d, "a")
        .unwrap_err()
        .contains("no solid parts"));
    assert!(assembly_to_step(&d, "nope").is_err());
}

#[test]
fn linked_document_and_derived_instances_export() {
    use gc_features::regen::{source_key, with_sources, Sources};

    let hash = "asm-step-linked";
    let bytes = Arc::new(
        std::fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/step/assembly_mm.step"),
        )
        .unwrap(),
    );
    let mut blobs = Blobs::new();
    blobs.insert(hash, bytes);

    // Library document containing one imported studio (`ps_lib`).
    let mut lib = Document::new("lib", "Library");
    let mut ps_lib = studio(hash);
    ps_lib.id = "ps_lib".into();
    ps_lib.name = "Lib studio".into();
    lib.tabs.insert("ps_lib".into(), ps_lib);

    let lib_rg = import::with_blobs(&blobs, || regenerate(&lib, "ps_lib", None)).unwrap();
    let plate_id = lib_rg
        .bodies
        .iter()
        .find(|b| b.name == "Plate")
        .unwrap()
        .id
        .clone();

    // Root document: one Derived studio reading lib@v1, and one assembly referencing both lib@v1 directly and the Derived body.
    let mut root = Document::new("doc1", "Root");
    let mut ps_der = PartStudio::default();
    ps_der.features.insert(
        "d1".into(),
        Feature {
            id: "d1".into(),
            name: "Derived plate".into(),
            order: "V".into(),
            kind: "derived".into(),
            params: [
                ("document".to_string(), ParamValue::Text("lib".into())),
                ("tab".to_string(), ParamValue::Text("ps_lib".into())),
                ("version".to_string(), ParamValue::Text("v1".into())),
            ]
            .into_iter()
            .collect(),
            suppressed: false,
        },
    );
    root.tabs.insert(
        "ps_der".into(),
        Tab {
            id: "ps_der".into(),
            name: "Derived studio".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(ps_der),
        },
    );

    let mut asm = DataTab::default();
    asm.collections.insert(
        "instances".into(),
        [
            (
                "i_link".into(),
                json!({
                    "id": "i_link",
                    "name": "Linked Plate",
                    "kind": "part",
                    "source": { "document": "lib", "tab": "ps_lib", "part": plate_id, "version": "v1" },
                    "transform": translate_rot(0.0, 0.0, 0.0, 0),
                    "fixed": true, "suppressed": false, "hidden": false
                }),
            ),
            (
                "i_der".into(),
                json!({
                    "id": "i_der",
                    "name": "Derived Plate",
                    "kind": "part",
                    "source": { "document": "doc1", "tab": "ps_der", "part": format!("d1.{plate_id}") },
                    "transform": translate_rot(50.0, 0.0, 0.0, 0),
                    "fixed": false, "suppressed": false, "hidden": false
                }),
            ),
        ]
        .into_iter()
        .collect(),
    );
    root.tabs.insert(
        "asm".into(),
        Tab {
            id: "asm".into(),
            name: "Combined".into(),
            order: "W".into(),
            kind: TabKind::Assembly(asm),
        },
    );

    let mut sources = Sources::new();
    sources.insert(source_key("lib", "v1"), Arc::new(lib));

    let out = import::with_blobs(&blobs, || {
        with_sources(&sources, || assembly_to_step(&root, "asm"))
    })
    .unwrap();
    assert_eq!(out.instances, 2);
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);

    let tree = ProductTree::read(&out.bytes, CadFormat::Step, false).unwrap();
    assert_eq!(tree.leaves().len(), 2);
}
