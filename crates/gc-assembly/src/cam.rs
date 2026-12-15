//! Cams: a closed planar profile turned into a radius table r(φ) about the
//! cam axis, and the knife-edge follower it pushes.
//!
//! The profile is sampled exactly (ray–line and ray–arc intersections) every
//! `step` degrees of profile angle φ and read back by **linear interpolation**
//! between samples, periodic in φ. Linear keeps a dwell flat and a monotone
//! rise monotone, which a cubic through the same samples would not; at 1° the
//! chord error on a 20 mm eccentric is under 0.001 mm.
//!
//! φ is measured in the profile frame: z along the cam axis, x the cam part's
//! own x projected into the profile plane. Rise, dwell and fall are whatever
//! the profile's shape gives: there is no motion law here.
//!
//! In the solver a cam is one equation between two bodies: the follower's
//! contact point (its tip, in the follower part) lies on the profile,
//! ρ − r(φ) = 0 with (ρ, φ) the tip in polar coordinates of the profile frame.
//! The joints stay ordinary mates, so their limits hold as usual.

use crate::math::{rot_x, rot_z, Frame, V3};
use crate::model::{Assembly, Mate, MateConnector, MateKind, Relation, RelationKind, Transform};
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, TAU};

/// One piece of a profile, in the cam part's coordinates (mm).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProfileSeg {
    Line {
        a: [f64; 3],
        b: [f64; 3],
    },
    /// From `a` to `b` counter-clockwise about `normal`, round `center`.
    Arc {
        center: [f64; 3],
        a: [f64; 3],
        b: [f64; 3],
        normal: [f64; 3],
    },
    Circle {
        center: [f64; 3],
        radius: f64,
        normal: [f64; 3],
    },
}

/// A frame by origin and axes (y = z × x), in some part's coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AxisFrame {
    pub origin: [f64; 3],
    pub x_axis: [f64; 3],
    pub z_axis: [f64; 3],
}

impl AxisFrame {
    pub fn frame(&self) -> Frame {
        Frame::from_axes(self.origin, self.x_axis, self.z_axis)
    }
}

