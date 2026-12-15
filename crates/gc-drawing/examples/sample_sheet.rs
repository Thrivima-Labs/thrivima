//! Writes a demo sheet (mock geometry, every annotation type) as SVG, PDF,
//! DXF and display-list JSON: `cargo run -p gc-drawing --example sample_sheet -- OUT_DIR [ansi]`.

use gc_drawing::*;
use std::path::PathBuf;

fn r(view: &str, t: GeomTarget) -> GeomRef {
    GeomRef {
        view: view.into(),
        target: t,
    }
}

fn dim(id: &str, kind: DimKind, refs: Vec<GeomRef>, at: P2, tol: Tolerance) -> Annotation {
    Annotation::Dimension(Dimension {
        id: id.into(),
        kind,
        refs,
        text_position: at,
        override_text: None,
        tolerance: tol,
        precision: None,
        prefix: String::new(),
        suffix: String::new(),
    })
}

fn main() {
    let mut args = std::env::args().skip(1);
    let out = PathBuf::from(args.next().unwrap_or_else(|| ".".into()));
    let ansi = args.next().as_deref() == Some("ansi");
    let provider = MockProvider::cuboid([120.0, 80.0, 30.0])
        .with_hole(30.0, 40.0, 10.0)
        .with_hole(90.0, 40.0, 6.0);
    let (standard, projection) = if ansi {
        (Standard::Ansi, Projection::ThirdAngle)
    } else {
        (Standard::Iso, Projection::FirstAngle)
    };
    let mut sheet = Sheet::new("s1", SheetSize::A3, projection);
    sheet.title_block = TitleBlock {
        title: "Sensor mounting plate".into(),
        part_number: "GC-1001".into(),
        revision: "B".into(),
        material: "{{material}}".into(),
        mass: "0.62 kg".into(),
        drawn_by: "A. Drafter".into(),
        checked_by: "C. Checker".into(),
        date: "2026-11-03".into(),
        company: "GraphiCAD".into(),
        general_tolerances: "ISO 2768-mK".into(),
        finish: "Anodised black".into(),
        ..Default::default()
    };
    sheet.revision_table = vec![
        RevisionRow {
            rev: "A".into(),
            description: "First release".into(),
            date: "2026-10-01".into(),
            author: "AD".into(),
        },
        RevisionRow {
            rev: "B".into(),
            description: "Hole 2 enlarged".into(),
            date: "2026-11-03".into(),
            author: "AD".into(),
        },
    ];
    let names: Vec<String> = ["front", "top", "right"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let bbox = provider.bbox();
    let layout = auto_layout(
        &mut sheet,
        standard,
        SourceRef {
            document: "d".into(),
            tab: "t".into(),
            ..Default::default()
        },
        bbox,
        &names,
    )
    .expect("layout");
    let s = layout.scale;
    let top_pos = sheet.view("v_top").unwrap().position;
    let right_pos = sheet.view("v_right").unwrap().position;
    // Section through the holes in the empty quadrant, and a detail.
    sheet.views.push(View::new(
        "secA",
        ViewKind::Section {
            parent: "v_top".into(),
            line: [[-70.0, 0.0], [70.0, 0.0]],
            label: "A".into(),
            depth: None,
            half: false,
            path: Vec::new(),
            aligned: false,
            plane: None,
            hatches: Default::default(),
            uncut: Vec::new(),
        },
        [right_pos[0], top_pos[1]],
        s,
    ));
    sheet.views.push(View::new(
        "detB",
        ViewKind::Detail {
            parent: "v_front".into(),
            center: [-60.0, 15.0],
            radius: 12.0,
            scale: 2.0 * s,
            label: "B".into(),
            on: None,
            rect: None,
        },
        [370.0, 200.0],
        2.0 * s,
    ));
    let mut geoms = compute_sheet_geometry(&sheet, &provider).expect("geometry");
    let front = sheet.view("v_front").unwrap().clone();
    let auto = auto_dimension(&front, &geoms["v_front"]);
    sheet.annotations.extend(auto);
    let top = sheet.view("v_top").unwrap().clone();
    sheet
        .annotations
        .extend(auto_dimension(&top, &geoms["v_top"]));
    let tp = top.position;
    sheet.annotations.extend([
        dim(
            "d_tol",
            DimKind::Linear {
                orientation: LinearOrientation::Horizontal,
            },
            vec![
                r("v_top", GeomTarget::Point([-60.0, 0.0])),
                r("v_top", GeomTarget::Edge("h0_top".into())),
            ],
            [tp[0] - 45.0 * s, tp[1] + 40.0 * s + 8.0],
            Tolerance::Deviation {
                upper: 0.1,
                lower: -0.05,
            },
        ),
        Annotation::Gdt(Gdt {
            id: "g1".into(),
            frames: vec![
                FeatureControlFrame {
                    symbol: GdtSymbol::Position,
                    diameter_zone: true,
                    tolerance: 0.1,
                    material_modifier: MaterialModifier::Mmc,
                    modifiers: vec![],
                    datums: ["A", "B", "C"]
                        .iter()
                        .map(|l| DatumRef {
                            letter: l.to_string(),
                            modifier: MaterialModifier::None,
                        })
                        .collect(),
                },
                FeatureControlFrame {
                    symbol: GdtSymbol::Position,
                    diameter_zone: true,
                    tolerance: 0.05,
                    material_modifier: MaterialModifier::Mmc,
                    modifiers: vec![],
                    datums: vec![DatumRef {
                        letter: "A".into(),
                        modifier: MaterialModifier::None,
                    }],
                },
            ],
            position: [tp[0] + 60.0 * s + 15.0, tp[1] + 10.0],
            leader: Some(vec![[tp[0] + 30.0 * s + 8.0, tp[1] - 2.0]]),
            attach: None,
            note: None,
        }),
        Annotation::Datum(Datum {
            id: "datA".into(),
            letter: "A".into(),
            position: [
                front.position[0] + 70.0 * s,
                front.position[1] - 15.0 * s - 10.0,
            ],
            attach: r("v_front", GeomTarget::Point([50.0, -15.0])),
            offset: None,
        }),
        Annotation::SurfaceFinish(SurfaceFinish {
            id: "sf".into(),
            ra: Some(1.6),
            process: FinishProcess::Required,
            lay: None,
            position: [front.position[0] - 20.0 * s, front.position[1] + 15.0 * s],
            attach: None,
        }),
        Annotation::HoleCallout(HoleCallout {
            id: "hc".into(),
            view: "v_top".into(),
            edge: Some("h1_top".into()),
            hole: HoleSpec {
                standard: "iso".into(),
                size: "M12".into(),
                kind: "tapped".into(),
                fit: "normal".into(),
                depth: Some(20.0),
                through: false,
                diameter: None,
                cbore: None,
                csink: None,
                ..Default::default()
            },
            count: 1,
            position: [tp[0] + 60.0 * s + 10.0, tp[1] + 40.0 * s + 6.0],
        }),
        Annotation::Balloon(Balloon {
            id: "b1".into(),
            item: "1".into(),
            position: [tp[0] + 70.0 * s + 12.0, tp[1] - 30.0 * s],
            attach: r("v_top", GeomTarget::Point([55.0, -30.0])),
        }),
        Annotation::Note(Note {
            id: "n1".into(),
            text: "NOTES:\n1. MATERIAL {{material}}.\n2. BREAK ALL SHARP EDGES 0.2 × 45°.".into(),
            position: [35.0, 60.0],
            leader: None,
            height: None,
            attach: None,
        }),
        Annotation::BomTable(BomTable {
            id: "bom".into(),
            position: [30.0, 287.0 - 0.0],
            columns: vec![
                BomColumn {
                    key: "item".into(),
                    header: "ITEM".into(),
                    width: 12.0,
                },
                BomColumn {
                    key: "pn".into(),
                    header: "PART NUMBER".into(),
                    width: 40.0,
                },
                BomColumn {
                    key: "qty".into(),
                    header: "QTY".into(),
                    width: 12.0,
                },
            ],
            rows: vec![vec!["1".into(), "GC-1001".into(), "1".into()]],
            anchor: Corner::TopLeft,
        }),
    ]);
    geoms = compute_sheet_geometry(&sheet, &provider).expect("geometry");
    let drawing = Drawing {
        sheets: vec![sheet],
        standard,
        ..Default::default()
    };
    let mut props = PropertyMap::new();
    props.insert("material".into(), "EN AW-6082-T6".into());
    let dl = render_sheet(&drawing, "s1", &geoms, &props).expect("render");
    for w in &dl.warnings {
        eprintln!("warning: {w}");
    }
    let size = drawing.sheets[0].size_mm();
    std::fs::create_dir_all(&out).expect("mkdir");
    std::fs::write(out.join("sheet.svg"), to_svg(&dl, size)).expect("svg");
    std::fs::write(out.join("sheet.dxf"), to_dxf(&dl)).expect("dxf");
    std::fs::write(out.join("sheet.pdf"), to_pdf(&[(dl.clone(), size)])).expect("pdf");
    std::fs::write(
        out.join("drawing.json"),
        serde_json::to_string_pretty(&drawing).expect("json"),
    )
    .expect("json");
    std::fs::write(
        out.join("geometry.json"),
        serde_json::to_string(&geoms).expect("json"),
    )
    .expect("json");
    println!("scale {} → {}", layout.scale, out.display());
}
