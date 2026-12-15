import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ChannexReadUnavailableError } from "../integrations/channexAriTaskReadback.js";
import {
  channexOfferChange,
  type ChannexOfferConfiguration,
} from "../integrations/channexOfferChange.js";
import {
  lockChannexPricingJobLease,
  type ChannexPricingJobLeaseInput,
} from "../jobs/pmsChannexPricingJobLease.js";
import { readChannexOfferClosedEverywhere } from "./channexOfferAriDelivery.js";

/**
 * VAY-2675 (decision 300): a live rate whose offer's meals changed is changed in place on Channex, on the same rate,
 * so the OTAs keep their mapping. The delivery step closes every night first (VAY-2694). Once Channex has every
 * night closed, this step reads the rate, changes its meals, reads it back and makes the new meals the target's next
 * version on the same rate. That version move keeps sales as they were (0587), so the sync then sends each night's
 * new price and opens it in the same entry. Any failure keeps the rate closed with its reason; the next try comes
 * only with the next price save.
 */
export type ChannexOfferMealsPorts = Readonly<{
  get(path: string, signal: AbortSignal): Promise<unknown>;
  /** Null while the switch doesn't cover the hotel: open changes then end (unsent) or are read back only. */
  update:
    | ((
        request: { method: "PUT"; path: string; body: unknown },
        signal: AbortSignal,
      ) => Promise<Response>)
    | null;
}>;

/** The meals the current prices ask of a target's sold offer; null when it isn't sold or can't be planned. */
export type ChannexOfferMealsWanted = (
  target: Readonly<{ roomTypeId: string; offerId: string; primaryOccupancy: number }>,
) => string | null;
/** At most this many meals changes go out per turn (one), so a slow Channex can't use up the job's lease. */
export type ChannexOfferMealsBudget = { sends: number };
/** A sent change whose answer was lost and whose read-back still shows the old meals: Channex may still be working
 * on it, so it is read again on later turns for this long before it counts as not applied. */
const LATE_ANSWER_MS = 120_000;

/** The proposal's `kind`; 0587 keeps sales only for a version made by such an intent. */
export const CHANNEX_MEALS_UPDATE = "meals_update";
/** One try per price save and live version: a failed one isn't tried again until prices are saved. */
export const channexMealsUpdateKey = (publicationRevision: number, activeVersion: string) =>
  `meals:${publicationRevision}:${activeVersion}`;

type MealsProposal = Readonly<{
  kind: typeof CHANNEX_MEALS_UPDATE;
  expectedActiveVersion: number;
  publicationRevision: number;
  primaryOccupancy: number;
  externalRatePlanId: string;
  mealsFrom: string;
  mealsTo: string;
  providerConfiguration: Record<string, unknown>;
}>;
type MealsIntent = Readonly<{
  id: string;
  targetId: string;
  roomTypeId: string;
  offerId: string;
  version: string;
  proposal: MealsProposal;
  evidence: Record<string, unknown>;
  externalPropertyId: string;
  externalRoomTypeId: string;
}>;

const unavailable = (reason: string) => ({ kind: "unavailable" as const, reason });

/** Goes on with the hotel's meals updates that an earlier turn left open: a sent one is settled from Channex's
 * read-back and never sent again; one not sent yet is sent only if the prices still ask for it. */
export async function settleChannexOfferMealsUpdates(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  scope: Readonly<{ propertyId: string; connectionId: string }>,
  ports: ChannexOfferMealsPorts,
  wanted: ChannexOfferMealsWanted,
  budget: ChannexOfferMealsBudget,
) {
  const open = await readMealsIntents(pool, scope, null);
  for (const intent of open) {
    const result = await runMealsUpdate(pool, lease, intent, ports, wanted, budget);
    if (result.kind === "unavailable") return result;
  }
  return { kind: "settled" as const };
}

/**
 * For a live target whose offer's meals are all that changed, once Channex has every night closed. Anything else
 * (no change, another change, an earlier try for this price save, nights still open) leaves it to the delivery step.
 */
