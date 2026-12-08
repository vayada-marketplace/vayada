import { describe, expect, it } from "vitest";

import type { LiveStaySearchResult } from "../domains/liveStaySearch.js";
import {
  guestFirstName,
  newOfferToken,
  offerRoomSearch,
  offerTokenHash,
  offerView,
  type StoredOffer,
} from "./offers.js";

const NOW = new Date("2027-03-01T10:00:00.000Z");
const ROOM = "44444444-4444-4444-8444-444444444444";

const offer = (overrides: Partial<StoredOffer> = {}): StoredOffer => ({
  id: "33333333-3333-4333-8333-333333333333",
  propertyId: "11111111-1111-4111-8111-111111111111",
  guestName: "Mara Guest",
  instagramUsername: "villasereno",
  checkIn: "2027-03-05",
  checkOut: "2027-03-08",
  adults: 2,
  childAges: [],
  currency: "EUR",
  rooms: [
    { roomTypeId: "garden", rateId: "flex", name: "Garden villa", totalMinor: "90000" },
    { roomTypeId: "pool", rateId: "flex", name: "Pool villa", totalMinor: "120000" },
  ],
  perk: "Late check-out",
  perkUntil: new Date("2027-03-02T10:00:00.000Z"),
  expiresAt: new Date("2027-03-07T10:00:00.000Z"),
  replacedAt: null,
  bookingReference: null,
  bookedRoomTypeId: null,
  bookingPending: false,
  ...overrides,
});

type Room = {
  id: string;
  status?: string;
  rate?: string;
  total?: string | null;
  currency?: string;
};
// One search per room, as the page runs them: here one result holding them all.
const search = (...rooms: Room[]) => [
  {
    status: "available",
    rooms: rooms.map((room) => ({
      roomTypeId: room.id,
      name: `${room.id} (live name)`,
      status: room.status ?? "available",
      roomsLeft: 3,
      rates:
        (room.status ?? "available") === "available"
          ? [
              {
                // A new key after each price save; the rate's own id stays.
                publicOfferKey: `pricing-offer.v2:${room.id}-now`,
                rateId: room.rate ?? "flex",
                totalMinor: room.total === undefined ? "90000" : room.total,
                currency: room.currency ?? "EUR",
                freeCancellationUntil: "2027-03-03",
              },
            ]
          : [],
    })),
  } as unknown as LiveStaySearchResult,
];

