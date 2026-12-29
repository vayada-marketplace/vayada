import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ChannexSelfServeReadiness } from "./channexSelfServeReadiness.js";
import { createChannexSelfServeSetup } from "./channexSelfServeSetup.js";
import { selfServeAllows, type ChannexSelfServeHotels } from "./channexSelfServeHotels.js";
import { enqueuePmsChannexManagementCommandInTransaction } from "./pmsChannexManagementCommandStore.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

// The Channex worker's side (claims, connections, mappings, rates) is written here as the worker
// writes it; the set-up only reads it, and writes the steps, the claim source and open sales.
describe.skipIf(!url)("VAY-2656 self-serve Channex set-up", () => {
  const db = new pg.Pool({ connectionString: url });
  const owner = randomUUID();
  const context = {
    actor: { internalUserId: owner },
    audit: { requestId: "vay2656", correlationId: "vay2656" },
  } as RequestContext;
  let ready = true;
  const readiness = {
    read: vi.fn(async () => ({ ready }) as ChannexSelfServeReadiness),
  };
  // Channex's answer for the property it created (GET only); the cut-off is never reached here.
  let channexCurrency = "IDR";
  const channexGet = vi.fn(async (path: string) => {
    if (path.startsWith("/api/v1/properties/"))
      return { data: { attributes: { currency: channexCurrency } } };
    throw new Error("no Channex cut-off in this test");
  });
  const pilot: string[] = [];
  const ownershipChanged = vi.fn(async () => undefined);
  const setup = createChannexSelfServeSetup({
    pool: db,
    readiness,
    pilotIds: () => pilot,
    channexGet,
    ownershipChanged,
  });
  // PMS_CHANNEX_SELF_SERVE_BATCH=false: the worker sends new rates one night per request.
  const nightByNight = createChannexSelfServeSetup({
    pool: db,
    readiness,
    pilotIds: () => pilot,
    channexGet,
    ownershipChanged,
    nightByNight: true,
  });
  let guarded = false;

  const hotel = async () => {
    const id = randomUUID();
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'Self-serve set-up','active')`,
      [id],
    );
    await db.query(
      "INSERT INTO pms.property_pricing_settings(property_id,currency) VALUES($1::uuid,'IDR')",
      [id],
    );
    // Made in the PMS: no currency of its own.
    const room = randomUUID();
    await db.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Suite')", [
      room,
      id,
    ]);
    await db.query(
      "INSERT INTO pms.rooms(property_id,room_type_id,room_number,status) VALUES($1,$2,'1','available')",
      [id, room],
    );
    pilot.push(id);
    return { id, room };
  };
  const row = async (propertyId: string) =>
    (
      await db.query(
        `SELECT step,status,failure_code AS "failureCode",attempt,enable_job_id::text AS "enableJobId",
           provision_job_id::text AS "provisionJobId",claim_id::text AS "claimId",
           sales_opened_at AS "salesOpenedAt",progress
         FROM pms.channex_self_serve_setups WHERE property_id=$1`,
        [propertyId],
      )
    ).rows[0];
  const finishJob = (jobId: string, status: "succeeded" | "dead_lettered") =>
    db.query(
      "UPDATE platform.jobs SET status=$2,finished_at=now(),locked_at=NULL,locked_by=NULL WHERE id=$1",
      [jobId, status],
    );
  // What the enable job writes on success (pmsChannexManagementTargetState): claim, then connection.
  const enabled = async (propertyId: string, source = "enable") => {
    const external = randomUUID();
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active',$3)`,
      [propertyId, external, source],
    );
    return (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id)
         VALUES($1,'channex','connected',$2) RETURNING id::text`,
        [propertyId, external],
      )
    ).rows[0]!.id;
  };
  const jobs = async (propertyId: string, jobType: string) =>
    (
      await db.query(
        "SELECT id::text,payload FROM platform.jobs WHERE property_id=$1 AND job_type=$2 ORDER BY created_at",
        [propertyId, jobType],
      )
    ).rows as { id: string; payload: Record<string, unknown> }[];
  const audits = async (propertyId: string) =>
    (
      await db.query(
        "SELECT action,actor_type AS actor FROM platform.product_audit_events WHERE property_id=$1 ORDER BY occurred_at",
        [propertyId],
      )
    ).rows as { action: string; actor: string }[];
  const hasAudit = async (propertyId: string, action: string, actor?: string) =>
    (await audits(propertyId)).some(
      (audit) => audit.action === action && (!actor || audit.actor === actor),
    );

  beforeAll(async () => {
    await db.query("INSERT INTO identity.users(id,email,name) VALUES($1,$2,'Self-serve owner')", [
      owner,
      `vay2656-setup-${owner}@example.test`,
    ]);
    guarded =
      (
        await db.query(
          "SELECT 1 FROM pg_trigger WHERE tgname='channex_claim_source_guard' AND NOT tgisinternal",
        )
      ).rows.length > 0;
  });
  afterAll(async () => {
    // Keep the shared queue free of claimable Channex commands.
    await db.query(
      `UPDATE platform.jobs SET status='canceled',finished_at=now(),locked_at=NULL,locked_by=NULL
       WHERE queue_name='pms.channex.management' AND status IN ('pending','running')
         AND payload->>'idempotencyKey' LIKE 'self-serve:%'`,
    );
    await db.end();
  });

  it("starts only a ready hotel, once, with the enable command in its pricing currency", async () => {
    const { id } = await hotel();
    ready = false;
    expect(await setup.start(context, id)).toEqual({ ok: false, code: "not_ready" });
    expect(await row(id)).toBeUndefined();
    ready = true;
    expect(await setup.start(context, id)).toMatchObject({
      ok: true,
      setup: { step: "create_property", status: "running", attempt: 1, progress: {} },
    });
    const [enable] = await jobs(id, "channex.enable");
    expect(enable!.payload).toMatchObject({ operationType: "enable", propertyCurrency: "IDR" });
    expect((await row(id)).enableJobId).toBe(enable!.id);
    expect(await setup.start(context, id)).toEqual({ ok: false, code: "setup_exists" });
    expect(await jobs(id, "channex.enable")).toHaveLength(1);
    expect(await hasAudit(id, "pms.channex.self_serve.started", "user")).toBe(true);
    // Waiting for the worker leaves the step as it is.
    expect(await setup.advance(id)).toBe("create_property");
    expect(await row(id)).toMatchObject({ step: "create_property", status: "running" });
    // The runner only moves pilot hotels.
    expect(await setup.running()).toContain(id);
    pilot.splice(pilot.indexOf(id), 1);
    expect(await setup.running()).not.toContain(id);
    // VAY-2652: with every owner (no list) it moves the hotel, but never one on the never list.
    const never: string[] = [];
    const everyOwner = createChannexSelfServeSetup({
      pool: db,
      readiness,
      pilotIds: () => null,
      neverIds: () => never,
      channexGet,
      ownershipChanged,
    });
    expect(await everyOwner.running()).toContain(id);
    never.push(id);
    expect(await everyOwner.running()).not.toContain(id);
  });

  it("stops when Channex holds the property in another currency", async () => {
    const { id } = await hotel();
    await setup.start(context, id);
    await enabled(id);
    await finishJob((await jobs(id, "channex.enable"))[0]!.id, "succeeded");
    channexCurrency = "EUR";
    try {
      await setup.advance(id);
    } finally {
      channexCurrency = "IDR";
    }
    expect(await row(id)).toMatchObject({
      step: "create_property",
      status: "stopped",
      failureCode: "channex_currency_mismatch",
    });
  });

  it("makes the enable claim self-serve only with 0582's guard, then queues the room types", async () => {
    const { id } = await hotel();
    await setup.start(context, id);
    await enabled(id);
    await finishJob((await jobs(id, "channex.enable"))[0]!.id, "succeeded");
    ownershipChanged.mockClear();
    await setup.advance(id);
    const claim = (
      await db.query(
        "SELECT id::text,claim_source FROM pms.channel_binding_claims WHERE property_id=$1",
        [id],
      )
    ).rows[0];
    if (!guarded) {
      // Before 0582 the claim stays as the worker wrote it, and the step says why it stopped.
      expect(await row(id)).toMatchObject({
        step: "convert_claim",
        status: "stopped",
        failureCode: "claim_guard_missing",
        claimId: claim.id,
      });
      expect(claim.claim_source).toBe("enable");
      expect(ownershipChanged).not.toHaveBeenCalled();
      expect(await hasAudit(id, "pms.channex.self_serve.stopped", "system")).toBe(true);
      // Retry runs the same step again; without the guard it stops the same way.
      expect(await setup.retry(context, id)).toMatchObject({
        ok: true,
        setup: { step: "convert_claim", status: "running", attempt: 2 },
      });
      await setup.advance(id);
      expect(await row(id)).toMatchObject({
        status: "stopped",
        failureCode: "claim_guard_missing",
      });
      return;
    }
    expect(claim.claim_source).toBe("self_serve");
    const [provision] = await jobs(id, "channex.provision");
    expect(provision!.payload).not.toHaveProperty("publishedOffer");
    expect(await row(id)).toMatchObject({
      step: "create_room_types",
      status: "running",
      claimId: claim.id,
      provisionJobId: provision!.id,
    });
    expect(ownershipChanged).toHaveBeenCalledTimes(1);
    expect(await hasAudit(id, "pms.channex.claim_source.changed", "system")).toBe(true);
  });

  it("refuses every other claim source change once 0582's guard exists", async () => {
    if (!guarded) return; // Before 0582 there is no guard to test (the image ships first).
    const change = async (from: string, to: string, state = "active") => {
      const { id } = await hotel();
      await db.query(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
         VALUES($1,'channex',$2,$3,$4)`,
        [id, randomUUID(), state, from],
      );
      return db
        .query("UPDATE pms.channel_binding_claims SET claim_source=$2 WHERE property_id=$1", [
          id,
          to,
        ])
        .then(
          () => "changed",
          (error: { message?: string }) => error.message,
        );
    };
    // Enable to self-serve needs the hotel's set-up at that step and its own enable job.
    for (const [from, to] of [
      ["enable", "self_serve"],
      ["handover", "self_serve"],
      ["self_serve", "enable"],
      ["self_serve", "handover"],
      ["enable", "handover"],
      ["migration", "handover"],
    ])
      expect(await change(from!, to!)).toBe("channex_claim_source_change_refused");
    // A set-up row at the step is not enough: the claim must come from its succeeded enable job.
    const { id: forged } = await hotel();
    await setup.start(context, forged);
    await enabled(forged);
    const forgedClaim = (
      await db.query("SELECT id FROM pms.channel_binding_claims WHERE property_id=$1", [forged])
    ).rows[0].id;
    await db.query(
      "UPDATE pms.channex_self_serve_setups SET step='convert_claim',claim_id=$2 WHERE property_id=$1",
      [forged, forgedClaim],
    );
    await expect(
      db.query("UPDATE pms.channel_binding_claims SET claim_source='self_serve' WHERE id=$1", [
        forgedClaim,
      ]),
    ).rejects.toThrow("channex_claim_source_change_refused");
    // A claim's state still changes as before (handover revoke, adoption rollback).
    const { id } = await hotel();
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','handover')`,
      [id, randomUUID()],
    );
    await db.query(
      "UPDATE pms.channel_binding_claims SET claim_state='released',claim_source=claim_source WHERE property_id=$1",
      [id],
    );
    expect(
      (
        await db.query("SELECT claim_state FROM pms.channel_binding_claims WHERE property_id=$1", [
          id,
        ])
      ).rows[0].claim_state,
    ).toBe("released");
  });

  it("opens to every owner but hotels we run (VAY-2652)", async () => {
    const every = { only: null, never: [] as string[] };
    const allows = (id: string, hotels: ChannexSelfServeHotels = every) =>
      selfServeAllows(db, hotels, id);
    // A fresh hotel; the never list and the pilot list still decide first.
    const { id: fresh } = await hotel();
    expect(await allows(fresh)).toBe(true);
    expect(await allows(fresh, { only: null, never: [fresh] })).toBe(false);
    expect(await allows(fresh, { only: [], never: [] })).toBe(false);
    // The hotel's own set-up: its enable claim (recorded or not yet), then self-serve.
    const { id: own } = await hotel();
    await setup.start(context, own);
    await enabled(own);
    expect(await allows(own)).toBe(true);
    const { id: selfServe } = await hotel();
    await enabled(selfServe, "self_serve");
    expect(await allows(selfServe)).toBe(true);
    // Anything else: a staff enable, a handover, a released claim. (A connection always has a claim.)
    const { id: staff } = await hotel();
    await enabled(staff);
    expect(await allows(staff)).toBe(false);
    const { id: handover } = await hotel();
    await enabled(handover, "handover");
    expect(await allows(handover)).toBe(false);
    // (A claim alone: a connection next to a released claim breaks later suites' connection updates.)
    const { id: released } = await hotel();
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','self_serve')`,
      [released, randomUUID()],
    );
    await db.query(
      "UPDATE pms.channel_binding_claims SET claim_state='released',claim_source=claim_source WHERE property_id=$1",
      [released],
    );
    expect(await allows(released)).toBe(false);
  });

  it("stops a failed or overdue step with a code, and Retry queues the step's work again", async () => {
    const { id } = await hotel();
    await setup.start(context, id);
    await finishJob((await jobs(id, "channex.enable"))[0]!.id, "dead_lettered");
    await setup.advance(id);
    expect(await row(id)).toMatchObject({
      step: "create_property",
      status: "stopped",
      failureCode: "channex_property_failed",
    });
    expect(await hasAudit(id, "pms.channex.self_serve.stopped", "system")).toBe(true);
    expect(await setup.retry(context, id)).toMatchObject({ ok: true, setup: { attempt: 2 } });
    const enables = await jobs(id, "channex.enable");
    expect(enables).toHaveLength(2);
    expect(enables[1]!.payload).toMatchObject({ propertyCurrency: "IDR" });
    expect((await row(id)).enableJobId).toBe(enables[1]!.id);
    expect(await hasAudit(id, "pms.channex.self_serve.retried", "user")).toBe(true);
    expect(await setup.retry(context, id)).toEqual({ ok: false, code: "not_stopped" });
    // A step that waits too long stops too; Retry of a step still waiting queues nothing new.
    await db.query(
      "UPDATE pms.channex_self_serve_setups SET step_started_at=now()-interval '3 hours' WHERE property_id=$1",
      [id],
    );
    await setup.advance(id);
    expect(await row(id)).toMatchObject({ status: "stopped", failureCode: "step_timed_out" });
    await setup.retry(context, id);
    expect(await jobs(id, "channex.enable")).toHaveLength(2);
    expect(await setup.retry(context, randomUUID())).toEqual({ ok: false, code: "setup_missing" });
    // vayada's revoke (the handover CLI) stops a set-up for good: Retry never resumes it.
    await db.query(
      "UPDATE pms.channex_self_serve_setups SET status='stopped',failure_code='revoked' WHERE property_id=$1",
      [id],
    );
    expect(await setup.retry(context, id)).toEqual({ ok: false, code: "revoked" });
  });

  it("waits for the room types, then every published rate, then opens sales and waits for the send", async () => {
    const { id, room } = await hotel();
    // A hotel already past the claim step (its claim self-serve from the start: no source change).
    const connection = await enabled(id, "self_serve");
    const claim = (
      await db.query("SELECT id::text FROM pms.channel_binding_claims WHERE property_id=$1", [id])
    ).rows[0].id as string;
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const queued = await enqueuePmsChannexManagementCommandInTransaction(client, context, id, {
        commandId: randomUUID(),
        idempotencyKey: `self-serve:room-types:${id}:1`,
        operationType: "provision",
      });
      if (!queued.ok) throw new Error(queued.code);
      // The enable job is long done here; the row only needs an id for it.
      await client.query(
        `INSERT INTO pms.channex_self_serve_setups(property_id,step,status,started_by,enable_job_id,
           claim_id,provision_job_id)
         VALUES($1,'create_room_types','running',$2,$3,$4,$3)`,
        [id, owner, queued.operation.operationId, claim],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    // The provisioning job succeeded but left a room unmapped: the step stops, and Retry
    // provisions again.
    await finishJob((await jobs(id, "channex.provision"))[0]!.id, "succeeded");
    await setup.advance(id);
    expect(await row(id)).toMatchObject({
      status: "stopped",
      failureCode: "room_types_incomplete",
      progress: { roomTypes: { done: 0, total: 1 } },
    });
    await setup.retry(context, id);
    const provisions = await jobs(id, "channex.provision");
    expect(provisions).toHaveLength(2);
    await db.query(
      `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id,status)
       VALUES($1,$2,$3,'cx-suite','active')`,
      [id, connection, room],
    );
    await finishJob(provisions[1]!.id, "succeeded");
    await setup.advance(id);
    // Rates: none published yet, so the step waits; an overdue wait stops, and Retry queues a
    // full sync (which creates the rates).
    expect(await row(id)).toMatchObject({ step: "create_rates", status: "running" });
    await db.query(
      "UPDATE pms.channex_self_serve_setups SET step_started_at=now()-interval '4 hours' WHERE property_id=$1",
      [id],
    );
    await setup.advance(id);
    expect(await row(id)).toMatchObject({ status: "stopped", failureCode: "step_timed_out" });
    await setup.retry(context, id);
    expect(await jobs(id, "channex.sync_ari")).toHaveLength(1);
    await publish(db, id, room, owner);
    await setup.advance(id);
    expect(await setup.get(id)).toMatchObject({
      step: "create_rates",
      progress: { roomTypes: { done: 1, total: 1 }, rates: { done: 0, total: 1 } },
    });
    // Each rate and room type makes the step's limit longer. Sent night by night (the switch's way
    // back): 3 h + 75 min + 45 min here.
    const waited = async (time: string, by = setup) => {
      await db.query(
        "UPDATE pms.channex_self_serve_setups SET step_started_at=now()-$2::interval WHERE property_id=$1",
        [id, time],
      );
      await by.advance(id);
      return (await row(id)).status;
    };
    expect(await waited("4 hours 50 minutes", nightByNight)).toBe("running");
    expect(await waited("5 hours 10 minutes", nightByNight)).toBe("stopped");
    await setup.retry(context, id);
    // In batches (VAY-2679): 1 h + 10 min + 10 min.
    expect(await waited("1 hour 10 minutes")).toBe("running");
    expect(await waited("1 hour 30 minutes")).toBe("stopped");
    await setup.retry(context, id);
    const target = await activeRate(db, id, connection, room);
    await setup.advance(id);
    const opened = await row(id);
    expect(opened).toMatchObject({ step: "send", status: "running" });
    expect(opened.salesOpenedAt).not.toBeNull();
    expect(
      (await db.query("SELECT sales_state FROM pms.channex_offer_targets WHERE id=$1", [target]))
        .rows[0].sales_state,
    ).toBe("open");
    expect(await hasAudit(id, "pms.channex.sales.open", "system")).toBe(true);
    // No materialized calendar in this test: the send can't be checked yet, so it waits.
    expect(await setup.advance(id)).toBe("send");
    expect(await row(id)).toMatchObject({ step: "send", status: "running" });
  });
});

