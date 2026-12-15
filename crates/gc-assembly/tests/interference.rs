#![cfg(feature = "interference")]

use gc_assembly::interference::*;
use gc_assembly::math::{Frame, M3, V3};
use gc_assembly::{Transform, IDENTITY};
use std::sync::Arc;

/// Axis-aligned box [0,s]³ with outward-facing triangles.
fn cube(s: f64) -> (Vec<f64>, Vec<u32>) {
    let mut p = Vec::new();
    for i in 0..8u32 {
        p.extend_from_slice(&[
            if i & 1 != 0 { s } else { 0.0 },
            if i & 2 != 0 { s } else { 0.0 },
            if i & 4 != 0 { s } else { 0.0 },
        ]);
    }
    let quads = [
        [0, 2, 3, 1], // z = 0 (normal -z)
        [4, 5, 7, 6], // z = s
        [0, 1, 5, 4], // y = 0
        [2, 6, 7, 3], // y = s
        [0, 4, 6, 2], // x = 0
        [1, 3, 7, 5], // x = s
    ];
    let mut idx = Vec::new();
    for q in quads {
        idx.extend_from_slice(&[q[0], q[1], q[2], q[0], q[2], q[3]]);
    }
    (p, idx)
}

fn at(x: f64, y: f64, z: f64) -> Transform {
    Frame {
        r: M3::identity(),
        o: V3::new(x, y, z),
    }
    .to_transform()
}

#[test]
fn overlapping_boxes_clash() {
    let (p, i) = cube(10.0);
    let meshes = [
        MeshInstance {
            id: "a",
            positions: &p,
            indices: &i,
            transform: IDENTITY,
        },
        MeshInstance {
            id: "b",
            positions: &p,
            indices: &i,
            transform: at(8.0, 0.0, 0.0),
        },
        MeshInstance {
            id: "far",
            positions: &p,
            indices: &i,
            transform: at(50.0, 0.0, 0.0),
        },
        // Touching `a` face to face: not a clash.
        MeshInstance {
            id: "touch",
            positions: &p,
            indices: &i,
            transform: at(0.0, 0.0, 10.0),
        },
    ];
    let clashes = interference(&meshes, &InterferenceOptions::default());
    assert_eq!(clashes.len(), 1, "{clashes:?}");
    let c = &clashes[0];
    assert_eq!((c.a.as_str(), c.b.as_str()), ("a", "b"));
    // Overlap is a 2×10×10 slab: 200 mm³, depth 2 mm.
    assert!((c.volume_estimate - 200.0).abs() < 20.0, "{c:?}");
    assert!((c.penetration_depth - 2.0).abs() < 0.3, "{c:?}");
    assert!((c.point[0] - 9.0).abs() < 0.5);
}

#[test]
fn contained_box_clashes() {
    let (big, bi) = cube(10.0);
    let (small, si) = cube(2.0);
    let clashes = interference(
        &[
            MeshInstance {
                id: "big",
                positions: &big,
                indices: &bi,
                transform: IDENTITY,
            },
            MeshInstance {
                id: "small",
                positions: &small,
                indices: &si,
                transform: at(4.0, 4.0, 4.0),
            },
        ],
        &InterferenceOptions::default(),
    );
    assert_eq!(clashes.len(), 1);
    assert!(
        (clashes[0].volume_estimate - 8.0).abs() < 1.0,
        "{clashes:?}"
    );
}

#[test]
fn separated_boxes_clearance() {
    let (p, i) = cube(10.0);
    let a = MeshInstance {
        id: "a",
        positions: &p,
        indices: &i,
        transform: IDENTITY,
    };
    let b = MeshInstance {
        id: "b",
        positions: &p,
        indices: &i,
        transform: at(13.0, 2.0, 0.0),
    };
    assert!(interference(&[a, b], &InterferenceOptions::default()).is_empty());
    let d = min_distance(&a, &b).unwrap();
    assert!((d.distance - 3.0).abs() < 1e-9, "{d:?}");
    assert!((d.point_a[0] - 10.0).abs() < 1e-9 && (d.point_b[0] - 13.0).abs() < 1e-9);
    let overlapping = MeshInstance {
        transform: at(5.0, 0.0, 0.0),
        ..b
    };
    assert_eq!(min_distance(&a, &overlapping).unwrap().distance, 0.0);
}

