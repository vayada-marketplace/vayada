import { expect, test, type Page } from "@playwright/test";

import { watchPageHealth } from "../support/pageHealth";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
  pmsWebRoomType,
} from "../support/pmsWebMocks";

// VAY-2618: a staff role with the Calendar and Reservations but not Rooms & Rates (nor Room status,
// Channel manager or Settings) opened a Calendar whose room and price reads were refused, so it
// never loaded. Room types and rooms now open with Calendar read, room types without their money,
// and the page asks for nothing else the role can't read.
const calendarOnly = ["pms.dashboard.read", "pms.calendar.read", "pms.reservation.read"];
// The ready-made Front desk role: Rooms & Rates read, and with it the prices.
const frontDesk = [
  ...calendarOnly,
  "pms.dashboard.operations.read",
  "pms.calendar.manage",
  "pms.reservation.update",
  "pms.inbox.read",
  "pms.inbox.reply",
  "pms.room_status.read",
  "pms.rooms_rates.read",
  "pms.guest_contact.read",
];
const api = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}`;
// What the API refuses a Calendar-only member; the Calendar must not ask for any of it.
const outsideTheRole = [
  `${api}/pricing-v2`,
  `${api}/pricing-v2/not-selling`,
  `${api}/channex`,
  `**/api/hotel-setup/properties/${PMS_WEB_PROPERTY_ID}/profile`,
  `${api}/profile`,
];
const priceReads = /\/pricing-v2(\/not-selling)?$/;
const refusedForCalendarOnly = /\/pricing-v2(\/not-selling)?$|\/channex$|\/profile$/;

async function signInAs(page: Page, permissions: string[]) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: { membershipId: "pms-staff-membership", roleKey: "hotel_custom", permissions },
    }),
  );
  // No bookings, so every night is free.
  await page.route(`${api}/reservations*`, (route) =>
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
  /** Every API path the page asks for. */
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) asked.push(url.pathname);
  });
  return asked;
}

/** The bottom of night `index` (0 is 28 October) in room 101's row. */
async function night(page: Page, index: number) {
  const box = await page.locator("tr", { hasText: "#101" }).locator("td[colspan]").boundingBox();
  if (!box) throw new Error("Room 101's row is not on screen");
  return { x: box.x + ((index + 0.5) * box.width) / 21, y: box.y + box.height - 8 };
}

test.describe("PMS calendar without Rooms & Rates", () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-10-28T12:00:00.000Z"));
  });

  test("shows a Calendar-only member the rooms, without prices, and asks for nothing the role can't read", async ({
    page,
  }, testInfo) => {
    const asked = await signInAs(page, calendarOnly);
    for (const url of outsideTheRole)
      await page.route(url, (route) =>
        route.fulfill({ status: 403, json: { code: "missing_permission" } }),
      );
    // What the API now answers this role: the room type without its rate, rate plans or rate rules.
    const {
      baseRate: _baseRate,
      ratePlans: _ratePlans,
      rateRulesSummary: _rateRulesSummary,
      ...roomTypeWithoutMoney
    } = pmsWebRoomType;
    await page.route(`${api}/room-types*`, (route) =>
      route.fulfill({
        json: {
          contractVersion: "pms-operations.v1",
          propertyId: PMS_WEB_PROPERTY_ID,
          items: [roomTypeWithoutMoney],
          sourceFreshness: {},
        },
      }),
    );
    const assertHealthy = watchPageHealth(page, testInfo);

    await page.goto("/calendar");
    await expect(page.locator("tr", { hasText: "#101" })).toBeVisible();
    await expect(page.getByText("Alpine Suite").first()).toBeVisible();
    for (const read of ["room-types", "rooms", "room-blocks", "reservations"])
      expect(asked).toContain(`/api/pms/properties/${PMS_WEB_PROPERTY_ID}/${read}`);

    // No price switch in the menu, and a free night's popover has no prices and no link to them.
    const menu = page.getByRole("button", { name: "Room view options" });
    await menu.click();
    await expect(page.getByRole("button", { name: /Month/ })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Show prices" })).toHaveCount(0);
    await menu.click();
    const point = await night(page, 2);
    await page.mouse.click(point.x, point.y);
    const popover = page.getByRole("dialog", { name: "#101 · Fri, Oct 30" });
    await expect(popover).toBeVisible();
    await expect(popover.getByText("Available")).toBeVisible();
    await expect(popover.getByText("Price per night")).toHaveCount(0);
    await expect(popover.getByText("No prices yet")).toHaveCount(0);
    await expect(popover.getByRole("link", { name: /Edit prices & rules/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("calendar-without-rooms-rates.png") });

    expect(asked.filter((path) => refusedForCalendarOnly.test(path))).toEqual([]);
    await assertHealthy();
  });

  test("still reads the prices for a member who may read Rooms & Rates", async ({
    page,
  }, testInfo) => {
    const asked = await signInAs(page, frontDesk);
    const assertHealthy = watchPageHealth(page, testInfo);

    await page.goto("/calendar");
    await expect(page.locator("tr", { hasText: "#101" })).toBeVisible();
    await expect
      .poll(() => [...new Set(asked.filter((path) => priceReads.test(path)))].sort())
      .toEqual([
        `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2`,
        `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2/not-selling`,
      ]);
    await page.getByRole("button", { name: "Room view options" }).click();
    await expect(page.getByRole("switch", { name: "Show prices" })).toBeVisible();
    await assertHealthy();
  });
});
