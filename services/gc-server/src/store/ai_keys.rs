//! Model-provider keys saved to a user's account (BYOK) and the per-org
//! policy for them. Rows hold only sealed secrets (ai_vault.rs); nothing here
//! sees a plaintext key. [`KeyMeta`], the only type that is serialised, has
//! no field that could carry one.

use crate::ai_vault::Sealed;
use crate::error::ApiResult;
use crate::util::now_ms;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

/// What the API shows of a saved key: never the secret, for any caller.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct KeyMeta {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub base_url: String,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    pub fingerprint: String,
    pub last4: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}

/// A saved key with its sealed secret, for the vault to open.
#[derive(Debug, Clone)]
pub struct SealedKey {
    pub user_id: String,
    pub meta: KeyMeta,
    pub sealed: Sealed,
}

const META_COLS: &str =
    "id, provider, label, base_url, model, workspace_id, fingerprint, last4, created_at, last_used_at";
const SEALED_COLS: &str =
    "id, provider, label, base_url, model, workspace_id, fingerprint, last4, created_at, last_used_at, \
     user_id, secret_cipher, secret_nonce, kdf, version, master_key_id";

fn meta(r: &Row<'_>) -> rusqlite::Result<KeyMeta> {
    Ok(KeyMeta {
        id: r.get(0)?,
        provider: r.get(1)?,
        label: r.get(2)?,
        base_url: r.get(3)?,
        model: r.get(4)?,
        workspace_id: r.get(5)?,
        fingerprint: r.get(6)?,
        last4: r.get(7)?,
        created_at: r.get(8)?,
        last_used_at: r.get(9)?,
    })
}

fn sealed(r: &Row<'_>) -> rusqlite::Result<SealedKey> {
    Ok(SealedKey {
        meta: meta(r)?,
        user_id: r.get(10)?,
        sealed: Sealed {
            cipher: r.get(11)?,
            nonce: r.get(12)?,
            kdf: r.get(13)?,
            version: r.get(14)?,
            master_key_id: r.get(15)?,
        },
    })
}

/// The user's active keys, newest first.
pub fn list(c: &Connection, user_id: &str) -> ApiResult<Vec<KeyMeta>> {
    let mut st = c.prepare(&format!(
        "SELECT {META_COLS} FROM ai_provider_keys
         WHERE user_id = ?1 AND revoked_at IS NULL ORDER BY created_at DESC, id"
    ))?;
    let rows = st.query_map([user_id], meta)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// An active key of this user by id (another user's id is simply absent).
pub fn get(c: &Connection, user_id: &str, id: &str) -> ApiResult<Option<SealedKey>> {
    Ok(c.query_row(
        &format!(
            "SELECT {SEALED_COLS} FROM ai_provider_keys
             WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL"
        ),
        params![id, user_id],
        sealed,
    )
    .optional()?)
}

/// The user's active key for (provider, label).
pub fn find(
    c: &Connection,
    user_id: &str,
    provider: &str,
    label: &str,
) -> ApiResult<Option<SealedKey>> {
    Ok(c.query_row(
        &format!(
            "SELECT {SEALED_COLS} FROM ai_provider_keys
             WHERE user_id = ?1 AND provider = ?2 AND label = ?3 AND revoked_at IS NULL"
        ),
        params![user_id, provider, label],
        sealed,
    )
    .optional()?)
}

pub struct NewKey<'a> {
    pub id: &'a str,
    pub user_id: &'a str,
    pub provider: &'a str,
    pub label: &'a str,
    pub base_url: &'a str,
    pub model: &'a str,
    pub workspace_id: Option<&'a str>,
    pub sealed: &'a Sealed,
    pub fingerprint: &'a str,
    pub last4: &'a str,
}

