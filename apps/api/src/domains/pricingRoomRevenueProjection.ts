import { parseStoredPricingQuote } from "@vayada/domain-booking";
import {
  isMinorAmount,
  pricingAmountStep,
  pricingCurrencyScale,
  pricingObject,
} from "@vayada/domain-pms";
import { splitByWeight } from "./pricingRetainedRevenue.js";
import type { persistDirectNightlyRevenueProjection } from "./stripeBookingSettlement.js";

type Projection = Parameters<typeof persistDirectNightlyRevenueProjection>[2];
/** Pure conversion only. Charge evidence MUST come from current quote revalidation
 * on the caller's retained transaction. This does not authorize a booking write.
 * Discounts come off the room nights (VAY-2566), in proportion to their prices, largest
 * remainder first, in whole currency steps (whole rupiah for IDR): a room's own (last-minute)
 * discount off that room's nights, then a code's discount off the nights of the rooms it applies
 * to (`code.eligibleSelectionIds` from the quote's stored calculation). Its share for add-ons
 * comes off those nights too (Flamur, 2026-11-23); what they can't take, the other rooms' nights
 * do. A fee included in the room price (VAY-2598) comes off the nights too, by its unit (per
 * room-night off each night, per night split over that night's rooms, per room over its nights,
 * per booking over all nights, per guest by each room's counted guests), so each night is the room
 * price without the fee; the booking total is unchanged and the fee stays in the quote's charges.
 * The persistence adapter must verify booking identity, currency, lifecycle and
 * initial/replay state under lock before calling the shared direct ledger sink. */
