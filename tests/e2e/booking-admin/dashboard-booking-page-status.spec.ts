import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import {
  BOOKING_ADMIN_PROPERTY_ID,
  mockBookingAdminAuthenticatedSession,
  mockBookingAdminShellRoutes,
} from "../support/bookingAdminMocks";
import {
  BOOKING_PUBLICATION_PATH,
  bookingPublicationReviewMock,
  fulfillPublication,
  publicationOperationMock,
  type BookingPublicationMockState,
  type BookingReadinessBlockerMock,
} from "../support/bookingPublicationMocks";

const BLOCKERS: BookingReadinessBlockerMock[] = [
  {
    groupId: "booking.calendar",
    step: "calendar",
    message: "Open your calendar and confirm your starting availability.",
  },
  {
    groupId: "booking.guest_experience",
    step: "guest_experience",
    message: "Set your check-in and check-out times and guest policies.",
  },
  { groupId: "booking.payments", step: "payments", message: "Choose how guests can pay." },
];

async function openDashboard(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBookingAdminAuthenticatedSession(page);
  await mockBookingAdminShellRoutes(page);
}

function statusCard(page: Page): Locator {
  return page.getByRole("region", { name: "Your booking page" });
}

/** The header's Live / Offline pill (VAY-2594). */
function livePill(page: Page, state: "Live" | "Offline"): Locator {
  return page.locator("header").getByRole("button", { name: new RegExp(`^${state}`) });
}

async function capture(card: Locator, testInfo: TestInfo, name: string) {
  await card.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

test("a ready hotel publishes its booking page from the dashboard and sees it go online", async ({
  page,
}, testInfo) => {
  await openDashboard(page);
  let state: BookingPublicationMockState = "ready";
  const posts: Array<{ key: string | undefined; body: unknown }> = [];
  const expected = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "ready");
  await page.route(BOOKING_PUBLICATION_PATH, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      posts.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
      state = "publishing";
      return fulfillPublication(route, {
        status: 202,
        json: publicationOperationMock(BOOKING_ADMIN_PROPERTY_ID),
      });
    }
    const json = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, state);
    // The next status check finds the publication finished.
    if (request.method() === "GET" && state === "publishing") state = "online";
    return fulfillPublication(route, { json });
  });

  await page.goto("/dashboard");
  const card = statusCard(page);
  await expect(card.getByText("Offline", { exact: true })).toBeVisible();
  await expect(card.getByText("Everything is ready. Publish it so guests can book.")).toBeVisible();
  await expect(card.getByText("All 7 ready")).toBeVisible();
  await capture(card, testInfo, "booking-page-ready");

  await expect(livePill(page, "Offline")).toBeVisible();

  await card.getByRole("button", { name: "Publish booking page" }).click();
  // Live with nothing to fix: the card goes, and the header's pill says Live (VAY-2594).
  await expect(livePill(page, "Live")).toBeVisible();
  await expect(card).toHaveCount(0);
  await livePill(page, "Live").click();
  const popover = page.getByRole("dialog", { name: "Your booking page" });
  await expect(popover.getByRole("link", { name: "Open page" })).toHaveAttribute(
    "href",
    "https://hotel-alpenrose.booking.vayada.com",
  );
  await expect(popover.getByRole("link", { name: "Open page" })).toHaveAttribute(
    "target",
    "_blank",
  );
  await page.screenshot({ path: testInfo.outputPath("booking-page-online.png") });

  expect(posts).toHaveLength(1);
  expect(posts[0]!.key).toMatch(/^booking-admin:[0-9a-f-]{36}$/);
  expect(posts[0]!.body).toEqual({
    expectedActiveContentRevisionId: null,
    expectedSourceManifestHash: expected.readiness.sourceManifestHash,
    expectedReadinessHash: expected.readiness.readinessHash,
  });
});

// VAY-2660: the header's Live pill and this card ask for the review as the dashboard opens; they
// share one request instead of two at once (two at once were the slow, failing pairs on the
// server). The pill may read once more afterwards for the newest answer; never side by side.
test("the Live pill and the status card never send two status reads at once", async ({ page }) => {
  await openDashboard(page);
  const json = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "ready");
  let out = 0;
  let mostAtOnce = 0;
  let reads = 0;
  await page.route(BOOKING_PUBLICATION_PATH, async (route) => {
    if (route.request().method() !== "GET") return fulfillPublication(route, { json });
    reads += 1;
    out += 1;
    mostAtOnce = Math.max(mostAtOnce, out);
    // Slow enough that both components ask while the first read is still out.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    out -= 1;
    return fulfillPublication(route, { json });
  });

  await page.goto("/dashboard");
  await expect(statusCard(page).getByText("Offline", { exact: true })).toBeVisible();
  await expect(livePill(page, "Offline")).toBeVisible();
  await expect.poll(() => out).toBe(0);
  expect(reads).toBeGreaterThan(0);
  expect(mostAtOnce).toBe(1);
});

