-- Migration: 0572_booking_concierge_offers
-- Owner: booking / VAY-2543
--
-- Concierge's personal offers. Concierge sends a guest a link to an offer page: up to 3 rooms for
-- their dates, with the price Concierge showed, and an optional perk until a deadline. The page
-- checks availability and prices again when it opens (the live stay search), so a price stored
-- here is only what the guest was shown. Only a hash of the link's secret is stored.
--
-- No guest names: the page reads the guest's first name from the conversation. The stay and party
-- go with the guest's details: a deletion request and the 12-month anonymising
-- (concierge/guestDeletion.ts, jobs/conciergeRetention.ts) delete the conversation's offers, and
-- the job deletes any offer 12 months after it was made. No price quote is stored either
-- (VAY-2538): the checkout makes its own.
--
-- One offer per conversation is current; a newer one replaces it. An offer lasts 7 days.
-- New product table: the API login gets its DML from the default privileges (no GRANT here).

SET LOCAL lock_timeout = '5s';

CREATE TABLE booking.concierge_offers (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID        NOT NULL
                    REFERENCES booking.concierge_conversations(id) ON DELETE CASCADE,
  token_hash      TEXT        NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  check_in        DATE        NOT NULL,
  check_out       DATE        NOT NULL,
  adults          SMALLINT    NOT NULL CHECK (adults BETWEEN 1 AND 30),
  child_ages      SMALLINT[]  NOT NULL DEFAULT '{}'
                    CHECK (cardinality(child_ages) <= 10 AND 0 <= ALL (child_ages)
                           AND 17 >= ALL (child_ages)),
  -- [{ "roomTypeId", "publicOfferKey", "name", "totalMinor" }]: the rooms and totals shown, in order.
  rooms           JSONB       NOT NULL
                    CHECK (jsonb_typeof(rooms) = 'array' AND jsonb_array_length(rooms) BETWEEN 1 AND 3),
  currency        TEXT        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  perk            TEXT        CHECK (length(perk) BETWEEN 1 AND 120),
  perk_until      TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ NOT NULL,
  -- The first time the page was opened (the page reports it after it loads).
  opened_at       TIMESTAMPTZ,
  replaced_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_booking_concierge_offers_stay CHECK (check_out > check_in),
  CONSTRAINT chk_booking_concierge_offers_perk CHECK ((perk IS NULL) = (perk_until IS NULL)),
  CONSTRAINT chk_booking_concierge_offers_expiry CHECK (expires_at > created_at)
);

-- One current offer per conversation.
CREATE UNIQUE INDEX uq_booking_concierge_offers_current
  ON booking.concierge_offers (conversation_id) WHERE replaced_at IS NULL;

COMMENT ON TABLE booking.concierge_offers IS
  'VAY-2543: Concierge''s personal offers (link hash, stay, up to 3 rooms with the totals shown, perk). No guest names and no stored quote; deleted with the guest''s details.';
