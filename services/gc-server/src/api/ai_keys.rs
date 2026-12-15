//! Model-provider keys saved to the user's account (BYOK), so they survive
//! logout and follow the user to other devices. docs/security/byok.md has
//! the threat model.
//!
//! - `PUT /api/ai/keys` saves (write-only), `GET` lists metadata,
//!   `DELETE /api/ai/keys/{id}` revokes, `POST …/{id}/test` checks the key
//!   upstream. No response, error or audit entry carries a key.
//! - `/api/ai/chat` without `api_key` uses the saved key for the request's
//!   `provider` (or `key_id`), and only with the origin it was saved for, so
//!   a script in the browser can use the key but cannot read it or send it to
//!   another host. A key in the request wins for that request and is not saved.
//! - `GET /api/ai/policy` is the caller's effective org policy;
//!   `GET|PUT /api/orgs/{org}/ai-policy` is one org's (admins change it).

use super::ai::{self, ChatReq, Dialect};
use super::{audit, Body};
use crate::ai_vault::{self, KeyVault, VaultError};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::state::{Limit, RateLimiter};
use crate::store::ai_keys::{self, Effective, KeyMeta, NewKey, Policy, SealedKey};
use crate::store::{orgs, Db};
use crate::util::new_id;
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use zeroize::{Zeroize, Zeroizing};

pub const DEFAULT_LABEL: &str = "default";
const MAX_KEY_LEN: usize = 4096;
const MAX_HOSTS: usize = 50;

/// Saves, revokes and tests per user per minute.
fn limiter(st: &AppState) -> RateLimiter {
    RateLimiter::new(
        st.state.clone(),
        "ai.keys",
        Limit::new(30, Duration::from_secs(60)),
    )
}

#[derive(Deserialize)]
pub struct PutKeyReq {
    pub provider: String,
    #[serde(default)]
    pub label: Option<String>,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
}

#[derive(Deserialize)]
pub struct PatchKeyReq {
    #[serde(default)]
    pub workspace_id: Option<String>,
}

#[derive(Default, Deserialize)]
pub struct TestKeyReq {
    #[serde(default)]
    pub workspace_id: Option<String>,
}

impl Drop for PutKeyReq {
    fn drop(&mut self) {
        self.api_key.zeroize();
    }
}

fn check_provider(p: &str) -> ApiResult<String> {
    let p = p.trim().to_ascii_lowercase();
    let ok = !p.is_empty()
        && p.len() <= 40
        && p.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if !ok {
        return Err(ApiError::bad(
            "provider must be a preset id such as openai or anthropic, or custom",
        ));
    }
    Ok(p)
}

fn check_label(l: Option<&str>) -> ApiResult<String> {
    let l = l
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_LABEL);
    if l.chars().count() > 60 || l.chars().any(char::is_control) {
        return Err(ApiError::bad("label must be at most 60 characters"));
    }
    Ok(l.to_string())
}

/// Messages name the problem, never the key.
fn check_key(k: &str) -> ApiResult<()> {
    if k.is_empty() {
        return Err(ApiError::bad("api_key is required"));
    }
    if k.len() > MAX_KEY_LEN {
        return Err(ApiError::bad("api_key is too long"));
    }
    // It goes in an HTTP header upstream.
    if !k.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return Err(ApiError::bad(
            "api_key may only contain visible ASCII characters (no spaces)",
        ));
    }
    Ok(())
}

