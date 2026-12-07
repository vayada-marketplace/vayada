import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createHotelSetupOrdinaryLoginFixture } from "../hotelSetupOrdinaryLogin.fixture.js";
import {
  mergeThreadMetadata,
  parseChannexApiMessage,
  persistChannexMessage,
} from "../jobs/channexMessages.js";
import type { PmsInboxBookingConversationPort } from "./pmsInbox.js";
import { createPgPmsInboxBookingConversationPort } from "./pmsInboxBookingConversation.js";

const URL = process.env["TEST_DATABASE_URL"];
const PROPERTY = "26050100-0000-4000-8000-000000000001";
const OTHER_PROPERTY = "26050100-0000-4000-8000-000000000002";
const ORGANIZATION = "26050100-0000-4000-8000-000000000003";
const ACTOR = "26050100-0000-4000-8000-000000000004";
const MEMBERSHIP = "26050100-0000-4000-8000-000000000005";
const CONNECTION = "26050100-0000-4000-8000-000000000006";
const BOOKING_COM = "26050100-0000-4000-8000-000000000011";
const AIRBNB_UNMAPPED = "26050100-0000-4000-8000-000000000012";
const DIRECT = "26050100-0000-4000-8000-000000000013";
const EXPEDIA = "26050100-0000-4000-8000-000000000014";
const PENDING = "26050100-0000-4000-8000-000000000015";
const BOOKINGS = [BOOKING_COM, AIRBNB_UNMAPPED, DIRECT, EXPEDIA, PENDING];
const CHX_PROPERTY = "chx-vay-2605-message-guest";
const CHX_BOOKING = "chx-booking-message-guest";
const CHX_THREAD = "chx-thread-message-guest";
const NOW = "2026-12-07T12:00:00.000Z";

if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

