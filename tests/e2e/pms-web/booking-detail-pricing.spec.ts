import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  PMS_WEB_RESERVATION_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebReservation,
  pmsWebRoomType,
} from "../support/pmsWebMocks";

// VAY-2089: rooms priced in the pricing editor keep a legacy base rate of 0, so Booking Detail
// must price and name a stay from what was recorded for it.
const base = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}`;
const stay = { checkIn: "2026-11-16", checkOut: "2026-11-18", adults: 1, children: 0 };
const euros = (amountDecimal: string) => ({ amountDecimal, currency: "EUR" });
const night = (serviceDate: string) => ({
  serviceDate,
  applied: euros("100.00"),
  evidenceQuality: "exact",
});

function manualBooking(assignment: object, status = "confirmed") {
  return {
    ...pmsWebReservation,
    source: "manual",
    status,
    stay,
    pricing: { totalAmount: euros("200.00"), balanceAmount: euros("200.00") },
    assignments: [
      {
        ...pmsWebReservation.assignments[0],
        stay,
        nightly: [night("2026-11-16"), night("2026-11-17")],
        ...assignment,
      },
    ],
  };
}

async function mockBooking(page: Page, item: object, ratePlans: object[] = []) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "test-owner",
        roleKey: "hotel_owner",
        // Real owners also hold Hotel setup read (0024): the booking shows its times in the hotel's zone,
        // read from its profile (VAY-2661).
        permissions: ["hotel_catalog.setup.read", "pms.operations.read", "pms.operations.manage"],
      },
    }),
  );
  await page.route(`${base}/room-types*`, (route) =>
    route.fulfill({
      json: { items: [{ ...pmsWebRoomType, baseRate: euros("0.00"), ratePlans }] },
    }),
  );
  await page.route(
    (url) => url.pathname.endsWith(`/properties/${PMS_WEB_PROPERTY_ID}/reservations`),
    (route) =>
      route.fulfill({ json: { items: [item], pagination: { total: 1, limit: 500, offset: 0 } } }),
  );
  await page.route(`${base}/reservations/${PMS_WEB_RESERVATION_ID}`, (route) =>
    route.fulfill({ json: { item } }),
  );
  for (const suffix of ["notes", "additional-guests"])
    await page.route(`${base}/reservations/${PMS_WEB_RESERVATION_ID}/${suffix}`, (route) =>
      route.fulfill({ json: { items: [] } }),
    );
}

const ratePlanValue = (page: Page) =>
  page.locator("main p", { hasText: /^Rate plan$/ }).locator("xpath=following-sibling::p[1]");

test("prices a custom-rate manual stay from its recorded nights", async ({ page }) => {
  await mockBooking(page, manualBooking({ ratePlanId: null, pricingOfferId: null }));
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);

  const main = page.locator("main");
  await expect(main.getByText("1 room × 2 nights × €100", { exact: true })).toBeVisible();
  await expect(main.getByText(/line-item math/)).toHaveCount(0);
  await expect(ratePlanValue(page)).toHaveText("Custom rate");
});

test("names the published offer a manual stay was booked on", async ({ page }) => {
  await mockBooking(page, manualBooking({ ratePlanId: null, pricingOfferId: "offer-nr" }), [
    {
      ratePlanId: "offer-nr",
      pricingContractVersion: "pricing.v2",
      code: "offer-nr",
      name: "Non-refundable",
      rateType: "non_refundable",
      mealPlan: "room_only",
      baseRate: euros("100.00"),
      active: true,
    },
  ]);
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);

  await expect(ratePlanValue(page)).toHaveText("Non-refundable");
  await expect(page.locator("main").getByText("1 room × 2 nights × €100")).toBeVisible();
});

test("shows no balance due on a cancelled booking in the reservations list", async ({ page }) => {
  await mockBooking(page, manualBooking({ ratePlanId: null, pricingOfferId: null }, "canceled"));
  await page.goto("/bookings");

  const row = page.locator("main tr", { hasText: "VAY-ADA" });
  await expect(row).toContainText("Cancelled");
  await expect(row).toContainText("—");
  await expect(row).not.toContainText("Due");
});

const flexibleTerms = {
  type: "free_until_days_before_arrival",
  freeCancellationDeadlineDays: 7,
  afterDeadlinePenalty: "full_booking_amount",
  noShowPenalty: "full_booking_amount",
};

test("shows the cancellation terms a manual stay was booked under", async ({ page }) => {
  await mockBooking(
    page,
    manualBooking({
      ratePlanId: null,
      pricingOfferId: "offer-flex",
      bookedCancellation: { kind: "flexible", terms: flexibleTerms },
    }),
    [
      {
        ratePlanId: "offer-flex",
        pricingContractVersion: "pricing.v2",
        code: "offer-flex",
        name: "Flexible",
        rateType: "flexible",
        mealPlan: "room_only",
        baseRate: euros("100.00"),
        active: true,
      },
    ],
  );
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);

  const main = page.locator("main");
  await expect(main.getByText("Cancellation policy · Flexible", { exact: true })).toBeVisible();
  await expect(main.getByText("Free cancellation", { exact: true })).toBeVisible();
  await expect(main.getByText(/7 days before check-in/)).toBeVisible();
  await expect(main.getByText("Full stay", { exact: true })).toBeVisible();
  await expect(main.getByText("Cancelling here records no cancellation charge.")).toBeVisible();
  await expect(main.getByText("Non-refundable")).toHaveCount(0);
});

// VAY-2392: free until 7 days before the 16th, to the end of the 9th on the hotel's calendar (Vienna).
// 23:30 UTC on the 9th is already the 10th there: booked late, though UTC and this browser (Los Angeles)
// still say the 9th. Noon on the 9th is the last free day itself: in time.
test.describe("a browser in another time zone", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  for (const [bookedAt, late, width] of [
    ["2026-11-09T23:30:00.000Z", true, 1440],
    ["2026-11-09T23:30:00.000Z", true, 390],
    ["2026-11-09T12:00:00.000Z", false, 1440],
  ] as const)
    test(`says whether a stay was booked after its free cancellation ended (${late ? "late" : "in time"}, ${width})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
      // Today is after the booking, as it always is: the 12th.
      await page.clock.setFixedTime(new Date("2026-11-12T10:00:00.000Z"));
      await mockBooking(
        page,
        {
          ...manualBooking({
            ratePlanId: null,
            pricingOfferId: "offer-flex",
            bookedCancellation: { kind: "flexible", terms: flexibleTerms },
          }),
          bookedAt,
        },
        [
          {
            ratePlanId: "offer-flex",
            pricingContractVersion: "pricing.v2",
            code: "offer-flex",
            name: "Flexible",
            rateType: "flexible",
            mealPlan: "room_only",
            baseRate: euros("100.00"),
            active: true,
          },
        ],
      );
      await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);
      const main = page.locator("main");
      await expect(main.getByText("Cancellation policy · Flexible", { exact: true })).toBeVisible();
      await main
        .getByText("Cancelling here records no cancellation charge.")
        .scrollIntoViewIfNeeded();
      await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
      await page.screenshot({
        path: testInfo.outputPath(`booked-${late ? "late" : "in-time"}-${width}.png`),
      });
      await expect(
        main.getByText(
          "Booked on November 10, 2026, after free cancellation had ended: this booking couldn't be cancelled for free from the start.",
        ),
      ).toHaveCount(late ? 1 : 0);
    });
});

