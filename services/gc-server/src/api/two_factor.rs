//! Two-step verification (TOTP, RFC 6238) for password sign-in.
//!
//! - An account turns it on from its settings: `enroll` (password again)
//!   gives a secret and an `otpauth://` URI the browser draws as a QR code,
//!   `confirm` with the first code turns it on and returns 10 single-use
//!   recovery codes. `disable` and new recovery codes need the password and
//!   a code.
//! - Sign-in with a password then stops after the password: `/auth/login`
//!   answers `mfa_required` with a short-lived pending token instead of a
//!   session, and `/auth/login/2fa` exchanges it and a code (or a recovery
//!   code) for the session. Wrong codes are limited per pending token and
//!   per account.
//! - An organization can require it for password sign-in: a member without
//!   it is walked through enrollment between the password and the session
//!   (`/auth/login/2fa/enroll`, `/auth/login/2fa/enroll/confirm`).
//! - Single sign-on never asks: the identity provider owns that factor.
//!   API tokens are unaffected.
//!
//! Secrets are sealed with the server key (crypto.rs); recovery codes are
//! kept as keyed hashes. Every change is audited and emailed to the account.

use super::account::issue_session;
use super::{audit, Body};
use crate::auth::{self, AuthUser, ClientIp, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::state::{Limit, RateLimiter};
use crate::store::security;
use crate::store::users::{self, User, KIND_SESSION};
use crate::totp;
use crate::util::{hash_secret, ms_to_rfc3339, new_secret, now_ms};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;

/// State-store namespace of pending (password-checked) sign-ins.
const PENDING_NS: &str = "mfa_login";
/// How long the second step may take after the password.
const PENDING_TTL_MS: i64 = 10 * 60_000;
/// Wrong codes one pending sign-in may make before it is thrown away.
pub const MAX_CODE_ATTEMPTS: u32 = 5;
/// Wrong codes per account across pending sign-ins: someone who knows the
/// password cannot get fresh guesses by signing in again.
const ACCOUNT_CODE_LIMIT: Limit = Limit {
    capacity: 10,
    window: Duration::from_secs(15 * 60),
};

/// What comes after a correct password.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    /// Enter a code from the authenticator app (or a recovery code).
    Totp,
    /// The organization requires two-step verification: set it up now.
    Enroll,
}

/// The second step, if any, for an account signing in with a password.
pub fn after_password(totp_enabled: bool, required_by_org: bool) -> Option<Step> {
    if totp_enabled {
        Some(Step::Totp)
    } else if required_by_org {
        Some(Step::Enroll)
    } else {
        None
    }
}

/// A sign-in whose password was right, waiting for its second step. Kept in
/// the shared state store under the hash of its token.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pending {
    pub user_id: String,
    pub step: Step,
    pub attempts: u32,
    pub expires_at: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum AfterWrongCode {
    /// The pending sign-in stays; this many tries are left.
    Retry { left: u32 },
    /// Out of tries: the pending sign-in is gone.
    Locked,
}

impl Pending {
    pub fn new(user_id: &str, step: Step, now: i64) -> Self {
        Self {
            user_id: user_id.to_string(),
            step,
            attempts: 0,
            expires_at: now + PENDING_TTL_MS,
        }
    }

    pub fn expired(&self, now: i64) -> bool {
        now >= self.expires_at
    }

    pub fn wrong_code(&mut self) -> AfterWrongCode {
        self.attempts += 1;
        if self.attempts >= MAX_CODE_ATTEMPTS {
            AfterWrongCode::Locked
        } else {
            AfterWrongCode::Retry {
                left: MAX_CODE_ATTEMPTS - self.attempts,
            }
        }
    }
}

fn totp_context(user_id: &str) -> String {
    format!("totp:{user_id}")
}

fn recovery_context(user_id: &str) -> String {
    format!("recovery:{user_id}")
}

fn now_secs() -> u64 {
    (now_ms() / 1000).max(0) as u64
}

fn account_limiter(st: &AppState) -> RateLimiter {
    RateLimiter::new(st.state.clone(), "mfa", ACCOUNT_CODE_LIMIT)
}

