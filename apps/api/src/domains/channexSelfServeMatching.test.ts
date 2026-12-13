import { describe, expect, it } from "vitest";

import { checkMatchingUpdate, englishOfferName, markupValue } from "./channexSelfServeMatching.js";

const rate = (
  externalRateId: string,
  says: Partial<{ meal: "room_only" | "breakfast"; cancellation: "free" | "non_refundable" }> = {},
) => ({
  externalRateId,
  name: externalRateId,
  says: { meal: null, mealSure: true, cancellation: null, ...says },
});

describe("VAY-2657 matching: markup and names", () => {
  it("takes 0 to 100 with at most two decimals", () => {
    for (const value of ["0", "15", "12.5", "99.99", "100", "100.00"])
      expect(markupValue(value)).toBe(value);
    for (const value of ["", "-1", "100.01", "12.345", "12,5", "1e2", " 5", "abc"])
      expect(markupValue(value)).toBeNull();
  });

  it("names an offer in English for logs, numbered like Rooms & Rates", () => {
    expect(
      englishOfferName({ meal: "room_only", cancellation: "free", days: 7, number: null }),
    ).toBe("Room only, free cancellation");
    expect(
      englishOfferName({
        meal: "breakfast",
        cancellation: "non_refundable",
        days: null,
        number: 2,
      }),
    ).toBe("Breakfast included, non-refundable 2");
    expect(
      englishOfferName({ meal: "half_board", cancellation: null, days: null, number: null }),
    ).toBe("Half board");
  });
});

