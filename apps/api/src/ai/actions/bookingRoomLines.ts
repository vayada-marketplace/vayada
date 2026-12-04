// The rooms of a booking (its room lines) as the room changes of VAY-2525 name them: the line's
// version vayada reads when the AI asks, and the rooms the change answers with.
import { z } from "zod";

import { sameRecordId, type ChangeCurrentState } from "./defineChangeAction.js";

const reservation = z.object({
  item: z.object({
    status: z.string(),
    assignments: z.array(
      z.object({
        assignmentId: z.string(),
        assignmentStatus: z.string(),
        version: z.string().optional(),
      }),
    ),
  }),
});

/**
 * Bookings whose rooms can still change: not a request, an unpaid hold, or one that ended
 * (cancelled, declined, expired, no-show). Some of those end without touching their room lines,
 * so the line's own state and version can't tell (VAY-2525 review).
 */
export const LIVE_BOOKING_STATUSES: readonly string[] = [
  "confirmed",
  "checked_in",
  "in_house",
  "checked_out",
];

/**
 * The room line's last change, from the booking, while the booking is live and the line is in
 * one of `statuses`; a line in any other state (or read without its version) has nothing the
 * change could do.
 */
export function roomLineVersion(statuses: readonly string[]): ChangeCurrentState {
  return {
    route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId",
    pick(answer, input) {
      const { item } = reservation.parse(answer);
      const line = item.assignments.find((room) =>
        sameRecordId(room.assignmentId, input.assignmentId),
      );
      return line?.version &&
        statuses.includes(line.assignmentStatus) &&
        LIVE_BOOKING_STATUSES.includes(item.status)
        ? { expectedVersion: line.version }
        : null;
    },
  };
}

/** The booking's rooms after the change; no guest names, contacts or amounts. */
export const bookingRoomsOutput = z.object({
  propertyId: z.string(),
  reservation: z.object({
    guestBookingId: z.string(),
    assignments: z.array(
      z.object({
        assignmentId: z.string(),
        roomTypeId: z.string(),
        roomId: z.string().nullable(),
        roomNumber: z.string().nullable(),
        assignmentStatus: z.string(),
      }),
    ),
  }),
});
