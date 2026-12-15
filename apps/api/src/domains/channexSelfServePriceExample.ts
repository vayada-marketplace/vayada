/**
 * VAY-2657 (self-serve part 4, screen 5): the go-live check's price example, and the lowest price that
 * would go out (Booking.com refuses prices below a minimum). It only reads, in the caller's transaction;
 * the check stores what it returns.
 *
 * The prices come from the calculation that sends them (`computeChannexOfferDesiredAri`), so the hotel's own
 * price here is the one Channex gets. Channex then adds the channel's markup itself. It doesn't document
 * how it rounds, and no read shows the result: where the exact price needs no rounding ours is the
 * channel's, otherwise it can be one step off (`channelPriceExact`).
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { pricingAmountStep, pricingCurrencyScale } from "@vayada/domain-pms";
import type {
  ChannelManagerOta,
  SelfServeGoLiveCheck,
  SelfServeLowestPrice,
} from "@vayada/domain-pms-channex";
import type pg from "pg";

import { computeChannexOfferDesiredAri } from "./channexOfferDesiredAri.js";
import {
  readSelfServeChannel,
  readSelfServeChannelRooms,
  readSelfServeMatches,
} from "./channexSelfServeChannels.js";
import { pricingDecimalMinor } from "./pricingDecimalMinor.js";
import { readCurrentPricingSnapshot } from "./replacementPricingSnapshot.js";

type Db = Pick<pg.Pool | pg.PoolClient, "query">;

/** The contract's example, without the channel's currency: that is the check's to fill in. */
export type SelfServePriceExample = Omit<
  NonNullable<SelfServeGoLiveCheck["priceExample"]>,
  "channelCurrency"
>;
/** A matched offer that would go live without a price: the check must not pass over it. */
export type SelfServeSkippedOffer = Readonly<{
  offerTargetId: string;
  roomTypeName: string;
  /** `computeChannexOfferDesiredAri`'s code, or ours: `not_published`, `rate_unavailable` (Channex has no
   * rate for it), `no_priced_night`. */
  reason: string;
}>;

type Night = Readonly<{
  date: string;
  stopSell: boolean;
  rates: readonly Readonly<{ occupancy: number; rate: string }>[];
}>;
/** One matched offer with the nights that have a price, in the order of the channel's rooms and rates. */
export type SelfServePricedOffer = Readonly<{
  roomTypeId: string;
  roomTypeName: string;
  nights: readonly Night[];
}>;

/** "15" or "12.5" percent on a price, in minor units: no floats, rounded half up to the currency's price step. */
export function channelPriceMinor(
  priceMinor: bigint,
  markupPercent: string,
  currency: string,
): { minor: bigint; exact: boolean } {
  const [whole, decimals = ""] = markupPercent.split(".");
  const basisPoints = BigInt(whole! + decimals.padEnd(2, "0"));
  const step = 10000n * BigInt(pricingAmountStep(currency));
  const raised = priceMinor * (10000n + basisPoints);
  return {
    minor: ((2n * raised + step) / (2n * step)) * BigInt(pricingAmountStep(currency)),
    exact: raised % step === 0n,
  };
}

/** Both answers from the offers' nights. `free` says whether a room of that type is free on a night. */
export function pickSelfServePrices(input: {
  offers: readonly SelfServePricedOffer[];
  free: (roomTypeId: string, date: string) => boolean;
  /** The hotel's date: the example is from the night after it, the lowest price from it. */
  today: string;
  currency: string;
  markupPercent: string;
}): { example: SelfServePriceExample | null; lowest: SelfServeLowestPrice | null } {
  const { offers, free, today, currency, markupPercent } = input;
  const scale = pricingCurrencyScale(currency);
  if (scale === null) return { example: null, lowest: null };
  // A currency priced in whole units shows none of its decimals (IDR).
  const unit = 10n ** BigInt(scale);
  const decimals = BigInt(pricingAmountStep(currency)) === unit ? 0 : scale;
  const minorOf = (rate: string) => BigInt(pricingDecimalMinor(rate, scale)!);
  const text = (minor: bigint) =>
    decimals === 0
      ? String(minor / unit)
      : `${minor / unit}.${String(minor % unit).padStart(scale, "0")}`;

  let example: SelfServePriceExample | null = null;
  let lowest: { minor: bigint; found: SelfServeLowestPrice } | null = null;
  for (const { roomTypeId, roomTypeName, nights } of offers)
    for (const { date, stopSell, rates } of nights) {
      if (date < today) continue;
      if (!example && !stopSell && date > today && free(roomTypeId, date)) {
        // Two adults, or as many as the room takes.
        const { occupancy, rate } = rates.find((one) => one.occupancy === 2) ?? rates.at(-1)!;
        const price = minorOf(rate);
        const channel = channelPriceMinor(price, markupPercent, currency);
        example = {
          roomTypeName,
          date,
          currency,
          adults: occupancy,
          price: text(price),
          channelPrice: text(channel.minor),
          channelPriceExact: channel.exact,
          markupPercent,
        };
      }
      // Every price that goes out counts here: a sold-out night's and a closed night's do too.
      for (const { occupancy, rate } of rates) {
        const { minor } = channelPriceMinor(minorOf(rate), markupPercent, currency);
        if (lowest && minor >= lowest.minor) continue;
        lowest = {
          minor,
          found: { price: text(minor), currency, date, roomTypeName, adults: occupancy },
        };
      }
    }
  return { example, lowest: lowest?.found ?? null };
}

/**
 * The example: the first matched room in the channel's order, at its first rate with an offer, on the first
 * night from tomorrow that has a price, isn't closed and has a free room; else the next rate or room.
 * The lowest: over all matched rates, guest counts and nights that would be sent, also sold out or closed.
 * Null: there is none.
 * Skipped: every matched offer without a price to send. All from the published prices, as the send's are.
 */
