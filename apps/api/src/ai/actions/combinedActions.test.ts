// VAY-2509: what the combined actions work out from their reads. Their safety (leaks, rights,
// other hotels) is in the generated actionSafety.test.ts; this is their arithmetic and rules.
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { buildApp } from "../../app.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { ACTION_FIXTURES } from "./actionFixtures.fixtures.js";
import { WORLD, worldAuthorization, worldContext } from "./actionTestWorld.fixtures.js";
import { bookingsSearch } from "./bookings.js";
import { briefingToday } from "./briefingToday.js";
import { calendarDays } from "./calendarDays.js";
import { channelAlertsList } from "./channelAlertsList.js";
import {
  defineComposedAction,
  type BaseRead,
  type BaseReadResult,
} from "./defineComposedAction.js";
import {
  bookingSourcesRead,
  bookingStatsRead,
  inboxUnreadRead,
  pricingRulesRead,
  ratesNotSellingRead,
  type PricingOfferRead,
} from "./internalReads.js";
import { performanceCompare } from "./performanceCompare.js";
import { offerInWindow, pricingGet } from "./pricingGet.js";
import { runRouteAction } from "./runRouteAction.js";
import { nightReasons, restrictionsOn, whyNotBookable } from "./whyNotBookable.js";

const P = "6f1c2a4e-0000-4000-8000-000000000001";
const ok = (data: unknown): BaseReadResult => ({ ok: true, data });
const refused: BaseReadResult = { ok: false, error: { code: "not_allowed", message: "no" } };
const busy: BaseReadResult = { ok: false, error: { code: "busy", message: "try again" } };

const rules = (extra: Partial<Record<string, unknown>> = {}) => ({
  minArrivalNights: 1,
  maxStayNights: null,
  closedToArrival: false,
  closedToDeparture: false,
  stopSell: false,
  ...extra,
});
const offer = (id: string, restrictions: unknown, extra: Record<string, unknown> = {}) =>
  ({
    id,
    meal: { kind: "room_only" },
    price: {
      kind: "independent",
      calendar: { base: null, months: [], seasons: [], weekdays: [], dates: [] },
    },
    restrictions,
    ...extra,
  }) as PricingOfferRead;
const own = (extra: Record<string, unknown> = {}) => ({
  kind: "own",
  rules: rules(),
  seasons: [],
  dates: [],
  ...extra,
});
const day = (extra: Record<string, unknown> = {}) => ({
  stayDate: "2026-12-14",
  roomTypeId: "rt",
  totalCount: 4,
  blockedCount: 0,
  availableCount: 2,
  status: "open" as const,
  ...extra,
});

