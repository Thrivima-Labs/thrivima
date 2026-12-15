//! Organizations, members, invites, teams and the org audit log.

use super::account::can_assign;
use super::{audit, parse_role, Body, Q};
use crate::auth::{AuthUser, Ctx, PublicBase};
use crate::error::{ApiError, ApiResult};
use crate::perm::OrgRole;
use crate::state::{Limit, RateLimiter};
use crate::store::audit::{AuditEntry, AuditFilter};
use crate::store::orgs::{self, Invite, Member, Org, Team};
use crate::store::users::{self, UserRef};
use crate::store::{self, notify};
use crate::util::{ms_to_rfc3339, validate_name};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::json;

/// The caller's role in an org; 404 for non-members.
fn org_role(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<OrgRole> {
    orgs::member_role(c, org_id, user_id)?.ok_or_else(|| ApiError::not_found("organization"))
}

pub fn require_admin(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<OrgRole> {
    let r = org_role(c, org_id, user_id)?;
    if !r.is_admin() {
        return Err(ApiError::forbidden("organization admin role required"));
    }
    Ok(r)
}

pub async fn list(State(st): State<AppState>, a: AuthUser) -> ApiResult<Json<Vec<Org>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db.call(move |c| orgs::list_for_user(c, &uid)).await?,
    ))
}

#[derive(Deserialize)]
pub struct NameReq {
    pub name: String,
}

pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<NameReq>,
) -> ApiResult<(StatusCode, Json<Org>)> {
    let name = validate_name("organization name", &req.name, 100)?;
    let uid = ctx.user.id.clone();
    let org = st.db.call(move |c| orgs::create(c, &name, &uid)).await?;
    audit(
        &st,
        Some(org.id.clone()),
        Some(ctx.user.id.clone()),
        "org.create",
        "org",
        Some(org.id.clone()),
        &ctx.ip,
        json!({ "name": org.name }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(org)))
}

pub async fn get(
    State(st): State<AppState>,
    a: AuthUser,
    Path(org_id): Path<String>,
) -> ApiResult<Json<Org>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                let role = org_role(c, &org_id, &uid)?;
                let mut o = orgs::get(c, &org_id)?;
                o.role = Some(role);
                Ok(o)
            })
            .await?,
    ))
}

pub async fn update(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
    Body(req): Body<NameReq>,
) -> ApiResult<Json<Org>> {
    let name = validate_name("organization name", &req.name, 100)?;
    let uid = ctx.user.id.clone();
    let oid = org_id.clone();
    let org = st
        .db
        .call(move |c| {
            let role = require_admin(c, &oid, &uid)?;
            orgs::rename(c, &oid, &name)?;
            let mut o = orgs::get(c, &oid)?;
            o.role = Some(role);
            Ok(o)
        })
        .await?;
    audit(
        &st,
        Some(org_id.clone()),
        Some(ctx.user.id.clone()),
        "org.update",
        "org",
        Some(org_id),
        &ctx.ip,
        json!({ "name": org.name }),
    )
    .await?;
    Ok(Json(org))
}

pub async fn members(
    State(st): State<AppState>,
    a: AuthUser,
    Path(org_id): Path<String>,
) -> ApiResult<Json<Vec<Member>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                let mine = org_role(c, &org_id, &uid)?;
                orgs::members(c, &org_id, mine.is_admin())
            })
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct RoleReq {
    pub role: String,
}

