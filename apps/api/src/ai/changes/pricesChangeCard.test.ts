// The card of a bulk price change (VAY-2526, design page §1 and §7): what changes, what stays as it
// is and why, the lowest, average and highest price before and after, the charges statement only
// where the prices need it, and a question closed as changed when the prices published now no
// longer give exactly the prices the change keeps.
import { describe, expect, it } from "vitest";

import { GARDEN, pricedRoom, pricesBasis, VILLA } from "../actions/pricesChange.fixtures.js";
import {
  assessPricesChange,
  pricesChange,
  type PricesChangeBasis,
} from "../actions/pricesChange.js";
import {
  CardReadError,
  CardTargetMissingError,
  changeArgumentProblem,
  changeLimitProblem,
  writeChangeCard,
  type CardReader,
} from "./changeCard.js";

const P = "cccccccc-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-09T09:40:00Z");
const ask = {
  propertyId: P,
  from: "2026-12-20",
  through: "2026-12-21",
  change: { kind: "percent", basisPoints: 1500 },
  rounding: "whole",
};
const STATEMENT = "By saving, you confirm these prices include all mandatory taxes and fees.";
const OWN =
  "Each new price becomes its night's own price, so a later price change for these nights " +
  "leaves it as it is.";

function reader(basis: PricesChangeBasis | null = pricesBasis(P), more: Partial<CardReader> = {}) {
  return {
    async rooms() {
      return [];
    },
    async roomTypeNames() {
      return new Map([
        [GARDEN, "Garden Room"],
        [VILLA, "Pool Villa"],
      ]);
    },
    async roomBlock() {
      return null;
    },
    async linkedRoomTypeIds() {
      return [];
    },
    async thread() {
      return null;
    },
    async booking() {
      return null;
    },
    async ratePlanName(_propertyId: string, _roomTypeId: string, offerId: string) {
      return offerId === "flex" ? "Flexible" : "Non-refundable";
    },
    async pricesChangeBasis() {
      return basis;
    },
    ...more,
  } satisfies CardReader;
}
/** The change as stored: the AI's input with what vayada planned when it asked. */
const stored = (input: Record<string, unknown>, basis = pricesBasis(P)) => ({
  ...input,
  ...pricesChange.currentState!.pick(basis, input)!,
});
const write = (args: Record<string, unknown>, read: CardReader = reader(), waiting = true) =>
  writeChangeCard("prices_change@1", {
    propertyId: P,
    arguments: args,
    reader: read,
    now: NOW,
    waiting,
  });

