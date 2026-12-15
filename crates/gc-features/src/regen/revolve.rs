//! Revolve end conditions: Blind (an angle, optionally symmetric about the
//! profile), Full, Two directions (an angle each way) and Up to a face,
//! plane, edge, vertex or sketch point. A revolve saved before `end` reads
//! as Blind, so it keeps its angle and its symmetric switch.

use super::{cross, dot, norm, occ, perr, scale, sub, Params, Regen, R};
use crate::sketch::Frame;
use gc_occt::Shape;

/// Signed angle (radians, −π…π) from `a` to `b` about the unit axis `d`.
fn angle_about(a: [f64; 3], b: [f64; 3], d: [f64; 3]) -> f64 {
    dot(cross(a, b), d).atan2(dot(a, b))
}

/// `p` relative to the axis, square to it: its direction from the axis.
fn radial(p: [f64; 3], o: [f64; 3], d: [f64; 3]) -> [f64; 3] {
    let v = sub(p, o);
    sub(v, scale(d, dot(v, d)))
}

fn length(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}

impl Regen {
    /// Where a revolve starts (degrees from the profile, about the axis) and
    /// how far it turns (degrees), from its end condition.
    pub(super) fn revolve_span(
        &self,
        p: &Params,
        profiles: &[(Shape, Vec<String>, Frame)],
        o: [f64; 3],
        d: [f64; 3],
    ) -> R<(f64, f64)> {
        let angle = || p.angle("angle").map_err(perr);
        match p.choice("end") {
            "full" => Ok((0.0, 360.0)),
            "two_directions" => {
                let (a1, a2) = (angle()?, p.angle("angle2").map_err(perr)?);
                if a1 < 0.0 || a2 < 0.0 {
                    return Err("the two angles must not be negative".into());
                }
                if a1 + a2 > 360.0 + 1e-9 {
                    return Err(format!(
                        "the two angles add up to {}°: at most 360° in all",
                        a1 + a2
                    ));
                }
                if a1 + a2 <= 1e-9 {
                    return Err("the two angles are both 0".into());
                }
                Ok((-a2, a1 + a2))
            }
            "up_to" => {
                let target = p.required_refs("up_to").map_err(perr)?[0].clone();
                Ok((0.0, self.revolve_up_to(&target, profiles, o, d)?))
            }
            // Blind, and revolves saved before `end`.
            _ => {
                let a = angle()?;
                Ok(if p.bool("symmetric") {
                    (-a / 2.0, a)
                } else {
                    (0.0, a)
                })
            }
        }
    }

    /// The angle (degrees, 0…360) the profile turns, in the axis's positive
    /// sense, to reach `target`. A plane through the axis is reached on the
    /// nearer of its two halves; a face through it on its own half; anything
    /// else where its point is.
    fn revolve_up_to(
        &self,
        target: &str,
        profiles: &[(Shape, Vec<String>, Frame)],
        o: [f64; 3],
        d: [f64; 3],
    ) -> R<f64> {
        let d = norm(d);
        let (face, _, _) = profiles.first().ok_or("the revolve has no profile")?;
        let from = radial(occ(face.mass_properties())?.center_of_mass, o, d);
        if length(from) < 1e-9 {
            return Err("the profile sits on the axis".into());
        }
        let pick = self.mate_pick(target)?;
        let point = [pick.o.x, pick.o.y, pick.o.z];
        let z = norm([pick.z.x, pick.z.y, pick.z.z]);
        let at = radial(point, o, d);
        let through_axis =
            pick.flat && dot(z, d).abs() < 1e-9 && dot(sub(o, point), z).abs() < 1e-6;
        let candidates: Vec<[f64; 3]> = if through_axis && length(at) < 1e-6 {
            // An origin plane or a plane feature through the axis: both halves.
            let across = cross(z, d);
            vec![across, scale(across, -1.0)]
        } else if length(at) < 1e-6 {
            return Err(
                "the Up to target is on the axis: pick a face, plane or point beside it".into(),
            );
        } else {
            vec![at]
        };
        let tau = std::f64::consts::TAU;
        let a = candidates
            .iter()
            .map(|c| angle_about(from, *c, d).rem_euclid(tau))
            .filter(|a| *a > 1e-9)
            .fold(f64::MAX, f64::min);
        if a == f64::MAX {
            return Err("the Up to target is where the profile already is".into());
        }
        Ok(a.to_degrees())
    }
}
