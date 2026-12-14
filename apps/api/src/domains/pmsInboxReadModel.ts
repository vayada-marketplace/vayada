import { readPmsInboxInquiryContext } from "./pmsInboxInquiryContext.js";
import pg, { type QueryResult, type QueryResultRow } from "pg";

import type {
  PmsInboxAttachment,
  PmsInboxConciergeState,
  PmsInboxMessage,
  PmsInboxProviderActionOutcome,
  PmsInboxProviderAction,
  PmsInboxDirectBooking,
  PmsInboxEmailReplyRoute,
  PmsInboxEmailReplyRouteReadPort,
  PmsInboxMessageOrigin,
  PmsInboxReadPort,
  PmsInboxReplyRoute,
  PmsInboxThreadSummary,
  PmsInboxTimelineItem,
} from "./pmsInbox.js";
import { pmsInboxOtaRepliesAllowed } from "./pmsInbox.js";
import { resolvePmsInboxEmailReplyRoutes } from "./pmsInboxEmailReplyRoutes.js";
import {
  decodePmsInboxListCursor,
  encodePmsInboxListCursor,
  pmsInboxListFilterFingerprint,
} from "./pmsInboxListCursor.js";
import {
  decodePmsInboxTimelineCursor,
  encodePmsInboxTimelineCursor,
  pmsInboxTimelineFingerprint,
} from "./pmsInboxTimelineCursor.js";

export type PmsInboxReadPool = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<Pick<QueryResult<T>, "rows" | "rowCount">>;
  end?(): Promise<void>;
};

type ThreadRow = {
  id: string;
  version: string;
  attentionState: PmsInboxThreadSummary["attentionState"];
  followUpAt: Date | string | null;
  assignedMembershipId: string | null;
  assignedDisplayName: string | null;
  deliveryChannel: PmsInboxThreadSummary["channel"];
  providerChannel: string | null;
  guestDisplayName: string | null;
  guestEmail: string | null;
  guestPhone: string | null;
  replyEmail: string | null;
  conversationContextState: PmsInboxThreadSummary["conversationContext"]["state"];
  bookingId: string | null;
  bookingReference: string | null;
  sourceReference: string | null;
  inquiryArrivalDate: string | null;
  inquiryDepartureDate: string | null;
  inquiryAdults: number | null;
  inquiryChildren: number | null;
  linkedCheckIn: string | null;
  linkedCheckOut: string | null;
  linkedNights: number | null;
  linkedAdults: number | null;
  linkedChildren: number | null;
  linkedRoomCount: number | null;
  linkedRoomName: string | null;
  linkedRoomNumber: string | null;
  linkedStatus: string | null;
  unreadCount: number;
  activityAt: Date | string;
  lastMessagePreview: string | null;
  lastMessageAt: Date | string | null;
  lastMessageHasAttachments: boolean;
  lastMessageDirection: "inbound" | "outbound" | null;
  lastMessageUndelivered: boolean;
  replyDraftWaiting: boolean;
  otaConnectionReady: boolean;
  /** A Channex conversation with a provider thread id, so a reply has somewhere to go. */
  otaThreadReplyable: boolean;
  providerActionAvailable: boolean;
  providerActions?: PmsInboxProviderActionOutcome[];
  conciergeAnswering: PmsInboxConciergeState["answering"] | null;
  conciergeTeamActiveUntil: Date | string | null;
  conciergeGuestUsername: string | null;
  conciergeAccountUsername: string | null;
  conciergeCheckGuest: boolean | null;
};

type TimelineRow = {
  id: string;
  kind: "internal_note" | "message";
  occurredAt: string;
  direction: "inbound" | "outbound" | null;
  senderType: PmsInboxMessage["sender"]["type"] | null;
  senderName: string | null;
  text: string;
  readAt: Date | string | null;
  deliveryState: "queued" | "retrying" | "sent" | "held" | "failed" | null;
  deliveryChannel: NonNullable<PmsInboxMessage["delivery"]>["channel"];
  deliveryReasonCode: string | null;
  providerAcknowledgedAt: Date | string | null;
  deliveryOrigin: PmsInboxMessageOrigin | null;
  authorMembershipId: string | null;
  authorDisplayName: string | null;
};

type AttachmentRow = {
  id: string;
  messageId: string;
  available: boolean;
  mediaId: string | null;
  filename: string | null;
  contentType: string | null;
  size: string | number | null;
};

