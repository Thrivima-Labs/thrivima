-- A view-only link stays copyable from the Share dialog, like a document link:
-- the token is kept beside its hash. Links made before this have no token
-- (NULL) and can only be revoked.
ALTER TABLE share_links ADD COLUMN token TEXT;
