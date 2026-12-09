// The Undo of an AI bulk price change (VAY-2641): only the prices and minimum stays the change set,
// only where they are still as it left them; everything else stays as it is now.
import type { PricingConfiguration, PricingOffer } from "@vayada/domain-pms";
import { describe, expect, it } from "vitest";

import { GARDEN, pricedRoom, PRICES_TODAY, VILLA } from "../ai/actions/pricesChange.fixtures.js";
import { planPricingBulkChange, type PricingBulkChangeRequest } from "./pricingBulkChange.js";
import {
  planPricingBulkChangeUndo,
  pricingBulkChangeUndoKeptNow,
} from "./pricingBulkChangeUndo.js";

const P = "dddddddd-0000-4000-8000-000000000001";
const base = (): PricingConfiguration[] => [
  pricedRoom(P, GARDEN, "14000", { weekendMinor: "4000", own: { "2027-01-20": "22000" } }),
  pricedRoom(P, VILLA, "26000", { closed: ["2027-02-03"] }),
];
// 90 nights, both room types: +10%, and a minimum stay of 2 nights.
const quarter: PricingBulkChangeRequest = {
  from: "2027-01-01",
  through: "2027-03-31",
  change: { kind: "percent", basisPoints: 1000 },
  rounding: "whole",
  minStayNights: 2,
};
function changed(): { rooms: PricingConfiguration[]; prices: number; minStay: number } {
  const planned = planPricingBulkChange(base(), quarter, PRICES_TODAY);
  if (!planned.ok) throw new Error(planned.problem);
  return {
    rooms: planned.plan.rooms.map((room) => structuredClone(room) as PricingConfiguration),
    prices: planned.plan.prices.length,
    minStay: planned.plan.minStay.length,
  };
}
const flexOf = (room: PricingConfiguration) => room.offers.find((offer) => offer.id === "flex")!;
const priceDatesOf = (room: PricingConfiguration) =>
  (flexOf(room).price as Extract<PricingOffer["price"], { kind: "independent" }>).calendar.dates;
const ruleDatesOf = (room: PricingConfiguration) =>
  (flexOf(room).restrictions as Extract<PricingOffer["restrictions"], { kind: "own" }>).dates;

