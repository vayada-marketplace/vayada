import {
  pricingAmountStep,
  pricingInteger,
  pricingObject,
  type PricingAdjustment,
  type RoomPrice,
} from "./replacementPricing.js";
import {
  parsePricingConfiguration,
  pricingDate,
  validPricingGuests,
  type PricingConfiguration,
  type PricingGuests,
  type PricingOffer,
  type PricingRestrictions,
} from "./replacementPricingConfiguration.js";

export type RoomStayPricingRequest = Readonly<{
  propertyId: string;
  roomTypeId: string;
  offerId: string;
  expectedRevision: number;
  expectedTermsRevisions: Readonly<Record<string, string>>;
  checkIn: string;
  checkOut: string;
  guests: PricingGuests;
}>;
export type RoomNightProjectionRequest = Omit<RoomStayPricingRequest, "checkIn" | "checkOut"> &
  Readonly<{ date: string }>;
export type PricedRoomNight = Readonly<{
  date: string;
  roomMinor: string;
  mealMinor: string;
  totalMinor: string;
  sources: readonly Readonly<{
    offerId: string;
    kind: "date" | "season" | "month" | "base" | "weekday" | "linked";
  }>[];
}>;
type ProjectedRoomNight = PricedRoomNight &
  Readonly<{ restrictions: PricingRestrictions; restrictionOfferId: string }>;
export type RoomStayPricingResult =
  | Readonly<{
      kind: "priced";
      version: "pricing.v2";
      propertyId: string;
      roomTypeId: string;
      offerId: string;
      revision: number;
      currency: string;
      guests: PricingGuests;
      termsRevisions: Readonly<Record<string, string>>;
      nights: readonly PricedRoomNight[];
      roomMinor: string;
      mealMinor: string;
      totalMinor: string;
    }>
  | Readonly<{
      kind: "unavailable";
      reason:
        | "invalid_configuration"
        | "invalid_request"
        | "invalid_guests"
        | "stale"
        | "missing_terms"
        | "missing_price"
        | "restriction"
        | "overflow";
    }>;
export type RoomNightProjectionResult =
  | Extract<RoomStayPricingResult, { kind: "unavailable" }>
  | Readonly<
      Omit<
        Extract<RoomStayPricingResult, { kind: "priced" }>,
        "kind" | "nights" | "roomMinor" | "mealMinor" | "totalMinor"
      > & { kind: "projected"; night: ProjectedRoomNight }
    >;
type EvaluatedRoomStayResult =
  | Extract<RoomStayPricingResult, { kind: "unavailable" }>
  | Readonly<
      Omit<Extract<RoomStayPricingResult, { kind: "priced" }>, "nights"> & {
        nights: readonly ProjectedRoomNight[];
      }
    >;
type PricingPeriod =
  | { kind: "stay"; checkIn: string; checkOut: string }
  | { kind: "night"; date: string };
type Reason = Extract<RoomStayPricingResult, { kind: "unavailable" }>["reason"];
class Unavailable extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}
const fail = (reason: Reason): never => {
  throw new Unavailable(reason);
};
const bound = (n: bigint): bigint => (n < 0n || n > 999999999999999999n ? fail("overflow") : n);
const positive = (n: bigint): bigint => (n <= 0n ? fail("missing_price") : bound(n));
/** Percentages round half-up to the currency's price step: one minor unit, or a whole rupiah
 * (100 minor units) for IDR (VAY-2085). Fixed deltas are already whole steps (configuration). */
function adjust(n: bigint, rule: PricingAdjustment, step: bigint): bigint {
  return positive(
    rule.kind === "fixed"
      ? n + BigInt(rule.deltaMinor)
      : ((n * (10000n + BigInt(rule.basisPoints)) + 5000n * step) / (10000n * step)) * step,
  );
}
function tariff(price: RoomPrice, adults: number, step: bigint): bigint {
  if (price.mode === "flat") return BigInt(price.amountMinor);
  if (price.mode === "occupancy") return BigInt(price.amountsMinor[adults - 1]);
  if (price.mode === "per_person") return positive(BigInt(price.unitMinor) * BigInt(adults));
  return adjust(BigInt(price.baseMinor), price.adjustments[adults - 1], step);
}
/** One room price's amount for this many adult-equivalent guests, as a stay is priced; null when it has none. */
export function roomPriceMinorForAdults(
  price: RoomPrice,
  adults: number,
  currency: string,
): string | null {
  try {
    return tariff(price, adults, BigInt(pricingAmountStep(currency))).toString();
  } catch (error) {
    if (error instanceof Unavailable) return null;
    throw error;
  }
}
const inSeason = (day: string, from: string, through: string) =>
  from <= through ? day >= from && day <= through : day >= from || day <= through;
