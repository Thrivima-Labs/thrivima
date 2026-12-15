-- Schema version 7: model-provider API keys kept for a user's account (BYOK),
-- sealed with the AI master key (ai_vault.rs, docs/security/byok.md), and the
-- per-org policy that governs their use.
--
-- A key row is never deleted by the app: revoking sets revoked_at and zeroes
-- the ciphertext, so the audit trail keeps who had which key (by fingerprint)
-- and when.
CREATE TABLE IF NOT EXISTS ai_provider_keys (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider      TEXT NOT NULL,              -- preset family (openai, anthropic, …) or custom
    label         TEXT NOT NULL,              -- 'default' unless the user names a second key
    base_url      TEXT NOT NULL,              -- the key is only ever sent to this origin
    model         TEXT NOT NULL,
    secret_cipher BLOB NOT NULL,              -- AES-256-GCM ciphertext || tag; zeroed on revoke
    secret_nonce  BLOB NOT NULL,              -- 96-bit random nonce, fresh per write
    kdf           INTEGER NOT NULL,           -- 1: HKDF from the server secret, 2: GC_AI_MASTER_KEY
    version       INTEGER NOT NULL,           -- 1: AES-256-GCM, AAD = user_id || provider || id
    master_key_id TEXT NOT NULL,              -- which master key sealed it (rotation)
    fingerprint   TEXT NOT NULL,              -- first 16 hex of SHA-256(plaintext)
    last4         TEXT NOT NULL,              -- '' for keys too short to show any of
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER,
    revoked_at    INTEGER
);
CREATE INDEX IF NOT EXISTS ai_provider_keys_user ON ai_provider_keys(user_id);
-- One active key per (user, provider, label); revoked rows stay for audit.
CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_keys_active
    ON ai_provider_keys(user_id, provider, label) WHERE revoked_at IS NULL;

-- An org without a row has the defaults: BYOK on, any host.
CREATE TABLE IF NOT EXISTS org_ai_policy (
    org_id        TEXT PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    byok_enabled  INTEGER NOT NULL DEFAULT 1,
    allowed_hosts TEXT NOT NULL DEFAULT '[]', -- JSON array; empty means any host
    updated_by    TEXT,
    updated_at    INTEGER NOT NULL
);
