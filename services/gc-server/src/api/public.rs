//! Documents published for anyone to view, read-only: the head of their main
//! branch. Owners publish and unpublish (`PUT /documents/{id}/public`);
//! anyone, signed in or not, reads (`GET /public/documents/{id}`) and builds
//! a tab's geometry (`POST /public/documents/{id}/regenerate`). Nothing a
//! viewer sends is saved; the document they see is the stored one, so its
//! imported files resolve as they do for its owner, and its rebuilds share the
//! main branch's regeneration cache.
//!
//! Rebuilds are rate limited per client IP and run at most [`SLOTS`] at once.

use super::{audit, load_doc, Body};
use crate::auth::{ClientIp, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::state::{Limit, RateLimiter};
use crate::store::vcs::{self, Branch};
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::Semaphore;

/// Tab rebuilds per client IP: an assembly opening asks for each Component it uses.
const LIMIT: (u32, Duration) = (120, Duration::from_secs(60));
const SLOTS: usize = 3;
/// Longest a public or share-link rebuild may run, in seconds.
const PUBLIC_REBUILD_SECS: u64 = 20;

fn slots() -> &'static Semaphore {
    static S: OnceLock<Semaphore> = OnceLock::new();
    S.get_or_init(|| Semaphore::new(SLOTS))
}

#[derive(Deserialize)]
pub struct PublishReq {
    pub public: bool,
}

pub async fn set_public(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<PublishReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    if !access.can_manage() {
        return Err(ApiError::forbidden(
            "only the document's owner or an org admin can publish it",
        ));
    }
    let (doc, uid, on) = (id.clone(), ctx.user.id.clone(), req.public);
    st.db
        .call(move |c| {
            if on {
                c.execute(
                    "INSERT OR IGNORE INTO public_documents (doc_id, published_by, published_at) VALUES (?1, ?2, ?3)",
                    rusqlite::params![doc, uid, crate::util::now_ms()],
                )?;
            } else {
                c.execute("DELETE FROM public_documents WHERE doc_id = ?1", [&doc])?;
            }
            Ok(())
        })
        .await?;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "document.public",
        "document",
        Some(id.clone()),
        &ctx.ip,
        json!({ "public": req.public }),
    )
    .await?;
    Ok(Json(json!({ "id": id, "public": req.public })))
}

/// Resolve `"main"` if present, otherwise the document's first branch (so
/// renaming `"main"` does not break published documents or share links).
async fn default_branch(st: &AppState, id: &str) -> ApiResult<Branch> {
    let did = id.to_string();
    st.db
        .call(move |c| {
            let list = vcs::list_branches(c, &did)?;
            list.iter()
                .find(|b| b.name == "main")
                .cloned()
                .or_else(|| list.into_iter().next())
                .ok_or_else(|| ApiError::not_found("branch"))
        })
        .await
}

/// The document's name, if it is published and not in the trash.
async fn published(st: &AppState, id: &str) -> ApiResult<String> {
    let d = id.to_string();
    st.db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT d.name FROM public_documents p JOIN documents d ON d.id = p.doc_id WHERE p.doc_id = ?1 AND d.trashed_at IS NULL",
                [&d],
                |r| r.get::<_, String>(0),
            )
            .optional()?)
        })
        .await?
        .ok_or_else(|| ApiError::not_found("public document"))
}

pub async fn get_public(
    State(st): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let name = published(&st, &id).await?;
    let br = default_branch(&st, &id).await?;
    let (seq, doc) = st.hub.head(&id, &br.id).await?;
    Ok(Json(
        json!({ "id": id, "name": name, "seq": seq, "doc": doc }),
    ))
}

#[derive(Deserialize)]
pub struct PublicRegenReq {
    pub tab_id: String,
    #[serde(default)]
    pub configuration: Option<String>,
}

pub async fn regenerate_public(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    Path(id): Path<String>,
    Body(req): Body<PublicRegenReq>,
) -> ApiResult<Json<Value>> {
    published(&st, &id).await?;
    let br = default_branch(&st, &id).await?;
    regenerate_branch(&st, &ip, &id, &br, req).await
}

/// Rebuild a tab of the resolved branch for someone who may only view it:
/// a published document's visitor, or a share link's (documents.rs).
pub(super) async fn regenerate_branch(
    st: &AppState,
    ip: &str,
    id: &str,
    br: &Branch,
    req: PublicRegenReq,
) -> ApiResult<Json<Value>> {
    allow_rebuild(st, ip).await?;
    let (_, doc, doc_hash) = st.hub.head_shared(id, &br.id).await?;
    // The branch's slot: a viewer reuses what its editors' rebuilds left in the cache.
    regenerate_doc(st, doc, Some(doc_hash), &br.id, req).await
}

/// Count one public rebuild against `ip`. Its own step, so that a refused request
/// costs nothing: call it before loading the state to rebuild.
pub async fn allow_rebuild(st: &AppState, ip: &str) -> ApiResult<()> {
    RateLimiter::new(
        st.state.clone(),
        "public.regen",
        Limit::new(LIMIT.0, LIMIT.1),
    )
    .check(ip)
    .await
}

/// Rebuild a tab of a given document state for someone who may only view it.
/// Callers ask [`allow_rebuild`] first. `slot` names the regeneration cache's slot.
/// Links to other documents are not followed: they may be private.
pub async fn regenerate_doc(
    st: &AppState,
    doc: std::sync::Arc<gc_core::Document>,
    doc_hash: Option<String>,
    slot: &str,
    req: PublicRegenReq,
) -> ApiResult<Json<Value>> {
    let _permit = tokio::time::timeout(Duration::from_secs(60), slots().acquire())
        .await
        .map_err(|_| ApiError::TooManyRequests {
            retry_after_secs: 5,
        })?
        .map_err(ApiError::internal)?;
    let v = st
        .geometry
        .regenerate_shared(
            doc,
            &req.tab_id,
            None,
            req.configuration.as_deref(),
            gc_features::regen::Sources::new(),
            crate::geometry::RegenOptions {
                branch: Some(slot.to_string()),
                known_bodies: Vec::new(),
                doc_hash,
                time_limit: Some(Duration::from_secs(PUBLIC_REBUILD_SECS)),
                ..Default::default()
            },
        )
        .await
        .map_err(|e| match e {
            crate::geometry::GeometryError::NoTab(t) => ApiError::not_found(format!("tab `{t}`")),
            e => ApiError::internal(e),
        })?;
    Ok(Json(v))
}
