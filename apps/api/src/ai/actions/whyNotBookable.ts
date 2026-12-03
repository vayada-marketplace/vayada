// Why a room type can't be booked on the booking page on a night (VAY-2509; design note §3.2
// why_not_bookable): the calendar (closed, sold out, blocked), the published prices (no rate on
// the booking page, stop sell, closed to arrival, minimum stay) and the rates guests can't pay
// for (payment not ready). Two causes have no read yet (the inventory rate gate and a room type
// that is closing): a night with no reason here says so in the description.
import { z } from "zod";

import { inSeason, isoDate, rangeCheck } from "./actionDates.js";
import { calendarDays } from "./calendarDays.js";
import { defineComposedAction } from "./defineComposedAction.js";
import {
  pricingRulesRead,
  ratesNotSellingRead,
  type PricingOfferRead,
  type RestrictionRulesRead,
} from "./internalReads.js";

export const WHY_NOT_BOOKABLE_MAX_NIGHTS = 14;

export const NOT_BOOKABLE_REASONS = [
  "closed",
  "sold_out",
  "blocked",
  "no_published_rate",
  "stop_sell",
  "closed_to_arrival",
  "min_stay",
  "payment_not_ready",
] as const;
type Reason = (typeof NOT_BOOKABLE_REASONS)[number];

type CalendarDay = {
  stayDate: string;
  roomTypeId: string;
  totalCount: number;
  blockedCount: number;
  availableCount: number;
  status: "open" | "closed" | "limited";
};
type PricingRoom = { roomTypeId: string; offers: PricingOfferRead[] };

/** The restrictions an offer has on a day: its own, or its linked parent's when it inherits. */
export function restrictionsOn(
  offer: PricingOfferRead,
  offers: readonly PricingOfferRead[],
  date: string,
): RestrictionRulesRead | null {
  let owner: PricingOfferRead | undefined = offer;
  const seen = new Set<string>();
  while (owner && owner.restrictions.kind === "inherit" && owner.price.kind === "linked") {
    if (seen.has(owner.id)) return null;
    seen.add(owner.id);
    const parentId: string = owner.price.parentId;
    owner = offers.find((candidate) => candidate.id === parentId);
  }
  const policy = owner?.restrictions;
  if (!policy || policy.kind !== "own") return null;
  return (
    policy.dates.find((entry) => entry.date === date)?.rules ??
    policy.seasons.find((entry) => inSeason(date, entry.from, entry.through))?.rules ??
    policy.rules
  );
}

/** Why one room type can't be booked on one night, from what vayada can read. */
export function nightReasons(
  day: CalendarDay,
  room: PricingRoom | undefined,
  notSelling: ReadonlySet<string> | null,
): { reasons: Reason[]; minStayNights: number | null } {
  const reasons: Reason[] = [];
  if (day.status === "closed") reasons.push("closed");
  if (day.availableCount <= 0) {
    if (day.totalCount - day.blockedCount > 0) reasons.push("sold_out");
    if (day.blockedCount > 0) reasons.push("blocked");
  }
  // The rates the booking page offers; a rate sold only on channels or not at all doesn't count.
  const onPage = room?.offers.filter((offer) => offer.sale === undefined) ?? [];
  if (!room || onPage.length === 0) {
    reasons.push("no_published_rate");
    return { reasons, minStayNights: null };
  }
  const rules = onPage.map((offer) => restrictionsOn(offer, room.offers, day.stayDate));
  const known = rules.filter((rule): rule is RestrictionRulesRead => rule !== null);
  if (known.length > 0 && known.every((rule) => rule.stopSell)) reasons.push("stop_sell");
  if (known.length > 0 && known.every((rule) => rule.closedToArrival)) {
    reasons.push("closed_to_arrival");
  }
  const minStay = known.length ? Math.min(...known.map((rule) => rule.minArrivalNights)) : null;
  if (minStay !== null && minStay > 1) reasons.push("min_stay");
  if (notSelling && onPage.every((offer) => notSelling.has(`${room.roomTypeId}:${offer.id}`))) {
    reasons.push("payment_not_ready");
  }
  return { reasons, minStayNights: minStay };
}

