//! Persistent document design requirements (mass, bbox, clearance, holes, parameters).
//!
//! Requirements are stored inside `PartStudio.collections["requirements"]` via
//! `Op::SetEntry`, which automatically gives them undo/redo, branching,
//! collaborative LWW merging, and zero database schema changes.

use crate::model::PartStudio;
use serde::{Deserialize, Serialize};

/// Collection key under `PartStudio.collections` storing design requirements.
pub const REQUIREMENTS_COLLECTION: &str = "requirements";

fn default_true() -> bool {
    true
}

/// What geometric, parametric, or health property a requirement measures.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RequirementMetric {
    /// Total or per-body mass in grams.
    MassG {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        density_g_cm3: Option<f64>,
    },
    /// Total or per-body solid volume in mm³.
    VolumeMm3 {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
    },
    /// Bounding-box extent in mm along `"x"`, `"y"`, `"z"`, `"max"`, or `"min"`.
    BboxExtent {
        axis: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
    },
    /// Count of regenerated bodies in the Component.
    BodyCount,
    /// Minimum 3D B-Rep distance in mm between two bodies.
    ClearanceMm { body_a: String, body_b: String },
    /// Count of recognized holes matching an optional diameter ± tolerance (mm).
    HoleCount {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diameter_mm: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tolerance_mm: Option<f64>,
    },
    /// Evaluated value of a `#variable` from Component or Document variables.
    Parameter { name: String },
    /// Minimum wall thickness in mm (raycast thickness analysis, bbox fallback).
    MinWallMm {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
    },
    /// Asserts zero feature regeneration errors or warnings.
    ZeroErrors,
}

/// Comparison operator used to judge an actual value against target limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComparisonOp {
    /// `actual <= target`
    Lte,
    /// `actual >= target`
    Gte,
    /// `|actual - target| <= tolerance` (default tolerance `1e-3`)
    Eq,
    /// `target <= actual <= target_max`
    Between,
}

/// A persistent design requirement attached to a Component (Part Studio).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Requirement {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub metric: RequirementMetric,
    pub op: ComparisonOp,
    pub target: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tolerance: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// Outcome status of a single requirement evaluation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RequirementStatus {
    Pass,
    Fail,
    Skipped,
    Error,
}

/// Evaluation result for a single requirement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RequirementEvaluation {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub status: RequirementStatus,
    pub passed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual: Option<f64>,
    pub target: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_max: Option<f64>,
    pub op: ComparisonOp,
    /// Signed margin in the requirement's units (`>= 0.0` means pass, `< 0.0` means fail).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub margin: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub metric: RequirementMetric,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Aggregated report across all requirements on a Component.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RequirementsReport {
    /// True when every enabled requirement passed and none errored.
    pub ok: bool,
    pub total: usize,
    pub evaluated: usize,
    pub passed: usize,
    pub failed: usize,
    pub skipped: usize,
    pub errored: usize,
    pub results: Vec<RequirementEvaluation>,
}

impl RequirementsReport {
    /// Summarize a list of per-requirement evaluations into a report.
    pub fn from_results(results: Vec<RequirementEvaluation>) -> Self {
        let total = results.len();
        let mut passed = 0;
        let mut failed = 0;
        let mut skipped = 0;
        let mut errored = 0;
        for r in &results {
            match r.status {
                RequirementStatus::Pass => passed += 1,
                RequirementStatus::Fail => failed += 1,
                RequirementStatus::Skipped => skipped += 1,
                RequirementStatus::Error => errored += 1,
            }
        }
        let evaluated = passed + failed + errored;
        let ok = failed == 0 && errored == 0;
        Self {
            ok,
            total,
            evaluated,
            passed,
            failed,
            skipped,
            errored,
            results,
        }
    }
}

/// Default display unit for a requirement metric.
pub fn default_unit(metric: &RequirementMetric) -> &'static str {
    match metric {
        RequirementMetric::MassG { .. } => "g",
        RequirementMetric::VolumeMm3 { .. } => "mm³",
        RequirementMetric::BboxExtent { .. }
        | RequirementMetric::ClearanceMm { .. }
        | RequirementMetric::MinWallMm { .. } => "mm",
        RequirementMetric::BodyCount
        | RequirementMetric::HoleCount { .. }
        | RequirementMetric::ZeroErrors => "count",
        RequirementMetric::Parameter { .. } => "",
    }
}

/// Parse all valid requirements stored in `studio.collections["requirements"]`.
///
/// Entries are returned in deterministic key order; if an entry omits `id` or has
/// an empty `id`, the collection map key is used.
pub fn parse_requirements(studio: &PartStudio) -> Vec<Requirement> {
    let Some(map) = studio.collections.get(REQUIREMENTS_COLLECTION) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(map.len());
    for (key, val) in map {
        let mut cloned = val.clone();
        if let Some(obj) = cloned.as_object_mut() {
            let missing_id = obj
                .get("id")
                .and_then(|v| v.as_str())
                .is_none_or(|s| s.trim().is_empty());
            if missing_id {
                obj.insert("id".to_string(), serde_json::Value::String(key.clone()));
            }
        }
        if let Ok(req) = serde_json::from_value::<Requirement>(cloned) {
            out.push(req);
        }
    }
    out
}

