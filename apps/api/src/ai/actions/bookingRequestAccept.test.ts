import { afterEach, describe, expect, it, vi } from "vitest";

import {
  amountToAccept,
  bookingRequestAccept,
  requestAcceptProblem,
  type RequestAcceptState,
} from "./bookingRequestAccept.js";

const NOW = new Date("2026-12-09T09:40:00Z");
const IDR = (amountDecimal: string) => ({ amountDecimal, currency: "IDR" });

const cardRequest: RequestAcceptState = {
  bookingStatus: "pending_payment",
  method: "card",
  paymentStatus: "authorized",
  deadline: "2026-12-10T09:40:00.000Z",
  amountUnverified: false,
  awaitingConfirmation: false,
  cardHold: IDR("1545000.00"),
};

/** The reservation read, as GET .../reservations/:guestBookingId answers it. */
const answer = (item: Record<string, unknown>) => ({
  item: {
    status: "pending_payment",
    pricing: { totalAmount: IDR("1545000.00"), balanceAmount: IDR("1545000.00") },
    payment: { method: "card", status: "authorized" },
    hostResponseDeadlineAt: "2026-12-10T09:40:00.000Z",
    cardHold: IDR("463500.00"),
    ...item,
  },
});

describe("booking_request_accept@1 (VAY-2532 D1)", () => {
  afterEach(() => vi.useRealTimers());

  it("always asks first, on MCP only, and binds the amount it charges", () => {
    expect(bookingRequestAccept).toMatchObject({
      key: "booking_request_accept@1",
      group: "ask",
      groupAfterUndo: "ask",
      surfaces: ["mcp"],
      permission: "pms.reservation.update",
      alsoNeeds: ["pms.reservation.read"],
      preconditions: ["expectedAmount", "expectedCurrency"],
    });
  });

  it("asks only where Accept works in the PMS", () => {
    expect(requestAcceptProblem(cardRequest, NOW)).toBeNull();
    for (const method of ["pay_at_property", "cash", "bank_transfer"])
      expect(
        requestAcceptProblem(
          { ...cardRequest, method, paymentStatus: "unpaid", cardHold: null },
          NOW,
        ),
        method,
      ).toBeNull();
    const notARequest = [
      { bookingStatus: "confirmed" },
      { bookingStatus: "expired" },
      { deadline: null },
      { deadline: "2026-12-09T09:40:00.000Z" },
      // A booking-page bank transfer or PayPal payment has no accept step: Mark as paid.
      { awaitingConfirmation: true },
      { method: "paypal", paymentStatus: "unpaid", cardHold: null },
      { method: null, paymentStatus: "unpaid", cardHold: null },
    ];
    for (const change of notARequest)
      expect(requestAcceptProblem({ ...cardRequest, ...change }, NOW)?.message).toBe(
        "vayada didn't ask: this booking is not a request waiting for the hotel's answer.",
      );
    expect(requestAcceptProblem({ ...cardRequest, cardHold: null }, NOW)?.message).toMatch(
      /card isn't held/,
    );
    expect(
      requestAcceptProblem({ ...cardRequest, paymentStatus: "unpaid", cardHold: null }, NOW)
        ?.message,
    ).toMatch(/card isn't held/);
    expect(requestAcceptProblem({ ...cardRequest, amountUnverified: true }, NOW)?.message).toMatch(
      /isn't verified/,
    );
  });

  it("names what accepting charges: the card held, else the total", () => {
    // A deposit request holds only the deposit: that is the amount the Yes charges.
    expect(amountToAccept.pick(answer({}), {})).toEqual({
      expectedAmount: "463500.00",
      expectedCurrency: "IDR",
    });
    expect(
      amountToAccept.pick(
        answer({ payment: { method: "pay_at_property", status: "unpaid" }, cardHold: undefined }),
        {},
      ),
    ).toEqual({ expectedAmount: "1545000.00", expectedCurrency: "IDR" });
    // No card held: nothing to bind, so no card.
    expect(amountToAccept.pick(answer({ cardHold: undefined }), {})).toBeNull();
  });

  it("refuses before any card when the route wouldn't accept", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    expect(amountToAccept.refusal!(answer({}), {})).toBeNull();
    expect(amountToAccept.refusal!(answer({ status: "confirmed" }), {})?.code).toBe(
      "invalid_input",
    );
    expect(
      amountToAccept.refusal!(answer({ hostResponseDeadlineAt: "2026-12-09T09:00:00.000Z" }), {})
        ?.code,
    ).toBe("invalid_input");
    // A read without amounts is no request vayada can describe.
    expect(amountToAccept.refusal!(answer({ pricing: undefined }), {})?.code).toBe(
      "invalid_input",
    );
  });
});
