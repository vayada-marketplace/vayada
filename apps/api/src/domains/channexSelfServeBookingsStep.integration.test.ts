import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { readSelfServeBookings } from "./channexSelfServeBookingsStep.js";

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

  const loadedAt = new Date("2026-12-20T10:00:00.000Z");
  const before = new Date("2026-12-20T09:59:59.000Z");
  const after = new Date("2026-12-20T10:01:00.000Z");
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
      booking = randomUUID(),
    ) =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,tenant_scope,property_id,
             resource_product,resource_type,resource_id,payload,job_metadata,created_at,run_after,
             locked_at,locked_by,finished_at)
           VALUES($1,$2,$3,$4,'property',$5,'pms','channel_booking',$6,$7,$8,$9,'infinity',
             CASE WHEN $4='running' THEN now() END,CASE WHEN $4='running' THEN 'test' END,
             CASE WHEN $4 NOT IN ('pending','running') THEN now() END) RETURNING id::text`,
          [
            randomUUID(),
            QUEUE,
            `channex.${type}`,
            status,
            id,
            booking,
            { propertyId: id },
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
      job,
      alert,
      read: (ota: "booking_com" | "airbnb" = "booking_com") =>
        readSelfServeBookings(db, { propertyId: id, ota, loadedAt, today: "2026-12-20" }),
    };
  };
  const whole = { truncated: false, revisions: 2 };

  it("waits for a pull from after the import that read the whole feed", async () => {
    const at = await hotel();
    const waiting = { kind: "waiting", for: "feed_pull" };
    expect(await at.read()).toEqual(waiting);
    // Queued before Channex had them all, failed, still running, cut short, or from before it was recorded.
    await at.job("pull-booking-feed", "succeeded", before, whole);
    await at.job("pull-booking-feed", "failed", after, whole);
    await at.job("pull-booking-feed", "running", after);
    await at.job("pull-booking-feed", "succeeded", after, { truncated: true, revisions: 2_000 });
    await at.job("pull-booking-feed", "succeeded", after, { revisions: 2 });
    expect(await at.read()).toEqual(waiting);
    await at.job("pull-booking-feed", "succeeded", after, whole);
    expect(await at.read()).toEqual({ kind: "done", imported: 0, notPlaced: [] });
  });

  it("waits for every booking job of the hotel, then counts the bookings that came in", async () => {
    const at = await hotel();
    await at.job("pull-booking-feed", "succeeded", after, whole);
    const open = [
      await at.job("ingest-booking", "running", after),
      // Also one from before the import: its booking isn't here yet either.
      await at.job("ingest-booking", "pending", before),
    ];
    for (const id of open) {
      expect(await at.read()).toEqual({ kind: "waiting", for: "booking_jobs" });
      await db.query(
        "UPDATE platform.jobs SET status='succeeded',finished_at=now(),locked_at=NULL,locked_by=NULL WHERE id=$1",
        [id],
      );
    }
    // Two revisions of one booking are one booking; one that failed isn't in.
    const twice = randomUUID();
    await at.job("ingest-booking", "succeeded", after, {}, twice);
    await at.job("ingest-booking", "succeeded", after, {}, twice);
    await at.job("ingest-booking", "dead_lettered", after);
    expect(await at.read()).toEqual({ kind: "done", imported: 2, notPlaced: [] });
    // Another hotel's jobs don't hold this one up.
    const other = await hotel();
    await other.job("ingest-booking", "pending", after);
    expect((await at.read()).kind).toBe("done");
  });

  it("names every upcoming booking that isn't placed, with its card and why", async () => {
    const at = await hotel();
    await at.job("pull-booking-feed", "succeeded", after, whole);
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
});
