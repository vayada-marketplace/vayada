import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { readChannexAriResponse } from "../integrations/channexAriReceipt.js";
import { observeChannexAvailabilityBatchTaskEnd } from "../integrations/channexAriTaskReadback.js";
import { observeChannexAvailabilityRange } from "../integrations/channexAvailabilityReadback.js";
import type { ChannexPricingJobLeaseInput } from "../jobs/pmsChannexPricingJobLease.js";
import { lockChannexPricingPropertyAuthority } from "./channexPricingPropertyAuthority.js";
import { boundedProviderCall } from "./channexRoomAvailabilityEvidence.js";
import { lockPmsInventoryMutationScope } from "./pmsInventoryMutationLock.js";

/**
 * VAY-2565 (decision 210): batched Channex room availability. One POST carries up to 100 values for
 * one hotel (all its Channex rooms, equal neighbouring nights merged into date ranges). Each night
 * is recorded before the POST (0560) and checked on its own afterwards, from one read over the
 * batch's dates once Channex has finished the batch's task. A hotel has at most one open batch, and
 * a batch whose answer was lost blocks the next one until it is settled.
 */
export const CHANNEX_AVAILABILITY_BATCH_VALUE_LIMIT = 100;
/** A batch's nights are recorded, read back and checked row by row (under the worker's row
 * security): bounded so each step stays well inside its statement limit. */
export const CHANNEX_AVAILABILITY_BATCH_NIGHT_LIMIT = 400;

export type ChannexAvailabilityBatchNight = Readonly<{
  mappingId: string;
  roomTypeId: string;
  externalRoomTypeId: string;
  date: string;
  count: number;
}>;

type Value = {
  property_id: string;
  room_type_id: string;
  date_from: string;
  date_to: string;
  availability: number;
};

/**
 * The batch for these nights: the earliest nights first across all rooms (so tonight never waits
 * behind next year), each room's neighbouring nights with the same count merged into one date
 * range, up to 100 values and 400 nights. Returns the request and the nights it sends.
 */
