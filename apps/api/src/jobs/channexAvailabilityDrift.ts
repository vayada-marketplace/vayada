import { createHash } from "node:crypto";
import type pg from "pg";
import { PMS_INVENTORY_HORIZON_MAX_DAYS, pricingObject } from "@vayada/domain-pms";
import { channexPropertyLocalDate } from "../domains/channexInitialAriDate.js";
import { channexAvailabilityBatchesReadable } from "../domains/channexRoomAvailabilityBatch.js";
import {
  raiseChannexAvailabilityDriftAlert,
  resolveChannexAvailabilityDriftAlerts,
  type ChannexAvailabilityDriftDirection,
} from "../domains/channexOperationalAlerts.js";
import {
  addDays,
  channexCutOffClosedDates,
  readChannexPropertyCutOff,
} from "../integrations/channexPropertyCutOff.js";

/**
 * VAY-2623 (decision of 2026-12-01): the availability drift check. Every 15 minutes, right after an
 * owned hotel's booking-feed pull, one GET reads what Channex shows for the hotel's nights. Only
 * nights whose latest send was confirmed with the count the PMS has now are compared: anything
 * else is the sync's own work.
 *
 * - Channex shows MORE free rooms: rooms could be sold twice. A sync job sends those nights again
 *   (its payload lists them; the coordinator treats them as unsent until a send confirmed after the
 *   job was queued). Logged and audited; an alert only when the same night is still wrong at the
 *   next check, or at once when the last such job failed (then no new job for six hours).
 * - Channex shows FEWER: never sent again (an OTA booking can sit in Channex before the feed pull
 *   brings it here). An alert when the same night is still fewer at the next check.
 *
 * Skipped: nights of an open "not imported" booking alert (the whole hotel when such an alert has
 * no room or dates), the whole hotel while a booking import or a sync job is pending or running,
 * and nights Channex's cut-off has closed (Channex shows them as 0).
 */
export const AVAILABILITY_DRIFT_CHECK_JOB = "channex.check-availability-drift";
export const AVAILABILITY_DRIFT_BUCKET_MS = 15 * 60_000;
/** The most nights one sync job is asked to send again; later ones wait for the next check. */
export const MAX_RESEND_NIGHTS = 2_000;
/**
 * The previous compared check, however many were skipped in between (a long resend keeps the
 * hotel's sync busy for hours); older than this it no longer counts.
 */
const PREVIOUS_CHECK_MAX_AGE = "24 hours";
/** After a resend job of the check failed, no new one for this long: the alert says it instead. */
const RESEND_FAILED_PAUSE = "6 hours";
const MANAGEMENT_QUEUE = "pms.channex.management";
const WEBHOOK_QUEUE = "pms.channex.webhooks";

export type ResendNight = { externalRoomTypeId: string; date: string };

export type AvailabilityDriftJob = {
  id: string;
  propertyId: string;
  providerPropertyId: string;
  bindingGeneration: string;
};

export type AvailabilityDriftResult = {
  skipped?: "not_owned" | "booking_pending" | "sync_pending" | "booking_alert_without_nights";
  /** For a booking or sync skip: when the oldest job the check waits for was queued. */
  waitingSince?: string;
  compared: number;
  more: number;
  fewer: number;
  excluded: number;
  unreadable: number;
  resendJobId?: string;
  /** The check's last resend job failed within RESEND_FAILED_PAUSE: no new one, the alert instead. */
  resendPaused?: boolean;
  alerts?: ChannexAvailabilityDriftDirection[];
  resolved?: number;
  /** The nights this check found wrong, for the next check (room|date keys, capped). */
  drift?: { more: string[]; fewer: string[] };
};

export class AvailabilityDriftFailure extends Error {}

/**
 * The nights a drift-check sync job must send again (payload `resendNights`): [] when the job has
 * none, null when the list is malformed.
 */
export function parseResendNights(value: unknown): ResendNight[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_RESEND_NIGHTS) return null;
  const nights: ResendNight[] = [];
  for (const item of value) {
    if (!pricingObject(item)) return null;
    const keys = Object.keys(item).sort();
    if (keys.length !== 2 || keys[0] !== "date" || keys[1] !== "externalRoomTypeId") return null;
    const { externalRoomTypeId, date } = item;
    if (
      typeof externalRoomTypeId !== "string" ||
      !externalRoomTypeId ||
      externalRoomTypeId.length > 100 ||
      externalRoomTypeId !== externalRoomTypeId.trim() ||
      typeof date !== "string" ||
      !validDate(date)
    )
      return null;
    nights.push({ externalRoomTypeId, date });
  }
  return nights;
}

