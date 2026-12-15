//! A tiny arithmetic formula language for computed BOM columns.
//!
//! ```text
//! expr    := term (('+' | '-') term)*
//! term    := unary (('*' | '/') unary)*
//! unary   := '-' unary | power
//! power   := atom ('^' unary)?
//! atom    := number | ident | ident '(' args ')' | '(' expr ')'
//! ident   := [A-Za-z_][A-Za-z0-9_.]*
//! ```
//!
//! Functions: `round(x[, digits])`, `floor`, `ceil`, `abs`, `min(…)`,
//! `max(…)`, `sum(…)`. Identifiers resolve to numeric values (properties,
//! `qty`, earlier columns); a missing value makes the result missing (an
//! empty cell), so `qty * cost` stays blank for parts without a cost.

use std::fmt;

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Num(f64),
    Var(String),
    Neg(Box<Expr>),
    Bin(Op, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("formula error at {pos}: {msg}")]
pub struct FormulaError {
    pub pos: usize,
    pub msg: String,
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Ident(String),
    Sym(char),
}

fn lex(src: &str) -> Result<Vec<(usize, Tok)>, FormulaError> {
    let b: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < b.len() {
        let c = b[i];
        if c.is_whitespace() {
            i += 1;
        } else if c.is_ascii_digit()
            || (c == '.' && b.get(i + 1).is_some_and(|d| d.is_ascii_digit()))
        {
            let s = i;
            while i < b.len() && (b[i].is_ascii_digit() || b[i] == '.') {
                i += 1;
            }
            if i < b.len() && (b[i] == 'e' || b[i] == 'E') {
                let save = i;
                i += 1;
                if i < b.len() && (b[i] == '+' || b[i] == '-') {
                    i += 1;
                }
                if i < b.len() && b[i].is_ascii_digit() {
                    while i < b.len() && b[i].is_ascii_digit() {
                        i += 1;
                    }
                } else {
                    i = save;
                }
            }
            let text: String = b[s..i].iter().collect();
            let v = text.parse().map_err(|_| FormulaError {
                pos: s,
                msg: format!("bad number `{text}`"),
            })?;
            out.push((s, Tok::Num(v)));
        } else if c.is_alphabetic() || c == '_' {
            let s = i;
            while i < b.len() && (b[i].is_alphanumeric() || b[i] == '_' || b[i] == '.') {
                i += 1;
            }
            out.push((s, Tok::Ident(b[s..i].iter().collect())));
        } else if "+-*/^(),".contains(c) {
            out.push((i, Tok::Sym(c)));
            i += 1;
        } else {
            return Err(FormulaError {
                pos: i,
                msg: format!("unexpected `{c}`"),
            });
        }
    }
    Ok(out)
}

struct Parser {
    toks: Vec<(usize, Tok)>,
    i: usize,
    len: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.i).map(|t| &t.1)
    }
    fn pos(&self) -> usize {
        self.toks.get(self.i).map(|t| t.0).unwrap_or(self.len)
    }
    fn err<T>(&self, msg: impl Into<String>) -> Result<T, FormulaError> {
        Err(FormulaError {
            pos: self.pos(),
            msg: msg.into(),
        })
    }
    fn eat(&mut self, c: char) -> bool {
        if self.peek() == Some(&Tok::Sym(c)) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn expr(&mut self) -> Result<Expr, FormulaError> {
        let mut l = self.term()?;
        loop {
            let op = if self.eat('+') {
                Op::Add
            } else if self.eat('-') {
                Op::Sub
            } else {
                return Ok(l);
            };
            l = Expr::Bin(op, Box::new(l), Box::new(self.term()?));
        }
    }
    fn term(&mut self) -> Result<Expr, FormulaError> {
        let mut l = self.unary()?;
        loop {
            let op = if self.eat('*') {
                Op::Mul
            } else if self.eat('/') {
                Op::Div
            } else {
                return Ok(l);
            };
            l = Expr::Bin(op, Box::new(l), Box::new(self.unary()?));
        }
    }
    fn unary(&mut self) -> Result<Expr, FormulaError> {
        if self.eat('-') {
            return Ok(Expr::Neg(Box::new(self.unary()?)));
        }
        if self.eat('+') {
            return self.unary();
        }
        let base = self.atom()?;
        if self.eat('^') {
            return Ok(Expr::Bin(Op::Pow, Box::new(base), Box::new(self.unary()?)));
        }
        Ok(base)
    }
    fn atom(&mut self) -> Result<Expr, FormulaError> {
        match self.peek().cloned() {
            Some(Tok::Num(v)) => {
                self.i += 1;
                Ok(Expr::Num(v))
            }
            Some(Tok::Ident(name)) => {
                self.i += 1;
                if self.eat('(') {
                    let mut args = Vec::new();
                    if !self.eat(')') {
                        loop {
                            args.push(self.expr()?);
                            if self.eat(')') {
                                break;
                            }
                            if !self.eat(',') {
                                return self.err("expected `,` or `)`");
                            }
                        }
                    }
                    check_call(&name, args.len()).map_err(|msg| FormulaError {
                        pos: self.pos(),
                        msg,
                    })?;
                    Ok(Expr::Call(name, args))
                } else {
                    Ok(Expr::Var(name))
                }
            }
            Some(Tok::Sym('(')) => {
                self.i += 1;
                let e = self.expr()?;
                if !self.eat(')') {
                    return self.err("expected `)`");
                }
                Ok(e)
            }
            Some(t) => self.err(format!("unexpected {t:?}")),
            None => self.err("unexpected end of formula"),
        }
    }
}

