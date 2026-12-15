-- Schema version 2: password resets, release management and branch deletion.
-- Enterprise SSO/SCIM tables moved to the cloud server plugin.

CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
);

-- Releases: a set of revisioned items pinned to one immutable version.
CREATE TABLE IF NOT EXISTS releases (
    id           TEXT PRIMARY KEY,
    document_id  TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_id   TEXT NOT NULL REFERENCES versions(id),
    title        TEXT NOT NULL,
    notes        TEXT NOT NULL DEFAULT '',
    state        TEXT NOT NULL,          -- pending | approved | released | rejected | obsolete
    auto_release INTEGER NOT NULL,
    created_by   TEXT NOT NULL REFERENCES users(id),
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    approved_at  INTEGER,
    released_at  INTEGER,
    released_by  TEXT,
    rejected_at  INTEGER,
    obsoleted_at INTEGER,
    obsoleted_by TEXT
);
CREATE INDEX IF NOT EXISTS releases_doc ON releases(document_id, created_at);

CREATE TABLE IF NOT EXISTS release_items (
    release_id  TEXT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    item_key    TEXT NOT NULL,           -- tab_id, or tab_id/part_id
    tab_id      TEXT NOT NULL,
    part_id     TEXT,
    part_number TEXT,
    revision    TEXT NOT NULL,
    position    INTEGER NOT NULL,
    PRIMARY KEY (release_id, item_key)
);
CREATE INDEX IF NOT EXISTS release_items_key ON release_items(document_id, item_key);

CREATE TABLE IF NOT EXISTS release_approvers (
    release_id TEXT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id),
    state      TEXT NOT NULL,            -- pending | approved | rejected
    comment    TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (release_id, user_id)
);

-- Deleted branches keep their row (reviews and merges reference them) but
-- are renamed `<name>~deleted~<id>` to free the name, and hidden.
ALTER TABLE branches ADD COLUMN deleted_at INTEGER;
