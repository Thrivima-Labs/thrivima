//! Outgoing webhooks: an organization's admins register HTTPS endpoints
//! that receive a signed JSON POST when something happens in the org's
//! documents (see `EVENTS`).
//!
//! - [`emit`] writes one delivery row per subscribed webhook (the queue is
//!   the database, so deliveries survive restarts and any node may send).
//! - The worker ([`spawn_worker`]) claims due deliveries with a lease,
//!   posts them, and on failure schedules a retry by [`retry_delay_ms`];
//!   after [`MAX_ATTEMPTS`] the delivery is `failed`. Admins see every
//!   attempt's outcome in the delivery log and can redeliver.
//! - Each request is signed: `X-Thrivima-Signature: t=<unix>,v1=<hex>`,
//!   HMAC-SHA256 of `"<t>.<body>"` keyed with the webhook's secret. After a
//!   rotation the old secret signs too (a second `v1=`) for a day.
//! - SSRF guard: a target must resolve only to public addresses, checked
//!   when it is saved and again at every delivery, and the connection goes
//!   to the checked address (no second DNS lookup, no redirects, no proxy).
//!   `GC_WEBHOOK_ALLOW_PRIVATE` lifts it for development.

use crate::error::ApiResult;
use crate::store::webhooks as store;
use crate::util::{new_id, now_ms};
use crate::AppState;
use hmac::{Hmac, Mac};
use reqwest::Url;
use serde_json::{json, Value};
use sha2::Sha256;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

/// Event types a webhook can subscribe to.
pub const EVENTS: &[&str] = &[
    "document.version_created",
    "release.state_changed",
    "comment.created",
    "review.state_changed",
];
/// Sent by "Send test event"; every webhook receives it when asked.
pub const PING: &str = "ping";

/// Delays before attempts 2, 3, …: the first retry comes quickly for a
/// blip, the last about a day after the event.
const RETRY_DELAYS_MS: &[i64] = &[
    30_000,
    2 * 60_000,
    10 * 60_000,
    30 * 60_000,
    2 * 3_600_000,
    6 * 3_600_000,
    12 * 3_600_000,
];
/// Attempts before a delivery is marked failed.
pub const MAX_ATTEMPTS: u32 = RETRY_DELAYS_MS.len() as u32 + 1;
/// How long a claimed delivery is hidden from other workers.
pub const LEASE_MS: i64 = 60_000;
/// A rotated-out secret keeps signing this long, so receivers can switch.
pub const ROTATION_GRACE_MS: i64 = 24 * 3_600_000;
/// Delivery log rows are kept this long.
pub const LOG_RETENTION_MS: i64 = 30 * 86_400_000;
/// Bytes of the receiver's answer kept in the log.
pub const RESPONSE_KEEP: usize = 1024;

const BATCH: usize = 16;
const POLL: Duration = Duration::from_secs(5);
const USER_AGENT: &str = "Thrivima-Webhooks/1";

/// The delay before the next attempt once `attempts_made` have failed, or
/// `None` when the delivery has had all its attempts.
pub fn retry_delay_ms(attempts_made: u32) -> Option<i64> {
    if attempts_made == 0 {
        return Some(0);
    }
    RETRY_DELAYS_MS.get(attempts_made as usize - 1).copied()
}

/// Hex HMAC-SHA256 of `"<timestamp>.<body>"`.
pub fn sign(secret: &str, timestamp: i64, body: &[u8]) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes keys of any length");
    mac.update(timestamp.to_string().as_bytes());
    mac.update(b".");
    mac.update(body);
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The `X-Thrivima-Signature` value: one `v1=` per live secret.
pub fn signature_header(secrets: &[&str], timestamp: i64, body: &[u8]) -> String {
    let mut out = format!("t={timestamp}");
    for s in secrets {
        out.push_str(",v1=");
        out.push_str(&sign(s, timestamp, body));
    }
    out
}

