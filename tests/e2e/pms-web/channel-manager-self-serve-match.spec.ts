import { expect, test, type Page } from "@playwright/test";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2659 (self-serve part 5): screen 4 (match rooms and rates) of the approved design
// (https://app.paradev.com/page/self-serve-channel-manager-draft-wd0ox1, decision 275), against the API
// contract in docs/channex-self-serve-channels.md (#4546, `decided` from #4549). Opened from a connected
// channel's card while it is matching.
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
const channel = (overrides: Record<string, unknown> = {}) => ({
  ota: "booking_com",
  phase: "matching",
  otaPropertyId: "7742783",
  otaPropertyName: "Hotel Sunbird Ubud",
  rooms: { onChannel: 3, matched: 0, notSold: 0 },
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
const airbnb = channel({ ota: "airbnb", phase: "not_connected", otaPropertyId: null });

const room = (overrides: Record<string, unknown> = {}) => ({
  externalRoomId: "r1",
  decided: false,
  roomTypeId: null,
  rates: [] as { externalRateId: string; offerId: string | null }[],
  outdated: false,
  suggested: false,
  guestWarning: false,
  guestWarningConfirmed: false,
  mealWarning: false,
  mealWarningConfirmed: false,
  ...overrides,
});
/** A channel rate as the API read its name; by default it says nothing about meals or cancellation. */
const rate = (externalRateId: string, name: string, says: Record<string, string> = {}) => ({
  externalRateId,
  name,
  says: { meal: null, mealSure: true, cancellation: null, ...says },
});
const channelRooms = [
  {
    externalRoomId: "r1",
    name: "Deluxe Double Room",
    maxGuests: 2,
    rates: [
      rate("a", "Standard Rate"),
      rate("b", "Non-refundable Rate", { cancellation: "non_refundable" }),
    ],
  },
  {
    externalRoomId: "r2",
    name: "Family Suite with Garden View and Two Bathrooms",
    maxGuests: 4,
    rates: [rate("c", "Breakfast included", { meal: "breakfast" })],
  },
  {
    externalRoomId: "r3",
    name: "Budget Single",
    maxGuests: 1,
    rates: [rate("d", "Standard Rate")],
  },
];
const key = (meal: string, cancellation: string) => ({
  meal,
  cancellation,
  days: null,
  number: null,
});
const vayadaRooms = [
  {
    roomTypeId: "deluxe",
    name: "Deluxe Room",
    maxGuests: 2,
    offers: [
      {
        offerId: "o1",
        name: "Flexible",
        nameKey: key("room_only", "free"),
        mealPlan: null,
        maxGuests: 2,
      },
      {
        offerId: "o2",
        name: "Non-refundable",
        nameKey: key("room_only", "non_refundable"),
        mealPlan: null,
        maxGuests: 2,
      },
    ],
  },
  {
    roomTypeId: "villa",
    name: "Garden Villa",
    maxGuests: 3,
    offers: [
      {
        offerId: "o3",
        name: "Bed and breakfast",
        nameKey: key("breakfast", "free"),
        mealPlan: "breakfast",
        maxGuests: 3,
      },
    ],
  },
];
const suggested = {
  ota: "booking_com",
  markupPercent: "0",
  channelRooms,
  vayadaRooms,
  matches: [
    room({
      roomTypeId: "deluxe",
      suggested: true,
      rates: [
        { externalRateId: "a", offerId: "o1" },
        { externalRateId: "b", offerId: "o2" },
      ],
    }),
    room({
      externalRoomId: "r2",
      roomTypeId: "villa",
      suggested: true,
      rates: [{ externalRateId: "c", offerId: "o3" }],
      guestWarning: true,
    }),
    room({ externalRoomId: "r3" }),
  ],
  complete: false,
  roomsReadAt: "2026-12-12T10:00:00.000Z",
};
const saved = {
  ...suggested,
  markupPercent: "15",
  complete: true,
  matches: [
    room({ ...suggested.matches[0], decided: true, suggested: false }),
    room({ ...suggested.matches[1], decided: true, suggested: false, guestWarningConfirmed: true }),
    room({ externalRoomId: "r3", decided: true }),
  ],
};

/** The pilot hotel, its set-up done and Booking.com connected and matching. */
async function openMatching(page: Page, owner = true) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(selfServe, (route) => route.fulfill({ json: { ...ready, owner } }));
  await page.route(`${selfServe}/setup`, (route) => route.fulfill({ json: { setup: done } }));
  await page.route(`${selfServe}/channels`, (route) =>
    route.fulfill({ json: { owner, channels: [channel(), airbnb] } }),
  );
}

/** The app frame clips sideways overflow, so measure the main area itself, not the document. */
async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.getByRole("main").evaluate((main) => main.scrollWidth - main.clientWidth),
  ).toBeLessThanOrEqual(0);
}

