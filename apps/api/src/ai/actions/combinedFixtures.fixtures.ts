// Fake storage for the combined actions and their internal reads (VAY-2509): every route they
// read, mounted on data with FORBIDDEN planted in each field an allow-list drops. The prices cover
// every price and restriction shape, so the safety tests see each allow-listed path used.
import type { buildApp } from "../../app.js";
import { FORBIDDEN, worldAuthorization } from "./actionTestWorld.fixtures.js";

type AppOptions = NonNullable<Parameters<typeof buildApp>[0]>;

const flat = { mode: "flat", amountMinor: "12000" };
const occupancy = { mode: "occupancy", amountsMinor: ["10000", "12000"] };
const includedGuests = {
  mode: "included_guests",
  baseGuests: 2,
  baseMinor: "15000",
  adjustments: [
    { kind: "fixed", deltaMinor: "2000" },
    { kind: "percentage", basisPoints: 1000 },
  ],
};
const perPerson = { mode: "per_person", unitMinor: "6000" };
const PRICES = [flat, occupancy, includedGuests, perPerson];
const rules = (minArrivalNights: number, extra: Record<string, unknown> = {}) => ({
  minArrivalNights,
  maxStayNights: null,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
  ...extra,
});
const meal = (kind: string) => ({
  kind,
  charge: { kind: "room", amountMinor: FORBIDDEN },
  description: FORBIDDEN,
});

const independent = (id: string, base: unknown) => ({
  id,
  termsRevision: FORBIDDEN,
  meal: meal("breakfast"),
  price: {
    kind: "independent",
    calendar: {
      base,
      months: PRICES.map((price, i) => ({ month: 9 + i, price })),
      seasons: PRICES.map((price, i) => ({
        name: `Winter ${i + 1}`,
        tier: FORBIDDEN,
        from: "12-01",
        through: "02-28",
        price,
      })),
      weekdays: [
        { day: 5, adjustment: { kind: "percentage", basisPoints: 1500 } },
        { day: 6, adjustment: { kind: "fixed", deltaMinor: "1000" } },
      ],
      dates: PRICES.map((price, i) => ({ date: `2026-12-0${i + 2}`, price })),
    },
  },
  restrictions: {
    kind: "own",
    rules: rules(1),
    seasons: [{ from: "12-20", through: "01-05", rules: rules(3) }],
    dates: [{ date: "2026-12-31", rules: rules(1, { stopSell: true, maxStayNights: 7 }) }],
  },
});
const linked = (id: string, adjustment: unknown, sale: string) => ({
  id,
  termsRevision: FORBIDDEN,
  sale,
  meal: meal("room_only"),
  price: {
    kind: "linked",
    parentId: "flex",
    adjustment,
    dateOverrides: PRICES.map((price, i) => ({ date: `2026-12-0${i + 2}`, price })),
  },
  restrictions: { kind: "inherit" },
});

/** The published prices of one room type, as GET .../pricing-v2 answers them. */
export const pricingSnapshot = (propertyId: string) => ({
  revision: 3,
  currency: "EUR",
  sources: { calendar: FORBIDDEN },
  ownerReferences: { finance: FORBIDDEN },
  stale: false,
  rooms: [
    {
      version: "pricing.v2",
      propertyId,
      roomTypeId: `type-${propertyId.slice(-2)}`,
      revision: 3,
      currency: "EUR",
      capacity: { total: 3, adults: 2, children: 1 },
      children: { adultFromAge: 12, bands: [{ note: FORBIDDEN }] },
      offers: [
        independent("flex", flat),
        independent("flex-occupancy", occupancy),
        independent("flex-guests", includedGuests),
        independent("flex-per-person", perPerson),
        linked("non-refundable", { kind: "fixed", deltaMinor: "-1000" }, "channels_only"),
        linked("member", { kind: "percentage", basisPoints: -500 }, "not_sold"),
      ],
    },
  ],
});

/** Every route the combined actions read, on fake storage, for any property of the world. */
export function combinedAppOptions(
  pmsOperationsRepository: AppOptions["pmsOperationsRepository"],
  channelManagerView: (propertyId: string) => unknown,
): Partial<AppOptions> {
  return {
    pmsOperationsRepository,
    pmsChannexManagement: {
      repository: { getChannelManagerView: async (id: string) => channelManagerView(id) },
      capabilityModes: {},
    } as unknown as AppOptions["pmsChannexManagement"],
    pmsInboxReadPort: {
      async unreadCount(propertyId: string) {
        return { propertyId, threadCount: 4, messageCount: 9 };
      },
    } as unknown as AppOptions["pmsInboxReadPort"],
    replacementPricing: {
      commands: () => ({
        read: async (propertyId: string) => pricingSnapshot(propertyId),
        // A non-refundable rate paid by card while card payments aren't chosen yet.
        publishedRatePayments: async (propertyId: string) => ({
          publishedRevision: 3,
          methods: [],
          cardChosen: false,
          rates: [
            {
              roomTypeId: `type-${propertyId.slice(-2)}`,
              offerId: "flex",
              revision: FORBIDDEN,
              cancellation: { kind: "non_refundable" },
              payment: { kind: "full", acceptedMethods: ["card"] },
            },
          ],
        }),
      }),
    } as unknown as AppOptions["replacementPricing"],
    bookingDashboardMetricsReadPort: {
      async resolveCanonicalPropertyId(propertyId: string) {
        return propertyId;
      },
      async getDashboardMetrics({ propertyId }: { propertyId: string }) {
        const stats = (bookingCount: number) => ({
          totalRevenue: FORBIDDEN,
          avgNightlyRate: FORBIDDEN,
          bookingCount,
          pageViewCount: 120 * bookingCount,
          conversionBookingCount: bookingCount,
          conversionPageViewCount: 100,
        });
        return {
          propertyId,
          current: stats(3),
          previous: stats(2),
          nextArrivalDate: FORBIDDEN,
          liveSinceDate: FORBIDDEN,
        };
      },
      async getSourceMix({ propertyId }: { propertyId: string }) {
        return {
          propertyId,
          periodStart: "2026-12-01",
          periodEnd: "2026-12-31",
          totalRevenue: FORBIDDEN,
          items: [
            { source: "direct", revenue: FORBIDDEN, bookingCount: 2, revenueSharePercent: 60 },
            { source: "booking.com", revenue: FORBIDDEN, bookingCount: 1, revenueSharePercent: 40 },
          ],
        };
      },
    } as unknown as AppOptions["bookingDashboardMetricsReadPort"],
    bookingPropertyAccessRepository: worldAuthorization([]).auth
      .propertyAccessRepository as unknown as AppOptions["bookingPropertyAccessRepository"],
  };
}