export async function advanceChannexOfferMealsUpdate(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  input: Readonly<{
    propertyId: string;
    connectionId: string;
    targetId: string;
    publicationRevision: number;
    published: ChannexOfferConfiguration;
  }>,
  ports: ChannexOfferMealsPorts,
  wanted: ChannexOfferMealsWanted,
  budget: ChannexOfferMealsBudget,
) {
  const target = (
    await pool.query<{
      version: string;
      configuration: unknown;
      primaryOccupancy: number;
      externalRatePlanId: string;
      pending: boolean;
    }>(
      `SELECT t.active_version::text AS version,v.configuration,
         (i.proposal->>'primaryOccupancy')::int AS "primaryOccupancy",
         v.external_rate_plan_id AS "externalRatePlanId",
         EXISTS (SELECT 1 FROM pms.channex_offer_target_intents p
           WHERE p.target_id=t.id AND p.status='pending') AS pending
       FROM pms.channex_offer_targets t
       JOIN pms.channex_offer_target_versions v ON v.target_id=t.id AND v.version=t.active_version
       JOIN pms.channex_offer_target_intents i ON i.id=v.intent_id
       WHERE t.id=$1 AND t.property_id=$2 AND t.connection_id=$3`,
      [input.targetId, input.propertyId, input.connectionId],
    )
  ).rows[0];
  if (!target || target.pending) return { kind: "skipped" as const };
  const change = channexOfferChange(input.published, target.configuration);
  if (change.kind !== "meals") return { kind: "skipped" as const };
  const operationKey = channexMealsUpdateKey(input.publicationRevision, target.version);
  const tried = await pool.query(
    `SELECT 1 FROM pms.channex_offer_target_intents WHERE target_id=$1 AND operation_key=$2`,
    [input.targetId, operationKey],
  );
  if (tried.rowCount) return { kind: "skipped" as const };
  // One change per turn: the next waits for the next turn, before anything is recorded.
  if (!ports.update || budget.sends < 1) return { kind: "skipped" as const };
  const closed = await readChannexOfferClosedEverywhere(pool, lease, input.targetId);
  if (closed.kind !== "closed_everywhere") return closed;
  if (!closed.closed) return { kind: "waiting" as const };
  const proposal: MealsProposal = {
    kind: CHANNEX_MEALS_UPDATE,
    expectedActiveVersion: Number(target.version),
    publicationRevision: input.publicationRevision,
    primaryOccupancy: target.primaryOccupancy,
    externalRatePlanId: target.externalRatePlanId,
    mealsFrom: change.from,
    mealsTo: change.to,
    // The rate as it becomes: its own setting, guest counts included, with the new meals only.
    providerConfiguration: {
      ...(target.configuration as Record<string, unknown>),
      meal_type: change.to,
    },
  };
  const inserted = await withLease(pool, lease, async (client) => {
    const row = (
      await client.query<{ id: string }>(
        `INSERT INTO pms.channex_offer_target_intents (target_id,operation_key,proposal)
         SELECT t.id,$2,$3::jsonb FROM pms.channex_offer_targets t
         WHERE t.id=$1 AND t.active_version=$4::bigint
           AND NOT EXISTS (SELECT 1 FROM pms.channex_offer_target_intents p
             WHERE p.target_id=t.id AND p.status='pending')
         RETURNING id::text AS id`,
        [input.targetId, operationKey, JSON.stringify(proposal), target.version],
      )
    ).rows[0];
    return row ? { kind: "inserted" as const, id: row.id } : { kind: "skipped" as const };
  });
  if (inserted.kind !== "inserted") return inserted;
  const intent = (await readMealsIntents(pool, input, inserted.id))[0];
  if (!intent) return unavailable("meals_update_unavailable");
  return runMealsUpdate(pool, lease, intent, ports, wanted, budget);
}

/** Whether a meals change of the hotel's connection is still open; the job then comes back to finish it. */
export async function hasOpenChannexOfferMealsUpdate(
  pool: Pool,
  scope: Readonly<{ propertyId: string; connectionId: string }>,
) {
  return Boolean(
    (
      await pool.query(
        `SELECT 1 FROM pms.channex_offer_target_intents i
         JOIN pms.channex_offer_targets t ON t.id=i.target_id
         WHERE t.property_id=$1 AND t.connection_id=$2 AND i.status='pending'
           AND i.proposal->>'kind'='${CHANNEX_MEALS_UPDATE}'
         LIMIT 1`,
        [scope.propertyId, scope.connectionId],
      )
    ).rowCount,
  );
}

