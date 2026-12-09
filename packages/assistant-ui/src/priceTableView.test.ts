import { describe, expect, it } from "vitest";

import type { ChangeCardPriceTable } from "./assistantApi";
import { assistantMessagesFor } from "./assistantMessages";
import { nightText, priceTableView, priceText } from "./priceTableView";

// VAY-2526 design page §2: the Garden Room part of "See all 56 prices".
const table: ChangeCardPriceTable = {
  currency: "EUR",
  scale: 2,
  rooms: [
    {
      name: "Garden Room",
      rates: ["Flexible", "Non-refundable"],
      rows: [
        {
          date: "2026-12-20",
          cells: [
            { fromMinor: "14000", toMinor: "16100" },
            { fromMinor: "12600", toMinor: "14490" },
          ],
        },
        {
          date: "2026-12-31",
          cells: [
            { kept: "own_price", priceMinor: "22000" },
            { kept: "own_price", priceMinor: "19800" },
          ],
        },
      ],
    },
    {
      name: "Pool Villa",
      rates: ["Flexible", "Non-refundable"],
      rows: [
        {
          date: "2026-12-24",
          cells: [
            { kept: "closed", priceMinor: "26000" },
            { kept: "closed", priceMinor: "23400" },
          ],
        },
        {
          date: "2026-12-25",
          cells: [
            { fromMinor: "32000", toMinor: "36800" },
            { kept: "same_price", priceMinor: "28800" },
          ],
        },
        { date: "2026-12-26", cells: [{ fromMinor: "32000", toMinor: "36800" }, null] },
      ],
    },
  ],
};