describe.skipIf(!URL)("PMS Inbox booking conversation (PostgreSQL, VAY-2605)", () => {
  const admin = new pg.Pool({ connectionString: URL ?? "postgresql://disabled", max: 2 });
  let runtime: Awaited<ReturnType<typeof createHotelSetupOrdinaryLoginFixture>>;
  let pool: pg.Pool;
  let port: PmsInboxBookingConversationPort;

  beforeAll(async () => {
    runtime = await createHotelSetupOrdinaryLoginFixture(admin, URL!);
    pool = new pg.Pool({ connectionString: runtime.connectionString, max: 2 });
    port = createPgPmsInboxBookingConversationPort({
      connectionString: "",
      pool,
      otaReplyPropertyIds: [PROPERTY],
      now: () => new Date(NOW),
    });
  });

  beforeEach(async () => {
    await cleanup();
    await seed();
  });

  afterAll(async () => {
    await cleanup();
    await pool?.end();
    await runtime?.drop();
    await admin.end();
  });

  it("finds Booking.com and Airbnb bookings only, and lets staff start where Channex can take it", async () => {
    await expect(port.find({ propertyId: PROPERTY, bookingId: DIRECT })).resolves.toBeNull();
    await expect(port.find({ propertyId: PROPERTY, bookingId: EXPEDIA })).resolves.toBeNull();
    await expect(
      port.find({ propertyId: OTHER_PROPERTY, bookingId: BOOKING_COM }),
    ).resolves.toBeNull();
    await expect(port.find({ propertyId: PROPERTY, bookingId: BOOKING_COM })).resolves.toEqual({
      propertyId: PROPERTY,
      bookingId: BOOKING_COM,
      providerChannel: "booking.com",
      canStart: true,
      thread: null,
    });
    // No Channex booking behind it, or not a stay yet: the button stays hidden.
    await expect(port.find({ propertyId: PROPERTY, bookingId: AIRBNB_UNMAPPED })).resolves.toEqual({
      propertyId: PROPERTY,
      bookingId: AIRBNB_UNMAPPED,
      providerChannel: "airbnb",
      canStart: false,
      thread: null,
    });
    await expect(port.find({ propertyId: PROPERTY, bookingId: PENDING })).resolves.toMatchObject({
      canStart: false,
      thread: null,
    });
    // A hotel off the reply list cannot write first.
    const offList = createPgPmsInboxBookingConversationPort({
      connectionString: "",
      pool,
      otaReplyPropertyIds: [OTHER_PROPERTY],
    });
    await expect(
      offList.find({ propertyId: PROPERTY, bookingId: BOOKING_COM }),
    ).resolves.toMatchObject({
      canStart: false,
    });
    await expect(offList.start(start(BOOKING_COM))).resolves.toMatchObject({
      ok: false,
      error: { code: "ota_conversation_not_allowed" },
    });
    // Starting needs the Messages app on the Channex connection.
    await admin.query(
      `UPDATE pms.channel_connections SET messaging_app_installed = FALSE WHERE id = $1::uuid`,
      [CONNECTION],
    );
    await expect(
      port.find({ propertyId: PROPERTY, bookingId: BOOKING_COM }),
    ).resolves.toMatchObject({
      canStart: false,
    });
    expect(await counts()).toEqual({ threads: 0, audits: 0, messages: 0, jobs: 0 });
  });

  it("starts one empty conversation per booking, as the runtime login, and sends nothing", async () => {
    for (const bookingId of [DIRECT, EXPEDIA, AIRBNB_UNMAPPED, PENDING])
      await expect(port.start(start(bookingId))).resolves.toMatchObject({
        ok: false,
        error: { code: "ota_conversation_not_allowed" },
      });
    const first = await port.start(start(BOOKING_COM));
    expect(first).toMatchObject({
      ok: true,
      value: {
        propertyId: PROPERTY,
        bookingId: BOOKING_COM,
        created: true,
        thread: { attentionState: "needs_attention", unreadCount: 0 },
      },
    });
    const threadId = first.ok ? first.value.thread.id : "";
    await expect(port.start(start(BOOKING_COM))).resolves.toMatchObject({
      ok: true,
      value: { created: false, thread: { id: threadId } },
    });
    expect(await thread(threadId)).toEqual({
      guestBookingId: BOOKING_COM,
      source: "channex",
      sourceThreadId: `booking:${CHX_BOOKING}`,
      sourceBookingId: CHX_BOOKING,
      providerChannel: "booking.com",
      deliveryChannel: "ota",
      conversationContextState: "linked",
      unreadCount: 0,
    });
    expect(await counts()).toEqual({ threads: 1, audits: 1, messages: 0, jobs: 0 });
    await expect(port.find({ propertyId: PROPERTY, bookingId: BOOKING_COM })).resolves.toEqual({
      propertyId: PROPERTY,
      bookingId: BOOKING_COM,
      providerChannel: "booking.com",
      canStart: false,
      thread: { id: threadId, attentionState: "needs_attention", unreadCount: 0 },
    });
  });

  it("gives the started conversation its Channex thread: the staff message's echo and the guest's answer land in it", async () => {
    const started = await port.start(start(BOOKING_COM));
    const threadId = started.ok ? started.value.thread.id : "";
    // The first staff message, accepted by Channex's booking endpoint as message "chx-staff-1".
    const staff = (
      await admin.query<{ id: string }>(
        `INSERT INTO pms.messages
           (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at,
            delivery_state, delivery_channel, pii_retention_until)
         VALUES($1::uuid, $2::uuid, 'manual-reply:first', 'outbound', 'property_user',
                'Welcome', $3::timestamptz, 'sent', 'ota', current_date + 365)
         RETURNING id::text`,
        [PROPERTY, threadId, NOW],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO pms.message_delivery_attempts
         (property_id, message_id, attempt_number, resolved_channel, adapter, outcome,
          scheduled_at, started_at, completed_at, provider_reference)
       VALUES($1::uuid, $2::uuid, 1, 'ota', 'channex', 'accepted', now(), now(), now(),
              'chx-staff-1')`,
      [PROPERTY, staff],
    );

    // Channex reports the staff message in the booking's new thread: adopted, and an echo.
    await expect(
      persist(channexMessage("chx-staff-1", "property", "Welcome")),
    ).resolves.toMatchObject({
      outcome: "duplicate",
    });
    expect(await thread(threadId)).toMatchObject({ sourceThreadId: CHX_THREAD, unreadCount: 0 });

    // The guest answers in the same thread.
    await expect(
      persist(channexMessage("chx-guest-1", "guest", "Thank you")),
    ).resolves.toMatchObject({
      outcome: "inserted",
    });
    expect(await thread(threadId)).toMatchObject({ sourceThreadId: CHX_THREAD, unreadCount: 1 });
    expect(await counts()).toMatchObject({ threads: 1, messages: 2 });
    await expect(
      port.find({ propertyId: PROPERTY, bookingId: BOOKING_COM }),
    ).resolves.toMatchObject({
      canStart: false,
      thread: { id: threadId, unreadCount: 1 },
    });
  });

  it("leaves a started conversation alone when the booking's thread is already in the Inbox", async () => {
    await admin.query(
      `INSERT INTO pms.message_threads
         (property_id, guest_booking_id, source, source_thread_id, source_booking_id,
          provider_channel, attention_state, delivery_channel, conversation_context_state,
          unread_count, version)
       VALUES($1::uuid, NULL, 'channex', $2, $3, 'booking.com', 'needs_attention', 'ota',
              'unlinked', 0, 1),
             ($1::uuid, $5::uuid, 'channex', $4, $3, 'booking.com', 'needs_attention', 'ota',
              'linked', 0, 1)`,
      [PROPERTY, CHX_THREAD, CHX_BOOKING, `booking:${CHX_BOOKING}`, BOOKING_COM],
    );
    await expect(persist(channexMessage("chx-guest-2", "guest", "Hello"))).resolves.toMatchObject({
      outcome: "inserted",
    });
    const rows = (
      await admin.query<{ sourceThreadId: string; messages: number }>(
        `SELECT source_thread_id AS "sourceThreadId",
                (SELECT count(*)::int FROM pms.messages m WHERE m.thread_id = thread.id) AS messages
         FROM pms.message_threads thread WHERE property_id = $1::uuid ORDER BY source_thread_id`,
        [PROPERTY],
      )
    ).rows;
    expect(rows).toEqual([
      { sourceThreadId: `booking:${CHX_BOOKING}`, messages: 0 },
      { sourceThreadId: CHX_THREAD, messages: 1 },
    ]);
  });

  function start(bookingId: string) {
    return {
      propertyId: PROPERTY,
      bookingId,
      organizationId: ORGANIZATION,
      actorUserId: ACTOR,
      actorMembershipId: MEMBERSHIP,
      audit: { requestId: randomUUID(), correlationId: randomUUID(), requestedAt: NOW },
    };
  }

  function channexMessage(id: string, sender: "guest" | "property", body: string) {
    const parsed = parseChannexApiMessage(
      {
        id,
        type: "message",
        attributes: {
          message: body,
          sender,
          attachments: [],
          inserted_at: sender === "guest" ? "2026-12-07T12:05:00Z" : "2026-12-07T12:00:01Z",
          meta: { name: sender === "guest" ? "Guest" : "Hotel", role: sender },
        },
        relationships: { message_thread: { data: { id: CHX_THREAD, type: "message_thread" } } },
      },
      "https://app.channex.io",
    );
    return mergeThreadMetadata(parsed, {
      providerChannel: "booking.com",
      sourceBookingId: CHX_BOOKING,
      inquiry: false,
    });
  }

  function persist(message: ReturnType<typeof channexMessage>) {
    return persistChannexMessage(
      pool,
      {
        propertyId: PROPERTY,
        providerPropertyId: CHX_PROPERTY,
        correlationId: null,
        causationId: randomUUID(),
      },
      message,
    );
  }

  async function thread(id: string) {
    return (
      await admin.query(
        `SELECT guest_booking_id::text AS "guestBookingId", source,
                source_thread_id AS "sourceThreadId", source_booking_id AS "sourceBookingId",
                provider_channel AS "providerChannel", delivery_channel AS "deliveryChannel",
                conversation_context_state AS "conversationContextState",
                unread_count AS "unreadCount"
         FROM pms.message_threads WHERE id = $1::uuid`,
        [id],
      )
    ).rows[0];
  }

  async function counts() {
    return (
      await admin.query(
        `SELECT (SELECT count(*)::int FROM pms.message_threads WHERE property_id = $1::uuid) AS threads,
                (SELECT count(*)::int FROM platform.product_audit_events
                 WHERE property_id = $1::uuid
                   AND action = 'pms.inbox.thread.ota_conversation_started') AS audits,
                (SELECT count(*)::int FROM pms.messages WHERE property_id = $1::uuid) AS messages,
                (SELECT count(*)::int FROM platform.jobs WHERE property_id = $1::uuid) AS jobs`,
        [PROPERTY],
      )
    ).rows[0];
  }

  async function seed(): Promise<void> {
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, 'message-guest@example.test', 'Front Desk', 'active')`,
      [ACTOR],
    );
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'Inbox Message Guest', 'inbox-message-guest', 'active')`,
      [ORGANIZATION],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, 'inbox-message-guest', 'Message Guest Hotel'),
              ($2::uuid, 'inbox-message-guest-other', 'Other Message Guest Hotel')`,
      [PROPERTY, OTHER_PROPERTY],
    );
    await admin.query(
      `INSERT INTO identity.organization_memberships
         (id, organization_id, user_id, status, role_key, property_access_mode, access_origin)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'active', 'owner', 'all', 'agency')`,
      [MEMBERSHIP, ORGANIZATION, ACTOR],
    );
    await admin.query(
      `INSERT INTO identity.organization_resource_links
         (organization_id, product, resource_type, resource_id, relationship, status)
       VALUES ($1::uuid, 'pms', 'pms_property', $2::uuid::text, 'owner', 'active'),
              ($1::uuid, 'pms', 'pms_property', $3::uuid::text, 'owner', 'active')`,
      [ORGANIZATION, PROPERTY, OTHER_PROPERTY],
    );
    await admin.query(
      `INSERT INTO identity.product_entitlements
         (organization_id, product, entitlement_key, status,
          resource_product, resource_type, resource_id)
       VALUES ($1::uuid, 'pms', 'property-management', 'active',
               'pms', 'pms_property', $2::uuid::text)`,
      [ORGANIZATION, PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.channel_binding_claims
         (property_id, provider, external_property_id, claim_state, claim_source)
       VALUES ($1::uuid, 'channex', $2, 'active', 'repair')`,
      [PROPERTY, CHX_PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.channel_connections
         (id, property_id, provider, connection_status, external_property_id,
          capabilities, messaging_app_installed)
       VALUES ($1::uuid, $2::uuid, 'channex', 'connected', $3, ARRAY['message'], TRUE)`,
      [CONNECTION, PROPERTY, CHX_PROPERTY],
    );
    await admin.query(
      `INSERT INTO booking.guest_bookings
         (id, property_id, public_reference, source_system, source_booking_id, lifecycle_status,
          check_in, check_out, currency, booking_channel, direct_booking_source)
       VALUES ($1::uuid, $6::uuid, 'MG-BCOM', 'pms', 'mg-bcom', 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'booking_com', NULL),
              ($2::uuid, $6::uuid, 'MG-AIRBNB', 'pms', 'mg-airbnb', 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'airbnb', NULL),
              ($3::uuid, $6::uuid, 'MG-DIRECT', 'booking', NULL, 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'direct', 'booking_engine'),
              ($4::uuid, $6::uuid, 'MG-EXPEDIA', 'pms', 'mg-expedia', 'confirmed',
               '2026-12-20', '2026-12-23', 'EUR', 'expedia', NULL),
              ($5::uuid, $6::uuid, 'MG-PENDING', 'pms', 'mg-pending', 'pending_payment',
               '2026-12-20', '2026-12-23', 'EUR', 'booking_com', NULL)`,
      [BOOKING_COM, AIRBNB_UNMAPPED, DIRECT, EXPEDIA, PENDING, PROPERTY],
    );
    await admin.query(
      `INSERT INTO pms.channel_booking_mappings
         (property_id, connection_id, guest_booking_id, external_booking_id, channel,
          channel_room_index, sync_status)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $5, 'channex', 0, 'active'),
              ($1::uuid, $2::uuid, $3::uuid, $5, 'channex', 1, 'active'),
              ($1::uuid, $2::uuid, $4::uuid, 'chx-booking-pending', 'channex', 0, 'active')`,
      [PROPERTY, CONNECTION, BOOKING_COM, PENDING, CHX_BOOKING],
    );
  }

  async function cleanup(): Promise<void> {
    const properties = [PROPERTY, OTHER_PROPERTY];
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      for (const statement of [
        "DELETE FROM platform.product_audit_events WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM platform.jobs WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.message_delivery_attempts WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.messages WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.message_threads WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.channel_booking_mappings WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.channel_connections WHERE property_id = ANY($1::uuid[])",
        "DELETE FROM pms.channel_binding_claims WHERE property_id = ANY($1::uuid[])",
      ])
        await client.query(statement, [properties]);
      await client.query(
        "DELETE FROM booking.booking_guests WHERE guest_booking_id = ANY($1::uuid[])",
        [BOOKINGS],
      );
      await client.query("DELETE FROM booking.guest_bookings WHERE id = ANY($1::uuid[])", [
        BOOKINGS,
      ]);
      for (const statement of [
        "DELETE FROM identity.product_entitlements WHERE organization_id = $1::uuid",
        "DELETE FROM identity.organization_resource_links WHERE organization_id = $1::uuid",
        "DELETE FROM identity.organization_memberships WHERE organization_id = $1::uuid",
      ])
        await client.query(statement, [ORGANIZATION]);
      await client.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
        properties,
      ]);
      await client.query("DELETE FROM identity.organizations WHERE id = $1::uuid", [ORGANIZATION]);
      await client.query("DELETE FROM identity.users WHERE id = $1::uuid", [ACTOR]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
});
