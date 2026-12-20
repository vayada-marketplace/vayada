// VAY-2728 (AI onboarding from an Airbnb link, VAY-2721): a new hotel's first price for one room
// type, from the chat (Airbnb's page has no prices). It is the first run's own price (one price per
// room and night, room only, paid at the hotel, free cancellation until 1, 3, 7 or 14 days before
// arrival), published through pricing-v2 the way the first run publishes its placeholder: terms →
// prepare → draft → the charges declaration → publish. Every step has its own retry key, so the
// same request after a failure resumes where it stopped and never publishes twice.
//
// Only a room type with no price, the first run's placeholder or a first price set here before is
// priced; one whose prices were set up in Rooms & Rates is refused. The placeholder is never carried
// into a real publish: while it is the latest publish, the placeholder room types this call does
// not price are left without a price, so the booking page still waits for theirs.
import { authorityNarrowing, type RequestContext } from "@vayada/backend-auth";
import {
  firstRunCancellationTerms,
  firstRunPriceMinor,
  firstRunPricing,
  FIRST_RUN_FREE_CANCELLATION_DAYS,
  type FirstRunFreeCancellationDays,
} from "@vayada/domain-booking";
import {
  pricingCurrencyScale,
  type PricingCapacity,
  type PricingConfiguration,
} from "@vayada/domain-pms";
import type { Pool } from "pg";

import { aiFirstPriceBreach } from "./aiPriceLimits.js";
import { firstRunUuid, isFirstRunPlaceholderPricingRequestId } from "./hotelFirstRunPricing.js";
import type { ReplacementPricingCoreCommands } from "./replacementPricingCommands.js";
import { readCurrentPricingSnapshot } from "./replacementPricingSnapshot.js";
import { lockReplacementPricingSources } from "./replacementPricingStorageGuard.js";
import { PricingStorageError, type PricingStorageScope } from "./replacementPricingStore.js";

type Commands = ReplacementPricingCoreCommands;

/** How a room type is priced now, as far as a first price goes. */
export type FirstPriceRoomState =
  /** No published price: a room type added since the last publish. */
  | "none"
  /** The first run's placeholder (100 a night), which keeps the booking page from publishing. */
  | "placeholder"
  /** A first price set here before, untouched since: setting it again replaces it. */
  | "first_price"
  /** Prices set up in Rooms & Rates (more rates, other terms, dated or per-guest prices). */
  | "set_in_vayada";

export type FirstPricesRoom = Readonly<{
  roomTypeId: string;
  state: FirstPriceRoomState;
  /** For "first_price": the price per night (minor units) and the free cancellation days. */
  pricePerNightMinor?: string;
  freeCancellationDays?: FirstRunFreeCancellationDays;
}>;

export type FirstPricesBasis = Readonly<{
  /** The published pricing revision; 0 when nothing is published yet. */
  revision: number;
  /** The hotel's pricing currency (set up in the first run); null when it has none yet. */
  currency: string | null;
  /** The hotel's active room types. */
  rooms: readonly FirstPricesRoom[];
}>;

export type FirstPricesCommand = Readonly<{
  requestId: string;
  /** The published revision the price is set on (0: nothing published yet). */
  expectedRevision: number;
  roomTypeId: string;
  /** "120" or "120.50", in the hotel's currency. */
  pricePerNight: string;
  freeCancellationDays: FirstRunFreeCancellationDays;
}>;

/** The offer of a first price set here: one per room type, so setting it again replaces it. */
export function firstPriceOfferId(propertyId: string, roomTypeId: string): string {
  return firstRunUuid(propertyId, "ai_first_price_offer", roomTypeId.toLowerCase());
}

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

/** A configuration without what each publish or staging changes. */
const shape = (room: PricingConfiguration) =>
  canonical({
    ...room,
    revision: null,
    offers: room.offers.map((offer) => ({ ...offer, termsRevision: null })),
  });

type Locked = {
  stored: Awaited<ReturnType<typeof readCurrentPricingSnapshot>>;
  placeholder: boolean;
  currency: string | null;
  active: Map<string, PricingCapacity | null>;
  /** The terms of each published offer, by its terms revision. */
  terms: Map<string, unknown>;
  /** Each room as the latest first-prices publish of that room published it. */
  setHere: Map<string, unknown>;
};

