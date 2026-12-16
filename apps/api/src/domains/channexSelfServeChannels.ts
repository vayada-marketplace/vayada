/**
 * VAY-2657/2658 (self-serve parts 3 and 4, screens 3-6): a hotel's Booking.com and Airbnb channels, their
 * rooms as the channel last returned them, and the owner's matches (migration 0584). The rules live in
 * docs/channex-self-serve-channels.md and the contract in @vayada/domain-pms-channex (selfServe.ts).
 *
 * This module is the store and the routes' port. Each step that reads or writes the channel (connect,
 * matching, the go-live check, go live, pause) is its own module and writes through these functions, so
 * the phase rules stay in one place. The API runtime login runs all of it; nothing here talks to Channex.
 */
import type { RequestContext } from "@vayada/backend-auth";
import type {
  ChannelManagerOta,
  SelfServeAirbnbSignInResponse,
  SelfServeBookingComCheckResponse,
  SelfServeChannel,
  SelfServeChannelPhase,
  SelfServeChannelProblem,
  SelfServeChannelResponse,
  SelfServeConnectClosed,
  SelfServeConnectFailure,
  SelfServeGoLiveCheckResponse,
  SelfServeMatching,
  SelfServeMatchingUpdate,
  SelfServeOfferNameKey,
  SelfServeRemove,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

type Db = Pick<pg.Pool | pg.PoolClient, "query">;

/** The two channels, in the order the screens show them. */
export const SELF_SERVE_OTAS = [
  "booking_com",
  "airbnb",
] as const satisfies readonly ChannelManagerOta[];

export function isSelfServeOta(value: string): value is ChannelManagerOta {
  return (SELF_SERVE_OTAS as readonly string[]).includes(value);
}

/** A route's answer: the body for 200/202, or a refusal code (plus the rooms it refuses, for matching). */
export type SelfServeAnswer<T> =
  | Readonly<{ status: 200 | 202; body: T }>
  | Readonly<{
      status: 404 | 409 | 503;
      body: Readonly<{ code: string; externalRoomIds?: readonly string[] }>;
    }>;

/**
 * What the channel routes call. `list` is always there; each step's module adds its methods as it lands,
 * and a route whose method is missing answers 404 `self_serve_unavailable` (the screens' "not available").
 * The routes check the caller, the pilot list and the body's shape first; every refusal below that is
 * the method's.
 */
export type ChannexSelfServeChannelsPort = Readonly<{
  list(propertyId: string): Promise<readonly SelfServeChannel[]>;
  bookingComCheck?(
    context: RequestContext,
    propertyId: string,
    hotelId: string,
  ): Promise<SelfServeAnswer<SelfServeBookingComCheckResponse>>;
  bookingComConnect?(
    context: RequestContext,
    propertyId: string,
    hotelId: string,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>>;
  airbnbSignIn?(
    context: RequestContext,
    propertyId: string,
  ): Promise<SelfServeAnswer<SelfServeAirbnbSignInResponse>>;
  airbnbComplete?(
    context: RequestContext,
    propertyId: string,
    attemptId: string,
    token: string | null,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>>;
  matching?: Readonly<{
    read(propertyId: string, ota: ChannelManagerOta): Promise<SelfServeAnswer<SelfServeMatching>>;
    save(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
      update: SelfServeMatchingUpdate,
    ): Promise<SelfServeAnswer<SelfServeMatching>>;
  }>;
  remove?(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
    confirmed: SelfServeRemove,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>>;
  /** Reads the channel's rooms again and stores them; the route then answers `matching.read`. */
  refreshRooms?(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
  ): Promise<
    | Readonly<{ status: 200 }>
    | Readonly<{ status: 404 | 409 | 503; body: Readonly<{ code: string }> }>
  >;
  goLiveCheck?: Readonly<{
    start(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeGoLiveCheckResponse>>;
    read(
      propertyId: string,
      ota: ChannelManagerOta,
    ): Promise<SelfServeAnswer<SelfServeGoLiveCheckResponse>>;
  }>;
  goLive?(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
    checkId: string,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>>;
  pause?(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>>;
  retry?(
    context: RequestContext,
    propertyId: string,
    ota: ChannelManagerOta,
  ): Promise<SelfServeAnswer<SelfServeChannelResponse>>;
}>;

/** A channel's row as stored (the phases from `connecting` on; no row is `not_connected`). */
export type SelfServeChannelRow = Readonly<{
  propertyId: string;
  ota: ChannelManagerOta;
  phase: Exclude<SelfServeChannelPhase, "not_connected">;
  problem: SelfServeChannelProblem | null;
  selling: boolean;
  otaPropertyId: string | null;
  otaPropertyName: string | null;
  channexChannelId: string | null;
  markupPercent: string;
  /** What Channex has: `selfServeMatchesDocument` of the matches and markup the check or go live wrote. */
  applied: SelfServeMatchesDocument | null;
  /** VAY-2712: the rates that send kept mapped with "no sales", as [{externalRoomId, externalRateId}]. */
  closedOnChannel: unknown;
  changesPending: boolean;
  liveSince: Date | null;
  roomsReadAt: Date | null;
  stepJobId: string | null;
  phaseStartedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}>;

/** A channel room as the channel returned it. A rate's meal plan and refundability are null where the
 * channel doesn't say; rate placement uses them where it can. */
export type SelfServeStoredChannelRoom = Readonly<{
  externalRoomId: string;
  name: string;
  maxGuests: number | null;
  rates: readonly Readonly<{
    externalRateId: string;
    name: string;
    mealPlan: string | null;
    refundable: boolean | null;
    /** VAY-2712: Booking.com derives the rate from another of its rates. Missing on rooms read before. */
    readonly?: boolean;
  }>[];
}>;

/** A saved match: a vayada room or "Don't sell" (null), and the offer each rate was placed on. */
export type SelfServeStoredMatch = Readonly<{
  externalRoomId: string;
  roomTypeId: string | null;
  /** The guest counts the owner confirmed; null when nothing was. It holds while both are still these. */
  confirmedGuests: Readonly<{ channel: number; room: number }> | null;
  rates: readonly Readonly<{
    externalRateId: string;
    offerId: string | null;
    /** The meals the owner confirmed the rate includes at this offer; null when nothing was confirmed. */
    confirmedMeal: SelfServeOfferNameKey["meal"] | null;
  }>[];
}>;

/** What a channel's matches and markup send to Channex, in one canonical form: compared with what
 * Channex has (`applied`). Rooms that aren't sold and rates no offer fits are never mapped there, so
 * they are left out, and changing only those changes nothing on the channel. */
export type SelfServeMatchesDocument = Readonly<{
  markupPercent: string;
  rooms: readonly Readonly<{
    externalRoomId: string;
    roomTypeId: string | null;
    rates: readonly Readonly<{ externalRateId: string; offerId: string | null }>[];
  }>[];
}>;

export function selfServeMatchesDocument(
  markupPercent: string,
  matches: readonly SelfServeStoredMatch[],
): SelfServeMatchesDocument {
  const byId = <T extends { externalRoomId?: string; externalRateId?: string }>(a: T, b: T) => {
    const left = a.externalRoomId ?? a.externalRateId ?? "";
    const right = b.externalRoomId ?? b.externalRateId ?? "";
    return left < right ? -1 : left > right ? 1 : 0;
  };
  return {
    markupPercent: markupText(markupPercent),
    rooms: matches
      .filter((match) => match.roomTypeId !== null)
      .map((match) => ({
        externalRoomId: match.externalRoomId,
        roomTypeId: match.roomTypeId,
        rates: match.rates
          .filter((rate) => rate.offerId !== null)
          .map((rate) => ({ externalRateId: rate.externalRateId, offerId: rate.offerId }))
          .sort(byId),
      }))
      .sort(byId),
  };
}

/** "15", "12.5", "0": the contract's markup text, from the stored NUMERIC(5,2). */
export function markupText(value: string): string {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error("Self-serve markup is not a number");
  return String(Math.round(number * 100) / 100);
}

const CHANNEL_COLUMNS = `c.property_id::text AS "propertyId", c.ota, c.phase, c.problem, c.selling,
  c.ota_property_id AS "otaPropertyId", c.ota_property_name AS "otaPropertyName",
  c.channex_channel_id::text AS "channexChannelId", c.markup_percent::text AS "markupPercent",
  c.applied, c.closed_on_channel AS "closedOnChannel", c.changes_pending AS "changesPending",
  c.live_since AS "liveSince",
  c.rooms_read_at AS "roomsReadAt", c.step_job_id::text AS "stepJobId",
  c.phase_started_at AS "phaseStartedAt", c.created_at AS "createdAt",
  c.updated_at AS "updatedAt"`;

// A go live sent its mappings without "no sales" (its note on the channel's last check): Booking.com may sell.
const OPEN_SENT = `c.phase = 'going_live' AND COALESCE((SELECT g.result->'goLive' ? 'openSentAt'
    FROM pms.channex_self_serve_go_live_checks g WHERE g.property_id = c.property_id AND g.ota = c.ota
    ORDER BY g.started_at DESC, g.id DESC LIMIT 1), false) AS "openSent"`;

const ROOM_COUNTS = `(SELECT count(*)::int FROM pms.channex_self_serve_channel_rooms r
    WHERE r.property_id = c.property_id AND r.ota = c.ota) AS "onChannel",
  (SELECT count(*) FILTER (WHERE m.room_type_id IS NOT NULL)::int FROM pms.channex_self_serve_room_matches m
    WHERE m.property_id = c.property_id AND m.ota = c.ota) AS "matched",
  (SELECT count(*) FILTER (WHERE m.room_type_id IS NULL)::int FROM pms.channex_self_serve_room_matches m
    WHERE m.property_id = c.property_id AND m.ota = c.ota) AS "notSold"`;

type CountedRow = SelfServeChannelRow & {
  onChannel: number;
  matched: number;
  notSold: number;
  openSent: boolean;
};

/** Both channels, in screen order; one the hotel hasn't started is `not_connected`. */
export async function readSelfServeChannels(
  db: Db,
  propertyId: string,
): Promise<SelfServeChannel[]> {
  const { rows } = await db.query<CountedRow>(
    `SELECT ${CHANNEL_COLUMNS}, ${ROOM_COUNTS}, ${OPEN_SENT}
       FROM pms.channex_self_serve_channels c WHERE c.property_id = $1::uuid`,
    [propertyId],
  );
  const ends = rows.length < SELF_SERVE_OTAS.length ? await readChannelEnds(db, propertyId) : [];
  return SELF_SERVE_OTAS.map((ota) => {
    const row = rows.find((candidate) => candidate.ota === ota);
    return row ? selfServeChannelView(row, row) : notConnected(ota, ends);
  });
}

/** One channel as the screens read it (`not_connected` without a row). */
export async function readSelfServeChannel(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<SelfServeChannel> {
  const { rows } = await db.query<CountedRow>(
    `SELECT ${CHANNEL_COLUMNS}, ${ROOM_COUNTS}, ${OPEN_SENT}
       FROM pms.channex_self_serve_channels c WHERE c.property_id = $1::uuid AND c.ota = $2`,
    [propertyId, ota],
  );
  return rows[0]
    ? selfServeChannelView(rows[0], rows[0])
    : notConnected(ota, await readChannelEnds(db, propertyId));
}

/** Locks a channel's row for the caller's transaction; null when the hotel hasn't started it. */
export async function lockSelfServeChannel(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<SelfServeChannelRow | null> {
  const { rows } = await client.query<SelfServeChannelRow>(
    `SELECT ${CHANNEL_COLUMNS} FROM pms.channex_self_serve_channels c
      WHERE c.property_id = $1::uuid AND c.ota = $2 FOR UPDATE`,
    [propertyId, ota],
  );
  return rows[0] ?? null;
}

/** The channel's rooms in the channel's order. */
export async function readSelfServeChannelRooms(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<SelfServeStoredChannelRoom[]> {
  const { rows } = await db.query<SelfServeStoredChannelRoom>(
    `SELECT external_room_id AS "externalRoomId", name, max_guests AS "maxGuests", rates
       FROM pms.channex_self_serve_channel_rooms
      WHERE property_id = $1::uuid AND ota = $2 ORDER BY position, external_room_id`,
    [propertyId, ota],
  );
  return rows;
}

/** The saved matches with their placed rates (a room without a row isn't decided yet). */
export async function readSelfServeMatches(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<SelfServeStoredMatch[]> {
  const { rows } = await db.query<SelfServeStoredMatch>(
    `SELECT m.external_room_id AS "externalRoomId", m.room_type_id::text AS "roomTypeId",
            CASE WHEN m.confirmed_channel_guests IS NOT NULL THEN jsonb_build_object(
              'channel', m.confirmed_channel_guests, 'room', m.confirmed_room_guests)
            END AS "confirmedGuests",
            COALESCE(jsonb_agg(jsonb_build_object('externalRateId', r.external_rate_id,
              'offerId', r.offer_target_id::text, 'confirmedMeal', r.confirmed_meal) ORDER BY r.external_rate_id)
              FILTER (WHERE r.external_rate_id IS NOT NULL), '[]'::jsonb) AS rates
       FROM pms.channex_self_serve_room_matches m
       LEFT JOIN pms.channex_self_serve_rate_matches r
         ON r.property_id = m.property_id AND r.ota = m.ota AND r.external_room_id = m.external_room_id
      WHERE m.property_id = $1::uuid AND m.ota = $2
      GROUP BY m.external_room_id, m.room_type_id, m.confirmed_channel_guests,
        m.confirmed_room_guests
      ORDER BY m.external_room_id`,
    [propertyId, ota],
  );
  return rows;
}

/**
 * Saves the whole set of matches and the markup, in the caller's transaction with the channel's row
 * locked (`lockSelfServeChannel`). Every channel room must be in `matches`, and nothing else; the caller
 * has checked the rooms, rates and offers, and refuses a save while a check, go live or pause runs
 * (`channel_busy`). It also moves the channel the way every save does:
 * - a passed check no longer holds, so `ready_to_go_live` goes back to `live` (selling), `paused` (was
 *   live) or `matching`;
 * - on a channel that was live, `changesPending` says whether the saved set differs from what Channex has;
 * - `updatedAt` moves.
 */
export async function replaceSelfServeMatches(
  client: Db,
  input: Readonly<{
    propertyId: string;
    ota: ChannelManagerOta;
    markupPercent: string;
    savedBy: string;
    matches: readonly SelfServeStoredMatch[];
  }>,
): Promise<void> {
  const { propertyId, ota, matches } = input;
  await client.query(
    "DELETE FROM pms.channex_self_serve_room_matches WHERE property_id = $1::uuid AND ota = $2",
    [propertyId, ota],
  );
  if (matches.length) {
    await client.query(
      `INSERT INTO pms.channex_self_serve_room_matches
         (property_id, ota, external_room_id, room_type_id, confirmed_channel_guests,
          confirmed_room_guests, saved_by)
       SELECT $1::uuid, $2, room.id, room.type::uuid, room.channel, room.guests, $7::uuid
         FROM unnest($3::text[], $4::text[], $5::smallint[], $6::smallint[])
           AS room(id, type, channel, guests)
        ORDER BY room.id`,
      [
        propertyId,
        ota,
        matches.map((match) => match.externalRoomId),
        matches.map((match) => match.roomTypeId),
        matches.map((match) => match.confirmedGuests?.channel ?? null),
        matches.map((match) => match.confirmedGuests?.room ?? null),
        input.savedBy,
      ],
    );
    const rates = matches.flatMap((match) =>
      match.roomTypeId === null
        ? []
        : match.rates.map((rate) => ({ room: match.externalRoomId, ...rate })),
    );
    if (rates.length)
      await client.query(
        `INSERT INTO pms.channex_self_serve_rate_matches
           (property_id, ota, external_room_id, external_rate_id, offer_target_id, confirmed_meal)
         SELECT $1::uuid, $2, rate.room, rate.id, rate.offer::uuid, rate.meal
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS rate(room, id, offer, meal)`,
        [
          propertyId,
          ota,
          rates.map((rate) => rate.room),
          rates.map((rate) => rate.externalRateId),
          rates.map((rate) => rate.offerId),
          rates.map((rate) => rate.confirmedMeal),
        ],
      );
  }
  const document = selfServeMatchesDocument(input.markupPercent, matches);
  await client.query(
    `UPDATE pms.channex_self_serve_channels SET
       markup_percent = $3::numeric,
       changes_pending = live_since IS NOT NULL AND applied IS DISTINCT FROM $4::jsonb,
       phase = CASE WHEN phase = 'ready_to_go_live' THEN
         CASE WHEN selling THEN 'live' WHEN live_since IS NOT NULL THEN 'paused' ELSE 'matching' END
         ELSE phase END,
       phase_started_at = CASE WHEN phase = 'ready_to_go_live' THEN clock_timestamp()
         ELSE phase_started_at END,
       updated_at = clock_timestamp()
     WHERE property_id = $1::uuid AND ota = $2`,
    [propertyId, ota, input.markupPercent, JSON.stringify(document)],
  );
}

/**
 * Writes the channel's rooms as just read (connect, or a later read): rooms it still has keep their
 * match, and a rate it no longer has loses its placement; a room it no longer has loses its match.
 * Moves `roomsReadAt` (to the millisecond, as the screens send it back) and `updatedAt`, and
 * recomputes `changesPending`. A rate's confirmed meals end when its name, meal plan or refundability
 * changed; the guest confirmation keeps its counts, for the reader to compare. In the caller's transaction, with the channel's row locked. An empty
 * read, or one that names a room twice, is refused: it would drop every match.
 */
export async function replaceSelfServeChannelRooms(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
  rooms: readonly SelfServeStoredChannelRoom[],
): Promise<void> {
  const ids = rooms.map((room) => room.externalRoomId);
  if (!ids.length) throw new Error("Self-serve channel rooms read empty");
  if (new Set(ids).size !== ids.length) throw new Error("Self-serve channel rooms read twice");
  await client.query(
    `DELETE FROM pms.channex_self_serve_channel_rooms
      WHERE property_id = $1::uuid AND ota = $2 AND NOT (external_room_id = ANY($3::text[]))`,
    [propertyId, ota, ids],
  );
  await client.query(
    `UPDATE pms.channex_self_serve_rate_matches placed
        SET confirmed_meal = NULL
       FROM pms.channex_self_serve_channel_rooms old,
            unnest($3::text[], $4::jsonb[]) AS read(id, rates)
      WHERE placed.property_id = $1::uuid AND placed.ota = $2 AND placed.external_room_id = read.id
        AND old.property_id = placed.property_id AND old.ota = placed.ota
        AND old.external_room_id = read.id AND placed.confirmed_meal IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(old.rates) AS rate
           WHERE rate->>'externalRateId' = placed.external_rate_id
             AND read.rates @> jsonb_build_array(rate))`,
    [propertyId, ota, ids, rooms.map((room) => JSON.stringify(room.rates))],
  );
  await client.query(
    `INSERT INTO pms.channex_self_serve_channel_rooms
         (property_id, ota, external_room_id, position, name, max_guests, rates)
       SELECT $1::uuid, $2, room.id, room.position - 1, room.name, room.guests, room.rates
         FROM unnest($3::text[], $4::text[], $5::smallint[], $6::jsonb[])
           WITH ORDINALITY AS room(id, name, guests, rates, position)
       ON CONFLICT (property_id, ota, external_room_id) DO UPDATE SET
         position = excluded.position, name = excluded.name, max_guests = excluded.max_guests,
         rates = excluded.rates`,
    [
      propertyId,
      ota,
      ids,
      rooms.map((room) => room.name),
      rooms.map((room) => room.maxGuests),
      rooms.map((room) => JSON.stringify(room.rates)),
    ],
  );
  await client.query(
    `DELETE FROM pms.channex_self_serve_rate_matches placed
      USING pms.channex_self_serve_channel_rooms room
      WHERE placed.property_id = $1::uuid AND placed.ota = $2
        AND room.property_id = placed.property_id AND room.ota = placed.ota
        AND room.external_room_id = placed.external_room_id
        AND NOT room.rates @> jsonb_build_array(jsonb_build_object('externalRateId', placed.external_rate_id))`,
    [propertyId, ota],
  );
  // A dropped match or placement can make the saved set differ from what Channex has.
  const markup = await client.query<{ markupPercent: string }>(
    `SELECT markup_percent::text AS "markupPercent" FROM pms.channex_self_serve_channels
      WHERE property_id = $1::uuid AND ota = $2`,
    [propertyId, ota],
  );
  const document = selfServeMatchesDocument(
    markup.rows[0]?.markupPercent ?? "0",
    await readSelfServeMatches(client, propertyId, ota),
  );
  await client.query(
    `UPDATE pms.channex_self_serve_channels
        SET rooms_read_at = date_trunc('milliseconds', clock_timestamp()),
            changes_pending = live_since IS NOT NULL AND applied IS DISTINCT FROM $3::jsonb,
            updated_at = clock_timestamp()
      WHERE property_id = $1::uuid AND ota = $2`,
    [propertyId, ota, JSON.stringify(document)],
  );
}

export function selfServeChannelView(
  row: SelfServeChannelRow,
  counts: Readonly<{ onChannel: number; matched: number; notSold: number; openSent?: boolean }>,
): SelfServeChannel {
  return {
    ota: row.ota,
    phase: row.phase,
    otaPropertyId: row.otaPropertyId,
    otaPropertyName: row.otaPropertyName,
    rooms: { onChannel: counts.onChannel, matched: counts.matched, notSold: counts.notSold },
    markupPercent: markupText(row.markupPercent),
    changesPending: row.changesPending,
    problem: row.problem,
    selling: row.selling,
    // What the Pause press accepts (channexSelfServeGoLive.ts).
    pausable:
      (row.selling || counts.openSent === true) && !(row.phase === "pausing" && !row.problem),
    liveSince: row.liveSince?.toISOString() ?? null,
    connectedAt: row.createdAt.toISOString(),
    connectRefusal: null,
    connectFailed: null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** What can't be connected for now, for every hotel. Connect refuses it too. */
export const SELF_SERVE_CONNECT_CLOSED: Partial<Record<ChannelManagerOta, SelfServeConnectClosed>> =
  { airbnb: "airbnb_not_available_yet" };

type ChannelEnd = Readonly<{
  ota: ChannelManagerOta;
  reason: SelfServeConnectFailure | "removed";
  endedAt: Date;
}>;

async function readChannelEnds(db: Db, propertyId: string): Promise<ChannelEnd[]> {
  const { rows } = await db.query<ChannelEnd>(
    `SELECT ota, reason, ended_at AS "endedAt" FROM pms.channex_self_serve_channel_ends
      WHERE property_id = $1::uuid`,
    [propertyId],
  );
  return rows;
}

function notConnected(ota: ChannelManagerOta, ends: readonly ChannelEnd[]): SelfServeChannel {
  const end = ends.find((candidate) => candidate.ota === ota);
  return {
    ota,
    phase: "not_connected",
    otaPropertyId: null,
    otaPropertyName: null,
    rooms: { onChannel: 0, matched: 0, notSold: 0 },
    markupPercent: "0",
    changesPending: false,
    problem: null,
    selling: false,
    pausable: false,
    liveSince: null,
    connectedAt: null,
    connectRefusal: SELF_SERVE_CONNECT_CLOSED[ota] ?? null,
    connectFailed: !end || end.reason === "removed" ? null : end.reason,
    // The epoch while nothing has moved yet: any later answer is newer (the screens keep the newest).
    updatedAt: (end?.endedAt ?? new Date(0)).toISOString(),
  };
}

export function createChannexSelfServeChannels(
  dependencies: Readonly<{ pool: Db }>,
): Pick<ChannexSelfServeChannelsPort, "list"> {
  return { list: (propertyId) => readSelfServeChannels(dependencies.pool, propertyId) };
}