/// A cam profile as a radius table about its axis.
#[derive(Debug, Clone, PartialEq)]
pub struct CamProfile {
    /// Origin on the cam axis in the profile plane, z along the axis, x at φ = 0 (cam part coordinates).
    pub frame: AxisFrame,
    /// Degrees between samples; divides 360.
    pub step: f64,
    /// r(k·step), k = 0 … 360/step − 1 (mm).
    pub radii: Vec<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CamFollowerKind {
    /// Slides along its joint's axis (a slider mate); displacement = r(φ) − r_base for a radial one.
    #[default]
    Translating,
    /// A rocker arm on a revolute parallel to the cam axis, tip at `arm_length` from the pivot.
    Rotating,
}

/// The follower: its part, how it moves and where it touches the cam.
#[derive(Debug, Clone, PartialEq)]
pub struct CamFollower {
    pub instance: String,
    pub kind: CamFollowerKind,
    /// Knife-edge contact point in the follower part's coordinates (mm).
    pub tip: [f64; 3],
    pub arm_length: Option<f64>,
}

/// A cam relation's parts: the cam's instance, its profile and the follower.
pub fn cam_of(k: &RelationKind) -> Option<(&str, CamProfile, CamFollower)> {
    let RelationKind::Cam {
        cam,
        origin,
        x_axis,
        z_axis,
        step,
        radii,
        follower,
        rotating,
        tip,
        arm_length,
        ..
    } = k
    else {
        return None;
    };
    Some((
        cam,
        CamProfile {
            frame: AxisFrame {
                origin: *origin,
                x_axis: *x_axis,
                z_axis: *z_axis,
            },
            step: *step,
            radii: radii.clone(),
        },
        CamFollower {
            instance: follower.clone(),
            kind: if *rotating {
                CamFollowerKind::Rotating
            } else {
                CamFollowerKind::Translating
            },
            tip: *tip,
            arm_length: *arm_length,
        },
    ))
}

/// The relation kind that stores a cam.
pub fn cam_kind(
    cam: String,
    p: CamProfile,
    f: CamFollower,
    source: Option<String>,
) -> RelationKind {
    RelationKind::Cam {
        cam,
        origin: p.frame.origin,
        x_axis: p.frame.x_axis,
        z_axis: p.frame.z_axis,
        step: p.step,
        radii: p.radii,
        follower: f.instance,
        rotating: f.kind == CamFollowerKind::Rotating,
        tip: f.tip,
        arm_length: f.arm_length,
        source,
    }
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum CamError {
    #[error("the profile is not closed: a gap of {gap:.3} mm at profile angle {angle:.1}°")]
    NotClosed { gap: f64, angle: f64 },
    #[error("the profile is {loops} separate loops; pick one closed curve")]
    Loops { loops: usize },
    #[error("the profile is not planar about the cam axis: {0}")]
    NotPlanar(String),
    #[error("the profile is not star-shaped about the cam axis: the ray at profile angle {angle:.1}° crosses it {crossings} times, so a follower would jump there")]
    NotStarShaped { angle: f64, crossings: usize },
    #[error("the cam axis lies outside the profile (it passes the profile point at profile angle {angle:.1}° from outside); a disc cam turns about a point inside its profile")]
    AxisOutside { angle: f64 },
    #[error("the profile is empty")]
    Empty,
    #[error("step must divide 360° and lie in 0.1°…10°, got {0}°")]
    Step(f64),
    #[error("{0}")]
    Setup(String),
}

// ---------------------------------------------------------------- profile → table

/// A profile piece in the profile plane: lines, and arcs by start angle and signed sweep.
#[derive(Debug, Clone, Copy)]
enum Seg2 {
    Line {
        a: [f64; 2],
        b: [f64; 2],
    },
    Arc {
        c: [f64; 2],
        r: f64,
        a0: f64,
        sweep: f64,
    },
}

impl Seg2 {
    fn ends(&self) -> ([f64; 2], [f64; 2]) {
        match *self {
            Seg2::Line { a, b } => (a, b),
            Seg2::Arc { c, r, a0, sweep } => {
                let a1 = a0 + sweep;
                (
                    [c[0] + r * a0.cos(), c[1] + r * a0.sin()],
                    [c[0] + r * a1.cos(), c[1] + r * a1.sin()],
                )
            }
        }
    }
    fn reversed(&self) -> Seg2 {
        match *self {
            Seg2::Line { a, b } => Seg2::Line { a: b, b: a },
            Seg2::Arc { c, r, a0, sweep } => Seg2::Arc {
                c,
                r,
                a0: a0 + sweep,
                sweep: -sweep,
            },
        }
    }
    /// Distances t > 0 along the unit ray d from the origin where it meets
    /// this piece, ends included (a little generously, so a ray through a
    /// vertex is never lost to rounding); [`crossings`] merges the duplicates.
    fn hits(&self, d: [f64; 2], out: &mut Vec<f64>) {
        match *self {
            Seg2::Line { a, b } => {
                let e = [b[0] - a[0], b[1] - a[1]];
                let den = d[0] * e[1] - d[1] * e[0];
                if den.abs() < 1e-15 {
                    return;
                }
                // a + u·e = t·d
                let t = (a[0] * e[1] - a[1] * e[0]) / den;
                let u = (a[0] * d[1] - a[1] * d[0]) / den;
                if t > 1e-12 && (-EDGE..=1.0 + EDGE).contains(&u) {
                    out.push(t);
                }
            }
            Seg2::Arc { c, r, a0, sweep } => {
                let dc = d[0] * c[0] + d[1] * c[1];
                let disc = dc * dc - (c[0] * c[0] + c[1] * c[1]) + r * r;
                if disc < 0.0 {
                    return;
                }
                let s = disc.sqrt();
                for t in [dc - s, dc + s] {
                    if t <= 1e-12 {
                        continue;
                    }
                    let beta = (t * d[1] - c[1]).atan2(t * d[0] - c[0]);
                    let along = ((beta - a0) * sweep.signum() + EDGE).rem_euclid(TAU);
                    if along <= sweep.abs() + 2.0 * EDGE || sweep.abs() >= TAU - 1e-12 {
                        out.push(t);
                    }
                }
            }
        }
    }
}

/// Slack on a piece's ends when a ray meets it (fraction of a line, radians of an arc).
const EDGE: f64 = 1e-9;

/// Where the ray along d meets the loop, sorted, one entry per point (a ray
/// through a vertex hits both pieces there).
fn crossings(lp: &[Seg2], d: [f64; 2], out: &mut Vec<f64>) {
    out.clear();
    for s in lp {
        s.hits(d, out);
    }
    out.sort_by(f64::total_cmp);
    out.dedup_by(|b, a| (*b - *a).abs() <= 1e-7 * a.max(1.0));
}

fn dist2(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn polar_deg(p: [f64; 2]) -> f64 {
    p[1].atan2(p[0]).to_degrees().rem_euclid(360.0)
}

/// Ends closer than this (mm) are joined.
const JOIN_TOL: f64 = 1e-4;

/// Chain pieces into closed loops (each oriented head to tail); a loose end is an error.
fn chain(mut pool: Vec<Seg2>) -> Result<Vec<Vec<Seg2>>, CamError> {
    let mut loops = Vec::new();
    while let Some(first) = pool.pop() {
        let start = first.ends().0;
        let mut end = first.ends().1;
        let mut lp = vec![first];
        // A full circle starts where it ends and is a loop on its own.
        while dist2(end, start) > JOIN_TOL {
            let next = pool.iter().enumerate().find_map(|(i, s)| {
                let (a, b) = s.ends();
                if dist2(a, end) <= JOIN_TOL {
                    Some((i, *s))
                } else if dist2(b, end) <= JOIN_TOL {
                    Some((i, s.reversed()))
                } else {
                    None
                }
            });
            let Some((i, s)) = next else {
                let gap = pool
                    .iter()
                    .flat_map(|s| {
                        let (a, b) = s.ends();
                        [dist2(a, end), dist2(b, end)]
                    })
                    .chain([dist2(start, end)])
                    .fold(f64::INFINITY, f64::min);
                return Err(CamError::NotClosed {
                    gap,
                    angle: polar_deg(end),
                });
            };
            pool.swap_remove(i);
            end = s.ends().1;
            lp.push(s);
        }
        loops.push(lp);
    }
    Ok(loops)
}

fn v3(p: [f64; 3]) -> V3 {
    V3::from(p)
}

impl CamProfile {
    /// Turn a closed planar curve (cam part coordinates) into a radius
    /// table about the axis through `axis_origin` along `axis_dir`, every
    /// `step` degrees (default 1°).
    pub fn from_segments(
        segs: &[ProfileSeg],
        axis_origin: [f64; 3],
        axis_dir: [f64; 3],
        step: Option<f64>,
    ) -> Result<CamProfile, CamError> {
        let step = step.unwrap_or(1.0);
        let n = (360.0 / step).round();
        if !(0.1..=10.0).contains(&step) || ((n * step) - 360.0).abs() > 1e-9 {
            return Err(CamError::Step(step));
        }
        if segs.is_empty() {
            return Err(CamError::Empty);
        }
        let k = v3(axis_dir).normalize();
        let o = v3(axis_origin);
        let mut xr = V3::x() - k * k.x;
        if xr.norm() < 0.1 {
            xr = V3::y() - k * k.y;
        }
        let x = xr.normalize();
        let y = k.cross(&x);
        let flat = |p: [f64; 3]| {
            let d = v3(p) - o;
            ([d.dot(&x), d.dot(&y)], d.dot(&k))
        };
        // Planarity: every defining point at one height along the axis, every arc about an axis along it.
        let mut heights: Vec<([f64; 2], f64)> = Vec::new();
        let mut segs2 = Vec::with_capacity(segs.len());
        for s in segs {
            match *s {
                ProfileSeg::Line { a, b } => {
                    let (pa, ha) = flat(a);
                    let (pb, hb) = flat(b);
                    heights.extend([(pa, ha), (pb, hb)]);
                    if dist2(pa, pb) > JOIN_TOL {
                        segs2.push(Seg2::Line { a: pa, b: pb });
                    }
                }
                ProfileSeg::Arc {
                    center,
                    a,
                    b,
                    normal,
                } => {
                    let (pc, hc) = flat(center);
                    let (pa, ha) = flat(a);
                    let (pb, hb) = flat(b);
                    let nz = arc_normal(normal, k, pc)?;
                    heights.extend([(pc, hc), (pa, ha), (pb, hb)]);
                    let r = dist2(pa, pc);
                    let a0 = (pa[1] - pc[1]).atan2(pa[0] - pc[0]);
                    let a1 = (pb[1] - pc[1]).atan2(pb[0] - pc[0]);
                    let mut sweep = (a1 - a0).rem_euclid(TAU);
                    if sweep < 1e-12 {
                        sweep = TAU;
                    }
                    if nz < 0.0 {
                        sweep -= TAU;
                    }
                    segs2.push(Seg2::Arc {
                        c: pc,
                        r,
                        a0,
                        sweep,
                    });
                }
                ProfileSeg::Circle {
                    center,
                    radius,
                    normal,
                } => {
                    let (pc, hc) = flat(center);
                    arc_normal(normal, k, pc)?;
                    heights.push((pc, hc));
                    segs2.push(Seg2::Arc {
                        c: pc,
                        r: radius,
                        a0: 0.0,
                        sweep: TAU,
                    });
                }
            }
        }
        let h0 = heights[0].1;
        let (lo, hi) = heights
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), p| {
                (l.min(p.1), h.max(p.1))
            });
        if hi - lo > JOIN_TOL {
            let far = heights
                .iter()
                .max_by(|p, q| (p.1 - h0).abs().total_cmp(&(q.1 - h0).abs()))
                .expect("non-empty");
            return Err(CamError::NotPlanar(format!(
                "its points lie {:.3} mm apart along the cam axis (the farthest at profile angle {:.1}°), so its plane is not square to the axis",
                hi - lo,
                polar_deg(far.0)
            )));
        }
        let loops = chain(segs2)?;
        if loops.is_empty() {
            return Err(CamError::Empty);
        }
        if loops.len() > 1 {
            return Err(CamError::Loops { loops: loops.len() });
        }
        let lp = &loops[0];
        // The axis must be inside the loop (it winds round it once).
        let mut wind = 0.0;
        for sg in lp {
            let pts: Vec<[f64; 2]> = match *sg {
                Seg2::Line { a, b } => vec![a, b],
                Seg2::Arc { c, r, a0, sweep } => (0..=64)
                    .map(|i| {
                        let t = a0 + sweep * i as f64 / 64.0;
                        [c[0] + r * t.cos(), c[1] + r * t.sin()]
                    })
                    .collect(),
            };
            for w in pts.windows(2) {
                wind += crate::math::wrap(w[1][1].atan2(w[1][0]) - w[0][1].atan2(w[0][0]));
            }
        }
        if wind.abs() < PI {
            let (a, _) = lp[0].ends();
            return Err(CamError::AxisOutside {
                angle: polar_deg(a),
            });
        }
        // Star-shaped about the axis: every ray from it crosses the loop exactly
        // once. Checked 8× finer than the table, which samples the same rays.
        let fine = 8;
        let count = n as usize * fine;
        let mut radii = Vec::with_capacity(n as usize);
        let mut hits = Vec::new();
        for j in 0..count {
            let phi = (j as f64 * step / fine as f64).to_radians();
            let d = [phi.cos(), phi.sin()];
            crossings(lp, d, &mut hits);
            let angle = phi.to_degrees();
            match hits.len() {
                0 => return Err(CamError::AxisOutside { angle }),
                1 => {}
                c => {
                    return Err(CamError::NotStarShaped {
                        angle,
                        crossings: c,
                    })
                }
            }
            if j % fine == 0 {
                radii.push(hits[0]);
            }
        }
        let origin = o + k * h0;
        Ok(CamProfile {
            frame: AxisFrame {
                origin: origin.into(),
                x_axis: x.into(),
                z_axis: k.into(),
            },
            step,
            radii,
        })
    }

    /// r(φ), φ in radians (linear between samples, periodic).
    pub fn radius(&self, phi: f64) -> f64 {
        let n = self.radii.len();
        if n == 0 {
            return 0.0;
        }
        let s = phi.to_degrees().rem_euclid(360.0) / self.step;
        let i = s.floor();
        let f = s - i;
        let i = (i as usize) % n;
        self.radii[i] * (1.0 - f) + self.radii[(i + 1) % n] * f
    }

    /// dr/dφ (mm per radian) of the interval φ falls in.
    pub fn slope(&self, phi: f64) -> f64 {
        let n = self.radii.len();
        if n == 0 {
            return 0.0;
        }
        let i = ((phi.to_degrees().rem_euclid(360.0) / self.step).floor() as usize) % n;
        (self.radii[(i + 1) % n] - self.radii[i]) / self.step.to_radians()
    }

    /// (r_min, its angle, r_max, its angle), degrees.
    pub fn extrema(&self) -> (f64, f64, f64, f64) {
        let mut e = (f64::INFINITY, 0.0, f64::NEG_INFINITY, 0.0);
        for (i, &r) in self.radii.iter().enumerate() {
            let at = i as f64 * self.step;
            if r < e.0 {
                e = (r, at, e.2, e.3);
            }
            if r > e.2 {
                e = (e.0, e.1, r, at);
            }
        }
        e
    }
}

/// An arc's normal must lie along the cam axis; returns its sign along it.
fn arc_normal(normal: [f64; 3], k: V3, at: [f64; 2]) -> Result<f64, CamError> {
    let raw = v3(normal);
    let nlen = raw.norm();
    if !nlen.is_finite() || nlen < 1e-12 {
        return Err(CamError::NotPlanar(format!(
            "an arc near profile angle {:.1}° has a degenerate normal",
            polar_deg(at)
        )));
    }
    let n = raw / nlen;
    let cn = n.cross(&k).norm();
    let tilt = if cn.is_finite() {
        cn.min(1.0).asin().to_degrees()
    } else {
        f64::NAN
    };
    if !tilt.is_finite() || tilt > 1e-3 {
        return Err(CamError::NotPlanar(format!(
            "an arc near profile angle {:.1}° turns about an axis {tilt:.2}° off the cam axis",
            polar_deg(at)
        )));
    }
    Ok(n.dot(&k))
}

// ---------------------------------------------------------------- kinematics

/// A's connector moved by the mate's offset, angle and flip (the solver's A').
pub(crate) fn a_prime(m: &Mate, c: &MateConnector) -> Frame {
    let mut off = Frame::translation(V3::from(m.offset));
    if m.kind != MateKind::Angle {
        off = off.mul(&Frame::rotation(rot_z(m.angle_offset.to_radians())));
    }
    if m.flip {
        off = off.mul(&Frame::rotation(rot_x(PI)));
    }
    Frame::from_axes(c.origin, c.x_axis, c.z_axis).mul(&off)
}

/// One joint of the pair, as it moves its part: the side that stays is in
/// world coordinates, the moving side in its part's.
#[derive(Debug, Clone, Copy)]
pub(crate) struct JointKin {
    base: Frame,
    local: Frame,
    moving_is_b: bool,
    rotary: bool,
}

impl JointKin {
    /// The joint of `mate` that moves `instance`, at the poses `pose` gives.
    fn new(
        asm: &Assembly,
        mate: &Mate,
        instance: &str,
        rotary: bool,
        pose: &dyn Fn(&str) -> Option<Transform>,
    ) -> Result<JointKin, String> {
        let ca = asm
            .connector(&mate.a)
            .ok_or_else(|| format!("unknown connector `{}`", mate.a))?;
        let cb = asm
            .connector(&mate.b)
            .ok_or_else(|| format!("unknown connector `{}`", mate.b))?;
        let world = |c: &MateConnector, local: Frame| -> Result<Frame, String> {
            let t =
                pose(&c.instance).ok_or_else(|| format!("unknown instance `{}`", c.instance))?;
            Ok(Frame::from_transform(&t).mul(&local))
        };
        let ap = a_prime(mate, ca);
        let bl = Frame::from_axes(cb.origin, cb.x_axis, cb.z_axis);
        if cb.instance == instance {
            Ok(JointKin {
                base: world(ca, ap)?,
                local: bl,
                moving_is_b: true,
                rotary,
            })
        } else if ca.instance == instance {
            Ok(JointKin {
                base: world(cb, bl)?,
                local: ap,
                moving_is_b: false,
                rotary,
            })
        } else {
            Err(format!(
                "`{instance}` is on neither side of mate `{}`",
                display(mate)
            ))
        }
    }

