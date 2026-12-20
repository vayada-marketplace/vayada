// VAY-2729 (AI onboarding from an Airbnb link, VAY-2721; decision 3 of 2026-12-18): the AI app
// sets a new hotel's booking page design, its colour and fonts, as Booking Admin's design step
// does. Undo puts back the design before. Only while the booking page was never published
// (setupOnly); a live hotel changes its design in Booking Admin.
import { BOOKING_DESIGN_FONT_PAIRINGS } from "@vayada/domain-booking";
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const FONT_PAIRINGS = Object.keys(BOOKING_DESIGN_FONT_PAIRINGS) as [string, ...string[]];

/** A design as GET .../booking-design answers it: its revision and choices. */
export const bookingDesignRead = z.object({
  revision: z.number().int().min(1),
  choices: z.object({
    primaryColor: z.string().regex(/^#[0-9A-F]{6}$/),
    fontPairing: z.enum(FONT_PAIRINGS),
  }),
});

export const bookingDesignSet = defineChangeAction({
  name: "booking_design_set",
  version: 1,
  description:
    "Sets a new hotel's booking page design: primaryColor, the main colour as an uppercase " +
    `#RRGGBB (e.g. "#2D6A4F"), and fontPairing, one of ${FONT_PAIRINGS.join(", ")} ` +
    "(headings: high-end-serif Playfair Display, modern-minimalist Inter, grand-classic Lora, " +
    "imperial-serif Cinzel, italiana-serif Italiana). Pick what fits " +
    "the hotel's listing, or what the person asks. Set it after the hotel's summary and photos " +
    "(the design is checked against them before publishing). Only while the booking page isn't live; a " +
    "live hotel changes its design in Booking Admin.",
  route: "PUT /api/booking/properties/:propertyId/booking-design",
  body: z.strictObject({
    primaryColor: z.string().regex(/^#[0-9A-F]{6}$/),
    fontPairing: z.enum(FONT_PAIRINGS),
    expectedRevision: z.number().int().min(1).max(2_147_483_646),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision"],
  currentState: {
    route: "GET /api/booking/properties/:propertyId/booking-design",
    // First run sets a design; without one, the person sets it up in Booking Admin.
    missing: {
      code: "not_found",
      message:
        "This hotel has no booking page design yet. The person sets it up in Booking Admin first.",
    },
    pick(answer) {
      const design = bookingDesignRead.safeParse(answer);
      return design.success ? { expectedRevision: design.data.revision } : null;
    },
  },
  setupOnly: true,
  authoritySites: ["booking_design_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "booking.settings.manage",
  output: z.object({
    outcome: z.string(),
    design: bookingDesignRead,
  }),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2729",
});
