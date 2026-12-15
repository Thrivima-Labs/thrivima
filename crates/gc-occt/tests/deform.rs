//! Free-form deform kernel: refit a face with held borders, warp a body.

use gc_occt::deform::{Falloff, Field, RadialSource};
use gc_occt::{Shape, SurfaceType};
use std::f64::consts::PI;

fn top_of(s: &Shape) -> u32 {
    let faces = s.faces().unwrap();
    faces
        .iter()
        .position(|d| d.surface == SurfaceType::Plane && d.centroid[2] > 9.999)
        .unwrap() as u32
}

/// A bump of `h` along the normal, zero with zero slope at every side.
fn bump(s: f64, t: f64, h: f64) -> f64 {
    h * (PI * s).sin().powi(2) * (PI * t).sin().powi(2)
}

#[test]
fn face_uv_sees_a_box_face_and_its_neighbours() {
    let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
    let uv = b.face_uv(top_of(&b), 5, 5).unwrap();
    assert!(uv.not_rectangular.is_none(), "{:?}", uv.not_rectangular);
    assert!(!uv.closed_u && !uv.closed_v);
    assert_eq!(uv.points.len(), 25);
    for side in uv.sides {
        assert!(side.neighbor.is_some());
        assert!((side.crease_deg.unwrap() - 90.0).abs() < 1e-6, "{side:?}");
    }
    assert!(uv.normals.iter().all(|n| (n[2] - 1.0).abs() < 1e-9));
    // A face with a hole is refused, saying why.
    let holed = b
        .boolean(
            gc_occt::BooleanOp::Cut,
            &[Shape::cylinder(2.0, 30.0, None)
                .unwrap()
                .translated([10.0, 10.0, -5.0])
                .unwrap()],
            &Default::default(),
        )
        .unwrap()
        .shape;
    let why = holed.face_uv(top_of(&holed), 3, 3).unwrap().not_rectangular;
    assert!(why.unwrap().contains("inner loop"));
}

#[test]
fn a_bump_keeps_its_borders_tangent_and_its_neighbours() {
    let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
    let top = top_of(&b);
    let n = 25u32;
    let uv = b.face_uv(top, n, n).unwrap();
    let targets: Vec<[f64; 3]> = (0..n * n)
        .map(|q| {
            let (i, j) = (q % n, q / n);
            let (s, t) = (i as f64 / (n - 1) as f64, j as f64 / (n - 1) as f64);
            let p = uv.points[q as usize];
            [p[0], p[1], p[2] + bump(s, t, 5.0)]
        })
        .collect();
    let before = b.faces().unwrap();
    let r = b
        .refit_face(top, (n, n), &targets, [Some(1); 4], (49, 49))
        .unwrap();
    let s = &r.result.shape;
    assert!(s.is_valid().unwrap());
    // ∫∫ 5 sin²(πs) sin²(πt) dA = 5 · A / 4.
    let dv = s.volume().unwrap() - 4000.0;
    assert!((dv - 500.0).abs() < 1.0, "volume delta {dv}");
    for g in r.side_gap_deg {
        assert!(g.unwrap() < 0.5, "{:?}", r.side_gap_deg);
    }
    // Every other face is where it was.
    let after = s.faces().unwrap();
    assert_eq!(after.len(), before.len());
    for (i, (a, b)) in before.iter().zip(&after).enumerate() {
        if i as u32 == top {
            assert_eq!(b.surface, SurfaceType::BSpline);
            continue;
        }
        assert_eq!(a.surface, b.surface);
        assert!((a.area - b.area).abs() < 1e-9 && a.centroid == b.centroid);
    }
    // The fit passes through the check grid's even points (the samples).
    let mid = r.check[24 * 49 + 24];
    assert!((mid[2] - 15.0).abs() < 1e-6, "{mid:?}");
}

