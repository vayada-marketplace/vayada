import type pg from "pg";

import { DEAD } from "./connections.js";
import { KNOWN_AI_APPS } from "./knownAiApps.js";
import { emailReadAlerts, purgeReadAlerts, raiseReadAlerts } from "./readAlerts.js";
import type { WorkOSAuthorizedAppRevoker } from "./workosAuthorizedApps.js";

/**
 * VAY-2513: the one-minute upkeep of AI connections (0557, 0558). Every step runs on the API's
 * own login and stands alone: a failing step is logged and the others still run.
 * 1. Offboarding: a connection whose person left the account, lost PMS access or was suspended,
 *    or whose account closed, is revoked for good. The per-call check refuses these at once
 *    already; the sweep makes it stick, so re-adding the person never brings the old AI app back.
 *    A connection past 90 days or idle 30 days is revoked too (reason "vayada"), so its WorkOS
 *    grant is cleared; a new Yes can still bring the grant back.
 * 2. WorkOS clean-up: once a person has no live connection left for an AI app, their grant for
 *    that app is deleted at WorkOS too (WorkOS revokes per person and app, across accounts).
 * 3. Owner email: every owner of the account hears about each new (or revived) connection once.
 * 4. Retention: approvals after 30 days; revoked connections after 2 years; read alerts after a
 *    year.
 * 5. Read alerts (VAY-2634): an AI app reading unusually much guest data logs a WARN line and the
 *    account's owners get an email (readAlerts.ts).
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
  /** VAY-2634: alerts raised this run, and the emails sent about them. */
  readAlerts: number;
  readAlertEmails: number;
  purgedReadAlerts: number;
  purgedApprovals: number;
  purgedConnections: number;
  /** The steps that failed this run. */
  failed: string[];
};

type Queryable = Pick<pg.Pool, "query">;

/** The owner email's words, as on the approved VAY-2511 board (plain text, English). */
export function ownerEmailText(input: {
  accountName: string;
  personName: string | null;
  personEmail: string;
  appName: string;
  connectedAtUtc: string;
  pmsOrigin?: string;
}): { subject: string; text: string } {
  // Names come from people's own profiles: one plain line, no links smuggled in as new lines.
  const clean = (value: string) =>
    value
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, 80);
  const accountName = clean(input.accountName);
  const personName = input.personName ? clean(input.personName) : "";
  const person = personName ? `"${personName}" (${input.personEmail})` : input.personEmail;
  const firstName = personName.split(" ")[0];
  const lines = [
    "Hello,",
    "",
    `${person} connected ${input.appName} to ${accountName} on ${input.connectedAtUtc} UTC.`,
    "",
    `${input.appName} can now read what ${firstName || "this person"} can see in vayada, with ${firstName ? `${firstName}'s` : "their"} own rights. When AI changes are on for the account, it can also make changes ${firstName || "this person"} may make, at once; most can be undone under Settings › AI changes. It sees guest names, contact details or payments only where that is turned on under Settings › Connected AI apps.`,
    "",
    `Didn't expect this? Remove it in the vayada PMS under Settings › Connected AI apps, or switch AI apps off for the whole account${input.pmsOrigin ? ":" : "."}`,
    ...(input.pmsOrigin ? [input.pmsOrigin] : []),
    "",
    "You get this email for every new AI app in your account.",
    "vayada",
  ];
  return { subject: `New AI app connected to ${accountName}`, text: lines.join("\n") };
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
    const ended = await pool.query(
      `UPDATE platform.ai_connections c
          SET status = 'revoked', revoked_at = now(), revoked_reason = 'vayada'
        WHERE c.status = 'active' AND ${DEAD("c")}`,
    );
    return (result.rowCount ?? 0) + (ended.rowCount ?? 0);
  }

  async function clearAtWorkOS(revoker: WorkOSAuthorizedAppRevoker): Promise<number> {
    const noLiveConnection = `NOT EXISTS (
      SELECT 1 FROM platform.ai_connections live
       WHERE live.workos_user_id = c.workos_user_id AND live.client_id = c.client_id
         AND NOT ${DEAD("live")})`;
    // Random order: a pair WorkOS keeps refusing can't hold up the others.
    const pending = await pool.query<{ workos_user_id: string; client_id: string }>(
      `SELECT workos_user_id, client_id FROM (
         SELECT DISTINCT c.workos_user_id, c.client_id
           FROM platform.ai_connections c
          WHERE c.status = 'revoked' AND c.workos_revoked_at IS NULL AND ${noLiveConnection}
       ) pairs
       ORDER BY random()
       LIMIT ${BATCH}`,
    );
    let cleared = 0;
    let failure: unknown;
    for (const pair of pending.rows) {
      // Asked again right before the call: the person may have reconnected meanwhile, or said
      // Yes on the connect page for a new grant that WorkOS has not issued yet.
      const still = await pool.query<{ clear: boolean }>(
        `SELECT NOT EXISTS (
                  SELECT 1 FROM platform.ai_connections live
                   WHERE live.workos_user_id = $1 AND live.client_id = $2
                     AND NOT ${DEAD("live")})
                AND NOT EXISTS (
                  SELECT 1 FROM platform.ai_connect_approvals a
                   WHERE a.workos_user_id = $1 AND a.consumed_at IS NULL
                     AND a.expires_at > now()) AS clear`,
        [pair.workos_user_id, pair.client_id],
      );
      if (!still.rows[0]?.clear) continue;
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
      live: boolean;
      account_name: string;
      connected_at_utc: string;
      person_name: string | null;
      person_email: string;
      owners: { userId: string; email: string }[];
    }>(
      `SELECT a.id::text AS approval_id, c.client_id, c.status = 'active' AS live,
              o.name AS account_name,
              to_char(a.consumed_at AT TIME ZONE 'UTC', 'FMDD Mon YYYY "at" HH24:MI') AS connected_at_utc,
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
    const markTold = (approvalId: string) =>
      pool.query(
        `UPDATE platform.ai_connect_approvals SET owner_notified_at = now()
          WHERE id = $1::uuid AND owner_notified_at IS NULL`,
        [approvalId],
      );
    for (const row of due.rows) {
      // Already revoked again (refused on its first call, or removed at once): nothing to tell.
      if (!row.live) {
        await markTold(row.approval_id);
        continue;
      }
      if (row.owners.length === 0)
        config.log?.warn(
          { approvalId: row.approval_id },
          "AI connection upkeep: no active owner to email about a new AI app",
        );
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
      if (allSent) await markTold(row.approval_id);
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
      readAlerts: 0,
      readAlertEmails: 0,
      purgedReadAlerts: 0,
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
    // Raised and logged even without email delivery; emailed when there is one.
    await step("read_alerts", async () => {
      result.readAlerts = await raiseReadAlerts(pool, config.log);
    });
    if (delivery)
      await step("read_alert_email", async () => {
        result.readAlertEmails = await emailReadAlerts(pool, delivery, config.pmsOrigin);
      });
    await step("read_alert_retention", async () => {
      result.purgedReadAlerts = await purgeReadAlerts(pool);
    });
    await step("retention", async () => {
      const purged = await purge();
      result.purgedApprovals = purged.approvals;
      result.purgedConnections = purged.connections;
    });
    return result;
  };
}
