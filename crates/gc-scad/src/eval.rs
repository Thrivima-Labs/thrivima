//! OpenSCAD evaluator: scopes, modules, functions, special `$` variables and
//! built-ins, producing a `csg::Node` tree.
//!
//! Scoping model:
//! - normal variables resolve lexically (`parent` chain);
//! - `$` variables resolve dynamically: a call frame links to its `caller`,
//!   other scopes fall back to their lexical parent.
//! - within one scope, every assignment is evaluated before any child module
//!   instantiation; a re-assigned name keeps its first position but takes the
//!   last expression.

use crate::ast::*;
use crate::csg::{self, Fragments, Mat4, Node};
use crate::prims;
use crate::value::{self, display, Closure, Value};
use crate::{Diagnostic, Severity};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

pub type Env = Rc<Scope>;

/// Originating source text for a `use`d or `include`d library file.
#[derive(Clone, Debug)]
pub struct LibSrc {
    pub name: Rc<str>,
    pub text: Rc<str>,
}

type Def<T> = (Rc<T>, Option<Env>, Option<LibSrc>);

pub struct Scope {
    vars: RefCell<HashMap<String, Value>>,
    funcs: RefCell<HashMap<String, Def<FunctionDef>>>,
    mods: RefCell<HashMap<String, Def<ModuleDef>>>,
    parent: Option<Env>,
    caller: Option<Env>,
    children: Option<ChildCtx>,
}

impl std::fmt::Debug for Scope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Scope({} vars)", self.vars.borrow().len())
    }
}

#[derive(Clone)]
struct ChildCtx {
    stmts: Rc<Vec<Stmt>>,
    scope: Env,
    src: Option<LibSrc>,
}

impl Scope {
    fn new(parent: Option<Env>, caller: Option<Env>, children: Option<ChildCtx>) -> Self {
        Scope {
            vars: RefCell::new(HashMap::new()),
            funcs: RefCell::new(HashMap::new()),
            mods: RefCell::new(HashMap::new()),
            parent,
            caller,
            children,
        }
    }

    fn set(&self, name: &str, v: Value) {
        self.vars.borrow_mut().insert(name.to_string(), v);
    }

    fn lookup(self: &Rc<Self>, name: &str) -> Option<Value> {
        if name.starts_with('$') {
            let mut s = Some(self.clone());
            while let Some(sc) = s {
                if let Some(v) = sc.vars.borrow().get(name) {
                    return Some(v.clone());
                }
                s = sc.caller.clone().or_else(|| sc.parent.clone());
            }
            return None;
        }
        let mut s = Some(self.clone());
        while let Some(sc) = s {
            if let Some(v) = sc.vars.borrow().get(name) {
                return Some(v.clone());
            }
            s = sc.parent.clone();
        }
        None
    }

    fn lookup_func(self: &Rc<Self>, name: &str) -> Option<(Rc<FunctionDef>, Env, Option<LibSrc>)> {
        let mut s = Some(self.clone());
        while let Some(sc) = s {
            if let Some((d, env, src)) = sc.funcs.borrow().get(name) {
                return Some((
                    d.clone(),
                    env.clone().unwrap_or_else(|| sc.clone()),
                    src.clone(),
                ));
            }
            s = sc.parent.clone();
        }
        None
    }

    fn lookup_module(self: &Rc<Self>, name: &str) -> Option<(Rc<ModuleDef>, Env, Option<LibSrc>)> {
        let mut s = Some(self.clone());
        while let Some(sc) = s {
            if let Some((d, env, src)) = sc.mods.borrow().get(name) {
                return Some((
                    d.clone(),
                    env.clone().unwrap_or_else(|| sc.clone()),
                    src.clone(),
                ));
            }
            s = sc.parent.clone();
        }
        None
    }

    fn child_ctx(self: &Rc<Self>) -> Option<ChildCtx> {
        let mut s = Some(self.clone());
        while let Some(sc) = s {
            if let Some(c) = &sc.children {
                return Some(c.clone());
            }
            s = sc.parent.clone();
        }
        None
    }
}

/// Evaluation stops (assert failure, limits). OpenSCAD aborts on these too.
#[derive(Debug, Clone)]
pub struct Abort {
    pub message: String,
    pub pos: usize,
    /// `(filename, source_text)` when the abort originated inside a library.
    pub source: Option<(String, String)>,
}

type R<T> = Result<T, Abort>;

/// Evaluated call arguments: positional values and `name = value` pairs.
type Args = (Vec<Value>, Vec<(String, Value)>);

enum Tail {
    Value(Value),
    Call(Rc<FunctionDef>, Env, Option<LibSrc>),
}

type StmtRef = (Rc<Vec<Stmt>>, usize, Option<LibSrc>);

pub struct Options<'a> {
    pub preview: bool,
    pub overrides: &'a HashMap<String, Value>,
    pub load_library: &'a dyn Fn(&str) -> Option<String>,
    pub max_depth: usize,
    pub max_steps: u64,
}

/// A library file's parsed statements and source, or None when it failed to load.
type CachedLib = Option<(Rc<Vec<Stmt>>, LibSrc)>;

pub struct Evaluator<'a> {
    src: &'a str,
    cur_src: Option<LibSrc>,
    opts: Options<'a>,
    lib_cache: HashMap<String, CachedLib>,
    use_scopes: HashMap<String, Env>,
    use_stack: Vec<String>,
    builtin_scope: Env,
    pub echoes: Vec<String>,
    pub diags: Vec<Diagnostic>,
    depth: usize,
    steps: u64,
    root: Option<Node>,
    include_depth: usize,
}

const MAX_DIAGS: usize = 200;
const MAX_USE_DEPTH: usize = 32;

impl<'a> Evaluator<'a> {
    pub fn new(src: &'a str, opts: Options<'a>) -> Self {
        let b = Scope::new(None, None, None);
        b.set("$fn", Value::Num(0.0));
        b.set("$fa", Value::Num(12.0));
        b.set("$fs", Value::Num(2.0));
        b.set("$t", Value::Num(0.0));
        b.set("$preview", Value::Bool(opts.preview));
        b.set(
            "$vpr",
            Value::vec(vec![Value::Num(55.0), Value::Num(0.0), Value::Num(25.0)]),
        );
        b.set("$vpt", Value::vec(vec![Value::Num(0.0); 3]));
        b.set("$vpd", Value::Num(140.0));
        b.set("$vpf", Value::Num(22.5));
        b.set("$children", Value::Num(0.0));
        b.set("PI", Value::Num(std::f64::consts::PI));
        Evaluator {
            src,
            cur_src: None,
            opts,
            lib_cache: HashMap::new(),
            use_scopes: HashMap::new(),
            use_stack: Vec::new(),
            builtin_scope: Rc::new(b),
            echoes: Vec::new(),
            diags: Vec::new(),
            depth: 0,
            steps: 0,
            root: None,
            include_depth: 0,
        }
    }

