import { externalBookingChanges } from "../integrations/externalBookingChanges.js";
import { describe, expect, it } from "vitest";

import { createTargetPmsInventoryReservationPort } from "../domains/pmsInventoryReservation.js";
import { createTargetBookingWebCheckoutAdapter } from "./bookingWebPublic.js";

const propertyA = "a9fccec2-eb4c-4c35-bfd3-02a748c2e117";
const propertyB = "b9fccec2-eb4c-4c35-bfd3-02a748c2e118";

describe("target Booking public audit regressions", () => {
  it.each([
    [{ isActive: false }, {}, { reason: "not_active", message: "This promo code is not active." }],
    [
      { validUntil: "2026-07-19" },
      {},
      { reason: "expired", message: "This promo code has expired." },
    ],
    [
      { validFrom: "2099-01-01" },
      {},
      {
        reason: "not_for_dates",
        message: "This promo code is not valid for your selected dates.",
      },
    ],
    [
      { stayDateFrom: "2026-09-13" },
      { checkIn: "2026-09-12" },
      {
        reason: "not_for_dates",
        message: "This promo code is not valid for your selected dates.",
      },
    ],
    [
      { applicableRoomIds: ["room-suite"] },
      { roomTypeId: "room-deluxe" },
      {
        reason: "not_for_room",
        message: "This promo code is not available for the selected room.",
      },
    ],
    [
      { minBookingValue: "500.00" },
      { bookingTotal: 270 },
      {
        reason: "below_minimum",
        message: "Your booking must be at least EUR 500 to use this code.",
        minimumAmount: 500,
        currency: "EUR",
      },
    ],
    [
      { currentUses: 10, maxUses: 10 },
      {},
      { reason: "used_up", message: "This promo code has reached its maximum number of uses." },
    ],
  ])("returns the specific promo rule failure (%j)", async (promo, request, refusal) => {
    const target = quoteHarness({ propertyId: propertyA, promo });

    await expect(
      target.adapter.validatePromo("hotel-a", { code: "SUMMER20", ...request }),
    ).resolves.toEqual({ valid: false, code: "SUMMER20", ...refusal });
  });

  it("says why a code that was never looked at, or isn't there, is refused", async () => {
    const none = quoteHarness({ propertyId: propertyA });
    await expect(none.adapter.validatePromo("hotel-a", { code: " " })).resolves.toEqual({
      valid: false,
      code: "",
      reason: "required",
      message: "Promo code is required",
    });
    await expect(none.adapter.validatePromo("hotel-a", { code: "nope" })).resolves.toEqual({
      valid: false,
      code: "NOPE",
      reason: "invalid",
      message: "Invalid promo code.",
    });
    const off = quoteHarness({ propertyId: propertyA, promo: {}, promoCodesOff: true });
    await expect(off.adapter.validatePromo("hotel-a", { code: "summer20" })).resolves.toEqual({
      valid: false,
      code: "SUMMER20",
      reason: "not_offered",
      message: "Promo codes aren't available at this hotel.",
    });
  });
});