fn check_call(name: &str, n: usize) -> Result<(), String> {
    let ok = match name {
        "round" => n == 1 || n == 2,
        "floor" | "ceil" | "abs" => n == 1,
        "min" | "max" | "sum" => n >= 1,
        _ => return Err(format!("unknown function `{name}`")),
    };
    if ok {
        Ok(())
    } else {
        Err(format!("wrong number of arguments to `{name}`"))
    }
}

pub fn parse(src: &str) -> Result<Expr, FormulaError> {
    let mut p = Parser {
        toks: lex(src)?,
        i: 0,
        len: src.len(),
    };
    let e = p.expr()?;
    if p.i != p.toks.len() {
        return p.err("unexpected trailing input");
    }
    Ok(e)
}

/// Evaluate with a variable resolver; `None` = a missing value.
pub fn eval(e: &Expr, var: &dyn Fn(&str) -> Option<f64>) -> Option<f64> {
    Some(match e {
        Expr::Num(v) => *v,
        Expr::Var(n) => var(n)?,
        Expr::Neg(a) => -eval(a, var)?,
        Expr::Bin(op, a, b) => {
            let (a, b) = (eval(a, var)?, eval(b, var)?);
            match op {
                Op::Add => a + b,
                Op::Sub => a - b,
                Op::Mul => a * b,
                Op::Div => {
                    if b == 0.0 {
                        return None;
                    }
                    a / b
                }
                Op::Pow => a.powf(b),
            }
        }
        Expr::Call(f, args) => {
            let vals: Option<Vec<f64>> = args.iter().map(|a| eval(a, var)).collect();
            let v = vals?;
            match f.as_str() {
                "round" => {
                    let d = v.get(1).copied().unwrap_or(0.0).round() as i32;
                    let m = 10f64.powi(d);
                    (v[0] * m).round() / m
                }
                "floor" => v[0].floor(),
                "ceil" => v[0].ceil(),
                "abs" => v[0].abs(),
                "min" => v.iter().copied().fold(f64::INFINITY, f64::min),
                "max" => v.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                "sum" => v.iter().sum(),
                _ => return None,
            }
        }
    })
    .filter(|v| v.is_finite())
}

/// Identifiers referenced by a formula.
pub fn variables(e: &Expr, out: &mut Vec<String>) {
    match e {
        Expr::Num(_) => {}
        Expr::Var(n) => {
            if !out.contains(n) {
                out.push(n.clone());
            }
        }
        Expr::Neg(a) => variables(a, out),
        Expr::Bin(_, a, b) => {
            variables(a, out);
            variables(b, out);
        }
        Expr::Call(_, args) => args.iter().for_each(|a| variables(a, out)),
    }
}

impl fmt::Display for Op {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let c = match self {
            Op::Add => '+',
            Op::Sub => '-',
            Op::Mul => '*',
            Op::Div => '/',
            Op::Pow => '^',
        };
        write!(f, "{c}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(s: &str) -> Option<f64> {
        let e = parse(s).unwrap();
        eval(&e, &|n| match n {
            "qty" => Some(3.0),
            "cost" => Some(1.25),
            "mass" => Some(0.0333),
            _ => None,
        })
    }

    #[test]
    fn arithmetic_and_functions() {
        assert_eq!(ev("qty * cost"), Some(3.75));
        assert_eq!(ev("1 + 2 * 3 - 4 / 2"), Some(5.0));
        assert_eq!(ev("-(1 + 2) ^ 2"), Some(-9.0));
        assert_eq!(ev("2 ^ 3 ^ 2"), Some(512.0));
        assert_eq!(ev("round(qty * mass, 2)"), Some(0.1));
        assert_eq!(ev("round(2.5)"), Some(3.0));
        assert_eq!(ev("sum(1, 2, qty)"), Some(6.0));
        assert_eq!(ev("max(1, qty, 2) + min(4, 5)"), Some(7.0));
        assert_eq!(ev("1.5e2 + .5"), Some(150.5));
        assert_eq!(ev("qty * missing"), None);
        assert_eq!(ev("1 / 0"), None);
    }

    #[test]
    fn errors() {
        assert!(parse("1 +").is_err());
        assert!(parse("foo(1)").is_err());
        assert!(parse("round(1, 2, 3)").is_err());
        assert!(parse("(1").is_err());
        assert!(parse("1 2").is_err());
        assert!(parse("a $ b").is_err());
    }
}
