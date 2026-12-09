// The Undo of an AI bulk price change (VAY-2641): it puts back exactly the prices and minimum
// stays the change set, and only where they are still as the change left them. Pure: from the
// published prices the change started from (its base revision), the ones it published (its own
// revision) and the ones published now, it works out the prices to publish and which cells it put
// back or left as they are now (a person or another change set them since).
//
// - A cell is one night of one rate's own price (calendar.dates) or own rules (restrictions.dates)
//   that the change made differ from the base. Linked rates follow their parent and are no cells.
// - A cell still as the change left it goes back to the base: the base's own entry for the night,
//   or none (the night's price comes from its season, month or base price again).
// - A cell changed since, or a room type or rate that is gone, stays as it is now and is reported.
import {
  projectParsedReplacementRoomNight,
  type PricingConfiguration,
  type PricingOffer,
} from "@vayada/domain-pms";

import { rulesOn } from "./pricingBulkChange.js";

export type PricingBulkChangeUndoCell = Readonly<{
  roomTypeId: string;
  offerId: string;
  date: string;
  /** "price": the night's own price; "min_stay": the night's own rules (its minimum stay). */
  kind: "price" | "min_stay";
}>;

/** A cell the Undo left as it is, with what it is now (VAY-2641 design: the list of those). */
export type PricingBulkChangeUndoKept = PricingBulkChangeUndoCell &
  Readonly<{
    /** "price": the night's price now at the room's full adult count, as the card shows prices. */
    nowMinor?: string;
    /** "min_stay": the night's minimum stay now. */
    nowNights?: number;
  }>;

export type PricingBulkChangeUndoPlan = Readonly<{
  /** The rooms published now, with every cell put back that could be. */
  rooms: readonly PricingConfiguration[];
  restored: readonly PricingBulkChangeUndoCell[];
  kept: readonly PricingBulkChangeUndoCell[];
}>;

type DatedEntry = Readonly<{ date: string }>;

/** JSON with every object's keys sorted: two entries are the same when their text is. */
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
const same = (a: unknown, b: unknown) => sortedJson(a) === sortedJson(b);

function priceDates(offer: PricingOffer | undefined): readonly DatedEntry[] | null {
  return offer?.price.kind === "independent" ? offer.price.calendar.dates : null;
}
function ruleDates(offer: PricingOffer | undefined): readonly DatedEntry[] | null {
  return offer?.restrictions.kind === "own" ? offer.restrictions.dates : null;
}
const byDate = (entries: readonly DatedEntry[] | null) =>
  new Map((entries ?? []).map((entry) => [entry.date, entry] as const));

/** The nights whose entry the change made differ from its base. */
function changedNights(
  base: readonly DatedEntry[] | null,
  changed: readonly DatedEntry[] | null,
): string[] {
  const before = byDate(base);
  const after = byDate(changed);
  const nights = new Set([...before.keys(), ...after.keys()]);
  return [...nights].filter((date) => !same(before.get(date), after.get(date))).sort();
}

/**
 * One list of dated entries put back: for each night the change made, when the entry now is the
 * change's, the base's entry (or none). Returns the new list and the nights put back or kept.
 */
