import { describe, expect, it, vi } from "vitest";
import type { AdaptiveHotelSetupStatus } from "@vayada/product-onboarding";

import { resolvePmsSetupGuard, returnsToAiConnect } from "./sharedSetupGuard";

// VAY-2723: only the exact connect path, with any query, skips the setup guard.
describe("returnsToAiConnect", () => {
  it("is the connect page only", () => {
    expect(returnsToAiConnect("/ai/connect")).toBe(true);
    expect(returnsToAiConnect("/ai/connect?external_auth_id=ext_1")).toBe(true);
    for (const other of [
      "/ai/connected",
      "/ai/connect/x",
      "/dashboard",
      "/ai",
      "https://evil.example/ai/connect",
      "//evil.example/ai/connect",
    ]) {
      expect(returnsToAiConnect(other)).toBe(false);
    }
  });
});

describe("resolvePmsSetupGuard", () => {
  // VAY-2628: several properties, none chosen; the session's first is a deleted property.
  const severalProperties = (availableIds: string[]): AdaptiveHotelSetupStatus => {
    const base = status({ product: "pms", propertyId: "property-x", decision: "enter" });
    return {
      ...base,
      propertySelection: {
        state: "multiple_properties",
        selectedPropertyId: null,
        availableProperties: availableIds.map((propertyId) => ({
          propertyId,
          publicId: propertyId,
          displayName: propertyId,
          locationSummary: null,
        })),
      },
      entryDecision: null,
      setupPlan: null,
    };
  };

  it("opens the first property the setup status lists, never asking for a deleted one (VAY-2628)", async () => {
    const asked: (string | null | undefined)[] = [];
    const api = {
      getStatus: vi.fn(async (input: { propertyId?: string | null }) => {
        asked.push(input.propertyId);
        return input.propertyId
          ? status({
              product: "pms",
              propertyId: input.propertyId,
              decision: "enter",
              destinationRouteKey: "pms.workspace",
            })
          : severalProperties(["property-live", "property-other"]);
      }),
    };
    const storage = memoryStorage({ pmsSessionFirstPropertyId: "property-deleted" });

    await expect(resolvePmsSetupGuard("/dashboard", api, storage)).resolves.toMatchObject({
      action: "enter_product",
      propertyId: "property-live",
    });
    expect(asked).toEqual([null, "property-live"]);
    expect(storage.getItem("selectedHotelId")).toBe("property-live");
    expect(storage.getItem("selectedSharedPropertyId")).toBe("property-live");
    expect(storage.getItem("pmsSessionFirstPropertyId")).toBeNull();
  });

  it("falls back to the session's first property when the setup status lists none (VAY-2628)", async () => {
    const asked: (string | null | undefined)[] = [];
    const api = {
      getStatus: vi.fn(async (input: { propertyId?: string | null }) => {
        asked.push(input.propertyId);
        return input.propertyId
          ? status({
              product: "pms",
              propertyId: input.propertyId,
              decision: "enter",
              destinationRouteKey: "pms.workspace",
            })
          : severalProperties([]);
      }),
    };
    const storage = memoryStorage({ pmsSessionFirstPropertyId: "property-first" });

    await expect(resolvePmsSetupGuard("/dashboard", api, storage)).resolves.toMatchObject({
      action: "enter_product",
      propertyId: "property-first",
    });
    expect(asked).toEqual([null, "property-first"]);
  });

  it("routes setup_required decisions to the local /setup alias by default", async () => {
    const api = {
      getStatus: vi.fn(async () =>
        status({
          product: "pms",
          propertyId: "property-1",
          decision: "setup_required",
          reasonCode: "product_access_pending",
        }),
      ),
    };
    const storage = memoryStorage({ selectedSharedPropertyId: "property-1" });

    await expect(
      resolvePmsSetupGuard("/dashboard?view=rooms", api, storage),
    ).resolves.toMatchObject({
      action: "redirect_to_setup",
      redirectPath:
        "/setup?entryProduct=pms&returnProduct=pms&returnTo=%2Fdashboard%3Fview%3Drooms&propertyId=property-1",
    });
  });

  it("routes setup_required decisions to an explicit setup host", async () => {
    const api = {
      getStatus: vi.fn(async () =>
        status({
          product: "pms",
          propertyId: "property-1",
          decision: "setup_required",
          reasonCode: "product_access_pending",
        }),
      ),
    };
    const storage = memoryStorage({ selectedSharedPropertyId: "property-1" });

    await expect(
      resolvePmsSetupGuard(
        "/dashboard?view=rooms",
        api,
        storage,
        "https://marketplace.localhost:1355",
      ),
    ).resolves.toEqual({
      action: "redirect_to_setup",
      propertyId: "property-1",
      redirectPath:
        "https://marketplace.localhost:1355/setup?entryProduct=pms&returnProduct=pms&returnTo=%2Fdashboard%3Fview%3Drooms&propertyId=property-1",
      entryDecision: "setup_required",
      reasonCode: "product_access_pending",
    });
    expect(api.getStatus).toHaveBeenCalledWith({
      entryProduct: "pms",
      propertyId: "property-1",
    });
  });

  it("enters PMS solely from the server entry decision, regardless of setup tasks", async () => {
    const api = {
      getStatus: vi.fn(async () =>
        status({
          product: "pms",
          propertyId: "property-2",
          decision: "enter",
          destinationRouteKey: "pms.workspace",
          withIncompleteTask: true,
        }),
      ),
    };
    const storage = memoryStorage();

    await expect(resolvePmsSetupGuard("/dashboard", api, storage)).resolves.toEqual({
      action: "enter_product",
      propertyId: "property-2",
      destinationRouteKey: "pms.workspace",
      redirectPath: null,
    });
    expect(storage.getItem("selectedSharedPropertyId")).toBe("property-2");
  });

  it("does not enter PMS when the server marks it unavailable", async () => {
    const api = {
      getStatus: vi.fn(async () =>
        status({
          product: "pms",
          propertyId: "property-1",
          decision: "unavailable",
          reasonCode: "track_unavailable",
        }),
      ),
    };

    await expect(resolvePmsSetupGuard("/dashboard", api, memoryStorage())).resolves.toMatchObject({
      action: "redirect_to_setup",
      entryDecision: "unavailable",
      reasonCode: "track_unavailable",
    });
  });

  it("validates an explicit setup-exit property instead of a stale stored selection", async () => {
    const api = {
      getStatus: vi.fn(async () =>
        status({
          product: "pms",
          propertyId: "property-exit",
          decision: "enter",
          destinationRouteKey: "pms.workspace",
          withIncompleteTask: true,
        }),
      ),
    };
    const storage = memoryStorage({
      selectedHotelId: "property-legacy-stale",
      selectedSharedPropertyId: "property-stale",
    });

    await expect(
      resolvePmsSetupGuard("/dashboard", api, storage, undefined, {
        propertyId: " property-exit ",
      }),
    ).resolves.toMatchObject({ action: "enter_product", propertyId: "property-exit" });
    expect(api.getStatus).toHaveBeenCalledWith({
      entryProduct: "pms",
      propertyId: "property-exit",
    });
    expect(storage.getItem("selectedHotelId")).toBe("property-exit");
    expect(storage.getItem("selectedSharedPropertyId")).toBe("property-exit");
  });

  it("forgets a deleted stored property in both keys before asking again", async () => {
    const missingPropertyError = Object.assign(new Error("Missing property resource link"), {
      status: 403,
      data: { code: "missing_property_resource_link" },
    });
    const storage = memoryStorage({
      selectedHotelId: "property-deleted",
      selectedSharedPropertyId: "property-deleted",
    });
    const storedOnRetry: Array<string | null> = [];
    const api = {
      getStatus: vi.fn(async (input: { propertyId?: string | null }) => {
        if (input.propertyId) throw missingPropertyError;
        storedOnRetry.push(
          storage.getItem("selectedHotelId"),
          storage.getItem("selectedSharedPropertyId"),
        );
        return status({
          product: "pms",
          propertyId: "property-remaining",
          decision: "enter",
          destinationRouteKey: "pms.workspace",
        });
      }),
    };

    await expect(resolvePmsSetupGuard("/dashboard", api, storage)).resolves.toMatchObject({
      action: "enter_product",
      propertyId: "property-remaining",
    });
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(storedOnRetry).toEqual([null, null]);
    expect(storage.getItem("selectedHotelId")).toBe("property-remaining");
  });

  it("forgets a remembered property it can't open and shows a login with several properties the picker (VAY-2585)", async () => {
    const storage = memoryStorage({
      selectedHotelId: "property-removed",
      selectedSharedPropertyId: "property-removed",
    });
    const api = {
      getStatus: vi.fn(async (input: { propertyId?: string | null }) => {
        if (input.propertyId) {
          throw Object.assign(new Error("Missing property resource link"), {
            status: 403,
            data: { code: "missing_property_resource_link" },
          });
        }
        return withoutChosenProperty(["property-1", "property-2", "property-3"]);
      }),
    };

    await expect(resolvePmsSetupGuard("/dashboard", api, storage)).resolves.toMatchObject({
      action: "redirect_to_setup",
      redirectPath: "/choose-property",
    });
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(storage.getItem("selectedHotelId")).toBeNull();
    expect(storage.getItem("selectedSharedPropertyId")).toBeNull();
  });

  it("still sends a login with no property to setup", async () => {
    const api = { getStatus: vi.fn(async () => withoutChosenProperty([])) };

    await expect(resolvePmsSetupGuard("/dashboard", api, memoryStorage())).resolves.toMatchObject({
      action: "redirect_to_setup",
      redirectPath: "/setup?entryProduct=pms&returnProduct=pms&returnTo=%2Fdashboard",
    });
  });

  it("does not replace an invalid explicit setup-exit property with another property", async () => {
    const missingPropertyError = Object.assign(new Error("Missing property resource link"), {
      status: 403,
      data: { code: "missing_property_resource_link" },
    });
    const api = { getStatus: vi.fn(async () => Promise.reject(missingPropertyError)) };
    const storage = memoryStorage({ selectedSharedPropertyId: "property-stale" });

    await expect(
      resolvePmsSetupGuard("/dashboard", api, storage, undefined, {
        propertyId: "property-exit",
      }),
    ).rejects.toBe(missingPropertyError);
    expect(api.getStatus).toHaveBeenCalledTimes(1);
    expect(storage.getItem("selectedSharedPropertyId")).toBeNull();
  });

  it("rejects a successful status response for a different explicit setup-exit property", async () => {
    const api = {
      getStatus: vi.fn(async () =>
        status({
          product: "pms",
          propertyId: "property-substituted",
          decision: "enter",
          destinationRouteKey: "pms.workspace",
        }),
      ),
    };
    const storage = memoryStorage({ selectedSharedPropertyId: "property-stale" });

    await expect(
      resolvePmsSetupGuard("/dashboard", api, storage, undefined, {
        propertyId: "property-exit",
      }),
    ).rejects.toThrow("Setup status returned a different property than requested");
    expect(api.getStatus).toHaveBeenCalledTimes(1);
    expect(storage.getItem("selectedSharedPropertyId")).toBeNull();
  });
});

