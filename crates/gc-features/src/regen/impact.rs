//! Read-only pre-edit impact analysis (dependency blast radius + dry-run regen diff + requirements delta).
//!
//! Clones the document in memory, applies the proposed edit without ever mutating
//! the original document, regenerates with OCCT, and reports:
//! 1. Direct & transitive downstream feature dependencies.
//! 2. Newly broken or newly fixed features from exact B-Rep regeneration.
//! 3. Body count, volume, and bounding-box deltas.
//! 4. Persistent design requirement regressions (`PASS -> FAIL`) and fixes (`FAIL -> PASS`).
//! 5. Overall risk classification (`low | medium | high | breaking`).

use super::requirements::evaluate_requirements;
use super::{regenerate, BodyKind, Regen};
use gc_core::expr::{free_vars, parse};
use gc_core::{apply, Document, Op, ParamValue, PartStudio, TabKind};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Proposed edit to evaluate in read-only dry-run mode.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImpactAction {
    DeleteFeature {
        feature_id: String,
    },
    SuppressFeature {
        feature_id: String,
    },
    EditVariable {
        name: String,
        expression: String,
    },
    EditFeature {
        feature_id: String,
        params: BTreeMap<String, ParamValue>,
    },
}

/// Risk level computed from feature failures, requirement regressions, and geometry deltas.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RiskLevel {
    Low,
    Medium,
    High,
    Breaking,
}

/// A downstream feature impacted statically via topological or parametric dependency.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AffectedFeature {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub reason: String,
    pub direct: bool,
}

/// A feature that newly failed to regenerate after the proposed edit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrokenFeature {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub message: String,
}

/// Change in a persistent design requirement's pass/fail outcome.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RequirementDelta {
    pub id: String,
    pub name: String,
    pub before_passed: bool,
    pub after_passed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_before: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_after: Option<f64>,
    pub target: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// Bounding-box extent delta `[dx, dy, dz]` in mm.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BboxDelta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before_mm: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_mm: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta_mm: Option<[f64; 3]>,
}

/// Full pre-edit impact analysis report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImpactReport {
    pub ok: bool,
    pub action: ImpactAction,
    pub risk_level: RiskLevel,
    pub direct_dependents: Vec<AffectedFeature>,
    pub transitive_dependents: Vec<AffectedFeature>,
    pub broken_features: Vec<BrokenFeature>,
    pub fixed_features: Vec<String>,
    pub body_count_before: usize,
    pub body_count_after: usize,
    pub volume_before_mm3: f64,
    pub volume_after_mm3: f64,
    pub volume_delta_mm3: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_delta_pct: Option<f64>,
    pub bbox_delta: BboxDelta,
    pub requirement_regressions: Vec<RequirementDelta>,
    pub requirement_fixes: Vec<RequirementDelta>,
    pub requirements_before_passed: usize,
    pub requirements_after_passed: usize,
    pub requirements_total: usize,
    pub summary: String,
}

fn r6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

/// Extract feature IDs referenced by a single topology/feature ref string.
fn feature_ids_from_ref(raw: &str, known_features: &BTreeSet<String>) -> Vec<String> {
    let mut out = Vec::new();
    let Some((prefix, rest)) = raw.split_once(':') else {
        return out;
    };
    let mut push_candidate = |cand: &str| {
        let base = cand
            .split(['.', ':', '#'])
            .next()
            .unwrap_or("")
            .trim();
        if !base.is_empty() && known_features.contains(base) {
            out.push(base.to_string());
        }
    };
    match prefix {
        "face" | "vertex" | "body" | "feature" | "curve" | "region" | "spoint" | "sline"
        | "point" => {
            push_candidate(rest);
        }
        "edge" => {
            // Edge names join two adjacent face names as `{faceA}|{faceB}`.
            for part in rest.split('|') {
                push_candidate(part);
            }
        }
        _ => {}
    }
    out
}

/// Extract normalized variable names (without leading `#`) referenced by an expression string.
fn vars_in_expr(src: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(ast) = parse(src) {
        let mut raw = Vec::new();
        free_vars(&ast, &mut raw);
        for v in raw {
            let clean = v.trim_start_matches('#').to_string();
            if !clean.is_empty() {
                out.push(clean);
            }
        }
        return out;
    }
    // Fallback token scan for malformed or partially-edited expressions.
    let bytes = src.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i] as char;
        if c == '#' || c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            i += 1;
            while i < bytes.len() {
                let ch = bytes[i] as char;
                if ch.is_ascii_alphanumeric() || ch == '_' {
                    i += 1;
                } else {
                    break;
                }
            }
            let tok = src[start..i].trim_start_matches('#');
            if !tok.is_empty() {
                out.push(tok.to_string());
            }
        } else {
            i += 1;
        }
    }
    out
}

