//! Repository layer. All SQL lives under this module; the rest of the server
//! calls these typed functions through [`Db::call`]. Swapping SQLite for
//! Postgres means re-implementing this module (see ADR 0006).

pub mod access;
pub mod ai_keys;
pub mod audit;
pub mod blobs;
pub mod comments;
pub mod cots_platforms;
pub mod docs;
pub mod fea_history;
pub mod lessons;
pub mod links;
pub mod notify;
pub mod orgs;
pub mod releases;
pub mod reviews;
pub mod security;
pub mod thumbnails;
pub mod users;
pub mod vcs;
pub mod webhooks;

use crate::error::{ApiError, ApiResult};
use rusqlite::Connection;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Version 1, idempotent (`IF NOT EXISTS`); always executed.
const SCHEMA: &str = include_str!("schema.sql");
/// `MIGRATIONS[i]` upgrades schema version `i + 1` to `i + 2`. Each runs
/// once, in a transaction, gated by `PRAGMA user_version`.
///
/// Empty slots keep the numbering of existing production databases whose
/// commercial/enterprise tables moved to the cloud plugin's idempotent
/// initializer (they were at version 26 before `document_links`).
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0002_enterprise.sql"), // 2
    include_str!("migrations/0003_activity.sql"),   // 3
    include_str!("migrations/0004_blobs.sql"),      // 4
    include_str!("migrations/0005_platform.sql"),   // 5
    include_str!("migrations/0006_public_documents.sql"), // 6
    include_str!("migrations/0007_ai_provider_keys.sql"), // 7
    include_str!("migrations/0008_feedback_admin.sql"), // 8
    "",                                             // 9 (billing -> cloud plugin)
    "",                                             // 10 (tutor_usage -> cloud plugin)
    "",                                             // 11 (trial_rewards -> cloud plugin)
    "",                                             // 12 (ai_usage -> cloud plugin)
    "",                                             // 13 (ai_usage_cached -> cloud plugin)
    include_str!("migrations/0014_security.sql"),   // 14
    "",                                             // 15 (waitlist -> cloud plugin)
    include_str!("migrations/0016_share_link_token.sql"), // 16
    include_str!("migrations/0017_ai_chats.sql"),   // 17
    "",                                             // 18 (voice -> cloud plugin)
    "",                                             // 19 (platform_ai_support -> cloud plugin)
    "",                                             // 20 (partners -> cloud plugin)
    include_str!("migrations/0021_ai_workspace_id.sql"), // 21
    include_str!("migrations/0022_security_hardening.sql"), // 22
    "",                                             // 23 (guest_message_steps -> cloud plugin)
    include_str!("migrations/0024_fea_history.sql"), // 24
    include_str!("migrations/0025_doc_thumbnails.sql"), // 25
    "",                                             // 26 (admin_totp -> cloud plugin)
    include_str!("migrations/0027_document_links.sql"), // 27
    include_str!("migrations/0028_cots_platforms.sql"), // 28
];
const SCHEMA_VERSION: i64 = 1 + MIGRATIONS.len() as i64;

/// Columns a migration adds that a database can lack although its version is past it.
/// Adding a missing column is safe to repeat.
const ADDED_COLUMNS: &[(&str, &str, &str)] = &[
    ("share_links", "token", "TEXT"),
    ("invites", "token", "TEXT"),
    ("org_members", "consented", "INTEGER NOT NULL DEFAULT 1"),
];

fn repair_skipped(conn: &Connection) -> ApiResult<()> {
    for (table, column, ty) in ADDED_COLUMNS {
        let has: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
            [table, column],
            |r| r.get(0),
        )?;
        if !has {
            tracing::warn!(
                table,
                column,
                "adding a column a skipped migration left out"
            );
            conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {ty}"))?;
        }
    }
    Ok(())
}

/// One SQLite connection in WAL mode behind a mutex; queries run on the
/// blocking thread pool so they never stall the async runtime.
#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

impl Db {
    pub fn open(path: &Path) -> ApiResult<Self> {
        Self::open_with_init(path, |_| Ok(()))
    }

    pub fn open_with_init(
        path: &Path,
        extra_init: impl FnOnce(&mut Connection) -> ApiResult<()>,
    ) -> ApiResult<Self> {
        let conn = Connection::open(path)?;
        Self::init(conn, extra_init)
    }

