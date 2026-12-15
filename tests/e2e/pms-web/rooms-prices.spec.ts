import { expect, test, type Page, type Route } from "@playwright/test";
import { watchPageHealth } from "../support/pageHealth";
import { roomTabBarOffset } from "../support/roomTabBar";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebRoomType,
} from "../support/pmsWebMocks";

// VAY-2093: room prices live in each room's Prices tab on Rooms & Rates; /pricing is retired.
const SUITE = "aaaaaaaa-0000-4000-8000-00000000000a";
const GARDEN = "bbbbbbbb-0000-4000-8000-00000000000b";
const LAKE = "cccccccc-0000-4000-8000-00000000000c";
const TERMS = "66666666-6666-4666-8666-666666666666";
const token = (digit: string) => digit.repeat(64);
const sources = {
  room: `pms.pricing.rooms.v2:${token("3")}`,
  terms: `booking.pricing.terms.v2:${token("4")}`,
  finance: `finance.pricing.source.v2:${token("5")}`,
};
const roomTypes = [
  { ...pmsWebRoomType, roomTypeId: SUITE, name: "Alpine Suite" },
  { ...pmsWebRoomType, roomTypeId: GARDEN, name: "Garden Room", sortOrder: 1 },
  { ...pmsWebRoomType, roomTypeId: LAKE, name: "Lake Loft", sortOrder: 2 },
];

type Room = Record<string, unknown>;
const pricedRoom = (roomTypeId: string, amountMinor: string, revision: number): Room => ({
  version: "pricing.v2",
  propertyId: PMS_WEB_PROPERTY_ID,
  roomTypeId,
  revision,
  currency: "EUR",
  capacity: { total: 3, adults: 2, children: 1 },
  children: {
    adultFromAge: 12,
    bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: true }],
  },
  offers: [
    {
      id: "flex",
      termsRevision: TERMS,
      meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
      price: {
        kind: "independent",
        calendar: {
          base: { mode: "flat", amountMinor },
          months: [],
          seasons: [],
          weekdays: [],
          dates: [],
        },
      },
      restrictions: {
        kind: "own",
        rules: {
          minArrivalNights: 1,
          maxStayNights: null,
          closedToArrival: false,
          closedToDeparture: false,
          stopSell: false,
        },
        seasons: [],
        dates: [],
      },
    },
  ],
});
const publicationOf = (revision: number, rooms: Room[], stale = false) => ({
  currency: "EUR",
  revision,
  stale,
  sources,
  ownerReferences: { finance: `finance.pricing.v2:${token("1")}` },
  rooms: rooms.map((room) => ({ ...room, revision })),
});

