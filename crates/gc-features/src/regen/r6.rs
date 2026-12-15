//! Round 6 modelling: the state and dispatch shared by curve features
//! (3D sketch, helix and spiral, composite curve, pipe), frames, Split part,
//! Derived and in-context references, plus face aliases from merged faces.
//!
//! Curves are named `curve:<feature>:<entity>`; `curve:<feature>` is every
//! curve of the feature chained into one path.

use super::{dot, norm, occ, scale, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use crate::sketch::EvaluatedSketch;
use gc_core::{Document, Feature, PartStudio};
use gc_occt::{Curve3, Shape};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

/// Feature kinds this module builds.
pub(super) fn handles(kind: &str) -> bool {
    matches!(
        kind,
        "derived" | "split" | "sketch3d" | "helix" | "composite_curve" | "pipe" | "frame"
    )
}

/// One named curve of a curve feature.
#[derive(Clone)]
pub(super) struct NamedCurve {
    pub name: String,
    /// An edge, or a wire for a whole path (composite curve).
    pub shape: Shape,
}

/// A frame member: what the cut list says about one body.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Member {
    pub feature: String,
    /// Profile key (`2020`, `square_tube`…) and its label.
    pub profile: String,
    pub label: String,
    /// Cut length along the member (mm), end to end after trims.
    pub length: f64,
    /// Cut angle at each end, in degrees from square (0 = a square cut).
    pub angles: [f64; 2],
    // R7-C (weldments): additive fields, skipped when empty so R6 output reads the same.
    /// `member`, or a weldment plate: `end_cap`, `gusset`.
    #[serde(skip_serializing_if = "no_kind")]
    pub kind: &'static str,
    /// Standard size, e.g. `SHS 40 × 40 × 3`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub designation: String,
    /// The path reference the member follows and its index in the frame.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub segment: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
    /// Ends of the segment (world mm).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ends: Option<[[f64; 3]; 2]>,
    /// Features that trimmed, extended or coped the member after its frame.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub trimmed_by: Vec<String>,
}

fn no_kind(k: &&str) -> bool {
    k.is_empty()
}

#[derive(Default, Clone)]
pub(super) struct State {
    pub curves: BTreeMap<String, Vec<NamedCurve>>,
    /// Helix features (not spirals): a sweep along one turns the profile about the axis.
    pub helices: std::collections::BTreeSet<String>,
    /// Resolved points of 3D sketches: feature → point id → world mm.
    pub points3: BTreeMap<String, BTreeMap<String, [f64; 3]>>,
    /// Face names that merged into another face (F15): old → current.
    pub aliases: HashMap<String, String>,
    /// Frame members by body id.
    pub members: BTreeMap<String, Member>,
    /// In-context snapshots (`collections.contexts`).
    pub contexts: BTreeMap<String, Value>,
    /// The document and tab being regenerated, for Derived (same document).
    pub doc: Option<Rc<Document>>,
    pub tab: String,
    pub configuration: Option<String>,
    /// Weldment geometry and library (R7-C, regen/weld).
    pub weld: super::weld::State,
}

impl State {
    pub(super) fn new(
        doc: &Document,
        tab: &str,
        ps: &PartStudio,
        configuration: Option<&str>,
    ) -> State {
        let derived = ps
            .features
            .values()
            .any(|f| f.kind == "derived" && !f.suppressed);
        State {
            contexts: ps
                .collections
                .get("contexts")
                .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                .unwrap_or_default(),
            doc: derived.then(|| Rc::new(doc.clone())),
            tab: tab.to_string(),
            configuration: configuration.map(str::to_string),
            weld: super::weld::State::new(ps),
            ..State::default()
        }
    }
}

fn arr3(v: &Value) -> Option<[f64; 3]> {
    let a = v.as_array()?;
    Some([
        a.first()?.as_f64()?,
        a.get(1)?.as_f64()?,
        a.get(2)?.as_f64()?,
    ])
}

pub(super) fn json3(v: &Value, key: &str) -> Option<[f64; 3]> {
    arr3(v.get(key)?)
}

fn length(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}

