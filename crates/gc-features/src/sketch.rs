//! Sketch feature evaluation: variable-driven dimensions → solve → regions,
//! expressed in world coordinates through the sketch plane frame.

use crate::params::Variables;
use gc_sketch::regions::{regions_within, Region};
use gc_sketch::{Sketch, SolveOptions, Status};
use serde::{Deserialize, Serialize};

/// A plane frame: origin + orthonormal axes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub origin: [f64; 3],
    pub x: [f64; 3],
    pub y: [f64; 3],
    pub n: [f64; 3],
}

impl Frame {
    pub const TOP: Frame = Frame {
        origin: [0.0; 3],
        x: [1.0, 0.0, 0.0],
        y: [0.0, 1.0, 0.0],
        n: [0.0, 0.0, 1.0],
    };
    pub const FRONT: Frame = Frame {
        origin: [0.0; 3],
        x: [1.0, 0.0, 0.0],
        y: [0.0, 0.0, 1.0],
        n: [0.0, -1.0, 0.0],
    };
    pub const RIGHT: Frame = Frame {
        origin: [0.0; 3],
        x: [0.0, 1.0, 0.0],
        y: [0.0, 0.0, 1.0],
        n: [1.0, 0.0, 0.0],
    };

    pub fn principal(name: &str) -> Option<Frame> {
        match name {
            "top" => Some(Self::TOP),
            "front" => Some(Self::FRONT),
            "right" => Some(Self::RIGHT),
            _ => None,
        }
    }

    pub fn to_world(&self, p: [f64; 2]) -> [f64; 3] {
        [
            self.origin[0] + self.x[0] * p[0] + self.y[0] * p[1],
            self.origin[1] + self.x[1] * p[0] + self.y[1] * p[1],
            self.origin[2] + self.x[2] * p[0] + self.y[2] * p[1],
        ]
    }

    pub fn dir_to_world(&self, d: [f64; 2]) -> [f64; 3] {
        [
            self.x[0] * d[0] + self.y[0] * d[1],
            self.x[1] * d[0] + self.y[1] * d[1],
            self.x[2] * d[0] + self.y[2] * d[1],
        ]
    }

    /// A frame written as `ox,oy,oz;nx,ny,nz;xx,xy,xz` (the body of a
    /// `frame:` reference). The normal is normalised and the x direction made
    /// perpendicular to it; without a usable x direction one is chosen as in
    /// [`Frame::from_normal`].
    pub fn parse(spec: &str) -> Result<Frame, String> {
        let bad = || format!("`frame:{spec}` is not origin;normal;x as three numbers each");
        let groups: Vec<[f64; 3]> = spec
            .split(';')
            .map(|g| {
                let v: Vec<f64> = g
                    .split(',')
                    .map(|n| n.trim().parse::<f64>())
                    .collect::<Result<_, _>>()
                    .map_err(|_| bad())?;
                match v.as_slice() {
                    [a, b, c] if a.is_finite() && b.is_finite() && c.is_finite() => {
                        Ok([*a, *b, *c])
                    }
                    _ => Err(bad()),
                }
            })
            .collect::<Result<_, _>>()?;
        let (origin, n) = match groups.as_slice() {
            [o, n] | [o, n, _] => (*o, *n),
            _ => return Err(bad()),
        };
        let nl = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if nl < 1e-12 {
            return Err(format!("`frame:{spec}` has no normal"));
        }
        let n = [n[0] / nl, n[1] / nl, n[2] / nl];
        if let Some(x) = groups.get(2) {
            let d = x[0] * n[0] + x[1] * n[1] + x[2] * n[2];
            let x = [x[0] - d * n[0], x[1] - d * n[1], x[2] - d * n[2]];
            let xl = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt();
            if xl > 1e-9 {
                let x = [x[0] / xl, x[1] / xl, x[2] / xl];
                return Ok(Frame {
                    origin,
                    x,
                    y: cross(n, x),
                    n,
                });
            }
        }
        Ok(Frame::from_normal(origin, n))
    }

