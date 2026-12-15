//! Building feature trees as document ops: sketches (points and lines, with
//! the region ids the solver will assign), planes, extrudes.

use crate::geom::{self, P2};
use gc_core::{order, Feature, Op, ParamValue};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// A sketch under construction. Entity ids are `l1…` and `c1…`, points `p1…`.
#[derive(Default)]
pub struct Sk {
    points: Vec<Value>,
    entities: Vec<Value>,
    lines: usize,
    circles: usize,
}

impl Sk {
    pub fn new() -> Self {
        Self::default()
    }
    fn point(&mut self, p: P2) -> String {
        let id = format!("p{}", self.points.len() + 1);
        self.points
            .push(json!({ "id": id, "x": geom::r3(p[0]), "y": geom::r3(p[1]) }));
        id
    }
    pub fn polygon(&mut self, pts: &[P2]) {
        let ids: Vec<String> = pts.iter().map(|p| self.point(*p)).collect();
        for i in 0..ids.len() {
            self.lines += 1;
            self.entities.push(json!({ "type": "line", "id": format!("l{}", self.lines), "p1": ids[i], "p2": ids[(i + 1) % ids.len()] }));
        }
    }
    pub fn circle(&mut self, c: P2, r: f64) {
        let id = self.point(c);
        self.circles += 1;
        self.entities.push(json!({ "type": "circle", "id": format!("c{}", self.circles), "center": id, "r": geom::r3(r) }));
    }
    pub fn json(&self) -> Value {
        json!({ "points": self.points, "entities": self.entities, "constraints": [] })
    }
    pub fn regions(&self) -> Vec<gc_sketch::regions::Region> {
        let sk: gc_sketch::Sketch = serde_json::from_value(self.json()).expect("sketch json");
        gc_sketch::regions::regions(&sk, &[])
    }
}

/// The region of `sk` that has no holes and whose inside point is in `poly`.
pub fn solid_region_in(sk: &Sk, poly: &[P2]) -> Option<String> {
    sk.regions()
        .into_iter()
        .find(|r| r.holes.is_empty() && geom::contains(poly, r.inside))
        .map(|r| r.id)
}

/// The region of `sk` that is a disc or polygon of `c`/`r` with no holes (a circle's region).
pub fn circle_region(sk: &Sk, c: P2, r: f64) -> Option<String> {
    sk.regions()
        .into_iter()
        .find(|x| {
            x.holes.is_empty()
                && geom::dist(x.inside, c) < r + 1e-6
                && x.area < std::f64::consts::PI * r * r * 1.01 + 1.0
        })
        .map(|r| r.id)
}

/// The region with a hole in it: the ring between two nested loops.
pub fn ring_region(sk: &Sk) -> Option<String> {
    sk.regions()
        .into_iter()
        .find(|r| !r.holes.is_empty())
        .map(|r| r.id)
}

pub fn mm(v: f64) -> String {
    format!("{} mm", geom::r3(v))
}

/// An ordered list of features being added to one tab.
pub struct Tree {
    pub features: Vec<Feature>,
    last: Option<String>,
}

impl Tree {
    pub fn new(after: Option<String>) -> Self {
        Tree {
            features: Vec::new(),
            last: after,
        }
    }

    pub fn add(
        &mut self,
        id: &str,
        name: &str,
        kind: &str,
        params: Vec<(&str, ParamValue)>,
    ) -> String {
        let key = order::key_between(self.last.as_deref(), None);
        self.last = Some(key.clone());
        self.features.push(Feature {
            id: id.to_string(),
            name: name.to_string(),
            order: key,
            kind: kind.to_string(),
            params: params
                .into_iter()
                .map(|(k, v)| (k.to_string(), v))
                .collect::<BTreeMap<_, _>>(),
            suppressed: false,
        });
        id.to_string()
    }

    /// A plane parallel to the top plane at `z`.
    pub fn plane_z(&mut self, id: &str, name: &str, z: f64) -> String {
        self.add(
            id,
            name,
            "plane",
            vec![
                ("method", ParamValue::Choice("offset".into())),
                ("reference", ParamValue::Refs(vec!["plane:top".into()])),
                ("offset", ParamValue::Expr(mm(z))),
                ("angle", ParamValue::Expr("0 deg".into())),
            ],
        )
    }

    /// A plane parallel to the front plane (the XZ plane, normal -y) at world `y`.
    pub fn plane_y(&mut self, id: &str, name: &str, y: f64) -> String {
        self.plane_from("plane:front", id, name, -y)
    }

    /// A plane parallel to the right plane (the YZ plane, normal +x) at world `x`.
    pub fn plane_x(&mut self, id: &str, name: &str, x: f64) -> String {
        self.plane_from("plane:right", id, name, x)
    }

    fn plane_from(&mut self, base: &str, id: &str, name: &str, offset: f64) -> String {
        self.add(
            id,
            name,
            "plane",
            vec![
                ("method", ParamValue::Choice("offset".into())),
                ("reference", ParamValue::Refs(vec![base.into()])),
                ("offset", ParamValue::Expr(mm(offset))),
                ("angle", ParamValue::Expr("0 deg".into())),
            ],
        )
    }

    pub fn sketch(&mut self, id: &str, name: &str, plane: &str, sk: &Sk) -> String {
        self.add(
            id,
            name,
            "sketch",
            vec![
                ("plane", ParamValue::Refs(vec![format!("feature:{plane}")])),
                ("geometry", ParamValue::Json(sk.json())),
                ("construction", ParamValue::Json(json!([]))),
            ],
        )
    }

    // The arguments are the extrude's own parameters; a struct would only rename them.
    #[allow(clippy::too_many_arguments)]
    /// An extrude of `regions` of sketch `sketch`. `op` is new, add or remove; `scope` the body ids the boolean applies to.
    pub fn extrude(
        &mut self,
        id: &str,
        name: &str,
        sketch: &str,
        regions: &[String],
        op: &str,
        depth: f64,
        scope: &[&str],
    ) -> String {
        self.add(
            id,
            name,
            "extrude",
            vec![
                (
                    "profiles",
                    ParamValue::Refs(
                        regions
                            .iter()
                            .map(|r| format!("region:{sketch}:{r}"))
                            .collect(),
                    ),
                ),
                ("operation", ParamValue::Choice(op.into())),
                ("end", ParamValue::Choice("blind".into())),
                ("depth", ParamValue::Expr(mm(depth))),
                ("flip", ParamValue::Bool(false)),
                ("draft", ParamValue::Expr("0 deg".into())),
                (
                    "merge_scope",
                    ParamValue::Refs(scope.iter().map(|b| format!("body:{b}")).collect()),
                ),
            ],
        )
    }

    #[allow(clippy::too_many_arguments)]
    /// Like [`extrude`], symmetric about the sketch plane (`depth` is the total).
    pub fn extrude_symmetric(
        &mut self,
        id: &str,
        name: &str,
        sketch: &str,
        regions: &[String],
        op: &str,
        depth: f64,
        scope: &[&str],
    ) -> String {
        let fid = self.extrude(id, name, sketch, regions, op, depth, scope);
        if let Some(f) = self.features.last_mut() {
            f.params
                .insert("end".into(), ParamValue::Choice("symmetric".into()));
        }
        fid
    }

    pub fn last_order(&self) -> Option<String> {
        self.last.clone()
    }

    pub fn into_ops(self, tab: &str) -> Vec<Op> {
        self.features
            .into_iter()
            .map(|feature| Op::AddFeature {
                tab: tab.to_string(),
                feature,
            })
            .collect()
    }
}