test("a live page guests can't open says so in one red line, with the fix (VAY-2594)", async ({
  page,
}, testInfo) => {
  await openDashboard(page);
  const review = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "hidden", [
    BLOCKERS[2]!,
  ]);
  await page.route(BOOKING_PUBLICATION_PATH, (route) =>
    fulfillPublication(route, { json: review }),
  );

  await page.goto("/dashboard");
  const banner = page.getByRole("status").filter({ hasText: "Your booking page is offline." });
  await expect(banner).toContainText("Your booking page is offline. Guests can't book right now.");
  const href = await banner.getByRole("link", { name: "Fix now →" }).getAttribute("href");
  const url = new URL(href!, "http://localhost");
  expect(url.pathname).toBe("/setup");
  expect(url.searchParams.get("step")).toBe("payments");
  expect(url.searchParams.get("returnTo")).toBe("/dashboard");
  await expect(statusCard(page)).toHaveCount(0);
  await expect(livePill(page, "Offline")).toBeVisible();
  await capture(banner, testInfo, "booking-page-offline-banner");
});

test("a hotel that isn't ready sees what's missing and where in setup to fix it", async ({
  page,
}, testInfo) => {
  await openDashboard(page);
  const review = await bookingPublicationReviewMock(
    BOOKING_ADMIN_PROPERTY_ID,
    "not_ready",
    BLOCKERS,
  );
  await page.route(BOOKING_PUBLICATION_PATH, (route) =>
    fulfillPublication(route, { json: review }),
  );

  await page.goto("/dashboard");
  const card = statusCard(page);
  await expect(
    card.getByText("Fix 3 things before you can publish. Guests can't book yet."),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "Publish booking page" })).toBeDisabled();
  for (const blocker of BLOCKERS) await expect(card.getByText(blocker.message)).toBeVisible();

  const links = card.getByRole("link", { name: "Fix in setup" });
  await expect(links).toHaveCount(3);
  const hrefs = await links.evaluateAll((items) =>
    items.map((item) => (item as HTMLAnchorElement).href),
  );
  const urls = hrefs.map((href) => new URL(href));
  expect(urls.map((url) => url.searchParams.get("step"))).toEqual([
    "calendar",
    "guest_experience",
    "payments",
  ]);
  for (const url of urls) {
    expect(url.pathname).toBe("/setup");
    expect(url.searchParams.get("entryProduct")).toBe("booking");
    expect(url.searchParams.get("propertyId")).toBe(BOOKING_ADMIN_PROPERTY_ID);
    expect(url.searchParams.get("returnTo")).toBe("/dashboard");
  }
  await expect(card.getByText("Ready", { exact: true })).toBeVisible();
  await capture(card, testInfo, "booking-page-not-ready");
});

test("a hotel's hidden city and country link to the location form (VAY-2288)", async ({ page }) => {
  await openDashboard(page);
  const review = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "not_ready", [
    {
      groupId: "booking.hotel_profile",
      step: "present_hotel",
      message: "Turn on 'Show city and country publicly' so guests see where you are.",
      code: "hotel_public_locality_hidden",
    },
  ]);
  await page.route(BOOKING_PUBLICATION_PATH, (route) =>
    fulfillPublication(route, { json: review }),
  );

  await page.goto("/dashboard");
  const card = statusCard(page);
  await expect(
    card.getByText("Turn on 'Show city and country publicly' so guests see where you are."),
  ).toBeVisible();
  const href = await card.getByRole("link", { name: "Fix in setup" }).getAttribute("href");
  const url = new URL(href!, "http://localhost");
  expect(url.pathname).toBe("/setup");
  expect(url.searchParams.get("step")).toBe("present_hotel");
  expect(url.searchParams.get("focus")).toBe("location");
  expect(url.searchParams.get("returnTo")).toBe("/dashboard");
});