describe("Concierge offers (VAY-2543)", () => {
  it("makes link secrets that only their own format hashes", () => {
    const token = newOfferToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newOfferToken()).not.toBe(token);
    expect(offerTokenHash(token)).toMatch(/^[a-f0-9]{64}$/);
    expect(offerTokenHash(token)).toBe(offerTokenHash(token));
    for (const wrong of [token.slice(1), `${token}A`, `${token.slice(1)}=`, "", null, 42])
      expect(offerTokenHash(wrong)).toBeNull();
  });

  it("greets by a real first name only", () => {
    expect(guestFirstName("Anna Müller")).toBe("Anna");
    expect(guestFirstName("  Zoë  ")).toBe("Zoë");
    expect(guestFirstName("O'Brien Ryan")).toBe("O'Brien");
    for (const name of [null, "", "anna", "A", "🌴 Villa fan", "@mara", "VILLA2024", "Mara🌴"])
      expect(guestFirstName(name)).toBeNull();
  });

  it("shows each room as it stands now, and whether its price changed", () => {
    const view = offerView(offer(), search({ id: "garden" }, { id: "pool", total: "125000" }), NOW);
    expect(view).toMatchObject({
      state: "active",
      guestFirstName: "Mara",
      instagramUsername: "villasereno",
      priceChanged: true,
      perk: { label: "Late check-out", until: "2027-03-02T10:00:00.000Z", active: true },
      expiresAt: "2027-03-07T10:00:00.000Z",
      serverNow: NOW.toISOString(),
      bookingReference: null,
      bookingPending: false,
    });
    expect(view.rooms).toEqual([
      {
        roomTypeId: "garden",
        publicOfferKey: "pricing-offer.v2:garden-now",
        name: "garden (live name)",
        status: "available",
        shownTotalMinor: "90000",
        totalMinor: "90000",
        freeCancellationUntil: "2027-03-03",
        roomsLeft: 3,
      },
      expect.objectContaining({ roomTypeId: "pool", totalMinor: "125000" }),
    ]);
    expect(
      offerView(offer(), search({ id: "garden" }, { id: "pool", total: "120000" }), NOW)
        .priceChanged,
    ).toBe(false);
  });

  it("calls a room gone when its rate, its currency or the room itself is no longer bookable", () => {
    const cases: Room[][] = [
      [
        { id: "garden", rate: "nonref" },
        { id: "pool", currency: "USD" },
      ],
      [
        { id: "garden", status: "sold_out" },
        { id: "pool", status: "closed" },
      ],
      [], // both removed
    ];
    for (const rooms of cases) {
      const view = offerView(offer(), search(...rooms), NOW);
      expect(view.state).toBe("sold_out");
      expect(
        view.rooms.map((room) => [
          room.status,
          room.publicOfferKey,
          room.totalMinor,
          room.roomsLeft,
        ]),
      ).toEqual([
        ["gone", null, null, null],
        ["gone", null, null, null],
      ]);
      expect(view.priceChanged).toBe(false);
    }
    // A room the hotel removed keeps the name the guest was shown.
    expect(offerView(offer(), search(), NOW).rooms[0]!.name).toBe("Garden villa");
    // One left is enough.
    expect(offerView(offer(), search({ id: "pool" }), NOW).state).toBe("active");
  });

  it("keeps a bookable room whose total this search didn't work out", () => {
    const view = offerView(offer(), search({ id: "garden", total: null }), NOW);
    expect(view.rooms[0]).toMatchObject({ status: "available", totalMinor: null });
    expect(view.priceChanged).toBe(false);
  });

  it("ends a perk at its deadline and the offer after 7 days or once replaced", () => {
    const later = new Date("2027-03-03T10:00:00.000Z");
    expect(offerView(offer(), search({ id: "garden" }), later)).toMatchObject({
      state: "active",
      perk: { active: false },
    });
    for (const expired of [
      offerView(offer(), search({ id: "garden" }), new Date("2027-03-07T10:00:00.000Z")),
      offerView(offer({ replacedAt: NOW }), search({ id: "garden" }), NOW),
      offerView(offer({ replacedAt: NOW }), [], NOW),
    ]) {
      expect(expired.state).toBe("expired");
      expect(expired.perk?.active).toBe(false);
      expect(expired.rooms.every((room) => room.status === "gone" && !room.totalMinor)).toBe(true);
    }
    expect(offerView(offer({ perk: null, perkUntil: null }), [], NOW).perk).toBeNull();
  });

  // VAY-2545: the offer gave a booking that is still on.
  it("shows a booked offer as booked, its room first, even once expired or replaced", () => {
    for (const booked of [
      offer({ bookingReference: "VAY-ABC123", bookedRoomTypeId: "pool" }),
      offer({
        bookingReference: "VAY-ABC123",
        bookedRoomTypeId: "pool",
        replacedAt: NOW,
        expiresAt: NOW,
      }),
    ]) {
      const view = offerView(booked, [], NOW);
      expect(view).toMatchObject({
        state: "booked",
        bookingReference: "VAY-ABC123",
        bookingPending: false,
        perk: { active: false },
      });
      expect(view.rooms.map((room) => [room.roomTypeId, room.status])).toEqual([
        ["pool", "gone"],
        ["garden", "gone"],
      ]);
    }
  });

  it("says when the booking it gave isn't confirmed yet", () => {
    const pending = offer({
      bookingReference: "VAY-ABC123",
      bookedRoomTypeId: "pool",
      bookingPending: true,
    });
    expect(offerView(pending, [], NOW)).toMatchObject({ state: "booked", bookingPending: true });
    // No booking: nothing pending, whatever the row says.
    expect(offerView(offer({ bookingPending: true }), [], NOW).bookingPending).toBe(false);
  });

  it("calls an offer expired once its stay has begun, not sold out", () => {
    const begun = [{ status: "past", rooms: [] } as unknown as LiveStaySearchResult];
    const view = offerView(offer(), begun, NOW);
    expect(view.state).toBe("expired");
    expect(view.perk?.active).toBe(false);
  });

  it("searches each room on its own, and only stays the live search takes", () => {
    const shown = offer();
    expect(offerRoomSearch(shown, ROOM, shown.propertyId)).toEqual({
      propertyId: shown.propertyId,
      stay: { checkIn: "2027-03-05", checkOut: "2027-03-08" },
      adults: 2,
      childAges: [],
      roomTypeId: ROOM,
      budgetMinor: null,
    });
    // Over 30 nights, a room that isn't one, or a date that isn't: no search (and no offer).
    expect(offerRoomSearch({ ...shown, checkOut: "2027-04-05" }, ROOM)).toBeNull();
    expect(offerRoomSearch(shown, "garden")).toBeNull();
    expect(offerRoomSearch({ ...shown, checkIn: "2027-02-30" }, ROOM)).toBeNull();
  });
});
