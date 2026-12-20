//! Cams proved by arithmetic: an eccentric (harmonic) cam against its closed
//! form, a dwell–rise–dwell profile, a rocker stopped by its limit, profiles
//! refused with the angle that fails, as-built joints, and a motion link.

use gc_assembly::math::{rot_axis, Frame, V3};
use gc_assembly::*;

fn inst(id: &str, t: Transform, fixed: bool) -> Instance {
    Instance {
        id: id.into(),
        name: id.into(),
        kind: InstanceKind::Part,
        source: PartRef {
            document: "d".into(),
            tab: "t".into(),
            part: id.into(),
            configuration: None,
            version: None,
        },
        transform: t,
        fixed,
        suppressed: false,
        hidden: false,
        folder: None,
        appearance: None,
        hidden_children: vec![],
    }
}

fn conn(id: &str, instance: &str, origin: [f64; 3], x: [f64; 3], z: [f64; 3]) -> MateConnector {
    MateConnector {
        id: id.into(),
        instance: instance.into(),
        origin,
        x_axis: x,
        z_axis: z,
        attach: None,
        reference: None,
    }
}

fn mate(id: &str, kind: MateKind, a: &str, b: &str) -> Mate {
    Mate {
        id: id.into(),
        name: id.into(),
        kind,
        a: a.into(),
        b: b.into(),
        c: None,
        offset: [0.0; 3],
        angle_offset: 0.0,
        rotation_offset: [0.0; 3],
        flip: false,
        limits: vec![],
        suppressed: false,
    }
}

const Z: [f64; 3] = [0.0, 0.0, 1.0];
const X: [f64; 3] = [1.0, 0.0, 0.0];

/// A frame, a cam on a revolute about world z ("drive"), and a follower:
/// a rod sliding along world x through the cam axis ("slide"), or an arm on
/// a revolute about z at `pivot` ("pivot").
fn mechanism(rocker: Option<[f64; 3]>) -> Assembly {
    let mut a = Assembly::default();
    a.instances.push(inst("frame", IDENTITY, true));
    a.instances.push(inst("cam", IDENTITY, false));
    a.connectors.push(conn("f_cam", "frame", [0.0; 3], X, Z));
    a.connectors.push(conn("c_cam", "cam", [0.0; 3], X, Z));
    a.mates
        .push(mate("drive", MateKind::Revolute, "f_cam", "c_cam"));
    match rocker {
        None => {
            a.instances.push(inst("rod", IDENTITY, false));
            a.connectors.push(conn("f_rod", "frame", [0.0; 3], Z, X));
            a.connectors.push(conn("r_rod", "rod", [0.0; 3], Z, X));
            a.mates
                .push(mate("slide", MateKind::Slider, "f_rod", "r_rod"));
        }
        Some(p) => {
            a.instances.push(inst("arm", IDENTITY, false));
            a.connectors.push(conn("f_arm", "frame", p, X, Z));
            a.connectors.push(conn("a_arm", "arm", p, X, Z));
            a.mates
                .push(mate("pivot", MateKind::Revolute, "f_arm", "a_arm"));
        }
    }
    a
}

fn circle(center: [f64; 3], radius: f64) -> Vec<ProfileSeg> {
    vec![ProfileSeg::Circle {
        center,
        radius,
        normal: Z,
    }]
}

fn polar(r: f64, deg: f64) -> [f64; 3] {
    let a = deg.to_radians();
    [r * a.cos(), r * a.sin(), 0.0]
}

fn add_cam(asm: &mut Assembly, setup: CamSetup) -> Result<(), CamError> {
    let kind = cam_relation(asm, &setup)?;
    asm.relations.push(Relation {
        id: "cam1".into(),
        name: "Cam".into(),
        kind,
        mate_a: setup.driver.clone(),
        mate_b: setup.follower.clone(),
        reverse: false,
        suppressed: false,
    });
    Ok(())
}

fn setup(follower: &str, kind: CamFollowerKind, profile: Vec<ProfileSeg>) -> CamSetup {
    CamSetup {
        driver: "drive".into(),
        follower: follower.into(),
        cam: None,
        follower_instance: None,
        kind,
        arm_length: None,
        profile,
        step: Some(1.0),
        near: None,
        cam_box: None,
        tip: None,
        source: None,
    }
}

