// Published prices for prices_change@1's tests (VAY-2526), as its read gives them: the design
// page's Villa Test Only, with a Garden Room (€140, Thu–Sat €40 more, its own €220 on 31 Dec) and
// a Pool Villa (€260, closed on 24 Dec), each with Flexible and Non-refundable 10% below.
import type { PricingConfiguration, PricingOffer, RoomPrice } from "@vayada/domain-pms";

import type { PricesChangeBasis } from "./pricesChange.js";

export const GARDEN = "eeeeeeee-0000-4000-8000-0000000000a1";
export const VILLA = "eeeeeeee-0000-4000-8000-0000000000a2";
export const PRICES_TODAY = "2026-12-09";

const rules = (extra: Record<string, unknown> = {}) => ({
  minArrivalNights: 1,
  maxStayNights: null,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
  ...extra,
});
const flat = (amountMinor: string): RoomPrice => ({ mode: "flat", amountMinor });

export function pricedRoom(
  propertyId: string,
  roomTypeId: string,
  baseMinor: string,
  options: { weekendMinor?: string; own?: Record<string, string>; closed?: string[] } = {},
): PricingConfiguration {
  const offers: PricingOffer[] = [
    {
      id: "flex",
      termsRevision: "t1",
      meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
      price: {
        kind: "independent",
        calendar: {
          base: flat(baseMinor),
          months: [],
          seasons: [],
          weekdays: options.weekendMinor
            ? [3, 4, 5].map((day) => ({
                day,
                adjustment: { kind: "fixed" as const, deltaMinor: options.weekendMinor! },
              }))
            : [],
          dates: Object.entries(options.own ?? {}).map(([date, amount]) => ({
            date,
            price: flat(amount),
          })),
        },
      },
      restrictions: {
        kind: "own",
        rules: rules(),
        seasons: [],
        dates: (options.closed ?? []).map((date) => ({ date, rules: rules({ stopSell: true }) })),
      },
    } as PricingOffer,
    {
      id: "nr",
      termsRevision: "t2",
      meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
      price: {
        kind: "linked",
        parentId: "flex",
        adjustment: { kind: "percentage", basisPoints: -1000 },
        dateOverrides: [],
      },
      restrictions: { kind: "inherit" },
    },
  ];
  return {
    version: "pricing.v2",
    propertyId,
    roomTypeId,
    revision: 7,
    currency: "EUR",
    capacity: { total: 2, adults: 2, children: 0 },
    children: {
      adultFromAge: 12,
      bands: [{ fromAge: 0, throughAge: 11, nightlyMinor: "0", countsTowardCapacity: false }],
    },
    offers,
  };
}

/** The bulk change read's answer for a property. */
export function pricesBasis(
  propertyId: string,
  overrides: Partial<PricesChangeBasis> = {},
): PricesChangeBasis {
  return {
    revision: 7,
    currency: "EUR",
    rooms: [
      pricedRoom(propertyId, GARDEN, "14000", {
        weekendMinor: "4000",
        own: { "2026-12-31": "22000" },
      }),
      pricedRoom(propertyId, VILLA, "26000", { closed: ["2026-12-24"] }),
    ],
    today: PRICES_TODAY,
    charges: "statement",
    ...overrides,
  };
}
