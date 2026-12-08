import pg from "pg";

import { GUEST_DATA_KINDS, isGuestDataKind, type GuestDataKind } from "../guestData/guestData.js";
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
  /**
   * The token's `sub`: our user id, the external id the connect page handed WorkOS. A WorkOS user
   * without an external id keeps the WorkOS user id there; it is looked up as the person's WorkOS
   * identity.
   */
  subject: string;
  /** Standalone Connect documents no account claim; when one comes, it must match. */
  workosOrgId: string | null;
  clientId: string;
  consentId: string;
  /**
   * When the token was issued (`iat`, seconds). A removed connection comes back only for a token
   * issued after the Remove (VAY-2633); without one, never.
   */
  issuedAt?: number | null;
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
  /** VAY-2529: the guest data kinds the owner turned on for AI apps, read on every call. */
  guestData?: readonly GuestDataKind[];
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
  /** Who connected it, for "Connected AI apps" (VAY-2514). */
  personName: string | null;
  personEmail: string;
  /** The person's role in the account: a custom role's name, or null and the built-in key. */
  roleName: string | null;
  roleKey: string;
};

/** One guest data kind that is on: who turned it on and when (VAY-2529). */
export type GuestDataSwitch = { at: string; byUserId: string | null; byName: string | null };

/** The account's AI settings, as "Connected AI apps" shows them (VAY-2514). */
export type AiAccountSettings = {
  accountName: string;
  connectionsEnabled: boolean;
  /** The owner's last switch, if any. */
  updatedAt: string | null;
  updatedByUserId: string | null;
  updatedByName: string | null;
  /** VAY-2529: what AI apps may also see; null for a kind that is off. */
  guestData: Record<GuestDataKind, GuestDataSwitch | null>;
};

/** Which connections a revoke ends, always inside one account. */
export type RevokeTarget =
  | { connectionId: string; userId?: string }
  | { userId: string }
  | { wholeAccount: true };

export type ConnectPreview = {
  accountName: string;
  /** The custom role's name, or null for a built-in role (the page names it from roleKey). */
  roleName: string | null;
  roleKey: string;
  /** Active member with PMS access in an active hotel account. */
  mayConnect: boolean;
};

/** Who may say Yes on the connect page: the same rule the per-call check applies later. */
const MAY_CONNECT = (org: string, user: string) => `
  EXISTS (
    SELECT 1 FROM identity.organizations o
      JOIN identity.users u ON u.id = ${user}
      JOIN identity.organization_memberships m
        ON m.organization_id = o.id AND m.user_id = u.id
     WHERE o.id = ${org} AND o.kind = 'hotel_group' AND o.status = 'active'
       AND u.status = 'active' AND m.status = 'active' AND m.pms_access_enabled)`;

/** One person's grant for one AI app at WorkOS. */
export type GrantPair = { workosUserId: string; clientId: string };

