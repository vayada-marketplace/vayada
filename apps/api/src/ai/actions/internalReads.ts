// Reads only combined actions use (VAY-2509): never offered as tools and never run on their own.
// Each still runs its route as the person, through its own allow-list, with the MCP safe slice:
// no guest data, contacts or money (sell prices are not money here, design note §3.2).
import { z } from "zod";

import { defineRouteAction } from "./defineRouteAction.js";

const isoDate = z.iso.date();

// Every mode the Prices tab can store (packages/domain-pms replacementPricing.ts RoomPrice).
const roomPrice = z.union([
  z.object({ mode: z.literal("flat"), amountMinor: z.string() }),
  z.object({ mode: z.literal("occupancy"), amountsMinor: z.array(z.string()) }),
  z.object({
    mode: z.literal("included_guests"),
    baseGuests: z.number(),
    baseMinor: z.string(),
    adjustments: z.array(
      z.union([
        z.object({ kind: z.literal("fixed"), deltaMinor: z.string() }),
        z.object({ kind: z.literal("percentage"), basisPoints: z.number() }),
      ]),
    ),
  }),
  z.object({ mode: z.literal("per_person"), unitMinor: z.string() }),
]);
const adjustment = z.union([
  z.object({ kind: z.literal("fixed"), deltaMinor: z.string() }),
  z.object({ kind: z.literal("percentage"), basisPoints: z.number() }),
]);
const restrictionRules = z.object({
  minArrivalNights: z.number(),
  maxStayNights: z.number().nullable(),
  closedToArrival: z.boolean(),
  closedToDeparture: z.boolean(),
  stopSell: z.boolean(),
});
const datePrice = z.object({ date: z.string(), price: roomPrice });

/** A room's sell price and its restrictions, as the Prices tab stores them. */
export const pricingOffer = z.object({
  id: z.string(),
  /** Missing: sold on the booking page and the channels. */
  sale: z.enum(["channels_only", "not_sold"]).optional(),
  meal: z.object({
    kind: z.enum(["room_only", "breakfast", "half_board", "full_board", "all_inclusive"]),
  }),
  price: z.union([
    z.object({
      kind: z.literal("independent"),
      calendar: z.object({
        base: roomPrice.nullable(),
        months: z.array(z.object({ month: z.number(), price: roomPrice })),
        seasons: z.array(
          z.object({
            name: z.string(),
            from: z.string(),
            through: z.string(),
            price: roomPrice,
          }),
        ),
        weekdays: z.array(z.object({ day: z.number(), adjustment })),
        dates: z.array(datePrice),
      }),
    }),
    z.object({
      kind: z.literal("linked"),
      parentId: z.string(),
      adjustment,
      dateOverrides: z.array(datePrice),
    }),
  ]),
  restrictions: z.union([
    z.object({
      kind: z.literal("own"),
      rules: restrictionRules,
      seasons: z.array(
        z.object({ from: z.string(), through: z.string(), rules: restrictionRules }),
      ),
      dates: z.array(z.object({ date: z.string(), rules: restrictionRules })),
    }),
    z.object({ kind: z.literal("inherit") }),
  ]),
});
export type PricingOfferRead = z.infer<typeof pricingOffer>;
export type RestrictionRulesRead = z.infer<typeof restrictionRules>;

/** Sell prices, not per-booking amounts: the price lists any guest sees (design note §3.2). */
const SELL_PRICE = "a sell price from the hotel's price list, not a booking's amount";

/** The MCP review of an offer's price fields, at `offers` (e.g. "rooms[].offers[]"). */
export function sellPriceReviewedFields(offers: string): Record<string, string> {
  const calendar = `${offers}.price.calendar`;
  const prices = [
    `${calendar}.base`,
    `${calendar}.months[].price`,
    `${calendar}.seasons[].price`,
    `${calendar}.dates[].price`,
    `${offers}.price.dateOverrides[].price`,
  ];
  return Object.fromEntries([
    ...prices.flatMap((price) => [
      [`${price}.amountMinor`, SELL_PRICE],
      [`${price}.amountsMinor`, SELL_PRICE],
      [`${price}.baseMinor`, SELL_PRICE],
      [`${price}.unitMinor`, SELL_PRICE],
      [`${price}.adjustments[].deltaMinor`, SELL_PRICE],
      [`${price}.baseGuests`, "how many guests a price includes, not guest data"],
    ]),
    [`${calendar}.weekdays[].adjustment.deltaMinor`, SELL_PRICE],
    [`${offers}.price.adjustment.deltaMinor`, SELL_PRICE],
    [`${calendar}.seasons[].name`, "the hotel's own season name, not a person's"],
  ]);
}

