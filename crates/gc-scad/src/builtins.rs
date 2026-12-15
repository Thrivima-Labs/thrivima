//! Built-in OpenSCAD functions.

use crate::csg::{cos_deg, sin_deg};
use crate::value::{display, Value};

/// Maximum elements `rands()` may allocate in a single call.
pub const MAX_RANDS: usize = 1_000_000;

/// Call built-in function `name`. `None` means "no such function".
pub fn call(name: &str, pos: &[Value], named: &[(String, Value)]) -> Option<Value> {
    let arg = |i: usize, n: &str| -> Value {
        named
            .iter()
            .find(|(k, _)| k == n)
            .map(|(_, v)| v.clone())
            .or_else(|| pos.get(i).cloned())
            .unwrap_or(Value::Undef)
    };
    let n0 = || arg(0, "x").as_num();
    let num1 = |f: fn(f64) -> f64| -> Value { n0().map_or(Value::Undef, |x| Value::Num(f(x))) };
    Some(match name {
        "abs" => num1(f64::abs),
        "sign" => num1(|x| {
            if x > 0.0 {
                1.0
            } else if x < 0.0 {
                -1.0
            } else {
                0.0
            }
        }),
        "sin" => num1(sin_deg),
        "cos" => num1(cos_deg),
        "tan" => num1(|x| sin_deg(x) / cos_deg(x)),
        "asin" => num1(|x| x.asin().to_degrees()),
        "acos" => num1(|x| x.acos().to_degrees()),
        "atan" => num1(|x| x.atan().to_degrees()),
        "atan2" => match (arg(0, "y").as_num(), arg(1, "x").as_num()) {
            (Some(y), Some(x)) => Value::Num(y.atan2(x).to_degrees()),
            _ => Value::Undef,
        },
        "floor" => num1(f64::floor),
        "ceil" => num1(f64::ceil),
        "round" => num1(f64::round),
        "ln" => num1(f64::ln),
        "log" => match (
            pos.first().and_then(Value::as_num),
            pos.get(1).and_then(Value::as_num),
        ) {
            (Some(b), Some(x)) => Value::Num(x.ln() / b.ln()),
            (Some(x), None) => Value::Num(x.log10()),
            _ => Value::Undef,
        },
        "exp" => num1(f64::exp),
        "sqrt" => num1(f64::sqrt),
        "pow" => match (arg(0, "base").as_num(), arg(1, "exponent").as_num()) {
            (Some(a), Some(b)) => Value::Num(a.powf(b)),
            _ => Value::Undef,
        },
        "min" | "max" => {
            let list: Vec<f64> = if pos.len() == 1 {
                pos[0]
                    .iter_values()
                    .iter()
                    .filter_map(Value::as_num)
                    .collect()
            } else {
                pos.iter().filter_map(Value::as_num).collect()
            };
            if list.is_empty() {
                Value::Undef
            } else if name == "min" {
                Value::Num(list.iter().copied().fold(f64::INFINITY, f64::min))
            } else {
                Value::Num(list.iter().copied().fold(f64::NEG_INFINITY, f64::max))
            }
        }
        "norm" => match arg(0, "v") {
            Value::Vec(v) => {
                let mut s = 0.0;
                for x in v.iter() {
                    match x.as_num() {
                        Some(x) => s += x * x,
                        None => return Some(Value::Undef),
                    }
                }
                Value::Num(s.sqrt())
            }
            _ => Value::Undef,
        },
        "cross" => {
            let av = arg(0, "a");
            let bv = arg(1, "b");
            match (av.as_vec(), bv.as_vec()) {
                (Some(a), Some(b)) if a.len() == b.len() && (a.len() == 2 || a.len() == 3) => {
                    let nums =
                        |v: &[Value]| -> Option<Vec<f64>> { v.iter().map(Value::as_num).collect() };
                    match (nums(a), nums(b)) {
                        (Some(a), Some(b)) if a.len() == 2 => Value::Num(a[0] * b[1] - a[1] * b[0]),
                        (Some(a), Some(b)) => Value::vec(vec![
                            Value::Num(a[1] * b[2] - a[2] * b[1]),
                            Value::Num(a[2] * b[0] - a[0] * b[2]),
                            Value::Num(a[0] * b[1] - a[1] * b[0]),
                        ]),
                        _ => Value::Undef,
                    }
                }
                _ => Value::Undef,
            }
        }
        "len" => match arg(0, "x") {
            Value::Vec(v) => Value::Num(v.len() as f64),
            Value::Str(s) => Value::Num(s.chars().count() as f64),
            _ => Value::Undef,
        },
        "concat" => {
            let mut out = Vec::new();
            for v in pos {
                match v {
                    Value::Vec(items) => out.extend(items.iter().cloned()),
                    other => out.push(other.clone()),
                }
            }
            Value::vec(out)
        }
        "str" => Value::str(&pos.iter().map(|v| display(v, false)).collect::<String>()),
        "chr" => {
            let mut s = String::new();
            for v in pos {
                for x in v.iter_values() {
                    if let Some(c) = x
                        .as_num()
                        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= u32::MAX as f64)
                        .and_then(|n| char::from_u32(n as u32))
                    {
                        s.push(c);
                    }
                }
            }
            Value::str(&s)
        }
        "ord" => match arg(0, "c") {
            Value::Str(s) if s.chars().count() == 1 => {
                Value::Num(s.chars().next().map_or(0, |c| c as u32) as f64)
            }
            _ => Value::Undef,
        },
        "lookup" => {
            let (Some(key), Value::Vec(table)) = (arg(0, "key").as_num(), arg(1, "table")) else {
                return Some(Value::Undef);
            };
            let rows: Vec<(f64, f64)> = table
                .iter()
                .filter_map(|r| r.as_vec2().map(|p| (p[0], p[1])))
                .collect();
            if rows.is_empty() {
                return Some(Value::Undef);
            }
            let (lo, hi) = rows.iter().fold((rows[0], rows[0]), |(lo, hi), &r| {
                (
                    if r.0 < lo.0 { r } else { lo },
                    if r.0 > hi.0 { r } else { hi },
                )
            });
            if key <= lo.0 {
                return Some(Value::Num(lo.1));
            }
            if key >= hi.0 {
                return Some(Value::Num(hi.1));
            }
            let below = rows
                .iter()
                .filter(|r| r.0 <= key)
                .max_by(|a, b| a.0.total_cmp(&b.0))
                .copied()
                .unwrap_or(lo);
            let above = rows
                .iter()
                .filter(|r| r.0 >= key)
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .copied()
                .unwrap_or(hi);
            if above.0 == below.0 {
                Value::Num(below.1)
            } else {
                Value::Num(below.1 + (key - below.0) / (above.0 - below.0) * (above.1 - below.1))
            }
        }
        "search" => search(
            &arg(0, "match_value"),
            &arg(1, "string_or_vector"),
            arg(2, "num_returns_per_match"),
            arg(3, "index_col_num"),
        ),
        "rands" => {
            let (Some(lo), Some(hi), Some(n)) = (
                arg(0, "min_value").as_num(),
                arg(1, "max_value").as_num(),
                arg(2, "value_count").as_num(),
            ) else {
                return Some(Value::Undef);
            };
            if !n.is_finite() || !lo.is_finite() || !hi.is_finite() {
                return Some(Value::Undef);
            }
            let count = if n <= 0.0 {
                0
            } else {
                (n as usize).min(MAX_RANDS)
            };
            // Deterministic: same seed → same model, which keeps rebuilds cacheable.
            let mut state = arg(3, "seed_value")
                .as_num()
                .map_or(0x9E37_79B9_7F4A_7C15u64, |s| {
                    s.to_bits() ^ 0x2545_F491_4F6C_DD1D
                });
            let out = (0..count)
                .map(|_| {
                    state ^= state << 13;
                    state ^= state >> 7;
                    state ^= state << 17;
                    Value::Num(lo + (state >> 11) as f64 / (1u64 << 53) as f64 * (hi - lo))
                })
                .collect();
            Value::vec(out)
        }
        "version" => Value::vec(vec![Value::Num(2021.0), Value::Num(1.0), Value::Num(0.0)]),
        "version_num" => Value::Num(20210100.0),
        "is_undef" => Value::Bool(matches!(arg(0, "x"), Value::Undef)),
        "is_bool" => Value::Bool(matches!(arg(0, "x"), Value::Bool(_))),
        "is_num" => Value::Bool(matches!(arg(0, "x"), Value::Num(n) if !n.is_nan())),
        "is_string" => Value::Bool(matches!(arg(0, "x"), Value::Str(_))),
        "is_list" => Value::Bool(matches!(arg(0, "x"), Value::Vec(_))),
        "is_function" => Value::Bool(matches!(arg(0, "x"), Value::Func(_))),
        _ => return None,
    })
}

