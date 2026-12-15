//! Golden test on a synthetic board: outline 60 x 40, four connectors, four
//! mounting holes (tests/synthetic-board.json). Asserts the standoff positions
//! and the wall each connector's opening goes through, then builds the
//! enclosure on the real kernel and checks the solids.

use gc_core::{Document, TabKind};
use gc_electronics::{
    plan_enclosure, ApertureStatus, Board, Context, Edge, EnclosureParams, Sidecar,
};

fn board() -> Board {
    let sc: Sidecar = serde_json::from_str(include_str!("synthetic-board.json")).unwrap();
    Board::from_sidecar(&sc, None).unwrap()
}

fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-6, "{a} != {b}");
}

#[test]
fn standoffs_sit_on_the_mounting_holes() {
    let p = plan_enclosure(&board(), &EnclosureParams::default(), &Context::default()).unwrap();
    assert_eq!(p.standoffs.len(), 4);
    let mut at: Vec<(f64, f64)> = p.standoffs.iter().map(|s| (s.x, s.y)).collect();
    at.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert_eq!(at, vec![(3.5, 3.5), (3.5, 36.5), (56.5, 3.5), (56.5, 36.5)]);
    for s in &p.standoffs {
        near(s.bottom_z, -4.0);
        near(s.top_z, 0.0);
        near(s.outer_diameter, 6.0);
        near(s.pilot_diameter, 2.5);
    }
    // The lid's bosses are over the standoffs, from the board's top to the lid.
    for (s, b) in p.standoffs.iter().zip(&p.bosses) {
        assert_eq!((s.x, s.y), (b.x, b.y));
        near(b.bottom_z, 1.6);
        near(b.top_z, 1.6 + 13.5 + 2.0);
    }
}

#[test]
fn every_connector_goes_through_the_wall_it_faces() {
    let p = plan_enclosure(&board(), &EnclosureParams::default(), &Context::default()).unwrap();
    let get = |id: &str| {
        p.apertures
            .iter()
            .find(|a| a.id == id)
            .unwrap_or_else(|| panic!("no aperture {id}"))
    };
    // (id, wall, inner face, outer face): outline offset by clearance 1 and wall 2.
    for (id, edge, inner, outer) in [
        ("usb", Edge::West, -1.0, -3.0),
        ("rj45", Edge::East, 61.0, 63.0),
        ("dc", Edge::South, -1.0, -3.0),
        ("led", Edge::North, 41.0, 43.0),
    ] {
        let a = get(id);
        assert_eq!(a.edge, edge, "{id}");
        assert_eq!(a.status, ApertureStatus::Ok, "{id}: {:?}", a.issues);
        near(a.inner, inner);
        near(a.outer, outer);
    }
    // USB-C: 9 x 3.3 plus 0.4 on each side, centred on y = 20 and on the connector's height above the board's top (1.6).
    let u = get("usb");
    near(u.u, 20.0);
    near(u.w, 9.8);
    near(u.h, 4.1);
    near(u.v, 1.6 + 1.65);
    assert!(
        p.report.blocked.is_empty() && p.report.outside.is_empty(),
        "{:?}",
        p.report
    );
}

#[test]
fn the_tree_is_sketches_and_extrudes() {
    let p = plan_enclosure(&board(), &EnclosureParams::default(), &Context::default()).unwrap();
    for f in &p.features {
        assert!(
            ["plane", "sketch", "extrude"].contains(&f.kind.as_str()),
            "{} is a {}",
            f.name,
            f.kind
        );
    }
    assert!(p
        .features
        .iter()
        .any(|f| f.part == "base" && f.name == "Pilot holes"));
    assert!(p
        .features
        .iter()
        .any(|f| f.part == "lid" && f.name == "Screw bosses"));
}

fn build(p: &gc_electronics::EnclosurePlan) -> Document {
    let mut d = Document::new("d", "t");
    for op in &p.ops {
        gc_core::apply(&mut d, op).unwrap_or_else(|e| panic!("{op:?}: {e}"));
    }
    d
}

