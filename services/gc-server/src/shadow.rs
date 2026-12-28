//! Opt-in fire-and-forget shadow-mode tee to the isolated out-of-process
//! LGPL-2.1 `occt-shadow` HTTP sidecar. Enabled only when `GC_SHADOW_URL` is set.
//!
//! Zero risk to live traffic: bounded queue (capacity 16, drop-on-full), single
//! background Tokio worker, 4-second HTTP timeout, errors logged at `debug`.

use gc_core::{Document, ParamValue, TabKind};
use gc_features::params::Variables;
use gc_features::sketch::Frame;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::mpsc;

const QUEUE_CAPACITY: usize = 16;
const HTTP_TIMEOUT: Duration = Duration::from_secs(4);

fn sender() -> Option<&'static mpsc::Sender<Value>> {
    static TX: OnceLock<Option<mpsc::Sender<Value>>> = OnceLock::new();
    TX.get_or_init(|| {
        let base = std::env::var("GC_SHADOW_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())?;
        let url = format!("{base}/shadow/rebuild");
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .ok()?;
        let (tx, mut rx) = mpsc::channel::<Value>(QUEUE_CAPACITY);
        let handle = tokio::runtime::Handle::try_current().ok()?;
        handle.spawn(async move {
            tracing::info!(url = %url, "occt-shadow tee enabled");
            while let Some(payload) = rx.recv().await {
                if let Err(e) = client.post(&url).json(&payload).send().await {
                    tracing::debug!(error = %e, "occt-shadow tee send failed");
                }
            }
        });
        Some(tx)
    })
    .as_ref()
}

/// True when `GC_SHADOW_URL` is configured and the background worker started.
#[inline]
pub fn enabled() -> bool {
    sender().is_some()
}

/// Pre-solve every active 2D sketch in a `PartStudio` using `gc-sketch` so
/// out-of-process `occt-shadow` / `occt-worker` receives exact solved points
/// and split planar `Region` loops (handling T-junctions, crossing curves, and
/// variable-driven dimensions) without duplicating the 2D solver.
///
/// Any sketch that uses 3D projected references (`geometry.projections`) or
/// fails to evaluate is omitted so the remote worker falls back cleanly to raw
/// JSON parsing.
pub fn solve_studio_sketches(doc: &Document, tab_id: &str) -> Value {
    solve_studio_sketches_for(doc, tab_id, None)
}

/// Configuration-aware variant of [`solve_studio_sketches`].
pub fn solve_studio_sketches_for(
    doc: &Document,
    tab_id: &str,
    configuration: Option<&str>,
) -> Value {
    let Some(tab) = doc.tabs.get(tab_id) else {
        return Value::Object(serde_json::Map::new());
    };
    let TabKind::PartStudio(raw_ps) = &tab.kind else {
        return Value::Object(serde_json::Map::new());
    };
    let ps = raw_ps.configured(configuration);

    let vars = Variables::evaluate_scoped(&doc.variables, &raw_ps.variables_for(configuration));
    let mut solved = serde_json::Map::new();

    for feat in ps.ordered_features() {
        if feat.suppressed || feat.kind != "sketch" {
            continue;
        }
        let Some(ParamValue::Json(geometry)) = feat.params.get("geometry") else {
            continue;
        };
        let has_projections = geometry
            .get("projections")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
        if has_projections {
            continue;
        }
        let construction = match feat.params.get("construction") {
            Some(ParamValue::Json(v)) => Some(v),
            _ => None,
        };

        let eval = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            gc_features::sketch::evaluate(Frame::TOP, Some(geometry), construction, &vars, None)
        }));
        let Ok(Ok(ev)) = eval else {
            continue;
        };

        let mut points = serde_json::Map::new();
        let mut all_valid = true;
        for p in &ev.sketch.points {
            if !p.x.is_finite() || !p.y.is_finite() {
                all_valid = false;
                break;
            }
            points.insert(p.id.clone(), json!([p.x, p.y]));
        }
        if !all_valid {
            continue;
        }

        let mut regions = Vec::with_capacity(ev.regions.len());
        for r in &ev.regions {
            if !r.area.is_finite() {
                all_valid = false;
                break;
            }
            let Ok(outer) = serde_json::to_value(&r.outer.segs) else {
                all_valid = false;
                break;
            };
            let hole_segs: Vec<&_> = r.holes.iter().map(|h| &h.segs).collect();
            let Ok(holes) = serde_json::to_value(&hole_segs) else {
                all_valid = false;
                break;
            };
            regions.push(json!({
                "id": r.id,
                "area": r.area,
                "outer": outer,
                "holes": holes,
            }));
        }
        if !all_valid {
            continue;
        }

        solved.insert(
            feat.id.clone(),
            json!({
                "points": Value::Object(points),
                "regions": regions,
            }),
        );
    }

    Value::Object(solved)
}

