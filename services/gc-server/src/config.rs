//! Server configuration from CLI flags or environment variables.

use clap::Parser;
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Parser, Debug, Clone)]
#[command(
    name = "gc-server",
    version,
    about = "GraphiCAD backend: auth, documents, version control and real-time collaboration"
)]
pub struct Config {
    /// Address to listen on.
    #[arg(long, env = "GC_BIND", default_value = "127.0.0.1:8080")]
    pub bind: SocketAddr,

    /// SQLite database file (created if missing).
    #[arg(long, env = "GC_DB", default_value = "graphicad.db")]
    pub db: PathBuf,

    /// Directory with the built web app; served with SPA fallback to index.html.
    #[arg(long, env = "GC_STATIC_DIR")]
    pub static_dir: Option<PathBuf>,

    /// Origins allowed for CORS with credentials and for cookie-authenticated
    /// WebSockets (comma separated, e.g. `http://localhost:5173`).
    #[arg(long, env = "GC_ALLOWED_ORIGINS", value_delimiter = ',')]
    pub allowed_origins: Vec<String>,

    /// Mark the session cookie `Secure` (enable behind HTTPS).
    #[arg(long, env = "GC_SECURE_COOKIES")]
    pub secure_cookies: bool,

    /// Let outgoing webhooks reach loopback, private and link-local
    /// addresses (development and tests only: it disables the SSRF guard).
    #[arg(long, env = "GC_WEBHOOK_ALLOW_PRIVATE")]
    pub webhook_allow_private: bool,

    /// Take the client IP for rate limits and the audit log from
    /// `X-Forwarded-For`, as set by a reverse proxy (Caddy, nginx). The header
    /// is only believed on connections from `--trusted-proxies`, and only the
    /// address the nearest untrusted hop was given: entries a client wrote
    /// itself, to the left, are ignored (src/proxy.rs).
    #[arg(long, env = "GC_TRUST_PROXY")]
    pub trust_proxy: bool,

    /// The proxies whose `X-Forwarded-For` is believed: addresses or CIDR
    /// ranges, comma-separated. Default: loopback and private networks, i.e. a
    /// proxy on the same machine or in the same Docker network. Narrow it to
    /// the proxy's own address where you can (`127.0.0.1` for Caddy on the
    /// host); add a CDN's published ranges if one sits in front.
    #[arg(long, env = "GC_TRUSTED_PROXIES", value_delimiter = ',')]
    pub trusted_proxies: Vec<String>,

    /// Session lifetime in days.
    #[arg(long, env = "GC_SESSION_TTL_DAYS", default_value_t = 30)]
    pub session_ttl_days: i64,

    /// Persist a branch snapshot every N ops (loading replays from the latest snapshot).
    #[arg(long, env = "GC_SNAPSHOT_EVERY", default_value_t = 200)]
    pub snapshot_every: u64,

    /// Seconds an in-memory branch session stays alive without connected clients.
    #[arg(long, env = "GC_SESSION_IDLE_SECS", default_value_t = 60)]
    pub session_idle_secs: u64,

    /// Public base URL of the app (e.g. `https://cad.example.com`), used for
    /// invite links and password-reset links. Default: derived from the
    /// request's `Host` header.
    #[arg(long, env = "GC_PUBLIC_URL")]
    pub public_url: Option<String>,

    /// Directory for server-managed files (the generated secret key).
    /// Default: the directory containing the database.
    #[arg(long, env = "GC_DATA_DIR")]
    pub data_dir: Option<PathBuf>,

    /// Key that encrypts secrets at rest. Any string; a 256-bit AES key is
    /// derived from it. If unset, a random key is generated once and stored in
    /// `<data dir>/gc-secret.key`.
    #[arg(long, env = "GC_SECRET_KEY", hide_env_values = true)]
    pub secret_key: Option<String>,

    /// Master key for the API keys users save for their own model providers
    /// (BYOK): 32 bytes, base64 (`openssl rand -base64 32`). Unset: derived
    /// from the secret key above. Losing it makes every saved key
    /// unreadable (users must save them again). docs/security/byok.md.
    #[arg(long, env = "GC_AI_MASTER_KEY", hide_env_values = true)]
    pub ai_master_key: Option<Secret>,

    /// During a master-key rotation: the old key (base64), or `derived` for
    /// the key derived from the secret key. At startup every saved key
    /// sealed with it is re-sealed with the current one; remove it after.
    #[arg(long, env = "GC_AI_MASTER_KEY_PREVIOUS", hide_env_values = true)]
    pub ai_master_key_previous: Option<Secret>,

