import pg from "pg";

import { KNOWN_AI_APPS } from "./knownAiApps.js";

/**
 * VAY-2513: vayada's record of every AI app connected over MCP (migration 0557). Every MCP call
 * passes `check` after its token passed: connection first, and the account comes from the row.
 */
export const CONNECTION_MAX_LIFETIME = "90 days";
export const CONNECTION_IDLE_TIMEOUT = "30 days";
/** How long a Yes on the connect page waits for the AI app's first call. */
export const CONNECT_APPROVAL_LIFETIME = "10 minutes";
/** last_used_at is written at most this often per connection, not on every call. */
const LAST_USED_RESOLUTION = "5 minutes";

/** What a verified MCP token says (VAY-2512's McpTokenClaims). */
export type ConnectionToken = {
  workosUserId: string;
  workosOrgId: string | null;
  clientId: string;
  consentId: string;
};

export type ConnectionRefusal =
  /** No connection and no open Yes from the connect page: connect again through vayada. */
  | "not_connected"
  | "revoked"
  /** Older than 90 days, or unused for 30: connect again. */
  | "expired"
  /** The token names another account than the connection's. */
  | "account_mismatch"
  /** The person left the account, is suspended, or the account is closed. */
  | "no_access"
  /** The account owner switched AI connections off. */
  | "switched_off";

export type CheckedConnection = {
  id: string;
  organizationId: string;
  workosOrgId: string;
  userId: string;
  clientId: string;
};

export type ConnectionCheck =
  | { ok: true; connection: CheckedConnection }
  | { ok: false; reason: ConnectionRefusal };

export type AiConnectionItem = {
  id: string;
  userId: string;
  clientId: string;
  /** The app's name from the known-apps list ("Claude", "ChatGPT", ...). */
  appName: string;
  createdAt: string;
  lastUsedAt: string;
};

export type AiConnectionStore = {
  check(token: ConnectionToken): Promise<ConnectionCheck>;
  /** The person's Yes on the connect page, for the account they picked there. */
  approve(input: {
    organizationId: string;
    userId: string;
    workosUserId: string;
  }): Promise<{ id: string }>;
  /** Active connections of the account, or only this person's. */
  list(query: { organizationId: string; userId?: string }): Promise<AiConnectionItem[]>;
  /**
   * Revokes the given connections in the account: one by id, or all of a person's (`userId`), or
   * the whole account's (neither). Returns how many were revoked.
   */
  revoke(input: {
    organizationId: string;
    connectionId?: string;
    userId?: string;
    actorUserId: string;
    reason: "self" | "owner";
  }): Promise<number>;
  connectionsEnabled(organizationId: string): Promise<boolean>;
  setConnectionsEnabled(input: {
    organizationId: string;
    enabled: boolean;
    actorUserId: string;
  }): Promise<void>;
};

type Queryable = {
  query<T extends pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  end(): Promise<void>;
};

type ConnectionRow = {
  id: string;
  organization_id: string;
  workos_org_id: string | null;
  user_id: string;
  revoked: boolean;
  expired: boolean;
  member: boolean;
  enabled: boolean;
};

const FIND_CONNECTION = `
  SELECT c.id::text, c.organization_id::text, o.workos_org_id, c.user_id::text,
         c.status = 'revoked' AS revoked,
         (c.created_at <= now() - interval '${CONNECTION_MAX_LIFETIME}'
           OR c.last_used_at <= now() - interval '${CONNECTION_IDLE_TIMEOUT}') AS expired,
         (o.status = 'active' AND u.status = 'active' AND EXISTS (
           SELECT 1 FROM identity.organization_memberships m
            WHERE m.user_id = c.user_id AND m.organization_id = c.organization_id
              AND m.status = 'active')) AS member,
         COALESCE(s.connections_enabled, true) AS enabled
    FROM platform.ai_connections c
    JOIN identity.organizations o ON o.id = c.organization_id
    JOIN identity.users u ON u.id = c.user_id
    LEFT JOIN platform.ai_account_settings s ON s.organization_id = c.organization_id
   WHERE c.workos_user_id = $1 AND c.client_id = $2 AND c.consent_id = $3`;

/**
 * The first call of a new AI app grant: the person's oldest open Yes (for the token's account, if
 * the token names one) becomes this app's connection. Concurrent first calls of the same grant
 * create one row: the second waits for the first's lock and then finds its connection. An
 * approval is used once.
 */
const BIND_APPROVAL = `
  WITH approval AS (
    SELECT a.id, a.organization_id, a.user_id
      FROM platform.ai_connect_approvals a
      JOIN identity.organizations o ON o.id = a.organization_id
     WHERE a.workos_user_id = $1 AND a.consumed_at IS NULL AND a.expires_at > now()
       AND ($4::text IS NULL OR o.workos_org_id = $4::text)
     ORDER BY a.created_at, a.id
     LIMIT 1
     FOR UPDATE OF a
  ), created AS (
    INSERT INTO platform.ai_connections
      (organization_id, user_id, workos_user_id, client_id, consent_id)
    SELECT organization_id, user_id, $1, $2, $3 FROM approval
    ON CONFLICT (workos_user_id, client_id, consent_id) DO NOTHING
    RETURNING id
  )
  UPDATE platform.ai_connect_approvals
     SET consumed_at = now(), connection_id = (SELECT id FROM created)
   WHERE id = (SELECT id FROM approval) AND EXISTS (SELECT 1 FROM created)`;

