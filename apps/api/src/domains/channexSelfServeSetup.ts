/**
 * VAY-2656 (self-serve part 2b, screen 2): a hotel's own Channex set-up. The account owner starts it
 * once the ready check (channexSelfServeReadiness.ts) is green; the advancer then moves the hotel's
 * row in pms.channex_self_serve_setups (0581) through its steps:
 *
 * 1. create_property: the enable command creates the Channex property in the hotel's pricing
 *    currency (named in its payload), an `enable` claim and the connected connection; the step reads
 *    the property back from Channex and stops if its currency differs.
 * 2. convert_claim: the API makes that claim `self_serve`, the only source change the 0582 guard
 *    allows, so the hotel is owned from claims; it then queues the plain provisioning command.
 * 3. create_room_types: the worker creates the hotel's Channex room types and their mappings (2a).
 * 4. create_rates: the full syncs the ARI schedule queues create a Channex rate per published offer
 *    of each mapped room (channexPublishedOfferCreate.ts); the step waits until every one is active.
 * 5. open_sales: the hotel's active rates on the current binding open (no channel exists yet, so
 *    nothing sells), which queues the full sync of the year; every rate must open.
 * 6. send: waits until every night of the full sync's window is confirmed for every room (read back
 *    from Channex, the drift check's rule) and the rates have settled: a full sync planned after
 *    sales opened has finished, none is waiting or open, and every date of every open rate has been
 *    delivered on this binding (delivery only re-sends changed dates, so an unchanged date counts).
 *
 * A step that fails or runs too long stops with a code; the owner's Retry runs that step again and
 * queues its work once more (enable, provisioning or a full sync). Nothing is undone on its own.
 */
import { randomUUID } from "node:crypto";
import type { RequestContext } from "@vayada/backend-auth";
import { PMS_INVENTORY_HORIZON_MAX_DAYS } from "@vayada/domain-pms";
import type pg from "pg";
import {
  channexCutOffClosedDates,
  readChannexPropertyCutOff,
} from "../integrations/channexPropertyCutOff.js";
import { channexInitialAriNightsSql } from "./channexInitialAriBatch.js";
import { channexPropertyLocalDate } from "./channexInitialAriDate.js";
import type { ChannexSelfServeReadinessReader } from "./channexSelfServeReadiness.js";
import { enqueuePmsChannexManagementCommandInTransaction } from "./pmsChannexManagementCommandStore.js";
import type { PmsChannexManagementCommandInput } from "./pmsChannexManagementCommands.js";

// VAY-2657: the steps, codes and status the screens read live in the shared self-serve contract.
export { SELF_SERVE_SETUP_STEPS as CHANNEX_SELF_SERVE_STEPS } from "@vayada/domain-pms-channex";
export type {
  SelfServeSetupStep as ChannexSelfServeStep,
  SelfServeSetupFailure as ChannexSelfServeFailure,
  SelfServeSetupProgress as ChannexSelfServeProgress,
  SelfServeSetup as ChannexSelfServeSetup,
} from "@vayada/domain-pms-channex";
import {
  SELF_SERVE_SETUP_STEPS as CHANNEX_SELF_SERVE_STEPS,
  type SelfServeSetupStep as ChannexSelfServeStep,
  type SelfServeSetupFailure as ChannexSelfServeFailure,
  type SelfServeSetupProgress as ChannexSelfServeProgress,
  type SelfServeSetup as ChannexSelfServeSetup,
  type SelfServeRetryRefusal,
  type SelfServeStartRefusal,
} from "@vayada/domain-pms-channex";
import { selfServeRunnerCondition } from "./channexSelfServeHotels.js";

// The 409 codes come from the shared contract, so the screens word every one of them.
export type ChannexSelfServeStartResult =
  | { ok: true; setup: ChannexSelfServeSetup }
  | { ok: false; code: SelfServeStartRefusal };

export type ChannexSelfServeRetryResult =
  | { ok: true; setup: ChannexSelfServeSetup }
  | { ok: false; code: SelfServeRetryRefusal };

type Client = pg.PoolClient;
type Pool = Pick<pg.Pool, "connect" | "query">;
type SetupRow = {
  propertyId: string;
  step: ChannexSelfServeStep;
  status: "running" | "stopped" | "done";
  failureCode: ChannexSelfServeFailure | null;
  startedBy: string;
  enableJobId: string;
  provisionJobId: string | null;
  claimId: string | null;
  salesOpenedAt: Date | null;
  attempt: number;
  progress: ChannexSelfServeProgress;
  stepStartedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  now: Date;
};

const SETUP_COLUMNS = `property_id::text AS "propertyId", step, status, failure_code AS "failureCode",
  started_by::text AS "startedBy", enable_job_id::text AS "enableJobId",
  provision_job_id::text AS "provisionJobId", claim_id::text AS "claimId",
  sales_opened_at AS "salesOpenedAt", attempt, progress, step_started_at AS "stepStartedAt",
  created_at AS "createdAt", updated_at AS "updatedAt", clock_timestamp() AS now`;

