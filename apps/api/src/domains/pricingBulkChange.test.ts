import type { PricingConfiguration, PricingOffer, RoomPrice } from "@vayada/domain-pms";
import { describe, expect, it } from "vitest";

import { AI_PRICE_LIMITS, aiPriceLimitBreaches } from "./aiPriceLimits.js";
import {
  parsePricingBulkChangeRequest,
  planPricingBulkChange,
  pricingBulkChangeNights,
  pricingBulkChangePlanSha256,
  type PricingBulkChangePlan,
  type PricingBulkChangeRequest,
} from "./pricingBulkChange.js";

// The design page's example (VAY-2526): Garden Room €140, Thu–Sat €180, Non-refundable 10% below.
const PROPERTY = "11111111-1111-4111-8111-111111111111";
const GARDEN = "22222222-2222-4222-8222-222222222222";
const VILLA = "33333333-3333-4333-8333-333333333333";
const TODAY = "2026-12-06";

const rules = (extra: Partial<Record<string, unknown>> = {}) => ({
  minArrivalNights: 1,
  maxStayNights: null,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
  ...extra,
});

function room(
  id: string,
  base: RoomPrice,
  options: {
    weekdays?: {
      day: number;
      adjustment:
        | { kind: "fixed"; deltaMinor: string }
        | { kind: "percentage"; basisPoints: number };
    }[];
    dates?: { date: string; price: RoomPrice }[];
    linkedOverrides?: { date: string; price: RoomPrice }[];
    restrictionDates?: { date: string; rules: ReturnType<typeof rules> }[];
    baseRules?: ReturnType<typeof rules>;
    adults?: number;
    currency?: string;
  } = {},
): PricingConfiguration {
  const adults = options.adults ?? 2;
  const offers: PricingOffer[] = [
    {
      id: "flex",
      termsRevision: "t1",
      meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
      price: {
        kind: "independent",
        calendar: {
          base,
          months: [],
          seasons: [],
          weekdays: options.weekdays ?? [],
          dates: options.dates ?? [],
        },
      },
      restrictions: {
        kind: "own",
        rules: options.baseRules ?? rules(),
        seasons: [],
        dates: options.restrictionDates ?? [],
      },
    } as PricingOffer,
    {
      id: "nr",
      termsRevision: "t2",
      meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
      price: {
        kind: "linked",
        parentId: "flex",
        adjustment: { kind: "percentage", basisPoints: -1000 },
        dateOverrides: options.linkedOverrides ?? [],
      },
      restrictions: { kind: "inherit" },
    },
  ];
  return {
    version: "pricing.v2",
    propertyId: PROPERTY,
    roomTypeId: id,
    revision: 7,
    currency: options.currency ?? "EUR",
    capacity: { total: adults, adults, children: 0 },
    children: {
      adultFromAge: 12,
      bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: false }],
    },
    offers,
  };
}

const flat = (amountMinor: string): RoomPrice => ({ mode: "flat", amountMinor });
// Thursday, Friday and Saturday (3, 4, 5) cost €40 more.
const weekend = [3, 4, 5].map((day) => ({
  day,
  adjustment: { kind: "fixed" as const, deltaMinor: "4000" },
}));
const garden = () =>
  room(GARDEN, flat("14000"), {
    weekdays: weekend,
    dates: [{ date: "2026-12-31", price: flat("22000") }],
  });
const raise: PricingBulkChangeRequest = {
  from: "2026-12-20",
  through: "2027-01-02",
  change: { kind: "percent", basisPoints: 1500 },
  rounding: "whole",
};

function planned(
  rooms: PricingConfiguration[],
  request: PricingBulkChangeRequest,
  today = TODAY,
): PricingBulkChangePlan {
  const result = planPricingBulkChange(rooms, request, today);
  if (!result.ok) throw new Error(result.problem);
  return result.plan;
}
const cell = (plan: PricingBulkChangePlan, offerId: string, date: string, roomTypeId = GARDEN) =>
  plan.prices.find((c) => c.roomTypeId === roomTypeId && c.offerId === offerId && c.date === date);
