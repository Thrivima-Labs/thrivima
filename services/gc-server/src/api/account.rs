//! Registration, login/logout, current user, personal API tokens, user search.

use super::{audit, Body, Q};
use crate::auth::{self, AuthUser, ClientIp, Ctx, PublicBase};
use crate::error::{ApiError, ApiResult};
use crate::perm::OrgRole;
use crate::state::{Limit, RateLimiter};
use crate::store::users::{self, TokenInfo, User, KIND_API, KIND_SESSION};
use crate::store::{orgs, orgs::Org};
use crate::util::{now_ms, validate_name};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::header::SET_COOKIE;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

/// The time the per-IP registration ceiling (`CloudPlugin::signups_per_ip`) is
/// for. It protects Argon2 CPU and email enumeration without interfering with
/// normal sign-ups or test fixtures.
const REGISTER_WINDOW: Duration = Duration::from_secs(900);

#[derive(Deserialize)]
pub struct RegisterReq {
    pub name: String,
    pub email: String,
    pub password: String,
    /// Optional single-use invite token from an invitation link (`?invite=...`).
    #[serde(default)]
    pub invite_token: Option<String>,
}

#[derive(Serialize)]
pub struct AuthResp {
    pub user: User,
    /// Session token (also set as the `gc_session` cookie); usable as a bearer token.
    pub token: String,
    pub orgs: Vec<Org>,
    /// New recovery codes, when this sign-in also finished a two-step
    /// verification setup the user's organization required (shown once).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_codes: Option<Vec<String>>,
    /// Recovery codes left, when this sign-in spent one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_codes_left: Option<i64>,
}

pub fn normalize_email(e: &str) -> ApiResult<String> {
    let e = e.trim().to_lowercase();
    let valid = e.len() <= 254
        && e.split_once('@')
            .is_some_and(|(l, d)| !l.is_empty() && d.contains('.') && !d.starts_with('.'));
    if !valid {
        return Err(ApiError::bad("invalid email address"));
    }
    Ok(e)
}

fn with_cookie(st: &AppState, status: StatusCode, token: &str, body: AuthResp) -> Response {
    (status, [(SET_COOKIE, login_cookie(st, token))], Json(body)).into_response()
}

pub fn login_cookie(st: &AppState, token: &str) -> String {
    auth::session_cookie(
        token,
        st.config.session_ttl_days * 86_400,
        st.config.secure_cookies,
    )
}

pub async fn register(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(req): Body<RegisterReq>,
) -> ApiResult<Response> {
    let plugin = st.plugin.clone();
    let per_ip = st.db.call(move |c| plugin.signups_per_ip(c)).await?;
    RateLimiter::new(
        st.state.clone(),
        "register",
        Limit::new(per_ip, REGISTER_WINDOW),
    )
    // A raised limit starts afresh; an address already at the old one would
    // otherwise wait out the hour all the same.
    .check(&format!("{per_ip}/{}", crate::proxy::address_key(&ip)))
    .await?;
    let name = validate_name("name", &req.name, 100)?;
    let email = normalize_email(&req.email)?;
    if req.password.chars().count() < 8 {
        return Err(ApiError::bad("password must be at least 8 characters"));
    }
    if req.password.len() > 1024 {
        return Err(ApiError::bad("password is too long"));
    }
    let e2 = email.clone();
    let plugin = st.plugin.clone();
    st.db
        .call(move |c| plugin.check_sso_enforcement(c, &e2))
        .await?;
    let hash = auth::hash_password(req.password).await?;
    let invite_token = req
        .invite_token
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());
    let ttl_ms = st.config.session_ttl_days * 86_400_000;
    let (user, token, org_list) = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let user = users::create(&tx, &name, &email, &hash)?;
            // The very first account bootstraps the installation.
            if users::count(&tx)? == 1 {
                orgs::create(&tx, "Default organization", &user.id)?;
            }
            if let Some(tok) = &invite_token {
                if orgs::accept_invite_by_token(&tx, &user.id, &email, tok)?.is_none() {
                    return Err(ApiError::bad("invalid or expired invite token"));
                }
            }
            // Self-serve sign-ups without an accepted invite get a personal workspace.
            if orgs::list_for_user(&tx, &user.id)?.is_empty() {
                orgs::create(&tx, &format!("{name}'s workspace"), &user.id)?;
            }
            let (_, token) =
                users::create_token(&tx, &user.id, KIND_SESSION, None, Some(now_ms() + ttl_ms))?;
            let org_list = orgs::list_for_user(&tx, &user.id)?;
            tx.commit()?;
            Ok((user, token, org_list))
        })
        .await?;
    audit(
        &st,
        None,
        Some(user.id.clone()),
        "user.register",
        "user",
        Some(user.id.clone()),
        &ip,
        json!({ "email": user.email }),
    )
    .await?;
    Ok(with_cookie(
        &st,
        StatusCode::CREATED,
        &token.clone(),
        AuthResp {
            user,
            token,
            orgs: org_list,
            recovery_codes: None,
            recovery_codes_left: None,
        },
    ))
}