    pub fn open_in_memory() -> ApiResult<Self> {
        Self::open_in_memory_with_init(|_| Ok(()))
    }

    pub fn open_in_memory_with_init(
        extra_init: impl FnOnce(&mut Connection) -> ApiResult<()>,
    ) -> ApiResult<Self> {
        Self::init(Connection::open_in_memory()?, extra_init)
    }

    fn init(
        conn: Connection,
        extra_init: impl FnOnce(&mut Connection) -> ApiResult<()>,
    ) -> ApiResult<Self> {
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", -65536)?;
        let _ = conn.pragma_update(None, "mmap_size", 536_870_912i64);
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(ApiError::internal(format!(
                "database schema version {version} is newer than this server ({SCHEMA_VERSION})"
            )));
        }
        let mut conn = conn;
        conn.execute_batch(SCHEMA)?;
        for (i, sql) in MIGRATIONS.iter().enumerate() {
            let target = i as i64 + 2;
            if version < target {
                let tx = conn.transaction()?;
                if !sql.is_empty() {
                    tx.execute_batch(sql)?;
                }
                tx.pragma_update(None, "user_version", target)?;
                tx.commit()?;
            }
        }
        conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        repair_skipped(&conn)?;
        extra_init(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Run `f` with exclusive access to the connection on the blocking pool.
    pub async fn call<T, F>(&self, f: F) -> ApiResult<T>
    where
        F: FnOnce(&mut Connection) -> ApiResult<T> + Send + 'static,
        T: Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            // A panic while holding the lock cannot leave SQLite inconsistent
            // (transactions roll back), so a poisoned lock is safe to reuse.
            let mut guard = conn.lock().unwrap_or_else(|p| p.into_inner());
            f(&mut guard)
        })
        .await
        .map_err(ApiError::internal)?
    }
}

/// Map a UNIQUE-constraint violation to a 409.
pub fn unique_violation(e: rusqlite::Error, msg: &str) -> ApiError {
    match &e {
        rusqlite::Error::SqliteFailure(f, _)
            if f.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            ApiError::conflict(msg)
        }
        _ => ApiError::Db(e),
    }
}

