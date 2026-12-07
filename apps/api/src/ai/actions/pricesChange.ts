// Changing many prices at once from an AI app (VAY-2526 part 2; coordinator answers 2026-12-05
// and 2026-12-06): one percentage or amount across the main rates of some or all room types for a
// range of nights, optionally with a minimum stay. Ask first: when the AI asks, vayada reads the
// published prices as the person, plans the change (domains/pricingBulkChange.ts) and keeps the
// exact prices and minimum stays it found; the card shows them, and the route publishes only those
// (it plans again and refuses anything else). Past the AI's limits, or when nothing would change,
// vayada says no and makes no card.
import {
  parsePricingConfiguration,
  pricingDate,
  type PricingConfiguration,
} from "@vayada/domain-pms";
import { z } from "zod";

import { aiPriceLimitBreaches, aiPriceRefusal } from "../../domains/aiPriceLimits.js";
import {
  planPricingBulkChange,
  type PricingBulkChangePlan,
  type PricingBulkChangeProblem,
  type PricingBulkChangeRequest,
} from "../../domains/pricingBulkChange.js";
import { defineChangeAction, type ChangeRefusal } from "./defineChangeAction.js";

/** What the bulk change's read gives: the published prices the change is planned from. */
export type PricesChangeBasis = {
  revision: number;
  currency: string;
  rooms: PricingConfiguration[];
  /** Today on the property's calendar. */
  today: string;
  /** "statement": the Yes is the person's "all mandatory charges included" statement. */
  charges: "fixed_policy" | "statement";
};

const BASIS_KEYS = ["charges", "currency", "revision", "rooms", "today"];
/** The read's answer, or null when it is not one. */
export function parsePricesChangeBasis(answer: unknown): PricesChangeBasis | null {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return null;
  const v = answer as Record<string, unknown>;
  if (Object.keys(v).sort().join() !== BASIS_KEYS.join()) return null;
  if (!Number.isSafeInteger(v.revision) || (v.revision as number) < 1) return null;
  if (typeof v.currency !== "string" || !pricingDate(v.today)) return null;
  if (v.charges !== "fixed_policy" && v.charges !== "statement") return null;
  if (!Array.isArray(v.rooms)) return null;
  const rooms: PricingConfiguration[] = [];
  for (const room of v.rooms) {
    const parsed = parsePricingConfiguration(room);
    if (!parsed) return null;
    rooms.push(parsed);
  }
  return {
    revision: v.revision as number,
    currency: v.currency,
    rooms,
    today: v.today as string,
    charges: v.charges,
  };
}

const REQUEST_KEYS = [
  "roomTypeIds",
  "from",
  "through",
  "weekdays",
  "change",
  "rounding",
  "minStayNights",
] as const;
/** The change the AI asked for, out of the change's input. */
export function pricesChangeRequest(
  input: Readonly<Record<string, unknown>>,
): PricingBulkChangeRequest {
  return Object.fromEntries(
    REQUEST_KEYS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]),
  ) as PricingBulkChangeRequest;
}

/** vayada's words when the planner can't make the change from the prices published now. */
const PROBLEMS: Readonly<Record<PricingBulkChangeProblem, ChangeRefusal>> = {
  // No active room type with prices, or prices the planner can't read: retrying won't help.
  invalid: {
    code: "invalid_input",
    message:
      "vayada can't plan this change from this property's published prices. The person can " +
      "change these prices in Rooms & Rates.",
  },
  unknown_room: {
    code: "not_found",
    message: "A room type this change names is not there (any more). Check it with rooms_list.",
  },
  nights_passed: { code: "invalid_input", message: "These nights have already passed." },
  nothing_to_change: {
    code: "invalid_input",
    message:
      "Nothing would change. On these nights every price has passed, is closed, has its own " +
      "price (set by hand or by an earlier change), is priced per guest or would stay the same. " +
      "Own prices and prices per guest are changed in Rooms & Rates.",
  },
  price_not_positive: {
    code: "invalid_input",
    message: "A price would drop to zero or below.",
  },
  max_stay_shorter: {
    code: "invalid_input",
    message:
      "A rate's maximum stay on these nights is shorter than the minimum stay asked for. " +
      "Change it in Rooms & Rates.",
  },
};

type Assessed = {
  basis: PricesChangeBasis;
  planned:
    | { ok: true; plan: PricingBulkChangePlan }
    | { ok: false; problem: PricingBulkChangeProblem };
};
// The refusal and the pick look at the same answer: plan it once.
const assessed = new WeakMap<object, { input: unknown; value: Assessed }>();

