//! The tables as data, for the dialog (WASM) and the MCP tools
//! `lookup_thread` and `list_hole_sizes`. Same functions everywhere, so an
//! agent and the Hole dialog see the same rows and the same errors.

use super::hole::{self, FASTENERS, STANDARDS};
use super::thread::{self, ThreadSpec};
use super::{metric, unified, HoleSize};
use serde_json::{json, Value};

/// Classes offered in pickers, most common first (every one validates).
pub fn classes(family: &str) -> (Vec<&'static str>, Vec<&'static str>) {
    match family {
        "iso_metric" => (
            vec!["6H", "5H", "7H", "4H", "6G", "5H6H", "7G"],
            vec!["6g", "6h", "4h", "6e", "6f", "8g", "4h6h", "5g6g"],
        ),
        "unified" => (vec!["2B", "1B", "3B"], vec!["2A", "1A", "3A"]),
        "bspp" => (vec![], vec!["A", "B"]),
        "nptf" => (vec!["1", "2"], vec!["1", "2"]),
        _ => (vec![], vec![]),
    }
}

/// Head sizes each fastener table has for this thread's size (mm).
fn heads(t: &ThreadSpec) -> Value {
    let mut out = serde_json::Map::new();
    if t.family == "iso_metric" {
        if let Some(r) = metric::row(t.major) {
            if r.cbore_4762[0] > 0.0 {
                out.insert(
                    "iso4762".into(),
                    json!({ "cbore_diameter": r.cbore_4762[0], "cbore_depth": r.cbore_4762[1] }),
                );
            }
            if r.cbore_7380[0] > 0.0 {
                out.insert(
                    "iso7380".into(),
                    json!({ "cbore_diameter": r.cbore_7380[0], "cbore_depth": r.cbore_7380[1] }),
                );
            }
            if r.csink_10642 > 0.0 {
                out.insert(
                    "iso10642".into(),
                    json!({ "csink_diameter": r.csink_10642, "csink_angle": 90.0 }),
                );
            }
            if r.nut_4032[1] > 0.0 {
                out.insert("iso4032".into(), json!({ "spotface_diameter": (r.nut_4032[1] + 2.0).ceil(), "nut_across_flats": r.nut_4032[0], "nut_across_corners": r.nut_4032[1], "nut_height": r.nut_4032[2] }));
            }
        }
    }
    if t.family == "unified" {
        if let Some(r) = unified::row(&t.size) {
            if r.cbore[0] > 0.0 {
                out.insert("asme_shcs".into(), json!({ "cbore_diameter": r.cbore[0] * unified::IN, "cbore_depth": r.cbore[1] * unified::IN }));
            }
            out.insert(
                "asme_flat82".into(),
                json!({ "csink_diameter": r.csink * unified::IN, "csink_angle": 82.0 }),
            );
        }
    }
    Value::Object(out)
}

fn hole_standard(family: &str) -> &'static str {
    match family {
        "iso_metric" | "me_tpi" => "iso",
        "unified" => "ansi_inch",
        "bspp" | "bspt" => "bsp",
        "ba" => "ba",
        "bsf" => "bsf",
        _ => "npt",
    }
}

/// The Hole feature's `size` for a thread: `M8`, `M8x1`, `1/4-20`, `G1/4`.
fn hole_size_text(t: &ThreadSpec) -> String {
    match t.family {
        "iso_metric" if t.series == "coarse" => t.size.clone(),
        "unified" => t
            .designation
            .split(' ')
            .next()
            .unwrap_or(&t.designation)
            .to_string(),
        _ => t.designation.clone(),
    }
}

fn row_json(t: &ThreadSpec) -> Value {
    let (internal, external) = classes(t.family);
    let mut v = serde_json::to_value(t).unwrap_or_default();
    if let Value::Object(m) = &mut v {
        m.insert("hole_standard".into(), hole_standard(t.family).into());
        m.insert("hole_size".into(), hole_size_text(t).into());
        m.insert(
            "classes".into(),
            json!({ "internal": internal, "external": external }),
        );
        if t.family == "iso_metric" || t.family == "unified" {
            m.insert(
                "forming_tap_drill".into(),
                json!(((t.major - 0.5 * t.pitch) * 20.0).round() / 20.0),
            );
        }
        let h = heads(t);
        if h.as_object().is_some_and(|o| !o.is_empty()) {
            m.insert("heads".into(), h);
        }
    }
    v
}

/// `lookup_thread`: the parsed thread with its row, drills, classes and
/// heads, or the error with the nearest sizes. `standard` (optional) reads a
/// bare size in that hole standard (`1/8` → NPT).
pub fn lookup(designation: &str, standard: &str) -> Value {
    let parsed = if standard.is_empty() {
        thread::parse(designation)
    } else {
        hole::parse_in(
            standard,
            designation,
            designation.trim_start().starts_with(['R', 'r']),
        )
    };
    match parsed {
        Ok(t) => {
            json!({ "ok": true, "thread": row_json(&t), "callout_internal": t.with_class(if t.class.is_empty() { t.internal_class } else { &t.class }), "callout_external": t.with_class(if t.class.is_empty() { t.external_class } else { &t.class }) })
        }
        Err(e) => json!({ "ok": false, "error": e.message, "nearest": e.nearest }),
    }
}

/// `list_hole_sizes`: rows filtered by hole standard (`iso`, `ansi_inch`,
/// `bsp`, `npt`), thread family, series and fastener (only sizes its table
/// covers).
pub fn list(filter: &Value) -> Value {
    let s = |k: &str| {
        filter
            .get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let (standard, family, series, fastener) =
        (s("standard"), s("family"), s("series"), s("fastener"));
    let rows: Vec<Value> = thread::all()
        .iter()
        .filter(|t| standard.is_empty() || hole_standard(t.family) == standard)
        .filter(|t| family.is_empty() || t.family == family)
        .filter(|t| series.is_empty() || t.series.eq_ignore_ascii_case(&series))
        .filter(|t| fastener.is_empty() || heads(t).get(&fastener).is_some())
        .map(row_json)
        .collect();
    json!({ "count": rows.len(), "rows": rows })
}

const FAMILIES: [&str; 6] = ["iso_metric", "unified", "bspp", "bspt", "npt", "nptf"];

/// What the Hole dialog's pickers offer.
pub fn catalog() -> Value {
    json!({
        "standards": STANDARDS.iter().map(|(id, label)| json!({ "id": id, "label": label, "sizes": super::sizes(id) })).collect::<Vec<_>>(),
        "fasteners": FASTENERS,
        "classes": FAMILIES.iter().map(|f| { let (i, e) = classes(f); json!({ "family": f, "internal": i, "external": e }) }).collect::<Vec<_>>(),
    })
}

/// Resolve a hole request (the dialog's live preview and checks).
pub fn resolve(req: &Value, depth: Option<f64>, through: bool) -> Value {
    let req: hole::HoleRequest = match serde_json::from_value(req.clone()) {
        Ok(r) => r,
        Err(e) => {
            return json!({ "ok": false, "error": format!("bad hole request: {e}"), "field": "" })
        }
    };
    match hole::resolve(&req, depth, through) {
        Ok(r) => {
            let mut v = serde_json::to_value(&r).unwrap_or_default();
            if let Value::Object(m) = &mut v {
                m.insert("ok".into(), true.into());
            }
            v
        }
        Err(e) => {
            json!({ "ok": false, "error": e.message, "field": e.field, "nearest": e.nearest })
        }
    }
}

/// The pre-R8 `hole_standards` rows.
pub fn hole_sizes() -> Vec<HoleSize> {
    super::holes()
}