/// Serialize a `PartStudio` for the out-of-process `occt-shadow` worker with:
/// - Document-level variables merged beneath PartStudio/configuration variables
/// - Active `configuration` overrides (variable + `@feature.param` / suppression) applied
/// - Optional `rollback` truncation (keeping only features up to and including `rollback`)
pub fn prepare_studio_json(
    doc: &Document,
    tab_id: &str,
    rollback: Option<&str>,
    configuration: Option<&str>,
) -> Result<Value, String> {
    let Some(tab) = doc.tabs.get(tab_id) else {
        return Err(format!("tab `{tab_id}` not found"));
    };
    let TabKind::PartStudio(ps) = &tab.kind else {
        return Err("tab is not a PartStudio".to_string());
    };
    if let Some(c) = configuration {
        if !ps.configurations.contains_key(c) {
            return Err(format!("configuration `{c}` does not exist"));
        }
    }
    let mut ps_eff = ps.configured(configuration).into_owned();
    let mut merged_vars = doc.variables.clone();
    for (k, v) in ps.variables_for(configuration) {
        merged_vars.insert(k, v);
    }
    ps_eff.variables = merged_vars;
    if let Some(rb) = rollback {
        let mut keep = std::collections::HashSet::new();
        for f in ps_eff.ordered_features() {
            keep.insert(f.id.clone());
            if f.id == rb {
                break;
            }
        }
        ps_eff.features.retain(|id, _| keep.contains(id));
    }
    serde_json::to_value(TabKind::PartStudio(ps_eff)).map_err(|e| e.to_string())
}

