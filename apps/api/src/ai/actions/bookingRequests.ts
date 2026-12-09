// VAY-2532 D: an AI app asks to answer a booking request that waits for the hotel. D2 rejects it,
// as Reject request in Booking actions does. vayada makes the same preview a person sees there
// (Preview impact) when the AI asks, the card shows that preview, and the Yes applies exactly it:
// the apply refuses it once the booking or what rejecting it does changed, or once the preview
// expired, so a Yes never does more than the card showed. The card closes before the preview does.
import { z } from "zod";

import {
  defineChangeAction,
  type ChangeCurrentState,
  type ChangeRefusal,
} from "./defineChangeAction.js";

/** What Preview impact answers that vayada keeps: the preview's id and how long it holds. */
const previewAnswer = z.object({ previewId: z.string(), expiresAt: z.string() });

/** Preview impact's refusals of a booking that can't be rejected, in vayada's words. */
const NOT_REJECTED: Readonly<Record<string, string>> = {
  invalid_lifecycle:
    "vayada didn't ask: this booking is not a request waiting for the hotel's answer.",
  operational_stay_started: "vayada didn't ask: this stay has already started.",
  channel_action_unavailable:
    "vayada didn't ask: a booking from a booking channel is answered through that channel.",
  manual_action_required:
    "vayada didn't ask: this booking was made in the PMS, so a person answers it in vayada.",
  payment_adjustment_required:
    "vayada didn't ask: this booking needs a payment adjustment first, made by a person in vayada.",
};

/** Text without control characters other than tabs and line breaks. */
const PLAIN = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;

/** The preview of rejecting the booking: the change keeps its id, and the apply checks it. */
export const rejectPreview: ChangeCurrentState = {
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
  preview: {
    fields: z.strictObject({
      reason: z
        .string()
        .min(1)
        .max(1000)
        .regex(/\S/, "write a reason")
        .regex(PLAIN, "leave out control characters"),
      guestMessage: z
        .string()
        .min(1)
        .max(5000)
        .regex(/\S/, "write a message, or leave it out")
        .regex(PLAIN, "leave out control characters")
        .optional(),
    }),
    fixed: { action: "reject" },
  },
  pick: (answer) => ({ previewId: previewAnswer.parse(answer).previewId.toLowerCase() }),
  answerBy: (answer) => previewAnswer.parse(answer).expiresAt,
  refused(statusCode, answer): ChangeRefusal | null {
    const code = (answer as { code?: unknown } | null | undefined)?.code;
    if (statusCode !== 409 || typeof code !== "string" || !Object.hasOwn(NOT_REJECTED, code)) {
      return null;
    }
    return { code: "invalid_input", message: NOT_REJECTED[code]! };
  },
};

export const bookingRequestReject = defineChangeAction({
  name: "booking_request_reject",
  version: 1,
  description:
    "Asks the person to reject a booking request that waits for the hotel's answer, as Reject " +
    "request in Booking actions does: the booking is declined, a hold on the guest's card is " +
    "released and nothing is charged, the nights are free again, and the guest gets an email " +
    "that the request was declined. guestBookingId is from bookings_search or bookings_get. " +
    "reason is for the hotel's team only: the guest never sees it. guestMessage is optional and " +
    "goes to the guest in that email, so write it to the guest, in their language. It may hold " +
    "no email address or phone number other than the hotel's own, no link, no bank details and " +
    "no booking reference. vayada previews the reject, shows the person a card with what it " +
    "does, and changes nothing until they say Yes there.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/apply",
  pathParams: { guestBookingId: z.uuid() },
  body: z.strictObject({ previewId: z.uuid() }),
  // The route reads its retry key from the body.
  idempotency: { in: "body", fields: ["idempotencyKey"] },
  // The preview the card shows; the apply refuses it once it no longer holds.
  preconditions: ["previewId"],
  currentState: rejectPreview,
  authoritySites: [],
  // The guest is told at once and vayada can't take it back: always asks first.
  group: "ask",
  groupAfterUndo: "ask",
  permission: "pms.reservation.update",
  // The card shows the booking (the route checks it on the AI change path).
  alsoNeeds: ["pms.reservation.read"],
  // The message reaches the guest: checked when the AI asks and again by the apply at the Yes.
  guestText: { fields: ["guestMessage"] },
  // The AI learns only that it was done.
  output: z.object({}),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2532",
});