#[derive(Deserialize)]
pub struct LoginReq {
    pub email: String,
    pub password: String,
}

pub async fn login(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(req): Body<LoginReq>,
) -> ApiResult<Response> {
    let email = req.email.trim().to_lowercase();
    let limit_key = format!("login|{ip}|{email}");
    let limited = st.login_limiter.check(&limit_key).await;
    if let Err(ApiError::TooManyRequests { retry_after_secs }) = limited {
        audit(
            &st,
            None,
            None,
            "login.rate_limited",
            "user",
            None,
            &ip,
            json!({ "email": email }),
        )
        .await?;
        return Err(ApiError::TooManyRequests { retry_after_secs });
    }
    limited?;
    let e2 = email.clone();
    let plugin = st.plugin.clone();
    let found = st
        .db
        .call(move |c| {
            plugin.check_sso_enforcement(c, &e2)?;
            users::by_email(c, &e2)
        })
        .await;
    if let Err(ApiError::Forbidden(m)) = &found {
        audit(
            &st,
            None,
            None,
            "login.sso_required",
            "user",
            None,
            &ip,
            json!({ "email": email }),
        )
        .await?;
        return Err(ApiError::Forbidden(m.clone()));
    }
    let Some((user, hash)) = found? else {
        audit(
            &st,
            None,
            None,
            "login.failed",
            "user",
            None,
            &ip,
            json!({ "email": email, "reason": "no_account" }),
        )
        .await?;
        no_account(&st, &ip).await?;
        return Err(ApiError::NoAccount);
    };
    // Made by single sign-on or SCIM: there is no password to be wrong.
    if hash == users::NO_PASSWORD {
        return Err(ApiError::forbidden(
            "this account signs in with single sign-on; use Sign in with SSO",
        ));
    }
    if !auth::verify_password(req.password, hash).await {
        audit(
            &st,
            None,
            Some(user.id.clone()),
            "login.failed",
            "user",
            Some(user.id.clone()),
            &ip,
            json!({ "email": email, "reason": "wrong_password" }),
        )
        .await?;
        return Err(ApiError::WrongPassword);
    }
    st.login_limiter.reset(&limit_key).await?;
    // Only after the password check, so it cannot be used to probe accounts.
    let uid = user.id.clone();
    let plugin = st.plugin.clone();
    if let Err(err) = st
        .db
        .call(move |c| plugin.check_account_active(c, &uid))
        .await
    {
        if matches!(err, ApiError::Forbidden(_)) {
            audit(
                &st,
                None,
                Some(user.id.clone()),
                "login.disabled",
                "user",
                Some(user.id.clone()),
                &ip,
                json!({}),
            )
            .await?;
        }
        return Err(err);
    }
    // A second step when the account has one, or its organization requires one.
    if let Some(resp) = super::two_factor::challenge(&st, &user, &ip).await? {
        return Ok(resp);
    }
    issue_session(&st, user, &ip, json!({}), None, None).await
}

/// Start a session for a user who has passed every sign-in step: the
/// cookie, the `login` audit entry and the `AuthResp`.
pub async fn issue_session(
    st: &AppState,
    user: User,
    ip: &str,
    details: serde_json::Value,
    recovery_codes: Option<Vec<String>>,
    recovery_codes_left: Option<i64>,
) -> ApiResult<Response> {
    let ttl_ms = st.config.session_ttl_days * 86_400_000;
    let uid = user.id.clone();
    let (token, org_list) = st
        .db
        .call(move |c| {
            let (_, token) =
                users::create_token(c, &uid, KIND_SESSION, None, Some(now_ms() + ttl_ms))?;
            Ok((token, orgs::list_for_user(c, &uid)?))
        })
        .await?;
    let sole_org = (org_list.len() == 1).then(|| org_list[0].id.clone());
    audit(
        st,
        sole_org,
        Some(user.id.clone()),
        "login",
        "user",
        Some(user.id.clone()),
        ip,
        details,
    )
    .await?;
    Ok(with_cookie(
        st,
        StatusCode::OK,
        &token.clone(),
        AuthResp {
            user,
            token,
            orgs: org_list,
            recovery_codes,
            recovery_codes_left,
        },
    ))
}

