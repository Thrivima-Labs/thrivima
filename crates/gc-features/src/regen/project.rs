//! Sketch references to the model (R5 F4, F5, F11):
//! - a stable origin for sketches on faces and plane features (`origin: projected`),
//! - associative projected geometry (the sketch geometry's `projections` list),
//! - hole locations from sketch points, whole sketches, circular edges and vertices.

use super::vertices::vertex_names;
use super::{add, dot, edge_names, norm, occ, parse_ref, scale, sub, Params, Ref, Regen, R};
use crate::params::Variables;
use crate::sketch::{self, EvaluatedSketch, Frame, SketchProjections};
use gc_core::ParamValue;
use gc_occt::{CurveType, EdgeDescriptor};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

/// Where and which way a hole drills.
pub(super) struct HoleLocation {
    pub at: [f64; 3],
    pub down: [f64; 3],
    /// Goes into the hole's face names (`<fid>.hole.<label>.wall0`).
    pub label: String,
}

fn dist2(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn dist3(a: [f64; 3], b: [f64; 3]) -> f64 {
    let d = sub(a, b);
    dot(d, d).sqrt()
}

/// FNV-1a: a short, stable id from an edge's name (names hold `|` and `#`, which region ids
/// use as separators).
fn fnv1a(s: &str) -> u32 {
    s.bytes().fold(0x811c_9dc5, |h, b| {
        (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
    })
}

/// Axis parallel to the sketch normal (either way), so a circle stays a circle.
fn parallel(axis: [f64; 3], n: [f64; 3]) -> bool {
    let l = dot(axis, axis).sqrt();
    l > 0.0 && (dot(axis, n).abs() / l - 1.0).abs() < 1e-9
}

// ---------------------------------------------------------------- sketch JSON helpers

fn point_xy(g: &Value, id: &str) -> Option<[f64; 2]> {
    let p = g
        .get("points")?
        .as_array()?
        .iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(id))?;
    Some([p.get("x")?.as_f64()?, p.get("y")?.as_f64()?])
}

/// Fix a point, at `xy` when given (else where it is stored).
fn pin_point(g: &mut Value, id: &str, xy: Option<[f64; 2]>) {
    let Some(points) = g.get_mut("points").and_then(Value::as_array_mut) else {
        return;
    };
    if let Some(p) = points
        .iter_mut()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(id))
    {
        if let Some([x, y]) = xy {
            p["x"] = json!(x);
            p["y"] = json!(y);
        }
        p["fixed"] = json!(true);
    }
    // A Fix constraint left from a non-associative copy would fight the new position.
    if let Some([x, y]) = xy {
        if let Some(cons) = g.get_mut("constraints").and_then(Value::as_array_mut) {
            for c in cons.iter_mut() {
                if c.get("type").and_then(Value::as_str) == Some("fix")
                    && c.get("p").and_then(Value::as_str) == Some(id)
                {
                    c["x"] = json!(x);
                    c["y"] = json!(y);
                }
            }
        }
    }
}

fn entity<'a>(g: &'a Value, id: &str) -> Option<&'a Value> {
    g.get("entities")?
        .as_array()?
        .iter()
        .find(|e| e.get("id").and_then(Value::as_str) == Some(id))
}

fn field(e: &Value, k: &str) -> Option<String> {
    e.get(k).and_then(Value::as_str).map(str::to_string)
}