fn search(needle: &Value, hay: &Value, num: Value, col: Value) -> Value {
    let num = num.as_num().map_or(1, |n| n.max(0.0) as usize);
    let col = col.as_num().map_or(0, |n| n.max(0.0) as usize);
    let items: Vec<Value> = hay.iter_values();
    let key_of = |v: &Value| -> Value {
        match v {
            Value::Vec(row) => row.get(col).cloned().unwrap_or(Value::Undef),
            other => other.clone(),
        }
    };
    let find = |n: &Value| -> Value {
        let hits: Vec<Value> = items
            .iter()
            .enumerate()
            .filter(|(_, it)| key_of(it) == *n)
            .map(|(i, _)| Value::Num(i as f64))
            .collect();
        if num == 1 {
            hits.into_iter()
                .next()
                .unwrap_or_else(|| Value::vec(Vec::new()))
        } else if num == 0 {
            Value::vec(hits)
        } else {
            Value::vec(hits.into_iter().take(num).collect())
        }
    };
    match needle {
        Value::Num(_) => {
            let r = find(needle);
            match r {
                Value::Vec(_) => r,
                single => Value::vec(vec![single]),
            }
        }
        Value::Str(s) => {
            // Each character searched separately.
            let parts: Vec<Value> = s
                .chars()
                .map(|c| find(&Value::str(&c.to_string())))
                .collect();
            if num == 1 {
                Value::vec(
                    parts
                        .into_iter()
                        .filter(|v| !matches!(v, Value::Vec(x) if x.is_empty()))
                        .collect(),
                )
            } else {
                Value::vec(parts)
            }
        }
        Value::Vec(list) => Value::vec(list.iter().map(find).collect()),
        _ => Value::Undef,
    }
}
