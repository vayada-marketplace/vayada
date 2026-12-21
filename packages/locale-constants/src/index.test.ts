import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  BOOKING_GUEST_LANGUAGE_CODES,
  CURRENCY_OPTIONS,
  defaultCurrencyForCountry,
  isBookingPageLanguage,
  LANGUAGE_OPTIONS,
  paymentMethodLabel,
  paymentMethodLabelKey,
  POPULAR_LANGUAGE_CODES,
} from "./index";

describe("paymentMethodLabel", () => {
  it.each([
    ["pay_at_property", "Pay at Property"],
    ["credit_card", "Credit Card"],
    ["card", "Card"],
    ["bank_transfer", "Bank Transfer"],
    ["cash", "Cash"],
    ["manual_card", "Manual Card"],
    ["paypal", "PayPal"],
    ["xendit", "Xendit"],
    ["other", "Other"],
  ])("maps %s to %s", (method, label) => {
    expect(paymentMethodLabel(method)).toBe(label);
  });

  it("fails closed for unknown values", () => {
    expect(paymentMethodLabel("future_wallet")).toBe("Other");
    expect(paymentMethodLabelKey("future_wallet")).toBe("other");
  });
});

describe("defaultCurrencyForCountry (VAY-2247)", () => {
  it.each([
    ["DE", "EUR"],
    ["hr", "EUR"],
    ["BG", "EUR"],
    ["CH", "CHF"],
    ["GB", "GBP"],
    ["US", "USD"],
    ["EC", "USD"],
    ["PA", "USD"],
    ["SV", "USD"],
    ["ID", "IDR"],
    ["LK", "LKR"],
    [" th ", "THB"],
  ])("starts a hotel in %s with %s", (country, currency) => {
    expect(defaultCurrencyForCountry(country)).toBe(currency);
  });

  it("falls back to EUR for countries without their own supported currency, or no country", () => {
    expect(defaultCurrencyForCountry("KE")).toBe("EUR");
    for (const country of ["HU", "JP", "KR", "VN"]) {
      expect(defaultCurrencyForCountry(country), country).toBe("EUR");
    }
    expect(defaultCurrencyForCountry("")).toBe("EUR");
    expect(defaultCurrencyForCountry(null)).toBe("EUR");
  });

  it("only ever answers with a supported currency", () => {
    const supported = new Set(CURRENCY_OPTIONS.map(({ code }) => code));
    for (const country of [
      "AE",
      "AU",
      "BR",
      "CA",
      "CN",
      "CZ",
      "DK",
      "HK",
      "HU",
      "IN",
      "JP",
      "KR",
      "MX",
      "MY",
      "NO",
      "NZ",
      "PH",
      "PL",
      "RO",
      "RU",
      "SE",
      "SG",
      "TR",
      "VN",
      "FR",
      "XK",
    ]) {
      expect(supported.has(defaultCurrencyForCountry(country))).toBe(true);
    }
  });
});

describe("booking page languages", () => {
  const codes = LANGUAGE_OPTIONS.map(({ code }) => code);

  it("offers a hotel exactly the languages the booking pages have", () => {
    expect([...codes].sort()).toEqual([...BOOKING_GUEST_LANGUAGE_CODES].sort());
    for (const code of POPULAR_LANGUAGE_CODES) expect(codes).toContain(code);
  });

  it("knows one of them from anything else (VAY-2680)", () => {
    for (const code of BOOKING_GUEST_LANGUAGE_CODES) expect(isBookingPageLanguage(code)).toBe(true);
    for (const other of ["ja", "DE", "de-DE", "", null, undefined, ["de"]])
      expect(isBookingPageLanguage(other)).toBe(false);
  });

  // A picker with a list of its own offered Japanese, which no guest ever saw. The two files
  // named here are the languages of our own admin screens.
  it("is the only list of them in the apps", () => {
    const root = path.join(__dirname, "../../..");
    const sources = (folder: string): string[] =>
      readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap((entry) => {
        const file = `${folder}/${entry.name}`;
        if (entry.isDirectory())
          return /^(node_modules|dist|\..*)$/.test(entry.name) ? [] : sources(file);
        return /\.tsx?$/.test(file) && !/\.(test|spec|d)\.tsx?$/.test(file) ? [file] : [];
      });
    const files = [...sources("apps"), ...sources("packages")];
    const lists = files.filter((file) => {
      const source = readFileSync(path.join(root, file), "utf8");
      return (source.match(/\bcode: "(de|fr|es|id|nl|it|ja)"/g) ?? []).length > 2;
    });
    expect(lists.sort()).toEqual([
      "apps/booking-admin/lib/i18n/languages.ts",
      "apps/booking-web/components/layout/BookingNavigation.tsx",
      "apps/pms-web/lib/i18n/languages.ts",
      "packages/locale-constants/src/index.ts",
    ]);
  });
});
