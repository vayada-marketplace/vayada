import type pg from "pg";

import type { ConciergeChannel, GuestProfile } from "./channel.js";
import type { SealedToken } from "./tokenCodec.js";

/**
 * Concierge's own state in PostgreSQL (VAY-2537, migration 0565). Message text is not kept here:
 * the messages live in the PMS Inbox (decision 243).
 */

/** After a team member writes in a chat, Concierge stays quiet there this long (spec §9); the
 * guest's next message after it starts the chat fresh (VAY-2690). */
export const TEAM_TAKEOVER = "7 days";

export type ConversationStatus =
  | "new"
  | "asking"
  | "offer_sent"
  | "offer_opened"
  | "booked"
  | "handed_over"
  | "expired";

/** The dates and guests Concierge understood. No message text. */
export type ConciergeRequest = Readonly<Record<string, unknown>>;

export type ActiveConnection = {
  id: string;
  propertyId: string;
  channel: ConciergeChannel;
  externalAccountId: string;
  externalPageId: string | null;
  tokenRevision: number;
  token: SealedToken;
};

export type ConversationState = {
  id: string;
  propertyId: string;
  connectionId: string;
  guestExternalId: string;
  status: ConversationStatus;
  statusReason: string | null;
  questionsAsked: number;
  request: ConciergeRequest | null;
  lastGuestMessageAt: Date | null;
  teamActiveUntil: Date | null;
  /** Replies Concierge sent in this chat today (UTC) and offers so far: its limits (VAY-2546). */
  repliesToday: number;
  offersSent: number;
  version: number;
};

export type ConversationUpdate = {
  status: ConversationStatus;
  statusReason: string | null;
  questionsAsked: number;
  request: ConciergeRequest | null;
};

/** What a claimed turn sends, counted against Concierge's limits. */
export type TurnCount = { reply: boolean; offers: number };

export type MessageSender = "guest" | "team" | "concierge";

export type ConciergeStore = {
  findActiveConnection(
    channel: ConciergeChannel,
    externalAccountId: string,
  ): Promise<ActiveConnection | null>;
  /**
   * Records that a message id was seen on the connection. `isNew` is false when it was seen before
   * (a webhook delivered again); `sentBy` then says who sent it, when known.
   */
  claimMessage(
    connectionId: string,
    messageId: string,
    sentBy: MessageSender,
  ): Promise<{ isNew: boolean; sentBy: MessageSender | null }>;
  /** True only when the hotel finished setup and its switch is on. */
  isLive(propertyId: string): Promise<boolean>;
  /** Replies Concierge sent today (UTC) in all the hotel's chats. */
  hotelRepliesToday(propertyId: string): Promise<number>;
  recordGuestMessage(
    connection: ActiveConnection,
    guestExternalId: string,
    at: Date,
  ): Promise<ConversationState>;
  recordTeamReply(
    connection: ActiveConnection,
    guestExternalId: string,
    at: Date,
  ): Promise<ConversationState>;
  /**
   * Claims Concierge's turn and counts what it sends. False when the conversation changed since
   * `expectedVersion` was read, or the hotel switched Concierge off or disconnected / reconnected
   * the account meanwhile.
   */
  updateConversation(
    id: string,
    expectedVersion: number,
    tokenRevision: number,
    update: ConversationUpdate,
    count: TurnCount,
  ): Promise<boolean>;
  /** The claimed turn's messages did not all go out. */
  noteSendFailed(id: string): Promise<void>;
  /**
   * The guest's Instagram name and username, read once when their chat starts. Staff find a
   * guest's chat by the username for a deletion request (concierge/guestDeletion.ts).
   */
  nameGuest(
    connection: ActiveConnection,
    guestExternalId: string,
    profile: GuestProfile,
  ): Promise<void>;
  /** True until the guest's conversation has their username. */
  needsGuestName(connection: ActiveConnection, guestExternalId: string): Promise<boolean>;
};

// Concierge's day for its limits (VAY-2546).
export const TODAY = "(now() AT TIME ZONE 'UTC')::date";

const CONVERSATION_COLUMNS = `
  id, property_id AS "propertyId", connection_id AS "connectionId",
  guest_external_id AS "guestExternalId", status, status_reason AS "statusReason",
  questions_asked AS "questionsAsked", request,
  last_guest_message_at AS "lastGuestMessageAt", team_active_until AS "teamActiveUntil",
  CASE WHEN replies_day = ${TODAY} THEN replies_on_day ELSE 0 END AS "repliesToday",
  offers_sent AS "offersSent", version`;

const FIND_ACTIVE_CONNECTION = `
  SELECT id, property_id AS "propertyId", channel, external_account_id AS "externalAccountId",
         external_page_id AS "externalPageId", token_revision AS "tokenRevision",
         token_ciphertext AS "ciphertext", token_key_arn AS "keyArn"
    FROM booking.concierge_connections
   WHERE channel = $1 AND external_account_id = $2 AND status = 'active'`;

