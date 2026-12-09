// One change across many prices (VAY-2526): "raise all rooms 15% for 20 Dec – 2 Jan, minimum 3
// nights". Pure: from the published room prices it works out the new ones and every price the
// change touches, so the card shows exactly what the route then publishes.
//
// - Each independent ("main") rate of the chosen room types gets its own price for each chosen
//   night: today's price for that night (season, month or base, with its weekday change) moved by
//   the change and rounded. Only these are rounded.
// - Linked rates keep their link and follow exactly (Non-refundable 10% below €161 is €144.90).
// - Left as they are, with the reason: nights that have passed, closed nights, nights with an own
//   price set by hand, and per-guest prices a weekday change makes impossible to move exactly.
// - A minimum stay goes on each rate that has its own restrictions, for arrivals on those nights;
//   its other rules for the night stay as they are.
// - The prices shown are for the room with as many adults as it takes; the largest move is
//   measured at every number of adults.
import { createHash } from "node:crypto";

import {
  parsePricingConfiguration,
  pricingAmountStep,
  pricingCurrencyScale,
  pricingDate,
  projectParsedReplacementRoomNight,
  type PricingAdjustment,
  type PricingCalendar,
  type PricingConfiguration,
  type PricingOffer,
  type PricingRestrictions,
  type RoomNightProjectionResult,
  type RoomPrice,
} from "@vayada/domain-pms";

type ProjectedNight = Extract<RoomNightProjectionResult, { kind: "projected" }>["night"];

export type PricingBulkChangeRequest = Readonly<{
  /** Every room type in the published prices when absent. */
  roomTypeIds?: readonly string[];
  /** The first and the last night, both changed. */
  from: string;
  through: string;
  /** 0 = Monday … 6 = Sunday; every day when absent. */
  weekdays?: readonly number[];
  change:
    | Readonly<{ kind: "percent"; basisPoints: number }>
    | Readonly<{ kind: "amount"; deltaMinor: string }>;
  /** "whole": the new main prices round to whole currency units (€207, not €207.00 + cents). */
  rounding: "none" | "whole";
  /** The minimum stay for arrivals on these nights. */
  minStayNights?: number;
}>;

export type PricingBulkChangeCell = Readonly<{
  roomTypeId: string;
  offerId: string;
  date: string;
  fromMinor: string;
  toMinor: string;
}>;
export type PricingBulkChangeKeptReason =
  | "passed"
  | "closed"
  | "own_price"
  /** Priced per guest with a weekday change, or per person with an amount change. */
  | "guest_pricing"
  /** The new price rounds to the old one. */
  | "same_price";
export type PricingBulkChangeKept = Readonly<{
  roomTypeId: string;
  offerId: string;
  date: string;
  reason: PricingBulkChangeKeptReason;
  priceMinor: string;
}>;
export type PricingBulkChangeMinStay = Readonly<{
  roomTypeId: string;
  offerId: string;
  date: string;
  fromNights: number;
  toNights: number;
}>;
export type PricingBulkChangePlan = Readonly<{
  /** Every published room, the changed ones with their new prices (same revision). */
  rooms: readonly PricingConfiguration[];
  /** The prices that change, per sold rate and night, in room, rate and night order. */
  prices: readonly PricingBulkChangeCell[];
  kept: readonly PricingBulkChangeKept[];
  minStay: readonly PricingBulkChangeMinStay[];
  /** The largest move of a changing price at any number of adults, in basis points (1500 = 15%).
   * A percentage counts as asked, and rounding to the unit asked for doesn't count past it. */
  maxMoveBasisPoints: number;
}>;
export type PricingBulkChangeProblem =
  | "invalid"
  | "unknown_room"
  /** Every chosen night has passed. */
  | "nights_passed"
  | "nothing_to_change"
  /** A price would drop to zero or below. */
  | "price_not_positive"
  /** A rate's maximum stay on a night is shorter than the minimum stay asked for. */
  | "max_stay_shorter";

export const PRICING_BULK_CHANGE_MAX_NIGHTS = 366;

