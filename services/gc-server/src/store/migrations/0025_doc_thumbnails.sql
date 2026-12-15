-- Persistent document thumbnails (uploaded from the user's viewport or
-- auto-rendered server-side from the most recently edited Component tab).
CREATE TABLE IF NOT EXISTS doc_thumbnails (
    document_id  TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    branch_id    TEXT NOT NULL DEFAULT '',
    tab_id       TEXT NOT NULL DEFAULT '',
    seq          INTEGER NOT NULL DEFAULT 0,
    source       TEXT NOT NULL DEFAULT 'client', -- client | auto | empty
    content_type TEXT NOT NULL DEFAULT 'image/webp',
    data         BLOB,                           -- NULL when source = 'empty'
    updated_at   INTEGER NOT NULL
);
