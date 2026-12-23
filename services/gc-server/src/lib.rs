//! GraphiCAD backend server: auth, organizations, documents, Git-style
//! version control and real-time collaboration over WebSockets.
//!
//! The binary (`main.rs`) is a thin wrapper around [`start_with`]; commercial
//! distributions extend the server through [`plugin::CloudPlugin`] via
//! [`start_with_plugin`].

pub mod ai_vault;
pub mod api;
pub mod attach;
pub mod auth;
pub mod canary;
pub mod cluster;
pub mod config;
pub mod crypto;
pub mod error;
pub mod geometry;
pub mod mail;
// R7-H: the hosted MCP endpoint (/api/mcp).
pub mod mcp;
pub mod perm;
pub mod plugin;
pub mod proxy;
pub mod regen_disk;
pub mod session;
pub mod shadow;
pub mod sim_hub;
pub mod state;
pub mod store;
// Two-step verification codes (api/two_factor.rs).
pub mod totp;
pub mod util;
pub mod vcs;
pub mod wasm_stamp;
// Outgoing webhooks: signing, SSRF guard, delivery queue worker.
pub mod webhooks;
pub mod ws;

use axum::extract::DefaultBodyLimit;
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::Router;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

pub use config::Config;
pub use geometry::{GeometryService, NoopGeometry};
pub use plugin::{CloudPlugin, NoopPlugin};

#[derive(Clone)]
pub struct AppState {
    pub db: store::Db,
    pub hub: session::Hub,
    /// Multi-viewer live simulation rooms (role/queue/state relay).
    pub sim_hub: sim_hub::SimHub,
    /// Short-lived CORS+CORP bundle store for `live.mujoco.org`.
    pub sim_bundles: api::sim::SimBundleStore,
    pub config: Arc<Config>,
    pub geometry: Arc<dyn GeometryService>,
    /// Encrypts secrets stored in the database.
    pub secrets: Arc<crypto::SecretBox>,
    /// Seals the model-provider keys users save to their account (BYOK).
    pub ai_keys: Arc<ai_vault::KeyVault>,
    /// Rate limits and shared server state (shared between nodes).
    pub state: state::SharedState,
    /// Login and password-reset attempts per client IP + email.
    pub login_limiter: Arc<state::RateLimiter>,
    pub mailer: Arc<mail::Mailer>,
    /// R7-H: the MCP sidecar behind `/api/mcp`.
    pub mcp: Arc<mcp::McpGateway>,
    /// Outgoing webhook deliveries (webhooks.rs).
    pub webhooks: Arc<webhooks::Webhooks>,
    /// Which proxies' `X-Forwarded-For` is believed (`GC_TRUST_PROXY`, `GC_TRUSTED_PROXIES`).
    pub proxy: Arc<proxy::ProxyTrust>,
    /// Optional cloud/enterprise plugin hooks (defaults to [`NoopPlugin`]).
    pub plugin: Arc<dyn CloudPlugin>,
}

/// Build the HTTP application: `/api/*` plus plugin routes and optional static SPA hosting.
pub fn app(state: AppState) -> Router {
    let origins: Vec<HeaderValue> = state
        .config
        .allowed_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::HeaderName::from_static("x-filename"),
            // R7-H: MCP Streamable HTTP from browser-based clients on allowed origins.
            header::HeaderName::from_static("mcp-session-id"),
            header::HeaderName::from_static("mcp-protocol-version"),
            header::HeaderName::from_static("last-event-id"),
        ])
        .expose_headers([header::HeaderName::from_static("mcp-session-id")]);
    let static_dir = state.config.static_dir.clone();
    let api_router = api::router()
        .merge(state.plugin.api_router(&state))
        .fallback(api::not_found);
    let router = Router::new()
        .nest("/api", api_router)
        .merge(state.plugin.root_router(&state));
    let mut router = router.with_state(state.clone());
    if let Some(dir) = static_dir {
        // SPA: unknown non-API paths serve index.html so client routing works.
        // Content-hashed Vite assets under `/assets/` never change in place: mark them immutable so
        // reloads skip network revalidation of multi-megabyte JS/WASM chunks; keep HTML `no-cache`
        // so fresh deploys pick up the new entry manifest immediately.
        // A file missing there is a 404 and never index.html: during a release a browser may ask
        // for a file of the other version, and would keep that page under its name for a year.
        let index = dir.join("index.html");
        let static_cache = axum::middleware::from_fn(
            |req: axum::extract::Request, next: axum::middleware::Next| async move {
                let is_hashed_asset = req.uri().path().starts_with("/assets/");
                let mut res = next.run(req).await;
                if is_hashed_asset && res.status() == StatusCode::NOT_FOUND {
                    res.headers_mut()
                        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                } else if res.status().is_success()
                    && !res.headers().contains_key(header::CACHE_CONTROL)
                {
                    if is_hashed_asset {
                        res.headers_mut().insert(
                            header::CACHE_CONTROL,
                            HeaderValue::from_static("public, max-age=31536000, immutable"),
                        );
                    } else if res
                        .headers()
                        .get(header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .is_some_and(|ct| ct.starts_with("text/html"))
                    {
                        res.headers_mut()
                            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
                    }
                }
                res
            },
        );
        router = router.fallback_service(
            axum::Router::new()
                .nest_service("/assets", ServeDir::new(dir.join("assets")))
                .fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)))
                .layer(static_cache),
        );
    }
    let router = router
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024))
        .layer(TraceLayer::new_for_http())
        .layer(SimBundleExemptCorsLayer { cors });
    state.plugin.wrap_router(&state, router)
}

