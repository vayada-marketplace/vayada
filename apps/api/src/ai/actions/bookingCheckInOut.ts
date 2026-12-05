// Checking a guest in or out (VAY-2525, change batch 1), on a booking with one room only: the
// PMS checks a booking with more rooms in and out all at once, so one room done alone would block
// the desk on the others. Both ask first: vayada can't undo either, and the check-out records
// which add-ons the guest got, for good.
import { z } from "zod";

import { bookingRoomsOutput, roomLineVersion } from "./bookingRoomLines.js";
import { defineChangeAction } from "./defineChangeAction.js";

const shared = {
  version: 1,
  pathParams: { guestBookingId: z.uuid() },
  // The route takes its retry key from the body.
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  preconditions: ["expectedVersion"],
  authoritySites: [],
  group: "ask",
  // Small changes once Undo can take them back (decision 245 row 4: only manual bookings and
  // moves to another room type always ask first).
  groupAfterUndo: "do",
  permission: "pms.reservation.update",
  output: bookingRoomsOutput,
  surfaces: [],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2525",
} as const;

export const bookingCheckIn = defineChangeAction({
  ...shared,
  name: "booking_check_in",
  description:
    "Checks in the guest of a booking of a property that has one room, which must have its " +
    "room (bookings with more rooms are checked in in the PMS). Use bookings_get for the " +
    "booking's room (assignmentId). The hotel's check-in checklist is not ticked, and vayada " +
    "can't undo a check-in yet. The person confirms it in vayada before it runs.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/check-in",
  // No checklist results: the AI can't see the guest or their papers.
  body: z.strictObject({
    assignmentId: z.uuid(),
    expectedVersion: z.string().min(1).max(100),
  }),
  currentState: roomLineVersion(["assigned"], { onlyRoom: true }),
});

export const bookingCheckOut = defineChangeAction({
  ...shared,
  name: "booking_check_out",
  description:
    "Checks out the guest of a booking of a property that has one room, once they are checked " +
    "in (bookings with more rooms are checked out in the PMS). Use bookings_get for the " +
    "booking's room (assignmentId) and its add-ons (selectionId). fulfilledAddonSelectionIds " +
    "lists every selectionId of each add-on the guest got (an add-on on several days has one " +
    "per day: name all or none of them); every other add-on is recorded as not delivered, for " +
    "good. No inspection is recorded and open charges stay open. The person confirms it in " +
    "vayada before it runs.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/check-out",
  body: z.strictObject({
    assignmentId: z.uuid(),
    fulfilledAddonSelectionIds: z.array(z.uuid()).max(100),
    // The route needs both lists; the AI fills neither (no inspection, no charge settled).
    inspectionResults: z.array(z.string()).max(0).default([]),
    chargesSettled: z.array(z.string()).max(0).default([]),
    expectedVersion: z.string().min(1).max(100),
  }),
  // Checked in through the PMS (checked_in) or in the house; check-out takes both (VAY-2631).
  currentState: roomLineVersion(["checked_in", "in_house"], { onlyRoom: true }),
});
