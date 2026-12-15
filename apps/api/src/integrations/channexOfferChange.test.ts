import { describe, expect, it } from "vitest";

import {
  channexOfferChange,
  channexRateConfiguration,
  type ChannexOfferConfiguration,
} from "./channexOfferChange.js";

const setting = (
  guests = 2,
  changes: Partial<ChannexOfferConfiguration> = {},
): ChannexOfferConfiguration => ({
  sell_mode: "per_person",
  rate_mode: "manual",
  parent_rate_plan_id: null,
  inherit_rate: false,
  currency: "IDR",
  meal_type: "room_only",
  options: Array.from({ length: guests }, (_, index) => ({
    occupancy: index + 1,
    is_primary: index + 1 === 2,
  })),
  stop_sell: Array<boolean>(7).fill(true),
  ...changes,
});
/** As the database gives it back: JSON, with its own key order. */
const stored = (value: ChannexOfferConfiguration) =>
  JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(value).reverse()))) as unknown;

describe("VAY-2675 what a changed offer means for its rate in Channex", () => {
  it("leaves a rate alone that is what the hotel published", () => {
    expect(channexOfferChange(setting(), stored(setting()))).toEqual({ kind: "none" });
  });

  it("changes the meals in place", () => {
    const breakfast = setting(2, { meal_type: "breakfast" });
    expect(channexOfferChange(breakfast, stored(setting()))).toEqual({
      kind: "meals",
      from: "room_only",
      to: "breakfast",
      addedGuests: [],
    });
    expect(channexOfferChange(setting(), stored(breakfast))).toMatchObject({
      kind: "meals",
      from: "breakfast",
      to: "room_only",
    });
  });

  it("goes on with the guest counts it has when the room takes more", () => {
    expect(channexOfferChange(setting(4), stored(setting(2)))).toEqual({
      kind: "more_guests",
      addedGuests: [3, 4],
    });
    // Both at once: the meals are changed, the new guest counts stay unsold.
    const both = setting(3, { meal_type: "breakfast" });
    expect(channexOfferChange(both, stored(setting(2)))).toMatchObject({
      kind: "meals",
      addedGuests: [3],
    });
    expect(channexRateConfiguration(both, stored(setting(2)))).toEqual(
      setting(2, { meal_type: "breakfast" }),
    );
  });

  it("closes what Channex can't change, whatever else changed with it", () => {
    const closed = (published: ChannexOfferConfiguration, rate: unknown = stored(setting(3))) =>
      channexOfferChange(published, rate);
    expect(closed(setting(2))).toEqual({ kind: "closed", reason: "fewer_guests" });
    expect(closed(setting(2, { meal_type: "breakfast" }))).toEqual({
      kind: "closed",
      reason: "fewer_guests",
    });
    for (const published of [
      setting(3, { currency: "USD" }),
      setting(2, { currency: "USD", meal_type: "breakfast" }),
    ])
      expect(closed(published)).toEqual({ kind: "closed", reason: "currency_changed" });
  });

  it("closes a rate it can't read or that sells in another way", () => {
    const rate = stored(setting()) as Record<string, unknown>;
    for (const other of [
      null,
      "rate",
      {},
      { ...rate, options: [] },
      { ...rate, options: [{ occupancy: 1, is_primary: false }] },
      { ...rate, options: [...(rate.options as unknown[]), { occupancy: 2, is_primary: false }] },
      { ...rate, sell_mode: "per_room" },
      { ...rate, rate_mode: "derived" },
      { ...rate, inherit_rate: true },
    ])
      expect(channexOfferChange(setting(), other)).toEqual({
        kind: "closed",
        reason: "setting_changed",
      });
    expect(channexRateConfiguration(setting(), {})).toBeNull();
  });
});
