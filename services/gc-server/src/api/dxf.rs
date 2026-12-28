//! `POST /documents/{id}/blobs/{hash}/dxf`: an uploaded DXF read as
//! sketches (crate gc-dxf). Answers the import report and each layer's
//! sketch geometry; given a Component (`tab`), also the one batch op that
//! adds the sketches there, which the client applies through the usual ops
//! endpoint so it is checked, rebuilt and undone like any other edit.
//!
//! A file that cannot be imported whole (DWG, binary DXF, block
//! references) is a 400 with a message that says what to do instead.

use super::vc::branch;
use super::{load_doc, require};
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::blobs;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use gc_core::TabKind;
use gc_dxf::{LayerMode, ReadOptions, Unit};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct DxfReq {
    /// `top` (default), `front`, `right`, or a plane ref such as `plane:…`.
    #[serde(default)]
    pub plane: Option<String>,
    /// One sketch per layer or one for the file; default per layer when
    /// two or more layers hold geometry.
    #[serde(default)]
    pub layers: Option<LayerMode>,
    /// Bring in only these layers (names as the report lists them); default all.
    #[serde(default)]
    pub only_layers: Option<Vec<String>>,
    /// Read the file in this unit instead of its `$INSUNITS` (`in`, `mm`, …).
    #[serde(default)]
    pub units: Option<String>,
    /// With `tab`: the branch whose head the op is planned against (default main).
    #[serde(default)]
    pub branch: Option<String>,
    /// A Component tab id: answer `plan` too.
    #[serde(default)]
    pub tab: Option<String>,
    /// `false` leaves the layers' sketch geometry out of the answer (the
    /// report only; `plan.op` still carries it).
    #[serde(default)]
    pub geometry: Option<bool>,
}

fn new_feature_id() -> String {
    let u = uuid::Uuid::new_v4().simple().to_string();
    format!("f{}", &u[..10])
}

pub async fn dxf(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, hash)): Path<(String, String)>,
    body: Option<Json<DxfReq>>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, &a.user.id, &id, false).await?;
    let req = body.map(|Json(b)| b).unwrap_or_default();
    let unit = match req.units.as_deref() {
        None => None,
        Some(u) => Some(Unit::from_name(u).ok_or_else(|| {
            ApiError::bad(format!(
                "unknown unit {u:?}; use one of {}",
                Unit::names().collect::<Vec<_>>().join(", ")
            ))
        })?),
    };
    let plane_in = req.plane.as_deref().unwrap_or("top");
    let plane = gc_dxf::plan::plane_ref(plane_in).ok_or_else(|| {
        ApiError::bad(format!(
            "plane {plane_in:?} is not top, front, right or a plane ref (plane:…)"
        ))
    })?;
    let (info, data) = {
        let (d, h) = (id.clone(), hash.clone());
        st.db
            .call(move |c| {
                let info = blobs::info(c, &d, &h)?.ok_or_else(|| ApiError::not_found("file"))?;
                let data = blobs::bytes(c, &d, &h)?.ok_or_else(|| ApiError::not_found("file"))?;
                Ok((info, data))
            })
            .await?
    };
    let name = info.name.clone();
    let t0 = std::time::Instant::now();
    // Parsing and spline fitting are CPU work: keep them off the async workers.
    let (drawing, imp) =
        tokio::task::spawn_blocking(move || gc_dxf::import(&data, &name, &ReadOptions { unit }))
            .await
            .map_err(ApiError::internal)?
            .map_err(|e| ApiError::bad(e.to_string()))?;
    let mode = req.layers.unwrap_or(imp.default_layers);
    if let Some(only) = &req.only_layers {
        let known: Vec<&str> = imp.layers.iter().map(|l| l.name.as_str()).collect();
        if let Some(bad) = only.iter().find(|n| !known.contains(&n.as_str())) {
            return Err(ApiError::bad(format!(
                "the file has no layer {bad:?} with geometry; its layers are {}",
                known.join(", ")
            )));
        }
        if only.is_empty() {
            return Err(ApiError::bad(
                "only_layers is empty: name at least one layer",
            ));
        }
    }
    let mut v = serde_json::to_value(&imp).map_err(ApiError::internal)?;
    v["hash"] = json!(info.hash);
    v["mode"] = json!(mode);
    v["plane"] = json!(plane);
    v["read_ms"] = json!(t0.elapsed().as_millis() as u64);
    if let Some(only) = &req.only_layers {
        v["only_layers"] = json!(only);
    }

    if let Some(tab) = req.tab.as_deref() {
        require(
            access.can_edit(),
            "editor role required to import into a Component",
        )?;
        let br = branch(&st, &id, req.branch.as_deref().unwrap_or("main")).await?;
        let (seq, doc) = st.hub.head(&id, &br.id).await?;
        let ps = match doc.tabs.get(tab).map(|t| &t.kind) {
            Some(TabKind::PartStudio(ps)) => ps,
            Some(_) => return Err(ApiError::bad(format!("tab {tab:?} is not a Component"))),
            None => return Err(ApiError::not_found(format!("tab `{tab}`"))),
        };
        let parts = gc_dxf::sketches_of(&drawing, &imp, mode, req.only_layers.as_deref());
        let plan = gc_dxf::plan::plan(
            ps,
            tab,
            &plane,
            &info.name,
            mode,
            parts,
            &mut new_feature_id,
        );
        v["plan"] = serde_json::to_value(&plan).map_err(ApiError::internal)?;
        v["plan"]["base_seq"] = json!(seq);
        v["plan"]["branch"] = json!(br.name);
    }
    if req.geometry == Some(false) {
        if let Some(layers) = v["layers"].as_array_mut() {
            for l in layers {
                if let Some(o) = l.as_object_mut() {
                    o.remove("geometry");
                }
            }
        }
    }
    Ok(Json(v))
}