test("states that a custom rate has no recorded cancellation terms", async ({ page }) => {
  await mockBooking(page, manualBooking({ ratePlanId: null, pricingOfferId: null }));
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);

  const main = page.locator("main");
  await expect(main.getByText("Cancellation policy · Custom rate", { exact: true })).toBeVisible();
  await expect(main.getByText("No cancellation terms are recorded for this rate.")).toBeVisible();
  await expect(main.getByText("Cancelling here records no cancellation charge.")).toBeVisible();
  await expect(main.getByText(/Non-refundable|full charge/)).toHaveCount(0);
});

test("lists the refund steps of partial-refund terms instead of a free window", async ({
  page,
}) => {
  const partialRefund = {
    ...flexibleTerms,
    flexibleCancellationType: "partial_refund",
    partialRefundTiers: [
      { minDaysBeforeCheckIn: 30, refundPercent: 50 },
      { minDaysBeforeCheckIn: 7, refundPercent: 20 },
    ],
  };
  await mockBooking(
    page,
    manualBooking({
      ratePlanId: null,
      // An offer no longer in the publication: its booked terms still show.
      pricingOfferId: "offer-retired",
      bookedCancellation: { kind: "flexible", terms: partialRefund },
    }),
  );
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);

  const main = page.locator("main");
  await expect(main.getByText("50% refund", { exact: true }).first()).toBeVisible();
  await expect(main.getByText(/30 days before check-in/)).toBeVisible();
  await expect(main.getByText("20% refund", { exact: true }).first()).toBeVisible();
  await expect(main.getByText(/Within 7 days of check-in/)).toBeVisible();
  await expect(main.getByText("Free cancellation", { exact: true })).toHaveCount(0);
  await expect(main.getByText("Cancellation policy", { exact: true })).toBeVisible();
});

