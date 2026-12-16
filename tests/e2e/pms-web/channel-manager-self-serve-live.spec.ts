import { expect, test, type Page } from "@playwright/test";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
  pmsWebChannelManagerView,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2659 (self-serve part 5): screens 5 (check and go live) and 6 (live, with Pause above the page's
// sections) of the approved design (https://app.paradev.com/page/self-serve-channel-manager-draft-wd0ox1,
// decision 275), against docs/channex-self-serve-channels.md (`selling` and `pausing` from #4554).
const selfServe = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager/self-serve`;
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

const ready = {
  available: true,
  owner: true,
  canStart: false,
  refusal: null,
  ready: true,
  checks: {
    rooms: { ok: true, roomTypes: 2, rooms: 5, withoutRooms: [] },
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
let clock = Date.now();
const channel = (overrides: Record<string, unknown> = {}) => ({
  ota: "booking_com",
  phase: "ready_to_go_live",
  otaPropertyId: "7742783",
  otaPropertyName: "Hotel Sunbird Ubud",
  rooms: { onChannel: 3, matched: 2, notSold: 1 },
  markupPercent: "15",
  changesPending: false,
  problem: null,
  selling: false,
  liveSince: null,
  connectedAt: null,
  connectRefusal: null,
  connectFailed: null,
  // Every answer is newer than the last: the page keeps the newest.
  updatedAt: new Date((clock += 1_000)).toISOString(),
  ...overrides,
});
const live = (overrides: Record<string, unknown> = {}) =>
  channel({ phase: "live", selling: true, liveSince: new Date().toISOString(), ...overrides });
const airbnb = (overrides: Record<string, unknown> = {}) =>
  channel({
    ota: "airbnb",
    phase: "not_connected",
    otaPropertyId: null,
    otaPropertyName: null,
    markupPercent: "0",
    rooms: { onChannel: 0, matched: 0, notSold: 0 },
    ...overrides,
  });

const passed = {
  checkId: "check-1",
  status: "done",
  startedAt: new Date().toISOString(),
  finishedAt: new Date().toISOString(),
  bookings: { status: "ok", imported: 12, notPlaced: [] },
  availability: {
    status: "ok",
    nights: { done: 1460, total: 1460 },
    through: "2027-12-11",
    mismatchedNights: 0,
  },
  rooms: { onChannel: 3, matched: 2, notSold: 1 },
  priceExample: {
    roomTypeName: "Deluxe Room",
    date: "2027-03-01",
    currency: "IDR",
    price: "1600000",
    channelPrice: "1840000",
    channelPriceExact: true,
    channelCurrency: "IDR",
    adults: 2,
    markupPercent: "15",
  },
  priceBelowMinimum: null,
  lowestPriceUnchecked: null,
  roomsWithoutPrice: [],
  roomsWithChangedOffer: [],
  canGoLive: true,
  blockers: [],
};

// The hotel's Channel manager as Channex reads it once a channel sells: the sections screen 6 keeps.
const connectedView = {
  ...pmsWebChannelManagerView,
  connection: { status: "connected" },
  channels: { status: "ok", items: [] },
  rooms: [
    {
      targetId: "t1",
      roomTypeId: "room-t1",
      roomTypeName: "Deluxe Room",
      mealPlan: "room_only",
      maxGuests: 2,
      selling: true,
      notSellingReason: null,
    },
  ],
  sync: {
    prices: { status: "ok", lastSuccessAt: new Date().toISOString(), retryAt: null },
    bookings: { status: "never", lastCheckedAt: null, latest: null },
  },
};

// VAY-2712: the saved matches screen 5 reads once a check is done. With `left`, Booking.com keeps selling a rate
// placed on no offer and a room on "Don't sell this room" with its extranet's own values.
const says = { meal: null, mealSure: true, cancellation: null };
const placed = (externalRoomId: string, roomTypeId: string | null, rates: unknown[]) => ({
  externalRoomId,
  decided: true,
  roomTypeId,
  rates,
  outdated: false,
  suggested: false,
  guestWarning: false,
  guestWarningConfirmed: false,
  mealWarning: false,
  mealWarningConfirmed: false,
});
const matching = (left: boolean) => ({
  ota: "booking_com",
  markupPercent: "15",
  channelRooms: left
    ? [
        {
          externalRoomId: "bdc-deluxe",
          name: "Deluxe Double Room",
          maxGuests: 2,
          rates: [
            { externalRateId: "bdc-flex", name: "Standard Rate", says },
            { externalRateId: "bdc-genius", name: "Genius Rate", says },
          ],
        },
        {
          externalRoomId: "bdc-annex",
          name: "Annex Room",
          maxGuests: 2,
          rates: [{ externalRateId: "bdc-annex-flex", name: "Standard Rate", says }],
        },
      ]
    : [],
  vayadaRooms: [],
  matches: left
    ? [
        placed("bdc-deluxe", "room-deluxe", [
          { externalRateId: "bdc-flex", offerId: "offer-flex" },
          { externalRateId: "bdc-genius", offerId: null },
        ]),
        placed("bdc-annex", null, []),
      ]
    : [],
  complete: true,
  roomsReadAt: "2026-12-12T09:00:00.000Z",
});

/** The pilot hotel, its set-up done; `channels()` answers what the channels read now, `view()` the page's
 * own Channel manager view. */
async function openPage(
  page: Page,
  channels: () => unknown[],
  owner = true,
  view: () => unknown = () => connectedView,
) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager`, (route) =>
    route.fulfill({ json: view() }),
  );
  await page.route(selfServe, (route) => route.fulfill({ json: { ...ready, owner } }));
  await page.route(`${selfServe}/setup`, (route) => route.fulfill({ json: { setup: done } }));
  await page.route(`${selfServe}/channels`, (route) =>
    route.fulfill({ json: { owner, channels: channels() } }),
  );
  await page.route(`${selfServe}/channels/*/matching`, (route) =>
    route.fulfill({ json: matching(false) }),
  );
}

