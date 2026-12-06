// Putting one room of a booking into another room of its room type (VAY-2525, change batch 1).
import { z } from "zod";

import {
  BOOKING_ROOMS_MCP_REVIEWED,
  bookingRoomsOutput,
  roomLineVersion,
} from "./bookingRoomLines.js";
import { defineChangeAction } from "./defineChangeAction.js";

export const bookingRoomMove = defineChangeAction({
  name: "booking_room_move",
  version: 1,
  description:
    "Puts one room of a booking of a property into another free room of the same room type, " +
    "or gives a room of the booking that has none its room, before the guest checks in. Use " +
    "bookings_get for the booking's rooms (assignmentId) and rooms_list for the new room. " +
    "Prices, the rate plan and the guest stay as they are. The person confirms it in vayada " +
    "before it runs.",
  route: "PATCH /api/pms/properties/:propertyId/reservations/:guestBookingId/assignments",
  pathParams: { guestBookingId: z.uuid() },
  // Without an action the route assigns: a room of the booking's own room type only, so a move
  // to another room type (a new rate plan and price) can't be asked this way.
  body: z.strictObject({
    assignmentId: z.uuid(),
    roomId: z.uuid(),
    expectedVersion: z.string().min(1).max(100),
  }),
  // The route takes its retry key from the body.
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  preconditions: ["expectedVersion"],
  // Not yet in the house: a move then would also rewrite the nights already slept.
  currentState: roomLineVersion(["pending", "assigned"]),
  authoritySites: [],
  group: "ask",
  // A move within its room type is a small change once Undo can move it back (decision 245 row 4:
  // only manual bookings and moves to another room type always ask first).
  groupAfterUndo: "do",
  permission: "pms.reservation.update",
  // The card shows room type names and the room list (rates read covers room status read); the
  // route checks it on the AI change path.
  alsoNeeds: ["pms.rooms_rates.read"],
  output: bookingRoomsOutput,
  // Offered to AI apps (VAY-2525, decision 261).
  surfaces: ["mcp"],
  mcpReviewedFields: BOOKING_ROOMS_MCP_REVIEWED,
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2525",
});
