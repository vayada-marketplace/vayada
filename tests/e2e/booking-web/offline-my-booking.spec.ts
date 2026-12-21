import { expect, test, type Page } from "@playwright/test";

import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";

// VAY-2739: while a hotel is suspended its booking page is offline, but guests who already booked
// can still look up and cancel their booking on /my-booking.
const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
const booking = {
  id: "booking-2739",
  bookingReference: "VAY-2739",
  status: "confirmed",
  stayEnded: false,
  paymentStatus: "unpaid",
  paymentMethod: "pay_at_property",
  hotelName: "Hotel Alpenrose",
  roomName: "Alpine Suite",
  checkIn: day(30),
  checkOut: day(32),
  nights: 2,
  adults: 2,
  children: 0,
  numberOfRooms: 1,
  currency: "USD",
  totalAmount: 400,
  guestFirstName: "Ada",
  guestLastName: "Lovelace",
  guestEmail: "ada@example.test",
  createdAt: new Date().toISOString(),
};
const hotel = {
  contact: { email: "stay@alpenrose.test", phone: "+41 44 000 00 00", whatsapp: "" },
  checkInTime: "15:00",
  checkInUntil: null,
  checkOutFrom: null,
  checkOutTime: "11:00",
  timezone: "Europe/Zurich",
  country: "CH",
};
const notFound = (message: string) => ({
  status: 404,
  json: { statusCode: 404, error: "Not Found", message },
});

async function offline(page: Page, lookup: { status?: number; json: unknown }) {
  await mockBookingApis(page);
  await page.route(
    new RegExp(`/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}(?:\\?.*)?$`),
    (route) => route.fulfill(notFound("Booking Web hotel profile not found.")),
  );
  await page.route("**/api/booking-web/agency-pages/**", (route) =>
    route.fulfill(notFound("Agency page not found.")),
  );
  await page.route("**/api/booking-web/hotels/*/bookings/lookup", (route) => route.fulfill(lookup));
}

async function lookUp(page: Page) {
  await page.getByPlaceholder("VAY-XXXXXX").fill("vay-2739");
  await page.locator("input[type=email]").fill("ada@example.test");
  await page.getByRole("button", { name: "Find My Booking" }).click();
}

test("a booked guest finds and cancels a booking; the hotel shows only after it is found", async ({
  page,
}, testInfo) => {
  await offline(page, { json: { ...booking, hotel } });
  await page.route("**/api/booking-web/hotels/*/bookings/*/cancel-preview", (route) =>
    route.fulfill({
      json: {
        amountPaid: 0,
        refundAmount: 0,
        refundPercentage: 0,
        cancellationFeeAmount: 0,
        currency: "USD",
      },
    }),
  );
  let cancels = 0;
  await page.route("**/api/booking-web/hotels/*/bookings/*/cancel", (route) => {
    cancels += 1;
    return route.fulfill({ json: { status: "cancelled" } });
  });

  await page.goto("/my-booking");
  await expect(page.getByRole("heading", { name: "My Booking", level: 1 })).toBeVisible();
  await expect(page.locator("meta[name=robots]")).toHaveAttribute("content", /noindex/);
  await expect(page.getByText("Hotel Alpenrose")).toHaveCount(0);
  await expect(page.locator("main img, body img")).toHaveCount(0);
  await expect(page.getByText("stay@alpenrose.test")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("offline-form.png"), fullPage: true });

  await lookUp(page);
  await expect(page.getByText("Hotel Alpenrose", { exact: true })).toBeVisible();
  await expect(page.getByText(/, 15:00$/)).toBeVisible();
  await expect(page.getByText(/, 11:00$/)).toBeVisible();
  await expect(page.getByText("US$400", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Contact the Hotel" })).toHaveAttribute(
    "href",
    "mailto:stay@alpenrose.test",
  );
  await page.screenshot({ path: testInfo.outputPath("offline-found.png"), fullPage: true });

  await page.getByRole("button", { name: "Cancel Booking" }).click();
  await page.getByRole("button", { name: "Yes, Cancel" }).click();
  await expect(page.getByText("Your booking has been cancelled.")).toBeVisible();
  expect(cancels).toBe(1);
});

test("a wrong reference or email says only that nothing was found", async ({ page }) => {
  await offline(page, notFound("Booking not found."));
  await page.goto("/de/my-booking");
  await page.getByPlaceholder("VAY-XXXXXX").fill("VAY-0000");
  await page.locator("input[type=email]").fill("ada@example.test");
  await page.locator("button[type=submit]").click();
  await expect(page.getByText("Keine Buchung mit", { exact: false })).toBeVisible();
  await expect(page.getByText("Hotel Alpenrose")).toHaveCount(0);
});

// The web app can go live before the API does: a lookup without the hotel's details still works.
test("works with an API that doesn't send the hotel's details yet", async ({ page }) => {
  await offline(page, { json: booking });
  await page.goto("/my-booking");
  await lookUp(page);
  await expect(page.getByText("Booking Found")).toBeVisible();
  await expect(page.getByText("Hotel Alpenrose", { exact: true })).toBeVisible();
  await expect(page.getByText(/undefined|Invalid|, $/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Contact the Hotel" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel Booking" })).toBeVisible();
});

test("the rest of the booking page stays offline", async ({ page }) => {
  await offline(page, { json: booking });
  for (const path of ["/", "/book"]) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "This booking page isn't online right now" }),
    ).toBeVisible();
  }
});
