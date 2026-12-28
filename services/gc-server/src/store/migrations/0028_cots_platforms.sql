-- Per-user configurable off-the-shelf (COTS) component & vendor platforms.
CREATE TABLE IF NOT EXISTS cots_platforms (
    id                 TEXT PRIMARY KEY,
    user_id            TEXT NOT NULL,
    slug               TEXT NOT NULL,
    name               TEXT NOT NULL,
    base_url           TEXT NOT NULL,
    adapter            TEXT NOT NULL DEFAULT 'auto',
    currency           TEXT NOT NULL DEFAULT 'INR',
    region             TEXT NOT NULL DEFAULT 'IN',
    enabled            INTEGER NOT NULL DEFAULT 1,
    builtin            INTEGER NOT NULL DEFAULT 0,
    last_test_ok       INTEGER,
    last_test_adapter  TEXT,
    last_test_message  TEXT,
    last_tested_at     INTEGER,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL,
    UNIQUE(user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_cots_platforms_user ON cots_platforms(user_id, builtin DESC, name ASC);
