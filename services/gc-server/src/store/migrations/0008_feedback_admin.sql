-- Schema version 8: index documents by creator.
-- Platform admin console, feedback tables, and users.disabled_at moved to the cloud server plugin.
CREATE INDEX IF NOT EXISTS documents_created_by ON documents(created_by);
