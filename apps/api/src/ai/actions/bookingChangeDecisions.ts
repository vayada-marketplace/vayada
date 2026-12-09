// VAY-2532 E: an AI app asks to answer the date change a guest asked for on vayada's booking page,
// as Approve change and Decline change on the PMS booking do. Both always ask first: the guest sees
// the answer (and a decline's reason) on their booking page, and vayada can't take it back. The AI
// names the booking; vayada reads the request that waits for an answer, and the route refuses it
// once it was answered or withdrawn, so a Yes never answers another request.
import { z } from "zod";

import {
  defineChangeAction,
  type ChangeCurrentState,
  type ChangeRefusal,
} from "./defineChangeAction.js";

/** A guest's date change request as the PMS booking reads it (the latest one of the booking). */
const changeRequest = z.object({
  id: z.string(),
  status: z.string(),
  /** Only a request from a booking channel (an Airbnb alteration) has it. */
  providerRequest: z.unknown().optional(),
});

const NONE_WAITING: ChangeRefusal = {
  code: "invalid_input",
  message: "vayada didn't ask: this booking has no change request waiting for an answer.",
};

/**
 * An Airbnb alteration is answered on Airbnb's side later, and its decline takes no reason: only a
 * person answers it, on the booking in vayada.
 */
const CHANNEL_REQUEST: ChangeRefusal = {
  code: "invalid_input",
  message:
    "vayada didn't ask: a change request from a booking channel such as Airbnb is answered by a " +
    "person, on the booking in vayada.",
};

/** The request that waits for an answer: the change keeps its id, and the route checks it. */
export const waitingChangeRequest: ChangeCurrentState = {
  route: "GET /api/pms/properties/:hotelId/reservations/:bookingId/change-request",
  refusal(answer) {
    // A booking without any request answers without one.
    if (answer === null || answer === undefined || answer === "") return NONE_WAITING;
    const request = changeRequest.parse(answer);
    if (request.status !== "pending") return NONE_WAITING;
    if (request.providerRequest !== undefined && request.providerRequest !== null) {
      return CHANNEL_REQUEST;
    }
    return null;
  },
  pick(answer) {
    const request = changeRequest.parse(answer);
    return request.status === "pending" ? { changeRequestId: request.id.toLowerCase() } : null;
  },
  missing: NONE_WAITING,
};

const shared = {
  version: 1,
  pathParams: { bookingId: z.uuid(), changeRequestId: z.uuid() },
  // The route takes its retry key from the Idempotency-Key header.
  idempotency: { in: "header" },
  // The request the card shows; the route answers nothing once it was answered or withdrawn.
  preconditions: ["changeRequestId"],
  currentState: waitingChangeRequest,
  authoritySites: [],
  // The guest sees the answer at once and vayada can't take it back: always asks first.
  group: "ask",
  groupAfterUndo: "ask",
  permission: "pms.reservation.update",
  // The card shows the booking and its request (the route checks it on the AI change path).
  alsoNeeds: ["pms.reservation.read"],
  // The AI learns only that it was done.
  output: z.object({}),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2532",
} as const;

export const bookingChangeAccept = defineChangeAction({
  ...shared,
  name: "booking_change_accept",
  description:
    "Asks the person to approve the date change a guest asked for on vayada's booking page, as " +
    "Approve change on the PMS booking does: the stay moves to the dates the guest asked for, " +
    "at the price they were shown. bookingId is the guestBookingId from bookings_search or " +
    "bookings_get. vayada finds the request that waits for an answer, shows the person a card " +
    "with the dates and the price, and changes nothing until they say Yes there. A change " +
    "request from a booking channel such as Airbnb is answered by a person in vayada.",
  route:
    "POST /api/pms/properties/:hotelId/reservations/:bookingId/change-request/:changeRequestId/accept",
  body: z.strictObject({}),
});

export const bookingChangeDecline = defineChangeAction({
  ...shared,
  name: "booking_change_decline",
  description:
    "Asks the person to decline the date change a guest asked for on vayada's booking page, as " +
    "Decline change on the PMS booking does: the booking stays as it is. bookingId is the " +
    "guestBookingId from bookings_search or bookings_get. reason is optional: the guest reads it " +
    "on their booking page, so write it to the guest, in their language. It may hold no email " +
    "address or phone number other than the hotel's own, no link, no bank details and no " +
    "booking reference. vayada shows the person a card and changes nothing until they say Yes " +
    "there.",
  route:
    "POST /api/pms/properties/:hotelId/reservations/:bookingId/change-request/:changeRequestId/decline",
  body: z.strictObject({
    reason: z
      .string()
      .min(1)
      .max(1000)
      .regex(/\S/, "write a reason, or leave it out")
      .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/, "leave out control characters")
      .optional(),
  }),
  // The reason reaches the guest: checked when the AI asks and again by the route at the Yes.
  guestText: { fields: ["reason"] },
});
