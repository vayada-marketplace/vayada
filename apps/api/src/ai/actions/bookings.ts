// Bookings of one property (VAY-2509; design note §3.2 bookings_search / bookings_get). The safe
// slice for outside AI apps: references, dates, rooms, status and guest counts. No guest name,
// contact, request or note, no amount, payment or refund (money waits for the owner's finance
// opt-in, P4). The search takes a reference or a name; when an AI runs it, the route never
// matches guest emails or phone numbers (decision 206, VAY-2510 plan decision 4).
import { z } from "zod";

import { defineRouteAction } from "./defineRouteAction.js";

/** The most bookings one call returns (VAY-2510's 50-row rule for AI lists). */
export const BOOKINGS_MAX_ROWS = 50;
/** At most about two months of stays per call, as for the calendar. */
export const BOOKINGS_MAX_STAY_NIGHTS = 62;

const isoDate = z.iso.date();
const nights = (from: unknown, to: unknown) =>
  (Date.parse(String(to)) - Date.parse(String(from))) / 86_400_000;

const stay = z.object({
  checkIn: z.string(),
  checkOut: z.string(),
  adults: z.number(),
  children: z.number(),
});

const assignment = z.object({
  roomTypeId: z.string(),
  roomId: z.string().nullable(),
  roomNumber: z.string().nullable(),
  assignmentStatus: z.enum([
    "pending",
    "assigned",
    "checked_in",
    "in_house",
    "checked_out",
    "canceled",
    "released",
  ]),
  /** Where the stay came from per room, e.g. "direct" or "booking_com": no OTA codes. */
  channel: z.string(),
});

const booking = {
  guestBookingId: z.string(),
  bookingReference: z.string(),
  status: z.string(),
  source: z.enum(["direct_booking", "channel", "manual", "migration"]),
  stay,
  roomCount: z.number().optional(),
  assignments: z.array(assignment),
  checkin: z.object({ completedAt: z.string().nullable() }),
  checkout: z.object({ completedAt: z.string().nullable() }),
  /** A booking request waits for the hotel's answer until then. */
  hostResponseDeadlineAt: z.string().nullable().optional(),
};

/** The booking's own id and the hotel's own add-on names are not guest data. */
const REVIEWED_ID = "the booking's own id (a UUID), not guest data";

export const bookingsSearch = defineRouteAction({
  name: "bookings_search",
  version: 1,
  description:
    "Finds bookings of one property, earliest arrival first, up to 50 per call. Give `search` (a " +
    "booking reference or a guest's name, never an email or phone number), or arrivals between " +
    "`arrivalFrom` and `arrivalTo`, or stays overlapping `stayFrom` to `stayTo` (at most 62 " +
    "nights; not combined with the other filters). `status` narrows to one status, e.g. " +
    "confirmed, canceled, checked_in. Returns references, dates, rooms, status and guest counts; " +
    "no guest names, contacts or amounts. Page with `limit` and `offset`.",
  route: "GET /api/pms/properties/:propertyId/reservations",
  query: {
    search: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[^@%_]*$/, "search by a booking reference or a name, not an email")
      .optional(),
    status: z
      .string()
      .regex(/^[a-z_]{2,30}$/)
      .optional(),
    arrivalFrom: isoDate.optional(),
    arrivalTo: isoDate.optional(),
    stayFrom: isoDate.optional(),
    stayTo: isoDate.optional(),
    limit: z.number().int().min(1).max(BOOKINGS_MAX_ROWS).default(20),
    offset: z.number().int().min(0).max(10_000).default(0),
  },
  check: (input) => {
    const { search, status, arrivalFrom, arrivalTo, stayFrom, stayTo } = input;
    if ((stayFrom === undefined) !== (stayTo === undefined)) {
      return "give both stayFrom and stayTo";
    }
    if (stayFrom !== undefined) {
      if (search !== undefined || status !== undefined || arrivalFrom || arrivalTo) {
        return "a stay range can't be combined with search, status or arrival dates";
      }
      const length = nights(stayFrom, stayTo);
      if (!(length >= 1)) return "stayTo must be after stayFrom";
      if (length > BOOKINGS_MAX_STAY_NIGHTS) {
        return `ask for at most ${BOOKINGS_MAX_STAY_NIGHTS} nights of stays`;
      }
    }
    if (arrivalFrom && arrivalTo && nights(arrivalFrom, arrivalTo) < 0) {
      return "arrivalTo must be on or after arrivalFrom";
    }
    return null;
  },
  output: z.object({
    propertyId: z.string(),
    items: z.array(z.object(booking)),
    pagination: z.object({ total: z.number(), limit: z.number(), offset: z.number() }),
  }),
  permission: "pms.reservation.read",
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2509",
  mcpReviewedFields: {
    "items[].guestBookingId": REVIEWED_ID,
    "pagination.total": "how many bookings matched, not an amount of money",
  },
});

export const bookingsGet = defineRouteAction({
  name: "bookings_get",
  version: 1,
  description:
    "Reads one booking of a property by its id (guestBookingId from bookings_search): " +
    "reference, status, dates, guest counts, rooms per night range, check-in and check-out " +
    "times, the add-ons booked (name, quantity, days) and whether it was booked flexible or " +
    "non-refundable. No guest names, contacts, requests, notes or amounts.",
  route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId",
  pathParams: { guestBookingId: z.uuid() },
  output: z.object({
    propertyId: z.string(),
    item: z.object({
      ...booking,
      assignments: z.array(
        assignment.extend({
          stay: stay.optional(),
          bookedCancellation: z
            .object({ kind: z.enum(["non_refundable", "flexible"]) })
            .nullable()
            .optional(),
        }),
      ),
      checkin: z.object({ completedAt: z.string().nullable(), pendingFlags: z.array(z.string()) }),
      checkout: z.object({
        completedAt: z.string().nullable(),
        pendingFlags: z.array(z.string()),
      }),
      addOns: z.array(
        z.object({
          addonId: z.string(),
          name: z.string(),
          quantity: z.number(),
          serviceDates: z.array(z.string()),
        }),
      ),
      bookedAt: z.string().optional(),
    }),
  }),
  permission: "pms.reservation.read",
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2509",
  mcpReviewedFields: {
    "item.guestBookingId": REVIEWED_ID,
    "item.addOns[].name": "the hotel's own add-on name (its product list), not guest data",
  },
});
