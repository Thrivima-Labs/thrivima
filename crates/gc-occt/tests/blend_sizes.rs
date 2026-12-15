//! Chamfers sized by two distances or a distance and an angle, and fillets
//! whose radius varies along the edge, checked against exact volumes.

use gc_occt::{ChamferSize, Shape};
use std::f64::consts::PI;

fn cube10() -> Shape {
    Shape::cuboid([0.0; 3], [10.0; 3]).unwrap()
}

fn assert_near(actual: f64, expected: f64, tol: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= tol,
        "{what}: expected {expected}, got {actual}"
    );
}

/// Area of the face that `face` of the input became.
fn area_after(input: &Shape, res: &gc_occt::OpResult, face: u32) -> f64 {
    let _ = input;
    let img = res.history.face(0, face).unwrap().modified[0];
    res.shape.faces().unwrap()[img as usize].area
}

#[test]
fn two_distance_chamfer_puts_the_first_distance_on_the_first_side() {
    let b = cube10();
    let (d1, d2) = (1.0, 3.0);
    let sides = b.faces_of_edge(0).unwrap();
    let (lo, hi) = (*sides.iter().min().unwrap(), *sides.iter().max().unwrap());
    let want = 1000.0 - d1 * d2 / 2.0 * 10.0;

    let r = b
        .chamfer_sized(&[0], &[None], d1, ChamferSize::TwoDistances(d2), false)
        .unwrap();
    assert!(r.shape.is_valid().unwrap());
    assert_near(r.shape.volume().unwrap(), want, 1e-6, "volume");
    // By default the lower-indexed face takes d1.
    assert_near(
        area_after(&b, &r, lo),
        100.0 - d1 * 10.0,
        1e-6,
        "first side",
    );
    assert_near(
        area_after(&b, &r, hi),
        100.0 - d2 * 10.0,
        1e-6,
        "second side",
    );

    // flip swaps the sides, and so does naming the other face as the first side.
    for res in [
        b.chamfer_sized(&[0], &[None], d1, ChamferSize::TwoDistances(d2), true)
            .unwrap(),
        b.chamfer_sized(&[0], &[Some(hi)], d1, ChamferSize::TwoDistances(d2), false)
            .unwrap(),
    ] {
        assert_near(res.shape.volume().unwrap(), want, 1e-6, "volume");
        assert_near(area_after(&b, &res, lo), 100.0 - d2 * 10.0, 1e-6, "swapped");
        assert_near(area_after(&b, &res, hi), 100.0 - d1 * 10.0, 1e-6, "swapped");
    }
    // The chamfer face is a d1 × d2 right triangle's hypotenuse, 10 long.
    let faces = r.shape.faces().unwrap();
    let hyp = (d1 * d1 + d2 * d2).sqrt() * 10.0;
    assert!(
        faces.iter().any(|f| (f.area - hyp).abs() < 1e-6),
        "no chamfer face of area {hyp}"
    );
}

#[test]
fn distance_angle_chamfer_measures_the_angle_from_the_first_side() {
    let b = cube10();
    let d = 2.0;
    let sides = b.faces_of_edge(0).unwrap();
    let lo = *sides.iter().min().unwrap();
    let hi = *sides.iter().max().unwrap();
    for deg in [30.0_f64, 45.0, 60.0] {
        let a = deg.to_radians();
        let r = b
            .chamfer_sized(&[0], &[None], d, ChamferSize::DistanceAngle(a), false)
            .unwrap();
        assert!(r.shape.is_valid().unwrap());
        // The leg on the other side is d·tan(angle).
        let other = d * a.tan();
        assert_near(
            r.shape.volume().unwrap(),
            1000.0 - d * other / 2.0 * 10.0,
            1e-6,
            &format!("{deg}° volume"),
        );
        assert_near(area_after(&b, &r, lo), 100.0 - d * 10.0, 1e-6, "first side");
        assert_near(
            area_after(&b, &r, hi),
            100.0 - other * 10.0,
            1e-6,
            "other side",
        );
    }
}