test("the card checks again when the hotel comes back from setup in another tab (VAY-2288)", async ({
  page,
}) => {
  await openDashboard(page);
  let state: BookingPublicationMockState = "not_ready";
  let reads = 0;
  await page.route(BOOKING_PUBLICATION_PATH, async (route) => {
    reads += 1;
    const blockers =
      state === "not_ready"
        ? [
            {
              groupId: "booking.hotel_profile" as const,
              step: "present_hotel" as const,
              message: "Turn on 'Show city and country publicly' so guests see where you are.",
              code: "hotel_public_locality_hidden",
            },
          ]
        : [];
    return fulfillPublication(route, {
      json: await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, state, blockers),
    });
  });

  await page.goto("/dashboard");
  const card = statusCard(page);
  await expect(
    card.getByText("Turn on 'Show city and country publicly' so guests see where you are."),
  ).toBeVisible();
  const readsBefore = reads;
  await page.evaluate(() => {
    (window as unknown as { sameDashboard: boolean }).sameDashboard = true;
  });

  // The hotel ticks the box in setup, then returns to this tab.
  state = "ready";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(card.getByText("Everything is ready. Publish it so guests can book.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Publish booking page" })).toBeEnabled();
  expect(reads).toBeGreaterThan(readsBefore);
  // No reload: the page that saw the blocker is the one that now offers Publish.
  expect(
    await page.evaluate(() => (window as unknown as { sameDashboard?: boolean }).sameDashboard),
  ).toBe(true);
});

test("a failed publication says nothing changed and lets the hotel try again", async ({
  page,
}, testInfo) => {
  await openDashboard(page);
  let posts = 0;
  await page.route(BOOKING_PUBLICATION_PATH, async (route) => {
    if (route.request().method() === "POST") {
      posts += 1;
      return fulfillPublication(route, { status: 503, json: { code: "unavailable" } });
    }
    return fulfillPublication(route, {
      json: await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "ready"),
    });
  });

  await page.goto("/dashboard");
  const card = statusCard(page);
  await card.getByRole("button", { name: "Publish booking page" }).click();
  await expect(card.getByText("Publishing failed")).toBeVisible();
  await expect(card.getByText(/Nothing changed for guests/)).toBeVisible();
  await capture(card, testInfo, "booking-page-failed");

  await card.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => posts).toBe(2);
  await expect(card.getByText("Publishing failed")).toBeVisible();
});

test("a publication the server refused says why and gives a reference (VAY-2292)", async ({
  page,
}, testInfo) => {
  await openDashboard(page);
  const review = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "failed");
  await page.route(BOOKING_PUBLICATION_PATH, (route) =>
    fulfillPublication(route, { json: review }),
  );

  await page.goto("/dashboard");
  const card = statusCard(page);
  await expect(card.getByText("Publishing failed")).toBeVisible();
  await expect(
    card.getByText(/Some of your hotel details can't be shown on your booking page yet/),
  ).toBeVisible();
  await expect(card.getByText("Reference: projection_failed · 44444444")).toBeVisible();
  await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();
  await capture(card, testInfo, "booking-page-failed-refused");
});

test("a publish refused because setup changed says so (VAY-2292)", async ({ page }) => {
  await openDashboard(page);
  await page.route(BOOKING_PUBLICATION_PATH, async (route) => {
    if (route.request().method() === "POST")
      return fulfillPublication(route, {
        status: 409,
        json: { code: "invalid_readiness_evidence" },
      });
    return fulfillPublication(route, {
      json: await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "ready"),
    });
  });

  await page.goto("/dashboard");
  const card = statusCard(page);
  await card.getByRole("button", { name: "Publish booking page" }).click();
  await expect(card.getByText(/Your setup changed after this page loaded/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();
});

test("a publication still running shows progress", async ({ page }, testInfo) => {
  await openDashboard(page);
  const review = await bookingPublicationReviewMock(BOOKING_ADMIN_PROPERTY_ID, "publishing");
  await page.route(BOOKING_PUBLICATION_PATH, (route) =>
    fulfillPublication(route, { json: review }),
  );

  await page.goto("/dashboard");
  const card = statusCard(page);
  await expect(card.getByText(/We're putting your booking page online/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Publishing…" })).toBeDisabled();
  await capture(card, testInfo, "booking-page-publishing");
});

test("owners who can't manage booking settings don't see the card", async ({ page }) => {
  await openDashboard(page);
  await page.route(BOOKING_PUBLICATION_PATH, (route) =>
    fulfillPublication(route, { status: 403, json: { code: "forbidden" } }),
  );
  const answered = page.waitForResponse(
    (response) =>
      BOOKING_PUBLICATION_PATH.test(response.url()) && response.request().method() === "GET",
  );

  await page.goto("/dashboard");
  await answered;
  await expect(page.getByRole("heading", { name: "Booking Engine", level: 1 })).toBeVisible();
  await expect(statusCard(page)).toHaveCount(0);
  await expect(page.getByText("We couldn't check your booking page right now.")).toHaveCount(0);
  // Nor the header's pill: without the page's status it has nothing to say.
  await expect(page.locator("header").getByRole("button", { name: /^(Live|Offline)/ })).toHaveCount(
    0,
  );
});
