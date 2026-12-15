//! GraphiScript: custom features written in JavaScript, run in a sandboxed
//! QuickJS runtime on the geometry worker.
//!
//! A script declares typed parameters (which become the feature dialog) and a
//! `feature(p)` function returning a geometry tree built with helper
//! functions. The tree becomes exact B-rep through the same CSG → OCCT path
//! as OpenSCAD features.
//!
//! ```js
//! const params = [
//!   { key: "teeth", label: "Teeth", type: "count", default: "20" },
//!   { key: "width", label: "Width", type: "length", default: "8 mm" },
//! ];
//! function feature(p) {
//!   return difference(cylinder({ h: p.width, r: p.teeth }), cylinder({ h: p.width, r: 3 }));
//! }
//! ```
//!
//! Sandbox: no I/O, no clock, no randomness (features must be deterministic
//! so rebuilds are cacheable and shared documents rebuild identically),
//! 64 MiB memory, 2 s CPU budget.

use crate::params::Variables;
use gc_scad::csg::{self, Node};
use gc_scad::prims;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ParamDecl {
    pub key: String,
    #[serde(default)]
    pub label: String,
    /// `length` | `angle` | `count` | `number` | `bool` | `choice` | `text`
    #[serde(rename = "type", default = "default_type")]
    pub kind: String,
    #[serde(default)]
    pub default: Value,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub help: String,
}

fn default_type() -> String {
    "number".into()
}

const PRELUDE: &str = r#"
"use strict";
Math.random = function () { throw new Error("Math.random() is not allowed: features must be deterministic"); };
globalThis.Date = undefined;
const __kids = (args) => args.flat(Infinity).filter((x) => x && typeof x === "object");
function cube(o) { o = typeof o === "number" || Array.isArray(o) ? { size: o } : (o || {}); return { type: "cube", size: o.size ?? 1, center: !!o.center }; }
function box(x, y, z, center) { return { type: "cube", size: [x, y, z], center: !!center }; }
function sphere(o) { o = typeof o === "number" ? { r: o } : (o || {}); return { type: "sphere", r: o.r ?? (o.d ? o.d / 2 : 1) }; }
function cylinder(o) { o = o || {}; const r = o.r ?? (o.d ? o.d / 2 : 1); return { type: "cylinder", h: o.h ?? 1, r1: o.r1 ?? (o.d1 ? o.d1 / 2 : r), r2: o.r2 ?? (o.d2 ? o.d2 / 2 : r), center: !!o.center }; }
function square(o) { o = typeof o === "number" || Array.isArray(o) ? { size: o } : (o || {}); return { type: "square", size: o.size ?? 1, center: !!o.center }; }
function circle(o) { o = typeof o === "number" ? { r: o } : (o || {}); return { type: "circle", r: o.r ?? (o.d ? o.d / 2 : 1) }; }
function polygon(points, paths) { return { type: "polygon", points, paths }; }
function union(...c) { return { type: "union", children: __kids(c) }; }
function difference(...c) { return { type: "difference", children: __kids(c) }; }
function intersection(...c) { return { type: "intersection", children: __kids(c) }; }
function hull(...c) { return { type: "hull", children: __kids(c) }; }
function translate(v, ...c) { return { type: "translate", v, children: __kids(c) }; }
function rotate(a, ...c) { return { type: "rotate", a: typeof a === "number" ? [0, 0, a] : a, children: __kids(c) }; }
function scale(v, ...c) { return { type: "scale", v: typeof v === "number" ? [v, v, v] : v, children: __kids(c) }; }
function mirror(v, ...c) { return { type: "mirror", v, children: __kids(c) }; }
function extrude(o, ...c) { o = typeof o === "number" ? { height: o } : o; return { type: "extrude", height: o.height, center: !!o.center, twist: o.twist ?? 0, scale: o.scale ?? 1, children: __kids(c) }; }
function revolve(o, ...c) { o = typeof o === "number" ? { angle: o } : (o || {}); return { type: "revolve", angle: o.angle ?? 360, children: __kids(c) }; }
function offset(o, ...c) { return { type: "offset", r: o.r, delta: o.delta, chamfer: !!o.chamfer, children: __kids(c) }; }
function range(n) { return Array.from({ length: n }, (_, i) => i); }
const deg = (x) => (x * Math.PI) / 180;
"#;

