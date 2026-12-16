import { randomUUID } from "node:crypto";

import pg from "pg";

import {
  ANONYMOUS_CONVERSATION,
  ANONYMOUS_MESSAGE_ID,
  ANONYMOUS_THREAD,
  INSTAGRAM_THREAD,
} from "../jobs/conciergeRetention.js";
import type { ConversationStatus } from "./store.js";

/**
 * A guest's deletion request (privacy page, section 10; decision 255): the guest emails
 * privacy@vayada.com with their Instagram username, and vayada staff find the chat in Vayada Admin
 * and delete it. Deleting does at once what the retention job does over time
 * (jobs/conciergeRetention.ts): the chat's message text, its Inbox assist results and the message
 * ids Concierge saw go now, the team's internal notes on the chat are deleted, and the Inbox
 * thread and the conversation are made anonymous. Rows stay, so counts don't change. Every
 * deletion is logged, without the guest's details.
 */

export type GuestChat = {
  conversationId: string;
  propertyId: string;
  hotelName: string | null;
  /** The hotel's Instagram account the guest wrote to. */
  hotelAccount: string | null;
  guestUsername: string;
  guestName: string | null;
  status: ConversationStatus;
  lastGuestMessageAt: Date | null;
  /** Messages in the chat's Inbox thread; 0 when it has none. */
  messages: number;
};

export type GuestDeletionAudit = {
  actorUserId: string;
  actorOrganizationId: string;
  requestId: string;
  correlationId: string;
  requestedAt: string;
};

export type ConciergeGuestDeletion = {
  /**
   * The chats with this Instagram username, at every hotel; anonymous ones are gone already.
   * `unnamed`: open chats that still have no username, so the search can't see them (VAY-2714).
   */
  find(username: string): Promise<{ chats: GuestChat[]; unnamed: number }>;
  /** Null: no such conversation, or it is anonymous already. */
  erase(conversationId: string, audit: GuestDeletionAudit): Promise<{ propertyId: string } | null>;
  close(): Promise<void>;
};

/** Instagram usernames: letters, digits, dots and underscores, up to 30; compared lower case. */
export function normaliseInstagramUsername(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const username = input.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(username) ? username : null;
}

const FIND = `
  SELECT c.id AS "conversationId", c.property_id AS "propertyId", p.display_name AS "hotelName",
         k.username AS "hotelAccount", c.guest_username AS "guestUsername",
         c.guest_display_name AS "guestName", c.status,
         c.last_guest_message_at AS "lastGuestMessageAt",
         (SELECT count(*) FROM pms.messages m WHERE m.thread_id = t.id)::int AS messages
    FROM booking.concierge_conversations c
    JOIN booking.concierge_connections k ON k.id = c.connection_id
    JOIN hotel_catalog.properties p ON p.id = c.property_id
    LEFT JOIN pms.message_threads t
      ON t.property_id = c.property_id AND ${INSTAGRAM_THREAD}
     AND t.source_thread_id = k.external_account_id || ':' || c.guest_external_id
   WHERE c.anonymised_at IS NULL AND lower(c.guest_username) = $1
   ORDER BY c.last_guest_message_at DESC NULLS LAST
   LIMIT 50`;

const UNNAMED = `
  SELECT count(*)::int AS n FROM booking.concierge_conversations
   WHERE anonymised_at IS NULL AND guest_username IS NULL`;

// Both locked first, so the Inbox can't add a message the erase doesn't see (concierge/inbox.ts
// locks the thread too). Instagram threads are named '<hotel account id>:<guest id>'.
const LOCK_CONVERSATION = `
  SELECT c.property_id AS "propertyId", k.external_account_id || ':' || c.guest_external_id AS name
    FROM booking.concierge_conversations c
    JOIN booking.concierge_connections k ON k.id = c.connection_id
   WHERE c.id = $1 AND c.anonymised_at IS NULL
     FOR UPDATE OF c`;
const LOCK_THREAD = `
  SELECT t.id FROM pms.message_threads t
   WHERE t.property_id = $1 AND ${INSTAGRAM_THREAD} AND t.source_thread_id = $2
     FOR UPDATE`;