describe("why_not_bookable's reasons (VAY-2509)", () => {
  it("reads the calendar: closed, sold out, blocked", () => {
    const none = { roomTypeId: "rt", offers: [offer("a", own())] };
    expect(nightReasons(day({ status: "closed" }), none, new Set()).reasons).toEqual(["closed"]);
    expect(nightReasons(day({ availableCount: 0 }), none, new Set()).reasons).toEqual(["sold_out"]);
    expect(
      nightReasons(day({ availableCount: 0, blockedCount: 4 }), none, new Set()).reasons,
    ).toEqual(["blocked"]);
    expect(
      nightReasons(day({ availableCount: 0, blockedCount: 1 }), none, new Set()).reasons,
    ).toEqual(["sold_out", "blocked"]);
  });

  it("finds no rate when the booking page sells none of the room's rates", () => {
    expect(nightReasons(day(), undefined, null).reasons).toEqual(["no_published_rate"]);
    const channelsOnly = {
      roomTypeId: "rt",
      offers: [
        offer("a", own(), { sale: "channels_only" }),
        offer("b", own(), { sale: "not_sold" }),
      ],
    };
    expect(nightReasons(day(), channelsOnly, null).reasons).toEqual(["no_published_rate"]);
  });

  it("takes a dated rule over a season over the rate's own, and a season over the new year", () => {
    const rate = offer(
      "a",
      own({
        rules: rules({ minArrivalNights: 2 }),
        seasons: [{ from: "12-20", through: "01-05", rules: rules({ closedToArrival: true }) }],
        dates: [{ date: "2027-01-01", rules: rules({ stopSell: true }) }],
      }),
    );
    expect(restrictionsOn(rate, [rate], "2026-12-14")).toMatchObject({ minArrivalNights: 2 });
    expect(restrictionsOn(rate, [rate], "2026-12-31")).toMatchObject({ closedToArrival: true });
    expect(restrictionsOn(rate, [rate], "2027-01-03")).toMatchObject({ closedToArrival: true });
    expect(restrictionsOn(rate, [rate], "2027-01-01")).toMatchObject({ stopSell: true });
    const room = { roomTypeId: "rt", offers: [rate] };
    expect(nightReasons(day({ stayDate: "2026-12-14" }), room, null)).toEqual({
      reasons: ["min_stay"],
      minStayNights: 2,
    });
    expect(nightReasons(day({ stayDate: "2026-12-31" }), room, null).reasons).toEqual([
      "closed_to_arrival",
    ]);
    expect(nightReasons(day({ stayDate: "2027-01-01" }), room, null).reasons).toEqual([
      "stop_sell",
    ]);
  });

  it("reads a linked rate's inherited rules from its parent, and needs every rate stopped", () => {
    const parent = offer("parent", own({ rules: rules({ stopSell: true }) }));
    const child = {
      ...offer("child", { kind: "inherit" }),
      price: {
        kind: "linked",
        parentId: "parent",
        adjustment: { kind: "fixed", deltaMinor: "0" },
        dateOverrides: [],
      },
    } as PricingOfferRead;
    expect(restrictionsOn(child, [parent, child], "2026-12-14")).toMatchObject({ stopSell: true });
    expect(
      nightReasons(day(), { roomTypeId: "rt", offers: [parent, child] }, null).reasons,
    ).toEqual(["stop_sell"]);
    const open = offer("open", own());
    expect(
      nightReasons(day(), { roomTypeId: "rt", offers: [parent, child, open] }, null).reasons,
    ).toEqual([]);
  });

  it("says payment isn't ready only when guests can pay for none of the page's rates", () => {
    const room = { roomTypeId: "rt", offers: [offer("a", own()), offer("b", own())] };
    expect(nightReasons(day(), room, new Set(["rt:a"])).reasons).toEqual([]);
    expect(nightReasons(day(), room, new Set(["rt:a", "rt:b"])).reasons).toEqual([
      "payment_not_ready",
    ]);
  });
});

describe("pricing_get's window (VAY-2509)", () => {
  it("says so when nothing is published yet, and passes other failures on (VAY-2736)", async () => {
    const input = { propertyId: P, from: "2026-12-14", to: "2026-12-14" };
    const answer = async (result: BaseReadResult) =>
      pricingGet.run(input, reads(new Map([[pricingRulesRead, () => result]])).read);
    expect(
      await answer({ ok: false, error: { code: "not_found", message: "Not found." } }),
    ).toEqual({
      ok: false,
      error: { code: "not_found", message: "This property has no published prices yet." },
    });
    expect(await answer(busy)).toEqual(busy);
  });

  it("keeps the seasons and dated entries that touch the window, also over the new year", () => {
    const rate = {
      ...offer(
        "a",
        own({
          seasons: [{ from: "06-01", through: "08-31", rules: rules() }],
          dates: [{ date: "2027-01-02", rules: rules() }],
        }),
      ),
      price: {
        kind: "independent",
        calendar: {
          base: null,
          months: [],
          seasons: [
            {
              name: "Winter",
              from: "12-20",
              through: "01-10",
              price: { mode: "flat", amountMinor: "1" },
            },
            {
              name: "Summer",
              from: "06-01",
              through: "08-31",
              price: { mode: "flat", amountMinor: "2" },
            },
          ],
          weekdays: [],
          dates: [
            { date: "2026-12-30", price: { mode: "flat", amountMinor: "3" } },
            { date: "2027-02-01", price: { mode: "flat", amountMinor: "4" } },
          ],
        },
      },
    } as PricingOfferRead;
    const cut = offerInWindow(rate, "2026-12-28", "2027-01-03");
    expect(
      cut.price.kind === "independent" && cut.price.calendar.seasons.map((s) => s.name),
    ).toEqual(["Winter"]);
    expect(cut.price.kind === "independent" && cut.price.calendar.dates.map((d) => d.date)).toEqual(
      ["2026-12-30"],
    );
    expect(cut.restrictions.kind === "own" && cut.restrictions.seasons).toEqual([]);
    expect(cut.restrictions.kind === "own" && cut.restrictions.dates.map((d) => d.date)).toEqual([
      "2027-01-02",
    ]);
  });
});

