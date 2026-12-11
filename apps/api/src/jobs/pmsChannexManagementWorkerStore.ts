import { createHash } from "node:crypto";
import pg from "pg";
import { CHANNEX_JOB_LEASE_MS as LEASE_MS } from "./pmsChannexPricingJobLease.js";

import type { PmsChannexManagementCommandInput } from "../domains/pmsChannexManagementCommands.js";
import { PMS_CHANNEX_MANAGEMENT_QUEUE } from "../domains/pmsChannexManagementReadModel.js";
import { channexAvailabilityBatchesReadable } from "../domains/channexRoomAvailabilityBatch.js";
import type {
  ChannexManagementJob,
  ChannexManagementProviderFailure,
  ChannexManagementProviderProgress,
  ChannexManagementProviderSuccess,
  ChannexManagementWorkerStore,
} from "./pmsChannexManagementWorker.js";
import { channexOwnedIds, type ChannexOwnedIds } from "../channexOwnedHotels.js";

export type ChannexManagementQueryClient = {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount?: number | null }>;
  release(error?: Error | boolean): void;
};
type Client = ChannexManagementQueryClient;
type Pool = { connect(): Promise<Client>; end(): Promise<void> };

export type ChannexManagementTargetStatePort = {
  succeed(
    client: ChannexManagementQueryClient,
    job: ChannexManagementJob,
    result: ChannexManagementProviderSuccess,
    now: Date,
  ): Promise<void>;
  fail(
    client: ChannexManagementQueryClient,
    job: ChannexManagementJob,
    failure: ChannexManagementProviderFailure,
    input: { now: Date; retryAt: Date | null },
  ): Promise<void>;
};

type JobRow = {
  jobId: string;
  propertyId: string;
  correlationId: string | null;
  status: "pending" | "running";
  attemptsCount: number;
  maxAttempts: number;
  payload: PmsChannexManagementCommandInput;
};

export function createPgPmsChannexManagementWorkerStore(config: {
  connectionString: string;
  targetState: ChannexManagementTargetStatePort;
  pool?: Pool;
  ariSyncMutating?: boolean;
  stagingRestrictionsPropertyId?: string;
  stagingMealsEnabled?: boolean;
  stagingPublishedOffersEnabled?: boolean;
  stagingInventoryEnabled?: boolean;
  /** VAY-2055: claim only `enable` jobs for hotels without a Channex binding. */
  connectionOnly?: boolean;
  /** VAY-2108 D7: the claimed scope's owned hotels. ARI and provisioning jobs are claimed only
   * for these, and only while the target owns them (active claim on the connected binding);
   * `enable` jobs keep the connection-scope rule. */
  /** VAY-2654: a fixed list or the live owned set, read at each claim. */
  claimedOwnedPropertyIds?: ChannexOwnedIds;
  /** With the claimed list: whether unbound `enable` jobs are claimed at all (the connection
   * capability is mutating). Off, the worker never creates a Channex property. */
  claimedEnableJobs?: boolean;
  /** VAY-2656: plain provisioning jobs (room types) are claimed only with PMS_CHANNEX_SELF_SERVE. */
  selfServeProvisioning?: boolean;
}): ChannexManagementWorkerStore {
  const pool =
    config.pool ?? new pg.Pool({ connectionString: required(config.connectionString), max: 5 });
  return {
    claim: (input) =>
      claim(
        pool,
        config.targetState,
        input,
        config.ariSyncMutating ?? true,
        config.stagingRestrictionsPropertyId ?? null,
        config.stagingMealsEnabled ?? false,
        config.stagingPublishedOffersEnabled ?? false,
        config.stagingInventoryEnabled ?? false,
        config.connectionOnly ?? false,
        channexOwnedIds(config.claimedOwnedPropertyIds) ?? null,
        config.claimedEnableJobs ?? true,
        config.selfServeProvisioning ?? false,
      ),
    heartbeat: (job, input) => heartbeat(pool, job, input),
    continueUpload: (job, progress, input) => continueUpload(pool, job, progress, input),
    succeed: (job, result, input) => complete(pool, config.targetState, job, result, input),
    fail: (job, failure, input) => fail(pool, config.targetState, job, failure, input),
    async close() {
      await pool.end();
    },
  };
}

