//! Spring (R7-E): helical compression, extension and torsion springs from
//! their design values, with the rate and stresses for the material.
//!
//! The formulas are the standard ones (Shigley, *Mechanical Engineering
//! Design*, ch. 10), and `@graphicad/ai-core` `spring.ts` has the same ones
//! for `spring_properties` and the library's "spring for a rate":
//!
//! - rate k = G d⁴ / (8 D³ Nₐ) (compression, extension), torsion
//!   k = E d⁴ / (64 D Nₐ) per radian;
//! - compression ends (Shigley table 10-1): total coils, pitch and solid
//!   height from the free length;
//! - shear at solid height with the Bergsträsser factor (4C + 2)/(4C − 3).
//!
//! Geometry: an exact helix when the pitch is uniform; closed ends take a
//! smoothly varying pitch (a spline through the centre line), and ground
//! ends are cut flat at both ends. Extension and torsion springs are close
//! wound with a 2 % gap so the turns do not touch (a real one is wound with
//! initial tension); side loops or hooks and straight tangent legs join the
//! body tangentially, so the wire sweeps in one piece.

use super::r6::perpendicular;
use super::{add, cross, norm, occ, perr, scale, Params, Regen, R};
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, Curve3, Shape, TopoKind};
use serde::Serialize;
use std::f64::consts::{PI, TAU};

/// Minimum tensile strength Sut = A / dᵐ (A in MPa·mmᵐ, Shigley table 10-4) and the
/// share of it a compression spring may see in shear when closed solid (table 10-6).
pub fn strength(id: &str, d: f64) -> (f64, f64) {
    let (a, m, share) = match id {
        "hard_drawn" => (1783.0, 0.190, 0.45),
        "oil_tempered" => (1855.0, 0.187, 0.50),
        "chrome_silicon" => (1974.0, 0.108, 0.50),
        "stainless_302" => (1867.0, 0.146, 0.35),
        "phosphor_bronze" => (932.0, 0.064, 0.35),
        _ => (2211.0, 0.145, 0.45),
    };
    let sut = a / d.powf(m);
    (sut, share * sut)
}

/// Shear modulus, Young's modulus (MPa) and density (kg/m³) by catalogue id (Shigley table 10-5).
pub fn material(id: &str) -> (f64, f64, f64) {
    match id {
        "hard_drawn" => (80_000.0, 197_900.0, 7850.0),
        "oil_tempered" => (77_200.0, 196_500.0, 7850.0),
        "chrome_silicon" => (77_200.0, 203_400.0, 7850.0),
        "stainless_302" => (69_000.0, 193_000.0, 7920.0),
        "phosphor_bronze" => (41_400.0, 103_400.0, 8860.0),
        _ => (81_700.0, 203_400.0, 7850.0),
    }
}

/// What a spring's design values give: reported in the feature's status data.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SpringProps {
    #[serde(rename = "type")]
    pub kind: String,
    pub material: String,
    pub shear_modulus_mpa: f64,
    pub youngs_modulus_mpa: f64,
    /// Spring index D/d.
    pub index: f64,
    /// Compression and extension: N/mm.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate_n_per_mm: Option<f64>,
    /// Torsion: N·mm per degree.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate_nmm_per_deg: Option<f64>,
    pub active_coils: f64,
    pub total_coils: f64,
    pub pitch_mm: f64,
    /// Compression: overall unloaded length; extension: inside the loops; torsion: body.
    pub free_length_mm: f64,
    pub solid_height_mm: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_deflection_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub force_at_solid_n: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stress_at_solid_mpa: Option<f64>,
    pub bergstrasser_factor: f64,
    /// Minimum tensile strength of the wire, and the shear a compression spring may take closed solid.
    pub tensile_strength_mpa: f64,
    pub allowable_stress_mpa: f64,
    pub outer_diameter_mm: f64,
    pub inner_diameter_mm: f64,
    /// Compression: free length ÷ mean diameter (above about 4 it may buckle unguided).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slenderness: Option<f64>,
    pub warnings: Vec<String>,
}