pub async fn list(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<Vec<KeyMeta>>> {
    let uid = a.user.id;
    let keys = st.db.call(move |c| ai_keys::list(c, &uid)).await?;
    Ok(Json(
        keys.into_iter()
            .filter(|k| st.plugin.visible_ai_provider(&k.provider))
            .collect(),
    ))
}

pub async fn put(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<PutKeyReq>,
) -> ApiResult<Json<KeyMeta>> {
    limiter(&st).check(ctx.uid()).await?;
    let provider = check_provider(&req.provider)?;
    let label = check_label(req.label.as_deref())?;
    let base = ai::parse_base(&req.base_url, ai::Egress::of(&st))?;
    let model = req.model.trim().to_string();
    if model.is_empty() || model.len() > 200 {
        return Err(ApiError::bad("model is required (at most 200 characters)"));
    }
    let key = Zeroizing::new(req.api_key.trim().to_string());
    check_key(&key)?;
    let workspace_id = ai::workspace_header(req.workspace_id.as_deref())?;
    enforce(&effective(&st, ctx.uid()).await?, &base)?;

    let id = new_id();
    let uid = ctx.uid().to_string();
    let sealed = st.ai_keys.seal(&key, &ai_vault::aad(&uid, &provider, &id));
    let fingerprint = ai_vault::fingerprint(&key);
    let last4 = ai_vault::last4(&key);
    drop(key);
    let base_url = base.as_str().trim_end_matches('/').to_string();
    let (meta, replaced) = {
        let (uid, provider, label, base_url, model, workspace_id, fingerprint) = (
            uid.clone(),
            provider.clone(),
            label.clone(),
            base_url.clone(),
            model.clone(),
            workspace_id.clone(),
            fingerprint.clone(),
        );
        st.db
            .call(move |c| {
                let tx = c.transaction()?;
                let out = ai_keys::replace(
                    &tx,
                    NewKey {
                        id: &id,
                        user_id: &uid,
                        provider: &provider,
                        label: &label,
                        base_url: &base_url,
                        model: &model,
                        workspace_id: workspace_id.as_deref(),
                        sealed: &sealed,
                        fingerprint: &fingerprint,
                        last4: &last4,
                    },
                )?;
                tx.commit()?;
                Ok(out)
            })
            .await?
    };
    audit(
        &st,
        None,
        Some(uid),
        "ai_key.save",
        "ai_key",
        Some(meta.id.clone()),
        &ctx.ip,
        json!({
            "provider": provider,
            "label": label,
            "host": base.host_str(),
            "fingerprint": fingerprint,
            "replaced": replaced,
        }),
    )
    .await?;
    Ok(Json(meta))
}

/// Update non-secret metadata on a saved key (currently its optional Anthropic workspace ID).
pub async fn patch(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<PatchKeyReq>,
) -> ApiResult<Json<KeyMeta>> {
    limiter(&st).check(ctx.uid()).await?;
    let workspace_id = ai::workspace_header(req.workspace_id.as_deref())?;
    let uid = ctx.uid().to_string();
    let kid = id.clone();
    let ws = workspace_id.clone();
    let meta = st
        .db
        .call(move |c| ai_keys::set_workspace_id(c, &uid, &kid, ws.as_deref()))
        .await?
        .ok_or_else(|| ApiError::not_found("key"))?;
    audit(
        &st,
        None,
        Some(ctx.uid().to_string()),
        "ai_key.update",
        "ai_key",
        Some(id),
        &ctx.ip,
        json!({ "provider": meta.provider, "label": meta.label, "workspace_id": workspace_id }),
    )
    .await?;
    Ok(Json(meta))
}

pub async fn delete(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    limiter(&st).check(ctx.uid()).await?;
    let uid = ctx.uid().to_string();
    let kid = id.clone();
    let gone = st
        .db
        .call(move |c| ai_keys::revoke(c, &uid, &kid))
        .await?
        .ok_or_else(|| ApiError::not_found("key"))?;
    audit(
        &st,
        None,
        Some(ctx.uid().to_string()),
        "ai_key.revoke",
        "ai_key",
        Some(id),
        &ctx.ip,
        json!({ "provider": gone.provider, "label": gone.label, "fingerprint": gone.fingerprint }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Serialize)]
pub struct TestResult {
    pub ok: bool,
    /// The host's HTTP status, when it answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub message: String,
}

/// Decrypt the key and list the host's models (OpenRouter: read the key's
/// own record): cheap, and refused with a bad key on every provider this app
/// presets.
pub async fn test(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    body: Option<Json<TestKeyReq>>,
) -> ApiResult<Json<TestResult>> {
    limiter(&st).check(ctx.uid()).await?;
    let uid = ctx.uid().to_string();
    let kid = id.clone();
    let found = st
        .db
        .call(move |c| ai_keys::get(c, &uid, &kid))
        .await?
        .ok_or_else(|| ApiError::not_found("key"))?;
    let workspace_id = match body.and_then(|b| b.0.workspace_id) {
        Some(ws) => ai::workspace_header(Some(&ws))?,
        None => ai::workspace_header(found.meta.workspace_id.as_deref())?,
    };
    let egress = ai::Egress::of(&st);
    let base = ai::parse_base(&found.meta.base_url, egress)?;
    enforce(&effective(&st, ctx.uid()).await?, &base)?;
    let key = open(&st.ai_keys, &found)?;
    let result = probe(
        &base,
        &key,
        &found.meta.provider,
        workspace_id.as_deref(),
        egress,
    )
    .await;
    drop(key);
    audit(
        &st,
        None,
        Some(ctx.uid().to_string()),
        "ai_key.test",
        "ai_key",
        Some(id),
        &ctx.ip,
        json!({ "provider": found.meta.provider, "ok": result.ok, "status": result.status }),
    )
    .await?;
    Ok(Json(result))
}

/// Where a key is tried. OpenRouter lists its models to anyone, so a wrong
/// key would pass there: its `/key` endpoint answers only a valid one.
fn probe_url(base: &reqwest::Url, dialect: Dialect) -> String {
    if dialect == Dialect::OpenAi && ai::is_openrouter(base) {
        let s = base.as_str().trim_end_matches('/');
        let s = s.strip_suffix("/chat/completions").unwrap_or(s);
        return if s.ends_with("/v1") {
            format!("{s}/key")
        } else {
            format!("{s}/api/v1/key")
        };
    }
    models_url(base, dialect)
}

/// "The key works.", with what OpenRouter says is left of the key's credit
/// limit when it has one.
fn works_message(base: &reqwest::Url, body: &str) -> String {
    let left = ai::is_openrouter(base)
        .then(|| serde_json::from_str::<serde_json::Value>(body).ok())
        .flatten()
        .and_then(|v| v.pointer("/data/limit_remaining").and_then(|x| x.as_f64()));
    match left {
        Some(n) => format!("The key works. OpenRouter reports {n:.2} credits left on its limit."),
        None => "The key works.".into(),
    }
}

fn models_url(base: &reqwest::Url, dialect: Dialect) -> String {
    match dialect {
        Dialect::Anthropic => {
            let m = super::ai_anthropic::messages_url(base);
            format!("{}/models", m.trim_end_matches("/messages"))
        }
        Dialect::OpenAi => {
            let s = base.as_str().trim_end_matches('/');
            let s = s.strip_suffix("/chat/completions").unwrap_or(s);
            if s.ends_with("/v1") || s.ends_with("/openai") {
                format!("{s}/models")
            } else {
                format!("{s}/v1/models")
            }
        }
    }
}

async fn probe(
    base: &reqwest::Url,
    key: &str,
    provider: &str,
    workspace_id: Option<&str>,
    egress: ai::Egress,
) -> TestResult {
    let dialect = ai::dialect_for(base, (provider == "anthropic").then_some("anthropic"))
        .unwrap_or(Dialect::OpenAi);
    let http = match ai::vetted_client(base, false, egress).await {
        Ok(http) => http,
        Err(e) => {
            return TestResult {
                ok: false,
                status: None,
                message: e.to_string(),
            }
        }
    };
    let mut b = http.get(probe_url(base, dialect));
    b = match dialect {
        Dialect::Anthropic => b
            .header("x-api-key", key)
            .header("anthropic-version", super::ai_anthropic::API_VERSION),
        Dialect::OpenAi => b.bearer_auth(key),
    };
    if let Some(ws) = workspace_id {
        b = b.header("anthropic-workspace-id", ws);
    }
    match b.timeout(Duration::from_secs(20)).send().await {
        Err(_) => TestResult {
            ok: false,
            status: None,
            message: "the model host did not respond".into(),
        },
        Ok(r) if r.status().is_success() => {
            let status = r.status().as_u16();
            let text = r.text().await.unwrap_or_default();
            TestResult {
                ok: true,
                status: Some(status),
                message: works_message(base, &text),
            }
        }
        Ok(r) => {
            let status = r.status().as_u16();
            let text = r.text().await.unwrap_or_default();
            TestResult {
                ok: false,
                status: Some(status),
                message: ai_vault::redact(&ai::upstream_message(&text), key),
            }
        }
    }
}

// ------------------------------------------------------------------ use in chat

pub fn open(vault: &KeyVault, k: &SealedKey) -> ApiResult<Zeroizing<String>> {
    vault
        .open(
            &k.sealed,
            &ai_vault::aad(&k.user_id, &k.meta.provider, &k.meta.id),
        )
        .map_err(|e| {
            // The key id and the reason only: nothing from the row's secret.
            tracing::warn!(key_id = %k.meta.id, error = %e, "a saved AI key could not be opened");
            match e {
                VaultError::UnknownMasterKey | VaultError::Decrypt => ApiError::conflict(format!(
                    "your saved {} key can no longer be unlocked (the server's AI master key changed): \
                     save it again in the Assistant's settings",
                    k.meta.provider
                )),
                other => ApiError::internal(other),
            }
        })
}

/// Fill in `req.api_key` (and an empty `req.base_url`) from the caller's
/// saved key when the request carries none. Returns the saved key used.
///
/// A key in the request wins and is used for that request only. A saved key
/// is only sent to the origin it was saved with.
pub(crate) async fn resolve(
    st: &AppState,
    user_id: &str,
    req: &mut ChatReq,
) -> ApiResult<Option<KeyMeta>> {
    if !req.api_key.trim().is_empty() {
        return Ok(None);
    }
    let by_id = req
        .key_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let provider = match req
        .provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => Some(check_provider(p)?),
        None => None,
    };
    if by_id.is_none() && provider.is_none() {
        return Ok(None);
    }
    let label = check_label(req.key_label.as_deref())?;
    let uid = user_id.to_string();
    let p2 = provider.clone();
    let found = st
        .db
        .call(move |c| match (by_id, p2) {
            (Some(id), _) => ai_keys::get(c, &uid, &id),
            (None, Some(p)) => ai_keys::find(c, &uid, &p, &label),
            (None, None) => Ok(None),
        })
        .await?
        .ok_or_else(|| {
            ApiError::bad(format!(
                "no saved key for {}: add one in the Assistant's settings",
                provider.as_deref().unwrap_or("that provider")
            ))
        })?;
    let egress = ai::Egress::of(st);
    let saved = ai::parse_base(&found.meta.base_url, egress)?;
    if req.base_url.trim().is_empty() {
        req.base_url = found.meta.base_url.clone();
    } else if ai::parse_base(&req.base_url, egress)?.origin() != saved.origin() {
        return Err(ApiError::bad(format!(
            "this saved key is only sent to {}; save a key for the new host",
            saved.origin().ascii_serialization()
        )));
    }
    req.api_key = open(&st.ai_keys, &found)?;
    if req
        .workspace_id
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        if let Some(ws) = &found.meta.workspace_id {
            req.workspace_id = Some(ws.clone());
        }
    }
    let kid = found.meta.id.clone();
    // Best effort: a failed timestamp must not fail the chat.
    let _ = st.db.call(move |c| ai_keys::touch(c, &kid)).await;
    Ok(Some(found.meta))
}