/** How long a step may wait for the worker or the syncs before it stops (step_timed_out). */
const STEP_LIMIT_MS: Readonly<Record<Exclude<ChannexSelfServeStep, "create_rates">, number>> = {
  create_property: 2 * 3_600_000,
  convert_claim: 2 * 3_600_000,
  create_room_types: 2 * 3_600_000,
  open_sales: 2 * 3_600_000,
  send: 6 * 3_600_000,
  ready: Number.POSITIVE_INFINITY,
};
/** Creating the rates: a base, plus a share per published rate and per room type. */
const CREATE_RATES_LIMIT_MS = {
  // VAY-2679: a rate's first closed prices and a room type's free rooms go to Channex in batches. Live,
  // a rate was active about 2 minutes after the save; 10 minutes each leaves room for a slow day.
  batched: { base: 3_600_000, rate: 10 * 60_000, roomType: 10 * 60_000 },
  // PMS_CHANNEX_SELF_SERVE_BATCH=false, the way back: one night per request, 8 s apart (499 nights a
  // rate), and the free rooms about as slowly, so over an hour per rate.
  nightByNight: { base: 3 * 3_600_000, rate: 75 * 60_000, roomType: 45 * 60_000 },
} as const;
const stepLimitMs = (
  step: ChannexSelfServeStep,
  progress: ChannexSelfServeProgress,
  nightByNight: boolean,
) => {
  if (step !== "create_rates") return STEP_LIMIT_MS[step];
  const limit = CREATE_RATES_LIMIT_MS[nightByNight ? "nightByNight" : "batched"];
  return (
    limit.base +
    (progress.rates?.total ?? 0) * limit.rate +
    (progress.roomTypes?.total ?? 0) * limit.roomType
  );
};
const FAILED_JOB = ["dead_lettered", "failed", "canceled"];
const WAITING_JOB = ["pending", "running"];

export type ChannexSelfServeSetupDependencies = Readonly<{
  pool: Pool;
  readiness: ChannexSelfServeReadinessReader;
  /** The pilot list: a hotel taken off it stops moving (its row stays as it is). */
  pilotIds: () => readonly string[] | null;
  /** Hotels the runner never moves, also with every hotel open (channexSelfServeHotels.ts). */
  neverIds?: () => readonly string[];
  /** One Channex GET (the property's currency and cut-off); never a write. */
  channexGet: (path: string) => Promise<unknown>;
  /** Called after a claim became self-serve, so the hotel is owned before the next worker claim. */
  ownershipChanged?: () => Promise<void>;
  /** The worker sends new rates one night per request (PMS_CHANNEX_SELF_SERVE_BATCH off), so the rates
   * step gets its old, longer limit (VAY-2679). */
  nightByNight?: boolean;
}>;