pub struct SpringInput<'a> {
    pub kind: &'a str,
    pub d: f64,
    pub mean_d: f64,
    pub active: f64,
    pub free_length: f64,
    pub ends: &'a str,
    pub material: &'a str,
}

/// Total coils, pitch and solid height of a compression spring by end type.
pub fn compression_ends(ends: &str, d: f64, na: f64, l0: f64) -> (f64, f64, f64) {
    match ends {
        "open" => (na, (l0 - d) / na, d * (na + 1.0)),
        "open_ground" => (na + 1.0, l0 / (na + 1.0), d * (na + 1.0)),
        "closed" => (na + 2.0, (l0 - 3.0 * d) / na, d * (na + 3.0)),
        _ => (na + 2.0, (l0 - 2.0 * d) / na, d * (na + 2.0)),
    }
}

fn mm(v: f64) -> String {
    format!("{}", (v * 1000.0).round() / 1000.0)
}

/// The spring's properties, or why the values do not make a spring.
pub fn properties(s: &SpringInput) -> R<SpringProps> {
    let (d, dm, na) = (s.d, s.mean_d, s.active);
    if d <= 0.0 {
        return Err("the wire diameter must be more than 0".into());
    }
    if dm <= d {
        return Err(format!(
            "the mean diameter ({} mm) must be bigger than the wire ({} mm)",
            mm(dm),
            mm(d)
        ));
    }
    if na < 1.0 {
        return Err("a spring needs at least 1 active coil".into());
    }
    let (g, e, _) = material(s.material);
    let c = dm / d;
    let kb = (4.0 * c + 2.0) / (4.0 * c - 3.0);
    let mut warnings = Vec::new();
    if c < 4.0 {
        warnings.push(format!("spring index D/d = {} is below 4: hard to wind; use a thinner wire or a bigger diameter", mm(c)));
    } else if c > 12.0 {
        warnings.push(format!("spring index D/d = {} is above 12: prone to tangling; use a thicker wire or a smaller diameter", mm(c)));
    }
    let rate = g * d.powi(4) / (8.0 * dm.powi(3) * na);
    let mut p = SpringProps {
        kind: s.kind.to_string(),
        material: s.material.to_string(),
        shear_modulus_mpa: g,
        youngs_modulus_mpa: e,
        index: c,
        rate_n_per_mm: None,
        rate_nmm_per_deg: None,
        active_coils: na,
        total_coils: na,
        pitch_mm: d * 1.02,
        free_length_mm: 0.0,
        solid_height_mm: d * (na + 1.0),
        max_deflection_mm: None,
        force_at_solid_n: None,
        stress_at_solid_mpa: None,
        bergstrasser_factor: kb,
        tensile_strength_mpa: strength(s.material, d).0,
        allowable_stress_mpa: strength(s.material, d).1,
        outer_diameter_mm: dm + d,
        inner_diameter_mm: dm - d,
        slenderness: None,
        warnings,
    };
    match s.kind {
        "extension" => {
            p.rate_n_per_mm = Some(rate);
            p.total_coils = na;
            // Full loops: inside length = body + 2 (D − d) (Shigley fig. 10-7).
            p.free_length_mm = d * (na + 1.0) + 2.0 * (dm - d);
        }
        "torsion" => {
            p.rate_nmm_per_deg = Some(e * d.powi(4) / (64.0 * dm * na) * PI / 180.0);
            p.free_length_mm = d * (na + 1.0);
        }
        _ => {
            let l0 = s.free_length;
            let (nt, pitch, hs) = compression_ends(s.ends, d, na, l0);
            if pitch <= d + 1e-9 {
                let shortest = match s.ends {
                    "open" => d * na + d,
                    "open_ground" => d * (na + 1.0),
                    "closed" => d * na + 3.0 * d,
                    _ => d * na + 2.0 * d,
                };
                return Err(format!(
                    "a free length of {} mm is too short for {} active coils of {} mm wire: the coils would touch. Make it longer than {} mm, or use fewer coils",
                    mm(l0),
                    mm(na),
                    mm(d),
                    mm(shortest)
                ));
            }
            let travel = l0 - hs;
            let force = rate * travel;
            p.rate_n_per_mm = Some(rate);
            p.total_coils = nt;
            p.pitch_mm = pitch;
            p.free_length_mm = l0;
            p.solid_height_mm = hs;
            p.max_deflection_mm = Some(travel);
            p.force_at_solid_n = Some(force);
            let tau = kb * 8.0 * force * dm / (PI * d.powi(3));
            p.stress_at_solid_mpa = Some(tau);
            if tau > p.allowable_stress_mpa {
                p.warnings.push(format!(
                    "closed solid the wire sees {} MPa, over the {} MPa it takes without setting: use thicker wire, more coils or a shorter free length",
                    mm(tau.round()),
                    mm(p.allowable_stress_mpa.round())
                ));
            }
            let slender = l0 / dm;
            p.slenderness = Some(slender);
            if slender > 4.0 {
                p.warnings.push(format!(
                    "free length ÷ diameter = {}: above about 4 a compression spring may buckle unless guided on a rod or in a bore",
                    mm(slender)
                ));
            }
        }
    }
    Ok(p)
}