async function publish(db: pg.Pool, propertyId: string, roomTypeId: string, actor: string) {
  const flex = {
    id: "flex",
    termsRevision: "terms-test",
    meal: { kind: "room_only", charge: { kind: "room", amountMinor: "0" } },
    price: {
      kind: "independent",
      calendar: {
        base: { mode: "flat", amountMinor: "50000000" },
        months: [],
        seasons: [],
        weekdays: [],
        dates: [],
      },
    },
    restrictions: {
      kind: "own",
      rules: {
        minArrivalNights: 1,
        maxStayNights: null,
        closedToArrival: false,
        closedToDeparture: false,
        stopSell: false,
      },
      seasons: [],
      dates: [],
    },
  };
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO pms.pricing_v2_heads(property_id) VALUES($1)", [propertyId]);
    await client.query(
      `INSERT INTO pms.pricing_v2_revisions(property_id,revision,room_count,currency,source_revisions,
         owner_references,request_id,request_hash,actor_user_id)
       VALUES($1,1,1,'IDR','{}','{"finance":"fixture"}',$2,$3,$4)`,
      [propertyId, randomUUID(), "a".repeat(64), actor],
    );
    await client.query(
      `INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration)
       VALUES($1,1,$2,'IDR',$3)`,
      [
        propertyId,
        roomTypeId,
        JSON.stringify({
          version: "pricing.v2",
          propertyId,
          roomTypeId,
          revision: 1,
          currency: "IDR",
          capacity: { total: 2, adults: 2, children: 0 },
          children: {
            adultFromAge: 18,
            bands: [{ fromAge: 0, throughAge: 17, nightlyMinor: "0", countsTowardCapacity: true }],
          },
          // VAY-2698: a second offer switched off in the PMS gets no rate, so the step never waits for it.
          offers: [flex, { ...flex, id: "off", termsRevision: "terms-off", sale: "not_sold" }],
        }),
      ],
    );
    await client.query("UPDATE pms.pricing_v2_heads SET revision=1 WHERE property_id=$1", [
      propertyId,
    ]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** What offer creation in the full sync leaves behind: an active rate on the current binding. */
async function activeRate(
  db: pg.Pool,
  propertyId: string,
  connectionId: string,
  roomTypeId: string,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const target = (
      await client.query<{ id: string }>(
        "INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id) VALUES($1,$2,$3,'flex') RETURNING id::text",
        [propertyId, connectionId, roomTypeId],
      )
    ).rows[0]!.id;
    const intent = (
      await client.query<{ id: string }>(
        `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
         VALUES($1,'vay2656-flex','{"offerId":"flex"}') RETURNING id::text`,
        [target],
      )
    ).rows[0]!.id;
    await client.query(
      `INSERT INTO pms.channex_offer_target_versions(target_id,version,intent_id,binding_generation,
         external_property_id,external_room_type_id,external_rate_plan_id,configuration,readback_evidence)
       SELECT $1,1,$2,binding_generation,external_property_id,'cx-suite','cx-rate-flex','{"rate":"flex"}','{"verified":true}'
       FROM pms.channel_connections WHERE id=$3`,
      [target, intent, connectionId],
    );
    await client.query("UPDATE pms.channex_offer_targets SET active_version=1 WHERE id=$1", [
      target,
    ]);
    await client.query("COMMIT");
    return target;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
