import { expect, test, type Page } from "@playwright/test";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2515: the public help page for connecting an AI app to vayada's MCP server.
const ADDRESS = "https://mcp.vayada.com/mcp";

async function openHelpPage(page: Page) {
  // A stored "necessary only" choice keeps the cookie banner off the page.
  await page.addInitScript(() =>
    localStorage.setItem(
      "vayada_cookie_consent",
      JSON.stringify({ necessary: true, functional: false, analytics: false, marketing: false }),
    ),
  );
  await page.goto("/ai-apps");
  // The Copy button only works once React has hydrated.
  await page.waitForLoadState("networkidle");
}

test.describe("AI apps help page", () => {
  test("Copy puts the MCP address on the clipboard", async ({ page, context }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openHelpPage(page);

    await page.getByRole("button", { name: "Copy the address" }).click();

    await expect(page.getByRole("button", { name: "Address copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);
    await assertHealthy();
  });

  test("each app's link opens its steps", async ({ page }) => {
    await openHelpPage(page);

    for (const [name, id] of [
      ["Claude", "claude"],
      ["Claude Code", "claude-code"],
      ["ChatGPT", "chatgpt"],
      ["Codex", "codex"],
    ] as const) {
      // The first link with the name is the one under the address; the side list repeats it.
      await page.locator("main").getByRole("link", { name, exact: true }).first().click();
      await expect(page).toHaveURL(new RegExp(`#${id}$`));
      await expect(
        page.locator(`section#${id}`).getByRole("heading", { level: 2, name, exact: true }),
      ).toBeInViewport();
    }
  });

  test("fits a phone screen without sideways scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openHelpPage(page);

    await expect(page.getByText(ADDRESS, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy the address" })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  });
});
