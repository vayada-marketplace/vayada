/**
 * VAY-2657 (self-serve part 3, screen 4): matching a channel's rooms to the hotel's rooms.
 * GET …/channels/:ota/matching and PUT …/channels/:ota/matching. The rules are in
 * docs/channex-self-serve-channels.md ("Matching"), the types in @vayada/domain-pms-channex.
 *
 * It reads and writes PMS tables only: saved matches reach Channex at the go-live check, never here.
 * The channel's row, rooms and matches belong to the channels store (channexSelfServeChannels.ts), which
 * also moves the channel's phase on a save.
 */
import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import { pricingOfferNameKeys, publicOfferCancellation } from "@vayada/domain-booking";
import { parseBookingPricingOfferTerms } from "@vayada/domain-booking/replacement-pricing";
import { parsePricingConfiguration } from "@vayada/domain-pms";
import {
  selfServeGuestWarning,
  selfServePlaceRates,
  type ChannelManagerOta,
  type SelfServeChannelRoom,
  type SelfServeChannelPhase,
  type SelfServeMatching,
  type SelfServeMatchingRefusal,
  type SelfServeMatchingUpdate,
  type SelfServeOfferNameKey,
  type SelfServeRoomMatch,
  type SelfServeVayadaRoom,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import {
  lockSelfServeChannel,
  markupText,
  readSelfServeChannelRooms,
  readSelfServeMatches,
  replaceSelfServeMatches,
  selfServeMatchesDocument,
  type ChannexSelfServeChannelsPort,
  type SelfServeAnswer,
  type SelfServeMatchesDocument,
  type SelfServeStoredChannelRoom,
  type SelfServeStoredMatch,
} from "./channexSelfServeChannels.js";
import { rateSays, suggestRooms } from "./channexSelfServeMatchingRules.js";

type Db = Pick<pg.Pool | pg.PoolClient, "query">;

// Markup --------------------------------------------------------------------------------------------

/** "0" to "100" with at most two decimals (a point, not a comma); null otherwise. */
export function markupValue(text: string): string | null {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  return Number(text) <= 100 ? text : null;
}

// The hotel's rooms ---------------------------------------------------------------------------------

const MEAL_NAMES: Readonly<Record<SelfServeOfferNameKey["meal"], string>> = {
  room_only: "Room only",
  breakfast: "Breakfast included",
  half_board: "Half board",
  full_board: "Full board",
  all_inclusive: "All inclusive",
};
const CANCELLATION_NAMES = {
  free: "free cancellation",
  non_refundable: "non-refundable",
  partial_refund: "partial refund",
} as const;

/** The English name (logs and support); the screens word `nameKey` themselves. */
export function englishOfferName(key: SelfServeOfferNameKey): string {
  const name = key.cancellation
    ? `${MEAL_NAMES[key.meal]}, ${CANCELLATION_NAMES[key.cancellation]}`
    : MEAL_NAMES[key.meal];
  return key.number ? `${name} ${key.number}` : name;
}

/**
 * The rooms a channel can sell: active, not closed, with a published offer that has a Channex rate on the
 * hotel's current connection. `offers` has the room's other published offers too, without an `offerId`, so
 * a rate that belongs to one isn't sold at another offer's price; so has an offer switched off in Rooms & Rates
 * (`not_sold`). An offer whose sales are still closed counts: matching decides what to sell, and going live opens it.
 * In the hotel's room order, offers in the room's own order; offer names as the PMS words them.
 */
async function readVayadaRooms(db: Db, propertyId: string): Promise<SelfServeVayadaRoom[]> {
  const { rows } = await db.query<{
    roomTypeId: string;
    name: string;
    configuration: unknown;
    targets: {
      offerId: string;
      offerKey: string;
      mealPlan: string | null;
      maxGuests: number | null;
    }[];
    terms: Record<string, unknown>;
  }>(
    `SELECT room.id::text AS "roomTypeId", room.name, priced.configuration,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'offerId', target.id::text, 'offerKey', target.offer_id,
           'mealPlan', version.configuration ->> 'meal_type',
           'maxGuests', (SELECT max((option ->> 'occupancy')::int)
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(version.configuration -> 'options') = 'array'
                     THEN version.configuration -> 'options' ELSE '[]'::jsonb END) option
             WHERE jsonb_typeof(option -> 'occupancy') = 'number')))
         FROM pms.channex_offer_targets target
         JOIN pms.channel_connections connection
           ON connection.id = target.connection_id AND connection.property_id = target.property_id
          AND connection.provider = 'channex'
         JOIN pms.channex_offer_target_versions version
           ON version.target_id = target.id AND version.version = target.active_version
          AND version.binding_generation = connection.binding_generation
          AND version.external_property_id = connection.external_property_id
         WHERE target.property_id = room.property_id AND target.room_type_id = room.id), '[]'::jsonb)
         AS targets,
       COALESCE((
         SELECT jsonb_object_agg(term_head.offer_id, offer_terms.terms)
         FROM booking.pricing_v2_offer_term_heads term_head
         JOIN booking.pricing_v2_offer_terms offer_terms
           USING (property_id, room_type_id, offer_id, revision)
         WHERE term_head.property_id = room.property_id AND term_head.room_type_id = room.id),
         '{}'::jsonb) AS terms
     FROM pms.room_types room
     JOIN pms.pricing_v2_heads head ON head.property_id = room.property_id AND head.revision > 0
     JOIN pms.pricing_v2_rooms priced ON priced.property_id = head.property_id
      AND priced.revision = head.revision AND priced.room_type_id = room.id
     WHERE room.property_id = $1::uuid AND room.active
       AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
         WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
     ORDER BY room.sort_order, room.name, room.id`,
    [propertyId],
  );
  return rows.flatMap((row) => {
    const configuration = parsePricingConfiguration(row.configuration);
    if (!configuration) return [];
    // Named over all the room's offers, as Rooms & Rates names them (numbers count every offer).
    const keys = pricingOfferNameKeys(
      configuration.offers.map((offer) => {
        const terms = parseBookingPricingOfferTerms(row.terms[offer.id]);
        return {
          mealPlan: offer.meal.kind,
          cancellation: terms ? publicOfferCancellation(terms.cancellation) : null,
        };
      }),
    );
    const targets = new Map(row.targets.map((target) => [target.offerKey, target]));
    const offers = configuration.offers.map((offer, index) => {
      // VAY-2698: an offer switched off in Rooms & Rates sells nowhere, so no rate is placed on it.
      const target = offer.sale === "not_sold" ? undefined : targets.get(offer.id);
      const key = keys[index]!;
      return {
        offerId: target?.offerId ?? null,
        name: englishOfferName(key),
        nameKey: key,
        mealPlan: target?.mealPlan ?? offer.meal.kind,
        maxGuests: target?.maxGuests ?? configuration.capacity.adults,
      };
    });
    if (!offers.some((offer) => offer.offerId)) return [];
    return [
      {
        roomTypeId: row.roomTypeId,
        name: row.name,
        maxGuests: configuration.capacity.total,
        offers,
      },
    ];
  });
}

// The answer ----------------------------------------------------------------------------------------

type ChannelState = Readonly<{
  phase: Exclude<SelfServeChannelPhase, "not_connected">;
  markupPercent: string;
  roomsReadAt: Date | null;
  /** What the last send mapped, and the rates it kept mapped with "no sales" (VAY-2712). */
  applied: SelfServeMatchesDocument | null;
  closedOnChannel: unknown;
}>;

/** Matching starts once the channel is connected and its rooms are read. */
const connected = (channel: ChannelState | null): channel is ChannelState & { roomsReadAt: Date } =>
  channel !== null && channel.phase !== "connecting" && channel.roomsReadAt !== null;

/** A check or the send runs, or a pause is being confirmed: a save would change what they work on. */
const BUSY: ReadonlySet<string> = new Set(["checking", "going_live", "pausing"]);

/** A channel room as the screens read it: each rate with what it says, not the channel's raw fields. */
function channelRoomView(room: SelfServeStoredChannelRoom): SelfServeChannelRoom {
  return {
    externalRoomId: room.externalRoomId,
    name: room.name,
    maxGuests: room.maxGuests,
    rates: room.rates.map((rate) => ({
      externalRateId: rate.externalRateId,
      name: rate.name,
      says: rateSays(rate),
      readonly: rate.readonly === true,
      // Set by the matching's answer, which knows what Channex has mapped.
      closedOnChannel: false,
    })),
  };
}

/**
 * VAY-2712: the channel's rates that Channex keeps mapped with "no sales" once the saved matches are sent: mapped by
 * an earlier send (open in `applied`, or already kept closed) and placed on no offer now. Each send keeps such a
 * rate with "no sales" (`keepDroppedBookingComMappings`), so Booking.com doesn't sell it at its own values.
 */
function closedOnChannel(
  channel: Pick<ChannelState, "applied" | "closedOnChannel">,
  stored: readonly SelfServeStoredMatch[],
): Set<string> {
  const placed = new Set(
    selfServeMatchesDocument("0", stored).rooms.flatMap((room) =>
      room.rates.map((rate) => rateKey(room.externalRoomId, rate.externalRateId)),
    ),
  );
  const kept = Array.isArray(channel.closedOnChannel) ? channel.closedOnChannel : [];
  const mapped = [
    ...(channel.applied?.rooms ?? []).flatMap((room) =>
      room.rates
        .filter((rate) => rate.offerId !== null)
        .map((rate) => rateKey(room.externalRoomId, rate.externalRateId)),
    ),
    ...kept.flatMap((rate: unknown) => {
      const { externalRoomId, externalRateId } = (rate ?? {}) as Record<string, unknown>;
      return typeof externalRoomId === "string" && typeof externalRateId === "string"
        ? [rateKey(externalRoomId, externalRateId)]
        : [];
    }),
  ];
  return new Set(mapped.filter((key) => !placed.has(key)));
}

const rateKey = (externalRoomId: string, externalRateId: string) =>
  JSON.stringify([externalRoomId, externalRateId]);

/** A room's rates on a vayada room as they'd be saved: the offer's Channex target (null: not sold), and
 * the offer's meals where the rate doesn't say and the owner has to confirm them. */
const placements = (room: SelfServeChannelRoom, vayada: SelfServeVayadaRoom | null) =>
  (vayada ? selfServePlaceRates(room, vayada) : []).map((rate) => ({
    externalRateId: rate.externalRateId,
    offerId: rate.offer?.offerId ?? null,
    assumedMeal: rate.mealAssumed ? rate.offer!.nameKey.meal : null,
  }));

function matchesOf(
  channelRooms: readonly SelfServeChannelRoom[],
  vayadaRooms: readonly SelfServeVayadaRoom[],
  stored: readonly SelfServeStoredMatch[],
): { matches: SelfServeRoomMatch[]; complete: boolean } {
  const rooms = new Map(vayadaRooms.map((room) => [room.roomTypeId, room]));
  const saved = new Map(stored.map((match) => [match.externalRoomId, match]));
  const taken = new Set(stored.flatMap((match) => (match.roomTypeId ? [match.roomTypeId] : [])));
  const suggestions = suggestRooms(
    channelRooms.filter((room) => !saved.has(room.externalRoomId)),
    vayadaRooms,
    taken,
  );
  const matches = channelRooms.map((room): SelfServeRoomMatch => {
    const match = saved.get(room.externalRoomId);
    const roomTypeId = match ? match.roomTypeId : (suggestions.get(room.externalRoomId) ?? null);
    const vayada = roomTypeId ? (rooms.get(roomTypeId) ?? null) : null;
    const now = placements(room, vayada);
    const guestWarning = selfServeGuestWarning(room, vayada);
    const mealWarning = now.some((rate) => rate.assumedMeal !== null);
    const shared = { externalRoomId: room.externalRoomId, roomTypeId, guestWarning, mealWarning };
    if (!match)
      return {
        ...shared,
        decided: false,
        rates: now.map(({ externalRateId, offerId }) => ({ externalRateId, offerId })),
        outdated: false,
        suggested: roomTypeId !== null,
        guestWarningConfirmed: false,
        mealWarningConfirmed: false,
      };
    const placed = new Map(match.rates.map((rate) => [rate.externalRateId, rate]));
    const placedOn = (externalRateId: string) => placed.get(externalRateId)?.offerId ?? null;
    // The hotel's offers or the channel's rates moved since the save: saving again places them anew.
    const outdated = now.some((rate) => rate.offerId !== placedOn(rate.externalRateId));
    // A placement on an offer that is no longer published doesn't sell.
    const published = new Set(vayada?.offers.map((offer) => offer.offerId));
    return {
      ...shared,
      decided: true,
      rates:
        roomTypeId === null
          ? []
          : room.rates.map(({ externalRateId }) => {
              const offerId = placedOn(externalRateId);
              return { externalRateId, offerId: published.has(offerId) ? offerId : null };
            }),
      outdated,
      suggested: false,
      // Confirmed for the counts the owner saw; a wider gap needs a new answer.
      guestWarningConfirmed:
        guestWarning &&
        match.confirmedGuests !== null &&
        room.maxGuests! <= match.confirmedGuests.channel &&
        vayada!.maxGuests! >= match.confirmedGuests.room,
      // Confirmed for the rate at that offer with those meals: an offer's meals can change in place.
      mealWarningConfirmed:
        mealWarning &&
        now.every(
          (rate) =>
            rate.assumedMeal === null ||
            (rate.offerId === placedOn(rate.externalRateId) &&
              rate.assumedMeal === placed.get(rate.externalRateId)?.confirmedMeal),
        ),
    };
  });
  const complete =
    matches.length > 0 &&
    matches.every(
      (match) =>
        match.decided &&
        !match.outdated &&
        (match.roomTypeId === null ||
          (rooms.has(match.roomTypeId) && match.rates.some((rate) => rate.offerId !== null))) &&
        (!match.guestWarning || match.guestWarningConfirmed) &&
        (!match.mealWarning || match.mealWarningConfirmed),
    );
  return { matches, complete };
}

/** The channel's rooms, the hotel's, and the matches between them as they stand now. */
async function readMatches(db: Db, propertyId: string, ota: ChannelManagerOta) {
  // One after the other: `db` is one transaction's client.
  const channelRooms = (await readSelfServeChannelRooms(db, propertyId, ota)).map(channelRoomView);
  const vayadaRooms = await readVayadaRooms(db, propertyId);
  const stored = await readSelfServeMatches(db, propertyId, ota);
  const roomTypes = await db.query<{ id: string }>(
    "SELECT id::text AS id FROM pms.room_types WHERE property_id = $1::uuid",
    [propertyId],
  );
  // A match to a room type deleted since (nothing references it) is no choice any more: undecided. A room
  // type that is still there but can't be sold stays decided, so the screen can say why it needs a new one.
  const existing = new Set(roomTypes.rows.map((room) => room.id));
  const current = stored.filter(
    (match) => match.roomTypeId === null || existing.has(match.roomTypeId),
  );
  return { channelRooms, vayadaRooms, stored, ...matchesOf(channelRooms, vayadaRooms, current) };
}

/**
 * Whether the saved matches can go to Channex, for the go-live check: whole and up to date (GET matching's
 * `complete`), and with at least one room that sells. In the caller's transaction.
 */
export async function selfServeMatchesReady(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<"ready" | "matches_incomplete" | "nothing_to_sell"> {
  const { complete, matches } = await readMatches(db, propertyId, ota);
  if (!complete) return "matches_incomplete";
  return matches.some((match) => match.roomTypeId !== null) ? "ready" : "nothing_to_sell";
}

async function matchingAnswer(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
  channel: ChannelState & { roomsReadAt: Date },
): Promise<SelfServeMatching> {
  const { channelRooms, vayadaRooms, stored, matches, complete } = await readMatches(
    db,
    propertyId,
    ota,
  );
  const closed = ota === "booking_com" ? closedOnChannel(channel, stored) : new Set<string>();
  return {
    ota,
    markupPercent: markupText(channel.markupPercent),
    channelRooms: channelRooms.map((room) => ({
      ...room,
      rates: room.rates.map((rate) => ({
        ...rate,
        // A derived rate may not take "no sales" on Booking.com: the safe side is to say it may sell.
        closedOnChannel:
          !rate.readonly && closed.has(rateKey(room.externalRoomId, rate.externalRateId)),
      })),
    })),
    vayadaRooms,
    matches,
    complete,
    roomsReadAt: channel.roomsReadAt.toISOString(),
  };
}

type Refusal = Readonly<{
  status: 409;
  body: Readonly<{ code: SelfServeMatchingRefusal; externalRoomIds?: readonly string[] }>;
}>;
const refusal = (code: SelfServeMatchingRefusal, externalRoomIds?: readonly string[]): Refusal => ({
  status: 409,
  body: externalRoomIds ? { code, externalRoomIds: [...new Set(externalRoomIds)] } : { code },
});

/**
 * Checks a whole set against the channel's rooms and the hotel's sellable rooms, in the contract's order
 * of refusals, and places the rates. The caller holds the channel's row locked.
 */
export function checkMatchingUpdate(
  update: SelfServeMatchingUpdate,
  channelRooms: readonly SelfServeChannelRoom[],
  vayadaRooms: readonly SelfServeVayadaRoom[],
): Refusal | { matches: SelfServeStoredMatch[]; markupPercent: string } {
  const markupPercent = markupValue(update.markupPercent);
  if (markupPercent === null) return refusal("markup_invalid");
  const named = new Map<string, number>();
  for (const room of update.rooms)
    named.set(room.externalRoomId, (named.get(room.externalRoomId) ?? 0) + 1);
  const known = new Set(channelRooms.map((room) => room.externalRoomId));
  const incomplete = [
    ...channelRooms
      .filter((room) => named.get(room.externalRoomId) !== 1)
      .map((room) => room.externalRoomId),
    ...[...named.keys()].filter((id) => !known.has(id)),
  ];
  if (incomplete.length) return refusal("matches_incomplete", incomplete);
  const choices = new Map(update.rooms.map((room) => [room.externalRoomId, room]));
  const rooms = new Map(vayadaRooms.map((room) => [room.roomTypeId, room]));
  const chosen = channelRooms.map((room) => {
    const choice = choices.get(room.externalRoomId)!;
    return { room, choice, vayada: choice.roomTypeId ? rooms.get(choice.roomTypeId) : null };
  });
  const notSellable = chosen.filter((row) => row.vayada === undefined);
  if (notSellable.length)
    return refusal(
      "room_not_sellable",
      notSellable.map((row) => row.room.externalRoomId),
    );
  const placed = chosen.map((row) => ({
    ...row,
    rates: placements(row.room, row.vayada ?? null),
    warning: selfServeGuestWarning(row.room, row.vayada ?? null),
  }));
  const unplaced = placed.filter(
    (row) => row.vayada && !row.rates.some((rate) => rate.offerId !== null),
  );
  if (unplaced.length)
    return refusal(
      "no_rate_placed",
      unplaced.map((row) => row.room.externalRoomId),
    );
  const unconfirmed = placed.filter(
    ({ warning, choice, room, vayada }) =>
      warning &&
      !(
        choice.confirmGuests?.channel === room.maxGuests &&
        choice.confirmGuests?.room === vayada?.maxGuests
      ),
  );
  if (unconfirmed.length)
    return refusal(
      "guest_warning_unconfirmed",
      unconfirmed.map((row) => row.room.externalRoomId),
    );
  // The owner's word counts for the price it was given on: this rate, at this offer, with these meals.
  const unconfirmedMeals = placed.filter((row) =>
    row.rates.some(
      (rate) =>
        rate.assumedMeal !== null &&
        !row.choice.confirmMeals?.some(
          (confirmed) =>
            confirmed.externalRateId === rate.externalRateId &&
            confirmed.offerId === rate.offerId &&
            confirmed.meal === rate.assumedMeal,
        ),
    ),
  );
  if (unconfirmedMeals.length)
    return refusal(
      "meals_unconfirmed",
      unconfirmedMeals.map((row) => row.room.externalRoomId),
    );
  return {
    markupPercent,
    matches: placed.map((row) => ({
      externalRoomId: row.room.externalRoomId,
      roomTypeId: row.choice.roomTypeId,
      confirmedGuests: row.warning
        ? { channel: row.room.maxGuests!, room: row.vayada!.maxGuests! }
        : null,
      rates: row.rates.map(({ externalRateId, offerId, assumedMeal }) => ({
        externalRateId,
        offerId,
        confirmedMeal: assumedMeal,
      })),
    })),
  };
}

async function readChannelState(
  db: Db,
  propertyId: string,
  ota: ChannelManagerOta,
): Promise<ChannelState | null> {
  const { rows } = await db.query<ChannelState>(
    `SELECT phase, markup_percent::text AS "markupPercent", rooms_read_at AS "roomsReadAt", applied,
            closed_on_channel AS "closedOnChannel"
       FROM pms.channex_self_serve_channels WHERE property_id = $1::uuid AND ota = $2`,
    [propertyId, ota],
  );
  return rows[0] ?? null;
}

export function createChannexSelfServeMatching(
  dependencies: Readonly<{ pool: pg.Pool }>,
): NonNullable<ChannexSelfServeChannelsPort["matching"]> {
  const { pool } = dependencies;
  return {
    async read(propertyId, ota): Promise<SelfServeAnswer<SelfServeMatching>> {
      const client = await pool.connect();
      try {
        // One snapshot: a save in another tab can't mix its markup with the old matches.
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const channel = await readChannelState(client, propertyId, ota);
        const answer: SelfServeAnswer<SelfServeMatching> = connected(channel)
          ? { status: 200, body: await matchingAnswer(client, propertyId, ota, channel) }
          : refusal("not_connected");
        await client.query("COMMIT");
        return answer;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    /** Owner only, pilot only (the route checks both, and the body's shape). */
    async save(
      context: RequestContext,
      propertyId: string,
      ota: ChannelManagerOta,
      update: SelfServeMatchingUpdate,
    ): Promise<SelfServeAnswer<SelfServeMatching>> {
      const actor = context.actor.internalUserId;
      if (!actor) throw new Error("Saving self-serve matches needs a signed-in user");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const refuse = async (answer: Refusal) => {
          await client.query("ROLLBACK");
          return answer;
        };
        const channel = await lockSelfServeChannel(client, propertyId, ota);
        if (!connected(channel)) return await refuse(refusal("not_connected"));
        if (BUSY.has(channel.phase)) return await refuse(refusal("channel_busy"));
        if (markupValue(update.markupPercent) === null)
          return await refuse(refusal("markup_invalid"));
        // The screen matched the rooms it read: rooms read again since may differ.
        if (Date.parse(update.roomsReadAt) !== channel.roomsReadAt.getTime())
          return await refuse(refusal("channel_rooms_changed"));
        const channelRooms = await readSelfServeChannelRooms(client, propertyId, ota);
        const vayadaRooms = await readVayadaRooms(client, propertyId);
        const views = channelRooms.map(channelRoomView);
        const checked = checkMatchingUpdate(update, views, vayadaRooms);
        if ("status" in checked) return await refuse(checked);
        await replaceSelfServeMatches(client, {
          propertyId,
          ota,
          markupPercent: checked.markupPercent,
          savedBy: actor,
          matches: checked.matches,
        });
        const rates = checked.matches.flatMap((match) => match.rates);
        await audit(client, propertyId, ota, actor, {
          ota,
          markupPercent: markupText(checked.markupPercent),
          rooms: checked.matches.length,
          matched: checked.matches.filter((match) => match.roomTypeId !== null).length,
          notSold: checked.matches.filter((match) => match.roomTypeId === null).length,
          // How well the names were read, for the first hotels: counts only, no titles. Not sold counts the
          // matched rooms; unreadable counts every room, as an owner may give one up because of it.
          ratesSold: rates.filter((rate) => rate.offerId && !rate.confirmedMeal).length,
          ratesConfirmed: rates.filter((rate) => rate.confirmedMeal).length,
          ratesNotSold: rates.filter((rate) => !rate.offerId).length,
          ratesUnreadable: views.flatMap((room) =>
            room.rates.filter(
              ({ says }) => says.meal === "unclear" || says.cancellation === "unclear",
            ),
          ).length,
          // What the owner vouched for: the rates that include no more than these meals, and their offers.
          confirmedMeals: checked.matches.flatMap((match) =>
            match.rates
              .filter((rate) => rate.confirmedMeal !== null)
              .map((rate) => ({ externalRoomId: match.externalRoomId, ...rate })),
          ),
        });
        const body = await matchingAnswer(client, propertyId, ota, {
          ...channel,
          markupPercent: checked.markupPercent,
        });
        await client.query("COMMIT");
        return { status: 200, body };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

async function audit(
  client: Db,
  propertyId: string,
  ota: ChannelManagerOta,
  actor: string,
  payload: Record<string, unknown>,
) {
  const action = "pms.channex.self_serve.matches_saved";
  await client.query(
    `INSERT INTO platform.product_audit_events(audit_key, product, action, occurred_at,
       tenant_scope, property_id, actor_type, actor_user_id, target_resource_product,
       target_resource_type, target_resource_id, redacted_payload)
     VALUES ($1, 'pms', $2, clock_timestamp(), 'property', $3::uuid, 'user', $4::uuid, 'pms',
       'channex_self_serve_channel', $5, $6::jsonb)`,
    [
      `${action}:${propertyId}:${randomUUID()}`,
      action,
      propertyId,
      actor,
      `${propertyId}:${ota}`,
      JSON.stringify(payload),
    ],
  );
}