export async function readSelfServePriceExample(
  db: Db,
  { propertyId, ota, now }: { propertyId: string; ota: ChannelManagerOta; now: Date },
): Promise<{
  example: SelfServePriceExample | null;
  lowest: SelfServeLowestPrice | null;
  skipped: readonly SelfServeSkippedOffer[];
}> {
  // One after the other: `db` is one transaction's client.
  const channel = await readSelfServeChannel(db, propertyId, ota);
  const snapshot = await readCurrentPricingSnapshot(db, propertyId);

  // The placed offers in the channel's order, each once: rates and rooms can share one.
  const matches = new Map(
    (await readSelfServeMatches(db, propertyId, ota)).map((match) => [match.externalRoomId, match]),
  );
  const placed = new Set<string>();
  for (const room of await readSelfServeChannelRooms(db, propertyId, ota)) {
    const match = matches.get(room.externalRoomId);
    if (!match?.roomTypeId) continue;
    const offers = new Map(match.rates.map((rate) => [rate.externalRateId, rate.offerId]));
    for (const { externalRateId } of room.rates) {
      const offerId = offers.get(externalRateId);
      if (offerId) placed.add(offerId);
    }
  }
  if (placed.size === 0) return { example: null, lowest: null, skipped: [] };

  const targets = await db.query<{
    id: string;
    roomTypeId: string;
    roomTypeName: string;
    offerId: string;
    externalPropertyId: string | null;
    externalRatePlanId: string | null;
  }>(
    `SELECT target.id::text AS id, target.room_type_id::text AS "roomTypeId", room.name AS "roomTypeName",
            target.offer_id AS "offerId", version.external_property_id AS "externalPropertyId",
            version.external_rate_plan_id AS "externalRatePlanId"
       FROM pms.channex_offer_targets target
       LEFT JOIN pms.channex_offer_target_versions version
         ON version.target_id = target.id AND version.version = target.active_version
       JOIN pms.room_types room ON room.id = target.room_type_id
      WHERE target.property_id = $1::uuid AND target.id = ANY($2::uuid[])`,
    [propertyId, [...placed]],
  );
  const terms = await db.query<{ roomTypeId: string; offerId: string; revision: string }>(
    `SELECT room_type_id::text AS "roomTypeId", offer_id AS "offerId", revision::text AS revision
       FROM booking.pricing_v2_offer_term_heads WHERE property_id = $1::uuid`,
    [propertyId],
  );
  const location = await db.query<{ timeZone: string | null }>(
    `SELECT timezone AS "timeZone" FROM hotel_catalog.property_locations WHERE property_id = $1::uuid`,
    [propertyId],
  );
  const targetOf = new Map(targets.rows.map((target) => [target.id, target]));
  let window: { today: string; through: string } | null = null;
  const offers: SelfServePricedOffer[] = [];
  const skipped: SelfServeSkippedOffer[] = [];
  for (const id of placed) {
    // Targets are never deleted (a trigger refuses it), so each placement has its own.
    const target = targetOf.get(id)!;
    const { roomTypeId, roomTypeName, offerId, externalPropertyId, externalRatePlanId } = target;
    const skip = (reason: string) => skipped.push({ offerTargetId: id, roomTypeName, reason });
    if (!snapshot) {
      skip("not_published");
      continue;
    }
    if (!externalPropertyId || !externalRatePlanId) {
      skip("rate_unavailable");
      continue;
    }
    // One offer's nights take up to 40 ms: other requests get their turn in between.
    await nextTurn();
    const desired = computeChannexOfferDesiredAri({
      room: snapshot.rooms.find((room) => room.roomTypeId === roomTypeId),
      propertyId,
      roomTypeId,
      offerId,
      identity: { externalPropertyId, externalRatePlanId },
      expectedRevision: snapshot.revision,
      expectedTermsRevisions: Object.fromEntries(
        terms.rows
          .filter((one) => one.roomTypeId === roomTypeId)
          .map((one) => [one.offerId, one.revision]),
      ),
      // Offers are closed in Channex until the channel goes live; these are the prices it goes live with.
      salesState: "open",
      timeZone: location.rows[0]?.timeZone,
      now,
    });
    if (desired.kind !== "desired") {
      skip(desired.reason);
      continue;
    }
    const nights = desired.values.flatMap(({ date, value }) =>
      "rates" in value ? [{ date, stopSell: value.stop_sell, rates: value.rates }] : [],
    );
    if (nights.length === 0) {
      skip("no_priced_night");
      continue;
    }
    window = { today: desired.from, through: desired.through };
    offers.push({ roomTypeId, roomTypeName, nights });
  }
  if (!snapshot || !window) return { example: null, lowest: null, skipped };

  const free = await db.query<{ night: string }>(
    `SELECT room_type_id::text || ' ' || stay_date::text AS night FROM pms.inventory_days
      WHERE property_id = $1::uuid AND room_type_id = ANY($2::uuid[])
        AND stay_date > $3::date AND stay_date <= $4::date AND available_count > 0`,
    [
      propertyId,
      [...new Set(offers.map((offer) => offer.roomTypeId))],
      window.today,
      window.through,
    ],
  );
  const freeNights = new Set(free.rows.map((row) => row.night));
  return {
    ...pickSelfServePrices({
      offers,
      free: (roomTypeId, date) => freeNights.has(`${roomTypeId} ${date}`),
      today: window.today,
      currency: snapshot.currency,
      markupPercent: channel.markupPercent,
    }),
    skipped,
  };
}