async function claim(
  pool: Pool,
  targetState: ChannexManagementTargetStatePort,
  input: { workerId: string; now: Date },
  ariSyncMutating: boolean,
  stagingRestrictionsPropertyId: string | null,
  stagingMealsEnabled: boolean,
  stagingPublishedOffersEnabled: boolean,
  stagingInventoryEnabled: boolean,
  connectionOnly: boolean,
  claimedOwnedPropertyIds: readonly string[] | null,
  claimedEnableJobs: boolean,
  selfServeProvisioning: boolean,
): Promise<ChannexManagementJob | null> {
  return transaction(pool, async (client) => {
    const result = await client.query<JobRow>(
      `SELECT id::text AS "jobId", property_id::text AS "propertyId",
         correlation_id AS "correlationId", status, attempts_count AS "attemptsCount",
         max_attempts AS "maxAttempts", payload
       FROM platform.jobs
       WHERE queue_name = $1
         AND ($4::uuid IS NULL OR (property_id = $4::uuid
           AND (($6::boolean AND $3::boolean AND payload->>'operationType' = 'update_inventory_rules')
             OR (payload->>'operationType' = 'sync_ari' AND payload->'restrictionsOnly' = 'true'::jsonb)
             OR ($6::boolean AND $3::boolean AND payload->>'operationType' = 'sync_ari'
               AND COALESCE(payload->'restrictionsOnly','false'::jsonb) = 'false'::jsonb)
             OR ($5::boolean AND payload->>'operationType' = 'provision'
               AND payload->>'mealRatePlanId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             OR ($7::boolean AND payload->>'operationType' = 'provision'
               AND payload ? 'publishedOffer'))))
         AND ($3::boolean OR payload->>'operationType' NOT IN ('sync_ari','update_markups'))
         AND (NOT $8::boolean OR (payload->>'operationType' = 'enable'
           AND NOT EXISTS (SELECT 1 FROM pms.channel_binding_claims claim
             WHERE claim.property_id = platform.jobs.property_id AND claim.provider = 'channex'
               AND NOT (platform.jobs.status = 'running' AND claim.claim_source = 'enable'
                 AND claim.claim_state = 'active' AND claim.created_at >= platform.jobs.created_at))))
         AND ($9::uuid[] IS NULL
           OR ($10::boolean AND payload->>'operationType' = 'enable'
             AND NOT EXISTS (SELECT 1 FROM pms.channel_binding_claims claim
               WHERE claim.property_id = platform.jobs.property_id AND claim.provider = 'channex'
                 AND NOT (platform.jobs.status = 'running' AND claim.claim_source = 'enable'
                   AND claim.claim_state = 'active' AND claim.created_at >= platform.jobs.created_at)))
           OR (payload->>'operationType' IN ('sync_ari', 'provision')
             AND property_id = ANY($9::uuid[])
             -- VAY-2656: a plain provisioning job (room types) only with self-serve set-up on.
             AND (payload->>'operationType' <> 'provision' OR payload ? 'publishedOffer' OR $11::boolean)
             AND EXISTS (SELECT 1 FROM pms.channel_binding_claims claim
               JOIN pms.channel_connections connection ON connection.property_id = claim.property_id
                 AND connection.provider = claim.provider
                 AND connection.external_property_id = claim.external_property_id
               WHERE claim.property_id = platform.jobs.property_id AND claim.provider = 'channex'
                 AND claim.claim_state = 'active'
                 AND connection.connection_status IN ('connected', 'degraded'))))
         AND NOT EXISTS (
         SELECT 1 FROM platform.jobs active
         WHERE active.queue_name = $1 AND active.property_id = platform.jobs.property_id
           AND active.id <> platform.jobs.id AND active.status = 'running'
           AND active.locked_at > now() - ($2::bigint * interval '1 millisecond')
       ) AND (
         (status = 'pending' AND run_after <= now())
         OR (status = 'running' AND locked_at <= now() - ($2::bigint * interval '1 millisecond'))
       )
       ORDER BY priority DESC, run_after, created_at
       FOR UPDATE SKIP LOCKED LIMIT 1`,
      [
        PMS_CHANNEX_MANAGEMENT_QUEUE,
        LEASE_MS,
        ariSyncMutating,
        stagingRestrictionsPropertyId,
        stagingMealsEnabled,
        stagingInventoryEnabled,
        stagingPublishedOffersEnabled,
        connectionOnly,
        claimedOwnedPropertyIds,
        claimedEnableJobs,
        selfServeProvisioning,
      ],
    );
    const row = result.rows[0];
    if (!row) return null;
    // Serialize claim decisions per property, including across worker instances.
    const property = await client.query(
      "SELECT id FROM hotel_catalog.properties WHERE id = $1::uuid FOR UPDATE SKIP LOCKED",
      [row.propertyId],
    );
    if (!property.rows.length) return null;
    const active = await client.query(
      `SELECT id FROM platform.jobs WHERE queue_name = $1 AND property_id = $2::uuid
         AND id <> $3::uuid AND status = 'running'
         AND locked_at > now() - ($4::bigint * interval '1 millisecond')`,
      [PMS_CHANNEX_MANAGEMENT_QUEUE, row.propertyId, row.jobId, LEASE_MS],
    );
    if (active.rows.length) return null;
    if (row.status === "running" && row.attemptsCount > 0) {
      await client.query(
        `UPDATE platform.job_attempts SET status = 'timed_out', finished_at = now(),
           error_type = 'worker_lease_expired', error_message = 'Channex worker lease expired',
           error_metadata = error_metadata || '{"retryable":true}'::jsonb
         WHERE job_id = $1::uuid AND attempt_number = $2 AND status = 'running'`,
        [row.jobId, row.attemptsCount],
      );
    }
    // A receipt committed before a crash earns the same single continuation credit.
    if (row.status === "running" && (await retainedUpload(client, row.jobId, row.attemptsCount))) {
      await client.query("UPDATE platform.jobs SET max_attempts=max_attempts+1 WHERE id=$1::uuid", [
        row.jobId,
      ]);
      row.maxAttempts += 1;
    }
    const attemptNumber = row.attemptsCount + 1;
    if (attemptNumber > row.maxAttempts) {
      const expiredJob = toJob(row, row.attemptsCount);
      const failure: ChannexManagementProviderFailure = {
        ok: false,
        code: "provider_unavailable",
        message: "Channex worker lease expired after the final attempt",
      };
      await targetState.fail(client, expiredJob, failure, { now: input.now, retryAt: null });
      // Terminal bookkeeping precedes the status change: the connection-scoped
      // worker loses the property once its job is no longer pending or running.
      await insertDeadLetter(client, expiredJob, {
        reasonCode: "max_attempts_exhausted",
        failureSummary: failure.message,
        replayEligible: true,
      });
      await finishIdempotency(client, expiredJob, input.now, "failed");
      await insertOutcomeAudit(client, expiredJob, input.now, "failed");
      await client.query(
        `UPDATE platform.jobs SET status = 'dead_lettered', finished_at = now(),
           locked_at = NULL, locked_by = NULL, updated_at = now(),
           job_metadata = job_metadata || jsonb_build_object(
             'lastErrorCode', $2::text, 'lastErrorMessage', $3::text)
         WHERE id = $1::uuid`,
        [row.jobId, failure.code, failure.message],
      );
      return null;
    }
    await client.query(
      `UPDATE platform.jobs SET status = 'running', attempts_count = $3,
         locked_at = now(), locked_by = $2, updated_at = now()
       WHERE id = $1::uuid`,
      [row.jobId, input.workerId, attemptNumber],
    );
    await client.query(
      `INSERT INTO platform.job_attempts (
         job_id, attempt_number, status, worker_id, started_at, error_metadata
       ) VALUES ($1::uuid, $2, 'running', $3, now(), '{"provider":"channex"}'::jsonb)`,
      [row.jobId, attemptNumber, input.workerId],
    );
    return toJob(row, attemptNumber);
  });
}

