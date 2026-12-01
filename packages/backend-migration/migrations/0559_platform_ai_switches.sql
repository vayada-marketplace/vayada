-- Migration: 0559_platform_ai_switches
-- Owner: platform / VAY-2510
--
-- vayada staff's switches for AI (decision 206, 2026-12-01): all AI, AI apps over MCP, the in-app
-- assistant, and the same per hotel account. Staff flip them on the vayada-admin AI page; every
-- API task reads the whole table at most every 10 seconds, so a flip reaches every call within
-- that, with no deploy. The env flags stay a hard off on top (AI_ASSISTANT_ENABLED, MCP config).
--
-- One row per surface for every account (organization_id NULL): on, off, or 'listed' (only the
-- accounts listed for that surface, the test-accounts gate of VAY-2515). One row per surface and
-- account: off (that account's AI is off there) or listed (on the list). A surface with no row
-- counts as off, so nothing turns on by accident. The owner's own switch for AI connections is a
-- separate setting (platform.ai_account_settings, VAY-2513): staff can turn an account off, never
-- on against its owner.
--
-- New product table: the API login gets its DML from the default privileges (no GRANT here).

SET LOCAL lock_timeout = '5s';

CREATE TABLE platform.ai_switches (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  surface            TEXT        NOT NULL CHECK (surface IN ('all', 'mcp', 'in_app')),
  organization_id    UUID        REFERENCES identity.organizations(id) ON DELETE CASCADE,
  state              TEXT        NOT NULL,
  -- Why staff set it; shown on the staff page and kept in the audit row of each change.
  reason             TEXT        NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  updated_by_user_id UUID        REFERENCES identity.users(id) ON DELETE SET NULL,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_platform_ai_switches_state CHECK (
    (organization_id IS NULL AND state IN ('on', 'off', 'listed'))
    OR (organization_id IS NOT NULL AND state IN ('off', 'listed'))
  )
);

CREATE UNIQUE INDEX uq_platform_ai_switches_surface
  ON platform.ai_switches (surface) WHERE organization_id IS NULL;
CREATE UNIQUE INDEX uq_platform_ai_switches_account
  ON platform.ai_switches (organization_id, surface) WHERE organization_id IS NOT NULL;
CREATE INDEX idx_platform_ai_switches_updated_by
  ON platform.ai_switches (updated_by_user_id) WHERE updated_by_user_id IS NOT NULL;

-- Where things stand today: the in-app assistant follows its env flag; AI apps over MCP stay off
-- until staff open the test week (VAY-2515).
INSERT INTO platform.ai_switches (surface, organization_id, state, reason) VALUES
  ('all', NULL, 'on', 'VAY-2510: starting state'),
  ('in_app', NULL, 'on', 'VAY-2510: starting state; the assistant still needs AI_ASSISTANT_ENABLED'),
  ('mcp', NULL, 'off', 'VAY-2510: AI apps stay off until the test week (VAY-2515)');