/**
 * How a published room is priced. A first price is recognised by its shape: exactly what
 * firstRunPricing builds for this room's own offer at its own price and capacity, and the first
 * run's terms for one of the four cancellation choices. Anything else a person set up in vayada.
 */
function classify(
  propertyId: string,
  room: PricingConfiguration,
  placeholder: boolean,
  terms: Map<string, unknown>,
  setHere: unknown,
): FirstPricesRoom {
  const roomTypeId = room.roomTypeId;
  const placeholderOffer = firstRunUuid(propertyId, "first_run_offer", roomTypeId);
  if (placeholder && room.offers.length === 1 && room.offers[0]!.id === placeholderOffer)
    return { roomTypeId, state: "placeholder" };
  const offer = room.offers[0];
  const base = offer?.price.kind === "independent" ? offer.price.calendar.base : null;
  // Untouched since: exactly as this route published it, terms revision included (a person's
  // change in Rooms & Rates, even one of the same shape, publishes another configuration).
  const unchanged =
    setHere !== undefined &&
    canonical({ ...room, revision: null }) ===
      canonical({ ...(setHere as object), revision: null });
  if (
    unchanged &&
    room.offers.length === 1 &&
    offer!.id === firstPriceOfferId(propertyId, roomTypeId) &&
    base?.mode === "flat"
  ) {
    const rebuilt = firstRunPricing({
      propertyId,
      roomTypeId,
      offerId: offer!.id,
      currency: room.currency,
      capacity: room.capacity,
      pricePerNight: minorToDecimal(base.amountMinor, room.currency),
    });
    const stagedTerms = terms.get(offer!.termsRevision);
    const days = FIRST_RUN_FREE_CANCELLATION_DAYS.find(
      (each) =>
        rebuilt &&
        canonical(stagedTerms) ===
          canonical({
            ...rebuilt.terms,
            expectedRevision: undefined,
            cancellation: { kind: "flexible", terms: { ...firstRunCancellationTerms(each) } },
            revision: offer!.termsRevision,
          }),
    );
    if (rebuilt && days && shape(rebuilt.configuration) === shape(room))
      return {
        roomTypeId,
        state: "first_price",
        pricePerNightMinor: base.amountMinor,
        freeCancellationDays: days,
      };
  }
  return { roomTypeId, state: "set_in_vayada" };
}

