import { describe, expect, it } from "vitest";

import {
  channelPriceMinor,
  pickSelfServePrices,
  type SelfServePricedOffer,
} from "./channexSelfServePriceExample.js";

type Night = SelfServePricedOffer["nights"][number];
const night = (date: string, rates: readonly string[], stopSell = false): Night => ({
  date,
  stopSell,
  rates: rates.map((rate, index) => ({ occupancy: index + 1, rate })),
});
const offer = (roomTypeName: string, nights: readonly Night[]): SelfServePricedOffer => ({
  roomTypeId: roomTypeName.toLowerCase(),
  roomTypeName,
  nights,
});
const pick = (
  offers: readonly SelfServePricedOffer[],
  overrides: Partial<Parameters<typeof pickSelfServePrices>[0]> = {},
) =>
  pickSelfServePrices({
    offers,
    free: () => true,
    today: "2027-03-01",
    currency: "EUR",
    markupPercent: "15",
    ...overrides,
  });

describe("VAY-2657 the channel's price", () => {
  it("adds the markup exactly, and rounds half up to the currency's price step", () => {
    expect(channelPriceMinor(10000n, "15", "EUR")).toEqual({ minor: 11500n, exact: true });
    expect(channelPriceMinor(10000n, "0", "EUR")).toEqual({ minor: 10000n, exact: true });
    expect(channelPriceMinor(10000n, "12.5", "EUR")).toEqual({ minor: 11250n, exact: true });
    // 100.10 + 15% = 115.115: half up.
    expect(channelPriceMinor(10010n, "15", "EUR")).toEqual({ minor: 11512n, exact: false });
    // 100.02 + 15% = 115.023: down.
    expect(channelPriceMinor(10002n, "15", "EUR")).toEqual({ minor: 11502n, exact: false });
    // Whole rupiah: 1,234,567 + 21.17% = 1,495,924.8339.
    expect(channelPriceMinor(123456700n, "21.17", "IDR")).toEqual({
      minor: 149592500n,
      exact: false,
    });
    // Beyond what a float holds.
    expect(channelPriceMinor(90071992547409930n, "10", "EUR").minor).toBe(99079191802150923n);
  });
});

describe("VAY-2657 the price example", () => {
  it("takes the first offer's first night from tomorrow that has a price, sales open and a free room", () => {
    const deluxe = offer("Deluxe", [
      night("2027-03-01", ["90.00", "100.00"]),
      night("2027-03-02", ["90.00", "101.00"], true),
      night("2027-03-03", ["90.00", "102.00"]),
      night("2027-03-04", ["90.00", "103.00", "140.00"]),
    ]);
    const { example } = pick([deluxe, offer("Villa", [night("2027-03-02", ["50.00"])])], {
      free: (room, date) => !(room === "deluxe" && date === "2027-03-03"),
    });
    expect(example).toEqual({
      roomTypeName: "Deluxe",
      date: "2027-03-04",
      currency: "EUR",
      adults: 2,
      price: "103.00",
      channelPrice: "118.45",
      channelPriceExact: true,
      markupPercent: "15",
    });
  });

  it("goes on to the next offer, and to one adult in a room for one", () => {
    const { example } = pick([
      offer("Deluxe", [night("2027-03-02", ["90.00", "100.00"], true)]),
      offer("Single", [night("2027-03-05", ["60.10"])]),
    ]);
    expect(example).toMatchObject({
      roomTypeName: "Single",
      adults: 1,
      channelPrice: "69.12",
      channelPriceExact: false,
    });
  });

  it("shows rupiah without decimals", () => {
    const { example, lowest } = pick([offer("Deluxe", [night("2027-03-02", ["1600000.00"])])], {
      currency: "IDR",
    });
    expect(example).toMatchObject({ price: "1600000", channelPrice: "1840000" });
    expect(lowest).toMatchObject({ price: "1840000", currency: "IDR" });
  });

  it("finds the lowest price over every offer, guest count and night that goes out, sold out or closed too", () => {
    const offers = [
      offer("Deluxe", [
        night("2027-02-28", ["1.00"]),
        night("2027-03-01", ["90.00", "100.00"]),
        night("2027-03-02", ["85.00", "95.00"], true),
      ]),
      offer("Villa", [night("2027-03-09", ["80.00", "70.00"]), night("2027-03-10", ["70.00"])]),
    ];
    expect(pick(offers, { free: () => false })).toEqual({
      example: null,
      lowest: {
        price: "80.50",
        currency: "EUR",
        date: "2027-03-09",
        roomTypeName: "Villa",
        adults: 2,
      },
    });
    // Today counts and a past night doesn't; a closed night's price is sent with its stop-sell.
    expect(pick([offers[0]!]).lowest).toMatchObject({ date: "2027-03-02", price: "97.75" });
  });

  it("has no example without an open night", () => {
    expect(pick([])).toEqual({ example: null, lowest: null });
    expect(pick([offer("Deluxe", [night("2027-03-02", ["9.00"], true)])])).toMatchObject({
      example: null,
      lowest: { price: "10.35", date: "2027-03-02" },
    });
  });
});
