//! Documents: CRUD, search, recents, stars, trash, move, duplicate, sharing,
//! share links and the export-permission hook.

use super::projects::{resolve_principal, PermissionReq};
use super::{audit, load_doc, require, Body, Q};
use crate::auth::{AuthUser, Ctx};
use crate::error::{ApiError, ApiResult};
use crate::perm::Role;
use crate::store::docs::{self, AclEntry, DocFilter, DocInfo, ShareLink};
use crate::store::thumbnails;
use crate::store::vcs::{self, Branch};
use crate::store::{access, notify};
use crate::util::{new_id, validate_name};
use crate::AppState;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use gc_core::order::key_between;
use gc_core::{apply, Document, Op, PartStudio, ScadFile, Tab, TabKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Semaphore;

/// Cap concurrent server-side auto-thumbnail renders so loading the Home dashboard
/// with many un-pictured documents never starves interactive geometry workers.
static THUMB_RENDER_SEM: Semaphore = Semaphore::const_new(2);
const MAX_THUMBNAIL_BYTES: usize = 512 * 1024;
const THUMB_RENDER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

#[derive(Serialize)]
pub struct DocDetail {
    #[serde(flatten)]
    pub info: DocInfo,
    pub branches: Vec<Branch>,
    /// Name of the default branch (the one created with the document).
    pub default_branch: String,
}

#[derive(Deserialize)]
pub struct ListQ {
    pub q: Option<String>,
    pub project_id: Option<String>,
    #[serde(default)]
    pub starred: bool,
    #[serde(default)]
    pub trashed: bool,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub async fn list(
    State(st): State<AppState>,
    a: AuthUser,
    Q(q): Q<ListQ>,
) -> ApiResult<Json<Vec<DocInfo>>> {
    let uid = a.user.id;
    let f = DocFilter {
        q: q.q,
        project_id: q.project_id,
        starred: q.starred,
        trashed: q.trashed,
        recent: false,
        limit: q.limit.unwrap_or(100),
        offset: q.offset.unwrap_or(0),
    };
    Ok(Json(
        st.db
            .call(move |c| docs::list_documents(c, &uid, &f))
            .await?,
    ))
}

#[derive(Deserialize)]
pub struct RecentQ {
    pub limit: Option<i64>,
}

pub async fn recent(
    State(st): State<AppState>,
    a: AuthUser,
    Q(q): Q<RecentQ>,
) -> ApiResult<Json<Vec<DocInfo>>> {
    let uid = a.user.id;
    let f = DocFilter {
        recent: true,
        limit: q.limit.unwrap_or(20),
        ..Default::default()
    };
    Ok(Json(
        st.db
            .call(move |c| docs::list_documents(c, &uid, &f))
            .await?,
    ))
}

fn short_id(prefix: &str) -> String {
    format!(
        "{prefix}{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    )
}

const DEFAULT_SCAD: &str =
    "// Thrivima SCAD file\nsize = 20; // [5:100]\n\ncube(size, center = true);\n";

/// Initial content for a new document.
pub fn template_doc(id: &str, name: &str, template: &str) -> ApiResult<Document> {
    let mut d = Document::new(id, name);
    let studio = |order: String| Tab {
        id: short_id("ps_"),
        name: "Component 1".into(),
        order,
        kind: TabKind::PartStudio(PartStudio::default()),
    };
    let scad = |order: String| Tab {
        id: short_id("scad_"),
        name: "main.scad".into(),
        order,
        kind: TabKind::Scad(ScadFile {
            source: DEFAULT_SCAD.into(),
        }),
    };
    let first = key_between(None, None);
    let second = key_between(Some(&first), None);
    // OpenSCAD is opt-in (F20): a new document is one Component unless the
    // client asks for code. `default` keeps its old meaning for API clients.
    let tabs = match template {
        "blank" => vec![],
        "part_studio" => vec![studio(first)],
        "part_studio_scad" | "default" => vec![studio(first), scad(second)],
        "scad" => vec![scad(first)],
        other => {
            return Err(ApiError::bad(format!(
            "unknown template `{other}` (blank | part_studio | part_studio_scad | scad | default)"
        )))
        }
    };
    for t in tabs {
        d.tabs.insert(t.id.clone(), t);
    }
    Ok(d)
}

#[derive(Deserialize)]
pub struct CreateReq {
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub folder: String,
    /// blank | part_studio | part_studio_scad (Component + main.scad) | scad |
    /// default (same as part_studio_scad). Default: `part_studio`.
    pub template: Option<String>,
    /// Built-in sample copy (e.g. Desk organizer or Enclosure sample).
    #[serde(default)]
    pub sample: bool,
    /// One more tab the document starts with, whole: a ready-made design. It
    /// is part of the initial state and not an edit, so no undo takes it away.
    pub tab: Option<Tab>,
}

#[derive(Serialize)]
pub struct Created {
    #[serde(flatten)]
    pub detail: DocDetail,
    /// The id of the request's `tab`, now in the document. A client that sent
    /// one and finds none here talks to a server from before it, and adds the
    /// tab with a `create_tab` op.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
}

/// Why a document is being made: the plan's limits differ.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Own,
    Sample,
    Fork,
}

/// Insert a document with `content` as the initial state of its `main` branch.
#[allow(clippy::too_many_arguments)]
async fn insert_doc(
    st: &AppState,
    uid: &str,
    project_id: &str,
    name: &str,
    description: &str,
    folder: &str,
    content: Document,
    is_sample: bool,
) -> ApiResult<DocDetail> {
    let origin = if is_sample {
        Origin::Sample
    } else {
        Origin::Own
    };
    insert_doc_from(
        st,
        uid,
        project_id,
        name,
        description,
        folder,
        content,
        origin,
        |_, _| Ok(()),
    )
    .await
}

/// [`insert_doc`], then `fill` writes more (history, files) to the new
/// `main` branch in the same transaction: a failure leaves no document.
#[allow(clippy::too_many_arguments)]
pub async fn insert_doc_with<F>(
    st: &AppState,
    uid: &str,
    project_id: &str,
    name: &str,
    description: &str,
    folder: &str,
    content: Document,
    fill: F,
) -> ApiResult<DocDetail>
where
    F: FnOnce(&rusqlite::Connection, &Branch) -> ApiResult<()> + Send + 'static,
{
    insert_doc_from(
        st,
        uid,
        project_id,
        name,
        description,
        folder,
        content,
        Origin::Own,
        fill,
    )
    .await
}

/// [`insert_doc_with`] for a document of any [`Origin`].
#[allow(clippy::too_many_arguments)]
pub async fn insert_doc_from<F>(
    st: &AppState,
    uid: &str,
    project_id: &str,
    name: &str,
    description: &str,
    folder: &str,
    content: Document,
    origin: Origin,
    fill: F,
) -> ApiResult<DocDetail>
where
    F: FnOnce(&rusqlite::Connection, &Branch) -> ApiResult<()> + Send + 'static,
{
    let (uid, pid, name, desc, folder) = (
        uid.to_string(),
        project_id.to_string(),
        name.to_string(),
        description.to_string(),
        folder.to_string(),
    );
    let st2 = st.clone();
    st.db
        .call(move |c| {
            let pa = access::project(c, &uid, &pid)?;
            if pa.is_none() && !access::project_visible(c, &uid, &pid)? {
                return Err(ApiError::not_found("project"));
            }
            if !pa.is_some_and(|a| a.can_edit()) {
                return Err(ApiError::forbidden(
                    "project editor role required to create documents",
                ));
            }
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let org_id: String =
                tx.query_row("SELECT org_id FROM projects WHERE id = ?1", [&pid], |r| {
                    r.get(0)
                })?;
            let (components, assemblies) = crate::session::tab_counts(&content);
            let is_sample = origin == Origin::Sample;
            st2.plugin.check_can_create_doc(
                &tx,
                &uid,
                Some(&org_id),
                &crate::plugin::TabCounts {
                    components,
                    assemblies,
                    is_sample,
                    is_fork: origin == Origin::Fork,
                },
            )?;
            docs::insert_document(&tx, &content.id, &pid, &name, &desc, &folder, &uid)?;
            st2.plugin
                .on_doc_created(&tx, &content.id, &uid, is_sample)?;
            let main = vcs::create_branch(&tx, &content.id, "main", &uid, None, &content)?;
            fill(&tx, &main)?;
            let main = vcs::get_branch(&tx, &main.id)?;
            tx.commit()?;
            let mut info = docs::get_document(c, &uid, &content.id)?;
            let a = access::document(c, &uid, &content.id)?;
            info.role = a.map(|a| a.role);
            info.can_export = a.is_some_and(|a| a.can_export);
            Ok(DocDetail {
                info,
                default_branch: main.name.clone(),
                branches: vec![main],
            })
        })
        .await
}

pub async fn create(
    State(st): State<AppState>,
    ctx: Ctx,
    Body(req): Body<CreateReq>,
) -> ApiResult<(StatusCode, Json<Created>)> {
    let name = validate_name("document name", &req.name, 200)?;
    let id = new_id();
    let mut content = template_doc(&id, &name, req.template.as_deref().unwrap_or("part_studio"))?;
    let tab = req.tab.as_ref().map(|t| t.id.clone());
    if let Some(tab) = req.tab {
        // Through the op, so that whatever `create_tab` refuses is refused here.
        apply(&mut content, &Op::CreateTab { tab }).map_err(|e| ApiError::bad(e.to_string()))?;
    }
    let detail = insert_doc(
        &st,
        ctx.uid(),
        &req.project_id,
        &name,
        &req.description,
        &req.folder,
        content,
        req.sample,
    )
    .await?;
    audit(
        &st,
        Some(detail.info.org_id.clone()),
        Some(ctx.user.id.clone()),
        "document.create",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "name": name, "project_id": req.project_id }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(Created { detail, tab })))
}

