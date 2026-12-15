//! Uploaded files (CAD imports): upload, list, download, analyze.

use super::{audit, load_doc, require};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::store::blobs::{self, BlobInfo};
use crate::AppState;
use axum::body::Body as RawBody;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// Reduce a file name to its safe last path segment (no control chars, <= 255 chars).
pub(crate) fn sanitize_file_name(raw: &str) -> Option<String> {
    let name: String = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(255)
        .collect();
    if name.is_empty() || name == "." || name == ".." {
        None
    } else {
        Some(name)
    }
}

/// The file name from `X-Filename` (percent-encoded UTF-8 allowed), reduced
/// to its last path segment.
fn file_name(headers: &HeaderMap) -> ApiResult<String> {
    let raw = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::bad("the X-Filename header names the uploaded file"))?;
    let decoded = percent_decode(raw);
    sanitize_file_name(&decoded).ok_or_else(|| ApiError::bad("the file name is empty"))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `POST /documents/{id}/blobs`: the raw file as the body. Editors only.
pub async fn upload(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: RawBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required to upload files")?;
    let name = file_name(&headers)?;
    let limit_mb = st.config.max_upload_mb;
    let limit = usize::try_from(limit_mb.saturating_mul(1 << 20)).unwrap_or(usize::MAX);
    let data = axum::body::to_bytes(body, limit).await.map_err(|_| {
        ApiError::TooLarge(format!(
            "the file is larger than this server accepts ({limit_mb} MB)"
        ))
    })?;
    if data.is_empty() {
        return Err(ApiError::bad("the file is empty"));
    }
    let (did, uid, n) = (id.clone(), ctx.uid().to_string(), name.clone());
    let (blob, added) = st
        .db
        .call(move |c| blobs::put(c, &did, &n, &data, &uid))
        .await?;
    if added {
        audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "document.upload",
            "document",
            Some(id),
            &ctx.ip,
            json!({ "hash": blob.hash, "name": blob.name, "size": blob.size }),
        )
        .await?;
    }
    Ok((
        if added {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(json!({ "hash": blob.hash, "size": blob.size, "name": blob.name, "mime": blob.mime })),
    ))
}

/// `GET /documents/{id}/blobs`.
pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<BlobInfo>>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    Ok(Json(st.db.call(move |c| blobs::list(c, &id)).await?))
}

/// `GET /documents/{id}/blobs/{hash}`: the original bytes.
pub async fn download(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, hash)): Path<(String, String)>,
) -> ApiResult<Response> {
    let (doc_info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    if !(access.can_edit() || access.can_export) {
        audit(
            &st,
            Some(doc_info.org_id),
            Some(ctx.user.id.clone()),
            "export.denied",
            "document",
            Some(id),
            &ctx.ip,
            json!({ "kind": "blob", "hash": hash }),
        )
        .await?;
        return Err(ApiError::forbidden(
            "export permission required to download files",
        ));
    }
    let (did, h) = (id.clone(), hash.clone());
    let (info, data) = st
        .db
        .call(move |c| {
            let info = blobs::info(c, &did, &h)?.ok_or_else(|| ApiError::not_found("file"))?;
            let data = blobs::bytes(c, &did, &h)?.ok_or_else(|| ApiError::not_found("file"))?;
            Ok((info, data))
        })
        .await?;
    audit(
        &st,
        Some(doc_info.org_id),
        Some(ctx.user.id.clone()),
        "export",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "kind": "blob", "hash": info.hash, "name": info.name, "size": info.size }),
    )
    .await?;
    let ascii: String = info
        .name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "._- ".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    Ok((
        [
            (header::CONTENT_TYPE, info.mime.clone()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{ascii}\""),
            ),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".into(),
            ),
            // R7-G: images and PDFs are user content; never let a browser guess a riskier type.
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
        ],
        data,
    )
        .into_response())
}

#[derive(Deserialize, Default)]
pub struct AnalyzeReq {
    /// Heal before counting (default true, what the import feature does).
    #[serde(default)]
    pub heal: Option<bool>,
    /// Measure the parts' volumes instead (asked once the analysis is shown):
    /// answers `{ hash, volumes: {product id: mm³}, placed_mm3, volume_ms }`.
    #[serde(default)]
    pub volumes: bool,
}

/// `POST /documents/{id}/blobs/{hash}/analyze`: the product tree for the
/// import dialog.
pub async fn analyze(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, hash)): Path<(String, String)>,
    body: Option<Json<AnalyzeReq>>,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let (heal, volumes) = body
        .map(|Json(b)| (b.heal.unwrap_or(true), b.volumes))
        .unwrap_or((true, false));
    let (info, data) = st
        .db
        .call(move |c| {
            let info = blobs::info(c, &id, &hash)?.ok_or_else(|| ApiError::not_found("file"))?;
            let data = blobs::bytes(c, &id, &hash)?.ok_or_else(|| ApiError::not_found("file"))?;
            Ok((info, data))
        })
        .await?;
    let t0 = std::time::Instant::now();
    if volumes {
        let mut v = st
            .geometry
            .import_volumes(&info.hash, &info.name, Arc::new(data), heal)
            .await
            .map_err(|e| match e {
                crate::geometry::GeometryError::Failed(m) => ApiError::bad(m),
                e => ApiError::internal(e),
            })?;
        v["hash"] = json!(info.hash);
        v["volume_ms"] = json!(t0.elapsed().as_millis() as u64);
        return Ok(Json(v));
    }
    let mut v = st
        .geometry
        .analyze(&info.hash, &info.name, Arc::new(data), heal)
        .await
        .map_err(|e| match e {
            crate::geometry::GeometryError::Failed(m) => ApiError::bad(m),
            e => ApiError::internal(e),
        })?;
    v["hash"] = json!(info.hash);
    v["analyze_ms"] = json!(t0.elapsed().as_millis() as u64);
    Ok(Json(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_names() {
        assert_eq!(percent_decode("Base%20SO101.step"), "Base SO101.step");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("%C3%A9.step"), "é.step");
    }
}
