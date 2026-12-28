//! Persistent design requirements evaluator on regenerated Part Studios.
//!
//! Evaluates `gc_core::requirements::Requirement` records against an exact
//! OCCT `Regen` output (B-Rep volume, mass, bounding boxes, exact 3D B-Rep
//! clearances, recognized cylindrical holes, evaluated `#variable` parameters,
//! raycast minimum wall thickness, and feature regeneration error counts).

use super::{analysis, recognize, Body, BodyKind, Regen};
use gc_core::expr::eval_scoped_variables;
use gc_core::requirements::{
    default_unit, evaluate_comparison, parse_requirements, Requirement, RequirementEvaluation,
    RequirementMetric, RequirementStatus, RequirementsReport,
};
use gc_core::{Document, PartStudio, TabKind};
use gc_occt::BBox;

/// Alias for regenerated Part Studio output.
pub type RegenOutput = Regen;

/// Default density in g/cm³ (PLA) when neither an explicit override nor part material/density is set.
pub const DEFAULT_DENSITY_G_CM3: f64 = 1.24;

fn r6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

fn studio_of<'a>(doc: &'a Document, tab: &str) -> Option<&'a PartStudio> {
    match doc.tabs.get(tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => Some(ps),
        _ => None,
    }
}

fn part_display_name<'a>(ps: Option<&'a PartStudio>, body: &'a Body) -> &'a str {
    ps.and_then(|s| s.collections.get("parts"))
        .and_then(|p| p.get(&body.id))
        .and_then(|v| v.get("name"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(body.name.as_str())
}

fn find_body<'a>(rg: &'a Regen, ps: Option<&PartStudio>, query: &str) -> Result<&'a Body, String> {
    let q = query.trim().strip_prefix("body:").unwrap_or(query.trim());
    rg.bodies
        .iter()
        .find(|b| b.id == q)
        .or_else(|| {
            rg.bodies.iter().find(|b| {
                b.name.eq_ignore_ascii_case(q) || part_display_name(ps, b).eq_ignore_ascii_case(q)
            })
        })
        .ok_or_else(|| {
            let names: Vec<String> = rg
                .bodies
                .iter()
                .map(|b| format!("{} ({})", part_display_name(ps, b), b.id))
                .collect();
            format!(
                "body `{q}` not found (available: {})",
                if names.is_empty() {
                    "none".to_string()
                } else {
                    names.join(", ")
                }
            )
        })
}

fn select_solid_bodies<'a>(
    rg: &'a Regen,
    ps: Option<&PartStudio>,
    body: Option<&str>,
) -> Result<Vec<&'a Body>, String> {
    match body.map(str::trim).filter(|s| !s.is_empty()) {
        Some(q) => Ok(vec![find_body(rg, ps, q)?]),
        None => {
            let solids: Vec<&Body> = rg
                .bodies
                .iter()
                .filter(|b| b.kind == BodyKind::Solid)
                .collect();
            if solids.is_empty() {
                Ok(rg.bodies.iter().collect())
            } else {
                Ok(solids)
            }
        }
    }
}

fn density_for_material(name: &str) -> Option<f64> {
    let m = name.trim().to_ascii_lowercase();
    if m.is_empty() {
        return None;
    }
    if m.contains("pla") {
        Some(1.24)
    } else if m.contains("petg") {
        Some(1.27)
    } else if m.contains("abs") {
        Some(1.04)
    } else if m.contains("asa") {
        Some(1.07)
    } else if m.contains("tpu") || m.contains("tpe") {
        Some(1.21)
    } else if m.contains("nylon") || m.contains("pa12") || m.contains("pa6") {
        Some(1.14)
    } else if m.contains("polycarbonate") || m == "pc" {
        Some(1.20)
    } else if m.contains("delrin") || m.contains("acetal") || m.contains("pom") {
        Some(1.41)
    } else if m.contains("acrylic") || m.contains("pmma") {
        Some(1.18)
    } else if m.contains("carbon") || m.contains("cfrp") {
        Some(1.55)
    } else if m.contains("alumin") || m.contains("6061") || m.contains("7075") || m.contains("5052")
    {
        Some(2.70)
    } else if m.contains("titanium") || m.contains("ti-6al") {
        Some(4.43)
    } else if m.contains("stainless") || m.contains("304") || m.contains("316") {
        Some(8.00)
    } else if m.contains("steel") || m.contains("1018") || m.contains("4140") {
        Some(7.85)
    } else if m.contains("brass") {
        Some(8.50)
    } else if m.contains("copper") {
        Some(8.96)
    } else {
        None
    }
}

