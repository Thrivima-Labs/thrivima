//! Display mesh quality pass (mesh.cpp `Refiner`): a curved face with small
//! holes is graded to well-shaped triangles, stays watertight against its
//! neighbours, keeps its area and leaves ruled faces as BRepMesh made them.

use gc_occt::{Frame, Mesh, MeshMode, MeshOptions, Profile, Shape, SurfaceType};
use std::collections::HashMap;

/// A sphere of radius 30 with a ring of small through-holes near its top:
/// the spherical face's hole boundaries are sampled far more densely than
/// its interior, which is what made BRepMesh join them with slivers.
fn holed_sphere() -> Shape {
    let s = Shape::sphere([0.0; 3], 30.0).unwrap();
    let frame = Frame {
        origin: [0.0, 0.0, 40.0],
        z: [0.0, 0.0, 1.0],
        x: [1.0, 0.0, 0.0],
    };
    let tools: Vec<Shape> = (0..8)
        .map(|k| {
            let a = k as f64 * std::f64::consts::TAU / 8.0;
            Profile::new(frame)
                .with_circle([12.0 * a.cos(), 12.0 * a.sin()], 0.6)
                .face()
                .unwrap()
                .extrude([0.0, 0.0, -30.0])
                .unwrap()
                .shape
        })
        .collect();
    s.cut(&tools).unwrap().shape
}

fn spherical_faces(s: &Shape) -> Vec<u32> {
    s.faces()
        .unwrap()
        .iter()
        .filter(|f| matches!(f.surface, SurfaceType::Sphere))
        .map(|f| f.index)
        .collect()
}

fn triangle_area(m: &Mesh, faces: &[u32]) -> f64 {
    let p = |i: u32| {
        let k = i as usize * 3;
        [
            m.positions[k] as f64,
            m.positions[k + 1] as f64,
            m.positions[k + 2] as f64,
        ]
    };
    let mut a = 0.0;
    for &(f, start, count) in &m.face_ranges {
        if !faces.contains(&f) {
            continue;
        }
        for t in m.indices[start as usize..(start + count) as usize].chunks(3) {
            let (x, y, z) = (p(t[0]), p(t[1]), p(t[2]));
            let u = [y[0] - x[0], y[1] - x[1], y[2] - x[2]];
            let v = [z[0] - x[0], z[1] - x[1], z[2] - x[2]];
            let c = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            a += 0.5 * (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt();
        }
    }
    a
}

/// Edges of the welded mesh (vertices merged by position) not used by
/// exactly two triangles: zero when the faces meet without cracks.
fn open_edges(m: &Mesh) -> usize {
    let key = |i: u32| {
        let k = i as usize * 3;
        let q = |v: f32| (v as f64 * 1e4).round() as i64;
        (
            q(m.positions[k]),
            q(m.positions[k + 1]),
            q(m.positions[k + 2]),
        )
    };
    let mut ids: HashMap<(i64, i64, i64), usize> = HashMap::new();
    let mut id = |i: u32| {
        let n = ids.len();
        *ids.entry(key(i)).or_insert(n)
    };
    let mut uses: HashMap<(usize, usize), u32> = HashMap::new();
    for t in m.indices.chunks(3) {
        let v = [id(t[0]), id(t[1]), id(t[2])];
        // A triangle on a pole welds to a segment: it covers nothing.
        if v[0] == v[1] || v[1] == v[2] || v[2] == v[0] {
            continue;
        }
        for k in 0..3 {
            let (a, b) = (v[k], v[(k + 1) % 3]);
            *uses.entry((a.min(b), a.max(b))).or_default() += 1;
        }
    }
    uses.values().filter(|&&n| n != 2).count()
}

#[test]
fn refinement_grades_curved_faces_and_keeps_them_closed() {
    let s = holed_sphere();
    let curved = spherical_faces(&s);
    assert!(!curved.is_empty());
    let plain = s
        .mesh_with(&MeshOptions::plain(0.1, 0.12), MeshMode::Fresh)
        .unwrap();
    let opts = MeshOptions {
        refine_aspect: 6.0,
        max_growth: 4.0,
        ..MeshOptions::plain(0.1, 0.12)
    };
    let graded = s.mesh_with(&opts, MeshMode::Fresh).unwrap();
    let q0 = plain.quality(Some(&curved));
    let q1 = graded.quality(Some(&curved));
    assert!(
        q0.sliver_pct > 10.0,
        "the fixture no longer makes slivers: {q0:?}"
    );
    assert!(
        q1.sliver_pct < 3.0 && q1.p95_aspect < 8.0,
        "not graded: {q0:?} -> {q1:?}"
    );
    assert!(
        q1.triangles <= q0.triangles * 4,
        "grew past max_growth: {q0:?} -> {q1:?}"
    );
    // The same surface, within the chord tolerance: refinement only adds points on it.
    let (a0, a1) = (
        triangle_area(&plain, &curved),
        triangle_area(&graded, &curved),
    );
    assert!((a1 - a0).abs() / a0 < 2e-3, "area moved: {a0} -> {a1}");
    // Boundary nodes stay where BRepMesh put them, so the neighbours still meet.
    assert_eq!(open_edges(&plain), 0, "the plain mesh is not closed");
    assert_eq!(open_edges(&graded), 0, "refinement opened cracks");
    // Ruled faces (the holes' cylinders) are left as BRepMesh made them.
    let ruled: Vec<u32> = s
        .faces()
        .unwrap()
        .iter()
        .filter(|f| matches!(f.surface, SurfaceType::Cylinder | SurfaceType::Plane))
        .map(|f| f.index)
        .collect();
    assert_eq!(
        plain.quality(Some(&ruled)).triangles,
        graded.quality(Some(&ruled)).triangles
    );
    // Every node normal is a unit vector (new nodes get exact surface normals too).
    for n in graded.normals.chunks(3) {
        let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        assert!((l - 1.0).abs() < 1e-3, "normal length {l}");
    }
}

#[test]
fn plain_options_match_the_old_entry_points() {
    let s = holed_sphere();
    let a = s.mesh_fresh(0.1, 0.12).unwrap();
    let b = s
        .mesh_with(&MeshOptions::plain(0.1, 0.12), MeshMode::Fresh)
        .unwrap();
    assert_eq!(a, b);
}

#[test]
fn aspect_of_known_triangles() {
    let e = gc_occt::mesh::triangle_aspect(
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.5, 0.75f32.sqrt(), 0.0],
    );
    assert!((e - 1.0).abs() < 1e-6, "equilateral {e}");
    // A cap: base 10, height 0.5 -> longest edge over altitude 20, times sqrt(3)/2.
    let c = gc_occt::mesh::triangle_aspect([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [5.0, 0.5, 0.0]);
    assert!((c - 20.0 * 3f64.sqrt() / 2.0).abs() < 1e-4, "cap {c}");
    assert!(
        gc_occt::mesh::triangle_aspect([0.0; 3], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]).is_infinite()
    );
}