/// Centre-line height after turning `th` radians, for a pitch per turn of
/// `pitch(th)` smoothed by a linear ramp ±π/4 round each change.
fn rise(zones: &[(f64, f64)], th: f64) -> f64 {
    // zones: (end angle, pitch) in order, the first starting at 0.
    let w = PI / 4.0;
    let rate = |a: f64| -> f64 {
        let i = zones
            .iter()
            .position(|z| a < z.0)
            .unwrap_or(zones.len() - 1);
        let mut pitch = zones[i].1;
        for k in 0..zones.len() - 1 {
            let b = zones[k].0;
            if (a - b).abs() < w {
                let t = (a - (b - w)) / (2.0 * w);
                pitch = zones[k].1 + (zones[k + 1].1 - zones[k].1) * t;
            }
        }
        pitch / TAU
    };
    // Simpson's rule on a fine grid: the rate is piecewise linear.
    let n = ((th / (PI / 64.0)).ceil() as usize).max(2) * 2;
    let h = th / n as f64;
    let mut s = rate(0.0) + rate(th);
    for k in 1..n {
        s += rate(k as f64 * h) * if k % 2 == 1 { 4.0 } else { 2.0 };
    }
    s * h / 3.0
}

impl Regen {
    pub(super) fn spring(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let kind = p.choice("type");
        let input = SpringInput {
            kind,
            d: p.length("wire_d").map_err(perr)?,
            mean_d: p.length("mean_d").map_err(perr)?,
            active: p.scalar("active_coils").map_err(perr)?,
            free_length: if kind == "compression" {
                p.length("free_length").map_err(perr)?
            } else {
                0.0
            },
            ends: p.choice("ends"),
            material: p.choice("material"),
        };
        let props = properties(&input)?;
        let (d, r, na) = (input.d, input.mean_d / 2.0, input.active);
        let axis_ref = p
            .refs("axis")
            .first()
            .cloned()
            .unwrap_or_else(|| "axis:z".into());
        let (o, a) = self.axis(&axis_ref)?;
        let x0 = perpendicular(a);
        let y0 = cross(a, x0);
        let hand = if p.choice("handedness") == "left" {
            -1.0
        } else {
            1.0
        };
        let at = |th: f64, z: f64| {
            add(
                add(o, scale(add(scale(x0, th.cos()), scale(y0, th.sin())), r)),
                scale(a, z),
            )
        };
        // Unit tangent of a uniform helix at angle th.
        let tangent = |th: f64, pitch: f64| {
            norm(add(
                scale(add(scale(x0, -th.sin()), scale(y0, th.cos())), r * hand),
                scale(a, pitch / TAU),
            ))
        };
        let helix = |z0: f64, pitch: f64, turns: f64| Curve3::Helix {
            origin: add(o, scale(a, z0)),
            axis: a,
            x: x0,
            radius: r,
            pitch,
            turns,
            left_handed: hand < 0.0,
            taper: 0.0,
        };
        let mut ground = None;
        let path = match kind {
            "extension" | "torsion" => {
                let pitch = d * 1.02;
                let end_th = TAU * na * hand;
                let (s, e) = (at(0.0, 0.0), at(end_th, pitch * na));
                let (t0, t1) = (tangent(0.0, pitch), tangent(end_th, pitch));
                let mut curves = vec![helix(0.0, pitch, na)];
                if kind == "torsion" {
                    let leg = p.length("leg_length").map_err(perr)?;
                    if leg <= 0.0 {
                        return Err("the legs must be longer than 0".into());
                    }
                    curves.push(Curve3::Line(add(s, scale(t0, -leg)), s));
                    curves.push(Curve3::Line(e, add(e, scale(t1, leg))));
                } else {
                    let hook = p.choice("hooks") == "hook";
                    curves.push(end_loop(s, scale(t0, -1.0), scale(a, -1.0), r, d, hook));
                    curves.push(end_loop(e, t1, a, r, d, hook));
                }
                curves
            }
            _ => {
                let (nt, pitch, _) = compression_ends(input.ends, d, na, input.free_length);
                let l0 = input.free_length;
                let ground_ends = input.ends.ends_with("_ground");
                if ground_ends {
                    ground = Some(l0);
                }
                let z0 = if ground_ends { 0.0 } else { d / 2.0 };
                if input.ends.starts_with("open") {
                    vec![helix(z0, pitch, nt)]
                } else {
                    // A dead coil at each end at pitch d, the active coils between.
                    let zones = [(TAU, d), (TAU * (1.0 + na), pitch), (TAU * (2.0 + na), d)];
                    let total = TAU * (2.0 + na);
                    let want = 2.0 * d + pitch * na;
                    let raw = rise(&zones, total);
                    let per = 24.0;
                    let n = (per * (2.0 + na)).ceil() as usize;
                    let points = (0..=n)
                        .map(|k| {
                            let th = total * k as f64 / n as f64;
                            at(th * hand, z0 + rise(&zones, th) * want / raw)
                        })
                        .collect();
                    vec![Curve3::Spline {
                        points,
                        closed: false,
                    }]
                }
            }
        };
        let wire = occ(Shape::path_wire(&path))?;
        let wire_len: f64 = occ(wire.edges())?.iter().map(|e| e.length).sum();
        // A compression spring is helix-like all along: sweep with the axis as a fixed binormal,
        // which follows a long spline centre line where a Frenet pipe can lose its way.
        let mut shape = if kind == "compression" {
            let z1 = if input.ends.starts_with("open") {
                compression_ends(input.ends, d, na, input.free_length).1
            } else {
                d
            };
            let start = at(0.0, if ground.is_some() { 0.0 } else { d / 2.0 });
            let sec =
                occ(
                    gc_occt::Profile::new(gc_occt::Frame::with_x(start, tangent(0.0, z1), a))
                        .with_circle([0.0, 0.0], d / 2.0)
                        .face(),
                )?;
            occ(sec.sweep_binormal(&wire, a)).map_err(|e| format!("spring: {e}"))?
        } else {
            occ(wire.pipe(d / 2.0, 0.0))
                .map_err(|e| format!("spring: {e}"))?
                .shape
        };
        if let Some(l0) = ground {
            let fr = gc_occt::Frame::with_x(o, a, x0);
            let keep = occ(Shape::cylinder(2.0 * r + d, l0, Some(&fr)))?;
            shape =
                occ(shape.boolean(BooleanOp::Common, &[keep], &BooleanOptions::default()))?.shape;
            if shape.count(TopoKind::Solid) != 1 {
                return Err("grinding the ends did not leave one solid spring".into());
            }
            if shape.shape_type() != gc_occt::ShapeType::Solid {
                shape = occ(shape.sub_shape(TopoKind::Solid, 0))?;
            }
        }
        let (_, _, rho) = material(input.material);
        let mass_g = rho * 1e-6 * PI * d * d / 4.0 * wire_len;
        let mut data = serde_json::to_value(&props).map_err(|e| e.to_string())?;
        data["wire_length_mm"] = serde_json::json!(wire_len);
        data["mass_g"] = serde_json::json!(mass_g);
        self.feature_data
            .insert(fid.to_string(), serde_json::json!({ "spring": data }));
        let names = (0..shape.count(TopoKind::Face))
            .map(|i| format!("{fid}.spring.{i}"))
            .collect();
        self.apply_op(fid, p.choice("operation"), shape, names, &[])?;
        Ok((!props.warnings.is_empty()).then(|| props.warnings.join("; ")))
    }
}

