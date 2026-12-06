-- Migration: 0568_platform_ai_guest_data_opt_ins
-- Owner: platform / VAY-2529
--
-- What AI apps may also see, besides bookings, rooms, prices and the calendar (decision 257,
-- 2026-12-05): the account owner turns on four kinds of guest data, one by one, for every AI app
-- in the account. All start off (no row, or a NULL, means off). A kind that is on keeps who
-- turned it on and when ("Turned on by you on 5 Dec"); turning it off clears both.
--   finance          amounts due, payments, revenue and totals (also needs the person's finance
--                    right in vayada)
--   guest_names      names on bookings
--   guest_text       messages, reviews and special requests from guests
--   contact_details  guest email addresses and phone numbers
-- Guest-written text and contact details are never on together: a guest's message could ask an
-- AI app to send guest contacts out. The API refuses it; the CHECK makes sure.
--
-- Columns on the owner's AI settings row (0557), so the per-call connection check reads them in
-- the same row it already joins. Ordinary columns: the API login's DML on the table covers them.

SET LOCAL lock_timeout = '5s';

ALTER TABLE platform.ai_account_settings
  ADD COLUMN finance_on_at          TIMESTAMPTZ,
  ADD COLUMN finance_on_by          UUID REFERENCES identity.users(id) ON DELETE SET NULL,
  ADD COLUMN guest_names_on_at      TIMESTAMPTZ,
  ADD COLUMN guest_names_on_by      UUID REFERENCES identity.users(id) ON DELETE SET NULL,
  ADD COLUMN guest_text_on_at       TIMESTAMPTZ,
  ADD COLUMN guest_text_on_by       UUID REFERENCES identity.users(id) ON DELETE SET NULL,
  ADD COLUMN contact_details_on_at  TIMESTAMPTZ,
  ADD COLUMN contact_details_on_by  UUID REFERENCES identity.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT ai_account_settings_guest_text_or_contacts
    CHECK (guest_text_on_at IS NULL OR contact_details_on_at IS NULL),
  -- Who turned a kind on is kept only while it is on.
  ADD CONSTRAINT ai_account_settings_on_by_needs_on_at
    CHECK ((finance_on_by IS NULL OR finance_on_at IS NOT NULL)
       AND (guest_names_on_by IS NULL OR guest_names_on_at IS NOT NULL)
       AND (guest_text_on_by IS NULL OR guest_text_on_at IS NOT NULL)
       AND (contact_details_on_by IS NULL OR contact_details_on_at IS NOT NULL));

COMMENT ON COLUMN platform.ai_account_settings.guest_text_on_at IS
  'VAY-2529: AI apps see guest-written text since then; never together with contact details.';
COMMENT ON COLUMN platform.ai_account_settings.contact_details_on_at IS
  'VAY-2529: AI apps see guest emails and phone numbers since then; never with guest text.';
