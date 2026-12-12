import { expect, test, type Page } from "@playwright/test";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
  pmsWebChannelManagerView,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2659 (self-serve part 5): screens 1 (ready check) and 2 (set-up in Channex) of the approved design
// (https://app.paradev.com/page/self-serve-channel-manager-draft-wd0ox1, decision 275). They show only where
// the API says self-serve is available; every other hotel keeps the Channel manager as it was.
const base = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager`;
const readyCheckUrl = `${base}/self-serve`;
const setupUrl = `${base}/self-serve/setup`;
const startUrl = `${base}/self-serve/start`;
const retryUrl = `${base}/self-serve/setup/retry`;
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

const checks = {
  rooms: { ok: true, roomTypes: 4, rooms: 11, withoutRooms: [] },
  prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [] },
  calendar: { ok: true, through: "2027-12-12", problem: null },
  timeZoneAndCurrency: { ok: true, timeZone: "Asia/Makassar", currency: "IDR", problem: null },
};
const ready = { available: true, owner: true, canStart: true, refusal: null, ready: true, checks };

const setup = (overrides: Record<string, unknown> = {}) => ({
  propertyId: PMS_WEB_PROPERTY_ID,
  step: "create_property",
  status: "running",
  failureCode: null,
  attempt: 1,
  stepStartedAt: new Date().toISOString(),
  salesOpenedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  progress: {},
  ...overrides,
});

const connected = {
  ...pmsWebChannelManagerView,
  connection: { status: "connected" },
  channels: {
    status: "ok",
    items: [
      {
        ota: "booking_com",
        active: true,
        otaPropertyId: "4417201",
        mappedCount: 3,
        markup: {
          kind: "rules",
          rules: [{ operation: "increase_by_percent", value: "12" }],
          currency: "EUR",
        },
      },
    ],
  },
  sync: {
    prices: { status: "ok", lastSuccessAt: new Date().toISOString(), retryAt: null },
    bookings: { status: "ok", lastCheckedAt: new Date().toISOString(), latest: null },
  },
};

/** Counts every self-serve call the page makes besides the ready check. */
function watchSelfServeCalls(page: Page) {
  const calls: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/\/channel-manager\/self-serve\/.+/.test(path)) calls.push(`${request.method()} ${path}`);
  });
  return calls;
}

async function expectTodaysUnconnectedPage(page: Page) {
  await expect(
    page.getByRole("heading", { name: "Booking.com and Airbnb aren't connected yet" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Contact the vayada team" })).toBeVisible();
  await expect(page.getByText("Sell on Booking.com and Airbnb")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start connecting" })).toHaveCount(0);
}

test.describe("stays dark for every hotel self-serve isn't open to", () => {
  test("keeps today's page for a hotel outside the pilot, connected or not (Tiga, Aether, everyone)", async ({
    page,
  }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await mockPmsWebAuthenticatedSession(page);
    await mockPmsWebTargetRoutes(page); // the ready check answers `available: false`
    const calls = watchSelfServeCalls(page);

    await page.goto("/channel-manager");
    await expectTodaysUnconnectedPage(page);

    await page.route(`${base}`, (route) => route.fulfill({ json: connected }));
    await page.reload();
    await expect(page.getByRole("region", { name: "Where your rooms sell" })).toBeVisible();
    await expect(page.getByText("Property 4417201 · 3 rooms")).toBeVisible();
    await expect(page.getByText("Sell on Booking.com and Airbnb")).toHaveCount(0);
    await expect(page.getByText("Setting up your rooms in Channex")).toHaveCount(0);

    expect(calls).toEqual([]);
    await assertHealthy();
  });

  test("keeps today's page while self-serve is switched off (404)", async ({ page }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo, {
      expectedMissingUrls: [/\/channel-manager\/self-serve$/],
    });
    await mockPmsWebAuthenticatedSession(page);
    await mockPmsWebTargetRoutes(page);
    await page.route(readyCheckUrl, (route) =>
      route.fulfill({ status: 404, json: { code: "self_serve_unavailable" } }),
    );
    const calls = watchSelfServeCalls(page);

    await page.goto("/channel-manager");
    await expectTodaysUnconnectedPage(page);
    expect(calls).toEqual([]);
    await assertHealthy();
  });

  test("keeps today's page when the ready check fails", async ({ page }) => {
    await mockPmsWebAuthenticatedSession(page);
    await mockPmsWebTargetRoutes(page);
    await page.route(readyCheckUrl, (route) =>
      route.fulfill({ status: 500, json: { code: "internal_error" } }),
    );
    const calls = watchSelfServeCalls(page);

    await page.goto("/channel-manager");
    await expectTodaysUnconnectedPage(page);
    expect(calls).toEqual([]);
  });
});

test("shows the owner what to fix first, on a phone", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(readyCheckUrl, (route) =>
    route.fulfill({
      json: {
        ...ready,
        canStart: false,
        ready: false,
        checks: {
          ...checks,
          prices: { ok: false, gaps: [], withoutPrice: ["Garden Suite"], unsupported: [] },
        },
      },
    }),
  );
  await page.route(setupUrl, (route) => route.fulfill({ json: { setup: null } }));

  await page.goto("/channel-manager");

  const screen = page.getByRole("region", { name: "Sell on Booking.com and Airbnb" });
  await expect(screen.getByText("Garden Suite has no published price yet.")).toBeVisible();
  await expect(screen.getByRole("link", { name: "Set prices" })).toHaveAttribute("href", "/rooms");
  await expect(screen.getByText("Asia/Makassar · IDR")).toBeVisible();
  await expect(screen.getByRole("button", { name: "Start connecting" })).toBeDisabled();
  await expect(screen.getByText("Every check has to be green first.")).toBeVisible();
  // Not today's "contact the vayada team" card.
  await expect(page.getByText("Booking.com and Airbnb aren't connected yet")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    PHONE.width,
  );
  await assertHealthy();
});

test("lets the owner start, follows the set-up and retries the step that stopped, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(readyCheckUrl, (route) => route.fulfill({ json: ready }));
  // Before Start there is none. After it, each look moves on (rates being made, then a stop at the
  // send) and then stays at the last one.
  let looks: ReturnType<typeof setup>[] = [];
  let look = 0;
  await page.route(setupUrl, (route) =>
    route.fulfill({
      json: { setup: looks.length ? looks[Math.min(look++, looks.length - 1)] : null },
    }),
  );
  const posts: string[] = [];
  await page.route(startUrl, (route) => {
    posts.push(`${route.request().method()} start`);
    looks = [
      setup({
        step: "create_rates",
        progress: { roomTypes: { done: 4, total: 4 }, rates: { done: 2, total: 4 } },
      }),
      setup({
        step: "send",
        status: "stopped",
        failureCode: "send_failed",
        progress: { rates: { done: 4, total: 4 }, nights: { done: 1112, total: 1460 } },
      }),
    ];
    look = 0;
    return route.fulfill({ status: 202, json: { setup: setup() } });
  });
  await page.route(retryUrl, (route) => {
    posts.push(`${route.request().method()} retry`);
    looks = [setup({ step: "send", attempt: 2 })];
    look = 0;
    return route.fulfill({ status: 202, json: { setup: looks[0] } });
  });

  await page.goto("/channel-manager");
  await page.getByRole("button", { name: "Start connecting" }).click();

  const screen = page.getByRole("region", { name: "Setting up your rooms in Channex" });
  await expect(screen.getByText("2 of 5 · Set up")).toBeVisible();
  await expect(screen.getByText("No channel sells anything yet.")).toBeVisible();
  await expect(screen.getByText("creating…")).toBeVisible();
  // The page looks again every 10 seconds while the set-up runs.
  await expect(screen.getByText("2 of 4 rates, from your published prices")).toBeVisible();
  await expect(screen.getByText("Some nights didn't read back right from Channex.")).toBeVisible();
  await expect(screen.getByText("If it stops again, contact the vayada team.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    PHONE.width,
  );

  await screen.getByRole("button", { name: "Retry" }).click();
  await expect(screen.getByText("getting ready to send…")).toBeVisible();
  await expect(screen.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(posts).toEqual(["POST start", "POST retry"]);
  await assertHealthy();
});

test("shows staff every step read-only, on a laptop", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(DESKTOP);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(readyCheckUrl, (route) =>
    route.fulfill({ json: { ...ready, owner: false, canStart: false } }),
  );
  let setupNow: Record<string, unknown> | null = null;
  await page.route(setupUrl, (route) => route.fulfill({ json: { setup: setupNow } }));
  const calls = watchSelfServeCalls(page);

  await page.goto("/channel-manager");
  await expect(
    page.getByText(
      "Only the account owner can connect channels. You can see each step here once they start.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Ask the owner to connect")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start connecting" })).toHaveCount(0);

  setupNow = setup({
    step: "create_room_types",
    status: "stopped",
    failureCode: "room_types_failed",
  });
  await page.reload();
  const screen = page.getByRole("region", { name: "Setting up your rooms in Channex" });
  await expect(screen.getByRole("navigation", { name: "Steps to connect" })).toContainText(
    "Set up",
  );
  await expect(screen.getByText("Channex couldn't create your room types.")).toBeVisible();
  await expect(screen.getByText("Ask the account owner to press Retry.")).toBeVisible();
  await expect(screen.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(calls.filter((call) => call.startsWith("POST"))).toEqual([]);
  await assertHealthy();
});