fn value(r: &SolveResult, mate: &str) -> f64 {
    r.mate(mate).unwrap().values[0].value
}

const R: f64 = 20.0;
const E: f64 = 5.0;

/// Distance from the axis to an eccentric circle along profile angle θ.
fn harmonic(theta_deg: f64) -> f64 {
    let t = theta_deg.to_radians();
    E * t.cos() + (R * R - E * E * t.sin().powi(2)).sqrt()
}

/// Drive the cam round in `step`° moves, as the Joints panel does; (driver °, follower mm) per move.
fn turn(asm: &Assembly, step: f64, to: f64) -> Vec<(f64, f64)> {
    let mut a = asm.clone();
    let mut out = Vec::new();
    let mut th = 0.0;
    while th < to - 1e-9 {
        th += step;
        let r = animate_mate(&a, "drive", th).unwrap();
        assert_ne!(r.status, Status::Conflicting, "at {th}°: {:?}", r.relations);
        out.push((th, value(&r, "slide")));
        a = apply_result(&a, &r);
    }
    out
}

#[test]
fn harmonic_cam_matches_the_closed_form() {
    let mut asm = mechanism(None);
    let mut s = setup(
        "slide",
        CamFollowerKind::Translating,
        circle([E, 0.0, 0.0], R),
    );
    s.near = Some([40.0, 0.0, 0.0]);
    add_cam(&mut asm, s).unwrap();
    let (_, profile, follower) = cam_of(&asm.relations[0].kind).unwrap();
    // The table holds the exact ray–circle distances.
    assert_eq!(profile.radii.len(), 360);
    for (k, r) in profile.radii.iter().enumerate() {
        assert!((r - harmonic(k as f64)).abs() < 1e-9, "r({k}°) = {r}");
    }
    // Between samples, linear interpolation stays well inside 0.01 mm.
    for i in 0..3600 {
        let th = i as f64 * 0.1 + 0.05;
        let r = profile.radius(th.to_radians());
        assert!((r - harmonic(th)).abs() < 0.01, "r({th}°) = {r}");
    }
    // The tip is where the rod's axis meets the cam: r(0) = e + R = 25 mm.
    assert!((follower.tip[0] - 25.0).abs() < 1e-9 && follower.tip[1].abs() < 1e-12);

    let pose = |id: &str| asm.instance(id).map(|i| i.transform);
    let rep = cam_report(&asm, "cam1", &pose, Some(90.0), None).unwrap();
    assert!((rep.stroke - 2.0 * E).abs() < 1e-6, "stroke {}", rep.stroke);
    assert!((rep.r_min - (R - E)).abs() < 1e-9 && (rep.r_max - (R + E)).abs() < 1e-9);
    assert_eq!((rep.r_min_at, rep.r_max_at), (180.0, 0.0));
    let at = rep.at.unwrap();
    assert!((at.displacement - (harmonic(90.0) - (R - E))).abs() < 1e-6);
    // Radial follower: pressure angle = atan(r'/r); r'(90°) = −e·sin(90°)·(1 + …) ≈ −5.
    assert!(at.pressure_angle > 10.0 && at.pressure_angle < 20.0);

    // Through the solver: a whole turn in 5° moves, follower = r(θ) − 25 at each.
    let base = R - E;
    let mut worst = 0.0f64;
    for (th, x) in turn(&asm, 5.0, 360.0) {
        // The cam turns +θ, so the rod on +x touches profile angle −θ; r is even.
        let disp = x + 25.0 - base;
        worst = worst.max((disp - (harmonic(th) - base)).abs());
    }
    assert!(worst < 0.01, "worst displacement error {worst} mm");
    // Off the 1° grid too (2.5° moves).
    let off: f64 = turn(&asm, 2.5, 90.0)
        .iter()
        .map(|(th, x)| (x + 25.0 - harmonic(*th)).abs())
        .fold(0.0, f64::max);
    assert!(off < 0.01, "off-grid error {off} mm");
}

