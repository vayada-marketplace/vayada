import pg, { type QueryResult, type QueryResultRow } from "pg";

import {
  PMS_INBOX_CHANNEX_BOOKING_THREAD_PREFIX,
  pmsInboxOtaRepliesAllowed,
  type PmsInboxBookingConversation,
  type PmsInboxBookingConversationPort,
  type PmsInboxBookingConversationThread,
} from "./pmsInbox.js";
import { lockActorScope } from "./pmsInboxStartDirectEmailCommand.js";

// VAY-2605 (decision 263): "Message guest" on Booking.com and Airbnb bookings. The booking page
// asks for the booking's conversation; when there is none yet, staff may write first. Starting
// creates an empty Channex conversation whose source thread id is a placeholder,
// `booking:<Channex booking id>`. The first staff message goes out through Channex's booking
// endpoint, and the webhook import adopts the conversation when Channex reports a message of that
// booking's new thread. Starting sends nothing.

type Client = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<Pick<QueryResult<T>, "rows" | "rowCount">>;
  release(): void;
};

export type PmsInboxBookingConversationPool = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<Pick<QueryResult<T>, "rows" | "rowCount">>;
  connect(): Promise<Client>;
  end?(): Promise<void>;
};

type StartResult = Awaited<ReturnType<PmsInboxBookingConversationPort["start"]>>;
type BookingRow = {
  bookingChannel: string;
  lifecycleStatus: string;
  externalBookingIds: string[] | null;
};
type ThreadRow = { id: string; attentionState: string; unreadCount: number };

const OTA_CHANNELS = { booking_com: "booking.com", airbnb: "airbnb" } as const;
// The same reservations a direct booking may start an email conversation for.
const STARTABLE_LIFECYCLE = new Set(["confirmed", "canceled", "completed", "no_show"]);
const AUDIT_ACTION = "pms.inbox.thread.ota_conversation_started";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BOOKING_SQL = `
  SELECT booking.booking_channel AS "bookingChannel",
         booking.lifecycle_status AS "lifecycleStatus",
         (SELECT array_agg(DISTINCT mapping.external_booking_id ORDER BY mapping.external_booking_id)
          FROM pms.channel_booking_mappings mapping
          JOIN pms.channel_connections connection
            ON connection.id = mapping.connection_id
           AND connection.property_id = mapping.property_id
           AND connection.provider = 'channex'
           AND connection.connection_status IN ('connected', 'degraded')
           AND connection.messaging_app_installed
          WHERE mapping.property_id = booking.property_id
            AND mapping.guest_booking_id = booking.id
            AND mapping.sync_status = 'active'
            AND BTRIM(mapping.external_booking_id) <> '') AS "externalBookingIds"
  FROM booking.guest_bookings booking
  WHERE booking.property_id = $1::uuid AND booking.id = $2::uuid`;

// The booking's own conversation: linked to the booking, or carrying its Channex booking id.
// Several (rare: an Airbnb reservation after an inquiry) give the most recent one.
const THREAD_SQL = `
  SELECT thread.id::text, thread.attention_state AS "attentionState",
         thread.unread_count AS "unreadCount"
  FROM pms.message_threads thread
  WHERE thread.property_id = $1::uuid AND thread.source = 'channex'
    AND thread.delivery_channel = 'ota'
    AND (thread.guest_booking_id = $2::uuid OR thread.source_booking_id = ANY($3::text[]))
  ORDER BY GREATEST(COALESCE(thread.last_message_at, thread.created_at),
                    COALESCE(thread.last_internal_note_at, thread.created_at)) DESC,
           thread.id DESC
  LIMIT 1`;

