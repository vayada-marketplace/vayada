import { createHash } from "node:crypto";
import type pg from "pg";
import type { ProviderWebhookReceiptInput } from "../routes/providerWebhooks.js";

export const CHANNEX_ALERT_EVENTS = new Set([
  "booking_unmapped_room",
  "booking_unmapped_rate",
  "non_acked_booking",
  "sync_error",
  "sync_warning",
  "rate_error",
  "disconnected_channel",
]);

export function alertImpact(raw: Record<string, unknown>) {
  const p = record(raw.payload);
  const safe = (value: unknown) =>
    typeof value === "string" && /^[\p{L}\p{N} ._:/-]{1,100}$/u.test(value) ? value : null;
  const date = (value: unknown) =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
      ? value
      : null;
  return {
    bookingId: safe(p.booking_id),
    revisionId: safe(p.booking_revision_id),
    channelId: safe(p.channel_id),
    channel: safe(p.channel_name ?? p.channel ?? p.ota_name),
    roomTypeId: safe(p.room_type_id),
    ratePlanId: safe(p.rate_plan_id),
    dateFrom: date(p.date_from ?? p.arrival_date),
    dateTo: date(p.date_to ?? p.departure_date),
    errorType: safe(p.error_type),
  };
}

export async function recordChannexAlert(
  client: Pick<pg.PoolClient, "query">,
  input: ProviderWebhookReceiptInput,
  receiptId: string,
) {
  if (input.provider !== "channex" || !CHANNEX_ALERT_EVENTS.has(input.eventType)) return;
  const preview = input.normalizedPreview.payload;
  if (preview.propertyOwnerResolved !== true) return;
  const prior = await client.query(
    "UPDATE pms.channel_operational_alert_occurrences SET deliveries=deliveries+1,last_delivered_at=now() WHERE receipt_id=$1::uuid RETURNING alert_id",
    [receiptId],
  );
  if (prior.rows.length) return;
  const binding = (
    await client.query<{ id: string; generation: string }>(
      `SELECT id::text,binding_generation::text AS generation FROM pms.channel_connections
     WHERE property_id=$1::uuid AND provider='channex' AND external_property_id=$2
     AND connection_status IN ('connected','degraded') FOR SHARE`,
      [preview.propertyId, preview.providerPropertyId],
    )
  ).rows[0];
  if (!binding) return;
  const impact = alertImpact(input.rawPayload);
  const problemKey = createHash("sha256")
    .update(JSON.stringify([input.eventType, impact]))
    .digest("hex");
  const timestamp = input.rawPayload.timestamp;
  const occurredAt =
    typeof timestamp === "string" &&
    Number.isFinite(Date.parse(timestamp)) &&
    Date.parse(timestamp) <= Date.now()
      ? new Date(timestamp)
      : new Date();
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `channex-alert:${binding.id}:${problemKey}`,
  ]);
  const priorIncident = (
    await client.query<{ jobId: string | null }>(
      `SELECT recovery_jobs[1]::text AS "jobId" FROM pms.channel_operational_alerts
       WHERE connection_id=$1::uuid AND binding_generation=$2::uuid AND problem_key=$3 AND resolved_at IS NULL`,
      [binding.id, binding.generation, problemKey],
    )
  ).rows[0];
  if (priorIncident?.jobId) await resolveVerifiedChannexAlert(client, priorIncident.jobId);
  // Late delivery belongs to its already verified incident, not a new recurrence.
  const resolved = (
    await client.query<{ id: string }>(
      `SELECT id::text FROM pms.channel_operational_alerts WHERE connection_id=$1::uuid AND binding_generation=$2::uuid AND problem_key=$3 AND resolved_at >= $4::timestamptz ORDER BY resolved_at LIMIT 1`,
      [binding.id, binding.generation, problemKey, occurredAt],
    )
  ).rows[0];
  // VAY-2744: a new delivery of an open problem undoes "Mark as solved", as in the two raises below: it happened again.
  const alert =
    resolved ??
    (
      await client.query<{ id: string }>(
        `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,problem_key,event_type,impact,first_occurred_at,last_occurred_at)
     VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb,$7,$7)
     ON CONFLICT(connection_id,binding_generation,problem_key) WHERE resolved_at IS NULL DO UPDATE
     SET first_occurred_at=LEAST(pms.channel_operational_alerts.first_occurred_at,EXCLUDED.first_occurred_at),
         last_occurred_at=GREATEST(pms.channel_operational_alerts.last_occurred_at,EXCLUDED.last_occurred_at),
         acknowledged_at=NULL,acknowledged_by=NULL
     RETURNING id::text`,
        [
          preview.propertyId,
          binding.id,
          binding.generation,
          problemKey,
          input.eventType,
          JSON.stringify(impact),
          occurredAt,
        ],
      )
    ).rows[0]!;
  await client.query(
    "INSERT INTO pms.channel_operational_alert_occurrences(receipt_id,alert_id,occurred_at) VALUES($1::uuid,$2::uuid,$3)",
    [receiptId, alert.id, occurredAt],
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * VAY-2108 W1d: alerts our own booking intake raises, never a Channex webhook. "Not imported"
 * means the booking is not in the PMS (recover re-ingests it); "on a closed night" means it landed
 * on nights the hotel does not sell, so the hotel checks it can host the guest. VAY-2622: "cancel
 * unlinked" means the OTA cancelled a booking no PMS booking is linked to (a copy entered by hand
 * would still hold its room); like a closed night, there is nothing to re-import and seeing it closes it.
 */