#[test]
fn g0_borders_kink_and_g2_keeps_curvature() {
    let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
    let top = top_of(&b);
    let n = 17u32;
    let uv = b.face_uv(top, n, n).unwrap();
    // A pyramid-ish push: linear from the border, so the slope at the side is not 0.
    let targets: Vec<[f64; 3]> = (0..n * n)
        .map(|q| {
            let (i, j) = (q % n, q / n);
            let (s, t) = (i as f64 / (n - 1) as f64, j as f64 / (n - 1) as f64);
            let p = uv.points[q as usize];
            [p[0], p[1], p[2] + 4.0 * (PI * s).sin() * (PI * t).sin()]
        })
        .collect();
    let g0 = b
        .refit_face(top, (n, n), &targets, [Some(0); 4], (0, 0))
        .unwrap();
    assert!(
        g0.side_gap_deg.iter().all(|g| g.unwrap() > 10.0),
        "{:?}",
        g0.side_gap_deg
    );
    let g2 = b
        .refit_face(top, (n, n), &targets, [Some(2); 4], (0, 0))
        .unwrap();
    assert!(
        g2.side_gap_deg.iter().all(|g| g.unwrap() < 1e-6),
        "{:?}",
        g2.side_gap_deg
    );
    assert!(
        g2.side_curvature_gap.iter().all(|g| g.unwrap() < 1e-6),
        "{:?}",
        g2.side_curvature_gap
    );
    assert!(g2.result.shape.is_valid().unwrap());
}

#[test]
fn lattice_warp_of_a_cylinder_has_the_expected_volume() {
    // r = 20, h = 60; the radius scales by a quadratic Bernstein blend in z.
    let c = Shape::cylinder(20.0, 60.0, None).unwrap();
    let (lo, hi) = ([-20.0, -20.0, 0.0], [20.0, 20.0, 60.0]);
    let size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    let scale = [1.0, 0.6, 1.3]; // per z layer
    let mut moves = Vec::new();
    for i in 0..2 {
        for j in 0..2 {
            for (k, sc) in scale.iter().enumerate() {
                let _ = k;
                let x = lo[0] + size[0] * i as f64;
                let y = lo[1] + size[1] * j as f64;
                moves.push([x * (sc - 1.0), y * (sc - 1.0), 0.0]);
            }
        }
    }
    let field = Field::Lattice {
        origin: lo,
        size,
        dims: [2, 2, 3],
        moves,
    };
    let r = c.warp(&field, 0.05).unwrap();
    let s = &r.result.shape;
    assert!(s.is_valid().unwrap());
    assert!(r.refit_ok, "max dev {}", r.max_deviation);
    assert_eq!(r.faces_changed, 3);
    // λ(z) = (1-t)² + 2t(1-t)·0.6 + t²·1.3 with t = z/60; V = ∫ π r² λ² dz.
    let steps = 20000;
    let mut v = 0.0;
    for q in 0..steps {
        let t = (q as f64 + 0.5) / steps as f64;
        let l = (1.0 - t).powi(2) + 2.0 * t * (1.0 - t) * 0.6 + t * t * 1.3;
        v += PI * 400.0 * l * l * 60.0 / steps as f64;
    }
    let got = s.volume().unwrap();
    assert!((got - v).abs() / v < 1e-3, "volume {got} vs {v}");
}

#[test]
fn radial_warp_moves_only_what_it_reaches() {
    let b = Shape::cuboid([0.0; 3], [40.0, 40.0, 10.0]).unwrap();
    let field = Field::Radial {
        sources: vec![RadialSource {
            center: [20.0, 20.0, 10.0],
            displacement: [0.0, 0.0, 3.0],
            radius: 8.0,
        }],
        falloff: Falloff::Cosine,
    };
    let r = b.warp(&field, 0.05).unwrap();
    assert!(r.result.shape.is_valid().unwrap());
    assert_eq!(r.faces_changed, 1, "only the top is in reach");
    assert!(r.result.shape.volume().unwrap() > 16000.0);
}
