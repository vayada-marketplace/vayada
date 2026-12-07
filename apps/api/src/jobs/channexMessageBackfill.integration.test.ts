import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHotelSetupOrdinaryLoginFixture } from "../hotelSetupOrdinaryLogin.fixture.js";
import {
  applyChannexMessageBackfill,
  planChannexMessageBackfill,
  summarizeChannexMessageBackfillPlan,
} from "./channexMessageBackfill.js";

const URL = process.env["TEST_DATABASE_URL"];
const P = "26050000-0000-4000-8000-000000000001";
const CONNECTION = "26050000-0000-4000-8000-000000000002";
const BOOKING = "26050000-0000-4000-8000-000000000003";
const OLD_BOOKING = "26050000-0000-4000-8000-000000000004";
const EXISTING_THREAD = "26050000-0000-4000-8000-000000000005";
const CHX = "chx-vay-2605-backfill";
const FROM = "2026-12-06";

if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

type Fake = {
  bookings: Record<string, unknown>[];
  threads: Record<string, unknown>[];
  messages: Map<string, Record<string, unknown>[]>;
  requests: string[];
};

describe.skipIf(!URL)("Channex message backfill (PostgreSQL, VAY-2605)", () => {
  const db = new pg.Pool({ connectionString: URL ?? "postgresql://disabled", max: 4 });
  const fake: Fake = { bookings: [], threads: [], messages: new Map(), requests: [] };

  beforeAll(async () => {
    await cleanup();
    await db.query(
      `INSERT INTO hotel_catalog.properties(id, public_id, display_name, lifecycle_status)
       VALUES($1::uuid, 'vay-2605-backfill', 'VAY 2605 Backfill', 'active')`,
      [P],
    );
    await db.query(
      `INSERT INTO pms.channel_binding_claims
         (property_id, provider, external_property_id, claim_state, claim_source)
       VALUES($1::uuid, 'channex', $2, 'active', 'repair')`,
      [P, CHX],
    );
    await db.query(
      `INSERT INTO pms.channel_connections
         (id, property_id, provider, connection_status, external_property_id,
          capabilities, messaging_app_installed)
       VALUES($1::uuid, $2::uuid, 'channex', 'connected', $3, ARRAY['message'], TRUE)`,
      [CONNECTION, P, CHX],
    );
    await db.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, lifecycle_status, check_in, check_out, currency)
       VALUES($1::uuid, $3::uuid, 'BOOK-2605-UPCOMING', 'confirmed', '2026-12-20', '2026-12-23', 'EUR'),
             ($2::uuid, $3::uuid, 'BOOK-2605-OLD', 'confirmed', '2026-10-01', '2026-10-03', 'EUR')`,
      [BOOKING, OLD_BOOKING, P],
    );
    await db.query(
      `INSERT INTO pms.channel_booking_mappings
         (property_id, connection_id, guest_booking_id, external_booking_id, channel,
          channel_room_index, sync_status)
       VALUES($1::uuid, $2::uuid, $3::uuid, 'chx-booking-upcoming', 'channex', 0, 'active')`,
      [P, CONNECTION, BOOKING],
    );
    // A conversation the message webhook already imported, with one recent guest message.
    await db.query(
      `INSERT INTO pms.message_threads
         (id, property_id, source, source_thread_id, source_booking_id, provider_channel,
          attention_state, delivery_channel, conversation_context_state, unread_count, version)
       VALUES($1::uuid, $2::uuid, 'channex', 'thread-existing', 'chx-booking-existing',
              'booking.com', 'needs_attention', 'ota', 'unlinked', 1, 3)`,
      [EXISTING_THREAD, P],
    );
    await db.query(
      `INSERT INTO pms.messages
         (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at,
          pii_retention_until)
       VALUES($1::uuid, $2::uuid, 'm-existing-recent', 'inbound', 'guest', 'Recent',
              '2026-12-05T10:00:00Z', '2027-12-05')`,
      [P, EXISTING_THREAD],
    );
    await db.query(
      `UPDATE pms.message_threads
       SET last_message_at = '2026-12-05T10:00:00Z', last_message_preview = 'Recent',
           last_message_direction = 'inbound'
       WHERE id = $1::uuid`,
      [EXISTING_THREAD],
    );

    fake.bookings = [
      channexBooking("chx-booking-upcoming", "new", "2026-12-23"),
      channexBooking("chx-booking-existing", "modified", "2026-12-08"),
      channexBooking("chx-booking-unmapped", "new", "2027-01-04"),
      channexBooking("chx-booking-cancelled", "cancelled", "2026-12-30"),
    ];
    fake.threads = [
      channexThread("thread-upcoming", "chx-booking-upcoming", "BookingCom"),
      channexThread("thread-existing", "chx-booking-existing", "BookingCom"),
      channexThread("thread-unmapped", "chx-booking-unmapped", "AirBNB"),
      channexThread("thread-cancelled", "chx-booking-cancelled", "BookingCom"),
      channexThread("thread-past", "chx-booking-past", "BookingCom"),
      channexThread("thread-inquiry", null, "AirBNB"),
    ];
    fake.messages.set("thread-upcoming", [
      channexMessage(
        "thread-upcoming",
        "m-up-1",
        "guest",
        "Can we arrive early?",
        "2026-11-20T08:00:00Z",
      ),
      channexMessage(
        "thread-upcoming",
        "m-up-2",
        "property",
        "Yes, from 11:00.",
        "2026-11-20T09:00:00Z",
      ),
      channexMessage("thread-upcoming", "m-up-photo", "guest", "", "2026-11-20T09:30:00Z", [
        "https://app.channex.io/api/v1/attachments/photo.jpg",
      ]),
      channexMessage(
        "thread-upcoming",
        "m-up-agent",
        "agent",
        "Support note",
        "2026-11-20T10:00:00Z",
      ),
    ]);
    fake.messages.set("thread-existing", [
      channexMessage(
        "thread-existing",
        "m-existing-old",
        "property",
        "Thanks for booking",
        "2026-11-01T12:00:00Z",
      ),
      channexMessage(
        "thread-existing",
        "m-existing-recent",
        "guest",
        "Recent",
        "2026-12-05T10:00:00Z",
      ),
    ]);
    fake.messages.set("thread-unmapped", [
      channexMessage(
        "thread-unmapped",
        "m-unmapped-1",
        "guest",
        "Hello host",
        "2026-11-28T07:00:00Z",
      ),
    ]);
    fake.messages.set("thread-cancelled", [
      channexMessage(
        "thread-cancelled",
        "m-cancelled-1",
        "guest",
        "Cancelled stay",
        "2026-11-02T07:00:00Z",
      ),
    ]);
  });

  afterAll(async () => {
    await cleanup();
    await db.end();
  });

  it("plans read-only, then imports current and upcoming stays' conversations as read on the runtime login", async () => {
    const runtime = await createHotelSetupOrdinaryLoginFixture(db, URL!);
    const pool = new pg.Pool({ connectionString: runtime.connectionString, max: 2 });
    try {
      const before = await counts();
      const plan = await planChannexMessageBackfill({
        pool,
        source,
        propertyIds: [P],
        departingFrom: FROM,
      });
      expect(await counts()).toEqual(before);
      expect(summarizeChannexMessageBackfillPlan(plan).totals).toEqual({
        threadsSelected: 3,
        threadsInInbox: 1,
        threadsToCreate: 2,
        threadsLinkedToPmsBooking: 1,
        messagesToInsert: 4,
        inbound: 2,
        outbound: 2,
        messagesAlreadyInInbox: 1,
        attachmentOnlySkipped: 1,
        attachmentsNotCopied: 0,
        unsupportedSkipped: 1,
      });
      // Only reads reach Channex.
      expect(fake.requests.every((request) => request.startsWith("GET "))).toBe(true);
      expect(fake.requests.some((request) => request.includes("thread-cancelled"))).toBe(false);

      await expect(
        applyChannexMessageBackfill({
          pool,
          source,
          propertyIds: [P],
          departingFrom: FROM,
          planSha256: "0".repeat(64),
        }),
      ).rejects.toMatchObject({ code: "plan_changed" });
      expect(await counts()).toEqual(before);

      const progress: unknown[] = [];
      const result = await applyChannexMessageBackfill({
        pool,
        source,
        propertyIds: [P],
        departingFrom: FROM,
        planSha256: plan.planSha256,
        onProgress: (line) => progress.push(line),
      });
      expect(result).toEqual({
        threadsCreated: 2,
        threadsExtended: 1,
        messagesInserted: 4,
        duplicates: 0,
      });
      expect(progress).toHaveLength(3);

      // A new conversation arrives done and read, linked to its PMS booking, newest message last.
      expect(await thread("thread-upcoming")).toMatchObject({
        attentionState: "done",
        doneReason: "channex_history_import",
        unreadCount: 0,
        guestBookingId: BOOKING,
        conversationContextState: "linked",
        providerChannel: "booking.com",
        lastMessagePreview: "Yes, from 11:00.",
        messages: 2,
      });
      expect(await thread("thread-unmapped")).toMatchObject({
        attentionState: "done",
        unreadCount: 0,
        guestBookingId: null,
        providerChannel: "airbnb",
        messages: 1,
      });
      // The conversation already in the Inbox keeps its state; the older message goes before it.
      expect(await thread("thread-existing")).toMatchObject({
        attentionState: "needs_attention",
        unreadCount: 1,
        lastMessagePreview: "Recent",
        messages: 2,
      });
      expect(await thread("thread-cancelled")).toBeNull();
      expect(await thread("thread-past")).toBeNull();
      expect(
        (
          await db.query(
            `SELECT count(*)::int AS count FROM platform.product_audit_events
             WHERE property_id = $1::uuid AND action = 'pms.inbox.message.ingested'
               AND audit_metadata ->> 'historyImport' = 'true'`,
            [P],
          )
        ).rows[0].count,
      ).toBe(4);

      // A second run finds nothing left to import.
      const again = await planChannexMessageBackfill({
        pool,
        source,
        propertyIds: [P],
        departingFrom: FROM,
      });
      expect(again.threads).toEqual([]);
      expect(summarizeChannexMessageBackfillPlan(again).totals.messagesToInsert).toBe(0);
    } finally {
      await pool.end();
      await runtime.drop();
    }
  }, 30_000);

  it("refuses a hotel whose Channex connection is not ready for messages", async () => {
    await db.query(
      `UPDATE pms.channel_connections SET messaging_app_installed = FALSE WHERE id = $1::uuid`,
      [CONNECTION],
    );
    try {
      await expect(
        planChannexMessageBackfill({ pool: db, source, propertyIds: [P], departingFrom: FROM }),
      ).rejects.toMatchObject({ code: "connection_not_ready" });
    } finally {
      await db.query(
        `UPDATE pms.channel_connections SET messaging_app_installed = TRUE WHERE id = $1::uuid`,
        [CONNECTION],
      );
    }
  });

  const source = {
    apiBaseUrl: "https://app.channex.io",
    apiKey: "secret",
    fetch: (async (input: string | globalThis.URL | Request, init?: RequestInit) => {
      const url = new globalThis.URL(input instanceof Request ? input.url : String(input));
      fake.requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
      const parts = url.pathname.replace("/api/v1/", "").split("/");
      const page = Number(url.searchParams.get("pagination[page]") ?? "1");
      const list = (items: Record<string, unknown>[]) =>
        Response.json({ data: page === 1 ? items : [] });
      if (parts[0] === "bookings") {
        if (url.searchParams.get("filter[property_id]") !== CHX) return list([]);
        const from = url.searchParams.get("filter[departure_date][gte]") ?? "";
        return list(
          fake.bookings.filter(
            (booking) =>
              String((booking["attributes"] as Record<string, unknown>)["departure_date"]) >= from,
          ),
        );
      }
      if (parts[0] === "message_threads" && parts.length === 1)
        return list(url.searchParams.get("filter[property_id]") === CHX ? fake.threads : []);
      if (parts[0] === "message_threads" && parts[2] === "messages")
        return list(fake.messages.get(decodeURIComponent(parts[1]!)) ?? []);
      if (parts[0] === "message_threads" && parts.length === 2) {
        const found = fake.threads.find((item) => item["id"] === decodeURIComponent(parts[1]!));
        return found ? Response.json({ data: found }) : new Response(null, { status: 404 });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch,
  };

  function channexBooking(id: string, status: string, departure: string) {
    return { id, type: "booking", attributes: { status, departure_date: departure } };
  }

  function channexThread(id: string, bookingId: string | null, provider: string) {
    return {
      id,
      type: "message_thread",
      attributes: { provider, title: "Guest", is_closed: false },
      relationships: {
        property: { data: { id: CHX, type: "property" } },
        booking: { data: bookingId ? { id: bookingId, type: "booking" } : null },
      },
    };
  }

  function channexMessage(
    threadId: string,
    id: string,
    sender: string,
    body: string,
    insertedAt: string,
    attachments: string[] = [],
  ) {
    return {
      id,
      type: "message",
      attributes: {
        message: body,
        sender,
        attachments,
        inserted_at: insertedAt,
        meta: { name: "Guest", role: sender },
      },
      relationships: { message_thread: { data: { id: threadId, type: "message_thread" } } },
    };
  }

  async function counts() {
    return (
      await db.query<{ threads: number; messages: number }>(
        `SELECT (SELECT count(*)::int FROM pms.message_threads WHERE property_id = $1::uuid) AS threads,
                (SELECT count(*)::int FROM pms.messages WHERE property_id = $1::uuid) AS messages`,
        [P],
      )
    ).rows[0];
  }

  async function thread(sourceThreadId: string) {
    return (
      (
        await db.query(
          `SELECT thread.attention_state AS "attentionState", thread.done_reason AS "doneReason",
                  thread.unread_count AS "unreadCount", thread.guest_booking_id::text AS "guestBookingId",
                  thread.conversation_context_state AS "conversationContextState",
                  thread.provider_channel AS "providerChannel",
                  thread.last_message_preview AS "lastMessagePreview",
                  (SELECT count(*)::int FROM pms.messages m WHERE m.thread_id = thread.id) AS messages
           FROM pms.message_threads thread
           WHERE thread.property_id = $1::uuid AND thread.source = 'channex'
             AND thread.source_thread_id = $2`,
          [P, sourceThreadId],
        )
      ).rows[0] ?? null
    );
  }

  async function cleanup(): Promise<void> {
    await db.query(
      `BEGIN;
       SET LOCAL session_replication_role = replica;
       DELETE FROM platform.product_audit_events WHERE property_id = '${P}';
       DELETE FROM pms.messages WHERE property_id = '${P}';
       DELETE FROM pms.message_threads WHERE property_id = '${P}';
       DELETE FROM pms.channel_booking_mappings WHERE property_id = '${P}';
       DELETE FROM booking.guest_bookings WHERE property_id = '${P}';
       DELETE FROM pms.channel_connections WHERE property_id = '${P}';
       DELETE FROM pms.channel_binding_claims WHERE property_id = '${P}';
       DELETE FROM hotel_catalog.properties WHERE id = '${P}';
       COMMIT`,
    );
  }
});
