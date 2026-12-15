//! Clean-room OpenSCAD interpreter for GraphiCAD.
//!
//! `evaluate()` parses and runs a program and returns a CSG tree whose leaves
//! are tessellated exactly the way OpenSCAD tessellates them. Booleans,
//! extrusions, hulls and offsets are left to the geometry kernel (Manifold in
//! the browser for preview, OCCT on the server for exact B-rep).
//!
//! Written from the public OpenSCAD language documentation; no OpenSCAD
//! source code is used (OpenSCAD is GPL; this crate is proprietary).

pub mod ast;
mod builtins;
mod colors;
pub mod csg;
pub mod customizer;
pub mod eval;
pub mod files;
pub mod lexer;
pub mod parser;
pub mod prims;
pub mod text;
pub mod value;

use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use value::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Diagnostic {
    pub severity: Severity,
    pub message: String,
    /// 1-based line and column in the main source.
    pub line: u32,
    pub col: u32,
}

impl Diagnostic {
    pub fn at(src: &str, pos: usize, severity: Severity, msg: impl Into<String>) -> Self {
        let mut pos = pos.min(src.len());
        while pos > 0 && !src.is_char_boundary(pos) {
            pos -= 1;
        }
        let before = &src[..pos];
        let line = before.matches('\n').count() as u32 + 1;
        let col = before[before.rfind('\n').map_or(0, |i| i + 1)..]
            .chars()
            .count() as u32
            + 1;
        Diagnostic {
            severity,
            message: msg.into(),
            line,
            col,
        }
    }
    pub fn error(src: &str, pos: usize, msg: impl Into<String>) -> Self {
        Self::at(src, pos, Severity::Error, msg)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Output {
    pub root: csg::Node,
    pub echoes: Vec<String>,
    pub diagnostics: Vec<Diagnostic>,
    pub params: Vec<customizer::Param>,
    /// False when evaluation stopped (syntax error, failed assert, limits).
    pub ok: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Options {
    /// `$preview` value (the OpenSCAD CLI uses `false` when exporting).
    pub preview: bool,
    /// Customizer overrides for top-level variables (JSON values).
    pub overrides: BTreeMap<String, serde_json::Value>,
    /// In-memory library files for `use <...>` / `include <...>`.
    pub libraries: BTreeMap<String, String>,
}

fn json_to_value(v: &serde_json::Value) -> Value {
    match v {
        serde_json::Value::Null => Value::Undef,
        serde_json::Value::Bool(b) => Value::Bool(*b),
        serde_json::Value::Number(n) => Value::Num(n.as_f64().unwrap_or(0.0)),
        serde_json::Value::String(s) => Value::str(s),
        serde_json::Value::Array(a) => Value::vec(a.iter().map(json_to_value).collect()),
        serde_json::Value::Object(_) => Value::Undef,
    }
}

/// Parse and evaluate an OpenSCAD program.
pub fn evaluate(src: &str, opts: &Options) -> Output {
    let stmts = match parser::parse(src) {
        Ok(s) => s,
        Err(d) => {
            return Output {
                root: csg::Node::Empty,
                echoes: vec![],
                diagnostics: vec![d],
                params: vec![],
                ok: false,
            }
        }
    };
    let params = customizer::extract(src, &stmts);
    let overrides: HashMap<String, Value> = opts
        .overrides
        .iter()
        .map(|(k, v)| (k.clone(), json_to_value(v)))
        .collect();
    let libs = opts.libraries.clone();
    let loader = move |p: &str| libs.get(p).cloned();
    let mut ev = eval::Evaluator::new(
        src,
        eval::Options {
            preview: opts.preview,
            overrides: &overrides,
            load_library: &loader,
            max_depth: 3000,
            max_steps: 50_000_000,
        },
    );
    let result = ev.run(Rc::new(stmts));
    let mut diagnostics = std::mem::take(&mut ev.diags);
    let echoes = std::mem::take(&mut ev.echoes);
    match result {
        Ok(root) => Output {
            root,
            echoes,
            diagnostics,
            params,
            ok: true,
        },
        Err(abort) => {
            let diag = match abort.source {
                Some((_, lib_src)) => Diagnostic::error(&lib_src, abort.pos, abort.message),
                None => Diagnostic::error(src, abort.pos, abort.message),
            };
            diagnostics.push(diag);
            Output {
                root: csg::Node::Empty,
                echoes,
                diagnostics,
                params,
                ok: false,
            }
        }
    }
}

/// Run `evaluate` on a thread with a large stack (native only), so deeply
/// recursive models don't overflow the caller's stack.
#[cfg(not(target_arch = "wasm32"))]
pub fn evaluate_big_stack(src: &str, opts: &Options) -> Output {
    let src = src.to_string();
    let opts = opts.clone();
    std::thread::Builder::new()
        .stack_size(256 * 1024 * 1024)
        .spawn(move || evaluate(&src, &opts))
        .expect("spawn evaluator thread")
        .join()
        .unwrap_or_else(|_| Output {
            root: csg::Node::Empty,
            echoes: vec![],
            diagnostics: vec![Diagnostic {
                severity: Severity::Error,
                message: "evaluator crashed".into(),
                line: 1,
                col: 1,
            }],
            params: vec![],
            ok: false,
        })
}