export const CHANNEX_BOOKING_ALERT_EVENTS = [
  "booking_not_imported",
  "booking_on_closed_night",
  "booking_cancel_unlinked",
  // VAY-2665: an OTA change moved a booking off the room the hotel chose (it no longer fit).
  "booking_room_changed",
] as const;
export type ChannexBookingAlertEvent = (typeof CHANNEX_BOOKING_ALERT_EVENTS)[number];
export type ChannexBookingAlertImpact = ReturnType<typeof alertImpact> & {
  /** The OTA's own reservation code, the one the hotel finds in its extranet. */
  reference: string | null;
  /** The provider's revision timestamp; a newer applied revision of the booking resolves the alert. */
  revisionInsertedAt: string | null;
  /** Closed-night and room-changed alerts: the hotel's own room types, comma-separated. */
  roomTypeNames?: string | null;
};

/**
 * Raises (or refreshes) the open alert for one booking revision. `unbound` when no binding has the
 * provider id; `superseded` when a not-imported revision is older than one the PMS already holds
 * (a dead letter that waited on the connection lock while a newer revision was applied).
 */
export async function raiseChannexBookingAlert(
  client: Pick<pg.PoolClient, "query">,
  input: {
    propertyId: string;
    providerPropertyId: string;
    eventType: ChannexBookingAlertEvent;
    impact: ChannexBookingAlertImpact;
  },
): Promise<"raised" | "superseded" | "unbound"> {
  const binding = (
    await client.query<{ id: string; generation: string }>(
      `SELECT id::text,binding_generation::text AS generation FROM pms.channel_connections
       WHERE property_id=$1::uuid AND provider='channex' AND external_property_id=$2 FOR SHARE`,
      [input.propertyId, input.providerPropertyId],
    )
  ).rows[0];
  if (!binding) return "unbound";
  // A hint job that never loaded its revision knows only the revision id, not its time.
  if (
    input.eventType === "booking_not_imported" &&
    (input.impact.revisionInsertedAt || input.impact.revisionId) &&
    (
      await client.query(
        `SELECT 1 FROM pms.channel_booking_mappings WHERE connection_id=$1::uuid AND external_booking_id=$2
           AND (mapping_metadata->>'providerInsertedAt'>=$3 OR external_revision_id=$5)
         UNION ALL
         SELECT 1 FROM pms.channel_booking_revision_tombstones WHERE connection_id=$1::uuid
           AND binding_generation=$4::uuid AND external_booking_id=$2
           AND (inserted_at>=$3::timestamptz OR authoritative_revision_id=$5)
         LIMIT 1`,
        [
          binding.id,
          input.impact.bookingId,
          input.impact.revisionInsertedAt,
          binding.generation,
          input.impact.revisionId,
        ],
      )
    ).rows.length
  )
    return "superseded";
  const problemKey = createHash("sha256")
    .update(JSON.stringify([input.eventType, input.impact.bookingId, input.impact.revisionId]))
    .digest("hex");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `channex-alert:${binding.id}:${problemKey}`,
  ]);
  await client.query(
    `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,problem_key,event_type,impact,first_occurred_at,last_occurred_at)
     VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb,now(),now())
     ON CONFLICT(connection_id,binding_generation,problem_key) WHERE resolved_at IS NULL DO UPDATE
     SET impact=pms.channel_operational_alerts.impact||jsonb_strip_nulls(EXCLUDED.impact),
         last_occurred_at=EXCLUDED.last_occurred_at,acknowledged_at=NULL,acknowledged_by=NULL`,
    [
      input.propertyId,
      binding.id,
      binding.generation,
      problemKey,
      input.eventType,
      JSON.stringify(input.impact),
    ],
  );
  return "raised";
}