/** Every POST and PUT the page sends to self-serve. */
function writes(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/self-serve") && ["POST", "PUT"].includes(request.method()))
      sent.push(`${request.method()} ${new URL(request.url()).pathname.split("/self-serve")[1]}`);
  });
  return sent;
}

/** The app frame clips sideways overflow, so measure the main area itself, not the document. */
async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.getByRole("main").evaluate((main) => main.scrollWidth - main.clientWidth),
  ).toBeLessThanOrEqual(0);
}

test("checks and goes live on Booking.com, then shows it live above the page, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  let booking = channel();
  // Read before going live, the page's own view doesn't know the hotel is connected yet.
  let view: unknown = pmsWebChannelManagerView;
  await openPage(
    page,
    () => [booking, airbnb()],
    true,
    () => view,
  );
  await page.route(`${selfServe}/channels/booking_com/go-live-check`, (route) =>
    route.fulfill({ json: { check: passed } }),
  );
  await page.route(`${selfServe}/channels/booking_com/matching`, (route) =>
    route.fulfill({ json: matching(true) }),
  );
  const bodies: unknown[] = [];
  await page.route(`${selfServe}/channels/booking_com/go-live`, (route) => {
    bodies.push(route.request().postDataJSON());
    booking = channel({ phase: "going_live" });
    return route.fulfill({ status: 202, json: { channel: booking } });
  });

  await page.goto("/channel-manager");
  await page
    .getByRole("region", { name: "Booking.com", exact: true })
    .getByRole("button", { name: "Check and go live" })
    .click();
  const screen = page.getByRole("region", { name: "Booking.com: check before going live" });
  await expect(
    screen.getByRole("heading", { name: "Booking.com: check before going live" }),
  ).toBeFocused();
  await expect(screen.getByText("5 of 5 · Go live")).toBeVisible();
  await expect(screen.getByText("12 upcoming bookings came in.")).toBeVisible();
  await expect(
    screen.getByText("Every night until December 11, 2027 reads back right from Channex."),
  ).toBeVisible();
  await expect(
    screen.getByText("Deluxe Room, March 1, 2027, for 2 guests: your price IDR", { exact: false }),
  ).toBeVisible();
  // What Booking.com keeps selling from its extranet (VAY-2712).
  await expect(screen.getByText("Close these in the Booking.com extranet")).toBeVisible();
  await expect(screen.getByText("Deluxe Double Room: Genius Rate")).toBeVisible();
  await expect(
    screen.getByText("Annex Room: every rate (“Don't sell this room”)", { exact: true }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  const goLive = screen.getByRole("button", { name: "Go live on Booking.com" });
  await expect(goLive).toBeDisabled();
  await screen
    .getByLabel(
      "I understand Booking.com's current prices and open nights for these rooms will be replaced by the ones from this PMS.",
    )
    .check();
  await goLive.click();
  expect(bodies).toEqual([{ checkId: "check-1", confirmReplace: true }]);
  await expect(
    screen.getByText("We're sending your prices and free rooms, then switching Booking.com on.", {
      exact: false,
    }),
  ).toBeVisible();

  // The send finishes: the next read of the channels (every 4 s) finds it selling.
  view = connectedView;
  booking = live();
  const cards = page.getByRole("region", { name: "Booking.com and Airbnb", exact: true });
  await expect(cards).toBeVisible({ timeout: 10_000 });
  const card = cards.getByRole("region", { name: "Booking.com", exact: true });
  await expect(card.getByText("Live", { exact: true })).toBeVisible();
  await expect(card.getByText("Hotel ID 7742783 · 3 rooms · Your price + 15 %")).toBeVisible();
  await expect(card.getByRole("button", { name: "Pause selling" })).toBeVisible();
  // Today's sections stay below, read again for going live; the cards take the place of "Where your
  // rooms sell".
  await expect(page.getByRole("region", { name: "Sync" })).toBeVisible();
  // The page's badge reads the fresh view (Airbnb's own card still says "Not connected").
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Where your rooms sell" })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await assertHealthy();
});

test("keeps the other channel's open screen when one goes live, and shows it live after Back", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  let booking = channel({ phase: "going_live" });
  const airbnbReady = airbnb({
    phase: "ready_to_go_live",
    otaPropertyName: "Sunbird Ubud",
    rooms: { onChannel: 2, matched: 2, notSold: 0 },
  });
  await openPage(page, () => [booking, airbnbReady]);
  await page.route(`${selfServe}/channels/airbnb/go-live-check`, (route) =>
    route.fulfill({ json: { check: { ...passed, checkId: "check-9" } } }),
  );

  await page.goto("/channel-manager");
  await page
    .getByRole("region", { name: "Airbnb", exact: true })
    .getByRole("button", { name: "Check and go live" })
    .click();
  const screen = page.getByRole("region", { name: "Airbnb: check before going live" });
  await expect(screen.getByRole("button", { name: "Go live on Airbnb" })).toBeVisible();
  const confirm = screen.getByRole("checkbox");
  await confirm.check();

  // Booking.com finishes going live while the owner is on Airbnb's check: the screen stays as it is.
  booking = live();
  // The page's next read of the channels finds it selling (a read already on its way may not).
  await page.waitForResponse(
    async (response) =>
      response.url().endsWith("/self-serve/channels") &&
      response.ok() &&
      (await response.text()).includes('"selling":true'),
  );
  await page.waitForTimeout(500);
  await expect(screen).toBeVisible();
  await expect(confirm).toBeChecked();
  await expect(
    page.getByRole("region", { name: "Booking.com and Airbnb", exact: true }),
  ).toHaveCount(0);

  await screen.getByRole("button", { name: "Back to your channels" }).click();
  const cards = page.getByRole("region", { name: "Booking.com and Airbnb", exact: true });
  await expect(cards).toBeVisible();
  await expect(
    cards
      .getByRole("region", { name: "Booking.com", exact: true })
      .getByText("Live", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Sync" })).toBeVisible();
  await assertHealthy();
});

test("pauses a live channel after the owner says so, and it goes live again only through the check", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(DESKTOP);
  let booking = live();
  await openPage(page, () => [
    booking,
    airbnb({
      phase: "matching",
      otaPropertyName: "Sunbird Villas",
      rooms: { onChannel: 4, matched: 2, notSold: 0 },
    }),
  ]);
  const sent = writes(page);
  await page.route(`${selfServe}/channels/booking_com/pause`, (route) => {
    booking = live({ phase: "pausing" });
    return route.fulfill({ status: 202, json: { channel: booking } });
  });

  await page.goto("/channel-manager");
  const card = page.getByRole("region", { name: "Booking.com", exact: true });
  await expect(card.getByText("Live", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Rooms on Booking.com and Airbnb" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Airbnb", exact: true })
      .getByRole("button", { name: "Match rooms" }),
  ).toBeVisible();

  await card.getByRole("button", { name: "Pause selling" }).click();
  await expect(card.getByText("Pause selling on Booking.com?", { exact: false })).toBeFocused();
  // Keep selling: nothing is sent, and focus goes back to Pause.
  await card.getByRole("button", { name: "Keep selling" }).click();
  await expect(card.getByRole("button", { name: "Pause selling" })).toBeFocused();
  expect(sent).toEqual([]);
  await card.getByRole("button", { name: "Pause selling" }).click();
  await card.getByRole("button", { name: "Pause selling now" }).click();
  await expect(card.getByText("Pausing…")).toBeVisible();
  await expect(
    card.getByText("It keeps selling until Channex confirms.", { exact: false }),
  ).toBeVisible();

  // Channex confirms: the next read finds it paused.
  booking = channel({ phase: "paused", liveSince: new Date().toISOString() });
  await expect(card.getByText("Paused", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(card.getByRole("button", { name: "Check and go live" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Pause selling" })).toHaveCount(0);
  expect(sent).toEqual(["POST /channels/booking_com/pause"]);
  await assertHealthy();
});

test("shows staff the live channels and the last check read-only, in German on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  await page.setViewportSize(PHONE);
  await openPage(
    page,
    () => [
      live(),
      airbnb({
        phase: "ready_to_go_live",
        otaPropertyName: "Sunbird Villas",
        rooms: { onChannel: 2, matched: 2, notSold: 0 },
      }),
    ],
    false,
  );
  const sent = writes(page);
  await page.route(`${selfServe}/channels/airbnb/go-live-check`, (route) =>
    route.fulfill({
      json: { check: { ...passed, rooms: { onChannel: 2, matched: 2, notSold: 0 } } },
    }),
  );

  await page.goto("/channel-manager");
  const cards = page.getByRole("region", { name: "Booking.com und Airbnb", exact: true });
  await expect(
    cards.getByText(
      "Nur der Kontoinhaber kann Zuordnungen ändern, live gehen oder einen Kanal pausieren.",
    ),
  ).toBeVisible();
  const booking = cards.getByRole("region", { name: "Booking.com", exact: true });
  await expect(booking.getByRole("button")).toHaveText(["Zuordnungen ansehen"]);
  await cards
    .getByRole("region", { name: "Airbnb", exact: true })
    .getByRole("button", { name: "Prüfung ansehen" })
    .click();

  const screen = page.getByRole("region", { name: "Airbnb: Prüfung vor dem Livegang" });
  await expect(screen.getByText("12 kommende Buchungen wurden übernommen.")).toBeVisible();
  await expect(
    screen.getByText("Bitten Sie den Kontoinhaber, zu prüfen und live zu gehen."),
  ).toBeVisible();
  await expect(screen.getByRole("checkbox")).toHaveCount(0);
  await expect(screen.getByRole("button")).toHaveText(["Zurück zu Ihren Kanälen"]);
  // Opened from screen 6, the screen takes the sections' place.
  await expect(page.getByRole("region", { name: "Sync" })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await screen.getByRole("button", { name: "Zurück zu Ihren Kanälen" }).click();
  await expect(
    cards
      .getByRole("region", { name: "Airbnb", exact: true })
      .getByRole("button", { name: "Prüfung ansehen" }),
  ).toBeFocused();
  expect(sent).toEqual([]);
  await assertHealthy();
});

// The 503 is the point of this test, so the browser logs it: no page-health watch here, like the other
// refusal tests.
test("keeps a live hotel's page when its channels can't be read, with Try again", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  let failing = true;
  await openPage(page, () => [live(), airbnb()]);
  await page.route(`${selfServe}/channels`, (route) =>
    failing
      ? route.fulfill({ status: 503, json: { code: "channex_unavailable" } })
      : route.fulfill({ json: { owner: true, channels: [live(), airbnb()] } }),
  );

  await page.goto("/channel-manager");
  await expect(
    page.getByText("Your Booking.com and Airbnb channels couldn't be read just now.", {
      exact: false,
    }),
  ).toBeVisible();
  // Problems and Sync stay reachable.
  await expect(page.getByRole("region", { name: "Sync" })).toBeVisible();
  await expectNoSidewaysScroll(page);

  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page
      .getByRole("region", { name: "Booking.com", exact: true })
      .getByRole("button", { name: "Pause selling" }),
  ).toBeVisible();
});
