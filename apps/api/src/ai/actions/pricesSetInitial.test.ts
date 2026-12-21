// VAY-2728: what vayada reads before a new hotel's first price is set from an AI app.
import { describe, expect, it } from "vitest";

import { pricesSetInitial } from "./pricesSetInitial.js";

const ROOM = "eeeeeeee-0000-4000-8000-00000000000d";
const OTHER = "eeeeeeee-0000-4000-8000-00000000000e";
const basis = (state: string, currency: string | null = "EUR", revision = 3) => ({
  revision,
  currency,
  rooms: [
    { roomTypeId: ROOM.toUpperCase(), state },
    { roomTypeId: OTHER, state: "set_in_vayada" },
  ],
});
const input = (pricePerNight = "120", roomTypeId = ROOM) => ({
  roomTypeId,
  pricePerNight,
  freeCancellationDays: 7,
});
const read = pricesSetInitial.currentState!;

describe("prices_set_initial's read (VAY-2728)", () => {
  it("sets a room without a price, the placeholder, or its own price again", () => {
    for (const state of ["none", "placeholder", "first_price"]) {
      expect(read.refusal!(basis(state), input()), state).toBeNull();
      expect(read.pick(basis(state), input())).toEqual({ expectedRevision: 3 });
    }
    expect(read.pick(basis("none", "EUR", 0), input())).toEqual({ expectedRevision: 0 });
  });

  it("names the price a night in the hotel's currency", () => {
    expect(read.money!(basis("none", "IDR"), {}, input("850000"))).toEqual({
      amountDecimal: "850000",
      currency: "IDR",
    });
    expect(read.money!(basis("none", null), {}, input())).toBeNull();
  });

  it("refuses prices set up in Rooms & Rates, an unknown room, no currency, and past the ceiling", () => {
    expect(read.refusal!(basis("none"), input("120", OTHER))).toMatchObject({
      code: "invalid_input",
    });
    const unknown = "eeeeeeee-0000-4000-8000-0000000000ff";
    expect(read.refusal!(basis("none"), input("120", unknown))).toMatchObject({
      code: "not_found",
    });
    expect(read.pick(basis("none"), input("120", unknown))).toBeNull();
    expect(read.refusal!(basis("none", null), input())).toMatchObject({ code: "invalid_input" });
    expect(read.refusal!(basis("none"), input("1000"))).toBeNull();
    expect(read.refusal!(basis("none"), input("1000.01"))).toMatchObject({
      code: "outside_limits",
      limits: ["price_ceiling"],
    });
    // The route's price rule, before the person confirms a price it would refuse.
    for (const [price, currency] of [
      ["0", "EUR"],
      ["120.505", "EUR"],
      ["120.5", "JPY"],
    ] as const) {
      expect(read.refusal!(basis("none", currency), input(price)), price).toMatchObject({
        code: "invalid_input",
      });
    }
    expect(read.refusal!(basis("none", "ZAR"), input())).toMatchObject({
      code: "outside_limits",
    });
  });

  it("takes only the four free cancellation choices and a plain price", () => {
    const body = (extra: Record<string, unknown>) => ({
      ...input(),
      expectedRevision: 0,
      ...extra,
    });
    for (const days of [1, 3, 7, 14]) {
      expect(pricesSetInitial.body.safeParse(body({ freeCancellationDays: days })).success).toBe(
        true,
      );
    }
    for (const bad of [
      { freeCancellationDays: 0 },
      { freeCancellationDays: 30 },
      { pricePerNight: "120,50" },
      { pricePerNight: "-1" },
      { pricePerNight: 120 },
      { currency: "EUR" },
    ]) {
      expect(pricesSetInitial.body.safeParse(body(bad)).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