/// Save a key, revoking the active one with the same (provider, label).
/// Returns the new key and the id of the one it replaced. Call inside a
/// transaction so the two happen together.
pub fn replace(c: &Connection, k: NewKey<'_>) -> ApiResult<(KeyMeta, Option<String>)> {
    let now = now_ms();
    let old: Option<String> = c
        .query_row(
            "SELECT id FROM ai_provider_keys
             WHERE user_id = ?1 AND provider = ?2 AND label = ?3 AND revoked_at IS NULL",
            params![k.user_id, k.provider, k.label],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(old) = &old {
        revoke_row(c, old, now)?;
    }
    c.execute(
        "INSERT INTO ai_provider_keys (id, user_id, provider, label, base_url, model, workspace_id,
             secret_cipher, secret_nonce, kdf, version, master_key_id, fingerprint, last4, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            k.id,
            k.user_id,
            k.provider,
            k.label,
            k.base_url,
            k.model,
            k.workspace_id,
            k.sealed.cipher,
            k.sealed.nonce,
            k.sealed.kdf,
            k.sealed.version,
            k.sealed.master_key_id,
            k.fingerprint,
            k.last4,
            now
        ],
    )?;
    let m = KeyMeta {
        id: k.id.to_string(),
        provider: k.provider.to_string(),
        label: k.label.to_string(),
        base_url: k.base_url.to_string(),
        model: k.model.to_string(),
        workspace_id: k.workspace_id.map(str::to_string),
        fingerprint: k.fingerprint.to_string(),
        last4: k.last4.to_string(),
        created_at: now,
        last_used_at: None,
    };
    Ok((m, old))
}

/// Update the optional Anthropic workspace ID of an active key owned by `user_id`.
pub fn set_workspace_id(
    c: &Connection,
    user_id: &str,
    id: &str,
    workspace_id: Option<&str>,
) -> ApiResult<Option<KeyMeta>> {
    let n = c.execute(
        "UPDATE ai_provider_keys SET workspace_id = ?3
         WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL",
        params![id, user_id, workspace_id],
    )?;
    if n == 0 {
        return Ok(None);
    }
    Ok(c.query_row(
        &format!(
            "SELECT {META_COLS} FROM ai_provider_keys
             WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL"
        ),
        params![id, user_id],
        meta,
    )
    .optional()?)
}

/// Mark revoked and overwrite the ciphertext and nonce with zeros of the same
/// length in place (the master key, not this, is what protects copies the
/// WAL or a backup may still hold).
fn revoke_row(c: &Connection, id: &str, now: i64) -> ApiResult<()> {
    c.execute(
        "UPDATE ai_provider_keys
         SET revoked_at = ?2,
             secret_cipher = zeroblob(length(secret_cipher)),
             secret_nonce = zeroblob(length(secret_nonce))
         WHERE id = ?1",
        params![id, now],
    )?;
    Ok(())
}

/// Revoke one of the user's active keys; `None` if there is no such key.
pub fn revoke(c: &Connection, user_id: &str, id: &str) -> ApiResult<Option<KeyMeta>> {
    let found = c
        .query_row(
            &format!(
                "SELECT {META_COLS} FROM ai_provider_keys
                 WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL"
            ),
            params![id, user_id],
            meta,
        )
        .optional()?;
    if found.is_some() {
        revoke_row(c, id, now_ms())?;
    }
    Ok(found)
}

pub fn touch(c: &Connection, id: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE ai_provider_keys SET last_used_at = ?2 WHERE id = ?1",
        params![id, now_ms()],
    )?;
    Ok(())
}

/// Active keys sealed with `master_key_id` (for a rotation).
pub fn sealed_with(c: &Connection, master_key_id: &str) -> ApiResult<Vec<SealedKey>> {
    let mut st = c.prepare(&format!(
        "SELECT {SEALED_COLS} FROM ai_provider_keys
         WHERE master_key_id = ?1 AND revoked_at IS NULL"
    ))?;
    let rows = st.query_map([master_key_id], sealed)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Replace a row's sealed secret (same plaintext, new master key).
pub fn reseal(c: &Connection, id: &str, s: &Sealed) -> ApiResult<()> {
    c.execute(
        "UPDATE ai_provider_keys
         SET secret_cipher = ?2, secret_nonce = ?3, kdf = ?4, version = ?5, master_key_id = ?6
         WHERE id = ?1 AND revoked_at IS NULL",
        params![id, s.cipher, s.nonce, s.kdf, s.version, s.master_key_id],
    )?;
    Ok(())
}

// ------------------------------------------------------------------ policy

/// One org's BYOK policy.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Policy {
    pub byok_enabled: bool,
    /// Hosts members' own keys may be used with; empty means any. An entry
    /// `*.example.com` matches subdomains of example.com.
    pub allowed_hosts: Vec<String>,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            byok_enabled: true,
            allowed_hosts: Vec::new(),
        }
    }
}

