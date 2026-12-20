import {
  applyFirstPrices,
  readFirstPricesBasis,
  type FirstPricesBasis,
  type FirstPricesCommand,
} from "./replacementPricingFirstPrices.js";
import type { RequestContext } from "@vayada/backend-auth";
import {
  parsePricingConfiguration,
  pricingKeys,
  pricingObject,
  pricingOfferOnBookingPage,
} from "@vayada/domain-pms";
import type { Pool } from "pg";
import {
  createBookingPricingOfferTermsStore,
  lockBookingPricingOfferTerms,
  projectBookingPricingDraftTerms,
  type BookingPricingDraft,
} from "./bookingPricingOfferTerms.js";
import { lockFinanceReplacementPricingReadiness } from "./financeReplacementPricingReadiness.js";
import {
  createReplacementChargeDeclarationStore,
  replacementChargeFingerprint,
} from "./replacementChargeDeclarations.js";
import { lockReplacementPricingAuthorization } from "./replacementPricingAuthorization.js";
import { lockPmsPricingRoomScope } from "./pmsPricingRoomScope.js";
import {
  lockReplacementPricingDraftOwners,
  pricingOwnersRefusal,
} from "./replacementPricingOfferOwners.js";
import {
  createReplacementPricingStorageGuard,
  lockReplacementPricingSources,
} from "./replacementPricingStorageGuard.js";
import {
  createReplacementPricingStore,
  PricingStorageError,
  type PricingStorageScope,
  type PricingStorageSnapshot,
} from "./replacementPricingStore.js";
import { readCurrentPricingSnapshot } from "./replacementPricingSnapshot.js";
import {
  applyPricingBulkChange,
  readPricingBulkChangeBasis,
  type PricingBulkChangeBasis,
  type PricingBulkChangeCommand,
} from "./replacementPricingBulkChange.js";
import {
  applyPricingBulkChangeUndo,
  type PricingBulkChangeUndoCommand,
} from "./replacementPricingBulkChangeUndo.js";

type Store = ReturnType<typeof createReplacementPricingStore>;
type Publication = Parameters<Store["save"]>[1] & { draft: { id: string; revision: number } };
type ChargeCommand = Parameters<
  ReturnType<typeof createReplacementChargeDeclarationStore>["confirm"]
>[2];
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const fail = (code: "invalid" | "denied"): never => {
  throw new PricingStorageError(code);
};

/** Server boundary: bind an authenticated context, never body-supplied identity.
 * Route policy enforcement is still required at the HTTP boundary. */
export function createReplacementPricingCommands(pool: Pool, context: RequestContext | null) {
  const trustedContext = structuredClone(context);
  const commands = createReplacementPricingCoreCommands(pool, trustedContext);
  return {
    ...commands,
    /** What a bulk price change is planned from (VAY-2526); null when nothing is published. */
    async bulkChangeBasis(propertyId: string): Promise<PricingBulkChangeBasis | null> {
      const basis = await readPricingBulkChangeBasis(
        pool,
        trustedContext,
        pricingScope(trustedContext, propertyId),
      );
      if (!basis) return null;
      const { chargesReference: _reference, ...answer } = basis;
      return answer;
    },
    /** One bulk price change, published as "Save prices" would (VAY-2526). */
    async bulkChange(propertyId: string, command: PricingBulkChangeCommand) {
      return applyPricingBulkChange(
        commands,
        pool,
        trustedContext,
        pricingScope(trustedContext, propertyId),
        command,
      );
    },
    /** What a new hotel's first price is set from (VAY-2728). */
    async firstPricesBasis(propertyId: string): Promise<FirstPricesBasis> {
      return readFirstPricesBasis(pool, trustedContext, pricingScope(trustedContext, propertyId));
    },
    /** A new hotel's first price for one room type, published as the first run would (VAY-2728). */
    async firstPrices(propertyId: string, command: FirstPricesCommand) {
      return applyFirstPrices(
        commands,
        pool,
        trustedContext,
        pricingScope(trustedContext, propertyId),
        command,
      );
    },
    /** The Undo of an AI bulk price change: only the prices still as it left them (VAY-2641). */
    async bulkChangeUndo(propertyId: string, command: PricingBulkChangeUndoCommand) {
      return applyPricingBulkChangeUndo(
        commands,
        pool,
        trustedContext,
        pricingScope(trustedContext, propertyId),
        command,
      );
    },
  };
}

/** The scope of a command on one property: the context's own user and account, never the body's. */
function pricingScope(
  trustedContext: RequestContext | null,
  propertyId: string,
): PricingStorageScope {
  if (!uuid(propertyId)) return fail("invalid");
  const actorUserId = trustedContext?.actor.internalUserId,
    organizationId = trustedContext?.selectedOrganization?.organizationId;
  if (!uuid(actorUserId) || !uuid(organizationId)) return fail("denied");
  return {
    propertyId: propertyId.toLowerCase(),
    actorUserId: actorUserId.toLowerCase(),
    organizationId: organizationId.toLowerCase(),
  };
}

