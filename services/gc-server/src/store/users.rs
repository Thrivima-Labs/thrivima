//! Users, login sessions and personal API tokens.

use crate::error::{ApiError, ApiResult};
use crate::store::unique_violation;
use crate::util::{hash_secret, new_id, new_secret, now_ms};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct User {
    pub id: String,
    pub name: String,
    pub email: String,
    pub created_at: i64,
}

/// Public view of a user (no email), used inside other payloads.
#[derive(Debug, Clone, Serialize)]
pub struct UserRef {
    pub id: String,
    pub name: String,
}

impl User {
    fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get("id")?,
            name: r.get("name")?,
            email: r.get("email")?,
            created_at: r.get("created_at")?,
        })
    }
}

pub fn create(c: &Connection, name: &str, email: &str, password_hash: &str) -> ApiResult<User> {
    let u = User {
        id: new_id(),
        name: name.to_string(),
        email: email.to_string(),
        created_at: now_ms(),
    };
    c.execute(
        "INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![u.id, u.name, u.email, password_hash, u.created_at],
    )
    .map_err(|e| unique_violation(e, "email is already registered"))?;
    Ok(u)
}

pub fn count(c: &Connection) -> ApiResult<i64> {
    Ok(c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?)
}

pub fn by_email(c: &Connection, email: &str) -> ApiResult<Option<(User, String)>> {
    Ok(
        c.query_row("SELECT * FROM users WHERE email = ?1", [email], |r| {
            Ok((User::from_row(r)?, r.get::<_, String>("password_hash")?))
        })
        .optional()?,
    )
}

pub fn by_id(c: &Connection, id: &str) -> ApiResult<Option<User>> {
    Ok(
        c.query_row("SELECT * FROM users WHERE id = ?1", [id], User::from_row)
            .optional()?,
    )
}

pub fn get(c: &Connection, id: &str) -> ApiResult<User> {
    by_id(c, id)?.ok_or_else(|| ApiError::not_found("user"))
}

pub fn user_ref(c: &Connection, id: &str) -> ApiResult<UserRef> {
    let name: Option<String> = c
        .query_row("SELECT name FROM users WHERE id = ?1", [id], |r| r.get(0))
        .optional()?;
    Ok(UserRef {
        id: id.to_string(),
        name: name.unwrap_or_else(|| "Unknown user".into()),
    })
}

/// Users who share at least one org with `user_id`, matching `q` on name or email.
pub fn search_colleagues(
    c: &Connection,
    user_id: &str,
    q: &str,
    limit: i64,
) -> ApiResult<Vec<User>> {
    let like = format!(
        "%{}%",
        q.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let mut st = c.prepare(
        "SELECT DISTINCT u.* FROM users u
         JOIN org_members m ON m.user_id = u.id
         WHERE m.org_id IN (SELECT org_id FROM org_members WHERE user_id = ?1)
           AND (u.name LIKE ?2 ESCAPE '\\' OR u.email LIKE ?2 ESCAPE '\\')
         ORDER BY u.name LIMIT ?3",
    )?;
    let rows = st.query_map(params![user_id, like, limit], User::from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

#[derive(Debug, Clone, Serialize)]
pub struct TokenInfo {
    pub id: String,
    pub name: Option<String>,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
    pub expires_at: Option<i64>,
}

pub const KIND_SESSION: &str = "session";
pub const KIND_API: &str = "api";

/// Create a session or API token; returns the info and the raw secret (shown once).
pub fn create_token(
    c: &Connection,
    user_id: &str,
    kind: &str,
    name: Option<&str>,
    expires_at: Option<i64>,
) -> ApiResult<(TokenInfo, String)> {
    let secret = new_secret(if kind == KIND_API { "gcp_" } else { "gcs_" });
    let info = TokenInfo {
        id: new_id(),
        name: name.map(str::to_string),
        created_at: now_ms(),
        last_used_at: None,
        expires_at,
    };
    c.execute(
        "INSERT INTO tokens (id, user_id, kind, token_hash, name, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            info.id,
            user_id,
            kind,
            hash_secret(&secret),
            info.name,
            info.created_at,
            info.expires_at
        ],
    )?;
    Ok((info, secret))
}

/// How stale `users.last_active_at` may get before a request refreshes it.
pub const ACTIVITY_RESOLUTION_MS: i64 = 60_000;

/// Resolve a raw token to its user. Returns `(user, token_id, kind)`.
pub fn authenticate(c: &Connection, secret: &str) -> ApiResult<Option<(User, String, String)>> {
    authenticate_with(c, secret, |_, _| Ok(true))
}

/// Resolve a raw token to its user, checking `allow(conn, user_id)` before
/// recording activity or accepting the token.
pub fn authenticate_with(
    c: &Connection,
    secret: &str,
    allow: impl FnOnce(&Connection, &str) -> ApiResult<bool>,
) -> ApiResult<Option<(User, String, String)>> {
    let now = now_ms();
    let found = c
        .query_row(
            "SELECT u.*, t.id AS token_id, t.kind AS token_kind, t.last_used_at AS last_used,
                    u.last_active_at AS last_active
             FROM tokens t JOIN users u ON u.id = t.user_id
             WHERE t.token_hash = ?1 AND (t.expires_at IS NULL OR t.expires_at > ?2)",
            params![hash_secret(secret), now],
            |r| {
                Ok((
                    User::from_row(r)?,
                    r.get::<_, String>("token_id")?,
                    r.get::<_, String>("token_kind")?,
                    r.get::<_, Option<i64>>("last_used")?,
                    r.get::<_, Option<i64>>("last_active")?,
                ))
            },
        )
        .optional()?;
    let Some((user, token_id, kind, last_used, last_active)) = found else {
        return Ok(None);
    };
    if !allow(c, &user.id)? {
        return Ok(None);
    }
    // Throttle last-used writes to one a minute per token.
    if last_used.is_none_or(|t| now - t > 60_000) {
        c.execute(
            "UPDATE tokens SET last_used_at = ?1 WHERE id = ?2",
            params![now, token_id],
        )?;
    }
    // Per user rather than per token, so a second tab or an API token does not
    // add writes: "last active" only needs minute resolution.
    if last_active.is_none_or(|t| now - t > ACTIVITY_RESOLUTION_MS) {
        c.execute(
            "UPDATE users SET last_active_at = ?1 WHERE id = ?2",
            params![now, user.id],
        )?;
    }
    Ok(Some((user, token_id, kind)))
}

pub fn delete_token(c: &Connection, user_id: &str, token_id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "DELETE FROM tokens WHERE id = ?1 AND user_id = ?2",
        params![token_id, user_id],
    )? > 0)
}

