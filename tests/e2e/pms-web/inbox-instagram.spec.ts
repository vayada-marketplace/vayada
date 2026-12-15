import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebInboxThread,
} from "../support/pmsWebMocks";

// VAY-2496 (decision 257): Concierge's Instagram chats in the PMS Inbox. No reply box; a bar says
// who answers, with Take over and Open in Instagram.
const TEAM_UNTIL = "2026-09-11T08:12:00.000Z";

const instagramThread = {
  ...pmsWebInboxThread,
  channel: "instagram",
  providerChannel: null,
  guest: { displayName: "@sunny.traveller" },
  conversationContext: { state: "unlinked", bookingId: null, sourceReference: null },
  lastMessage: {
    preview: "Do you have a room for two in May?",
    at: "2026-09-04T08:12:00.000Z",
    hasAttachments: false,
  },
  replyRoute: {
    state: "held",
    channel: null,
    providerChannel: null,
    reasonCode: "reply_in_instagram",
  },
  concierge: {
    answering: "concierge" as "concierge" | "team" | "off",
    teamActiveUntil: null as string | null,
    guestUsername: "sunny.traveller" as string | null,
    accountUsername: "alpine.hotel",
    checkGuest: false,
  },
};

const message = (
  id: string,
  direction: "inbound" | "outbound",
  sender: { type: string; name: string | null },
  text: string,
  minute: number,
) => ({
  kind: "message",
  message: {
    id,
    direction,
    sender,
    text,
    occurredAt: `2026-09-04T08:${String(minute).padStart(2, "0")}:00.000Z`,
    readAt: null,
    attachments: [],
    delivery:
      direction === "outbound"
        ? { state: "sent", channel: "instagram", reasonCode: null, providerAcknowledgedAt: null }
        : null,
  },
});

const timeline = [
  message(
    "m_guest",
    "inbound",
    { type: "guest", name: null },
    "Do you have a room for two in May?",
    10,
  ),
  message(
    "m_concierge",
    "outbound",
    { type: "concierge", name: null },
    "Hi! I'm the automated booking assistant of Alpine Hotel.",
    11,
  ),
  message(
    "m_team",
    "outbound",
    { type: "property_user", name: null },
    "We'll check May for you.",
    12,
  ),
];

async function mockInstagramInbox(
  page: Page,
  permissions: string[],
  concierge: Partial<typeof instagramThread.concierge> = {},
) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: { membershipId: "membership_owner", roleKey: "hotel_manager", permissions },
    }),
  );
  let thread = {
    ...structuredClone(instagramThread),
    concierge: { ...instagramThread.concierge, ...concierge },
  };
  const listChannels: Array<string | null> = [];
  const takeOvers: unknown[] = [];
  const base = `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads`;
  await page.route("**/messaging/threads**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path === base) {
      listChannels.push(new URL(request.url()).searchParams.get("channel"));
      return route.fulfill({
        json: { contractVersion: "native-guest-inbox.v2", items: [thread], nextCursor: null },
      });
    }
    if (request.method() === "GET" && path === `${base}/${thread.id}`)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          thread,
          availableProviderActions: [],
          providerActions: [],
          timeline,
          previousCursor: null,
        },
      });
    if (request.method() === "POST" && path === `${base}/${thread.id}/concierge/take-over`) {
      takeOvers.push(request.postDataJSON());
      thread = {
        ...thread,
        concierge: { ...thread.concierge, answering: "team", teamActiveUntil: TEAM_UNTIL },
      };
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: thread.id,
          teamActiveUntil: TEAM_UNTIL,
        },
      });
    }
    return route.fallback();
  });
  return { listChannels, takeOvers };
}

for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
]) {
  test(`an Instagram chat shows who answers, has no reply box, and the team can take it over at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { listChannels, takeOvers } = await mockInstagramInbox(page, [
      "pms.inbox.read",
      "pms.inbox.reply",
    ]);
    await page.goto("/inbox");

    const row = page.getByRole("button", { name: /@sunny\.traveller, Instagram/ });
    await expect(row).toBeVisible();
    await expect(row.getByText("Concierge", { exact: true })).toBeVisible();

    await page.getByRole("combobox", { name: "Channel" }).selectOption("instagram");
    await expect.poll(() => listChannels.at(-1)).toBe("instagram");

    await row.click();
    await expect(page.getByText("to @alpine.hotel")).toBeVisible();
    await expect(page.getByText("Concierge · automatic")).toBeVisible();
    await expect(page.getByText("Your team · in Instagram")).toBeVisible();
    await expect(
      page.getByText("@sunny.traveller", { exact: true }).filter({ visible: true }).last(),
    ).toBeVisible();

    await expect(
      page.getByText("Concierge answers this chat. Reply to the guest in Instagram."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open in Instagram" })).toHaveAttribute(
      "href",
      "https://www.instagram.com/sunny.traveller/",
    );

    await page.getByRole("button", { name: "Take over", exact: true }).click();
    await expect(
      page.getByText(/^Your team has this chat\. Concierge stays quiet here until .+\.$/),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Take over", exact: true })).toHaveCount(0);
    expect(takeOvers).toEqual([{}]);

    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(viewport.width);
  });
}

for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
]) {
  test(`a chat Concierge asked for dates says to check the guest isn't staying, until it's taken over, at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mockInstagramInbox(page, ["pms.inbox.read", "pms.inbox.reply"], { checkGuest: true });
    await page.goto("/inbox");

    const row = page.getByRole("button", { name: /@sunny\.traveller, Instagram/ });
    await expect(row.getByText("Check guest", { exact: true })).toBeVisible();
    await expect(row.getByText("Concierge", { exact: true })).toHaveCount(0);

    await row.click();
    const line = page.getByText(
      "Concierge asked for dates. Check this isn't a guest who's already staying.",
    );
    await expect(line).toBeVisible();
    await page.getByRole("button", { name: "Take over", exact: true }).click();
    await expect(line).toHaveCount(0);

    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(viewport.width);
  });
}

test("staff without reply access see who answers but can't take the chat over", async ({
  page,
}) => {
  await mockInstagramInbox(page, ["pms.inbox.read"]);
  // The Inbox learns it can't reply from the quick replies read (403 missing_permission).
  await page.route("**/messaging/quick-replies**", (route) =>
    route.fulfill({
      status: 403,
      json: {
        error: {
          code: "missing_permission",
          message: "Missing required PMS Inbox reply permission.",
          requestId: "request-read-only",
        },
      },
    }),
  );
  await page.goto("/inbox");
  await page.getByRole("button", { name: /@sunny\.traveller, Instagram/ }).click();
  await expect(
    page.getByText("Concierge answers this chat. Reply to the guest in Instagram."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Take over", exact: true })).toHaveCount(0);
});

test("without the guest's username, Open in Instagram opens the hotel's Instagram messages", async ({
  page,
}) => {
  await mockInstagramInbox(page, ["pms.inbox.read", "pms.inbox.reply"], { guestUsername: null });
  await page.goto("/inbox");
  await page.getByRole("button", { name: /@sunny\.traveller, Instagram/ }).click();
  await expect(page.getByRole("link", { name: "Open in Instagram" })).toHaveAttribute(
    "href",
    "https://www.instagram.com/direct/inbox/",
  );
});
