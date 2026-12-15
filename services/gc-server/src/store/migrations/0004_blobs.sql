-- Schema version 4: uploaded files (CAD imports).
--
-- Bytes are stored once per content hash (blake3); each document lists the
-- blobs it owns with the name it was uploaded under. Blobs never change, so
-- branches, versions and merges only carry the hash inside feature
-- parameters. A duplicated document gets its own rows for the same bytes; a
-- purged document drops its rows and bytes no document lists any more.
CREATE TABLE IF NOT EXISTS blob_data (
    hash TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    data BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS document_blobs (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    hash        TEXT NOT NULL REFERENCES blob_data(hash),
    name        TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    created_by  TEXT REFERENCES users(id),
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (document_id, hash)
);
CREATE INDEX IF NOT EXISTS document_blobs_hash ON document_blobs(hash);
