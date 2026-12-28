//! REST API routes (mounted under `/api`).

pub mod account;
pub mod admin;
pub mod ai;
pub mod ai_anthropic;
pub mod ai_attach;
mod ai_chats;
pub mod ai_keys;
pub mod ai_thinking;
// R7-F: analysis and 3D PMI.
mod analysis;
mod archive;
mod attachments;
pub mod autodesk;
mod blobs;
pub mod cam;
mod comments;
pub mod cots;
pub mod simready;
mod derived;
// R7-I: design for manufacturing.
mod dfm;
pub mod documents;
mod dxf;
mod electronics;
// Generative design studies (gc-gen).
mod gen;
// Parametric inverse design (gc-gen `pareto`): multi-objective Pareto on editable feature trees.
mod gen_parametric;
// Shape studies (gc-gen `shape`): bend the real solid, analysed by gc-fea.
mod gen_shape;
mod interop;
mod learn;
mod links;
mod multiphysics;
mod notifications;
pub mod orgs;
mod projects;
pub mod public;
mod releases;
mod reviews;
// Physics simulation (MuJoCo Live bundle hosting).
pub mod sim;
// Two-step verification (TOTP) and outgoing webhooks.
pub mod two_factor;
mod vc;
mod verification;
mod webhooks;

use crate::error::{ApiError, ApiResult};
use crate::perm::Access;
use crate::store::docs::DocInfo;
use crate::store::{self, audit};
use crate::AppState;
use axum::extract::{FromRequest, FromRequestParts, Request};
use axum::http::request::Parts;
use axum::routing::{any, delete, get, patch, post, put};
use axum::{Json, Router};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        // account
        .route("/auth/register", post(account::register))
        .route("/auth/login", post(account::login))
        .route("/auth/logout", post(account::logout))
        .route("/auth/me", get(account::me))
        .route(
            "/auth/tokens",
            get(account::list_tokens).post(account::create_token),
        )
        .route("/auth/tokens/{id}", delete(account::revoke_token))
        .route("/auth/password-reset", post(account::password_reset))
        .route(
            "/auth/password-reset/confirm",
            post(account::password_reset_confirm),
        )
        .route("/auth/login/2fa", post(two_factor::login_code))
        .route("/auth/login/2fa/enroll", post(two_factor::login_enroll))
        .route(
            "/auth/login/2fa/enroll/confirm",
            post(two_factor::login_enroll_confirm),
        )
        .route("/auth/2fa", get(two_factor::status))
        .route("/auth/2fa/enroll", post(two_factor::enroll))
        .route("/auth/2fa/confirm", post(two_factor::confirm))
        .route("/auth/2fa/disable", post(two_factor::disable))
        .route(
            "/auth/2fa/recovery-codes",
            post(two_factor::regenerate_recovery_codes),
        )
        .route("/users", get(account::search_users))
        .route("/me/lessons", get(learn::list))
        .route("/me/lessons/{lesson}", put(learn::record))
        // orgs & teams
        .route("/orgs", get(orgs::list).post(orgs::create))
        .route("/orgs/{org}", get(orgs::get).patch(orgs::update))
        .route("/orgs/{org}/members", get(orgs::members))
        .route(
            "/orgs/{org}/members/{user}",
            patch(orgs::set_member_role).delete(orgs::remove_member),
        )
        .route(
            "/orgs/{org}/invites",
            get(orgs::list_invites).post(orgs::invite),
        )
        .route("/orgs/{org}/invites/{id}", delete(orgs::delete_invite))
        .route("/orgs/{org}/invites/{id}/resend", post(orgs::resend_invite))
        .route("/invites/accept", post(orgs::accept_invite))
        .route("/orgs/{org}/accept", post(orgs::accept_membership))
        .route(
            "/orgs/{org}/teams",
            get(orgs::list_teams).post(orgs::create_team),
        )
        .route("/orgs/{org}/audit", get(orgs::audit_log))
        .route(
            "/orgs/{org}/security",
            get(two_factor::get_org).put(two_factor::put_org),
        )
        .route("/webhooks/events", get(webhooks::events))
        .route(
            "/orgs/{org}/webhooks",
            get(webhooks::list).post(webhooks::create),
        )
        .route(
            "/orgs/{org}/webhooks/{id}",
            get(webhooks::get)
                .patch(webhooks::update)
                .delete(webhooks::delete),
        )
        .route(
            "/orgs/{org}/webhooks/{id}/rotate-secret",
            post(webhooks::rotate_secret),
        )
        .route("/orgs/{org}/webhooks/{id}/ping", post(webhooks::ping))
        .route(
            "/orgs/{org}/webhooks/{id}/deliveries",
            get(webhooks::deliveries),
        )
        .route(
            "/orgs/{org}/webhooks/{id}/deliveries/{d}",
            get(webhooks::delivery),
        )
        .route(
            "/orgs/{org}/webhooks/{id}/deliveries/{d}/redeliver",
            post(webhooks::redeliver),
        )
        .route("/admin/purge-trash", post(admin::purge_trash_handler))
        .route(
            "/teams/{team}",
            get(orgs::get_team)
                .patch(orgs::update_team)
                .delete(orgs::delete_team),
        )
        .route(
            "/teams/{team}/members",
            get(orgs::team_members).post(orgs::add_team_member),
        )
        .route(
            "/teams/{team}/members/{user}",
            delete(orgs::remove_team_member),
        )
        // projects
        .route("/projects", get(projects::list).post(projects::create))
        .route(
            "/projects/{p}",
            get(projects::get)
                .patch(projects::update)
                .delete(projects::delete),
        )
        .route(
            "/projects/{p}/permissions",
            get(projects::list_permissions).put(projects::set_permission),
        )
        .route(
            "/projects/{p}/permissions/{ptype}/{pid}",
            delete(projects::delete_permission),
        )
        // documents
        .route("/documents", get(documents::list).post(documents::create))
        .route("/documents/recent", get(documents::recent))
        .route(
            "/documents/{id}",
            get(documents::get)
                .patch(documents::update)
                .delete(documents::trash),
        )
        // Whole-document archives (api/archive.rs): the import body is a
        // ZIP of several files, so it has its own limit (4× max upload).
        .route("/documents/{id}/archive", get(archive::export))
        .route(
            "/documents/import-archive",
            post(archive::import).layer(axum::extract::DefaultBodyLimit::disable()),
        )
        .route("/documents/{id}/used-by", get(links::used_by))
        .route("/documents/{id}/restore", post(documents::restore))
        .route("/documents/{id}/move", post(documents::move_doc))
        .route("/documents/{id}/duplicate", post(documents::duplicate))
        .route(
            "/documents/{id}/star",
            put(documents::star).delete(documents::unstar),
        )
        .route(
            "/documents/{id}/permissions",
            get(documents::list_permissions).put(documents::set_permission),
        )
        .route(
            "/documents/{id}/permissions/{ptype}/{pid}",
            delete(documents::delete_permission),
        )
        .route(
            "/documents/{id}/share-links",
            get(documents::list_share_links).post(documents::create_share_link),
        )
        .route(
            "/documents/{id}/share-links/{link}",
            delete(documents::revoke_share_link),
        )
        .route("/share/{token}", get(documents::open_share_link))
        .route(
            "/share/{token}/regenerate",
            post(documents::regenerate_share_link)
                .layer(tower_http::compression::CompressionLayer::new()),
        )
        .route("/share/{token}/copy", post(documents::copy_share_link))
        // uploaded files (CAD imports); the upload has its own size limit
        .route(
            "/documents/{id}/blobs",
            get(blobs::list)
                .post(blobs::upload)
                .layer(axum::extract::DefaultBodyLimit::disable()),
        )
        .route("/documents/{id}/blobs/{hash}", get(blobs::download))
        .route("/documents/{id}/blobs/{hash}/analyze", post(blobs::analyze))
        .route("/documents/{id}/blobs/{hash}/dxf", post(dxf::dxf))
        // Off-the-shelf (COTS) component catalog search, metadata, configurable platform registry, live vendor search, URL inspection, and cached STEP fetch
        .route("/cots/search", get(cots::search))
        .route("/cots/parts/{part_id}", get(cots::get_part))
        .route("/cots/vendors/search", get(cots::search_vendors))
        .route("/cots/inspect-url", post(cots::inspect_url))
        .route(
            "/cots/platforms",
            get(cots::list_platforms).post(cots::create_platform),
        )
        .route("/cots/platforms/test", post(cots::test_platform))
        .route(
            "/cots/platforms/{id}",
            patch(cots::update_platform).delete(cots::delete_platform),
        )
        .route(
            "/documents/{id}/cots/fetch",
            post(cots::fetch_into_document),
        )
        // NVIDIA SimReady Central OpenUSD Robotics & AI Factories catalog + cached OpenUSD->Mesh/UsdPhysics bridge
        .route("/cots/simready/search", get(simready::search))
        .route("/cots/simready/asset", get(simready::get_asset))
        .route(
            "/documents/{id}/simready/fetch",
            post(simready::fetch_into_document),
        )
        // R7-G: chat attachments and reference images
        .route(
            "/documents/{id}/blobs/{hash}/render",
            post(attachments::render),
        )
        .route(
            "/documents/{id}/attachments/{hash}",
            get(attachments::digest),
        )
        .route(
            "/documents/{id}/attachments/{hash}/read",
            post(attachments::read),
        )
        .route(
            "/documents/{id}/export-audit",
            post(documents::export_audit),
        )
        .route(
            "/documents/{id}/thumbnail",
            get(documents::get_thumbnail).put(documents::put_thumbnail),
        )
        // version control
        .route(
            "/documents/{id}/branches",
            get(vc::list_branches).post(vc::create_branch),
        )
        .route(
            "/documents/{id}/branches/{b}",
            get(vc::get_branch)
                .patch(vc::update_branch)
                .delete(vc::delete_branch),
        )
        .route("/documents/{id}/branches/{b}/ops", post(vc::post_op))
        .route("/documents/{id}/branches/{b}/undo", post(vc::undo))
        .route("/documents/{id}/branches/{b}/redo", post(vc::redo))
        .route("/documents/{id}/branches/{b}/history", get(vc::history))
        .route("/documents/{id}/branches/{b}/at/{seq}", get(vc::at_seq))
        // Regeneration results are large base64 meshes: compressed when the
        // client accepts it (only on these routes, never the WebSocket ones).
        .route(
            "/documents/{id}/branches/{b}/regenerate",
            post(vc::regenerate).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/branches/{b}/regenerate-batch",
            post(vc::regenerate_batch).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route("/documents/{id}/branches/{b}/export", post(vc::export_file))
        .route(
            "/documents/{id}/branches/{b}/drawing-views",
            post(vc::drawing_views).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/branches/{b}/cam-geometry",
            post(cam::cam_geometry).layer(tower_http::compression::CompressionLayer::new()),
        )
        // R7-F: analysis and 3D PMI (read-only; PMI export is audited)
        .route(
            "/documents/{id}/branches/{b}/analysis",
            post(analysis::analysis).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/branches/{b}/pmi",
            post(analysis::pmi).layer(tower_http::compression::CompressionLayer::new()),
        )
        // Structural analysis (gc-fea): fields are base64 f32, so compress them.
        .route(
            "/documents/{id}/branches/{b}/fea",
            post(analysis::fea).layer(tower_http::compression::CompressionLayer::new()),
        )
        // Multi-physics simulation (thermal, modal, buckling, fatigue, CFD, beam, nonlinear, drop-impact).
        .route(
            "/documents/{id}/branches/{b}/multiphysics",
            post(multiphysics::multiphysics)
                .layer(tower_http::compression::CompressionLayer::new()),
        )
        // Persistent requirements, pre-edit impact analysis, and 1D tolerance stack-up.
        .route(
            "/documents/{id}/branches/{b}/requirements/check",
            post(verification::check_requirements),
        )
        .route(
            "/documents/{id}/branches/{b}/impact",
            post(verification::analyze_impact),
        )
        .route(
            "/documents/{id}/branches/{b}/stackup/evaluate",
            post(verification::evaluate_stackup),
        )
        // File interop: mesh import (.obj/.3mf) and Autodesk (.f3d/.f3z/.ipt/.iam) converter.
        .route(
            "/documents/{id}/branches/{b}/import-mesh",
            post(interop::import_mesh),
        )
        .route(
            "/documents/{id}/autodesk/convert",
            post(autodesk::convert_autodesk),
        )
        .route(
            "/documents/{id}/branches/{b}/fea-history",
            get(analysis::list_fea_history),
        )
        .route(
            "/documents/{id}/branches/{b}/fea-history/{run_id}",
            get(analysis::get_fea_history_run)
                .patch(analysis::update_fea_history_run)
                .delete(analysis::delete_fea_history_run),
        )
        // Generative design: plan, run (bounded waits), candidates, morph, STL, apply
        .route(
            "/documents/{id}/branches/{b}/gen/studies",
            post(gen::create),
        )
        .route("/documents/{id}/gen-studies", get(gen::list))
        .route("/documents/{id}/gen-studies/{sid}", get(gen::get))
        .route("/documents/{id}/gen-studies/{sid}/run", post(gen::run))
        .route(
            "/documents/{id}/gen-studies/{sid}/cancel",
            post(gen::cancel),
        )
        .route(
            "/documents/{id}/gen-studies/{sid}/candidates/{cid}/mesh",
            get(gen::mesh).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/gen-studies/{sid}/candidates/{cid}/morph",
            get(gen::morph).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/gen-studies/{sid}/candidates/{cid}/stl",
            get(gen::stl),
        )
        .route(
            "/documents/{id}/gen-studies/{sid}/candidates/{cid}/explain",
            get(gen::explain),
        )
        .route(
            "/documents/{id}/gen-studies/{sid}/candidates/{cid}/apply",
            post(gen::apply),
        )
        .route(
            "/documents/{id}/branches/{b}/gen/shape-studies",
            post(gen_shape::create),
        )
        .route("/documents/{id}/shape-studies", get(gen_shape::list))
        .route("/documents/{id}/shape-studies/{sid}", get(gen_shape::get))
        .route(
            "/documents/{id}/shape-studies/{sid}/run",
            post(gen_shape::run),
        )
        .route(
            "/documents/{id}/shape-studies/{sid}/cancel",
            post(gen_shape::cancel),
        )
        .route(
            "/documents/{id}/shape-studies/{sid}/candidates/{cid}/mesh",
            get(gen_shape::mesh).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/shape-studies/{sid}/candidates/{cid}/morph",
            get(gen_shape::morph).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/shape-studies/{sid}/candidates/{cid}/stl",
            get(gen_shape::stl),
        )
        .route(
            "/documents/{id}/shape-studies/{sid}/candidates/{cid}/apply",
            post(gen_shape::apply),
        )
        // Parametric inverse design: multi-objective Pareto optimisation on real editable feature trees
        .route(
            "/documents/{id}/branches/{b}/parametric/discover",
            get(gen_parametric::discover),
        )
        .route(
            "/documents/{id}/branches/{b}/gen/parametric-studies",
            post(gen_parametric::create),
        )
        .route(
            "/documents/{id}/parametric-studies",
            get(gen_parametric::list),
        )
        .route(
            "/documents/{id}/parametric-studies/{sid}",
            get(gen_parametric::get),
        )
        .route(
            "/documents/{id}/parametric-studies/{sid}/run",
            post(gen_parametric::run),
        )
        .route(
            "/documents/{id}/parametric-studies/{sid}/cancel",
            post(gen_parametric::cancel),
        )
        .route(
            "/documents/{id}/parametric-studies/{sid}/candidates/{cid}/mesh",
            get(gen_parametric::mesh).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/documents/{id}/parametric-studies/{sid}/candidates/{cid}/apply",
            post(gen_parametric::apply),
        )
        // R7-I: design-for-manufacturing checks (read-only; NDJSON with stream: true)
        .route("/documents/{id}/branches/{b}/dfm", post(dfm::dfm))
        // Electronics: board import, enclosure generator, apertures, checks, panel DXF
        .route(
            "/documents/{id}/branches/{b}/electronics",
            post(electronics::electronics),
        )
        .route(
            "/documents/{id}/versions",
            get(vc::list_versions).post(vc::create_version),
        )
        .route("/documents/{id}/versions/{v}", get(vc::get_version))
        .route("/documents/{id}/diff", get(vc::diff))
        .route("/documents/{id}/merges", get(vc::list_merges))
        .route("/documents/{id}/merge/preview", post(vc::merge_preview))
        .route("/documents/{id}/merge", post(vc::merge))
        // design reviews
        .route(
            "/documents/{id}/reviews",
            get(reviews::list).post(reviews::create),
        )
        .route(
            "/documents/{id}/reviews/{r}",
            get(reviews::get).patch(reviews::update),
        )
        .route(
            "/documents/{id}/reviews/{r}/approve",
            post(reviews::approve),
        )
        .route(
            "/documents/{id}/reviews/{r}/request-changes",
            post(reviews::request_changes),
        )
        .route("/documents/{id}/reviews/{r}/merge", post(reviews::merge))
        .route("/documents/{id}/reviews/{r}/close", post(reviews::close))
        .route("/documents/{id}/reviews/{r}/reopen", post(reviews::reopen))
        // releases
        .route(
            "/documents/{id}/releases",
            get(releases::list).post(releases::create),
        )
        .route("/documents/{id}/releases/{r}", get(releases::get))
        .route(
            "/documents/{id}/releases/{r}/approve",
            post(releases::approve),
        )
        .route(
            "/documents/{id}/releases/{r}/reject",
            post(releases::reject),
        )
        .route(
            "/documents/{id}/releases/{r}/release",
            post(releases::release),
        )
        .route(
            "/documents/{id}/releases/{r}/obsolete",
            post(releases::obsolete),
        )
        .route("/documents/{id}/revisions", get(releases::revisions))
        // comments
        .route(
            "/documents/{id}/comments",
            get(comments::list).post(comments::create),
        )
        .route(
            "/documents/{id}/comments/{c}",
            patch(comments::update).delete(comments::delete),
        )
        .route(
            "/documents/{id}/comments/{c}/resolve",
            post(comments::resolve),
        )
        .route(
            "/documents/{id}/comments/{c}/reopen",
            post(comments::reopen),
        )
        // notifications
        .route("/notifications", get(notifications::list))
        .route(
            "/notifications/unread-count",
            get(notifications::unread_count),
        )
        .route("/notifications/read-all", post(notifications::read_all))
        .route("/notifications/{n}/read", post(notifications::read))
        // realtime
        .route(
            "/ws/documents/{id}/branches/{branch}",
            get(crate::ws::handler),
        )
        // Physics simulation: short-lived CORS+CORP MuJoCo Live bundle hosting
        .route(
            "/sim/live-bundle",
            post(sim::create_live_bundle)
                .layer(axum::extract::DefaultBodyLimit::max(sim::MAX_BODY_BYTES)),
        )
        .route(
            "/sim/live-bundle/{token}/{*path}",
            get(sim::get_live_bundle_file).options(sim::options_live_bundle_file),
        )
        // BYOK AI proxy, chat history & saved keys
        .route("/ai/chat", post(ai::chat))
        .route("/ai/chats", get(ai_chats::list))
        .route(
            "/ai/chats/{id}",
            get(ai_chats::get)
                .put(ai_chats::put)
                .delete(ai_chats::delete),
        )
        .route("/ai/keys", get(ai_keys::list).put(ai_keys::put))
        .route(
            "/ai/keys/{id}",
            delete(ai_keys::delete).patch(ai_keys::patch),
        )
        .route("/ai/keys/{id}/test", post(ai_keys::test))
        .route("/ai/policy", get(ai_keys::my_policy))
        .route(
            "/orgs/{org}/ai-policy",
            get(ai_keys::get_org_policy).put(ai_keys::put_org_policy),
        )
        // Published documents: anyone views them read-only.
        .route("/documents/{id}/public", put(public::set_public))
        .route("/public/documents/{id}", get(public::get_public))
        .route(
            "/public/documents/{id}/regenerate",
            post(public::regenerate_public).layer(tower_http::compression::CompressionLayer::new()),
        )
        // R7-H: hosted MCP (Streamable HTTP), proxied to the TypeScript tools.
        .route("/mcp", any(crate::mcp::handle))
}