async function readMealsIntents(
  pool: Pool,
  scope: Readonly<{ propertyId: string; connectionId: string }>,
  intentId: string | null,
): Promise<MealsIntent[]> {
  return (
    await pool.query<MealsIntent>(
      `SELECT i.id::text AS id,i.target_id::text AS "targetId",t.room_type_id::text AS "roomTypeId",
         t.offer_id AS "offerId",i.version::text AS version,i.proposal,
         i.result_evidence AS evidence,v.external_property_id AS "externalPropertyId",
         v.external_room_type_id AS "externalRoomTypeId"
       FROM pms.channex_offer_target_intents i
       JOIN pms.channex_offer_targets t ON t.id=i.target_id
       JOIN pms.channex_offer_target_versions v
         ON v.target_id=t.id AND v.version=(i.proposal->>'expectedActiveVersion')::bigint
       WHERE t.property_id=$1 AND t.connection_id=$2 AND i.status='pending'
         AND i.proposal->>'kind'='${CHANNEX_MEALS_UPDATE}' AND ($3::uuid IS NULL OR i.id=$3::uuid)
       ORDER BY i.id LIMIT 3`,
      [scope.propertyId, scope.connectionId, intentId],
    )
  ).rows;
}

/** GET, PUT the meals, GET again. A send whose answer was lost is settled by the read-back, never sent again. */
async function runMealsUpdate(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  intent: MealsIntent,
  ports: ChannexOfferMealsPorts,
  wanted: ChannexOfferMealsWanted,
  budget: ChannexOfferMealsBudget,
) {
  const proposal = intent.proposal;
  const path = `/api/v1/rate_plans/${encodeURIComponent(proposal.externalRatePlanId)}`;
  const identity = {
    ratePlanId: proposal.externalRatePlanId,
    propertyId: intent.externalPropertyId,
    roomTypeId: intent.externalRoomTypeId,
  };
  const read = async () => {
    try {
      return {
        kind: "read" as const,
        rate: readRate(await bounded((s) => ports.get(path, s)), identity),
      };
    } catch (error) {
      // A definitive refusal (a gone rate, another key or property) fails the try; a read that may work later
      // (a 5xx, 408, 425 or 429, no answer) leaves it for the next turn.
      return error instanceof ChannexReadUnavailableError &&
        !(
          error.failure === "http_status" &&
          error.statusCode !== null &&
          error.statusCode >= 400 &&
          error.statusCode < 500 &&
          ![408, 425, 429].includes(error.statusCode)
        )
        ? { kind: "later" as const }
        : { kind: "read" as const, rate: null };
    }
  };
  const pending = { kind: "pending" as const };
  let answered: number | null =
    typeof intent.evidence.answer === "number" ? intent.evidence.answer : null;
  if (intent.evidence.sent !== true) {
    // Nothing sent yet. With the switch off it ends here: Channex was never touched.
    const update = ports.update;
    if (!update) return fail(pool, lease, intent, "switched_off", null);
    // Only while the prices still ask for these meals on a sold offer (staff may have changed them back, or
    // switched the offer off, since this try began).
    const target = {
      roomTypeId: intent.roomTypeId,
      offerId: intent.offerId,
      primaryOccupancy: proposal.primaryOccupancy,
    };
    if (wanted(target) !== proposal.mealsTo) return fail(pool, lease, intent, "superseded", null);
    const before = await read();
    if (before.kind === "later") return pending;
    if (!before.rate) return fail(pool, lease, intent, "rate_unreadable", null);
    const seen = String(before.rate.attributes.meal_type);
    // Channex already has the new meals and nothing else changed (an earlier change that landed late): the
    // target's version follows it, nothing is sent.
    if (sameSetting(before.rate.attributes, proposal.providerConfiguration, proposal.mealsTo))
      return apply(pool, lease, intent, before.rate);
    // Channex must still have the live rate as we know it, with its old meals.
    if (!sameSetting(before.rate.attributes, proposal.providerConfiguration, proposal.mealsFrom))
      return fail(pool, lease, intent, "rate_changed", seen);
    if (!/^[a-z_]{1,40}$/.test(proposal.mealsTo))
      return fail(pool, lease, intent, "invalid_meals", seen);
    if (budget.sends < 1) return pending;
    // Right before sending: every night still closed on Channex, and nothing in flight. A rate whose binding
    // changed meanwhile is no longer this try's.
    const closed = await readChannexOfferClosedEverywhere(pool, lease, intent.targetId);
    if (closed.kind === "unavailable") return closed;
    if (closed.kind !== "closed_everywhere") return fail(pool, lease, intent, "rate_moved", seen);
    if (!closed.closed) return pending;
    budget.sends -= 1;
    const evidence = {
      schemaVersion: 1,
      sent: true,
      before: before.rate.restSha256,
      sentAt: new Date().toISOString(),
    };
    const recorded = await withLease(pool, lease, async (client) =>
      (
        await client.query(
          `UPDATE pms.channex_offer_target_intents
           SET result_evidence=$2::jsonb WHERE id=$1 AND status='pending' RETURNING id`,
          [intent.id, JSON.stringify(evidence)],
        )
      ).rowCount
        ? { kind: "recorded" as const }
        : unavailable("meals_update_unavailable"),
    );
    if (recorded.kind !== "recorded") return recorded;
    intent = { ...intent, evidence };
    try {
      const response = await bounded((signal) =>
        update(
          { method: "PUT", path, body: { rate_plan: { meal_type: proposal.mealsTo } } },
          signal,
        ),
      );
      answered = response.status;
      await response.body?.cancel().catch(() => undefined);
    } catch {
      // No answer: the read-back below, or a later turn's, says what Channex has.
    }
    if (answered !== null) {
      // Kept for a later turn's read-back: an answered change can't land late.
      const kept = answered;
      await withLease(pool, lease, async (client) => {
        await client.query(
          `UPDATE pms.channex_offer_target_intents SET result_evidence=result_evidence||$2::jsonb
           WHERE id=$1 AND status='pending'`,
          [intent.id, JSON.stringify({ answer: kept })],
        );
        return { kind: "kept" as const };
      });
    }
  }
  const after = await read();
  if (after.kind === "later") return pending;
  if (!after.rate) return fail(pool, lease, intent, "rate_unreadable", null);
  const seen = String(after.rate.attributes.meal_type);
  const unchanged = after.rate.restSha256 === intent.evidence.before;
  if (unchanged && seen === proposal.mealsTo) return apply(pool, lease, intent, after.rate);
  if (unchanged && seen === proposal.mealsFrom) {
    // A 4xx answer is final: Channex didn't take it.
    if (answered !== null && answered >= 400 && answered < 500)
      return fail(pool, lease, intent, "refused", seen);
    // No answer, or a 5xx (a proxy may have answered while Channex goes on): it may still land.
    const sentAt = Date.parse(String(intent.evidence.sentAt ?? ""));
    if (
      (answered === null || answered >= 500) &&
      Number.isFinite(sentAt) &&
      Date.now() - sentAt < LATE_ANSWER_MS
    )
      return pending;
    return fail(pool, lease, intent, "not_applied", seen);
  }
  return fail(pool, lease, intent, "readback_mismatch", seen);
}

