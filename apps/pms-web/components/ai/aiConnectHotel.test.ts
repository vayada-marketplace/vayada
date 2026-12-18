import { describe, expect, it, vi } from "vitest";
import {
  aiConnectHotelRequest,
  createHotelForAi,
  isAiConnectHotelDraftComplete,
} from "./aiConnectHotel";

const draft = {
  displayName: "  Romansa Villa ",
  countryCode: "id",
  city: " Ubud ",
  streetAddress: " Jl. Raya 1 ",
};

function deps() {
  const calls: string[] = [];
  const storage = new Map<string, string>();
  return {
    calls,
    storage,
    value: {
      setup: {
        updateTracks: vi.fn(async (_request: unknown, key: string) => {
          calls.push(`tracks:${key}`);
          return {} as never;
        }),
        createPropertyProfile: vi.fn(async (_request: unknown, key: string) => {
          calls.push(`create:${key}`);
          return { propertyId: "property-1" } as never;
        }),
      },
      runFirstRun: vi.fn(async (propertyId: string) => {
        calls.push(`first-run:${propertyId}`);
      }),
      storage: { setItem: (k: string, v: string) => void storage.set(k, v) },
    },
  };
}

describe("the connect page's new hotel (VAY-2723)", () => {
  it("builds the smallest private hotel with the country's time zone", () => {
    expect(aiConnectHotelRequest(draft)).toEqual({
      displayName: "Romansa Villa",
      propertyType: "hotel",
      location: {
        countryCode: "ID",
        city: "Ubud",
        streetAddress: "Jl. Raya 1",
        postalCode: "",
        timezone: "Asia/Jakarta",
        latitude: null,
        longitude: null,
        localityPublic: false,
        geoPublic: false,
        mapDisplayMode: "hidden",
      },
      contacts: [],
    });
  });

  it("needs a name, a known country, a city and a street", () => {
    expect(isAiConnectHotelDraftComplete(draft)).toBe(true);
    expect(isAiConnectHotelDraftComplete({ ...draft, displayName: " " })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, countryCode: "XX" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, city: "" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, streetAddress: "" })).toBe(false);
  });

  it("adds the hotel-operations track, creates the hotel, selects it and runs the first run", async () => {
    const d = deps();
    await expect(
      createHotelForAi(draft, { selectedTracks: [], trackRevision: 3 }, "k1", d.value),
    ).resolves.toBe("property-1");
    expect(d.calls).toEqual([
      "tracks:ai-connect:tracks:k1",
      "create:ai-connect:create:k1",
      "first-run:property-1",
    ]);
    expect(d.value.setup.updateTracks).toHaveBeenCalledWith(
      { selectedTracks: ["hotel_operations"], expectedRevision: 3 },
      "ai-connect:tracks:k1",
    );
    expect(d.storage.get("selectedSharedPropertyId")).toBe("property-1");
  });

  it("skips the track when chosen, and a failed first run doesn't stop the connection", async () => {
    const d = deps();
    d.value.runFirstRun.mockRejectedValue(new Error("409"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      createHotelForAi(
        draft,
        { selectedTracks: ["hotel_operations"], trackRevision: 1 },
        "k2",
        d.value,
      ),
    ).resolves.toBe("property-1");
    expect(d.value.setup.updateTracks).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