pub async fn set_member_role(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, user_id)): Path<(String, String)>,
    Body(req): Body<RoleReq>,
) -> ApiResult<StatusCode> {
    let role: OrgRole = parse_role(&req.role)?;
    let (uid, oid, target) = (ctx.user.id.clone(), org_id.clone(), user_id.clone());
    let old = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let mine = require_admin(&tx, &oid, &uid)?;
            let old = orgs::member_role(&tx, &oid, &target)?
                .ok_or_else(|| ApiError::not_found("member"))?;
            if !can_assign(mine, role) || (old == OrgRole::Owner && mine != OrgRole::Owner) {
                return Err(ApiError::forbidden(
                    "only owners can grant or revoke the owner role",
                ));
            }
            if old == OrgRole::Owner
                && role != OrgRole::Owner
                && orgs::count_owners(&tx, &oid)? <= 1
            {
                return Err(ApiError::conflict(
                    "an organization needs at least one owner",
                ));
            }
            orgs::set_member_role(&tx, &oid, &target, role)?;
            tx.commit()?;
            Ok(old)
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "org.member.role",
        "user",
        Some(user_id),
        &ctx.ip,
        json!({ "old": old, "new": role }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_member(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, user_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (uid, oid, target) = (ctx.user.id.clone(), org_id.clone(), user_id.clone());
    st.db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let mine = org_role(&tx, &oid, &uid)?;
            // Members may leave; admins may remove others.
            if uid != target && !mine.is_admin() {
                return Err(ApiError::forbidden("organization admin role required"));
            }
            let theirs = orgs::member_role(&tx, &oid, &target)?
                .ok_or_else(|| ApiError::not_found("member"))?;
            if theirs == OrgRole::Owner {
                if mine != OrgRole::Owner {
                    return Err(ApiError::forbidden("only owners can remove owners"));
                }
                if orgs::count_owners(&tx, &oid)? <= 1 {
                    return Err(ApiError::conflict(
                        "an organization needs at least one owner",
                    ));
                }
            }
            orgs::remove_member(&tx, &oid, &target)?;
            tx.commit()?;
            Ok(())
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "org.member.remove",
        "user",
        Some(user_id),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct InviteReq {
    pub email: String,
    pub role: Option<String>,
}

#[derive(Serialize)]
pub struct InviteResp {
    /// `added` (user existed and is now a member) or `pending` (applied when they register).
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<UserRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invite: Option<Invite>,
    /// A pending invitation was emailed (the server sends mail).
    pub emailed: bool,
}

/// Where an invited person signs up: the app opens "Create your account"
/// with the address filled in, carrying the single-use invite token.
fn signup_url(base: &str, email: &str, token: Option<&str>) -> String {
    let mut url = reqwest::Url::parse(&format!("{base}/"))
        .unwrap_or_else(|_| reqwest::Url::parse("http://localhost/").expect("static URL parses"));
    {
        let mut qp = url.query_pairs_mut();
        qp.append_pair("signup", email);
        if let Some(t) = token.filter(|t| !t.is_empty()) {
            qp.append_pair("invite", t);
        }
    }
    url.to_string()
}

fn with_link(mut inv: Invite, base: &str) -> Invite {
    inv.signup_url = Some(signup_url(base, &inv.email, inv.token.as_deref()));
    inv
}

/// Email a pending invitation, when the server sends mail. Returns when it
/// was queued (and records it), or `None` without SMTP.
async fn email_invite(
    st: &AppState,
    inv: &Invite,
    inviter: &str,
    org_name: &str,
) -> ApiResult<Option<i64>> {
    if !st.mailer.enabled() {
        return Ok(None);
    }
    let link = inv.signup_url.clone().unwrap_or_default();
    let role = match inv.role {
        OrgRole::Owner => "an owner",
        OrgRole::Admin => "an admin",
        OrgRole::Member => "a member",
        OrgRole::Guest => "a guest",
    };
    st.mailer.send(
        &inv.email,
        &format!("{inviter} invited you to {org_name} on Thrivima"),
        &format!(
            "Hello,\n\n{inviter} invited you to join {org_name} on Thrivima as {role}.\n\
             Create your account with this email address ({}) to accept:\n\n{link}\n\n\
             If you already have an account under another address, ask {inviter} to invite that one.\n",
            inv.email
        ),
    );
    let (id, at) = (inv.id.clone(), crate::util::now_ms());
    st.db
        .call(move |c| orgs::mark_invite_sent(c, &id, at))
        .await?;
    Ok(Some(at))
}

pub async fn invite(
    State(st): State<AppState>,
    ctx: Ctx,
    PublicBase(base): PublicBase,
    Path(org_id): Path<String>,
    Body(req): Body<InviteReq>,
) -> ApiResult<(StatusCode, Json<InviteResp>)> {
    let role: OrgRole = parse_role(req.role.as_deref().unwrap_or("member"))?;
    let email = req.email.trim().to_lowercase();
    if !email.contains('@') {
        return Err(ApiError::bad("invalid email address"));
    }
    let (uid, oid) = (ctx.user.id.clone(), org_id.clone());
    let (mut resp, org_name) = st
        .db
        .call(move |c| {
            let mine = require_admin(c, &oid, &uid)?;
            if !can_assign(mine, role) {
                return Err(ApiError::forbidden("only owners can invite owners"));
            }
            let org = orgs::get(c, &oid)?;
            if let Some((user, _)) = users::by_email(c, &email)? {
                orgs::add_invited_member(c, &oid, &user.id, role)?;
                notify::create(
                    c,
                    &user.id,
                    "org_invite",
                    Some(&uid),
                    None,
                    &json!({ "org_id": oid, "org_name": org.name, "role": role }),
                )?;
                Ok((
                    InviteResp {
                        status: "added",
                        user: Some(UserRef {
                            id: user.id,
                            name: user.name,
                        }),
                        invite: None,
                        emailed: false,
                    },
                    org.name,
                ))
            } else {
                Ok((
                    InviteResp {
                        status: "pending",
                        user: None,
                        invite: Some(orgs::create_invite(c, &oid, &email, role, &uid)?),
                        emailed: false,
                    },
                    org.name,
                ))
            }
        })
        .await?;
    if let Some(inv) = resp.invite.take() {
        let mut inv = with_link(inv, &base);
        inv.sent_at = email_invite(&st, &inv, &ctx.user.name, &org_name).await?;
        resp.emailed = inv.sent_at.is_some();
        resp.invite = Some(inv);
    }
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "org.invite",
        "org",
        None,
        &ctx.ip,
        json!({ "email": req.email.trim().to_lowercase(), "role": role, "status": resp.status, "emailed": resp.emailed }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(resp)))
}

pub async fn list_invites(
    State(st): State<AppState>,
    a: AuthUser,
    PublicBase(base): PublicBase,
    Path(org_id): Path<String>,
) -> ApiResult<Json<Vec<Invite>>> {
    let uid = a.user.id;
    let invites = st
        .db
        .call(move |c| {
            require_admin(c, &org_id, &uid)?;
            orgs::pending_invites(c, &org_id)
        })
        .await?;
    Ok(Json(
        invites.into_iter().map(|i| with_link(i, &base)).collect(),
    ))
}

#[derive(Serialize)]
pub struct ResendInviteResp {
    pub invite: Invite,
    /// The invitation was emailed again. False when the server sends no
    /// mail: share `invite.signup_url` instead.
    pub emailed: bool,
}

/// Resends allowed per invitation in [`RESEND_WINDOW`], so a held-down
/// button cannot flood someone's inbox.
const RESENDS_PER_WINDOW: u32 = 3;
const RESEND_WINDOW: std::time::Duration = std::time::Duration::from_secs(600);

fn resend_limiter(st: &AppState) -> RateLimiter {
    RateLimiter::new(
        st.state.clone(),
        "invite.resend",
        Limit::new(RESENDS_PER_WINDOW, RESEND_WINDOW),
    )
}

pub async fn resend_invite(
    State(st): State<AppState>,
    ctx: Ctx,
    PublicBase(base): PublicBase,
    Path((org_id, id)): Path<(String, String)>,
) -> ApiResult<Json<ResendInviteResp>> {
    let (uid, oid, iid) = (ctx.user.id.clone(), org_id.clone(), id.clone());
    let (inv, org_name) = st
        .db
        .call(move |c| {
            require_admin(c, &oid, &uid)?;
            let inv = orgs::pending_invite(c, &oid, &iid)?
                .ok_or_else(|| ApiError::not_found("invite"))?;
            Ok((inv, orgs::get(c, &oid)?.name))
        })
        .await?;
    let mut inv = with_link(inv, &base);
    let mut emailed = false;
    if st.mailer.enabled() {
        resend_limiter(&st).check(&inv.id).await?;
        if let Some(at) = email_invite(&st, &inv, &ctx.user.name, &org_name).await? {
            inv.sent_at = Some(at);
            emailed = true;
        }
    }
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "org.invite.resend",
        "invite",
        Some(id),
        &ctx.ip,
        json!({ "email": inv.email, "emailed": emailed }),
    )
    .await?;
    Ok(Json(ResendInviteResp {
        invite: inv,
        emailed,
    }))
}

pub async fn delete_invite(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((org_id, id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (uid, oid, iid) = (ctx.user.id.clone(), org_id.clone(), id.clone());
    let ok = st
        .db
        .call(move |c| {
            require_admin(c, &oid, &uid)?;
            orgs::delete_invite(c, &oid, &iid)
        })
        .await?;
    if !ok {
        return Err(ApiError::not_found("invite"));
    }
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "org.invite.revoke",
        "invite",
        Some(id),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct AcceptInviteReq {
    pub token: String,
}

/// `POST /api/invites/accept`: explicitly accept a pending org invite using its
/// single-use secret token (for an already signed-in user with matching email).
pub async fn accept_invite(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<AcceptInviteReq>,
) -> ApiResult<Json<Invite>> {
    let (uid, email, tok) = (ctx.user.id.clone(), ctx.user.email.clone(), req.token);
    let inv = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let inv = orgs::accept_invite_by_token(&tx, &uid, &email, &tok)?
                .ok_or_else(|| ApiError::bad("invalid or expired invite token"))?;
            tx.commit()?;
            Ok(inv)
        })
        .await?;
    audit(
        &st,
        Some(inv.org_id.clone()),
        Some(ctx.user.id.clone()),
        "org.invite.accept",
        "invite",
        Some(inv.id.clone()),
        &ctx.ip,
        json!({ "role": inv.role }),
    )
    .await?;
    Ok(Json(inv))
}

/// `POST /api/orgs/{org}/accept`: explicitly consent to an org membership.
pub async fn accept_membership(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
) -> ApiResult<StatusCode> {
    let (uid, oid) = (ctx.user.id.clone(), org_id.clone());
    let ok = st
        .db
        .call(move |c| orgs::accept_membership(c, &oid, &uid))
        .await?;
    if !ok {
        return Err(ApiError::not_found("organization"));
    }
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "org.member.accept",
        "user",
        Some(ctx.user.id.clone()),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_teams(
    State(st): State<AppState>,
    a: AuthUser,
    Path(org_id): Path<String>,
) -> ApiResult<Json<Vec<Team>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                org_role(c, &org_id, &uid)?;
                orgs::list_teams(c, &org_id)
            })
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct TeamReq {
    pub name: String,
    pub parent_team_id: Option<String>,
}

pub async fn create_team(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(org_id): Path<String>,
    Body(req): Body<TeamReq>,
) -> ApiResult<(StatusCode, Json<Team>)> {
    let name = validate_name("team name", &req.name, 100)?;
    let (uid, oid) = (ctx.user.id.clone(), org_id.clone());
    let team = st
        .db
        .call(move |c| {
            require_admin(c, &oid, &uid)?;
            orgs::create_team(c, &oid, &name, req.parent_team_id.as_deref())
        })
        .await?;
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "team.create",
        "team",
        Some(team.id.clone()),
        &ctx.ip,
        json!({ "name": team.name, "parent_team_id": team.parent_team_id }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(team)))
}