    fn with_src<T>(&mut self, src: Option<LibSrc>, f: impl FnOnce(&mut Self) -> T) -> T {
        let prev = std::mem::replace(&mut self.cur_src, src);
        let out = f(self);
        self.cur_src = prev;
        out
    }

    fn abort(&self, pos: usize, msg: impl Into<String>) -> Abort {
        let msg = msg.into();
        match &self.cur_src {
            Some(lib) => Abort {
                message: format!("in `{}`: {msg}", lib.name),
                pos,
                source: Some((lib.name.to_string(), lib.text.to_string())),
            },
            None => Abort {
                message: msg,
                pos,
                source: None,
            },
        }
    }

    fn warn(&mut self, pos: usize, msg: impl Into<String>) {
        if self.diags.len() < MAX_DIAGS {
            let msg = msg.into();
            let diag = match &self.cur_src {
                Some(lib) => Diagnostic::at(
                    &lib.text,
                    pos,
                    Severity::Warning,
                    format!("in `{}`: {msg}", lib.name),
                ),
                None => Diagnostic::at(self.src, pos, Severity::Warning, msg),
            };
            self.diags.push(diag);
        }
    }

    fn step(&mut self, pos: usize) -> R<()> {
        self.steps += 1;
        if self.steps > self.opts.max_steps {
            return Err(self.abort(pos, "evaluation step limit exceeded (infinite loop?)"));
        }
        Ok(())
    }

    // ------------------------------------------------------------ program

    pub fn run(&mut self, program: Rc<Vec<Stmt>>) -> R<Node> {
        let parent = self.builtin_scope.clone();
        let (env, refs) = self.new_scope(&program, Some(parent), None, None, HashMap::new())?;
        let nodes = self.run_block(&env, &refs, true)?;
        Ok(match self.root.take() {
            Some(r) => r,
            None => Node::group(nodes),
        })
    }

    fn load(&mut self, path: &str, pos: usize) -> Option<(Rc<Vec<Stmt>>, LibSrc)> {
        if let Some(c) = self.lib_cache.get(path) {
            return c.clone();
        }
        let parsed = match (self.opts.load_library)(path) {
            None => {
                self.warn(pos, format!("can't open library `{path}`"));
                None
            }
            Some(text) => match crate::parser::parse(&text) {
                Ok(stmts) => Some((
                    Rc::new(stmts),
                    LibSrc {
                        name: Rc::from(path),
                        text: Rc::from(text),
                    },
                )),
                Err(e) => {
                    self.warn(pos, format!("in library `{path}`: {}", e.message));
                    None
                }
            },
        };
        self.lib_cache.insert(path.to_string(), parsed.clone());
        parsed
    }

    fn flatten(&mut self, stmts: &Rc<Vec<Stmt>>, src: Option<LibSrc>, out: &mut Vec<StmtRef>) {
        for (i, s) in stmts.iter().enumerate() {
            if let Stmt::Include(p) = s {
                if self.include_depth >= 32 {
                    self.with_src(src.clone(), |ev| {
                        ev.warn(0, format!("include nesting too deep at `{p}`"));
                    });
                    continue;
                }
                if let Some((lib, lib_src)) = self.with_src(src.clone(), |ev| ev.load(p, 0)) {
                    self.include_depth += 1;
                    self.flatten(&lib, Some(lib_src), out);
                    self.include_depth -= 1;
                }
            } else {
                out.push((stmts.clone(), i, src.clone()));
            }
        }
    }

    /// Create a scope for a statement list: registers `use`d libraries,
    /// module and function definitions. Returns the scope and its statements
    /// (with includes expanded).
    fn new_scope(
        &mut self,
        stmts: &Rc<Vec<Stmt>>,
        parent: Option<Env>,
        caller: Option<Env>,
        children: Option<ChildCtx>,
        vars: HashMap<String, Value>,
    ) -> R<(Env, Vec<StmtRef>)> {
        let mut refs = Vec::new();
        let base_src = self.cur_src.clone();
        self.flatten(stmts, base_src, &mut refs);
        let scope = Scope::new(parent, caller, children);
        *scope.vars.borrow_mut() = vars;
        // `use` first so local definitions take precedence.
        for (list, i, src) in &refs {
            if let Stmt::Use(path) = &list[*i] {
                if let Some(lib_env) = self.with_src(src.clone(), |ev| ev.use_scope(path))? {
                    for (k, (d, e, s)) in lib_env.funcs.borrow().iter() {
                        scope.funcs.borrow_mut().insert(
                            k.clone(),
                            (
                                d.clone(),
                                Some(e.clone().unwrap_or_else(|| lib_env.clone())),
                                s.clone(),
                            ),
                        );
                    }
                    for (k, (d, e, s)) in lib_env.mods.borrow().iter() {
                        scope.mods.borrow_mut().insert(
                            k.clone(),
                            (
                                d.clone(),
                                Some(e.clone().unwrap_or_else(|| lib_env.clone())),
                                s.clone(),
                            ),
                        );
                    }
                }
            }
        }
        for (list, i, src) in &refs {
            match &list[*i] {
                Stmt::ModuleDef(m) => {
                    scope
                        .mods
                        .borrow_mut()
                        .insert(m.name.clone(), (m.clone(), None, src.clone()));
                }
                Stmt::FunctionDef(f) => {
                    scope
                        .funcs
                        .borrow_mut()
                        .insert(f.name.clone(), (f.clone(), None, src.clone()));
                }
                _ => {}
            }
        }
        Ok((Rc::new(scope), refs))
    }

    fn use_scope(&mut self, path: &str) -> R<Option<Env>> {
        if let Some(e) = self.use_scopes.get(path) {
            return Ok(Some(e.clone()));
        }
        if self.use_stack.iter().any(|p| p == path) {
            self.warn(0, format!("cyclic `use <{path}>` ignored"));
            return Ok(None);
        }
        if self.use_stack.len() >= MAX_USE_DEPTH {
            self.warn(0, format!("use nesting too deep at `{path}`"));
            return Ok(None);
        }
        let Some((lib, lib_src)) = self.load(path, 0) else {
            return Ok(None);
        };
        self.use_stack.push(path.to_string());
        let parent = self.builtin_scope.clone();
        let res = self.with_src(Some(lib_src), |ev| {
            let (env, refs) = ev.new_scope(&lib, Some(parent), None, None, HashMap::new())?;
            // Library assignments are visible to its own functions/modules.
            ev.run_assignments(&env, &refs, false)?;
            Ok(env)
        });
        self.use_stack.pop();
        let env = res?;
        self.use_scopes.insert(path.to_string(), env.clone());
        Ok(Some(env))
    }

