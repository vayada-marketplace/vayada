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
});
