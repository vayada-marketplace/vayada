// VAY-2728 (AI onboarding from an Airbnb link, VAY-2721; Flamur's answers 2026-12-20): a new
// hotel's first price for one room type, from the AI app. One price a night for all nights, free
// cancellation until 1, 3, 7 or 14 days before arrival, paid at the hotel. At most 1,000 EUR a
// night (scaled per currency, AI_FIRST_PRICE_CEILING). The AI app names the price back
// (confirmAmount, MCP's "price" mark): that call is also the owner's statement that the price
// includes all mandatory taxes and fees. No Undo: while the booking page was never published
// (setupOnly), setting the price again replaces it; prices set up in Rooms & Rates stay.
import { firstRunPriceMinor } from "@vayada/domain-booking";
import { z } from "zod";

import { aiFirstPriceBreach } from "../../domains/aiPriceLimits.js";
import { defineChangeAction, type ChangeRefusal } from "./defineChangeAction.js";

const FIRST_PRICES_ROUTE = "GET /api/pms/properties/:propertyId/pricing-v2/first-prices";

/** GET .../first-prices: the published revision, the currency and each room type's state. */
const basisSchema = z.object({
  revision: z.number().int().min(0),
  currency: z.string().nullable(),
  rooms: z.array(
    z.object({
      roomTypeId: z.string(),
      state: z.enum(["none", "placeholder", "first_price", "set_in_vayada"]),
    }),
  ),
});
type FirstPricesBasis = z.infer<typeof basisSchema>;

/** The read's answer; throws on an answer of another shape (the read is then "unavailable"). */
export function parseFirstPricesBasis(answer: unknown): FirstPricesBasis {
  return basisSchema.parse(answer);
}

const roomOf = (basis: FirstPricesBasis, roomTypeId: unknown) =>
  typeof roomTypeId === "string"
    ? basis.rooms.find((room) => room.roomTypeId.toLowerCase() === roomTypeId.toLowerCase())
    : undefined;

const NO_ROOM: ChangeRefusal = {
  code: "not_found",
  message:
    "This room type is not there (any more), or isn't active. Check it with room_types_list.",
};
const NO_CURRENCY: ChangeRefusal = {
  code: "invalid_input",
  message: "This hotel has no currency yet. The person sets it up in vayada first.",
};
const SET_IN_VAYADA: ChangeRefusal = {
  code: "invalid_input",
  message:
    "This room type's prices are set up in Rooms & Rates, so the AI doesn't change them. The " +
    "person changes them there.",
};

/** Why vayada refuses the price on what it read; null when it may be set. */
export function firstPriceRefusal(
  answer: unknown,
  input: Readonly<Record<string, unknown>>,
): ChangeRefusal | null {
  const basis = parseFirstPricesBasis(answer);
  const room = roomOf(basis, input.roomTypeId);
  if (!room) return NO_ROOM;
  if (!basis.currency) return NO_CURRENCY;
  if (room.state === "set_in_vayada") return SET_IN_VAYADA;
  // The price rule the route builds with: above 0, the currency's decimals and price step. Told
  // before the person confirms a price the route would refuse.
  if (firstRunPriceMinor(String(input.pricePerNight), basis.currency) === null) {
    return {
      code: "invalid_input",
      message: `vayada can't set ${String(input.pricePerNight)} ${basis.currency} a night: use a price above 0 in whole units or the currency's usual cents.`,
    };
  }
  const breach = aiFirstPriceBreach(String(input.pricePerNight), basis.currency);
  return breach ? { code: "outside_limits", message: breach, limits: ["price_ceiling"] } : null;
}

export const pricesSetInitial = defineChangeAction({
  name: "prices_set_initial",
  version: 1,
  description:
    "Sets a new hotel's first price for one room type (roomTypeId from room_types_list): one price a " +
    'night for every night (pricePerNight in the hotel\'s currency, e.g. "120" or "120.50"), ' +
    "free cancellation until freeCancellationDays (1, 3, 7 or 14) days before arrival, paid at " +
    "the hotel. At most 1000 EUR a night (or the same in the hotel's currency). The person's " +
    "confirmation also states that the price includes all mandatory taxes and fees. Call it " +
    "once per room type; calling it again for the same room replaces the price it set. Prices " +
    "the person set up in Rooms & Rates are not changed. No Undo. Only while the booking page " +
    "isn't live; a live hotel changes its prices in vayada.",
  route: "POST /api/pms/properties/:propertyId/pricing-v2/first-prices",
  body: z.strictObject({
    roomTypeId: z.uuid(),
    pricePerNight: z.string().regex(/^(0|[1-9][0-9]{0,14})(\.[0-9]{1,3})?$/),
    freeCancellationDays: z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(14)]),
    // The precondition: the published revision vayada read (0 while nothing is published).
    expectedRevision: z.number().int().min(0).max(2_147_483_646),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision"],
  currentState: {
    route: FIRST_PRICES_ROUTE,
    refusal: firstPriceRefusal,
    pick(answer, input) {
      const basis = parseFirstPricesBasis(answer);
      return roomOf(basis, input.roomTypeId) ? { expectedRevision: basis.revision } : null;
    },
    // The price the AI app names back (MCP's "price" mark): the price a night, in the currency.
    money(answer, _values, input) {
      const basis = parseFirstPricesBasis(answer);
      const price = input?.pricePerNight;
      return basis.currency && typeof price === "string"
        ? { amountDecimal: price, currency: basis.currency }
        : null;
    },
  },
  setupOnly: true,
  authoritySites: ["replacement_pricing"],
  group: "ask",
  // Setup changes count once against their own cap. No Undo: setting the price again replaces
  // it while the hotel was never published.
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: z.object({
    revision: z.number(),
    replayed: z.boolean(),
    roomTypeId: z.string(),
    currency: z.string(),
    freeCancellationDays: z.number(),
  }),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2728",
});
