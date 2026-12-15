//! CAM geometry for the Manufacture tab: exact sections of a part in a
//! setup's work coordinates. Toolpaths themselves are computed by gc-cam in
//! the browser (or an agent's process); the server only has the B-rep.

use super::load_doc;
use super::vc::branch;
use super::Body;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
pub struct CamGeometryReq {
    /// The Component tab the part comes from.
    pub tab: String,
    /// Body id (or name); the first part when empty.
    #[serde(default)]
    pub part: String,
    #[serde(default)]
    pub configuration: Option<String>,
    /// The setup's WCS in model space.
    pub wcs: gc_features::cam::Wcs,
    /// WCS heights to section at (at most 400 are used).
    pub levels: Vec<f64>,
    /// Chord tolerance of the section polylines, mm (default 0.002).
    #[serde(default)]
    pub deflection: Option<f64>,
}

/// `POST /documents/{id}/branches/{b}/cam-geometry` at the branch head.
pub async fn cam_geometry(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<CamGeometryReq>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    if req.levels.is_empty() {
        return Err(ApiError::bad("levels: give at least one height"));
    }
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;
    st.geometry
        .cam_sections(&doc, req)
        .await
        .map(Json)
        .map_err(|e| ApiError::bad(e.to_string()))
}
