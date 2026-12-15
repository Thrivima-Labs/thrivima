//! API error type: every handler returns `Result<_, ApiError>`, rendered as
//! `{"error": {"code": "...", "message": "...", "details": ...}}`.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("{0}")]
    BadRequest(String),
    #[error("authentication required")]
    Unauthorized,
    #[error("invalid email or password")]
    InvalidCredentials,
    /// Sign-in or a password reset for an email that no account uses. Said
    /// plainly (registration already tells whether an email is taken); the
    /// answers are rate limited per client IP, so they cannot be used to scan.
    #[error("no account uses this email")]
    NoAccount,
    /// Sign-in to an existing account with the wrong password.
    #[error("wrong password")]
    WrongPassword,
    /// A two-step verification or recovery code that is wrong, or was used already.
    #[error("that code is not right; check your authenticator app and try again")]
    InvalidCode,
    /// The password step of a two-step sign-in is over (expired, finished,
    /// or too many wrong codes): sign in again.
    #[error("this sign-in has expired; enter your email and password again")]
    SignInExpired,
    #[error("{0}")]
    Forbidden(String),
    #[error("{0} not found")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    /// 409 with structured details (e.g. unresolved merge conflicts).
    #[error("{message}")]
    ConflictWith {
        message: String,
        details: serde_json::Value,
    },
    /// 429 with a `Retry-After` header.
    #[error("too many attempts; try again in {retry_after_secs} s")]
    TooManyRequests { retry_after_secs: u64 },
    /// 402: the account's free trial is over and it needs a paid plan for
    /// this (details: the billing status the client shows with an upgrade).
    #[error("{message}")]
    PaymentRequired {
        message: String,
        details: serde_json::Value,
    },
    /// 413: an upload over the server's size limit.
    #[error("{0}")]
    TooLarge(String),
    /// 502: an upstream service (identity provider, SMTP) failed.
    #[error("{0}")]
    Upstream(String),
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("internal error: {0}")]
    Internal(String),
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn bad(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }
    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self::Forbidden(msg.into())
    }
    pub fn not_found(what: impl Into<String>) -> Self {
        Self::NotFound(what.into())
    }
    pub fn conflict(msg: impl Into<String>) -> Self {
        Self::Conflict(msg.into())
    }
    pub fn internal(msg: impl std::fmt::Display) -> Self {
        Self::Internal(msg.to_string())
    }
    pub fn upstream(msg: impl std::fmt::Display) -> Self {
        Self::Upstream(msg.to_string())
    }

    pub fn status(&self) -> StatusCode {
        match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized
            | Self::InvalidCredentials
            | Self::WrongPassword
            | Self::InvalidCode
            | Self::SignInExpired => StatusCode::UNAUTHORIZED,
            Self::Forbidden(_) => StatusCode::FORBIDDEN,
            Self::NotFound(_) | Self::NoAccount => StatusCode::NOT_FOUND,
            Self::Conflict(_) | Self::ConflictWith { .. } => StatusCode::CONFLICT,
            Self::TooManyRequests { .. } => StatusCode::TOO_MANY_REQUESTS,
            Self::PaymentRequired { .. } => StatusCode::PAYMENT_REQUIRED,
            Self::TooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::Upstream(_) => StatusCode::BAD_GATEWAY,
            Self::Db(_) | Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => "bad_request",
            Self::Unauthorized => "unauthorized",
            Self::InvalidCredentials => "invalid_credentials",
            Self::NoAccount => "no_account",
            Self::WrongPassword => "wrong_password",
            Self::InvalidCode => "invalid_code",
            Self::SignInExpired => "sign_in_expired",
            Self::Forbidden(_) => "forbidden",
            Self::NotFound(_) => "not_found",
            Self::Conflict(_) | Self::ConflictWith { .. } => "conflict",
            Self::TooManyRequests { .. } => "rate_limited",
            Self::PaymentRequired { .. } => "payment_required",
            Self::TooLarge(_) => "too_large",
            Self::Upstream(_) => "upstream_error",
            Self::Db(_) | Self::Internal(_) => "internal",
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.status();
        if status.is_server_error() && !matches!(self, Self::Upstream(_)) {
            tracing::error!(error = %self, "request failed");
        }
        // Internal details stay in the log, not in the response.
        let message = if status.is_server_error() && !matches!(self, Self::Upstream(_)) {
            "internal server error".to_string()
        } else {
            self.to_string()
        };
        let mut body = json!({ "error": { "code": self.code(), "message": message } });
        if let Self::TooManyRequests { retry_after_secs } = self {
            return (
                status,
                [(
                    axum::http::header::RETRY_AFTER,
                    retry_after_secs.to_string(),
                )],
                Json(body),
            )
                .into_response();
        }
        match self {
            Self::ConflictWith { details, .. } | Self::PaymentRequired { details, .. } => {
                body["error"]["details"] = details;
            }
            _ => {}
        }
        (status, Json(body)).into_response()
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(e: serde_json::Error) -> Self {
        Self::Internal(format!("json: {e}"))
    }
}

impl From<gc_core::OpError> for ApiError {
    fn from(e: gc_core::OpError) -> Self {
        Self::BadRequest(e.to_string())
    }
}