pub async fn logout(State(st): State<AppState>, ctx: Ctx) -> ApiResult<Response> {
    if ctx.token_kind == KIND_SESSION {
        let (uid, tid) = (ctx.user.id.clone(), ctx.token_id.clone());
        st.db
            .call(move |c| users::delete_token(c, &uid, &tid))
            .await?;
    }
    audit(
        &st,
        None,
        Some(ctx.user.id.clone()),
        "logout",
        "user",
        Some(ctx.user.id.clone()),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(SET_COOKIE, auth::clear_cookie(st.config.secure_cookies))],
    )
        .into_response())
}

#[derive(Serialize)]
pub struct MeResp {
    pub user: User,
    pub orgs: Vec<Org>,
}

pub async fn me(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<MeResp>> {
    let uid = a.user.id.clone();
    let org_list = st.db.call(move |c| orgs::list_for_user(c, &uid)).await?;
    Ok(Json(MeResp {
        user: a.user,
        orgs: org_list,
    }))
}

pub async fn list_tokens(
    State(st): State<AppState>,
    a: AuthUser,
) -> ApiResult<Json<Vec<TokenInfo>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db.call(move |c| users::list_api_tokens(c, &uid)).await?,
    ))
}

#[derive(Deserialize)]
pub struct CreateTokenReq {
    pub name: String,
    pub expires_in_days: Option<i64>,
}

#[derive(Serialize)]
pub struct CreateTokenResp {
    pub token: TokenInfo,
    /// The raw token; shown only once.
    pub secret: String,
}

pub async fn create_token(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<CreateTokenReq>,
) -> ApiResult<(StatusCode, Json<CreateTokenResp>)> {
    let name = validate_name("token name", &req.name, 100)?;
    if req
        .expires_in_days
        .is_some_and(|d| !(1..=3650).contains(&d))
    {
        return Err(ApiError::bad("expires_in_days must be between 1 and 3650"));
    }
    let expires = req
        .expires_in_days
        .map(|d| now_ms().saturating_add(d.saturating_mul(86_400_000)));
    let uid = ctx.user.id.clone();
    let (token, secret) = st
        .db
        .call(move |c| users::create_token(c, &uid, KIND_API, Some(&name), expires))
        .await?;
    audit(
        &st,
        None,
        Some(ctx.user.id.clone()),
        "api_token.create",
        "token",
        Some(token.id.clone()),
        &ctx.ip,
        json!({ "name": token.name }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(CreateTokenResp { token, secret })))
}

