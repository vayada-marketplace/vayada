import { describe, expect, it } from "vitest";
import { calculateReplacementRoomStay } from "./replacementPricingCalculator.js";
import {
  parsePricingConfiguration,
  type PricingConfiguration,
  type PricingOffer,
} from "./replacementPricingConfiguration.js";
import { pricingConfigurationWithinLimits } from "./replacementPricingLimits.js";

const rules = {
  minArrivalNights: 1,
  maxStayNights: null,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
};
/** A room for 4 guests (3 adults, 2 children) with a base, a month, a season and a date price, and a linked offer
 * with its own date price, every price in `mode`. */
function room(mode: "occupancy" | "included_guests" | "per_person", currency = "EUR") {
  const step = currency === "IDR" ? 100000n : 100n;
  const at = (minor: bigint) => {
    if (mode === "per_person") return { mode, unitMinor: String(minor) };
    if (mode === "occupancy")
      return { mode, amountsMinor: [1n, 2n, 3n].map((n) => String(minor + n * step)) };
    return {
      mode,
      baseGuests: 3,
      baseMinor: String(minor),
      adjustments: [
        { kind: "percentage", basisPoints: -1750 },
        { kind: "fixed", deltaMinor: String(-step) },
        { kind: "fixed", deltaMinor: "0" },
      ],
    };
  };
  const config = {
    version: "pricing.v2",
    propertyId: "property",
    roomTypeId: "room",
    revision: 1,
    currency,
    capacity: { total: 4, adults: 3, children: 2 },
    children: {
      adultFromAge: 12,
      bands: [
        { fromAge: 0, throughAge: 2, nightlyMinor: "0", countsTowardCapacity: false },
        { fromAge: 3, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: true },
      ],
    },
    offers: [
      {
        id: "flex",
        termsRevision: "t1",
        meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
        price: {
          kind: "independent",
          calendar: {
            base: at(100n * step),
            months: [{ month: 8, price: at(130n * step) }],
            seasons: [
              {
                name: "High",
                tier: "high",
                from: "12-20",
                through: "01-05",
                price: at(170n * step),
              },
            ],
            weekdays: [{ day: 5, adjustment: { kind: "percentage", basisPoints: 1250 } }],
            dates: [{ date: "2026-12-31", price: at(250n * step) }],
          },
        },
        restrictions: { kind: "own", rules, seasons: [], dates: [] },
      },
      {
        id: "nr",
        termsRevision: "t2",
        meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
        price: {
          kind: "linked",
          parentId: "flex",
          adjustment: { kind: "percentage", basisPoints: -1000 },
          dateOverrides: [{ date: "2026-12-24", price: at(190n * step) }],
        },
        restrictions: { kind: "inherit" },
      },
    ] as PricingOffer[],
  };
  const parsed = parsePricingConfiguration(config);
  if (!parsed) throw new Error("fixture does not parse");
  return parsed;
}
/** Every night's price of both offers for these guests, across the base, month, season, weekday and date prices. */
function prices(config: PricingConfiguration, adults: number, children: number[] = []) {
  return ["flex", "nr"].flatMap((offerId) =>
    ["2026-03-10", "2026-08-11", "2026-08-14", "2026-12-24", "2026-12-31", "2027-01-02"].map(
      (checkIn) => {
        const result = calculateReplacementRoomStay(config, {
          propertyId: "property",
          roomTypeId: "room",
          offerId,
          expectedRevision: 1,
          expectedTermsRevisions: { flex: "t1", nr: "t2" },
          checkIn,
          checkOut: new Date(Date.parse(checkIn) + 86_400_000).toISOString().slice(0, 10),
          guests: { adults, childAgesAtCheckIn: children },
        });
        return result.kind === "unavailable" ? result.reason : result.totalMinor;
      },
    ),
  );
}

describe("saved prices against a room's guest limits now (VAY-2696)", () => {
  it("keeps prices that fit as they are: the same limits, or limits raised since", () => {
    const config = room("occupancy");
    expect(pricingConfigurationWithinLimits(config, { total: 4, adults: 3, children: 2 })).toBe(
      config,
    );
    expect(pricingConfigurationWithinLimits(config, { total: 6, adults: 5, children: 4 })).toBe(
      config,
    );
  });

  it.each(["occupancy", "included_guests", "per_person"] as const)(
    "cuts %s prices to fewer adults: the same price for each guest count the room still takes, none above",
    (mode) => {
      for (const currency of ["EUR", "IDR"]) {
        const config = room(mode, currency);
        const cut = pricingConfigurationWithinLimits(config, { total: 4, adults: 2, children: 2 });
        expect(cut?.capacity).toEqual({ total: 4, adults: 2, children: 2 });
        for (const adults of [1, 2]) {
          expect(prices(cut!, adults)).toEqual(prices(config, adults));
          expect(prices(cut!, adults)).not.toContain("invalid_guests");
        }
        expect(prices(config, 3)).not.toContain("invalid_guests");
        expect(new Set(prices(cut!, 3))).toEqual(new Set(["invalid_guests"]));
        // A child who counts toward the room still fits next to 2 adults, as before.
        expect(prices(cut!, 2, [5])).toEqual(prices(config, 2, [5]));
      }
    },
  );

  it("leaves the prices alone when only the total or the children are lower", () => {
    const config = room("included_guests");
    const fewerChildren = pricingConfigurationWithinLimits(config, {
      total: 3,
      adults: 3,
      children: 0,
    });
    expect(fewerChildren?.capacity).toEqual({ total: 3, adults: 3, children: 0 });
    expect(fewerChildren?.offers).toEqual(config.offers);
    expect(prices(fewerChildren!, 3)).toEqual(prices(config, 3));
    expect(new Set(prices(fewerChildren!, 2, [5]))).toEqual(new Set(["invalid_guests"]));
    expect(new Set(prices(fewerChildren!, 2, [1, 1]))).toEqual(new Set(["invalid_guests"]));
  });

  it("never keeps more adults or children than the new total", () => {
    const cut = pricingConfigurationWithinLimits(room("occupancy"), {
      total: 1,
      adults: 3,
      children: 2,
    });
    expect(cut?.capacity).toEqual({ total: 1, adults: 1, children: 1 });
    expect(prices(cut!, 1)).toEqual(prices(room("occupancy"), 1));
    expect(new Set(prices(cut!, 2))).toEqual(new Set(["invalid_guests"]));
  });
});