/** JSON with every object's keys sorted: equal plans give equal text. */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${sortedJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * A plan's fingerprint (VAY-2641): what an AI change keeps of the prices and minimum stays it
 * planned, instead of every one of them (a change's stored request holds 16 KB, a 90-night change
 * across rooms is far more). The card and the route plan again from the same published revision
 * and compare it, so the person's Yes still publishes exactly the prices they saw.
 */
export function pricingBulkChangePlanSha256(
  plan: Pick<PricingBulkChangePlan, "prices" | "minStay">,
): string {
  return createHash("sha256")
    .update(sortedJson({ prices: plan.prices, minStay: plan.minStay }))
    .digest("hex");
}
const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_MINOR = /^-?(0|[1-9][0-9]{0,17})$/;

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends object ? Mutable<T[K]> : T[K] };
type Result =
  | { ok: true; plan: PricingBulkChangePlan }
  | { ok: false; problem: PricingBulkChangeProblem };

class Problem extends Error {
  constructor(readonly problem: PricingBulkChangeProblem) {
    super(problem);
  }
}

/** The request's shape alone (no prices needed); null when it is not a request. */
export function parsePricingBulkChangeRequest(value: unknown): PricingBulkChangeRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const allowed = new Set([
    "roomTypeIds",
    "from",
    "through",
    "weekdays",
    "change",
    "rounding",
    "minStayNights",
  ]);
  if (Object.keys(v).some((key) => !allowed.has(key))) return null;
  if (!pricingDate(v.from) || !pricingDate(v.through) || v.through < v.from) return null;
  if ((Date.parse(v.through) - Date.parse(v.from)) / DAY_MS + 1 > PRICING_BULK_CHANGE_MAX_NIGHTS)
    return null;
  if (
    v.roomTypeIds !== undefined &&
    (!Array.isArray(v.roomTypeIds) ||
      v.roomTypeIds.length === 0 ||
      v.roomTypeIds.length > 100 ||
      !v.roomTypeIds.every((id) => typeof id === "string" && UUID.test(id)) ||
      new Set(v.roomTypeIds.map((id: string) => id.toLowerCase())).size !== v.roomTypeIds.length)
  )
    return null;
  if (
    v.weekdays !== undefined &&
    (!Array.isArray(v.weekdays) ||
      v.weekdays.length === 0 ||
      !v.weekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) ||
      new Set(v.weekdays).size !== v.weekdays.length)
  )
    return null;
  if (v.rounding !== "none" && v.rounding !== "whole") return null;
  if (
    v.minStayNights !== undefined &&
    !(
      Number.isInteger(v.minStayNights) &&
      (v.minStayNights as number) >= 1 &&
      (v.minStayNights as number) <= 365
    )
  )
    return null;
  const change = v.change as Record<string, unknown> | null;
  if (!change || typeof change !== "object" || Array.isArray(change)) return null;
  if (change.kind === "percent") {
    if (
      Object.keys(change).length !== 2 ||
      !Number.isInteger(change.basisPoints) ||
      (change.basisPoints as number) <= -10000 ||
      (change.basisPoints as number) > 100000
    )
      return null;
  } else if (change.kind === "amount") {
    if (
      Object.keys(change).length !== 2 ||
      typeof change.deltaMinor !== "string" ||
      !SIGNED_MINOR.test(change.deltaMinor) ||
      change.deltaMinor === "-0"
    )
      return null;
  } else return null;
  return structuredClone(v) as PricingBulkChangeRequest;
}

/** The nights the request names, in order. */
export function pricingBulkChangeNights(request: PricingBulkChangeRequest): string[] {
  const nights: string[] = [];
  for (let time = Date.parse(request.from); time <= Date.parse(request.through); time += DAY_MS) {
    const weekday = (new Date(time).getUTCDay() + 6) % 7;
    if (!request.weekdays || request.weekdays.includes(weekday))
      nights.push(new Date(time).toISOString().slice(0, 10));
  }
  return nights;
}

/** The season, month or base price a calendar gives a night, as the calculator picks it. */
function sourcePrice(calendar: PricingCalendar, date: string): RoomPrice | null {
  const day = date.slice(5);
  const season = calendar.seasons.find((s) =>
    s.from <= s.through ? day >= s.from && day <= s.through : day >= s.from || day <= s.through,
  );
  const month = calendar.months.find((m) => m.month === Number(date.slice(5, 7)));
  return season?.price ?? month?.price ?? calendar.base;
}

