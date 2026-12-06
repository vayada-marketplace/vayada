-- Migration: 0569_booking_concierge_caps
-- Owner: booking / VAY-2546
--
-- Concierge's hard limits (decision 256): at most 3 offers per conversation, 20 replies per guest
-- per day and 500 replies per hotel per day. Over any limit Concierge sends nothing more and hands
-- the chat to the team. Concierge counts each reply when it claims the turn, on the conversation
-- itself: the day (UTC) of its last reply, how many replies it sent that day, and its offers so far.
-- A hotel's count for the day is the sum over its conversations. No message text.

SET LOCAL lock_timeout = '5s';

ALTER TABLE booking.concierge_conversations
  ADD COLUMN replies_day    DATE,
  ADD COLUMN replies_on_day INTEGER NOT NULL DEFAULT 0 CHECK (replies_on_day >= 0),
  ADD COLUMN offers_sent    INTEGER NOT NULL DEFAULT 0 CHECK (offers_sent >= 0);

-- A hotel's replies today: the sum over its conversations that replied today.
CREATE INDEX idx_booking_concierge_conversations_property_replies_day
  ON booking.concierge_conversations (property_id, replies_day) INCLUDE (replies_on_day)
  WHERE replies_day IS NOT NULL;
