import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";

/**
 * Concierge guest data in a test database, written by the admin client (VAY-2553): hotels with an
 * Instagram connection, Inbox threads and messages, conversations, their offers, seen message ids
 * and Inbox assist results, and readers for what the retention job and a deletion request change.
 */
export type Hotel = { propertyId: string; account: string; connectionId: string };

const RUN = String(Date.now());
let seq = 0;

export function conciergeGuestData(admin: pg.Client) {
  const properties: string[] = [];

  async function hotel(): Promise<Hotel> {
    const propertyId = randomUUID();
    properties.push(propertyId);
    await admin.query(
      "INSERT INTO hotel_catalog.properties (id, public_id, display_name) VALUES ($1::uuid, $2, 'Concierge test villas')",
      [propertyId, `vay-2553-${propertyId}`],
    );
    const account = `1784${RUN}${String(++seq).padStart(4, "0")}`;
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_connections
         (property_id, channel, external_account_id, status, token_ciphertext, token_key_arn)
       VALUES ($1, 'instagram', $2, 'active', $3, 'arn:aws:kms:eu-west-1:269416271598:key/test')
       RETURNING id`,
      [propertyId, account, randomBytes(32)],
    );
    return { propertyId, account, connectionId: rows[0]!.id };
  }

  async function thread(
    propertyId: string,
    sourceThreadId: string,
    lastMessageAt: Date,
    source = "meta",
    channel = "instagram",
  ) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pms.message_threads
         (property_id, source, source_thread_id, delivery_channel, conversation_context_state,
          last_message_at, last_message_preview, guest_display_name, created_at)
       VALUES ($1, $2, $3, $4, 'unlinked', $5, 'Free 5-8 Dec?', 'Mara Guest', $5)
       RETURNING id`,
      [propertyId, source, sourceThreadId, channel, lastMessageAt],
    );
    return rows[0]!.id;
  }

  async function message(propertyId: string, threadId: string, mid: string, sentAt: Date) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pms.messages (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at)
       VALUES ($1, $2, $3, 'inbound', 'guest', 'Free 5-8 Dec for 2?', $4) RETURNING id`,
      [propertyId, threadId, mid, sentAt],
    );
    return rows[0]!.id;
  }

  async function conversation(h: Hotel, guest: string, last: Date, username: string | null = null) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_conversations
         (property_id, connection_id, guest_external_id, status, request, last_guest_message_at,
          created_at, guest_username, guest_display_name)
       VALUES ($1, $2, $3, 'offer_sent', '{"adults": 2}', $4, $4, $5,
               CASE WHEN $5::text IS NULL THEN NULL ELSE 'Mara Guest' END)
       RETURNING id`,
      [h.propertyId, h.connectionId, guest, last, username],
    );
    return rows[0]!.id;
  }

  // VAY-2543: an offer for a conversation, made at `at`.
  async function offer(conversationId: string, at: Date) {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO booking.concierge_offers
         (conversation_id, token_hash, check_in, check_out, adults, rooms, currency, expires_at,
          created_at)
       VALUES ($1, encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'),
               '2027-03-05', '2027-03-08', 2,
               '[{"roomTypeId":"44444444-4444-4444-8444-444444444444","rateId":"flex","name":"Garden villa","totalMinor":"90000"}]',
               'EUR', $2::timestamptz + interval '7 days', $2)
       RETURNING id`,
      [conversationId, at],
    );
    return rows[0]!.id;
  }

  async function seen(connectionId: string, mid: string, at: Date) {
    await admin.query(
      "INSERT INTO booking.concierge_message_ids (connection_id, message_id, sent_by, seen_at) VALUES ($1, $2, 'guest', $3)",
      [connectionId, mid, at],
    );
  }

  // An Inbox translation kept for 30 more days; foreign keys off as in aiActivity.integration.test.ts.
  async function assist(propertyId: string, threadId: string) {
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pms.message_assistance_results
         (property_id, thread_id, idempotency_key_id, kind, assisted_text, created_at, pii_retention_until)
       VALUES ($1, $2, $3, 'translate_message', 'Libre del 5 al 8?', now(), now() + interval '30 days')
       RETURNING id`,
      [propertyId, threadId, randomUUID()],
    );
    await admin.query("COMMIT");
    return rows[0]!.id;
  }

  const messages = async (threadId: string) =>
    (
      await admin.query<{ id: string; source_message_id: string; body: string }>(
        "SELECT id, source_message_id, body FROM pms.messages WHERE thread_id = $1 ORDER BY sent_at",
        [threadId],
      )
    ).rows;
  const threadRow = async (id: string) =>
    (
      await admin.query<{
        source_thread_id: string;
        guest_display_name: string | null;
        last_message_preview: string | null;
      }>(
        "SELECT source_thread_id, guest_display_name, last_message_preview FROM pms.message_threads WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  const conversationRow = async (id: string) =>
    (
      await admin.query<{
        guest_external_id: string;
        status: string;
        request: unknown;
        anonymised_at: Date | null;
      }>(
        "SELECT guest_external_id, status, request, anonymised_at FROM booking.concierge_conversations WHERE id = $1",
        [id],
      )
    ).rows[0]!;
  const seenIds = async (connectionId: string) =>
    (
      await admin.query<{ message_id: string }>(
        "SELECT message_id FROM booking.concierge_message_ids WHERE connection_id = $1 ORDER BY message_id",
        [connectionId],
      )
    ).rows.map((row) => row.message_id);
  // Everything a run may change at one hotel.
  const everything = async (h: Hotel) => ({
    threads: (
      await admin.query(
        "SELECT id, source_thread_id, guest_display_name, last_message_preview FROM pms.message_threads WHERE property_id = $1 ORDER BY id",
        [h.propertyId],
      )
    ).rows,
    messages: (
      await admin.query(
        "SELECT id, thread_id, source_message_id, body FROM pms.messages WHERE property_id = $1 ORDER BY id",
        [h.propertyId],
      )
    ).rows,
    conversations: (
      await admin.query(
        "SELECT id, guest_external_id, status, request, anonymised_at FROM booking.concierge_conversations WHERE property_id = $1 ORDER BY id",
        [h.propertyId],
      )
    ).rows,
    seen: await seenIds(h.connectionId),
    offers: (
      await admin.query(
        "SELECT o.id FROM booking.concierge_offers o JOIN booking.concierge_conversations c ON c.id = o.conversation_id WHERE c.property_id = $1 ORDER BY o.id",
        [h.propertyId],
      )
    ).rows.map((row: { id: string }) => row.id),
  });

  /** A name no other row in the database has. */
  const unique = (prefix: string) => `${prefix}-${RUN}-${++seq}`;

  async function cleanup() {
    if (!properties.length) return;
    // Audit rows are append-only: removed with triggers off, as other suites do. The rest
    // with triggers on, so the deletes cascade.
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    await admin.query("DELETE FROM platform.product_audit_events WHERE property_id = ANY($1)", [
      properties,
    ]);
    await admin.query("COMMIT");
    await admin.query("DELETE FROM pms.message_threads WHERE property_id = ANY($1::uuid[])", [
      properties,
    ]);
    await admin.query("DELETE FROM hotel_catalog.properties WHERE id = ANY($1::uuid[])", [
      properties,
    ]);
  }

  return {
    hotel,
    thread,
    message,
    conversation,
    offer,
    seen,
    assist,
    messages,
    threadRow,
    conversationRow,
    seenIds,
    everything,
    unique,
    cleanup,
  };
}
