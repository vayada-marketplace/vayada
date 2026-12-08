import { expect, test, type Page, type Request } from "@playwright/test";
import { BOOKING_WEB_ANALYTICS_CONSENT_VERSION as CONSENT } from "@vayada/domain-booking/conversion-funnel";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { fillGuestDetails, mockAnyPrice } from "../support/bookFlow";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2545 (decision 272): "Book this offer" opens the checkout with the offer's room, dates and
// party, the children's ages too, and the offer's perk as a line of the price list ("Included",
// 1A) that the held price keeps (2A). The booking carries the offer link's secret; its confirmation
// names the perk (3A).
const TOKEN = "A".repeat(43);
const FIVE = "55555555-5555-4555-8555-555555555555";
const KEY = `pricing-offer.v2:${"5".repeat(64)}`;
const reference = "VAY-66666666666646668666666666666666";
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const day = (days: number) => new Date(NOW + days * 86_400_000).toISOString().slice(0, 10);
const PERK = "Free airport pickup";

const offer = (perkUntil = NOW + 12 * 3_600_000) => ({
  state: "active",
  guestFirstName: "Anna",
  instagramUsername: "aetherhilltopvillas",
  checkIn: day(12),
  checkOut: day(15),
  adults: 2,
  childAges: [7],
  currency: "EUR",
  rooms: [
    {
      roomTypeId: FIVE,
      publicOfferKey: KEY,
      name: "Villa Five",
      status: "available",
      shownTotalMinor: "10000",
      totalMinor: "10000",
      freeCancellationUntil: day(9),
      roomsLeft: null,
    },
  ],
  priceChanged: false,
  perk: { label: PERK, until: iso(perkUntil), active: perkUntil > NOW },
  expiresAt: iso(NOW + 6 * 86_400_000),
  serverNow: iso(NOW),
  bookingReference: null,
  bookingPending: false,
});

async function mockConciergeCheckout(page: Page, perkUntil?: number) {
  // The analytics question is answered, so nothing covers the steps.
  await page.addInitScript(
    ({ slug, version }) =>
      localStorage.setItem(
        `vayada_booking_analytics:${slug}`,
        JSON.stringify({ version, analytics: false }),
      ),
    { slug: SEEDED_BOOKING_SLUG, version: CONSENT },
  );
  await mockBookingApis(page);
  await page.route(`**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}/checkout-config`, (route) =>
    route.fulfill({
      json: {
        addons: [],
        payAtPropertyEnabled: true,
        bookingPagePaymentMethods: ["pay_at_property"],
      },
    }),
  );
  await page.route("**/pricing-offers", (route) =>
    route.fulfill({
      json: {
        version: "public-pricing-offers.v1",
        rooms: [
          {
            roomTypeId: FIVE,
            name: "Villa Five",
            category: "Villa",
            occupancy: { maxGuests: 3, maxAdults: 2, maxChildren: 1 },
            images: [{ url: "/vayada-logo.png", alt: "Villa Five" }],
            offers: [{ publicOfferKey: KEY, currency: "EUR", mealPlan: "room_only" }],
          },
        ],
      },
    }),
  );
  await page.route("**/pricing-addons", (route) =>
    route.fulfill({ json: { version: "public-pricing-addons.v1", addons: [] } }),
  );
  await page.route(
    `**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}/concierge-offers/**`,
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 204 })
        : route.fulfill({ json: offer(perkUntil), headers: { "cache-control": "no-store" } }),
  );
  await mockAnyPrice(page);
  const accepted: Request[] = [];
  await page.route("**/bookings/quotes/*/accept", (route) => {
    accepted.push(route.request());
    return route.fulfill({
      json: {
        kind: "accepted",
        bookingId: "66666666-6666-4666-8666-666666666666",
        bookingReference: reference,
        acceptanceId: "77777777-7777-4777-8777-777777777777",
        acceptedAt: new Date().toISOString(),
        checkedAt: new Date().toISOString(),
      },
    });
  });
  await page.route(`**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}/bookings/lookup`, (route) =>
    route.fulfill({
      json: {
        id: "66666666-6666-4666-8666-666666666666",
        bookingReference: reference,
        status: "confirmed",
        paymentStatus: "unpaid",
        paymentMethod: "pay_at_property",
        hotelName: "Hotel Alpenrose",
        roomName: "Villa Five",
        guestFirstName: "Ada",
        guestLastName: "Lovelace",
        guestEmail: "ada@example.test",
        checkIn: day(12),
        checkOut: day(15),
        nights: 3,
        adults: 2,
        children: 1,
        numberOfRooms: 1,
        currency: "EUR",
        totalAmount: 100,
        balanceAmount: 100,
        createdAt: new Date().toISOString(),
        confirmationToken: "t".repeat(48),
        confirmationTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        conciergePerk: PERK,
      },
    }),
  );
  await page.route("**/change-request**", (route) => route.fulfill({ status: 404, json: {} }));
  return accepted;
}

