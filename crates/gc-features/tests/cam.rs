//! CAM sections from the exact kernel (R6-A): a 10 × 20 × 5 block with a
//! Ø6 hole, sectioned in a WCS on its top face.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::cam::{cam_sections, Wcs};
use serde_json::json;

fn block() -> Document {
    let src = r#"
        const params = [];
        function feature(p) { return difference(cube({ size: [10, 20, 5] }), translate([5, 10, -1], cylinder({ r1: 3, r2: 3, h: 7 }))); }
    "#;
    let f = Feature {
        id: "sc".into(),
        name: "Block".into(),
        order: "A".into(),
        kind: "script".into(),
        params: [
            ("source".to_string(), ParamValue::Text(src.into())),
            ("values".to_string(), ParamValue::Json(json!({}))),
        ]
        .into_iter()
        .collect(),
        suppressed: false,
    };
    let mut ps = PartStudio::default();
    ps.features.insert(f.id.clone(), f);
    let mut d = Document::new("d", "cam");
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

fn area(l: &[f64]) -> f64 {
    let n = l.len() / 2;
    (0..n)
        .map(|i| l[2 * i] * l[2 * ((i + 1) % n) + 1] - l[2 * ((i + 1) % n)] * l[2 * i + 1])
        .sum::<f64>()
        * 0.5
}

#[test]
fn sections_in_the_setup_frame() {
    // WCS origin on the top face's centre: the block spans X ±5, Y ±10, Z -5..0.
    let wcs = Wcs {
        origin: [5.0, 10.0, 5.0],
        x: [1.0, 0.0, 0.0],
        z: [0.0, 0.0, 1.0],
    };
    let v = cam_sections(&block(), "t", None, "", &wcs, &[-2.5, 1.0], 0.002).expect("sections");
    let s = v["sections"].as_array().expect("array");
    assert_eq!(s.len(), 2);
    let loops: Vec<Vec<f64>> = serde_json::from_value(s[0]["loops"].clone()).expect("loops");
    assert_eq!(loops.len(), 2, "outline and hole");
    let mut areas: Vec<f64> = loops.iter().map(|l| area(l).abs()).collect();
    areas.sort_by(f64::total_cmp);
    assert!((areas[1] - 200.0).abs() < 1e-3, "{areas:?}");
    // The script's cylinder is faceted (96 sides), within 0.1 % of the circle.
    assert!(
        (areas[0] - std::f64::consts::PI * 9.0).abs() < 0.03,
        "{areas:?}"
    );
    let xs: Vec<f64> = loops
        .iter()
        .flat_map(|l| l.iter().step_by(2).copied())
        .collect();
    assert!(xs.iter().all(|x| x.abs() <= 5.0 + 1e-6));
    assert!(
        s[1]["loops"].as_array().expect("loops").is_empty(),
        "nothing above the top"
    );
}
