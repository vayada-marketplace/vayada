import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHANNEX_OWNED_HOTELS_SQL,
  channexOwnedIds,
  createChannexOwnedHotels,
} from "./channexOwnedHotels.js";

const listed = "29f39aae-0000-4000-8000-000000000001";
const claimed = "7d3f6dcc-0000-4000-8000-000000000002";

describe("Channex owned hotels (VAY-2654)", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it("owns exactly the list in list mode, with no database", async () => {
    const owned = createChannexOwnedHotels({ mode: "list", list: [listed], excludedIds: [] });
    expect(owned.ids()).toEqual([listed]);
    await owned.refresh();
    expect(owned.ids()).toEqual([listed]);
    expect(channexOwnedIds(owned.ids)).toEqual([listed]);
    expect(channexOwnedIds([claimed])).toEqual([claimed]);
    expect(channexOwnedIds(undefined)).toBeUndefined();
  });

  it("adds the database's self-serve and handover claims in claims mode, keeping the last set on a failure", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: claimed }, { id: listed }] });
    const failed = vi.fn();
    const changed = vi.fn();
    const owned = createChannexOwnedHotels({
      mode: "claims",
      list: [listed],
      excludedIds: ["reserved"],
      pool: { query, end: vi.fn() } as never,
      refreshMs: 3_600_000,
      onRefreshFailed: failed,
      onChange: changed,
    });
    closers.push(owned.close);
    // Before the first read finishes, the list alone is owned.
    expect(owned.ids()).toEqual([listed]);
    await owned.refresh();
    expect(owned.ids()).toEqual([listed, claimed]);
    expect(changed).toHaveBeenCalledWith({ added: [claimed], removed: [] });
    expect(query).toHaveBeenCalledWith(CHANNEX_OWNED_HOTELS_SQL, [
      ["handover", "self_serve"],
      ["reserved"],
    ]);
    query.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "57P01" }));
    await owned.refresh();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(owned.ids()).toEqual([listed, claimed]);
    // A claim that ends leaves the set, and the change is reported.
    query.mockResolvedValueOnce({ rows: [] });
    await owned.refresh();
    expect(owned.ids()).toEqual([listed]);
    expect(changed).toHaveBeenLastCalledWith({ added: [], removed: [claimed] });
  });

  it("needs a database in claims mode", () => {
    expect(() => createChannexOwnedHotels({ mode: "claims", list: [], excludedIds: [] })).toThrow(
      "Channex claim ownership needs a database connection",
    );
  });
});