const keptOf = (plan: PricingBulkChangePlan, offerId: string, date: string, roomTypeId = GARDEN) =>
  plan.kept.find((c) => c.roomTypeId === roomTypeId && c.offerId === offerId && c.date === date);

describe("planPricingBulkChange (VAY-2526)", () => {
  it("moves each main price, rounded, and the linked rate follows exactly", () => {
    const plan = planned([garden()], raise);
    expect(plan.prices).toHaveLength(26);
    expect(plan.kept).toEqual([
      {
        roomTypeId: GARDEN,
        offerId: "flex",
        date: "2026-12-31",
        reason: "own_price",
        priceMinor: "22000",
      },
      {
        roomTypeId: GARDEN,
        offerId: "nr",
        date: "2026-12-31",
        reason: "own_price",
        priceMinor: "19800",
      },
    ]);
    // Sunday 20 Dec: €140 → €161; Non-refundable €126 → €144.90 (not rounded, so the link holds).
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({
      fromMinor: "14000",
      toMinor: "16100",
    });
    expect(cell(plan, "nr", "2026-12-20")).toMatchObject({ fromMinor: "12600", toMinor: "14490" });
    // Thursday 24 Dec with its weekday change: €180 → €207; €162 → €186.30.
    expect(cell(plan, "flex", "2026-12-24")).toMatchObject({
      fromMinor: "18000",
      toMinor: "20700",
    });
    expect(cell(plan, "nr", "2026-12-24")).toMatchObject({ fromMinor: "16200", toMinor: "18630" });
    expect(plan.maxMoveBasisPoints).toBe(1500);
    expect(plan.minStay).toEqual([]);
    // The main rate gets an own price per night (the weekday change folded in), the linked rate none.
    const [flex, nr] = plan.rooms[0]!.offers;
    const dates = (flex!.price as Extract<PricingOffer["price"], { kind: "independent" }>).calendar
      .dates;
    expect(dates).toHaveLength(14);
    expect(dates.find((d) => d.date === "2026-12-24")!.price).toEqual(flat("20700"));
    expect(dates.find((d) => d.date === "2026-12-31")!.price).toEqual(flat("22000"));
    expect(nr!.price).toEqual(garden().offers[1]!.price);
    expect(plan.rooms[0]!.revision).toBe(7);
  });

  it("lists cells in room, rate and night order", () => {
    const plan = planned([garden()], { ...raise, through: "2026-12-21" });
    expect(plan.prices.map((c) => `${c.offerId} ${c.date}`)).toEqual([
      "flex 2026-12-20",
      "flex 2026-12-21",
      "nr 2026-12-20",
      "nr 2026-12-21",
    ]);
  });

  it("leaves closed nights, passed nights and linked own prices as they are, with the reason", () => {
    const villa = room(VILLA, flat("32000"), {
      restrictionDates: [{ date: "2026-12-24", rules: rules({ stopSell: true }) }],
      linkedOverrides: [{ date: "2026-12-23", price: flat("25000") }],
    });
    const plan = planned([garden(), villa], { ...raise, through: "2026-12-24" }, "2026-12-22");
    expect(keptOf(plan, "flex", "2026-12-20")).toMatchObject({
      reason: "passed",
      priceMinor: "14000",
    });
    expect(keptOf(plan, "nr", "2026-12-21", VILLA)).toMatchObject({ reason: "passed" });
    expect(keptOf(plan, "flex", "2026-12-24", VILLA)).toMatchObject({
      reason: "closed",
      priceMinor: "32000",
    });
    expect(keptOf(plan, "nr", "2026-12-24", VILLA)).toMatchObject({ reason: "closed" });
    expect(keptOf(plan, "nr", "2026-12-23", VILLA)).toMatchObject({
      reason: "own_price",
      priceMinor: "25000",
    });
    expect(cell(plan, "flex", "2026-12-23", VILLA)).toMatchObject({
      fromMinor: "32000",
      toMinor: "36800",
    });
    const villaDates = (
      plan.rooms[1]!.offers[0]!.price as Extract<PricingOffer["price"], { kind: "independent" }>
    ).calendar.dates;
    expect(villaDates.map((d) => d.date)).toEqual(["2026-12-22", "2026-12-23"]);
  });

  it("plans 90 nights across room types inside the AI's limits, keeping closed and own-price nights (VAY-2641)", () => {
    const gardenOwn = room(GARDEN, flat("14000"), {
      weekdays: weekend,
      dates: [{ date: "2027-01-15", price: flat("20000") }],
    });
    const villa = room(VILLA, flat("32000"), {
      restrictionDates: ["2027-02-10", "2027-02-11", "2027-02-12"].map((date) => ({
        date,
        rules: rules({ stopSell: true }),
      })),
    });
    const quarter = {
      ...raise,
      from: "2027-01-01",
      through: "2027-03-31",
      rounding: "none" as const,
    };
    const plan = planned([gardenOwn, villa], quarter, TODAY);
    const kept = plan.kept
      .map(
        (one) =>
          `${one.roomTypeId === VILLA ? "villa" : "garden"} ${one.offerId} ${one.date} ${one.reason}`,
      )
      .sort();
    expect(kept).toEqual([
      "garden flex 2027-01-15 own_price",
      "garden nr 2027-01-15 own_price",
      "villa flex 2027-02-10 closed",
      "villa flex 2027-02-11 closed",
      "villa flex 2027-02-12 closed",
      "villa nr 2027-02-10 closed",
      "villa nr 2027-02-11 closed",
      "villa nr 2027-02-12 closed",
    ]);
    // 2 room types x 2 rates x 90 nights, less the 8 kept.
    expect(plan.prices).toHaveLength(2 * 2 * 90 - 8);
    expect(aiPriceLimitBreaches(plan)).toEqual([]);
    // Each main price is now its night's own price (with the one kept): a later change leaves them.
    const gardenDates = (
      plan.rooms[0]!.offers[0]!.price as Extract<PricingOffer["price"], { kind: "independent" }>
    ).calendar.dates;
    expect(gardenDates).toHaveLength(90);
    // The fingerprint names exactly these prices: any one moved gives another.
    const sha = pricingBulkChangePlanSha256(plan);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(
      pricingBulkChangePlanSha256({ prices: [...plan.prices], minStay: [...plan.minStay] }),
    ).toBe(sha);
    const moved = [...plan.prices];
    moved[100] = { ...moved[100]!, toMinor: String(BigInt(moved[100]!.toMinor) + 1n) };
    expect(pricingBulkChangePlanSha256({ prices: moved, minStay: plan.minStay })).not.toBe(sha);
  });

  it("refuses when every night has passed", () => {
    expect(
      planPricingBulkChange([garden()], { ...raise, through: "2026-12-21" }, "2026-12-22"),
    ).toEqual({
      ok: false,
      problem: "nights_passed",
    });
  });

  it("changes only the named room types and weekdays", () => {
    const villa = room(VILLA, flat("32000"));
    const plan = planned([garden(), villa], {
      ...raise,
      roomTypeIds: [VILLA.toUpperCase()],
      weekdays: [4, 5],
    });
    expect(plan.rooms[0]).toEqual(garden());
    expect(new Set(plan.prices.map((c) => c.roomTypeId))).toEqual(new Set([VILLA]));
    // Fridays and Saturdays in range: 25, 26 Dec and 1, 2 Jan, two rates each.
    expect(plan.prices.map((c) => c.date)).toEqual([
      "2026-12-25",
      "2026-12-26",
      "2027-01-01",
      "2027-01-02",
      "2026-12-25",
      "2026-12-26",
      "2027-01-01",
      "2027-01-02",
    ]);
    expect(planPricingBulkChange([garden()], { ...raise, roomTypeIds: [VILLA] }, TODAY)).toEqual({
      ok: false,
      problem: "unknown_room",
    });
  });

  it("adds an amount, and rounds only when asked", () => {
    const plan = planned([garden()], {
      ...raise,
      through: "2026-12-20",
      change: { kind: "amount", deltaMinor: "1050" },
      rounding: "none",
    });
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({ toMinor: "15050" });
    expect(cell(plan, "nr", "2026-12-20")).toMatchObject({ toMinor: "13545" });
    const whole = planned([room(GARDEN, flat("14050"))], { ...raise, through: "2026-12-20" });
    // €140.50 + 15% = €161.575, rounded to €162.
    expect(cell(whole, "flex", "2026-12-20")).toMatchObject({ toMinor: "16200" });
  });

  it("moves every guest count of an occupancy price and measures the largest move", () => {
    const plan = planned([room(GARDEN, { mode: "occupancy", amountsMinor: ["10000", "14000"] })], {
      ...raise,
      through: "2026-12-20",
      change: { kind: "amount", deltaMinor: "2000" },
    });
    // Shown for the room full of adults (2): €140 → €160; one adult moves 20%.
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({
      fromMinor: "14000",
      toMinor: "16000",
    });
    expect(plan.maxMoveBasisPoints).toBe(2000);
    const dates = (
      plan.rooms[0]!.offers[0]!.price as Extract<PricingOffer["price"], { kind: "independent" }>
    ).calendar.dates;
    expect(dates[0]!.price).toEqual({ mode: "occupancy", amountsMinor: ["12000", "16000"] });
  });

  it("counts a percentage as asked, whatever whole-unit rounding makes of it", () => {
    // €150 + 15% = €172.50, rounded to €173: still a 15% change, not 15.34%.
    const plan = planned([room(GARDEN, flat("15000"))], { ...raise, through: "2026-12-20" });
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({ toMinor: "17300" });
    expect(plan.maxMoveBasisPoints).toBe(1500);
    expect(aiPriceLimitBreaches(plan)).toEqual([]);
    const more = planned([room(GARDEN, flat("15000"))], {
      ...raise,
      through: "2026-12-20",
      change: { kind: "percent", basisPoints: 1540 },
    });
    expect(more.maxMoveBasisPoints).toBe(1540);
    expect(aiPriceLimitBreaches(more)).toHaveLength(1);
    // An amount counts at least as asked against each price: €2 on €10 is 20%, rounding or not.
    const amount = planned([room(GARDEN, flat("1000"))], {
      ...raise,
      through: "2026-12-20",
      change: { kind: "amount", deltaMinor: "200" },
    });
    expect(amount.maxMoveBasisPoints).toBe(2000);
  });

  it("moves a closed main price when a linked rate with its own rules is open", () => {
    const base = room(GARDEN, flat("14000"), {
      restrictionDates: [{ date: "2026-12-20", rules: rules({ stopSell: true }) }],
    });
    const ownRules = {
      ...base,
      offers: [
        base.offers[0]!,
        {
          ...base.offers[1]!,
          restrictions: { kind: "own", rules: rules(), seasons: [], dates: [] },
        },
      ],
    } as PricingConfiguration;
    const plan = planned([ownRules], { ...raise, through: "2026-12-20" });
    expect(cell(plan, "nr", "2026-12-20")).toMatchObject({ fromMinor: "12600", toMinor: "14490" });
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({ toMinor: "16100" });
    // Linked to a closed main rate with no rules of its own: closed too, nothing written.
    const closed = planned([base], { ...raise, through: "2026-12-21" });
    expect(keptOf(closed, "nr", "2026-12-20")).toMatchObject({ reason: "closed" });
    expect(
      (
        closed.rooms[0]!.offers[0]!.price as Extract<PricingOffer["price"], { kind: "independent" }>
      ).calendar.dates.map((d) => d.date),
    ).toEqual(["2026-12-21"]);
  });

  it("counts a price as changed when it changes for any number of adults", () => {
    // +0.3% rounded to whole euros moves the one-adult price only: €100.40 → €101, €140 stays.
    const plan = planned([room(GARDEN, { mode: "occupancy", amountsMinor: ["10040", "14000"] })], {
      ...raise,
      through: "2026-12-20",
      change: { kind: "percent", basisPoints: 30 },
    });
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({
      fromMinor: "14000",
      toMinor: "14000",
    });
    expect(cell(plan, "nr", "2026-12-20")).toMatchObject({ fromMinor: "12600", toMinor: "12600" });
    expect(plan.kept).toEqual([]);
  });

  it("moves per-guest prices without a weekday change, and leaves them with one", () => {
    const included = room(
      GARDEN,
      {
        mode: "included_guests",
        baseGuests: 1,
        baseMinor: "10000",
        adjustments: [
          { kind: "fixed", deltaMinor: "0" },
          { kind: "fixed", deltaMinor: "3000" },
        ],
      },
      { weekdays: [{ day: 4, adjustment: { kind: "percentage", basisPoints: 1000 } }] },
    );
    const plan = planned([included], { ...raise, from: "2026-12-24", through: "2026-12-25" });
    const dates = (
      plan.rooms[0]!.offers[0]!.price as Extract<PricingOffer["price"], { kind: "independent" }>
    ).calendar.dates;
    expect(dates).toEqual([
      {
        date: "2026-12-24",
        price: {
          mode: "included_guests",
          baseGuests: 1,
          baseMinor: "11500",
          adjustments: [
            { kind: "fixed", deltaMinor: "0" },
            { kind: "fixed", deltaMinor: "3500" },
          ],
        },
      },
    ]);
    expect(keptOf(plan, "flex", "2026-12-25")).toMatchObject({ reason: "guest_pricing" });
    expect(keptOf(plan, "nr", "2026-12-25")).toMatchObject({ reason: "guest_pricing" });
    const perPerson = room(GARDEN, { mode: "per_person", unitMinor: "5000" });
    expect(
      (
        planned([perPerson], { ...raise, through: "2026-12-20" }).rooms[0]!.offers[0]!
          .price as Extract<PricingOffer["price"], { kind: "independent" }>
      ).calendar.dates[0]!.price,
    ).toEqual({ mode: "per_person", unitMinor: "5800" });
    expect(
      planPricingBulkChange(
        [perPerson],
        { ...raise, through: "2026-12-20", change: { kind: "amount", deltaMinor: "1000" } },
        TODAY,
      ),
    ).toEqual({ ok: false, problem: "nothing_to_change" });
  });

  it("sets the minimum stay on the rate's own rules, keeping its other rules", () => {
    const plan = planned(
      [
        room(GARDEN, flat("14000"), {
          restrictionDates: [{ date: "2026-12-21", rules: rules({ closedToDeparture: true }) }],
        }),
      ],
      { ...raise, through: "2026-12-21", minStayNights: 3 },
    );
    const restrictions = plan.rooms[0]!.offers[0]!.restrictions as Extract<
      PricingOffer["restrictions"],
      { kind: "own" }
    >;
    expect(restrictions.dates).toEqual([
      { date: "2026-12-20", rules: rules({ minArrivalNights: 3 }) },
      { date: "2026-12-21", rules: rules({ minArrivalNights: 3, closedToDeparture: true }) },
    ]);
    expect(plan.minStay).toEqual([
      { roomTypeId: GARDEN, offerId: "flex", date: "2026-12-20", fromNights: 1, toNights: 3 },
      { roomTypeId: GARDEN, offerId: "flex", date: "2026-12-21", fromNights: 1, toNights: 3 },
    ]);
    expect(
      planPricingBulkChange(
        [room(GARDEN, flat("14000"), { baseRules: rules({ maxStayNights: 2 }) })],
        { ...raise, minStayNights: 3 },
        TODAY,
      ),
    ).toEqual({ ok: false, problem: "max_stay_shorter" });
    // Only a minimum stay: no price changes, and no own price pins a night.
    const stayOnly = planned([garden()], {
      ...raise,
      change: { kind: "percent", basisPoints: 0 },
      minStayNights: 2,
    });
    expect(stayOnly.prices).toEqual([]);
    expect(stayOnly.minStay).toHaveLength(14);
    expect(stayOnly.rooms[0]!.offers[0]!.price).toEqual(garden().offers[0]!.price);
    expect(keptOf(stayOnly, "flex", "2026-12-20")).toMatchObject({ reason: "same_price" });
  });

  it("refuses a change that changes nothing or takes a price to zero", () => {
    expect(
      planPricingBulkChange(
        [garden()],
        { ...raise, change: { kind: "percent", basisPoints: 0 } },
        TODAY,
      ),
    ).toEqual({
      ok: false,
      problem: "nothing_to_change",
    });
    expect(
      planPricingBulkChange(
        [garden()],
        { ...raise, change: { kind: "amount", deltaMinor: "-14000" } },
        TODAY,
      ),
    ).toEqual({ ok: false, problem: "price_not_positive" });
  });

  it("rounds to whole rupiah", () => {
    const idr = room(GARDEN, flat("123456700"), { currency: "IDR" });
    const plan = planned([idr], { ...raise, through: "2026-12-20" });
    // Rp 1,234,567 + 15% = Rp 1,419,752.05, rounded to Rp 1,419,752.
    expect(cell(plan, "flex", "2026-12-20")).toMatchObject({ toMinor: "141975200" });
  });
});

