import type { Pool } from "pg";
import { BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES } from "../jobs/bookingEmails.js";
import {
  createMonitoringAlert,
  createMonitoringAlertStore,
  type MonitoredResult,
  type MonitoringAlertStore,
} from "./monitoringAlert.js";
import { RESERVED_TEST_CHANNEX_IDS } from "./pricingPublicationFreshness.js";

/**
 * VAY-2720: what reaches Channex and guests. Every 15 minutes, read-only:
 * - sync_stuck: a hotel's price sync has waited over an hour for the Channex worker (queued and not picked up,
 *   or picked up and not finished). A sync that failed for good is the pricing check's `channex_failed`.
 * - nights_unconfirmed: nights of the next 12 months whose newest price send Channex hasn't confirmed for over an
 *   hour, while no send for that rate is under way. The sync resends such nights (VAY-2702), so they stay only
 *   when that resend doesn't happen or keeps failing.
 * - emails_late: booking emails waiting over 30 minutes to be sent.
 * - emails_failed: booking emails that failed for good in the last 24 hours.
 */
export type DeliveryCheckKind =
  | "sync_stuck"
  | "nights_unconfirmed"
  | "emails_late"
  | "emails_failed";

export type DeliveryCheckResult = MonitoredResult &
  Readonly<{ kind: DeliveryCheckKind; count: number; since?: Date }>;

export type DeliveryProblems = Readonly<{
  channexHotels: readonly string[];
  stuckSyncs: ReadonlyMap<string, { count: number; since: Date }>;
  unconfirmedNights: ReadonlyMap<string, number>;
  lateEmails: { count: number; since?: Date };
  failedEmails: number;
  names: ReadonlyMap<string, string>;
}>;

/** Columns of `platform.jobs`: a full price sync, as in VAY-2625's in-flight read, without its 6-hour cut-off. */
const PRICE_SYNC_SQL = `queue_name = 'pms.channex.management'
  AND payload->>'operationType' = 'sync_ari'
  AND COALESCE(payload->'restrictionsOnly', 'false'::jsonb) = 'false'::jsonb
  AND NOT payload ? 'recoveryAlertId'`;

/** The rates the ongoing sync sends (as the Channel manager page reads them), each night's newest settled send
 * (as `readLastSent` picks it), counted when it isn't confirmed, is over an hour old, no send for the rate is
 * under way, and no newer first upload of the rate covers it. */
const UNCONFIRMED_NIGHTS_SQL = `WITH rate AS (
    SELECT target.id AS target_id, target.property_id, version.binding_generation,
           version.external_property_id, version.external_rate_plan_id, hotel.today
      FROM pms.channex_offer_targets target
      JOIN pms.channel_connections connection
        ON connection.id = target.connection_id AND connection.property_id = target.property_id
       AND connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded')
      JOIN pms.channex_offer_target_versions version
        ON version.target_id = target.id AND version.version = target.active_version
       AND version.binding_generation = connection.binding_generation
       AND version.external_property_id = connection.external_property_id
      JOIN pms.room_types room
        ON room.id = target.room_type_id AND room.property_id = target.property_id AND room.active
      LEFT JOIN hotel_catalog.property_locations location ON location.property_id = target.property_id
     CROSS JOIN LATERAL (
       SELECT (now() AT TIME ZONE COALESCE(location.timezone, 'UTC'))::date AS today) hotel
     WHERE target.sales_state = 'open'
       AND NOT (target.property_id::text = ANY($1::text[]))
       AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
         WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
       AND NOT EXISTS (SELECT 1 FROM pms.channex_offer_ari_deliveries busy
         WHERE busy.target_id = target.id AND busy.state = 'unresolved')
  )
  SELECT rate.property_id::text AS "propertyId", count(*)::int AS nights
    FROM rate
   CROSS JOIN generate_series(0, 364) night(ahead)
    JOIN LATERAL (
      SELECT sent.delivered_at,
             delivery.state = 'reconciled'
               AND delivery.reconciliation_evidence ->> 'completionBasis' = 'finished_task_fifo' AS confirmed
        FROM pms.channex_offer_ari_delivery_dates sent
        JOIN pms.channex_offer_ari_deliveries delivery ON delivery.id = sent.delivery_id
       WHERE sent.binding_generation = rate.binding_generation
         AND sent.external_property_id = rate.external_property_id
         AND sent.external_rate_plan_id = rate.external_rate_plan_id
         AND sent.service_date = rate.today + night.ahead
         AND (delivery.state = 'released' OR (delivery.state = 'reconciled'
           AND delivery.reconciliation_evidence ->> 'completionBasis' IN ('finished_task_fifo', 'unverified')))
       ORDER BY sent.delivered_at DESC LIMIT 1) last ON true
   WHERE NOT last.confirmed AND last.delivered_at < now() - interval '1 hour'
     AND NOT EXISTS (SELECT 1 FROM pms.channex_offer_ari_attempts initial
       WHERE initial.binding_generation = rate.binding_generation
         AND initial.external_property_id = rate.external_property_id
         AND initial.external_rate_plan_id = rate.external_rate_plan_id
         AND initial.created_at > last.delivered_at)
   GROUP BY 1`;

