//! Organizations, members, invites and (nested) teams.

use crate::error::{ApiError, ApiResult};
use crate::perm::OrgRole;
use crate::store::unique_violation;
use crate::store::users::UserRef;
use crate::util::{new_id, new_secret, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Org {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    /// The caller's role in this org (absent where not meaningful).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<OrgRole>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Member {
    pub user: UserRef,
    pub email: String,
    pub role: OrgRole,
    pub created_at: i64,
    /// Last authenticated request, at minute resolution: `Some(None)` for
    /// someone not seen since the server started recording it. Only org
    /// admins get it; for everyone else it is `None` and left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_active_at: Option<Option<i64>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Invite {
    pub id: String,
    pub org_id: String,
    pub email: String,
    pub role: OrgRole,
    pub invited_by: String,
    pub created_at: i64,
    pub accepted_at: Option<i64>,
    /// When the invitation was last emailed; `None` if it never was.
    pub sent_at: Option<i64>,
    /// Where the invited person signs up (set by the API, which knows the
    /// public URL).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signup_url: Option<String>,
    /// Single-use invitation secret included in `signup_url`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Team {
    pub id: String,
    pub org_id: String,
    pub name: String,
    pub parent_team_id: Option<String>,
    pub created_at: i64,
    pub member_count: i64,
}

fn parse_org_role(s: String) -> OrgRole {
    s.parse().unwrap_or(OrgRole::Guest)
}

pub fn create(c: &Connection, name: &str, owner: &str) -> ApiResult<Org> {
    let org = Org {
        id: new_id(),
        name: name.to_string(),
        created_at: now_ms(),
        role: Some(OrgRole::Owner),
    };
    c.execute(
        "INSERT INTO orgs (id, name, created_at) VALUES (?1, ?2, ?3)",
        params![org.id, org.name, org.created_at],
    )?;
    add_member(c, &org.id, owner, OrgRole::Owner)?;
    Ok(org)
}

pub fn get(c: &Connection, org_id: &str) -> ApiResult<Org> {
    c.query_row(
        "SELECT id, name, created_at FROM orgs WHERE id = ?1",
        [org_id],
        |r| {
            Ok(Org {
                id: r.get(0)?,
                name: r.get(1)?,
                created_at: r.get(2)?,
                role: None,
            })
        },
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("organization"))
}

pub fn rename(c: &Connection, org_id: &str, name: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE orgs SET name = ?1 WHERE id = ?2",
        params![name, org_id],
    )?;
    Ok(())
}

