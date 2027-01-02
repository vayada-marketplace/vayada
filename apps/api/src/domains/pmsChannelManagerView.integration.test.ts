import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { readChannelManagerView } from "./pmsChannelManagerView.js";
import { listChannelSettingUpOffers, listChannelSoldOffers } from "./pmsChannelSoldOffers.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");
const P = "26061000-0000-4000-8000-000000000001";
const UNCONNECTED = "26061000-0000-4000-8000-000000000002";
const PROPERTIES = [P, UNCONNECTED];

describe.skipIf(!url)("Channel manager view (VAY-2606)", () => {
  const db = new pg.Pool({ connectionString: url });
  let connectionId = "";
  const rooms: Record<string, string> = {};

  async function clear() {
    const ids = `'${PROPERTIES.join("','")}'`;
    await db.query(`BEGIN; SET LOCAL session_replication_role=replica;
      DELETE FROM pms.channex_self_serve_channels WHERE property_id IN (${ids});
      DELETE FROM pms.channex_self_serve_setups WHERE property_id IN (${ids});
      DELETE FROM pms.channel_operational_alerts WHERE property_id IN (${ids});
      DELETE FROM platform.jobs WHERE property_id IN (${ids});
      DELETE FROM pms.operational_booking_assignments WHERE property_id IN (${ids});
      DELETE FROM booking.guest_bookings WHERE property_id IN (${ids});
      DELETE FROM pms.channex_offer_ari_delivery_dates WHERE delivery_id IN (SELECT id FROM pms.channex_offer_ari_deliveries WHERE target_id IN (SELECT id FROM pms.channex_offer_targets WHERE property_id IN (${ids})));
      DELETE FROM pms.channex_offer_ari_deliveries WHERE target_id IN (SELECT id FROM pms.channex_offer_targets WHERE property_id IN (${ids}));
      DELETE FROM pms.channex_offer_ari_attempts WHERE target_id IN (SELECT id FROM pms.channex_offer_targets WHERE property_id IN (${ids}));
      DELETE FROM pms.channex_offer_target_versions WHERE target_id IN (SELECT id FROM pms.channex_offer_targets WHERE property_id IN (${ids}));
      DELETE FROM pms.channex_offer_target_intents WHERE target_id IN (SELECT id FROM pms.channex_offer_targets WHERE property_id IN (${ids}));
      DELETE FROM pms.channex_offer_targets WHERE property_id IN (${ids});
      DELETE FROM pms.channel_sync_status WHERE property_id IN (${ids});
      DELETE FROM pms.inventory_days WHERE property_id IN (${ids});
      DELETE FROM pms.pricing_v2_rooms WHERE property_id IN (${ids});
      DELETE FROM pms.pricing_v2_revisions WHERE property_id IN (${ids});
      DELETE FROM pms.pricing_v2_heads WHERE property_id IN (${ids});
      DELETE FROM pms.channel_room_type_mappings WHERE property_id IN (${ids});
      DELETE FROM pms.room_types WHERE property_id IN (${ids});
      DELETE FROM pms.channel_connections WHERE property_id IN (${ids});
      DELETE FROM pms.channel_binding_claims WHERE property_id IN (${ids});
      DELETE FROM hotel_catalog.properties WHERE id IN (${ids});
      COMMIT`);
  }

  async function offer(
    room: string,
    offerId: string,
    configuration: Record<string, unknown>,
    sales: "open" | "closed",
    activate = true,
  ) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const target = (
        await client.query<{ id: string }>(
          "INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id) VALUES($1,$2,$3,$4) RETURNING id::text",
          [P, connectionId, rooms[room], offerId],
        )
      ).rows[0]!.id;
      const intent = (
        await client.query<{ id: string }>(
          `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
           VALUES($1,$2,'{"offerId":"vay2606"}') RETURNING id::text`,
          [target, `vay2606-${offerId}`],
        )
      ).rows[0]!.id;
      await client.query(
        `INSERT INTO pms.channex_offer_target_versions(target_id,version,intent_id,binding_generation,
           external_property_id,external_room_type_id,external_rate_plan_id,configuration,readback_evidence)
         SELECT $1,1,$2,binding_generation,external_property_id,$3,$4,$5::jsonb,'{"verified":true}'
         FROM pms.channel_connections WHERE id=$6`,
        [
          target,
          intent,
          `cx-${room}`,
          `cx-rate-${offerId}`,
          JSON.stringify(configuration),
          connectionId,
        ],
      );
      if (activate)
        await client.query("UPDATE pms.channex_offer_targets SET active_version=1 WHERE id=$1", [
          target,
        ]);
      await client.query("COMMIT");
      if (sales === "open")
        await db.query(
          "UPDATE pms.channex_offer_targets SET sales_state='open',sales_state_changed_at=now() WHERE id=$1",
          [target],
        );
      return target;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function nights(room: string, status: "open" | "closed", from: number, count: number) {
    const client = await db.connect();
    try {
      await client.query("BEGIN; SET LOCAL session_replication_role=replica");
      await client.query(
        `INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count,status,calendar_revision,effective_sellable_limit_count,inventory_revision,generated_sellable_limit_count,generated_source_revision,channel_source_revision,manual_source_revision,block_source_revision,booking_source_revision)
         SELECT $1,$2,current_date+day,2,CASE WHEN $3='closed' THEN 0 ELSE 2 END,$3,1,2,1,2,1,0,0,0,0
         FROM generate_series($4::int,$4::int+$5::int-1) day`,
        [P, rooms[room], status, from, count],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function pull(status: "succeeded" | "failed", minutesAgo: number) {
    await db.query(
      `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,tenant_scope,property_id,resource_product,resource_type,resource_id,payload,finished_at)
       VALUES($1,'pms.channex.webhooks','channex.pull-booking-feed',$2,'property',$3,'pms','channel_connection',$4,'{}'::jsonb,now()-($5::int*interval '1 minute'))`,
      [`vay2606-pull-${status}-${minutesAgo}`, status, P, connectionId, minutesAgo],
    );
  }

  // Synthetic stored publications, not publication commands: in replica mode, without the actor's user row and
  // the completeness triggers.
  const replica = async (sql: string, values: unknown[]) => {
    const client = await db.connect();
    try {
      await client.query("BEGIN; SET LOCAL session_replication_role=replica");
      await client.query(sql, values);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
  /** Publishes these rooms only, with these offers. */
  const publish = async (revision: number, offers: Record<string, Record<string, unknown>[]>) => {
    await replica(
      `INSERT INTO pms.pricing_v2_revisions(property_id,revision,room_count,currency,source_revisions,
         owner_references,request_id,request_hash,actor_user_id)
       VALUES($1,$2,$3,'EUR','{}','{}',$4,$5,gen_random_uuid())`,
      [P, revision, Object.keys(offers).length, `published-${revision}`, "a".repeat(64)],
    );
    for (const room of Object.keys(offers))
      await replica(
        `INSERT INTO pms.pricing_v2_rooms(property_id,revision,room_type_id,currency,configuration)
         VALUES($1,$2,$3,'EUR',$4)`,
        [
          P,
          revision,
          rooms[room],
          JSON.stringify({
            version: "pricing.v2",
            propertyId: P,
            roomTypeId: rooms[room],
            currency: "EUR",
            revision,
            capacity: { adults: 2, total: 4, children: 2 },
            offers: offers[room],
          }),
        ],
      );
  };
  const reasons = async () =>
    Object.fromEntries(
      (await readChannelManagerView(db, P)).rooms.map((room) => [
        room.roomTypeName,
        [room.selling, room.notSellingReason],
      ]),
    );
  const unpublish = async () => {
    await replica("DELETE FROM pms.pricing_v2_rooms WHERE property_id=$1", [P]);
    await replica("DELETE FROM pms.pricing_v2_revisions WHERE property_id=$1", [P]);
    await replica("DELETE FROM pms.pricing_v2_heads WHERE property_id=$1", [P]);
  };

  beforeAll(async () => {
    await clear();
    for (const [id, name] of [
      [P, "Alpenrose test"],
      [UNCONNECTED, "Not connected test"],
    ])
      await db.query(
        "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1,$2,$3)",
        [id, `vay2606-${id.slice(-1)}`, name],
      );
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex','provider-2606','active','repair')`,
      [P],
    );
    connectionId = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.channel_connections(property_id,provider,external_property_id,connection_status)
         VALUES($1,'channex','provider-2606','connected') RETURNING id::text`,
        [P],
      )
    ).rows[0]!.id;
    for (const [key, name, sort] of [
      ["garden", "Garden Room", 1],
      ["loft", "Lake Loft", 2],
      ["suite", "Alpine Suite", 0],
      ["unsold", "Unsold Room", 3],
    ] as const) {
      rooms[key] = (
        await db.query<{ id: string }>(
          `INSERT INTO pms.room_types(property_id,name,currency,base_rate_amount,sort_order)
           VALUES($1,$2,'EUR',100,$3) RETURNING id::text`,
          [P, name, sort],
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id)
         VALUES($1,$2,$3,$4)`,
        [P, connectionId, rooms[key], `cx-${key}`],
      );
    }
    const roomOnly = (max: number) => ({
      sell_mode: "per_person",
      meal_type: "room_only",
      options: Array.from({ length: max }, (_, index) => ({
        occupancy: index + 1,
        is_primary: index + 1 === max,
      })),
    });
    await offer("garden", "garden-flex", roomOnly(2), "open");
    await offer("loft", "loft-flex", roomOnly(4), "open");
    await offer("suite", "suite-breakfast", { ...roomOnly(2), meal_type: "breakfast" }, "closed");
    // Never activated: Booking.com and Airbnb don't sell it.
    await offer("unsold", "unsold-flex", roomOnly(2), "open", false);
    await nights("garden", "open", 1, 5);
    await nights("suite", "open", 1, 5);
    // The loft's only nights are closed, or more than a year away.
    await nights("loft", "closed", 1, 5);
    await nights("loft", "open", 400, 3);
  });

  afterAll(async () => {
    await clear();
    await db.end();
  });

  // VAY-2694: what the question before a save that closes an offer goes by; stored state only.
  it("lists the offers on sale on Booking.com and Airbnb, without asking Channex", async () => {
    const all = () => listChannelSoldOffers(db, P);
    const sold = async () =>
      (await all()).map(({ roomTypeId, offerId }) => ({ roomTypeId, offerId }));
    // What each rate in Channex is made for; these rates' configuration has no currency.
    expect((await all()).find((offer) => offer.offerId === "loft-flex")).toEqual({
      roomTypeId: rooms.loft,
      offerId: "loft-flex",
      meals: "room_only",
      currency: null,
      maxAdults: 4,
    });
    // Open on the current connection: garden and loft (its nights don't matter here). The suite's sales are
    // closed, and the unsold room's rate was never activated.
    expect(await sold()).toEqual(
      [
        { roomTypeId: rooms.garden, offerId: "garden-flex" },
        { roomTypeId: rooms.loft, offerId: "loft-flex" },
      ].sort((a, b) => (a.roomTypeId < b.roomTypeId ? -1 : 1)),
    );
    expect(await listChannelSoldOffers(db, UNCONNECTED)).toEqual([]);
    // VAY-2709: a rate still being set up: never active, its intent pending. The unsold room's rate has a
    // version already (its intent is sealed), so it isn't one.
    expect(await listChannelSettingUpOffers(db, P)).toEqual([]);
    const target = (
      await db.query<{ id: string }>(
        "INSERT INTO pms.channex_offer_targets(property_id,connection_id,room_type_id,offer_id) VALUES($1,$2,$3,'unsold-new') RETURNING id::text",
        [P, connectionId, rooms.unsold],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO pms.channex_offer_target_intents(target_id,operation_key,proposal)
       VALUES($1,'vay2709-new','{"offerId":"vay2709"}')`,
      [target],
    );
    expect(await listChannelSettingUpOffers(db, P)).toEqual([
      { roomTypeId: rooms.unsold, offerId: "unsold-new" },
    ]);
    expect(await listChannelSettingUpOffers(db, UNCONNECTED)).toEqual([]);
    await db.query(
      "UPDATE pms.channex_offer_target_intents SET status='failed' WHERE target_id=$1",
      [target],
    );
    expect(await listChannelSettingUpOffers(db, P)).toEqual([]);

    // A degraded connection still sells (its jobs keep running); a disconnected one, or rates made on an
    // older binding of it, don't.
    const connection = await db.query<{ binding: string }>(
      "SELECT binding_generation::text AS binding FROM pms.channel_connections WHERE id=$1",
      [connectionId],
    );
    const binding = connection.rows[0]!.binding;
    try {
      await db.query(
        "UPDATE pms.channel_connections SET connection_status='degraded' WHERE id=$1",
        [connectionId],
      );
      expect(await sold()).toHaveLength(2);
      await db.query(
        "UPDATE pms.channel_connections SET connection_status='disconnected' WHERE id=$1",
        [connectionId],
      );
      expect(await sold()).toEqual([]);
      await db.query(
        `UPDATE pms.channel_connections SET connection_status='connected',
           binding_generation=gen_random_uuid() WHERE id=$1`,
        [connectionId],
      );
      expect(await sold()).toEqual([]);
    } finally {
      await db.query(
        `UPDATE pms.channel_connections SET connection_status='connected', binding_generation=$2::uuid
          WHERE id=$1`,
        [connectionId, binding],
      );
    }

    // A room type switched off sells nothing.
    await db.query("UPDATE pms.room_types SET active=false WHERE id=$1", [rooms.loft]);
    try {
      expect(await sold()).toEqual([{ roomTypeId: rooms.garden, offerId: "garden-flex" }]);
    } finally {
      await db.query("UPDATE pms.room_types SET active=true WHERE id=$1", [rooms.loft]);
    }

    // A self-serve hotel's rates are open from its set-up on: they sell only once one of its channels does.
    // Without the owner's user row: the foreign keys don't fire in replica mode.
    const owner = "26061000-0000-4000-8000-0000000000f1";
    try {
      await replica(
        // A finished set-up: its rules want the jobs and the claim it went through.
        `INSERT INTO pms.channex_self_serve_setups(property_id,step,status,started_by,enable_job_id,
           provision_job_id,claim_id,sales_opened_at)
         VALUES($1,'ready','done',$2,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),now())`,
        [P, owner],
      );
      expect(await sold()).toEqual([]);
      await replica(
        `INSERT INTO pms.channex_self_serve_channels(property_id,ota,phase,selling,ota_property_id,
           channex_channel_id,rooms_read_at,live_since,connected_by)
         VALUES($1,'booking_com','paused',false,$3,gen_random_uuid(),now(),now(),$2)`,
        [P, owner, String(100_000_000 + Math.floor(Math.random() * 899_999_999))],
      );
      expect(await sold()).toEqual([]);
      await db.query(
        "UPDATE pms.channex_self_serve_channels SET phase='live',selling=true WHERE property_id=$1",
        [P],
      );
      expect(await sold()).toHaveLength(2);
      // What Channex has of the matches says which offers the channel carries.
      await db.query(
        `UPDATE pms.channex_self_serve_channels SET applied=(
           SELECT jsonb_build_object('markupPercent','0','rooms',jsonb_build_array(jsonb_build_object(
             'externalRoomId','r1','roomTypeId',room_type_id::text,'rates',jsonb_build_array(
               jsonb_build_object('externalRateId','a','offerId',id::text)))))
             FROM pms.channex_offer_targets WHERE property_id=$1 AND offer_id='garden-flex')
         WHERE property_id=$1`,
        [P],
      );
      expect(await sold()).toEqual([{ roomTypeId: rooms.garden, offerId: "garden-flex" }]);
    } finally {
      await replica("DELETE FROM pms.channex_self_serve_channels WHERE property_id=$1", [P]);
      await replica("DELETE FROM pms.channex_self_serve_setups WHERE property_id=$1", [P]);
    }
  });

  it("shows the offers Booking.com and Airbnb sell, and why one isn't selling", async () => {
    const view = await readChannelManagerView(db, P);
    expect(view.connection).toEqual({ status: "connected" });
    expect(view.channels).toEqual({ status: "unavailable" });
    expect(
      view.rooms.map(({ roomTypeName, mealPlan, maxGuests, selling, notSellingReason }) => ({
        roomTypeName,
        mealPlan,
        maxGuests,
        selling,
        notSellingReason,
      })),
    ).toEqual([
      {
        roomTypeName: "Alpine Suite",
        mealPlan: "breakfast",
        maxGuests: 2,
        selling: false,
        notSellingReason: "sales_closed",
      },
      {
        roomTypeName: "Garden Room",
        mealPlan: "room_only",
        maxGuests: 2,
        selling: true,
        notSellingReason: null,
      },
      {
        roomTypeName: "Lake Loft",
        mealPlan: "room_only",
        maxGuests: 4,
        selling: false,
        notSellingReason: "no_open_nights",
      },
    ]);
  });

  it("shows an offer switched off in Rooms & Rates as not selling, from the current published prices (VAY-2705)", async () => {
    const sold = () => listChannelSoldOffers(db, P);
    const soldBefore = await sold();
    const before = {
      "Alpine Suite": [false, "sales_closed"],
      "Garden Room": [true, null],
      "Lake Loft": [false, "no_open_nights"],
    };
    expect(await reasons()).toEqual(before);
    try {
      await replica("INSERT INTO pms.pricing_v2_heads(property_id,revision) VALUES($1,1)", [P]);
      await publish(1, {
        // Switched off, its rate open for sale; the room's other offer stays on.
        garden: [{ id: "garden-flex", sale: "not_sold" }, { id: "garden-nonref" }],
        // Sold on channels only: still on sale there.
        loft: [{ id: "loft-flex", sale: "channels_only" }],
        // Switched off, but vayada never opened its sales: that comes first.
        suite: [{ id: "suite-breakfast", sale: "not_sold" }, { id: "suite-room-only" }],
      });
      await publish(2, {
        garden: [{ id: "garden-flex" }, { id: "garden-nonref", sale: "not_sold" }],
        loft: [{ id: "loft-flex" }],
        suite: [{ id: "suite-breakfast" }],
      });
      expect(await reasons()).toEqual({ ...before, "Garden Room": [false, "switched_off"] });
      // The price editor decides by the prices it saves (VAY-2694, VAY-2710): the sold offers stay as they are.
      expect(await sold()).toEqual(soldBefore);
      // Only the current publication counts: turned on again in revision 2.
      await replica("UPDATE pms.pricing_v2_heads SET revision=2 WHERE property_id=$1", [P]);
      expect(await reasons()).toEqual(before);
    } finally {
      await unpublish();
    }
    expect(await reasons()).toEqual(before);
  });

  it("shows a rate removed from Rooms & Rates, or closed by the price sync on every night, as not selling (VAY-2711)", async () => {
    const garden = (
      await db.query<{ id: string; binding: string; external: string }>(
        `SELECT target.id::text AS id, version.binding_generation::text AS binding,
                version.external_property_id AS external
         FROM pms.channex_offer_targets target
         JOIN pms.channex_offer_target_versions version
           ON version.target_id = target.id AND version.version = target.active_version
         WHERE target.property_id = $1 AND target.offer_id = 'garden-flex'`,
        [P],
      )
    ).rows[0]!;
    // One send of the garden rate, closed or open, for these nights from today (UTC: the hotel has no location):
    // settled as Channex confirmed it, unverified or refused, or released (provably not sent).
    const send = (
      from: number,
      through: number,
      stopSell: boolean,
      basis:
        | "finished_task_fifo"
        | "unverified"
        | "provider_rejected"
        | "released" = "finished_task_fifo",
    ) =>
      replica(
        `WITH delivery AS (
           INSERT INTO pms.channex_offer_ari_deliveries(target_id,version,binding_generation,external_property_id,
             external_room_type_id,external_rate_plan_id,job_attempt_id,worker_id,request_body,state,
             reconciliation_evidence)
           VALUES($1,1,$2::uuid,$3,'cx-garden','cx-rate-garden-flex',gen_random_uuid(),'vay2711','{"values":[{}]}',
             CASE WHEN $4 = 'released' THEN 'released' ELSE 'reconciled' END,
             CASE WHEN $4 = 'released' THEN '{}'::jsonb ELSE jsonb_build_object('completionBasis',$4::text) END)
           RETURNING id)
         INSERT INTO pms.channex_offer_ari_delivery_dates(delivery_id,service_date,binding_generation,
           external_property_id,external_rate_plan_id,delivered_at,value,value_sha256)
         SELECT delivery.id, night::date, $2::uuid, $3, 'cx-rate-garden-flex', clock_timestamp(),
           jsonb_build_object('date', night::date, 'stop_sell', $7::boolean), repeat('b', 64)
         FROM delivery, generate_series((now() AT TIME ZONE 'UTC')::date + $5::int,
           (now() AT TIME ZONE 'UTC')::date + $6::int, interval '1 day') night`,
        [garden.id, garden.binding, garden.external, basis, from, through, stopSell],
      );
    const sold = () => listChannelSoldOffers(db, P);
    const soldBefore = await sold();
    const before = {
      "Alpine Suite": [false, "sales_closed"],
      "Garden Room": [true, null],
      "Lake Loft": [false, "no_open_nights"],
    };
    const closed = { ...before, "Garden Room": [false, "closed_by_sync"] };
    expect(await reasons()).toEqual(before);
    try {
      // Before the first publication the sync sends nothing: nothing is removed.
      await replica("INSERT INTO pms.pricing_v2_heads(property_id,revision) VALUES($1,1)", [P]);
      expect(await reasons()).toEqual(before);
      await publish(1, {
        // Its flexible rate deleted (or an extra switched off); the room's other offer stays.
        garden: [{ id: "garden-nonref" }],
        suite: [{ id: "suite-breakfast" }],
        // The loft isn't published at all.
      });
      expect(await reasons()).toEqual({
        ...before,
        "Garden Room": [false, "offer_removed"],
        "Lake Loft": [false, "offer_removed"],
      });
      await publish(2, {
        garden: [{ id: "garden-flex" }, { id: "garden-nonref" }],
        loft: [{ id: "loft-flex" }],
        suite: [{ id: "suite-breakfast" }],
      });
      await replica("UPDATE pms.pricing_v2_heads SET revision=2 WHERE property_id=$1", [P]);
      expect(await reasons()).toEqual(before);

      // A closure Channex refused wasn't sent.
      await send(0, 364, true, "provider_rejected");
      expect(await reasons()).toEqual(before);
      // Every night but one closed: unknown, the last one may still sell.
      await send(0, 363, true);
      expect(await reasons()).toEqual(before);
      // Nor does a closure count that Channex never confirmed (a 503, a timeout): the sync sends it again.
      await send(364, 364, true, "unverified");
      expect(await reasons()).toEqual(before);
      await send(364, 364, true);
      expect(await reasons()).toEqual(closed);
      // Nights after the next 12 months don't count.
      await send(365, 400, false);
      expect(await reasons()).toEqual(closed);
      // One night opened again sells.
      await send(200, 200, false);
      expect(await reasons()).toEqual(before);
      await send(200, 200, true);
      expect(await reasons()).toEqual(closed);
      // A newer send that may have opened a night leaves it unknown, whether unverified or released.
      await send(100, 100, false, "unverified");
      expect(await reasons()).toEqual(before);
      await send(100, 100, true);
      expect(await reasons()).toEqual(closed);
      await send(50, 50, false, "released");
      expect(await reasons()).toEqual(before);
      await send(50, 50, true);
      expect(await reasons()).toEqual(closed);
      // Removed comes first, as the sync's reason.
      await replica("UPDATE pms.pricing_v2_heads SET revision=1 WHERE property_id=$1", [P]);
      expect((await reasons())["Garden Room"]).toEqual([false, "offer_removed"]);
      await replica("UPDATE pms.pricing_v2_heads SET revision=2 WHERE property_id=$1", [P]);
      // A newer first upload of the rate (VAY-2108) leaves the closing sends behind: unknown.
      await replica(
        `INSERT INTO pms.channex_offer_ari_attempts(creation_attempt_id,target_id,intent_id,version,
           binding_generation,external_property_id,external_room_type_id,external_rate_plan_id,job_attempt_id,
           worker_id,service_date,request_body,state)
         VALUES(gen_random_uuid(),$1,gen_random_uuid(),1,$2::uuid,$3,'cx-garden','cx-rate-garden-flex',
           gen_random_uuid(),'vay2711',(now() AT TIME ZONE 'UTC')::date,'{"values":[{}]}','released')`,
        [garden.id, garden.binding, garden.external],
      );
      expect(await reasons()).toEqual(before);
      // The price editor decides by the prices it saves (VAY-2694, VAY-2710): the sold offers stay as they are.
      expect(await sold()).toEqual(soldBefore);
    } finally {
      await replica(
        `DELETE FROM pms.channex_offer_ari_delivery_dates WHERE delivery_id IN
           (SELECT id FROM pms.channex_offer_ari_deliveries WHERE target_id=$1)`,
        [garden.id],
      );
      await replica("DELETE FROM pms.channex_offer_ari_deliveries WHERE target_id=$1", [garden.id]);
      await replica("DELETE FROM pms.channex_offer_ari_attempts WHERE target_id=$1", [garden.id]);
      await unpublish();
    }
    expect(await reasons()).toEqual(before);
  });

  it("reads the price sync, the booking pull's own runs and the newest booking without guest details", async () => {
    expect((await readChannelManagerView(db, P)).sync).toEqual({
      prices: { status: "never", lastSuccessAt: null, retryAt: null, run: null },
      bookings: { status: "never", lastCheckedAt: null, latest: null },
    });

    await db.query(
      `INSERT INTO pms.channel_sync_status(property_id,connection_id,sync_domain,status,last_success_at,retry_after)
       VALUES($1,$2,'ari','failed',now()-interval '20 minutes',now()+interval '10 minutes')`,
      [P, connectionId],
    );
    await pull("succeeded", 15);
    await pull("failed", 5);
    for (const [reference, channel, checkIn, ageMinutes] of [
      ["older", "airbnb", "2026-12-01", 60],
      ["newer", "booking_com", "2026-12-12", 30],
    ] as const) {
      const booking = (
        await db.query<{ id: string }>(
          `INSERT INTO booking.guest_bookings(property_id,public_reference,source_system,source_booking_id,
             lifecycle_status,payment_status,check_in,check_out,adults,children,room_count,currency,
             total_amount,balance_amount,booking_channel,booking_metadata,created_at)
           VALUES($1,$2,'pms',$3,'confirmed','unpaid',$4::date,$4::date+2,2,0,1,'EUR',200,200,$5,
             '{"provider":"channex"}'::jsonb,now()-($6::int*interval '1 minute')) RETURNING id::text`,
          [
            P,
            `CHX-VAY2606-${reference}`,
            `channex:${P}:${reference}`,
            checkIn,
            channel,
            ageMinutes,
          ],
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO pms.operational_booking_assignments
           (property_id, guest_booking_id, room_type_id, position, assignment_status, source, stay_evidence_kind)
         VALUES ($1, $2, $3, 1, 'pending', 'migration', 'summary_only')`,
        [P, booking, rooms.garden],
      );
    }

    const { sync } = await readChannelManagerView(db, P);
    expect(sync.prices).toMatchObject({ status: "retrying", retryAt: expect.any(String) });
    expect(sync.prices.lastSuccessAt).not.toBeNull();
    expect(sync.bookings).toEqual({
      status: "retrying",
      lastCheckedAt: expect.any(String),
      latest: {
        channel: "booking_com",
        roomTypeName: "Garden Room",
        checkIn: "2026-12-12",
        checkOut: "2026-12-14",
      },
    });

    await pull("succeeded", 1);
    expect((await readChannelManagerView(db, P)).sync.bookings.status).toBe("ok");

    // A good run that left some rooms' offers behind (VAY-2108 D3) isn't "nothing goes out".
    await db.query(
      `UPDATE pms.channel_sync_status SET status='degraded',retry_after=NULL,last_error_code='offer_targets_skipped'
       WHERE property_id=$1 AND sync_domain='ari'`,
      [P],
    );
    expect((await readChannelManagerView(db, P)).sync.prices.status).toBe("partial");

    // VAY-2432: a sync Channex refused (a 4xx, or an answer with warnings) says so; others don't.
    for (const [code, refused] of [
      ["provider_rejected", true],
      ["invalid_payload", true],
      ["provider_unavailable", undefined],
    ] as const) {
      await db.query(
        `UPDATE pms.channel_sync_status SET status='failed',retry_after=NULL,last_error_code=$2
         WHERE property_id=$1 AND sync_domain='ari'`,
        [P, code],
      );
      const { prices } = (await readChannelManagerView(db, P)).sync;
      expect(prices.status).toBe("failed");
      expect(prices.refused).toBe(refused);
    }

    // Half an hour without a good pull: the booking check isn't working.
    await db.query(
      "UPDATE platform.jobs SET finished_at=finished_at-interval '1 hour' WHERE property_id=$1",
      [P],
    );
    expect((await readChannelManagerView(db, P)).sync.bookings).toMatchObject({
      status: "failed",
      lastCheckedAt: expect.any(String),
    });
  });

  it("shows the price sync queued or running now, never a restriction-only one (VAY-2625)", async () => {
    const job = (
      key: string,
      status: string,
      payload: Record<string, unknown>,
      minutesAgo: number,
    ) =>
      db.query(
        `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,tenant_scope,property_id,resource_product,
           resource_type,resource_id,payload,created_at,finished_at,locked_at,locked_by)
         VALUES($1,'pms.channex.management','channex.sync_ari',$2,'property',$3::uuid,'pms','channex_connection',$3::text,
           $4::jsonb,now()-($5::int*interval '1 minute'),
           CASE WHEN $2::text = 'succeeded' THEN now() END,
           CASE WHEN $2::text = 'running' THEN now() END,
           CASE WHEN $2::text = 'running' THEN 'vay2625' END)`,
        [`vay2625-${key}`, status, P, JSON.stringify(payload), minutesAgo],
      );
    const sync = { operationType: "sync_ari", commandId: "c", idempotencyKey: "k" };
    try {
      await job("restrictions", "pending", { ...sync, restrictionsOnly: true }, 3);
      await job("done", "succeeded", sync, 10);
      await job("other-queue-type", "pending", { ...sync, operationType: "provision" }, 3);
      await job(
        "recovery",
        "pending",
        { ...sync, recoveryAlertId: "26250000-0000-4000-8000-000000000001" },
        3,
      );
      // Queued 7 hours ago and never picked up: it won't run, so it isn't shown as running.
      await job("unclaimed", "pending", sync, 7 * 60);
      expect((await readChannelManagerView(db, P)).sync.prices.run).toBeNull();

      await job("queued", "pending", sync, 2);
      expect((await readChannelManagerView(db, P)).sync.prices.run).toEqual({
        status: "queued",
        acceptedAt: expect.any(String),
      });
      await job("running", "running", sync, 1);
      expect((await readChannelManagerView(db, P)).sync.prices.run).toMatchObject({
        status: "running",
      });
    } finally {
      await db.query(
        "DELETE FROM platform.jobs WHERE job_key LIKE 'vay2625-%' AND property_id=$1",
        [P],
      );
    }
  });

  it("lists open problems with the hotel's own room name, and leaves closed ones out", async () => {
    const insert = (
      eventType: string,
      impact: Record<string, unknown>,
      resolved: boolean,
      seenDaysAgo: number | null = null,
    ) =>
      db.query(
        `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,problem_key,event_type,impact,first_occurred_at,last_occurred_at,resolved_at,acknowledged_at)
         SELECT $1,id,binding_generation,$2,$3,$4::jsonb,
           now()-COALESCE($7::int,0)*interval '1 day'-interval '1 hour',now()-COALESCE($7::int,0)*interval '1 day',
           CASE WHEN $5 THEN now() END,CASE WHEN $7::int IS NOT NULL THEN now()-$7::int*interval '1 day' END
         FROM pms.channel_connections WHERE id=$6`,
        [
          P,
          `vay2606-${eventType}-${resolved}-${seenDaysAgo}-${impact["dateFrom"]}`,
          eventType,
          JSON.stringify(impact),
          resolved,
          connectionId,
          seenDaysAgo,
        ],
      );
    await insert(
      "booking_not_imported",
      {
        channel: "Airbnb",
        roomTypeId: "cx-garden",
        dateFrom: "2027-03-05",
        dateTo: "2027-03-07",
        reference: "HMVAY2606",
        errorType: "operational_inventory_unavailable",
      },
      false,
    );
    await insert("sync_error", { channel: "BookingCom" }, true);
    // VAY-2749: a booking that was never imported stays listed after its stay.
    await insert(
      "booking_not_imported",
      { channel: "BookingCom", dateFrom: "2026-01-01", dateTo: "2026-01-03" },
      false,
    );
    // VAY-2744: marked as solved (or seen, before): off the page, however recent. A stay that is over: off too.
    await insert("sync_warning", { channel: "BookingCom" }, false, 8);
    await insert("rate_error", { channel: "AirBNB" }, false, 1);
    await insert(
      "rate_error",
      { channel: "BookingCom", dateFrom: "2026-01-01", dateTo: "2026-01-03" },
      false,
    );

    const { problems } = await readChannelManagerView(db, P);
    expect(problems).toEqual([
      expect.objectContaining({ eventType: "booking_not_imported", dateTo: "2026-01-03" }),
      {
        id: expect.any(String),
        eventType: "booking_not_imported",
        channel: "Airbnb",
        roomTypeName: "Garden Room",
        dateFrom: "2027-03-05",
        dateTo: "2027-03-07",
        reference: "HMVAY2606",
        errorType: "operational_inventory_unavailable",
        firstOccurredAt: expect.any(String),
        acknowledgedAt: null,
        recoveryRound: 0,
        recoveryRunning: false,
      },
    ]);
  });

  it("asks Channex for the connected hotel's channels, and still shows the page when that fails", async () => {
    const channels = {
      status: "ok" as const,
      items: [
        {
          ota: "booking_com" as const,
          active: true,
          otaPropertyId: "4417201",
          mappedCount: 3,
          markup: { kind: "rules" as const, rules: [], currency: "EUR" },
        },
      ],
    };
    const readChannels = vi.fn().mockResolvedValue(channels);
    expect((await readChannelManagerView(db, P, { readChannels })).channels).toEqual(channels);
    expect(readChannels).toHaveBeenCalledWith({ externalPropertyId: "provider-2606" });

    const onChannelsUnavailable = vi.fn();
    const failed = await readChannelManagerView(db, P, {
      readChannels: vi.fn().mockRejectedValue(new Error("channex_http_503")),
      onChannelsUnavailable,
    });
    expect(failed.channels).toEqual({ status: "unavailable" });
    expect(failed.rooms).toHaveLength(3);
    expect(onChannelsUnavailable).toHaveBeenCalledWith(new Error("channex_http_503"));

    const notAsked = vi.fn();
    await readChannelManagerView(db, UNCONNECTED, { readChannels: notAsked });
    expect(notAsked).not.toHaveBeenCalled();
  });

  it("shows a hotel without a Channex connection as not connected, with nothing else", async () => {
    expect(await readChannelManagerView(db, UNCONNECTED)).toEqual({
      contractVersion: "pms-channel-manager-view.v1",
      propertyId: UNCONNECTED,
      connection: { status: "disconnected" },
      channels: { status: "unavailable" },
      rooms: [],
      sync: {
        prices: { status: "never", lastSuccessAt: null, retryAt: null },
        bookings: { status: "never", lastCheckedAt: null, latest: null },
      },
      problems: [],
    });
  });
});
