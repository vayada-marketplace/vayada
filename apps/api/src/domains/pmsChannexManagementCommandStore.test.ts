import type { RequestContext } from "@vayada/backend-auth";
import { describe, expect, it } from "vitest";

import { CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL } from "./channexPriceSyncInFlight.js";
import { createPgPmsChannexManagementCommandPort } from "./pmsChannexManagementCommandStore.js";

const propertyId = "123e4567-e89b-42d3-a456-426614174000";
const acceptedAt = new Date("2026-08-13T10:00:00.000Z");

describe("PMS Channex management command store", () => {
  it("atomically reserves idempotency, queues work, and audits the actor", async () => {
    const db = new FakeDb("new");
    const port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
      now: () => acceptedAt,
    });

    const result = await port.enqueue(context(), propertyId, command("enable"));

    expect(result).toMatchObject({ ok: true, replayed: false, operation: { status: "queued" } });
    expect(db.sql()).toContain("INSERT INTO platform.idempotency_keys");
    expect(db.sql()).toContain("INSERT INTO platform.jobs");
    expect(db.sql()).toContain("INSERT INTO platform.product_audit_events");
    // Published pre-alert fingerprint: retries across a deployment must keep replaying.
    expect(
      db.calls.find(({ text }) => text.includes("INSERT INTO platform.idempotency_keys"))
        ?.values?.[2],
    ).toBe("c9c145dffba3fa85cf894b8c881e1cfb478246ce16efb2336ffe3780392b9760");
    expect(db.calls.at(-1)?.text).toBe("COMMIT");
    expect(db.sql()).not.toMatch(/external_webhook_events|legacy/i);
  });

  it("returns the existing operation for the same request and rejects key reuse", async () => {
    let db = new FakeDb("replay");
    let port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
      now: () => acceptedAt,
    });
    expect(await port.enqueue(context(), propertyId, command("enable"))).toMatchObject({
      ok: true,
      replayed: true,
      operation: { operationId: "323e4567-e89b-42d3-a456-426614174000" },
    });
    expect(db.sql().match(/INSERT INTO platform\.jobs/g)).toBeNull();

    db = new FakeDb("conflict");
    port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
    });
    expect(await port.enqueue(context(), propertyId, command("enable"))).toEqual({
      ok: false,
      code: "idempotency_conflict",
      message: "The idempotency key was already used for another command.",
    });
    expect(db.calls.at(-1)?.text).toBe("ROLLBACK");
  });

  it("refuses to queue enable for a hotel that already has a binding claim", async () => {
    const db = new FakeDb("bound");
    const port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
    });

    expect(await port.enqueue(context(), propertyId, command("enable"))).toEqual({
      ok: false,
      code: "channex_binding_exists",
      message:
        "This hotel's retained Channex binding needs audited repair before it can be enabled.",
    });
    expect(db.sql()).not.toContain("INSERT INTO platform.jobs");
    expect(db.calls.at(-1)?.text).toBe("ROLLBACK");
  });

  it("refuses to queue enable for an imported hotel without a historical binding", async () => {
    const db = new FakeDb("imported");
    const port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
    });

    expect(await port.enqueue(context(), propertyId, command("enable"))).toEqual({
      ok: false,
      code: "channex_historical_binding_required",
      message:
        "Channex can't be enabled for this imported hotel until its previous Channex setup has been reviewed.",
    });
    // The guard checks the binding itself, independent of the claim check order.
    expect(db.sql()).toMatch(
      /source_system <> 'platform'\s+AND NOT EXISTS \(SELECT 1 FROM pms\.channel_binding_claims/,
    );
    expect(db.sql()).not.toContain("INSERT INTO platform.jobs");
    expect(db.calls.at(-1)?.text).toBe("ROLLBACK");
  });

  it("leaves an imported hotel with a binding claim to the binding rule", async () => {
    const db = new FakeDb("importedBound");
    const port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
    });

    expect(await port.enqueue(context(), propertyId, command("enable"))).toMatchObject({
      ok: false,
      code: "channex_binding_exists",
    });
    expect(db.sql()).not.toContain("FROM hotel_catalog.property_source_links");
  });

  it("checks source links only for a new enable reservation", async () => {
    const native = new FakeDb("new");
    await createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: native.pool(),
    }).enqueue(context(), propertyId, command("enable"));
    expect(native.sql()).toContain("FROM hotel_catalog.property_source_links");

    const replay = new FakeDb("importedReplay");
    expect(
      await createPgPmsChannexManagementCommandPort({
        connectionString: "postgresql://target",
        pool: replay.pool(),
      }).enqueue(context(), propertyId, command("enable")),
    ).toMatchObject({ ok: true, replayed: true });
    expect(replay.sql()).not.toContain("FROM hotel_catalog.property_source_links");
  });

  it("joins a price sync that is already queued or running instead of queueing another (VAY-2625)", async () => {
    const db = new FakeDb("join");
    const port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
      now: () => acceptedAt,
    });

    expect(await port.enqueue(context(), propertyId, command("sync_ari"))).toMatchObject({
      ok: true,
      replayed: false,
      joined: true,
      operation: { operationId: runningId, operationType: "sync_ari", status: "running" },
    });
    expect(db.sql()).not.toContain("INSERT INTO platform.jobs");
    // Only a full price sync the worker will still run is joined (channexPriceSyncInFlight.ts).
    const lookup = db.calls.find(({ text }) => text.includes("status IN ('pending', 'running')"));
    expect(lookup?.text).toContain(CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL);
    expect(lookup?.values).toEqual([propertyId]);
    const key = db.calls.find(({ text }) => text.includes("'joined', true"));
    expect(key?.values).toEqual(["idem-1", runningId]);
    const audit = db.calls.find(({ text }) =>
      text.includes("INSERT INTO platform.product_audit_events"),
    );
    expect(audit?.values?.slice(0, 2)).toEqual([
      "channex.management.joined:idem-1",
      "pms.channex.sync_ari.joined",
    ]);
    expect(audit?.values?.[5]).toBe(runningId);
    expect(db.calls.at(-1)?.text).toBe("COMMIT");
  });

  it("queues a price sync when none is running, and never joins a restriction-only or recovery sync", async () => {
    const idle = new FakeDb("connected");
    expect(
      await createPgPmsChannexManagementCommandPort({
        connectionString: "postgresql://target",
        pool: idle.pool(),
      }).enqueue(context(), propertyId, command("sync_ari")),
    ).toMatchObject({ ok: true, replayed: false, operation: { operationId: jobId } });
    expect(idle.sql()).toContain("INSERT INTO platform.jobs");
    expect(
      idle.calls.find(({ text }) => text.includes("INSERT INTO platform.product_audit_events"))
        ?.values?.[1],
    ).toBe("pms.channex.sync_ari.accepted");

    for (const extra of [{ restrictionsOnly: true }, { recoveryAlertId: "alert-1" }]) {
      const busy = new FakeDb("join");
      const result = await createPgPmsChannexManagementCommandPort({
        connectionString: "postgresql://target",
        pool: busy.pool(),
      }).enqueue(context(), propertyId, { ...command("sync_ari"), ...extra });
      expect(result).toMatchObject({ ok: true, operation: { operationId: jobId } });
      expect(result).not.toHaveProperty("joined");
      expect(busy.sql()).not.toContain("status IN ('pending', 'running')");
      expect(busy.sql()).toContain("INSERT INTO platform.jobs");
    }
  });

  it("replays a joined Sync now as the sync it joined (VAY-2625)", async () => {
    const db = new FakeDb("joinedReplay");
    expect(
      await createPgPmsChannexManagementCommandPort({
        connectionString: "postgresql://target",
        pool: db.pool(),
      }).enqueue(context(), propertyId, command("sync_ari")),
    ).toMatchObject({
      ok: true,
      replayed: true,
      joined: true,
      operation: { operationId: runningId },
    });
    const lookup = db.calls.find(
      ({ text }) => text.includes("FROM platform.jobs") && text.includes("id = $2::uuid"),
    );
    expect(lookup?.values).toEqual(["pms.channex.management", runningId, propertyId]);
    expect(db.sql()).not.toContain("INSERT INTO platform.jobs");
  });

  it("requires a target connection before dependent operations", async () => {
    const db = new FakeDb("disconnected");
    const port = createPgPmsChannexManagementCommandPort({
      connectionString: "postgresql://target",
      pool: db.pool(),
    });

    expect(await port.enqueue(context(), propertyId, command("sync_ari"))).toMatchObject({
      ok: false,
      code: "connection_required",
    });
    expect(db.sql()).not.toContain("INSERT INTO platform.jobs");
    expect(db.calls.at(-1)?.text).toBe("ROLLBACK");
  });
});

