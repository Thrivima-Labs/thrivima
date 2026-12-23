//! Extension seam allowing commercial/cloud builds to register additional
//! database tables, HTTP routes, middleware, startup tasks, and policy hooks
//! without leaking proprietary logic into the open-core server.

use crate::error::ApiResult;
use crate::perm::Access;
use crate::store::docs::DocInfo;
use crate::{AppState, StartError};
use axum::Router;
use rusqlite::Connection;
use serde_json::{Map, Value};
use std::any::Any;
use std::future::Future;
use std::pin::Pin;

/// Tab counts in a document being created or imported, passed to
/// [`CloudPlugin::check_can_create_doc`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TabCounts {
    pub components: i64,
    pub assemblies: i64,
    /// True when the client is creating a built-in sample copy.
    pub is_sample: bool,
    /// True when the document is a fork: a copy of a project another account published.
    pub is_fork: bool,
}

/// New accounts one address may make in 15 minutes, unless a plugin says otherwise.
pub const SIGNUPS_PER_IP: u32 = 20;

/// Extension hooks implemented by cloud/enterprise distributions of `gc-server`.
///
/// The open-core server installs [`NoopPlugin`], whose default methods keep
/// local and self-hosted deployments completely free of commercial logic.
pub trait CloudPlugin: Send + Sync + 'static {
    /// Downcast hook so a plugin's route handlers can recover plugin-owned
    /// state from [`AppState::plugin`].
    fn as_any(&self) -> &dyn Any;

    /// Validate plugin-specific configuration before opening the database.
    fn validate_config(&self) -> Result<(), StartError> {
        Ok(())
    }

    /// Run plugin-specific SQLite migrations immediately after core migrations
    /// inside [`crate::store::Db::open_with_init`]. Must be idempotent.
    fn init_db(&self, _conn: &mut Connection) -> ApiResult<()> {
        Ok(())
    }

    /// Routes merged under `/api` (before the `/api` 404 fallback).
    fn api_router(&self, _state: &AppState) -> Router<AppState> {
        Router::new()
    }

    /// Routes merged at `/` (before the static SPA fallback), e.g. `/scim/v2/*`
    /// or Open Graph link-preview pages.
    fn root_router(&self, _state: &AppState) -> Router<AppState> {
        Router::new()
    }

    /// Wrap the fully assembled root [`Router`] with outermost middleware
    /// (after CORS and tracing), e.g. host-based admin console isolation.
    fn wrap_router(&self, _state: &AppState, router: Router) -> Router {
        router
    }

    /// Extra fields merged into `GET /api/health`. Defaults keep the frontend's
    /// `HealthResponse` schema cleanly typed when running open-core.
    fn health_extras<'a>(
        &'a self,
        _state: &'a AppState,
    ) -> Pin<Box<dyn Future<Output = Map<String, Value>> + Send + 'a>> {
        Box::pin(async {
            let mut m = Map::new();
            m.insert("guest_geometry".into(), Value::Bool(false));
            m.insert("gemini".into(), Value::Bool(false));
            m.insert("elevenlabs".into(), Value::Bool(false));
            m
        })
    }

    /// Run plugin startup tasks (seeding, provisioning, spawning background
    /// upkeep loops) once [`AppState`] is built and before binding the port.
    fn on_start<'a>(
        &'a self,
        _state: &'a AppState,
    ) -> Pin<Box<dyn Future<Output = Result<(), StartError>> + Send + 'a>> {
        Box::pin(async { Ok(()) })
    }

    /// Reject disabled or suspended accounts during authentication, password
    /// login, 2FA, password reset, and live WebSocket access checks.
    fn check_account_active(&self, _conn: &Connection, _user_id: &str) -> ApiResult<()> {
        Ok(())
    }

    /// Enforce organization SSO requirements for password registration, login,
    /// and password reset.
    fn check_sso_enforcement(&self, _conn: &Connection, _email: &str) -> ApiResult<()> {
        Ok(())
    }

    /// New accounts one address may make in 15 minutes. A school class shares
    /// one address, so a distribution may let its administrators raise this.
    fn signups_per_ip(&self, _conn: &Connection) -> ApiResult<u32> {
        Ok(SIGNUPS_PER_IP)
    }

    /// Enforce document creation / tab-count quotas when creating or importing
    /// a document.
    fn check_can_create_doc(
        &self,
        _conn: &Connection,
        _user_id: &str,
        _org_id: Option<&str>,
        _tabs: &TabCounts,
    ) -> ApiResult<()> {
        Ok(())
    }

    /// Invoked inside the creating transaction right after a document row is inserted.
    fn on_doc_created(
        &self,
        _conn: &Connection,
        _doc_id: &str,
        _user_id: &str,
        _is_sample: bool,
    ) -> ApiResult<()> {
        Ok(())
    }

    /// Fold plan limits into a loaded document's metadata and effective access.
    fn apply_doc_plan(
        &self,
        _conn: &Connection,
        _user_id: &str,
        _doc: &mut DocInfo,
        _access: &mut Access,
    ) -> ApiResult<()> {
        Ok(())
    }

    /// Whether a saved BYOK provider id should appear in `GET /api/ai/keys`.
    fn visible_ai_provider(&self, _provider: &str) -> bool {
        true
    }
}

/// Default no-op plugin installed by the open-core `gc-server` binary.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopPlugin;

impl CloudPlugin for NoopPlugin {
    fn as_any(&self) -> &dyn Any {
        self
    }
}