test("matches Booking.com's rooms and saves the whole set once, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await openMatching(page);
  const puts: unknown[] = [];
  await page.route(`${selfServe}/channels/booking_com/matching`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: suggested });
    puts.push(route.request().postDataJSON());
    return route.fulfill({ json: saved });
  });

  await page.goto("/channel-manager");
  await page
    .getByRole("region", { name: "Booking.com", exact: true })
    .getByRole("button", { name: "Match rooms" })
    .click();
  const screen = page.getByRole("region", { name: "Booking.com: match your rooms" });
  // The screen replaces the cards: focus moves to its heading.
  await expect(
    screen.getByRole("heading", { name: "Booking.com: match your rooms" }),
  ).toBeFocused();
  await expect(screen.getByText("4 of 5")).toBeVisible();
  await expect(screen.getByLabel("Sells your room: Deluxe Double Room")).toHaveValue("deluxe");
  await expect(screen.getByText("Standard Rate: sells at “Flexible rate”")).toBeVisible();
  await expect(screen.getByText("Suggested by name")).toHaveCount(2);
  await expect(
    screen.getByText("Booking.com sells this room for 4 guests, but Garden Villa takes 3."),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  const saveButton = screen.getByRole("button", { name: "Save matches" });
  await expect(saveButton).toBeDisabled();
  await screen
    .getByLabel("Sells your room: Budget Single")
    .selectOption({ label: "Don't sell this room" });
  await screen
    .getByLabel("I understand: a booking may bring more guests than this room takes.")
    .check();
  await screen.getByLabel("Booking.com price").fill("15");
  await expect(screen.getByText("Your price + 15 %").first()).toBeVisible();
  await saveButton.click();

  await expect(
    screen.getByText("Your matches are saved. Next, check everything and go live."),
  ).toBeVisible();
  // Save turned itself off: focus is on what the save says.
  await expect(
    screen.getByText("Your matches are saved. Next, check everything and go live."),
  ).toBeFocused();
  expect(puts).toEqual([
    {
      markupPercent: "15",
      roomsReadAt: "2026-12-12T10:00:00.000Z",
      rooms: [
        { externalRoomId: "r1", roomTypeId: "deluxe" },
        { externalRoomId: "r2", roomTypeId: "villa", confirmGuests: { channel: 4, room: 3 } },
        { externalRoomId: "r3", roomTypeId: null },
      ],
    },
  ]);
  await expect(screen.getByText("Suggested by name")).toHaveCount(0);
  await expect(screen.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await screen.getByRole("button", { name: "Back to your channels" }).click();
  await expect(page.getByRole("region", { name: "Connect your channels" })).toBeVisible();
  // Back where the owner left: on the button that opened the screen.
  await expect(page.getByRole("button", { name: "Match rooms" })).toBeFocused();
  await assertHealthy();
});