// One statement for the thread; every part of it sees the same rows. $1 now, $2 property, $3 thread.
const ERASE_THREAD = `
  WITH thread AS (
    SELECT t.id, split_part(t.source_thread_id, ':', 1) AS account,
           split_part(t.source_thread_id, ':', 2) AS guest
      FROM pms.message_threads t WHERE t.property_id = $2 AND t.id = $3 AND ${INSTAGRAM_THREAD}),
  connections AS (
    SELECT k.id FROM booking.concierge_connections k JOIN thread ON k.external_account_id = thread.account
     WHERE k.property_id = $2 AND k.channel = 'instagram'),
  conversations AS (
    UPDATE booking.concierge_conversations c SET ${ANONYMOUS_CONVERSATION}
      FROM thread
     WHERE c.property_id = $2 AND c.anonymised_at IS NULL
       AND (c.inbox_thread_id = thread.id
            OR (c.guest_external_id = thread.guest AND c.connection_id IN (SELECT id FROM connections)))),
  -- Read before the update below renames them.
  seen AS (
    SELECT m.source_message_id FROM pms.messages m JOIN thread ON m.thread_id = thread.id
     WHERE m.property_id = $2),
  messages AS (
    UPDATE pms.messages m SET body = '', ${ANONYMOUS_MESSAGE_ID}
      FROM thread WHERE m.property_id = $2 AND m.thread_id = thread.id),
  -- Inbox assist results (translations, summaries, drafts) otherwise wait for their own 30 days.
  assists AS (
    UPDATE pms.message_assistance_results a
       SET assisted_text = NULL, purged_at = $1::timestamptz,
           pii_retention_until = LEAST(a.pii_retention_until, $1::timestamptz)
      FROM thread WHERE a.property_id = $2 AND a.thread_id = thread.id AND a.purged_at IS NULL),
  -- The team's notes can name the guest; a note can't be blanked, so it goes.
  notes AS (
    DELETE FROM pms.message_internal_notes n USING thread
     WHERE n.property_id = $2 AND n.thread_id = thread.id),
  message_ids AS (
    DELETE FROM booking.concierge_message_ids i
     WHERE i.connection_id IN (SELECT id FROM connections)
       AND i.message_id IN (SELECT source_message_id FROM seen)),
  threads AS (
    UPDATE pms.message_threads t SET ${ANONYMOUS_THREAD}, last_internal_note_at = NULL
      FROM thread WHERE t.id = thread.id)
  SELECT 1`;

// A conversation without an Inbox thread (or one the thread's name no longer reaches).
const ERASE_CONVERSATION = `
  UPDATE booking.concierge_conversations c SET ${ANONYMOUS_CONVERSATION}
   WHERE c.id = $2 AND c.anonymised_at IS NULL`;

// VAY-2543: the offers of every conversation made anonymous (their dates and party), as its own
// statement so it sees the conversations erased above.
const ERASE_OFFERS = `
  DELETE FROM booking.concierge_offers o USING booking.concierge_conversations c
   WHERE c.id = o.conversation_id AND c.property_id = $1 AND c.anonymised_at IS NOT NULL`;

const DEADLOCK = "40P01";

const AUDIT = `
  INSERT INTO platform.product_audit_events (
    audit_key, product, action, occurred_at, tenant_scope, property_id, actor_type, actor_user_id,
    target_resource_product, target_resource_type, target_resource_id, correlation_id,
    causation_id, redacted_payload, audit_metadata, privacy_scope
  ) VALUES ($1, 'booking', 'platform.concierge.guest_chat.delete', $2::timestamptz, 'property',
            $3::uuid, 'user', $4::uuid, 'booking', 'concierge_conversation', $5, $6, $7,
            $8::jsonb, $9::jsonb, 'confidential')`;

export function createPgConciergeGuestDeletion(config: {
  connectionString: string;
  max?: number;
  pool?: pg.Pool;
  /**
   * VAY-2714: reads the missing usernames from Meta before a search (concierge/guestNames.ts);
   * none while Concierge is off.
   */
  nameMissingGuests?: () => Promise<unknown>;
}): ConciergeGuestDeletion {
  const pool =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });
  async function eraseOnce(
    conversationId: string,
    audit: GuestDeletionAudit,
  ): Promise<{ propertyId: string } | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<{ propertyId: string; name: string }>(LOCK_CONVERSATION, [
        conversationId,
      ]);
      const chat = locked.rows[0];
      if (!chat) {
        await client.query("ROLLBACK");
        return null;
      }
      const thread = await client.query<{ id: string }>(LOCK_THREAD, [chat.propertyId, chat.name]);
      const threadId = thread.rows[0]?.id ?? null;
      const now = new Date().toISOString();
      if (threadId) await client.query(ERASE_THREAD, [now, chat.propertyId, threadId]);
      await client.query(ERASE_CONVERSATION, [now, conversationId]);
      await client.query(ERASE_OFFERS, [chat.propertyId]);
      await client.query(AUDIT, [
        `platform-concierge-guest-chat-delete:${randomUUID()}`,
        now,
        chat.propertyId,
        audit.actorUserId,
        conversationId,
        audit.correlationId,
        audit.requestId,
        JSON.stringify({ inboxThreadId: threadId }),
        JSON.stringify({
          actorOrganizationId: audit.actorOrganizationId,
          requestedAt: audit.requestedAt,
        }),
      ]);
      await client.query("COMMIT");
      return { propertyId: chat.propertyId };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    async find(username) {
      try {
        await config.nameMissingGuests?.();
      } catch {
        // The search still runs; `unnamed` says what it can't see.
      }
      const { rows } = await pool.query<GuestChat>(FIND, [username]);
      const unnamed = await pool.query<{ n: number }>(UNNAMED);
      return { chats: rows, unnamed: unnamed.rows[0]?.n ?? 0 };
    },

    async erase(conversationId, audit) {
      // An Instagram unsend in the same moment locks the same rows the other way round.
      try {
        return await eraseOnce(conversationId, audit);
      } catch (error) {
        if ((error as { code?: unknown }).code !== DEADLOCK) throw error;
        return eraseOnce(conversationId, audit);
      }
    },

    async close() {
      await pool.end();
    },
  };
}