/// Recursively scan a JSON value (e.g., sketch constraints) for `expr` strings and ref strings.
fn scan_json_deps(
    v: &Value,
    known_features: &BTreeSet<String>,
    refs_out: &mut BTreeSet<String>,
    vars_out: &mut BTreeSet<String>,
) {
    match v {
        Value::String(s) => {
            for fid in feature_ids_from_ref(s, known_features) {
                refs_out.insert(fid);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                scan_json_deps(item, known_features, refs_out, vars_out);
            }
        }
        Value::Object(map) => {
            for (k, val) in map {
                if k == "expr" {
                    if let Some(expr_str) = val.as_str() {
                        for var in vars_in_expr(expr_str) {
                            vars_out.insert(var);
                        }
                    }
                } else {
                    scan_json_deps(val, known_features, refs_out, vars_out);
                }
            }
        }
        _ => {}
    }
}

/// Collect static upstream dependencies (referenced feature IDs and variable names) of every feature.
fn build_dependency_maps(
    ps: &PartStudio,
) -> (
    BTreeMap<String, Vec<String>>,
    BTreeMap<String, BTreeSet<String>>,
) {
    let known: BTreeSet<String> = ps.features.keys().cloned().collect();
    // upstream_feature_id -> downstream feature IDs
    let mut feature_downstream: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    // variable_name -> feature IDs referencing that variable
    let mut var_users: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    for f in ps.ordered_features() {
        let mut upstream_feats = BTreeSet::new();
        let mut used_vars = BTreeSet::new();

        for pv in f.params.values() {
            match pv {
                ParamValue::Refs(refs) => {
                    for r in refs {
                        for fid in feature_ids_from_ref(r, &known) {
                            if fid != f.id {
                                upstream_feats.insert(fid);
                            }
                        }
                    }
                }
                ParamValue::Expr(e) => {
                    for var in vars_in_expr(e) {
                        used_vars.insert(var);
                    }
                }
                ParamValue::Json(v) => {
                    scan_json_deps(v, &known, &mut upstream_feats, &mut used_vars);
                }
                ParamValue::Bool(_) | ParamValue::Text(_) | ParamValue::Choice(_) => {}
            }
        }
        upstream_feats.remove(&f.id);

        for up in upstream_feats {
            feature_downstream
                .entry(up)
                .or_default()
                .insert(f.id.clone());
        }
        for var in used_vars {
            var_users.entry(var).or_default().insert(f.id.clone());
        }
    }

    let feature_downstream_vec = feature_downstream
        .into_iter()
        .map(|(k, v)| (k, v.into_iter().collect()))
        .collect();

    (feature_downstream_vec, var_users)
}

/// Find all variables transitively depending on `root_var` (including `root_var`).
fn impacted_variables(doc: &Document, ps: &PartStudio, root_var: &str) -> BTreeSet<String> {
    let clean_root = root_var.trim().trim_start_matches('#').to_string();
    let mut all_defs: BTreeMap<String, String> = doc.variables.clone();
    for (k, v) in &ps.variables {
        all_defs.insert(k.clone(), v.clone());
    }
    // var -> dependent vars
    let mut rev: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (name, expr) in &all_defs {
        for dep in vars_in_expr(expr) {
            if dep != *name {
                rev.entry(dep).or_default().push(name.clone());
            }
        }
    }

    let mut visited = BTreeSet::new();
    let mut q = VecDeque::new();
    visited.insert(clean_root.clone());
    q.push_back(clean_root);
    while let Some(cur) = q.pop_front() {
        if let Some(nexts) = rev.get(&cur) {
            for n in nexts {
                if visited.insert(n.clone()) {
                    q.push_back(n.clone());
                }
            }
        }
    }
    visited
}