function refusalOf(row: ConnectionRow, token: ConnectionToken): ConnectionRefusal | null {
  if (row.revoked) return "revoked";
  if (!row.workos_org_id || (token.workosOrgId && token.workosOrgId !== row.workos_org_id))
    return "account_mismatch";
  if (!row.member) return "no_access";
  if (!row.enabled) return "switched_off";
  if (row.expired) return "expired";
  return null;
}

export function createPgAiConnectionStore(config: {
  connectionString: string;
  max?: number;
  pool?: Queryable;
}): AiConnectionStore & { close(): Promise<void> } {
  if (!config.pool && !config.connectionString.trim())
    throw new Error("AI connection store connectionString must not be empty");
  const db: Queryable =
    config.pool ?? new pg.Pool({ connectionString: config.connectionString, max: config.max });
  const find = async (token: ConnectionToken) =>
    (
      await db.query<ConnectionRow>(FIND_CONNECTION, [
        token.workosUserId,
        token.clientId,
        token.consentId,
      ])
    ).rows[0];

  return {
    async check(token) {
      let row = await find(token);
      if (!row) {
        await db.query(BIND_APPROVAL, [
          token.workosUserId,
          token.clientId,
          token.consentId,
          token.workosOrgId,
        ]);
        row = await find(token);
        if (!row) return { ok: false, reason: "not_connected" };
      }
      const refusal = refusalOf(row, token);
      if (refusal) return { ok: false, reason: refusal };
      await db.query(
        `UPDATE platform.ai_connections SET last_used_at = now()
          WHERE id = $1::uuid AND status = 'active'
            AND last_used_at < now() - interval '${LAST_USED_RESOLUTION}'`,
        [row.id],
      );
      return {
        ok: true,
        connection: {
          id: row.id,
          organizationId: row.organization_id,
          workosOrgId: row.workos_org_id!,
          userId: row.user_id,
          clientId: token.clientId,
        },
      };
    },

    async approve(input) {
      const result = await db.query<{ id: string }>(
        `INSERT INTO platform.ai_connect_approvals
           (organization_id, user_id, workos_user_id, expires_at)
         VALUES ($1::uuid, $2::uuid, $3, now() + interval '${CONNECT_APPROVAL_LIFETIME}')
         RETURNING id::text`,
        [input.organizationId, input.userId, input.workosUserId],
      );
      return { id: result.rows[0]!.id };
    },

    async list(query) {
      const result = await db.query<Omit<AiConnectionItem, "appName">>(
        `SELECT id::text, user_id::text AS "userId", client_id AS "clientId",
                to_json(created_at) #>> '{}' AS "createdAt",
                to_json(last_used_at) #>> '{}' AS "lastUsedAt"
           FROM platform.ai_connections
          WHERE organization_id = $1::uuid AND status = 'active'
            AND ($2::uuid IS NULL OR user_id = $2::uuid)
          ORDER BY created_at DESC, id DESC
          LIMIT 500`,
        [query.organizationId, query.userId ?? null],
      );
      return result.rows.map((row) => ({
        ...row,
        appName: KNOWN_AI_APPS[row.clientId] ?? "Unknown app",
      }));
    },

    async revoke(input) {
      const result = await db.query(
        `UPDATE platform.ai_connections
            SET status = 'revoked', revoked_at = now(), revoked_by_user_id = $4::uuid,
                revoked_reason = $5
          WHERE organization_id = $1::uuid AND status = 'active'
            AND ($2::uuid IS NULL OR id = $2::uuid)
            AND ($3::uuid IS NULL OR user_id = $3::uuid)`,
        [
          input.organizationId,
          input.connectionId ?? null,
          input.userId ?? null,
          input.actorUserId,
          input.reason,
        ],
      );
      return result.rowCount ?? 0;
    },

    async connectionsEnabled(organizationId) {
      const result = await db.query<{ enabled: boolean }>(
        `SELECT connections_enabled AS enabled FROM platform.ai_account_settings
          WHERE organization_id = $1::uuid`,
        [organizationId],
      );
      return result.rows[0]?.enabled ?? true;
    },

    async setConnectionsEnabled(input) {
      await db.query(
        `INSERT INTO platform.ai_account_settings
           (organization_id, connections_enabled, updated_by_user_id, updated_at)
         VALUES ($1::uuid, $2, $3::uuid, now())
         ON CONFLICT (organization_id) DO UPDATE
            SET connections_enabled = EXCLUDED.connections_enabled,
                updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
        [input.organizationId, input.enabled, input.actorUserId],
      );
    },

    close: () => db.end(),
  };
}