describe("the card of a bulk price change (VAY-2526)", () => {
  it("shows every changed price's range, the rates and the statement for one room type", async () => {
    expect(await write(stored({ ...ask, roomTypeIds: [GARDEN] }))).toEqual({
      question: "Raise Garden Room 15% for Sun 20 and Mon 21 Dec?",
      doneTitle: "Raised 4 Garden Room prices by 15% for Sun 20 and Mon 21 Dec",
      yesLabel: "Yes, change 4 prices",
      details: [
        { label: "Room", value: "Garden Room" },
        { label: "Rates", value: "Flexible and Non-refundable" },
        { label: "Nights", value: "Sun 20 and Mon 21 Dec, every day (2 nights)" },
        { label: "Change", value: "+15%, rounded to whole euros" },
        { label: "Prices", value: "4 prices change" },
        // Non-refundable follows exactly: €144.90, not rounded.
        { label: "Lowest", value: "EUR 144.90 (was EUR 126.00)" },
        { label: "Average", value: "EUR 152.95 (was EUR 133.00)" },
        { label: "Highest", value: "EUR 161.00 (was EUR 140.00)" },
      ],
      effects: [
        "If channels are connected, they get the new prices.",
        "Guests who already booked keep the price they booked.",
        OWN,
        STATEMENT,
        "Undo puts back the prices this change set, for 7 days. Prices have no Redo.",
      ],
      // Every price, for the app to write in the person's language; the Yes binds to it too.
      priceTable: {
        currency: "EUR",
        scale: 2,
        rooms: [
          {
            name: "Garden Room",
            rates: ["Flexible", "Non-refundable"],
            rows: ["2026-12-20", "2026-12-21"].map((date) => ({
              date,
              cells: [
                { fromMinor: "14000", toMinor: "16100" },
                { fromMinor: "12600", toMinor: "14490" },
              ],
            })),
          },
        ],
      },
    });
  });

  it("lists what stays as it is and why, with a minimum stay, for all room types", async () => {
    const card = await write(
      stored({ ...ask, from: "2026-12-23", through: "2026-12-25", minStayNights: 3 }),
    );
    expect(card.question).toBe("Raise prices 15% for Wed 23, Thu 24 and Fri 25 Dec?");
    expect(card.doneTitle).toBe("Raised 10 prices by 15% for Wed 23, Thu 24 and Fri 25 Dec");
    expect(card.details).toEqual([
      { label: "Rooms", value: "All: Garden Room and Pool Villa" },
      { label: "Rates", value: "Flexible and Non-refundable" },
      { label: "Nights", value: "Wed 23, Thu 24 and Fri 25 Dec, every day (3 nights)" },
      { label: "Change", value: "+15%, rounded to whole euros" },
      { label: "Min stay", value: "3 nights for arrivals on these dates" },
      { label: "Prices", value: "10 prices change · 6 minimum stays change · 2 stay as they are" },
      { label: "Lowest", value: "EUR 144.90 (was EUR 126.00)" },
      { label: "Average", value: "EUR 222.87 (was EUR 193.80)" },
      { label: "Highest", value: "EUR 299.00 (was EUR 260.00)" },
      { label: "Left as they are", value: "Pool Villa, Thu 24 Dec: closed (2 prices)" },
    ]);
    // The table has both room types; Pool Villa's closed night stays in it, with why.
    const [garden, villa] = card.priceTable!.rooms;
    expect([garden!.name, villa!.name]).toEqual(["Garden Room", "Pool Villa"]);
    expect(villa!.rows.map((row) => row.date)).toEqual(["2026-12-23", "2026-12-24", "2026-12-25"]);
    expect(villa!.rows[1]!.cells).toEqual([
      { kept: "closed", priceMinor: "26000" },
      { kept: "closed", priceMinor: "23400" },
    ]);
    expect(garden!.rows[2]!.cells[0]).toEqual({ fromMinor: "18000", toMinor: "20700" });
    // Garden Room's own price on 31 Dec: the reason says an earlier change's price stays too.
    const own = await write(stored({ ...ask, from: "2026-12-30", through: "2026-12-31" }));
    expect(own.details.at(-1)).toEqual({
      label: "Left as they are",
      value: "Garden Room, Thu 31 Dec: own price, set by hand or by an earlier change (2 prices)",
    });
    expect(own.priceTable!.rooms[0]!.rows[1]).toEqual({
      date: "2026-12-31",
      cells: [
        { kept: "own_price", priceMinor: "22000" },
        { kept: "own_price", priceMinor: "19800" },
      ],
    });
  });

  it("words an amount down, weekdays, no rounding, and no statement on a fixed charge policy", async () => {
    const policy = pricesBasis(P, { charges: "fixed_policy" });
    const card = await write(
      stored(
        {
          ...ask,
          roomTypeIds: [VILLA],
          through: "2026-12-27",
          weekdays: [5, 4],
          change: { kind: "amount", deltaMinor: "-2000" },
          rounding: "none",
        },
        policy,
      ),
      reader(policy),
    );
    expect(card.question).toBe("Lower Pool Villa by EUR 20.00 for Sun 20 Dec to Sun 27 Dec?");
    expect(card.details).toEqual(
      expect.arrayContaining([
        { label: "Nights", value: "Sun 20 Dec to Sun 27 Dec, only Fri and Sat (2 nights)" },
        { label: "Change", value: "−EUR 20.00" },
      ]),
    );
    expect(card.effects).not.toContain(STATEMENT);
  });

  it("asks for a minimum stay alone when no price changes", async () => {
    const card = await write(
      stored({
        ...ask,
        roomTypeIds: [GARDEN],
        change: { kind: "percent", basisPoints: 0 },
        minStayNights: 2,
      }),
    );
    expect(card).toMatchObject({
      question: "Set a minimum stay of 2 nights for Sun 20 and Mon 21 Dec?",
      yesLabel: "Yes, set the minimum stay",
    });
    expect(card.details.map((row) => row.label)).toEqual([
      "Room",
      "Nights",
      "Min stay",
      "Prices",
      "Left as they are",
    ]);
    expect(card.details[3]).toEqual({
      label: "Prices",
      value: "2 minimum stays change · 4 stay as they are",
    });
    // No price changes: no table.
    expect(card.priceTable).toBeUndefined();
    expect(card.effects).toEqual([
      "If channels are connected, they get the new minimum stay.",
      "Bookings already made stay as they are.",
      STATEMENT,
      "Undo puts back the minimum stays this change set, for 7 days. They have no Redo.",
    ]);
  });

  it("closes the question as changed when the prices published now give other prices", async () => {
    const args = stored(ask);
    const changed = async (basis: PricesChangeBasis | null) =>
      expect(write(args, reader(basis))).rejects.toThrow(CardTargetMissingError);
    // Passed nights stay out of the table: from 9 Dec, 8 Dec has passed.
    const passed = await write(
      stored({ ...ask, roomTypeIds: [GARDEN], from: "2026-12-08", through: "2026-12-09" }),
    );
    expect(passed.priceTable!.rooms[0]!.rows.map((row) => row.date)).toEqual(["2026-12-09"]);
    // A newer publication; a price saved meanwhile; a night that passed; the policy changed.
    await changed(pricesBasis(P, { revision: 8 }));
    await changed(pricesBasis(P, { rooms: [pricedRoom(P, GARDEN, "15000")] }));
    await changed(pricesBasis(P, { today: "2026-12-21" }));
    await changed(pricesBasis(P, { charges: "fixed_policy" }));
    await changed(null);
    // VAY-2641: prices other than the fingerprint names, or another count, are not the card asked.
    await expect(write({ ...args, planSha256: "0".repeat(64) })).rejects.toThrow(
      CardTargetMissingError,
    );
    await expect(write({ ...args, priceCount: 7 })).rejects.toThrow(CardTargetMissingError);
    // Without the read, no card.
    await expect(
      write(args, reader(pricesBasis(P), { pricesChangeBasis: undefined })),
    ).rejects.toThrow(CardReadError);
    // After the answer the card is its title and what was asked, whatever the prices are now.
    expect(await write(args, reader(pricesBasis(P, { revision: 9 })), false)).toEqual({
      question: "Raise prices 15% for Sun 20 and Mon 21 Dec?",
      doneTitle: "Raised 8 prices by 15% for Sun 20 and Mon 21 Dec",
      yesLabel: "Yes, change 8 prices",
      details: [
        { label: "Nights", value: "Sun 20 and Mon 21 Dec, every day (2 nights)" },
        { label: "Change", value: "+15%, rounded to whole euros" },
      ],
      effects: [],
    });
  });

  it("still writes a change asked before VAY-2641, which kept every price", async () => {
    const answer = pricesBasis(P);
    const { planned } = assessPricesChange(answer, ask);
    if (!planned.ok) throw new Error("not planned");
    const before = {
      ...ask,
      expectedRevision: 7,
      prices: planned.plan.prices,
      minStay: planned.plan.minStay,
      chargesStatement: true,
    };
    expect((await write(before)).yesLabel).toBe("Yes, change 8 prices");
    expect((await write(before, reader(pricesBasis(P, { revision: 9 })), false)).doneTitle).toBe(
      "Raised 8 prices by 15% for Sun 20 and Mon 21 Dec",
    );
  });

  it("refuses what no card could show, and limits the request alone already goes past", () => {
    expect(changeArgumentProblem("prices_change@1", { ...ask, through: "2026-12-19" })).toBe(
      "through: must not be before from",
    );
    expect(changeArgumentProblem("prices_change@1", { ...ask, through: "2027-12-21" })).toBe(
      "through: at most 366 nights from from",
    );
    expect(changeArgumentProblem("prices_change@1", { ...ask, weekdays: [4, 4] })).toBe(
      "weekdays: a day is named twice",
    );
    expect(
      changeArgumentProblem("prices_change@1", { ...ask, roomTypeIds: [GARDEN, GARDEN] }),
    ).toBe("roomTypeIds: a room type is named twice");
    expect(changeArgumentProblem("prices_change@1", ask)).toBeNull();
    // Rounding alone would move prices both ways: a change of 0 takes rounding none.
    const zero = { ...ask, change: { kind: "percent", basisPoints: 0 }, minStayNights: 3 };
    expect(changeArgumentProblem("prices_change@1", zero)).toBe(
      "rounding: a change of 0 (a minimum stay alone) takes rounding none",
    );
    expect(
      changeArgumentProblem("prices_change@1", {
        ...zero,
        change: { kind: "amount", deltaMinor: "0" },
      }),
    ).toBe("rounding: a change of 0 (a minimum stay alone) takes rounding none");
    expect(changeArgumentProblem("prices_change@1", { ...zero, rounding: "none" })).toBeNull();
    expect(changeLimitProblem("prices_change@1", ask, NOW)).toBeNull();
    // 71 nights are inside the 90 (VAY-2641); more nights still to come than that: no read, no
    // planning (132 nights).
    expect(
      changeLimitProblem("prices_change@1", { ...ask, through: "2027-02-28" }, NOW),
    ).toBeNull();
    const winter = { ...ask, through: "2027-04-30" };
    expect(changeLimitProblem("prices_change@1", winter, NOW)).toEqual({
      message: expect.stringContaining("vayada can't make this change."),
      limits: [
        "This asks for 132 nights. AI can change prices for 90 nights at most. Ask for fewer nights.",
      ],
    });
    // Only the weekdays asked count (38 Fridays and Saturdays), and not nights before yesterday.
    expect(changeLimitProblem("prices_change@1", { ...winter, weekdays: [4, 5] }, NOW)).toBeNull();
    expect(
      changeLimitProblem(
        "prices_change@1",
        { ...ask, from: "2026-10-01", through: "2026-12-30" },
        NOW,
      ),
    ).toBeNull();
    expect(
      changeLimitProblem(
        "prices_change@1",
        { ...ask, change: { kind: "percent", basisPoints: 2000 }, minStayNights: 45 },
        NOW,
      ),
    ).toEqual({
      message: expect.stringContaining("vayada can't make this change."),
      limits: [
        "AI can move a price by 15% at most. Make bigger changes in Rooms & Rates.",
        "AI can set a minimum stay of 30 nights at most. Set longer ones in Rooms & Rates.",
      ],
    });
  });
});