/// Pin a circle's radius for this solve: its `r`, and a radius constraint
/// (an existing radius/diameter dimension on it takes the projected value).
fn pin_radius(g: &mut Value, circle: &str, r: f64) {
    if let Some(e) = g
        .get_mut("entities")
        .and_then(Value::as_array_mut)
        .and_then(|es| {
            es.iter_mut()
                .find(|e| e.get("id").and_then(Value::as_str) == Some(circle))
        })
    {
        e["r"] = json!(r);
    }
    let Some(obj) = g.as_object_mut() else {
        return;
    };
    let cons = obj.entry("constraints").or_insert_with(|| json!([]));
    let Some(cons) = cons.as_array_mut() else {
        return;
    };
    let mut found = false;
    for c in cons.iter_mut() {
        if c.get("circle").and_then(Value::as_str) != Some(circle) {
            continue;
        }
        match c.get("type").and_then(Value::as_str) {
            Some("radius") => c["r"] = json!(r),
            Some("diameter") => c["d"] = json!(2.0 * r),
            _ => continue,
        }
        // The model drives this one, not the expression.
        if let Some(o) = c.as_object_mut() {
            o.remove("expr");
        }
        found = true;
    }
    if !found {
        cons.push(json!({ "type": "radius", "circle": circle, "r": r }));
    }
}

// ---------------------------------------------------------------- projection

/// What one projection item resolved to.
enum Outcome {
    /// Plane positions for points, and a radius for a circle entity.
    Ok(Vec<(String, [f64; 2])>, Option<(String, f64)>),
    /// Message; the points stay where they are stored, still fixed.
    Fail(String),
}

/// Lazily built lookups of edges and vertices by name (first body wins, as
/// `find_edge` does), for the bodies at this sketch's place in history.
struct Topology<'a> {
    rg: &'a Regen,
    edges: Option<HashMap<String, EdgeDescriptor>>,
    vertices: Option<HashMap<String, [f64; 3]>>,
}

impl Topology<'_> {
    fn edge(&mut self, name: &str) -> Option<&EdgeDescriptor> {
        let rg = self.rg;
        self.edges
            .get_or_insert_with(|| {
                let mut m = HashMap::new();
                for b in &rg.bodies {
                    let descs = b.shape.edges().unwrap_or_default();
                    for (i, n) in edge_names(b).into_iter().enumerate() {
                        if let Some(d) = descs.get(i) {
                            m.entry(n).or_insert_with(|| d.clone());
                        }
                    }
                }
                m
            })
            .get(name)
    }

    fn vertex(&mut self, name: &str) -> Option<[f64; 3]> {
        let rg = self.rg;
        self.vertices
            .get_or_insert_with(|| {
                let mut m = HashMap::new();
                for b in &rg.bodies {
                    for v in vertex_names(b) {
                        m.entry(v.name).or_insert(v.point);
                    }
                }
                m
            })
            .get(name)
            .copied()
    }
}

/// Apply the geometry's `projections` to a copy of it: projected positions,
/// fixed points and pinned radii. `None` when the sketch links nothing.
fn project(
    rg: &Regen,
    frame: &Frame,
    geometry: &Value,
) -> Option<(Value, SketchProjections, Vec<String>)> {
    let items = geometry.get("projections")?.as_array()?;
    if items.is_empty() {
        return None;
    }
    let mut g = geometry.clone();
    let mut info = SketchProjections::default();
    let mut warnings = Vec::new();
    let mut topo = Topology {
        rg,
        edges: None,
        vertices: None,
    };
    for item in items {
        let Some(r) = item.get("ref").and_then(Value::as_str) else {
            continue;
        };
        let (kind, id) = match ["line", "circle", "arc", "center", "point", "pierce"]
            .into_iter()
            .find_map(|k| item.get(k).and_then(Value::as_str).map(|v| (k, v)))
        {
            Some(x) => x,
            None => continue,
        };
        // The sketch points this item drives, and for a circle its entity.
        let (pids, circle): (Vec<String>, Option<String>) = match kind {
            "center" | "point" | "pierce" => (vec![id.to_string()], None),
            _ => {
                // An item whose entity was deleted links nothing.
                let Some(e) = entity(&g, id) else {
                    continue;
                };
                match kind {
                    "line" => (
                        [field(e, "p1"), field(e, "p2")]
                            .into_iter()
                            .flatten()
                            .collect(),
                        None,
                    ),
                    "circle" => (
                        field(e, "center").into_iter().collect(),
                        Some(id.to_string()),
                    ),
                    _ => (
                        [field(e, "center"), field(e, "start"), field(e, "end")]
                            .into_iter()
                            .flatten()
                            .collect(),
                        None,
                    ),
                }
            }
        };
        let outcome = resolve(&mut topo, frame, &g, r, kind, &pids, circle.as_deref());
        match outcome {
            Outcome::Ok(points, radius) => {
                for (pid, xy) in points {
                    pin_point(&mut g, &pid, Some(xy));
                    info.points.insert(pid, xy);
                }
                if let Some((c, rad)) = radius {
                    pin_radius(&mut g, &c, rad);
                    info.radii.insert(c, rad);
                }
            }
            Outcome::Fail(msg) => {
                for pid in &pids {
                    pin_point(&mut g, pid, None);
                }
                if let Some(c) = &circle {
                    let stored = entity(&g, c)
                        .and_then(|e| e.get("r"))
                        .and_then(Value::as_f64);
                    if let Some(rad) = stored {
                        pin_radius(&mut g, c, rad);
                    }
                }
                if !info.missing.iter().any(|m| m == r) {
                    info.missing.push(r.to_string());
                }
                if !warnings.contains(&msg) {
                    warnings.push(msg);
                }
            }
        }
    }
    Some((g, info, warnings))
}

