import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { reverseTargetPromoRedemption } from "./domains/currentQuotePromoRedemption.js";
import {
  createPgPartnerBookingsRepository,
  type PartnerBookingsCursor,
} from "./domains/partnerBookings.js";
import { runPartnerBookingSweep } from "./domains/partnerBookingUpdates.js";
import {
  createPgPartnerConnectionsRepository,
  pkceChallenge,
  type PartnerConnectionsRepository,
} from "./domains/partnerConnections.js";
import { createPgPartnerPromoCodesRepository } from "./domains/partnerPromoCodes.js";
import {
  deliverPartnerWebhooks,
  deriveWebhookSigningSecret,
  partnerJobPoolConfig,
  webhookSignature,
} from "./domains/partnerWebhooks.js";
import {
  createHotelSetupOrdinaryLoginFixture,
  type HotelSetupOrdinaryLoginFixture,
} from "./hotelSetupOrdinaryLogin.fixture.js";
import { registerPartnerApp } from "./platform/partnerAppRegistration.js";
import { installPostgresPoolRuntime } from "./platform/postgresRuntime.js";

/**
 * VAY-2438: bookings that used a connected partner app's code reach its webhook, signed, as
 * booking.confirmed / changed / cancelled with the booking as it is now and no guest data; failed
 * sends are retried; a disconnect sends connection.revoked and stops the updates. Real PostgreSQL,
 * written by the ordinary API login; the webhook is a local HTTP server.
 */
const url = process.env["TEST_DATABASE_URL"];
const hotelId = randomUUID();
const ownerId = randomUUID();
const signingKey = randomBytes(32);
const BOOKING_KEYS = [
  "bookingId",
  "reference",
  "version",
  "status",
  "promoCode",
  "promoCodeId",
  "checkIn",
  "checkOut",
  "roomCount",
  "currency",
  "totalAmount",
  "extrasAmount",
  "discountAmount",
  "confirmedAt",
  "cancelledAt",
];

type Received = { headers: IncomingHttpHeaders; body: string };
type SentEvent = {
  id: string;
  type: string;
  occurredAt: string;
  hotelId: string;
  booking?: { bookingId: string; version: number } & Record<string, unknown>;
};

