import { describe, expect, it } from "vitest";

import type { PriceNames, UndoPrices } from "./assistantApi";
import { assistantMessagesFor } from "./assistantMessages";
import { keptPricesView } from "./keptPricesView";

const GARDEN = "AAAAAAAA-0000-4000-8000-000000000001";
const names: PriceNames = {
  rooms: new Map([[GARDEN.toLowerCase(), "Garden Room"]]),
  rates: new Map([[`${GARDEN.toLowerCase()}|flex`, "Flexible"]]),
};
const prices: UndoPrices = {
  restored: 680,
  kept: 12,
  currency: "EUR",
  scale: 2,
  keptCells: [
    { roomTypeId: GARDEN, offerId: "flex", date: "2027-01-09", kind: "price", nowMinor: "16000" },
    { roomTypeId: GARDEN, offerId: "flex", date: "2027-01-15", kind: "min_stay", nowNights: 3 },
    { roomTypeId: GARDEN, offerId: "flex", date: "2027-01-16", kind: "min_stay", nowNights: 1 },
    // A rate and a room type that can't be named, and a price that is gone.
    { roomTypeId: GARDEN, offerId: "other", date: "2027-01-17", kind: "price", nowMinor: "9910" },
    { roomTypeId: "gone", offerId: "flex", date: "2027-01-18", kind: "price" },
  ],
};

describe("the prices an Undo left as someone set them (VAY-2641)", () => {
  it("lists room, rate, night and what each is now, and how many more there are", () => {
    const view = keptPricesView(prices, names, assistantMessagesFor("en").change, "en");
    expect(view.rows).toEqual([
      { room: "Garden Room", rate: "Flexible", night: "Sat 9 Jan", now: "€160" },
      { room: "Garden Room", rate: "Flexible", night: "Fri 15 Jan", now: "3 nights min." },
      { room: "Garden Room", rate: "Flexible", night: "Sat 16 Jan", now: "1 night min." },
      { room: "Garden Room", rate: "–", night: "Sun 17 Jan", now: "€99.10" },
      { room: "–", rate: "–", night: "Mon 18 Jan", now: "–" },
    ]);
    expect(view.more).toBe("… 7 more");
  });

  it("lists them without names when the names can't be read, and speaks German", () => {
    const view = keptPricesView(
      { ...prices, kept: 5 },
      null,
      assistantMessagesFor("de").change,
      "de",
    );
    expect(view.rows[0]).toMatchObject({ room: "–", rate: "–" });
    expect(view.rows[0]!.now).toMatch(/^160\s€$/);
    expect(view.rows[1]!.now).toBe("mind. 3 Nächte");
    expect(view.more).toBeNull();
  });
});
