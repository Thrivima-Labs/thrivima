//! Results that look fine and are not: each case here came back as a
//! confident safety factor before `trust` existed. The measured numbers are
//! printed (run with `--nocapture`).

use gc_fea::material::{resolve, Overrides, Resolved};
use gc_fea::mesh::MeshOptions;
use gc_fea::run::{run, Run};
use gc_fea::shapes::*;
use gc_fea::solve::{Fixture, Load, SolveOptions, Study};
use gc_fea::trust::{compare, judge, run_auto, Level, Trust, AUTO_MAX_TETS};
use gc_fea::FeaError;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

fn steel() -> Resolved {
    resolve("steel1018", &Overrides::default()).unwrap()
}
fn hold(face: u32) -> Fixture {
    Fixture {
        label: "hold".into(),
        faces: vec![face],
        dofs: [true; 3],
    }
}
fn push(faces: Vec<u32>, force: [f64; 3]) -> Load {
    Load::Force {
        label: "push".into(),
        faces,
        force,
    }
}
fn study(fixture: Fixture, loads: Vec<Load>) -> Study {
    Study {
        material: steel(),
        up: [0.0, 0.0, 1.0],
        infill: None,
        fixtures: vec![fixture],
        loads,
    }
}
fn mo(h: f64) -> MeshOptions {
    MeshOptions {
        element_size: h,
        ..Default::default()
    }
}
fn so() -> SolveOptions {
    SolveOptions::default()
}
fn checked(d: &dyn gc_fea::mesh::Domain, s: Study, h: f64) -> (Run, Trust) {
    let r = run(d, s, &mo(h), &so()).unwrap();
    let c = compare(d, &r, &mo(h), &so()).unwrap();
    let t = judge(&r, c);
    println!(
        "h = {h}: SF {:.2}, cautious {:.2}, {} through, {:?} {:?}: {}",
        r.eval.min_safety_factor,
        t.cautious_safety_factor,
        t.elements_through,
        t.level,
        t.reasons.iter().map(|r| r.code).collect::<Vec<_>>(),
        t.summary
    );
    (r, t)
}

#[test]
fn a_load_on_the_held_face_is_refused() {
    // Was: 5 kN "pushed" into the support, safety factor 100.
    let b = BoxDomain::new([40.0, 10.0, 10.0]);
    let e = run(
        &b,
        study(hold(NEG_X), vec![push(vec![NEG_X], [0.0, 0.0, -5000.0])]),
        &mo(2.0),
        &so(),
    )
    .err()
    .unwrap();
    println!("{e}");
    assert!(matches!(&e, FeaError::LoadHeld { load } if load == "push"));
}

#[test]
fn a_load_half_on_the_support_says_so() {
    let b = BoxDomain::new([40.0, 10.0, 10.0]);
    let (r, t) = checked(
        &b,
        study(
            hold(NEG_X),
            vec![push(vec![NEG_X, POS_X], [0.0, 0.0, -100.0])],
        ),
        2.0,
    );
    let held = r.sol.coverage[1].held_pct.unwrap();
    assert!((held - 50.0).abs() < 1.0, "{held}");
    assert!(t.reasons.iter().any(|r| r.code == "load_on_support"));
    assert!(t.level >= Level::Check);
}

#[test]
fn a_thin_plate_is_not_trusted() {
    // 60 × 20 × 1 mm cantilever, 5 N at the tip: beam theory gives 90 MPa, safety factor 4.1.
    let p = BoxDomain::new([60.0, 20.0, 1.0]);
    let s = || study(hold(NEG_X), vec![push(vec![POS_X], [0.0, 0.0, -5.0])]);
    for h in [1.0, 0.5] {
        let (r, t) = checked(&p, s(), h);
        // The raw number is wrong by a factor of two to four …
        assert!(r.eval.min_safety_factor > 1.9 * 4.1);
        // … and says it is not to be relied on.
        assert_eq!(t.level, Level::Poor);
        assert!(!t.reasons[0].fix.is_empty());
    }
    // An automatic size refines on its own; it still may not claim more than it knows.
    let coarse = 1.2;
    let (r, h) = run_auto(&p, &s(), coarse, &mo(coarse), &so()).unwrap();
    let t = judge(&r, compare(&p, &r, &mo(h), &so()).unwrap());
    println!(
        "auto: {h} mm, {} tets, SF {:.2}, {:?}",
        r.mesh.report.tets, r.eval.min_safety_factor, t.level
    );
    assert!(h < coarse && r.mesh.report.tets <= AUTO_MAX_TETS * 11 / 10);
    assert_ne!(t.level, Level::Good);
}