function status(input: {
  product: "pms";
  propertyId: string;
  decision: "enter" | "setup_required" | "unavailable";
  destinationRouteKey?: string;
  reasonCode?: string;
  withIncompleteTask?: boolean;
}): AdaptiveHotelSetupStatus {
  return {
    contractVersion: "adaptive-hotel-setup.v1",
    organization: {
      organizationId: "org-1",
      displayName: "Alpenrose Hotel Group",
      websiteUrl: null,
      selectedTracks: ["hotel_operations"],
      trackRevision: 2,
      canManageTracks: true,
      tracks: [
        {
          track: "hotel_operations",
          provisioning: "active",
          components: [
            { product: "pms", access: input.decision === "unavailable" ? "unavailable" : "active" },
            { product: "booking", access: "active" },
          ],
          allowedActions: ["manage_service"],
        },
      ],
    },
    propertySelection: {
      state: "single_property",
      selectedPropertyId: input.propertyId,
      availableProperties: [
        {
          propertyId: input.propertyId,
          publicId: input.propertyId,
          displayName: "Alpenrose",
          locationSummary: "Munich, DE",
        },
      ],
    },
    entryDecision: {
      requestedProduct: input.product,
      propertyId: input.propertyId,
      decision: input.decision,
      destinationRouteKey: input.destinationRouteKey ?? null,
      reasonCode: input.reasonCode ?? null,
    },
    setupPlan: {
      propertyId: input.propertyId,
      tasks: input.withIncompleteTask
        ? [
            {
              taskId: "shared_identity",
              propertyId: input.propertyId,
              track: "shared",
              requirementOwnerDomain: "hotel_catalog",
              destinationRouteKey: "hotel_catalog.shared_identity",
              callerCapability: "allowed",
              ownerProgress: "in_progress",
              readiness: "actionable",
              actionableBy: "operator",
              reasonCodes: ["missing_phone_contact"],
              sourceRevision: "identity-1",
              freshness: "fresh",
              evaluatedAt: "2026-07-26T10:00:00.000Z",
            },
          ]
        : [],
    },
    updatedAt: "2026-07-26T10:00:00.000Z",
  };
}

/** The API's answer without a chosen property: setup, whether the login has none or several. */
function withoutChosenProperty(propertyIds: string[]): AdaptiveHotelSetupStatus {
  const base = status({ product: "pms", propertyId: "unused", decision: "setup_required" });
  return {
    ...base,
    propertySelection: {
      state: propertyIds.length === 0 ? "no_property" : "multiple_properties",
      selectedPropertyId: null,
      availableProperties: propertyIds.map((propertyId) => ({
        propertyId,
        publicId: propertyId,
        displayName: propertyId,
        locationSummary: null,
      })),
    },
    entryDecision: {
      requestedProduct: "pms",
      propertyId: null,
      decision: "setup_required",
      destinationRouteKey: "hotel_setup",
      reasonCode: "property_selection_required",
    },
    setupPlan: null,
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
