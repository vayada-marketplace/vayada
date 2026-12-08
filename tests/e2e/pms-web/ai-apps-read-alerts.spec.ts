import { expect, test } from "@playwright/test";
import { mockPmsWebAuthenticatedSession, mockPmsWebTargetRoutes } from "../support/pmsWebMocks";
import { watchPageHealth } from "../support/pageHealth";
import { fulfillCorsPreflight } from "../support/cors";

// VAY-2634: Settings › Connected AI apps says who hears about an AI app reading unusually much
// guest data. TEST ONLY data: no real hotel, person or guest.
test("Connected AI apps says the owners get an email about unusually many guest data reads (VAY-2634)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
  const on = { at: "2026-12-05T09:00:00Z", byMe: true, byName: null };
  await page.route(/\/api\/ai\/connections(\?|$)/, (route) =>
    route.request().method() === "OPTIONS"
      ? fulfillCorsPreflight(route)
      : route.fulfill({
          json: {
            connections: [
              {
                id: "00000001-7a8b-4c9d-8e0f-1a2b3c4d5e6f",
                userId: "00000002-7a8b-4c9d-8e0f-1a2b3c4d5e6f",
                clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
                appName: "Claude",
                createdAt: "2026-12-05T08:00:00Z",
                lastUsedAt: "2026-12-08T05:00:00Z",
                personName: "TEST ONLY Owner",
                personEmail: "test-only-owner@example.test",
                roleName: null,
                roleKey: "hotel_owner",
                mine: true,
              },
            ],
            owner: true,
            connectionsEnabled: true,
            accountName: "TEST ONLY Agent",
            switchedOff: null,
            available: true,
            mcpAddress: "https://api.vayada.test/mcp",
            guestData: { finance: null, guest_names: on, guest_text: on, contact_details: null },
            guestDataForMe: ["guest_names", "guest_text"],
          },
        }),
  );

  await page.goto("/settings/ai-apps");
  const line = page.getByText(
    "The account owners get an email when an AI app reads unusually much guest data.",
  );
  await expect(line).toBeVisible();
  await line.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("connected-ai-apps-1440.png") });
  // A phone opens the page with the menu closed.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(line).toBeVisible();
  await line.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("connected-ai-apps-390.png") });
  await assertHealthy();
});
