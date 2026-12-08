import type pg from "pg";

import { GUEST_DATA_KINDS, type GuestDataKind } from "../guestData/guestData.js";
import type { AiConnectionOwnerEmailDelivery } from "./connectionUpkeep.js";
import { KNOWN_AI_APPS } from "./knownAiApps.js";

/**
 * VAY-2634 (coordinator, 12-08): alerts when AI apps read unusually much guest data, from the
 * action log's sensitive reads (calls that returned guest names, guest-written text, contact
 * details or finance). Each fires once per connection (or person) and window, logs a WARN line
 * with ids, counts and kinds only, and emails the account's owners: the AI app, the person and
 * the counts, never guest values. The thresholds sit well above an AI app's normal work (drafting
 * replies across ~50 conversations reads ~50-60 times).
 */
/** More sensitive reads than this on one connection in BURST_WINDOW is a burst. */
export const BURST_READS_PER_CONNECTION = 100;
/** More than this by one person across all their AI apps in BURST_WINDOW is a burst too. */
export const BURST_READS_PER_PERSON = 200;
export const BURST_WINDOW_MINUTES = 10;
/** Guest data read at this many properties or more by one connection in SPREAD_WINDOW. */
export const SPREAD_PROPERTIES = 5;
export const SPREAD_WINDOW_MINUTES = 60;
/** Alerts are kept this long. */
export const READ_ALERT_RETENTION = "1 year";

export type ReadAlertKind = "burst" | "person_burst" | "spread";

type Queryable = Pick<pg.Pool, "query">;

type NewAlert = {
  id: string;
  kind: ReadAlertKind;
  organization_id: string;
  user_id: string;
  connection_id: string | null;
  reads: number;
  properties: number;
  guest_data_kinds: string[];
};

/** A fixed window, as SQL: its start (one row per connection or person and window). */
const windowStart = (minutes: number) =>
  `to_timestamp(floor(extract(epoch FROM now()) / ${minutes * 60}) * ${minutes * 60})`;

/** The guest data reads by AI apps (MCP) that went through in the last `minutes`, with their kinds. */
const RECENT = (minutes: number) => `
  SELECT tc.organization_id, tc.user_id, tc.connection_id, tc.property_id, tc.guest_data_kinds
    FROM platform.ai_tool_calls tc
   WHERE tc.sensitive AND tc.surface = 'mcp' AND tc.outcome = 'ok'
     AND tc.occurred_at > now() - interval '${minutes} minutes'`;

/** The kinds a group of reads returned, once each. */
const KINDS_OF = (match: string) =>
  `COALESCE((SELECT array_agg(DISTINCT k ORDER BY k) FROM recent r, unnest(r.guest_data_kinds) k
             WHERE ${match}), '{}'::text[])`;

/**
 * Not alerted on in the last window: a burst still going on when a fixed window turns over is not
 * a second alert.
 */
const NOT_ALERTED = (kinds: readonly ReadAlertKind[], minutes: number, match: string) =>
  `NOT EXISTS (SELECT 1 FROM platform.ai_read_alerts a
                WHERE a.kind IN (${kinds.map((kind) => `'${kind}'`).join(", ")}) AND ${match}
                  AND a.created_at > now() - interval '${minutes} minutes')`;

const INSERT = `
  INSERT INTO platform.ai_read_alerts
    (organization_id, user_id, connection_id, kind, window_start, reads, properties,
     guest_data_kinds)`;
const RETURNING = `
  ON CONFLICT DO NOTHING
  RETURNING id::text, kind, organization_id::text, user_id::text, connection_id::text, reads,
            properties, guest_data_kinds`;

const BURSTS = `
  WITH recent AS (${RECENT(BURST_WINDOW_MINUTES)}), counted AS (
    SELECT organization_id, user_id, connection_id, count(*)::int AS reads,
           count(DISTINCT property_id)::int AS properties
      FROM recent WHERE connection_id IS NOT NULL
     GROUP BY organization_id, user_id, connection_id
    HAVING count(*) > ${BURST_READS_PER_CONNECTION}
  )
  ${INSERT}
  SELECT c.organization_id, c.user_id, c.connection_id, 'burst', ${windowStart(BURST_WINDOW_MINUTES)},
         c.reads, c.properties,
         ${KINDS_OF("r.connection_id = c.connection_id")}
    FROM counted c
    -- Only a connection that still exists (they are purged two years after they end).
   WHERE EXISTS (SELECT 1 FROM platform.ai_connections x WHERE x.id = c.connection_id)
     AND ${NOT_ALERTED(["burst"], BURST_WINDOW_MINUTES, "a.connection_id = c.connection_id")}
  ${RETURNING}`;