/** Pure PMS room-night evaluation. Expected revisions must originate from trusted owner reads. */
export function calculateReplacementRoomStay(
  configuration: unknown,
  request: RoomStayPricingRequest,
): RoomStayPricingResult {
  const result = evaluateRoomPricing(parsePricingConfiguration(configuration), request, {
    kind: "stay",
    checkIn: request?.checkIn,
    checkOut: request?.checkOut,
  });
  if (result.kind === "unavailable") return result;
  return {
    ...result,
    nights: result.nights.map(
      ({ restrictions: _rules, restrictionOfferId: _owner, ...night }) => night,
    ),
  };
}
/** One calendar night's tariff and restrictions, not a stay quote or an availability decision. */
export function projectReplacementRoomNight(
  configuration: unknown,
  request: RoomNightProjectionRequest,
): RoomNightProjectionResult {
  return nightProjection(
    evaluateRoomPricing(parsePricingConfiguration(configuration), request, {
      kind: "night",
      date: request?.date,
    }),
  );
}
/** projectReplacementRoomNight over a configuration returned by parsePricingConfiguration, for
 * callers that project one configuration many times with varying requests (parsing dominates a
 * night's cost; VAY-2108 ongoing ARI projects every adult occupancy per night). */
export function projectParsedReplacementRoomNight(
  config: PricingConfiguration,
  request: RoomNightProjectionRequest,
): RoomNightProjectionResult {
  return nightProjection(
    evaluateRoomPricing(config, request, { kind: "night", date: request?.date }),
  );
}
/** projectReplacementRoomNight for many dates of one offer, parsing the configuration once. */
export function projectReplacementRoomNights(
  configuration: unknown,
  request: Omit<RoomNightProjectionRequest, "date">,
  dates: readonly string[],
): RoomNightProjectionResult[] {
  const config = parsePricingConfiguration(configuration);
  return dates.map((date) =>
    nightProjection(evaluateRoomPricing(config, request, { kind: "night", date })),
  );
}
function nightProjection(result: EvaluatedRoomStayResult): RoomNightProjectionResult {
  if (result.kind === "unavailable") return result;
  const {
    kind: _kind,
    nights,
    roomMinor: _room,
    mealMinor: _meal,
    totalMinor: _total,
    ...evidence
  } = result;
  return { ...evidence, kind: "projected", night: nights[0] };
}
function evaluateRoomPricing(
  config: PricingConfiguration | null,
  request: Omit<RoomStayPricingRequest, "checkIn" | "checkOut">,
  period: PricingPeriod,
): EvaluatedRoomStayResult {
  if (!config) return { kind: "unavailable", reason: "invalid_configuration" };
  const step = BigInt(pricingAmountStep(config.currency));
  const firstDate = period.kind === "stay" ? period.checkIn : period.date;
  if (
    !request ||
    !pricingDate(firstDate) ||
    (period.kind === "stay" && (!pricingDate(period.checkOut) || period.checkOut <= firstDate)) ||
    !pricingInteger(request.expectedRevision, 1) ||
    request.propertyId !== config.propertyId ||
    request.roomTypeId !== config.roomTypeId ||
    !pricingObject(request.expectedTermsRevisions)
  )
    return { kind: "unavailable", reason: "invalid_request" };
  if (request.expectedRevision !== config.revision) return { kind: "unavailable", reason: "stale" };
  if (!request.guests || !validPricingGuests(request.guests, config.capacity, config.children))
    return { kind: "unavailable", reason: "invalid_guests" };
  const offers = new Map(config.offers.map((o) => [o.id, o]));
  const selected = offers.get(request.offerId);
  if (!selected) return { kind: "unavailable", reason: "missing_price" };
  try {
    const chain: PricingOffer[] = [],
      terms: Record<string, string> = Object.create(null);
    let current: PricingOffer | undefined = selected;
    while (current) {
      chain.push(current);
      const expected = request.expectedTermsRevisions[current.id];
      if (typeof expected !== "string" || !expected) return fail("missing_terms");
      if (expected !== current.termsRevision) return fail("stale");
      terms[current.id] = current.termsRevision;
      current = current.price.kind === "linked" ? offers.get(current.price.parentId) : undefined;
    }
    chain.reverse();
    let restrictionOwner = selected;
    while (
      restrictionOwner.restrictions.kind === "inherit" &&
      restrictionOwner.price.kind === "linked"
    )
      restrictionOwner = offers.get(restrictionOwner.price.parentId)!;
    const restrictions = (date: string): PricingRestrictions => {
      const policy = restrictionOwner.restrictions;
      if (policy.kind !== "own") return fail("invalid_configuration");
      return (
        policy.dates.find((r) => r.date === date)?.rules ??
        policy.seasons.find((r) => inSeason(date.slice(5), r.from, r.through))?.rules ??
        policy.rules
      );
    };
    const stayLength =
      period.kind === "stay"
        ? (Date.parse(period.checkOut) - Date.parse(firstDate)) / 86400000
        : null;
    const arrival = restrictions(firstDate);
    if (
      period.kind === "stay" &&
      (arrival.closedToArrival ||
        arrival.minArrivalNights > stayLength! ||
        restrictions(period.checkOut).closedToDeparture)
    )
      return fail("restriction");
    const young = request.guests.childAgesAtCheckIn.filter(
      (age) => age < config.children.adultFromAge,
    );
    const adults = request.guests.adults + request.guests.childAgesAtCheckIn.length - young.length;
    const bands = young.map((age) =>
      config.children.bands.findIndex((b) => age >= b.fromAge && age <= b.throughAge),
    );
    const supplement = bound(
      bands.reduce((sum, index) => sum + BigInt(config.children.bands[index].nightlyMinor), 0n),
    );
    const charge = selected.meal.charge;
    const meal = bound(
      charge.kind === "room"
        ? BigInt(charge.amountMinor)
        : BigInt(charge.adultMinor) * BigInt(adults) +
            bands.reduce((sum, index) => sum + BigInt(charge.childBandAmountsMinor[index]), 0n),
    );
    const nights: ProjectedRoomNight[] = [];
    let roomTotal = 0n,
      mealTotal = 0n;
    for (
      let time = Date.parse(firstDate),
        last = period.kind === "stay" ? Date.parse(period.checkOut) - 86400000 : time;
      time <= last;
      time += 86400000
    ) {
      const date = new Date(time).toISOString().slice(0, 10),
        rule = restrictions(date);
      if (
        stayLength !== null &&
        (rule.stopSell || (rule.maxStayNights !== null && stayLength > rule.maxStayNights))
      )
        return fail("restriction");
      let amount = 0n;
      let sources: Array<PricedRoomNight["sources"][number]> = [];
      const lastOverride = chain.findLastIndex((o) =>
        (o.price.kind === "linked" ? o.price.dateOverrides : o.price.calendar.dates).some(
          (r) => r.date === date,
        ),
      );
      for (const offer of chain.slice(Math.max(0, lastOverride))) {
        const price = offer.price;
        const override = (
          price.kind === "linked" ? price.dateOverrides : price.calendar.dates
        ).find((r) => r.date === date);
        if (override) {
          amount = positive(tariff(override.price, adults, step) + supplement);
          sources = [{ offerId: offer.id, kind: "date" }];
          continue;
        }
        if (price.kind === "linked") {
          amount = adjust(amount, price.adjustment, step);
          sources.push({ offerId: offer.id, kind: "linked" });
          continue;
        }
        const calendar = price.calendar;
        const season = calendar.seasons.find((s) => inSeason(date.slice(5), s.from, s.through));
        const month = calendar.months.find((m) => m.month === Number(date.slice(5, 7)));
        const source = season?.price ?? month?.price ?? calendar.base;
        if (!source) return fail("missing_price");
        amount = positive(tariff(source, adults, step) + supplement);
        sources = [{ offerId: offer.id, kind: season ? "season" : month ? "month" : "base" }];
        const weekday = calendar.weekdays.find(
          (r) => r.day === (new Date(time).getUTCDay() + 6) % 7,
        );
        if (weekday) {
          amount = adjust(amount, weekday.adjustment, step);
          sources.push({ offerId: offer.id, kind: "weekday" });
        }
      }
      roomTotal = bound(roomTotal + amount);
      mealTotal = bound(mealTotal + meal);
      nights.push({
        date,
        restrictions: rule,
        restrictionOfferId: restrictionOwner.id,
        roomMinor: amount.toString(),
        mealMinor: meal.toString(),
        totalMinor: bound(amount + meal).toString(),
        sources,
      });
    }
    return {
      kind: "priced",
      version: "pricing.v2",
      propertyId: config.propertyId,
      roomTypeId: config.roomTypeId,
      offerId: selected.id,
      revision: config.revision,
      currency: config.currency,
      guests: structuredClone(request.guests),
      termsRevisions: terms,
      nights,
      roomMinor: roomTotal.toString(),
      mealMinor: mealTotal.toString(),
      totalMinor: bound(roomTotal + mealTotal).toString(),
    };
  } catch (error) {
    if (error instanceof Unavailable) return { kind: "unavailable", reason: error.reason };
    throw error;
  }
}
