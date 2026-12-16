/**
 * VAY-2658 (self-serve part 4): a Booking.com channel's saved matches as Channex wants them, its `rate_plans`. Pure:
 * nothing here calls Channex.
 *
 * Channex maps one of our rates per guest count to one Booking.com rate (docs.channex.io, Booking.com). Each guest
 * count of ours has a rate id of its own. Exactly one mapping per Booking.com rate is primary: it also sends the free
 * rooms and the rules. A `Standard` rate has one price, so it gets one mapping; any other pricing model gets one per
 * guest count that both sides have. The pricing model and the read-only flag are sent back as Booking.com gave them.
 */

/** The pricing model with one price per night, whatever the number of guests. */
const ONE_PRICE = "Standard";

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
  /** A match that can't be sent: the channel no longer has the rate, or doesn't say which guest counts its prices are
   * for; we have no rate for the offer; or no guest count is on both sides. Nothing is mapped then, rather than a
   * part of what the owner matched. */
  | Readonly<{
      kind: "unusable";
      reason:
        | "channel_rate_missing"
        | "channel_guests_unknown"
        | "offer_rate_missing"
        | "no_common_guests";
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
      // Sent as one price, only one guest count of it would ever sell.
      if (channel.pricingType !== ONE_PRICE && !channel.occupancies.length)
        return unusable("channel_guests_unknown");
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

/** A Booking.com rate by its room and rate ids. */
export type BookingComRateKey = Readonly<{ externalRoomId: string; externalRateId: string }>;

/**
 * VAY-2712: `planned` plus every Booking.com rate the channel has mapped now (`current`, its `rate_plans` as read) that
 * `planned` leaves out, kept with "no sales". Booking.com keeps its own values for a rate Channex doesn't map: left
 * out, the rate would go on selling at the last prices Channex sent, on the free rooms Channex sends now. Only a rate
 * Booking.com still has (`channelRates`) is kept; one it removed can't sell. A rate `planned` maps keeps only the guest
 * counts `planned` gives it. A kept rate keeps the guest counts Booking.com still has for it, with one primary; in a
 * room `planned` still sells, it takes that room's rate ids (the same free rooms), else it keeps the ids it had.
 */
export function keepDroppedBookingComMappings(
  input: Readonly<{
    planned: readonly BookingComMapping[];
    current: unknown;
    channelRates: readonly BookingComRateDetails[];
  }>,
): Readonly<{ ratePlans: readonly BookingComMapping[]; closed: readonly BookingComRateKey[] }> {
  const key = (room: unknown, rate: unknown) => JSON.stringify([String(room), String(rate)]);
  const mapped = new Set(
    input.planned.map(({ settings }) => key(settings.room_type_code, settings.rate_plan_code)),
  );
  const dropped = new Map<
    string,
    {
      channel: BookingComRateDetails;
      held: { ratePlanId: string; occupancy: number; primary: boolean }[];
    }
  >();
  for (const value of Array.isArray(input.current) ? input.current : []) {
    const mapping = record(value);
    const settings = record(mapping.settings);
    const ratePlanId = mapping.rate_plan_id;
    const occupancy = Number(settings.occupancy);
    const rate = key(settings.room_type_code, settings.rate_plan_code);
    if (
      typeof ratePlanId !== "string" ||
      !ratePlanId ||
      !Number.isInteger(occupancy) ||
      occupancy < 1
    )
      continue;
    if (mapped.has(rate)) continue;
    const channel = input.channelRates.find(
      (one) => key(one.externalRoomId, one.externalRateId) === rate,
    );
    if (!channel) continue;
    const entry = dropped.get(rate) ?? { channel, held: [] };
    // One mapping per guest count: Channex wouldn't take two.
    if (!entry.held.some((one) => one.occupancy === occupancy))
      entry.held.push({ ratePlanId, occupancy, primary: settings.primary_occ === true });
    dropped.set(rate, entry);
  }
  // A Booking.com room that still sells maps to one room type: a rate of it kept closed takes that room type's rate
  // ids for its guest counts, so all of the room's rates send the same free rooms.
  const roomNow = new Map<string, Map<number, string>>();
  for (const { rate_plan_id, settings } of input.planned) {
    const room = String(settings.room_type_code);
    const byGuests = roomNow.get(room) ?? new Map<number, string>();
    if (!byGuests.has(settings.occupancy)) byGuests.set(settings.occupancy, rate_plan_id);
    roomNow.set(room, byGuests);
  }
  const kept: BookingComMapping[] = [];
  const closed: BookingComRateKey[] = [];
  const derivedOption = channexDerivedOption({ markupPercent: "0", stopSell: true });
  for (const { channel, held: before } of dropped.values()) {
    const now = roomNow.get(channel.externalRoomId);
    // Only the guest counts Booking.com has now (a rate with one price takes one mapping), as for a planned rate.
    let held = before
      .filter((one) => !channel.occupancies.length || channel.occupancies.includes(one.occupancy))
      .flatMap((one) => {
        if (!now) return [one];
        const ratePlanId = now.get(one.occupancy);
        return ratePlanId ? [{ ...one, ratePlanId }] : [];
      });
    if (channel.pricingType === ONE_PRICE && held.length > 1) {
      const most = channel.maxPersons ?? Math.max(...held.map((one) => one.occupancy));
      const fits = held.filter((one) => one.occupancy <= most);
      held = fits.length ? [fits.reduce((a, b) => (b.occupancy > a.occupancy ? b : a))] : [];
    }
    // Nothing fits any more (the room sells other guest counts now, or Booking.com changed the rate's): it's closed,
    // so its price doesn't matter. One mapping at the most guests Booking.com takes now, on any of the room's ids.
    if (!held.length) {
      const counts = channel.occupancies.length
        ? channel.occupancies
        : [channel.maxPersons ?? Math.max(...before.map((one) => one.occupancy))];
      const occupancy = Math.max(...counts);
      const ratePlanId = now
        ? (now.get(occupancy) ?? [...now.values()][0]!)
        : (before.find((one) => one.occupancy === occupancy) ?? before[0]!).ratePlanId;
      held = [{ ratePlanId, occupancy, primary: true }];
    }
    const primaries = held.filter((one) => one.primary);
    const primary =
      primaries.length === 1
        ? primaries[0]!.occupancy
        : Math.max(...held.map((one) => one.occupancy));
    closed.push({ externalRoomId: channel.externalRoomId, externalRateId: channel.externalRateId });
    for (const { ratePlanId, occupancy } of held)
      kept.push({
        rate_plan_id: ratePlanId,
        settings: {
          room_type_code: code(channel.externalRoomId),
          rate_plan_code: code(channel.externalRateId),
          occupancy,
          pricing_type: channel.pricingType,
          primary_occ: occupancy === primary,
          readonly: channel.readonly,
          derived_option: derivedOption,
        },
      });
  }
  return {
    ratePlans: [...input.planned, ...kept].sort(byRateAndGuests),
    closed: closed.sort((a, b) =>
      key(a.externalRoomId, a.externalRateId) < key(b.externalRoomId, b.externalRateId) ? -1 : 1,
    ),
  };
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

/**
 * Whether the channel itself carries exactly these rules. Channex applies a rule of the channel wherever a mapping
 * doesn't name it, so one left there (no sales, another markup) would go on without any mapping showing it.
 */
export function holdsChannexDerivedOption(
  expected: ChannexDerivedOption,
  channelSettings: unknown,
): boolean {
  return rulesKey(expected) === rulesKey(record(channelSettings).derived_option);
}

/** Every rule that is there, by name: one we didn't send counts too. "15" and 15 are the same markup. */
function rulesKey(derivedOption: unknown): string {
  return JSON.stringify(
    Object.entries(record(derivedOption))
      .filter(([, rules]) => rules !== null && !(Array.isArray(rules) && rules.length === 0))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, rules]) => [
        name,
        Array.isArray(rules)
          ? rules.map((rule) =>
              Array.isArray(rule)
                ? [rule[0], typeof rule[1] === "boolean" ? rule[1] : Number(rule[1])]
                : rule,
            )
          : rules,
      ]),
  );
}

function mappingKey(value: unknown): string {
  const mapping = record(value);
  const settings = record(mapping.settings);
  return JSON.stringify([
    mapping.rate_plan_id,
    String(settings.room_type_code),
    String(settings.rate_plan_code),
    Number(settings.occupancy),
    settings.pricing_type,
    settings.primary_occ === true,
    settings.readonly === true,
    rulesKey(settings.derived_option),
  ]);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