export function channexAvailabilityBatchValues(
  externalPropertyId: string,
  nights: readonly ChannexAvailabilityBatchNight[],
  limits: Readonly<{ values?: number; nights?: number }> = {},
) {
  const valueLimit = limits.values ?? CHANNEX_AVAILABILITY_BATCH_VALUE_LIMIT;
  const nightLimit = limits.nights ?? CHANNEX_AVAILABILITY_BATCH_NIGHT_LIMIT;
  const ordered = [...nights].sort(
    (a, b) =>
      compare(a.date, b.date) ||
      compare(a.externalRoomTypeId, b.externalRoomTypeId) ||
      compare(a.roomTypeId, b.roomTypeId),
  );
  const values: Value[] = [];
  const lastOfRoom = new Map<string, Value>();
  const sent: ChannexAvailabilityBatchNight[] = [];
  for (const night of ordered) {
    if (sent.length >= nightLimit) break;
    const last = lastOfRoom.get(night.externalRoomTypeId);
    if (last && last.availability === night.count && nextDay(last.date_to) === night.date) {
      last.date_to = night.date;
    } else {
      if (values.length >= valueLimit) break;
      const value = {
        property_id: externalPropertyId,
        room_type_id: night.externalRoomTypeId,
        date_from: night.date,
        date_to: night.date,
        availability: night.count,
      };
      values.push(value);
      lastOfRoom.set(night.externalRoomTypeId, value);
    }
    sent.push(night);
  }
  values.sort(
    (a, b) => compare(a.room_type_id, b.room_type_id) || compare(a.date_from, b.date_from),
  );
  sent.sort(
    (a, b) => compare(a.externalRoomTypeId, b.externalRoomTypeId) || compare(a.date, b.date),
  );
  return { request: { values }, nights: sent };
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Records one batch for the leased sync job and returns its single-use send capability. The
 * selected nights are read again under the hotel's inventory lock in the same transaction, and the
 * batch sends the counts the PMS has when it is recorded (a booking may have landed since the
 * selection); a night changed after that is sent again, because only a confirmed send of the
 * current count covers a night.
 */
export async function prepareChannexRoomAvailabilityBatchDispatch(
  pool: Pool,
  input: ChannexPricingJobLeaseInput,
  externalPropertyId: string,
  selected: readonly ChannexAvailabilityBatchNight[],
) {
  const lease = { ...input };
  if (!selected.length) return unavailable("availability_batch_empty");
  let request: ReturnType<typeof channexAvailabilityBatchValues>["request"] = { values: [] };
  let nights: readonly ChannexAvailabilityBatchNight[] = [];
  const claimed = await inTransaction(pool, "15s", async (client) => {
    const authority = await lockChannexPricingPropertyAuthority(client, lease);
    if (
      authority.kind !== "authorized" ||
      authority.lease.operationType !== "sync_ari" ||
      authority.externalPropertyId !== externalPropertyId
    )
      return unavailable("availability_batch_authority_unavailable");
    await lockPmsInventoryMutationScope(client, authority.lease.propertyId);
    const jobAttempt = (
      await client.query<{ id: string }>(
        `SELECT a.id::text AS id FROM platform.jobs j
         JOIN platform.job_attempts a ON a.job_id=j.id AND a.attempt_number=j.attempts_count
           AND a.worker_id=j.locked_by
         WHERE j.id=$1::uuid AND j.locked_by=$2`,
        [lease.jobId, lease.workerId],
      )
    ).rows[0];
    if (!jobAttempt) return unavailable("availability_batch_authority_unavailable");
    // The selected nights' counts now, for the hotel's active mappings (selection order kept).
    const current = (
      await client.query<{ count: number }>(
        `SELECT day.available_count AS count
         FROM jsonb_to_recordset($3::jsonb)
           AS night(ord int,"mappingId" uuid,"roomTypeId" uuid,date date)
         LEFT JOIN pms.channel_room_type_mappings mapping ON mapping.id=night."mappingId"
           AND mapping.property_id=$1::uuid AND mapping.connection_id=$2::uuid
           AND mapping.room_type_id=night."roomTypeId" AND mapping.status='active'
         LEFT JOIN pms.inventory_days day ON mapping.id IS NOT NULL AND day.property_id=$1::uuid
           AND day.room_type_id=night."roomTypeId" AND day.stay_date=night.date
         ORDER BY night.ord`,
        [
          authority.lease.propertyId,
          authority.connectionId,
          JSON.stringify(
            selected.map(({ mappingId, roomTypeId, date }, ord) => ({
              ord,
              mappingId,
              roomTypeId,
              date,
            })),
          ),
        ],
      )
    ).rows;
    if (
      current.length !== selected.length ||
      current.some((row) => !Number.isSafeInteger(row.count) || row.count < 0)
    )
      // A mapping or night gone since the selection: the next attempt selects again.
      throw new Error("availability_batch_night_unavailable");
    ({ request, nights } = channexAvailabilityBatchValues(
      externalPropertyId,
      selected.map((night, index) => ({ ...night, count: current[index]!.count })),
    ));
    const delivery = (
      await client.query<{ id: string }>(
        `INSERT INTO pms.channex_room_availability_deliveries(job_attempt_id,worker_id,request_body)
         VALUES($1::uuid,$2,$3::jsonb) RETURNING id::text AS id`,
        [jobAttempt.id, lease.workerId, JSON.stringify(request)],
      )
    ).rows[0]!;
    // Each night with the PMS inventory it was taken from, only while that still has the count
    // the batch sends; the 0560 guard ties every night to the request's values.
    const recorded = await client.query(
      `INSERT INTO pms.channex_room_availability_delivery_nights
         (delivery_id,mapping_id,service_date,available_count,inventory_evidence,
          inventory_evidence_sha256)
       SELECT $1::uuid,night."mappingId",night.date,night.count,to_jsonb(day),
         encode(sha256(convert_to(to_jsonb(day)::text,'UTF8')),'hex')
       FROM jsonb_to_recordset($4::jsonb) AS night("mappingId" uuid,"roomTypeId" uuid,date date,count int)
       JOIN pms.inventory_days day ON day.property_id=$2::uuid
         AND day.room_type_id=night."roomTypeId" AND day.stay_date=night.date
         AND day.available_count=night.count
       JOIN pms.channel_room_type_mappings mapping ON mapping.id=night."mappingId"
         AND mapping.property_id=$2::uuid AND mapping.connection_id=$3::uuid
         AND mapping.room_type_id=night."roomTypeId" AND mapping.status='active'`,
      [
        delivery.id,
        authority.lease.propertyId,
        authority.connectionId,
        JSON.stringify(
          nights.map(({ mappingId, roomTypeId, date, count }) => ({
            mappingId,
            roomTypeId,
            date,
            count,
          })),
        ),
      ],
    );
    if (recorded.rowCount !== nights.length)
      throw new Error("availability_batch_night_unavailable");
    const final = await lockChannexPricingPropertyAuthority(client, lease);
    if (final.kind !== "authorized" || final.connectionId !== authority.connectionId)
      return unavailable("availability_batch_authority_unavailable");
    return {
      kind: "availability_batch_claimed" as const,
      deliveryId: delivery.id,
      jobAttemptId: jobAttempt.id,
      propertyId: authority.lease.propertyId,
      connectionId: authority.connectionId,
    };
  });
  if (claimed.kind !== "availability_batch_claimed") return claimed;
  let used = false;
  return {
    kind: "prepared" as const,
    batch: true as const,
    attemptId: claimed.deliveryId,
    nightCount: nights.length,
    valueCount: request.values.length,
    async dispatch(
      post: (
        request: Readonly<{ method: "POST"; path: "/api/v1/availability"; body: unknown }>,
        signal: AbortSignal,
      ) => Promise<Response>,
    ) {
      if (used) return unavailable("dispatch_already_used");
      used = true;
      let response: Response | null = null;
      try {
        response = await boundedCall((signal) =>
          post(
            { method: "POST", path: "/api/v1/availability", body: structuredClone(request) },
            signal,
          ),
        );
      } catch {
        // Once POST starts, any error is an ambiguous provider mutation.
      }
      const persist = await prepareReceipt(
        pool,
        {
          receiptId: randomUUID(),
          deliveryId: claimed.deliveryId,
          jobAttemptId: claimed.jobAttemptId,
          workerId: lease.workerId,
          propertyId: claimed.propertyId,
          connectionId: claimed.connectionId,
        },
        response,
      );
      try {
        await persist();
        return { kind: "retained" as const, attemptId: claimed.deliveryId };
      } catch {
        return { kind: "receipt_pending" as const, attemptId: claimed.deliveryId, persist };
      }
    },
  };
}

type OpenDelivery = {
  id: string;
  externalPropertyId: string;
  request: unknown;
  receiptId: string | null;
  receiptOutcome: string | null;
  httpStatus: number | null;
  taskIds: string[];
  accepted: boolean;
  ambiguous: boolean;
  settled: boolean;
  /** VAY-2565: Channex answered 429 and the sending job still waits this long (Retry-After). */
  rateLimitedMs: number | null;
};

/**
 * Settles the hotel's open batch, if any, from the current lease (never caller IDs):
 * - Channex accepted it (HTTP 200 with its task, warnings or not): once the task has ended, one
 *   read over the batch's dates checks every night; "confirmed" only with the count it was sent
 *   with. Nights not confirmed stay uncovered and go out again in a later batch.
 * - The answer was lost (no receipt, no answer, a server-side failure, or a 2xx we couldn't read):
 *   after the same settle window single-night sends use, so the lost request can no longer land
 *   after the next batch. Its nights are unconfirmed and go out again (values are absolute).
 * - A definite refusal (another 4xx, or a 200 without a task): Channex applied nothing, so the
 *   batch is settled as refused (left open it would block every later send of the hotel) and the
 *   job stops without a retry, so someone looks at it.
 * - A night Channex still shows otherwise after the same count was already sent and checked in
 *   this job: the batch is settled with its checks and the job stops (it retries a few times,
 *   then dead-letters), where resending would loop (a value Channex keeps dropping, or a longer
 *   cut-off closure than the sync skips). Single-night sends stop on such a mismatch too.
 * Before the platform grants the worker these tables it cannot have written a batch, and nothing
 * is read.
 */
export async function reconcilePendingChannexRoomAvailabilityBatch(
  pool: Pool,
  input: ChannexPricingJobLeaseInput,
  get: (path: string, signal: AbortSignal) => Promise<unknown>,
) {
  const lease = { ...input };
  const read = await inTransaction(pool, "5s", async (client) => {
    if (!(await channexAvailabilityBatchesReadable(client))) return { kind: "no_batches" as const };
    const authority = await lockChannexPricingPropertyAuthority(client, lease);
    if (
      authority.kind !== "authorized" ||
      (authority.lease.operationType !== "sync_ari" && !authority.lease.publishedOfferProvisioning)
    )
      return unavailable("availability_authority_unavailable");
    const open = (
      await client.query<OpenDelivery>(
        `SELECT d.id::text AS id,d.external_property_id AS "externalPropertyId",
           d.request_body AS request,r.id::text AS "receiptId",r.outcome AS "receiptOutcome",
           r.http_status AS "httpStatus",COALESCE(r.task_ids::text[],'{}') AS "taskIds",
           COALESCE(r.outcome='complete_json' AND r.http_status=200
             AND cardinality(r.task_ids) BETWEEN 1 AND 100
             AND cardinality(r.task_ids)=(SELECT count(DISTINCT task) FROM unnest(r.task_ids) task),
             false) AS accepted,
           (r.id IS NULL OR r.outcome IN ('transport_error','body_interrupted')
             OR r.http_status IN (408,425,429) OR r.http_status>=500
             OR (r.http_status BETWEEN 200 AND 299 AND (r.outcome IN ('invalid_json','body_limit')
               OR r.warning_reason IN ('invalid_tasks','invalid_meta','invalid_warnings'))))
             AS ambiguous,
           -- As single-night sends (VAY-2352): the POST ends by its 15 s deadline. With a receipt,
           -- or once the sending job attempt has ended, 10 s more lets a request Channex was still
           -- taking in land first; without either, the job's 5-minute lease bounds the send.
           -- VAY-2565: a batch Channex answered 429 also waits while its job waits out Channex's
           -- Retry-After, so no other job of the hotel sends before Channex takes requests again.
           CASE WHEN r.id IS NOT NULL THEN r.captured_at<=clock_timestamp()-interval '10 seconds'
               AND (r.http_status IS DISTINCT FROM 429 OR waiting.id IS NULL)
             ELSE d.created_at<=clock_timestamp()-interval '5 minutes'
               OR sender.finished_at<=clock_timestamp()-interval '10 seconds' END AS settled,
           -- The wait left, on the database clock (the same one run_after is compared with).
           CASE WHEN r.http_status=429 AND waiting.id IS NOT NULL
             THEN ceil(extract(epoch FROM waiting.run_after-clock_timestamp())*1000)::float8
           END AS "rateLimitedMs"
         FROM pms.channex_room_availability_deliveries d
         LEFT JOIN pms.channex_room_availability_delivery_receipts r ON r.delivery_id=d.id
         LEFT JOIN platform.job_attempts sender ON sender.id=d.job_attempt_id
         LEFT JOIN platform.jobs waiting ON waiting.id=sender.job_id AND waiting.status='pending'
           AND waiting.run_after>clock_timestamp()
         WHERE d.property_id=$1 AND d.state='unresolved'
         ORDER BY d.created_at,d.id LIMIT 2`,
        [authority.lease.propertyId],
      )
    ).rows;
    if (open.length > 1) return unavailable("availability_batch_conflict");
    if (!open.length) return { kind: "no_batches" as const };
    const nights = (
      await client.query<{ externalRoomTypeId: string; date: string; count: number }>(
        `SELECT external_room_type_id AS "externalRoomTypeId",service_date::text AS date,
           available_count AS count
         FROM pms.channex_room_availability_delivery_nights WHERE delivery_id=$1::uuid
         ORDER BY external_room_type_id COLLATE "C",service_date`,
        [open[0]!.id],
      )
    ).rows;
    return {
      kind: "open" as const,
      propertyId: authority.lease.propertyId,
      delivery: open[0]!,
      nights,
    };
  });
  if (read.kind === "no_batches")
    return { kind: "pending_availability_reconciled" as const, count: 0 };
  if (read.kind !== "open") return read;
  const { delivery, nights } = read;
  if (!delivery.accepted && !delivery.ambiguous) {
    const refused = await settle(pool, lease, read.propertyId, delivery.id, [], {
      schemaVersion: 1,
      resolution: "refused",
      originalReceiptId: delivery.receiptId,
      receiptOutcome: delivery.receiptOutcome,
      httpStatus: delivery.httpStatus,
      nightCount: nights.length,
    });
    return refused.kind === "pending_availability_reconciled"
      ? unavailable("availability_batch_refused")
      : refused;
  }
  if (!delivery.accepted) {
    if (!delivery.settled)
      return delivery.rateLimitedMs === null
        ? unavailable("availability_send_settling")
        : { ...unavailable("availability_rate_limited"), retryAfterMs: delivery.rateLimitedMs };
    return settle(pool, lease, read.propertyId, delivery.id, [], {
      schemaVersion: 1,
      resolution: "answer_lost",
      originalReceiptId: delivery.receiptId,
      receiptOutcome: delivery.receiptOutcome,
      httpStatus: delivery.httpStatus,
      nightCount: nights.length,
    });
  }
  if (!nights.length) return unavailable("availability_batch_nights_unavailable");
  const from = nights.reduce((first, night) => (night.date < first ? night.date : first), "9999");
  const through = nights.reduce((last, night) => (night.date > last ? night.date : last), "");
  // A task still running throws ChannexAriTaskPendingError and a failed read
  // ChannexReadUnavailableError; the sync waits for either (VAY-2622, VAY-2626).
  const observed = await boundedProviderCall(async (signal) => {
    const read = (_method: "GET", path: string) => {
      signal.throwIfAborted();
      return get(path, signal);
    };
    const tasks = [];
    for (const taskId of delivery.taskIds)
      tasks.push(
        await observeChannexAvailabilityBatchTaskEnd(
          { taskId, externalPropertyId: delivery.externalPropertyId, request: delivery.request },
          read,
        ),
      );
    const count = await observeChannexAvailabilityRange(
      delivery.externalPropertyId,
      from,
      through,
      read,
    );
    return { tasks, count };
  });
  const checks = nights.map((night) => {
    const count = observed.count(night.externalRoomTypeId, night.date);
    return {
      externalRoomTypeId: night.externalRoomTypeId,
      date: night.date,
      outcome: count === night.count ? ("confirmed" as const) : ("mismatched" as const),
      observed: count,
    };
  });
  const observationsSha256 = hash({ tasks: observed.tasks, checks });
  const confirmed = checks.filter((check) => check.outcome === "confirmed").length;
  const settled = await settle(pool, lease, read.propertyId, delivery.id, checks, {
    schemaVersion: 1,
    completionBasis: "finished_task_fifo",
    originalReceiptId: delivery.receiptId,
    taskCount: observed.tasks.length,
    tasksSucceeded: observed.tasks.every((task) => task.success === true),
    nightCount: checks.length,
    confirmedCount: confirmed,
    mismatchedCount: checks.length - confirmed,
    observationsSha256,
  });
  return settled.kind === "pending_availability_reconciled" && settled.repeatedMismatches
    ? unavailable("availability_batch_mismatch_repeated")
    : settled;
}

async function settle(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  propertyId: string,
  deliveryId: string,
  checks: ReadonlyArray<{
    externalRoomTypeId: string;
    date: string;
    outcome: "confirmed" | "mismatched";
    observed: number | null;
  }>,
  evidence: Record<string, unknown>,
) {
  const saved = await inTransaction(pool, "15s", async (client) => {
    const authority = await lockChannexPricingPropertyAuthority(client, lease);
    if (authority.kind !== "authorized" || authority.lease.propertyId !== propertyId)
      return unavailable("availability_authority_unavailable");
    const locked = await client.query(
      `SELECT id FROM pms.channex_room_availability_deliveries
       WHERE id=$1::uuid AND property_id=$2::uuid AND state='unresolved' FOR UPDATE NOWAIT`,
      [deliveryId, propertyId],
    );
    // Settled meanwhile (another attempt of the same job): nothing left to do.
    if (!locked.rowCount) return { kind: "settled" as const, repeatedMismatches: 0 };
    // Nights this job already sent with the same count and saw Channex show otherwise.
    const mismatched = checks.filter((check) => check.outcome === "mismatched");
    const repeatedMismatches = mismatched.length
      ? ((
          await client.query<{ repeated: number }>(
            `SELECT count(*)::int AS repeated
             FROM jsonb_to_recordset($4::jsonb) AS m("externalRoomTypeId" text,date date)
             JOIN pms.channex_room_availability_delivery_nights now_sent
               ON now_sent.delivery_id=$1::uuid
              AND now_sent.external_room_type_id=m."externalRoomTypeId"
              AND now_sent.service_date=m.date
             WHERE EXISTS (SELECT 1
               FROM pms.channex_room_availability_delivery_night_checks earlier
               JOIN pms.channex_room_availability_delivery_nights sent
                 ON sent.delivery_id=earlier.delivery_id
                AND sent.external_room_type_id=earlier.external_room_type_id
                AND sent.service_date=earlier.service_date
               JOIN pms.channex_room_availability_deliveries delivery
                 ON delivery.id=earlier.delivery_id
               WHERE delivery.property_id=$2::uuid AND delivery.id<>$1::uuid
                 AND delivery.created_at>=(SELECT created_at FROM platform.jobs WHERE id=$3::uuid)
                 AND earlier.outcome='mismatched'
                 AND earlier.external_room_type_id=m."externalRoomTypeId"
                 AND earlier.service_date=m.date
                 AND sent.available_count=now_sent.available_count)`,
            [deliveryId, propertyId, lease.jobId, JSON.stringify(mismatched)],
          )
        ).rows[0]?.repeated ?? 0)
      : 0;
    if (checks.length)
      await client.query(
        `INSERT INTO pms.channex_room_availability_delivery_night_checks
           (delivery_id,external_room_type_id,service_date,outcome,observed_count,observations_sha256)
         SELECT $1::uuid,c."externalRoomTypeId",c.date,c.outcome,c.observed,$3
         FROM jsonb_to_recordset($2::jsonb)
           AS c("externalRoomTypeId" text,date date,outcome text,observed int)`,
        [deliveryId, JSON.stringify(checks), evidence.observationsSha256],
      );
    await client.query(
      `UPDATE pms.channex_room_availability_deliveries
       SET state='reconciled',reconciliation_evidence=$2::jsonb
       WHERE id=$1::uuid AND state='unresolved'`,
      [deliveryId, JSON.stringify(evidence)],
    );
    return { kind: "settled" as const, repeatedMismatches };
  });
  return saved.kind === "settled"
    ? {
        kind: "pending_availability_reconciled" as const,
        count: 1,
        repeatedMismatches: saved.repeatedMismatches,
      }
    : saved;
}

/**
 * Whether this login reads the batch tables: the worker only after the platform's grant (which
 * follows 0561). Until then no batch can exist, and nothing reads them.
 */
export async function channexAvailabilityBatchesReadable(client: {
  query(text: string): Promise<{ rows: Array<{ readable?: unknown }> }>;
}) {
  return (
    // to_regclass: false, not an error, on a database without 0560.
    (
      await client.query(
        `SELECT COALESCE(
           has_table_privilege(to_regclass('pms.channex_room_availability_deliveries'),'SELECT')
           AND has_table_privilege(to_regclass('pms.channex_room_availability_delivery_nights'),'SELECT')
           AND has_table_privilege(to_regclass('pms.channex_room_availability_delivery_night_checks'),'SELECT')
           AND has_table_privilege(to_regclass('pms.channex_room_availability_delivery_receipts'),'SELECT'),
           false) AS readable`,
      )
    ).rows[0]?.readable === true
  );
}

async function prepareReceipt(
  pool: Pool,
  correlation: Readonly<{
    receiptId: string;
    deliveryId: string;
    jobAttemptId: string;
    workerId: string;
    propertyId: string;
    connectionId: string;
  }>,
  response: Response | null,
) {
  const observation = response
    ? await readChannexAriResponse(response)
    : {
        outcome: "transport_error" as const,
        httpStatus: null,
        providerRequestId: null,
        taskIds: [],
        hasWarnings: true,
        warningReason: null,
      };
  const values = [
    correlation.receiptId,
    correlation.deliveryId,
    correlation.jobAttemptId,
    correlation.workerId,
    observation.outcome,
    observation.httpStatus,
    observation.providerRequestId,
    observation.taskIds,
    observation.hasWarnings,
    observation.warningReason,
  ];
  return async function persist() {
    const saved = await inTransaction(pool, "5s", async (client) => {
      const delivery = await client.query(
        `SELECT id FROM pms.channex_room_availability_deliveries
         WHERE id=$1::uuid AND job_attempt_id=$2::uuid AND worker_id=$3
           AND property_id=$4::uuid AND connection_id=$5::uuid AND state='unresolved'
         FOR SHARE NOWAIT`,
        [
          correlation.deliveryId,
          correlation.jobAttemptId,
          correlation.workerId,
          correlation.propertyId,
          correlation.connectionId,
        ],
      );
      if (!delivery.rowCount) throw new Error("Channex availability batch receipt correlation");
      await client.query(
        `INSERT INTO pms.channex_room_availability_delivery_receipts
         (id,delivery_id,job_attempt_id,worker_id,outcome,http_status,
          provider_request_id,task_ids,has_warnings,warning_reason)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::uuid[],$9,$10) ON CONFLICT DO NOTHING`,
        values,
      );
      const exact = await client.query(
        `SELECT id FROM pms.channex_room_availability_delivery_receipts
         WHERE id=$1 AND delivery_id=$2 AND job_attempt_id=$3 AND worker_id=$4
           AND outcome=$5 AND http_status IS NOT DISTINCT FROM $6::integer
           AND provider_request_id IS NOT DISTINCT FROM $7::text
           AND task_ids=$8::uuid[] AND has_warnings=$9
           AND warning_reason IS NOT DISTINCT FROM $10::text`,
        values,
      );
      if (!exact.rowCount) throw new Error("Channex availability batch receipt conflict");
      return { kind: "retained" as const };
    });
    return saved;
  };
}

/** Commits only when `work` returns something other than an `unavailable` result. */
async function inTransaction<T extends { kind: string }>(
  pool: Pool,
  statementTimeout: "5s" | "15s",
  work: (client: PoolClient) => Promise<T>,
) {
  const client = await pool.connect();
  let committed = false,
    discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query(`SET LOCAL statement_timeout='${statementTimeout}'`);
    await client.query("SET LOCAL lock_timeout='150ms'");
    const result = await work(client);
    if (result.kind !== "unavailable") {
      await client.query("COMMIT");
      committed = true;
    }
    return result;
  } finally {
    if (!committed)
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
    client.release(discard);
  }
}

async function boundedCall<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Channex availability request deadline"));
    }, 15_000);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => run(controller.signal)), expired]);
  } finally {
    clearTimeout(timer);
  }
}

function nextDay(date: string) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function unavailable(reason: string) {
  return { kind: "unavailable" as const, reason };
}