/** The change planned from the read's answer. Throws on an answer of another shape. */
export function assessPricesChange(
  answer: unknown,
  input: Readonly<Record<string, unknown>>,
): Assessed {
  const key = answer && typeof answer === "object" ? answer : null;
  const hit = key ? assessed.get(key) : undefined;
  if (hit && hit.input === input) return hit.value;
  const basis = parsePricesChangeBasis(answer);
  if (!basis) throw new Error("not a bulk price change's read");
  const planned = planPricingBulkChange(basis.rooms, pricesChangeRequest(input), basis.today);
  const value = { basis, planned };
  if (key) assessed.set(key, { input, value });
  return value;
}

const MINOR = /^(0|[1-9][0-9]{0,17})$/;
const offerId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim());
const nightCell = { roomTypeId: z.uuid(), offerId, date: z.iso.date() };

export const pricesChange = defineChangeAction({
  name: "prices_change",
  version: 1,
  description:
    "Changes the published price of every main rate of some room types (roomTypeIds from " +
    "rooms_list, or leave it out for all) on each night from `from` through `through` " +
    "(YYYY-MM-DD, both included), optionally only on some weekdays (0 = Monday, " +
    '6 = Sunday). change is a percentage ({kind: "percent", basisPoints: 1500} is +15%) or an ' +
    'amount ({kind: "amount", deltaMinor: "4000"} is +40.00, in minor units as in pricing_get). ' +
    'rounding "whole" rounds new prices to whole currency units, "none" keeps them exact. Linked ' +
    "rates follow. minStayNights optionally sets a minimum stay for arrivals on those nights. " +
    "Passed and closed nights, and nights with their own price, stay as they are. At most 30 " +
    "nights still to come, 30 prices and 30 minimum stays at once, a move of at most 15%, a " +
    "minimum stay of at most 30 nights. The person confirms it in vayada, with every price, " +
    "before it runs.",
  route: "POST /api/pms/properties/:propertyId/pricing-v2/bulk-change",
  body: z.strictObject({
    roomTypeIds: z.array(z.uuid()).min(1).max(100).optional(),
    from: z.iso.date(),
    through: z.iso.date(),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    change: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("percent"),
        basisPoints: z.number().int().min(-9999).max(100000),
      }),
      z.strictObject({
        kind: z.literal("amount"),
        deltaMinor: z.string().regex(/^(0|-?[1-9][0-9]{0,17})$/),
      }),
    ]),
    rounding: z.enum(["none", "whole"]),
    minStayNights: z.number().int().min(1).max(365).optional(),
    // The preconditions: what vayada read and planned when the AI asked (the card shows them).
    expectedRevision: z.number().int().min(1).max(2_147_483_647),
    prices: z
      .array(
        z.strictObject({
          ...nightCell,
          fromMinor: z.string().regex(MINOR),
          toMinor: z.string().regex(MINOR),
        }),
      )
      .max(5000),
    minStay: z
      .array(
        z.strictObject({
          ...nightCell,
          fromNights: z.number().int().min(1).max(2_147_483_647),
          toNights: z.number().int().min(1).max(365),
        }),
      )
      .max(5000),
    chargesStatement: z.boolean(),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision", "prices", "minStay", "chargesStatement"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/pricing-v2/bulk-change",
    // The read answers 404 while the property has never published prices.
    missing: {
      code: "not_found",
      message:
        "This property has no published prices yet. The person sets them up in Rooms & Rates.",
    },
    refusal(answer, input) {
      const { planned } = assessPricesChange(answer, input);
      if (!planned.ok) return PROBLEMS[planned.problem];
      const limits = aiPriceLimitBreaches(planned.plan);
      return limits.length > 0
        ? { code: "outside_limits", message: aiPriceRefusal(limits), limits }
        : null;
    },
    pick(answer, input) {
      const { basis, planned } = assessPricesChange(answer, input);
      if (!planned.ok) return null;
      return {
        expectedRevision: basis.revision,
        prices: planned.plan.prices,
        minStay: planned.plan.minStay,
        // The card shows the statement exactly when the change needs it; the Yes gives it.
        chargesStatement: basis.charges === "statement",
      };
    },
  },
  authoritySites: ["replacement_pricing"],
  group: "ask",
  // Prices ask first also once Undo exists, until decided otherwise (design page: v1 Ask first).
  groupAfterUndo: "ask",
  permission: "pms.rooms_rates.manage",
  output: z.object({
    revision: z.number(),
    replayed: z.boolean(),
    prices: z.number(),
    minStay: z.number(),
  }),
  // Offered to AI apps (VAY-2526 part 3); its card shows every price on the one-tap page.
  surfaces: ["mcp"],
  reviewedBy: "VAY-2526",
});
