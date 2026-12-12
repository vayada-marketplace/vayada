import { describe, expect, it, vi } from "vitest";

import { createPgPmsChannexManagementReadRepository } from "./pmsChannexManagementReadModel.js";

const modes = {
  connection: "observe_only",
  provisioning: "observe_only",
  ariSync: "observe_only",
  bookingSync: "observe_only",
  markups: "observe_only",
  messaging: "observe_only",
  iframe: "observe_only",
} as const;

describe("PMS Channex management read model", () => {
  it("returns a complete empty target snapshot for a disconnected property", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repository = createPgPmsChannexManagementReadRepository({
      connectionString: "postgres://target",
      pool: { query, end: vi.fn() } as never,
    });

    const snapshot = await repository.getSnapshot("00000000-0000-4000-8000-000000000001", modes);

    expect(snapshot).toMatchObject({
      contractVersion: "pms-channex-management.v1",
      connection: { status: "disconnected", externalPropertyId: null },
      mappings: { roomTypes: [], ratePlans: [] },
      channels: [],
      markups: [],
      capabilityModes: modes,
      activeOperation: null,
    });
    expect(snapshot.sync.ari.status).toBe("idle");
    expect(query).toHaveBeenCalledTimes(5);
    for (const callIndex of [1, 2, 3]) {
      expect(query.mock.calls[callIndex]?.[0]).toContain("connection.provider = 'channex'");
    }
  });

  it("suppresses inactive or disconnected markups", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            status: "disconnected",
            externalPropertyId: null,
            messagingAppInstalled: false,
            metadata: {},
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          { channel: "booking_com", markupPercent: 12, status: "active" },
          { channel: "airbnb", markupPercent: 15, status: "disabled" },
        ],
      })
      .mockResolvedValue({ rows: [] });
    const repository = createPgPmsChannexManagementReadRepository({
      connectionString: "postgres://target",
      pool: { query, end: vi.fn() } as never,
    });

    const snapshot = await repository.getSnapshot("00000000-0000-4000-8000-000000000001", modes);

    expect(snapshot.markups).toEqual([]);
  });

  it("leaves a database error's cause out of the operation and the sync status (VAY-2656)", async () => {
    const stored =
      "Channex offer creation refused (SQLSTATE 42501): permission denied for table bank_transfer_destinations";
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM pms.channel_sync_status"))
        return {
          rows: [
            {
              domain: "ari",
              state: { status: "failed", lastErrorCode: "invalid_state", lastErrorMessage: stored },
            },
            { domain: "booking", state: { status: "current", lastErrorMessage: null } },
            {
              domain: "mapping",
              state: { status: "failed", lastErrorMessage: "Channex answered 422." },
            },
          ],
        };
      if (sql.includes("FROM platform.jobs"))
        return {
          rows: [
            {
              operationId: "00000000-0000-4000-8000-000000000002",
              propertyId: "00000000-0000-4000-8000-000000000001",
              status: "pending",
              attemptsMade: 1,
              maxAttempts: 5,
              runAfter: "2026-08-14T00:00:00.000Z",
              acceptedAt: "2026-08-13T00:00:00.000Z",
              payload: { operationType: "sync_ari" },
              metadata: {
                lastErrorCode: "provider_unavailable",
                lastErrorMessage: "Channex offer creation unavailable (SQLSTATE 40001).",
              },
            },
          ],
        };
      return { rows: [] };
    });
    const repository = createPgPmsChannexManagementReadRepository({
      connectionString: "postgres://target",
      pool: { query, end: vi.fn() } as never,
    });

    const snapshot = await repository.getSnapshot("00000000-0000-4000-8000-000000000001", modes);

    expect(snapshot.sync.ari).toMatchObject({
      lastErrorCode: "invalid_state",
      lastErrorMessage: "Channex offer creation refused.",
    });
    expect(snapshot.sync.booking.lastErrorMessage).toBeNull();
    expect(snapshot.sync.mapping.lastErrorMessage).toBe("Channex answered 422.");
    expect(snapshot.activeOperation?.lastError).toEqual({
      code: "provider_unavailable",
      message: "Channex offer creation unavailable.",
    });
    expect(JSON.stringify(snapshot)).not.toMatch(/SQLSTATE|bank_transfer/);
  });

  it.each([
    ["pending", 0, "queued", null],
    ["pending", 1, "retry_scheduled", "2026-08-14T00:00:00.000Z"],
    ["running", 1, "running", null],
    ["succeeded", 1, "succeeded", null],
    ["failed", 1, "failed", null],
    ["canceled", 1, "failed", null],
    ["dead_lettered", 1, "dead_lettered", null],
  ] as const)(
    "maps platform job status %s into the public contract",
    async (status, attemptsMade, expected, retryAfter) => {
      const query = vi.fn().mockResolvedValue({
        rows: [
          {
            operationId: "00000000-0000-4000-8000-000000000002",
            propertyId: "00000000-0000-4000-8000-000000000001",
            status,
            attemptsMade,
            maxAttempts: 5,
            runAfter: "2026-08-14T00:00:00.000Z",
            acceptedAt: "2026-08-13T00:00:00.000Z",
            payload: {
              operationType: "sync_ari",
              commandId: "command-1",
              idempotencyKey: "key-1",
            },
            metadata: {},
          },
        ],
      });
      const repository = createPgPmsChannexManagementReadRepository({
        connectionString: "postgres://target",
        pool: { query, end: vi.fn() } as never,
      });

      const operation = await repository.getOperation(
        "00000000-0000-4000-8000-000000000001",
        "00000000-0000-4000-8000-000000000002",
      );

      expect(operation).toMatchObject({ status: expected, retryAfter });
    },
  );
});
