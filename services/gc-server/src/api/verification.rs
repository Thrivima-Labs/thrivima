//! Verification API: persistent design requirements evaluation, read-only
//! pre-edit impact analysis, and 1D tolerance stack-up evaluation.

use super::load_doc;
use super::vc::branch;
use super::Body;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use gc_core::expr::eval_scoped_variables;
use gc_core::requirements::Requirement;
use gc_core::stackup::{evaluate_stackup as eval_stackup_core, parse_stackups, ToleranceStackup};
use gc_core::{Document, Op, TabKind};
use gc_features::regen::impact::ImpactAction;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
pub struct CheckRequirementsReq {
    /// Component tab id.
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Optional preview ops applied in memory before evaluation (never saved).
    #[serde(default)]
    pub preview: Vec<Op>,
    /// Optional list of requirements to evaluate instead of the tab's stored ones.
    #[serde(default)]
    pub items: Option<Vec<Requirement>>,
}

#[derive(Debug, Deserialize)]
pub struct AnalyzeImpactReq {
    /// Component tab id.
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Optional preview ops applied to the baseline first (never saved).
    #[serde(default)]
    pub preview: Vec<Op>,
    /// The proposed edit to analyze in read-only dry-run mode.
    pub action: ImpactAction,
}

#[derive(Debug, Deserialize)]
pub struct EvaluateStackupReq {
    /// Component tab id (defaults to the first Component tab if omitted).
    #[serde(default)]
    pub tab: Option<String>,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Optional preview ops applied in memory before resolving variables (never saved).
    #[serde(default)]
    pub preview: Vec<Op>,
    /// Stored stack-up id in `PartStudio.collections["stackups"]`.
    #[serde(default)]
    pub stackup_id: Option<String>,
    /// Ad-hoc stack-up definition evaluated directly instead of looking up `stackup_id`.
    #[serde(default)]
    pub stackup: Option<ToleranceStackup>,
}

async fn head_at(
    st: &AppState,
    id: &str,
    b: &str,
    preview: &[Op],
) -> ApiResult<(u64, String, Document)> {
    let br = branch(st, id, b).await?;
    let (seq, mut doc) = st.hub.head(id, &br.id).await?;
    for (i, op) in preview.iter().enumerate() {
        gc_core::apply(&mut doc, op)
            .map_err(|e| ApiError::bad(format!("preview op {i} is invalid: {e}")))?;
    }
    Ok((seq, br.id, doc))
}

fn part_studio_check(doc: &Document, tab: &str) -> ApiResult<()> {
    match doc.tabs.get(tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(_)) => Ok(()),
        Some(_) => Err(ApiError::bad(format!("tab `{tab}` is not a Component"))),
        None => Err(ApiError::not_found(format!("tab `{tab}`"))),
    }
}

fn geo_err(e: GeometryError) -> ApiError {
    match e {
        GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
        GeometryError::Failed(m) => ApiError::bad(m),
    }
}

/// `POST /documents/{id}/branches/{b}/requirements/check`: evaluate persistent
/// design requirements (or supplied `items`) against the regenerated Component.
pub async fn check_requirements(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<CheckRequirementsReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (_seq, _branch_id, doc) = head_at(&st, &id, &b, &req.preview).await?;
    part_studio_check(&doc, &req.tab)?;
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let doc_for_eval = doc.clone();
    let tab_for_eval = req.tab.clone();
    let override_items = req.items;

    st.geometry
        .with_part_studio(
            &doc,
            &req.tab,
            req.configuration.as_deref(),
            sources,
            Box::new(move |rg| {
                let report = gc_features::regen::requirements::evaluate_requirements(
                    &doc_for_eval,
                    &tab_for_eval,
                    rg,
                    override_items.as_deref(),
                );
                serde_json::to_value(report).map_err(|e| e.to_string())
            }),
        )
        .await
        .map(Json)
        .map_err(geo_err)
}

/// `POST /documents/{id}/branches/{b}/impact`: read-only pre-edit impact
/// analysis (dependency blast radius, dry-run regeneration diff, and
/// persistent requirement regressions/fixes).
pub async fn analyze_impact(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<AnalyzeImpactReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (_seq, _branch_id, doc) = head_at(&st, &id, &b, &req.preview).await?;
    part_studio_check(&doc, &req.tab)?;
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let doc_for_eval = doc.clone();
    let tab_for_eval = req.tab.clone();
    let action = req.action;

    st.geometry
        .with_part_studio(
            &doc,
            &req.tab,
            req.configuration.as_deref(),
            sources,
            Box::new(move |rg| {
                let report = gc_features::regen::impact::analyze_impact(
                    &doc_for_eval,
                    &tab_for_eval,
                    rg,
                    &action,
                )?;
                serde_json::to_value(report).map_err(|e| e.to_string())
            }),
        )
        .await
        .map(Json)
        .map_err(geo_err)
}

/// `POST /documents/{id}/branches/{b}/stackup/evaluate`: evaluate a stored or
/// inline 1D tolerance stack-up (Worst-Case, RSS, Bender Modified RSS, and
/// deterministic seeded Monte Carlo) with linked `#variable` resolution.
pub async fn evaluate_stackup(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<EvaluateStackupReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (_seq, _branch_id, doc) = head_at(&st, &id, &b, &req.preview).await?;

    let tab_id = match req.tab {
        Some(t) => {
            part_studio_check(&doc, &t)?;
            t
        }
        None => doc
            .ordered_tabs()
            .into_iter()
            .find(|t| matches!(t.kind, TabKind::PartStudio(_)))
            .map(|t| t.id.clone())
            .ok_or_else(|| ApiError::bad("document has no Component tab"))?,
    };

    let ps = match doc.tabs.get(&tab_id).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps,
        _ => return Err(ApiError::not_found(format!("tab `{tab_id}`"))),
    };

    let stackup = match (req.stackup, req.stackup_id) {
        (Some(inline), _) => inline,
        (None, Some(sid)) => parse_stackups(ps)
            .into_iter()
            .find(|s| s.id == sid)
            .ok_or_else(|| ApiError::not_found(format!("stackup `{sid}`")))?,
        (None, None) => {
            return Err(ApiError::bad(
                "provide either `stackup_id` or an inline `stackup` definition",
            ));
        }
    };

    let local_vars = ps.variables_for(req.configuration.as_deref());
    let evaluated = eval_scoped_variables(&doc.variables, &local_vars);
    let mut resolved_vars = BTreeMap::new();
    for (k, v) in evaluated {
        if let Ok(q) = v {
            if q.value.is_finite() {
                resolved_vars.insert(k, q.value);
            }
        }
    }

    let report = eval_stackup_core(&stackup, &resolved_vars);
    let val = serde_json::to_value(report).map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(Json(val))
}
