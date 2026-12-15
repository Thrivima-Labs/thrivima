//! Runtime values and their operators (OpenSCAD semantics).

use crate::ast::FunctionDef;
use std::fmt::Write as _;
use std::rc::Rc;

#[derive(Clone, Debug)]
pub enum Value {
    Undef,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    Vec(Rc<Vec<Value>>),
    Range { start: f64, step: f64, end: f64 },
    Func(Rc<Closure>),
}

#[derive(Debug)]
pub struct Closure {
    pub def: Rc<FunctionDef>,
    pub env: crate::eval::Env,
    pub src: Option<crate::eval::LibSrc>,
}

impl PartialEq for Value {
    fn eq(&self, o: &Value) -> bool {
        match (self, o) {
            (Value::Undef, Value::Undef) => true,
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Num(a), Value::Num(b)) => a == b,
            (Value::Str(a), Value::Str(b)) => a == b,
            (Value::Vec(a), Value::Vec(b)) => a == b,
            (
                Value::Range {
                    start: a,
                    step: b,
                    end: c,
                },
                Value::Range {
                    start: d,
                    step: e,
                    end: f,
                },
            ) => a == d && b == e && c == f,
            (Value::Func(a), Value::Func(b)) => Rc::ptr_eq(a, b),
            _ => false,
        }
    }
}

impl Value {
    pub fn vec(v: Vec<Value>) -> Value {
        Value::Vec(Rc::new(v))
    }
    pub fn str(s: &str) -> Value {
        Value::Str(Rc::from(s))
    }

    pub fn truthy(&self) -> bool {
        match self {
            Value::Undef => false,
            Value::Bool(b) => *b,
            Value::Num(n) => *n != 0.0 && !n.is_nan(),
            Value::Str(s) => !s.is_empty(),
            Value::Vec(v) => !v.is_empty(),
            Value::Range { .. } | Value::Func(_) => true,
        }
    }

    pub fn as_num(&self) -> Option<f64> {
        match self {
            Value::Num(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> bool {
        self.truthy()
    }

    pub fn as_vec(&self) -> Option<&[Value]> {
        match self {
            Value::Vec(v) => Some(v),
            _ => None,
        }
    }

    /// `[x, y, z]` with missing components defaulting to `fill`.
    pub fn as_vec3(&self, fill: f64) -> Option<[f64; 3]> {
        let v = self.as_vec()?;
        let mut out = [fill; 3];
        for (i, x) in v.iter().take(3).enumerate() {
            out[i] = x.as_num()?;
        }
        Some(out)
    }

    pub fn as_vec2(&self) -> Option<[f64; 2]> {
        let v = self.as_vec()?;
        Some([v.first()?.as_num()?, v.get(1)?.as_num()?])
    }

    /// Iterate like OpenSCAD `for`: vectors by element, ranges by step, strings by char.
    pub fn iter_values(&self) -> Vec<Value> {
        match self {
            Value::Vec(v) => v.as_ref().clone(),
            Value::Range { start, step, end } => {
                range_values(*start, *step, *end).map(Value::Num).collect()
            }
            Value::Str(s) => s.chars().map(|c| Value::str(&c.to_string())).collect(),
            Value::Undef => Vec::new(),
            other => vec![other.clone()],
        }
    }

    pub fn type_name(&self) -> &'static str {
        match self {
            Value::Undef => "undef",
            Value::Bool(_) => "bool",
            Value::Num(_) => "number",
            Value::Str(_) => "string",
            Value::Vec(_) => "vector",
            Value::Range { .. } => "range",
            Value::Func(_) => "function",
        }
    }
}

/// Values of an inclusive range with float tolerance; empty for bad steps.
pub fn range_values(start: f64, step: f64, end: f64) -> impl Iterator<Item = f64> {
    let valid = step != 0.0
        && step.is_finite()
        && start.is_finite()
        && end.is_finite()
        && (end - start) * step >= 0.0;
    let n = if valid {
        (((end - start) / step) + 1e-9).floor() as i64 + 1
    } else {
        0
    };
    let n = n.clamp(0, 10_000_000);
    (0..n).map(move |i| start + step * i as f64)
}

// ---------------------------------------------------------------- formatting

/// OpenSCAD number formatting: 6 significant digits; plain notation for
/// exponents in [-5, 6), otherwise `1.5e-6` / `1e+21` (no exponent padding).
pub fn fmt_num(v: f64) -> String {
    if v.is_nan() {
        return "nan".into();
    }
    if v.is_infinite() {
        return if v > 0.0 { "inf".into() } else { "-inf".into() };
    }
    if v == 0.0 {
        return if v.is_sign_negative() {
            "-0".into()
        } else {
            "0".into()
        };
    }
    let exp = v.abs().log10().floor() as i32;
    // Rounding can bump the exponent (e.g. 999999.7 → 1e+06).
    let rounded: f64 = format!("{:.5e}", v).parse().unwrap_or(v);
    let exp = if rounded.abs() >= 10f64.powi(exp + 1) {
        exp + 1
    } else {
        exp
    };
    if (-5..6).contains(&exp) {
        let decimals = (5 - exp).max(0) as usize;
        trim_zeros(format!("{:.*}", decimals, v))
    } else {
        let s = format!("{:.5e}", v);
        let (mant, e) = s.split_once('e').unwrap_or((&s, "0"));
        let e: i32 = e.parse().unwrap_or(0);
        format!(
            "{}e{}{}",
            trim_zeros(mant.to_string()),
            if e < 0 { '-' } else { '+' },
            e.abs()
        )
    }
}

fn trim_zeros(s: String) -> String {
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        s
    }
}

impl std::fmt::Display for Value {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&display(self, false))
    }
}