    /// Frame of a plane through `origin` with normal `n` (x axis chosen stably).
    pub fn from_normal(origin: [f64; 3], n: [f64; 3]) -> Frame {
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-300);
        let n = [n[0] / len, n[1] / len, n[2] / len];
        let reference = if n[2].abs() < 0.9 {
            [0.0, 0.0, 1.0]
        } else {
            [1.0, 0.0, 0.0]
        };
        // x = reference × n (horizontal in world when possible), then y = n × x.
        let mut x = cross(reference, n);
        if n[2].abs() >= 0.9 {
            x = cross(n, cross(reference, n));
        }
        let xl = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt().max(1e-300);
        let x = [x[0] / xl, x[1] / xl, x[2] / xl];
        let y = cross(n, x);
        Frame { origin, x, y, n }
    }

    /// Rotate about the local x axis, then offset along the turned normal (Plane
    /// feature): the offset is the new plane's distance from the reference's origin.
    /// Offsetting first put a Right plane turned 45° with offset 47 at 33.2 (book 3D-16).
    pub fn offset(&self, d: f64, rot_x_deg: f64) -> Frame {
        let (s, c) = rot_x_deg.to_radians().sin_cos();
        let y = [
            self.y[0] * c + self.n[0] * s,
            self.y[1] * c + self.n[1] * s,
            self.y[2] * c + self.n[2] * s,
        ];
        let n = [
            self.n[0] * c - self.y[0] * s,
            self.n[1] * c - self.y[1] * s,
            self.n[2] * c - self.y[2] * s,
        ];
        let o = [
            self.origin[0] + n[0] * d,
            self.origin[1] + n[1] * d,
            self.origin[2] + n[2] * d,
        ];
        Frame {
            origin: o,
            x: self.x,
            y,
            n,
        }
    }

    /// Offset along the normal, then rotate about the local x axis: Plane features
    /// saved before `plane_rule` 2 (the turned plane sits d·cos(angle) from the origin).
    pub fn offset_then_turn(&self, d: f64, rot_x_deg: f64) -> Frame {
        let o = [
            self.origin[0] + self.n[0] * d,
            self.origin[1] + self.n[1] * d,
            self.origin[2] + self.n[2] * d,
        ];
        Frame {
            origin: o,
            ..self.offset(0.0, rot_x_deg)
        }
    }

    /// Through three non-colinear points.
    pub fn through_points(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Result<Frame, String> {
        let n = cross(sub(b, a), sub(c, a));
        if length(n) < 1e-8 {
            return Err("the three points are colinear".into());
        }
        Ok(Frame::from_normal(a, n))
    }

    /// Contains `point` and the line `(origin, dir)`.
    pub fn through_point_and_line(
        point: [f64; 3],
        origin: [f64; 3],
        dir: [f64; 3],
    ) -> Result<Frame, String> {
        let n = cross(dir, sub(point, origin));
        if length(n) < 1e-8 {
            return Err("the point lies on the line".into());
        }
        Ok(Frame::from_normal(point, n))
    }

    /// Through `origin`, parallel to `other`.
    pub fn parallel_through(origin: [f64; 3], other: &Frame) -> Frame {
        Frame::from_normal(origin, other.n)
    }

    /// Through `origin`, normal to `dir`.
    pub fn normal_to(origin: [f64; 3], dir: [f64; 3]) -> Result<Frame, String> {
        if length(dir) < 1e-8 {
            return Err("the axis has no direction".into());
        }
        Ok(Frame::from_normal(origin, dir))
    }

    /// Contains the axis and sits at `angle_deg` from `reference` (0° = as aligned as possible).
    pub fn angled(
        axis_origin: [f64; 3],
        axis_dir: [f64; 3],
        reference: &Frame,
        angle_deg: f64,
        flip: bool,
    ) -> Result<Frame, String> {
        let d = norm3(axis_dir);
        let mut n0 = sub(reference.n, scale(d, dot(reference.n, d)));
        if length(n0) < 1e-8 {
            return Err("the axis is perpendicular to the reference plane".into());
        }
        n0 = norm3(n0);
        let deg = if flip { angle_deg + 180.0 } else { angle_deg };
        Ok(Frame::from_normal(axis_origin, rotate_vec(n0, d, deg)))
    }

    /// Midway between two planes: halfway if they are parallel, otherwise the angle bisector.
    pub fn midway(a: &Frame, b: &Frame, flip: bool) -> Result<Frame, String> {
        let n1 = a.n;
        let mut n2 = b.n;
        if dot(n1, n2) < 0.0 {
            n2 = scale(n2, -1.0);
        }
        let hinge = cross(n1, n2);
        if length(hinge) < 1e-8 {
            let delta = dot(sub(b.origin, a.origin), n1);
            return Ok(Frame::from_normal(
                add(a.origin, scale(n1, delta * 0.5)),
                n1,
            ));
        }
        let n = if flip { sub(n1, n2) } else { add(n1, n2) };
        if length(n) < 1e-8 {
            return Err("the planes are opposite — turn on Opposite direction".into());
        }
        let dir = cross(n1, hinge);
        if length(dir) < 1e-12 {
            return Err("could not find where the two planes meet".into());
        }
        let dir = norm3(dir);
        let denom = dot(n2, dir);
        if denom.abs() < 1e-12 {
            return Err("could not find where the two planes meet".into());
        }
        let t = dot(n2, sub(b.origin, a.origin)) / denom;
        Ok(Frame::from_normal(add(a.origin, scale(dir, t)), n))
    }

    /// Tangent to a cylinder `(axis_origin, axis_dir, radius)`, anchored near
    /// `anchor` along the axis (the face's centroid, or `through_point` when
    /// given). Without `through_point`, aligns to `reference` (falling back to
    /// `reference.x` / `reference.y` when the reference plane is perpendicular
    /// to the cylinder axis, such as Top on a vertical cylinder), rotates by
    /// `angle_deg` around the axis, and jumps to the opposite side when `flip`.
    #[allow(clippy::too_many_arguments)]
    pub fn tangent_cylinder(
        axis_origin: [f64; 3],
        axis_dir: [f64; 3],
        radius: f64,
        anchor: [f64; 3],
        reference: &Frame,
        through_point: Option<[f64; 3]>,
        angle_deg: f64,
        flip: bool,
    ) -> Result<Frame, String> {
        if !(radius.is_finite() && radius > 1e-9) {
            return Err("the cylinder has no radius".into());
        }
        let d = canonical_axis(norm3(axis_dir));
        let r_dir = tangent_radial(axis_origin, d, reference, through_point, angle_deg, flip)?;
        let z = dot(sub(through_point.unwrap_or(anchor), axis_origin), d);
        let origin = add(add(axis_origin, scale(d, z)), scale(r_dir, radius));
        Ok(Frame::from_normal(origin, r_dir))
    }

    /// Tangent to a cone `(axis_origin, axis_dir, ref_radius, semi_angle_rad)`,
    /// anchored at the axial station of `through_point` (or `anchor`).
    #[allow(clippy::too_many_arguments)]
    pub fn tangent_cone(
        axis_origin: [f64; 3],
        axis_dir: [f64; 3],
        ref_radius: f64,
        semi_angle_rad: f64,
        anchor: [f64; 3],
        reference: &Frame,
        through_point: Option<[f64; 3]>,
        angle_deg: f64,
        flip: bool,
    ) -> Result<Frame, String> {
        if !semi_angle_rad.is_finite() || semi_angle_rad.abs() >= std::f64::consts::FRAC_PI_2 - 1e-6
        {
            return Err("the cone angle is degenerate".into());
        }
        let d = norm3(axis_dir);
        let r_dir = tangent_radial(axis_origin, d, reference, through_point, angle_deg, flip)?;
        let z = dot(sub(through_point.unwrap_or(anchor), axis_origin), d);
        let r_at_z = ref_radius + z * semi_angle_rad.tan();
        let origin = add(add(axis_origin, scale(d, z)), scale(r_dir, r_at_z));
        // Outward normal perpendicular to generator `d + r_dir * tan(semi_angle)`.
        let n = norm3(sub(
            scale(r_dir, semi_angle_rad.cos()),
            scale(d, semi_angle_rad.sin()),
        ));
        Ok(Frame::from_normal(origin, n))
    }

    /// Tangent to a sphere `(center, radius)`: through `through_point` if given,
    /// otherwise parallel to `reference` rotated by `angle_deg` about `reference.x`,
    /// reversed when `flip`.
    pub fn tangent_sphere(
        center: [f64; 3],
        radius: f64,
        reference: &Frame,
        through_point: Option<[f64; 3]>,
        angle_deg: f64,
        flip: bool,
    ) -> Result<Frame, String> {
        if !(radius.is_finite() && radius > 1e-9) {
            return Err("the sphere has no radius".into());
        }
        let mut n = if let Some(pt) = through_point {
            let v = sub(pt, center);
            if length(v) < 1e-8 {
                return Err("the point is at the sphere's centre".into());
            }
            let base = norm3(v);
            if angle_deg.abs() > 1e-12 {
                let axis = Frame::from_normal(center, base).x;
                norm3(rotate_vec(base, axis, angle_deg))
            } else {
                base
            }
        } else {
            norm3(rotate_vec(reference.n, reference.x, angle_deg))
        };
        if flip {
            n = scale(n, -1.0);
        }
        let origin = add(center, scale(n, radius));
        Ok(Frame::from_normal(origin, n))
    }

    /// Tangent to a torus `(center, axis_dir, major_radius, minor_radius)`.
    #[allow(clippy::too_many_arguments)]
    pub fn tangent_torus(
        center: [f64; 3],
        axis_dir: [f64; 3],
        major_radius: f64,
        minor_radius: f64,
        reference: &Frame,
        through_point: Option<[f64; 3]>,
        angle_deg: f64,
        flip: bool,
    ) -> Result<Frame, String> {
        if !(major_radius.is_finite() && minor_radius.is_finite() && minor_radius > 1e-9) {
            return Err("the torus has no radius".into());
        }
        let d = norm3(axis_dir);
        if let Some(pt) = through_point {
            let r_dir = tangent_radial(center, d, reference, Some(pt), 0.0, false)?;
            let tube_c = add(center, scale(r_dir, major_radius));
            let v = sub(pt, tube_c);
            let mut n = if length(v) > 1e-8 { norm3(v) } else { r_dir };
            if angle_deg.abs() > 1e-12 {
                let spine_t = norm3(cross(d, r_dir));
                n = norm3(rotate_vec(n, spine_t, angle_deg));
            }
            if flip {
                n = scale(n, -1.0);
            }
            return Ok(Frame::from_normal(add(tube_c, scale(n, minor_radius)), n));
        }
        let ref_proj = sub(reference.n, scale(d, dot(reference.n, d)));
        if length(ref_proj) < 1e-6 {
            // Reference plane is parallel to the torus ring plane: sit on its top/bottom crest.
            let mut n = if dot(reference.n, d) >= 0.0 {
                d
            } else {
                scale(d, -1.0)
            };
            if flip {
                n = scale(n, -1.0);
            }
            let r_dir = tangent_radial(center, d, reference, None, angle_deg, false)?;
            let origin = add(
                add(center, scale(r_dir, major_radius)),
                scale(n, minor_radius),
            );
            Ok(Frame::from_normal(origin, n))
        } else {
            // Side-facing reference: tangent on the outer equator.
            let r_dir = tangent_radial(center, d, reference, None, angle_deg, flip)?;
            let origin = add(center, scale(r_dir, major_radius + minor_radius));
            Ok(Frame::from_normal(origin, r_dir))
        }
    }
}

