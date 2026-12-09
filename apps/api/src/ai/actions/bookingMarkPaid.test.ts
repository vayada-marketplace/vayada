import { describe, expect, it } from "vitest";

import { PMS_DESK_SETTLEMENT_METHODS } from "../../routes/pmsOperations.js";
import {
  MARK_PAID_SETTLEMENT_METHODS,
  balanceToRecord,
  markPaidNeedsOwner,
  markPaidProblem,
  type MarkPaidState,
} from "./bookingMarkPaid.js";

// VAY-2532 B2: vayada asks only where the route records a payment, as Mark as paid in the PMS.
const reservation = (
  item: {
    status?: string;
    method?: string | null;
    paymentStatus?: string;
    balance?: string;
    currency?: string;
    amountStatus?: string;
    awaiting?: true;
  } = {},
) => ({
  item: {
    status: item.status ?? "confirmed",
    pricing: {
      amountStatus: item.amountStatus ?? "recorded",
      totalAmount: { amountDecimal: "3090000.00", currency: item.currency ?? "IDR" },
      balanceAmount: {
        amountDecimal: item.balance ?? "1545000.00",
        currency: item.currency ?? "IDR",
      },
    },
    payment: {
      method: item.method === undefined ? "pay_at_property" : item.method,
      status: item.paymentStatus ?? "unpaid",
    },
    ...(item.awaiting ? { awaitingHotelPaymentConfirmation: item.awaiting } : {}),
  },
});

const NOT_RECORDED = expect.stringContaining("only a booking paid at the hotel");
const NOTHING_LEFT = "vayada didn't ask: this booking has nothing left to pay.";

describe("booking_mark_paid@1 (VAY-2532)", () => {
  it("offers the desk's own methods", () => {
    expect([...MARK_PAID_SETTLEMENT_METHODS]).toEqual([...PMS_DESK_SETTLEMENT_METHODS]);
  });

  it("reads the balance as the reservation shows it", () => {
    expect(balanceToRecord.pick(reservation(), {})).toEqual({
      expectedBalanceAmount: "1545000.00",
      expectedCurrency: "IDR",
    });
    // An amount of another shape has nothing to compare with.
    expect(balanceToRecord.pick(reservation({ balance: "1545000" }), {})).toBeNull();
    expect(balanceToRecord.pick({ item: { status: "confirmed" } }, {})).toBeNull();
  });

  it.each([
    ["pay at the hotel, confirmed", {}, null],
    ["pay at the hotel, the guest in the house", { status: "in_house" }, null],
    ["an accepted bank transfer", { method: "bank_transfer" }, null],
    ["a PayPal payment waiting", { method: "paypal", status: "pending_payment" }, null],
    [
      "a booking-page bank transfer to confirm",
      { method: "bank_transfer", status: "pending_payment", awaiting: true as const },
      null,
    ],
    [
      "the rest of a card deposit, the guest checked in",
      { method: "card", paymentStatus: "partially_paid", status: "checked_in" },
      null,
    ],
    ["a booking made in the PMS (no method)", { method: null }, NOT_RECORDED],
    ["a card booking with nothing paid", { method: "card" }, NOT_RECORDED],
    ["a cancelled booking", { status: "cancelled" }, NOT_RECORDED],
    [
      "a bank transfer not accepted yet",
      { method: "bank_transfer", status: "pending_review" },
      NOT_RECORDED,
    ],
    ["a PayPal booking already confirmed", { method: "paypal" }, NOT_RECORDED],
    ["a paid booking", { paymentStatus: "paid", balance: "0.00" }, NOTHING_LEFT],
    ["no balance left", { balance: "0.00" }, NOTHING_LEFT],
    [
      "an unverified Airbnb amount",
      { amountStatus: "unverified" },
      "vayada didn't ask: this booking's amount isn't verified yet, so it can't be marked paid.",
    ],
  ] as const)("asks for %s: %s", (_label, item, message) => {
    const refusal = balanceToRecord.refusal!(reservation(item), {});
    if (message === null) expect(refusal).toBeNull();
    else expect(refusal).toEqual({ code: "invalid_input", message });
  });

  it("says when only the account owner may confirm the payment (VAY-2575)", () => {
    const state = (patch: Partial<MarkPaidState>): MarkPaidState => ({
      bookingStatus: "confirmed",
      method: "bank_transfer",
      paymentStatus: "unpaid",
      balanceDecimal: "100.00",
      amountUnverified: false,
      awaitingConfirmation: false,
      ...patch,
    });
    expect(markPaidNeedsOwner(state({}), "cash")).toBe(false);
    expect(markPaidNeedsOwner(state({}), "manual_card")).toBe(false);
    expect(markPaidNeedsOwner(state({}), "bank_transfer")).toBe(true);
    expect(markPaidNeedsOwner(state({}))).toBe(true);
    expect(markPaidNeedsOwner(state({ bookingStatus: "pending_payment" }), "cash")).toBe(true);
    expect(markPaidNeedsOwner(state({ method: "pay_at_property" }), "other")).toBe(false);
    expect(markPaidNeedsOwner(state({ method: "card" }))).toBe(false);
    expect(markPaidProblem(state({}))).toBeNull();
  });
});
