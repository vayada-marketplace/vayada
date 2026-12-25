import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebInboxThread,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2650 (decision 278): the Inbox list has three tabs with counts on Needs reply and Snoozed,
// short rows with the stay and one status chip, and a header with Assign, Snooze and Mark done (E).
const NOW = new Date("2026-12-11T10:00:00.000Z"); // 11:00 at the hotel (Europe/Berlin)
// The browser is five hours behind the hotel (05:00), so times in the hotel's zone are told apart.
test.use({ timezoneId: "America/New_York" });
const id = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, "0")}`;
const linked = (checkIn: string, checkOut: string, roomName: string) => ({
  state: "linked",
  bookingId: `booking-${checkIn}`,
  reference: `BK-${checkIn}`,
  stay: {
    checkIn,
    checkOut,
    nights: 3,
    adults: 2,
    children: 0,
    roomCount: 1,
    roomName,
    roomNumber: null,
    status: "confirmed",
  },
});
const conversation = (
  n: number,
  name: string,
  patch: Record<string, unknown>,
  last: Record<string, unknown>,
) => ({
  ...structuredClone(pmsWebInboxThread),
  id: id(n),
  unreadCount: 0,
  guest: { displayName: name, email: null, phone: null },
  activityAt: last.at,
  replyDraftWaiting: false,
  ...patch,
  lastMessage: { hasAttachments: false, undelivered: false, ...last },
});

function conversations() {
  return [
    conversation(
      1,
      "Kenji Watanabe",
      {
        unreadCount: 2,
        providerChannel: "airbnb",
        conversationContext: linked("2026-12-08", "2026-12-12", "Studio 2"),
      },
      { preview: "We tried both networks.", at: "2026-12-11T09:40:00.000Z", direction: "inbound" },
    ),
    conversation(
      2,
      "Aisha Rahman",
      {
        replyDraftWaiting: true,
        conversationContext: linked("2026-12-14", "2026-12-18", "Studio 3"),
      },
      {
        preview: "Could you arrange an airport pickup?",
        at: "2026-12-10T09:00:00.000Z",
        direction: "inbound",
      },
    ),
    conversation(
      3,
      "Lena Hoffmann",
      { conversationContext: linked("2026-12-06", "2026-12-09", "Studio 1") },
      {
        preview: "Thank you so much, we had a lovely stay!",
        at: "2026-12-09T10:00:00.000Z",
        direction: "inbound",
      },
    ),
    conversation(
      4,
      "Tom Becker",
      {
        channel: "email",
        providerChannel: null,
        conversationContext: linked("2026-12-20", "2026-12-23", "Deluxe Double"),
      },
      {
        preview: "We've noted your late arrival around 23:00.",
        at: "2026-12-08T10:00:00.000Z",
        direction: "outbound",
      },
    ),
    conversation(
      5,
      "Priya Nair",
      {
        attentionState: "follow_up",
        followUpAt: "2026-12-12T08:00:00.000Z",
        conversationContext: linked("2026-12-28", "2027-01-02", "Garden Villa"),
      },
      {
        preview: "Can we pay the rest in cash on arrival?",
        at: "2026-12-07T10:00:00.000Z",
        direction: "inbound",
      },
    ),
  ];
}

async function openInbox(page: Page) {
  const threads = conversations();
  const commands: Array<{ action: string; threadId: string; body: Record<string, unknown> }> = [];
  await page.clock.setFixedTime(NOW);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "pms-owner-membership",
        roleKey: "hotel_owner",
        // With the profile key the Inbox reads the hotel's time zone, not the browser's.
        permissions: [
          "pms.dashboard.read",
          "pms.inbox.read",
          "pms.inbox.reply",
          "hotel_catalog.setup.read",
        ],
      },
    }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/unread-count`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "native-guest-inbox.v2",
        propertyId: PMS_WEB_PROPERTY_ID,
        threadCount: 1,
        messageCount: 2,
        attentionCounts: {
          needsAttention: threads.filter((item) => item.attentionState === "needs_attention")
            .length,
          followUp: threads.filter((item) => item.attentionState === "follow_up").length,
        },
      },
    }),
  );
  const base = `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads`;
  await page.route("**/messaging/threads**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === base) {
      const state = url.searchParams.get("attentionState") ?? "needs_attention";
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          items: threads.filter((item) => item.attentionState === state),
          nextCursor: null,
        },
      });
    }
    const [threadId, action] = url.pathname.slice(base.length + 1).split("/");
    const thread = threads.find((item) => item.id === threadId);
    if (!thread) return route.fallback();
    if (request.method() === "GET" && !action)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          thread,
          availableProviderActions: [],
          providerActions: [],
          timeline: [
            {
              kind: "message",
              message: {
                id: `m_${threadId}`,
                direction: thread.lastMessage.direction,
                sender: { type: "guest", name: null },
                text: thread.lastMessage.preview,
                occurredAt: thread.lastMessage.at,
                readAt: null,
                attachments: [],
                delivery: null,
              },
            },
          ],
          previousCursor: null,
          replyDraft: null,
        },
      });
    if (request.method() === "POST" && action === "read")
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId,
          unreadCount: 0,
        },
      });
    if (request.method() === "POST" && (action === "done" || action === "follow-up")) {
      const body = request.postDataJSON() as Record<string, unknown>;
      commands.push({ action, threadId: threadId!, body });
      thread.attentionState = action === "done" ? "done" : "follow_up";
      thread.followUpAt = (body.followUpAt as string | undefined) ?? null;
      thread.version += 1;
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId,
          attentionState: thread.attentionState,
          followUpAt: thread.followUpAt,
          threadVersion: thread.version,
        },
      });
    }
    return route.fallback();
  });
  const profileRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.url().includes(`/api/hotel-setup/properties/${PMS_WEB_PROPERTY_ID}/profile`),
  );
  await page.goto("/inbox");
  await profileRead;
  return { commands };
}

