import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  PMS_WEB_RESERVATION_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
  pmsWebInboxThread,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2650 part 3 (decision 278): a long message the hotel sent in Booking.com folds to one line
// (B1), a strip above the reply box says when no reply is needed (C1), the reply box says where the
// reply goes and hides the AI buttons that aren't on yet (E1), and the guest panel shows the stay,
// its payment and the check-in staff note (H1, read-only); on a phone it is a sheet from the bottom.
const NOW = new Date("2026-12-11T10:00:00.000Z"); // 11:00 at the hotel (Europe/Berlin)
// The browser is five hours behind the hotel, so stay days and hotel times are told apart.
test.use({ timezoneId: "America/New_York" });

const LENA = "eeeeeeee-0000-4000-8000-000000000003";
const CHECK_IN_DETAILS = [
  "Check-in details for your stay at Alpenrose Munich",
  "",
  "Check-in is from 15:00 at the reception on the ground floor.",
  "Parking is free in the courtyard behind the hotel.",
  "Breakfast is served from 7:00 to 10:30.",
  "We look forward to welcoming you!",
].join("\n");
const STAFF_NOTE = "Vegetarian breakfast. Asked for a late check-out.";
const EARLIER_REPLY = [
  "Dear Lena,",
  "",
  "Thank you for your booking.",
  "We have noted your arrival time.",
  "Please let us know if you need a taxi.",
  "Kind regards, the front desk",
].join("\n");
const sentDelivery = (origin: "channel" | "unknown") => ({
  state: "sent",
  channel: "ota",
  reasonCode: null,
  providerAcknowledgedAt: null,
  origin,
});

const lena = {
  ...structuredClone(pmsWebInboxThread),
  id: LENA,
  unreadCount: 0,
  guest: { displayName: "Lena Hoffmann", email: "lena@example.test", phone: null },
  activityAt: "2026-12-09T10:00:00.000Z",
  replyDraftWaiting: false,
  conversationContext: {
    state: "linked",
    bookingId: PMS_WEB_RESERVATION_ID,
    reference: "BK-2026-12-06",
    stay: {
      checkIn: "2026-12-06",
      checkOut: "2026-12-09",
      nights: 3,
      adults: 2,
      children: 0,
      roomCount: 1,
      roomName: "Studio 1",
      roomNumber: null,
      status: "confirmed",
    },
  },
  lastMessage: {
    preview: "Thank you so much, we had a lovely stay!",
    at: "2026-12-09T10:00:00.000Z",
    hasAttachments: false,
    direction: "inbound",
    undelivered: false,
  },
};

const message = (id: string, patch: Record<string, unknown>) => ({
  kind: "message",
  message: {
    id,
    readAt: "2026-12-09T11:00:00.000Z",
    attachments: [],
    delivery: null,
    ...patch,
  },
});