/// What a receiver does: true when any `v1=` matches `secret` and the
/// timestamp is within `tolerance_secs` of `now_secs` (replay window).
pub fn verify_signature(
    header: &str,
    secret: &str,
    body: &[u8],
    now_secs: i64,
    tolerance_secs: i64,
) -> bool {
    let mut t = None;
    let mut sigs = Vec::new();
    for part in header.split(',') {
        match part.trim().split_once('=') {
            Some(("t", v)) => t = v.parse::<i64>().ok(),
            Some(("v1", v)) => sigs.push(v.to_string()),
            _ => {}
        }
    }
    let Some(t) = t else { return false };
    if (now_secs - t).abs() > tolerance_secs {
        return false;
    }
    let want = sign(secret, t, body);
    sigs.iter().any(|s| {
        s.len() == want.len()
            && s.bytes()
                .zip(want.bytes())
                .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                == 0
    })
}

/// Addresses a webhook may not reach without `GC_WEBHOOK_ALLOW_PRIVATE`:
/// loopback, private, link-local (cloud metadata), carrier-grade NAT,
/// multicast, documentation and reserved ranges, in IPv4 and IPv6 (and
/// IPv4 inside IPv6).
pub fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => forbidden_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return forbidden_v4(v4);
            }
            let s = v6.segments();
            // NAT64 (64:ff9b::/96) reaches IPv4 hosts: judge the IPv4 address.
            if s[0] == 0x64 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
                let v4 =
                    Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8);
                return forbidden_v4(v4);
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local
                || (s[0] & 0xffc0) == 0xfe80 // link-local
                || (s[0] & 0xffc0) == 0xfec0 // site-local (deprecated)
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || v6 == Ipv6Addr::new(0, 0, 0, 0, 0, 0, 0, 1)
                // IPv4-compatible (::a.b.c.d), deprecated but still routed by some stacks
                || (s[0..6] == [0, 0, 0, 0, 0, 0])
        }
    }
}

fn forbidden_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || o[0] == 0
        || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10 carrier-grade NAT
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24 protocol assignments
        || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18.0.0/15 benchmarking
        || o[0] >= 240 // reserved
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TargetError {
    #[error("enter a full URL starting with https:// (or http://)")]
    Syntax,
    #[error("the URL must not contain a user name or password; put credentials in a query parameter or path")]
    Credentials,
    #[error("the URL is too long (at most 2048 characters)")]
    TooLong,
    #[error("cannot resolve {0}")]
    Resolve(String),
    #[error(
        "{0} resolves to a private or reserved address ({1}); webhooks only go to public addresses"
    )]
    Private(String, IpAddr),
}

/// Check a webhook URL's form.
pub fn parse_target(raw: &str) -> Result<Url, TargetError> {
    let raw = raw.trim();
    if raw.len() > 2048 {
        return Err(TargetError::TooLong);
    }
    let url = Url::parse(raw).map_err(|_| TargetError::Syntax)?;
    if !matches!(url.scheme(), "https" | "http") || url.host().is_none() {
        return Err(TargetError::Syntax);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(TargetError::Credentials);
    }
    Ok(url)
}

/// Resolve the target's host and apply the SSRF guard to every address.
pub async fn resolve_target(
    url: &Url,
    allow_private: bool,
) -> Result<Vec<SocketAddr>, TargetError> {
    let port = url.port_or_known_default().unwrap_or(443);
    let host = url.host_str().unwrap_or_default().to_string();
    let addrs: Vec<SocketAddr> = match url.host() {
        Some(url::Host::Ipv4(ip)) => vec![SocketAddr::new(IpAddr::V4(ip), port)],
        Some(url::Host::Ipv6(ip)) => vec![SocketAddr::new(IpAddr::V6(ip), port)],
        Some(url::Host::Domain(d)) => tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((d.to_string(), port)),
        )
        .await
        .map_err(|_| TargetError::Resolve(host.clone()))?
        .map_err(|_| TargetError::Resolve(host.clone()))?
        .collect(),
        None => return Err(TargetError::Syntax),
    };
    if addrs.is_empty() {
        return Err(TargetError::Resolve(host));
    }
    if !allow_private {
        if let Some(bad) = addrs.iter().find(|a| is_forbidden_ip(a.ip())) {
            return Err(TargetError::Private(host, bad.ip()));
        }
    }
    Ok(addrs)
}

