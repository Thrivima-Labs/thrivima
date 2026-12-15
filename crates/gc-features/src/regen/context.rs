//! In-context references (R6): geometry of other assembly instances,
//! captured into the Component (`collections.contexts`) when the user picks
//! it while editing in context, and updated only when they ask.
//!
//! Regeneration reads the captured numbers and never the assembly, so a part
//! designed in context rebuilds the same way every time, never waits on the
//! assembly, and cannot loop through it.
//!
//! A context (`collections.contexts[<id>]`):
//! ```json
//! { "name": "Arm assembly", "assembly": "<tab>", "instance": "<edited instance>",
//!   "captured": "<ISO time>", "instances": [ … ],
//!   "refs": { "<key>": { "instance": "<id>", "ref": "edge:…", "label": "NEMA 17 · circle Ø3",
//!     "geom": { "type": "plane" | "line" | "circle" | "point",
//!               "origin": [..], "normal": [..], "start": [..], "end": [..], "mid": [..],
//!               "center": [..], "axis": [..], "radius": r } } } }
//! ```
//! Coordinates are this Component's. A reference is `ctx:<context>:<key>`.

use super::r6::{json3, unit};
use super::{dot, scale, sub, Regen, R};
use crate::sketch::Frame;
use gc_occt::{CircleInfo, Curve3, CurveType, EdgeDescriptor};
use serde_json::Value;

impl Regen {
    fn context_geom(&self, rest: &str) -> R<&Value> {
        let (ctx, key) = rest
            .split_once(':')
            .ok_or("a context reference needs a context and a key")?;
        let c = self
            .r6
            .contexts
            .get(ctx)
            .ok_or("the in-context reference's context was deleted")?;
        c.get("refs")
            .and_then(|r| r.get(key))
            .and_then(|r| r.get("geom"))
            .ok_or_else(|| {
                format!("the context has no reference `{key}`: update the context or pick it again")
            })
    }

    fn geom_type(g: &Value) -> &str {
        g.get("type").and_then(Value::as_str).unwrap_or("")
    }

    /// A captured planar face: its plane, with the part origin projected
    /// onto it as the sketch origin (the F4 rule for faces).
    pub(super) fn context_plane(&self, rest: &str) -> R<Frame> {
        let g = self.context_geom(rest)?;
        if Self::geom_type(g) != "plane" {
            return Err("sketches need a flat face of the other part".into());
        }
        let o = json3(g, "origin").ok_or("the captured face has no position")?;
        let n = unit(
            json3(g, "normal").ok_or("the captured face has no normal")?,
            "the captured face",
        )?;
        Ok(Frame::from_normal(scale(n, dot(o, n)), n))
    }

    /// A captured point, or the centre of a captured circle.
    pub(super) fn context_point(&self, rest: &str) -> R<[f64; 3]> {
        let g = self.context_geom(rest)?;
        let key = match Self::geom_type(g) {
            "point" => "origin",
            "circle" => "center",
            "line" => "mid",
            "plane" => "origin",
            other => return Err(format!("a captured {other} is not a point")),
        };
        json3(g, key)
            .ok_or_else(|| "the captured geometry is incomplete: update the context".into())
    }

    /// A captured circle's centre and axis, for hole locations.
    pub(super) fn context_hole(&self, rest: &str) -> R<([f64; 3], [f64; 3])> {
        let g = self.context_geom(rest)?;
        match Self::geom_type(g) {
            "circle" => Ok((
                json3(g, "center").ok_or("the captured circle has no centre")?,
                unit(json3(g, "axis").ok_or("the captured circle has no axis")?, "the captured circle")?,
            )),
            "point" => Err("a hole on another part's point needs a flat face of this part there: pick a circular edge".into()),
            _ => Err("hole locations from another part must be circular edges".into()),
        }
    }

    /// A captured edge as a 3D curve (paths and frames).
    pub(super) fn context_curve(&self, rest: &str) -> R<Curve3> {
        let g = self.context_geom(rest)?;
        let p = |k: &str| json3(g, k).ok_or_else(|| format!("the captured edge has no {k}"));
        match Self::geom_type(g) {
            "line" => Ok(Curve3::Line(p("start")?, p("end")?)),
            "circle" => match (json3(g, "start"), json3(g, "mid"), json3(g, "end")) {
                (Some(a), Some(m), Some(b)) if dot(sub(a, b), sub(a, b)) > 1e-12 => {
                    Ok(Curve3::Arc3(a, m, b))
                }
                _ => Ok(Curve3::Circle {
                    center: p("center")?,
                    normal: p("axis")?,
                    radius: g
                        .get("radius")
                        .and_then(Value::as_f64)
                        .ok_or("the captured circle has no radius")?,
                }),
            },
            other => Err(format!("a captured {other} is not a curve")),
        }
    }

    /// A captured edge in the shape sketch projection expects.
    pub(super) fn context_edge(&self, rest: &str) -> Option<EdgeDescriptor> {
        let g = self.context_geom(rest).ok()?;
        let start = json3(g, "start");
        let end = json3(g, "end");
        match Self::geom_type(g) {
            "line" => {
                let (a, b) = (start?, end?);
                let d = sub(b, a);
                let len = dot(d, d).sqrt();
                Some(EdgeDescriptor {
                    index: 0,
                    curve: CurveType::Line,
                    length: len,
                    start: a,
                    end: b,
                    mid: scale(super::add(a, b), 0.5),
                    circle: None,
                    direction: (len > 0.0).then(|| scale(d, 1.0 / len)),
                    closed: false,
                    degenerated: false,
                })
            }
            "circle" => {
                let center = json3(g, "center")?;
                let axis = json3(g, "axis")?;
                let radius = g.get("radius").and_then(Value::as_f64)?;
                let closed = match (start, end) {
                    (Some(a), Some(b)) => dot(sub(a, b), sub(a, b)) < 1e-12,
                    _ => true,
                };
                let x = super::r6::perpendicular(axis);
                let on = super::add(center, scale(x, radius));
                Some(EdgeDescriptor {
                    index: 0,
                    curve: CurveType::Circle,
                    length: 0.0,
                    start: start.unwrap_or(on),
                    end: end.unwrap_or(on),
                    mid: json3(g, "mid").unwrap_or(on),
                    circle: Some(CircleInfo {
                        center,
                        axis,
                        radius,
                    }),
                    direction: None,
                    closed,
                    degenerated: false,
                })
            }
            _ => None,
        }
    }
}
