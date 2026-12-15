-- Schema version 22: security hardening (tokenized invitations and explicit
-- consent tracking on org memberships).
-- Org-scoped sso_identities migration moved to the cloud server plugin.

-- Random secret token on pending invites so unauthenticated sign-ups cannot
-- hijack pending org invitations without possessing the invite link.
ALTER TABLE invites ADD COLUMN token TEXT;
CREATE INDEX IF NOT EXISTS invites_token ON invites(token);

-- Distinguish consented memberships (org creator, accepted invite, SSO/SCIM)
-- from unilateral additions of existing accounts so rogue orgs cannot hijack
-- BYOK policies or 2FA requirements.
ALTER TABLE org_members ADD COLUMN consented INTEGER NOT NULL DEFAULT 1;
