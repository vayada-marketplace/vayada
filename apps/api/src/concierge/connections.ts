import { randomUUID } from "node:crypto";

import type pg from "pg";

import type { ConciergeTokenCodec, SealedToken } from "./tokenCodec.js";

/**
 * Connecting and disconnecting a hotel's Instagram account (VAY-2539, table from 0565). The Page
 * token is sealed for the connection's id and new token revision before it is stored; ending a
 * connection removes the token.
 */

export type ConnectionSummary = {
  status: "active" | "disconnected" | "revoked";
  statusReason: string | null;
  username: string | null;
  displayName: string | null;
  connectedAt: Date;
  endedAt: Date | null;
  /** When Meta's data access ends, as Meta last said (VAY-2552): the page asks to reconnect before. */
  dataAccessExpiresAt: Date | null;
  /** The hotel's time zone, so the page's dates match the emails and the bell (null: none set). */
  timeZone: string | null;
  /** An email told the hotel this connection ended (the "lost" email, VAY-2552). */
  lostEmailSent: boolean;
  /**
   * A reconnect that didn't finish (Meta didn't subscribe the Page) while Concierge was live, or
   * after Meta ended it while live: paused and not connected until a reconnect turns it back on.
   */
  reconnectFailed: boolean;
};

export type ConnectInput = {
  propertyId: string;
  account: { id: string; username: string | null; name: string | null };
  pageId: string;
  /** Meta's app-scoped id of the person who logged in. */
  externalUserId: string;
  actorUserId: string | null;
  pageToken: string;
};

export type ConnectOutcome =
  | { status: "connected"; connection: { id: string; tokenRevision: number } }
  | { status: "connected_elsewhere" }
  | { status: "busy" };

export type ActivePageConnection = {
  id: string;
  propertyId: string;
  pageId: string | null;
  tokenRevision: number;
  token: SealedToken;
};

/** A connection claimed for its daily token check (VAY-2552). */
export type TokenCheck = Omit<ActivePageConnection, "pageId">;
type Held = Pick<ActivePageConnection, "id" | "tokenRevision">;

/**
 * Which lost connection's email went out (VAY-2552), in the hotel's settings as `lostEmail`: the
 * connection (`k`) and its end, exactly. A later end doesn't match it.
 */
export const LOST_EMAIL_MARK =
  "jsonb_build_object('connectionId', k.id, 'endedAt', extract(epoch FROM k.ended_at))";

const LOCK_ROWS = `
  SELECT id, property_id AS "propertyId", external_account_id AS "accountId", status,
         token_revision AS "tokenRevision"
    FROM booking.concierge_connections
   WHERE channel = 'instagram' AND (external_account_id = $2 OR (property_id = $1 AND status = 'active'))
     FOR UPDATE`;

// An ended connection also turns the hotel's switch off (VAY-2551), so connecting again doesn't
// start answering before the hotel turns it on.
const PAUSE_ENDED = `
  paused AS (
    UPDATE booking.concierge_settings s SET live = false, updated_at = now()
      FROM ended WHERE s.property_id = ended.property_id AND s.live)
  SELECT count(*)::int AS ended FROM ended`;

// VAY-2552 pick 1 (A): Meta, not the hotel, ended a live connection. The pause notes the account,
// and reconnecting that account turns Concierge back on (RESUME, once Meta sends its messages).
const PAUSE_LOST = `
  paused AS (
    UPDATE booking.concierge_settings s
       SET live = false, updated_at = now(),
           settings = s.settings || jsonb_build_object('resumeAccountId', ended.account_id)
      FROM ended WHERE s.property_id = ended.property_id AND s.live)
  SELECT count(*)::int AS ended FROM ended`;

// Any connect ends the note; only the noted account turns the switch back on. Only for the
// connection as it was connected: ended or reconnected since, nothing changes.
const RESUME = `
  UPDATE booking.concierge_settings s
     SET live = s.live OR s.settings ->> 'resumeAccountId' = k.external_account_id,
         live_since = CASE WHEN NOT s.live AND s.settings ->> 'resumeAccountId' = k.external_account_id
           THEN now() ELSE s.live_since END,
         settings = s.settings - 'resumeAccountId', updated_at = now()
    FROM booking.concierge_connections k
   WHERE k.id = $1 AND k.token_revision = $2 AND k.status = 'active'
     AND s.property_id = k.property_id AND s.settings ? 'resumeAccountId'
  RETURNING s.live`;

