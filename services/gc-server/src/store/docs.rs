//! Projects, documents, ACL entries, share links, stars and recents.

use crate::error::{ApiError, ApiResult};
use crate::perm::Role;
use crate::store::access::{self, DOC_VISIBLE, MY_TEAMS_CTE};
use crate::store::users::UserRef;
use crate::util::{hash_secret, new_id, new_secret, now_ms};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub id: String,
    pub org_id: String,
    pub name: String,
    pub description: String,
    pub created_by: String,
    pub created_at: i64,
    pub document_count: i64,
    /// Caller's project-level role; `null` when access is only via individual documents.
    pub role: Option<Role>,
}

fn project_from_row(r: &Row) -> rusqlite::Result<Project> {
    Ok(Project {
        id: r.get("id")?,
        org_id: r.get("org_id")?,
        name: r.get("name")?,
        description: r.get("description")?,
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        document_count: r.get("document_count")?,
        role: None,
    })
}

const PROJECT_SELECT: &str = "SELECT p.*, (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id AND d.trashed_at IS NULL) AS document_count FROM projects p";

pub fn create_project(
    c: &Connection,
    org_id: &str,
    name: &str,
    description: &str,
    user_id: &str,
) -> ApiResult<Project> {
    let id = new_id();
    c.execute(
        "INSERT INTO projects (id, org_id, name, description, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, org_id, name, description, user_id, now_ms()],
    )?;
    set_acl(
        c,
        "project",
        &id,
        "user",
        user_id,
        Role::Owner,
        true,
        user_id,
    )?;
    get_project(c, &id)
}

pub fn get_project(c: &Connection, id: &str) -> ApiResult<Project> {
    c.query_row(
        &format!("{PROJECT_SELECT} WHERE p.id = ?1"),
        [id],
        project_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("project"))
}

pub fn visible_document_count(c: &Connection, user_id: &str, project_id: &str) -> ApiResult<i64> {
    let sql = format!(
        "{MY_TEAMS_CTE} SELECT COUNT(*) FROM documents d JOIN projects p ON p.id = d.project_id
         WHERE p.id = ?2 AND d.trashed_at IS NULL AND {DOC_VISIBLE}"
    );
    Ok(c.query_row(&sql, params![user_id, project_id], |r| r.get(0))?)
}

pub fn list_projects(
    c: &Connection,
    user_id: &str,
    org_id: Option<&str>,
) -> ApiResult<Vec<Project>> {
    let mut st = c.prepare(&format!(
        "{PROJECT_SELECT} WHERE (?1 IS NULL OR p.org_id = ?1) ORDER BY p.name"
    ))?;
    let all: Vec<Project> = st
        .query_map([org_id], project_from_row)?
        .collect::<Result<_, _>>()?;
    let mut out = Vec::new();
    for mut p in all {
        if access::project_visible(c, user_id, &p.id)? {
            let proj_access = access::project(c, user_id, &p.id)?;
            p.role = proj_access.map(|a| a.role);
            if proj_access.is_none() {
                p.document_count = visible_document_count(c, user_id, &p.id)?;
            }
            out.push(p);
        }
    }
    Ok(out)
}

pub fn update_project(
    c: &Connection,
    id: &str,
    name: Option<&str>,
    description: Option<&str>,
) -> ApiResult<()> {
    if let Some(n) = name {
        c.execute(
            "UPDATE projects SET name = ?1 WHERE id = ?2",
            params![n, id],
        )?;
    }
    if let Some(d) = description {
        c.execute(
            "UPDATE projects SET description = ?1 WHERE id = ?2",
            params![d, id],
        )?;
    }
    Ok(())
}

pub fn delete_project(c: &Connection, id: &str) -> ApiResult<()> {
    let n: i64 = c.query_row(
        "SELECT COUNT(*) FROM documents WHERE project_id = ?1",
        [id],
        |r| r.get(0),
    )?;
    if n > 0 {
        return Err(ApiError::conflict(
            "project still contains documents (including trashed ones)",
        ));
    }
    c.execute(
        "DELETE FROM acl WHERE resource_type = 'project' AND resource_id = ?1",
        [id],
    )?;
    c.execute("DELETE FROM projects WHERE id = ?1", [id])?;
    Ok(())
}

