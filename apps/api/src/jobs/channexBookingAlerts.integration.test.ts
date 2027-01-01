import type { RequestContext } from "@vayada/backend-auth";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgPmsChannexManagementCommandPort } from "../domains/pmsChannexManagementCommandStore.js";
import { createPgPmsChannexManagementReadRepository } from "../domains/pmsChannexManagementReadModel.js";
import { guestSendTextRefusal } from "../domains/guestSendText.js";
import { readChannelProblems } from "../domains/pmsChannelManagerView.js";
import { createHotelSetupOrdinaryLoginFixture } from "../hotelSetupOrdinaryLogin.fixture.js";
import {
  clearChannexAssignmentFixture,
  seedChannexAssignmentFixture,
} from "./channexAssignmentTestFixture.js";
import { runChannexBookingJobs, type ChannexBookingWorkerEvent } from "./channexBookings.js";
import { runChannexFeedPulls } from "./channexFeedPull.js";

const URL = process.env["TEST_DATABASE_URL"];
if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

// VAY-2108 W1d: an OTA booking is never dropped without the hotel knowing. Dead letters raise a
// PMS alert, refused revisions never hide newer ones in the feed, and closed nights land.
const P = "21084000-0000-4000-8000-000000000001";
const C = "21084000-0000-4000-8000-000000000002";
const U = "21084000-0000-4000-8000-000000000003";
const EXTERNAL = "chx-w1d";
const API = "https://app.channex.io";

type Revision = { id: string; type: string; attributes: Record<string, unknown> };

