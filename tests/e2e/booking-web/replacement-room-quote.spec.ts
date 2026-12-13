import { expect, test } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { BOOKING_WEB_ANALYTICS_CONSENT_VERSION as CONSENT } from "@vayada/domain-booking/conversion-funnel";
import {
  continueToPayment,
  fillGuestDetails,
  orderTotal,
  paymentOption,
} from "../support/bookFlow";

const firstKey = `pricing-offer.v2:${"a".repeat(64)}`;
const breakfastId = "22222222-2222-4222-8222-222222222222";
const secondKey = `pricing-offer.v2:${"b".repeat(64)}`;
test("prices explicit mixed rooms and child ages, clears edits, and recovers from expired quotes", async ({
  page,
}, testInfo) => {
  await mockBookingApis(page, {
    supportedQuoteParameters: { adultAgeThreshold: 16, childrenSupported: false },
  });
  await page.route("**/pricing-offers", (route) =>
    route.fulfill({
      json: {
        version: "public-pricing-offers.v1",
        rooms: [
          {
            roomTypeId: "suite",
            name: "Suite",
            offers: [{ publicOfferKey: firstKey, currency: "EUR", mealPlan: "breakfast" }],
          },
          {
            roomTypeId: "twin",
            name: "Twin",
            offers: [{ publicOfferKey: secondKey, currency: "EUR", mealPlan: "room_only" }],
          },
        ],
      },
    }),
  );
  await page.route("**/pricing-addons", (route) =>
    route.fulfill({
      json: {
        version: "public-pricing-addons.v1",
        addons: [
          {
            id: breakfastId,
            name: "Extra breakfast",
            currency: "EUR",
            pricingModel: "per_guest_night",
            maxQuantity: 1,
            maxGuests: 4,
          },
        ],
      },
    }),
  );
  let issuedQuote: any;
  await page.route("**/bookings/quotes/*/guest-disclosure", (route) => {
    expect(route.request().url()).toContain(`/quotes/${issuedQuote.quoteId}/guest-disclosure`);
    return route.fulfill({
      json: {
        version: "public-quote-guest-disclosure.v1",
        quoteId: issuedQuote.quoteId,
        quoteEvidenceId: `sha256:${"a".repeat(64)}`,
        guestPolicyEvidenceId: `sha256:${"b".repeat(64)}`,
        issuedAt: issuedQuote.issuedAt,
        expiresAt: issuedQuote.expiresAt,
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
          checkInUntil: "00:00",
          checkOutFrom: "06:00",
          checkOutTime: "11:00",
        },
      },
    });
  });
  let submitted: any;
  let requests = 0;
  // Generous by default; the test shortens it to watch a price expire.
  let lifetimeMs = 60_000;
  await page.route("**/bookings/quote", (route) => {
    submitted = route.request().postDataJSON();
    requests++;
    const { selection, paymentMethod } = submitted;
    const withExtra = selection.addons.length > 0;
    issuedQuote = {
      version: "public-booking-quote.v1",
      quoteId: `11111111-1111-4111-8111-${String(requests).padStart(12, "0")}`,
      replayed: false,
      checkIn: selection.checkIn,
      checkOut: selection.checkOut,
      currency: "EUR",
      paymentMethod,
      acceptanceMode: "instant",
      issuedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
      totalMinor: withExtra ? "32000" : "31500",
      dueNowMinor: "0",
      dueLaterMinor: withExtra ? "32000" : "31500",
      lines: [
        ...selection.rooms.map((room: any, index: number) => ({
          kind: "room",
          selectionId: room.selectionId,
          amountMinor: index === 0 ? "20000" : "11500",
        })),
        ...(withExtra ? [{ kind: "addon", selectionId: null, amountMinor: "500" }] : []),
      ],
      rooms: selection.rooms.map((room: any) => ({
        selectionId: room.selectionId,
        mealPlan: room.publicOfferKey === firstKey ? "breakfast" : "room_only",
        cancellation: { kind: "non_refundable" },
        payment: { kind: "full", acceptedMethods: ["pay_at_property"] },
      })),
    };
    return route.fulfill({ json: issuedQuote });
  });
  // VAY-2446: a group chose its two rooms on the hotel page (VAY-2320); /book asks the child's
  // age in its room before pricing.
  await page.goto(
    `/en/book?slug=${SEEDED_BOOKING_SLUG}&checkIn=2026-10-01&checkOut=2026-10-03&adults=3&children=1&rooms=2&promoCode=SAVE10&pick=2-1-${firstKey}&pick=1-0-${secondKey}`,
  );
  await expect(page.getByRole("heading", { name: "Who's staying in each room" })).toBeVisible();
  const first = page.getByTestId("room-guests-1");
  await expect(page.getByTestId("room-guests-2")).toContainText("1 Adult");
  const next = page.getByRole("button", { name: "Continue", exact: true });
  await expect(next).toBeDisabled();
  expect(requests).toBe(0);
  await expect(
    first.getByLabel("Child 1: age at check-in").getByRole("option", { name: "15", exact: true }),
  ).toHaveCount(1);
  await first.getByLabel("Child 1: age at check-in").selectOption("0");
  await next.click();
  // VAY-2195: the extras are their own step, priced as they change.
  await expect(page).toHaveURL(/[?&]step=extras/);
  const total = page.getByRole("status", { name: "Your stay total" });
  await expect(total).toContainText("€315");
  const extras = page.getByRole("region", { name: "Optional extras" });
  const toPayment = page.getByRole("button", {
    name: /^Continue (to your details|without extras)$/,
  });
  // Added for every guest it can take; a per-night extra is every night (VAY-2391), so there are
  // no nights to choose.
  await extras.getByRole("button", { name: "Add Extra breakfast" }).click();
  await expect(extras.getByText("4/4", { exact: true })).toBeVisible();
  await expect(extras).toContainText("Every day of your stay2 nights");
  await expect(extras.getByRole("button", { name: /^Extra breakfast on / })).toHaveCount(0);
  for (let i = 0; i < 3; i++)
    await extras.getByRole("button", { name: "Fewer for Extra breakfast" }).click();
  await expect(extras.getByText("1/4", { exact: true })).toBeVisible();
  await expect(extras.getByRole("button", { name: "Fewer for Extra breakfast" })).toBeDisabled();
  await expect(toPayment).toBeEnabled();
  await expect(total).toContainText("€320");
  await expect(page.getByRole("complementary", { name: "Your stay" })).toContainText(
    "Extra breakfast",
  );
  await toPayment.click();
  await fillGuestDetails(page);
  await page.getByRole("button", { name: "Continue to review" }).click();
  await expect(paymentOption(page, "pay_at_property")).toHaveAttribute("aria-checked", "true");
  await expect(orderTotal(page)).toHaveText("€320");
  // VAY-2347: "Before you book" shows the policy, the rules behind their row, and one tick.
  const acknowledgement = page.getByLabel(/I agree to the cancellation policy/);
  await expect(page.getByRole("table", { name: /[Cc]ancellation/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "Guest rules" }).click();
  await expect(page.getByRole("region", { name: "Guest rules", exact: true })).toContainText(
    "midnight at the end of your arrival day",
  );
  await expect(page.getByRole("region", { name: "Guest rules", exact: true })).toContainText(
    "Guests from 12 count as adults.",
  );
  await acknowledgement.check();
  await expect(acknowledgement).toBeChecked();
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeEnabled();
  expect(submitted.selection.rooms.map((room: any) => [room.publicOfferKey, room.guests])).toEqual([
    [firstKey, { adults: 2, childAgesAtCheckIn: [0] }],
    [secondKey, { adults: 1, childAgesAtCheckIn: [] }],
  ]);
  expect(submitted.selection.promoCode).toBe("SAVE10");
  expect(submitted.selection.version).toBe("public-pricing-selection.v2");
  expect(submitted.selection.addons).toEqual([
    {
      version: "addon-selection.v2",
      id: breakfastId,
      quantity: 1,
      people: [{ selectionId: submitted.selection.rooms[0].selectionId, kind: "adult", index: 0 }],
      // The server dates every night.
      dates: null,
    },
  ]);
  expect(new Set(submitted.selection.rooms.map((room: any) => room.selectionId)).size).toBe(2);
  // Back to the rooms: a changed child retires the extras and the price, and its terms.
  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page).not.toHaveURL(/[?&]step=/);
  lifetimeMs = 2500;
  await first.getByLabel("Child 1: age at check-in").selectOption("7");
  await next.click();
  await expect(extras.getByRole("button", { name: "Add Extra breakfast" })).toBeVisible();
  await toPayment.click();
  // The details step keeps what the guest typed.
  await expect(page.getByLabel("First name")).toHaveValue("Ada");
  await page.getByRole("button", { name: "Continue to review" }).click();
  await expect(orderTotal(page)).toHaveText("€315");
  await expect(acknowledgement).not.toBeChecked();
  expect(submitted.selection.addons).toEqual([]);
  await expect(page.getByText(/This price has expired/)).toBeVisible({ timeout: 6000 });
  await expect(orderTotal(page)).toBeVisible();
  await expect(acknowledgement).toBeDisabled();
  lifetimeMs = 60_000;
  await page.getByRole("button", { name: "Get an updated price" }).click();
  await expect(orderTotal(page)).toHaveText("€315");
  await expect(acknowledgement).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("room-quote-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: testInfo.outputPath("room-quote-mobile.png"), fullPage: true });
});