const ACTIVITY =
  "GREATEST(COALESCE(thread.last_message_at, thread.created_at), COALESCE(thread.last_internal_note_at, thread.created_at))";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const THREAD_COLUMNS = `thread.id::text, thread.version::text, thread.attention_state AS "attentionState",
        thread.follow_up_at AS "followUpAt",
        thread.assigned_to_membership_id::text AS "assignedMembershipId",
        COALESCE(NULLIF(BTRIM(assigned_user.name), ''), assigned_user.email) AS "assignedDisplayName",
        thread.delivery_channel AS "deliveryChannel", thread.provider_channel AS "providerChannel",
        -- An Instagram guest without a profile name is named by their username, which is contact data.
        CASE WHEN NOT $2::boolean AND thread.delivery_channel = 'instagram'
               AND thread.guest_display_name ~ '^@[A-Za-z0-9._]{1,30}$' THEN NULL
             ELSE COALESCE(NULLIF(BTRIM(thread.guest_display_name), ''), guest.display_name)
        END AS "guestDisplayName",
        CASE WHEN $2::boolean THEN COALESCE(NULLIF(BTRIM(thread.guest_email), ''), guest.email) END AS "guestEmail",
        CASE WHEN $2::boolean THEN guest.phone END AS "guestPhone",
        COALESCE(NULLIF(BTRIM(thread.guest_email), ''), guest.email) AS "replyEmail",
        thread.conversation_context_state AS "conversationContextState",
        thread.guest_booking_id::text AS "bookingId", booking.public_reference AS "bookingReference",
        CASE WHEN thread.delivery_channel <> 'instagram'
          THEN COALESCE(thread.source_booking_id, thread.source_thread_id) END AS "sourceReference",
        thread.inquiry_arrival_date::text AS "inquiryArrivalDate",
        thread.inquiry_departure_date::text AS "inquiryDepartureDate",
        thread.inquiry_adults AS "inquiryAdults", thread.inquiry_children AS "inquiryChildren",
        booking.check_in::text AS "linkedCheckIn", booking.check_out::text AS "linkedCheckOut",
        (booking.check_out - booking.check_in)::int AS "linkedNights",
        booking.adults AS "linkedAdults", booking.children AS "linkedChildren",
        booking.room_count AS "linkedRoomCount", booking.lifecycle_status AS "linkedStatus",
        booking_room.name AS "linkedRoomName", booking_room.room_number AS "linkedRoomNumber",
        thread.unread_count AS "unreadCount",
        to_char(${ACTIVITY} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "activityAt",
        thread.last_message_preview AS "lastMessagePreview", thread.last_message_at AS "lastMessageAt",
        COALESCE(last_message.has_attachments, FALSE) AS "lastMessageHasAttachments",
        last_message.direction AS "lastMessageDirection",
        COALESCE(last_message.delivery_state IN ('held', 'failed'), FALSE) AS "lastMessageUndelivered",
        EXISTS (SELECT 1 FROM pms.inbox_reply_drafts draft
                WHERE draft.property_id = thread.property_id AND draft.thread_id = thread.id)
          AS "replyDraftWaiting",
        EXISTS (SELECT 1 FROM pms.channel_connections connection
                WHERE connection.property_id = thread.property_id AND connection.provider = 'channex'
                  AND connection.connection_status IN ('connected', 'degraded')
                  AND connection.messaging_app_installed) AS "otaConnectionReady",
        COALESCE((thread.source = 'channex' AND BTRIM(thread.source_thread_id) <> ''), FALSE)
          AS "otaThreadReplyable",
        COALESCE((thread.source = 'channex' AND thread.delivery_channel = 'ota'
          AND lower(BTRIM(thread.provider_channel)) IN
            ('booking.com', 'booking_com', 'bookingcom', 'airbnb', 'expedia')
          AND BTRIM(thread.source_thread_id) <> ''
          -- VAY-2605: a conversation started from a booking has no Channex thread to act on yet.
          AND thread.source_thread_id NOT LIKE 'booking:%'), FALSE) AS "providerActionAvailable",
        COALESCE((SELECT jsonb_agg(result) FROM (
          SELECT DISTINCT ON (job.payload->>'action') job.payload->>'action' AS action,
            CASE WHEN job.status IN ('pending', 'running') THEN COALESCE(job.job_metadata->>'outcome', 'pending')
              ELSE COALESCE(job.job_metadata->>'outcome', 'held') END AS state,
            job.job_metadata->>'reason' AS reason, (job.payload->>'expectedVersion')::bigint AS "threadVersion"
          FROM platform.jobs job WHERE job.property_id = thread.property_id
            AND job.resource_product = 'pms' AND job.resource_type = 'message_thread' AND job.resource_id = thread.id::text
            AND job.job_type = 'pms.inbox.provider-action.deliver' AND job.source_domain_event_id IS NOT NULL
          ORDER BY job.payload->>'action', job.created_at DESC, job.id DESC
        ) result), '[]'::jsonb) AS "providerActions",
        CASE WHEN thread.delivery_channel = 'instagram' THEN
          -- Off (disconnected or paused) comes first: then nothing answers automatically.
          CASE WHEN NOT COALESCE(concierge.connection_active AND concierge.live, FALSE) THEN 'off'
               WHEN concierge.team_active_until > now() THEN 'team'
               ELSE 'concierge' END END AS "conciergeAnswering",
        concierge.team_active_until AS "conciergeTeamActiveUntil",
        -- The guest's Instagram username is contact data. Threads named before usernames were
        -- stored (VAY-2553) carry it as their display name.
        CASE WHEN $2::boolean AND thread.delivery_channel = 'instagram'
          THEN COALESCE(concierge.guest_username,
            CASE WHEN thread.guest_display_name ~ '^@[A-Za-z0-9._]{1,30}$'
              THEN substr(thread.guest_display_name, 2) END) END AS "conciergeGuestUsername",
        concierge.account_username AS "conciergeAccountUsername",
        concierge.check_guest AS "conciergeCheckGuest"`;

