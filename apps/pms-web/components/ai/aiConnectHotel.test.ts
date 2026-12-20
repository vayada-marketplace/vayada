import { describe, expect, it, vi } from "vitest";
import {
  aiConnectHotelRequest,
  ownListingConfirmationPath,
  createHotelForAi,
  isAiConnectHotelDraftComplete,
} from "./aiConnectHotel";

const draft = {
  propertyType: "villa",
  displayName: "  Romansa Villa ",
  countryCode: "id",
  city: " Ubud ",
  streetAddress: " Jl. Raya 1 ",
  email: " Owner@Example.com ",
  phoneCountry: "",
  phoneNumber: "0812 3456 7890",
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
      confirmOwnListing: vi.fn(async (propertyId: string) => {
        calls.push(`own-listing:${propertyId}`);
      }),
      storage: { setItem: (k: string, v: string) => void storage.set(k, v) },
    },
  };
}

describe("the connect page's new hotel (VAY-2723)", () => {
  it("builds the smallest private hotel with the country's time zone", () => {
    expect(aiConnectHotelRequest(draft)).toEqual({
      displayName: "Romansa Villa",
      propertyType: "villa",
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
      contacts: [
        { channelType: "email", value: "owner@example.com", purpose: "general", isPublic: true },
        { channelType: "phone", value: "+6281234567890", purpose: "general", isPublic: true },
      ],
    });
  });

  it("needs a name, a known country, a city, a street, an email and a valid phone", () => {
    expect(isAiConnectHotelDraftComplete(draft)).toBe(true);
    expect(isAiConnectHotelDraftComplete({ ...draft, displayName: " " })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, countryCode: "XX" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, city: "" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, streetAddress: "" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, propertyType: "" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, propertyType: "castle" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, email: "not-an-email" })).toBe(false);
    expect(isAiConnectHotelDraftComplete({ ...draft, phoneNumber: "12" })).toBe(false);
  });

  it("adds the hotel-operations track, creates the hotel, selects it and runs the first run", async () => {
    const d = deps();
    await expect(
      createHotelForAi(draft, { selectedTracks: [], trackRevision: 3 }, "k1", d.value),
    ).resolves.toEqual({ propertyId: "property-1", firstRunDone: true });
    expect(d.calls).toEqual([
      "tracks:ai-connect:tracks:k1",
      "create:ai-connect:create:k1",
      "own-listing:property-1",
      "first-run:property-1",
    ]);
    expect(d.value.setup.updateTracks).toHaveBeenCalledWith(
      { selectedTracks: ["hotel_operations"], expectedRevision: 3 },
      "ai-connect:tracks:k1",
    );
    expect(d.storage.get("selectedSharedPropertyId")).toBe("property-1");
  });

  it("skips the track when chosen, and says when the first run failed", async () => {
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
    ).resolves.toEqual({ propertyId: "property-1", firstRunDone: false });
    expect(d.value.setup.updateTracks).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // VAY-2723: who ticked "this is my own listing", and when, is saved before the first run.
  it("says so when the own-listing tick wasn't saved, and still runs the first run", async () => {
    const d = deps();
    d.value.confirmOwnListing.mockRejectedValue(new Error("500"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      createHotelForAi(
        draft,
        { selectedTracks: ["hotel_operations"], trackRevision: 1 },
        "k3",
        d.value,
      ),
    ).resolves.toEqual({ propertyId: "property-1", firstRunDone: false });
    expect(d.calls).toContain("first-run:property-1");
    warn.mockRestore();
    expect(ownListingConfirmationPath("property-1")).toBe(
      "/api/hotel-setup/properties/property-1/own-listing-confirmation",
    );
  });
});