/// A side loop (or hook) leaving the body at `e` along `t`, curling toward
/// `away` (the axis direction out of the body) on a circle of the coil's
/// radius. A loop stops 1.2 wire diameters short of the body, a hook after
/// 225°, so the wire never meets itself.
fn end_loop(e: [f64; 3], t: [f64; 3], away: [f64; 3], r: f64, d: f64, hook: bool) -> Curve3 {
    let w = norm(super::sub(away, scale(t, super::dot(away, t))));
    let c = add(e, scale(w, r));
    let end = if hook {
        1.25 * PI
    } else {
        TAU - (1.0 - (1.2 * d / r).min(1.9)).acos()
    };
    let pt = |psi: f64| add(add(c, scale(w, -r * psi.cos())), scale(t, r * psi.sin()));
    Curve3::Arc3(pt(0.0), pt(end / 2.0), pt(end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compression_rate_and_ends() {
        // Music wire d = 1, D = 10, 8 active: k = 81700 / (8 · 1000 · 8) = 1.2766 N/mm.
        let p = properties(&SpringInput {
            kind: "compression",
            d: 1.0,
            mean_d: 10.0,
            active: 8.0,
            free_length: 30.0,
            ends: "closed_ground",
            material: "music_wire",
        })
        .unwrap();
        assert!((p.rate_n_per_mm.unwrap() - 81_700.0 / 64_000.0).abs() < 1e-9);
        assert_eq!(p.total_coils, 10.0);
        assert!((p.pitch_mm - 28.0 / 8.0).abs() < 1e-12);
        assert!((p.solid_height_mm - 10.0).abs() < 1e-12);
        assert!((p.max_deflection_mm.unwrap() - 20.0).abs() < 1e-12);
        let short = properties(&SpringInput {
            free_length: 9.0,
            ..SpringInput {
                kind: "compression",
                d: 1.0,
                mean_d: 10.0,
                active: 8.0,
                free_length: 0.0,
                ends: "closed_ground",
                material: "music_wire",
            }
        });
        assert!(short.unwrap_err().contains("longer than 10 mm"));
    }

    #[test]
    fn smoothed_rise_keeps_the_total() {
        let zones = [(TAU, 1.0), (TAU * 9.0, 3.5), (TAU * 10.0, 1.0)];
        let z = rise(&zones, TAU * 10.0);
        assert!((z - (2.0 + 3.5 * 8.0)).abs() < 1e-6, "{z}");
        // Monotonic.
        let mut prev = 0.0;
        for k in 1..=200 {
            let v = rise(&zones, TAU * 10.0 * k as f64 / 200.0);
            assert!(v > prev);
            prev = v;
        }
    }
}
