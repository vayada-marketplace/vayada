import { expect, test, type Page } from "@playwright/test";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2659 (self-serve part 5): screen 3 (connect a channel) of the approved design
// (https://app.paradev.com/page/self-serve-channel-manager-draft-wd0ox1, decision 275), against the API
// contract in docs/channex-self-serve-channels.md (#4546). Shown once the set-up is done and the channel
// routes answer.
const selfServe = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager/self-serve`;
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const AIRBNB = "https://airbnb.e2e.test";

const ready = {
  available: true,
  owner: true,
  canStart: false,
  refusal: null,
  ready: true,
  checks: {
    rooms: { ok: true, roomTypes: 4, rooms: 11, withoutRooms: [] },
    prices: { ok: true, gaps: [], withoutPrice: [], unsupported: [], unsupportedRooms: [] },
    calendar: { ok: true, through: "2027-12-12", problem: null },
    timeZoneAndCurrency: { ok: true, timeZone: "Asia/Makassar", currency: "IDR", problem: null },
  },
};
const done = {
  propertyId: PMS_WEB_PROPERTY_ID,
  step: "ready",
  status: "done",
  failureCode: null,
  attempt: 1,
  stepStartedAt: new Date().toISOString(),
  salesOpenedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  progress: {},
};
const channel = (overrides: Record<string, unknown> = {}) => ({
  ota: "booking_com",
  phase: "not_connected",
  otaPropertyId: null,
  otaPropertyName: null,
  rooms: { onChannel: 0, matched: 0, notSold: 0 },
  markupPercent: "0",
  changesPending: false,
  problem: null,
  selling: false,
  liveSince: null,
  connectedAt: null,
  connectRefusal: null,
  connectFailed: null,
  updatedAt: new Date().toISOString(),
  ...overrides,
});
const airbnb = (overrides: Record<string, unknown> = {}) =>
  channel({ ota: "airbnb", ...overrides });

/** The pilot hotel with its set-up done; `channels()` answers GET …/channels as the test moves on. */
async function openPilot(page: Page, channels: () => ReturnType<typeof channel>[], owner = true) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(selfServe, (route) => route.fulfill({ json: { ...ready, owner } }));
  await page.route(`${selfServe}/setup`, (route) => route.fulfill({ json: { setup: done } }));
  await page.route(`${selfServe}/channels`, (route) =>
    route.fulfill({ json: { owner, channels: channels() } }),
  );
}

/** The app frame clips sideways overflow, so measure the main area itself, not the document. */
async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.getByRole("main").evaluate((main) => main.scrollWidth - main.clientWidth),
  ).toBeLessThanOrEqual(0);
}

test("connects Booking.com by hotel ID after checking it, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  let now = [channel(), airbnb()];
  await openPilot(page, () => now);
  const posts: unknown[] = [];
  await page.route(`${selfServe}/channels/booking_com/check`, (route) => {
    posts.push(["check", route.request().postDataJSON()]);
    return route.fulfill({
      json: {
        hotelId: "7742783",
        hotelName: null,
        roomNames: ["Deluxe Double Room", "Garden Villa"],
        rooms: 3,
        rates: 5,
      },
    });
  });
  await page.route(`${selfServe}/channels/booking_com/connect`, (route) => {
    posts.push(["connect", route.request().postDataJSON()]);
    const connecting = channel({ phase: "connecting", otaPropertyId: "7742783" });
    now = [
      channel({
        phase: "matching",
        otaPropertyId: "7742783",
        otaPropertyName: "Hotel Sunbird Ubud",
        rooms: { onChannel: 3, matched: 0, notSold: 0 },
      }),
      airbnb(),
    ];
    return route.fulfill({ status: 202, json: { channel: connecting } });
  });

  await page.clock.install();
  await page.goto("/channel-manager");
  const screen = page.getByRole("region", { name: "Connect your channels" });
  await expect(screen.getByText("3 of 5 · Connect")).toBeVisible();
  const booking = screen.getByRole("region", { name: "Booking.com" });
  await expect(booking.getByText("Not connected")).toBeVisible();
  await expectNoSidewaysScroll(page);

  await booking.getByLabel("Hotel ID").fill("7742783");
  await booking.getByRole("button", { name: "Check connection" }).click();
  await expect(
    booking.getByText("Found “7742783” on Booking.com. It sells 3 rooms with 5 rates."),
  ).toBeVisible();
  // Booking.com gives no hotel name: its rooms tell the owner whose hotel it is.
  await expect(
    booking.getByText(
      "Its rooms there include: Deluxe Double Room, Garden Villa. Is that your hotel?",
    ),
  ).toBeVisible();
  await booking.getByRole("button", { name: "Connect Booking.com" }).click();
  await expect(booking.getByText("Connecting…")).toBeVisible();

  // The page reads the channels again every 4 seconds while one is connecting.
  await page.clock.fastForward(4_000);
  await expect(booking.getByText("Hotel ID 7742783 · 3 rooms")).toBeVisible();
  await expect(booking.getByText("Connected", { exact: true })).toBeVisible();
  await expect(booking.getByLabel("Hotel ID")).toHaveCount(0);
  expect(posts).toEqual([
    ["check", { hotelId: "7742783" }],
    ["connect", { hotelId: "7742783" }],
  ]);
  await expectNoSidewaysScroll(page);
  await assertHealthy();
});

test("says plainly why Booking.com refused the hotel ID", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await openPilot(page, () => [channel(), airbnb()]);
  await page.route(`${selfServe}/channels/booking_com/check`, (route) =>
    route.fulfill({ status: 409, json: { code: "hotel_id_in_use" } }),
  );

  await page.goto("/channel-manager");
  const booking = page.getByRole("region", { name: "Booking.com" });
  await booking.getByLabel("Hotel ID").fill("7742783");
  await booking.getByRole("button", { name: "Check connection" }).click();
  await expect(booking.getByRole("alert")).toHaveText(
    "This hotel ID is already connected to another hotel. Contact the vayada team.",
  );
  await expect(booking.getByRole("button", { name: "Connect Booking.com" })).toHaveCount(0);
});

test("signs in to Airbnb in a new tab and sees Airbnb connected once it's back", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(DESKTOP);
  let now = [channel(), airbnb()];
  await openPilot(page, () => now);
  await page
    .context()
    .route(`${AIRBNB}/**`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>Airbnb sign-in</p>" }),
    );
  await page.route(`${selfServe}/channels/airbnb/sign-in`, (route) => {
    now = [channel(), airbnb({ phase: "connecting" })];
    return route.fulfill({
      json: {
        url: `${AIRBNB}/oauth?attempt=a1`,
        expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
        attemptId: "a1",
      },
    });
  });

  await page.clock.install();
  await page.goto("/channel-manager");
  const card = page.getByRole("region", { name: "Airbnb" });
  const tab = page.waitForEvent("popup");
  await card.getByRole("button", { name: "Sign in with Airbnb" }).click();
  const airbnbTab = await tab;
  await airbnbTab.waitForURL(`${AIRBNB}/oauth?attempt=a1`);
  // The Airbnb tab can't reach back into the PMS.
  expect(await airbnbTab.evaluate(() => window.opener)).toBeNull();

  await expect(
    card.getByText("Waiting for Airbnb. Finish signing in in the other tab."),
  ).toBeVisible();
  await expect(card.getByRole("link", { name: "Open the Airbnb sign-in" })).toHaveAttribute(
    "href",
    `${AIRBNB}/oauth?attempt=a1`,
  );

  // Airbnb sends the owner back in the other tab; this one sees the channel move on.
  now = [
    channel(),
    airbnb({
      phase: "matching",
      otaPropertyName: "Sunbird Villas",
      rooms: { onChannel: 2, matched: 0, notSold: 0 },
    }),
  ];
  await page.clock.fastForward(4_000);
  await expect(card.getByText("Sunbird Villas · 2 listings")).toBeVisible();
  await expect(card.getByRole("button", { name: "Match rooms" })).toBeVisible();
  await assertHealthy();
});

test("finishes the Airbnb sign-in where Airbnb sends the owner back", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  let now = [channel(), airbnb({ phase: "connecting" })];
  await openPilot(page, () => now);
  const completes: string[] = [];
  await page.route(`${selfServe}/channels/airbnb/sign-in/*/complete`, (route) => {
    completes.push(new URL(route.request().url()).pathname.split("/").slice(-2, -1)[0]);
    // Only a finished sign-in comes back with the token; the channel id beside it is never passed on.
    expect(route.request().postDataJSON()).toEqual({ token: "state" });
    now = [
      channel(),
      airbnb({ phase: "matching", rooms: { onChannel: 2, matched: 0, notSold: 0 } }),
    ];
    return route.fulfill({ status: 202, json: { channel: now[1] } });
  });

  await page.goto("/channel-manager/airbnb-return/a1?success=true&channel_id=x&token=state");
  await page.waitForURL("**/channel-manager");
  await expect(page.getByRole("region", { name: "Airbnb" }).getByText("2 listings")).toBeVisible();
  expect(completes).toEqual(["a1"]);
  await assertHealthy();
});

test("says why the Airbnb sign-in couldn't finish, in German", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  await page.setViewportSize(PHONE);
  await openPilot(page, () => [channel(), airbnb({ phase: "connecting" })]);
  await page.route(`${selfServe}/channels/airbnb/sign-in/*/complete`, (route) =>
    route.fulfill({ status: 409, json: { code: "sign_in_expired" } }),
  );

  await page.goto("/channel-manager/airbnb-return/a1");
  await expect(
    page.getByRole("region", { name: "Airbnb wird verbunden" }).getByRole("alert"),
  ).toHaveText("Der Anmeldelink ist abgelaufen. Melden Sie sich erneut an.");
  await page.getByRole("link", { name: "Zurück zum Channel Manager" }).click();
  await expect(page.getByRole("region", { name: "Verbinden Sie Ihre Kanäle" })).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test("shows staff each channel's step read-only, on a laptop", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(DESKTOP);
  await openPilot(
    page,
    () => [
      channel({ phase: "connecting", problem: "channel_create_failed" }),
      airbnb({ phase: "matching", rooms: { onChannel: 1, matched: 0, notSold: 0 } }),
    ],
    false,
  );
  const posts: string[] = [];
  let reads = 0;
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/self-serve"))
      posts.push(request.url());
    if (request.method() === "GET" && request.url().endsWith("/self-serve/channels")) reads += 1;
  });

  await page.clock.install();
  await page.goto("/channel-manager");
  const screen = page.getByRole("region", { name: "Connect your channels" });
  await expect(screen.getByText("Only the account owner can connect channels.")).toBeVisible();
  await expect(screen.getByText("Channex couldn't create the channel.")).toBeVisible();
  await expect(screen.getByText("Ask the account owner to press Retry.")).toBeVisible();
  await expect(screen.getByText("1 listing")).toBeVisible();
  // Nothing that changes a channel; only the way to look at the matches (screen 4, read-only).
  await expect(screen.getByRole("button")).toHaveText(["See the matches"]);
  await expect(screen.getByRole("textbox")).toHaveCount(0);
  // A stopped step waits for the owner's Retry: the page doesn't keep reading.
  const before = reads;
  await page.clock.fastForward(12_000);
  await expect(screen.getByText("Channex couldn't create the channel.")).toBeVisible();
  expect(reads).toBe(before);
  expect(posts).toEqual([]);
  await assertHealthy();
});

test("keeps screen 2's done while the channel routes aren't live yet (404)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo, {
    expectedMissingUrls: [/\/self-serve\/channels$/],
  });
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(selfServe, (route) => route.fulfill({ json: ready }));
  await page.route(`${selfServe}/setup`, (route) => route.fulfill({ json: { setup: done } }));
  await page.route(`${selfServe}/channels`, (route) =>
    route.fulfill({ status: 404, json: { code: "not_found" } }),
  );

  await page.goto("/channel-manager");
  await expect(page.getByRole("navigation", { name: "Steps to connect" })).toBeVisible();
  await expect(page.getByText("Connect your channels")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Where your rooms sell" })).toHaveCount(0);
  await assertHealthy();
});

test("moves on from a finished set-up to connecting, by itself", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(selfServe, (route) => route.fulfill({ json: ready }));
  let setupNow: Record<string, unknown> = {
    ...done,
    step: "send",
    status: "running",
    progress: { nights: { done: 100, total: 1460 } },
  };
  await page.route(`${selfServe}/setup`, (route) => route.fulfill({ json: { setup: setupNow } }));
  await page.route(`${selfServe}/channels`, (route) =>
    route.fulfill({ json: { owner: true, channels: [channel(), airbnb()] } }),
  );

  await page.clock.install();
  await page.goto("/channel-manager");
  await expect(
    page.getByRole("region", { name: "Setting up your rooms in Channex" }),
  ).toBeVisible();
  setupNow = done;
  await page.clock.fastForward(10_000);
  await expect(page.getByRole("region", { name: "Connect your channels" })).toBeVisible();
  await assertHealthy();
});

test("says when the browser blocked Airbnb's tab, and gives the link", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.addInitScript(() => {
    window.open = () => null;
  });
  let now = [channel(), airbnb()];
  await openPilot(page, () => now);
  await page.route(`${selfServe}/channels/airbnb/sign-in`, (route) => {
    now = [channel(), airbnb({ phase: "connecting" })];
    return route.fulfill({
      json: {
        url: `${AIRBNB}/oauth?attempt=a1`,
        expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
        attemptId: "a1",
      },
    });
  });

  await page.goto("/channel-manager");
  const card = page.getByRole("region", { name: "Airbnb" });
  await card.getByRole("button", { name: "Sign in with Airbnb" }).click();
  await expect(
    card.getByText(
      "Your browser didn't open a new tab. Open the Airbnb sign-in with the link below.",
    ),
  ).toBeVisible();
  await expect(card.getByRole("link", { name: "Open the Airbnb sign-in" })).toHaveAttribute(
    "href",
    `${AIRBNB}/oauth?attempt=a1`,
  );
  await expectNoSidewaysScroll(page);
});

test("finishes the Airbnb sign-in for the hotel that started it, even after switching hotels", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  // The sign-in started on another of the owner's hotels; since then this hotel was chosen.
  await page.addInitScript(() => {
    localStorage.setItem(
      "pms_airbnb_sign_ins",
      JSON.stringify({
        a1: {
          propertyId: "other-hotel",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      }),
    );
  });
  await openPilot(page, () => [channel(), airbnb()]);
  const completes: string[] = [];
  await page.route("**/channels/airbnb/sign-in/*/complete", (route) => {
    completes.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 202, json: { channel: airbnb({ phase: "matching" }) } });
  });

  await page.goto("/channel-manager/airbnb-return/a1");
  await page.waitForURL("**/channel-manager");
  expect(completes).toEqual([
    "/api/pms/properties/other-hotel/channel-manager/self-serve/channels/airbnb/sign-in/a1/complete",
  ]);
});