    fn j(&self, q: f64) -> Frame {
        if self.rotary {
            Frame::rotation(rot_z(q))
        } else {
            Frame::translation(V3::new(0.0, 0.0, q))
        }
    }

    /// The moving part's world pose at joint value q (rad or mm).
    fn part(&self, q: f64) -> Frame {
        let moving = if self.moving_is_b {
            self.base.mul(&self.j(q))
        } else {
            self.base.mul(&self.j(q).inverse())
        };
        moving.mul(&self.local.inverse())
    }

    /// The joint value the part has at world pose `part`.
    fn value(&self, part: &Frame) -> f64 {
        let w = part.mul(&self.local);
        let rel = if self.moving_is_b {
            self.base.inverse().mul(&w)
        } else {
            w.inverse().mul(&self.base)
        };
        if self.rotary {
            rel.r[(1, 0)].atan2(rel.r[(0, 0)])
        } else {
            rel.o.z
        }
    }

    /// World axis direction and a point on it.
    fn axis(&self) -> (V3, V3) {
        (self.base.r.column(2).into_owned(), self.base.o)
    }
}

/// One decimal, without a "-0.0".
fn one(v: f64) -> String {
    let s = format!("{v:.1}");
    if s == "-0.0" {
        "0.0".into()
    } else {
        s
    }
}

pub(crate) fn display(m: &Mate) -> &str {
    if m.name.is_empty() {
        &m.id
    } else {
        &m.name
    }
}

/// A cam pair as a function of (driver, follower) joint values.
pub(crate) struct CamKin {
    driver: JointKin,
    follower: JointKin,
    frame: Frame,
    tip: V3,
    pub(crate) profile: CamProfile,
}

impl CamKin {
    /// Driver and follower joints of a cam relation at the poses `pose` gives.
    pub(crate) fn new(
        asm: &Assembly,
        rel: &Relation,
        pose: &dyn Fn(&str) -> Option<Transform>,
    ) -> Result<CamKin, String> {
        let Some((cam, profile, follower)) = cam_of(&rel.kind) else {
            return Err(format!("relation `{}` is not a cam", rel.id));
        };
        let dm = asm
            .mate(&rel.mate_a)
            .ok_or_else(|| format!("unknown mate `{}`", rel.mate_a))?;
        let fm = asm
            .mate(&rel.mate_b)
            .ok_or_else(|| format!("unknown mate `{}`", rel.mate_b))?;
        Ok(CamKin {
            driver: JointKin::new(asm, dm, cam, true, pose)?,
            follower: JointKin::new(
                asm,
                fm,
                &follower.instance,
                follower.kind == CamFollowerKind::Rotating,
                pose,
            )?,
            frame: profile.frame.frame(),
            tip: V3::from(follower.tip),
            profile,
        })
    }