async fn health(axum::extract::State(st): axum::extract::State<AppState>) -> Json<Value> {
    let mcp_healthy = !st.config.disable_mcp && st.mcp.is_healthy().await;
    let mut obj = match json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "time_ms": crate::util::now_ms(),
        "open_sessions": st.hub.open_sessions(),
        "mcp": !st.config.disable_mcp,
        "mcp_healthy": mcp_healthy,
        // Regenerations run at once (GC_GEOMETRY_JOBS): the web app sizes its background
        // queue from it before the first document opens.
        "geometry_workers": crate::geometry::geometry_jobs(),
        "kernel_router": crate::canary::stats(),
    }) {
        Value::Object(m) => m,
        _ => unreachable!(),
    };
    for (k, v) in st.plugin.health_extras(&st).await {
        obj.insert(k, v);
    }
    Json(Value::Object(obj))
}

pub(crate) async fn not_found() -> ApiError {
    ApiError::not_found("endpoint")
}

/// JSON body extractor whose rejections use the API error format.
pub struct Body<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, ApiError> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(v)) => Ok(Body(v)),
            Err(e) => Err(ApiError::BadRequest(e.body_text())),
        }
    }
}

/// Query extractor whose rejections use the API error format.
pub struct Q<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for Q<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, ApiError> {
        match axum::extract::Query::<T>::from_request_parts(parts, state).await {
            Ok(axum::extract::Query(v)) => Ok(Q(v)),
            Err(e) => Err(ApiError::BadRequest(e.body_text())),
        }
    }
}

