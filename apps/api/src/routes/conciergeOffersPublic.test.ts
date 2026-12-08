import { describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.js";
import type { StoredOffer } from "../concierge/offers.js";
import type { LiveStaySearchResult } from "../domains/liveStaySearch.js";
import { unusedBookingWebCheckoutAdapter } from "./bookingWebPublic.fixtures.js";
import { CONCIERGE_OFFER_PATH } from "./conciergeOffersPublic.js";

const NOW = new Date("2027-03-01T10:00:15.000Z");
const TOKEN = "A".repeat(43);
const VILLA = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const GARDEN = "44444444-4444-4444-8444-444444444444";
const OFFER_URL = `/api/booking-web/hotels/villa-sereno/concierge-offers/${TOKEN}`;

const stored = (overrides: Partial<StoredOffer> = {}): StoredOffer => ({
  id: "33333333-3333-4333-8333-333333333333",
  propertyId: VILLA,
  guestName: "Mara Guest",
  instagramUsername: "villasereno",
  checkIn: "2027-03-05",
  checkOut: "2027-03-08",
  adults: 2,
  childAges: [4],
  currency: "EUR",
  rooms: [{ roomTypeId: GARDEN, rateId: "flex", name: "Garden villa", totalMinor: "90000" }],
  perk: "Late check-out",
  perkUntil: new Date("2027-03-02T10:00:00.000Z"),
  expiresAt: new Date("2027-03-07T10:00:00.000Z"),
  replacedAt: null,
  bookingReference: null,
  bookedRoomTypeId: null,
  bookingPending: false,
  ...overrides,
});

const searched = {
  status: "available",
  rooms: [
    {
      roomTypeId: GARDEN,
      name: "Garden villa",
      status: "available",
      roomsLeft: 2,
      rates: [
        {
          publicOfferKey: "pricing-offer.v2:now",
          rateId: "flex",
          totalMinor: "95000",
          currency: "EUR",
          freeCancellationUntil: "2027-03-03",
        },
      ],
    },
  ],
} as unknown as LiveStaySearchResult;

const profiles: Record<string, string> = { "villa-sereno": VILLA, "other-hotel": OTHER };

function app(offer: StoredOffer | null = stored()) {
  const offers = {
    read: vi.fn(async (token: string) => (token === TOKEN ? offer : null)),
    markOpened: vi.fn(async () => true),
  };
  const search = vi.fn(async () => searched);
  const instance = buildApp({
    logger: false,
    trustProxy: ["10.0.0.1"],
    bookingWebPublicNow: () => NOW,
    publicHotelProfileRepository: {
      findProfileBySlug: async (slug: string) =>
        profiles[slug] ? ({ hotel: { slug, propertyId: profiles[slug] } } as never) : null,
      findProfileByCustomDomain: async (host: string) =>
        host === "stay.villasereno.com"
          ? ({ hotel: { slug: "villa-sereno", propertyId: VILLA } } as never)
          : null,
    },
    bookingWebCheckoutAdapter: unusedBookingWebCheckoutAdapter,
    conciergeOffers: { offers, search },
  });
  return { app: instance, offers, search };
}

const from = (address: string) => ({
  remoteAddress: "10.0.0.1",
  headers: { "x-forwarded-for": address },
});

describe("Concierge offer page routes (VAY-2543)", () => {
  it("shows the offer with today's price and availability, never cached or indexed", async () => {
    const { app: server, search } = app();
    try {
      const reply = await server.inject({ method: "GET", url: OFFER_URL });
      expect(reply.statusCode).toBe(200);
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.headers["x-robots-tag"]).toBe("noindex");
      expect(search).toHaveBeenCalledWith({
        propertyId: VILLA,
        stay: { checkIn: "2027-03-05", checkOut: "2027-03-08" },
        adults: 2,
        childAges: [4],
        roomTypeId: GARDEN,
        budgetMinor: null,
      });
      expect(reply.json()).toMatchObject({
        state: "active",
        guestFirstName: "Mara",
        instagramUsername: "villasereno",
        priceChanged: true,
        rooms: [
          {
            roomTypeId: GARDEN,
            publicOfferKey: "pricing-offer.v2:now",
            status: "available",
            shownTotalMinor: "90000",
            totalMinor: "95000",
            freeCancellationUntil: "2027-03-03",
            roomsLeft: 2,
          },
        ],
        perk: { label: "Late check-out", active: true },
        serverNow: NOW.toISOString(),
      });
      // Guests' browsers call it directly: its access line, with their address, isn't logged.
      expect(CONCIERGE_OFFER_PATH.test(OFFER_URL)).toBe(true);
      expect(CONCIERGE_OFFER_PATH.test(`${OFFER_URL}/opened`)).toBe(true);
      expect(CONCIERGE_OFFER_PATH.test("/api/booking-web/hotels/villa-sereno/bookings/x")).toBe(
        false,
      );
    } finally {
      await server.close();
    }
  });

  it("answers a wrong link, another hotel's link and an unknown hotel the same way", async () => {
    const { app: server, search } = app();
    try {
      const replies = await Promise.all(
        [
          `/api/booking-web/hotels/villa-sereno/concierge-offers/${"B".repeat(43)}`,
          `/api/booking-web/hotels/villa-sereno/concierge-offers/short`,
          `/api/booking-web/hotels/other-hotel/concierge-offers/${TOKEN}`,
          `/api/booking-web/hotels/nowhere/concierge-offers/${TOKEN}`,
        ].map((url) => server.inject({ method: "GET", url })),
      );
      for (const reply of replies) {
        expect(reply.statusCode).toBe(404);
        expect(reply.body).toBe(replies[0]!.body);
        expect(reply.headers["cache-control"]).toBe("no-store");
      }
      expect(replies[0]!.json()).toMatchObject({ message: "Offer not found." });
      expect(search).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("doesn't search for an expired, replaced or booked offer", async () => {
    for (const [offer, state] of [
      [stored({ expiresAt: new Date("2027-03-01T10:00:00.000Z") }), "expired"],
      [stored({ replacedAt: new Date("2027-02-28T10:00:00.000Z") }), "expired"],
      // VAY-2545
      [stored({ bookingReference: "VAY-ABC123" }), "booked"],
    ] as const) {
      const { app: server, search } = app(offer);
      try {
        const reply = await server.inject({ method: "GET", url: OFFER_URL });
        expect(reply.json()).toMatchObject({
          state,
          rooms: [{ status: "gone", totalMinor: null }],
          perk: { active: false },
        });
        expect(search).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    }
  });

  it("records the first opening for the hotel of the address, and answers the same for any link", async () => {
    const { app: server, offers } = app();
    try {
      const opened = await server.inject({ method: "POST", url: `${OFFER_URL}/opened` });
      expect(opened.statusCode).toBe(204);
      expect(offers.markOpened).toHaveBeenCalledWith(TOKEN, VILLA);
      const unknown = await server.inject({
        method: "POST",
        url: `/api/booking-web/hotels/nowhere/concierge-offers/${TOKEN}/opened`,
      });
      expect(unknown.statusCode).toBe(204);
      expect(offers.markOpened).toHaveBeenCalledOnce();
    } finally {
      await server.close();
    }
  });

  it("admits 20 requests a minute per guest address", async () => {
    const { app: server } = app();
    try {
      for (let attempt = 0; attempt < 20; attempt++)
        expect(
          (await server.inject({ method: "GET", url: OFFER_URL, ...from("198.51.100.7") }))
            .statusCode,
        ).toBe(200);
      const limited = await server.inject({
        method: "POST",
        url: `${OFFER_URL}/opened`,
        ...from("198.51.100.7"),
      });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers["retry-after"]).toBe("45");
      expect(
        (await server.inject({ method: "GET", url: OFFER_URL, ...from("203.0.113.9") })).statusCode,
      ).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("lets the booking site and the hotel's own domain read it, not another hotel's domain", async () => {
    const { app: server } = app();
    const allowed = async (origin: string, url = OFFER_URL) =>
      (await server.inject({ method: "OPTIONS", url, headers: { origin } })).headers[
        "access-control-allow-origin"
      ];
    try {
      expect(await allowed("https://villa-sereno.booking.vayada.com")).toBe(
        "https://villa-sereno.booking.vayada.com",
      );
      expect(await allowed("https://stay.villasereno.com")).toBe("https://stay.villasereno.com");
      expect(
        await allowed(
          "https://stay.villasereno.com",
          `/api/booking-web/hotels/other-hotel/concierge-offers/${TOKEN}`,
        ),
      ).toBeUndefined();
      expect(await allowed("https://example.com")).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});
