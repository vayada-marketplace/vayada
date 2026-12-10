import { expect, test, type Page } from "@playwright/test";

import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";

// VAY-2153: the hotel loading and error screens live in contexts/HotelContext.tsx. When
// Tailwind did not scan contexts/, the spinner lost its dark segment (a plain grey
// ring) and the error detail lost break-all.
async function routeHotel(page: Page, handler: Parameters<Page["route"]>[1]) {
  await mockBookingApis(page);
  await page.route(
    new RegExp(`/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}(?:\\?.*)?$`),
    handler,
  );
}

test("shows a spinning segment while the hotel loads", async ({ page }, testInfo) => {
  // Never answer the hotel request, so the loading screen stays up.
  await routeHotel(page, () => new Promise<void>(() => {}));

  await page.goto("/");
  const spinner = page.locator(".animate-spin");
  await expect(spinner).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("hotel-loading.png") });
  await expect
    .poll(() =>
      spinner.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.borderTopColor !== style.borderBottomColor;
      }),
    )
    .toBe(true);
});

test("shows a calm message and Retry, not the raw error, when the hotel cannot load", async ({
  page,
}, testInfo) => {
  await routeHotel(page, (route) =>
    route.fulfill({ status: 503, json: { detail: "Hotel profile unavailable" } }),
  );

  await page.goto("/");
  const heading = page.getByRole("heading", { name: "Unable to Load Hotel" });
  await expect(heading).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("hotel-error.png") });
  // VAY-2164: the API's own text stays out of the guest's page.
  await expect(page.getByText("Hotel profile unavailable")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

// VAY-2189: a hotel without an online booking page answers 404. Retrying never helps,
// so guests get a calm message instead of "Something went wrong" and a Retry button.
test("says the booking page isn't online when the hotel answers 404", async ({
  page,
}, testInfo) => {
  await routeHotel(page, (route) =>
    route.fulfill({
      status: 404,
      json: {
        statusCode: 404,
        error: "Not Found",
        message: "Booking Web hotel profile not found.",
      },
    }),
  );

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "This booking page isn't online right now" }),
  ).toBeVisible();
  await expect(page.getByText("Please check back later.")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("hotel-not-online.png") });
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
  await expect(page.getByText("Booking Web hotel profile not found.")).toHaveCount(0);
});
