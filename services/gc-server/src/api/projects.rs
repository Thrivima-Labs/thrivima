//! Projects and project-level permissions.

use super::{audit, parse_role, Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::perm::{default_can_export, OrgRole, Role};
use crate::store::docs::{self, AclEntry, Project};
use crate::store::{access, orgs, users};
use crate::util::validate_name;
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct ListQ {
    pub org_id: Option<String>,
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Q(q): Q<ListQ>,
) -> ApiResult<Json<Vec<Project>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| docs::list_projects(c, &uid, q.org_id.as_deref()))
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub org_id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
}

pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<CreateReq>,
) -> ApiResult<(StatusCode, Json<Project>)> {
    let name = validate_name("project name", &req.name, 200)?;
    let uid = ctx.user.id.clone();
    let org_id = req.org_id.clone();
    let p = st
        .db
        .call(move |c| {
            let role = orgs::member_role(c, &org_id, &uid)?
                .ok_or_else(|| ApiError::not_found("organization"))?;
            if role < OrgRole::Member {
                return Err(ApiError::forbidden("guests cannot create projects"));
            }
            let mut p = docs::create_project(c, &org_id, &name, &req.description, &uid)?;
            p.role = Some(Role::Owner);
            Ok(p)
        })
        .await?;
    audit(
        &st,
        Some(p.org_id.clone()),
        Some(ctx.user.id.clone()),
        "project.create",
        "project",
        Some(p.id.clone()),
        &ctx.ip,
        json!({ "name": p.name }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(p)))
}

fn visible_project(c: &Connection, uid: &str, pid: &str) -> ApiResult<Project> {
    if !access::project_visible(c, uid, pid)? {
        return Err(ApiError::not_found("project"));
    }
    let mut p = docs::get_project(c, pid)?;
    let proj_access = access::project(c, uid, pid)?;
    p.role = proj_access.map(|a| a.role);
    if proj_access.is_none() {
        p.document_count = docs::visible_document_count(c, uid, pid)?;
    }
    Ok(p)
}

pub async fn get(
    State(st): State<AppState>,
    a: AuthUser,
    Path(pid): Path<String>,
) -> ApiResult<Json<Project>> {
    let uid = a.user.id;
    Ok(Json(
        st.db.call(move |c| visible_project(c, &uid, &pid)).await?,
    ))
}

#[derive(Deserialize)]
pub struct UpdateReq {
    pub name: Option<String>,
    pub description: Option<String>,
}

pub async fn update(
    State(st): State<AppState>,
    a: AuthUser,
    Path(pid): Path<String>,
    Body(req): Body<UpdateReq>,
) -> ApiResult<Json<Project>> {
    let name = req
        .name
        .as_deref()
        .map(|n| validate_name("project name", n, 200))
        .transpose()?;
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                let p = visible_project(c, &uid, &pid)?;
                if p.role.is_none_or(|r| r < Role::Editor) {
                    return Err(ApiError::forbidden("project editor role required"));
                }
                docs::update_project(c, &pid, name.as_deref(), req.description.as_deref())?;
                visible_project(c, &uid, &pid)
            })
            .await?,
    ))
}