/// Dwell at 20 mm (0–90°), rise to 30 mm (90–180°, straight in r per degree),
/// dwell at 30 mm (180–270°), fall back to 20 mm (270–360°).
fn dwell_rise_dwell() -> Vec<ProfileSeg> {
    let mut segs = vec![
        ProfileSeg::Arc {
            center: [0.0; 3],
            a: polar(20.0, 0.0),
            b: polar(20.0, 90.0),
            normal: Z,
        },
        ProfileSeg::Arc {
            center: [0.0; 3],
            a: polar(30.0, 180.0),
            b: polar(30.0, 270.0),
            normal: Z,
        },
    ];
    for i in 0..90 {
        let (p, q) = (90.0 + i as f64, 91.0 + i as f64);
        let r = |d: f64| 20.0 + 10.0 * (d - 90.0) / 90.0;
        segs.push(ProfileSeg::Line {
            a: polar(r(p), p),
            b: polar(r(q), q),
        });
        let (p, q) = (270.0 + i as f64, 271.0 + i as f64);
        let f = |d: f64| 30.0 - 10.0 * (d - 270.0) / 90.0;
        segs.push(ProfileSeg::Line {
            a: polar(f(p), p),
            b: polar(f(q), q),
        });
    }
    segs
}

#[test]
fn dwell_rise_dwell_is_flat_then_monotone() {
    let mut asm = mechanism(None);
    let mut s = setup("slide", CamFollowerKind::Translating, dwell_rise_dwell());
    s.near = Some([40.0, 0.0, 0.0]);
    add_cam(&mut asm, s).unwrap();
    // Driver θ puts profile angle φ = −θ under the rod; it starts on the 20 mm
    // dwell at joint value 0, so its joint value is the lift.
    let pts: Vec<(f64, f64)> = turn(&asm, 2.0, 360.0)
        .into_iter()
        .map(|(th, x)| ((-th).rem_euclid(360.0), x))
        .collect();
    let disp = |x: f64| x;
    let mut low = Vec::new();
    let mut high = Vec::new();
    let mut rise: Vec<(f64, f64)> = Vec::new();
    for &(phi, x) in &pts {
        if (0.0..=90.0).contains(&phi) {
            low.push(disp(x));
        } else if (180.0..=270.0).contains(&phi) {
            high.push(disp(x));
        } else if phi > 90.0 && phi < 180.0 {
            rise.push((phi, disp(x)));
        }
    }
    assert!(!low.is_empty() && !high.is_empty() && rise.len() > 30);
    for d in &low {
        assert!(d.abs() < 0.01, "low dwell moved {d} mm");
    }
    for d in &high {
        assert!((d - 10.0).abs() < 0.01, "high dwell at {d} mm");
    }
    rise.sort_by(|a, b| a.0.total_cmp(&b.0));
    for w in rise.windows(2) {
        assert!(w[1].1 >= w[0].1 - 1e-9, "rise not monotone at {}°", w[1].0);
    }
    // The table itself: flat dwells, monotone rise, at every sample.
    let (_, profile, _) = cam_of(&asm.relations[0].kind).unwrap();
    for k in 0..=90 {
        assert!((profile.radii[k] - 20.0).abs() < 1e-9);
        assert!((profile.radii[180 + k] - 30.0).abs() < 1e-9);
    }
    for k in 90..180 {
        assert!(profile.radii[k + 1] >= profile.radii[k]);
    }
}

/// The rocker's tip, worked out independently: where the arm's circle (pivot
/// P, radius L) meets the cam's circle (centre e·(cos θ, sin θ), radius R),
/// on the branch nearest `prev`.
fn rocker_tip(th: f64, p: [f64; 2], l: f64, e: f64, prev: [f64; 2]) -> [f64; 2] {
    let c = [e * th.to_radians().cos(), e * th.to_radians().sin()];
    let (dx, dy) = (p[0] - c[0], p[1] - c[1]);
    let d = dx.hypot(dy);
    let a = (R * R - l * l + d * d) / (2.0 * d);
    let h = (R * R - a * a).max(0.0).sqrt();
    let m = [c[0] + a * dx / d, c[1] + a * dy / d];
    let t1 = [m[0] + h * dy / d, m[1] - h * dx / d];
    let t2 = [m[0] - h * dy / d, m[1] + h * dx / d];
    let dist = |t: [f64; 2]| (t[0] - prev[0]).hypot(t[1] - prev[1]);
    if dist(t1) <= dist(t2) {
        t1
    } else {
        t2
    }
}