/// Load a document the user can access. Inaccessible and missing documents
/// are both 404 so document ids cannot be probed. Trashed documents are only
/// returned when `allow_trashed`.
pub async fn load_doc(
    st: &AppState,
    user_id: &str,
    doc_id: &str,
    allow_trashed: bool,
) -> ApiResult<(DocInfo, Access)> {
    let (uid, did) = (user_id.to_string(), doc_id.to_string());
    let plugin = st.plugin.clone();
    st.db
        .call(move |c| {
            let mut access = store::access::document(c, &uid, &did)?
                .ok_or_else(|| ApiError::not_found("document"))?;
            let mut doc = store::docs::get_document(c, &uid, &did)?;
            if doc.trashed_at.is_some() && !allow_trashed {
                return Err(ApiError::not_found("document"));
            }
            plugin.apply_doc_plan(c, &uid, &mut doc, &mut access)?;
            doc.role = Some(access.role);
            doc.can_export = access.can_export;
            Ok((doc, access))
        })
        .await
}

pub fn require(ok: bool, msg: &str) -> ApiResult<()> {
    if ok {
        Ok(())
    } else {
        Err(ApiError::forbidden(msg))
    }
}

/// Write an audit entry (fire-and-check: failures surface as 500).
#[allow(clippy::too_many_arguments)]
pub async fn audit(
    st: &AppState,
    org_id: Option<String>,
    actor_id: Option<String>,
    action: &'static str,
    target_type: &'static str,
    target_id: Option<String>,
    ip: &str,
    details: Value,
) -> ApiResult<i64> {
    let ip = ip.to_string();
    st.db
        .call(move |c| {
            audit::record(
                c,
                audit::Event {
                    org_id: org_id.as_deref(),
                    actor_id: actor_id.as_deref(),
                    action,
                    target_type,
                    target_id: target_id.as_deref(),
                    ip: &ip,
                    details,
                },
            )
        })
        .await
}

/// Parse a role string into an `ApiError::BadRequest` on failure.
pub fn parse_role<T: std::str::FromStr<Err = String>>(s: &str) -> ApiResult<T> {
    s.parse().map_err(ApiError::BadRequest)
}