/** Compares each night's confirmed count with Channex's; unreadable nights are neither. */
export function compareChannexAvailability(
  nights: readonly (ResendNight & { count: number })[],
  channex: Readonly<Record<string, unknown>>,
) {
  const more: ResendNight[] = [],
    fewer: ResendNight[] = [];
  let unreadable = 0;
  for (const night of nights) {
    const dates = Object.hasOwn(channex, night.externalRoomTypeId)
      ? channex[night.externalRoomTypeId]
      : undefined;
    const shown = exactCount(
      pricingObject(dates) && Object.hasOwn(dates, night.date) ? dates[night.date] : undefined,
    );
    if (shown === null) unreadable += 1;
    else if (shown > night.count)
      more.push({ externalRoomTypeId: night.externalRoomTypeId, date: night.date });
    else if (shown < night.count)
      fewer.push({ externalRoomTypeId: night.externalRoomTypeId, date: night.date });
  }
  return { more, fewer, unreadable };
}

/**
 * One hotel's check, on the API login (it reads the sends, alerts and booking jobs, and queues the
 * sync job; the worker login reads none of the alerts or booking jobs).
 */
export async function checkChannexAvailabilityDrift(
  pool: Pick<pg.Pool, "query" | "connect">,
  job: AvailabilityDriftJob,
  deps: { get: (path: string) => Promise<unknown>; now: Date },
): Promise<AvailabilityDriftResult> {
  const empty = { compared: 0, more: 0, fewer: 0, excluded: 0, unreadable: 0 };
  const connection = (
    await pool.query<{ id: string; generation: string }>(
      `SELECT c.id::text,c.binding_generation::text AS generation FROM pms.channel_connections c
       JOIN pms.channel_binding_claims claim ON claim.property_id=c.property_id
         AND claim.provider=c.provider AND claim.external_property_id=c.external_property_id
         AND claim.claim_state='active'
       WHERE c.property_id=$1::uuid AND c.provider='channex' AND c.external_property_id=$2
         AND c.binding_generation::text=$3 AND c.connection_status='connected'`,
      [job.propertyId, job.providerPropertyId, job.bindingGeneration],
    )
  ).rows[0];
  if (!connection) return { ...empty, skipped: "not_owned" };
  // A booking on its way into the PMS, or a sync on its way to Channex, makes the two differ for
  // a while on their own; the next check sees the settled result.
  const busy = (
    await pool.query<{ kind: "booking_pending" | "sync_pending"; since: Date }>(
      `SELECT CASE WHEN queue_name=$2 THEN 'sync_pending' ELSE 'booking_pending' END AS kind,
         min(created_at) AS since
       FROM platform.jobs
       WHERE status IN ('pending','running') AND (property_id=$1::uuid OR payload->>'propertyId'=$1::text)
         AND ((queue_name=$2 AND job_type='channex.sync_ari')
           OR (queue_name=$3 AND job_type IN ('channex.ingest-booking','channex.resync-bookings')))
       GROUP BY 1 ORDER BY 1 LIMIT 1`,
      [job.propertyId, MANAGEMENT_QUEUE, WEBHOOK_QUEUE],
    )
  ).rows[0];
  if (busy)
    return { ...empty, skipped: busy.kind, waitingSince: new Date(busy.since).toISOString() };
  const notImported = (
    await pool.query<{ rooms: string | null; from: string | null; to: string | null }>(
      `SELECT impact->>'roomTypeId' AS rooms,impact->>'dateFrom' AS "from",impact->>'dateTo' AS "to"
       FROM pms.channel_operational_alerts
       WHERE connection_id=$1::uuid AND binding_generation=$2::uuid AND resolved_at IS NULL
         AND event_type='booking_not_imported'`,
      [connection.id, connection.generation],
    )
  ).rows;
  const holds = notImported.map((alert) => ({
    rooms: (alert.rooms ?? "")
      .split(",")
      .map((room) => room.trim())
      .filter(Boolean),
    from: alert.from && validDate(alert.from) ? alert.from : null,
    to: alert.to && validDate(alert.to) ? alert.to : null,
  }));
  if (holds.some((hold) => !hold.rooms.length || !hold.from || !hold.to))
    return { ...empty, skipped: "booking_alert_without_nights" };
  const coverage = (
    await pool.query<{ timeZone: string; through: string }>(
      `SELECT calendar.property_time_zone AS "timeZone",coverage.coverage_through::text AS through
       FROM pms.inventory_materialization_coverage coverage
       JOIN pms.operating_calendar_revisions calendar ON calendar.property_id=coverage.property_id
         AND calendar.calendar_revision=coverage.calendar_revision
       WHERE coverage.property_id=$1::uuid`,
      [job.propertyId],
    )
  ).rows[0];
  const localToday = channexPropertyLocalDate(coverage?.timeZone, deps.now);
  // No materialized calendar: the sync sends nothing either, so there is nothing to compare.
  if (!coverage || !localToday) return empty;
  // The sync's window (the coordinator's availabilityWindow): today and up to 365 more nights,
  // no further than the materialized calendar.
  const horizon = addDays(localToday, PMS_INVENTORY_HORIZON_MAX_DAYS - 1);
  const through = coverage.through < horizon ? coverage.through : horizon;
  // Each Channex room and night's latest send that may have reached Channex, kept when it was
  // confirmed with the count the PMS has now (the rule the sync uses, VAY-2623). VAY-2565: a
  // batched night is a send too, confirmed by its own check after the batch's task ended.
  const batches = await channexAvailabilityBatchesReadable(pool);
  const nights = (
    await pool.query<ResendNight & { count: number }>(
      `SELECT latest.external_room_type_id AS "externalRoomTypeId",latest.service_date::text AS date,
         latest.available_count AS count
       FROM (SELECT DISTINCT ON (send.external_room_type_id,send.service_date) send.*
         FROM (SELECT attempt.id,attempt.state,attempt.mapping_id,attempt.property_id,
             attempt.connection_id,attempt.room_type_id,attempt.external_room_type_id,
             attempt.service_date,attempt.available_count,attempt.created_at,
             EXISTS (SELECT 1 FROM pms.channex_room_availability_reconciliation_attestations attestation
               WHERE attestation.attempt_id=attempt.id) AS confirmed
           FROM pms.channex_room_availability_attempts attempt
           WHERE attempt.state<>'not_sent' AND attempt.property_id=$1::uuid
             AND attempt.connection_id=$2::uuid AND attempt.binding_generation=$3::uuid
             AND attempt.external_property_id=$4
             AND attempt.service_date BETWEEN $5::date AND $6::date${
               batches
                 ? `
           UNION ALL
           SELECT night.delivery_id,delivery.state,night.mapping_id,night.property_id,
             night.connection_id,night.room_type_id,night.external_room_type_id,
             night.service_date,night.available_count,night.created_at,
             delivery.reconciliation_evidence->>'completionBasis'='finished_task_fifo'
               AND EXISTS (SELECT 1 FROM pms.channex_room_availability_delivery_night_checks night_check
                 WHERE night_check.delivery_id=night.delivery_id
                   AND night_check.external_room_type_id=night.external_room_type_id
                   AND night_check.service_date=night.service_date
                   AND night_check.outcome='confirmed'
                   AND night_check.observed_count=night.available_count)
           FROM pms.channex_room_availability_delivery_nights night
           JOIN pms.channex_room_availability_deliveries delivery ON delivery.id=night.delivery_id
           WHERE delivery.state<>'released' AND night.property_id=$1::uuid
             AND night.connection_id=$2::uuid AND night.binding_generation=$3::uuid
             AND night.external_property_id=$4
             AND night.service_date BETWEEN $5::date AND $6::date`
                 : ""
             }) send
         ORDER BY send.external_room_type_id,send.service_date,send.created_at DESC,
           send.id DESC) latest
       JOIN pms.channel_room_type_mappings mapping ON mapping.id=latest.mapping_id
         AND mapping.property_id=latest.property_id AND mapping.connection_id=latest.connection_id
         AND mapping.room_type_id=latest.room_type_id
         AND mapping.external_room_type_id=latest.external_room_type_id AND mapping.status='active'
       -- The rooms the sync sends (its mapped step): active and not closed.
       JOIN pms.room_types room ON room.id=mapping.room_type_id
         AND room.property_id=mapping.property_id AND room.active
       JOIN pms.inventory_days inventory ON inventory.property_id=latest.property_id
         AND inventory.room_type_id=latest.room_type_id AND inventory.stay_date=latest.service_date
       WHERE latest.state='reconciled' AND latest.confirmed
         AND inventory.available_count=latest.available_count
         AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closed
           WHERE closed.property_id=room.property_id AND closed.room_type_id=room.id)
       ORDER BY 1,2`,
      [
        job.propertyId,
        connection.id,
        connection.generation,
        job.providerPropertyId,
        localToday,
        through,
      ],
    )
  ).rows;
  if (!nights.length) return empty;
  // Nights Channex's cut-off has closed show 0 there and ignore every update until they pass.
  const cutOff = await readChannexPropertyCutOff(job.providerPropertyId, (_method, path) =>
    deps.get(path),
  ).catch(() => {
    throw new AvailabilityDriftFailure("cut_off_unavailable");
  });
  const closedThrough = channexCutOffClosedDates(cutOff, deps.now)?.through ?? null;
  const compared = nights.filter(
    (night) =>
      (closedThrough === null || night.date > closedThrough) &&
      !holds.some(
        (hold) =>
          hold.rooms.includes(night.externalRoomTypeId) &&
          night.date >= hold.from! &&
          (night.date < hold.to! || night.date === hold.from),
      ),
  );
  const excluded = nights.length - compared.length;
  if (!compared.length) return { ...empty, excluded };
  const query = new URLSearchParams({
    "filter[property_id]": job.providerPropertyId,
    "filter[date][gte]": compared.reduce(
      (first, night) => (night.date < first ? night.date : first),
      compared[0]!.date,
    ),
    "filter[date][lte]": compared.reduce(
      (last, night) => (night.date > last ? night.date : last),
      compared[0]!.date,
    ),
  });
  const { more, fewer, unreadable } = compareChannexAvailability(
    compared,
    availabilityData(await deps.get(`/api/v1/availability?${query}`)),
  );
  const previous = (
    await pool.query<{ more: unknown; fewer: unknown }>(
      `SELECT job_metadata#>'{drift,more}' AS more,job_metadata#>'{drift,fewer}' AS fewer
       FROM platform.jobs
       WHERE queue_name=$1 AND job_type=$2 AND property_id=$3::uuid AND id<>$4::uuid
         AND status='succeeded' AND payload->>'bindingGeneration'=$5
         AND jsonb_typeof(job_metadata->'drift')='object'
         AND finished_at>now()-interval '${PREVIOUS_CHECK_MAX_AGE}'
       ORDER BY finished_at DESC LIMIT 1`,
      [WEBHOOK_QUEUE, AVAILABILITY_DRIFT_CHECK_JOB, job.propertyId, job.id, connection.generation],
    )
  ).rows[0];
  const before = (value: unknown) =>
    new Set(Array.isArray(value) ? value.filter((key) => typeof key === "string") : []);
  // The sync job queued after the last check has run (no sync job is pending or running), so a
  // night still more is one Channex did not take; a night still fewer has no booking on its way.
  const repeated = {
    more: more.filter((night) => before(previous?.more).has(key(night))),
    fewer: fewer.filter((night) => before(previous?.fewer).has(key(night))),
  };
  // A resend job of this check that failed (the hotel's sync can't finish) is not queued again
  // every 15 minutes: the nights alert at once, and one more try waits out the pause.
  const resendFailed =
    more.length > 0 &&
    (
      await pool.query(
        `SELECT 1 FROM (SELECT status FROM platform.jobs
           WHERE queue_name=$1 AND job_type='channex.sync_ari' AND property_id=$2::uuid
             AND job_metadata->>'source'='channex-availability-drift'
             AND created_at>now()-interval '${RESEND_FAILED_PAUSE}'
           ORDER BY created_at DESC LIMIT 1) last
         WHERE last.status IN ('failed','dead_lettered')`,
        [MANAGEMENT_QUEUE, job.propertyId],
      )
    ).rows.length > 0;
  if (resendFailed) repeated.more = more;
  const result: AvailabilityDriftResult = {
    compared: compared.length,
    more: more.length,
    fewer: fewer.length,
    excluded,
    unreadable,
    drift: {
      more: more.slice(0, MAX_RESEND_NIGHTS).map(key),
      fewer: fewer.slice(0, MAX_RESEND_NIGHTS).map(key),
    },
  };
  if (resendFailed) result.resendPaused = true;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (more.length && !resendFailed) {
      const resend = more.slice(0, MAX_RESEND_NIGHTS);
      const queued = (
        await client.query<{ id: string }>(
          `INSERT INTO platform.jobs(job_key,queue_name,job_type,max_attempts,tenant_scope,
             property_id,resource_product,resource_type,resource_id,payload,job_metadata)
           VALUES('channex.drift:'||$1||':'||$2,$3,'channex.sync_ari',5,'property',$1::uuid,'pms',
             'channex_connection',$1::text,
             jsonb_build_object('commandId',gen_random_uuid(),'idempotencyKey','drift:'||$1||':'||$2,
               'operationType','sync_ari','resendNights',$4::jsonb),
             jsonb_build_object('source','channex-availability-drift','driftCheckJobId',$2::text))
           ON CONFLICT (queue_name,job_key) DO NOTHING RETURNING id::text`,
          [job.propertyId, job.id, MANAGEMENT_QUEUE, JSON.stringify(resend)],
        )
      ).rows[0];
      if (queued) {
        result.resendJobId = queued.id;
        await audit(client, job, "channex.availability_drift.resend_queued", {
          nights: resend.length,
          firstDate: resend[0]!.date,
          lastDate: resend.at(-1)!.date,
          resendJobId: queued.id,
        });
      }
    }
    const raised: ChannexAvailabilityDriftDirection[] = [];
    for (const direction of ["more", "fewer"] as const) {
      const wrong = repeated[direction];
      if (!wrong.length) continue;
      await raiseChannexAvailabilityDriftAlert(client, {
        propertyId: job.propertyId,
        connectionId: connection.id,
        bindingGeneration: connection.generation,
        direction,
        nights: wrong,
      });
      await audit(client, job, "channex.availability_drift.alert_raised", {
        direction,
        nights: wrong.length,
        firstDate: wrong[0]!.date,
      });
      raised.push(direction);
    }
    if (raised.length) result.alerts = raised;
    // A clean direction closes its alert, when the alert's own night was compared this time (a
    // night this check left out says nothing).
    const clean = (["more", "fewer"] as const).filter((direction) => !result[direction]);
    if (clean.length)
      result.resolved = await resolveChannexAvailabilityDriftAlerts(client, {
        connectionId: connection.id,
        bindingGeneration: connection.generation,
        directions: clean,
        comparedNights: compared.map(key),
      });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return result;
}