#[test]
fn rotated_instance_transform_is_used() {
    let (p, i) = cube(10.0);
    // Rotated 90° about z and moved so it spans x ∈ [8, 18], y ∈ [0, 10].
    let rotated = Frame {
        r: gc_assembly::math::rot_z(std::f64::consts::FRAC_PI_2),
        o: V3::new(18.0, 0.0, 0.0),
    }
    .to_transform();
    let set = CollisionSet::new(&[
        MeshInstance {
            id: "a",
            positions: &p,
            indices: &i,
            transform: IDENTITY,
        },
        MeshInstance {
            id: "b",
            positions: &p,
            indices: &i,
            transform: rotated,
        },
    ]);
    let c = set.clashes(&InterferenceOptions::default());
    assert_eq!(c.len(), 1);
    assert!((c[0].volume_estimate - 200.0).abs() < 20.0, "{c:?}");
}

/// Closed n-gon prism (radius r, height h), rotated by `phase` (rad) about z.
fn prism(r: f64, h: f64, n: u32, phase: f64) -> (Vec<f64>, Vec<u32>) {
    let mut p = Vec::new();
    for z in [0.0, h] {
        for k in 0..n {
            let a = phase + std::f64::consts::TAU * k as f64 / n as f64;
            p.extend_from_slice(&[r * a.cos(), r * a.sin(), z]);
        }
    }
    p.extend_from_slice(&[0.0, 0.0, 0.0, 0.0, 0.0, h]);
    let (cb, ct) = (2 * n, 2 * n + 1);
    let mut idx = Vec::new();
    for k in 0..n {
        let k1 = (k + 1) % n;
        idx.extend_from_slice(&[k, k1, n + k1, k, n + k1, n + k]);
        idx.extend_from_slice(&[cb, k1, k]);
        idx.extend_from_slice(&[ct, n + k, n + k1]);
    }
    (p, idx)
}

/// Closed tube: outer radius ro, inner ri (a plate with a hole, in effect).
fn tube(ro: f64, ri: f64, h: f64, n: u32) -> (Vec<f64>, Vec<u32>) {
    let mut p = Vec::new();
    // Rings: 0 outer bottom, 1 outer top, 2 inner bottom, 3 inner top.
    for (r, z) in [(ro, 0.0), (ro, h), (ri, 0.0), (ri, h)] {
        for k in 0..n {
            let a = std::f64::consts::TAU * k as f64 / n as f64;
            p.extend_from_slice(&[r * a.cos(), r * a.sin(), z]);
        }
    }
    let v = |ring: u32, k: u32| ring * n + k % n;
    let mut idx = Vec::new();
    let mut quad = |a: u32, b: u32, c: u32, d: u32| idx.extend_from_slice(&[a, b, c, a, c, d]);
    for k in 0..n {
        quad(v(0, k), v(0, k + 1), v(1, k + 1), v(1, k)); // outer wall, normal out
        quad(v(2, k + 1), v(2, k), v(3, k), v(3, k + 1)); // inner wall, normal toward axis
        quad(v(1, k), v(1, k + 1), v(3, k + 1), v(3, k)); // top
        quad(v(0, k + 1), v(0, k), v(2, k), v(2, k + 1)); // bottom
    }
    (p, idx)
}

fn shared(p: &[f64], i: &[u32]) -> Arc<Geometry> {
    Arc::new(Geometry::new(p, i).expect("mesh"))
}