    fn cam_at(&self, th: f64) -> Frame {
        self.driver.part(th).mul(&self.frame)
    }

    /// The tip in the profile frame at driver th, follower q.
    fn tip_in_cam(&self, th: f64, q: f64) -> V3 {
        let cam = self.cam_at(th);
        let tip = self.follower.part(q).point(self.tip);
        cam.r.transpose() * (tip - cam.o)
    }

    pub(crate) fn residual(&self, th: f64, q: f64) -> f64 {
        let p = self.tip_in_cam(th, q);
        p.x.hypot(p.y) - self.profile.radius(p.y.atan2(p.x))
    }

    pub(crate) fn rotary(&self) -> bool {
        self.follower.rotary
    }

    /// The follower value that keeps contact at driver value `th`, the root nearest `guess`.
    pub(crate) fn follower_at(&self, th: f64, guess: f64) -> Option<f64> {
        let rmax = self.profile.extrema().2;
        let (h, span) = if self.follower.rotary {
            (0.25f64.to_radians(), PI)
        } else {
            ((rmax / 500.0).max(1e-3), 4.0 * rmax + 50.0)
        };
        let f = |q: f64| self.residual(th, q);
        let g0 = f(guess);
        if g0 == 0.0 {
            return Some(guess);
        }
        // March out both ways at once, so the first sign change is the nearest root.
        let (mut up, mut dn) = ((guess, g0), (guess, g0));
        for _ in 0..(span / h).ceil() as usize {
            for (side, dir) in [(&mut up, 1.0), (&mut dn, -1.0)] {
                let q = side.0 + dir * h;
                let g = f(q);
                if g.signum() != side.1.signum() {
                    return Some(bisect(&f, *side, (q, g)));
                }
                *side = (q, g);
            }
        }
        None
    }

