//! A vase lofted through closed spline sections: faces, the continuity of
//! every edge between two faces, and the smallest radius of curvature on
//! the side faces (exact, at analysis-mesh nodes). Writes the display mesh
//! (mesh_quality's DUMP format) for zebra pictures.
//!
//! cargo run -p gc-occt --example loft_probe -- OUT.bin [ruled|smooth|g1|g2]

use gc_occt::{
    Frame, LoftContinuity, LoftOptions, MeshMode, MeshOptions, Profile, Segment, Shape,
    SurfaceType, TopoKind,
};

/// A closed spline section at height `z`: a rounded, slightly squarish
/// outline of half-width `r`, as a sketch's interpolating spline gives it
/// (cubic, clamped, closed by repeating the first point).
fn section(z: f64, r: f64, squash: f64) -> Shape {
    let n = 12;
    let pts: Vec<[f64; 2]> = (0..=n)
        .map(|i| {
            let t = i as f64 / n as f64 * std::f64::consts::TAU;
            let k = 1.0 + squash * (4.0 * t).cos();
            [r * k * t.cos(), r * k * t.sin()]
        })
        .collect();
    // The sketch's own closed interpolating spline (gc-sketch, as a sketch
    // with `points: [..., first]` and `interpolate: true` makes it).
    let bs = gc_sketch::curve::spline_curve(&pts, 3, true).unwrap();
    let (poles, knots) = (bs.poles, bs.knots);
    let frame = Frame {
        origin: [0.0, 0.0, z],
        z: [0.0, 0.0, 1.0],
        x: [1.0, 0.0, 0.0],
    };
    // Region detection hands a closed spline over in two pieces of the one curve.
    let end = 1.0;
    let piece = |u0: f64, u1: f64| Segment::BSpline {
        degree: 3,
        poles: poles.clone(),
        knots: knots.clone(),
        u0,
        u1,
    };
    let segs = vec![piece(0.0, end / 2.0), piece(end / 2.0, end)];
    Profile::new(frame).with_loop(segs).wires().unwrap()
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let mode = a.get(2).map(String::as_str).unwrap_or("smooth");
    let secs = [
        (0.0, 22.0, 0.0),
        (25.0, 32.0, 0.06),
        (50.0, 24.0, 0.08),
        (75.0, 15.0, 0.04),
        (100.0, 20.0, 0.0),
    ];
    let wires: Vec<Shape> = secs.iter().map(|&(z, r, s)| section(z, r, s)).collect();
    let res = match mode {
        "ruled" => Shape::loft(&wires, true, true).unwrap(),
        "smooth" => Shape::loft(&wires, true, false).unwrap(),
        m => Shape::loft_with(
            &wires,
            true,
            &LoftOptions::all(LoftContinuity::parse(m).expect("ruled|smooth|g0|g1|g2")),
        )
        .unwrap(),
    };
    if let Some(n) = &res.repair {
        println!("  note: {n}");
    }
    let res = res.shape;
    let faces = res.faces().unwrap();
    println!(
        "{mode}: {} faces ({})",
        faces.len(),
        faces
            .iter()
            .map(|f| format!("{:?}", f.surface))
            .collect::<Vec<_>>()
            .join(", ")
    );
    for e in 0..res.count(TopoKind::Edge) as u32 {
        let Ok(c) = res.edge_continuity(e, 9) else {
            continue;
        };
        let Some(fb) = c.face_b else { continue };
        let (mut ang, mut jump, mut k) = (0.0f64, 0.0f64, 0.0f64);
        for s in &c.samples {
            ang = ang.max(s.angle_deg);
            jump = jump.max((s.curvature_a - s.curvature_b).abs());
            k = k.max(s.curvature_a.abs()).max(s.curvature_b.abs());
        }
        let class = if c.seam {
            "seam"
        } else if ang > 0.1 {
            "G0"
        } else if jump > 1e-3 * k + 1e-6 {
            "G1"
        } else {
            "G2"
        };
        if faces[c.face_a as usize].surface != SurfaceType::Plane
            || faces[fb as usize].surface != SurfaceType::Plane
        {
            println!("  edge {e}: faces {}-{fb} {class}: angle {ang:.4}°, curvature jump {jump:.5}/mm (max {k:.4})", c.face_a);
        }
    }
    let am = res.analysis_mesh(0.05, 0.1).unwrap();
    let mut rmin = f64::INFINITY;
    let mut at = [0f32; 3];
    for &(f, start, count) in &am.face_ranges {
        if faces[f as usize].surface == SurfaceType::Plane {
            continue;
        }
        for &i in &am.indices[start as usize..(start + count) as usize] {
            let i = i as usize;
            if am.curvature_ok[i] {
                let k = am.kmin[i].abs().max(am.kmax[i].abs());
                if k > 1e-9 && 1.0 / k < rmin {
                    rmin = 1.0 / k;
                    at = [
                        am.positions[i * 3],
                        am.positions[i * 3 + 1],
                        am.positions[i * 3 + 2],
                    ];
                }
            }
        }
    }
    println!("  min radius on the side faces: {rmin:.2} mm at {at:?}");
    let m = res
        .mesh_with(
            &MeshOptions {
                linear: 0.02,
                angular: 0.06,
                refine_aspect: 4.0,
                min_size: 0.0,
                max_growth: 6.0,
            },
            MeshMode::Fresh,
        )
        .unwrap();
    let mut b: Vec<u8> = Vec::new();
    b.extend((m.positions.len() as u32).to_le_bytes());
    b.extend((m.indices.len() as u32).to_le_bytes());
    for x in m.positions.iter().chain(&m.normals) {
        b.extend(x.to_le_bytes());
    }
    for x in &m.indices {
        b.extend(x.to_le_bytes());
    }
    std::fs::write(&a[1], b).unwrap();
}
