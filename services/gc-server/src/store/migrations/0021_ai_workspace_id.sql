-- Schema version 21: optional Anthropic workspace ID (`anthropic-workspace-id`
-- header) stored alongside account-saved BYOK keys, for API keys that are not
-- scoped to a single workspace.
ALTER TABLE ai_provider_keys ADD COLUMN workspace_id TEXT;
