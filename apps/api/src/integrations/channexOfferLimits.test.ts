import {
  parsePricingConfiguration,
  pricingConfigurationWithinLimits,
  type PricingConfiguration,
} from "@vayada/domain-pms";
import { describe, expect, it } from "vitest";

import { channexOfferChange } from "./channexOfferChange.js";
import { planChannexOfferConfiguration } from "./channexOfferConfiguration.js";

const rules = {
  minArrivalNights: 1,
  maxStayNights: null,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
};
/** A room for 3 adults and 2 children, every price in `mode`; `childMinor` prices children above 2. */
function room(mode: "occupancy" | "included_guests" | "per_person" | "flat", childMinor = "0") {
  const price =
    mode === "occupancy"
      ? { mode, amountsMinor: ["9000", "10000", "11000"] }
      : mode === "included_guests"
        ? {
            mode,
            baseGuests: 3,
            baseMinor: "12000",
            adjustments: [
              { kind: "percentage", basisPoints: -2000 },
              { kind: "fixed", deltaMinor: "-1000" },
              { kind: "fixed", deltaMinor: "0" },
            ],
          }
        : mode === "per_person"
          ? { mode, unitMinor: "4000" }
          : { mode, amountMinor: "10000" };
  const config = parsePricingConfiguration({
    version: "pricing.v2",
    propertyId: "property",
    roomTypeId: "room",
    revision: 1,
    currency: "EUR",
    capacity: { total: 5, adults: 3, children: 2 },
    children: {
      adultFromAge: 18,
      bands: [
        { fromAge: 0, throughAge: 2, nightlyMinor: "0", countsTowardCapacity: false },
        { fromAge: 3, throughAge: 17, nightlyMinor: childMinor, countsTowardCapacity: true },
      ],
    },
    offers: [
      {
        id: "flex",
        termsRevision: "t1",
        meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
        price: {
          kind: "independent",
          calendar: { base: price, months: [], seasons: [], weekdays: [], dates: [] },
        },
        restrictions: { kind: "own", rules, seasons: [], dates: [] },
      },
    ],
  });
  if (!config) throw new Error("fixture does not parse");
  return config;
}
const planned = (config: PricingConfiguration, primary: number) => {
  const plan = planChannexOfferConfiguration(config, "flex", primary);
  if (plan.kind !== "planned") throw new Error(plan.reason);
  return plan.configuration;
};

describe("a room type cut to a lowered guest limit at Channex (VAY-2696)", () => {
  it.each(["occupancy", "included_guests", "per_person", "flat"] as const)(
    "still plans a %s room cut from 3 to 2 adults, so its live rate for 3 is closed (fewer guests)",
    (mode) => {
      const live = planned(room(mode), 2);
      const cut = pricingConfigurationWithinLimits(room(mode), {
        total: 4,
        adults: 2,
        children: 2,
      })!;
      const plan = planned(cut, 2);
      expect(plan.options.map((option) => option.occupancy)).toEqual([1, 2]);
      expect(channexOfferChange(plan, live)).toEqual({ kind: "closed", reason: "fewer_guests" });
    },
  );

  it("plans nothing new for a room with priced children, as before the cut", () => {
    const before = planChannexOfferConfiguration(room("occupancy", "2500"), "flex", 2);
    const cut = pricingConfigurationWithinLimits(room("occupancy", "2500"), {
      total: 4,
      adults: 2,
      children: 2,
    })!;
    expect(before).toEqual({ kind: "unavailable", reason: "child_representation_unavailable" });
    expect(planChannexOfferConfiguration(cut, "flex", 2)).toEqual(before);
  });

  it("plans a room with priced children once it takes no children", () => {
    const cut = pricingConfigurationWithinLimits(room("occupancy", "2500"), {
      total: 2,
      adults: 2,
      children: 0,
    })!;
    expect(planned(cut, 2).options.map((option) => option.occupancy)).toEqual([1, 2]);
  });
});
