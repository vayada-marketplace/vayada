import { expect, test, type Page } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { fillGuestDetails, orderTotal } from "../support/bookFlow";

const offerKey = `pricing-offer.v2:${"d".repeat(64)}`;

test.use({ viewport: { width: 1440, height: 900 } });

// VAY-2163: the /book guest form must not change under the guest, and must not invite a booking
// the hotel can't take.
test("keeps Confirm booking off after the general online-booking error", async ({
  page,
}, testInfo) => {
  await openQuote(page);
  await page.route("**/bookings/quotes/*/accept", (route) =>
    route.fulfill({ status: 404, json: { statusCode: 404, message: "Not Found" } }),
  );
  await acknowledge(page);
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  await confirm.click();
  // VAY-2164: the steps' red box, saying nothing was reserved or charged.
  const off = page
    .getByRole("alert")
    .filter({ hasText: "Online booking isn't available right now" });
  await expect(off).toContainText("No room was reserved and nothing was charged.");
  await expect(off).toHaveClass(/bg-red-50/);
  await page.screenshot({ path: testInfo.outputPath("book-online-unavailable-1440.png") });
  await expect(confirm).toBeDisabled();
});

// VAY-2164: a price gone at Confirm said so in plain text, with nothing to do but go back.
test("offers a new price when the price is gone at Confirm", async ({ page }, testInfo) => {
  let quotes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/bookings\/quote$/.test(request.url())) quotes++;
  });
  await openQuote(page);
  await page.route("**/bookings/quotes/*/accept", (route) =>
    route.fulfill({ status: 409, json: { statusCode: 409, message: "Quote expired." } }),
  );
  await acknowledge(page);
  await page.getByRole("button", { name: "Confirm booking" }).click();
  const gone = page.getByRole("alert").filter({ hasText: "This price is no longer available" });
  await expect(gone).toContainText("Nothing was booked or charged.");
  await expect(gone).toHaveClass(/bg-amber-50/);
  await expect(page.getByText("Quote expired.")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("book-price-gone-1440.png") });
  const before = quotes;
  await gone.getByRole("button", { name: "Get a new price" }).click();
  await expect.poll(() => quotes).toBe(before + 1);
  await expect(gone).toHaveCount(0);
  // The new price's terms are agreed again before booking.
  await expect(page.getByLabel(/I agree to the cancellation policy/)).not.toBeChecked();
});

