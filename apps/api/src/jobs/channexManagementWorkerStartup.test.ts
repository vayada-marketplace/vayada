import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChannexManagementConfig } from "../config.js";
import { preflightChannexManagementWorker } from "./channexManagementWorkerStartup.js";
import { assertChannexManagementWorkerBoundary } from "./channexManagementWorkerBoundary.js";
import { CHANNEX_MANAGEMENT_WORKER_ROLE } from "./channexManagementWorkerPrivileges.js";

vi.mock("./channexManagementWorkerBoundary.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./channexManagementWorkerBoundary.js")>()),
  assertChannexManagementWorkerBoundary: vi.fn(),
}));

const config: ChannexManagementConfig = {
  apiBaseUrl: "https://staging.channex.io",
  workerDatabaseUrl: "postgresql://fixture@invalid/test",
  workerEnabled: true,
  bookingMutationOwner: "legacy",
  stagingRestrictionsPropertyId: "fixture",
  capabilityModes: {
    connection: "observe_only",
    provisioning: "observe_only",
    ariSync: "mutating",
    bookingSync: "observe_only",
    markups: "observe_only",
    messaging: "observe_only",
    reviews: "observe_only",
    iframe: "observe_only",
  },
};
// VAY-2055: production connection-only scope; reviews stay independently mutating.
const connectionOnly: ChannexManagementConfig = {
  apiBaseUrl: "https://app.channex.io",
  workerDatabaseUrl: "postgresql://fixture@invalid/test",
  workerEnabled: true,
  bookingMutationOwner: "legacy",
  capabilityModes: {
    connection: "mutating",
    provisioning: "observe_only",
    ariSync: "observe_only",
    bookingSync: "observe_only",
    markups: "observe_only",
    messaging: "observe_only",
    reviews: "mutating",
    iframe: "observe_only",
  },
};
afterEach(() => vi.restoreAllMocks());
describe("Channex worker startup", () => {
  it("opens no connection while paused", async () => {
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await preflightChannexManagementWorker({ ...config, workerEnabled: false }, true);
    expect(connect).not.toHaveBeenCalled();
  });
  it("opens no worker credential for observe-only or unrelated management modes", async () => {
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await preflightChannexManagementWorker(config, false);
    expect(connect).not.toHaveBeenCalled();
  });
  it.each([
    { stagingRestrictionsPropertyId: undefined },
    { apiBaseUrl: "https://app.channex.io" },
    { stagingMealsEnabled: true },
    { capabilityModes: { ...config.capabilityModes, bookingSync: "mutating" as const } },
  ])("rejects unsupported worker scope before connecting: %j", async (override) => {
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await expect(
      preflightChannexManagementWorker({ ...config, ...override }, true),
    ).rejects.toThrow("channex_worker_scope_unsupported");
    expect(connect).not.toHaveBeenCalled();
  });
  it.each([
    { workerDatabaseUrl: undefined },
    { apiBaseUrl: "https://example.invalid" },
    { stagingInventoryEnabled: true },
    { stagingNoShowEnabled: true },
    { capabilityModes: { ...connectionOnly.capabilityModes, ariSync: "mutating" as const } },
    { capabilityModes: { ...connectionOnly.capabilityModes, provisioning: "mutating" as const } },
    { capabilityModes: { ...connectionOnly.capabilityModes, bookingSync: "mutating" as const } },
    { capabilityModes: { ...connectionOnly.capabilityModes, markups: "mutating" as const } },
    { capabilityModes: { ...connectionOnly.capabilityModes, messaging: "mutating" as const } },
  ])("rejects a widened connection-only scope before connecting: %j", async (override) => {
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await expect(
      preflightChannexManagementWorker({ ...connectionOnly, ...override }, true),
    ).rejects.toThrow("channex_worker_scope_unsupported");
    expect(connect).not.toHaveBeenCalled();
  });
  // VAY-2108: claimed booking sync runs on the API login; only its connection part needs the worker.
  const claimed: ChannexManagementConfig = {
    ...connectionOnly,
    scope: "claimed",
    ownedPropertyIds: [],
    bookingMutationOwner: "target",
    capabilityModes: { ...connectionOnly.capabilityModes, bookingSync: "mutating" },
  };
  it("opens no worker credential for claimed booking sync without connection", async () => {
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await preflightChannexManagementWorker(
      { ...claimed, capabilityModes: { ...claimed.capabilityModes, connection: "observe_only" } },
      true,
    );
    expect(connect).not.toHaveBeenCalled();
  });
  // D7: ARI and provisioning together run on the claimed worker scope.
  const claimedAri: ChannexManagementConfig = {
    ...claimed,
    capabilityModes: {
      ...claimed.capabilityModes,
      ariSync: "mutating",
      provisioning: "mutating",
    },
  };
  it.each([
    [claimedAri, { claimedScope: true, connectionScope: true }],
    [
      { ...claimedAri, capabilityModes: { ...claimedAri.capabilityModes, connection: "observe_only" } },
      { claimedScope: true },
    ],
    [{ ...claimedAri, offerAriDeliveryEnabled: true }, { claimedScope: true, connectionScope: true, offerDelivery: true }],
    [{ ...claimedAri, availabilityBatchPropertyIds: ["listed"] }, { claimedScope: true, connectionScope: true, availabilityBatch: true }],
    [{ ...claimedAri, availabilityBatchPropertyIds: [], selfServeBatch: true }, { claimedScope: true, connectionScope: true, availabilityBatch: true }],
    [{ ...claimedAri, availabilityBatchPropertyIds: [], selfServeBatch: false }, { claimedScope: true, connectionScope: true }],
  ] as const)("asserts the claimed worker boundary for the claimed ARI scope (%#)", async (scope, expected) => {
    const connect = vi.spyOn(pg.Client.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(pg.Client.prototype, "query").mockResolvedValue({
      rows: [
        { current_user: CHANNEX_MANAGEMENT_WORKER_ROLE, session_user: CHANNEX_MANAGEMENT_WORKER_ROLE },
      ],
    } as never);
    vi.spyOn(pg.Client.prototype, "end").mockResolvedValue(undefined);
    const boundary = vi.mocked(assertChannexManagementWorkerBoundary).mockResolvedValue(undefined);
    await preflightChannexManagementWorker(scope, true);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith(expect.anything(), expected);
  });
  it.each([
    { capabilityModes: { ...claimed.capabilityModes, ariSync: "mutating" as const } },
    { capabilityModes: { ...claimed.capabilityModes, provisioning: "mutating" as const } },
    { capabilityModes: { ...claimed.capabilityModes, messaging: "mutating" as const } },
    { stagingRestrictionsPropertyId: "fixture" },
  ])("rejects a widened claimed scope before connecting: %j", async (override) => {
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    await expect(
      preflightChannexManagementWorker({ ...claimed, ...override }, true),
    ).rejects.toThrow("channex_worker_scope_unsupported");
    expect(connect).not.toHaveBeenCalled();
  });
  it.each([connectionOnly, claimed])(
    "connects with the worker credential for the connection scope (%#)",
    async (scope) => {
      const connect = vi
        .spyOn(pg.Client.prototype, "connect")
        .mockRejectedValue(new Error("fixture_connect"));
      await expect(preflightChannexManagementWorker(scope, true)).rejects.toThrow(
        "fixture_connect",
      );
      expect(connect).toHaveBeenCalledTimes(1);
    },
  );
  it("connects with the worker credential for the connection-only scope", async () => {
    const connect = vi
      .spyOn(pg.Client.prototype, "connect")
      .mockRejectedValue(new Error("fixture_connect"));
    await expect(preflightChannexManagementWorker(connectionOnly, true)).rejects.toThrow(
      "fixture_connect",
    );
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