pub fn get_policy(c: &Connection, org_id: &str) -> ApiResult<Policy> {
    let row: Option<(bool, String)> = c
        .query_row(
            "SELECT byok_enabled, allowed_hosts FROM org_ai_policy WHERE org_id = ?1",
            [org_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row
        .map(|(byok_enabled, hosts)| Policy {
            byok_enabled,
            allowed_hosts: serde_json::from_str(&hosts).unwrap_or_default(),
        })
        .unwrap_or_default())
}

pub fn set_policy(c: &Connection, org_id: &str, p: &Policy, by: &str) -> ApiResult<()> {
    c.execute(
        "INSERT INTO org_ai_policy (org_id, byok_enabled, allowed_hosts, updated_by, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(org_id) DO UPDATE SET byok_enabled = ?2, allowed_hosts = ?3,
             updated_by = ?4, updated_at = ?5",
        params![
            org_id,
            p.byok_enabled,
            serde_json::to_string(&p.allowed_hosts).unwrap_or_else(|_| "[]".into()),
            by,
            now_ms()
        ],
    )?;
    Ok(())
}

/// The policies of every org the user belongs to, with each org's name.
/// Keys belong to the account, not to an org, so every org's rules apply:
/// the most restrictive wins ([`Effective`]).
pub fn policies_for_user(c: &Connection, user_id: &str) -> ApiResult<Vec<(String, Policy)>> {
    let mut st = c.prepare(
        "SELECT o.name, p.byok_enabled, p.allowed_hosts FROM org_members m
         JOIN orgs o ON o.id = m.org_id
         JOIN org_ai_policy p ON p.org_id = m.org_id
         WHERE m.user_id = ?1 AND m.consented = 1 ORDER BY o.name",
    )?;
    let rows = st.query_map([user_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            Policy {
                byok_enabled: r.get(1)?,
                allowed_hosts: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default(),
            },
        ))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The combined policy of all of a user's orgs.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Effective {
    pub byok_enabled: bool,
    /// The first org (by name) that turned BYOK off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled_by: Option<String>,
    /// Each restricting org's allowlist; a host must be on all of them.
    pub allowlists: Vec<(String, Vec<String>)>,
}

impl Effective {
    pub fn of(policies: Vec<(String, Policy)>) -> Self {
        let disabled_by = policies
            .iter()
            .find(|(_, p)| !p.byok_enabled)
            .map(|(n, _)| n.clone());
        Self {
            byok_enabled: disabled_by.is_none(),
            disabled_by,
            allowlists: policies
                .into_iter()
                .filter(|(_, p)| !p.allowed_hosts.is_empty())
                .map(|(n, p)| (n, p.allowed_hosts))
                .collect(),
        }
    }

    /// `Err(org name)` naming an org whose allowlist does not include `host`.
    pub fn check_host(&self, host: &str) -> Result<(), String> {
        match self
            .allowlists
            .iter()
            .find(|(_, list)| !host_allowed(host, list))
        {
            Some((org, _)) => Err(org.clone()),
            None => Ok(()),
        }
    }
}

/// Whether `host` matches an allowlist (exact, case-insensitive; `*.d` for
/// any subdomain of d). An empty list allows everything.
pub fn host_allowed(host: &str, list: &[String]) -> bool {
    let host = host
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();
    list.is_empty()
        || list.iter().any(|e| {
            let e = e.trim().to_ascii_lowercase();
            match e.strip_prefix("*.") {
                Some(domain) => host.ends_with(&format!(".{domain}")),
                None => host == e.trim_matches(|c| c == '[' || c == ']'),
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_vault::{aad, KeyVault};
    use crate::store::Db;

    fn seed(c: &Connection) {
        c.execute_batch(
            "INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u', 'U', 'u@x.y', 'h', 0);
             INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('v', 'V', 'v@x.y', 'h', 0);",
        )
        .unwrap();
    }

    #[tokio::test]
    async fn replace_revoke_and_isolation() {
        let db = Db::open_in_memory().unwrap();
        let vault = KeyVault::from_config(None, None, "m").unwrap();
        let s1 = vault.seal("sk-one-0123456789", &aad("u", "openai", "k1"));
        let s2 = vault.seal("sk-two-0123456789", &aad("u", "openai", "k2"));
        db.call(move |c| {
            seed(c);
            fn new<'a>(id: &'a str, s: &'a Sealed) -> NewKey<'a> {
                NewKey {
                    id,
                    user_id: "u",
                    provider: "openai",
                    label: "default",
                    base_url: "https://api.openai.com/v1",
                    model: "gpt",
                    workspace_id: None,
                    sealed: s,
                    fingerprint: "f",
                    last4: "",
                }
            }
            let (_, old) = replace(c, new("k1", &s1))?;
            assert_eq!(old, None);
            let (m2, old) = replace(c, new("k2", &s2))?;
            assert_eq!(old.as_deref(), Some("k1"));
            // One active key per (user, provider, label).
            assert_eq!(list(c, "u")?, vec![m2]);
            // The replaced row stays, revoked, with its ciphertext zeroed.
            let (rev, cipher): (Option<i64>, Vec<u8>) = c.query_row(
                "SELECT revoked_at, secret_cipher FROM ai_provider_keys WHERE id = 'k1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            assert!(rev.is_some());
            assert!(!cipher.is_empty() && cipher.iter().all(|b| *b == 0));
            // Another user sees nothing and cannot revoke it.
            assert!(get(c, "v", "k2")?.is_none());
            assert!(revoke(c, "v", "k2")?.is_none());
            assert!(find(c, "u", "openai", "default")?.is_some());
            assert!(revoke(c, "u", "k2")?.is_some());
            assert!(find(c, "u", "openai", "default")?.is_none());
            assert!(list(c, "u")?.is_empty());
            Ok(())
        })
        .await
        .unwrap();
    }

    #[test]
    fn effective_policy_is_the_most_restrictive() {
        let p = |on: bool, hosts: &[&str]| Policy {
            byok_enabled: on,
            allowed_hosts: hosts.iter().map(|s| s.to_string()).collect(),
        };
        let e = Effective::of(vec![]);
        assert!(e.byok_enabled && e.check_host("anything.example").is_ok());
        let e = Effective::of(vec![
            ("A".into(), p(true, &["api.openai.com", "*.anthropic.com"])),
            ("B".into(), p(true, &["api.anthropic.com"])),
        ]);
        assert!(e.byok_enabled);
        assert!(e.check_host("api.anthropic.com").is_ok());
        assert_eq!(e.check_host("api.openai.com"), Err("B".into()));
        assert_eq!(e.check_host("evil.com"), Err("A".into()));
        let e = Effective::of(vec![
            ("A".into(), p(true, &[])),
            ("C".into(), p(false, &[])),
        ]);
        assert!(!e.byok_enabled);
        assert_eq!(e.disabled_by.as_deref(), Some("C"));
        assert!(host_allowed(
            "API.Anthropic.com",
            &["*.anthropic.com".into()]
        ));
        assert!(!host_allowed(
            "anthropic.com.evil.io",
            &["*.anthropic.com".into()]
        ));
        assert!(!host_allowed(
            "notanthropic.com",
            &["*.anthropic.com".into()]
        ));
        assert!(host_allowed("::1", &["[::1]".into()]));
    }
}
