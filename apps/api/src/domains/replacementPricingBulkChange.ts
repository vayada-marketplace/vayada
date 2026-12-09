// A bulk price change, published as a "Save prices" press would (VAY-2526). The basis read gives
// the published prices, today on the property's calendar and whether the change needs the
// person's charges statement; the change re-plans from the prices published now and goes ahead
// only if that gives exactly the prices the person saw (the card; by the plan's fingerprint and
// counts since VAY-2641), then prepares, saves a draft,
// records the statement (or keeps the fixed charge policy), and publishes. Every step has its own
// retry key, so the same request after a failure resumes where it stopped and never publishes twice.
import { authorityNarrowing, type RequestContext } from "@vayada/backend-auth";
import type { PricingConfiguration } from "@vayada/domain-pms";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { aiPriceLimitBreaches } from "./aiPriceLimits.js";
import { lockCurrentFixedChargePolicy } from "./currentFixedCharges.js";
import {
  planPricingBulkChange,
  pricingBulkChangePlanSha256,
  type PricingBulkChangeProblem,
  type PricingBulkChangeRequest,
} from "./pricingBulkChange.js";
import { propertyLocalDate } from "./pricingManualPaymentLead.js";
import type { ReplacementPricingCoreCommands } from "./replacementPricingCommands.js";
import { readCurrentPricingSnapshot } from "./replacementPricingSnapshot.js";
import { lockReplacementPricingSources } from "./replacementPricingStorageGuard.js";
import { PricingStorageError, type PricingStorageScope } from "./replacementPricingStore.js";

type Commands = ReplacementPricingCoreCommands;

const FIXED_CHARGE_POLICY = "booking.fixed-charge-policy.v1:";
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );

export type PricingBulkChangeBasis = Readonly<{
  revision: number;
  currency: string;
  /** The published prices of the property's active room types. */
  rooms: readonly PricingConfiguration[];
  /** Today on the property's calendar (UTC without a valid time zone). */
  today: string;
  /** "fixed_policy": the published prices use the hotel's current fixed charge policy, which the
   * change keeps. "statement": the person confirms the prices include all mandatory charges. */
  charges: "fixed_policy" | "statement";
}>;

export type PricingBulkChangeCommand = Readonly<{
  requestId: string;
  expectedRevision: number;
  request: PricingBulkChangeRequest;
  /** The prices and minimum stays the person saw, as planned from `expectedRevision`: the plan's
   * fingerprint and its counts (pricingBulkChangePlanSha256). */
  planSha256: string;
  priceCount: number;
  minStayCount: number;
  /** The person confirmed the charges statement shown with the change. */
  chargesStatement: boolean;
}>;

/** One read transaction; null when nothing is published. */
export async function readPricingBulkChangeBasis(
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
  now: number = Date.now(),
): Promise<(PricingBulkChangeBasis & { chargesReference: string | null }) | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    if (!(await lockReplacementPricingSources(client, context, scope, "read")))
      throw new PricingStorageError("denied");
    const stored = await readCurrentPricingSnapshot(client, scope.propertyId);
    if (!stored) return null;
    // A deleted room stays in the prices it was published with, but no save can include it.
    const active = new Set(
      (
        await client.query("SELECT id FROM pms.room_types WHERE property_id=$1 AND active", [
          scope.propertyId,
        ])
      ).rows.map((row) => row.id as string),
    );
    const timezone: unknown = (
      await client.query(
        "SELECT timezone FROM hotel_catalog.property_locations WHERE property_id=$1",
        [scope.propertyId],
      )
    ).rows[0]?.timezone;
    const instant = new Date(now);
    const today =
      (typeof timezone === "string" && timezone ? propertyLocalDate(instant, timezone) : null) ??
      propertyLocalDate(instant, "Etc/UTC")!;
    const reference = stored.ownerReferences.charges;
    const fixed = reference?.startsWith(FIXED_CHARGE_POLICY)
      ? await lockCurrentFixedChargePolicy(client, scope.propertyId)
      : null;
    const keepsPolicy =
      !!fixed &&
      reference === FIXED_CHARGE_POLICY + fixed.revision &&
      fixed.policy.currency === stored.currency;
    return {
      revision: stored.revision,
      currency: stored.currency,
      rooms: stored.rooms.filter((room) => active.has(room.roomTypeId)),
      today,
      charges: keepsPolicy ? "fixed_policy" : "statement",
      chargesReference: keepsPolicy ? reference! : null,
    };
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

/** Why the change can't be planned, as the pricing routes answer it (400). */
function problemError(problem: PricingBulkChangeProblem): PricingStorageError {
  return problem === "invalid"
    ? new PricingStorageError("invalid")
    : new PricingStorageError("invalid", problem);
}

