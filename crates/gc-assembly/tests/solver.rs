use gc_assembly::math::{rot_axis, Frame, V3};
use gc_assembly::*;

// ------------------------------------------------------------ helpers

fn pose(deg_z: f64, t: [f64; 3]) -> Transform {
    Frame {
        r: rot_axis(V3::z(), deg_z.to_radians()),
        o: V3::from(t),
    }
    .to_transform()
}

fn pose_axis(axis: [f64; 3], deg: f64, t: [f64; 3]) -> Transform {
    Frame {
        r: rot_axis(V3::from(axis), deg.to_radians()),
        o: V3::from(t),
    }
    .to_transform()
}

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

fn conn_z(id: &str, instance: &str, origin: [f64; 3]) -> MateConnector {
    conn(id, instance, origin, [1.0, 0.0, 0.0], [0.0, 0.0, 1.0])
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

fn xf(t: &Transform, p: [f64; 3]) -> [f64; 3] {
    let v = Frame::from_transform(t).point(V3::from(p));
    [v.x, v.y, v.z]
}

fn close(a: [f64; 3], b: [f64; 3], tol: f64) -> bool {
    (0..3).all(|i| (a[i] - b[i]).abs() < tol)
}

fn rot_of(t: &Transform) -> f64 {
    // Rotation about world z of the instance's x axis.
    t[4].atan2(t[0]).to_degrees()
}

/// Ground (fixed, identity) plus one movable part `p` at `t`, with connector
/// `g` on the ground at `g_origin` and `c` at the part origin.
fn ground_and_part(kind: MateKind, t: Transform) -> Assembly {
    Assembly {
        instances: vec![inst("ground", IDENTITY, true), inst("p", t, false)],
        connectors: vec![
            conn_z("g", "ground", [10.0, 0.0, 0.0]),
            conn_z("c", "p", [0.0, 0.0, 0.0]),
        ],
        mates: vec![mate("m", kind, "g", "c")],
        ..Default::default()
    }
}

fn perturbed() -> Transform {
    pose_axis([0.3, -0.2, 1.0], 7.0, [11.0, 0.4, -0.3])
}

fn value(r: &SolveResult, mate: &str, dof: Dof) -> f64 {
    r.mate(mate)
        .unwrap()
        .values
        .iter()
        .find(|v| v.dof == dof)
        .unwrap()
        .value
}

// ------------------------------------------------------------ basic mates

#[test]
fn fastened_child_follows_ground() {
    let mut asm = ground_and_part(MateKind::Fastened, perturbed());
    let r = solve(&asm);
    assert_eq!(r.status, Status::FullyConstrained, "{r:?}");
    assert_eq!(r.dof, 0);
    assert_eq!(r.instance_dof["p"], 0);
    let t = r.transforms["p"];
    assert!(close(xf(&t, [0.0; 3]), [10.0, 0.0, 0.0], 1e-8));
    assert!(close(xf(&t, [1.0, 0.0, 0.0]), [11.0, 0.0, 0.0], 1e-8));

    // Move the ground: the child follows.
    asm.instances[0].transform = pose_axis([1.0, 1.0, 0.0], 30.0, [5.0, -2.0, 7.0]);
    let r2 = solve(&apply_result(&asm, &r).clone_with_ground(&asm));
    let g = asm.instances[0].transform;
    let t = r2.transforms["p"];
    for p in [[0.0, 0.0, 0.0], [1.0, 2.0, 3.0]] {
        let want = xf(&g, [10.0 + p[0], p[1], p[2]]);
        assert!(close(xf(&t, p), want, 1e-7), "{:?} vs {want:?}", xf(&t, p));
    }
}

trait WithGround {
    fn clone_with_ground(&self, src: &Assembly) -> Assembly;
}
impl WithGround for Assembly {
    /// Copy of `self` with the ground transform taken from `src`.
    fn clone_with_ground(&self, src: &Assembly) -> Assembly {
        let mut a = self.clone();
        a.instances[0].transform = src.instances[0].transform;
        a
    }
}

#[test]
fn lock_is_fastened() {
    let r = solve(&ground_and_part(MateKind::Lock, perturbed()));
    assert_eq!(r.dof, 0);
    assert_eq!(r.status, Status::FullyConstrained);
}

#[test]
fn revolute_one_dof_and_animate() {
    let asm = ground_and_part(
        MateKind::Revolute,
        pose_axis([1.0, 0.0, 0.0], 5.0, [10.3, 0.2, 0.1]),
    );
    let r = solve(&asm);
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    assert_eq!(r.dof, 1);
    assert_eq!(r.instance_dof["p"], 1);
    let solved = apply_result(&asm, &r);
    let angle0 = value(&r, "m", Dof::Rz);
    assert!(angle0.abs() < 1e-6, "{angle0}");

    let a = animate_mate(&solved, "m", 90.0).unwrap();
    assert!(a.max_residual < 1e-8);
    let t = a.transforms["p"];
    assert!(
        close(xf(&t, [5.0, 0.0, 0.0]), [10.0, 5.0, 0.0], 1e-7),
        "{:?}",
        xf(&t, [5.0, 0.0, 0.0])
    );
    assert!((value(&a, "m", Dof::Rz) - 90.0).abs() < 1e-6);
}

#[test]
fn slider_one_dof() {
    let asm = ground_and_part(MateKind::Slider, perturbed());
    let r = solve(&asm);
    assert_eq!(r.dof, 1, "{r:?}");
    let a = animate_mate(&apply_result(&asm, &r), "m", 25.0).unwrap();
    let t = a.transforms["p"];
    assert!(close(xf(&t, [0.0; 3]), [10.0, 0.0, 25.0], 1e-7));
    assert!(close(xf(&t, [1.0, 0.0, 0.0]), [11.0, 0.0, 25.0], 1e-7));
}

fn dof_of(kind: MateKind) -> (usize, Status) {
    let r = solve(&ground_and_part(kind, perturbed()));
    assert!(r.max_residual < 1e-7, "{kind:?}: {r:?}");
    (r.instance_dof["p"], r.status)
}

#[test]
fn dof_per_mate_kind() {
    use MateKind::*;
    for (k, want) in [
        (Fastened, 0),
        (Lock, 0),
        (Revolute, 1),
        (Slider, 1),
        (Cylindrical, 2),
        (Concentric, 2),
        (PinSlot, 2),
        (Planar, 3),
        (Ball, 3),
        (Coincident, 3),
        (Parallel, 4),
        (Universal, 2),
        (Tangent, 5),
        (Distance, 5),
        (Perpendicular, 5),
        (Width, 5),
    ] {
        let (d, s) = dof_of(k);
        assert_eq!(d, want, "{k:?}");
        assert_eq!(k.free_dofs().len(), want, "{k:?} table");
        let expect = if want == 0 {
            Status::FullyConstrained
        } else {
            Status::UnderConstrained
        };
        assert_eq!(s, expect, "{k:?}");
    }
}

#[test]
fn angle_mate() {
    let mut asm = ground_and_part(MateKind::Angle, perturbed());
    asm.mates[0].angle_offset = 30.0;
    let r = solve(&asm);
    assert!(r.max_residual < 1e-8);
    assert_eq!(r.dof, 5);
    let t = r.transforms["p"];
    let z = Frame::from_transform(&t).r.column(2).into_owned();
    assert!((z.z.acos().to_degrees() - 30.0).abs() < 1e-6);
}

#[test]
fn planar_ball_pinslot_cylindrical_motion() {
    // Planar: a point moves only in the ground connector plane.
    let asm = ground_and_part(MateKind::Planar, perturbed());
    let r = solve(&asm);
    assert!(xf(&r.transforms["p"], [3.0, 4.0, 0.0])[2].abs() < 1e-8);
    // Ball: the connector origin coincides with the ground point.
    let r = solve(&ground_and_part(MateKind::Ball, perturbed()));
    assert!(close(
        xf(&r.transforms["p"], [0.0; 3]),
        [10.0, 0.0, 0.0],
        1e-8
    ));
    // Pin-slot: origin on the ground x axis line through (10,0,0).
    let asm = ground_and_part(MateKind::PinSlot, perturbed());
    let r = solve(&asm);
    let o = xf(&r.transforms["p"], [0.0; 3]);
    assert!(o[1].abs() < 1e-8 && o[2].abs() < 1e-8);
    let a = animate_mate_dof(
        &apply_result(&asm, &r),
        "m",
        Some(Dof::Tx),
        7.0,
        &SolveOptions::default(),
    )
    .unwrap();
    assert!(close(
        xf(&a.transforms["p"], [0.0; 3]),
        [17.0, 0.0, 0.0],
        1e-7
    ));
    // Cylindrical: two independent values.
    let asm = ground_and_part(MateKind::Cylindrical, perturbed());
    let r = solve(&asm);
    let a = animate_mate(&apply_result(&asm, &r), "m", 4.0).unwrap(); // primary = tz
    assert!((xf(&a.transforms["p"], [0.0; 3])[2] - 4.0).abs() < 1e-7);
}

#[test]
fn recovers_from_flipped_start() {
    // Connector z axes start exactly antiparallel (the alignment residual's
    // singular maximum), and also 180° apart about z for the fastened case.
    for kind in [
        MateKind::Revolute,
        MateKind::Fastened,
        MateKind::Planar,
        MateKind::Cylindrical,
    ] {
        for t in [
            pose_axis([1.0, 0.0, 0.0], 180.0, [10.0, 0.0, 0.0]),
            pose_axis([0.0, 0.0, 1.0], 180.0, [12.0, 1.0, 0.0]),
            pose_axis([1.0, 1.0, 0.0], 180.0, [3.0, -4.0, 5.0]),
        ] {
            let r = solve(&ground_and_part(kind, t));
            assert!(r.max_residual < 1e-8, "{kind:?}: {}", r.max_residual);
            let z = Frame::from_transform(&r.transforms["p"])
                .r
                .column(2)
                .into_owned();
            assert!((z - V3::z()).norm() < 1e-8, "{kind:?}");
        }
    }
}

#[test]
fn parallel_keeps_axes_parallel() {
    let r = solve(&ground_and_part(MateKind::Parallel, perturbed()));
    let z = Frame::from_transform(&r.transforms["p"])
        .r
        .column(2)
        .into_owned();
    assert!((z - V3::z()).norm() < 1e-8);
    assert_eq!(r.instance_dof["p"], 4);
}

#[test]
fn flip_and_offset() {
    let mut asm = ground_and_part(MateKind::Fastened, perturbed());
    asm.mates[0].flip = true;
    asm.mates[0].offset = [0.0, 0.0, 5.0];
    asm.mates[0].angle_offset = 90.0;
    let r = solve(&asm);
    assert!(r.max_residual < 1e-8, "{r:?}");
    let t = r.transforms["p"];
    assert!(close(xf(&t, [0.0; 3]), [10.0, 0.0, 5.0], 1e-8));
    // z flipped, x rotated 90° about the ground z.
    assert!(close(xf(&t, [0.0, 0.0, 1.0]), [10.0, 0.0, 4.0], 1e-8));
    assert!(close(xf(&t, [1.0, 0.0, 0.0]), [10.0, 1.0, 5.0], 1e-8));
}

// ------------------------------------------------------------ relations

fn two_revolutes() -> Assembly {
    Assembly {
        instances: vec![
            inst("ground", IDENTITY, true),
            inst("ga", pose(0.0, [0.0, 0.0, 0.0]), false),
            inst("gb", pose(0.0, [30.0, 0.0, 0.0]), false),
        ],
        connectors: vec![
            conn_z("g1", "ground", [0.0, 0.0, 0.0]),
            conn_z("g2", "ground", [30.0, 0.0, 0.0]),
            conn_z("ca", "ga", [0.0, 0.0, 0.0]),
            conn_z("cb", "gb", [0.0, 0.0, 0.0]),
        ],
        mates: vec![
            mate("ra", MateKind::Revolute, "g1", "ca"),
            mate("rb", MateKind::Revolute, "g2", "cb"),
        ],
        ..Default::default()
    }
}

#[test]
fn gear_relation() {
    let mut asm = two_revolutes();
    asm.relations.push(Relation {
        id: "gear".into(),
        name: String::new(),
        kind: RelationKind::Gear { ratio: 2.0 },
        mate_a: "ra".into(),
        mate_b: "rb".into(),
        reverse: true,
        suppressed: false,
    });
    let r = solve(&asm);
    assert_eq!(r.dof, 1, "{r:?}");
    assert_eq!(r.relations[0].status, MateStatus::Satisfied);
    // F27: each gear still turns on its own revolute; the relation is not a mate holding it.
    assert_eq!(r.instance_local_dof["ga"], 1, "{:?}", r.instance_local_dof);
    assert_eq!(r.instance_local_dof["gb"], 1, "{:?}", r.instance_local_dof);
    let a = animate_mate(&asm, "ra", 30.0).unwrap();
    assert!(a.max_residual < 1e-8, "{a:?}");
    assert!((rot_of(&a.transforms["ga"]) - 30.0).abs() < 1e-6);
    assert!(
        (rot_of(&a.transforms["gb"]) + 60.0).abs() < 1e-6,
        "{}",
        rot_of(&a.transforms["gb"])
    );
    assert!((value(&a, "rb", Dof::Rz) + 60.0).abs() < 1e-6);
    // Keep going past ±180° in steps: relations follow the unwrapped values.
    let mut cur = apply_result(&asm, &a);
    for step in 1..=6 {
        let r = animate_mate(&cur, "ra", 30.0 + 30.0 * step as f64).unwrap();
        cur = apply_result(&cur, &r);
    }
    // A at 210°, B at −420° ≡ −60°.
    assert!((rot_of(&cur.instances[1].transform) - -150.0).abs() < 1e-5);
    assert!((rot_of(&cur.instances[2].transform) - -60.0).abs() < 1e-5);
}

#[test]
fn rack_and_pinion() {
    let mut asm = Assembly {
        instances: vec![
            inst("ground", IDENTITY, true),
            inst("pinion", IDENTITY, false),
            inst("rack", pose(0.0, [0.0, -10.0, 0.0]), false),
        ],
        connectors: vec![
            conn_z("g1", "ground", [0.0, 0.0, 0.0]),
            conn(
                "g2",
                "ground",
                [0.0, -10.0, 0.0],
                [0.0, 1.0, 0.0],
                [1.0, 0.0, 0.0],
            ),
            conn_z("cp", "pinion", [0.0, 0.0, 0.0]),
            conn(
                "cr",
                "rack",
                [0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [1.0, 0.0, 0.0],
            ),
        ],
        mates: vec![
            mate("rev", MateKind::Revolute, "g1", "cp"),
            mate("sl", MateKind::Slider, "g2", "cr"),
        ],
        ..Default::default()
    };
    asm.relations.push(Relation {
        id: "rp".into(),
        name: String::new(),
        kind: RelationKind::RackPinion {
            distance_per_rev: std::f64::consts::TAU * 10.0,
        },
        mate_a: "rev".into(),
        mate_b: "sl".into(),
        reverse: false,
        suppressed: false,
    });
    let a = animate_mate(&asm, "rev", 90.0).unwrap();
    assert!(a.max_residual < 1e-8);
    let x = xf(&a.transforms["rack"], [0.0; 3])[0];
    assert!((x - 10.0 * std::f64::consts::FRAC_PI_2).abs() < 1e-6, "{x}");
    // Driving the rack turns the pinion back.
    let b = animate_mate(&apply_result(&asm, &a), "sl", 0.0).unwrap();
    assert!(rot_of(&b.transforms["pinion"]).abs() < 1e-6);
}

#[test]
fn screw_relation() {
    let mut asm = ground_and_part(MateKind::Cylindrical, pose(0.0, [10.0, 0.0, 0.0]));
    asm.relations.push(Relation {
        id: "screw".into(),
        name: String::new(),
        kind: RelationKind::Screw { pitch: 2.0 },
        mate_a: "m".into(),
        mate_b: String::new(),
        reverse: false,
        suppressed: false,
    });
    let r = solve(&asm);
    assert_eq!(r.dof, 1, "{r:?}");
    let a = animate_mate_dof(&asm, "m", Some(Dof::Rz), 180.0, &SolveOptions::default()).unwrap();
    assert!((xf(&a.transforms["p"], [0.0; 3])[2] - 1.0).abs() < 1e-7);
    assert!((value(&a, "m", Dof::Tz) - 1.0).abs() < 1e-7);
}

#[test]
fn linear_relation() {
    let mut asm = Assembly {
        instances: vec![
            inst("ground", IDENTITY, true),
            inst("a", IDENTITY, false),
            inst("b", pose(0.0, [20.0, 0.0, 0.0]), false),
        ],
        connectors: vec![
            conn_z("g1", "ground", [0.0, 0.0, 0.0]),
            conn_z("g2", "ground", [20.0, 0.0, 0.0]),
            conn_z("ca", "a", [0.0, 0.0, 0.0]),
            conn_z("cb", "b", [0.0, 0.0, 0.0]),
        ],
        mates: vec![
            mate("sa", MateKind::Slider, "g1", "ca"),
            mate("sb", MateKind::Slider, "g2", "cb"),
        ],
        ..Default::default()
    };
    asm.relations.push(Relation {
        id: "lin".into(),
        name: String::new(),
        kind: RelationKind::Linear { ratio: 0.5 },
        mate_a: "sa".into(),
        mate_b: "sb".into(),
        reverse: true,
        suppressed: false,
    });
    let a = animate_mate(&asm, "sa", 10.0).unwrap();
    assert!((xf(&a.transforms["b"], [0.0; 3])[2] + 5.0).abs() < 1e-7);
}

// ------------------------------------------------------------ limits

#[test]
fn limits_clamp() {
    let mut asm = ground_and_part(MateKind::Slider, pose(0.0, [10.0, 0.0, 0.0]));
    asm.mates[0].limits.push(Limit {
        dof: Dof::Tz,
        min: Some(0.0),
        max: Some(20.0),
    });
    // Drag far beyond the limit.
    let r = drag(
        &asm,
        "p",
        &DragTarget::Point {
            grab: [0.0; 3],
            target: [10.0, 0.0, 50.0],
        },
        true,
    )
    .unwrap();
    let z = xf(&r.transforms["p"], [0.0; 3])[2];
    assert!((z - 20.0).abs() < 1e-7, "{z}");
    assert_eq!(r.mate("m").unwrap().at_limit, vec![Dof::Tz]);
    assert_eq!(r.dof, 1, "a DOF on its limit still counts as free");
    // Within the limits nothing is clamped.
    let r = drag(
        &asm,
        "p",
        &DragTarget::Point {
            grab: [0.0; 3],
            target: [10.0, 0.0, 12.0],
        },
        false,
    )
    .unwrap();
    assert!((xf(&r.transforms["p"], [0.0; 3])[2] - 12.0).abs() < 1e-6);
    assert!(r.mate("m").unwrap().at_limit.is_empty());

    // Animating a revolute past its limit stops at the limit.
    let mut asm = ground_and_part(MateKind::Revolute, pose(0.0, [10.0, 0.0, 0.0]));
    asm.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(-45.0),
        max: Some(45.0),
    });
    let a = animate_mate(&asm, "m", 90.0).unwrap();
    assert!((rot_of(&a.transforms["p"]) - 45.0).abs() < 1e-6);
}

