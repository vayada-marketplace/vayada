import { describe, expect, it, vi } from "vitest";
import {
  CHANNEX_INITIAL_ARI_PRICE_FIELDS,
  CHANNEX_INITIAL_ARI_READ_NIGHTS,
  CHANNEX_INITIAL_ARI_RULE_FIELDS,
  readChannexInitialAriBatch,
} from "./channexInitialAriBatchReadback.js";
import type { ChannexOfferAriValue } from "../domains/channexOfferDesiredAri.js";

vi.mock("./channexStagedPriceReadback.js", () => ({
  readChannexStagedOptions: vi.fn(async () => [
    { occupancy: 1, id: "11111111-1111-4111-8111-111111111111" },
    { occupancy: 2, id: "22222222-2222-4222-8222-222222222222" },
  ]),
}));

const primary = "22222222-2222-4222-8222-222222222222";
const identity = {
  externalPropertyId: "33333333-3333-4333-8333-333333333333",
  externalRoomTypeId: "44444444-4444-4444-8444-444444444444",
  externalRatePlanId: primary,
};
const day = (offset: number) =>
  new Date(Date.UTC(2026, 11, 14 + offset)).toISOString().slice(0, 10);
const value = (date: string): ChannexOfferAriValue => ({
  property_id: identity.externalPropertyId,
  rate_plan_id: primary,
  date,
  rates: [
    { occupancy: 1, rate: "400.00" },
    { occupancy: 2, rate: "500.00" },
  ],
  min_stay_arrival: 2,
  min_stay_through: 1,
  max_stay: 0,
  closed_to_arrival: false,
  closed_to_departure: false,
  stop_sell: true,
});

/** Channex as it should be after the batch; `wrong` nights show another value. */
function channex(wrong: Record<string, Record<string, unknown>> = {}) {
  const reads: URLSearchParams[] = [];
  const get = vi.fn(async (_method: "GET", path: string) => {
    const query = new URL(path, "https://app.channex.io").searchParams;
    reads.push(query);
    const option = query.get("filter[rate_plan_id]")!;
    const from = query.get("filter[date][gte]")!,
      through = query.get("filter[date][lte]")!;
    const dates: Record<string, unknown> = {};
    for (let offset = 0; offset < 600; offset++) {
      const date = day(offset);
      if (date < from || date > through) continue;
      const shown = {
        rate: option === primary ? "500.00" : "400.00",
        stop_sell: true,
        ...(option === primary
          ? {
              min_stay_arrival: 2,
              min_stay_through: 1,
              max_stay: 0,
              closed_to_arrival: false,
              closed_to_departure: false,
            }
          : {}),
      };
      dates[date] = { ...shown, ...(wrong[date] ?? {}) };
    }
    return { data: { [option]: dates } };
  });
  return { get, reads };
}

const all = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ date: day(index), value: value(day(index)) }));

describe("reading a batch of first closed prices back (VAY-2679)", () => {
  it("reads 499 nights per guest count in parts of at most 200 nights, and confirms them", async () => {
    const shown = channex();
    const read = await readChannexInitialAriBatch({}, "flex", 2, identity, all(499), shown.get);
    expect(read.unconfirmed).toEqual([]);
    expect(shown.reads).toHaveLength(6);
    for (const query of shown.reads) {
      const span =
        (Date.parse(query.get("filter[date][lte]")!) -
          Date.parse(query.get("filter[date][gte]")!)) /
          86_400_000 +
        1;
      expect(span).toBeLessThanOrEqual(CHANNEX_INITIAL_ARI_READ_NIGHTS);
      expect(query.get("filter[restrictions]")).toBe(
        query.get("filter[rate_plan_id]") === primary
          ? CHANNEX_INITIAL_ARI_RULE_FIELDS
          : CHANNEX_INITIAL_ARI_PRICE_FIELDS,
      );
    }
  });

  it("names each night Channex shows otherwise, or not at all", async () => {
    const shown = channex({
      [day(3)]: { rate: "1.00" },
      [day(7)]: { stop_sell: false },
      [day(9)]: { min_stay_arrival: 1 },
    });
    const nights = all(12).filter(({ date }) => date !== day(11));
    const missing = [...nights, { date: day(700), value: value(day(700)) }];
    const read = await readChannexInitialAriBatch({}, "flex", 2, identity, missing, shown.get);
    expect(read.unconfirmed).toEqual([day(3), day(7), day(9), day(700)]);
  });

  it("refuses to judge from an answer with errors, or an open night", async () => {
    const broken = vi.fn(async () => ({ errors: { code: "x" } }));
    await expect(
      readChannexInitialAriBatch({}, "flex", 2, identity, all(2), broken),
    ).rejects.toThrow("initial_ari_batch_readback_unavailable");
    const open = { ...value(day(0)), stop_sell: false } as ChannexOfferAriValue;
    await expect(
      readChannexInitialAriBatch({}, "flex", 2, identity, [{ date: day(0), value: open }], broken),
    ).rejects.toThrow("initial_ari_batch_open");
  });
});
