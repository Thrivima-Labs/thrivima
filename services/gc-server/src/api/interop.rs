//! Mesh import endpoint for Wavefront `.obj` and `.3mf` files.
//!
//! Parses the uploaded blob in pure Rust (`gc_features::mesh_import`), applies
//! optional unit scaling, bridges into a normalized binary STL blob for the
//! OCCT import pipeline, and optionally inserts an `import` feature into the
//! target Component tab.

use super::vc::branch;
use super::{load_doc, require, Body};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::session::Edit;
use crate::store::blobs;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use gc_core::{order, Feature, Op, ParamValue, TabKind};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
pub struct ImportMeshReq {
    pub blob_hash: String,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub tab_id: Option<String>,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub dry_run: bool,
}

fn unit_scale_to_mm(unit: Option<&str>) -> Result<f64, ApiError> {
    match unit.unwrap_or("mm").trim().to_ascii_lowercase().as_str() {
        "mm" | "millimeter" | "millimeters" => Ok(1.0),
        "cm" | "centimeter" | "centimeters" => Ok(10.0),
        "m" | "meter" | "meters" => Ok(1000.0),
        "in" | "inch" | "inches" => Ok(25.4),
        "ft" | "foot" | "feet" => Ok(304.8),
        other => Err(ApiError::bad(format!(
            "unsupported mesh unit `{other}` (use mm, cm, m, in, ft)"
        ))),
    }
}

/// `POST /documents/{id}/branches/{b}/import-mesh`: parse `.obj` or `.3mf`,
/// compute watertightness & bbox summary, bridge to binary STL, and optionally
/// insert an `import` feature on the target Component tab.
pub async fn import_mesh(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<ImportMeshReq>,
) -> ApiResult<Json<Value>> {
    let (_, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    if !req.dry_run {
        require(access.can_edit(), "editor role required to import meshes")?;
    }
    let br = branch(&st, &id, &b).await?;
    let (_, doc) = st.hub.head(&id, &br.id).await?;

    let (did, bhash) = (id.clone(), req.blob_hash.clone());
    let (stored, bytes) = st
        .db
        .call(move |c| -> ApiResult<_> {
            let info = blobs::info(c, &did, &bhash)?
                .ok_or_else(|| ApiError::not_found(format!("blob `{bhash}`")))?;
            let data = blobs::bytes(c, &did, &info.hash)?
                .ok_or_else(|| ApiError::not_found(format!("blob bytes `{}`", info.hash)))?;
            Ok((info, data))
        })
        .await?;

    let fname = req.filename.clone().unwrap_or_else(|| stored.name.clone());
    let fmt = req
        .format
        .as_deref()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| {
            if fname.to_ascii_lowercase().ends_with(".3mf") {
                "3mf".into()
            } else {
                "obj".into()
            }
        });
    let scale = if fmt == "obj" {
        unit_scale_to_mm(req.unit.as_deref())?
    } else {
        1.0
    };

    let fmt_for_task = fmt.clone();
    let (summary, stl_bytes) = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let mut meshes = match fmt_for_task.as_str() {
            "obj" => gc_features::mesh_import::parse_obj(&bytes)?,
            "3mf" => gc_features::mesh_import::parse_3mf(&bytes)?,
            other => return Err(format!("unsupported mesh format `{other}` (use obj or 3mf)")),
        };
        if (scale - 1.0).abs() > 1e-12 {
            for m in &mut meshes {
                for v in &mut m.vertices {
                    v[0] *= scale;
                    v[1] *= scale;
                    v[2] *= scale;
                }
            }
        }
        let summary = gc_features::mesh_import::mesh_summary_with_format(&meshes, &fmt_for_task);
        let stl = gc_features::mesh_import::mesh_to_stl_bytes(&meshes);
        Ok((summary, stl))
    })
    .await
    .map_err(ApiError::internal)?
    .map_err(ApiError::bad)?;

    if req.dry_run {
        return Ok(Json(json!({
            "ok": true,
            "dry_run": true,
            "applied": false,
            "summary": summary,
            "stl_bytes": stl_bytes.len(),
        })));
    }

    let stl_name = format!(
        "{}.stl",
        fname
            .trim_end_matches(".obj")
            .trim_end_matches(".OBJ")
            .trim_end_matches(".3mf")
            .trim_end_matches(".3MF")
    );
    let (did2, uid, sname, sbytes) = (
        id.clone(),
        ctx.uid().to_string(),
        stl_name.clone(),
        stl_bytes,
    );
    let (stl_info, _) = st
        .db
        .call(move |c| blobs::put(c, &did2, &sname, &sbytes, &uid))
        .await?;
    let stl_hash = stl_info.hash;

    let target_tab = if let Some(tid) = &req.tab_id {
        doc.tabs
            .values()
            .find(|t| (t.id == *tid || t.name == *tid) && matches!(t.kind, TabKind::PartStudio(_)))
            .map(|t| t.id.clone())
            .ok_or_else(|| ApiError::not_found(format!("Component tab `{tid}`")))?
    } else {
        doc.ordered_tabs()
            .into_iter()
            .find(|t| matches!(t.kind, TabKind::PartStudio(_)))
            .map(|t| t.id.clone())
            .ok_or_else(|| ApiError::bad("document has no Component tab"))?
    };

    let last_order = match doc.tabs.get(&target_tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => ps.ordered_features().last().map(|f| f.order.clone()),
        _ => None,
    };
    let fid = format!("imp_{}", &stl_hash[..8]);
    let mut params = BTreeMap::new();
    params.insert("file".into(), ParamValue::Text(stl_hash.clone()));
    params.insert("file_name".into(), ParamValue::Text(stl_name.clone()));
    let feature = Feature {
        id: fid.clone(),
        name: req
            .name
            .clone()
            .unwrap_or_else(|| format!("Import {fname}")),
        kind: "import".into(),
        order: order::key_between(last_order.as_deref(), None),
        suppressed: false,
        params,
    };
    let op = Op::AddFeature {
        tab: target_tab.clone(),
        feature,
    };
    let applied = st
        .hub
        .edit(
            &id,
            &br.id,
            0,
            ctx.uid(),
            access,
            None,
            Edit::Op {
                op,
                summary: crate::vcs::summary::clean_label(Some(&format!("Import mesh {fname}"))),
                bypass_protection: false,
                expect_seq: None,
                base: None,
                op_id: None,
            },
        )
        .await?;

    Ok(Json(json!({
        "ok": true,
        "dry_run": false,
        "applied": true,
        "seq": applied.seq,
        "tab_id": target_tab,
        "feature_id": fid,
        "stl_blob_hash": stl_hash,
        "stl_name": stl_name,
        "summary": summary,
    })))
}