#[test]
fn limits_with_relation() {
    // Gear B limited to ±30°: driving A to 30° (B would go −60°) holds B at
    // −30°, so A cannot follow and the relation (or drive) is in conflict.
    let mut asm = two_revolutes();
    asm.mates[1].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(-30.0),
        max: Some(30.0),
    });
    asm.relations.push(Relation {
        id: "gear".into(),
        name: String::new(),
        kind: RelationKind::Gear { ratio: 2.0 },
        mate_a: "ra".into(),
        mate_b: "rb".into(),
        reverse: true,
        suppressed: false,
    });
    let a = animate_mate(&asm, "ra", 10.0).unwrap();
    assert!((rot_of(&a.transforms["gb"]) + 20.0).abs() < 1e-6);
    let a = animate_mate(&asm, "ra", 30.0).unwrap();
    assert!((rot_of(&a.transforms["gb"]) + 30.0).abs() < 1e-6);
    assert_eq!(a.status, Status::Conflicting);
}

// ------------------------------------------------------------ four-bar

const L_CRANK: f64 = 20.0;
const L_COUPLER: f64 = 70.0;
const L_ROCKER: f64 = 50.0;
const GROUND: f64 = 60.0;

/// (A, B, rocker angle) for crank angle θ (upper branch).
fn four_bar_pose(theta_deg: f64) -> ([f64; 2], [f64; 2], f64) {
    let th = theta_deg.to_radians();
    let a = [L_CRANK * th.cos(), L_CRANK * th.sin()];
    let o4 = [GROUND, 0.0];
    let d = ((o4[0] - a[0]).powi(2) + (o4[1] - a[1]).powi(2)).sqrt();
    let l = (L_COUPLER.powi(2) - L_ROCKER.powi(2) + d * d) / (2.0 * d);
    let h = (L_COUPLER.powi(2) - l * l).sqrt();
    let ex = [(o4[0] - a[0]) / d, (o4[1] - a[1]) / d];
    let b = [a[0] + l * ex[0] - h * ex[1], a[1] + l * ex[1] + h * ex[0]];
    let phi = (b[1] - o4[1]).atan2(b[0] - o4[0]).to_degrees();
    (a, b, phi)
}

