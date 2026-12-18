import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES } from "../jobs/bookingEmails.js";
import { readDeliveryProblems } from "./deliveryCheck.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");
const STUCK = "27200000-0000-4000-8000-000000000001";
const FRESH = "27200000-0000-4000-8000-000000000002";
const UNSERVED = "27200000-0000-4000-8000-000000000003";
const PROPERTIES = [STUCK, FRESH, UNSERVED];
const SERVED = [STUCK, FRESH];
const RUN = `vay2720-${randomUUID()}`;

describe.skipIf(!url)("Delivery check reads (VAY-2720)", () => {
  const db = new pg.Pool({ connectionString: url });

  const clear = async () => {
    await db.query(
      `DELETE FROM platform.jobs WHERE property_id = ANY($1::uuid[]) OR job_key LIKE $2 || '%'`,
      [PROPERTIES, RUN],
    );
    await db.query(`BEGIN; SET LOCAL session_replication_role=replica;
      DELETE FROM pms.channel_operational_alerts WHERE property_id IN ('${PROPERTIES.join("','")}');
      DELETE FROM pms.channel_connections WHERE property_id IN ('${PROPERTIES.join("','")}');
      DELETE FROM pms.channel_binding_claims WHERE property_id IN ('${PROPERTIES.join("','")}');
      COMMIT`);
  };

  async function priceSync(property: string, status: "pending" | "running", since: string) {
    await db.query(
      `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,tenant_scope,property_id,
         resource_product,resource_type,resource_id,payload,run_after,locked_at,locked_by)
       VALUES($1,'pms.channex.management','channex.sync_ari',$2,'property',$3::uuid,'pms',
         'channex_connection',$3,$4,now() - $5::interval,
         CASE WHEN $2 = 'running' THEN now() - $5::interval END,
         CASE WHEN $2 = 'running' THEN 'test-worker' END)`,
      [`${RUN}-${randomUUID()}`, status, property, { operationType: "sync_ari" }, since],
    );
  }

  async function bookingEmail(status: "pending" | "dead_lettered", since: string) {
    await db.query(
      `INSERT INTO platform.jobs(job_key,queue_name,job_type,status,run_after,finished_at,
         attempts_count,max_attempts)
       VALUES($1,$2,$3,$4,now() - $5::interval,
         CASE WHEN $4 = 'dead_lettered' THEN now() - $5::interval END,
         CASE WHEN $4 = 'dead_lettered' THEN 5 ELSE 0 END, 5)`,
      [
        `${RUN}-${randomUUID()}`,
        BOOKING_EMAIL_QUEUE,
        BOOKING_LIFECYCLE_EMAIL_JOB_TYPES[0],
        status,
        since,
      ],
    );
  }

  beforeAll(async () => {
    await clear();
    for (const [index, id] of PROPERTIES.entries())
      await db.query(
        `INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1,$2,$3)
         ON CONFLICT (id) DO NOTHING`,
        [id, `vay2720-${index}`, `Delivery check ${index}`],
      );
    // Served by the Channex worker: an active claim on a connected connection.
    for (const [index, id] of SERVED.entries()) {
      await db.query(
        `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
         VALUES($1,'channex',$2,'active','repair')`,
        [id, `provider-2720-${index}`],
      );
      await db.query(
        `INSERT INTO pms.channel_connections(property_id,provider,external_property_id,connection_status)
         VALUES($1,'channex',$2,'connected')`,
        [id, `provider-2720-${index}`],
      );
    }
  });
  afterAll(async () => {
    await clear();
    await db.query(`BEGIN; SET LOCAL session_replication_role=replica;
      DELETE FROM hotel_catalog.properties WHERE id IN ('${PROPERTIES.join("','")}'); COMMIT`);
    await db.end();
  });

  it("finds price syncs waiting over an hour and booking emails late or failed, and nothing newer", async () => {
    // Other suites share this database: compare the booking-email counts before and after.
    const before = await readDeliveryProblems(db);

    await priceSync(STUCK, "pending", "2 hours");
    await priceSync(STUCK, "running", "90 minutes");
    await priceSync(FRESH, "pending", "10 minutes");
    await priceSync(FRESH, "running", "20 minutes");
    await priceSync(UNSERVED, "pending", "3 hours");
    await bookingEmail("pending", "45 minutes");
    await bookingEmail("pending", "5 minutes");
    await bookingEmail("dead_lettered", "2 hours");
    await bookingEmail("dead_lettered", "30 hours");

    // An open drift alert (VAY-2623) of the served hotel, and a resolved one that no longer counts.
    for (const [key, resolved] of [
      ["vay2720-more", false],
      ["vay2720-fewer", true],
    ] as const)
      await db.query(
        `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,problem_key,
           event_type,impact,first_occurred_at,last_occurred_at,resolved_at)
         SELECT connection.property_id, connection.id,
                coalesce(connection.binding_generation, gen_random_uuid()), $2, 'availability_drift', $3::jsonb,
                now() - interval '20 minutes', now(), CASE WHEN $4::boolean THEN now() END
           FROM pms.channel_connections connection WHERE connection.property_id = $1::uuid`,
        [
          STUCK,
          key,
          JSON.stringify({
            roomTypeId: "cx-room",
            dateFrom: "2027-01-02",
            dateTo: "2027-01-03",
            errorType: resolved ? "channex_shows_fewer" : "channex_shows_more",
            nights: 2,
          }),
          resolved,
        ],
      );

    const after = await readDeliveryProblems(db);

    // Every read ran against the real schema (a failing read would only mark its part unread).
    expect(after.unread).toEqual({
      sync: false,
      sends: false,
      nights: false,
      late: false,
      drift: false,
    });
    expect(after.channexHotels).toEqual(expect.arrayContaining(SERVED));
    expect(after.channexHotels).not.toContain(UNSERVED);
    expect(after.names.get(STUCK)).toBe("Delivery check 0");
    expect(after.stuckSyncs.get(STUCK)?.count).toBe(2);
    expect(after.stuckSyncs.has(FRESH)).toBe(false);
    // A job the worker would never pick up (no claim) isn't stuck, it's not served.
    expect(after.stuckSyncs.has(UNSERVED)).toBe(false);
    expect(after.sends.has(STUCK)).toBe(false);
    expect(after.unconfirmedNights.has(STUCK)).toBe(false);
    expect(after.drift.get(`${STUCK}:more`)).toMatchObject({ nights: 2, first: "2027-01-02" });
    expect(after.drift.has(`${STUCK}:fewer`)).toBe(false);
    expect(after.lateEmails.count - before.lateEmails.count).toBe(1);
    const known = new Set(before.failedEmails.map((email) => email.id));
    expect(after.failedEmails.filter((email) => !known.has(email.id))).toHaveLength(1);
  });
});
