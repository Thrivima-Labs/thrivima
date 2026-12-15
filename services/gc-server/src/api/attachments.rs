//! R7-G: files in a document's blob store read for the assistant and for
//! reference images.
//!
//! - `GET  /documents/{id}/attachments/{hash}?id=a1`: "what the assistant
//!   sees" (kind, pages, sheets, sample rows, CAD tree, token estimates).
//! - `POST /documents/{id}/attachments/{hash}/read`: more of a file (rows,
//!   pages, text), the `read_attachment` tool.
//! - `POST /documents/{id}/blobs/{hash}/render`: a crop of an image, as PNG
//!   or grey levels, for `view_canvas` and `trace_canvas` (MCP).
//!
//! Anyone who can open the document can read its files; parsing runs off
//! the async runtime under [`attach::PARSE_TIME`].

use super::load_doc;
use crate::attach::{self, pdf, pic, sheet, Kind, Parsed};
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::blobs;
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::Json;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// Longest the volumes of a CAD attachment may take to measure.
const VOLUME_TIME: std::time::Duration = std::time::Duration::from_secs(20);

/// The blob's name and bytes, if `doc_id` holds it and `user_id` may open the document.
async fn blob(
    st: &AppState,
    user_id: &str,
    doc_id: &str,
    hash: &str,
) -> ApiResult<(String, Arc<Vec<u8>>)> {
    load_doc(st, user_id, doc_id, false).await?;
    let (id, h) = (doc_id.to_string(), hash.to_string());
    st.db
        .call(move |c| {
            let info = blobs::info(c, &id, &h)?.ok_or_else(|| ApiError::not_found("file"))?;
            let data = blobs::bytes(c, &id, &h)?.ok_or_else(|| ApiError::not_found("file"))?;
            Ok((info.name, Arc::new(data)))
        })
        .await
}

/// The attachment read (from the cache when this file was read before).
pub(crate) async fn parsed(
    st: &AppState,
    user_id: &str,
    doc_id: &str,
    hash: &str,
) -> ApiResult<Arc<Parsed>> {
    let (name, bytes) = blob(st, user_id, doc_id, hash).await?;
    if let Some(p) = attach::cached(hash, &name) {
        return Ok(p);
    }
    let kind = Kind::of(&name).ok_or_else(|| {
        ApiError::bad(format!(
            "`{name}` is not a file the assistant can read; attach {}",
            attach::SUPPORTED
        ))
    })?;
    let cad = if kind == Kind::Cad {
        // Reading a 20 MB assembly takes a while: twice the usual limit.
        let mut a = tokio::time::timeout(
            attach::PARSE_TIME * 2,
            st.geometry.analyze(hash, &name, bytes.clone(), true),
        )
        .await
        .map_err(|_| {
            ApiError::bad(format!(
                "`{name}` took longer than {} s to read",
                attach::PARSE_TIME.as_secs() * 2
            ))
        })?
        .map_err(|e| match e {
            crate::geometry::GeometryError::Failed(m) => ApiError::bad(m),
            e => ApiError::internal(e),
        })?;
        // Volumes are the slow part; a file too big to measure in time is described without them.
        if let Ok(Ok(v)) = tokio::time::timeout(
            VOLUME_TIME,
            st.geometry.import_volumes(hash, &name, bytes.clone(), true),
        )
        .await
        {
            if let (Some(products), Some(vols)) =
                (a["products"].as_array_mut(), v["volumes"].as_object())
            {
                for p in products {
                    if let Some(vol) = p["id"].as_str().and_then(|id| vols.get(id)) {
                        p["volume"] = vol.clone();
                    }
                }
            }
        }
        Some(a)
    } else {
        None
    };
    let n = name.clone();
    let task = tokio::task::spawn_blocking(move || attach::parse(&n, bytes, cad));
    let p = tokio::time::timeout(attach::PARSE_TIME, task)
        .await
        .map_err(|_| {
            ApiError::bad(format!(
                "`{name}` took longer than {} s to read",
                attach::PARSE_TIME.as_secs()
            ))
        })?
        .map_err(ApiError::internal)?
        .map_err(ApiError::bad)?;
    let p = Arc::new(p);
    attach::remember(hash, p.clone());
    Ok(p)
}

