//! Curve features (R6): 3D sketch, helix and spiral, composite curve, and
//! Pipe, a round rod or tube along any of them.
//!
//! A 3D sketch's geometry (`params.geometry`):
//! ```json
//! { "points": [{ "id": "p1", "x": 0, "y": 0, "z": 0 }],
//!   "entities": [{ "id": "l1", "type": "line" | "arc" | "spline" | "polyline", "points": ["p1", "p2"], "closed": false }],
//!   "constraints": [{ "type": "coincident", "p": "p1", "ref": "vertex:…" },
//!                   { "type": "on_curve", "p": "p2", "ref": "edge:…", "t": 0.5 }],
//!   "bend_radius": 0 }
//! ```
//! `coincident` puts a point on a model vertex, a circle's centre, a sketch
//! point or an in-context point; `on_curve` keeps it on an edge or curve
//! (at fraction `t` of a straight edge, else nearest its stored position).
//! Arcs pass through their three points in order. With `bend_radius`, the
//! corners between consecutive lines are rounded with tangent arcs (pipe and
//! cable bends).

use super::r6::{perpendicular, unit, NamedCurve};
use super::{add, cross, dot, norm, occ, propagate, scale, sub, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::{Curve3, CurveType, Shape};
use serde_json::Value;
use std::collections::BTreeMap;

fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

fn dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    let d = sub(a, b);
    dot(d, d).sqrt()
}

/// What an entity in a 3D sketch's `geometry` asks for, after name and count checks.
///
/// The type is matched loosely on purpose: JSON written by a person or produced by
/// a model reaches for `segment` and `polyline`, and the Frame feature wants a chain
/// of straight members rather than a refusal. Every message below names the type and
/// the count it needs, because this string is the only feedback an AI gets before it
/// retries, and "needs more points" told it nothing.
#[derive(Debug, PartialEq)]
enum CurveSpec {
    Line,
    Chain,
    Arc,
    Spline,
}

fn curve_spec(id: &str, ty: Option<&str>, n: usize) -> R<CurveSpec> {
    let kind = ty.unwrap_or("").trim().to_ascii_lowercase();
    match kind.as_str() {
        "line" | "segment" if n == 2 => Ok(CurveSpec::Line),
        "line" | "segment" | "polyline" if n > 2 => Ok(CurveSpec::Chain),
        "polyline" if n == 2 => Ok(CurveSpec::Chain),
        "line" | "segment" => Err(format!(
            "curve `{id}` is a {kind} with {n} point(s): a line needs exactly 2 point ids (start and end)"
        )),
        "polyline" => Err(format!(
            "curve `{id}` is a polyline with {n} point(s): it needs at least 2 point ids"
        )),
        "arc" if n == 3 => Ok(CurveSpec::Arc),
        "arc" => Err(format!(
            "curve `{id}` is an arc with {n} point(s): an arc needs exactly 3 point ids (start, a point on the arc, end)"
        )),
        "spline" if n >= 2 => Ok(CurveSpec::Spline),
        "spline" => Err(format!(
            "curve `{id}` is a spline with {n} point(s): a spline needs at least 2 point ids"
        )),
        "" => Err(format!("curve `{id}` has no type: use line (2 points), arc (3 points) or spline")),
        other => Err(format!(
            "curve `{id}` has an unknown type `{other}`: use line (2 points), arc (3 points) or spline (2 or more)"
        )),
    }
}

impl Regen {
    /// Where an `on_curve` point sits now.
    fn on_curve(&self, r: &str, stored: [f64; 3], t: Option<f64>) -> R<[f64; 3]> {
        if let (Some(t), Ref::Edge(e)) = (t, parse_ref(r)) {
            if let Some((bi, ei)) = self.find_edge(e) {
                let d = occ(self.bodies[bi].shape.edges())?;
                let ed = &d[ei as usize];
                if ed.curve == CurveType::Line {
                    return Ok(add(ed.start, scale(sub(ed.end, ed.start), t)));
                }
            }
        }
        let pieces = self.path_pieces(r)?;
        let mut best: Option<(f64, [f64; 3])> = None;
        for p in &pieces {
            let d = occ(p.distance_to_point(stored))?;
            if best.is_none_or(|(b, _)| d.distance < b) {
                best = Some((d.distance, d.point_on_a));
            }
        }
        best.map(|(_, p)| p)
            .ok_or_else(|| format!("`{r}` has no curve"))
    }