async fn detail(
    st: &AppState,
    uid: &str,
    doc_id: &str,
    allow_trashed: bool,
) -> ApiResult<DocDetail> {
    let (info, _) = load_doc(st, uid, doc_id, allow_trashed).await?;
    let did = doc_id.to_string();
    let branches = st.db.call(move |c| vcs::list_branches(c, &did)).await?;
    Ok(DocDetail {
        default_branch: branches.first().map(|b| b.name.clone()).unwrap_or_default(),
        info,
        branches,
    })
}

pub async fn get(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<DocDetail>> {
    let (info, _) = load_doc(&st, &a.user.id, &id, true).await?;
    let did = id.clone();
    let uid = a.user.id.clone();
    let record_visit = info.trashed_at.is_none();
    let branches = st
        .db
        .call(move |c| {
            let branches = vcs::list_branches(c, &did)?;
            if record_visit {
                docs::visit(c, &uid, &did)?;
            }
            Ok(branches)
        })
        .await?;
    Ok(Json(DocDetail {
        default_branch: branches.first().map(|b| b.name.clone()).unwrap_or_default(),
        info,
        branches,
    }))
}

#[derive(Deserialize)]
pub struct UpdateReq {
    pub name: Option<String>,
    pub description: Option<String>,
    pub folder: Option<String>,
}

pub async fn update(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<UpdateReq>,
) -> ApiResult<Json<DocDetail>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_edit(), "editor role required")?;
    let name = req
        .name
        .as_deref()
        .map(|n| validate_name("document name", n, 200))
        .transpose()?;
    let did = id.clone();
    let n2 = name.clone();
    st.db
        .call(move |c| {
            docs::update_document(
                c,
                &did,
                n2.as_deref(),
                req.description.as_deref(),
                req.folder.as_deref(),
            )
        })
        .await?;
    if let Some(n) = name {
        audit(
            &st,
            Some(info.org_id.clone()),
            Some(ctx.user.id.clone()),
            "document.rename",
            "document",
            Some(id.clone()),
            &ctx.ip,
            json!({ "old": info.name, "new": n }),
        )
        .await?;
    }
    Ok(Json(detail(&st, ctx.uid(), &id, false).await?))
}