/** "12050" in EUR → "120.50" (what firstRunPricing takes back). */
function minorToDecimal(minor: string, currency: string): string {
  const scale = pricingCurrencyScale(currency) ?? 0;
  if (scale === 0) return minor;
  const digits = minor.padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

async function readLocked(
  client: { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> },
  propertyId: string,
): Promise<Locked> {
  const stored = await readCurrentPricingSnapshot(client, propertyId);
  const requestId = stored
    ? (
        await client.query(
          "SELECT request_id FROM pms.pricing_v2_revisions WHERE property_id=$1 AND revision=$2",
          [propertyId, stored.revision],
        )
      ).rows[0]?.request_id
    : null;
  const currency = (
    await client.query(
      "SELECT currency::text AS currency FROM pms.property_pricing_settings WHERE property_id=$1",
      [propertyId],
    )
  ).rows[0]?.currency;
  const active = new Map(
    (
      await client.query(
        "SELECT id::text AS id, occupancy_limits FROM pms.room_types WHERE property_id=$1 AND active",
        [propertyId],
      )
    ).rows.map((row) => [row.id as string, capacityOf(row.occupancy_limits)]),
  );
  const revisions = (stored?.rooms ?? []).flatMap((room) =>
    room.offers.map((offer) => offer.termsRevision),
  );
  const terms = new Map(
    revisions.length === 0
      ? []
      : (
          await client.query(
            "SELECT revision::text AS revision, terms FROM booking.pricing_v2_offer_terms WHERE property_id=$1 AND revision::text = ANY($2::text[])",
            [propertyId, revisions],
          )
        ).rows.map((row) => [row.revision as string, row.terms]),
  );
  // The revision a first price was set in names its room in its request id (publishKey).
  const setHere = new Map(
    (
      await client.query(
        `SELECT DISTINCT ON (r.room_type_id) r.room_type_id::text AS room_type_id, r.configuration
        FROM pms.pricing_v2_rooms r JOIN pms.pricing_v2_revisions v USING(property_id,revision)
        WHERE r.property_id=$1 AND v.request_id LIKE 'first-prices:' || r.room_type_id::text || ':%'
        ORDER BY r.room_type_id, r.revision DESC`,
        [propertyId],
      )
    ).rows.map((row) => [row.room_type_id as string, row.configuration]),
  );
  return {
    stored,
    setHere,
    placeholder: isFirstRunPlaceholderPricingRequestId(requestId),
    currency: typeof currency === "string" ? currency : (stored?.currency ?? null),
    active,
    terms,
  };
}

function capacityOf(value: unknown): PricingCapacity | null {
  if (!value || typeof value !== "object") return null;
  const { total, adults, children } = value as Record<string, unknown>;
  return [total, adults, children].every((n) => Number.isSafeInteger(n) && (n as number) >= 0) &&
    (total as number) >= 1
    ? { total: total as number, adults: adults as number, children: children as number }
    : null;
}

function basisOf(propertyId: string, locked: Locked): FirstPricesBasis {
  const published = new Map((locked.stored?.rooms ?? []).map((room) => [room.roomTypeId, room]));
  return {
    revision: locked.stored?.revision ?? 0,
    currency: locked.currency,
    rooms: [...locked.active.keys()].sort().map((roomTypeId) => {
      const room = published.get(roomTypeId);
      return room
        ? classify(
            propertyId,
            room,
            locked.placeholder,
            locked.terms,
            locked.setHere.get(roomTypeId),
          )
        : { roomTypeId, state: "none" as const };
    }),
  };
}

async function withReadTransaction<T>(
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
  read: (client: Parameters<typeof readLocked>[0]) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    if (!(await lockReplacementPricingSources(client, context, scope, "read")))
      throw new PricingStorageError("denied");
    return await read(client);
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

/** What a first price is set from: the published revision, the currency and each room's state. */
export async function readFirstPricesBasis(
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
): Promise<FirstPricesBasis> {
  return withReadTransaction(pool, context, scope, async (client) =>
    basisOf(scope.propertyId, await readLocked(client, scope.propertyId)),
  );
}

/** The draft of one request: the same request (key and body) always names the same draft. */
function draftIdFor(propertyId: string, command: FirstPricesCommand, ai: boolean): string {
  // An AI request never resumes a person's draft (its ceiling is checked when the draft is made).
  return firstRunUuid("pricing.v2.first-prices", propertyId, ai, canonical(command));
}

export async function applyFirstPrices(
  commands: Commands,
  pool: Pool,
  context: RequestContext | null,
  scope: PricingStorageScope,
  command: FirstPricesCommand,
): Promise<{
  revision: number;
  replayed: boolean;
  roomTypeId: string;
  currency: string;
  pricePerNightMinor: string;
  freeCancellationDays: FirstRunFreeCancellationDays;
}> {
  const propertyId = scope.propertyId;
  const roomTypeId = command.roomTypeId.toLowerCase();
  // Each step's key adds to it ("first-prices:<room>:" and ":publish" the most) and the stored keys
  // hold 200.
  if (command.requestId.length > 140) throw new PricingStorageError("invalid");
  const ai = !!context && authorityNarrowing(context) !== null;
  const draftId = draftIdFor(propertyId, command, ai);
  let draft = await commands.readDraft(propertyId, draftId);
  let currency = draft?.snapshot.currency ?? null;
  if (!draft) {
    const { locked, basis, termsHead } = await withReadTransaction(
      pool,
      context,
      scope,
      async (client) => {
        const locked = await readLocked(client, propertyId);
        const head = (
          await client.query(
            "SELECT revision::text AS revision FROM booking.pricing_v2_offer_term_heads WHERE property_id=$1 AND room_type_id=$2 AND offer_id=$3",
            [propertyId, roomTypeId, firstPriceOfferId(propertyId, roomTypeId)],
          )
        ).rows[0]?.revision;
        return {
          locked,
          basis: basisOf(propertyId, locked),
          termsHead: typeof head === "string" ? head : null,
        };
      },
    );
    if (basis.revision !== command.expectedRevision)
      throw new PricingStorageError("stale", "prices_changed");
    if (!basis.currency) throw new PricingStorageError("invalid", "no_currency");
    currency = basis.currency;
    const room = basis.rooms.find((each) => each.roomTypeId === roomTypeId);
    const capacity = locked.active.get(roomTypeId);
    if (!room || !capacity) throw new PricingStorageError("invalid", "unknown_room");
    if (room.state === "set_in_vayada") throw new PricingStorageError("invalid", "set_in_vayada");
    const offerId = firstPriceOfferId(propertyId, roomTypeId);
    const built = firstRunPricing({
      propertyId,
      roomTypeId,
      offerId,
      currency,
      capacity,
      pricePerNight: command.pricePerNight,
      freeCancellationDays: command.freeCancellationDays,
    });
    if (!built) throw new PricingStorageError("invalid", "price_invalid");
    // An AI request stays under the AI's ceiling for a price per night, whatever reached here.
    if (ai) {
      const breach = aiFirstPriceBreach(command.pricePerNight, currency);
      if (breach) throw new PricingStorageError("outside_limits", breach);
    }
    const baseRevision = basis.revision;
    const draftContext = { draftId, baseRevision };
    const { expectedRevision: _none, ...terms } = built.terms;
    const staged = await commands.stageTerms(
      propertyId,
      { requestId: `${command.requestId}:terms`, expectedRevision: termsHead, terms },
      draftContext,
    );
    const revision = baseRevision + 1;
    const kept = (locked.stored?.rooms ?? []).filter((each) => {
      if (each.roomTypeId === roomTypeId || !locked.active.has(each.roomTypeId)) return false;
      // The placeholder is never carried into a real publish (VAY-2451).
      return basis.rooms.find((one) => one.roomTypeId === each.roomTypeId)?.state !== "placeholder";
    });
    const prepared = await commands.prepare(
      propertyId,
      {
        currency,
        rooms: [
          ...kept.map((each) => ({ ...each, revision })),
          {
            ...built.configuration,
            offers: built.configuration.offers.map((offer) => ({
              ...offer,
              termsRevision: staged.revision,
            })),
            revision,
          },
        ],
      },
      draftContext,
    );
    await commands.saveDraft(propertyId, {
      draftId,
      expectedDraftRevision: 0,
      baseRevision,
      ...prepared,
    });
    draft = await commands.readDraft(propertyId, draftId);
    if (!draft) throw new PricingStorageError("stale");
  }
  if (draft.baseRevision !== command.expectedRevision)
    throw new PricingStorageError("idempotency_conflict");

  if (!draft.snapshot.ownerReferences.charges) {
    // The person's "prices include all mandatory taxes and fees", given with the price (an AI
    // request's is marked as the AI's, VAY-2728 Q4).
    const review = await commands.reviewCharges(propertyId, draftId);
    if (!review || review.revision !== draft.revision) throw new PricingStorageError("stale");
    const declared = await commands.confirmCharges(propertyId, {
      draftId,
      expectedDraftRevision: review.revision,
      claimedFingerprint: review.fingerprint,
      declaration: review.declaration,
      ...(ai ? { declaredVia: "ai_price_change" as const } : {}),
      requestId: `${command.requestId}:charges`,
    });
    await commands.saveDraft(propertyId, {
      draftId,
      expectedDraftRevision: review.revision,
      baseRevision: review.baseRevision,
      sources: review.sources,
      ...(review.effectiveSources ? { effectiveSources: review.effectiveSources } : {}),
      snapshot: {
        ...review.snapshot,
        ownerReferences: { ...review.snapshot.ownerReferences, charges: declared.id },
      },
    });
    draft = await commands.readDraft(propertyId, draftId);
    if (!draft?.snapshot.ownerReferences.charges) throw new PricingStorageError("stale");
  }
  // From the draft as saved: the same request again replays the publish, after it went out too.
  const snapshot = draft.snapshot;
  const published = await commands.publish(propertyId, {
    expectedRevision: draft.baseRevision,
    sources: draft.sources,
    ...(draft.effectiveSources ? { effectiveSources: draft.effectiveSources } : {}),
    snapshot,
    draft: { id: draftId, revision: draft.revision },
    requestId: `first-prices:${roomTypeId}:${command.requestId}:publish`,
  });
  const minor = firstRunPriceMinor(command.pricePerNight, currency ?? snapshot.currency);
  if (!minor) throw new PricingStorageError("invalid", "price_invalid");
  return {
    revision: published.revision,
    replayed: published.replayed,
    roomTypeId,
    currency: currency ?? snapshot.currency,
    pricePerNightMinor: minor,
    freeCancellationDays: command.freeCancellationDays,
  };
}