/// Canonical direction for an undirected axis (like a cylinder's): prefers +Z,
/// then +Y, then +X so positive `Angle` turns consistently regardless of OCCT's
/// internal surface orientation.
fn canonical_axis(d: [f64; 3]) -> [f64; 3] {
    if d[2].abs() > 1e-6 {
        if d[2] < 0.0 {
            scale(d, -1.0)
        } else {
            d
        }
    } else if d[1].abs() > 1e-6 {
        if d[1] < 0.0 {
            scale(d, -1.0)
        } else {
            d
        }
    } else if d[0] < 0.0 {
        scale(d, -1.0)
    } else {
        d
    }
}

/// Unit radial direction perpendicular to unit axis `d`, chosen from `through_point`
/// (if given) or projected from `reference` (`n`, else `x`, else `y`), then rotated
/// by `angle_deg` (+ 180° when `flip`) around `d`.
fn tangent_radial(
    axis_origin: [f64; 3],
    d: [f64; 3],
    reference: &Frame,
    through_point: Option<[f64; 3]>,
    angle_deg: f64,
    flip: bool,
) -> Result<[f64; 3], String> {
    let base = if let Some(pt) = through_point {
        let v = sub(pt, axis_origin);
        let radial = sub(v, scale(d, dot(v, d)));
        if length(radial) < 1e-6 {
            return Err(
                "the point lies on the face's axis; pick a point off the axis or leave Through point empty"
                    .into(),
            );
        }
        norm3(radial)
    } else {
        let proj = |v: [f64; 3]| sub(v, scale(d, dot(v, d)));
        let cand = proj(reference.n);
        let cand = if length(cand) >= 1e-6 {
            cand
        } else {
            let cx = proj(reference.x);
            if length(cx) >= 1e-6 {
                cx
            } else {
                proj(reference.y)
            }
        };
        if length(cand) < 1e-6 {
            return Err("could not determine a tangent direction from the reference plane".into());
        }
        norm3(cand)
    };
    let deg = if flip { angle_deg + 180.0 } else { angle_deg };
    Ok(norm3(rotate_vec(base, d, deg)))
}

