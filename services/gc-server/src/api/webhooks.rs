//! `/orgs/{org}/webhooks`: organization admins register outgoing webhooks,
//! read their delivery log, rotate secrets and send test events
//! (crate::webhooks has the delivery side).

use super::{audit, Body, Q};
use crate::auth::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::state::{Limit, RateLimiter};
use crate::store::webhooks::{self as store, Changes, Delivery, NewWebhook, Webhook};
use crate::util::{new_id, new_secret, now_ms};
use crate::webhooks::{self, EVENTS, ROTATION_GRACE_MS};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

/// Webhooks per organization.
const MAX_WEBHOOKS: i64 = 20;
/// Per-org limits on manual webhook enqueues so one tenant cannot starve the
/// shared global webhook delivery queue.
const PING_LIMIT: (u32, Duration) = (10, Duration::from_secs(60));
const REDELIVER_LIMIT: (u32, Duration) = (20, Duration::from_secs(60));

async fn require_admin(st: &AppState, ctx: &Ctx, org_id: &str) -> ApiResult<()> {
    let (uid, oid) = (ctx.user.id.clone(), org_id.to_string());
    st.db
        .call(move |c| super::orgs::require_admin(c, &oid, &uid))
        .await?;
    Ok(())
}

fn check_events(events: &[String]) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for e in events {
        let e = e.trim();
        if !EVENTS.contains(&e) {
            return Err(ApiError::bad(format!(
                "unknown event `{e}`; the events are {}",
                EVENTS.join(", ")
            )));
        }
        if !out.iter().any(|x| x == e) {
            out.push(e.to_string());
        }
    }
    if out.is_empty() {
        return Err(ApiError::bad("choose at least one event"));
    }
    Ok(out)
}

fn check_description(d: &str) -> ApiResult<String> {
    let d = d.trim();
    if d.chars().count() > 200 {
        return Err(ApiError::bad(
            "the description is too long (at most 200 characters)",
        ));
    }
    Ok(d.to_string())
}

/// Syntax and the SSRF guard, as the delivery will apply them.
async fn check_url(st: &AppState, raw: &str) -> ApiResult<String> {
    let url = webhooks::parse_target(raw).map_err(|e| ApiError::bad(e.to_string()))?;
    webhooks::resolve_target(&url, st.webhooks.allow_private)
        .await
        .map_err(|e| ApiError::bad(e.to_string()))?;
    Ok(url.to_string())
}

#[derive(Serialize)]
pub struct EventsResp {
    pub events: &'static [&'static str],
}

/// `GET /orgs/{org}/webhooks`
pub async fn list(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
) -> ApiResult<Json<Vec<Webhook>>> {
    require_admin(&st, &ctx, &org_id).await?;
    Ok(Json(st.db.call(move |c| store::list(c, &org_id)).await?))
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub url: String,
    pub events: Vec<String>,
    #[serde(default)]
    pub description: String,
}

#[derive(Serialize)]
pub struct WithSecret {
    pub webhook: Webhook,
    /// The signing secret; shown only now.
    pub secret: String,
}

/// `POST /orgs/{org}/webhooks`
pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
    Body(req): Body<CreateReq>,
) -> ApiResult<(StatusCode, Json<WithSecret>)> {
    require_admin(&st, &ctx, &org_id).await?;
    let events = check_events(&req.events)?;
    let description = check_description(&req.description)?;
    let url = check_url(&st, &req.url).await?;
    let id = new_id();
    let secret = new_secret("whsec_");
    let sealed = st.secrets.encrypt(&secret, &format!("webhook:{id}"));
    let (oid, uid, hid) = (org_id.clone(), ctx.user.id.clone(), id.clone());
    let webhook = st
        .db
        .call(move |c| {
            if store::count(c, &oid)? >= MAX_WEBHOOKS {
                return Err(ApiError::conflict(format!(
                    "an organization can have at most {MAX_WEBHOOKS} webhooks"
                )));
            }
            store::insert(
                c,
                &NewWebhook {
                    id: &hid,
                    org_id: &oid,
                    url: &url,
                    description: &description,
                    events: &events,
                    secret_sealed: &sealed,
                    created_by: &uid,
                },
            )
        })
        .await?;
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "webhook.create",
        "webhook",
        Some(id),
        &ctx.ip,
        json!({ "url": webhook.url, "events": webhook.events }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(WithSecret { webhook, secret })))
}

/// `GET /orgs/{org}/webhooks/{id}`
pub async fn get(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
) -> ApiResult<Json<Webhook>> {
    require_admin(&st, &ctx, &org_id).await?;
    Ok(Json(
        st.db.call(move |c| store::get(c, &org_id, &id)).await?,
    ))
}

#[derive(Deserialize)]
pub struct UpdateReq {
    pub url: Option<String>,
    pub events: Option<Vec<String>>,
    pub description: Option<String>,
    pub active: Option<bool>,
}