/// The caller's combined org policy.
pub async fn effective(st: &AppState, user_id: &str) -> ApiResult<Effective> {
    let uid = user_id.to_string();
    Ok(Effective::of(
        st.db
            .call(move |c| ai_keys::policies_for_user(c, &uid))
            .await?,
    ))
}

/// Refuse when an org the caller belongs to turned BYOK off, or does not
/// allow this host.
pub fn enforce(eff: &Effective, base: &reqwest::Url) -> ApiResult<()> {
    if let Some(org) = &eff.disabled_by {
        return Err(ApiError::forbidden(format!(
            "{org} has turned off using your own AI provider keys"
        )));
    }
    let host = base.host_str().unwrap_or("");
    eff.check_host(host)
        .map_err(|org| ApiError::forbidden(format!("{org} does not allow AI requests to {host}")))
}

pub async fn my_policy(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<Effective>> {
    Ok(Json(effective(&st, &a.user.id).await?))
}

// ------------------------------------------------------------------ org policy

pub async fn get_org_policy(
    State(st): State<AppState>,
    a: AuthUser,
    Path(org_id): Path<String>,
) -> ApiResult<Json<Policy>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                orgs::member_role(c, &org_id, &uid)?
                    .ok_or_else(|| ApiError::not_found("organization"))?;
                ai_keys::get_policy(c, &org_id)
            })
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct PolicyReq {
    pub byok_enabled: bool,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
}

