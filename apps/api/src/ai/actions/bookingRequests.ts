// Booking actions an AI app may ask for (VAY-2532 D, VAY-2560). D2 rejects a booking request that
// waits for the hotel, as Reject request in Booking actions does; VAY-2560 cancels a confirmed
// booking, as Cancel booking does. vayada makes the same preview a person sees there (Preview
// impact) when the AI asks, the card shows that preview, and the Yes applies exactly it: the apply
// refuses it once the booking or what the action does changed, or once the preview expired, so a
// Yes never does more than the card showed. The card closes before the preview does.
import { pricingCurrencyScale } from "@vayada/domain-pms";
import { z } from "zod";

import { decimalDifference, minorToDecimal } from "../money.js";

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

/** Preview impact's refusals of a booking that can't be cancelled, in vayada's words. */
const NOT_CANCELLED: Readonly<Record<string, string>> = {
  invalid_lifecycle: "vayada didn't ask: only a confirmed booking can be cancelled this way.",
  operational_stay_started: "vayada didn't ask: this stay has already started.",
  channel_action_unavailable:
    "vayada didn't ask: a booking from a booking channel is cancelled through that channel.",
  manual_action_required:
    "vayada didn't ask: this booking was made in the PMS, so a person cancels it in vayada.",
  payment_adjustment_required:
    "vayada didn't ask: this booking needs a payment adjustment first, made by a person in vayada.",
  // Never a hint to ask as the hotel: that cancel has no fee, so who asked would decide nothing.
  unsupported_edit:
    "vayada didn't ask: the booked cancellation terms can't be applied to this booking, so a " +
    "person cancels it in vayada.",
};

/** Preview impact's refusals of a date change, in vayada's words (VAY-2560). */
const NOT_MOVED: Readonly<Record<string, string>> = {
  invalid_lifecycle: "vayada didn't ask: only a confirmed booking's dates can be changed this way.",
  operational_stay_started: "vayada didn't ask: this stay has already started.",
  channel_action_unavailable:
    "vayada didn't ask: a booking from a booking channel is changed through that channel.",
  manual_action_required:
    "vayada didn't ask: this booking was made in the PMS, so a person changes it in vayada.",
  payment_adjustment_required:
    "vayada didn't ask: only an unpaid pay-at-hotel booking can have its dates changed this way.",
  // vayada's own reason goes with these two (DATE_REASONS); these words only when it has none.
  unsupported_edit: "vayada didn't ask: this booking can't be moved to these dates this way.",
  inventory_unavailable: "vayada didn't ask: these dates are unavailable for this booking.",
};
/**
 * The date change's own reasons, as the person reads them in vayada: which dates or which part of
 * the booking stops it (a minimum stay, a closed rate, add-ons, an older booking). Fixed words of
 * vayada's, never the booking's data.
 */
const DATE_REASONS: readonly string[] = ["unsupported_edit", "inventory_unavailable"];

/** Text without control characters other than tabs and line breaks. */
const PLAIN = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;

const reason = z
  .string()
  .min(1)
  .max(1000)
  .regex(/\S/, "write a reason")
  .regex(PLAIN, "leave out control characters");
const guestMessage = z
  .string()
  .min(1)
  .max(5000)
  .regex(/\S/, "write a message, or leave it out")
  .regex(PLAIN, "leave out control characters")
  .optional();

/** The preview of a Booking action: the change keeps its id, and the apply checks it. */
function hostActionPreview(
  action: string,
  fields: z.ZodObject,
  refusals: Readonly<Record<string, string>>,
  /** Codes whose answer's own message the AI is told (vayada's words, see DATE_REASONS). */
  ownReasons: readonly string[] = [],
): ChangeCurrentState {
  return {
    route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/preview",
    preview: { fields, fixed: { action } },
    pick: (answer) => ({ previewId: previewAnswer.parse(answer).previewId.toLowerCase() }),
    answerBy: (answer) => previewAnswer.parse(answer).expiresAt,
    refused(statusCode, answer): ChangeRefusal | null {
      const code = (answer as { code?: unknown } | null | undefined)?.code;
      if (statusCode !== 409 || typeof code !== "string" || !Object.hasOwn(refusals, code)) {
        return null;
      }
      const own = (answer as { message?: unknown }).message;
      return {
        code: "invalid_input",
        message:
          ownReasons.includes(code) &&
          typeof own === "string" &&
          /\S/.test(own) &&
          own.length <= 300 &&
          PLAIN.test(own)
            ? `vayada didn't ask: ${own.trim()}`
            : refusals[code]!,
      };
    },
  };
}

/** The preview of rejecting the booking. */
export const rejectPreview = hostActionPreview(
  "reject",
  z.strictObject({ reason, guestMessage }),
  NOT_REJECTED,
);

/** The money in a Booking action's preview (VAY-2663): the stay's totals and a card refund. */
const previewMoney = z.object({
  impact: z.object({
    currency: z.string(),
    totalAmount: z.string(),
    newTotalAmount: z.string(),
    cardRefund: z.object({ refundMinor: z.string(), currency: z.string() }).nullish(),
  }),
});

/** The preview of changing the booking's stay dates (VAY-2560). */
export const datesPreview: ChangeCurrentState = {
  ...hostActionPreview(
    "edit_dates",
    z.strictObject({ checkIn: z.iso.date(), checkOut: z.iso.date(), reason, guestMessage }),
    NOT_MOVED,
    DATE_REASONS,
  ),
  // VAY-2663: what the stay costs more (or less, below zero) at the new dates.
  money(answer) {
    const { impact } = previewMoney.parse(answer);
    const difference = decimalDifference(impact.newTotalAmount, impact.totalAmount);
    return difference === null ? null : { amountDecimal: difference, currency: impact.currency };
  },
};

