/**
 * VAY-2675 (decisions 298 and 300): what changed between an offer's published setting and the rate Channex has for it,
 * and so what happens to the rate. Pure: nothing here calls Channex.
 *
 * Measured on Channex staging (2026-12-14) with a rate mapped to a Booking.com channel: its meals can be changed in
 * place, and its ids and the mapping stay. Its guest counts and its currency can't: Channex answers 200 and changes
 * nothing.
 */
import type { planChannexOfferConfiguration } from "./channexOfferConfiguration.js";

export type ChannexOfferConfiguration = Extract<
  ReturnType<typeof planChannexOfferConfiguration>,
  { kind: "planned" }
>["configuration"];

export type ChannexOfferChange =
  /** The rate is what the hotel published. */
  | Readonly<{ kind: "none" }>
  /** Only the meals: the rate is changed in place. Guest counts added at the same time stay unsold (`addedGuests`). */
  | Readonly<{ kind: "meals"; from: string; to: string; addedGuests: readonly number[] }>
  /** The room takes more guests now: the rate goes on for the guest counts it has. */
  | Readonly<{ kind: "more_guests"; addedGuests: readonly number[] }>
  /** It can't be sold as it is, and the rate can't be changed: closed until it's updated by hand. */
  | Readonly<{ kind: "closed"; reason: "currency_changed" | "fewer_guests" | "setting_changed" }>;

/** `rate`: the configuration stored with the active version, as JSON. */
export function channexOfferChange(
  published: ChannexOfferConfiguration,
  rate: unknown,
): ChannexOfferChange {
  const stored = rateConfiguration(rate);
  // Something we never change by ourselves: another way of selling, or a rate we can't read.
  if (
    !stored ||
    stored.sell_mode !== published.sell_mode ||
    stored.rate_mode !== published.rate_mode ||
    stored.parent_rate_plan_id !== published.parent_rate_plan_id ||
    stored.inherit_rate !== published.inherit_rate
  )
    return { kind: "closed", reason: "setting_changed" };
  if (stored.currency !== published.currency) return { kind: "closed", reason: "currency_changed" };
  const guests = new Set(published.options.map((option) => option.occupancy));
  // A guest count the hotel no longer takes would still be for sale.
  if (stored.options.some((option) => !guests.has(option.occupancy)))
    return { kind: "closed", reason: "fewer_guests" };
  const held = new Set(stored.options.map((option) => option.occupancy));
  const addedGuests = [...guests].filter((occupancy) => !held.has(occupancy)).sort((a, b) => a - b);
  if (stored.meal_type !== published.meal_type)
    return { kind: "meals", from: stored.meal_type, to: published.meal_type, addedGuests };
  return addedGuests.length ? { kind: "more_guests", addedGuests } : { kind: "none" };
}

/** What the rate is or becomes: the published setting with only the guest counts the rate has. */
export function channexRateConfiguration(
  published: ChannexOfferConfiguration,
  rate: unknown,
): ChannexOfferConfiguration | null {
  const stored = rateConfiguration(rate);
  return stored && { ...published, options: stored.options };
}

function rateConfiguration(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rate = value as Record<string, unknown>;
  const options = rate.options;
  if (
    typeof rate.currency !== "string" ||
    typeof rate.meal_type !== "string" ||
    !Array.isArray(options) ||
    !options.length ||
    !options.every(
      (option): option is { occupancy: number; is_primary: boolean } =>
        !!option &&
        typeof option === "object" &&
        Number.isSafeInteger((option as { occupancy?: unknown }).occupancy) &&
        typeof (option as { is_primary?: unknown }).is_primary === "boolean",
    ) ||
    // Exactly one guest count carries the rate's rules.
    options.filter((option) => option.is_primary).length !== 1 ||
    new Set(options.map((option) => option.occupancy)).size !== options.length
  )
    return null;
  return {
    sell_mode: rate.sell_mode,
    rate_mode: rate.rate_mode,
    parent_rate_plan_id: rate.parent_rate_plan_id,
    inherit_rate: rate.inherit_rate,
    currency: rate.currency,
    meal_type: rate.meal_type,
    options: options.map(({ occupancy, is_primary }) => ({ occupancy, is_primary })),
  };
}