function restoreDates(
  base: readonly DatedEntry[] | null,
  changed: readonly DatedEntry[] | null,
  current: readonly DatedEntry[],
): { dates: DatedEntry[]; restored: string[]; kept: string[] } {
  const before = byDate(base);
  const after = byDate(changed);
  const now = new Map(current.map((entry) => [entry.date, entry] as const));
  const restored: string[] = [];
  const kept: string[] = [];
  for (const date of changedNights(base, changed)) {
    if (!same(now.get(date), after.get(date))) {
      kept.push(date);
      continue;
    }
    const back = before.get(date);
    if (back) now.set(date, back);
    else now.delete(date);
    restored.push(date);
  }
  const dates = [...now.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { dates, restored, kept };
}

export function planPricingBulkChangeUndo(
  base: readonly PricingConfiguration[],
  changed: readonly PricingConfiguration[],
  current: readonly PricingConfiguration[],
): PricingBulkChangeUndoPlan {
  const restored: PricingBulkChangeUndoCell[] = [];
  const kept: PricingBulkChangeUndoCell[] = [];
  const rooms = current.map((room) => structuredClone(room) as PricingConfiguration);
  const roomNow = new Map(rooms.map((room) => [room.roomTypeId.toLowerCase(), room] as const));
  const roomBefore = new Map(base.map((room) => [room.roomTypeId.toLowerCase(), room] as const));
  for (const after of changed) {
    const key = after.roomTypeId.toLowerCase();
    const before = roomBefore.get(key);
    const now = roomNow.get(key);
    for (const offer of after.offers) {
      const offerBefore = before?.offers.find((each) => each.id === offer.id);
      const offerNow = now?.offers.find((each) => each.id === offer.id);
      const cell = (date: string, kind: PricingBulkChangeUndoCell["kind"]) => ({
        roomTypeId: after.roomTypeId,
        offerId: offer.id,
        date,
        kind,
      });
      for (const [kind, of] of [
        ["price", priceDates],
        ["min_stay", ruleDates],
      ] as const) {
        const nights = changedNights(of(offerBefore), of(offer));
        if (nights.length === 0) continue;
        const nowDates = of(offerNow);
        // The room type or the rate is gone, or no longer keeps its own prices or rules.
        if (!offerNow || !nowDates) {
          kept.push(...nights.map((date) => cell(date, kind)));
          continue;
        }
        const result = restoreDates(of(offerBefore), of(offer), nowDates);
        restored.push(...result.restored.map((date) => cell(date, kind)));
        kept.push(...result.kept.map((date) => cell(date, kind)));
        // The rooms are clones of the ones published now: write the restored list in place.
        if (kind === "price" && offerNow.price.kind === "independent") {
          (offerNow.price.calendar as unknown as { dates: unknown[] }).dates = result.dates;
        } else if (kind === "min_stay" && offerNow.restrictions.kind === "own") {
          (offerNow.restrictions as unknown as { dates: unknown[] }).dates = result.dates;
        }
      }
    }
  }
  return { rooms, restored, kept };
}

/**
 * After an Undo was saved: each cell the change set, put back (its entry is the base's again) or
 * kept (it is something else: changed since). Counts the same on a retry as the first time.
 */
export function pricingBulkChangeUndoOutcome(
  base: readonly PricingConfiguration[],
  changed: readonly PricingConfiguration[],
  after: readonly PricingConfiguration[],
): { restored: PricingBulkChangeUndoCell[]; kept: PricingBulkChangeUndoCell[] } {
  const restored: PricingBulkChangeUndoCell[] = [];
  const kept: PricingBulkChangeUndoCell[] = [];
  const roomAfter = new Map(after.map((room) => [room.roomTypeId.toLowerCase(), room] as const));
  const roomBefore = new Map(base.map((room) => [room.roomTypeId.toLowerCase(), room] as const));
  for (const room of changed) {
    const key = room.roomTypeId.toLowerCase();
    for (const offer of room.offers) {
      const offerBefore = roomBefore.get(key)?.offers.find((each) => each.id === offer.id);
      const offerAfter = roomAfter.get(key)?.offers.find((each) => each.id === offer.id);
      for (const [kind, of] of [
        ["price", priceDates],
        ["min_stay", ruleDates],
      ] as const) {
        const before = byDate(of(offerBefore));
        const now = offerAfter ? of(offerAfter) : null;
        const nowByDate = byDate(now);
        for (const date of changedNights(of(offerBefore), of(offer))) {
          const cell = { roomTypeId: room.roomTypeId, offerId: offer.id, date, kind };
          if (now && same(nowByDate.get(date), before.get(date))) restored.push(cell);
          else kept.push(cell);
        }
      }
    }
  }
  return { restored, kept };
}

/**
 * What each kept cell is now, in `rooms` (the prices the Undo published): absent where the room
 * type or rate is gone, or the night has no price or rules of its own kind.
 */
export function pricingBulkChangeUndoKeptNow(
  rooms: readonly PricingConfiguration[],
  cells: readonly PricingBulkChangeUndoCell[],
): PricingBulkChangeUndoKept[] {
  const byRoom = new Map(rooms.map((room) => [room.roomTypeId.toLowerCase(), room] as const));
  return cells.map((cell) => {
    const room = byRoom.get(cell.roomTypeId.toLowerCase());
    const offer = room?.offers.find((each) => each.id === cell.offerId);
    if (!room || !offer) return { ...cell };
    if (cell.kind === "min_stay") {
      return offer.restrictions.kind === "own"
        ? { ...cell, nowNights: rulesOn(offer.restrictions, cell.date).minArrivalNights }
        : { ...cell };
    }
    const night = projectParsedReplacementRoomNight(room, {
      propertyId: room.propertyId,
      roomTypeId: room.roomTypeId,
      offerId: offer.id,
      expectedRevision: room.revision,
      expectedTermsRevisions: Object.fromEntries(room.offers.map((o) => [o.id, o.termsRevision])),
      guests: { adults: room.capacity.adults, childAgesAtCheckIn: [] },
      date: cell.date,
    });
    return night.kind === "projected" ? { ...cell, nowMinor: night.night.roomMinor } : { ...cell };
  });
}
