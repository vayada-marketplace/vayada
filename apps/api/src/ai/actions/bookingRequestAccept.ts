// VAY-2532 D1: an AI app asks to accept a booking request from vayada's booking page, as Accept in
// the PMS does. For a card request, accepting charges the card the guest gave (the amount held when
// they asked) through Stripe. It always asks first (no Undo takes a charge or an acceptance back),
// and the Yes holds only for the amount on the card: vayada reads it when the AI asks, and the
// route accepts nothing once it changed.
import { z } from "zod";

import {
  defineChangeAction,
  type ChangeCurrentState,
  type ChangeRefusal,
} from "./defineChangeAction.js";

/** A booking request as the reservation read shows it. */
export type RequestAcceptState = {
  /** The reservation's status: a request waits as "pending_payment". */
  bookingStatus: string;
  /** The booking's own payment method, e.g. "card" or "pay_at_property". */
  method: string | null;
  /** e.g. "authorized" (a card held) or "unpaid". */
  paymentStatus: string;
  /** When the hotel's answer is due; none when nothing waits for it. */
  deadline: string | null;
  amountUnverified: boolean;
  /** A booking-page bank transfer or PayPal payment that has no accept step (VAY-2139). */
  awaitingConfirmation: boolean;
  /** The card amount held while the request waits: what accepting captures. */
  cardHold: { amountDecimal: string; currency: string } | null;
};

const NOT_A_REQUEST: ChangeRefusal = {
  code: "invalid_input",
  message: "vayada didn't ask: this booking is not a request waiting for the hotel's answer.",
};

/**
 * Why Accept wouldn't work for this booking, as the PMS offers it: a booking-page request waiting
 * for the hotel's answer, before its deadline, paid by a card the guest's bank holds, at the hotel,
 * or by bank transfer. Null when it may be asked (the route checks the request and its deadline
 * again, with the booking locked).
 */
export function requestAcceptProblem(state: RequestAcceptState, now: Date): ChangeRefusal | null {
  const deadline = state.deadline === null ? Number.NaN : Date.parse(state.deadline);
  if (
    state.bookingStatus !== "pending_payment" ||
    state.awaitingConfirmation ||
    !Number.isFinite(deadline) ||
    deadline <= now.getTime()
  )
    return NOT_A_REQUEST;
  if (state.amountUnverified)
    return {
      code: "invalid_input",
      message:
        "vayada didn't ask: this booking's amount isn't verified yet, so it can't be accepted.",
    };
  if (state.method === "card")
    return state.paymentStatus === "authorized" && state.cardHold
      ? null
      : {
          code: "invalid_input",
          message:
            "vayada didn't ask: the guest's card isn't held for this request yet, so it can't be " +
            "accepted. It can be once the card is authorised.",
        };
  if (
    state.paymentStatus === "unpaid" &&
    (state.method === "pay_at_property" ||
      state.method === "cash" ||
      state.method === "bank_transfer")
  )
    return null;
  return NOT_A_REQUEST;
}

const money = z.object({ amountDecimal: z.string(), currency: z.string() });
const reservation = z.object({
  item: z.object({
    status: z.string(),
    pricing: z.object({ totalAmount: money, amountStatus: z.string().optional() }).optional(),
    payment: z.object({ method: z.string().nullable(), status: z.string() }).optional(),
    hostResponseDeadlineAt: z.string().nullable().optional(),
    awaitingHotelPaymentConfirmation: z.literal(true).optional(),
    cardHold: money.optional(),
  }),
});

/** The request as the reservation shows it; null when the read gives no amounts. */
export function requestAcceptStateOf(answer: unknown): RequestAcceptState | null {
  const { item } = reservation.parse(answer);
  if (!item.pricing || !item.payment) return null;
  return {
    bookingStatus: item.status,
    method: item.payment.method,
    paymentStatus: item.payment.status,
    deadline: item.hostResponseDeadlineAt ?? null,
    amountUnverified: item.pricing.amountStatus === "unverified",
    awaitingConfirmation: item.awaitingHotelPaymentConfirmation === true,
    cardHold: item.cardHold ?? null,
  };
}

/** What accepting charges: a held card's amount, else the booking's total (nothing is charged). */
export const amountToAccept: ChangeCurrentState = {
  route: "GET /api/pms/properties/:propertyId/reservations/:guestBookingId",
  pick(answer) {
    const { item } = reservation.parse(answer);
    const amount = item.payment?.method === "card" ? item.cardHold : item.pricing?.totalAmount;
    return amount && /^\d{1,13}\.\d{2}$/.test(amount.amountDecimal)
      ? { expectedAmount: amount.amountDecimal, expectedCurrency: amount.currency }
      : null;
  },
  // Said before any card is made: the route would refuse it.
  refusal(answer) {
    const state = requestAcceptStateOf(answer);
    return state ? requestAcceptProblem(state, new Date()) : NOT_A_REQUEST;
  },
  // VAY-2663: the amount it takes (the card hold, or the booking's total), named back over MCP.
  money: (_answer, values) => ({
    amountDecimal: String(values.expectedAmount),
    currency: String(values.expectedCurrency),
  }),
};

export const bookingRequestAccept = defineChangeAction({
  name: "booking_request_accept",
  version: 1,
  description:
    "Accepts a booking request a guest made on the hotel's booking page (guestBookingId from " +
    "bookings_search or bookings_get), as Accept in the PMS does, before the request's " +
    "deadline. For a card request, accepting charges the guest's card through Stripe: the " +
    "amount held when they asked. For pay at the hotel nothing is charged now; for bank " +
    "transfer the guest gets the hotel's bank details and 24 hours to pay.",
  route: "POST /api/pms/properties/:propertyId/reservations/:guestBookingId/accept",
  pathParams: { guestBookingId: z.uuid() },
  body: z.strictObject({
    expectedAmount: z.string().regex(/^\d{1,13}\.\d{2}$/),
    expectedCurrency: z.string().regex(/^[A-Z]{3}$/),
  }),
  // The route takes its retry key from the body; Stripe's capture key is made from it, so a retry
  // never charges twice.
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  // The amount the card shows: the route accepts nothing once it changed.
  preconditions: ["expectedAmount", "expectedCurrency"],
  currentState: amountToAccept,
  authoritySites: [],
  // A charge and an acceptance can't be taken back from vayada: always asks first, never Undo.
  group: "ask",
  groupAfterUndo: "ask",
  permission: "pms.reservation.update",
  // The card shows the booking and its amount (the route checks it on the AI change path).
  alsoNeeds: ["pms.reservation.read"],
  // The AI learns only that it was accepted.
  output: z.object({}),
  surfaces: ["mcp"],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2532",
});
