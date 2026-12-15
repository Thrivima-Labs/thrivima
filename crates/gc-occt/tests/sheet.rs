//! R7-B: unfolding and wrapping sheet metal, checked against hand calculations.

use gc_occt::{BooleanOptions, Frame, Profile, Shape};
use std::f64::consts::PI;

const T: f64 = 2.0;
const R: f64 = 2.0;

fn face_near(s: &Shape, p: [f64; 3]) -> u32 {
    let d = |a: [f64; 3]| (0..3).map(|i| (a[i] - p[i]).powi(2)).sum::<f64>();
    s.faces()
        .unwrap()
        .iter()
        .min_by(|a, b| d(a.centroid).total_cmp(&d(b.centroid)))
        .unwrap()
        .index
}

/// A 40 × 20 plate (z 0..2) with a 90° up bend on its x = 40 edge, folded by
/// `sheet_wrap`, and a flange of flat length `plate` after it.
fn l_bracket(k: f64, plate: f64) -> Shape {
    let base = Shape::cuboid([0.0; 3], [40.0, 20.0, T]).unwrap();
    let rn = R + k * T;
    let ba = PI / 2.0 * rn;
    // The strip as it lies in the flat, on side A (z = 2).
    let strip = Profile::new(Frame::with_x(
        [40.0, 0.0, T],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
    ))
    .with_rect([0.0, 0.0], [ba, 20.0])
    .face()
    .unwrap();
    let start = Frame::with_x([40.0, 0.0, T], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
    let bend = strip.sheet_wrap(&start, &start, R, T, rn, true).unwrap();
    // After 90° up, the flange rises at x = 40 + r .. 40 + r + t from z = t + r.
    let flange = Shape::cuboid([40.0 + R, 0.0, T + R], [T, 20.0, plate]).unwrap();
    base.boolean(
        gc_occt::BooleanOp::Fuse,
        &[bend, flange],
        &BooleanOptions {
            fuzzy: Some(1e-6),
            parallel: false,
        },
    )
    .unwrap()
    .shape
}

#[test]
fn wrap_makes_an_exact_quarter_annulus() {
    let k = 0.44;
    let rn = R + k * T;
    let ba = PI / 2.0 * rn;
    let strip = Profile::new(Frame::with_x(
        [40.0, 0.0, T],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
    ))
    .with_rect([0.0, 0.0], [ba, 20.0])
    .face()
    .unwrap();
    let start = Frame::with_x([40.0, 0.0, T], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
    let bend = strip.sheet_wrap(&start, &start, R, T, rn, true).unwrap();
    let v = bend.volume().unwrap();
    let expect = PI / 4.0 * ((R + T).powi(2) - R * R) * 20.0;
    assert!((v - expect).abs() < 1e-6, "bend volume {v} vs {expect}");
    let bb = bend.bounding_box().unwrap().unwrap();
    assert!(
        (bb.min[0] - 40.0).abs() < 1e-6 && (bb.max[0] - (40.0 + R + T)).abs() < 1e-6,
        "{bb:?}"
    );
    assert!(
        (bb.min[2] - 0.0).abs() < 1e-6 && (bb.max[2] - (T + R)).abs() < 1e-6,
        "{bb:?}"
    );
}

#[test]
fn ninety_degree_bend_flat_length_matches_hand_calculation() {
    let k = 0.44;
    let plate = 11.0;
    let s = l_bracket(k, plate);
    let top = face_near(&s, [20.0, 10.0, T]);
    let u = s
        .sheet_unfold(
            top,
            &Frame::with_x([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
            T,
            k,
        )
        .unwrap();
    assert!(u.warnings.is_empty(), "{:?}", u.warnings);
    assert_eq!(u.bends.len(), 1);
    let b = &u.bends[0];
    assert!((b.angle - PI / 2.0).abs() < 1e-9 && (b.radius - R).abs() < 1e-9 && b.up);
    // Hand calculation: BA = θ (r + K t) = π/2 · (2 + 0.44·2) = 4.523893421…
    let ba = PI / 2.0 * (R + k * T);
    let (mut lo, mut hi) = (f64::MAX, f64::MIN);
    for e in &u.edges {
        for p in &e.points {
            lo = lo.min(p[0]);
            hi = hi.max(p[0]);
        }
    }
    let length = hi - lo;
    assert!(
        (length - (40.0 + ba + plate)).abs() < 1e-6,
        "flat length {length} vs {}",
        40.0 + ba + plate
    );
    // Bend lines: the bend region spans x = 40 .. 40 + BA.
    assert!(
        (b.start[0][0] - 40.0).abs() < 1e-6 && (b.end[0][0] - (40.0 + ba)).abs() < 1e-6,
        "{b:?}"
    );
    assert!((u.area - 20.0 * (40.0 + ba + plate)).abs() < 1e-6);
    assert!((u.faces_area - u.area).abs() < 1e-6, "no overlap");
}

#[test]
fn folded_volume_equals_flat_volume_at_k_one_half() {
    let s = l_bracket(0.5, 11.0);
    let top = face_near(&s, [20.0, 10.0, T]);
    let u = s
        .sheet_unfold(
            top,
            &Frame::with_x([0.0; 3], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
            T,
            0.5,
        )
        .unwrap();
    let vf = s.volume().unwrap();
    let vu = u.flat.volume().unwrap();
    assert!((vf - vu).abs() < 1e-6, "folded {vf} vs flat {vu}");
}