/** An in-memory pricing-v2 store: one publication per property, refused (409) on a stale base revision. */
async function mockPricing(page: Page, initial: ReturnType<typeof publicationOf> | null) {
  const state = {
    publication: initial,
    publishes: [] as Record<string, any>[],
    draft: null as Record<string, any> | null,
  };
  const ok = (route: Route, json: unknown) => route.fulfill({ json });
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2**`, async (route) => {
    const request = route.request();
    const method = request.method();
    const suffix = new URL(request.url()).pathname.split("/pricing-v2")[1] ?? "";
    const body = (method === "GET" ? {} : request.postDataJSON()) as Record<string, any>;
    // Bank-transfer and PayPal acceptance is off, as in production today (VAY-2139).
    if (suffix === "/payment-methods" && method === "GET")
      return ok(route, { acceptanceEnabled: false, readyMethods: [] });
    // Card isn't ready on the booking page, as in production today (VAY-2205).
    if (suffix === "/card-readiness" && method === "GET")
      return ok(route, {
        card: { ready: false, reason: "switch_off", charge: "at_booking" },
        deposits: { ready: false },
      });
    // Every published rate sells (VAY-2304).
    if (suffix === "/not-selling" && method === "GET")
      return ok(route, {
        version: "pricing-rates-not-selling.v1",
        publishedRevision: null,
        rates: [],
      });
    // Guests start in the prices' currency (VAY-2390).
    if (suffix === "/guest-display-rate" && method === "GET")
      return ok(route, { guestDisplay: null });
    if (suffix === "" && method === "GET") {
      if (!state.publication) return route.fulfill({ status: 404, json: { code: "not_found" } });
      return ok(route, state.publication);
    }
    const terms = suffix.match(/\/rooms\/([^/]+)\/offers\/([^/]+)\/terms$/);
    if (terms && method === "GET") {
      return ok(route, {
        roomTypeId: terms[1],
        offerId: decodeURIComponent(terms[2]!),
        revision: TERMS,
        cancellation: { kind: "non_refundable" },
        payment: { kind: "full", acceptedMethods: ["pay_at_property"] },
      });
    }
    if (suffix === "/prepare" && method === "POST") {
      // With a draft context the client expects the draft-projected terms sources too.
      return ok(route, {
        sources,
        effectiveSources: sources,
        snapshot: {
          currency: body.currency,
          rooms: body.rooms,
          ownerReferences: { finance: `finance.pricing.v2:${token("1")}` },
        },
      });
    }
    if (/^\/drafts\/[^/]+$/.test(suffix) && method === "PUT") {
      state.draft = {
        ...body,
        draftId: suffix.split("/")[2],
        revision: body.expectedDraftRevision + 1,
      };
      return ok(route, { revision: state.draft.revision });
    }
    if (/^\/drafts\/[^/]+\/charge-review$/.test(suffix) && method === "GET" && state.draft) {
      const { draftId, snapshot, revision, baseRevision, effectiveSources } = state.draft;
      return ok(route, {
        draftId,
        snapshot,
        revision,
        baseRevision,
        sources,
        effectiveSources,
        stale: false,
        fingerprint: token("2"),
        declaration: "all_mandatory_charges_included",
      });
    }
    if (suffix === "/charges" && method === "POST") {
      return ok(route, {
        id: "77777777-7777-4777-8777-777777777777",
        fingerprint: body.claimedFingerprint,
        declaration: body.declaration,
      });
    }
    if (suffix === "/publish" && method === "POST") {
      state.publishes.push(body);
      if (body.expectedRevision !== (state.publication?.revision ?? 0))
        return route.fulfill({ status: 409, json: { code: "stale" } });
      state.publication = {
        ...body.snapshot,
        revision: body.expectedRevision + 1,
        sources,
        stale: false,
      };
      return ok(route, { revision: body.expectedRevision + 1, replayed: false });
    }
    return route.fulfill({ status: 501, json: { code: "unexpected", method, suffix } });
  });
  return state;
}

async function openPms(page: Page) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "test-owner",
        roleKey: "hotel_owner",
        permissions: [
          "pms.operations.read",
          "pms.operations.manage",
          "pms.rooms_rates.read",
          "pms.rooms_rates.manage",
        ],
      },
    }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/room-types*`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "pms-operations.v1",
        propertyId: PMS_WEB_PROPERTY_ID,
        items: roomTypes,
        sourceFreshness: {},
      },
    }),
  );
  for (const item of roomTypes) {
    await page.route(
      `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/room-types/${item.roomTypeId}`,
      (route) =>
        route.fulfill({
          json: {
            contractVersion: "pms-operations.v1",
            propertyId: PMS_WEB_PROPERTY_ID,
            item,
            sourceFreshness: {},
          },
        }),
    );
  }
}

const main = (page: Page) => page.locator("main");
const priceInput = (page: Page, room: string) => main(page).getByLabel(`${room} Offer 1 Per room`);