describe.skipIf(!URL)("Channex booking alerts (PostgreSQL)", () => {
  const db = new pg.Pool({ connectionString: URL ?? "postgresql://disabled", max: 4 });
  const commands = createPgPmsChannexManagementCommandPort({
    connectionString: URL ?? "postgresql://disabled",
  });
  const context = {
    actor: { internalUserId: U },
    audit: { requestId: "vay2108-w1d", correlationId: "vay2108-w1d" },
  } as RequestContext;
  let sequence = 0;
  let jobCount = 0;
  let feed: Revision[] = [];
  let upcoming: Array<{ id: string; revisionId: string }> = [];
  const revisions = new Map<string, Revision>();
  const calls: string[] = [];
  const reported: ChannexBookingWorkerEvent[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${String(input)}`);
    const url = new globalThis.URL(String(input));
    if (method === "POST") return new Response(null, { status: 204 });
    if (url.pathname === "/api/v1/booking_revisions/feed") {
      const page = Number(url.searchParams.get("pagination[page]") ?? 1);
      const limit = Number(url.searchParams.get("pagination[limit]") ?? 10);
      return Response.json({
        data: feed.slice((page - 1) * limit, page * limit),
        meta: { page, limit, total: feed.length },
      });
    }
    if (url.pathname === "/api/v1/bookings")
      return Response.json({
        data: upcoming.map(({ id, revisionId }) => ({
          id,
          type: "booking",
          attributes: { property_id: EXTERNAL, revision_id: revisionId },
        })),
        meta: { page: 1, limit: 100, total: upcoming.length },
      });
    const found = revisions.get(url.pathname.split("/").at(-1)!);
    return found ? Response.json({ data: found }) : new Response(null, { status: 404 });
  };
  const run = (connectionString = URL!) =>
    runChannexBookingJobs(connectionString, {
      apiBaseUrl: API,
      apiKey: "secret",
      ownsMutation: () => true,
      fetch: fetcher,
      workerId: "vay2108-w1d",
      limit: 1,
      onEvent: (event) => reported.push(event),
    });

  beforeAll(async () => {
    await cleanup();
    await db.query(
      "INSERT INTO identity.users(id,email,name) VALUES($1,'vay2108-w1d@example.test','W1d tester')",
      [U],
    );
    await db.query(
      "INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1,'vay2108-w1d','W1d alerts')",
      [P],
    );
    await db.query(
      "INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Europe/Athens')",
      [P],
    );
    await db.query(
      `INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source)
       VALUES($1,'channex',$2,'active','repair')`,
      [P, EXTERNAL],
    );
    await db.query(
      `INSERT INTO pms.channel_connections(id,property_id,provider,connection_status,external_property_id)
       VALUES($2,$1,'channex','connected',$3)`,
      [P, C, EXTERNAL],
    );
    await seedChannexAssignmentFixture(db, P);
  });
  afterAll(async () => {
    await cleanup();
    await Promise.all([db.end(), commands.close?.()]);
  });

  it("raises the hotel's alert with the dead letter, and a rolled-back dead letter raises none", async () => {
    const refused = revision("bk-unmapped", { rate: "provider-rate-late", reference: "BDC-1001" });
    await job(refused, { maxAttempts: 5 });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await alerts("bk-unmapped")).toEqual([
      {
        type: "booking_not_imported",
        resolved: false,
        impact: {
          bookingId: "bk-unmapped",
          revisionId: refused.id,
          channelId: null,
          channel: "BookingCom",
          reference: "BDC-1001",
          roomTypeId: "provider-room",
          ratePlanId: "provider-rate-late",
          dateFrom: "2026-09-01",
          dateTo: "2026-09-03",
          errorType: "operational_mapping_unavailable",
          revisionInsertedAt: expect.stringMatching(/^2026-08-20T12:00:\d\d\.000000Z$/),
        },
      },
    ]);
    expect(reported.at(-1)).toEqual({
      kind: "dead_lettered",
      propertyId: P,
      channelBookingId: "bk-unmapped",
      code: "operational_mapping_unavailable",
      reason: "operational_mapping_unavailable",
      alert: "raised",
    });
    // A refused revision is never acknowledged: Channex keeps flagging it as well.
    expect(calls.filter((call) => call.startsWith("POST"))).toEqual([]);

    await db.query(`CREATE FUNCTION pms.vay2108_w1d_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.resource_id='bk-rollback' THEN RAISE EXCEPTION 'forced dead-letter rollback'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER vay2108_w1d_fail BEFORE INSERT ON platform.dead_letter_events
      FOR EACH ROW EXECUTE FUNCTION pms.vay2108_w1d_fail()`);
    const rollback = await job(revision("bk-rollback", { rate: "provider-rate-late" }), {
      maxAttempts: 1,
    });
    await expect(run()).rejects.toThrow("forced dead-letter rollback");
    expect(await alerts("bk-rollback")).toEqual([]);
    expect(await status(rollback)).toBe("running");
    await db.query(
      "DROP TRIGGER vay2108_w1d_fail ON platform.dead_letter_events; DROP FUNCTION pms.vay2108_w1d_fail()",
    );
    // The lease runs out with no attempt left: that dead letter raises the alert.
    await db.query("UPDATE platform.jobs SET locked_at=now()-interval '6 minutes' WHERE id=$1", [
      rollback,
    ]);
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await status(rollback)).toBe("dead_lettered");
    expect(await alerts("bk-rollback")).toEqual([
      expect.objectContaining({
        type: "booking_not_imported",
        impact: expect.objectContaining({ errorType: "worker_lease_expired" }),
      }),
    ]);
    expect(reported.at(-1)).toMatchObject({
      propertyId: P,
      channelBookingId: "bk-rollback",
      reason: "worker_lease_expired",
      alert: "raised",
    });
  });

  // VAY-2744: "Mark as solved" only hides our message. It never acknowledges the revision at Channex, never
  // resolves the alert (so Retry import and the drift check's hold stay), and shows the problem again when the
  // booking is refused again.
  it("solves a booking that couldn't be added only after the hotel's answer, and Undo brings it back", async () => {
    const read = createPgPmsChannexManagementReadRepository({ connectionString: URL!, pool: db });
    const id = await alertId("bk-unmapped");
    // Before the stay (1–3 Sep 2026), in the hotel's own day.
    const before = new Date("2026-08-25T12:00:00Z");
    const open = async () =>
      (await readChannelProblems(db, P, before)).map((problem) => problem.id);
    expect(await open()).toContain(id);
    // VAY-2749: the stay is over, and it still shows: it is still missing from the PMS.
    expect(await readChannelProblems(db, P, new Date("2026-09-04T12:00:00Z"))).toContainEqual(
      expect.objectContaining({ id }),
    );
    const posts = calls.filter((call) => call.startsWith("POST")).length;

    expect(await read.solveAlert?.(P, id, U, false)).toBe("confirmation_required");
    expect(await open()).toContain(id);
    expect(await read.solveAlert?.(P, id, U, true)).toBe("solved");
    expect(await open()).not.toContain(id);
    expect((await alerts("bk-unmapped"))[0]).toMatchObject({ resolved: false });
    expect(await read.solveAlert?.(P, "21084000-0000-4000-8000-0000000000ff", U, true)).toBe(
      "not_found",
    );

    expect(await read.unsolveAlert?.(P, id)).toBe(true);
    expect(await open()).toContain(id);
    // Nothing left to undo.
    expect(await read.unsolveAlert?.(P, id)).toBe(false);

    // Solved, then refused again: it shows again.
    expect(await read.solveAlert?.(P, id, U, true)).toBe("solved");
    const refused = revisions.get(
      (await alerts("bk-unmapped"))[0]!.impact["revisionId"] as string,
    )!;
    await job(refused, { maxAttempts: 1 });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await alertId("bk-unmapped")).toBe(id);
    expect(await open()).toContain(id);
    // Solved again; the next test's Retry import still imports it.
    expect(await read.solveAlert?.(P, id, U, true)).toBe("solved");
    // An Undo long after the solve is refused.
    await db.query(
      "UPDATE pms.channel_operational_alerts SET acknowledged_at=acknowledged_at-interval '11 minutes' WHERE id=$1",
      [id],
    );
    expect(await read.unsolveAlert?.(P, id)).toBe(false);
    expect(calls.filter((call) => call.startsWith("POST"))).toHaveLength(posts);
  });

  it("re-ingests the refused booking on Retry import once its rate is mapped", async () => {
    const [alert] = await alerts("bk-unmapped");
    const refused = revisions.get(alert!.impact["revisionId"] as string)!;
    const room = (
      await db.query<{ id: string }>(
        "SELECT id::text FROM pms.room_types WHERE property_id=$1 AND name='Channel room'",
        [P],
      )
    ).rows[0]!.id;
    const rate = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.rate_plans(property_id,room_type_id,code,name,currency)
         VALUES($1,$2,'channel-late','Late rate','EUR') RETURNING id::text`,
        [P, room],
      )
    ).rows[0]!.id;
    await db.query(
      `INSERT INTO pms.channel_rate_plan_mappings(property_id,connection_id,room_type_id,rate_plan_id,external_room_type_id,external_rate_plan_id)
       VALUES($1,$2,$3,$4,'provider-room','provider-rate-late')`,
      [P, C, room, rate],
    );
    // Unacknowledged, the refused revision is still in the feed the recovery job reads.
    feed = [refused];
    expect(await commands.recoverAlert!(context, P, await alertId("bk-unmapped"), 0)).toEqual({
      ok: true,
    });
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await bookings("bk-unmapped")).toBe(1);
    // VAY-2644: the import keeps the OTA's own reservation number with the booking's link.
    expect(await otaCodes("bk-unmapped")).toEqual([refused.attributes["ota_reservation_code"]]);
    expect((await alerts("bk-unmapped"))[0]).toMatchObject({ resolved: true });
    expect(calls).toContain(`POST ${API}/api/v1/booking_revisions/${refused.id}/ack`);
    feed = [];
  });

  it("stores the OTA reservation number and keeps it when a later revision has none (VAY-2644)", async () => {
    await job(revision("bk-ota-code", { reference: "4012345678" }));
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await otaCodes("bk-ota-code")).toEqual(["4012345678"]);
    // Channex may send the number as a JSON number.
    const numeric = revision("bk-ota-code", { status: "modified" });
    numeric.attributes["ota_reservation_code"] = 4012345679;
    await job(numeric);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await otaCodes("bk-ota-code")).toEqual(["4012345679"]);
    const without = revision("bk-ota-code", { status: "modified" });
    delete without.attributes["ota_reservation_code"];
    await job(without);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await otaCodes("bk-ota-code")).toEqual(["4012345679"]);
  });

  // VAY-2644: the message text check reads the number where this import keeps it, so a message in
  // the booking's conversation may name it, as the runtime login, and no other number.
  it("lets a message name the number the import kept, and no other (VAY-2644)", async () => {
    await job(revision("bk-ota-message", { reference: "4012345680" }));
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    const booking = (
      await db.query<{ id: string }>(
        "SELECT id::text FROM booking.guest_bookings WHERE source_booking_id=$1",
        [`channex:${P}:bk-ota-message`],
      )
    ).rows[0]!.id;
    const thread = (
      await db.query<{ id: string }>(
        `INSERT INTO pms.message_threads
           (property_id, guest_booking_id, source, source_thread_id, provider_channel,
            attention_state, delivery_channel, conversation_context_state, version)
         VALUES ($1::uuid, $2::uuid, 'channex', 'vay2644-ota-message', 'booking.com',
                 'needs_attention', 'ota', 'linked', 1)
         RETURNING id::text`,
        [P, booking],
      )
    ).rows[0]!.id;
    const login = await createHotelSetupOrdinaryLoginFixture(db, URL!);
    const runtime = new pg.Pool({ connectionString: login.connectionString, max: 1 });
    try {
      const message = (text: string) =>
        guestSendTextRefusal(runtime, {
          propertyId: P,
          threadId: thread,
          texts: [text],
          public: false,
        });
      await expect(message("Your reservation 4012345680 is confirmed.")).resolves.toBeNull();
      await expect(message("Your reservation 4012345681 is confirmed.")).resolves.toBe(
        "message_contact",
      );
    } finally {
      await runtime.end();
      await login.drop();
    }
  });

  // VAY-2622: under the claimed scope the booking worker serves only its owned hotels; Retry
  // import of a refused booking is picked up by the worker that owns the hotel, and no other.
  it("re-imports a refused booking through the claimed worker of the owning hotel (VAY-2622)", async () => {
    await fixture(
      "UPDATE pms.inventory_days SET blocked_count=total_count-assigned_count,available_count=0 WHERE property_id=$1 AND stay_date='2026-09-22'",
    );
    const refused = revision("bk-claimed", { checkIn: "2026-09-22", checkOut: "2026-09-23" });
    await job(refused, { maxAttempts: 1 });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    // The hotel frees a room, then presses Retry import.
    await fixture(
      "UPDATE pms.inventory_days SET blocked_count=0,available_count=total_count-assigned_count WHERE property_id=$1 AND stay_date='2026-09-22'",
    );
    feed = [refused];
    expect(await commands.recoverAlert!(context, P, await alertId("bk-claimed"), 0)).toEqual({
      ok: true,
    });
    const claimed = (owned: string[]) =>
      runChannexBookingJobs(URL!, {
        apiBaseUrl: API,
        apiKey: "secret",
        ownsMutation: () => true,
        fetch: fetcher,
        workerId: "vay2622-claimed",
        limit: 1,
        ownedPropertyIds: owned,
        onEvent: (event) => reported.push(event),
      });
    expect(await claimed(["21084000-0000-4000-8000-0000000000ff"])).toEqual({
      succeeded: 0,
      retryScheduled: 0,
      deadLettered: 0,
    });
    expect(await claimed([P])).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await bookings("bk-claimed")).toBe(1);
    expect((await alerts("bk-claimed"))[0]).toMatchObject({ resolved: true });
    feed = [];
  });

  it("keeps the alert's details when a retry fails", async () => {
    const refused = revision("bk-gone", { rate: "provider-rate-gone", reference: "BDC-2002" });
    await job(refused);
    expect((await run()).deadLettered).toBe(1);
    const before = (await alerts("bk-gone"))[0]!.impact;
    // The retry cannot read the revision any more: it dead-letters with its own reason.
    revisions.delete(refused.id);
    expect(await commands.recoverAlert!(context, P, await alertId("bk-gone"), 0)).toEqual({
      ok: true,
    });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await alerts("bk-gone")).toEqual([
      {
        type: "booking_not_imported",
        resolved: false,
        impact: { ...before, errorType: "provider_rejected" },
      },
    ]);
  });

  it("raises no alert for an older refused revision of a booking the PMS already holds", async () => {
    const older = revision("bk-newer");
    Reflect.deleteProperty(older.attributes, "rooms");
    const newer = revision("bk-newer");
    await job(newer);
    expect((await run()).succeeded).toBe(1);
    await job(older, { maxAttempts: 1 });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(reported.at(-1)).toMatchObject({ reason: "invalid_revision", alert: "superseded" });
    expect(await alerts("bk-newer")).toEqual([]);
  });

  it("raises no alert when a hint job's lease runs out after its revision was saved", async () => {
    const saved = revision("bk-hinted");
    await job(saved);
    expect((await run()).succeeded).toBe(1);
    const hint = await job(saved, { pullRequired: true, maxAttempts: 1 });
    await db.query(
      "UPDATE platform.jobs SET status='running',attempts_count=1,locked_at=now()-interval '6 minutes',locked_by='gone' WHERE id=$1",
      [hint],
    );
    await db.query(
      "INSERT INTO platform.job_attempts(job_id,attempt_number,status,worker_id) VALUES($1,1,'running','gone')",
      [hint],
    );
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(reported.at(-1)).toMatchObject({
      channelBookingId: "bk-hinted",
      reason: "worker_lease_expired",
      alert: "superseded",
    });
    expect(await alerts("bk-hinted")).toEqual([]);
  });

  it("reports a feed longer than one read covers", async () => {
    feed = Array.from({ length: 2_100 }, (_, index) => ({
      id: `21084000-0000-4000-a000-${String(index).padStart(12, "0")}`,
      type: "booking_revision",
      attributes: { property_id: EXTERNAL, booking_id: `bk-other-${index}` },
    }));
    calls.length = 0;
    await job(revision("bk-capped"), { pullRequired: true, revision: "unknown", maxAttempts: 1 });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(calls.filter((call) => call.includes("/feed?"))).toHaveLength(20);
    expect(reported.slice(-2)).toEqual([
      { kind: "feed_truncated", propertyId: P, total: 2_100, unpaged: false },
      expect.objectContaining({
        kind: "dead_lettered",
        channelBookingId: "bk-capped",
        reason: "feed_truncated",
      }),
    ]);
    feed = [];
  });

  it("pages past more than 100 refused revisions to reach the hinted one", async () => {
    const wanted = revision("bk-behind");
    feed = [...Array.from({ length: 150 }, (_, index) => revision(`bk-refused-${index}`)), wanted];
    calls.length = 0;
    await job(wanted, { pullRequired: true });
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await bookings("bk-behind")).toBe(1);
    expect(calls.filter((call) => call.includes("/feed?")).map(page)).toEqual([1, 2]);
    feed = [];
  });

  it("lands bookings on closed and linked stop-sell nights with the marker and the alert", async () => {
    await fixture(
      "UPDATE pms.inventory_days SET status='closed',available_count=0 WHERE property_id=$1 AND stay_date='2026-09-05'",
    );
    await job(revision("bk-closed", { checkIn: "2026-09-04", checkOut: "2026-09-06" }));
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await warnings("bk-closed")).toEqual(["closed"]);
    expect(await alerts("bk-closed")).toEqual([
      {
        type: "booking_on_closed_night",
        resolved: false,
        impact: expect.objectContaining({
          bookingId: "bk-closed",
          errorType: "inventory_closed",
          roomTypeNames: "Channel room",
          dateFrom: "2026-09-04",
          dateTo: "2026-09-06",
        }),
      },
    ]);
    // Counted against the room without selling the closed night: available stays 0.
    expect(await night("2026-09-05")).toEqual({ status: "closed", available: 0, assigned: 1 });
    // A later revision that leaves the stay as it was (a new price) keeps the alert open.
    const repriced = revision("bk-closed", {
      checkIn: "2026-09-04",
      checkOut: "2026-09-06",
      status: "modified",
    });
    repriced.attributes["amount"] = "150.00";
    await job(repriced);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await warnings("bk-closed")).toEqual(["closed"]);
    expect(await alerts("bk-closed")).toEqual([
      expect.objectContaining({ type: "booking_on_closed_night", resolved: false }),
    ]);

    await fixture(
      "UPDATE pms.inventory_days SET linked_stop_sell=true,linked_source_revision=1,available_count=0 WHERE property_id=$1 AND stay_date='2026-09-08'",
    );
    await job(revision("bk-linked", { checkIn: "2026-09-08", checkOut: "2026-09-09" }));
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await warnings("bk-linked")).toEqual(["linked_stop_sell"]);
    expect(await alerts("bk-linked")).toEqual([
      expect.objectContaining({
        type: "booking_on_closed_night",
        impact: expect.objectContaining({ errorType: "inventory_linked_stop_sell" }),
      }),
    ]);
  });

  it("lands an alteration onto a closed night and closes the alert when a later one moves off it", async () => {
    await job(revision("bk-alter", { checkIn: "2026-09-12", checkOut: "2026-09-13" }));
    expect((await run()).succeeded).toBe(1);
    expect(await warnings("bk-alter")).toEqual([null]);
    const onto = revision("bk-alter", {
      checkIn: "2026-09-05",
      checkOut: "2026-09-06",
      status: "modified",
    });
    await job(onto);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await warnings("bk-alter")).toEqual(["closed"]);
    expect(await alerts("bk-alter")).toEqual([
      expect.objectContaining({ type: "booking_on_closed_night", resolved: false }),
    ]);
    await job(
      revision("bk-alter", { checkIn: "2026-09-14", checkOut: "2026-09-15", status: "modified" }),
    );
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await warnings("bk-alter")).toEqual([null]);
    expect(await alerts("bk-alter")).toEqual([
      expect.objectContaining({ type: "booking_on_closed_night", resolved: true }),
    ]);
  });

  it("lands a closed-night booking from the switch-day booking copy", async () => {
    const copied = revision("bk-copied", { checkIn: "2026-09-05", checkOut: "2026-09-07" });
    upcoming = [{ id: "bk-copied", revisionId: copied.id }];
    const generation = (
      await db.query<{ generation: string }>(
        "SELECT binding_generation::text AS generation FROM pms.channel_connections WHERE id=$1",
        [C],
      )
    ).rows[0]!.generation;
    await db.query(
      `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,property_id,resource_product,
         resource_type,resource_id,max_attempts,payload)
       VALUES($1,'pms.channex.webhooks','channex.resync-bookings','property',$2::uuid,'pms','channel_connection',$2::uuid::text,3,
         jsonb_build_object('propertyId',$2::uuid::text,'providerPropertyId',$3::text,'bindingGeneration',$4::text))`,
      [`channex.resync-bookings:${P}:${generation}`, P, EXTERNAL, generation],
    );
    expect(
      await runChannexFeedPulls(URL!, {
        apiBaseUrl: API,
        apiKey: "secret",
        ownedPropertyIds: [P],
        excludedIds: [],
        workerId: "vay2108-w1d-pull",
        fetch: fetcher,
        resyncPaceMs: 0,
      }),
    ).toMatchObject({ resynced: 1, resyncFailed: 0, truncated: [] });
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await warnings("bk-copied")).toEqual(["closed"]);
    expect(await alerts("bk-copied")).toEqual([
      expect.objectContaining({ type: "booking_on_closed_night", resolved: false }),
    ]);
    upcoming = [];
  });

  it("still refuses more rooms than exist and nights beyond the open calendar, now with the alert", async () => {
    await fixture(
      "UPDATE pms.inventory_days SET blocked_count=total_count-assigned_count,available_count=0 WHERE property_id=$1 AND stay_date='2026-09-20'",
    );
    await job(revision("bk-full", { checkIn: "2026-09-20", checkOut: "2026-09-21" }), {
      maxAttempts: 1,
    });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await bookings("bk-full")).toBe(0);
    expect(await alerts("bk-full")).toEqual([
      expect.objectContaining({
        type: "booking_not_imported",
        impact: expect.objectContaining({ errorType: "operational_inventory_unavailable" }),
      }),
    ]);
    await job(revision("bk-unopened", { checkIn: "2026-12-01", checkOut: "2026-12-02" }), {
      maxAttempts: 1,
    });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await alerts("bk-unopened")).toEqual([
      expect.objectContaining({
        type: "booking_not_imported",
        impact: expect.objectContaining({ errorType: "inventory_not_open" }),
      }),
    ]);
    expect(reported.at(-1)).toMatchObject({
      channelBookingId: "bk-unopened",
      code: "operational_inventory_unavailable",
      reason: "inventory_not_open",
      alert: "raised",
    });
  });

  // Production runs intake on the ordinary API login (VAY-2054 product-DML posture).
  it("raises the alert on the production-shaped API login too", async () => {
    const login = await createHotelSetupOrdinaryLoginFixture(db, URL!);
    try {
      await job(revision("bk-ordinary", { rate: "provider-rate-missing" }), { maxAttempts: 1 });
      expect(await run(login.connectionString)).toEqual({
        succeeded: 0,
        retryScheduled: 0,
        deadLettered: 1,
      });
      expect(await alerts("bk-ordinary")).toEqual([
        expect.objectContaining({
          type: "booking_not_imported",
          impact: expect.objectContaining({ errorType: "operational_mapping_unavailable" }),
        }),
      ]);
      expect(reported.at(-1)).toMatchObject({ channelBookingId: "bk-ordinary", alert: "raised" });
    } finally {
      await login.drop();
    }
  });

  // VAY-2622: Tiga's 3BR has two villas. A block on one villa never refuses a booking that fits the
  // other; a second booking on that night is refused, and the log line names the night's counts.
  it("imports a booking onto the free room when the other room of a two-room type is blocked (VAY-2622)", async () => {
    await fixture(
      `WITH type AS (SELECT id FROM pms.room_types WHERE property_id=$1 AND name='Channel room'),
        units AS (INSERT INTO pms.rooms(property_id,room_type_id,room_number,operational_label_status)
          SELECT $1,type.id,unit,'verified' FROM type,(VALUES ('Villa 3'),('Villa 4')) AS listed(unit)
          RETURNING id,room_type_id,room_number)
       INSERT INTO pms.room_blocks(property_id,room_type_id,room_id,starts_on,ends_on,reason)
       SELECT $1,room_type_id,id,'2026-09-26','2026-09-26','VAY-2622 fixture' FROM units WHERE room_number='Villa 3'`,
    );
    await fixture(
      `UPDATE pms.inventory_days SET total_count=2,generated_sellable_limit_count=2,
         effective_sellable_limit_count=2,blocked_count=1,available_count=1
       WHERE property_id=$1 AND stay_date='2026-09-26'`,
    );
    await job(revision("bk-villa", { checkIn: "2026-09-26", checkOut: "2026-09-27" }));
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await alerts("bk-villa")).toEqual([]);
    expect(await unit("bk-villa")).toBe("Villa 4");
    expect(await night("2026-09-26")).toMatchObject({ assigned: 1, available: 0 });

    await job(revision("bk-villa-twice", { checkIn: "2026-09-26", checkOut: "2026-09-27" }), {
      maxAttempts: 1,
    });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    expect(await bookings("bk-villa-twice")).toBe(0);
    expect(reported.at(-1)).toMatchObject({
      channelBookingId: "bk-villa-twice",
      code: "operational_inventory_unavailable",
      reason: "operational_inventory_unavailable",
      detail: expect.stringContaining(
        "2026-09-26: 2 rooms, 1 blocked, 2 occupied, sellable limit 2",
      ),
      alert: "raised",
    });
    // Leave the rest of the file the 100-room type it started with.
    await fixture("DELETE FROM pms.room_blocks WHERE property_id=$1");
    await fixture(
      "UPDATE pms.operational_booking_assignments SET room_id=NULL WHERE property_id=$1 AND room_id IS NOT NULL",
    );
    await fixture("DELETE FROM pms.rooms WHERE property_id=$1");
    await fixture(
      `UPDATE pms.inventory_days SET total_count=100,generated_sellable_limit_count=100,
         effective_sellable_limit_count=100,blocked_count=0,available_count=100-assigned_count
       WHERE property_id=$1 AND stay_date='2026-09-26'`,
    );
  });

  it("tells the hotel once when the OTA cancels a booking no PMS booking is linked to (VAY-2622)", async () => {
    const cancel = revision("bk-hand-copy", { status: "cancelled", reference: "BDC-HAND" });
    await job(cancel);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await bookings("bk-hand-copy")).toBe(0);
    expect(calls).toContain(`POST ${API}/api/v1/booking_revisions/${cancel.id}/ack`);
    expect(await alerts("bk-hand-copy")).toEqual([
      expect.objectContaining({
        type: "booking_cancel_unlinked",
        resolved: false,
        impact: expect.objectContaining({
          errorType: "cancel_without_pms_booking",
          channel: "BookingCom",
          reference: "BDC-HAND",
          dateFrom: "2026-09-01",
          dateTo: "2026-09-03",
        }),
      }),
    ]);
    // Nothing to re-import: Retry refuses it. The same cancellation again raises nothing new.
    const id = await alertId("bk-hand-copy");
    expect(await commands.recoverAlert?.(context, P, id, 0)).toEqual({
      ok: false,
      code: "alert_not_actionable",
    });
    await job(cancel);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await alerts("bk-hand-copy")).toHaveLength(1);
    // Marking it as seen closes it, as for a closed night; a later replay doesn't reopen it.
    const read = createPgPmsChannexManagementReadRepository({ connectionString: URL!, pool: db });
    expect(await read.solveAlert?.(P, id, U, false)).toBe("solved");
    await job(cancel);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await alerts("bk-hand-copy")).toEqual([
      expect.objectContaining({ type: "booking_cancel_unlinked", resolved: true }),
    ]);
    // VAY-2744: Undo reopens what solving closed; solving again closes it.
    expect(await read.unsolveAlert?.(P, id)).toBe(true);
    expect(await alerts("bk-hand-copy")).toEqual([
      expect.objectContaining({ type: "booking_cancel_unlinked", resolved: false }),
    ]);
    expect(await read.solveAlert?.(P, id, U, false)).toBe("solved");
    expect((await alerts("bk-hand-copy"))[0]).toMatchObject({ resolved: true });
    // Airbnb sends a cancellation without an amount: it is handled the same way, not refused.
    const bare = revision("bk-hand-copy-bare", { status: "cancelled" });
    Reflect.deleteProperty(bare.attributes, "amount");
    await job(bare);
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await alerts("bk-hand-copy-bare")).toEqual([
      expect.objectContaining({ type: "booking_cancel_unlinked", resolved: false }),
    ]);
  });

  // The "couldn't be added" card suggests adding the guest by hand, so the cancellation is still told.
  it("closes a refused booking's alert when the OTA cancels it, and says it was cancelled (VAY-2622)", async () => {
    await job(revision("bk-refused-cancelled", { rate: "provider-rate-missing" }), {
      maxAttempts: 1,
    });
    expect(await run()).toEqual({ succeeded: 0, retryScheduled: 0, deadLettered: 1 });
    await job(
      revision("bk-refused-cancelled", { rate: "provider-rate-missing", status: "cancelled" }),
    );
    expect(await run()).toEqual({ succeeded: 1, retryScheduled: 0, deadLettered: 0 });
    expect(await alerts("bk-refused-cancelled")).toEqual([
      expect.objectContaining({ type: "booking_not_imported", resolved: true }),
      expect.objectContaining({ type: "booking_cancel_unlinked", resolved: false }),
    ]);
  });

  function revision(
    bookingId: string,
    options: {
      rate?: string;
      reference?: string;
      checkIn?: string;
      checkOut?: string;
      status?: string;
    } = {},
  ): Revision {
    sequence += 1;
    const checkIn = options.checkIn ?? "2026-09-01";
    const checkOut = options.checkOut ?? "2026-09-03";
    const value = {
      id: `21084000-0000-4000-9000-${String(sequence).padStart(12, "0")}`,
      type: "booking_revision",
      attributes: {
        property_id: EXTERNAL,
        booking_id: bookingId,
        status: options.status ?? "new",
        ota_name: "BookingCom",
        ota_reservation_code: options.reference ?? `BDC-${sequence}`,
        arrival_date: checkIn,
        departure_date: checkOut,
        amount: "120.00",
        currency: "EUR",
        inserted_at: new Date(Date.UTC(2026, 7, 20, 12, 0, sequence)).toISOString(),
        customer: { name: "Ada", surname: "Guest", mail: "guest@example.test" },
        rooms: [
          {
            room_type_id: "provider-room",
            rate_plan_id: options.rate ?? "provider-rate",
            occupancy: { adults: 1, children: 0 },
          },
        ],
      },
    };
    revisions.set(value.id, value);
    return value;
  }

  async function job(
    value: Revision,
    options: { pullRequired?: boolean; maxAttempts?: number; revision?: string } = {},
  ) {
    const pullRequired = options.pullRequired ?? false;
    const bookingId = String(value.attributes["booking_id"]);
    return (
      await db.query<{ id: string }>(
        `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,resource_type,resource_id,correlation_id,max_attempts,payload)
         VALUES($1,'pms.channex.webhooks','channex.ingest-booking','external','pms','channel_booking',$2,'vay2108-w1d',$3,$4) RETURNING id::text`,
        [
          `vay2108-w1d:${(jobCount += 1)}:${value.id}`,
          bookingId,
          options.maxAttempts ?? 5,
          {
            propertyId: P,
            providerPropertyId: EXTERNAL,
            channelBookingId: bookingId,
            revision: options.revision ?? value.id,
            revisionSource: pullRequired ? "webhook_hint" : "revision_feed",
            pullRequired,
            rawPayload: pullRequired
              ? { event: "booking" }
              : { event: "booking", payload: { ...value.attributes, id: value.id } },
          },
        ],
      )
    ).rows[0]!.id;
  }

  async function alerts(bookingId: string) {
    return (
      await db.query<{ type: string; resolved: boolean; impact: Record<string, unknown> }>(
        `SELECT event_type AS type,resolved_at IS NOT NULL AS resolved,impact
         FROM pms.channel_operational_alerts WHERE property_id=$1 AND impact->>'bookingId'=$2
         ORDER BY created_at`,
        [P, bookingId],
      )
    ).rows;
  }

  async function alertId(bookingId: string) {
    return (
      await db.query<{ id: string }>(
        "SELECT id::text FROM pms.channel_operational_alerts WHERE property_id=$1 AND impact->>'bookingId'=$2",
        [P, bookingId],
      )
    ).rows[0]!.id;
  }

  async function warnings(bookingId: string) {
    return (
      await db.query<{ warning: string | null }>(
        `SELECT a.assignment_payload->>'inventoryWarning' AS warning FROM pms.operational_booking_assignments a
         JOIN booking.guest_bookings b ON b.id=a.guest_booking_id WHERE b.source_booking_id=$1 ORDER BY a.position`,
        [`channex:${P}:${bookingId}`],
      )
    ).rows.map((row) => row.warning);
  }

  async function unit(bookingId: string) {
    return (
      await db.query<{ unit: string | null }>(
        `SELECT room.room_number AS unit FROM pms.operational_booking_assignments a
         JOIN booking.guest_bookings b ON b.id=a.guest_booking_id
         LEFT JOIN pms.rooms room ON room.id=a.room_id WHERE b.source_booking_id=$1`,
        [`channex:${P}:${bookingId}`],
      )
    ).rows[0]?.unit;
  }

  async function otaCodes(bookingId: string) {
    return (
      await db.query<{ code: string | null }>(
        `SELECT DISTINCT m.mapping_metadata->>'otaReservationCode' AS code FROM pms.channel_booking_mappings m
         JOIN booking.guest_bookings b ON b.id=m.guest_booking_id
         WHERE b.source_booking_id=$1 AND m.sync_status='active'`,
        [`channex:${P}:${bookingId}`],
      )
    ).rows.map((row) => row.code);
  }

  async function bookings(bookingId: string) {
    return (
      await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM booking.guest_bookings WHERE source_booking_id=$1",
        [`channex:${P}:${bookingId}`],
      )
    ).rows[0]!.n;
  }

  async function night(stayDate: string) {
    return (
      await db.query(
        `SELECT status,available_count AS available,assigned_count AS assigned FROM pms.inventory_days
         WHERE property_id=$1 AND stay_date=$2 AND room_type_id=(SELECT id FROM pms.room_types WHERE property_id=$1 AND name='Channel room')`,
        [P, stayDate],
      )
    ).rows[0];
  }

  async function status(jobId: string) {
    return (await db.query("SELECT status FROM platform.jobs WHERE id=$1", [jobId])).rows[0]
      .status as string;
  }

  function page(call: string) {
    return Number(new globalThis.URL(call.slice(4)).searchParams.get("pagination[page]"));
  }

  async function fixture(sql: string) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(sql, [P]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function cleanup() {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(
        "DROP TRIGGER IF EXISTS vay2108_w1d_fail ON platform.dead_letter_events; DROP FUNCTION IF EXISTS pms.vay2108_w1d_fail()",
      );
      await clearChannexAssignmentFixture(client, P);
      const receipts = `SELECT id FROM platform.external_webhook_events WHERE provider='channex' AND provider_event_id LIKE '%${P}%'`;
      const jobs = `SELECT id FROM platform.jobs WHERE property_id='${P}' OR payload->>'propertyId'='${P}'`;
      for (const sql of [
        `DELETE FROM platform.idempotency_keys WHERE response_resource_type='external_webhook_event' AND response_resource_id IN (SELECT id::text FROM (${receipts}) r)`,
        `DELETE FROM platform.external_webhook_events WHERE id IN (${receipts})`,
        `DELETE FROM platform.domain_events WHERE event_key LIKE '%${P}%'`,
        `DELETE FROM platform.product_audit_events WHERE redacted_payload->>'propertyId'='${P}' OR property_id='${P}'`,
        `DELETE FROM platform.dead_letter_events WHERE job_id IN (${jobs})`,
        `DELETE FROM platform.job_attempts WHERE job_id IN (${jobs})`,
        `DELETE FROM platform.jobs WHERE id IN (${jobs})`,
        `DELETE FROM pms.channel_booking_revision_tombstones WHERE property_id='${P}'`,
        `DELETE FROM pms.message_threads WHERE property_id='${P}'`,
        `DELETE FROM pms.channel_booking_mappings WHERE property_id='${P}'`,
        `DELETE FROM finance.ota_commission_evidence WHERE property_id='${P}'`,
        `DELETE FROM booking.booking_guests WHERE guest_booking_id IN (SELECT id FROM booking.guest_bookings WHERE property_id='${P}')`,
        `DELETE FROM booking.guest_bookings WHERE property_id='${P}'`,
        `DELETE FROM pms.channel_connections WHERE property_id='${P}'`,
        `DELETE FROM pms.channel_binding_claims WHERE property_id='${P}'`,
        `DELETE FROM hotel_catalog.property_locations WHERE property_id='${P}'`,
        `DELETE FROM hotel_catalog.properties WHERE id='${P}'`,
        `DELETE FROM identity.users WHERE id='${U}'`,
      ])
        await client.query(sql);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
});
