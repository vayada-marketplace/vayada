// The limits of a promo code made by AI (VAY-2527, decision 257).
import { describe, expect, it } from "vitest";

import {
  aiPromoLimitBreaches,
  aiPromoRefusal,
  lastAiPromoDay,
  promoDayText,
  utcDay,
} from "./aiPromoLimits.js";

const TODAY = "2026-12-09";
const inside = {
  discountType: "percentage",
  discountValue: "15",
  validUntil: "2027-01-31",
  maxUses: 10,
  isActive: false,
};

describe("a promo code made by AI (VAY-2527)", () => {
  it("writes days the way people read them, and ends at most 90 days from today (UTC)", () => {
    expect(utcDay(new Date("2026-12-09T23:59:59Z"))).toBe("2026-12-09");
    expect(promoDayText("2027-03-05")).toBe("Fri 5 Mar 2027");
    expect(lastAiPromoDay(TODAY)).toBe("2027-03-09");
  });

  it("stays inside the limits: at most 20% off, an end date at most 90 days away, at most 20 uses, off", () => {
    expect(aiPromoLimitBreaches(inside, TODAY)).toEqual([]);
    expect(
      aiPromoLimitBreaches(
        { ...inside, discountValue: "20.00", validUntil: "2027-03-09", maxUses: 20 },
        TODAY,
      ),
    ).toEqual([]);
    // Ending today is still inside.
    expect(aiPromoLimitBreaches({ ...inside, validUntil: TODAY }, TODAY)).toEqual([]);
  });

  it.each([
    [
      "an amount off",
      { discountType: "fixed", discountValue: "30" },
      "An amount off: a code made by AI takes a percentage, at most 20% off.",
    ],
    ["more than 20% off", { discountValue: "20.01" }, "20.01% off: at most 20% off."],
    ["0% off", { discountValue: "0" }, "0% off: at most 20% off."],
    [
      "no end date",
      { validUntil: undefined },
      "No end date: it needs one, at most 90 days away (Tue 9 Mar 2027).",
    ],
    [
      "an end date too far away",
      { validUntil: "2027-03-10" },
      "Ends Wed 10 Mar 2027: at most 90 days away (Tue 9 Mar 2027).",
    ],
    [
      "an end date that has passed",
      { validUntil: "2026-12-08" },
      "Ends Tue 8 Dec 2026: that day has passed.",
    ],
    ["no use limit", { maxUses: undefined }, "No use limit: it needs one, at most 20 uses."],
    ["a null use limit", { maxUses: null }, "No use limit: it needs one, at most 20 uses."],
    ["more than 20 uses", { maxUses: 21 }, "21 uses: at most 20 uses."],
    ["switched on", { isActive: true }, "Switched on: a code made by AI starts switched off."],
    [
      "switched on by default",
      { isActive: undefined },
      "Switched on: a code made by AI starts switched off.",
    ],
  ])("refuses %s", (_label, change, breach) => {
    expect(aiPromoLimitBreaches({ ...inside, ...change }, TODAY)).toEqual([breach]);
  });

  it("names every limit the code goes past, then how a person makes it by hand", () => {
    expect(aiPromoRefusal(["50% off: at most 20% off.", "21 uses: at most 20 uses."])).toBe(
      [
        "vayada can't make this code. Codes made by AI can be at most 20% off, need an end date " +
          "at most 90 days away and at most 20 uses.",
        "50% off: at most 20% off.",
        "21 uses: at most 20 uses.",
        "The person can make this code by hand in Booking Admin › Promos.",
      ].join("\n"),
    );
  });
});