function key(night: ResendNight) {
  return `${night.externalRoomTypeId}|${night.date}`;
}

async function audit(
  client: Pick<pg.PoolClient, "query">,
  job: AvailabilityDriftJob,
  action: string,
  details: Record<string, unknown>,
) {
  // No job_id: the drift-check job is pruned after two days, and an audit row's job reference has
  // no ON DELETE rule. The check's id stays in the payload.
  await client.query(
    `INSERT INTO platform.product_audit_events(audit_key,product,action,occurred_at,tenant_scope,
       property_id,actor_type,target_resource_product,target_resource_type,target_resource_id,
       redacted_payload,retention_class,privacy_scope)
     VALUES($1,'pms',$2,now(),'property',$3::uuid,'system','pms','channex_connection',$4::text,
       $5::jsonb,'provider_receipt','restricted')
     ON CONFLICT (product,audit_key) DO NOTHING`,
    [
      `${action}:${job.id}:${createHash("sha256").update(JSON.stringify(details)).digest("hex").slice(0, 16)}`,
      action,
      job.propertyId,
      job.propertyId,
      JSON.stringify({ propertyId: job.propertyId, driftCheckJobId: job.id, ...details }),
    ],
  );
}

function availabilityData(response: unknown) {
  if (
    !pricingObject(response) ||
    Object.hasOwn(response, "errors") ||
    Object.hasOwn(response, "warnings") ||
    !pricingObject(response.data) ||
    (response.meta !== undefined &&
      (!pricingObject(response.meta) ||
        (response.meta.warnings !== undefined &&
          (!Array.isArray(response.meta.warnings) || response.meta.warnings.length !== 0))))
  )
    throw new AvailabilityDriftFailure("availability_unreadable");
  return response.data;
}

function exactCount(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}