    /// Where the follower touches: (profile angle °, radius mm, pressure angle °).
    pub(crate) fn contact(&self, th: f64, q: f64) -> (f64, f64, f64) {
        let p = self.tip_in_cam(th, q);
        let phi = p.y.atan2(p.x);
        let r = self.profile.radius(phi);
        let dr = self.profile.slope(phi);
        // Profile tangent and normal at the contact, in the profile plane.
        let (c, s) = (phi.cos(), phi.sin());
        let t = V3::new(dr * c - r * s, dr * s + r * c, 0.0);
        let n = V3::new(t.y, -t.x, 0.0).normalize();
        // The tip's direction of travel, in the profile frame.
        let cam = self.cam_at(th);
        let (ax, o) = self.follower.axis();
        let v_world = if self.follower.rotary {
            let tip = self.follower.part(q).point(self.tip);
            ax.cross(&(tip - o))
        } else {
            ax
        };
        let mut v = cam.r.transpose() * v_world;
        v.z = 0.0;
        let pressure = if v.norm() < 1e-12 {
            90.0
        } else {
            n.dot(&v.normalize())
                .abs()
                .clamp(0.0, 1.0)
                .acos()
                .to_degrees()
        };
        (phi.to_degrees().rem_euclid(360.0), r, pressure)
    }

