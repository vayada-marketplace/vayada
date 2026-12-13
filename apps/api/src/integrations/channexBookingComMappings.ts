/**
 * VAY-2658 (self-serve part 4): a Booking.com channel's saved matches as Channex wants them, its `rate_plans`. Pure:
 * nothing here calls Channex.
 *
 * Channex maps one of our rates per guest count to one Booking.com rate (docs.channex.io, Booking.com). Each guest
 * count of ours has a rate id of its own. Exactly one mapping per Booking.com rate is primary: it also sends the free
 * rooms and the rules. A `Standard` rate has one price, so it gets one mapping; any other pricing model gets one per
 * guest count that both sides have. The pricing model and the read-only flag are sent back as Booking.com gave them.
 */

/** A Booking.com rate as `mapping_details` has it. */
export type BookingComRateDetails = Readonly<{
  externalRoomId: string;
  externalRateId: string;
  /** "Standard", "OBP", "RLO" …, passed on as it came. */
  pricingType: string;
  maxPersons: number | null;
  /** The guest counts the rate has prices for; empty for `Standard`. */
  occupancies: readonly number[];
  readonly: boolean;
}>;
/** An offer's rate in Channex: the id per guest count, and which count is its primary one. */
export type ChannexOfferRate = Readonly<{
  offerId: string;
  primaryOccupancy: number;
  options: readonly Readonly<{ occupancy: number; ratePlanId: string }>[];
}>;
export type BookingComMapping = Readonly<{
  rate_plan_id: string;
  settings: Readonly<{
    room_type_code: number | string;
    rate_plan_code: number | string;
    occupancy: number;
    pricing_type: string;
    primary_occ: boolean;
    readonly: boolean;
    derived_option: ChannexDerivedOption;
  }>;
}>;
export type ChannexDerivedOption = Readonly<{
  rate?: readonly (readonly ["increase_by_percent", string])[];
  stop_sell?: readonly (readonly ["set", true])[];
}>;

/** What goes out on top of the rate: the markup, and no sales while the channel isn't live or is paused. */
export function channexDerivedOption(
  input: Readonly<{ markupPercent: string; stopSell: boolean }>,
): ChannexDerivedOption {
  return {
    ...(Number(input.markupPercent) > 0
      ? { rate: [["increase_by_percent", input.markupPercent]] as const }
      : {}),
    ...(input.stopSell ? { stop_sell: [["set", true]] as const } : {}),
  };
}

export type BookingComMappings =
  | Readonly<{ kind: "mappings"; ratePlans: readonly BookingComMapping[] }>
  /** A match that can't be sent: the channel no longer has the rate, we have no rate for the offer, or no guest
   * count is on both sides. Nothing is mapped then, rather than a part of what the owner matched. */
  | Readonly<{
      kind: "unusable";
      reason: "channel_rate_missing" | "offer_rate_missing" | "no_common_guests";
      externalRoomId: string;
      externalRateId: string;
    }>;

/** Every placed rate of the matched rooms, in a fixed order, so that the same matches always give the same list. */
export function bookingComMappings(
  input: Readonly<{
    matches: readonly Readonly<{
      externalRoomId: string;
      rates: readonly Readonly<{ externalRateId: string; offerId: string | null }>[];
    }>[];
    channelRates: readonly BookingComRateDetails[];
    offerRates: readonly ChannexOfferRate[];
    markupPercent: string;
    stopSell: boolean;
  }>,
): BookingComMappings {
  const derivedOption = channexDerivedOption(input);
  const ratePlans: BookingComMapping[] = [];
  for (const { externalRoomId, rates } of input.matches)
    for (const { externalRateId, offerId } of rates) {
      if (offerId === null) continue;
      const unusable = (
        reason: Extract<BookingComMappings, { kind: "unusable" }>["reason"],
      ): BookingComMappings => ({ kind: "unusable", reason, externalRoomId, externalRateId });
      const channel = input.channelRates.find(
        (rate) => rate.externalRoomId === externalRoomId && rate.externalRateId === externalRateId,
      );
      if (!channel) return unusable("channel_rate_missing");
      const offer = input.offerRates.find((rate) => rate.offerId === offerId);
      if (!offer?.options.length) return unusable("offer_rate_missing");
      const sold = soldOccupancies(channel, offer);
      if (!sold.length) return unusable("no_common_guests");
      const primary = sold.includes(offer.primaryOccupancy)
        ? offer.primaryOccupancy
        : Math.max(...sold);
      for (const occupancy of sold)
        ratePlans.push({
          rate_plan_id: offer.options.find((option) => option.occupancy === occupancy)!.ratePlanId,
          settings: {
            room_type_code: code(externalRoomId),
            rate_plan_code: code(externalRateId),
            occupancy,
            pricing_type: channel.pricingType,
            primary_occ: occupancy === primary,
            readonly: channel.readonly,
            derived_option: derivedOption,
          },
        });
    }
  return { kind: "mappings", ratePlans: [...ratePlans].sort(byRateAndGuests) };
}

/** The guest counts both sides have. A rate with one price (`Standard`) is sold once, at our price for as many guests
 * as it takes, or for our most when it takes more. */
function soldOccupancies(channel: BookingComRateDetails, offer: ChannexOfferRate): number[] {
  const ours = offer.options.map((option) => option.occupancy);
  if (channel.occupancies.length)
    return ours
      .filter((occupancy) => channel.occupancies.includes(occupancy))
      .sort((a, b) => a - b);
  const most = Math.max(...ours);
  const guests = Math.min(channel.maxPersons ?? most, most);
  return ours.includes(guests) ? [guests] : [];
}

/** Booking.com's ids are numbers, and Channex's own examples send them as numbers. */
function code(id: string): number | string {
  const value = Number(id);
  return /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(value) ? value : id;
}

function byRateAndGuests(a: BookingComMapping, b: BookingComMapping): number {
  const key = ({ settings }: BookingComMapping) =>
    `${settings.room_type_code}:${settings.rate_plan_code}`;
  return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.settings.occupancy - b.settings.occupancy;
}

/**
 * Whether Channex's channel holds exactly these mappings: none missing, none more, each with our settings. Channex
 * adds settings of its own, which don't count. A number and its text are the same id.
 */
export function holdsBookingComMappings(
  expected: readonly BookingComMapping[],
  channelRatePlans: unknown,
): boolean {
  if (!Array.isArray(channelRatePlans) || channelRatePlans.length !== expected.length) return false;
  const held = new Set(channelRatePlans.map(mappingKey));
  return (
    held.size === expected.length && expected.every((mapping) => held.has(mappingKey(mapping)))
  );
}

function mappingKey(value: unknown): string {
  const mapping = record(value);
  const settings = record(mapping.settings);
  const derived = record(settings.derived_option);
  const rules = (key: string) =>
    Array.isArray(derived[key])
      ? (derived[key] as unknown[]).map((rule) =>
          Array.isArray(rule)
            ? [rule[0], typeof rule[1] === "boolean" ? rule[1] : Number(rule[1])]
            : rule,
        )
      : [];
  return JSON.stringify([
    mapping.rate_plan_id,
    String(settings.room_type_code),
    String(settings.rate_plan_code),
    Number(settings.occupancy),
    settings.pricing_type,
    settings.primary_occ === true,
    settings.readonly === true,
    rules("rate"),
    rules("stop_sell"),
    rules("min_stay_arrival"),
    rules("min_stay_through"),
  ]);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
