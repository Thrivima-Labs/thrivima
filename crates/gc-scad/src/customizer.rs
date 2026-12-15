//! OpenSCAD Customizer: top-level assignments with annotation comments become
//! UI parameters.
//!
//! ```text
//! /* [Size] */          ← group (tab)
//! width = 20;  // [10:1:50]      slider min:step:max
//! shape = "box"; // [box, round] dropdown
//! label = "A"; // 8              max length (text) / step (number)
//! /* [Hidden] */         ← parameters below are not shown
//! ```
//! Parsing stops at the first module or function definition, matching OpenSCAD.

use crate::ast::{Expr, Stmt, UnOp, VecElem};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Param {
    pub name: String,
    pub group: String,
    pub description: String,
    pub default: serde_json::Value,
    #[serde(flatten)]
    pub widget: Widget,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "widget", rename_all = "snake_case")]
pub enum Widget {
    Number {
        min: Option<f64>,
        max: Option<f64>,
        step: Option<f64>,
    },
    Slider {
        min: f64,
        max: f64,
        step: f64,
    },
    Checkbox,
    Text {
        max_length: Option<usize>,
    },
    Dropdown {
        options: Vec<DropdownOption>,
    },
    Vector {
        min: Option<f64>,
        max: Option<f64>,
        step: Option<f64>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DropdownOption {
    pub value: serde_json::Value,
    pub label: String,
}

fn literal(e: &Expr) -> Option<serde_json::Value> {
    use serde_json::json;
    Some(match e {
        Expr::Num(n) => json!(n),
        Expr::Str(s) => json!(s),
        Expr::Bool(b) => json!(b),
        Expr::Unary(UnOp::Neg, inner) => match inner.as_ref() {
            Expr::Num(n) => json!(-n),
            _ => return None,
        },
        Expr::Vector(items) => {
            let mut out = Vec::new();
            for it in items {
                match it {
                    VecElem::Expr(x) => match literal(x)? {
                        v @ serde_json::Value::Number(_) => out.push(v),
                        _ => return None,
                    },
                    _ => return None,
                }
            }
            if out.is_empty() || out.len() > 4 {
                return None;
            }
            serde_json::Value::Array(out)
        }
        _ => return None,
    })
}

pub fn extract(src: &str, stmts: &[Stmt]) -> Vec<Param> {
    let mut out = Vec::new();
    let mut last_end = 0usize;
    let mut group = String::from("Parameters");
    for s in stmts {
        let Stmt::Assign {
            name,
            expr,
            pos,
            end,
        } = s
        else {
            if matches!(s, Stmt::ModuleDef(_) | Stmt::FunctionDef(_)) {
                break;
            }
            continue;
        };
        // Group markers between the previous statement and this one.
        let between = &src[last_end.min(src.len())..(*pos).min(src.len())];
        if let Some(g) = last_group_marker(between) {
            group = g;
        }
        last_end = *end;
        if group.eq_ignore_ascii_case("hidden") {
            continue;
        }
        let Some(default) = literal(expr) else {
            continue;
        };
        let line_end = src[*end..].find('\n').map_or(src.len(), |k| end + k);
        let trailing = src[*end..line_end].trim_start_matches(';').trim();
        let spec = trailing.strip_prefix("//").map(str::trim);
        // Description: the `//` comment line directly above.
        let description = src[..*pos]
            .trim_end()
            .rsplit('\n')
            .next()
            .and_then(|l| l.trim().strip_prefix("//"))
            .map(|d| d.trim().to_string())
            .unwrap_or_default();
        if let Some(widget) = widget_for(&default, spec) {
            out.push(Param {
                name: name.clone(),
                group: group.clone(),
                description,
                default,
                widget,
            });
        }
    }
    out
}

fn last_group_marker(text: &str) -> Option<String> {
    let mut found = None;
    let mut rest = text;
    while let Some(i) = rest.find("/*") {
        let after = &rest[i + 2..];
        let Some(j) = after.find("*/") else { break };
        let inner = after[..j].trim();
        if let Some(g) = inner.strip_prefix('[').and_then(|x| x.strip_suffix(']')) {
            found = Some(g.trim().to_string());
        }
        rest = &after[j + 2..];
    }
    found
}

fn parse_num(s: &str) -> Option<f64> {
    s.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

fn widget_for(default: &serde_json::Value, spec: Option<&str>) -> Option<Widget> {
    let bracket = spec
        .and_then(|s| s.strip_prefix('['))
        .and_then(|s| s.split(']').next());
    match default {
        serde_json::Value::Bool(_) => Some(Widget::Checkbox),
        serde_json::Value::Number(_) => {
            if let Some(b) = bracket {
                let parts: Vec<&str> = b.split(':').collect();
                if (parts.len() == 2 || parts.len() == 3)
                    && parts.iter().all(|p| parse_num(p).is_some())
                {
                    let n: Vec<f64> = parts.iter().filter_map(|p| parse_num(p)).collect();
                    let slider = match n.len() {
                        2 if n[0] < n[1] => Some(Widget::Slider {
                            min: n[0],
                            max: n[1],
                            step: 1.0,
                        }),
                        3 if n[0] < n[2] && n[1] > 0.0 => Some(Widget::Slider {
                            min: n[0],
                            step: n[1],
                            max: n[2],
                        }),
                        _ => None,
                    };
                    if let Some(w) = slider {
                        return Some(w);
                    }
                }
                if b.contains(',') {
                    return Some(Widget::Dropdown {
                        options: options(b, false),
                    });
                }
                if let Some(max) = parse_num(b).filter(|&m| m > 0.0) {
                    return Some(Widget::Slider {
                        min: 0.0,
                        max,
                        step: 1.0,
                    });
                }
            }
            let step = spec.and_then(parse_num).filter(|&s| s > 0.0);
            Some(Widget::Number {
                min: None,
                max: None,
                step,
            })
        }
        serde_json::Value::String(_) => {
            if let Some(b) = bracket {
                return Some(Widget::Dropdown {
                    options: options(b, true),
                });
            }
            Some(Widget::Text {
                max_length: spec.and_then(|s| s.trim().parse().ok()),
            })
        }
        serde_json::Value::Array(_) => {
            let n: Vec<f64> = bracket
                .map(|b| b.split(':').filter_map(parse_num).collect())
                .unwrap_or_default();
            Some(match n.len() {
                1 if n[0] > 0.0 => Widget::Vector {
                    min: Some(0.0),
                    max: Some(n[0]),
                    step: None,
                },
                2 if n[0] < n[1] => Widget::Vector {
                    min: Some(n[0]),
                    max: Some(n[1]),
                    step: None,
                },
                3 if n[0] < n[2] && n[1] > 0.0 => Widget::Vector {
                    min: Some(n[0]),
                    step: Some(n[1]),
                    max: Some(n[2]),
                },
                _ => Widget::Vector {
                    min: None,
                    max: None,
                    step: None,
                },
            })
        }
        _ => None,
    }
}

fn options(b: &str, is_string: bool) -> Vec<DropdownOption> {
    b.split(',')
        .map(|item| {
            let item = item.trim();
            let (v, label) = match item.split_once(':') {
                Some((v, l)) => (v.trim(), l.trim().to_string()),
                None => (item, item.to_string()),
            };
            let value = if is_string {
                serde_json::json!(v)
            } else {
                match parse_num(v) {
                    Some(n) => serde_json::json!(n),
                    None => serde_json::json!(v),
                }
            };
            DropdownOption { value, label }
        })
        .collect()
}