#[test]
fn contacts_find_resting_and_inserted_parts() {
    let (plate_p, plate_i) = tube(10.0, 1.5, 5.0, 32);
    let plate = shared(&plate_p, &plate_i);
    assert!(plate.is_oriented());
    // Same radius, half a facet out of phase: the facets cross by the sag.
    let (pin_p, pin_i) = prism(1.5, 12.0, 32, std::f64::consts::PI / 32.0);
    let pin = shared(&pin_p, &pin_i);
    let (head_p, head_i) = cube(4.0);
    let head = shared(&head_p, &head_i);
    let set = CollisionSet::from_shared([
        ("plate".to_string(), plate.clone(), IDENTITY),
        ("pin".to_string(), pin.clone(), at(0.0, 0.0, -2.0)),
        // A block resting on the plate's top face.
        ("head".to_string(), head.clone(), at(4.0, 4.0, 5.0)),
        // 0.1 mm above the plate.
        ("hover".to_string(), head.clone(), at(-8.0, -2.0, 5.1)),
        ("far".to_string(), head, at(40.0, 0.0, 0.0)),
    ]);
    let contacts = set.contacts(0.2);
    let find = |a: &str, b: &str| {
        contacts
            .iter()
            .find(|c| (c.a == a && c.b == b) || (c.a == b && c.b == a))
    };
    let pin_c = find("plate", "pin").expect("pin touches its hole");
    assert_eq!(pin_c.distance, 0.0);
    assert!(!pin_c.overlap, "{pin_c:?}");
    let head_c = find("plate", "head").expect("head rests on plate");
    assert!(head_c.distance < 1e-9 && !head_c.overlap, "{head_c:?}");
    let hover = find("plate", "hover").expect("within 0.2");
    assert!((hover.distance - 0.1).abs() < 1e-6, "{hover:?}");
    assert!(find("plate", "far").is_none());
    assert_eq!(contacts.len(), 3, "{contacts:?}");
    assert!(set
        .contacts(0.05)
        .iter()
        .all(|c| c.b != "hover" && c.a != "hover"));
    // Neither touching pair is a clash at the default touch tolerance.
    let opts = InterferenceOptions {
        tolerance: TOUCH_TOLERANCE,
        ..Default::default()
    };
    assert!(set.clashes(&opts).is_empty(), "{:?}", set.clashes(&opts));
    // Restricted to a selection.
    let only = set.contacts_among(Some(&[["pin", "plate"], ["far", "plate"]]), 0.2);
    assert_eq!(only.len(), 1);
}

#[test]
fn contacts_report_overlap_and_containment() {
    let (p, i) = cube(10.0);
    let (sp, si) = cube(2.0);
    let g = shared(&p, &i);
    let small = shared(&sp, &si);
    let set = CollisionSet::from_shared([
        ("a".to_string(), g.clone(), IDENTITY),
        ("b".to_string(), g, at(9.0, 0.5, 0.5)),
        ("inner".to_string(), small, at(4.0, 4.0, 4.0)),
    ]);
    let c = set.contacts(0.1);
    let ab = c.iter().find(|c| c.a == "a" && c.b == "b").unwrap();
    assert!(ab.overlap && ab.distance == 0.0, "{ab:?}");
    // A 1 mm slab: the coarse grid's deepest ball is a little under 1 mm.
    assert!(ab.depth > 0.5 && ab.depth <= 1.0 + 1e-9, "{ab:?}");
    let inner = c.iter().find(|c| c.b == "inner" || c.a == "inner").unwrap();
    assert!(inner.overlap && inner.distance == 0.0, "{inner:?}");
    assert_eq!(c.len(), 2, "{c:?}");
}

#[test]
fn flush_pin_pushed_into_wall_overlaps() {
    // Pin exactly as tall as the tube: its vertices lie on the tube's faces.
    let (tp, ti) = tube(10.0, 1.5, 5.0, 32);
    let (pp, pi) = prism(1.5, 5.0, 32, std::f64::consts::PI / 32.0);
    let set = CollisionSet::from_shared([
        ("tube".to_string(), shared(&tp, &ti), IDENTITY),
        ("pin".to_string(), shared(&pp, &pi), at(0.3, 0.0, 0.0)),
    ]);
    let c = set.contacts(0.2);
    assert_eq!(c.len(), 1);
    assert!(c[0].overlap && c[0].distance == 0.0, "{c:?}");
    let opts = InterferenceOptions {
        tolerance: TOUCH_TOLERANCE,
        ..Default::default()
    };
    assert_eq!(set.clashes(&opts).len(), 1);
}

