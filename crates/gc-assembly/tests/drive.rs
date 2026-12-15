//! Drives on real assemblies: geometry read from instance transforms, and
//! `drive_step` moving the robot and turning its wheels through the solver.

use gc_assembly::math::{wrap, Frame, M3};
use gc_assembly::*;
use serde_json::Value;

const FIXTURE: &str = include_str!("../../../testdata/drive/mecanum_base.json");

fn fixture() -> (Assembly, Value) {
    let v: Value = serde_json::from_str(FIXTURE).unwrap();
    (
        serde_json::from_value(v["assembly"].clone()).unwrap(),
        v["expect"].clone(),
    )
}

fn close(a: f64, b: f64, tol: f64, what: &str) {
    assert!((a - b).abs() <= tol, "{what}: {a} vs {b}");
}

fn twist(v: &Value) -> BodyTwist {
    serde_json::from_value(v.clone()).unwrap()
}

/// The rotation angle about `axis` (a unit base axis) taking `from` to `to`.
fn turned_about(from: &Transform, to: &Transform, axis: usize) -> f64 {
    let r: M3 = Frame::from_transform(to).r * Frame::from_transform(from).r.transpose();
    // Rotation about one coordinate axis: read sin and cos off the other two.
    let (i, j) = ((axis + 1) % 3, (axis + 2) % 3);
    r[(j, i)].atan2(r[(i, i)])
}

#[test]
fn geometry_comes_from_the_instance_transforms() {
    let (asm, expect) = fixture();
    let g = drive_geometry(&asm, "base", None).unwrap();
    close(
        g.wheelbase,
        expect["wheelbase"].as_f64().unwrap(),
        1e-9,
        "wheelbase",
    );
    close(
        g.track_width,
        expect["track_width"].as_f64().unwrap(),
        1e-9,
        "track width",
    );
    for (w, axis) in g.wheels.iter().zip(expect["axes"].as_array().unwrap()) {
        close(
            w.radius,
            expect["radius"].as_f64().unwrap(),
            1e-9,
            "radius = axle height",
        );
        for k in 0..3 {
            close(
                w.axis[k],
                axis[k].as_f64().unwrap(),
                1e-9,
                &format!("{} axis", w.name),
            );
        }
    }
    for case in expect["cases"].as_array().unwrap() {
        let s: Vec<f64> = g
            .wheel_speeds(twist(&case["twist"]))
            .iter()
            .map(|c| c.speed)
            .collect();
        for (k, want) in case["speeds"].as_array().unwrap().iter().enumerate() {
            close(
                s[k],
                want.as_f64().unwrap(),
                1e-9,
                &format!("{} wheel {k}", case["name"]),
            );
        }
        let fk = g.body_twist(&s, None);
        let t = twist(&case["twist"]);
        close(fk.vx, t.vx, 1e-6, "vx");
        close(fk.vy, t.vy, 1e-6, "vy");
        close(fk.omega, t.omega, 1e-9, "omega");
    }
}

#[test]
fn moving_a_wheel_changes_the_kinematics() {
    let (mut asm, _) = fixture();
    // Push both front wheels (and their connectors) 50 mm forward: the wheelbase grows.
    for id in ["fl", "fr"] {
        let i = asm.instances.iter_mut().find(|i| i.id == id).unwrap();
        i.transform[3] += 50.0;
        let c = asm
            .connectors
            .iter_mut()
            .find(|c| c.id == format!("c_{id}"))
            .unwrap();
        c.origin[0] += 50.0;
    }
    let g = drive_geometry(&asm, "base", None).unwrap();
    close(g.wheelbase, 350.0, 1e-9, "wheelbase");
}