/** One read-only transaction; each statement is bounded, so a slow read can't hold the next run. */
export async function readDeliveryProblems(pool: Pool): Promise<DeliveryProblems> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '20s'");
    const testIds = [[...RESERVED_TEST_CHANNEX_IDS]];
    const hotels = await client.query<{ id: string; name: string | null }>(
      `SELECT DISTINCT connection.property_id::text AS id, property.display_name AS name
         FROM pms.channel_connections connection
         LEFT JOIN hotel_catalog.properties property ON property.id = connection.property_id
        WHERE connection.provider = 'channex' AND connection.connection_status IN ('connected', 'degraded')
          AND NOT (connection.property_id::text = ANY($1::text[]))
          AND NOT (coalesce(connection.external_property_id, '') = ANY($1::text[]))`,
      testIds,
    );
    const stuck = await client.query<{ propertyId: string; count: number; since: Date }>(
      `SELECT property_id::text AS "propertyId", count(*)::int AS count,
              min(CASE WHEN status = 'running' THEN locked_at ELSE run_after END) AS since
         FROM platform.jobs
        WHERE ${PRICE_SYNC_SQL}
          AND ((status = 'pending' AND run_after < now() - interval '1 hour')
            OR (status = 'running' AND locked_at < now() - interval '1 hour'))
        GROUP BY property_id`,
    );
    const nights = await client.query<{ propertyId: string; nights: number }>(
      UNCONFIRMED_NIGHTS_SQL,
      testIds,
    );
    const late = await client.query<{ count: number; since: Date | null }>(
      `SELECT count(*)::int AS count,
              min(CASE WHEN status = 'running' THEN locked_at ELSE run_after END) AS since
         FROM platform.jobs
        WHERE queue_name = $1 AND job_type = ANY($2::text[])
          AND ((status = 'pending' AND run_after < now() - interval '30 minutes')
            OR (status = 'running' AND locked_at < now() - interval '30 minutes'))`,
      [BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES],
    );
    const failed = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM platform.jobs
        WHERE queue_name = $1 AND job_type = ANY($2::text[])
          AND status = 'dead_lettered' AND finished_at > now() - interval '24 hours'`,
      [BOOKING_EMAIL_QUEUE, BOOKING_LIFECYCLE_EMAIL_JOB_TYPES],
    );
    await client.query("COMMIT");
    return {
      channexHotels: hotels.rows.map((row) => row.id),
      names: new Map(hotels.rows.flatMap((row) => (row.name ? [[row.id, row.name]] : []))),
      stuckSyncs: new Map(
        stuck.rows.map((row) => [row.propertyId, { count: row.count, since: row.since }]),
      ),
      unconfirmedNights: new Map(nights.rows.map((row) => [row.propertyId, row.nights])),
      lateEmails: { count: late.rows[0]?.count ?? 0, since: late.rows[0]?.since ?? undefined },
      failedEmails: failed.rows[0]?.count ?? 0,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** One entry per Channex hotel and kind, plus the two booking-email entries; fine ones included, so a fix is seen. */
export function deliveryCheckResults(problems: DeliveryProblems): DeliveryCheckResult[] {
  const hotels = new Set([
    ...problems.channexHotels,
    ...problems.stuckSyncs.keys(),
    ...problems.unconfirmedNights.keys(),
  ]);
  const results: DeliveryCheckResult[] = [];
  for (const id of [...hotels].sort()) {
    const name = `${problems.names.get(id) ?? "Hotel"} (${id})`;
    const stuck = problems.stuckSyncs.get(id);
    results.push({
      key: `${id}:sync_stuck`,
      name,
      kind: "sync_stuck",
      ok: !stuck,
      count: stuck?.count ?? 0,
      since: stuck?.since,
    });
    const nights = problems.unconfirmedNights.get(id) ?? 0;
    results.push({
      key: `${id}:nights_unconfirmed`,
      name,
      kind: "nights_unconfirmed",
      ok: nights === 0,
      count: nights,
    });
  }
  results.push({
    key: "booking_emails:late",
    name: "Booking emails",
    kind: "emails_late",
    ok: problems.lateEmails.count === 0,
    count: problems.lateEmails.count,
    since: problems.lateEmails.since,
  });
  results.push({
    key: "booking_emails:failed",
    name: "Booking emails",
    kind: "emails_failed",
    ok: problems.failedEmails === 0,
    count: problems.failedEmails,
  });
  return results;
}

export const createDeliveryCheckAlertStore = (pool: Pick<Pool, "query">) =>
  createMonitoringAlertStore(pool, { check: "delivery_check", resourceType: "delivery_check" });

const utc = (at: Date | undefined) =>
  at ? ` (oldest since ${at.toISOString().slice(0, 16)}Z)` : "";

function problemText(result: DeliveryCheckResult): string {
  switch (result.kind) {
    case "sync_stuck":
      return `${result.name}: ${result.count} price sync(s) waiting over an hour for the Channex worker${utc(result.since)}. Check that the Channex management worker is running and its log.`;
    case "nights_unconfirmed":
      return `${result.name}: ${result.count} night(s) whose newest price send Channex hasn't confirmed for over an hour. The sync should send them again; check the Channel manager page and the worker log.`;
    case "emails_late":
      return `${result.name}: ${result.count} waiting over 30 minutes to be sent${utc(result.since)}. Check next-api's email delivery and Resend.`;
    case "emails_failed":
      return `${result.name}: ${result.count} failed for good in the last 24 hours (platform.jobs, queue platform.email, status dead_lettered). The guest or hotel didn't get them.`;
  }
}

