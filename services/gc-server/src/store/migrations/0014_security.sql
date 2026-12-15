-- Two-step verification (TOTP) for password sign-in, and outgoing webhooks.

-- One row per account that has started or finished enrollment. Secrets are
-- sealed with the server key (crypto.rs, context `totp:<user id>`).
CREATE TABLE IF NOT EXISTS user_totp (
    user_id               TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_sealed         TEXT,             -- the active secret; NULL until the first confirmation
    enabled_at            INTEGER,          -- NULL: two-step verification is off
    last_step             INTEGER,          -- last accepted time step: a code works once
    pending_secret_sealed TEXT,             -- an enrollment waiting for its first code
    pending_created_at    INTEGER,
    created_at            INTEGER NOT NULL
);

-- Single-use recovery codes, stored as keyed hashes (SecretBox::keyed_hash).
CREATE TABLE IF NOT EXISTS user_recovery_codes (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used_at    INTEGER
);
CREATE INDEX IF NOT EXISTS user_recovery_codes_user ON user_recovery_codes(user_id);

-- 1: members of this org must use two-step verification when they sign in
-- with a password (single sign-on leaves it to the identity provider).
ALTER TABLE orgs ADD COLUMN require_totp INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS webhooks (
    id                         TEXT PRIMARY KEY,
    org_id                     TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    url                        TEXT NOT NULL,
    description                TEXT NOT NULL DEFAULT '',
    events                     TEXT NOT NULL,       -- JSON array of event types
    secret_sealed              TEXT NOT NULL,       -- context `webhook:<id>`
    previous_secret_sealed     TEXT,                -- still signs until previous_secret_expires_at
    previous_secret_expires_at INTEGER,
    active                     INTEGER NOT NULL DEFAULT 1,
    created_by                 TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at                 INTEGER NOT NULL,
    updated_at                 INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS webhooks_org ON webhooks(org_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id              TEXT PRIMARY KEY,
    webhook_id      TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event_id        TEXT NOT NULL,
    event           TEXT NOT NULL,
    payload         TEXT NOT NULL,
    status          TEXT NOT NULL,    -- pending | succeeded | failed
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER,          -- pending only; a claimed delivery is leased forward
    last_attempt_at INTEGER,
    response_status INTEGER,
    response_body   TEXT,             -- the first KiB
    error           TEXT,
    duration_ms     INTEGER,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS webhook_deliveries_hook ON webhook_deliveries(webhook_id, created_at);