const PERSON_BURSTS = `
  WITH recent AS (${RECENT(BURST_WINDOW_MINUTES)}), counted AS (
    SELECT organization_id, user_id, count(*)::int AS reads,
           count(DISTINCT property_id)::int AS properties
      FROM recent
     GROUP BY organization_id, user_id
    HAVING count(*) > ${BURST_READS_PER_PERSON}
  )
  ${INSERT}
  SELECT c.organization_id, c.user_id, NULL, 'person_burst', ${windowStart(BURST_WINDOW_MINUTES)},
         c.reads, c.properties,
         ${KINDS_OF("r.organization_id = c.organization_id AND r.user_id = c.user_id")}
    FROM counted c
   -- Not when one of the person's AI apps was just alerted on: the owners already know.
   WHERE ${NOT_ALERTED(
     ["burst", "person_burst"],
     BURST_WINDOW_MINUTES,
     "a.organization_id = c.organization_id AND a.user_id = c.user_id",
   )}
  ${RETURNING}`;

const SPREADS = `
  WITH recent AS (${RECENT(SPREAD_WINDOW_MINUTES)}), counted AS (
    SELECT organization_id, user_id, connection_id, count(*)::int AS reads,
           count(DISTINCT property_id)::int AS properties
      FROM recent WHERE connection_id IS NOT NULL
     GROUP BY organization_id, user_id, connection_id
    HAVING count(DISTINCT property_id) >= ${SPREAD_PROPERTIES}
  )
  ${INSERT}
  SELECT c.organization_id, c.user_id, c.connection_id, 'spread',
         ${windowStart(SPREAD_WINDOW_MINUTES)}, c.reads, c.properties,
         ${KINDS_OF("r.connection_id = c.connection_id")}
    FROM counted c
   WHERE EXISTS (SELECT 1 FROM platform.ai_connections x WHERE x.id = c.connection_id)
     AND ${NOT_ALERTED(["spread"], SPREAD_WINDOW_MINUTES, "a.connection_id = c.connection_id")}
  ${RETURNING}`;

const KIND_WORDS: Readonly<Record<GuestDataKind, string>> = {
  finance: "finance figures",
  guest_names: "guest names",
  guest_text: "guest-written text",
  contact_details: "contact details",
};

/** The owner email: the AI app, the person and the counts; never guest data. */
export function readAlertEmailText(input: {
  kind: ReadAlertKind;
  accountName: string;
  appName: string | null;
  personName: string | null;
  personEmail: string;
  reads: number;
  properties: number;
  kinds: readonly string[];
  pmsOrigin?: string;
}): { subject: string; text: string } {
  const clean = (value: string) =>
    value
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, 80);
  const accountName = clean(input.accountName);
  const personName = input.personName ? clean(input.personName) : "";
  const person = personName ? `${personName} (${input.personEmail})` : input.personEmail;
  const kinds = GUEST_DATA_KINDS.filter((kind) => input.kinds.includes(kind)).map(
    (kind) => KIND_WORDS[kind],
  );
  const what =
    input.kind === "burst"
      ? `${input.appName ?? "An AI app"}, connected by ${person}, read guest data ${input.reads} times in ${BURST_WINDOW_MINUTES} minutes.`
      : input.kind === "person_burst"
        ? `The AI apps of ${person} read guest data ${input.reads} times in ${BURST_WINDOW_MINUTES} minutes.`
        : `${input.appName ?? "An AI app"}, connected by ${person}, read guest data at ${input.properties} properties within an hour (${input.reads} times).`;
  const lines = [
    "Hello,",
    "",
    `An AI app read unusually much guest data in ${accountName}:`,
    what,
    ...(kinds.length ? [`It read: ${kinds.join(", ")}.`] : []),
    "",
    "This can be normal for a big job, such as drafting many replies. If you didn't expect it, remove the AI app or turn guest data off for AI apps in the vayada PMS under Settings › Connected AI apps" +
      (input.pmsOrigin ? ":" : "."),
    ...(input.pmsOrigin ? [`${input.pmsOrigin}/settings/ai-apps`] : []),
    "",
    "You get this email when an AI app reads unusually much guest data.",
    "vayada",
  ];
  return {
    subject: `An AI app read a lot of guest data in ${accountName}`,
    text: lines.join("\n"),
  };
}

