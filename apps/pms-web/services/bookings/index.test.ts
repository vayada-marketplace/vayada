import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  resolvePropertyId: vi.fn(),
}));

vi.mock("../api/pmsOperationsClient", () => ({
  pmsOperationsClient: { get: mocks.get, patch: mocks.patch, post: mocks.post },
  pmsOperationsRequestOptions: { headers: { "X-Vayada-Omit-Hotel-Context": "true" } },
}));

vi.mock("../api/pmsPropertyClient", () => ({
  resolveSelectedPmsPropertyId: mocks.resolvePropertyId,
  propertyEndpoint: (propertyId: string, path: string) =>
    `/api/pms/properties/${propertyId}/${path}`,
}));

vi.mock("../api/unsupported", () => ({
  unsupportedPmsNextStackFeature: vi.fn(),
}));

import { assignedRoomName, bookingsService, HIDDEN_GUEST_CONTACT } from ".";
import { ApiErrorResponse } from "../api/client";
import { calendarService } from "../calendar";
import { createElement } from "react";
import { create } from "react-test-renderer";
import MobileCalendar, { calendarLaneTop } from "../../components/calendar/MobileCalendar";
// prettier-ignore
import BookingStaySummary, { bookingSettlementLabel, expectedPaymentMethodLabel, stayRatePlanLabel } from "../../components/bookings/BookingStaySummary";

const reservation = {
  guestBookingId: "booking-1",
  bookingReference: "VAY-1",
  status: "confirmed",
  source: "direct_booking" as const,
  stay: { checkIn: "2026-07-23", checkOut: "2026-07-24", adults: 2, children: 0 },
  primaryGuest: {
    displayName: "Ada Lovelace",
    email: "ada@example.com",
    phone: null,
    countryCode: "GB",
    specialRequests: null,
  },
  addOns: [],
  assignments: [],
  checkin: { completedAt: null, pendingFlags: [] },
  checkout: { completedAt: null, pendingFlags: [] },
  bookedOffer: { roomTypeId: "room-type-1", roomName: "Munich Booking Room" },
  roomCount: 1,
  pricing: {
    totalAmount: { amountDecimal: "155.00", currency: "EUR" },
    balanceAmount: { amountDecimal: "155.00", currency: "EUR" },
  },
};

// prettier-ignore
const roomTypes = ["Suite", "Studio"].map((name, index) => ({ roomTypeId: `type-${index + 1}`, name, category: "", occupancyLimits: { total: index ? 4 : 2 }, baseRate: { amountDecimal: "100.00", currency: "EUR" }, roomCount: 1, ratePlans: [{ ratePlanId: `plan-${index + 1}`, name: `Plan ${index + 1}`, rateType: "flexible", baseRate: { amountDecimal: "100.00", currency: "EUR" }, active: true }] }));
// prettier-ignore
const assignments = [
  { assignmentId: "a-1", roomTypeId: "type-1", ratePlanId: "plan-1", roomId: "room-1", roomNumber: "101", position: 1, channel: "direct", stay: { checkIn: "2026-09-10", checkOut: "2026-09-12", adults: 1, children: 0 }, nightly: [{ serviceDate: "2026-09-10", applied: { amountDecimal: "100.00", currency: "EUR" }, evidenceQuality: "exact" }] },
  { assignmentId: "a-2", roomTypeId: "type-2", ratePlanId: "plan-2", roomId: "room-2", roomNumber: "202", position: 2, channel: "direct", stay: { checkIn: "2026-09-12", checkOut: "2026-09-15", adults: 2, children: 1 }, nightly: [{ serviceDate: "2026-09-12", applied: { amountDecimal: "180.00", currency: "EUR" }, evidenceQuality: "exact" }] },
];
// prettier-ignore
const heterogeneousReservation = { ...reservation, stay: { checkIn: "2026-08-01", checkOut: "2026-08-02", adults: 3, children: 1 }, assignments, roomCount: 2, payment: { method: null, expectedMethod: "cash", status: "unpaid" } };
// prettier-ignore
const reservationPage = (item: object) => ({ items: [item], pagination: { total: 1, limit: 500, offset: 0 } });
// prettier-ignore
const calendarResponse = (item: object) => async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : endpoint.includes("/reservations?") ? reservationPage(item) : { items: [] };

