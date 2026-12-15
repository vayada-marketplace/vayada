import type { RoomPrice } from "./replacementPricing.js";
import { roomPriceMinorForAdults } from "./replacementPricingCalculator.js";
import {
  parsePricingConfiguration,
  type PricingCalendar,
  type PricingCapacity,
  type PricingConfiguration,
  type PricingOffer,
} from "./replacementPricingConfiguration.js";

/**
 * VAY-2696: a room type's saved prices against its guest limits now. Prices that fit the limits (the same, or limits
 * raised since) come back as they are, the same object: the room sells the guest counts it has prices for. After a
 * lowered limit, a copy cut to it: the same price for every guest count the room still takes, and none for the
 * others. A price that depends on the number of guests becomes one amount per guest count, the amount the stay
 * would be priced at. Null when the cut can't be priced, so the room doesn't sell.
 */
export function pricingConfigurationWithinLimits(
  config: PricingConfiguration,
  limits: PricingCapacity,
): PricingConfiguration | null {
  const saved = config.capacity;
  if (
    saved.total <= limits.total &&
    saved.adults <= limits.adults &&
    saved.children <= limits.children
  )
    return config;
  const total = Math.min(saved.total, limits.total);
  const capacity = {
    total,
    adults: Math.min(saved.adults, limits.adults, total),
    children: Math.min(saved.children, limits.children, total),
  };
  let unpriced = false;
  const price = (value: RoomPrice): RoomPrice => {
    if (capacity.adults === saved.adults || value.mode === "flat" || value.mode === "per_person")
      return value;
    const amountsMinor = Array.from({ length: capacity.adults }, (_, index) => {
      const amount = roomPriceMinorForAdults(value, index + 1, config.currency);
      if (amount === null) unpriced = true;
      return amount ?? "0";
    });
    return { mode: "occupancy", amountsMinor };
  };
  const dates = (rows: PricingCalendar["dates"]) =>
    rows.map((row) => ({ ...row, price: price(row.price) }));
  const calendar = (value: PricingCalendar): PricingCalendar => ({
    base: value.base && price(value.base),
    months: value.months.map((row) => ({ ...row, price: price(row.price) })),
    seasons: value.seasons.map((row) => ({ ...row, price: price(row.price) })),
    weekdays: value.weekdays,
    dates: dates(value.dates),
  });
  const offers = config.offers.map(
    (offer): PricingOffer => ({
      ...offer,
      price:
        offer.price.kind === "independent"
          ? { ...offer.price, calendar: calendar(offer.price.calendar) }
          : { ...offer.price, dateOverrides: dates(offer.price.dateOverrides) },
    }),
  );
  return unpriced ? null : parsePricingConfiguration({ ...config, capacity, offers });
}
