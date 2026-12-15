//! Curvature combs: exact values on known shapes, and the step a comb shows
//! across a tangent-only (G1) seam but not across a curvature-continuous one.

use gc_occt::analysis::CombOf;
use gc_occt::{Frame, Profile, Segment, Shape, SurfaceType};

#[test]
fn edge_and_face_combs_have_the_exact_curvature() {
    let cyl = Shape::cylinder(5.0, 10.0, None).unwrap();
    let circle = cyl
        .edges()
        .unwrap()
        .into_iter()
        .find(|e| e.circle.is_some())
        .unwrap()
        .index;
    let combs = cyl.curvature_comb(CombOf::Edge(circle), 33).unwrap();
    assert_eq!(combs.len(), 1);
    let c = &combs[0];
    assert_eq!(c.points.len(), 33);
    for (k, (p, d)) in c.k.iter().zip(c.points.iter().zip(&c.dirs)) {
        assert!((k - 0.2).abs() < 1e-9, "circle R5: k {k}");
        // Away from the axis (the centre of curvature).
        let r = [p[0], p[1]];
        assert!(
            r[0] * d[0] + r[1] * d[1] > 0.99 * 5.0,
            "tooth toward the centre: {d:?} at {p:?}"
        );
    }
    let sphere = Shape::sphere([0.0; 3], 20.0).unwrap();
    let face = sphere.faces().unwrap()[0].index;
    let combs = sphere
        .curvature_comb(CombOf::Face { face, curves: 3 }, 25)
        .unwrap();
    assert!(combs.len() >= 6, "3 iso-curves each way: {}", combs.len());
    for c in &combs {
        for (k, (p, d)) in c.k.iter().zip(c.points.iter().zip(&c.dirs)) {
            assert!(
                (k - 0.05).abs() < 1e-6,
                "sphere R20 is convex 1/20 everywhere: {k}"
            );
            let dot = (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / 20.0;
            assert!(dot > 0.999, "outward normal");
        }
    }
}

/// The seam_zebra example's slabs: a plane then a curve leaving it.
fn slab(curve: Segment, end: [f64; 2]) -> Shape {
    let frame = Frame {
        origin: [0.0; 3],
        z: [0.0, -1.0, 0.0],
        x: [1.0, 0.0, 0.0],
    };
    let segs = vec![
        Segment::Line {
            from: [-30.0, -6.0],
            to: [-30.0, 0.0],
        },
        Segment::Line {
            from: [-30.0, 0.0],
            to: [0.0, 0.0],
        },
        curve,
        Segment::Line {
            from: end,
            to: [end[0], -6.0],
        },
        Segment::Line {
            from: [end[0], -6.0],
            to: [-30.0, -6.0],
        },
    ];
    Profile::new(frame)
        .with_loop(segs)
        .face()
        .unwrap()
        .extrude([0.0, -40.0, 0.0])
        .unwrap()
        .shape
}

/// The curvature, across the seam at x = 0, of the curved top face: its comb
/// value at the comb point nearest the seam, along the curve that crosses it.
fn curvature_at_seam(s: &Shape) -> f64 {
    let face = s
        .faces()
        .unwrap()
        .into_iter()
        .find(|f| !matches!(f.surface, SurfaceType::Plane))
        .unwrap()
        .index;
    let combs = s
        .curvature_comb(CombOf::Face { face, curves: 1 }, 201)
        .unwrap();
    let mut best = (f64::INFINITY, 0.0);
    for c in &combs {
        // The iso-curve that runs across the seam changes x along it.
        let span = c
            .points
            .iter()
            .map(|p| p[0])
            .fold(f64::NEG_INFINITY, f64::max)
            - c.points.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
        if span < 1.0 {
            continue;
        }
        for (p, k) in c.points.iter().zip(&c.k) {
            if p[0].abs() < best.0 {
                best = (p[0].abs(), *k);
            }
        }
    }
    assert!(best.0 < 1e-6, "no comb point on the seam");
    best.1
}

#[test]
fn comb_steps_at_a_g1_seam_and_flows_through_a_g2_one() {
    let g2 = slab(
        Segment::BSpline {
            degree: 3,
            poles: vec![[0.0, 0.0], [8.0, 0.0], [16.0, 0.0], [30.0, 12.0]],
            knots: vec![0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0],
            u0: 0.0,
            u1: 1.0,
        },
        [30.0, 12.0],
    );
    let a = 60f64.to_radians();
    let end = [25.0 * a.sin(), 25.0 - 25.0 * a.cos()];
    let g1 = slab(
        Segment::ArcCenter {
            center: [0.0, 25.0],
            start: [0.0, 0.0],
            end,
            ccw: true,
        },
        end,
    );
    // The plane's comb is flat (k = 0); the curved face's starts at the seam with:
    let k2 = curvature_at_seam(&g2);
    let k1 = curvature_at_seam(&g1);
    assert!(
        k2.abs() < 1e-9,
        "G2: the comb must leave the seam at zero, as the plane's: {k2}"
    );
    assert!(
        (k1 + 0.04).abs() < 1e-9,
        "G1: a step to the arc's 1/25 (concave): {k1}"
    );
}
