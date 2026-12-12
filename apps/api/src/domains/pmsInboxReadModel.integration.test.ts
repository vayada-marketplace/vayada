import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createPgPmsInboxReadPort } from "./pmsInboxReadModel.js";

// VAY-2650: the Inbox list says who wrote last and whether an AI draft waits; the unread count
// carries the tabs' counts; each hotel message says where it was written. Read against a real
// database.
const URL = process.env["TEST_DATABASE_URL"];
const PROPERTY = "26500000-0000-4000-8000-000000000001";
const OTHER_PROPERTY = "26500000-0000-4000-8000-000000000002";
const GUEST_LAST = "26500000-0000-4000-8000-000000000003";
const HOTEL_LAST = "26500000-0000-4000-8000-000000000004";
const NO_MESSAGES = "26500000-0000-4000-8000-000000000005";
const SNOOZED = "26500000-0000-4000-8000-000000000006";
const DONE = "26500000-0000-4000-8000-000000000007";
const OTHER_THREAD = "26500000-0000-4000-8000-000000000008";
const SNOOZE_JOB = "26500000-0000-4000-8000-000000000009";
const USER = "26500000-0000-4000-8000-000000000010";
const MEMBERSHIP = "26500000-0000-4000-8000-000000000011";
const AI_OPERATION = "26500000-0000-4000-8000-000000000012";
const OTA_THREAD = "26500000-0000-4000-8000-000000000013";
const MIGRATED_THREAD = "26500000-0000-4000-8000-000000000014";
const PROPERTIES = [PROPERTY, OTHER_PROPERTY];

