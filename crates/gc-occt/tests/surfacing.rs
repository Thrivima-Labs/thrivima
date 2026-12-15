//! Surfacing acceptance: measured continuity and accuracy, not pictures.
//!
//! Continuity is read with the edge-continuity analysis (through
//! `seam_continuity`) and cross-checked by evaluating both faces' normals
//! independently at points along the seam.

use gc_occt::surfaces::{Continuity, FillEdge};
use gc_occt::surfacing::seam_continuity;
use gc_occt::{Curve3, Frame, Profile, Shape, TopoKind, Vec3};

fn rect(origin: Vec3, z: Vec3, x: Vec3, min: [f64; 2], max: [f64; 2]) -> Shape {
    Profile::new(Frame::with_x(origin, z, x))
        .with_rect(min, max)
        .face()
        .unwrap()
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn len(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}
fn lerp(a: Vec3, b: Vec3, t: f64) -> Vec3 {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// The edge of `s` whose midpoint is nearest `p`.
fn edge_near(s: &Shape, p: Vec3) -> Shape {
    let es = s.edges().unwrap();
    let i = (0..es.len())
        .min_by(|&a, &b| len(sub(es[a].mid, p)).total_cmp(&len(sub(es[b].mid, p))))
        .unwrap();
    s.edge(i as u32).unwrap()
}

fn line(a: Vec3, b: Vec3) -> Shape {
    Shape::curves(&[Curve3::Line(a, b)]).unwrap()
}

/// Largest angle (degrees) between the two faces' normals at `n` points of
/// the seam from `a` to `b`, each normal evaluated on its own face (not
/// through the sewn shell). Orientation-free: 0° means tangent.
fn independent_angle(fa: &Shape, fb: &Shape, a: Vec3, b: Vec3, n: usize) -> f64 {
    let mut worst: f64 = 0.0;
    for i in 1..n {
        let p = lerp(a, b, i as f64 / n as f64);
        let na = fa.nearest_with_normal(p).unwrap().unwrap().normal;
        let nb = fb.nearest_with_normal(p).unwrap().unwrap().normal;
        let c = dot(na, nb).abs().min(1.0);
        worst = worst.max(c.acos().to_degrees());
    }
    worst
}

// ------------------------------------------------------------------ boundary

#[test]
fn boundary_refuses_a_half_millimetre_gap_and_names_it() {
    let (a, b, c, d) = (
        [0.0, 0.0, 0.0],
        [40.0, 0.0, 0.0],
        [40.0, 30.0, 10.0],
        [0.0, 30.0, 0.0],
    );
    // The last curve stops 0.5 mm short of the first one's start.
    let curves = vec![line(a, b), line(b, c), line(c, d), line(d, [0.0, 0.5, 0.0])];
    let r = Shape::coons(&curves, 0.01).unwrap();
    assert!(r.face.is_none(), "an open loop must not build");
    assert!((r.gap - 0.5).abs() < 1e-9, "gap {}", r.gap);
    assert!(
        len(sub(r.gap_at, [0.0, 0.25, 0.0])) < 1e-9,
        "at {:?}",
        r.gap_at
    );
    assert_eq!((r.gap_from, r.gap_to), (3, 0));
    // Within a 0.6 mm tolerance it closes.
    assert!(Shape::coons(&curves, 0.6).unwrap().face.is_some());
}

/// Area of the bilinear Coons patch on four straight sides (a hyperbolic
/// paraboloid), integrated by 2D Gauss–Legendre quadrature.
fn bilinear_area(p00: Vec3, p10: Vec3, p11: Vec3, p01: Vec3) -> f64 {
    let g = [
        (-0.906_179_845_938_664, 0.236_926_885_056_189),
        (-0.538_469_310_105_683, 0.478_628_670_499_366),
        (0.0, 0.568_888_888_888_889),
        (0.538_469_310_105_683, 0.478_628_670_499_366),
        (0.906_179_845_938_664, 0.236_926_885_056_189),
    ];
    let cells = 20;
    let mut area = 0.0;
    for ci in 0..cells {
        for cj in 0..cells {
            for &(xi, wi) in &g {
                for &(xj, wj) in &g {
                    let u = (ci as f64 + 0.5 + 0.5 * xi) / cells as f64;
                    let v = (cj as f64 + 0.5 + 0.5 * xj) / cells as f64;
                    let su = lerp(sub(p10, p00), sub(p11, p01), v);
                    let sv = lerp(sub(p01, p00), sub(p11, p10), u);
                    area += wi * wj * 0.25 / (cells * cells) as f64 * len(cross(su, sv));
                }
            }
        }
    }
    area
}

#[test]
fn boundary_area_matches_the_analytic_coons_patch() {
    // Four straight sides, one corner lifted: a twisted (non-planar) patch.
    let (a, b, c, d) = (
        [0.0, 0.0, 0.0],
        [40.0, 0.0, 0.0],
        [40.0, 30.0, 10.0],
        [0.0, 30.0, 0.0],
    );
    // Given out of order and one reversed: the loop is chained.
    let curves = vec![line(a, b), line(d, c), line(b, c), line(a, d)];
    let r = Shape::coons(&curves, 0.01).unwrap();
    let face = r.face.expect("closed");
    let exact = bilinear_area(a, b, c, d);
    let rel = (r.area - exact).abs() / exact;
    println!(
        "coons twisted: area {:.4} mm², analytic {:.4} mm², rel {:.2e}",
        r.area, exact, rel
    );
    assert!(rel < 0.005, "rel err {rel}");
    assert!((face.area().unwrap() - r.area).abs() < 1e-6);

    // Two congruent arcs (sagitta 8 mm on a 40 mm chord, R 29 mm) 30 mm apart
    // joined by straight lines: a cylinder strip, area = 30 · R · θ.
    let arc = |y: f64| {
        Shape::curves(&[Curve3::Arc3([0.0, y, 0.0], [20.0, y, 8.0], [40.0, y, 0.0])]).unwrap()
    };
    let curves = vec![
        arc(0.0),
        line([40.0, 0.0, 0.0], [40.0, 30.0, 0.0]),
        arc(30.0),
        line([0.0, 30.0, 0.0], [0.0, 0.0, 0.0]),
    ];
    let r = Shape::coons(&curves, 0.01).unwrap();
    let exact = 30.0 * 29.0 * 2.0 * (20.0f64 / 29.0).asin();
    let rel = (r.area - exact).abs() / exact;
    println!(
        "coons arcs: area {:.4} mm², analytic {:.4} mm², rel {:.2e}",
        r.area, exact, rel
    );
    assert!(rel < 0.005, "rel err {rel}");

    // Three sides: one collapses to a point, a flat triangle.
    let tri = vec![
        line([0.0, 0.0, 0.0], [30.0, 0.0, 0.0]),
        line([30.0, 0.0, 0.0], [0.0, 20.0, 0.0]),
        line([0.0, 20.0, 0.0], [0.0, 0.0, 0.0]),
    ];
    let r = Shape::coons(&tri, 0.01).unwrap();
    assert!(
        (r.area - 300.0).abs() / 300.0 < 0.005,
        "triangle {}",
        r.area
    );
}

// ------------------------------------------------------------------ patch

#[test]
fn patch_passes_within_005_mm_of_an_interior_curve() {
    let (a, b, c, d) = (
        [0.0, 0.0, 0.0],
        [40.0, 0.0, 0.0],
        [40.0, 40.0, 0.0],
        [0.0, 40.0, 0.0],
    );
    let boundary: Vec<FillEdge> = [line(a, b), line(b, c), line(c, d), line(d, a)]
        .into_iter()
        .map(|e| FillEdge {
            edge: e.sub_shape(TopoKind::Edge, 0).unwrap(),
            face: None,
            continuity: Continuity::Contact,
        })
        .collect();
    let pts = vec![[8.0, 20.0, 0.0], [20.0, 20.0, 5.0], [32.0, 20.0, 0.0]];
    let guide = Shape::curves(&[Curve3::Spline {
        points: pts,
        closed: false,
    }])
    .unwrap();
    let res = Shape::fill(&boundary, std::slice::from_ref(&guide)).unwrap();
    let mut worst: f64 = 0.0;
    for s in guide.edge_samples(0.01).unwrap() {
        for p in s {
            worst = worst.max(res.shape.distance_to_point(p).unwrap().distance);
        }
    }
    println!(
        "patch: interior curve max distance {worst:.5} mm (plate G0 error {:.5})",
        res.g0
    );
    assert!(worst <= 0.05, "{worst}");
    // A point constraint too.
    let res = Shape::fill_through(&boundary, &[], &[[20.0, 10.0, 3.0]]).unwrap();
    let d = res
        .shape
        .distance_to_point([20.0, 10.0, 3.0])
        .unwrap()
        .distance;
    println!("patch: point constraint distance {d:.5} mm");
    assert!(d <= 0.05, "{d}");
}

// ------------------------------------------------------------------ match

fn plane_a() -> Shape {
    rect(
        [0.0; 3],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0],
        [40.0, 30.0],
    )
}

#[test]
fn match_g1_two_planes_at_30_degrees() {
    let a = plane_a();
    let (s, c) = (30f64.to_radians().sin(), 30f64.to_radians().cos());
    // Leaves A's edge x = 40 rising at 30°.
    let m = rect(
        [40.0, 0.0, 0.0],
        [-s, 0.0, c],
        [c, 0.0, s],
        [0.0, 0.0],
        [30.0, 30.0],
    );
    let seam = [40.0, 15.0, 0.0];
    let before = seam_continuity(&a, &m, 1e-4, 24).unwrap();
    println!("match G1 before: angle {:.4}°", before.max_angle_deg);
    assert!((before.max_angle_deg - 30.0).abs() < 0.01);

    let out = m
        .match_to(
            &edge_near(&m, seam),
            &edge_near(&a, seam),
            &a,
            Continuity::Tangent,
            0,
        )
        .unwrap();
    let r = seam_continuity(&a, &out.face, 1e-4, 48).unwrap();
    let ind = independent_angle(&a, &out.face, [40.0, 0.0, 0.0], [40.0, 30.0, 0.0], 60);
    println!(
        "match G1 after: report angle {:.5}°, independent {:.5}°, gap {:.2e} mm, moved {:.2e} mm",
        r.max_angle_deg, ind, r.max_gap, out.moved
    );
    assert!(r.max_angle_deg < 0.1, "{}", r.max_angle_deg);
    assert!(ind < 0.1, "{ind}");
    assert!(
        (r.max_angle_deg - ind).abs() < 0.02,
        "report {} vs independent {ind}",
        r.max_angle_deg
    );
    assert!(r.meets(Continuity::Tangent, 1e-3, 0.1, 0.05));
    // The far edge stays where it was.
    let far = lerp(
        [40.0 + 30.0 * c, 0.0, 30.0 * s],
        [40.0 + 30.0 * c, 30.0, 30.0 * s],
        0.5,
    );
    assert!(out.face.distance_to_point(far).unwrap().distance < 1e-3);
}

/// A quarter cylinder, axis Y, radius 20, from +X (θ = 0) up to +Z.
fn quarter_cylinder() -> Shape {
    let arc = Shape::curves(&[Curve3::Arc3(
        [20.0, 0.0, 0.0],
        [
            20.0 * 45f64.to_radians().cos(),
            0.0,
            20.0 * 45f64.to_radians().sin(),
        ],
        [0.0, 0.0, 20.0],
    )])
    .unwrap();
    arc.extrude([0.0, 30.0, 0.0]).unwrap().shape
}

fn quad(p: [Vec3; 4]) -> Shape {
    let w = Shape::polyline(&p, true).unwrap();
    Shape::faces_from_wires(&w).unwrap()
}

#[test]
fn match_g2_plane_to_cylinder() {
    let cyl = quarter_cylinder();
    let cyl_face = cyl.face(0).unwrap();
    // A flat panel hanging below, 2 mm out and 1 mm up from the cylinder's
    // edge at θ = 0, leaning out.
    let panel = quad([
        [22.0, 0.0, 1.0],
        [22.0, 30.0, 1.0],
        [24.0, 30.0, -29.0],
        [24.0, 0.0, -29.0],
    ]);
    let out = panel
        .match_to(
            &edge_near(&panel, [22.0, 15.0, 1.0]),
            &edge_near(&cyl, [20.0, 15.0, 0.0]),
            &cyl_face,
            Continuity::Curvature,
            0,
        )
        .unwrap();
    let r = seam_continuity(&cyl_face, &out.face, 1e-4, 48).unwrap();
    let ind = independent_angle(
        &cyl_face,
        &out.face,
        [20.0, 0.0, 0.0],
        [20.0, 30.0, 0.0],
        60,
    );
    println!(
        "match G2 after: angle {:.5}° (independent {:.5}°), curvature ratio {:.4}..{:.4} (dev {:.3} %), k {:?}, moved {:.3} mm",
        r.max_angle_deg,
        ind,
        r.curvature_ratio_min,
        r.curvature_ratio_max,
        100.0 * r.curvature_deviation,
        r.worst_k,
        out.moved
    );
    assert!(r.max_angle_deg < 0.1);
    assert!((r.max_angle_deg - ind).abs() < 0.02);
    assert!(r.curvature_deviation <= 0.05, "{}", r.curvature_deviation);
    // The cylinder's curvature across that edge is 1/20.
    assert!((r.worst_k[0].abs() - 0.05).abs() < 1e-3, "{:?}", r.worst_k);

    // G1 only: the panel is tangent but flat across the seam, so G2 fails
    // and the report says by how much.
    let g1 = panel
        .match_to(
            &edge_near(&panel, [22.0, 15.0, 1.0]),
            &edge_near(&cyl, [20.0, 15.0, 0.0]),
            &cyl_face,
            Continuity::Tangent,
            0,
        )
        .unwrap();
    let r1 = seam_continuity(&cyl_face, &g1.face, 1e-4, 48).unwrap();
    println!(
        "match G1 to cylinder: angle {:.5}°, curvature dev {:.1} %",
        r1.max_angle_deg,
        100.0 * r1.curvature_deviation
    );
    assert!(r1.meets(Continuity::Tangent, 1e-3, 0.1, 0.05));
    assert!(!r1.meets(Continuity::Curvature, 1e-3, 0.1, 0.05));
}

#[test]
fn match_refuses_a_trimmed_surface() {
    let a = plane_a();
    // A curved, trimmed surface: a cylinder strip with a notch cut out of its side.
    let cyl = quarter_cylinder();
    let notch = Shape::cuboid([5.0, 10.0, 5.0], [30.0, 10.0, 30.0]).unwrap();
    let trimmed = cyl.cut(&[notch]).unwrap().shape;
    let f = trimmed.face(0).unwrap();
    let err = f
        .match_to(
            &edge_near(&f, [20.0, 15.0, 0.0]),
            &edge_near(&a, [40.0, 15.0, 0.0]),
            &a,
            Continuity::Curvature,
            0,
        )
        .unwrap_err()
        .to_string();
    println!("refusal: {err}");
    assert!(err.contains("trimmed"), "{err}");
}

// ------------------------------------------------------------------ blend

#[test]
fn blend_g1_and_g2_between_two_surfaces() {
    let a = plane_a();
    // A second surface: the quarter cylinder lifted 25 mm and moved out.
    let cyl = quarter_cylinder().translated([60.0, 0.0, 25.0]).unwrap();
    let cf = cyl.face(0).unwrap();
    let ea = edge_near(&a, [40.0, 15.0, 0.0]);
    let eb = edge_near(&cyl, [80.0, 15.0, 25.0]);
    for (c, name) in [(Continuity::Tangent, "G1"), (Continuity::Curvature, "G2")] {
        let bl = Shape::blend_surface(&ea, &a, &eb, &cf, c, [1.0, 1.0], 0).unwrap();
        let ra = seam_continuity(&a, &bl, 1e-4, 48).unwrap();
        let rb = seam_continuity(&cf, &bl, 1e-4, 48).unwrap();
        println!(
            "blend {name}: side A angle {:.5}° curv dev {:.3} % | side B angle {:.5}° curv dev {:.3} % k {:?}",
            ra.max_angle_deg,
            100.0 * ra.curvature_deviation,
            rb.max_angle_deg,
            100.0 * rb.curvature_deviation,
            rb.worst_k
        );
        assert!(ra.meets(c, 1e-3, 0.1, 0.05), "{ra:?}");
        assert!(rb.meets(c, 1e-3, 0.1, 0.05), "{rb:?}");
    }
}

// ------------------------------------------------------------------ fair

#[test]
fn fair_reduces_a_bump_within_the_budget() {
    let n = 41;
    let mut pts = Vec::new();
    for i in 0..n {
        for j in 0..n {
            let (x, y) = (i as f64, j as f64);
            let r2 = (x - 20.0).powi(2) + (y - 20.0).powi(2);
            pts.push([x, y, 0.6 * (-r2 / 9.0).exp()]);
        }
    }
    let face = Shape::grid_surface(&pts, n as u32, n as u32).unwrap();
    let f = face.fair(0.1, 1).unwrap();
    println!(
        "fair: peak curvature {:.5} -> {:.5} 1/mm ({:.1} % lower), deviation max {:.4} mm avg {:.4} mm (bound {:.4}), {} steps",
        f.peak_before,
        f.peak_after,
        100.0 * f.peak_reduction(),
        f.max_deviation,
        f.avg_deviation,
        f.bound,
        f.iterations
    );
    assert!(f.max_deviation <= 0.1 + 1e-9);
    assert!(f.bound <= 0.1 + 1e-9);
    assert!(f.peak_reduction() >= 0.30, "{}", f.peak_reduction());
    // Independent check of the deviation: points of the new surface against the old face.
    let mut worst: f64 = 0.0;
    for i in 0..=10 {
        for j in 0..=10 {
            let p = [4.0 * i as f64, 4.0 * j as f64, 1.0];
            let q = f.face.nearest_with_normal(p).unwrap().unwrap().point;
            worst = worst.max(face.distance_to_point(q).unwrap().distance);
        }
    }
    assert!(worst <= 0.1 + 1e-6, "{worst}");
}

// ------------------------------------------------------------------ stitch, offset, thicken

#[test]
fn stitch_six_faces_two_hundredths_apart_closes() {
    let o = 0.02;
    let faces = vec![
        rect(
            [0.0, 0.0, -o],
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            [0.0, 0.0, 10.0 + o],
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            [0.0, -o, 0.0],
            [0.0, 1.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            [0.0, 10.0 + o, 0.0],
            [0.0, 1.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            [-o, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
        rect(
            [10.0 + o, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0],
            [10.0, 10.0],
        ),
    ];
    let before: usize = faces.iter().map(|f| f.free_edges().unwrap().len()).sum();
    // The z faces span y in -10..0 (frame y = z × x); bring them over the box.
    let faces: Vec<Shape> = faces
        .into_iter()
        .map(|f| {
            let b = f.bounding_box().unwrap().unwrap();
            let shift = [
                if b.min[0] < -0.5 { 10.0 } else { 0.0 },
                if b.min[1] < -0.5 { 10.0 } else { 0.0 },
                if b.min[2] < -0.5 { 10.0 } else { 0.0 },
            ];
            f.translated(shift).unwrap()
        })
        .collect();
    let bb = Shape::compound(&faces)
        .unwrap()
        .bounding_box()
        .unwrap()
        .unwrap();
    assert!(
        bb.min.iter().all(|&m| m > -0.03) && bb.max.iter().all(|&m| m < 10.03),
        "{bb:?}"
    );
    let tight = Shape::knit(&faces, 0.01, false).unwrap();
    let k = Shape::knit(&faces, 0.05, true).unwrap();
    println!(
        "stitch: free edges before {before}, after {} (tol 0.05) / {} (tol 0.01), closed {}, solid {}",
        k.free_edges.len(),
        tight.free_edges.len(),
        k.closed,
        k.solid
    );
    assert_eq!(before, 24);
    assert!(k.closed && k.free_edges.is_empty() && k.solid);
    assert!(!tight.closed, "0.01 mm must not close 0.02 mm gaps");
}

#[test]
fn offset_then_thicken_matches_the_analytic_box() {
    let f = rect(
        [0.0; 3],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0],
        [60.0, 40.0],
    );
    let off = f.offset_surface(3.0).unwrap().shape;
    let solid = off.thicken(2.0).unwrap().shape;
    let m = solid.mass_properties().unwrap();
    let (a, b, c) = (60.0, 40.0, 2.0);
    let v = a * b * c;
    let ixx = v * (b * b + c * c) / 12.0;
    let iyy = v * (a * a + c * c) / 12.0;
    let izz = v * (a * a + b * b) / 12.0;
    println!(
        "offset+thicken: volume {:.3} (analytic {v}), centroid {:?}, Ixx {:.1}/{ixx:.1} Iyy {:.1}/{iyy:.1} Izz {:.1}/{izz:.1}",
        m.volume, m.center_of_mass, m.inertia[0], m.inertia[4], m.inertia[8]
    );
    let rel = |x: f64, y: f64| (x - y).abs() / y;
    assert!(rel(m.volume, v) < 0.01);
    assert!((m.center_of_mass[2] - 4.0).abs() < 0.04);
    assert!(
        rel(m.inertia[0], ixx) < 0.01
            && rel(m.inertia[4], iyy) < 0.01
            && rel(m.inertia[8], izz) < 0.01
    );
}

// ------------------------------------------------------------------ ruled, untrim, reverse

#[test]
fn ruled_between_two_curves_has_straight_rulings() {
    let c1 = Shape::path_wire(&[Curve3::Arc3(
        [0.0, 0.0, 0.0],
        [10.0, 0.0, 4.0],
        [20.0, 0.0, 0.0],
    )])
    .unwrap();
    let c2 = Shape::path_wire(&[Curve3::Line([0.0, 25.0, 6.0], [20.0, 25.0, 6.0])]).unwrap();
    let r = Shape::loft(&[c1.clone(), c2.clone()], false, true)
        .unwrap()
        .shape;
    // The arc: centre (10, 0, -10.5), R 14.5, parameter = angle. A ruling
    // joins the arc and the line at the same fraction of their parameters;
    // every point along it is on the surface.
    let (cx, cz, rr) = (10.0, -10.5, 14.5f64);
    let (a0, a1) = (10.5f64.atan2(-10.0), 10.5f64.atan2(10.0));
    let mut worst: f64 = 0.0;
    for i in 0..=20 {
        let t = i as f64 / 20.0;
        let a = a0 + (a1 - a0) * t;
        let p = [cx + rr * a.cos(), 0.0, cz + rr * a.sin()];
        let q = [20.0 * t, 25.0, 6.0];
        for k in 1..4 {
            worst = worst.max(
                r.distance_to_point(lerp(p, q, k as f64 / 4.0))
                    .unwrap()
                    .distance,
            );
        }
    }
    println!("ruled: worst distance of ruling midpoints {worst:.2e} mm");
    assert!(worst < 0.05, "{worst}");
}

#[test]
fn untrim_and_reverse() {
    let f = Profile::new(Frame::with_x([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]))
        .with_rect([0.0, 0.0], [40.0, 30.0])
        .with_circle([20.0, 15.0], 5.0)
        .face()
        .unwrap();
    let full = 40.0 * 30.0;
    assert!((f.area().unwrap() - (full - std::f64::consts::PI * 25.0)).abs() < 1e-6);
    let u = f.untrim(false).unwrap();
    assert!(
        (u.area().unwrap() - full).abs() < 1e-6,
        "{}",
        u.area().unwrap()
    );
    let n0 = f.inner_point().unwrap().unwrap().normal;
    let rv = f.reverse_faces(&[0]).unwrap();
    let n1 = rv.inner_point().unwrap().unwrap().normal;
    assert!(dot(n0, n1) < -0.999);
    // Natural bounds of a trimmed B-spline: the whole grid surface comes back.
    let mut pts = Vec::new();
    for i in 0..5 {
        for j in 0..5 {
            pts.push([10.0 * i as f64, 10.0 * j as f64, 0.0]);
        }
    }
    let g = Shape::grid_surface(&pts, 5, 5).unwrap();
    let hole = Shape::cuboid([30.0, 30.0, -1.0], [20.0, 20.0, 2.0]).unwrap();
    let cut = g.cut(&[hole]).unwrap().shape;
    let cf = cut.face(0).unwrap();
    assert!(
        (cf.area().unwrap() - 1500.0).abs() < 1e-3,
        "{}",
        cf.area().unwrap()
    );
    let back = cf.untrim(true).unwrap();
    assert!(
        (back.area().unwrap() - 1600.0).abs() < 1e-3,
        "{}",
        back.area().unwrap()
    );
}

/// A seam whose normal turns and whose cross curvature changes along it:
/// the edge x = 40 of a twisted Coons patch (a hyperbolic paraboloid). The
/// residuals are small but not zero, and the report and an independent
/// evaluation of the normals agree.
#[test]
fn match_onto_a_twisted_patch_reports_nonzero_residuals_that_agree() {
    let (a, b, c, d) = (
        [0.0, 0.0, 0.0],
        [40.0, 0.0, 0.0],
        [40.0, 30.0, 10.0],
        [0.0, 30.0, 0.0],
    );
    let twisted = Shape::coons(&[line(a, b), line(b, c), line(c, d), line(d, a)], 0.01)
        .unwrap()
        .face
        .unwrap();
    // A flat panel 2 mm off that edge, leaning the other way.
    let panel = quad([
        [42.0, 0.0, 1.0],
        [42.0, 30.0, 11.0],
        [70.0, 30.0, 4.0],
        [70.0, 0.0, -6.0],
    ]);
    for (cont, name) in [(Continuity::Tangent, "G1"), (Continuity::Curvature, "G2")] {
        let out = panel
            .match_to(
                &edge_near(&panel, [42.0, 15.0, 6.0]),
                &edge_near(&twisted, [40.0, 15.0, 5.0]),
                &twisted,
                cont,
                0,
            )
            .unwrap();
        let r = seam_continuity(&twisted, &out.face, 1e-4, 64).unwrap();
        let ind = independent_angle(&twisted, &out.face, b, c, 80);
        println!(
            "twisted {name}: report angle {:.6}° independent {:.6}°, curvature ratio {:.5}..{:.5} (dev {:.4} %), k {:?}, gap {:.1e}",
            r.max_angle_deg,
            ind,
            r.curvature_ratio_min,
            r.curvature_ratio_max,
            100.0 * r.curvature_deviation,
            r.worst_k,
            r.max_gap
        );
        assert!(r.meets(cont, 1e-3, 0.1, 0.05), "{r:?}");
        assert!(
            (r.max_angle_deg - ind).abs() < 0.01,
            "report {} vs independent {ind}",
            r.max_angle_deg
        );
    }
}
