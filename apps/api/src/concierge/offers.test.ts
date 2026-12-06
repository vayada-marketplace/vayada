import { describe, expect, it } from "vitest";

import type { LiveStaySearchResult } from "../domains/liveStaySearch.js";
import {
  guestFirstName,
  newOfferToken,
  offerTokenHash,
  offerView,
  type StoredOffer,
} from "./offers.js";

const NOW = new Date("2027-03-01T10:00:00.000Z");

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
    { roomTypeId: "garden", publicOfferKey: "flex", name: "Garden villa", totalMinor: "90000" },
    { roomTypeId: "pool", publicOfferKey: "flex", name: "Pool villa", totalMinor: "120000" },
  ],
  perk: "Late check-out",
  perkUntil: new Date("2027-03-02T10:00:00.000Z"),
  expiresAt: new Date("2027-03-07T10:00:00.000Z"),
  replacedAt: null,
  ...overrides,
});

type Room = { id: string; status?: string; key?: string; total?: string | null; currency?: string };
const search = (...rooms: Room[]) =>
  ({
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
                publicOfferKey: room.key ?? "flex",
                totalMinor: room.total === undefined ? "90000" : room.total,
                currency: room.currency ?? "EUR",
                freeCancellationUntil: "2027-03-03",
              },
            ]
          : [],
    })),
  }) as unknown as LiveStaySearchResult;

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
    });
    expect(view.rooms).toEqual([
      {
        roomTypeId: "garden",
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
        { id: "garden", key: "nonref" },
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
      expect(view.rooms.map((room) => [room.status, room.totalMinor, room.roomsLeft])).toEqual([
        ["gone", null, null],
        ["gone", null, null],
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
      offerView(offer({ replacedAt: NOW }), null, NOW),
    ]) {
      expect(expired.state).toBe("expired");
      expect(expired.perk?.active).toBe(false);
      expect(expired.rooms.every((room) => room.status === "gone" && !room.totalMinor)).toBe(true);
    }
    expect(offerView(offer({ perk: null, perkUntil: null }), null, NOW).perk).toBeNull();
  });
});
