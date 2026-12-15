//! Exact-mode OpenSCAD conversion tests.
#![cfg(feature = "scad")]

use gc_occt::scad::{convert, to_shape, ScadGeometry, ScadOptions};
use gc_occt::{OcctError, Shape, ShapeType, SurfaceType};
use std::f64::consts::PI;

fn eval(src: &str) -> gc_scad::csg::Node {
    let out = gc_scad::evaluate(src, &gc_scad::Options::default());
    assert!(out.ok, "evaluation failed: {:?}", out.diagnostics);
    out.root
}

fn solid(src: &str) -> Shape {
    let s = to_shape(&eval(src)).unwrap_or_else(|e| panic!("{src}: {e}"));
    assert!(!s.is_null(), "{src}: empty");
    assert!(s.is_valid().unwrap(), "{src}: invalid shape");
    s
}

fn volume(src: &str) -> f64 {
    solid(src).volume().unwrap()
}

fn planar_area(src: &str) -> f64 {
    match convert(&eval(src), &ScadOptions::default()).unwrap() {
        ScadGeometry::Planar(s) => s.area().unwrap(),
        other => panic!("{src}: expected 2D, got {other:?}"),
    }
}

fn assert_rel(actual: f64, expected: f64, rel: f64) {
    let err = (actual - expected).abs() / expected.abs().max(1e-300);
    assert!(
        err <= rel,
        "expected {expected}, got {actual} (rel err {err:e} > {rel:e})"
    );
}

#[test]
fn cube_minus_sphere_matches_direct_occt() {
    let s = solid("difference(){cube(10,center=true); sphere(6.5);}");
    let direct = Shape::cuboid([-5.0; 3], [10.0; 3])
        .unwrap()
        .cut(&[Shape::sphere([0.0; 3], 6.5).unwrap()])
        .unwrap()
        .shape;
    let (a, b) = (s.volume().unwrap(), direct.volume().unwrap());
    assert!((a - b).abs() < 1e-6, "{a} vs {b}");
    // Sanity: the sphere really is analytic (not OpenSCAD's facets).
    assert!(s
        .faces()
        .unwrap()
        .iter()
        .any(|f| f.surface == SurfaceType::Sphere));
    // Box minus the six spherical caps that stick out of it.
    let h = 6.5 - 5.0;
    let cap = PI * h * h * (3.0 * 6.5 - h) / 3.0;
    let ball_in_box = 4.0 / 3.0 * PI * 6.5_f64.powi(3) - 6.0 * cap;
    assert_rel(a, 1000.0 - ball_in_box, 1e-9);
}

#[test]
fn primitives_honour_center() {
    let c = solid("cylinder(h=10, r=3, center=true);");
    assert_rel(c.volume().unwrap(), PI * 9.0 * 10.0, 1e-9);
    let bb = c.bounding_box().unwrap().unwrap();
    assert!((bb.min[2] + 5.0).abs() < 1e-7 && (bb.max[2] - 5.0).abs() < 1e-7);
    assert_rel(
        volume("cylinder(h=6, r1=3, r2=1);"),
        PI * 6.0 / 3.0 * (9.0 + 3.0 + 1.0),
        1e-9,
    );
    assert_rel(
        volume("cylinder(h=6, r1=0, r2=2);"),
        PI * 4.0 * 6.0 / 3.0,
        1e-9,
    );
    let cube = solid("cube([1,2,3]);");
    let bb = cube.bounding_box().unwrap().unwrap();
    assert!(bb.min.iter().all(|v| v.abs() < 1e-7));
    let centered = solid("cube([1,2,3], center=true);")
        .bounding_box()
        .unwrap()
        .unwrap();
    assert!((centered.min[1] + 1.0).abs() < 1e-7);
    assert_rel(volume("sphere(r=2);"), 4.0 / 3.0 * PI * 8.0, 1e-9);
}

