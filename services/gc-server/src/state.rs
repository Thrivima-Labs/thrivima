//! Shared server state: rate limits, short-lived keyed values and one-time
//! keys, behind a pluggable [`StateStore`].
//!
//! Several gc-server nodes on one database must agree on these: a login
//! attempt counted on node A has to count on node B, a SAML request started
//! on A may come back to B, and a replayed assertion id must be refused by
//! whichever node sees it second. [`SqliteState`] keeps them in the shared
//! database (the default); [`MemoryState`] keeps them in the process, which
//! is only correct for a single node (`--state-store memory`).

use crate::error::{ApiError, ApiResult};
use crate::store::Db;
use crate::util::now_ms;
use async_trait::async_trait;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A token bucket: `capacity` attempts per key, refilled evenly over `window`.
#[derive(Debug, Clone, Copy)]
pub struct Limit {
    pub capacity: u32,
    pub window: Duration,
}

impl Limit {
    pub fn new(capacity: u32, window: Duration) -> Self {
        Self { capacity, window }
    }
    fn capacity_f(self) -> f64 {
        f64::from(self.capacity.max(1))
    }
    /// Tokens regained per millisecond.
    fn refill_per_ms(self) -> f64 {
        self.capacity_f() / (self.window.as_millis() as f64).max(1000.0)
    }
}

/// Refill a bucket last seen at `last_ms` with `tokens`, then take one.
/// Returns the new token count, or `Err(seconds to wait)`.
fn take_token(limit: Limit, tokens: f64, last_ms: i64, now: i64) -> Result<f64, u64> {
    let cap = limit.capacity_f();
    let refill = limit.refill_per_ms();
    let t = (tokens + (now - last_ms).max(0) as f64 * refill).min(cap);
    if t >= 1.0 {
        Ok(t - 1.0)
    } else {
        Err((((1.0 - t) / refill) / 1000.0).ceil().max(1.0) as u64)
    }
}

#[async_trait]
pub trait StateStore: Send + Sync {
    /// Take one attempt from `bucket`/`key`. `Err(seconds)`: rejected, retry after that long.
    async fn rate_check(&self, bucket: &str, key: &str, limit: Limit)
        -> ApiResult<Result<(), u64>>;
    /// Forget a bucket key (e.g. after a successful login).
    async fn rate_reset(&self, bucket: &str, key: &str) -> ApiResult<()>;
    /// Store `value` under `ns`/`key` for `ttl`, replacing any previous value.
    async fn put(&self, ns: &str, key: &str, value: &str, ttl: Duration) -> ApiResult<()>;
    /// The live value under `ns`/`key`.
    async fn get(&self, ns: &str, key: &str) -> ApiResult<Option<String>>;
    /// Remove and return the live value under `ns`/`key` (exactly one caller gets it).
    async fn take(&self, ns: &str, key: &str) -> ApiResult<Option<String>>;
    /// Record `ns`/`key` for `ttl`. `true` the first time, `false` while it is still recorded.
    async fn first_use(&self, ns: &str, key: &str, ttl: Duration) -> ApiResult<bool>;
}

pub type SharedState = Arc<dyn StateStore>;

/// A named limit bound to a store, used like the old in-process limiter.
pub struct RateLimiter {
    store: SharedState,
    bucket: &'static str,
    limit: Limit,
}

impl RateLimiter {
    pub fn new(store: SharedState, bucket: &'static str, limit: Limit) -> Self {
        Self {
            store,
            bucket,
            limit,
        }
    }

    /// Take one token for `key`. `Err(TooManyRequests)` when the bucket is empty.
    pub async fn check(&self, key: &str) -> ApiResult<()> {
        match self.store.rate_check(self.bucket, key, self.limit).await? {
            Ok(()) => Ok(()),
            Err(retry_after_secs) => Err(ApiError::TooManyRequests { retry_after_secs }),
        }
    }

    pub async fn reset(&self, key: &str) -> ApiResult<()> {
        self.store.rate_reset(self.bucket, key).await
    }
}

fn ttl_ms(ttl: Duration) -> i64 {
    i64::try_from(ttl.as_millis()).unwrap_or(i64::MAX / 2)
}

// ------------------------------------------------------------------ SQLite

/// State in the shared database. Read-modify-write runs in `BEGIN IMMEDIATE`
/// transactions so two processes cannot both take the last token.
pub struct SqliteState {
    db: Db,
}

impl SqliteState {
    pub fn new(db: Db) -> Self {
        Self { db }
    }
}

/// How often (in writes) expired rows are swept; a cheap probabilistic sweep
/// keeps the tables small without a background task per node.
const SWEEP_ONE_IN: u32 = 64;

fn maybe_sweep(c: &rusqlite::Connection, now: i64) -> rusqlite::Result<()> {
    if rand::random::<u32>().is_multiple_of(SWEEP_ONE_IN) {
        c.execute("DELETE FROM kv_state WHERE expires_at <= ?1", [now])?;
        // A bucket idle for a day has long refilled.
        c.execute(
            "DELETE FROM rate_buckets WHERE updated_ms < ?1",
            [now - 86_400_000],
        )?;
    }
    Ok(())
}