/// Applies the credentialed `CorsLayer` to all routes EXCEPT the public
/// `/api/sim/live-bundle/{token}/{*path}` asset endpoints, which emit their own
/// `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin`
/// headers for `https://live.mujoco.org` (and handle `OPTIONS` preflight directly).
#[derive(Clone)]
struct SimBundleExemptCorsLayer {
    cors: CorsLayer,
}

#[derive(Clone)]
struct SimBundleExemptCors<S> {
    inner: S,
    cors: tower_http::cors::Cors<S>,
}

impl<S: Clone> tower::Layer<S> for SimBundleExemptCorsLayer {
    type Service = SimBundleExemptCors<S>;

    fn layer(&self, inner: S) -> Self::Service {
        let cors = self.cors.layer(inner.clone());
        SimBundleExemptCors { inner, cors }
    }
}

impl<S, ReqBody, ResBody> tower::Service<axum::http::Request<ReqBody>> for SimBundleExemptCors<S>
where
    S: tower::Service<axum::http::Request<ReqBody>, Response = axum::http::Response<ResBody>>,
    ResBody: Default,
{
    type Response = axum::http::Response<ResBody>;
    type Error = S::Error;
    type Future =
        futures_util::future::Either<S::Future, tower_http::cors::ResponseFuture<S::Future>>;

    fn poll_ready(
        &mut self,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), Self::Error>> {
        futures_util::ready!(self.inner.poll_ready(cx))?;
        self.cors.poll_ready(cx)
    }

    fn call(&mut self, req: axum::http::Request<ReqBody>) -> Self::Future {
        if req.uri().path().starts_with("/api/sim/live-bundle/") {
            futures_util::future::Either::Left(self.inner.call(req))
        } else {
            futures_util::future::Either::Right(self.cors.call(req))
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("cannot bind: {0}")]
    Io(#[from] std::io::Error),
    #[error("cannot open database: {0}")]
    Db(#[from] error::ApiError),
    #[error("secret key: {0}")]
    SecretKey(#[from] crypto::CryptoError),
    #[error("configuration: {0}")]
    Config(String),
    /// The MCP sidecar's gc-wasm build does not match the checkout (`--allow-stale-wasm` to start anyway).
    #[error(transparent)]
    StaleWasm(#[from] wasm_stamp::StaleWasm),
}

/// Refuse to start when the MCP sidecar would load a gc-wasm build older than
/// the checkout: it would serve an old feature catalogue without any error.
/// Only when this server starts the sidecar itself, and only if its script is found.
fn check_mcp_wasm(config: &Config) -> Result<(), StartError> {
    let upstream = config
        .mcp_upstream
        .as_deref()
        .is_some_and(|u| !u.is_empty());
    if config.disable_mcp || upstream {
        return Ok(());
    }
    let Some(script) = mcp::find_script(config) else {
        return Ok(());
    };
    let verdict = wasm_stamp::inspect(&wasm_stamp::pkg_dir_for_script(&script));
    tracing::debug!(status = ?verdict.status, detail = %verdict.detail, "gc-wasm build check");
    wasm_stamp::enforce(&verdict, config.allow_stale_wasm, |m| tracing::warn!("{m}"))?;
    Ok(())
}

/// Install rustls' ring crypto provider as the process default (idempotent).
/// Outbound HTTPS and SMTP use rustls without a compiled-in provider.
#[allow(deprecated)]
pub fn init_tls() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// Hourly purge of documents trashed longer than `GC_TRASH_RETENTION_DAYS`.
fn spawn_trash_purge(state: AppState, days: i64) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(3600));
        loop {
            tick.tick().await;
            match api::admin::purge_trash(&state, None, days, None, "system").await {
                Ok(n) if n > 0 => tracing::info!(purged = n, days, "purged trashed documents"),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "trash purge failed"),
            }
        }
    });
}

/// A running server.
pub struct Server {
    pub addr: SocketAddr,
    pub state: AppState,
    shutdown: Option<oneshot::Sender<()>>,
    handle: JoinHandle<std::io::Result<()>>,
}

impl Server {
    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// Stop accepting connections, close branch sessions and wait (bounded) for in-flight requests.
    pub async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        self.state.hub.close_all();
        self.state.webhooks.stop();
        self.state.mcp.shutdown().await;
        let _ = tokio::time::timeout(Duration::from_secs(5), &mut self.handle).await;
        self.handle.abort();
    }

    /// Run until the server task ends.
    pub async fn wait(self) -> std::io::Result<()> {
        self.handle
            .await
            .unwrap_or_else(|e| Err(std::io::Error::other(e)))
    }
}

