import type { PricingConfiguration, PricingOffer } from "@vayada/domain-pms";
import { describe, expect, it } from "vitest";

import {
  channexChildrenPriceNeutral,
  channexChildrenPriceProblems,
} from "./channexOfferConfiguration.js";

const room = (
  children: Partial<{ places: number; adultFromAge: number; nightlyMinor: string }> = {},
) =>
  ({
    capacity: { total: 3, adults: 2, children: children.places ?? 1 },
    children: {
      adultFromAge: children.adultFromAge ?? 18,
      bands: [{ nightlyMinor: "0" }, { nightlyMinor: children.nightlyMinor ?? "0" }],
    },
  }) as unknown as PricingConfiguration;
const offer = (charge: PricingOffer["meal"]["charge"]) =>
  ({ id: "o", meal: { kind: "breakfast", charge } }) as unknown as PricingOffer;
const flat = offer({ kind: "room", amountMinor: "500" });
const perPerson = (child: string) =>
  offer({ kind: "person", adultMinor: "500", childBandAmountsMinor: ["0", child] });

describe("VAY-2670 what makes children change an offer's price", () => {
  it.each([
    ["no places for children", room({ places: 0, adultFromAge: 12, nightlyMinor: "5" }), flat, []],
    ["free children, adults from 18", room(), flat, []],
    ["adults from 12", room({ adultFromAge: 12 }), flat, ["adult_age_under_18"]],
    ["a child price", room({ nightlyMinor: "5" }), flat, ["priced_children"]],
    ["a child's meal price", room(), perPerson("100"), ["priced_child_meals"]],
    ["a free child's meal", room(), perPerson("0"), []],
    [
      "all three",
      room({ adultFromAge: 12, nightlyMinor: "5" }),
      perPerson("100"),
      ["adult_age_under_18", "priced_children", "priced_child_meals"],
    ],
  ] as const)("%s", (_case, configuration, one, problems) => {
    expect(channexChildrenPriceProblems(configuration, [one])).toEqual(problems);
    // The offer plan refuses exactly the offers that have a problem.
    expect(channexChildrenPriceNeutral(configuration, one)).toBe(problems.length === 0);
  });
});
