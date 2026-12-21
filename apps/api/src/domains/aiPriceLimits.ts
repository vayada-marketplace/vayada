// The limits of a bulk price change made by AI (VAY-2526, design page §6; VAY-2641, coordinator
// 2026-12-08). An AI app may change prices for at most 90 nights still to come, at most 1,000
// prices and 1,000 minimum stays at once, move a price by at most 15% and set a minimum stay of at
// most 30 nights. vayada checks them when the AI asks (no card is made past a limit), and the
// pricing route checks them again for every change an AI request makes. Only AI apps (MCP) make
// price changes, so the route holds every AI request to these numbers.
import {
  pricingBulkChangeNights,
  type PricingBulkChangePlan,
  type PricingBulkChangeRequest,
} from "./pricingBulkChange.js";

export const AI_PRICE_LIMITS = {
  maxNights: 90,
  maxPrices: 1000,
  maxMoveBasisPoints: 1500,
  maxMinStays: 1000,
  maxMinStayNights: 30,
} as const;

export type AiPriceLimits = { [K in keyof typeof AI_PRICE_LIMITS]: number };

const moveBreach = (limits: AiPriceLimits) =>
  `AI can move a price by ${limits.maxMoveBasisPoints / 100}% at most. Make bigger changes in Rooms & Rates.`;
const stayBreach = (limits: AiPriceLimits) =>
  `AI can set a minimum stay of ${limits.maxMinStayNights} nights at most. Set longer ones in Rooms & Rates.`;

/** Each limit the change goes past, in the words the AI and the person read; empty inside them. */
export function aiPriceLimitBreaches(
  plan: Pick<PricingBulkChangePlan, "prices" | "maxMoveBasisPoints" | "minStay">,
  limits: AiPriceLimits = AI_PRICE_LIMITS,
): string[] {
  const breaches: string[] = [];
  if (plan.prices.length > limits.maxPrices)
    breaches.push(
      `This is ${plan.prices.length} prices. AI can change ${limits.maxPrices} at once. Ask for fewer nights or fewer room types.`,
    );
  if (plan.maxMoveBasisPoints > limits.maxMoveBasisPoints) breaches.push(moveBreach(limits));
  if (plan.minStay.length > limits.maxMinStays)
    breaches.push(
      `This is ${plan.minStay.length} minimum stays. AI can change ${limits.maxMinStays} at once. Ask for fewer nights or fewer room types.`,
    );
  if (plan.minStay.some((cell) => cell.toNights > limits.maxMinStayNights))
    breaches.push(stayBreach(limits));
  return breaches;
}

/**
 * The limits a request goes past before any price is read: a percentage, a minimum stay, or more
 * nights still to come than AI may change. The nights keep an AI app from making vayada plan a
 * whole year on every ask. A night counts from yesterday (UTC): the hotel's today may be behind.
 */
export function aiPriceRequestBreaches(
  request: Readonly<{
    from?: unknown;
    through?: unknown;
    weekdays?: unknown;
    change?: unknown;
    minStayNights?: unknown;
  }>,
  now: Date,
  limits: AiPriceLimits = AI_PRICE_LIMITS,
): string[] {
  const breaches: string[] = [];
  if (typeof request.from === "string" && typeof request.through === "string") {
    const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const nights = pricingBulkChangeNights(request as PricingBulkChangeRequest).filter(
      (night) => night >= yesterday,
    ).length;
    if (nights > limits.maxNights)
      breaches.push(
        `This asks for ${nights} nights. AI can change prices for ${limits.maxNights} nights at most. Ask for fewer nights.`,
      );
  }
  const change = request.change as { kind?: unknown; basisPoints?: unknown } | undefined;
  if (
    change?.kind === "percent" &&
    typeof change.basisPoints === "number" &&
    Math.abs(change.basisPoints) > limits.maxMoveBasisPoints
  )
    breaches.push(moveBreach(limits));
  if (typeof request.minStayNights === "number" && request.minStayNights > limits.maxMinStayNights)
    breaches.push(stayBreach(limits));
  return breaches;
}

/** vayada's no to an AI price change past a limit: the limits, which it goes past, and who can. */
export function aiPriceRefusal(
  breaches: readonly string[],
  limits: AiPriceLimits = AI_PRICE_LIMITS,
): string {
  return [
    `vayada can't make this change. AI can change prices for at most ${limits.maxNights} nights ` +
      `still to come, at most ${limits.maxPrices} prices and ${limits.maxMinStays} minimum stays ` +
      `at once, move a price by at most ${limits.maxMoveBasisPoints / 100}% and set a minimum ` +
      `stay of at most ${limits.maxMinStayNights} nights.`,
    ...breaches,
    "The person can change these prices by hand in Rooms & Rates.",
  ].join("\n");
}

/**
 * VAY-2728: the most an AI app may set as a new hotel's first price per night, in its currency
 * (1,000 euros, scaled per currency: Flamur, 2026-12-20). Every currency a hotel can have is here
 * (VAY-2737); one that isn't has no AI first price: the person sets it in Rooms & Rates.
 *
 * Rounded amounts, not live rates. Checked against the European Central Bank's reference rates of
 * 2026-12-18; for AED, LKR, RUB and VND, which it doesn't publish, open.er-api.com's of 2026-12-21;
 * for BGN and HRK the fixed euro rates. The rates are in aiPriceLimits.test.ts.
 */
export const AI_FIRST_PRICE_CEILING: Readonly<Record<string, string>> = {
  EUR: "1000",
  USD: "1100",
  GBP: "860",
  CHF: "960",
  AUD: "1700",
  NZD: "1900",
  CAD: "1500",
  SGD: "1500",
  IDR: "18000000",
  THB: "38000",
  MYR: "5000",
  JPY: "170000",
  AED: "3900",
  BGN: "1950",
  BRL: "6000",
  CNY: "7200",
  CZK: "24500",
  DKK: "7500",
  HKD: "8400",
  HRK: "7500",
  HUF: "365000",
  INR: "100000",
  KRW: "1400000",
  LKR: "360000",
  MXN: "21000",
  NOK: "10500",
  PHP: "70000",
  PLN: "4400",
  RON: "5300",
  RUB: "90000",
  SEK: "11000",
  TRY: "55000",
  VND: "28000000",
};

/** Why an AI may not set this first price per night ("120.50"), or null within the ceiling. */
export function aiFirstPriceBreach(pricePerNight: string, currency: string): string | null {
  const ceiling = AI_FIRST_PRICE_CEILING[currency];
  if (!ceiling) return `AI can't set prices in ${currency}. The person sets them in Rooms & Rates.`;
  const [whole = "", fraction = ""] = pricePerNight.trim().split(".");
  const over =
    BigInt(whole || "0") > BigInt(ceiling) ||
    (BigInt(whole || "0") === BigInt(ceiling) && /[1-9]/.test(fraction));
  return over
    ? `AI can set a price of at most ${ceiling} ${currency} a night. The person sets higher prices in Rooms & Rates.`
    : null;
}
