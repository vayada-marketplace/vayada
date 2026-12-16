import { describe, expect, it } from "vitest";

import {
  bookingComMappings,
  channexDerivedOption,
  holdsBookingComMappings,
  holdsChannexDerivedOption,
  keepDroppedBookingComMappings,
  type BookingComRateDetails,
  type ChannexOfferRate,
} from "./channexBookingComMappings.js";

const flex: ChannexOfferRate = {
  offerId: "flex",
  primaryOccupancy: 2,
  options: [
    { occupancy: 2, ratePlanId: "rate-2" },
    { occupancy: 1, ratePlanId: "rate-1" },
  ],
};
const rate = (values: Partial<BookingComRateDetails> = {}): BookingComRateDetails => ({
  externalRoomId: "586818903",
  externalRateId: "16385046",
  pricingType: "OBP",
  maxPersons: 2,
  occupancies: [1, 2],
  readonly: false,
  ...values,
});
const matches = [
  {
    externalRoomId: "586818903",
    rates: [
      { externalRateId: "16385046", offerId: "flex" },
      { externalRateId: "16385047", offerId: null },
    ],
  },
];
const build = (
  channelRate: BookingComRateDetails = rate(),
  options: { markupPercent?: string; stopSell?: boolean; offers?: ChannexOfferRate[] } = {},
) =>
  bookingComMappings({
    matches,
    channelRates: [channelRate],
    offerRates: options.offers ?? [flex],
    markupPercent: options.markupPercent ?? "0",
    stopSell: options.stopSell ?? false,
  });
const mapped = (result: ReturnType<typeof build>) => {
  if (result.kind !== "mappings") throw new Error(result.reason);
  return result.ratePlans;
};
const sold = (result: ReturnType<typeof build>) =>
  mapped(result).map(({ rate_plan_id, settings }) => [
    rate_plan_id,
    settings.occupancy,
    settings.primary_occ,
  ]);

describe("VAY-2658 Booking.com mappings", () => {
  it("maps each guest count to its own rate, one of them primary, as Channex's example does", () => {
    const settings = {
      room_type_code: 586818903,
      rate_plan_code: 16385046,
      pricing_type: "OBP",
      readonly: false,
      derived_option: {},
    };
    // The rate that's placed on no offer isn't sold, so it isn't mapped.
    expect(mapped(build())).toEqual([
      { rate_plan_id: "rate-1", settings: { ...settings, occupancy: 1, primary_occ: false } },
      { rate_plan_id: "rate-2", settings: { ...settings, occupancy: 2, primary_occ: true } },
    ]);
  });

  it("sells only the guest counts both sides have, always with exactly one primary", () => {
    expect(sold(build(rate({ occupancies: [1, 2, 3, 4], maxPersons: 4 })))).toEqual([
      ["rate-1", 1, false],
      ["rate-2", 2, true],
    ]);
    // Our primary count isn't there: the highest one that is takes its place.
    expect(sold(build(rate({ occupancies: [1], maxPersons: 1 })))).toEqual([["rate-1", 1, true]]);
    expect(build(rate({ occupancies: [3, 4] }))).toMatchObject({
      kind: "unusable",
      reason: "no_common_guests",
    });
  });

  it("maps a rate with one price once, for the guests it takes", () => {
    const standard = (maxPersons: number | null) =>
      rate({ pricingType: "Standard", occupancies: [], maxPersons });
    expect(sold(build(standard(2)))).toEqual([["rate-2", 2, true]]);
    expect(sold(build(standard(1)))).toEqual([["rate-1", 1, true]]);
    // It takes more guests than we price, or doesn't say: our price for the most.
    expect(sold(build(standard(3)))).toEqual([["rate-2", 2, true]]);
    expect(sold(build(standard(null)))).toEqual([["rate-2", 2, true]]);
  });

  it("passes on the pricing model and the read-only flag as they came", () => {
    for (const { settings } of mapped(build(rate({ pricingType: "RLO", readonly: true }))))
      expect(settings).toMatchObject({ pricing_type: "RLO", readonly: true });
  });

  it("adds the markup and stops sales on every mapping", () => {
    for (const { settings } of mapped(build(rate(), { markupPercent: "12.5", stopSell: true })))
      expect(settings.derived_option).toEqual({
        rate: [["increase_by_percent", "12.5"]],
        stop_sell: [["set", true]],
      });
    expect(channexDerivedOption({ markupPercent: "0", stopSell: false })).toEqual({});
  });

  it("maps nothing when a match can't be sent whole", () => {
    expect(build(rate({ externalRateId: "999" }))).toEqual({
      kind: "unusable",
      reason: "channel_rate_missing",
      externalRoomId: "586818903",
      externalRateId: "16385046",
    });
    expect(build(rate(), { offers: [] })).toMatchObject({ reason: "offer_rate_missing" });
    // Prices per guest count, but not for which: as one price, only one count of it would sell.
    expect(build(rate({ occupancies: [] }))).toMatchObject({ reason: "channel_guests_unknown" });
  });

  it("sees a rule on the channel itself that no mapping shows", () => {
    const holds = (derived_option: unknown) =>
      holdsChannexDerivedOption(channexDerivedOption({ markupPercent: "15", stopSell: false }), {
        hotel_id: "1",
        derived_option,
      });
    expect(holds({ rate: [["increase_by_percent", 15]], stop_sell: [] })).toBe(true);
    for (const other of [
      undefined,
      {},
      { rate: [["increase_by_percent", "12"]] },
      { rate: [["increase_by_percent", "15"]], stop_sell: [["set", true]] },
      { rate: [["increase_by_percent", "15"]], min_stay_through: [["set", "2"]] },
    ])
      expect(holds(other)).toBe(false);
    const none = channexDerivedOption({ markupPercent: "0", stopSell: false });
    expect(holdsChannexDerivedOption(none, { hotel_id: "1" })).toBe(true);
    expect(
      holdsChannexDerivedOption(none, { derived_option: { stop_sell: [["set", true]] } }),
    ).toBe(false);
  });

  it("recognizes its mappings in Channex's answer, and any difference", () => {
    const expected = mapped(build(rate(), { markupPercent: "15", stopSell: true }));
    // Channex adds its own settings, may answer in another order, and numbers as text.
    const held = [...expected].reverse().map((mapping) => ({
      id: "channex-id",
      ...mapping,
      settings: {
        ...mapping.settings,
        room_type_code: String(mapping.settings.room_type_code),
        derived_option: {
          ...mapping.settings.derived_option,
          rate: [["increase_by_percent", "15.00"]],
        },
        something_new: 1,
      },
    }));
    expect(holdsBookingComMappings(expected, held)).toBe(true);
    const first = held[0]!;
    const change = (settings: Record<string, unknown>) => [
      { ...first, settings: { ...first.settings, ...settings } },
      held[1]!,
    ];
    for (const different of [
      held.slice(1),
      [...held, held[0]!],
      [held[0]!, held[0]!],
      [{ ...first, rate_plan_id: "other" }, held[1]!],
      change({ occupancy: 3 }),
      change({ primary_occ: false }),
      change({ derived_option: {} }),
      change({ derived_option: { ...first.settings.derived_option, stop_sell: [] } }),
      change({
        derived_option: { ...first.settings.derived_option, min_stay_arrival: [["set", 3]] },
      }),
      null,
    ])
      expect(holdsBookingComMappings(expected, different)).toBe(false);
  });
});

