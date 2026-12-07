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
    expect(garden!.rows).toEqual([
      {
        date: "2026-12-20",
        night: "Sun 20 Dec",
        kept: null,
        cells: [
          { text: "€140 → €161", kept: false },
          { text: "€126 → €144.90", kept: false },
        ],
      },
      {
        date: "2026-12-31",
        night: "Thu 31 Dec",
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