pub fn list_for_user(c: &Connection, user_id: &str) -> ApiResult<Vec<Org>> {
    let mut st = c.prepare(
        "SELECT o.id, o.name, o.created_at, m.role FROM orgs o
         JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ?1 ORDER BY o.created_at",
    )?;
    let rows = st.query_map([user_id], |r| {
        Ok(Org {
            id: r.get(0)?,
            name: r.get(1)?,
            created_at: r.get(2)?,
            role: Some(parse_org_role(r.get(3)?)),
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn member_role(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<Option<OrgRole>> {
    Ok(c.query_row(
        "SELECT role FROM org_members WHERE org_id = ?1 AND user_id = ?2",
        params![org_id, user_id],
        |r| r.get::<_, String>(0),
    )
    .optional()?
    .map(parse_org_role))
}

pub fn add_member(c: &Connection, org_id: &str, user_id: &str, role: OrgRole) -> ApiResult<()> {
    // Never downgrade an existing member through an invite; consented = 1 marks
    // an active membership the user created or explicitly accepted.
    c.execute(
        "INSERT INTO org_members (org_id, user_id, role, created_at, consented) VALUES (?1, ?2, ?3, ?4, 1)
         ON CONFLICT(org_id, user_id) DO UPDATE SET consented = 1",
        params![org_id, user_id, role.as_str(), now_ms()],
    )?;
    Ok(())
}

/// Add an existing user unilaterally via org invite (`consented = 0` until they
/// explicitly accept). Existing consented members keep `consented = 1`.
pub fn add_invited_member(
    c: &Connection,
    org_id: &str,
    user_id: &str,
    role: OrgRole,
) -> ApiResult<()> {
    c.execute(
        "INSERT INTO org_members (org_id, user_id, role, created_at, consented) VALUES (?1, ?2, ?3, ?4, 0)
         ON CONFLICT(org_id, user_id) DO NOTHING",
        params![org_id, user_id, role.as_str(), now_ms()],
    )?;
    Ok(())
}

pub fn member_consented(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<bool> {
    Ok(c.query_row(
        "SELECT consented FROM org_members WHERE org_id = ?1 AND user_id = ?2",
        params![org_id, user_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()?
    .is_some_and(|v| v != 0))
}

pub fn accept_membership(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE org_members SET consented = 1 WHERE org_id = ?1 AND user_id = ?2",
        params![org_id, user_id],
    )? > 0)
}

/// Whether `user_id` belongs to another organization besides `org_id` that is
/// not merely their own empty solo personal workspace (i.e., another org with
/// other members, non-owner role, projects, SSO/SAML, or SCIM management).
pub fn has_other_real_org(c: &Connection, user_id: &str, org_id: &str) -> ApiResult<bool> {
    Ok(c.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM org_members m
            WHERE m.user_id = ?1 AND m.org_id <> ?2
              AND (
                  m.role <> 'owner'
                  OR (SELECT COUNT(*) FROM org_members m2 WHERE m2.org_id = m.org_id) > 1
                  OR EXISTS (SELECT 1 FROM projects p WHERE p.org_id = m.org_id)
                  OR EXISTS (SELECT 1 FROM org_sso s WHERE s.org_id = m.org_id)
                  OR EXISTS (SELECT 1 FROM org_saml s WHERE s.org_id = m.org_id)
                  OR EXISTS (SELECT 1 FROM scim_users su WHERE su.org_id = m.org_id AND su.user_id = ?1)
              )
        )",
        params![user_id, org_id],
        |r| r.get(0),
    )?)
}

/// Whether any consented owner/admin of `org_id` has an email on `domain`.
pub fn org_has_domain_admin(c: &Connection, org_id: &str, domain: &str) -> ApiResult<bool> {
    let suffix = format!("%@{}", domain.to_ascii_lowercase());
    Ok(c.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM org_members m
            JOIN users u ON u.id = m.user_id
            WHERE m.org_id = ?1 AND m.consented = 1 AND m.role IN ('owner', 'admin')
              AND LOWER(u.email) LIKE ?2
        )",
        params![org_id, suffix],
        |r| r.get(0),
    )?)
}

/// Whether any existing user on `domain` is outside `org_id` (prevents rogue
/// SSO `enforce` lockout of existing users on unclaimed domains).
pub fn has_outsider_on_domain(c: &Connection, org_id: &str, domain: &str) -> ApiResult<bool> {
    let suffix = format!("%@{}", domain.to_ascii_lowercase());
    Ok(c.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM users u
            WHERE LOWER(u.email) LIKE ?2
              AND NOT EXISTS (
                  SELECT 1 FROM org_members m WHERE m.org_id = ?1 AND m.user_id = u.id
              )
        )",
        params![org_id, suffix],
        |r| r.get(0),
    )?)
}

pub fn set_member_role(
    c: &Connection,
    org_id: &str,
    user_id: &str,
    role: OrgRole,
) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE org_members SET role = ?1 WHERE org_id = ?2 AND user_id = ?3",
        params![role.as_str(), org_id, user_id],
    )? > 0)
}

/// Atomically remove `user_id` from `org_id`, its teams, and every direct
/// project/document ACL in `org_id`.
pub fn remove_member(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<bool> {
    c.execute_batch("SAVEPOINT remove_member")?;
    let res = (|| -> ApiResult<bool> {
        c.execute(
            "DELETE FROM team_members WHERE user_id = ?1 AND team_id IN (SELECT id FROM teams WHERE org_id = ?2)",
            params![user_id, org_id],
        )?;
        c.execute(
            "DELETE FROM acl
             WHERE principal_type = 'user' AND principal_id = ?1
               AND (
                   (resource_type = 'project' AND resource_id IN (SELECT id FROM projects WHERE org_id = ?2))
                OR (resource_type = 'document' AND resource_id IN (
                       SELECT d.id FROM documents d JOIN projects p ON p.id = d.project_id WHERE p.org_id = ?2
                   ))
               )",
            params![user_id, org_id],
        )?;
        let removed = c.execute(
            "DELETE FROM org_members WHERE org_id = ?1 AND user_id = ?2",
            params![org_id, user_id],
        )? > 0;
        Ok(removed)
    })();
    match res {
        Ok(v) => {
            c.execute_batch("RELEASE SAVEPOINT remove_member")?;
            Ok(v)
        }
        Err(e) => {
            let _ = c.execute_batch(
                "ROLLBACK TO SAVEPOINT remove_member; RELEASE SAVEPOINT remove_member",
            );
            Err(e)
        }
    }
}

pub fn count_owners(c: &Connection, org_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM org_members WHERE org_id = ?1 AND role = 'owner'",
        [org_id],
        |r| r.get(0),
    )?)
}

