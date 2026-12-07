import { expect, test, type Page, type Route } from "@playwright/test";
import {
  BOOKING_ADMIN_HOTEL_ID,
  BOOKING_ADMIN_PROPERTY_ID,
  mockBookingAdminAuthenticatedSession,
  mockBookingAdminShellRoutes,
} from "../support/bookingAdminMocks";
import { mockBookingModules } from "../support/featureHubModuleMocks";

// VAY-2547 (decision 265, layout A): Concierge's card above Feature Hub's modules, and its menu
// item after Design Studio while it answers guests.
const base = `**/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/concierge`;
const active = {
  status: "active",
  statusReason: null,
  username: "vayada.testvillas",
  displayName: "Test Villas",
  connectedAt: "2026-11-14T10:00:00.000Z",
  endedAt: null,
};
type Connection = Omit<typeof active, "status" | "statusReason" | "endedAt"> & {
  status: string;
  statusReason: string | null;
  endedAt: string | null;
};

const headers = (route: Route) => ({
  "access-control-allow-credentials": "true",
  "access-control-allow-headers":
    "authorization, content-type, x-vayada-csrf, x-vayada-omit-hotel-context",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-origin": route.request().headers().origin ?? "http://127.0.0.1:3003",
  "content-type": "application/json",
});

/** `null`: a hotel that may not use Concierge (the API refuses it). */
async function mockConcierge(
  page: Page,
  initial: { connection: Connection | null; live: boolean } | null,
) {
  let state = initial && { ...initial, firstReply: null };
  await page.route(`${base}/**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: headers(route) });
    if (!state)
      return route.fulfill({
        status: 403,
        headers: headers(route),
        json: { code: "concierge_not_available" },
      });
    if (request.method() === "PUT" && request.url().endsWith("/live"))
      state = { ...state, live: (request.postDataJSON() as { live: boolean }).live };
    return route.fulfill({ headers: headers(route), json: state });
  });
}

const menu = (page: Page) => page.getByRole("navigation", { name: "Main" });
/** Opens a page once its one Concierge read (shared by the menu and Feature Hub) answered, so
 * checks that something is absent don't pass before it arrived. */
async function open(page: Page, path: string) {
  const read = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname.endsWith("/concierge/instagram"),
  );
  await page.goto(path);
  await read;
}
const card = (page: Page) => page.getByRole("region", { name: /^Concierge/ });

test.beforeEach(async ({ page }) => {
  await mockBookingAdminAuthenticatedSession(page);
  await mockBookingAdminShellRoutes(page);
  await mockBookingModules(page, BOOKING_ADMIN_PROPERTY_ID);
});

test("a hotel without Instagram sees what Concierge does and sets it up from Feature Hub", async ({
  page,
}, testInfo) => {
  await mockConcierge(page, { connection: null, live: false });
  await open(page, "/settings/feature-hub");

  await expect(card(page).getByText("NEW", { exact: true })).toBeVisible();
  await expect(card(page).getByText("Turns Instagram DMs into direct bookings")).toBeVisible();
  await expect(
    card(page).getByText(
      "Connect Instagram, then switch it on · needs an Instagram professional account linked to a Facebook Page",
    ),
  ).toBeVisible();
  await expect(card(page).getByRole("heading", { name: "How it works" })).toBeVisible();
  // Above the modules, with WhatsApp in their grid; nothing to switch on WhatsApp yet.
  const promos = page.getByRole("heading", { level: 2, name: "Promos", exact: true });
  expect((await card(page).boundingBox())!.y).toBeLessThan((await promos.boundingBox())!.y);
  const whatsApp = page.getByRole("article").filter({ hasText: "Concierge for WhatsApp" });
  await expect(whatsApp.getByText("In development")).toBeVisible();
  await expect(whatsApp.getByRole("switch")).toHaveCount(0);
  await expect(menu(page).getByRole("link", { name: "Concierge" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("feature-hub-setup.png"), fullPage: true });
  // On a phone, "How it works" sits under the card's text.
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/settings/feature-hub");
  const steps = card(page).getByRole("heading", { name: "How it works" });
  const button = card(page).getByRole("link", { name: "Set up Concierge" });
  expect((await steps.boundingBox())!.y).toBeGreaterThan((await button.boundingBox())!.y);
  await page.screenshot({ path: testInfo.outputPath("feature-hub-phone.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

  await card(page).getByRole("link", { name: "Set up Concierge" }).click();
  await expect(page).toHaveURL(/\/concierge$/);
  await expect(page.getByRole("heading", { name: "Connect your Instagram" })).toBeVisible();
});

test("while Concierge is live the menu lists it after Design Studio, until it is switched off", async ({
  page,
}, testInfo) => {
  await mockConcierge(page, { connection: active, live: true });
  await open(page, "/settings/feature-hub");

  await expect(card(page).getByText("Live", { exact: true })).toBeVisible();
  await expect(card(page).getByText("Live on @vayada.testvillas")).toBeVisible();
  await expect(card(page).getByRole("heading", { name: "How it works" })).toHaveCount(0);
  await expect(menu(page).getByRole("link")).toHaveText([
    "Dashboard",
    "Design Studio",
    "Concierge",
    "Add-ons",
    "Promos",
    "Settings",
  ]);
  const preview = page.getByRole("region", { name: "Navigation", exact: true });
  await expect(preview.getByText("Concierge", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("feature-hub-live.png"), fullPage: true });

  await menu(page).getByRole("link", { name: "Concierge" }).click();
  await page.getByRole("switch", { name: "Concierge is live" }).click();
  await expect(page.getByRole("switch", { name: "Concierge is paused" })).toBeVisible();
  await expect(menu(page).getByRole("link", { name: "Concierge" })).toHaveCount(0);

  await open(page, "/settings/feature-hub");
  await expect(card(page).getByText("Off", { exact: true })).toBeVisible();
  await expect(
    card(page).getByText("Connected as @vayada.testvillas · switch it on to answer guests"),
  ).toBeVisible();
  await expect(card(page).getByRole("link", { name: "Open Concierge" })).toBeVisible();
});

test("asks to reconnect once Meta ended the connection", async ({ page }) => {
  await mockConcierge(page, {
    connection: {
      ...active,
      status: "revoked",
      statusReason: "meta_deauthorized",
      endedAt: "2026-11-24T12:00:00.000Z",
    },
    live: true,
  });
  await open(page, "/settings/feature-hub");

  await expect(card(page).getByText("Needs attention", { exact: true })).toBeVisible();
  await expect(
    card(page).getByText("Paused since 24 Nov · Instagram is not connected"),
  ).toBeVisible();
  await expect(card(page).getByRole("link", { name: "Reconnect Instagram" })).toHaveAttribute(
    "href",
    "/concierge",
  );
  await expect(menu(page).getByRole("link", { name: "Concierge" })).toHaveCount(0);
});

test("shows nothing of Concierge to a hotel that may not use it", async ({ page }) => {
  await mockConcierge(page, null);
  await open(page, "/settings/feature-hub");

  await expect(page.getByRole("heading", { level: 2, name: "Promos", exact: true })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText("Concierge for WhatsApp")).toHaveCount(0);
  await expect(menu(page).getByRole("link", { name: "Concierge" })).toHaveCount(0);
});
