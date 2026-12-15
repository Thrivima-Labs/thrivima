//! Exact hidden-line projections run on several threads at once, each on
//! shapes of its own (as gc-server's geometry workers do: shapes are
//! thread-local there and cross threads only as BRep bytes), must give the
//! same lines as one at a time. OCCT's silhouette search (Contap) keeps the
//! surface it samples in globals, so before `hlr_project` serialised it,
//! concurrent views of curved parts came back with lines that are not there.

use gc_occt::{Frame, HlrResult, Profile, Segment, Shape};
use std::sync::{Arc, Barrier};

/// A closed spline section at height z: lofted, it makes B-spline faces.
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

/// Parts with curved faces of different kinds and parameter ranges, as
/// BRep bytes: a lofted vase, a thickened loft wall (offset surfaces), and
/// a plate with a bore and a spherical pocket.
fn fixtures() -> Vec<Vec<u8>> {
    let rings = [
        (0.0, 22.0, 0.0),
        (25.0, 32.0, 0.06),
        (50.0, 24.0, 0.08),
        (75.0, 15.0, 0.04),
        (100.0, 20.0, 0.0),
    ];
    let vase = Shape::loft(&rings.map(|(z, r, s)| section(z, r, s)), true, false)
        .unwrap()
        .shape;
    let wall = Shape::loft(
        &[section(0.0, 30.0, 0.05), section(40.0, 18.0, 0.0)],
        false,
        false,
    )
    .unwrap()
    .shape;
    let wall = wall.thicken(2.0).unwrap().shape;
    let plate = Shape::cuboid([-40.0, -30.0, 0.0], [80.0, 60.0, 20.0]).unwrap();
    let up = Frame {
        origin: [10.0, 0.0, -10.0],
        z: [0.0, 0.0, 1.0],
        x: [1.0, 0.0, 0.0],
    };
    let bore = Shape::cylinder(8.0, 40.0, Some(&up)).unwrap();
    let pocket = Shape::sphere([-15.0, 5.0, 20.0], 12.0).unwrap();
    let plate = plate.cut(&[bore, pocket]).unwrap().shape;
    [vase, wall, plate]
        .iter()
        .map(|s| s.to_brep_bin().unwrap())
        .collect()
}

const VIEWS: [([f64; 3], [f64; 3]); 3] = [
    ([0.0, -1.0, 0.0], [0.0, 0.0, 1.0]),
    ([1.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
    ([1.0, -1.0, 1.0], [0.0, 0.0, 1.0]),
];

fn project(part: &[u8], view: usize) -> HlrResult {
    let (dir, up) = VIEWS[view];
    Shape::from_brep_bin(part)
        .unwrap()
        .hlr_project_with(dir, up, true, 0.01)
        .unwrap()
}

#[test]
fn exact_views_on_many_threads_match_one_at_a_time() {
    let parts = Arc::new(fixtures());
    let jobs: Vec<(usize, usize)> = (0..parts.len())
        .flat_map(|p| (0..VIEWS.len()).map(move |v| (p, v)))
        .collect();
    let reference: Arc<Vec<HlrResult>> =
        Arc::new(jobs.iter().map(|&(p, v)| project(&parts[p], v)).collect());

    let threads = 12;
    let start = Arc::new(Barrier::new(threads));
    let handles: Vec<_> = (0..threads)
        .map(|t| {
            let (parts, reference, start, jobs) = (
                parts.clone(),
                reference.clone(),
                start.clone(),
                jobs.clone(),
            );
            std::thread::spawn(move || {
                start.wait();
                let mut wrong = Vec::new();
                for round in 0..2 {
                    // Different threads work on different parts at any moment.
                    for i in 0..jobs.len() {
                        let k = (i + t + round) % jobs.len();
                        let (p, v) = jobs[k];
                        if project(&parts[p], v) != reference[k] {
                            wrong.push(format!("part {p} view {v}"));
                        }
                    }
                }
                wrong
            })
        })
        .collect();
    let wrong: Vec<String> = handles
        .into_iter()
        .flat_map(|h| h.join().expect("a worker thread panicked"))
        .collect();
    assert!(
        wrong.is_empty(),
        "projections differ from the serial ones: {wrong:?}"
    );
}
