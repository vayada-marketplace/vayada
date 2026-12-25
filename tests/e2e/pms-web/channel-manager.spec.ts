import { expect, test, type Page, type Route } from "@playwright/test";
import {
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  PMS_WEB_PROPERTY_ID,
  pmsWebChannelManagerView,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2606: the Channel manager, view only (Paper "VAY-2606 Channel manager v1", approved 2026-11-26).
const viewUrl = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager`;
const solveUrl = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/alerts/*/solve`;
const unsolveUrl = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/alerts/*/unsolve`;
const recoverUrl = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/alerts/*/recover`;
const commandsUrl = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/commands`;
const operationUrl = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/operations/*`;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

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
      {
        ota: "airbnb",
        active: true,
        otaPropertyId: null,
        mappedCount: 3,
        markup: {
          kind: "rules",
          rules: [{ operation: "increase_by_percent", value: "10" }],
          currency: "EUR",
        },
      },
    ],
  },
  rooms: [
    ["t1", "Alpine Suite", 2, true, null],
    ["t2", "Garden Room", 2, true, null],
    ["t3", "Lake Loft", 4, false, "no_open_nights"],
  ].map(([targetId, roomTypeName, maxGuests, selling, notSellingReason]) => ({
    targetId,
    roomTypeId: `room-${targetId}`,
    roomTypeName,
    mealPlan: "room_only",
    maxGuests,
    selling,
    notSellingReason,
  })),
  sync: {
    prices: { status: "ok", lastSuccessAt: hoursAgo(0.5), retryAt: null },
    bookings: {
      status: "ok",
      lastCheckedAt: hoursAgo(0.1),
      latest: {
        channel: "booking_com",
        roomTypeName: "Garden Room",
        checkIn: "2027-03-12",
        checkOut: "2027-03-14",
      },
    },
  },
};

const problem = {
  id: "26060000-0000-4000-8000-0000000000e1",
  eventType: "booking_not_imported",
  channel: "Airbnb",
  roomTypeName: "Garden Room",
  dateFrom: "2027-03-05",
  dateTo: "2027-03-07",
  reference: "HMABC123",
  errorType: "operational_inventory_unavailable",
  firstOccurredAt: hoursAgo(2),
  acknowledgedAt: null,
};
const withProblems = {
  ...connected,
  sync: {
    ...connected.sync,
    prices: { status: "retrying", lastSuccessAt: hoursAgo(1), retryAt: hoursAgo(-0.25) },
  },
  problems: [problem],
};

async function staff(page: Page, permissions: string[]) {
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: { membershipId: "staff-membership", roleKey: "hotel_manager", permissions },
    }),
  );
}

test("opens from the menu and shows a connected hotel, view only", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(viewUrl, (route) => route.fulfill({ json: connected }));

  await page.goto("/channel-manager");
  // The menu item is a link now, no longer "Soon".
  await expect(page.getByRole("link", { name: "Channel Manager" })).toHaveAttribute(
    "href",
    "/channel-manager",
  );

  await expect(page.getByRole("heading", { level: 1, name: "Channel manager" })).toBeVisible();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  const channels = page.getByRole("region", { name: "Where your rooms sell" });
  await expect(
    channels.getByRole("row", { name: /Booking\.com.*4417201.*3 rooms.*Selling.*\+12%/ }),
  ).toBeVisible();
  await expect(
    channels.getByRole("row", { name: /Airbnb.*3 listings.*Selling.*\+10%/ }),
  ).toBeVisible();
  await expect(
    channels.getByText("To change a markup or add a channel, contact the vayada team."),
  ).toBeVisible();
  const rooms = page.getByRole("region", { name: "Rooms on Booking.com and Airbnb" });
  await expect(
    rooms.getByRole("row", { name: /Lake Loft.*Room only.*Up to 4.*Not selling/ }),
  ).toBeVisible();
  await expect(
    rooms.getByText(
      "Lake Loft has no open nights in the next 12 months. Open nights in the calendar to sell it.",
    ),
  ).toBeVisible();
  const sync = page.getByRole("region", { name: "Sync" });
  await expect(sync.getByText(/^Up to date · last sent today, \d\d:\d\d$/)).toBeVisible();
  await expect(sync.getByText(/^Latest: Booking\.com, Garden Room, /)).toBeVisible();
  await expect(page.getByText("Nothing needs your attention.")).toBeVisible();
  // Nothing on the page changes what Booking.com or Airbnb sell.
  for (const name of [
    "Sync now",
    "Enable connection",
    "Open channel settings",
    "Provision",
    "Save markups",
    "Mark as solved",
  ])
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  await assertHealthy();
});

// VAY-2744: Mark as solved, with the question first for a booking that couldn't be added, then Undo.
test("words problems plainly and lets an account admin mark one as solved, then undo it", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  let solved = false;
  await page.route(viewUrl, (route) =>
    route.fulfill({ json: solved ? { ...withProblems, problems: [] } : withProblems }),
  );
  const sent: { path: string; body: unknown }[] = [];
  const record = (to: boolean) => async (route: Route) => {
    sent.push({
      path: new URL(route.request().url()).pathname,
      body: route.request().postDataJSON(),
    });
    solved = to;
    return route.fulfill({ json: { ok: true } });
  };
  await page.route(solveUrl, record(true));
  await page.route(unsolveUrl, record(false));

  await page.goto("/channel-manager");

  await expect(page.getByText("Needs attention", { exact: true })).toBeVisible();
  const problems = page.getByRole("region", { name: "Problems" });
  await expect(problems.getByText("2 open", { exact: true })).toBeVisible();
  await expect(
    problems.getByRole("heading", { name: "A booking from Airbnb couldn't be added" }),
  ).toBeVisible();
  await expect(
    problems.getByText(/^Garden Room is already booked for .+, so this stay is sold twice\./),
  ).toBeVisible();
  await expect(
    problems.getByRole("heading", {
      name: "New prices haven't reached Booking.com and Airbnb yet",
    }),
  ).toBeVisible();
  await expect(problems.getByRole("link", { name: "Open calendar" })).toHaveAttribute(
    "href",
    "/calendar",
  );

  // The guest isn't in the PMS: the card asks first, and "Not yet" changes nothing.
  await problems.getByRole("button", { name: "Mark as solved" }).click();
  const question = problems.getByRole("group", {
    name: "Has one of the two guests been moved or cancelled?",
  });
  await expect(question).toBeVisible();
  await expect(question.getByRole("button", { name: "Yes, it's solved" })).toBeFocused();
  await question.getByRole("button", { name: "Not yet" }).click();
  await expect(question).toHaveCount(0);
  expect(sent).toEqual([]);

  await problems.getByRole("button", { name: "Mark as solved" }).click();
  await question.getByRole("button", { name: "Yes, it's solved" }).click();
  const message = page.getByRole("status").filter({ hasText: "Marked as solved" });
  await expect(message).toBeVisible();
  await expect(
    problems.getByRole("heading", { name: "A booking from Airbnb couldn't be added" }),
  ).toHaveCount(0);
  await testInfo.attach("solved", { body: await page.screenshot(), contentType: "image/png" });

  await message.getByRole("button", { name: "Undo" }).click();
  await expect(
    problems.getByRole("heading", { name: "A booking from Airbnb couldn't be added" }),
  ).toBeVisible();
  expect(sent).toEqual([
    {
      path: `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/alerts/${problem.id}/solve`,
      body: { round: 0, confirmed: true },
    },
    {
      path: `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/alerts/${problem.id}/unsolve`,
      body: { round: 0 },
    },
  ]);
  await assertHealthy();
});

// VAY-2622: Rooms & Rates staff (Hotel Admin) can import a refused OTA booking again.
test("lets Rooms & Rates staff retry a refused booking's import and shows it running", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await staff(page, ["pms.channel_manager.read", "pms.rooms_rates.manage"]);
  let queued = false;
  await page.route(viewUrl, (route) =>
    route.fulfill({
      json: {
        ...withProblems,
        problems: [{ ...problem, recoveryRound: queued ? 1 : 0, recoveryRunning: queued }],
      },
    }),
  );
  const sent: unknown[] = [];
  await page.route(recoverUrl, (route) => {
    sent.push(route.request().postDataJSON());
    queued = true;
    return route.fulfill({ status: 202, json: { ok: true } });
  });

  await page.goto("/channel-manager");

  const problems = page.getByRole("region", { name: "Problems" });
  await problems.getByRole("button", { name: "Retry import" }).click();
  await expect(problems.getByText("Importing again…")).toBeVisible();
  await expect(problems.getByRole("button", { name: "Retry import" })).toHaveCount(0);
  // VAY-2744: whoever may Retry import may also mark it as solved.
  await expect(problems.getByRole("button", { name: "Mark as solved" })).toBeVisible();
  expect(sent).toEqual([{ round: 0 }]);
  await assertHealthy();
});

// VAY-2625: Sync now, prices and availability (Paper "VAY-2625 Sync now", approved 2026-12-01).
const syncable = {
  ...connected,
  sync: { ...connected.sync, prices: { ...connected.sync.prices, syncNowAvailable: true } },
};
const syncRunning = (status: "ok" | "failed") => ({
  ...syncable,
  sync: {
    ...syncable.sync,
    prices: {
      ...syncable.sync.prices,
      status,
      run: { status: "running", acceptedAt: new Date().toISOString() },
    },
  },
});

test("lets Rooms & Rates staff press Sync now and follows the sync to the end", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await staff(page, ["pms.channel_manager.read", "pms.rooms_rates.manage"]);
  // Before the press: idle; right after it: running; at the next look: finished.
  let phase: "idle" | "running" | "finished" = "idle";
  await page.route(viewUrl, (route) => {
    const json = phase === "running" ? syncRunning("ok") : syncable;
    if (phase === "running") phase = "finished";
    return route.fulfill({ json });
  });
  const sent: Array<Record<string, unknown>> = [];
  await page.route(commandsUrl, (route) => {
    sent.push(route.request().postDataJSON());
    phase = "running";
    return route.fulfill({
      status: 202,
      json: { operationId: "26250000-0000-4000-8000-000000000001", operationType: "sync_ari" },
    });
  });
  // The page follows the sync it pressed by its own operation, as the bell's Retry sync does.
  const followed: string[] = [];
  await page.route(operationUrl, (route) => {
    followed.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { status: "succeeded" } });
  });

  await page.goto("/channel-manager");

  const sync = page.getByRole("region", { name: "Sync" });
  await expect(
    sync.getByText(
      "Changes go out by themselves. Sync now sends anything that hasn't gone out yet.",
    ),
  ).toBeVisible();
  await sync.getByRole("button", { name: "Sync now" }).click();
  await expect(sync.getByText("Syncing…")).toBeVisible();
  await expect(sync.getByText(/^Sending changes now · started today, \d\d:\d\d$/)).toBeVisible();
  await expect(sync.getByRole("button", { name: "Sync now" })).toHaveCount(0);
  // The page looks again every 10 seconds while the sync runs.
  await expect(sync.getByText("Sync finished. Only what had changed was sent.")).toBeVisible();
  await expect(sync.getByRole("button", { name: "Sync now" })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ operationType: "sync_ari" });
  expect(sent[0]!.idempotencyKey).toBe(sent[0]!.commandId);
  expect(followed[0]).toBe(
    `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/operations/26250000-0000-4000-8000-000000000001`,
  );
  await assertHealthy();
});

test("says when a press joined a sync that was already running, and when it failed", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  let phase: "idle" | "running" | "finished" = "idle";
  await page.route(viewUrl, (route) => {
    const json =
      phase === "idle"
        ? syncable
        : phase === "running"
          ? syncRunning("ok")
          : {
              ...syncable,
              sync: {
                ...syncable.sync,
                prices: { ...syncable.sync.prices, status: "failed", run: null },
              },
            };
    if (phase === "running") phase = "finished";
    return route.fulfill({ json });
  });
  await page.route(commandsUrl, (route) => {
    phase = "running";
    return route.fulfill({
      status: 202,
      json: {
        operationId: "26250000-0000-4000-8000-000000000002",
        operationType: "sync_ari",
        joined: true,
      },
    });
  });
  await page.route(operationUrl, (route) => route.fulfill({ json: { status: "dead_lettered" } }));

  await page.goto("/channel-manager");

  const sync = page.getByRole("region", { name: "Sync" });
  await sync.getByRole("button", { name: "Sync now" }).click();
  await expect(
    sync.getByText("A sync was already running, so yours joined it. No need to press again."),
  ).toBeVisible();
  await expect(
    sync.getByText(
      "The sync didn't go through. Try again, or contact the vayada team if it keeps failing.",
    ),
  ).toBeVisible();
  await expect(sync.getByRole("button", { name: "Sync now" })).toBeVisible();
  await assertHealthy();
});

test("says when Sync now couldn't start, from the failed-prices problem card", async ({ page }) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route(viewUrl, (route) =>
    route.fulfill({
      json: {
        ...syncable,
        sync: {
          ...syncable.sync,
          prices: { ...syncable.sync.prices, status: "failed", lastSuccessAt: hoursAgo(20) },
        },
      },
    }),
  );
  let presses = 0;
  await page.route(commandsUrl, (route) => {
    presses += 1;
    return route.fulfill({ status: 409, json: { code: "channex_capability_not_mutating" } });
  });

  await page.goto("/channel-manager");

  const problems = page.getByRole("region", { name: "Problems" });
  await expect(
    problems.getByText(
      "Booking.com and Airbnb keep showing your previous prices and open nights. Press Sync now to send them again. If it keeps failing, contact the vayada team.",
    ),
  ).toBeVisible();
  await problems.getByRole("button", { name: "Sync now" }).click();
  await expect(
    page
      .getByRole("region", { name: "Sync" })
      .getByText("Sync now couldn't start. Try again in a moment."),
  ).toBeVisible();
  await expect(problems.getByRole("button", { name: "Sync now" })).toBeVisible();
  expect(presses).toBe(1);
});

test("shows staff with the Channel manager permission the same page, without Mark as solved", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await staff(page, ["pms.channel_manager.read", "pms.reservation.read"]);
  await page.route(viewUrl, (route) => route.fulfill({ json: withProblems }));
  let writes = 0;
  await page.route(solveUrl, (route) => {
    writes += 1;
    return route.abort();
  });

  await page.goto("/channel-manager");

  const problems = page.getByRole("region", { name: "Problems" });
  await expect(
    problems.getByText(
      "2 open · only account admins and Rooms & Rates staff can mark them as solved",
    ),
  ).toBeVisible();
  await expect(
    problems.getByRole("heading", { name: "A booking from Airbnb couldn't be added" }),
  ).toBeVisible();
  await expect(problems.getByRole("link", { name: "Open calendar" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark as solved" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Channel Manager" })).toBeVisible();
  expect(writes).toBe(0);
  await assertHealthy();
});

test("keeps the page from staff without the Channel manager permission", async ({ page }) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await staff(page, ["pms.reservation.read", "pms.reservation.update"]);
  await page.route(viewUrl, (route) => route.fulfill({ status: 403, json: { code: "forbidden" } }));

  await page.goto("/channel-manager");

  await expect(
    page.getByText(
      "You don't have access to the Channel manager for this property. Ask your account admin for it.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Channel Manager" })).toHaveCount(0);
});

test("asks a hotel without a connection to contact the vayada team", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);

  await page.goto("/channel-manager");

  await expect(page.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Booking.com and Airbnb aren't connected yet" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Contact the vayada team" })).toHaveAttribute(
    "href",
    /\/contact$/,
  );
  await expect(page.getByRole("region", { name: "Where your rooms sell" })).toHaveCount(0);
  await assertHealthy();
});