for (const width of [1440, 390]) {
  test(`books an offer with its perk, from the offer page to the confirmation, at ${width}px`, async ({
    page,
  }, testInfo) => {
    if (width === 390) await page.setViewportSize({ width: 390, height: 844 });
    const healthy = watchPageHealth(page, testInfo, { expectedMissingUrls: [/\/change-request/] });
    const accepted = await mockConciergeCheckout(page);
    await page.goto(`/offer/${TOKEN}`);
    const book = page.getByRole("link", { name: "Book this offer" }).first();
    await expect(book).toHaveAttribute(
      "href",
      `/book?checkIn=${day(12)}&checkOut=${day(15)}&adults=2&children=1&offer=${encodeURIComponent(KEY)}&childAges=7&concierge=${TOKEN}`,
    );
    await book.click();

    // The child's age came with the offer: straight to Who's staying, with the perk in the price.
    await expect(page).toHaveURL(/[?&]step=details/);
    // The secret leaves the address at once (no referrer, history or Stripe return address).
    expect(page.url()).not.toContain("concierge=");
    const stay = page.getByRole("complementary", { name: "Your stay" });
    await expect(stay.getByTestId("stay-total")).toHaveText("€100");
    if (width === 390) await stay.getByRole("button", { name: "Details", exact: true }).click();
    await expect(stay.getByTestId("stay-perk")).toHaveText(
      `${PERK}From your Instagram offerIncluded`,
    );
    await expect(stay.getByText(/^Price and offer held for you for \d+:\d\d min$/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`checkout-perk-${width}.png`) });
    if (width === 390) await stay.getByRole("button", { name: "Close" }).click();

    await fillGuestDetails(page);
    await stay.getByRole("button", { name: "Continue to review" }).click();
    await expect(page).toHaveURL(/[?&]step=payment/);
    if (width === 1440) await expect(stay.getByTestId("stay-perk")).toBeVisible();
    await page.getByLabel(/I agree to the cancellation policy/).check();
    await stay.getByRole("button", { name: "Confirm booking" }).click();

    // The booking carries the offer link's secret, beside the command, never inside it.
    await expect(page).toHaveURL(new RegExp(`/booking/${reference}$`));
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.headers()["x-vayada-concierge-offer"]).toBe(TOKEN);
    expect(JSON.stringify(accepted[0]!.postDataJSON())).not.toContain(TOKEN);
    // Its own row on the confirmation (3A).
    const perk = page.getByTestId("confirmation-perk");
    await expect(perk).toContainText("Included with your offer");
    await expect(perk).toContainText(PERK);
    await page.screenshot({
      path: testInfo.outputPath(`confirmation-perk-${width}.png`),
      fullPage: true,
    });
    await healthy();
  });
}

test("a price quoted after the perk's deadline books without it, and says so", async ({
  page,
}, testInfo) => {
  await mockConciergeCheckout(page, NOW - 3_600_000);
  await page.goto(
    `/book?checkIn=${day(12)}&checkOut=${day(15)}&adults=2&children=1&offer=${encodeURIComponent(KEY)}&childAges=7&concierge=${TOKEN}`,
  );
  const stay = page.getByRole("complementary", { name: "Your stay" });
  await expect(stay.getByTestId("stay-total")).toHaveText("€100");
  await expect(stay.getByTestId("stay-perk")).toHaveCount(0);
  await expect(stay.getByTestId("stay-perk-ended")).toHaveText(
    new RegExp(`^“${PERK}” ended on .+\\. You can still book at this price\\.$`),
  );
  await expect(stay.getByText(/^Price held for you for \d+:\d\d min$/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("checkout-perk-ended.png") });
});

test("another stay in the same tab is a booking like any other: no perk, no secret", async ({
  page,
}) => {
  const accepted = await mockConciergeCheckout(page);
  await page.goto(
    `/book?checkIn=${day(12)}&checkOut=${day(15)}&adults=2&children=1&offer=${encodeURIComponent(KEY)}&childAges=7&concierge=${TOKEN}`,
  );
  const stay = page.getByRole("complementary", { name: "Your stay" });
  await expect(stay.getByTestId("stay-perk")).toBeVisible();
  // Other dates, in the same tab: the tab still keeps the offer's secret, but this isn't its stay.
  await page.goto(
    `/book?checkIn=${day(20)}&checkOut=${day(22)}&adults=2&offer=${encodeURIComponent(KEY)}`,
  );
  await expect(stay.getByTestId("stay-total")).toHaveText("€100");
  await expect(stay.getByText(/^Price held for you for/)).toBeVisible();
  await expect(stay.getByTestId("stay-perk")).toHaveCount(0);
  await expect(stay.getByTestId("stay-perk-ended")).toHaveCount(0);
  await fillGuestDetails(page);
  await stay.getByRole("button", { name: "Continue to review" }).click();
  await page.getByLabel(/I agree to the cancellation policy/).check();
  await stay.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page).toHaveURL(new RegExp(`/booking/${reference}$`));
  expect(accepted).toHaveLength(1);
  expect(accepted[0]!.headers()).not.toHaveProperty("x-vayada-concierge-offer");
});