describe("VAY-2712 dropped Booking.com mappings", () => {
  const planned = mapped(build());
  const old = (
    room: number | string,
    rateCode: number | string,
    occupancy: number,
    primary: boolean,
  ) => ({
    rate_plan_id: `old-${rateCode}-${occupancy}`,
    settings: {
      room_type_code: room,
      rate_plan_code: rateCode,
      occupancy,
      pricing_type: "OBP",
      primary_occ: primary,
      readonly: false,
      derived_option: { rate: [["increase_by_percent", "10"]] },
      // Channex's own settings don't come back.
      some_channex_setting: true,
    },
  });
  const channelRates = [
    rate(),
    rate({ externalRateId: "16385047" }),
    rate({ externalRateId: "999" }),
  ];

  it("keeps a rate the channel has mapped and the matches leave out, with no sales and its guest counts", () => {
    const result = keepDroppedBookingComMappings({
      planned,
      current: [old(586818903, 16385047, 1, false), old("586818903", "16385047", 2, true)],
      channelRates,
    });
    expect(result.closed).toEqual([{ externalRoomId: "586818903", externalRateId: "16385047" }]);
    const kept = result.ratePlans.filter((plan) => plan.settings.rate_plan_code === 16385047);
    expect(kept).toEqual([
      {
        rate_plan_id: "rate-1",
        settings: {
          room_type_code: 586818903,
          rate_plan_code: 16385047,
          occupancy: 1,
          pricing_type: "OBP",
          primary_occ: false,
          readonly: false,
          derived_option: { stop_sell: [["set", true]] },
        },
      },
      expect.objectContaining({
        rate_plan_id: "rate-2",
        settings: expect.objectContaining({ occupancy: 2, primary_occ: true }),
      }),
    ]);
    // The planned mappings go out as planned, and Channex shows the whole set as held.
    expect(result.ratePlans.filter((plan) => plan.settings.rate_plan_code === 16385046)).toEqual(
      planned,
    );
    expect(holdsBookingComMappings(result.ratePlans, result.ratePlans)).toBe(true);
  });

  it("keeps nothing of a rate the matches map, nor of one Booking.com removed, nor a broken mapping", () => {
    const result = keepDroppedBookingComMappings({
      planned,
      current: [
        // Mapped now: only the planned guest counts go out.
        old(586818903, 16385046, 3, false),
        // Booking.com no longer has it.
        old(586818903, 404, 2, true),
        {
          rate_plan_id: "",
          settings: { room_type_code: 586818903, rate_plan_code: 999, occupancy: 2 },
        },
        {
          rate_plan_id: "x",
          settings: { room_type_code: 586818903, rate_plan_code: 999, occupancy: 0 },
        },
        "not a mapping",
      ],
      channelRates,
    });
    expect(result).toEqual({ ratePlans: planned, closed: [] });
  });

  it("gives a kept rate exactly one primary, and one mapping per guest count", () => {
    const result = keepDroppedBookingComMappings({
      planned: [],
      current: [
        old(586818903, 999, 1, true),
        old(586818903, 999, 2, true),
        old(586818903, 999, 2, false),
      ],
      channelRates,
    });
    expect(
      result.ratePlans.map(({ settings }) => [settings.occupancy, settings.primary_occ]),
    ).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(result.closed).toEqual([{ externalRoomId: "586818903", externalRateId: "999" }]);
  });

  it("points a kept rate of a room that still sells at that room's rate ids, so the room sends one count", () => {
    // Rate 16385047 was mapped to another room type's rates (old-…); its room now sells at flex's rates only.
    const result = keepDroppedBookingComMappings({
      planned,
      current: [old(586818903, 16385047, 1, false), old(586818903, 16385047, 2, true)],
      channelRates,
    });
    expect(
      result.ratePlans
        .filter((plan) => plan.settings.rate_plan_code === 16385047)
        .map((plan) => [plan.rate_plan_id, plan.settings.occupancy, plan.settings.primary_occ]),
    ).toEqual([
      ["rate-1", 1, false],
      ["rate-2", 2, true],
    ]);
    // Mapped only at a guest count the room doesn't sell any more: still kept closed, once, at a count Booking.com
    // has, on one of the room's ids (its price doesn't matter).
    const three = keepDroppedBookingComMappings({
      planned,
      current: [old(586818903, 16385047, 3, true)],
      channelRates: [rate(), rate({ externalRateId: "16385047", occupancies: [1, 2, 3] })],
    });
    expect(three.closed).toEqual([{ externalRoomId: "586818903", externalRateId: "16385047" }]);
    expect(
      three.ratePlans
        .filter((plan) => plan.settings.rate_plan_code === 16385047)
        .map((plan) => [plan.rate_plan_id, plan.settings.occupancy, plan.settings.primary_occ]),
    ).toEqual([["rate-1", 3, true]]);
    // Booking.com no longer has its only guest count, and the room isn't sold: its old id, at a count it has.
    const gone = keepDroppedBookingComMappings({
      planned: [],
      current: [old(7, 9, 3, true)],
      channelRates: [rate({ externalRoomId: "7", externalRateId: "9", occupancies: [1, 2] })],
    });
    expect(gone.ratePlans.map((plan) => [plan.rate_plan_id, plan.settings.occupancy])).toEqual([
      ["old-9-3", 2],
    ]);
  });

  it("keeps only the guest counts Booking.com has now, and one mapping for a rate with one price", () => {
    const other = (externalRateId: string, values: Partial<BookingComRateDetails>) =>
      rate({ externalRoomId: "7", externalRateId, ...values });
    const result = keepDroppedBookingComMappings({
      planned: [],
      current: [
        old(7, 1, 1, false),
        old(7, 1, 2, false),
        old(7, 1, 3, true),
        old(7, 2, 1, false),
        old(7, 2, 2, true),
      ],
      channelRates: [
        other("1", { occupancies: [1, 2] }),
        other("2", { pricingType: "Standard", occupancies: [], maxPersons: 2 }),
      ],
    });
    expect(
      result.ratePlans.map(({ settings }) => [
        settings.rate_plan_code,
        settings.occupancy,
        settings.primary_occ,
        settings.pricing_type,
      ]),
    ).toEqual([
      [1, 1, false, "OBP"],
      [1, 2, true, "OBP"],
      [2, 2, true, "Standard"],
    ]);
  });

  it("keeps nothing when the channel has nothing mapped", () => {
    for (const current of [[], undefined, null, {}])
      expect(keepDroppedBookingComMappings({ planned, current, channelRates })).toEqual({
        ratePlans: planned,
        closed: [],
      });
  });
});