export function pricingRoomRevenueProjection(
  quoteValue: unknown,
  chargeValue: unknown,
  codeValue?: unknown,
): Projection | null {
  const quote = parseStoredPricingQuote(quoteValue);
  if (!quote || !pricingObject(chargeValue)) return null;
  const charges = chargeValue;
  const scale = pricingCurrencyScale(quote.stay.currency);
  if (
    scale === null ||
    scale > 4 ||
    charges.version !== "booking.fixed-charge-amounts.v1" ||
    charges.currency !== quote.stay.currency ||
    charges.requestKey !== quote.evidence.requestKey ||
    charges.sourceRevision !== quote.evidence.revisions.charges ||
    charges.basisEvidenceId !== quote.evidence.mandatoryChargeEvidenceId ||
    !isMinorAmount(charges.includedChargeMinor) ||
    !isMinorAmount(charges.additionalChargeMinor) ||
    !Array.isArray(charges.charges) ||
    quote.evidence.lines.some(
      (line) =>
        line.kind === "discount" &&
        line.selectionId !== null &&
        !quote.stay.rooms.some((room) => room.selectionId === line.selectionId),
    )
  )
    return null;
  let additional = 0n,
    included = 0n;
  const includedFees: IncludedFee[] = [];
  const ids = new Set<string>();
  for (const charge of charges.charges) {
    if (
      !pricingObject(charge) ||
      typeof charge.id !== "string" ||
      !charge.id ||
      ids.has(charge.id) ||
      typeof charge.included !== "boolean" ||
      !isMinorAmount(charge.amountMinor) ||
      charge.basisEvidenceId !== charges.basisEvidenceId
    )
      return null;
    ids.add(charge.id);
    if (!charge.included) {
      additional += BigInt(charge.amountMinor);
      continue;
    }
    included += BigInt(charge.amountMinor);
    if (charge.amountMinor === "0") continue;
    // The fee's rule says how it is counted, so it comes off the nights it is charged for.
    const fee = includedFee(charge.rule, charge.amountMinor);
    if (!fee) return null;
    includedFees.push(fee);
  }
  if (
    included.toString() !== charges.includedChargeMinor ||
    additional.toString() !== charges.additionalChargeMinor ||
    additional !==
      quote.evidence.lines
        .filter((line) => line.kind === "charge")
        .reduce((n, line) => n + BigInt(line.amountMinor), 0n)
  )
    return null;
  const step = BigInt(pricingAmountStep(quote.stay.currency));
  const share = (amount: bigint, weights: bigint[]) => {
    const unit = [amount, ...weights].every((v) => v % step === 0n) ? step : 1n;
    return splitByWeight(
      amount / unit,
      weights.map((weight) => weight / unit),
    ).map((part) => part * unit);
  };
  const rows: {
    selectionId: string;
    roomTypeId: string;
    position: number;
    date: string;
    price: bigint;
    amount: bigint;
  }[] = [];
  for (const [index, selection] of quote.stay.rooms.entries()) {
    const room = quote.rooms.find((r) => r.selectionId === selection.selectionId);
    if (!room) return null;
    const prices = room.nights.map((night) => BigInt(night.roomMinor));
    const discount = quote.evidence.lines
      .filter((line) => line.kind === "discount" && line.selectionId === selection.selectionId)
      .reduce((n, line) => n + BigInt(line.amountMinor), 0n);
    if (discount > prices.reduce((n, price) => n + price, 0n)) return null;
    const shares = share(discount, prices);
    for (const [nightIndex, night] of room.nights.entries())
      rows.push({
        selectionId: selection.selectionId,
        roomTypeId: selection.roomTypeId,
        position: index + 1,
        date: night.date,
        price: prices[nightIndex],
        amount: prices[nightIndex] - shares[nightIndex],
      });
  }
  let code = quote.evidence.lines
    .filter((line) => line.kind === "discount" && line.selectionId === null)
    .reduce((n, line) => n + BigInt(line.amountMinor), 0n);
  if (code > 0n) {
    const eligible = pricingObject(codeValue) ? codeValue.eligibleSelectionIds : null;
    if (
      !Array.isArray(eligible) ||
      !eligible.length ||
      !eligible.every((id) => quote.stay.rooms.some((room) => room.selectionId === id))
    )
      return null;
    for (const group of [
      rows.filter((row) => eligible.includes(row.selectionId)),
      rows.filter((row) => !eligible.includes(row.selectionId)),
    ]) {
      const total = group.reduce((n, row) => n + row.amount, 0n);
      const taken = code < total ? code : total;
      share(
        taken,
        group.map((row) => row.amount),
      ).forEach((part, i) => (group[i].amount -= part));
      code -= taken;
    }
    if (code > 0n) return null;
  }
  for (const fee of includedFees) {
    const cut = rows.map(() => 0n);
    // Split over the given rows by their room prices; a fee on nights with no price can't be placed.
    const spread = (amount: bigint, indexes: number[]) => {
      if (!indexes.length || indexes.every((i) => rows[i].price === 0n)) return false;
      share(
        amount,
        indexes.map((i) => rows[i].price),
      ).forEach((part, k) => (cut[indexes[k]] += part));
      return true;
    };
    const indexesBy = (key: (row: (typeof rows)[number]) => string) => {
      const groups = new Map<string, number[]>();
      rows.forEach((row, i) => groups.set(key(row), [...(groups.get(key(row)) ?? []), i]));
      return [...groups.values()];
    };
    const guests = (position: number) => {
      const room = quote.stay.rooms[position - 1];
      return fee.minimumAge === null || !room
        ? 0n
        : BigInt(
            room.guests.adults +
              room.guests.childAgesAtCheckIn.filter((age) => age >= fee.minimumAge!).length,
          );
    };
    let placed = true;
    if (fee.unit === "room_night") rows.forEach((_, i) => (cut[i] = fee.perUnit));
    else if (fee.unit === "person_night")
      rows.forEach((row, i) => (cut[i] = fee.perUnit * guests(row.position)));
    else if (fee.unit === "night")
      placed = indexesBy((row) => row.date).every((group) => spread(fee.perUnit, group));
    else if (fee.unit === "room")
      placed = indexesBy((row) => String(row.position)).every((group) =>
        spread(fee.perUnit, group),
      );
    else if (fee.unit === "person")
      placed = indexesBy((row) => String(row.position)).every(
        (group) =>
          guests(rows[group[0]].position) === 0n ||
          spread(fee.perUnit * guests(rows[group[0]].position), group),
      );
    else
      placed = spread(
        fee.perUnit,
        rows.map((_, i) => i),
      );
    if (!placed || cut.reduce((n, part) => n + part, 0n) !== fee.amount) return null;
    cut.forEach((part, i) => (rows[i].amount -= part));
  }
  if (rows.some((row) => row.amount < 0n)) return null;
  const nights: Projection["nights"][number][] = [];
  for (const row of rows) {
    const amount = row.amount,
      unit = 10n ** BigInt(scale);
    // The ledger uses NUMERIC(19,4), independently of booking total precision.
    if (amount * 10n ** BigInt(4 - scale) > 9999999999999999999n) return null;
    nights.push({
      stayDate: row.date,
      grossRoomAmount:
        scale === 0
          ? amount.toString()
          : `${amount / unit}.${(amount % unit).toString().padStart(scale, "0")}`,
      roomTypeId: row.roomTypeId,
      roomPositions: [row.position],
    });
  }
  if (!nights.length) return null;
  return {
    roomTypeId: quote.stay.rooms[0].roomTypeId,
    nights,
    fingerprint: `pricing-room-revenue.v1:${quote.quoteId}:${quote.evidence.requestKey}`,
  };
}

const FEE_UNITS = ["booking", "room", "night", "room_night", "person", "person_night"] as const;
type IncludedFee = {
  unit: (typeof FEE_UNITS)[number];
  perUnit: bigint;
  minimumAge: number | null;
  amount: bigint;
};

/** An included fee's rule as the fixed-charge calculation keeps it (replacementFixedCharges.ts). */
function includedFee(rule: unknown, amountMinor: string): IncludedFee | null {
  if (
    !pricingObject(rule) ||
    !FEE_UNITS.includes(rule.unit as IncludedFee["unit"]) ||
    !isMinorAmount(rule.amountMinor) ||
    !(
      rule.minimumAge === null ||
      (typeof rule.minimumAge === "number" &&
        Number.isInteger(rule.minimumAge) &&
        rule.minimumAge >= 0)
    )
  )
    return null;
  return {
    unit: rule.unit as IncludedFee["unit"],
    perUnit: BigInt(rule.amountMinor),
    minimumAge: rule.minimumAge,
    amount: BigInt(amountMinor),
  };
}
