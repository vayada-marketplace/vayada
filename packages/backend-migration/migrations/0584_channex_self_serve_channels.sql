-- VAY-2657/2658 (self-serve parts 3 and 4, screens 3-6): a hotel connects Booking.com and Airbnb itself.
-- One row per channel a hotel has started (no row = not connected), the channel's rooms as Booking.com
-- or Airbnb last returned them, the owner's matches with the rates the API placed, the go-live checks,
-- and the Airbnb sign-ins. The contract is packages/domain-pms-channex/src/selfServe.ts.
--
-- Only the API runtime login uses these (the migration owner's default privileges). No grant to any
-- Channex worker login, no sequence, no policy named channex_management_worker_*, and no trigger on a
-- table the worker reads. The foreign keys into worker tables add internal triggers only, which the
-- worker's catalog digest leaves out. So no worker digest moves: this ships with the image.
--
-- Matches keep no foreign key to pms.room_types or pms.channex_offer_targets. Room-type safe delete
-- refuses any inbound foreign key it doesn't know (pmsRoomFactsCommandRepository), and a matched room
-- type is already undeletable through its Channex offer targets. A save also never takes a lock on a row
-- the worker updates with NOWAIT. The matching save checks the room types and offers itself.
SET LOCAL lock_timeout = '5s';

CREATE TABLE pms.channex_self_serve_channels (
  -- Only a hotel with a self-serve set-up has channels.
  property_id UUID NOT NULL REFERENCES pms.channex_self_serve_setups(property_id),
  ota TEXT NOT NULL CHECK (ota IN ('booking_com', 'airbnb')),
  phase TEXT NOT NULL CHECK (phase IN (
    'connecting', 'matching', 'checking', 'ready_to_go_live', 'going_live', 'live', 'pausing',
    'paused')),
  problem TEXT CHECK (problem ~ '^[a-z][a-z_]{0,63}$'),
  -- Switched on in Channex, as Channex last confirmed it.
  selling BOOLEAN NOT NULL DEFAULT false,
  -- Booking.com's hotel ID; Airbnb has none.
  ota_property_id TEXT,
  ota_property_name TEXT CHECK (char_length(ota_property_name) BETWEEN 1 AND 300),
  -- The channel in Channex, once created.
  channex_channel_id UUID,
  markup_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (markup_percent BETWEEN 0 AND 100),
  -- What Channex has as this channel's mappings and markup, written by the check (before the first go
  -- live) or the go live. `changes_pending`: the saved matches differ from it on a channel that was live.
  applied JSONB CHECK (jsonb_typeof(applied) = 'object' AND octet_length(applied::text) <= 65536),
  changes_pending BOOLEAN NOT NULL DEFAULT false,
  live_since TIMESTAMPTZ,
  -- When the channel's rooms were last read (pms.channex_self_serve_channel_rooms).
  rooms_read_at TIMESTAMPTZ,
  -- The platform.jobs id of the Channex command the current step waits for (jobs are pruned: no key).
  step_job_id UUID,
  connected_by UUID NOT NULL REFERENCES identity.users(id),
  phase_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (property_id, ota),
  CONSTRAINT channex_self_serve_channels_hotel_id CHECK (
    CASE ota WHEN 'booking_com' THEN COALESCE(ota_property_id ~ '^[1-9][0-9]{0,19}$', false)
      ELSE ota_property_id IS NULL END),
  CONSTRAINT channex_self_serve_channels_created CHECK (
    phase = 'connecting' OR (channex_channel_id IS NOT NULL AND rooms_read_at IS NOT NULL)),
  -- `matching` and `connecting` come before the first go live; after it, a channel is live or paused.
  CONSTRAINT channex_self_serve_channels_first_live CHECK (
    phase NOT IN ('connecting', 'matching') OR live_since IS NULL),
  CONSTRAINT channex_self_serve_channels_selling CHECK (NOT selling OR live_since IS NOT NULL),
  CONSTRAINT channex_self_serve_channels_live CHECK (phase <> 'live' OR selling),
  CONSTRAINT channex_self_serve_channels_paused CHECK (phase <> 'paused' OR NOT selling),
  CONSTRAINT channex_self_serve_channels_pending CHECK (NOT changes_pending OR live_since IS NOT NULL)
);

-- One vayada hotel per Booking.com hotel ID.
CREATE UNIQUE INDEX channex_self_serve_channels_booking_com_hotel
  ON pms.channex_self_serve_channels (ota_property_id) WHERE ota = 'booking_com';
CREATE INDEX channex_self_serve_channels_moving ON pms.channex_self_serve_channels (phase_started_at)
  WHERE phase IN ('connecting', 'checking', 'going_live', 'pausing');

-- The channel's rooms (Booking.com rooms or Airbnb listings) as last read. `rates`: each
-- {externalRateId, name, mealPlan, refundable} the channel returned; mealPlan and refundable are null
-- where the channel doesn't say.
CREATE TABLE pms.channex_self_serve_channel_rooms (
  property_id UUID NOT NULL,
  ota TEXT NOT NULL,
  external_room_id TEXT NOT NULL CHECK (
    external_room_id <> '' AND external_room_id = btrim(external_room_id)
    AND char_length(external_room_id) <= 100),
  position SMALLINT NOT NULL CHECK (position BETWEEN 0 AND 999),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 300),
  max_guests SMALLINT CHECK (max_guests BETWEEN 1 AND 99),
  rates JSONB NOT NULL CHECK (jsonb_typeof(rates) = 'array' AND octet_length(rates::text) <= 16384),
  PRIMARY KEY (property_id, ota, external_room_id),
  FOREIGN KEY (property_id, ota) REFERENCES pms.channex_self_serve_channels(property_id, ota)
);

