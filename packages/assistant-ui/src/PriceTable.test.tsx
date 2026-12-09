import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ChangeCardPriceTable } from "./assistantApi";
import { assistantMessagesFor } from "./assistantMessages";
import { PriceTable, PriceTableRooms } from "./PriceTable";
import { priceTableView } from "./priceTableView";

const m = assistantMessagesFor("en").change;
const table: ChangeCardPriceTable = {
  currency: "EUR",
  scale: 2,
  rooms: [
    {
      name: '<img src=x onerror="alert(1)">Garden Room',
      rates: ["Flexible", "[click](https://evil.example)"],
      rows: [
        {
          date: "2026-12-20",
          cells: [
            { fromMinor: "14000", toMinor: "16100" },
            { kept: "closed", priceMinor: "12600" },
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
  ],
};

describe("the card's table of every price (VAY-2526)", () => {
  it("starts folded, with a button that says how many prices it holds", () => {
    const markup = renderToStaticMarkup(<PriceTable table={table} m={m} locale="en" />);
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("See all 4 prices");
    expect(markup).not.toContain("<table");
  });

  it("shows room and rate names as text, names each table, and greys what stays", () => {
    const view = priceTableView(table, m, "en");
    const markup = renderToStaticMarkup(<PriceTableRooms id="t" view={view} m={m} />);
    expect(markup).toContain("&lt;img src=x onerror=");
    expect(markup).not.toMatch(/<img|<a\b|href=/);
    expect(markup).toContain('<span id="t-room-0"');
    expect(markup).toContain('aria-labelledby="t-room-0"');
    expect(markup).toContain("€140 → €161");
    expect(markup).toMatch(/text-gray-500">€126 · closed</);
    expect(markup).toMatch(/<td colSpan="2"[^>]*>Own price, kept · €220 \/ €198<\/td>/i);
  });

  it("opens the first room type only, each box saying its range, nights in a row as one (VAY-2641)", () => {
    const two: ChangeCardPriceTable = {
      ...table,
      rooms: [
        {
          name: "Garden Room",
          rates: ["Flexible"],
          rows: [
            { date: "2026-12-20", cells: [{ fromMinor: "14000", toMinor: "16100" }] },
            { date: "2026-12-21", cells: [{ fromMinor: "14000", toMinor: "16100" }] },
          ],
        },
        {
          name: "Pool Villa",
          rates: ["Flexible"],
          rows: [
            { date: "2026-12-20", cells: [{ fromMinor: "32000", toMinor: "36800" }] },
            { date: "2026-12-21", cells: [{ fromMinor: "34000", toMinor: "36800" }] },
          ],
        },
      ],
    };
    const view = priceTableView(two, m, "en");
    const markup = renderToStaticMarkup(<PriceTableRooms id="t" view={view} m={m} />);
    expect(markup.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(markup.match(/aria-expanded="false"/g)).toHaveLength(1);
    expect(markup).toContain("Flexible €140 → €161");
    // A range never breaks after its dash.
    expect(markup).toContain('Flexible <span class="whitespace-nowrap">€320–€340</span> → €368');
    // Only the open room type's prices.
    expect(markup.match(/<table/g)).toHaveLength(1);
    expect(markup).toContain(">Nights</th>");
    expect(markup).toMatch(/Sun 20 Dec – Mon 21 Dec<span[^>]*> \(2\)<\/span>/);
    // The closed room type's prices are not in the page, only its header's range.
    expect(markup).not.toContain(">€320 → €368</td>");
  });
});