fn four_bar(theta_deg: f64, jitter: f64) -> Assembly {
    let (a, b, phi) = four_bar_pose(theta_deg);
    let cpl = (b[1] - a[1]).atan2(b[0] - a[0]).to_degrees();
    Assembly {
        instances: vec![
            inst("ground", IDENTITY, true),
            inst("crank", pose(theta_deg + jitter, [0.0, 0.0, 0.0]), false),
            inst(
                "coupler",
                pose(cpl - jitter, [a[0] + jitter, a[1], jitter]),
                false,
            ),
            inst(
                "rocker",
                pose(phi + 2.0 * jitter, [GROUND, jitter, 0.0]),
                false,
            ),
        ],
        connectors: vec![
            conn_z("o2", "ground", [0.0, 0.0, 0.0]),
            conn_z("o4", "ground", [GROUND, 0.0, 0.0]),
            conn_z("k0", "crank", [0.0, 0.0, 0.0]),
            conn_z("k1", "crank", [L_CRANK, 0.0, 0.0]),
            conn_z("c0", "coupler", [0.0, 0.0, 0.0]),
            conn_z("c1", "coupler", [L_COUPLER, 0.0, 0.0]),
            conn_z("r0", "rocker", [0.0, 0.0, 0.0]),
            conn_z("r1", "rocker", [L_ROCKER, 0.0, 0.0]),
        ],
        mates: vec![
            mate("crank_pivot", MateKind::Revolute, "o2", "k0"),
            mate("crank_pin", MateKind::Revolute, "k1", "c0"),
            mate("rocker_pin", MateKind::Revolute, "c1", "r1"),
            mate("rocker_pivot", MateKind::Revolute, "o4", "r0"),
        ],
        ..Default::default()
    }
}

#[test]
fn four_bar_closes_and_animates() {
    let asm = four_bar(60.0, 1.5);
    let r = solve(&asm);
    assert!(r.max_residual < 1e-8, "{r:?}");
    assert_eq!(r.dof, 1, "{r:?}");
    // A planar loop of 3D revolutes is over-determined: the last mate is redundant.
    assert_eq!(r.status, Status::OverConstrained);
    assert_eq!(
        r.mate("rocker_pivot").unwrap().status,
        MateStatus::Redundant
    );
    for id in ["crank", "coupler", "rocker"] {
        assert_eq!(r.instance_dof[id], 1, "{id}");
    }
    let mut cur = apply_result(&asm, &r);
    let crank0 = value(&r, "crank_pivot", Dof::Rz);
    let mut theta = crank0;
    for _ in 0..12 {
        theta += 10.0;
        let a = animate_mate(&cur, "crank_pivot", theta).unwrap();
        assert!(a.max_residual < 1e-8);
        cur = apply_result(&cur, &a);
        let (_, b, phi) = four_bar_pose(theta);
        let rocker = &a.transforms["rocker"];
        let got = rot_of(rocker);
        assert!(
            (math::wrap((got - phi).to_radians())).abs() < 1e-6,
            "θ={theta}: rocker {got} vs {phi}"
        );
        assert!(close(
            xf(rocker, [L_ROCKER, 0.0, 0.0]),
            [b[0], b[1], 0.0],
            1e-6
        ));
    }
}

#[test]
fn four_bar_drag() {
    let asm = four_bar(60.0, 0.0);
    let r = solve(&asm);
    let cur = apply_result(&asm, &r);
    // Pull the crank tip toward (0, 30): the crank turns to 90°.
    let d = drag(
        &cur,
        "crank",
        &DragTarget::Point {
            grab: [L_CRANK, 0.0, 0.0],
            target: [0.0, 30.0, 0.0],
        },
        true,
    )
    .unwrap();
    assert!(d.max_residual < 1e-8, "{d:?}");
    let tip = xf(&d.transforms["crank"], [L_CRANK, 0.0, 0.0]);
    assert!(close(tip, [0.0, L_CRANK, 0.0], 1e-3), "{tip:?}");
    let (_, _, phi) = four_bar_pose(90.0);
    assert!((rot_of(&d.transforms["rocker"]) - phi).abs() < 1e-3);
}

// ------------------------------------------------------------ diagnostics

#[test]
fn conflicting_mates_detected() {
    let mut asm = ground_and_part(MateKind::Fastened, perturbed());
    asm.connectors
        .push(conn_z("g2", "ground", [20.0, 0.0, 0.0]));
    asm.mates.push(mate("m2", MateKind::Fastened, "g2", "c"));
    let r = solve(&asm);
    assert_eq!(r.status, Status::Conflicting);
    assert!(r.mates.iter().any(|m| m.status == MateStatus::Unsatisfied));
}

#[test]
fn redundant_mate_detected() {
    let mut asm = ground_and_part(MateKind::Revolute, perturbed());
    asm.connectors
        .push(conn_z("g2", "ground", [10.0, 0.0, 5.0]));
    asm.connectors.push(conn_z("c2", "p", [0.0, 0.0, 5.0]));
    asm.mates.push(mate("m2", MateKind::Concentric, "g2", "c2"));
    let r = solve(&asm);
    assert_eq!(r.status, Status::OverConstrained, "{r:?}");
    assert_eq!(r.mate("m").unwrap().status, MateStatus::Satisfied);
    assert_eq!(r.mate("m2").unwrap().status, MateStatus::Redundant);
    assert_eq!(r.dof, 1);
}

#[test]
fn invalid_and_suppressed() {
    let mut asm = ground_and_part(MateKind::Fastened, perturbed());
    asm.mates.push(mate("bad", MateKind::Fastened, "g", "nope"));
    let mut sup = mate("off", MateKind::Fastened, "g", "c");
    sup.suppressed = true;
    asm.mates.push(sup);
    let r = solve(&asm);
    assert_eq!(r.mate("bad").unwrap().status, MateStatus::Invalid);
    assert_eq!(r.mate("off").unwrap().status, MateStatus::Suppressed);
    assert_eq!(r.status, Status::FullyConstrained);
    assert!(!r.warnings.is_empty());
}

