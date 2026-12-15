//! Inertia tensors from the kernel's mass properties against closed forms.
//! The tensor is about the centre of mass, at unit density (mm⁵), with the
//! products negated (`Ixy = −∫xy dV`).

use gc_occt::{Frame, Shape};
use std::f64::consts::PI;

fn close(actual: f64, expected: f64, scale: f64, rel: f64, what: &str) {
    let err = (actual - expected).abs() / scale;
    assert!(
        err <= rel,
        "{what}: expected {expected}, got {actual} (rel err {err:e})"
    );
}

fn assert_tensor(actual: &[f64; 9], expected: &[f64; 9], rel: f64) {
    let scale = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    for k in 0..9 {
        close(
            actual[k],
            expected[k],
            scale,
            rel,
            &format!("I[{}][{}]", k / 3, k % 3),
        );
    }
}

#[test]
fn box_inertia_is_analytic() {
    // 10 × 20 × 30 mm box away from the origin: the tensor is about its centre.
    let (a, b, c) = (10.0, 20.0, 30.0);
    let m = Shape::cuboid([1.0, 2.0, 3.0], [a, b, c])
        .unwrap()
        .mass_properties()
        .unwrap();
    let v = a * b * c;
    assert!((m.volume - v).abs() < 1e-9 * v);
    let expected = [
        v * (b * b + c * c) / 12.0,
        0.0,
        0.0,
        0.0,
        v * (a * a + c * c) / 12.0,
        0.0,
        0.0,
        0.0,
        v * (a * a + b * b) / 12.0,
    ];
    assert_tensor(&m.inertia, &expected, 1e-9);
}

#[test]
fn cylinder_inertia_is_analytic() {
    let (r, h) = (3.0, 7.0);
    let m = Shape::cylinder(r, h, Some(&Frame::new([5.0, 5.0, -5.0], [0.0, 0.0, 1.0])))
        .unwrap()
        .mass_properties()
        .unwrap();
    let v = PI * r * r * h;
    let side = v * (3.0 * r * r + h * h) / 12.0;
    let expected = [side, 0.0, 0.0, 0.0, side, 0.0, 0.0, 0.0, v * r * r / 2.0];
    // Curved faces: the adaptive rule meets its 1e-9 target on the volume;
    // the second moments land within ~1e-7.
    assert_tensor(&m.inertia, &expected, 1e-6);
    let com = m.center_of_mass;
    assert!(
        (com[0] - 5.0).abs() < 1e-9 && (com[1] - 5.0).abs() < 1e-9 && (com[2] + 1.5).abs() < 1e-9
    );
}

/// A box turned 30° about Z has products of inertia; their sign is the
/// convention every consumer relies on (`R I Rᵀ` with `Ixy = −∫xy dV`).
#[test]
fn rotated_box_products_follow_r_i_rt() {
    let (a, b, c) = (10.0, 20.0, 30.0);
    let body = Shape::cuboid([0.0; 3], [a, b, c]).unwrap();
    let t = PI / 6.0;
    let turned = body.rotated([0.0; 3], [0.0, 0.0, 1.0], t).unwrap();
    let m = turned.mass_properties().unwrap();
    let v = a * b * c;
    let (ixx, iyy, izz) = (
        v * (b * b + c * c) / 12.0,
        v * (a * a + c * c) / 12.0,
        v * (a * a + b * b) / 12.0,
    );
    let (co, si) = (t.cos(), t.sin());
    // R diag(ixx, iyy, izz) Rᵀ for R about Z.
    let expected = [
        ixx * co * co + iyy * si * si,
        (ixx - iyy) * co * si,
        0.0,
        (ixx - iyy) * co * si,
        ixx * si * si + iyy * co * co,
        0.0,
        0.0,
        0.0,
        izz,
    ];
    assert_tensor(&m.inertia, &expected, 1e-9);
    // Independent of the formula: the box's 20 mm side now runs along
    // (−sin t, cos t), so x and y are anti-correlated, ∫xy < 0 and Ixy > 0.
    assert!(m.inertia[1] > 0.0);

    // The same motion applied to the measured properties gives the same numbers.
    let r = [
        co, -si, 0.0, 0.0, si, co, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
    ];
    let moved = body.mass_properties().unwrap().transformed(&r);
    assert_tensor(&moved.inertia, &m.inertia, 1e-9);
    for k in 0..3 {
        assert!((moved.center_of_mass[k] - m.center_of_mass[k]).abs() < 1e-9);
    }
}

#[test]
fn a_face_has_no_volume_inertia() {
    let face = Shape::cuboid([0.0; 3], [10.0, 20.0, 30.0])
        .unwrap()
        .face(0)
        .unwrap();
    let m = face.mass_properties().unwrap();
    assert_eq!(m.volume, 0.0);
    assert!(m.area > 0.0);
    assert_eq!(m.inertia, [0.0; 9]);
}

#[test]
fn a_solid_changed_in_some_faces_is_measured_from_those_faces() {
    // A box away from the origin, then the same box with an edge rounded:
    // the rounded one's properties are the box's, less the faces the fillet
    // replaced, plus the faces it made, all integrated from one point.
    let b = Shape::cuboid([40.0, -15.0, 7.0], [30.0, 20.0, 12.0]).unwrap();
    let f = b.fillet(&[0], 2.5).unwrap().shape;
    let (old, new) = (b.face_identities().unwrap(), f.face_identities().unwrap());
    let made: Vec<u32> = (0..new.len() as u32)
        .filter(|&i| !old.contains(&new[i as usize]))
        .collect();
    let gone: Vec<u32> = (0..old.len() as u32)
        .filter(|&i| !new.contains(&old[i as usize]))
        .collect();
    assert!(
        !made.is_empty() && made.len() < new.len(),
        "some faces are the box's: {made:?} of {}",
        new.len()
    );
    assert!(!gone.is_empty() && gone.len() < old.len());
    let before = b.mass_properties().unwrap();
    let at = before.center_of_mass;
    let m = before.with_faces(
        &b.faces_mass(&gone, at).unwrap(),
        &f.faces_mass(&made, at).unwrap(),
    );
    let full = f.mass_properties().unwrap();
    close(m.volume, full.volume, full.volume, 1e-9, "volume");
    close(m.area, full.area, full.area, 1e-9, "area");
    for k in 0..3 {
        close(
            m.center_of_mass[k],
            full.center_of_mass[k],
            1.0,
            1e-9,
            "centre",
        );
    }
    assert_tensor(&m.inertia, &full.inertia, 1e-9);
    // Every face's share, from anywhere, adds up to the solid.
    let all: Vec<u32> = (0..new.len() as u32).collect();
    let whole = f.faces_mass(&all, [0.0, 0.0, 0.0]).unwrap();
    close(whole.volume, full.volume, full.volume, 1e-9, "all faces");
    // And a few faces' descriptors are those of all faces at those indices.
    let some = f.faces_at(&made).unwrap();
    let every = f.faces().unwrap();
    for d in &some {
        let e = &every[d.index as usize];
        assert_eq!(
            (d.surface, d.area, d.centroid),
            (e.surface, e.area, e.centroid)
        );
    }
}