#[test]
fn rocker_limit_refuses_the_pose_and_names_the_angle() {
    // Cam: R = 20, e = 8. Rocker pivot 25 mm above the cam axis, arm 15 mm,
    // touching on the right: it swings from +18° to −47° over a turn.
    let (e, l, p) = (8.0, 15.0, [0.0, 25.0]);
    let t0 = rocker_tip(0.0, p, l, e, [20.0, 20.0]);
    let a0 = (t0[1] - p[1]).atan2(t0[0] - p[0]);
    // ψ(θ) by continuation in 1° steps, then the driver angle where it first reaches −45°.
    let psi = |to: f64| {
        let mut prev = t0;
        let n = (to.ceil() as usize).max(1);
        for k in 1..=n {
            prev = rocker_tip(to * k as f64 / n as f64, p, l, e, prev);
        }
        crate_wrap((prev[1] - p[1]).atan2(prev[0] - p[0]) - a0).to_degrees()
    };
    let (mut lo, mut hi) = (150.0, 240.0);
    assert!(psi(lo) > -45.0 && psi(hi) < -45.0);
    for _ in 0..60 {
        let m = 0.5 * (lo + hi);
        if psi(m) > -45.0 {
            lo = m;
        } else {
            hi = m;
        }
    }
    let th45 = 0.5 * (lo + hi);

    let mut asm = mechanism(Some([p[0], p[1], 0.0]));
    asm.mates[1].limits = vec![Limit {
        dof: Dof::Rz,
        min: Some(-30.0),
        max: Some(30.0),
    }];
    let mut st = setup("pivot", CamFollowerKind::Rotating, circle([e, 0.0, 0.0], R));
    st.arm_length = Some(l);
    st.near = Some([t0[0], t0[1], 0.0]);
    add_cam(&mut asm, st).unwrap();

    // The crate's own kinematics agree with the independent ones at every 15°,
    // to the table's linear interpolation between 1° samples (≈ 0.0006° here).
    let pose = |id: &str| asm.instance(id).map(|i| i.transform);
    for k in 0..24 {
        let th = k as f64 * 15.0;
        let rep = cam_report(&asm, "cam1", &pose, Some(th), None).unwrap();
        let got = rep.at.unwrap().follower;
        assert!((got - psi(th)).abs() < 0.01, "{th}°: {got} vs {}", psi(th));
    }
    let rep = cam_report(&asm, "cam1", &pose, Some(th45), None).unwrap();
    assert!((rep.at.unwrap().follower + 45.0).abs() < 0.01);
    assert_eq!(rep.unit, "deg");
    assert!(rep.stroke > 60.0, "swing {}", rep.stroke);
    let stops = rep.stops.unwrap();
    let up = stops[0].unwrap();
    assert!(up > 90.0 && up < th45, "stopped at {up}°");

    // Within the limit the cam turns.
    let r = animate_mate(&asm, "drive", 60.0).unwrap();
    assert_ne!(r.status, Status::Conflicting, "{:?}", r.relations);
    assert!((value(&r, "pivot") - psi(60.0)).abs() < 0.01);

    // The pose that needs −45° is refused, naming the angle and the limit.
    let r = animate_mate(&asm, "drive", th45).unwrap();
    assert_eq!(r.status, Status::Conflicting);
    let rel = &r.relations[0];
    assert_eq!(rel.status, MateStatus::Unsatisfied);
    assert!(rel.message.is_some());
    // The tools explain it at the solved pose: the value demanded, the angle and the limit.
    let solved = apply_result(&asm, &r);
    let msg = cam_explain(&solved, "cam1", value(&r, "drive"), value(&r, "pivot")).unwrap();
    assert!(
        msg.contains("pivot = -45.0°") && msg.contains("-30…30°"),
        "{msg}"
    );
    assert!(msg.contains(&format!("drive = {th45:.1}°")), "{msg}");
}