/** The draft of one change: the same request (key and body) always names the same draft. */
function draftIdFor(propertyId: string, command: PricingBulkChangeCommand): string {
  const hex = createHash("sha256")
    .update(canonical({ version: "pricing.v2.bulk-change", propertyId, command }))
    .digest("hex");
  // A version 5 style UUID (name-based) from the digest.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function applyPricingBulkChange(
  commands: Commands,
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
  command: PricingBulkChangeCommand,
): Promise<{ revision: number; replayed: boolean; prices: number; minStay: number }> {
  const propertyId = scope.propertyId;
  // Each step's key adds a suffix (":charges", ":publish") and the stored keys hold 200.
  if (command.requestId.length > 190) throw new PricingStorageError("invalid");
  const ai = !!context && authorityNarrowing(context) !== null;
  const draftId = draftIdFor(propertyId, command);
  let draft = await commands.readDraft(propertyId, draftId);
  if (!draft) {
    const basis = await readPricingBulkChangeBasis(pool, context, scope);
    if (!basis) throw new PricingStorageError("stale", "not_published");
    if (basis.revision !== command.expectedRevision)
      throw new PricingStorageError("stale", "prices_changed");
    const planned = planPricingBulkChange(basis.rooms, command.request, basis.today);
    if (!planned.ok) throw problemError(planned.problem);
    // An AI request stays inside the AI's limits, whatever reached here.
    if (ai) {
      const breaches = aiPriceLimitBreaches(planned.plan);
      if (breaches.length > 0) throw new PricingStorageError("outside_limits", breaches.join(" "));
    }
    if (
      pricingBulkChangePlanSha256(planned.plan) !== command.planSha256 ||
      planned.plan.prices.length !== command.priceCount ||
      planned.plan.minStay.length !== command.minStayCount
    )
      throw new PricingStorageError("stale", "prices_changed");
    if (!basis.chargesReference && !command.chargesStatement)
      throw new PricingStorageError("stale", "charges_statement_needed");
    const revision = basis.revision + 1;
    const prepared = await commands.prepare(propertyId, {
      currency: basis.currency,
      rooms: planned.plan.rooms.map((room) => ({ ...room, revision })),
    });
    const snapshot = basis.chargesReference
      ? {
          ...prepared.snapshot,
          ownerReferences: {
            ...prepared.snapshot.ownerReferences,
            charges: basis.chargesReference,
          },
        }
      : prepared.snapshot;
    await commands.saveDraft(propertyId, {
      draftId,
      expectedDraftRevision: 0,
      baseRevision: basis.revision,
      sources: prepared.sources,
      snapshot,
    });
    draft = await commands.readDraft(propertyId, draftId);
    if (!draft) throw new PricingStorageError("stale");
  }
  if (draft.baseRevision !== command.expectedRevision)
    throw new PricingStorageError("idempotency_conflict");
  if (!draft.snapshot.ownerReferences.charges) {
    if (!command.chargesStatement)
      throw new PricingStorageError("stale", "charges_statement_needed");
    const review = await commands.reviewCharges(propertyId, draftId);
    if (!review || review.revision !== draft.revision) throw new PricingStorageError("stale");
    const declared = await commands.confirmCharges(propertyId, {
      draftId,
      expectedDraftRevision: draft.revision,
      claimedFingerprint: review.fingerprint,
      declaration: "all_mandatory_charges_included",
      // A person's own bulk change is their Save prices press; only an AI request is marked.
      ...(ai ? { declaredVia: "ai_price_change" as const } : {}),
      requestId: `${command.requestId}:charges`,
    });
    await commands.saveDraft(propertyId, {
      draftId,
      expectedDraftRevision: draft.revision,
      baseRevision: draft.baseRevision,
      sources: draft.sources,
      snapshot: {
        ...draft.snapshot,
        ownerReferences: { ...draft.snapshot.ownerReferences, charges: declared.id },
      },
    });
    draft = await commands.readDraft(propertyId, draftId);
    if (!draft?.snapshot.ownerReferences.charges) throw new PricingStorageError("stale");
  }
  const published = await commands.publish(propertyId, {
    expectedRevision: draft.baseRevision,
    sources: draft.sources,
    snapshot: draft.snapshot,
    draft: { id: draftId, revision: draft.revision },
    requestId: `${command.requestId}:publish`,
  });
  return {
    revision: published.revision,
    replayed: published.replayed,
    prices: command.priceCount,
    minStay: command.minStayCount,
  };
}