describe("PMS target booking projection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolvePropertyId.mockResolvedValue("property-1");
    mocks.get.mockImplementation(async (endpoint: string) => {
      if (endpoint.endsWith("/room-types")) {
        return { items: [] };
      }
      return {
        items: [reservation],
        pagination: { total: 1, limit: 50, offset: 0 },
      };
    });
  });

  it("preserves unverified pricing and never labels it paid or outstanding", async () => {
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types")
        ? { items: [] }
        : reservationPage({
            ...reservation,
            pricing: { ...reservation.pricing, amountStatus: "unverified" },
          }),
    );
    const booking = (await bookingsService.list()).bookings[0]!;
    expect(booking.amountStatus).toBe("unverified");
    expect(bookingSettlementLabel(booking)).toBe("Amount unverified");
    expect(bookingSettlementLabel({ ...booking, balanceAmount: 0, paymentStatus: "paid" })).toBe(
      "Amount unverified",
    );
  });

  it("loads bookings for a role without Rooms & rates, named after the booked offer (VAY-2168)", async () => {
    mocks.get.mockImplementation(async (requested: string) => {
      if (requested.endsWith("/room-types")) throw new ApiErrorResponse(403, { detail: "No" });
      return requested.includes("/reservations/")
        ? { item: reservation }
        : reservationPage(reservation);
    });
    expect((await bookingsService.list()).bookings.map((booking) => booking.roomName)).toEqual([
      "Munich Booking Room",
    ]);
    expect((await bookingsService.get("booking-1")).roomName).toBe("Munich Booking Room");
    // Any other failure still fails the list.
    mocks.get.mockImplementation(async (requested: string) => {
      if (requested.endsWith("/room-types")) throw new ApiErrorResponse(503, { detail: "Down" });
      return reservationPage(reservation);
    });
    await expect(bookingsService.list()).rejects.toThrow(ApiErrorResponse);
  });

  it("labels what a part-paid booking still owes, not its total", () => {
    // A card deposit paid €72 of €240 when booking (VAY-2205); €168 is left (VAY-2373).
    // prettier-ignore
    expect(bookingSettlementLabel({ amountStatus: "recorded", balanceAmount: 168, currency: "EUR", depositRequired: false, paymentStatus: "partially_paid", totalAmount: 240 })).toBe("€168 outstanding");
  });

  it("shows unverified instead of applied nightly prices in stay summaries", () => {
    const view = create(
      createElement(BookingStaySummary, {
        amountStatus: "unverified",
        expectedCount: 1,
        stays: [
          {
            position: 0,
            roomName: "Double",
            ratePlanName: null,
            roomNumber: "101",
            checkIn: "2026-09-10",
            checkOut: "2026-09-11",
            adults: 1,
            children: 0,
            nightly: [{ appliedAmount: 155, currency: "EUR", evidenceQuality: "exact" }],
          },
        ],
      }),
    );
    expect(JSON.stringify(view.toJSON())).toContain("Amount unverified");
    expect(JSON.stringify(view.toJSON())).not.toContain("€155");
    view.unmount();
  });

  it("keeps all selected room names and guest allocations before PMS assignment", async () => {
    const mixed = {
      ...reservation,
      roomCount: 3,
      roomLines: [
        {
          roomTypeId: "type-1",
          roomName: "Double",
          roomCount: 2,
          guests: [
            { adults: 2, children: 0 },
            { adults: 1, children: 1 },
          ],
          rateSummary: { name: "Flexible" },
        },
        {
          roomTypeId: "type-2",
          roomName: "Twin",
          roomCount: 1,
          guests: [{ adults: 2, children: 0 }],
          rateSummary: { name: "Non-refundable" },
        },
      ],
    };
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage(mixed),
    );
    const result = (await bookingsService.list()).bookings[0]!;
    expect(result.roomName).toBe("2 × Double + 1 × Twin");
    expect(result.stays).toMatchObject([
      {
        position: 0,
        roomName: "Double",
        adults: 2,
        children: 0,
        ratePlanName: "Flexible",
        roomNumber: null,
      },
      { position: 1, roomName: "Double", adults: 1, children: 1 },
      { position: 2, roomName: "Twin", adults: 2, children: 0, ratePlanName: "Non-refundable" },
    ]);
    expect(result.assignedRooms).toEqual([]);
    // VAY-2320: once the PMS has the rooms, their types name the booking, as they name the stays.
    // prettier-ignore
    mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage({ ...mixed, roomCount: 2, assignments }));
    expect((await bookingsService.list()).bookings[0]!.roomName).toBe("1 × Suite + 1 × Studio");
    // prettier-ignore
    mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage({ ...mixed, roomCount: 2, assignments: [assignments[0], { ...assignments[1], roomTypeId: "type-1" }] }));
    expect((await bookingsService.list()).bookings[0]!.roomName).toBe("Suite");
  });

  it("uses the booked offer and authoritative booking amounts when no PMS assignment exists", async () => {
    const result = await bookingsService.list();

    expect(result.bookings[0]).toMatchObject({
      roomTypeId: "room-type-1",
      roomName: "Munich Booking Room",
      checkIn: "2026-07-23",
      checkOut: "2026-07-24",
      nightlyRate: 155,
      numberOfRooms: 1,
      totalAmount: 155,
      balanceAmount: 155,
      currency: "EUR",
      guestCountry: "GB",
    });
  });

  it("maps guest requests and purchased add-ons into booking detail", async () => {
    const detailed = {
      ...reservation,
      primaryGuest: { ...reservation.primaryGuest, specialRequests: "Quiet room" },
      addOns: [
        { selectionId: "selection-1", addonId: "addon-1", name: "Breakfast", quantity: 2 },
        { selectionId: "selection-1", addonId: "addon-2", name: "Coffee", quantity: 1 },
      ],
    };
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: [] } : { item: detailed },
    );

    await expect(bookingsService.get("booking-1")).resolves.toMatchObject({
      specialRequests: "Quiet room",
      addonIds: ["addon-1", "addon-2"],
      addonNames: ["Breakfast", "Coffee"],
      addonQuantities: { "addon-1": 2, "addon-2": 1 },
      addonSelections: [
        {
          selectionIds: ["selection-1"],
          addonId: "addon-1",
          name: "Breakfast, Coffee",
          quantity: 3,
          dates: [],
        },
      ],
    });
  });

  it("keeps a booking's AI-made changes and who said yes, only when there are any (VAY-2560)", async () => {
    const madeByAi = [
      { change: "dates_changed", approvedBy: "Test Owner", at: "2026-12-08T06:31:00.000Z" },
      { change: "cancelled", approvedBy: null, at: "2026-12-08T07:12:00.000Z" },
      { change: "marked_paid", approvedBy: "Test Owner", at: "2026-12-08T07:20:00.000Z" },
    ];
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: [] } : { item: { ...reservation, madeByAi } },
    );
    expect((await bookingsService.get("booking-1"))?.madeByAi).toEqual(madeByAi);
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: [] } : { item: reservation },
    );
    expect(await bookingsService.get("booking-1")).not.toHaveProperty("madeByAi");
  });

  it("lists a per-night extra once, with its nights (VAY-2391)", async () => {
    const detailed = {
      ...reservation,
      addOns: [
        {
          selectionId: "night-2",
          addonId: "breakfast",
          name: "Breakfast",
          quantity: 2,
          serviceDates: ["2026-11-07"],
        },
        {
          selectionId: "night-1",
          addonId: "breakfast",
          name: "Breakfast",
          quantity: 2,
          serviceDates: ["2026-11-06"],
        },
        { selectionId: "bottle", addonId: "bottle", name: "Welcome bottle", quantity: 1 },
      ],
    };
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: [] } : { item: detailed },
    );
    await expect(bookingsService.get("booking-1")).resolves.toMatchObject({
      addonIds: ["breakfast", "bottle"],
      addonNames: ["Breakfast", "Welcome bottle"],
      addonQuantities: { breakfast: 2, bottle: 1 },
      addonDates: { breakfast: ["2026-11-06", "2026-11-07"], bottle: [] },
      // VAY-2409: check-in and check-out list it once too, and fulfil both nights together.
      addonSelections: [
        {
          selectionIds: ["night-2", "night-1"],
          addonId: "breakfast",
          name: "Breakfast",
          quantity: 2,
          dates: ["2026-11-06", "2026-11-07"],
        },
        {
          selectionIds: ["bottle"],
          addonId: "bottle",
          name: "Welcome bottle",
          quantity: 1,
          dates: [],
        },
      ],
    });
    // Lines whose quantities differ add up.
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types")
        ? { items: [] }
        : {
            item: {
              ...detailed,
              addOns: [
                { selectionId: "a", addonId: "spa", name: "Spa", quantity: 1 },
                { selectionId: "b", addonId: "spa", name: "Spa", quantity: 2 },
              ],
            },
          },
    );
    await expect(bookingsService.get("booking-1")).resolves.toMatchObject({
      addonIds: ["spa"],
      addonQuantities: { spa: 3 },
      addonSelections: [
        { selectionIds: ["a", "b"], addonId: "spa", name: "Spa", quantity: 3, dates: [] },
      ],
    });
  });

  it("submits the explicitly fulfilled add-on selections at check-out", async () => {
    mocks.post.mockResolvedValue({});
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: [] } : { item: reservation },
    );

    await bookingsService.completeCheckOut("booking-1", [], [], undefined, ["selection-1"]);

    expect(mocks.post).toHaveBeenCalledWith(
      "/api/pms/properties/property-1/reservations/booking-1/check-out",
      expect.objectContaining({ fulfilledAddonSelectionIds: ["selection-1"] }),
      expect.anything(),
    );
  });

  it("records a desk charge in the booking's currency, not always EUR", async () => {
    // prettier-ignore
    mocks.post.mockResolvedValue({ charge: { chargeId: "charge-1", label: "Minibar", amount: { amountDecimal: "1500.00", currency: "LKR" }, originalAmount: { amountDecimal: "1500.00", currency: "LKR" }, status: "pending", createdAt: "2026-10-26T10:00:00Z", settledAt: null, waivedAt: null } });

    await bookingsService.addCheckoutCharge("booking-1", "Minibar", 1500, "LKR");

    expect(mocks.post).toHaveBeenCalledWith(
      "/api/pms/properties/property-1/reservations/booking-1/checkout-charges",
      expect.objectContaining({ label: "Minibar", amountDecimal: "1500.00", currency: "LKR" }),
      expect.anything(),
    );
  });

  it("sends the same key for every try at marking one desk charge paid (VAY-2573)", async () => {
    // prettier-ignore
    mocks.post.mockResolvedValue({ charge: { chargeId: "charge-1", label: "Minibar", amount: { amountDecimal: "12.00", currency: "EUR" }, originalAmount: { amountDecimal: "12.00", currency: "EUR" }, status: "paid", createdAt: "2026-10-26T10:00:00Z", settledAt: "2026-10-26T10:05:00Z", waivedAt: null } });

    await bookingsService.markCheckoutChargePaid("booking-1", "charge-1");
    await bookingsService.markCheckoutChargePaid("booking-1", "charge-1");

    const key = "pms.checkout-charge.paid:charge-1:v1";
    expect(mocks.post).toHaveBeenCalledTimes(2);
    for (const call of mocks.post.mock.calls) {
      expect(call).toEqual([
        "/api/pms/properties/property-1/reservations/booking-1/checkout-charges/charge-1/paid",
        { commandId: key, idempotencyKey: key },
        expect.anything(),
      ]);
    }
  });

  it("defaults additive booking evidence while an older API instance rolls out", async () => {
    const { addOns: _addOns, ...legacyReservation } = reservation;
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types")
        ? { items: [] }
        : { items: [legacyReservation], pagination: { total: 1, limit: 50, offset: 0 } },
    );

    await expect(bookingsService.list()).resolves.toMatchObject({
      bookings: [{ addonIds: [], addonNames: [], addonQuantities: {} }],
    });
  });

  it("maps the exact Stripe fee, commission, and net payout", async () => {
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types")
        ? { items: [] }
        : {
            items: [
              {
                ...reservation,
                payment: {
                  method: "card",
                  expectedMethod: "manual_card",
                  status: "paid",
                  breakdown: {
                    grossAmount: { amountDecimal: "100.00", currency: "EUR" },
                    stripeFee: { amountDecimal: "3.20", currency: "EUR" },
                    vayadaCommission: { amountDecimal: "5.00", currency: "EUR" },
                    netPayout: { amountDecimal: "91.80", currency: "EUR" },
                  },
                },
              },
            ],
            pagination: { total: 1, limit: 50, offset: 0 },
          },
    );

    await expect(bookingsService.list()).resolves.toMatchObject({
      bookings: [
        {
          paymentBreakdown: {
            grossAmount: 100,
            stripeFee: 3.2,
            vayadaCommission: 5,
            netPayout: 91.8,
            currency: "EUR",
          },
        },
      ],
    });
  });

  it("keeps an assigned room type authoritative over the booked-offer fallback", async () => {
    mocks.get.mockImplementation(async (endpoint: string) => {
      if (endpoint.endsWith("/room-types")) {
        return {
          items: [
            {
              roomTypeId: "assigned-room-type",
              name: "Assigned Suite",
              occupancyLimits: { total: 2 },
              baseRate: { amountDecimal: "180.00", currency: "EUR" },
            },
          ],
        };
      }
      return {
        items: [
          {
            ...reservation,
            assignments: [
              {
                assignmentId: "assignment-1",
                roomTypeId: "assigned-room-type",
                roomId: "room-101",
                roomNumber: "101",
                position: 1,
                channel: "direct",
              },
            ],
          },
        ],
        pagination: { total: 1, limit: 50, offset: 0 },
      };
    });

    const result = await bookingsService.list();

    expect(result.bookings[0]).toMatchObject({
      roomTypeId: "assigned-room-type",
      roomName: "Assigned Suite",
      roomId: "room-101",
      roomNumber: "101",
      // The recorded booking amount, not the room type's current base rate (VAY-2089).
      nightlyRate: 155,
      recordedRoomCharges: null,
    });
  });

  it("hydrates manual payment state and uses the target acceptance and mark-paid commands", async () => {
    const manualReservation = {
      ...reservation,
      source: "manual" as const,
      status: "pending_payment",
      payment: { method: "bank_transfer", status: "unpaid" },
      hostResponseDeadlineAt: "2026-07-24T10:00:00.000Z",
    };
    mocks.post.mockResolvedValue({});
    mocks.get.mockImplementation(async (endpoint: string) => {
      if (endpoint.endsWith("/room-types")) return { items: [] };
      if (endpoint.endsWith("/reservations/booking-1")) return { item: manualReservation };
      return {
        items: [manualReservation],
        pagination: { total: 1, limit: 50, offset: 0 },
      };
    });

    await expect(bookingsService.acceptBooking("booking-1")).resolves.toMatchObject({
      channel: "manual",
      paymentMethod: "bank_transfer",
      paymentStatus: "unpaid",
      status: "pending",
      hostResponseDeadline: "2026-07-24T10:00:00.000Z",
    });
    await expect(bookingsService.markPaid("booking-1")).resolves.toMatchObject({
      paymentMethod: "bank_transfer",
    });

    expect(mocks.post.mock.calls[0]?.[0]).toBe(
      "/api/pms/properties/property-1/reservations/booking-1/accept",
    );
    expect(mocks.post.mock.calls[1]?.[0]).toBe(
      "/api/pms/properties/property-1/reservations/booking-1/mark-paid",
    );
    expect(mocks.post.mock.calls[0]?.[1]).toEqual({
      commandId: "pms.booking.accept:booking-1:v1",
      idempotencyKey: "pms.booking.accept:booking-1:v1",
    });
    expect(mocks.post.mock.calls[1]?.[1]).toEqual({
      commandId: "pms.booking.mark-paid:booking-1:v1",
      idempotencyKey: "pms.booking.mark-paid:booking-1:v1",
    });
  });

  it("targets one assignment and forwards the selected move rate policy", async () => {
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: roomTypes } : { item: heterogeneousReservation },
    );
    mocks.patch.mockResolvedValue({});

    await bookingsService.moveRoom("booking-1", "room-9", { assignmentId: "a-2" }, "target_base");
    await bookingsService.unassignRoom("booking-1", { assignmentId: "a-2" });

    expect(mocks.patch).toHaveBeenCalledWith(
      "/api/pms/properties/property-1/reservations/booking-1/assignments",
      expect.objectContaining({
        action: "move",
        roomId: "room-9",
        assignmentId: "a-2",
        ratePolicy: "target_base",
      }),
      expect.any(Object),
    );
    expect(mocks.patch).toHaveBeenLastCalledWith(
      "/api/pms/properties/property-1/reservations/booking-1/assignments",
      expect.objectContaining({ action: "unassign", assignmentId: "a-2" }),
      expect.any(Object),
    );
  });

  it("uses exact one-based positions when repeated room IDs lack assignment IDs", async () => {
    const reservationWithoutAssignmentIds = {
      ...heterogeneousReservation,
      assignments: assignments.map((assignment) => ({
        ...assignment,
        assignmentId: null,
        roomId: "room-1",
      })),
    };
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types")
        ? { items: roomTypes }
        : { item: reservationWithoutAssignmentIds },
    );
    mocks.patch.mockResolvedValue({});

    await bookingsService.moveRoom("booking-1", "room-9", { position: 1 });
    await bookingsService.unassignRoom("booking-1", { position: 1 });

    expect(mocks.patch.mock.calls[0]?.[1]).toMatchObject({
      action: "move",
      roomId: "room-9",
      position: 2,
    });
    expect(mocks.patch.mock.calls[1]?.[1]).toMatchObject({
      action: "unassign",
      roomId: null,
      position: 2,
    });
  });

  it("omits the assignment selector when the booking has no assignments", async () => {
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: roomTypes } : { item: reservation },
    );
    mocks.patch.mockResolvedValue({});

    await bookingsService.moveRoom("booking-1", "room-9");

    expect(mocks.patch.mock.calls[0]?.[1]).not.toHaveProperty("assignmentId");
    expect(mocks.patch.mock.calls[0]?.[1]).not.toHaveProperty("position");
  });

  it("uses the authoritative Booking correction response without a fallible reload", async () => {
    mocks.patch.mockResolvedValue({
      primaryGuest: {
        guestId: "guest-1",
        guestBookingId: "booking-1",
        role: "booker",
        displayName: "Ada Lovelace",
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        phone: null,
        countryCode: "NL",
        countryCodeRaw: null,
        countryCodeReviewRequired: false,
        arrivalTime: null,
        specialRequests: null,
      },
    });

    await expect(
      bookingsService.correctPrimaryGuestNationality("booking-1", "NL"),
    ).resolves.toEqual({
      guestCountry: "NL",
      guestCountryRaw: null,
      guestCountryReviewRequired: false,
    });
    expect(mocks.get).not.toHaveBeenCalled();

    expect(mocks.patch).toHaveBeenCalledWith(
      "/api/pms/properties/property-1/reservations/booking-1/primary-guest/nationality",
      {
        commandId: expect.any(String),
        idempotencyKey: expect.any(String),
        countryCode: "NL",
      },
      expect.any(Object),
    );
  });

  it("names a published-offer stay from its stored offer when it has no legacy rate plan", async () => {
    // Manual bookings priced from pricing-v2 offers keep rate_plan_id empty (VAY-1422).
    // prettier-ignore
    const offerTypes = [{ ...roomTypes[0]!, ratePlans: [{ ratePlanId: "flex-offer", pricingContractVersion: "pricing.v2", name: "Flexible", rateType: "flexible", baseRate: { amountDecimal: "100.00", currency: "EUR" }, active: true }] }];
    // prettier-ignore
    const offerReservation = { ...heterogeneousReservation, roomCount: 1, assignments: [{ ...assignments[0], ratePlanId: null, pricingOfferId: "flex-offer", childAgesAtCheckIn: [6] }] };
    // prettier-ignore
    mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: offerTypes } : reservationPage(offerReservation));
    const result = (await bookingsService.list()).bookings[0]!;
    expect(result.stays[0]).toMatchObject({
      roomName: "Suite",
      ratePlanName: "Flexible",
      childAgesAtCheckIn: [6],
    });
  });

  it("prices rooms from the recorded nights, not the room type's legacy base rate", async () => {
    // Rooms priced in the pricing editor keep a 0 base rate (VAY-2089).
    // prettier-ignore
    const zeroBaseTypes = [{ ...roomTypes[0]!, baseRate: { amountDecimal: "0.00", currency: "EUR" }, ratePlans: [] }];
    // prettier-ignore
    const night = (serviceDate: string, amountDecimal: string) => ({ serviceDate, applied: { amountDecimal, currency: "EUR" }, evidenceQuality: "exact" });
    // prettier-ignore
    const manual = (nightly: object[]) => ({ ...reservation, source: "manual" as const, stay: { checkIn: "2026-11-16", checkOut: "2026-11-18", adults: 1, children: 0 }, pricing: { totalAmount: { amountDecimal: "200.00", currency: "EUR" }, balanceAmount: { amountDecimal: "200.00", currency: "EUR" } }, assignments: [{ ...assignments[0], ratePlanId: null, pricingOfferId: null, stay: { checkIn: "2026-11-16", checkOut: "2026-11-18", adults: 1, children: 0 }, nightly }] });
    const read = async (item: object) => {
      // prettier-ignore
      mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: zeroBaseTypes } : reservationPage(item));
      return (await bookingsService.list()).bookings[0]!;
    };

    const even = await read(manual([night("2026-11-16", "100.00"), night("2026-11-17", "100.00")]));
    expect(even).toMatchObject({
      nightlyRate: 100,
      recordedRoomCharges: 200,
      nightlyRateVaries: false,
    });
    expect(even.stays[0]).toMatchObject({ ratePlanName: null, customRate: true });
    const t = (key: string) => key;
    expect(stayRatePlanLabel(even.stays[0]!, t as never)).toBe(
      "calendar.targetManualBooking.customRate",
    );
    // prettier-ignore
    expect(stayRatePlanLabel({ ...even.stays[0]!, customRate: false }, t as never)).toBe("bookings.detail.ratePlanUnavailable");
    expect(stayRatePlanLabel({ ...even.stays[0]!, ratePlanName: "Flexible" }, t as never)).toBe(
      "Flexible",
    );

    const varied = await read(
      manual([night("2026-11-16", "100.00"), night("2026-11-17", "150.00")]),
    );
    expect(varied).toMatchObject({
      nightlyRate: 125,
      recordedRoomCharges: 250,
      nightlyRateVaries: true,
    });

    // A night without a recorded price leaves the booking total as the only evidence.
    // Cancelling nets each night to 0 with a reversal; the booked total still prices the stay.
    // prettier-ignore
    const cancelled = await read({ ...manual([night("2026-11-16", "0.00"), night("2026-11-17", "0.00")]), status: "canceled" });
    expect(cancelled).toMatchObject({
      status: "cancelled",
      nightlyRate: 100,
      recordedRoomCharges: null,
    });

    const partial = await read(manual([night("2026-11-16", "100.00")]));
    expect(partial).toMatchObject({
      nightlyRate: 100,
      recordedRoomCharges: null,
      nightlyRateVaries: false,
    });
  });

  it("maps the cancellation terms each stay was booked under", async () => {
    // prettier-ignore
    const read = async (bookedCancellation: object | null) => {
      const item = { ...heterogeneousReservation, roomCount: 1, assignments: [{ ...assignments[0], bookedCancellation }] };
      mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage(item));
      return (await bookingsService.list()).bookings[0]!.stays[0]!.cancellation;
    };
    const flexible = {
      type: "free_until_days_before_arrival",
      freeCancellationDeadlineDays: 7,
      afterDeadlinePenalty: "full_booking_amount",
      noShowPenalty: "full_booking_amount",
    };
    expect(await read({ kind: "flexible", terms: flexible })).toEqual({
      kind: "flexible",
      freeCancellationDays: 7,
      refundTiers: null,
    });
    // Partial-refund terms refund by notice period, longest first, as guests saw them.
    // prettier-ignore
    const tiers = [{ minDaysBeforeCheckIn: 7, refundPercent: 20 }, { minDaysBeforeCheckIn: 30, refundPercent: 50 }];
    // prettier-ignore
    expect(await read({ kind: "flexible", terms: { ...flexible, flexibleCancellationType: "partial_refund", partialRefundAmountPercent: 50, partialRefundTiers: tiers } })).toEqual({ kind: "flexible", freeCancellationDays: 7, refundTiers: [tiers[1], tiers[0]] });
    // Older terms carry one window and percent instead of tiers.
    // prettier-ignore
    expect(await read({ kind: "flexible", terms: { ...flexible, flexibleCancellationType: "partial_refund", partialRefundCancelWindowDays: 14, partialRefundAmountPercent: 50 } })).toMatchObject({ refundTiers: [{ minDaysBeforeCheckIn: 14, refundPercent: 50 }] });
    expect(await read({ kind: "non_refundable" })).toEqual({ kind: "non_refundable" });
    expect(await read(null)).toBeNull();
  });

  it("maps exact and partial stay evidence without copying booking-wide values", async () => {
    // prettier-ignore
    mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage(heterogeneousReservation));
    const complete = (await bookingsService.list()).bookings[0]!;
    // VAY-2320: the booking is named by all its rooms, not the first room's type, and each room
    // by its own type.
    expect(complete.roomName).toBe("1 × Suite + 1 × Studio");
    expect(complete.assignedRooms.map((room) => assignedRoomName(complete, room))).toEqual([
      "Suite",
      "Studio",
    ]);
    // A room an OTA change removed stays above the room count and isn't counted.
    // prettier-ignore
    mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage({ ...heterogeneousReservation, roomCount: 1, assignments: [assignments[0], { ...assignments[1], assignmentStatus: "released" }] }));
    expect((await bookingsService.list()).bookings[0]!.roomName).toBe("Suite");
    expect(complete.expectedPaymentMethod).toBe("cash");
    // prettier-ignore
    expect(complete.stays).toMatchObject([{ position: 0, roomName: "Suite", ratePlanName: "Plan 1", checkIn: "2026-09-10", adults: 1, nightly: [{ appliedAmount: 100 }] }, { position: 1, roomName: "Studio", ratePlanName: "Plan 2", checkIn: "2026-09-12", adults: 2, nightly: [{ appliedAmount: 180 }] }]);
    // prettier-ignore
    const partialReservation = { ...heterogeneousReservation, assignments: [assignments[0], { ...assignments[1], stay: undefined, nightly: [] }] };
    // prettier-ignore
    mocks.get.mockImplementation(async (endpoint: string) => endpoint.endsWith("/room-types") ? { items: roomTypes } : reservationPage(partialReservation));
    // prettier-ignore
    expect((await bookingsService.list()).bookings[0]!.stays[1]).toMatchObject({ checkIn: null, checkOut: null, adults: null, children: null, nightly: [] });
  });
  it("marks booking-page bank transfers and PayPal as waiting for the hotel's payment confirmation", async () => {
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types")
        ? { items: [] }
        : reservationPage({
            ...reservation,
            status: "pending_payment",
            payment: { method: "bank_transfer", expectedMethod: "bank_transfer", status: "unpaid" },
            awaitingHotelPaymentConfirmation: true,
          }),
    );
    expect((await bookingsService.list()).bookings[0]).toMatchObject({
      status: "pending",
      paymentMethod: "bank_transfer",
      awaitingPaymentConfirmation: true,
    });
    mocks.get.mockImplementation(async (endpoint: string) =>
      endpoint.endsWith("/room-types") ? { items: [] } : reservationPage(reservation),
    );
    expect((await bookingsService.list()).bookings[0]?.awaitingPaymentConfirmation).toBe(false);
  });
  it("filters the Pending and Cancelled tabs by the stored lifecycle statuses", async () => {
    for (const [tab, stored] of [
      ["pending", "pending_payment"],
      ["cancelled", "canceled"],
      ["confirmed", "confirmed"],
      ["checked_in", "checked_in"],
    ]) {
      mocks.get.mockClear();
      await bookingsService.list({ status: tab, limit: 50, offset: 0 });
      expect(mocks.get).toHaveBeenCalledWith(
        `/api/pms/properties/property-1/reservations?status=${stored}&limit=50&offset=0`,
        expect.anything(),
      );
    }
  });
  it("surfaces target read errors", async () => {
    mocks.get.mockRejectedValue(new Error("read model unavailable"));
    await expect(bookingsService.get("booking-1")).rejects.toThrow("read model unavailable");
  });
});
describe("PMS target calendar projection", () => {
  it("keeps one reservation identity while placing each exact stay independently", async () => {
    mocks.resolvePropertyId.mockResolvedValue("property-1");
    mocks.get.mockImplementation(calendarResponse(heterogeneousReservation));
    const result = await calendarService.getCalendarData("2026-09-10", "2026-09-16");
    // prettier-ignore
    expect(result.bookings).toMatchObject([{ id: "booking-1", bookingReference: "VAY-1", roomPosition: 0, checkIn: "2026-09-10", checkOut: "2026-09-12" }, { id: "booking-1", bookingReference: "VAY-1", roomPosition: 1, checkIn: "2026-09-12", checkOut: "2026-09-15" }]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-11T12:00:00Z"));
    // VAY-2470: the phone lists each room with the stay that holds it on the tapped day.
    // prettier-ignore
    const room = (id: string, roomTypeId: string, roomNumber: string) => ({ id, roomTypeId, roomTypeName: roomTypeId, roomNumber, floor: "1", status: "available", baseRate: 0, currency: null, maxOccupancy: 2, size: 0 });
    // prettier-ignore
    const mobile = create(createElement(MobileCalendar, { currentMonth: new Date(), bookings: result.bookings.map((booking) => ({ ...booking, checkIn: "2026-09-10", checkOut: "2026-09-12" })), blocks: [], roomTypes: [], rooms: [room("room-1", "type-1", "101"), room("room-2", "type-2", "202")], blocksForRoom: () => [], nightRates: {}, rateNames: {}, currency: null, onMonthChange: vi.fn(), onSelectBooking: vi.fn(), onNewBooking: vi.fn(), onBlockRoom: vi.fn(), onSelectBlock: vi.fn(), onSelectRoom: vi.fn() }));
    try {
      expect(JSON.stringify(mobile.toJSON())).toContain("VAY-1 · room 1 of 2");
      expect(JSON.stringify(mobile.toJSON())).toContain("VAY-1 · room 2 of 2");
      expect([0, 1].map(calendarLaneTop)).toEqual([6, 42]);
    } finally {
      mobile.unmount();
      vi.useRealTimers();
    }
  });
  it("labels every expected method without using settlement state", () => {
    // prettier-ignore
    expect((["unknown", "pay_at_property", "bank_transfer", "manual_card", "cash", "other"] as const).map((method) => expectedPaymentMethodLabel(method))).toEqual(["Not specified", "Pay at Property", "Bank Transfer", "Manual Card", "Cash", "Other"]);
    // prettier-ignore
    expect([`${expectedPaymentMethodLabel("bank_transfer")}: ${bookingSettlementLabel({ balanceAmount: 100, currency: "EUR", depositRequired: false, paymentStatus: "unpaid", totalAmount: 100 })}`, `${expectedPaymentMethodLabel("manual_card")}: ${bookingSettlementLabel({ balanceAmount: 0, currency: "EUR", depositRequired: false, paymentStatus: "paid", totalAmount: 100 })}`]).toEqual(["Bank Transfer: €100 outstanding", "Manual Card: Payment recorded"]);
  });
});
describe("PMS guest contact projection", () => {
  it("marks masked additional guest contact as read-only", async () => {
    mocks.resolvePropertyId.mockResolvedValue("property-1");
    mocks.get.mockResolvedValue({
      items: [
        {
          guestId: "guest-2",
          guestBookingId: "booking-1",
          role: "additional_guest",
          displayName: "Charles Babbage",
          firstName: "Charles",
          lastName: "Babbage",
          email: HIDDEN_GUEST_CONTACT,
          phone: HIDDEN_GUEST_CONTACT,
          countryCode: "GB",
          arrivalTime: null,
          specialRequests: null,
        },
      ],
    });

    await expect(bookingsService.listAdditionalGuests("booking-1")).resolves.toEqual({
      guests: [
        expect.objectContaining({
          firstName: "Charles",
          nationality: "GB",
          email: HIDDEN_GUEST_CONTACT,
          phone: HIDDEN_GUEST_CONTACT,
          guestContactHidden: true,
        }),
      ],
    });
  });
});

describe("PMS booking date-change requests", () => {
  const changeRequest = {
    id: "change-1",
    bookingId: "booking-1",
    status: "accepted" as const,
    oldCheckIn: "2026-07-23",
    oldCheckOut: "2026-07-24",
    oldAddonIds: [],
    oldAddonQuantities: {},
    oldAddonDates: {},
    oldTotal: 155,
    requestedCheckIn: "2026-07-25",
    requestedCheckOut: "2026-07-26",
    requestedAddonIds: [],
    requestedAddonQuantities: {},
    requestedAddonDates: {},
    requestedAddonNames: [],
    newTotal: 175,
    priceDifference: 20,
    currency: "EUR",
    declineReason: null,
    decidedAt: "2026-07-22T10:00:00.000Z",
    createdAt: "2026-07-22T09:00:00.000Z",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolvePropertyId.mockResolvedValue("property-1");
  });

  it("loads Booking-domain change requests and maps accepted to approved", async () => {
    mocks.get.mockResolvedValue(changeRequest);

    await expect(bookingsService.getChangeRequest("booking-1")).resolves.toMatchObject({
      id: "change-1",
      status: "approved",
    });
    expect(mocks.get).toHaveBeenCalledWith(
      "/api/pms/properties/property-1/reservations/booking-1/change-request",
      expect.any(Object),
    );
  });

  it("accepts and declines through property-scoped Booking routes with idempotency", async () => {
    mocks.post.mockResolvedValueOnce(changeRequest).mockResolvedValueOnce({
      ...changeRequest,
      status: "declined",
      declineReason: "Dates are closed",
    });

    await expect(
      bookingsService.approveChangeRequest("booking-1", "change-1"),
    ).resolves.toMatchObject({ status: "approved" });
    await expect(
      bookingsService.declineChangeRequest("booking-1", "change-1", "Dates are closed"),
    ).resolves.toMatchObject({ status: "declined", declineReason: "Dates are closed" });

    expect(mocks.post.mock.calls[0]?.[0]).toBe(
      "/api/pms/properties/property-1/reservations/booking-1/change-request/change-1/accept",
    );
    expect(mocks.post.mock.calls[0]?.[2]).toMatchObject({
      headers: expect.objectContaining({
        "Idempotency-Key": "booking.change:accept:booking-1:change-1",
      }),
    });
    expect(mocks.post.mock.calls[1]?.[0]).toBe(
      "/api/pms/properties/property-1/reservations/booking-1/change-request/change-1/decline",
    );
    expect(mocks.post.mock.calls[1]?.[1]).toMatchObject({ reason: "Dates are closed" });
    expect(mocks.post.mock.calls[1]?.[2]).toMatchObject({
      headers: expect.objectContaining({
        "Idempotency-Key": "booking.change:decline:booking-1:change-1",
      }),
    });
  });
});
