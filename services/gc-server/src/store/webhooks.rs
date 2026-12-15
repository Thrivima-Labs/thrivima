//! Outgoing webhooks and their delivery queue (see `crate::webhooks`).

use crate::error::{ApiError, ApiResult};
use crate::util::{new_id, now_ms};
use crate::webhooks::{retry_delay_ms, Outcome, MAX_ATTEMPTS};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Webhook {
    pub id: String,
    pub org_id: String,
    pub url: String,
    pub description: String,
    pub events: Vec<String>,
    pub active: bool,
    pub created_by: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// After a rotation: until when the previous secret also signs.
    pub previous_secret_expires_at: Option<i64>,
    /// The latest delivery's outcome, for the list.
    pub last_delivery: Option<DeliverySummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeliverySummary {
    pub status: String,
    pub response_status: Option<u16>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Delivery {
    pub id: String,
    pub webhook_id: String,
    pub event_id: String,
    pub event: String,
    /// pending | succeeded | failed
    pub status: String,
    pub attempts: u32,
    pub next_attempt_at: Option<i64>,
    pub last_attempt_at: Option<i64>,
    pub response_status: Option<u16>,
    pub response_body: Option<String>,
    pub error: Option<String>,
    pub duration_ms: Option<i64>,
    pub created_at: i64,
    /// The JSON body sent (only on single-delivery reads).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
}

pub struct NewWebhook<'a> {
    pub id: &'a str,
    pub org_id: &'a str,
    pub url: &'a str,
    pub description: &'a str,
    pub events: &'a [String],
    pub secret_sealed: &'a str,
    pub created_by: &'a str,
}

const HOOK_COLS: &str = "w.id, w.org_id, w.url, w.description, w.events, w.active, w.created_by,
    w.created_at, w.updated_at, w.previous_secret_expires_at,
    (SELECT d.status || '|' || COALESCE(d.response_status, '') || '|' || d.created_at
       FROM webhook_deliveries d WHERE d.webhook_id = w.id ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1)";

fn hook_row(r: &Row) -> rusqlite::Result<Webhook> {
    let events: String = r.get(4)?;
    let last: Option<String> = r.get(10)?;
    let now = now_ms();
    Ok(Webhook {
        id: r.get(0)?,
        org_id: r.get(1)?,
        url: r.get(2)?,
        description: r.get(3)?,
        events: serde_json::from_str(&events).unwrap_or_default(),
        active: r.get::<_, i64>(5)? == 1,
        created_by: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        previous_secret_expires_at: r.get::<_, Option<i64>>(9)?.filter(|t| *t > now),
        last_delivery: last.and_then(|s| {
            let mut it = s.splitn(3, '|');
            Some(DeliverySummary {
                status: it.next()?.to_string(),
                response_status: it.next().and_then(|v| v.parse().ok()),
                created_at: it.next()?.parse().ok()?,
            })
        }),
    })
}

pub fn insert(c: &Connection, w: &NewWebhook<'_>) -> ApiResult<Webhook> {
    let now = now_ms();
    c.execute(
        "INSERT INTO webhooks (id, org_id, url, description, events, secret_sealed, active, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?8)",
        params![
            w.id,
            w.org_id,
            w.url,
            w.description,
            serde_json::to_string(w.events).unwrap_or_else(|_| "[]".into()),
            w.secret_sealed,
            w.created_by,
            now
        ],
    )?;
    get(c, w.org_id, w.id)
}

pub fn list(c: &Connection, org_id: &str) -> ApiResult<Vec<Webhook>> {
    let mut st = c.prepare(&format!(
        "SELECT {HOOK_COLS} FROM webhooks w WHERE w.org_id = ?1 ORDER BY w.created_at"
    ))?;
    let rows = st.query_map([org_id], hook_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get(c: &Connection, org_id: &str, id: &str) -> ApiResult<Webhook> {
    c.query_row(
        &format!("SELECT {HOOK_COLS} FROM webhooks w WHERE w.org_id = ?1 AND w.id = ?2"),
        params![org_id, id],
        hook_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("webhook"))
}

pub fn count(c: &Connection, org_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM webhooks WHERE org_id = ?1",
        [org_id],
        |r| r.get(0),
    )?)
}

pub struct Changes<'a> {
    pub url: Option<&'a str>,
    pub description: Option<&'a str>,
    pub events: Option<&'a [String]>,
    pub active: Option<bool>,
}

