//! "Where used": the documents that read this one through linked assembly
//! instances, linked subassemblies or Derived features (store/links.rs).

use super::load_doc;
use crate::auth::AuthUser;
use crate::error::ApiResult;
use crate::store::links::{self, UsedBy};
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;

/// `GET /documents/{id}/used-by`: rows only for documents the caller can
/// read; the others are counted in `hidden`, never named. Answers for a
/// trashed document too (like `GET /documents/{id}`): who still uses it is
/// what matters before it is purged.
pub async fn used_by(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<UsedBy>> {
    load_doc(&st, &a.user.id, &id, true).await?;
    let uid = a.user.id.clone();
    Ok(Json(
        st.db.call(move |c| links::used_by(c, &uid, &id)).await?,
    ))
}
