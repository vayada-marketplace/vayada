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
  prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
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

/** The app frame clips sideways overflow, so measure the main area itself, not the document. */
async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.getByRole("main").evaluate((main) => main.scrollWidth - main.clientWidth),
  ).toBeLessThanOrEqual(0);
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

  test("keeps today's page for a pilot hotel that is already connected and has no set-up", async ({
    page,
  }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await mockPmsWebAuthenticatedSession(page);
    await mockPmsWebTargetRoutes(page);
    await page.route(`${base}`, (route) => route.fulfill({ json: connected }));
    await page.route(readyCheckUrl, (route) =>
      route.fulfill({
        json: { ...ready, refusal: "channex_connected", ready: false, canStart: false },
      }),
    );
    await page.route(setupUrl, (route) => route.fulfill({ json: { setup: null } }));

    await page.goto("/channel-manager");
    await expect(page.getByRole("region", { name: "Where your rooms sell" })).toBeVisible();
    await expect(page.getByText("Sell on Booking.com and Airbnb")).toHaveCount(0);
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

test("asks to try again, rather than showing today's page, when the set-up can't be read", async ({
  page,
}) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(`${base}`, (route) => route.fulfill({ json: connected }));
  await page.route(readyCheckUrl, (route) =>
    route.fulfill({
      json: { ...ready, refusal: "channex_connected", ready: false, canStart: false },
    }),
  );
  let fails = true;
  await page.route(setupUrl, (route) =>
    fails
      ? route.fulfill({ status: 500, json: { code: "internal_error" } })
      : route.fulfill({ json: { setup: setup({ step: "create_room_types" }) } }),
  );

  await page.goto("/channel-manager");
  await expect(page.getByText("The Channel manager couldn't be loaded. Try again.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Where your rooms sell" })).toHaveCount(0);
  fails = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("region", { name: "Setting up your rooms in Channex" }),
  ).toBeVisible();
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
          prices: {
            ok: false,
            gaps: [],
            withoutPrice: ["Garden Suite"],
            unsupported: [],
            unsupportedRooms: [],
          },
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
  await expectNoSidewaysScroll(page);
  await assertHealthy();
});

// VAY-2670: the pilot's Prices row said "a price for children" while the cause was the adult age.
test("names the fix for each refused price and links to that room's prices, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  const long = "Deluxe Family Suite with Ocean View and Private Plunge Pool";
  await page.route(readyCheckUrl, (route) =>
    route.fulfill({
      json: {
        ...ready,
        canStart: false,
        ready: false,
        checks: {
          ...checks,
          prices: {
            ok: false,
            gaps: [],
            withoutPrice: [],
            unsupported: ["Test Room", long],
            unsupportedRooms: [
              {
                roomTypeId: "rt-test",
                name: "Test Room",
                reasons: ["adult_age_under_18", "priced_children"],
              },
              { roomTypeId: "rt-long", name: long, reasons: ["priced_children"] },
            ],
          },
        },
      },
    }),
  );
  await page.route(setupUrl, (route) => route.fulfill({ json: { setup: null } }));

  await page.goto("/channel-manager");

  const screen = page.getByRole("region", { name: "Sell on Booking.com and Airbnb" });
  await expect(
    screen.getByRole("link", {
      name: "Test Room: set “Children under” to 18 so Channex can sell it.",
    }),
  ).toHaveAttribute("href", "/rooms/rt-test?tab=prices");
  await expect(
    screen.getByRole("link", { name: "Test Room: make child prices 0 so Channex can sell it." }),
  ).toHaveAttribute("href", "/rooms/rt-test?tab=prices");
  await expect(
    screen.getByRole("link", { name: `${long}: make child prices 0 so Channex can sell it.` }),
  ).toHaveAttribute("href", "/rooms/rt-long?tab=prices");
  await expect(
    screen.getByText(
      "This also applies to direct bookings: guests up to 17 then stay free there too.",
    ),
  ).toBeVisible();
  await expect(screen.getByText("a price Channex can't take", { exact: false })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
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

  await page.clock.install();
  await page.goto("/channel-manager");
  await page.getByRole("button", { name: "Start connecting" }).click();

  const screen = page.getByRole("region", { name: "Setting up your rooms in Channex" });
  await expect(screen.getByText("2 of 5 · Set up")).toBeVisible();
  await expect(screen.getByText("No channel sells anything yet.")).toBeVisible();
  await expect(screen.getByText("creating…")).toBeVisible();
  // The page looks again every 10 seconds while the set-up runs.
  await page.clock.fastForward(10_000);
  await expect(screen.getByText("2 of 4 rates, from your published prices")).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(screen.getByText("Some nights didn't read back right from Channex.")).toBeVisible();
  await expect(screen.getByText("sending and checking, 1,112 of 1,460 checked…")).toBeVisible();
  await expect(screen.getByText("If it stops again, contact the vayada team.")).toBeVisible();
  await expectNoSidewaysScroll(page);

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

test("reads in German on a phone, for staff", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  await page.setViewportSize(PHONE);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(readyCheckUrl, (route) =>
    route.fulfill({
      json: {
        ...ready,
        owner: false,
        canStart: false,
        ready: false,
        checks: {
          ...checks,
          calendar: { ok: false, through: null, problem: "auto_open_off" },
        },
      },
    }),
  );
  let setupNow: Record<string, unknown> | null = null;
  await page.route(setupUrl, (route) => route.fulfill({ json: { setup: setupNow } }));

  await page.goto("/channel-manager");
  const check = page.getByRole("region", { name: "Auf Booking.com und Airbnb verkaufen" });
  await expect(
    check.getByText(
      "Nur der Kontoinhaber kann Kanäle verbinden. Sobald es losgeht, sehen Sie hier jeden Schritt.",
    ),
  ).toBeVisible();
  await expect(
    check.getByText(/^Schalten Sie „Zukünftigen Kalender automatisch öffnen“/),
  ).toBeVisible();
  await expect(check.getByRole("link", { name: "Kalendereinstellungen" })).toBeVisible();
  await expect(
    check.getByText("Bitten Sie den Kontoinhaber, die Kanäle zu verbinden"),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  setupNow = setup({
    step: "send",
    status: "stopped",
    failureCode: "send_failed",
    progress: { nights: { done: 1112, total: 1460 } },
  });
  await page.reload();
  const progress = page.getByRole("region", { name: "Ihre Zimmer werden in Channex eingerichtet" });
  await expect(progress.getByText("2 von 5 · Einrichten")).toBeVisible();
  await expect(
    progress.getByText("Einige Nächte kamen nicht richtig aus Channex zurück."),
  ).toBeVisible();
  await expect(
    progress.getByText("Bitten Sie den Kontoinhaber, auf „Erneut versuchen“ zu klicken."),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);
  await assertHealthy();
});
