// VAY-2663: the money a Booking action's preview shows, as an MCP change names it back.
import { describe, expect, it } from "vitest";

import { cancelPreview, datesPreview } from "./bookingRequests.js";

const preview = (impact: Record<string, unknown>) => ({
  previewId: "a0a0a0a0-0000-4000-8000-000000000001",
  expiresAt: "2026-12-11T10:10:00.000Z",
  impact: {
    currency: "IDR",
    totalAmount: "1030000.00",
    newTotalAmount: "1030000.00",
    ...impact,
  },
});

describe("the money of a Booking action preview (VAY-2663)", () => {
  it("is what the stay costs more, or less, at the new dates", () => {
    expect(datesPreview.money!(preview({ newTotalAmount: "1545000.00" }), {})).toEqual({
      amountDecimal: "515000.00",
      currency: "IDR",
    });
    expect(datesPreview.money!(preview({ newTotalAmount: "515000.00" }), {})).toEqual({
      amountDecimal: "-515000.00",
      currency: "IDR",
    });
    expect(datesPreview.money!(preview({ newTotalAmount: "a lot" }), {})).toBeNull();
  });

  it("is what goes back to the guest's card on a cancel, and nothing without a card payment", () => {
    expect(
      cancelPreview.money!(
        preview({
          cardRefund: { paidMinor: "103000000", refundMinor: "51500000", currency: "IDR" },
        }),
        {},
      ),
    ).toEqual({ amountDecimal: "515000.00", currency: "IDR" });
    expect(
      cancelPreview.money!(
        preview({ cardRefund: { paidMinor: "12000", refundMinor: "12000", currency: "EUR" } }),
        {},
      ),
    ).toEqual({ amountDecimal: "120.00", currency: "EUR" });
    expect(cancelPreview.money!(preview({ cardRefund: null }), {})).toEqual({
      amountDecimal: "0",
      currency: "IDR",
    });
    expect(cancelPreview.money!(preview({}), {})).toEqual({ amountDecimal: "0", currency: "IDR" });
  });

  it("throws on a preview without its money, so the change reads as unavailable", () => {
    expect(() => cancelPreview.money!({ previewId: "x" }, {})).toThrow();
  });
});