    fn run_assignments(&mut self, env: &Env, refs: &[StmtRef], top_level: bool) -> R<()> {
        // Unique names in first-appearance order, each with its last expression.
        let mut order: Vec<&str> = Vec::new();
        let mut last: HashMap<&str, (&Expr, usize, Option<LibSrc>)> = HashMap::new();
        for (list, i, src) in refs {
            if let Stmt::Assign {
                name, expr, pos, ..
            } = &list[*i]
            {
                if !last.contains_key(name.as_str()) {
                    order.push(name);
                }
                last.insert(name, (expr, *pos, src.clone()));
            }
        }
        for name in order {
            if top_level {
                if let Some(v) = self.opts.overrides.get(name) {
                    env.set(name, v.clone());
                    continue;
                }
            }
            let (expr, _pos, src) = &last[name];
            let v = self.with_src(src.clone(), |ev| ev.eval(expr, env))?;
            env.set(name, v);
        }
        Ok(())
    }

    fn run_block(&mut self, env: &Env, refs: &[StmtRef], top_level: bool) -> R<Vec<Node>> {
        self.run_assignments(env, refs, top_level)?;
        let mut nodes = Vec::new();
        for (list, i, src) in refs {
            if let Some(n) = self.with_src(src.clone(), |ev| ev.stmt_node(&list[*i], env))? {
                nodes.push(n);
            }
        }
        Ok(nodes)
    }

    /// Evaluate a geometry-producing statement.
    fn stmt_node(&mut self, s: &Stmt, env: &Env) -> R<Option<Node>> {
        match s {
            Stmt::Instantiate(inst) => {
                if inst.mods.disable {
                    return Ok(None);
                }
                let n = self.instantiate(inst, env)?;
                if (inst.name == "echo" || inst.name == "assert") && inst.children.is_empty() {
                    return Ok(None);
                }
                Ok(self.apply_mods(inst.mods, n))
            }
            Stmt::If {
                cond,
                then,
                els,
                mods,
            } => {
                if mods.disable {
                    return Ok(None);
                }
                let branch = if self.eval(cond, env)?.truthy() {
                    Some(then)
                } else {
                    els.as_ref()
                };
                let Some(b) = branch else { return Ok(None) };
                let (scope, refs) =
                    self.new_scope(b, Some(env.clone()), None, None, HashMap::new())?;
                let nodes = self.run_block(&scope, &refs, false)?;
                if nodes.is_empty() {
                    return Ok(None);
                }
                Ok(self.apply_mods(*mods, Node::group(nodes)))
            }
            Stmt::Block(b) => {
                let (scope, refs) =
                    self.new_scope(b, Some(env.clone()), None, None, HashMap::new())?;
                let nodes = self.run_block(&scope, &refs, false)?;
                if nodes.is_empty() {
                    return Ok(None);
                }
                Ok(Some(Node::group(nodes)))
            }
            _ => Ok(None),
        }
    }

    fn apply_mods(&mut self, m: Modifiers, n: Node) -> Option<Node> {
        if m.background {
            return None; // `%` objects are not part of the rendered model
        }
        if m.root && self.root.is_none() {
            self.root = Some(n.clone());
        }
        Some(n)
    }

    fn is_geometry_stmt(s: &Stmt) -> bool {
        matches!(s, Stmt::Instantiate(_) | Stmt::If { .. } | Stmt::Block(_))
    }

    // ------------------------------------------------------------ arguments

    fn eval_args(&mut self, args: &[Arg], env: &Env) -> R<Args> {
        let mut pos = Vec::new();
        let mut named = Vec::new();
        for a in args {
            let v = self.eval(&a.expr, env)?;
            match &a.name {
                Some(n) => named.push((n.clone(), v)),
                None => pos.push(v),
            }
        }
        Ok((pos, named))
    }

