import { expect, test, type Page, type Route } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { fillGuestDetails, mockAnyPrice } from "../support/bookFlow";

// VAY-2677: switching the language dropped the address's query. A guest on their confirmation got
// "page not found", and everywhere else the stay was lost.
const hotelApi = `**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}`;
const token = "c".repeat(43);

async function switchToGerman(page: Page) {
  await page.locator("nav button:visible").filter({ hasText: /EN/ }).click();
  await page.locator("nav button:visible").filter({ hasText: "Deutsch" }).click();
}
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

for (const width of [1440, 390]) {
  test(`keeps the booking on its confirmation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockBookingApis(page);
    const asked: unknown[] = [];
    const answer = (route: Route) => {
      asked.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          id: "booking-2677",
          bookingReference: "VAY-2677",
          status: "confirmed",
          paymentStatus: "unpaid",
          paymentMethod: "pay_at_property",
          hotelName: "Hotel Alpenrose",
          roomName: "Alpine Suite",
          guestFirstName: "Ada",
          guestLastName: "Lovelace",
          guestEmail: "ada@example.test",
          checkIn: "2027-01-12",
          checkOut: "2027-01-14",
          nights: 2,
          adults: 2,
          children: 0,
          numberOfRooms: 1,
          currency: "EUR",
          totalAmount: 200,
          createdAt: "2026-12-01T10:00:00.000Z",
        },
      });
    };
    await page.route(`${hotelApi}/bookings/confirmation`, answer);
    await page.goto(`/confirmation?booking=VAY-2677&token=${token}`);
    await expect(page.getByRole("heading", { name: "You're all set, Ada." })).toBeVisible();
    await switchToGerman(page);
    await expect(page).toHaveURL(/\/de\/confirmation\?/);
    expect(query(page)).toEqual({ booking: "VAY-2677", token });
    await expect(page.getByText("VAY-2677").first()).toBeVisible();
    await expect(page.getByText("Diese Seite gibt es nicht")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Ada");
    // The new address opens the booking by itself too, as in another tab.
    const other = await page.context().newPage();
    await mockBookingApis(other);
    await other.route(`${hotelApi}/bookings/confirmation`, answer);
    const before = asked.length;
    await other.goto(page.url());
    await expect(other.getByRole("heading", { level: 1 })).toContainText("Ada");
    expect(asked.length).toBe(before + 1);
    expect(asked.at(-1)).toMatchObject({ bookingReference: "VAY-2677" });
  });

  test(`keeps the stay on the hotel page at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockBookingApis(page);
    await page.goto("/?checkIn=2027-01-12&checkOut=2027-01-14&adults=3");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await switchToGerman(page);
    await expect(page).toHaveURL(/\/de\?/);
    expect(query(page)).toMatchObject({
      checkIn: "2027-01-12",
      checkOut: "2027-01-14",
      adults: "3",
    });
  });
}

// On phones the checkout has no language menu (VAY-2495).
test("keeps the checkout's step and details, without a card check's return", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBookingApis(page);
  await mockAnyPrice(page);
  const offer = `pricing-offer.v2:${"a".repeat(64)}`;
  await page.goto(
    `/book?checkIn=2026-12-01&checkOut=2026-12-03&adults=2&offer=${offer}&payment_intent=pi_2677&payment_intent_client_secret=pi_2677_secret_x&redirect_status=failed`,
  );
  await expect(page).toHaveURL(/[?&]step=details/);
  await fillGuestDetails(page);
  await switchToGerman(page);
  await expect(page).toHaveURL(/\/de\/book\?/);
  await expect(page.getByLabel("Vorname")).toHaveValue("Ada");
  expect(query(page)).toEqual({
    checkIn: "2026-12-01",
    checkOut: "2026-12-03",
    adults: "2",
    offer,
    step: "details",
  });
});

// Another language starts the page afresh: with an attempt open the guest could book twice.
test("locks the language while a booking's outcome isn't known", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBookingApis(page);
  await mockAnyPrice(page);
  await page.route("**/bookings/quotes/*/accept", (route) =>
    route.fulfill({ status: 500, json: {} }),
  );
  await page.goto(
    `/book?checkIn=2026-12-01&checkOut=2026-12-03&adults=2&offer=pricing-offer.v2:${"a".repeat(64)}`,
  );
  await expect(page).toHaveURL(/[?&]step=details/);
  await fillGuestDetails(page);
  await page.getByRole("button", { name: "Continue to review" }).click();
  const language = page.locator("nav button:visible").filter({ hasText: /EN/ });
  await expect(language).toBeEnabled();
  await page.locator("input[data-consent]").check();
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByText("We couldn't confirm your booking")).toBeVisible();
  await expect(language).toBeDisabled();
});