#[test]
fn the_kernel_builds_a_base_and_a_lid_with_every_opening() {
    let b = board();
    let p = plan_enclosure(&b, &EnclosureParams::default(), &Context::default()).unwrap();
    let doc = build(&p);
    let rg = gc_features::regen::regenerate(&doc, "enclosure", None).unwrap();
    let bad: Vec<_> = rg.status.iter().filter(|(_, s)| s.status != "ok").collect();
    assert!(bad.is_empty(), "{bad:?}");
    assert_eq!(
        rg.bodies.len(),
        2,
        "{:?}",
        rg.bodies.iter().map(|b| &b.id).collect::<Vec<_>>()
    );
    let base = rg
        .bodies
        .iter()
        .find(|x| x.id == p.base_body)
        .expect("base body");
    let lid = rg
        .bodies
        .iter()
        .find(|x| x.id == p.lid_body)
        .expect("lid body");

    // Bounding boxes: the base from the floor's underside to the lid's underside, the lid above it.
    let bb = base.shape.bounding_box().unwrap().unwrap();
    let (blo, bhi) = (bb.min, bb.max);
    near(blo[2], -6.0);
    near(bhi[2], 17.1);
    near(blo[0], -3.0);
    near(bhi[0], 63.0);
    let lb = lid.shape.bounding_box().unwrap().unwrap();
    let (llo, lhi) = (lb.min, lb.max);
    // The screw bosses reach down to the board's top.
    near(llo[2], 1.6);
    near(lhi[2], 19.1);

    // The openings are ordinary features: suppress them and the base gets heavier by exactly the cut volumes,
    // each rectangle w x h through the 2 mm wall.
    let base_volume = |suppress: &str| {
        let mut d = doc.clone();
        if let TabKind::PartStudio(ps) = &mut d.tabs.get_mut("enclosure").unwrap().kind {
            for f in ps
                .features
                .values_mut()
                .filter(|f| f.id.starts_with(suppress))
            {
                f.suppressed = true;
            }
        }
        let rg = gc_features::regen::regenerate(&d, "enclosure", None).unwrap();
        rg.bodies
            .iter()
            .find(|x| x.id == p.base_body)
            .unwrap()
            .shape
            .volume()
            .unwrap()
    };
    let full = base.shape.volume().unwrap();
    let cut = base_volume("enc_ex_open_") - full;
    let want: f64 = p.apertures.iter().map(|a| a.w * a.h * 2.0).sum();
    assert!((cut - want).abs() / want < 0.01, "cut {cut} vs {want}");

    // The pilot holes: 2.5 mm, 5.2 mm deep (6 mm asked for, kept 0.8 mm clear of the floor's underside), in each of four standoffs.
    let pilots = base_volume("enc_ex_pilots") - full;
    let want = 4.0 * std::f64::consts::PI * 1.25 * 1.25 * 5.2;
    assert!(
        (pilots - want).abs() / want < 0.01,
        "pilots {pilots} vs {want}"
    );
    assert!(p.report.warnings.iter().any(|w| w.contains("pilot_depth")));
    assert!(matches!(doc.tabs["enclosure"].kind, TabKind::PartStudio(_)));
}

#[test]
fn vents_and_a_cable_pass_through_are_added_when_asked_for() {
    let p = EnclosureParams {
        vents: Some(gc_electronics::params::Vents {
            count: 4,
            slot_width: 2.0,
            slot_length: 20.0,
            pitch: 5.0,
            along_x: true,
        }),
        cable_passes: vec![gc_electronics::params::CablePass {
            id: "cable".into(),
            edge: "north".into(),
            position: 10.0,
            diameter: 5.0,
            z: None,
        }],
        ..Default::default()
    };
    let plan = plan_enclosure(&board(), &p, &Context::default()).unwrap();
    assert_eq!(plan.vents.len(), 4);
    assert!(plan
        .apertures
        .iter()
        .any(|a| a.id == "cable" && a.status == ApertureStatus::Ok));
    let rg = gc_features::regen::regenerate(&build(&plan), "enclosure", None).unwrap();
    let bad: Vec<_> = rg.status.iter().filter(|(_, s)| s.status != "ok").collect();
    assert!(bad.is_empty(), "{bad:?}");
    assert_eq!(rg.bodies.len(), 2);
}

