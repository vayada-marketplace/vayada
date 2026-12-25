import { expect, test, type Page } from "@playwright/test";
import {
  PMS_WEB_RESERVATION_ID,
  mockPmsWebAuthenticatedSession,
  mockPmsWebTargetRoutes,
} from "../support/pmsWebMocks";
import { mockCheckinFlow } from "../support/checkinFlowMocks";
import { watchPageHealth } from "../support/pageHealth";

// VAY-2649: the PMS gets Booking Admin's sidebar toggle (VAY-2593) beside "Property Manager".
const STORAGE_KEY = "vayada.pms.sidebarCollapsed";

async function setup(page: Page) {
  await mockPmsWebAuthenticatedSession(page);
  await mockPmsWebTargetRoutes(page);
}

function parts(page: Page) {
  const sidebar = page.locator("aside:has(> nav)");
  const navigation = sidebar.locator("nav");
  return {
    sidebar,
    navigation,
    title: sidebar.getByText("Property Manager", { exact: true }),
    // exact: in dev, Next's "Collapse issues badge" button also matches "Collapse".
    collapse: page.getByRole("button", { name: "Collapse sidebar", exact: true }),
    expand: page.getByRole("button", { name: "Expand sidebar", exact: true }),
    width: async () => (await sidebar.boundingBox())!.width,
    // Each item's name, without the Inbox's unread count.
    links: () =>
      navigation
        .getByRole("link")
        .evaluateAll((links) =>
          links.map((link) => [link.getAttribute("href"), link.querySelector("span")?.textContent]),
        ),
    tooltips: () =>
      navigation
        .getByRole("link")
        .evaluateAll((links) => links.map((link) => [link.getAttribute("href"), link.title])),
    stored: () => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY),
  };
}

test("collapses and expands from the toggle beside Property Manager and remembers it", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page);
  await page.goto("/dashboard");
  const { sidebar, navigation, title, collapse, expand, width, links, tooltips, stored } =
    parts(page);

  // Expanded: 240px, the toggle right of "Property Manager" on one line, above the menu.
  await expect(title).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
  await expect(collapse).toHaveAttribute("title", "Collapse sidebar");
  await expect.poll(width).toBe(240);
  const titleRight = await title.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().right;
  });
  const toggleBox = (await collapse.boundingBox())!;
  // One line of 12px text (two would be about 30px), and the toggle right of its last letter.
  expect((await title.boundingBox())!.height).toBeLessThan(20);
  expect(toggleBox.x).toBeGreaterThan(titleRight);
  expect(toggleBox.y + toggleBox.height).toBeLessThanOrEqual((await navigation.boundingBox())!.y);
  // The old "Collapse" link at the bottom is gone.
  await expect(page.getByRole("button", { name: "Collapse", exact: true })).toHaveCount(0);
  await expect(navigation.getByRole("link", { name: "Settings" })).toBeVisible();
  // Guests, Inbox and Reviews show only after the Feature Hub read (VAY-2423), so wait for them.
  for (const name of ["Guests", "Inbox", "Reviews"])
    await expect(navigation.getByRole("link", { name })).toBeVisible();
  const expanded = await links();
  expect(expanded.length).toBeGreaterThan(5);
  await testInfo.attach("sidebar-expanded-1440", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // Collapsed from the keyboard: a 64px icon rail, only the toggle at the top, names as tooltips.
  await collapse.focus();
  await page.keyboard.press("Enter");
  await expect(expand).toBeVisible();
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("title", "Expand sidebar");
  await expect.poll(width).toBe(64);
  await expect(title).toBeHidden();
  await expect(sidebar.getByRole("button")).toHaveCount(1);
  await expect.poll(tooltips).toEqual(expanded);
  await expect(navigation.getByText("Settings", { exact: true })).toBeHidden();
  // The page takes the freed width.
  expect((await page.locator("main").boundingBox())!.x).toBeLessThanOrEqual(64);
  expect(await stored()).toBe("true");
  await testInfo.attach("sidebar-collapsed-1440", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // Remembered after a reload and on another page.
  await page.reload();
  await expect(expand).toBeVisible();
  await expect.poll(width).toBe(64);
  await navigation.getByRole("link", { name: "Calendar" }).click();
  await expect(page).toHaveURL(/\/calendar/);
  await expect(expand).toBeVisible();
  await expect.poll(width).toBe(64);

  // Expanded again with Space: the same sidebar as before, also after a reload.
  await expand.focus();
  await page.keyboard.press("Space");
  await expect(collapse).toBeVisible();
  await expect.poll(width).toBe(240);
  await expect.poll(links).toEqual(expanded);
  expect(await stored()).toBe("false");
  await page.reload();
  await expect(collapse).toBeVisible();
  await expect(title).toBeVisible();

  // The app switcher still opens from "Property Manager"; the toggle closes it.
  await title.click();
  await expect(sidebar.getByText("Switch App")).toBeVisible();
  await collapse.click();
  await expect(sidebar.getByText("Switch App")).toBeHidden();
  await expect.poll(width).toBe(64);
  await assertHealthy();
});

