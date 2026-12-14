import { describe, expect, it } from "vitest";
import {
  CHANNEX_INITIAL_ARI_ENTRY_LIMIT,
  CHANNEX_INITIAL_ARI_REFUSALS,
  channexInitialAriBatch,
  channexInitialAriBatchNights,
  refusedChannexInitialAriNight,
  type ChannexInitialAriNight,
} from "./channexInitialAriBatch.js";
import { channexOfferAriValueSha256, type ChannexOfferAriValue } from "./channexOfferDesiredAri.js";

const day = (offset: number) => {
  const date = new Date(Date.UTC(2026, 11, 14 + offset));
  return date.toISOString().slice(0, 10);
};
const closed = (date: string, rate = "500000.00", minStay = 1): ChannexOfferAriValue => ({
  property_id: "p",
  rate_plan_id: "r",
  date,
  rates: [
    { occupancy: 1, rate },
    { occupancy: 2, rate },
  ],
  min_stay_arrival: minStay,
  min_stay_through: 1,
  max_stay: 0,
  closed_to_arrival: false,
  closed_to_departure: false,
  stop_sell: true,
});
const nights = (count: number, value = (date: string, index: number) => closed(date)) =>
  Array.from({ length: count }, (_, index): ChannexInitialAriNight => {
    const date = day(index);
    return { date, value: value(date, index) };
  });

describe("first closed prices in batches (VAY-2679)", () => {
  it("sends equal neighbouring nights as one date range", () => {
    const batch = channexInitialAriBatch(nights(499));
    expect(batch.request.values).toHaveLength(1);
    expect(batch.request.values[0]).toMatchObject({ date_from: day(0), date_to: day(498) });
    expect(batch.request.values[0]).not.toHaveProperty("date");
    expect(batch.dates).toHaveLength(499);
  });

  it("starts a new range where the value changes, and stops at Channex's 100 entries", () => {
    const changing = nights(499, (date, index) => closed(date, `${100 + index}.00`));
    const first = channexInitialAriBatch(changing);
    expect(first.request.values).toHaveLength(CHANNEX_INITIAL_ARI_ENTRY_LIMIT);
    expect(first.dates).toEqual(changing.slice(0, 100).map(({ date }) => date));
    const weekly = channexInitialAriBatch(
      nights(499, (date, index) => closed(date, "1.00", index % 7 < 5 ? 1 : 2)),
    );
    expect(weekly.request.values.length).toBeLessThanOrEqual(CHANNEX_INITIAL_ARI_ENTRY_LIMIT);
    expect(weekly.dates.at(-1)).toBe(weekly.request.values.at(-1)!.date_to);
  });

  it("never spans a night that isn't in the batch", () => {
    const gap = nights(10).filter((_, index) => index !== 4);
    const batch = channexInitialAriBatch(gap);
    expect(batch.request.values.map(({ date_from, date_to }) => [date_from, date_to])).toEqual([
      [day(0), day(3)],
      [day(5), day(9)],
    ]);
    expect(batch.dates).not.toContain(day(4));
  });

  it("reads a stored batch back into its nights, each with the value it sent", () => {
    const sent = nights(6, (date, index) => closed(date, index < 3 ? "1.00" : "2.00"));
    const batch = channexInitialAriBatch(sent);
    const read = channexInitialAriBatchNights(JSON.parse(JSON.stringify(batch.request)));
    expect(read!.map(({ date }) => date)).toEqual(sent.map(({ date }) => date));
    // The same value (date included) as a one-night upload, so "last sent" compares equal.
    expect(read!.map(({ value }) => channexOfferAriValueSha256(value))).toEqual(
      sent.map(({ value }) => channexOfferAriValueSha256(value)),
    );
    // A one-night upload is not a batch.
    expect(channexInitialAriBatchNights({ values: [closed(day(0))] })).toBeNull();
    expect(() =>
      channexInitialAriBatchNights({ values: [{ date_from: day(3), date_to: day(1) }] }),
    ).toThrow("initial_ari_batch_unreadable");
  });

  it("names a night this job sent three times with the same value, and only then", () => {
    const sent = nights(5);
    const batch = channexInitialAriBatch(sent).request;
    const refusal = { request: batch, unconfirmed: [day(2)] };
    expect(refusedChannexInitialAriNight(sent, [refusal, refusal])).toBeNull();
    expect(
      refusedChannexInitialAriNight(sent, Array(CHANNEX_INITIAL_ARI_REFUSALS).fill(refusal)),
    ).toEqual({ date: day(2), count: 1 });
    // A changed price starts from zero.
    const repriced = nights(5, (date) => closed(date, "9.00"));
    expect(
      refusedChannexInitialAriNight(repriced, Array(CHANNEX_INITIAL_ARI_REFUSALS).fill(refusal)),
    ).toBeNull();
    // Nights never refused, or a confirmed batch, count nothing.
    expect(
      refusedChannexInitialAriNight(sent, [
        ...Array(CHANNEX_INITIAL_ARI_REFUSALS).fill({ request: batch, unconfirmed: [] }),
        { request: batch, unconfirmed: null },
      ]),
    ).toBeNull();
  });
});