// VAY-2496: Concierge's Instagram chats show with OTA and email conversations (decision 257). The
// team answers them in the Instagram app, so they never take a reply here.
const SHOWN_THREAD = "thread.delivery_channel IN ('ota', 'email', 'instagram')";

const THREAD_FROM = `FROM pms.message_threads thread
  LEFT JOIN booking.guest_bookings booking
    ON booking.id = thread.guest_booking_id AND booking.property_id = thread.property_id
  LEFT JOIN LATERAL (
    SELECT NULLIF(BTRIM(CONCAT_WS(' ', booking_guest.first_name, booking_guest.last_name)), '') AS display_name,
           NULLIF(BTRIM(booking_guest.email), '') AS email, NULLIF(BTRIM(booking_guest.phone), '') AS phone
    FROM booking.booking_guests booking_guest WHERE booking_guest.guest_booking_id = booking.id
    ORDER BY CASE booking_guest.guest_role WHEN 'booker' THEN 0 WHEN 'primary_guest' THEN 1 ELSE 2 END,
             booking_guest.created_at, booking_guest.id LIMIT 1
  ) guest ON TRUE
  LEFT JOIN identity.organization_memberships assigned_membership
    ON assigned_membership.id = thread.assigned_to_membership_id
  LEFT JOIN identity.users assigned_user ON assigned_user.id = assigned_membership.user_id
  LEFT JOIN LATERAL (
    -- VAY-2320: a booking with rooms of several types names each type with its count. Rooms an
    -- OTA change removed are left out.
    SELECT COALESCE(CASE WHEN booking.room_count > 1 THEN (
             SELECT string_agg(rooms.count || ' × ' || rooms.name, ' + ' ORDER BY rooms.first_position)
             FROM (
               SELECT room_type_count.name, count(*) AS count,
                      min(typed.position) AS first_position
               FROM pms.operational_booking_assignments typed
               JOIN pms.room_types room_type_count
                 ON room_type_count.id = typed.room_type_id
                AND room_type_count.property_id = typed.property_id
               WHERE typed.guest_booking_id = booking.id AND typed.property_id = booking.property_id
                 AND NOT (typed.assignment_status = 'released'
                   AND typed.assignment_payload @> '{"channexAlterationReleased":true}')
               GROUP BY room_type_count.id, room_type_count.name
             ) rooms
             HAVING count(*) > 1
           ) END, room_type.name) AS name,
           room.room_number
    FROM pms.operational_booking_assignments assignment
    LEFT JOIN pms.room_types room_type
      ON room_type.id = assignment.room_type_id AND room_type.property_id = assignment.property_id
    LEFT JOIN pms.rooms room
      ON room.id = assignment.room_id AND room.property_id = assignment.property_id
    WHERE assignment.guest_booking_id = booking.id AND assignment.property_id = booking.property_id
    ORDER BY assignment.position, assignment.id LIMIT 1
  ) booking_room ON TRUE
  LEFT JOIN LATERAL (
    SELECT EXISTS (SELECT 1 FROM pms.message_attachments attachment
                   WHERE attachment.property_id = message.property_id AND attachment.message_id = message.id)
             AS has_attachments,
           message.direction, message.delivery_state
    FROM pms.messages message
    WHERE message.property_id = thread.property_id AND message.thread_id = thread.id
    ORDER BY message.sent_at DESC, message.id DESC LIMIT 1
  ) last_message ON TRUE
  LEFT JOIN LATERAL (
    -- VAY-2496: Concierge's state for its Instagram chats, named '<hotel account>:<guest>' at this
    -- property (a chat made anonymous matches nothing).
    SELECT connection.username AS account_username,
           connection.status = 'active' AS connection_active,
           COALESCE(settings.live, FALSE) AS live,
           conversation.team_active_until, conversation.guest_username,
           -- VAY-2692: Concierge asked for dates, and the first message may come from a staying guest.
           -- Once the team has answered or taken over, the mark is done, also after their 7 days.
           (conversation.status = 'asking' AND conversation.status_reason = 'check_guest'
             AND conversation.team_active_until IS NULL) AS check_guest
    FROM booking.concierge_connections connection
    LEFT JOIN booking.concierge_conversations conversation
      ON conversation.connection_id = connection.id
     AND conversation.property_id = connection.property_id
     AND conversation.guest_external_id = split_part(thread.source_thread_id, ':', 2)
    LEFT JOIN booking.concierge_settings settings ON settings.property_id = connection.property_id
    WHERE thread.source = 'meta' AND thread.delivery_channel = 'instagram'
      AND connection.property_id = thread.property_id AND connection.channel = 'instagram'
      AND connection.external_account_id = split_part(thread.source_thread_id, ':', 1)
  ) concierge ON TRUE`;