export const whyNotBookable = defineComposedAction({
  name: "why_not_bookable",
  version: 1,
  description:
    "Explains why a property's room types can't be booked on its booking page, night by night, " +
    "for at most 14 nights (`from` and `to`, YYYY-MM-DD, both included), optionally for one " +
    "`roomTypeId`. Reasons: closed (the calendar), sold_out, blocked (room blocks), " +
    "no_published_rate (no rate on the booking page), stop_sell, closed_to_arrival, min_stay " +
    "(arriving that night needs `minStayNights`), payment_not_ready (guests can't pay for any " +
    "of its rates yet). No reason means vayada sees nothing stopping it; if guests still can't " +
    "book, the cause is one this can't read (the inventory rate gate or a room type closing). " +
    "`pricesChecked` is false when the person may not read prices; `paymentChecked` is false " +
    "when payment_not_ready could not be checked (prices unread, or no access to it).",
  input: {
    propertyId: z.uuid(),
    roomTypeId: z.uuid().optional(),
    from: isoDate,
    to: isoDate,
  },
  check: rangeCheck(WHY_NOT_BOOKABLE_MAX_NIGHTS),
  uses: [calendarDays, pricingRulesRead, ratesNotSellingRead],
  permission: "pms.calendar.read",
  output: z.object({
    propertyId: z.string(),
    from: z.string(),
    to: z.string(),
    pricesChecked: z.boolean(),
    paymentChecked: z.boolean(),
    nights: z.array(
      z.object({
        stayDate: z.string(),
        roomTypeId: z.string(),
        free: z.number(),
        reasons: z.array(z.enum(NOT_BOOKABLE_REASONS)),
        minStayNights: z.number().nullable(),
      }),
    ),
  }),
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  lane: "pricing",
  reviewedBy: "Flamur Maliqi",
  mcpReviewedFields: {
    paymentChecked:
      "a yes or no: whether the rates guests can't pay for could be read, not a payment",
  },
  async run(input, read) {
    const { propertyId, roomTypeId, from, to } = input as Record<string, string>;
    const calendar = await read(calendarDays, { propertyId, from, to });
    if (!calendar.ok) return calendar;
    const prices = await read(pricingRulesRead, { propertyId });
    // No prices published yet answers 404: every room type then has no rate. No access leaves
    // prices out; any other failure (busy, unavailable) fails the answer, never "nothing wrong".
    if (!prices.ok && !["not_found", "not_allowed"].includes(prices.error.code)) return prices;
    const pricesKnown = prices.ok || prices.error.code === "not_found";
    const rooms = prices.ok ? (prices.data as { rooms: PricingRoom[] }).rooms : [];
    let notSelling: Set<string> | null = null;
    if (prices.ok) {
      const rates = await read(ratesNotSellingRead, { propertyId });
      if (!rates.ok && rates.error.code !== "not_allowed") return rates;
      if (rates.ok) {
        notSelling = new Set(
          (rates.data as { rates: { roomTypeId: string; offerId: string }[] }).rates.map(
            (rate) => `${rate.roomTypeId}:${rate.offerId}`,
          ),
        );
      }
    }
    const days = (calendar.data as { days: CalendarDay[] }).days.filter(
      (day) => !roomTypeId || day.roomTypeId === roomTypeId,
    );
    if (roomTypeId && days.length === 0) {
      return {
        ok: false,
        error: { code: "not_found", message: "This room type is not in the calendar." },
      };
    }
    return {
      ok: true,
      data: {
        propertyId,
        from,
        to,
        pricesChecked: pricesKnown,
        paymentChecked: notSelling !== null,
        nights: days.map((day) => {
          const room = rooms.find((candidate) => candidate.roomTypeId === day.roomTypeId);
          const { reasons, minStayNights } = pricesKnown
            ? nightReasons(day, room, notSelling)
            : nightReasons(day, { roomTypeId: day.roomTypeId, offers: [] }, null);
          return {
            stayDate: day.stayDate,
            roomTypeId: day.roomTypeId,
            free: Math.max(0, day.availableCount),
            // Without prices, only the calendar's reasons.
            reasons: pricesKnown ? reasons : reasons.filter((r) => r !== "no_published_rate"),
            minStayNights,
          };
        }),
      },
    };
  },
});
