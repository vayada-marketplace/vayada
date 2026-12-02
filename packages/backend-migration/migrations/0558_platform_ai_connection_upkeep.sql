-- Migration: 0558_platform_ai_connection_upkeep
-- Owner: platform / VAY-2513
--
-- Two marks for the API's one-minute AI-connection upkeep job (0557's tables):
-- - owner_notified_at: the account owners got the "New AI app connected" email for the connection
--   this approval made (a revived grant consumes a new approval, so it gets a new email);
-- - workos_revoked_at: the person's grant for this AI app was also deleted at WorkOS, done once
--   they have no live connection left for that app (WorkOS revokes per person and app, across
--   all their accounts).
-- New columns on ordinary tables: the API login already has DML on them, no GRANT here.

SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.ai_connect_approvals ADD COLUMN owner_notified_at TIMESTAMPTZ;
ALTER TABLE platform.ai_connections ADD COLUMN workos_revoked_at TIMESTAMPTZ;

-- The owner email step: consumed approvals whose owners were not told yet.
CREATE INDEX idx_platform_ai_connect_approvals_owner_email
  ON platform.ai_connect_approvals (consumed_at)
  WHERE consumed_at IS NOT NULL AND owner_notified_at IS NULL;

-- The WorkOS clean-up step: revoked connections not yet cleared at WorkOS.
CREATE INDEX idx_platform_ai_connections_workos_pending
  ON platform.ai_connections (workos_user_id, client_id)
  WHERE status = 'revoked' AND workos_revoked_at IS NULL;