export type AiConnectionStore = {
  check(token: ConnectionToken): Promise<ConnectionCheck>;
  /**
   * Whether this connection may still make changes for this person in this account (VAY-2528):
   * live, the person still a member with PMS access, and the owner's AI-apps switch on. The Yes
   * to a change an AI app asked for counts only then.
   */
  active(connection: { id: string; organizationId: string; userId: string }): Promise<boolean>;
  /**
   * The person's Yes on the connect page, for the account they picked there. Recorded only for
   * an active member with PMS access in an active hotel account, whose WorkOS user it is; null
   * otherwise. A new Yes closes the person's open Yeses for other accounts, since the AI app's
   * token names no account; Yeses for the same account stay open, so AI apps connected back to back
   * each get one (VAY-2632).
   */
  approve(input: {
    organizationId: string;
    userId: string;
    workosUserId: string;
  }): Promise<{ id: string } | null>;
  /** Closes an unused Yes (WorkOS did not complete the AI app's sign-in). */
  withdrawApproval(input: { id: string; userId: string }): Promise<void>;
  /** What the connect page shows: the account, the person's role there, and whether they may. */
  preview(input: { organizationId: string; userId: string }): Promise<ConnectPreview | null>;
  /** Live connections of the account, or only this person's. */
  list(query: { organizationId: string; userId?: string }): Promise<AiConnectionItem[]>;
  /**
   * Revokes connections in the account: one by id (and person, unless the owner revokes), all of
   * a person's, or the whole account's. Revoking a person's or the account's also closes their
   * open Yeses. The changes they asked for that still wait for an answer close (VAY-2528).
   * Returns how many connections were revoked.
   */
  revoke(input: {
    organizationId: string;
    target: RevokeTarget;
    actorUserId: string;
    reason: "self" | "owner";
  }): Promise<number>;
  /**
   * VAY-2633: the WorkOS grants a Remove just ended for good, as (WorkOS user, AI app) pairs: those
   * whose person has no live connection of that app left in any account, as the upkeep's rule says
   * (WorkOS revokes per person and app). The Remove clears them at once instead of a minute later.
   */
  grantsToClear?(input: {
    organizationId: string;
    connectionId?: string;
    userId?: string;
  }): Promise<GrantPair[]>;
  /** Asked again right before the call: still no live connection of that app for the person. */
  grantStillFree?(pair: GrantPair): Promise<boolean>;
  /** The grant is gone at WorkOS: the upkeep won't clear it again. */
  markGrantCleared?(pair: GrantPair): Promise<void>;
  connectionsEnabled(organizationId: string): Promise<boolean>;
  accountSettings(organizationId: string): Promise<AiAccountSettings | null>;
  /**
   * Switching off also closes the account's open Yeses, and the changes its AI apps asked for
   * that still wait for an answer (VAY-2528).
   */
  setConnectionsEnabled(input: {
    organizationId: string;
    enabled: boolean;
    actorUserId: string;
  }): Promise<void>;
  /**
   * VAY-2529: turns one guest data kind on or off for the account's AI apps. Turning on keeps
   * who first turned it on; "locked" while the kind it never goes with is on (guest-written
   * text and contact details).
   */
  setGuestData(input: {
    organizationId: string;
    kind: GuestDataKind;
    on: boolean;
    actorUserId: string;
  }): Promise<"saved" | "locked">;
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
  guest_data: string[] | null;
};

/** The guest data kinds that are on, from the settings row `s` (VAY-2529). */
const GUEST_DATA_ON = `ARRAY_REMOVE(ARRAY[${GUEST_DATA_KINDS.map(
  (kind) => `CASE WHEN s.${kind}_on_at IS NOT NULL THEN '${kind}' END`,
).join(", ")}], NULL)::text[]`;