pub async fn trash(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_manage(), "document owner role required")?;
    let did = id.clone();
    st.db
        .call(move |c| docs::set_trashed(c, &did, true))
        .await?;
    st.hub
        .close_document(&id, "this document was moved to the trash")
        .await;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "document.trash",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "name": info.name }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn restore(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
) -> ApiResult<Json<DocDetail>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, true).await?;
    require(access.can_manage(), "document owner role required")?;
    if info.trashed_at.is_none() {
        return Err(ApiError::conflict("document is not in the trash"));
    }
    let did = id.clone();
    st.db
        .call(move |c| docs::set_trashed(c, &did, false))
        .await?;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "document.restore",
        "document",
        Some(id.clone()),
        &ctx.ip,
        json!({ "name": info.name }),
    )
    .await?;
    Ok(Json(detail(&st, ctx.uid(), &id, false).await?))
}

#[derive(Deserialize)]
pub struct MoveReq {
    pub project_id: String,
    pub folder: Option<String>,
}

pub async fn move_doc(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<MoveReq>,
) -> ApiResult<Json<DocDetail>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    // Moving changes inherited (project-level) permissions.
    require(access.can_manage(), "document owner role required")?;
    let (uid, did, pid, src_org) = (
        ctx.user.id.clone(),
        id.clone(),
        req.project_id.clone(),
        info.org_id.clone(),
    );
    st.db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let Some(pa) = access::project(&tx, &uid, &pid)? else {
                if !access::project_visible(&tx, &uid, &pid)? {
                    return Err(ApiError::not_found("project"));
                }
                return Err(ApiError::forbidden(
                    "editor role on the target project required",
                ));
            };
            if !pa.can_edit() {
                return Err(ApiError::forbidden(
                    "editor role on the target project required",
                ));
            }
            let dst = docs::get_project(&tx, &pid)?;
            if dst.org_id != src_org {
                return Err(ApiError::forbidden(
                    "cannot move a document across organizations",
                ));
            }
            docs::move_document(&tx, &did, &pid)?;
            if let Some(f) = req.folder {
                docs::update_document(&tx, &did, None, None, Some(&f))?;
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
    st.hub.recheck_document(&id);
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "document.move",
        "document",
        Some(id.clone()),
        &ctx.ip,
        json!({ "from_project": info.project_id, "to_project": req.project_id }),
    )
    .await?;
    Ok(Json(detail(&st, ctx.uid(), &id, false).await?))
}