    /// Current (driver, follower) joint values at the poses the kinematics were built from.
    fn values(&self, pose_cam: &Frame, pose_follower: &Frame) -> (f64, f64) {
        (
            self.driver.value(pose_cam),
            self.follower.value(pose_follower),
        )
    }
}

fn bisect(f: &dyn Fn(f64) -> f64, mut a: (f64, f64), mut b: (f64, f64)) -> f64 {
    for _ in 0..80 {
        let m = 0.5 * (a.0 + b.0);
        let g = f(m);
        if g == 0.0 || (b.0 - a.0).abs() < 1e-14 {
            return m;
        }
        if g.signum() == a.1.signum() {
            a = (m, g);
        } else {
            b = (m, g);
        }
    }
    0.5 * (a.0 + b.0)
}

// ---------------------------------------------------------------- setup

/// What `add_cam_coupling` asks for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CamSetup {
    /// The revolute that turns the cam.
    pub driver: String,
    /// The follower's slider (translating) or revolute (rotating).
    pub follower: String,
    /// The cam part; default the driver's side that is not the frame.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cam: Option<String>,
    /// The follower part; default the follower joint's side that is not the frame.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follower_instance: Option<String>,
    #[serde(default)]
    pub kind: CamFollowerKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm_length: Option<f64>,
    /// The closed curve, in the cam part's coordinates.
    pub profile: Vec<ProfileSeg>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    /// A world point on the follower (its centre): of two places the follower
    /// could touch the profile, the nearer is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub near: Option<[f64; 3]>,
    /// The cam part's bounding box [min, max] in its own coordinates: the
    /// follower's line of action must pass through the cam's thickness.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cam_box: Option<[[f64; 3]; 2]>,
    /// The follower's contact point (its part's coordinates) to keep, e.g.
    /// when the profile changes; default where it meets the profile now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tip: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

fn setup_err(s: impl Into<String>) -> CamError {
    CamError::Setup(s.into())
}

/// The side of `m` that is not `other`'s; with both free, the one not fixed.
fn moving_side(asm: &Assembly, m: &Mate, shared: Option<&str>) -> Option<String> {
    let a = asm.connector(&m.a)?.instance.clone();
    let b = asm.connector(&m.b)?.instance.clone();
    match shared {
        Some(s) if s == a => Some(b),
        Some(s) if s == b => Some(a),
        _ => {
            let fixed = |id: &str| asm.instance(id).is_some_and(|i| i.fixed);
            match (fixed(&a), fixed(&b)) {
                (true, false) => Some(b),
                (false, true) => Some(a),
                _ => None,
            }
        }
    }
}

fn sides(asm: &Assembly, m: &Mate) -> [String; 2] {
    let s = |c: &str| {
        asm.connector(c)
            .map(|c| c.instance.clone())
            .unwrap_or_default()
    };
    [s(&m.a), s(&m.b)]
}

/// Build a cam relation's kind from the assembly as it stands (instances at
/// their current transforms): the profile table, the follower and its tip.
/// Refuses, with the reason and the angle, a profile or follower that cannot work.
pub fn cam_relation(asm: &Assembly, s: &CamSetup) -> Result<RelationKind, CamError> {
    let dm = asm
        .mate(&s.driver)
        .ok_or_else(|| setup_err(format!("no mate `{}`", s.driver)))?;
    let fm = asm
        .mate(&s.follower)
        .ok_or_else(|| setup_err(format!("no mate `{}`", s.follower)))?;
    if !dm.kind.measurable_dofs().iter().any(|d| d.is_rotation()) {
        return Err(setup_err(format!(
            "the driver `{}` is a {:?} mate; a cam turns on a revolute",
            display(dm),
            dm.kind
        )));
    }
    let rotating = s.kind == CamFollowerKind::Rotating;
    if !fm
        .kind
        .measurable_dofs()
        .iter()
        .any(|d| d.is_rotation() == rotating)
    {
        return Err(setup_err(format!(
            "the follower joint `{}` is a {:?} mate; a {} follower needs a {}",
            display(fm),
            fm.kind,
            if rotating { "rotating" } else { "translating" },
            if rotating { "revolute" } else { "slider" }
        )));
    }
    let ds = sides(asm, dm);
    let fs = sides(asm, fm);
    let shared = ds.iter().find(|x| fs.contains(x)).map(String::as_str);
    let cam = match &s.cam {
        Some(c) => c.clone(),
        None => moving_side(asm, dm, shared).ok_or_else(|| {
            setup_err("say which part is the cam (`cam`): the driver joins two free parts")
        })?,
    };
    let fol = match &s.follower_instance {
        Some(c) => c.clone(),
        None => moving_side(asm, fm, shared).ok_or_else(|| {
            setup_err(
                "say which part follows (`follower_instance`): its joint joins two free parts",
            )
        })?,
    };
    if cam == fol {
        return Err(setup_err("the cam and the follower are the same part"));
    }
    let pose = |id: &str| asm.instance(id).map(|i| i.transform);
    let driver = JointKin::new(asm, dm, &cam, true, &pose).map_err(setup_err)?;
    let follower = JointKin::new(asm, fm, &fol, rotating, &pose).map_err(setup_err)?;
    let cam_pose = Frame::from_transform(&pose(&cam).ok_or_else(|| setup_err("no cam part"))?);
    let fol_pose = Frame::from_transform(&pose(&fol).ok_or_else(|| setup_err("no follower part"))?);

    // The cam axis in the cam part's coordinates.
    let (k_w, o_w) = driver.axis();
    let inv = cam_pose.inverse();
    let k = inv.r * k_w;
    let o = inv.point(o_w);
    let profile = CamProfile::from_segments(&s.profile, o.into(), k.into(), s.step)?;
    let (rmin, _, rmax, _) = profile.extrema();

    // The follower, in the profile frame at the current pose.
    let pf = cam_pose.mul(&profile.frame.frame());
    let to_cam = |p: V3| pf.r.transpose() * (p - pf.o);
    let (u_w, p_w) = follower.axis();
    let u = pf.r.transpose() * u_w;
    let p = to_cam(p_w);
    // The cam's thickness along its axis, measured from the profile plane.
    let slab = s.cam_box.map(|[lo, hi]| {
        let (o, k) = (
            V3::from(profile.frame.origin),
            V3::from(profile.frame.z_axis),
        );
        let hs = (0..8).map(|i| {
            let c = V3::new(
                if i & 1 == 0 { lo[0] } else { hi[0] },
                if i & 2 == 0 { lo[1] } else { hi[1] },
                if i & 4 == 0 { lo[2] } else { hi[2] },
            );
            (c - o).dot(&k)
        });
        let (a, b) = hs.fold((f64::INFINITY, f64::NEG_INFINITY), |m, h| {
            (m.0.min(h), m.1.max(h))
        });
        (a - 1e-6, b + 1e-6)
    });
    let in_slab = |h: f64| slab.is_none_or(|(a, b)| (a..=b).contains(&h));
    let kept = s.tip.map(|t| to_cam(fol_pose.point(V3::from(t))));
    let height = kept.map_or(p.z, |t| t.z);
    let near = s
        .near
        .map(|n| to_cam(V3::from(n)))
        .unwrap_or_else(|| to_cam(fol_pose.o));
    let on_profile = |q: V3| q.x.hypot(q.y) - profile.radius(q.y.atan2(q.x));
    // Points along the follower's path where it meets the profile.
    let path = |t: f64| -> V3 {
        if rotating {
            let (c, s_) = (t.cos(), t.sin());
            p + V3::new(c, s_, 0.0) * s.arm_length.unwrap_or(0.0)
        } else {
            p + u * t
        }
    };
    let (lo, hi, h) = if rotating {
        (0.0, TAU, 0.25f64.to_radians())
    } else {
        let reach = p.xy().norm() + rmax + 1.0;
        (-reach, reach, (rmax / 1000.0).max(1e-3))
    };
    if rotating {
        if !s.arm_length.is_some_and(|l| l > 0.0) {
            return Err(setup_err(
                "a rotating follower needs arm_length (mm, pivot to tip) greater than 0",
            ));
        }
        let tilt = u.z.abs().min(1.0).acos().to_degrees();
        if tilt > 0.5 {
            return Err(setup_err(format!(
                "the rocker turns about an axis {tilt:.1}° off the cam axis, so its tip leaves the cam plane"
            )));
        }
        if !in_slab(height) {
            return Err(setup_err(format!(
                "the rocker's arm swings {height:.2} mm along the cam axis from the profile plane, outside the cam ({:.2}…{:.2} mm): it never meets the profile",
                slab.unwrap().0, slab.unwrap().1
            )));
        }
    } else {
        let tilt = u.z.abs().min(1.0).asin().to_degrees();
        if tilt > 0.5 {
            return Err(setup_err(format!(
                "the follower's axis is tilted {tilt:.1}° out of the cam plane, so it does not travel in it"
            )));
        }
        if !in_slab(height) {
            let (a, b) = slab.unwrap();
            return Err(setup_err(format!(
                "the follower's axis runs {height:.2} mm along the cam axis from the profile plane, outside the cam ({a:.2}…{b:.2} mm): it does not intersect the cam plane"
            )));
        }
    }
    let mut roots = Vec::new();
    let mut prev = (lo, on_profile(path(lo)));
    let mut t = if kept.is_some() { hi } else { lo };
    while t < hi {
        t = (t + h).min(hi);
        let g = on_profile(path(t));
        if g.signum() != prev.1.signum() {
            let f = |x: f64| on_profile(path(x));
            roots.push(bisect(&f, prev, (t, g)));
        }
        prev = (t, g);
    }
    let found = roots.iter().min_by(|a, b| {
        let d = |t: &f64| (path(*t) - near).xy().norm();
        d(a).total_cmp(&d(b))
    });
    let tip = match (kept, found) {
        (Some(_), _) => V3::from(s.tip.expect("kept")),
        (None, Some(&t0)) => fol_pose.inverse().point(pf.point(path(t0))),
        (None, None) => {
            let d = p.xy().norm();
            return Err(setup_err(if rotating {
                format!(
                "an arm of {:.2} mm about a pivot {d:.2} mm from the cam axis never reaches the profile (it spans r = {rmin:.2}…{rmax:.2} mm)",
                s.arm_length.unwrap_or(0.0)
            )
            } else {
                let off = (p.x * u.y - p.y * u.x).abs();
                format!("the follower's axis passes {off:.2} mm from the cam axis and misses the profile (r = {rmin:.2}…{rmax:.2} mm)")
            }));
        }
    };
    let kind = cam_kind(
        cam.clone(),
        profile,
        CamFollower {
            instance: fol.clone(),
            kind: s.kind,
            tip: tip.into(),
            arm_length: s.arm_length.filter(|_| rotating),
        },
        s.source.clone(),
    );

    // A whole turn: the follower must keep touching the cam at every angle.
    let rel = Relation {
        id: String::new(),
        name: String::new(),
        kind,
        mate_a: dm.id.clone(),
        mate_b: fm.id.clone(),
        reverse: false,
        suppressed: false,
    };
    let kin = CamKin::new(asm, &rel, &pose).map_err(setup_err)?;
    let (th0, q0) = kin.values(&cam_pose, &fol_pose);
    let mut q = q0;
    for i in 1..=360 {
        let th = th0 + (i as f64).to_radians();
        match kin.follower_at(th, q) {
            Some(v) => q = v,
            None => {
                return Err(setup_err(format!(
                    "at driver angle {:.1}° the follower can no longer touch the profile",
                    th.to_degrees()
                )))
            }
        }
    }
    Ok(rel.kind)
}

// ---------------------------------------------------------------- inspect

/// Where the follower touches at one driver angle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CamContact {
    /// Driver joint value (degrees).
    pub driver: f64,
    /// Follower joint value (mm, or degrees for a rotating follower).
    pub follower: f64,
    /// Follower travel from its lowest point (mm or degrees, ≥ 0).
    pub displacement: f64,
    /// Where on the cam it touches: profile angle (degrees) and r there (mm).
    pub profile_angle: f64,
    pub radius: f64,
    /// Angle between the profile normal and the tip's direction of travel (degrees).
    pub pressure_angle: f64,
}

