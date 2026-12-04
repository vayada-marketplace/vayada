-- Migration: 0565_booking_concierge
-- Owner: domain-booking / VAY-2537 (Concierge, P-VAY-34)
--
-- Concierge answers booking requests in a hotel's Instagram messages. These tables hold its own
-- state; the messages themselves live in the PMS Inbox (decision 243), so no message text is kept
-- here. Every row belongs to one property; the account is the property's owner, read when needed
-- (as for booking.guest_profiles), because identity foreign keys are pinned (0500).
--
-- - concierge_connections: the hotel's connected channel account (Instagram first). The access
--   token is encrypted with KMS by next-api, bound to the property, the connection and its token
--   revision; ending a connection removes the token. One row per property and channel account, so
--   reconnecting the same account reuses it, and an account is active for at most one hotel.
-- - concierge_settings: the live switch, setup progress and the hotel's choices (one JSON object
--   validated by next-api, so a new choice needs no migration). No row: not set up.
-- - concierge_message_ids: the message ids seen on a connection and who sent each one, so a webhook
--   Meta delivers twice is answered once, and the echo of Concierge's own message is not taken for
--   a team reply. Ids only, no text; the retention job removes them after 90 days.
-- - concierge_conversations: one per guest and connected account, with Concierge's status, how
--   many questions it asked, the request it understood (dates and guests, no message text) and
--   until when the hotel's team has taken over. The guest's name and username are cleared when the
--   conversation is made anonymous.
--
-- The PMS Inbox learns Instagram (shared channel model, coordinator 2026-12-04): threads from Meta
-- (`source = 'meta'`, `delivery_channel = 'instagram'`), Concierge's own replies as their own sender
-- (`sender_type = 'concierge'`, shown as "Concierge", not as a team reply), and per thread the time
-- until which the channel still accepts a reply (Instagram: 24 hours after the guest's last
-- message; null = no limit known). Each CHECK is only widened: every existing row still passes.
--
-- New product tables: the API login gets its DML from the default privileges (no GRANT here).

SET LOCAL lock_timeout = '5s';