pub fn update(c: &Connection, org_id: &str, id: &str, ch: &Changes<'_>) -> ApiResult<Webhook> {
    get(c, org_id, id)?;
    let events = ch
        .events
        .map(|e| serde_json::to_string(e).unwrap_or_else(|_| "[]".into()));
    c.execute(
        "UPDATE webhooks SET url = COALESCE(?3, url), description = COALESCE(?4, description),
             events = COALESCE(?5, events), active = COALESCE(?6, active), updated_at = ?7
         WHERE org_id = ?1 AND id = ?2",
        params![
            org_id,
            id,
            ch.url,
            ch.description,
            events,
            ch.active.map(i64::from),
            now_ms()
        ],
    )?;
    get(c, org_id, id)
}

pub fn delete(c: &Connection, org_id: &str, id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "DELETE FROM webhooks WHERE org_id = ?1 AND id = ?2",
        params![org_id, id],
    )? == 1)
}

/// The sealed current secret.
pub fn secret_sealed(c: &Connection, id: &str) -> ApiResult<String> {
    c.query_row(
        "SELECT secret_sealed FROM webhooks WHERE id = ?1",
        [id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("webhook"))
}

/// Make `new_sealed` the secret; the old one keeps signing until `grace_until`.
pub fn rotate(
    c: &Connection,
    org_id: &str,
    id: &str,
    new_sealed: &str,
    grace_until: i64,
) -> ApiResult<()> {
    let n = c.execute(
        "UPDATE webhooks SET previous_secret_sealed = secret_sealed, previous_secret_expires_at = ?4,
             secret_sealed = ?3, updated_at = ?5
         WHERE org_id = ?1 AND id = ?2",
        params![org_id, id, new_sealed, grace_until, now_ms()],
    )?;
    if n == 0 {
        return Err(ApiError::not_found("webhook"));
    }
    Ok(())
}

/// Active webhooks of `org_id` subscribed to `event`.
pub fn subscribers(c: &Connection, org_id: &str, event: &str) -> ApiResult<Vec<String>> {
    let mut st = c.prepare(
        "SELECT w.id FROM webhooks w
         WHERE w.org_id = ?1 AND w.active = 1
           AND EXISTS (SELECT 1 FROM json_each(w.events) e WHERE e.value = ?2)",
    )?;
    let rows = st.query_map(params![org_id, event], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Queue one delivery, due now. Returns its id.
pub fn enqueue(
    c: &Connection,
    webhook_id: &str,
    event_id: &str,
    event: &str,
    payload: &str,
    now: i64,
) -> ApiResult<String> {
    let id = new_id();
    c.execute(
        "INSERT INTO webhook_deliveries (id, webhook_id, event_id, event, payload, status, attempts, next_attempt_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'pending', 0, ?6, ?6)",
        params![id, webhook_id, event_id, event, payload, now],
    )?;
    Ok(id)
}

/// A claimed delivery with what sending it needs.
#[derive(Debug, Clone)]
pub struct Claimed {
    pub id: String,
    pub webhook_id: String,
    pub url: String,
    pub event: String,
    pub payload: String,
    pub attempts: u32,
    pub active: bool,
    pub secret_sealed: String,
    pub previous_sealed: Option<String>,
    pub previous_expires_at: Option<i64>,
}

/// Take up to `limit` due deliveries and lease them for `lease_ms`, so
/// another worker (or node) does not send them at the same time. A worker
/// that dies mid-send leaves the lease to expire, and the delivery is
/// retried.
pub fn claim_due(
    c: &mut Connection,
    now: i64,
    lease_ms: i64,
    limit: usize,
) -> ApiResult<Vec<Claimed>> {
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let claimed: Vec<Claimed> = {
        let mut st = tx.prepare(
            "SELECT d.id, d.webhook_id, w.url, d.event, d.payload, d.attempts, w.active,
                    w.secret_sealed, w.previous_secret_sealed, w.previous_secret_expires_at
             FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
             WHERE d.status = 'pending' AND d.next_attempt_at <= ?1
             ORDER BY d.next_attempt_at LIMIT ?2",
        )?;
        let rows = st.query_map(params![now, limit as i64], |r| {
            Ok(Claimed {
                id: r.get(0)?,
                webhook_id: r.get(1)?,
                url: r.get(2)?,
                event: r.get(3)?,
                payload: r.get(4)?,
                attempts: r.get(5)?,
                active: r.get::<_, i64>(6)? == 1,
                secret_sealed: r.get(7)?,
                previous_sealed: r.get(8)?,
                previous_expires_at: r.get(9)?,
            })
        })?;
        rows.collect::<Result<_, _>>()?
    };
    for d in &claimed {
        tx.execute(
            "UPDATE webhook_deliveries SET next_attempt_at = ?2 WHERE id = ?1",
            params![d.id, now + lease_ms],
        )?;
    }
    tx.commit()?;
    Ok(claimed)
}

/// Record one attempt: success ends the delivery; a failure schedules the
/// next attempt by the retry schedule, or marks it failed after the last
/// (or at once with `give_up`).
pub fn record_attempt(
    c: &Connection,
    id: &str,
    o: &Outcome,
    now: i64,
    give_up: bool,
) -> ApiResult<()> {
    let attempts: u32 = c.query_row(
        "SELECT attempts FROM webhook_deliveries WHERE id = ?1",
        [id],
        |r| r.get(0),
    )?;
    let attempts = attempts + 1;
    let (status, next) = if o.ok {
        ("succeeded", None)
    } else if give_up || attempts >= MAX_ATTEMPTS {
        ("failed", None)
    } else {
        match retry_delay_ms(attempts) {
            Some(d) => ("pending", Some(now + d)),
            None => ("failed", None),
        }
    };
    c.execute(
        "UPDATE webhook_deliveries SET status = ?2, attempts = ?3, next_attempt_at = ?4, last_attempt_at = ?5,
             response_status = ?6, response_body = ?7, error = ?8, duration_ms = ?9
         WHERE id = ?1",
        params![
            id,
            status,
            attempts,
            next,
            now,
            o.status,
            o.body,
            o.error,
            o.duration_ms
        ],
    )?;
    Ok(())
}

fn delivery_row(r: &Row, with_payload: bool) -> rusqlite::Result<Delivery> {
    Ok(Delivery {
        id: r.get("id")?,
        webhook_id: r.get("webhook_id")?,
        event_id: r.get("event_id")?,
        event: r.get("event")?,
        status: r.get("status")?,
        attempts: r.get("attempts")?,
        next_attempt_at: r.get("next_attempt_at")?,
        last_attempt_at: r.get("last_attempt_at")?,
        response_status: r.get("response_status")?,
        response_body: r.get("response_body")?,
        error: r.get("error")?,
        duration_ms: r.get("duration_ms")?,
        created_at: r.get("created_at")?,
        payload: if with_payload {
            r.get::<_, String>("payload")
                .ok()
                .and_then(|p| serde_json::from_str(&p).ok())
        } else {
            None
        },
    })
}

/// The webhook's latest deliveries, newest first.
pub fn deliveries(c: &Connection, webhook_id: &str, limit: i64) -> ApiResult<Vec<Delivery>> {
    let mut st = c.prepare(
        "SELECT * FROM webhook_deliveries WHERE webhook_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2",
    )?;
    let rows = st.query_map(params![webhook_id, limit], |r| delivery_row(r, false))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn delivery(c: &Connection, webhook_id: &str, id: &str) -> ApiResult<Delivery> {
    c.query_row(
        "SELECT * FROM webhook_deliveries WHERE webhook_id = ?1 AND id = ?2",
        params![webhook_id, id],
        |r| delivery_row(r, true),
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("delivery"))
}

/// Send a delivery's payload again, as a new delivery (same event id, so
/// receivers that de-duplicate see it as the same event).
pub fn redeliver(c: &Connection, webhook_id: &str, id: &str) -> ApiResult<String> {
    let (event_id, event, payload): (String, String, String) = c
        .query_row(
            "SELECT event_id, event, payload FROM webhook_deliveries WHERE webhook_id = ?1 AND id = ?2",
            params![webhook_id, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| ApiError::not_found("delivery"))?;
    enqueue(c, webhook_id, &event_id, &event, &payload, now_ms())
}

/// Drop finished deliveries older than `cutoff`.
pub fn purge_before(c: &Connection, cutoff: i64) -> ApiResult<usize> {
    Ok(c.execute(
        "DELETE FROM webhook_deliveries WHERE status != 'pending' AND created_at < ?1",
        [cutoff],
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{orgs, users, Db};
    use crate::webhooks::LEASE_MS;

    fn failure() -> Outcome {
        Outcome {
            ok: false,
            status: Some(500),
            body: Some("boom".into()),
            error: Some("HTTP 500".into()),
            duration_ms: 3,
        }
    }

    #[tokio::test]
    async fn queue_claims_retries_and_gives_up() {
        let db = Db::open_in_memory().unwrap();
        db.call(|c| {
            let u = users::create(c, "Ada", "ada@example.com", "x")?;
            let o = orgs::create(c, "Acme", &u.id)?;
            let events = vec!["comment.created".to_string()];
            let w = insert(
                c,
                &NewWebhook {
                    id: "w1",
                    org_id: &o.id,
                    url: "https://example.com/hook",
                    description: "",
                    events: &events,
                    secret_sealed: "s",
                    created_by: &u.id,
                },
            )?;
            assert!(w.active && w.last_delivery.is_none());
            assert_eq!(
                subscribers(c, &o.id, "comment.created")?,
                vec!["w1".to_string()]
            );
            assert!(subscribers(c, &o.id, "release.state_changed")?.is_empty());
            assert!(subscribers(c, "other-org", "comment.created")?.is_empty());

            let t0 = 1_000_000;
            let id = enqueue(c, "w1", "e1", "comment.created", "{}", t0)?;
            // Not due before its time.
            assert!(claim_due(c, t0 - 1, LEASE_MS, 10)?.is_empty());
            let got = claim_due(c, t0, LEASE_MS, 10)?;
            assert_eq!(got.len(), 1);
            assert_eq!(got[0].attempts, 0);
            // Leased: a second worker does not see it.
            assert!(claim_due(c, t0 + 1, LEASE_MS, 10)?.is_empty());

            // Each failure pushes the next attempt out by the schedule.
            let mut now = t0;
            for attempt in 1..MAX_ATTEMPTS {
                record_attempt(c, &id, &failure(), now, false)?;
                let d = delivery(c, "w1", &id)?;
                assert_eq!(d.status, "pending");
                assert_eq!(d.attempts, attempt);
                assert_eq!(d.response_status, Some(500));
                let due = d.next_attempt_at.unwrap();
                assert_eq!(due - now, retry_delay_ms(attempt).unwrap());
                assert!(claim_due(c, due - 1, LEASE_MS, 10)?.is_empty());
                assert_eq!(claim_due(c, due, LEASE_MS, 10)?.len(), 1);
                now = due;
            }
            record_attempt(c, &id, &failure(), now, false)?;
            let d = delivery(c, "w1", &id)?;
            assert_eq!(d.status, "failed");
            assert_eq!(d.attempts, MAX_ATTEMPTS);
            assert_eq!(d.next_attempt_at, None);
            assert!(claim_due(c, now + 1_000_000_000, LEASE_MS, 10)?.is_empty());

            // Redelivery is a new delivery of the same event; success ends it.
            let again = redeliver(c, "w1", &id)?;
            assert_ne!(again, id);
            let d2 = delivery(c, "w1", &again)?;
            assert_eq!((d2.event_id.as_str(), d2.attempts), ("e1", 0));
            record_attempt(
                c,
                &again,
                &Outcome {
                    ok: true,
                    status: Some(204),
                    ..Default::default()
                },
                now,
                false,
            )?;
            assert_eq!(delivery(c, "w1", &again)?.status, "succeeded");
            let listed = deliveries(c, "w1", 10)?;
            assert_eq!(listed.len(), 2);
            assert_eq!(
                get(c, &o.id, "w1")?.last_delivery.unwrap().status,
                "succeeded"
            );

            // A turned-off webhook gives up on the first failure.
            let id3 = enqueue(c, "w1", "e3", "comment.created", "{}", now)?;
            record_attempt(c, &id3, &failure(), now, true)?;
            assert_eq!(delivery(c, "w1", &id3)?.status, "failed");

            // Rotation keeps the old secret for the grace period.
            rotate(c, &o.id, "w1", "s2", now_ms() + 1000)?;
            assert_eq!(secret_sealed(c, "w1")?, "s2");
            assert!(get(c, &o.id, "w1")?.previous_secret_expires_at.is_some());

            let w = update(
                c,
                &o.id,
                "w1",
                &Changes {
                    url: None,
                    description: Some("CI"),
                    events: None,
                    active: Some(false),
                },
            )?;
            assert!(!w.active);
            assert_eq!(w.description, "CI");
            assert!(subscribers(c, &o.id, "comment.created")?.is_empty());
            assert_eq!(purge_before(c, i64::MAX)?, 3);
            assert!(delete(c, &o.id, "w1")?);
            Ok(())
        })
        .await
        .unwrap();
    }
}