/** The new meals become the target's next version, on the same Channex rate; 0587 keeps its sales as they were. */
async function apply(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  intent: MealsIntent,
  rate: ReadRate,
) {
  const moved = await withLease(pool, lease, async (client) => {
    const target = (
      await client.query<{ current: boolean }>(
        `SELECT t.active_version=$2::bigint AND v.binding_generation=c.binding_generation AS current
         FROM pms.channex_offer_targets t
         JOIN pms.channex_offer_target_versions v ON v.target_id=t.id AND v.version=t.active_version
         JOIN pms.channel_connections c ON c.id=t.connection_id
         WHERE t.id=$1 FOR UPDATE OF t NOWAIT`,
        [intent.targetId, intent.proposal.expectedActiveVersion],
      )
    ).rows[0];
    if (!target?.current) return { kind: "moved" as const };
    const inserted = await client.query(
      `INSERT INTO pms.channex_offer_target_versions
         (target_id,version,intent_id,binding_generation,external_property_id,external_room_type_id,
          external_rate_plan_id,configuration,readback_evidence)
       SELECT v.target_id,$3::bigint,$2::uuid,v.binding_generation,v.external_property_id,
         v.external_room_type_id,v.external_rate_plan_id,$4::jsonb,$5::jsonb
       FROM pms.channex_offer_target_versions v WHERE v.target_id=$1 AND v.version=$6::bigint`,
      [
        intent.targetId,
        intent.id,
        intent.version,
        JSON.stringify(intent.proposal.providerConfiguration),
        JSON.stringify({
          schemaVersion: 1,
          kind: CHANNEX_MEALS_UPDATE,
          intentId: intent.id,
          mealType: rate.attributes.meal_type,
          restSha256: rate.restSha256,
        }),
        intent.proposal.expectedActiveVersion,
      ],
    );
    if (inserted.rowCount !== 1) return unavailable("meals_update_unavailable");
    await client.query(
      `UPDATE pms.channex_offer_targets SET active_version=$2::bigint
       WHERE id=$1 AND active_version=$3::bigint`,
      [intent.targetId, intent.version, intent.proposal.expectedActiveVersion],
    );
    return { kind: "updated" as const };
  });
  // The live version moved meanwhile (a new rate, a reconnect): this try ends, the rate stays as it is.
  if (moved.kind === "moved")
    return fail(pool, lease, intent, "rate_moved", String(rate.attributes.meal_type));
  return moved;
}