#[test]
fn a_solid_block_in_bending_is_trusted_when_the_mesh_is_fine() {
    // 60 × 20 × 20 pulled along X on a full end face: no bending, no singular load.
    let b = BoxDomain::new([60.0, 20.0, 20.0]);
    let mut f = hold(NEG_X);
    f.dofs = [true, true, true];
    let (_, t) = checked(
        &b,
        study(f, vec![push(vec![POS_X], [2000.0, 0.0, 0.0])]),
        1.5,
    );
    assert_ne!(t.level, Level::Poor);
    assert!(t.compared.is_some());
}

/// Two 20 mm blocks joined by a 1 mm web, one held (face 11), one pushed (face 5).
fn dumbbell() -> Extrusion {
    Extrusion {
        poly: vec![
            [0., 0.],
            [20., 0.],
            [20., 9.2],
            [40., 9.2],
            [40., 0.],
            [60., 0.],
            [60., 20.],
            [40., 20.],
            [40., 10.2],
            [20., 10.2],
            [20., 20.],
            [0., 20.],
        ],
        height: 20.0,
    }
}

#[test]
fn a_mesh_that_loses_a_wall_is_refused_and_auto_refines_past_it() {
    let d = dumbbell();
    // Both loads used to end in "face 11 is smaller than an element" (a 20 × 20 mm face).
    let s = || study(hold(11), vec![push(vec![5], [0.0, -50.0, 0.0])]);
    let e = run(&d, s(), &mo(4.0), &so()).err().unwrap();
    println!("{e}");
    assert!(matches!(e, FeaError::FellApart { lost_pct, .. } if lost_pct > 40.0));
    let (r, h) = run_auto(&d, &s(), 4.0, &mo(4.0), &so()).unwrap();
    println!(
        "auto: {h} mm, {} tets, SF {:.2}",
        r.mesh.report.tets, r.eval.min_safety_factor
    );
    assert!(h < 2.0);
    assert!(r.mesh.report.volume_error_pct.unwrap().abs() < 1.0);
}

#[test]
fn a_sharp_corner_is_named_not_chased() {
    // An L with a sharp inside corner: the peak there grows for ever, the deflection settles.
    let l = Extrusion {
        poly: vec![
            [0., 0.],
            [40., 0.],
            [40., 10.],
            [10., 10.],
            [10., 50.],
            [0., 50.],
        ],
        height: 10.0,
    };
    let s = || study(hold(4), vec![push(vec![1], [0.0, -200.0, 0.0])]);
    checked(&l, s(), 1.25);
    checked(&l, s(), 0.6);
    let (_, t) = checked(&l, s(), 0.8);
    assert_eq!(t.level, Level::Check);
    let c = t
        .reasons
        .iter()
        .find(|r| r.code == "peak_at_corner")
        .unwrap();
    assert!(c.fix.contains("fillet"), "{}", c.fix);
    assert!(t.cautious_safety_factor < 5.04);
}

#[test]
fn a_part_that_folds_over_is_outside_the_theory() {
    let b = BoxDomain::new([100.0, 10.0, 5.0]);
    let (r, t) = checked(
        &b,
        study(hold(NEG_X), vec![push(vec![POS_X], [0.0, 0.0, -2000.0])]),
        1.25,
    );
    println!("moves {:.1} mm", r.max_deflection().1);
    assert!(t.reasons.iter().any(|r| r.code == "large_deflection"));
}

#[test]
fn a_cancelled_run_stops() {
    let b = BoxDomain::new([60.0, 20.0, 20.0]);
    let e = gc_fea::cancel::scope(Arc::new(AtomicBool::new(true)), || {
        run(
            &b,
            study(hold(NEG_X), vec![push(vec![POS_X], [0.0, 0.0, -50.0])]),
            &mo(1.0),
            &so(),
        )
    })
    .err()
    .unwrap();
    assert!(matches!(e, FeaError::Cancelled));
    // The flag belongs to that scope only.
    assert!(!gc_fea::cancel::cancelled());
}