    /// Bind call arguments to parameters in `frame` (defaults may reference earlier params).
    fn bind_params(
        &mut self,
        params: &[Param],
        pos: Vec<Value>,
        named: Vec<(String, Value)>,
        frame: &Env,
        call_pos: usize,
        def_src: &Option<LibSrc>,
    ) -> R<()> {
        let mut pos = pos.into_iter();
        let mut named: Vec<(String, Value)> = named;
        for p in params {
            let v = if let Some(k) = named.iter().position(|(n, _)| *n == p.name) {
                let v = named.remove(k).1;
                pos.next();
                v
            } else if let Some(v) = pos.next() {
                v
            } else if let Some(d) = &p.default {
                self.with_src(def_src.clone(), |ev| ev.eval(d, frame))?
            } else {
                Value::Undef
            };
            frame.set(&p.name, v);
        }
        for (n, v) in named {
            if n.starts_with('$') {
                frame.set(&n, v);
            } else {
                self.warn(call_pos, format!("unknown parameter `{n}`"));
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------ modules

    fn instantiate(&mut self, inst: &Instantiation, env: &Env) -> R<Node> {
        self.step(inst.pos)?;
        match inst.name.as_str() {
            "for" | "intersection_for" => return self.module_for(inst, env),
            "let" => {
                let scope = Rc::new(Scope::new(Some(env.clone()), None, None));
                for a in &inst.args {
                    let v = self.eval(&a.expr, &scope)?;
                    if let Some(n) = &a.name {
                        scope.set(n, v);
                    }
                }
                return self.eval_children_in(&inst.children, &scope);
            }
            "echo" => {
                let msg = self.echo_text(&inst.args, env)?;
                self.echoes.push(msg);
                return self.eval_children_in(&inst.children, env);
            }
            "assert" => {
                self.assert(&inst.args, env, inst.pos)?;
                return self.eval_children_in(&inst.children, env);
            }
            "children" => return self.module_children(inst, env),
            _ => {}
        }
        if let Some((def, def_env, def_src)) = env.lookup_module(&inst.name) {
            return self.call_user_module(&def, def_env, def_src, inst, env);
        }
        let (pos, named) = self.eval_args(&inst.args, env)?;
        // Frame carrying `$` overrides for this call and its children.
        let frame = Rc::new(Scope::new(Some(env.clone()), None, None));
        for (n, v) in &named {
            if n.starts_with('$') {
                frame.set(n, v.clone());
            }
        }
        self.builtin_module(inst, &pos, &named, &frame)
    }

    fn call_user_module(
        &mut self,
        def: &Rc<ModuleDef>,
        def_env: Env,
        def_src: Option<LibSrc>,
        inst: &Instantiation,
        env: &Env,
    ) -> R<Node> {
        if self.depth >= self.opts.max_depth {
            return Err(self.abort(
                inst.pos,
                format!("recursion too deep in module `{}`", def.name),
            ));
        }
        let (pos, named) = self.eval_args(&inst.args, env)?;
        let n_children = inst
            .children
            .iter()
            .filter(|s| Self::is_geometry_stmt(s))
            .count();
        let ctx = ChildCtx {
            stmts: inst.children.clone(),
            scope: env.clone(),
            src: self.cur_src.clone(),
        };
        let (frame, refs) = self.with_src(def_src.clone(), |ev| {
            ev.new_scope(
                &def.body,
                Some(def_env),
                Some(env.clone()),
                Some(ctx),
                HashMap::new(),
            )
        })?;
        frame.set("$children", Value::Num(n_children as f64));
        self.bind_params(&def.params, pos, named, &frame, inst.pos, &def_src)?;
        self.depth += 1;
        let r = self.run_block(&frame, &refs, false);
        self.depth -= 1;
        Ok(Node::group(r?))
    }

    fn module_children(&mut self, inst: &Instantiation, env: &Env) -> R<Node> {
        let Some(ctx) = env.child_ctx() else {
            return Ok(Node::Empty);
        };
        let (pos, _) = self.eval_args(&inst.args, env)?;
        let (scope, refs) = self.with_src(ctx.src.clone(), |ev| {
            ev.new_scope(
                &ctx.stmts,
                Some(ctx.scope.clone()),
                Some(env.clone()),
                None,
                HashMap::new(),
            )
        })?;
        self.run_assignments(&scope, &refs, false)?;
        let geo: Vec<(&Stmt, Option<LibSrc>)> = refs
            .iter()
            .map(|(l, i, s)| (&l[*i], s.clone()))
            .filter(|(s, _)| Self::is_geometry_stmt(s))
            .collect();
        let selected: Vec<Option<usize>> = match pos.first() {
            None => (0..geo.len()).map(Some).collect(),
            Some(Value::Num(i)) => vec![checked_index(*i)],
            Some(v @ (Value::Vec(_) | Value::Range { .. })) => v
                .iter_values()
                .iter()
                .filter_map(Value::as_num)
                .map(checked_index)
                .collect(),
            Some(_) => Vec::new(),
        };
        let mut nodes = Vec::new();
        for idx in selected {
            match idx.and_then(|i| geo.get(i)) {
                Some((s, src)) => {
                    if let Some(n) = self.with_src(src.clone(), |ev| ev.stmt_node(s, &scope))? {
                        nodes.push(n);
                    }
                }
                None => self.warn(
                    inst.pos,
                    format!(
                        "children index {} out of bounds ({} children)",
                        idx.map_or_else(|| "<invalid>".to_string(), |i| i.to_string()),
                        geo.len()
                    ),
                ),
            }
        }
        Ok(Node::group(nodes))
    }

    fn module_for(&mut self, inst: &Instantiation, env: &Env) -> R<Node> {
        let mut nodes = Vec::new();
        self.for_loop(&inst.args, 0, env, &inst.children, &mut nodes)?;
        Ok(if inst.name == "intersection_for" {
            if nodes.is_empty() || nodes.contains(&Node::Empty) {
                Node::Empty
            } else {
                Node::Intersection { children: nodes }
            }
        } else {
            Node::group(nodes)
        })
    }

    fn for_loop(
        &mut self,
        args: &[Arg],
        k: usize,
        env: &Env,
        body: &Rc<Vec<Stmt>>,
        out: &mut Vec<Node>,
    ) -> R<()> {
        if k == args.len() {
            let n = self.eval_children_in(body, env)?;
            out.push(n);
            return Ok(());
        }
        let it = self.eval(&args[k].expr, env)?;
        let name = args[k].name.clone().unwrap_or_default();
        for v in it.iter_values() {
            self.step(0)?;
            let scope = Rc::new(Scope::new(Some(env.clone()), None, None));
            scope.set(&name, v);
            self.for_loop(args, k + 1, &scope, body, out)?;
        }
        Ok(())
    }

    fn eval_children_in(&mut self, stmts: &Rc<Vec<Stmt>>, env: &Env) -> R<Node> {
        let (scope, refs) = self.new_scope(stmts, Some(env.clone()), None, None, HashMap::new())?;
        Ok(Node::group(self.run_block(&scope, &refs, false)?))
    }

    fn frag(&self, env: &Env) -> Fragments {
        let g = |n: &str, d: f64| env.lookup(n).and_then(|v| v.as_num()).unwrap_or(d);
        Fragments {
            fn_: g("$fn", 0.0),
            fa: g("$fa", 12.0).max(0.01),
            fs: g("$fs", 2.0).max(0.01),
        }
    }

    fn builtin_module(
        &mut self,
        inst: &Instantiation,
        pos: &[Value],
        named: &[(String, Value)],
        frame: &Env,
    ) -> R<Node> {
        let arg = |i: usize, name: &str| -> Option<Value> {
            named
                .iter()
                .rev()
                .find(|(n, _)| n == name)
                .map(|(_, v)| v.clone())
                .or_else(|| {
                    if i == usize::MAX {
                        None
                    } else {
                        pos.get(i).cloned()
                    }
                })
        };
        let num = |v: Option<Value>| v.and_then(|v| v.as_num());
        let f = self.frag(frame);
        let p = inst.pos;
        macro_rules! kids {
            () => {{
                let n = self.eval_children_in(&inst.children, frame)?;
                if n == Node::Empty {
                    Vec::new()
                } else {
                    vec![n]
                }
            }};
        }
        macro_rules! kids_list {
            () => {{
                let (scope, refs) = self.new_scope(
                    &inst.children,
                    Some(frame.clone()),
                    None,
                    None,
                    HashMap::new(),
                )?;
                self.run_block(&scope, &refs, false)?
            }};
        }
        let transform = |m: Mat4, children: Vec<Node>| {
            if children.is_empty() {
                Node::Empty
            } else {
                Node::Transform {
                    matrix: m,
                    children,
                }
            }
        };
        Ok(match inst.name.as_str() {
            "cube" => {
                let size = match arg(0, "size") {
                    Some(Value::Num(s)) => [s; 3],
                    Some(v @ Value::Vec(_)) => v.as_vec3(0.0).unwrap_or([1.0; 3]),
                    _ => [1.0; 3],
                };
                prims::cube(size, arg(1, "center").is_some_and(|v| v.truthy()))
            }
            "sphere" => {
                let r = num(arg(usize::MAX, "d"))
                    .map(|d| d / 2.0)
                    .or(num(arg(0, "r")))
                    .unwrap_or(1.0);
                prims::sphere(r, f.fn_, f.fs, f.fa)
            }
            "cylinder" => {
                let h = num(arg(0, "h")).unwrap_or(1.0);
                let r = num(arg(usize::MAX, "d"))
                    .map(|d| d / 2.0)
                    .or(num(arg(usize::MAX, "r")))
                    .unwrap_or(1.0);
                let r1 = num(arg(usize::MAX, "d1"))
                    .map(|d| d / 2.0)
                    .or(num(arg(1, "r1")))
                    .unwrap_or(r);
                let r2 = num(arg(usize::MAX, "d2"))
                    .map(|d| d / 2.0)
                    .or(num(arg(2, "r2")))
                    .unwrap_or(r);
                let center = arg(3, "center").is_some_and(|v| v.truthy());
                prims::cylinder(h, r1, r2, center, f.fn_, f.fs, f.fa)
            }
            "polyhedron" => {
                let pts: Vec<[f64; 3]> = arg(0, "points")
                    .map(|v| {
                        v.iter_values()
                            .iter()
                            .filter_map(|p| p.as_vec3(0.0))
                            .collect()
                    })
                    .unwrap_or_default();
                let faces_v = arg(1, "faces").or_else(|| arg(usize::MAX, "triangles"));
                let faces: Result<Vec<Vec<usize>>, String> = faces_v
                    .map(|v| {
                        v.iter_values()
                            .iter()
                            .enumerate()
                            .map(|(fi, f)| {
                                f.iter_values()
                                    .iter()
                                    .filter_map(Value::as_num)
                                    .map(|x| {
                                        checked_index(x).ok_or_else(|| {
                                            format!(
                                                "polyhedron face {fi} has invalid point index {x}"
                                            )
                                        })
                                    })
                                    .collect::<Result<Vec<usize>, String>>()
                            })
                            .collect()
                    })
                    .transpose()
                    .map(|opt| opt.unwrap_or_default());
                match faces.and_then(|faces| prims::polyhedron(pts, faces)) {
                    Ok(n) => n,
                    Err(e) => {
                        self.warn(p, e);
                        Node::Empty
                    }
                }
            }
            "square" => {
                let size = match arg(0, "size") {
                    Some(Value::Num(s)) => [s; 2],
                    Some(v @ Value::Vec(_)) => v.as_vec2().unwrap_or([1.0; 2]),
                    _ => [1.0; 2],
                };
                prims::square(size, arg(1, "center").is_some_and(|v| v.truthy()))
            }
            "circle" => {
                let r = num(arg(usize::MAX, "d"))
                    .map(|d| d / 2.0)
                    .or(num(arg(0, "r")))
                    .unwrap_or(1.0);
                prims::circle(r, f.fn_, f.fs, f.fa)
            }
            "polygon" => {
                let pts: Vec<[f64; 2]> = arg(0, "points")
                    .map(|v| v.iter_values().iter().filter_map(Value::as_vec2).collect())
                    .unwrap_or_default();
                let paths: Result<Option<Vec<Vec<usize>>>, String> = arg(1, "paths")
                    .filter(|v| matches!(v, Value::Vec(_)))
                    .map(|v| {
                        v.iter_values()
                            .iter()
                            .map(|path| {
                                path.iter_values()
                                    .iter()
                                    .filter_map(Value::as_num)
                                    .map(|x| {
                                        checked_index(x).ok_or_else(|| {
                                            format!("polygon path index {x} out of range")
                                        })
                                    })
                                    .collect::<Result<Vec<usize>, String>>()
                            })
                            .collect()
                    })
                    .transpose();
                match paths.and_then(|paths| prims::polygon(pts, paths)) {
                    Ok(n) => n,
                    Err(e) => {
                        self.warn(p, e);
                        Node::Empty
                    }
                }
            }
            "translate" => {
                let v = arg(0, "v").and_then(|v| v.as_vec3(0.0)).unwrap_or([0.0; 3]);
                transform(csg::translate(v), kids!())
            }
            "rotate" => {
                let a = arg(0, "a");
                let v = arg(1, "v").and_then(|v| v.as_vec3(0.0));
                let m = match (a, v) {
                    (Some(Value::Num(a)), Some(v)) => csg::rotate_axis(a, v),
                    (Some(Value::Num(a)), None) => csg::rotate_euler([0.0, 0.0, a]),
                    (Some(a @ Value::Vec(_)), _) => {
                        csg::rotate_euler(a.as_vec3(0.0).unwrap_or([0.0; 3]))
                    }
                    _ => csg::IDENTITY,
                };
                transform(m, kids!())
            }
            "scale" => {
                let v = match arg(0, "v") {
                    Some(Value::Num(s)) => [s; 3],
                    Some(v @ Value::Vec(_)) => v.as_vec3(1.0).unwrap_or([1.0; 3]),
                    _ => [1.0; 3],
                };
                transform(csg::scale(v), kids!())
            }
            "mirror" => {
                let v = arg(0, "v")
                    .and_then(|v| v.as_vec3(0.0))
                    .unwrap_or([1.0, 0.0, 0.0]);
                transform(csg::mirror(v), kids!())
            }
            "multmatrix" => {
                let mut m = csg::IDENTITY;
                if let Some(Value::Vec(rows)) = arg(0, "m") {
                    for (i, row) in rows.iter().take(4).enumerate() {
                        for (j, x) in row.iter_values().iter().take(4).enumerate() {
                            if let Some(x) = x.as_num() {
                                m[i * 4 + j] = x;
                            }
                        }
                    }
                }
                transform(m, kids!())
            }
            "color" => {
                let alpha = num(arg(1, "alpha")).unwrap_or(1.0);
                let rgba = match arg(0, "c") {
                    Some(v @ Value::Vec(_)) => {
                        let c: Vec<f64> =
                            v.iter_values().iter().filter_map(Value::as_num).collect();
                        [
                            c.first().copied().unwrap_or(0.0),
                            c.get(1).copied().unwrap_or(0.0),
                            c.get(2).copied().unwrap_or(0.0),
                            c.get(3).copied().unwrap_or(alpha),
                        ]
                    }
                    Some(Value::Str(s)) => match crate::colors::parse_color(&s) {
                        Some(mut c) => {
                            if c[3] == 1.0 {
                                c[3] = alpha;
                            }
                            c
                        }
                        None => {
                            self.warn(p, format!("unknown color `{s}`"));
                            [0.976, 0.843, 0.173, alpha]
                        }
                    },
                    _ => [0.976, 0.843, 0.173, alpha],
                };
                let children = kids!();
                if children.is_empty() {
                    Node::Empty
                } else {
                    Node::Color { rgba, children }
                }
            }
            "resize" => {
                let size = arg(0, "newsize")
                    .and_then(|v| v.as_vec3(0.0))
                    .unwrap_or([0.0; 3]);
                let auto = match arg(1, "auto") {
                    Some(Value::Vec(v)) => {
                        let b: Vec<bool> = v.iter().map(Value::truthy).collect();
                        [
                            b.first() == Some(&true),
                            b.get(1) == Some(&true),
                            b.get(2) == Some(&true),
                        ]
                    }
                    Some(v) => [v.truthy(); 3],
                    None => [false; 3],
                };
                let children = kids!();
                if children.is_empty() {
                    Node::Empty
                } else {
                    Node::Resize {
                        size,
                        auto,
                        children,
                    }
                }
            }
            "offset" => {
                let r = num(arg(0, "r"));
                let delta = num(arg(usize::MAX, "delta"));
                let chamfer = arg(usize::MAX, "chamfer").is_some_and(|v| v.truthy());
                let children = kids!();
                if children.is_empty() {
                    Node::Empty
                } else {
                    Node::Offset {
                        r: if delta.is_some() {
                            None
                        } else {
                            Some(r.unwrap_or(1.0))
                        },
                        delta,
                        chamfer,
                        frag: f,
                        children,
                    }
                }
            }
            "union" | "group" | "render" => Node::group(kids_list!()),
            "difference" => {
                let kids = kids_list!();
                match kids.first() {
                    None | Some(Node::Empty) => Node::Empty,
                    Some(_) => {
                        let mut iter = kids.into_iter();
                        let first = iter.next().unwrap();
                        let mut children = vec![first];
                        children.extend(iter.filter(|n| *n != Node::Empty));
                        Node::Difference { children }
                    }
                }
            }
            "intersection" => {
                let kids = kids_list!();
                if kids.is_empty() || kids.contains(&Node::Empty) {
                    Node::Empty
                } else {
                    Node::Intersection { children: kids }
                }
            }
            "hull" | "minkowski" => {
                let children: Vec<Node> = kids_list!()
                    .into_iter()
                    .filter(|n| *n != Node::Empty)
                    .collect();
                if children.is_empty() {
                    Node::Empty
                } else if inst.name == "hull" {
                    Node::Hull { children }
                } else {
                    Node::Minkowski { children }
                }
            }
            "linear_extrude" => {
                let height = num(arg(0, "height")).unwrap_or(100.0);
                let center = arg(1, "center").is_some_and(|v| v.truthy());
                let twist = num(arg(3, "twist")).unwrap_or(0.0);
                let slices = num(arg(4, "slices")).map(|s| s.max(1.0) as u32);
                let scale = match arg(5, "scale") {
                    Some(Value::Num(s)) => [s, s],
                    Some(v @ Value::Vec(_)) => v.as_vec2().unwrap_or([1.0, 1.0]),
                    _ => [1.0, 1.0],
                };
                let children = kids!();
                if children.is_empty() || !height.is_finite() || height <= 0.0 {
                    Node::Empty
                } else {
                    Node::LinearExtrude {
                        height,
                        center,
                        twist,
                        slices,
                        scale,
                        frag: f,
                        children,
                    }
                }
            }
            "rotate_extrude" => {
                let angle = num(arg(usize::MAX, "angle"))
                    .unwrap_or(360.0)
                    .clamp(-360.0, 360.0);
                let children = kids!();
                if children.is_empty() {
                    Node::Empty
                } else {
                    Node::RotateExtrude {
                        angle,
                        frag: f,
                        children,
                    }
                }
            }
            "projection" => {
                let cut = arg(0, "cut").is_some_and(|v| v.truthy());
                let children = kids!();
                if children.is_empty() {
                    Node::Empty
                } else {
                    Node::Projection { cut, children }
                }
            }
            "text" => {
                let t = arg(0, "text")
                    .map(|v| display(&v, false))
                    .unwrap_or_default();
                let size = num(arg(1, "size")).unwrap_or(10.0);
                let font = arg(2, "font").and_then(|v| {
                    if let Value::Str(s) = v {
                        Some(s.to_string())
                    } else {
                        None
                    }
                });
                let halign = arg(3, "halign")
                    .map(|v| display(&v, false))
                    .unwrap_or_else(|| "left".into());
                let valign = arg(4, "valign")
                    .map(|v| display(&v, false))
                    .unwrap_or_else(|| "baseline".into());
                let spacing = num(arg(5, "spacing")).unwrap_or(1.0);
                // Glyph curve subdivision: max(2, ceil(fragments / 8)), where fragments
                // follows the usual $fn/$fa/$fs rule for r = size (fitted to the
                // OpenSCAD binary: 30→4, 20→3, 13→2, 8→2 segments per curve).
                let frags = if f.fn_ > 0.0 {
                    if f.fn_.is_finite() {
                        (f.fn_.max(3.0) as usize).min(prims::MAX_FRAGMENTS)
                    } else {
                        prims::MAX_FRAGMENTS
                    }
                } else {
                    prims::fragments(size, 0.0, f.fs, f.fa)
                };
                let segments = frags.div_ceil(8).clamp(2, prims::MAX_FRAGMENTS);
                match crate::text::text(&crate::text::TextArgs {
                    text: &t,
                    size,
                    font: font.as_deref(),
                    halign: &halign,
                    valign: &valign,
                    spacing,
                    segments,
                }) {
                    Ok(n) => n,
                    Err(e) => {
                        self.warn(p, e);
                        Node::Empty
                    }
                }
            }
            "import" => {
                let file = arg(0, "file")
                    .map(|v| display(&v, false))
                    .unwrap_or_default();
                match crate::files::import(&file) {
                    Ok(n) => n,
                    Err(e) => {
                        self.warn(p, e);
                        Node::Empty
                    }
                }
            }
            "surface" => {
                let file = arg(0, "file")
                    .map(|v| display(&v, false))
                    .unwrap_or_default();
                let center = arg(1, "center").is_some_and(|v| v.truthy());
                let invert = arg(2, "invert").is_some_and(|v| v.truthy());
                match crate::files::surface(&file, center, invert) {
                    Ok(n) => n,
                    Err(e) => {
                        self.warn(p, e);
                        Node::Empty
                    }
                }
            }
            "roof" => {
                self.warn(p, format!("`{}()` is not supported yet", inst.name));
                Node::Empty
            }
            other => {
                self.warn(p, format!("unknown module `{other}`"));
                Node::Empty
            }
        })
    }

    // ------------------------------------------------------------ expressions

    pub fn eval(&mut self, e: &Expr, env: &Env) -> R<Value> {
        Ok(match e {
            Expr::Num(n) => Value::Num(*n),
            Expr::Str(s) => Value::str(s),
            Expr::Bool(b) => Value::Bool(*b),
            Expr::Undef => Value::Undef,
            Expr::Var(name, pos) => match env.lookup(name) {
                Some(v) => v,
                None => {
                    if !name.starts_with('$') {
                        self.warn(*pos, format!("unknown variable `{name}`"));
                    }
                    Value::Undef
                }
            },
            Expr::Vector(elems) => {
                let mut out = Vec::new();
                for el in elems {
                    self.vec_elem(el, env, &mut out)?;
                }
                Value::vec(out)
            }
            Expr::Range(a, s, b) => {
                let start = self.eval(a, env)?.as_num();
                let step = match s {
                    Some(s) => self.eval(s, env)?.as_num(),
                    None => Some(1.0),
                };
                let end = self.eval(b, env)?.as_num();
                match (start, step, end) {
                    (Some(mut a), Some(st), Some(mut b)) => {
                        if s.is_none() && a > b {
                            std::mem::swap(&mut a, &mut b);
                        }
                        Value::Range {
                            start: a,
                            step: st,
                            end: b,
                        }
                    }
                    _ => Value::Undef,
                }
            }
            Expr::Unary(op, a) => {
                let v = self.eval(a, env)?;
                match op {
                    UnOp::Neg => value::neg(&v),
                    UnOp::Plus => v,
                    UnOp::Not => Value::Bool(!v.truthy()),
                }
            }
            Expr::Binary(op, a, b) => {
                let x = self.eval(a, env)?;
                match op {
                    BinOp::And => {
                        return Ok(Value::Bool(x.truthy() && self.eval(b, env)?.truthy()));
                    }
                    BinOp::Or => {
                        return Ok(Value::Bool(x.truthy() || self.eval(b, env)?.truthy()));
                    }
                    _ => {}
                }
                let y = self.eval(b, env)?;
                use std::cmp::Ordering::*;
                match op {
                    BinOp::Add => value::add(&x, &y),
                    BinOp::Sub => value::sub(&x, &y),
                    BinOp::Mul => value::mul(&x, &y),
                    BinOp::Div => value::div(&x, &y),
                    BinOp::Mod => value::modulo(&x, &y),
                    BinOp::Pow => value::pow(&x, &y),
                    BinOp::Eq => Value::Bool(x == y),
                    BinOp::Ne => Value::Bool(x != y),
                    BinOp::Lt => Value::Bool(value::compare(&x, &y) == Some(Less)),
                    BinOp::Le => Value::Bool(matches!(value::compare(&x, &y), Some(Less | Equal))),
                    BinOp::Gt => Value::Bool(value::compare(&x, &y) == Some(Greater)),
                    BinOp::Ge => {
                        Value::Bool(matches!(value::compare(&x, &y), Some(Greater | Equal)))
                    }
                    BinOp::And | BinOp::Or => unreachable!("handled above"),
                }
            }
            Expr::Ternary(c, a, b) => {
                if self.eval(c, env)?.truthy() {
                    self.eval(a, env)?
                } else {
                    self.eval(b, env)?
                }
            }
            Expr::Index(a, i) => {
                let a = self.eval(a, env)?;
                let i = self.eval(i, env)?;
                value::index(&a, &i)
            }
            Expr::Member(a, m) => {
                let a = self.eval(a, env)?;
                let i = match m.as_str() {
                    "x" => 0.0,
                    "y" => 1.0,
                    "z" => 2.0,
                    _ => return Ok(Value::Undef),
                };
                value::index(&a, &Value::Num(i))
            }
            Expr::Let(args, body) => {
                let scope = self.let_scope(args, env)?;
                self.eval(body, &scope)?
            }
            Expr::FunctionLit(def) => Value::Func(Rc::new(Closure {
                def: def.clone(),
                env: env.clone(),
                src: self.cur_src.clone(),
            })),
            Expr::Assert(args, body, pos) => {
                self.assert(args, env, *pos)?;
                match body {
                    Some(b) => self.eval(b, env)?,
                    None => Value::Undef,
                }
            }
            Expr::Echo(args, body, _) => {
                let msg = self.echo_text(args, env)?;
                self.echoes.push(msg);
                match body {
                    Some(b) => self.eval(b, env)?,
                    None => Value::Undef,
                }
            }
            Expr::Call(_, _, pos) => match self.eval_tail(e, env)? {
                Tail::Value(v) => v,
                Tail::Call(def, frame, src) => self.run_function(def, frame, src, *pos)?,
            },
        })
    }

    fn let_scope(&mut self, args: &[Arg], env: &Env) -> R<Env> {
        let scope = Rc::new(Scope::new(Some(env.clone()), None, None));
        for a in args {
            let v = self.eval(&a.expr, &scope)?;
            if let Some(n) = &a.name {
                scope.set(n, v);
            }
        }
        Ok(scope)
    }

    /// Evaluate in tail position: user-function calls are returned instead of
    /// recursing, so deep tail recursion runs in constant stack.
    fn eval_tail(&mut self, e: &Expr, env: &Env) -> R<Tail> {
        match e {
            Expr::Ternary(c, a, b) => {
                if self.eval(c, env)?.truthy() {
                    self.eval_tail(a, env)
                } else {
                    self.eval_tail(b, env)
                }
            }
            Expr::Let(args, body) => {
                let scope = self.let_scope(args, env)?;
                self.eval_tail(body, &scope)
            }
            Expr::Call(callee, args, pos) => {
                self.step(*pos)?;
                // Resolve the callee.
                let target: Option<(Rc<FunctionDef>, Env, Option<LibSrc>)> = match callee.as_ref() {
                    Expr::Var(name, _) => match env.lookup_func(name) {
                        Some(f) => Some(f),
                        None => match env.lookup(name) {
                            Some(Value::Func(c)) => {
                                Some((c.def.clone(), c.env.clone(), c.src.clone()))
                            }
                            Some(_) | None => {
                                let (pv, nv) = self.eval_args(args, env)?;
                                if name == "rands" {
                                    let count_v = nv
                                        .iter()
                                        .find(|(k, _)| k == "value_count")
                                        .map(|(_, v)| v)
                                        .or_else(|| pv.get(2))
                                        .and_then(Value::as_num);
                                    if let Some(n) = count_v {
                                        if !n.is_finite() || n > crate::builtins::MAX_RANDS as f64 {
                                            return Err(self.abort(
                                                *pos,
                                                format!(
                                                    "rands() count exceeds limit ({})",
                                                    crate::builtins::MAX_RANDS
                                                ),
                                            ));
                                        }
                                        let count = n.max(0.0) as u64;
                                        self.steps = self.steps.saturating_add(count);
                                        if self.steps > self.opts.max_steps {
                                            return Err(self.abort(
                                                *pos,
                                                "evaluation step limit exceeded (infinite loop?)",
                                            ));
                                        }
                                    }
                                }
                                return Ok(Tail::Value(
                                    match crate::builtins::call(name, &pv, &nv) {
                                        Some(v) => v,
                                        None => {
                                            self.warn(*pos, format!("unknown function `{name}`"));
                                            Value::Undef
                                        }
                                    },
                                ));
                            }
                        },
                    },
                    other => match self.eval(other, env)? {
                        Value::Func(c) => Some((c.def.clone(), c.env.clone(), c.src.clone())),
                        _ => {
                            self.warn(*pos, "call of a non-function value");
                            None
                        }
                    },
                };
                let Some((def, def_env, def_src)) = target else {
                    return Ok(Tail::Value(Value::Undef));
                };
                let (pv, nv) = self.eval_args(args, env)?;
                let frame = Rc::new(Scope::new(Some(def_env), Some(env.clone()), None));
                self.bind_params(&def.params, pv, nv, &frame, *pos, &def_src)?;
                Ok(Tail::Call(def, frame, def_src))
            }
            _ => Ok(Tail::Value(self.eval(e, env)?)),
        }
    }

    fn run_function(
        &mut self,
        mut def: Rc<FunctionDef>,
        mut frame: Env,
        mut def_src: Option<LibSrc>,
        pos: usize,
    ) -> R<Value> {
        if self.depth >= self.opts.max_depth {
            return Err(self.abort(
                pos,
                format!("recursion too deep in function `{}`", def.name),
            ));
        }
        self.depth += 1;
        let saved_src = self.cur_src.clone();
        let result = loop {
            let d = def.clone();
            self.cur_src = def_src.clone();
            match self.eval_tail(&d.body, &frame) {
                Ok(Tail::Value(v)) => break Ok(v),
                Ok(Tail::Call(d2, f2, s2)) => {
                    def = d2;
                    frame = f2;
                    def_src = s2;
                }
                Err(e) => break Err(e),
            }
        };
        self.cur_src = saved_src;
        self.depth -= 1;
        result
    }

    fn vec_elem(&mut self, el: &VecElem, env: &Env, out: &mut Vec<Value>) -> R<()> {
        match el {
            VecElem::Expr(e) => out.push(self.eval(e, env)?),
            VecElem::Group(inner) => self.vec_elem(inner, env, out)?,
            VecElem::Each(inner) => {
                let mut tmp = Vec::new();
                self.vec_elem(inner, env, &mut tmp)?;
                for v in tmp {
                    match v {
                        Value::Vec(_) | Value::Range { .. } | Value::Str(_) => {
                            out.extend(v.iter_values())
                        }
                        other => out.push(other),
                    }
                }
            }
            VecElem::If(c, a, b) => {
                if self.eval(c, env)?.truthy() {
                    self.vec_elem(a, env, out)?;
                } else if let Some(b) = b {
                    self.vec_elem(b, env, out)?;
                }
            }
            VecElem::Let(args, body) => {
                let scope = self.let_scope(args, env)?;
                self.vec_elem(body, &scope, out)?;
            }
            VecElem::For(args, body) => self.comp_for(args, 0, env, body, out)?,
            VecElem::CFor(init, cond, update, body) => {
                let mut scope = self.let_scope(init, env)?;
                while self.eval(cond, &scope)?.truthy() {
                    self.step(0)?;
                    self.vec_elem(body, &scope, out)?;
                    // Updates run in order; later ones see earlier updated values.
                    let next = Rc::new(Scope::new(Some(env.clone()), None, None));
                    for (k, v) in scope.vars.borrow().iter() {
                        next.set(k, v.clone());
                    }
                    for a in update {
                        let v = self.eval(&a.expr, &next)?;
                        if let Some(n) = &a.name {
                            next.set(n, v);
                        }
                    }
                    scope = next;
                }
            }
        }
        Ok(())
    }

    fn comp_for(
        &mut self,
        args: &[Arg],
        k: usize,
        env: &Env,
        body: &VecElem,
        out: &mut Vec<Value>,
    ) -> R<()> {
        if k == args.len() {
            return self.vec_elem(body, env, out);
        }
        let it = self.eval(&args[k].expr, env)?;
        let name = args[k].name.clone().unwrap_or_default();
        for v in it.iter_values() {
            self.step(0)?;
            let scope = Rc::new(Scope::new(Some(env.clone()), None, None));
            scope.set(&name, v);
            self.comp_for(args, k + 1, &scope, body, out)?;
        }
        Ok(())
    }

    fn echo_text(&mut self, args: &[Arg], env: &Env) -> R<String> {
        let mut parts = Vec::new();
        for a in args {
            let v = self.eval(&a.expr, env)?;
            parts.push(match &a.name {
                Some(n) => format!("{n} = {}", display(&v, true)),
                None => display(&v, true),
            });
        }
        Ok(parts.join(", "))
    }

    fn assert(&mut self, args: &[Arg], env: &Env, pos: usize) -> R<()> {
        let (pv, nv) = self.eval_args(args, env)?;
        let get = |i: usize, n: &str| {
            nv.iter()
                .find(|(k, _)| k == n)
                .map(|(_, v)| v.clone())
                .or_else(|| pv.get(i).cloned())
        };
        let cond = get(0, "condition").unwrap_or(Value::Undef);
        if !cond.truthy() {
            let msg = match get(1, "message") {
                Some(m) => format!("assertion failed: {}", display(&m, false)),
                None => "assertion failed".to_string(),
            };
            return Err(self.abort(pos, msg));
        }
        Ok(())
    }
}

fn checked_index(x: f64) -> Option<usize> {
    (x.is_finite() && x >= 0.0 && x < usize::MAX as f64).then_some(x as usize)
}