test("retries unavailable catalogue without inventing a room option", async ({
  page,
}, testInfo) => {
  await mockBookingApis(page);
  // Analytics choice already made, so the privacy panel doesn't cover the retry button.
  await page.addInitScript(
    ({ slug, version }) =>
      localStorage.setItem(
        `vayada_booking_analytics:${slug}`,
        JSON.stringify({ version, analytics: false }),
      ),
    { slug: SEEDED_BOOKING_SLUG, version: CONSENT },
  );
  await page.route("**/pricing-addons", (route) =>
    route.fulfill({
      json: { version: "public-pricing-addons.v1", addons: [] },
    }),
  );
  let unavailable = true;
  await page.route("**/pricing-offers", (route) =>
    unavailable
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { version: "public-pricing-offers.v1", rooms: [] } }),
  );
  await page.goto(
    `/en/book?slug=${SEEDED_BOOKING_SLUG}&checkIn=2026-10-01&checkOut=2026-10-03&adults=2&offer=${firstKey}`,
  );
  // VAY-2164: the steps' red box, with Try again.
  const failed = page.getByRole("alert").filter({ hasText: "We couldn't load the rooms" });
  await expect(failed).toHaveClass(/bg-red-50/);
  unavailable = false;
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Room options are currently unavailable.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toHaveCount(0);
});