/// Enqueue a completed PartStudio regeneration for asynchronous shadow comparison.
/// Never blocks and never fails the caller.
pub fn submit_regen(doc: &Document, tab_id: &str, result: &Value) {
    let Some(tx) = sender() else {
        return;
    };
    let Some(tab) = doc.tabs.get(tab_id) else {
        return;
    };
    if !matches!(tab.kind, TabKind::PartStudio(_)) {
        return;
    }
    let Ok(studio_json) = prepare_studio_json(doc, tab_id, None, None) else {
        return;
    };
    let solved_sketches = solve_studio_sketches(doc, tab_id);
    let bodies = result.get("bodies").and_then(Value::as_array);
    let body_count = bodies.map(|b| b.len());
    let total_volume: Option<f64> = bodies.and_then(|arr| {
        let mut sum = 0.0;
        let mut any = false;
        for b in arr {
            if let Some(v) = b
                .get("mass")
                .and_then(|m| m.get("volume"))
                .and_then(Value::as_f64)
            {
                sum += v;
                any = true;
            }
        }
        any.then_some(sum)
    });
    let total_area: Option<f64> = bodies.and_then(|arr| {
        let mut sum = 0.0;
        let mut any = false;
        for b in arr {
            if let Some(a) = b
                .get("mass")
                .and_then(|m| m.get("area"))
                .and_then(Value::as_f64)
            {
                sum += a;
                any = true;
            }
        }
        any.then_some(sum)
    });
    let regen_ms = result
        .get("timings")
        .and_then(|t| t.get("regen_ms"))
        .and_then(Value::as_f64);

    let payload = json!({
        "doc_id": doc.id,
        "tab_id": tab_id,
        "tab_name": tab.name,
        "studio": studio_json,
        "solved_sketches": solved_sketches,
        "occt": {
            "regen_ms": regen_ms,
            "body_count": body_count,
            "total_volume": total_volume,
            "total_area": total_area,
        }
    });
    let _ = tx.try_send(payload);
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::{Feature, PartStudio, Tab};
    use std::collections::BTreeMap;

    fn seg_pt(seg: &Value, field: &str) -> [f64; 2] {
        let arr = seg[field].as_array().expect("segment point array");
        [arr[0].as_f64().unwrap(), arr[1].as_f64().unwrap()]
    }

    #[test]
    fn solve_studio_sketches_splits_t_junction_crossing_line_with_variable_dimension() {
        let mut doc = Document::new("doc-tjunc", "T-Junction Test");
        // Document-level variable for height; PartStudio-level variable for width.
        doc.variables.insert("h".to_string(), "20 mm".to_string());

        let mut ps = PartStudio::default();
        ps.variables.insert("w".to_string(), "40 mm".to_string());

        // Rectangle [0, w] x [0, h] initially sketched at 10x10, driven by variables
        // w=40 and h=20, crossed top-and-bottom by vertical line l5 at x=15 (from y=-5 to y=25).
        let tjunc_geometry = json!({
            "points": [
                {"id": "a", "x": 0.0, "y": 0.0},
                {"id": "b", "x": 10.0, "y": 0.0},
                {"id": "c", "x": 10.0, "y": 10.0},
                {"id": "d", "x": 0.0, "y": 10.0},
                {"id": "e", "x": 15.0, "y": -5.0},
                {"id": "f", "x": 15.0, "y": 25.0}
            ],
            "entities": [
                {"type": "line", "id": "l1", "p1": "a", "p2": "b"},
                {"type": "line", "id": "l2", "p1": "b", "p2": "c"},
                {"type": "line", "id": "l3", "p1": "c", "p2": "d"},
                {"type": "line", "id": "l4", "p1": "d", "p2": "a"},
                {"type": "line", "id": "l5", "p1": "e", "p2": "f"}
            ],
            "constraints": [
                {"type": "fix", "p": "a", "x": 0.0, "y": 0.0},
                {"type": "horizontal", "line": "l1"},
                {"type": "horizontal", "line": "l3"},
                {"type": "vertical", "line": "l2"},
                {"type": "vertical", "line": "l4"},
                {"type": "length", "line": "l1", "d": 10.0, "expr": "w"},
                {"type": "length", "line": "l2", "d": 10.0, "expr": "h"},
                {"type": "fix", "p": "e", "x": 15.0, "y": -5.0},
                {"type": "fix", "p": "f", "x": 15.0, "y": 25.0}
            ]
        });

        let mut sk1_params = BTreeMap::new();
        sk1_params.insert("plane".to_string(), ParamValue::Refs(vec!["plane:top".into()]));
        sk1_params.insert("geometry".to_string(), ParamValue::Json(tjunc_geometry));
        ps.features.insert(
            "sk1".to_string(),
            Feature {
                id: "sk1".to_string(),
                name: "Sketch 1".to_string(),
                order: "a".to_string(),
                kind: "sketch".to_string(),
                params: sk1_params,
                suppressed: false,
            },
        );

        // Suppressed sketch must be omitted.
        let mut sk_sup_params = BTreeMap::new();
        sk_sup_params.insert(
            "geometry".to_string(),
            ParamValue::Json(json!({"points": [], "entities": [], "constraints": []})),
        );
        ps.features.insert(
            "sk_suppressed".to_string(),
            Feature {
                id: "sk_suppressed".to_string(),
                name: "Suppressed Sketch".to_string(),
                order: "b".to_string(),
                kind: "sketch".to_string(),
                params: sk_sup_params,
                suppressed: true,
            },
        );

        // Sketch with 3D projections must be omitted so remote worker falls back cleanly.
        let mut sk_proj_params = BTreeMap::new();
        sk_proj_params.insert(
            "geometry".to_string(),
            ParamValue::Json(json!({
                "points": [{"id": "p1", "x": 0.0, "y": 0.0}, {"id": "p2", "x": 10.0, "y": 0.0}],
                "entities": [{"type": "line", "id": "l1", "p1": "p1", "p2": "p2"}],
                "constraints": [],
                "projections": [{"ref": "edge:ex.end|ex.side.l1", "line": "l1"}]
            })),
        );
        ps.features.insert(
            "sk_projected".to_string(),
            Feature {
                id: "sk_projected".to_string(),
                name: "Projected Sketch".to_string(),
                order: "c".to_string(),
                kind: "sketch".to_string(),
                params: sk_proj_params,
                suppressed: false,
            },
        );

        doc.tabs.insert(
            "t1".to_string(),
            Tab {
                id: "t1".to_string(),
                name: "Part Studio 1".to_string(),
                order: "a".to_string(),
                kind: TabKind::PartStudio(ps),
            },
        );

        let solved = solve_studio_sketches(&doc, "t1");
        let obj = solved.as_object().expect("solved_sketches object");
        assert!(obj.contains_key("sk1"));
        assert!(!obj.contains_key("sk_suppressed"));
        assert!(!obj.contains_key("sk_projected"));

        let sk1 = &obj["sk1"];
        let pts = sk1["points"].as_object().expect("points object");
        let pt = |id: &str| {
            let a = pts[id].as_array().unwrap();
            [a[0].as_f64().unwrap(), a[1].as_f64().unwrap()]
        };
        assert!((pt("a")[0] - 0.0).abs() < 1e-6 && (pt("a")[1] - 0.0).abs() < 1e-6);
        assert!((pt("b")[0] - 40.0).abs() < 1e-6 && (pt("b")[1] - 0.0).abs() < 1e-6);
        assert!((pt("c")[0] - 40.0).abs() < 1e-6 && (pt("c")[1] - 20.0).abs() < 1e-6);
        assert!((pt("d")[0] - 0.0).abs() < 1e-6 && (pt("d")[1] - 20.0).abs() < 1e-6);

        let regions = sk1["regions"].as_array().expect("regions array");
        assert_eq!(regions.len(), 2, "expected 2 split sub-regions, got {regions:?}");

        let mut areas: Vec<f64> = regions
            .iter()
            .map(|r| r["area"].as_f64().expect("region area"))
            .collect();
        areas.sort_by(f64::total_cmp);
        assert!(
            (areas[0] - 300.0).abs() < 1e-5,
            "expected left sub-region area 300.0, got {}",
            areas[0]
        );
        assert!(
            (areas[1] - 500.0).abs() < 1e-5,
            "expected right sub-region area 500.0, got {}",
            areas[1]
        );

        for region in regions {
            assert!(
                region["id"].as_str().is_some_and(|s| !s.is_empty()),
                "region must have non-empty id"
            );
            assert_eq!(
                region["holes"].as_array().map(Vec::len),
                Some(0),
                "split rectangles have no holes"
            );
            let outer = region["outer"].as_array().expect("outer Seg array");
            assert_eq!(
                outer.len(),
                4,
                "each split rectangle must have 4 exact Seg edges, got {outer:?}"
            );
            for i in 0..outer.len() {
                let seg = &outer[i];
                let next = &outer[(i + 1) % outer.len()];
                assert_eq!(seg["type"].as_str(), Some("line"));
                assert!(seg["entity"].as_str().is_some_and(|s| !s.is_empty()));
                let end = seg_pt(seg, "b");
                let next_start = seg_pt(next, "a");
                assert!(
                    (end[0] - next_start[0]).hypot(end[1] - next_start[1]) < 1e-6,
                    "outer loop must be closed: seg {i} end {end:?} != next start {next_start:?}"
                );
            }
        }

        // Missing tab returns an empty object.
        assert_eq!(solve_studio_sketches(&doc, "missing-tab"), json!({}));
    }
}
