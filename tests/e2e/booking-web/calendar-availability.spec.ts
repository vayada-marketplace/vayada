import { expect, test } from "@playwright/test";

import { legacyPricingRequests, mockBookingApis } from "../support/bookingMocks";

// The retired public calendar used to grey out every date once it failed; the date
// picker no longer asks it anything, so future dates stay selectable and the stay is
// priced on the room cards.
test("keeps future dates selectable without the retired calendar", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2028-03-05T12:00:00Z"));
  await mockBookingApis(page);
  const legacyRequests = legacyPricingRequests(page);

  await page.goto("/");
  await page.getByRole("button").filter({ hasText: "Your Stay" }).click();

  await expect(page.getByText("Select your dates")).toBeVisible();
  await expect(
    page.getByText("Availability is temporarily unavailable for these dates."),
  ).toHaveCount(0);
  await expect(page.locator('button[title="Availability unavailable"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Saturday,? 4 March 2028$/ })).toBeDisabled();
  await page.getByRole("button", { name: /^Friday,? 10 March 2028$/ }).click();
  await page.getByRole("button", { name: /^Monday,? 13 March 2028$/ }).click();
  await expect(page.getByText("Select your dates")).toBeHidden();
  const search = page.locator("#stay-search");
  await expect(search).toContainText("10 Mar — 13 Mar 2028");
  await expect(search).toContainText("3 nights");
  expect(legacyRequests).toEqual([]);
});

// VAY-2678: the calendar was English on every page. German, Spanish and French weeks start on
// Monday; English and Indonesian ones on Sunday. March 2028 starts on a Wednesday.
for (const width of [1440, 390]) {
  for (const { path, open, title, month, days, column, first } of [
    {
      path: "/",
      open: "Your Stay",
      title: "Select your dates",
      month: "March 2028",
      days: "SU MO TU WE TH FR SA",
      column: 3,
      first: /^Wednesday,? 1 March 2028$/,
    },
    {
      path: "/de",
      open: "Ihr Aufenthalt",
      title: "Wählen Sie Ihre Reisedaten",
      month: "März 2028",
      days: "MO DI MI DO FR SA SO",
      column: 2,
      first: /^Mittwoch, 1\. März 2028$/,
    },
    {
      path: "/es",
      open: "Tu Estancia",
      title: "Elige tus fechas",
      month: "marzo de 2028",
      days: "LU MA MI JU VI SÁ DO",
      column: 2,
      first: /^miércoles, 1 de marzo de 2028$/,
    },
    {
      path: "/fr",
      open: "Votre séjour",
      title: "Choisissez vos dates",
      month: "mars 2028",
      days: "LU MA ME JE VE SA DI",
      column: 2,
      first: /^mercredi 1 mars 2028$/,
    },
    {
      path: "/id",
      open: "Masa Menginap Anda",
      title: "Pilih tanggal Anda",
      month: "Maret 2028",
      days: "MIN SEN SEL RAB KAM JUM SAB",
      column: 3,
      first: /^Rabu, 1 Maret 2028$/,
    },
  ]) {
    test(`shows the calendar in the page's language on ${path} at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.clock.setFixedTime(new Date("2028-03-01T12:00:00Z"));
      await mockBookingApis(page);
      await page.goto(path);
      await page
        .getByRole("button")
        .filter({ hasText: new RegExp(open, "i") })
        .first()
        .click();
      const calendar = page.getByRole("heading", { name: title }).locator("../..");
      await expect(calendar).toBeVisible();
      const grid = calendar.getByRole("heading", { name: month, exact: true }).locator("..");
      const names = grid.locator("> div").first().locator("> div");
      expect((await names.allTextContents()).join(" ")).toBe(days);
      // The 1st stands under its own day's name.
      const day = grid.getByRole("button", { name: first });
      const [dayBox, nameBox] = [await day.boundingBox(), await names.nth(column).boundingBox()];
      expect(
        Math.abs(dayBox!.x + dayBox!.width / 2 - (nameBox!.x + nameBox!.width / 2)),
      ).toBeLessThan(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: testInfo.outputPath(`calendar${path.replace("/", "-")}-${width}.png`),
      });
      // Picking a stay still works: its nights show in the search card.
      await grid.getByRole("button").nth(9).click();
      await expect(calendar.locator("p").last()).toContainText("2028");
      await grid.getByRole("button").nth(12).click();
      await expect(calendar).toBeHidden();
    });
  }
}