/// Evaluate a parameter value (expression string or JSON) into a JS value.
fn param_value(decl: &ParamDecl, raw: Option<&Value>, vars: &Variables) -> Result<Value, String> {
    let v = raw.cloned().unwrap_or_else(|| decl.default.clone());
    match decl.kind.as_str() {
        "length" | "angle" | "count" | "number" => {
            let text = match &v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Null => "0".into(),
                other => other.to_string(),
            };
            let q = vars.eval(&text).map_err(|e| {
                format!(
                    "{}: {e}",
                    if decl.label.is_empty() {
                        &decl.key
                    } else {
                        &decl.label
                    }
                )
            })?;
            if decl.kind == "count" && (q.value < 0.0 || q.value.fract() != 0.0) {
                return Err(format!("{} must be a whole number", decl.key));
            }
            Ok(serde_json::json!(q.value))
        }
        "bool" => Ok(Value::Bool(
            matches!(v, Value::Bool(true)) || v == Value::String("true".into()),
        )),
        _ => Ok(v),
    }
}

/// Run a script: returns the geometry tree and the declared parameters.
pub fn run(
    source: &str,
    values: &serde_json::Map<String, Value>,
    vars: &Variables,
) -> Result<(Node, Vec<ParamDecl>), String> {
    use rquickjs::{Context, Runtime};
    let rt = Runtime::new().map_err(|e| e.to_string())?;
    rt.set_memory_limit(64 * 1024 * 1024);
    rt.set_max_stack_size(1024 * 1024);
    let start = std::time::Instant::now();
    rt.set_interrupt_handler(Some(Box::new(move || {
        start.elapsed() > std::time::Duration::from_secs(2)
    })));
    let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
    ctx.with(|ctx| -> Result<(Node, Vec<ParamDecl>), String> {
        let catch = |e: rquickjs::Error| -> String {
            if let rquickjs::Error::Exception = e {
                let ex = ctx.catch();
                let msg = ex.as_exception().map(|x| format!("{}{}", x.message().unwrap_or_default(), x.stack().map(|s| format!("\n{s}")).unwrap_or_default()));
                return msg.unwrap_or_else(|| "script error".into());
            }
            if start.elapsed() > std::time::Duration::from_secs(2) {
                return "script took longer than 2 s".into();
            }
            e.to_string()
        };
        ctx.eval::<(), _>(PRELUDE).map_err(catch)?;
        ctx.eval::<(), _>(source).map_err(catch)?;
        let decl_json: String = ctx
            .eval("JSON.stringify(typeof params === 'undefined' ? [] : params)")
            .map_err(catch)?;
        let decls: Vec<ParamDecl> = serde_json::from_str(&decl_json).map_err(|e| format!("invalid `params` declaration: {e}"))?;
        let mut p = serde_json::Map::new();
        for d in &decls {
            p.insert(d.key.clone(), param_value(d, values.get(&d.key), vars)?);
        }
        let call = format!(
            "(() => {{ if (typeof feature !== 'function') throw new Error('define function feature(p)'); return JSON.stringify(feature({})); }})()",
            Value::Object(p)
        );
        let out: String = ctx.eval(call).map_err(catch)?;
        let tree: Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
        Ok((to_node(&tree)?, decls))
    })
}

fn num(v: &Value, key: &str, d: f64) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(d)
}
fn vec3(v: Option<&Value>, fill: f64) -> [f64; 3] {
    match v {
        Some(Value::Number(n)) => [n.as_f64().unwrap_or(fill); 3],
        Some(Value::Array(a)) => {
            let g = |i: usize| a.get(i).and_then(Value::as_f64).unwrap_or(fill);
            [g(0), g(1), g(2)]
        }
        _ => [fill; 3],
    }
}

/// Fragments for exact conversion (the OCCT path uses analytic primitives;
/// this only affects any meshed fallbacks).
const FN: f64 = 96.0;