/// `PATCH /orgs/{org}/webhooks/{id}`
pub async fn update(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
    Body(req): Body<UpdateReq>,
) -> ApiResult<Json<Webhook>> {
    require_admin(&st, &ctx, &org_id).await?;
    let events = req.events.as_deref().map(check_events).transpose()?;
    let description = req
        .description
        .as_deref()
        .map(check_description)
        .transpose()?;
    let url = match &req.url {
        Some(u) => Some(check_url(&st, u).await?),
        None => None,
    };
    let (oid, hid) = (org_id.clone(), id.clone());
    let active = req.active;
    let webhook = st
        .db
        .call(move |c| {
            store::update(
                c,
                &oid,
                &hid,
                &Changes {
                    url: url.as_deref(),
                    description: description.as_deref(),
                    events: events.as_deref(),
                    active,
                },
            )
        })
        .await?;
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "webhook.update",
        "webhook",
        Some(id),
        &ctx.ip,
        json!({ "url": webhook.url, "events": webhook.events, "active": webhook.active }),
    )
    .await?;
    Ok(Json(webhook))
}

/// `DELETE /orgs/{org}/webhooks/{id}`: the webhook and its delivery log.
pub async fn delete(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    require_admin(&st, &ctx, &org_id).await?;
    let (oid, hid) = (org_id.clone(), id.clone());
    let url = st
        .db
        .call(move |c| {
            let w = store::get(c, &oid, &hid)?;
            store::delete(c, &oid, &hid)?;
            Ok(w.url)
        })
        .await?;
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "webhook.delete",
        "webhook",
        Some(id),
        &ctx.ip,
        json!({ "url": url }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /orgs/{org}/webhooks/{id}/rotate-secret`: a new secret; the old
/// one also signs for 24 hours so the receiver can switch without gaps.
pub async fn rotate_secret(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
) -> ApiResult<Json<WithSecret>> {
    require_admin(&st, &ctx, &org_id).await?;
    let secret = new_secret("whsec_");
    let sealed = st.secrets.encrypt(&secret, &format!("webhook:{id}"));
    let (oid, hid) = (org_id.clone(), id.clone());
    let webhook = st
        .db
        .call(move |c| {
            store::rotate(c, &oid, &hid, &sealed, now_ms() + ROTATION_GRACE_MS)?;
            store::get(c, &oid, &hid)
        })
        .await?;
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "webhook.rotate_secret",
        "webhook",
        Some(id),
        &ctx.ip,
        json!({ "previous_valid_until": webhook.previous_secret_expires_at }),
    )
    .await?;
    Ok(Json(WithSecret { webhook, secret }))
}

#[derive(Serialize)]
pub struct Queued {
    pub delivery_id: String,
}

/// `POST /orgs/{org}/webhooks/{id}/ping`: queue a `ping` event.
pub async fn ping(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
) -> ApiResult<(StatusCode, Json<Queued>)> {
    require_admin(&st, &ctx, &org_id).await?;
    RateLimiter::new(
        st.state.clone(),
        "webhook.ping",
        Limit::new(PING_LIMIT.0, PING_LIMIT.1),
    )
    .check(&org_id)
    .await?;
    let (oid, hid) = (org_id.clone(), id.clone());
    st.db.call(move |c| store::get(c, &oid, &hid)).await?;
    let delivery_id = webhooks::ping(&st, &org_id, &id).await?;
    Ok((StatusCode::ACCEPTED, Json(Queued { delivery_id })))
}

#[derive(Deserialize)]
pub struct DeliveriesQ {
    pub limit: Option<i64>,
}

/// `GET /orgs/{org}/webhooks/{id}/deliveries`: newest first (30 days kept).
pub async fn deliveries(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
    Q(q): Q<DeliveriesQ>,
) -> ApiResult<Json<Vec<Delivery>>> {
    require_admin(&st, &ctx, &org_id).await?;
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    Ok(Json(
        st.db
            .call(move |c| {
                store::get(c, &org_id, &id)?;
                store::deliveries(c, &id, limit)
            })
            .await?,
    ))
}

/// `GET /orgs/{org}/webhooks/{id}/deliveries/{d}`: one delivery with its payload.
pub async fn delivery(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id, d)): Path<(String, String, String)>,
) -> ApiResult<Json<Delivery>> {
    require_admin(&st, &ctx, &org_id).await?;
    Ok(Json(
        st.db
            .call(move |c| {
                store::get(c, &org_id, &id)?;
                store::delivery(c, &id, &d)
            })
            .await?,
    ))
}

/// `POST /orgs/{org}/webhooks/{id}/deliveries/{d}/redeliver`
pub async fn redeliver(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id, d)): Path<(String, String, String)>,
) -> ApiResult<(StatusCode, Json<Queued>)> {
    require_admin(&st, &ctx, &org_id).await?;
    RateLimiter::new(
        st.state.clone(),
        "webhook.redeliver",
        Limit::new(REDELIVER_LIMIT.0, REDELIVER_LIMIT.1),
    )
    .check(&org_id)
    .await?;
    let (oid, hid, did) = (org_id.clone(), id.clone(), d.clone());
    let delivery_id = st
        .db
        .call(move |c| {
            store::get(c, &oid, &hid)?;
            store::redeliver(c, &hid, &did)
        })
        .await?;
    st.webhooks.wake();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "webhook.redeliver",
        "webhook",
        Some(id),
        &ctx.ip,
        json!({ "delivery_id": d, "new_delivery_id": delivery_id }),
    )
    .await?;
    Ok((StatusCode::ACCEPTED, Json(Queued { delivery_id })))
}

/// `GET /webhooks/events`: the event types a webhook can subscribe to.
pub async fn events() -> Json<EventsResp> {
    Json(EventsResp { events: EVENTS })
}