/// The response to a right password when a second step follows.
#[derive(Debug, Serialize)]
pub struct MfaRequired {
    pub mfa_required: bool,
    /// `totp`: send a code to `/auth/login/2fa`. `enroll`: the organization
    /// requires two-step verification and the account has none yet.
    pub step: Step,
    pub pending_token: String,
    pub expires_at: i64,
    /// The organization that requires it (for `enroll`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_by: Option<String>,
}

/// Called by `/auth/login` after the password and the disabled-account
/// check. `Some(response)` when a second step is needed.
pub(crate) async fn challenge(st: &AppState, user: &User, ip: &str) -> ApiResult<Option<Response>> {
    let uid = user.id.clone();
    let (enabled, required_by) = st
        .db
        .call(move |c| {
            Ok((
                security::totp_enabled(c, &uid)?,
                security::required_by(c, &uid)?,
            ))
        })
        .await?;
    let Some(step) = after_password(enabled, required_by.is_some()) else {
        return Ok(None);
    };
    let now = now_ms();
    let token = new_secret("gcm_");
    let pending = Pending::new(&user.id, step, now);
    put_pending(st, &token, &pending).await?;
    audit(
        st,
        None,
        Some(user.id.clone()),
        "login.second_step",
        "user",
        Some(user.id.clone()),
        ip,
        json!({ "step": step }),
    )
    .await?;
    Ok(Some(
        Json(MfaRequired {
            mfa_required: true,
            step,
            pending_token: token,
            expires_at: pending.expires_at,
            required_by: if step == Step::Enroll {
                required_by
            } else {
                None
            },
        })
        .into_response(),
    ))
}

async fn put_pending(st: &AppState, token: &str, p: &Pending) -> ApiResult<()> {
    let left = (p.expires_at - now_ms()).max(1) as u64;
    let value = serde_json::to_string(p).map_err(ApiError::internal)?;
    st.state
        .put(
            PENDING_NS,
            &hash_secret(token.trim()),
            &value,
            Duration::from_millis(left),
        )
        .await
}

/// Take the pending sign-in out of the store. It goes back with
/// [`put_pending`] after a wrong code; taking it first means two requests
/// racing on one token cannot both spend the same attempt.
async fn take_pending(st: &AppState, token: &str) -> ApiResult<Pending> {
    let raw = st
        .state
        .take(PENDING_NS, &hash_secret(token.trim()))
        .await?
        .ok_or(ApiError::SignInExpired)?;
    let p: Pending = serde_json::from_str(&raw).map_err(|_| ApiError::SignInExpired)?;
    if p.expired(now_ms()) {
        return Err(ApiError::SignInExpired);
    }
    Ok(p)
}

/// Which kind of code passed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Passed {
    Totp,
    RecoveryCode,
}

/// Check a code from the authenticator app, or (with `allow_recovery`) a
/// recovery code, against the account's active secret. A code passes once.
async fn check_code(
    st: &AppState,
    user_id: &str,
    code: &str,
    allow_recovery: bool,
) -> ApiResult<Option<Passed>> {
    let uid = user_id.to_string();
    let Some(row) = st.db.call(move |c| security::totp(c, &uid)).await? else {
        return Ok(None);
    };
    let (Some(sealed), true) = (row.secret_sealed.as_deref(), row.enabled()) else {
        return Ok(None);
    };
    if totp::as_totp_code(code).is_some() {
        let secret = open_secret(st, user_id, sealed)?;
        let Some(step) = totp::verify(&secret, code, now_secs(), row.last_step) else {
            return Ok(None);
        };
        let uid = user_id.to_string();
        let fresh = st
            .db
            .call(move |c| security::use_step(c, &uid, step))
            .await?;
        return Ok(fresh.then_some(Passed::Totp));
    }
    if !allow_recovery {
        return Ok(None);
    }
    let Some(norm) = totp::normalize_recovery_code(code) else {
        return Ok(None);
    };
    let hash = st.secrets.keyed_hash(&recovery_context(user_id), &norm);
    let uid = user_id.to_string();
    let spent = st
        .db
        .call(move |c| security::consume_recovery_code(c, &uid, &hash))
        .await?;
    Ok(spent.then_some(Passed::RecoveryCode))
}