/// A narrow patch of a spindle torus (minor radius a hair over the major)
/// right at its axis, as an exporter wrote one into a stepper motor STEP
/// (radii 323 m, patch 0.03 mm). Stock BRepMesh sizes the grid around the
/// axis from the major radius, not the patch's real distance to the axis,
/// and never finishes. Production's OCCT is patched
/// (deploy/docker/patches/V7_9_3-torus-mesh.patch) and meshes the patch;
/// against a stock OCCT, mesh.cpp leaves such specks out. Either way the
/// mesher returns at once.
#[test]
fn a_patch_at_a_spindle_torus_axis_meshes_quickly() {
    let (tx, rx) = std::sync::mpsc::channel();
    // On its own thread (shapes stay there): a regression fails the test
    // instead of hanging CI.
    std::thread::spawn(move || {
        let tor = Shape::torus(1000.0, 1000.02, None).unwrap();
        let slab = Shape::cuboid([-0.03, -0.03, -0.002], [0.06, 0.06, 0.004]).unwrap();
        let patch = tor.common(&[slab]).unwrap().shape;
        let faces = patch.faces().unwrap();
        let tori = faces
            .iter()
            .filter(|f| f.surface == SurfaceType::Torus)
            .count();
        let t0 = std::time::Instant::now();
        let m = patch.mesh(0.03, 0.25).unwrap();
        let took = t0.elapsed();
        let tris = |kind: SurfaceType| -> u32 {
            m.face_ranges
                .iter()
                .filter(|(fi, _, _)| faces.iter().any(|f| f.index == *fi && f.surface == kind))
                .map(|(_, _, n)| n / 3)
                .sum()
        };
        let _ = tx.send((
            tori,
            took,
            tris(SurfaceType::Torus),
            tris(SurfaceType::Plane),
        ));
    });
    let (tori, took, torus_tris, plane_tris) = rx
        .recv_timeout(std::time::Duration::from_secs(20))
        .expect("meshing the spindle patch did not finish in 20 s");
    eprintln!("spindle patch: {took:?}, {torus_tris} torus triangles, {plane_tris} flat");
    assert!(tori > 0, "the patch has a torus face");
    assert!(plane_tris > 0, "the flat sides mesh");
}