/// `quote_strings`: strings nested inside vectors are shown quoted.
pub fn display(v: &Value, quote_strings: bool) -> String {
    match v {
        Value::Undef => "undef".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(n) => fmt_num(*n),
        Value::Str(s) => {
            if quote_strings {
                format!("\"{s}\"")
            } else {
                s.to_string()
            }
        }
        Value::Vec(items) => {
            let mut s = String::from("[");
            for (i, x) in items.iter().enumerate() {
                if i > 0 {
                    s.push_str(", ");
                }
                s.push_str(&display(x, true));
            }
            s.push(']');
            s
        }
        Value::Range { start, step, end } => {
            let mut s = String::new();
            let _ = write!(
                s,
                "[{} : {} : {}]",
                fmt_num(*start),
                fmt_num(*step),
                fmt_num(*end)
            );
            s
        }
        Value::Func(_) => "function".into(),
    }
}

// ---------------------------------------------------------------- operators

fn is_num_vec(v: &[Value]) -> bool {
    v.iter().all(|x| matches!(x, Value::Num(_)))
}

fn zip(a: &[Value], b: &[Value], f: fn(&Value, &Value) -> Value) -> Value {
    if a.len() != b.len() {
        return Value::Undef;
    }
    Value::vec(a.iter().zip(b).map(|(x, y)| f(x, y)).collect())
}

pub fn add(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Value::Num(x + y),
        (Value::Vec(x), Value::Vec(y)) => zip(x, y, add),
        _ => Value::Undef,
    }
}

pub fn sub(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Value::Num(x - y),
        (Value::Vec(x), Value::Vec(y)) => zip(x, y, sub),
        _ => Value::Undef,
    }
}

pub fn neg(a: &Value) -> Value {
    match a {
        Value::Num(x) => Value::Num(-x),
        Value::Vec(v) => Value::vec(v.iter().map(neg).collect()),
        _ => Value::Undef,
    }
}

fn dot(a: &[Value], b: &[Value]) -> Value {
    if a.len() != b.len() || !is_num_vec(a) || !is_num_vec(b) {
        return Value::Undef;
    }
    Value::Num(
        a.iter()
            .zip(b)
            .map(|(x, y)| x.as_num().unwrap_or(0.0) * y.as_num().unwrap_or(0.0))
            .sum(),
    )
}