#[test]
fn a_connector_off_the_board_and_a_blocked_one_are_reported() {
    let mut sc: Sidecar = serde_json::from_str(include_str!("synthetic-board.json")).unwrap();
    // Position 90 is beyond the 60 mm edge: not on the board at all.
    sc.connectors[0].position = 90.0;
    sc.connectors[0].edge = "north".into();
    // The LED sits near the corner, where a fat standoff (10 mm) is: its opening would cut into it.
    sc.connectors[3].position = 5.0;
    let b = Board::from_sidecar(&sc, None).unwrap();
    let p = plan_enclosure(
        &b,
        &EnclosureParams {
            standoff_diameter: 10.0,
            boss_diameter: 10.0,
            ..Default::default()
        },
        &Context::default(),
    )
    .unwrap();
    assert_eq!(p.report.outside.len(), 1, "{:?}", p.report);
    assert_eq!(p.report.outside[0].id, "usb");
    assert!(p.apertures.iter().find(|a| a.id == "usb").unwrap().status == ApertureStatus::Outside);
    // No opening is cut for the one that is off the board.
    assert!(
        !p.features.iter().any(|f| f.what.contains("USB-C")),
        "{:?}",
        p.features
    );
    assert_eq!(p.report.blocked.len(), 1, "{:?}", p.report);
    assert_eq!(p.report.blocked[0].id, "led");
    assert!(
        p.report.blocked[0].issues[0].contains("standoff at mounting hole"),
        "{:?}",
        p.report.blocked
    );

    // A connector that hangs over the end of its edge is off the board too.
    let mut sc: Sidecar = serde_json::from_str(include_str!("synthetic-board.json")).unwrap();
    sc.connectors[3].position = 59.0;
    sc.connectors[3].width = 5.0;
    let b = Board::from_sidecar(&sc, None).unwrap();
    let p = plan_enclosure(&b, &EnclosureParams::default(), &Context::default()).unwrap();
    assert_eq!(
        p.report
            .outside
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        vec!["led"]
    );
}

#[test]
fn the_dxf_board_part_studio_builds_the_board_and_its_parts_at_the_sidecars_heights() {
    let b = board();
    let tabs = gc_electronics::import::dxf_tab(
        &gc_electronics::import::Context {
            document_id: "d".into(),
            ..Default::default()
        },
        &b,
    );
    let mut d = Document::new("d", "t");
    for op in &tabs.ops {
        gc_core::apply(&mut d, op).unwrap();
    }
    let rg = gc_features::regen::regenerate(&d, &tabs.tab, None).unwrap();
    let bad: Vec<_> = rg.status.iter().filter(|(_, s)| s.status != "ok").collect();
    assert!(bad.is_empty(), "{bad:?}");
    // One body: the board with its connectors and components fused on top, the overhangs outside the outline.
    assert_eq!(rg.bodies.len(), 1);
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    near(bb.min[2], 0.0);
    near(bb.max[2], 1.6 + 13.5);
    near(bb.min[0], -0.8);
    near(bb.max[0], 60.5);
    // The board alone is 60 x 40 x 1.6 minus four 3.2 mm holes; the parts add their footprints times their heights.
    let board_only = (60.0 * 40.0 - 4.0 * std::f64::consts::PI * 1.6 * 1.6) * 1.6;
    let v = rg.bodies[0].shape.volume().unwrap();
    assert!(v > board_only + 3000.0, "{v}");
}