// ------------------------------------------------------------------ documents

#[derive(Debug, Clone, Serialize)]
pub struct DocInfo {
    pub id: String,
    pub project_id: String,
    pub project_name: String,
    pub org_id: String,
    pub name: String,
    pub description: String,
    pub folder: String,
    pub created_by: UserRef,
    pub created_at: i64,
    pub updated_at: i64,
    pub trashed_at: Option<i64>,
    pub starred: bool,
    pub last_visited_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_updated_at: Option<i64>,
    /// Caller's effective role (filled by the caller of the query).
    pub role: Option<Role>,
    pub can_export: bool,
    /// The free plan's limits on this document (filled by `api::load_doc`), for
    /// the document page's notice. Absent when nothing limits it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<DocPlanInfo>,
}

/// The free plan's limits on one document, as the document page shows them.
#[derive(Debug, Clone, Serialize)]
pub struct DocPlanInfo {
    /// Read-only: not one of its creator's first `document_limit` documents.
    pub locked: bool,
    pub document_limit: i64,
    pub component_limit: i64,
    pub assembly_limit: i64,
}

const DOC_SELECT: &str = "SELECT d.*, p.name AS project_name, p.org_id AS org_id, u.name AS creator_name,
    EXISTS (SELECT 1 FROM stars s WHERE s.user_id = ?1 AND s.document_id = d.id) AS starred,
    (SELECT v.visited_at FROM doc_visits v WHERE v.user_id = ?1 AND v.document_id = d.id) AS visited,
    (SELECT t.updated_at FROM doc_thumbnails t WHERE t.document_id = d.id AND t.data IS NOT NULL) AS thumbnail_updated_at
    FROM documents d JOIN projects p ON p.id = d.project_id LEFT JOIN users u ON u.id = d.created_by";

fn doc_from_row(r: &Row) -> rusqlite::Result<DocInfo> {
    Ok(DocInfo {
        id: r.get("id")?,
        project_id: r.get("project_id")?,
        project_name: r.get("project_name")?,
        org_id: r.get("org_id")?,
        name: r.get("name")?,
        description: r.get("description")?,
        folder: r.get("folder")?,
        created_by: UserRef {
            id: r.get("created_by")?,
            name: r
                .get::<_, Option<String>>("creator_name")?
                .unwrap_or_default(),
        },
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        trashed_at: r.get("trashed_at")?,
        starred: r.get("starred")?,
        last_visited_at: r.get("visited")?,
        thumbnail_updated_at: r.get("thumbnail_updated_at")?,
        role: None,
        can_export: false,
        plan: None,
    })
}

pub fn insert_document(
    c: &Connection,
    id: &str,
    project_id: &str,
    name: &str,
    description: &str,
    folder: &str,
    user_id: &str,
) -> ApiResult<()> {
    let now = now_ms();
    c.execute(
        "INSERT INTO documents (id, project_id, name, description, folder, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![id, project_id, name, description, folder, user_id, now],
    )?;
    set_acl(
        c,
        "document",
        id,
        "user",
        user_id,
        Role::Owner,
        true,
        user_id,
    )?;
    Ok(())
}

/// Document metadata as seen by `user_id` (starred/visited), without the role.
pub fn get_document(c: &Connection, user_id: &str, id: &str) -> ApiResult<DocInfo> {
    c.query_row(
        &format!("{DOC_SELECT} WHERE d.id = ?2"),
        params![user_id, id],
        doc_from_row,
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("document"))
}

#[derive(Debug, Default, Clone)]
pub struct DocFilter {
    pub q: Option<String>,
    pub project_id: Option<String>,
    pub starred: bool,
    pub trashed: bool,
    pub recent: bool,
    pub limit: i64,
    pub offset: i64,
}

