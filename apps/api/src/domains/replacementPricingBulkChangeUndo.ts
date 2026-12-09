// The Undo of an AI bulk price change (VAY-2641), published as the change was: it reads the prices
// the change started from (its base revision) and the ones it published (its own revision), both
// kept for good in pms.pricing_v2_rooms, and the ones published now; puts back only the cells
// still as the change left them (pricingBulkChangeUndo.ts); then prepares, saves a draft and
// publishes once, with the same steps and retry keys as the change itself. A cell someone changed
// since stays as they set it and is counted; when none could be put back, nothing is published.
// Prices without a fixed charge policy need the person's charges statement on every publish: an
// Undo there publishes only with the one the person gave by pressing Undo under it (decision 273),
// marked as given there.
import type { RequestContext } from "@vayada/backend-auth";
import {
  parsePricingConfiguration,
  pricingCurrencyScale,
  type PricingConfiguration,
} from "@vayada/domain-pms";
import { createHash } from "node:crypto";
import type { Pool } from "pg";

import {
  planPricingBulkChangeUndo,
  pricingBulkChangeUndoKeptNow,
  pricingBulkChangeUndoOutcome,
  type PricingBulkChangeUndoKept,
} from "./pricingBulkChangeUndo.js";
import { readPricingBulkChangeBasis } from "./replacementPricingBulkChange.js";
import type { ReplacementPricingCoreCommands } from "./replacementPricingCommands.js";
import { lockReplacementPricingSources } from "./replacementPricingStorageGuard.js";
import { PricingStorageError, type PricingStorageScope } from "./replacementPricingStore.js";

type Commands = ReplacementPricingCoreCommands;

/** Kept cells an answer names; the count says how many there are in all. */
export const PRICING_UNDO_KEPT_LISTED = 50;

export type PricingBulkChangeUndoCommand = Readonly<{
  requestId: string;
  /** The revision the change was planned from, and the one it published. */
  baseRevision: number;
  changeRevision: number;
  /** The person gave the charges statement with the Undo (prices without a fixed charge policy). */
  chargesStatement: boolean;
}>;

export type PricingBulkChangeUndoResult = Readonly<{
  revision: number;
  replayed: boolean;
  /** Prices and minimum stays put back, and kept as they are now (changed since). */
  restored: number;
  kept: number;
  /** The first kept cells, in room, rate, night order, with what each is now. */
  keptCells: readonly PricingBulkChangeUndoKept[];
  /** The prices' currency, and its minor units per unit as 10^scale. */
  currency: string;
  scale: number;
}>;

/** One published revision's room prices; null when the property has no such revision. */
async function readRevisionRooms(
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
  revision: number,
): Promise<PricingConfiguration[] | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    if (!(await lockReplacementPricingSources(client, context, scope, "read")))
      throw new PricingStorageError("denied");
    const rows = (
      await client.query<{ configuration: unknown }>(
        `SELECT configuration FROM pms.pricing_v2_rooms
          WHERE property_id=$1 AND revision=$2 ORDER BY room_type_id`,
        [scope.propertyId, revision],
      )
    ).rows;
    if (rows.length === 0) return null;
    const rooms: PricingConfiguration[] = [];
    for (const row of rows) {
      const room = parsePricingConfiguration(row.configuration);
      if (!room) throw new PricingStorageError("invalid");
      rooms.push(room);
    }
    return rooms;
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

/** The draft of one Undo: the same request always names the same draft. */
function draftIdFor(propertyId: string, command: PricingBulkChangeUndoCommand): string {
  const hex = createHash("sha256")
    .update(
      JSON.stringify([
        "pricing.v2.bulk-change-undo",
        propertyId,
        command.requestId,
        command.baseRevision,
        command.changeRevision,
        command.chargesStatement,
      ]),
    )
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function applyPricingBulkChangeUndo(
  commands: Commands,
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
  command: PricingBulkChangeUndoCommand,
): Promise<PricingBulkChangeUndoResult> {
  const propertyId = scope.propertyId;
  if (command.requestId.length > 190) throw new PricingStorageError("invalid");
  if (command.changeRevision <= command.baseRevision) throw new PricingStorageError("invalid");
  const base = await readRevisionRooms(pool, context, scope, command.baseRevision);
  const changed = await readRevisionRooms(pool, context, scope, command.changeRevision);
  if (!base || !changed) throw new PricingStorageError("stale", "not_published");
  const draftId = draftIdFor(propertyId, command);
  let draft = await commands.readDraft(propertyId, draftId);
  if (!draft) {
    const basis = await readPricingBulkChangeBasis(pool, context, scope);
    if (!basis) throw new PricingStorageError("stale", "not_published");
    const undo = planPricingBulkChangeUndo(base, changed, basis.rooms);
    // Every cell changed since: nothing to put back, nothing is published.
    if (undo.restored.length === 0) throw new PricingStorageError("stale", "changed_since");
    // Prices without a fixed charge policy need the person's statement (VAY-2641, decision 273).
    if (!basis.chargesReference && !command.chargesStatement)
      throw new PricingStorageError("charges_statement_needed");
    const revision = basis.revision + 1;
    const prepared = await commands.prepare(propertyId, {
      currency: basis.currency,
      rooms: undo.rooms.map((room) => ({ ...room, revision })),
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
  // The statement the person gave by pressing Undo under it, for these prices; a retry confirms
  // with the same request, so it is recorded once.
  if (!draft.snapshot.ownerReferences.charges) {
    if (!command.chargesStatement) throw new PricingStorageError("charges_statement_needed");
    const review = await commands.reviewCharges(propertyId, draftId);
    if (!review || review.revision !== draft.revision) throw new PricingStorageError("stale");
    const declared = await commands.confirmCharges(propertyId, {
      draftId,
      expectedDraftRevision: draft.revision,
      claimedFingerprint: review.fingerprint,
      declaration: "all_mandatory_charges_included",
      declaredVia: "ai_change_undo",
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
  // Counted from the prices it saved: the same on a retry as the first time.
  const rooms = draft.snapshot.rooms;
  const { restored, kept } = pricingBulkChangeUndoOutcome(base, changed, rooms);
  const currency = draft.snapshot.currency;
  return {
    revision: published.revision,
    replayed: published.replayed,
    restored: restored.length,
    kept: kept.length,
    keptCells: pricingBulkChangeUndoKeptNow(rooms, kept.slice(0, PRICING_UNDO_KEPT_LISTED)),
    currency,
    scale: pricingCurrencyScale(currency) ?? 2,
  };
}
