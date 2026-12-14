import { expect, test } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { mockAnyPrice } from "../support/bookFlow";
import { englishWords } from "../support/englishScan";
import { mockStripe } from "../support/stripeFake";

const words = {
  de: {
    extras: "Optionale Extras",
    title: "Aufenthalt aufwerten",
    tab: "Aufenthalt buchen",
    details: "Details ansehen",
    toDetails: "Weiter zu Ihren Angaben",
    firstName: "Vorname",
    lastName: "Nachname",
    email: "E-Mail",
    phone: "Telefon",
    toReview: "Weiter zur Übersicht",
    byCard: "Mit Karte bezahlen",
    toCard: "Weiter zu den Kartendaten",
    card: "Kartenzahlung",
    pay: "Bezahlen und Buchung bestätigen",
    add: "Alpenbad hinzufügen",
    remove: "Alpenbad entfernen",
    held: /Ihre Zimmer sind bis \d{2}:\d{2} für Sie reserviert\. Buchungsreferenz: VAY-2676/,
  },
  id: {
    extras: "Ekstra opsional",
    title: "Tingkatkan Masa Menginap Anda",
    tab: "Pesan masa menginap Anda",
    details: "Lihat detail",
    toDetails: "Lanjut ke data Anda",
    firstName: "Nama depan",
    lastName: "Nama belakang",
    email: "Email",
    phone: "Telepon",
    toReview: "Lanjut ke tinjauan",
    byCard: "Bayar dengan kartu",
    toCard: "Lanjut ke data kartu",
    card: "Pembayaran kartu",
    pay: "Bayar dan konfirmasi pemesanan",
    add: "Tambahkan Alpenbad",
    remove: "Hapus Alpenbad",
    held: /Kamar Anda ditahan sampai pukul \d{2}[.:]\d{2}\. Referensi pemesanan: VAY-2676/,
  },
  nl: {
    extras: "Optionele extra’s",
    title: "Maak uw verblijf compleet",
    tab: "Boek uw verblijf",
    details: "Details bekijken",
    toDetails: "Verder naar uw gegevens",
    firstName: "Voornaam",
    lastName: "Achternaam",
    email: "E-mail",
    phone: "Telefoon",
    toReview: "Verder naar overzicht",
    byCard: "Betalen met kaart",
    toCard: "Verder naar kaartgegevens",
    card: "Kaartbetaling",
    pay: "Betalen en boeking bevestigen",
    add: "Alpenbad toevoegen",
    remove: "Alpenbad verwijderen",
    held: /Uw kamers worden vastgehouden tot \d{2}:\d{2}\. Boekingsnummer VAY-2676/,
  },
};

// VAY-2676: parts of the checkout stayed English on every page language, and Dutch had no texts at
// all (VAY-2681). This goes through the checkout and looks for everyday English words in all a
// guest sees or a screen reader says.
for (const [locale, width] of [
  ["de", 1440],
  ["de", 390],
  ["id", 1440],
  ["nl", 1440],
  ["nl", 390],
] as const) {
  test(`has no English left on the checkout in ${locale} at ${width}px`, async ({
    page,
  }, testInfo) => {
    const w = words[locale];
    await page.setViewportSize({ width, height: 900 });
    await mockBookingApis(page);
    await mockAnyPrice(page, { extraMinor: 2000 });
    await mockStripe(page);
    const addons = ["Alpenbad", "Alpentaxi"].map((name, index) => ({
      id: `33333333-3333-4333-8333-33333333333${index}`,
      name,
      currency: "EUR",
      pricingModel: index ? "per_stay" : "per_guest_night",
      maxQuantity: index ? 3 : 1,
      maxGuests: null,
    }));
    await page.route("**/pricing-addons", (route) =>
      route.fulfill({ json: { version: "public-pricing-addons.v1", addons } }),
    );
    await page.route(`**/api/booking-web/hotels/${SEEDED_BOOKING_SLUG}/checkout-config`, (route) =>
      route.fulfill({
        json: {
          addons: addons.map(({ id, name }, index) => ({
            id,
            name,
            description: "",
            price: 20,
            currency: "EUR",
            category: index ? "transport" : "other",
          })),
          payAtPropertyEnabled: true,
          bookingPagePaymentMethods: ["pay_at_property", "card"],
          termsText: null,
        },
      }),
    );
    let sent: string | undefined;
    await page.route("**/bookings/quotes/*/accept", (route) => {
      sent = route.request().headers()["x-vayada-page-language"];
      return route.fulfill({
        json: {
          kind: "payment_required",
          bookingId: "26760000-0000-4000-8000-000000000001",
          bookingReference: "VAY-26760000000040008000000000000001",
          payment: {
            provider: "stripe",
            clientSecret: "pi_vay2676_secret_language",
            stripeAccountId: null,
            publishableKey: "pk_test_vay2676language",
            paymentIntentId: "pi_vay2676",
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
          },
        },
      });
    });
    const shot = (step: string) =>
      page.screenshot({ path: testInfo.outputPath(`checkout-${locale}-${step}-${width}.png`) });

    await page.goto(
      `/${locale}/book?checkIn=2026-12-01&checkOut=2026-12-03&adults=2&offer=pricing-offer.v2:${"a".repeat(64)}`,
    );
    await expect(page).toHaveURL(/[?&]step=extras/);
    const extras = page.getByRole("region", { name: w.extras });
    await extras.getByRole("button", { name: w.add }).click();
    await expect(extras.getByRole("button", { name: w.remove })).toBeVisible();
    await expect(page.getByRole("heading", { name: w.title })).toBeVisible();
    await expect(page).toHaveTitle(w.tab);
    await shot("extras");
    expect(await englishWords(page)).toEqual([]);
    await extras.getByRole("button", { name: w.details }).first().click();
    expect(await englishWords(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: w.toDetails }).click();
    await expect(page).toHaveURL(/[?&]step=details/);
    expect(await englishWords(page)).toEqual([]);
    await page.getByLabel(w.firstName).fill("Ada");
    await page.getByLabel(w.lastName).fill("Lovelace");
    await page.getByLabel(w.email, { exact: true }).fill("ada@example.test");
    await page.getByRole("textbox", { name: new RegExp(`^${w.phone}`) }).fill("+49 30 1234567");
    await page.getByRole("button", { name: w.toReview }).click();

    await expect(page).toHaveURL(/[?&]step=payment/);
    await page.getByRole("radio", { name: new RegExp(`^${w.byCard}`) }).click();
    const toCard = page.getByRole("button", { name: w.toCard });
    await expect(toCard).toBeEnabled();
    await shot("review");
    expect(await englishWords(page)).toEqual([]);
    await page.locator("input[data-consent]").check();
    await toCard.click();

    const card = page.getByRole("region", { name: w.card });
    await expect(card).toContainText(w.held);
    // VAY-2680: the booking keeps the page's language.
    expect(sent).toBe(locale);
    await expect(card.getByRole("button", { name: w.pay })).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await shot("card");
    expect(await englishWords(page)).toEqual([]);
  });
}