describe.skipIf(!url)("signed booking updates for partner codes (VAY-2438)", () => {
  let admin: pg.Client;
  let fixture: HotelSetupOrdinaryLoginFixture;
  let pool: pg.Pool;
  let connections: PartnerConnectionsRepository;
  let server: Server;
  let clientId: string;
  let promoCodeId: string;
  const received: Received[] = [];
  let answer = 200;
  let clock = Date.now();
  const now = () => new Date(clock);
  const sweep = () => runPartnerBookingSweep({ pool, now });
  const deliver = (log?: { error: (details: Record<string, unknown>, message: string) => void }) =>
    deliverPartnerWebhooks({ pool, signingKey, now, ...(log ? { log } : {}) });
  const events = () => received.map((r) => JSON.parse(r.body) as SentEvent);

  async function insertBooking(lifecycle: string, withCode = true) {
    const bookingId = randomUUID();
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, lifecycle_status, check_in, check_out, currency,
          total_amount, room_count)
       VALUES ($1, $2, $3, $4, '2026-12-01', '2026-12-04', 'EUR', 420.00, 1)`,
      [bookingId, hotelId, `VAY-${bookingId.slice(0, 8).toUpperCase()}`, lifecycle],
    );
    if (lifecycle === "confirmed")
      await admin.query(
        `INSERT INTO booking.booking_status_events
           (guest_booking_id, event_type, from_status, to_status, actor_type, occurred_at)
         VALUES ($1, 'guest_booking.created', 'draft', 'confirmed', 'guest', now() - interval '1 hour')`,
        [bookingId],
      );
    // As checkout records a code since VAY-2566: the application and one more use, together.
    if (withCode)
      await admin.query(
        `WITH consumed AS (
           UPDATE booking.promo_definitions SET current_uses = current_uses + 1
           WHERE id = $3 RETURNING id
         )
         INSERT INTO booking.promo_applications
           (property_id, guest_booking_id, promo_code, application_status, discount_amount, currency,
            promo_definition_id, metadata)
         SELECT $1, $2, 'MIA10', 'applied', 46.67, 'EUR', id,
                '{"version":"booking.quote-promo.v1","discountMinor":"4667"}'::jsonb
         FROM consumed`,
        [hotelId, bookingId, promoCodeId],
      );
    return bookingId;
  }

  beforeAll(async () => {
    const endpoint = new URL(url!);
    if (
      !["127.0.0.1", "localhost"].includes(endpoint.hostname) ||
      !/(^|[_-])test([_-]|$)/i.test(endpoint.pathname.slice(1))
    )
      throw new Error("Local test DB required");
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received.push({ headers: request.headers, body });
        response.statusCode = answer;
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $1::text, 'Hotel Alpina')`,
      [hotelId],
    );
    await admin.query(`INSERT INTO identity.users (id, email) VALUES ($1, $2)`, [
      ownerId,
      `${ownerId}@example.test`,
    ]);
    // Other partner suites in this database leave their own events queued (connection.revoked to
    // addresses that don't answer); this suite only delivers its own.
    await admin.query(
      `UPDATE platform.outbox_events SET status = 'canceled', leased_until = NULL
       WHERE destination = 'partner_webhook' AND status IN ('pending', 'leased')`,
    );
    fixture = await createHotelSetupOrdinaryLoginFixture(admin, url!);
    pool = new pg.Pool({ connectionString: fixture.connectionString, max: 3 });
    connections = createPgPartnerConnectionsRepository({
      pool,
      publicSite: { findProfileBySlug: async () => null },
    });
    clientId = (
      await registerPartnerApp(pool, {
        name: "Partner Webhooks",
        redirectUris: ["https://partner.example/callback"],
        scopes: ["promo_codes", "bookings"],
        webhookUrl: `http://127.0.0.1:${port}/vayada`,
        contactEmail: null,
        termsVersion: "partner-contract-2026-10-31",
      })
    ).clientId;
    const app = (await connections.findApp(clientId))!;
    await connections.approve({
      request: {
        app,
        redirectUri: "https://partner.example/callback",
        scopes: ["promo_codes", "bookings"],
        codeChallenge: pkceChallenge(randomBytes(32).toString("base64url")),
        state: null,
      },
      propertyId: hotelId,
      approvedByUserId: ownerId,
    });
    const connectionId = (await connections.listConnections(hotelId))[0]!.connectionId;
    const code = await createPgPartnerPromoCodesRepository({ pool }).create(
      { appId: app.appId, propertyId: hotelId, connectionId },
      {
        code: "MIA10",
        discountType: "percentage",
        discountValue: "10",
        minBookingValue: null,
        applicableRoomIds: null,
        validFrom: null,
        validUntil: null,
        stayDateFrom: null,
        stayDateUntil: null,
        isActive: true,
        maxUses: 2147483647,
        externalId: "cl-1",
      },
    );
    promoCodeId = code!.promoCodeId;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await fixture?.drop();
    await admin?.end();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it("sends a confirmed booking with the code once, signed, with extras and no guest data", async () => {
    const bookingId = await insertBooking("confirmed");
    await admin.query(
      `INSERT INTO booking.booking_addon_selections (property_id, guest_booking_id, total_amount, currency)
       VALUES ($1, $2, 30.00, 'EUR')`,
      [hotelId, bookingId],
    );
    await insertBooking("pending_payment"); // never confirmed: never reported

    expect(await sweep()).toEqual({ queued: 1, failed: [] });
    expect(await sweep()).toEqual({ queued: 0, failed: [] });
    expect(await deliver()).toEqual({ delivered: 1, retrying: 0, failed: [] });

    const [delivery] = received;
    const secret = deriveWebhookSigningSecret(signingKey, clientId, 1);
    const t = Number(/^t=(\d+),/.exec(String(delivery!.headers["vayada-signature"]))![1]);
    expect(delivery!.headers["vayada-signature"]).toBe(webhookSignature(secret, delivery!.body, t));
    expect(delivery!.headers["content-type"]).toBe("application/json");

    const event = JSON.parse(delivery!.body);
    expect(Object.keys(event).sort()).toEqual(["booking", "hotelId", "id", "occurredAt", "type"]);
    expect(event).toMatchObject({ type: "booking.confirmed", hotelId });
    expect(Object.keys(event.booking).sort()).toEqual([...BOOKING_KEYS].sort());
    expect(event.booking).toEqual({
      bookingId,
      reference: `VAY-${bookingId.slice(0, 8).toUpperCase()}`,
      version: 1,
      status: "confirmed",
      promoCode: "MIA10",
      promoCodeId,
      checkIn: "2026-12-01",
      checkOut: "2026-12-04",
      roomCount: 1,
      currency: "EUR",
      totalAmount: "420.00",
      extrasAmount: "30.00",
      discountAmount: "46.67",
      confirmedAt: expect.any(String),
      cancelledAt: null,
    });
    const row = await admin.query(
      "SELECT status, attempts_count FROM platform.outbox_events WHERE outbox_key = $1",
      [event.id],
    );
    expect(row.rows[0]).toEqual({ status: "published", attempts_count: 1 });
  });

  it("sends changes and a cancellation as the next versions, the cancellation still naming its code", async () => {
    received.length = 0;
    const bookingId = await insertBooking("confirmed");
    await sweep();
    await admin.query("UPDATE booking.guest_bookings SET check_out = '2026-12-05' WHERE id = $1", [
      bookingId,
    ]);
    await sweep();
    const uses = async () =>
      (
        await admin.query<{ n: number }>(
          "SELECT current_uses AS n FROM booking.promo_definitions WHERE id = $1",
          [promoCodeId],
        )
      ).rows[0]!.n;
    const usesBefore = await uses();
    // As every cancel and lapse path does (VAY-2566): the booking is cancelled and the code's use
    // given back in one transaction, by the API login.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE booking.guest_bookings SET lifecycle_status = 'canceled' WHERE id = $1",
        [bookingId],
      );
      await client.query(
        `INSERT INTO booking.booking_status_events
           (guest_booking_id, event_type, from_status, to_status, actor_type)
         VALUES ($1, 'guest_booking.canceled', 'confirmed', 'canceled', 'guest')`,
        [bookingId],
      );
      await reverseTargetPromoRedemption(client, hotelId, bookingId, now());
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(await uses()).toBe(usesBefore - 1);
    await sweep();
    await deliver();
    // Delivered in any order (they were queued at the same instant); version orders them.
    const mine = events()
      .filter((e) => e.booking?.bookingId === bookingId)
      .sort((x, y) => x.booking!.version - y.booking!.version);
    expect(mine.map((e) => [e.type, e.booking!.version])).toEqual([
      ["booking.confirmed", 1],
      ["booking.changed", 2],
      ["booking.cancelled", 3],
    ]);
    expect(mine[1]!.booking!.checkOut).toBe("2026-12-05");
    expect(mine[2]!.booking!).toMatchObject({
      status: "cancelled",
      cancelledAt: expect.any(String),
      promoCode: "MIA10",
      promoCodeId,
      discountAmount: "46.67",
    });
  });

  it("sends booking.checked_out once every room is checked out, and booking.no_show once every room is a no-show (VAY-2439)", async () => {
    received.length = 0;
    const roomTypeId = randomUUID();
    await admin.query(
      `INSERT INTO pms.room_types (id, property_id, name, base_rate_amount, currency)
       VALUES ($1::uuid, $2::uuid, 'Double', 100, 'EUR')`,
      [roomTypeId, hotelId],
    );
    const rooms = async (bookingId: string) =>
      (
        await admin.query<{ id: string }>(
          `INSERT INTO pms.operational_booking_assignments
             (property_id, guest_booking_id, room_type_id, position, assignment_status)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'in_house'), ($1::uuid, $2::uuid, $3::uuid, 2, 'in_house')
           RETURNING id::text`,
          [hotelId, bookingId, roomTypeId],
        )
      ).rows.map((r) => r.id);
    // As the check-out command and the room status change write a check-out; a no-show lives only in
    // the payload (assignment_status has no no_show).
    const setStatus = (ids: string[], status: "checked_out" | "no_show") =>
      admin.query(
        `UPDATE pms.operational_booking_assignments
         SET assignment_status = CASE WHEN $2 = 'checked_out' THEN 'checked_out' ELSE assignment_status END,
             assignment_payload = jsonb_set(assignment_payload, '{operationalStatus}', to_jsonb($2::text))
         WHERE id = ANY($1::uuid[])`,
        [ids, status],
      );

    const stayed = await insertBooking("confirmed");
    const [first, second] = await rooms(stayed);
    await sweep();
    await setStatus([first!], "checked_out");
    expect(await sweep()).toEqual({ queued: 0, failed: [] }); // one room still in house
    await setStatus([second!], "checked_out");
    expect(await sweep()).toEqual({ queued: 1, failed: [] });

    const missed = await insertBooking("confirmed");
    const missedRooms = await rooms(missed);
    await sweep();
    await setStatus(missedRooms, "no_show");
    expect(await sweep()).toEqual({ queued: 1, failed: [] });

    await deliver();
    const of = (bookingId: string) =>
      events()
        .filter((e) => e.booking?.bookingId === bookingId)
        .sort((x, y) => x.booking!.version - y.booking!.version);
    expect(of(stayed).map((e) => [e.type, e.booking!.version, e.booking!.status])).toEqual([
      ["booking.confirmed", 1, "confirmed"],
      ["booking.checked_out", 2, "checked_out"],
    ]);
    expect(of(stayed)[1]!.booking).toMatchObject({ promoCode: "MIA10", cancelledAt: null });
    expect(of(missed).map((e) => [e.type, e.booking!.version, e.booking!.status])).toEqual([
      ["booking.confirmed", 1, "confirmed"],
      ["booking.no_show", 2, "no_show"],
    ]);
  });

  it("reports a code taken off a confirmed booking as promoCode null", async () => {
    received.length = 0;
    const bookingId = await insertBooking("confirmed");
    await sweep();
    await admin.query(
      "UPDATE booking.promo_applications SET application_status = 'reversed' WHERE guest_booking_id = $1",
      [bookingId],
    );
    await sweep();
    await deliver();
    const mine = events()
      .filter((e) => e.booking?.bookingId === bookingId)
      .sort((x, y) => x.booking!.version - y.booking!.version);
    expect(mine.map((e) => e.type)).toEqual(["booking.confirmed", "booking.changed"]);
    expect(mine[1]!.booking!).toMatchObject({
      status: "confirmed",
      promoCode: null,
      promoCodeId: null,
      discountAmount: "0.00",
    });
  });

  it("retries a failed send on the contract's schedule and marks it failed after the last try", async () => {
    received.length = 0;
    const bookingId = await insertBooking("confirmed");
    await sweep();
    answer = 500;
    expect(await deliver()).toEqual({ delivered: 0, retrying: 1, failed: [] });
    const outbox = async () =>
      (
        await admin.query(
          `SELECT status, attempts_count AS attempts, available_at AS "availableAt", outbox_metadata->>'lastOutcome' AS outcome
           FROM platform.outbox_events
           WHERE destination = 'partner_webhook' AND payload#>>'{booking,bookingId}' = $1`,
          [bookingId],
        )
      ).rows[0];
    const first = await outbox();
    expect(first).toMatchObject({ status: "pending", attempts: 1, outcome: "http_500" });
    expect(new Date(first.availableAt).getTime() - clock).toBeGreaterThanOrEqual(59_000);
    expect(await deliver()).toEqual({ delivered: 0, retrying: 0, failed: [] }); // not due yet

    clock += 61_000;
    answer = 200;
    expect(await deliver()).toEqual({ delivered: 1, retrying: 0, failed: [] });
    expect((await outbox()).status).toBe("published");

    // The last try: one attempt left, fails, and is marked failed where the team sees it.
    const other = await insertBooking("confirmed");
    await sweep();
    await admin.query(
      `UPDATE platform.outbox_events SET attempts_count = max_attempts - 1
       WHERE destination = 'partner_webhook' AND payload#>>'{booking,bookingId}' = $1`,
      [other],
    );
    answer = 503;
    const log = { error: vi.fn() };
    const result = await deliver(log);
    expect(result.failed).toHaveLength(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ clientId, attempts: 17, outcome: "http_503" }),
      "Partner webhook event failed for good",
    );
    answer = 200;
  });

  it("reads back each booking exactly as its last event described it, a page at a time (VAY-2440)", async () => {
    received.length = 0;
    const changed = await insertBooking("confirmed");
    const kept = await insertBooking("confirmed");
    await sweep();
    await admin.query("UPDATE booking.guest_bookings SET check_out = '2026-12-06' WHERE id = $1", [
      changed,
    ]);
    await sweep();
    await deliver();
    const lastSent = new Map<string, SentEvent["booking"]>();
    for (const event of events())
      if (
        event.booking &&
        (lastSent.get(event.booking.bookingId)?.version ?? 0) < event.booking.version
      )
        lastSent.set(event.booking.bookingId, event.booking);
    expect(lastSent.get(changed)).toMatchObject({ version: 2, checkOut: "2026-12-06" });

    const reads = createPgPartnerBookingsRepository({ pool });
    const scope = { appId: (await connections.findApp(clientId))!.appId, propertyId: hotelId };
    const listed: NonNullable<SentEvent["booking"]>[] = [];
    let after: PartnerBookingsCursor | null = null;
    let pages = 0;
    do {
      const page = await reads.list(scope, { updatedSince: null, after, limit: 1 });
      listed.push(...page.bookings);
      after = page.next;
      pages += 1;
    } while (after && pages < 100);
    expect(pages).toBeGreaterThan(1);
    expect(listed.find((b) => b.bookingId === changed)).toEqual(lastSent.get(changed));
    expect(listed.find((b) => b.bookingId === kept)).toEqual(lastSent.get(kept));
    expect(new Set(listed.map((b) => b.bookingId)).size).toBe(listed.length); // no repeats
    expect(await reads.find(scope, changed)).toEqual(lastSent.get(changed));

    const later = await reads.list(scope, {
      updatedSince: new Date(clock + 60_000),
      after: null,
      limit: 100,
    });
    expect(later).toEqual({ bookings: [], next: null });
    // Another app, or another hotel, sees none of them.
    expect(await reads.find({ ...scope, appId: randomUUID() }, changed)).toBeNull();
    expect(await reads.find({ ...scope, propertyId: randomUUID() }, changed)).toBeNull();
  });

  it("sends connection.revoked when the hotel disconnects, drops what was still queued, and sends nothing after it", async () => {
    received.length = 0;
    const queuedId = await insertBooking("confirmed");
    expect((await sweep()).queued).toBe(1); // queued, not sent yet
    const connection = (await connections.listConnections(hotelId))[0]!;
    await connections.disconnect({
      propertyId: hotelId,
      connectionId: connection.connectionId,
      userId: ownerId,
    });
    const afterId = await insertBooking("confirmed");
    expect((await sweep()).queued).toBe(0);
    await deliver();
    expect(events()).toEqual([
      {
        id: expect.any(String),
        type: "connection.revoked",
        occurredAt: expect.any(String),
        hotelId,
      },
    ]);
    const dropped = await admin.query(
      `SELECT status FROM platform.outbox_events
       WHERE destination = 'partner_webhook' AND payload#>>'{booking,bookingId}' = $1`,
      [queuedId],
    );
    expect(dropped.rows).toEqual([{ status: "canceled" }]);
    expect(events().some((e) => e.booking?.bookingId === afterId)).toBe(false);
  });

  it("sends nothing for a hotel that approved the app without the bookings scope", async () => {
    received.length = 0;
    const otherHotel = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $1::text, 'Seeblick')`,
      [otherHotel],
    );
    const app = (await connections.findApp(clientId))!;
    await connections.approve({
      request: {
        app,
        redirectUri: "https://partner.example/callback",
        scopes: ["promo_codes"],
        codeChallenge: pkceChallenge(randomBytes(32).toString("base64url")),
        state: null,
      },
      propertyId: otherHotel,
      approvedByUserId: ownerId,
    });
    const connectionId = (await connections.listConnections(otherHotel))[0]!.connectionId;
    const code = await createPgPartnerPromoCodesRepository({ pool }).create(
      { appId: app.appId, propertyId: otherHotel, connectionId },
      {
        code: "SEE5",
        discountType: "percentage",
        discountValue: "5",
        minBookingValue: null,
        applicableRoomIds: null,
        validFrom: null,
        validUntil: null,
        stayDateFrom: null,
        stayDateUntil: null,
        isActive: true,
        maxUses: 10,
        externalId: null,
      },
    );
    const bookingId = randomUUID();
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, lifecycle_status, check_in, check_out, currency, total_amount)
       VALUES ($1, $2, $3, 'confirmed', '2026-12-01', '2026-12-03', 'EUR', 200.00)`,
      [bookingId, otherHotel, `VAY-${bookingId.slice(0, 8)}`],
    );
    await admin.query(
      `INSERT INTO booking.promo_applications
         (property_id, guest_booking_id, promo_code, application_status, discount_amount, currency, promo_definition_id)
       VALUES ($1, $2, 'SEE5', 'applied', 10.00, 'EUR', $3)`,
      [otherHotel, bookingId, code!.promoCodeId],
    );
    expect((await sweep()).queued).toBe(0);
  });

  it("runs each job on one connection of its own that gives up on a held lock instead of waiting", async () => {
    // As in production: next-api's pool runtime decides what a pool really gets.
    const postgres = { Pool: pg.Pool };
    const runtime = installPostgresPoolRuntime(postgres);
    const shared = new postgres.Pool({ connectionString: fixture.connectionString });
    const sweepPool = new postgres.Pool(partnerJobPoolConfig(fixture.connectionString, "sweep"));
    const deliveryPool = new postgres.Pool(
      partnerJobPoolConfig(fixture.connectionString, "delivery"),
    );
    let locked = false;
    try {
      expect(runtime.snapshot()).toMatchObject({ physicalPoolCount: 3, maxConnections: 10 });
      const settings = await sweepPool.query<Record<string, string>>(
        `SELECT current_setting('application_name') AS app,
                current_setting('statement_timeout') AS statement,
                current_setting('lock_timeout') AS lock,
                current_setting('idle_in_transaction_session_timeout') AS idle`,
      );
      expect(settings.rows[0]).toEqual({
        app: "vayada-partner-sweep",
        statement: "30s",
        lock: "5s",
        idle: "1min",
      });

      // Another session holds what each job reads: each gives up after 5 s (SQLSTATE 55P03) and tries
      // again on its next tick, instead of waiting for as long as the lock is held.
      await admin.query("BEGIN");
      locked = true;
      await admin.query(
        `LOCK TABLE distribution.partner_booking_states, distribution.external_api_clients
         IN ACCESS EXCLUSIVE MODE`,
      );
      // Each run is cut off at 10 s, so a job that waits regardless releases the lock before asserting.
      const outcomes: { outcome: unknown; ms: number }[] = [];
      for (const run of [
        () => runPartnerBookingSweep({ pool: sweepPool, now }),
        () => deliverPartnerWebhooks({ pool: deliveryPool, signingKey, now }),
      ]) {
        const started = Date.now();
        const outcome = await Promise.race([
          run().then(
            () => "finished",
            (error: unknown) => error,
          ),
          new Promise((resolve) => setTimeout(() => resolve("still waiting"), 10_000).unref()),
        ]);
        outcomes.push({ outcome, ms: Date.now() - started });
      }
      await admin.query("ROLLBACK");
      locked = false;
      for (const { outcome, ms } of outcomes) {
        expect(outcome).toMatchObject({ code: "55P03" });
        expect(ms).toBeLessThan(9_000);
      }

      // And they work again once the lock is gone.
      expect(await runPartnerBookingSweep({ pool: sweepPool, now })).toEqual({
        queued: 0,
        failed: [],
      });
    } finally {
      if (locked) await admin.query("ROLLBACK");
      await Promise.all([shared, sweepPool, deliveryPool].map((pool) => pool.end()));
      await runtime.close();
    }
  }, 30_000);
});
