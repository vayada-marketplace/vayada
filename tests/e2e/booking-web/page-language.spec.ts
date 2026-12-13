import { expect, test } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { englishWords } from "../support/englishScan";

// The booking pages besides the checkout: nothing English is left in German, Indonesian and Dutch, in
// the page, its menus, its tab title or a refused promo code.
const hotelsOwn = [
  "A warm alpine retreat for direct booking guests.",
  "A bright suite with mountain views and a private balcony.",
  "A quiet double room facing the garden.",
];
const hotelApi = `**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}`;
const words = {
  de: {
    code: "DE",
    stay: "Ihr Aufenthalt",
    details: "Details ansehen",
    closeDetails: "Zimmerdetails schließen",
    promo: "Aktionscode hinzufügen",
    enterCode: "Code eingeben",
    apply: "Anwenden",
    refused: "Dieser Aktionscode ist abgelaufen.",
    franc: "CHF Schweizer Franken",
    mine: "Meine Buchung",
    missing: "Diese Seite gibt es nicht",
  },
  id: {
    code: "ID",
    stay: "Masa Menginap Anda",
    details: "Lihat Detail",
    closeDetails: "Tutup detail kamar",
    promo: "Tambah promo",
    enterCode: "Masukkan kode",
    apply: "Terapkan",
    refused: "Kode promo ini sudah kedaluwarsa.",
    franc: "CHF Franc Swiss",
    mine: "Pemesanan Saya",
    missing: "Halaman ini tidak ditemukan",
  },
  nl: {
    code: "NL",
    stay: "Uw verblijf",
    details: "Details bekijken",
    closeDetails: "Kamerdetails sluiten",
    promo: "Promotiecode toevoegen",
    enterCode: "Code invoeren",
    apply: "Toepassen",
    refused: "Deze promotiecode is verlopen.",
    franc: "CHF Zwitserse frank",
    mine: "Mijn boeking",
    missing: "We kunnen deze pagina niet vinden",
  },
};

for (const [locale, w] of Object.entries(words)) {
  test(`has no English on the hotel page in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockBookingApis(page, {
      displayCurrencies: ["EUR", "USD", "CHF", "IDR"],
      displayDefaultCurrency: "EUR",
    });
    await page.route(`${hotelApi}/promo/validate`, (route) =>
      route.fulfill({
        json: { valid: false, code: "OLD", message: "This promo code has expired." },
      }),
    );
    await page.route(`${hotelApi}/exchange-rates`, (route) =>
      route.fulfill({ json: { base: "EUR", rates: { USD: 1.1, CHF: 0.95, IDR: 18000 } } }),
    );
    const left = () => englishWords(page, hotelsOwn);
    await page.goto(`/${locale}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const nav = page.locator("nav");
    await expect(nav.getByRole("button", { name: w.code, exact: true })).toBeVisible();
    await nav.locator("button:visible").filter({ hasText: /^EUR/ }).click();
    await expect(nav.locator("button:visible").filter({ hasText: w.franc })).toBeVisible();
    expect.soft(await left()).toEqual([]);
    await page.reload();
    await page.getByRole("button").filter({ hasText: w.stay }).first().click();
    expect.soft(await left()).toEqual([]);
    await page.reload();
    await page.getByRole("button", { name: w.details, exact: true }).first().click();
    await expect(page.getByRole("button", { name: w.closeDetails })).toBeVisible();
    expect.soft(await left()).toEqual([]);
    await page.reload();
    await page.getByRole("button", { name: w.promo, exact: true }).click();
    await page.getByPlaceholder(w.enterCode).fill("OLD");
    await page.getByRole("button", { name: w.apply, exact: true }).click();
    await expect(page.getByText(w.refused)).toBeVisible();
    expect.soft(await left()).toEqual([]);
  });

  test(`has no English on a booking's pages in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockBookingApis(page);
    const booking = {
      id: "booking-2676",
      bookingReference: "VAY-2676",
      status: "confirmed",
      paymentStatus: "unpaid",
      paymentMethod: "pay_at_property",
      hotelName: "Hotel Alpenrose",
      roomName: "Suite",
      guestFirstName: "Ada",
      guestLastName: "Lovelace",
      guestEmail: "ada@example.test",
      checkIn: "2027-01-12",
      checkOut: "2027-01-14",
      nights: 2,
      adults: 2,
      children: 0,
      numberOfRooms: 1,
      currency: "EUR",
      totalAmount: 200,
      createdAt: "2026-12-01T10:00:00.000Z",
    };
    let shown: object = booking;
    await page.route(`${hotelApi}/bookings/{confirmation,lookup}`, (route) =>
      route.fulfill({ json: shown }),
    );
    await page.goto(`/${locale}/confirmation?booking=VAY-2676&token=${"c".repeat(43)}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Ada");
    await expect(page).toHaveTitle(w.mine);
    expect.soft(await englishWords(page)).toEqual([]);
    await page.goto(`/${locale}/my-booking?reference=VAY-2676&email=ada%40example.test`);
    await expect(page.getByRole("heading", { name: w.mine })).toBeVisible();
    await expect(page).toHaveTitle(w.mine);
    await expect(page.getByText("VAY-2676").first()).toBeVisible();
    expect.soft(await englishWords(page)).toEqual([]);
    // Each with its own reference: the page keeps the last booking it showed. Short ones, as it
    // shows long ones in groups.
    for (const [reference, status] of [
      ["VAY-A1", "pending"],
      ["VAY-A2", "cancelled"],
      ["VAY-A3", "declined"],
      ["VAY-A4", "expired"],
    ] as const) {
      shown = { ...booking, status, bookingReference: reference };
      await page.goto(`/${locale}/confirmation?booking=${reference}&token=${"c".repeat(43)}`);
      await expect(page.getByText(reference).first()).toBeVisible();
      expect.soft(await englishWords(page), status).toEqual([]);
    }
    await page.goto(`/${locale}/nope`);
    await expect(page.getByRole("heading", { name: w.missing })).toBeVisible();
    await expect(page).toHaveTitle(`${w.missing} · Hotel Alpenrose`);
    expect.soft(await englishWords(page)).toEqual([]);
  });
}