fn open_secret(st: &AppState, user_id: &str, sealed: &str) -> ApiResult<Vec<u8>> {
    let b32 = st
        .secrets
        .decrypt(sealed, &totp_context(user_id))
        .map_err(ApiError::internal)?;
    totp::base32_decode(&b32).ok_or_else(|| ApiError::internal("stored TOTP secret is malformed"))
}

/// New recovery codes for the account: stored as keyed hashes, returned in clear once.
fn generate_recovery_codes(st: &AppState, user_id: &str) -> (Vec<String>, Vec<String>) {
    let codes: Vec<String> = (0..totp::RECOVERY_CODES)
        .map(|_| totp::new_recovery_code())
        .collect();
    let ctx = recovery_context(user_id);
    let hashes: Vec<String> = codes
        .iter()
        .filter_map(|c| totp::normalize_recovery_code(c))
        .map(|n| st.secrets.keyed_hash(&ctx, &n))
        .collect();
    (codes, hashes)
}

async fn new_recovery_codes(st: &AppState, user_id: &str) -> ApiResult<Vec<String>> {
    let (codes, hashes) = generate_recovery_codes(st, user_id);
    let uid = user_id.to_string();
    st.db
        .call(move |c| security::replace_recovery_codes(c, &uid, &hashes))
        .await?;
    Ok(codes)
}

#[derive(Debug, Serialize)]
pub struct Enrollment {
    /// The shared secret in base32, for typing into an app by hand.
    pub secret: String,
    /// `otpauth://totp/...`: the QR code's content.
    pub otpauth_uri: String,
    pub issuer: &'static str,
    pub account: String,
    pub digits: u32,
    pub period: u64,
}

/// Make a new secret and keep it pending until its first code confirms it.
async fn start_enrollment(st: &AppState, user: &User) -> ApiResult<Enrollment> {
    let secret = totp::new_secret();
    let b32 = totp::base32_encode(&secret);
    let sealed = st.secrets.encrypt(&b32, &totp_context(&user.id));
    let uid = user.id.clone();
    st.db
        .call(move |c| security::begin_enrollment(c, &uid, &sealed))
        .await?;
    Ok(Enrollment {
        otpauth_uri: totp::otpauth_uri(&secret, &user.email),
        secret: b32,
        issuer: totp::ISSUER,
        account: user.email.clone(),
        digits: totp::DIGITS,
        period: totp::PERIOD,
    })
}

/// Confirm a pending enrollment with its first code: turns two-step
/// verification on (or moves it to the new app) and issues recovery codes.
async fn finish_enrollment(
    st: &AppState,
    user: &User,
    code: &str,
    ip: &str,
) -> ApiResult<Option<Vec<String>>> {
    let uid = user.id.clone();
    let row = st
        .db
        .call(move |c| security::totp(c, &uid))
        .await?
        .unwrap_or_default();
    let Some(pending) = row.pending_secret_sealed.as_deref() else {
        return Err(ApiError::conflict(
            "start the setup first: there is no pending authenticator to confirm",
        ));
    };
    let secret = open_secret(st, &user.id, pending)?;
    let Some(step) = totp::verify(&secret, code, now_secs(), None) else {
        return Ok(None);
    };
    let (codes, hashes) = generate_recovery_codes(st, &user.id);
    let uid = user.id.clone();
    if !st
        .db
        .call(move |c| security::confirm_enrollment_with_recovery(c, &uid, step, &hashes))
        .await?
    {
        return Err(ApiError::conflict("the setup was already confirmed"));
    }
    let replaced = row.enabled();
    audit(
        st,
        None,
        Some(user.id.clone()),
        if replaced {
            "2fa.replace"
        } else {
            "2fa.enable"
        },
        "user",
        Some(user.id.clone()),
        ip,
        json!({ "method": "totp" }),
    )
    .await?;
    let when = ms_to_rfc3339(now_ms());
    if replaced {
        security_email(
            st,
            user,
            "Your Thrivima sign-in now uses a new authenticator",
            &format!(
                "Two-step verification for your Thrivima account ({}) was moved to a new authenticator app at {when} (from {ip}). \
                 Codes from the old app no longer work, and your previous recovery codes were replaced.",
                user.email
            ),
        );
    } else {
        security_email(
            st,
            user,
            "Two-step verification is on for your Thrivima account",
            &format!(
                "Two-step verification was turned on for your Thrivima account ({}) at {when} (from {ip}). \
                 Signing in with your password now also asks for a code from your authenticator app. \
                 Keep your recovery codes somewhere safe: each one signs you in once if you lose your phone.",
                user.email
            ),
        );
    }
    Ok(Some(codes))
}