#[test]
fn drive_step_moves_the_robot_and_spins_the_wheels() {
    let (asm, _) = fixture();
    let start = solve(&asm);
    assert!(start.max_residual < 1e-6, "fixture is solved");

    // Forward 500 mm/s for 0.5 s: the chassis goes 250 mm along x and every wheel turns 5 rad about +y.
    let step = drive_step(
        &asm,
        "base",
        BodyTwist::new(500.0, 0.0, 0.0),
        0.5,
        Pose2::default(),
    )
    .unwrap();
    close(step.pose.x, 250.0, 1e-9, "odometry x");
    close(
        step.result.transforms["chassis"][3],
        250.0,
        1e-6,
        "chassis moved",
    );
    assert!(
        step.result.max_residual < 1e-6,
        "mates hold: {}",
        step.result.max_residual
    );
    for w in ["fl", "fr", "rl", "rr"] {
        let a = turned_about(
            &asm.instance(w).unwrap().transform,
            &step.result.transforms[w],
            1,
        );
        close(wrap(a - 5.0), 0.0, 1e-6, &format!("{w} rolled 5 rad"));
        close(
            step.result.transforms[w][3],
            asm.instance(w).unwrap().transform[3] + 250.0,
            1e-6,
            "wheel carried along",
        );
    }

    // Strafe left 300 mm/s for 0.4 s: 120 mm along y, diagonals counter-rotating.
    let moved = apply_result(&asm, &step.result);
    let s2 = drive_step(
        &moved,
        "base",
        BodyTwist::new(0.0, 300.0, 0.0),
        0.4,
        step.pose,
    )
    .unwrap();
    close(s2.pose.y, 120.0, 1e-9, "odometry y");
    close(
        s2.result.transforms["chassis"][7],
        120.0,
        1e-6,
        "chassis strafed",
    );
    close(
        s2.result.transforms["chassis"][3],
        250.0,
        1e-6,
        "no forward drift",
    );
    let fl = turned_about(
        &moved.instance("fl").unwrap().transform,
        &s2.result.transforms["fl"],
        1,
    );
    let fr = turned_about(
        &moved.instance("fr").unwrap().transform,
        &s2.result.transforms["fr"],
        1,
    );
    close(wrap(fl + 0.4 * 6.0), 0.0, 1e-6, "FL backwards (about +y)");
    close(wrap(fr - 0.4 * 6.0), 0.0, 1e-6, "FR forwards");

    // Spin a quarter turn about the base centre: the chassis turns 90° and stays where it was.
    let moved = apply_result(&moved, &s2.result);
    let w = std::f64::consts::FRAC_PI_2;
    let s3 = drive_step(&moved, "base", BodyTwist::new(0.0, 0.0, w), 1.0, s2.pose).unwrap();
    close(s3.pose.theta, w, 1e-9, "odometry theta");
    let c = &s3.result.transforms["chassis"];
    close(c[3], 250.0, 1e-6, "spin in place x");
    close(c[7], 120.0, 1e-6, "spin in place y");
    close(
        turned_about(&moved.instance("chassis").unwrap().transform, c, 2),
        w,
        1e-6,
        "chassis yaw",
    );
    assert!(s3.result.max_residual < 1e-6);
}

#[test]
fn motor_limits_scale_the_command() {
    let (mut asm, _) = fixture();
    for w in &mut asm.drives[0].wheels {
        w.motor = Some(MotorSpec {
            no_load_rpm: 60.0,
            stall_torque: 1.2,
            gear_ratio: 50.0,
            rated_voltage: 12.0,
        });
    }
    // 1 rev/s at r = 50 is 314 mm/s: asking 1000 gets 314.
    let step = drive_step(
        &asm,
        "base",
        BodyTwist::new(1000.0, 0.0, 0.0),
        0.1,
        Pose2::default(),
    )
    .unwrap();
    close(
        step.twist.vx,
        100.0 * std::f64::consts::PI,
        1e-6,
        "limited vx",
    );
    assert!(step.scale < 0.32);
}

/// Two swerve modules on a chassis, at x = ±200: each module steers on a
/// vertical revolute (its connector's z points down), its wheel (r = 40)
/// spins on a horizontal one, axis +y at zero steer.
fn swerve() -> Assembly {
    let mut instances = vec![
        serde_json::json!({ "id": "chassis", "name": "chassis", "transform": [1,0,0,0, 0,1,0,0, 0,0,1,100, 0,0,0,1], "fixed": true }),
    ];
    let (mut connectors, mut mates, mut wheels) = (vec![], vec![], vec![]);
    for (n, x) in [("f", 200.0), ("r", -200.0)] {
        instances.push(serde_json::json!({ "id": format!("module_{n}"), "transform": [1,0,0,x, 0,1,0,0, 0,0,1,40, 0,0,0,1] }));
        instances.push(serde_json::json!({ "id": format!("wheel_{n}"), "transform": [1,0,0,x, 0,0,1,0, 0,-1,0,40, 0,0,0,1] }));
        connectors.push(serde_json::json!({ "id": format!("cs_{n}"), "instance": "chassis", "origin": [x, 0, -60], "x_axis": [1,0,0], "z_axis": [0,0,-1] }));
        connectors.push(serde_json::json!({ "id": format!("ms_{n}"), "instance": format!("module_{n}"), "origin": [0,0,0], "x_axis": [1,0,0], "z_axis": [0,0,-1] }));
        connectors.push(serde_json::json!({ "id": format!("mw_{n}"), "instance": format!("module_{n}"), "origin": [0,0,0], "x_axis": [1,0,0], "z_axis": [0,1,0] }));
        connectors.push(serde_json::json!({ "id": format!("ww_{n}"), "instance": format!("wheel_{n}"), "origin": [0,0,0], "x_axis": [1,0,0], "z_axis": [0,0,1] }));
        mates.push(serde_json::json!({ "id": format!("steer_{n}"), "kind": "revolute", "a": format!("cs_{n}"), "b": format!("ms_{n}") }));
        mates.push(serde_json::json!({ "id": format!("spin_{n}"), "kind": "revolute", "a": format!("mw_{n}"), "b": format!("ww_{n}") }));
        wheels.push(serde_json::json!({ "instance": format!("wheel_{n}"), "mate": format!("spin_{n}"), "steer_mate": format!("steer_{n}") }));
    }
    serde_json::from_value(serde_json::json!({
        "instances": instances, "connectors": connectors, "mates": mates,
        "drives": [{ "id": "sw", "kind": "swerve", "base": "chassis", "frame": [1,0,0,0, 0,1,0,0, 0,0,1,-100, 0,0,0,1], "wheels": wheels }]
    }))
    .unwrap()
}