pub fn mul(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Value::Num(x * y),
        (Value::Num(_), Value::Vec(v)) => Value::vec(v.iter().map(|e| mul(a, e)).collect()),
        (Value::Vec(v), Value::Num(_)) => Value::vec(v.iter().map(|e| mul(e, b)).collect()),
        (Value::Vec(x), Value::Vec(y)) => {
            let x_mat = !x.is_empty() && x.iter().all(|r| matches!(r, Value::Vec(_)));
            let y_mat = !y.is_empty() && y.iter().all(|r| matches!(r, Value::Vec(_)));
            match (x_mat, y_mat) {
                (false, false) => dot(x, y),
                (true, false) => {
                    // matrix * vector
                    Value::vec(
                        x.iter()
                            .map(|row| dot(row.as_vec().unwrap_or(&[]), y))
                            .collect(),
                    )
                }
                (false, true) => {
                    // vector * matrix
                    if x.len() != y.len() {
                        return Value::Undef;
                    }
                    let cols = y[0].as_vec().map_or(0, <[Value]>::len);
                    Value::vec(
                        (0..cols)
                            .map(|j| {
                                let col: Vec<Value> = y
                                    .iter()
                                    .map(|r| {
                                        r.as_vec()
                                            .and_then(|r| r.get(j))
                                            .cloned()
                                            .unwrap_or(Value::Undef)
                                    })
                                    .collect();
                                dot(x, &col)
                            })
                            .collect(),
                    )
                }
                (true, true) => Value::vec(x.iter().map(|row| mul(row, b)).collect()),
            }
        }
        _ => Value::Undef,
    }
}

pub fn div(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Value::Num(x / y),
        (Value::Vec(v), Value::Num(_)) => Value::vec(v.iter().map(|e| div(e, b)).collect()),
        (Value::Num(_), Value::Vec(v)) => Value::vec(v.iter().map(|e| div(a, e)).collect()),
        _ => Value::Undef,
    }
}

pub fn modulo(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Value::Num(x % y),
        _ => Value::Undef,
    }
}

pub fn pow(a: &Value, b: &Value) -> Value {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => Value::Num(x.powf(*y)),
        _ => Value::Undef,
    }
}

pub fn compare(a: &Value, b: &Value) -> Option<std::cmp::Ordering> {
    match (a, b) {
        (Value::Num(x), Value::Num(y)) => x.partial_cmp(y),
        (Value::Str(x), Value::Str(y)) => Some(x.cmp(y)),
        (Value::Bool(x), Value::Bool(y)) => Some(x.cmp(y)),
        _ => None,
    }
}

pub fn index(a: &Value, i: &Value) -> Value {
    let Some(i) = i.as_num() else {
        return Value::Undef;
    };
    if i.is_nan() || i < 0.0 {
        return Value::Undef;
    }
    let i = i as usize;
    match a {
        Value::Vec(v) => v.get(i).cloned().unwrap_or(Value::Undef),
        Value::Str(s) => s
            .chars()
            .nth(i)
            .map_or(Value::Undef, |c| Value::str(&c.to_string())),
        Value::Range { start, step, end } => range_values(*start, *step, *end)
            .nth(i)
            .map_or(Value::Undef, Value::Num),
        _ => Value::Undef,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_formatting_matches_printf_g() {
        assert_eq!(fmt_num(1.0), "1");
        assert_eq!(fmt_num(-2.5), "-2.5");
        assert_eq!(fmt_num(1.0 / 3.0), "0.333333");
        assert_eq!(fmt_num(123456.0), "123456");
        assert_eq!(fmt_num(1234567.0), "1.23457e+6");
        assert_eq!(fmt_num(1e6), "1e+6");
        assert_eq!(fmt_num(0.0001), "0.0001");
        assert_eq!(fmt_num(0.00002), "0.00002");
        assert_eq!(fmt_num(0.0000015), "1.5e-6");
        assert_eq!(fmt_num(1e21), "1e+21");
        assert_eq!(fmt_num(999999.7), "1e+6");
        assert_eq!(fmt_num(0.1 + 0.2), "0.3");
    }

    #[test]
    fn vector_math() {
        let v = |xs: &[f64]| Value::vec(xs.iter().map(|&x| Value::Num(x)).collect());
        assert_eq!(add(&v(&[1., 2.]), &v(&[3., 4.])), v(&[4., 6.]));
        assert_eq!(mul(&v(&[1., 2., 3.]), &v(&[4., 5., 6.])), Value::Num(32.0));
        let m = Value::vec(vec![v(&[1., 0.]), v(&[0., 2.])]);
        assert_eq!(mul(&m, &v(&[3., 4.])), v(&[3., 8.]));
        assert_eq!(mul(&v(&[3., 4.]), &m), v(&[3., 8.]));
        assert_eq!(add(&v(&[1.]), &v(&[1., 2.])), Value::Undef);
        assert_eq!(range_values(0.0, 0.1, 1.0).count(), 11);
    }
}
