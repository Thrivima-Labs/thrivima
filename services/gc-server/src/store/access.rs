//! Effective-access queries (see `perm.rs` for the folding rules).

use crate::error::ApiResult;
use crate::perm::{effective, Access, OrgRole, Role};
use rusqlite::{params, Connection, OptionalExtension};

/// CTE: `my_teams(id)` = teams user `?1` is in, plus all their ancestors.
/// `UNION` (not `UNION ALL`) terminates even if a cycle slipped in.
pub const MY_TEAMS_CTE: &str = "WITH RECURSIVE my_teams(id) AS (
    SELECT team_id FROM team_members WHERE user_id = ?1
    UNION
    SELECT t.parent_team_id FROM teams t JOIN my_teams m ON t.id = m.id
    WHERE t.parent_team_id IS NOT NULL)";

/// ACL principal match for user `?1` (requires [`MY_TEAMS_CTE`]).
pub const PRINCIPAL_MATCH: &str = "((a.principal_type = 'user' AND a.principal_id = ?1)
    OR (a.principal_type = 'team' AND a.principal_id IN (SELECT id FROM my_teams)))";

/// Visibility predicate for a document `d` in project `p` for user `?1`
/// (requires [`MY_TEAMS_CTE`]).
pub const DOC_VISIBLE: &str = "(EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = p.org_id
        AND om.user_id = ?1 AND om.role IN ('owner', 'admin'))
    OR EXISTS (SELECT 1 FROM acl a WHERE
        ((a.resource_type = 'document' AND a.resource_id = d.id)
          OR (a.resource_type = 'project' AND a.resource_id = p.id))
        AND ((a.principal_type = 'user' AND a.principal_id = ?1)
          OR (a.principal_type = 'team' AND a.principal_id IN (SELECT id FROM my_teams)))))";

fn grants(
    c: &Connection,
    user_id: &str,
    doc_id: Option<&str>,
    project_id: &str,
) -> ApiResult<Vec<(Role, bool)>> {
    let sql = format!(
        "{MY_TEAMS_CTE} SELECT a.role, a.can_export FROM acl a
         WHERE ((a.resource_type = 'document' AND a.resource_id = ?2)
             OR (a.resource_type = 'project' AND a.resource_id = ?3))
           AND {PRINCIPAL_MATCH}"
    );
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(params![user_id, doc_id.unwrap_or(""), project_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (role, ex) = row?;
        if let Ok(role) = role.parse() {
            out.push((role, ex));
        }
    }
    Ok(out)
}

fn org_role(c: &Connection, org_id: &str, user_id: &str) -> ApiResult<Option<OrgRole>> {
    crate::store::orgs::member_role(c, org_id, user_id)
}

/// Effective access of `user_id` on a document, or `None` (no access / no such document).
pub fn document(c: &Connection, user_id: &str, doc_id: &str) -> ApiResult<Option<Access>> {
    let loc: Option<(String, String)> = c
        .query_row(
            "SELECT d.project_id, p.org_id FROM documents d JOIN projects p ON p.id = d.project_id
             WHERE d.id = ?1",
            [doc_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((project_id, org_id)) = loc else {
        return Ok(None);
    };
    let g = grants(c, user_id, Some(doc_id), &project_id)?;
    Ok(effective(&g, org_role(c, &org_id, user_id)?))
}

/// Effective access on a project (project-level entries and org role only).
pub fn project(c: &Connection, user_id: &str, project_id: &str) -> ApiResult<Option<Access>> {
    let org_id: Option<String> = c
        .query_row(
            "SELECT org_id FROM projects WHERE id = ?1",
            [project_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(org_id) = org_id else {
        return Ok(None);
    };
    let g = grants(c, user_id, None, project_id)?;
    Ok(effective(&g, org_role(c, &org_id, user_id)?))
}

/// Does the user see anything in this project (project grant or any document grant)?
pub fn project_visible(c: &Connection, user_id: &str, project_id: &str) -> ApiResult<bool> {
    if project(c, user_id, project_id)?.is_some() {
        return Ok(true);
    }
    let sql = format!(
        "{MY_TEAMS_CTE} SELECT EXISTS (SELECT 1 FROM documents d JOIN projects p ON p.id = d.project_id
         WHERE p.id = ?2 AND {DOC_VISIBLE})"
    );
    Ok(c.query_row(&sql, params![user_id, project_id], |r| r.get(0))?)
}