pub async fn revoke_token(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let (uid, tid) = (ctx.user.id.clone(), id.clone());
    let deleted = st
        .db
        .call(move |c| {
            // Only API tokens are listed/revocable here; sessions end via logout.
            let is_api: bool = c.query_row(
                "SELECT EXISTS (SELECT 1 FROM tokens WHERE id = ?1 AND user_id = ?2 AND kind = 'api')",
                rusqlite::params![tid, uid],
                |r| r.get(0),
            )?;
            if !is_api {
                return Ok(false);
            }
            users::delete_token(c, &uid, &tid)
        })
        .await?;
    if !deleted {
        return Err(ApiError::not_found("token"));
    }
    audit(
        &st,
        None,
        Some(ctx.user.id.clone()),
        "api_token.revoke",
        "token",
        Some(id),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct SearchQ {
    #[serde(default)]
    pub q: String,
    pub limit: Option<i64>,
}

/// People who share an organization with the caller (for sharing and @mentions).
pub async fn search_users(
    State(st): State<AppState>,
    a: AuthUser,
    Q(q): Q<SearchQ>,
) -> ApiResult<Json<Vec<User>>> {
    let uid = a.user.id;
    let limit = q.limit.unwrap_or(20).clamp(1, 100);
    Ok(Json(
        st.db
            .call(move |c| users::search_colleagues(c, &uid, q.q.trim(), limit))
            .await?,
    ))
}

/// Is `role` assignable by someone with `by`? Only owners create owners.
pub fn can_assign(by: OrgRole, role: OrgRole) -> bool {
    by.is_admin() && (role != OrgRole::Owner || by == OrgRole::Owner)
}

// ------------------------------------------------------------------ password reset

const RESET_TTL_MS: i64 = 3_600_000;

#[derive(Deserialize)]
pub struct PasswordResetReq {
    pub email: String,
}

/// Counts a "no account uses this email" answer (sign-in or reset) against the
/// client IP: the plain answer helps someone who mistyped their address, and
/// this keeps it from being used to test many addresses (429 past the limit).
async fn no_account(st: &AppState, ip: &str) -> ApiResult<()> {
    st.login_limiter.check(&format!("no_account|{ip}")).await
}

/// Why no reset link was made, as the person asking is told.
enum NoReset {
    NoAccount,
    /// The email's organisation enforces SSO (its message says how to sign in).
    Sso(String),
    Disabled(String),
}

/// 204 when a reset link was made: emailed, or without email settings logged
/// at INFO. Otherwise it says why: 400 for a malformed address, 404
/// `no_account` (rate limited per client IP), 403 for an email that signs in
/// with SSO or a disabled account.
pub async fn password_reset(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    PublicBase(base): PublicBase,
    Body(req): Body<PasswordResetReq>,
) -> ApiResult<StatusCode> {
    let email = normalize_email(&req.email)?;
    st.login_limiter
        .check(&format!("reset|{ip}|{email}"))
        .await?;
    let e2 = email.clone();
    let plugin = st.plugin.clone();
    let issued = st
        .db
        .call(move |c| {
            let Some((user, hash)) = users::by_email(c, &e2)? else {
                return Ok(Err(NoReset::NoAccount));
            };
            // SSO-only / SCIM-only accounts have no local password to reset.
            if hash == users::NO_PASSWORD {
                return Ok(Err(NoReset::Sso(
                    "this account signs in with single sign-on; use Sign in with SSO".into(),
                )));
            }
            // SSO-enforced accounts must not regain a password path.
            if let Err(e) = plugin.check_sso_enforcement(c, &e2) {
                return Ok(Err(NoReset::Sso(e.to_string())));
            }
            // A disabled account gets no reset link (it could not sign in anyway).
            match plugin.check_account_active(c, &user.id) {
                Ok(()) => {}
                Err(ApiError::Forbidden(msg)) => return Ok(Err(NoReset::Disabled(msg))),
                Err(e) => return Err(e),
            }
            let token = users::create_password_reset(c, &user.id, RESET_TTL_MS)?;
            Ok(Ok((user, token)))
        })
        .await?;
    let who = issued.as_ref().ok().map(|(u, _)| u.id.clone());
    audit(
        &st,
        None,
        who.clone(),
        "password_reset.request",
        "user",
        who,
        &ip,
        json!({ "email": email, "issued": issued.is_ok() }),
    )
    .await?;
    let (user, token) = match issued {
        Ok(issued) => issued,
        Err(NoReset::NoAccount) => {
            no_account(&st, &ip).await?;
            return Err(ApiError::NoAccount);
        }
        Err(NoReset::Sso(message)) => return Err(ApiError::Forbidden(message)),
        Err(NoReset::Disabled(message)) => return Err(ApiError::Forbidden(message)),
    };
    let link = format!("{base}/reset-password?token={token}");
    if st.mailer.enabled() {
        st.mailer.send(
            &user.email,
            "Reset your Thrivima password",
            &format!(
                "Hello {},\n\nSomeone asked to reset the password of your Thrivima account.\n\
                 Open this link within one hour to choose a new password:\n\n{link}\n\n\
                 If this was not you, ignore this email; your password is unchanged.\n",
                user.name
            ),
        );
    }
    if !st.mailer.delivers() {
        tracing::info!(email = %user.email, %link, "password reset link (email not configured)");
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PasswordResetConfirmReq {
    pub token: String,
    pub password: String,
}

/// Set a new password with a reset token; ends all of the user's sessions.
pub async fn password_reset_confirm(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(req): Body<PasswordResetConfirmReq>,
) -> ApiResult<StatusCode> {
    st.login_limiter
        .check(&format!("reset-confirm|{ip}"))
        .await?;
    check_new_password(&req.password)?;
    let hash = auth::hash_password(req.password).await?;
    let token = req.token.trim().to_string();
    let uid = st
        .db
        .call(move |c| {
            let tx = c.transaction()?;
            let Some(uid) = users::consume_password_reset(&tx, &token)? else {
                return Err(ApiError::bad("invalid or expired reset token"));
            };
            users::set_password_hash(&tx, &uid, &hash)?;
            users::revoke_sessions(&tx, &uid)?;
            tx.commit()?;
            Ok(uid)
        })
        .await?;
    audit(
        &st,
        None,
        Some(uid.clone()),
        "password_reset.complete",
        "user",
        Some(uid),
        &ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

fn check_new_password(p: &str) -> ApiResult<()> {
    if p.chars().count() < 8 {
        return Err(ApiError::bad("password must be at least 8 characters"));
    }
    if p.len() > 1024 {
        return Err(ApiError::bad("password is too long"));
    }
    Ok(())
}