// The id is inserted or, when seen before, read back. A parallel insert of the same id that isn't
// committed yet returns no row: treated as seen.
const CLAIM_MESSAGE = `
  WITH inserted AS (
    INSERT INTO booking.concierge_message_ids (connection_id, message_id, sent_by)
    VALUES ($1, $2, $3)
    ON CONFLICT (connection_id, message_id) DO NOTHING
    RETURNING sent_by)
  SELECT true AS "isNew", sent_by AS "sentBy" FROM inserted
  UNION ALL
  SELECT false, sent_by FROM booking.concierge_message_ids
   WHERE connection_id = $1 AND message_id = $2 AND NOT EXISTS (SELECT 1 FROM inserted)`;

// The guest wrote after the team's quiet period (VAY-2690): the chat is Concierge's again and starts
// fresh, with the greeting and without the old request, questions or offers. A booked chat stays.
// While the hotel has Concierge paused nobody would answer, so the chat stays the team's until the
// first message after it is switched on.
const STARTS_FRESH = `(chat.status <> 'booked'
  AND EXCLUDED.last_guest_message_at > chat.team_active_until
  AND EXISTS (SELECT 1 FROM booking.concierge_settings settings
               WHERE settings.property_id = chat.property_id AND settings.live))`;

// A message older than the last one seen (a late retry) never moves the time back. A guest
// message alone doesn't change the version: only a claimed turn, a team reply or a fresh start
// does, so a sticker sent while a reply is prepared doesn't cancel that reply. The SET expressions
// read the row before the update, so the quiet period's end counts for all of them, once.
const RECORD_GUEST_MESSAGE = `
  INSERT INTO booking.concierge_conversations AS chat
    (property_id, connection_id, guest_external_id, last_guest_message_at)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT (connection_id, guest_external_id) DO UPDATE
     SET last_guest_message_at = GREATEST(
           chat.last_guest_message_at, EXCLUDED.last_guest_message_at),
         status = CASE WHEN ${STARTS_FRESH} THEN 'new' ELSE chat.status END,
         status_reason = CASE WHEN ${STARTS_FRESH} THEN NULL ELSE chat.status_reason END,
         questions_asked = CASE WHEN ${STARTS_FRESH} THEN 0 ELSE chat.questions_asked END,
         request = CASE WHEN ${STARTS_FRESH} THEN NULL ELSE chat.request END,
         offers_sent = CASE WHEN ${STARTS_FRESH} THEN 0 ELSE chat.offers_sent END,
         team_active_until = CASE WHEN ${STARTS_FRESH} THEN NULL ELSE chat.team_active_until END,
         version = chat.version + CASE WHEN ${STARTS_FRESH} THEN 1 ELSE 0 END,
         updated_at = now()
  RETURNING ${CONVERSATION_COLUMNS}`;

// The first name read stays. Like a guest message, it doesn't change the version.
const NAME_GUEST = `
  INSERT INTO booking.concierge_conversations
    (property_id, connection_id, guest_external_id, guest_username, guest_display_name)
  VALUES ($1, $2, $3, LEFT($4, 64), LEFT($5, 200))
  ON CONFLICT (connection_id, guest_external_id) DO UPDATE
     SET guest_username = COALESCE(booking.concierge_conversations.guest_username,
                                   EXCLUDED.guest_username),
         guest_display_name = COALESCE(booking.concierge_conversations.guest_display_name,
                                       EXCLUDED.guest_display_name),
         updated_at = now()`;

const RECORD_TEAM_REPLY = `
  INSERT INTO booking.concierge_conversations
    (property_id, connection_id, guest_external_id, team_active_until)
  VALUES ($1, $2, $3, $4::timestamptz + $5::interval)
  ON CONFLICT (connection_id, guest_external_id) DO UPDATE
     SET team_active_until = GREATEST(
           booking.concierge_conversations.team_active_until, EXCLUDED.team_active_until),
         version = booking.concierge_conversations.version + 1,
         updated_at = now()
  RETURNING ${CONVERSATION_COLUMNS}`;

