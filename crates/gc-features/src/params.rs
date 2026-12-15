//! Typed access to feature parameters with catalogue defaults and unit-aware
//! expression evaluation.

use gc_core::expr::{self, ExprError};
use gc_core::features::{FeatureDef, ParamKind};
use gc_core::units::{Dim, Quantity};
use gc_core::{Feature, ParamValue};
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq)]
pub enum ParamError {
    #[error("{label}: {source}")]
    Expr { label: String, source: ExprError },
    #[error("{label}: expected a {expected}, got {got}")]
    Dim {
        label: String,
        expected: &'static str,
        got: String,
    },
    #[error("{0}: missing selection")]
    MissingRefs(String),
    #[error("{0}: invalid value")]
    Invalid(String),
}

/// Evaluated document variables (name → quantity). Errors are kept per name.
#[derive(Clone)]
pub struct Variables {
    pub values: BTreeMap<String, Quantity>,
    pub errors: BTreeMap<String, String>,
}

impl Variables {
    pub fn evaluate(defs: &BTreeMap<String, String>) -> Self {
        Self::evaluate_scoped(&BTreeMap::new(), defs)
    }

    /// A Component's variables (`local`) inside the document's
    /// (`document`): local names shadow document names.
    pub fn evaluate_scoped(
        document: &BTreeMap<String, String>,
        local: &BTreeMap<String, String>,
    ) -> Self {
        let mut values = BTreeMap::new();
        let mut errors = BTreeMap::new();
        for (k, v) in expr::eval_scoped_variables(document, local) {
            match v {
                Ok(q) => {
                    values.insert(k, q);
                }
                Err(e) => {
                    errors.insert(k, e.to_string());
                }
            }
        }
        Self { values, errors }
    }

    /// Evaluate an expression in the variable scope.
    pub fn eval(&self, text: &str) -> Result<Quantity, ExprError> {
        expr::parse(text).and_then(|e| expr::eval(&e, &self.values))
    }
}

/// A feature's parameters with catalogue defaults filled in.
pub struct Params<'a> {
    pub feature: &'a Feature,
    pub def: &'a FeatureDef,
    pub vars: &'a Variables,
}

impl<'a> Params<'a> {
    fn raw(&self, key: &str) -> Option<&ParamValue> {
        self.feature.params.get(key).or_else(|| {
            self.def
                .params
                .iter()
                .find(|p| p.key == key)
                .map(|p| &p.default)
        })
    }
    fn label(&self, key: &str) -> String {
        self.def
            .params
            .iter()
            .find(|p| p.key == key)
            .map(|p| p.label.to_string())
            .unwrap_or_else(|| key.to_string())
    }

    fn quantity(&self, key: &str) -> Result<Option<Quantity>, ParamError> {
        match self.raw(key) {
            Some(ParamValue::Expr(t)) if t.trim() == "auto" || t.trim().is_empty() => Ok(None),
            Some(ParamValue::Expr(t)) => {
                self.vars
                    .eval(t)
                    .map(Some)
                    .map_err(|source| ParamError::Expr {
                        label: self.label(key),
                        source,
                    })
            }
            _ => Ok(None),
        }
    }

    /// Length in millimetres. Bare numbers are millimetres. `None` = "auto".
    pub fn length_opt(&self, key: &str) -> Result<Option<f64>, ParamError> {
        match self.quantity(key)? {
            None => Ok(None),
            Some(q) if q.dim == Dim::LENGTH || q.dim.is_scalar() => Ok(Some(q.value)),
            Some(q) => Err(ParamError::Dim {
                label: self.label(key),
                expected: "length",
                got: q.dim.to_string(),
            }),
        }
    }
    pub fn length(&self, key: &str) -> Result<f64, ParamError> {
        self.length_opt(key)?
            .ok_or_else(|| ParamError::Invalid(self.label(key)))
    }
    /// Angle in degrees. Bare numbers are degrees.
    pub fn angle(&self, key: &str) -> Result<f64, ParamError> {
        match self.quantity(key)? {
            Some(q) if q.dim == Dim::ANGLE || q.dim.is_scalar() => Ok(q.value),
            Some(q) => Err(ParamError::Dim {
                label: self.label(key),
                expected: "angle",
                got: q.dim.to_string(),
            }),
            None => Err(ParamError::Invalid(self.label(key))),
        }
    }
    /// Angle in degrees, `None` for "auto" (R8-A).
    pub fn angle_opt(&self, key: &str) -> Result<Option<f64>, ParamError> {
        match self.quantity(key)? {
            None => Ok(None),
            Some(_) => self.angle(key).map(Some),
        }
    }
    pub fn scalar(&self, key: &str) -> Result<f64, ParamError> {
        match self.quantity(key)? {
            Some(q) if q.dim.is_scalar() => Ok(q.value),
            Some(q) => Err(ParamError::Dim {
                label: self.label(key),
                expected: "number",
                got: q.dim.to_string(),
            }),
            None => Err(ParamError::Invalid(self.label(key))),
        }
    }
    pub fn count(&self, key: &str) -> Result<usize, ParamError> {
        let v = self.scalar(key)?;
        if v < 1.0 || v.fract().abs() > 1e-9 || v > 10_000.0 {
            return Err(ParamError::Invalid(format!(
                "{} (must be a whole number ≥ 1)",
                self.label(key)
            )));
        }
        Ok(v as usize)
    }
    pub fn bool(&self, key: &str) -> bool {
        matches!(self.raw(key), Some(ParamValue::Bool(true)))
    }
    pub fn choice(&self, key: &str) -> &str {
        match self.raw(key) {
            Some(ParamValue::Choice(c)) | Some(ParamValue::Text(c)) => c,
            _ => "",
        }
    }
    pub fn text(&self, key: &str) -> &str {
        match self.raw(key) {
            Some(ParamValue::Text(c)) => c,
            _ => "",
        }
    }
    pub fn refs(&self, key: &str) -> &[String] {
        match self.raw(key) {
            Some(ParamValue::Refs(r)) => r,
            _ => &[],
        }
    }
    /// Refs that must be non-empty (respecting the catalogue minimum).
    pub fn required_refs(&self, key: &str) -> Result<&[String], ParamError> {
        let r = self.refs(key);
        let min = self
            .def
            .params
            .iter()
            .find(|p| p.key == key)
            .and_then(|p| match &p.kind {
                ParamKind::Refs { min, .. } => Some(*min),
                _ => None,
            });
        if r.len() < min.unwrap_or(1).max(1) {
            return Err(ParamError::MissingRefs(self.label(key)));
        }
        Ok(r)
    }
    pub fn json(&self, key: &str) -> Option<&serde_json::Value> {
        match self.raw(key) {
            Some(ParamValue::Json(v)) => Some(v),
            _ => None,
        }
    }
}

