//! Administrative maintenance: permanent purge of trashed documents.

use super::{audit, Q};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::perm::OrgRole;
use crate::store::{docs, orgs};
use crate::util::now_ms;
use crate::AppState;
use axum::extract::State;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;

/// Purge documents trashed more than `days` days ago in `org_id` (every org
/// if `None`). Each purge is audited. Returns the purged documents.
pub async fn purge_trash(
    st: &AppState,
    org_id: Option<String>,
    days: i64,
    actor: Option<String>,
    ip: &str,
) -> ApiResult<usize> {
    Ok(purge(st, org_id, days, actor, ip).await?.len())
}

async fn purge(
    st: &AppState,
    org_id: Option<String>,
    days: i64,
    actor: Option<String>,
    ip: &str,
) -> ApiResult<Vec<docs::TrashedDoc>> {
    let cutoff = now_ms().saturating_sub(days.max(0).saturating_mul(86_400_000));
    // `days = 0` purges everything already in the trash.
    let cutoff = if days <= 0 { i64::MAX } else { cutoff };
    let due = st
        .db
        .call(move |c| docs::trashed_before(c, org_id.as_deref(), cutoff))
        .await?;
    for d in &due {
        let id = d.id.clone();
        let branches = st.db.call(move |c| docs::purge_document(c, &id)).await?;
        for b in branches {
            st.hub.close_branch(&b, "document deleted").await;
        }
        audit(
            st,
            Some(d.org_id.clone()),
            actor.clone(),
            "document.purge",
            "document",
            Some(d.id.clone()),
            ip,
            json!({ "name": d.name, "trashed_at": d.trashed_at, "retention_days": days }),
        )
        .await?;
    }
    Ok(due)
}

#[derive(Deserialize)]
pub struct PurgeQ {
    /// Minimum days in the trash (default 30; 0 = everything in the trash).
    pub days: Option<i64>,
    /// Limit to one org; default: every org you own.
    pub org_id: Option<String>,
}

#[derive(Serialize)]
pub struct PurgeResp {
    pub purged: Vec<docs::TrashedDoc>,
}

/// `POST /admin/purge-trash`: org owners only.
pub async fn purge_trash_handler(
    State(st): State<AppState>,
    ctx: Ctx,
    Q(q): Q<PurgeQ>,
) -> ApiResult<Json<PurgeResp>> {
    let days = q.days.unwrap_or(30);
    if !(0..=36_500).contains(&days) {
        return Err(ApiError::bad("days must be between 0 and 36500"));
    }
    let uid = ctx.user.id.clone();
    let wanted = q.org_id.clone();
    let owned: Vec<String> = st
        .db
        .call(move |c| {
            let mine: Vec<String> = orgs::list_for_user(c, &uid)?
                .into_iter()
                .filter(|o| o.role == Some(OrgRole::Owner))
                .map(|o| o.id)
                .collect();
            Ok(match wanted {
                Some(o) if mine.contains(&o) => vec![o],
                Some(_) => {
                    return Err(ApiError::forbidden(
                        "organization owner role required to purge the trash",
                    ))
                }
                None => mine,
            })
        })
        .await?;
    if owned.is_empty() {
        return Err(ApiError::forbidden(
            "organization owner role required to purge the trash",
        ));
    }
    let mut purged = Vec::new();
    for org in owned {
        purged.extend(purge(&st, Some(org), days, Some(ctx.user.id.clone()), &ctx.ip).await?);
    }
    Ok(Json(PurgeResp { purged }))
}