#[test]
fn transforms() {
    let s = solid("translate([1,2,3]) rotate([0,0,45]) cube([2,3,4]);");
    assert_rel(s.volume().unwrap(), 24.0, 1e-9);
    // Non-uniform scale of an analytic sphere goes through GTransform.
    assert_rel(
        volume("scale([2,1,1]) sphere(1);"),
        4.0 / 3.0 * PI * 2.0,
        1e-6,
    );
    assert_rel(volume("mirror([1,0,0]) cube(2);"), 8.0, 1e-9);
    let m = solid("multmatrix([[1,0.5,0,0],[0,1,0,0],[0,0,1,0]]) cube(2);");
    assert_rel(m.volume().unwrap(), 8.0, 1e-9); // shear keeps volume
}

#[test]
fn booleans() {
    assert_rel(
        volume("union(){cube(2); translate([1,0,0]) cube(2);}"),
        12.0,
        1e-9,
    );
    let s = solid("union(){cube(2); translate([2,0,0]) cube(2);}");
    // Coplanar faces of the touching cubes are merged by the final unify.
    assert_eq!(s.count(gc_occt::TopoKind::Face), 6);
    assert_rel(
        volume("intersection(){cube(10, center=true); sphere(6);}"),
        {
            let h = 6.0 - 5.0;
            4.0 / 3.0 * PI * 216.0 - 6.0 * PI * h * h * (18.0 - h) / 3.0
        },
        1e-9,
    );
    // An empty first child empties the difference, as the openscad binary
    // does (2021.01: "Current top level object is empty"); an empty child
    // later on removes nothing.
    assert!(to_shape(&eval("difference(){ cube(0); cube(1); }"))
        .unwrap()
        .is_null());
    assert_rel(volume("difference(){ cube(1); cube(0); }"), 1.0, 1e-12);
    assert!(to_shape(&eval("difference(){ cube(1); cube(2); }"))
        .unwrap()
        .is_null());
    assert!(to_shape(&eval(
        "intersection(){ cube(1); translate([5,0,0]) cube(1); }"
    ))
    .unwrap()
    .is_null());
}

#[test]
fn polygons_and_2d_ops() {
    let holed = "polygon(points=[[0,0],[10,0],[10,10],[0,10],[2,2],[8,2],[8,8],[2,8]], paths=[[0,1,2,3],[4,5,6,7]]);";
    assert_rel(planar_area(holed), 64.0, 1e-12);
    assert_rel(
        planar_area("hull(){ square(1); translate([3,3]) square(1); }"),
        7.0,
        1e-12,
    );
    assert_rel(
        planar_area("offset(r=1) square(10);"),
        100.0 + 40.0 + PI,
        1e-9,
    );
    assert_rel(planar_area("offset(delta=1) square(10);"), 144.0, 1e-9);
    assert_rel(planar_area("offset(r=-1) square(10);"), 64.0, 1e-9);
    assert_rel(
        planar_area("difference(){ square(10); translate([2,2]) square(2); }"),
        96.0,
        1e-12,
    );
    assert_rel(
        planar_area("projection(cut=true) translate([0,0,-1]) cube(4);"),
        16.0,
        1e-9,
    );
    assert_rel(planar_area("resize([20,0]) square([10,5]);"), 100.0, 1e-9);
    let err = convert(
        &eval("offset(delta=1, chamfer=true) square(10);"),
        &ScadOptions::default(),
    )
    .unwrap_err();
    assert!(matches!(err, OcctError::Unsupported(_)));
}