fn crate_wrap(a: f64) -> f64 {
    gc_assembly::math::wrap(a)
}

#[test]
fn profiles_that_cannot_work_are_refused_with_the_angle() {
    let o = [0.0; 3];
    // A hook: the edge from 90° back to 45° at a larger radius puts three crossings on the rays between.
    let pts = [
        polar(20.0, 0.0),
        polar(20.0, 90.0),
        polar(35.0, 45.0),
        polar(35.0, 180.0),
        polar(20.0, 270.0),
    ];
    let hook: Vec<ProfileSeg> = (0..pts.len())
        .map(|i| ProfileSeg::Line {
            a: pts[i],
            b: pts[(i + 1) % pts.len()],
        })
        .collect();
    match CamProfile::from_segments(&hook, o, Z, None) {
        Err(CamError::NotStarShaped { angle, crossings }) => {
            assert!((45.0..90.0).contains(&angle), "{angle}");
            assert!(crossings >= 2, "{crossings}");
        }
        other => panic!("{other:?}"),
    }
    let e = CamProfile::from_segments(&hook, o, Z, None)
        .unwrap_err()
        .to_string();
    assert!(e.contains("°") && e.contains("star-shaped"), "{e}");

    // Open: drop one edge.
    match CamProfile::from_segments(&hook[..4], o, Z, None) {
        Err(CamError::NotClosed { gap, angle }) => {
            assert!(gap > 10.0 && (0.0..360.0).contains(&angle))
        }
        other => panic!("{other:?}"),
    }
    // Not planar: one corner lifted 2 mm along the axis.
    let mut lifted = hook.clone();
    if let ProfileSeg::Line { b, .. } = &mut lifted[0] {
        b[2] = 2.0;
    }
    if let ProfileSeg::Line { a, .. } = &mut lifted[1] {
        a[2] = 2.0;
    }
    let e = CamProfile::from_segments(&lifted, o, Z, None).unwrap_err();
    assert!(
        matches!(e, CamError::NotPlanar(_)) && e.to_string().contains("90.0°"),
        "{e}"
    );
    // The axis outside the profile.
    let e = CamProfile::from_segments(&circle([30.0, 0.0, 0.0], 10.0), o, Z, None).unwrap_err();
    assert!(matches!(e, CamError::AxisOutside { .. }), "{e}");
    // A follower whose axis runs above the cam plate.
    let mut asm = mechanism(None);
    let mut s = setup(
        "slide",
        CamFollowerKind::Translating,
        circle([E, 0.0, 0.0], R),
    );
    // A 6 mm plate lifted 2 mm above the rod's plane.
    s.cam_box = Some([[-30.0, -30.0, 2.0], [30.0, 30.0, 8.0]]);
    let e = cam_relation(&asm, &s).unwrap_err().to_string();
    assert!(e.contains("does not intersect the cam plane"), "{e}");
    // A rod tilted out of the cam plane.
    asm.connectors[2].z_axis = [0.9, 0.0, 0.43588989435406733];
    asm.connectors[2].x_axis = [-0.43588989435406733, 0.0, 0.9];
    asm.connectors[3] = asm.connectors[2].clone();
    asm.connectors[3].id = "r_rod".into();
    asm.connectors[3].instance = "rod".into();
    s.cam_box = None;
    let e = cam_relation(&asm, &s).unwrap_err().to_string();
    assert!(e.contains("tilted 25.8°"), "{e}");

    // All segments shorter than JOIN_TOL must return CamError::Empty, not panic on loops[0].
    let tiny = vec![
        ProfileSeg::Line {
            a: [10.0, 0.0, 0.0],
            b: [10.0 + 1e-6, 0.0, 0.0],
        },
        ProfileSeg::Line {
            a: [10.0 + 1e-6, 0.0, 0.0],
            b: [10.0, 0.0, 0.0],
        },
    ];
    assert!(matches!(
        CamProfile::from_segments(&tiny, o, Z, None),
        Err(CamError::Empty)
    ));

    // 90°-tilted arcs (including vectors whose cross-product norm rounds > 1.0) and
    // zero-normal arcs must be rejected as NotPlanar, never bypassing via NaN.
    for normal in [
        [1.0, 0.0, 0.0],
        [1.0, 2.0, 0.0],
        [3.0, 4.0, 0.0],
        [0.0, 0.0, 0.0],
    ] {
        let tilted = vec![ProfileSeg::Circle {
            center: [0.0, 0.0, 0.0],
            radius: 20.0,
            normal,
        }];
        let err = CamProfile::from_segments(&tilted, o, Z, None).unwrap_err();
        assert!(
            matches!(err, CamError::NotPlanar(_)),
            "normal={normal:?} expected NotPlanar, got {err:?}"
        );
    }
}

