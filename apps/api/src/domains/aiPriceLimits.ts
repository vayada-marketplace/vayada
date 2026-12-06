// The limits of a bulk price change made by AI (VAY-2526, design page §6). An AI app may change
// at most 30 prices at once and move a price by at most 15% (half the Ask AI chat's 60 and 30%,
// as in the AI actions note §4.3). Minimum stays are held the same way: at most 30 at once, and
// at most 30 nights. vayada checks them when the AI asks (no card is made past a
// limit), and the pricing route checks them again for every change an AI request makes. Only AI
// apps (MCP) make price changes in v1, so the route holds every AI request to their numbers.
import type { PricingBulkChangePlan } from "./pricingBulkChange.js";

export const AI_PRICE_LIMITS = {
  maxPrices: 30,
  maxMoveBasisPoints: 1500,
  maxMinStays: 30,
  maxMinStayNights: 30,
} as const;

export type AiPriceLimits = { [K in keyof typeof AI_PRICE_LIMITS]: number };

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
  if (plan.maxMoveBasisPoints > limits.maxMoveBasisPoints)
    breaches.push(
      `AI can move a price by ${limits.maxMoveBasisPoints / 100}% at most. Make bigger changes in Rooms & Rates.`,
    );
  if (plan.minStay.length > limits.maxMinStays)
    breaches.push(
      `This is ${plan.minStay.length} minimum stays. AI can change ${limits.maxMinStays} at once. Ask for fewer nights or fewer room types.`,
    );
  if (plan.minStay.some((cell) => cell.toNights > limits.maxMinStayNights))
    breaches.push(
      `AI can set a minimum stay of ${limits.maxMinStayNights} nights at most. Set longer ones in Rooms & Rates.`,
    );
  return breaches;
}