#[test]
fn chamfer_sizes_are_checked() {
    let b = cube10();
    assert!(b
        .chamfer_sized(
            &[0],
            &[None],
            1.0,
            ChamferSize::DistanceAngle(PI / 2.0),
            false
        )
        .is_err());
    assert!(b
        .chamfer_sized(&[0], &[None], 1.0, ChamferSize::TwoDistances(0.0), false)
        .is_err());
    // Larger than the faces allow: an error, not a crash.
    assert!(b
        .chamfer_sized(&[0], &[None], 1.0, ChamferSize::TwoDistances(30.0), false)
        .is_err());
    // A chain of edges round the top: still one valid solid.
    let top: Vec<u32> = (0..12)
        .filter(|&e| {
            let d = &b.edges().unwrap()[e as usize];
            d.start[2] > 9.9 && d.end[2] > 9.9
        })
        .collect();
    assert_eq!(top.len(), 4);
    let r = b
        .chamfer_sized(&top, &[None; 4], 1.0, ChamferSize::TwoDistances(2.0), false)
        .unwrap();
    assert!(r.shape.is_valid().unwrap());
    assert!(r.shape.volume().unwrap() < 1000.0 - 4.0 * 8.0);
}

#[test]
fn variable_fillet_follows_its_radius_law() {
    let b = cube10();
    let corner = 1.0 - PI / 4.0;
    // Constant law: the same as a constant fillet.
    let c = b.fillet_law(&[0], &[(0.0, 2.0), (1.0, 2.0)]).unwrap();
    assert!(c.shape.is_valid().unwrap());
    assert_near(
        c.shape.volume().unwrap(),
        1000.0 - corner * 4.0 * 10.0,
        1e-3,
        "constant law",
    );
    // 1 mm at the start to 3 mm at the end.
    let v = b.fillet_law(&[0], &[(0.0, 1.0), (1.0, 3.0)]).unwrap();
    assert!(v.shape.is_valid().unwrap());
    let removed = 1000.0 - v.shape.volume().unwrap();
    // A linear law removes corner·∫r² = corner·L·(r1² + r1·r2 + r2²)/3.
    let linear = corner * 10.0 * (1.0 + 3.0 + 9.0) / 3.0;
    assert!(
        (removed - linear).abs() < 0.05 * linear,
        "removed {removed}, linear law {linear}"
    );
    // The start is one end of the edge, and the radius is small there.
    let e = &b.edges().unwrap()[0];
    let ends = b.fillet_law_ends(&[0]).unwrap();
    assert_eq!(ends.len(), 1);
    let (s, z) = ends[0];
    let d = |a: [f64; 3], b: [f64; 3]| {
        ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
    };
    assert!(
        (d(e.start, s) < 1e-9 && d(e.end, z) < 1e-9)
            || (d(e.end, s) < 1e-9 && d(e.start, z) < 1e-9),
        "{s:?} {z:?}"
    );
    // The radius is 1 at the start and 3 at the end: the blend's corners sit that far from them.
    let verts = v.shape.vertices().unwrap();
    for (end, r) in [(s, 1.0), (z, 3.0)] {
        assert!(
            verts
                .iter()
                .filter(|p| (d(**p, end) - r).abs() < 1e-6)
                .count()
                >= 2,
            "no blend corners {r} from {end:?}: {verts:?}"
        );
    }

    // A middle point: thicker in the middle than at either end.
    let m = b
        .fillet_law(&[0], &[(0.0, 1.0), (0.5, 3.0), (1.0, 1.0)])
        .unwrap();
    assert!(m.shape.is_valid().unwrap());
    let removed_mid = 1000.0 - m.shape.volume().unwrap();
    assert!(
        removed_mid > corner * 10.0 * 1.0 && removed_mid < corner * 10.0 * 9.0,
        "{removed_mid}"
    );
    // Bad laws are refused.
    assert!(b.fillet_law(&[0], &[(0.0, 1.0)]).is_err());
    assert!(b
        .fillet_law(&[0], &[(0.0, 1.0), (0.5, 2.0), (0.4, 2.0), (1.0, 1.0)])
        .is_err());
    assert!(b.fillet_law(&[0], &[(0.0, 1.0), (1.0, 0.0)]).is_err());
}
