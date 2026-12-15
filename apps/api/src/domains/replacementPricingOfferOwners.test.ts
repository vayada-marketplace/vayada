import { describe, expect, it } from "vitest";
import { channexUnplannedOfferChange } from "./replacementPricingOfferOwners.js";

// VAY-2694: a live offer Channex can't take as published (a price for children) is still closed when
// its currency, meals or guest counts no longer match its rate.
describe("channexUnplannedOfferChange", () => {
  const room = {
    currency: "IDR",
    capacity: { adults: 2 },
    offers: [{ id: "flex", meal: { kind: "breakfast" } }],
  };
  const rate = {
    currency: "IDR",
    meal_type: "breakfast",
    options: [
      { occupancy: 1, is_primary: false },
      { occupancy: 2, is_primary: true },
    ],
  };

  it("leaves a rate that still matches to be skipped", () => {
    expect(channexUnplannedOfferChange(room, "flex", rate)).toBeNull();
  });
  it("closes a rate whose currency changed", () => {
    expect(channexUnplannedOfferChange(room, "flex", { ...rate, currency: "USD" })).toEqual({
      kind: "closed",
      reason: "currency_changed",
    });
  });
  it("closes a rate whose meals changed", () => {
    expect(channexUnplannedOfferChange(room, "flex", { ...rate, meal_type: "none" })).toEqual({
      kind: "meals",
    });
  });
  it("closes a rate that sells more guests than the room takes now", () => {
    const three = { ...rate, options: [...rate.options, { occupancy: 3, is_primary: false }] };
    expect(channexUnplannedOfferChange(room, "flex", three)).toEqual({
      kind: "closed",
      reason: "fewer_guests",
    });
    expect(
      channexUnplannedOfferChange(room, "flex", { ...rate, options: [{ occupancy: "2" }] }),
    ).toEqual({ kind: "closed", reason: "fewer_guests" });
  });
  it("leaves a rate with fewer guests than the room takes to be skipped", () => {
    expect(
      channexUnplannedOfferChange({ ...room, capacity: { adults: 3 } }, "flex", rate),
    ).toBeNull();
  });
  it("can't judge an offer that is gone or a rate it can't read", () => {
    expect(channexUnplannedOfferChange(room, "other", rate)).toBeNull();
    expect(channexUnplannedOfferChange(room, "flex", null)).toBeNull();
  });
});