export function createPgPmsInboxBookingConversationPort(config: {
  connectionString: string;
  /** VAY-2605: hotels that answer Booking.com and Airbnb guests from the Inbox (unset: all). */
  otaReplyPropertyIds?: readonly string[];
  pool?: PmsInboxBookingConversationPool;
  max?: number;
  now?: () => Date;
}): PmsInboxBookingConversationPort {
  if (!config.pool && !config.connectionString.trim())
    throw new Error("PMS Inbox booking conversation connectionString must not be empty");
  const ownsPool = !config.pool;
  const pool: PmsInboxBookingConversationPool =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });
  const now = config.now ?? (() => new Date());
  const repliesAllowed = (propertyId: string) =>
    pmsInboxOtaRepliesAllowed(config.otaReplyPropertyIds, propertyId);

  return {
    async find({ propertyId, bookingId }) {
      if (!UUID.test(propertyId) || !UUID.test(bookingId)) return null;
      const booking = (await pool.query<BookingRow>(BOOKING_SQL, [propertyId, bookingId])).rows[0];
      const providerChannel = booking ? otaChannel(booking.bookingChannel) : null;
      if (!booking || !providerChannel) return null;
      const externalBookingIds = booking.externalBookingIds ?? [];
      const thread = (
        await pool.query<ThreadRow>(THREAD_SQL, [propertyId, bookingId, externalBookingIds])
      ).rows[0];
      const conversation: PmsInboxBookingConversation = {
        propertyId,
        bookingId,
        providerChannel,
        canStart:
          !thread &&
          externalBookingIds.length === 1 &&
          STARTABLE_LIFECYCLE.has(booking.lifecycleStatus) &&
          repliesAllowed(propertyId),
        thread: thread ? toThread(thread) : null,
      };
      return conversation;
    },

    async start(input) {
      if (
        ![
          input.propertyId,
          input.bookingId,
          input.organizationId,
          input.actorUserId,
          input.actorMembershipId,
        ].every((id) => UUID.test(id))
      )
        return notAllowed();
      const acceptedAt = now();
      if (!Number.isFinite(acceptedAt.getTime()))
        throw new Error("PMS Inbox booking conversation clock is invalid");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (!(await lockActorScope(client, input, acceptedAt)))
          throw new Error("PMS Inbox booking conversation actor scope is unavailable");
        const booking = (
          await client.query<BookingRow>(`${BOOKING_SQL} FOR SHARE OF booking`, [
            input.propertyId,
            input.bookingId,
          ])
        ).rows[0];
        const providerChannel = booking ? otaChannel(booking.bookingChannel) : null;
        const externalBookingIds = booking?.externalBookingIds ?? [];
        if (!booking || !providerChannel) return await rollback(client, notAllowed());

        const existing = (
          await client.query<ThreadRow>(`${THREAD_SQL} FOR UPDATE OF thread`, [
            input.propertyId,
            input.bookingId,
            externalBookingIds,
          ])
        ).rows[0];
        if (existing)
          return await commit(client, {
            ok: true,
            value: {
              propertyId: input.propertyId,
              bookingId: input.bookingId,
              created: false,
              thread: toThread(existing),
            },
          });
        if (
          externalBookingIds.length !== 1 ||
          !STARTABLE_LIFECYCLE.has(booking.lifecycleStatus) ||
          !repliesAllowed(input.propertyId)
        )
          return await rollback(client, notAllowed());

        const externalBookingId = externalBookingIds[0]!;
        const sourceThreadId = `${PMS_INBOX_CHANNEX_BOOKING_THREAD_PREFIX}${externalBookingId}`;
        const inserted = (
          await client.query<ThreadRow>(
            `INSERT INTO pms.message_threads
               (property_id, guest_booking_id, source, source_thread_id, source_booking_id,
                provider_channel, attention_state, conversation_context_state, delivery_channel,
                unread_count, version, created_at, updated_at)
             VALUES ($1::uuid, $2::uuid, 'channex', $3, $4, $5, 'needs_attention', 'linked', 'ota',
                     0, 1, $6::timestamptz, $6::timestamptz)
             ON CONFLICT (property_id, source, source_thread_id) DO NOTHING
             RETURNING id::text, attention_state AS "attentionState", unread_count AS "unreadCount"`,
            [
              input.propertyId,
              input.bookingId,
              sourceThreadId,
              externalBookingId,
              providerChannel,
              acceptedAt,
            ],
          )
        ).rows[0];
        // A concurrent start for the same booking won: return its conversation.
        const thread =
          inserted ??
          (
            await client.query<ThreadRow>(
              `SELECT id::text, attention_state AS "attentionState", unread_count AS "unreadCount"
               FROM pms.message_threads
               WHERE property_id = $1::uuid AND source = 'channex' AND source_thread_id = $2
               FOR UPDATE`,
              [input.propertyId, sourceThreadId],
            )
          ).rows[0];
        if (!thread) throw new Error("PMS Inbox booking conversation was not stored");
        if (inserted)
          await client.query(
            `INSERT INTO platform.product_audit_events
               (audit_key, product, action, occurred_at, tenant_scope, property_id, actor_type,
                actor_user_id, target_resource_product, target_resource_type, target_resource_id,
                correlation_id, causation_id, redacted_payload, audit_metadata, retention_class,
                privacy_scope)
             VALUES ($1, 'pms', $2, $3::timestamptz, 'property', $4::uuid, 'user', $5::uuid,
                     'pms', 'message_thread', $6::text, $7, $8, $9::jsonb, $10::jsonb, 'standard',
                     'internal')`,
            [
              `${AUDIT_ACTION}:thread:${inserted.id}:v1`,
              AUDIT_ACTION,
              acceptedAt,
              input.propertyId,
              input.actorUserId,
              inserted.id,
              input.audit.correlationId,
              input.audit.requestId,
              JSON.stringify({ bookingId: input.bookingId, providerChannel }),
              JSON.stringify({
                contractVersion: "native-guest-inbox.v2",
                actorMembershipId: input.actorMembershipId,
              }),
            ],
          );
        return await commit(client, {
          ok: true,
          value: {
            propertyId: input.propertyId,
            bookingId: input.bookingId,
            created: Boolean(inserted),
            thread: toThread(thread),
          },
        });
      } catch {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error("PMS Inbox booking conversation command failed");
      } finally {
        try {
          client.release();
        } catch {
          // Keep the command result.
        }
      }
    },

    async close() {
      if (ownsPool) await pool.end?.();
    },
  };
}

function otaChannel(bookingChannel: string): PmsInboxBookingConversation["providerChannel"] | null {
  return Object.hasOwn(OTA_CHANNELS, bookingChannel)
    ? OTA_CHANNELS[bookingChannel as keyof typeof OTA_CHANNELS]
    : null;
}

function toThread(row: ThreadRow): PmsInboxBookingConversationThread {
  if (
    !UUID.test(row.id) ||
    !["needs_attention", "follow_up", "done"].includes(row.attentionState) ||
    !Number.isSafeInteger(Number(row.unreadCount)) ||
    Number(row.unreadCount) < 0
  )
    throw new Error("PMS Inbox booking conversation thread is invalid");
  return {
    id: row.id,
    attentionState: row.attentionState as PmsInboxBookingConversationThread["attentionState"],
    unreadCount: Number(row.unreadCount),
  };
}

function notAllowed(): StartResult {
  return {
    ok: false,
    error: {
      code: "ota_conversation_not_allowed",
      message: "A Booking.com or Airbnb conversation cannot be started for this reservation.",
    },
  };
}

async function commit(client: Client, result: StartResult): Promise<StartResult> {
  await client.query("COMMIT");
  return result;
}

async function rollback(client: Client, result: StartResult): Promise<StartResult> {
  await client.query("ROLLBACK");
  return result;
}