type Mode =
  | "new"
  | "connected"
  | "join"
  | "joinedReplay"
  | "replay"
  | "conflict"
  | "disconnected"
  | "bound"
  | "imported"
  | "importedBound"
  | "importedReplay";

class FakeDb {
  calls: Array<{ text: string; values?: readonly unknown[] }> = [];
  private fingerprint = "";

  constructor(private readonly mode: Mode) {}

  pool() {
    return {
      connect: async () => ({ query: this.query.bind(this), release() {} }),
      end: async () => undefined,
    };
  }

  sql() {
    return this.calls.map(({ text }) => text).join("\n");
  }

  async query<T>(text: string, values?: unknown[]) {
    this.calls.push({ text, values });
    if (text.includes("FROM pms.channel_connections"))
      return rows<T>(
        ["connected", "join", "joinedReplay"].includes(this.mode) ? [{ "?column?": 1 }] : [],
      );
    if (text.includes("FROM hotel_catalog.property_source_links"))
      return rows<T>(this.mode === "imported" ? [{ "?column?": 1 }] : []);
    // A replayed enable already created its active claim; replay must still win.
    if (text.includes("FROM pms.channel_binding_claims"))
      return rows<T>(
        this.mode === "bound" || this.mode === "importedBound"
          ? [{ active: false }]
          : this.mode === "replay" || this.mode === "importedReplay"
            ? [{ active: true }]
            : [],
      );
    if (text.includes("INSERT INTO platform.idempotency_keys")) {
      this.fingerprint = String(values?.[2]);
      return rows<T>(
        ["new", "bound", "imported", "importedBound", "connected", "join"].includes(this.mode)
          ? [{ id: "idem-1" }]
          : [],
      );
    }
    if (text.includes("SELECT request_fingerprint_hash")) {
      return rows<T>([
        {
          requestFingerprintHash: this.mode === "conflict" ? "different" : this.fingerprint,
          joinedJobId: this.mode === "joinedReplay" ? runningId : null,
        },
      ]);
    }
    if (text.includes("status IN ('pending', 'running')"))
      return rows<T>(this.mode === "join" ? [runningSync()] : []);
    if (text.includes("INSERT INTO platform.jobs") || text.includes("FROM platform.jobs")) {
      return rows<T>([this.mode === "joinedReplay" ? runningSync() : job()]);
    }
    return rows<T>([]);
  }
}

function rows<T>(values: unknown[]) {
  return { rows: values as T[], rowCount: values.length };
}

const jobId = "323e4567-e89b-42d3-a456-426614174000";
const runningId = "523e4567-e89b-42d3-a456-426614174000";

function runningSync() {
  return {
    ...job(),
    operationId: runningId,
    status: "running",
    attemptsMade: 1,
    payload: { commandId: "scheduled", idempotencyKey: "scheduled:1", operationType: "sync_ari" },
  };
}

function job() {
  return {
    operationId: jobId,
    propertyId,
    status: "pending",
    attemptsMade: 0,
    maxAttempts: 5,
    runAfter: acceptedAt.toISOString(),
    acceptedAt: acceptedAt.toISOString(),
    payload: command("enable"),
    metadata: {},
  };
}

function command(operationType: "enable" | "sync_ari") {
  return { commandId: "command-1", idempotencyKey: "key-1", operationType };
}

function context(): RequestContext {
  return {
    actor: { internalUserId: "423e4567-e89b-42d3-a456-426614174000" },
    audit: { requestId: "request-1", source: "api", receivedAt: acceptedAt.toISOString() },
  } as RequestContext;
}
