-- Schema version 5: shared server state (multi-node).
-- SAML tables moved to the cloud server plugin.
--
-- Several gc-server processes may share one database. Anything that used to
-- live in one process's memory and must agree across processes lives here:
-- rate-limit buckets, short-lived keyed values and the document event log that
-- lets every node fan out comment and review notices to its own WebSocket clients.

-- Token buckets: `tokens` as of `updated_ms`, refilled on read.
CREATE TABLE IF NOT EXISTS rate_buckets (
    bucket     TEXT NOT NULL,
    key        TEXT NOT NULL,
    tokens     REAL NOT NULL,
    updated_ms INTEGER NOT NULL,
    PRIMARY KEY (bucket, key)
);

-- Keyed values with an expiry. Expired rows are ignored and swept.
CREATE TABLE IF NOT EXISTS kv_state (
    ns         TEXT NOT NULL,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (ns, key)
);
CREATE INDEX IF NOT EXISTS kv_state_expiry ON kv_state(expires_at);

-- Document-wide notices (comments, reviews) for the nodes that did not
-- produce them. Rows are kept for a few minutes.
CREATE TABLE IF NOT EXISTS cluster_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    node        TEXT NOT NULL,
    document_id TEXT NOT NULL,
    message     TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
