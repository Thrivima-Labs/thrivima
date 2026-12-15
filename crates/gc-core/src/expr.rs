//! Parameter expression engine with units and dimensional analysis.
//!
//! Grammar (precedence low → high):
//! ```text
//! expr    := ternary
//! ternary := or ('?' expr ':' expr)?
//! or      := and ('||' and)*
//! and     := cmp ('&&' cmp)*
//! cmp     := add (('<'|'<='|'>'|'>='|'=='|'!=') add)?
//! add     := mul (('+'|'-') mul)*
//! mul     := unary (('*'|'/'|'%') unary)*
//! unary   := ('-'|'+'|'!') unary | pow
//! pow     := postfix ('^' unary)?
//! postfix := primary unit?
//! primary := number | ident | ident '(' args ')' | '(' expr ')'
//! ```
//! A unit directly after a number or parenthesised expression scales it (`5 mm`, `(a+2) in`).
//! A divisor of number and unit after plain numbers is a fraction with that unit:
//! `50/3 mm` is 16.667 mm and `1/2 in` half an inch, while `100 mm / 4 mm` stays the ratio 25.
//! Bare numbers are scalars; the caller decides how to interpret a scalar in a length field.

use crate::units::{lookup_unit, Dim, Quantity};
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq)]
pub enum ExprError {
    #[error("syntax error at {pos}: {msg}")]
    Syntax { pos: usize, msg: String },
    #[error("unknown variable `{0}`")]
    UnknownVariable(String),
    #[error("unknown function `{0}`")]
    UnknownFunction(String),
    #[error("dimension mismatch: cannot {op} {a} and {b}")]
    Dimension { op: &'static str, a: Dim, b: Dim },
    #[error("{0}")]
    Invalid(String),
    #[error("variable cycle through `{0}`")]
    Cycle(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Num(f64),
    Var(String),
    WithUnit(Box<Expr>, f64, Dim),
    Neg(Box<Expr>),
    Not(Box<Expr>),
    Bin(BinOp, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
    Ternary(Box<Expr>, Box<Expr>, Box<Expr>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
    Ne,
    And,
    Or,
}

// ---------------------------------------------------------------- lexer

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Ident(String),
    Op(&'static str),
    End,
}

fn lex(src: &str) -> Result<Vec<(usize, Tok)>, ExprError> {
    let b = src.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    const OPS: &[&str] = &[
        "<=", ">=", "==", "!=", "&&", "||", "+", "-", "*", "/", "%", "^", "(", ")", ",", "<", ">",
        "!", "?", ":",
    ];
    while i < b.len() {
        let c = b[i] as char;
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit()
            || (c == '.' && i + 1 < b.len() && (b[i + 1] as char).is_ascii_digit())
        {
            let start = i;
            while i < b.len() && ((b[i] as char).is_ascii_digit() || b[i] == b'.') {
                i += 1;
            }
            if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
                let save = i;
                i += 1;
                if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
                    i += 1;
                }
                if i < b.len() && (b[i] as char).is_ascii_digit() {
                    while i < b.len() && (b[i] as char).is_ascii_digit() {
                        i += 1;
                    }
                } else {
                    i = save; // `e` belongs to a following identifier
                }
            }
            let text = &src[start..i];
            let v: f64 = text.parse().map_err(|_| ExprError::Syntax {
                pos: start,
                msg: format!("bad number `{text}`"),
            })?;
            out.push((start, Tok::Num(v)));
            continue;
        }
        if c.is_alphabetic() || c == '_' || c == '#' {
            let start = i;
            i += c.len_utf8();
            while i < b.len() {
                let ch = src[i..].chars().next().unwrap_or(' ');
                if ch.is_alphanumeric() || ch == '_' || ch == '.' {
                    i += ch.len_utf8();
                } else {
                    break;
                }
            }
            out.push((start, Tok::Ident(src[start..i].to_string())));
            continue;
        }
        if let Some(op) = OPS.iter().find(|op| src[i..].starts_with(**op)) {
            out.push((i, Tok::Op(op)));
            i += op.len();
            continue;
        }
        return Err(ExprError::Syntax {
            pos: i,
            msg: format!("unexpected character `{c}`"),
        });
    }
    out.push((src.len(), Tok::End));
    Ok(out)
}

// ---------------------------------------------------------------- parser

struct Parser {
    toks: Vec<(usize, Tok)>,
    i: usize,
}

impl Parser {
    fn peek(&self) -> &Tok {
        &self.toks[self.i].1
    }
    fn pos(&self) -> usize {
        self.toks[self.i].0
    }
    fn bump(&mut self) -> Tok {
        let t = self.toks[self.i].1.clone();
        if self.i + 1 < self.toks.len() {
            self.i += 1;
        }
        t
    }
    fn eat(&mut self, op: &str) -> bool {
        if matches!(self.peek(), Tok::Op(o) if *o == op) {
            self.bump();
            true
        } else {
            false
        }
    }
    fn expect(&mut self, op: &str) -> Result<(), ExprError> {
        if self.eat(op) {
            Ok(())
        } else {
            Err(ExprError::Syntax {
                pos: self.pos(),
                msg: format!("expected `{op}`"),
            })
        }
    }

    fn expr(&mut self) -> Result<Expr, ExprError> {
        let c = self.or()?;
        if self.eat("?") {
            let a = self.expr()?;
            self.expect(":")?;
            let b = self.expr()?;
            return Ok(Expr::Ternary(Box::new(c), Box::new(a), Box::new(b)));
        }
        Ok(c)
    }
    fn or(&mut self) -> Result<Expr, ExprError> {
        let mut l = self.and()?;
        while self.eat("||") {
            l = Expr::Bin(BinOp::Or, Box::new(l), Box::new(self.and()?));
        }
        Ok(l)
    }
    fn and(&mut self) -> Result<Expr, ExprError> {
        let mut l = self.cmp()?;
        while self.eat("&&") {
            l = Expr::Bin(BinOp::And, Box::new(l), Box::new(self.cmp()?));
        }
        Ok(l)
    }
    fn cmp(&mut self) -> Result<Expr, ExprError> {
        let l = self.add()?;
        let op = match self.peek() {
            Tok::Op("<") => BinOp::Lt,
            Tok::Op("<=") => BinOp::Le,
            Tok::Op(">") => BinOp::Gt,
            Tok::Op(">=") => BinOp::Ge,
            Tok::Op("==") => BinOp::Eq,
            Tok::Op("!=") => BinOp::Ne,
            _ => return Ok(l),
        };
        self.bump();
        Ok(Expr::Bin(op, Box::new(l), Box::new(self.add()?)))
    }
    fn add(&mut self) -> Result<Expr, ExprError> {
        let mut l = self.mul()?;
        loop {
            let op = match self.peek() {
                Tok::Op("+") => BinOp::Add,
                Tok::Op("-") => BinOp::Sub,
                _ => return Ok(l),
            };
            self.bump();
            l = Expr::Bin(op, Box::new(l), Box::new(self.mul()?));
        }
    }
    fn mul(&mut self) -> Result<Expr, ExprError> {
        let mut l = self.unary()?;
        loop {
            let op = match self.peek() {
                Tok::Op("*") => BinOp::Mul,
                Tok::Op("/") => BinOp::Div,
                Tok::Op("%") => BinOp::Mod,
                _ => return Ok(l),
            };
            self.bump();
            let start = self.i;
            let r = self.unary()?;
            // `50/3 mm` and `1/2 in` read as a fraction with a unit, not 50 over 3 mm: a
            // number-and-unit divisor carries its unit to a left side of plain numbers.
            // With a unit or a variable on the left (`100 mm / 4 mm`) it stays a ratio.
            l = match r {
                Expr::WithUnit(n, f, d)
                    if op == BinOp::Div
                        && self.i == start + 2
                        && matches!(self.toks[start].1, Tok::Num(_))
                        && plain(&l) =>
                {
                    Expr::WithUnit(Box::new(Expr::Bin(op, Box::new(l), n)), f, d)
                }
                r => Expr::Bin(op, Box::new(l), Box::new(r)),
            };
        }
    }
    fn unary(&mut self) -> Result<Expr, ExprError> {
        if self.eat("-") {
            return Ok(Expr::Neg(Box::new(self.unary()?)));
        }
        if self.eat("+") {
            return self.unary();
        }
        if self.eat("!") {
            return Ok(Expr::Not(Box::new(self.unary()?)));
        }
        let base = self.postfix()?;
        if self.eat("^") {
            return Ok(Expr::Bin(
                BinOp::Pow,
                Box::new(base),
                Box::new(self.unary()?),
            ));
        }
        Ok(base)
    }
    fn postfix(&mut self) -> Result<Expr, ExprError> {
        let (e, unit_allowed) = self.primary()?;
        if unit_allowed {
            if let Tok::Ident(name) = self.peek() {
                if let Some(u) = lookup_unit(name) {
                    self.bump();
                    return Ok(Expr::WithUnit(Box::new(e), u.factor, u.dim));
                }
            }
        }
        Ok(e)
    }
    fn primary(&mut self) -> Result<(Expr, bool), ExprError> {
        let pos = self.pos();
        match self.bump() {
            Tok::Num(v) => Ok((Expr::Num(v), true)),
            Tok::Op("(") => {
                let e = self.expr()?;
                self.expect(")")?;
                Ok((e, true))
            }
            Tok::Ident(name) => {
                if self.eat("(") {
                    let mut args = Vec::new();
                    if !self.eat(")") {
                        loop {
                            args.push(self.expr()?);
                            if self.eat(")") {
                                break;
                            }
                            self.expect(",")?;
                        }
                    }
                    Ok((Expr::Call(name, args), true))
                } else if let Some(u) = lookup_unit(&name) {
                    // A bare unit means "one of that unit": `in` == 1 in.
                    Ok((
                        Expr::WithUnit(Box::new(Expr::Num(1.0)), u.factor, u.dim),
                        false,
                    ))
                } else {
                    Ok((Expr::Var(name), false))
                }
            }
            t => Err(ExprError::Syntax {
                pos,
                msg: format!("unexpected {t:?}"),
            }),
        }
    }
}

/// Numbers only: no unit, no variable, no call.
fn plain(e: &Expr) -> bool {
    match e {
        Expr::Num(_) => true,
        Expr::Neg(a) => plain(a),
        Expr::Bin(_, a, b) => plain(a) && plain(b),
        _ => false,
    }
}

pub fn parse(src: &str) -> Result<Expr, ExprError> {
    let mut p = Parser {
        toks: lex(src)?,
        i: 0,
    };
    let e = p.expr()?;
    if *p.peek() != Tok::End {
        return Err(ExprError::Syntax {
            pos: p.pos(),
            msg: "unexpected trailing input".into(),
        });
    }
    Ok(e)
}

// ---------------------------------------------------------------- evaluation

/// Supplies variable values during evaluation.
pub trait Scope {
    fn get(&self, name: &str) -> Result<Quantity, ExprError>;
}

impl Scope for BTreeMap<String, Quantity> {
    fn get(&self, name: &str) -> Result<Quantity, ExprError> {
        BTreeMap::get(self, name)
            .copied()
            .ok_or_else(|| ExprError::UnknownVariable(name.to_string()))
    }
}

fn truthy(q: Quantity) -> bool {
    q.value != 0.0
}

fn same_dim(op: &'static str, a: Quantity, b: Quantity) -> Result<(), ExprError> {
    if a.dim == b.dim {
        Ok(())
    } else {
        Err(ExprError::Dimension {
            op,
            a: a.dim,
            b: b.dim,
        })
    }
}

pub fn eval(e: &Expr, scope: &dyn Scope) -> Result<Quantity, ExprError> {
    Ok(match e {
        Expr::Num(v) => Quantity::scalar(*v),
        Expr::Var(n) => match n.as_str() {
            "pi" | "PI" => Quantity::scalar(std::f64::consts::PI),
            "true" => Quantity::scalar(1.0),
            "false" => Quantity::scalar(0.0),
            _ => scope.get(n)?,
        },
        Expr::WithUnit(inner, factor, dim) => {
            let q = eval(inner, scope)?;
            Quantity {
                value: q.value * factor,
                dim: q.dim * *dim,
            }
        }
        Expr::Neg(a) => {
            let q = eval(a, scope)?;
            Quantity {
                value: -q.value,
                dim: q.dim,
            }
        }
        Expr::Not(a) => Quantity::scalar(if truthy(eval(a, scope)?) { 0.0 } else { 1.0 }),
        Expr::Ternary(c, a, b) => {
            if truthy(eval(c, scope)?) {
                eval(a, scope)?
            } else {
                eval(b, scope)?
            }
        }
        Expr::Bin(op, a, b) => {
            let x = eval(a, scope)?;
            // Short-circuit logic.
            if *op == BinOp::And && !truthy(x) {
                return Ok(Quantity::scalar(0.0));
            }
            if *op == BinOp::Or && truthy(x) {
                return Ok(Quantity::scalar(1.0));
            }
            let y = eval(b, scope)?;
            let bool_q = |v: bool| Quantity::scalar(if v { 1.0 } else { 0.0 });
            match op {
                BinOp::Add => {
                    same_dim("add", x, y)?;
                    Quantity {
                        value: x.value + y.value,
                        dim: x.dim,
                    }
                }
                BinOp::Sub => {
                    same_dim("subtract", x, y)?;
                    Quantity {
                        value: x.value - y.value,
                        dim: x.dim,
                    }
                }
                BinOp::Mul => Quantity {
                    value: x.value * y.value,
                    dim: x.dim * y.dim,
                },
                BinOp::Div => {
                    if y.value == 0.0 {
                        return Err(ExprError::Invalid("division by zero".into()));
                    }
                    Quantity {
                        value: x.value / y.value,
                        dim: x.dim / y.dim,
                    }
                }
                BinOp::Mod => {
                    same_dim("take modulo of", x, y)?;
                    Quantity {
                        value: x.value % y.value,
                        dim: x.dim,
                    }
                }
                BinOp::Pow => {
                    if !y.dim.is_scalar() {
                        return Err(ExprError::Invalid("exponent must be dimensionless".into()));
                    }
                    if !x.dim.is_scalar() && y.value.fract() != 0.0 {
                        return Err(ExprError::Invalid(
                            "dimensioned base needs an integer exponent".into(),
                        ));
                    }
                    Quantity {
                        value: x.value.powf(y.value),
                        dim: x.dim.pow(y.value as i8),
                    }
                }
                BinOp::Lt | BinOp::Le | BinOp::Gt | BinOp::Ge | BinOp::Eq | BinOp::Ne => {
                    same_dim("compare", x, y)?;
                    bool_q(match op {
                        BinOp::Lt => x.value < y.value,
                        BinOp::Le => x.value <= y.value,
                        BinOp::Gt => x.value > y.value,
                        BinOp::Ge => x.value >= y.value,
                        BinOp::Eq => (x.value - y.value).abs() < 1e-12,
                        _ => (x.value - y.value).abs() >= 1e-12,
                    })
                }
                BinOp::And | BinOp::Or => bool_q(truthy(y)),
            }
        }
        Expr::Call(name, args) => {
            let vals = args
                .iter()
                .map(|a| eval(a, scope))
                .collect::<Result<Vec<_>, _>>()?;
            call(name, &vals)?
        }
    })
}

fn call(name: &str, a: &[Quantity]) -> Result<Quantity, ExprError> {
    let arity = |n: usize| {
        if a.len() == n {
            Ok(())
        } else {
            Err(ExprError::Invalid(format!(
                "{name}() takes {n} argument(s), got {}",
                a.len()
            )))
        }
    };
    // Trig functions take angles; a bare number is treated as degrees.
    let deg = |q: Quantity| -> Result<f64, ExprError> {
        if q.dim == Dim::ANGLE || q.dim.is_scalar() {
            Ok(q.value.to_radians())
        } else {
            Err(ExprError::Invalid(format!("{name}() expects an angle")))
        }
    };
    let scalar = |q: Quantity| -> Result<f64, ExprError> {
        if q.dim.is_scalar() {
            Ok(q.value)
        } else {
            Err(ExprError::Invalid(format!(
                "{name}() expects a dimensionless value"
            )))
        }
    };
    Ok(match name {
        "sin" | "cos" | "tan" => {
            arity(1)?;
            let r = deg(a[0])?;
            Quantity::scalar(match name {
                "sin" => r.sin(),
                "cos" => r.cos(),
                _ => r.tan(),
            })
        }
        "asin" | "acos" | "atan" => {
            arity(1)?;
            let v = scalar(a[0])?;
            Quantity::angle_deg(
                match name {
                    "asin" => v.asin(),
                    "acos" => v.acos(),
                    _ => v.atan(),
                }
                .to_degrees(),
            )
        }
        "atan2" => {
            arity(2)?;
            same_dim("atan2", a[0], a[1])?;
            Quantity::angle_deg(a[0].value.atan2(a[1].value).to_degrees())
        }
        "sqrt" => {
            arity(1)?;
            let d = a[0].dim;
            if d.length % 2 != 0 || d.angle % 2 != 0 {
                return Err(ExprError::Invalid(
                    "sqrt() of a value with odd dimension".into(),
                ));
            }
            Quantity {
                value: a[0].value.sqrt(),
                dim: Dim {
                    length: d.length / 2,
                    angle: d.angle / 2,
                },
            }
        }
        "abs" | "floor" | "ceil" | "round" => {
            arity(1)?;
            let v = a[0].value;
            Quantity {
                value: match name {
                    "abs" => v.abs(),
                    "floor" => v.floor(),
                    "ceil" => v.ceil(),
                    _ => v.round(),
                },
                dim: a[0].dim,
            }
        }
        "min" | "max" => {
            if a.is_empty() {
                return Err(ExprError::Invalid(format!("{name}() needs arguments")));
            }
            let mut best = a[0];
            for q in &a[1..] {
                same_dim(name_static(name), best, *q)?;
                if (name == "min" && q.value < best.value)
                    || (name == "max" && q.value > best.value)
                {
                    best = *q;
                }
            }
            best
        }
        "pow" => {
            arity(2)?;
            let e = scalar(a[1])?;
            Quantity {
                value: a[0].value.powf(e),
                dim: a[0].dim.pow(e as i8),
            }
        }
        "ln" | "log" | "exp" => {
            arity(1)?;
            let v = scalar(a[0])?;
            Quantity::scalar(match name {
                "ln" => v.ln(),
                "log" => v.log10(),
                _ => v.exp(),
            })
        }
        _ => return Err(ExprError::UnknownFunction(name.to_string())),
    })
}

fn name_static(n: &str) -> &'static str {
    if n == "min" {
        "min"
    } else {
        "max"
    }
}

/// Free variable names referenced by an expression (for dependency ordering).
pub fn free_vars(e: &Expr, out: &mut Vec<String>) {
    match e {
        Expr::Var(n) if !matches!(n.as_str(), "pi" | "PI" | "true" | "false") => {
            if !out.contains(n) {
                out.push(n.clone());
            }
        }
        Expr::Var(_) | Expr::Num(_) => {}
        Expr::WithUnit(a, _, _) | Expr::Neg(a) | Expr::Not(a) => free_vars(a, out),
        Expr::Bin(_, a, b) => {
            free_vars(a, out);
            free_vars(b, out);
        }
        Expr::Ternary(c, a, b) => {
            free_vars(c, out);
            free_vars(a, out);
            free_vars(b, out);
        }
        Expr::Call(_, args) => args.iter().for_each(|x| free_vars(x, out)),
    }
}

/// Evaluate a set of named variable expressions that may reference each other.
/// Returns values or the first error per variable; cycles are reported.
pub fn eval_variables(
    defs: &BTreeMap<String, String>,
) -> BTreeMap<String, Result<Quantity, ExprError>> {
    eval_variables_in(defs, &BTreeMap::new())
}

/// A Component's variables with the document's around them: document
/// variables are evaluated among themselves (lexical scope: they never see a
/// Component's own), then `local` ones, which may use them and shadow them.
/// The result holds every visible name.
pub fn eval_scoped_variables(
    document: &BTreeMap<String, String>,
    local: &BTreeMap<String, String>,
) -> BTreeMap<String, Result<Quantity, ExprError>> {
    let outer = eval_variables(document);
    let mut out = eval_variables_in(local, &outer);
    for (k, v) in outer {
        out.entry(k).or_insert(v);
    }
    out
}

/// `defs` evaluated with `outer` (already evaluated) for names they do not define.
fn eval_variables_in(
    defs: &BTreeMap<String, String>,
    outer: &BTreeMap<String, Result<Quantity, ExprError>>,
) -> BTreeMap<String, Result<Quantity, ExprError>> {
    #[derive(Clone, Copy, PartialEq)]
    enum State {
        Visiting,
        Done,
    }
    struct Ctx<'a> {
        defs: &'a BTreeMap<String, String>,
        outer: &'a BTreeMap<String, Result<Quantity, ExprError>>,
        state: BTreeMap<String, State>,
        out: BTreeMap<String, Result<Quantity, ExprError>>,
    }
    fn visit(c: &mut Ctx, name: &str) -> Result<Quantity, ExprError> {
        match c.state.get(name) {
            Some(State::Done) => return c.out[name].clone(),
            Some(State::Visiting) => return Err(ExprError::Cycle(name.to_string())),
            None => {}
        }
        let Some(src) = c.defs.get(name) else {
            return match c.outer.get(name) {
                Some(r) => r.clone(),
                None => Err(ExprError::UnknownVariable(name.to_string())),
            };
        };
        c.state.insert(name.to_string(), State::Visiting);
        let res = parse(src).and_then(|e| {
            let mut deps = Vec::new();
            free_vars(&e, &mut deps);
            let mut local = BTreeMap::new();
            for d in deps {
                local.insert(d.clone(), visit(c, &d)?);
            }
            eval(&e, &local)
        });
        c.state.insert(name.to_string(), State::Done);
        c.out.insert(name.to_string(), res.clone());
        res
    }
    let mut c = Ctx {
        defs,
        outer,
        state: BTreeMap::new(),
        out: BTreeMap::new(),
    };
    for name in defs.keys() {
        let _ = visit(&mut c, name);
    }
    c.out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(s: &str) -> Quantity {
        eval(&parse(s).unwrap(), &BTreeMap::new()).unwrap()
    }