fn resolve(
    topo: &mut Topology<'_>,
    frame: &Frame,
    g: &Value,
    r: &str,
    kind: &str,
    pids: &[String],
    circle: Option<&str>,
) -> Outcome {
    let gone = || Outcome::Fail(format!("Projected edge no longer exists: {r}"));
    let not_circle = || {
        Outcome::Fail(format!(
            "Projected edge is not a circle in this sketch plane: {r}"
        ))
    };
    // R6: geometry of another part, captured in context.
    if let Some(rest) = r.strip_prefix("ctx:") {
        if kind == "point" {
            return match topo.rg.context_point(rest) {
                Ok(w) => Outcome::Ok(vec![(pids[0].clone(), frame.to_plane(w))], None),
                Err(e) => Outcome::Fail(e),
            };
        }
    }
    if kind == "pierce" {
        let near = point_xy(g, &pids[0]).unwrap_or([0.0, 0.0]);
        return match pierce(topo.rg, frame, r, near) {
            Ok(xy) => Outcome::Ok(vec![(pids[0].clone(), xy)], None),
            Err(e) => Outcome::Fail(e),
        };
    }
    if kind == "point" {
        let Some(name) = r.strip_prefix("vertex:") else {
            return Outcome::Fail(format!("Projected point needs a vertex: {r}"));
        };
        return match topo.vertex(name) {
            Some(w) => Outcome::Ok(vec![(pids[0].clone(), frame.to_plane(w))], None),
            None => Outcome::Fail(format!("Projected vertex no longer exists: {r}")),
        };
    }
    let ed = if let Some(rest) = r.strip_prefix("ctx:") {
        match topo.rg.context_edge(rest) {
            Some(e) => e,
            None => return gone(),
        }
    } else {
        let Some(name) = r.strip_prefix("edge:") else {
            return gone();
        };
        let Some(ed) = topo.edge(name).cloned() else {
            return gone();
        };
        ed
    };
    match kind {
        "line" => {
            if ed.curve != CurveType::Line || pids.len() != 2 {
                return Outcome::Fail(format!("Projected edge is not a straight line: {r}"));
            }
            let (a, b) = (frame.to_plane(ed.start), frame.to_plane(ed.end));
            if dist2(a, b) < 1e-9 {
                return Outcome::Fail(format!(
                    "Projected edge is perpendicular to this sketch plane: {r}"
                ));
            }
            // Keep each end with the stored point nearest it, so the line does not flip.
            let s1 = point_xy(g, &pids[0]).unwrap_or(a);
            let s2 = point_xy(g, &pids[1]).unwrap_or(b);
            let (q1, q2) = if dist2(s1, a) + dist2(s2, b) <= dist2(s1, b) + dist2(s2, a) {
                (a, b)
            } else {
                (b, a)
            };
            Outcome::Ok(vec![(pids[0].clone(), q1), (pids[1].clone(), q2)], None)
        }
        "center" => match &ed.circle {
            // A centre projects to a point whatever the circle's tilt.
            Some(c) if ed.curve == CurveType::Circle => {
                Outcome::Ok(vec![(pids[0].clone(), frame.to_plane(c.center))], None)
            }
            _ => not_circle(),
        },
        "circle" => match &ed.circle {
            Some(c)
                if ed.curve == CurveType::Circle
                    && parallel(c.axis, frame.n)
                    && pids.len() == 1 =>
            {
                Outcome::Ok(
                    vec![(pids[0].clone(), frame.to_plane(c.center))],
                    circle.map(|id| (id.to_string(), c.radius)),
                )
            }
            _ => not_circle(),
        },
        _ => match &ed.circle {
            Some(c)
                if ed.curve == CurveType::Circle
                    && parallel(c.axis, frame.n)
                    && pids.len() == 3 =>
            {
                let (cc, s, m, e) = (
                    frame.to_plane(c.center),
                    frame.to_plane(ed.start),
                    frame.to_plane(ed.mid),
                    frame.to_plane(ed.end),
                );
                if ed.closed || dist2(s, e) < 1e-9 {
                    return Outcome::Fail(format!(
                        "Projected edge is a full circle, not an arc: {r}"
                    ));
                }
                // Sketch arcs run counter-clockwise from start to end: keep the
                // order if that sweep passes the edge's middle, else swap.
                let ang = |p: [f64; 2]| (p[1] - cc[1]).atan2(p[0] - cc[0]);
                let tau = std::f64::consts::TAU;
                let sweep = |from: f64, to: f64| (to - from).rem_euclid(tau);
                let (a0, am, a1) = (ang(s), ang(m), ang(e));
                let (start, end) = if sweep(a0, am) < sweep(a0, a1) {
                    (s, e)
                } else {
                    (e, s)
                };
                Outcome::Ok(
                    vec![
                        (pids[0].clone(), cc),
                        (pids[1].clone(), start),
                        (pids[2].clone(), end),
                    ],
                    None,
                )
            }
            _ => not_circle(),
        },
    }
}

