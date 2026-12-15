//! Drive kinematics: the wheels of a mobile base tied to the motion of the base.
//!
//! A [`Drive`] names the chassis instance, the ground frame on it and, per
//! wheel, the revolute mate it spins on (and for swerve the one it steers on).
//! Nothing about the layout is typed in: wheel positions, wheelbase, track
//! width, rolling directions and radii are read from the instance transforms
//! ([`drive_geometry`]), so moving a wheel in the assembly changes the
//! kinematics, and a wheel mounted the other way round turns the other way.
//!
//! Units and signs (ROS REP 103 style, in document millimetres):
//! - The base frame has its origin on the ground under the base, x forward,
//!   y left, z up. A body twist is `vx`, `vy` (mm/s, base frame) and `omega`
//!   (rad/s, counter-clockwise seen from above).
//! - A wheel speed is rad/s of its spin mate's value: positive turns the
//!   wheel's side of the mate positively about connector A′'s z (the wheel's
//!   side is found through the mates, so either connector may be the wheel's).
//! - Odometry poses are `x`, `y` (mm) and `theta` (rad) of the base frame in
//!   the frame it started from.
//!
//! The model (one row per wheel, solved by least squares for the body twist):
//! - Every wheel's contact point moves at `v_i = (vx − ω·y_i, vy + ω·x_i)`.
//! - A plain wheel (differential, skid steer, tank sprocket) rolls along
//!   `d_i = a_i × z` (a_i its spin axis): `ω_i·r_i = v_i · d_i`. Its sideways
//!   slip is not modelled, so a differential drive has no `vy`.
//! - A wheel with rollers at angle γ to its axis (mecanum ±45°, omni 90°)
//!   is free across its roller axis `u = cos γ·a + sin γ·d`, so only
//!   `v_i · u` is driven: `ω_i·r_i = v_i · (d_i + cot γ · a_i)`.
//! - A swerve module turns its wheel to `v_i`'s heading (never more than a
//!   quarter turn: past that it reverses the wheel instead) and spins it at
//!   `|v_i| / r_i`.
//!
//! Forward kinematics stacks those rows (two per swerve module) and solves
//! them in the least-squares sense with an SVD, so redundant wheels average
//! and a direction no wheel drives (a differential's `vy`) comes back 0.

use std::collections::{BTreeMap, HashSet, VecDeque};

use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};

use crate::math::{rot_x, rot_z, wrap, Frame, V3};
use crate::model::{Assembly, MateKind, Transform, IDENTITY};
use crate::solver::{
    animate_mates, apply_result, solve_with, AssemblyError, SolveOptions, SolveResult,
};

fn identity() -> Transform {
    IDENTITY
}

/// How the wheels of a drive move the base.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DriveKind {
    /// Two (or more) fixed wheels each side, skid steering: no sideways motion.
    Differential,
    /// Mecanum wheels (rollers at ±45°): holonomic.
    Mecanum,
    /// Omni wheels (rollers at 90°), three or four: holonomic.
    Omni,
    /// Steered and driven modules: holonomic.
    Swerve,
    /// Tank tracks: a differential drive on the track sprockets.
    Tank,
}

impl DriveKind {
    /// Whether the base can move sideways (`vy`).
    pub fn holonomic(self) -> bool {
        matches!(
            self,
            DriveKind::Mecanum | DriveKind::Omni | DriveKind::Swerve
        )
    }
}

/// A gearmotor's linear torque–speed curve at its rated voltage, at the output shaft.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MotorSpec {
    /// Output speed with no load (rpm, after the gearbox).
    pub no_load_rpm: f64,
    /// Output torque at stall (N·m, after the gearbox).
    pub stall_torque: f64,
    /// Gearbox reduction (motor turns per output turn); for display, the curve is already at the output.
    #[serde(default = "one")]
    pub gear_ratio: f64,
    /// Volts the curve is for.
    #[serde(default)]
    pub rated_voltage: f64,
}

fn one() -> f64 {
    1.0
}

impl MotorSpec {
    /// No-load output speed in rad/s.
    pub fn max_speed(&self) -> f64 {
        self.no_load_rpm * std::f64::consts::TAU / 60.0
    }
    /// Output torque (N·m) at `rpm` on the linear curve, 0 past no-load speed.
    pub fn torque_at(&self, rpm: f64) -> f64 {
        if self.no_load_rpm <= 0.0 {
            return 0.0;
        }
        (self.stall_torque * (1.0 - rpm.abs() / self.no_load_rpm)).max(0.0)
    }
}

/// One wheel (or track sprocket, or swerve module) of a drive.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriveWheel {
    #[serde(default)]
    pub name: String,
    /// The wheel instance: its origin, projected onto the spin axis, is the wheel centre.
    pub instance: String,
    /// The revolute (or cylindrical) mate the wheel spins on.
    pub mate: String,
    /// Swerve: the revolute mate the module steers on (axis vertical).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer_mate: Option<String>,
    /// Angle (degrees) of the rollers in contact with the ground from the
    /// wheel's spin axis towards its rolling direction: ±45 mecanum, 90 omni,
    /// none for a plain wheel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roller_angle: Option<f64>,
    /// Rolling radius (mm). Without it, the axle's height above the ground;
    /// a track sprocket sets its pitch radius here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    /// The motor turning the wheel, for speed limits and torque.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motor: Option<MotorSpec>,
}

/// The last odometry a client recorded on the drive (the solver never reads it).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct DriveState {
    #[serde(default)]
    pub pose: Pose2,
    #[serde(default)]
    pub twist: BodyTwist,
    /// Wheel speeds (rad/s), in `wheels` order.
    #[serde(default)]
    pub wheel_speeds: Vec<f64>,
    /// Simulated seconds since the last reset.
    #[serde(default)]
    pub time: f64,
}

