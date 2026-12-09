-- Migration: 0578_booking_concierge_reminders
-- Owner: booking / VAY-2550
--
-- When a guest gets a Concierge offer and goes quiet, Concierge reminds them in the chat: 3 and 20
-- hours after the guest's last message, inside Instagram's 24 hours (concierge/reminders.ts).
-- Reminder 2 sends the offer card again, with a second link to the same offer: only a link's hash
-- is stored, so the first link can't be sent again.
--
-- - concierge_offers.reminder_1_at / reminder_2_at: when Concierge handled the offer's reminder,
--   sent or not. Each reminder goes out at most once.
-- - concierge_offers.reminder_token_hash: the hash of the second link's secret. Either link opens
--   and books the offer.
-- - An index on concierge_offers.created_at: the reminders' sweep reads the offers of the last 23
--   hours every minute.
--
-- Times and a hash only, no guest data: the offer's own deletion (deletion request, 12 months)
-- removes them with the row. No grants (the table's own privileges cover them).

SET LOCAL lock_timeout = '5s';

ALTER TABLE booking.concierge_offers
  ADD COLUMN reminder_1_at       TIMESTAMPTZ,
  ADD COLUMN reminder_2_at       TIMESTAMPTZ,
  ADD COLUMN reminder_token_hash TEXT
    CONSTRAINT uq_booking_concierge_offers_reminder_token_hash UNIQUE
    CONSTRAINT chk_booking_concierge_offers_reminder_token_hash
      CHECK (reminder_token_hash ~ '^[a-f0-9]{64}$');

CREATE INDEX idx_booking_concierge_offers_created_at
  ON booking.concierge_offers (created_at);

COMMENT ON COLUMN booking.concierge_offers.reminder_1_at IS
  'VAY-2550: when Concierge handled the offer''s first reminder (3 h after the guest''s last message), sent or not.';
COMMENT ON COLUMN booking.concierge_offers.reminder_2_at IS
  'VAY-2550: when Concierge handled the offer''s second reminder (20 h after the guest''s last message), sent or not.';
COMMENT ON COLUMN booking.concierge_offers.reminder_token_hash IS
  'VAY-2550: hash of the second link to this offer, sent with reminder 2. Either link opens and books the offer.';