impl Regen {
    pub(super) fn r6_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "sketch3d" => self.sketch3d(f, p),
            "helix" => self.helix(f, p),
            "composite_curve" => self.composite_curve(f, p),
            "pipe" => self.pipe_feature(f, p),
            "frame" => self.frame(f, p),
            "split" => self.split_part(f, p),
            "derived" => self.derived(f, p),
            other => Err(format!("unknown feature type `{other}`")),
        }
    }

    // ------------------------------------------------------------ points

    /// A point in the world for a point reference: sketch points, model
    /// vertices, the centre of a circular edge, a 3D sketch point, an
    /// in-context point or circle, and the ends of curve features
    /// (`curve:<f>:<entity>:start|end`).
    pub(super) fn world_point(&self, r: &str) -> R<[f64; 3]> {
        match parse_ref(r) {
            Ref::SketchPoint { sketch, point } => {
                if let Some(pts) = self.r6.points3.get(sketch) {
                    return pts
                        .get(point)
                        .copied()
                        .ok_or_else(|| format!("point `{point}` no longer exists"));
                }
                let sk = self.sketches.get(sketch).ok_or("sketch not found")?;
                Ok(sk.frame.to_world(
                    sk.point(point)
                        .ok_or_else(|| format!("point `{point}` no longer exists"))?,
                ))
            }
            Ref::Vertex(v) => {
                let name = v.strip_prefix("vertex:").unwrap_or(v);
                self.bodies
                    .iter()
                    .flat_map(super::vertices::vertex_names)
                    .find(|n| n.name == name)
                    .map(|n| n.point)
                    .ok_or_else(|| format!("vertex `{name}` no longer exists"))
            }
            Ref::Edge(e) => {
                let (bi, ei) = self
                    .find_edge(e)
                    .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                let d = occ(self.bodies[bi].shape.edges())?;
                let ed = &d[ei as usize];
                match &ed.circle {
                    Some(c) => Ok(c.center),
                    None if ed.closed => Err("pick a vertex or a circular edge".into()),
                    None => Ok(ed.mid),
                }
            }
            Ref::Context(c) => self.context_point(c),
            Ref::Curve(rest) => {
                let (body, end) = rest
                    .rsplit_once(':')
                    .ok_or("pick the start or end of a curve")?;
                let edges = self.curve_shapes(&format!("curve:{body}"))?;
                let shape = edges.first().ok_or("the curve is empty")?;
                let d = occ(shape.edges())?;
                match end {
                    "start" => d
                        .first()
                        .map(|e| e.start)
                        .ok_or_else(|| "the curve is empty".into()),
                    "end" => d
                        .last()
                        .map(|e| e.end)
                        .ok_or_else(|| "the curve is empty".into()),
                    _ => Err(format!("`{r}` is not a point")),
                }
            }
            _ => Err(format!("`{r}` is not a point")),
        }
    }

    // ------------------------------------------------------------ curves

    /// The shapes a curve reference names (edges or one wire).
    pub(super) fn curve_shapes(&self, r: &str) -> R<Vec<Shape>> {
        let Ref::Curve(rest) = parse_ref(r) else {
            return Err(format!("`{r}` is not a curve"));
        };
        let (fid, entity) = match rest.split_once(':') {
            Some((f, e)) => (f, Some(e)),
            None => (rest, None),
        };
        let set = self.r6.curves.get(fid).ok_or_else(|| {
            format!(
                "{} has no curves here (is it suppressed or after this feature?)",
                self.feature_names
                    .get(fid)
                    .map(String::as_str)
                    .unwrap_or("the curve feature")
            )
        })?;
        match entity {
            None => Ok(set.iter().map(|c| c.shape.clone()).collect()),
            Some(e) => set
                .iter()
                .find(|c| c.name == e)
                .map(|c| vec![c.shape.clone()])
                .ok_or_else(|| format!("curve `{e}` no longer exists")),
        }
    }

    /// A 2D sketch curve as an exact 3D curve (splines and ellipses through
    /// samples of the solved curve).
    fn sketch_curve3(sk: &EvaluatedSketch, entity: &str) -> R<Curve3> {
        let e = sk
            .sketch
            .entities
            .iter()
            .find(|e| e.id() == entity)
            .ok_or("curve not found")?;
        let pt = |id: &str| -> R<[f64; 2]> { sk.point(id).ok_or_else(|| "point not found".into()) };
        let w = |p: [f64; 2]| sk.frame.to_world(p);
        Ok(match e {
            gc_sketch::Entity::Line { p1, p2, .. } => Curve3::Line(w(pt(p1)?), w(pt(p2)?)),
            gc_sketch::Entity::Arc {
                center, start, end, ..
            } => {
                let (c, a, b) = (pt(center)?, pt(start)?, pt(end)?);
                let r = (a[0] - c[0]).hypot(a[1] - c[1]);
                let a0 = (a[1] - c[1]).atan2(a[0] - c[0]);
                let mut a1 = (b[1] - c[1]).atan2(b[0] - c[0]);
                while a1 <= a0 {
                    a1 += std::f64::consts::TAU;
                }
                let am = (a0 + a1) / 2.0;
                Curve3::Arc3(w(a), w([c[0] + r * am.cos(), c[1] + r * am.sin()]), w(b))
            }
            gc_sketch::Entity::Circle { center, r, .. } => Curve3::Circle {
                center: w(pt(center)?),
                normal: sk.frame.n,
                radius: *r,
            },
            gc_sketch::Entity::Spline {
                points,
                degree,
                interpolate,
                ..
            } => {
                let ps = points.iter().map(|p| pt(p)).collect::<R<Vec<_>>>()?;
                let bs = gc_sketch::curve::spline_curve(&ps, *degree, *interpolate)
                    .ok_or("a spline needs at least two points")?;
                let n = (bs.breaks().len() * 8).max(16);
                Curve3::Spline {
                    points: (0..=n).map(|k| w(bs.point(k as f64 / n as f64))).collect(),
                    closed: false,
                }
            }
            gc_sketch::Entity::Ellipse {
                center,
                major,
                ratio,
                ..
            } => {
                let (c, m) = (pt(center)?, pt(major)?);
                let a = [m[0] - c[0], m[1] - c[1]];
                Curve3::Spline {
                    points: (0..48)
                        .map(|k| {
                            w(gc_sketch::curve::ellipse_point(
                                c,
                                a,
                                *ratio,
                                std::f64::consts::TAU * k as f64 / 48.0,
                            ))
                        })
                        .collect(),
                    closed: true,
                }
            }
            gc_sketch::Entity::EllipticalArc {
                center,
                major,
                ratio,
                start,
                end,
                ..
            } => {
                let (c, m) = (pt(center)?, pt(major)?);
                let a = [m[0] - c[0], m[1] - c[1]];
                let t0 = gc_sketch::curve::ellipse_param(c, a, *ratio, pt(start)?);
                let mut t1 = gc_sketch::curve::ellipse_param(c, a, *ratio, pt(end)?);
                while t1 <= t0 {
                    t1 += std::f64::consts::TAU;
                }
                Curve3::Spline {
                    points: (0..=32)
                        .map(|k| {
                            w(gc_sketch::curve::ellipse_point(
                                c,
                                a,
                                *ratio,
                                t0 + (t1 - t0) * k as f64 / 32.0,
                            ))
                        })
                        .collect(),
                    closed: false,
                }
            }
        })
    }

    /// Edge shapes for one path reference.
    pub(super) fn path_pieces(&self, r: &str) -> R<Vec<Shape>> {
        match parse_ref(r) {
            Ref::Curve(_) => self.curve_shapes(r),
            Ref::SketchLine { sketch, entity } => {
                let sk = self.sketches.get(sketch).ok_or("sketch not found")?;
                Ok(vec![occ(Shape::curves(&[Self::sketch_curve3(
                    sk, entity,
                )?]))?])
            }
            Ref::Edge(e) => {
                let (bi, ei) = self
                    .find_edge(e)
                    .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                Ok(vec![occ(self.bodies[bi].shape.edge(ei))?])
            }
            Ref::Context(c) => Ok(vec![occ(Shape::curves(&[self.context_curve(c)?]))?]),
            _ => Err(format!("`{r}` is not a curve")),
        }
    }

    /// True when the path is helices only: their Frenet frame is a screw motion about the
    /// axis, so a profile anywhere around the axis keeps its shape (the corrected frame
    /// drifts for a profile away from the helix start: book 3D-33 lost its blade).
    pub(super) fn helix_path(&self, refs: &[String]) -> bool {
        !refs.is_empty()
            && refs.iter().all(|r| match parse_ref(r) {
                Ref::Curve(rest) => self
                    .r6
                    .helices
                    .contains(rest.split_once(':').map_or(rest, |(f, _)| f)),
                _ => false,
            })
    }

    /// An exact path wire from curve features, sketch curves, model edges and
    /// in-context edges, joined end to end in any order.
    pub(super) fn exact_path(&self, refs: &[String]) -> R<Shape> {
        let mut pieces = Vec::new();
        for r in refs {
            pieces.extend(self.path_pieces(r)?);
        }
        occ(Shape::chain(&pieces))
    }

    /// Record a curve feature's curves.
    pub(super) fn put_curves(&mut self, fid: &str, curves: Vec<NamedCurve>) {
        self.r6.curves.insert(fid.to_string(), curves);
    }

    // ------------------------------------------------------------ aliases

    /// A face name after merges (F15): the name itself, or what it merged into.
    pub(super) fn face_alias(&self, name: &str) -> Option<&str> {
        let mut cur = self.r6.aliases.get(name)?;
        // Merges can chain (a merged face merged again); bounded by the map's size.
        for _ in 0..self.r6.aliases.len() {
            match self.r6.aliases.get(cur) {
                Some(next) if next != cur => cur = next,
                _ => break,
            }
        }
        Some(cur.as_str())
    }

    /// An edge name with each face component replaced by its alias: the readings to try.
    /// A trailing `#k` is either the edge's own (two edges between the same faces) or the
    /// last face's (two faces of one name, `ex.start#2`), so both are read; the first `#`
    /// alone missed a fillet on an edge of a face that merged away (book 3D-49).
    pub(super) fn edge_aliases(&self, name: &str) -> Vec<String> {
        let mut readings = vec![(name, None)];
        if let Some((f, s)) = name.rsplit_once('#') {
            if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) {
                readings.push((f, Some(s)));
            }
        }
        let mut out = Vec::new();
        for (faces, suffix) in readings {
            let mut changed = false;
            let mut parts: Vec<String> = faces
                .split('|')
                .map(|f| match self.face_alias(f) {
                    Some(a) => {
                        changed = true;
                        a.to_string()
                    }
                    None => f.to_string(),
                })
                .collect();
            if !changed {
                continue;
            }
            parts.sort();
            parts.dedup();
            let mut s = parts.join("|");
            if let Some(x) = suffix {
                s.push('#');
                s.push_str(x);
            }
            out.push(s);
        }
        out
    }
}