describe("parsePricingBulkChangeRequest", () => {
  it("takes a request and refuses anything else", () => {
    expect(parsePricingBulkChangeRequest(raise)).toEqual(raise);
    for (const bad of [
      { ...raise, extra: 1 },
      { ...raise, through: "2026-12-19" },
      { ...raise, through: "2028-01-01" },
      { ...raise, weekdays: [1, 1] },
      { ...raise, weekdays: [7] },
      { ...raise, roomTypeIds: [] },
      { ...raise, roomTypeIds: ["garden"] },
      { ...raise, rounding: "up" },
      { ...raise, minStayNights: 0 },
      { ...raise, change: { kind: "percent", basisPoints: -10000 } },
      { ...raise, change: { kind: "percent", basisPoints: 1.5 } },
      { ...raise, change: { kind: "amount", deltaMinor: "-0" } },
      { ...raise, change: { kind: "amount", deltaMinor: "10.5" } },
      { ...raise, change: { kind: "amount", deltaMinor: "100", basisPoints: 1 } },
    ])
      expect(parsePricingBulkChangeRequest(bad), JSON.stringify(bad)).toBeNull();
  });

  it("lists the nights on the chosen weekdays", () => {
    expect(pricingBulkChangeNights({ ...raise, through: "2026-12-27", weekdays: [0, 6] })).toEqual([
      "2026-12-20",
      "2026-12-21",
      "2026-12-27",
    ]);
  });
});