/// A mobile base: the chassis, its ground frame and its wheels.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Drive {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub kind: DriveKind,
    /// The chassis instance; the base frame moves with it.
    pub base: String,
    /// The base frame in the chassis instance's coordinates: origin on the
    /// ground under the base's centre, x forward, z up.
    #[serde(default = "identity")]
    pub frame: Transform,
    #[serde(default)]
    pub wheels: Vec<DriveWheel>,
    #[serde(default)]
    pub suppressed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<DriveState>,
}

/// Velocity of the base in its own frame: mm/s and rad/s.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct BodyTwist {
    pub vx: f64,
    pub vy: f64,
    pub omega: f64,
}

impl BodyTwist {
    pub fn new(vx: f64, vy: f64, omega: f64) -> Self {
        BodyTwist { vx, vy, omega }
    }
}

/// A planar pose: mm and rad.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Pose2 {
    pub x: f64,
    pub y: f64,
    pub theta: f64,
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum DriveError {
    #[error("unknown drive `{0}`")]
    UnknownDrive(String),
    #[error("drive `{0}` is suppressed")]
    Suppressed(String),
    #[error("drive `{0}` has no wheels")]
    NoWheels(String),
    #[error("unknown instance `{0}`")]
    UnknownInstance(String),
    #[error("unknown mate `{0}`")]
    UnknownMate(String),
    #[error("unknown connector `{0}`")]
    UnknownConnector(String),
    #[error("mate `{0}` is a {1:?} mate; a wheel needs a revolute or cylindrical one")]
    NotRevolute(String, MateKind),
    #[error("wheel `{0}`: its spin axis is vertical, so it cannot roll on the ground")]
    VerticalAxis(String),
    #[error("wheel `{0}`: its axle is {1:.3} mm above the ground; set a radius")]
    NoRadius(String, f64),
    #[error("{0}")]
    Solver(#[from] AssemblyError),
}

// ---------------------------------------------------------------- geometry

/// A swerve module's steering, at the current pose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SteerGeometry {
    pub mate: String,
    /// +1 when the steer mate's value grows as the module turns counter-clockwise seen from above.
    pub sign: f64,
}

/// A wheel as the kinematics see it, in the base frame at the current pose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WheelGeometry {
    pub name: String,
    pub instance: String,
    pub mate: String,
    /// Wheel centre on the ground plane (mm).
    pub position: [f64; 2],
    /// Axle height above the ground (mm).
    pub height: f64,
    /// Rolling radius (mm).
    pub radius: f64,
    /// Positive spin axis (unit, base frame).
    pub axis: [f64; 3],
    /// Ground direction the centre moves for positive spin (unit): `axis × z`.
    pub rolling: [f64; 2],
    /// Heading of `rolling` from the base's x axis (rad).
    pub heading: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roller_angle: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer: Option<SteerGeometry>,
    /// Fastest the motor turns the wheel (rad/s).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_speed: Option<f64>,
}

impl WheelGeometry {
    /// A wheel at `position` spinning about `axis` (base frame), for tests and
    /// for clients that know their layout; `drive_geometry` reads it from an assembly.
    pub fn new(
        name: &str,
        position: [f64; 2],
        axis: [f64; 3],
        radius: f64,
        roller_angle: Option<f64>,
    ) -> Self {
        let a = V3::from(axis).normalize();
        let (rolling, heading) = rolling_of(a).unwrap_or(([1.0, 0.0], 0.0));
        WheelGeometry {
            name: name.into(),
            instance: String::new(),
            mate: String::new(),
            position,
            height: radius,
            radius,
            axis: [a.x, a.y, a.z],
            rolling,
            heading,
            roller_angle,
            steer: None,
            max_speed: None,
        }
    }

    /// The same wheel steered to `heading` (rad) about the vertical: for swerve modules.
    pub fn steered(mut self, heading: f64) -> Self {
        let (s, c) = heading.sin_cos();
        self.rolling = [c, s];
        self.heading = heading;
        // axis × z = rolling  ⇒  axis = z × rolling (horizontal).
        self.axis = [-s, c, 0.0];
        self.steer.get_or_insert(SteerGeometry {
            mate: String::new(),
            sign: 1.0,
        });
        self
    }

    /// The horizontal unit spin axis.
    fn axle(&self) -> [f64; 2] {
        // rolling = axle × z  ⇒  axle = z × rolling = (−r_y, r_x).
        [-self.rolling[1], self.rolling[0]]
    }

    /// The ground direction this wheel drives: `d + cot γ · a`.
    fn driven(&self) -> [f64; 2] {
        let d = self.rolling;
        match self.roller_angle {
            Some(g) if g.to_radians().sin().abs() > 1e-9 => {
                let k = g.to_radians().cos() / g.to_radians().sin();
                let a = self.axle();
                [d[0] + k * a[0], d[1] + k * a[1]]
            }
            _ => d,
        }
    }
}

/// `a × z` normalised on the ground and its heading, or None for a vertical axis.
fn rolling_of(a: V3) -> Option<([f64; 2], f64)> {
    let (x, y) = (a.y, -a.x);
    let n = x.hypot(y);
    (n > 1e-6).then(|| ([x / n, y / n], y.atan2(x)))
}