/**
 * The three checks run as one implicit transaction behind a transaction lock, so two API tasks
 * running the upkeep at once (even across a window's turn) raise each alert once: the second sees
 * the first's alerts. Bursts go first, so a person's burst sees its apps' alerts. No parameters,
 * so the simple query protocol runs the statements together.
 */
const RAISE = [
  `SELECT pg_advisory_xact_lock(hashtextextended('platform.ai_read_alerts', 0))`,
  BURSTS,
  PERSON_BURSTS,
  SPREADS,
].join(";\n");

/** Raises the alerts due now and logs each one. Returns how many were raised. */
export async function raiseReadAlerts(
  pool: Queryable,
  log?: { warn(details: object, message: string): void },
): Promise<number> {
  const results = (await pool.query(RAISE)) as unknown as pg.QueryResult<NewAlert>[];
  const raised = results.slice(1).flatMap((result) => result.rows);
  for (const alert of raised)
    log?.warn(
      {
        alert: alert.kind,
        alertId: alert.id,
        organizationId: alert.organization_id,
        userId: alert.user_id,
        connectionId: alert.connection_id,
        reads: alert.reads,
        properties: alert.properties,
        kinds: alert.guest_data_kinds,
      },
      "AI app read unusually much guest data",
    );
  return raised.length;
}

/**
 * Emails the account's owners about every alert of the last day not yet emailed. Returns the
 * emails sent; a failed send leaves its alert due for the next run.
 */
export async function emailReadAlerts(
  pool: Queryable,
  delivery: AiConnectionOwnerEmailDelivery,
  pmsOrigin?: string,
): Promise<number> {
  const due = await pool.query<{
    id: string;
    kind: ReadAlertKind;
    reads: number;
    properties: number;
    guest_data_kinds: string[];
    account_name: string;
    client_id: string | null;
    person_name: string | null;
    person_email: string;
    owners: { userId: string; email: string }[];
  }>(
    `SELECT a.id::text, a.kind, a.reads, a.properties, a.guest_data_kinds,
            o.name AS account_name, c.client_id, p.name AS person_name, p.email AS person_email,
            COALESCE((
              SELECT json_agg(json_build_object('userId', ou.id::text, 'email', ou.email)
                              ORDER BY ou.id)
                FROM identity.organization_memberships om
                JOIN identity.users ou ON ou.id = om.user_id
               WHERE om.organization_id = a.organization_id AND om.role_key = 'hotel_owner'
                 AND om.status = 'active' AND ou.status = 'active'), '[]'::json) AS owners
       FROM platform.ai_read_alerts a
       JOIN identity.organizations o ON o.id = a.organization_id
       JOIN identity.users p ON p.id = a.user_id
       LEFT JOIN platform.ai_connections c ON c.id = a.connection_id
      WHERE a.emailed_at IS NULL AND a.created_at > now() - interval '1 day'
      ORDER BY a.created_at, a.id
      LIMIT 50`,
  );
  let sent = 0;
  let failure: unknown;
  for (const alert of due.rows) {
    const { subject, text } = readAlertEmailText({
      kind: alert.kind,
      accountName: alert.account_name,
      appName: alert.client_id ? (KNOWN_AI_APPS[alert.client_id] ?? "An AI app") : null,
      personName: alert.person_name,
      personEmail: alert.person_email,
      reads: alert.reads,
      properties: alert.properties,
      kinds: alert.guest_data_kinds,
      ...(pmsOrigin ? { pmsOrigin } : {}),
    });
    let allSent = true;
    for (const owner of alert.owners) {
      try {
        await delivery.send({
          to: owner.email,
          subject,
          text,
          // The provider drops a repeat: a retried alert resends only to the owners it missed.
          idempotencyKey: `ai-read-alert:${alert.id}:${owner.userId}`,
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
        `UPDATE platform.ai_read_alerts SET emailed_at = now()
          WHERE id = $1::uuid AND emailed_at IS NULL`,
        [alert.id],
      );
  }
  if (failure) throw failure;
  return sent;
}

/** Retention: alerts older than a year go. */
export async function purgeReadAlerts(pool: Queryable): Promise<number> {
  const result = await pool.query(
    `DELETE FROM platform.ai_read_alerts WHERE created_at < now() - interval '${READ_ALERT_RETENTION}'`,
  );
  return result.rowCount ?? 0;
}