fn pose(axis: [f64; 3], deg: f64, t: [f64; 3]) -> Transform {
    Frame {
        r: rot_axis(V3::from(axis).normalize(), deg.to_radians()),
        o: V3::from(t),
    }
    .to_transform()
}

#[test]
fn as_built_joint_reproduces_the_placement() {
    let ta = pose([1.0, 2.0, 3.0], 37.0, [10.0, -4.0, 7.5]);
    let rel = pose([-2.0, 0.5, 1.0], 71.0, [3.25, 18.0, -6.0]);
    let tb = Frame::from_transform(&ta)
        .mul(&Frame::from_transform(&rel))
        .to_transform();
    for kind in [MateKind::Fastened, MateKind::Revolute, MateKind::Slider] {
        let mut asm = Assembly::default();
        asm.instances.push(inst("a", ta, true));
        asm.instances.push(inst("b", tb, false));
        let [ca, cb] = as_built_connectors(&asm, "a", "b", None, ["ca", "cb"]).unwrap();
        asm.connectors.extend([ca, cb]);
        asm.mates.push(mate("j", kind, "ca", "cb"));
        // Met as it stands, reading 0.
        let r = solve(&asm);
        assert_ne!(r.status, Status::Conflicting);
        let same = |t: &Transform| t.iter().zip(&tb).all(|(p, q)| (p - q).abs() < 1e-9);
        assert!(same(r.transform("b").unwrap()), "{kind:?} moved b");
        for v in &r.mate("j").unwrap().values {
            assert!(v.value.abs() < 1e-9, "{kind:?} reads {v:?}");
        }
        // Knocked away and brought back by the joint (driven to 0 where it moves).
        asm.instances[1].transform = Frame::from_transform(&tb)
            .mul(&Frame {
                r: rot_axis(V3::new(0.3, -0.2, 0.9).normalize(), 0.2),
                o: V3::new(0.7, -0.4, 1.1),
            })
            .to_transform();
        let r = if kind == MateKind::Fastened {
            solve(&asm)
        } else {
            animate_mate(&asm, "j", 0.0).unwrap()
        };
        assert!(
            same(r.transform("b").unwrap()),
            "{kind:?}: {:?}",
            r.transform("b")
        );
    }
}

#[test]
fn motion_link_follows_a_recorded_table() {
    let mut asm = mechanism(None);
    // The harmonic cam measured every 10°: the rod's lift from 25 mm.
    let a: Vec<f64> = (0..36).map(|i| i as f64 * 10.0).collect();
    let b: Vec<f64> = a.iter().map(|&th| harmonic(th) - 25.0).collect();
    asm.relations.push(Relation {
        id: "link".into(),
        name: "Link".into(),
        kind: RelationKind::MotionLink {
            a,
            b,
            period: Some(360.0),
            cycle_step: None,
        },
        mate_a: "drive".into(),
        mate_b: "slide".into(),
        reverse: false,
        suppressed: false,
    });
    let r = solve(&asm);
    assert_ne!(r.status, Status::Conflicting);
    for th in [20.0, 45.0, 135.0, 355.0] {
        let r = animate_mate(&asm, "drive", th).unwrap();
        let want = if th == 355.0 {
            // Between the last sample (350°) and the first, one period on.
            0.5 * (harmonic(350.0) - 25.0) + 0.5 * (harmonic(0.0) - 25.0)
        } else {
            let (a, b) = (
                (th / 10.0f64).floor() * 10.0,
                (th / 10.0f64).floor() * 10.0 + 10.0,
            );
            let f = (th - a) / 10.0;
            (harmonic(a) - 25.0) * (1.0 - f) + (harmonic(b) - 25.0) * f
        };
        assert!(
            (value(&r, "slide") - want).abs() < 1e-6,
            "{th}: {}",
            value(&r, "slide")
        );
    }
}

