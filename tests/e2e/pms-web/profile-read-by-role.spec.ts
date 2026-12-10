import { expect, test, type Page } from "@playwright/test";

import { watchPageHealth } from "../support/pageHealth";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
  PMS_WEB_RESERVATION_ID,
  pmsWebReservation,
} from "../support/pmsWebMocks";

// VAY-2661: the hotel's profile (its name, time zone and country) needs Hotel setup read or Settings
// read. A role without either was refused it (403) on every dashboard visit, and on Bookings, a
// booking, the Inbox and New Booking too. Those pages now don't ask, and do what they did after the
// refused read: this browser's time zone, no default country.
const frontDeskWithoutSettings = [
  "pms.dashboard.read",
  "pms.dashboard.operations.read",
  "pms.calendar.read",
  "pms.calendar.manage",
  "pms.reservation.read",
  "pms.reservation.update",
  "pms.inbox.read",
  "pms.inbox.reply",
  "pms.room_status.read",
  "pms.rooms_rates.read",
  "pms.guest_contact.read",
];
const profilePath = `/api/hotel-setup/properties/${PMS_WEB_PROPERTY_ID}/profile`;

async function signInAs(page: Page, permissions: string[]) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: { membershipId: "pms-staff-membership", roleKey: "hotel_custom", permissions },
    }),
  );
  // One booking to open, as booking-detail-gating serves it.
  const booking = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations/${PMS_WEB_RESERVATION_ID}`;
  await page.route(booking, (route) => route.fulfill({ json: { item: pmsWebReservation } }));
  for (const list of ["notes", "additional-guests"])
    await page.route(`${booking}/${list}`, (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`${booking}/change-request`, (route) => route.fulfill({ json: null }));
  // What New Booking asks for besides the hotel's country.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/manual-bookings/capabilities`,
    (route) =>
      route.fulfill({
        json: { contractVersion: "pms-manual-booking.v1", canRecordPaidPayment: false },
      }),
  );
  /** The page each profile read was made on. */
  const asked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === profilePath) asked.push(new URL(page.url()).pathname);
  });
  return asked;
}

/** The dashboard, Bookings, a booking, the Inbox, and New Booking on the Calendar. */
async function visitThePages(page: Page) {
  await page.goto("/dashboard");
  await page.waitForLoadState("networkidle");
  await page.goto("/bookings");
  await page.waitForLoadState("networkidle");
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);
  await expect(page.getByRole("heading", { name: "Booking VAY-ADA" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.goto("/inbox");
  await page.waitForLoadState("networkidle");
  await page.goto("/calendar");
  await page.getByRole("button", { name: "+ New Booking", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New booking" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

test.describe("PMS hotel profile reads by role", () => {
  test("a role without Settings read never asks for the hotel's profile", async ({
    page,
  }, testInfo) => {
    const asked = await signInAs(page, frontDeskWithoutSettings);
    // As the API answers this role.
    await page.route(`**${profilePath}`, (route) =>
      route.fulfill({ status: 403, json: { code: "missing_permission" } }),
    );
    const assertHealthy = watchPageHealth(page, testInfo);

    await visitThePages(page);

    expect(asked).toEqual([]);
    await assertHealthy();
  });

  test("a role with Settings read still reads it", async ({ page }) => {
    const asked = await signInAs(page, [...frontDeskWithoutSettings, "pms.settings.read"]);

    await visitThePages(page);

    for (const path of ["/dashboard", "/bookings", `/bookings/${PMS_WEB_RESERVATION_ID}`, "/inbox"])
      expect(asked).toContain(path);
  });
});