/** Correlate progress to persisted job ownership, not provider/caller property fields. */
async function retainedUpload(
  client: Client,
  jobId: string,
  attemptNumber: number,
  attemptId: string | null = null,
  progressCode: ChannexManagementProviderProgress["code"] | null = null,
) {
  const result = await client.query(
    `SELECT retained.id FROM (
       SELECT a.id,CASE WHEN j.payload->>'operationType'='provision'
         THEN 'offer_creation_retained' ELSE 'offer_create_retained' END AS progress_code
       FROM pms.channex_offer_create_attempts a
       JOIN platform.job_attempts ja ON ja.id=a.job_attempt_id AND ja.worker_id=a.worker_id
       JOIN platform.jobs j ON j.id=ja.job_id
       JOIN pms.channex_offer_targets t ON t.id=a.target_id AND t.property_id=j.property_id
       WHERE j.id=$1::uuid AND ja.attempt_number=$2
         AND (SELECT count(*) FROM pms.channex_offer_create_receipts r WHERE r.attempt_id=a.id)=1
       UNION ALL
       SELECT a.id,'initial_upload_retained'::text AS progress_code
       FROM pms.channex_offer_ari_attempts a
       JOIN platform.job_attempts ja ON ja.id=a.job_attempt_id AND ja.worker_id=a.worker_id
       JOIN platform.jobs j ON j.id=ja.job_id
       JOIN pms.channex_offer_targets t ON t.id=a.target_id AND t.property_id=j.property_id
       WHERE j.id=$1::uuid AND ja.attempt_number=$2
         AND (SELECT count(*) FROM pms.channex_offer_ari_receipts r WHERE r.attempt_id=a.id)=1
       UNION ALL
       SELECT a.id,'availability_upload_retained'::text AS progress_code
       FROM pms.channex_room_availability_attempts a
       JOIN platform.job_attempts ja ON ja.id=a.job_attempt_id AND ja.worker_id=a.worker_id
       JOIN platform.jobs j ON j.id=ja.job_id AND j.property_id=a.property_id
       WHERE j.id=$1::uuid AND ja.attempt_number=$2
         AND (SELECT count(*) FROM pms.channex_room_availability_receipts r WHERE r.attempt_id=a.id)=1
       UNION ALL
       SELECT d.id,'offer_delivery_retained'::text AS progress_code
       FROM pms.channex_offer_ari_deliveries d
       JOIN platform.job_attempts ja ON ja.id=d.job_attempt_id AND ja.worker_id=d.worker_id
       JOIN platform.jobs j ON j.id=ja.job_id
       JOIN pms.channex_offer_targets t ON t.id=d.target_id AND t.property_id=j.property_id
       WHERE j.id=$1::uuid AND ja.attempt_number=$2
         AND (SELECT count(*) FROM pms.channex_offer_ari_delivery_receipts r WHERE r.delivery_id=d.id)=1
     ) retained JOIN platform.jobs j ON j.id=$1::uuid
     WHERE ($3::uuid IS NULL OR retained.id=$3::uuid)
       AND ($5::text IS NULL OR retained.progress_code=$5::text)
       AND j.queue_name=$4
       AND ((j.payload->>'operationType'='sync_ari' AND COALESCE(j.payload->'restrictionsOnly','false'::jsonb)='false'::jsonb)
         OR (j.payload->>'operationType'='provision' AND j.payload ? 'publishedOffer'))
     LIMIT 1`,
    [jobId, attemptNumber, attemptId, PMS_CHANNEX_MANAGEMENT_QUEUE, progressCode],
  );
  if (result.rows.length === 1) return true;
  if (progressCode !== null && progressCode !== "availability_batch_retained") return false;
  // VAY-2565: a batch with its receipt. A separate read, made only once this login may read the
  // batch tables (the worker after the platform's grant); before that no batch can exist.
  if (!(await channexAvailabilityBatchesReadable(client))) return false;
  const batch = await client.query(
    `SELECT d.id FROM pms.channex_room_availability_deliveries d
     JOIN platform.job_attempts ja ON ja.id=d.job_attempt_id AND ja.worker_id=d.worker_id
     JOIN platform.jobs j ON j.id=ja.job_id AND j.property_id=d.property_id
     WHERE j.id=$1::uuid AND ja.attempt_number=$2 AND ($3::uuid IS NULL OR d.id=$3::uuid)
       AND j.queue_name=$4 AND j.payload->>'operationType'='sync_ari'
       AND COALESCE(j.payload->'restrictionsOnly','false'::jsonb)='false'::jsonb
       AND (SELECT count(*) FROM pms.channex_room_availability_delivery_receipts r
         WHERE r.delivery_id=d.id)=1
     LIMIT 1`,
    [jobId, attemptNumber, attemptId, PMS_CHANNEX_MANAGEMENT_QUEUE],
  );
  return batch.rows.length === 1;
}