test("prices a room in its Prices tab and publishes the other rooms unchanged", async ({
  page,
}, testInfo) => {
  await openPms(page);
  const pricing = await mockPricing(
    page,
    publicationOf(3, [pricedRoom(SUITE, "12000", 3), pricedRoom(GARDEN, "9000", 3)]),
  );

  await page.goto("/rooms");
  // VAY-2338: the subtitle names the currency; each row reads "from EUR 120" over "1 rate · per night".
  await expect(main(page).getByText(/ · prices in EUR$/)).toBeVisible();
  await expect(main(page).getByText(/^from EUR\s120$/)).toBeVisible();
  await expect(main(page).getByText(/^from EUR\s90$/)).toBeVisible();
  await expect(main(page).getByText("1 rate · per night", { exact: true })).toHaveCount(2);
  await expect(main(page).getByRole("link", { name: "Set prices" })).toHaveAttribute(
    "href",
    `/rooms/${LAKE}?tab=prices`,
  );
  // Page health from the room page on: the Rooms list's import panels call setup APIs this spec does not mock.
  const assertHealthy = watchPageHealth(page, testInfo);
  await main(page).locator(`a[href="/rooms/${SUITE}?tab=prices"]`).first().click();

  await expect(page).toHaveURL(new RegExp(`/rooms/${SUITE}\\?tab=prices$`));
  // VAY-2188: one simple card; the other editors sit under "More options".
  await expect(
    main(page).getByRole("heading", { name: "Prices and seasons", exact: true }),
  ).toBeVisible();
  await expect(priceInput(page, "Alpine Suite")).toHaveValue("120.00");
  await expect(main(page).getByRole("button", { name: "Add a season" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "+15%" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await main(page).getByText("More options", { exact: true }).click();
  // VAY-2122: rows show short titles; their accessible names keep the room and offer.
  await expect(main(page).getByText("Monthly prices", { exact: true }).first()).toBeVisible();
  await expect(
    main(page).getByLabel("Monthly prices · Alpine Suite Offer 1", { exact: true }),
  ).toBeVisible();
  await expect(main(page).getByText("Garden Room")).toHaveCount(0);
  await priceInput(page, "Alpine Suite").fill("135.50");
  await main(page).getByRole("button", { name: "Save and publish" }).click();
  await expect(main(page).getByText("Prices saved.", { exact: false })).toBeVisible();

  expect(pricing.publishes).toHaveLength(1);
  expect(pricing.publishes[0]).toMatchObject({ expectedRevision: 3 });
  const published = pricing.publishes[0].snapshot.rooms as Room[];
  expect(published).toHaveLength(2);
  expect(published.find((room) => room.roomTypeId === SUITE)).toMatchObject({
    revision: 4,
    offers: [{ price: { calendar: { base: { amountMinor: "13550" } } } }],
  });
  // The other room goes out exactly as it was read, only at the new revision.
  expect(published.find((room) => room.roomTypeId === GARDEN)).toEqual(
    pricedRoom(GARDEN, "9000", 4),
  );
  await expect(priceInput(page, "Alpine Suite")).toHaveValue("135.50");
  await expect(main(page).getByRole("button", { name: "Save and publish" })).toBeDisabled();

  await page.goto(`/rooms/${LAKE}?tab=prices`);
  // VAY-2188: the first price is the simple card; the property's currency is fixed, so no currency field.
  await expect(main(page).getByText("Lake Loft has no price yet", { exact: false })).toBeVisible();
  await expect(main(page).getByLabel("Currency code (for example EUR)")).toHaveCount(0);
  // Every message sits under the tab bar, so neither this warning nor the stale-prices banner moves the tabs, on
  // any tab (VAY-2337).
  const tabBar = await roomTabBarOffset(page);
  pricing.publication = { ...pricing.publication!, stale: true };
  await page.reload();
  await expect(main(page).getByText("Prices need to be saved again").first()).toBeVisible();
  expect(await roomTabBarOffset(page)).toBe(tabBar);
  await main(page).getByRole("button", { name: "Room Details", exact: true }).click();
  await expect(main(page).getByText("Lake Loft has no price yet", { exact: false })).toBeHidden();
  await expect(main(page).getByText("Prices need to be saved again").first()).toBeVisible();
  expect(await roomTabBarOffset(page)).toBe(tabBar);
  await assertHealthy();
});

// VAY-2694: an offer that no longer fits its rate in Channex is closed on Booking.com and Airbnb.
test("asks before saving meals that close an offer on Booking.com and Airbnb, on a phone", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 390, height: 844 });
  await openPms(page);
  const breakfast = { kind: "breakfast", charge: { kind: "room", amountMinor: "1500" } };
  const suite = pricedRoom(SUITE, "12000", 3);
  const pricing = await mockPricing(
    page,
    publicationOf(3, [
      {
        ...suite,
        offers: (suite.offers as Room[]).map((offer) => ({ ...offer, meal: breakfast })),
      },
    ]),
  );
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager/sold-offers`,
    (route) =>
      route.fulfill({
        json: {
          offers: [
            {
              roomTypeId: SUITE,
              offerId: "flex",
              meals: "breakfast",
              currency: "EUR",
              maxAdults: 2,
            },
          ],
        },
      }),
  );
  await page.goto(`/rooms/${SUITE}?tab=prices`);
  const window = page.locator('[role="dialog"]:visible');
  await main(page)
    .getByRole("button", { name: /^Edit / })
    .first()
    .click();
  await window.locator("summary").filter({ hasText: "Meal plan" }).first().click();
  await window.getByRole("button", { name: "Change meal plan" }).click();
  await window.getByLabel(/^Meal plan for /).selectOption("room_only");
  await window.getByLabel(/^Replace the meal plan and charges for /).check();
  await window.getByRole("button", { name: "Apply meal plan" }).click();
  await window.getByRole("button", { name: "Done", exact: true }).click();

  const save = main(page).getByRole("button", { name: "Save and publish" });
  await save.click();
  await expect(window).toContainText(
    "Saving closes this offer on Booking.com and Airbnb until vayada updates it. We're alerted automatically. To reopen it right away, change the meals back.",
  );
  // Cancel saves nothing and keeps the change; the next press asks again.
  await window.getByRole("button", { name: "Cancel" }).click();
  expect(pricing.publishes).toHaveLength(0);
  await save.click();
  await window.getByRole("button", { name: "Save anyway" }).click();
  await expect(main(page).getByText("Prices saved.", { exact: false })).toBeVisible();
  expect(pricing.publishes).toHaveLength(1);
  await assertHealthy();
});

test("keeps this room's edits over a reload when someone else published another room meanwhile", async ({
  page,
}) => {
  // No page-health watch: the refused publish (409) is the point of this test and logs to the console.
  await openPms(page);
  const pricing = await mockPricing(
    page,
    publicationOf(3, [pricedRoom(SUITE, "12000", 3), pricedRoom(GARDEN, "9000", 3)]),
  );

  await page.goto(`/rooms/${SUITE}?tab=prices`);
  await priceInput(page, "Alpine Suite").fill("140");
  // Another staff member publishes a change to Garden Room first.
  pricing.publication = publicationOf(4, [
    pricedRoom(SUITE, "12000", 4),
    pricedRoom(GARDEN, "9500", 4),
  ]);
  await main(page).getByRole("button", { name: "Save and publish" }).click();
  await expect(
    main(page).getByText("Your changes to this room are kept if nobody else changed this room."),
  ).toBeVisible();
  await main(page).getByRole("button", { name: "Reload pricing" }).click();
  await expect(priceInput(page, "Alpine Suite")).toHaveValue("140.00");
  await main(page).getByRole("button", { name: "Save and publish" }).click();
  await expect(main(page).getByText("Prices saved.", { exact: false })).toBeVisible();

  const published = pricing.publishes.at(-1)!;
  expect(published.expectedRevision).toBe(4);
  const rooms = published.snapshot.rooms as Room[];
  expect(rooms.find((room) => room.roomTypeId === GARDEN)).toMatchObject({
    offers: [{ price: { calendar: { base: { amountMinor: "9500" } } } }],
  });
  expect(rooms.find((room) => room.roomTypeId === SUITE)).toMatchObject({
    offers: [{ price: { calendar: { base: { amountMinor: "14000" } } } }],
  });
  await expect(main(page).getByText("Pricing data could not be verified")).toHaveCount(0);
});

/** The device's date `offset` days from today ("YYYY-MM-DD"), as the browser counts it. */
const localDay = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
test("shows the same lowest night in the Rooms list and the Prices tab, from today on (VAY-2466)", async ({
  page,
}, testInfo) => {
  await openPms(page);
  // Alpine Suite: €120 standard, a €100 February season, €50 yesterday (past) and €80 tomorrow.
  const suite = pricedRoom(SUITE, "12000", 3) as { offers: { price: { calendar: Room } }[] };
  const flat = (amountMinor: string) => ({ mode: "flat", amountMinor });
  Object.assign(suite.offers[0]!.price.calendar, {
    seasons: [{ name: "Low", tier: "", from: "02-01", through: "02-28", price: flat("10000") }],
    dates: [
      { date: localDay(-1), price: flat("5000") },
      { date: localDay(1), price: flat("8000") },
    ],
  });
  const pricing = await mockPricing(
    page,
    publicationOf(3, [suite as Room, pricedRoom(GARDEN, "9000", 3)]),
  );

  await page.goto("/rooms");
  await expect(main(page).getByText(/^from EUR\s80$/)).toBeVisible();
  // A room with only a standard price still shows it.
  await expect(main(page).getByText(/^from EUR\s90$/)).toBeVisible();
  await expect(main(page).getByText("1 rate · per night", { exact: true })).toHaveCount(2);

  // Page health from the room page on: the Rooms list's import panels call setup APIs this spec does not mock.
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.goto(`/rooms/${SUITE}?tab=prices`);
  const bar = (amount: string) =>
    main(page).getByText(`Guests from €${amount} a night on your booking page.`, { exact: true });
  await expect(bar("80")).toBeVisible();
  // Today's own price from the calendar, under every other night, is the lowest once it is published.
  const calendar = main(page).getByRole("region", { name: "Prices by date" });
  const panel = main(page).getByRole("region", { name: "Picked dates" });
  const now = new Date();
  const today = `${now.getDate()} ${now.toLocaleString("en-GB", { month: "long" })} ${now.getFullYear()}`;
  // The calendar opens on the sample stay's month (next Friday's), which is next month in a month's
  // last days; "Today" brings it to this month.
  await calendar.getByRole("button", { name: "Today", exact: true }).click();
  await calendar.getByRole("button", { name: new RegExp(`^${today}, €`) }).click();
  await panel.getByRole("button", { name: "Own price for this date" }).click();
  await panel.getByLabel("Own price: Per room").fill("60");
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(bar("60")).toBeVisible();
  await main(page).getByRole("button", { name: "Save and publish" }).click();
  await expect(main(page).getByText("Prices saved.", { exact: false })).toBeVisible();
  expect(pricing.publishes).toHaveLength(1);
  const published = (pricing.publishes[0].snapshot.rooms as Room[]).find(
    (room) => room.roomTypeId === SUITE,
  ) as typeof suite;
  expect(published.offers[0]!.price.calendar.dates).toContainEqual({
    date: localDay(0),
    price: flat("6000"),
  });
  await assertHealthy();

  await page.goto("/rooms");
  await expect(main(page).getByText(/^from EUR\s60$/)).toBeVisible();
});

test("republishes stale prices from the Rooms list", async ({ page }) => {
  // No page-health watch: the Rooms list's import panels call setup APIs this spec does not mock.
  await openPms(page);
  const pricing = await mockPricing(page, publicationOf(5, [pricedRoom(SUITE, "12000", 5)], true));

  await page.goto("/rooms");
  await expect(main(page).getByText("Prices need to be saved again")).toBeVisible();
  await main(page).getByRole("button", { name: "Save prices again" }).click();
  await expect(main(page).getByText("Prices saved.")).toBeVisible();
  await expect(main(page).getByText("Prices need to be saved again")).toHaveCount(0);
  expect(pricing.publishes).toHaveLength(1);
  expect(pricing.publishes[0]).toMatchObject({
    expectedRevision: 5,
    snapshot: { ownerReferences: { charges: "77777777-7777-4777-8777-777777777777" } },
  });
  expect(pricing.publishes[0].snapshot.rooms[0]).toMatchObject({
    roomTypeId: SUITE,
    revision: 6,
    offers: [{ price: { calendar: { base: { amountMinor: "12000" } } } }],
  });
  await expect(main(page).getByText("Pricing data could not be verified")).toHaveCount(0);
});

test("sends old Pricing links to Rooms & Rates", async ({ page }) => {
  await openPms(page);
  await mockPricing(page, null);
  await page.goto("/pricing");
  await expect(page).toHaveURL(/\/rooms$/);
  await expect(
    main(page).getByText("No prices yet. Open a room's Prices tab", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Pricing", exact: true })).toHaveCount(0);
});