fn to_node(v: &Value) -> Result<Node, String> {
    let ty = v
        .get("type")
        .and_then(Value::as_str)
        .ok_or("geometry nodes need a `type`")?;
    let kids = || -> Result<Vec<Node>, String> {
        v.get("children")
            .and_then(Value::as_array)
            .map(|c| c.iter().map(to_node).collect())
            .unwrap_or(Ok(vec![]))
    };
    let center = v.get("center").and_then(Value::as_bool).unwrap_or(false);
    Ok(match ty {
        "cube" => prims::cube(vec3(v.get("size"), 1.0), center),
        "sphere" => prims::sphere(num(v, "r", 1.0), FN, 2.0, 12.0),
        "cylinder" => prims::cylinder(
            num(v, "h", 1.0),
            num(v, "r1", 1.0),
            num(v, "r2", 1.0),
            center,
            FN,
            2.0,
            12.0,
        ),
        "square" => {
            let s = vec3(v.get("size"), 1.0);
            prims::square([s[0], s[1]], center)
        }
        "circle" => prims::circle(num(v, "r", 1.0), FN, 2.0, 12.0),
        "polygon" => {
            let pts: Vec<[f64; 2]> = v
                .get("points")
                .and_then(Value::as_array)
                .ok_or("polygon needs points")?
                .iter()
                .filter_map(|p| Some([p.get(0)?.as_f64()?, p.get(1)?.as_f64()?]))
                .collect();
            let paths = v.get("paths").and_then(Value::as_array).map(|ps| {
                ps.iter()
                    .map(|p| {
                        p.as_array()
                            .map(|a| {
                                a.iter()
                                    .filter_map(|i| i.as_u64().map(|i| i as usize))
                                    .collect()
                            })
                            .unwrap_or_default()
                    })
                    .collect()
            });
            prims::polygon(pts, paths)?
        }
        "union" => Node::group(kids()?),
        "difference" => Node::Difference { children: kids()? },
        "intersection" => Node::Intersection { children: kids()? },
        "hull" => Node::Hull { children: kids()? },
        "translate" => Node::Transform {
            matrix: csg::translate(vec3(v.get("v"), 0.0)),
            children: kids()?,
        },
        "rotate" => Node::Transform {
            matrix: csg::rotate_euler(vec3(v.get("a"), 0.0)),
            children: kids()?,
        },
        "scale" => Node::Transform {
            matrix: csg::scale(vec3(v.get("v"), 1.0)),
            children: kids()?,
        },
        "mirror" => Node::Transform {
            matrix: csg::mirror(vec3(v.get("v"), 0.0)),
            children: kids()?,
        },
        "extrude" => {
            let s = vec3(v.get("scale"), 1.0);
            Node::LinearExtrude {
                height: num(v, "height", 1.0),
                center,
                twist: num(v, "twist", 0.0),
                slices: None,
                scale: [s[0], s[1]],
                frag: csg::Fragments {
                    fn_: FN,
                    fa: 12.0,
                    fs: 2.0,
                },
                children: kids()?,
            }
        }
        "revolve" => Node::RotateExtrude {
            angle: num(v, "angle", 360.0),
            frag: csg::Fragments {
                fn_: FN,
                fa: 12.0,
                fs: 2.0,
            },
            children: kids()?,
        },
        "offset" => Node::Offset {
            r: v.get("r").and_then(Value::as_f64),
            delta: v.get("delta").and_then(Value::as_f64),
            chamfer: v.get("chamfer").and_then(Value::as_bool).unwrap_or(false),
            frag: csg::Fragments {
                fn_: FN,
                fa: 12.0,
                fs: 2.0,
            },
            children: kids()?,
        },
        other => return Err(format!("unknown geometry type `{other}`")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn runs_params_and_geometry() {
        let vars = Variables::evaluate(&BTreeMap::from([("w".to_string(), "8 mm".to_string())]));
        let src = r#"
            const params = [{ key: "r", label: "Radius", type: "length", default: "10 mm" }, { key: "n", type: "count", default: "3" }];
            function feature(p) {
              return difference(cylinder({ h: 5, r: p.r }), ...range(p.n).map((i) => rotate(i * 120, translate([p.r / 2, 0, -1], cylinder({ h: 7, r: 1 })))));
            }
        "#;
        let mut values = serde_json::Map::new();
        values.insert("r".into(), serde_json::json!("w * 2"));
        let (node, decls) = run(src, &values, &vars).unwrap();
        assert_eq!(decls.len(), 2);
        let Node::Difference { children } = node else {
            panic!("{node:?}")
        };
        assert_eq!(children.len(), 4);
    }

    #[test]
    fn sandbox_errors() {
        let vars = Variables::evaluate(&BTreeMap::new());
        let e = run(
            "function feature() { return cube(Math.random()); }",
            &Default::default(),
            &vars,
        )
        .unwrap_err();
        assert!(e.contains("deterministic"), "{e}");
        let e = run(
            "function feature() { while (true) {} }",
            &Default::default(),
            &vars,
        )
        .unwrap_err();
        assert!(
            e.contains("2 s") || e.to_lowercase().contains("interrupt"),
            "{e}"
        );
        let e = run(
            "function feature() { return { type: 'teapot' }; }",
            &Default::default(),
            &vars,
        )
        .unwrap_err();
        assert!(e.contains("teapot"));
        let e = run("syntax error here(", &Default::default(), &vars).unwrap_err();
        assert!(!e.is_empty());
    }
}