fn length(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}
fn scale(v: [f64; 3], s: f64) -> [f64; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}
fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm3(v: [f64; 3]) -> [f64; 3] {
    let l = length(v).max(1e-300);
    [v[0] / l, v[1] / l, v[2] / l]
}
fn rotate_vec(v: [f64; 3], axis: [f64; 3], deg: f64) -> [f64; 3] {
    let k = norm3(axis);
    let (s, c) = deg.to_radians().sin_cos();
    add(
        add(scale(v, c), scale(cross(k, v), s)),
        scale(k, dot(k, v) * (1.0 - c)),
    )
}

pub fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// Result of evaluating a sketch feature.
#[derive(Debug, Clone)]
pub struct EvaluatedSketch {
    pub frame: Frame,
    pub sketch: Sketch,
    pub construction: Vec<String>,
    pub regions: Vec<Region>,
    pub status: Status,
    pub warnings: Vec<String>,
    /// Model geometry projected into this sketch (F5), when it links any.
    pub projections: Option<SketchProjections>,
    /// The edges of the face the sketch lies on, in plane coordinates, when they bound its
    /// regions (`region_rule` 2, regen/project.rs `face_bounds`). The app finds the same
    /// regions from them (`sketch_bounds` in the rebuild's JSON).
    pub bounds: Option<Sketch>,
}

