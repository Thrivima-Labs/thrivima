-- The Assistant's saved chats (api/ai_chats.rs): each person's own, per
-- document item (`chat_key`: the tab's conversation key), so a chat can be
-- reopened and continued from any browser. Nobody else reads them.
CREATE TABLE IF NOT EXISTS ai_chats (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chat_key    TEXT NOT NULL,
    title       TEXT NOT NULL,
    entries     TEXT NOT NULL,   -- JSON array of the web app's ChatEntry
    count       INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_chats_by_item ON ai_chats(user_id, document_id, chat_key, updated_at);