async function fail(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  intent: MealsIntent,
  code:
    | "switched_off"
    | "superseded"
    | "rate_unreadable"
    | "rate_changed"
    | "invalid_meals"
    | "refused"
    | "not_applied"
    | "readback_mismatch"
    | "rate_moved",
  /** The meals Channex was last seen with in this try; null when it wasn't read. The delivery holds a rate
   * closed while a failed try may have left other meals than the live version's on Channex. */
  seen: string | null,
) {
  const failed = await withLease(pool, lease, async (client) =>
    (
      await client.query(
        `UPDATE pms.channex_offer_target_intents
         SET status='failed',result_evidence=result_evidence||$2::jsonb
         WHERE id=$1 AND status='pending' RETURNING id`,
        [intent.id, JSON.stringify({ failure: code, seen })],
      )
    ).rowCount
      ? { kind: "failed" as const, code }
      : unavailable("meals_update_unavailable"),
  );
  return failed;
}

type ReadRate = Readonly<{ attributes: Record<string, unknown>; restSha256: string }>;

/** The rate's attributes, after checking it is the rate, property and room we know; `restSha256` covers all but
 * its meals and times, so a read-back shows whether anything besides the meals changed. */
function readRate(
  response: unknown,
  identity: Readonly<{ ratePlanId: string; propertyId: string; roomTypeId: string }>,
): ReadRate | null {
  const data = record(record(response).data);
  const attributes = record(data.attributes);
  const relationships = record(data.relationships);
  const matches = (attribute: string, relationship: string, expected: string) => {
    const direct = attributes[attribute];
    const related = record(record(relationships[relationship]).data).id;
    return (
      (direct === expected || related === expected) &&
      (direct === undefined || direct === expected) &&
      (related === undefined || related === expected)
    );
  };
  if (
    data.id !== identity.ratePlanId ||
    !matches("property_id", "property", identity.propertyId) ||
    !matches("room_type_id", "room_type", identity.roomTypeId) ||
    typeof attributes.meal_type !== "string"
  )
    return null;
  const rest = Object.fromEntries(
    Object.entries(attributes).filter(
      ([key]) => !["meal_type", "updated_at", "inserted_at", "created_at"].includes(key),
    ),
  );
  return { attributes, restSha256: sha256(rest) };
}

/** The rate Channex has is the live one: its selling mode, currency, meals and guest counts. */
function sameSetting(
  attributes: Record<string, unknown>,
  live: Record<string, unknown>,
  meals: string,
): boolean {
  const options = (value: unknown) =>
    Array.isArray(value)
      ? value
          .map((option) => record(option))
          .map((option) => `${String(option.occupancy)}:${String(option.is_primary)}`)
          .sort()
          .join(",")
      : null;
  return (
    attributes.meal_type === meals &&
    attributes.currency === live.currency &&
    attributes.sell_mode === live.sell_mode &&
    attributes.rate_mode === live.rate_mode &&
    (attributes.parent_rate_plan_id ?? null) === null &&
    attributes.inherit_rate === false &&
    options(attributes.options) !== null &&
    options(attributes.options) === options(live.options)
  );
}

/** One SERIALIZABLE transaction under the job's lease. A conflict or timeout (55P03, 40001, 40P01, 57014) is
 * thrown on with its SQLSTATE, so the job is retried, as for the other steps of a rate. */
async function withLease<T>(
  pool: Pool,
  lease: ChannexPricingJobLeaseInput,
  run: (client: PoolClient) => Promise<T>,
): Promise<T | ReturnType<typeof unavailable>> {
  const client = await pool.connect();
  let committed = false,
    discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    await client.query("SET LOCAL statement_timeout='5s'");
    await client.query("SET LOCAL lock_timeout='150ms'");
    if (!(await lockChannexPricingJobLease(client, { ...lease }))) {
      await client.query("ROLLBACK");
      committed = true;
      return unavailable("lease_unavailable");
    }
    const result = await run(client);
    if (typeof result === "object" && result && "kind" in result && result.kind === "unavailable") {
      await client.query("ROLLBACK");
      committed = true;
      return result;
    }
    await client.query("COMMIT");
    committed = true;
    return result;
  } finally {
    if (!committed) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
    }
    client.release(discard);
  }
}

const bounded = <T>(run: (signal: AbortSignal) => Promise<T>) => run(AbortSignal.timeout(15_000));

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, (item as Record<string, unknown>)[key]]),
        )
      : item,
  );
const sha256 = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