#[test]
fn groups_move_rigidly() {
    let mut asm = ground_and_part(MateKind::Fastened, perturbed());
    asm.instances.push(inst(
        "buddy",
        pose_axis([0.0, 1.0, 0.0], 20.0, [15.0, 3.0, 1.0]),
        false,
    ));
    asm.groups.push(Group {
        id: "g".into(),
        name: String::new(),
        instances: vec!["p".into(), "buddy".into()],
        suppressed: false,
    });
    let before = Frame::from_transform(&asm.instances[1].transform)
        .inverse()
        .mul(&Frame::from_transform(&asm.instances[2].transform));
    let r = solve(&asm);
    assert_eq!(r.instance_dof["buddy"], 0);
    let after = Frame::from_transform(&r.transforms["p"])
        .inverse()
        .mul(&Frame::from_transform(&r.transforms["buddy"]));
    assert!((before.r - after.r).norm() < 1e-9 && (before.o - after.o).norm() < 1e-9);
}

#[test]
fn unconstrained_part_has_six_dof() {
    let mut asm = ground_and_part(MateKind::Fastened, perturbed());
    asm.instances.push(inst("free", IDENTITY, false));
    let r = solve(&asm);
    assert_eq!(r.dof, 6);
    assert_eq!(r.instance_dof["free"], 6);
    assert_eq!(r.instance_dof["ground"], 0);
}

#[test]
fn json_roundtrip() {
    let mut asm = four_bar(60.0, 0.0);
    asm.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: None,
        max: Some(120.0),
    });
    asm.relations.push(Relation {
        id: "r".into(),
        name: String::new(),
        kind: RelationKind::Gear { ratio: 1.0 },
        mate_a: "crank_pivot".into(),
        mate_b: "rocker_pivot".into(),
        reverse: false,
        suppressed: false,
    });
    let s = serde_json::to_string(&asm).unwrap();
    assert!(s.contains("\"kind\":\"revolute\""));
    assert!(s.contains("\"type\":\"gear\""));
    let back: Assembly = serde_json::from_str(&s).unwrap();
    // Floats may differ in the last ulp after a JSON round trip.
    assert_eq!(
        (&back.mates, &back.relations, &back.connectors),
        (&asm.mates, &asm.relations, &asm.connectors)
    );
    for (a, b) in back.instances.iter().zip(&asm.instances) {
        assert!(a
            .transform
            .iter()
            .zip(b.transform)
            .all(|(x, y)| (x - y).abs() < 1e-14));
    }
    // Minimal JSON with defaults.
    let min: Assembly = serde_json::from_str(
        r#"{"instances":[{"id":"a","fixed":true},{"id":"b"}],
            "connectors":[{"id":"c1","instance":"a"},{"id":"c2","instance":"b","origin":[1,2,3]}],
            "mates":[{"id":"m","kind":"fastened","a":"c1","b":"c2"}]}"#,
    )
    .unwrap();
    let r = solve(&min);
    assert_eq!(r.status, Status::FullyConstrained);
    assert!(close(
        xf(&r.transforms["b"], [1.0, 2.0, 3.0]),
        [0.0; 3],
        1e-8
    ));
    let out = serde_json::to_value(&r).unwrap();
    assert_eq!(out["status"], "fully_constrained");
    assert_eq!(out["mates"][0]["status"], "satisfied");
}

// ------------------------------------------------------------ explode

#[test]
fn explode_steps() {
    let mut asm = ground_and_part(MateKind::Fastened, IDENTITY);
    asm.explode_steps.push(ExplodeStep {
        id: "s1".into(),
        instances: vec!["p".into()],
        translate: [0.0, 0.0, 10.0],
        rotate_axis: None,
        rotate_angle: None,
        rotate_origin: None,
    });
    asm.explode_steps.push(ExplodeStep {
        id: "s2".into(),
        instances: vec!["p".into()],
        translate: [0.0; 3],
        rotate_axis: Some([0.0, 0.0, 1.0]),
        rotate_angle: Some(90.0),
        rotate_origin: Some([0.0, 0.0, 0.0]),
    });
    let half = exploded_transforms(&asm, 0.5);
    assert!(close(xf(&half["p"], [0.0; 3]), [0.0, 0.0, 5.0], 1e-12));
    let full = exploded_transforms(&asm, 2.0);
    assert!(close(
        xf(&full["p"], [1.0, 0.0, 0.0]),
        [0.0, 1.0, 10.0],
        1e-12
    ));
    assert_eq!(full["ground"], IDENTITY);
}

// ------------------------------------------------------------ performance

/// 50 instances, 80 mates: a 49-link planar chain hinged to the ground,
/// with 31 extra planar mates to the ground (redundant, as users do).
fn big_chain() -> Assembly {
    let mut asm = Assembly::default();
    asm.instances.push(inst("ground", IDENTITY, true));
    asm.connectors.push(conn_z("g0", "ground", [0.0, 0.0, 0.0]));
    asm.connectors.push(conn_z("gp", "ground", [0.0, 0.0, 0.0]));
    for i in 1..50 {
        let id = format!("l{i}");
        // Gentle zig-zag so the chain is not singular.
        let ang = if i % 2 == 0 { 10.0 } else { -10.0 };
        let mut x = 0.0;
        let mut y = 0.0;
        for k in 1..i {
            let a = if k % 2 == 0 { 10.0f64 } else { -10.0 };
            x += 10.0 * a.to_radians().cos();
            y += 10.0 * a.to_radians().sin();
        }
        asm.instances.push(inst(&id, pose(ang, [x, y, 0.0]), false));
        asm.connectors
            .push(conn_z(&format!("{id}a"), &id, [0.0, 0.0, 0.0]));
        asm.connectors
            .push(conn_z(&format!("{id}b"), &id, [10.0, 0.0, 0.0]));
        let prev = if i == 1 {
            "g0".to_string()
        } else {
            format!("l{}b", i - 1)
        };
        asm.mates.push(mate(
            &format!("rev{i}"),
            MateKind::Revolute,
            &prev,
            &format!("{id}a"),
        ));
        if i <= 31 {
            asm.mates.push(mate(
                &format!("pl{i}"),
                MateKind::Planar,
                "gp",
                &format!("{id}a"),
            ));
        }
    }
    assert_eq!(asm.instances.len(), 50);
    assert_eq!(asm.mates.len(), 80);
    asm
}

#[test]
fn drag_performance() {
    let asm = big_chain();
    let t = std::time::Instant::now();
    let r = solve(&asm);
    let solve_ms = t.elapsed().as_secs_f64() * 1e3;
    assert!(r.max_residual < 1e-8, "{}", r.max_residual);
    assert_eq!(r.dof, 49);
    let solved = apply_result(&asm, &r);
    let end = xf(&r.transforms["l49"], [10.0, 0.0, 0.0]);

    let n = 20;
    let mut worst = 0.0f64;
    let mut total = 0.0;
    let mut cur = solved.clone();
    for k in 0..n {
        let target = [
            end[0] - 2.0 * (k + 1) as f64,
            end[1] + 3.0 * (k + 1) as f64,
            0.0,
        ];
        let t = std::time::Instant::now();
        let d = drag(
            &cur,
            "l49",
            &DragTarget::Point {
                grab: [10.0, 0.0, 0.0],
                target,
            },
            false,
        )
        .unwrap();
        let ms = t.elapsed().as_secs_f64() * 1e3;
        worst = worst.max(ms);
        total += ms;
        assert!(d.max_residual < 1e-8, "{}", d.max_residual);
        let got = xf(&d.transforms["l49"], [10.0, 0.0, 0.0]);
        assert!(close(got, target, 1e-3), "{got:?} vs {target:?}");
        cur = apply_result(&cur, &d);
    }
    let t = std::time::Instant::now();
    let a = drag(
        &cur,
        "l49",
        &DragTarget::Point {
            grab: [10.0, 0.0, 0.0],
            target: [end[0] - 45.0, end[1] + 62.0, 0.0],
        },
        true,
    )
    .unwrap();
    let analysed_ms = t.elapsed().as_secs_f64() * 1e3;
    assert_eq!(a.dof, 49);
    eprintln!(
        "assembly 50 instances / 80 mates: solve+analysis {solve_ms:.2} ms; drag (no analysis) mean {:.2} ms, worst {worst:.2} ms; drag + analysis {analysed_ms:.2} ms",
        total / n as f64
    );
    if !cfg!(debug_assertions) {
        let mean = total / n as f64;
        assert!(mean < 8.0, "drag too slow: {mean:.2} ms");
    }
}

// ------------------------------------------------------------ R5 additions