describe("planPricingBulkChangeUndo (VAY-2641)", () => {
  it("puts back every price and minimum stay the change set, when nobody changed them since", () => {
    const after = changed();
    // Each room's main rate: 89 or 90 new own prices, and a minimum stay on each night.
    expect(priceDatesOf(after.rooms[0]!)).toHaveLength(90);
    const undo = planPricingBulkChangeUndo(base(), after.rooms, after.rooms);
    expect(undo.kept).toEqual([]);
    // Garden: 89 nights (20 Jan keeps the own price it had); Pool Villa: 89 (3 Feb is closed).
    expect(undo.restored.filter((cell) => cell.kind === "price")).toHaveLength(89 + 89);
    expect(undo.restored.filter((cell) => cell.kind === "min_stay")).toHaveLength(after.minStay);
    // Exactly the prices and rules before the change.
    expect(undo.rooms).toEqual(base());
  });

  it("keeps a price someone changed since, and puts back the others", () => {
    const after = changed();
    const now = after.rooms.map((room) => structuredClone(room) as PricingConfiguration);
    // A person sets their own price on 15 Jan in the Garden Room's main rate.
    const gardenNow = now.find((room) => room.roomTypeId === GARDEN)!;
    const night = priceDatesOf(gardenNow).find((entry) => entry.date === "2027-01-15")!;
    (night as { price: unknown }).price = { mode: "flat", amountMinor: "19900" };
    // ... and the Pool Villa's minimum stay on 1 Mar back to 1 night.
    const villaNow = now.find((room) => room.roomTypeId === VILLA)!;
    const rule = ruleDatesOf(villaNow).find((entry) => entry.date === "2027-03-01")!;
    (rule as { rules: { minArrivalNights: number } }).rules.minArrivalNights = 1;

    const undo = planPricingBulkChangeUndo(base(), after.rooms, now);
    expect(undo.kept).toEqual([
      { roomTypeId: GARDEN, offerId: "flex", date: "2027-01-15", kind: "price" },
      { roomTypeId: VILLA, offerId: "flex", date: "2027-03-01", kind: "min_stay" },
    ]);
    const gardenBack = undo.rooms.find((room) => room.roomTypeId === GARDEN)!;
    // The person's price stays; every other night is its season or base price again, and the
    // own price from before the change is still there.
    expect(priceDatesOf(gardenBack)).toEqual([
      { date: "2027-01-15", price: { mode: "flat", amountMinor: "19900" } },
      { date: "2027-01-20", price: { mode: "flat", amountMinor: "22000" } },
    ]);
    const villaBack = undo.rooms.find((room) => room.roomTypeId === VILLA)!;
    expect(ruleDatesOf(villaBack).map((entry) => entry.date)).toEqual(["2027-02-03", "2027-03-01"]);
  });

  it("says what each kept price and minimum stay is now", () => {
    const after = changed();
    const now = after.rooms.map((room) => structuredClone(room) as PricingConfiguration);
    const gardenNow = now.find((room) => room.roomTypeId === GARDEN)!;
    const night = priceDatesOf(gardenNow).find((entry) => entry.date === "2027-01-15")!;
    (night as { price: unknown }).price = { mode: "flat", amountMinor: "19900" };
    const villaNow = now.find((room) => room.roomTypeId === VILLA)!;
    const rule = ruleDatesOf(villaNow).find((entry) => entry.date === "2027-03-01")!;
    (rule as { rules: { minArrivalNights: number } }).rules.minArrivalNights = 1;
    const undo = planPricingBulkChangeUndo(base(), after.rooms, now);
    const gone = { roomTypeId: P, offerId: "flex", date: "2027-01-16", kind: "price" } as const;
    expect(pricingBulkChangeUndoKeptNow(undo.rooms, [...undo.kept, gone])).toEqual([
      {
        roomTypeId: GARDEN,
        offerId: "flex",
        date: "2027-01-15",
        kind: "price",
        nowMinor: "19900",
      },
      { roomTypeId: VILLA, offerId: "flex", date: "2027-03-01", kind: "min_stay", nowNights: 1 },
      // A room type that is gone: nothing to say it is now.
      gone,
    ]);
  });

  it("keeps everything when every price changed since, and a room type that is gone", () => {
    const after = changed();
    // Someone published the Garden Room again from scratch, and the Pool Villa is gone.
    const now = [pricedRoom(P, GARDEN, "15000")];
    const undo = planPricingBulkChangeUndo(base(), after.rooms, now);
    expect(undo.restored).toEqual([]);
    expect(undo.kept.length).toBeGreaterThan(0);
    expect(undo.kept.every((cell) => cell.kind === "price" || cell.kind === "min_stay")).toBe(true);
    // The Garden Room keeps its own prices of now (none) and gains none back.
    expect(undo.rooms).toEqual(now);
  });

  it("leaves what the change didn't set exactly as it is now", () => {
    const after = changed();
    const now = after.rooms.map((room) => structuredClone(room) as PricingConfiguration);
    // A person adds an own price for a night outside the change.
    const calendar = (
      flexOf(now[0]!).price as Extract<PricingOffer["price"], { kind: "independent" }>
    ).calendar as unknown as { dates: unknown[] };
    calendar.dates = [
      ...calendar.dates,
      { date: "2027-05-01", price: { mode: "flat", amountMinor: "30000" } },
    ];
    const undo = planPricingBulkChangeUndo(base(), after.rooms, now);
    expect(undo.kept).toEqual([]);
    expect(priceDatesOf(undo.rooms[0]!).map((entry) => entry.date)).toEqual([
      "2027-01-20",
      "2027-05-01",
    ]);
  });
});