/**
 * A revision of the booking reached the PMS: its earlier alerts of these types no longer apply.
 * Not-imported alerts close on any applied revision; closed-night alerts only when the stay was
 * rewritten or cancelled (an unchanged stay still sits on the closed nights).
 */
export async function resolveSupersededChannexBookingAlerts(
  client: Pick<pg.PoolClient, "query">,
  input: {
    connectionId: string;
    bookingId: string;
    revisionInsertedAt: string;
    eventTypes: readonly ChannexBookingAlertEvent[];
  },
): Promise<void> {
  await client.query(
    `UPDATE pms.channel_operational_alerts SET resolved_at=now()
     WHERE connection_id=$1::uuid AND resolved_at IS NULL AND event_type=ANY($4::text[])
       AND impact->>'bookingId'=$2 AND impact->>'revisionInsertedAt'<=$3`,
    [input.connectionId, input.bookingId, input.revisionInsertedAt, input.eventTypes],
  );
}

/**
 * VAY-2623: Channex kept showing another count than the PMS on nights whose latest send it
 * confirmed: "more" even after the nights were sent again (rooms could be sold twice), "fewer" with
 * no booking on its way into the PMS (one may be missing). One open alert per direction and
 * binding; the drift check closes it once Channex matches again.
 */
export const CHANNEX_AVAILABILITY_DRIFT_EVENT = "availability_drift";
export type ChannexAvailabilityDriftDirection = "more" | "fewer";

export async function raiseChannexAvailabilityDriftAlert(
  client: Pick<pg.PoolClient, "query">,
  input: {
    propertyId: string;
    connectionId: string;
    bindingGeneration: string;
    direction: ChannexAvailabilityDriftDirection;
    /** In night order per room; the alert names the first room and its first to last night. */
    nights: readonly { externalRoomTypeId: string; date: string }[];
  },
): Promise<void> {
  const first = input.nights[0];
  if (!first) return;
  const sameRoom = input.nights.filter(
    (night) => night.externalRoomTypeId === first.externalRoomTypeId,
  );
  const problemKey = createHash("sha256")
    .update(JSON.stringify([CHANNEX_AVAILABILITY_DRIFT_EVENT, input.direction]))
    .digest("hex");
  // dateFrom/dateTo are the first and last wrong night of that room (both included).
  const impact = {
    roomTypeId: first.externalRoomTypeId,
    dateFrom: first.date,
    dateTo: sameRoom.at(-1)!.date,
    errorType: `channex_shows_${input.direction}`,
    nights: input.nights.length,
  };
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `channex-alert:${input.connectionId}:${problemKey}`,
  ]);
  await client.query(
    `INSERT INTO pms.channel_operational_alerts(property_id,connection_id,binding_generation,problem_key,event_type,impact,first_occurred_at,last_occurred_at)
     VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb,now(),now())
     ON CONFLICT(connection_id,binding_generation,problem_key) WHERE resolved_at IS NULL DO UPDATE
     SET impact=EXCLUDED.impact,last_occurred_at=EXCLUDED.last_occurred_at,acknowledged_at=NULL,acknowledged_by=NULL`,
    [
      input.propertyId,
      input.connectionId,
      input.bindingGeneration,
      problemKey,
      CHANNEX_AVAILABILITY_DRIFT_EVENT,
      JSON.stringify(impact),
    ],
  );
}

/**
 * Closes the binding's open drift alerts of the given directions whose first night (room|date) the
 * clean check compared; returns how many closed.
 */