test("shows checkout in the guest's currency with cents, and the charged amount once at the end (VAY-2588)", async ({
  page,
}, testInfo) => {
  await mockBookingApis(page, {
    headerSettings: {
      showContactButton: true,
      showReferAGuestButton: false,
      showLanguageSelector: true,
      showCurrencySelector: true,
    },
  });
  await page.route("**/pricing-offers", (route) =>
    route.fulfill({
      json: {
        version: "public-pricing-offers.v1",
        rooms: [
          {
            roomTypeId: "suite",
            name: "Suite",
            offers: [{ publicOfferKey: firstKey, currency: "EUR", mealPlan: "breakfast" }],
          },
        ],
      },
    }),
  );
  await page.route("**/pricing-addons", (route) =>
    route.fulfill({ json: { version: "public-pricing-addons.v1", addons: [] } }),
  );
  await page.route("**/bookings/quote", (route) => {
    const { selection, paymentMethod } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        version: "public-booking-quote.v1",
        quoteId: "11111111-1111-4111-8111-000000000009",
        replayed: false,
        checkIn: selection.checkIn,
        checkOut: selection.checkOut,
        currency: "EUR",
        paymentMethod,
        acceptanceMode: "instant",
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        totalMinor: "31500",
        dueNowMinor: "0",
        dueLaterMinor: "31500",
        lines: [
          { kind: "room", selectionId: selection.rooms[0].selectionId, amountMinor: "31500" },
        ],
        rooms: selection.rooms.map((room: any) => ({
          selectionId: room.selectionId,
          mealPlan: "breakfast",
          cancellation: { kind: "non_refundable" },
          payment: { kind: "full", acceptedMethods: ["pay_at_property"] },
        })),
      },
    });
  });

  await page.goto("/en");
  const nav = page.locator("nav");
  await nav.getByRole("button", { name: "EUR", exact: true }).click();
  await nav.getByRole("button", { name: "$ US Dollar" }).click();
  await expect(nav.getByRole("button", { name: "USD", exact: true })).toBeVisible();

  await page.goto(
    `/en/book?slug=${SEEDED_BOOKING_SLUG}&checkIn=2026-10-01&checkOut=2026-10-03&adults=2&offer=${firstKey}`,
  );
  await continueToPayment(page, { method: "pay_at_property" });

  // €315 at 1.1 is US$346.50: the guest's currency, exact, with its cents.
  const summary = page.getByRole("complementary", { name: "Your stay" });
  await expect(orderTotal(page)).toHaveText("US$346.50");
  await expect(summary).toContainText(/2 nights\s*US\$346\.50/);
  await expect(summary).toContainText("Taxes & feesIncluded");
  await expect(summary).toContainText(/At the hotel\s*US\$346\.50/);
  // At the board's height the whole summary shows (a shorter window scrolls its details).
  await page.setViewportSize({ width: 1280, height: 1100 });
  await summary.screenshot({ path: testInfo.outputPath("checkout-usd-summary-1280.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  // The charged currency once, at the end of the summary; the sentences name no amount.
  await expect(page.getByTestId("charged-currency")).toHaveText(
    "The hotel charges in Euro: €315. The US$346.50 shown uses today’s exchange rate.",
  );
  await expect(page.getByText("You pay at the hotel when you arrive.")).toBeVisible();
  // The summary names the charged €315 once, in its last line.
  expect((await summary.innerText()).split("€315").length - 1).toBe(1);
  // The cancellation fees are what the hotel charges: in its currency (Flamur, 2026-11-23).
  const policy = page.getByRole("table", { name: "Cancellation policy" });
  await expect(policy).toContainText("Full amount (€315)");
  await expect(policy).not.toContainText("US$");
  expect(await page.locator("body").innerText()).not.toContain("≈");
  await expect(page.getByTestId("approximate-amounts-note")).toHaveCount(0);
  const credit = page.getByRole("link", { name: "Rates By Exchange Rate API" });
  await expect(credit).toHaveAttribute("href", "https://www.exchangerate-api.com");
  await page.screenshot({ path: testInfo.outputPath("checkout-usd-1280.png"), fullPage: true });
  // Phones: the line is in the bottom bar before paying, without opening Details.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("charged-currency")).toBeInViewport();
  await expect(credit).toHaveAttribute("href", "https://www.exchangerate-api.com");
  await page.screenshot({ path: testInfo.outputPath("checkout-usd-390.png") });
  await page.setViewportSize({ width: 390, height: 667 });
  await page.screenshot({ path: testInfo.outputPath("checkout-usd-390x667.png") });
  await page.setViewportSize({ width: 1280, height: 720 });

  // In the hotel's own currency there's nothing to convert: no info line, no credit.
  await nav.getByRole("button", { name: "USD", exact: true }).click();
  await nav.getByRole("button", { name: "€ Euro" }).click();
  await expect(orderTotal(page)).toHaveText("€315");
  await expect(page.getByTestId("charged-currency")).toHaveCount(0);
  await expect(credit).toHaveCount(0);
});