/** The preview of cancelling the booking (VAY-2560): who asked decides the money. */
export const cancelPreview: ChangeCurrentState = {
  ...hostActionPreview(
    "cancel",
    z.strictObject({
      cancellationKind: z.enum(["property", "guest_request"]),
      reason,
      guestMessage,
    }),
    NOT_CANCELLED,
  ),
  // VAY-2663: what goes back to the guest's card; nothing when the guest paid no card online.
  money(answer) {
    const { impact } = previewMoney.parse(answer);
    if (!impact.cardRefund) return { amountDecimal: "0", currency: impact.currency };
    const scale = pricingCurrencyScale(impact.cardRefund.currency);
    const amount = scale === null ? null : minorToDecimal(impact.cardRefund.refundMinor, scale);
    return amount === null ? null : { amountDecimal: amount, currency: impact.cardRefund.currency };
  },
};

export const bookingRequestReject = defineChangeAction({
  name: "booking_request_reject",
  version: 1,
  description:
    "Rejects a booking request that waits for the hotel's answer, as Reject request in " +
    "Booking actions does: the booking is declined, a hold on the guest's card is released " +
    "and nothing is charged, the nights are free again, and the guest gets an email that the " +
    "request was declined. guestBookingId is from bookings_search or bookings_get. reason is " +
    "for the hotel's team only: the guest never sees it. guestMessage is optional and goes to " +
    "the guest in that email, so write it to the guest, in their language. It may hold no " +
    "email address or phone number other than the hotel's own, no link, no bank details and " +
    "no booking reference. vayada previews the reject and applies exactly that preview.",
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

export const bookingCancel = defineChangeAction({
  name: "booking_cancel",
  version: 1,
  description:
    "Cancels a confirmed booking made on the hotel's booking page, as Cancel booking in " +
    "Booking actions does. guestBookingId is from bookings_search or bookings_get. " +
    'cancellationKind says who asked: "property" when the hotel cancels (no cancellation fee: ' +
    'a card payment goes back in full), "guest_request" when the guest asked (the booked ' +
    "cancellation terms decide the fee and the refund). The guest gets an email that the " +
    "booking was cancelled, and the nights are free again. reason is for the hotel's team " +
    "only: the guest never sees it. guestMessage is optional and goes to the guest in that " +
    "email, so write it to the guest, in their language. It may hold no email address or " +
    "phone number other than the hotel's own, no link, no bank details and no booking " +
    "reference. vayada previews the cancellation (the refund, the fee and the message) and " +
    "applies exactly that preview. A cancellation can't be undone.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/apply",
  pathParams: { guestBookingId: z.uuid() },
  body: z.strictObject({ previewId: z.uuid() }),
  // The route reads its retry key from the body.
  idempotency: { in: "body", fields: ["idempotencyKey"] },
  // The preview the card shows; the apply refuses it once it no longer holds.
  preconditions: ["previewId"],
  currentState: cancelPreview,
  authoritySites: [],
  // A card refund and the guest's email can't be taken back: always asks first.
  group: "ask",
  groupAfterUndo: "ask",
  // As Cancel booking: the right to cancel and to edit reservations, and the card shows the
  // booking (the route checks each on the AI change path).
  permission: "pms.reservation.cancel",
  alsoNeeds: ["pms.reservation.update", "pms.reservation.read"],
  // The message reaches the guest: checked when the AI asks and again by the apply at the Yes.
  guestText: { fields: ["guestMessage"] },
  // The AI learns only that it was done.
  output: z.object({}),
  surfaces: ["mcp", "in_app"],
  reviewedBy: "VAY-2560",
});

export const bookingDatesChange = defineChangeAction({
  name: "booking_dates_change",
  version: 1,
  description:
    "Changes the stay dates of a confirmed booking made on the hotel's booking page, as Edit " +
    "stay dates in Booking actions does: the same rooms are booked again for the new nights " +
    "at the price vayada works out, and room numbers are cleared. Only an unpaid pay-at-hotel " +
    "or cash booking without add-ons. guestBookingId is from bookings_search or bookings_get; " +
    "checkIn and checkOut are the new dates (YYYY-MM-DD). The guest gets an email with the " +
    "new dates. reason is for the hotel's team only: the guest never sees it. guestMessage is " +
    "optional and goes to the guest in that email, so write it to the guest, in their " +
    "language. It may hold no email address or phone number other than the hotel's own, no " +
    "link, no bank details and no booking reference. vayada previews the change (the new " +
    "total and terms) and applies exactly that preview. A date change can't be undone; to go " +
    "back, make another one.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/host-actions/apply",
  pathParams: { guestBookingId: z.uuid() },
  body: z.strictObject({ previewId: z.uuid() }),
  // The route reads its retry key from the body.
  idempotency: { in: "body", fields: ["idempotencyKey"] },
  // The preview the card shows; the apply refuses it once it no longer holds.
  preconditions: ["previewId"],
  currentState: datesPreview,
  authoritySites: [],
  // The guest's email and the moved rooms can't be taken back: always asks first.
  group: "ask",
  groupAfterUndo: "ask",
  // As Edit stay dates; the card shows the booking (the route checks it on the AI change path).
  permission: "pms.reservation.update",
  alsoNeeds: ["pms.reservation.read"],
  // The message reaches the guest: checked when the AI asks and again by the apply at the Yes.
  guestText: { fields: ["guestMessage"] },
  // The AI learns only that it was done.
  output: z.object({}),
  surfaces: ["mcp", "in_app"],
  reviewedBy: "VAY-2560",
});
