import {
  assertStagingAlertApproval,
  type StagingAlertApproval,
} from "./channexStagingAlertRecovery.js";
import type { RequestContext } from "@vayada/backend-auth";
import { buildChannexManagementJobKey } from "@vayada/domain-pms-channex";
import { createHash } from "node:crypto";
import pg from "pg";
import { CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL } from "./channexPriceSyncInFlight.js";
import { validateInventoryRules } from "./pmsChannexInventoryRules.js";

import type {
  PmsChannexManagementCommandInput,
  PmsChannexManagementCommandPort,
  PmsChannexManagementCommandResult,
} from "./pmsChannexManagementCommands.js";
import {
  mapPmsChannexManagementOperation,
  PMS_CHANNEX_MANAGEMENT_QUEUE,
  type PmsChannexManagementJobRow,
} from "./pmsChannexManagementReadModel.js";

const MANAGEMENT_OPERATION = "channex_management";
const MAX_ATTEMPTS = 5;
type Client = {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[] }>;
  release(): void;
};
type Pool = { connect(): Promise<Client>; end(): Promise<void> };

export function createPgPmsChannexManagementCommandPort(config: {
  connectionString: string;
  pool?: Pool;
  now?: () => Date;
  stagingAlertPropertyId?: string;
}): PmsChannexManagementCommandPort {
  const pool =
    config.pool ?? new pg.Pool({ connectionString: required(config.connectionString), max: 5 });
  const now = config.now ?? (() => new Date());
  return {
    enqueue: (context, propertyId, input) => enqueue(pool, now(), context, propertyId, input),
    recoverAlert: (context, propertyId, alertId, round) =>
      recoverAlert(pool, now(), context, propertyId, alertId, round),
    ...(config.stagingAlertPropertyId
      ? {
          recoverStagingAlert: (
            context: RequestContext,
            propertyId: string,
            alertId: string,
            round: number,
          ) =>
            propertyId === config.stagingAlertPropertyId
              ? recoverAlert(pool, now(), context, propertyId, alertId, round, true)
              : Promise.resolve({ ok: false, code: "channex_capability_not_mutating" }),
        }
      : {}),
    async close() {
      await pool.end();
    },
  };
}

/** VAY-2656: the same command inside the caller's transaction (the self-serve set-up writes its own
 * row with it); the caller begins and ends the transaction. */
export function enqueuePmsChannexManagementCommandInTransaction(
  client: Client,
  context: RequestContext,
  propertyId: string,
  input: PmsChannexManagementCommandInput,
  acceptedAt = new Date(),
): Promise<PmsChannexManagementCommandResult> {
  return enqueue(undefined as unknown as Pool, acceptedAt, context, propertyId, input, client);
}

