import { expect, test } from "@playwright/test";
import { mockBookingApis } from "../support/bookingMocks";

// VAY-2164 (decision 291): an unknown page in a page language gets the hotel's own "We can't find
// this page", still a 404: after an explicit language, or under one of the hotel's English pages.
const pages: {
  path: string;
  status?: number;
  title: string;
  rooms: string;
  find: string;
  home: string;
}[] = [
  {
    path: "/en/nope",
    title: "We can't find this page",
    rooms: "See rooms and prices",
    find: "Find my booking",
    home: "/",
  },
  {
    path: "/my-booking/nope",
    title: "We can't find this page",
    rooms: "See rooms and prices",
    find: "Find my booking",
    home: "/",
  },
  {
    path: "/de/gibt-es-nicht/mehr",
    title: "Diese Seite gibt es nicht",
    rooms: "Zimmer und Preise ansehen",
    find: "Meine Buchung finden",
    home: "/de",
  },
  // A page that exists but has nothing to show calls notFound() itself. It answered 200 before
  // and still does: the hotel loads in the browser, so the page underneath only throws there.
  {
    path: "/en/confirmation",
    status: 200,
    title: "We can't find this page",
    rooms: "See rooms and prices",
    find: "Find my booking",
    home: "/",
  },
];

for (const width of [1440, 390]) {
  for (const item of pages) {
    test(`${item.path} is the hotel's 404 at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await mockBookingApis(page);
      const response = await page.goto(item.path);
      expect(response?.status()).toBe(item.status ?? 404);
      await expect(page.getByRole("heading", { level: 1, name: item.title })).toBeVisible();
      // The hotel's own bar and footer.
      await expect(page.locator("nav")).toContainText("Hotel Alpenrose");
      await expect(page.locator("footer")).toContainText("Hotel Alpenrose");
      await expect(page.getByRole("link", { name: item.rooms })).toHaveAttribute("href", item.home);
      const find = page.getByRole("link", { name: item.find });
      await expect(find).toHaveAttribute(
        "href",
        item.home === "/" ? "/my-booking" : "/de/my-booking",
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: testInfo.outputPath(`not-found${item.path.replaceAll("/", "-")}-${width}.png`),
      });
      await find.click();
      await expect(page).toHaveURL(new RegExp(`${item.home === "/" ? "" : "/de"}/my-booking$`));
    });
  }
}

// Scanners' probes keep the plain, cheap 404 with no hotel (VAY-2672): an address that isn't a page
// language or one of the hotel's pages (answered by the middleware, before any lookup), and a
// dotted one (it skips the middleware; its first part reaches the page as the "language").
for (const probe of ["/wp-admin", "/admin", "/nope", "/.git/config", "/wp-login.php", "/.env"]) {
  test(`${probe} keeps the plain 404, without the hotel`, async ({ page }) => {
    const hotelReads: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/booking-web/")) hotelReads.push(request.url());
    });
    await mockBookingApis(page);
    const response = await page.goto(probe);
    expect(response?.status()).toBe(404);
    await expect(page.getByText("This page could not be found.")).toBeVisible();
    await expect(page.getByText("We can't find this page")).toHaveCount(0);
    expect(hotelReads).toEqual([]);
  });
}