export function createPgPmsInboxReadPort(config: {
  connectionString: string;
  emailReplyRoutes: PmsInboxEmailReplyRouteReadPort;
  attachmentMediaAccessEnabled: boolean;
  providerMutationEnabled?: boolean;
  /** VAY-2605: hotels that answer Booking.com and Airbnb guests from the Inbox (unset: all). */
  otaReplyPropertyIds?: readonly string[];
  pool?: PmsInboxReadPool;
  max?: number;
}): PmsInboxReadPort {
  if (!config.pool && !config.connectionString.trim())
    throw new Error("PMS Inbox read model connectionString must not be empty");
  const ownsPool = !config.pool;
  const pool =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });
  const otaReplies = (propertyId: string) =>
    pmsInboxOtaRepliesAllowed(config.otaReplyPropertyIds, propertyId);

  return {
    async listThreads(input) {
      const fingerprint = pmsInboxListFilterFingerprint(input);
      const cursor = input.cursor ? decodePmsInboxListCursor(input.cursor, fingerprint) : undefined;
      if (input.cursor && !cursor)
        return {
          ok: false,
          error: { code: "invalid_cursor", message: "Inbox cursor does not match its filters." },
        };

      const values: unknown[] = [input.propertyId, input.canReadGuestContact];
      const where = ["thread.property_id = $1::uuid", SHOWN_THREAD];
      const add = (condition: string, value: unknown) => {
        values.push(value);
        where.push(condition.replaceAll("?", `$${values.length}`));
      };
      if (input.attentionState) add("thread.attention_state = ?", input.attentionState);
      if (input.unread !== undefined)
        where.push(`thread.unread_count ${input.unread ? ">" : "="} 0`);
      if (input.channel) add("thread.delivery_channel = ?", input.channel);
      if (input.assignee === "unassigned") where.push("thread.assigned_to_membership_id IS NULL");
      else if (input.assignee)
        add(
          "thread.assigned_to_membership_id::text = ?",
          input.assignee === "me" ? input.actorMembershipId : input.assignee,
        );
      if (input.search) {
        add(
          `(position(lower(?) in lower(COALESCE(NULLIF(BTRIM(thread.guest_display_name), ''), guest.display_name, ''))) > 0
            OR position(lower(?) in lower(COALESCE(booking.public_reference, ''))) > 0
            OR position(lower(?) in lower(COALESCE(thread.source_booking_id, thread.source_thread_id, ''))) > 0
            OR EXISTS (SELECT 1 FROM pms.messages message
                       WHERE message.property_id = thread.property_id AND message.thread_id = thread.id
                         AND position(lower(?) in lower(message.body)) > 0)
            OR EXISTS (SELECT 1 FROM pms.message_internal_notes note
                       WHERE note.property_id = thread.property_id AND note.thread_id = thread.id
                         AND position(lower(?) in lower(note.body)) > 0))`,
          input.search,
        );
      }
      if (cursor) {
        values.push(cursor.activityAt, cursor.id);
        const activityAt = `$${values.length - 1}`;
        const id = `$${values.length}`;
        where.push(
          `(${ACTIVITY} < ${activityAt}::timestamptz OR (${ACTIVITY} = ${activityAt}::timestamptz AND thread.id < ${id}::uuid))`,
        );
      }
      values.push(input.limit + 1);

      const result = await pool.query<ThreadRow>(
        `SELECT ${THREAD_COLUMNS}
         ${THREAD_FROM}
         WHERE ${where.join(" AND ")}
         ORDER BY ${ACTIVITY} DESC, thread.id DESC LIMIT $${values.length}`,
        values,
      );
      const rows = result.rows.slice(0, input.limit);
      const emailRoutes = await resolvePmsInboxEmailReplyRoutes(
        config.emailReplyRoutes,
        input.propertyId,
        rows
          .filter((row) => row.deliveryChannel === "email")
          .map((row) => ({ threadId: row.id, guestEmail: row.replyEmail })),
      );
      return {
        ok: true,
        value: {
          propertyId: input.propertyId,
          items: rows.map((row) => ({
            propertyId: input.propertyId,
            thread: toSummary(row, emailRoutes.get(row.id), otaReplies(input.propertyId)),
          })),
          nextCursor:
            result.rows.length > input.limit && rows.at(-1)
              ? encodePmsInboxListCursor(fingerprint, rows.at(-1)!)
              : null,
        },
      };
    },

    async getThread(input) {
      if (!UUID.test(input.threadId))
        return {
          ok: false,
          error: { code: "thread_not_found", message: "Inbox thread was not found." },
        };
      const fingerprint = pmsInboxTimelineFingerprint(input.propertyId, input.threadId);
      const cursor = input.before
        ? decodePmsInboxTimelineCursor(input.before, fingerprint)
        : undefined;
      if (input.before && !cursor)
        return {
          ok: false,
          error: { code: "invalid_cursor", message: "Inbox timeline cursor is invalid." },
        };

      const threadResult = await pool.query<ThreadRow>(
        `SELECT ${THREAD_COLUMNS}
         ${THREAD_FROM}
         WHERE thread.property_id = $1::uuid AND thread.id = $3::uuid AND ${SHOWN_THREAD}`,
        [input.propertyId, input.canReadGuestContact, input.threadId],
      );
      const threadRow = threadResult.rows[0];
      if (!threadRow)
        return {
          ok: false,
          error: { code: "thread_not_found", message: "Inbox thread was not found." },
        };

      const values: unknown[] = [input.propertyId, input.threadId];
      const before = cursor
        ? (() => {
            values.push(cursor.occurredAt, cursor.kind, cursor.id);
            return `WHERE ("occurredAtValue" < $3::timestamptz
              OR ("occurredAtValue" = $3::timestamptz AND (kind < $4
                OR (kind = $4 AND id < $5::uuid))))`;
          })()
        : "";
      values.push(input.messageLimit + 1);
      const timelineResult = await pool.query<TimelineRow>(
        `WITH timeline AS (
           SELECT message.id, 'message'::text AS kind, message.sent_at AS "occurredAtValue",
                  message.direction, message.sender_type AS "senderType",
                  COALESCE(NULLIF(BTRIM(message.sender_display_name), ''),
                           NULLIF(BTRIM(sender.name), ''), sender.email) AS "senderName",
                  message.body AS text, message.read_at AS "readAt",
                  COALESCE(message.delivery_state,
                    CASE WHEN message.direction = 'outbound'
                                AND timeline_thread.source IN ('channex', 'migration')
                      THEN 'sent' END) AS "deliveryState",
                  COALESCE(message.delivery_channel,
                    CASE WHEN message.direction = 'outbound'
                                AND timeline_thread.source IN ('channex', 'migration')
                      THEN timeline_thread.delivery_channel END) AS "deliveryChannel",
                  message.delivery_reason_code AS "deliveryReasonCode",
                  message.latest_provider_receipt_at AS "providerAcknowledgedAt",
                  CASE
                    WHEN message.direction <> 'outbound' THEN NULL
                    WHEN message.delivery_state IS NOT NULL THEN 'vayada'
                    WHEN timeline_thread.source = 'channex'
                     AND message.sender_user_id IS NULL
                     AND message.raw_payload ->> 'provider' = 'channex'
                     AND EXISTS (SELECT 1 FROM pms.channel_connections connection
                                 WHERE connection.property_id = message.property_id
                                   AND connection.provider = 'channex'
                                   AND connection.created_at <= message.sent_at
                                   -- A handed-over hotel: the old system sent until then.
                                   AND COALESCE(
                                     CASE WHEN connection.connection_metadata -> 'channexAttach'
                                                 ->> 'legacyDisabledAt'
                                               ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
                                       THEN (connection.connection_metadata -> 'channexAttach'
                                               ->> 'legacyDisabledAt')::timestamptz
                                     END,
                                     connection.created_at) <= message.sent_at)
                      THEN 'channel'
                    ELSE 'unknown'
                  END AS "deliveryOrigin",
                  NULL::uuid AS "authorMembershipId", NULL::text AS "authorDisplayName"
           FROM pms.messages message
           JOIN pms.message_threads timeline_thread
             ON timeline_thread.id = message.thread_id
            AND timeline_thread.property_id = message.property_id
           LEFT JOIN identity.users sender ON sender.id = message.sender_user_id
           WHERE message.property_id = $1::uuid AND message.thread_id = $2::uuid
           UNION ALL
           SELECT note.id, 'internal_note'::text, note.created_at,
                  NULL::text, NULL::text, NULL::text, note.body, NULL::timestamptz,
                  NULL::text, NULL::text, NULL::text, NULL::timestamptz, NULL::text,
                  note.author_membership_id, note.author_display_name
           FROM pms.message_internal_notes note
           WHERE note.property_id = $1::uuid AND note.thread_id = $2::uuid
         )
         SELECT id::text, kind,
                to_char("occurredAtValue" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",
                direction, "senderType", "senderName", text, "readAt", "deliveryState",
                "deliveryChannel", "deliveryReasonCode", "providerAcknowledgedAt", "deliveryOrigin",
                "authorMembershipId"::text, "authorDisplayName"
         FROM timeline ${before}
         ORDER BY "occurredAtValue" DESC, kind DESC, id DESC LIMIT $${values.length}`,
        values,
      );
      const rows = timelineResult.rows.slice(0, input.messageLimit);
      const oldestRow = rows.at(-1);
      const messageIds = rows.filter((row) => row.kind === "message").map((row) => row.id);
      const attachments = messageIds.length
        ? await readAttachments(
            pool,
            input.propertyId,
            input.threadId,
            messageIds,
            config.attachmentMediaAccessEnabled,
          )
        : new Map<string, PmsInboxAttachment[]>();
      const emailRoutes = await resolvePmsInboxEmailReplyRoutes(
        config.emailReplyRoutes,
        input.propertyId,
        threadRow.deliveryChannel === "email"
          ? [{ threadId: threadRow.id, guestEmail: threadRow.replyEmail }]
          : [],
      );

      const inquiry =
        config.providerMutationEnabled &&
        threadRow.providerChannel?.trim().toLowerCase() === "airbnb"
          ? await readPmsInboxInquiryContext(
              pool,
              input.propertyId,
              input.threadId,
              Number(threadRow.version),
            )
          : null;
      const priorInquiryDecision = inquiry
        ? await pool.query(
            `SELECT 1 FROM platform.jobs WHERE property_id = $1 AND job_type = 'pms.inbox.provider-action.deliver'
          AND payload->>'action' = 'airbnb_preapprove' AND payload->'inquiry'->>'eventId' = $2
          AND (status <> 'failed' OR job_metadata->>'reason' = 'ambiguous_provider_outcome') LIMIT 1`,
            [input.propertyId, inquiry.eventId],
          )
        : null;
      const canPreapprove = inquiry && !priorInquiryDecision?.rows.length;
      return {
        ok: true,
        value: {
          propertyId: input.propertyId,
          thread: toSummary(threadRow, emailRoutes.get(threadRow.id), otaReplies(input.propertyId)),
          providerActions: threadRow.providerActions ?? [],
          inquiryPreapproval: canPreapprove
            ? {
                listingId: inquiry.listingId,
                arrivalDate: inquiry.arrivalDate,
                departureDate: inquiry.departureDate,
                adults: inquiry.adults,
                children: inquiry.children,
                currency: inquiry.currency,
              }
            : null,
          availableProviderActions:
            config.providerMutationEnabled &&
            threadRow.providerActionAvailable &&
            threadRow.otaConnectionReady
              ? (
                  [
                    "channex_close",
                    ...(canPreapprove ? ["airbnb_preapprove"] : []),
                    ...(["booking.com", "booking_com", "bookingcom"].includes(
                      threadRow.providerChannel?.trim().toLowerCase() ?? "",
                    )
                      ? ["booking_com_no_reply_needed"]
                      : []),
                  ] as PmsInboxProviderAction[]
                ).filter(
                  (action) =>
                    !(threadRow.providerActions ?? []).some(
                      (outcome) =>
                        outcome.action === action &&
                        (["pending", "retrying"].includes(outcome.state) ||
                          outcome.reason === "ambiguous_provider_outcome" ||
                          (outcome.state === "confirmed" &&
                            (outcome.threadVersion === null ||
                              outcome.threadVersion === Number(threadRow.version)))),
                    ),
                )
              : [],
          timeline: [...rows].reverse().map((row) => ({
            propertyId: input.propertyId,
            threadId: input.threadId,
            item: toTimelineItem(row, attachments.get(row.id) ?? []),
          })),
          previousCursor:
            timelineResult.rows.length > input.messageLimit && oldestRow
              ? encodePmsInboxTimelineCursor(fingerprint, oldestRow)
              : null,
        },
      };
    },

    async unreadCount(propertyId) {
      const result = await pool.query<{
        threadCount: number;
        messageCount: number;
        needsAttention: number;
        followUp: number;
      }>(
        `SELECT count(*) FILTER (WHERE unread_count > 0)::int AS "threadCount",
                COALESCE(sum(unread_count), 0)::int AS "messageCount",
                count(*) FILTER (WHERE attention_state = 'needs_attention')::int AS "needsAttention",
                count(*) FILTER (WHERE attention_state = 'follow_up')::int AS "followUp"
         FROM pms.message_threads thread WHERE property_id = $1::uuid AND ${SHOWN_THREAD}`,
        [propertyId],
      );
      const count = result.rows[0];
      if (!count) throw new Error("PMS Inbox unread query returned no row");
      return {
        propertyId,
        threadCount: count.threadCount,
        messageCount: count.messageCount,
        attentionCounts: { needsAttention: count.needsAttention, followUp: count.followUp },
      };
    },

    async listDirectBookings(propertyId) {
      const result = await pool.query<
        Omit<PmsInboxDirectBooking, "propertyId" | "source" | "primaryGuest" | "stay"> & {
          guestDisplayName: string;
          checkIn: string;
          checkOut: string;
        }
      >(
        `SELECT booking.id::text AS "guestBookingId",
                booking.public_reference AS "bookingReference",
                booking.lifecycle_status AS status,
                booking.check_in::text AS "checkIn", booking.check_out::text AS "checkOut",
                COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', guest.first_name, guest.last_name)), ''), 'Guest')
                  AS "guestDisplayName"
         FROM booking.guest_bookings booking
         LEFT JOIN LATERAL (
           SELECT booking_guest.first_name, booking_guest.last_name
           FROM booking.booking_guests booking_guest
           WHERE booking_guest.guest_booking_id = booking.id
           ORDER BY CASE booking_guest.guest_role WHEN 'booker' THEN 0 WHEN 'primary_guest' THEN 1 ELSE 2 END,
                    booking_guest.created_at, booking_guest.id LIMIT 1
         ) guest ON TRUE
         WHERE booking.property_id = $1::uuid AND booking.booking_channel = 'direct'
           AND booking.lifecycle_status IN ('confirmed', 'canceled', 'completed', 'no_show')
         ORDER BY booking.check_in DESC, booking.id DESC LIMIT 500`,
        [propertyId],
      );
      return {
        propertyId,
        items: result.rows.map((row) => ({
          propertyId,
          guestBookingId: row.guestBookingId,
          bookingReference: row.bookingReference,
          source: "direct_booking" as const,
          status: row.status,
          primaryGuest: { displayName: row.guestDisplayName },
          stay: { checkIn: row.checkIn, checkOut: row.checkOut },
        })),
      };
    },

    async close() {
      if (ownsPool) await pool.end?.();
    },
  };
}