pub fn security_email(st: &AppState, user: &User, subject: &str, what: &str) {
    if !st.mailer.enabled() {
        return;
    }
    st.mailer.send(
        &user.email,
        subject,
        &format!(
            "Hello {},\n\n{what}\n\nIf this was not you, reset your password at once and tell your administrator.\n",
            user.name
        ),
    );
}

// ------------------------------------------------------------------ sign-in

#[derive(Deserialize)]
pub struct LoginCodeReq {
    pub pending_token: String,
    /// A 6-digit code from the authenticator app, or a recovery code.
    pub code: String,
}

/// `POST /auth/login/2fa`: finish a password sign-in with a code.
pub async fn login_code(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(req): Body<LoginCodeReq>,
) -> ApiResult<Response> {
    let mut pending = take_pending(&st, &req.pending_token).await?;
    if pending.step != Step::Totp {
        put_pending(&st, &req.pending_token, &pending).await?;
        return Err(ApiError::bad(
            "this sign-in has to set up two-step verification first (/auth/login/2fa/enroll)",
        ));
    }
    let user = active_user(&st, &pending.user_id).await?;
    let limiter = account_limiter(&st);
    if let Err(e) = limiter.check(&user.id).await {
        put_pending(&st, &req.pending_token, &pending).await?;
        return Err(e);
    }
    match check_code(&st, &user.id, &req.code, true).await? {
        Some(passed) => {
            limiter.reset(&user.id).await?;
            let left = if passed == Passed::RecoveryCode {
                let uid = user.id.clone();
                let left = st
                    .db
                    .call(move |c| security::recovery_codes_left(c, &uid))
                    .await?;
                security_email(
                    &st,
                    &user,
                    "A recovery code was used to sign in to Thrivima",
                    &format!(
                        "A recovery code signed in to your Thrivima account ({}) at {} (from {ip}). \
                         It cannot be used again; {left} recovery codes are left. \
                         If you lost your phone, set up two-step verification again in your account settings, which also gives you new codes.",
                        user.email,
                        ms_to_rfc3339(now_ms())
                    ),
                );
                Some(left)
            } else {
                None
            };
            issue_session(&st, user, &ip, json!({ "second_step": passed }), None, left).await
        }
        None => {
            let after = pending.wrong_code();
            audit(
                &st,
                None,
                Some(user.id.clone()),
                "login.2fa_failed",
                "user",
                Some(user.id.clone()),
                &ip,
                json!({ "attempts": pending.attempts, "locked": after == AfterWrongCode::Locked }),
            )
            .await?;
            match after {
                AfterWrongCode::Retry { .. } => {
                    put_pending(&st, &req.pending_token, &pending).await?;
                    Err(ApiError::InvalidCode)
                }
                AfterWrongCode::Locked => Err(ApiError::SignInExpired),
            }
        }
    }
}

#[derive(Deserialize)]
pub struct PendingReq {
    pub pending_token: String,
}

/// `POST /auth/login/2fa/enroll`: an organization requires two-step
/// verification and this account has none: make its secret.
pub async fn login_enroll(
    State(st): State<AppState>,
    Body(req): Body<PendingReq>,
) -> ApiResult<Json<Enrollment>> {
    let pending = take_pending(&st, &req.pending_token).await?;
    put_pending(&st, &req.pending_token, &pending).await?;
    if pending.step != Step::Enroll {
        return Err(ApiError::bad(
            "this account already has two-step verification",
        ));
    }
    let user = active_user(&st, &pending.user_id).await?;
    Ok(Json(start_enrollment(&st, &user).await?))
}

