import type { RequestContext } from "@vayada/backend-auth";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPgPmsChannexManagementCommandPort } from "./pmsChannexManagementCommandStore.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");
const user = randomUUID(),
  native = randomUUID(),
  provisioned = randomUUID(),
  imported = randomUUID(),
  bound = randomUUID();

describe.skipIf(!url)("VAY-1362 Channex enable guard for imported hotels", () => {
  const db = new pg.Pool({ connectionString: url });
  const commands = createPgPmsChannexManagementCommandPort({
    connectionString: url ?? "postgresql://disabled",
  });
  const context = {
    actor: { internalUserId: user },
    audit: { requestId: "vay1362", correlationId: "vay1362" },
  } as RequestContext;
  const enable = (propertyId: string) =>
    commands.enqueue(context, propertyId, {
      commandId: randomUUID(),
      idempotencyKey: `vay1362:${propertyId}`,
      operationType: "enable",
    });
  const queued = async (propertyId: string) =>
    (
      await db.query(
        "SELECT count(*)::int AS count FROM platform.jobs WHERE property_id=$1::uuid AND job_type='channex.enable'",
        [propertyId],
      )
    ).rows[0].count;

  beforeAll(async () => {
    await db.query(
      "INSERT INTO identity.users(id,email,name) VALUES($1,$2,'Enable guard tester')",
      [user, `vay1362-${user}@example.test`],
    );
    for (const id of [native, provisioned, imported, bound])
      await db.query(
        "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$1::text,'Enable guard')",
        [id],
      );
    await db.query(
      `INSERT INTO hotel_catalog.property_source_links(property_id,source_system,source_table,source_id,relationship)
       VALUES($1::uuid,'platform','platform_admin_provisioning',$1::text,'canonical_input'),
         ($2::uuid,'pms','hotels',$2::text,'canonical_input'),
         ($2::uuid,'booking','booking_hotels',$2::text,'canonical_input'),
         ($3::uuid,'pms','hotels',$3::text,'canonical_input')`,
      [provisioned, imported, bound],
    );
    // The VAY-2017 historical binding: a migration claim and a disconnected
    // connection retaining the original Channex property.
    const external = randomUUID();
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'historical','migration')`,
      [bound, external],
    );
    await db.query(
      `INSERT INTO pms.channel_connections(property_id,provider,connection_status,connection_metadata)
       VALUES($1,'channex','disconnected',jsonb_build_object('legacyExternalPropertyId',$2::text))`,
      [bound, external],
    );
  });
  afterAll(async () => {
    // Keep the shared PMS-shard queue free of claimable enable jobs.
    await db.query(
      `UPDATE platform.jobs SET status='canceled',finished_at=now(),locked_at=NULL,locked_by=NULL
       WHERE property_id=ANY($1::uuid[]) AND status IN ('pending','running')`,
      [[native, provisioned, imported, bound]],
    );
    await commands.close?.();
    await db.end();
  });

  it("queues enable for native hotels exactly as before", async () => {
    for (const propertyId of [native, provisioned]) {
      expect(await enable(propertyId)).toMatchObject({
        ok: true,
        replayed: false,
        operation: { propertyId, status: "queued" },
      });
      expect(await queued(propertyId)).toBe(1);
    }
  });

  it("refuses enable for an imported hotel without a historical binding", async () => {
    expect(await enable(imported)).toEqual({
      ok: false,
      code: "channex_historical_binding_required",
      message:
        "Channex can't be enabled for this imported hotel until its previous Channex setup has been reviewed.",
    });
    expect(await queued(imported)).toBe(0);
    const reserved = await db.query(
      "SELECT 1 FROM platform.idempotency_keys WHERE property_id=$1::uuid",
      [imported],
    );
    expect(reserved.rowCount).toBe(0);
  });

  it("lets an imported hotel with its historical binding past the guard", async () => {
    const result = await enable(bound);
    expect(result).toMatchObject({ ok: false, code: "channex_binding_exists" });
    expect(await queued(bound)).toBe(0);

    // The refused hotel's retry is a fresh request once its binding exists.
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'historical','migration')`,
      [imported, randomUUID()],
    );
    expect(await enable(imported)).toMatchObject({ ok: false, code: "channex_binding_exists" });
  });
});

const syncUser = randomUUID(),
  syncHotel = randomUUID();