fn check_hosts(hosts: &[String]) -> ApiResult<Vec<String>> {
    if hosts.len() > MAX_HOSTS {
        return Err(ApiError::bad(format!("at most {MAX_HOSTS} allowed hosts")));
    }
    let mut out: Vec<String> = Vec::new();
    for h in hosts {
        let h = h.trim().to_ascii_lowercase();
        if h.is_empty() {
            continue;
        }
        let bare = h.strip_prefix("*.").unwrap_or(&h);
        let ok = h.len() <= 253
            && !bare.is_empty()
            && bare
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'));
        if !ok {
            return Err(ApiError::bad(format!(
                "`{h}` is not a host name (use api.example.com or *.example.com)"
            )));
        }
        if !out.contains(&h) {
            out.push(h);
        }
    }
    Ok(out)
}

/// Admins only. Turning BYOK off keeps every saved key: it only refuses
/// their use (and new saves) while it is off.
pub async fn put_org_policy(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
    Body(req): Body<PolicyReq>,
) -> ApiResult<Json<Policy>> {
    let policy = Policy {
        byok_enabled: req.byok_enabled,
        allowed_hosts: check_hosts(&req.allowed_hosts)?,
    };
    let uid = ctx.uid().to_string();
    let (oid, p) = (org_id.clone(), policy.clone());
    st.db
        .call(move |c| {
            let role = orgs::member_role(c, &oid, &uid)?
                .ok_or_else(|| ApiError::not_found("organization"))?;
            if !role.is_admin() {
                return Err(ApiError::forbidden("organization admin role required"));
            }
            ai_keys::set_policy(c, &oid, &p, &uid)
        })
        .await?;
    audit(
        &st,
        Some(org_id.clone()),
        Some(ctx.uid().to_string()),
        "org.ai_policy.update",
        "org",
        Some(org_id),
        &ctx.ip,
        json!({ "byok_enabled": policy.byok_enabled, "allowed_hosts": policy.allowed_hosts }),
    )
    .await?;
    Ok(Json(policy))
}