    /// SMTP server for outgoing mail, e.g. `smtps://user:pass@smtp.example.com`
    /// or `smtp://localhost:25`. Unset (and no Resend key): no email is sent
    /// (reset links are logged).
    #[arg(long, env = "GC_SMTP_URL", hide_env_values = true)]
    pub smtp_url: Option<String>,

    /// Resend API key (`re_…`): outgoing mail through Resend's HTTP API instead
    /// of SMTP, so the only other setting is the sender. The sender's domain
    /// must be verified in Resend. Not together with `GC_SMTP_URL`.
    #[arg(long, env = "GC_RESEND_API_KEY", hide_env_values = true)]
    pub resend_api_key: Option<Secret>,

    /// Sender for outgoing mail, e.g. `Thrivima <noreply@example.com>`.
    /// Required with `GC_SMTP_URL` or `GC_RESEND_API_KEY`.
    #[arg(long, env = "GC_MAIL_FROM")]
    pub mail_from: Option<String>,

    /// The older name of `GC_MAIL_FROM`, still read when that is unset.
    #[arg(long, env = "GC_SMTP_FROM")]
    pub smtp_from: Option<String>,

    /// Login attempts allowed per client IP and email within the window.
    #[arg(long, env = "GC_LOGIN_MAX_ATTEMPTS", default_value_t = 10)]
    pub login_max_attempts: u32,

    /// Login rate-limit window in seconds (attempts refill linearly over it).
    #[arg(long, env = "GC_LOGIN_WINDOW_SECS", default_value_t = 900)]
    pub login_window_secs: u64,

    /// Largest file accepted by `POST /documents/{id}/blobs` (CAD imports), in MB.
    #[arg(long, env = "GC_MAX_UPLOAD_MB", default_value_t = 200)]
    pub max_upload_mb: u64,

    /// Permanently delete documents that have been in the trash longer than
    /// this many days (checked hourly). Unset: never purge automatically.
    #[arg(long, env = "GC_TRASH_RETENTION_DAYS")]
    pub trash_retention_days: Option<i64>,

    /// Where rate limits and shared state live. `sqlite` (the default) shares
    /// them through the database so several nodes can serve one database;
    /// `memory` keeps them in this process and is only correct for a single node.
    #[arg(long, env = "GC_STATE_STORE", value_enum, default_value_t = StateStoreKind::Sqlite)]
    pub state_store: StateStoreKind,

    /// How often (ms) an open branch session and the document notice relay
    /// look for changes written by other nodes on the same database. 0 turns
    /// polling off (single node); edits still check the branch head first.
    #[arg(long, env = "GC_PEER_POLL_MS", default_value_t = 500)]
    pub peer_poll_ms: u64,

    // R7-H: the hosted MCP endpoint (docs/adr/0011-hosted-mcp-endpoint.md).
    /// Turn off the hosted MCP endpoint `/api/mcp` (it answers 404).
    #[arg(long, env = "GC_DISABLE_MCP")]
    pub disable_mcp: bool,

    /// Let the Assistant's chat proxy (`POST /api/ai/chat`, saved-key tests)
    /// connect to localhost and private-network addresses, for models served
    /// on the LAN (Ollama, vLLM). Off by default: on a shared server it would
    /// let any signed-in user reach this server's own network. Cloud metadata
    /// addresses stay refused either way.
    #[arg(long, env = "GC_AI_ALLOW_PRIVATE_HOSTS")]
    pub ai_allow_private_hosts: bool,

    /// Node.js (20.10 or later) that runs the MCP sidecar.
    #[arg(long, env = "GC_MCP_NODE", default_value = "node")]
    pub mcp_node: String,

    /// The MCP server script the sidecar runs (`graphicad-mcp.mjs` from
    /// @graphicad/mcp). Default: `mcp/graphicad-mcp.mjs` next to this
    /// binary, else `packages/mcp/dist/graphicad-mcp.mjs` or
    /// `packages/mcp/bin/graphicad-mcp.mjs` under the working directory.
    #[arg(long, env = "GC_MCP_SCRIPT")]
    pub mcp_script: Option<PathBuf>,

    /// Use an MCP sidecar that is already running (`graphicad-mcp --http`,
    /// e.g. `http://mcp:8790`) instead of starting one.
    #[arg(long, env = "GC_MCP_UPSTREAM")]
    pub mcp_upstream: Option<String>,

    /// Shared secret for `--mcp-upstream` (its `GC_MCP_KEY`). A started
    /// sidecar gets a random one.
    #[arg(long, env = "GC_MCP_KEY", hide_env_values = true)]
    pub mcp_key: Option<String>,

