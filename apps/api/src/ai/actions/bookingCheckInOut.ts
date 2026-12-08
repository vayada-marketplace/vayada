// Checking a guest in or out (VAY-2525, change batch 1), on a booking with one room only: the
// PMS checks a booking with more rooms in and out all at once, so one room done alone would block
// the desk on the others. Both ask first. Undo can take a check-in back (VAY-2559, with
// booking_check_in_reverse below); a check-out records which add-ons the guest got, for good.
import { z } from "zod";

import {
  BOOKING_ROOMS_MCP_REVIEWED,
  bookingRoomsOutput,
  roomLineVersion,
} from "./bookingRoomLines.js";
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

// Check-in and check-out are offered to AI apps (VAY-2525, decision 261); Undo's own reverse is
// offered to no AI. Their cards show room type names, which needs rates read (the route checks it
// on the AI change path).
const onMcp = {
  surfaces: ["mcp"],
  mcpReviewedFields: BOOKING_ROOMS_MCP_REVIEWED,
  alsoNeeds: ["pms.rooms_rates.read"],
} as const;

export const bookingCheckIn = defineChangeAction({
  ...shared,
  ...onMcp,
  name: "booking_check_in",
  description:
    "Checks in the guest of a booking of a property that has one room, which must have its " +
    "room (bookings with more rooms are checked in in the PMS). Use bookings_get for the " +
    "booking's room (assignmentId). The hotel's check-in checklist is not ticked. The person " +
    "confirms it in vayada before it runs.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/check-in",
  // No checklist results: the AI can't see the guest or their papers.
  body: z.strictObject({
    assignmentId: z.uuid(),
    expectedVersion: z.string().min(1).max(100),
  }),
  currentState: roomLineVersion(["assigned"], { onlyRoom: true }),
});

/**
 * Taking a check-in back (VAY-2559): the room line goes back to assigned and its check-in record
 * goes, only at the version the check-in left. Only Undo makes this change: it is the inverse of
 * booking_check_in, and no AI is ever offered it (no surface).
 */
export const bookingCheckInReverse = defineChangeAction({
  ...shared,
  name: "booking_check_in_reverse",
  description:
    "Takes back the check-in of a booking of a property that has one room, only if nobody " +
    "changed the booking since. Only Undo takes a check-in back this way.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/reverse-check-in",
  body: z.strictObject({
    assignmentId: z.uuid(),
    expectedVersion: z.string().min(1).max(100),
  }),
  // The route takes back only a line still checked in as the check-in left it.
  currentState: roomLineVersion(["checked_in"], { onlyRoom: true }),
  // Undo's own inverse: it runs at once as part of an Undo, never asked for by an AI.
  groupAfterUndo: "do",
  reviewedBy: "VAY-2559",
});

export const bookingCheckOut = defineChangeAction({
  ...shared,
  ...onMcp,
  name: "booking_check_out",
  // Always Ask first (VAY-2559): a check-out records the add-ons the guest got for good, and no
  // Undo takes that back, so it never runs without a Yes.
  groupAfterUndo: "ask",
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