export async function resolveChannexAvailabilityDriftAlerts(
  client: Pick<pg.PoolClient, "query">,
  input: {
    connectionId: string;
    bindingGeneration: string;
    directions: readonly ChannexAvailabilityDriftDirection[];
    comparedNights: readonly string[];
  },
): Promise<number> {
  const result = await client.query(
    `UPDATE pms.channel_operational_alerts SET resolved_at=now()
     WHERE connection_id=$1::uuid AND binding_generation=$2::uuid AND resolved_at IS NULL
       AND event_type=$3 AND impact->>'errorType'=ANY($4::text[])
       AND (impact->>'roomTypeId')||'|'||(impact->>'dateFrom')=ANY($5::text[])`,
    [
      input.connectionId,
      input.bindingGeneration,
      CHANNEX_AVAILABILITY_DRIFT_EVENT,
      input.directions.map((direction) => `channex_shows_${direction}`),
      input.comparedNights,
    ],
  );
  return result.rowCount ?? 0;
}

export type ChannexAlert = {
  id: string;
  eventType: string;
  impact: ReturnType<typeof alertImpact> & Partial<ChannexBookingAlertImpact>;
  firstOccurredAt: string;
  lastOccurredAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  recoveryRound: number;
  stagingRecoveryAvailable?: boolean;
  occurrences: number;
  recovery: {
    status: string;
    verified: boolean;
    attemptsMade: number;
    maxAttempts: number;
    retryAfter: string | null;
  }[];
};

export async function resolveVerifiedChannexAlert(
  client: { query(text: string, values?: unknown[]): Promise<unknown> },
  jobId: string,
): Promise<void> {
  await client.query(
    `UPDATE pms.channel_operational_alerts alert SET resolved_at=now()
     WHERE alert.resolved_at IS NULL AND $1::uuid=ANY(alert.recovery_jobs)
       AND cardinality(alert.recovery_jobs)>0 AND alert.last_occurred_at<=alert.recovery_started_at
       AND EXISTS(SELECT 1 FROM pms.channel_connections connection
         WHERE connection.id=alert.connection_id AND connection.binding_generation=alert.binding_generation)
       AND NOT EXISTS(SELECT 1 FROM unnest(alert.recovery_jobs) AS linked(job_id)
         LEFT JOIN platform.jobs job ON job.id=linked.job_id
         WHERE job.id IS NULL OR job.status<>'succeeded'
           OR job.job_metadata->>'alertRecoveryVerified' IS DISTINCT FROM 'true')`,
    [jobId],
  );
}

export async function listChannexAlerts(
  client: Pick<pg.Pool, "query">,
  propertyId: string,
  staging = false,
): Promise<ChannexAlert[]> {
  const result = await client.query<ChannexAlert>(
    `SELECT alert.id::text, alert.event_type AS "eventType", alert.impact,
    alert.first_occurred_at AS "firstOccurredAt",alert.last_occurred_at AS "lastOccurredAt",
    alert.acknowledged_at AS "acknowledgedAt",COALESCE(alert.resolved_at,recovery_resolution.resolved_at) AS "resolvedAt",alert.recovery_round AS "recoveryRound",
    ($2::boolean AND alert.event_type='non_acked_booking' AND alert.resolved_at IS NULL AND recovery_resolution.resolved_at IS NULL AND EXISTS(
      SELECT 1 FROM platform.jobs j WHERE j.queue_name='pms.channex.webhooks' AND j.job_type='channex.ingest-booking'
        AND j.job_key='alert:'||alert.id::text||':round:'||alert.recovery_round::text AND j.status='pending'
        AND j.job_metadata#>>'{stagingAlertRecovery,alertId}'=alert.id::text
        AND j.job_metadata#>>'{stagingImport,bindingGeneration}'=alert.binding_generation::text
        AND j.payload->>'propertyId'=alert.property_id::text
        AND j.job_metadata#>>'{stagingAlertRecovery,expiresAt}'>to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    )) AS "stagingRecoveryAvailable",
    (SELECT count(*)::int FROM pms.channel_operational_alert_occurrences WHERE alert_id=alert.id) AS occurrences,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('status',job.status,'verified',COALESCE(job.job_metadata->'alertRecoveryVerified','false'::jsonb),'attemptsMade',job.attempts_count,'maxAttempts',job.max_attempts,'retryAfter',CASE WHEN job.status='pending' THEN job.run_after END)) FROM platform.jobs job WHERE job.id=ANY(alert.recovery_jobs)), '[]'::jsonb) AS recovery
    FROM pms.channel_operational_alerts alert JOIN pms.channel_connections connection ON connection.id=alert.connection_id AND connection.binding_generation=alert.binding_generation
    LEFT JOIN LATERAL (
      SELECT max(job.finished_at) AS resolved_at
      FROM unnest(alert.recovery_jobs) AS linked(job_id)
      JOIN platform.jobs job ON job.id=linked.job_id
      WHERE alert.resolved_at IS NULL AND cardinality(alert.recovery_jobs)>0
        AND alert.last_occurred_at<=alert.recovery_started_at
        AND NOT EXISTS(SELECT 1 FROM unnest(alert.recovery_jobs) AS candidate(job_id)
          LEFT JOIN platform.jobs pending ON pending.id=candidate.job_id
          WHERE pending.id IS NULL OR pending.status<>'succeeded'
            OR pending.job_metadata->>'alertRecoveryVerified' IS DISTINCT FROM 'true')
    ) recovery_resolution ON true
    WHERE alert.property_id=$1::uuid ORDER BY COALESCE(alert.resolved_at,recovery_resolution.resolved_at) NULLS FIRST,alert.last_occurred_at DESC LIMIT 100`,
    [propertyId, staging],
  );
  return result.rows;
}

