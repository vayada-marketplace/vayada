import { expect, test } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  PMS_WEB_RESERVATION_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebReservation,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2605 follow-up: a direct booking's number (VAY- and 32 characters) breaks inside the title on
// a phone, so the title, the status and the menu stay on screen.
const reservationPath = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations/${PMS_WEB_RESERVATION_ID}`;
const reference = "VAY-C4AA21AFCC61452EACFE8934EE76702B";

test("breaks a long booking number in the title on a phone (VAY-2605)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(reservationPath, (route) =>
    route.fulfill({ json: { item: { ...pmsWebReservation, bookingReference: reference } } }),
  );
  for (const path of ["notes", "additional-guests"])
    await page.route(`${reservationPath}/${path}`, (route) =>
      route.fulfill({ json: { items: [] } }),
    );
  await page.route(`${reservationPath}/change-request`, (route) => route.fulfill({ json: null }));

  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);
  const title = page.getByRole("heading", { name: `Booking ${reference}` });
  await expect(title).toBeVisible();
  const header = await title.evaluate((element) => ({
    viewport: window.innerWidth,
    rights: [...(element.parentElement?.children ?? [])].map(
      (child) => child.getBoundingClientRect().right,
    ),
  }));
  expect(header.rights.length).toBeGreaterThan(2);
  for (const right of header.rights) expect(right).toBeLessThanOrEqual(header.viewport);
  await assertHealthy();
});
