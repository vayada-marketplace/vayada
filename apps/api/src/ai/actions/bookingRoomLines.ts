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
 * Room lines that no longer count as a room of the booking.
 */
export const CLOSED_ROOM_LINE_STATUSES: readonly string[] = ["canceled", "released"];

/**
 * The room line's last change, from the booking, while the booking is live and the line is in
 * one of `statuses`; a line in any other state (or read without its version) has nothing the
 * change could do. With `onlyRoom`, also only while it is the booking's one room: the PMS checks
 * a booking with more rooms in and out all at once, so one room done alone would block the rest.
 */
export function roomLineVersion(
  statuses: readonly string[],
  { onlyRoom = false }: { onlyRoom?: boolean } = {},
): ChangeCurrentState {
  return {
    route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId",
    pick(answer, input) {
      const { item } = reservation.parse(answer);
      const line = item.assignments.find((room) =>
        sameRecordId(room.assignmentId, input.assignmentId),
      );
      const alone = item.assignments.every(
        (room) => room === line || CLOSED_ROOM_LINE_STATUSES.includes(room.assignmentStatus),
      );
      return line?.version &&
        statuses.includes(line.assignmentStatus) &&
        LIVE_BOOKING_STATUSES.includes(item.status) &&
        (!onlyRoom || alone)
        ? { expectedVersion: line.version }
        : null;
    },
  };
}

/**
 * The booking's rooms after the change; no guest names, contacts or amounts. Each line's version
 * is the one the change left: Undo moves the room back only at it (VAY-2559).
 */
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
        version: z.string().optional(),
      }),
    ),
  }),
});

/** On MCP (VAY-2525): the one path of the answer whose name looks like guest data, reviewed. */
export const BOOKING_ROOMS_MCP_REVIEWED = {
  "reservation.guestBookingId": "the booking's own id (a UUID), not guest data",
} as const;