fn body_density(ps: Option<&PartStudio>, body: &Body, override_density: Option<f64>) -> f64 {
    if let Some(d) = override_density.filter(|v| v.is_finite() && *v > 0.0) {
        return d;
    }
    if let Some(entry) = ps
        .and_then(|s| s.collections.get("parts"))
        .and_then(|p| p.get(&body.id))
    {
        if let Some(d) = entry
            .get("density")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v > 0.0)
        {
            return d;
        }
        if let Some(mat) = entry.get("material").and_then(|v| v.as_str()) {
            if let Some(d) = density_for_material(mat) {
                return d;
            }
        }
    }
    DEFAULT_DENSITY_G_CM3
}

fn combined_bbox(bodies: &[&Body]) -> Result<BBox, String> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut any = false;
    for b in bodies {
        if let Ok(Some(bb)) = b.shape.bounding_box() {
            any = true;
            for k in 0..3 {
                min[k] = min[k].min(bb.min[k]);
                max[k] = max[k].max(bb.max[k]);
            }
        }
    }
    if !any {
        return Err("no geometry available to compute bounding box".into());
    }
    Ok(BBox { min, max })
}

fn bbox_distance(a: &BBox, b: &BBox) -> f64 {
    let mut sum_sq = 0.0;
    for k in 0..3 {
        let gap = if a.max[k] < b.min[k] {
            b.min[k] - a.max[k]
        } else if b.max[k] < a.min[k] {
            a.min[k] - b.max[k]
        } else {
            0.0
        };
        sum_sq += gap * gap;
    }
    sum_sq.sqrt()
}

fn measure_metric(
    doc: &Document,
    ps: Option<&PartStudio>,
    rg: &Regen,
    metric: &RequirementMetric,
) -> Result<(f64, Option<String>), String> {
    match metric {
        RequirementMetric::MassG {
            body,
            density_g_cm3,
        } => {
            let bodies = select_solid_bodies(rg, ps, body.as_deref())?;
            if bodies.is_empty() {
                return Ok((0.0, Some("no solid bodies".into())));
            }
            let mut total_g = 0.0;
            for b in bodies {
                let vol = b.mass().map(|m| m.volume).unwrap_or(0.0);
                let rho = body_density(ps, b, *density_g_cm3);
                // 1 cm³ = 1000 mm³, so mass(g) = vol(mm³) * rho(g/cm³) / 1000.
                total_g += vol * rho / 1000.0;
            }
            Ok((r6(total_g), None))
        }
        RequirementMetric::VolumeMm3 { body } => {
            let bodies = select_solid_bodies(rg, ps, body.as_deref())?;
            let total_vol: f64 = bodies
                .iter()
                .map(|b| b.mass().map(|m| m.volume).unwrap_or(0.0))
                .sum();
            Ok((r6(total_vol), None))
        }
        RequirementMetric::BboxExtent { axis, body } => {
            let bodies = select_solid_bodies(rg, ps, body.as_deref())?;
            let bb = combined_bbox(&bodies)?;
            let dx = (bb.max[0] - bb.min[0]).max(0.0);
            let dy = (bb.max[1] - bb.min[1]).max(0.0);
            let dz = (bb.max[2] - bb.min[2]).max(0.0);
            let val = match axis.trim().to_ascii_lowercase().as_str() {
                "x" => dx,
                "y" => dy,
                "z" => dz,
                "max" => dx.max(dy).max(dz),
                "min" => dx.min(dy).min(dz),
                other => {
                    return Err(format!(
                        "invalid bbox axis `{other}`: expected x, y, z, max, or min"
                    ));
                }
            };
            Ok((r6(val), None))
        }
        RequirementMetric::BodyCount => Ok((rg.bodies.len() as f64, None)),
        RequirementMetric::ClearanceMm { body_a, body_b } => {
            let a = find_body(rg, ps, body_a)?;
            let b = find_body(rg, ps, body_b)?;
            let dist = match a.shape.distance_to(&b.shape) {
                Ok(d) => d.distance,
                Err(_) => {
                    let bba = a
                        .shape
                        .bounding_box()
                        .ok()
                        .flatten()
                        .ok_or_else(|| format!("body `{body_a}` has empty geometry"))?;
                    let bbb = b
                        .shape
                        .bounding_box()
                        .ok()
                        .flatten()
                        .ok_or_else(|| format!("body `{body_b}` has empty geometry"))?;
                    bbox_distance(&bba, &bbb)
                }
            };
            Ok((r6(dist), None))
        }
        RequirementMetric::HoleCount {
            diameter_mm,
            tolerance_mm,
        } => {
            let tol = tolerance_mm.unwrap_or(0.25).abs();
            let mut count = 0usize;
            for b in rg.bodies.iter().filter(|b| b.kind == BodyKind::Solid) {
                let descs = b.face_descriptors();
                let rec = recognize::recognize(&b.shape, &descs);
                for g in rec.groups.iter().filter(|g| g.kind == "hole") {
                    if let Some(target_d) = diameter_mm {
                        let d = g.params.get("diameter").and_then(|v| v.as_f64());
                        if let Some(actual_d) = d {
                            if (actual_d - *target_d).abs() <= tol {
                                count += 1;
                            }
                        }
                    } else {
                        count += 1;
                    }
                }
            }
            Ok((count as f64, None))
        }
        RequirementMetric::Parameter { name } => {
            let clean = name.trim().trim_start_matches('#');
            let local_vars = ps.map(|s| &s.variables);
            let empty = std::collections::BTreeMap::new();
            let evaluated = eval_scoped_variables(&doc.variables, local_vars.unwrap_or(&empty));
            match evaluated.get(clean) {
                Some(Ok(q)) => Ok((r6(q.value), None)),
                Some(Err(e)) => Err(format!("variable `{clean}` failed to evaluate: {e}")),
                None => Err(format!("variable `{clean}` is not defined")),
            }
        }
        RequirementMetric::MinWallMm { body } => {
            let bodies = select_solid_bodies(rg, ps, body.as_deref())?;
            if bodies.is_empty() {
                return Err("no solid bodies available for wall thickness check".into());
            }
            let mut best = f64::INFINITY;
            let mut used_fallback = false;
            for b in &bodies {
                if let Some((w, _)) = analysis::min_wall(b) {
                    if w.is_finite() && w >= 0.0 {
                        best = best.min(w);
                        continue;
                    }
                }
                if let Ok(Some(bb)) = b.shape.bounding_box() {
                    let min_ext = (bb.max[0] - bb.min[0])
                        .min(bb.max[1] - bb.min[1])
                        .min(bb.max[2] - bb.min[2])
                        .max(0.0);
                    best = best.min(min_ext);
                    used_fallback = true;
                }
            }
            if !best.is_finite() {
                return Err("could not measure minimum wall thickness".into());
            }
            let note = used_fallback.then(|| "estimated from bounding box fallback".to_string());
            Ok((r6(best), note))
        }
        RequirementMetric::ZeroErrors => {
            let mut issues = Vec::new();
            for (fid, st) in &rg.status {
                if st.status == "error" || st.status == "warning" {
                    let msg = st.message.as_deref().unwrap_or(st.status);
                    issues.push(format!("{fid}: {msg}"));
                }
            }
            let note = if issues.is_empty() {
                None
            } else {
                Some(issues.join("; "))
            };
            Ok((issues.len() as f64, note))
        }
    }
}