/** The kind a guest data kind never goes with (EXCLUSIVE_GUEST_DATA), as a column prefix. */
const NEVER_WITH: Partial<Record<GuestDataKind, GuestDataKind>> = {
  guest_text: "contact_details",
  contact_details: "guest_text",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A connection that no call may use: revoked, too old, or idle too long. */
export const DEAD = (c: string) => `(${c}.status = 'revoked'
  OR ${c}.created_at <= now() - interval '${CONNECTION_MAX_LIFETIME}'
  OR ${c}.last_used_at <= now() - interval '${CONNECTION_IDLE_TIMEOUT}')`;

const CONNECTION_ROW = `
  SELECT c.id::text, c.organization_id::text, o.workos_org_id, c.user_id::text,
         c.status = 'revoked' AS revoked, ${DEAD("c")} AS expired,
         (o.kind = 'hotel_group' AND o.status = 'active' AND u.status = 'active'
          -- An active member who can still open the PMS (losing PMS access ends AI access too).
          AND EXISTS (
            SELECT 1 FROM identity.organization_memberships m
             WHERE m.user_id = c.user_id AND m.organization_id = c.organization_id
               AND m.status = 'active' AND m.pms_access_enabled)
          -- The row's person is the token's WorkOS user, not only someone the page named.
          AND EXISTS (
            SELECT 1 FROM identity.external_identities e
             WHERE e.user_id = c.user_id AND e.provider = 'workos'
               AND e.provider_user_id = c.workos_user_id)) AS member,
         COALESCE(s.connections_enabled, true) AS enabled,
         ${GUEST_DATA_ON} AS guest_data
    FROM platform.ai_connections c
    JOIN identity.organizations o ON o.id = c.organization_id
    JOIN identity.users u ON u.id = c.user_id
    LEFT JOIN platform.ai_account_settings s ON s.organization_id = c.organization_id`;

const FIND_CONNECTION = `${CONNECTION_ROW}
   WHERE c.user_id = $1::uuid AND c.client_id = $2 AND c.consent_id = $3`;

/** One connection by id, only as this person's in this account (VAY-2528). */
const FIND_CONNECTION_BY_ID = `${CONNECTION_ROW}
   WHERE c.id = $1::uuid AND c.organization_id = $2::uuid AND c.user_id = $3::uuid`;

/**
 * A new grant's first call, or a dead connection's grant coming back: the person's oldest open Yes
 * becomes this app's connection, for the account the Yes was given for (the token names none; if
 * a token ever names one, it must be the Yes's). The Yes also brings the WorkOS user id the
 * connect page's session had, which the member check pairs with the person. A live connection is
 * never replaced. Concurrent calls of one grant make one connection: the second waits for the
 * first's lock, then finds it. A Yes is used once.
 *
 * VAY-2633: a connection that ran out of time comes back on a new Yes: one still marked active at
 * once (its old tokens expired long ago), one the upkeep ended for that ("vayada") only for a token
 * issued after it ended ($5, the token's iat). A removed or offboarded one comes back only once its
 * grant is gone at WorkOS, for a token issued after that: a refresh token dies with the grant, so
 * only a new sign-in gets there. A token from before, or a refreshed one while WorkOS still holds
 * the grant, never brings it back, and the Yes stays for the app it was meant for.
 */
const BIND_APPROVAL = `
  WITH approval AS (
    SELECT a.id, a.organization_id, a.user_id, a.workos_user_id
      FROM platform.ai_connect_approvals a
      JOIN identity.organizations o ON o.id = a.organization_id
     WHERE a.user_id = $1::uuid AND a.consumed_at IS NULL AND a.expires_at > now()
       AND ($4::text IS NULL OR o.workos_org_id = $4::text)
     ORDER BY a.created_at, a.id
     LIMIT 1
     FOR UPDATE OF a
  ), bound AS (
    INSERT INTO platform.ai_connections AS existing
      (organization_id, user_id, workos_user_id, client_id, consent_id)
    SELECT organization_id, user_id, workos_user_id, $2, $3 FROM approval
    ON CONFLICT (user_id, client_id, consent_id) DO UPDATE
       SET organization_id = EXCLUDED.organization_id, workos_user_id = EXCLUDED.workos_user_id,
           status = 'active', created_at = now(), last_used_at = now(), revoked_at = NULL,
           revoked_by_user_id = NULL, revoked_reason = NULL, workos_revoked_at = NULL
     WHERE ${DEAD("existing")}
       AND (existing.status <> 'revoked'
            OR ($5::double precision IS NOT NULL
                AND to_timestamp($5::double precision) > CASE
                      WHEN existing.revoked_reason = 'vayada' THEN existing.revoked_at
                      ELSE existing.workos_revoked_at END))
    RETURNING id
  )
  UPDATE platform.ai_connect_approvals
     SET consumed_at = now(), connection_id = (SELECT id FROM bound)
   WHERE id = (SELECT id FROM approval) AND EXISTS (SELECT 1 FROM bound)`;

/**
 * VAY-2528: changes AI apps asked for that still wait for the person's answer close, as a Yes
 * would be refused now. A change already said yes to runs to its end.
 */
const CLOSE_WAITING_CHANGES = (connections: string) => `
  UPDATE platform.ai_operations
     SET status = 'closed', close_reason = 'revoked', finished_at = now()
   WHERE status = 'pending' AND surface = 'mcp' AND connection_id IN (${connections})`;

const CLOSE_OPEN_APPROVALS = `
  UPDATE platform.ai_connect_approvals
     SET expires_at = GREATEST(now(), created_at + interval '1 microsecond')
   WHERE organization_id = $1::uuid AND ($2::uuid IS NULL OR user_id = $2::uuid)
     AND consumed_at IS NULL AND expires_at > now()`;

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
  const find = async (userId: string, token: ConnectionToken) =>
    (await db.query<ConnectionRow>(FIND_CONNECTION, [userId, token.clientId, token.consentId]))
      .rows[0];
  /** The token's person: our user id, or the user a WorkOS user id belongs to. */
  const userOf = async (subject: string): Promise<string | null> => {
    if (UUID.test(subject)) return subject.toLowerCase();
    const result = await db.query<{ user_id: string }>(
      `SELECT user_id::text FROM identity.external_identities
        WHERE provider = 'workos' AND provider_user_id = $1`,
      [subject],
    );
    return result.rows[0]?.user_id ?? null;
  };

  return {
    async check(claims) {
      // An empty account claim is no account claim.
      const token = { ...claims, workosOrgId: claims.workosOrgId || null };
      const userId = await userOf(token.subject);
      if (!userId) return { ok: false, reason: "not_connected" };
      let row = await find(userId, token);
      if (!row || row.expired) {
        await db.query(BIND_APPROVAL, [
          userId,
          token.clientId,
          token.consentId,
          token.workosOrgId,
          token.issuedAt ?? null,
        ]);
        row = await find(userId, token);
      }
      if (!row) return { ok: false, reason: "not_connected" };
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
          guestData: (row.guest_data ?? []).filter(isGuestDataKind),
        },
      };
    },

    async active(connection) {
      const result = await db.query<ConnectionRow>(FIND_CONNECTION_BY_ID, [
        connection.id,
        connection.organizationId,
        connection.userId,
      ]);
      const row = result.rows[0];
      return Boolean(
        row && !row.revoked && !row.expired && row.member && row.enabled && row.workos_org_id,
      );
    },

    async approve(input) {
      // The person's open Yeses for other accounts close, so every open Yes is for the account
      // picked last. Same-account Yeses stay: each AI app's first call takes one (VAY-2632).
      const result = await db.query<{ id: string }>(
        `WITH closed AS (
           UPDATE platform.ai_connect_approvals
              SET expires_at = GREATEST(now(), created_at + interval '1 microsecond')
            WHERE user_id = $2::uuid AND organization_id <> $1::uuid
              AND consumed_at IS NULL AND expires_at > now()
         )
         INSERT INTO platform.ai_connect_approvals
           (organization_id, user_id, workos_user_id, expires_at)
         SELECT $1::uuid, $2::uuid, $3, now() + interval '${CONNECT_APPROVAL_LIFETIME}'
          WHERE ${MAY_CONNECT("$1::uuid", "$2::uuid")}
            AND EXISTS (
              SELECT 1 FROM identity.external_identities e
               WHERE e.user_id = $2::uuid AND e.provider = 'workos'
                 AND e.provider_user_id = $3)
         RETURNING id::text`,
        [input.organizationId, input.userId, input.workosUserId],
      );
      return result.rows[0] ? { id: result.rows[0].id } : null;
    },

    async withdrawApproval(input) {
      await db.query(
        `UPDATE platform.ai_connect_approvals
            SET expires_at = GREATEST(now(), created_at + interval '1 microsecond')
          WHERE id = $1::uuid AND user_id = $2::uuid AND consumed_at IS NULL`,
        [input.id, input.userId],
      );
    },

    async preview(input) {
      const result = await db.query<{
        account_name: string;
        role_name: string | null;
        role_key: string | null;
        may_connect: boolean;
      }>(
        `SELECT o.name AS account_name, r.name AS role_name, m.role_key,
                ${MAY_CONNECT("$1::uuid", "$2::uuid")} AS may_connect
           FROM identity.organizations o
           LEFT JOIN identity.organization_memberships m
             ON m.organization_id = o.id AND m.user_id = $2::uuid
           LEFT JOIN identity.organization_roles r ON r.id = m.role_definition_id
          WHERE o.id = $1::uuid`,
        [input.organizationId, input.userId],
      );
      const row = result.rows[0];
      return row
        ? {
            accountName: row.account_name,
            roleName: row.role_name,
            roleKey: row.role_key ?? "",
            mayConnect: row.may_connect,
          }
        : null;
    },

    async list(query) {
      const result = await db.query<Omit<AiConnectionItem, "appName">>(
        `SELECT c.id::text, c.user_id::text AS "userId", c.client_id AS "clientId",
                to_json(c.created_at) #>> '{}' AS "createdAt",
                to_json(c.last_used_at) #>> '{}' AS "lastUsedAt",
                NULLIF(btrim(p.name), '') AS "personName", p.email AS "personEmail",
                r.name AS "roleName", m.role_key AS "roleKey"
           FROM platform.ai_connections c
           JOIN identity.users p ON p.id = c.user_id
           JOIN identity.organization_memberships m
             ON m.user_id = c.user_id AND m.organization_id = c.organization_id
            AND m.status = 'active'
           LEFT JOIN identity.organization_roles r ON r.id = m.role_definition_id
          WHERE c.organization_id = $1::uuid AND NOT ${DEAD("c")}
            AND ($2::uuid IS NULL OR c.user_id = $2::uuid)
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT 500`,
        [query.organizationId, query.userId ?? null],
      );
      return result.rows.map((row) => ({
        ...row,
        appName: KNOWN_AI_APPS[row.clientId] ?? "Unknown app",
      }));
    },

    async revoke(input) {
      const { target } = input;
      const connectionId = "connectionId" in target ? target.connectionId : null;
      const userId = "userId" in target ? (target.userId ?? null) : null;
      if (!connectionId && !userId && !("wholeAccount" in target && target.wholeAccount))
        throw new Error("revoke needs a connection, a person or the whole account");
      const result = await db.query<{ revoked: number }>(
        `WITH revoked AS (
           UPDATE platform.ai_connections
              SET status = 'revoked', revoked_at = now(), revoked_by_user_id = $4::uuid,
                  revoked_reason = $5
            WHERE organization_id = $1::uuid AND status = 'active'
              AND ($2::uuid IS NULL OR id = $2::uuid)
              AND ($3::uuid IS NULL OR user_id = $3::uuid)
           RETURNING id
         ), closed AS (${CLOSE_WAITING_CHANGES("SELECT id FROM revoked")} RETURNING 1)
         SELECT count(*)::int AS revoked FROM revoked`,
        [input.organizationId, connectionId, userId, input.actorUserId, input.reason],
      );
      // "Revoke all" also stops a Yes given in the last minutes from connecting another app.
      if (!connectionId) await db.query(CLOSE_OPEN_APPROVALS, [input.organizationId, userId]);
      return result.rows[0]?.revoked ?? 0;
    },

    async grantsToClear(input) {
      const result = await db.query<GrantPair>(
        `SELECT DISTINCT c.workos_user_id AS "workosUserId", c.client_id AS "clientId"
           FROM platform.ai_connections c
          WHERE c.organization_id = $1::uuid AND c.status = 'revoked'
            AND c.workos_revoked_at IS NULL AND c.revoked_at > now() - interval '5 minutes'
            AND ($2::uuid IS NULL OR c.id = $2::uuid)
            AND ($3::uuid IS NULL OR c.user_id = $3::uuid)
            AND NOT EXISTS (
              SELECT 1 FROM platform.ai_connections live
               WHERE live.workos_user_id = c.workos_user_id AND live.client_id = c.client_id
                 AND NOT ${DEAD("live")})
          LIMIT 20`,
        [input.organizationId, input.connectionId ?? null, input.userId ?? null],
      );
      return result.rows;
    },

    async grantStillFree(pair) {
      const result = await db.query<{ free: boolean }>(
        `SELECT NOT EXISTS (
                  SELECT 1 FROM platform.ai_connections live
                   WHERE live.workos_user_id = $1 AND live.client_id = $2
                     AND NOT ${DEAD("live")}) AS free`,
        [pair.workosUserId, pair.clientId],
      );
      return result.rows[0]?.free === true;
    },

    async markGrantCleared(pair) {
      await db.query(
        `UPDATE platform.ai_connections SET workos_revoked_at = now()
          WHERE workos_user_id = $1 AND client_id = $2
            AND status = 'revoked' AND workos_revoked_at IS NULL`,
        [pair.workosUserId, pair.clientId],
      );
    },

    async connectionsEnabled(organizationId) {
      const result = await db.query<{ enabled: boolean }>(
        `SELECT connections_enabled AS enabled FROM platform.ai_account_settings
          WHERE organization_id = $1::uuid`,
        [organizationId],
      );
      return result.rows[0]?.enabled ?? true;
    },

    async accountSettings(organizationId) {
      const result = await db.query<
        Omit<AiAccountSettings, "guestData"> & Record<GuestDataKind, GuestDataSwitch | null>
      >(
        `SELECT o.name AS "accountName",
                COALESCE(s.connections_enabled, true) AS "connectionsEnabled",
                to_json(s.updated_at) #>> '{}' AS "updatedAt",
                s.updated_by_user_id::text AS "updatedByUserId",
                NULLIF(btrim(u.name), '') AS "updatedByName",
                ${GUEST_DATA_KINDS.map(
                  (kind) => `CASE WHEN s.${kind}_on_at IS NOT NULL THEN json_build_object(
                    'at', to_json(s.${kind}_on_at) #>> '{}',
                    'byUserId', s.${kind}_on_by::text,
                    'byName', (SELECT NULLIF(btrim(name), '') FROM identity.users
                                WHERE id = s.${kind}_on_by)) END AS "${kind}"`,
                ).join(",\n")}
           FROM identity.organizations o
           LEFT JOIN platform.ai_account_settings s ON s.organization_id = o.id
           LEFT JOIN identity.users u ON u.id = s.updated_by_user_id
          WHERE o.id = $1::uuid`,
        [organizationId],
      );
      const row = result.rows[0];
      if (!row) return null;
      const { accountName, connectionsEnabled, updatedAt, updatedByUserId, updatedByName } = row;
      return {
        accountName,
        connectionsEnabled,
        updatedAt,
        updatedByUserId,
        updatedByName,
        guestData: Object.fromEntries(
          GUEST_DATA_KINDS.map((kind) => [kind, row[kind] ?? null]),
        ) as AiAccountSettings["guestData"],
      };
    },

    async setGuestData(input) {
      // Only a known kind becomes part of a column name.
      if (!isGuestDataKind(input.kind)) throw new TypeError("Unknown guest data kind");
      const kind = input.kind;
      if (!input.on) {
        await db.query(
          `UPDATE platform.ai_account_settings SET ${kind}_on_at = NULL, ${kind}_on_by = NULL
            WHERE organization_id = $1::uuid`,
          [input.organizationId],
        );
        return "saved";
      }
      const other = NEVER_WITH[kind];
      try {
        // Already on: who turned it on first stays. The row's lock orders two owners' clicks.
        const result = await db.query(
          `INSERT INTO platform.ai_account_settings AS s
             (organization_id, ${kind}_on_at, ${kind}_on_by)
           VALUES ($1::uuid, now(), $2::uuid)
           ON CONFLICT (organization_id) DO UPDATE
              SET ${kind}_on_at = COALESCE(s.${kind}_on_at, now()),
                  ${kind}_on_by = CASE WHEN s.${kind}_on_at IS NULL
                                       THEN EXCLUDED.${kind}_on_by ELSE s.${kind}_on_by END
            WHERE ${other ? `s.${other}_on_at IS NULL` : "true"}
           RETURNING 1`,
          [input.organizationId, input.actorUserId],
        );
        return result.rowCount ? "saved" : "locked";
      } catch (error) {
        // The database's own check, should two clicks ever pass each other.
        if ((error as { code?: unknown }).code === "23514") return "locked";
        throw error;
      }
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
      if (!input.enabled) {
        await db.query(CLOSE_OPEN_APPROVALS, [input.organizationId, null]);
        await db.query(
          CLOSE_WAITING_CHANGES(
            "SELECT id FROM platform.ai_connections WHERE organization_id = $1::uuid",
          ),
          [input.organizationId],
        );
      }
    },

    close: () => db.end(),
  };
}