/// A drive's wheels at the current pose, with the dimensions they span.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriveGeometry {
    pub id: String,
    pub kind: DriveKind,
    pub wheels: Vec<WheelGeometry>,
    /// Between the front and rear wheel centres (mm, along x).
    pub wheelbase: f64,
    /// Between the left and right wheel centres (mm, along y).
    pub track_width: f64,
    /// The base frame in the assembly (row-major 4×4).
    pub base_frame: Transform,
}

/// Instances joined to `start` through non-suppressed mates and rigid
/// groups, without crossing the mates in `cut`.
pub fn cluster(asm: &Assembly, start: &str, cut: &HashSet<&str>) -> HashSet<String> {
    let inst_of = |c: &str| asm.connector(c).map(|c| c.instance.as_str());
    let mut seen: HashSet<String> = HashSet::from([start.to_string()]);
    let mut queue = VecDeque::from([start.to_string()]);
    while let Some(cur) = queue.pop_front() {
        let mut next: Vec<&str> = Vec::new();
        for m in asm
            .mates
            .iter()
            .filter(|m| !m.suppressed && !cut.contains(m.id.as_str()))
        {
            let (a, b) = (inst_of(&m.a), inst_of(&m.b));
            if a == Some(cur.as_str()) {
                next.extend(b);
            } else if b == Some(cur.as_str()) {
                next.extend(a);
            }
        }
        for g in asm
            .groups
            .iter()
            .filter(|g| !g.suppressed && g.instances.contains(&cur))
        {
            next.extend(g.instances.iter().map(String::as_str));
        }
        for n in next {
            if seen.insert(n.to_string()) {
                queue.push_back(n.to_string());
            }
        }
    }
    seen
}

/// A mate's connector A′ (offset, angle and flip applied) in the assembly,
/// with `transforms` overriding instance poses.
fn aprime_world(
    asm: &Assembly,
    mate: &str,
    transforms: Option<&BTreeMap<String, Transform>>,
) -> Result<(Frame, String, String), DriveError> {
    let m = asm
        .mate(mate)
        .ok_or_else(|| DriveError::UnknownMate(mate.into()))?;
    let ca = asm
        .connector(&m.a)
        .ok_or_else(|| DriveError::UnknownConnector(m.a.clone()))?;
    let cb = asm
        .connector(&m.b)
        .ok_or_else(|| DriveError::UnknownConnector(m.b.clone()))?;
    let pose = pose_of(asm, &ca.instance, transforms)?;
    let mut off = Frame::translation(V3::from(m.offset))
        .mul(&Frame::rotation(rot_z(m.angle_offset.to_radians())));
    if m.flip {
        off = off.mul(&Frame::rotation(rot_x(std::f64::consts::PI)));
    }
    let local = Frame::from_axes(ca.origin, ca.x_axis, ca.z_axis).mul(&off);
    Ok((pose.mul(&local), ca.instance.clone(), cb.instance.clone()))
}

fn pose_of(
    asm: &Assembly,
    id: &str,
    transforms: Option<&BTreeMap<String, Transform>>,
) -> Result<Frame, DriveError> {
    let inst = asm
        .instance(id)
        .ok_or_else(|| DriveError::UnknownInstance(id.into()))?;
    Ok(Frame::from_transform(
        transforms
            .and_then(|t| t.get(id))
            .unwrap_or(&inst.transform),
    ))
}

fn rotating_mate(asm: &Assembly, mate: &str) -> Result<(), DriveError> {
    let m = asm
        .mate(mate)
        .ok_or_else(|| DriveError::UnknownMate(mate.into()))?;
    match m.kind {
        MateKind::Revolute | MateKind::Cylindrical => Ok(()),
        k => Err(DriveError::NotRevolute(mate.into(), k)),
    }
}

/// +1 when the mate's B side holds `side` (so positive values turn it positively about A′ z), −1 for the A side.
fn side_sign(a_inst: &str, b_inst: &str, side: &HashSet<String>) -> f64 {
    if side.contains(b_inst) {
        1.0
    } else if side.contains(a_inst) {
        -1.0
    } else {
        1.0
    }
}

/// The drive's mates (spin and steer), which split the robot into the chassis and the parts they turn.
fn drive_mates(d: &Drive) -> HashSet<&str> {
    d.wheels
        .iter()
        .flat_map(|w| std::iter::once(w.mate.as_str()).chain(w.steer_mate.as_deref()))
        .collect()
}

