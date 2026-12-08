import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
} from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";
import { fulfillCorsPreflight } from "../support/cors";
import {
  chatView,
  roomBlockAction,
  routeAssistant,
  type UndoView,
} from "../support/assistantMocks";

// VAY-2559 (decision 254): Undo for AI changes. One tap, it runs at once; the change card gets an
// Undo row, and Settings › AI changes lists what AI did or asked to do, with Undo. Once undone,
// Redo (the Undo of the undo, once). TEST ONLY data: no real hotel or guest.
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const ids = (n: number) => `${String(n).padStart(8, "0")}-7a8b-4c9d-8e0f-1a2b3c4d5e6f`;
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const now = () => new Date().toISOString();
const inSevenDays = () => minutesFromNow(7 * 24 * 60);
const available = (): UndoView => ({ state: "available", until: inSevenDays(), undoneAt: null });
const undone = (): UndoView => ({ state: "undone", until: null, undoneAt: now() });

const shot = (page: Page, testInfo: TestInfo, name: string) =>
  page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });

async function signedIn(page: Page) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
}

/** A chat whose turn asked to block room 12, waiting for the person's Yes. */
async function openChat(page: Page, conversationId: string) {
  await signedIn(page);
  await page.addInitScript(
    ({ key, conversationId }) => {
      window.sessionStorage.setItem(key, conversationId);
      window.sessionStorage.setItem("vayada.assistant.open.pms", "1");
    },
    { key: `vayada.assistant.pms.${PMS_WEB_PROPERTY_ID}`, conversationId },
  );
}

const waitingChat = (id: string, pendingActionId: string) =>
  chatView(id, [
    {
      question: "Block room 12 from the 12th to the 14th, the shower needs fixing.",
      tools: [{ name: "room_block_create", result: "ok", pendingActionId }],
      answer: "Room 12 is free on those nights. Tap Yes if the details are right.",
      status: "waiting_for_answer",
    },
  ]);