#[derive(Deserialize)]
pub struct DuplicateReq {
    pub name: Option<String>,
    pub project_id: Option<String>,
    /// Branch to copy (default: the default branch). History is not copied.
    pub branch: Option<String>,
}

pub async fn duplicate(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<DuplicateReq>,
) -> ApiResult<(StatusCode, Json<DocDetail>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    // A copy is an export of the content.
    require(
        access.can_edit() || access.can_export,
        "editor role or export permission required to duplicate",
    )?;
    let did = id.clone();
    let bname = req.branch.clone();
    let branch = st
        .db
        .call(move |c| match bname {
            Some(b) => vcs::resolve_branch(c, &did, &b),
            None => vcs::list_branches(c, &did)?
                .into_iter()
                .next()
                .ok_or_else(|| ApiError::not_found("branch")),
        })
        .await?;
    let project = req.project_id.unwrap_or(info.project_id.clone());
    let src = CopySource {
        id: info.id,
        name: info.name,
        description: info.description,
        project_id: info.project_id,
        folder: info.folder,
    };
    let detail = copy_into(
        &st,
        &ctx,
        &src,
        &branch,
        req.name.as_deref(),
        &project,
        None,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

/// What a copy takes from its source document.
struct CopySource {
    id: String,
    name: String,
    description: String,
    project_id: String,
    folder: String,
}

/// A new document in `project` holding `branch`'s head of `src` (no history),
/// its imported files included. `via_link` names the share link it came
/// through, for the audit log.
async fn copy_into(
    st: &AppState,
    ctx: &Ctx,
    src: &CopySource,
    branch: &Branch,
    name: Option<&str>,
    project: &str,
    via_link: Option<&str>,
) -> ApiResult<DocDetail> {
    let (_, mut content) = st.hub.head(&src.id, &branch.id).await?;
    let name = validate_name(
        "document name",
        name.unwrap_or(&format!("Copy of {}", src.name)),
        200,
    )?;
    let new = new_id();
    content = crate::vcs::links::retarget(content, &src.id, &new)?;
    content.name = name.clone();
    // Folders belong to the source's project; a copy into another project starts at its top.
    let folder = if project == src.project_id {
        src.folder.as_str()
    } else {
        ""
    };
    let from = src.id.clone();
    let to = new.clone();
    let only_referenced = via_link.is_some();
    let content_json = if only_referenced {
        Some(serde_json::to_string(&content)?)
    } else {
        None
    };
    let detail = insert_doc_with(
        st,
        ctx.uid(),
        project,
        &name,
        &src.description,
        folder,
        content,
        move |tx, _| {
            // Imported files travel with the copy atomically. Share-link copies
            // only copy blobs referenced by the copied branch head.
            if let Some(json) = &content_json {
                crate::store::blobs::copy_referenced(tx, &from, &to, json)?;
            } else {
                crate::store::blobs::copy_all(tx, &from, &to)?;
            }
            Ok(())
        },
    )
    .await?;
    audit(
        st,
        Some(detail.info.org_id.clone()),
        Some(ctx.user.id.clone()),
        "document.duplicate",
        "document",
        Some(new),
        &ctx.ip,
        json!({ "source_document": src.id, "source_branch": branch.name, "share_link": via_link }),
    )
    .await?;
    Ok(detail)
}

pub async fn star(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    load_doc(&st, &a.user.id, &id, false).await?;
    st.db
        .call(move |c| docs::set_star(c, &a.user.id, &id, true))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn unstar(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    load_doc(&st, &a.user.id, &id, true).await?;
    st.db
        .call(move |c| docs::set_star(c, &a.user.id, &id, false))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ permissions

pub async fn list_permissions(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, &a.user.id, &id, true).await?;
    let pid = info.project_id.clone();
    let uid = a.user.id.clone();
    let (doc_entries, project_entries) = st
        .db
        .call(move |c| {
            let proj = if access::project(c, &uid, &pid)?.is_some() {
                docs::list_acl(c, "project", &pid)?
            } else {
                Vec::new()
            };
            Ok((docs::list_acl(c, "document", &id)?, proj))
        })
        .await?;
    Ok(Json(json!({
        "document": doc_entries,
        "project": project_entries,
        "effective": access,
    })))
}

pub async fn set_permission(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<PermissionReq>,
) -> ApiResult<Json<Vec<AclEntry>>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_manage(), "document owner role required to share")?;
    let (uid, did, org, name) = (
        ctx.user.id.clone(),
        id.clone(),
        info.org_id.clone(),
        info.name.clone(),
    );
    let (entries, details) = st
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let (pt, pi, role, ex) = resolve_principal(&tx, &req, &org)?;
            if role < Role::Owner {
                let existing = docs::list_acl(&tx, "document", &did)?;
                let demoting_owner = existing.iter().any(|e| {
                    e.principal_type == pt && e.principal_id == pi && e.role == Role::Owner
                });
                if demoting_owner && existing.iter().filter(|e| e.role == Role::Owner).count() <= 1
                {
                    return Err(ApiError::conflict("a document needs at least one owner"));
                }
            }
            docs::set_acl(&tx, "document", &did, &pt, &pi, role, ex, &uid)?;
            if pt == "user" {
                notify::create(
                    &tx,
                    &pi,
                    "share",
                    Some(&uid),
                    Some(&did),
                    &json!({ "document_name": name, "role": role, "can_export": ex }),
                )?;
            }
            let list = docs::list_acl(&tx, "document", &did)?;
            tx.commit()?;
            Ok((
                list,
                json!({ "principal_type": pt, "principal_id": pi, "role": role, "can_export": ex }),
            ))
        })
        .await?;
    st.hub.recheck_document(&id);
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "permission.set",
        "document",
        Some(id),
        &ctx.ip,
        details,
    )
    .await?;
    Ok(Json(entries))
}