/// The drive's wheels where `transforms` (or the instances' own poses) put them.
pub fn drive_geometry(
    asm: &Assembly,
    drive: &str,
    transforms: Option<&BTreeMap<String, Transform>>,
) -> Result<DriveGeometry, DriveError> {
    let d = asm
        .drives
        .iter()
        .find(|d| d.id == drive)
        .ok_or_else(|| DriveError::UnknownDrive(drive.into()))?;
    if d.suppressed {
        return Err(DriveError::Suppressed(drive.into()));
    }
    if d.wheels.is_empty() {
        return Err(DriveError::NoWheels(drive.into()));
    }
    let base = pose_of(asm, &d.base, transforms)?.mul(&Frame::from_transform(&d.frame));
    let to_base = base.inverse();
    let all_drive = drive_mates(d);
    let mut wheels = Vec::with_capacity(d.wheels.len());
    for w in &d.wheels {
        let label = if w.name.is_empty() {
            w.instance.clone()
        } else {
            w.name.clone()
        };
        rotating_mate(asm, &w.mate)?;
        let (ap, a_inst, b_inst) = aprime_world(asm, &w.mate, transforms)?;
        // The wheel's rigid cluster (wheel, hub, screws): the side of the spin mate it is on.
        let wheel_side = cluster(asm, &w.instance, &all_drive);
        let axis_w = ap.r.column(2) * side_sign(&a_inst, &b_inst, &wheel_side);
        let centre_w = {
            let p = pose_of(asm, &w.instance, transforms)?.o;
            ap.o + axis_w * axis_w.dot(&(p - ap.o))
        };
        let c = to_base.point(centre_w);
        let a = to_base.r * axis_w;
        let (rolling, heading) =
            rolling_of(a).ok_or_else(|| DriveError::VerticalAxis(label.clone()))?;
        let radius = w.radius.unwrap_or(c.z);
        // NaN (a broken transform) fails too.
        if radius.is_nan() || radius <= 1e-6 {
            return Err(DriveError::NoRadius(label, c.z));
        }
        let steer = match &w.steer_mate {
            Some(sm) => {
                rotating_mate(asm, sm)?;
                let (sp, sa, sb) = aprime_world(asm, sm, transforms)?;
                // The module's side: everything the steer mate turns (wheel, its motor, the module bracket).
                let cut: HashSet<&str> = HashSet::from([sm.as_str()]);
                let module = cluster(asm, &w.instance, &cut);
                let up = (to_base.r * sp.r.column(2)).z * side_sign(&sa, &sb, &module);
                Some(SteerGeometry {
                    mate: sm.clone(),
                    sign: if up >= 0.0 { 1.0 } else { -1.0 },
                })
            }
            None => None,
        };
        wheels.push(WheelGeometry {
            name: label,
            instance: w.instance.clone(),
            mate: w.mate.clone(),
            position: [c.x, c.y],
            height: c.z,
            radius,
            axis: [a.x, a.y, a.z],
            rolling,
            heading,
            roller_angle: w.roller_angle,
            steer,
            max_speed: w.motor.map(|m| m.max_speed()),
        });
    }
    let span = |k: usize| {
        let (lo, hi) = wheels
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), w| {
                (lo.min(w.position[k]), hi.max(w.position[k]))
            });
        hi - lo
    };
    Ok(DriveGeometry {
        id: d.id.clone(),
        kind: d.kind,
        wheelbase: span(0),
        track_width: span(1),
        base_frame: base.to_transform(),
        wheels,
    })
}

// ---------------------------------------------------------------- kinematics

/// What one wheel must do for a body twist.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct WheelCommand {
    /// Spin speed (rad/s) about the spin mate's axis.
    pub speed: f64,
    /// Swerve: the heading the wheel rolls along (rad, base frame).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading: Option<f64>,
    /// Swerve: how far the steer mate turns to get there (rad, in the mate's sense).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer_delta: Option<f64>,
}

impl DriveGeometry {
    /// The contact-point velocity of wheel `w` for `t` (mm/s).
    fn contact_velocity(w: &WheelGeometry, t: BodyTwist) -> [f64; 2] {
        [
            t.vx - t.omega * w.position[1],
            t.vy + t.omega * w.position[0],
        ]
    }

    /// Inverse kinematics: wheel speeds (and swerve headings) for a body twist.
    pub fn wheel_speeds(&self, t: BodyTwist) -> Vec<WheelCommand> {
        self.wheels
            .iter()
            .map(|w| {
                let v = Self::contact_velocity(w, t);
                if let Some(s) = &w.steer {
                    let speed = v[0].hypot(v[1]);
                    if speed < 1e-9 {
                        return WheelCommand {
                            speed: 0.0,
                            heading: Some(w.heading),
                            steer_delta: Some(0.0),
                        };
                    }
                    let mut delta = wrap(v[1].atan2(v[0]) - w.heading);
                    let mut sign = 1.0;
                    // Never steer more than a quarter turn: reverse the wheel instead.
                    if delta.abs() > std::f64::consts::FRAC_PI_2 + 1e-12 {
                        delta = wrap(delta - std::f64::consts::PI);
                        sign = -1.0;
                    }
                    let heading = wrap(w.heading + delta);
                    return WheelCommand {
                        speed: sign * speed / w.radius,
                        heading: Some(heading),
                        steer_delta: Some(delta * s.sign),
                    };
                }
                let e = w.driven();
                WheelCommand {
                    speed: (v[0] * e[0] + v[1] * e[1]) / w.radius,
                    heading: None,
                    steer_delta: None,
                }
            })
            .collect()
    }

    /// Scales every wheel down by the same factor so none passes its motor's
    /// top speed (the motion keeps its direction); returns the factor (≤ 1).
    pub fn limit(&self, cmds: &mut [WheelCommand]) -> f64 {
        let k = self
            .wheels
            .iter()
            .zip(cmds.iter())
            .filter_map(|(w, c)| {
                w.max_speed
                    .filter(|m| *m > 0.0 && c.speed.abs() > *m)
                    .map(|m| m / c.speed.abs())
            })
            .fold(1.0_f64, f64::min);
        if k < 1.0 {
            for c in cmds.iter_mut() {
                c.speed *= k;
            }
        }
        k
    }

