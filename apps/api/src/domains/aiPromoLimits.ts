// The limits of a promo code made by AI (VAY-2527, decision 257): a percentage of at most 20% off,
// an end date at most 90 days away, at most 20 uses, and switched off until a person turns it on.
// vayada checks them when the AI asks (no card is made past a limit), and the promo route checks
// them again for every code an AI change makes.

export const AI_PROMO_LIMITS = { maxPercent: 20, maxDaysAhead: 90, maxUses: 20 } as const;

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The fields of a promo code the limits look at, as the AI or the route has them. */
export type AiPromoAsk = Readonly<{
  discountType?: unknown;
  discountValue?: unknown;
  validUntil?: unknown;
  maxUses?: unknown;
  isActive?: unknown;
}>;

/** Today as YYYY-MM-DD in UTC. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

const isDay = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** "Fri 5 Mar 2027" */
export function promoDayText(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The last end date a code made by AI may have. */
export function lastAiPromoDay(today: string): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) + AI_PROMO_LIMITS.maxDaysAhead * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Each limit the code goes past, in the person's words; empty when it stays inside them. */
export function aiPromoLimitBreaches(ask: AiPromoAsk, today: string): string[] {
  const { maxPercent, maxDaysAhead, maxUses } = AI_PROMO_LIMITS;
  const lastDay = lastAiPromoDay(today);
  const breaches: string[] = [];
  if (ask.discountType !== "percentage") {
    breaches.push(
      `An amount off: a code made by AI takes a percentage, at most ${maxPercent}% off.`,
    );
  } else {
    const percent = Number(ask.discountValue);
    if (!(percent > 0 && percent <= maxPercent)) {
      breaches.push(`${String(ask.discountValue)}% off: at most ${maxPercent}% off.`);
    }
  }
  if (!isDay(ask.validUntil)) {
    breaches.push(
      `No end date: it needs one, at most ${maxDaysAhead} days away (${promoDayText(lastDay)}).`,
    );
  } else if (ask.validUntil > lastDay) {
    breaches.push(
      `Ends ${promoDayText(ask.validUntil)}: at most ${maxDaysAhead} days away (${promoDayText(lastDay)}).`,
    );
  } else if (ask.validUntil < today) {
    breaches.push(`Ends ${promoDayText(ask.validUntil)}: that day has passed.`);
  }
  if (ask.maxUses === undefined || ask.maxUses === null) {
    breaches.push(`No use limit: it needs one, at most ${maxUses} uses.`);
  } else if (!(Number.isInteger(ask.maxUses) && (ask.maxUses as number) <= maxUses)) {
    breaches.push(`${String(ask.maxUses)} uses: at most ${maxUses} uses.`);
  }
  if (ask.isActive !== false) {
    breaches.push("Switched on: a code made by AI starts switched off.");
  }
  return breaches;
}

/** vayada's answer when a code goes past a limit: the AI app and the chat show these words. */
export function aiPromoRefusal(breaches: readonly string[]): string {
  const { maxPercent, maxDaysAhead, maxUses } = AI_PROMO_LIMITS;
  return [
    `vayada can't make this code. Codes made by AI can be at most ${maxPercent}% off, need an end ` +
      `date at most ${maxDaysAhead} days away and at most ${maxUses} uses.`,
    ...breaches,
    "The person can make this code by hand in Booking Admin › Promos.",
  ].join("\n");
}