/// A cam relation over one turn of its driver.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CamReport {
    pub r_min: f64,
    /// Profile angle of r_min (degrees).
    pub r_min_at: f64,
    pub r_max: f64,
    pub r_max_at: f64,
    pub step: f64,
    pub interpolation: String,
    pub follower_kind: CamFollowerKind,
    /// "mm" or "deg".
    pub unit: String,
    /// Follower joint travel over a turn (mm or degrees).
    pub stroke: f64,
    /// How far the contact point moves toward and away from the cam axis over a turn (mm).
    pub lift: f64,
    /// [driver °, follower value] at the follower's lowest and highest.
    pub lowest: [f64; 2],
    pub highest: [f64; 2],
    pub now: CamContact,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<CamContact>,
    /// [driver °, follower value] every `table_step` degrees from 0° (when asked for).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub table: Vec<[f64; 2]>,
    /// Driver angles (°) the follower's limits stop the cam at, turning up and down from now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stops: Option<[Option<f64>; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

/// Read a cam relation at the given poses: its profile extrema, the
/// follower's stroke over a turn, and the contact at driver angle `at` (°).
pub fn cam_report(
    asm: &Assembly,
    relation: &str,
    pose: &dyn Fn(&str) -> Option<Transform>,
    at: Option<f64>,
    table_step: Option<f64>,
) -> Result<CamReport, String> {
    let rel = asm
        .relations
        .iter()
        .find(|r| r.id == relation || r.name == relation)
        .ok_or_else(|| format!("no relation `{relation}`"))?;
    let kin = CamKin::new(asm, rel, pose)?;
    let (cam, _, follower) = cam_of(&rel.kind).expect("CamKin::new checked");
    let fm = asm.mate(&rel.mate_b).expect("CamKin::new checked");
    let cp = Frame::from_transform(&pose(cam).ok_or("no cam part")?);
    let fp = Frame::from_transform(&pose(&follower.instance).ok_or("no follower part")?);
    let (th0, q0) = kin.values(&cp, &fp);
    let rot = kin.rotary();
    let out = |q: f64| if rot { q.to_degrees() } else { q };
    let (rmin, rmin_at, rmax, rmax_at) = kin.profile.extrema();
    let mut notes = Vec::new();
    // One turn from now, a degree at a time, each from the last.
    let mut samples: Vec<(f64, f64, f64)> = Vec::with_capacity(361); // (th, q, contact r)
    let q_now = kin.follower_at(th0, q0).unwrap_or(q0);
    let mut q = q_now;
    for i in 0..=360 {
        let th = th0 + (i as f64).to_radians();
        match kin.follower_at(th, q) {
            Some(v) => {
                q = v;
                samples.push((th, q, kin.contact(th, q).1));
            }
            None => {
                notes.push(format!(
                    "the follower loses the profile at driver angle {:.1}°",
                    th.to_degrees()
                ));
                break;
            }
        }
    }
    let lo = samples
        .iter()
        .min_by(|a, b| a.2.total_cmp(&b.2))
        .copied()
        .unwrap_or((th0, q_now, 0.0));
    let hi = samples
        .iter()
        .max_by(|a, b| a.2.total_cmp(&b.2))
        .copied()
        .unwrap_or((th0, q_now, 0.0));
    let (qmin, qmax) = samples
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |m, s| {
            (m.0.min(s.1), m.1.max(s.1))
        });
    let lift_sign = if hi.1 >= lo.1 { 1.0 } else { -1.0 };
    let contact = |th: f64, guess: f64| -> Option<CamContact> {
        let q = kin.follower_at(th, guess)?;
        let (phi, r, pa) = kin.contact(th, q);
        Some(CamContact {
            driver: th.to_degrees(),
            follower: out(q),
            displacement: (out(q) - out(lo.1)) * lift_sign,
            profile_angle: phi,
            radius: r,
            pressure_angle: pa,
        })
    };
    let now = contact(th0, q_now).ok_or("the follower does not touch the cam here")?;
    let nearest = |th: f64| {
        samples
            .iter()
            .min_by(|a, b| {
                crate::math::wrap(a.0 - th)
                    .abs()
                    .total_cmp(&crate::math::wrap(b.0 - th).abs())
            })
            .map(|s| s.1)
            .unwrap_or(q_now)
    };
    let at = match at {
        Some(a) => {
            let th = a.to_radians();
            Some(contact(th, nearest(th)).ok_or_else(|| {
                format!("the follower cannot touch the cam at driver angle {a:.1}°")
            })?)
        }
        None => None,
    };
    let table = match table_step {
        Some(st) if st > 0.0 => {
            let n = (360.0 / st).floor() as usize;
            (0..n)
                .filter_map(|i| {
                    let th = (i as f64 * st).to_radians();
                    contact(th, nearest(th)).map(|c| [c.driver, c.follower])
                })
                .collect()
        }
        _ => Vec::new(),
    };
    // The follower's limits, if any: the first driver angle each way that would push past them.
    let lim = fm.limits.iter().find(|l| l.dof.is_rotation() == rot);
    let stops = lim.map(|l| {
        let conv = |v: f64| if rot { v.to_radians() } else { v };
        let (mn, mx) = (
            l.min.map(conv).unwrap_or(f64::NEG_INFINITY),
            l.max.map(conv).unwrap_or(f64::INFINITY),
        );
        let past = |q: f64| q < mn - 1e-9 || q > mx + 1e-9;
        let up = samples.iter().find(|s| past(s.1)).map(|s| s.0.to_degrees());
        let down = samples
            .iter()
            .rev()
            .find(|s| past(s.1))
            .map(|s| (s.0 - TAU).to_degrees());
        [up, down]
    });
    Ok(CamReport {
        r_min: rmin,
        r_min_at: rmin_at,
        r_max: rmax,
        r_max_at: rmax_at,
        step: kin.profile.step,
        interpolation: "linear between samples".into(),
        follower_kind: follower.kind,
        unit: if rot { "deg" } else { "mm" }.into(),
        stroke: out(qmax) - out(qmin),
        lift: hi.2 - lo.2,
        lowest: [lo.0.to_degrees(), out(lo.1)],
        highest: [hi.0.to_degrees(), out(hi.1)],
        now,
        at,
        table,
        stops,
        notes,
    })
}