// ------------------------------------------------------------------ startup

/// During a master-key rotation (`GC_AI_MASTER_KEY_PREVIOUS` set), re-seal
/// every key sealed with the previous master key; and warn about keys no
/// configured master key can open (the master key was lost or changed).
pub async fn reseal_previous(db: &Db, vault: &Arc<KeyVault>) -> ApiResult<()> {
    let v = vault.clone();
    let (resealed, failed, orphaned) = db
        .call(move |c| {
            let (mut resealed, mut failed) = (0usize, 0usize);
            if let Some(prev) = v.previous_id().map(str::to_string) {
                let tx = c.transaction()?;
                for k in ai_keys::sealed_with(&tx, &prev)? {
                    let aad = ai_vault::aad(&k.user_id, &k.meta.provider, &k.meta.id);
                    match v.open(&k.sealed, &aad) {
                        Ok(pt) => {
                            ai_keys::reseal(&tx, &k.meta.id, &v.seal(&pt, &aad))?;
                            resealed += 1;
                        }
                        Err(_) => failed += 1,
                    }
                }
                tx.commit()?;
            }
            let orphaned: i64 = c.query_row(
                "SELECT COUNT(*) FROM ai_provider_keys
                 WHERE revoked_at IS NULL AND master_key_id <> ?1 AND master_key_id <> ?2",
                rusqlite::params![v.current_id(), v.previous_id().unwrap_or("")],
                |r| r.get(0),
            )?;
            Ok((resealed, failed, orphaned))
        })
        .await?;
    if resealed > 0 || failed > 0 {
        tracing::info!(
            resealed,
            failed,
            "saved AI provider keys re-sealed with the current master key; \
             GC_AI_MASTER_KEY_PREVIOUS can be removed"
        );
    }
    if orphaned > 0 {
        tracing::warn!(
            count = orphaned,
            "saved AI provider keys were sealed with a master key this server does not have \
             (GC_AI_MASTER_KEY or the secret key changed); their owners must save them again"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_urls() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert_eq!(
            models_url(&u("https://api.openai.com/v1"), Dialect::OpenAi),
            "https://api.openai.com/v1/models"
        );
        assert_eq!(
            models_url(&u("https://api.deepseek.com"), Dialect::OpenAi),
            "https://api.deepseek.com/v1/models"
        );
        assert_eq!(
            models_url(
                &u("https://generativelanguage.googleapis.com/v1beta/openai"),
                Dialect::OpenAi
            ),
            "https://generativelanguage.googleapis.com/v1beta/openai/models"
        );
        assert_eq!(
            models_url(&u("https://api.anthropic.com/v1"), Dialect::Anthropic),
            "https://api.anthropic.com/v1/models"
        );
    }

    #[test]
    fn openrouter_keys_are_tried_on_their_own_record() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert_eq!(
            probe_url(&u("https://openrouter.ai/api/v1"), Dialect::OpenAi),
            "https://openrouter.ai/api/v1/key"
        );
        assert_eq!(
            probe_url(
                &u("https://openrouter.ai/api/v1/chat/completions"),
                Dialect::OpenAi
            ),
            "https://openrouter.ai/api/v1/key"
        );
        assert_eq!(
            probe_url(&u("https://openrouter.ai"), Dialect::OpenAi),
            "https://openrouter.ai/api/v1/key"
        );
        // Everyone else: the model list, as before.
        assert_eq!(
            probe_url(&u("https://api.openai.com/v1"), Dialect::OpenAi),
            "https://api.openai.com/v1/models"
        );
        let or = u("https://openrouter.ai/api/v1");
        assert_eq!(
            works_message(
                &or,
                r#"{"data":{"label":"sk-or-v1-abc...","limit":10,"limit_remaining":7.5,"usage":2.5}}"#
            ),
            "The key works. OpenRouter reports 7.50 credits left on its limit."
        );
        assert_eq!(
            works_message(&or, r#"{"data":{"limit":null,"limit_remaining":null}}"#),
            "The key works."
        );
        assert_eq!(
            works_message(
                &u("https://api.openai.com/v1"),
                r#"{"data":{"limit_remaining":3}}"#
            ),
            "The key works."
        );
    }

    #[test]
    fn validation_messages_never_echo_the_key() {
        let key = "sk with spaces 1234567890";
        let e = check_key(key).unwrap_err().to_string();
        assert!(!e.contains("1234567890"));
        assert!(check_key("sk-ok-123").is_ok());
        assert!(check_provider("OpenAI").is_ok());
        assert!(check_provider("../x").is_err());
        assert_eq!(check_label(None).unwrap(), "default");
        assert!(check_hosts(&["api.openai.com".into(), "*.anthropic.com".into()]).is_ok());
        assert!(check_hosts(&["openrouter.ai".into()]).is_ok());
        assert_eq!(check_provider("openrouter").unwrap(), "openrouter");
        assert!(check_hosts(&["https://x.com/".into()]).is_err());
    }
}
