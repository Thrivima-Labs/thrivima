-- "Where used": which tabs of which documents read another document
-- (linked assembly instances and subassemblies, Derived features). One row
-- set per branch head, rewritten when the head's links change
-- (store/links.rs); the source side is indexed for GET /documents/{id}/used-by.
CREATE TABLE IF NOT EXISTS document_links (
    consumer_document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    consumer_branch   TEXT NOT NULL,
    consumer_tab      TEXT NOT NULL,
    consumer_tab_name TEXT NOT NULL DEFAULT '',
    source_document   TEXT NOT NULL,
    source_tab        TEXT NOT NULL DEFAULT '',
    kind              TEXT NOT NULL,             -- instance | subassembly | derived
    version           TEXT NOT NULL DEFAULT '',  -- version id, branch:<name>, or '' (main branch)
    PRIMARY KEY (consumer_branch, consumer_tab, source_document, source_tab, kind, version)
);
CREATE INDEX IF NOT EXISTS document_links_source ON document_links(source_document);
CREATE INDEX IF NOT EXISTS document_links_consumer ON document_links(consumer_document);

-- Branches that existed before the index: their links are computed once,
-- in the background after startup, and removed from here as they are done.
CREATE TABLE IF NOT EXISTS document_links_backfill (
    branch_id TEXT PRIMARY KEY
);
INSERT OR IGNORE INTO document_links_backfill (branch_id)
    SELECT id FROM branches WHERE deleted_at IS NULL;