async function continueUpload(
  pool: Pool,
  job: ChannexManagementJob,
  progress: ChannexManagementProviderProgress,
  input: { workerId: string; now: Date },
) {
  await transaction(pool, async (client) => {
    const live = await client.query(
      `SELECT id FROM platform.jobs WHERE id=$1::uuid AND status='running'
       AND locked_by=$2 AND attempts_count=$3 AND locked_at > now()-($4::bigint * interval '1 millisecond')
       FOR UPDATE`,
      [job.jobId, input.workerId, job.attemptNumber, LEASE_MS],
    );
    if (
      live.rows.length !== 1 ||
      !(await retainedUpload(
        client,
        job.jobId,
        job.attemptNumber,
        progress.attemptId,
        progress.code,
      ))
    )
      throw new Error("Current retained Channex upload required for continuation");
    const attempt = await client.query(
      `UPDATE platform.job_attempts SET status = 'succeeded', finished_at=$4::timestamptz,
       error_metadata=error_metadata || jsonb_build_object('partialUpload', $5::text)
       WHERE job_id=$1::uuid AND attempt_number=$2 AND worker_id=$3 AND status='running' AND finished_at IS NULL`,
      [job.jobId, job.attemptNumber, input.workerId, input.now.toISOString(), progress.attemptId],
    );
    assertLeaseUpdated(attempt);
    // VAY-2565: after a 429 the next turn waits as long as Channex asked (at most 15 minutes).
    const waitMs =
      "retryAfterMs" in progress && typeof progress.retryAfterMs === "number"
        ? Math.min(15 * 60_000, Math.max(1_000, Math.round(progress.retryAfterMs)))
        : 1_000;
    const updated = await client.query(
      `UPDATE platform.jobs SET status = 'pending', max_attempts=max_attempts+1,
       run_after=$4::timestamptz + $6::bigint * interval '1 millisecond', locked_at=NULL,
       locked_by=NULL, finished_at=NULL, updated_at=$4::timestamptz,
       job_metadata=job_metadata || jsonb_build_object('partialUpload', $5::text)
       WHERE id=$1::uuid AND locked_by = $2 AND attempts_count=$3 AND status='running'`,
      [
        job.jobId,
        input.workerId,
        job.attemptNumber,
        input.now.toISOString(),
        progress.attemptId,
        waitMs,
      ],
    );
    assertLeaseUpdated(updated);
  });
}

