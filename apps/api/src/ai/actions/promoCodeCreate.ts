// A promo code made by AI (VAY-2527, decision 257): Ask first, switched off until a person turns
// it on in Booking Admin › Promos, and inside the AI's limits (domains/aiPromoLimits.ts): at most
// 20% off, an end date at most 90 days away and at most 20 uses. vayada refuses a code past a
// limit when the AI asks, and the promo route refuses it again. No Undo: a person deletes the code
// in Booking Admin.
import { z } from "zod";

import { isoDate } from "./actionDates.js";
import { defineChangeAction } from "./defineChangeAction.js";

export const promoCodeCreate = defineChangeAction({
  name: "promo_code_create",
  version: 1,
  description:
    "Makes a promo code guests enter at checkout, switched off: a person turns it on in " +
    "Booking Admin \u203a Promos. A code made by AI takes a percentage of at most 20% off " +
    '(discountValue, e.g. "15"), ends at most 90 days from today (validUntil, required) and ' +
    "has at most 20 uses (maxUses, required); vayada refuses a code past these limits. " +
    "applicableRoomIds are room type ids (a roomTypeId from the list of rooms or of room types): " +
    "leave it out for all rooms. " +
    "stayDateFrom and stayDateUntil limit the nights it takes off.",
  route: "POST /api/booking/hotels/:hotelId/promo-codes",
  body: z.strictObject({
    code: z.string().regex(/^[A-Z0-9_-]{2,40}$/, "2 to 40 capital letters, numbers, _ or -"),
    // An amount off is refused with the limits (not by the schema), so the AI learns why.
    discountType: z.enum(["percentage", "fixed"]),
    discountValue: z.string().regex(/^\d{1,6}(?:\.\d{1,2})?$/, "a number such as 15"),
    validFrom: isoDate.optional(),
    validUntil: isoDate.optional(),
    stayDateFrom: isoDate.optional(),
    stayDateUntil: isoDate.optional(),
    applicableRoomIds: z.array(z.uuid()).min(1).max(50).optional(),
    maxUses: z.number().int().min(1).max(2_147_483_647).optional(),
    // Starts switched off; a code switched on is refused with the limits.
    isActive: z.boolean().default(false),
  }),
  // The route reads the Idempotency-Key header (VAY-2523).
  idempotency: { in: "header" },
  preconditions: [],
  addsNew: true,
  authoritySites: [],
  group: "ask",
  groupAfterUndo: "ask",
  permission: "booking.promos.manage",
  output: z.object({
    promoCodeId: z.string(),
    code: z.string(),
    discountType: z.string(),
    discountValue: z.string(),
    validFrom: z.string().nullable(),
    validUntil: z.string().nullable(),
    stayDateFrom: z.string().nullable(),
    stayDateUntil: z.string().nullable(),
    applicableRoomIds: z.array(z.string()).nullable(),
    isActive: z.boolean(),
    maxUses: z.number(),
  }),
  surfaces: ["mcp", "in_app"],
  reviewedBy: "VAY-2527",
});
