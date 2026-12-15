//! Zebra test pieces: a plane joined to a curve with matching curvature
//! (G2: a cubic Bézier whose first three poles are collinear has zero
//! curvature where it leaves the line), the same plane joined to a tangent
//! arc (G1: the curvature jumps from 0 to 1/R) and a sphere. Writes each
//! piece's display mesh (as mesh_quality's DUMP) and prints the measured
//! continuity of the seam.
//!
//! cargo run -p gc-occt --example seam_zebra -- OUT_PREFIX

use gc_occt::{Frame, MeshMode, MeshOptions, Profile, Segment, Shape, TopoKind};

fn dump(m: &gc_occt::Mesh, path: &str) {
    let mut b: Vec<u8> = Vec::new();
    b.extend((m.positions.len() as u32).to_le_bytes());
    b.extend((m.indices.len() as u32).to_le_bytes());
    for x in m.positions.iter().chain(&m.normals) {
        b.extend(x.to_le_bytes());
    }
    for x in &m.indices {
        b.extend(x.to_le_bytes());
    }
    std::fs::write(path, b).unwrap();
}

/// A slab whose top is a 30 mm plane then `curve` (from (0, 0) to its end),
/// closed down to z = -6 and extruded 40 mm along Y.
fn slab(curve: Segment, end: [f64; 2]) -> Shape {
    // Profile in the XZ plane: frame x = world X, frame y = world Z, normal -Y.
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
    let face = Profile::new(frame).with_loop(segs).face().unwrap();
    face.extrude([0.0, -40.0, 0.0]).unwrap().shape
}

/// The edge where the plane meets the curved face: the one whose two faces
/// are the two largest non-planar/planar top faces, found as the edge with
/// both ends at x = 0, z = 0.
fn seam_edge(s: &Shape) -> u32 {
    let n = s.count(TopoKind::Edge) as u32;
    (0..n)
        .find(|&e| {
            let d = s.edges().unwrap();
            let x = &d[e as usize];
            x.start[0].abs() < 1e-6
                && x.start[2].abs() < 1e-6
                && x.end[0].abs() < 1e-6
                && x.end[2].abs() < 1e-6
        })
        .expect("seam")
}

fn report(name: &str, s: &Shape) {
    let e = seam_edge(s);
    let c = s.edge_continuity(e, 5).unwrap();
    let mid = &c.samples[c.samples.len() / 2];
    println!(
        "{name}: seam edge {e}: gap {:.2e} mm, angle {:.4}°, curvature {:.5} / {:.5} 1/mm",
        mid.gap, mid.angle_deg, mid.curvature_a, mid.curvature_b
    );
}

fn main() {
    let out = std::env::args().nth(1).expect("OUT_PREFIX");
    let o = MeshOptions {
        linear: 0.01,
        angular: 0.05,
        refine_aspect: 4.0,
        min_size: 0.0,
        max_growth: 6.0,
    };
    // G2: Bézier (0,0) (8,0) (16,0) (30,12): collinear first three poles.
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
    // G1: arc of radius 25 tangent to the plane at x = 0 (centre (0, 25)), 60° of it.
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
    report("g2", &g2);
    report("g1", &g1);
    for (name, s) in [("g2", &g2), ("g1", &g1)] {
        dump(
            &s.mesh_with(&o, MeshMode::Fresh).unwrap(),
            &format!("{out}_{name}.bin"),
        );
    }
    let sphere = Shape::sphere([0.0; 3], 20.0).unwrap();
    dump(
        &sphere.mesh_with(&o, MeshMode::Fresh).unwrap(),
        &format!("{out}_sphere.bin"),
    );
}