/** A fake base read that answers from a table, and records what was asked. */
function reads(answers: Map<unknown, (input: Record<string, unknown>) => BaseReadResult>) {
  const asked: { action: string; input: Record<string, unknown> }[] = [];
  const read: BaseRead = async (action, input) => {
    asked.push({ action: action.name, input });
    return answers.get(action)?.(input) ?? refused;
  };
  return { read, asked };
}

const booking = (status: string, checkIn: string, checkOut: string) => ({
  status,
  stay: { checkIn, checkOut },
});

describe("briefing_today's counts (VAY-2509)", () => {
  it("counts confirmed stays only, as the PMS dashboard does: no ended, draft or pending ones", async () => {
    const stays = [
      booking("confirmed", "2026-12-14", "2026-12-16"), // arrives, not checked in
      booking("checked_in", "2026-12-14", "2026-12-15"), // arrives, in house
      booking("in_house", "2026-12-12", "2026-12-14"), // leaves today
      booking("in_house", "2026-12-10", "2026-12-20"), // stays on
      booking("canceled", "2026-12-14", "2026-12-15"), // ended: not counted
      booking("no_show", "2026-12-13", "2026-12-14"), // ended: not counted
      booking("draft", "2026-12-14", "2026-12-15"), // a checkout in progress: not counted
      booking("pending_payment", "2026-12-14", "2026-12-16"), // only in awaitingConfirmation
    ];
    const { read, asked } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [
          bookingsSearch,
          (input) =>
            input["status"] === "pending_payment"
              ? ok({ items: [], pagination: { total: 3 } })
              : ok({ items: stays, pagination: { total: stays.length } }),
        ],
        [inboxUnreadRead, () => ok({ threadCount: 2 })],
      ]),
    );
    const result = await briefingToday.run({ propertyId: P, date: "2026-12-14" }, read);
    expect(result).toEqual({
      ok: true,
      data: {
        propertyId: P,
        date: "2026-12-14",
        arrivals: 2,
        departures: 1,
        stayingTonight: 3,
        inHouse: 3,
        notCheckedIn: 1,
        awaitingConfirmation: 3,
        unreadThreads: 2,
        // The person may not read the channel manager: null, not zero.
        channelProblems: null,
        partial: false,
      },
    });
    // One stay read around the day: the night before through the day itself.
    expect(asked[0]).toEqual({
      action: "bookings_search",
      input: { propertyId: P, stayFrom: "2026-12-13", stayTo: "2026-12-15", limit: 50, offset: 0 },
    });
  });

  it("reads at most four pages of stays, then says the counts are partial", async () => {
    const page = Array.from({ length: 50 }, () => booking("confirmed", "2026-12-14", "2026-12-15"));
    const { read, asked } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [bookingsSearch, () => ok({ items: page, pagination: { total: 260 } })],
        [channelAlertsList, () => ok({ problems: [{}, {}] })],
      ]),
    );
    const result = await briefingToday.run({ propertyId: P, date: "2026-12-14" }, read);
    expect(result).toMatchObject({
      ok: true,
      data: { arrivals: 200, partial: true, channelProblems: 2, unreadThreads: null },
    });
    expect(
      asked.filter((call) => call.input["stayFrom"]).map((call) => call.input["offset"]),
    ).toEqual([0, 50, 100, 150]);
  });

  it("fails as its bookings read fails", async () => {
    const { read } = reads(new Map());
    expect(await briefingToday.run({ propertyId: P, date: "2026-12-14" }, read)).toEqual(refused);
  });

  it("fails when a part is busy, rather than saying the person may not see it", async () => {
    const { read } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [bookingsSearch, () => ok({ items: [], pagination: { total: 0 } })],
        [inboxUnreadRead, () => busy],
      ]),
    );
    expect(await briefingToday.run({ propertyId: P, date: "2026-12-14" }, read)).toEqual(busy);
  });
});