    #[test]
    fn units_and_arithmetic() {
        assert_eq!(ev("5 mm + 1 cm"), Quantity::length_mm(15.0));
        assert_eq!(ev("1in"), Quantity::length_mm(25.4));
        assert_eq!(ev("2 * 3mm").value, 6.0);
        assert_eq!(ev("(1+1) in").value, 50.8);
        assert_eq!(ev("10mm * 2mm").dim, Dim::AREA);
        assert_eq!(ev("sqrt(16 mm * 1 mm)"), Quantity::length_mm(4.0));
        assert_eq!(ev("2^3"), Quantity::scalar(8.0));
        assert_eq!(ev("-2^2").value, -4.0);
        assert!((ev("sin(30deg)").value - 0.5).abs() < 1e-12);
        assert!((ev("atan2(1mm, 1mm)").value - 45.0).abs() < 1e-12);
        assert_eq!(ev("1.5e1"), Quantity::scalar(15.0));
        assert_eq!(ev("3 > 2 ? 1mm : 2mm").value, 1.0);
        assert_eq!(ev("max(1mm, 3mm, 2mm)").value, 3.0);
    }

    #[test]
    fn a_fraction_of_numbers_takes_the_unit_after_it() {
        // Book 3D-26: a helix pitch typed "50/3 mm" was 50 over 3 mm, a length^-1.
        let q = ev("50/3 mm");
        assert_eq!(q.dim, Dim::LENGTH);
        assert!((q.value - 50.0 / 3.0).abs() < 1e-12);
        assert_eq!(ev("1/2 in"), Quantity::length_mm(12.7));
        assert_eq!(ev("-50/2 mm"), Quantity::length_mm(-25.0));
        assert_eq!(ev("2*50/4 mm"), Quantity::length_mm(25.0));
        assert_eq!(ev("50/2 mm + 1 mm"), Quantity::length_mm(26.0));
        assert_eq!(ev("360/8 deg"), ev("45 deg"));
        // A unit on the left keeps the ratio, and so does a variable.
        assert_eq!(ev("100 mm / 4 mm"), Quantity::scalar(25.0));
        assert_eq!(ev("50 mm / 2"), Quantity::length_mm(25.0));
        let vars = BTreeMap::from([("a".to_string(), Quantity::length_mm(9.0))]);
        assert_eq!(
            eval(&parse("a / 3 mm").unwrap(), &vars).unwrap(),
            Quantity::scalar(3.0)
        );
        // A bare unit is not a number: 50 per mm.
        assert_eq!(ev("50 / mm").dim, Dim::LENGTH.pow(-1));
    }

