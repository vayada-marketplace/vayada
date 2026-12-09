import { expect, test } from "@playwright/test";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
} from "../support/pmsWebMocks";

// VAY-2158: the dashboard's "Last 14 days" bars had 0px height whatever the amounts, because each
// day's column was only as tall as its date.
const root = `/api/finance/properties/${PMS_WEB_PROPERTY_ID}/financials`;
const money = (amount: string) => ({ amount, currency: "EUR" });
const metric = (amount: string) => ({
  value: money(amount),
  absoluteChange: money("0.0000"),
  percentChange: null,
});
const envelope = {
  contractVersion: "pms-financials.v1",
  propertyId: PMS_WEB_PROPERTY_ID,
  currency: "EUR",
  timeZone: "Europe/Berlin",
  generatedAt: "2026-09-17T12:00:00.000Z",
  sourceFreshness: {},
  incompleteEvidence: [],
};

test("draws the 14-day bars at their share of the largest amount", async ({ page }) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "pms-owner-membership",
        roleKey: "hotel_owner",
        permissions: ["pms.finance.read"],
      },
    }),
  );
  await page.route(`**/api/hotel-setup/properties/${PMS_WEB_PROPERTY_ID}/public-profile`, (route) =>
    route.fulfill({
      json: {
        propertyId: PMS_WEB_PROPERTY_ID,
        profileRevision: 1,
        publicProfile: {
          locale: "en-GB",
          shortDescription: null,
          longDescription: null,
          media: [],
        },
      },
    }),
  );
  // Day 1 has the largest amount (revenue 400), day 2 half of it, the rest nothing.
  const daily = Array.from({ length: 14 }, (_, index) => ({
    date: `2026-09-${String(index + 1).padStart(2, "0")}`,
    revenue: money(index === 0 ? "400.0000" : index === 1 ? "200.0000" : "0.0000"),
    expenses: money(index === 0 ? "100.0000" : "0.0000"),
  }));
  await page.route(
    (url) => url.pathname === `${root}/dashboard`,
    (route) =>
      route.fulfill({
        json: {
          ...envelope,
          cards: {
            revenueToday: metric("0.0000"),
            revenueMtd: metric("600.0000"),
            expensesMtd: metric("100.0000"),
            profitMtd: metric("500.0000"),
          },
          daily,
          upcoming: [],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === `${root}/expense-categories`,
    (route) => route.fulfill({ json: { ...envelope, item: [] } }),
  );

  await page.goto("/financials");
  const chart = page.getByRole("list", { name: "Fourteen-day revenue and expense chart" });
  await expect(chart.getByRole("listitem")).toHaveCount(14);

  const barHeights = (day: number) =>
    chart
      .getByRole("listitem")
      .nth(day)
      .evaluate((item) =>
        [...item.querySelectorAll(".rounded-t")].map((bar) => bar.getBoundingClientRect().height),
      );
  const [revenue1, expenses1] = await barHeights(0);
  const [revenue2] = await barHeights(1);
  const [revenue3] = await barHeights(2);
  // The largest amount fills most of the chart; half of it is about half as tall.
  expect(revenue1).toBeGreaterThan(100);
  expect(Math.abs(revenue2 / revenue1 - 0.5)).toBeLessThan(0.05);
  expect(Math.abs(expenses1 / revenue1 - 0.25)).toBeLessThan(0.05);
  // A day with nothing still shows a sliver (2%), not a full bar.
  expect(revenue3).toBeGreaterThan(0);
  expect(revenue3).toBeLessThan(10);
});