test("shows staff the matches read-only, on a laptop", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(DESKTOP);
  await openMatching(page, false);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/self-serve"))
      writes.push(`${request.method()} ${request.url()}`);
  });
  await page.route(`${selfServe}/channels/booking_com/matching`, (route) =>
    route.fulfill({ json: saved }),
  );

  await page.goto("/channel-manager");
  await page.getByRole("button", { name: "See the matches" }).click();
  const screen = page.getByRole("region", { name: "Booking.com: match your rooms" });
  await expect(
    screen.getByText(
      "Only the account owner can change matches. A room marked “Suggested by name” isn't saved yet.",
    ),
  ).toBeVisible();
  await expect(screen.getByText("On Booking.com", { exact: true }).first()).toBeVisible();
  await expect(screen.getByText("Garden Villa", { exact: true })).toBeVisible();
  await expect(screen.getByText("Not sold", { exact: true })).toBeVisible();
  await expect(screen.getByRole("combobox")).toHaveCount(0);
  await expect(screen.getByRole("textbox")).toHaveCount(0);
  await expect(screen.getByRole("checkbox")).toHaveCount(0);
  await expect(screen.getByRole("button")).toHaveText(["Back to your channels"]);
  expect(writes).toEqual([]);
  await assertHealthy();
});

test("reads the rooms again when they changed on the channel, in German", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  await page.setViewportSize(PHONE);
  await openMatching(page);
  let reads = 0;
  await page.route(`${selfServe}/channels/booking_com/matching`, (route) => {
    if (route.request().method() === "GET") {
      reads += 1;
      return route.fulfill({ json: suggested });
    }
    return route.fulfill({ status: 409, json: { code: "channel_rooms_changed" } });
  });

  await page.goto("/channel-manager");
  await page.getByRole("button", { name: "Zimmer zuordnen" }).click();
  const screen = page.getByRole("region", { name: "Booking.com: Ordnen Sie Ihre Zimmer zu" });
  await screen
    .getByLabel(/: Budget Single$/)
    .selectOption({ label: "Dieses Zimmer nicht verkaufen" });
  await screen.getByRole("checkbox").check();
  await screen.getByLabel("Booking.com-Preis").fill("12,5");
  await expect(screen.getByText("Ihr Preis + 12,5 %").first()).toBeVisible();
  // React's dev mode may read twice on opening: count only the reads the refused save brings.
  const before = reads;
  await screen.getByRole("button", { name: "Zuordnungen speichern" }).click();

  await expect(screen.getByRole("alert")).toContainText(
    "Die Zimmer auf Booking.com haben sich geändert",
  );
  await expect.poll(() => reads - before).toBe(1);
  // The owner's edits survive the re-read.
  await expect(screen.getByLabel(/: Budget Single$/)).toHaveValue("__dont_sell__");
  await expect(screen.getByLabel("Booking.com-Preis")).toHaveValue("12,5");
  await expectNoSidewaysScroll(page);
});