/// Unit vector, or an error naming what had no direction.
pub(super) fn unit(v: [f64; 3], what: &str) -> R<[f64; 3]> {
    let l = length(v);
    if l < 1e-12 {
        return Err(format!("{what} has no direction"));
    }
    Ok(scale(v, 1.0 / l))
}

/// A direction perpendicular to `n`.
pub(super) fn perpendicular(n: [f64; 3]) -> [f64; 3] {
    let r = if n[2].abs() < 0.9 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    norm(super::cross(n, r))
}

/// Display data for curves, frame members and aliases (to_json, additive).
pub(super) fn json_extras(rg: &Regen) -> (Vec<Value>, Value, Value) {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let f32b = |v: &[f32]| b64.encode(v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>());
    let mut curves = Vec::new();
    for (fid, set) in &rg.r6.curves {
        for c in set {
            let samples = c.shape.edge_samples(0.02).unwrap_or_default();
            let mut pts: Vec<f32> = Vec::new();
            for (i, s) in samples.iter().enumerate() {
                // Consecutive edges of a wire share an end; drop the repeat.
                let skip = usize::from(i > 0 && !pts.is_empty());
                for p in s.iter().skip(skip) {
                    pts.extend(p.iter().map(|&x| x as f32));
                }
            }
            if pts.len() >= 6 {
                curves.push(serde_json::json!({
                    "ref": format!("curve:{fid}:{}", c.name),
                    "feature": fid,
                    "points": f32b(&pts),
                }));
            }
        }
    }
    let points: serde_json::Map<String, Value> = rg
        .r6
        .points3
        .iter()
        .map(|(k, v)| (k.clone(), serde_json::json!(v)))
        .collect();
    (
        curves,
        serde_json::to_value(&rg.r6.members).unwrap_or(Value::Null),
        serde_json::json!({ "points3": points, "aliases": rg.r6.aliases }),
    )
}
