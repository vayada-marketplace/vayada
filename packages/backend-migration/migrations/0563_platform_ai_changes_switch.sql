-- Migration: 0563_platform_ai_changes_switch
-- Owner: platform / VAY-2528
--
-- vayada staff's switch for AI changes (decision 245, 2026-12-04): on top of the AI-apps and the
-- in-app switches, an AI may ask for a change (Ask first) only where this switch is on too, for
-- every account, or only for the accounts listed for it. So AI apps can read for every hotel
-- while changes stay open for our test accounts. Same rules as the other switches (0559): no
-- row counts as off, an account can be switched off or listed, never on against the switch for
-- every account. AI_CHANGES_ENABLED stays a hard off on top.

SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.ai_switches
  DROP CONSTRAINT ai_switches_surface_check,
  ADD CONSTRAINT ai_switches_surface_check
    CHECK (surface IN ('all', 'mcp', 'in_app', 'changes'));

INSERT INTO platform.ai_switches (surface, organization_id, state, reason) VALUES
  ('changes', NULL, 'off', 'VAY-2528: AI changes stay off until staff open them');
