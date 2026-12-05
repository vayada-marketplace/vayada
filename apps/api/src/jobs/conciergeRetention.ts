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
 * - A guest's deletion request (privacy page, section 10) does both at once for one thread, and
 *   empties the thread's Inbox assist results.
 * - Anonymous threads also lose the Instagram message ids, which carry the account ids.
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
};

export type ConciergeRetentionStore = {
  /** Up to `limit` rows of each kind whose time passed at `now`. */
  purgeExpiredBatch(now: Date, limit: number): Promise<ConciergeRetentionBatch>;
  /**
   * A guest's deletion request: the thread's message text and the message ids Concierge saw in it
   * go now, and the thread and its conversation are made anonymous. False: no such Instagram
   * thread, or it is anonymous already.
   */
  eraseThread(propertyId: string, threadId: string): Promise<boolean>;
  close(): Promise<void>;
};

// Every statement reaches the Inbox only through an Instagram thread.
const INSTAGRAM_THREAD = "t.source = 'meta' AND t.delivery_channel = 'instagram'";
// Never later than the database's own clock, so a wrong `now` can't remove anything early.
const CUTOFF = "LEAST($1::timestamptz, now()) - $3::text::interval";

const ANONYMOUS_THREAD = `
  source_thread_id = 'anonymised:' || t.id::text, guest_display_name = NULL, guest_email = NULL,
  last_message_preview = '', version = t.version + 1, updated_at = now()`;

const ANONYMOUS_MESSAGE_ID = "source_message_id = 'anonymised:' || m.id::text";

const ANONYMOUS_CONVERSATION = `
  guest_external_id = 'anonymised:' || c.id::text, guest_username = NULL,
  guest_display_name = NULL, request = NULL, anonymised_at = $1::timestamptz,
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
};

// A deletion request runs in one transaction that first locks the thread, so the Inbox can't add a
// message the erase doesn't see (concierge/inbox.ts locks the thread too). Instagram threads are
// named '<hotel account id>:<guest id>'; the conversation and the message ids are found through
// that name before the thread loses it.
const LOCK_THREAD = `
  SELECT 1 FROM pms.message_threads t
   WHERE t.property_id = $1 AND t.id = $2 AND ${INSTAGRAM_THREAD}
     AND t.source_thread_id NOT LIKE 'anonymised:%' FOR UPDATE`;

const ERASE = `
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
  -- Read before the update below renames them; every part of one statement sees the same rows.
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
  message_ids AS (
    DELETE FROM booking.concierge_message_ids i
     WHERE i.connection_id IN (SELECT id FROM connections)
       AND i.message_id IN (SELECT source_message_id FROM seen)),
  threads AS (
    UPDATE pms.message_threads t SET ${ANONYMOUS_THREAD} FROM thread WHERE t.id = thread.id)
  SELECT 1`;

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

    async eraseThread(propertyId, threadId) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const locked = await client.query(LOCK_THREAD, [propertyId, threadId]);
        if (locked.rowCount !== 1) {
          await client.query("ROLLBACK");
          return false;
        }
        await client.query(ERASE, [new Date().toISOString(), propertyId, threadId]);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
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
