// VAY-2737: an AI app can set a new hotel's first price in every currency vayada can price in, and
// every country's new hotel starts in one of them.
import { COUNTRY_OPTIONS, defaultCurrencyForCountry } from "@vayada/locale-constants";
import { describe, expect, it } from "vitest";

import { pricesSetInitial } from "../ai/actions/pricesSetInitial.js";
import { AI_FIRST_PRICE_CEILING } from "./aiPriceLimits.js";
import { PMS_SUPPORTED_PRICING_CURRENCY_CODES_V1 } from "./pmsPricingCurrencyCapabilities.js";

/** One euro in each currency, from the sources AI_FIRST_PRICE_CEILING names. */
const PER_EURO: Readonly<Record<string, number>> = {
  // European Central Bank reference rates, 2026-12-18.
  EUR: 1,
  USD: 1.0704,
  CZK: 24.5,
  DKK: 7.4756,
  GBP: 0.83648,
  PLN: 4.4383,
  RON: 5.3497,
  SEK: 11.283,
  CHF: 0.9293,
  NOK: 10.7,
  TRY: 55.0372,
  AUD: 1.6548,
  BRL: 6.0752,
  CAD: 1.5453,
  CNY: 7.1757,
  HKD: 8.3868,
  IDR: 19717.36,
  INR: 98.813,
  MXN: 21.3959,
  MYR: 4.4807,
  NZD: 1.9989,
  PHP: 68.66,
  SGD: 1.3933,
  THB: 36.608,
  // open.er-api.com, 2026-12-21.
  AED: 3.9233,
  LKR: 356.15,
  RUB: 88.643,
  // Fixed when the country joined the euro.
  BGN: 1.95583,
  HRK: 7.5345,
};

const ROOM = "eeeeeeee-0000-4000-8000-00000000000d";
const refusal = (currency: string, pricePerNight: string) =>
  pricesSetInitial.currentState!.refusal!(
    { revision: 0, currency, rooms: [{ roomTypeId: ROOM, state: "none" }] },
    { roomTypeId: ROOM, pricePerNight, freeCancellationDays: 7 },
  );

describe("an AI app's first price in every hotel currency (VAY-2737)", () => {
  it.each(PMS_SUPPORTED_PRICING_CURRENCY_CODES_V1.map(String))(
    "takes a price in %s up to its limit",
    (code) => {
      const ceiling = AI_FIRST_PRICE_CEILING[code];
      expect(ceiling, `${code} has no limit`).toBeDefined();
      expect(refusal(code, ceiling!)).toBeNull();
      expect(refusal(code, String(BigInt(ceiling!) * 2n))).toMatchObject({
        code: "outside_limits",
        limits: ["price_ceiling"],
      });
    },
  );

  it("starts every country's new hotel in a currency vayada can price in, with a limit", () => {
    const supported = new Set(PMS_SUPPORTED_PRICING_CURRENCY_CODES_V1.map(String));
    for (const { code } of COUNTRY_OPTIONS) {
      const currency = defaultCurrencyForCountry(code);
      expect(supported.has(currency), `${code}: ${currency}`).toBe(true);
      expect(refusal(currency, AI_FIRST_PRICE_CEILING[currency]!), code).toBeNull();
    }
  });

  it("keeps every limit near 1,000 euros at the rates it was set from", () => {
    const limited = Object.keys(AI_FIRST_PRICE_CEILING).sort();
    expect(limited).toEqual(PMS_SUPPORTED_PRICING_CURRENCY_CODES_V1.map(String).sort());
    expect(limited).toEqual(Object.keys(PER_EURO).sort());
    for (const [currency, ceiling] of Object.entries(AI_FIRST_PRICE_CEILING)) {
      const euros = Number(ceiling) / PER_EURO[currency]!;
      expect(euros, currency).toBeGreaterThan(880);
      expect(euros, currency).toBeLessThan(1_120);
    }
  });
});
