// prices_change@1 (VAY-2526): what vayada keeps when the AI asks (the exact prices it planned from
// the prices published now, and whether the card shows the charges statement), and its no past
// the AI's limits or when nothing would change.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { GARDEN, pricedRoom, pricesBasis, VILLA } from "./pricesChange.fixtures.js";
import { pricingBulkChangePlanSha256 } from "../../domains/pricingBulkChange.js";
import { assessPricesChange, parsePricesChangeBasis, pricesChange } from "./pricesChange.js";

const P = "cccccccc-0000-4000-8000-000000000001";
const ask = {
  propertyId: P,
  from: "2026-12-20",
  through: "2026-12-21",
  change: { kind: "percent", basisPoints: 1500 },
  rounding: "whole",
};
const state = pricesChange.currentState!;
const refusal = (input: Record<string, unknown>, answer: unknown = pricesBasis(P)) =>
  state.refusal!(answer, input);

describe("prices_change@1 (VAY-2526)", () => {
  it("keeps the prices it planned from the read, and the statement its card shows", () => {
    const answer = pricesBasis(P);
    expect(refusal(ask, answer)).toBeNull();
    const values = state.pick(answer, ask)!;
    // VAY-2641: the plan's fingerprint and counts, not every price (two room types, two rates,
    // two nights).
    const { planned } = assessPricesChange(answer, ask);
    if (!planned.ok) throw new Error("not planned");
    expect(values).toEqual({
      expectedRevision: 7,
      planSha256: pricingBulkChangePlanSha256(planned.plan),
      priceCount: 8,
      minStayCount: 0,
      chargesStatement: true,
    });
    expect(planned.plan.prices[0]).toEqual({
      roomTypeId: GARDEN,
      offerId: "flex",
      date: "2026-12-20",
      fromMinor: "14000",
      toMinor: "16100",
    });
    // Every precondition fits the change's own input, as proposeChange checks.
    expect(pricesChange.requestInput.safeParse({ ...ask, ...values }).success).toBe(true);
    // Prices on the hotel's fixed charge policy keep it: no statement on the card.
    expect(state.pick(pricesBasis(P, { charges: "fixed_policy" }), ask)).toMatchObject({
      chargesStatement: false,
    });
    // The read and the pick plan once.
    expect(assessPricesChange(answer, ask)).toBe(assessPricesChange(answer, ask));
  });

  it("says no past the AI's limits in vayada's words, naming each limit", () => {
    // Nine nights, 34 prices: inside the 1,000 (VAY-2641); a minimum stay of 31 nights is not.
    expect(refusal({ ...ask, through: "2026-12-28" })).toBeNull();
    const long = refusal({ ...ask, through: "2026-12-28", minStayNights: 31 });
    expect(long).toEqual({
      code: "outside_limits",
      message: [
        "vayada can't make this change. AI can change prices for at most 90 nights still to " +
          "come, at most 1000 prices and 1000 minimum stays at once, move a price by at most " +
          "15% and set a minimum stay of at most 30 nights.",
        "AI can set a minimum stay of 30 nights at most. Set longer ones in Rooms & Rates.",
        "The person can change these prices by hand in Rooms & Rates.",
      ].join("\n"),
      limits: ["AI can set a minimum stay of 30 nights at most. Set longer ones in Rooms & Rates."],
    });
    expect(refusal({ ...ask, change: { kind: "percent", basisPoints: -1600 } })).toMatchObject({
      code: "outside_limits",
      limits: ["AI can move a price by 15% at most. Make bigger changes in Rooms & Rates."],
    });
    // €30 on €140 is 21%.
    expect(refusal({ ...ask, change: { kind: "amount", deltaMinor: "3000" } })).toMatchObject({
      code: "outside_limits",
    });
    expect(refusal({ ...ask, change: { kind: "amount", deltaMinor: "1000" } })).toBeNull();
  });

  it("says no when the published prices give nothing to change, and why", () => {
    expect(refusal({ ...ask, from: "2026-12-01", through: "2026-12-05" })).toEqual({
      code: "invalid_input",
      message: "These nights have already passed.",
    });
    expect(refusal({ ...ask, roomTypeIds: [randomUUID()] })).toMatchObject({ code: "not_found" });
    // Garden Room's own price on 31 Dec stays: also one an earlier AI change set.
    expect(
      refusal({ ...ask, roomTypeIds: [GARDEN], from: "2026-12-31", through: "2026-12-31" }),
    ).toEqual({
      code: "invalid_input",
      message: expect.stringContaining("own price (set by hand or by an earlier change)"),
    });
    expect(refusal({ ...ask, change: { kind: "amount", deltaMinor: "-15000" } })).toEqual({
      code: "invalid_input",
      message: "A price would drop to zero or below.",
    });
    const shortStays = pricesBasis(P, {
      rooms: [
        {
          ...pricedRoom(P, VILLA, "26000"),
          offers: pricedRoom(P, VILLA, "26000").offers.map((offer) =>
            offer.restrictions.kind === "own"
              ? {
                  ...offer,
                  restrictions: {
                    ...offer.restrictions,
                    rules: { ...offer.restrictions.rules, maxStayNights: 2 },
                  },
                }
              : offer,
          ),
        },
      ],
    });
    expect(refusal({ ...ask, minStayNights: 3 }, shortStays)).toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("maximum stay"),
    });
    // No active room type with prices: a no in words, not "try again".
    expect(refusal(ask, pricesBasis(P, { rooms: [] }))).toEqual({
      code: "invalid_input",
      message: expect.stringContaining("can't plan this change"),
    });
    expect(state.pick(pricesBasis(P, { rooms: [] }), ask)).toBeNull();
    // Never published: the read's 404 gets vayada's words.
    expect(state.missing).toEqual({
      code: "not_found",
      message: expect.stringContaining("no published prices"),
    });
  });

  it("reads nothing but the bulk change's own answer", () => {
    const answer = pricesBasis(P);
    expect(parsePricesChangeBasis(answer)).toEqual(answer);
    for (const bad of [
      null,
      [],
      { ...answer, chargesReference: "booking.fixed-charge-policy.v1:3" },
      { ...answer, revision: 0 },
      { ...answer, today: "9 Dec" },
      { ...answer, charges: "none" },
      { ...answer, rooms: [{ roomTypeId: GARDEN }] },
    ]) {
      expect(parsePricesChangeBasis(bad), JSON.stringify(bad)).toBeNull();
    }
    // Another answer: nothing to compare with, so readCurrentState makes it "unavailable".
    expect(() => refusal(ask, { revision: 7 })).toThrow();
    expect(() => state.pick({ revision: 7 }, ask)).toThrow();
  });
});
