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
  routeAssistant,
  type PendingActionView,
  type UndoView,
} from "../support/assistantMocks";

// VAY-2641 (decision 273): bigger AI price changes with Undo. The card shows every price with
// same-price nights on one row (table B), one room type open at a time; Undo puts back the
// prices the change set, says how many came back and lists the ones someone changed since; at a
// hotel that confirms charges with each save, the line under Undo is the statement the tap gives.
// Prices have no Redo. TEST ONLY data: no real hotel or guest.
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const ids = (n: number) => `${String(n).padStart(8, "0")}-7a8b-4c9d-8e0f-2a2b3c4d5e6f`;
const DELUXE = "d1000000-0000-4000-8000-000000000001";
const TWIN = "d1000000-0000-4000-8000-000000000002";
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const now = () => new Date().toISOString();
const inSevenDays = () => minutesFromNow(7 * 24 * 60);

const shot = (page: Page, testInfo: TestInfo, name: string) =>
  page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });

const day = (n: number) =>
  new Date(Date.UTC(2027, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
const move = (from: number, to: number) => ({
  fromMinor: String(Math.round(from * 100)),
  toMinor: String(Math.round(to * 100)),
});

/** 21 nights from Fri 1 Jan 2027: weekends dearer; two nights with an own price stay. */
function rows(weekday: number, weekend: number, ownFrom?: number) {
  return Array.from({ length: 21 }, (_, n) => {
    const date = day(n);
    if (ownFrom !== undefined && (n === ownFrom || n === ownFrom + 1)) {
      return {
        date,
        cells: [
          { kept: "own_price", priceMinor: "19900" },
          { kept: "own_price", priceMinor: "17910" },
        ],
      };
    }
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const base = dow === 5 || dow === 6 ? weekend : weekday;
    const raised = Math.round(base * 1.08);
    return { date, cells: [move(base, raised), move(base * 0.9, raised * 0.9)] };
  });
}

function pricesAction(id: string, changes: Partial<PendingActionView> = {}): PendingActionView {
  return {
    id,
    state: "needs_answer",
    surface: "in_app",
    client: "in_app_assistant",
    propertyId: PMS_WEB_PROPERTY_ID,
    action: "prices_change@1",
    answerBy: minutesFromNow(15),
    answeredAt: null,
    finishedAt: null,
    card: {
      question: "Raise prices 8% for Fri 1 Jan – Thu 21 Jan 2027?",
      doneTitle: "Raised 80 prices by 8% for Fri 1 Jan – Thu 21 Jan 2027",
      yesLabel: "Yes, change 80 prices",
      details: [
        { label: "Rooms", value: "Deluxe Double and Twin" },
        { label: "Rates", value: "Flexible, and Non-refundable (follows Flexible, 10% less)" },
        { label: "Nights", value: "Fri 1 Jan – Thu 21 Jan 2027, every day (21 nights)" },
        { label: "Change", value: "+8%, rounded to whole euros" },
        { label: "Prices", value: "80 prices change · 4 stay as they are" },
      ],
      effects: [
        "If channels are connected, they get the new prices.",
        "Guests who already booked keep the price they booked.",
        "Each new price becomes its night's own price, so a later price change for these nights leaves it as it is.",
        "By saying yes, you confirm these prices include all mandatory taxes and fees.",
        "Undo puts back the prices this change set, for 7 days. Prices have no Redo.",
      ],
      priceTable: {
        currency: "EUR",
        scale: 2,
        rooms: [
          {
            name: "Deluxe Double",
            rates: ["Flexible", "Non-refundable"],
            rows: rows(140, 170, 12),
          },
          { name: "Twin", rates: ["Flexible", "Non-refundable"], rows: rows(120, 150) },
        ],
      },
    },
    cardSha256: "b".repeat(64),
    ...changes,
  };
}

const done = (id: string) =>
  pricesAction(id, {
    state: "done",
    answerBy: null,
    answeredAt: now(),
    finishedAt: now(),
    cardSha256: null,
  });

/** Undo at a hotel that confirms charges with each save: the tap is the statement. */
const statementUndo = (): UndoView => ({
  state: "available",
  until: inSevenDays(),
  undoneAt: null,
  what: "prices",
  chargesStatement: true,
});
/** Undone, 2 of its prices changed since by a person: they stay. */
const undoneSome = (): UndoView => ({
  state: "undone",
  until: null,
  undoneAt: now(),
  what: "prices",
  redo: null,
  prices: {
    restored: 78,
    kept: 2,
    currency: "EUR",
    scale: 2,
    keptCells: [
      { roomTypeId: TWIN, offerId: "flex", date: "2027-01-09", kind: "price", nowMinor: "16000" },
      { roomTypeId: DELUXE, offerId: "flex", date: "2027-01-15", kind: "price", nowMinor: "9900" },
    ],
  },
});

async function signedIn(page: Page) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  // The room types the kept prices are named from.
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/room-types*`, (route) =>
    route.request().method() === "OPTIONS"
      ? fulfillCorsPreflight(route)
      : route.fulfill({
          json: {
            items: [
              {
                roomTypeId: DELUXE,
                name: "Deluxe Double",
                ratePlans: [{ ratePlanId: "flex", name: "Flexible", active: true }],
              },
              {
                roomTypeId: TWIN,
                name: "Twin",
                ratePlans: [{ ratePlanId: "flex", name: "Flexible", active: true }],
              },
            ],
          },
        }),
  );
}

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
      question: "Raise all prices by 8% for the first three weeks of January.",
      tools: [{ name: "prices_change", result: "ok", pendingActionId }],
      answer: "Here are the new prices. Tap Yes if they're right.",
      status: "waiting_for_answer",
    },
  ]);

for (const [name, viewport] of [
  ["laptop", DESKTOP],
  ["phone", PHONE],
] as const) {
  test(`a price change: same-price nights share a row, then Undo with the statement (${name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const healthy = watchPageHealth(page, testInfo);
    const id = ids(name === "laptop" ? 1 : 2);
    await openChat(page, `c-prices-${name}`);
    const seen = await routeAssistant(page, {
      chats: [waitingChat(`c-prices-${name}`, id)],
      pendingActions: { [id]: pricesAction(id) },
      onAnswer: () => ({ view: done(id) }),
      undo: { [id]: statementUndo() },
      onUndo: () => ({ undo: undoneSome() }),
    });
    await page.goto("/dashboard");
    const panel = page.getByRole(name === "phone" ? "dialog" : "complementary", {
      name: "Assistant",
    });
    const card = panel.getByRole("region", { name: "Needs your answer" });
    await card.getByRole("button", { name: "See all 84 prices" }).click();
    // One room type open at a time: the first; the other's header sums it up.
    const deluxe = card.getByRole("button", { name: /^Deluxe Double/ });
    const twin = card.getByRole("button", { name: /^Twin/ });
    await expect(deluxe).toHaveAttribute("aria-expanded", "true");
    await expect(twin).toHaveAttribute("aria-expanded", "false");
    await expect(deluxe).toContainText("Flexible €140–€170 → €151–€184");
    await expect(card.getByRole("table")).toHaveCount(1);
    // Same-price nights in a row share one row; every night is still there.
    const table = card.getByRole("table", { name: "Deluxe Double" });
    await expect(table.getByRole("rowheader", { name: "Fri 1 Jan – Sat 2 Jan (2)" })).toBeVisible();
    await expect(table.getByRole("rowheader", { name: "Sun 3 Jan – Thu 7 Jan (5)" })).toBeVisible();
    await expect(table.getByText("Own price, kept · €199 / €179.10")).toBeVisible();
    // The table sits below the panel's fold: bring its first room type to the top for the shot.
    await deluxe.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await shot(page, testInfo, `price-card-table-b-${name}`);
    // Opening the Twin closes the Deluxe Double.
    await twin.click();
    await expect(twin).toHaveAttribute("aria-expanded", "true");
    await expect(deluxe).toHaveAttribute("aria-expanded", "false");
    await expect(card.getByRole("table")).toHaveCount(1);

    await card.getByRole("button", { name: "Yes, change 80 prices" }).click();
    const doneCard = panel.getByRole("region", { name: "Done" });
    await expect(doneCard.getByText("Raised 80 prices by 8%", { exact: false })).toBeVisible();
    // The line under Undo is the statement the tap gives; then what Undo puts back.
    await expect(
      doneCard.getByText(
        "By undoing, you confirm these prices include all mandatory taxes and fees.",
      ),
    ).toBeVisible();
    await expect(
      doneCard.getByText(
        "Undo puts back the prices this change set. A price someone changed since stays as they set it. Guests who booked in the meantime keep the price they booked. Prices have no Redo.",
      ),
    ).toBeVisible();
    await shot(page, testInfo, `price-undo-statement-${name}`);

    await doneCard.getByRole("button", { name: "Undo" }).click();
    const back = panel.getByRole("region", { name: "Undone" });
    await expect(
      back.getByText(
        /^Undone at \d\d:\d\d\. 78 of 80 prices are back\. 2 that someone changed since stay as they set them\.$/,
      ),
    ).toBeVisible();
    expect(seen.undos).toEqual([{ id, body: { chargesStatement: true } }]);
    await back.getByRole("button", { name: "See the 2 that stay" }).click();
    const kept = back.getByRole("table");
    await expect(
      kept.getByRole("row", { name: /Twin\s*Flexible\s*Sat 9 Jan\s*€160/ }),
    ).toBeVisible();
    await expect(
      kept.getByRole("row", { name: /Deluxe Double\s*Flexible\s*Fri 15 Jan\s*€99/ }),
    ).toBeVisible();
    await expect(
      back.getByText("Prices have no Redo: ask the AI again if you still want this change."),
    ).toBeVisible();
    await expect(back.getByRole("button", { name: /Undo|Redo/ })).toHaveCount(0);
    // No sideways scrolling of the page.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await shot(page, testInfo, `price-undone-kept-${name}`);
    await healthy();
  });
}

test("Settings › AI changes: a price change's Undo gives the statement, and an undone one says how many stayed", async ({
  page,
}, testInfo) => {
  await page.setViewportSize(DESKTOP);
  const healthy = watchPageHealth(page, testInfo);
  await signedIn(page);
  const item = (n: number, undo: UndoView, minutes: number, appName: string) => ({
    id: ids(n),
    state: "done",
    surface: "mcp",
    propertyId: PMS_WEB_PROPERTY_ID,
    userId: "u-owner",
    userName: "Owner Test",
    appName,
    action: "prices_change",
    createdAt: minutesFromNow(minutes),
    answerBy: null,
    finishedAt: minutesFromNow(minutes + 1),
    title: "Raised 692 prices by 8% for Fri 1 Jan – Wed 31 Mar 2027",
    undo,
    mine: true,
  });
  await page.route(/\/api\/ai\/changes(\?|$)/, (route) =>
    route.request().method() === "OPTIONS"
      ? fulfillCorsPreflight(route)
      : route.fulfill({
          json: {
            items: [
              item(11, statementUndo(), -10, "ChatGPT"),
              item(
                12,
                { ...undoneSome(), prices: { ...undoneSome().prices!, restored: 680, kept: 12 } },
                -60,
                "Claude",
              ),
            ],
            nextCursor: null,
            owner: true,
          },
        }),
  );
  const seen = await routeAssistant(page, { onUndo: () => ({ undo: undoneSome() }) });
  await page.goto("/settings/ai-changes");
  const table = page.getByRole("table");
  const rows = table.getByRole("row").filter({ hasText: "Raised 692 prices" });
  await expect(rows).toHaveCount(2);
  const waiting = rows.filter({ hasText: "ChatGPT" });
  const undone = rows.filter({ hasText: "Claude" });
  await expect(
    waiting.getByText("By undoing, you confirm these prices include all mandatory taxes and fees."),
  ).toBeVisible();
  await expect(undone).toContainText(/Undone \d\d:\d\d/);
  await expect(undone).toContainText("12 stayed: changed since");
  await shot(page, testInfo, "price-undo-list");
  await waiting.getByRole("button", { name: "Undo" }).click();
  await expect(waiting).toContainText(/Undone \d\d:\d\d/);
  await expect(waiting).toContainText("2 stayed: changed since");
  expect(seen.undos).toEqual([{ id: ids(11), body: { chargesStatement: true } }]);
  await healthy();
});