pub async fn delete(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(pid): Path<String>,
) -> ApiResult<StatusCode> {
    let (uid, p2) = (ctx.user.id.clone(), pid.clone());
    let org_id = st
        .db
        .call(move |c| {
            let p = visible_project(c, &uid, &p2)?;
            let a = access::project(c, &uid, &p2)?;
            if !a.is_some_and(|a| a.can_manage()) {
                return Err(ApiError::forbidden("project owner role required"));
            }
            docs::delete_project(c, &p2)?;
            Ok(p.org_id)
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "project.delete",
        "project",
        Some(pid),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ permissions (shared with documents)

#[derive(Debug, Deserialize)]
pub struct PermissionReq {
    /// `user` (default) or `team`.
    pub principal_type: Option<String>,
    /// User or team id. For users, `email` may be given instead.
    pub principal_id: Option<String>,
    pub email: Option<String>,
    /// owner | editor | commenter | viewer
    pub role: String,
    /// Defaults to true for editor/owner, false otherwise.
    pub can_export: Option<bool>,
}

/// Validate a permission request against the resource's org; returns
/// `(principal_type, principal_id, role, can_export)`.
pub fn resolve_principal(
    c: &Connection,
    req: &PermissionReq,
    org_id: &str,
) -> ApiResult<(String, String, Role, bool)> {
    let role: Role = parse_role(&req.role)?;
    let can_export = req.can_export.unwrap_or_else(|| default_can_export(role));
    match req.principal_type.as_deref().unwrap_or("user") {
        "user" => {
            let user = match (&req.principal_id, &req.email) {
                (Some(id), _) => users::get(c, id)?,
                (None, Some(email)) => {
                    users::by_email(c, &email.trim().to_lowercase())?
                        .ok_or_else(|| ApiError::not_found("user with that email"))?
                        .0
                }
                (None, None) => return Err(ApiError::bad("principal_id or email is required")),
            };
            Ok(("user".into(), user.id, role, can_export))
        }
        "team" => {
            let id = req
                .principal_id
                .as_deref()
                .ok_or_else(|| ApiError::bad("principal_id is required for teams"))?;
            let t = orgs::get_team(c, id)?;
            if t.org_id != org_id {
                return Err(ApiError::bad("team belongs to another organization"));
            }
            Ok(("team".into(), t.id, role, can_export))
        }
        other => Err(ApiError::bad(format!("unknown principal_type `{other}`"))),
    }
}

pub async fn list_permissions(
    State(st): State<AppState>,
    a: AuthUser,
    Path(pid): Path<String>,
) -> ApiResult<Json<Vec<AclEntry>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                visible_project(c, &uid, &pid)?;
                if access::project(c, &uid, &pid)?.is_none() {
                    return Err(ApiError::forbidden(
                        "project membership required to view project permissions",
                    ));
                }
                docs::list_acl(c, "project", &pid)
            })
            .await?,
    ))
}

pub async fn set_permission(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(pid): Path<String>,
    Body(req): Body<PermissionReq>,
) -> ApiResult<Json<Vec<AclEntry>>> {
    let (uid, p2) = (ctx.user.id.clone(), pid.clone());
    let (entries, org_id, principal) = st
        .db
        .call(move |c| {
            let p = visible_project(c, &uid, &p2)?;
            if !access::project(c, &uid, &p2)?.is_some_and(|a| a.can_manage()) {
                return Err(ApiError::forbidden("project owner role required"));
            }
            let (pt, pi, role, ex) = resolve_principal(c, &req, &p.org_id)?;
            docs::set_acl(c, "project", &p2, &pt, &pi, role, ex, &uid)?;
            if pt == "user" {
                crate::store::notify::create(
                    c,
                    &pi,
                    "share",
                    Some(&uid),
                    None,
                    &json!({ "project_id": p2, "project_name": p.name, "role": role }),
                )?;
            }
            Ok((
                docs::list_acl(c, "project", &p2)?,
                p.org_id,
                json!({ "principal_type": pt, "principal_id": pi, "role": role, "can_export": ex }),
            ))
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "permission.set",
        "project",
        Some(pid),
        &ctx.ip,
        principal,
    )
    .await?;
    Ok(Json(entries))
}

pub async fn delete_permission(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((pid, ptype, principal)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    let (uid, p2, pt, pi) = (
        ctx.user.id.clone(),
        pid.clone(),
        ptype.clone(),
        principal.clone(),
    );
    let org_id = st
        .db
        .call(move |c| {
            let p = visible_project(c, &uid, &p2)?;
            if !access::project(c, &uid, &p2)?.is_some_and(|a| a.can_manage()) {
                return Err(ApiError::forbidden("project owner role required"));
            }
            if !docs::delete_acl(c, "project", &p2, &pt, &pi)? {
                return Err(ApiError::not_found("permission"));
            }
            Ok(p.org_id)
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "permission.remove",
        "project",
        Some(pid),
        &ctx.ip,
        json!({ "principal_type": ptype, "principal_id": principal }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