// VAY-2391: each extra once, with the day or days it happens on (in PMS's own date style); a
// per-night extra is one line per night in the read model.
for (const width of [1440, 390]) {
  test(`shows each extra once with when it happens at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const addOn = (selectionId: string, addonId: string, name: string, serviceDates: string[]) => ({
      selectionId,
      addonId,
      name,
      quantity: 1,
      serviceDates,
    });
    await mockBooking(page, {
      ...manualBooking({ ratePlanId: null, pricingOfferId: null }),
      addOns: [
        addOn("s1", "transfer", "Airport transfer", ["2026-11-16"]),
        addOn("s2", "breakfast", "Garden breakfast", ["2026-11-16"]),
        addOn("s3", "breakfast", "Garden breakfast", ["2026-11-17"]),
        addOn("s4", "bottle", "Welcome bottle", []),
      ],
    });
    await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);
    const main = page.locator("main");
    await expect(main.getByText("Garden breakfast", { exact: true })).toHaveCount(1);
    await expect(main.getByText("Airport transfer", { exact: true }).locator("..")).toContainText(
      "Mon, Nov 16",
    );
    await expect(main.getByText("Garden breakfast", { exact: true }).locator("..")).toContainText(
      "Nov 16 – Nov 17",
    );
    await expect(main.getByText("Welcome bottle", { exact: true })).toBeVisible();
    await main.getByText("Airport transfer", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`pms-extras-dates-${width}.png`) });
  });
}

// VAY-2545 (decision 272, 4A): a booking from a Concierge offer says so under its source, and its
// perk is a line of the price, given free.
test("marks a booking from a Concierge offer and lists its perk as included", async ({
  page,
}, testInfo) => {
  await mockBooking(page, {
    ...manualBooking({ ratePlanId: null, pricingOfferId: null }),
    source: "direct_booking",
    conciergeOffer: { channel: "instagram", perk: "Free airport pickup" },
  });
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);

  const main = page.locator("main");
  await expect(main.getByText("Concierge offer · Instagram", { exact: true })).toBeVisible();
  // The perk's row: its name, "Concierge offer perk" under it, and "Included".
  const perk = main.getByText("Concierge offer perk", { exact: true }).locator("../..");
  await expect(perk).toHaveText("Free airport pickupConcierge offer perkIncluded");
  await page.screenshot({
    path: testInfo.outputPath("booking-concierge-perk.png"),
    fullPage: true,
  });
  await main.getByText("Concierge offer · Instagram", { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("booking-concierge-source.png") });

  // Without a perk: the mark, no perk line.
  await mockBooking(page, {
    ...manualBooking({ ratePlanId: null, pricingOfferId: null }),
    source: "direct_booking",
    conciergeOffer: { channel: "instagram", perk: null },
  });
  await page.reload();
  await expect(main.getByText("Concierge offer · Instagram", { exact: true })).toBeVisible();
  await expect(main.getByText("Concierge offer perk")).toHaveCount(0);
});
