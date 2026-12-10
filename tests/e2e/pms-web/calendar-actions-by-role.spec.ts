import { expect, test, type Page } from "@playwright/test";

import { watchPageHealth } from "../support/pageHealth";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
} from "../support/pmsWebMocks";

// VAY-2618: the Calendar shows Block Room only to a role with Calendar edit and New Booking only to
// one with Reservations edit, the keys their routes check; a read-only role saw both and was refused.
const reader = [
  "pms.dashboard.read",
  "pms.calendar.read",
  "pms.reservation.read",
  "pms.room_status.read",
  "pms.rooms_rates.read",
];
const roles = [
  { name: "a read-only role", permissions: reader, block: false, book: false },
  {
    name: "Calendar edit without Reservations edit",
    permissions: [...reader, "pms.calendar.manage"],
    block: true,
    book: false,
  },
  {
    name: "Reservations edit without Calendar edit",
    permissions: [...reader, "pms.reservation.update"],
    block: false,
    book: true,
  },
];

async function signInAs(page: Page, permissions: string[]) {
  await page.clock.setFixedTime(new Date("2026-10-28T12:00:00.000Z"));
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: { membershipId: "pms-staff-membership", roleKey: "hotel_custom", permissions },
    }),
  );
  // No bookings, so every night is free.
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations*`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "pms-operations.v1",
        propertyId: PMS_WEB_PROPERTY_ID,
        items: [],
        pagination: { total: 0, limit: 500, offset: 0 },
        sourceFreshness: {},
      },
    }),
  );
}

/** The bottom of night `index` (0 is 28 October) in room 101's row. */
async function night(page: Page, index: number) {
  const box = await page.locator("tr", { hasText: "#101" }).locator("td[colspan]").boundingBox();
  if (!box) throw new Error("Room 101's row is not on screen");
  return { x: box.x + ((index + 0.5) * box.width) / 21, y: box.y + box.height - 8 };
}

test.describe("PMS calendar actions by role", () => {
  for (const role of roles) {
    test(`${role.name}: Block Room ${role.block ? "shown" : "hidden"}, New Booking ${role.book ? "shown" : "hidden"}`, async ({
      page,
    }, testInfo) => {
      await signInAs(page, role.permissions);
      const assertHealthy = watchPageHealth(page, testInfo);
      await page.goto("/calendar");
      await expect(page.locator("tr", { hasText: "#101" })).toBeVisible();

      const header = page.getByRole("main");
      await expect(header.getByRole("button", { name: "Block Room", exact: true })).toHaveCount(
        role.block ? 1 : 0,
      );
      await expect(header.getByRole("button", { name: "+ New Booking", exact: true })).toHaveCount(
        role.book ? 1 : 0,
      );

      // A free night's popover offers the same actions, and none when the role may do neither.
      const point = await night(page, 2);
      await page.mouse.click(point.x, point.y);
      const popover = page.getByRole("dialog", { name: "#101 · Fri, Oct 30" });
      await expect(popover.getByText("Available")).toBeVisible();
      await expect(popover.getByRole("button", { name: "Block Room" })).toHaveCount(
        role.block ? 1 : 0,
      );
      await expect(popover.getByRole("button", { name: "New Booking" })).toHaveCount(
        role.book ? 1 : 0,
      );
      if (!role.block && !role.book)
        await page.screenshot({ path: testInfo.outputPath("calendar-read-only-popover.png") });
      await assertHealthy();
    });
  }

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    for (const role of roles) {
      test(`${role.name}: Block ${role.block ? "shown" : "hidden"}, + New ${role.book ? "shown" : "hidden"}`, async ({
        page,
      }, testInfo) => {
        await signInAs(page, role.permissions);
        const assertHealthy = watchPageHealth(page, testInfo);
        await page.goto("/calendar");
        await page.locator('[data-day="2026-10-30"]').click();
        await expect(page.getByRole("button", { name: "Block", exact: true })).toHaveCount(
          role.block ? 1 : 0,
        );
        await expect(page.getByRole("button", { name: "+ New", exact: true })).toHaveCount(
          role.book ? 1 : 0,
        );
        await assertHealthy();
      });
    }
  });
});