const END = `
  WITH ended AS (
    UPDATE booking.concierge_connections
       SET status = $3, status_reason = $4, token_ciphertext = NULL, token_key_arn = NULL,
           ended_at = now(), updated_at = now()
     WHERE id = $1 AND token_revision = $2 AND status = 'active'
    RETURNING property_id),
  ${PAUSE_ENDED}`;

// Meta says the token no longer works (VAY-2552): the connection ends and Concierge pauses. Past
// the end of Meta's data access, that is the likely reason.
const LOSE = `
  WITH ended AS (
    UPDATE booking.concierge_connections
       SET status = 'revoked',
           status_reason = CASE WHEN data_access_expires_at <= $3::timestamptz
             THEN 'data_access_expired' ELSE 'token_invalid' END,
           token_ciphertext = NULL, token_key_arn = NULL, ended_at = now(), updated_at = now()
     WHERE id = $1 AND token_revision = $2 AND status = 'active'
    RETURNING property_id, external_account_id AS account_id),
  ${PAUSE_LOST}`;

// A connect whose Page subscribe failed (VAY-2552). When the hotel was live, or holds the note to
// turn this account back on (Meta ended it while live), it was a reconnect that didn't finish: the
// hotel is shown "not connected", and the note stays or is written, so a successful retry turns
// Concierge back on (pick 1A). Otherwise (a first connect, after the hotel's own disconnect, or
// another account) it just isn't connected.
const ABANDON = `
  WITH ended AS (
    UPDATE booking.concierge_connections k
       SET status = 'disconnected',
           status_reason = CASE WHEN EXISTS (
             SELECT 1 FROM booking.concierge_settings s
              WHERE s.property_id = k.property_id
                AND (s.live OR s.settings ->> 'resumeAccountId' = k.external_account_id))
             THEN 'reconnect_failed' ELSE 'subscribe_failed' END,
           token_ciphertext = NULL, token_key_arn = NULL, ended_at = now(), updated_at = now()
     WHERE id = $1 AND token_revision = $2 AND status = 'active'
    RETURNING property_id, external_account_id AS account_id),
  ${PAUSE_LOST}`;

// A day after the last check, as of the caller's clock; two tasks never claim the same row.
const CLAIM_TOKEN_CHECKS = `
  WITH due AS (
    SELECT id FROM booking.concierge_connections
     WHERE channel = 'instagram' AND status = 'active' AND property_id = ANY($3::uuid[])
       AND (token_checked_at IS NULL OR token_checked_at <= $2::timestamptz - interval '1 day')
     ORDER BY token_checked_at NULLS FIRST, id
     LIMIT $1
       FOR UPDATE SKIP LOCKED)
  UPDATE booking.concierge_connections connection SET token_checked_at = $2::timestamptz
    FROM due WHERE connection.id = due.id
  RETURNING connection.id, connection.property_id AS "propertyId",
            connection.token_revision AS "tokenRevision",
            connection.token_ciphertext AS "ciphertext", connection.token_key_arn AS "keyArn"`;

// The reminder to reconnect belongs to an end date: a later one (Meta renewed it) is due again.
// An answer without a date keeps the known one.
const RECORD_TOKEN_CHECK = `
  UPDATE booking.concierge_connections
     SET data_access_expires_at = COALESCE($3::timestamptz, data_access_expires_at),
         reconnect_emailed_at = CASE WHEN $3::timestamptz > data_access_expires_at
           THEN NULL ELSE reconnect_emailed_at END
   WHERE id = $1 AND token_revision = $2 AND status = 'active'`;