async function readAttachments(
  pool: PmsInboxReadPool,
  propertyId: string,
  threadId: string,
  messageIds: readonly string[],
  accessEnabled: boolean,
): Promise<Map<string, PmsInboxAttachment[]>> {
  const result = await pool.query<AttachmentRow>(
    `SELECT attachment.id::text, attachment.message_id::text AS "messageId",
            (media.id IS NOT NULL
              AND COALESCE(NULLIF(BTRIM(attachment.filename), ''), media.original_filename) IS NOT NULL
              AND COALESCE(NULLIF(BTRIM(attachment.content_type), ''), media.content_type) IS NOT NULL
              AND COALESCE(attachment.size_bytes::bigint, media.size_bytes)
                    BETWEEN 0 AND 9007199254740991) AS available,
            media.id::text AS "mediaId",
            COALESCE(NULLIF(BTRIM(attachment.filename), ''), media.original_filename) AS filename,
            COALESCE(NULLIF(BTRIM(attachment.content_type), ''), media.content_type) AS "contentType",
            COALESCE(attachment.size_bytes::bigint, media.size_bytes)::text AS size
     FROM pms.message_attachments attachment
     JOIN pms.messages message
       ON message.id = attachment.message_id AND message.property_id = attachment.property_id
     LEFT JOIN platform.media_objects media
       ON media.id = attachment.platform_media_object_id
      AND media.property_id = attachment.property_id
      AND media.visibility = 'private' AND media.purpose = 'pms.messaging.attachment'
      AND media.resource_product = 'pms'
      AND ((media.resource_type = 'message_thread' AND media.resource_id = message.thread_id::text)
        OR (media.resource_type = 'message_attachment' AND media.resource_id = attachment.id::text))
      AND media.lifecycle_status = 'active' AND media.storage_kind = 'vayada_managed'
      AND media.storage_key LIKE 'private/%' AND media.deleted_at IS NULL
     WHERE attachment.property_id = $1::uuid AND message.thread_id = $2::uuid
       AND attachment.message_id = ANY($3::uuid[])
     ORDER BY attachment.created_at, attachment.id`,
    [propertyId, threadId, messageIds],
  );
  const byMessage = new Map<string, PmsInboxAttachment[]>();
  for (const row of result.rows) {
    const size = row.size === null ? null : Number(row.size);
    const attachment: PmsInboxAttachment =
      accessEnabled &&
      row.available &&
      row.mediaId &&
      row.filename &&
      row.contentType &&
      Number.isSafeInteger(size)
        ? {
            id: row.id,
            availability: "available",
            mediaId: row.mediaId,
            filename: row.filename,
            contentType: row.contentType,
            size: size!,
            accessPath: `/api/media/pms/properties/${propertyId}/messaging/threads/${threadId}/attachments/${row.id}`,
          }
        : {
            id: row.id,
            availability: "unavailable",
            mediaId: null,
            filename: row.filename,
            contentType: row.contentType,
            size: Number.isSafeInteger(size) ? size : null,
            accessPath: null,
          };
    byMessage.set(row.messageId, [...(byMessage.get(row.messageId) ?? []), attachment]);
  }
  return byMessage;
}