/// Where a sketch's projected references landed at its place in history,
/// in plane coordinates (mm). Serialised as-is into `to_json`'s `projections`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SketchProjections {
    pub points: std::collections::BTreeMap<String, [f64; 2]>,
    pub radii: std::collections::BTreeMap<String, f64>,
    /// Refs that no longer resolve, or no longer project faithfully; their
    /// points keep the stored positions.
    pub missing: Vec<String>,
}

impl EvaluatedSketch {
    /// The region `id` names: exactly, else the one region whose boundary
    /// entities clearly best match it (R5F-19: an id stored before a change
    /// that moved one shared piece of boundary to another entity). Ties are
    /// ambiguous and resolve to nothing, so the user reselects.
    pub fn region(&self, id: &str) -> Option<&Region> {
        self.regions
            .iter()
            .find(|r| r.id == id)
            .or_else(|| closest_region(&self.regions, id))
    }
    pub fn point(&self, id: &str) -> Option<[f64; 2]> {
        self.sketch
            .points
            .iter()
            .find(|p| p.id == id)
            .map(|p| [p.x, p.y])
    }
    /// A sketch line as a world-space axis (point, direction).
    pub fn line_axis(&self, id: &str) -> Option<([f64; 3], [f64; 3])> {
        let e = self.sketch.entities.iter().find(|e| e.id() == id)?;
        if let gc_sketch::Entity::Line { p1, p2, .. } = e {
            let (a, b) = (self.point(p1)?, self.point(p2)?);
            Some((
                self.frame.to_world(a),
                self.frame.dir_to_world([b[0] - a[0], b[1] - a[1]]),
            ))
        } else {
            None
        }
    }
}