describe.skipIf(!URL)("PostgreSQL PMS Inbox list fields and tab counts (VAY-2650)", () => {
  const admin = new pg.Client({ connectionString: URL });
  const pool = new pg.Pool({ connectionString: URL, max: 2 });
  const read = createPgPmsInboxReadPort({
    connectionString: URL ?? "postgresql://integration-test-disabled",
    pool,
    attachmentMediaAccessEnabled: false,
    // Every email conversation needs its reply route; here none can be answered by email.
    emailReplyRoutes: {
      async resolveReplyRoutes({ propertyId, threads }) {
        return threads.map(({ threadId }) => ({
          propertyId,
          threadId,
          route: {
            state: "held" as const,
            channel: null,
            providerChannel: null,
            reasonCode: "guest_email_unavailable" as const,
          },
        }));
      },
    },
  });

  beforeAll(async () => {
    assertSafeTestDatabase(URL!);
    await admin.connect();
  });

  beforeEach(async () => {
    await cleanup();
    await seed();
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
    await admin.end();
  });

  it("names who wrote the newest message and whether an AI draft waits, in the list and the detail", async () => {
    const page = await read.listThreads({
      propertyId: PROPERTY,
      actorMembershipId: MEMBERSHIP,
      canReadGuestContact: false,
      limit: 50,
    });
    if (!page.ok) throw new Error(page.error.message);
    const byId = new Map(page.value.items.map(({ thread }) => [thread.id, thread]));

    expect(byId.get(GUEST_LAST)).toMatchObject({
      lastMessage: { direction: "inbound", undelivered: false, at: "2026-12-10T10:00:00.000Z" },
      replyDraftWaiting: true,
    });
    expect(byId.get(HOTEL_LAST)).toMatchObject({
      lastMessage: { direction: "outbound", undelivered: false, at: "2026-12-10T11:00:00.000Z" },
      replyDraftWaiting: false,
    });
    expect(byId.get(NO_MESSAGES)).toMatchObject({
      lastMessage: { direction: null, undelivered: false, at: null },
      replyDraftWaiting: false,
    });
    // The hotel's newest reply was held: the guest didn't get it.
    expect(byId.get(SNOOZED)).toMatchObject({
      lastMessage: { direction: "outbound", undelivered: true },
    });
    // The other hotel's draft is not this hotel's.
    expect(byId.has(OTHER_THREAD)).toBe(false);

    const detail = await read.getThread({
      propertyId: PROPERTY,
      threadId: GUEST_LAST,
      canReadGuestContact: false,
      messageLimit: 20,
    });
    expect(detail).toMatchObject({
      ok: true,
      value: { thread: { lastMessage: { direction: "inbound" }, replyDraftWaiting: true } },
    });
  });

  it("counts the Needs reply and Snoozed conversations of one hotel only", async () => {
    await expect(read.unreadCount(PROPERTY)).resolves.toEqual({
      propertyId: PROPERTY,
      threadCount: 2,
      messageCount: 3,
      attentionCounts: { needsAttention: 3, followUp: 1 },
    });
    await expect(read.unreadCount(OTHER_PROPERTY)).resolves.toEqual({
      propertyId: OTHER_PROPERTY,
      threadCount: 0,
      messageCount: 0,
      attentionCounts: { needsAttention: 1, followUp: 0 },
    });

    // A sent draft or a discarded one no longer waits.
    await admin.query("DELETE FROM pms.inbox_reply_drafts WHERE thread_id = $1::uuid", [
      GUEST_LAST,
    ]);
    const page = await read.listThreads({
      propertyId: PROPERTY,
      actorMembershipId: MEMBERSHIP,
      canReadGuestContact: false,
      attentionState: "needs_attention",
      limit: 50,
    });
    if (!page.ok) throw new Error(page.error.message);
    expect(
      page.value.items.map(({ thread }) => [thread.id, thread.replyDraftWaiting]).sort(),
    ).toEqual(
      [
        [GUEST_LAST, false],
        [HOTEL_LAST, false],
        [NO_MESSAGES, false],
      ].sort(),
    );
  });

  it("says where each hotel message was written: vayada, the channel's own tools, or unknown history", async () => {
    await admin.query(
      `INSERT INTO pms.channel_binding_claims
         (property_id, provider, external_property_id, claim_state, claim_source)
       VALUES ($1::uuid, 'channex', 'chx-vay2650', 'active', 'repair'),
              ($2::uuid, 'channex', 'chx-vay2650-other', 'active', 'repair')`,
      [PROPERTY, OTHER_PROPERTY],
    );
    // The hotel's Channex connection row exists from 5 Dec; the handover turned the old system
    // off at the start of 6 Dec, so vayada holds the channel from then on. Another hotel's
    // connection, and this hotel's other provider, from 1 Dec, change nothing here.
    await admin.query(
      `INSERT INTO pms.channel_connections
         (property_id, provider, connection_status, external_property_id, capabilities,
          messaging_app_installed, connection_metadata, created_at)
       VALUES ($1::uuid, 'channex', 'connected', 'chx-vay2650', ARRAY['message'], TRUE,
               '{"channexAttach":{"legacyDisabledAt":"2026-12-06T00:00:00.000Z"}}'::jsonb,
               '2026-12-05T00:00:00Z'),
              ($2::uuid, 'channex', 'connected', 'chx-vay2650-other', ARRAY['message'], TRUE,
               '{}'::jsonb, '2026-12-01T00:00:00Z'),
              ($1::uuid, 'custom', 'connected', NULL, ARRAY['message'], FALSE,
               '{}'::jsonb, '2026-12-01T00:00:00Z')`,
      [PROPERTY, OTHER_PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.message_threads
         (id, property_id, source, source_thread_id, source_booking_id, provider_channel,
          attention_state, delivery_channel, conversation_context_state, unread_count, version,
          last_message_at)
       VALUES ($1::uuid, $2::uuid, 'channex', 'chx-thread-vay2650', 'BDC-2650', 'booking.com',
               'needs_attention', 'ota', 'unlinked', 0, 1, '2026-12-06T13:00:00Z'),
              ($3::uuid, $2::uuid, 'migration', 'old-thread-vay2650', 'BDC-2650-OLD', 'booking.com',
               'needs_attention', 'ota', 'unlinked', 0, 1, '2026-12-06T09:00:00Z')`,
      [OTA_THREAD, PROPERTY, MIGRATED_THREAD],
    );
    const imported = JSON.stringify({ provider: "channex" });
    for (const [thread, text, direction, sentAt, rawPayload, deliveryState, senderUser] of [
      // Imported from Channex's history, before vayada held the connection: an old vayada reply
      // and Booking.com's own message look alike.
      [
        OTA_THREAD,
        "before the connection",
        "outbound",
        "2026-12-04T09:00:00Z",
        imported,
        null,
        null,
      ],
      // The connection row existed, but the old system still sent until the handover.
      [OTA_THREAD, "before the handover", "outbound", "2026-12-05T12:00:00Z", imported, null, null],
      // A conversation the old system kept, not a Channex one.
      [
        MIGRATED_THREAD,
        "on an old-system thread",
        "outbound",
        "2026-12-06T09:00:00Z",
        imported,
        null,
        null,
      ],
      // Imported after, and no echo of a vayada send: written in Booking.com's own tools.
      [OTA_THREAD, "automatic message", "outbound", "2026-12-06T09:00:00Z", imported, null, null],
      // Copied from the old system.
      [OTA_THREAD, "old-system copy", "outbound", "2026-12-06T10:00:00Z", "{}", null, null],
      [OTA_THREAD, "has a staff user", "outbound", "2026-12-06T11:00:00Z", imported, null, USER],
      [OTA_THREAD, "sent from vayada", "outbound", "2026-12-06T12:00:00Z", "{}", "sent", USER],
      [OTA_THREAD, "from the guest", "inbound", "2026-12-06T13:00:00Z", imported, null, null],
    ] as const)
      await admin.query(
        `INSERT INTO pms.messages
           (property_id, thread_id, source_message_id, direction, sender_type, sender_user_id,
            body, sent_at, received_at, raw_payload, delivery_state, delivery_channel)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $3, $7::timestamptz, $7::timestamptz,
                 $8::jsonb, $9, CASE WHEN $9::text IS NULL THEN NULL ELSE 'ota' END)`,
        [
          PROPERTY,
          thread,
          text,
          direction,
          direction === "inbound" ? "guest" : "property_user",
          senderUser,
          sentAt,
          rawPayload,
          deliveryState,
        ],
      );

    const delivery: Record<string, unknown> = {};
    for (const threadId of [OTA_THREAD, MIGRATED_THREAD]) {
      const detail = await read.getThread({
        propertyId: PROPERTY,
        threadId,
        canReadGuestContact: false,
        messageLimit: 20,
      });
      if (!detail.ok) throw new Error(detail.error.message);
      for (const { item } of detail.value.timeline)
        if (item.kind === "message") delivery[item.message.text ?? ""] = item.message.delivery;
    }
    expect(delivery).toMatchObject({
      "before the connection": { state: "sent", origin: "unknown" },
      "before the handover": { state: "sent", origin: "unknown" },
      "on an old-system thread": { state: "sent", origin: "unknown" },
      "automatic message": { state: "sent", channel: "ota", origin: "channel" },
      "old-system copy": { state: "sent", origin: "unknown" },
      "has a staff user": { state: "sent", origin: "unknown" },
      "sent from vayada": { state: "sent", origin: "vayada" },
      "from the guest": null,
    });
  });

  async function seed(): Promise<void> {
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, 'inbox-list-fields@example.test', 'Front Desk', 'active')`,
      [USER],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, 'inbox-list-fields', 'Inbox List Fields'),
              ($2::uuid, 'inbox-list-fields-other', 'Inbox List Fields Other')`,
      [PROPERTY, OTHER_PROPERTY],
    );
    await admin.query(
      `INSERT INTO platform.jobs
         (id, job_key, queue_name, job_type, status, max_attempts, run_after,
          tenant_scope, property_id, resource_product, resource_type, resource_id,
          correlation_id, idempotency_key_hash, payload, job_metadata)
       VALUES
         ($1::uuid, 'pms.inbox.follow-up.release:vay2650', 'pms.inbox.follow-up.release',
          'pms.inbox.follow-up.release', 'pending', 5, now() + interval '1 day', 'property',
          $2::uuid, 'pms', 'message_thread', $3::text, 'vay2650-correlation', repeat('a', 64),
          jsonb_build_object('propertyId', $2::text, 'threadId', $3::text),
          '{"contractVersion":"native-guest-inbox.v2","action":"release_follow_up"}'::jsonb)`,
      [SNOOZE_JOB, PROPERTY, SNOOZED],
    );
    await admin.query(
      `INSERT INTO pms.message_threads
         (id, property_id, source, source_thread_id, attention_state, delivery_channel,
          conversation_context_state, unread_count, version, last_message_at,
          follow_up_at, follow_up_by_membership_id, follow_up_job_id, done_at)
       VALUES
         ($1::uuid, $6::uuid, 'manual', 'guest-last', 'needs_attention', 'email', 'unlinked', 2, 1,
          '2026-12-10T10:00:00Z', NULL, NULL, NULL, NULL),
         ($2::uuid, $6::uuid, 'manual', 'hotel-last', 'needs_attention', 'email', 'unlinked', 0, 1,
          '2026-12-10T11:00:00Z', NULL, NULL, NULL, NULL),
         ($3::uuid, $6::uuid, 'manual', 'no-messages', 'needs_attention', 'email', 'unlinked', 0, 1,
          NULL, NULL, NULL, NULL, NULL),
         ($4::uuid, $6::uuid, 'manual', 'snoozed', 'follow_up', 'email', 'unlinked', 1, 1,
          '2026-12-09T08:00:00Z', '2026-12-12T09:00:00Z', $9::uuid, $8::uuid, NULL),
         ($5::uuid, $6::uuid, 'manual', 'done', 'done', 'email', 'unlinked', 0, 1,
          '2026-12-08T08:00:00Z', NULL, NULL, NULL, '2026-12-08T09:00:00Z'),
         ($10::uuid, $7::uuid, 'manual', 'other', 'needs_attention', 'email', 'unlinked', 0, 1,
          '2026-12-10T12:00:00Z', NULL, NULL, NULL, NULL)`,
      [
        GUEST_LAST,
        HOTEL_LAST,
        NO_MESSAGES,
        SNOOZED,
        DONE,
        PROPERTY,
        OTHER_PROPERTY,
        SNOOZE_JOB,
        MEMBERSHIP,
        OTHER_THREAD,
      ],
    );
    const message = (
      property: string,
      thread: string,
      key: string,
      direction: "inbound" | "outbound",
      sentAt: string,
      deliveryState: "sent" | "held" | null = direction === "outbound" ? "sent" : null,
    ) =>
      admin.query(
        `INSERT INTO pms.messages
           (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at,
            received_at, raw_payload, delivery_state, delivery_channel)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'Hello', $6::timestamptz, $6::timestamptz,
                 '{}'::jsonb, $7, CASE WHEN $7::text IS NULL THEN NULL ELSE 'email' END)`,
        [
          property,
          thread,
          key,
          direction,
          direction === "inbound" ? "guest" : "property_user",
          sentAt,
          deliveryState,
        ],
      );
    await message(PROPERTY, GUEST_LAST, "g1", "outbound", "2026-12-10T09:00:00Z");
    await message(PROPERTY, GUEST_LAST, "g2", "inbound", "2026-12-10T10:00:00Z");
    await message(PROPERTY, HOTEL_LAST, "h1", "inbound", "2026-12-10T09:00:00Z");
    await message(PROPERTY, HOTEL_LAST, "h2", "outbound", "2026-12-10T11:00:00Z");
    await message(PROPERTY, SNOOZED, "s1", "inbound", "2026-12-09T08:00:00Z");
    await message(PROPERTY, SNOOZED, "s2", "outbound", "2026-12-09T09:00:00Z", "held");
    await message(PROPERTY, DONE, "d1", "inbound", "2026-12-08T08:00:00Z");
    await message(OTHER_PROPERTY, OTHER_THREAD, "o1", "inbound", "2026-12-10T12:00:00Z");
    await admin.query(
      `INSERT INTO pms.inbox_reply_drafts
         (property_id, thread_id, body, made_for_user_id, ai_operation_id)
       VALUES ($1::uuid, $2::uuid, 'Draft for the guest', $5::uuid, $6::uuid),
              ($3::uuid, $4::uuid, 'Draft at the other hotel', $5::uuid, $6::uuid)`,
      [PROPERTY, GUEST_LAST, OTHER_PROPERTY, OTHER_THREAD, USER, AI_OPERATION],
    );
  }

  async function cleanup(): Promise<void> {
    if (!admin.database) return;
    await admin.query("BEGIN");
    try {
      await admin.query("SET LOCAL session_replication_role = replica");
      await admin.query("DELETE FROM pms.inbox_reply_drafts WHERE property_id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      await admin.query("DELETE FROM pms.messages WHERE property_id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      await admin.query("DELETE FROM pms.message_threads WHERE property_id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      await admin.query("DELETE FROM pms.channel_connections WHERE property_id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      await admin.query(
        "DELETE FROM pms.channel_binding_claims WHERE property_id = ANY($1::uuid[])",
        [PROPERTIES],
      );
      await admin.query("DELETE FROM platform.jobs WHERE property_id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      // Added for each new property by a trigger (0424); replica mode skips the cascade.
      await admin.query(
        "DELETE FROM platform.finance_export_worker_properties WHERE property_id = ANY($1::uuid[])",
        [PROPERTIES],
      );
      await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        PROPERTIES,
      ]);
      await admin.query("DELETE FROM identity.users WHERE id = $1::uuid", [USER]);
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      throw error;
    }
  }
});

function assertSafeTestDatabase(connectionString: string): void {
  if (!/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(connectionString).pathname))
    throw new Error("Refusing to run Inbox list tests outside a test database");
}