function toTimelineItem(row: TimelineRow, attachments: PmsInboxAttachment[]): PmsInboxTimelineItem {
  if (row.kind === "internal_note")
    return {
      kind: "internal_note",
      note: {
        id: row.id,
        author: {
          membershipId: required(row.authorMembershipId),
          displayName: required(row.authorDisplayName),
        },
        text: row.text,
        occurredAt: instant(row.occurredAt)!,
      },
    };
  return {
    kind: "message",
    message: {
      id: row.id,
      direction: required(row.direction),
      sender: { type: required(row.senderType), name: row.senderName },
      text: row.text || null,
      occurredAt: instant(row.occurredAt)!,
      readAt: instant(row.readAt),
      attachments,
      delivery:
        row.direction === "inbound"
          ? null
          : {
              state: required(row.deliveryState),
              channel: row.deliveryChannel,
              reasonCode: row.deliveryReasonCode,
              providerAcknowledgedAt: instant(row.providerAcknowledgedAt),
              origin: row.deliveryOrigin ?? "unknown",
            },
    },
  };
}

function toSummary(
  row: ThreadRow,
  emailRoute: PmsInboxEmailReplyRoute | undefined,
  otaRepliesAllowed: boolean,
): PmsInboxThreadSummary {
  const version = Number(row.version);
  if (!Number.isSafeInteger(version) || version < 1)
    throw new Error("Invalid Inbox thread version");
  const assignedTo = row.assignedMembershipId
    ? { membershipId: row.assignedMembershipId, displayName: required(row.assignedDisplayName) }
    : null;
  const guest = {
    displayName: row.guestDisplayName,
    ...(row.guestEmail ? { email: row.guestEmail } : {}),
    ...(row.guestPhone ? { phone: row.guestPhone } : {}),
  };
  const conversationContext =
    row.conversationContextState === "linked"
      ? {
          state: "linked" as const,
          bookingId: required(row.bookingId),
          reference: required(row.bookingReference),
          stay: {
            checkIn: required(row.linkedCheckIn),
            checkOut: required(row.linkedCheckOut),
            nights: requiredNonNegativeInteger(row.linkedNights, "linked booking nights"),
            adults: requiredNonNegativeInteger(row.linkedAdults, "linked booking adults"),
            children: requiredNonNegativeInteger(row.linkedChildren, "linked booking children"),
            roomCount: requiredNonNegativeInteger(row.linkedRoomCount, "linked booking room count"),
            roomName: row.linkedRoomName,
            roomNumber: row.linkedRoomNumber,
            status: required(row.linkedStatus),
          },
        }
      : row.conversationContextState === "inquiry"
        ? {
            state: "inquiry" as const,
            bookingId: null,
            sourceReference: required(row.sourceReference),
            arrivalDate: row.inquiryArrivalDate,
            departureDate: row.inquiryDepartureDate,
            adults: row.inquiryAdults,
            children: row.inquiryChildren,
          }
        : { state: "unlinked" as const, bookingId: null, sourceReference: row.sourceReference };
  return {
    id: row.id,
    version,
    attentionState: row.attentionState,
    followUpAt: instant(row.followUpAt),
    assignedTo,
    channel: row.deliveryChannel,
    providerChannel: row.providerChannel,
    guest,
    conversationContext,
    unreadCount: row.unreadCount,
    activityAt: instant(row.activityAt)!,
    lastMessage: {
      preview: row.lastMessagePreview,
      at: instant(row.lastMessageAt),
      hasAttachments: row.lastMessageHasAttachments,
      direction: row.lastMessageDirection,
      undelivered: row.lastMessageUndelivered,
    },
    replyDraftWaiting: row.replyDraftWaiting,
    replyRoute: replyRoute(row, emailRoute, otaRepliesAllowed),
    concierge:
      row.deliveryChannel === "instagram"
        ? {
            answering: row.conciergeAnswering ?? "off",
            teamActiveUntil: instant(row.conciergeTeamActiveUntil),
            guestUsername: row.conciergeGuestUsername,
            accountUsername: row.conciergeAccountUsername,
            checkGuest: row.conciergeCheckGuest === true,
          }
        : null,
  };
}