    #[test]
    fn dimension_errors() {
        let e = eval(&parse("1mm + 1deg").unwrap(), &BTreeMap::new());
        assert!(matches!(e, Err(ExprError::Dimension { .. })));
        assert!(parse("1 +").is_err());
        assert!(parse("1 2").is_err());
    }

    #[test]
    fn variables_with_dependencies_and_cycles() {
        let mut d = BTreeMap::new();
        d.insert("bolt_d".into(), "4 mm".into());
        d.insert("head".into(), "bolt_d * 1.8".into());
        d.insert("a".into(), "b + 1mm".into());
        d.insert("b".into(), "a".into());
        let r = eval_variables(&d);
        assert_eq!(r["head"].clone().unwrap(), Quantity::length_mm(7.2));
        assert!(matches!(r["a"], Err(ExprError::Cycle(_))));
    }

    #[test]
    fn document_variables_scope_and_shadowing() {
        let doc = BTreeMap::from([
            ("pitch".to_string(), "31 mm".to_string()),
            ("half".to_string(), "pitch / 2".to_string()),
            ("wall".to_string(), "2 mm".to_string()),
        ]);
        let local = BTreeMap::from([
            ("pitch".to_string(), "40 mm".to_string()),
            ("plate".to_string(), "half * 4 + wall".to_string()),
        ]);
        let r = eval_scoped_variables(&doc, &local);
        // The local name shadows the document's...
        assert_eq!(r["pitch"].clone().unwrap(), Quantity::length_mm(40.0));
        // ...but document variables keep their own scope.
        assert_eq!(r["half"].clone().unwrap(), Quantity::length_mm(15.5));
        assert_eq!(r["plate"].clone().unwrap(), Quantity::length_mm(64.0));
        assert_eq!(r["wall"].clone().unwrap(), Quantity::length_mm(2.0));
        // A document variable cannot see a Component's names.
        let doc = BTreeMap::from([("x".to_string(), "only_local".to_string())]);
        let local = BTreeMap::from([("only_local".to_string(), "1".to_string())]);
        let r = eval_scoped_variables(&doc, &local);
        assert!(matches!(r["x"], Err(ExprError::UnknownVariable(_))));
        assert_eq!(
            eval_scoped_variables(&BTreeMap::new(), &local),
            eval_variables(&local)
        );
    }
}