const FIXED_TEXT: Record<DeliveryCheckKind, string> = {
  sync_stuck: "no price sync waits over an hour any more",
  nights_unconfirmed: "Channex confirmed the newest send of every night",
  emails_late: "no booking email waits over 30 minutes any more",
  emails_failed: "no booking email failed for good in the last 24 hours",
};

/** Emails the database alarms' address once when a problem starts and once when it's fixed, per hotel and kind. */
export function createDeliveryCheckAlert(options: {
  to: string;
  delivery: Parameters<typeof createMonitoringAlert>[0]["delivery"];
  store: MonitoringAlertStore;
  now?: () => Date;
}) {
  return createMonitoringAlert<DeliveryCheckResult>({
    check: "delivery_check",
    to: options.to,
    delivery: options.delivery,
    store: options.store,
    breakAfter: 1,
    outOf: 1,
    fixAfter: 1,
    now: options.now,
    render: ({ broken, fixed }) => {
      const subject =
        broken.length > 0
          ? `Vayada: ${broken.length} delivery problem(s)${fixed.length > 0 ? `, ${fixed.length} fixed` : ""}`
          : `Vayada: ${fixed.length} delivery problem(s) fixed`;
      const lines: string[] = [];
      if (broken.length > 0) {
        lines.push("Started:", ...broken.map((result) => `- ${problemText(result)}`), "");
      }
      if (fixed.length > 0) {
        lines.push(
          "Fixed:",
          ...fixed.map((result) => `- ${result.name}: ${FIXED_TEXT[result.kind]}.`),
          "",
        );
      }
      lines.push(
        "Checked every 15 minutes by next-api (VAY-2720). Runbook: engineering/delivery-check-runbook.md",
      );
      return { subject, text: lines.join("\n") };
    },
  });
}
