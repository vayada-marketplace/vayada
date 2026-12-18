import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES } from "../jobs/bookingEmails.js";
import { readDeliveryProblems } from "./deliveryCheck.js";

const url = process.env.TEST_DATABASE_URL;
if (url && !new URL(url).pathname.endsWith("_test")) throw new Error("Test database required");
const STUCK = "27200000-0000-4000-8000-000000000001";
const FRESH = "27200000-0000-4000-8000-000000000002";
const PROPERTIES = [STUCK, FRESH];
const RUN = `vay2720-${randomUUID()}`;

describe.skipIf(!url)("Delivery check reads (VAY-2720)", () => {
  const db = new pg.Pool({ connectionString: url });

  const clear = () =>
    db.query(
      `DELETE FROM platform.jobs WHERE property_id = ANY($1::uuid[]) OR job_key LIKE $2 || '%'`,
      [PROPERTIES, RUN],
    );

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
    await bookingEmail("pending", "45 minutes");
    await bookingEmail("pending", "5 minutes");
    await bookingEmail("dead_lettered", "2 hours");
    await bookingEmail("dead_lettered", "30 hours");

    const after = await readDeliveryProblems(db);

    expect(after.stuckSyncs.get(STUCK)?.count).toBe(2);
    expect(after.stuckSyncs.has(FRESH)).toBe(false);
    expect(after.lateEmails.count - before.lateEmails.count).toBe(1);
    expect(after.failedEmails - before.failedEmails).toBe(1);
    // The Channex reads run against the real schema; neither test hotel is connected to Channex.
    expect(after.channexHotels).not.toContain(STUCK);
    expect(after.unconfirmedNights.has(STUCK)).toBe(false);
  });
});
