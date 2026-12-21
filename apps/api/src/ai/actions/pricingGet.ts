// The published prices and restrictions of a property's room types for a date window (VAY-2509;
// design note §3.2 pricing_get). The rules the Prices tab shows, cut to the window: seasons that
// cover a day of it, dated prices and restrictions inside it. Not a computed price per stay
// (that is availability_search, VAY-2533). The read takes the property's inventory lock, so it
// runs one at a time in the price lane (decision 206 point 1; VAY-2510's load test checks it).
import { z } from "zod";

import { inSeason, isoDate, rangeCheck } from "./actionDates.js";
import { defineComposedAction } from "./defineComposedAction.js";
import {
  pricingOffer,
  pricingRulesRead,
  capacityReviewedFields,
  sellPriceReviewedFields,
  type PricingOfferRead,
} from "./internalReads.js";

export const PRICING_MAX_NIGHTS = 62;

type PricingRules = {
  revision: number;
  currency: string;
  rooms: {
    roomTypeId: string;
    capacity: { total: number; adults: number; children: number };
    offers: PricingOfferRead[];
  }[];
};

const touches = (from: string, to: string) => (date: string) => date >= from && date <= to;
/** A recurring season touches the window when it holds any of its days. */
function seasonTouches(season: { from: string; through: string }, from: string, to: string) {
  for (let day = from; day <= to; ) {
    if (inSeason(day, season.from, season.through)) return true;
    day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  return false;
}

/** One offer with only the dated and seasonal entries that matter in the window. */
export function offerInWindow(offer: PricingOfferRead, from: string, to: string): PricingOfferRead {
  const inWindow = touches(from, to);
  const price: PricingOfferRead["price"] =
    offer.price.kind === "independent"
      ? {
          ...offer.price,
          calendar: {
            ...offer.price.calendar,
            seasons: offer.price.calendar.seasons.filter((s) => seasonTouches(s, from, to)),
            dates: offer.price.calendar.dates.filter((d) => inWindow(d.date)),
          },
        }
      : {
          ...offer.price,
          dateOverrides: offer.price.dateOverrides.filter((d) => inWindow(d.date)),
        };
  const restrictions: PricingOfferRead["restrictions"] =
    offer.restrictions.kind === "own"
      ? {
          ...offer.restrictions,
          seasons: offer.restrictions.seasons.filter((s) => seasonTouches(s, from, to)),
          dates: offer.restrictions.dates.filter((d) => inWindow(d.date)),
        }
      : offer.restrictions;
  return { ...offer, price, restrictions };
}

export const pricingGet = defineComposedAction({
  name: "pricing_get",
  version: 1,
  description:
    "Shows the published prices and booking rules of a property's room types for a window of " +
    "at most 62 nights (`from` and `to`, YYYY-MM-DD, both included), optionally for one " +
    "`roomTypeId`: each rate's base, monthly, weekday, seasonal and dated prices (in the " +
    "currency's minor units, e.g. cents), its meal, where it is sold, and its minimum stay, " +
    "maximum stay, closed-to-arrival/departure and stop-sell rules. A linked rate is its parent " +
    "rate plus an adjustment. These are the rules, not the price of a given stay.",
  input: {
    propertyId: z.uuid(),
    roomTypeId: z.uuid().optional(),
    from: isoDate,
    to: isoDate,
  },
  check: rangeCheck(PRICING_MAX_NIGHTS),
  uses: [pricingRulesRead],
  permission: "pms.rooms_rates.read",
  output: z.object({
    propertyId: z.string(),
    from: z.string(),
    to: z.string(),
    currency: z.string(),
    revision: z.number(),
    rooms: z.array(
      z.object({
        roomTypeId: z.string(),
        capacity: z.object({ total: z.number(), adults: z.number(), children: z.number() }),
        offers: z.array(pricingOffer),
      }),
    ),
  }),
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  lane: "pricing",
  maxAnswerBytes: 256 * 1024,
  reviewedBy: "Flamur Maliqi",
  mcpReviewedFields: {
    ...sellPriceReviewedFields("rooms[].offers[]"),
    ...capacityReviewedFields("rooms[]"),
  },
  async run(input, read) {
    const { propertyId, roomTypeId, from, to } = input as Record<string, string>;
    const rules = await read(pricingRulesRead, { propertyId });
    // The prices route answers 404 only while the property never published a price.
    if (!rules.ok && rules.error.code === "not_found") {
      return {
        ok: false,
        error: { code: "not_found", message: "This property has no published prices yet." },
      };
    }
    if (!rules.ok) return rules;
    const data = rules.data as PricingRules;
    const rooms = data.rooms.filter((room) => !roomTypeId || room.roomTypeId === roomTypeId);
    if (roomTypeId && rooms.length === 0) {
      return {
        ok: false,
        error: { code: "not_found", message: "This room type has no published prices." },
      };
    }
    return {
      ok: true,
      data: {
        propertyId,
        from,
        to,
        currency: data.currency,
        revision: data.revision,
        rooms: rooms.map((room) => ({
          ...room,
          offers: room.offers.map((offer) => offerInWindow(offer, from!, to!)),
        })),
      },
    };
  },
});
