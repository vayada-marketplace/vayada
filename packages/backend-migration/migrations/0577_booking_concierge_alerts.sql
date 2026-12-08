-- Migration: 0577_booking_concierge_alerts
-- Owner: booking / VAY-2552
--
-- Concierge tells the hotel when a chat is handed to its team, when Instagram stops giving
-- Concierge access, and before Meta's 90-day data access ends.
--
-- - concierge_connections.token_checked_at: when Concierge last asked Meta whether the
--   connection's token still works (once a day, concierge/tokenChecks.ts).
-- - concierge_connections.data_access_expires_at: when Meta's data access for the person who
--   connected ends (90 days after their last Facebook login through Concierge), from that check.
-- - concierge_connections.lost_emailed_at / reconnect_emailed_at: the hotel was emailed that the
--   connection was lost / that it should reconnect before data access ends. Connecting again
--   clears all four.
-- - concierge_conversations.handed_over_at: when Concierge last handed the chat to the team.
-- - concierge_conversations.handover_emailed_at: the hotel was emailed about that handover; a new
--   handover clears it.
--
-- Times only: no guest data, no foreign keys, no grants (the tables' own privileges cover them).

SET LOCAL lock_timeout = '5s';

-- The connections' table first, then the chats' that reference it.
ALTER TABLE booking.concierge_connections
  ADD COLUMN token_checked_at TIMESTAMPTZ,
  ADD COLUMN data_access_expires_at TIMESTAMPTZ,
  ADD COLUMN lost_emailed_at TIMESTAMPTZ,
  ADD COLUMN reconnect_emailed_at TIMESTAMPTZ;
ALTER TABLE booking.concierge_conversations
  ADD COLUMN handed_over_at TIMESTAMPTZ,
  ADD COLUMN handover_emailed_at TIMESTAMPTZ;

COMMENT ON COLUMN booking.concierge_connections.token_checked_at IS
  'VAY-2552: when Concierge last asked Meta (debug_token) whether the token still works.';
COMMENT ON COLUMN booking.concierge_connections.data_access_expires_at IS
  'VAY-2552: when Meta''s data access for the person who connected ends, as Meta last said.';
COMMENT ON COLUMN booking.concierge_connections.lost_emailed_at IS
  'VAY-2552: the hotel was emailed that this connection was lost.';
COMMENT ON COLUMN booking.concierge_connections.reconnect_emailed_at IS
  'VAY-2552: the hotel was emailed to reconnect before data access ends.';
COMMENT ON COLUMN booking.concierge_conversations.handed_over_at IS
  'VAY-2552: when Concierge last handed this chat to the hotel''s team.';
COMMENT ON COLUMN booking.concierge_conversations.handover_emailed_at IS
  'VAY-2552: the hotel was emailed about the handover at handed_over_at.';