describe("a bulk price change's table of every price (VAY-2526)", () => {
  it("writes every price with its old one, and a night that stays as one line with why", () => {
    const m = assistantMessagesFor("en").change;
    const view = priceTableView(table, m, "en");
    expect(view.count).toBe(9);
    expect(view.show).toBe("See all 9 prices");
    expect(view.rooms.map((room) => [room.name, room.changes])).toEqual([
      ["Garden Room", "2 of 4 change"],
      ["Pool Villa", "2 of 5 change"],
    ]);
    const [garden, villa] = view.rooms;
    expect(garden!.range).toBe("Flexible €140 → €161");
    expect(villa!.range).toBe("Flexible €320 → €368");
    expect(garden!.rows).toEqual([
      {
        date: "2026-12-20",
        through: "2026-12-20",
        night: "Sun 20 Dec",
        nights: 1,
        kept: null,
        cells: [
          { text: "€140 → €161", kept: false },
          { text: "€126 → €144.90", kept: false },
        ],
      },
      {
        date: "2026-12-31",
        through: "2026-12-31",
        night: "Thu 31 Dec",
        nights: 1,
        kept: "Own price, kept · €220 / €198",
        cells: [],
      },
    ]);
    expect(villa!.rows.map((row) => row.kept ?? row.cells.map((cell) => cell.text))).toEqual([
      "Closed · stays closed",
      ["€320 → €368", "€288 · unchanged"],
      ["€320 → €368", "–"],
    ]);
  });

  it("puts nights in a row with the same prices on one row, every price still counted (VAY-2641)", () => {
    const move = (from: string, to: string) => ({ fromMinor: from, toMinor: to });
    const weekday = [move("14000", "15100"), move("12600", "13590")];
    const weekend = [move("17000", "18400"), move("15300", "16560")];
    const own = [
      { kept: "own_price" as const, priceMinor: "19900" },
      { kept: "own_price" as const, priceMinor: "17910" },
    ];
    const quarter: ChangeCardPriceTable = {
      currency: "EUR",
      scale: 2,
      rooms: [
        {
          name: "Deluxe Double",
          rates: ["Flexible", "Non-refundable"],
          rows: [
            { date: "2027-01-01", cells: weekend },
            { date: "2027-01-02", cells: weekend },
            { date: "2027-01-03", cells: weekday },
            { date: "2027-01-04", cells: weekday },
            { date: "2027-01-05", cells: weekday },
            // Not the next night (a weekday change, Mondays only): a row of its own.
            { date: "2027-01-11", cells: weekday },
            { date: "2027-02-13", cells: own },
            { date: "2027-02-14", cells: own },
            // Across a month's end.
            { date: "2027-01-31", cells: weekend },
            { date: "2027-02-01", cells: weekend },
          ],
        },
      ],
    };
    const view = priceTableView(quarter, assistantMessagesFor("en").change, "en");
    expect(view.count).toBe(20);
    const room = view.rooms[0]!;
    expect(room.changes).toBe("16 of 20 change");
    expect(room.range).toBe("Flexible €140–€170 → €151–€184");
    expect(room.rows.map((row) => [row.night, row.nights, row.kept ?? row.cells[0]!.text])).toEqual(
      [
        ["Fri 1 Jan – Sat 2 Jan", 2, "€170 → €184"],
        ["Sun 3 Jan – Tue 5 Jan", 3, "€140 → €151"],
        ["Mon 11 Jan", 1, "€140 → €151"],
        ["Sat 13 Feb – Sun 14 Feb", 2, "Own price, kept · €199 / €179.10"],
        ["Sun 31 Jan – Mon 1 Feb", 2, "€170 → €184"],
      ],
    );
    expect(room.rows[1]).toMatchObject({ date: "2027-01-03", through: "2027-01-05" });
    // No changed price in the first rate: no range.
    const none = priceTableView(
      { ...quarter, rooms: [{ ...quarter.rooms[0]!, rows: [{ date: "2027-02-13", cells: own }] }] },
      assistantMessagesFor("en").change,
      "en",
    );
    expect(none.rooms[0]!.range).toBeNull();
  });

  it("speaks German on a German page", () => {
    const view = priceTableView(table, assistantMessagesFor("de").change, "de");
    expect(view.rooms[0]!.changes).toBe("2 von 4 ändern sich");
    expect(view.rooms[0]!.rows[1]!.kept).toMatch(/^Eigener Preis, bleibt · 220\s€ \/ 198\s€$/);
    expect(view.rooms[0]!.rows[0]!.cells[1]!.text).toMatch(/^126\s€ → 144,90\s€$/);
    expect(nightText("2026-12-20", "de")).toMatch(/^So\.?,? 20\. Dez\.?$/);
    expect(view.show).toBe("Alle 9 Preise ansehen");
    expect(view.rooms[1]!.rows[1]!.cells[1]!.text).toMatch(/^288\s€ · unverändert$/);
  });

  it("says why each price stays on a night where they stay for different reasons", () => {
    const mixed: ChangeCardPriceTable = {
      ...table,
      rooms: [
        {
          name: "Garden Room",
          rates: ["Flexible", "Non-refundable", "Flexible · breakfast"],
          rows: [
            {
              date: "2026-12-24",
              cells: [
                { kept: "closed", priceMinor: "26000" },
                { kept: "own_price", priceMinor: "19800" },
                { kept: "guest_pricing", priceMinor: "15000" },
              ],
            },
          ],
        },
      ],
    };
    const view = priceTableView(mixed, assistantMessagesFor("en").change, "en");
    expect(view.rooms[0]!.changes).toBe("0 of 3 change");
    expect(view.rooms[0]!.rows[0]).toMatchObject({
      kept: null,
      cells: [
        { text: "€260 · closed", kept: true },
        { text: "€198 · own price", kept: true },
        { text: "€150 · per guest", kept: true },
      ],
    });
  });

  it("keeps a rate's column when it has no price that night, so no price moves under it", () => {
    const gap: ChangeCardPriceTable = {
      ...table,
      rooms: [
        {
          name: "Garden Room",
          rates: ["Flexible", "Non-refundable", "Other rate"],
          rows: [
            {
              date: "2026-12-31",
              cells: [
                null,
                { kept: "own_price", priceMinor: "22000" },
                { kept: "own_price", priceMinor: "19800" },
              ],
            },
          ],
        },
      ],
    };
    const view = priceTableView(gap, assistantMessagesFor("en").change, "en");
    expect(view.rooms[0]!.rows[0]).toMatchObject({
      kept: null,
      cells: [
        { text: "–", kept: true },
        { text: "€220 · own price", kept: true },
        { text: "€198 · own price", kept: true },
      ],
    });
  });

  it("speaks of one price as one", () => {
    const one: ChangeCardPriceTable = {
      ...table,
      rooms: [
        {
          name: "Garden Room",
          rates: ["Flexible"],
          rows: [{ date: "2026-12-20", cells: [{ fromMinor: "14000", toMinor: "16100" }] }],
        },
      ],
    };
    const en = priceTableView(one, assistantMessagesFor("en").change, "en");
    expect([en.show, en.rooms[0]!.changes]).toEqual(["See the price", "1 of 1 changes"]);
    const de = priceTableView(one, assistantMessagesFor("de").change, "de");
    expect([de.show, de.rooms[0]!.changes]).toEqual(["Preis ansehen", "1 von 1 ändert sich"]);
  });

  it("writes a currency without cents, and a night whatever the device's time zone", () => {
    expect(priceText("150000", { currency: "IDR", scale: 0 }, "en")).toMatch(/150,000/);
    expect(priceText("16150", { currency: "USD", scale: 2 }, "en")).toBe("US$161.50");
    expect(nightText("2027-01-01", "en")).toBe("Fri 1 Jan");
  });
});