test("keeps the hotel's guest rules in the form when the price expires", async ({
  page,
}, testInfo) => {
  // A fake clock, so a slow worker can't run out of price time while the form is filled in.
  await page.clock.install();
  await openDetails(page);
  await fillGuestDetails(page);
  await page.getByLabel("Expected arrival time (optional)").fill("17:30");
  await page.getByLabel("Special requests (optional)").fill("Quiet room, please.");
  await page.screenshot({
    path: testInfo.outputPath("book-price-current-1440.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Continue to review" }).click();
  // VAY-2306: Confirm before ticking marks the box; once the price runs out that mark goes.
  const missing = page
    .getByRole("alert")
    .filter({ hasText: "Please tick the box to confirm your booking." });
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(missing).toBeVisible();
  await acknowledge(page);
  await expect(missing).toHaveCount(0);
  await page.clock.fastForward("05:05");
  await expect(page.getByText(/This price has expired/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeDisabled();
  await expect(missing).toHaveCount(0);
  // VAY-2195: the details are a step of their own; they stay as typed after the price expires.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.screenshot({
    path: testInfo.outputPath("book-price-expired-1440.png"),
    fullPage: true,
  });
  await expect(page.getByText("Phone (optional)")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Phone", exact: true })).toHaveAttribute(
    "required",
    "",
  );
  await expect(page.getByLabel("Expected arrival time (optional)")).toHaveValue("17:30");
  await expect(page.getByLabel("Special requests (optional)")).toHaveValue("Quiet room, please.");
});

test("requires the phone while the guest rules can't be loaded", async ({ page }, testInfo) => {
  await openDetails(page, { rulesStatus: 503 });
  // VAY-2347: step 2 says the rules couldn't be checked and offers to try again.
  await expect(page.getByText(/couldn.t check the hotel.s guest rules/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByText("Phone (optional)")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Phone", exact: true })).toHaveAttribute(
    "required",
    "",
  );
  // VAY-2347: Continue is always pressable; it marks what's missing and focuses the first field.
  const toReview = page.getByRole("button", { name: "Continue to review" });
  const summary = page.getByText(/fields marked in red/);
  await toReview.click();
  await expect(summary).toHaveText("Check the 4 fields marked in red.");
  await expect(page.getByLabel("First name")).toBeFocused();
  await expect(page.getByLabel("First name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Enter your phone number.")).toBeVisible();
  await expect(page).toHaveURL(/[?&]step=details/);
  await page.screenshot({
    path: testInfo.outputPath("book-details-missing-1440.png"),
    fullPage: true,
  });
  await fillGuestDetails(page);
  await expect(summary).toHaveCount(0);
  await toReview.click();
  await expect(
    page.getByText(/couldn.t check the hotel.s guest rules for this price\.$/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeDisabled();
});

async function openQuote(page: Page) {
  await openDetails(page);
  await fillGuestDetails(page);
  await page.getByRole("button", { name: "Continue to review" }).click();
  await expect(orderTotal(page)).toHaveText("€240");
}

async function openDetails(page: Page, { rulesStatus = 200 } = {}) {
  await mockBookingApis(page);
  await page.route("**/pricing-offers", (route) =>
    route.fulfill({
      json: {
        version: "public-pricing-offers.v1",
        rooms: [
          {
            roomTypeId: "double",
            name: "Double",
            offers: [{ publicOfferKey: offerKey, currency: "EUR", mealPlan: "room_only" }],
          },
        ],
      },
    }),
  );
  await page.route("**/pricing-addons", (route) =>
    route.fulfill({ json: { version: "public-pricing-addons.v1", addons: [] } }),
  );
  let quote: { quoteId: string; issuedAt: string; expiresAt: string } | null = null;
  await page.route("**/bookings/quote", (route) => {
    const { selection, paymentMethod } = route.request().postDataJSON();
    const issuedAt = Date.now() - 1000;
    quote = {
      version: "public-booking-quote.v1",
      quoteId: "77777777-7777-4777-8777-777777777777",
      replayed: false,
      checkIn: selection.checkIn,
      checkOut: selection.checkOut,
      currency: "EUR",
      paymentMethod,
      acceptanceMode: "instant",
      issuedAt: new Date(issuedAt).toISOString(),
      expiresAt: new Date(issuedAt + 301_000).toISOString(),
      totalMinor: "24000",
      dueNowMinor: "0",
      dueLaterMinor: "24000",
      lines: selection.rooms.map((room: { selectionId: string }) => ({
        kind: "room",
        selectionId: room.selectionId,
        amountMinor: "24000",
      })),
      rooms: selection.rooms.map((room: { selectionId: string }) => ({
        selectionId: room.selectionId,
        mealPlan: "room_only",
        cancellation: { kind: "non_refundable" },
        payment: { kind: "full", acceptedMethods: ["pay_at_property"] },
      })),
    } as typeof quote;
    return route.fulfill({ json: quote });
  });
  await page.route("**/bookings/quotes/*/guest-disclosure", (route) =>
    rulesStatus !== 200
      ? route.fulfill({ status: rulesStatus, json: {} })
      : route.fulfill({
          json: {
            version: "public-quote-guest-disclosure.v1",
            quoteId: quote!.quoteId,
            quoteEvidenceId: `sha256:${"a".repeat(64)}`,
            guestPolicyEvidenceId: `sha256:${"b".repeat(64)}`,
            issuedAt: quote!.issuedAt,
            expiresAt: quote!.expiresAt,
            checkedAt: new Date().toISOString(),
            propertyTimeZone: "Europe/Berlin",
            choices: {
              defaultGuestLanguage: "en",
              childrenEnabled: true,
              adultAgeThreshold: 12,
              phoneRequired: true,
              arrivalTimeEnabled: true,
              specialRequestsEnabled: true,
              checkInTime: "15:00",
              checkOutTime: "11:00",
            },
          },
        }),
  );

  // A room card's choice (VAY-2446): /book opens on the details.
  await page.goto(
    `/en/book?slug=${SEEDED_BOOKING_SLUG}&checkIn=2026-12-01&checkOut=2026-12-03&adults=2&offer=${offerKey}`,
  );
  await expect(page).toHaveURL(/[?&]step=details/);
  await expect(page.getByRole("heading", { name: "Your details" })).toBeVisible();
}

async function acknowledge(page: Page) {
  await page.getByLabel(/I agree to the cancellation policy/).check();
}