/**
 * VAY-2744: the property's open alerts on its current binding, for the Channel manager page, the PMS dashboard and
 * the bells: not resolved (nor by a verified recovery), not marked as solved (an alert that happens again loses the
 * mark), and not about a stay that is over (`dateTo` before the hotel's `today`). VAY-2749: a booking that was never
 * imported stays listed after its stay, as it is still missing from the PMS. Closest stay first, at most 100.
 * Lighter than listChannexAlerts: no occurrence counts, no staging recovery, and solved rows never take the room.
 */
export async function listOpenChannexAlerts(
  client: Pick<pg.Pool, "query">,
  propertyId: string,
  today: string,
): Promise<ChannexAlert[]> {
  const result = await client.query<ChannexAlert>(
    `SELECT alert.id::text, alert.event_type AS "eventType", alert.impact,
    alert.first_occurred_at AS "firstOccurredAt", alert.last_occurred_at AS "lastOccurredAt",
    alert.acknowledged_at AS "acknowledgedAt", NULL::timestamptz AS "resolvedAt", alert.recovery_round AS "recoveryRound",
    0 AS occurrences,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('status',job.status,'verified',COALESCE(job.job_metadata->'alertRecoveryVerified','false'::jsonb),'attemptsMade',job.attempts_count,'maxAttempts',job.max_attempts,'retryAfter',CASE WHEN job.status='pending' THEN job.run_after END)) FROM platform.jobs job WHERE job.id=ANY(alert.recovery_jobs)), '[]'::jsonb) AS recovery
    FROM pms.channel_operational_alerts alert JOIN pms.channel_connections connection ON connection.id=alert.connection_id AND connection.binding_generation=alert.binding_generation
    WHERE alert.property_id=$1::uuid AND alert.resolved_at IS NULL AND alert.acknowledged_at IS NULL
      AND (alert.event_type='booking_not_imported' OR alert.impact->>'dateTo' IS NULL OR alert.impact->>'dateTo' >= $2)
      AND NOT (cardinality(alert.recovery_jobs)>0 AND alert.last_occurred_at<=alert.recovery_started_at
        AND NOT EXISTS(SELECT 1 FROM unnest(alert.recovery_jobs) AS candidate(job_id)
          LEFT JOIN platform.jobs pending ON pending.id=candidate.job_id
          WHERE pending.id IS NULL OR pending.status<>'succeeded'
            OR pending.job_metadata->>'alertRecoveryVerified' IS DISTINCT FROM 'true'))
    ORDER BY alert.impact->>'dateFrom' NULLS LAST, alert.first_occurred_at, alert.id LIMIT 100`,
    [propertyId, today],
  );
  return result.rows;
}