#[async_trait]
impl StateStore for SqliteState {
    async fn rate_check(
        &self,
        bucket: &str,
        key: &str,
        limit: Limit,
    ) -> ApiResult<Result<(), u64>> {
        let (bucket, key) = (bucket.to_string(), key.to_string());
        self.db
            .call(move |c| {
                let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let now = now_ms();
                let row: Option<(f64, i64)> = tx
                    .query_row(
                        "SELECT tokens, updated_ms FROM rate_buckets WHERE bucket = ?1 AND key = ?2",
                        params![bucket, key],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let (tokens, last) = row.unwrap_or((limit.capacity_f(), now));
                let out = match take_token(limit, tokens, last, now) {
                    Ok(left) => {
                        tx.execute(
                            "INSERT INTO rate_buckets (bucket, key, tokens, updated_ms) VALUES (?1, ?2, ?3, ?4)
                             ON CONFLICT(bucket, key) DO UPDATE SET tokens = excluded.tokens, updated_ms = excluded.updated_ms",
                            params![bucket, key, left, now],
                        )?;
                        Ok(())
                    }
                    Err(wait) => Err(wait),
                };
                maybe_sweep(&tx, now)?;
                tx.commit()?;
                Ok(out)
            })
            .await
    }

    async fn rate_reset(&self, bucket: &str, key: &str) -> ApiResult<()> {
        let (bucket, key) = (bucket.to_string(), key.to_string());
        self.db
            .call(move |c| {
                c.execute(
                    "DELETE FROM rate_buckets WHERE bucket = ?1 AND key = ?2",
                    params![bucket, key],
                )?;
                Ok(())
            })
            .await
    }

    async fn put(&self, ns: &str, key: &str, value: &str, ttl: Duration) -> ApiResult<()> {
        let (ns, key, value) = (ns.to_string(), key.to_string(), value.to_string());
        self.db
            .call(move |c| {
                let now = now_ms();
                c.execute(
                    "INSERT INTO kv_state (ns, key, value, expires_at) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(ns, key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
                    params![ns, key, value, now + ttl_ms(ttl)],
                )?;
                maybe_sweep(c, now)?;
                Ok(())
            })
            .await
    }

    async fn get(&self, ns: &str, key: &str) -> ApiResult<Option<String>> {
        let (ns, key) = (ns.to_string(), key.to_string());
        self.db
            .call(move |c| {
                Ok(c.query_row(
                    "SELECT value FROM kv_state WHERE ns = ?1 AND key = ?2 AND expires_at > ?3",
                    params![ns, key, now_ms()],
                    |r| r.get(0),
                )
                .optional()?)
            })
            .await
    }

    async fn take(&self, ns: &str, key: &str) -> ApiResult<Option<String>> {
        let (ns, key) = (ns.to_string(), key.to_string());
        self.db
            .call(move |c| {
                // DELETE ... RETURNING is atomic: of two nodes racing for the
                // same key, only one gets the row.
                let v: Option<(String, i64)> = c
                    .query_row(
                        "DELETE FROM kv_state WHERE ns = ?1 AND key = ?2 RETURNING value, expires_at",
                        params![ns, key],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                Ok(v.filter(|(_, exp)| *exp > now_ms()).map(|(v, _)| v))
            })
            .await
    }

    async fn first_use(&self, ns: &str, key: &str, ttl: Duration) -> ApiResult<bool> {
        let (ns, key) = (ns.to_string(), key.to_string());
        self.db
            .call(move |c| {
                let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let now = now_ms();
                tx.execute(
                    "DELETE FROM kv_state WHERE ns = ?1 AND key = ?2 AND expires_at <= ?3",
                    params![ns, key, now],
                )?;
                let n = tx.execute(
                    "INSERT OR IGNORE INTO kv_state (ns, key, value, expires_at) VALUES (?1, ?2, '', ?3)",
                    params![ns, key, now + ttl_ms(ttl)],
                )?;
                tx.commit()?;
                Ok(n == 1)
            })
            .await
    }
}

// ------------------------------------------------------------------ memory

/// Per-process state for a single node.
#[derive(Default)]
pub struct MemoryState {
    buckets: Mutex<HashMap<(String, String), (f64, i64)>>,
    values: Mutex<HashMap<(String, String), (String, i64)>>,
}

/// Maps beyond this size are swept of expired entries.
const MEMORY_SWEEP_AT: usize = 10_000;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl MemoryState {
    fn values(&self) -> std::sync::MutexGuard<'_, HashMap<(String, String), (String, i64)>> {
        let mut v = lock(&self.values);
        if v.len() >= MEMORY_SWEEP_AT {
            let now = now_ms();
            v.retain(|_, (_, exp)| *exp > now);
        }
        v
    }
}

#[async_trait]
impl StateStore for MemoryState {
    async fn rate_check(
        &self,
        bucket: &str,
        key: &str,
        limit: Limit,
    ) -> ApiResult<Result<(), u64>> {
        let now = now_ms();
        let mut map = lock(&self.buckets);
        if map.len() >= MEMORY_SWEEP_AT {
            map.retain(|_, (_, last)| now - *last < 86_400_000);
        }
        let k = (bucket.to_string(), key.to_string());
        let (tokens, last) = map.get(&k).copied().unwrap_or((limit.capacity_f(), now));
        Ok(match take_token(limit, tokens, last, now) {
            Ok(left) => {
                map.insert(k, (left, now));
                Ok(())
            }
            Err(w) => Err(w),
        })
    }