pub fn json_col(v: Option<String>) -> Option<serde_json::Value> {
    v.and_then(|s| serde_json::from_str(&s).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Version 7 (BYOK keys) on a database already at version 6 with users,
    /// orgs and data: existing rows stay, the new tables start empty and the
    /// one-active-key-per-label rule holds.
    #[test]
    fn upgrades_a_version_6_database_to_ai_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v6.db");
        {
            let mut c = Connection::open(&path).unwrap();
            c.execute_batch(SCHEMA).unwrap();
            let tx = c.transaction().unwrap();
            for sql in &MIGRATIONS[..5] {
                if !sql.is_empty() {
                    tx.execute_batch(sql).unwrap();
                }
            }
            tx.pragma_update(None, "user_version", 6).unwrap();
            tx.commit().unwrap();
            c.execute_batch(
                "INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u', 'U', 'u@x.y', 'h', 0);
                 INSERT INTO orgs VALUES ('o', 'O', 0);
                 INSERT INTO org_members VALUES ('o', 'u', 'owner', 0);",
            )
            .unwrap();
        }
        drop(Db::open(&path).unwrap());
        let c = Connection::open(&path).unwrap();
        let v: i64 = c
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let users: i64 = c
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .unwrap();
        assert_eq!(users, 1);
        let row = |id: &str, revoked: Option<i64>| {
            c.execute(
                "INSERT INTO ai_provider_keys (id, user_id, provider, label, base_url, model, secret_cipher,
                     secret_nonce, kdf, version, master_key_id, fingerprint, last4, created_at, revoked_at)
                 VALUES (?1, 'u', 'openai', 'default', 'https://api.openai.com/v1', 'm', X'00', X'00', 1, 1, 'k', 'f', '', 0, ?2)",
                rusqlite::params![id, revoked],
            )
        };
        row("a", None).unwrap();
        assert!(row("b", None).is_err(), "a second active key for the label");
        row("c", Some(1)).unwrap();
        // Deleting the user removes their keys (and an org its policy).
        c.execute_batch("PRAGMA foreign_keys = ON; INSERT INTO org_ai_policy (org_id, updated_at) VALUES ('o', 0);")
            .unwrap();
        let on: bool = c
            .query_row("SELECT byok_enabled FROM org_ai_policy", [], |r| r.get(0))
            .unwrap();
        assert!(on, "BYOK defaults to on");
        c.execute("DELETE FROM users WHERE id = 'u'", []).unwrap();
        let keys: i64 = c
            .query_row("SELECT COUNT(*) FROM ai_provider_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(keys, 0);
    }

    /// A database whose `user_version` advanced past 16 without running the
    /// share-link token migration gets the missing column added on open.
    #[test]
    fn a_database_that_skipped_the_share_link_token_is_repaired() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("prod.db");
        let token = MIGRATIONS
            .iter()
            .position(|m| m.contains("ADD COLUMN token"))
            .unwrap();
        {
            let mut c = Connection::open(&path).unwrap();
            c.execute_batch(SCHEMA).unwrap();
            let tx = c.transaction().unwrap();
            for sql in &MIGRATIONS[..token] {
                if !sql.is_empty() {
                    tx.execute_batch(sql).unwrap();
                }
            }
            for sql in &MIGRATIONS[token + 1..token + 2] {
                if !sql.is_empty() {
                    tx.execute_batch(sql).unwrap();
                }
            }
            tx.pragma_update(None, "user_version", token as i64 + 3)
                .unwrap();
            tx.commit().unwrap();
        }
        drop(Db::open(&path).unwrap());
        drop(Db::open(&path).unwrap());
        let c = Connection::open(&path).unwrap();
        let v: i64 = c
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let has_token: bool = c
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM pragma_table_info('share_links') WHERE name = 'token')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(has_token);
    }

    #[test]
    fn upgrades_a_version_1_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v1.db");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(SCHEMA).unwrap();
            c.pragma_update(None, "user_version", 1).unwrap();
            c.execute_batch(
                "INSERT INTO users VALUES ('u', 'U', 'u@x.y', 'h', 0);
                 INSERT INTO orgs VALUES ('o', 'O', 0);
                 INSERT INTO projects VALUES ('p', 'o', 'P', '', 'u', 0);
                 INSERT INTO documents (id, project_id, name, created_by, created_at, updated_at) VALUES ('d', 'p', 'D', 'u', 0, 0);
                 INSERT INTO branches (id, document_id, name, created_by, created_at) VALUES ('b', 'd', 'main', 'u', 0);
                 INSERT INTO users VALUES ('v', 'V', 'v@x.y', 'h', 0);
                 INSERT INTO reviews (id, document_id, source_branch_id, target_branch_id, title, status, created_by, created_at, updated_at) VALUES ('r', 'd', 'b', 'b', 'R', 'open', 'u', 0, 0);
                 INSERT INTO review_reviewers VALUES ('r', 'v', 'approved', 42);",
            )
            .unwrap();
        }
        // Opening twice: the migration runs once.
        for _ in 0..2 {
            drop(Db::open(&path).unwrap());
        }
        let c = Connection::open(&path).unwrap();
        let v: i64 = c
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let deleted: Option<i64> = c
            .query_row("SELECT deleted_at FROM branches WHERE id = 'b'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(deleted, None);
        // Version 3: the latest verdict becomes the start of the history.
        let (verdict, at): (String, i64) = c
            .query_row(
                "SELECT verdict, created_at FROM review_verdicts WHERE review_id = 'r'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((verdict.as_str(), at), ("approved", 42));
        let active: Option<i64> = c
            .query_row("SELECT last_active_at FROM users WHERE id = 'u'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(active, None);
        for t in [
            "releases",
            "password_resets",
            "lesson_progress",
            "document_blobs",
            "blob_data",
            "rate_buckets",
            "kv_state",
            "cluster_events",
            "public_documents",
            "ai_provider_keys",
            "org_ai_policy",
            "user_totp",
            "user_recovery_codes",
            "webhooks",
            "webhook_deliveries",
            "ai_chats",
            "fea_runs",
            "doc_thumbnails",
        ] {
            let n: i64 = c
                .query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 0, "{t}");
        }
    }
}
