import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { assertSafeTestDatabase } from "./testUtils.js";

// VAY-2108 D3a (0521): worker row security on the 0520 delivery tables and the sales reset.
const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Channex ongoing offer ARI delivery scope", () => {
  const pool = new pg.Pool({ connectionString: url });
  afterAll(() => pool.end());

  it("secures the delivery tables for the worker through the target and the delivery", async () => {
    assertSafeTestDatabase(url!);
    const policies = (
      await pool.query<{ relation: string; name: string; permissive: string; qual: string }>(
        `SELECT schemaname||'.'||tablename AS relation,policyname AS name,permissive,qual
         FROM pg_policies WHERE tablename LIKE 'channex_offer_ari_deliver%' ORDER BY 1,2`,
      )
    ).rows;
    expect(policies.map((row) => [row.relation, row.name, row.permissive])).toEqual([
      ["pms.channex_offer_ari_deliveries", "channex_management_worker_compat", "PERMISSIVE"],
      ["pms.channex_offer_ari_deliveries", "channex_management_worker_scope", "RESTRICTIVE"],
      ["pms.channex_offer_ari_delivery_dates", "channex_management_worker_compat", "PERMISSIVE"],
      ["pms.channex_offer_ari_delivery_dates", "channex_management_worker_scope", "RESTRICTIVE"],
      ["pms.channex_offer_ari_delivery_receipts", "channex_management_worker_compat", "PERMISSIVE"],
      ["pms.channex_offer_ari_delivery_receipts", "channex_management_worker_scope", "RESTRICTIVE"],
    ]);
    const scopes = Object.fromEntries(
      policies.filter((row) => row.name.endsWith("_scope")).map((row) => [row.relation, row.qual]),
    );
    expect(scopes["pms.channex_offer_ari_deliveries"]).toContain(
      "channex_management_worker_source('target'::text, (target_id)::text)",
    );
    for (const relation of [
      "pms.channex_offer_ari_delivery_dates",
      "pms.channex_offer_ari_delivery_receipts",
    ])
      expect(scopes[relation]).toContain(
        "channex_management_worker_delivery_source('delivery'::text, (delivery_id)::text)",
      );
    const rls = (
      await pool.query<{ relation: string; enabled: boolean }>(
        `SELECT n.nspname||'.'||c.relname AS relation,c.relrowsecurity AS enabled FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE c.relkind='r' AND c.relname LIKE 'channex_offer_ari_deliver%'`,
      )
    ).rows;
    expect(rls).toHaveLength(3);
    expect(rls.every((row) => row.enabled)).toBe(true);
    // Any other login passes the helper without reading worker tables; malformed input is false.
    const helper = (kind: string, resource: string | null) =>
      pool
        .query<{
          ok: boolean;
        }>("SELECT platform.channex_management_worker_delivery_source($1,$2) AS ok", [
          kind,
          resource,
        ])
        .then((result) => result.rows[0]!.ok);
    expect(await helper("delivery", randomUUID())).toBe(true);
    expect(await helper("other", null)).toBe(true);
    const definition = (
      await pool.query<{ src: string }>(
        "SELECT prosrc AS src FROM pg_proc WHERE proname='channex_management_worker_delivery_source'",
      )
    ).rows[0]!.src;
    expect(definition).toContain("current_user <> 'vayada_next_channex_management_worker'");
    expect(definition).toContain("FROM pms.channex_offer_ari_deliveries WHERE id = resource::uuid");
  });

  it("closes sales whenever the active version moves", async () => {
    assertSafeTestDatabase(url!);
    const property = randomUUID(),
      connection = randomUUID(),
      room = randomUUID(),
      externalProperty = randomUUID();
    await pool.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$1::text,'Sales reset')",
      [property],
    );
    await pool.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Room')", [
      room,
      property,
    ]);
    await pool.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','repair')`,
      [property, externalProperty],
    );
    await pool.query(
      `INSERT INTO pms.channel_connections(id,property_id,provider,connection_status,external_property_id)
       VALUES($1,$2,'channex','connected',$3)`,
      [connection, property, externalProperty],
    );
    const generation = (
      await pool.query("SELECT binding_generation FROM pms.channel_connections WHERE id=$1", [
        connection,
      ])
    ).rows[0].binding_generation as string;
    const target = (
      await pool.query(
        "INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id) VALUES($1,$2,$3,'offer') RETURNING id::text",
        [property, connection, room],
      )
    ).rows[0].id as string;
    const seal = async () => {
      const intent = (
        await pool.query(
          `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
           VALUES($1,$2,'{"currency":"EUR"}') RETURNING id,version`,
          [target, randomUUID()],
        )
      ).rows[0];
      await pool.query(
        `INSERT INTO pms.channex_offer_target_versions
           (target_id,version,intent_id,binding_generation,external_property_id,external_room_type_id,
            external_rate_plan_id,configuration,readback_evidence)
         VALUES($1,$2,$3,$4,$5,$6,$7,'{"currency":"EUR"}','{"verified":true}')`,
        [target, intent.version, intent.id, generation, externalProperty, room, randomUUID()],
      );
      // Sealing the version marks the intent sealed (0314), so the next intent may be pending.
      return intent.version as string;
    };
    const state = async () =>
      (
        await pool.query<{ sales_state: string; changed: boolean; active: string | null }>(
          `SELECT sales_state,sales_state_changed_at IS NOT NULL AS changed,active_version::text AS active
           FROM pms.channex_offer_targets WHERE id=$1`,
          [target],
        )
      ).rows[0];
    const first = await seal();
    await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
      target,
      first,
    ]);
    expect(await state()).toMatchObject({ sales_state: "closed", active: first });
    await pool.query(
      "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE id=$1",
      [target],
    );
    expect(await state()).toMatchObject({ sales_state: "open", changed: true });
    // A no-op update of the pointer keeps the state; a move closes it.
    await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
      target,
      first,
    ]);
    expect(await state()).toMatchObject({ sales_state: "open" });
    const second = await seal();
    await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
      target,
      second,
    ]);
    expect(await state()).toMatchObject({ sales_state: "closed", changed: true, active: second });
  });

  it("keeps sales only for an exact meals update of the same rate (VAY-2675, 0587)", async () => {
    assertSafeTestDatabase(url!);
    const live = {
      currency: "EUR",
      meal_type: "room_only",
      sell_mode: "per_person",
      options: [{ occupancy: 2, is_primary: true }],
    };
    /** A live rate, open, on its first version; `move` makes the next version and says what sales became. */
    const liveRate = async () => {
      const property = randomUUID(),
        connection = randomUUID(),
        room = randomUUID(),
        externalProperty = randomUUID(),
        externalRoom = randomUUID(),
        externalRate = randomUUID();
      await pool.query(
        "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1::uuid,$1::text,'Meals update')",
        [property],
      );
      await pool.query("INSERT INTO pms.room_types(id,property_id,name) VALUES($1,$2,'Room')", [
        room,
        property,
      ]);
      await pool.query(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
         VALUES($1,'channex',$2,'active','repair')`,
        [property, externalProperty],
      );
      await pool.query(
        `INSERT INTO pms.channel_connections(id,property_id,provider,connection_status,external_property_id)
         VALUES($1,$2,'channex','connected',$3)`,
        [connection, property, externalProperty],
      );
      const generation = (
        await pool.query("SELECT binding_generation FROM pms.channel_connections WHERE id=$1", [
          connection,
        ])
      ).rows[0].binding_generation as string;
      const target = (
        await pool.query(
          "INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id) VALUES($1,$2,$3,'offer') RETURNING id::text",
          [property, connection, room],
        )
      ).rows[0].id as string;
      const seal = async (
        proposal: Record<string, unknown>,
        configuration: Record<string, unknown>,
        identity: { rate?: string; room?: string } = {},
      ) => {
        const intent = (
          await pool.query(
            `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
             VALUES($1,$2,$3::jsonb) RETURNING id,version::text AS version`,
            [target, randomUUID(), JSON.stringify(proposal)],
          )
        ).rows[0];
        await pool.query(
          `INSERT INTO pms.channex_offer_target_versions
             (target_id,version,intent_id,binding_generation,external_property_id,external_room_type_id,
              external_rate_plan_id,configuration,readback_evidence)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'{"verified":true}')`,
          [
            target,
            intent.version,
            intent.id,
            generation,
            externalProperty,
            identity.room ?? externalRoom,
            identity.rate ?? externalRate,
            JSON.stringify(configuration),
          ],
        );
        return intent.version as string;
      };
      const first = await seal({ currency: "EUR" }, live);
      await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
        target,
        first,
      ]);
      await pool.query(
        "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at='2026-12-01T00:00:00Z' WHERE id=$1",
        [target],
      );
      const move = async (
        proposal: Record<string, unknown>,
        configuration: Record<string, unknown>,
        identity: { rate?: string; room?: string } = {},
      ) => {
        const next = await seal(proposal, configuration, identity);
        await pool.query("UPDATE pms.channex_offer_targets SET active_version=$2 WHERE id=$1", [
          target,
          next,
        ]);
        return (
          await pool.query<{ sales: string; changedAt: string }>(
            `SELECT sales_state AS sales,to_char(sales_state_changed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS "changedAt"
             FROM pms.channex_offer_targets WHERE id=$1`,
            [target],
          )
        ).rows[0];
      };
      const closeSales = () =>
        pool.query("UPDATE pms.channex_offer_targets SET sales_state='closed' WHERE id=$1", [
          target,
        ]);
      return { first: Number(first), move, closeSales };
    };
    const breakfast = { ...live, meal_type: "breakfast" };
    const update = (first: number) => ({ kind: "meals_update", expectedActiveVersion: first });

    // The one move that keeps sales: same rate, room and binding, a meals update made for this move, meals only.
    const exact = await liveRate();
    expect(await exact.move(update(exact.first), breakfast)).toEqual({
      sales: "open",
      changedAt: "2026-12-01",
    });
    // Keeps means keeps: a rate whose sales were closed stays closed through the same exact move.
    const closedRate = await liveRate();
    await closedRate.closeSales();
    expect(await closedRate.move(update(closedRate.first), breakfast)).toMatchObject({
      sales: "closed",
    });
    // A new rate still closes, even marked as a meals update.
    const newRate = await liveRate();
    expect(
      await newRate.move(update(newRate.first), breakfast, { rate: randomUUID() }),
    ).toMatchObject({ sales: "closed" });
    // So does another Channex room, a change besides the meals, no change of meals, an unmarked version, and a
    // meals update made for another version.
    const otherRoom = await liveRate();
    expect(
      await otherRoom.move(update(otherRoom.first), breakfast, { room: randomUUID() }),
    ).toMatchObject({ sales: "closed" });
    const currency = await liveRate();
    expect(
      await currency.move(update(currency.first), { ...breakfast, currency: "USD" }),
    ).toMatchObject({ sales: "closed" });
    const sameMeals = await liveRate();
    expect(await sameMeals.move(update(sameMeals.first), live)).toMatchObject({ sales: "closed" });
    const unmarked = await liveRate();
    expect(await unmarked.move({ currency: "EUR" }, breakfast)).toMatchObject({ sales: "closed" });
    const otherVersion = await liveRate();
    expect(await otherVersion.move(update(otherVersion.first + 1), breakfast)).toMatchObject({
      sales: "closed",
    });
  });
});