export type ReplacementPricingCoreCommands = ReturnType<
  typeof createReplacementPricingCoreCommands
>;

function createReplacementPricingCoreCommands(pool: Pool, trustedContext: RequestContext | null) {
  const store = createReplacementPricingStore(
    pool,
    createReplacementPricingStorageGuard(trustedContext),
  );
  const booking = createBookingPricingOfferTermsStore(pool);
  const charges = createReplacementChargeDeclarationStore(pool);
  const scope = (propertyId: string) => pricingScope(trustedContext, propertyId);
  return {
    /** The Prices tab's read check alone (staff property access included), for reads that
     * carry no pricing data, such as which payment methods the pickers may offer (VAY-2139). */
    async authorizeRead(propertyId: string) {
      const currentScope = scope(propertyId);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        return await lockReplacementPricingAuthorization(
          client,
          trustedContext,
          currentScope,
          "read",
        );
      } finally {
        try {
          await client.query("ROLLBACK");
        } finally {
          client.release();
        }
      }
    },
    /** Read-only preparation. Returned evidence can become stale; saves revalidate it. */
    async prepare(propertyId: string, input: unknown, draft?: BookingPricingDraft) {
      const currentScope = scope(propertyId);
      draft = structuredClone(draft);
      if (
        !pricingObject(input) ||
        !pricingKeys(input, ["currency", "rooms"]) ||
        typeof input.currency !== "string" ||
        !Array.isArray(input.rooms) ||
        !input.rooms.length
      )
        return fail("invalid");
      const parsed = Array.from(input.rooms, parsePricingConfiguration),
        revision = parsed[0]?.revision,
        currency = input.currency;
      if (
        !revision ||
        revision > 2147483647 ||
        parsed.some(
          (room) =>
            !room ||
            !uuid(room.roomTypeId) ||
            room.propertyId !== currentScope.propertyId ||
            room.currency !== currency ||
            room.revision !== revision,
        ) ||
        new Set(parsed.map((room) => room!.roomTypeId.toLowerCase())).size !== parsed.length
      )
        return fail("invalid");
      if (
        draft !== undefined &&
        (!pricingObject(draft) ||
          !pricingKeys(draft, ["draftId", "baseRevision"]) ||
          !uuid(draft.draftId) ||
          draft.baseRevision !== revision - 1)
      )
        return fail("invalid");
      const rooms = parsed.map((room) => room!);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const sources = await lockReplacementPricingSources(
          client,
          trustedContext,
          currentScope,
          "manage",
        );
        if (!sources) return fail("denied");
        // A room deleted since the page read the prices (VAY-2471); checked first, as a draft's terms can't say why.
        for (const room of rooms)
          if (!(await lockPmsPricingRoomScope(client, currentScope.propertyId, room.roomTypeId)))
            throw new PricingStorageError("stale", "room_unavailable");
        const references = rooms.flatMap((room) =>
          room.offers.map((offer) => ({
            roomTypeId: room.roomTypeId,
            offerId: offer.id,
            revision: offer.termsRevision,
          })),
        );
        const projected = draft
          ? await projectBookingPricingDraftTerms(
              client,
              trustedContext,
              currentScope,
              draft,
              references,
            )
          : null;
        const terms = draft
          ? projected?.terms
          : await lockBookingPricingOfferTerms(client, currentScope.propertyId, references);
        const effectiveSources =
          draft && projected ? { ...sources, terms: projected.source } : sources;
        // Access was checked with the sources: these terms are no longer current (VAY-2471).
        if (!terms) throw new PricingStorageError("stale", "terms_stale");
        const finance = await lockFinanceReplacementPricingReadiness(client, {
          propertyId: currentScope.propertyId,
          currency,
          pricingRevision: revision,
          terms,
        });
        // Staff-only (manage authorization passed above): say what to fix in payment settings.
        if (finance.kind !== "ready") throw new PricingStorageError("denied", finance.reason);
        const snapshot: PricingStorageSnapshot = {
          currency,
          rooms,
          ownerReferences: { finance: finance.evidenceId },
        };
        const owners = await lockReplacementPricingDraftOwners(
          client,
          trustedContext,
          currentScope,
          snapshot,
          effectiveSources,
          draft,
        );
        if (owners.kind === "unavailable") throw pricingOwnersRefusal(owners);
        if (owners.kind !== "awaiting_charge_confirmation") return fail("denied");
        await client.query("COMMIT");
        return { sources, snapshot, ...(draft ? { effectiveSources } : {}) };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async stageTerms(
      propertyId: string,
      input: Parameters<typeof booking.stage>[2],
      draft: BookingPricingDraft,
      /** Whether this hotel can take deposits now (VAY-2205); only asked for a deposit. */
      depositsReady = false,
    ) {
      return booking.stage(trustedContext, scope(propertyId), input, draft, {
        paymentRules: true,
        depositsReady,
      });
    },
    async readDraftTerms(
      propertyId: string,
      draftId: string,
      revision: number,
      roomTypeId: string,
      offerId: string,
    ) {
      const currentScope = scope(propertyId),
        client = await pool.connect();
      try {
        await client.query("BEGIN");
        const sources = await lockReplacementPricingSources(
          client,
          trustedContext,
          currentScope,
          "read",
        );
        if (!sources) return fail("denied");
        const draft = (
          await client.query(
            "SELECT * FROM pms.pricing_v2_drafts WHERE property_id=$1 AND draft_id=$2 FOR SHARE",
            [propertyId, draftId],
          )
        ).rows[0];
        if (!draft) {
          await client.query("COMMIT");
          return null;
        }
        const canonical = (v: unknown): string =>
          JSON.stringify(v, (_k, x) =>
            pricingObject(x)
              ? Object.fromEntries(
                  Object.keys(x)
                    .sort()
                    .map((k) => [k, x[k]]),
                )
              : x,
          );
        if (
          draft.draft_revision !== revision ||
          canonical(draft.source_revisions) !== canonical(sources)
        )
          throw new PricingStorageError("stale");
        const references = (draft.snapshot as PricingStorageSnapshot).rooms.flatMap((r) =>
          r.offers.map((o) => ({
            roomTypeId: r.roomTypeId,
            offerId: o.id,
            revision: o.termsRevision,
          })),
        );
        const projected = await projectBookingPricingDraftTerms(
          client,
          trustedContext,
          currentScope,
          { draftId, baseRevision: draft.base_revision },
          references,
          "read",
        );
        if (!projected || projected.source !== (draft.effective_source_revisions ?? sources).terms)
          throw new PricingStorageError("stale");
        const terms =
          projected.terms.find(
            (t) => t.roomTypeId === roomTypeId.toLowerCase() && t.offerId === offerId,
          ) ?? null;
        await client.query("COMMIT");
        return terms;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    /** VAY-2304: the published booking-page rates with the methods the hotel can take now, for
     * GET …/not-selling. Nothing published: no rates. Read-only. */
    async publishedRatePayments(propertyId: string) {
      const currentScope = scope(propertyId),
        client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL lock_timeout = '5s'");
        if (!(await lockReplacementPricingSources(client, trustedContext, currentScope, "read")))
          return fail("denied");
        const stored = await readCurrentPricingSnapshot(client, currentScope.propertyId);
        if (!stored) return { publishedRevision: null, rates: [], methods: [], cardChosen: false };
        const terms = await lockBookingPricingOfferTerms(
          client,
          currentScope.propertyId,
          stored.rooms.flatMap((room) =>
            room.offers.filter(pricingOfferOnBookingPage).map((offer) => ({
              roomTypeId: room.roomTypeId,
              offerId: offer.id,
              revision: offer.termsRevision,
            })),
          ),
        );
        if (!terms) return fail("invalid");
        const finance = await lockFinanceReplacementPricingReadiness(client, {
          propertyId: currentScope.propertyId,
          currency: stored.currency,
          pricingRevision: stored.revision,
          terms,
        });
        const settings = (
          await client.query(
            "SELECT payments_enabled, accepted_methods FROM finance.payment_settings WHERE property_id=$1",
            [currentScope.propertyId],
          )
        ).rows[0];
        return {
          publishedRevision: stored.revision,
          rates: terms,
          methods: finance.kind === "ready" ? finance.methods : [],
          cardChosen:
            settings?.payments_enabled === true &&
            Array.isArray(settings.accepted_methods) &&
            settings.accepted_methods.includes("card"),
        };
      } finally {
        try {
          await client.query("ROLLBACK");
        } finally {
          client.release();
        }
      }
    },
    async readTerms(propertyId: string, roomTypeId: string, offerId: string) {
      return booking.read(trustedContext, scope(propertyId), roomTypeId, offerId);
    },
    async reviewCharges(propertyId: string, draftId: string) {
      const currentScope = scope(propertyId),
        draft = await store.readDraft(currentScope, draftId);
      if (!draft) return null;
      if (draft.stale) throw new PricingStorageError("stale");
      const fingerprint = replacementChargeFingerprint(
        currentScope.propertyId,
        draft.snapshot,
        draft.effectiveSources ?? draft.sources,
      );
      if (!fingerprint) return fail("invalid");
      return {
        draftId: draftId.toLowerCase(),
        ...draft,
        fingerprint,
        declaration: "all_mandatory_charges_included" as const,
      };
    },
    async read(propertyId: string) {
      return store.read(scope(propertyId));
    },
    async readDraft(propertyId: string, draftId: string) {
      return store.readDraft(scope(propertyId), draftId);
    },
    async saveDraft(propertyId: string, input: Parameters<Store["saveDraft"]>[1]) {
      return store.saveDraft(scope(propertyId), input);
    },
    async confirmCharges(propertyId: string, input: ChargeCommand) {
      return charges.confirm(trustedContext, scope(propertyId), input);
    },
    async publish(propertyId: string, input: Publication) {
      const currentScope = scope(propertyId);
      if (!pricingObject(input) || !pricingObject(input.draft)) return fail("invalid");
      // Retain the original complete command: no draft reload before historical receipt lookup.
      return store.save(currentScope, input);
    },
  };
}