/// `POST /auth/login/2fa/enroll/confirm`: the first code turns it on and
/// signs in; the response carries the recovery codes.
pub async fn login_enroll_confirm(
    State(st): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(req): Body<LoginCodeReq>,
) -> ApiResult<Response> {
    let mut pending = take_pending(&st, &req.pending_token).await?;
    if pending.step != Step::Enroll {
        return Err(ApiError::SignInExpired);
    }
    let user = active_user(&st, &pending.user_id).await?;
    match finish_enrollment(&st, &user, &req.code, &ip).await {
        Ok(Some(codes)) => {
            issue_session(
                &st,
                user,
                &ip,
                json!({ "second_step": "enrolled" }),
                Some(codes),
                None,
            )
            .await
        }
        Ok(None) => match pending.wrong_code() {
            AfterWrongCode::Retry { .. } => {
                put_pending(&st, &req.pending_token, &pending).await?;
                Err(ApiError::InvalidCode)
            }
            AfterWrongCode::Locked => Err(ApiError::SignInExpired),
        },
        Err(e) => {
            put_pending(&st, &req.pending_token, &pending).await?;
            Err(e)
        }
    }
}

/// The pending sign-in's account, unless it was disabled meanwhile.
async fn active_user(st: &AppState, user_id: &str) -> ApiResult<User> {
    let uid = user_id.to_string();
    let plugin = st.plugin.clone();
    st.db
        .call(move |c| {
            let Some(u) = users::by_id(c, &uid)? else {
                return Err(ApiError::SignInExpired);
            };
            plugin.check_account_active(c, &uid)?;
            Ok(u)
        })
        .await
}

// ------------------------------------------------------------------ account settings

#[derive(Debug, Serialize)]
pub struct Status {
    pub enabled: bool,
    pub enabled_at: Option<i64>,
    pub recovery_codes_left: i64,
    /// An organization the user belongs to requires it for password sign-in.
    pub required_by: Option<String>,
    /// False for accounts that sign in only with single sign-on (no password
    /// to protect; the identity provider asks for its own second factor).
    pub available: bool,
}