    /// Forward kinematics: the body twist that best explains wheel `speeds`
    /// (rad/s, in `wheels` order). `headings` are swerve headings (rad), in
    /// `wheels` order; omitted, the current ones.
    pub fn body_twist(&self, speeds: &[f64], headings: Option<&[f64]>) -> BodyTwist {
        let mut rows: Vec<([f64; 3], f64)> = Vec::new();
        for (k, w) in self.wheels.iter().enumerate() {
            let s = speeds.get(k).copied().unwrap_or(0.0) * w.radius;
            let (x, y) = (w.position[0], w.position[1]);
            if w.steer.is_some() {
                let h = headings
                    .and_then(|h| h.get(k).copied())
                    .unwrap_or(w.heading);
                rows.push(([1.0, 0.0, -y], s * h.cos()));
                rows.push(([0.0, 1.0, x], s * h.sin()));
            } else {
                let e = w.driven();
                rows.push(([e[0], e[1], x * e[1] - y * e[0]], s));
            }
        }
        // Columns are scaled to unit norm so the SVD's cut-off compares like with like (mm/s against mm·rad/s).
        let a = DMatrix::from_fn(rows.len(), 3, |i, j| rows[i].0[j]);
        let b = DVector::from_iterator(rows.len(), rows.iter().map(|r| r.1));
        let scale: Vec<f64> = (0..3)
            .map(|j| a.column(j).norm())
            .map(|n| if n > 1e-12 { n } else { 1.0 })
            .collect();
        let a = DMatrix::from_fn(a.nrows(), 3, |i, j| a[(i, j)] / scale[j]);
        let svd = a.svd(true, true);
        let smax = svd.singular_values.max();
        let x = svd
            .solve(&b, (smax * 1e-9).max(1e-12))
            .unwrap_or_else(|_| DVector::zeros(3));
        BodyTwist::new(x[0] / scale[0], x[1] / scale[1], x[2] / scale[2])
    }
}

// ---------------------------------------------------------------- odometry

/// Moves `pose` by twist `t` held for `dt` seconds (the exact SE(2)
/// exponential, so a constant spin while driving traces an arc, not a polygon).
pub fn integrate(pose: Pose2, t: BodyTwist, dt: f64) -> Pose2 {
    let d = body_delta(t, dt);
    let (s, c) = pose.theta.sin_cos();
    Pose2 {
        x: pose.x + c * d.x - s * d.y,
        y: pose.y + s * d.x + c * d.y,
        theta: pose.theta + d.theta,
    }
}

/// The displacement over `dt` of twist `t`, in the base frame at the start.
pub fn body_delta(t: BodyTwist, dt: f64) -> Pose2 {
    let th = t.omega * dt;
    // sin(th)/ω and (1 − cos th)/ω, by series near ω = 0.
    let (a, b) = if th.abs() < 1e-6 {
        (dt * (1.0 - th * th / 6.0), dt * th / 2.0)
    } else {
        (th.sin() / t.omega, (1.0 - th.cos()) / t.omega)
    };
    Pose2 {
        x: a * t.vx - b * t.vy,
        y: b * t.vx + a * t.vy,
        theta: th,
    }
}

/// Dead-reckoning state: integrates measured wheel speeds through forward kinematics.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Odometry {
    pub pose: Pose2,
    pub twist: BodyTwist,
    pub time: f64,
}

impl Odometry {
    /// One step: wheel speeds (rad/s) held for `dt` seconds.
    pub fn step(
        &mut self,
        g: &DriveGeometry,
        speeds: &[f64],
        headings: Option<&[f64]>,
        dt: f64,
    ) -> Pose2 {
        self.twist = g.body_twist(speeds, headings);
        self.pose = integrate(self.pose, self.twist, dt);
        self.time += dt;
        self.pose
    }
}

// ---------------------------------------------------------------- driving the assembly

/// The result of [`drive_step`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DriveStep {
    /// The twist the wheels achieve (a differential drops `vy`; motor limits scale it).
    pub twist: BodyTwist,
    /// The factor motor limits scaled the command by (1 = none).
    pub scale: f64,
    pub wheels: Vec<WheelCommand>,
    /// Odometry after the step.
    pub pose: Pose2,
    /// The assembly after the step: every instance joined to the chassis moved, the wheels spun and steered.
    pub result: SolveResult,
}

/// The rigid motion (assembly coordinates) that moves base frame `f` by `d` in its own frame.
fn world_motion(f: &Frame, d: Pose2) -> Frame {
    let local = Frame {
        r: rot_z(d.theta),
        o: V3::new(d.x, d.y, 0.0),
    };
    f.mul(&local).mul(&f.inverse())
}

/// Drives the base at `cmd` for `dt` seconds from odometry pose `start`:
/// wheel speeds by inverse kinematics (scaled to the motors), the twist they
/// achieve by forward kinematics, then the whole robot moved along it and
/// every spin and steer mate turned by the solver (relations follow). Long
/// steps are split so no wheel turns more than an eighth of a turn at once,
/// because the solver drives a rotation the short way round.
pub fn drive_step(
    asm: &Assembly,
    drive: &str,
    cmd: BodyTwist,
    dt: f64,
    start: Pose2,
) -> Result<DriveStep, DriveError> {
    let d = asm
        .drives
        .iter()
        .find(|d| d.id == drive)
        .ok_or_else(|| DriveError::UnknownDrive(drive.into()))?;
    let g = drive_geometry(asm, drive, None)?;
    let mut cmds = g.wheel_speeds(cmd);
    let scale = g.limit(&mut cmds);
    let speeds: Vec<f64> = cmds.iter().map(|c| c.speed).collect();
    let headings: Vec<f64> = cmds
        .iter()
        .zip(&g.wheels)
        .map(|(c, w)| c.heading.unwrap_or(w.heading))
        .collect();
    let twist = g.body_twist(&speeds, Some(&headings));

    let robot = cluster(asm, &d.base, &HashSet::new());
    let opts = SolveOptions {
        analyse: false,
        ..Default::default()
    };
    let turn = speeds.iter().fold(0.0_f64, |m, s| m.max((s * dt).abs()));
    let n = ((turn / std::f64::consts::FRAC_PI_4).ceil() as usize).clamp(1, 10_000);
    let h = dt / n as f64;
    let mut cur = asm.clone();
    let mut values = mate_values(&cur, &opts)?;
    let mut result = None;
    for k in 0..n {
        let base = pose_of(&cur, &d.base, None)?.mul(&Frame::from_transform(&d.frame));
        let m = world_motion(&base, body_delta(twist, h));
        for i in cur.instances.iter_mut().filter(|i| robot.contains(&i.id)) {
            i.transform = m.mul(&Frame::from_transform(&i.transform)).to_transform();
        }
        let mut drives: Vec<(String, Option<crate::model::Dof>, f64)> = Vec::new();
        for (w, c) in d.wheels.iter().zip(&cmds) {
            let v = values.get(&w.mate).copied().unwrap_or(0.0) + (c.speed * h).to_degrees();
            values.insert(w.mate.clone(), v);
            drives.push((w.mate.clone(), Some(crate::model::Dof::Rz), v));
            if let (Some(sm), Some(delta)) = (&w.steer_mate, c.steer_delta) {
                // Steer in the first sub-step; the solver turns the shortest way, which `delta` already is.
                let v = values.get(sm).copied().unwrap_or(0.0)
                    + if k == 0 { delta.to_degrees() } else { 0.0 };
                values.insert(sm.clone(), v);
                drives.push((sm.clone(), Some(crate::model::Dof::Rz), v));
            }
        }
        let r = animate_mates(&cur, &drives, &opts)?;
        cur = apply_result(&cur, &r);
        result = Some(r);
    }
    Ok(DriveStep {
        twist,
        scale,
        wheels: cmds,
        pose: integrate(start, twist, dt),
        result: result.expect("at least one sub-step"),
    })
}

