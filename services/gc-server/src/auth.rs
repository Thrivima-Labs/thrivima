//! Authentication: password hashing, session cookies, bearer tokens and the
//! request extractors handlers use.

use crate::error::{ApiError, ApiResult};
use crate::store::users::{self, User};
use crate::AppState;
use argon2::password_hash::{phc::PasswordHash, PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::request::Parts;
use axum::http::HeaderMap;
use std::net::SocketAddr;

pub const COOKIE_NAME: &str = "gc_session";

pub async fn hash_password(password: String) -> ApiResult<String> {
    tokio::task::spawn_blocking(move || {
        Argon2::default()
            .hash_password(password.as_bytes())
            .map(|h| h.to_string())
            .map_err(ApiError::internal)
    })
    .await
    .map_err(ApiError::internal)?
}

pub async fn verify_password(password: String, hash: String) -> bool {
    tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash)
            .map(|h| {
                Argon2::default()
                    .verify_password(password.as_bytes(), &h)
                    .is_ok()
            })
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

/// Spend the same work as a real verification so unknown emails cannot be
/// told apart from wrong passwords by response time.
pub async fn verify_dummy(password: String) {
    static DUMMY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let _ = tokio::task::spawn_blocking(move || {
        let hash = DUMMY.get_or_init(|| {
            Argon2::default()
                .hash_password(b"graphicad-dummy-password")
                .map(|h| h.to_string())
                .unwrap_or_default()
        });
        if let Ok(h) = PasswordHash::new(hash) {
            let _ = Argon2::default().verify_password(password.as_bytes(), &h);
        }
    })
    .await;
}

pub fn session_cookie(token: &str, max_age_secs: i64, secure: bool) -> String {
    format!(
        "{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_secs}{}",
        if secure { "; Secure" } else { "" }
    )
}

pub fn clear_cookie(secure: bool) -> String {
    session_cookie("", 0, secure)
}

pub fn cookie_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE_NAME)
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn bearer_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get(AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

/// Resolve a raw token to its user.
pub async fn authenticate(st: &AppState, token: String) -> ApiResult<Option<AuthUser>> {
    let plugin = st.plugin.clone();
    let found = st
        .db
        .call(move |c| {
            users::authenticate_with(c, &token, |c, uid| {
                match plugin.check_account_active(c, uid) {
                    Ok(()) => Ok(true),
                    Err(ApiError::Forbidden(_)) => Ok(false),
                    Err(e) => Err(e),
                }
            })
        })
        .await?;
    Ok(found.map(|(user, token_id, kind)| AuthUser {
        user,
        token_id,
        token_kind: kind,
    }))
}

/// The authenticated caller (cookie `gc_session` or `Authorization: Bearer`).
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user: User,
    pub token_id: String,
    pub token_kind: String,
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, ApiError> {
        if let Some(u) = parts.extensions.get::<AuthUser>() {
            return Ok(u.clone());
        }
        let token = bearer_token(&parts.headers)
            .or_else(|| cookie_token(&parts.headers))
            .ok_or(ApiError::Unauthorized)?;
        let user = authenticate(st, token)
            .await?
            .ok_or(ApiError::Unauthorized)?;
        parts.extensions.insert(user.clone());
        Ok(user)
    }
}

/// Client IP for the audit log.
#[derive(Debug, Clone)]
pub struct ClientIp(pub String);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        Ok(ClientIp(client_ip(parts, &st.proxy)))
    }
}

/// The client's address for rate limits and the audit log: the TCP peer, or
/// with `GC_TRUST_PROXY` what a trusted proxy says (src/proxy.rs).
pub fn client_ip(parts: &Parts, proxy: &crate::proxy::ProxyTrust) -> String {
    let peer = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    proxy.client_ip(&parts.headers, peer)
}

/// Strict validation for a `Host` / `X-Forwarded-Host` header value: must be a
/// bare `host[:port]` authority with no userinfo, path, query, fragment, or
/// whitespace/control characters.
fn valid_host(h: &str) -> bool {
    if h.is_empty()
        || h.len() > 255
        || h.bytes()
            .any(|b| b <= 0x20 || b >= 0x7f || matches!(b, b'@' | b'/' | b'\\' | b'?' | b'#'))
    {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(&format!("http://{h}/")) else {
        return false;
    };
    url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
}

/// The app's public base URL (no trailing slash): `--public-url`, else
/// derived from the request. `X-Forwarded-*` headers are honored ONLY when
/// `peer` is verified against `st.proxy` (`GC_TRUST_PROXY` + `GC_TRUSTED_PROXIES`).
pub fn public_base_for(
    st: &AppState,
    headers: &HeaderMap,
    peer: Option<std::net::IpAddr>,
) -> String {
    if let Some(u) = st.config.public_url.as_deref().filter(|u| !u.is_empty()) {
        return u.trim_end_matches('/').to_string();
    }
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let trust_fwd = st.proxy.trusts_peer(peer);
    let forwarded = |name: &str| trust_fwd.then(|| header(name)).flatten();
    let proto = forwarded("x-forwarded-proto")
        .map(|p| p.to_ascii_lowercase())
        .filter(|p| p == "http" || p == "https")
        .unwrap_or_else(|| {
            if st.config.secure_cookies {
                "https".into()
            } else {
                "http".into()
            }
        });
    let host = forwarded("x-forwarded-host")
        .filter(|h| valid_host(h))
        .or_else(|| header("host").filter(|h| valid_host(h)))
        .unwrap_or_else(|| st.config.bind.to_string());
    format!("{proto}://{host}")
}

/// The app's public base URL without peer context (`X-Forwarded-*` is never
/// trusted without a verified proxy peer). Prefer [`PublicBase`] in handlers.
pub fn public_base(st: &AppState, headers: &HeaderMap) -> String {
    public_base_for(st, headers, None)
}

/// Verified public base URL extracted from request peer + headers + `GC_PUBLIC_URL`.
#[derive(Debug, Clone)]
pub struct PublicBase(pub String);

impl FromRequestParts<AppState> for PublicBase {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip());
        Ok(PublicBase(public_base_for(st, &parts.headers, peer)))
    }
}

/// Authenticated user plus request context.
#[derive(Debug, Clone)]
pub struct Ctx {
    pub user: User,
    pub token_id: String,
    pub token_kind: String,
    pub ip: String,
}

impl Ctx {
    pub fn uid(&self) -> &str {
        &self.user.id
    }
}

impl FromRequestParts<AppState> for Ctx {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, ApiError> {
        let a = AuthUser::from_request_parts(parts, st).await?;
        Ok(Ctx {
            user: a.user,
            token_id: a.token_id,
            token_kind: a.token_kind,
            ip: client_ip(parts, &st.proxy),
        })
    }
}
