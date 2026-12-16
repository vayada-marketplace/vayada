import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  readSelfServeBookings,
  readSelfServeUnplacedBookingAlerts,
} from "./channexSelfServeBookingsStep.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");

const QUEUE = "pms.channex.webhooks";

describe.skipIf(!url)("VAY-2658 every upcoming booking of a channel is in the PMS", () => {
  const db = new pg.Pool({ connectionString: url });
  const properties: string[] = [];
  afterAll(async () => {
    await db.query("DELETE FROM platform.jobs WHERE property_id = ANY($1::uuid[])", [properties]);
    await db.end();
  });

  /** Minutes around the import: asked at 0, answered at 2. */
  const at0 = Date.parse("2026-12-20T10:00:00.000Z");
  const minute = (minutes: number) => new Date(at0 + minutes * 60_000);
  const hotel = async () => {
    const id = randomUUID();
    const external = randomUUID();
    properties.push(id);
    await db.query(
      `INSERT INTO hotel_catalog.properties(id,public_id,display_name,lifecycle_status)
       VALUES($1::uuid,$1::text,'Bookings step','active')`,
      [id],
    );
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','self_serve')`,
      [id, external],
    );
    const connection = (
      await db.query<{ id: string; generation: string }>(
        `INSERT INTO pms.channel_connections(property_id,provider,connection_status,external_property_id)
         VALUES($1,'channex','connected',$2) RETURNING id::text, binding_generation::text AS generation`,
        [id, external],
      )
    ).rows[0]!;
    const job = async (
      type: string,
      status: string,
      createdAt: Date,
      metadata: Record<string, unknown> = {},
      booking: string = randomUUID(),
      revision: Record<string, unknown> | null = null,
    ) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,tenant_scope,property_id,
             resource_product,resource_type,resource_id,payload,job_metadata,created_at,run_after,
             locked_at,locked_by,finished_at)
           VALUES($1,$2,$3,$4,'property',$5,'pms','channel_booking',$6,$7,$8,$9,'infinity',
             CASE WHEN $4='running' THEN now() END,CASE WHEN $4='running' THEN 'test' END,
             CASE WHEN $4 NOT IN ('pending','running') THEN $9::timestamptz + interval '20 seconds' END)
           RETURNING id::text`,
          [
            randomUUID(),
            QUEUE,
            `channex.${type}`,
            status,
            id,
            booking,
            {
              propertyId: id,
              providerPropertyId: external,
              ...(revision ? { revision: revision["id"], rawPayload: { payload: revision } } : {}),
            },
            metadata,
            createdAt,
          ],
        )
      ).rows[0]!.id;
    const alert = async (impact: Record<string, string | null>, event = "booking_not_imported") =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,
             problem_key,event_type,impact,first_occurred_at,last_occurred_at)
           VALUES($1,$2,$3,$4,$5,$6,now(),now()) RETURNING id::text`,
          [
            id,
            connection.id,
            connection.generation,
            randomUUID().replaceAll("-", "").repeat(2),
            event,
            {
              bookingId: randomUUID(),
              channel: "Booking.com",
              reference: "4711",
              dateFrom: "2026-12-24",
              dateTo: "2026-12-27",
              errorType: "operational_inventory_unavailable",
              ...impact,
            },
          ],
        )
      ).rows[0]!.id;
    return {
      id,
      connectionId: connection.id,
      job,
      alert,
      read: (ota: "booking_com" | "airbnb" = "booking_com") =>
        readSelfServeBookings(db, {
          propertyId: id,
          ota,
          askedAt: minute(0),
          loadedAt: minute(2),
          today: "2026-12-20",
        }),
    };
  };
  const whole = { truncated: false, revisions: 2 };

  it("waits for a pull from after the import that read the whole feed", async () => {
    const at = await hotel();
    const waiting = { kind: "waiting", for: "feed_pull" };
    expect(await at.read()).toEqual(waiting);
    // Queued before Channex had them all, failed, still running, cut short, or from before that was recorded.
    await at.job("pull-booking-feed", "succeeded", minute(1), whole);
    await at.job("pull-booking-feed", "failed", minute(3), whole);
    await at.job("pull-booking-feed", "running", minute(3));
    await at.job("pull-booking-feed", "succeeded", minute(3), {
      truncated: true,
      revisions: 2_000,
    });
    await at.job("pull-booking-feed", "succeeded", minute(3), { revisions: 2 });
    expect(await at.read()).toEqual(waiting);
    await at.job("pull-booking-feed", "succeeded", minute(3), whole);
    expect(await at.read()).toEqual({ kind: "done", imported: 0, notPlaced: [] });
  });

  it("asks for one more pull when bookings were on their way during the last one", async () => {
    const at = await hotel();
    // The feed moves up while its bookings are acknowledged, so this pull may have skipped one.
    const twice = randomUUID();
    const during = await at.job("ingest-booking", "running", minute(1), {}, twice);
    // Queued while Channex was still fetching the rest: it's part of the import too.
    await at.job("ingest-booking", "succeeded", minute(1));
    await at.job("pull-booking-feed", "succeeded", minute(3), whole);
    expect(await at.read()).toEqual({ kind: "waiting", for: "booking_jobs" });
    await db.query(
      "UPDATE platform.jobs SET status='succeeded',finished_at=$2,locked_at=NULL,locked_by=NULL WHERE id=$1",
      [during, minute(4)],
    );
    expect(await at.read()).toEqual({ kind: "waiting", for: "feed_pull" });
    // The next one finds bookings of its own, so it isn't the last word either.
    await at.job("pull-booking-feed", "succeeded", minute(8), whole);
    await at.job("ingest-booking", "succeeded", minute(8), {}, twice);
    await at.job("ingest-booking", "succeeded", minute(8));
    expect(await at.read()).toEqual({ kind: "waiting", for: "feed_pull" });
    // Nothing on its way any more: what this one saw is all there is. Two revisions are one booking.
    await at.job("pull-booking-feed", "succeeded", minute(13), whole);
    expect(await at.read()).toEqual({ kind: "done", imported: 3, notPlaced: [] });
    // Another hotel's jobs don't hold this one up.
    const other = await hotel();
    await other.job("ingest-booking", "pending", minute(14));
    expect((await at.read()).kind).toBe("done");
  });

  it("names a booking that failed without a card of its own", async () => {
    const at = await hotel();
    const revision = (reference: string, channel: string, departure: string) => ({
      id: randomUUID(),
      attributes: {
        ota_name: channel,
        ota_reservation_code: reference,
        arrival_date: "2026-12-23",
        departure_date: departure,
        inserted_at: "2026-12-20T09:00:00.000000",
        customer: { name: "Never read" },
      },
    });
    const fail = (booking: string, value: Record<string, unknown>, code = "invalid_revision") =>
      at.job("ingest-booking", "dead_lettered", minute(1), { lastErrorCode: code }, booking, value);
    await fail(randomUUID(), revision("4720", "BookingCom", "2026-12-26"), "mapping_missing");
    // Over already, another channel's, or taken after all by a later try.
    await fail(randomUUID(), revision("4721", "BookingCom", "2026-12-20"));
    await fail(randomUUID(), revision("HM2", "Airbnb", "2026-12-26"));
    const later = randomUUID();
    await fail(later, revision("4722", "BookingCom", "2026-12-26"));
    await at.job("ingest-booking", "succeeded", minute(2), {}, later);
    // In the PMS at this revision or a later one. Held only at an older one, its change is missing.
    const held = async (value: ReturnType<typeof revision>, insertedAt: string) => {
      const booking = randomUUID();
      await fail(booking, value);
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        // The guest booking it belongs to doesn't matter here.
        await client.query("SET LOCAL session_replication_role = replica");
        await client.query(
          `INSERT INTO pms.channel_booking_mappings(property_id,connection_id,guest_booking_id,
             external_booking_id,external_revision_id,mapping_metadata)
           VALUES($1,$2,gen_random_uuid(),$3,'another-revision',
             jsonb_build_object('providerInsertedAt',$4::text))`,
          [at.id, at.connectionId, booking, insertedAt],
        );
        await client.query("COMMIT");
      } finally {
        client.release();
      }
    };
    await held(revision("4724", "BookingCom", "2026-12-26"), "2026-12-20T09:30:00.000Z");
    await held(revision("4725", "BookingCom", "2026-12-28"), "2026-12-19T08:00:00.000Z");
    // One with a card is named by the card.
    const carded = randomUUID();
    await fail(carded, revision("4723", "BookingCom", "2026-12-26"));
    const card = await at.alert({ bookingId: carded, reference: "4723" });
    await at.job("pull-booking-feed", "succeeded", minute(5), whole);
    const found = await at.read();
    if (found.kind !== "done") throw new Error(found.for);
    expect(found.notPlaced).toEqual([
      {
        alertId: null,
        reference: "4720",
        checkIn: "2026-12-23",
        checkOut: "2026-12-26",
        reason: "room_not_matched",
      },
      expect.objectContaining({ alertId: null, reference: "4725", checkOut: "2026-12-28" }),
      expect.objectContaining({ alertId: card, reference: "4723" }),
    ]);
  });

  it("names every upcoming booking that isn't placed, with its card and why", async () => {
    const at = await hotel();
    await at.job("pull-booking-feed", "succeeded", minute(3), whole);
    const full = await at.alert({});
    const unmatched = await at.alert({
      errorType: "invalid_room_revision",
      reference: "4712",
      dateFrom: "2027-01-02",
      dateTo: "2027-01-03",
    });
    const other = await at.alert({
      errorType: "invalid_revision",
      reference: "4713",
      dateFrom: "2027-01-04",
      dateTo: "2027-01-05",
      channel: null,
    });
    // Over already, placed after all, only a closed night, or another channel's.
    await at.alert({ dateFrom: "2026-12-18", dateTo: "2026-12-20" });
    const resolved = await at.alert({ reference: "4714" });
    await db.query("UPDATE pms.channel_operational_alerts SET resolved_at=now() WHERE id=$1", [
      resolved,
    ]);
    await at.alert({}, "booking_on_closed_night");
    const airbnb = await at.alert({ channel: "Airbnb", reference: "HM1" });
    const stay = (checkIn: string, checkOut: string) => ({ checkIn, checkOut });
    expect(await at.read()).toEqual({
      kind: "done",
      imported: 0,
      notPlaced: [
        {
          alertId: full,
          reference: "4711",
          ...stay("2026-12-24", "2026-12-27"),
          reason: "operational_inventory_unavailable",
        },
        {
          alertId: unmatched,
          reference: "4712",
          ...stay("2027-01-02", "2027-01-03"),
          reason: "room_not_matched",
        },
        {
          alertId: other,
          reference: "4713",
          ...stay("2027-01-04", "2027-01-05"),
          reason: "booking_not_imported",
        },
      ],
    });
    const forAirbnb = await at.read("airbnb");
    if (forAirbnb.kind !== "done") throw new Error(forAirbnb.kind);
    expect(forAirbnb.notPlaced.map(({ alertId }) => alertId)).toEqual([airbnb, other]);
  });

  it("lists the cards a new check imports again: this channel's open ones for stays not over, with a round left", async () => {
    const at = await hotel();
    // Far ahead, so the hotel's date (today, by the database's clock) never passes them.
    const future = { dateFrom: "2099-01-01", dateTo: "2099-01-03" };
    const kept = await at.alert({ ...future });
    const unnamed = await at.alert({ ...future, channel: null });
    await at.alert({ ...future, channel: "Airbnb" });
    await at.alert({ dateFrom: "2020-01-01", dateTo: "2020-01-03" });
    await at.alert({ ...future }, "booking_unmapped_room");
    const resolved = await at.alert({ ...future });
    const spent = await at.alert({ ...future });
    const once = await at.alert({ ...future });
    await db.query("UPDATE pms.channel_operational_alerts SET resolved_at = now() WHERE id = $1", [
      resolved,
    ]);
    await db.query("UPDATE pms.channel_operational_alerts SET recovery_round = 3 WHERE id = $1", [
      spent,
    ]);
    await db.query("UPDATE pms.channel_operational_alerts SET recovery_round = 1 WHERE id = $1", [
      once,
    ]);
    const listed = await readSelfServeUnplacedBookingAlerts(db, at.id, "booking_com");
    expect(listed.sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(
      [
        { id: kept, round: 0 },
        { id: unnamed, round: 0 },
        { id: once, round: 1 },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
    // Airbnb's card is Airbnb's to import again.
    expect(
      (await readSelfServeUnplacedBookingAlerts(db, at.id, "airbnb")).map(({ id }) => id),
    ).not.toContain(kept);
  });
});
