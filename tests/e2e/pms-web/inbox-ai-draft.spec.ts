import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebInboxThread,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2527 (decision 250): a reply an AI app saved as a draft waits in the Inbox reply box,
// marked "AI draft". Nothing reaches the guest until a person presses Send; Discard empties the
// box; vayada never writes over text in the box; a send naming another booking is refused.
const DRAFT_ID = "abababab-abab-4bab-8bab-abababababab";
const DRAFT_TEXT =
  "Hi Ada, your airport pickup on Sat 12 Dec is booked for 13:30. The driver waits at arrivals.";

const inbound = (id: string, text: string, minute: number) => ({
  kind: "message",
  message: {
    id,
    direction: "inbound",
    sender: { type: "guest", name: null },
    text,
    occurredAt: `2026-09-04T08:${String(minute).padStart(2, "0")}:00.000Z`,
    readAt: null,
    attachments: [],
    delivery: null,
  },
});

async function mockAiDraftInbox(
  page: Page,
  options: { basedThroughMessageId?: string; sendRefusal?: boolean } = {},
) {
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
  const thread = { ...structuredClone(pmsWebInboxThread), unreadCount: 0 };
  let replyDraft: Record<string, unknown> | null = {
    id: DRAFT_ID,
    text: DRAFT_TEXT,
    createdAt: "2026-09-04T08:20:00.000Z",
    basedThroughMessageId: options.basedThroughMessageId ?? "m_guest_2",
    madeByAi: { forUserId: "pms-owner", forName: "Pat Owner" },
  };
  const discards: unknown[] = [];
  const sends: unknown[] = [];
  const base = `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads`;
  await page.route("**/messaging/threads**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path === base)
      return route.fulfill({
        json: { contractVersion: "native-guest-inbox.v2", items: [thread], nextCursor: null },
      });
    if (request.method() === "GET" && path === `${base}/${thread.id}`)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          thread,
          availableProviderActions: [],
          providerActions: [],
          timeline: [
            inbound("m_guest_1", "We land at 13:10 on 12 Dec.", 10),
            inbound("m_guest_2", "Can you pick us up from the airport?", 12),
          ],
          previousCursor: null,
          replyDraft,
        },
      });
    if (request.method() === "POST" && path === `${base}/${thread.id}/reply-draft/discard`) {
      discards.push(request.postDataJSON());
      replyDraft = null;
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: thread.id,
          draftId: DRAFT_ID,
          discarded: true,
          replayed: false,
        },
      });
    }
    if (request.method() === "POST" && path === `${base}/${thread.id}/messages`) {
      sends.push(request.postDataJSON());
      if (options.sendRefusal)
        return route.fulfill({
          status: 422,
          json: {
            code: "other_booking_details",
            category: "validation",
            message: "English server words the page never shows.",
          },
        });
    }
    if (request.method() === "POST" && path.endsWith("/read"))
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: thread.id,
          readThroughMessageId: "m_guest_2",
          unreadCount: 0,
        },
      });
    return route.fallback();
  });
  return { discards, sends };
}

async function openConversation(page: Page) {
  await page.goto("/inbox");
  await page.getByRole("button", { name: /Ada Lovelace, Booking.com/ }).click();
  return page.getByRole("textbox", { name: "Reply", exact: true });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 1000 },
]) {
  test(`puts an AI app's draft into the empty reply box, marked; Discard empties it (${viewport.width}px)`, async ({
    page,
  }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await page.setViewportSize(viewport);
    const { discards, sends } = await mockAiDraftInbox(page);
    const reply = await openConversation(page);

    await expect(reply).toHaveValue(DRAFT_TEXT);
    await expect(page.getByText("AI draft · read it before you send")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await testInfo.attach(`ai-draft-${viewport.width}`, {
      body: await page.screenshot({ fullPage: false }),
      contentType: "image/png",
    });

    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(reply).toHaveValue("");
    await expect(page.getByText("AI draft · read it before you send")).toHaveCount(0);
    expect(discards).toEqual([{ draftId: DRAFT_ID }]);
    expect(sends).toEqual([]);
    assertHealthy();
  });
}

test("says when newer guest messages came in after the AI wrote its draft", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockAiDraftInbox(page, { basedThroughMessageId: "m_guest_1" });
  const reply = await openConversation(page);
  await expect(reply).toHaveValue(DRAFT_TEXT);
  await expect(
    page.getByText("AI draft · new messages came in since it was written"),
  ).toBeVisible();
});

test("emptying the box ends the AI mark; Use it brings the draft back; Discard keeps own words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { discards } = await mockAiDraftInbox(page);
  const reply = await openConversation(page);
  await expect(reply).toHaveValue(DRAFT_TEXT);

  // Edited, it stays an AI draft (design question 1: the mark stays).
  await reply.fill(`${DRAFT_TEXT} See you soon!`);
  await expect(page.getByText("AI draft · read it before you send")).toBeVisible();

  await reply.fill("");
  await expect(page.getByText("An AI app saved a draft for this conversation")).toBeVisible();
  await page.getByRole("button", { name: "Use it", exact: true }).click();
  await expect(reply).toHaveValue(DRAFT_TEXT);
  await expect(page.getByText("AI draft · read it before you send")).toBeVisible();

  // The person's own words: never replaced, and kept when the AI draft is discarded.
  await reply.fill("");
  await reply.fill("My own words.");
  await expect(page.getByText("An AI app saved a draft for this conversation")).toBeVisible();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(reply).toHaveValue("My own words.");
  expect(discards).toHaveLength(1);
  await expect(page.getByText("An AI app saved a draft for this conversation")).toHaveCount(0);
});

test("explains a send refused for another booking's details and keeps the draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { sends } = await mockAiDraftInbox(page, { sendRefusal: true });
  const reply = await openConversation(page);
  await expect(reply).toHaveValue(DRAFT_TEXT);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "another booking" })).toHaveText(
    "This reply holds an email, phone number or booking reference of another booking. Remove them, or discard the AI draft, then send.",
  );
  await expect(reply).toHaveValue(DRAFT_TEXT);
  expect(sends).toHaveLength(1);
});