// The update applies only to the row this connect locked and sealed the token for: a row made by
// a parallel connect in the meantime has another id, and then nothing is stored.
const UPSERT = `
  INSERT INTO booking.concierge_connections
    (id, property_id, channel, external_account_id, external_page_id, external_user_id, username,
     display_name, status, token_ciphertext, token_key_arn, token_revision, connected_by_user_id)
  VALUES ($1, $2, 'instagram', $3, $4, $5, $6, $7, 'active', $8, $9, $10, $11)
  ON CONFLICT (property_id, channel, external_account_id) DO UPDATE
     SET external_page_id = EXCLUDED.external_page_id,
         external_user_id = EXCLUDED.external_user_id,
         username = EXCLUDED.username, display_name = EXCLUDED.display_name,
         status = 'active', status_reason = NULL,
         token_ciphertext = EXCLUDED.token_ciphertext, token_key_arn = EXCLUDED.token_key_arn,
         token_revision = EXCLUDED.token_revision,
         connected_by_user_id = EXCLUDED.connected_by_user_id,
         connected_at = now(), ended_at = NULL, updated_at = now(),
         -- A new login: Meta's dates and the alerts about the old one start again (VAY-2552).
         token_checked_at = NULL, data_access_expires_at = NULL, lost_emailed_at = NULL,
         reconnect_emailed_at = NULL
   WHERE booking.concierge_connections.id = EXCLUDED.id
     AND booking.concierge_connections.token_revision = EXCLUDED.token_revision - 1
  RETURNING id`;

export type ConciergeConnections = ReturnType<typeof createPgConciergeConnections>;