CREATE TABLE booking.concierge_connections (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id          UUID        NOT NULL REFERENCES hotel_catalog.properties(id) ON DELETE CASCADE,
  channel              TEXT        NOT NULL CHECK (channel IN ('instagram')),
  external_account_id  TEXT        NOT NULL CHECK (external_account_id ~ '^[0-9]{1,32}$'),
  -- The Facebook Page that carries the Instagram account (Meta's Facebook-login path).
  external_page_id     TEXT        CHECK (external_page_id ~ '^[0-9]{1,32}$'),
  -- Meta's app-scoped id of the person who connected it: Meta's "app removed" callback names only
  -- this id, so it finds the connections to end.
  external_user_id     TEXT        CHECK (external_user_id ~ '^[0-9]{1,32}$'),
  username             TEXT        CHECK (length(username) BETWEEN 1 AND 64),
  display_name         TEXT        CHECK (length(display_name) BETWEEN 1 AND 200),
  status               TEXT        NOT NULL CHECK (status IN ('active', 'disconnected', 'revoked')),
  status_reason        TEXT        CHECK (status_reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  token_ciphertext     BYTEA       CHECK (octet_length(token_ciphertext) BETWEEN 29 AND 6144),
  token_key_arn        TEXT,
  token_revision       INTEGER     NOT NULL DEFAULT 1 CHECK (token_revision > 0),
  connected_by_user_id UUID,
  connected_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at             TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, property_id),
  UNIQUE (property_id, channel, external_account_id),
  CONSTRAINT chk_booking_concierge_connections_token CHECK (
    (status = 'active') = (token_ciphertext IS NOT NULL)
    AND (token_ciphertext IS NULL) = (token_key_arn IS NULL)
  ),
  CONSTRAINT chk_booking_concierge_connections_ended CHECK (
    (status = 'active') = (ended_at IS NULL) AND (status = 'active' OR status_reason IS NOT NULL)
  )
);

-- A hotel has at most one active account per channel, and an account answers for one hotel.
CREATE UNIQUE INDEX uq_booking_concierge_connections_property_active
  ON booking.concierge_connections (property_id, channel) WHERE status = 'active';
CREATE UNIQUE INDEX uq_booking_concierge_connections_account_active
  ON booking.concierge_connections (channel, external_account_id) WHERE status = 'active';
CREATE INDEX idx_booking_concierge_connections_external_user
  ON booking.concierge_connections (channel, external_user_id) WHERE status = 'active';

CREATE TABLE booking.concierge_settings (
  property_id        UUID        PRIMARY KEY REFERENCES hotel_catalog.properties(id) ON DELETE CASCADE,
  -- The hotel's on/off switch. Concierge answers only while this is on and the connection is active.
  live               BOOLEAN     NOT NULL DEFAULT false,
  -- Set once, when setup finishes ("Go live"); null while setup is unfinished.
  went_live_at       TIMESTAMPTZ,
  setup_step         SMALLINT    NOT NULL DEFAULT 1 CHECK (setup_step BETWEEN 1 AND 6),
  settings           JSONB       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  updated_by_user_id UUID,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_booking_concierge_settings_live CHECK (NOT live OR went_live_at IS NOT NULL)
);

CREATE TABLE booking.concierge_conversations (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id           UUID        NOT NULL,
  connection_id         UUID        NOT NULL,
  guest_external_id     TEXT        NOT NULL CHECK (length(guest_external_id) BETWEEN 1 AND 128),
  guest_username        TEXT        CHECK (length(guest_username) BETWEEN 1 AND 64),
  guest_display_name    TEXT        CHECK (length(guest_display_name) BETWEEN 1 AND 200),
  -- The PMS Inbox thread that holds this conversation's messages, once it has one.
  inbox_thread_id       UUID,
  status                TEXT        NOT NULL DEFAULT 'new' CHECK (status IN (
                          'new', 'asking', 'offer_sent', 'offer_opened', 'booked', 'handed_over',
                          'expired'
                        )),
  status_reason         TEXT        CHECK (status_reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  questions_asked       SMALLINT    NOT NULL DEFAULT 0 CHECK (questions_asked BETWEEN 0 AND 3),
  request               JSONB       CHECK (jsonb_typeof(request) = 'object'),
  last_guest_message_at TIMESTAMPTZ,
  team_active_until     TIMESTAMPTZ,
  anonymised_at         TIMESTAMPTZ,
  version               INTEGER     NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (connection_id, guest_external_id),
  FOREIGN KEY (connection_id, property_id)
    REFERENCES booking.concierge_connections(id, property_id) ON DELETE CASCADE,
  FOREIGN KEY (inbox_thread_id, property_id)
    REFERENCES pms.message_threads(id, property_id) ON DELETE SET NULL (inbox_thread_id),
  CONSTRAINT chk_booking_concierge_conversations_anonymised CHECK (
    anonymised_at IS NULL OR (guest_username IS NULL AND guest_display_name IS NULL)
  )
);

-- The Concierge page lists a hotel's conversations, newest activity first.
CREATE INDEX idx_booking_concierge_conversations_property_activity
  ON booking.concierge_conversations (property_id, updated_at DESC);
CREATE INDEX idx_booking_concierge_conversations_inbox_thread
  ON booking.concierge_conversations (inbox_thread_id) WHERE inbox_thread_id IS NOT NULL;

CREATE TABLE booking.concierge_message_ids (
  connection_id UUID        NOT NULL REFERENCES booking.concierge_connections(id) ON DELETE CASCADE,
  message_id    TEXT        NOT NULL CHECK (length(message_id) BETWEEN 1 AND 256),
  sent_by       TEXT        NOT NULL CHECK (sent_by IN ('guest', 'team', 'concierge')),
  seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id, message_id)
);

CREATE INDEX idx_booking_concierge_message_ids_seen_at
  ON booking.concierge_message_ids (seen_at);

ALTER TABLE pms.message_threads
  DROP CONSTRAINT message_threads_source_check,
  ADD CONSTRAINT message_threads_source_check
    CHECK (source IN ('channex', 'manual', 'migration', 'meta')),
  DROP CONSTRAINT chk_pms_message_threads_delivery_channel,
  ADD CONSTRAINT chk_pms_message_threads_delivery_channel
    CHECK (delivery_channel IN ('ota', 'email', 'instagram')),
  ADD COLUMN reply_window_ends_at TIMESTAMPTZ;

ALTER TABLE pms.messages
  DROP CONSTRAINT messages_sender_type_check,
  ADD CONSTRAINT messages_sender_type_check
    CHECK (sender_type IN ('guest', 'property_user', 'channel', 'system', 'concierge')),
  DROP CONSTRAINT messages_delivery_channel_check,
  ADD CONSTRAINT messages_delivery_channel_check
    CHECK (delivery_channel IS NULL OR delivery_channel IN ('ota', 'email', 'instagram'));

COMMENT ON COLUMN pms.message_threads.reply_window_ends_at IS
  'VAY-2537: until when the channel still accepts a reply in this thread (Instagram: 24 h after the guest''s last message); null when no limit is known.';

COMMENT ON TABLE booking.concierge_connections IS
  'VAY-2537: a hotel''s connected Concierge channel account (Instagram). The token is KMS-encrypted by next-api; ended connections keep no token.';
COMMENT ON TABLE booking.concierge_settings IS
  'VAY-2537: Concierge live switch, setup progress and the hotel''s choices. No row: not set up.';
COMMENT ON TABLE booking.concierge_conversations IS
  'VAY-2537: Concierge state per guest and connected account. Messages live in the PMS Inbox (decision 243), not here.';
COMMENT ON TABLE booking.concierge_message_ids IS
  'VAY-2537: message ids seen per Concierge connection and who sent them (duplicates, own echoes). No text; kept 90 days.';
