import type pg from "pg";

import { DEAD } from "./connections.js";
import { KNOWN_AI_APPS } from "./knownAiApps.js";
import type { WorkOSAuthorizedAppRevoker } from "./workosAuthorizedApps.js";

/**
 * VAY-2513: the one-minute upkeep of AI connections (0557, 0558). Every step runs on the API's
 * own login and stands alone: a failing step is logged and the others still run.
 * 1. Offboarding: a connection whose person left the account, lost PMS access or was suspended,
 *    or whose account closed, is revoked for good. The per-call check refuses these at once
 *    already; the sweep makes it stick, so re-adding the person never brings the old AI app back.
 * 2. WorkOS clean-up: once a person has no live connection left for an AI app, their grant for
 *    that app is deleted at WorkOS too (WorkOS revokes per person and app, across accounts).
 * 3. Owner email: every owner of the account hears about each new (or revived) connection once.
 * 4. Retention: approvals after 30 days; revoked connections after 2 years.
 */
export const APPROVAL_RETENTION = "30 days";
export const REVOKED_CONNECTION_RETENTION = "2 years";
/** Owner emails go out for connections made in the last day; older ones are not sent late. */
const OWNER_EMAIL_WINDOW = "24 hours";
const BATCH = 50;

export type AiConnectionOwnerEmailDelivery = {
  send(input: {
    to: string;
    subject: string;
    text: string;
    idempotencyKey: string;
    emailProduct?: "platform";
  }): Promise<void>;
};

export type AiConnectionUpkeepResult = {
  offboarded: number;
  workosCleared: number;
  ownerEmails: number;
  purgedApprovals: number;
  purgedConnections: number;
  /** The steps that failed this run. */
  failed: string[];
};

type Queryable = Pick<pg.Pool, "query">;

/**
 * The owner email's words. Plain text and English until the VAY-2511 Paper board for this email
 * is approved; its final wording replaces this.
 */
export function ownerEmailText(input: {
  accountName: string;
  personName: string | null;
  personEmail: string;
  appName: string;
  connectedAtUtc: string;
  pmsOrigin?: string;
}): { subject: string; text: string } {
  const person = input.personName
    ? `${input.personName} (${input.personEmail})`
    : input.personEmail;
  const lines = [
    `${person} connected ${input.appName} to ${input.accountName} on vayada on ${input.connectedAtUtc} UTC.`,
    "",
    `${input.appName} can now read what this person can see in vayada, with their own rights. It can't change anything.`,
    "",
    "If you don't know about this, open the vayada PMS and go to Settings > Connected AI apps to revoke it, or switch AI connections off for the whole account.",
    ...(input.pmsOrigin ? ["", input.pmsOrigin] : []),
    "",
    `You get this email because you are an owner of ${input.accountName} on vayada.`,
  ];
  return { subject: `New AI app connected to ${input.accountName}`, text: lines.join("\n") };
}