describe.skipIf(!url)("VAY-2625 Sync now joins a price sync already queued or running", () => {
  const db = new pg.Pool({ connectionString: url });
  const commands = createPgPmsChannexManagementCommandPort({
    connectionString: url ?? "postgresql://disabled",
  });
  const context = {
    actor: { internalUserId: syncUser },
    audit: { requestId: "vay2625", correlationId: "vay2625" },
  } as RequestContext;
  const press = (key: string) =>
    commands.enqueue(context, syncHotel, {
      commandId: randomUUID(),
      idempotencyKey: `vay2625:${key}`,
      operationType: "sync_ari",
    });
  const priceJobs = async () =>
    (
      await db.query<{ id: string }>(
        `SELECT id::text FROM platform.jobs WHERE property_id=$1::uuid AND job_type='channex.sync_ari'
           AND COALESCE(payload->'restrictionsOnly','false'::jsonb)='false'::jsonb ORDER BY created_at`,
        [syncHotel],
      )
    ).rows.map((row) => row.id);

  beforeAll(async () => {
    await db.query("INSERT INTO identity.users(id,email,name) VALUES($1,$2,'Sync now tester')", [
      syncUser,
      `vay2625-${syncUser}@example.test`,
    ]);
    await db.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$1::text,'Sync now')",
      [syncHotel],
    );
    const external = randomUUID();
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','repair')`,
      [syncHotel, external],
    );
    await db.query(
      `INSERT INTO pms.channel_connections(property_id,provider,external_property_id,connection_status)
       VALUES($1,'channex',$2,'connected')`,
      [syncHotel, external],
    );
  });
  afterAll(async () => {
    // Keep the shared queue free of claimable sync jobs.
    await db.query(
      `UPDATE platform.jobs SET status='canceled',finished_at=now(),locked_at=NULL,locked_by=NULL
       WHERE property_id=$1::uuid AND status IN ('pending','running')`,
      [syncHotel],
    );
    await commands.close?.();
    await db.end();
  });

  it("queues one sync, joins it on the next presses and replays a joined press", async () => {
    const first = await press("first");
    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(first).not.toHaveProperty("joined");
    const [queued] = await priceJobs();
    expect(first.ok && first.operation.operationId).toBe(queued);

    const second = await press("second");
    expect(second).toMatchObject({
      ok: true,
      replayed: false,
      joined: true,
      operation: { operationId: queued, operationType: "sync_ari", status: "queued" },
    });
    expect(await priceJobs()).toEqual([queued]);
    const audit = await db.query(
      `SELECT action, job_id::text AS "jobId", actor_user_id::text AS "actorUserId"
       FROM platform.product_audit_events WHERE property_id=$1::uuid ORDER BY occurred_at, action`,
      [syncHotel],
    );
    expect(audit.rows).toEqual([
      { action: "pms.channex.sync_ari.accepted", jobId: queued, actorUserId: syncUser },
      { action: "pms.channex.sync_ari.joined", jobId: queued, actorUserId: syncUser },
    ]);
    // A client retry of the joined press answers the same sync.
    expect(await press("second")).toMatchObject({
      ok: true,
      replayed: true,
      joined: true,
      operation: { operationId: queued },
    });

    // A running sync is joined too.
    await db.query(
      "UPDATE platform.jobs SET status='running',locked_at=now(),locked_by='vay2625' WHERE id=$1::uuid",
      [queued],
    );
    expect(await press("running")).toMatchObject({
      joined: true,
      operation: { operationId: queued, status: "running" },
    });
  });

  it("doesn't join a restriction-only, recovery or long-unclaimed sync, and queues anew once the sync has ended", async () => {
    await db.query(
      "UPDATE platform.jobs SET status='succeeded',finished_at=now(),locked_at=NULL,locked_by=NULL WHERE property_id=$1::uuid",
      [syncHotel],
    );
    await db.query(
      `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,property_id,resource_product,
         resource_type,resource_id,payload)
       VALUES('vay2625-restrictions:'||$1::text,'pms.channex.management','channex.sync_ari','property',$1::uuid,'pms',
         'channex_connection',$1::text,jsonb_build_object('operationType','sync_ari','commandId','r',
         'idempotencyKey','r','restrictionsOnly',true))`,
      [syncHotel],
    );
    // A recovery keeps its own job; a sync nobody picked up for 6 hours will not run (VAY-2625).
    await db.query(
      `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,property_id,resource_product,
         resource_type,resource_id,payload,created_at)
       VALUES('vay2625-recovery:'||$1::text,'pms.channex.management','channex.sync_ari','property',$1::uuid,'pms',
         'channex_connection',$1::text,jsonb_build_object('operationType','sync_ari','commandId','a',
         'idempotencyKey','a','recoveryAlertId',gen_random_uuid()),now()),
         ('vay2625-unclaimed:'||$1::text,'pms.channex.management','channex.sync_ari','property',$1::uuid,'pms',
         'channex_connection',$1::text,jsonb_build_object('operationType','sync_ari','commandId','u',
         'idempotencyKey','u'),now()-interval '7 hours')`,
      [syncHotel],
    );
    const before = await priceJobs();
    const fresh = await press("after");
    expect(fresh).toMatchObject({ ok: true, replayed: false });
    expect(fresh).not.toHaveProperty("joined");
    const after = await priceJobs();
    expect(after).toHaveLength(before.length + 1);
    expect(fresh.ok && fresh.operation.operationId).toBe(after.at(-1));
  });
});