/** A night's own rules: its date's, else its season's, else the rate's. */
export function rulesOn(
  restrictions: Extract<PricingOffer["restrictions"], { kind: "own" }>,
  date: string,
) {
  const day = date.slice(5);
  return (
    restrictions.dates.find((r) => r.date === date)?.rules ??
    restrictions.seasons.find((s) =>
      s.from <= s.through ? day >= s.from && day <= s.through : day >= s.from || day <= s.through,
    )?.rules ??
    restrictions.rules
  );
}

export function planPricingBulkChange(
  published: readonly PricingConfiguration[],
  request: PricingBulkChangeRequest,
  /** Today on the property's calendar (YYYY-MM-DD). */
  today: string,
): Result {
  try {
    return { ok: true, plan: plan(published, request, today) };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.problem };
    throw error;
  }
}

function plan(
  published: readonly PricingConfiguration[],
  request: PricingBulkChangeRequest,
  today: string,
): PricingBulkChangePlan {
  if (!parsePricingBulkChangeRequest(request) || !pricingDate(today) || published.length === 0)
    throw new Problem("invalid");
  const currency = published[0]!.currency;
  const scale = pricingCurrencyScale(currency);
  if (scale === null || published.some((room) => room.currency !== currency))
    throw new Problem("invalid");
  const step = BigInt(pricingAmountStep(currency));
  const unit = request.rounding === "whole" ? 10n ** BigInt(scale) : step;
  if (unit % step !== 0n) throw new Problem("invalid");
  const wanted = request.roomTypeIds?.map((id) => id.toLowerCase());
  if (wanted?.some((id) => !published.some((room) => room.roomTypeId.toLowerCase() === id)))
    throw new Problem("unknown_room");

  const nights = pricingBulkChangeNights(request);
  if (nights.length === 0) throw new Problem("nothing_to_change");
  const open = nights.filter((night) => night >= today);
  if (open.length === 0) throw new Problem("nights_passed");

  // Half-up to the rounding unit, away from zero for a negative amount (a guest-count delta).
  const roundTo = (numerator: bigint, denominator: bigint): bigint => {
    const negative = numerator < 0n;
    const magnitude = negative ? -numerator : numerator;
    const rounded = ((magnitude * 2n + denominator * unit) / (2n * denominator * unit)) * unit;
    return negative ? -rounded : rounded;
  };
  const change = request.change;
  const move = (amount: bigint): bigint =>
    change.kind === "percent"
      ? roundTo(amount * BigInt(10000 + change.basisPoints), 10000n)
      : roundTo(amount + BigInt(change.deltaMinor), 1n);
  const positive = (amount: bigint): string => {
    if (amount <= 0n) throw new Problem("price_not_positive");
    return amount.toString();
  };

  const rooms: PricingConfiguration[] = [];
  const prices: PricingBulkChangeCell[] = [];
  const kept: PricingBulkChangeKept[] = [];
  const minStay: PricingBulkChangeMinStay[] = [];
  let maxMoveBasisPoints = 0;

  for (const room of published) {
    if (wanted && !wanted.includes(room.roomTypeId.toLowerCase())) {
      rooms.push(room);
      continue;
    }
    const expectedTermsRevisions = Object.fromEntries(
      room.offers.map((o) => [o.id, o.termsRevision]),
    );
    const project = (
      config: PricingConfiguration,
      offerId: string,
      date: string,
      adults: number,
    ) => {
      const result = projectParsedReplacementRoomNight(config, {
        propertyId: config.propertyId,
        roomTypeId: config.roomTypeId,
        offerId,
        expectedRevision: config.revision,
        expectedTermsRevisions,
        guests: { adults, childAgesAtCheckIn: [] },
        date,
      });
      return result.kind === "projected" ? result.night : null;
    };
    const adultCounts = Array.from({ length: room.capacity.adults }, (_, i) => i + 1);
    const next = structuredClone(room) as Mutable<PricingConfiguration>;
    // Why a main rate's night was left as it is.
    const skipped = new Map<string, PricingBulkChangeKeptReason>();
    // The sold rates each main rate prices: itself when sold, and every sold rate linked to it.
    const offersById = new Map(room.offers.map((o) => [o.id, o]));
    const soldFollowers = new Map<string, string[]>();
    for (const offer of room.offers) {
      if (offer.sale === "not_sold") continue;
      let root: PricingOffer | undefined = offer;
      while (root?.price.kind === "linked") root = offersById.get(root.price.parentId);
      if (root) soldFollowers.set(root.id, [...(soldFollowers.get(root.id) ?? []), offer.id]);
    }

    for (const offer of next.offers) {
      if (offer.price.kind !== "independent") continue;
      const calendar = offer.price.calendar;
      for (const date of open) {
        if (calendar.dates.some((r) => r.date === date)) {
          skipped.set(`${offer.id}|${date}`, "own_price");
          continue;
        }
        const night = project(room, offer.id, date, 1);
        const source = sourcePrice(calendar as PricingCalendar, date);
        if (!night || !source) continue; // No price that night: nothing to move.
        // Closed only when no sold rate it prices can be booked that night: a linked rate with its
        // own rules may be open while the main rate is closed, and it follows the main price.
        const bookable = (soldFollowers.get(offer.id) ?? []).some((id) => {
          const follower = id === offer.id ? night : project(room, id, date, 1);
          return follower !== null && !follower.restrictions.stopSell;
        });
        if (!bookable) {
          skipped.set(`${offer.id}|${date}`, "closed");
          continue;
        }
        const weekday = night.sources.some((s) => s.kind === "weekday");
        const tariff = (adults: number) => {
          const projected = adults === 1 ? night : project(room, offer.id, date, adults);
          if (!projected) throw new Problem("invalid");
          return BigInt(projected.roomMinor);
        };
        const price = movedPrice(source, weekday, tariff);
        if (!price) {
          skipped.set(`${offer.id}|${date}`, "guest_pricing");
          continue;
        }
        // Never an own price that equals today's: it would only pin the night.
        const now: RoomPrice =
          source.mode === "flat"
            ? { mode: "flat", amountMinor: tariff(1).toString() }
            : source.mode === "occupancy"
              ? {
                  mode: "occupancy",
                  amountsMinor: source.amountsMinor.map((_, i) => tariff(i + 1).toString()),
                }
              : source;
        if (canonical(price) === canonical(now)) {
          skipped.set(`${offer.id}|${date}`, "same_price");
          continue;
        }
        calendar.dates.push({ date, price: price as Mutable<RoomPrice> });
      }
      calendar.dates.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    }

    if (request.minStayNights !== undefined) {
      const nightsWanted = request.minStayNights;
      for (const offer of next.offers) {
        const restrictions = offer.restrictions;
        if (restrictions.kind !== "own") continue;
        for (const date of open) {
          const rules: PricingRestrictions = rulesOn(restrictions, date);
          if (rules.minArrivalNights === nightsWanted) continue;
          if (rules.maxStayNights !== null && rules.maxStayNights < nightsWanted)
            throw new Problem("max_stay_shorter");
          const entry = { date, rules: { ...rules, minArrivalNights: nightsWanted } };
          const at = restrictions.dates.findIndex((r) => r.date === date);
          if (at >= 0) restrictions.dates[at] = entry;
          else restrictions.dates.push(entry);
          minStay.push({
            roomTypeId: room.roomTypeId,
            offerId: offer.id,
            date,
            fromNights: rules.minArrivalNights,
            toNights: nightsWanted,
          });
        }
        restrictions.dates.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      }
    }

    const changed = parsePricingConfiguration(next);
    if (!changed) throw new Problem("invalid");
    rooms.push(changed);

    // Every sold rate and night: changed (at any number of adults), or left as it is and why.
    // The cell shows the price at the room's full adult count.
    const shown = room.capacity.adults;
    for (const offer of room.offers) {
      if (offer.sale === "not_sold") continue;
      for (const date of nights) {
        const before = project(room, offer.id, date, shown);
        if (!before) continue;
        const cell = { roomTypeId: room.roomTypeId, offerId: offer.id, date };
        if (date < today) {
          kept.push({ ...cell, reason: "passed", priceMinor: before.roomMinor });
          continue;
        }
        const after = project(changed, offer.id, date, shown);
        if (!after) throw new Problem("invalid");
        let cellChanged = false;
        let cellMove = 0;
        for (const adults of adultCounts) {
          const was = adults === shown ? before : project(room, offer.id, date, adults);
          const now = adults === shown ? after : project(changed, offer.id, date, adults);
          if (!was && !now) continue;
          if (!was || !now) throw new Problem("invalid");
          if (was.roomMinor === now.roomMinor) continue;
          cellChanged = true;
          cellMove = Math.max(
            cellMove,
            moveBasisPoints(
              BigInt(was.roomMinor),
              BigInt(now.roomMinor),
              offer.price.kind === "independent",
            ),
          );
        }
        if (cellChanged) {
          prices.push({ ...cell, fromMinor: before.roomMinor, toMinor: after.roomMinor });
          maxMoveBasisPoints = Math.max(maxMoveBasisPoints, cellMove);
          continue;
        }
        kept.push({
          ...cell,
          reason: keptReason(room, offer, date, before, skipped),
          priceMinor: before.roomMinor,
        });
      }
    }
  }

  if (prices.length === 0 && minStay.length === 0) throw new Problem("nothing_to_change");
  return { rooms, prices, kept, minStay, maxMoveBasisPoints };

  /** How far one price moved, in basis points, rounded up. A percentage counts as asked (+15% is
   * 15%, whatever the rounding makes of it); past that, the move counts beyond what rounding can
   * add (the rounding unit, plus a step for linked rates). An amount counts at least as asked
   * against a main rate's price (a linked rate moves by its share of the amount). */
  function moveBasisPoints(from: bigint, to: bigint, main: boolean): number {
    const ceil = (moved: bigint) => Number((moved * 10000n + from - 1n) / from);
    const moved = to > from ? to - from : from - to;
    const slack = unit + step;
    const measured = ceil(moved > slack ? moved - slack : 0n);
    const asked =
      change.kind === "percent"
        ? Math.abs(change.basisPoints)
        : main
          ? ceil(BigInt(change.deltaMinor.replace(/^-/, "")))
          : 0;
    return Math.max(measured, asked);
  }

  /** The moved price of a main rate's night, or null when it can't be moved exactly. */
  function movedPrice(
    source: RoomPrice,
    weekday: boolean,
    tariff: (adults: number) => bigint,
  ): RoomPrice | null {
    if (source.mode === "flat") return { mode: "flat", amountMinor: positive(move(tariff(1))) };
    if (source.mode === "occupancy")
      return {
        mode: "occupancy",
        amountsMinor: source.amountsMinor.map((_, i) => positive(move(tariff(i + 1)))),
      };
    // A weekday change applies to the whole night, which a per-guest price can't carry exactly.
    if (weekday) return null;
    if (source.mode === "per_person")
      return change.kind === "percent"
        ? { mode: "per_person", unitMinor: positive(move(BigInt(source.unitMinor))) }
        : null;
    return {
      mode: "included_guests",
      baseGuests: source.baseGuests,
      baseMinor: positive(move(BigInt(source.baseMinor))),
      // A percentage moves each guest count's fixed extra too; an amount moves the base only.
      adjustments: source.adjustments.map(
        (adjustment): PricingAdjustment =>
          adjustment.kind === "fixed" && change.kind === "percent" && adjustment.deltaMinor !== "0"
            ? {
                kind: "fixed",
                deltaMinor: roundTo(
                  BigInt(adjustment.deltaMinor) * BigInt(10000 + change.basisPoints),
                  10000n,
                ).toString(),
              }
            : adjustment,
      ),
    };
  }
}

/** Why a sold rate's price stayed as it was on a night that has not passed. */
function keptReason(
  room: PricingConfiguration,
  offer: PricingOffer,
  date: string,
  before: ProjectedNight,
  skipped: ReadonlyMap<string, PricingBulkChangeKeptReason>,
): PricingBulkChangeKeptReason {
  if (before.restrictions.stopSell) return "closed";
  if (before.sources[0]?.kind === "date") return "own_price";
  // The main rate this one follows.
  const offers = new Map(room.offers.map((o) => [o.id, o]));
  let root: PricingOffer | undefined = offer;
  while (root?.price.kind === "linked") root = offers.get(root.price.parentId);
  return (root && skipped.get(`${root.id}|${date}`)) ?? "same_price";
}