#[derive(Deserialize, Default)]
pub struct DigestQuery {
    /// How the chat names the attachment (`a1`); shown in the model's text.
    #[serde(default)]
    pub id: Option<String>,
}

pub async fn digest(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, hash)): Path<(String, String)>,
    Query(q): Query<DigestQuery>,
) -> ApiResult<Json<Value>> {
    let p = parsed(&st, &a.user.id, &id, &hash).await?;
    let mut d = p.digest(q.id.as_deref().unwrap_or("a1"));
    d["hash"] = json!(hash);
    Ok(Json(d))
}

#[derive(Deserialize, Default)]
pub struct ReadReq {
    #[serde(default)]
    pub id: Option<String>,
    /// Sheet name (default the first).
    #[serde(default)]
    pub sheet: Option<String>,
    /// First row (1-based, as the file counts them).
    #[serde(default)]
    pub start_row: Option<usize>,
    #[serde(default)]
    pub row_count: Option<usize>,
    /// PDF pages, "3-7".
    #[serde(default)]
    pub pages: Option<String>,
    /// Text: character offset.
    #[serde(default)]
    pub offset: Option<usize>,
}

const MAX_READ_ROWS: usize = 500;

/// The part of an attachment asked for, as the `read_attachment` tool returns it.
pub(crate) fn read_part(p: &Parsed, r: &ReadReq) -> Result<Value, String> {
    let id = r.id.as_deref().unwrap_or("a1");
    match p.kind {
        Kind::Sheet => {
            let s = match r.sheet.as_deref() {
                Some(name) => p.sheets.iter().find(|s| s.name == name).ok_or_else(|| {
                    format!(
                        "no sheet {name:?}; the sheets are {}",
                        p.sheets
                            .iter()
                            .map(|s| format!("{:?}", s.name))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                })?,
                None => p.sheets.first().ok_or("the file has no sheets")?,
            };
            let start = r.start_row.unwrap_or(1).max(1);
            let count = r.row_count.unwrap_or(100).clamp(1, MAX_READ_ROWS);
            if start > s.rows.len() {
                return Err(format!("sheet {:?} has {} rows", s.name, s.rows.len()));
            }
            Ok(json!({
                "sheet": s.name, "rows": s.total_rows, "cols": s.cols(),
                "start_row": start, "row_count": count.min(s.rows.len() + 1 - start),
                "text": sheet::rows_text(s, start - 1, count),
                "format": "row number, then the cells, tab-separated",
            }))
        }
        Kind::Pdf => {
            let pages = p.pdf.as_ref().map_or(0, |i| i.pages);
            let (a, b) = pdf::page_range(r.pages.as_deref().unwrap_or("1-5"), pages)?;
            let b = b.min(a + 19);
            if a > pdf::TEXT_PAGES {
                return Err(format!(
                    "text is read from the first {} pages only",
                    pdf::TEXT_PAGES
                ));
            }
            Ok(json!({ "pages": pages, "range": format!("{a}-{b}"), "text": p.pdf_text(a, b) }))
        }
        Kind::Text => {
            let off = r.offset.unwrap_or(0);
            let total = p.text.chars().count();
            let chunk: String = p
                .text
                .chars()
                .skip(off)
                .take(attach::MAX_TEXT_CHARS)
                .collect();
            Ok(
                json!({ "chars": total, "offset": off, "text": chunk, "more": off + attach::MAX_TEXT_CHARS < total }),
            )
        }
        _ => Ok(json!({ "text": p.model_text(id), "digest": p.digest(id) })),
    }
}

pub async fn read(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, hash)): Path<(String, String)>,
    body: Option<Json<ReadReq>>,
) -> ApiResult<Json<Value>> {
    let r = body.map(|Json(b)| b).unwrap_or_default();
    let p = parsed(&st, &a.user.id, &id, &hash).await?;
    let mut v = read_part(&p, &r).map_err(ApiError::bad)?;
    v["name"] = json!(p.name);
    v["kind"] = json!(p.kind.as_str());
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct RenderReq {
    /// Source pixels to keep: [x, y, width, height]; default the whole image.
    #[serde(default)]
    pub rect: Option<[f64; 4]>,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    /// Long edge of the result in pixels (default 1568).
    #[serde(default)]
    pub edge: Option<u32>,
    /// `png` (default) or `gray` (one byte per pixel, for edge tracing).
    #[serde(default)]
    pub format: Option<String>,
}

pub async fn render(
    State(st): State<AppState>,
    a: AuthUser,
    Path((id, hash)): Path<(String, String)>,
    Json(r): Json<RenderReq>,
) -> ApiResult<Json<Value>> {
    let (name, bytes) = blob(&st, &a.user.id, &id, &hash).await?;
    if Kind::of(&name) != Some(Kind::Image) {
        return Err(ApiError::bad(format!("`{name}` is not an image")));
    }
    let gray = match r.format.as_deref().unwrap_or("png") {
        "png" => false,
        "gray" => true,
        f => {
            return Err(ApiError::bad(format!(
                "format must be png or gray, not {f:?}"
            )))
        }
    };
    let crop = pic::Crop {
        rect: r.rect,
        flip_h: r.flip_h,
        flip_v: r.flip_v,
        edge: r.edge.unwrap_or(pic::MODEL_EDGE),
    };
    let task = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let img = pic::decode(&bytes)?;
        let (sw, sh) = (img.width(), img.height());
        let c = pic::crop(&img, crop)?;
        let (w, h) = (c.img.width(), c.img.height());
        let b64 = base64::engine::general_purpose::STANDARD;
        let (data, media) = if gray {
            (
                b64.encode(c.img.to_luma8().into_raw()),
                "application/x-gray8",
            )
        } else {
            let (b, m) = pic::encode(&c.img, false)?;
            (b64.encode(b), m)
        };
        Ok(
            json!({ "media_type": media, "data": data, "width": w, "height": h, "rect": c.rect, "source": { "width": sw, "height": sh } }),
        )
    });
    let v = tokio::time::timeout(attach::PARSE_TIME, task)
        .await
        .map_err(|_| ApiError::bad("the image took too long to read"))?
        .map_err(ApiError::internal)?
        .map_err(ApiError::bad)?;
    Ok(Json(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_rows_pages_and_text() {
        let mut csv = String::from("Part,Qty\n");
        for i in 0..50 {
            csv.push_str(&format!("P{i},{i}\n"));
        }
        let p = attach::parse("bom.csv", Arc::new(csv.into_bytes()), None).unwrap();
        let v = read_part(
            &p,
            &ReadReq {
                start_row: Some(40),
                row_count: Some(5),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            v["text"].as_str().unwrap().lines().next().unwrap(),
            "40\tP38\t38"
        );
        assert!(read_part(
            &p,
            &ReadReq {
                sheet: Some("nope".into()),
                ..Default::default()
            }
        )
        .unwrap_err()
        .contains("\"bom.csv\""));
        let pdf = attach::pdf::tests::make(&["one", "two", "three"]);
        let p = attach::parse("d.pdf", Arc::new(pdf), None).unwrap();
        let v = read_part(
            &p,
            &ReadReq {
                pages: Some("2-3".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(v["text"].as_str().unwrap().starts_with("[page 2]\ntwo"));
        let t = attach::parse("n.md", Arc::new(b"# Notes\nhello".to_vec()), None).unwrap();
        assert_eq!(
            read_part(
                &t,
                &ReadReq {
                    offset: Some(7),
                    ..Default::default()
                }
            )
            .unwrap()["text"],
            "\nhello"
        );
    }
}