pub fn list_documents(c: &Connection, user_id: &str, f: &DocFilter) -> ApiResult<Vec<DocInfo>> {
    let mut sql = format!("{MY_TEAMS_CTE} {DOC_SELECT} WHERE {DOC_VISIBLE}");
    let mut args: Vec<String> = vec![user_id.to_string()];
    if f.trashed {
        sql.push_str(" AND d.trashed_at IS NOT NULL");
    } else {
        sql.push_str(" AND d.trashed_at IS NULL");
    }
    if let Some(q) = f.q.as_deref().filter(|q| !q.trim().is_empty()) {
        args.push(format!(
            "%{}%",
            q.trim()
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        ));
        sql.push_str(&format!(
            " AND (d.name LIKE ?{0} ESCAPE '\\' OR d.description LIKE ?{0} ESCAPE '\\')",
            args.len()
        ));
    }
    if let Some(p) = &f.project_id {
        args.push(p.clone());
        sql.push_str(&format!(" AND d.project_id = ?{}", args.len()));
    }
    if f.starred {
        sql.push_str(
            " AND EXISTS (SELECT 1 FROM stars s WHERE s.user_id = ?1 AND s.document_id = d.id)",
        );
    }
    if f.recent {
        sql.push_str(
            " AND EXISTS (SELECT 1 FROM doc_visits v WHERE v.user_id = ?1 AND v.document_id = d.id)
              ORDER BY visited DESC",
        );
    } else {
        sql.push_str(" ORDER BY d.updated_at DESC");
    }
    sql.push_str(&format!(
        " LIMIT {} OFFSET {}",
        f.limit.clamp(1, 500),
        f.offset.max(0)
    ));
    let mut st = c.prepare(&sql)?;
    let docs: Vec<DocInfo> = st
        .query_map(params_from_iter(args.iter()), doc_from_row)?
        .collect::<Result<_, _>>()?;
    let mut out = Vec::with_capacity(docs.len());
    for mut d in docs {
        if let Some(a) = access::document(c, user_id, &d.id)? {
            d.role = Some(a.role);
            d.can_export = a.can_export;
            out.push(d);
        }
    }
    Ok(out)
}