pub async fn get_team(
    State(st): State<AppState>,
    a: AuthUser,
    Path(team_id): Path<String>,
) -> ApiResult<Json<Team>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                let t = orgs::get_team(c, &team_id)?;
                org_role(c, &t.org_id, &uid).map_err(|_| ApiError::not_found("team"))?;
                Ok(t)
            })
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct UpdateTeamReq {
    pub name: Option<String>,
    /// `null` makes the team top-level; omit to keep the current parent.
    #[serde(default, deserialize_with = "double_option")]
    pub parent_team_id: Option<Option<String>>,
}

fn double_option<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::deserialize(d)?))
}

pub async fn update_team(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(team_id): Path<String>,
    Body(req): Body<UpdateTeamReq>,
) -> ApiResult<Json<Team>> {
    let name = req
        .name
        .as_deref()
        .map(|n| validate_name("team name", n, 100))
        .transpose()?;
    let (uid, tid) = (ctx.user.id.clone(), team_id.clone());
    let team = st
        .db
        .call(move |c| {
            let t = orgs::get_team(c, &tid)?;
            require_admin(c, &t.org_id, &uid).map_err(|e| match e {
                ApiError::NotFound(_) => ApiError::not_found("team"),
                e => e,
            })?;
            orgs::update_team(
                c,
                &tid,
                name.as_deref(),
                req.parent_team_id.as_ref().map(|p| p.as_deref()),
            )
        })
        .await?;
    audit(
        &st,
        Some(team.org_id.clone()),
        Some(ctx.user.id.clone()),
        "team.update",
        "team",
        Some(team_id),
        &ctx.ip,
        json!({ "name": team.name, "parent_team_id": team.parent_team_id }),
    )
    .await?;
    Ok(Json(team))
}