export function createAiConnectionUpkeep(config: {
  pool: Queryable;
  revoker?: WorkOSAuthorizedAppRevoker;
  delivery?: AiConnectionOwnerEmailDelivery;
  pmsOrigin?: string;
  log?: { warn(details: object, message: string): void };
}): () => Promise<AiConnectionUpkeepResult> {
  const { pool } = config;
  const warn = (error: unknown, message: string) => config.log?.warn({ err: error }, message);

  async function offboard(): Promise<number> {
    const result = await pool.query(
      `UPDATE platform.ai_connections c
          SET status = 'revoked', revoked_at = now(), revoked_reason = 'offboarded'
        WHERE c.status = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM identity.organizations o
              JOIN identity.users u ON u.id = c.user_id
              JOIN identity.organization_memberships m
                ON m.organization_id = o.id AND m.user_id = c.user_id
             WHERE o.id = c.organization_id AND o.kind = 'hotel_group' AND o.status = 'active'
               AND u.status = 'active' AND m.status = 'active' AND m.pms_access_enabled)`,
    );
    return result.rowCount ?? 0;
  }

  async function clearAtWorkOS(revoker: WorkOSAuthorizedAppRevoker): Promise<number> {
    const noLiveConnection = `NOT EXISTS (
      SELECT 1 FROM platform.ai_connections live
       WHERE live.workos_user_id = c.workos_user_id AND live.client_id = c.client_id
         AND NOT ${DEAD("live")})`;
    const pending = await pool.query<{ workos_user_id: string; client_id: string }>(
      `SELECT DISTINCT c.workos_user_id, c.client_id
         FROM platform.ai_connections c
        WHERE c.status = 'revoked' AND c.workos_revoked_at IS NULL AND ${noLiveConnection}
        LIMIT ${BATCH}`,
    );
    let cleared = 0;
    let failure: unknown;
    for (const pair of pending.rows) {
      try {
        await revoker.revoke({ workosUserId: pair.workos_user_id, clientId: pair.client_id });
      } catch (error) {
        failure = error;
        continue;
      }
      await pool.query(
        `UPDATE platform.ai_connections c SET workos_revoked_at = now()
          WHERE c.workos_user_id = $1 AND c.client_id = $2
            AND c.status = 'revoked' AND c.workos_revoked_at IS NULL`,
        [pair.workos_user_id, pair.client_id],
      );
      cleared += 1;
    }
    if (failure) throw failure;
    return cleared;
  }

  async function emailOwners(delivery: AiConnectionOwnerEmailDelivery): Promise<number> {
    const due = await pool.query<{
      approval_id: string;
      client_id: string;
      account_name: string;
      connected_at_utc: string;
      person_name: string | null;
      person_email: string;
      owners: { userId: string; email: string }[];
    }>(
      `SELECT a.id::text AS approval_id, c.client_id, o.name AS account_name,
              to_char(a.consumed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS connected_at_utc,
              p.name AS person_name, p.email AS person_email,
              COALESCE((
                SELECT json_agg(json_build_object('userId', ou.id::text, 'email', ou.email)
                                ORDER BY ou.id)
                  FROM identity.organization_memberships om
                  JOIN identity.users ou ON ou.id = om.user_id
                 WHERE om.organization_id = a.organization_id AND om.role_key = 'hotel_owner'
                   AND om.status = 'active' AND ou.status = 'active'), '[]'::json) AS owners
         FROM platform.ai_connect_approvals a
         JOIN platform.ai_connections c ON c.id = a.connection_id
         JOIN identity.organizations o ON o.id = a.organization_id
         JOIN identity.users p ON p.id = a.user_id
        WHERE a.owner_notified_at IS NULL AND a.consumed_at IS NOT NULL
          AND a.consumed_at > now() - interval '${OWNER_EMAIL_WINDOW}'
        ORDER BY a.consumed_at, a.id
        LIMIT ${BATCH}`,
    );
    let sent = 0;
    let failure: unknown;
    for (const row of due.rows) {
      const { subject, text } = ownerEmailText({
        accountName: row.account_name,
        personName: row.person_name,
        personEmail: row.person_email,
        appName: KNOWN_AI_APPS[row.client_id] ?? "An AI app",
        connectedAtUtc: row.connected_at_utc,
        ...(config.pmsOrigin ? { pmsOrigin: config.pmsOrigin } : {}),
      });
      let allSent = true;
      for (const owner of row.owners) {
        try {
          await delivery.send({
            to: owner.email,
            subject,
            text,
            // The provider drops a repeat within its window: a retried approval resends only
            // to the owners it missed.
            idempotencyKey: `ai-connection-owner:${row.approval_id}:${owner.userId}`,
            emailProduct: "platform",
          });
          sent += 1;
        } catch (error) {
          failure = error;
          allSent = false;
        }
      }
      if (allSent)
        await pool.query(
          `UPDATE platform.ai_connect_approvals SET owner_notified_at = now()
            WHERE id = $1::uuid AND owner_notified_at IS NULL`,
          [row.approval_id],
        );
    }
    if (failure) throw failure;
    return sent;
  }

  async function purge(): Promise<{ approvals: number; connections: number }> {
    const approvals = await pool.query(
      `DELETE FROM platform.ai_connect_approvals
        WHERE created_at < now() - interval '${APPROVAL_RETENTION}'`,
    );
    // A revoked row waits for its WorkOS clean-up, unless the person still has a live connection
    // for the app (then WorkOS keeps the grant on purpose and nothing is pending for this row).
    const connections = await pool.query(
      `DELETE FROM platform.ai_connections c
        WHERE c.status = 'revoked'
          AND c.revoked_at < now() - interval '${REVOKED_CONNECTION_RETENTION}'
          AND (c.workos_revoked_at IS NOT NULL OR EXISTS (
                SELECT 1 FROM platform.ai_connections live
                 WHERE live.workos_user_id = c.workos_user_id AND live.client_id = c.client_id
                   AND NOT ${DEAD("live")}))`,
    );
    return { approvals: approvals.rowCount ?? 0, connections: connections.rowCount ?? 0 };
  }

  return async () => {
    const result: AiConnectionUpkeepResult = {
      offboarded: 0,
      workosCleared: 0,
      ownerEmails: 0,
      purgedApprovals: 0,
      purgedConnections: 0,
      failed: [],
    };
    const step = async (name: string, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        result.failed.push(name);
        warn(error, `AI connection upkeep: ${name} failed`);
      }
    };
    await step("offboarding", async () => {
      result.offboarded = await offboard();
    });
    const { revoker, delivery } = config;
    if (revoker)
      await step("workos_cleanup", async () => {
        result.workosCleared = await clearAtWorkOS(revoker);
      });
    if (delivery)
      await step("owner_email", async () => {
        result.ownerEmails = await emailOwners(delivery);
      });
    await step("retention", async () => {
      const purged = await purge();
      result.purgedApprovals = purged.approvals;
      result.purgedConnections = purged.connections;
    });
    return result;
  };
}