test("asks what rates without meals in their name include, on a phone in German", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  await openMatching(page);
  // The Deluxe Room has a breakfast offer too, and Booking.com's rate names don't mention meals.
  const [deluxe, villa] = vayadaRooms;
  const breakfast = {
    offerId: "o4",
    name: "Breakfast included",
    nameKey: key("breakfast", "free"),
    mealPlan: "breakfast",
    maxGuests: 2,
  };
  const withBreakfast = {
    vayadaRooms: [{ ...deluxe, offers: [...deluxe.offers, breakfast] }, villa],
  };
  const asked = (answer: typeof suggested, confirmed: boolean) => ({
    ...answer,
    ...withBreakfast,
    matches: answer.matches.map((match) =>
      match.externalRoomId === "r1"
        ? { ...match, mealWarning: true, mealWarningConfirmed: confirmed }
        : match,
    ),
  });
  const puts: { rooms: unknown[] }[] = [];
  await page.route(`${selfServe}/channels/booking_com/matching`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: asked(suggested, false) });
    puts.push(route.request().postDataJSON());
    return route.fulfill({ json: asked(saved, true) });
  });

  await page.goto("/channel-manager");
  await page
    .getByRole("region", { name: "Booking.com", exact: true })
    .getByRole("button", { name: "Zimmer zuordnen" })
    .click();
  const question = page.getByRole("group", { name: "Was enthalten diese Raten?" });
  await expect(
    question.getByText(
      "Deluxe Double Room, Standard Rate: verkauft zu „Flexibler Tarif“, ohne Frühstück",
    ),
  ).toBeVisible();
  await expect(question.getByRole("listitem")).toHaveCount(2);
  await expectNoSidewaysScroll(page);

  await page.locator("select").last().selectOption({ label: "Dieses Zimmer nicht verkaufen" });
  await page.getByRole("checkbox").first().check();
  const saveButton = page.getByRole("button", { name: "Zuordnungen speichern" });
  await expect(saveButton).toBeDisabled();
  await expect(
    page.getByText("Bestätigen Sie vor dem Speichern, was diese Raten enthalten."),
  ).toBeVisible();
  await question
    .getByLabel("Diese Raten enthalten weder Frühstück noch andere Mahlzeiten.")
    .check();
  await saveButton.click();
  await expect(saveButton).toBeDisabled();
  expect(puts).toHaveLength(1);
  expect(puts[0].rooms[0]).toEqual({
    externalRoomId: "r1",
    roomTypeId: "deluxe",
    confirmMeals: [
      { externalRateId: "a", offerId: "o1", meal: "room_only" },
      { externalRateId: "b", offerId: "o2", meal: "room_only" },
    ],
  });
  await assertHealthy();
});

test("reads the rooms again after a change on Booking.com and keeps the owner's choices, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize(PHONE);
  await openMatching(page);
  const puts: { roomsReadAt: string }[] = [];
  await page.route(`${selfServe}/channels/booking_com/matching`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: suggested });
    puts.push(route.request().postDataJSON());
    return route.fulfill({ json: saved });
  });
  // The hotel renamed the rate on Booking.com; the read moves `roomsReadAt`.
  const [first, ...others] = channelRooms;
  const renamed = rate("a", "Standard Rate without breakfast", { meal: "room_only" });
  await page.route(`${selfServe}/channels/booking_com/matching/refresh`, (route) =>
    route.fulfill({
      json: {
        ...suggested,
        channelRooms: [{ ...first, rates: [renamed, ...first.rates.slice(1)] }, ...others],
        roomsReadAt: "2026-12-12T11:00:00.000Z",
      },
    }),
  );

  await page.goto("/channel-manager");
  await page
    .getByRole("region", { name: "Booking.com", exact: true })
    .getByRole("button", { name: "Match rooms" })
    .click();
  const screen = page.getByRole("region", { name: "Booking.com: match your rooms" });
  const budget = screen.getByLabel("Sells your room: Budget Single");
  await budget.selectOption({ label: "Don't sell this room" });
  await screen.getByRole("button", { name: "Read the rooms again" }).click();
  await expect(screen.getByText("These are the rooms and rates on Booking.com now.")).toBeVisible();
  await expect(
    screen.getByText("Standard Rate without breakfast: sells at “Flexible rate”"),
  ).toBeVisible();
  await expect(budget.locator("option:checked")).toHaveText("Don't sell this room");
  await expectNoSidewaysScroll(page);

  await screen
    .getByLabel("I understand: a booking may bring more guests than this room takes.")
    .check();
  await screen.getByRole("button", { name: "Save matches" }).click();
  await expect(
    screen.getByText("Your matches are saved. Next, check everything and go live."),
  ).toBeVisible();
  expect(puts.map((put) => put.roomsReadAt)).toEqual(["2026-12-12T11:00:00.000Z"]);
  await assertHealthy();
});
