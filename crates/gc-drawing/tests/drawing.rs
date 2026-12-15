use gc_drawing::geom::dist;
use gc_drawing::layout::{projected_dir_for, snap_projected, STANDARD_SCALES};
use gc_drawing::render::gdt::layout_frame;
use gc_drawing::render::hole_callout_lines;
use gc_drawing::*;
use std::collections::HashMap;

fn src() -> SourceRef {
    SourceRef {
        document: "doc1".into(),
        tab: "tab1".into(),
        part: Some("p1".into()),
        configuration: None,
        version: None,
        flat: false,
        display_state: None,
    }
}

fn edge(view: &str, id: &str) -> GeomRef {
    GeomRef {
        view: view.into(),
        target: GeomTarget::Edge(id.into()),
    }
}

fn dim(id: &str, kind: DimKind, refs: Vec<GeomRef>, at: P2) -> Dimension {
    Dimension {
        id: id.into(),
        kind,
        refs,
        text_position: at,
        override_text: None,
        tolerance: Tolerance::None,
        precision: None,
        prefix: String::new(),
        suffix: String::new(),
    }
}

/// A3 third-angle sheet: front (1:2) of a 40×20×10 box with a ⌀20 hole,
/// top view above it, a section and a detail.
fn sample() -> (Drawing, MockProvider) {
    let provider = MockProvider::cuboid([40.0, 20.0, 10.0]).with_hole(20.0, 10.0, 10.0);
    let mut sheet = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
    sheet.title_block.title = "Mounting plate".into();
    sheet.title_block.part_number = "GC-1001".into();
    sheet.title_block.material = "{{material}}".into();
    sheet.title_block.general_tolerances = "ISO 2768-m".into();
    let mut front = View::new(
        "front",
        ViewKind::Base {
            source: src(),
            orientation: Orientation::Front,
        },
        [120.0, 120.0],
        0.5,
    );
    front.show_hidden = true;
    sheet.views.push(front);
    sheet.views.push(View::new(
        "top",
        ViewKind::Projected {
            parent: "front".into(),
            direction: ProjDir::Up,
        },
        [120.0, 200.0],
        0.5,
    ));
    sheet.views.push(View::new(
        "secA",
        ViewKind::Section {
            parent: "top".into(),
            line: [[-30.0, 0.0], [30.0, 0.0]],
            label: "A".into(),
            depth: None,
            half: false,
            path: Vec::new(),
            aligned: false,
            plane: None,
            hatches: Default::default(),
            uncut: Vec::new(),
        },
        [250.0, 120.0],
        0.5,
    ));
    sheet.views.push(View::new(
        "detB",
        ViewKind::Detail {
            parent: "top".into(),
            center: [10.0, 0.0],
            radius: 6.0,
            scale: 2.0,
            label: "B".into(),
            on: None,
            rect: None,
        },
        [300.0, 220.0],
        2.0,
    ));
    sheet.annotations.push(Annotation::Dimension(dim(
        "d_width",
        DimKind::Linear {
            orientation: LinearOrientation::Horizontal,
        },
        vec![edge("front", "e0_4"), edge("front", "e1_5")],
        [120.0, 105.0],
    )));
    sheet.annotations.push(Annotation::Dimension(dim(
        "d_hole",
        DimKind::Diameter,
        vec![edge("top", "h0_top")],
        [150.0, 230.0],
    )));
    sheet.annotations.push(Annotation::Note(Note {
        id: "n1".into(),
        text: "MATERIAL: {{material}}\nBREAK SHARP EDGES".into(),
        position: [30.0, 270.0],
        leader: None,
        height: None,
        attach: None,
    }));
    let drawing = Drawing {
        sheets: vec![sheet],
        ..Default::default()
    };
    (drawing, provider)
}

fn props() -> PropertyMap {
    let mut p = PropertyMap::new();
    p.insert("material".into(), "AlMg3".into());
    p
}

fn render(d: &Drawing, provider: &MockProvider) -> DisplayList {
    let geoms = compute_sheet_geometry(&d.sheets[0], provider).unwrap();
    render_sheet(d, "s1", &geoms, &props()).unwrap()
}

fn group_items<'a>(dl: &'a DisplayList, id: &str) -> &'a [Item] {
    let g = dl.groups.iter().find(|g| g.id == id).expect("group");
    &dl.items[g.start..g.end]
}

fn group_texts(dl: &DisplayList, id: &str) -> Vec<String> {
    group_items(dl, id)
        .iter()
        .filter_map(|i| match i {
            Item::Text { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn model_json_round_trip() {
    let (mut d, _) = sample();
    let s = &mut d.sheets[0];
    s.revision_table.push(RevisionRow {
        rev: "A".into(),
        description: "First release".into(),
        date: "2026-11-03".into(),
        author: "GC".into(),
    });
    s.title_block
        .custom
        .insert("project".into(), "Phoenix".into());
    let gref = edge("front", "e0_4");
    s.annotations.extend([
        Annotation::Gdt(Gdt {
            id: "g1".into(),
            frames: vec![FeatureControlFrame {
                symbol: GdtSymbol::Position,
                diameter_zone: true,
                tolerance: 0.1,
                material_modifier: MaterialModifier::Mmc,
                modifiers: vec![ExtraModifier::Projected],
                datums: vec![DatumRef {
                    letter: "A".into(),
                    modifier: MaterialModifier::None,
                }],
            }],
            position: [10.0, 10.0],
            leader: Some(vec![[1.0, 2.0]]),
            attach: None,
            note: None,
        }),
        Annotation::Datum(Datum {
            id: "da".into(),
            letter: "A".into(),
            position: [1.0, 1.0],
            attach: gref.clone(),
            offset: None,
        }),
        Annotation::DatumTarget(DatumTarget {
            id: "dt".into(),
            label: "A1".into(),
            size: Some("⌀6".into()),
            position: [1.0, 1.0],
            attach: gref.clone(),
        }),
        Annotation::SurfaceFinish(SurfaceFinish {
            id: "sf".into(),
            ra: Some(1.6),
            process: FinishProcess::Required,
            lay: Some("=".into()),
            position: [1.0, 1.0],
            attach: Some(gref.clone()),
        }),
        Annotation::Balloon(Balloon {
            id: "b1".into(),
            item: "1".into(),
            position: [1.0, 1.0],
            attach: gref.clone(),
        }),
        Annotation::CenterMark(CenterMark {
            id: "cm".into(),
            view: "top".into(),
            circle: "h0_top".into(),
        }),
        Annotation::Centerline(Centerline {
            id: "cl".into(),
            view: "front".into(),
            a: GeomTarget::Point([0.0, 0.0]),
            b: GeomTarget::Vertex("v1".into()),
        }),
        Annotation::HoleCallout(HoleCallout {
            id: "hc".into(),
            view: "top".into(),
            edge: Some("h0_top".into()),
            hole: HoleSpec {
                standard: "iso".into(),
                size: "M5".into(),
                kind: "tapped".into(),
                fit: "normal".into(),
                depth: Some(8.0),
                through: false,
                diameter: None,
                cbore: Some(Counterbore::default()),
                csink: None,
                ..Default::default()
            },
            count: 2,
            position: [1.0, 1.0],
        }),
        Annotation::BomTable(BomTable {
            id: "bom".into(),
            position: [1.0, 1.0],
            columns: vec![BomColumn {
                key: "item".into(),
                header: "ITEM".into(),
                width: 10.0,
            }],
            rows: vec![vec!["1".into()]],
            anchor: Corner::BottomRight,
        }),
        Annotation::WeldSymbol(WeldSymbol {
            id: "w".into(),
            position: [1.0, 1.0],
            arrow: [0.0, 0.0],
            weld: WeldKind::Fillet,
            size: Some("5".into()),
            length: None,
            other_side: false,
            all_around: true,
            field_weld: false,
        }),
    ]);
    s.views[0].kind = ViewKind::Base {
        source: src(),
        orientation: Orientation::Custom {
            dir: [0.0, 1.0, 0.0],
            up: [0.0, 0.0, 1.0],
        },
    };
    let json = serde_json::to_string(&d).unwrap();
    let back: Drawing = serde_json::from_str(&json).unwrap();
    assert_eq!(back, d);
    // Shapes the UI relies on.
    let v: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(v["sheets"][0]["size"], "a3");
    assert_eq!(v["sheets"][0]["projection"], "third_angle");
    assert_eq!(v["sheets"][0]["views"][1]["kind"]["type"], "projected");
    assert_eq!(v["sheets"][0]["annotations"][0]["type"], "dimension");
    assert_eq!(
        v["sheets"][0]["annotations"][0]["kind"]["orientation"],
        "horizontal"
    );
    assert_eq!(
        v["sheets"][0]["annotations"][0]["refs"][0]["target"]["edge"],
        "e0_4"
    );
    // Minimal JSON with defaults.
    let minimal: Drawing = serde_json::from_str(
        r#"{"sheets":[{"id":"s","size":{"custom":{"w":300,"h":200}},"views":[
            {"id":"v","kind":{"type":"base","source":{"document":"d","tab":"t"},"orientation":"front"},"position":[0,0]}]}]}"#,
    )
    .unwrap();
    assert_eq!(minimal.font_height, 3.5);
    assert_eq!(minimal.sheets[0].size_mm(), [300.0, 200.0]);
    assert_eq!(minimal.sheets[0].views[0].scale, 1.0);
}

