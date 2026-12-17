import { afterEach, describe, expect, it, vi } from "vitest";

import type { PricingSnapshot } from "@/services/api/replacementPricingClient";

import { closingOffers, settingUpOffers, soldOffersOrNull } from "./channelClosing";

type Room = PricingSnapshot["rooms"][number];
const room = (meals: Record<string, string>, { adults = 2, currency = "EUR", id = "suite" } = {}) =>
  ({
    roomTypeId: id,
    currency,
    capacity: { total: adults, adults, children: 0 },
    offers: Object.entries(meals).map(([offerId, kind]) => ({ id: offerId, meal: { kind } })),
  }) as unknown as Room;
const rate = (offerId: string, meals: string | null, overrides = {}) => ({
  roomTypeId: "suite",
  offerId,
  meals,
  currency: "EUR" as string | null,
  maxAdults: 2 as number | null,
  ...overrides,
});
const reasons = (...args: Parameters<typeof closingOffers>) =>
  closingOffers(...args).map(({ offerId, reasons }) => [offerId, ...reasons]);

describe("VAY-2694: which offers a save closes on the channels", () => {
  afterEach(() => vi.useRealTimers());

  it("closes an offer on sale whose meals, guests or currency no longer fit its rate", () => {
    const before = [room({ flex: "breakfast", nr: "room_only" })];
    const sold = [rate("flex", "breakfast"), rate("nr", "room_only")];
    expect(reasons(before, [room({ flex: "room_only", nr: "room_only" })], sold)).toEqual([
      ["flex", "meals"],
    ]);
    // A rate has one price per guest count, so fewer guests close every offer of the room. More don't.
    expect(
      reasons(before, [room({ flex: "breakfast", nr: "room_only" }, { adults: 1 })], sold),
    ).toEqual([
      ["flex", "guests"],
      ["nr", "guests"],
    ]);
    expect(
      reasons(before, [room({ flex: "breakfast", nr: "room_only" }, { adults: 3 })], sold),
    ).toEqual([]);
    expect(
      reasons(before, [room({ flex: "half_board", nr: "room_only" }, { currency: "USD" })], sold),
    ).toEqual([
      ["flex", "meals", "currency"],
      ["nr", "currency"],
    ]);
  });

  it("goes by the rate in Channex, so changing an offer back isn't a closing", () => {
    // Published as room only, so closed there; its rate is still made for breakfast.
    const before = [room({ flex: "room_only" })];
    const sold = [rate("flex", "breakfast")];
    expect(reasons(before, [room({ flex: "breakfast" })], sold)).toEqual([]);
    // Nor is a change of an offer that's closed already.
    expect(reasons(before, [room({ flex: "half_board" })], sold)).toEqual([]);
  });

  it("counts an offer the save leaves out, also when a new one takes its place", () => {
    const before = [room({ flex: "room_only", bb: "breakfast" })];
    const sold = [rate("flex", "room_only"), rate("bb", "breakfast")];
    // Breakfast switched off, and off and on again: the new offer has its own id.
    for (const after of [{ flex: "room_only" }, { flex: "room_only", other: "breakfast" }])
      expect(reasons(before, [room(after as never)], sold)).toEqual([["bb", "removed"]]);
    expect(reasons(before, [room({ flex: "room_only" })], [rate("flex", "room_only")])).toEqual([]);
    // Closed already for its meals: deleting it still ends the way back.
    expect(reasons(before, [room({ flex: "room_only" })], [rate("bb", "half_board")])).toEqual([
      ["bb", "removed"],
    ]);
    // After a currency change with another price step, the other rooms are left out of the save.
    expect(
      reasons(
        [...before, room({ lake: "room_only" }, { id: "lake" })],
        [room({ flex: "room_only", bb: "breakfast" }, { currency: "IDR" })],
        [rate("lake", "room_only", { roomTypeId: "lake" })],
      ),
    ).toEqual([["lake", "removed"]]);
  });

  it("leaves out new offers and rooms, and offers not on sale", () => {
    const before = [room({ flex: "breakfast" })];
    const after = [
      room({ flex: "room_only", added: "breakfast" }),
      room({ x: "breakfast" }, { id: "new" }),
    ];
    expect(reasons(before, after, [])).toEqual([]);
    expect(reasons(before, after, [rate("flex", "breakfast", { roomTypeId: "other" })])).toEqual(
      [],
    );
    // Not readable: what changes this way may be on sale.
    expect(reasons(before, after, null)).toEqual([["flex", "meals"]]);
    // A rate that doesn't say what it's made for counts as made for what's published.
    const unknown = rate("flex", null, { currency: null, maxAdults: null });
    expect(reasons(before, after, [unknown])).toEqual([["flex", "meals"]]);
  });

  it("waits five seconds at most for what's on sale, and never rejects", async () => {
    expect(await soldOffersOrNull(async () => [rate("flex", "breakfast")], "hotel")).toHaveLength(
      1,
    );
    expect(
      await soldOffersOrNull(async () => Promise.reject(new Error("offline")), "hotel"),
    ).toBeNull();
    expect(await soldOffersOrNull((async () => undefined) as never, "hotel")).toBeNull();
    vi.useFakeTimers();
    const slow = soldOffersOrNull(() => new Promise(() => undefined), "hotel");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await slow).toBeNull();
  });
});

describe("VAY-2709: which offers being set up a save restarts or stops", () => {
  const setUps = (...args: Parameters<typeof settingUpOffers>) =>
    settingUpOffers(...args).map(({ offerId, reasons }) => [offerId, ...reasons]);
  const before = [room({ flex: "breakfast", nr: "room_only" })];
  const settingUp = [{ roomTypeId: "suite", offerId: "flex" }];

  it("names a deleted offer, and one whose meals, guests or currency changed", () => {
    expect(setUps(before, [room({ nr: "room_only" })], settingUp)).toEqual([["flex", "removed"]]);
    expect(setUps(before, [], settingUp)).toEqual([["flex", "removed"]]);
    expect(setUps(before, [room({ flex: "room_only", nr: "room_only" })], settingUp)).toEqual([
      ["flex", "meals"],
    ]);
    // More guests and fewer both need another rate.
    for (const adults of [1, 3])
      expect(
        setUps(before, [room({ flex: "breakfast", nr: "room_only" }, { adults })], settingUp),
      ).toEqual([["flex", "guests"]]);
    expect(
      setUps(
        before,
        [room({ flex: "breakfast", nr: "room_only" }, { currency: "USD" })],
        settingUp,
      ),
    ).toEqual([["flex", "currency"]]);
  });

  it("asks nothing for an unchanged offer, one not being set up, or one it doesn't know", () => {
    expect(setUps(before, before, settingUp)).toEqual([]);
    expect(setUps(before, [room({ flex: "room_only", nr: "breakfast" })], [])).toEqual([]);
    expect(setUps(before, [], [{ roomTypeId: "other", offerId: "flex" }])).toEqual([]);
  });
});
