// Booking one room for a guest who asked by phone, email or message (VAY-2525, change batch 1;
// scope: coordinator yes 2026-12-05, card: decision 258). One room at a published rate plan's
// price, unpaid, no add-ons, no other guests. The guest email is optional on this path only: the
// route takes a booking without one from an AI change alone, and then sends no confirmation.
import {
  PMS_MANUAL_BOOKING_CONTRACT_VERSION,
  PMS_MANUAL_BOOKING_DIRECT_SOURCES,
  PMS_MANUAL_BOOKING_PAYMENT_METHODS,
} from "@vayada/domain-pms";
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

/** Most nights one AI booking may hold. */
export const BOOKING_CREATE_MAX_NIGHTS = 30;

const name = z.string().trim().min(1).max(200);

export const bookingCreate = defineChangeAction({
  name: "booking_create",
  version: 1,
  description:
    "Books one room of a property for a guest: one room (rooms_list) at one published rate " +
    "plan of its room type (pricing_get offers[].id) for at most 30 nights (checkOut after " +
    "checkIn, YYYY-MM-DD), with the guest's first and last name, the number of adults and how " +
    "the guest asked (directSource). Unpaid: nothing is charged; expectedMethod is how the " +
    "guest will pay. Give the guest's email to send them the booking confirmation, or null to " +
    "send none. No add-ons, children or other guests. The person confirms it in vayada, with " +
    "the price, before it runs.",
  route: "POST /api/pms/properties/:propertyId/manual-bookings",
  body: z.strictObject({
    contractVersion: z
      .literal(PMS_MANUAL_BOOKING_CONTRACT_VERSION)
      .default(PMS_MANUAL_BOOKING_CONTRACT_VERSION),
    guest: z.strictObject({
      firstName: name,
      lastName: name,
      email: z.string().trim().email().max(320).nullable(),
      phoneE164: z.null().default(null),
      countryCode: z.null().default(null),
      specialRequests: z.null().default(null),
    }),
    expectedPricingRevision: z.number().int().positive().max(2_147_483_647),
    privateNote: z.null().default(null),
    directSource: z.enum(PMS_MANUAL_BOOKING_DIRECT_SOURCES),
    stays: z
      .array(
        z.strictObject({
          position: z.literal(1).default(1),
          roomId: z.uuid(),
          checkIn: z.iso.date(),
          checkOut: z.iso.date(),
          adults: z.number().int().min(1).max(20),
          children: z.literal(0).default(0),
          // Published pricing-v2 offer id, kept exactly as published.
          ratePlanId: z
            .string()
            .min(1)
            .max(200)
            .refine((value) => value === value.trim()),
          pricing: z
            .strictObject({ kind: z.literal("rate_plan"), manualOverride: z.null() })
            .default({ kind: "rate_plan", manualOverride: null }),
        }),
      )
      .length(1),
    addOns: z.array(z.string()).max(0).default([]),
    payment: z.strictObject({
      expectedMethod: z.enum(PMS_MANUAL_BOOKING_PAYMENT_METHODS),
      settlement: z.strictObject({ status: z.literal("unpaid") }).default({ status: "unpaid" }),
    }),
  }),
  // The route takes its retry key from the body.
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  // The price publication the card's price comes from: a newer one refuses the booking.
  preconditions: ["expectedPricingRevision"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/pricing-v2",
    pick: (answer) => {
      const revision = (answer as { revision?: unknown } | null)?.revision;
      return typeof revision === "number" ? { expectedPricingRevision: revision } : null;
    },
  },
  authoritySites: [],
  group: "ask",
  // A booking always asks first, also once Undo exists (decision 245 row 4).
  groupAfterUndo: "ask",
  permission: "pms.reservation.update",
  // The price version is read from pricing-v2 when the AI asks; the route checks it on this path.
  alsoNeeds: ["pms.rooms_rates.read"],
  // No total or payment status: AI apps get no money until the owner turns it on (VAY-2529).
  // The person sees both on the card.
  output: z.object({
    outcome: z.enum(["created", "replayed"]),
    guestBookingId: z.string(),
    bookingReference: z.string(),
    checkIn: z.string(),
    checkOut: z.string(),
    /** Other bookings vayada moved to other rooms of the room type to fit this one. */
    rearrangedBookingCount: z.number().optional(),
  }),
  // Offered to AI apps (VAY-2525, coordinator yes 2026-12-06; released after Flamur's yes).
  surfaces: ["mcp"],
  mcpReviewedFields: { guestBookingId: "the booking's own id (a UUID), not guest data" },
  contractVersion: PMS_MANUAL_BOOKING_CONTRACT_VERSION,
  reviewedBy: "VAY-2525",
});