async function enqueue(
  pool: Pool,
  acceptedAt: Date,
  context: RequestContext,
  propertyId: string,
  input: PmsChannexManagementCommandInput,
  transactionClient?: Client,
): Promise<PmsChannexManagementCommandResult> {
  const client = transactionClient ?? (await pool.connect());
  const keyHash = sha256(input.idempotencyKey);
  const fingerprint = sha256(stableJson(fingerprintPayload(input)));
  const jobKey = buildChannexManagementJobKey({
    propertyId,
    operationType: input.operationType,
    idempotencyKey: input.idempotencyKey,
  });
  try {
    if (!transactionClient) await client.query("BEGIN");
    if (requiresConnection(input.operationType) && !(await hasConnection(client, propertyId))) {
      if (!transactionClient) await client.query("ROLLBACK");
      return { ok: false, code: "connection_required", message: "Enable Channex first." };
    }
    const reservation = await client.query<{ id: string }>(
      `INSERT INTO platform.idempotency_keys (
         operation_scope, operation, key_hash, request_fingerprint_hash, status,
         tenant_scope, property_id, correlation_id, locked_until, expires_at,
         idempotency_metadata
       ) VALUES (
         'pms', $1, $2, $3, 'in_progress', 'property', $4::uuid, $5,
         $6::timestamptz + interval '15 minutes', $6::timestamptz + interval '24 hours',
         jsonb_build_object('commandId', $7::text, 'operationType', $8::text)
       ) ON CONFLICT (operation_scope, operation, key_hash, scope_key) DO NOTHING
       RETURNING id::text AS id`,
      [
        MANAGEMENT_OPERATION,
        keyHash,
        fingerprint,
        propertyId,
        context.audit.correlationId ?? context.audit.requestId,
        acceptedAt.toISOString(),
        input.commandId,
        input.operationType,
      ],
    );
    if (!reservation.rows[0]) {
      const replay = await replayExisting(client, propertyId, keyHash, fingerprint, jobKey);
      if (!transactionClient) await client.query(replay.ok ? "COMMIT" : "ROLLBACK");
      return replay;
    }
    // VAY-2625: Sync now while a full price sync is queued or running (scheduled, Sync now or the bell's
    // Retry sync) joins it instead of queueing a second one. The connection row lock above serialises
    // presses for one hotel, so two quick presses never both queue. Alert recovery keeps its own job.
    if (input.operationType === "sync_ari" && !input.restrictionsOnly && !input.recoveryAlertId) {
      const running = await runningPriceSync(client, propertyId);
      if (running) {
        await client.query(
          `UPDATE platform.idempotency_keys
           SET idempotency_metadata = idempotency_metadata
             || jsonb_build_object('jobId', $2::text, 'joined', true)
           WHERE id = $1::uuid`,
          [reservation.rows[0].id, running.operationId],
        );
        await insertAudit(client, context, propertyId, input, running.operationId, acceptedAt, {
          outcome: "joined",
          auditKey: `channex.management.joined:${reservation.rows[0].id}`,
        });
        if (!transactionClient) await client.query("COMMIT");
        return {
          ok: true,
          operation: mapPmsChannexManagementOperation(running),
          replayed: false,
          joined: true,
        };
      }
    }
    // VAY-2055: the connection worker only serves hotels without a binding; a
    // retained claim needs audited repair, so never queue work nobody will claim.
    // Checked after the replay path so a retried successful enable still replays.
    if (input.operationType === "enable") {
      const claim = await client.query<{ active: boolean }>(
        `SELECT claim_state = 'active' AS active FROM pms.channel_binding_claims
         WHERE property_id = $1::uuid AND provider = 'channex'`,
        [propertyId],
      );
      if (claim.rows[0]) {
        if (!transactionClient) await client.query("ROLLBACK");
        return {
          ok: false,
          code: "channex_binding_exists",
          message: claim.rows[0].active
            ? "Channex is already connected for this hotel."
            : "This hotel's retained Channex binding needs audited repair before it can be enabled.",
        };
      }
      // VAY-1362: an imported hotel may already be connected through the source
      // PMS, so enable could create a second Channex property until its VAY-2017
      // historical binding claim exists. Native hotels have only platform links.
      // Fail closed: any non-platform link, of any status, marks a hotel imported.
      const unbound = await client.query(
        `SELECT 1 FROM hotel_catalog.property_source_links link
         WHERE link.property_id = $1::uuid AND link.source_system <> 'platform'
           AND NOT EXISTS (SELECT 1 FROM pms.channel_binding_claims claim
             WHERE claim.property_id = link.property_id AND claim.provider = 'channex')
         LIMIT 1`,
        [propertyId],
      );
      if (unbound.rows[0]) {
        if (!transactionClient) await client.query("ROLLBACK");
        return {
          ok: false,
          code: "channex_historical_binding_required",
          message:
            "Channex can't be enabled for this imported hotel until its previous Channex setup has been reviewed.",
        };
      }
    }
    if (input.operationType === "update_inventory_rules") {
      const error = input.inventoryRules
        ? await validateInventoryRules(client, propertyId, input.inventoryRules)
        : "Inventory rules are required.";
      if (error) {
        if (!transactionClient) await client.query("ROLLBACK");
        return { ok: false, code: "invalid_inventory_rules", message: error };
      }
    }
    const job = await client.query<PmsChannexManagementJobRow>(
      `INSERT INTO platform.jobs (
         job_key, queue_name, job_type, status, max_attempts, tenant_scope, property_id,
         resource_product, resource_type, resource_id, correlation_id,
         idempotency_key_hash, payload, job_metadata
       ) VALUES (
         $1, $2, $3, 'pending', $4, 'property', $5::uuid,
         'pms', 'channex_connection', $5, $6, $7, $8::jsonb,
         jsonb_build_object('requestFingerprintHash', $9::text, 'acceptedBy', $10::text)
       ) RETURNING id::text AS "operationId", property_id::text AS "propertyId", status,
         attempts_count AS "attemptsMade", max_attempts AS "maxAttempts",
         run_after AS "runAfter", created_at AS "acceptedAt", payload, job_metadata AS metadata`,
      [
        jobKey,
        PMS_CHANNEX_MANAGEMENT_QUEUE,
        `channex.${input.operationType}`,
        MAX_ATTEMPTS,
        propertyId,
        context.audit.correlationId ?? context.audit.requestId,
        keyHash,
        JSON.stringify({
          ...input,
          restrictionsOnly: false,
          actorUserId: context.actor.internalUserId,
        }),
        fingerprint,
        context.actor.internalUserId,
      ],
    );
    const row = job.rows[0];
    if (!row) throw new Error("Channex management job was not created");
    if (input.inventoryRules) {
      await client.query(
        `UPDATE pms.channel_connections SET connection_metadata =
        connection_metadata || jsonb_build_object('inventoryRules', $2::jsonb), updated_at = now()
        WHERE property_id = $1::uuid AND provider = 'channex'`,
        [
          propertyId,
          JSON.stringify({ rules: input.inventoryRules.rules, operationId: row.operationId }),
        ],
      );
    }
    await client.query(
      `UPDATE platform.idempotency_keys
       SET idempotency_metadata = idempotency_metadata || jsonb_build_object('jobId', $2::text)
       WHERE id = $1::uuid`,
      [reservation.rows[0].id, row.operationId],
    );
    await insertAudit(client, context, propertyId, input, row.operationId, acceptedAt, {
      outcome: "accepted",
      auditKey: `channex.management.accepted:${row.operationId}`,
    });
    if (!transactionClient) await client.query("COMMIT");
    return { ok: true, operation: mapPmsChannexManagementOperation(row), replayed: false };
  } catch (error) {
    if (transactionClient) throw error;
    await client.query("ROLLBACK");
    throw error;
  } finally {
    if (!transactionClient) client.release();
  }
}

