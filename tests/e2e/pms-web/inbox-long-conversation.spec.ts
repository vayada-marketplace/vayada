import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebInboxThread,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2648 + VAY-2155: a long conversation scrolls inside its pane. The header and the reply box
// stay on screen, the conversation opens at its latest message, the conversation list scrolls on
// its own, and the "•••" menu opens whole instead of clipped inside the action row.
const MESSAGES = 40;
const QUEUE = 20;
const threadId = (n: number) => `ffffffff-0000-4000-8000-${String(n).padStart(12, "0")}`;
const thread = (n: number) => ({
  ...structuredClone(pmsWebInboxThread),
  id: threadId(n),
  unreadCount: 0,
  guest: {
    displayName: n === 1 ? "Long Talk Guest" : `Queue Guest ${n}`,
    email: null,
    phone: null,
  },
  activityAt: `2026-09-04T08:${String(60 - n).padStart(2, "0")}:00.000Z`,
});
const message = (i: number) => ({
  kind: "message",
  message: {
    id: `m_long_${i}`,
    direction: i % 2 ? "outbound" : "inbound",
    sender: i % 2 ? { type: "staff", name: "Pat Owner" } : { type: "guest", name: null },
    text: `Message ${i + 1} of ${MESSAGES}. A longer line, so that forty of them are much taller than the screen.`,
    occurredAt: `2026-09-04T0${Math.floor(i / 10)}:${String((i % 10) * 5).padStart(2, "0")}:00.000Z`,
    readAt: "2026-09-04T09:00:00.000Z",
    attachments: [],
    delivery: null,
  },
});

async function openLongConversation(page: Page) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "pms-owner-membership",
        roleKey: "hotel_owner",
        permissions: ["pms.dashboard.read", "pms.inbox.read", "pms.inbox.reply"],
      },
    }),
  );
  const base = `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads`;
  await page.route("**/messaging/threads**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path === base)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          items: Array.from({ length: QUEUE }, (_, i) => thread(i + 1)),
          nextCursor: null,
        },
      });
    if (request.method() === "GET" && path === `${base}/${threadId(1)}`)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          thread: thread(1),
          availableProviderActions: ["booking_com_no_reply_needed"],
          providerActions: [],
          timeline: Array.from({ length: MESSAGES }, (_, i) => message(i)),
          previousCursor: null,
          replyDraft: null,
        },
      });
    if (request.method() === "POST" && path.endsWith("/read"))
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: threadId(1),
          readThroughMessageId: `m_long_${MESSAGES - 2}`,
          unreadCount: 0,
        },
      });
    return route.fallback();
  });
  await page.goto("/inbox");
  await page.getByRole("button", { name: /Long Talk Guest, Booking.com/ }).click();
  await expect(page.getByRole("heading", { name: "Long Talk Guest" })).toBeVisible();
}

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`a long conversation scrolls in its pane; reply box and "•••" menu stay whole (${viewport.width}x${viewport.height})`, async ({
    page,
  }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await page.setViewportSize(viewport);
    await openLongConversation(page);

    const heading = page.getByRole("heading", { name: "Long Talk Guest" });
    const reply = page.getByRole("textbox", { name: "Reply", exact: true });
    const first = page.getByText(`Message 1 of ${MESSAGES}.`);
    const last = page.getByText(`Message ${MESSAGES} of ${MESSAGES}.`);

    // Opens at the latest message, with the header and the reply box on screen.
    await expect(last).toBeInViewport();
    await expect(first).not.toBeInViewport();
    await expect(heading).toBeInViewport();
    await expect(reply).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("opened-at-latest.png") });

    // The wheel over the conversation scrolls the conversation, not the page.
    const timeline = await last.boundingBox();
    await page.mouse.move(viewport.width / 2 + (viewport.width >= 768 ? 150 : 0), timeline!.y);
    for (let i = 0; i < 20 && !(await first.evaluate(inView)); i++) await page.mouse.wheel(0, -800);
    await expect(first).toBeInViewport();
    await expect(heading).toBeInViewport();
    await expect(reply).toBeInViewport({ ratio: 1 });
    expect(
      await page.locator("main").evaluate((main) => main.scrollHeight - main.clientHeight),
    ).toBeLessThanOrEqual(1);

    if (viewport.width >= 768) {
      // The conversation list scrolls on its own to its last conversation.
      const lastInQueue = page.getByRole("button", { name: new RegExp(`Queue Guest ${QUEUE}, `) });
      await expect(lastInQueue).not.toBeInViewport();
      const queueItem = await page.getByRole("button", { name: /Queue Guest 2, / }).boundingBox();
      await page.mouse.move(
        queueItem!.x + queueItem!.width / 2,
        queueItem!.y + queueItem!.height / 2,
      );
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 800);
      await expect(lastInQueue).toBeInViewport({ ratio: 1 });
      await expect(reply).toBeInViewport({ ratio: 1 });
    }
    if (viewport.width >= 1280) {
      // The guest panel ends at the bottom of the screen.
      const panel = await page.locator("main section aside").boundingBox();
      expect(panel!.y + panel!.height).toBeLessThanOrEqual(viewport.height + 1);
    }

    // The "•••" menu opens whole; the action row beside it doesn't scroll away.
    await page.getByRole("button", { name: "More conversation actions" }).click();
    const noReply = page.getByRole("button", { name: "Tell Booking.com no reply is needed" });
    await expect(noReply.locator("..")).toBeInViewport({ ratio: 1 });
    await expect(
      page.locator("main section header").getByRole("button", { name: "Snooze", exact: true }),
    ).toBeInViewport({
      ratio: 1,
    });
    await expect(
      page.locator("main section header").getByRole("combobox", { name: "Assign conversation" }),
    ).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("menu-open.png") });

    await assertHealthy();
  });
}

// Whole element inside the viewport and not hidden by a scrolling parent.
function inView(element: Element) {
  const box = element.getBoundingClientRect();
  if (box.bottom <= 0 || box.top >= window.innerHeight) return false;
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return !!hit && (hit === element || element.contains(hit));
}