#[test]
fn belt_relation_turns_both_the_same_way() {
    let mut asm = two_revolutes();
    // 20-tooth driver, 40-tooth driven: ratio 0.5, same sense.
    asm.relations.push(Relation {
        id: "belt".into(),
        name: String::new(),
        kind: RelationKind::Belt {
            ratio: 0.5,
            teeth: Some([20, 40]),
        },
        mate_a: "ra".into(),
        mate_b: "rb".into(),
        reverse: false,
        suppressed: false,
    });
    let r = solve(&asm);
    assert_eq!(r.dof, 1, "{r:?}");
    let a = animate_mate(&asm, "ra", 60.0).unwrap();
    assert!(a.max_residual < 1e-8, "{a:?}");
    assert!((rot_of(&a.transforms["ga"]) - 60.0).abs() < 1e-6);
    assert!((rot_of(&a.transforms["gb"]) - 30.0).abs() < 1e-6);
    // Reverse counter-rotates, like a gear pair.
    asm.relations[0].reverse = true;
    let a = animate_mate(&asm, "ra", 60.0).unwrap();
    assert!((rot_of(&a.transforms["gb"]) + 30.0).abs() < 1e-6);
    // Teeth survive a JSON round trip; old relation JSON still parses.
    let s = serde_json::to_string(&asm.relations[0]).unwrap();
    assert!(
        s.contains(r#""type":"belt""#) && s.contains(r#""teeth":[20,40]"#),
        "{s}"
    );
    let back: Relation = serde_json::from_str(&s).unwrap();
    assert_eq!(back, asm.relations[0]);
    let bare: Relation = serde_json::from_str(
        r#"{"id":"b","kind":{"type":"belt","ratio":2},"mate_a":"ra","mate_b":"rb"}"#,
    )
    .unwrap();
    assert_eq!(
        bare.kind,
        RelationKind::Belt {
            ratio: 2.0,
            teeth: None
        }
    );
}

/// Ground, link 1 hinged to the ground at the origin, link 2 hinged to link 1 at x = 10.
fn two_link_chain() -> Assembly {
    Assembly {
        instances: vec![
            inst("ground", IDENTITY, true),
            inst("l1", IDENTITY, false),
            inst("l2", pose(0.0, [10.0, 0.0, 0.0]), false),
            inst("loose", pose(0.0, [50.0, 0.0, 0.0]), false),
        ],
        connectors: vec![
            conn_z("g", "ground", [0.0, 0.0, 0.0]),
            conn_z("l1a", "l1", [0.0, 0.0, 0.0]),
            conn_z("l1b", "l1", [10.0, 0.0, 0.0]),
            conn_z("l2a", "l2", [0.0, 0.0, 0.0]),
        ],
        mates: vec![
            mate("j1", MateKind::Revolute, "g", "l1a"),
            mate("j2", MateKind::Revolute, "l1b", "l2a"),
        ],
        ..Default::default()
    }
}

#[test]
fn instance_local_dof_counts_own_joint_only() {
    let mut asm = two_link_chain();
    let r = solve(&asm);
    assert_eq!(r.dof, 8, "{r:?}");
    assert_eq!(r.instance_dof["l2"], 2, "chain DOF unchanged");
    assert_eq!(r.instance_local_dof["l1"], 1);
    assert_eq!(r.instance_local_dof["l2"], 1);
    assert_eq!(r.instance_local_dof["loose"], 6);
    assert_eq!(r.instance_local_dof["ground"], 0);
    // A limit adds a mate-DOF variable; the joint is still free locally.
    asm.mates[1].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(-90.0),
        max: Some(90.0),
    });
    let r = solve(&asm);
    assert_eq!(r.instance_local_dof["l2"], 1, "{:?}", r.instance_local_dof);
    // In a closed loop nothing moves with the rest of the loop held.
    let fb = solve(&four_bar(60.0, 0.0));
    assert_eq!(fb.instance_dof["crank"], 1);
    assert_eq!(
        fb.instance_local_dof["crank"], 0,
        "{:?}",
        fb.instance_local_dof
    );
    // Nothing fixed: every connected body hangs off every other.
    let mut floating = two_link_chain();
    floating.instances[0].fixed = false;
    let fl = solve(&floating);
    assert_eq!(fl.instance_local_dof["l2"], fl.instance_dof["l2"]);
    // Not analysed: empty.
    let fast = solve_with(
        &asm,
        &SolveOptions {
            analyse: false,
            ..Default::default()
        },
    );
    assert!(fast.instance_local_dof.is_empty());
    // Old results without the field still parse.
    let mut v = serde_json::to_value(&r).unwrap();
    v.as_object_mut().unwrap().remove("instance_local_dof");
    let back: SolveResult = serde_json::from_value(v).unwrap();
    assert!(back.instance_local_dof.is_empty());
}

#[test]
fn animate_mates_drives_a_chain() {
    let asm = two_link_chain();
    let drives = [
        ("j1".to_string(), None, 30.0),
        ("j2".to_string(), Some(Dof::Rz), 45.0),
    ];
    let r = animate_mates(&asm, &drives, &SolveOptions::default()).unwrap();
    assert!(r.max_residual < 1e-8, "{r:?}");
    assert!((value(&r, "j1", Dof::Rz) - 30.0).abs() < 1e-6);
    assert!((value(&r, "j2", Dof::Rz) - 45.0).abs() < 1e-6);
    assert!((rot_of(&r.transforms["l1"]) - 30.0).abs() < 1e-6);
    assert!((rot_of(&r.transforms["l2"]) - 75.0).abs() < 1e-6);
    let a = 30f64.to_radians();
    assert!(close(
        xf(&r.transforms["l2"], [0.0; 3]),
        [10.0 * a.cos(), 10.0 * a.sin(), 0.0],
        1e-6
    ));
    // Driven joints are held: nothing left to move in the chain.
    assert_eq!(r.instance_dof["l2"], 0);
    // Limits clamp each drive; the last drive of a DOF wins.
    let mut lim = asm.clone();
    lim.mates[1].limits.push(Limit {
        dof: Dof::Rz,
        min: None,
        max: Some(20.0),
    });
    let drives = [
        ("j2".to_string(), None, 5.0),
        ("j1".to_string(), None, -10.0),
        ("j2".to_string(), None, 40.0),
    ];
    let r = animate_mates(&lim, &drives, &SolveOptions::default()).unwrap();
    assert!((value(&r, "j1", Dof::Rz) + 10.0).abs() < 1e-6);
    assert!((value(&r, "j2", Dof::Rz) - 20.0).abs() < 1e-6);
    assert!(matches!(
        animate_mates(
            &asm,
            &[("nope".into(), None, 1.0)],
            &SolveOptions::default()
        ),
        Err(AssemblyError::UnknownMate(_))
    ));
    assert!(matches!(
        animate_mates(
            &asm,
            &[("j1".into(), Some(Dof::Tz), 1.0)],
            &SolveOptions::default()
        ),
        Err(AssemblyError::NoSuchDof(..))
    ));
}