fn rotary_pair() -> Assembly {
    let mut asm = Assembly::default();
    asm.instances.push(inst("base", IDENTITY, true));
    asm.instances.push(inst("crank", IDENTITY, false));
    asm.instances.push(inst("wheel", IDENTITY, false));
    asm.connectors
        .push(conn("bc", "base", [50.8, 0.0, 0.0], X, Z));
    asm.connectors
        .push(conn("c0", "crank", [0.0, 0.0, 0.0], X, Z));
    asm.connectors
        .push(conn("bw", "base", [0.0, 0.0, 0.0], X, Z));
    asm.connectors
        .push(conn("w0", "wheel", [0.0, 0.0, 0.0], X, Z));
    asm.mates
        .push(mate("drive", MateKind::Revolute, "bc", "c0"));
    asm.mates
        .push(mate("geneva", MateKind::Revolute, "bw", "w0"));
    asm
}

fn wrap_deg(d: f64) -> f64 {
    (d + 180.0).rem_euclid(360.0) - 180.0
}

#[test]
fn geneva_indexes_one_slot_per_turn_and_dwells_between() {
    let mut asm = rotary_pair();
    asm.relations.push(Relation {
        id: "gen".into(),
        name: "Geneva 6".into(),
        kind: RelationKind::Geneva {
            slots: 6,
            crank_ratio: None,
            phase: 0.0,
            offset: 0.0,
        },
        mate_a: "drive".into(),
        mate_b: "geneva".into(),
        reverse: true,
        suppressed: false,
    });
    let r = solve(&asm);
    assert_ne!(r.status, Status::Conflicting);
    assert!((wrap_deg(value(&r, "geneva"))).abs() < 1e-6);

    // Check mid-index, exit, dwell, and 7 full turns (420° output = 60° mod 360°).
    let checks = [
        (0.0, 0.0),
        (30.0, -23.793977),
        (60.0, -30.0),
        (120.0, -30.0),
        (180.0, -30.0),
        (300.0, -30.0),
        (360.0, -60.0),
        (720.0, -120.0),
        (2160.0, 0.0),
        (2520.0, -60.0),
    ];
    for (drive_deg, want_deg) in checks {
        let r = animate_mate(&asm, "drive", drive_deg).unwrap();
        let got = value(&r, "geneva");
        assert!(
            wrap_deg(got - want_deg).abs() < 1e-4,
            "at drive {drive_deg}°: got {got}°, want {want_deg}°"
        );
    }
}

#[test]
fn motion_link_with_cycle_step_advances_across_turns() {
    let mut asm = rotary_pair();
    // Linear ramp 0..180° -> 0..60°, dwell 180..360° -> 60°, cycle_step = 60° per 360° turn.
    asm.relations.push(Relation {
        id: "link".into(),
        name: "Indexed link".into(),
        kind: RelationKind::MotionLink {
            a: vec![0.0, 180.0, 350.0],
            b: vec![0.0, 60.0, 60.0],
            period: Some(360.0),
            cycle_step: Some(60.0),
        },
        mate_a: "drive".into(),
        mate_b: "geneva".into(),
        reverse: false,
        suppressed: false,
    });
    for (drive_deg, want_deg) in [
        (0.0, 0.0),
        (90.0, 30.0),
        (355.0, 60.0),
        (450.0, 90.0),
        (720.0, 120.0),
    ] {
        let r = animate_mate(&asm, "drive", drive_deg).unwrap();
        let got = value(&r, "geneva");
        assert!(
            wrap_deg(got - want_deg).abs() < 1e-4,
            "at drive {drive_deg}°: got {got}°, want {want_deg}°"
        );
    }
}
