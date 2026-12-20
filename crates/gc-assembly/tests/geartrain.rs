//! Planetary and cycloidal relations: Willis' equation with each member held,
//! planets spinning on their pins, a two-stage reducer driven the way a
//! motion study drives it (small steps through `animate_mates`), a cycloidal
//! stage with its disc on the eccentric, and old documents still loading.

use gc_assembly::math::{rot_axis, Frame, V3};
use gc_assembly::*;

fn pose(deg_z: f64, t: [f64; 3]) -> Transform {
    Frame {
        r: rot_axis(V3::z(), deg_z.to_radians()),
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

fn conn(id: &str, instance: &str, origin: [f64; 3]) -> MateConnector {
    MateConnector {
        id: id.into(),
        instance: instance.into(),
        origin,
        x_axis: [1.0, 0.0, 0.0],
        z_axis: [0.0, 0.0, 1.0],
        attach: None,
        reference: None,
    }
}

fn revolute(id: &str, a: &str, b: &str) -> Mate {
    Mate {
        id: id.into(),
        name: id.into(),
        kind: MateKind::Revolute,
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

fn value(r: &SolveResult, mate: &str) -> f64 {
    r.mate(mate).unwrap().values[0].value
}

fn rot_of(t: &Transform) -> f64 {
    t[4].atan2(t[0]).to_degrees()
}

const ZS: u32 = 36;
const ZP: u32 = 12;
const ZR: u32 = 60;
const CENTRE: f64 = (ZS + ZP) as f64 / 2.0; // module 1

#[derive(Clone, Copy, PartialEq)]
enum Held {
    Sun,
    Carrier,
    Ring,
    Nothing,
}

/// One planetary stage on the z axis at height `z`: housing connectors,
/// sun, carrier, ring (each on a revolute unless held: then no mate and the
/// relation's id for it is empty), three planets on carrier pins.
fn stage(asm: &mut Assembly, tag: &str, z: f64, held: Held, planets: usize) -> Relation {
    let id = |s: &str| format!("{tag}{s}");
    if !asm.instances.iter().any(|i| i.id == "frame") {
        asm.instances.push(inst("frame", IDENTITY, true));
    }
    let mut member = |name: &str, h: bool| -> String {
        asm.instances
            .push(inst(&id(name), pose(0.0, [0.0, 0.0, z]), h));
        asm.connectors
            .push(conn(&id(&format!("g_{name}")), "frame", [0.0, 0.0, z]));
        asm.connectors
            .push(conn(&id(&format!("c_{name}")), &id(name), [0.0, 0.0, 0.0]));
        if h {
            return String::new();
        }
        asm.mates.push(revolute(
            &id(&format!("r_{name}")),
            &id(&format!("g_{name}")),
            &id(&format!("c_{name}")),
        ));
        id(&format!("r_{name}"))
    };
    let sun = member("sun", held == Held::Sun);
    let carrier = member("carrier", held == Held::Carrier);
    let ring = member("ring", held == Held::Ring);
    let mut pm = Vec::new();
    for k in 0..planets {
        let a = std::f64::consts::TAU * k as f64 / planets as f64;
        let at = [CENTRE * a.cos(), CENTRE * a.sin(), 0.0];
        let p = id(&format!("planet{k}"));
        asm.instances
            .push(inst(&p, pose(0.0, [at[0], at[1], z]), false));
        asm.connectors
            .push(conn(&format!("{p}_pin"), &id("carrier"), at));
        asm.connectors.push(conn(&format!("{p}_c"), &p, [0.0; 3]));
        asm.mates.push(revolute(
            &format!("{p}_r"),
            &format!("{p}_pin"),
            &format!("{p}_c"),
        ));
        pm.push(format!("{p}_r"));
    }
    Relation {
        id: id("stage"),
        name: String::new(),
        kind: RelationKind::Planetary {
            sun_teeth: ZS,
            ring_teeth: ZR,
            ring,
            planet_teeth: Some(ZP),
            planets: pm,
        },
        mate_a: sun,
        mate_b: carrier,
        reverse: false,
        suppressed: false,
    }
}

fn single(held: Held, planets: usize) -> Assembly {
    let mut asm = Assembly::default();
    let r = stage(&mut asm, "", 0.0, held, planets);
    asm.relations.push(r);
    asm
}

fn k() -> f64 {
    ZR as f64 / ZS as f64
}

#[test]
fn ring_held_reduces_by_one_plus_k() {
    let asm = single(Held::Ring, 3);
    let r = solve(&asm);
    // Sun, carrier and three planets all follow one input.
    assert_eq!(r.dof, 1, "{:?}", r.status);
    assert_eq!(r.relations[0].status, MateStatus::Satisfied);
    let mech = r.relations[0].mechanism.as_ref().expect("mechanism report");
    assert_eq!(mech.fixed.as_deref(), Some("ring"));
    assert_eq!(mech.input.0, "sun");
    assert_eq!(mech.output.0, "carrier");
    assert!((mech.ratio.unwrap() - (1.0 + k())).abs() < 1e-12);
    assert!(mech.notes.is_empty(), "{:?}", mech.notes);

    let d = animate_mate(&asm, "r_sun", 40.0).unwrap();
    assert!(d.max_residual < 1e-8, "{}", d.max_residual);
    let c = value(&d, "r_carrier");
    assert!((40.0 / c - (1.0 + k())).abs() < 1e-6, "i = {}", 40.0 / c);
    // Same direction; the planet spins backwards on its pin, −Z_s/Z_p × (θ_s − θ_c).
    assert!(c > 0.0);
    let pc = value(&d, "planet0_r");
    assert!(
        (pc + (ZS as f64 / ZP as f64) * (40.0 - c)).abs() < 1e-6,
        "{pc}"
    );
    // Absolute planet angle = θ_c(1 − Z_r/Z_p): it rolls round the held ring.
    let abs = rot_of(&d.transforms["planet0"]);
    let want = c * (1.0 - ZR as f64 / ZP as f64);
    assert!(
        ((abs - want + 540.0).rem_euclid(360.0) - 180.0).abs() < 1e-6,
        "{abs} vs {want}"
    );
    // The planet's centre is on the carrier's pin circle at the carrier's angle.
    let t = &d.transforms["planet0"];
    let ang = t[7].atan2(t[3]).to_degrees();
    assert!((ang - c).abs() < 1e-6 && (t[3].hypot(t[7]) - CENTRE).abs() < 1e-6);
}

#[test]
fn carrier_held_reverses_by_k() {
    let asm = single(Held::Carrier, 3);
    let r = solve(&asm);
    assert_eq!(r.dof, 1);
    let mech = r.relations[0].mechanism.as_ref().unwrap();
    assert_eq!(mech.fixed.as_deref(), Some("carrier"));
    assert_eq!(
        (mech.input.0.as_str(), mech.output.0.as_str()),
        ("sun", "ring")
    );
    assert!((mech.ratio.unwrap() + k()).abs() < 1e-12);
    let d = animate_mate(&asm, "r_sun", 50.0).unwrap();
    let ring = value(&d, "r_ring");
    assert!((50.0 / ring + k()).abs() < 1e-6, "i = {}", 50.0 / ring);
    // A plain gear train now: planets spin −Z_s/Z_p × θ_s on still pins.
    assert!((value(&d, "planet1_r") + 3.0 * 50.0).abs() < 1e-6);
}

#[test]
fn sun_held_overdrives_by_k_over_one_plus_k() {
    let asm = single(Held::Sun, 3);
    let r = solve(&asm);
    assert_eq!(r.dof, 1);
    let mech = r.relations[0].mechanism.as_ref().unwrap();
    assert_eq!(mech.fixed.as_deref(), Some("sun"));
    assert_eq!(
        (mech.input.0.as_str(), mech.output.0.as_str()),
        ("carrier", "ring")
    );
    let want = ZR as f64 / (ZS + ZR) as f64;
    assert!((mech.ratio.unwrap() - want).abs() < 1e-12);
    let d = animate_mate(&asm, "r_carrier", 30.0).unwrap();
    let ring = value(&d, "r_ring");
    assert!((30.0 / ring - want).abs() < 1e-6, "i = {}", 30.0 / ring);
}

#[test]
fn differential_takes_two_inputs_and_keeps_willis() {
    let asm = single(Held::Nothing, 3);
    let r = solve(&asm);
    assert_eq!(r.dof, 2, "a free planetary set is a differential");
    assert!(r.relations[0].mechanism.as_ref().unwrap().ratio.is_none());
    let opts = SolveOptions::default();
    let d = animate_mates(
        &asm,
        &[("r_sun".into(), None, 60.0), ("r_ring".into(), None, -12.0)],
        &opts,
    )
    .unwrap();
    let (s, c, rr) = (
        value(&d, "r_sun"),
        value(&d, "r_carrier"),
        value(&d, "r_ring"),
    );
    assert!(
        (s + k() * rr - (1.0 + k()) * c).abs() < 1e-6,
        "{s} {c} {rr}"
    );
}

#[test]
fn two_held_members_lock_and_say_so() {
    let mut asm = single(Held::Ring, 0);
    asm.relations[0].mate_b = String::new();
    let r = solve(&asm);
    let mech = r.relations[0].mechanism.as_ref().unwrap();
    assert!(
        mech.notes.iter().any(|n| n.contains("locked")),
        "{:?}",
        mech.notes
    );
    assert_eq!(r.relations[0].status, MateStatus::Satisfied);
    let d = animate_mate(&asm, "r_sun", 10.0).unwrap();
    assert_eq!(
        d.status,
        Status::Conflicting,
        "a locked set cannot be turned"
    );
}

#[test]
fn bad_tooth_counts_are_reported() {
    let mut asm = single(Held::Ring, 3);
    if let RelationKind::Planetary { ring_teeth, .. } = &mut asm.relations[0].kind {
        *ring_teeth = 30;
    }
    let r = solve(&asm);
    assert_eq!(r.relations[0].status, MateStatus::Invalid);
    assert!(r.relations[0]
        .message
        .as_ref()
        .unwrap()
        .contains("more ring teeth"));

    let mut asm = single(Held::Ring, 3);
    if let RelationKind::Planetary { ring_teeth, .. } = &mut asm.relations[0].kind {
        *ring_teeth = 61;
    }
    let r = solve(&asm);
    assert_eq!(r.relations[0].status, MateStatus::Satisfied);
    let notes = &r.relations[0].mechanism.as_ref().unwrap().notes;
    assert!(
        notes.iter().any(|n| n.contains("profile shift")),
        "{notes:?}"
    );
}

/// A motion study's way of driving: 10° steps of the motor, each solve from
/// the last pose, over several turns; the output's speed ratio and direction
/// are read from consecutive samples.
#[test]
fn two_stage_reducer_through_a_motion_study() {
    let mut asm = Assembly::default();
    let s1 = stage(&mut asm, "a_", 0.0, Held::Ring, 3);
    let mut s2 = stage(&mut asm, "b_", 20.0, Held::Ring, 3);
    // Stage 2's sun is keyed to stage 1's carrier: one rigid body, and the
    // relation reads stage 1's carrier joint as its sun.
    asm.groups.push(Group {
        id: "g".into(),
        name: "carrier 1 + sun 2".into(),
        instances: vec!["a_carrier".into(), "b_sun".into()],
        suppressed: false,
    });
    asm.mates.retain(|m| m.id != "b_r_sun");
    s2.mate_a = s1.mate_b.clone();
    asm.relations.push(s1);
    asm.relations.push(s2);
    let r = solve(&asm);
    assert_eq!(r.dof, 1, "{:?} {:?}", r.status, r.warnings);
    assert!(r
        .relations
        .iter()
        .all(|x| x.status == MateStatus::Satisfied));

    let want = (1.0 + k()) * (1.0 + k());
    let opts = SolveOptions {
        analyse: false,
        ..Default::default()
    };
    let mut cur = asm.clone();
    let dt = 0.01; // s per sample: 10° per sample is 1000 °/s at the motor
    let mut prev_out = 0.0;
    let mut out_unwrapped = 0.0;
    for step in 1..=108 {
        let motor = 10.0 * step as f64; // three turns
        let d = animate_mates(&cur, &[("a_r_sun".into(), None, motor)], &opts).unwrap();
        assert!(d.max_residual < 1e-8, "step {step}: {}", d.max_residual);
        let out = value(&d, "b_r_carrier");
        let delta = ((out - prev_out + 540.0).rem_euclid(360.0)) - 180.0;
        let speed_in = 10.0 / dt;
        let speed_out = delta / dt;
        assert!(speed_out > 0.0, "the output turns the motor's way");
        assert!(
            (speed_in / speed_out - want).abs() < 1e-5,
            "step {step}: i = {}",
            speed_in / speed_out
        );
        out_unwrapped += delta;
        prev_out = out;
        cur = apply_result(&cur, &d);
    }
    assert!((1080.0 / out_unwrapped - want).abs() < 1e-5);
}

#[test]
fn cycloidal_stage_turns_back_by_one_over_lobes() {
    let (pins, lobes, e) = (12u32, 11u32, 1.5);
    let mut asm = Assembly {
        instances: vec![
            inst("frame", IDENTITY, true),
            inst("eccentric", IDENTITY, false),
            inst("disc", pose(0.0, [e, 0.0, 5.0]), false),
            inst("flange", pose(0.0, [0.0, 0.0, 10.0]), false),
        ],
        connectors: vec![
            conn("g_in", "frame", [0.0; 3]),
            conn("c_in", "eccentric", [0.0; 3]),
            conn("g_out", "frame", [0.0, 0.0, 10.0]),
            conn("c_out", "flange", [0.0; 3]),
            conn("ecc_lobe", "eccentric", [e, 0.0, 5.0]),
            conn("c_disc", "disc", [0.0; 3]),
        ],
        mates: vec![
            revolute("r_in", "g_in", "c_in"),
            revolute("r_out", "g_out", "c_out"),
            revolute("r_disc", "ecc_lobe", "c_disc"),
        ],
        ..Default::default()
    };
    asm.relations.push(Relation {
        id: "cyc".into(),
        name: String::new(),
        kind: RelationKind::Cycloidal {
            pins,
            lobes,
            disc: "r_disc".into(),
        },
        mate_a: "r_in".into(),
        mate_b: "r_out".into(),
        reverse: false,
        suppressed: false,
    });
    let r = solve(&asm);
    assert_eq!(r.dof, 1);
    let mech = r.relations[0].mechanism.as_ref().unwrap();
    assert!(
        (mech.ratio.unwrap() + lobes as f64).abs() < 1e-12,
        "i = −lobes"
    );
    let mut cur = asm.clone();
    for step in 1..=24 {
        let th = 15.0 * step as f64;
        let d = animate_mate(&cur, "r_in", th).unwrap();
        assert!(d.max_residual < 1e-8);
        let out = value(&d, "r_out");
        let want = -th / lobes as f64;
        assert!(
            ((out - want + 540.0).rem_euclid(360.0) - 180.0).abs() < 1e-6,
            "{out} vs {want}"
        );
        // The disc's centre orbits on the eccentric; it turns with the output.
        let t = &d.transforms["disc"];
        let a = th.to_radians();
        assert!((t[3] - e * a.cos()).abs() < 1e-6 && (t[7] - e * a.sin()).abs() < 1e-6);
        assert!(((rot_of(t) - want + 540.0).rem_euclid(360.0) - 180.0).abs() < 1e-6);
        cur = apply_result(&cur, &d);
    }
}

#[test]
fn relations_serialise_and_old_documents_load() {
    // An old relation (no new fields anywhere) still loads.
    let old: Relation = serde_json::from_str(
        r#"{"id":"r","kind":{"type":"gear","ratio":2},"mate_a":"a","mate_b":"b"}"#,
    )
    .unwrap();
    assert_eq!(old.kind, RelationKind::Gear { ratio: 2.0 });
    // A planetary with only what it needs: ring held, no planets.
    let p: Relation = serde_json::from_str(
        r#"{"id":"p","kind":{"type":"planetary","sun_teeth":36,"ring_teeth":60},"mate_a":"s","mate_b":"c"}"#,
    )
    .unwrap();
    assert_eq!(
        p.kind,
        RelationKind::Planetary {
            sun_teeth: 36,
            ring_teeth: 60,
            ring: String::new(),
            planet_teeth: None,
            planets: vec![]
        }
    );
    let full = single(Held::Nothing, 3).relations.remove(0);
    let back: Relation = serde_json::from_str(&serde_json::to_string(&full).unwrap()).unwrap();
    assert_eq!(back, full);
    let c: Relation = serde_json::from_str(
        r#"{"id":"c","kind":{"type":"cycloidal","pins":12,"lobes":11},"mate_a":"i","mate_b":"o"}"#,
    )
    .unwrap();
    assert_eq!(c.kind.extra_mates(), Vec::<&str>::new());
    let json = serde_json::to_value(&c).unwrap();
    assert!(
        json["kind"].get("disc").is_none(),
        "empty fields stay out of the file"
    );
    // A solve result without the new report still parses (older servers).
    let sr: RelationResult =
        serde_json::from_str(r#"{"id":"r","status":"satisfied","residual":0}"#).unwrap();
    assert!(sr.mechanism.is_none());
}