/// Why cam relation `relation` is unmet when its driver reads `driver` (°)
/// and its follower `follower` (mm or °), with the assembly at the solved
/// poses: the follower value the cam demands at that angle, against its
/// limits, or that the follower cannot touch the cam there.
pub fn cam_explain(asm: &Assembly, relation: &str, driver: f64, follower: f64) -> Option<String> {
    let rel = asm
        .relations
        .iter()
        .find(|r| r.id == relation || r.name == relation)?;
    let pose = |id: &str| asm.instance(id).map(|i| i.transform);
    cam_unmet(asm, rel, &pose, Some(driver), Some(follower))
}

fn cam_unmet(
    asm: &Assembly,
    rel: &Relation,
    pose: &dyn Fn(&str) -> Option<Transform>,
    driver_value: Option<f64>,
    follower_value: Option<f64>,
) -> Option<String> {
    let kin = CamKin::new(asm, rel, pose).ok()?;
    let dm = asm.mate(&rel.mate_a)?;
    let fm = asm.mate(&rel.mate_b)?;
    let rot = kin.rotary();
    let (th, q) = (driver_value?.to_radians(), follower_value?);
    let q = if rot { q.to_radians() } else { q };
    let unit = if rot { "°" } else { " mm" };
    let out = |v: f64| if rot { v.to_degrees() } else { v };
    let deg = one(th.to_degrees());
    match kin.follower_at(th, q) {
        None => Some(format!(
            "at {} = {deg}° the follower `{}` cannot touch the cam",
            display(dm),
            display(fm)
        )),
        Some(v) => {
            let want = out(v);
            // Name the limit only when the demand is past it; otherwise other mates are what hold it.
            let past = fm.limits.iter().find(|l| {
                l.dof.is_rotation() == rot
                    && (l.min.is_some_and(|m| want < m - 1e-9)
                        || l.max.is_some_and(|m| want > m + 1e-9))
            });
            let held = match past {
                Some(l) => format!(
                    "outside its limit {}…{}{unit}",
                    l.min.map_or("−∞".into(), |x| format!("{x}")),
                    l.max.map_or("∞".into(), |x| format!("{x}"))
                ),
                None => "but other mates hold it".into(),
            };
            Some(format!(
                "at {} = {deg}° the cam demands {} = {}{unit}, {held}",
                display(dm),
                display(fm),
                one(want)
            ))
        }
    }
}

// ---------------------------------------------------------------- as built

/// Connectors for a joint that holds two instances exactly where they are:
/// both at the same world frame `at` (default b's own origin and axes), so
/// the new mate is met as it stands and its joint values read 0.
pub fn as_built_connectors(
    asm: &Assembly,
    a: &str,
    b: &str,
    at: Option<&AxisFrame>,
    ids: [&str; 2],
) -> Option<[MateConnector; 2]> {
    let ta = Frame::from_transform(&asm.instance(a)?.transform);
    let tb = Frame::from_transform(&asm.instance(b)?.transform);
    let world = at.map(|f| f.frame()).unwrap_or(tb);
    let make = |id: &str, inst: &str, t: &Frame| {
        let l = t.inverse().mul(&world);
        MateConnector {
            id: id.into(),
            instance: inst.into(),
            origin: l.o.into(),
            x_axis: l.r.column(0).into_owned().into(),
            z_axis: l.r.column(2).into_owned().into(),
            attach: None,
            reference: None,
        }
    };
    Some([make(ids[0], a, &ta), make(ids[1], b, &tb)])
}

// ---------------------------------------------------------------- motion link

/// Follower value for driver value `x` from a motion record: linear between
/// samples (`ys[i]` at `xs[i]`, xs rising), periodic over `period` when
/// given (accumulating `cycle_step` per full period when set), else held at the ends.
pub fn link_value(
    xs: &[f64],
    ys: &[f64],
    period: Option<f64>,
    cycle_step: Option<f64>,
    x: f64,
) -> f64 {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return 0.0;
    }
    let (x0, x1) = (xs[0], xs[n - 1]);
    let (turns, x) = match period {
        Some(p) if p > 0.0 => (((x - x0) / p).floor(), x0 + (x - x0).rem_euclid(p)),
        _ => (0.0, x.clamp(x0, x1)),
    };
    let step = cycle_step.unwrap_or(0.0);
    let base = turns * step;
    let i = xs[..n].partition_point(|&v| v <= x);
    if i == 0 {
        return base + ys[0];
    }
    if i >= n {
        // Past the last sample of a periodic record: back toward the first, one period on.
        return base
            + match period {
                Some(p) if p > 0.0 && x1 < x0 + p => {
                    let f = (x - x1) / (x0 + p - x1);
                    ys[n - 1] * (1.0 - f) + (ys[0] + step) * f
                }
                _ => ys[n - 1],
            };
    }
    let f = if xs[i] > xs[i - 1] {
        (x - xs[i - 1]) / (xs[i] - xs[i - 1])
    } else {
        0.0
    };
    base + ys[i - 1] * (1.0 - f) + ys[i] * f
}

/// External Geneva wheel rotation (radians) for driver angle `x` (radians).
/// `slots >= 3`, `0 < crank_ratio < 1` (standard is `sin(π / slots)`),
/// `phase` shifts `x = 0` relative to mid-index (`0` = mid-index, `π` = dwell centre).
/// Continuous across all revolutions: each full turn of the driver advances the
/// wheel by `2π / slots` during `|φ| ≤ arccos(crank_ratio)` and dwells elsewhere.
pub fn geneva_value(slots: u32, crank_ratio: f64, phase: f64, x: f64) -> f64 {
    let alpha = PI / (slots.max(3) as f64);
    let r = crank_ratio.clamp(1e-6, 1.0 - 1e-6);
    let phi_e = r.acos();
    let gain = alpha / r.asin();
    let u = x + phase;
    let k = ((u + PI) / TAU).floor();
    let phi = u - k * TAU;
    let local = if phi.abs() <= phi_e {
        (r * phi.sin()).atan2(1.0 - r * phi.cos()) * gain
    } else if phi < 0.0 {
        -alpha
    } else {
        alpha
    };
    k * (2.0 * alpha) + local
}