/// Where curve `r` (a model edge, a curve feature's curve, another sketch's
/// curve or an in-context edge) crosses the sketch plane, in plane
/// coordinates: the crossing nearest `near` (the point's stored place) when
/// it crosses more than once. A straight edge counts as its whole line, so a
/// short edge still pierces a plane beyond its end.
fn pierce(rg: &Regen, frame: &Frame, r: &str, near: [f64; 2]) -> Result<[f64; 2], String> {
    let pieces = rg
        .path_pieces(r)
        .map_err(|e| format!("Pierce reference is not a curve ({e}): {r}"))?;
    let h = |p: [f64; 3]| dot(sub(p, frame.origin), frame.n);
    let mut hits: Vec<[f64; 3]> = Vec::new();
    for shape in &pieces {
        let descs = shape.edges().unwrap_or_default();
        let samples = shape.edge_samples(1e-3).unwrap_or_default();
        for (i, d) in descs.iter().enumerate() {
            if d.curve == CurveType::Line {
                let dir = d.direction.unwrap_or_else(|| sub(d.end, d.start));
                let den = dot(dir, frame.n);
                if den.abs() > 1e-9 * dot(dir, dir).sqrt() {
                    hits.push(add(d.start, scale(dir, -h(d.start) / den)));
                }
                continue;
            }
            let Some(pts) = samples.get(i) else {
                continue;
            };
            for w in pts.windows(2) {
                let (ha, hb) = (h(w[0]), h(w[1]));
                if ha * hb > 0.0 || ha == hb {
                    continue;
                }
                let x = add(w[0], scale(sub(w[1], w[0]), ha / (ha - hb)));
                // A circle's crossing exactly, not its chord's.
                let x = d
                    .circle
                    .as_ref()
                    .and_then(|c| circle_plane_nearest(c, frame, x))
                    .unwrap_or(x);
                if !hits.iter().any(|q| dist3(*q, x) < 1e-7) {
                    hits.push(x);
                }
            }
        }
    }
    hits.into_iter()
        .map(|w| frame.to_plane(w))
        .min_by(|a, b| dist2(*a, near).total_cmp(&dist2(*b, near)))
        .ok_or_else(|| format!("Pierce curve does not cross this sketch plane: {r}"))
}