describe("why_not_bookable's answer (VAY-2509)", () => {
  const night = () => ok({ days: [day({ stayDate: "2026-12-14" })] });
  const prices = () => ok({ rooms: [{ roomTypeId: "rt", offers: [offer("flex", own())] }] });
  const input = { propertyId: P, from: "2026-12-14", to: "2026-12-14" };

  it("fails when the price read is busy, never answering that nothing stops it", async () => {
    const { read } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [calendarDays, night],
        [pricingRulesRead, () => busy],
      ]),
    );
    expect(await whyNotBookable.run(input, read)).toEqual(busy);
  });

  it("says payment wasn't checked when the person may not read it", async () => {
    const { read } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [calendarDays, night],
        [pricingRulesRead, prices],
        [ratesNotSellingRead, () => refused],
      ]),
    );
    expect(await whyNotBookable.run(input, read)).toMatchObject({
      ok: true,
      data: { pricesChecked: true, paymentChecked: false },
    });
  });

  it("answers not found for a room type the calendar doesn't have", async () => {
    const { read } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [calendarDays, night],
        [pricingRulesRead, prices],
        [ratesNotSellingRead, () => ok({ rates: [] })],
      ]),
    );
    expect(await whyNotBookable.run({ ...input, roomTypeId: "other" }, read)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});

describe("performance_compare (VAY-2509)", () => {
  const stats = (current: number, previous: number) => () =>
    ok({
      metrics: {
        current: { bookingCount: current, pageViewCount: current * 10 },
        previous: { bookingCount: previous, pageViewCount: previous * 10 },
      },
    });
  const calendar = (occupied: number) => () =>
    ok({
      days: [
        { totalCount: 10, occupiedCount: occupied, blockedCount: 1 },
        { totalCount: 10, occupiedCount: occupied, blockedCount: 0 },
      ],
    });

  it("compares with the same dates last year, occupancy over all room nights", async () => {
    const { read, asked } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [bookingStatsRead, stats(4, 2)],
        [calendarDays, (input) => calendar(input["from"] === "2026-12-01" ? 7 : 3)()],
        [
          bookingSourcesRead,
          // Sorted by value by the route: the answer sorts by bookings and name instead.
          () =>
            ok({
              sourceMix: {
                items: [
                  { source: "booking_com", bookingCount: 2 },
                  { source: "direct", bookingCount: 4 },
                  { source: "airbnb", bookingCount: 2 },
                ],
              },
            }),
        ],
      ]),
    );
    const result = await performanceCompare.run(
      { propertyId: P, from: "2026-12-01", to: "2026-12-02" },
      read,
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        thisPeriod: {
          from: "2026-12-01",
          to: "2026-12-02",
          nights: 2,
          bookingsMade: 4,
          roomNightsSold: 14,
          roomNights: 20,
          blockedRoomNights: 1,
          occupancyPercent: 70,
          sources: [
            { source: "direct", bookings: 4 },
            { source: "airbnb", bookings: 2 },
            { source: "booking_com", bookings: 2 },
          ],
        },
        lastYear: {
          from: "2025-12-01",
          to: "2025-12-02",
          bookingsMade: 2,
          roomNightsSold: 6,
          occupancyPercent: 30,
        },
        lastYearHasData: true,
      },
    });
    expect(asked[0]!.input).toEqual({
      propertyId: P,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-02",
      previousPeriodStart: "2025-12-01",
      previousPeriodEnd: "2025-12-02",
    });
  });

  it("says there is no data for last year instead of zeros, and null without the calendar", async () => {
    const { read } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [bookingStatsRead, stats(4, 0)],
        [bookingSourcesRead, () => ok({ sourceMix: { items: [] } })],
      ]),
    );
    const result = await performanceCompare.run(
      { propertyId: P, from: "2026-12-01", to: "2026-12-02" },
      read,
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        thisPeriod: { bookingsMade: 4, roomNightsSold: null, occupancyPercent: null },
        lastYear: null,
        lastYearHasData: false,
      },
    });
  });

  it("fails when the calendar is busy, and counts last year's nights over 29 February", async () => {
    const busyCalendar = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [bookingStatsRead, stats(4, 2)],
        [calendarDays, () => busy],
      ]),
    );
    expect(
      await performanceCompare.run(
        { propertyId: P, from: "2026-12-01", to: "2026-12-02" },
        busyCalendar.read,
      ),
    ).toEqual(busy);

    const { read } = reads(
      new Map<unknown, (input: Record<string, unknown>) => BaseReadResult>([
        [bookingStatsRead, stats(4, 2)],
        [calendarDays, calendar(5)],
        [bookingSourcesRead, () => ok({ sourceMix: { items: [] } })],
      ]),
    );
    expect(
      await performanceCompare.run({ propertyId: P, from: "2028-02-28", to: "2028-03-01" }, read),
    ).toMatchObject({
      ok: true,
      data: {
        thisPeriod: { from: "2028-02-28", to: "2028-03-01", nights: 3 },
        lastYear: { from: "2027-02-28", to: "2027-03-01", nights: 2 },
      },
    });
  });
});

