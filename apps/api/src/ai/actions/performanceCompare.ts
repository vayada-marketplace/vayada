// A period against the same dates last year (VAY-2509; design note §3.2 performance_compare):
// direct bookings made and booking page views (Booking Admin's dashboard), bookings by channel,
// and room nights sold and occupancy (the PMS calendar). No revenue or average rate until the
// owner's finance opt-in (decision 206 point 8). Most hotels' history in the new system starts in
// 2026, so last year is often empty: then it says "no data for last year" instead of zeros.
import { z } from "zod";

import { aYearEarlier, isoDate, nightsIncluded, rangeCheck } from "./actionDates.js";
import { calendarDays } from "./calendarDays.js";
import {
  defineComposedAction,
  type BaseRead,
  type BaseReadResult,
} from "./defineComposedAction.js";
import { bookingSourcesRead, bookingStatsRead } from "./internalReads.js";

export const PERFORMANCE_MAX_NIGHTS = 31;

const period = z.object({
  from: z.string(),
  to: z.string(),
  /** Nights in the period: last year has one fewer when this period spans 29 February. */
  nights: z.number(),
  bookingsMade: z.number(),
  bookingPageViews: z.number(),
  /** Null when the person may not read the PMS calendar. */
  roomNightsSold: z.number().nullable(),
  roomNights: z.number().nullable(),
  blockedRoomNights: z.number().nullable(),
  /** Room nights sold ÷ all room nights, blocked ones included, as the dashboard counts. */
  occupancyPercent: z.number().nullable(),
  sources: z.array(z.object({ source: z.string(), bookings: z.number() })).nullable(),
});
type Period = z.infer<typeof period>;

type Failed = Extract<BaseReadResult, { ok: false }>;
/** A failure that isn't "no access" (busy, unavailable): it fails the answer, never reads as null. */
const failed = (result: BaseReadResult): result is Failed =>
  !result.ok && result.error.code !== "not_allowed";

async function occupancy(read: BaseRead, propertyId: string, from: string, to: string) {
  const calendar = await read(calendarDays, { propertyId, from, to });
  if (failed(calendar)) return calendar;
  if (!calendar.ok) return { roomNightsSold: null, roomNights: null, blockedRoomNights: null };
  const days = (
    calendar.data as { days: { totalCount: number; occupiedCount: number; blockedCount: number }[] }
  ).days;
  const sum = (pick: (day: (typeof days)[number]) => number) =>
    days.reduce((total, day) => total + pick(day), 0);
  return {
    roomNightsSold: sum((day) => day.occupiedCount),
    roomNights: sum((day) => day.totalCount),
    blockedRoomNights: sum((day) => day.blockedCount),
  };
}

async function sources(read: BaseRead, propertyId: string, from: string, to: string) {
  const mix = await read(bookingSourcesRead, { propertyId, periodStart: from, periodEnd: to });
  if (failed(mix)) return mix;
  if (!mix.ok) return null;
  return (
    (
      mix.data as { sourceMix: { items: { source: string; bookingCount: number }[] } }
    ).sourceMix.items
      .map((item) => ({ source: item.source, bookings: item.bookingCount }))
      // The route sorts by booking value: by bookings and name instead, so the order never
      // tells which channel earned most (no revenue before the owner's finance opt-in).
      .sort((a, b) => b.bookings - a.bookings || a.source.localeCompare(b.source))
  );
}

const percent = (sold: number | null, all: number | null) =>
  sold === null || !all ? null : Math.round((sold / all) * 1000) / 10;

export const performanceCompare = defineComposedAction({
  name: "performance_compare",
  version: 1,
  description:
    "Compares a period of at most 31 nights (`from` and `to`, YYYY-MM-DD, both included) with " +
    "the same dates last year: direct bookings made in it, booking page views, bookings by " +
    "channel (most bookings first), room nights sold and occupancy, with each period's `nights`. " +
    "No revenue or average rate. `lastYear` is null " +
    "with `lastYearHasData` false when there is no data for last year (common: most hotels' history in " +
    "vayada starts in 2026). Room nights and occupancy are null when the person may not read the " +
    "PMS calendar.",
  input: { propertyId: z.uuid(), from: isoDate, to: isoDate },
  check: rangeCheck(PERFORMANCE_MAX_NIGHTS),
  uses: [bookingStatsRead, bookingSourcesRead, calendarDays],
  permission: "booking.analytics.read",
  output: z.object({
    propertyId: z.string(),
    thisPeriod: period,
    lastYear: period.nullable(),
    /** False: no data for last year at all, so `lastYear` is null rather than zeros. */
    lastYearHasData: z.boolean(),
  }),
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  reviewedBy: "Flamur Maliqi",
  async run(input, read) {
    const { propertyId, from, to } = input as Record<string, string>;
    const lastFrom = aYearEarlier(from!);
    const lastTo = aYearEarlier(to!);
    const stats = await read(bookingStatsRead, {
      propertyId,
      periodStart: from,
      periodEnd: to,
      previousPeriodStart: lastFrom,
      previousPeriodEnd: lastTo,
    });
    if (!stats.ok) return stats;
    const metrics = (
      stats.data as {
        metrics: Record<"current" | "previous", { bookingCount: number; pageViewCount: number }>;
      }
    ).metrics;
    const build = async (
      range: { from: string; to: string },
      counts: { bookingCount: number; pageViewCount: number },
    ): Promise<Period | Failed> => {
      const nights = await occupancy(read, propertyId!, range.from, range.to);
      if ("ok" in nights) return nights;
      const mix = await sources(read, propertyId!, range.from, range.to);
      if (mix && "ok" in mix) return mix;
      return {
        ...range,
        nights: nightsIncluded(range.from, range.to),
        bookingsMade: counts.bookingCount,
        bookingPageViews: counts.pageViewCount,
        ...nights,
        occupancyPercent: percent(nights.roomNightsSold, nights.roomNights),
        sources: mix,
      };
    };
    const thisPeriod = await build({ from: from!, to: to! }, metrics.current);
    if ("ok" in thisPeriod) return thisPeriod;
    const lastYear = await build({ from: lastFrom, to: lastTo }, metrics.previous);
    if ("ok" in lastYear) return lastYear;
    const empty =
      lastYear.bookingsMade === 0 &&
      lastYear.bookingPageViews === 0 &&
      !lastYear.roomNightsSold &&
      !(lastYear.sources ?? []).some((source) => source.bookings > 0);
    return {
      ok: true,
      data: {
        propertyId,
        thisPeriod,
        lastYear: empty ? null : lastYear,
        lastYearHasData: !empty,
      },
    };
  },
});