#[test]
fn thin_overlap_below_tolerance_is_not_a_clash() {
    let (p, i) = cube(10.0);
    let g = shared(&p, &i);
    // 0.01 mm overlap: crossing surfaces, nothing for the grid to find.
    let set = CollisionSet::from_shared([
        ("a".to_string(), g.clone(), IDENTITY),
        ("b".to_string(), g.clone(), at(9.99, 0.5, 0.5)),
    ]);
    let loose = InterferenceOptions {
        tolerance: TOUCH_TOLERANCE,
        ..Default::default()
    };
    assert!(set.clashes(&loose).is_empty());
    // 0.3 mm overlap is a clash even when the grid is coarse.
    let set = CollisionSet::from_shared([
        ("a".to_string(), g.clone(), IDENTITY),
        ("b".to_string(), g, at(9.7, 0.5, 0.5)),
    ]);
    let coarse = InterferenceOptions {
        resolution: 2,
        tolerance: TOUCH_TOLERANCE,
    };
    let c = set.clashes(&coarse);
    assert_eq!(c.len(), 1, "{c:?}");
    assert!(c[0].penetration_depth > 0.1, "{c:?}");
}

#[test]
fn triangle_soup_geometry_is_oriented() {
    let (p, i) = cube(10.0);
    let soup: Vec<f64> = i
        .iter()
        .flat_map(|&k| p[3 * k as usize..3 * k as usize + 3].to_vec())
        .collect();
    let g = Geometry::new(&soup, &[]).unwrap();
    assert!(g.is_oriented());
    assert_eq!(g.triangle_count(), 12);
    assert!(Geometry::new(&[0.0; 6], &[]).is_none());
}

/// Axis-aligned box [0,dx]×[0,dy]×[0,dz] centered on [-dx/2,dx/2]×[-dy/2,dy/2]×[0,dz].
fn bar(dx: f64, dy: f64, dz: f64) -> (Vec<f64>, Vec<u32>) {
    let mut p = Vec::new();
    for i in 0..8u32 {
        p.extend_from_slice(&[
            if i & 1 != 0 { dx * 0.5 } else { -dx * 0.5 },
            if i & 2 != 0 { dy * 0.5 } else { -dy * 0.5 },
            if i & 4 != 0 { dz } else { 0.0 },
        ]);
    }
    let quads = [
        [0, 2, 3, 1],
        [4, 5, 7, 6],
        [0, 1, 5, 4],
        [2, 6, 7, 3],
        [0, 4, 6, 2],
        [1, 3, 7, 5],
    ];
    let mut idx = Vec::new();
    for q in quads {
        idx.extend_from_slice(&[q[0], q[1], q[2], q[0], q[2], q[3]]);
    }
    (p, idx)
}

#[test]
fn thin_diagonal_crossing_bars_clash_despite_coarse_grid() {
    // Two 100×1×1 bars crossing at ±45°: overlap is a 1×1×1 diamond at the origin,
    // all 8 vertices of each bar lie ~50 mm outside the other bar, and the world
    // AABB overlap is ~71×71×1 mm (8×8×8 coarse grid step ~8.9 mm misses it).
    let (p, i) = bar(100.0, 1.0, 1.0);
    let g = shared(&p, &i);
    let rot_pos = Frame {
        r: gc_assembly::math::rot_z(std::f64::consts::FRAC_PI_4),
        o: V3::new(0.0, 0.0, 0.0),
    }
    .to_transform();
    let rot_neg = Frame {
        r: gc_assembly::math::rot_z(-std::f64::consts::FRAC_PI_4),
        o: V3::new(0.0, 0.0, 0.0),
    }
    .to_transform();
    let set = CollisionSet::from_shared([
        ("a".to_string(), g.clone(), rot_pos),
        ("b".to_string(), g, rot_neg),
    ]);
    let clashes = set.clashes(&InterferenceOptions::default());
    assert_eq!(clashes.len(), 1, "{clashes:?}");
    assert!(
        clashes[0].penetration_depth > 0.5,
        "depth={}",
        clashes[0].penetration_depth
    );
}

#[test]
fn enclosed_solid_has_zero_min_distance() {
    let (big_p, big_i) = cube(10.0);
    let (small_p, small_i) = cube(2.0);
    let big = MeshInstance {
        id: "big",
        positions: &big_p,
        indices: &big_i,
        transform: IDENTITY,
    };
    let small = MeshInstance {
        id: "small",
        positions: &small_p,
        indices: &small_i,
        transform: at(4.0, 4.0, 4.0),
    };
    let c = min_distance(&big, &small).unwrap();
    assert_eq!(c.distance, 0.0, "{c:?}");
    let c_rev = min_distance(&small, &big).unwrap();
    assert_eq!(c_rev.distance, 0.0, "{c_rev:?}");
}