#[test]
fn swerve_module_steers_then_rolls() {
    let asm = swerve();
    let g = drive_geometry(&asm, "sw", None).unwrap();
    let w = &g.wheels[0];
    close(w.radius, 40.0, 1e-9, "radius");
    close(w.heading, 0.0, 1e-9, "rolls along x");
    // The steer connector's z points down, so the mate's value grows clockwise seen from above.
    assert_eq!(w.steer.as_ref().unwrap().sign, -1.0);

    // Strafe left: the module turns +90° (seen from above) and the base moves along y.
    let step = drive_step(
        &asm,
        "sw",
        BodyTwist::new(0.0, 400.0, 0.0),
        0.25,
        Pose2::default(),
    )
    .unwrap();
    close(
        step.wheels[0].heading.unwrap(),
        std::f64::consts::FRAC_PI_2,
        1e-9,
        "heading",
    );
    close(step.wheels[0].speed, 10.0, 1e-9, "speed");
    close(step.pose.y, 100.0, 1e-9, "odometry y");
    let t = &step.result.transforms;
    close(t["chassis"][7], 100.0, 1e-6, "chassis y");
    for m in ["module_f", "module_r"] {
        let yaw = turned_about(&asm.instance(m).unwrap().transform, &t[m], 2);
        close(yaw, std::f64::consts::FRAC_PI_2, 1e-6, "module turned left");
    }
    assert!(
        step.result.max_residual < 1e-6,
        "{}",
        step.result.max_residual
    );
    // And the steered geometry agrees.
    let moved = apply_result(&asm, &step.result);
    let g = drive_geometry(&moved, "sw", None).unwrap();
    close(
        g.wheels[0].heading,
        std::f64::consts::FRAC_PI_2,
        1e-6,
        "geometry heading after",
    );
}

#[test]
fn cylindrical_wheel_and_steer_mates_rotate_rz_not_slide_tz() {
    let mut asm = swerve();
    for m in &mut asm.mates {
        m.kind = MateKind::Cylindrical;
    }
    let step = drive_step(
        &asm,
        "sw",
        BodyTwist::new(0.0, 400.0, 0.0),
        0.25,
        Pose2::default(),
    )
    .unwrap();
    assert!(
        step.result.max_residual < 1e-6,
        "residual={}",
        step.result.max_residual
    );
    let t = &step.result.transforms;
    for m in ["module_f", "module_r"] {
        let yaw = turned_about(&asm.instance(m).unwrap().transform, &t[m], 2);
        close(
            yaw,
            std::f64::consts::FRAC_PI_2,
            1e-6,
            "cylindrical steer yaw",
        );
        // No axial slide along vertical Z!
        close(
            t[m][11],
            asm.instance(m).unwrap().transform[11],
            1e-6,
            "no steer Tz slide",
        );
    }
    for m in &step.result.mates {
        let tz = m.values.iter().find(|v| v.dof == Dof::Tz).unwrap().value;
        let rz = m.values.iter().find(|v| v.dof == Dof::Rz).unwrap().value;
        close(tz, 0.0, 1e-4, &format!("{} Tz stays 0", m.id));
        assert!(rz.abs() > 1.0, "{} Rz should rotate, got {rz}", m.id);
    }
}

#[test]
fn drives_round_trip_through_json() {
    let (asm, _) = fixture();
    let back: Assembly = serde_json::from_str(&serde_json::to_string(&asm).unwrap()).unwrap();
    assert_eq!(back.drives, asm.drives);
    // An assembly without drives serialises as before.
    let mut plain = asm.clone();
    plain.drives.clear();
    assert!(!serde_json::to_string(&plain).unwrap().contains("drives"));
}

#[test]
fn errors_say_what_is_wrong() {
    let (mut asm, _) = fixture();
    assert!(matches!(
        drive_geometry(&asm, "nope", None),
        Err(DriveError::UnknownDrive(_))
    ));
    asm.mates[0].kind = MateKind::Fastened;
    assert!(matches!(
        drive_geometry(&asm, "base", None),
        Err(DriveError::NotRevolute(..))
    ));
    let (mut asm, _) = fixture();
    asm.drives[0].frame = IDENTITY; // ground at the axle height: no radius
    assert!(matches!(
        drive_geometry(&asm, "base", None),
        Err(DriveError::NoRadius(..))
    ));
}