async function replayExisting(
  client: Client,
  propertyId: string,
  keyHash: string,
  fingerprint: string,
  jobKey: string,
): Promise<PmsChannexManagementCommandResult> {
  const record = await client.query<{
    requestFingerprintHash: string;
    joinedJobId?: string | null;
  }>(
    `SELECT request_fingerprint_hash AS "requestFingerprintHash",
       CASE WHEN idempotency_metadata->>'joined' = 'true'
         THEN idempotency_metadata->>'jobId' END AS "joinedJobId"
     FROM platform.idempotency_keys
     WHERE operation_scope = 'pms' AND operation = $1 AND key_hash = $2
       AND tenant_scope = 'property' AND property_id = $3::uuid
     FOR UPDATE`,
    [MANAGEMENT_OPERATION, keyHash, propertyId],
  );
  if (record.rows[0]?.requestFingerprintHash !== fingerprint) {
    return {
      ok: false,
      code: "idempotency_conflict",
      message: "The idempotency key was already used for another command.",
    };
  }
  // VAY-2625: a joined Sync now has no job of its own; its key names the sync it joined.
  const joinedJobId = record.rows[0].joinedJobId ?? null;
  const job = await client.query<PmsChannexManagementJobRow>(
    `${JOB_COLUMNS}
     FROM platform.jobs WHERE queue_name = $1
       AND ${joinedJobId ? "id = $2::uuid AND property_id = $3::uuid" : "job_key = $2"} LIMIT 1`,
    joinedJobId
      ? [PMS_CHANNEX_MANAGEMENT_QUEUE, joinedJobId, propertyId]
      : [PMS_CHANNEX_MANAGEMENT_QUEUE, jobKey],
  );
  if (!job.rows[0]) throw new Error("Reserved Channex management job is missing");
  return {
    ok: true,
    operation: mapPmsChannexManagementOperation(job.rows[0]),
    replayed: true,
    ...(joinedJobId ? { joined: true } : {}),
  };
}

const JOB_COLUMNS = `SELECT id::text AS "operationId", property_id::text AS "propertyId", status,
       attempts_count AS "attemptsMade", max_attempts AS "maxAttempts",
       run_after AS "runAfter", created_at AS "acceptedAt", payload, job_metadata AS metadata`;

/** VAY-2625: the hotel's full price sync that is queued or running, if any. A queued one is preferred:
 * it starts after the running one and sends everything that hasn't gone out by then. */
async function runningPriceSync(client: Client, propertyId: string) {
  const result = await client.query<PmsChannexManagementJobRow>(
    `${JOB_COLUMNS}
     FROM platform.jobs
     WHERE property_id = $1::uuid AND ${CHANNEX_PRICE_SYNC_IN_FLIGHT_SQL}
     ORDER BY (status = 'pending') DESC, created_at DESC
     LIMIT 1`,
    [propertyId],
  );
  return result.rows[0] ?? null;
}

