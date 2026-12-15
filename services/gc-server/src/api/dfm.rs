//! R7-I: design-for-manufacturing checks on a Component at a branch head
//! (`gc_features::regen::dfm`), shaped like R7-F's `/analysis`: results come
//! back as data and nothing in the document changes. With `stream: true`
//! the answer is NDJSON, one line per check as it finishes and the report
//! last; closing the request cancels the run. The release gate
//! ([`gate`]) runs the same checks on the released version.

use super::load_doc;
use super::vc::branch;
use super::Body;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::geometry::GeometryError;
use crate::AppState;
use axum::body::{Body as RawBody, Bytes};
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use gc_core::{Document, Op, TabKind};
use gc_features::regen::dfm::{self, DfmRequest};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
pub struct DfmReq {
    /// The Component tab; the first one when absent.
    #[serde(default)]
    pub tab: Option<String>,
    #[serde(default)]
    pub configuration: Option<String>,
    /// Ops applied on top of the head first (staged changes, a fix preview); never saved.
    #[serde(default)]
    pub preview: Vec<Op>,
    /// `run` (default) or `catalog` (processes, checks, packs and the profile).
    #[serde(default)]
    pub action: Option<String>,
    /// NDJSON rows as checks finish.
    #[serde(default)]
    pub stream: bool,
    #[serde(flatten)]
    pub request: DfmRequest,
}

fn geo_err(e: GeometryError) -> ApiError {
    match e {
        GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
        GeometryError::Failed(m) => ApiError::bad(m),
    }
}

fn studio(doc: &Document, tab: Option<&str>) -> ApiResult<String> {
    match tab {
        Some(t) => match doc.tabs.get(t).map(|x| &x.kind) {
            Some(TabKind::PartStudio(_)) => Ok(t.to_string()),
            Some(_) => Err(ApiError::bad(format!("tab `{t}` is not a Component"))),
            None => Err(ApiError::not_found(format!("tab `{t}`"))),
        },
        None => doc
            .ordered_tabs()
            .into_iter()
            .find(|t| matches!(t.kind, TabKind::PartStudio(_)))
            .map(|t| t.id.clone())
            .ok_or_else(|| ApiError::bad("the document has no Component")),
    }
}

/// `POST /documents/{id}/branches/{b}/dfm`.
pub async fn dfm(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, b)): Path<(String, String)>,
    Body(req): Body<DfmReq>,
) -> ApiResult<Response> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let br = branch(&st, &id, &b).await?;
    let (_, mut doc) = st.hub.head(&id, &br.id).await?;
    for (i, op) in req.preview.iter().enumerate() {
        gc_core::apply(&mut doc, op)
            .map_err(|e| ApiError::bad(format!("preview op {i} is invalid: {e}")))?;
    }
    let tab = studio(&doc, req.tab.as_deref())?;
    if req.action.as_deref() == Some("catalog") {
        return Ok(Json(dfm::catalog(Some(&doc), Some(&tab))).into_response());
    }
    if let Some(a) = req.action.as_deref().filter(|a| *a != "run") {
        return Err(ApiError::bad(format!(
            "unknown action `{a}`: run or catalog"
        )));
    }
    let sources = super::derived::sources_for(&st, &a.user.id, &doc).await?;
    let (r, cfg) = (req.request, req.configuration);
    if !req.stream {
        let d = doc.clone();
        let t = tab.clone();
        let out = st
            .geometry
            .with_part_studio(
                &doc,
                &tab,
                cfg.as_deref(),
                sources,
                Box::new(move |rg| dfm::run(rg, &d, &t, &r, &mut |_| true)),
            )
            .await
            .map_err(geo_err)?;
        return Ok(Json(out).into_response());
    }
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let st2 = st.clone();
    tokio::spawn(async move {
        let d = doc.clone();
        let t = tab.clone();
        let rows = tx.clone();
        let f: crate::geometry::PartStudioFn = Box::new(move |rg| {
            dfm::run(rg, &d, &t, &r, &mut |row| {
                // A closed request stops the run between checks.
                rows.send(format!("{row}\n")).is_ok()
            })
        });
        let last = match st2
            .geometry
            .with_part_studio(&doc, &tab, cfg.as_deref(), sources, f)
            .await
        {
            Ok(v) => v,
            Err(e) => json!({ "type": "error", "ok": false, "error": e.to_string() }),
        };
        let _ = tx.send(format!("{last}\n"));
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv()
            .await
            .map(|s| (Ok::<_, std::io::Error>(Bytes::from(s)), rx))
    });
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        RawBody::from_stream(stream),
    )
        .into_response())
}

/// The release gate: every Component in the release that declares a
/// process is checked on the released version itself (never the client's
/// report). Returns the report (null when the gate is off everywhere).
pub async fn gate(st: &AppState, user: &str, doc: &Document, tabs: &[String]) -> ApiResult<Value> {
    let mut studios = Vec::new();
    for t in tabs {
        if studios.contains(t)
            || !matches!(
                doc.tabs.get(t).map(|x| &x.kind),
                Some(TabKind::PartStudio(_))
            )
        {
            continue;
        }
        if dfm::gate_mode(&dfm::doc_context(doc, t)) != "off" {
            studios.push(t.clone());
        }
    }
    if studios.is_empty() {
        return Ok(Value::Null);
    }
    let mut reports = Vec::new();
    let (mut errors, mut warnings, mut waived, mut block) = (0u64, 0u64, 0u64, false);
    for t in studios {
        let mode = dfm::gate_mode(&dfm::doc_context(doc, &t));
        let sources = super::derived::sources_for(st, user, doc).await?;
        let (d, tt) = (doc.clone(), t.clone());
        let out = match st
            .geometry
            .with_part_studio(doc, &t, None, sources, Box::new(move |rg| dfm::run(rg, &d, &tt, &DfmRequest::default(), &mut |_| true)))
            .await
        {
            Ok(v) => v,
            // Without a kernel (or a model that does not rebuild) the check cannot run: a blocking gate
            // stops the release, a warning gate records why in the report.
            Err(e) if mode == "block" => return Err(ApiError::conflict(format!("manufacturability: the check could not run on the released version, and the DFM gate is set to block: {e}"))),
            Err(e) => {
                let name = doc.tabs.get(&t).map(|x| x.name.clone()).unwrap_or_default();
                reports.push(json!({ "tab": t, "name": name, "gate": { "mode": mode }, "error": e.to_string() }));
                continue;
            }
        };
        let s = &out["summary"];
        errors += s["errors"].as_u64().unwrap_or(0);
        warnings += s["warnings"].as_u64().unwrap_or(0);
        waived += s["waived"].as_u64().unwrap_or(0);
        block |= out["gate"]["blocks"] == true;
        let name = doc.tabs.get(&t).map(|x| x.name.clone()).unwrap_or_default();
        reports.push(json!({ "tab": t, "name": name, "gate": out["gate"], "summary": out["summary"], "matrix": out["matrix"], "issues": out["issues"] }));
    }
    Ok(
        json!({ "format": "graphicad-dfm-report/1", "errors": errors, "warnings": warnings, "waived": waived, "blocks": block, "tabs": reports }),
    )
}
