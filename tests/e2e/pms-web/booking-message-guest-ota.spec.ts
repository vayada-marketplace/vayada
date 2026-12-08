import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_INBOX_THREAD_ID,
  PMS_WEB_PROPERTY_ID,
  PMS_WEB_RESERVATION_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebReservation,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2605 (decision 263, option A): "Message guest" on a Booking.com or Airbnb booking opens the
// booking's conversation in the Inbox, or starts an empty one when staff write first.
const reservationPath = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations/${PMS_WEB_RESERVATION_ID}`;
const conversationPath = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/bookings/${PMS_WEB_RESERVATION_ID}/conversation`;
const inboxHref = `/inbox?thread=${PMS_WEB_INBOX_THREAD_ID}&attentionState=needs_attention`;

async function openBooking(
  page: Page,
  channel: string,
  conversation: Record<string, unknown> | null,
  bookingReference = "VAY-ADA",
): Promise<string[]> {
  const starts: string[] = [];
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  const item = {
    ...pmsWebReservation,
    bookingReference,
    source: "channel",
    assignments: [{ ...pmsWebReservation.assignments[0]!, channel }],
  };
  await page.route(reservationPath, (route) => route.fulfill({ json: { item } }));
  for (const path of ["notes", "additional-guests"])
    await page.route(`${reservationPath}/${path}`, (route) =>
      route.fulfill({ json: { items: [] } }),
    );
  await page.route(`${reservationPath}/change-request`, (route) => route.fulfill({ json: null }));
  await page.route(conversationPath, (route) => {
    if (route.request().method() === "POST") {
      starts.push(route.request().method());
      return route.fulfill({
        status: 201,
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          bookingId: PMS_WEB_RESERVATION_ID,
          created: true,
          thread: {
            id: PMS_WEB_INBOX_THREAD_ID,
            attentionState: "needs_attention",
            unreadCount: 0,
          },
        },
      });
    }
    return route.fulfill({
      json: {
        contractVersion: "native-guest-inbox.v2",
        propertyId: PMS_WEB_PROPERTY_ID,
        bookingId: PMS_WEB_RESERVATION_ID,
        conversation,
      },
    });
  });
  await page.goto(`/bookings/${PMS_WEB_RESERVATION_ID}`);
  await expect(page.getByRole("heading", { name: `Booking ${bookingReference}` })).toBeVisible();
  return starts;
}

test("opens a Booking.com booking's conversation, with what the guest wrote unread, on one line (VAY-2605)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1366, height: 768 });
  await openBooking(
    page,
    "booking_com",
    {
      providerChannel: "booking.com",
      canStart: false,
      thread: { id: PMS_WEB_INBOX_THREAD_ID, attentionState: "needs_attention", unreadCount: 2 },
    },
    "VAY-C4AA21AFCC61452EACFE8934EE76702B",
  );
  const messageGuest = page.getByRole("link", { name: /Message guest/ });
  await expect(messageGuest).toHaveCount(1);
  await expect(messageGuest).toContainText("2 new");
  await expect(messageGuest).toHaveAttribute("href", inboxHref);
  // Next to a long booking number the label and its badge stay on one line.
  const lineCenters = await messageGuest.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return [...range.getClientRects()]
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => rect.top + rect.height / 2);
  });
  expect(lineCenters.length).toBeGreaterThan(0);
  expect(Math.max(...lineCenters) - Math.min(...lineCenters)).toBeLessThan(4);
  await assertHealthy();
});

test("lets staff write first to an Airbnb guest: starting opens the new conversation (VAY-2605)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  const starts = await openBooking(page, "airbnb", {
    providerChannel: "airbnb",
    canStart: true,
    thread: null,
  });
  const messageGuest = page.getByRole("button", { name: "Message guest" });
  await expect(messageGuest).toHaveCount(1);
  expect(starts).toEqual([]);
  await messageGuest.click();
  await expect(page).toHaveURL(
    new RegExp(`/inbox\\?thread=${PMS_WEB_INBOX_THREAD_ID}&attentionState=needs_attention$`),
  );
  expect(starts).toEqual(["POST"]);
  await assertHealthy();
});

test("shows Message guest full width on a phone, and not at all when Channex cannot take it (VAY-2605)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 390, height: 844 });
  await openBooking(page, "booking_com", {
    providerChannel: "booking.com",
    canStart: true,
    thread: null,
  });
  const messageGuest = page.getByRole("button", { name: "Message guest" });
  await expect(messageGuest).toHaveCount(1);
  const box = await messageGuest.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(300);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

  await page.unroute(conversationPath);
  await page.route(conversationPath, (route) =>
    route.fulfill({
      json: {
        contractVersion: "native-guest-inbox.v2",
        propertyId: PMS_WEB_PROPERTY_ID,
        bookingId: PMS_WEB_RESERVATION_ID,
        conversation: { providerChannel: "booking.com", canStart: false, thread: null },
      },
    }),
  );
  const read = page.waitForResponse(
    (response) => response.url().includes("/conversation") && response.ok(),
  );
  await page.reload();
  await read;
  await expect(page.getByRole("heading", { name: "Booking VAY-ADA" })).toBeVisible();
  await expect(page.getByText("Message guest", { exact: true })).toHaveCount(0);
  await assertHealthy();
});