describe("VAY-2657 matching: checking a save", () => {
  const channelRooms = [
    {
      externalRoomId: "r1",
      name: "Deluxe Double Room",
      maxGuests: 3,
      rates: [rate("a"), rate("b", { cancellation: "non_refundable" })],
    },
    { externalRoomId: "r2", name: "Budget Single", maxGuests: 1, rates: [] },
  ];
  const offer = (
    offerId: string,
    meal: "room_only" | "breakfast",
    cancellation: "free" | "non_refundable",
  ) => ({
    offerId,
    name: offerId,
    nameKey: { meal, cancellation, days: null, number: null },
    mealPlan: meal,
    maxGuests: 2,
  });
  const vayada = [
    {
      roomTypeId: "deluxe",
      name: "Deluxe",
      maxGuests: 2,
      offers: [offer("flex", "room_only", "free"), offer("nr", "room_only", "non_refundable")],
    },
  ];
  // The same room with a breakfast offer: a rate that says nothing about meals needs the owner's word.
  const withBreakfast = [
    { ...vayada[0]!, offers: [...vayada[0]!.offers, offer("bb", "breakfast", "free")] },
  ];
  const update = (
    rooms: {
      externalRoomId: string;
      roomTypeId: string | null;
      confirmGuests?: { channel: number; room: number };
      confirmMeals?: { externalRateId: string; offerId: string; meal: "room_only" | "breakfast" }[];
    }[],
    markupPercent = "10",
  ) => ({
    markupPercent,
    roomsReadAt: "2026-12-13T08:00:00.000Z",
    rooms,
  });

  it("refuses in the contract's order, naming the rooms", () => {
    expect(checkMatchingUpdate(update([], "101"), channelRooms, vayada)).toEqual({
      status: 409,
      body: { code: "markup_invalid" },
    });
    expect(
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "deluxe" },
          { externalRoomId: "r9", roomTypeId: null },
        ]),
        channelRooms,
        vayada,
      ),
    ).toEqual({ status: 409, body: { code: "matches_incomplete", externalRoomIds: ["r2", "r9"] } });
    expect(
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "deluxe" },
          { externalRoomId: "r1", roomTypeId: "deluxe" },
          { externalRoomId: "r2", roomTypeId: null },
        ]),
        channelRooms,
        vayada,
      ),
    ).toEqual({ status: 409, body: { code: "matches_incomplete", externalRoomIds: ["r1"] } });
    expect(
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "gone" },
          { externalRoomId: "r2", roomTypeId: null },
        ]),
        channelRooms,
        vayada,
      ),
    ).toEqual({ status: 409, body: { code: "room_not_sellable", externalRoomIds: ["r1"] } });
    expect(
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "deluxe" },
          { externalRoomId: "r2", roomTypeId: "deluxe" },
        ]),
        channelRooms,
        vayada,
      ),
    ).toEqual({ status: 409, body: { code: "no_rate_placed", externalRoomIds: ["r2"] } });
    expect(
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "deluxe" },
          { externalRoomId: "r2", roomTypeId: null },
        ]),
        channelRooms,
        vayada,
      ),
    ).toEqual({
      status: 409,
      body: { code: "guest_warning_unconfirmed", externalRoomIds: ["r1"] },
    });
  });

  it("places the rates of a set it accepts, with the guest warning confirmed", () => {
    expect(
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "deluxe", confirmGuests: { channel: 3, room: 2 } },
          { externalRoomId: "r2", roomTypeId: null },
        ]),
        channelRooms,
        vayada,
      ),
    ).toEqual({
      markupPercent: "10",
      matches: [
        {
          externalRoomId: "r1",
          roomTypeId: "deluxe",
          confirmedGuests: { channel: 3, room: 2 },
          rates: [
            { externalRateId: "a", offerId: "flex", confirmedMeal: null },
            { externalRateId: "b", offerId: "nr", confirmedMeal: null },
          ],
        },
        {
          externalRoomId: "r2",
          roomTypeId: null,
          confirmedGuests: null,
          rates: [],
        },
      ],
    });
  });

  it("takes the guest confirmation only for the counts the owner saw", () => {
    const check = (confirmGuests: { channel: number; room: number }) =>
      checkMatchingUpdate(
        update([
          { externalRoomId: "r1", roomTypeId: "deluxe", confirmGuests },
          { externalRoomId: "r2", roomTypeId: null },
        ]),
        channelRooms,
        vayada,
      );
    const refused = {
      status: 409,
      body: { code: "guest_warning_unconfirmed", externalRoomIds: ["r1"] },
    };
    // The room took more guests, or the channel sold it for fewer, when the owner looked.
    expect(check({ channel: 3, room: 1 })).toEqual(refused);
    expect(check({ channel: 4, room: 2 })).toEqual(refused);
    expect(check({ channel: 3, room: 2 })).toMatchObject({
      matches: [{ confirmedGuests: { channel: 3, room: 2 } }, { confirmedGuests: null }],
    });
  });

  it("needs the owner's word for each rate that doesn't say its meals, at the offer it sells at", () => {
    type Confirmed = { externalRateId: string; offerId: string; meal: "room_only" | "breakfast" }[];
    const check = (confirmMeals?: Confirmed, rooms = withBreakfast) =>
      checkMatchingUpdate(
        update([
          {
            externalRoomId: "r1",
            roomTypeId: "deluxe",
            confirmGuests: { channel: 3, room: 2 },
            confirmMeals,
          },
          { externalRoomId: "r2", roomTypeId: null },
        ]),
        channelRooms,
        rooms,
      );
    const refused = { status: 409, body: { code: "meals_unconfirmed", externalRoomIds: ["r1"] } };
    const a = { externalRateId: "a", offerId: "flex", meal: "room_only" } as const;
    const b = { externalRateId: "b", offerId: "nr", meal: "room_only" } as const;
    expect(check()).toEqual(refused);
    expect(check([a])).toEqual(refused);
    // Confirmed at another offer, or while the offer still had breakfast: not this price.
    expect(check([{ ...a, offerId: "bb" }, b])).toEqual(refused);
    expect(check([{ ...a, meal: "breakfast" }, b])).toEqual(refused);
    expect(check([a, b])).toMatchObject({
      matches: [
        {
          rates: [
            { externalRateId: "a", offerId: "flex", confirmedMeal: "room_only" },
            { externalRateId: "b", offerId: "nr", confirmedMeal: "room_only" },
          ],
        },
        { rates: [] },
      ],
    });
    // Nothing to confirm in a room whose offers all have the same meals: the answer isn't kept.
    expect(check([a, b], vayada)).toMatchObject({
      matches: [{ rates: [{ confirmedMeal: null }, { confirmedMeal: null }] }, { rates: [] }],
    });
  });
});