fn collect_dependents(
    doc: &Document,
    ps: &PartStudio,
    action: &ImpactAction,
) -> (Vec<AffectedFeature>, Vec<AffectedFeature>) {
    let (downstream, var_users) = build_dependency_maps(ps);
    let mut direct_map: BTreeMap<String, String> = BTreeMap::new();
    let mut exclude = BTreeSet::new();

    match action {
        ImpactAction::DeleteFeature { feature_id }
        | ImpactAction::SuppressFeature { feature_id }
        | ImpactAction::EditFeature { feature_id, .. } => {
            exclude.insert(feature_id.clone());
            if let Some(children) = downstream.get(feature_id) {
                for cid in children {
                    direct_map.insert(
                        cid.clone(),
                        format!("references feature `{feature_id}`"),
                    );
                }
            }
        }
        ImpactAction::EditVariable { name, .. } => {
            let clean = name.trim().trim_start_matches('#');
            let impacted_vars = impacted_variables(doc, ps, clean);
            for v in &impacted_vars {
                if let Some(fids) = var_users.get(v) {
                    for fid in fids {
                        let reason = if v == clean {
                            format!("uses variable `#{v}`")
                        } else {
                            format!("uses variable `#{v}` (derived from `#{clean}`)")
                        };
                        direct_map.entry(fid.clone()).or_insert(reason);
                    }
                }
            }
        }
    }

    // BFS for transitive downstream features
    let mut visited: BTreeSet<String> = exclude;
    let mut queue: VecDeque<(String, String)> = VecDeque::new();
    for fid in direct_map.keys() {
        visited.insert(fid.clone());
        queue.push_back((fid.clone(), fid.clone()));
    }

    let mut transitive_map: BTreeMap<String, String> = BTreeMap::new();
    while let Some((cur, root_direct)) = queue.pop_front() {
        if let Some(children) = downstream.get(&cur) {
            for cid in children {
                if visited.insert(cid.clone()) {
                    transitive_map.insert(
                        cid.clone(),
                        format!("downstream of `{cur}` (via `{root_direct}`)"),
                    );
                    queue.push_back((cid.clone(), root_direct.clone()));
                }
            }
        }
    }

    // Order results by feature tree order.
    let mut direct = Vec::new();
    let mut transitive = Vec::new();
    for f in ps.ordered_features() {
        if let Some(reason) = direct_map.get(&f.id) {
            direct.push(AffectedFeature {
                id: f.id.clone(),
                name: f.name.clone(),
                kind: f.kind.clone(),
                reason: reason.clone(),
                direct: true,
            });
        } else if let Some(reason) = transitive_map.get(&f.id) {
            transitive.push(AffectedFeature {
                id: f.id.clone(),
                name: f.name.clone(),
                kind: f.kind.clone(),
                reason: reason.clone(),
                direct: false,
            });
        }
    }

    (direct, transitive)
}

fn total_solid_volume(rg: &Regen) -> f64 {
    rg.bodies
        .iter()
        .filter(|b| b.kind == BodyKind::Solid)
        .map(|b| b.mass().map(|m| m.volume).unwrap_or(0.0))
        .sum()
}

fn combined_extents(rg: &Regen) -> Option<[f64; 3]> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut any = false;
    for b in rg.bodies.iter().filter(|b| b.kind == BodyKind::Solid) {
        if let Ok(Some(bb)) = b.shape.bounding_box() {
            any = true;
            for k in 0..3 {
                min[k] = min[k].min(bb.min[k]);
                max[k] = max[k].max(bb.max[k]);
            }
        }
    }
    any.then(|| [r6(max[0] - min[0]), r6(max[1] - min[1]), r6(max[2] - min[2])])
}

fn op_for_action(tab: &str, action: &ImpactAction) -> Op {
    match action {
        ImpactAction::DeleteFeature { feature_id } => Op::DeleteFeature {
            tab: tab.to_string(),
            feature: feature_id.clone(),
        },
        ImpactAction::SuppressFeature { feature_id } => Op::SetSuppressed {
            tab: tab.to_string(),
            feature: feature_id.clone(),
            suppressed: true,
        },
        ImpactAction::EditVariable { name, expression } => Op::SetVariable {
            tab: tab.to_string(),
            name: name.trim().trim_start_matches('#').to_string(),
            expr: Some(expression.clone()),
        },
        ImpactAction::EditFeature { feature_id, params } => Op::Batch {
            ops: params
                .iter()
                .map(|(k, v)| Op::SetParam {
                    tab: tab.to_string(),
                    feature: feature_id.clone(),
                    key: k.clone(),
                    value: Some(v.clone()),
                })
                .collect(),
        },
    }
}