describe("combined actions in the runner (VAY-2509)", () => {
  const fixture = ACTION_FIXTURES.find((candidate) => candidate.action === "briefing_today@1")!;
  const granted = ["pms.reservation.read", "pms.inbox.read", "pms.channel_manager.read"] as const;
  const app = buildApp({
    logger: false,
    ...fixture.appOptions(),
    auth: worldAuthorization(granted).auth,
  });
  afterAll(async () => {
    await app.close();
  });

  it("is one call: one row and one slot, however many reads it makes", async () => {
    const log = memoryAiActionLog();
    const result = await runRouteAction(
      app,
      await worldContext(WORLD.OWNER, WORLD.ORG_A, granted),
      briefingToday,
      { propertyId: WORLD.P1, date: "2026-12-14" },
      {
        log,
        limits: testLimits({ settings: { inFlight: 1, slotWaitMs: 10 } }),
        client: "test_app",
      },
    );
    expect(result).toMatchObject({
      ok: true,
      data: { arrivals: 1, unreadThreads: 4, channelProblems: 1 },
    });
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ action: "briefing_today", outcome: "ok" });
  });

  it("refuses a read the action didn't declare, before any route runs", async () => {
    const sneaky = defineComposedAction({
      name: "sneaky_read",
      version: 1,
      description: "Reads something it did not declare, to prove the runner refuses it.",
      input: { propertyId: z.uuid() },
      uses: [calendarDays],
      permission: "pms.reservation.read",
      output: z.object({ ok: z.boolean() }),
      tier: "R1",
      surfaces: ["in_app"],
      reviewedBy: "test",
      run: (input, read) => read(bookingsSearch, { propertyId: input["propertyId"] }),
    });
    const result = await runRouteAction(
      app,
      await worldContext(WORLD.OWNER, WORLD.ORG_A, granted),
      sneaky,
      { propertyId: WORLD.P1 },
      { log: memoryAiActionLog(), limits: testLimits(), client: "test_app" },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "failed" } });
  });

  it("must take the price lane to read prices, and the property as a UUID", () => {
    const base = {
      name: "price_peek",
      version: 1,
      description: "Reads prices without the price lane, which the definition refuses.",
      input: { propertyId: z.uuid() },
      uses: [pricingRulesRead],
      permission: "pms.rooms_rates.read" as const,
      output: z.object({ ok: z.boolean() }),
      tier: "R1" as const,
      surfaces: ["in_app"] as const,
      reviewedBy: "test",
      run: async () => ok({ ok: true }),
    };
    expect(() => defineComposedAction(base)).toThrow(/price lane/);
    expect(() => defineComposedAction({ ...base, lane: "pricing" })).not.toThrow();
    expect(() =>
      defineComposedAction({ ...base, lane: "pricing", input: { propertyId: z.string() } }),
    ).toThrow(/UUID/);
  });
});
