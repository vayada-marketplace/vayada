// VAY-2532 B2: an AI app asks to record that the guest of a booking paid what is left to pay, as
// Mark as paid in the PMS does. No money moves: vayada only records the payment. It always asks
// first (no Undo takes a payment back), and the Yes holds only for the amount on the card: vayada
// reads the balance when the AI asks, and the route records nothing once it changed.
import { z } from "zod";

import {
  defineChangeAction,
  type ChangeCurrentState,
  type ChangeRefusal,
} from "./defineChangeAction.js";

/** How the hotel took the money, as the desk offers it (the route's PMS_DESK_SETTLEMENT_METHODS). */
export const MARK_PAID_SETTLEMENT_METHODS = [
  "cash",
  "manual_card",
  "bank_transfer",
  "other",
] as const;

/** The reservation's states of a booking that is confirmed (check-in moves only its rooms). */
const CONFIRMED_BOOKING_STATUSES: readonly string[] = [
  "confirmed",
  "checked_in",
  "in_house",
  "checked_out",
];

/** A booking's payment as the reservation read shows it. */
export type MarkPaidState = {
  /** The reservation's status, e.g. "confirmed", "checked_in" or "pending_payment". */
  bookingStatus: string;
  /** The booking's own payment method; none for bookings from a channel or made in the PMS. */
  method: string | null;
  /** e.g. "unpaid", "partially_paid" or "paid". */
  paymentStatus: string;
  balanceDecimal: string;
  amountUnverified: boolean;
  /** A booking-page bank transfer or PayPal payment waits for the hotel to confirm it. */
  awaitingConfirmation: boolean;
};

/**
 * Why the route would record no payment for this booking. Mark as paid in the PMS offers only: a
 * pay-at-hotel or accepted bank transfer booking, a PayPal payment waiting, a booking-page bank
 * transfer or PayPal payment to confirm, and the rest of a card deposit. Null when it may be asked
 * (the route still checks a payment deadline and the owner key itself).
 */
export function markPaidProblem(state: MarkPaidState): ChangeRefusal | null {
  if (state.amountUnverified)
    return {
      code: "invalid_input",
      message:
        "vayada didn't ask: this booking's amount isn't verified yet, so it can't be marked paid.",
    };
  if (
    !["unpaid", "partially_paid"].includes(state.paymentStatus) ||
    !(Number(state.balanceDecimal) > 0)
  )
    return {
      code: "invalid_input",
      message: "vayada didn't ask: this booking has nothing left to pay.",
    };
  const confirmed = CONFIRMED_BOOKING_STATUSES.includes(state.bookingStatus);
  const unpaid = state.paymentStatus === "unpaid";
  const recordable =
    (state.method === "card" && state.paymentStatus === "partially_paid" && confirmed) ||
    (unpaid && state.awaitingConfirmation) ||
    (unpaid && state.method === "paypal" && state.bookingStatus === "pending_payment") ||
    (unpaid &&
      confirmed &&
      (state.method === "bank_transfer" || state.method === "pay_at_property"));
  return recordable
    ? null
    : {
        code: "invalid_input",
        message:
          "vayada didn't ask: only a booking paid at the hotel, by bank transfer or by PayPal, " +
          "or the rest of a card deposit, is marked paid. A booking from a booking channel or " +
          "made in the PMS has no payment for vayada to record.",
      };
}

/**
 * Only the account owner may confirm a booking-page bank transfer or PayPal payment (VAY-2575):
 * one still waiting, or money the desk didn't take itself (cash or the hotel's card terminal).
 */
export function markPaidNeedsOwner(state: MarkPaidState, settlementMethod?: string): boolean {
  if (state.method !== "bank_transfer" && state.method !== "paypal") return false;
  if (!CONFIRMED_BOOKING_STATUSES.includes(state.bookingStatus)) return true;
  return settlementMethod !== "cash" && settlementMethod !== "manual_card";
}

const reservation = z.object({
  item: z.object({
    status: z.string(),
    pricing: z
      .object({
        balanceAmount: z.object({ amountDecimal: z.string(), currency: z.string() }),
        amountStatus: z.string().optional(),
      })
      .optional(),
    payment: z.object({ method: z.string().nullable(), status: z.string() }).optional(),
    awaitingHotelPaymentConfirmation: z.literal(true).optional(),
  }),
});

/** The payment as the reservation shows it; null when the read gives no amounts. */
function stateOf(answer: unknown): MarkPaidState | null {
  const { item } = reservation.parse(answer);
  if (!item.pricing || !item.payment) return null;
  return {
    bookingStatus: item.status,
    method: item.payment.method,
    paymentStatus: item.payment.status,
    balanceDecimal: item.pricing.balanceAmount.amountDecimal,
    amountUnverified: item.pricing.amountStatus === "unverified",
    awaitingConfirmation: item.awaitingHotelPaymentConfirmation === true,
  };
}

/** The balance as the reservation shows it: the amount mark-paid records. */
export const balanceToRecord: ChangeCurrentState = {
  route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId",
  pick(answer) {
    const balance = reservation.parse(answer).item.pricing?.balanceAmount;
    return balance && /^\d{1,13}\.\d{2}$/.test(balance.amountDecimal)
      ? { expectedBalanceAmount: balance.amountDecimal, expectedCurrency: balance.currency }
      : null;
  },
  // Said before any card is made: the route would refuse it.
  refusal(answer) {
    const state = stateOf(answer);
    return state ? markPaidProblem(state) : null;
  },
  // VAY-2663: the payment it records, named back by an AI app's MCP call.
  money: (_answer, values) => ({
    amountDecimal: String(values.expectedBalanceAmount),
    currency: String(values.expectedCurrency),
  }),
};

export const bookingMarkPaid = defineChangeAction({
  name: "booking_mark_paid",
  version: 1,
  description:
    "Records that the guest of a booking (guestBookingId from bookings_search or " +
    "bookings_get) paid what is left to pay, as Mark as paid in the PMS does: a booking paid " +
    "at the hotel, by bank transfer or by PayPal, or the rest of a card deposit. " +
    "settlementMethod is how the hotel took the money when it took it itself: cash, " +
    "manual_card (the hotel's own card terminal), bank_transfer or other; leave it out to " +
    "record the booking's own method (e.g. a PayPal payment). No money moves: vayada only " +
    "records the payment, for the balance it reads. A booking-page bank transfer or PayPal " +
    "payment can be confirmed only by the account owner.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/mark-paid",
  pathParams: { guestBookingId: z.uuid() },
  body: z.strictObject({
    settlementMethod: z.enum(MARK_PAID_SETTLEMENT_METHODS).optional(),
    expectedBalanceAmount: z.string().regex(/^\d{1,13}\.\d{2}$/),
    expectedCurrency: z.string().regex(/^[A-Z]{3}$/),
  }),
  // The route takes its retry key from the body.
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  // The balance the card shows: the route records nothing once it changed.
  preconditions: ["expectedBalanceAmount", "expectedCurrency"],
  currentState: balanceToRecord,
  authoritySites: [],
  // A recorded payment can't be taken back from vayada: always asks first, never Undo.
  group: "ask",
  groupAfterUndo: "ask",
  permission: "pms.reservation.update",
  // The card shows the booking and its amount (the route checks it on the AI change path).
  alsoNeeds: ["pms.reservation.read"],
  // The AI learns only that it was recorded.
  output: z.object({}),
  surfaces: ["mcp"],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2532",
});