const row = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}, `) });
const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
  { width: 320, height: 720 },
]) {
  test(`tabs, rows and header fit at ${viewport.width}px`, async ({ page }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await page.setViewportSize(viewport);
    await openInbox(page);

    const tabs = page.getByRole("navigation", { name: "Inbox attention" });
    await expect(tabs.getByRole("button", { name: /^Needs reply/ })).toHaveText("Needs reply(4)");
    // VAY-2745: the counts under the title; New message top right, as other pages' main button.
    await expect(page.getByText("4 need a reply · 1 unread", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "New message" })).toBeInViewport({ ratio: 1 });
    await expect(tabs.getByRole("button", { name: /^Snoozed/ })).toHaveText("Snoozed(1)");
    await expect(tabs.getByRole("button", { name: "Done", exact: true })).toBeVisible();

    // One chip per row; the stay instead of the booking number.
    await expect(row(page, "Kenji Watanabe")).toContainText("Unanswered 20m");
    await expect(row(page, "Aisha Rahman")).toContainText("AI draft ready");
    await expect(row(page, "Lena Hoffmann")).toContainText("No reply needed");
    await expect(row(page, "Lena Hoffmann")).toContainText(/Dec 6\s–\s9 · Studio 1/);
    await expect(row(page, "Tom Becker")).toContainText("Waiting on guest");
    // VAY-2745: the chip sits beside the preview, so it never cuts off the stay's dates.
    if (viewport.width >= 1280) {
      const stay = row(page, "Tom Becker").getByText(/·/).first();
      expect(await stay.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
    }
    await expect(row(page, "Kenji Watanabe")).not.toContainText("BK-");
    await expect.poll(() => noSidewaysScroll(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("list.png") });

    await tabs.getByRole("button", { name: /^Snoozed/ }).click();
    await expect(row(page, "Priya Nair")).toContainText("Until Sat, Dec 12");
    await expect(row(page, "Priya Nair")).toContainText(/Dec 28\s–\sJan 2 · Garden Villa/);
    await tabs.getByRole("button", { name: /^Needs reply/ }).click();

    await row(page, "Kenji Watanabe").click();
    await expect(page.getByRole("heading", { level: 2, name: "Kenji Watanabe" })).toBeVisible();
    const header = page.locator("main section header");
    await expect(header.getByText("In house", { exact: true })).toBeVisible();
    await expect(header).toContainText(/Tue, Dec 8\s–\sSat, Dec 12/);
    for (const control of [
      header.getByRole("combobox", { name: "Assign conversation" }),
      header.getByRole("button", { name: "Snooze", exact: true }),
      header.getByRole("button", { name: "Mark done" }),
      header.getByRole("button", { name: "More conversation actions" }),
    ])
      await expect(control).toBeInViewport({ ratio: 1 });
    // The E hint shows where there is a keyboard to press it.
    await expect(header.locator("kbd")).toBeVisible({ visible: viewport.width >= 768 });
    await expect(page.getByRole("textbox", { name: "Reply", exact: true })).toBeInViewport();
    await expect.poll(() => noSidewaysScroll(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("conversation.png") });

    await assertHealthy();
  });
}

test("E marks the open conversation done, but not while typing", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { commands } = await openInbox(page);
  await row(page, "Lena Hoffmann").click();
  const heading = page.getByRole("heading", { level: 2, name: "Lena Hoffmann" });
  await expect(heading).toBeFocused();

  const reply = page.getByRole("textbox", { name: "Reply", exact: true });
  await reply.click();
  await page.keyboard.type("See you");
  await expect(reply).toHaveValue("See you");
  expect(commands).toEqual([]);

  // Nor with a menu open: E lands on its first choice.
  await page.getByRole("button", { name: "Snooze", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Later today/ })).toBeFocused();
  await page.keyboard.press("e");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "More conversation actions" }).click();
  await expect(
    page.locator("main section header").getByRole("link", { name: "Open booking" }),
  ).toBeFocused();
  await page.keyboard.press("e");
  await page.keyboard.press("Escape");
  expect(commands).toEqual([]);

  await heading.focus();
  await page.keyboard.press("e");
  await expect(page.getByRole("status").filter({ hasText: "marked done" })).toHaveText(
    /Lena Hoffmann marked done\./,
  );
  expect(commands).toEqual([
    {
      action: "done",
      threadId: id(3),
      body: expect.objectContaining({ expectedThreadVersion: 3 }),
    },
  ]);
  await expect(row(page, "Lena Hoffmann")).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Inbox attention" }).getByRole("button", {
      name: /^Needs reply/,
    }),
  ).toHaveText("Needs reply(3)");

  await assertHealthy();
});

test("Snooze offers set times in the hotel's time zone", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { commands } = await openInbox(page);
  await row(page, "Kenji Watanabe").click();
  await page.getByRole("button", { name: "Snooze", exact: true }).click();
  // 11:00 at the hotel: later today (18:00), tomorrow and next Monday at 09:00.
  await expect(page.getByRole("button", { name: /^Later today/ })).toContainText(
    "Fri, Dec 11, 18:00",
  );
  await expect(page.getByRole("button", { name: /^Tomorrow/ })).toContainText("Sat, Dec 12, 09:00");
  await expect(page.getByRole("button", { name: /^Next week/ })).toContainText(
    "Mon, Dec 14, 09:00",
  );
  await page.screenshot({ path: testInfo.outputPath("snooze-menu.png") });
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await expect.poll(() => commands.length).toBe(1);
  expect(commands[0]).toMatchObject({
    action: "follow-up",
    threadId: id(1),
    body: { followUpAt: "2026-12-12T08:00:00.000Z" },
  });
  await expect(row(page, "Kenji Watanabe")).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Inbox attention" }).getByRole("button", {
      name: /^Snoozed/,
    }),
  ).toHaveText("Snoozed(2)");

  await assertHealthy();
});

test("dates and tabs follow the PMS language, not the browser's", async ({ page }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.addInitScript(() => localStorage.setItem("admin_language", "de"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await openInbox(page);
  const tabs = page.getByRole("navigation", { name: "Posteingangsstatus" });
  await expect(tabs.getByRole("button", { name: /^Antwort nötig/ })).toBeVisible();
  // The German tab names and counts fit in the card's tab row, wide and narrow.
  const fits = async () =>
    expect(await tabs.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(tabs.getByRole("button", { name: /^Pausiert/ })).toBeVisible();
  await fits();
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(tabs.getByRole("button", { name: /^Pausiert/ })).toBeVisible();
  await fits();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(row(page, "Kenji Watanabe")).toContainText("Unbeantwortet 20 Min.");
  await expect(row(page, "Lena Hoffmann")).toContainText("6.–9. Dez. · Studio 1");
  await expect(row(page, "Lena Hoffmann")).toContainText("Keine Antwort nötig");
  await expect(page.getByText("4 warten auf Antwort · 1 ungelesen", { exact: true })).toBeVisible();

  await assertHealthy();
});
