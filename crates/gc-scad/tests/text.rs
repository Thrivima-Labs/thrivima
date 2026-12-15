use gc_scad::csg::Node;
use gc_scad::{evaluate, Options};

fn area(n: &Node) -> f64 {
    let Node::Polygon { contours } = n else {
        panic!("{n:?}")
    };
    contours
        .iter()
        .map(|c| {
            (0..c.len())
                .map(|i| c[i][0] * c[(i + 1) % c.len()][1] - c[(i + 1) % c.len()][0] * c[i][1])
                .sum::<f64>()
                / 2.0
        })
        .sum::<f64>()
        .abs()
}

#[test]
fn text_layout_matches_openscad_scale() {
    let font = std::fs::read("/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf");
    let Ok(font) = font else {
        eprintln!("Liberation Sans not installed; skipping");
        return;
    };
    gc_scad::text::register_font("Liberation Sans", font);
    let out = evaluate("text(\"H\", size = 10);", &Options::default());
    assert!(out.ok, "{:?}", out.diagnostics);
    let Node::Polygon { contours } = &out.root else {
        panic!("{:?}", out.root)
    };
    let ys: Vec<f64> = contours.iter().flatten().map(|p| p[1]).collect();
    let xs: Vec<f64> = contours.iter().flatten().map(|p| p[0]).collect();
    let (ymax, xmin) = (
        ys.iter().cloned().fold(f64::MIN, f64::max),
        xs.iter().cloned().fold(f64::MAX, f64::min),
    );
    // Values measured from the OpenSCAD 2021 binary.
    assert!((ymax - 9.55479).abs() < 1e-3, "{ymax}");
    assert!((xmin - 1.1393).abs() < 1e-3, "{xmin}");
    assert!(area(&out.root) > 10.0);
    let c = evaluate(
        "text(\"Hi\", size = 10, halign = \"center\", valign = \"center\");",
        &Options::default(),
    );
    let Node::Polygon { contours } = &c.root else {
        panic!()
    };
    let ys: Vec<f64> = contours.iter().flatten().map(|p| p[1]).collect();
    let mid = (ys.iter().cloned().fold(f64::MIN, f64::max)
        + ys.iter().cloned().fold(f64::MAX, f64::min))
        / 2.0;
    assert!(mid.abs() < 1e-9);
}
