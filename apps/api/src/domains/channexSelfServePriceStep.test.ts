import { describe, expect, it } from "vitest";

import { selfServePriceStep } from "./channexSelfServePriceStep.js";

type Input = Parameters<typeof selfServePriceStep>[0];
const example = {
  roomTypeName: "Garden Villa",
  date: "2027-05-01",
  adults: 2,
  currency: "IDR",
  price: "500000",
  channelPrice: "575000",
  channelPriceExact: true,
  markupPercent: "15",
};
const lowest = {
  roomTypeName: "Garden Villa",
  date: "2027-05-02",
  adults: 1,
  price: "57500",
  currency: "IDR",
};
const step = (values: Partial<Input> = {}) =>
  selfServePriceStep({
    ota: "booking_com",
    freshness: { propertyId: "hotel", revision: 3, stale: [] },
    findings: { example, lowest: { ...lowest, price: "575000" }, skipped: [] },
    roomsWithChangedOffer: [],
    channelCurrency: "EUR",
    toEur: 0.00005,
    ...values,
  });
const found = (values: Partial<Input> = {}) => {
  const result = step(values);
  if (result.kind !== "found") throw new Error(result.kind);
  return result;
};
const skipped = (...list: [string, string][]) => ({
  example,
  lowest: null,
  skipped: list.map(([roomTypeName, reason]) => ({ roomTypeName, reason })),
});

describe("VAY-2658 what the go-live check says about prices", () => {
  it("passes whole prices, with the channel's currency on the example", () => {
    expect(found()).toEqual({
      kind: "found",
      result: {
        priceExample: { ...example, channelCurrency: "EUR" },
        priceBelowMinimum: null,
        lowestPriceUnchecked: null,
        roomsWithoutPrice: [],
        roomsWithChangedOffer: [],
      },
      blockers: [],
    });
  });

  it("blocks when anything changed since the last publish, as the send refuses the whole hotel", () => {
    for (const freshness of [
      null,
      { propertyId: "hotel", revision: 3, stale: ["room"] },
      { propertyId: "hotel", revision: 3, stale: ["terms", "finance"] },
    ] as Input["freshness"][]) {
      const { blockers, result } = found({
        freshness,
        findings: skipped(["Garden Villa", "terms_stale"]),
      });
      expect(blockers).toEqual(["prices_not_published"]);
      // Publishing is about the hotel, so no room is named.
      expect(result.roomsWithoutPrice).toEqual([]);
    }
  });

  it("names each room without a price once, and none when nothing is published", () => {
    const rooms = skipped(
      ["Garden Villa", "no_priced_night"],
      ["Garden Villa", "terms_stale"],
      ["Deluxe", "no_priced_night"],
    );
    expect(found({ findings: rooms })).toMatchObject({
      blockers: ["prices_not_published"],
      result: { roomsWithoutPrice: ["Garden Villa", "Deluxe"] },
    });
    expect(found({ findings: skipped(["Deluxe", "not_published"]) })).toMatchObject({
      blockers: ["prices_not_published"],
      result: { roomsWithoutPrice: [] },
    });
  });

  it("compares Booking.com's minimum in EUR, and says so when it can't", () => {
    const findings = { example, lowest, skipped: [] };
    // 57,500 IDR is about 2.90 EUR.
    expect(found({ findings })).toMatchObject({
      blockers: ["price_below_minimum"],
      result: { priceBelowMinimum: lowest, lowestPriceUnchecked: null },
    });
    // Exactly the minimum goes out.
    expect(
      found({ findings: { ...findings, lowest: { ...lowest, price: "100000" } } }).blockers,
    ).toEqual([]);
    for (const toEur of [null, 0, Number.NaN])
      expect(found({ findings, toEur })).toMatchObject({
        blockers: [],
        result: { priceBelowMinimum: null, lowestPriceUnchecked: lowest },
      });
    // Airbnb has no such minimum.
    expect(found({ findings, ota: "airbnb" })).toMatchObject({
      blockers: [],
      result: { priceBelowMinimum: null, lowestPriceUnchecked: null },
    });
  });

  it("blocks on a changed offer, beside whatever else blocks", () => {
    expect(
      found({
        roomsWithChangedOffer: ["Deluxe", "Deluxe"],
        findings: { ...skipped(["Garden Villa", "no_priced_night"]), lowest },
      }),
    ).toMatchObject({
      blockers: ["prices_not_published", "offer_changed", "price_below_minimum"],
      result: { roomsWithChangedOffer: ["Deluxe"] },
    });
  });

  it("tries again while the prices are held, and leaves to us what publishing can't fix", () => {
    expect(step({ freshness: { propertyId: "hotel", error: "lock_timeout" } })).toEqual({
      kind: "busy",
    });
    expect(step({ freshness: { propertyId: "hotel", error: "unreadable" } })).toEqual({
      kind: "failed",
      problem: "prices_check_failed",
      reasons: ["unreadable"],
    });
    for (const reason of [
      "property_timezone_unavailable",
      "rate_unavailable",
      "candidate_limit",
      "invalid_configuration",
    ])
      expect(step({ findings: skipped(["Deluxe", reason], ["Villa", reason]) })).toEqual({
        kind: "failed",
        problem: "prices_check_failed",
        reasons: [reason],
      });
  });
});
