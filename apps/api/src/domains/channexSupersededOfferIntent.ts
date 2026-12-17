import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import type { ChannexPricingJobLeaseInput } from "../jobs/pmsChannexPricingJobLease.js";
import { lockChannexPricingPropertyAuthority } from "./channexPricingPropertyAuthority.js";
import {
  channexCreationReceiptsResolved,
  readChannexCreationReceiptIdentity,
} from "./channexCreationReceiptGate.js";
import { lockPmsInventoryMutationScope } from "./pmsInventoryMutationLock.js";

/** Lock waits and serialization conflicts clear on a later attempt, so the job retries them. */
const RETRYABLE_SQLSTATES = new Set(["55P03", "40001", "40P01"]);

type Scope = {
  propertyId: string;
  connectionId: string;
  claimId: string;
  externalPropertyId: string;
  publicationRevision: number;
  targetId: string;
  intentId: string;
  roomTypeId: string;
  offerPresent: boolean;
  primaryOccupancy?: number;
  /** The Channex rate configuration the current publication plans for this intent's offer and
   * primary occupancy (as JSON), when it plans one. */
  providerConfiguration?: unknown;
};

/** Retire only a superseded closed intent under the target lock shared by create/ARI receipts. */
export async function retireSupersededChannexOfferIntent(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  scope: Scope,
) {
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query("SET LOCAL statement_timeout='5s'");
    await client.query("SET LOCAL lock_timeout='150ms'");
    // The pricing lock first, as every price save and the publication reader take it: once it is
    // granted, the head revision cannot change until commit (the snapshot may predate a save that
    // committed during the wait; a later revision only makes a pending intent more stale). The
    // Channex worker login may read pms.pricing_v2_heads but not lock its rows (row locks need
    // UPDATE; VAY-2108).
    await lockPmsInventoryMutationScope(client, scope.propertyId);
    const authority = await lockChannexPricingPropertyAuthority(client, lease);
    if (
      authority.kind !== "authorized" ||
      authority.lease.propertyId !== scope.propertyId ||
      authority.lease.operationType !== "sync_ari" ||
      authority.connectionId !== scope.connectionId ||
      authority.claimId !== scope.claimId ||
      authority.externalPropertyId !== scope.externalPropertyId
    )
      return { kind: "unavailable" as const, reason: "authority_unavailable" };
    const target = (
      await client.query<{ id: string; active_version: string | null }>(
        `SELECT id,active_version FROM pms.channex_offer_targets
       WHERE id=$1 AND property_id=$2 AND connection_id=$3 AND room_type_id=$4
       FOR UPDATE NOWAIT`,
        [scope.targetId, scope.propertyId, scope.connectionId, scope.roomTypeId],
      )
    ).rows[0];
    if (!target) return { kind: "unavailable" as const, reason: "target_unavailable" };
    const intent = (
      await client.query<{
        proposal: {
          publicationRevision?: number;
          bindingGeneration?: string;
          externalPropertyId?: string;
          primaryOccupancy?: number;
          providerConfiguration?: unknown;
          expectedActiveVersion?: unknown;
        };
      }>(
        `SELECT proposal FROM pms.channex_offer_target_intents
       WHERE id=$1 AND target_id=$2 AND status='pending' FOR UPDATE NOWAIT`,
        [scope.intentId, target.id],
      )
    ).rows[0];
    if (!intent) return { kind: "unavailable" as const, reason: "intent_unavailable" };
    const head = (
      await client.query<{ revision: number }>(
        "SELECT revision FROM pms.pricing_v2_heads WHERE property_id=$1",
        [scope.propertyId],
      )
    ).rows[0];
    if (head?.revision !== scope.publicationRevision)
      return { kind: "unavailable" as const, reason: "publication_changed" };
    const connection = (
      await client.query<{
        generation: string;
        externalPropertyId: string;
      }>(
        `SELECT binding_generation AS generation,external_property_id AS "externalPropertyId"
       FROM pms.channel_connections WHERE id=$1 AND property_id=$2 AND provider='channex'
         AND connection_status IN ('connected','degraded','setup_incomplete')
       FOR SHARE NOWAIT`,
        [scope.connectionId, scope.propertyId],
      )
    ).rows[0];
    if (!connection || connection.externalPropertyId !== scope.externalPropertyId)
      return { kind: "unavailable" as const, reason: "connection_unavailable" };
    const mapping = (
      await client.query<{ externalRoomTypeId: string }>(
        `SELECT external_room_type_id AS "externalRoomTypeId"
       FROM pms.channel_room_type_mappings WHERE connection_id=$1 AND property_id=$2
         AND room_type_id=$3 AND status='active' FOR SHARE NOWAIT`,
        [scope.connectionId, scope.propertyId, scope.roomTypeId],
      )
    ).rows[0];
    const attempts = (
      await client.query<{
        id: string;
        state: string;
        externalPropertyId: string;
        externalRoomTypeId: string;
      }>(
        `SELECT id,state,external_property_id AS "externalPropertyId",
         external_room_type_id AS "externalRoomTypeId"
       FROM pms.channex_offer_create_attempts WHERE intent_id=$1
       ORDER BY created_at,id FOR SHARE NOWAIT`,
        [scope.intentId],
      )
    ).rows;
    const rateStale =
      !scope.offerPresent ||
      !mapping ||
      intent.proposal.bindingGeneration !== connection.generation ||
      intent.proposal.externalPropertyId !== scope.externalPropertyId ||
      (scope.primaryOccupancy !== undefined &&
        intent.proposal.primaryOccupancy !== scope.primaryOccupancy) ||
      attempts.some(
        (attempt) =>
          attempt.state !== "released" &&
          attempt.externalRoomTypeId !== mapping?.externalRoomTypeId,
      );
    if (!rateStale && intent.proposal.publicationRevision === scope.publicationRevision) {
      await client.query("COMMIT");
      committed = true;
      return { kind: "current" as const };
    }
    const uploaded = Boolean(
      (
        await client.query(
          "SELECT 1 FROM pms.channex_offer_ari_attempts WHERE intent_id=$1 LIMIT 1",
          [scope.intentId],
        )
      ).rowCount,
    );
    if (uploaded) {
      // VAY-2108: a newer publication that plans the same Channex rate (binding, property, room,
      // primary occupancy and provider configuration) keeps the intent of a target that was
      // never active. Its rate already holds initial ARI and cannot be retired; activation seals
      // it, and ongoing ARI then sends the nights whose values differ from what Channex last
      // accepted, as for an active target (D5). A replacement for an active target is never
      // kept: activating it would move the target off the rate the OTAs are mapped to.
      if (
        !rateStale &&
        target.active_version === null &&
        intent.proposal.expectedActiveVersion === undefined &&
        scope.providerConfiguration !== undefined &&
        isDeepStrictEqual(intent.proposal.providerConfiguration, scope.providerConfiguration)
      ) {
        await client.query("COMMIT");
        committed = true;
        return { kind: "current" as const };
      }
      // A replacement for an active target keeps the old stop: it must never retire quietly.
      if (target.active_version !== null || intent.proposal.expectedActiveVersion !== undefined)
        return { kind: "unavailable" as const, reason: "stale_ari_requires_reconciliation" };
      // VAY-2699: a rate that was never active, whose offer was removed or changed during its
      // first closed upload, is retired. Everything it sent was closed (and it was created closed),
      // so it stays closed in Channex; a changed offer then gets a new rate as usual. Its uploads
      // are released once their sends have settled; until then the job tries again shortly.
      const waitMs = await releaseSettledUploads(client, scope.intentId);
      if (waitMs > 0)
        return {
          kind: "unavailable" as const,
          reason: "ari_send_settling",
          retryAfterMs: Math.min(301_000, waitMs + 1_000),
        };
    }
    for (const attempt of attempts) {
      if (attempt.state !== "unresolved") continue;
      const receipts = (
        await client.query<{
          outcome: unknown;
          http_status: unknown;
          has_warnings: unknown;
          identity_evidence: unknown;
        }>(
          `SELECT outcome,http_status,has_warnings,identity_evidence
         FROM pms.channex_offer_create_receipts WHERE attempt_id=$1 LIMIT 2`,
          [attempt.id],
        )
      ).rows;
      const identity =
        receipts.length === 1 ? readChannexCreationReceiptIdentity(receipts[0]!) : undefined;
      if (
        !identity ||
        identity.externalPropertyId !== attempt.externalPropertyId ||
        identity.externalRoomTypeId !== attempt.externalRoomTypeId
      )
        return { kind: "unavailable" as const, reason: "stale_creation_requires_reconciliation" };
      await client.query(
        `UPDATE pms.channex_offer_create_attempts
         SET state='identified',external_rate_plan_id=$2 WHERE id=$1 AND state='unresolved'`,
        [attempt.id, identity.externalRatePlanId],
      );
    }
    if (!(await channexCreationReceiptsResolved(client, target.id)))
      return { kind: "unavailable" as const, reason: "stale_creation_requires_reconciliation" };
    await client.query(
      "UPDATE pms.channex_offer_target_intents SET status='failed' WHERE id=$1 AND status='pending'",
      [scope.intentId],
    );
    await client.query("COMMIT");
    committed = true;
    if (uploaded)
      console.warn("Channex rate retired during its first upload; it stays closed in Channex.", {
        propertyId: scope.propertyId,
        targetId: scope.targetId,
        intentId: scope.intentId,
        offerPresent: scope.offerPresent,
      });
    return { kind: "retired" as const };
  } catch (error) {
    // The job records only a generic failure; this line names the database cause (ids only).
    const cause = (error ?? {}) as { code?: unknown; table?: unknown; routine?: unknown };
    const code = cause.code;
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    console.warn("Channex offer intent retirement failed.", {
      propertyId: scope.propertyId,
      targetId: scope.targetId,
      intentId: scope.intentId,
      code: typeof code === "string" ? code : "unknown",
      table: text(cause.table),
      routine: text(cause.routine),
    });
    if (typeof code === "string" && RETRYABLE_SQLSTATES.has(code)) throw error;
    return { kind: "unavailable" as const, reason: "retirement_unavailable" };
  } finally {
    if (!committed) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

/** VAY-2699: releases an intent's unresolved closed uploads whose sends have settled, under the target lock the caller
 * holds (receipt capture takes it first), with the release step's timing (channexInitialAriRelease.ts): 10 s after a
 * saved reply; without one, once the sending attempt no longer holds its lease, 10 s after it ended, or 5 minutes
 * after the claim. Returns how long until the last one settles, 0 when none is left. */
async function releaseSettledUploads(client: PoolClient, intentId: string): Promise<number> {
  const uploads = (
    await client.query<{ id: string; waitMs: number }>(
      `SELECT a.id, GREATEST(0, (EXTRACT(EPOCH FROM (COALESCE(
           (SELECT r.captured_at+interval '10 seconds' FROM pms.channex_offer_ari_receipts r
             WHERE r.attempt_id=a.id ORDER BY r.captured_at DESC LIMIT 1),
           (SELECT j.locked_at+interval '5 minutes' FROM platform.job_attempts s
              JOIN platform.jobs j ON j.id=s.job_id
             WHERE s.id=a.job_attempt_id AND s.status='running' AND s.finished_at IS NULL
               AND j.status='running' AND j.locked_by=a.worker_id AND j.attempts_count=s.attempt_number
               AND j.locked_at > clock_timestamp() - interval '5 minutes'),
           (SELECT s.finished_at+interval '10 seconds' FROM platform.job_attempts s
             WHERE s.id=a.job_attempt_id AND s.finished_at IS NOT NULL),
           a.created_at+interval '5 minutes') - clock_timestamp())) * 1000))::int AS "waitMs"
       FROM pms.channex_offer_ari_attempts a
       WHERE a.intent_id=$1 AND a.state='unresolved' FOR UPDATE OF a NOWAIT`,
      [intentId],
    )
  ).rows;
  const waitMs = Math.max(0, ...uploads.map((upload) => upload.waitMs));
  if (waitMs > 0) return waitMs;
  for (const upload of uploads)
    await client.query(
      "UPDATE pms.channex_offer_ari_attempts SET state='released' WHERE id=$1 AND state='unresolved'",
      [upload.id],
    );
  return 0;
}