async function heartbeat(pool: Pool, job: ChannexManagementJob, input: { workerId: string }) {
  const client = await pool.connect();
  try {
    await assertLease(client, job, input);
  } finally {
    client.release();
  }
}

async function complete(
  pool: Pool,
  targetState: ChannexManagementTargetStatePort,
  job: ChannexManagementJob,
  result: ChannexManagementProviderSuccess,
  input: { workerId: string; now: Date },
): Promise<void> {
  await transaction(pool, async (client) => {
    await assertLease(client, job, input);
    await targetState.succeed(client, job, result, input.now);
    const attemptUpdate = await client.query(
      `UPDATE platform.job_attempts SET status = 'succeeded', finished_at = $4::timestamptz,
         error_metadata = error_metadata || jsonb_build_object('providerRequestId', $5::text)
       WHERE job_id = $1::uuid AND attempt_number = $2 AND worker_id = $3 AND status = 'running'`,
      [
        job.jobId,
        job.attemptNumber,
        input.workerId,
        input.now.toISOString(),
        result.providerRequestId,
      ],
    );
    assertLeaseUpdated(attemptUpdate);
    await finishIdempotency(client, job, input.now, "completed");
    await insertOutcomeAudit(client, job, input.now, "succeeded", result.providerRequestId);
    const jobUpdate = await client.query(
      `UPDATE platform.jobs SET status = 'succeeded', finished_at = $4::timestamptz,
         locked_at = NULL, locked_by = NULL, updated_at = $4::timestamptz,
         job_metadata = job_metadata || jsonb_build_object('providerRequestId', $5::text, 'alertRecoveryVerified', $6::boolean)
       WHERE id = $1::uuid AND locked_by = $2 AND attempts_count = $3 AND status = 'running'`,
      [
        job.jobId,
        input.workerId,
        job.attemptNumber,
        input.now.toISOString(),
        result.providerRequestId,
        result.alertRecoveryVerified === true,
      ],
    );
    assertLeaseUpdated(jobUpdate);
  });
}