    async fn rate_reset(&self, bucket: &str, key: &str) -> ApiResult<()> {
        lock(&self.buckets).remove(&(bucket.to_string(), key.to_string()));
        Ok(())
    }

    async fn put(&self, ns: &str, key: &str, value: &str, ttl: Duration) -> ApiResult<()> {
        self.values().insert(
            (ns.to_string(), key.to_string()),
            (value.to_string(), now_ms() + ttl_ms(ttl)),
        );
        Ok(())
    }

    async fn get(&self, ns: &str, key: &str) -> ApiResult<Option<String>> {
        let now = now_ms();
        Ok(self
            .values()
            .get(&(ns.to_string(), key.to_string()))
            .filter(|(_, exp)| *exp > now)
            .map(|(v, _)| v.clone()))
    }

    async fn take(&self, ns: &str, key: &str) -> ApiResult<Option<String>> {
        let now = now_ms();
        Ok(self
            .values()
            .remove(&(ns.to_string(), key.to_string()))
            .filter(|(_, exp)| *exp > now)
            .map(|(v, _)| v))
    }

    async fn first_use(&self, ns: &str, key: &str, ttl: Duration) -> ApiResult<bool> {
        let now = now_ms();
        let mut v = self.values();
        let k = (ns.to_string(), key.to_string());
        if v.get(&k).is_some_and(|(_, exp)| *exp > now) {
            return Ok(false);
        }
        v.insert(k, (String::new(), now + ttl_ms(ttl)));
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn exercise(s: &dyn StateStore) {
        let l = Limit::new(3, Duration::from_secs(900));
        for _ in 0..3 {
            assert_eq!(s.rate_check("login", "a", l).await.unwrap(), Ok(()));
        }
        let retry = s.rate_check("login", "a", l).await.unwrap().unwrap_err();
        assert!(retry > 0 && retry <= 300, "{retry}");
        assert_eq!(
            s.rate_check("login", "b", l).await.unwrap(),
            Ok(()),
            "keys are independent"
        );
        assert_eq!(
            s.rate_check("other", "a", l).await.unwrap(),
            Ok(()),
            "buckets are independent"
        );
        s.rate_reset("login", "a").await.unwrap();
        assert_eq!(s.rate_check("login", "a", l).await.unwrap(), Ok(()));

        let ttl = Duration::from_secs(60);
        s.put("ns", "k", "v1", ttl).await.unwrap();
        assert_eq!(s.get("ns", "k").await.unwrap().as_deref(), Some("v1"));
        s.put("ns", "k", "v2", ttl).await.unwrap();
        assert_eq!(s.take("ns", "k").await.unwrap().as_deref(), Some("v2"));
        assert_eq!(s.take("ns", "k").await.unwrap(), None, "taken once");
        s.put("ns", "gone", "x", Duration::ZERO).await.unwrap();
        assert_eq!(s.get("ns", "gone").await.unwrap(), None, "expired");

        assert!(s.first_use("once", "id1", ttl).await.unwrap());
        assert!(!s.first_use("once", "id1", ttl).await.unwrap());
        assert!(s.first_use("once", "id2", ttl).await.unwrap());
        assert!(s.first_use("once", "short", Duration::ZERO).await.unwrap());
        assert!(
            s.first_use("once", "short", ttl).await.unwrap(),
            "an expired key can be used again"
        );
    }

    #[tokio::test]
    async fn memory_store() {
        exercise(&MemoryState::default()).await;
    }

    #[tokio::test]
    async fn sqlite_store() {
        exercise(&SqliteState::new(Db::open_in_memory().unwrap())).await;
    }

    #[tokio::test]
    async fn sqlite_store_is_shared_between_connections() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.db");
        let a = SqliteState::new(Db::open(&path).unwrap());
        let b = SqliteState::new(Db::open(&path).unwrap());
        let l = Limit::new(2, Duration::from_secs(900));
        assert_eq!(a.rate_check("login", "k", l).await.unwrap(), Ok(()));
        assert_eq!(b.rate_check("login", "k", l).await.unwrap(), Ok(()));
        assert!(
            a.rate_check("login", "k", l).await.unwrap().is_err(),
            "a sees b's attempt"
        );
        let ttl = Duration::from_secs(60);
        assert!(a.first_use("saml.assertion", "id", ttl).await.unwrap());
        assert!(
            !b.first_use("saml.assertion", "id", ttl).await.unwrap(),
            "replay on the other node"
        );
        a.put("saml.request", "r", "org", ttl).await.unwrap();
        assert_eq!(
            b.take("saml.request", "r").await.unwrap().as_deref(),
            Some("org")
        );
        assert_eq!(a.take("saml.request", "r").await.unwrap(), None);
    }
}