/// The point where circle `c` meets the sketch plane nearest `x`.
fn circle_plane_nearest(c: &gc_occt::CircleInfo, frame: &Frame, x: [f64; 3]) -> Option<[f64; 3]> {
    let a = scale(c.axis, 1.0 / dot(c.axis, c.axis).sqrt().max(1e-300));
    // Any two unit directions spanning the circle's plane.
    let seed = if a[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u = sketch::cross(a, seed);
    let u = scale(u, 1.0 / dot(u, u).sqrt());
    let v = sketch::cross(a, u);
    let (pa, pb) = (c.radius * dot(u, frame.n), c.radius * dot(v, frame.n));
    let rr = pa.hypot(pb);
    let hc = dot(sub(c.center, frame.origin), frame.n);
    if rr < 1e-12 || (hc / rr).abs() > 1.0 {
        return None;
    }
    let phi = pb.atan2(pa);
    let delta = (-hc / rr).acos();
    [phi + delta, phi - delta]
        .into_iter()
        .map(|t| {
            add(
                c.center,
                add(scale(u, c.radius * t.cos()), scale(v, c.radius * t.sin())),
            )
        })
        .min_by(|p, q| dist3(*p, x).total_cmp(&dist3(*q, x)))
}

// ---------------------------------------------------------------- Regen side

/// The sketch feature asked for the world origin projected onto its plane.
fn projected_origin(p: &Params<'_>) -> bool {
    matches!(p.feature.params.get("origin"), Some(ParamValue::Choice(c)) if c == "projected")
}

impl Regen {
    /// The frame a sketch feature uses: the plane's frame, with the world
    /// origin projected onto it when the feature asks (F4). Without the
    /// parameter a face keeps its centroid origin, so old documents do not move.
    pub(super) fn sketch_frame(&self, p: &Params<'_>) -> R<Frame> {
        let plane = p
            .refs("plane")
            .first()
            .cloned()
            .unwrap_or_else(|| "plane:top".into());
        let mut frame = self.plane_frame(&plane)?;
        if projected_origin(p) && matches!(parse_ref(&plane), Ref::Face(_) | Ref::Feature(_)) {
            frame.origin = scale(frame.n, dot(frame.origin, frame.n));
        }
        Ok(frame)
    }

    /// Evaluate a sketch feature: its frame, its projected references
    /// resolved against the bodies as they are here, then the solve.
    pub(super) fn evaluate_sketch(&self, p: &Params<'_>, vars: &Variables) -> R<EvaluatedSketch> {
        let frame = self.sketch_frame(p)?;
        let geometry = p.json("geometry");
        let projected = geometry.and_then(|g| project(self, &frame, g));
        let (geometry, info, warnings) = match projected {
            Some((g, info, w)) => (Some(g), Some(info), w),
            None => (geometry.cloned(), None, Vec::new()),
        };
        // SAVED-DOCUMENT BEHAVIOUR: only a sketch stamped `region_rule` 2 (new ones) has its
        // face's edges bound its regions; older ones keep the regions their extrudes name.
        let bounds = (super::rule_stamp(p.feature, "region_rule") >= 2)
            .then(|| self.face_bounds(p.refs("plane"), &frame))
            .flatten();
        let mut ev = sketch::evaluate(
            frame,
            geometry.as_ref(),
            p.json("construction"),
            vars,
            bounds,
        )?;
        ev.warnings.splice(0..0, warnings);
        ev.projections = info;
        Ok(ev)
    }

    /// The edges of the face a sketch lies on (`plane`), in its plane coordinates, as gc-sketch
    /// `regions_within` takes them: each edge one line, arc or circle, its id `~` and a hash of
    /// the edge's name, so a region keeps its id while the face keeps its edges. None on a
    /// plane, or when an edge is no line or circle (the sketch's own curves then bound its
    /// regions alone, as before).
    pub(super) fn face_bounds(&self, plane: &[String], frame: &Frame) -> Option<gc_sketch::Sketch> {
        let Ref::Face(name) = parse_ref(plane.first()?) else {
            return None;
        };
        let (bi, fi) = self.find_face(name)?;
        let body = &self.bodies[bi];
        let descs = body.shape.edges().ok()?;
        let names = edge_names(body);
        let mut s = gc_sketch::Sketch::default();
        let point = |s: &mut gc_sketch::Sketch, id: String, w: [f64; 3]| {
            let [x, y] = frame.to_plane(w);
            s.points.push(gc_sketch::Point {
                id: id.clone(),
                x,
                y,
                fixed: true,
            });
            id
        };
        for i in body.shape.edges_of_face(fi).ok()? {
            let d = descs.get(i as usize)?;
            if d.degenerated {
                continue;
            }
            let id = format!("~{:08x}", fnv1a(names.get(i as usize)?));
            match (d.curve, &d.circle) {
                (CurveType::Line, _) => {
                    let p1 = point(&mut s, format!("{id}a"), d.start);
                    let p2 = point(&mut s, format!("{id}b"), d.end);
                    s.entities.push(gc_sketch::Entity::Line { id, p1, p2 });
                }
                (CurveType::Circle, Some(c)) if parallel(c.axis, frame.n) => {
                    let center = point(&mut s, format!("{id}c"), c.center);
                    if d.closed {
                        s.entities.push(gc_sketch::Entity::Circle {
                            id,
                            center,
                            r: c.radius,
                        });
                        continue;
                    }
                    // Sketch arcs run counter-clockwise from start to end: keep the edge's order
                    // if that sweep passes its middle, else swap (as `resolve` does).
                    let cc = frame.to_plane(c.center);
                    let ang = |w: [f64; 3]| {
                        let q = frame.to_plane(w);
                        (q[1] - cc[1]).atan2(q[0] - cc[0])
                    };
                    let sweep = |from: f64, to: f64| (to - from).rem_euclid(std::f64::consts::TAU);
                    let (a0, am, a1) = (ang(d.start), ang(d.mid), ang(d.end));
                    let (from, to) = if sweep(a0, am) < sweep(a0, a1) {
                        (d.start, d.end)
                    } else {
                        (d.end, d.start)
                    };
                    let start = point(&mut s, format!("{id}s"), from);
                    let end = point(&mut s, format!("{id}e"), to);
                    s.entities.push(gc_sketch::Entity::Arc {
                        id,
                        center,
                        start,
                        end,
                    });
                }
                _ => return None,
            }
        }
        (!s.entities.is_empty()).then_some(s)
    }

    /// Drill into the material: against the normal unless the material is on
    /// the normal's side (e.g. a sketch under the part).
    fn drill_direction(&self, at: [f64; 3], n: [f64; 3]) -> [f64; 3] {
        let inside = |q: [f64; 3]| {
            self.bodies
                .iter()
                .any(|b| match b.shape.bounding_box_fast() {
                    Ok(Some(bb)) => (0..3).all(|i| q[i] > bb.min[i] && q[i] < bb.max[i]),
                    _ => false,
                })
        };
        // Material decides (R5F-09): a hole on a bracket's outer face drills into the plate even
        // where the part's bounding box lies on both sides. Boxes are the fallback when it can't tell.
        if let (Some(fwd), Some(back)) = (
            self.material_beyond(at, n),
            self.material_beyond(at, scale(n, -1.0)),
        ) {
            if fwd > 2.0 * back + 1e-6 {
                return n;
            }
            if back > 2.0 * fwd + 1e-6 {
                return scale(n, -1.0);
            }
        }
        // Offset construction planes may sit > 1 mm away from the solid: check
        // along the full axis in both directions before falling back to -n.
        let reach = self.through_length();
        let fwd_hit = self.material_runs(at, n, reach, None).first().map(|r| r.1);
        let back_hit = self
            .material_runs(at, scale(n, -1.0), reach, None)
            .first()
            .map(|r| r.1);
        match (fwd_hit, back_hit) {
            (Some(_), None) => return n,
            (None, Some(_)) => return scale(n, -1.0),
            (Some(f), Some(b)) if (f - b).abs() > 1e-6 => {
                return if f < b { n } else { scale(n, -1.0) };
            }
            _ => {}
        }
        let probe = 0.01;
        if !inside(add(at, scale(n, -probe))) && inside(add(at, scale(n, probe))) {
            n
        } else {
            scale(n, -1.0)
        }
    }

    /// Hole points of a whole sketch, in a stable order: lone points, then
    /// centres of (non-construction) circles and arcs; failing both, the ends
    /// of its construction lines.
    fn sketch_hole_points(sk: &EvaluatedSketch) -> Vec<String> {
        use gc_sketch::Entity;
        let construction: BTreeSet<&str> = sk.construction.iter().map(String::as_str).collect();
        let mut used: BTreeSet<&str> = BTreeSet::new();
        let mut centres = Vec::new();
        let mut ends = Vec::new();
        for e in &sk.sketch.entities {
            let is_cons = construction.contains(e.id());
            match e {
                Entity::Line { p1, p2, .. } => {
                    used.extend([p1.as_str(), p2.as_str()]);
                    if is_cons {
                        ends.extend([p1.clone(), p2.clone()]);
                    }
                }
                Entity::Circle { center, .. } => {
                    used.insert(center);
                    if !is_cons {
                        centres.push(center.clone());
                    }
                }
                Entity::Arc {
                    center, start, end, ..
                } => {
                    used.extend([center.as_str(), start.as_str(), end.as_str()]);
                    if !is_cons {
                        centres.push(center.clone());
                    }
                }
                Entity::Ellipse {
                    center,
                    major,
                    minor,
                    ..
                } => {
                    used.extend([center.as_str(), major.as_str()]);
                    used.extend(minor.as_deref());
                }
                Entity::EllipticalArc {
                    center,
                    major,
                    start,
                    end,
                    ..
                } => {
                    used.extend([
                        center.as_str(),
                        major.as_str(),
                        start.as_str(),
                        end.as_str(),
                    ]);
                }
                Entity::Spline { points, .. } => used.extend(points.iter().map(String::as_str)),
            }
        }
        let mut out: Vec<String> = sk
            .sketch
            .points
            .iter()
            .filter(|p| !used.contains(p.id.as_str()))
            .map(|p| p.id.clone())
            .collect();
        out.extend(centres);
        if out.is_empty() {
            out = ends;
        }
        let mut seen = BTreeSet::new();
        out.retain(|id| seen.insert(id.clone()));
        out
    }

    /// Where each hole of a Hole feature goes. `spoint:` refs behave as they
    /// always have; `feature:<sketch>` takes the sketch's hole points;
    /// `edge:` a circular edge's centre and axis; `vertex:` drills along the
    /// largest flat face there.
    pub(super) fn hole_locations(&self, refs: &[String]) -> R<Vec<HoleLocation>> {
        let mut out: Vec<HoleLocation> = Vec::new();
        let near = |out: &[HoleLocation], at: [f64; 3]| out.iter().any(|l| dist3(l.at, at) < 1e-6);
        for r in refs {
            match parse_ref(r) {
                Ref::SketchPoint { sketch, point } => {
                    let sk = self.sketches.get(sketch).ok_or("sketch not found")?;
                    let at = sk.frame.to_world(
                        sk.point(point)
                            .ok_or_else(|| format!("point `{point}` no longer exists"))?,
                    );
                    out.push(HoleLocation {
                        at,
                        down: self.drill_direction(at, sk.frame.n),
                        label: point.to_string(),
                    });
                }
                Ref::Feature(id) => {
                    let name = self.feature_names.get(id).map(String::as_str).unwrap_or(id);
                    let sk = self
                        .sketches
                        .get(id)
                        .ok_or_else(|| format!("`{name}` is not a sketch (or is suppressed)"))?;
                    let pids = Self::sketch_hole_points(sk);
                    if pids.is_empty() {
                        return Err(format!(
                            "{name} has no points for holes: add points, circles or a construction rectangle"
                        ));
                    }
                    for pid in pids {
                        let Some(xy) = sk.point(&pid) else { continue };
                        let at = sk.frame.to_world(xy);
                        if near(&out, at) {
                            continue;
                        }
                        let label = if out.iter().any(|l| l.label == pid) {
                            format!("{id}.{pid}")
                        } else {
                            pid
                        };
                        out.push(HoleLocation {
                            at,
                            down: self.drill_direction(at, sk.frame.n),
                            label,
                        });
                    }
                }
                Ref::Edge(e) => {
                    let (bi, ei) = self
                        .find_edge(e)
                        .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                    let d = occ(self.bodies[bi].shape.edges())?;
                    let c = d[ei as usize]
                        .circle
                        .as_ref()
                        .ok_or("a hole on an edge needs a circular edge")?;
                    if near(&out, c.center) {
                        continue;
                    }
                    out.push(HoleLocation {
                        at: c.center,
                        down: self.drill_direction(c.center, norm(c.axis)),
                        label: format!("e{}", out.len() + 1),
                    });
                }
                Ref::Vertex(v) => {
                    let name = v.strip_prefix("vertex:").unwrap_or(v);
                    let (b, vx) = self
                        .bodies
                        .iter()
                        .find_map(|b| {
                            vertex_names(b)
                                .into_iter()
                                .find(|x| x.name == name)
                                .map(|x| (b, x))
                        })
                        .ok_or_else(|| format!("vertex `{name}` no longer exists"))?;
                    let descs = occ(b.shape.faces())?;
                    // Vertex names carry face names cut at '#' (the web's rule), so compare that way.
                    let base = |f: &str| f.split('#').next().unwrap_or(f).to_string();
                    let wanted: BTreeSet<String> = vx.faces.iter().map(|f| base(f)).collect();
                    let n = b
                        .faces
                        .iter()
                        .zip(&descs)
                        .filter(|(fname, d)| {
                            wanted.contains(&base(fname))
                                && matches!(d.surface, gc_occt::SurfaceType::Plane)
                                && d.normal.is_some()
                        })
                        .max_by(|a, b| a.1.area.total_cmp(&b.1.area))
                        .and_then(|(_, d)| d.normal)
                        .ok_or("a hole on a vertex needs a flat face there")?;
                    if near(&out, vx.point) {
                        continue;
                    }
                    out.push(HoleLocation {
                        at: vx.point,
                        down: self.drill_direction(vx.point, norm(n)),
                        label: format!("v{}", out.len() + 1),
                    });
                }
                Ref::Context(c) => {
                    // A circle captured from another part in context (R6).
                    let (at, axis) = self.context_hole(c)?;
                    if near(&out, at) {
                        continue;
                    }
                    out.push(HoleLocation {
                        at,
                        down: self.drill_direction(at, norm(axis)),
                        label: format!("c{}", out.len() + 1),
                    });
                }
                _ => return Err(
                    "hole locations must be sketch points, a sketch, a circular edge or a vertex"
                        .into(),
                ),
            }
        }
        Ok(out)
    }
}