function quoteHarness(options: {
  propertyId: string;
  timezone?: string;
  sameDayBookingsEnabled?: boolean;
  sameDayBookingCutoffTime?: string | null;
  referenceCollision?: boolean;
  promotionSettings?: unknown;
  /** The hotel's Promos switch is off. */
  promoCodesOff?: boolean;
  promo?: Partial<{
    isActive: boolean;
    validFrom: string | null;
    validUntil: string | null;
    stayDateFrom: string | null;
    applicableRoomIds: string[] | null;
    minBookingValue: string | null;
    currentUses: number;
    maxUses: number;
  }>;
}) {
  const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
  let publicQuoteReference: string | undefined;
  const pool = {
    async query(text: string, values?: readonly unknown[]) {
      calls.push({ text, values });
      if (text.includes("FROM hotel_catalog.property_slugs")) {
        return {
          rows: [
            {
              propertyId: options.propertyId,
              displayName: "Hotel Audit",
              defaultLocale: "en",
              timezone: options.timezone ?? "Europe/Berlin",
              sameDayBookingsEnabled: options.sameDayBookingsEnabled,
              sameDayBookingCutoffTime: options.sameDayBookingCutoffTime,
            },
          ],
        };
      }
      if (text.includes("FROM hotel_catalog.properties p")) {
        return {
          rows: [
            {
              propertyId: options.propertyId,
              defaultCurrency: "EUR",
              promotionSettings: options.promotionSettings,
              acceptedMethods: ["pay_at_property"],
              depositPolicy: {},
            },
          ],
        };
      }
      if (text.includes("FROM distribution.public_room_offer_snapshots")) {
        return {
          rows: [
            {
              publicOfferKey: "room-deluxe:nrf",
              roomTypeId: "room-deluxe",
              ratePlanId: "rate-plan-nrf",
              roomSummary: { name: "Deluxe Room" },
              rateSummary: { name: "Non-refundable", code: "NRF", rateType: "non_refundable" },
              occupancy: { maxAdults: 2, maxChildren: 0 },
              publicPolicy: {},
              paymentOptions: ["pay_at_property"],
              availableRooms: 2,
              nightlyRoomAmounts: [12, 13, 14].map((day) => ({
                stayDate: `2026-09-${day}`,
                grossRoomAmount: 90,
              })),
              roomTotal: "270.00",
              taxesAndFees: "0.00",
              discounts: "0.00",
              currency: "EUR",
              generatedAt: "2026-07-20T08:00:00.000Z",
              sourceFreshness: { pms: { status: "fresh" } },
              profileCapabilities: { payAtProperty: true },
            },
          ],
        };
      }
      if (text.includes('promo_codes_enabled AS "promoCodes"')) {
        return { rows: options.promoCodesOff ? [{ addOns: true, promoCodes: false }] : [] };
      }
      if (text.includes("FROM booking.promo_definitions promo")) {
        return {
          rows:
            options.promo === undefined
              ? []
              : [
                  {
                    promoDefinitionId: "59b3e1e1-95f8-47f2-8bf1-c2d18e3d7a66",
                    code: "SUMMER20",
                    discountType: "percentage",
                    discountValue: "20.00",
                    propertyCurrency: "EUR",
                    minBookingValue: null,
                    applicableRoomIds: null,
                    validFrom: null,
                    validUntil: null,
                    stayDateFrom: null,
                    stayDateUntil: null,
                    isActive: true,
                    maxUses: 10,
                    currentUses: 0,
                    ...options.promo,
                  },
                ],
        };
      }
      if (text.includes("INSERT INTO platform.idempotency_keys")) {
        return { rows: [{ id: "799e6c2a-95f8-47f2-8bf1-c2d18e3d7a66" }] };
      }
      if (text.includes("INSERT INTO booking.quote_sessions")) {
        publicQuoteReference = String(values?.[2]);
        return options.referenceCollision
          ? { rows: [] }
          : {
              rows: [
                {
                  quoteSessionId: "49b3e1e1-95f8-47f2-8bf1-c2d18e3d7a66",
                  publicQuoteReference,
                },
              ],
            };
      }
      return { rows: [] };
    },
    async end() {},
  };
  const adapter = createTargetBookingWebCheckoutAdapter({
    externalChanges: externalBookingChanges,
    connectionString: "postgresql://unused",
    inventoryReservationPort: createTargetPmsInventoryReservationPort(),
    pool: pool as never,
  });
  return {
    adapter,
    calls,
    get publicQuoteReference() {
      return publicQuoteReference;
    },
    get offerRead() {
      return calls.find((call) => call.text.includes("public_room_offer_snapshots"));
    },
    get quoteWrite() {
      return calls.find((call) => call.text.includes("INSERT INTO booking.quote_sessions"));
    },
    get promoApplicationWrite() {
      return calls.find((call) => call.text.includes("INSERT INTO booking.promo_applications"));
    },
  };
}