async function openLena(page: Page) {
  const thread = structuredClone(lena);
  const commands: string[] = [];
  // The guest panel's booking read, counted: it waits until the panel shows.
  let panelReads = 0;
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      new URL(request.url()).pathname.endsWith(`/reservations/${PMS_WEB_RESERVATION_ID}`)
    )
      panelReads += 1;
  });
  await page.clock.setFixedTime(NOW);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await page.route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "pms-owner-membership",
        roleKey: "hotel_owner",
        permissions: [
          "pms.dashboard.read",
          "pms.inbox.read",
          "pms.inbox.reply",
          "hotel_catalog.setup.read",
          "pms.reservation.read",
        ],
      },
    }),
  );
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations/${PMS_WEB_RESERVATION_ID}/guest-registrations`,
    (route) =>
      route.fulfill({
        json: {
          guestBookingId: PMS_WEB_RESERVATION_ID,
          canReadIdentity: true,
          guests: [
            {
              guestId: "guest-lena",
              role: "booker",
              assignmentId: null,
              dateOfBirth: null,
              documentType: null,
              documentNumber: null,
              gender: null,
              staffNotes: STAFF_NOTE,
              filledFields: ["staffNotes"],
              updatedAt: "2026-12-06T15:10:00.000Z",
            },
          ],
        },
      }),
  );
  const base = `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads`;
  await page.route("**/messaging/threads**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === base)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          items: thread.attentionState === url.searchParams.get("attentionState") ? [thread] : [],
          nextCursor: null,
        },
      });
    const [threadId, action] = url.pathname.slice(base.length + 1).split("/");
    if (threadId !== LENA) return route.fallback();
    if (request.method() === "GET" && !action)
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          thread,
          availableProviderActions: [],
          providerActions: [],
          timeline: [
            // From before vayada held the hotel's connection: it may be an old vayada reply, so the
            // API can't say where it was written and it shows in full.
            message("m_history", {
              direction: "outbound",
              sender: { type: "property_user", name: null },
              text: EARLIER_REPLY,
              occurredAt: "2026-12-01T09:00:00.000Z",
              delivery: sentDelivery("unknown"),
            }),
            // Booking.com's automatic message, written in the channel's own tools (#4537).
            message("m_auto", {
              direction: "outbound",
              sender: { type: "property_user", name: null },
              text: CHECK_IN_DETAILS,
              occurredAt: "2026-12-05T09:00:00.000Z",
              delivery: sentDelivery("channel"),
            }),
            message("m_thanks", {
              direction: "inbound",
              sender: { type: "guest", name: null },
              text: thread.lastMessage.preview,
              occurredAt: thread.lastMessage.at,
            }),
          ],
          previousCursor: null,
          replyDraft: null,
        },
      });
    if (request.method() === "POST" && action === "done") {
      commands.push(action);
      thread.attentionState = "done";
      thread.version += 1;
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId,
          attentionState: "done",
          followUpAt: null,
          threadVersion: thread.version,
        },
      });
    }
    return route.fallback();
  });
  await page.goto(`/inbox?thread=${LENA}`);
  await expect(page.getByRole("heading", { level: 2, name: "Lena Hoffmann" })).toBeVisible();
  return { commands, panelReads: () => panelReads };
}

const inViewport = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= window.innerWidth + 0.5;
  });

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
]) {
  test(`folds Booking.com's message, hints no reply is needed, and shows the guest panel at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await page.setViewportSize(viewport);
    const { panelReads } = await openLena(page);

    // B1: one line with where it was sent; the rest on request. A message the API can't place
    // stays in full.
    await expect(
      page.locator("article").filter({ hasText: "Please let us know if you need a taxi." }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Show full message" })).toHaveCount(1);
    const folded = page.locator("article").filter({ hasText: "Sent in Booking.com" });
    await expect(folded).toContainText("Check-in details for your stay at Alpenrose Munich");
    await expect(folded.getByText(/Parking is free/)).toHaveCount(0);
    const more = folded.getByRole("button", { name: "Show full message" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(folded.getByText(/Parking is free in the courtyard/)).toBeVisible();
    await expect(folded.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // C1: the guest only said thanks after the stay.
    await expect(
      page.getByText("No reply needed: the guest said thanks and the stay ended on Dec 9."),
    ).toBeVisible();

    // The reply box says where the reply goes; the AI buttons that answer "unavailable" are gone.
    await expect(page.getByText("Reply via", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Reply", exact: true })).toHaveAttribute(
      "placeholder",
      "Write a reply to Lena… (/ for templates)",
    );
    for (const name of ["Draft reply", "Translate draft", "Summarize", "Translate"])
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    expect(await inViewport(page, "Send")).toBe(true);
    expect(await inViewport(page, "Templates")).toBe(true);

    // The guest panel: beside the conversation from 1280px; below that it opens on request (and
    // reads the booking only then): a side panel on a tablet, a sheet from the bottom on a phone.
    let panel = page.locator("aside");
    if (viewport.width < 1280) {
      expect(panelReads()).toBe(0);
      await page.getByRole("button", { name: "Guest & stay" }).click();
      panel = page.getByRole("dialog", { name: "Guest and stay" }) as never;
      const box = await panel.boundingBox();
      if (viewport.width < 768) {
        expect(box?.width).toBe(viewport.width);
        expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(viewport.height);
      } else {
        expect(box?.width).toBeLessThanOrEqual(400);
        expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBe(viewport.width);
      }
    }
    const stay = panel.getByRole("region", { name: "Stay" });
    await expect(stay).toContainText("Checked out");
    await expect(stay).toContainText("Sun, Dec 6");
    await expect(stay).toContainText("Wed, Dec 9");
    await expect(stay).toContainText("3 nights");
    await expect(stay).toContainText("2 adults");
    await expect(stay).toContainText("Payment");
    await expect(stay).toContainText("€360 outstanding");
    await expect(stay).toContainText("BK-2026-12-06");
    const note = panel.getByRole("region", { name: "Team note" });
    await expect(note).toContainText(STAFF_NOTE);
    await expect(note.getByRole("link", { name: "Edit at check-in" })).toHaveAttribute(
      "href",
      `/check-in/${PMS_WEB_RESERVATION_ID}`,
    );
    expect(panelReads()).toBe(1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("conversation.png") });
    await assertHealthy();
  });
}

test("the reply box: / opens the templates, the Internal note switch, Mark done in the strip", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { commands } = await openLena(page);

  const reply = page.getByRole("textbox", { name: "Reply", exact: true });
  await reply.focus();
  await page.keyboard.press("/");
  await expect(page.getByRole("button", { name: /Early arrival/ })).toBeFocused();
  await expect(reply).toHaveValue("");
  // Closing them goes back to the reply box: typing goes on there, and E never marks it done.
  await page.keyboard.press("Escape");
  await expect(reply).toBeFocused();
  await page.keyboard.type("e");
  await expect(reply).toHaveValue("e");
  expect(commands).toEqual([]);
  // A template picked with the keyboard lands in the box, with the box focused.
  await reply.fill("");
  await page.keyboard.press("/");
  await expect(page.getByRole("button", { name: /Early arrival/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reply).toHaveValue(
    "Early check-in is subject to availability. We will let you know.",
  );
  await expect(reply).toBeFocused();
  await reply.fill("");

  const noteSwitch = page.getByRole("switch", { name: "Internal note" });
  await expect(noteSwitch).toHaveAttribute("aria-checked", "false");
  await noteSwitch.click();
  await expect(noteSwitch).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Only your team sees this")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add note" })).toBeVisible();
  // The strip belongs to replies.
  await expect(page.getByText(/^No reply needed:/)).toHaveCount(0);
  await noteSwitch.click();

  const strip = page.locator("div").filter({ hasText: /^No reply needed:.*Mark done$/ });
  await strip.getByRole("button", { name: "Mark done" }).click();
  await expect.poll(() => commands).toEqual(["done"]);
  await expect(page.getByRole("status").filter({ hasText: "marked done" })).toHaveText(
    /Lena Hoffmann marked done\./,
  );
  await assertHealthy();
});

test("copies the booking number", async ({ page, context }, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLena(page);
  await page.locator("aside").getByRole("button", { name: "Copy booking number" }).click();
  await expect(page.locator("aside").getByText("Booking number copied")).toBeAttached();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("BK-2026-12-06");
  await assertHealthy();
});
