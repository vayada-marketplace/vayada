import pg from "pg";

/**
 * VAY-2553: Concierge keeps guests' Instagram data only as long as the privacy page says
 * (section D and section 10): the text of the messages and of the replies for 90 days, the rest of
 * the conversation until it is made anonymous after 12 months. The messages live in the PMS Inbox
 * (decision 243), in its Instagram threads only; Channex and every other thread stay untouched.
 *
 * - After 90 days a message keeps its place in the thread without its text (as an unsent message
 *   does), whoever wrote it; the thread's preview goes with it. The message ids Concierge saw go too.
 * - After 12 months without a guest message a conversation is made anonymous: the guest's Instagram
 *   id, name and the request it noted are removed; its status stays, so the Concierge page's
 *   numbers don't change. An Instagram thread quiet for 12 months loses the guest's id and name.
 * - Anonymous threads also lose the Instagram message ids, which carry the account ids.
 *
 * A guest's deletion request does all of it at once for one chat: concierge/guestDeletion.ts.
 */
export const CONCIERGE_TEXT_RETENTION = "90 days";
export const CONCIERGE_ANONYMISE_AFTER = "12 months";
export const CONCIERGE_RETENTION_BATCH_SIZE = 500;
export const CONCIERGE_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type ConciergeRetentionBatch = {
  messages: number;
  previews: number;
  messageIds: number;
  conversations: number;
  threads: number;
  /** Concierge offers (VAY-2543): their dates and party go with the guest's details. */
  offers: number;
};

export type ConciergeRetentionStore = {
  /** Up to `limit` rows of each kind whose time passed at `now`. */
  purgeExpiredBatch(now: Date, limit: number): Promise<ConciergeRetentionBatch>;
  close(): Promise<void>;
};

// Every statement reaches the Inbox only through an Instagram thread.
export const INSTAGRAM_THREAD = "t.source = 'meta' AND t.delivery_channel = 'instagram'";
// Never later than the database's own clock, so a wrong `now` can't remove anything early.
const CUTOFF = "LEAST($1::timestamptz, now()) - $3::text::interval";

export const ANONYMOUS_THREAD = `
  source_thread_id = 'anonymised:' || t.id::text, guest_display_name = NULL, guest_email = NULL,
  last_message_preview = '', version = t.version + 1, updated_at = now()`;

export const ANONYMOUS_MESSAGE_ID = "source_message_id = 'anonymised:' || m.id::text";

/** `$1` is the time it is made anonymous. */
export const ANONYMOUS_CONVERSATION = `
  guest_external_id = 'anonymised:' || c.id::text, guest_username = NULL,
  guest_display_name = NULL, request = NULL, booking_id = NULL, anonymised_at = $1::timestamptz,
  version = c.version + 1, updated_at = now()`;