/// Evaluate all persistent requirements on `tab` (or `override_items` if supplied)
/// against the regenerated `Regen` state.
pub fn evaluate_requirements(
    doc: &Document,
    tab: &str,
    regen: &RegenOutput,
    override_items: Option<&[Requirement]>,
) -> RequirementsReport {
    let ps = studio_of(doc, tab);
    let owned_items: Vec<Requirement>;
    let items: &[Requirement] = match override_items {
        Some(slice) => slice,
        None => {
            owned_items = ps.map(parse_requirements).unwrap_or_default();
            &owned_items
        }
    };

    let mut results = Vec::with_capacity(items.len());
    for req in items {
        let unit = req
            .unit
            .clone()
            .or_else(|| {
                let d = default_unit(&req.metric);
                (!d.is_empty()).then(|| d.to_string())
            });
        if !req.enabled {
            results.push(RequirementEvaluation {
                id: req.id.clone(),
                name: req.name.clone(),
                enabled: false,
                status: RequirementStatus::Skipped,
                passed: true,
                actual: None,
                target: req.target,
                target_max: req.target_max,
                op: req.op,
                margin: None,
                unit,
                metric: req.metric.clone(),
                message: Some("disabled".into()),
            });
            continue;
        }
        match measure_metric(doc, ps, regen, &req.metric) {
            Ok((actual, note)) => {
                let (passed, margin) =
                    evaluate_comparison(actual, req.op, req.target, req.target_max, req.tolerance);
                let status = if passed {
                    RequirementStatus::Pass
                } else {
                    RequirementStatus::Fail
                };
                results.push(RequirementEvaluation {
                    id: req.id.clone(),
                    name: req.name.clone(),
                    enabled: true,
                    status,
                    passed,
                    actual: Some(actual),
                    target: req.target,
                    target_max: req.target_max,
                    op: req.op,
                    margin: margin.is_finite().then(|| r6(margin)),
                    unit,
                    metric: req.metric.clone(),
                    message: note,
                });
            }
            Err(err) => {
                results.push(RequirementEvaluation {
                    id: req.id.clone(),
                    name: req.name.clone(),
                    enabled: true,
                    status: RequirementStatus::Error,
                    passed: false,
                    actual: None,
                    target: req.target,
                    target_max: req.target_max,
                    op: req.op,
                    margin: None,
                    unit,
                    metric: req.metric.clone(),
                    message: Some(err),
                });
            }
        }
    }

    RequirementsReport::from_results(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::regen::regenerate;
    use gc_core::model::{Feature, ParamValue, PartStudio, Tab, TabKind};
    use gc_core::requirements::{ComparisonOp, REQUIREMENTS_COLLECTION};
    use serde_json::json;
    use std::collections::BTreeMap;

    fn rect_sketch_json(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
        json!({
            "points": [
                { "id": "p1", "x": x0, "y": y0, "fixed": true },
                { "id": "p2", "x": x1, "y": y0, "fixed": true },
                { "id": "p3", "x": x1, "y": y1, "fixed": true },
                { "id": "p4", "x": x0, "y": y1, "fixed": true }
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

    fn circle_sketch_json(cx: f64, cy: f64, r: f64) -> serde_json::Value {
        json!({
            "points": [{ "id": "c1", "x": cx, "y": cy, "fixed": true }],
            "entities": [{ "type": "circle", "id": "cir1", "center": "c1", "r": r }],
            "constraints": []
        })
    }

    fn first_region(geom: &serde_json::Value) -> String {
        let sk: gc_sketch::Sketch = serde_json::from_value(geom.clone()).unwrap();
        gc_sketch::regions::regions(&sk, &[])
            .into_iter()
            .next()
            .expect("sketch has region")
            .id
    }

    fn make_two_block_doc() -> Document {
        let mut ps = PartStudio::default();
        ps.variables.insert("depth".into(), "10 mm".into());

        // Block A: 40 x 20 x 10 mm = 8000 mm³ at x=[0, 40], y=[0, 20], z=[0, 10]
        let g1 = rect_sketch_json(0.0, 0.0, 40.0, 20.0);
        let r1 = first_region(&g1);
        ps.features.insert(
            "sk1".into(),
            Feature {
                id: "sk1".into(),
                name: "Sketch 1".into(),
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
                name: "Block A".into(),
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

        // Hole through Block A: Ø6 mm at (20, 10)
        let g_hole = circle_sketch_json(20.0, 10.0, 3.0);
        let r_hole = first_region(&g_hole);
        ps.features.insert(
            "sk_hole".into(),
            Feature {
                id: "sk_hole".into(),
                name: "Hole Sketch".into(),
                order: "C".into(),
                kind: "sketch".into(),
                params: BTreeMap::from([
                    ("plane".into(), ParamValue::Refs(vec!["plane:top".into()])),
                    ("geometry".into(), ParamValue::Json(g_hole)),
                ]),
                suppressed: false,
            },
        );
        ps.features.insert(
            "cut1".into(),
            Feature {
                id: "cut1".into(),
                name: "Through Hole".into(),
                order: "D".into(),
                kind: "extrude".into(),
                params: BTreeMap::from([
                    ("profiles".into(), ParamValue::Refs(vec![format!("region:sk_hole:{r_hole}")])),
                    ("depth".into(), ParamValue::Expr("20 mm".into())),
                    ("operation".into(), ParamValue::Choice("remove".into())),
                    ("flip".into(), ParamValue::Bool(true)),
                    ("flip_rule".into(), ParamValue::Json(json!(1))),
                ]),
                suppressed: false,
            },
        );

        // Block B: 10 x 20 x 10 mm at x=[45, 55] => exact clearance 5.0 mm from Block A
        let g2 = rect_sketch_json(45.0, 0.0, 55.0, 20.0);
        let r2 = first_region(&g2);
        ps.features.insert(
            "sk2".into(),
            Feature {
                id: "sk2".into(),
                name: "Sketch 2".into(),
                order: "E".into(),
                kind: "sketch".into(),
                params: BTreeMap::from([
                    ("plane".into(), ParamValue::Refs(vec!["plane:top".into()])),
                    ("geometry".into(), ParamValue::Json(g2)),
                ]),
                suppressed: false,
            },
        );
        ps.features.insert(
            "ex2".into(),
            Feature {
                id: "ex2".into(),
                name: "Block B".into(),
                order: "F".into(),
                kind: "extrude".into(),
                params: BTreeMap::from([
                    ("profiles".into(), ParamValue::Refs(vec![format!("region:sk2:{r2}")])),
                    ("depth".into(), ParamValue::Expr("depth".into())),
                    ("operation".into(), ParamValue::Choice("new".into())),
                ]),
                suppressed: false,
            },
        );

        let mut doc = Document::new("doc1", "Requirements Test");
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
    fn evaluates_geometry_clearance_holes_params_and_errors() {
        let mut doc = make_two_block_doc();
        let rg = regenerate(&doc, "t1", None).expect("regen succeeds");
        assert_eq!(rg.bodies.len(), 2);
        let id_a = rg.bodies[0].id.clone();
        let id_b = rg.bodies[1].id.clone();

        let reqs = vec![
            Requirement {
                id: "r_bodies".into(),
                name: "Two bodies".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::BodyCount,
                op: ComparisonOp::Eq,
                target: 2.0,
                target_max: None,
                tolerance: Some(0.0),
                unit: None,
            },
            Requirement {
                id: "r_clearance".into(),
                name: "Clearance >= 4mm".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::ClearanceMm {
                    body_a: id_a.clone(),
                    body_b: id_b.clone(),
                },
                op: ComparisonOp::Gte,
                target: 4.0,
                target_max: None,
                tolerance: None,
                unit: None,
            },
            Requirement {
                id: "r_hole".into(),
                name: "One M6 bore".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::HoleCount {
                    diameter_mm: Some(6.0),
                    tolerance_mm: Some(0.1),
                },
                op: ComparisonOp::Eq,
                target: 1.0,
                target_max: None,
                tolerance: Some(0.0),
                unit: None,
            },
            Requirement {
                id: "r_bbox_x".into(),
                name: "Total X <= 60mm".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::BboxExtent {
                    axis: "x".into(),
                    body: None,
                },
                op: ComparisonOp::Lte,
                target: 60.0,
                target_max: None,
                tolerance: None,
                unit: None,
            },
            Requirement {
                id: "r_mass_b".into(),
                name: "Block B mass <= 6g (Al)".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::MassG {
                    body: Some(id_b.clone()),
                    density_g_cm3: Some(2.7),
                },
                op: ComparisonOp::Lte,
                target: 6.0, // 2000 mm³ * 2.7 / 1000 = 5.4 g
                target_max: None,
                tolerance: None,
                unit: None,
            },
            Requirement {
                id: "r_param".into(),
                name: "Depth == 10mm".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::Parameter {
                    name: "#depth".into(),
                },
                op: ComparisonOp::Eq,
                target: 10.0,
                target_max: None,
                tolerance: Some(1e-3),
                unit: Some("mm".into()),
            },
            Requirement {
                id: "r_wall".into(),
                name: "Min wall >= 5mm".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::MinWallMm {
                    body: Some(id_b.clone()),
                },
                op: ComparisonOp::Gte,
                target: 5.0,
                target_max: None,
                tolerance: None,
                unit: None,
            },
            Requirement {
                id: "r_zero_err".into(),
                name: "Zero rebuild errors".into(),
                description: None,
                enabled: true,
                metric: RequirementMetric::ZeroErrors,
                op: ComparisonOp::Lte,
                target: 0.0,
                target_max: None,
                tolerance: None,
                unit: None,
            },
        ];

        // Persist into PartStudio collection and evaluate without overrides.
        if let Some(TabKind::PartStudio(ps)) = doc.tabs.get_mut("t1").map(|t| &mut t.kind) {
            let mut map = BTreeMap::new();
            for r in &reqs {
                map.insert(r.id.clone(), serde_json::to_value(r).unwrap());
            }
            ps.collections.insert(REQUIREMENTS_COLLECTION.into(), map);
        }

        let report = evaluate_requirements(&doc, "t1", &rg, None);
        assert!(report.ok, "unexpected failure: {:#?}", report.results);
        assert_eq!(report.passed, reqs.len());

        let by_id = |id: &str| report.results.iter().find(|r| r.id == id).unwrap();
        assert!((by_id("r_clearance").actual.unwrap() - 5.0).abs() < 1e-4);
        assert!((by_id("r_clearance").margin.unwrap() - 1.0).abs() < 1e-4);
        assert!((by_id("r_bbox_x").actual.unwrap() - 55.0).abs() < 1e-4);
        assert!((by_id("r_mass_b").actual.unwrap() - 5.4).abs() < 1e-3);
        assert!((by_id("r_hole").actual.unwrap() - 1.0).abs() < 1e-6);
        assert!((by_id("r_wall").actual.unwrap() - 10.0).abs() < 0.25);
    }
}
