import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyChannexHandover,
  ChannexHandoverRefused,
  planChannexHandover,
  planChannexSales,
  type ChannexHandoverInput,
} from "./channexHandover.js";

const URL = process.env["TEST_DATABASE_URL"];
if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

// VAY-2656: the self-serve pilot's rollback. Revoke releases a hotel that connected itself exactly as
// it releases a taken-over one, and touches nothing of any other hotel: a taken-over hotel (as Tiga
// and Aether) and an Airbnb import's enable claim stay as they are.
describe.skipIf(!URL)("Channex revoke of a self-serve hotel (PostgreSQL)", () => {
  const db = new pg.Pool({ connectionString: URL ?? "postgresql://disabled", max: 2 });
  const owner = randomUUID();
  const pilot = { id: randomUUID(), external: randomUUID(), connection: "", room: randomUUID() };
  const handover = { id: randomUUID(), external: randomUUID() };
  const enable = { id: randomUUID(), external: randomUUID() };
  // Claims vayada never releases here, even with a handover marker on the connection.
  const others = ["enable", "migration", "adoption", "repair"].map((source) => ({
    id: randomUUID(),
    external: randomUUID(),
    source,
  }));
  let target = "";
  const revoke = (propertyId: string): Extract<ChannexHandoverInput, { command: "revoke" }> => ({
    command: "revoke",
    propertyId,
    approvalRef: "VAY-2656 pilot rollback test",
    reason: "Rehearsed self-serve rollback",
  });
  const plan = async (input: Extract<ChannexHandoverInput, { command: "revoke" }>) => {
    const client = await db.connect();
    try {
      return await planChannexHandover(client, input);
    } finally {
      client.release();
    }
  };
  const hotel = async (
    id: string,
    external: string,
    source: string,
    metadata: Record<string, string> = {},
  ) => {
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'VAY-2656 revoke','active')`,
      [id],
    );
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active',$3)`,
      [id, external, source],
    );
    return (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id,connection_metadata)
         VALUES($1,'channex','connected',$2,$3::jsonb) RETURNING id::text`,
        [id, external, JSON.stringify(metadata)],
      )
    ).rows[0]!.id;
  };
  const state = async (propertyId: string) =>
    (
      await db.query(
        `SELECT claim.claim_state AS claim, claim.claim_source AS source,
           connection.connection_status AS connection, connection.external_property_id AS external,
           connection.connection_metadata AS metadata
         FROM pms.channel_binding_claims claim
         JOIN pms.channel_connections connection ON connection.property_id = claim.property_id
         WHERE claim.property_id = $1`,
        [propertyId],
      )
    ).rows[0];

  beforeAll(async () => {
    await db.query("INSERT INTO identity.users(id,email,name) VALUES($1,$2,'Revoke tester')", [
      owner,
      `vay2656-revoke-${owner}@example.test`,
    ]);
    // The pilot: connected itself, with a mapped room, an open rate and a finished set-up (a rollback
    // most likely comes after it is ready).
    pilot.connection = await hotel(pilot.id, pilot.external, "self_serve");
    await db.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Suite')", [
      pilot.room,
      pilot.id,
    ]);
    await db.query(
      `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id,status)
       VALUES($1,$2,$3,'cx-suite','active')`,
      [pilot.id, pilot.connection, pilot.room],
    );
    target = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id,sales_state,sales_state_changed_at)
         VALUES($1,$2,$3,'flex','open',now()) RETURNING id::text`,
        [pilot.id, pilot.connection, pilot.room],
      )
    ).rows[0]!.id;
    const claim = (
      await db.query("SELECT id FROM pms.channel_binding_claims WHERE property_id=$1", [pilot.id])
    ).rows[0].id;
    await db.query(
      `INSERT INTO pms.channex_self_serve_setups(property_id,step,status,started_by,enable_job_id,
         provision_job_id,claim_id,sales_opened_at)
       VALUES($1,'ready','done',$2,gen_random_uuid(),gen_random_uuid(),$3,now())`,
      [pilot.id, owner, claim],
    );
    // A taken-over hotel, as Tiga and Aether, and a hotel Booking Admin's Airbnb import enabled.
    await hotel(handover.id, handover.external, "handover", { channexHandover: "completed" });
    await hotel(enable.id, enable.external, "enable");
    for (const other of others)
      await hotel(other.id, other.external, other.source, { channexHandover: "completed" });
  });
  afterAll(async () => {
    await db.end();
  });

  it("releases the self-serve hotel's binding after its sales closed, and stops its set-up for good", async () => {
    // Its sales must close first, while it is still owned, so the stop-sell reaches Channex.
    await expect(plan(revoke(pilot.id))).rejects.toThrow("sales_open");
    const close: ChannexHandoverInput = {
      command: "close-sales",
      propertyId: pilot.id,
      approvalRef: "VAY-2656 pilot rollback test",
    };
    const client = await db.connect();
    let closing: Awaited<ReturnType<typeof planChannexSales>>;
    try {
      closing = await planChannexSales(client, close);
    } finally {
      client.release();
    }
    await applyChannexHandover(db, close, closing.planSha256);
    expect(
      (await db.query("SELECT sales_state FROM pms.channex_offer_targets WHERE id=$1", [target]))
        .rows[0].sales_state,
    ).toBe("closed");
    const reviewed = await plan(revoke(pilot.id));
    expect(reviewed.plan).toMatchObject({
      command: "revoke",
      claimSource: "self_serve",
      roomTypeMappingIds: [expect.any(String)],
      salesOpenTargetIds: [],
    });
    await expect(applyChannexHandover(db, revoke(pilot.id), "0".repeat(64))).rejects.toThrow(
      "plan_changed",
    );
    expect(await applyChannexHandover(db, revoke(pilot.id), reviewed.planSha256)).toMatchObject({
      replayed: false,
    });
    // The reviewed plan applies once; running it again reports the recorded result.
    expect(await applyChannexHandover(db, revoke(pilot.id), reviewed.planSha256)).toMatchObject({
      replayed: true,
    });
    const after = await state(pilot.id);
    expect(after).toMatchObject({
      claim: "released",
      source: "self_serve",
      connection: "disconnected",
      external: null,
    });
    // Never handed over, so it never says so.
    expect(after.metadata).not.toHaveProperty("channexHandover");
    expect(
      (
        await db.query("SELECT status FROM pms.channel_room_type_mappings WHERE property_id=$1", [
          pilot.id,
        ])
      ).rows,
    ).toEqual([{ status: "disabled" }]);
    // The finished set-up shows it was revoked, at the step it reached (0583).
    expect(
      (
        await db.query(
          `SELECT status, failure_code AS code FROM pms.channex_self_serve_setups WHERE property_id=$1`,
          [pilot.id],
        )
      ).rows[0],
    ).toEqual({ status: "stopped", code: "revoked" });
    expect(
      (
        await db.query(
          "SELECT action FROM platform.product_audit_events WHERE target_resource_id=$1 OR property_id=$2::uuid",
          [pilot.id, pilot.id],
        )
      ).rows.map((row) => row.action),
    ).toContain("pms.channex.self_serve.revoked");
    // Nothing of any other hotel moved.
    expect(await state(handover.id)).toMatchObject({
      claim: "active",
      source: "handover",
      connection: "connected",
      external: handover.external,
    });
    expect(await state(enable.id)).toMatchObject({
      claim: "active",
      source: "enable",
      connection: "connected",
      external: enable.external,
    });
  });

  it("releases only self-serve and handover claims, and only the hotel it names", async () => {
    // An enable claim (Booking Admin's Airbnb import) is not vayada's to release here.
    // (refused on its missing handover marker, before its claim is looked at).
    await expect(plan(revoke(enable.id))).rejects.toThrow(ChannexHandoverRefused);
    // With a handover marker, every claim but handover and self_serve is still refused.
    for (const other of others)
      await expect(plan(revoke(other.id))).rejects.toThrow("handover_claim_missing");
    // A released self-serve claim never comes back through a handover activation.
    const client = await db.connect();
    try {
      await expect(
        planChannexHandover(client, {
          command: "activate",
          propertyId: pilot.id,
          approvalRef: "VAY-2656 pilot rollback test",
          legacyDisabledAt: "2026-12-11T08:00:00.000Z",
          legacyReadbackSha256: "a".repeat(64),
        }),
      ).rejects.toThrow(ChannexHandoverRefused);
    } finally {
      client.release();
    }
    // A released self-serve hotel can't be revoked twice, and a taken-over hotel's plan names only it.
    await expect(plan(revoke(pilot.id))).rejects.toThrow("handover_claim_missing");
    const taken = await plan(revoke(handover.id));
    expect(taken.plan).toMatchObject({ propertyId: handover.id, command: "revoke" });
    expect(taken.plan).not.toHaveProperty("claimSource");
    expect(await state(handover.id)).toMatchObject({ claim: "active", connection: "connected" });
  });
});