/// Apply dimension expressions (`"expr"` field the UI stores on constraints)
/// with the current variables, solve, and detect regions (bounded by `bounds`,
/// the edges of the sketch's face, when given: gc-sketch `regions_within`).
pub fn evaluate(
    frame: Frame,
    geometry: Option<&serde_json::Value>,
    construction: Option<&serde_json::Value>,
    vars: &Variables,
    bounds: Option<Sketch>,
) -> Result<EvaluatedSketch, String> {
    let mut warnings = Vec::new();
    let mut sketch: Sketch = match geometry {
        Some(g) => {
            // Re-evaluate dimension expressions on the raw JSON before typing it.
            let mut g = g.clone();
            if let Some(cons) = g.get_mut("constraints").and_then(|c| c.as_array_mut()) {
                for c in cons {
                    let Some(text) = c.get("expr").and_then(|e| e.as_str()).map(str::to_string)
                    else {
                        continue;
                    };
                    match vars.eval(&text) {
                        Ok(q) => {
                            let key = ["d", "r", "deg"].into_iter().find(|k| c.get(*k).is_some());
                            if let Some(k) = key {
                                // Horizontal/vertical distances are signed (b − a). The
                                // stored value says which side b is on; the expression
                                // gives the size. Taking only the magnitude moved points
                                // stored on the negative side to the mirror side (R5 F12:
                                // a hole meant for x = 0 landed on x = 200), and taking the
                                // expression's sign would flip sketches the UI stored
                                // positive with a negative expression.
                                let axial = matches!(
                                    c.get("type").and_then(|t| t.as_str()),
                                    Some("h_distance" | "v_distance")
                                );
                                let stored_negative =
                                    c.get(k).and_then(|x| x.as_f64()).is_some_and(|x| x < 0.0);
                                let v = if k == "deg" {
                                    q.value
                                } else if axial && stored_negative {
                                    -q.value.abs()
                                } else {
                                    q.value.abs()
                                };
                                c[k] = serde_json::json!(v);
                            }
                        }
                        Err(e) => warnings.push(format!("dimension `{text}`: {e}")),
                    }
                }
            }
            serde_json::from_value(g).map_err(|e| format!("invalid sketch data: {e}"))?
        }
        None => Sketch::default(),
    };
    let construction: Vec<String> = construction
        .and_then(|c| serde_json::from_value(c.clone()).ok())
        .unwrap_or_default();
    let mut status = Status::UnderConstrained;
    if !sketch.points.is_empty() {
        let r = gc_sketch::solve(&sketch, SolveOptions::default()).map_err(|e| e.to_string())?;
        status = r.status.clone();
        if r.status == Status::Conflicting {
            warnings.push(format!("{} conflicting constraint(s)", r.unsatisfied.len()));
        }
        sketch = r.sketch;
    }
    let regions = regions_within(&sketch, &construction, bounds.as_ref());
    Ok(EvaluatedSketch {
        frame,
        sketch,
        construction,
        regions,
        status,
        warnings,
        projections: None,
        bounds,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn frame_from_a_frame_reference() {
        let f = Frame::parse("1,2,3;0,0,2;1,0,0.5").unwrap();
        assert_eq!(f.origin, [1.0, 2.0, 3.0]);
        assert_eq!(f.n, [0.0, 0.0, 1.0]);
        // The x direction is made perpendicular to the normal.
        assert!((f.x[0] - 1.0).abs() < 1e-12 && f.x[2].abs() < 1e-12);
        assert_eq!(f.y, cross(f.n, f.x));
        // Without an x direction, one is chosen as for a face.
        let g = Frame::parse("0,0,0;0,-1,0").unwrap();
        assert_eq!(g.n, [0.0, -1.0, 0.0]);
        assert!(g.x[1].abs() < 1e-12);
        assert!(Frame::parse("0,0,0;0,0,0").is_err());
        assert!(Frame::parse("0,0;0,0,1").is_err());
        assert!(Frame::parse("a,b,c;0,0,1").is_err());
    }

    #[test]
    fn variable_driven_rectangle() {
        let mut defs = BTreeMap::new();
        defs.insert("w".to_string(), "50 mm".to_string());
        let vars = Variables::evaluate(&defs);
        let g = serde_json::json!({
            "points": [{"id":"a","x":0,"y":0},{"id":"b","x":10,"y":0},{"id":"c","x":10,"y":5},{"id":"d","x":0,"y":5}],
            "entities": [
                {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
                {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}],
            "constraints": [
                {"type":"fix","p":"a","x":0,"y":0},
                {"type":"horizontal","line":"l1"},{"type":"horizontal","line":"l3"},
                {"type":"vertical","line":"l2"},{"type":"vertical","line":"l4"},
                {"type":"length","line":"l1","d":10,"expr":"w"},
                {"type":"length","line":"l2","d":5}]
        });
        let ev = evaluate(Frame::FRONT, Some(&g), None, &vars, None).unwrap();
        assert_eq!(ev.status, Status::FullyConstrained);
        assert_eq!(ev.regions.len(), 1);
        assert!((ev.regions[0].area - 250.0).abs() < 1e-6);
        let c = ev.point("c").unwrap();
        assert!((c[0] - 50.0).abs() < 1e-8);
        // Front plane: sketch y maps to world z.
        assert_eq!(ev.frame.to_world([1.0, 2.0]), [1.0, 0.0, 2.0]);
    }

    #[test]
    fn frames() {
        let f = Frame::from_normal([0.0; 3], [0.0, 0.0, 1.0]);
        assert!((f.x[0] - 1.0).abs() < 1e-12 && (f.y[1] - 1.0).abs() < 1e-12);
        let f = Frame::from_normal([0.0; 3], [1.0, 0.0, 0.0]);
        assert!(f.y[2] > 0.99, "{f:?}");
        let o = Frame::TOP.offset(10.0, 0.0);
        assert_eq!(o.origin, [0.0, 0.0, 10.0]);
    }

    #[test]
    fn plane_constructors() {
        let three =
            Frame::through_points([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 10.0, 0.0]).unwrap();
        assert!((three.n[2].abs() - 1.0).abs() < 1e-9);
        assert!(Frame::through_points([0.0; 3], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]).is_err());

        let mid = Frame::midway(&Frame::TOP, &Frame::TOP.offset(20.0, 0.0), false).unwrap();
        assert!((mid.origin[2] - 10.0).abs() < 1e-9);
        assert!((mid.n[2].abs() - 1.0).abs() < 1e-9);

        let bisect = Frame::midway(&Frame::TOP, &Frame::FRONT, false).unwrap();
        assert!(
            (bisect.n[1] + bisect.n[2]).abs() < 1e-6 || (bisect.n[1] - bisect.n[2]).abs() < 1e-6
        );

        let pl = Frame::through_point_and_line([0.0, 5.0, 0.0], [0.0; 3], [1.0, 0.0, 0.0]).unwrap();
        assert!(pl.n[0].abs() < 1e-9);

        let par = Frame::parallel_through([0.0, 0.0, 8.0], &Frame::TOP);
        assert_eq!(par.origin[2], 8.0);
        assert!((par.n[2].abs() - 1.0).abs() < 1e-9);

        let nrm = Frame::normal_to([1.0, 2.0, 3.0], [0.0, 0.0, 1.0]).unwrap();
        assert_eq!(nrm.origin, [1.0, 2.0, 3.0]);
        assert!((nrm.n[2].abs() - 1.0).abs() < 1e-9);

        let ang = Frame::angled([0.0; 3], [1.0, 0.0, 0.0], &Frame::TOP, 90.0, false).unwrap();
        assert!(ang.n[1].abs() > 0.99, "{ang:?}");
    }
}

/// Entity ids of a region id ("a1+l2-c1": outer a1, l2; hole c1), as one set.
fn region_entities(id: &str) -> std::collections::BTreeSet<&str> {
    id.split(['+', '-'])
        .map(|e| e.split('#').next().unwrap_or(e))
        .filter(|e| !e.is_empty())
        .collect()
}

/// The region whose entities overlap `id`'s most (Jaccard ≥ 0.6), when no
/// other region comes as close.
pub fn closest_region<'a>(regions: &'a [Region], id: &str) -> Option<&'a Region> {
    let want = region_entities(id);
    if want.is_empty() {
        return None;
    }
    let mut scored: Vec<(f64, &Region)> = regions
        .iter()
        .map(|r| (jaccard(&want, &region_entities(&r.id)), r))
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    match scored.as_slice() {
        [(best, r), rest @ ..]
            if *best >= 0.6 && rest.first().is_none_or(|(next, _)| best - next > 1e-9) =>
        {
            Some(r)
        }
        _ => None,
    }
}