#[test]
fn projected_placement_first_vs_third_angle() {
    let bbox = [[0.0, 0.0, 0.0], [100.0, 60.0, 40.0]];
    let names: Vec<String> = ["front", "top", "right", "iso"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let pos = |sheet: &Sheet, id: &str| sheet.view(id).unwrap().position;

    let mut third = Sheet::new("s", SheetSize::A3, Projection::ThirdAngle);
    auto_layout(&mut third, Standard::Ansi, src(), bbox, &names).unwrap();
    let (f, t, r, i) = (
        pos(&third, "v_front"),
        pos(&third, "v_top"),
        pos(&third, "v_right"),
        pos(&third, "v_iso"),
    );
    assert!(t[1] > f[1] && (t[0] - f[0]).abs() < 1e-9, "top above front");
    assert!(
        r[0] > f[0] && (r[1] - f[1]).abs() < 1e-9,
        "right on the right"
    );
    assert!(i[0] > f[0] && i[1] > f[1]);

    let mut first = Sheet::new("s", SheetSize::A3, Projection::FirstAngle);
    auto_layout(&mut first, Standard::Iso, src(), bbox, &names).unwrap();
    let (f, t, r) = (
        pos(&first, "v_front"),
        pos(&first, "v_top"),
        pos(&first, "v_right"),
    );
    assert!(t[1] < f[1] && (t[0] - f[0]).abs() < 1e-9, "top below front");
    assert!(
        r[0] < f[0] && (r[1] - f[1]).abs() < 1e-9,
        "right view on the left"
    );

    // Both conventions still show the same right-side view content.
    let fr3 = view_frame(&third, "v_right", None).unwrap();
    let fr1 = view_frame(&first, "v_right", None).unwrap();
    assert!(dist([fr3.dir[0], fr3.dir[1]], [fr1.dir[0], fr1.dir[1]]) < 1e-9);
    assert_eq!(fr3.dir, [-1.0, 0.0, 0.0]);

    assert_eq!(
        projected_dir_for("top", Projection::FirstAngle),
        Some(ProjDir::Down)
    );
    let p = projected_position([100.0, 100.0], [20.0, 10.0], [20.0, 5.0], ProjDir::Up, 10.0);
    assert_eq!(p, [100.0, 125.0]);
    assert_eq!(
        snap_projected([100.0, 100.0], ProjDir::Right, [180.0, 140.0]),
        [180.0, 100.0]
    );
}

#[test]
fn auto_layout_fits_a3_with_standard_scale() {
    let provider = MockProvider::cuboid([400.0, 200.0, 150.0]);
    let names: Vec<String> = ["front", "top", "right", "iso"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut sheet = Sheet::new("s1", SheetSize::A3, Projection::FirstAngle);
    let res = auto_layout(&mut sheet, Standard::Iso, src(), provider.bbox(), &names).unwrap();
    assert!(STANDARD_SCALES.contains(&res.scale));
    // The isometric view does not shrink the others: the sheet's scale is the
    // one the three orthographic views get on their own.
    let ortho: Vec<String> = ["front", "top", "right"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut alone = Sheet::new("s2", SheetSize::A3, Projection::FirstAngle);
    let ortho_scale = auto_layout(&mut alone, Standard::Iso, src(), provider.bbox(), &ortho)
        .unwrap()
        .scale;
    assert_eq!(res.scale, ortho_scale, "400 mm part on A3");
    assert!(
        sheet.title_block.scale.is_empty(),
        "the frame prints the base view's scale, so it follows a rescale"
    );
    assert_eq!(res.views.len(), 4);
    let iso = sheet.view("v_iso").unwrap();
    assert!(
        STANDARD_SCALES.contains(&iso.scale) && iso.scale <= res.scale,
        "iso at {}",
        iso.scale
    );
    let geoms = compute_sheet_geometry(&sheet, &provider).unwrap();
    // Inside the frame and clear of the title block (the band left of it is room).
    let frame = gc_drawing::render::frame::drawing_frame_rect(&sheet, Standard::Iso);
    let tb = gc_drawing::render::frame::title_block_size(&sheet, Standard::Iso);
    let title = [
        [frame[1][0] - tb[0], frame[0][1]],
        [frame[1][0], frame[0][1] + tb[1]],
    ];
    for v in &sheet.views {
        let b = geoms[&v.id].bounds();
        let (lo, hi) = (v.to_sheet(b[0]), v.to_sheet(b[1]));
        assert!(
            lo[0] >= frame[0][0]
                && hi[0] <= frame[1][0]
                && lo[1] >= frame[0][1]
                && hi[1] <= frame[1][1],
            "{} at {lo:?}..{hi:?} outside {frame:?}",
            v.id
        );
        let on_title = lo[0] < title[1][0]
            && title[0][0] < hi[0]
            && lo[1] < title[1][1]
            && title[0][1] < hi[1];
        assert!(!on_title, "{} over the title block", v.id);
    }
    // Views do not overlap.
    let boxes: Vec<_> = sheet
        .views
        .iter()
        .map(|v| {
            let b = geoms[&v.id].bounds();
            [v.to_sheet(b[0]), v.to_sheet(b[1])]
        })
        .collect();
    for i in 0..boxes.len() {
        for j in i + 1..boxes.len() {
            let (a, b) = (boxes[i], boxes[j]);
            let overlap =
                a[0][0] < b[1][0] && b[0][0] < a[1][0] && a[0][1] < b[1][1] && b[0][1] < a[1][1];
            assert!(!overlap, "views {i} and {j} overlap");
        }
    }
    // 1:2: the isometric view used to bring this part down to 1:5.
    assert_eq!(res.scale, 0.5);
}

#[test]
fn detail_view_clips_parent_geometry() {
    let (d, provider) = sample();
    let geoms = compute_sheet_geometry(&d.sheets[0], &provider).unwrap();
    let det = &geoms["detB"];
    assert!(!det.visible.is_empty());
    for p in det.visible.iter().flatten() {
        assert!(dist(*p, [0.0, 0.0]) <= 6.0 + 1e-9);
    }
    // Render-time derivation when the caller omits the detail geometry.
    let mut partial: HashMap<String, ViewGeometry> = geoms.clone();
    partial.remove("detB");
    let dl = render_sheet(&d, "s1", &partial, &props()).unwrap();
    let detail = group_items(&dl, "detB");
    let view = d.sheets[0].view("detB").unwrap();
    let mut n = 0;
    for it in detail {
        let pts: Vec<P2> = match it {
            Item::Line {
                a,
                b,
                style: LineStyle::Visible,
            } => vec![*a, *b],
            Item::Polyline {
                pts,
                style: LineStyle::Visible,
                ..
            } => pts.clone(),
            _ => continue,
        };
        for p in pts {
            // 6 mm radius at 2:1 → 12 mm on the sheet.
            assert!(dist(p, view.position) <= 12.0 + 1e-6);
            n += 1;
        }
    }
    assert!(n > 0);
    assert!(group_texts(&dl, "detB").contains(&"DETAIL B (2:1)".to_string()));
    assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
}

#[test]
fn linear_dimension_shows_true_length_at_half_scale() {
    let (d, provider) = sample();
    let dl = render(&d, &provider);
    // Two vertical edges of the 40 mm box in a 1:2 view: 20 mm on paper.
    assert_eq!(group_texts(&dl, "d_width"), vec!["40".to_string()]);
    let arrows = group_items(&dl, "d_width")
        .iter()
        .filter(|i| matches!(i, Item::FilledPolygon { .. }))
        .count();
    assert_eq!(arrows, 2);
    // Two extension lines + one dimension line.
    let lines = group_items(&dl, "d_width")
        .iter()
        .filter(|i| matches!(i, Item::Line { .. }))
        .count();
    assert_eq!(lines, 3);
}

#[test]
fn diameter_dimension_of_circle() {
    let (d, provider) = sample();
    let dl = render(&d, &provider);
    assert_eq!(group_texts(&dl, "d_hole"), vec!["⌀20".to_string()]);
}

#[test]
fn tolerance_formats_in_rendered_dimensions() {
    let (mut d, provider) = sample();
    let mk = |id: &str, tol: Tolerance| {
        let mut x = dim(
            id,
            DimKind::Linear {
                orientation: LinearOrientation::Vertical,
            },
            vec![edge("front", "e0_4")],
            [80.0, 120.0],
        );
        x.tolerance = tol;
        x.override_text = Some("<>".into());
        Annotation::Dimension(x)
    };
    d.sheets[0].annotations.extend([
        mk("t_sym", Tolerance::Symmetric { value: 0.1 }),
        mk(
            "t_dev",
            Tolerance::Deviation {
                upper: 0.1,
                lower: -0.05,
            },
        ),
        mk(
            "t_fit",
            Tolerance::Fit {
                fit: "H7".into(),
                deviations: false,
            },
        ),
        mk("t_basic", Tolerance::Basic),
    ]);
    let dl = render(&d, &provider);
    assert_eq!(group_texts(&dl, "t_sym"), vec!["10 ±0.1"]);
    assert_eq!(group_texts(&dl, "t_dev"), vec!["10", "+0.1", "−0.05"]);
    assert_eq!(group_texts(&dl, "t_fit"), vec!["10 H7"]);
    assert_eq!(group_texts(&dl, "t_basic"), vec!["10"]);
    let boxed = group_items(&dl, "t_basic")
        .iter()
        .any(|i| matches!(i, Item::Polyline { closed: true, .. }));
    assert!(boxed, "basic dimension is boxed");
}

#[test]
fn hole_callouts_use_core_standards() {
    let spec = |kind: &str| HoleSpec {
        standard: "iso".into(),
        size: "M5".into(),
        kind: kind.into(),
        fit: "normal".into(),
        depth: Some(8.0),
        through: false,
        diameter: None,
        cbore: None,
        csink: None,
        ..Default::default()
    };
    assert_eq!(
        hole_callout_lines(&spec("tapped"), 1, Standard::Iso),
        vec!["M5x0.8-6H ↧ 8"]
    );
    let mut cb = spec("clearance");
    cb.through = true;
    cb.cbore = Some(Counterbore::default());
    assert_eq!(
        hole_callout_lines(&cb, 4, Standard::Iso),
        vec!["4× ⌀5.5 THRU", "⌴ ⌀10 ↧ 5.4"]
    );
    let mut cs = spec("clearance");
    cs.through = true;
    cs.csink = Some(Countersink {
        diameter: None,
        angle: 90.0,
    });
    assert_eq!(
        hole_callout_lines(&cs, 1, Standard::Ansi),
        vec!["⌀5.5 THRU", "⌵ ⌀11.2 X 90°"]
    );
    // Rendered with a leader to the hole.
    let (mut d, provider) = sample();
    d.sheets[0]
        .annotations
        .push(Annotation::HoleCallout(HoleCallout {
            id: "hc".into(),
            view: "top".into(),
            edge: Some("h0_top".into()),
            hole: spec("tapped"),
            count: 1,
            position: [160.0, 250.0],
        }));
    let dl = render(&d, &provider);
    assert_eq!(group_texts(&dl, "hc"), vec!["M5x0.8-6H ↧ 8"]);
    assert!(group_items(&dl, "hc")
        .iter()
        .any(|i| matches!(i, Item::FilledPolygon { .. })));
}

#[test]
fn gdt_frame_compartments() {
    let fr = FeatureControlFrame {
        symbol: GdtSymbol::Position,
        diameter_zone: true,
        tolerance: 0.1,
        material_modifier: MaterialModifier::Mmc,
        modifiers: vec![],
        datums: vec![
            DatumRef {
                letter: "A".into(),
                modifier: MaterialModifier::None,
            },
            DatumRef {
                letter: "B".into(),
                modifier: MaterialModifier::Mmc,
            },
            DatumRef {
                letter: "C".into(),
                modifier: MaterialModifier::None,
            },
        ],
    };
    let f = gc_drawing::format::NumFmt::for_drawing(&Drawing::default(), None);
    let cells = layout_frame(&fr, &f, 3.5);
    let texts: Vec<&str> = cells.iter().map(|(t, _)| t.as_str()).collect();
    assert_eq!(texts, vec!["⌖", "⌀0.1Ⓜ", "A", "BⓂ", "C"]);
    assert!(cells.iter().all(|(_, w)| *w >= 7.0));

    // Composite frame: two position rows share one symbol cell.
    let (mut d, provider) = sample();
    let mut lower = fr.clone();
    lower.tolerance = 0.05;
    lower.datums.truncate(1);
    let flat = FeatureControlFrame {
        symbol: GdtSymbol::Flatness,
        diameter_zone: false,
        tolerance: 0.02,
        material_modifier: MaterialModifier::None,
        modifiers: vec![],
        datums: vec![],
    };
    d.sheets[0].annotations.push(Annotation::Gdt(Gdt {
        id: "g".into(),
        frames: vec![fr, lower, flat],
        position: [200.0, 60.0],
        leader: Some(vec![[190.0, 50.0]]),
        attach: None,
        note: None,
    }));
    let dl = render(&d, &provider);
    let texts = group_texts(&dl, "g");
    assert_eq!(
        texts,
        vec!["⌖", "⌀0.1Ⓜ", "A", "BⓂ", "C", "⌀0.05Ⓜ", "A", "⏥", "0.02"]
    );
    let boxes = group_items(&dl, "g")
        .iter()
        .filter(|i| matches!(i, Item::Polyline { closed: true, .. }))
        .count();
    // 2 symbol cells + (4 + 2 + 1) compartments.
    assert_eq!(boxes, 9);
}

#[test]
fn svg_contains_expected_content() {
    let (d, provider) = sample();
    let dl = render(&d, &provider);
    let svg = to_svg(&dl, d.sheets[0].size_mm());
    assert!(svg.starts_with("<svg"));
    assert!(svg.contains(r#"viewBox="0 0 420 297""#));
    assert!(svg.contains("Inter, Arial, sans-serif"));
    for needle in [
        ">Mounting plate<",
        ">GC-1001<",
        ">AlMg3<",
        ">MATERIAL: AlMg3<",
        ">SECTION A-A<",
        ">DETAIL B (2:1)<",
        ">⌀20<",
        ">40<",
        "stroke-dasharray",
        r#"data-id="front""#,
    ] {
        assert!(svg.contains(needle), "missing {needle}");
    }
    // Section hatching and cutting-plane line present.
    assert!(group_items(&dl, "secA").iter().any(|i| matches!(
        i,
        Item::Line {
            style: LineStyle::Hatch,
            ..
        }
    )));
    // R6: the cutting line on the parent is its own group, so the view's box is the view's.
    assert!(group_items(&dl, "secA:cut").iter().any(|i| matches!(
        i,
        Item::Line {
            style: LineStyle::CuttingPlane,
            ..
        }
    )));
    assert_eq!(group_texts(&dl, "secA"), vec!["SECTION A-A"]);
    assert_eq!(group_texts(&dl, "secA:cut"), vec!["A", "A"]);
    assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
    // The display list itself is JSON for the canvas renderer.
    let json = serde_json::to_string(&dl).unwrap();
    let back: DisplayList = serde_json::from_str(&json).unwrap();
    assert_eq!(back.items.len(), dl.items.len());
}

#[test]
fn ansi_sheet_renders() {
    let (mut d, provider) = sample();
    d.standard = Standard::Ansi;
    d.units = Units::In;
    d.default_precision = 3;
    d.sheets[0].size = SheetSize::AnsiB;
    let dl = render(&d, &provider);
    // 40 mm = 1.575 in.
    assert_eq!(group_texts(&dl, "d_width"), vec!["1.575"]);
    let texts: Vec<&str> = dl.texts().collect();
    assert!(texts.contains(&"THIRD ANGLE PROJECTION"));
    assert!(texts.contains(&"1 OF 1"));
}

fn dxf_pairs(dxf: &str) -> Vec<(i32, String)> {
    let lines: Vec<&str> = dxf.lines().collect();
    assert_eq!(lines.len() % 2, 0, "group code / value pairs");
    lines
        .chunks(2)
        .map(|c| {
            (
                c[0].trim().parse::<i32>().expect("group code"),
                c[1].to_string(),
            )
        })
        .collect()
}

#[test]
fn dxf_structure() {
    let (d, provider) = sample();
    let dl = render(&d, &provider);
    let dxf = to_dxf(&dl);
    let pairs = dxf_pairs(&dxf);
    let count = |code: i32, v: &str| pairs.iter().filter(|(c, s)| *c == code && s == v).count();
    assert_eq!(count(0, "SECTION"), count(0, "ENDSEC"));
    assert_eq!(count(0, "SECTION"), 4);
    assert_eq!(count(0, "TABLE"), count(0, "ENDTAB"));
    assert_eq!(count(0, "POLYLINE"), count(0, "SEQEND"));
    assert_eq!(pairs.last().unwrap(), &(0, "EOF".to_string()));
    assert!(dxf.contains("AC1009"));

    // Layer table and linetypes.
    let mut layers = Vec::new();
    let mut ltypes = Vec::new();
    for w in pairs.windows(2) {
        if w[0] == (0, "LAYER".to_string()) {
            layers.push(w[1].1.clone());
        }
        if w[0] == (0, "LTYPE".to_string()) {
            ltypes.push(w[1].1.clone());
        }
    }
    for l in [
        "VISIBLE", "HIDDEN", "CENTER", "DIM", "TEXT", "HATCH", "BORDER",
    ] {
        assert!(layers.iter().any(|x| x == l), "layer {l}");
    }
    for l in ["CONTINUOUS", "HIDDEN", "DASHED", "CENTER"] {
        assert!(ltypes.iter().any(|x| x == l), "ltype {l}");
    }
    // Every layer's linetype exists; every entity layer exists.
    let mut in_entities = false;
    for (i, (c, v)) in pairs.iter().enumerate() {
        if *c == 2 && v == "ENTITIES" {
            in_entities = true;
        }
        if *c == 6 {
            assert!(ltypes.contains(v), "linetype {v}");
        }
        if in_entities && *c == 8 {
            assert!(layers.contains(v), "entity layer {v}");
        }
        if *c == 0 && v == "LINE" {
            assert_eq!(pairs[i + 1].0, 8);
        }
    }
    for e in ["LINE", "POLYLINE", "CIRCLE", "TEXT", "SOLID"] {
        assert!(count(0, e) > 0, "entity {e}");
    }
    assert!(dxf.contains("%%c20"));
}

/// Tiny PDF reader: checks the xref table and object offsets, returns the
/// page count from the page tree.
fn check_pdf(pdf: &[u8]) -> usize {
    // Byte-for-byte ASCII copy so string offsets equal file offsets.
    let text: String = pdf
        .iter()
        .map(|&b| if b < 128 { b as char } else { '?' })
        .collect();
    assert!(pdf.starts_with(b"%PDF-1.4"));
    assert!(text.trim_end().ends_with("%%EOF"));
    let sx = text.rfind("startxref").unwrap();
    let off: usize = text[sx + 9..]
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(&pdf[off..off + 4], b"xref");
    let mut lines = text[off..].lines();
    lines.next();
    let header: Vec<usize> = lines
        .next()
        .unwrap()
        .split_whitespace()
        .map(|s| s.parse().unwrap())
        .collect();
    assert_eq!(header[0], 0);
    let n = header[1];
    let entries: Vec<&str> = lines.by_ref().take(n).collect();
    // Each xref entry is exactly 20 bytes including its 2-byte EOL.
    assert!(entries.iter().all(|e| e.len() == 19));
    let entries: Vec<&str> = entries.iter().map(|e| e.trim_end()).collect();
    assert!(entries[0].ends_with(" f"));
    for (i, e) in entries.iter().enumerate().skip(1) {
        let o: usize = e[..10].parse().unwrap();
        assert!(e.ends_with(" n"));
        let expect = format!("{i} 0 obj");
        assert_eq!(&pdf[o..o + expect.len()], expect.as_bytes(), "object {i}");
    }
    // Streams: /Length matches the bytes between stream/endstream.
    let mut pos = 0;
    while let Some(k) = text[pos..].find("/Length ") {
        let at = pos + k + 8;
        let len: usize = text[at..]
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let s = at + text[at..].find("stream\n").unwrap() + 7;
        assert_eq!(&pdf[s + len..s + len + 10], b"\nendstream");
        pos = s + len;
    }
    let trailer = &text[text.rfind("trailer").unwrap()..];
    assert!(trailer.contains(&format!("/Size {n}")));
    let pages_count = text.matches("/Type /Page ").count();
    let count_at = text.find("/Count ").unwrap() + 7;
    let declared: usize = text[count_at..]
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(declared, pages_count);
    pages_count
}

#[test]
fn pdf_structure_and_pages() {
    let (mut d, provider) = sample();
    let mut s2 = d.sheets[0].clone();
    s2.id = "s2".into();
    s2.size = SheetSize::A4;
    s2.landscape = false;
    d.sheets.push(s2);
    let mut pages = Vec::new();
    for s in &d.sheets {
        let geoms = compute_sheet_geometry(s, &provider).unwrap();
        let dl = render_sheet(&d, &s.id, &geoms, &props()).unwrap();
        pages.push((dl, s.size_mm()));
    }
    let pdf = to_pdf(&pages);
    assert_eq!(check_pdf(&pdf), 2);
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/BaseFont /Helvetica"));
    assert!(text.contains("/MediaBox [0 0 1190.551 841.89]"));
    assert!(text.contains("/MediaBox [0 0 595.276 841.89]"));
    assert!(text.contains("(Mounting plate) Tj"));
    // ⌀ is drawn as vectors, not as a missing glyph.
    assert!(!text.contains('⌀'));
    assert!(text.contains("(20) Tj"));
}

#[test]
fn other_dimension_kinds() {
    let arc: Vec<P2> = (0..=90)
        .map(|i| {
            let a = (i as f64).to_radians();
            [10.0 * a.cos(), 10.0 * a.sin()]
        })
        .collect();
    let g = ViewGeometry {
        visible: vec![arc.clone()],
        edges: vec![
            ("arc".into(), arc),
            ("l1".into(), vec![[0.0, 0.0], [20.0, 0.0]]),
            ("l2".into(), vec![[0.0, 0.0], [20.0, 20.0]]),
            ("ch".into(), vec![[30.0, 0.0], [32.0, 2.0]]),
        ],
        ..Default::default()
    };
    let mut sheet = Sheet::new("s1", SheetSize::A4, Projection::FirstAngle);
    sheet.views.push(View::new(
        "v",
        ViewKind::Base {
            source: src(),
            orientation: Orientation::Front,
        },
        [100.0, 100.0],
        1.0,
    ));
    let pt = |p: P2| GeomRef {
        view: "v".into(),
        target: GeomTarget::Point(p),
    };
    sheet.annotations = vec![
        Annotation::Dimension(dim(
            "r",
            DimKind::Radius,
            vec![edge("v", "arc")],
            [120.0, 120.0],
        )),
        Annotation::Dimension(dim(
            "al",
            DimKind::ArcLength,
            vec![edge("v", "arc")],
            [115.0, 115.0],
        )),
        Annotation::Dimension(dim(
            "ang",
            DimKind::Angle,
            vec![edge("v", "l1"), edge("v", "l2")],
            [115.0, 105.0],
        )),
        Annotation::Dimension(dim(
            "ch",
            DimKind::Chamfer,
            vec![edge("v", "ch")],
            [140.0, 110.0],
        )),
        Annotation::Dimension(dim(
            "ord",
            DimKind::Ordinate {
                origin: pt([0.0, 0.0]),
                vertical: false,
            },
            vec![pt([10.0, 0.0]), pt([25.0, 0.0])],
            [0.0, 80.0],
        )),
    ];
    let d = Drawing {
        sheets: vec![sheet],
        ..Default::default()
    };
    let mut geoms = HashMap::new();
    geoms.insert("v".to_string(), g);
    let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();
    assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
    assert_eq!(group_texts(&dl, "r"), vec!["R10"]);
    assert_eq!(group_texts(&dl, "al"), vec!["⌒15.71"]);
    assert_eq!(group_texts(&dl, "ang"), vec!["45°"]);
    assert_eq!(group_texts(&dl, "ch"), vec!["2 × 45°"]);
    assert_eq!(group_texts(&dl, "ord"), vec!["0", "10", "25"]);
    assert!(group_items(&dl, "ang")
        .iter()
        .any(|i| matches!(i, Item::Arc { .. })));
}

/// R6: a stepped cutting line in the top view (through the hole, then
/// jogging off it) and an aligned one: each cut's face is hatched within its
/// own stretch, the jog draws no line, and the parent shows the corners.
#[test]
fn stepped_and_aligned_sections() {
    let (mut d, provider) = sample();
    let path = vec![[-30.0, 0.0], [0.0, 0.0], [0.0, 6.0], [30.0, 6.0]];
    {
        let sheet = &mut d.sheets[0];
        if let ViewKind::Section { path: p, line, .. } = &mut sheet.views[2].kind {
            *p = path.clone();
            *line = [path[0], path[1]];
        }
        sheet.views.push(View::new(
            "secC",
            ViewKind::Section {
                parent: "top".into(),
                line: [[-30.0, 0.0], [0.0, 0.0]],
                label: "C".into(),
                depth: None,
                half: false,
                path: vec![[-30.0, 0.0], [0.0, 0.0], [20.0, 20.0]],
                aligned: true,
                plane: None,
                hatches: Default::default(),
                uncut: Vec::new(),
            },
            [330.0, 120.0],
            0.5,
        ));
    }
    let geoms = compute_sheet_geometry(&d.sheets[0], &provider).unwrap();
    // Stepped: the box cut on y=0 left of the jog and on y=6 right of it, through the ⌀20 hole each time.
    let sec = &geoms["secA"];
    assert_eq!(sec.hatch.len(), 1);
    assert!(sec.hatch[0].len() >= 3, "{} loops", sec.hatch[0].len());
    let xs: Vec<f64> = sec.hatch[0].iter().flatten().map(|p| p[0]).collect();
    let (lo, hi) = (
        xs.iter().copied().fold(f64::MAX, f64::min),
        xs.iter().copied().fold(f64::MIN, f64::max),
    );
    assert!(
        (hi - lo - 40.0).abs() < 1e-6,
        "the cut faces span the part: {lo}..{hi}"
    );
    // Aligned: the revolved arm's face lands beside the first one.
    assert!(!geoms["secC"].hatch.is_empty());
    let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();
    assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
    let t: Vec<&str> = dl.texts().collect();
    // Two zone letters on the frame and one at each end of the line.
    assert_eq!(
        t.iter().filter(|x| **x == "A").count(),
        4,
        "letters at both ends"
    );
    assert!(t.contains(&"SECTION C-C"), "{t:?}");
    // The cutting line is one chain polyline through every corner.
    let cut = dl.items.iter().find(|i| {
        matches!(i, Item::Polyline { pts, style: LineStyle::CuttingPlane, .. } if pts.len() == 4)
    });
    assert!(cut.is_some());
    // Old drawings (no path) still read; new ones round-trip.
    let json = serde_json::to_string(&d).unwrap();
    let back: Drawing = serde_json::from_str(&json).unwrap();
    assert_eq!(back, d);
    let old = json.replace(",\"aligned\":true", "");
    assert!(serde_json::from_str::<Drawing>(&old).is_ok());
}

/// Detail views can outline their region (opt-in, older sheets unchanged),
/// and a note attached to a straight model edge lands square to it beside
/// the note, not at the edge's midpoint.
#[test]
fn detail_boundary_and_attached_leaders_on_edges() {
    let (mut d, provider) = sample();
    let geoms = compute_sheet_geometry(&d.sheets[0], &provider).unwrap();
    let circles = |dl: &DisplayList| {
        group_items(dl, "detB")
            .iter()
            .filter_map(|i| match i {
                Item::Circle {
                    center,
                    radius,
                    style: LineStyle::Thin,
                } => Some((*center, *radius)),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let plain = render_sheet(&d, "s1", &geoms, &props()).unwrap();
    assert!(circles(&plain).is_empty());

    let front = d.sheets[0].view("front").unwrap().clone();
    let e = geoms["front"].edge("e0_4").unwrap().to_vec();
    let (a, b) = (front.to_sheet(e[0]), front.to_sheet(e[e.len() - 1]));
    let len = dist(a, b);
    let dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
    // Beside the edge, a quarter of its length from the middle.
    let along = 0.25 * len;
    let offset = [
        dir[0] * along - dir[1] * 12.0,
        dir[1] * along + dir[0] * 12.0,
    ];
    let s = &mut d.sheets[0];
    s.views
        .iter_mut()
        .find(|v| v.id == "detB")
        .unwrap()
        .boundary = true;
    s.annotations.push(Annotation::Note(Note {
        id: "edge_note".into(),
        text: "BREAK EDGE 0.5".into(),
        position: [0.0, 0.0],
        leader: None,
        height: None,
        attach: Some(Attach {
            view: "front".into(),
            target: GeomTarget::Edge("e0_4".into()),
            offset,
        }),
    }));
    let dl = render_sheet(&d, "s1", &geoms, &props()).unwrap();
    assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
    let view = d.sheets[0].view("detB").unwrap();
    assert_eq!(circles(&dl), vec![(view.position, 12.0)]);
    let tip = group_items(&dl, "edge_note")
        .iter()
        .find_map(|i| match i {
            Item::FilledPolygon { pts, .. } => Some(pts[0]),
            _ => None,
        })
        .expect("leader arrow");
    let foot = [mid[0] + dir[0] * along, mid[1] + dir[1] * along];
    assert!(dist(tip, foot) < 1e-6, "{tip:?} {foot:?}");
}

// ------------------------------------------------------------------ M1: crop, rectangular detail, broken-out

fn segments_in(items: &[Item]) -> Vec<(P2, P2)> {
    let mut out = Vec::new();
    for i in items {
        match i {
            Item::Line { a, b, .. } => out.push((*a, *b)),
            Item::Polyline { pts, closed, .. } => {
                for w in pts.windows(2) {
                    out.push((w[0], w[1]));
                }
                if *closed && pts.len() > 2 {
                    out.push((pts[pts.len() - 1], pts[0]));
                }
            }
            _ => {}
        }
    }
    out
}

#[test]
fn crop_clips_lines_and_drops_annotations_on_cut_away_edges() {
    let (mut d, provider) = sample();
    let s = &mut d.sheets[0];
    // The front view (1:2) of the 40-wide box, cropped to its left half.
    let front = s.view_mut("front").unwrap();
    front.crop = vec![[-30.0, -10.0], [0.0, -10.0], [0.0, 10.0], [-30.0, 10.0]];
    let json = serde_json::to_value(&d).unwrap();
    assert_eq!(
        json["sheets"][0]["views"][0]["crop"][1],
        serde_json::json!([0.0, -10.0])
    );
    let back: Drawing = serde_json::from_value(json).unwrap();
    assert_eq!(back, d);
    let dl = render(&d, &provider);
    // Every stroke of the front view lies left of its centre (x = 120 on the sheet).
    let segs = segments_in(group_items(&dl, "front"));
    assert!(!segs.is_empty());
    for (a, b) in &segs {
        assert!(a[0] <= 120.0 + 1e-6 && b[0] <= 120.0 + 1e-6, "{a:?} {b:?}");
    }
    // The width dimension ran to the right-hand edge, now cropped away: it
    // is left out, not reported as dangling.
    assert!(!dl.groups.iter().any(|g| g.id == "d_width"));
    assert!(
        !dl.warnings.iter().any(|w| w.contains("d_width")),
        "{:?}",
        dl.warnings
    );
    // Older drawings (no crop) are unchanged.
    let (plain, p2) = sample();
    assert!(render(&plain, &p2).groups.iter().any(|g| g.id == "d_width"));
}

#[test]
fn rectangular_detail_clips_to_its_rectangle_and_marks_the_parent() {
    let (mut d, provider) = sample();
    let s = &mut d.sheets[0];
    let det = s.view_mut("detB").unwrap();
    if let ViewKind::Detail { rect, .. } = &mut det.kind {
        *rect = Some([16.0, 6.0]);
    }
    det.boundary = true;
    let geoms = compute_sheet_geometry(&d.sheets[0], &provider).unwrap();
    let g = &geoms["detB"];
    let b = g.bounds();
    assert!(
        (b[0][0] + 8.0).abs() < 1e-9 && (b[1][1] - 3.0).abs() < 1e-9,
        "{b:?}"
    );
    for p in g.visible.iter().flatten() {
        assert!(
            p[0].abs() <= 8.0 + 1e-6 && p[1].abs() <= 3.0 + 1e-6,
            "{p:?}"
        );
    }
    let dl = render_sheet(&d, "s1", &geoms, &props()).unwrap();
    // On the parent (top view, 1:2): a closed 8 × 3 mm rectangle round (10, 0).
    let marks = group_items(&dl, "detB:cut");
    let rect = marks.iter().find_map(|i| match i {
        Item::Polyline {
            pts, closed: true, ..
        } if pts.len() == 4 => Some(pts.clone()),
        _ => None,
    });
    let rect = rect.expect("rectangle on the parent");
    let xs: Vec<f64> = rect.iter().map(|p| p[0]).collect();
    let w =
        xs.iter().cloned().fold(f64::MIN, f64::max) - xs.iter().cloned().fold(f64::MAX, f64::min);
    assert!((w - 8.0).abs() < 1e-9, "{rect:?}");
    assert!(!marks.iter().any(|i| matches!(i, Item::Circle { .. })));
    // The boundary in the detail view is the rectangle at the detail's scale.
    assert!(group_items(&dl, "detB")
        .iter()
        .any(|i| matches!(i, Item::Polyline { pts, closed: true, .. } if pts.len() == 4)));
}

/// Records what the pipeline asks the provider for.
struct Spy {
    inner: MockProvider,
    seen: std::cell::RefCell<Vec<ProjectOptions>>,
}

impl ViewProvider for Spy {
    fn project(&self, s: &SourceRef, f: &ViewFrame, o: &ProjectOptions) -> Result<ViewGeometry> {
        self.seen.borrow_mut().push(o.clone());
        self.inner.project(s, f, o)
    }
    fn section(
        &self,
        s: &SourceRef,
        f: &ViewFrame,
        c: &SectionCut,
        origin: [f64; 3],
        o: &ProjectOptions,
    ) -> Result<ViewGeometry> {
        self.inner.section(s, f, c, origin, o)
    }
}

#[test]
fn broken_out_depth_to_a_point_in_another_view() {
    let (mut d, provider) = sample();
    let s = &mut d.sheets[0];
    // The broken-out lives on the top view; its depth comes from a point on
    // the front view (view-local y = 2: 2 mm above the box's mid-height).
    s.view_mut("top").unwrap().broken_out = vec![BrokenOut {
        region: vec![[-5.0, -5.0], [5.0, -5.0], [5.0, 5.0], [-5.0, 5.0]],
        depth: 0.0,
        to: Some(GeomRef {
            view: "front".into(),
            target: GeomTarget::Point([3.0, 2.0]),
        }),
    }];
    // Listed before its depth view: the pipeline waits for the front view.
    s.views.swap(0, 1);
    let spy = Spy {
        inner: provider,
        seen: Default::default(),
    };
    let g = compute_sheet_geometry(&d.sheets[0], &spy).unwrap();
    assert!(g.contains_key("top"));
    let seen = spy.seen.borrow();
    let cut = seen
        .iter()
        .find(|o| !o.broken_out.is_empty())
        .expect("broken-out passed on");
    let to = cut.broken_out[0].to.expect("depth point resolved");
    // Front view origin: the box centre (20, 10, 5); local (3, 2) is model x 23, z 7.
    assert!(
        (to[0] - 23.0).abs() < 1e-9 && (to[2] - 7.0).abs() < 1e-9,
        "{to:?}"
    );
    drop(seen);
    // An exploded base view explodes the views projected from it too.
    let mut d2 = d.clone();
    d2.sheets[0].view_mut("front").unwrap().exploded = Some("all".into());
    spy.seen.borrow_mut().clear();
    compute_sheet_geometry(&d2.sheets[0], &spy).unwrap();
    assert!(spy
        .seen
        .borrow()
        .iter()
        .all(|o| o.exploded.as_deref() == Some("all")));
    // A missing reference view is an error, not a silent full-depth cut.
    let s = &mut d.sheets[0];
    s.view_mut("top").unwrap().broken_out[0].to = Some(GeomRef {
        view: "nope".into(),
        target: GeomTarget::Point([0.0, 0.0]),
    });
    assert!(compute_sheet_geometry(&d.sheets[0], &spy.inner).is_err());
}

#[test]
fn table_and_title_block_shrink_long_text_within_cell_width() {
    let mut dl = DisplayList::default();
    gc_drawing::render::draw::table(
        &mut dl,
        [20.0, 200.0],
        &[20.0, 20.0],
        &[vec!["ALLOWANCE".into(), "LENGTH".into()]],
        6.0,
        3.5,
    );
    let mut texts: Vec<(f64, f64, String)> = Vec::new();
    for item in &dl.items {
        if let Item::Text {
            pos, height, text, ..
        } = item
        {
            texts.push((pos[0], *height, text.clone()));
            let right = pos[0] + gc_drawing::font::text_width(text, *height);
            let col_right = if pos[0] < 40.0 { 40.0 } else { 60.0 };
            assert!(
                right <= col_right + 1e-6,
                "cell {text:?} h={height} overflows right={right} > col_right={col_right}"
            );
        }
    }
    assert_eq!(texts.len(), 2);

    // Long title and part_number in the title block stay inside its box width.
    let mut d = Drawing {
        sheets: vec![Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle)],
        ..Default::default()
    };
    d.sheets[0].title_block.title = "VERY_LONG_CONTINUOUS_PART_TITLE_WITHOUT_SPACES".into();
    d.sheets[0].title_block.part_number = "PN-1234567890-LONG-REV-AA".into();
    let dl = render_sheet(&d, "s1", &HashMap::new(), &PropertyMap::new()).unwrap();
    let frame = gc_drawing::render::frame::drawing_frame_rect(&d.sheets[0], d.standard);
    for item in &dl.items {
        if let Item::Text {
            pos, height, text, ..
        } = item
        {
            if text.contains("VERY_LONG") || text.contains("PN-1234567890") {
                let w = gc_drawing::font::text_width(text, *height);
                assert!(
                    pos[0] + w <= frame[1][0] + 1e-6,
                    "title block field {text:?} overflows frame edge"
                );
            }
        }
    }
}

#[test]
fn arrange_shifts_attached_note_offset_and_avoids_revision_table() {
    let (mut d, provider) = sample();
    let s = &mut d.sheets[0];
    s.annotations.clear();
    s.revision_table.push(RevisionRow {
        rev: "A".into(),
        description: "Initial".into(),
        date: "2026-01-01".into(),
        author: "ENG".into(),
    });
    let g = compute_sheet_geometry(s, &provider).unwrap();
    // Place an attached note inside the top-right revision table box.
    let rb = gc_drawing::render::frame::revision_table_bbox(s, d.standard).unwrap();
    let inside_rev = [(rb[0][0] + rb[1][0]) / 2.0, (rb[0][1] + rb[1][1]) / 2.0];
    s.annotations.push(Annotation::Note(Note {
        id: "n_att".into(),
        text: "BREAK EDGES".into(),
        position: inside_rev,
        leader: None,
        height: None,
        attach: Some(Attach {
            view: "top".into(),
            target: GeomTarget::Point([0.0, 0.0]),
            // View top sits at [120, 200] => offset puts note right inside revision table.
            offset: [inside_rev[0] - 120.0, inside_rev[1] - 200.0],
        }),
    }));
    let initial_offset = match &s.annotations[0] {
        Annotation::Note(n) => n.attach.as_ref().unwrap().offset,
        _ => unreachable!(),
    };
    let (arranged, rep) =
        gc_drawing::arrange::arrange(&d, "s1", &g, &PropertyMap::new(), None).unwrap();
    assert!(rep.moved.iter().any(|id| id == "n_att"), "{rep:?}");
    let moved_offset = match &arranged.sheets[0].annotations[0] {
        Annotation::Note(n) => n.attach.as_ref().unwrap().offset,
        _ => unreachable!(),
    };
    assert_ne!(
        moved_offset, initial_offset,
        "attached note must update attach.offset when arranged"
    );
}

#[test]
fn multi_body_section_hatches_distinguish_parts_and_match_islands() {
    let mut s = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
    s.views.push(View::new(
        "v1",
        ViewKind::Base {
            source: src(),
            orientation: Orientation::Front,
        },
        [200.0, 150.0],
        1.0,
    ));
    let d = Drawing {
        sheets: vec![s],
        ..Default::default()
    };
    let rect_loop =
        |x0: f64, x1: f64| -> Vec<P2> { vec![[x0, 0.0], [x1, 0.0], [x1, 20.0], [x0, 20.0]] };
    // Part A has two disconnected islands (indices 0 and 2); Part B is between them (index 1).
    let vg = ViewGeometry {
        hatch: vec![
            vec![rect_loop(0.0, 20.0)],
            vec![rect_loop(30.0, 50.0)],
            vec![rect_loop(60.0, 80.0)],
        ],
        hatch_bodies: vec!["part_a".into(), "part_b".into(), "part_a".into()],
        ..Default::default()
    };
    let mut geoms = HashMap::new();
    geoms.insert("v1".into(), vg);
    let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();
    let slopes_in = |x_lo: f64, x_hi: f64| -> Vec<f64> {
        dl.items
            .iter()
            .filter_map(|it| match it {
                Item::Line {
                    style: LineStyle::Hatch,
                    a,
                    b,
                } if a[0].min(b[0]) >= x_lo - 1.0
                    && a[0].max(b[0]) <= x_hi + 1.0
                    && (b[0] - a[0]).abs() > 1e-6 =>
                {
                    Some(((b[1] - a[1]) / (b[0] - a[0])).signum())
                }
                _ => None,
            })
            .collect()
    };
    let a1 = slopes_in(200.0, 220.0);
    let b1 = slopes_in(230.0, 250.0);
    let a2 = slopes_in(260.0, 280.0);
    assert!(!a1.is_empty() && a1.iter().all(|&s| s > 0.0), "{a1:?}");
    assert!(!b1.is_empty() && b1.iter().all(|&s| s < 0.0), "{b1:?}");
    assert!(!a2.is_empty() && a2.iter().all(|&s| s > 0.0), "{a2:?}");
}

#[test]
fn surface_finish_null_or_missing_ra_deserializes_and_renders() {
    let ann_null: Annotation = serde_json::from_str(
        r#"{"type":"surface_finish","id":"sf_null","ra":null,"process":"required","position":[50.0,60.0]}"#,
    )
    .expect("ra: null must deserialize");
    let ann_missing: Annotation = serde_json::from_str(
        r#"{"type":"surface_finish","id":"sf_missing","process":"prohibited","lay":"=","position":[80.0,60.0]}"#,
    )
    .expect("missing ra must deserialize");
    match &ann_null {
        Annotation::SurfaceFinish(s) => assert_eq!(s.ra, None),
        other => panic!("unexpected {other:?}"),
    }
    match &ann_missing {
        Annotation::SurfaceFinish(s) => assert_eq!(s.ra, None),
        other => panic!("unexpected {other:?}"),
    }

    let (mut d, provider) = sample();
    d.sheets[0].annotations.push(ann_null);
    d.sheets[0].annotations.push(ann_missing);
    let dl = render(&d, &provider);
    assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
    assert!(group_texts(&dl, "sf_null").is_empty());
    assert_eq!(group_texts(&dl, "sf_missing"), vec!["=".to_string()]);
}

#[test]
fn inch_drawing_converts_linear_tolerances_but_not_angles() {
    let provider = MockProvider::cuboid([25.4, 25.4, 12.7]).with_hole(12.7, 12.7, 6.35);
    let mut sheet = Sheet::new("s1", SheetSize::AnsiB, Projection::ThirdAngle);
    sheet.views.push(View::new(
        "front",
        ViewKind::Base {
            source: src(),
            orientation: Orientation::Front,
        },
        [140.0, 120.0],
        1.0,
    ));
    let mk = |id: &str, tol: Tolerance| {
        let mut x = dim(
            id,
            DimKind::Linear {
                orientation: LinearOrientation::Vertical,
            },
            vec![edge("front", "e0_4")],
            [90.0, 120.0],
        );
        x.tolerance = tol;
        Annotation::Dimension(x)
    };
    let mut h_lim = dim(
        "t_hlim",
        DimKind::Linear {
            orientation: LinearOrientation::Horizontal,
        },
        vec![edge("front", "e0_1")],
        [140.0, 90.0],
    );
    h_lim.tolerance = Tolerance::Limits {
        upper: 0.254,
        lower: -0.127,
    };
    let mut ang = dim(
        "t_ang",
        DimKind::Angle,
        vec![edge("front", "e0_4"), edge("front", "e0_1")],
        [155.0, 135.0],
    );
    ang.tolerance = Tolerance::Symmetric { value: 0.5 };
    sheet.annotations.extend([
        mk("t_sym", Tolerance::Symmetric { value: 0.127 }),
        mk(
            "t_dev",
            Tolerance::Deviation {
                upper: 0.254,
                lower: -0.127,
            },
        ),
        mk(
            "t_lim",
            Tolerance::Limits {
                upper: 0.254,
                lower: -0.127,
            },
        ),
        Annotation::Dimension(h_lim),
        Annotation::Dimension(ang),
    ]);
    let d = Drawing {
        units: Units::In,
        standard: Standard::Ansi,
        default_precision: 3,
        sheets: vec![sheet],
        ..Default::default()
    };
    let dl = render(&d, &provider);
    // Vertical edge e0_4 is 12.7 mm = .500 in (tests sub-inch ANSI leading-zero drop).
    assert_eq!(group_texts(&dl, "t_sym"), vec![".500 ±.005"]);
    assert_eq!(group_texts(&dl, "t_dev"), vec![".500", "+.010", "−.005"]);
    assert_eq!(group_texts(&dl, "t_lim"), vec![".510", ".495"]);
    // Horizontal edge e0_1 is 25.4 mm = 1.000 in.
    assert_eq!(group_texts(&dl, "t_hlim"), vec!["1.010", ".995"]);
    // Angle tolerance is in degrees, NOT divided by 25.4.
    assert_eq!(group_texts(&dl, "t_ang"), vec!["90° ±0.5"]);

    // Basic, Reference, and Limits angular dimensions all preserve ° properly.
    let mut sheet2 = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
    sheet2.views.push(View::new(
        "front",
        ViewKind::Base {
            source: src(),
            orientation: Orientation::Front,
        },
        [150.0, 140.0],
        1.0,
    ));
    let mk_ang = |id: &str, tol: Tolerance| {
        let mut a = dim(
            id,
            DimKind::Angle,
            vec![edge("front", "e0_4"), edge("front", "e0_1")],
            [155.0, 135.0],
        );
        a.tolerance = tol;
        Annotation::Dimension(a)
    };
    sheet2.annotations.extend([
        mk_ang("a_basic", Tolerance::Basic),
        mk_ang("a_ref", Tolerance::Reference),
        mk_ang(
            "a_lim",
            Tolerance::Limits {
                upper: 1.0,
                lower: -0.5,
            },
        ),
    ]);
    let d2 = Drawing {
        sheets: vec![sheet2],
        ..Default::default()
    };
    let dl2 = render(&d2, &provider);
    assert_eq!(group_texts(&dl2, "a_basic"), vec!["90°"]);
    assert_eq!(group_texts(&dl2, "a_ref"), vec!["(90°)"]);
    assert_eq!(group_texts(&dl2, "a_lim"), vec!["91°", "89.5°"]);
}