async function fail(
  pool: Pool,
  targetState: ChannexManagementTargetStatePort,
  job: ChannexManagementJob,
  failure: ChannexManagementProviderFailure,
  input: {
    workerId: string;
    now: Date;
    retryable: boolean;
    retryAt: Date | null;
    creditAttempt?: boolean;
  },
): Promise<"retry_scheduled" | "dead_lettered"> {
  return transaction(pool, async (client) => {
    await assertLease(client, job, input);
    const attemptUpdate = await client.query(
      `UPDATE platform.job_attempts SET status = 'failed', finished_at = $4::timestamptz,
         error_type = $5, error_message = $6, retry_after = $7::timestamptz,
         error_metadata = error_metadata || jsonb_build_object(
           'retryable', $8::boolean, 'statusCode', $9::integer,
           'providerRequestId', $10::text)
       WHERE job_id = $1::uuid AND attempt_number = $2 AND worker_id = $3 AND status = 'running'`,
      [
        job.jobId,
        job.attemptNumber,
        input.workerId,
        input.now.toISOString(),
        failure.code,
        failure.message.slice(0, 500),
        input.retryAt?.toISOString() ?? null,
        input.retryable,
        failure.statusCode ?? null,
        failure.providerRequestId ?? null,
      ],
    );
    assertLeaseUpdated(attemptUpdate);
    await targetState.fail(client, job, failure, input);
    if (input.retryAt) {
      // VAY-2622: a Channex task still running gives the try back, as a continuation does.
      const jobUpdate = await client.query(
        `UPDATE platform.jobs SET status = 'pending', run_after = $4::timestamptz,
           max_attempts = max_attempts + CASE WHEN $8::boolean THEN 1 ELSE 0 END,
           locked_at = NULL, locked_by = NULL, updated_at = $5::timestamptz,
           job_metadata = job_metadata || jsonb_build_object(
             'lastErrorCode', $6::text, 'lastErrorMessage', $7::text)
         WHERE id = $1::uuid AND locked_by = $2 AND attempts_count = $3 AND status = 'running'`,
        [
          job.jobId,
          input.workerId,
          job.attemptNumber,
          input.retryAt.toISOString(),
          input.now.toISOString(),
          failure.code,
          failure.message.slice(0, 500),
          input.creditAttempt === true,
        ],
      );
      assertLeaseUpdated(jobUpdate);
      return "retry_scheduled";
    }
    await insertDeadLetter(client, job, {
      reasonCode: input.retryable ? "max_attempts_exhausted" : "non_retryable_error",
      failureSummary: failure.message.slice(0, 500),
      replayEligible: input.retryable,
    });
    await finishIdempotency(client, job, input.now, "failed");
    await insertOutcomeAudit(client, job, input.now, "failed", failure.providerRequestId);
    const jobUpdate = await client.query(
      `UPDATE platform.jobs SET status = 'dead_lettered', finished_at = $4::timestamptz,
         locked_at = NULL, locked_by = NULL, updated_at = $4::timestamptz,
         job_metadata = job_metadata || jsonb_build_object(
           'lastErrorCode', $5::text, 'lastErrorMessage', $6::text)
       WHERE id = $1::uuid AND locked_by = $2 AND attempts_count = $3 AND status = 'running'`,
      [
        job.jobId,
        input.workerId,
        job.attemptNumber,
        input.now.toISOString(),
        failure.code,
        failure.message.slice(0, 500),
      ],
    );
    assertLeaseUpdated(jobUpdate);
    return "dead_lettered";
  });
}