/// The org's members; `with_activity` adds `last_active_at` (for admins).
pub fn members(c: &Connection, org_id: &str, with_activity: bool) -> ApiResult<Vec<Member>> {
    let mut st = c.prepare(
        "SELECT u.id, u.name, u.email, m.role, m.created_at, u.last_active_at FROM org_members m
         JOIN users u ON u.id = m.user_id WHERE m.org_id = ?1 ORDER BY u.name",
    )?;
    let rows = st.query_map([org_id], |r| {
        Ok(Member {
            user: UserRef {
                id: r.get(0)?,
                name: r.get(1)?,
            },
            email: r.get(2)?,
            role: parse_org_role(r.get(3)?),
            created_at: r.get(4)?,
            last_active_at: with_activity.then_some(r.get(5)?),
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn invite_from_row(r: &rusqlite::Row) -> rusqlite::Result<Invite> {
    Ok(Invite {
        id: r.get("id")?,
        org_id: r.get("org_id")?,
        email: r.get("email")?,
        role: parse_org_role(r.get("role")?),
        invited_by: r.get("invited_by")?,
        created_at: r.get("created_at")?,
        accepted_at: r.get("accepted_at")?,
        sent_at: r.get("sent_at")?,
        signup_url: None,
        token: r.get("token")?,
    })
}

pub fn create_invite(
    c: &Connection,
    org_id: &str,
    email: &str,
    role: OrgRole,
    by: &str,
) -> ApiResult<Invite> {
    let token = new_secret("gci_");
    let inv = Invite {
        id: new_id(),
        org_id: org_id.into(),
        email: email.into(),
        role,
        invited_by: by.into(),
        created_at: now_ms(),
        accepted_at: None,
        sent_at: None,
        signup_url: None,
        token: Some(token.clone()),
    };
    c.execute(
        "INSERT INTO invites (id, org_id, email, role, invited_by, created_at, token) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![inv.id, inv.org_id, inv.email, role.as_str(), inv.invited_by, inv.created_at, token],
    )?;
    Ok(inv)
}

pub fn pending_invites(c: &Connection, org_id: &str) -> ApiResult<Vec<Invite>> {
    let mut st = c.prepare(
        "SELECT * FROM invites WHERE org_id = ?1 AND accepted_at IS NULL ORDER BY created_at",
    )?;
    let rows = st.query_map([org_id], invite_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// A pending invitation of the org.
pub fn pending_invite(c: &Connection, org_id: &str, id: &str) -> ApiResult<Option<Invite>> {
    Ok(c.query_row(
        "SELECT * FROM invites WHERE id = ?1 AND org_id = ?2 AND accepted_at IS NULL",
        params![id, org_id],
        invite_from_row,
    )
    .optional()?)
}

pub fn mark_invite_sent(c: &Connection, id: &str, at: i64) -> ApiResult<()> {
    c.execute(
        "UPDATE invites SET sent_at = ?1 WHERE id = ?2",
        params![at, id],
    )?;
    Ok(())
}

pub fn delete_invite(c: &Connection, org_id: &str, id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "DELETE FROM invites WHERE id = ?1 AND org_id = ?2 AND accepted_at IS NULL",
        params![id, org_id],
    )? > 0)
}

/// Accept a single pending invite matching both its secret `token` and `email`.
pub fn accept_invite_by_token(
    c: &Connection,
    user_id: &str,
    email: &str,
    token: &str,
) -> ApiResult<Option<Invite>> {
    let token = token.trim();
    if token.is_empty() {
        return Ok(None);
    }
    let inv = c
        .query_row(
            "SELECT * FROM invites WHERE token = ?1 AND email = ?2 AND accepted_at IS NULL",
            params![token, email],
            invite_from_row,
        )
        .optional()?;
    if let Some(inv) = inv {
        add_member(c, &inv.org_id, user_id, inv.role)?;
        c.execute(
            "UPDATE invites SET accepted_at = ?1 WHERE id = ?2",
            params![now_ms(), inv.id],
        )?;
        Ok(Some(inv))
    } else {
        Ok(None)
    }
}

/// Apply pending invites scoped to a single verified SSO/SAML org only.
pub fn accept_invites_for_org(
    c: &Connection,
    org_id: &str,
    user_id: &str,
    email: &str,
) -> ApiResult<Vec<Invite>> {
    let mut st = c.prepare(
        "SELECT * FROM invites WHERE org_id = ?1 AND email = ?2 AND accepted_at IS NULL",
    )?;
    let invites: Vec<Invite> = st
        .query_map(params![org_id, email], invite_from_row)?
        .collect::<Result<_, _>>()?;
    for inv in &invites {
        add_member(c, &inv.org_id, user_id, inv.role)?;
        c.execute(
            "UPDATE invites SET accepted_at = ?1 WHERE id = ?2",
            params![now_ms(), inv.id],
        )?;
    }
    Ok(invites)
}

// ------------------------------------------------------------------ teams

fn team_from_row(r: &rusqlite::Row) -> rusqlite::Result<Team> {
    Ok(Team {
        id: r.get("id")?,
        org_id: r.get("org_id")?,
        name: r.get("name")?,
        parent_team_id: r.get("parent_team_id")?,
        created_at: r.get("created_at")?,
        member_count: r.get("member_count")?,
    })
}

const TEAM_SELECT: &str = "SELECT t.*, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count FROM teams t";

pub fn create_team(
    c: &Connection,
    org_id: &str,
    name: &str,
    parent: Option<&str>,
) -> ApiResult<Team> {
    if let Some(p) = parent {
        let t = get_team(c, p)?;
        if t.org_id != org_id {
            return Err(ApiError::bad("parent team belongs to another organization"));
        }
    }
    let id = new_id();
    c.execute(
        "INSERT INTO teams (id, org_id, name, parent_team_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, org_id, name, parent, now_ms()],
    )
    .map_err(|e| unique_violation(e, "team exists"))?;
    get_team(c, &id)
}

pub fn get_team(c: &Connection, id: &str) -> ApiResult<Team> {
    c.query_row(
        &format!("{TEAM_SELECT} WHERE t.id = ?1"),
        [id],
        team_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("team"))
}

pub fn list_teams(c: &Connection, org_id: &str) -> ApiResult<Vec<Team>> {
    let mut st = c.prepare(&format!(
        "{TEAM_SELECT} WHERE t.org_id = ?1 ORDER BY t.name"
    ))?;
    let rows = st.query_map([org_id], team_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn update_team(
    c: &Connection,
    id: &str,
    name: Option<&str>,
    parent: Option<Option<&str>>,
) -> ApiResult<Team> {
    let team = get_team(c, id)?;
    if let Some(n) = name {
        c.execute("UPDATE teams SET name = ?1 WHERE id = ?2", params![n, id])?;
    }
    if let Some(parent) = parent {
        if let Some(p) = parent {
            let pt = get_team(c, p)?;
            if pt.org_id != team.org_id {
                return Err(ApiError::bad("parent team belongs to another organization"));
            }
            // Reject cycles: the new parent must not be this team or one of its descendants.
            let mut cur = Some(p.to_string());
            while let Some(t) = cur {
                if t == id {
                    return Err(ApiError::bad("team hierarchy would contain a cycle"));
                }
                cur = get_team(c, &t)?.parent_team_id;
            }
        }
        c.execute(
            "UPDATE teams SET parent_team_id = ?1 WHERE id = ?2",
            params![parent, id],
        )?;
    }
    get_team(c, id)
}

pub fn delete_team(c: &Connection, id: &str) -> ApiResult<()> {
    c.execute(
        "DELETE FROM acl WHERE principal_type = 'team' AND principal_id = ?1",
        [id],
    )?;
    c.execute("DELETE FROM teams WHERE id = ?1", [id])?;
    Ok(())
}

pub fn team_members(c: &Connection, team_id: &str) -> ApiResult<Vec<UserRef>> {
    let mut st = c.prepare(
        "SELECT u.id, u.name FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.team_id = ?1 ORDER BY u.name",
    )?;
    let rows = st.query_map([team_id], |r| {
        Ok(UserRef {
            id: r.get(0)?,
            name: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn add_team_member(c: &Connection, team_id: &str, user_id: &str) -> ApiResult<()> {
    c.execute(
        "INSERT INTO team_members (team_id, user_id, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT DO NOTHING",
        params![team_id, user_id, now_ms()],
    )?;
    Ok(())
}

pub fn remove_team_member(c: &Connection, team_id: &str, user_id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "DELETE FROM team_members WHERE team_id = ?1 AND user_id = ?2",
        params![team_id, user_id],
    )? > 0)
}