test("lets the owner try the Airbnb return again when Channex was out of reach", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  let now = [channel(), airbnb({ phase: "connecting" })];
  await openPilot(page, () => now);
  let tries = 0;
  await page.route(`${selfServe}/channels/airbnb/sign-in/*/complete`, (route) => {
    tries += 1;
    if (tries === 1) return route.fulfill({ status: 503, json: { code: "channex_unavailable" } });
    now = [
      channel(),
      airbnb({ phase: "matching", rooms: { onChannel: 2, matched: 0, notSold: 0 } }),
    ];
    return route.fulfill({ status: 202, json: { channel: now[1] } });
  });

  await page.goto("/channel-manager/airbnb-return/a1");
  const returning = page.getByRole("region", { name: "Connecting Airbnb" });
  await expect(returning.getByRole("alert")).toHaveText(
    "Channex couldn't be reached just now, so nothing changed. Try again in a minute.",
  );
  await returning.getByRole("button", { name: "Try again" }).click();
  await page.waitForURL("**/channel-manager");
  await expect(page.getByRole("region", { name: "Airbnb" }).getByText("2 listings")).toBeVisible();
  expect(tries).toBe(2);
});

test("removes the wrong Booking.com hotel after naming it, and starts over, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  const connectedAt = "2026-12-13T10:00:00.000Z";
  let now = [
    channel({
      phase: "matching",
      otaPropertyId: "7742783",
      rooms: { onChannel: 3, matched: 2, notSold: 1 },
      connectedAt,
    }),
    airbnb({ connectRefusal: "airbnb_not_available_yet" }),
  ];
  await openPilot(page, () => now);
  const posts: unknown[] = [];
  await page.route(`${selfServe}/channels/booking_com/remove`, (route) => {
    posts.push(route.request().postDataJSON());
    now = [channel({ updatedAt: new Date(Date.now() + 1_000).toISOString() }), now[1]];
    return route.fulfill({ json: { channel: now[0] } });
  });

  await page.goto("/channel-manager");
  const booking = page.getByRole("region", { name: "Booking.com", exact: true });
  await booking.getByRole("button", { name: "Remove this connection" }).click();
  const question = booking.getByText("Remove Booking.com hotel 7742783?", { exact: false });
  await expect(question).toBeFocused();
  await expect(question).toContainText("Your room matches here are deleted too.");
  await expectNoSidewaysScroll(page);
  expect(posts).toEqual([]);
  // Keep it: nothing is sent, and focus goes back to where the question was opened.
  await booking.getByRole("button", { name: "Keep it" }).click();
  await expect(booking.getByRole("button", { name: "Remove this connection" })).toBeFocused();

  await booking.getByRole("button", { name: "Remove this connection" }).click();
  await booking.getByRole("button", { name: "Remove connection" }).click();
  await expect(
    booking.getByText("The connection is removed. You can connect again."),
  ).toBeFocused();
  await expect(booking.getByLabel("Hotel ID")).toBeVisible();
  expect(posts).toEqual([{ ota: "booking_com", otaPropertyId: "7742783", connectedAt }]);
  await expectNoSidewaysScroll(page);
  await assertHealthy();
});

test("says in German that Airbnb isn't available yet, and why the last Booking.com try failed, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  const now = [
    channel({ connectFailed: "channel_not_ours" }),
    airbnb({ connectRefusal: "airbnb_not_available_yet" }),
  ];
  await openPilot(page, () => now);

  await page.goto("/channel-manager");
  const airbnbCard = page.getByRole("region", { name: "Airbnb", exact: true });
  await expect(airbnbCard.getByText("Airbnb lässt sich noch nicht verbinden.")).toBeVisible();
  await expect(airbnbCard.getByRole("button")).toHaveCount(0);
  const booking = page.getByRole("region", { name: "Booking.com", exact: true });
  await expect(
    booking.getByText("Der letzte Versuch hat nicht geklappt", { exact: false }),
  ).toBeVisible();
  await expect(booking.getByRole("link", { name: "vayada", exact: false })).toBeVisible();
  // Another hotel ID can still be tried.
  await expect(booking.getByLabel("Hotel-ID")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await assertHealthy();
});
