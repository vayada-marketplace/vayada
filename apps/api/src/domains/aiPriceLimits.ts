// The limits of a bulk price change made by AI (VAY-2526, design page §6). An AI app may change
// at most 30 prices at once and move a price by at most 15% (half the Ask AI chat's 60 and 30%,
// as in the AI actions note §4.3). Minimum stays are held the same way: at most 30 at once, and
// at most 30 nights. vayada checks them when the AI asks (no card is made past a
// limit), and the pricing route checks them again for every change an AI request makes. Only AI
// apps (MCP) make price changes in v1, so the route holds every AI request to their numbers.
import {
  pricingBulkChangeNights,
  type PricingBulkChangePlan,
  type PricingBulkChangeRequest,
} from "./pricingBulkChange.js";

export const AI_PRICE_LIMITS = {
  maxPrices: 30,
  maxMoveBasisPoints: 1500,
  maxMinStays: 30,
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
 * nights still to come than prices or minimum stays AI may change (every night asked changes at
 * least one, or is left as it is). The nights keep an AI app from making vayada plan a whole year
 * on every ask. A night counts from yesterday (UTC): the hotel's today may be behind.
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
  const most = Math.max(limits.maxPrices, limits.maxMinStays);
  if (typeof request.from === "string" && typeof request.through === "string") {
    const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const nights = pricingBulkChangeNights(request as PricingBulkChangeRequest).filter(
      (night) => night >= yesterday,
    ).length;
    if (nights > most)
      breaches.push(
        `This asks for ${nights} nights. AI can change ${most} prices at once, so at most ${most} nights. Ask for fewer nights.`,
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
    `vayada can't make this change. AI can change at most ${limits.maxPrices} prices and ` +
      `${limits.maxMinStays} minimum stays at once, move a price by at most ` +
      `${limits.maxMoveBasisPoints / 100}% and set a minimum stay of at most ` +
      `${limits.maxMinStayNights} nights.`,
    ...breaches,
    "The person can change these prices by hand in Rooms & Rates.",
  ].join("\n");
}