fn jaccard(a: &std::collections::BTreeSet<&str>, b: &std::collections::BTreeSet<&str>) -> f64 {
    let common = a.intersection(b).count() as f64;
    let all = a.union(b).count() as f64;
    if all == 0.0 {
        0.0
    } else {
        common / all
    }
}

#[cfg(test)]
mod region_match_tests {
    use super::*;

    fn region(id: &str) -> Region {
        Region {
            id: id.into(),
            outer: gc_sketch::regions::Loop { segs: vec![] },
            holes: vec![],
            area: 1.0,
            inside: [0.0, 0.0],
        }
    }

    #[test]
    fn a_renamed_region_is_found_by_its_entities_unless_it_is_a_tie() {
        let rs = vec![
            region("a2+l2+l3+l4"),
            region("a1+l3+l4+l5+l6+l7"),
            region("a1+l3+l4+l5+l8"),
        ];
        // One entity more: clearly that region.
        assert_eq!(
            closest_region(&rs, "a2+l2+l3+l4+l9").map(|r| r.id.as_str()),
            Some("a2+l2+l3+l4")
        );
        // Two regions as close: nothing, the user reselects.
        let tie = vec![region("a2+l2+l3+l4"), region("a1+l3+l4+l5")];
        assert!(closest_region(&tie, "a1+l2+l3+l4").is_none());
        // Too different: nothing.
        assert!(closest_region(&rs, "c1").is_none());
    }

