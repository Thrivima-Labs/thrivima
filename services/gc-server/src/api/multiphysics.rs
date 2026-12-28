//! Multi-physics simulation REST endpoint: thermal, modal, buckling, fatigue,
//! 3D airflow CFD, 1D 3D-space beam/frame, nonlinear elasto-plastic, and drop-impact.
//!
//! Read-only on document history (mirrors `services/gc-server/src/api/analysis.rs`).

use super::load_doc;
use super::vc::branch;
use super::Body;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use gc_core::{Document, Op, TabKind};
use gc_features::regen::multiphysics::MultiphysicsRequest;
use serde::Deserialize;
use serde_json::Value;

/// Wall-clock cap for one multi-physics request (matches `analysis::FEA_CAP`).
const MULTIPHYSICS_CAP: std::time::Duration = std::time::Duration::from_secs(60);

struct StopOnDrop(std::sync::Arc<std::sync::atomic::AtomicBool>);
impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

#[derive(Debug, Deserialize)]
pub struct MultiphysicsApiReq {
    /// Component tab id.
    pub tab: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Optional staged ops applied on top of head before solving; never persisted.
    #[serde(default)]
    pub preview: Vec<Op>,
    /// Optional override for the tab's stored `fea` setup map.
    #[serde(default)]
    pub setup: Option<serde_json::Map<String, Value>>,
    #[serde(flatten)]
    pub request: MultiphysicsRequest,
}

async fn head_doc(st: &AppState, id: &str, b: &str, preview: &[Op]) -> ApiResult<Document> {
    let br = branch(st, id, b).await?;
    let (_seq, mut doc) = st.hub.head(id, &br.id).await?;
    for (i, op) in preview.iter().enumerate() {
        gc_core::apply(&mut doc, op)
            .map_err(|e| ApiError::bad(format!("preview op {i} is invalid: {e}")))?;
    }
    Ok(doc)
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

/// `POST /documents/{id}/branches/{b}/multiphysics`: run thermal, modal,
/// buckling, fatigue, 3D airflow CFD, 3D beam/frame, nonlinear elasto-plastic,
/// or drop-impact shock simulation on a Component tab.
pub async fn multiphysics(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<MultiphysicsApiReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let doc = head_doc(&st, &id, &b, &req.preview).await?;
    part_studio_check(&doc, &req.tab)?;

    let stored_setup: serde_json::Map<String, Value> = match doc.tabs.get(&req.tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps
            .collections
            .get(gc_features::regen::fea::COLLECTION)
            .map(|c| c.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default(),
        _ => Default::default(),
    };

    let mut r = req.request;
    if r.setup.is_none() {
        r.setup = req
            .setup
            .or_else(|| (!stored_setup.is_empty()).then_some(stored_setup));
    }

    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let stop = StopOnDrop(Default::default());
    let flag = stop.0.clone();

    let job = st.geometry.with_part_studio(
        &doc,
        &req.tab,
        req.configuration.as_deref(),
        sources,
        Box::new(move |rg| {
            gc_features::regen::fea::cancel::scope(flag, || {
                gc_features::regen::multiphysics::run_multiphysics(rg, &r)
            })
        }),
    );

    let out = match tokio::time::timeout(MULTIPHYSICS_CAP, job).await {
        Ok(res) => res.map_err(geo_err)?,
        Err(_) => {
            return Err(ApiError::bad(
                "the multi-physics simulation did not finish within 60 s: use a larger element_size or lower CFD resolution",
            ));
        }
    };
    Ok(Json(out))
}