/// Every rotating mate's Rz value (deg) at the assembly's pose.
fn mate_values(asm: &Assembly, opts: &SolveOptions) -> Result<BTreeMap<String, f64>, DriveError> {
    let r = solve_with(asm, opts);
    Ok(r.mates
        .iter()
        .filter_map(|m| {
            m.values
                .iter()
                .find(|v| v.dof == crate::model::Dof::Rz)
                .map(|v| (m.id.clone(), v.value))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f64 = 1e-9;

    fn close(a: f64, b: f64, what: &str) {
        assert!((a - b).abs() < 1e-6 * (1.0 + b.abs()), "{what}: {a} != {b}");
    }

    /// Four wheels at (±lx, ±ly), axes along +y (every wheel spins about the base's left).
    fn four(lx: f64, ly: f64, r: f64, rollers: [Option<f64>; 4]) -> DriveGeometry {
        // FL, FR, RL, RR.
        let at = [[lx, ly], [lx, -ly], [-lx, ly], [-lx, -ly]];
        DriveGeometry {
            id: "d".into(),
            kind: DriveKind::Mecanum,
            wheels: (0..4)
                .map(|k| {
                    WheelGeometry::new(
                        ["fl", "fr", "rl", "rr"][k],
                        at[k],
                        [0.0, 1.0, 0.0],
                        r,
                        rollers[k],
                    )
                })
                .collect(),
            wheelbase: 2.0 * lx,
            track_width: 2.0 * ly,
            base_frame: IDENTITY,
        }
    }

    /// The textbook mecanum inverse kinematics (rollers in an X seen from above:
    /// FL and RR at −45°, FR and RL at +45°), wheel axes all pointing left.
    fn mecanum_textbook(lx: f64, ly: f64, r: f64, t: BodyTwist) -> [f64; 4] {
        let k = lx + ly;
        [
            (t.vx - t.vy - k * t.omega) / r,
            (t.vx + t.vy + k * t.omega) / r,
            (t.vx + t.vy - k * t.omega) / r,
            (t.vx - t.vy + k * t.omega) / r,
        ]
    }

    fn mecanum() -> DriveGeometry {
        four(
            150.0,
            200.0,
            50.0,
            [Some(-45.0), Some(45.0), Some(45.0), Some(-45.0)],
        )
    }

    fn speeds(g: &DriveGeometry, t: BodyTwist) -> Vec<f64> {
        g.wheel_speeds(t).iter().map(|c| c.speed).collect()
    }

    #[test]
    fn mecanum_forward_turns_every_wheel_the_same() {
        let g = mecanum();
        let s = speeds(&g, BodyTwist::new(500.0, 0.0, 0.0));
        for v in &s {
            close(*v, 10.0, "forward 500 mm/s on r = 50");
        }
        let fk = g.body_twist(&s, None);
        close(fk.vx, 500.0, "vx");
        close(fk.vy, 0.0, "vy");
        close(fk.omega, 0.0, "omega");
    }

    #[test]
    fn mecanum_strafe_counter_turns_the_diagonals() {
        let g = mecanum();
        let t = BodyTwist::new(0.0, 300.0, 0.0);
        let s = speeds(&g, t);
        let want = mecanum_textbook(150.0, 200.0, 50.0, t);
        for k in 0..4 {
            close(s[k], want[k], "strafe");
        }
        // Left strafe: FL and RR back, FR and RL forward.
        assert!(s[0] < 0.0 && s[3] < 0.0 && s[1] > 0.0 && s[2] > 0.0);
        let fk = g.body_twist(&s, None);
        close(fk.vy, 300.0, "vy");
        assert!(fk.vx.abs() < EPS && fk.omega.abs() < EPS);
    }

    #[test]
    fn mecanum_spin_uses_lx_plus_ly() {
        let g = mecanum();
        let t = BodyTwist::new(0.0, 0.0, 1.5);
        let s = speeds(&g, t);
        let want = mecanum_textbook(150.0, 200.0, 50.0, t);
        for k in 0..4 {
            close(s[k], want[k], "spin");
        }
        close(s[1], 350.0 * 1.5 / 50.0, "FR at (lx + ly)·ω / r");
        let fk = g.body_twist(&s, None);
        close(fk.omega, 1.5, "omega");
    }

    #[test]
    fn mecanum_combined_matches_textbook() {
        let g = mecanum();
        let t = BodyTwist::new(220.0, -130.0, 0.7);
        let s = speeds(&g, t);
        let want = mecanum_textbook(150.0, 200.0, 50.0, t);
        for k in 0..4 {
            close(s[k], want[k], "combined");
        }
        let fk = g.body_twist(&s, None);
        close(fk.vx, 220.0, "vx");
        close(fk.vy, -130.0, "vy");
        close(fk.omega, 0.7, "omega");
    }

    #[test]
    fn a_wheel_mounted_the_other_way_turns_the_other_way() {
        // The right-hand wheels' axes point right (−y): same motion, opposite spin.
        let mut g = mecanum();
        for k in [1, 3] {
            let w = &g.wheels[k];
            g.wheels[k] =
                WheelGeometry::new(&w.name, w.position, [0.0, -1.0, 0.0], 50.0, w.roller_angle);
        }
        let t = BodyTwist::new(220.0, -130.0, 0.7);
        let s = speeds(&g, t);
        let want = mecanum_textbook(150.0, 200.0, 50.0, t);
        close(s[0], want[0], "FL");
        close(s[1], -want[1], "FR flipped");
        close(s[3], -want[3], "RR flipped");
        let fk = g.body_twist(&s, None);
        close(fk.vy, -130.0, "vy");
    }

    #[test]
    fn differential_drive() {
        // Two wheels, track 300, r = 40; right wheel's axis points right, as built.
        let g = DriveGeometry {
            id: "d".into(),
            kind: DriveKind::Differential,
            wheels: vec![
                WheelGeometry::new("left", [0.0, 150.0], [0.0, 1.0, 0.0], 40.0, None),
                WheelGeometry::new("right", [0.0, -150.0], [0.0, -1.0, 0.0], 40.0, None),
            ],
            wheelbase: 0.0,
            track_width: 300.0,
            base_frame: IDENTITY,
        };
        let (v, w) = (400.0, 0.8);
        let s = speeds(&g, BodyTwist::new(v, 0.0, w));
        // Textbook: ω_L = (v − ω·W/2)/r, ω_R = (v + ω·W/2)/r; the right one spins about −y, so its value is −ω_R.
        close(s[0], (v - w * 150.0) / 40.0, "left");
        close(s[1], -(v + w * 150.0) / 40.0, "right");
        let fk = g.body_twist(&s, None);
        close(fk.vx, v, "v = r(ω_R + ω_L)/2");
        close(fk.omega, w, "ω = r(ω_R − ω_L)/W");
        // A sideways command cannot be followed: no wheel drives vy.
        let s = speeds(&g, BodyTwist::new(0.0, 250.0, 0.0));
        assert!(s.iter().all(|v| v.abs() < EPS));
        assert!(g.body_twist(&s, None).vy.abs() < EPS);
    }

    #[test]
    fn skid_steer_with_four_wheels_averages() {
        let mut g = four(120.0, 160.0, 45.0, [None; 4]);
        g.kind = DriveKind::Differential;
        let s = speeds(&g, BodyTwist::new(300.0, 0.0, -0.5));
        close(s[0], (300.0 - (-0.5) * 160.0) / 45.0, "FL: v − ω·y");
        close(s[2], s[0], "RL = FL");
        let fk = g.body_twist(&s, None);
        close(fk.vx, 300.0, "vx");
        close(fk.omega, -0.5, "omega");
    }

    #[test]
    fn omni_three_wheel_kiwi() {
        // Wheels at 90°, 210°, 330° on R = 180, axes radial (outwards), rollers at 90°.
        let rr = 180.0;
        let wheels: Vec<WheelGeometry> = [90.0_f64, 210.0, 330.0]
            .iter()
            .map(|deg| {
                let (s, c) = deg.to_radians().sin_cos();
                WheelGeometry::new("w", [rr * c, rr * s], [c, s, 0.0], 30.0, Some(90.0))
            })
            .collect();
        let g = DriveGeometry {
            id: "d".into(),
            kind: DriveKind::Omni,
            wheels,
            wheelbase: 0.0,
            track_width: 0.0,
            base_frame: IDENTITY,
        };
        // Textbook: ω_i·r = −sin(θ_i)·vx + cos(θ_i)·vy + R·ω, with rolling direction a×z = (sin θ, −cos θ) ⇒ sign flips.
        let t = BodyTwist::new(250.0, -100.0, 0.9);
        let s = speeds(&g, t);
        for (k, deg) in [90.0_f64, 210.0, 330.0].iter().enumerate() {
            let th = deg.to_radians();
            let want = (th.sin() * t.vx - th.cos() * t.vy - rr * t.omega) / 30.0;
            close(s[k], want, "kiwi wheel");
        }
        let fk = g.body_twist(&s, None);
        close(fk.vx, 250.0, "vx");
        close(fk.vy, -100.0, "vy");
        close(fk.omega, 0.9, "omega");
    }

    #[test]
    fn swerve_module_angles() {
        let at = [
            [200.0, 200.0],
            [200.0, -200.0],
            [-200.0, 200.0],
            [-200.0, -200.0],
        ];
        let g = DriveGeometry {
            id: "d".into(),
            kind: DriveKind::Swerve,
            wheels: at
                .iter()
                .map(|p| WheelGeometry::new("m", *p, [0.0, 1.0, 0.0], 38.0, None).steered(0.0))
                .collect(),
            wheelbase: 400.0,
            track_width: 400.0,
            base_frame: IDENTITY,
        };
        // Pure strafe left: every module to +90°, same speed.
        let c = g.wheel_speeds(BodyTwist::new(0.0, 380.0, 0.0));
        for m in &c {
            close(
                m.heading.unwrap(),
                std::f64::consts::FRAC_PI_2,
                "strafe heading",
            );
            close(m.speed, 10.0, "strafe speed");
        }
        // Pure spin: modules tangent to the circle through them (45° off the diagonals).
        let c = g.wheel_speeds(BodyTwist::new(0.0, 0.0, 1.0));
        let r = 200.0 * std::f64::consts::SQRT_2;
        for (m, p) in c.iter().zip(at) {
            let tangent = p[0].atan2(-p[1]); // direction of (−y, x)
            let h = m.heading.unwrap();
            // Either the tangent, or its reverse with a negative speed (never more than a quarter turn).
            let same = wrap(h - tangent).abs() < 1e-9;
            let rev = wrap(h - tangent - std::f64::consts::PI).abs() < 1e-9;
            assert!(same || rev, "spin heading {h} vs {tangent}");
            close(m.speed.abs(), r / 38.0, "spin speed");
            assert!(m.steer_delta.unwrap().abs() <= std::f64::consts::FRAC_PI_2 + 1e-9);
        }
        // Forward and left with spin: the textbook atan2(vy + ωx, vx − ωy) per module.
        let t = BodyTwist::new(300.0, 100.0, 0.5);
        let c = g.wheel_speeds(t);
        for (m, p) in c.iter().zip(at) {
            let (vx, vy) = (t.vx - t.omega * p[1], t.vy + t.omega * p[0]);
            close(m.heading.unwrap(), vy.atan2(vx), "module angle");
            close(m.speed, vx.hypot(vy) / 38.0, "module speed");
        }
        let speeds: Vec<f64> = c.iter().map(|m| m.speed).collect();
        let headings: Vec<f64> = c.iter().map(|m| m.heading.unwrap()).collect();
        let fk = g.body_twist(&speeds, Some(&headings));
        close(fk.vx, 300.0, "vx");
        close(fk.vy, 100.0, "vy");
        close(fk.omega, 0.5, "omega");
    }

    #[test]
    fn swerve_reverses_instead_of_turning_round() {
        let g = DriveGeometry {
            id: "d".into(),
            kind: DriveKind::Swerve,
            wheels: vec![
                WheelGeometry::new("m", [0.0, 0.0], [0.0, 1.0, 0.0], 40.0, None).steered(0.0),
            ],
            wheelbase: 0.0,
            track_width: 0.0,
            base_frame: IDENTITY,
        };
        let c = g.wheel_speeds(BodyTwist::new(-400.0, 0.0, 0.0));
        close(c[0].steer_delta.unwrap(), 0.0, "no steer");
        close(c[0].speed, -10.0, "backwards");
    }

    #[test]
    fn motor_limits_scale_every_wheel_alike() {
        let mut g = mecanum();
        let m = MotorSpec {
            no_load_rpm: 60.0,
            stall_torque: 1.0,
            gear_ratio: 30.0,
            rated_voltage: 12.0,
        };
        for w in &mut g.wheels {
            w.max_speed = Some(m.max_speed());
        }
        let mut c = g.wheel_speeds(BodyTwist::new(1000.0, 500.0, 0.0));
        let k = g.limit(&mut c);
        assert!(k < 1.0);
        let top = c.iter().fold(0.0_f64, |a, c| a.max(c.speed.abs()));
        close(top, std::f64::consts::TAU, "fastest wheel at no-load speed");
        close(m.torque_at(30.0), 0.5, "half torque at half speed");
        close(m.torque_at(90.0), 0.0, "none past no-load");
    }

    #[test]
    fn odometry_integrates_exactly() {
        // Straight.
        let p = integrate(Pose2::default(), BodyTwist::new(500.0, 0.0, 0.0), 2.0);
        close(p.x, 1000.0, "x");
        assert!(p.y.abs() < EPS && p.theta.abs() < EPS);
        // A quarter circle of radius 1000: v = 1000·ω.
        let w = std::f64::consts::FRAC_PI_2;
        let p = integrate(Pose2::default(), BodyTwist::new(1000.0 * w, 0.0, w), 1.0);
        close(p.x, 1000.0, "arc x");
        close(p.y, 1000.0, "arc y");
        close(p.theta, w, "arc theta");
        // Many small steps agree with one big one.
        let mut q = Pose2::default();
        for _ in 0..1000 {
            q = integrate(q, BodyTwist::new(1000.0 * w, 0.0, w), 0.001);
        }
        close(q.x, p.x, "x stepwise");
        close(q.y, p.y, "y stepwise");
        // Strafing while turned: the step is in the base frame.
        let p = integrate(
            Pose2 {
                x: 0.0,
                y: 0.0,
                theta: w,
            },
            BodyTwist::new(0.0, 100.0, 0.0),
            1.0,
        );
        close(p.x, -100.0, "strafe left while facing +y goes −x");
    }

    #[test]
    fn odometry_from_wheel_speeds() {
        let g = mecanum();
        let mut o = Odometry::default();
        let s = speeds(&g, BodyTwist::new(400.0, 0.0, 0.0));
        for _ in 0..100 {
            o.step(&g, &s, None, 0.01);
        }
        close(o.pose.x, 400.0, "x after 1 s at 400 mm/s");
        close(o.time, 1.0, "time");
    }
}