/** A room type's capacity: how many guests it takes, not an amount. */
export function capacityReviewedFields(rooms: string): Record<string, string> {
  return { [`${rooms}.capacity.total`]: "how many guests the room type takes, not money" };
}

/**
 * The Prices tab's published prices (GET .../pricing-v2). The read takes the property's inventory
 * lock and the account row, as a save does, so it runs one at a time in the price lane (VAY-2510).
 * Drops where each source came from, owner references and every draft.
 */
export const pricingRulesRead = defineRouteAction({
  name: "pricing_rules_read",
  version: 1,
  description: "Internal: the published prices and restrictions of every room type of a property.",
  route: "GET /api/pms/properties/:propertyId/pricing-v2",
  output: z.object({
    revision: z.number(),
    currency: z.string(),
    rooms: z.array(
      z.object({
        roomTypeId: z.string(),
        capacity: z.object({ total: z.number(), adults: z.number(), children: z.number() }),
        offers: z.array(pricingOffer),
      }),
    ),
  }),
  permission: "pms.rooms_rates.read",
  tier: "R1",
  surfaces: [],
  internal: true,
  lane: "pricing",
  reviewedBy: "VAY-2509",
  mcpReviewedFields: {
    ...sellPriceReviewedFields("rooms[].offers[]"),
    ...capacityReviewedFields("rooms[]"),
  },
});

/**
 * Published rates guests can't pay for now and why (GET .../pricing-v2/not-selling): the card or
 * a payment method isn't ready. Same price lane: it reads the published prices too.
 */
export const ratesNotSellingRead = defineRouteAction({
  name: "rates_not_selling_read",
  version: 1,
  description: "Internal: the published rates guests can't pay for now, and why.",
  route: "GET /api/pms/properties/:propertyId/pricing-v2/not-selling",
  output: z.object({
    rates: z.array(z.object({ roomTypeId: z.string(), offerId: z.string(), reason: z.string() })),
  }),
  permission: "pms.rooms_rates.read",
  tier: "R1",
  surfaces: [],
  internal: true,
  lane: "pricing",
  reviewedBy: "VAY-2509",
});

/** How many guest threads wait unread in the PMS Inbox: a count, never a message. */
export const inboxUnreadRead = defineRouteAction({
  name: "inbox_unread_read",
  version: 1,
  description: "Internal: how many PMS Inbox threads are unread.",
  route: "GET /api/pms/properties/:propertyId/messaging/unread-count",
  output: z.object({ threadCount: z.number() }),
  permission: "pms.inbox.read",
  tier: "R1",
  surfaces: [],
  internal: true,
  contractVersion: "native-guest-inbox.v2",
  reviewedBy: "VAY-2509",
});

const revenueStats = z.object({
  bookingCount: z.number(),
  pageViewCount: z.number(),
});

/**
 * Booking Admin's dashboard numbers for a period and the one to compare with: direct bookings
 * made in it and the booking page's views. Revenue and average rate stay out until the owner's
 * finance opt-in (decision 206).
 */
export const bookingStatsRead = defineRouteAction({
  name: "booking_stats_read",
  version: 1,
  description: "Internal: direct bookings made and booking page views in two periods.",
  route: "GET /api/booking/properties/:propertyId/dashboard/stats",
  query: {
    periodStart: isoDate,
    periodEnd: isoDate,
    previousPeriodStart: isoDate,
    previousPeriodEnd: isoDate,
  },
  output: z.object({
    metrics: z.object({ current: revenueStats, previous: revenueStats }),
  }),
  permission: "booking.analytics.read",
  tier: "R1",
  surfaces: [],
  internal: true,
  contractVersion: "booking-dashboard.v1",
  reviewedBy: "VAY-2509",
});

/** Every channel's bookings made in a period (Booking Admin's source mix), counts only. */
export const bookingSourcesRead = defineRouteAction({
  name: "booking_sources_read",
  version: 1,
  description: "Internal: bookings made in a period by channel or direct source.",
  route: "GET /api/booking/properties/:propertyId/dashboard/bookings-by-source",
  query: { periodStart: isoDate, periodEnd: isoDate },
  output: z.object({
    sourceMix: z.object({
      items: z.array(z.object({ source: z.string(), bookingCount: z.number() })),
    }),
  }),
  permission: "booking.analytics.read",
  tier: "R1",
  surfaces: [],
  internal: true,
  contractVersion: "booking-dashboard.v1",
  reviewedBy: "VAY-2509",
});

export const INTERNAL_READS = [
  pricingRulesRead,
  ratesNotSellingRead,
  inboxUnreadRead,
  bookingStatsRead,
  bookingSourcesRead,
] as const;
