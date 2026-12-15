//! Learn: the signed-in user's lesson progress, so it follows them between
//! browsers. Lesson ids belong to the web app's catalogue; the server only
//! checks their shape.

use super::Body;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::lessons::{self, LessonProgress, MAX_LESSONS};
use crate::util::now_ms;
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use std::collections::BTreeMap;

/// Steps a lesson may have; anything larger is a client bug.
const MAX_STEPS: i64 = 1000;

fn check_lesson_id(id: &str) -> ApiResult<()> {
    let ok = !id.is_empty()
        && id.len() <= 100
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    if ok {
        Ok(())
    } else {
        Err(ApiError::bad(
            "lesson id must be 1–100 characters of letters, digits, '-', '_' or '.'",
        ))
    }
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
) -> ApiResult<Json<BTreeMap<String, LessonProgress>>> {
    let uid = a.user.id;
    Ok(Json(st.db.call(move |c| lessons::all(c, &uid)).await?))
}

#[derive(Deserialize)]
pub struct RecordReq {
    /// Steps ticked in this run.
    pub done: i64,
    pub total: i64,
}

/// Record a run; returns the stored record (the best run so far).
pub async fn record(
    State(st): State<AppState>,
    a: AuthUser,
    Path(lesson): Path<String>,
    Body(req): Body<RecordReq>,
) -> ApiResult<Json<LessonProgress>> {
    check_lesson_id(&lesson)?;
    if !(0..=MAX_STEPS).contains(&req.total) || !(0..=MAX_STEPS).contains(&req.done) {
        return Err(ApiError::bad(format!(
            "done and total must be between 0 and {MAX_STEPS}"
        )));
    }
    let uid = a.user.id;
    st.db
        .call(move |c| lessons::record(c, &uid, &lesson, req.done, req.total, now_ms()))
        .await?
        .map(Json)
        .ok_or_else(|| {
            ApiError::bad(format!(
                "progress is kept for at most {MAX_LESSONS} lessons"
            ))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lesson_ids_are_plain() {
        assert!(check_lesson_id("first-sketch").is_ok());
        assert!(check_lesson_id("scad.customizer_2").is_ok());
        assert!(check_lesson_id("").is_err());
        assert!(check_lesson_id("../x").is_err());
        assert!(check_lesson_id(&"a".repeat(101)).is_err());
    }
}