export function createPgConciergeConnections(
  pool: pg.Pool,
  codec: Pick<ConciergeTokenCodec, "seal">,
) {
  return {
    /** The hotel's active connection, or else its most recent one. */
    async summary(propertyId: string): Promise<ConnectionSummary | null> {
      const { rows } = await pool.query<ConnectionSummary>(
        `SELECT k.status, k.status_reason AS "statusReason", k.username,
                k.display_name AS "displayName", k.connected_at AS "connectedAt",
                k.ended_at AS "endedAt", k.data_access_expires_at AS "dataAccessExpiresAt",
                (SELECT l.timezone FROM hotel_catalog.property_locations l
                  WHERE l.property_id = $1 LIMIT 1) AS "timeZone",
                COALESCE(s.settings -> 'lostEmail' = ${LOST_EMAIL_MARK}, false) AS "lostEmailSent",
                (k.status = 'disconnected' AND k.status_reason = 'reconnect_failed')
                  AS "reconnectFailed"
           FROM booking.concierge_connections k
           LEFT JOIN booking.concierge_settings s ON s.property_id = k.property_id
          WHERE k.property_id = $1 AND k.channel = 'instagram'
          ORDER BY (k.status = 'active') DESC, k.updated_at DESC
          LIMIT 1`,
        [propertyId],
      );
      return rows[0] ?? null;
    },

    /** "Email me when a chat is handed over" (VAY-2552): on unless the hotel turned it off. */
    async handoverEmail(propertyId: string): Promise<boolean> {
      const { rows } = await pool.query<{ on: boolean }>(
        `SELECT settings -> 'handoverEmail' IS DISTINCT FROM 'false'::jsonb AS "on"
           FROM booking.concierge_settings WHERE property_id = $1`,
        [propertyId],
      );
      return rows[0]?.on ?? true;
    },

    async setHandoverEmail(propertyId: string, on: boolean, actorUserId: string | null) {
      await pool.query(
        `INSERT INTO booking.concierge_settings AS s (property_id, settings, updated_by_user_id)
         VALUES ($1, jsonb_build_object('handoverEmail', $2::boolean), $3)
         ON CONFLICT (property_id) DO UPDATE
            SET settings = s.settings || EXCLUDED.settings,
                updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
        [propertyId, on, actorUserId],
      );
    },

    /** The hotel's switch (VAY-2551). No settings row: off. */
    async isLive(propertyId: string): Promise<boolean> {
      const { rows } = await pool.query<{ live: boolean }>(
        "SELECT live FROM booking.concierge_settings WHERE property_id = $1",
        [propertyId],
      );
      return rows[0]?.live === true;
    },

    /**
     * Turns the hotel's switch on or off. On only with an active connection: false, and nothing
     * changed, without one. The first time it goes on is when the hotel went live. VAY-2550: each
     * time it goes on is `live_since`, so a pause ends the reminders of older offers.
     */
    async setLive(propertyId: string, live: boolean, actorUserId: string | null) {
      const { rowCount } = await pool.query(
        `INSERT INTO booking.concierge_settings AS s
           (property_id, live, went_live_at, live_since, updated_by_user_id)
         SELECT $1, $2::boolean, CASE WHEN $2::boolean THEN now() END,
                CASE WHEN $2::boolean THEN now() END, $3
          WHERE NOT $2::boolean
             OR EXISTS (SELECT 1 FROM booking.concierge_connections c
                         WHERE c.property_id = $1 AND c.channel = 'instagram' AND c.status = 'active')
         ON CONFLICT (property_id) DO UPDATE
            SET live = EXCLUDED.live,
                went_live_at = COALESCE(s.went_live_at, EXCLUDED.went_live_at),
                live_since = CASE WHEN EXCLUDED.live AND NOT s.live THEN now()
                  ELSE s.live_since END,
                -- The hotel's own choice wins over turning back on after a reconnect.
                settings = s.settings - 'resumeAccountId',
                updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
        [propertyId, live, actorUserId],
      );
      return rowCount === 1;
    },

    async connect(input: ConnectInput): Promise<ConnectOutcome> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query<{
          id: string;
          propertyId: string;
          accountId: string;
          status: string;
          tokenRevision: number;
        }>(LOCK_ROWS, [input.propertyId, input.account.id]);
        if (
          rows.some(
            (row) =>
              row.accountId === input.account.id &&
              row.status === "active" &&
              row.propertyId !== input.propertyId,
          )
        ) {
          await client.query("ROLLBACK");
          return { status: "connected_elsewhere" };
        }
        // Connecting another account replaces the hotel's current one.
        for (const row of rows)
          if (row.propertyId === input.propertyId && row.accountId !== input.account.id)
            await client.query(END, [row.id, row.tokenRevision, "disconnected", "replaced"]);

        const existing = rows.find(
          (row) => row.propertyId === input.propertyId && row.accountId === input.account.id,
        );
        const id = existing?.id ?? randomUUID();
        const revision = existing ? existing.tokenRevision + 1 : 1;
        const sealed = await codec.seal(
          { propertyId: input.propertyId, connectionId: id, revision },
          input.pageToken,
        );
        const stored = await client.query(UPSERT, [
          id,
          input.propertyId,
          input.account.id,
          input.pageId,
          input.externalUserId,
          input.account.username?.slice(0, 64) || null,
          input.account.name?.slice(0, 200) || null,
          sealed.ciphertext,
          sealed.keyArn,
          revision,
          input.actorUserId,
        ]);
        if (stored.rowCount !== 1) {
          await client.query("ROLLBACK");
          return { status: "busy" };
        }
        await client.query("COMMIT");
        return { status: "connected", connection: { id, tokenRevision: revision } };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        // Another hotel connected the same account at the same moment.
        if (
          (error as { constraint?: string }).constraint ===
          "uq_booking_concierge_connections_account_active"
        )
          return { status: "connected_elsewhere" };
        if (
          (error as { constraint?: string }).constraint ===
          "uq_booking_concierge_connections_property_active"
        )
          return { status: "busy" };
        throw error;
      } finally {
        client.release();
      }
    },

    /**
     * VAY-2552 pick 1 (A): after a connect has subscribed to the Page, turns Concierge back on when
     * Meta had ended this account's connection while it was live. True when it did.
     */
    async resumeAfterReconnect(connection: Held): Promise<boolean> {
      const { rows } = await pool.query<{ live: boolean }>(RESUME, [
        connection.id,
        connection.tokenRevision,
      ]);
      return rows[0]?.live === true;
    },

    /** Of these Instagram accounts, the ones another hotel has connected. */
    async connectedElsewhere(propertyId: string, accountIds: readonly string[]) {
      const { rows } = await pool.query<{ id: string }>(
        `SELECT external_account_id AS id
           FROM booking.concierge_connections
          WHERE channel = 'instagram' AND status = 'active' AND property_id <> $1
            AND external_account_id = ANY($2::text[])`,
        [propertyId, accountIds],
      );
      return new Set(rows.map((row) => row.id));
    },

    async activeForProperty(propertyId: string): Promise<ActivePageConnection | null> {
      const { rows } = await pool.query<
        Omit<ActivePageConnection, "token"> & { ciphertext: Buffer; keyArn: string }
      >(
        `SELECT id, property_id AS "propertyId", external_page_id AS "pageId",
                token_revision AS "tokenRevision", token_ciphertext AS "ciphertext",
                token_key_arn AS "keyArn"
           FROM booking.concierge_connections
          WHERE property_id = $1 AND channel = 'instagram' AND status = 'active'`,
        [propertyId],
      );
      const row = rows[0];
      if (!row) return null;
      const { ciphertext, keyArn, ...connection } = row;
      return { ...connection, token: { ciphertext, keyArn } };
    },

    /** Ends a connect whose Page subscribe failed (see ABANDON). */
    async abandon(connection: Pick<ActivePageConnection, "id" | "tokenRevision">) {
      await pool.query(ABANDON, [connection.id, connection.tokenRevision]);
    },

    /** False when the connection changed or ended since it was read. */
    async end(
      connection: Pick<ActivePageConnection, "id" | "tokenRevision">,
      status: "disconnected" | "revoked",
      reason: string,
    ): Promise<boolean> {
      const { rows } = await pool.query<{ ended: number }>(END, [
        connection.id,
        connection.tokenRevision,
        status,
        reason,
      ]);
      return rows[0]?.ended === 1;
    },

    /**
     * VAY-2552: Meta refused the token (daily check, or error 190 on a send). False when the
     * connection changed or ended since it was read.
     */
    async lose(connection: Held, now: Date): Promise<boolean> {
      const { rows } = await pool.query<{ ended: number }>(LOSE, [
        connection.id,
        connection.tokenRevision,
        now,
      ]);
      return rows[0]?.ended === 1;
    },

    /** Up to `limit` of these hotels' connections due for their daily token check, claimed now. */
    async claimTokenChecks(
      limit: number,
      now: Date,
      propertyIds: readonly string[],
    ): Promise<TokenCheck[]> {
      const { rows } = await pool.query<
        Omit<TokenCheck, "token"> & { ciphertext: Buffer; keyArn: string }
      >(CLAIM_TOKEN_CHECKS, [limit, now, propertyIds]);
      return rows.map(({ ciphertext, keyArn, ...connection }) => ({
        ...connection,
        token: { ciphertext, keyArn },
      }));
    },

    /** The token works; Meta's end of data access as it said now (null: not given). */
    async recordTokenCheck(connection: Held, dataAccessExpiresAt: Date | null): Promise<void> {
      await pool.query(RECORD_TOKEN_CHECK, [
        connection.id,
        connection.tokenRevision,
        dataAccessExpiresAt,
      ]);
    },

    /** The check couldn't ask Meta (Meta or KMS failed): it's due again in an hour. */
    async retryTokenCheck(connection: Held, now: Date): Promise<void> {
      await pool.query(
        `UPDATE booking.concierge_connections
            SET token_checked_at = $3::timestamptz - interval '23 hours'
          WHERE id = $1 AND token_revision = $2 AND status = 'active'`,
        [connection.id, connection.tokenRevision, now],
      );
    },

    /** Meta says this person removed the app: end every connection they made. */
    async revokeForUser(externalUserId: string): Promise<number> {
      const { rows } = await pool.query<{ ended: number }>(
        `WITH ended AS (
           UPDATE booking.concierge_connections
              SET status = 'revoked', status_reason = 'app_removed', token_ciphertext = NULL,
                  token_key_arn = NULL, ended_at = now(), updated_at = now()
            WHERE channel = 'instagram' AND external_user_id = $1 AND status = 'active'
           RETURNING property_id, external_account_id AS account_id),
         ${PAUSE_LOST}`,
        [externalUserId],
      );
      return rows[0]?.ended ?? 0;
    },
  };
}
