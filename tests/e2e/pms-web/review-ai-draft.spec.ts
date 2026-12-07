import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_PROPERTY_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
} from "../support/pmsWebMocks";

// VAY-2527: a response an AI app saved as a draft opens the review's reply box with the draft,
// marked; a person submits or discards it. Synthetic data only.
const base = `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reviews`;
const DRAFT = {
  id: "25270000-0000-4000-8000-0000000000d1",
  text: "Thank you for staying with us, and for the kind words about the pool.",
  createdAt: "2026-12-07T10:00:00.000Z",
  madeByAi: { forUserId: "25270000-0000-4000-8000-0000000000a1", forName: "Test Owner" },
};

async function mockReview(page: Page, state: { draft: typeof DRAFT | null; current: boolean }) {
  const item = () => ({
    reviewId: "review-1",
    channel: "booking.com",
    guestDisplayName: "Synthetic guest",
    body: "Lovely pool and very quiet rooms.",
    rating: "8",
    replyBody: null,
    reviewedAt: null,
    updatedAt: "2026-12-07",
    replySubmission: null,
    replyDraft: state.draft,
  });
  await page.route(`${base}?*`, (route) =>
    route.fulfill({ json: { items: [item()], pagination: { total: 1, offset: 0, limit: 50 } } }),
  );
  // The one-review read before Submit: does the draft still wait?
  await page.route(`${base}/review-1`, (route) =>
    route.fulfill({
      json: {
        propertyId: PMS_WEB_PROPERTY_ID,
        item: { ...item(), replyDraft: state.current ? state.draft : null },
      },
    }),
  );
}

test("an AI draft opens the reply box, marked; Submit refused for a booking's details; Discard empties it", async ({
  page,
}, testInfo) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  const state = { draft: DRAFT as typeof DRAFT | null, current: true };
  await mockReview(page, state);
  const submitted: string[] = [];
  await page.route(`${base}/review-1/reply`, (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { state: "ready" } });
    const text = route.request().postDataJSON().text as string;
    submitted.push(text);
    return route.fulfill({ json: { state: "failed", reason: "booking_details", draft: text } });
  });
  const discards: { draftId: string; key: string | null }[] = [];
  await page.route(`${base}/review-1/reply-draft/discard`, (route) => {
    discards.push({
      draftId: route.request().postDataJSON().draftId,
      key: route.request().headers()["idempotency-key"] ?? null,
    });
    return route.fulfill({
      json: {
        propertyId: PMS_WEB_PROPERTY_ID,
        reviewId: "review-1",
        draftId: DRAFT.id,
        discarded: true,
      },
    });
  });

  await page.goto("/reviews");
  const box = page.getByLabel("Your public response", { exact: true });
  await expect(box).toHaveValue(DRAFT.text);
  await expect(page.getByText("AI draft · read it before you submit")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("review-ai-draft.png") });

  await page.getByRole("button", { name: "Submit response", exact: true }).click();
  await expect(page.getByText("Not submitted. Your text is still in the box.")).toBeVisible();
  await expect(page.getByText("A response is public", { exact: false })).toBeVisible();
  await expect(box).toHaveValue(DRAFT.text);
  expect(submitted).toEqual([DRAFT.text]);

  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(box).toHaveValue("");
  await expect(page.getByText("AI draft · read it before you submit")).toHaveCount(0);
  expect(discards).toEqual([{ draftId: DRAFT.id, key: `review-draft-discard-${DRAFT.id}` }]);
});

test("a draft undone elsewhere leaves the box instead of going out unchecked", async ({ page }) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  const state = { draft: DRAFT as typeof DRAFT | null, current: false };
  await mockReview(page, state);
  let posts = 0;
  await page.route(`${base}/review-1/reply`, (route) => {
    if (route.request().method() === "POST") posts++;
    return route.fulfill({ json: { state: "ready" } });
  });

  await page.goto("/reviews");
  const box = page.getByLabel("Your public response", { exact: true });
  await expect(box).toHaveValue(DRAFT.text);
  await page.getByRole("button", { name: "Submit response", exact: true }).click();
  await expect(
    page.getByText("The AI draft was discarded or undone elsewhere", { exact: false }),
  ).toBeVisible();
  await expect(box).toHaveValue("");
  expect(posts).toBe(0);
});

test("emptying the box drops the AI mark", async ({ page }) => {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  await mockReview(page, { draft: DRAFT, current: true });
  await page.route(`${base}/review-1/reply`, (route) =>
    route.fulfill({ json: { state: "ready" } }),
  );

  await page.goto("/reviews");
  const box = page.getByLabel("Your public response", { exact: true });
  await expect(page.getByText("AI draft · read it before you submit")).toBeVisible();
  await box.fill("");
  await box.fill("Thank you, we hope to see you again.");
  await expect(page.getByText("AI draft · read it before you submit")).toHaveCount(0);
});