async function insertAudit(
  client: Client,
  context: RequestContext,
  propertyId: string,
  input: PmsChannexManagementCommandInput,
  jobId: string,
  acceptedAt: Date,
  audit: { outcome: "accepted" | "joined"; auditKey: string },
) {
  await client.query(
    `INSERT INTO platform.product_audit_events (
       audit_key, product, action, occurred_at, tenant_scope, property_id,
       actor_type, actor_user_id, target_resource_product, target_resource_type,
       target_resource_id, job_id, correlation_id, causation_id,
       redacted_payload, audit_metadata
     ) VALUES (
       $1, 'pms', $2, $3::timestamptz, 'property', $4::uuid,
       'user', $5::uuid, 'pms', 'channex_connection', $4, $6::uuid, $7, $8,
       jsonb_build_object('operationType', $9::text), jsonb_build_object('source', 'pms-web')
     ) ON CONFLICT (product, audit_key) DO NOTHING`,
    [
      audit.auditKey,
      `pms.channex.${input.operationType}.${audit.outcome}`,
      acceptedAt.toISOString(),
      propertyId,
      context.actor.internalUserId,
      jobId,
      context.audit.correlationId ?? context.audit.requestId,
      input.commandId,
      input.operationType,
    ],
  );
}

async function hasConnection(client: Client, propertyId: string): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM pms.channel_connections
     WHERE property_id = $1::uuid AND provider = 'channex'
       AND connection_status IN ('connected', 'degraded') FOR UPDATE`,
    [propertyId],
  );
  return Boolean(result.rows[0]);
}

function requiresConnection(type: PmsChannexManagementCommandInput["operationType"]): boolean {
  return type !== "enable" && type !== "disable";
}

function fingerprintPayload(input: PmsChannexManagementCommandInput) {
  return {
    operationType: input.operationType,
    ...(input.inventoryRules ? { inventoryRules: input.inventoryRules } : {}),
    ...(input.recoveryAlertId ? { recoveryAlertId: input.recoveryAlertId } : {}),
    ...(input.publishedOffer ? { publishedOffer: input.publishedOffer } : {}),
    markups: input.markups
      ? [...input.markups].sort((a, b) => a.channel.localeCompare(b.channel))
      : [],
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function required(value: string): string {
  if (!value.trim()) throw new Error("PMS Channex connectionString must not be empty");
  return value;
}

async function recoverAlert(
  pool: Pool,
  now: Date,
  context: RequestContext,
  propertyId: string,
  alertId: string,
  round: number,
  staging = false,
): Promise<{ ok: boolean; code?: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const alert = (
      await client.query<{
        eventType: string;
        impact: { bookingId?: string; revisionId?: string; channelId?: string };
        round: number;
        resolvedAt: string | null;
        providerPropertyId: string;
        busy: boolean;
      }>(
        `SELECT alert.event_type AS "eventType",alert.impact,alert.recovery_round AS round,alert.resolved_at AS "resolvedAt",connection.external_property_id AS "providerPropertyId",
        EXISTS(SELECT 1 FROM platform.jobs WHERE id=ANY(alert.recovery_jobs) AND status IN ('pending','running')) AS busy
       FROM pms.channel_operational_alerts alert JOIN pms.channel_connections connection ON connection.id=alert.connection_id AND connection.binding_generation=alert.binding_generation
       WHERE alert.id=$1::uuid AND alert.property_id=$2::uuid AND connection.connection_status IN ('connected','degraded') FOR UPDATE OF alert`,
        [alertId, propertyId],
      )
    ).rows[0];
    if (
      !alert ||
      alert.resolvedAt ||
      alert.eventType === "booking_on_closed_night" ||
      alert.eventType === "booking_cancel_unlinked" ||
      alert.eventType === "booking_room_changed" ||
      alert.eventType === "availability_drift"
    ) {
      await client.query("ROLLBACK");
      return { ok: false, code: "alert_not_actionable" };
    }
    let stagingJob: { id: string } | undefined;
    if (staging) {
      const row = (
        await client.query<{
          id: string;
          approval: StagingAlertApproval;
          payload: {
            propertyId: string;
            providerPropertyId: string;
            channelBookingId: string;
            revision: string;
            bindingGeneration: string;
          };
        }>(
          `SELECT id::text,job_metadata->'stagingAlertRecovery' approval,payload FROM platform.jobs
         WHERE queue_name='pms.channex.webhooks' AND job_type='channex.ingest-booking'
           AND job_key=$1 AND status IN ('pending','running') FOR UPDATE`,
          [`alert:${alertId}:round:${round}`],
        )
      ).rows[0];
      if (
        !row?.approval ||
        row.approval.alertId !== alertId ||
        row.approval.round !== round ||
        row.payload.propertyId !== propertyId
      ) {
        await client.query("ROLLBACK");
        return { ok: false, code: "channex_capability_not_mutating" };
      }
      try {
        await assertStagingAlertApproval(
          client,
          row.payload,
          row.approval,
          round < alert.round ? row.id : undefined,
        );
      } catch {
        await client.query("ROLLBACK");
        return { ok: false, code: "staging_alert_approval_invalid" };
      }
      stagingJob = row;
    }
    if (round < alert.round || alert.busy) {
      await client.query("COMMIT");
      return { ok: true };
    }
    if (round !== alert.round || round >= 3) {
      await client.query("ROLLBACK");
      return { ok: false, code: "recovery_limit_reached" };
    }
    const jobs: string[] = [];
    const key = `alert:${alertId}:round:${round}`;
    if (stagingJob) {
      await client.query(
        "UPDATE platform.jobs SET run_after=now(),updated_at=now() WHERE id=$1::uuid",
        [stagingJob.id],
      );
      jobs.push(stagingJob.id);
    } else if (
      [
        "booking_unmapped_room",
        "booking_unmapped_rate",
        "non_acked_booking",
        "booking_not_imported",
      ].includes(alert.eventType)
    ) {
      if (!alert.impact.bookingId || !alert.impact.revisionId) {
        await client.query("ROLLBACK");
        return { ok: false, code: "booking_identity_unknown" };
      }
      const payload = {
        propertyId,
        providerPropertyId: alert.providerPropertyId,
        channelBookingId: alert.impact.bookingId,
        revision: alert.impact.revisionId,
        revisionSource: "webhook_hint",
        pullRequired: true,
        rawPayload: { event: "booking" },
        recoveryAlertId: alertId,
      };
      const job = (
        await client.query<{ id: string }>(
          `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,resource_type,resource_id,correlation_id,max_attempts,payload)
        VALUES($1,'pms.channex.webhooks','channex.ingest-booking','external','pms','channel_booking',$2,$3,5,$4::jsonb)
        ON CONFLICT(queue_name,job_key) DO UPDATE SET job_key=EXCLUDED.job_key RETURNING id::text`,
          [
            key,
            alert.impact.bookingId,
            context.audit.correlationId ?? context.audit.requestId,
            JSON.stringify(payload),
          ],
        )
      ).rows[0]!;
      jobs.push(job.id);
    } else {
      const types: Array<"sync_bookings" | "sync_ari"> =
        alert.eventType === "disconnected_channel" ? ["sync_bookings", "sync_ari"] : ["sync_ari"];
      for (const operationType of types) {
        const result = await enqueue(
          pool,
          now,
          context,
          propertyId,
          {
            commandId: key,
            idempotencyKey: `${key}:${operationType}`,
            operationType,
            recoveryAlertId: alertId,
          },
          client,
        );
        if (!result.ok) throw new Error(result.code);
        jobs.push(result.operation.operationId);
      }
    }
    await client.query(
      `UPDATE pms.channel_operational_alerts SET recovery_round=recovery_round+1,recovery_jobs=$3::uuid[],recovery_started_at=$4 WHERE id=$1::uuid AND property_id=$2::uuid`,
      [alertId, propertyId, jobs, now],
    );
    await client.query(
      `INSERT INTO platform.product_audit_events(audit_key,product,action,occurred_at,tenant_scope,property_id,actor_type,actor_user_id,target_resource_product,target_resource_type,target_resource_id,correlation_id,redacted_payload)
      VALUES($1,'pms','channex.alert.recovery',now(),'property',$2::uuid,'user',$3::uuid,'pms','channel_alert',$4,$5,jsonb_build_object('round',$6::int)) ON CONFLICT(product,audit_key) DO NOTHING`,
      [
        key,
        propertyId,
        context.actor.internalUserId,
        alertId,
        context.audit.correlationId ?? context.audit.requestId,
        round,
      ],
    );
    await client.query("COMMIT");
    return { ok: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