pub async fn delete_permission(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, ptype, principal)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, true).await?;
    require(access.can_manage(), "document owner role required")?;
    let (did, pt, pi) = (id.clone(), ptype.clone(), principal.clone());
    st.db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let entries = docs::list_acl(&tx, "document", &did)?;
            let target = entries
                .iter()
                .find(|e| e.principal_type == pt && e.principal_id == pi)
                .ok_or_else(|| ApiError::not_found("permission"))?;
            if target.role == Role::Owner
                && entries.iter().filter(|e| e.role == Role::Owner).count() <= 1
            {
                return Err(ApiError::conflict("a document needs at least one owner"));
            }
            docs::delete_acl(&tx, "document", &did, &pt, &pi)?;
            tx.commit()?;
            Ok(())
        })
        .await?;
    st.hub.recheck_document(&id);
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "permission.remove",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "principal_type": ptype, "principal_id": principal }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ share links

#[derive(Deserialize)]
pub struct ShareLinkReq {
    #[serde(default)]
    pub can_export: bool,
}

pub async fn create_share_link(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<ShareLinkReq>,
) -> ApiResult<(StatusCode, Json<ShareLink>)> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    require(access.can_manage(), "document owner role required to share")?;
    let (uid, did) = (ctx.user.id.clone(), id.clone());
    let link = st
        .db
        .call(move |c| docs::create_share_link(c, &did, req.can_export, &uid))
        .await?;
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "share_link.create",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "link_id": link.id, "can_export": link.can_export }),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(link)))
}