#[test]
fn extrusions() {
    assert_rel(
        volume("linear_extrude(height=5) square([2,3]);"),
        30.0,
        1e-9,
    );
    let c = solid("linear_extrude(height=4, center=true) square(2, center=true);");
    let bb = c.bounding_box().unwrap().unwrap();
    assert!((bb.min[2] + 2.0).abs() < 1e-7);
    // Scaled extrusion of a square: exact frustum (ruled loft).
    assert_rel(
        volume("linear_extrude(height=10, scale=0.5) square(4, center=true);"),
        10.0 / 3.0 * (16.0 + 4.0 + 8.0),
        1e-9,
    );
    assert_rel(
        volume("linear_extrude(height=10, scale=0) square(4, center=true);"),
        160.0 / 3.0,
        1e-9,
    );
    // Holes survive a scaled extrusion.
    assert_rel(
        volume("linear_extrude(height=3, scale=2) difference(){ square(4, center=true); square(2, center=true); }"),
        3.0 / 3.0 * (12.0 + 48.0 + (12.0_f64 * 48.0).sqrt()),
        1e-9,
    );
    // Twist keeps the cross-section area: volume 4·4·10 (smooth loft ≈ exact).
    assert_rel(
        volume("linear_extrude(height=10, twist=90, slices=8) square(4, center=true);"),
        160.0,
        1e-2,
    );
    // 3D children are ignored, like OpenSCAD.
    assert!(to_shape(&eval("linear_extrude(height=1) cube(1);"))
        .unwrap()
        .is_null());
}

#[test]
fn rotate_extrude_revolves_about_z() {
    let ring = solid("rotate_extrude() translate([5,0]) square([2,4]);");
    assert_rel(ring.volume().unwrap(), PI * (49.0 - 25.0) * 4.0, 1e-9);
    let bb = ring.bounding_box().unwrap().unwrap();
    assert!((bb.max[2] - 4.0).abs() < 1e-7 && (bb.max[0] - 7.0).abs() < 1e-7);
    let quarter = solid("rotate_extrude(angle=90) translate([5,0]) square([2,4]);");
    assert_rel(quarter.volume().unwrap(), PI * 24.0, 1e-9);
    let qb = quarter.bounding_box().unwrap().unwrap();
    assert!(
        qb.min[0] > -1e-7 && qb.min[1] > -1e-7,
        "starts at +X, turns towards +Y: {qb:?}"
    );
    let neg = solid("rotate_extrude(angle=-90) translate([5,0]) square([2,4]);");
    assert!(neg.bounding_box().unwrap().unwrap().max[1] < 1e-7);
    // Touching the axis: a solid cylinder.
    assert_rel(
        volume("rotate_extrude() square([3,2]);"),
        PI * 9.0 * 2.0,
        1e-9,
    );
    assert!(to_shape(&eval("rotate_extrude() translate([-1,0]) square([3,2]);")).is_err());
}

#[test]
fn hulls_and_meshes() {
    assert_rel(
        volume("hull(){ cube(1); translate([5,0,0]) cube(1); }"),
        6.0,
        1e-9,
    );
    let tetra = solid(
        "polyhedron(points=[[0,0,0],[1,0,0],[0,1,0],[0,0,1]], faces=[[0,1,2],[0,3,1],[0,2,3],[1,3,2]]);",
    );
    assert_eq!(tetra.shape_type(), ShapeType::Solid);
    assert_rel(tetra.volume().unwrap(), 1.0 / 6.0, 1e-12);
    // Hull of a sphere uses OpenSCAD's tessellation: smaller than the ball.
    let v = volume("hull(){ sphere(1, $fn=24); }");
    assert!(v < 4.0 / 3.0 * PI && v > 0.9 * 4.0 / 3.0 * PI, "{v}");
    let err = to_shape(&eval("minkowski(){ cube(1); sphere(1); }")).unwrap_err();
    assert!(matches!(err, OcctError::Unsupported(_)), "{err:?}");
    assert!(to_shape(&eval("cube(0);")).unwrap().is_null());
    assert!(to_shape(&gc_scad::csg::Node::Empty).unwrap().is_null());
    assert_rel(
        volume("resize([20,0,0], auto=true) cube([10,5,2]);"),
        800.0,
        1e-9,
    );
    assert_rel(volume("color(\"red\") cube(2);"), 8.0, 1e-12);
}
