-- VAY-2657 (self-serve part 3, screen 3): why and when a hotel's channel last went back to "not connected".
-- A connect that Channex refuses, an Airbnb sign-in that ran out and a removed connection all delete the
-- channel's row, and with it the time the screens order their answers by and the reason the owner needs. One
-- row per hotel and channel keeps both; the next one replaces it.
--
-- Only the API runtime login uses this table (the migration owner's default privileges, as 0584). No worker
-- grant, policy or trigger, so no worker digest moves.
SET LOCAL lock_timeout = '5s';

CREATE TABLE pms.channex_self_serve_channel_ends (
  property_id UUID NOT NULL REFERENCES pms.channex_self_serve_setups(property_id),
  ota TEXT NOT NULL CHECK (ota IN ('booking_com', 'airbnb')),
  reason TEXT NOT NULL CHECK (reason ~ '^[a-z][a-z_]{0,63}$'),
  ended_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (property_id, ota)
);
