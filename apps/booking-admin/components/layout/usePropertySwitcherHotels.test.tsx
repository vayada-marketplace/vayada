import React from "react";
import { act, create } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const listHotels = vi.fn();
vi.mock("@/services/settings", () => ({
  settingsService: { listHotels: () => listHotels(), listAllHotels: vi.fn() },
}));
vi.mock("@/services/auth", () => ({ authService: { isSuperAdmin: () => false } }));

import {
  propertySwitcherLabel,
  usePropertySwitcherHotels,
  type SwitcherLoad,
} from "./usePropertySwitcherHotels";

const t = (key: string) =>
  ({
    "layout.header.noProperties": "No properties",
    "layout.header.propertiesUnavailable": "Couldn't load properties",
  })[key] ?? key;

describe("the header's property switcher (VAY-2162)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    listHotels.mockReset();
  });

  it("says why there is no property: still loading, none, or the list didn't load", () => {
    const label = (name: string | undefined, load: SwitcherLoad) =>
      propertySwitcherLabel(name, load, t);
    expect(label("Hotel Alpenrose", "failed")).toBe("Hotel Alpenrose");
    expect(label(undefined, "loading")).toBe("");
    expect(label(undefined, "loaded")).toBe("No properties");
    expect(label(undefined, "failed")).toBe("Couldn't load properties");
  });

  it("reports a failed list, then loads it on retry and selects the saved property", async () => {
    const store = new Map<string, string>([["selectedHotelId", "hotel-2"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    listHotels.mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce([
      { id: "hotel-1", propertyId: "property-1", name: "Hotel One", location: "" },
      { id: "hotel-2", propertyId: "property-2", name: "Hotel Two", location: "" },
    ]);
    let state!: ReturnType<typeof usePropertySwitcherHotels>;
    function Probe() {
      state = usePropertySwitcherHotels();
      return null;
    }

    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(<Probe />);
    });
    expect(state.load).toBe("failed");
    expect(state.selectedHotel).toBeNull();

    await act(async () => {
      state.reload();
    });
    expect(state.load).toBe("loaded");
    expect(state.hotels).toHaveLength(2);
    expect(state.selectedHotel?.name).toBe("Hotel Two");
    expect(store.get("selectedSharedPropertyId")).toBe("property-2");
    expect(listHotels).toHaveBeenCalledTimes(2);
    view.unmount();
  });
});