    #[test]
    fn tangent_planes_on_cylinder_cone_sphere_and_torus_are_exact() {
        let top = Frame::principal("top").unwrap();
        let right = Frame::principal("right").unwrap();
        let front = Frame::principal("front").unwrap();

        // Vertical cylinder along Z, radius 10, height 0..20 (centroid at z=10):
        // Default Top plane is perpendicular to Z -> falls back to Top.x (+X), never fails!
        let f_vert = Frame::tangent_cylinder(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            [0.0, 0.0, 10.0],
            &top,
            None,
            0.0,
            false,
        )
        .unwrap();
        assert!((f_vert.origin[0] - 10.0).abs() < 1e-9);
        assert!((f_vert.origin[2] - 10.0).abs() < 1e-9);
        assert!((f_vert.n[0] - 1.0).abs() < 1e-9);

        // Rotate 90 deg around +Z -> tangent at +Y:
        let f_rot = Frame::tangent_cylinder(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            [0.0, 0.0, 10.0],
            &right,
            None,
            90.0,
            false,
        )
        .unwrap();
        assert!((f_rot.origin[1] - 10.0).abs() < 1e-9);
        assert!((f_rot.n[1] - 1.0).abs() < 1e-9);

        // Flip jumps to opposite side (-X):
        let f_flip = Frame::tangent_cylinder(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            [0.0, 0.0, 10.0],
            &right,
            None,
            0.0,
            true,
        )
        .unwrap();
        assert!((f_flip.origin[0] + 10.0).abs() < 1e-9);
        assert!((f_flip.n[0] + 1.0).abs() < 1e-9);

        // Horizontal cylinder along X with Top reference -> tangent on top (+Z):
        let f_horiz = Frame::tangent_cylinder(
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            5.0,
            [15.0, 0.0, 0.0],
            &top,
            None,
            0.0,
            false,
        )
        .unwrap();
        assert!((f_horiz.origin[0] - 15.0).abs() < 1e-9);
        assert!((f_horiz.origin[2] - 5.0).abs() < 1e-9);
        assert!((f_horiz.n[2] - 1.0).abs() < 1e-9);

        // Cone: radius 10 at z=0, semi-angle -45 deg -> apex at (0,0,10); tangent plane must contain apex!
        let f_cone = Frame::tangent_cone(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            10.0,
            -std::f64::consts::FRAC_PI_4,
            [0.0, 0.0, 5.0],
            &right,
            None,
            0.0,
            false,
        )
        .unwrap();
        assert!((f_cone.origin[0] - 5.0).abs() < 1e-9);
        assert!((f_cone.origin[2] - 5.0).abs() < 1e-9);
        let apex_dist = dot(sub([0.0, 0.0, 10.0], f_cone.origin), f_cone.n);
        assert!(apex_dist.abs() < 1e-9);

        // Sphere centered at (1, 2, 3), radius 8, parallel to Front (n = -Y):
        let f_sph = Frame::tangent_sphere([1.0, 2.0, 3.0], 8.0, &front, None, 0.0, false).unwrap();
        assert!((f_sph.origin[1] - (2.0 - 8.0)).abs() < 1e-9);
        assert!((f_sph.n[1] + 1.0).abs() < 1e-9);

        // Torus in XY plane: major R=20, minor r=5, Top ref -> top crest at z=5:
        let f_tor = Frame::tangent_torus(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            20.0,
            5.0,
            &top,
            None,
            0.0,
            false,
        )
        .unwrap();
        assert!((f_tor.origin[2] - 5.0).abs() < 1e-9);
        assert!((f_tor.n[2] - 1.0).abs() < 1e-9);
        // Side ref (Right) -> outer equator at x=25:
        let f_tor_side = Frame::tangent_torus(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            20.0,
            5.0,
            &right,
            None,
            0.0,
            false,
        )
        .unwrap();
        assert!((f_tor_side.origin[0] - 25.0).abs() < 1e-9);
        assert!((f_tor_side.n[0] - 1.0).abs() < 1e-9);
    }
}
