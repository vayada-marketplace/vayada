import type pg from "pg";

/**
 * Concierge's chats in the PMS Inbox (VAY-2540, decision 243): one thread per guest and hotel
 * account (source 'meta', channel 'instagram', not linked to a booking), with the guest's
 * messages, Concierge's answers and what the team wrote in the Instagram app. Instagram text is
 * kept 90 days (decision 17). The Inbox doesn't show these threads until its Instagram view ships.
 */

export type InboxMessage = {
  propertyId: string;
  /** The hotel's Instagram account and the guest's id at it: together they name the thread. */
  accountId: string;
  guestId: string;
  messageId: string;
  sender: "guest" | "concierge" | "team";
  text: string;
  /** A photo, voice note, sticker or story reply: not copied, only noted. */
  attachment?: boolean;
  sentAt: Date;
};

export type ConciergeInbox = ReturnType<typeof createPgConciergeInbox>;

const SENDER_TYPE = { guest: "guest", concierge: "concierge", team: "property_user" } as const;
const REPLY_WINDOW = "24 hours";

export function createPgConciergeInbox(pool: pg.Pool) {
  return {
    /** Idempotent per message id. `threadCreated` is true for a guest's first message. */
    async record(message: InboxMessage): Promise<{ threadId: string; threadCreated: boolean }> {
      const inbound = message.sender === "guest";
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const threadName = `${message.accountId}:${message.guestId}`;
        let threadId: string | undefined;
        let threadCreated = false;
        // Twice: a deletion request or the 12-month rule (jobs/conciergeRetention.ts) can rename
        // the thread between the insert and the lock; the guest then gets a new thread.
        for (let attempt = 0; threadId === undefined && attempt < 2; attempt++) {
          const created = await client.query<{ id: string }>(
            `INSERT INTO pms.message_threads
               (property_id, source, source_thread_id, delivery_channel, conversation_context_state,
                attention_state, unread_count, version)
             VALUES ($1, 'meta', $2, 'instagram', 'unlinked', 'needs_attention', 0, 1)
             ON CONFLICT (property_id, source, source_thread_id) DO NOTHING
             RETURNING id::text`,
            [message.propertyId, threadName],
          );
          threadCreated = created.rows.length === 1;
          threadId =
            created.rows[0]?.id ??
            (
              await client.query<{ id: string }>(
                `SELECT id::text FROM pms.message_threads
                  WHERE property_id = $1 AND source = 'meta' AND source_thread_id = $2
                  FOR UPDATE`,
                [message.propertyId, threadName],
              )
            ).rows[0]?.id;
        }
        if (threadId === undefined) throw new Error("Concierge Inbox thread kept disappearing");
        const inserted = await client.query(
          `INSERT INTO pms.messages
             (property_id, thread_id, source_message_id, direction, sender_type, body, sent_at,
              pii_retention_until, delivery_state, delivery_channel, raw_payload)
           VALUES ($1, $2, $3, $4, $5, $6, $7, ($7::timestamptz + interval '90 days')::date,
                   $8, $9, $10::jsonb)
           ON CONFLICT (thread_id, source_message_id) DO NOTHING`,
          [
            message.propertyId,
            threadId,
            message.messageId,
            inbound ? "inbound" : "outbound",
            SENDER_TYPE[message.sender],
            message.text,
            message.sentAt,
            inbound ? null : "sent",
            inbound ? null : "instagram",
            JSON.stringify(
              message.attachment
                ? { channel: "instagram", attachment: true }
                : { channel: "instagram" },
            ),
          ],
        );
        if (inserted.rowCount === 1)
          await client.query(
            `UPDATE pms.message_threads
                SET unread_count = unread_count + $3,
                    attention_state = CASE WHEN $3 = 1 THEN 'needs_attention' ELSE attention_state END,
                    follow_up_at = CASE WHEN $3 = 1 THEN NULL ELSE follow_up_at END,
                    follow_up_by_membership_id = CASE WHEN $3 = 1 THEN NULL ELSE follow_up_by_membership_id END,
                    follow_up_job_id = CASE WHEN $3 = 1 THEN NULL ELSE follow_up_job_id END,
                    done_at = CASE WHEN $3 = 1 THEN NULL ELSE done_at END,
                    done_by_membership_id = CASE WHEN $3 = 1 THEN NULL ELSE done_by_membership_id END,
                    done_reason = CASE WHEN $3 = 1 THEN NULL ELSE done_reason END,
                    -- Instagram lets the hotel answer for 24 hours after the guest's last message.
                    reply_window_ends_at = CASE WHEN $3 = 1
                      THEN GREATEST(reply_window_ends_at, $4::timestamptz + interval '${REPLY_WINDOW}')
                      ELSE reply_window_ends_at END,
                    last_message_at = CASE WHEN last_message_at IS NULL OR last_message_at <= $4
                      THEN $4 ELSE last_message_at END,
                    last_message_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= $4
                      THEN LEFT($5, 280) ELSE last_message_preview END,
                    last_message_direction = CASE WHEN last_message_at IS NULL OR last_message_at <= $4
                      THEN $6 ELSE last_message_direction END,
                    version = version + CASE WHEN $7 THEN 0 ELSE 1 END,
                    updated_at = now()
              WHERE property_id = $1 AND id = $2`,
            [
              message.propertyId,
              threadId,
              inbound ? 1 : 0,
              message.sentAt,
              message.text,
              inbound ? "inbound" : "outbound",
              threadCreated,
            ],
          );
        await client.query("COMMIT");
        return { threadId, threadCreated };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    /**
     * An unsent message keeps its place in the thread without its text. The thread's preview is
     * cleared too when it showed that message.
     */
    async forget(
      message: Pick<InboxMessage, "propertyId" | "accountId" | "guestId" | "messageId">,
    ) {
      await pool.query(
        `WITH forgotten AS (
           UPDATE pms.messages m
              SET body = '', raw_payload = m.raw_payload || '{"unsent": true}'::jsonb
             FROM pms.message_threads t
            WHERE t.property_id = $1 AND t.source = 'meta' AND t.source_thread_id = $2
              AND m.property_id = $1 AND m.thread_id = t.id AND m.source_message_id = $3
           RETURNING m.thread_id, m.sent_at
         )
         UPDATE pms.message_threads t
            SET last_message_preview = CASE WHEN t.last_message_at = f.sent_at THEN ''
                  ELSE t.last_message_preview END,
                version = t.version + 1,
                updated_at = now()
           FROM forgotten f
          WHERE t.property_id = $1 AND t.id = f.thread_id`,
        [message.propertyId, `${message.accountId}:${message.guestId}`, message.messageId],
      );
    },

    /** The guest's Instagram name or @username, read once when the thread starts. */
    async nameGuest(propertyId: string, threadId: string, name: string): Promise<void> {
      await pool.query(
        `UPDATE pms.message_threads SET guest_display_name = LEFT($3, 200), updated_at = now()
          WHERE property_id = $1 AND id = $2 AND guest_display_name IS NULL`,
        [propertyId, threadId, name],
      );
    },
  };
}