/// `GET /auth/2fa`
pub async fn status(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<Status>> {
    let uid = a.user.id.clone();
    let email = a.user.email.clone();
    Ok(Json(
        st.db
            .call(move |c| {
                let row = security::totp(c, &uid)?.unwrap_or_default();
                let has_password =
                    users::by_email(c, &email)?.is_some_and(|(_, h)| h != users::NO_PASSWORD);
                Ok(Status {
                    enabled: row.enabled(),
                    enabled_at: row.enabled_at,
                    recovery_codes_left: security::recovery_codes_left(c, &uid)?,
                    required_by: security::required_by(c, &uid)?,
                    available: has_password,
                })
            })
            .await?,
    ))
}

/// Changes to two-step verification come from a signed-in browser, never
/// from an API token: a leaked token must not be able to turn it off.
fn require_session(ctx: &Ctx) -> ApiResult<()> {
    if ctx.token_kind != KIND_SESSION {
        return Err(ApiError::forbidden(
            "two-step verification is managed from a signed-in session, not with an API token",
        ));
    }
    Ok(())
}

/// Check the account password again before a security change.
async fn recheck_password(st: &AppState, ctx: &Ctx, password: &str) -> ApiResult<()> {
    let key = format!("2fa|{}", ctx.user.id);
    st.login_limiter.check(&key).await?;
    let email = ctx.user.email.clone();
    let hash = st
        .db
        .call(move |c| users::by_email(c, &email))
        .await?
        .map(|(_, h)| h)
        .unwrap_or_else(|| users::NO_PASSWORD.to_string());
    if hash == users::NO_PASSWORD {
        return Err(ApiError::forbidden(
            "this account signs in with single sign-on; two-step verification is up to your identity provider",
        ));
    }
    if password.len() > 1024 || !auth::verify_password(password.to_string(), hash).await {
        return Err(ApiError::WrongPassword);
    }
    st.login_limiter.reset(&key).await
}

#[derive(Deserialize)]
pub struct EnrollReq {
    pub password: String,
    /// Required when two-step verification is already enabled: a current TOTP
    /// code or recovery code, preventing secret replacement with only a password.
    #[serde(default)]
    pub code: Option<String>,
}

/// `POST /auth/2fa/enroll`: a new secret, pending until confirmed. With
/// two-step verification already on, this moves it to a new app and requires
/// both the password and a current second-factor code.
pub async fn enroll(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<EnrollReq>,
) -> ApiResult<Json<Enrollment>> {
    require_session(&ctx)?;
    let uid = ctx.user.id.clone();
    let already_enabled = st.db.call(move |c| security::totp_enabled(c, &uid)).await?;
    if already_enabled {
        let code = req.code.unwrap_or_default();
        if code.trim().is_empty() {
            return Err(ApiError::InvalidCode);
        }
        recheck_both(
            &st,
            &ctx,
            &PasswordCodeReq {
                password: req.password,
                code,
            },
        )
        .await?;
    } else {
        recheck_password(&st, &ctx, &req.password).await?;
    }
    Ok(Json(start_enrollment(&st, &ctx.user).await?))
}

#[derive(Deserialize)]
pub struct CodeReq {
    pub code: String,
}

#[derive(Serialize)]
pub struct RecoveryCodes {
    /// Shown once; each signs in once.
    pub recovery_codes: Vec<String>,
}

/// `POST /auth/2fa/confirm`
pub async fn confirm(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<CodeReq>,
) -> ApiResult<Json<RecoveryCodes>> {
    require_session(&ctx)?;
    let limiter = account_limiter(&st);
    limiter.check(&ctx.user.id).await?;
    match finish_enrollment(&st, &ctx.user, &req.code, &ctx.ip).await? {
        Some(recovery_codes) => {
            limiter.reset(&ctx.user.id).await?;
            Ok(Json(RecoveryCodes { recovery_codes }))
        }
        None => Err(ApiError::InvalidCode),
    }
}

#[derive(Deserialize)]
pub struct PasswordCodeReq {
    pub password: String,
    /// A code from the authenticator app, or a recovery code.
    pub code: String,
}

/// Password, then a code: what turning it off and new recovery codes need.
async fn recheck_both(st: &AppState, ctx: &Ctx, req: &PasswordCodeReq) -> ApiResult<Passed> {
    require_session(ctx)?;
    recheck_password(st, ctx, &req.password).await?;
    let limiter = account_limiter(st);
    limiter.check(&ctx.user.id).await?;
    let passed = check_code(st, &ctx.user.id, &req.code, true)
        .await?
        .ok_or(ApiError::InvalidCode)?;
    limiter.reset(&ctx.user.id).await?;
    Ok(passed)
}

/// `POST /auth/2fa/disable`
pub async fn disable(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<PasswordCodeReq>,
) -> ApiResult<StatusCode> {
    let uid = ctx.user.id.clone();
    let (enabled, required_by) = st
        .db
        .call(move |c| {
            Ok((
                security::totp_enabled(c, &uid)?,
                security::required_by(c, &uid)?,
            ))
        })
        .await?;
    if !enabled {
        return Err(ApiError::conflict("two-step verification is not on"));
    }
    if let Some(org) = required_by {
        return Err(ApiError::forbidden(format!(
            "{org} requires two-step verification; set it up on a new phone instead of turning it off"
        )));
    }
    let passed = recheck_both(&st, &ctx, &req).await?;
    let uid = ctx.user.id.clone();
    st.db.call(move |c| security::disable(c, &uid)).await?;
    audit(
        &st,
        None,
        Some(ctx.user.id.clone()),
        "2fa.disable",
        "user",
        Some(ctx.user.id.clone()),
        &ctx.ip,
        json!({ "with": passed }),
    )
    .await?;
    security_email(
        &st,
        &ctx.user,
        "Two-step verification is off for your Thrivima account",
        &format!(
            "Two-step verification was turned off for your Thrivima account ({}) at {} (from {}). \
             Signing in now needs only your password, and your recovery codes no longer work.",
            ctx.user.email,
            ms_to_rfc3339(now_ms()),
            ctx.ip
        ),
    );
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /auth/2fa/recovery-codes`: replace the recovery codes.
pub async fn regenerate_recovery_codes(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<PasswordCodeReq>,
) -> ApiResult<Json<RecoveryCodes>> {
    let uid = ctx.user.id.clone();
    if !st.db.call(move |c| security::totp_enabled(c, &uid)).await? {
        return Err(ApiError::conflict("two-step verification is not on"));
    }
    let passed = recheck_both(&st, &ctx, &req).await?;
    let recovery_codes = new_recovery_codes(&st, &ctx.user.id).await?;
    audit(
        &st,
        None,
        Some(ctx.user.id.clone()),
        "2fa.recovery_codes",
        "user",
        Some(ctx.user.id.clone()),
        &ctx.ip,
        json!({ "with": passed }),
    )
    .await?;
    security_email(
        &st,
        &ctx.user,
        "New recovery codes for your Thrivima account",
        &format!(
            "New two-step verification recovery codes were made for your Thrivima account ({}) at {} (from {}). The old ones no longer work.",
            ctx.user.email,
            ms_to_rfc3339(now_ms()),
            ctx.ip
        ),
    );
    Ok(Json(RecoveryCodes { recovery_codes }))
}

// ------------------------------------------------------------------ organization setting

#[derive(Debug, Serialize)]
pub struct OrgSecurity {
    /// Members must use two-step verification when they sign in with a password.
    pub require_2fa: bool,
    pub members: i64,
    /// Members who have it on.
    pub members_with_2fa: i64,
    /// Members who sign in only with SSO (never asked).
    pub members_sso_only: i64,
}

async fn org_security(st: &AppState, org_id: &str) -> ApiResult<OrgSecurity> {
    let oid = org_id.to_string();
    st.db
        .call(move |c| {
            let (members, with, sso) = security::org_coverage(c, &oid)?;
            Ok(OrgSecurity {
                require_2fa: security::org_requires(c, &oid)?,
                members,
                members_with_2fa: with,
                members_sso_only: sso,
            })
        })
        .await
}

/// `GET /orgs/{org}/security` (admins)
pub async fn get_org(
    State(st): State<AppState>,
    a: AuthUser,
    Path(org_id): Path<String>,
) -> ApiResult<Json<OrgSecurity>> {
    let (uid, oid) = (a.user.id.clone(), org_id.clone());
    st.db
        .call(move |c| super::orgs::require_admin(c, &oid, &uid))
        .await?;
    Ok(Json(org_security(&st, &org_id).await?))
}

#[derive(Deserialize)]
pub struct OrgSecurityReq {
    pub require_2fa: bool,
}

/// `PUT /orgs/{org}/security` (admins): members without two-step
/// verification set it up at their next password sign-in; sessions they
/// already have go on.
pub async fn put_org(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
    Body(req): Body<OrgSecurityReq>,
) -> ApiResult<Json<OrgSecurity>> {
    let (uid, oid) = (ctx.user.id.clone(), org_id.clone());
    let on = req.require_2fa;
    let before = st
        .db
        .call(move |c| {
            super::orgs::require_admin(c, &oid, &uid)?;
            let before = security::org_requires(c, &oid)?;
            security::set_org_requires(c, &oid, on)?;
            Ok(before)
        })
        .await?;
    if before != on {
        audit(
            &st,
            Some(org_id.clone()),
            Some(ctx.user.id.clone()),
            "org.require_2fa",
            "org",
            Some(org_id.clone()),
            &ctx.ip,
            json!({ "require_2fa": on }),
        )
        .await?;
    }
    Ok(Json(org_security(&st, &org_id).await?))
}

#[cfg(test)]
mod tests;