#[test]
fn connector_attach_round_trips() {
    let json = r#"{"id":"c","instance":"p","origin":[1,2,3],
        "attach":{"ref":"face:F3","snap":"circle","edge":"edge:E7","end":1,"flip":true}}"#;
    let c: MateConnector = serde_json::from_str(json).unwrap();
    let at = c.attach.clone().unwrap();
    assert_eq!(at.reference, "face:F3");
    assert_eq!(at.snap.as_deref(), Some("circle"));
    assert_eq!(at.end, Some(1));
    assert!(at.flip);
    let s = serde_json::to_string(&c).unwrap();
    assert!(s.contains(r#""ref":"face:F3""#), "{s}");
    assert_eq!(serde_json::from_str::<MateConnector>(&s).unwrap(), c);
    // Defaults are omitted on output; connectors without it stay as they were.
    let bare = MateConnector {
        attach: Some(ConnectorAttach {
            reference: "edge:E1".into(),
            ..Default::default()
        }),
        ..conn_z("d", "p", [0.0; 3])
    };
    let s = serde_json::to_string(&bare).unwrap();
    assert!(s.contains(r#""attach":{"ref":"edge:E1"}"#), "{s}");
    let plain = serde_json::to_string(&conn_z("e", "p", [0.0; 3])).unwrap();
    assert!(!plain.contains("attach") && !plain.contains("ref"));
    // A bare top-level `ref` (written by the MCP tools) passes through too.
    let r: MateConnector =
        serde_json::from_str(r#"{"id":"f","instance":"p","ref":"edge:E2"}"#).unwrap();
    assert_eq!(r.reference.as_deref(), Some("edge:E2"));
    assert!(r.attach.is_none());
    assert!(serde_json::to_string(&r)
        .unwrap()
        .contains(r#""ref":"edge:E2""#));
}

/// The SO-101 shape: 266 instances in 7 rigid groups (base fixed), six
/// revolutes in a chain.
fn arm_266() -> Assembly {
    let mut asm = Assembly::default();
    let per = 38;
    for g in 0..7 {
        let gid = format!("g{g}");
        let mut members = Vec::new();
        for k in 0..per {
            let id = format!("i{g}_{k}");
            let t = pose(0.0, [10.0 * g as f64 + 0.1 * k as f64, k as f64, 0.0]);
            asm.instances.push(inst(&id, t, g == 0 && k == 0));
            // Fasteners carry their own connectors (as an import does).
            asm.connectors
                .push(conn_z(&format!("{id}c"), &id, [0.0; 3]));
            members.push(id);
        }
        asm.groups.push(Group {
            id: gid.clone(),
            name: gid,
            instances: members,
            suppressed: false,
        });
    }
    for g in 1..7 {
        let parent = format!("i{}_0", g - 1);
        let child = format!("i{g}_0");
        asm.connectors
            .push(conn_z(&format!("j{g}p"), &parent, [10.0, 0.0, 0.0]));
        asm.connectors
            .push(conn_z(&format!("j{g}c"), &child, [0.0; 3]));
        let mut m = mate(
            &format!("j{g}"),
            MateKind::Revolute,
            &format!("j{g}p"),
            &format!("j{g}c"),
        );
        m.limits.push(Limit {
            dof: Dof::Rz,
            min: Some(-170.0),
            max: Some(170.0),
        });
        asm.mates.push(m);
    }
    assert_eq!(asm.instances.len(), 266);
    asm
}

#[test]
fn animate_mates_performance_266_instances() {
    let asm = arm_266();
    let t = std::time::Instant::now();
    let r = solve(&asm);
    let solve_ms = t.elapsed().as_secs_f64() * 1e3;
    assert!(r.max_residual < 1e-8, "{}", r.max_residual);
    assert_eq!(r.instance_local_dof["i3_5"], 1);
    let fast = SolveOptions {
        analyse: false,
        ..Default::default()
    };
    let mut cur = apply_result(&asm, &r);
    let frames = 30;
    let (mut total, mut worst) = (0.0, 0.0f64);
    for f in 1..=frames {
        let drives: Vec<(String, Option<Dof>, f64)> = (1..7)
            .map(|g| {
                (
                    format!("j{g}"),
                    None,
                    2.0 * f as f64 * if g % 2 == 0 { 1.0 } else { -1.0 },
                )
            })
            .collect();
        let t = std::time::Instant::now();
        let r = animate_mates(&cur, &drives, &fast).unwrap();
        let ms = t.elapsed().as_secs_f64() * 1e3;
        total += ms;
        worst = worst.max(ms);
        assert!(r.max_residual < 1e-8, "{}", r.max_residual);
        assert!((value(&r, "j4", Dof::Rz) - 2.0 * f as f64).abs() < 1e-6);
        cur = apply_result(&cur, &r);
    }
    eprintln!(
        "animate_mates 266 instances / 7 groups / 6 revolutes: solve+analysis {solve_ms:.2} ms; per frame (no analysis) mean {:.2} ms, worst {worst:.2} ms",
        total / frames as f64
    );
    if !cfg!(debug_assertions) {
        assert!(total / (frames as f64) < 8.0, "animate too slow");
    }
}

// ------------------------------------------------------------ sub-assemblies

/// A sub-assembly instance (`InstanceKind::Assembly`): the client merges its
/// children into one body in the sub-assembly's own frame, and the solver
/// moves that frame as one rigid body.
fn subassembly(id: &str, t: Transform) -> Instance {
    Instance {
        kind: InstanceKind::Assembly,
        source: PartRef {
            document: "d".into(),
            tab: "leg".into(),
            part: String::new(),
            configuration: None,
            version: Some("v1".into()),
        },
        ..inst(id, t, false)
    }
}

#[test]
fn subassembly_is_one_rigid_body() {
    // A revolute between the ground and a connector that a child of the
    // sub-assembly carries (stored on the sub-assembly in its own frame, as
    // the client resolves `subconn:` connectors): the whole sub-assembly
    // turns about it and keeps its shape.
    let child_conn = [30.0, 5.0, 0.0];
    let asm = Assembly {
        instances: vec![
            inst("ground", IDENTITY, true),
            subassembly("leg", perturbed()),
        ],
        connectors: vec![
            conn_z("g", "ground", [10.0, 0.0, 0.0]),
            conn_z("c", "leg", child_conn),
        ],
        mates: vec![mate("m", MateKind::Revolute, "g", "c")],
        ..Default::default()
    };
    let r = solve(&asm);
    assert_eq!(r.dof, 1, "{r:?}");
    assert_eq!(r.instance_dof["leg"], 1);
    let t = r.transforms["leg"];
    // The child's connector lands on the ground's.
    assert!(
        close(xf(&t, child_conn), [10.0, 0.0, 0.0], 1e-7),
        "{:?}",
        xf(&t, child_conn)
    );
    // Rigid: distances between points of different children are unchanged.
    let (p, q) = ([0.0, 0.0, 0.0], [40.0, -12.0, 25.0]);
    let d = |a: [f64; 3], b: [f64; 3]| {
        ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
    };
    assert!((d(xf(&t, p), xf(&t, q)) - d(p, q)).abs() < 1e-9);
}

#[test]
fn subassembly_mated_to_part_and_driven() {
    // A part mated to a sub-assembly with a slider moves along the
    // sub-assembly's axis: mates read the sub-assembly like any instance.
    let asm = Assembly {
        instances: vec![
            Instance {
                fixed: true,
                ..subassembly("leg", IDENTITY)
            },
            inst("p", pose(15.0, [3.0, 4.0, 5.0]), false),
        ],
        connectors: vec![
            conn_z("a", "leg", [0.0, 0.0, 20.0]),
            conn_z("b", "p", [0.0, 0.0, 0.0]),
        ],
        mates: vec![mate("s", MateKind::Slider, "a", "b")],
        ..Default::default()
    };
    let r = animate_mate(&asm, "s", 12.0).expect("animate");
    let t = r.transforms["p"];
    assert!(
        close(xf(&t, [0.0; 3]), [0.0, 0.0, 32.0], 1e-6),
        "{:?}",
        xf(&t, [0.0; 3])
    );
    assert_eq!(r.transforms["leg"], IDENTITY);
}

#[test]
fn subassembly_instance_json_roundtrip() {
    let json = r#"{"id":"s1","name":"Leg","kind":"assembly","source":{"document":"d","tab":"leg","version":null},"transform":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],"hidden_children":["a/b"]}"#;
    let i: Instance = serde_json::from_str(json).expect("parse");
    assert_eq!(i.kind, InstanceKind::Assembly);
    assert_eq!(i.source.part, "");
    assert_eq!(i.hidden_children, vec!["a/b".to_string()]);
    let back: Instance = serde_json::from_str(&serde_json::to_string(&i).unwrap()).unwrap();
    assert_eq!(back, i);
}

// ------------------------------------------------------------ path drives

/// A fixed frame and two pulleys turning on revolutes about +z at (0, 0) and
/// (`cd`, 0), plus a free item on the top run; the path drive goes round the pulleys.
fn conveyor(r1: f64, r2: f64, cd: f64, kind: PathDriveKind) -> Assembly {
    let node = |id: &str, inst: &str, mate: &str, radius: f64, teeth: Option<u32>| PathNode {
        id: id.into(),
        kind: if teeth.is_some() {
            PathNodeKind::Sprocket
        } else {
            PathNodeKind::Pulley
        },
        instance: Some(inst.into()),
        mate: Some(mate.into()),
        center: [0.0; 3],
        end: None,
        radius,
        teeth,
        side: None,
        travel: None,
    };
    let (t1, t2) = if kind == PathDriveKind::Chain {
        (Some(44), Some(11))
    } else {
        (None, None)
    };
    Assembly {
        instances: vec![
            inst("frame", IDENTITY, true),
            inst("p1", IDENTITY, false),
            inst("p2", pose(0.0, [cd, 0.0, 0.0]), false),
            inst("box", pose(0.0, [cd / 2.0, r1 + 5.0, 0.0]), false),
        ],
        connectors: vec![
            conn_z("f1", "frame", [0.0, 0.0, 0.0]),
            conn_z("f2", "frame", [cd, 0.0, 0.0]),
            conn_z("c1", "p1", [0.0, 0.0, 0.0]),
            conn_z("c2", "p2", [0.0, 0.0, 0.0]),
        ],
        mates: vec![
            mate("j1", MateKind::Revolute, "f1", "c1"),
            mate("j2", MateKind::Revolute, "f2", "c2"),
        ],
        path_drives: vec![PathDrive {
            id: "belt".into(),
            name: "Conveyor".into(),
            kind,
            closed: true,
            nodes: vec![
                node("n1", "p1", "j1", r1, t1),
                node("n2", "p2", "j2", r2, t2),
            ],
            pitch: 12.7,
            width: 30.0,
            thickness: 0.0,
            cleats: None,
            tread: None,
            tensioner: None,
            driver: None,
            phase: 0.0,
            attached: vec![PathAttachment {
                instance: "box".into(),
                offset: None,
            }],
            normal: None,
            suppressed: false,
        }],
        ..Default::default()
    }
}

#[test]
fn path_drive_couples_pulleys_by_radius() {
    let asm = conveyor(10.0, 20.0, 100.0, PathDriveKind::Belt);
    let r = solve(&asm);
    assert_eq!(
        r.dof, 7,
        "the pulleys turn together (1), the item is free (6): {r:?}"
    );
    let p = &r.path_drives[0];
    assert_eq!(p.status, MateStatus::Satisfied, "{p:?}");
    let a = ((20.0f64 - 10.0) / 100.0).asin();
    let want = 2.0 * 100.0 * a.cos() + std::f64::consts::PI * 30.0 + 2.0 * a * 10.0;
    assert!((p.length - want).abs() < 1e-9, "{} vs {want}", p.length);
    assert_eq!(p.nodes[1].ratio, Some(0.5));
    // Driving the small pulley 60° turns the big one 30°, the same way: ω₁·r₁ = ω₂·r₂.
    let d = animate_mate(&asm, "j1", 60.0).unwrap();
    assert!(d.max_residual < 1e-8, "{d:?}");
    let (w1, w2) = (rot_of(&d.transforms["p1"]), rot_of(&d.transforms["p2"]));
    assert!(
        (w1 - 60.0).abs() < 1e-6 && (w2 - 30.0).abs() < 1e-6,
        "{w1} {w2}"
    );
    assert!(
        (w1.to_radians() * 10.0 - w2.to_radians() * 20.0).abs() < 1e-9,
        "inextensible: the same belt speed at both"
    );
    assert!((d.path_drives[0].travel - 10.0 * 60f64.to_radians()).abs() < 1e-9);
}

#[test]
fn path_drive_carries_items_at_belt_speed() {
    // Equal pulleys: the top run is straight, at y = 10, travelling −x when the driver turns about +z.
    let asm = conveyor(10.0, 10.0, 200.0, PathDriveKind::Belt);
    let mut cur = asm.clone();
    let x0 = asm.instance("box").unwrap().transform[3];
    // ω = 30°/s for 2 s, in 10° steps as the Joints panel drives it.
    for k in 1..=6 {
        let d = animate_mate(&cur, "j1", 10.0 * k as f64).unwrap();
        cur = apply_result(&cur, &d);
    }
    let t = cur.instance("box").unwrap().transform;
    let v = 30f64.to_radians() * 10.0;
    assert!(
        (x0 - t[3] - v * 2.0).abs() < 1e-6,
        "moved {} mm, v·t = {}",
        x0 - t[3],
        v * 2.0
    );
    assert!(
        (t[7] - 15.0).abs() < 1e-9 && t[11].abs() < 1e-9,
        "stays on the belt: {t:?}"
    );
    // Two turns in all: 125.7 mm of belt, past the end of the 100 mm run and round the driving pulley,
    // keeping 5 mm off the belt (15 mm from the axis) without a jump at each half turn.
    for k in 7..=72 {
        let d = animate_mate(&cur, "j1", 10.0 * k as f64).unwrap();
        cur = apply_result(&cur, &d);
    }
    let t = cur.instance("box").unwrap().transform;
    assert!((t[3].hypot(t[7]) - 15.0).abs() < 1e-6, "{t:?}");
    let s = 720f64.to_radians() * 10.0 - 100.0;
    let angle = t[7].atan2(t[3]).to_degrees();
    assert!(
        (angle - (90.0 + (s / 10.0).to_degrees()))
            .rem_euclid(360.0)
            .min((90.0 + (s / 10.0).to_degrees() - angle).rem_euclid(360.0))
            < 1e-4,
        "{angle}"
    );
}

#[test]
fn chain_drive_ratio_follows_tooth_counts() {
    let asm = conveyor(0.0, 0.0, 400.0, PathDriveKind::Chain);
    let r = solve(&asm);
    let p = &r.path_drives[0];
    let links = p.links.unwrap();
    assert_eq!(links % 2, 0, "even links for roller chain");
    assert_eq!(links, path::link_count(p.path_length, 12.7, true));
    assert_eq!(p.nodes[1].ratio, Some(4.0), "44T / 11T");
    let d = animate_mate(&asm, "j1", 10.0).unwrap();
    assert!(
        (rot_of(&d.transforms["p2"]) - 40.0).abs() < 1e-6,
        "{}",
        rot_of(&d.transforms["p2"])
    );
    // JSON round trip; a bare entity takes the defaults.
    let s = serde_json::to_string(&asm.path_drives[0]).unwrap();
    let back: PathDrive = serde_json::from_str(&s).unwrap();
    assert_eq!(back, asm.path_drives[0]);
    let bare: PathDrive = serde_json::from_str(r#"{"id":"c","nodes":[]}"#).unwrap();
    assert!(bare.closed && bare.pitch == 12.7 && bare.kind == PathDriveKind::Belt);
}

#[test]
fn a_free_tensioner_part_moves_to_close_the_chain() {
    let mut asm = conveyor(0.0, 0.0, 400.0, PathDriveKind::Chain);
    asm.instances
        .push(inst("jockey", pose(0.0, [300.0, -60.0, 0.0]), false));
    let d = &mut asm.path_drives[0];
    d.nodes.push(PathNode {
        id: "n3".into(),
        kind: PathNodeKind::Tensioner,
        instance: Some("jockey".into()),
        mate: None,
        center: [0.0; 3],
        end: None,
        radius: 15.0,
        teeth: None,
        side: None,
        travel: None,
    });
    d.tensioner = Some("n3".into());
    let r = solve(&asm);
    let p = &r.path_drives[0];
    assert!(p.slack > 0.0 && p.tensioner_travel > 0.0, "{p:?}");
    assert!((p.length - p.links.unwrap() as f64 * 12.7).abs() < 1e-6);
    let moved = r.transforms["jockey"];
    let shift = ((moved[3] - 300.0).powi(2) + (moved[7] + 60.0).powi(2)).sqrt();
    assert!(
        (shift - p.tensioner_travel).abs() < 1e-9,
        "the part moved with its node: {shift} vs {}",
        p.tensioner_travel
    );
    // Placed there, the route is whole links already: nothing moves again.
    let again = solve(&apply_result(&asm, &r));
    let q = &again.path_drives[0];
    assert!(
        q.slack.abs() < 1e-6 && q.tensioner_travel.abs() < 1e-6 && q.links == p.links,
        "{q:?}"
    );
    assert_eq!(again.transforms["jockey"], moved);
}

#[test]
fn fastened_chain_collapses_cleanly_on_drag_and_drive() {
    // Ground -> (Revolute) -> arm0 -> (Fastened x 40) -> arm40.
    // Satisfied Fastened mates merge rigidly when analyse is false, while unsatisified ones still solve.
    let mut asm = Assembly::default();
    asm.instances
        .push(inst("g", pose(0.0, [0.0, 0.0, 0.0]), true));
    asm.connectors.push(conn_z("cg", "g", [0.0, 0.0, 0.0]));
    let n = 41usize;
    for k in 0..n {
        let id = format!("a{k}");
        asm.instances
            .push(inst(&id, pose(0.0, [k as f64 * 10.0, 0.0, 0.0]), false));
        asm.connectors
            .push(conn_z(&format!("cl{k}"), &id, [0.0, 0.0, 0.0]));
        asm.connectors
            .push(conn_z(&format!("cr{k}"), &id, [10.0, 0.0, 0.0]));
    }
    asm.mates
        .push(mate("hinge", MateKind::Revolute, "cg", "cl0"));
    for k in 0..n - 1 {
        asm.mates.push(mate(
            &format!("f{k}"),
            MateKind::Fastened,
            &format!("cr{k}"),
            &format!("cl{}", k + 1),
        ));
    }

    let d = drag(
        &asm,
        "a40",
        &DragTarget::Point {
            grab: [0.0, 0.0, 0.0],
            target: [0.0, 400.0, 0.0],
        },
        false,
    )
    .unwrap();
    assert!(d.max_residual < 1e-8, "{}", d.max_residual);
    let p40 = xf(&d.transforms["a40"], [0.0, 0.0, 0.0]);
    assert!(close(p40, [0.0, 400.0, 0.0], 1e-4), "got {p40:?}");

    let drv = animate_mates(
        &asm,
        &[("hinge".into(), None, 45.0)],
        &SolveOptions {
            analyse: false,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(drv.max_residual < 1e-8, "{}", drv.max_residual);
    let ang = std::f64::consts::FRAC_PI_4;
    let tip = xf(&drv.transforms["a40"], [0.0, 0.0, 0.0]);
    assert!(
        close(tip, [400.0 * ang.cos(), 400.0 * ang.sin(), 0.0], 1e-4),
        "got {tip:?}"
    );
}

#[test]
fn animate_mates_does_not_panic_on_inverted_or_nan_limits() {
    let mut base = Assembly::default();
    base.instances
        .push(inst("g", pose(0.0, [0.0, 0.0, 0.0]), true));
    base.instances
        .push(inst("a", pose(0.0, [0.0, 0.0, 0.0]), false));
    base.connectors.push(conn_z("cg", "g", [0.0, 0.0, 0.0]));
    base.connectors.push(conn_z("ca", "a", [0.0, 0.0, 0.0]));
    base.mates.push(mate("j1", MateKind::Revolute, "cg", "ca"));

    // Inverted limit: min > max.
    let mut inv = base.clone();
    inv.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(45.0),
        max: Some(-45.0),
    });
    let r = animate_mates(&inv, &[("j1".into(), None, 30.0)], &SolveOptions::default()).unwrap();
    assert!(
        r.warnings.iter().any(|w| w.contains("inverted limit")),
        "{:?}",
        r.warnings
    );

    // NaN min or NaN max limit.
    for lim in [
        Limit {
            dof: Dof::Rz,
            min: Some(f64::NAN),
            max: Some(90.0),
        },
        Limit {
            dof: Dof::Rz,
            min: Some(-90.0),
            max: Some(f64::NAN),
        },
    ] {
        let mut nan_asm = base.clone();
        nan_asm.mates[0].limits.push(lim);
        let r = animate_mates(
            &nan_asm,
            &[("j1".into(), None, 30.0)],
            &SolveOptions::default(),
        )
        .unwrap();
        assert!(
            r.warnings.iter().any(|w| w.contains("non-finite limit")),
            "{:?}",
            r.warnings
        );
    }
}

#[test]
fn planetary_relation_rejects_empty_planet_mate_without_panicking() {
    let mut asm = Assembly::default();
    asm.instances
        .push(inst("g", pose(0.0, [0.0, 0.0, 0.0]), true));
    asm.instances
        .push(inst("sun", pose(0.0, [0.0, 0.0, 0.0]), false));
    asm.instances
        .push(inst("car", pose(0.0, [0.0, 0.0, 0.0]), false));
    asm.connectors.push(conn_z("cg", "g", [0.0, 0.0, 0.0]));
    asm.connectors.push(conn_z("cs", "sun", [0.0, 0.0, 0.0]));
    asm.connectors.push(conn_z("cc", "car", [0.0, 0.0, 0.0]));
    asm.mates
        .push(mate("m_sun", MateKind::Revolute, "cg", "cs"));
    asm.mates
        .push(mate("m_car", MateKind::Revolute, "cg", "cc"));
    asm.relations.push(Relation {
        id: "r_plan".into(),
        name: "r_plan".into(),
        kind: RelationKind::Planetary {
            sun_teeth: 18,
            ring_teeth: 54,
            ring: String::new(),
            planet_teeth: Some(18),
            planets: vec!["".into()],
        },
        mate_a: "m_sun".into(),
        mate_b: "m_car".into(),
        reverse: false,
        suppressed: false,
    });

    let r = solve(&asm);
    assert!(
        r.warnings.iter().any(|w| w.contains("empty planet mate")),
        "{:?}",
        r.warnings
    );
    let rel = r.relations.iter().find(|rr| rr.id == "r_plan").unwrap();
    assert_eq!(rel.status, MateStatus::Invalid);
}

#[test]
fn offset_xyz_fastened_and_revolute() {
    let mut asm = Assembly::default();
    asm.instances.push(inst("a", IDENTITY, true));
    asm.instances.push(inst("b", IDENTITY, false));
    asm.connectors.push(conn_z("ca", "a", [0.0, 0.0, 0.0]));
    asm.connectors.push(conn_z("cb", "b", [0.0, 0.0, 0.0]));
    let mut m = mate("m", MateKind::Fastened, "ca", "cb");
    m.offset = [12.5, -7.25, 30.0];
    asm.mates.push(m);
    let r = solve(&asm);
    assert_eq!(r.status, Status::FullyConstrained);
    let p = xf(&r.transforms["b"], [0.0, 0.0, 0.0]);
    assert!((p[0] - 12.5).abs() < 1e-6 && (p[1] + 7.25).abs() < 1e-6 && (p[2] - 30.0).abs() < 1e-6, "{p:?}");
}

#[test]
fn rotation_offset_xyz_fastened_and_revolute() {
    let mut asm = Assembly::default();
    asm.instances.push(inst("a", IDENTITY, true));
    asm.instances.push(inst("b", IDENTITY, false));
    asm.connectors.push(conn_z("ca", "a", [0.0, 0.0, 0.0]));
    asm.connectors.push(conn_z("cb", "b", [0.0, 0.0, 0.0]));
    let mut m = mate("m", MateKind::Fastened, "ca", "cb");
    m.offset = [5.0, 10.0, 15.0];
    m.angle_offset = 15.0;
    m.rotation_offset = [30.0, -45.0, 0.0];
    asm.mates.push(m.clone());
    let r = solve(&asm);
    assert_eq!(r.status, Status::FullyConstrained);
    let got = Frame::from_transform(&r.transforms["b"]);
    let exp = m.offset_frame();
    assert!((got.o - exp.o).norm() < 1e-6);
    assert!((got.r - exp.r).norm() < 1e-6);

    // Revolute axis follows the tilted offset frame
    asm.mates[0].kind = MateKind::Revolute;
    let r2 = solve(&asm);
    assert_eq!(r2.mate("m").unwrap().status, MateStatus::Satisfied);
    let zb = Frame::from_transform(&r2.transforms["b"]).r.column(2).into_owned();
    let zexp = exp.r.column(2).into_owned();
    assert!((zb - zexp).norm() < 1e-6, "{zb:?} vs {zexp:?}");
}

#[test]
fn rotation_offset_backward_compat_json() {
    let raw = r#"{"id":"m1","name":"M1","kind":"fastened","a":"c1","b":"c2","offset":[0,0,5],"angle_offset":30,"flip":false}"#;
    let m: Mate = serde_json::from_str(raw).unwrap();
    assert_eq!(m.rotation_offset, [0.0, 0.0, 0.0]);
    let ser = serde_json::to_string(&m).unwrap();
    assert!(!ser.contains("rotation_offset"));
}

#[test]
fn revolute_limit_escapes_90_degree_tilt_singularity() {
    // Reproduces the SO-101 Elbow flex gimbal-lock trap: z_b is tilted 90° off z_a
    // so x_b aligns with z_a (R[0,0] = R[1,0] = 0), where atan2(R[1,0], R[0,0])
    // had a branch-point singularity and stalled LM with status = conflicting.
    let tilt = rot_axis(V3::new(0.0, -1.0, 0.0), std::f64::consts::FRAC_PI_2);
    let twist = rot_axis(V3::z(), (-113.5_f64).to_radians());
    let f = Frame {
        r: tilt * twist,
        o: V3::zeros(),
    };
    let mut asm = ground_and_part(MateKind::Revolute, f.to_transform());
    asm.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(0.0),
        max: Some(190.0),
    });
    let r = solve(&asm);
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    assert!(r.max_residual < 1e-6, "residual {}", r.max_residual);
    let mr = r.mate("m").unwrap();
    assert_eq!(mr.status, MateStatus::Satisfied);
}

#[test]
fn revolute_limit_clamp_over_90_deg_away_does_not_tilt() {
    // Clamping a revolute more than 90° away from its stop must rotate about Z,
    // not tip the hinge axis 90° sideways to spoof atan2(R[1,0], R[0,0]).
    let mut asm = ground_and_part(MateKind::Revolute, pose(-122.7, [0.0; 3]));
    asm.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(0.0),
        max: Some(90.0),
    });
    let r = solve(&asm);
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    assert!(r.max_residual < 1e-6, "residual {}", r.max_residual);
    let mr = r.mate("m").unwrap();
    assert_eq!(mr.status, MateStatus::Satisfied);
    assert_eq!(mr.at_limit, vec![Dof::Rz]);
    assert!((mr.values[0].value - 0.0).abs() < 1e-4, "{:?}", mr.values);
}

#[test]
fn revolute_limit_crossing_180_preserves_valid_angle() {
    // [0°, 190°] with part at +185° (raw atan2 = -175°): must stay at +185° unclamped.
    let mut asm = ground_and_part(MateKind::Revolute, pose(185.0, [0.0; 3]));
    asm.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(0.0),
        max: Some(190.0),
    });
    let r = solve(&asm);
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    let mr = r.mate("m").unwrap();
    assert_eq!(mr.status, MateStatus::Satisfied);
    assert!(mr.at_limit.is_empty(), "should not clamp: {:?}", mr.at_limit);
    assert!((mr.values[0].value - 185.0).abs() < 1e-4, "{:?}", mr.values);

    // [-185°, 10°] with part at -182° (raw atan2 = +178°): must stay at -182° unclamped.
    let mut asm2 = ground_and_part(MateKind::Revolute, pose(-182.0, [0.0; 3]));
    asm2.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(-185.0),
        max: Some(10.0),
    });
    let r2 = solve(&asm2);
    assert_eq!(r2.status, Status::UnderConstrained, "{r2:?}");
    let mr2 = r2.mate("m").unwrap();
    assert_eq!(mr2.status, MateStatus::Satisfied);
    assert!(mr2.at_limit.is_empty(), "should not clamp: {:?}", mr2.at_limit);
    assert!((mr2.values[0].value + 182.0).abs() < 1e-4, "{:?}", mr2.values);
}

#[test]
fn revolute_limit_clamps_to_nearest_stop_on_circle() {
    // [0°, 190°] with part at -122.7°: 190° is 47.3° away on S¹, whereas 0° is 122.7° away.
    let mut asm = ground_and_part(MateKind::Revolute, pose(-122.7, [0.0; 3]));
    asm.mates[0].limits.push(Limit {
        dof: Dof::Rz,
        min: Some(0.0),
        max: Some(190.0),
    });
    let r = solve(&asm);
    assert_eq!(r.status, Status::UnderConstrained, "{r:?}");
    assert!(r.max_residual < 1e-6, "residual {}", r.max_residual);
    let mr = r.mate("m").unwrap();
    assert_eq!(mr.status, MateStatus::Satisfied);
    assert_eq!(mr.at_limit, vec![Dof::Rz]);
    assert!((mr.values[0].value - 190.0).abs() < 1e-4, "{:?}", mr.values);
}
