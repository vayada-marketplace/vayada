import { expect, test, type Page } from "@playwright/test";
import { mockBookingApis, SEEDED_BOOKING_SLUG } from "../support/bookingMocks";
import { mockAnyPrice } from "../support/bookFlow";
import { mockStripe } from "../support/stripeFake";

// VAY-2676: parts of the checkout stayed English on every page language. This goes through the
// German one and looks for everyday English words in all a guest sees or a screen reader says.
const english =
  /\b(the|your|you|we|our|and|with|for|of|by|is|are|to|until|pay|paying|confirm|booking|continue|loading|room|rooms|guests?|nights?|person|stay|add|remove|fewer|more|all|optional|choose|card|held)\b/gi;
// German words, names and codes that look the same.
const same = new Set(["person", "optional"]);

async function englishWords(page: Page): Promise<string[]> {
  const texts = await page.evaluate(() => {
    const seen: string[] = [];
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    // The footer holds the hotel's own description, in the language the hotel wrote it.
    for (const element of Array.from(document.body.querySelectorAll("*"))) {
      if (element.closest("footer, script, style, nextjs-portal") || !visible(element)) continue;
      for (const name of ["aria-label", "placeholder", "title", "alt"]) {
        const value = element.getAttribute(name);
        if (value) seen.push(value);
      }
      for (const node of Array.from(element.childNodes))
        if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
          seen.push(node.textContent.trim());
    }
    return seen;
  });
  return texts.filter((text) =>
    (text.match(english) ?? []).some((word) => !same.has(word.toLowerCase())),
  );
}

for (const width of [1440, 390]) {
  test(`has no English left on the German checkout at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await mockBookingApis(page);
    await mockAnyPrice(page, { extraMinor: 2000 });
    await mockStripe(page);
    const addons = ["Frühstück", "Flughafentransfer"].map((name, index) => ({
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
    await page.route("**/bookings/quotes/*/accept", (route) =>
      route.fulfill({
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
      }),
    );
    const shot = (step: string) =>
      page.screenshot({ path: testInfo.outputPath(`checkout-de-${step}-${width}.png`) });

    await page.goto(
      `/de/book?checkIn=2026-12-01&checkOut=2026-12-03&adults=2&offer=pricing-offer.v2:${"a".repeat(64)}`,
    );
    await expect(page).toHaveURL(/[?&]step=extras/);
    const extras = page.getByRole("region", { name: "Optionale Extras" });
    await extras.getByRole("button", { name: "Frühstück hinzufügen" }).click();
    await expect(extras.getByRole("button", { name: "Frühstück entfernen" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Aufenthalt aufwerten" })).toBeVisible();
    await expect(page).toHaveTitle("Aufenthalt buchen");
    await shot("extras");
    expect(await englishWords(page)).toEqual([]);
    await extras.getByRole("button", { name: "Details ansehen" }).first().click();
    expect(await englishWords(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Weiter zu Ihren Angaben" }).click();
    await expect(page).toHaveURL(/[?&]step=details/);
    expect(await englishWords(page)).toEqual([]);
    await page.getByLabel("Vorname").fill("Ada");
    await page.getByLabel("Nachname").fill("Lovelace");
    await page.getByLabel("E-Mail", { exact: true }).fill("ada@example.test");
    await page.getByRole("textbox", { name: /^Telefon/ }).fill("+49 30 1234567");
    await page.getByRole("button", { name: "Weiter zur Übersicht" }).click();

    await expect(page).toHaveURL(/[?&]step=payment/);
    await page.getByRole("radio", { name: /^Mit Karte bezahlen/ }).click();
    const toCard = page.getByRole("button", { name: "Weiter zu den Kartendaten" });
    await expect(toCard).toBeEnabled();
    await shot("review");
    expect(await englishWords(page)).toEqual([]);
    await page.locator("input[data-consent]").check();
    await toCard.click();

    const card = page.getByRole("region", { name: "Kartenzahlung" });
    await expect(card).toContainText(
      /Ihre Zimmer sind bis \d{2}:\d{2} für Sie reserviert\. Buchungsreferenz: VAY-2676/,
    );
    await expect(
      card.getByRole("button", { name: "Bezahlen und Buchung bestätigen" }),
    ).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await shot("card");
    expect(await englishWords(page)).toEqual([]);
  });
}