async function assertLease(client: Client, job: ChannexManagementJob, input: { workerId: string }) {
  const result = await client.query(
    `UPDATE platform.jobs SET locked_at = now(), updated_at = now()
     WHERE id = $1::uuid AND locked_by = $2 AND status = 'running'
       AND attempts_count = $3
     RETURNING id`,
    [job.jobId, input.workerId, job.attemptNumber],
  );
  if (result.rowCount !== 1) throw new Error(`Lost Channex job lease ${job.jobId}`);
}

async function insertDeadLetter(
  client: Client,
  job: ChannexManagementJob,
  input: { reasonCode: string; failureSummary: string; replayEligible: boolean },
) {
  await client.query(
    `INSERT INTO platform.dead_letter_events (
       source_kind, job_id, job_attempt_id, tenant_scope, property_id,
       resource_product, resource_type, resource_id, correlation_id,
       idempotency_key_hash, reason_code, failure_summary, failure_payload
     ) SELECT 'job', $1::uuid, attempt.id, 'property', $2::uuid,
       'pms', 'channex_connection', $2::text, $3, $4, $5, $6,
       jsonb_build_object('operationType', $7::text, 'attemptCount', $8::integer,
         'replayEligible', $9::boolean)
     FROM platform.job_attempts attempt
     WHERE attempt.job_id = $1::uuid AND attempt.attempt_number = $8
     ON CONFLICT DO NOTHING`,
    [
      job.jobId,
      job.propertyId,
      job.correlationId,
      sha256(job.input.idempotencyKey),
      input.reasonCode,
      input.failureSummary,
      job.input.operationType,
      job.attemptNumber,
      input.replayEligible,
    ],
  );
}

function toJob(row: JobRow, attemptNumber: number): ChannexManagementJob {
  return {
    jobId: row.jobId,
    propertyId: row.propertyId,
    correlationId: row.correlationId,
    attemptNumber,
    maxAttempts: row.maxAttempts,
    input: row.payload,
  };
}

async function finishIdempotency(
  client: Client,
  job: ChannexManagementJob,
  now: Date,
  status: "completed" | "failed",
) {
  await client.query(
    `UPDATE platform.idempotency_keys SET status = $4, completed_at = $5::timestamptz,
       response_status_code = $6, response_resource_product = 'pms',
       response_resource_type = 'channex_operation', response_resource_id = $3
     WHERE operation_scope = 'pms' AND operation = 'channex_management'
       AND key_hash = $1 AND property_id = $2::uuid`,
    [
      sha256(job.input.idempotencyKey),
      job.propertyId,
      job.jobId,
      status,
      now.toISOString(),
      status === "completed" ? 202 : 502,
    ],
  );
}

async function insertOutcomeAudit(
  client: Client,
  job: ChannexManagementJob,
  now: Date,
  outcome: "succeeded" | "failed",
  providerRequestId?: string,
) {
  await client.query(
    `INSERT INTO platform.product_audit_events (
       audit_key, product, action, occurred_at, tenant_scope, property_id, actor_type,
       target_resource_product, target_resource_type, target_resource_id, job_id,
       correlation_id, redacted_payload, audit_metadata
     ) VALUES ($1, 'pms', $2, $3::timestamptz, 'property', $4::uuid, 'system',
       'pms', 'channex_connection', $4::text, $5::uuid, $6,
       jsonb_build_object('operationType', $7::text, 'outcome', $8::text),
       jsonb_build_object('providerRequestId', $9::text))
     ON CONFLICT (product, audit_key) DO NOTHING`,
    [
      `channex.management.${outcome}:${job.jobId}`,
      `pms.channex.${job.input.operationType}.${outcome}`,
      now.toISOString(),
      job.propertyId,
      job.jobId,
      job.correlationId,
      job.input.operationType,
      outcome,
      providerRequestId ?? null,
    ],
  );
}

async function transaction<T>(pool: Pool, work: (client: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : new Error("Rollback failed");
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

function assertLeaseUpdated(result: { rowCount?: number | null }) {
  if (result.rowCount !== 1) throw new Error("Channex job lease lost");
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function required(value: string) {
  if (!value.trim()) throw new Error("PMS Channex connectionString must not be empty");
  return value;
}