// [statement, how long the data is kept]; each statement takes $1 now, $2 limit, $3 that period.
const PURGE: Record<keyof ConciergeRetentionBatch, [string, string]> = {
  messages: [
    `
    WITH expired AS (
      SELECT m.id FROM pms.messages m JOIN pms.message_threads t ON t.id = m.thread_id
       WHERE ${INSTAGRAM_THREAD} AND m.body <> ''
         AND m.sent_at < ${CUTOFF}
       ORDER BY m.sent_at LIMIT $2 FOR UPDATE OF m SKIP LOCKED),
    purged AS (UPDATE pms.messages m SET body = '' FROM expired WHERE m.id = expired.id RETURNING 1)
    SELECT count(*)::int AS n FROM purged`,
    CONCIERGE_TEXT_RETENTION,
  ],
  previews: [
    `
    WITH expired AS (
      SELECT t.id FROM pms.message_threads t
       WHERE ${INSTAGRAM_THREAD} AND t.last_message_preview <> ''
         AND t.last_message_at < ${CUTOFF}
       ORDER BY t.last_message_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    purged AS (
      UPDATE pms.message_threads t SET last_message_preview = '', version = t.version + 1,
             updated_at = now()
        FROM expired WHERE t.id = expired.id RETURNING 1)
    SELECT count(*)::int AS n FROM purged`,
    CONCIERGE_TEXT_RETENTION,
  ],
  messageIds: [
    `
    WITH expired AS (
      SELECT connection_id, message_id FROM booking.concierge_message_ids
       WHERE seen_at < ${CUTOFF}
       ORDER BY seen_at LIMIT $2 FOR UPDATE SKIP LOCKED),
    purged AS (
      DELETE FROM booking.concierge_message_ids i USING expired
       WHERE i.connection_id = expired.connection_id AND i.message_id = expired.message_id
      RETURNING 1)
    SELECT count(*)::int AS n FROM purged`,
    CONCIERGE_TEXT_RETENTION,
  ],
  conversations: [
    `
    WITH expired AS (
      SELECT id FROM booking.concierge_conversations
       WHERE anonymised_at IS NULL
         AND COALESCE(last_guest_message_at, created_at) < ${CUTOFF}
       ORDER BY COALESCE(last_guest_message_at, created_at) LIMIT $2 FOR UPDATE SKIP LOCKED),
    purged AS (
      UPDATE booking.concierge_conversations c SET ${ANONYMOUS_CONVERSATION}
        FROM expired WHERE c.id = expired.id RETURNING 1)
    SELECT count(*)::int AS n FROM purged`,
    CONCIERGE_ANONYMISE_AFTER,
  ],
  threads: [
    `
    WITH expired AS (
      SELECT t.id FROM pms.message_threads t
       WHERE ${INSTAGRAM_THREAD} AND t.source_thread_id NOT LIKE 'anonymised:%'
         AND COALESCE(t.last_message_at, t.created_at) < ${CUTOFF}
       ORDER BY COALESCE(t.last_message_at, t.created_at) LIMIT $2 FOR UPDATE SKIP LOCKED),
    messages AS (
      UPDATE pms.messages m SET ${ANONYMOUS_MESSAGE_ID}
        FROM expired WHERE m.thread_id = expired.id AND m.source_message_id NOT LIKE 'anonymised:%'),
    purged AS (
      UPDATE pms.message_threads t SET ${ANONYMOUS_THREAD}
        FROM expired WHERE t.id = expired.id RETURNING 1)
    SELECT count(*)::int AS n FROM purged`,
    CONCIERGE_ANONYMISE_AFTER,
  ],
  // After the conversations, as its own statement: it also sees the offers of a conversation made
  // anonymous above, and of one a deletion request made anonymous.
  offers: [
    `
    WITH expired AS (
      SELECT o.id FROM booking.concierge_offers o
        JOIN booking.concierge_conversations c ON c.id = o.conversation_id
       WHERE c.anonymised_at IS NOT NULL OR o.created_at < ${CUTOFF}
       ORDER BY o.created_at LIMIT $2 FOR UPDATE OF o SKIP LOCKED),
    purged AS (
      DELETE FROM booking.concierge_offers o USING expired WHERE o.id = expired.id RETURNING 1)
    SELECT count(*)::int AS n FROM purged`,
    CONCIERGE_ANONYMISE_AFTER,
  ],
};

export function createPgConciergeRetentionStore(config: {
  connectionString: string;
  max?: number;
  pool?: pg.Pool;
}): ConciergeRetentionStore {
  const pool =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });
  return {
    async purgeExpiredBatch(now, limit) {
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw new Error("Concierge retention limit must be a positive integer");
      const batch = {} as ConciergeRetentionBatch;
      for (const kind of Object.keys(PURGE) as (keyof ConciergeRetentionBatch)[]) {
        const [text, period] = PURGE[kind];
        const { rows } = await pool.query<{ n: number }>(text, [now.toISOString(), limit, period]);
        batch[kind] = rows[0]?.n ?? 0;
      }
      return batch;
    },

    async close() {
      await pool.end();
    },
  };
}

export function startConciergeRetentionWorker(options: {
  store: ConciergeRetentionStore;
  enabled: boolean;
  intervalMs?: number;
  batchSize?: number;
  now?: () => Date;
  logger: {
    info(context: ConciergeRetentionBatch, message: string): void;
    error(context: { err: unknown }, message: string): void;
  };
}): { runNow(): Promise<void>; close(): Promise<void> } {
  const batchSize = options.batchSize ?? CONCIERGE_RETENTION_BATCH_SIZE;
  const now = options.now ?? (() => new Date());
  let activeRun: Promise<void> | undefined;
  let closing = false;
  const drain = async (at: Date) => {
    const total: ConciergeRetentionBatch = {
      messages: 0,
      previews: 0,
      messageIds: 0,
      conversations: 0,
      threads: 0,
      offers: 0,
    };
    for (;;) {
      const batch = await options.store.purgeExpiredBatch(at, batchSize);
      for (const kind of Object.keys(total) as (keyof ConciergeRetentionBatch)[])
        total[kind] += batch[kind];
      if (closing || Math.max(...Object.values(batch)) < batchSize) break;
    }
    if (Object.values(total).some((count) => count > 0))
      options.logger.info(total, "Removed expired Concierge message text and guest details");
  };
  const runNow = (): Promise<void> => {
    if (closing) return Promise.resolve();
    activeRun ??= drain(now())
      .catch((error: unknown) => {
        options.logger.error({ err: error }, "Concierge retention failed");
      })
      .finally(() => {
        activeRun = undefined;
      });
    return activeRun;
  };

  const timer = options.enabled
    ? setInterval(() => void runNow(), options.intervalMs ?? CONCIERGE_RETENTION_INTERVAL_MS)
    : undefined;
  timer?.unref();
  if (options.enabled) void runNow();

  return {
    runNow,
    async close() {
      closing = true;
      if (timer) clearInterval(timer);
      await activeRun;
      await options.store.close();
    },
  };
}