for (const [name, viewport] of [
  ["laptop", DESKTOP],
  ["phone", PHONE],
] as const) {
  test(`the done card has Undo: one tap undoes it at once (${name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const healthy = watchPageHealth(page, testInfo);
    const id = ids(name === "laptop" ? 1 : 2);
    await openChat(page, `c-undo-${name}`);
    const seen = await routeAssistant(page, {
      chats: [waitingChat(`c-undo-${name}`, id)],
      pendingActions: { [id]: roomBlockAction(id, minutesFromNow(15)) },
      onAnswer: () => ({
        view: roomBlockAction(id, minutesFromNow(15), {
          state: "done",
          answerBy: null,
          answeredAt: now(),
          finishedAt: now(),
          cardSha256: null,
        }),
      }),
      undo: { [id]: available() },
      onUndo: () => ({ undo: undone() }),
    });
    await page.goto("/dashboard");
    // A panel beside the page on a laptop, a sheet over it on a phone.
    const panel = page.getByRole(name === "phone" ? "dialog" : "complementary", {
      name: "Assistant",
    });
    await panel.getByRole("button", { name: "Yes, block room 12" }).click();

    const done = panel.getByRole("region", { name: "Done" });
    await expect(done.getByText("Blocked room 12 for 3 nights")).toBeVisible();
    // Every change still asks first: the card says the person said yes.
    await expect(done.getByText(/You said yes at \d\d:\d\d\./)).toBeVisible();
    await expect(done.getByText(/^until \w{3} \d{1,2} \w{3}, \d\d:\d\d$/)).toBeVisible();
    // A block changes what can be booked (VAY-2642): bookings made meanwhile stay.
    await expect(
      done.getByText("Undo can't take back bookings made on booking sites in the meantime."),
    ).toBeVisible();
    await shot(page, testInfo, `undo-card-${name}`);

    // One tap: no "Are you sure?".
    await done.getByRole("button", { name: "Undo" }).click();
    const back = panel.getByRole("region", { name: "Undone" });
    await expect(back.getByText("Blocked room 12 for 3 nights")).toBeVisible();
    await expect(
      back.getByText(/Undone at \d\d:\d\d\. It's back to how it was before the AI changed it\./),
    ).toBeVisible();
    await expect(back.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(back.getByText(/^Undo can't take back bookings/)).toHaveCount(0);
    expect(seen.undos).toEqual([{ id, body: {} }]);
    await shot(page, testInfo, `undone-card-${name}`);
    await healthy();
  });
}

test("an undone card has Redo: one tap puts the AI's change back, once", async ({
  page,
}, testInfo) => {
  await page.setViewportSize(DESKTOP);
  const healthy = watchPageHealth(page, testInfo);
  const id = ids(4);
  await openChat(page, "c-redo");
  const seen = await routeAssistant(page, {
    chats: [waitingChat("c-redo", id)],
    pendingActions: { [id]: roomBlockAction(id, minutesFromNow(15)) },
    onAnswer: () => ({
      view: roomBlockAction(id, minutesFromNow(15), {
        state: "done",
        answerBy: null,
        answeredAt: now(),
        finishedAt: now(),
        cardSha256: null,
      }),
    }),
    undo: { [id]: available() },
    onUndo: () => ({ undo: { ...undone(), redo: available() } }),
    onRedo: () => ({ undo: { ...undone(), redo: undone() } }),
  });
  await page.goto("/dashboard");
  const panel = page.getByRole("complementary", { name: "Assistant" });
  await panel.getByRole("button", { name: "Yes, block room 12" }).click();
  await panel.getByRole("region", { name: "Done" }).getByRole("button", { name: "Undo" }).click();
  const back = panel.getByRole("region", { name: "Undone" });
  await expect(back.getByText(/^until \w{3} \d{1,2} \w{3}, \d\d:\d\d$/)).toBeVisible();
  await shot(page, testInfo, "redo-card");

  // One tap: the block is made again, and nothing can be undone or redone after.
  await back.getByRole("button", { name: "Redo" }).click();
  const redone = panel.getByRole("region", { name: "Redone" });
  await expect(redone.getByText("Blocked room 12 for 3 nights")).toBeVisible();
  await expect(redone.getByText(/Redone at \d\d:\d\d\. The AI's change is back\./)).toBeVisible();
  await expect(redone.getByRole("button", { name: /Undo|Redo/ })).toHaveCount(0);
  expect(seen.undos).toEqual([{ id, body: {} }]);
  expect(seen.redos).toEqual([{ id, body: {} }]);
  await shot(page, testInfo, "redone-card");
  await healthy();
});

test("a card says why Undo didn't change anything, and keeps Undo while it can be pressed", async ({
  page,
}, testInfo) => {
  const healthy = watchPageHealth(page, testInfo);
  const id = ids(3);
  await openChat(page, "c-undo-changed");
  const seen = await routeAssistant(page, {
    chats: [waitingChat("c-undo-changed", id)],
    pendingActions: { [id]: roomBlockAction(id, minutesFromNow(15)) },
    onAnswer: () => ({
      view: roomBlockAction(id, minutesFromNow(15), {
        state: "done",
        answerBy: null,
        answeredAt: now(),
        finishedAt: now(),
        cardSha256: null,
      }),
    }),
    undo: { [id]: available() },
    // Someone changed the block since: the API refuses the undo, and it stays as they left it.
    onUndo: () => ({ undo: { state: "changed", until: inSevenDays(), undoneAt: null } }),
  });
  await page.goto("/dashboard");
  const panel = page.getByRole("complementary", { name: "Assistant" });
  await panel.getByRole("button", { name: "Yes, block room 12" }).click();
  const done = panel.getByRole("region", { name: "Done" });
  await done.getByRole("button", { name: "Undo" }).click();
  await expect(
    done.getByText(
      "Not undone. Someone changed this after the AI did, so vayada left it as they set it.",
    ),
  ).toBeVisible();
  await expect(done.getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(seen.undos).toHaveLength(1);
  await shot(page, testInfo, "undo-changed-since");
  await healthy();
});

test("a card says when vayada can't tell whether Undo went through, and offers no second Undo", async ({
  page,
}, testInfo) => {
  const healthy = watchPageHealth(page, testInfo);
  const id = ids(4);
  await openChat(page, "c-undo-unsure");
  const seen = await routeAssistant(page, {
    chats: [waitingChat("c-undo-unsure", id)],
    pendingActions: { [id]: roomBlockAction(id, minutesFromNow(15)) },
    onAnswer: () => ({
      view: roomBlockAction(id, minutesFromNow(15), {
        state: "done",
        answerBy: null,
        answeredAt: now(),
        finishedAt: now(),
        cardSha256: null,
      }),
    }),
    undo: { [id]: available() },
    // vayada tried several times and can't tell: a second undo could do it twice (VAY-2559 review).
    onUndo: () => ({ undo: { state: "unsure", until: null, undoneAt: null } }),
  });
  await page.goto("/dashboard");
  const panel = page.getByRole("complementary", { name: "Assistant" });
  await panel.getByRole("button", { name: "Yes, block room 12" }).click();
  const done = panel.getByRole("region", { name: "Done" });
  await done.getByRole("button", { name: "Undo" }).click();
  await expect(
    done.getByText(
      "vayada can't tell whether this was undone. Check it in vayada and change it there if needed.",
    ),
  ).toBeVisible();
  await expect(done.getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(seen.undos).toHaveLength(1);
  await shot(page, testInfo, "undo-unsure");
  await healthy();
});

/** Settings › AI changes as the owner sees it: the hotel's changes, everyone's, newest first. */
const list = () => [
  {
    id: ids(14),
    state: "needs_answer",
    surface: "in_app",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-marco",
    userName: "Marco Test",
    appName: null,
    action: "booking_room_move",
    createdAt: minutesFromNow(-5),
    answerBy: minutesFromNow(10),
    finishedAt: null,
    title: "Move booking TEST-1043 to room 14",
    undo: null,
    mine: false,
  },
  {
    id: ids(11),
    state: "done",
    surface: "in_app",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-owner",
    userName: "Owner Test",
    appName: null,
    action: "room_block_create",
    createdAt: minutesFromNow(-20),
    answerBy: null,
    finishedAt: minutesFromNow(-19),
    title: "Blocked room 12 for 3 nights",
    undo: available(),
    mine: true,
  },
  {
    id: ids(12),
    state: "done",
    surface: "mcp",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-anna",
    userName: "Anna Test",
    appName: "Claude",
    action: "thread_mark_done",
    createdAt: minutesFromNow(-45),
    answerBy: null,
    finishedAt: minutesFromNow(-44),
    title: "Marked the chat with booking TEST-1041 as done",
    undo: available(),
    mine: false,
  },
  {
    id: ids(13),
    state: "done",
    surface: "mcp",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-owner",
    userName: "Owner Test",
    appName: "ChatGPT",
    action: "room_status_set",
    createdAt: minutesFromNow(-60),
    answerBy: null,
    finishedAt: minutesFromNow(-59),
    title: "Set room 7 to available",
    undo: { state: "undone", until: null, undoneAt: minutesFromNow(-50), redo: available() },
    mine: true,
  },
  {
    id: ids(15),
    state: "done",
    surface: "in_app",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-owner",
    userName: "Owner Test",
    appName: null,
    action: "booking_note_add",
    createdAt: minutesFromNow(-8 * 24 * 60),
    answerBy: null,
    finishedAt: minutesFromNow(-8 * 24 * 60),
    title: "Added a private note to booking TEST-1038",
    undo: { state: "too_late", until: null, undoneAt: null },
    mine: true,
  },
  {
    id: ids(16),
    state: "declined",
    surface: "mcp",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-owner",
    userName: "Owner Test",
    appName: "Claude",
    action: "room_block_create",
    createdAt: minutesFromNow(-9 * 24 * 60),
    answerBy: null,
    finishedAt: minutesFromNow(-9 * 24 * 60),
    title: "Block room 3 on 24 Dec",
    undo: null,
    mine: true,
  },
];

/** The list route: everyone's rows, narrowed as asked. */
async function routeList(page: Page) {
  const asked: URL[] = [];
  await page.route(/\/api\/ai\/changes(\?|$)/, (route) => {
    if (route.request().method() === "OPTIONS") return fulfillCorsPreflight(route);
    const url = new URL(route.request().url());
    asked.push(url);
    let items = list();
    if (url.searchParams.get("mine") === "true") items = items.filter((item) => item.mine);
    if (url.searchParams.get("show") === "undoable")
      items = items.filter((item) => item.undo?.state === "available");
    if (url.searchParams.get("show") === "waiting")
      items = items.filter((item) => item.state === "needs_answer");
    if (url.searchParams.get("limit") === "1") items = items.slice(0, 1);
    return route.fulfill({ json: { items, nextCursor: null, owner: true } });
  });
  return asked;
}

test("Settings has an AI changes card while AI changes are on", async ({ page }, testInfo) => {
  const healthy = watchPageHealth(page, testInfo);
  await signedIn(page);
  await routeList(page);
  await page.goto("/settings");
  const card = page.getByRole("main").getByRole("link", { name: /^AI changes/ });
  await expect(card).toContainText("What AI did or asked to do, with Undo.");
  await card.click();
  await expect(page).toHaveURL(/\/settings\/ai-changes$/);
  await expect(page.getByRole("heading", { level: 1, name: "AI changes" })).toBeVisible();
  await healthy();
});

test("the owner's list: everyone's changes, filters, and Undo on a staff member's change", async ({
  page,
}, testInfo) => {
  const healthy = watchPageHealth(page, testInfo);
  await signedIn(page);
  const asked = await routeList(page);
  const seen = await routeAssistant(page, {
    onUndo: () => ({ undo: undone() }),
    onRedo: () => ({ undo: { ...undone(), redo: undone() } }),
  });
  await page.goto("/settings/ai-changes");
  await expect(page.getByRole("heading", { level: 1, name: "AI changes" })).toBeVisible();
  await expect(
    page.getByText("Undo works for 7 days, or until the nights have passed."),
  ).toBeVisible();
  const table = page.getByRole("table");
  const row = (title: string) => table.getByRole("row").filter({ hasText: title });
  await expect(row("Blocked room 12 for 3 nights")).toContainText("You");
  await expect(row("Blocked room 12 for 3 nights")).toContainText("Ask AI");
  await expect(row("Marked the chat with booking TEST-1041 as done")).toContainText("Anna Test");
  await expect(row("Marked the chat with booking TEST-1041 as done")).toContainText("Claude");
  await expect(row("Set room 7 to available")).toContainText(/Undone \d\d:\d\d/);
  await expect(row("Move booking TEST-1043 to room 14")).toContainText(
    "Only Marco Test can answer",
  );
  await expect(row("Added a private note to booking TEST-1038")).toContainText("Too late to undo");
  await expect(row("Block room 3 on 24 Dec")).toContainText("Not done: you said no");
  expect(asked.at(-1)!.searchParams.get("propertyId")).toBe(PMS_WEB_PROPERTY_ID);
  await shot(page, testInfo, "ai-changes-laptop");

  // The owner may undo Anna's change (decision 254), one tap.
  const anna = row("Marked the chat with booking TEST-1041 as done");
  await anna.getByRole("button", { name: "Undo" }).click();
  await expect(anna).toContainText(/Undone \d\d:\d\d/);
  await expect(anna.getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(seen.undos).toEqual([{ id: ids(12), body: {} }]);

  // An undone change: Redo, one tap, once.
  const room7 = row("Set room 7 to available");
  await room7.getByRole("button", { name: "Redo" }).click();
  await expect(room7).toContainText(/Redone \d\d:\d\d/);
  await expect(room7.getByRole("button", { name: /Undo|Redo/ })).toHaveCount(0);
  expect(seen.redos).toEqual([{ id: ids(13), body: {} }]);

  await page.getByRole("button", { name: "Can be undone" }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  expect(asked.at(-1)!.searchParams.get("show")).toBe("undoable");
  await page.getByRole("button", { name: "Only mine" }).click();
  await expect(row("Marked the chat with booking TEST-1041 as done")).toHaveCount(0);
  expect(asked.at(-1)!.searchParams.get("mine")).toBe("true");
  await healthy();
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  test("the list stacks each change with its Undo", async ({ page }, testInfo) => {
    const healthy = watchPageHealth(page, testInfo);
    await signedIn(page);
    await routeList(page);
    await page.goto("/settings/ai-changes");
    const first = page.getByRole("listitem").filter({ hasText: "Blocked room 12 for 3 nights" });
    await expect(first).toContainText(/(Today|Yesterday) \d\d:\d\d · You · Ask AI/);
    await expect(first.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Waiting", exact: true })).toBeVisible();
    // No sideways scrolling at phone width.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await shot(page, testInfo, "ai-changes-phone");
    await healthy();
  });
});
