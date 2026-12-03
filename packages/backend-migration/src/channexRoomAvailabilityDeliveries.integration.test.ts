import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { assertSafeTestDatabase } from "./testUtils.js";

const url = process.env.TEST_DATABASE_URL;

// VAY-2565 (0560): one POST of up to 100 values per hotel, each night checked on its own.
describe.skipIf(!url)("Channex room availability delivery storage (VAY-2565)", () => {
  const pool = new pg.Pool({ connectionString: url });
  afterAll(() => pool.end());

  async function fixture() {
    assertSafeTestDatabase(url!);
    const propertyId = randomUUID(),
      connectionId = randomUUID(),
      roomTypeId = randomUUID(),
      mappingId = randomUUID(),
      externalPropertyId = randomUUID(),
      externalRoomTypeId = randomUUID(),
      jobId = randomUUID(),
      jobAttemptId = randomUUID(),
      workerId = `availability-batch-${randomUUID()}`;
    await pool.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$1::text,'Batch test')",
      [propertyId],
    );
    await pool.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Room')", [
      roomTypeId,
      propertyId,
    ]);
    await pool.query(
      `INSERT INTO pms.channel_binding_claims
         (property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','enable')`,
      [propertyId, externalPropertyId],
    );
    await pool.query(
      `INSERT INTO pms.channel_connections
         (id,property_id,provider,connection_status,external_property_id)
       VALUES($1,$2,'channex','connected',$3)`,
      [connectionId, propertyId, externalPropertyId],
    );
    const bindingGeneration = (
      await pool.query("SELECT binding_generation FROM pms.channel_connections WHERE id=$1", [
        connectionId,
      ])
    ).rows[0].binding_generation as string;
    await pool.query(
      `INSERT INTO pms.channel_room_type_mappings
         (id,property_id,connection_id,room_type_id,external_room_type_id)
       VALUES($1,$2,$3,$4,$5)`,
      [mappingId, propertyId, connectionId, roomTypeId, externalRoomTypeId],
    );
    await pool.query(
      `INSERT INTO platform.jobs
         (id,job_key,queue_name,job_type,status,attempts_count,locked_by,locked_at,
          tenant_scope,property_id,resource_product,resource_type,resource_id,payload)
       VALUES($1::uuid,$1::text,'pms.channex.management','channex.sync_ari','running',
         1,$3,clock_timestamp(),'property',$2::uuid,'pms','channex_connection',$2::uuid::text,
         '{"operationType":"sync_ari"}')`,
      [jobId, propertyId, workerId],
    );
    await pool.query(
      `INSERT INTO platform.job_attempts(id,job_id,attempt_number,worker_id)
       VALUES($1,$2,1,$3)`,
      [jobAttemptId, jobId, workerId],
    );
    const value = (from: string, to: string, availability: number, extra = {}) => ({
      property_id: externalPropertyId,
      room_type_id: externalRoomTypeId,
      date_from: from,
      date_to: to,
      availability,
      ...extra,
    });
    const deliver = (
      values: unknown[] = [value("2030-06-14", "2030-06-16", 2)],
      lease: Partial<{ jobAttemptId: string; workerId: string }> = {},
    ) =>
      pool.query(
        `INSERT INTO pms.channex_room_availability_deliveries
           (property_id,connection_id,binding_generation,external_property_id,job_attempt_id,
            worker_id,request_body)
         VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'caller-property',$1,$2,$3::jsonb)
         RETURNING *`,
        [
          lease.jobAttemptId ?? jobAttemptId,
          lease.workerId ?? workerId,
          JSON.stringify({ values }),
        ],
      );
    const night = (deliveryId: string, date: string, availableCount = 2, mapping = mappingId) =>
      pool.query(
        `INSERT INTO pms.channex_room_availability_delivery_nights
           (delivery_id,mapping_id,room_type_id,external_room_type_id,service_date,available_count,
            inventory_evidence,inventory_evidence_sha256,property_id,connection_id,
            binding_generation,external_property_id,created_at)
         VALUES($1,$2,gen_random_uuid(),$3,$4,$5,'{"materializedRevision":7}',$6,
           gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'caller-property','2000-01-01')
         RETURNING *`,
        [deliveryId, mapping, externalRoomTypeId, date, availableCount, "0".repeat(64)],
      );
    const receipt = (deliveryId: string, accepted: boolean | "with a warning" = true) =>
      pool.query(
        `INSERT INTO pms.channex_room_availability_delivery_receipts
           (id,delivery_id,job_attempt_id,worker_id,outcome,http_status,task_ids,has_warnings,
            captured_at)
         VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6::uuid[],$7,'2000-01-01')
         RETURNING *`,
        accepted
          ? [
              deliveryId,
              jobAttemptId,
              workerId,
              "complete_json",
              200,
              [randomUUID()],
              accepted === "with a warning",
            ]
          : [deliveryId, jobAttemptId, workerId, "transport_error", null, [], true],
      );
    const check = (deliveryId: string, date: string, outcome: string, observed: number | null) =>
      pool.query(
        `INSERT INTO pms.channex_room_availability_delivery_night_checks
           (delivery_id,external_room_type_id,service_date,outcome,observed_count,
            observations_sha256,created_at)
         VALUES($1,$2,$3,$4,$5,$6,'2000-01-01') RETURNING *`,
        [deliveryId, externalRoomTypeId, date, outcome, observed, "a".repeat(64)],
      );
    // A single-night send (0320), with the same lease.
    const send = (client: pg.Pool | pg.PoolClient = pool) =>
      client.query(
        `INSERT INTO pms.channex_room_availability_attempts
           (property_id,connection_id,mapping_id,room_type_id,binding_generation,
            external_property_id,external_room_type_id,job_attempt_id,worker_id,
            service_date,available_count,inventory_evidence,request_body,inventory_evidence_sha256)
         VALUES(gen_random_uuid(),gen_random_uuid(),$1,gen_random_uuid(),gen_random_uuid(),
           'caller-property','caller-room',$2,$3,'2030-06-14',2,'{"materializedRevision":7}',
           $4::jsonb,$5)
         RETURNING *`,
        [
          mappingId,
          jobAttemptId,
          workerId,
          JSON.stringify({ values: [value("2030-06-14", "2030-06-14", 2)] }),
          "0".repeat(64),
        ],
      );
    return {
      propertyId,
      connectionId,
      roomTypeId,
      mappingId,
      externalPropertyId,
      externalRoomTypeId,
      bindingGeneration,
      jobAttemptId,
      workerId,
      value,
      deliver,
      night,
      receipt,
      check,
      send,
    };
  }

  it("takes a delivery's identity from the sync job's lease and keeps its history", async () => {
    const f = await fixture(),
      delivery = (await f.deliver()).rows[0];
    expect(delivery).toMatchObject({
      property_id: f.propertyId,
      connection_id: f.connectionId,
      binding_generation: f.bindingGeneration,
      external_property_id: f.externalPropertyId,
      state: "unresolved",
      reconciliation_evidence: {},
    });
    for (const assignment of [
      "request_body='{\"values\":[]}'",
      "external_property_id='changed'",
      "created_at='2000-01-01'",
      "state='reconciled'",
    ])
      await expect(
        pool.query(
          `UPDATE pms.channex_room_availability_deliveries SET ${assignment} WHERE id=$1`,
          [delivery.id],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query("DELETE FROM pms.channex_room_availability_deliveries WHERE id=$1", [delivery.id]),
    ).rejects.toMatchObject({ code: "23514" });
    // Never sent (no receipt): it may be released, and then the hotel's next batch may open.
    await pool.query(
      "UPDATE pms.channex_room_availability_deliveries SET state='released' WHERE id=$1",
      [delivery.id],
    );
    expect((await f.deliver()).rows[0].state).toBe("unresolved");
  });

  it("refuses a delivery without the sync job's lease, for other rooms, or while one is open", async () => {
    const f = await fixture();
    await expect(f.deliver(undefined, { workerId: "another-worker" })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      f.deliver([f.value("2030-06-14", "2030-06-14", 2, { property_id: randomUUID() })]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      f.deliver([f.value("2030-06-14", "2030-06-14", 2, { room_type_id: randomUUID() })]),
    ).rejects.toMatchObject({ code: "23514" });
    await f.deliver();
    // One open batch per hotel: a lost answer blocks the next batch until it is settled.
    await expect(f.deliver()).rejects.toMatchObject({ code: "23505" });
  });

  it("waits for a single-night send still open for the hotel", async () => {
    const f = await fixture();
    await f.send();
    await expect(f.deliver()).rejects.toMatchObject({ code: "23514" });
  });

  // 0561: the reverse of the check above, so neither kind of send can overtake the other. It
  // fires after the attempt guard, which sets the send's Channex property from its lease.
  it("holds a single-night send while a batch of the hotel is open", async () => {
    const f = await fixture(),
      other = await fixture(),
      delivery = (await f.deliver()).rows[0];
    const triggers = (
      await pool.query<{ name: string }>(
        `SELECT tgname AS name FROM pg_trigger
         WHERE tgrelid='pms.channex_room_availability_attempts'::regclass AND NOT tgisinternal
           AND tgname IN ('channex_room_availability_attempt_guard',
                          'channex_room_availability_attempt_waits_for_delivery')
         ORDER BY tgname COLLATE "C"`,
      )
    ).rows.map((row) => row.name);
    expect(triggers).toEqual([
      "channex_room_availability_attempt_guard",
      "channex_room_availability_attempt_waits_for_delivery",
    ]);
    await expect(f.send()).rejects.toMatchObject({
      code: "23514",
      message: "A batched availability send is still unresolved",
    });
    // Another hotel's open batch holds nothing here.
    expect((await other.send()).rows[0].state).toBe("unresolved");
    // Never answered, so released: the hotel's single-night sends go again.
    await pool.query(
      "UPDATE pms.channex_room_availability_deliveries SET state='released' WHERE id=$1",
      [delivery.id],
    );
    expect((await f.send()).rows[0].state).toBe("unresolved");
  });

  // 0561: until the platform grants the worker the batch tables it cannot read them, nor can it
  // have written a batch. Its single-night sends must keep working without that read.
  it("sends a single night for a login that may not read the batch tables", async () => {
    const f = await fixture(),
      role = `vay2565_pre_grant_${randomUUID().replace(/-/g, "")}`;
    await pool.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    const client = await pool.connect();
    try {
      await pool.query(`GRANT USAGE ON SCHEMA pms,platform TO ${role}`);
      // The attempt guard reads and share-locks these (FOR SHARE needs UPDATE).
      await pool.query(
        `GRANT SELECT,UPDATE ON pms.channel_room_type_mappings,pms.channel_connections,
           pms.room_types,platform.jobs,platform.job_attempts TO ${role}`,
      );
      await pool.query(`GRANT SELECT,INSERT ON pms.channex_room_availability_attempts TO ${role}`);
      await client.query("BEGIN");
      await client.query(`SET LOCAL ROLE ${role}`);
      const readable = await client.query<{ ok: boolean }>(
        "SELECT has_table_privilege('pms.channex_room_availability_deliveries','SELECT') AS ok",
      );
      expect(readable.rows[0]!.ok).toBe(false);
      const sent = (await f.send(client)).rows[0];
      expect(sent).toMatchObject({
        state: "unresolved",
        external_property_id: f.externalPropertyId,
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await pool.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  });

  // 0561: the worker's row security on the batch tables, as 0521 does for offer deliveries. A
  // batch and its nights follow the hotel's connection; receipts and checks follow their batch.
  it("secures the batch tables for the worker through the connection and the delivery", async () => {
    assertSafeTestDatabase(url!);
    const policies = (
      await pool.query<{ relation: string; name: string; permissive: string; qual: string }>(
        `SELECT schemaname||'.'||tablename AS relation,policyname AS name,permissive,qual
         FROM pg_policies WHERE tablename LIKE 'channex_room_availability_deliver%'
         ORDER BY (schemaname||'.'||tablename) COLLATE "C",policyname::text COLLATE "C"`,
      )
    ).rows;
    const tables = [
      "pms.channex_room_availability_deliveries",
      "pms.channex_room_availability_delivery_night_checks",
      "pms.channex_room_availability_delivery_nights",
      "pms.channex_room_availability_delivery_receipts",
    ];
    expect(policies.map((row) => [row.relation, row.name, row.permissive])).toEqual(
      tables.flatMap((relation) => [
        [relation, "channex_management_worker_compat", "PERMISSIVE"],
        [relation, "channex_management_worker_scope", "RESTRICTIVE"],
      ]),
    );
    const scopes = Object.fromEntries(
      policies.filter((row) => row.name.endsWith("_scope")).map((row) => [row.relation, row.qual]),
    );
    for (const relation of [tables[0]!, tables[2]!])
      expect(scopes[relation]).toContain(
        "channex_management_worker_source('connection'::text, (connection_id)::text, property_id)",
      );
    for (const relation of [tables[1]!, tables[3]!])
      expect(scopes[relation]).toContain(
        "channex_management_worker_availability_source('delivery'::text, (delivery_id)::text)",
      );
    for (const qual of Object.values(scopes))
      expect(qual).toContain("CURRENT_USER <> 'vayada_next_channex_management_worker'::name");
    const rls = (
      await pool.query<{ relation: string; enabled: boolean }>(
        `SELECT n.nspname||'.'||c.relname AS relation,c.relrowsecurity AS enabled FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE c.relkind='r' AND c.relname LIKE 'channex_room_availability_deliver%'`,
      )
    ).rows;
    expect(rls).toHaveLength(4);
    expect(rls.every((row) => row.enabled)).toBe(true);
    // Any other login passes the helper without reading worker tables.
    const helper = (kind: string, resource: string | null) =>
      pool
        .query<{
          ok: boolean;
        }>("SELECT platform.channex_management_worker_availability_source($1,$2) AS ok", [kind, resource])
        .then((result) => result.rows[0]!.ok);
    expect(await helper("delivery", randomUUID())).toBe(true);
    expect(await helper("other", null)).toBe(true);
    const definition = (
      await pool.query<{ src: string }>(
        "SELECT prosrc AS src FROM pg_proc WHERE proname='channex_management_worker_availability_source'",
      )
    ).rows[0]!.src;
    expect(definition).toContain("current_user <> 'vayada_next_channex_management_worker'");
    expect(definition).toContain(
      "FROM pms.channex_room_availability_deliveries WHERE id = resource::uuid",
    );
  });

  it("records only nights the request sends, before its receipt, and never changes them", async () => {
    const f = await fixture(),
      delivery = (
        await f.deliver([
          f.value("2030-06-14", "2030-06-15", 2),
          f.value("2030-06-16", "2030-06-16", 0),
        ])
      ).rows[0];
    const saved = (await f.night(delivery.id, "2030-06-15")).rows[0];
    expect(saved).toMatchObject({
      room_type_id: f.roomTypeId,
      external_room_type_id: f.externalRoomTypeId,
      property_id: f.propertyId,
      connection_id: f.connectionId,
      binding_generation: f.bindingGeneration,
      external_property_id: f.externalPropertyId,
      created_at: delivery.created_at,
    });
    await f.night(delivery.id, "2030-06-16", 0);
    // Not this count, or not a night the request covers.
    await expect(f.night(delivery.id, "2030-06-14", 1)).rejects.toMatchObject({ code: "23514" });
    await expect(f.night(delivery.id, "2030-06-17", 2)).rejects.toMatchObject({ code: "23514" });
    await expect(f.night(delivery.id, "2030-06-14", 2, randomUUID())).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      pool.query(
        `UPDATE pms.channex_room_availability_delivery_nights SET available_count=3
         WHERE delivery_id=$1`,
        [delivery.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await f.receipt(delivery.id);
    await expect(f.night(delivery.id, "2030-06-14", 2)).rejects.toMatchObject({ code: "23514" });
  });

  it("checks nights only after an accepted receipt, confirming only the count sent", async () => {
    const f = await fixture(),
      delivery = (await f.deliver()).rows[0];
    await f.night(delivery.id, "2030-06-14");
    await f.night(delivery.id, "2030-06-15");
    await expect(f.check(delivery.id, "2030-06-14", "confirmed", 2)).rejects.toMatchObject({
      code: "23514",
    });
    const saved = (await f.receipt(delivery.id)).rows[0];
    expect(saved.captured_at).not.toEqual(new Date("2000-01-01"));
    // Answered: it can no longer be released as unsent.
    await expect(
      pool.query(
        "UPDATE pms.channex_room_availability_deliveries SET state='released' WHERE id=$1",
        [delivery.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(f.check(delivery.id, "2030-06-14", "confirmed", 1)).rejects.toMatchObject({
      code: "23514",
    });
    await f.check(delivery.id, "2030-06-14", "confirmed", 2);
    await f.check(delivery.id, "2030-06-15", "mismatched", 1);
    await expect(
      pool.query(
        `UPDATE pms.channex_room_availability_delivery_night_checks SET outcome='confirmed'
         WHERE delivery_id=$1`,
        [delivery.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await pool.query(
      `UPDATE pms.channex_room_availability_deliveries
       SET state='reconciled',reconciliation_evidence='{"completionBasis":"finished_task_fifo"}'
       WHERE id=$1`,
      [delivery.id],
    );
    // Settled: no more receipts or checks.
    await expect(f.receipt(delivery.id)).rejects.toMatchObject({ code: "23514" });
  });

  // Channex drops a bad value with a 200 and a warning: the nights it took are still confirmed.
  it("checks a partly accepted batch night by night", async () => {
    const f = await fixture(),
      delivery = (await f.deliver()).rows[0];
    await f.night(delivery.id, "2030-06-14");
    await f.night(delivery.id, "2030-06-15");
    await f.receipt(delivery.id, "with a warning");
    await f.check(delivery.id, "2030-06-14", "confirmed", 2);
    await f.check(delivery.id, "2030-06-15", "mismatched", 0);
  });

  it("keeps a lost answer open until it is settled", async () => {
    const f = await fixture(),
      delivery = (await f.deliver()).rows[0];
    await f.night(delivery.id, "2030-06-14");
    await f.receipt(delivery.id, false);
    await expect(f.check(delivery.id, "2030-06-14", "confirmed", 2)).rejects.toMatchObject({
      code: "23514",
    });
    await expect(f.deliver()).rejects.toMatchObject({ code: "23505" });
  });
});