/// Evaluate a scalar measurement against a comparison operator and target(s).
///
/// Returns `(passed, signed_margin)` where `signed_margin >= 0.0` indicates pass
/// and `signed_margin < 0.0` indicates violation magnitude.
pub fn evaluate_comparison(
    actual: f64,
    op: ComparisonOp,
    target: f64,
    target_max: Option<f64>,
    tolerance: Option<f64>,
) -> (bool, f64) {
    if !actual.is_finite() || !target.is_finite() {
        return (false, f64::NAN);
    }
    let margin = match op {
        ComparisonOp::Lte => target - actual,
        ComparisonOp::Gte => actual - target,
        ComparisonOp::Eq => {
            let tol = tolerance.unwrap_or(1e-3).abs();
            tol - (actual - target).abs()
        }
        ComparisonOp::Between => {
            let upper = target_max.unwrap_or(target);
            if !upper.is_finite() {
                return (false, f64::NAN);
            }
            let (lo, hi) = if target <= upper {
                (target, upper)
            } else {
                (upper, target)
            };
            (actual - lo).min(hi - actual)
        }
    };
    let passed = margin >= 0.0;
    (passed, margin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn evaluate_comparison_all_ops() {
        // Lte
        assert_eq!(
            evaluate_comparison(45.0, ComparisonOp::Lte, 50.0, None, None),
            (true, 5.0)
        );
        assert_eq!(
            evaluate_comparison(50.0, ComparisonOp::Lte, 50.0, None, None),
            (true, 0.0)
        );
        assert_eq!(
            evaluate_comparison(52.5, ComparisonOp::Lte, 50.0, None, None),
            (false, -2.5)
        );

        // Gte
        assert_eq!(
            evaluate_comparison(3.0, ComparisonOp::Gte, 2.0, None, None),
            (true, 1.0)
        );
        assert_eq!(
            evaluate_comparison(1.5, ComparisonOp::Gte, 2.0, None, None),
            (false, -0.5)
        );

        // Eq with default and custom tolerance
        let (p, m) = evaluate_comparison(10.0005, ComparisonOp::Eq, 10.0, None, None);
        assert!(p);
        assert!((m - 0.0005).abs() < 1e-12);
        let (p, m) = evaluate_comparison(10.002, ComparisonOp::Eq, 10.0, None, None);
        assert!(!p);
        assert!((m + 0.001).abs() < 1e-12);
        let (p, m) = evaluate_comparison(10.05, ComparisonOp::Eq, 10.0, None, Some(0.1));
        assert!(p);
        assert!((m - 0.05).abs() < 1e-12);

        // Between
        assert_eq!(
            evaluate_comparison(15.0, ComparisonOp::Between, 10.0, Some(20.0), None),
            (true, 5.0)
        );
        assert_eq!(
            evaluate_comparison(12.0, ComparisonOp::Between, 10.0, Some(20.0), None),
            (true, 2.0)
        );
        assert_eq!(
            evaluate_comparison(8.5, ComparisonOp::Between, 10.0, Some(20.0), None),
            (false, -1.5)
        );
        assert_eq!(
            evaluate_comparison(23.0, ComparisonOp::Between, 10.0, Some(20.0), None),
            (false, -3.0)
        );
    }

    #[test]
    fn parse_requirements_from_studio_collection() {
        let mut ps = PartStudio::default();
        let mut map = std::collections::BTreeMap::new();
        map.insert(
            "req_mass".to_string(),
            json!({
                "name": "Max mass",
                "description": "Drone frame budget",
                "metric": { "kind": "mass_g", "density_g_cm3": 1.24 },
                "op": "lte",
                "target": 120.0,
                "unit": "g"
            }),
        );
        map.insert(
            "req_err".to_string(),
            json!({
                "id": "req_err",
                "name": "Clean rebuild",
                "enabled": false,
                "metric": { "kind": "zero_errors" },
                "op": "lte",
                "target": 0.0
            }),
        );
        map.insert("invalid_entry".to_string(), json!({ "not": "a requirement" }));
        ps.collections
            .insert(REQUIREMENTS_COLLECTION.to_string(), map);

        let parsed = parse_requirements(&ps);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "req_err");
        assert!(!parsed[0].enabled);
        assert_eq!(parsed[1].id, "req_mass");
        assert!(parsed[1].enabled);
        assert_eq!(
            parsed[1].metric,
            RequirementMetric::MassG {
                body: None,
                density_g_cm3: Some(1.24),
            }
        );
    }

    #[test]
    fn report_summary_counts() {
        let eval = |id: &str, status: RequirementStatus| RequirementEvaluation {
            id: id.into(),
            name: id.into(),
            enabled: status != RequirementStatus::Skipped,
            status,
            passed: status == RequirementStatus::Pass,
            actual: Some(1.0),
            target: 2.0,
            target_max: None,
            op: ComparisonOp::Lte,
            margin: Some(1.0),
            unit: Some("mm".into()),
            metric: RequirementMetric::BodyCount,
            message: None,
        };
        let ok_rep = RequirementsReport::from_results(vec![
            eval("r1", RequirementStatus::Pass),
            eval("r2", RequirementStatus::Skipped),
        ]);
        assert!(ok_rep.ok);
        assert_eq!(ok_rep.total, 2);
        assert_eq!(ok_rep.evaluated, 1);
        assert_eq!(ok_rep.passed, 1);
        assert_eq!(ok_rep.skipped, 1);

        let fail_rep = RequirementsReport::from_results(vec![
            eval("r1", RequirementStatus::Pass),
            eval("r2", RequirementStatus::Fail),
            eval("r3", RequirementStatus::Error),
        ]);
        assert!(!fail_rep.ok);
        assert_eq!(fail_rep.failed, 1);
        assert_eq!(fail_rep.errored, 1);
        assert_eq!(fail_rep.evaluated, 3);
    }
}