    /// Start even if the MCP sidecar's gc-wasm build (packages/wasm/pkg) is
    /// older than this checkout or has no build stamp. By default the server
    /// refuses to start, because a stale build serves an old feature
    /// catalogue without any error; rebuild with `node tools/build-wasm.mjs`.
    #[arg(long, env = "GC_ALLOW_STALE_WASM")]
    pub allow_stale_wasm: bool,

    /// Requests to `/api/mcp` allowed per user per minute.
    #[arg(long, env = "GC_MCP_RATE_PER_MIN", default_value_t = 600)]
    pub mcp_rate_per_min: u32,

    /// Incremental Component regeneration: `on` keeps the state after every
    /// feature and each body's output, so an edit rebuilds only the features
    /// after it; `off` (the kill switch) rebuilds every feature every time.
    #[arg(long, env = "GC_REGEN_CACHE", value_enum, default_value_t = Switch::On)]
    pub regen_cache: Switch,

    /// Memory for kept regeneration states and body output, MB, shared by
    /// the geometry workers (0 = auto: 25% of system RAM, 2048..12288 MB;
    /// OCCT's own native memory is additional).
    #[arg(long, env = "GC_REGEN_CACHE_MB", default_value_t = 0)]
    pub regen_cache_mb: usize,

    /// Minutes an unused Part Studio's kept regeneration states stay in
    /// memory (0 = until the memory budget needs the room). While they are
    /// kept, an edit rebuilds only what changed.
    #[arg(long, env = "GC_REGEN_IDLE_MIN", default_value_t = 480)]
    pub regen_idle_min: u64,

    /// Where finished Part Studio results are kept between restarts, so a
    /// Part Studio that has not changed opens without regenerating.
    /// Default: `regen-cache` in the data directory.
    #[arg(long, env = "GC_REGEN_DISK_CACHE_DIR")]
    pub regen_disk_cache_dir: Option<PathBuf>,

    /// Disk the kept Part Studio results may use, MB; the least recently
    /// opened are removed first. 0 turns it off.
    #[arg(long, env = "GC_REGEN_DISK_CACHE_MB", default_value_t = 4096)]
    pub regen_disk_cache_mb: u64,

    /// Where parsed STEP and IGES imports are kept between restarts, so the
    /// first open after a restart does not read a large file again (minutes
    /// for a big assembly). Default: `import-cache` in the data directory.
    #[arg(long, env = "GC_IMPORT_CACHE_DIR")]
    pub import_cache_dir: Option<PathBuf>,

    /// Disk the import cache may use, MB; the least recently opened files
    /// are removed first. 0 turns it off.
    #[arg(long, env = "GC_IMPORT_CACHE_MB", default_value_t = 8192)]
    pub import_cache_mb: u64,
}

/// A credential from the environment: printed as `***`, never its value.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(pub String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("***")
    }
}

impl std::str::FromStr for Secret {
    type Err = std::convert::Infallible;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(Secret(s.trim().to_string()))
    }
}

#[derive(clap::ValueEnum, Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    On,
    Off,
}

#[derive(clap::ValueEnum, Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateStoreKind {
    Sqlite,
    Memory,
}

impl Config {
    /// Defaults suitable for tests: ephemeral port, given database path.
    pub fn for_tests(db: impl Into<PathBuf>) -> Self {
        let mut c = Config::parse_from(["gc-server"]);
        c.bind = "127.0.0.1:0".parse().expect("valid addr");
        c.db = db.into();
        // Process-wide, and a test's parses must not outlive it.
        c.import_cache_mb = 0;
        c.regen_disk_cache_mb = 0;
        c.regen_cache_mb = 512;
        // The mock model hosts in the tests listen on loopback; tests of the
        // production default turn this back off.
        c.ai_allow_private_hosts = true;
        c
    }

    /// `--import-cache-dir`, else `import-cache` in the data directory; None when off.
    pub fn import_cache_dir(&self) -> Option<PathBuf> {
        (self.import_cache_mb > 0).then(|| {
            self.import_cache_dir
                .clone()
                .unwrap_or_else(|| self.data_dir().join("import-cache"))
        })
    }

    /// `--regen-disk-cache-dir`, else `regen-cache` in the data directory; None when off.
    pub fn regen_disk_cache_dir(&self) -> Option<PathBuf> {
        (self.regen_disk_cache_mb > 0).then(|| {
            self.regen_disk_cache_dir
                .clone()
                .unwrap_or_else(|| self.data_dir().join("regen-cache"))
        })
    }

    /// Where server-managed files live: `--data-dir`, else the database's directory.
    pub fn data_dir(&self) -> PathBuf {
        self.data_dir.clone().unwrap_or_else(|| {
            self.db
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."))
        })
    }
}