/// Parsed reference string (see the UI's ref conventions).
#[derive(Debug, Clone, PartialEq)]
pub enum Ref<'a> {
    Plane(&'a str),
    Axis(&'a str),
    Region {
        sketch: &'a str,
        region: &'a str,
    },
    SketchPoint {
        sketch: &'a str,
        point: &'a str,
    },
    SketchLine {
        sketch: &'a str,
        entity: &'a str,
    },
    Face(&'a str),
    Edge(&'a str),
    Vertex(&'a str),
    Body(&'a str),
    Feature(&'a str),
    /// A curve feature or one of its curves (R6): `curve:<feature>[:<entity>]`.
    Curve(&'a str),
    /// A captured in-context reference (R6): `ctx:<context>:<key>`.
    Context(&'a str),
    /// An explicit plane, `frame:ox,oy,oz;nx,ny,nz[;xx,xy,xz]` (origin,
    /// normal, optional x direction). Agents and scripts place a sketch with
    /// numbers alone, and nothing has to exist in the Component for it to
    /// rebuild; geometry captured from an assembly uses `ctx:` instead, which
    /// remembers its source so Update context can refresh it.
    Frame(&'a str),
    Unknown(&'a str),
}

pub fn parse_ref(s: &str) -> Ref<'_> {
    let (kind, rest) = s.split_once(':').unwrap_or((s, ""));
    let two = |r: &'static str| -> Option<(&str, &str)> {
        let _ = r;
        rest.split_once(':')
    };
    match kind {
        "plane" => Ref::Plane(rest),
        "axis" => Ref::Axis(rest),
        "region" => two("").map_or(Ref::Unknown(s), |(a, b)| Ref::Region {
            sketch: a,
            region: b,
        }),
        "spoint" => two("").map_or(Ref::Unknown(s), |(a, b)| Ref::SketchPoint {
            sketch: a,
            point: b,
        }),
        "sline" => two("").map_or(Ref::Unknown(s), |(a, b)| Ref::SketchLine {
            sketch: a,
            entity: b,
        }),
        "face" => Ref::Face(s),
        "edge" => Ref::Edge(s),
        "vertex" => Ref::Vertex(s),
        "body" => Ref::Body(rest),
        "feature" => Ref::Feature(rest),
        "curve" => Ref::Curve(rest),
        "ctx" => Ref::Context(rest),
        "frame" => Ref::Frame(rest),
        _ => Ref::Unknown(s),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::features::find;

    #[test]
    fn evaluates_with_units_variables_and_defaults() {
        let mut defs = BTreeMap::new();
        defs.insert("t".to_string(), "4 mm".to_string());
        let vars = Variables::evaluate(&defs);
        let def = find("extrude").unwrap();
        let mut f = Feature {
            id: "f".into(),
            name: "Extrude 1".into(),
            order: "V".into(),
            kind: "extrude".into(),
            params: Default::default(),
            suppressed: false,
        };
        f.params
            .insert("depth".into(), ParamValue::Expr("t * 2 + 1 in".into()));
        let p = Params {
            feature: &f,
            def: &def,
            vars: &vars,
        };
        assert!((p.length("depth").unwrap() - 33.4).abs() < 1e-9);
        assert_eq!(p.choice("operation"), "new"); // catalogue default
        assert!((p.angle("draft").unwrap()).abs() < 1e-12);
        assert!(matches!(
            p.required_refs("profiles"),
            Err(ParamError::MissingRefs(_))
        ));
        f.params
            .insert("depth".into(), ParamValue::Expr("10 deg".into()));
        let p = Params {
            feature: &f,
            def: &def,
            vars: &vars,
        };
        assert!(matches!(p.length("depth"), Err(ParamError::Dim { .. })));
        assert_eq!(
            parse_ref("region:f1:l1+l2"),
            Ref::Region {
                sketch: "f1",
                region: "l1+l2"
            }
        );
        assert_eq!(parse_ref("plane:top"), Ref::Plane("top"));
        assert_eq!(parse_ref("frame:0,0,0;0,0,1"), Ref::Frame("0,0,0;0,0,1"));
    }
}