/// Build a one-shot SSRF-hardened HTTP client pinned to the validated resolved
/// addresses for `url` (no redirects, no system proxy, no second DNS lookup).
pub async fn ssrf_checked_client(
    url: &Url,
    allow_private: bool,
    timeout: Duration,
) -> ApiResult<reqwest::Client> {
    if !matches!(url.scheme(), "https" | "http") || url.host().is_none() {
        return Err(crate::error::ApiError::bad("invalid URL scheme or host"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(crate::error::ApiError::bad(
            "URL must not contain credentials",
        ));
    }
    let addrs = resolve_target(url, allow_private)
        .await
        .map_err(|e| match e {
            TargetError::Private(_, _) => {
                crate::error::ApiError::bad("target resolves to a private or reserved address")
            }
            TargetError::Resolve(_) => {
                crate::error::ApiError::upstream("cannot resolve target host")
            }
            other => crate::error::ApiError::bad(other.to_string()),
        })?;
    crate::init_tls();
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .user_agent(concat!("graphicad-server/", env!("CARGO_PKG_VERSION")));
    if let Some(url::Host::Domain(d)) = url.host() {
        builder = builder.resolve_to_addrs(d, &addrs);
    }
    builder
        .build()
        .map_err(|e| crate::error::ApiError::internal(format!("HTTP client: {e}")))
}

/// Read an HTTP response body up to `max_bytes`, failing if larger.
pub async fn read_body_limited(
    resp: &mut reqwest::Response,
    max_bytes: usize,
    what: &str,
) -> ApiResult<Vec<u8>> {
    if let Some(cl) = resp.content_length() {
        if cl > max_bytes as u64 {
            return Err(crate::error::ApiError::upstream(format!(
                "{what} exceeds the {max_bytes}-byte size limit"
            )));
        }
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| crate::error::ApiError::upstream(format!("cannot read {what}: {e}")))?
    {
        if out.len().saturating_add(chunk.len()) > max_bytes {
            return Err(crate::error::ApiError::upstream(format!(
                "{what} exceeds the {max_bytes}-byte size limit"
            )));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// One attempt's outcome, as the delivery log keeps it.
#[derive(Debug, Clone, Default)]
pub struct Outcome {
    pub ok: bool,
    pub status: Option<u16>,
    pub body: Option<String>,
    pub error: Option<String>,
    pub duration_ms: i64,
}

/// What a request carries.
pub struct Request<'a> {
    pub url: &'a str,
    pub event: &'a str,
    pub delivery_id: &'a str,
    pub body: &'a [u8],
    pub secrets: &'a [&'a str],
}

/// POST one delivery. Any 2xx is success; everything else (including
/// redirects, which are not followed) is a failure to retry.
pub async fn send(req: &Request<'_>, allow_private: bool) -> Outcome {
    let started = Instant::now();
    let fail = |error: String| Outcome {
        error: Some(error),
        duration_ms: started.elapsed().as_millis() as i64,
        ..Default::default()
    };
    let url = match parse_target(req.url) {
        Ok(u) => u,
        Err(e) => return fail(e.to_string()),
    };
    let addrs = match resolve_target(&url, allow_private).await {
        Ok(a) => a,
        Err(e) => return fail(e.to_string()),
    };
    crate::init_tls();
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .user_agent(USER_AGENT);
    if let Some(url::Host::Domain(d)) = url.host() {
        // Connect to the addresses just checked: a second lookup could
        // answer differently (DNS rebinding).
        builder = builder.resolve_to_addrs(d, &addrs);
    }
    let client = match builder.build() {
        Ok(c) => c,
        Err(e) => return fail(format!("HTTP client: {e}")),
    };
    let t = now_ms() / 1000;
    let sent = client
        .post(url)
        .header("content-type", "application/json")
        .header("x-thrivima-event", req.event)
        .header("x-thrivima-delivery", req.delivery_id)
        .header(
            "x-thrivima-signature",
            signature_header(req.secrets, t, req.body),
        )
        .body(req.body.to_vec())
        .send()
        .await;
    let mut resp = match sent {
        Ok(r) => r,
        Err(e) => {
            let what = if e.is_timeout() {
                "timed out".to_string()
            } else if e.is_connect() {
                format!("could not connect: {e}")
            } else {
                e.to_string()
            };
            return fail(what);
        }
    };
    let status = resp.status();
    let mut kept = Vec::new();
    while kept.len() < RESPONSE_KEEP {
        match resp.chunk().await {
            Ok(Some(c)) => kept.extend_from_slice(&c[..c.len().min(RESPONSE_KEEP - kept.len())]),
            _ => break,
        }
    }
    let body = String::from_utf8_lossy(&kept).into_owned();
    Outcome {
        ok: status.is_success(),
        status: Some(status.as_u16()),
        body: (!body.is_empty()).then_some(body),
        error: (!status.is_success()).then(|| format!("HTTP {status}")),
        duration_ms: started.elapsed().as_millis() as i64,
    }
}

/// The dispatcher's handle in `AppState`.
pub struct Webhooks {
    wake: Notify,
    stopped: AtomicBool,
    pub allow_private: bool,
}

impl Webhooks {
    pub fn new(allow_private: bool) -> Self {
        Self {
            wake: Notify::new(),
            stopped: AtomicBool::new(false),
            allow_private,
        }
    }

    /// New deliveries are waiting: send them now rather than at the next poll.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        self.wake.notify_one();
    }
}

/// Queue `event` for every active webhook of `org_id` subscribed to it.
/// Never fails the caller: the action it reports already happened, so a
/// queueing problem is logged, not returned.
pub async fn emit(st: &AppState, org_id: &str, event: &'static str, data: Value) {
    let (org, now) = (org_id.to_string(), now_ms());
    let queued = st
        .db
        .call(move |c| {
            let hooks = store::subscribers(c, &org, event)?;
            if hooks.is_empty() {
                return Ok(0);
            }
            let event_id = new_id();
            let payload = envelope(&event_id, event, &org, now, data).to_string();
            let tx = c.transaction()?;
            for h in &hooks {
                store::enqueue(&tx, h, &event_id, event, &payload, now)?;
            }
            tx.commit()?;
            Ok(hooks.len())
        })
        .await;
    match queued {
        Ok(0) => {}
        Ok(_) => st.webhooks.wake(),
        Err(e) => tracing::warn!(error = %e, event, org_id, "could not queue webhook deliveries"),
    }
}

/// The JSON body every delivery has.
pub fn envelope(event_id: &str, event: &str, org_id: &str, now: i64, data: Value) -> Value {
    json!({
        "id": event_id,
        "type": event,
        "created_at": now,
        "org_id": org_id,
        "data": data,
    })
}

/// `{id, name}` of a document, for event data.
pub fn doc_ref(id: &str, name: &str) -> Value {
    json!({ "id": id, "name": name })
}

/// `{id, name}` of the person who did it, for event data.
pub fn actor(user: &crate::store::users::User) -> Value {
    json!({ "id": user.id, "name": user.name })
}

/// [`emit`] for an event about a document: `data` gains `document` and `actor`.
pub async fn document_event(
    st: &AppState,
    org_id: &str,
    doc_id: &str,
    doc_name: &str,
    by: &crate::store::users::User,
    event: &'static str,
    mut data: Value,
) {
    data["document"] = doc_ref(doc_id, doc_name);
    data["actor"] = actor(by);
    emit(st, org_id, event, data).await;
}

/// Queue a `ping` for one webhook (the admin's "Send test event").
pub async fn ping(st: &AppState, org_id: &str, webhook_id: &str) -> ApiResult<String> {
    let (org, hook, now) = (org_id.to_string(), webhook_id.to_string(), now_ms());
    let id = st
        .db
        .call(move |c| {
            let event_id = new_id();
            let payload = envelope(
                &event_id,
                PING,
                &org,
                now,
                json!({ "webhook_id": hook, "message": "Test event from Thrivima: this webhook is set up." }),
            )
            .to_string();
            store::enqueue(c, &hook, &event_id, PING, &payload, now)
        })
        .await?;
    st.webhooks.wake();
    Ok(id)
}

/// Deliver whatever is due. Returns how many were attempted.
pub async fn run_due(st: &AppState) -> ApiResult<usize> {
    let now = now_ms();
    let claimed = st
        .db
        .call(move |c| store::claim_due(c, now, LEASE_MS, BATCH))
        .await?;
    let n = claimed.len();
    let jobs = claimed.into_iter().map(|d| {
        let st = st.clone();
        async move {
            let outcome = if !d.active {
                Outcome {
                    error: Some("the webhook is turned off".into()),
                    ..Default::default()
                }
            } else {
                let mut secrets = Vec::new();
                let ctx = format!("webhook:{}", d.webhook_id);
                match st.secrets.decrypt(&d.secret_sealed, &ctx) {
                    Ok(s) => secrets.push(s),
                    Err(e) => tracing::warn!(error = %e, webhook = %d.webhook_id, "cannot open webhook secret"),
                }
                if let (Some(prev), Some(until)) = (&d.previous_sealed, d.previous_expires_at) {
                    if until > now_ms() {
                        if let Ok(s) = st.secrets.decrypt(prev, &ctx) {
                            secrets.push(s);
                        }
                    }
                }
                if secrets.is_empty() {
                    Outcome {
                        error: Some("the signing secret cannot be read (was GC_SECRET_KEY changed?)".into()),
                        ..Default::default()
                    }
                } else {
                    let refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
                    send(
                        &Request {
                            url: &d.url,
                            event: &d.event,
                            delivery_id: &d.id,
                            body: d.payload.as_bytes(),
                            secrets: &refs,
                        },
                        st.webhooks.allow_private,
                    )
                    .await
                }
            };
            // A turned-off webhook gives up at once rather than retrying for a day.
            let give_up = !d.active;
            let id = d.id.clone();
            let r = st
                .db
                .call(move |c| store::record_attempt(c, &id, &outcome, now_ms(), give_up))
                .await;
            if let Err(e) = r {
                tracing::warn!(error = %e, delivery = %d.id, "could not record a webhook delivery");
            }
        }
    });
    futures_util::future::join_all(jobs).await;
    Ok(n)
}

/// The delivery loop: woken by [`emit`], and polling for retries that come due.
pub fn spawn_worker(st: AppState) {
    tokio::spawn(async move {
        let mut last_purge = Instant::now() - Duration::from_secs(3600);
        loop {
            if st.webhooks.stopped.load(Ordering::Relaxed) {
                return;
            }
            loop {
                match run_due(&st).await {
                    Ok(n) if n >= BATCH => continue,
                    Ok(_) => break,
                    Err(e) => {
                        tracing::warn!(error = %e, "webhook delivery pass failed");
                        break;
                    }
                }
            }
            if last_purge.elapsed() >= Duration::from_secs(3600) {
                last_purge = Instant::now();
                let cutoff = now_ms() - LOG_RETENTION_MS;
                if let Err(e) = st.db.call(move |c| store::purge_before(c, cutoff)).await {
                    tracing::warn!(error = %e, "webhook log purge failed");
                }
            }
            tokio::select! {
                _ = st.webhooks.wake.notified() => {}
                _ = tokio::time::sleep(POLL) => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_schedule() {
        assert_eq!(retry_delay_ms(0), Some(0));
        assert_eq!(retry_delay_ms(1), Some(30_000));
        assert_eq!(retry_delay_ms(2), Some(120_000));
        assert_eq!(retry_delay_ms(MAX_ATTEMPTS - 1), Some(12 * 3_600_000));
        assert_eq!(retry_delay_ms(MAX_ATTEMPTS), None);
        // Delays only grow, and the whole schedule fits in about a day.
        let total: i64 = RETRY_DELAYS_MS.iter().sum();
        assert!(RETRY_DELAYS_MS.windows(2).all(|w| w[0] < w[1]));
        assert!(total < 26 * 3_600_000 && total > 20 * 3_600_000, "{total}");
    }

    #[test]
    fn signature_matches_a_known_value_and_verifies() {
        // HMAC-SHA256("whsec_test", "1700000000.{}"), from an independent implementation
        // (python3 -c 'import hmac,hashlib;print(hmac.new(b"whsec_test",b"1700000000.{}",hashlib.sha256).hexdigest())').
        assert_eq!(
            sign("whsec_test", 1_700_000_000, b"{}"),
            "35495024f4ef3f94e5a93e22221544c4b75e9a42300cd965ab81cb85cd994e91"
        );
        let body = br#"{"type":"ping"}"#;
        let h = signature_header(&["new", "old"], 1_700_000_000, body);
        assert!(h.starts_with("t=1700000000,v1="));
        assert_eq!(h.matches("v1=").count(), 2);
        assert!(verify_signature(&h, "new", body, 1_700_000_010, 300));
        assert!(verify_signature(&h, "old", body, 1_700_000_010, 300));
        assert!(!verify_signature(&h, "other", body, 1_700_000_010, 300));
        assert!(!verify_signature(&h, "new", b"{}", 1_700_000_010, 300));
        // Outside the replay window.
        assert!(!verify_signature(&h, "new", body, 1_700_000_400, 300));
        assert!(!verify_signature("v1=abc", "new", body, 0, 300));
    }

    #[test]
    fn ssrf_ranges() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "100.64.0.1",
            "100.127.255.255",
            "192.0.0.8",
            "198.18.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "240.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "64:ff9b::a9fe:a9fe",
            "::7f00:1",
        ] {
            assert!(is_forbidden_ip(ip.parse().unwrap()), "{ip} must be refused");
        }
        for ip in [
            "8.8.8.8",
            "1.1.1.1",
            "172.32.0.1",
            "100.128.0.1",
            "34.120.1.2",
            "2606:4700:4700::1111",
            "::ffff:8.8.8.8",
            "64:ff9b::808:808",
        ] {
            assert!(!is_forbidden_ip(ip.parse().unwrap()), "{ip} is public");
        }
    }

    #[test]
    fn target_syntax() {
        assert!(parse_target("https://hooks.example.com/x?y=1").is_ok());
        assert!(parse_target("http://hooks.example.com:8443/").is_ok());
        assert_eq!(
            parse_target("ftp://example.com/").unwrap_err(),
            TargetError::Syntax
        );
        assert_eq!(
            parse_target("example.com/hook").unwrap_err(),
            TargetError::Syntax
        );
        assert_eq!(
            parse_target("https://user:pw@example.com/").unwrap_err(),
            TargetError::Credentials
        );
        let long = format!("https://example.com/{}", "a".repeat(2100));
        assert_eq!(parse_target(&long).unwrap_err(), TargetError::TooLong);
    }

    #[tokio::test]
    async fn resolve_applies_the_guard() {
        let u = parse_target("http://127.0.0.1:9/hook").unwrap();
        assert!(matches!(
            resolve_target(&u, false).await,
            Err(TargetError::Private(_, _))
        ));
        assert!(resolve_target(&u, true).await.is_ok());
        let u = parse_target("http://[::1]:9/hook").unwrap();
        assert!(matches!(
            resolve_target(&u, false).await,
            Err(TargetError::Private(_, _))
        ));
        let u = parse_target("http://localhost:9/hook").unwrap();
        assert!(matches!(
            resolve_target(&u, false).await,
            Err(TargetError::Private(_, _)) | Err(TargetError::Resolve(_))
        ));
    }
}
