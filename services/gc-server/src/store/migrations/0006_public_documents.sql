-- Schema version 6: documents published for anyone to view (read-only, the
-- main branch's head), e.g. a showcase the sign-in tour opens for guests.
CREATE TABLE IF NOT EXISTS public_documents (
    doc_id       TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    published_by TEXT NOT NULL,
    published_at INTEGER NOT NULL
);
