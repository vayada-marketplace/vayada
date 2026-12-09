// VAY-2532 B1: an AI app asks to send the guest of a booking the booking confirmation again, as
// Resend confirmation email in the PMS does. The AI names the booking, never an address or any
// text: the email goes to the address on the booking, with vayada's own content. It always asks
// first (an email can't be taken back), so only a person's Yes on its card sends it.
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

export const bookingConfirmationEmailSend = defineChangeAction({
  name: "booking_confirmation_email_send",
  version: 1,
  description:
    "Asks the person to send the guest of a confirmed booking (guestBookingId from " +
    "bookings_search or bookings_get) the booking confirmation email again, as Resend " +
    "confirmation email in the PMS does. It goes only to the email address on the booking, with " +
    "vayada's own text: you never choose an address or add words. vayada shows the person a card " +
    "and sends nothing until they say Yes there.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/confirmation-email",
  pathParams: { guestBookingId: z.uuid() },
  body: z.strictObject({}),
  // The route takes its retry key from the body; a resend with the same key is the same email.
  idempotency: { in: "body", fields: ["idempotencyKey"] },
  // A new email: nothing on the booking is read back or changed.
  preconditions: [],
  addsNew: true,
  authoritySites: [],
  // An email can't be taken back: always asks first, never Undo.
  group: "ask",
  groupAfterUndo: "ask",
  permission: "pms.reservation.update",
  // The card shows the booking (the route checks it on the AI change path).
  alsoNeeds: ["pms.reservation.read"],
  // The AI learns only that it was sent: no job id, no address.
  output: z.object({}),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2532",
});