    pub(super) fn sketch3d(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let empty = serde_json::json!({});
        let g = p.json("geometry").unwrap_or(&empty);
        let mut pts: BTreeMap<String, [f64; 3]> = BTreeMap::new();
        for q in g
            .get("points")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(id) = s(q, "id") else { continue };
            let c = |k: &str| q.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            pts.insert(id.to_string(), [c("x"), c("y"), c("z")]);
        }
        let mut warnings = Vec::new();
        for c in g
            .get("constraints")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let (Some(pid), Some(r)) = (s(c, "p"), s(c, "ref")) else {
                continue;
            };
            let Some(&stored) = pts.get(pid) else {
                continue;
            };
            let at = match s(c, "type") {
                Some("coincident") => self.world_point(r),
                Some("on_curve") => self.on_curve(r, stored, c.get("t").and_then(Value::as_f64)),
                _ => continue,
            };
            match at {
                Ok(w) => {
                    pts.insert(pid.to_string(), w);
                }
                // The point stays where it was stored; the sketch still builds.
                Err(e) => warnings.push(format!("{pid}: {e}")),
            }
        }
        let bend = g.get("bend_radius").and_then(Value::as_f64).unwrap_or(0.0);
        let get = |id: &str| -> R<[f64; 3]> {
            pts.get(id)
                .copied()
                .ok_or_else(|| format!("point `{id}` no longer exists"))
        };
        // Lines first as (id, a-id, b-id, a, b) so bends can trim them.
        struct Piece {
            id: String,
            ends: Option<(String, String)>,
            curve: Curve3,
        }
        let mut pieces: Vec<Piece> = Vec::new();
        for e in g
            .get("entities")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(id) = s(e, "id") else { continue };
            let ids: Vec<&str> = e
                .get("points")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            match curve_spec(id, s(e, "type"), ids.len())? {
                CurveSpec::Line => {
                    let curve = Curve3::Line(get(ids[0])?, get(ids[1])?);
                    let ends = Some((ids[0].to_string(), ids[1].to_string()));
                    pieces.push(Piece {
                        id: id.to_string(),
                        ends,
                        curve,
                    });
                }
                // One entity, one straight piece per pair of points. The ids are
                // `l1:1`, `l1:2`, … so a Frame can still name each member.
                CurveSpec::Chain => {
                    for (k, w) in ids.windows(2).enumerate() {
                        let curve = Curve3::Line(get(w[0])?, get(w[1])?);
                        let ends = Some((w[0].to_string(), w[1].to_string()));
                        pieces.push(Piece {
                            id: format!("{id}:{}", k + 1),
                            ends,
                            curve,
                        });
                    }
                }
                CurveSpec::Arc => pieces.push(Piece {
                    id: id.to_string(),
                    ends: None,
                    curve: Curve3::Arc3(get(ids[0])?, get(ids[1])?, get(ids[2])?),
                }),
                CurveSpec::Spline => pieces.push(Piece {
                    id: id.to_string(),
                    ends: None,
                    curve: Curve3::Spline {
                        points: ids.iter().map(|i| get(i)).collect::<R<_>>()?,
                        closed: e.get("closed").and_then(Value::as_bool).unwrap_or(false),
                    },
                }),
            }
        }
        if pieces.is_empty() {
            self.r6.points3.insert(fid.to_string(), pts);
            self.put_curves(fid, vec![]);
            return Ok(Some("the 3D sketch has no curves yet".into()));
        }
        let mut bends: Vec<(String, Curve3)> = Vec::new();
        if bend > 1e-9 {
            for i in 0..pieces.len().saturating_sub(1) {
                let (Some((_, pe)), Some((ns, _))) =
                    (pieces[i].ends.clone(), pieces[i + 1].ends.clone())
                else {
                    continue;
                };
                if pe != ns {
                    continue;
                }
                let (Curve3::Line(a, p0), Curve3::Line(_, b)) =
                    (pieces[i].curve.clone(), pieces[i + 1].curve.clone())
                else {
                    continue;
                };
                let (u, v) = (unit(sub(a, p0), "a line")?, unit(sub(b, p0), "a line")?);
                let phi = dot(u, v).clamp(-1.0, 1.0).acos();
                if phi > std::f64::consts::PI - 1e-6 {
                    continue; // straight through: no bend
                }
                let d = bend / (phi / 2.0).tan();
                if d >= dist(a, p0) - 1e-6 || d >= dist(b, p0) - 1e-6 {
                    return Err(format!(
                        "the bend radius {bend} mm is too big for the corner at {pe}: the lines are too short"
                    ));
                }
                let (t1, t2) = (add(p0, scale(u, d)), add(p0, scale(v, d)));
                let bis = norm(add(u, v));
                let c = add(p0, scale(bis, bend / (phi / 2.0).sin()));
                let mid = sub(c, scale(bis, bend));
                pieces[i].curve = Curve3::Line(a, t1);
                if let Curve3::Line(_, end) = pieces[i + 1].curve {
                    pieces[i + 1].curve = Curve3::Line(t2, end);
                }
                bends.push((
                    format!("{}~{}", pieces[i].id, pieces[i + 1].id),
                    Curve3::Arc3(t1, mid, t2),
                ));
            }
        }
        let mut curves = Vec::new();
        for pc in pieces {
            curves.push(NamedCurve {
                shape: occ(Shape::curves(&[pc.curve])).map_err(|e| format!("{}: {e}", pc.id))?,
                name: pc.id,
            });
        }
        for (name, c) in bends {
            curves.push(NamedCurve {
                name,
                shape: occ(Shape::curves(&[c]))?,
            });
        }
        self.r6.points3.insert(fid.to_string(), pts);
        self.put_curves(fid, curves);
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }

    pub(super) fn helix(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let pitch = p.length("pitch").map_err(super::perr)?;
        let turns = p.scalar("turns").map_err(super::perr)?;
        let mut radius = p.length("radius").map_err(super::perr)?;
        let left = p.choice("handedness") == "left";
        let start = p.angle("start_angle").map_err(super::perr)?.to_radians();
        if turns <= 0.0 {
            return Err("turns must be more than 0".into());
        }
        let curve = if p.choice("type") == "spiral" {
            let plane = p
                .refs("plane")
                .first()
                .cloned()
                .unwrap_or_else(|| "plane:top".into());
            let fr = self.plane_frame(&plane)?;
            if radius < 0.0 || pitch <= 0.0 {
                return Err(
                    "a spiral needs a start radius of 0 or more and a positive pitch".into(),
                );
            }
            let n = ((turns * 32.0).ceil() as usize).max(8);
            let sign = if left { -1.0 } else { 1.0 };
            let points: Vec<[f64; 3]> = (0..=n)
                .map(|k| {
                    let th = turns * std::f64::consts::TAU * k as f64 / n as f64;
                    let r = radius + pitch * th / std::f64::consts::TAU;
                    let a = start + sign * th;
                    fr.to_world([r * a.cos(), r * a.sin()])
                })
                .collect();
            Curve3::Spline {
                points,
                closed: false,
            }
        } else {
            let axis_ref = p
                .refs("axis")
                .first()
                .cloned()
                .unwrap_or_else(|| "axis:z".into());
            let (o, d) = self.axis(&axis_ref)?;
            if radius <= 1e-9 {
                radius = self.round_radius(&axis_ref).ok_or(
                    "give a radius, or pick a round face or circular edge to take it from",
                )?;
            }
            let x0 = perpendicular(d);
            let y0 = cross(d, x0);
            let x = add(scale(x0, start.cos()), scale(y0, start.sin()));
            Curve3::Helix {
                origin: o,
                axis: d,
                x,
                radius,
                pitch,
                turns,
                left_handed: left,
                taper: p.angle("taper").map_err(super::perr)?.to_radians(),
            }
        };
        if matches!(curve, Curve3::Helix { .. }) {
            self.r6.helices.insert(fid.to_string());
        } else {
            self.r6.helices.remove(fid);
        }
        let shape = occ(Shape::curves(&[curve]))?;
        self.put_curves(
            fid,
            vec![NamedCurve {
                name: "helix".into(),
                shape,
            }],
        );
        Ok(None)
    }

    /// Radius of a round face or circular edge reference.
    fn round_radius(&self, r: &str) -> Option<f64> {
        match parse_ref(r) {
            Ref::Face(face) => {
                let (bi, fi) = self.find_face(face)?;
                self.bodies[bi].shape.faces().ok()?.get(fi as usize)?.radius
            }
            Ref::Edge(e) => {
                let (bi, ei) = self.find_edge(e)?;
                Some(
                    self.bodies[bi]
                        .shape
                        .edges()
                        .ok()?
                        .get(ei as usize)?
                        .circle?
                        .radius,
                )
            }
            _ => None,
        }
    }

    pub(super) fn composite_curve(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let refs = p.required_refs("curves").map_err(super::perr)?;
        let wire = self.exact_path(refs)?;
        self.put_curves(
            &f.id,
            vec![NamedCurve {
                name: "path".into(),
                shape: wire,
            }],
        );
        Ok(None)
    }

    pub(super) fn pipe_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let refs = p.required_refs("path").map_err(super::perr)?;
        let d = p.length("diameter").map_err(super::perr)?;
        let r_in = if p.bool("hollow") {
            let w = p.length("wall").map_err(super::perr)?;
            if w <= 0.0 || w >= d / 2.0 {
                return Err("the wall must be thinner than the radius".into());
            }
            d / 2.0 - w
        } else {
            0.0
        };
        let path = self.exact_path(refs)?;
        let res = occ(path.pipe(d / 2.0, r_in))?;
        let spine: Vec<String> = (0..path.count(gc_occt::TopoKind::Edge))
            .map(|i| format!("e{i}"))
            .collect();
        let names = propagate(
            &res,
            &[&[], &[]],
            &[vec!["outer".into(), "inner".into()], spine],
            fid,
            "pipe",
        );
        self.apply_op(fid, p.choice("operation"), res.shape, names, &[])?;
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_needs_exactly_two_points_and_says_so() {
        let e = curve_spec("l1", Some("line"), 1).unwrap_err();
        assert!(
            e.contains("l1") && e.contains("exactly 2") && e.contains("1 point"),
            "{e}"
        );
        assert_eq!(curve_spec("l1", Some("line"), 2), Ok(CurveSpec::Line));
    }

    #[test]
    fn aliases_and_chains_are_accepted() {
        assert_eq!(curve_spec("l1", Some("segment"), 2), Ok(CurveSpec::Line));
        assert_eq!(curve_spec("l1", Some("polyline"), 2), Ok(CurveSpec::Chain));
        assert_eq!(curve_spec("l1", Some("line"), 4), Ok(CurveSpec::Chain));
        assert_eq!(curve_spec("l1", Some(" Line "), 2), Ok(CurveSpec::Line));
    }

    #[test]
    fn an_arc_needs_three_points_and_an_unknown_type_is_named() {
        assert!(curve_spec("a1", Some("arc"), 2)
            .unwrap_err()
            .contains("exactly 3"));
        let e = curve_spec("l9", Some("zig"), 2).unwrap_err();
        assert!(
            e.contains("unknown type `zig`") && e.contains("line"),
            "{e}"
        );
        assert!(curve_spec("l9", None, 2)
            .unwrap_err()
            .contains("has no type"));
    }
}
