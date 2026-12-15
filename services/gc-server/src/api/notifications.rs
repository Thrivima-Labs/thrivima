//! The caller's notifications.

use super::Q;
use crate::auth::AuthUser;
use crate::error::ApiResult;
use crate::store::notify::{self, Notification};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
pub struct ListQ {
    #[serde(default)]
    pub unread: bool,
    pub limit: Option<i64>,
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Q(q): Q<ListQ>,
) -> ApiResult<Json<Vec<Notification>>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    Ok(Json(
        st.db
            .call(move |c| notify::list(c, &a.user.id, q.unread, limit))
            .await?,
    ))
}

pub async fn unread_count(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<Value>> {
    let n = st
        .db
        .call(move |c| notify::unread_count(c, &a.user.id))
        .await?;
    Ok(Json(json!({ "count": n })))
}

pub async fn read(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    // Idempotent: marking an already-read notification is not an error.
    st.db
        .call(move |c| notify::mark_read(c, &a.user.id, Some(&id)))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn read_all(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<Value>> {
    let n = st
        .db
        .call(move |c| notify::mark_read(c, &a.user.id, None))
        .await?;
    Ok(Json(json!({ "marked": n })))
}