describe("aiPriceLimitBreaches", () => {
  it("names each limit an AI app goes past (VAY-2641: 1,000 prices, 90 nights, 15%)", () => {
    const prices = Array.from(
      { length: 1001 },
      () => ({}) as PricingBulkChangePlan["prices"][number],
    );
    expect(
      aiPriceLimitBreaches({
        prices: prices.slice(0, 1000),
        maxMoveBasisPoints: 1500,
        minStay: [],
      }),
    ).toEqual([]);
    expect(aiPriceLimitBreaches({ prices, maxMoveBasisPoints: 1501, minStay: [] })).toEqual([
      "This is 1001 prices. AI can change 1000 at once. Ask for fewer nights or fewer room types.",
      "AI can move a price by 15% at most. Make bigger changes in Rooms & Rates.",
    ]);
    expect(AI_PRICE_LIMITS).toEqual({
      maxNights: 90,
      maxPrices: 1000,
      maxMoveBasisPoints: 1500,
      maxMinStays: 1000,
      maxMinStayNights: 30,
    });
  });

  it("holds minimum stays to 1,000 at once and 30 nights", () => {
    const stays = (count: number, toNights: number) =>
      Array.from(
        { length: count },
        () => ({ toNights }) as PricingBulkChangePlan["minStay"][number],
      );
    expect(
      aiPriceLimitBreaches({ prices: [], maxMoveBasisPoints: 0, minStay: stays(1000, 30) }),
    ).toEqual([]);
    expect(
      aiPriceLimitBreaches({ prices: [], maxMoveBasisPoints: 0, minStay: stays(1001, 31) }),
    ).toEqual([
      "This is 1001 minimum stays. AI can change 1000 at once. Ask for fewer nights or fewer room types.",
      "AI can set a minimum stay of 30 nights at most. Set longer ones in Rooms & Rates.",
    ]);
  });
});
