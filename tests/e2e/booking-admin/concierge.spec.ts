import { expect, test, type Page, type Route } from "@playwright/test";
import {
  BOOKING_ADMIN_HOTEL_ID,
  mockBookingAdminAuthenticatedSession,
  mockBookingAdminShellRoutes,
} from "../support/bookingAdminMocks";

// VAY-2551: Concierge's page connects Instagram through Facebook (board "Setup 1"), shows why a
// connect failed, and turns Concierge on and off or disconnects it (board "Concierge · Settings").
const base = `**/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/concierge`;
const active = {
  status: "active",
  statusReason: null,
  username: "vayada.testvillas",
  displayName: "Test Villas",
  connectedAt: "2026-11-14T10:00:00.000Z",
  endedAt: null,
};

const headers = (route: Route) => ({
  "access-control-allow-credentials": "true",
  "access-control-allow-headers":
    "authorization, content-type, x-vayada-csrf, x-vayada-omit-hotel-context",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-origin": route.request().headers().origin ?? "http://127.0.0.1:3003",
  "content-type": "application/json",
});

async function mockConcierge(
  page: Page,
  initial: { connection: typeof active | null; live: boolean },
) {
  let state = initial;
  const calls: { method: string; path: string; body: unknown }[] = [];
  await page.route(`${base}/**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: headers(route) });
    const path = new URL(request.url()).pathname.replace(/^.*\/concierge/, "");
    calls.push({ method: request.method(), path, body: request.postDataJSON() });
    if (request.method() === "PUT" && path === "/live")
      state = { ...state, live: (request.postDataJSON() as { live: boolean }).live };
    if (request.method() === "DELETE")
      state = {
        connection: { ...active, status: "disconnected", endedAt: "2026-12-04T10:00:00.000Z" },
        live: false,
      } as never;
    if (request.method() === "POST" && path === "/instagram/connect/start")
      return route.fulfill({
        headers: headers(route),
        json: { url: "https://www.facebook.com/v27.0/dialog/oauth?state=signed" },
      });
    if (request.method() === "POST" && path === "/instagram/connect")
      return route.fulfill({
        status: 409,
        headers: headers(route),
        json: { code: "no_instagram_account" },
      });
    return route.fulfill({ headers: headers(route), json: state });
  });
  return calls;
}

const writes = (calls: Awaited<ReturnType<typeof mockConcierge>>) =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, path, body }) => [method, path, body]);

test.beforeEach(async ({ page }) => {
  await mockBookingAdminAuthenticatedSession(page);
  await mockBookingAdminShellRoutes(page);
});

test("a hotel without Instagram connects through Facebook; a failed connect says why above the button", async ({
  page,
}, testInfo) => {
  const calls = await mockConcierge(page, { connection: null, live: false });
  await page.route("https://www.facebook.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Facebook login</h1>" }),
  );

  await page.goto("/concierge?connect_error=instagram_connected_elsewhere");

  await expect(page.getByRole("heading", { name: "Connect your Instagram" })).toBeVisible();
  await expect(page.getByText("professional account", { exact: true })).toBeVisible();
  // Next's route announcer is an alert too.
  const error = page
    .getByRole("alert")
    .filter({ hasText: "This Instagram account is connected to another hotel" });
  await expect(error).toBeVisible();
  await expect(error.getByRole("link", { name: "Contact support" })).toHaveAttribute(
    "href",
    "https://vayada.com/contact",
  );
  // The error shows once: it leaves the address, so a reload doesn't bring it back.
  await expect(page).toHaveURL(/\/concierge$/);
  await page.screenshot({
    path: testInfo.outputPath("concierge-connect-error.png"),
    fullPage: true,
  });

  await page.getByRole("button", { name: "Continue with Facebook" }).click();
  await expect(page.getByRole("heading", { name: "Facebook login" })).toBeVisible();
  // Only the writes: development mode reads twice.
  expect(writes(calls)).toEqual([["POST", "/instagram/connect/start", {}]]);
});

test("Facebook's callback hands the code to next-api and returns to the page with the reason it failed", async ({
  page,
}) => {
  const calls = await mockConcierge(page, { connection: null, live: false });
  const state = `${Buffer.from(JSON.stringify({ hotelId: BOOKING_ADMIN_HOTEL_ID })).toString("base64url")}.signature`;

  await page.goto(`/concierge/connect/callback?code=meta-code&state=${state}`);

  await expect(
    page.getByRole("alert").filter({ hasText: "No Instagram account found" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/concierge$/);
  expect(calls[0]).toEqual({
    method: "POST",
    path: "/instagram/connect",
    body: { code: "meta-code", state },
  });
});

test("a connected hotel turns Concierge on, and disconnecting asks first and pauses it", async ({
  page,
}, testInfo) => {
  const calls = await mockConcierge(page, { connection: active, live: false });

  await page.goto("/concierge");

  const header = page.getByRole("heading", { level: 1 });
  await expect(header).toContainText("Paused");
  await expect(
    page.getByText("Answers booking requests in your Instagram DMs · @vayada.testvillas"),
  ).toBeVisible();
  await expect(page.getByText("Connected since 14 Nov 2026 · via Facebook login")).toBeVisible();
  const toggle = page.getByRole("switch", { name: "Concierge is paused" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");

  await toggle.click();
  await expect(page.getByRole("switch", { name: "Concierge is live" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(header).toContainText("Live");
  await page.screenshot({ path: testInfo.outputPath("concierge-live.png"), fullPage: true });

  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Disconnect @vayada.testvillas?")).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).last().click();
  await expect(page.getByRole("heading", { name: "Connect your Instagram" })).toBeVisible();
  expect(writes(calls)).toEqual([
    ["PUT", "/live", { live: true }],
    ["DELETE", "/instagram", null],
  ]);
});