test("opens the phone menu in full even when the sidebar was collapsed", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.addInitScript((key) => localStorage.setItem(key, "true"), STORAGE_KEY);
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.goto("/dashboard");
  const { sidebar, navigation, title, width, links } = parts(page);

  await page.getByRole("button", { name: "Toggle menu", exact: true }).click();
  // Slid fully in at full width.
  await expect(sidebar).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await sidebar.boundingBox())!.x).toBe(0);
  await expect(title).toBeVisible();
  await expect.poll(width).toBe(240);
  // Every item shows its name; the drawer floats over the page, so it has nothing to collapse.
  for (const [, label] of await links()) {
    await expect(navigation.getByText(label!, { exact: true })).toBeVisible();
  }
  await expect(sidebar.getByRole("button", { name: /sidebar$/ })).toHaveCount(0);
  await testInfo.attach("sidebar-phone-menu-390", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // A link closes the drawer, and the stored choice is untouched.
  await navigation.getByRole("link", { name: "Calendar" }).click();
  await expect(page).toHaveURL(/\/calendar/);
  await expect(title).not.toBeInViewport();
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe("true");

  // Turned to a laptop width, the kept choice applies; back on the phone, the drawer is full again.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("button", { name: "Expand sidebar", exact: true })).toBeVisible();
  await expect.poll(width).toBe(64);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Toggle menu", exact: true }).click();
  await expect(title).toBeVisible();
  await expect.poll(width).toBe(240);
  await assertHealthy();
});

test("opens the check-in's icon rail for that visit only (VAY-2373)", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockCheckinFlow(page);
  await page.goto(`/check-in/${PMS_WEB_RESERVATION_ID}`);
  const { title, collapse, expand, width, stored } = parts(page);

  // Kept open elsewhere, the sidebar still starts as icons on the check-in.
  await expect(expand).toBeVisible();
  await expect.poll(width).toBe(64);
  await expand.click();
  await expect(collapse).toBeVisible();
  await expect(title).toBeVisible();
  await expect.poll(width).toBe(240);
  // Opening it here is not a choice to keep.
  expect(await stored()).toBeNull();
  await page.reload();
  await expect(expand).toBeVisible();
  await page.goto("/dashboard");
  await expect(collapse).toBeVisible();
  await expect.poll(width).toBe(240);
  await assertHealthy();
});

// The coordinator's check for the wider sidebar: on a 1280px laptop the widest PMS pages still fit
// beside the open sidebar.
for (const route of ["/calendar", "/bookings"]) {
  test(`fits ${route} beside the open sidebar at 1280px`, async ({ page }, testInfo) => {
    const assertHealthy = watchPageHealth(page, testInfo);
    await page.setViewportSize({ width: 1280, height: 800 });
    await setup(page);
    await page.goto(route);
    const { collapse, width } = parts(page);
    await expect(collapse).toBeVisible();
    await expect.poll(width).toBe(240);
    const table = page.locator("main table").first();
    await expect(table).toBeVisible();
    const overflow = await page.locator("main").evaluate((main) => {
      const found: string[] = [];
      if (main.scrollWidth > main.clientWidth)
        found.push(`main ${main.scrollWidth} > ${main.clientWidth}`);
      for (const table of Array.from(main.querySelectorAll("table"))) {
        const box = table.parentElement!;
        if (table.offsetParent && box.scrollWidth > box.clientWidth)
          found.push(`table ${box.scrollWidth} > ${box.clientWidth}`);
      }
      return found;
    });
    expect(overflow).toEqual([]);
    await testInfo.attach(`sidebar-open${route.replace("/", "-")}-1280`, {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await assertHealthy();
  });
}

// The Inbox shows four columns from 1280px; the guest panel must not be cut off at the right.
test("fits the Inbox's four columns beside the open sidebar at 1280px", async ({
  page,
}, testInfo) => {
  const assertHealthy = watchPageHealth(page, testInfo);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setup(page);
  await page.goto("/inbox");
  const { collapse, width } = parts(page);
  await expect(collapse).toBeVisible();
  await expect.poll(width).toBe(240);
  await page.getByRole("button", { name: /Ada Lovelace, Booking.com/ }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Ada Lovelace" })).toBeVisible();
  const inbox = page.getByRole("region", { name: "Guest inbox" });
  // VAY-2745: the columns sit in the page's white card, under the page header.
  const columns = inbox.locator("aside").locator("..");
  expect(await columns.evaluate((grid) => grid.scrollWidth - grid.clientWidth)).toBeLessThanOrEqual(
    0,
  );
  const guestPanel = (await inbox.locator("aside").boundingBox())!;
  const inboxBox = (await inbox.boundingBox())!;
  expect(guestPanel.width).toBeGreaterThan(0);
  expect(guestPanel.x + guestPanel.width).toBeLessThanOrEqual(inboxBox.x + inboxBox.width);
  await testInfo.attach("sidebar-open-inbox-1280", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await assertHealthy();
});

// The app name stays inside its box beside the toggle in every language: long names wrap onto a
// second line (German and Dutch at their soft hyphen) instead of running under the chevron.
test("keeps the app name beside the toggle in every language", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page);
  await page.goto("/dashboard");
  const name = page.locator("aside:has(> nav) button p").first();
  for (const language of ["en", "de", "es", "fr", "id", "it", "ja", "nl", "ru", "zh"]) {
    await page.evaluate((code) => localStorage.setItem("admin_language", code), language);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await expect(name).toBeVisible();
    const fit = await name.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const button = element.closest("button")!;
      return {
        overflow: element.scrollWidth - element.clientWidth,
        textRight: range.getBoundingClientRect().right,
        chevronLeft: button.querySelector(":scope > svg")!.getBoundingClientRect().left,
        buttonHeight: button.getBoundingClientRect().height,
        contentHeight: button.scrollHeight,
      };
    });
    expect(fit.overflow, language).toBeLessThanOrEqual(0);
    expect(fit.textRight, language).toBeLessThan(fit.chevronLeft);
    expect(fit.contentHeight, language).toBeLessThanOrEqual(fit.buttonHeight);
  }
});
