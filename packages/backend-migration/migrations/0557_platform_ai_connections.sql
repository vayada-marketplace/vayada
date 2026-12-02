-- Migration: 0557_platform_ai_connections
-- Owner: platform / VAY-2513
--
-- vayada's own record of every AI app connected over MCP (plan 3.8, design note §5.5). WorkOS
-- refresh tokens for MCP never expire on their own and ending a person's sessions does not end
-- them, so every MCP call is checked against this row: it must be active, younger than 90 days,
-- used within 30 days, in an account whose owner has not switched AI connections off, and the
-- person must still be an active member there. The account is taken from this row, never from the
-- token (a token's org_id must match it).
--
-- A connection is born from an approval: the person says yes on vayada's connect page (the WorkOS
-- Login URI page, VAY-2512), which records the approval for the account they picked; the AI app's
-- first MCP call within 10 minutes turns it into the connection for that app and WorkOS consent
-- (decision of 2026-12-01, plan row 54). A call with no connection and no open approval is refused.
-- The token names the person by our own user id (`sub`: the external id the connect page hands
-- WorkOS) and names no account, so connections key on user_id and the account comes from the Yes.
--
-- No guest data and no secrets here; WorkOS's consent id is an identifier, never a session.
-- Ordinary tables: the API login gets its DML from the default privileges, no GRANT here.

SET LOCAL lock_timeout = '5s';

CREATE TABLE platform.ai_connections (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    UUID        NOT NULL REFERENCES identity.organizations(id) ON DELETE CASCADE,
  user_id            UUID        NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  workos_user_id     TEXT        NOT NULL CHECK (length(workos_user_id) BETWEEN 1 AND 200),
  -- The AI app's Client ID Metadata Document URL (the token's client_id).
  client_id          TEXT        NOT NULL CHECK (length(client_id) BETWEEN 1 AND 500),
  -- WorkOS's consent id (the token's sid): one per person, app and grant.
  consent_id         TEXT        NOT NULL CHECK (length(consent_id) BETWEEN 1 AND 200),
  status             TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at         TIMESTAMPTZ,
  revoked_by_user_id UUID        REFERENCES identity.users(id) ON DELETE SET NULL,
  revoked_reason     TEXT        CHECK (revoked_reason IN ('self', 'owner', 'offboarded', 'vayada')),
  CONSTRAINT chk_platform_ai_connections_revoked CHECK (
    (status = 'active' AND revoked_at IS NULL AND revoked_reason IS NULL
      AND revoked_by_user_id IS NULL)
    OR (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_reason IS NOT NULL)
  )
);

-- Every MCP call finds its connection by the token's person, app and consent.
CREATE UNIQUE INDEX uq_platform_ai_connections_token
  ON platform.ai_connections (user_id, client_id, consent_id);
-- WorkOS keeps one grant per WorkOS user and app: the clean-up finds a pair's connections.
CREATE INDEX idx_platform_ai_connections_workos_user
  ON platform.ai_connections (workos_user_id, client_id);
-- "Connected AI apps": an account's connections, and a person's own.
CREATE INDEX idx_platform_ai_connections_account
  ON platform.ai_connections (organization_id, status);
CREATE INDEX idx_platform_ai_connections_revoked_by
  ON platform.ai_connections (revoked_by_user_id) WHERE revoked_by_user_id IS NOT NULL;

CREATE TABLE platform.ai_connect_approvals (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID        NOT NULL REFERENCES identity.organizations(id) ON DELETE CASCADE,
  user_id         UUID        NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  workos_user_id  TEXT        NOT NULL CHECK (length(workos_user_id) BETWEEN 1 AND 200),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  consumed_at     TIMESTAMPTZ,
  connection_id   UUID        REFERENCES platform.ai_connections(id) ON DELETE SET NULL,
  CONSTRAINT chk_platform_ai_connect_approvals_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_platform_ai_connect_approvals_consumed CHECK (
    consumed_at IS NOT NULL OR connection_id IS NULL
  )
);

-- A first call looks for the person's open approval.
CREATE INDEX idx_platform_ai_connect_approvals_open
  ON platform.ai_connect_approvals (user_id, created_at) WHERE consumed_at IS NULL;
CREATE INDEX idx_platform_ai_connect_approvals_account
  ON platform.ai_connect_approvals (organization_id);
CREATE INDEX idx_platform_ai_connect_approvals_user ON platform.ai_connect_approvals (user_id);
CREATE INDEX idx_platform_ai_connect_approvals_connection
  ON platform.ai_connect_approvals (connection_id) WHERE connection_id IS NOT NULL;

-- The owner's switch "AI connections: on (default) / off" (D3). No row means on.
CREATE TABLE platform.ai_account_settings (
  organization_id     UUID        PRIMARY KEY
                        REFERENCES identity.organizations(id) ON DELETE CASCADE,
  connections_enabled BOOLEAN     NOT NULL DEFAULT true,
  updated_by_user_id  UUID        REFERENCES identity.users(id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_platform_ai_account_settings_updated_by
  ON platform.ai_account_settings (updated_by_user_id) WHERE updated_by_user_id IS NOT NULL;