pub fn update_document(
    c: &Connection,
    id: &str,
    name: Option<&str>,
    description: Option<&str>,
    folder: Option<&str>,
) -> ApiResult<()> {
    let now = now_ms();
    if let Some(v) = name {
        c.execute(
            "UPDATE documents SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )?;
    }
    if let Some(v) = description {
        c.execute(
            "UPDATE documents SET description = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )?;
    }
    if let Some(v) = folder {
        c.execute(
            "UPDATE documents SET folder = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )?;
    }
    Ok(())
}

pub fn move_document(c: &Connection, id: &str, project_id: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE documents SET project_id = ?1, updated_at = ?2 WHERE id = ?3",
        params![project_id, now_ms(), id],
    )?;
    Ok(())
}

pub fn set_trashed(c: &Connection, id: &str, trashed: bool) -> ApiResult<()> {
    let at = trashed.then(now_ms);
    c.execute(
        "UPDATE documents SET trashed_at = ?1 WHERE id = ?2",
        params![at, id],
    )?;
    Ok(())
}

pub fn touch(c: &Connection, id: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE documents SET updated_at = ?1 WHERE id = ?2",
        params![now_ms(), id],
    )?;
    Ok(())
}

pub fn set_star(c: &Connection, user_id: &str, doc_id: &str, on: bool) -> ApiResult<()> {
    if on {
        c.execute(
            "INSERT INTO stars (user_id, document_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
            params![user_id, doc_id, now_ms()],
        )?;
    } else {
        c.execute(
            "DELETE FROM stars WHERE user_id = ?1 AND document_id = ?2",
            params![user_id, doc_id],
        )?;
    }
    Ok(())
}

pub fn visit(c: &Connection, user_id: &str, doc_id: &str) -> ApiResult<()> {
    c.execute(
        "INSERT INTO doc_visits (user_id, document_id, visited_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(user_id, document_id) DO UPDATE SET visited_at = excluded.visited_at",
        params![user_id, doc_id, now_ms()],
    )?;
    Ok(())
}

pub fn org_of_document(c: &Connection, doc_id: &str) -> ApiResult<Option<String>> {
    Ok(c.query_row(
        "SELECT p.org_id FROM documents d JOIN projects p ON p.id = d.project_id WHERE d.id = ?1",
        [doc_id],
        |r| r.get(0),
    )
    .optional()?)
}

// ------------------------------------------------------------------ ACL

#[derive(Debug, Clone, Serialize)]
pub struct AclEntry {
    pub resource_type: String,
    pub resource_id: String,
    pub principal_type: String,
    pub principal_id: String,
    /// User or team name.
    pub principal_name: String,
    pub role: Role,
    pub can_export: bool,
    pub granted_by: Option<String>,
    pub created_at: i64,
}

#[allow(clippy::too_many_arguments)]
pub fn set_acl(
    c: &Connection,
    resource_type: &str,
    resource_id: &str,
    principal_type: &str,
    principal_id: &str,
    role: Role,
    can_export: bool,
    granted_by: &str,
) -> ApiResult<()> {
    c.execute(
        "INSERT INTO acl (resource_type, resource_id, principal_type, principal_id, role, can_export, granted_by, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(resource_type, resource_id, principal_type, principal_id)
         DO UPDATE SET role = excluded.role, can_export = excluded.can_export, granted_by = excluded.granted_by",
        params![resource_type, resource_id, principal_type, principal_id, role.as_str(), can_export, granted_by, now_ms()],
    )?;
    Ok(())
}

pub fn delete_acl(
    c: &Connection,
    resource_type: &str,
    resource_id: &str,
    principal_type: &str,
    principal_id: &str,
) -> ApiResult<bool> {
    Ok(c.execute(
        "DELETE FROM acl WHERE resource_type = ?1 AND resource_id = ?2 AND principal_type = ?3 AND principal_id = ?4",
        params![resource_type, resource_id, principal_type, principal_id],
    )? > 0)
}

pub fn list_acl(
    c: &Connection,
    resource_type: &str,
    resource_id: &str,
) -> ApiResult<Vec<AclEntry>> {
    let mut st = c.prepare(
        "SELECT a.*, COALESCE(u.name, t.name, '') AS pname FROM acl a
         LEFT JOIN users u ON a.principal_type = 'user' AND u.id = a.principal_id
         LEFT JOIN teams t ON a.principal_type = 'team' AND t.id = a.principal_id
         WHERE a.resource_type = ?1 AND a.resource_id = ?2 ORDER BY a.created_at",
    )?;
    let rows = st.query_map(params![resource_type, resource_id], |r| {
        Ok(AclEntry {
            resource_type: r.get("resource_type")?,
            resource_id: r.get("resource_id")?,
            principal_type: r.get("principal_type")?,
            principal_id: r.get("principal_id")?,
            principal_name: r.get("pname")?,
            role: r.get::<_, String>("role")?.parse().unwrap_or(Role::Viewer),
            can_export: r.get("can_export")?,
            granted_by: r.get("granted_by")?,
            created_at: r.get("created_at")?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn count_owner_entries(
    c: &Connection,
    resource_type: &str,
    resource_id: &str,
) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM acl WHERE resource_type = ?1 AND resource_id = ?2 AND role = 'owner'",
        params![resource_type, resource_id],
        |r| r.get(0),
    )?)
}

// ------------------------------------------------------------------ share links

#[derive(Debug, Clone, Serialize)]
pub struct ShareLink {
    pub id: String,
    pub document_id: String,
    pub can_export: bool,
    pub created_by: String,
    pub created_at: i64,
    /// Raw token, so the owner can copy the link again. `None` for links
    /// made before tokens were kept (migration 0016): those can only be revoked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

pub fn create_share_link(
    c: &Connection,
    doc_id: &str,
    can_export: bool,
    by: &str,
) -> ApiResult<ShareLink> {
    let token = new_secret("gcl_");
    let link = ShareLink {
        id: new_id(),
        document_id: doc_id.into(),
        can_export,
        created_by: by.into(),
        created_at: now_ms(),
        token: Some(token.clone()),
    };
    c.execute(
        "INSERT INTO share_links (id, document_id, token_hash, token, can_export, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![link.id, doc_id, hash_secret(&token), token, can_export, by, link.created_at],
    )?;
    Ok(link)
}

pub fn list_share_links(c: &Connection, doc_id: &str) -> ApiResult<Vec<ShareLink>> {
    let mut st = c.prepare(
        "SELECT id, document_id, can_export, created_by, created_at, token FROM share_links
         WHERE document_id = ?1 AND revoked_at IS NULL ORDER BY created_at",
    )?;
    let rows = st.query_map([doc_id], |r| {
        Ok(ShareLink {
            id: r.get(0)?,
            document_id: r.get(1)?,
            can_export: r.get(2)?,
            created_by: r.get(3)?,
            created_at: r.get(4)?,
            token: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn revoke_share_link(c: &Connection, doc_id: &str, id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE share_links SET revoked_at = ?1 WHERE id = ?2 AND document_id = ?3 AND revoked_at IS NULL",
        params![now_ms(), id, doc_id],
    )? > 0)
}

/// Resolve a share token to `(document_id, can_export)`.
pub fn resolve_share_token(c: &Connection, token: &str) -> ApiResult<Option<(String, bool)>> {
    Ok(c.query_row(
        "SELECT s.document_id, s.can_export FROM share_links s JOIN documents d ON d.id = s.document_id
         WHERE s.token_hash = ?1 AND s.revoked_at IS NULL AND d.trashed_at IS NULL",
        [hash_secret(token)],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

// ------------------------------------------------------------------ purge

/// A trashed document due for permanent deletion.
#[derive(Debug, Clone, Serialize)]
pub struct TrashedDoc {
    pub id: String,
    pub org_id: String,
    pub name: String,
    pub trashed_at: i64,
}

/// Documents trashed before `cutoff` in `org_id` (all orgs if `None`).
pub fn trashed_before(
    c: &Connection,
    org_id: Option<&str>,
    cutoff: i64,
) -> ApiResult<Vec<TrashedDoc>> {
    let mut st = c.prepare(
        "SELECT d.id, p.org_id, d.name, d.trashed_at FROM documents d JOIN projects p ON p.id = d.project_id
         WHERE d.trashed_at IS NOT NULL AND d.trashed_at < ?1 AND (?2 IS NULL OR p.org_id = ?2)
         ORDER BY d.trashed_at",
    )?;
    let rows = st.query_map(params![cutoff, org_id], |r| {
        Ok(TrashedDoc {
            id: r.get(0)?,
            org_id: r.get(1)?,
            name: r.get(2)?,
            trashed_at: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Permanently delete a document and everything that hangs off it. Returns
/// the ids of its branches (to close live sessions).
pub fn purge_document(c: &mut Connection, doc_id: &str) -> ApiResult<Vec<String>> {
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let branch_ids: Vec<String> = {
        let mut st = tx.prepare("SELECT id FROM branches WHERE document_id = ?1")?;
        let rows = st.query_map([doc_id], |r| r.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    // Tables without a foreign key to documents.
    tx.execute(
        "DELETE FROM acl WHERE resource_type = 'document' AND resource_id = ?1",
        [doc_id],
    )?;
    tx.execute("DELETE FROM notifications WHERE document_id = ?1", [doc_id])?;
    tx.execute("DELETE FROM merges WHERE document_id = ?1", [doc_id])?;
    super::links::delete_document(&tx, doc_id)?;
    // Rows referencing each other (comment replies, releases → versions →
    // branches) go child-first so every statement satisfies the foreign keys.
    tx.execute(
        "DELETE FROM comments WHERE document_id = ?1 AND parent_id IS NOT NULL",
        [doc_id],
    )?;
    tx.execute("DELETE FROM comments WHERE document_id = ?1", [doc_id])?;
    tx.execute("DELETE FROM releases WHERE document_id = ?1", [doc_id])?;
    tx.execute("DELETE FROM reviews WHERE document_id = ?1", [doc_id])?;
    tx.execute("DELETE FROM versions WHERE document_id = ?1", [doc_id])?;
    tx.execute("DELETE FROM branches WHERE document_id = ?1", [doc_id])?;
    tx.execute(
        "DELETE FROM document_blobs WHERE document_id = ?1",
        [doc_id],
    )?;
    tx.execute("DELETE FROM documents WHERE id = ?1", [doc_id])?;
    super::blobs::collect_garbage(&tx)?;
    tx.commit()?;
    Ok(branch_ids)
}
