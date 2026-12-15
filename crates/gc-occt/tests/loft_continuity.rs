//! Loft continuity (Shape::loft_with): a vase through closed sketch splines
//! creases where the splines close when lofted as before; with G2 it is one
//! side face whose seam is smooth, its sections moved by under a millimetre.

use gc_occt::{Frame, LoftContinuity, LoftOptions, Profile, Segment, Shape, SurfaceType, TopoKind};

/// A closed interpolating sketch spline at height z (as a sketch with
/// `points: [.., first]`, `interpolate: true` makes it), in the two pieces
/// region detection hands over.
fn section(z: f64, r: f64, squash: f64) -> Shape {
    let pts: Vec<[f64; 2]> = (0..=12)
        .map(|i| {
            let t = i as f64 / 12.0 * std::f64::consts::TAU;
            let k = 1.0 + squash * (4.0 * t).cos();
            [r * k * t.cos(), r * k * t.sin()]
        })
        .collect();
    let bs = gc_sketch::curve::spline_curve(&pts, 3, true).unwrap();
    let piece = |u0: f64, u1: f64| Segment::BSpline {
        degree: 3,
        poles: bs.poles.clone(),
        knots: bs.knots.clone(),
        u0,
        u1,
    };
    let frame = Frame {
        origin: [0.0, 0.0, z],
        z: [0.0, 0.0, 1.0],
        x: [1.0, 0.0, 0.0],
    };
    Profile::new(frame)
        .with_loop(vec![piece(0.0, 0.5), piece(0.5, 1.0)])
        .wires()
        .unwrap()
}

fn vase() -> Vec<Shape> {
    [
        (0.0, 22.0, 0.0),
        (25.0, 32.0, 0.06),
        (50.0, 24.0, 0.08),
        (75.0, 15.0, 0.04),
        (100.0, 20.0, 0.0),
    ]
    .iter()
    .map(|&(z, r, s)| section(z, r, s))
    .collect()
}

/// The largest normal angle (degrees) across edges between two side faces, or along a side face's own seam.
fn worst_side_seam(s: &Shape) -> f64 {
    let faces = s.faces().unwrap();
    let mut worst = 0.0f64;
    for e in 0..s.count(TopoKind::Edge) as u32 {
        let Ok(c) = s.edge_continuity(e, 9) else {
            continue;
        };
        let Some(b) = c.face_b else { continue };
        let side = |f: u32| faces[f as usize].surface != SurfaceType::Plane;
        if side(c.face_a) && side(b) {
            for x in &c.samples {
                worst = worst.max(x.angle_deg);
            }
        }
    }
    worst
}

#[test]
fn g2_loft_closes_sketch_splines_smoothly() {
    let before = Shape::loft(&vase(), true, false).unwrap().shape;
    let crease = worst_side_seam(&before);
    assert!(
        crease > 10.0,
        "the fixture's splines no longer kink where they close: {crease}°"
    );

    let r = Shape::loft_with(&vase(), true, &LoftOptions::all(LoftContinuity::G2)).unwrap();
    let side: Vec<_> = r
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .filter(|f| f.surface != SurfaceType::Plane)
        .collect();
    assert_eq!(side.len(), 1, "one side face");
    // Its seam (the same edge on both sides of the face): no angle, no curvature jump.
    let seam = (0..r.shape.count(TopoKind::Edge) as u32)
        .filter_map(|e| r.shape.edge_continuity(e, 9).ok())
        .find(|c| c.seam)
        .expect("a seam edge");
    for x in &seam.samples {
        assert!(x.angle_deg < 0.01, "seam angle {}", x.angle_deg);
        assert!(
            (x.curvature_a - x.curvature_b).abs() < 1e-4,
            "curvature jump at the seam"
        );
    }
    let note = r.repair.expect("the refit is reported");
    assert!(note.starts_with("5 closed sections refitted"), "{note}");
    let moved: f64 = note
        .split("largest change ")
        .nth(1)
        .unwrap()
        .split(' ')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!(moved < 1.0, "sections moved {moved} mm");
    assert!(r.shape.volume().unwrap() > 0.0);
}

#[test]
fn g0_joints_split_the_loft_and_may_crease() {
    let o = LoftOptions {
        continuity: LoftContinuity::G2,
        joints: vec![LoftContinuity::G2, LoftContinuity::G0, LoftContinuity::G2],
        smooth_closures: true,
    };
    let r = Shape::loft_with(&vase(), true, &o).unwrap();
    let side = r
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .filter(|f| f.surface != SurfaceType::Plane)
        .count();
    assert_eq!(side, 2, "two pieces, joined at the G0 section");
    assert_eq!(r.shape.count(TopoKind::Solid), 1);
    // The two pieces meet at z = 50 with a crease.
    assert!(worst_side_seam(&r.shape) > 1.0);
}

#[test]
fn joints_must_match_the_inner_sections() {
    let o = LoftOptions {
        continuity: LoftContinuity::G2,
        joints: vec![LoftContinuity::G2; 2],
        smooth_closures: true,
    };
    // Two given for three inner sections: the third takes `continuity`.
    assert!(Shape::loft_with(&vase(), true, &o).is_ok());
}

/// A shelled G2 loft (an elephant-trunk spout drawn over MCP): the shell's
/// inner wall is an offset of the loft's B-spline. HLRBRep_Algo showed every
/// silhouette of such a part hidden, or none at all; drawings take free-form
/// silhouettes from the mesh-based algorithm, chained into whole lines.
#[test]
fn a_shelled_loft_shows_its_silhouettes() {
    let r = Shape::loft_with(&vase(), true, &LoftOptions::all(LoftContinuity::G2)).unwrap();
    let ends: Vec<u32> = r
        .shape
        .faces()
        .unwrap()
        .into_iter()
        .filter(|f| f.surface == SurfaceType::Plane)
        .map(|f| f.index)
        .collect();
    assert_eq!(ends.len(), 2);
    let tube = r.shape.shell(&ends, 2.0).unwrap().shape;
    assert!(tube
        .faces()
        .unwrap()
        .iter()
        .any(|f| f.surface == SurfaceType::Offset || f.surface == SurfaceType::BSpline));
    let bb = tube.bounding_box().unwrap().unwrap();
    let width = bb.max[0] - bb.min[0];
    // Front view: looking along +Y, Z up.
    let h = tube
        .hlr_project_with([0.0, -1.0, 0.0], [0.0, 0.0, 1.0], true, 0.05)
        .unwrap();
    let xs: Vec<f64> = h
        .visible
        .all()
        .flat_map(|l| l.points.iter().map(|p| p[0]))
        .collect();
    let span = xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max)
        - xs.iter().cloned().fold(f64::INFINITY, f64::min);
    assert!(
        span > width - 0.5,
        "visible lines span {span:.2} of {width:.2} mm"
    );
    // Both sides of the tube are visible silhouettes, each one whole line.
    let long: Vec<_> = h
        .visible
        .outline
        .iter()
        .filter(|l| l.points.len() > 20)
        .collect();
    assert!(
        long.len() >= 2,
        "{} visible outlines, longest {:?}",
        h.visible.outline.len(),
        h.visible.outline.iter().map(|l| l.points.len()).max()
    );
    assert!(
        h.visible.outline.len() < 12,
        "outline not chained: {} pieces",
        h.visible.outline.len()
    );
}