/// Start with the no-op geometry backend and no-op cloud plugin.
pub async fn start(config: Config) -> Result<Server, StartError> {
    start_with(config, Arc::new(NoopGeometry)).await
}

/// Start with the given geometry backend and the no-op cloud plugin.
pub async fn start_with(
    config: Config,
    geometry: Arc<dyn GeometryService>,
) -> Result<Server, StartError> {
    start_with_plugin(config, geometry, Arc::new(NoopPlugin)).await
}

/// Start with the given geometry backend and cloud plugin.
pub async fn start_with_plugin(
    config: Config,
    geometry: Arc<dyn GeometryService>,
    plugin: Arc<dyn CloudPlugin>,
) -> Result<Server, StartError> {
    check_mcp_wasm(&config)?;
    plugin.validate_config()?;
    let db = store::Db::open_with_init(&config.db, |c| plugin.init_db(c))?;
    geometry::configure_regen_cache(
        config.regen_cache == config::Switch::On,
        config.regen_cache_mb,
    );
    geometry::configure_import_cache(config.import_cache_dir(), config.import_cache_mb);
    geometry::configure_regen_idle(config.regen_idle_min);
    geometry::configure_regen_disk_cache(config.regen_disk_cache_dir(), config.regen_disk_cache_mb);
    geometry.bind_store(db.clone());
    let hub = if config.peer_poll_ms > 0 {
        session::Hub::with_peers(
            db.clone(),
            Duration::from_secs(config.session_idle_secs),
            config.snapshot_every,
            Duration::from_millis(config.peer_poll_ms),
        )
    } else {
        session::Hub::new(
            db.clone(),
            Duration::from_secs(config.session_idle_secs),
            config.snapshot_every,
        )
    };
    let material = crypto::load_material(config.secret_key.as_deref(), &config.data_dir())?;
    let secrets = crypto::SecretBox::from_material(&material);
    let ai_keys = ai_vault::KeyVault::from_config(
        config.ai_master_key.as_ref().map(|k| k.0.as_str()),
        config.ai_master_key_previous.as_ref().map(|k| k.0.as_str()),
        &material,
    )
    .map_err(|e| StartError::Config(e.to_string()))?;
    drop(material);
    let ai_keys = Arc::new(ai_keys);
    api::ai_keys::reseal_previous(&db, &ai_keys).await?;
    let mailer = mail::Mailer::new(&mail::MailConfig {
        smtp_url: config.smtp_url.as_deref(),
        resend_api_key: config.resend_api_key.as_ref().map(|k| k.0.as_str()),
        // An empty GC_MAIL_FROM (compose passes unset variables as "") falls back to GC_SMTP_FROM.
        from: config
            .mail_from
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(config.smtp_from.as_deref()),
    })
    .map_err(StartError::Config)?;
    // Said once at startup: without it, "the reset email never came" has no visible cause.
    tracing::info!(email = %mailer.describe(), "outgoing email");
    let shared: state::SharedState = match config.state_store {
        config::StateStoreKind::Sqlite => Arc::new(state::SqliteState::new(db.clone())),
        config::StateStoreKind::Memory => Arc::new(state::MemoryState::default()),
    };
    let state = AppState {
        db,
        hub,
        sim_hub: sim_hub::SimHub::new(),
        sim_bundles: api::sim::SimBundleStore::new(),
        config: Arc::new(config.clone()),
        geometry,
        secrets: Arc::new(secrets),
        ai_keys,
        login_limiter: Arc::new(state::RateLimiter::new(
            shared.clone(),
            "login",
            state::Limit::new(
                config.login_max_attempts,
                Duration::from_secs(config.login_window_secs),
            ),
        )),
        state: shared,
        mailer: Arc::new(mailer),
        mcp: Arc::new(mcp::McpGateway::new(&config)),
        webhooks: Arc::new(webhooks::Webhooks::new(config.webhook_allow_private)),
        proxy: Arc::new(proxy::ProxyTrust::from_config(&config).map_err(StartError::Config)?),
        plugin: plugin.clone(),
    };
    if config.webhook_allow_private {
        tracing::warn!("GC_WEBHOOK_ALLOW_PRIVATE is on: webhooks may reach private and loopback addresses (development only)");
    }
    webhooks::spawn_worker(state.clone());
    store::links::spawn_backfill(state.db.clone());
    state.sim_hub.spawn_idle_sweep();
    if let Some(days) = config.trash_retention_days {
        spawn_trash_purge(state.clone(), days.max(0));
    }
    plugin.on_start(&state).await?;
    let listener = tokio::net::TcpListener::bind(config.bind).await?;
    let addr = listener.local_addr()?;
    state.mcp.set_bound(addr);
    let (tx, rx) = oneshot::channel::<()>();
    let svc = app(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
    let handle = tokio::spawn(async move {
        axum::serve(listener, svc)
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            })
            .await
    });
    tracing::info!(%addr, db = %config.db.display(), "gc-server listening");
    Ok(Server {
        addr,
        state,
        shutdown: Some(tx),
        handle,
    })
}