/// Perform a read-only pre-edit impact analysis against a regenerated baseline.
pub fn analyze_impact(
    doc: &Document,
    tab: &str,
    baseline: &Regen,
    action: &ImpactAction,
) -> Result<ImpactReport, String> {
    let ps = match doc.tabs.get(tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps,
        Some(_) => return Err(format!("tab `{tab}` is not a Component")),
        None => return Err(format!("tab `{tab}` not found")),
    };

    let (direct_dependents, transitive_dependents) = collect_dependents(doc, ps, action);

    // Clone the document and apply the proposed operation strictly in memory.
    let mut cloned = doc.clone();
    let op = op_for_action(tab, action);
    apply(&mut cloned, &op).map_err(|e| format!("proposed edit is invalid: {e}"))?;

    let after = regenerate(&cloned, tab, None)?;
    let cloned_ps = match cloned.tabs.get(tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps,
        _ => return Err("internal error: Component tab missing after clone".into()),
    };

    // Compare feature statuses
    let mut broken_features = Vec::new();
    let mut fixed_features = Vec::new();
    for f in cloned_ps.ordered_features() {
        let before_st = baseline.status.get(&f.id).map(|s| s.status);
        let after_entry = after.status.get(&f.id);
        let after_st = after_entry.map(|s| s.status);
        if after_st == Some("error") && before_st != Some("error") {
            broken_features.push(BrokenFeature {
                id: f.id.clone(),
                name: f.name.clone(),
                kind: f.kind.clone(),
                status: "error".into(),
                message: after_entry
                    .and_then(|s| s.message.clone())
                    .unwrap_or_else(|| "feature failed to regenerate".into()),
            });
        } else if before_st == Some("error") && after_st == Some("ok") {
            fixed_features.push(f.id.clone());
        }
    }

    // Geometry deltas
    let body_count_before = baseline.bodies.len();
    let body_count_after = after.bodies.len();
    let vol_before = total_solid_volume(baseline);
    let vol_after = total_solid_volume(&after);
    let vol_delta = vol_after - vol_before;
    let vol_delta_pct = (vol_before > 1e-9).then(|| r6((vol_delta / vol_before) * 100.0));

    let bb_before = combined_extents(baseline);
    let bb_after = combined_extents(&after);
    let bb_delta_vec = match (bb_before, bb_after) {
        (Some(a), Some(b)) => Some([r6(b[0] - a[0]), r6(b[1] - a[1]), r6(b[2] - a[2])]),
        _ => None,
    };
    let bbox_delta = BboxDelta {
        before_mm: bb_before,
        after_mm: bb_after,
        delta_mm: bb_delta_vec,
    };

    // Evaluate persistent design requirements before and after
    let req_before = evaluate_requirements(doc, tab, baseline, None);
    let req_after = evaluate_requirements(&cloned, tab, &after, None);

    let mut requirement_regressions = Vec::new();
    let mut requirement_fixes = Vec::new();
    for before_r in &req_before.results {
        if !before_r.enabled {
            continue;
        }
        if let Some(after_r) = req_after.results.iter().find(|r| r.id == before_r.id) {
            if before_r.passed && !after_r.passed {
                requirement_regressions.push(RequirementDelta {
                    id: before_r.id.clone(),
                    name: before_r.name.clone(),
                    before_passed: true,
                    after_passed: false,
                    actual_before: before_r.actual,
                    actual_after: after_r.actual,
                    target: before_r.target,
                    unit: before_r.unit.clone(),
                });
            } else if !before_r.passed && after_r.passed {
                requirement_fixes.push(RequirementDelta {
                    id: before_r.id.clone(),
                    name: before_r.name.clone(),
                    before_passed: false,
                    after_passed: true,
                    actual_before: before_r.actual,
                    actual_after: after_r.actual,
                    target: before_r.target,
                    unit: before_r.unit.clone(),
                });
            }
        }
    }

    // Risk classification
    let risk_level = if !broken_features.is_empty()
        || !requirement_regressions.is_empty()
        || (body_count_before > 0 && body_count_after == 0)
    {
        RiskLevel::Breaking
    } else if body_count_before != body_count_after
        || vol_delta_pct.is_some_and(|p| p.abs() >= 25.0)
        || (direct_dependents.len() + transitive_dependents.len()) >= 5
    {
        RiskLevel::High
    } else if vol_delta_pct.is_some_and(|p| p.abs() >= 5.0) || !direct_dependents.is_empty() {
        RiskLevel::Medium
    } else {
        RiskLevel::Low
    };

    let summary = format!(
        "Risk: {:?} — {} broken feature(s), {} requirement regression(s), {} direct & {} transitive dependent(s), volume delta {:+.2} mm³",
        risk_level,
        broken_features.len(),
        requirement_regressions.len(),
        direct_dependents.len(),
        transitive_dependents.len(),
        vol_delta
    );

    Ok(ImpactReport {
        ok: true,
        action: action.clone(),
        risk_level,
        direct_dependents,
        transitive_dependents,
        broken_features,
        fixed_features,
        body_count_before,
        body_count_after,
        volume_before_mm3: r6(vol_before),
        volume_after_mm3: r6(vol_after),
        volume_delta_mm3: r6(vol_delta),
        volume_delta_pct: vol_delta_pct,
        bbox_delta,
        requirement_regressions,
        requirement_fixes,
        requirements_before_passed: req_before.passed,
        requirements_after_passed: req_after.passed,
        requirements_total: req_before.total,
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::model::{Feature, Tab};
    use gc_core::requirements::{
        ComparisonOp, Requirement, RequirementMetric, REQUIREMENTS_COLLECTION,
    };
    use serde_json::json;

    fn rect_sketch_json(w: f64, h: f64) -> Value {
        json!({
            "points": [
                { "id": "p1", "x": 0.0, "y": 0.0, "fixed": true },
                { "id": "p2", "x": w, "y": 0.0, "fixed": true },
                { "id": "p3", "x": w, "y": h, "fixed": true },
                { "id": "p4", "x": 0.0, "y": h, "fixed": true }
            ],
            "entities": [
                { "type": "line", "id": "l1", "p1": "p1", "p2": "p2" },
                { "type": "line", "id": "l2", "p1": "p2", "p2": "p3" },
                { "type": "line", "id": "l3", "p1": "p3", "p2": "p4" },
                { "type": "line", "id": "l4", "p1": "p4", "p2": "p1" }
            ],
            "constraints": []
        })
    }

    fn first_region(geom: &Value) -> String {
        let sk: gc_sketch::Sketch = serde_json::from_value(geom.clone()).unwrap();
        gc_sketch::regions::regions(&sk, &[])
            .into_iter()
            .next()
            .expect("sketch has region")
            .id
    }

    fn make_parametric_block_doc() -> Document {
        let mut ps = PartStudio::default();
        ps.variables.insert("depth".into(), "10 mm".into());
        ps.variables.insert("double_depth".into(), "depth * 2".into());

        let g1 = rect_sketch_json(20.0, 10.0);
        let r1 = first_region(&g1);
        ps.features.insert(
            "sk1".into(),
            Feature {
                id: "sk1".into(),
                name: "Base Sketch".into(),
                order: "A".into(),
                kind: "sketch".into(),
                params: BTreeMap::from([
                    ("plane".into(), ParamValue::Refs(vec!["plane:top".into()])),
                    ("geometry".into(), ParamValue::Json(g1)),
                ]),
                suppressed: false,
            },
        );
        ps.features.insert(
            "ex1".into(),
            Feature {
                id: "ex1".into(),
                name: "Base Extrude".into(),
                order: "B".into(),
                kind: "extrude".into(),
                params: BTreeMap::from([
                    ("profiles".into(), ParamValue::Refs(vec![format!("region:sk1:{r1}")])),
                    ("depth".into(), ParamValue::Expr("depth".into())),
                    ("operation".into(), ParamValue::Choice("new".into())),
                ]),
                suppressed: false,
            },
        );
        let g2 = rect_sketch_json(5.0, 5.0);
        let r2 = first_region(&g2);
        ps.features.insert(
            "sk2".into(),
            Feature {
                id: "sk2".into(),
                name: "Top Boss Sketch".into(),
                order: "C".into(),
                kind: "sketch".into(),
                params: BTreeMap::from([
                    ("plane".into(), ParamValue::Refs(vec!["face:ex1.end".into()])),
                    ("geometry".into(), ParamValue::Json(g2)),
                ]),
                suppressed: false,
            },
        );
        ps.features.insert(
            "ex2".into(),
            Feature {
                id: "ex2".into(),
                name: "Top Boss".into(),
                order: "D".into(),
                kind: "extrude".into(),
                params: BTreeMap::from([
                    ("profiles".into(), ParamValue::Refs(vec![format!("region:sk2:{r2}")])),
                    ("depth".into(), ParamValue::Expr("5 mm".into())),
                    ("operation".into(), ParamValue::Choice("add".into())),
                ]),
                suppressed: false,
            },
        );

        // Requirement: total volume <= 3000 mm³ (baseline = 20*10*10 + 5*5*5 = 2125 mm³ => PASS)
        let req = Requirement {
            id: "req_vol".into(),
            name: "Volume <= 3000 mm3".into(),
            description: None,
            enabled: true,
            metric: RequirementMetric::VolumeMm3 { body: None },
            op: ComparisonOp::Lte,
            target: 3000.0,
            target_max: None,
            tolerance: None,
            unit: Some("mm³".into()),
        };
        ps.collections.insert(
            REQUIREMENTS_COLLECTION.into(),
            BTreeMap::from([(req.id.clone(), serde_json::to_value(&req).unwrap())]),
        );

        let mut doc = Document::new("doc_imp", "Impact Test");
        doc.tabs.insert(
            "t1".into(),
            Tab {
                id: "t1".into(),
                name: "Component 1".into(),
                order: "V".into(),
                kind: TabKind::PartStudio(ps),
            },
        );
        doc
    }

    #[test]
    fn edit_variable_causes_requirement_regression_without_mutating_doc() {
        let doc = make_parametric_block_doc();
        let before_hash = doc.content_hash();
        let baseline = regenerate(&doc, "t1", None).expect("baseline regen");
        assert_eq!(baseline.bodies.len(), 1);

        // Increase depth from 10mm to 25mm => volume jumps from 2125 to 5125 mm³ (> 3000 limit!)
        let report = analyze_impact(
            &doc,
            "t1",
            &baseline,
            &ImpactAction::EditVariable {
                name: "#depth".into(),
                expression: "25 mm".into(),
            },
        )
        .expect("impact analysis succeeds");

        // Original doc must remain completely untouched.
        assert_eq!(doc.content_hash(), before_hash);
        assert_eq!(report.risk_level, RiskLevel::Breaking);
        assert!(report.broken_features.is_empty());
        assert_eq!(report.direct_dependents.len(), 1);
        assert_eq!(report.direct_dependents[0].id, "ex1");
        // sk2 and ex2 are transitively downstream of ex1
        let trans_ids: Vec<&str> = report
            .transitive_dependents
            .iter()
            .map(|f| f.id.as_str())
            .collect();
        assert!(trans_ids.contains(&"sk2"));
        assert!(trans_ids.contains(&"ex2"));
        assert!((report.volume_before_mm3 - 2125.0).abs() < 1.0);
        assert!((report.volume_after_mm3 - 5125.0).abs() < 1.0);
        assert!((report.volume_delta_mm3 - 3000.0).abs() < 1.0);
        assert_eq!(report.requirement_regressions.len(), 1);
        assert_eq!(report.requirement_regressions[0].id, "req_vol");
    }

    #[test]
    fn delete_base_sketch_breaks_downstream_extrude() {
        let doc = make_parametric_block_doc();
        let baseline = regenerate(&doc, "t1", None).expect("baseline regen");

        let report = analyze_impact(
            &doc,
            "t1",
            &baseline,
            &ImpactAction::DeleteFeature {
                feature_id: "sk1".into(),
            },
        )
        .expect("impact analysis succeeds");

        assert_eq!(report.risk_level, RiskLevel::Breaking);
        assert_eq!(report.direct_dependents.len(), 1);
        assert_eq!(report.direct_dependents[0].id, "ex1");
        assert!(
            report.broken_features.iter().any(|b| b.id == "ex1"),
            "expected ex1 to break when sk1 is deleted: {:#?}",
            report.broken_features
        );
        assert_eq!(report.body_count_before, 1);
        assert_eq!(report.body_count_after, 0);
    }

    #[test]
    fn suppress_top_boss_is_clean_and_non_breaking() {
        let doc = make_parametric_block_doc();
        let baseline = regenerate(&doc, "t1", None).expect("baseline regen");

        let report = analyze_impact(
            &doc,
            "t1",
            &baseline,
            &ImpactAction::SuppressFeature {
                feature_id: "ex2".into(),
            },
        )
        .expect("impact analysis succeeds");

        assert!(report.broken_features.is_empty());
        assert!(report.requirement_regressions.is_empty());
        assert_eq!(report.body_count_after, 1);
        assert!((report.volume_delta_mm3 + 125.0).abs() < 1.0);
        assert_eq!(report.risk_level, RiskLevel::Medium);
    }
}