export function createChannexSelfServeSetup(dependencies: ChannexSelfServeSetupDependencies) {
  const { pool } = dependencies;

  async function read(client: Pick<Client, "query">, propertyId: string, lock = false) {
    return (
      await client.query<SetupRow>(
        `SELECT ${SETUP_COLUMNS} FROM pms.channex_self_serve_setups WHERE property_id = $1::uuid
         ${lock ? "FOR UPDATE" : ""}`,
        [propertyId],
      )
    ).rows[0];
  }

  return {
    /** The hotel's set-up, or null before Start. Reads the row only. */
    async get(propertyId: string) {
      const row = await read(pool, propertyId);
      return row ? view(row) : null;
    },

    /** Owner only, pilot only (the route checks both). Writes the row and queues enable together. */
    async start(context: RequestContext, propertyId: string): Promise<ChannexSelfServeStartResult> {
      const readiness = await dependencies.readiness.read(propertyId);
      if (!readiness?.ready) return { ok: false, code: "not_ready" };
      const actor = context.actor.internalUserId;
      if (!actor) return { ok: false, code: "command_refused" };
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT id FROM hotel_catalog.properties WHERE id = $1::uuid FOR UPDATE",
          [propertyId],
        );
        if (await read(client, propertyId)) {
          await client.query("ROLLBACK");
          return { ok: false, code: "setup_exists" };
        }
        const enabled = await enqueue(client, context, propertyId, {
          operationType: "enable",
          idempotencyKey: `self-serve:enable:${propertyId}:1`,
          propertyCurrency: await pricingCurrency(client, propertyId),
        });
        if (!enabled.ok) {
          await client.query("ROLLBACK");
          return {
            ok: false,
            code:
              enabled.code === "channex_binding_exists" ||
              enabled.code === "channex_historical_binding_required"
                ? enabled.code
                : "command_refused",
          };
        }
        await client.query(
          `INSERT INTO pms.channex_self_serve_setups(property_id, step, status, started_by, enable_job_id)
           VALUES ($1::uuid, 'create_property', 'running', $2::uuid, $3::uuid)`,
          [propertyId, actor, enabled.operation.operationId],
        );
        await audit(client, propertyId, { user: actor }, "pms.channex.self_serve.started", {
          enableJobId: enabled.operation.operationId,
        });
        const row = await read(client, propertyId);
        await client.query("COMMIT");
        return { ok: true, setup: view(row!) };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    /** Owner only. Runs the stopped step again and queues its work once more. */
    async retry(context: RequestContext, propertyId: string): Promise<ChannexSelfServeRetryResult> {
      const actor = context.actor.internalUserId;
      if (!actor) return { ok: false, code: "command_refused" };
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const row = await read(client, propertyId, true);
        if (!row || row.status !== "stopped") {
          await client.query("ROLLBACK");
          return { ok: false, code: row ? "not_stopped" : "setup_missing" };
        }
        // A revoked binding is final: starting over is vayada's decision, never a Retry.
        if (row.failureCode === "revoked") {
          await client.query("ROLLBACK");
          return { ok: false, code: "revoked" };
        }
        const attempt = row.attempt + 1;
        let enableJobId = row.enableJobId,
          provisionJobId = row.provisionJobId;
        let queued: Awaited<ReturnType<typeof enqueue>> | null = null;
        // A command that failed, or a step whose work came to nothing, is queued again; a command
        // still waiting is just waited for again.
        if (
          row.step === "create_property" &&
          !WAITING_JOB.includes((await jobStatus(client, row.enableJobId)) ?? "dead_lettered")
        ) {
          queued = await enqueue(client, context, propertyId, {
            operationType: "enable",
            idempotencyKey: `self-serve:enable:${propertyId}:${attempt}`,
            propertyCurrency: await pricingCurrency(client, propertyId),
          });
          if (queued.ok) enableJobId = queued.operation.operationId;
        }
        if (
          row.step === "create_room_types" &&
          !WAITING_JOB.includes((await jobStatus(client, row.provisionJobId)) ?? "dead_lettered")
        ) {
          queued = await enqueue(client, context, propertyId, {
            operationType: "provision",
            idempotencyKey: `self-serve:room-types:${propertyId}:${attempt}`,
          });
          if (queued.ok) provisionJobId = queued.operation.operationId;
        }
        // Rates and the send come from full syncs; one more is queued (it joins one already queued).
        if (row.step === "create_rates" || row.step === "send")
          queued = await enqueue(client, context, propertyId, {
            operationType: "sync_ari",
            idempotencyKey: `self-serve:sync:${propertyId}:${attempt}`,
          });
        if (queued && !queued.ok) {
          await client.query("ROLLBACK");
          return { ok: false, code: "command_refused" };
        }
        await client.query(
          `UPDATE pms.channex_self_serve_setups
           SET status = 'running', failure_code = NULL, attempt = $2, enable_job_id = $3::uuid,
             provision_job_id = $4::uuid, step_started_at = now(), updated_at = now()
           WHERE property_id = $1::uuid`,
          [propertyId, attempt, enableJobId, provisionJobId],
        );
        await audit(client, propertyId, { user: actor }, "pms.channex.self_serve.retried", {
          step: row.step,
          failureCode: row.failureCode,
          attempt,
        });
        const updated = await read(client, propertyId);
        await client.query("COMMIT");
        return { ok: true, setup: view(updated!) };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    /** Moves one hotel's running set-up as far as it can go now. Skips a row another runner holds. */
    async advance(propertyId: string): Promise<ChannexSelfServeStep | null> {
      const client = await pool.connect();
      try {
        for (let moves = 0; moves < CHANNEX_SELF_SERVE_STEPS.length; moves += 1) {
          await client.query("BEGIN");
          const row = (
            await client.query<SetupRow>(
              `SELECT ${SETUP_COLUMNS} FROM pms.channex_self_serve_setups
               WHERE property_id = $1::uuid AND status = 'running' FOR UPDATE SKIP LOCKED`,
              [propertyId],
            )
          ).rows[0];
          if (!row) {
            await client.query("ROLLBACK");
            return null;
          }
          const next = await step(client, row);
          if (next.progress)
            await client.query(
              `UPDATE pms.channex_self_serve_setups SET progress = progress || $2::jsonb
               WHERE property_id = $1::uuid`,
              [propertyId, JSON.stringify(next.progress)],
            );
          if (next.kind === "wait") {
            if (
              row.now.getTime() - row.stepStartedAt.getTime() >
              stepLimitMs(
                row.step,
                { ...row.progress, ...next.progress },
                dependencies.nightByNight === true,
              )
            )
              await stop(client, row, "step_timed_out");
            await client.query("COMMIT");
            return row.step;
          }
          if (next.kind === "stop") {
            await stop(client, row, next.code);
            await client.query("COMMIT");
            return row.step;
          }
          await client.query(
            `UPDATE pms.channex_self_serve_setups
             SET step = $2, status = CASE WHEN $2 = 'ready' THEN 'done' ELSE 'running' END,
               claim_id = COALESCE($3::uuid, claim_id),
               provision_job_id = COALESCE($4::uuid, provision_job_id),
               sales_opened_at = COALESCE($5::timestamptz, sales_opened_at),
               step_started_at = now(), updated_at = now()
             WHERE property_id = $1::uuid`,
            [
              propertyId,
              next.step,
              next.claimId ?? null,
              next.provisionJobId ?? null,
              next.salesOpenedAt ?? null,
            ],
          );
          if (next.step === "ready")
            await audit(
              client,
              propertyId,
              { system: row.startedBy },
              "pms.channex.self_serve.ready",
              {},
            );
          await client.query("COMMIT");
          if (next.ownershipChanged) await dependencies.ownershipChanged?.();
          if (next.step === "ready") return "ready";
        }
        return null;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    /** The pilot hotels whose set-up is running, oldest step first (the runner's work list). */
    async running(limit = 20): Promise<string[]> {
      const pilot = dependencies.pilotIds();
      if (pilot && !pilot.length) return [];
      const never = dependencies.neverIds?.() ?? [];
      return (
        await pool.query<{ propertyId: string }>(
          `SELECT property_id::text AS "propertyId" FROM pms.channex_self_serve_setups
           WHERE status = 'running' AND ${selfServeRunnerCondition(2, 3)}
           ORDER BY step_started_at LIMIT $1`,
          [limit, pilot, never],
        )
      ).rows.map((row) => row.propertyId);
    },
  };

  type Move = { progress?: ChannexSelfServeProgress } & (
    | { kind: "wait" }
    | { kind: "stop"; code: ChannexSelfServeFailure }
    | {
        kind: "next";
        step: ChannexSelfServeStep;
        claimId?: string;
        provisionJobId?: string;
        salesOpenedAt?: Date;
        ownershipChanged?: boolean;
      }
  );

  async function step(client: Client, row: SetupRow): Promise<Move> {
    switch (row.step) {
      case "create_property": {
        const status = await jobStatus(client, row.enableJobId);
        if (status === null || FAILED_JOB.includes(status))
          return { kind: "stop", code: "channex_property_failed" };
        if (status !== "succeeded") return { kind: "wait" };
        // The enable job writes its claim and connection together (pmsChannexManagementTargetState).
        const claim = (
          await client.query<{ id: string; externalPropertyId: string }>(
            `SELECT claim.id::text AS id, claim.external_property_id AS "externalPropertyId"
             FROM pms.channel_binding_claims claim
             JOIN pms.channel_connections connection ON connection.property_id = claim.property_id
               AND connection.provider = claim.provider
               AND connection.external_property_id = claim.external_property_id
               AND connection.connection_status = 'connected'
             WHERE claim.property_id = $1::uuid AND claim.provider = 'channex'
               AND claim.claim_state = 'active' AND claim.claim_source = 'enable'`,
            [row.propertyId],
          )
        ).rows[0];
        if (!claim) return { kind: "stop", code: "channex_property_missing" };
        // The property Channex holds must be in the pricing currency the rates will use.
        let currency: unknown;
        try {
          const body = (await dependencies.channexGet(
            `/api/v1/properties/${encodeURIComponent(claim.externalPropertyId)}`,
          )) as { data?: { attributes?: { currency?: unknown } } } | null;
          currency = body?.data?.attributes?.currency;
        } catch {
          return { kind: "wait" };
        }
        return currency === (await pricingCurrency(client, row.propertyId))
          ? { kind: "next", step: "convert_claim", claimId: claim.id }
          : { kind: "stop", code: "channex_currency_mismatch" };
      }
      case "convert_claim": {
        // Only with 0582's guard in place: it allows this one change and audits it.
        const guarded = (
          await client.query(
            `SELECT 1 FROM pg_catalog.pg_trigger
             WHERE tgrelid = to_regclass('pms.channel_binding_claims')
               AND tgname = 'channex_claim_source_guard' AND NOT tgisinternal`,
          )
        ).rows.length;
        if (!guarded) return { kind: "stop", code: "claim_guard_missing" };
        const claim = (
          await client.query<{ source: string; state: string }>(
            `SELECT claim_source AS source, claim_state AS state FROM pms.channel_binding_claims
             WHERE id = $1::uuid AND property_id = $2::uuid FOR UPDATE`,
            [row.claimId, row.propertyId],
          )
        ).rows[0];
        if (!claim || claim.state !== "active" || !["enable", "self_serve"].includes(claim.source))
          return { kind: "stop", code: "claim_changed" };
        if (claim.source === "enable")
          await client.query(
            `UPDATE pms.channel_binding_claims SET claim_source = 'self_serve', updated_at = now()
             WHERE id = $1::uuid`,
            [row.claimId],
          );
        const queued = await enqueue(client, setupContext(row), row.propertyId, {
          operationType: "provision",
          idempotencyKey: `self-serve:room-types:${row.propertyId}:${row.attempt}`,
        });
        return queued.ok
          ? {
              kind: "next",
              step: "create_room_types",
              provisionJobId: queued.operation.operationId,
              ownershipChanged: true,
            }
          : { kind: "stop", code: "room_types_failed" };
      }
      case "create_room_types": {
        const status = await jobStatus(client, row.provisionJobId);
        if (status === null || FAILED_JOB.includes(status))
          return { kind: "stop", code: "room_types_failed" };
        if (status !== "succeeded") return { kind: "wait" };
        const roomTypes = await roomTypeProgress(client, row.propertyId);
        return roomTypes.total > 0 && roomTypes.done === roomTypes.total
          ? { kind: "next", step: "create_rates", progress: { roomTypes } }
          : { kind: "stop", code: "room_types_incomplete", progress: { roomTypes } };
      }
      case "create_rates": {
        const rates = await rateProgress(client, row.propertyId);
        if (rates.total > 0 && rates.done === rates.total)
          return { kind: "next", step: "open_sales", progress: { rates } };
        return (await syncDeadLettered(client, row.propertyId, row.stepStartedAt))
          ? { kind: "stop", code: "rates_failed", progress: { rates } }
          : { kind: "wait", progress: { rates } };
      }
      case "open_sales": {
        // The handover's open-sales rule (channexHandover.ts planChannexSales): the hotel's rates
        // whose active version is on the connected connection's current binding, here for a
        // self-serve claim. Every rate the step waited for must open.
        const opened = (
          await client.query<{ id: string }>(
            `UPDATE pms.channex_offer_targets target
             SET sales_state = 'open', sales_state_changed_at = clock_timestamp()
             FROM pms.channex_offer_target_versions version, pms.channel_connections connection,
               pms.channel_binding_claims claim
             WHERE target.property_id = $1::uuid AND target.sales_state <> 'open'
               AND version.target_id = target.id AND version.version = target.active_version
               AND connection.id = target.connection_id
               AND connection.binding_generation = version.binding_generation
               AND connection.connection_status = 'connected'
               AND claim.property_id = connection.property_id AND claim.provider = connection.provider
               AND claim.external_property_id = connection.external_property_id
               AND claim.claim_state = 'active' AND claim.claim_source = 'self_serve'
             RETURNING target.id::text AS id`,
            [row.propertyId],
          )
        ).rows.map((target) => target.id);
        const rates = await rateProgress(client, row.propertyId, true);
        if (rates.total === 0 || rates.done < rates.total)
          return { kind: "stop", code: "sales_not_opened", progress: { rates } };
        await audit(client, row.propertyId, { system: row.startedBy }, "pms.channex.sales.open", {
          source: "self_serve",
          targetIds: opened,
        });
        const now = (await client.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]!;
        return { kind: "next", step: "send", salesOpenedAt: now.now };
      }
      case "send": {
        const send = await sendProgress(client, row, dependencies.channexGet);
        if (!send) return { kind: "wait" };
        const progress = { nights: { done: send.done, total: send.total } };
        if (send.total > 0 && send.done === send.total && send.settled)
          return { kind: "next", step: "ready", progress };
        // A retry starts a fresh step: an older dead letter doesn't stop it again.
        const since =
          row.stepStartedAt > row.salesOpenedAt! ? row.stepStartedAt : row.salesOpenedAt!;
        return (await syncDeadLettered(client, row.propertyId, since))
          ? { kind: "stop", code: "send_failed", progress }
          : { kind: "wait", progress };
      }
      case "ready":
        return { kind: "wait" };
    }
  }

  async function stop(client: Client, row: SetupRow, code: ChannexSelfServeFailure) {
    await client.query(
      `UPDATE pms.channex_self_serve_setups
       SET status = 'stopped', failure_code = $2, updated_at = now() WHERE property_id = $1::uuid`,
      [row.propertyId, code],
    );
    await audit(
      client,
      row.propertyId,
      { system: row.startedBy },
      "pms.channex.self_serve.stopped",
      {
        step: row.step,
        failureCode: code,
        attempt: row.attempt,
      },
    );
  }
}

function view(row: SetupRow): ChannexSelfServeSetup {
  return {
    propertyId: row.propertyId,
    step: row.step,
    status: row.status,
    failureCode: row.failureCode,
    attempt: row.attempt,
    stepStartedAt: row.stepStartedAt.toISOString(),
    salesOpenedAt: row.salesOpenedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    progress: row.progress,
  };
}

function enqueue(
  client: Client,
  context: RequestContext,
  propertyId: string,
  input: Omit<PmsChannexManagementCommandInput, "commandId">,
) {
  return enqueuePmsChannexManagementCommandInTransaction(client, context, propertyId, {
    commandId: randomUUID(),
    ...input,
  });
}

async function pricingCurrency(client: Pick<Client, "query">, propertyId: string) {
  return (
    await client.query<{ currency: string }>(
      "SELECT currency FROM pms.property_pricing_settings WHERE property_id = $1::uuid",
      [propertyId],
    )
  ).rows[0]?.currency;
}

async function jobStatus(client: Pick<Client, "query">, jobId: string | null) {
  if (!jobId) return null;
  return (
    (
      await client.query<{ status: string }>(
        "SELECT status FROM platform.jobs WHERE id = $1::uuid",
        [jobId],
      )
    ).rows[0]?.status ?? null
  );
}

/** The set-up's own commands carry the owner who pressed Start as their actor. */
function setupContext(row: SetupRow) {
  return {
    actor: { internalUserId: row.startedBy },
    audit: {
      requestId: `self-serve:${row.propertyId}:${row.attempt}`,
      correlationId: `self-serve:${row.propertyId}`,
    },
  } as RequestContext;
}

/** A full sync of the hotel that gave up since the given time. */
async function syncDeadLettered(client: Pick<Client, "query">, propertyId: string, since: Date) {
  return (
    (
      await client.query(
        `SELECT 1 FROM platform.jobs WHERE property_id = $1::uuid
           AND queue_name = 'pms.channex.management' AND job_type = 'channex.sync_ari'
           AND status = 'dead_lettered' AND finished_at >= $2::timestamptz LIMIT 1`,
        [propertyId, since],
      )
    ).rows.length > 0
  );
}

/** Sellable room types (the provisioning query) with an active mapping on the hotel's connection. */
async function roomTypeProgress(client: Pick<Client, "query">, propertyId: string) {
  return (
    await client.query<{ total: number; done: number }>(
      `SELECT count(*)::integer AS total, count(mapping.id)::integer AS done
       FROM pms.room_types room
       LEFT JOIN pms.channel_connections connection ON connection.property_id = room.property_id
         AND connection.provider = 'channex'
       LEFT JOIN pms.channel_room_type_mappings mapping ON mapping.connection_id = connection.id
         AND mapping.room_type_id = room.id AND mapping.status = 'active'
       WHERE room.property_id = $1::uuid AND room.active
         AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
           WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)
         AND EXISTS (SELECT 1 FROM pms.rooms unit
           WHERE unit.room_type_id = room.id AND unit.status <> 'retired')`,
      [propertyId],
    )
  ).rows[0]!;
}

/** Every published offer of every mapped room, and how many have an active Channex rate on the
 * connection's current binding and the mapped Channex room (open ones only, once sales opened).
 * An offer switched off in the PMS gets no rate and isn't waited for (VAY-2698). */
async function rateProgress(client: Pick<Client, "query">, propertyId: string, open = false) {
  return (
    await client.query<{ total: number; done: number }>(
      `WITH offers AS (
         SELECT room.room_type_id, offer->>'id' AS offer_id, mapping.external_room_type_id,
           connection.id AS connection_id, connection.binding_generation
         FROM pms.pricing_v2_heads head
         JOIN pms.pricing_v2_rooms room
           ON room.property_id = head.property_id AND room.revision = head.revision
         CROSS JOIN LATERAL jsonb_array_elements(room.configuration->'offers') offer
         JOIN pms.channel_connections connection ON connection.property_id = head.property_id
           AND connection.provider = 'channex'
         JOIN pms.channel_room_type_mappings mapping ON mapping.connection_id = connection.id
           AND mapping.room_type_id = room.room_type_id AND mapping.status = 'active'
         WHERE head.property_id = $1::uuid AND head.revision > 0
           AND offer->>'sale' IS DISTINCT FROM 'not_sold')
       SELECT count(*)::integer AS total,
         count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM pms.channex_offer_targets target
           JOIN pms.channex_offer_target_versions version
             ON version.target_id = target.id AND version.version = target.active_version
           WHERE target.property_id = $1::uuid AND target.connection_id = offers.connection_id
             AND target.room_type_id = offers.room_type_id AND target.offer_id = offers.offer_id
             AND version.binding_generation = offers.binding_generation
             AND version.external_room_type_id = offers.external_room_type_id
             AND (NOT $2::boolean OR target.sales_state = 'open')))::integer AS done
       FROM offers`,
      [propertyId, open],
    )
  ).rows[0]!;
}

/**
 * The full sync's window (hotel today through today+365, no further than the materialized
 * calendar). Availability: every mapped, active, unclosed room's night has its latest send confirmed
 * by Channex with the count the PMS has now (the drift check's rule), except nights Channex's cut-off
 * closed (the sync never sends them; read with one GET). Rates: Channex has no rate read-back, and
 * delivery only re-sends changed dates, so a rate date counts once it was delivered on this binding,
 * and the rates are settled once a full sync planned after sales opened has finished, none is
 * waiting or running, and no delivery is open. Null when it can't be read now.
 */
async function sendProgress(
  client: Pick<Client, "query">,
  row: SetupRow,
  channexGet: (path: string) => Promise<unknown>,
) {
  const scope = (
    await client.query<{
      timeZone: string;
      through: string;
      connectionId: string;
      generation: string;
      externalPropertyId: string;
    }>(
      `SELECT calendar.property_time_zone AS "timeZone", coverage.coverage_through::text AS through,
         connection.id::text AS "connectionId", connection.binding_generation::text AS generation,
         connection.external_property_id AS "externalPropertyId"
       FROM pms.inventory_materialization_coverage coverage
       JOIN pms.operating_calendar_revisions calendar ON calendar.property_id = coverage.property_id
         AND calendar.calendar_revision = coverage.calendar_revision
       JOIN pms.channel_connections connection ON connection.property_id = coverage.property_id
         AND connection.provider = 'channex' AND connection.external_property_id IS NOT NULL
       WHERE coverage.property_id = $1::uuid`,
      [row.propertyId],
    )
  ).rows[0];
  const localToday = scope ? channexPropertyLocalDate(scope.timeZone, row.now) : null;
  if (!scope || !localToday) return null;
  const horizon = addDays(localToday, PMS_INVENTORY_HORIZON_MAX_DAYS - 1);
  const through = scope.through < horizon ? scope.through : horizon;
  let firstNight = localToday;
  try {
    const cutOff = await readChannexPropertyCutOff(scope.externalPropertyId, (_method, path) =>
      channexGet(path),
    );
    const closed = channexCutOffClosedDates(cutOff, row.now)?.through ?? null;
    if (closed && closed >= firstNight) firstNight = addDays(closed, 1);
  } catch {
    return null;
  }
  const counts = (
    await client.query<{
      nights: number;
      confirmed: number;
      dates: number;
      delivered: number;
      synced: boolean;
      busy: boolean;
    }>(
      `WITH rooms AS (
         SELECT mapping.id AS mapping_id, mapping.room_type_id, mapping.external_room_type_id
         FROM pms.channel_room_type_mappings mapping
         JOIN pms.room_types room ON room.id = mapping.room_type_id AND room.active
         WHERE mapping.connection_id = $2::uuid AND mapping.status = 'active'
           AND NOT EXISTS (SELECT 1 FROM pms.room_type_closures closure
             WHERE closure.property_id = room.property_id AND closure.room_type_id = room.id)),
       nights AS (
         SELECT rooms.*, night::date AS service_date
         FROM rooms CROSS JOIN generate_series($4::date, $5::date, interval '1 day') night),
       sends AS (
         SELECT DISTINCT ON (send.external_room_type_id, send.service_date) send.*
         FROM (
           SELECT attempt.id, attempt.state, attempt.external_room_type_id, attempt.service_date,
             attempt.available_count, attempt.created_at,
             EXISTS (SELECT 1 FROM pms.channex_room_availability_reconciliation_attestations a
               WHERE a.attempt_id = attempt.id) AS confirmed
           FROM pms.channex_room_availability_attempts attempt
           WHERE attempt.state <> 'not_sent' AND attempt.property_id = $1::uuid
             AND attempt.connection_id = $2::uuid AND attempt.binding_generation = $3::uuid
             AND attempt.service_date BETWEEN $4::date AND $5::date
           UNION ALL
           SELECT night.delivery_id, delivery.state, night.external_room_type_id, night.service_date,
             night.available_count, night.created_at,
             delivery.reconciliation_evidence->>'completionBasis' = 'finished_task_fifo'
               AND EXISTS (SELECT 1 FROM pms.channex_room_availability_delivery_night_checks c
                 WHERE c.delivery_id = night.delivery_id
                   AND c.external_room_type_id = night.external_room_type_id
                   AND c.service_date = night.service_date AND c.outcome = 'confirmed'
                   AND c.observed_count = night.available_count)
           FROM pms.channex_room_availability_delivery_nights night
           JOIN pms.channex_room_availability_deliveries delivery ON delivery.id = night.delivery_id
           WHERE delivery.state <> 'released' AND night.property_id = $1::uuid
             AND night.connection_id = $2::uuid AND night.binding_generation = $3::uuid
             AND night.service_date BETWEEN $4::date AND $5::date) send
         ORDER BY send.external_room_type_id, send.service_date, send.created_at DESC, send.id DESC),
       rates AS (
         SELECT target.id AS target_id, version.external_rate_plan_id
         FROM pms.channex_offer_targets target
         JOIN pms.channex_offer_target_versions version
           ON version.target_id = target.id AND version.version = target.active_version
         WHERE target.property_id = $1::uuid AND target.connection_id = $2::uuid
           AND target.sales_state = 'open' AND version.binding_generation = $3::uuid),
       rate_dates AS (
         SELECT rates.*, day::date AS service_date
         FROM rates CROSS JOIN generate_series($6::date, $5::date, interval '1 day') day),
       -- VAY-2679: the nights the rates' first uploads prove, expanded once (one upload may prove
       -- many nights, as readLastSent counts them), then looked up by hash.
       proven AS MATERIALIZED (
         SELECT attempt.target_id, attempt.external_rate_plan_id, nights.service_date
         FROM pms.channex_offer_ari_attempts attempt
         JOIN rates ON rates.target_id = attempt.target_id
         CROSS JOIN ${channexInitialAriNightsSql("attempt")} nights
         WHERE attempt.state = 'reconciled'
           AND attempt.reconciliation_evidence->>'completionBasis' = 'finished_task_fifo'
           AND attempt.binding_generation = $3::uuid
           AND nights.service_date BETWEEN $6::date AND $5::date)
       SELECT
         (SELECT count(*) FROM nights)::integer AS nights,
         (SELECT count(*) FROM nights JOIN sends ON sends.external_room_type_id = nights.external_room_type_id
            AND sends.service_date = nights.service_date
          JOIN pms.inventory_days inventory ON inventory.property_id = $1::uuid
            AND inventory.room_type_id = nights.room_type_id AND inventory.stay_date = nights.service_date
          WHERE sends.state = 'reconciled' AND sends.confirmed
            AND inventory.available_count = sends.available_count)::integer AS confirmed,
         (SELECT count(*) FROM rate_dates)::integer AS dates,
         (SELECT count(*) FROM rate_dates WHERE EXISTS (
            SELECT 1 FROM pms.channex_offer_ari_delivery_dates day
            JOIN pms.channex_offer_ari_deliveries delivery ON delivery.id = day.delivery_id
            WHERE delivery.target_id = rate_dates.target_id AND delivery.state = 'reconciled'
              AND delivery.reconciliation_evidence->>'completionBasis' = 'finished_task_fifo'
              AND day.binding_generation = $3::uuid
              AND day.external_rate_plan_id = rate_dates.external_rate_plan_id
              AND day.service_date = rate_dates.service_date)
          OR (rate_dates.target_id, rate_dates.external_rate_plan_id, rate_dates.service_date)
            IN (SELECT target_id, external_rate_plan_id, service_date FROM proven))::integer AS delivered,
         EXISTS (SELECT 1 FROM platform.jobs job WHERE job.property_id = $1::uuid
           AND job.queue_name = 'pms.channex.management' AND job.job_type = 'channex.sync_ari'
           AND job.status = 'succeeded' AND job.created_at > $7::timestamptz
           AND COALESCE(job.payload->'restrictionsOnly', 'false'::jsonb) = 'false'::jsonb) AS synced,
         EXISTS (SELECT 1 FROM platform.jobs job WHERE job.property_id = $1::uuid
             AND job.queue_name = 'pms.channex.management' AND job.job_type = 'channex.sync_ari'
             AND job.status IN ('pending', 'running'))
           OR EXISTS (SELECT 1 FROM pms.channex_offer_ari_deliveries delivery
             JOIN rates ON rates.target_id = delivery.target_id WHERE delivery.state = 'unresolved')
           OR EXISTS (SELECT 1 FROM pms.channex_offer_ari_attempts attempt
             JOIN rates ON rates.target_id = attempt.target_id WHERE attempt.state = 'unresolved')
           AS busy`,
      [
        row.propertyId,
        scope.connectionId,
        scope.generation,
        firstNight,
        through,
        localToday,
        row.salesOpenedAt ?? row.now,
      ],
    )
  ).rows[0]!;
  return {
    done: counts.confirmed + counts.delivered,
    total: counts.nights + counts.dates,
    settled: counts.synced && !counts.busy,
  };
}

/** Start and Retry are the owner's; the runner's own steps are the system's, for that owner. */
async function audit(
  client: Pick<Client, "query">,
  propertyId: string,
  actor: { user: string } | { system: string },
  action: string,
  payload: Record<string, unknown>,
) {
  const user = "user" in actor ? actor.user : null;
  await client.query(
    `INSERT INTO platform.product_audit_events(audit_key, product, action, occurred_at,
       tenant_scope, property_id, actor_type, actor_user_id, target_resource_product,
       target_resource_type, target_resource_id, redacted_payload)
     VALUES ($1, 'pms', $2, clock_timestamp(), 'property', $3::uuid, $4, $5::uuid, 'pms',
       'channex_self_serve_setup', $3::text, $6::jsonb)`,
    [
      `${action}:${propertyId}:${randomUUID()}`,
      action,
      propertyId,
      user ? "user" : "system",
      user,
      JSON.stringify("system" in actor ? { ...payload, startedBy: actor.system } : payload),
    ],
  );
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** VAY-2656: one Channex GET for the set-up (property currency, cut-off); it never writes. */
export function createChannexSelfServeGet(apiBaseUrl: string, apiKey: string) {
  return async (path: string): Promise<unknown> => {
    const response = await fetch(new URL(path, apiBaseUrl), {
      method: "GET",
      headers: { "user-api-key": apiKey, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`channex_read_${response.status}`);
    return response.json();
  };
}
