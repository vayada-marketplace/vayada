import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import de from "@/messages/de.json";
import en from "@/messages/en.json";
import { promoMessage, usePromoErrorText } from "./promoMessage";

const words = en.promo as Record<string, string>;

// Each `reason` of `POST /promo/validate` (apps/api bookingWebPublic.ts, VAY-2682), and the words an
// API from before it sent a reason says instead.
it.each([
  ["required", "required", "Promo code is required"],
  ["not_offered", "notOffered", "Promo codes aren't available at this hotel."],
  ["invalid", "invalid", "Invalid promo code."],
  ["not_active", "notActive", "This promo code is not active."],
  ["expired", "expired", "This promo code has expired."],
  ["not_for_dates", "notForDates", "This promo code is not valid for your selected dates."],
  ["used_up", "usedUp", "This promo code has reached its maximum number of uses."],
  ["not_for_room", "notForRoom", "This promo code is not available for the selected room."],
])("reads the reason %s, or the old words without one", (reason, key, message) => {
  expect(promoMessage({ reason, message: "Something new." })).toEqual({ key });
  expect(promoMessage({ message })).toEqual({ key });
  expect(words[key]).toBeTruthy();
});

it("names the minimum as the API's own words do", () => {
  const refused = { reason: "below_minimum", message: "Something new.", currency: "EUR" };
  const minimum = (amount: string) => ({ key: "minimum", amount });
  expect(promoMessage({ ...refused, minimumAmount: 500 })).toEqual(minimum("EUR 500"));
  expect(promoMessage({ ...refused, minimumAmount: 250.5 })).toEqual(minimum("EUR 250.5"));
  expect(promoMessage(refused)).toBeNull();
  expect(
    promoMessage({ message: "Your booking must be at least EUR 250.5 to use this code." }),
  ).toEqual(minimum("EUR 250.5"));
});

function shown(locale: "en" | "de", refused?: Parameters<typeof promoMessage>[0]) {
  const Text = () => usePromoErrorText()(refused);
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      messages: { en, de }[locale],
      children: createElement(Text),
    }),
  );
}

it("shows a refusal in the guest's language", () => {
  const expired = { reason: "expired", message: "This promo code has expired." };
  expect(shown("en", expired)).toBe("This promo code has expired.");
  expect(shown("de", expired)).toBe("Dieser Aktionscode ist abgelaufen.");
  const minimum = { reason: "below_minimum", message: "x", minimumAmount: 500, currency: "EUR" };
  expect(shown("de", minimum)).toContain("EUR 500");
  expect(shown("de")).toBe(de.promo.failed);
});

it("says the code is invalid for a reason it doesn't know, even when it knows the words", () => {
  for (const reason of ["something_new", "toString"]) {
    const refused = { reason, message: "This promo code has expired." };
    expect(shown("en", refused)).toBe("Invalid promo code.");
    expect(shown("de", refused)).toBe("Ungültiger Aktionscode.");
  }
  // Without a reason, an English guest still gets the older API's own words.
  expect(shown("en", { message: "Something new." })).toBe("Something new.");
  expect(shown("de", { message: "Something new." })).toBe("Ungültiger Aktionscode.");
});
