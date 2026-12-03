// A property's day at a glance, counts only (VAY-2509; design note §3.2 briefing_today): who
// arrives, leaves and stays, who isn't checked in yet, the bookings not confirmed yet, unread
// Inbox threads and open channel problems. Never a guest's name, a booking row or an amount (the
// amount due waits for the owner's finance opt-in). The first combined action (moved from
// VAY-2507): its parts the person may not read come back as null.
import { z } from "zod";

import { addDays, isoDate } from "./actionDates.js";
import { bookingsSearch } from "./bookings.js";
import { channelAlertsList } from "./channelAlertsList.js";
import { defineComposedAction } from "./defineComposedAction.js";
import { inboxUnreadRead } from "./internalReads.js";

/** Pages of 50 the briefing reads at most: a property with more stays is marked partial. */
const MAX_PAGES = 4;
const PAGE = 50;
/**
 * The bookings that arrive, stay and leave: the PMS dashboard's own list
 * (apps/pms-web/lib/dashboardBookings.ts). Drafts and bookings waiting for the hotel or a payment
 * are counted once, as not confirmed yet.
 */
const COUNTED = new Set(["confirmed", "checked_in", "in_house", "checked_out"]);
const IN_HOUSE = new Set(["checked_in", "in_house"]);

type Stay = {
  status: string;
  stay: { checkIn: string; checkOut: string };
};

export const briefingToday = defineComposedAction({
  name: "briefing_today",
  version: 1,
  description:
    "Gives one property's day at a glance as counts, for `date` (YYYY-MM-DD, the hotel's " +
    "today): arrivals, departures, bookings staying that night, guests checked in now, arrivals " +
    "not checked in yet, bookings not confirmed yet (waiting for the hotel's answer or a " +
    "payment), unread Inbox threads and open channel manager problems. Arrivals, departures and " +
    "stays count confirmed bookings only, as the PMS dashboard does. A count is null when the " +
    "person may not see it; `partial` is true when the hotel has more stays than the briefing " +
    "reads. No names or amounts: use bookings_search for the bookings themselves.",
  input: { propertyId: z.uuid(), date: isoDate },
  uses: [bookingsSearch, inboxUnreadRead, channelAlertsList],
  permission: "pms.reservation.read",
  output: z.object({
    propertyId: z.string(),
    date: z.string(),
    arrivals: z.number(),
    departures: z.number(),
    stayingTonight: z.number(),
    inHouse: z.number(),
    notCheckedIn: z.number(),
    awaitingConfirmation: z.number(),
    unreadThreads: z.number().nullable(),
    channelProblems: z.number().nullable(),
    partial: z.boolean(),
  }),
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  reviewedBy: "Flamur Maliqi",
  async run(input, read) {
    const { propertyId, date } = input as Record<string, string>;
    // Every stay touching the night before and the night of `date`: arrivals, stays, departures.
    const stays: Stay[] = [];
    let total = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await read(bookingsSearch, {
        propertyId,
        stayFrom: addDays(date!, -1),
        stayTo: addDays(date!, 1),
        limit: PAGE,
        offset: page * PAGE,
      });
      if (!result.ok) return result;
      const data = result.data as { items: Stay[]; pagination: { total: number } };
      stays.push(...data.items);
      total = data.pagination.total;
      if (stays.length >= total || data.items.length < PAGE) break;
    }
    const pending = await read(bookingsSearch, {
      propertyId,
      status: "pending_payment",
      limit: 1,
    });
    if (!pending.ok) return pending;
    // A part the person may not read is null; any other failure fails the briefing (try again),
    // so a busy read never looks like "no access".
    const unread = await read(inboxUnreadRead, { propertyId });
    if (!unread.ok && unread.error.code !== "not_allowed") return unread;
    const channel = await read(channelAlertsList, { propertyId });
    if (!channel.ok && channel.error.code !== "not_allowed") return channel;

    const live = stays.filter((booking) => COUNTED.has(booking.status));
    const arriving = live.filter((booking) => booking.stay.checkIn === date);
    return {
      ok: true,
      data: {
        propertyId,
        date,
        arrivals: arriving.length,
        departures: live.filter((booking) => booking.stay.checkOut === date).length,
        stayingTonight: live.filter(
          (booking) => booking.stay.checkIn <= date! && booking.stay.checkOut > date!,
        ).length,
        inHouse: live.filter((booking) => IN_HOUSE.has(booking.status)).length,
        notCheckedIn: arriving.filter((booking) => booking.status === "confirmed").length,
        awaitingConfirmation: (pending.data as { pagination: { total: number } }).pagination.total,
        unreadThreads: unread.ok ? (unread.data as { threadCount: number }).threadCount : null,
        channelProblems: channel.ok
          ? (channel.data as { problems: unknown[] }).problems.length
          : null,
        partial: stays.length < total,
      },
    };
  },
});
