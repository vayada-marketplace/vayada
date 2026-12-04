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

const END = `
  WITH ended AS (
    UPDATE booking.concierge_connections
       SET status = $3, status_reason = $4, token_ciphertext = NULL, token_key_arn = NULL,
           ended_at = now(), updated_at = now()
     WHERE id = $1 AND token_revision = $2 AND status = 'active'
    RETURNING property_id),
  ${PAUSE_ENDED}`;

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
         connected_at = now(), ended_at = NULL, updated_at = now()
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
        `SELECT status, status_reason AS "statusReason", username, display_name AS "displayName",
                connected_at AS "connectedAt", ended_at AS "endedAt"
           FROM booking.concierge_connections
          WHERE property_id = $1 AND channel = 'instagram'
          ORDER BY (status = 'active') DESC, updated_at DESC
          LIMIT 1`,
        [propertyId],
      );
      return rows[0] ?? null;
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
     * changed, without one. The first time it goes on is when the hotel went live.
     */
    async setLive(propertyId: string, live: boolean, actorUserId: string | null) {
      const { rowCount } = await pool.query(
        `INSERT INTO booking.concierge_settings AS s
           (property_id, live, went_live_at, updated_by_user_id)
         SELECT $1, $2::boolean, CASE WHEN $2::boolean THEN now() END, $3
          WHERE NOT $2::boolean
             OR EXISTS (SELECT 1 FROM booking.concierge_connections c
                         WHERE c.property_id = $1 AND c.channel = 'instagram' AND c.status = 'active')
         ON CONFLICT (property_id) DO UPDATE
            SET live = EXCLUDED.live,
                went_live_at = COALESCE(s.went_live_at, EXCLUDED.went_live_at),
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

    /** Meta says this person removed the app: end every connection they made. */
    async revokeForUser(externalUserId: string): Promise<number> {
      const { rows } = await pool.query<{ ended: number }>(
        `WITH ended AS (
           UPDATE booking.concierge_connections
              SET status = 'revoked', status_reason = 'app_removed', token_ciphertext = NULL,
                  token_key_arn = NULL, ended_at = now(), updated_at = now()
            WHERE channel = 'instagram' AND external_user_id = $1 AND status = 'active'
           RETURNING property_id),
         ${PAUSE_ENDED}`,
        [externalUserId],
      );
      return rows[0]?.ended ?? 0;
    },
  };
}