function bookingCollisionHarness(
  propertyId: string,
  policy: { timezone: string; cutoffLocalTime: string | null; now?: Date } = {
    timezone: "Europe/Berlin",
    cutoffLocalTime: "18:00",
    now: new Date("2026-09-01T10:00:00.000Z"),
  },
) {
  const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
  let publicBookingReference: string | undefined;
  const pool = {
    async query(text: string, values?: readonly unknown[]) {
      calls.push({ text, values });
      if (text.includes("FROM hotel_catalog.property_slugs")) {
        return {
          rows: [
            {
              propertyId,
              displayName: "Hotel Audit",
              defaultLocale: "en",
              timezone: policy.timezone,
              sameDayBookingsEnabled: true,
              sameDayBookingCutoffTime: policy.cutoffLocalTime,
            },
          ],
        };
      }
      if (text.includes("INSERT INTO platform.idempotency_keys")) {
        return { rows: [{ id: "899e6c2a-95f8-47f2-8bf1-c2d18e3d7a66" }] };
      }
      if (text.includes("FROM hotel_catalog.properties p")) {
        return {
          rows: [
            {
              defaultCurrency: "EUR",
              phoneRequired: false,
              paymentsEnabled: true,
              acceptedMethods: ["pay_at_property", "cash"],
              depositPolicy: {},
              onlineCardReady: false,
            },
          ],
        };
      }
      if (text.trimStart().startsWith("SELECT") && text.includes("FROM booking.quote_sessions")) {
        return {
          rows: [
            {
              quoteSessionId: "49b3e1e1-95f8-47f2-8bf1-c2d18e3d7a66",
              publicQuoteReference: "Q-AUDIT",
              requestedCheckIn: "2026-09-12",
              requestedCheckOut: "2026-09-15",
              adults: 2,
              children: 0,
              roomCount: 1,
              currency: "EUR",
              status: "active",
              selectedOfferSnapshot: {
                roomTypeId: "room-deluxe",
                publicOfferKey: "room-deluxe:nrf",
                paymentMethod: "pay_at_property",
                rateType: "non_refundable",
              },
              totals: { totalAmount: "270.00", balanceAmount: "270.00" },
              policySnapshot: {},
              expiresAt: "2026-09-12T23:00:00.000Z",
            },
          ],
        };
      }
      if (text.includes("UPDATE pms.inventory_days")) return { rows: [{ reserved: true }] };
      if (text.includes("SELECT * FROM booking_row")) {
        publicBookingReference = String(values?.[8]);
        return { rows: [] };
      }
      if (text.includes("WHERE public_reference = $1")) {
        publicBookingReference = String(values?.[0]);
        return { rows: [{ collided: true }] };
      }
      return { rows: [] };
    },
    async end() {},
  };
  const adapter = createTargetBookingWebCheckoutAdapter({
    externalChanges: externalBookingChanges,
    connectionString: "postgresql://unused",
    inventoryReservationPort: createTargetPmsInventoryReservationPort(),
    billingConfigReadPortFactory: () => ({
      getBillingConfig: async () => ({ propertyId }) as never,
    }),
    now: () => policy.now ?? new Date("2026-09-01T10:00:00.000Z"),
    pool: pool as never,
  });
  return {
    adapter,
    calls,
    get publicBookingReference() {
      return publicBookingReference;
    },
  };
}

function quoteContext() {
  return {
    operation: "booking-quote",
    requestId: "req-quote-audit",
    correlationId: "corr-quote-audit",
    idempotencyKey: "idem-quote-audit",
    fingerprint: "a".repeat(64),
    occurredAt: new Date("2026-07-20T08:00:00.000Z"),
  };
}

function bookingContext() {
  return {
    operation: "booking-create",
    requestId: "req-booking-audit",
    correlationId: "corr-booking-audit",
    idempotencyKey: "idem-booking-audit",
    fingerprint: "b".repeat(64),
    occurredAt: new Date("2026-09-01T10:00:00.000Z"),
  };
}

function bookingRequest() {
  return {
    quoteId: "Q-AUDIT",
    roomTypeId: "room-deluxe",
    guestEmail: "guest@example.test",
    checkIn: "2026-09-12",
    checkOut: "2026-09-15",
    adults: 2,
    children: 0,
    numberOfRooms: 1,
    paymentMethod: "pay_at_property",
    expectedTotalAmount: 270,
    balanceAmount: 270,
  };
}