pub async fn delete_team(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(team_id): Path<String>,
) -> ApiResult<StatusCode> {
    let (uid, tid) = (ctx.user.id.clone(), team_id.clone());
    let org_id = st
        .db
        .call(move |c| {
            let t = orgs::get_team(c, &tid)?;
            require_admin(c, &t.org_id, &uid)?;
            orgs::delete_team(c, &tid)?;
            Ok(t.org_id)
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "team.delete",
        "team",
        Some(team_id),
        &ctx.ip,
        json!({}),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn team_members(
    State(st): State<AppState>,
    a: AuthUser,
    Path(team_id): Path<String>,
) -> ApiResult<Json<Vec<UserRef>>> {
    let uid = a.user.id;
    Ok(Json(
        st.db
            .call(move |c| {
                let t = orgs::get_team(c, &team_id)?;
                org_role(c, &t.org_id, &uid).map_err(|_| ApiError::not_found("team"))?;
                orgs::team_members(c, &team_id)
            })
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct AddMemberReq {
    pub user_id: String,
}

pub async fn add_team_member(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(team_id): Path<String>,
    Body(req): Body<AddMemberReq>,
) -> ApiResult<StatusCode> {
    let (uid, tid, target) = (ctx.user.id.clone(), team_id.clone(), req.user_id.clone());
    let org_id = st
        .db
        .call(move |c| {
            let t = orgs::get_team(c, &tid)?;
            require_admin(c, &t.org_id, &uid)?;
            if orgs::member_role(c, &t.org_id, &target)?.is_none() {
                return Err(ApiError::bad("user is not a member of the organization"));
            }
            orgs::add_team_member(c, &tid, &target)?;
            Ok(t.org_id)
        })
        .await?;
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "team.member.add",
        "team",
        Some(team_id),
        &ctx.ip,
        json!({ "user_id": req.user_id }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_team_member(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((team_id, user_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (uid, tid, target) = (ctx.user.id.clone(), team_id.clone(), user_id.clone());
    let org_id = st
        .db
        .call(move |c| {
            let t = orgs::get_team(c, &tid)?;
            require_admin(c, &t.org_id, &uid)?;
            if !orgs::remove_team_member(c, &tid, &target)? {
                return Err(ApiError::not_found("team member"));
            }
            Ok(t.org_id)
        })
        .await?;
    st.hub.recheck_all();
    audit(
        &st,
        Some(org_id),
        Some(ctx.user.id.clone()),
        "team.member.remove",
        "team",
        Some(team_id),
        &ctx.ip,
        json!({ "user_id": user_id }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ audit

#[derive(Deserialize)]
pub struct AuditQ {
    pub action: Option<String>,
    pub actor_id: Option<String>,
    pub target_id: Option<String>,
    pub since: Option<i64>,
    pub until: Option<i64>,
    /// Page cursor: entries with an id below this one (the last id of the
    /// previous page). Several entries can share a millisecond, so paging on
    /// `until` could skip some; ids are unique.
    pub before: Option<i64>,
    pub limit: Option<i64>,
    /// `json` (default) or `csv`.
    pub format: Option<String>,
}

fn csv_field(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub async fn audit_log(
    State(st): State<AppState>,
    a: AuthUser,
    Path(org_id): Path<String>,
    Q(q): Q<AuditQ>,
) -> ApiResult<Response> {
    let uid = a.user.id;
    let is_csv = q.format.as_deref() == Some("csv");
    let limit = if is_csv {
        q.limit.unwrap_or(50_000).clamp(1, 50_000)
    } else {
        q.limit.unwrap_or(500).clamp(1, 10_000)
    };
    let filter = AuditFilter {
        action: q.action,
        actor_id: q.actor_id,
        target_id: q.target_id,
        since: q.since,
        until: q.until,
        before_id: q.before,
        limit,
    };
    let entries: Vec<AuditEntry> = st
        .db
        .call(move |c| {
            require_admin(c, &org_id, &uid)?;
            store::audit::query(c, &org_id, &filter)
        })
        .await?;
    if q.format.as_deref() == Some("csv") {
        let mut out =
            String::from("id,time,actor_id,actor_name,action,target_type,target_id,ip,details\n");
        for e in &entries {
            let row = [
                e.id.to_string(),
                ms_to_rfc3339(e.created_at),
                e.actor_id.clone().unwrap_or_default(),
                e.actor_name.clone().unwrap_or_default(),
                e.action.clone(),
                e.target_type.clone(),
                e.target_id.clone().unwrap_or_default(),
                e.ip.clone().unwrap_or_default(),
                e.details.to_string(),
            ];
            out.push_str(
                &row.iter()
                    .map(|f| csv_field(f))
                    .collect::<Vec<_>>()
                    .join(","),
            );
            out.push('\n');
        }
        return Ok((
            [
                (CONTENT_TYPE, "text/csv; charset=utf-8"),
                (CONTENT_DISPOSITION, "attachment; filename=\"audit.csv\""),
            ],
            out,
        )
            .into_response());
    }
    Ok(Json(entries).into_response())
}