pub fn list_api_tokens(c: &Connection, user_id: &str) -> ApiResult<Vec<TokenInfo>> {
    let mut st = c.prepare(
        "SELECT id, name, created_at, last_used_at, expires_at FROM tokens
         WHERE user_id = ?1 AND kind = 'api' ORDER BY created_at DESC",
    )?;
    let rows = st.query_map([user_id], |r| {
        Ok(TokenInfo {
            id: r.get(0)?,
            name: r.get(1)?,
            created_at: r.get(2)?,
            last_used_at: r.get(3)?,
            expires_at: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Delete every login session of a user (API tokens are kept).
pub fn revoke_sessions(c: &Connection, user_id: &str) -> ApiResult<usize> {
    Ok(c.execute(
        "DELETE FROM tokens WHERE user_id = ?1 AND kind = 'session'",
        [user_id],
    )?)
}

/// Delete every personal API token of a user (used on SCIM deactivation).
pub fn revoke_api_tokens(c: &Connection, user_id: &str) -> ApiResult<usize> {
    Ok(c.execute(
        "DELETE FROM tokens WHERE user_id = ?1 AND kind = 'api'",
        [user_id],
    )?)
}

pub fn set_password_hash(c: &Connection, user_id: &str, hash: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE users SET password_hash = ?1 WHERE id = ?2",
        params![hash, user_id],
    )?;
    Ok(())
}

pub fn set_name(c: &Connection, user_id: &str, name: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE users SET name = ?1 WHERE id = ?2",
        params![name, user_id],
    )?;
    Ok(())
}

pub fn set_email(c: &Connection, user_id: &str, email: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE users SET email = ?1 WHERE id = ?2",
        params![email, user_id],
    )
    .map_err(|e| unique_violation(e, "email is already registered"))?;
    Ok(())
}

/// Password hash stored for accounts created by SSO or SCIM: it never
/// verifies, so the account has no usable password until a reset sets one.
pub const NO_PASSWORD: &str = "!";

// ------------------------------------------------------------------ password resets

/// Create a single-use reset token valid for `ttl_ms`; returns the raw token.
pub fn create_password_reset(c: &Connection, user_id: &str, ttl_ms: i64) -> ApiResult<String> {
    let token = new_secret("gcr_");
    let now = now_ms();
    // Expired and used tokens are dead weight.
    c.execute(
        "DELETE FROM password_resets WHERE expires_at < ?1 OR used_at IS NOT NULL",
        [now],
    )?;
    c.execute(
        "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
        params![hash_secret(&token), user_id, now, now + ttl_ms],
    )?;
    Ok(token)
}

/// Consume a reset token: returns its user if valid, and invalidates every
/// outstanding reset token of that user.
pub fn consume_password_reset(c: &Connection, token: &str) -> ApiResult<Option<String>> {
    let user: Option<String> = c
        .query_row(
            "SELECT user_id FROM password_resets
             WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2",
            params![hash_secret(token), now_ms()],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(u) = &user {
        c.execute("DELETE FROM password_resets WHERE user_id = ?1", [u])?;
    }
    Ok(user)
}