-- The owner's saved choice per channel room: a vayada room, or "Don't sell" (room_type_id null). A
-- room without a row isn't decided yet. A room the channel no longer has loses its match.
CREATE TABLE pms.channex_self_serve_room_matches (
  property_id UUID NOT NULL,
  ota TEXT NOT NULL,
  external_room_id TEXT NOT NULL,
  room_type_id UUID,
  -- The owner confirmed that the channel sells the room for more guests than the vayada room takes: both
  -- counts as they were then, so the confirmation ends when either changes.
  confirmed_channel_guests SMALLINT CHECK (confirmed_channel_guests BETWEEN 1 AND 999),
  confirmed_room_guests SMALLINT CHECK (confirmed_room_guests BETWEEN 1 AND 999),
  CONSTRAINT channex_self_serve_room_matches_guests CHECK (
    (confirmed_channel_guests IS NULL) = (confirmed_room_guests IS NULL)),
  saved_by UUID NOT NULL REFERENCES identity.users(id),
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (property_id, ota, external_room_id),
  FOREIGN KEY (property_id, ota, external_room_id)
    REFERENCES pms.channex_self_serve_channel_rooms(property_id, ota, external_room_id) ON DELETE CASCADE
);

-- The published offer the API placed each of a matched room's rates on (null: no offer fits, so the
-- rate isn't sold). Written with the match; a "Don't sell" room has none.
CREATE TABLE pms.channex_self_serve_rate_matches (
  property_id UUID NOT NULL,
  ota TEXT NOT NULL,
  external_room_id TEXT NOT NULL,
  external_rate_id TEXT NOT NULL CHECK (
    external_rate_id <> '' AND external_rate_id = btrim(external_rate_id)
    AND char_length(external_rate_id) <= 100),
  offer_target_id UUID,
  -- The meals the owner confirmed this rate includes at this offer, for a rate whose name doesn't say.
  -- Kept as the meals themselves: the offer's own can change later under the same id.
  confirmed_meal TEXT CHECK (confirmed_meal IN (
    'room_only', 'breakfast', 'half_board', 'full_board', 'all_inclusive')),
  CONSTRAINT channex_self_serve_rate_matches_confirmed CHECK (
    confirmed_meal IS NULL OR offer_target_id IS NOT NULL),
  PRIMARY KEY (property_id, ota, external_room_id, external_rate_id),
  FOREIGN KEY (property_id, ota, external_room_id)
    REFERENCES pms.channex_self_serve_room_matches(property_id, ota, external_room_id) ON DELETE CASCADE
);

-- Screen 5's go-live check. `basis`: a hash of what it checked (matches, markup, the channel's rooms,
-- the published prices); go live refuses a check whose basis no longer holds (`check_outdated`).
-- `result`: the bookings, availability, rooms and price example parts of SelfServeGoLiveCheck.
CREATE TABLE pms.channex_self_serve_go_live_checks (
  id UUID PRIMARY KEY,
  property_id UUID NOT NULL,
  ota TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'done')),
  started_by UUID NOT NULL REFERENCES identity.users(id),
  basis TEXT NOT NULL CHECK (basis ~ '^[0-9a-f]{64}$'),
  result JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 65536),
  -- SelfServeGoLiveBlocker codes; the contract holds the list.
  blockers TEXT[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(blockers) <= 20 AND array_position(blockers, NULL) IS NULL),
  step_job_id UUID,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, ota) REFERENCES pms.channex_self_serve_channels(property_id, ota),
  CONSTRAINT channex_self_serve_go_live_checks_done CHECK ((status = 'done') = (finished_at IS NOT NULL))
);

CREATE UNIQUE INDEX channex_self_serve_go_live_checks_running
  ON pms.channex_self_serve_go_live_checks (property_id, ota) WHERE status = 'running';
CREATE INDEX channex_self_serve_go_live_checks_latest
  ON pms.channex_self_serve_go_live_checks (property_id, ota, started_at DESC);

-- Screen 3's Airbnb sign-in: the attempt id goes into Channex's connection link and comes back on the
-- return page. An attempt belongs to the hotel that started it and works for 2 hours (Channex's link);
-- completing it again after it succeeded answers the same channel. `token_hash`: sha256 of the state
-- token sent with the link, never the token itself.
CREATE TABLE pms.channex_self_serve_airbnb_sign_ins (
  id UUID PRIMARY KEY,
  property_id UUID NOT NULL REFERENCES pms.channex_self_serve_setups(property_id),
  started_by UUID NOT NULL REFERENCES identity.users(id),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  -- The Airbnb channel Channex created, once the sign-in came back.
  channex_channel_id UUID,
  completed_at TIMESTAMPTZ,
  failure_code TEXT CHECK (failure_code ~ '^[a-z][a-z_]{0,63}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT channex_self_serve_airbnb_sign_ins_done CHECK (
    (completed_at IS NOT NULL) = (channex_channel_id IS NOT NULL)),
  CONSTRAINT channex_self_serve_airbnb_sign_ins_outcome CHECK (
    completed_at IS NULL OR failure_code IS NULL)
);
CREATE INDEX channex_self_serve_airbnb_sign_ins_hotel
  ON pms.channex_self_serve_airbnb_sign_ins (property_id, created_at DESC);