function replyRoute(
  row: ThreadRow,
  emailRoute: PmsInboxEmailReplyRoute | undefined,
  otaRepliesAllowed: boolean,
): PmsInboxReplyRoute {
  if (row.deliveryChannel === "ota") {
    // The same checks as the reply command's route: a conversation without a Channex thread cannot
    // take a reply, so the box must not look ready. An Airbnb inquiry has a thread and can (VAY-2605).
    if (!row.providerChannel?.trim() || !row.otaThreadReplyable)
      return {
        state: "held",
        channel: null,
        providerChannel: row.providerChannel?.trim() || null,
        reasonCode: "provider_conversation_unavailable",
      };
    if (!row.otaConnectionReady)
      return {
        state: "held",
        channel: null,
        providerChannel: row.providerChannel,
        reasonCode: "channel_connection_inactive",
      };
    return otaRepliesAllowed
      ? { state: "ready", channel: "ota", providerChannel: row.providerChannel, reasonCode: null }
      : {
          state: "held",
          channel: null,
          providerChannel: row.providerChannel,
          reasonCode: "ota_replies_disabled",
        };
  }
  if (row.deliveryChannel === "instagram")
    return {
      state: "held",
      channel: null,
      providerChannel: null,
      reasonCode: "reply_in_instagram",
    };
  if (!emailRoute) throw new Error("PMS Inbox email reply route is unavailable");
  return emailRoute;
}

function instant(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function required<T extends string>(value: T | null): T {
  if (!value) throw new Error("Incomplete PMS Inbox read model row");
  return value;
}

function requiredNonNegativeInteger(value: number | null, label: string): number {
  if (value === null || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid PMS Inbox ${label}`);
  }
  return value;
}