pub async fn list_share_links(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<ShareLink>>> {
    let (_, access) = load_doc(&st, &a.user.id, &id, true).await?;
    require(access.can_manage(), "document owner role required")?;
    Ok(Json(
        st.db.call(move |c| docs::list_share_links(c, &id)).await?,
    ))
}

pub async fn revoke_share_link(
    State(st): State<AppState>,
    ctx: Ctx,
    Path((id, link)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, true).await?;
    require(access.can_manage(), "document owner role required")?;
    let (did, lid) = (id.clone(), link.clone());
    if !st
        .db
        .call(move |c| docs::revoke_share_link(c, &did, &lid))
        .await?
    {
        return Err(ApiError::not_found("share link"));
    }
    st.hub.recheck_document(&id);
    audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "share_link.revoke",
        "document",
        Some(id),
        &ctx.ip,
        json!({ "link_id": link }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Public: open a document through a share link (no login required).
pub async fn open_share_link(
    State(st): State<AppState>,
    Path(token): Path<String>,
) -> ApiResult<Json<Value>> {
    let (doc_id, can_export, name, branch) = st
        .db
        .call(move |c| {
            let (doc_id, can_export) = docs::resolve_share_token(c, &token)?
                .ok_or_else(|| ApiError::not_found("share link"))?;
            let name: String =
                c.query_row("SELECT name FROM documents WHERE id = ?1", [&doc_id], |r| {
                    r.get(0)
                })?;
            let branch = vcs::list_branches(c, &doc_id)?
                .into_iter()
                .next()
                .ok_or_else(|| ApiError::not_found("branch"))?;
            Ok((doc_id, can_export, name, branch))
        })
        .await?;
    let (seq, doc) = st.hub.head(&doc_id, &branch.id).await?;
    Ok(Json(json!({
        "document": { "id": doc_id, "name": name },
        "role": Role::Viewer,
        "can_export": can_export,
        "branch": branch,
        "seq": seq,
        "doc": doc,
    })))
}

/// A share link's document and the branch it shows: the first (default) one.
async fn share_target(st: &AppState, token: &str) -> ApiResult<(String, String, bool, Branch)> {
    let token = token.to_string();
    st.db
        .call(move |c| {
            let (doc_id, can_export) = docs::resolve_share_token(c, &token)?
                .ok_or_else(|| ApiError::not_found("share link"))?;
            let link_id: String = c.query_row(
                "SELECT id FROM share_links WHERE token_hash = ?1",
                [crate::util::hash_secret(&token)],
                |r| r.get(0),
            )?;
            let branch = vcs::list_branches(c, &doc_id)?
                .into_iter()
                .next()
                .ok_or_else(|| ApiError::not_found("branch"))?;
            Ok((doc_id, link_id, can_export, branch))
        })
        .await
}

/// Public: rebuild a tab of a share link's document, as for a published one.
pub async fn regenerate_share_link(
    State(st): State<AppState>,
    crate::auth::ClientIp(ip): crate::auth::ClientIp,
    Path(token): Path<String>,
    Body(req): Body<super::public::PublicRegenReq>,
) -> ApiResult<Json<Value>> {
    let (doc_id, _, _, branch) = share_target(&st, &token).await?;
    super::public::regenerate_branch(&st, &ip, &doc_id, &branch, req).await
}

#[derive(Deserialize)]
pub struct ShareCopyReq {
    /// The caller's project to put the copy in.
    pub project_id: String,
    pub name: Option<String>,
}

/// Copy a share link's document into the caller's workspace: the one way a
/// link's visitor gets something they can change. Anyone signed in who has
/// the link may copy; the copy is theirs, with no tie to the original.
pub async fn copy_share_link(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(token): Path<String>,
    Body(req): Body<ShareCopyReq>,
) -> ApiResult<(StatusCode, Json<DocDetail>)> {
    let (did, link_id, can_export, branch) = share_target(&st, &token).await?;
    require(
        can_export,
        "export permission required to copy this shared document",
    )?;
    let src = st
        .db
        .call(move |c| {
            c.query_row(
                "SELECT d.name, d.description, d.project_id, d.folder FROM documents d WHERE d.id = ?1",
                [did.clone()],
                |r| {
                    Ok(CopySource {
                        id: did.clone(),
                        name: r.get(0)?,
                        description: r.get(1)?,
                        project_id: r.get(2)?,
                        folder: r.get(3)?,
                    })
                },
            )
            .map_err(Into::into)
        })
        .await?;
    let detail = copy_into(
        &st,
        &ctx,
        &src,
        &branch,
        req.name.as_deref(),
        &req.project_id,
        Some(&link_id),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

// ------------------------------------------------------------------ export hook

#[derive(Deserialize)]
pub struct ExportReq {
    /// e.g. `stl`, `3mf`, `step`.
    pub format: String,
    pub tab_id: Option<String>,
    pub branch: Option<String>,
    pub version_id: Option<String>,
}

pub async fn export_audit(
    State(st): State<AppState>,
    ctx: Ctx,
    Path(id): Path<String>,
    Body(req): Body<ExportReq>,
) -> ApiResult<Json<Value>> {
    let (info, access) = load_doc(&st, ctx.uid(), &id, false).await?;
    let details = json!({
        "format": req.format,
        "tab_id": req.tab_id,
        "branch": req.branch,
        "version_id": req.version_id,
    });
    if !access.can_export {
        audit(
            &st,
            Some(info.org_id),
            Some(ctx.user.id.clone()),
            "export.denied",
            "document",
            Some(id),
            &ctx.ip,
            details,
        )
        .await?;
        return Err(ApiError::forbidden(
            "you do not have export permission on this document",
        ));
    }
    let audit_id = audit(
        &st,
        Some(info.org_id),
        Some(ctx.user.id.clone()),
        "export",
        "document",
        Some(id),
        &ctx.ip,
        details,
    )
    .await?;
    Ok(Json(json!({ "allowed": true, "audit_id": audit_id })))
}

// ------------------------------------------------------------------ thumbnails

#[derive(Deserialize)]
pub struct PutThumbnailQ {
    #[serde(default)]
    pub tab_id: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
}

fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn pick_thumbnail_tab(doc: &Document, recent_tabs: &[String]) -> Option<String> {
    let active_features = |tab_id: &str| -> usize {
        match doc.tabs.get(tab_id).map(|t| &t.kind) {
            Some(TabKind::PartStudio(ps)) => ps.features.values().filter(|f| !f.suppressed).count(),
            _ => 0,
        }
    };
    for tid in recent_tabs {
        if active_features(tid) > 0 {
            return Some(tid.clone());
        }
    }
    doc.ordered_tabs()
        .into_iter()
        .filter_map(|t| {
            let n = active_features(&t.id);
            (n > 0).then_some((t.id.clone(), n))
        })
        .max_by_key(|(_, n)| *n)
        .map(|(id, _)| id)
}

async fn default_branch_for_doc(st: &AppState, doc_id: &str) -> ApiResult<Option<Branch>> {
    let did = doc_id.to_string();
    st.db
        .call(move |c| {
            let branches = vcs::list_branches(c, &did)?;
            Ok(branches
                .iter()
                .find(|b| b.name == "main")
                .cloned()
                .or_else(|| branches.into_iter().next()))
        })
        .await
}

fn thumb_response(content_type: &str, bytes: Vec<u8>) -> axum::response::Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_string()),
            (header::CACHE_CONTROL, "private, max-age=60".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        bytes,
    )
        .into_response()
}

/// `PUT /documents/{id}/thumbnail`: store a browser-captured WebP/PNG thumbnail for this document.
pub async fn put_thumbnail(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
    Q(q): Q<PutThumbnailQ>,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    load_doc(&st, &a.user.id, &id, true).await?;
    if body.is_empty() || body.len() > MAX_THUMBNAIL_BYTES {
        return Err(ApiError::bad(
            "thumbnail must be non-empty and at most 512 KB",
        ));
    }
    let mime = sniff_image_mime(&body)
        .ok_or_else(|| ApiError::bad("thumbnail must be a PNG or WebP image"))?;
    let br = if let Some(ref name) = q.branch {
        let (did, bname) = (id.clone(), name.clone());
        st.db
            .call(move |c| vcs::resolve_branch(c, &did, &bname))
            .await
            .ok()
    } else {
        default_branch_for_doc(&st, &id).await?
    };
    let branch_id = br.as_ref().map(|b| b.id.clone()).unwrap_or_default();
    let seq = br.as_ref().map(|b| b.head_seq).unwrap_or(0);
    let tab_id = q.tab_id.unwrap_or_default();
    let doc_id = id.clone();
    let raw = body.to_vec();
    let updated_at = st
        .db
        .call(move |c| {
            thumbnails::put(
                c,
                &thumbnails::PutThumbnail {
                    document_id: &doc_id,
                    branch_id: &branch_id,
                    tab_id: &tab_id,
                    seq,
                    source: "client",
                    content_type: mime,
                    data: Some(&raw),
                },
            )
        })
        .await?;
    Ok(Json(json!({ "ok": true, "updated_at": updated_at })))
}

/// `GET /documents/{id}/thumbnail`: return the stored thumbnail, or render one on-demand
/// from the most recently edited non-empty Component tab and cache it for future loads.
pub async fn get_thumbnail(
    State(st): State<AppState>,
    a: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<axum::response::Response> {
    load_doc(&st, &a.user.id, &id, false).await?;
    let Some(br) = default_branch_for_doc(&st, &id).await? else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    let doc_id = id.clone();
    let existing = st.db.call(move |c| thumbnails::get(c, &doc_id)).await?;
    if let Some(ref row) = existing {
        if row.seq >= br.head_seq {
            if let Some(ref bytes) = row.data {
                return Ok(thumb_response(&row.content_type, bytes.clone()));
            }
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
    }

    // Acquire one of 2 background thumbnail render slots; if saturated, serve stale thumbnail or 204.
    let _permit = match tokio::time::timeout(
        std::time::Duration::from_secs(4),
        THUMB_RENDER_SEM.acquire(),
    )
    .await
    {
        Ok(Ok(p)) => p,
        _ => {
            if let Some(row) = existing {
                if let Some(bytes) = row.data {
                    return Ok(thumb_response(&row.content_type, bytes));
                }
            }
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
    };

    // Re-check cache after acquiring permit in case another concurrent request just populated it.
    let doc_id2 = id.clone();
    let refreshed = st.db.call(move |c| thumbnails::get(c, &doc_id2)).await?;
    if let Some(ref row) = refreshed {
        if row.seq >= br.head_seq {
            if let Some(ref bytes) = row.data {
                return Ok(thumb_response(&row.content_type, bytes.clone()));
            }
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
    }

    let (seq, doc) = st.hub.head(&id, &br.id).await?;
    let br_id_for_ops = br.id.clone();
    let recent_tabs = st
        .db
        .call(move |c| thumbnails::recent_edited_tabs(c, &br_id_for_ops, 40))
        .await
        .unwrap_or_default();

    let Some(tab_id) = pick_thumbnail_tab(&doc, &recent_tabs) else {
        if let Some(row) = refreshed.or(existing) {
            if let Some(bytes) = row.data {
                return Ok(thumb_response(&row.content_type, bytes));
            }
        }
        let (did, bid) = (id.clone(), br.id.clone());
        let _ = st
            .db
            .call(move |c| {
                thumbnails::put(
                    c,
                    &thumbnails::PutThumbnail {
                        document_id: &did,
                        branch_id: &bid,
                        tab_id: "",
                        seq,
                        source: "empty",
                        content_type: "image/png",
                        data: None,
                    },
                )
            })
            .await;
        return Ok(StatusCode::NO_CONTENT.into_response());
    };

    let parts_props: std::collections::BTreeMap<String, Value> =
        match doc.tabs.get(&tab_id).map(|t| &t.kind) {
            Some(TabKind::PartStudio(ps)) => {
                ps.collections.get("parts").cloned().unwrap_or_default()
            }
            _ => Default::default(),
        };
    let sources = super::derived::sources_for(&st, &a.user.id, &doc)
        .await
        .unwrap_or_default();

    let out_png: std::sync::Arc<std::sync::Mutex<Option<Vec<u8>>>> =
        std::sync::Arc::new(std::sync::Mutex::new(None));
    let out_slot = std::sync::Arc::clone(&out_png);
    let job = st.geometry.with_part_studio(
        &doc,
        &tab_id,
        None,
        sources,
        Box::new(move |rg| {
            let shade_bodies: Vec<gc_features::shade::ShadeBody<'_>> = rg
                .bodies
                .iter()
                .map(|b| {
                    let props = parts_props.get(&b.id);
                    gc_features::shade::ShadeBody {
                        shape: &b.shape,
                        color: gc_features::shade::part_rgb(props, b.color),
                        opacity: gc_features::shade::part_opacity(props),
                    }
                })
                .collect();
            if let Some(png) = gc_features::shade::render_thumbnail_png(&shade_bodies, 480, 300) {
                if let Ok(mut g) = out_slot.lock() {
                    *g = Some(png);
                }
            }
            Ok(Value::Null)
        }),
    );

    let rendered = match tokio::time::timeout(THUMB_RENDER_TIMEOUT, job).await {
        Ok(Ok(_)) => out_png.lock().ok().and_then(|mut g| g.take()),
        _ => None,
    };

    if let Some(png) = rendered {
        let (did, bid, tid, raw) = (id.clone(), br.id.clone(), tab_id.clone(), png.clone());
        let _ = st
            .db
            .call(move |c| {
                thumbnails::put(
                    c,
                    &thumbnails::PutThumbnail {
                        document_id: &did,
                        branch_id: &bid,
                        tab_id: &tid,
                        seq,
                        source: "auto",
                        content_type: "image/png",
                        data: Some(&raw),
                    },
                )
            })
            .await;
        return Ok(thumb_response("image/png", png));
    }

    if let Some(row) = refreshed.or(existing) {
        if let Some(bytes) = row.data {
            return Ok(thumb_response(&row.content_type, bytes));
        }
    }
    let (did, bid, tid) = (id.clone(), br.id.clone(), tab_id);
    let _ = st
        .db
        .call(move |c| {
            thumbnails::put(
                c,
                &thumbnails::PutThumbnail {
                    document_id: &did,
                    branch_id: &bid,
                    tab_id: &tid,
                    seq,
                    source: "empty",
                    content_type: "image/png",
                    data: None,
                },
            )
        })
        .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::template_doc;
    use gc_core::TabKind;

    fn kinds(template: &str) -> Vec<&'static str> {
        let d = template_doc("d", "D", template).unwrap();
        d.ordered_tabs()
            .iter()
            .map(|t| match t.kind {
                TabKind::PartStudio(_) => "part_studio",
                TabKind::Scad(_) => "scad",
                _ => "other",
            })
            .collect()
    }

    #[test]
    fn openscad_is_opt_in_and_old_template_names_still_work() {
        assert_eq!(kinds("part_studio"), ["part_studio"]);
        assert_eq!(kinds("part_studio_scad"), ["part_studio", "scad"]);
        assert_eq!(kinds("default"), ["part_studio", "scad"]);
        assert_eq!(kinds("scad"), ["scad"]);
        assert!(kinds("blank").is_empty());
        assert!(template_doc("d", "D", "nope").is_err());
    }
}