// Handing a chat over to the team also starts the team's quiet period, so Concierge sends its
// handover line once and then stays silent there. The connection and the hotel's switch are
// checked again here, so Off or Disconnect stops a reply that was still being prepared. A reply
// counts on its day (the old day's count starts again at 1), an offer for good. A new handover is
// timed and its email becomes due (VAY-2552); the SET expressions read the row before the update.
const UPDATE_CONVERSATION = `
  UPDATE booking.concierge_conversations conversation
     SET status = $3, status_reason = $4, questions_asked = $5, request = $6::jsonb,
         team_active_until = CASE WHEN $3 = 'handed_over'
           THEN GREATEST(team_active_until, now() + $7::interval) ELSE team_active_until END,
         handed_over_at = CASE WHEN $3 = 'handed_over' AND status <> 'handed_over'
           THEN now() ELSE handed_over_at END,
         handover_emailed_at = CASE WHEN $3 = 'handed_over' AND status <> 'handed_over'
           THEN NULL ELSE handover_emailed_at END,
         replies_on_day = CASE WHEN NOT $9::boolean THEN replies_on_day
           WHEN replies_day = ${TODAY} THEN replies_on_day + 1 ELSE 1 END,
         replies_day = CASE WHEN $9::boolean THEN ${TODAY} ELSE replies_day END,
         offers_sent = offers_sent + $10::integer,
         version = version + 1, updated_at = now()
   WHERE id = $1 AND version = $2
     AND EXISTS (SELECT 1 FROM booking.concierge_connections connection
                  WHERE connection.id = conversation.connection_id
                    AND connection.status = 'active' AND connection.token_revision = $8)
     AND EXISTS (SELECT 1 FROM booking.concierge_settings settings
                  WHERE settings.property_id = conversation.property_id AND settings.live)`;

export function createPgConciergeStore(pool: pg.Pool): ConciergeStore {
  const conversation = async (sql: string, values: unknown[]) => {
    const { rows } = await pool.query<ConversationState>(sql, values);
    return rows[0]!;
  };
  return {
    async findActiveConnection(channel, externalAccountId) {
      const { rows } = await pool.query<
        Omit<ActiveConnection, "token"> & { ciphertext: Buffer; keyArn: string }
      >(FIND_ACTIVE_CONNECTION, [channel, externalAccountId]);
      const row = rows[0];
      if (!row) return null;
      const { ciphertext, keyArn, ...connection } = row;
      return { ...connection, token: { ciphertext, keyArn } };
    },
    async claimMessage(connectionId, messageId, sentBy) {
      const { rows } = await pool.query<{ isNew: boolean; sentBy: MessageSender }>(CLAIM_MESSAGE, [
        connectionId,
        messageId,
        sentBy,
      ]);
      return rows[0] ?? { isNew: false, sentBy: null };
    },
    async isLive(propertyId) {
      const { rows } = await pool.query<{ live: boolean }>(
        "SELECT live FROM booking.concierge_settings WHERE property_id = $1",
        [propertyId],
      );
      return rows[0]?.live === true;
    },
    async hotelRepliesToday(propertyId) {
      const { rows } = await pool.query<{ replies: string }>(
        `SELECT COALESCE(sum(replies_on_day), 0) AS replies FROM booking.concierge_conversations
          WHERE property_id = $1 AND replies_day = ${TODAY}`,
        [propertyId],
      );
      return Number(rows[0]!.replies);
    },
    recordGuestMessage: (connection, guestExternalId, at) =>
      conversation(RECORD_GUEST_MESSAGE, [
        connection.propertyId,
        connection.id,
        guestExternalId,
        at,
      ]),
    recordTeamReply: (connection, guestExternalId, at) =>
      conversation(RECORD_TEAM_REPLY, [
        connection.propertyId,
        connection.id,
        guestExternalId,
        at,
        TEAM_TAKEOVER,
      ]),
    async updateConversation(id, expectedVersion, tokenRevision, update, count) {
      const result = await pool.query(UPDATE_CONVERSATION, [
        id,
        expectedVersion,
        update.status,
        update.statusReason,
        update.questionsAsked,
        update.request === null ? null : JSON.stringify(update.request),
        TEAM_TAKEOVER,
        tokenRevision,
        count.reply,
        count.offers,
      ]);
      return result.rowCount === 1;
    },
    async needsGuestName(connection, guestExternalId) {
      const { rows } = await pool.query(
        `SELECT 1 FROM booking.concierge_conversations
          WHERE connection_id = $1 AND guest_external_id = $2 AND guest_username IS NOT NULL`,
        [connection.id, guestExternalId],
      );
      return rows.length === 0;
    },
    async nameGuest(connection, guestExternalId, profile) {
      await pool.query(NAME_GUEST, [
        connection.propertyId,
        connection.id,
        guestExternalId,
        profile.username || null,
        profile.name || null,
      ]);
    },
    async noteSendFailed(id) {
      // The Inbox's "Check guest" mark outlives a failed send: the next turn reads it.
      await pool.query(
        `UPDATE booking.concierge_conversations
            SET status_reason = CASE WHEN status_reason = 'check_guest' THEN status_reason
                                     ELSE 'send_failed' END,
                version = version + 1, updated_at = now()
          WHERE id = $1`,
        [id],
      );
    },
  };
}

/** The hotel's name as guests know it: Concierge's first reply names it. */
export async function readHotelName(pool: pg.Pool, propertyId: string): Promise<string | null> {
  const { rows } = await pool.query<{ name: string | null }>(
    "SELECT display_name AS name FROM hotel_catalog.properties WHERE id = $1",
    [propertyId],
  );
  return rows[0]?.name ?? null;
}
