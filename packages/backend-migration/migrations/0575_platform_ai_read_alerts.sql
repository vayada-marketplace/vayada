-- Migration: 0575_platform_ai_read_alerts
-- Owner: platform / VAY-2634
--
-- Alerts on AI apps reading unusually much guest data (coordinator, 12-08). Each AI call's log row
-- now names the guest data kinds it returned (finance, guest names, guest-written text, contact
-- details): kinds only, never the values. The one-minute AI connection upkeep raises an alert when
-- one AI app connection makes over 100 guest data reads in 10 minutes, one person over 200 across
-- their AI apps in the account, or one connection reads guest data at 5 or more properties within
-- an hour. Once per connection (or person) and window, however many API tasks run the upkeep; it
-- logs a WARN line and emails the account's owners (emailed_at).
--
-- Ids, counts and kinds only: no names, no guest data. The upkeep deletes rows after a year; they
-- go with the account, the person or the connection. An ordinary table: the API login gets its DML
-- from the default privileges, no GRANT here.

SET LOCAL lock_timeout = '5s';

CREATE TABLE platform.ai_read_alerts (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID        NOT NULL REFERENCES identity.organizations(id) ON DELETE CASCADE,
  -- The person whose AI app read.
  user_id          UUID        NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  -- The connection; none for a person's reads across all their AI apps.
  connection_id    UUID        REFERENCES platform.ai_connections(id) ON DELETE CASCADE,
  kind             TEXT        NOT NULL CHECK (kind IN ('burst', 'person_burst', 'spread')),
  -- The start of the fixed window (10 minutes for a burst, an hour for a spread).
  window_start     TIMESTAMPTZ NOT NULL,
  reads            INTEGER     NOT NULL CHECK (reads >= 0),
  properties       INTEGER     NOT NULL CHECK (properties >= 0),
  guest_data_kinds TEXT[]      NOT NULL DEFAULT '{}' CHECK (
    guest_data_kinds <@ ARRAY['finance', 'guest_names', 'guest_text', 'contact_details']::TEXT[]
  ),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  emailed_at       TIMESTAMPTZ,
  CONSTRAINT chk_platform_ai_read_alerts_connection
    CHECK ((kind = 'person_burst') = (connection_id IS NULL))
);

-- Once per connection (or person) and window.
CREATE UNIQUE INDEX uq_platform_ai_read_alerts_connection
  ON platform.ai_read_alerts (kind, connection_id, window_start)
  WHERE connection_id IS NOT NULL;
CREATE UNIQUE INDEX uq_platform_ai_read_alerts_person
  ON platform.ai_read_alerts (kind, organization_id, user_id, window_start)
  WHERE connection_id IS NULL;
-- The emails still to send, retention, and the person's or connection's own rows.
CREATE INDEX idx_platform_ai_read_alerts_unsent
  ON platform.ai_read_alerts (created_at) WHERE emailed_at IS NULL;
CREATE INDEX idx_platform_ai_read_alerts_created ON platform.ai_read_alerts (created_at);
CREATE INDEX idx_platform_ai_read_alerts_user ON platform.ai_read_alerts (user_id);
CREATE INDEX idx_platform_ai_read_alerts_connection ON platform.ai_read_alerts (connection_id);

COMMENT ON TABLE platform.ai_read_alerts IS
  'VAY-2634: an AI app read unusually much guest data; once per connection or person and window.';

-- Last, so the log table is locked only for the column (a short check of its rows).
ALTER TABLE platform.ai_tool_calls
  ADD COLUMN guest_data_kinds TEXT[] NOT NULL DEFAULT '{}'
    CONSTRAINT chk_platform_ai_tool_calls_guest_data_kinds CHECK (
      guest_data_kinds <@ ARRAY['finance', 'guest_names', 'guest_text', 'contact_details']::TEXT[]
    );

COMMENT ON COLUMN platform.ai_tool_calls.guest_data_kinds IS
  'VAY-2634: the guest data kinds the call returned (kinds only, never values); empty when none.';
