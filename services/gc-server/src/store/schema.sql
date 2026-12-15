-- GraphiCAD server schema, version 1. Timestamps are INTEGER milliseconds since the Unix epoch.
-- Kept to portable SQL (no SQLite-only types) so it maps 1:1 to Postgres (see ADR 0006).

CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
);

-- Login sessions (kind = 'session') and personal API tokens (kind = 'api'). Only hashes are stored.
CREATE TABLE IF NOT EXISTS tokens (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    name         TEXT,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at   INTEGER
);
CREATE INDEX IF NOT EXISTS tokens_user ON tokens(user_id, kind);

CREATE TABLE IF NOT EXISTS orgs (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS org_members (
    org_id     TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL,            -- owner | admin | member | guest
    created_at INTEGER NOT NULL,
    PRIMARY KEY (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS org_members_user ON org_members(user_id);

CREATE TABLE IF NOT EXISTS invites (
    id          TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    email       TEXT NOT NULL COLLATE NOCASE,
    role        TEXT NOT NULL,
    invited_by  TEXT NOT NULL REFERENCES users(id),
    created_at  INTEGER NOT NULL,
    accepted_at INTEGER
);
CREATE INDEX IF NOT EXISTS invites_email ON invites(email);

CREATE TABLE IF NOT EXISTS teams (
    id             TEXT PRIMARY KEY,
    org_id         TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    parent_team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
    created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
    team_id    TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_members_user ON team_members(user_id);

CREATE TABLE IF NOT EXISTS projects (
    id          TEXT PRIMARY KEY,
    org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL REFERENCES users(id),
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES projects(id),
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    folder      TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL REFERENCES users(id),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    trashed_at  INTEGER
);
CREATE INDEX IF NOT EXISTS documents_project ON documents(project_id);

-- Access control entries on a document or a project for a user or a team.
CREATE TABLE IF NOT EXISTS acl (
    resource_type  TEXT NOT NULL,        -- document | project
    resource_id    TEXT NOT NULL,
    principal_type TEXT NOT NULL,        -- user | team
    principal_id   TEXT NOT NULL,
    role           TEXT NOT NULL,        -- owner | editor | commenter | viewer
    can_export     INTEGER NOT NULL,
    granted_by     TEXT,
    created_at     INTEGER NOT NULL,
    PRIMARY KEY (resource_type, resource_id, principal_type, principal_id)
);
CREATE INDEX IF NOT EXISTS acl_principal ON acl(principal_type, principal_id);

CREATE TABLE IF NOT EXISTS share_links (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    can_export  INTEGER NOT NULL,
    created_by  TEXT NOT NULL REFERENCES users(id),
    created_at  INTEGER NOT NULL,
    revoked_at  INTEGER
);

CREATE TABLE IF NOT EXISTS stars (
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, document_id)
);

CREATE TABLE IF NOT EXISTS doc_visits (
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    visited_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, document_id)
);

CREATE TABLE IF NOT EXISTS branches (
    id             TEXT PRIMARY KEY,
    document_id    TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    protected      INTEGER NOT NULL DEFAULT 0,
    head_seq       INTEGER NOT NULL DEFAULT 0,
    base_branch_id TEXT,                 -- branch this one was created from (merge base)
    base_seq       INTEGER,              -- seq on base_branch_id at creation
    created_by     TEXT NOT NULL REFERENCES users(id),
    created_at     INTEGER NOT NULL,
    UNIQUE (document_id, name)
);

-- Append-only op log per branch. seq is dense and starts at 1.
CREATE TABLE IF NOT EXISTS ops (
    branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    seq       INTEGER NOT NULL,
    client    INTEGER NOT NULL,
    user_id   TEXT NOT NULL,
    time_ms   INTEGER NOT NULL,
    op        TEXT NOT NULL,
    inverse   TEXT NOT NULL,
    undo_of   INTEGER,
    kind      TEXT NOT NULL,             -- do | undo | redo
    summary   TEXT NOT NULL,
    PRIMARY KEY (branch_id, seq)
);

-- Full document state of a branch at a seq; seq 0 is the branch's initial state.
CREATE TABLE IF NOT EXISTS snapshots (
    branch_id  TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,
    doc        TEXT NOT NULL,
    hash       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (branch_id, seq)
);

CREATE TABLE IF NOT EXISTS versions (
    id           TEXT PRIMARY KEY,
    document_id  TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    branch_id    TEXT NOT NULL REFERENCES branches(id),
    seq          INTEGER NOT NULL,
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL,
    created_by   TEXT NOT NULL REFERENCES users(id),
    created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS versions_doc ON versions(document_id, created_at);

CREATE TABLE IF NOT EXISTS merges (
    id               TEXT PRIMARY KEY,
    document_id      TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    source_branch_id TEXT NOT NULL,
    target_branch_id TEXT NOT NULL,
    source_seq       INTEGER NOT NULL,   -- source head that was merged
    target_seq       INTEGER NOT NULL,   -- target seq of the merge op
    review_id        TEXT,
    merged_by        TEXT NOT NULL,
    created_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
    id               TEXT PRIMARY KEY,
    document_id      TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    source_branch_id TEXT NOT NULL REFERENCES branches(id),
    target_branch_id TEXT NOT NULL REFERENCES branches(id),
    title            TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL,      -- open | merged | closed
    created_by       TEXT NOT NULL REFERENCES users(id),
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    merged_by        TEXT,
    merged_at        INTEGER,
    merge_seq        INTEGER
);

CREATE TABLE IF NOT EXISTS review_reviewers (
    review_id  TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id),
    state      TEXT NOT NULL,            -- pending | approved | changes_requested
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (review_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_id   TEXT REFERENCES comments(id),
    author_id   TEXT NOT NULL REFERENCES users(id),
    body        TEXT NOT NULL,
    tab_id      TEXT,
    feature_id  TEXT,
    branch_id   TEXT,
    version_id  TEXT,
    review_id   TEXT,
    geometry    TEXT,                    -- opaque JSON
    region      TEXT,                    -- opaque JSON (drawing region)
    resolved    INTEGER NOT NULL DEFAULT 0,
    resolved_by TEXT,
    resolved_at INTEGER,
    assignee_id TEXT,
    due_date    TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS comments_doc ON comments(document_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    actor_id    TEXT,
    document_id TEXT,
    data        TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    read_at     INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at);

CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id      TEXT,
    actor_id    TEXT,
    action      TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id   TEXT,
    ip          TEXT,
    details     TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_org ON audit_log(org_id, created_at);
