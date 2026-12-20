//! Opt-in fire-and-forget shadow-mode tee to the isolated out-of-process
//! LGPL-2.1 `occt-shadow` HTTP sidecar. Enabled only when `GC_SHADOW_URL` is set.
//!
//! Zero risk to live traffic: bounded queue (capacity 16, drop-on-full), single
//! background Tokio worker, 4-second HTTP timeout, errors logged at `debug`.

use gc_core::{Document, TabKind};
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::mpsc;

const QUEUE_CAPACITY: usize = 16;
const HTTP_TIMEOUT: Duration = Duration::from_secs(4);

fn sender() -> Option<&'static mpsc::Sender<Value>> {
    static TX: OnceLock<Option<mpsc::Sender<Value>>> = OnceLock::new();
    TX.get_or_init(|| {
        let base = std::env::var("GC_SHADOW_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())?;
        let url = format!("{base}/shadow/rebuild");
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .ok()?;
        let (tx, mut rx) = mpsc::channel::<Value>(QUEUE_CAPACITY);
        let handle = tokio::runtime::Handle::try_current().ok()?;
        handle.spawn(async move {
            tracing::info!(url = %url, "occt-shadow tee enabled");
            while let Some(payload) = rx.recv().await {
                if let Err(e) = client.post(&url).json(&payload).send().await {
                    tracing::debug!(error = %e, "occt-shadow tee send failed");
                }
            }
        });
        Some(tx)
    })
    .as_ref()
}

/// True when `GC_SHADOW_URL` is configured and the background worker started.
#[inline]
pub fn enabled() -> bool {
    sender().is_some()
}

/// Enqueue a completed PartStudio regeneration for asynchronous shadow comparison.
/// Never blocks and never fails the caller.
pub fn submit_regen(doc: &Document, tab_id: &str, result: &Value) {
    let Some(tx) = sender() else {
        return;
    };
    let Some(tab) = doc.tabs.get(tab_id) else {
        return;
    };
    if !matches!(tab.kind, TabKind::PartStudio(_)) {
        return;
    }
    let Ok(studio_json) = serde_json::to_value(&tab.kind) else {
        return;
    };
    let bodies = result.get("bodies").and_then(Value::as_array);
    let body_count = bodies.map(|b| b.len());
    let total_volume: Option<f64> = bodies.and_then(|arr| {
        let mut sum = 0.0;
        let mut any = false;
        for b in arr {
            if let Some(v) = b
                .get("mass")
                .and_then(|m| m.get("volume"))
                .and_then(Value::as_f64)
            {
                sum += v;
                any = true;
            }
        }
        any.then_some(sum)
    });
    let total_area: Option<f64> = bodies.and_then(|arr| {
        let mut sum = 0.0;
        let mut any = false;
        for b in arr {
            if let Some(a) = b
                .get("mass")
                .and_then(|m| m.get("area"))
                .and_then(Value::as_f64)
            {
                sum += a;
                any = true;
            }
        }
        any.then_some(sum)
    });
    let regen_ms = result
        .get("timings")
        .and_then(|t| t.get("regen_ms"))
        .and_then(Value::as_f64);

    let payload = json!({
        "doc_id": doc.id,
        "tab_id": tab_id,
        "tab_name": tab.name,
        "studio": studio_json,
        "occt": {
            "regen_ms": regen_ms,
            "body_count": body_count,
            "total_volume": total_volume,
            "total_area": total_area,
        }
    });
    let _ = tx.try_send(payload);
}
