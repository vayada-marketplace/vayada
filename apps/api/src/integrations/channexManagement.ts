import type { dispatchNextChannexClosedUpload } from "../domains/channexNextClosedUpload.js";
import type { ChannexLiveFirstReads } from "../domains/channexFreeRoomsFirst.js";
import type { activatePublishedChannexOffers } from "../domains/replacementPricingOfferOwners.js";
import type { advancePublishedChannexOfferCreates } from "../domains/channexPublishedOfferCreate.js";
import type { prepareNextChannexRoomAvailabilityDispatch } from "../domains/channexRoomAvailabilityCoordinator.js";
import type { reconcilePendingChannexRoomAvailability } from "../domains/channexPendingRoomAvailabilityReconciliation.js";
import { readChannexResponse } from "./channexResponseBody.js";
import {
  ChannexAriTaskPendingError,
  ChannexReadUnavailableError,
  channexRetryAfterMs,
} from "./channexAriTaskReadback.js";
import {
  CHANNEX_INITIAL_ARI_PRICE_FIELDS,
  CHANNEX_INITIAL_ARI_READ_NIGHTS,
  CHANNEX_INITIAL_ARI_RULE_FIELDS,
} from "./channexInitialAriBatchReadback.js";
import type { reconcilePendingChannexUploads } from "../domains/channexPendingUploadReconciliation.js";
import {
  ChannexMealSyncError,
  reconcileChannexMeals,
  type ChannexMeal,
} from "./channexMealSync.js";
import type {
  ChannexConnectedChannel,
  ChannexRatePlanMapping,
  ChannexRoomTypeMapping,
} from "@vayada/domain-pms-channex";

import type {
  ChannexManagementJob,
  ChannexManagementProvider,
  ChannexManagementProviderFailure,
  ChannexManagementProviderSuccess,
} from "../jobs/pmsChannexManagementWorker.js";
import {
  reconcileChannexInventoryRules,
  type InventoryRulesPlan,
} from "./channexInventoryRules.js";

type ChannexRequest = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  resolveBody?: (externalRoomTypeIds: ReadonlyMap<string, string>) => unknown;
  skipIf?:
    | { kind: "property" }
    | { kind: "room_type"; roomTypeId: string }
    | { kind: "rate_plan"; ratePlanId: string; channel: string }
    | { kind: "messaging" };
  capture?:
    | { kind: "property" }
    | { kind: "property_list"; title: string }
    | { kind: "property_deleted" }
    | { kind: "channels" }
    | {
        kind: "room_type_list";
        rooms: Array<{ roomTypeId: string; roomTypeName: string }>;
      }
    | { kind: "room_type"; roomTypeId: string; roomTypeName: string }
    | {
        kind: "rate_plan_list";
        rates: Array<{
          roomTypeId: string;
          ratePlanId: string;
          ratePlanName: string;
          providerTitle: string;
          channel: string;
          sellMode: "per_room" | "per_person";
          markupPercent: number;
          externalRoomTypeId?: string;
        }>;
      }
    | {
        kind: "rate_plan";
        roomTypeId: string;
        ratePlanId: string;
        ratePlanName: string;
        channel: string;
        sellMode: "per_room" | "per_person";
        markupPercent: number;
        externalRoomTypeId?: string;
      }
    | { kind: "messaging_list" }
    | { kind: "messaging_installed" };
};

export type ChannexManagementActionPlan = {
  inventoryRules?: InventoryRulesPlan;
  requests: ChannexRequest[];
  meals?: Array<{
    ratePlanId: string;
    channel: string;
    mealType: ChannexMeal["mealType"];
    externalRatePlanId?: string;
    externalRoomTypeId?: string;
  }>;
  recoveryChannelId?: string;
  verifyRecovery?: boolean;
  recoveryScopeCovered?: boolean;
  externalPropertyId?: string;
  roomTypeMappings?: ChannexRoomTypeMapping[];
  ratePlanMappings?: ChannexRatePlanMapping[];
  bookingRevisionHandoff?: (revisions: unknown[]) => Promise<void>;
  checkpoint?: (progress: ChannexManagementProviderSuccess) => Promise<void>;
};

export type ChannexManagementPlanPort = {
  withPropertyLock?<T>(
    job: ChannexManagementJob,
    work: (preparePlan: () => Promise<ChannexManagementActionPlan>) => Promise<T>,
  ): Promise<T>;
  plan(job: ChannexManagementJob): Promise<ChannexManagementActionPlan>;
};

export class ChannexAriMappingMissingError extends Error {
  constructor() {
    super("Future availability cannot sync: an active Channex room or rate mapping is missing.");
  }
}

/** VAY-2108: one sync turn sends several room-nights instead of one. Channex allows 10
 * availability requests a minute per property, so sends are spaced; each send is reconciled in
 * the same turn after Channex had time to finish its task. A turn checks its limits only once its
 * last send is reconciled, so the next turn starts with nothing pending and well after that send.
 * It stays well inside the 5-minute job lease (refreshed on every send). */
export type ChannexAvailabilityPacing = Readonly<{
  /** Wait after a send before reconciling it. */
  settleMs: number;
  /** Minimum time from one availability POST returning to the next night's claim. */
  spacingMs: number;
  maxSends: number;
  turnBudgetMs: number;
  /** True once the process is shutting down: the turn ends before its next send. */
  stopping: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}>;

/** One send per turn unless the caller opts in (the production wiring does). */
const DEFAULT_AVAILABILITY_PACING: ChannexAvailabilityPacing = {
  settleMs: 3_000,
  spacingMs: 7_000,
  maxSends: 1,
  turnBudgetMs: 120_000,
  stopping: () => false,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/** Production pacing: up to 15 room-nights per turn of at most about 2 minutes (about 7 a
 * minute, under Channex's 10), so other hotels' jobs on the same worker wait little. */
export const CHANNEX_PRODUCTION_AVAILABILITY_PACING = { maxSends: 15 } as const;

/** VAY-2108: the same pacing for a new plan's initial (closed) uploads, one plan night per
 * restrictions POST: up to 15 per turn instead of one. Channex's limit is per property and kind. */
// 8 s spacing (not availability's 7 s): the next turn's first upload can follow the last one by
// about 6-9 s, and a 429 uses up one of a night's three unanswered replies.
export const CHANNEX_PRODUCTION_UPLOAD_PACING = { maxSends: 15, spacingMs: 8_000 } as const;

/** VAY-2684: a saved calendar's nights are prepared within seconds; a waiting rate tries again then. */
const CALENDAR_SAVE_RETRY_MS = 30_000;

/** VAY-2685: Channex takes 10 price requests a minute per hotel. A new rate's closed nights stop at
 * this many in the last minute, so that a live rate's price or stop-sell always finds room. */
const CLOSED_NIGHT_PRICE_SENDS = 8;

type LivePricesCurrent = Readonly<{
  kind: "offer_ari_current";
  skipped: readonly { targetId: string; reason: string }[];
}>;
type RoomsCurrent = Extract<
  Awaited<ReturnType<typeof prepareNextChannexRoomAvailabilityDispatch>>,
  { kind: "room_availability_current" }
>;

export function createChannexManagementProvider(config: {
  apiBaseUrl: string;
  apiKey: string;
  plans: ChannexManagementPlanPort;
  fetch?: typeof fetch;
  canSyncAri?: boolean;
  /** VAY-2108: how one sync turn paces its room-night availability sends (defaults below). */
  availabilityPacing?: Partial<ChannexAvailabilityPacing>;
  /** VAY-2108: how one sync turn paces its initial plan uploads (same defaults: one per turn). */
  uploadPacing?: Partial<ChannexAvailabilityPacing>;
  dispatchClosedUpload?: (
    lease: Parameters<typeof dispatchNextChannexClosedUpload>[1],
    ports: Parameters<typeof dispatchNextChannexClosedUpload>[2],
  ) => ReturnType<typeof dispatchNextChannexClosedUpload>;
  reconcileClosedUploads?: (
    lease: Parameters<typeof reconcilePendingChannexUploads>[1],
    get: Parameters<typeof reconcilePendingChannexUploads>[2],
  ) => ReturnType<typeof reconcilePendingChannexUploads>;
  reconcileRoomAvailability?: (
    lease: Parameters<typeof reconcilePendingChannexRoomAvailability>[2],
    get: Parameters<typeof reconcilePendingChannexRoomAvailability>[3],
  ) => ReturnType<typeof reconcilePendingChannexRoomAvailability>;
  prepareRoomAvailability?: (
    lease: Parameters<typeof prepareNextChannexRoomAvailabilityDispatch>[2],
    get: Parameters<typeof prepareNextChannexRoomAvailabilityDispatch>[3],
  ) => ReturnType<typeof prepareNextChannexRoomAvailabilityDispatch>;
  /** VAY-2684: for a hotel whose free rooms go before anything of a new rate, a small read of the
   * counts Channex should show (it answers the same until a room is taken or freed); else null. */
  freeRoomsFirst?: (propertyId: string) => Promise<ChannexLiveFirstReads | null>;
  activatePublishedOffers?: (
    lease: Parameters<typeof activatePublishedChannexOffers>[1],
    options: Parameters<typeof activatePublishedChannexOffers>[2],
  ) => ReturnType<typeof activatePublishedChannexOffers>;
  advancePublishedOffers?: (
    lease: Parameters<typeof advancePublishedChannexOfferCreates>[1],
    ports: Parameters<typeof advancePublishedChannexOfferCreates>[2],
  ) => ReturnType<typeof advancePublishedChannexOfferCreates>;
  /** VAY-2108 D3: settle earlier ongoing offer ARI deliveries from Channex task readback. */
  reconcileOfferDeliveries?: (
    lease: { jobId: string; attemptNumber: number; workerId: string },
    get: (path: string, signal: AbortSignal) => Promise<unknown>,
  ) => Promise<
    | { kind: "pending_deliveries_reconciled"; count: number }
    | { kind: "unavailable"; reason: string; readFailure?: ChannexReadUnavailableError }
  >;
  /** VAY-2108 D3: claim the next ongoing offer ARI delivery of the owned hotel. VAY-2685: the step
   * before a new rate's upload passes `whileUploading`. */
  prepareOfferDelivery?: (
    lease: {
      jobId: string;
      attemptNumber: number;
      workerId: string;
    },
    options?: Readonly<{ whileUploading?: boolean }>,
  ) => Promise<
    | {
        kind: "offer_ari_current";
        targetCount: number;
        skipped: readonly { targetId: string; reason: string }[];
      }
    | {
        kind: "prepared";
        deliveryId: string;
        targetId: string;
        dispatch(
          post: (
            request: { method: "POST"; path: "/api/v1/restrictions"; body: unknown },
            signal: AbortSignal,
          ) => Promise<Response>,
        ): Promise<
          | { kind: "retained"; deliveryId: string }
          | { kind: "delivery_failed"; deliveryId: string; reason: string }
          | {
              kind: "receipt_pending";
              deliveryId: string;
              persist: () => Promise<unknown>;
              failed: string | null;
            }
          | { kind: "unavailable"; reason: string }
        >;
      }
    | { kind: "unavailable"; reason: string }
  >;
  bootstrapPublishedOffer?: (
    job: ChannexManagementJob,
    workerId: string,
    ports: {
      get(path: string, signal: AbortSignal): Promise<unknown>;
      create(
        request: { method: "POST"; path: "/api/v1/rate_plans"; body: unknown },
        signal: AbortSignal,
      ): Promise<Response>;
    },
  ) => Promise<
    | { kind: "ready" }
    | { kind: "creation_retained"; attemptId: string }
    | { kind: "unavailable"; reason: string }
  >;
}): ChannexManagementProvider {
  const apiBaseUrl = requiredUrl(config.apiBaseUrl);
  const apiKey = required(config.apiKey, "Channex apiKey");
  const fetcher = config.fetch ?? fetch;
  // VAY-2685: when each hotel's price requests of the last minute went out, whichever job sent them
  // (one worker runs them all; after a restart the count starts again).
  const priceSends = new Map<string, Array<{ at: number; closed: boolean }>>();
  const recentPriceSends = (propertyId: string, now: number) =>
    (priceSends.get(propertyId) ?? []).filter(({ at }) => now - at < 60_000);
  const countPriceSend = (propertyId: string, now: number, closed: boolean) =>
    void priceSends.set(propertyId, [...recentPriceSends(propertyId, now), { at: now, closed }]);
  const priceSendWaitMs = (propertyId: string, now: number) => {
    const recent = recentPriceSends(propertyId, now);
    return recent.length < CLOSED_NIGHT_PRICE_SENDS
      ? 0
      : recent.at(-CLOSED_NIGHT_PRICE_SENDS)!.at + 60_000 - now;
  };
  const readClosedUpload: Parameters<typeof dispatchNextChannexClosedUpload>[2]["get"] = async (
    path,
    signal,
  ) => {
    const url = new URL(path, apiBaseUrl);
    if (!allowedChannexReconciliationRead(url, apiBaseUrl))
      throw new Error("Invalid Channex read scope.");
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "GET",
        headers: { "user-api-key": apiKey },
        signal,
        redirect: "error",
      });
    } catch {
      // VAY-2626: no answer (a dropped link, or the read's time limit) is a failed read too.
      throw new ChannexReadUnavailableError(signal.aborted ? "timeout" : "no_answer");
    }
    if (!response.ok) {
      // VAY-2626: the status and Retry-After decide how long the worker waits; both are kept.
      await response.body?.cancel().catch(() => undefined);
      throw new ChannexReadUnavailableError(
        "http_status",
        response.status,
        channexRetryAfterMs(response.headers.get("retry-after")),
      );
    }
    const parsed = await readChannexResponse(response, ({ body }) => {
      try {
        return { outcome: "complete_json", value: JSON.parse(body) as unknown };
      } catch {
        return { outcome: "invalid", value: null };
      }
    });
    // VAY-2626: a cut-off, slow or unreadable body is a failed read too.
    if (parsed.outcome !== "complete_json")
      throw new ChannexReadUnavailableError(
        "unreadable",
        null,
        null,
        "Invalid Channex completion response.",
      );
    return parsed.value;
  };
  const provider = {
    async execute(
      job: ChannexManagementJob,
      input?: Parameters<ChannexManagementProvider["execute"]>[1],
      preparedPlan?: () => Promise<ChannexManagementActionPlan>,
    ): ReturnType<ChannexManagementProvider["execute"]> {
      const pricingDelivery =
        job.input.operationType === "sync_ari" ||
        (job.input.operationType === "provision" && Boolean(job.input.publishedOffer));
      if (pricingDelivery && config.canSyncAri === false) {
        return failure("invalid_state", new Error("Channex ARI capability is not mutating."));
      }
      const ariContinuationHooks = [
        config.reconcileClosedUploads,
        config.dispatchClosedUpload,
        config.reconcileRoomAvailability,
        config.prepareRoomAvailability,
      ];
      // VAY-2108 D6: restrictions live in the published configuration and reach Channex through
      // the published-offer bundle of a full sync. A restriction-only job (the retired 0167/0177
      // trigger shape, VAY-2208) has nothing of its own to send once that bundle exists; it must
      // never reach the legacy plan, which has no pricing. It sent nothing, so it leaves the ARI
      // status alone.
      if (
        job.input.operationType === "sync_ari" &&
        job.input.restrictionsOnly &&
        ariContinuationHooks.every(Boolean) &&
        config.activatePublishedOffers
      )
        return { ok: true, ariStatusUnchanged: true };
      if (
        job.input.publishedOffer &&
        (job.input.operationType !== "provision" ||
          job.input.restrictionsOnly ||
          !ariContinuationHooks.every(Boolean) ||
          !config.activatePublishedOffers)
      )
        return failure(
          "invalid_state",
          new Error("Complete published-offer delivery and activation bundle required."),
        );
      if (job.input.publishedOffer) {
        if (!input?.workerId || !config.bootstrapPublishedOffer)
          return failure(
            "invalid_state",
            new Error("Published offer provisioning is unavailable."),
          );
        const bootstrapped = await config.bootstrapPublishedOffer(job, input.workerId, {
          get: readClosedUpload,
          create: async (request, signal) => {
            if (request.method !== "POST" || request.path !== "/api/v1/rate_plans")
              throw new Error("Invalid Channex rate-plan scope.");
            signal.throwIfAborted();
            return fetcher(new URL(request.path, apiBaseUrl), {
              method: "POST",
              headers: { "user-api-key": apiKey, "content-type": "application/json" },
              body: JSON.stringify(request.body),
              signal,
              redirect: "error",
            });
          },
        });
        if (bootstrapped.kind === "creation_retained")
          return { ok: false, code: "offer_creation_retained", attemptId: bootstrapped.attemptId };
        if (bootstrapped.kind !== "ready")
          return failure(
            "invalid_state",
            new Error(`Published offer bootstrap: ${bootstrapped.reason}`),
          );
      }
      if (
        pricingDelivery &&
        !job.input.restrictionsOnly &&
        (ariContinuationHooks.some(Boolean) || Boolean(config.advancePublishedOffers)) &&
        !ariContinuationHooks.every(Boolean)
      )
        return failure(
          "invalid_state",
          new Error("Complete pricing and availability reconciliation bundle required."),
        );
      // Free rooms. One pass sends the hotel's nights (or batches) until Channex has every current
      // count; it answers `room_availability_current`, or how the turn ends. VAY-2684: a turn may run
      // several passes; Channex's limits count over the whole turn.
      const roomPacing = { ...DEFAULT_AVAILABILITY_PACING, ...config.availabilityPacing };
      type RoomSend = { attemptId: string; batch: boolean };
      const roomTurn = {
        startedAt: null as number | null,
        sends: 0,
        sentAt: 0,
        lastSent: null as RoomSend | null,
        // The hotel's nights can't be judged right now (a calendar being saved isn't prepared yet).
        notReady: false,
        // Channex refused a batch, or keeps showing a night otherwise: the job ends on it.
        refused: false,
      };
      // VAY-2565: a batch has its own progress code: the worker store reads the batch tables only for
      // it, so a worker without their grant never does.
      const roomsContinued = (sent: RoomSend) =>
        sent.batch
          ? {
              ok: false as const,
              code: "availability_batch_retained" as const,
              attemptId: sent.attemptId,
            }
          : {
              ok: false as const,
              code: "availability_upload_retained" as const,
              attemptId: sent.attemptId,
            };
      const roomsUnavailable = (error: unknown) => {
        // VAY-2622: name the real error (it was dropped here), and give a Channex task that
        // is still running a minute instead of the 1-8 s backoff that dead-lettered Tiga's
        // syncs while Channex took up to two minutes per task. VAY-2626: a failed read too.
        const readRetry = channexReadRetry(error);
        if (error instanceof ChannexReadUnavailableError)
          logChannexReadRetry(job, error, readRetry.retryAfterMs);
        return {
          ...failure(
            "provider_unavailable",
            new Error(
              `Channex availability reconciliation or upload unavailable (${availabilityErrorReason(error)}).`,
            ),
          ),
          ...channexTaskPendingRetry(error),
          ...readRetry,
        };
      };
      const sendFreeRooms = async (
        lease: { jobId: string; attemptNumber: number; workerId: string },
        reconcile: NonNullable<typeof config.reconcileRoomAvailability>,
        prepare: NonNullable<typeof config.prepareRoomAvailability>,
      ): Promise<RoomsCurrent | Awaited<ReturnType<ChannexManagementProvider["execute"]>>> => {
        const turnStarted = (roomTurn.startedAt ??= roomPacing.now());
        // Each pass tells its own outcome.
        roomTurn.notReady = roomTurn.refused = false;
        // VAY-2108: the last room-night this pass sent. Once one is sent, a send that is not
        // ready yet, an error or a stopped check ends the turn exactly as one send did before
        // (the next attempt reconciles it), so sending several nights adds no retries.
        let sent: RoomSend | undefined;
        try {
          for (;;) {
            if (sent) await roomPacing.sleep(roomPacing.settleMs);
            const reconciled = await reconcile(lease, readClosedUpload);
            if (reconciled.kind !== "pending_availability_reconciled") {
              const reason = "reason" in reconciled ? reconciled.reason : null;
              // VAY-2565: a refused batch, or a night Channex keeps showing otherwise, was settled
              // and ends the job even after a send this turn: continuing would send it again.
              const batchStop =
                reason === "availability_batch_refused" ||
                reason === "availability_batch_mismatch_repeated";
              if (sent && !batchStop) return roomsContinued(sent);
              roomTurn.refused = batchStop;
              // VAY-2565: the hotel's batch Channex answered 429 waits until its Retry-After. The
              // wait is the sending job's, so this job gets its try back (as VAY-2622 does).
              if (
                reason === "availability_rate_limited" &&
                "retryAfterMs" in reconciled &&
                typeof reconciled.retryAfterMs === "number"
              )
                return {
                  ...failure(
                    "provider_unavailable",
                    new Error(
                      "Channex availability waits for Channex's rate limit (availability_rate_limited).",
                    ),
                  ),
                  retryAfterMs: Math.min(
                    CHANNEX_READ_RETRY_MAX_MS,
                    Math.max(1_000, reconciled.retryAfterMs),
                  ),
                  inProgress: true,
                };
              return failure(
                // VAY-2352: a lost response is resent once it has settled, on a later try.
                reason === "availability_reconciliation_batch_pending" ||
                  reason === "availability_send_settling" ||
                  reason === "availability_batch_mismatch_repeated"
                  ? "provider_unavailable"
                  : // VAY-2432: Channex refused the batch (a definite 4xx), as for any refused request.
                    reason === "availability_batch_refused"
                    ? "provider_rejected"
                    : "invalid_state",
                new Error(
                  batchStop
                    ? `Saved Channex availability still requires reconciliation (${reason}).`
                    : "Saved Channex availability still requires reconciliation.",
                ),
              );
            }
            await input?.onProgress?.();
            // The turn's last send is reconciled here, so ending now leaves nothing pending.
            if (
              sent &&
              (roomTurn.sends >= roomPacing.maxSends ||
                roomPacing.now() - turnStarted >= roomPacing.turnBudgetMs ||
                roomPacing.stopping())
            )
              return roomsContinued(sent);
            // Space sends for Channex before the next night is claimed.
            if (roomTurn.lastSent) {
              const wait = roomTurn.sentAt + roomPacing.spacingMs - roomPacing.now();
              if (sent || wait > 0) await roomPacing.sleep(Math.max(0, wait));
            }
            const prepared = await prepare(lease, readClosedUpload);
            if (prepared.kind === "room_availability_current") return prepared;
            if (prepared.kind === "prepared") {
              // VAY-2565: how long Channex asks a hotel to wait after answering 429.
              const rateLimit: { waitMs: number | null } = { waitMs: null };
              const result = await prepared.dispatch(async (request, signal) => {
                if (request.method !== "POST" || request.path !== "/api/v1/availability")
                  throw new Error("Invalid Channex availability scope.");
                signal.throwIfAborted();
                const response = await fetcher(new URL(request.path, apiBaseUrl), {
                  method: "POST",
                  headers: { "user-api-key": apiKey, "content-type": "application/json" },
                  body: JSON.stringify(request.body),
                  signal,
                  redirect: "error",
                });
                if (response.status === 429)
                  rateLimit.waitMs = channexRateLimitWaitMs(response.headers.get("retry-after"));
                return response;
              });
              if (result.kind === "receipt_pending") await result.persist();
              if (result.kind === "retained" || result.kind === "receipt_pending") {
                sent = {
                  attemptId: result.attemptId,
                  batch: "batch" in prepared && prepared.batch === true,
                };
                roomTurn.sends++;
                roomTurn.lastSent = sent;
                roomTurn.sentAt = roomPacing.now();
                // VAY-2565: Channex's rate limit answered the batch: the turn ends and the job
                // waits as long as Retry-After asks (the batch's nights go out again after it).
                if (sent.batch && rateLimit.waitMs !== null) {
                  console.warn(
                    "Channex rate limit answered an availability batch; the sync waits.",
                    {
                      jobId: job.jobId,
                      attemptNumber: job.attemptNumber,
                      propertyId: job.propertyId,
                      retryAfterMs: rateLimit.waitMs,
                    },
                  );
                  return {
                    ok: false as const,
                    code: "availability_batch_retained" as const,
                    attemptId: sent.attemptId,
                    retryAfterMs: rateLimit.waitMs,
                  };
                }
                // Unpaced (the default): one send per turn, reconciled by the next attempt.
                if (roomPacing.maxSends <= 1) return roomsContinued(sent);
                await input?.onProgress?.();
                continue;
              }
              if (sent) return roomsContinued(sent);
              // VAY-2108: the final check before the POST failed (a lock wait, or the night or
              // its owner changed). Nothing was sent and the night is marked not_sent, so the
              // job retries and selects the night again from current evidence. Before, one such
              // check dead-lettered the job mid-pass.
              if (result.reason === "availability_dispatch_stale")
                return failure(
                  "provider_unavailable",
                  new Error("Channex availability was not sent; the next attempt retries it."),
                );
              return failure(
                "invalid_state",
                new Error("Channex availability dispatch is unavailable."),
              );
            } else {
              if (sent) return roomsContinued(sent);
              roomTurn.notReady =
                "reason" in prepared &&
                prepared.reason === "room_availability_coverage_unavailable";
              return failure(
                "invalid_state",
                new Error("Current Channex availability is unavailable."),
              );
            }
          }
        } catch (error) {
          return sent ? roomsContinued(sent) : roomsUnavailable(error);
        }
      };
      const uploadPacing = { ...DEFAULT_AVAILABILITY_PACING, ...config.uploadPacing };
      const deliveries =
        job.input.operationType === "sync_ari" &&
        config.reconcileOfferDeliveries &&
        config.prepareOfferDelivery
          ? { reconcile: config.reconcileOfferDeliveries, prepare: config.prepareOfferDelivery }
          : null;
      /** Settles earlier price deliveries and sends the next change of the live rates: one per turn.
       * `offer_ari_current` once Channex has them all, else how the turn ends. */
      const deliverLivePrices = async (
        lease: { jobId: string; attemptNumber: number; workerId: string },
        deliveries: {
          reconcile: NonNullable<typeof config.reconcileOfferDeliveries>;
          prepare: NonNullable<typeof config.prepareOfferDelivery>;
        },
        /** Before a new rate's upload (VAY-2685), not after its activation. */
        early = false,
      ): Promise<LivePricesCurrent | Awaited<ReturnType<ChannexManagementProvider["execute"]>>> => {
        let rateLimitedMs: number | null = null;
        const delivered = await deliveries.reconcile(lease, readClosedUpload);
        // A hotel without published prices has no live rates: the sync goes on as before.
        if (early && "reason" in delivered && delivered.reason === "publication_missing")
          return { kind: "offer_ari_current", skipped: [] };
        if (delivered.kind !== "pending_deliveries_reconciled") {
          const stopped = failure(
            transientDeliveryReason(delivered.reason) ? "provider_unavailable" : "invalid_state",
            new Error(
              `Saved Channex offer deliveries still require reconciliation (${delivered.reason}).`,
            ),
          );
          // VAY-2626: a failed Channex read waits about a minute, as availability does,
          // and the job's message names it.
          if ("readFailure" in delivered && delivered.readFailure) {
            const retry = channexReadRetry(delivered.readFailure);
            logChannexReadRetry(job, delivered.readFailure, retry.retryAfterMs);
            return {
              ...failure(
                "provider_unavailable",
                new Error(
                  `Saved Channex offer deliveries still require reconciliation (${delivered.reason}; ${channexReadReason(delivered.readFailure)}).`,
                ),
              ),
              ...retry,
            };
          }
          // VAY-2622: a Channex task still running waits, as availability does.
          return delivered.reason === "delivery_task_pending"
            ? {
                ...stopped,
                ...channexTaskPendingRetry(
                  new ChannexAriTaskPendingError(
                    "receivedAt" in delivered && typeof delivered.receivedAt === "string"
                      ? delivered.receivedAt
                      : null,
                  ),
                ),
              }
            : stopped;
        }
        await input?.onProgress?.();
        const delivery = early
          ? await deliveries.prepare(lease, { whileUploading: true })
          : await deliveries.prepare(lease);
        if (delivery.kind === "offer_ari_current") return delivery;
        if (early && delivery.kind === "unavailable" && delivery.reason === "publication_missing")
          return { kind: "offer_ari_current", skipped: [] };
        if (delivery.kind !== "prepared")
          return failure(
            transientDeliveryReason(delivery.reason) ? "provider_unavailable" : "invalid_state",
            new Error("Channex offer delivery is unavailable."),
          );
        const sent = await delivery.dispatch(async (request, signal) => {
          if (request.method !== "POST" || request.path !== "/api/v1/restrictions")
            throw new Error("Invalid Channex delivery scope.");
          signal.throwIfAborted();
          countPriceSend(job.propertyId, uploadPacing.now(), false);
          const response = await fetcher(new URL(request.path, apiBaseUrl), {
            method: "POST",
            headers: { "user-api-key": apiKey, "content-type": "application/json" },
            body: JSON.stringify(request.body),
            signal,
            redirect: "error",
          });
          if (response.status === 429)
            rateLimitedMs = channexRateLimitWaitMs(response.headers.get("retry-after"));
          return response;
        });
        if (sent.kind === "receipt_pending") await sent.persist();
        if (sent.kind === "delivery_failed" || (sent.kind === "receipt_pending" && sent.failed))
          // VAY-2685: with live rates first, a 429 waits out Channex's Retry-After and gives the try
          // back, as a batch of free rooms does; quick retries would only meet the same limit.
          return liveFirst && rateLimitedMs !== null
            ? {
                ...failure(
                  "provider_unavailable",
                  new Error("Channex offer delivery waits for Channex's rate limit."),
                ),
                retryAfterMs: rateLimitedMs,
                inProgress: true,
              }
            : failure(
                "provider_unavailable",
                new Error("Channex offer delivery was not accepted."),
              );
        if (sent.kind === "retained" || sent.kind === "receipt_pending")
          return {
            ok: false,
            code: "offer_delivery_retained",
            attemptId: sent.deliveryId,
          };
        return failure(
          transientDeliveryReason(sent.reason) ? "provider_unavailable" : "invalid_state",
          new Error("Channex offer delivery dispatch is unavailable."),
        );
      };
      /** VAY-2684: set when this hotel's free rooms go before anything of a new rate. */
      let roomsGoFirst = false;
      let roomsFirst: {
        counts: () => Promise<string>;
        seen: string;
        current: RoomsCurrent;
        pass: () => ReturnType<typeof sendFreeRooms>;
      } | null = null;
      /** VAY-2685: the same for the live rates' prices and stop-sells. */
      let liveFirst: {
        read: ChannexLiveFirstReads;
        prices: {
          seen: string;
          current: LivePricesCurrent;
          send: () => ReturnType<typeof deliverLivePrices>;
        } | null;
      } | null = null;
      /** Sends free rooms again if a room was taken or freed since the last pass; null once Channex
       * has them, else how the turn ends. */
      const freeRoomsAgain = async () => {
        if (!roomsFirst) return null;
        const seen = await roomsFirst.counts();
        if (seen === roomsFirst.seen) return null;
        const passed = await roomsFirst.pass();
        if (!("kind" in passed)) return passed;
        roomsFirst.seen = seen;
        roomsFirst.current = passed;
        return null;
      };
      /** The same for a price or stop-sell the hotel changed on a live rate. */
      const livePricesAgain = async () => {
        if (!liveFirst?.prices) return null;
        const seen = await liveFirst.read.prices();
        if (seen === liveFirst.prices.seen) return null;
        const passed = await liveFirst.prices.send();
        if (!("kind" in passed)) return passed;
        liveFirst.prices = { ...liveFirst.prices, seen, current: passed };
        return null;
      };
      /** Before each closed night of a new rate: what is live goes first (VAY-2684, VAY-2685). */
      const liveAgain = async () => {
        const rooms = await freeRoomsAgain();
        // While a calendar is being saved, free rooms wait for the next pass; the rest goes on.
        return rooms && !roomTurn.notReady ? rooms : livePricesAgain();
      };
      /** VAY-2685: both share Channex's limit of price requests; only the closed nights wait. */
      const leaveRoomForLivePrices = async (firstOfTurn: boolean) => {
        if (!liveFirst) return;
        // Only while closed nights are going out: after a burst of live changes alone there may be
        // none to send, and waiting would only hold back other hotels.
        if (
          firstOfTurn &&
          !recentPriceSends(job.propertyId, uploadPacing.now()).some(({ closed }) => closed)
        )
          return;
        // In short pieces, so that a shutdown doesn't wait up to a minute.
        for (;;) {
          const wait = priceSendWaitMs(job.propertyId, uploadPacing.now());
          if (wait <= 0 || uploadPacing.stopping()) return;
          await uploadPacing.sleep(Math.min(wait, 5_000));
          await input?.onProgress?.();
        }
      };
      if (
        job.input.operationType === "sync_ari" &&
        !job.input.restrictionsOnly &&
        input?.workerId &&
        config.freeRoomsFirst &&
        config.reconcileRoomAvailability &&
        config.prepareRoomAvailability
      ) {
        const { reconcileRoomAvailability, prepareRoomAvailability } = config;
        const lease = {
          jobId: job.jobId,
          attemptNumber: job.attemptNumber,
          workerId: input.workerId,
        };
        const pass = () => sendFreeRooms(lease, reconcileRoomAvailability, prepareRoomAvailability);
        try {
          const read = await config.freeRoomsFirst(job.propertyId);
          if (read) {
            roomsGoFirst = true;
            const counts = read.rooms;
            // Read before the pass, so a room taken during it counts as a change.
            const seen = await counts();
            const current = await pass();
            if ("kind" in current) roomsFirst = { counts, seen, current, pass };
            // While a calendar is being saved the turn goes on in the old order, so that a save never
            // ends a long first upload; the pass before activation names a problem that stays.
            else if (!roomTurn.notReady) return current;
            liveFirst = { read, prices: null };
            if (deliveries) {
              // Before any step of a new rate: it may take an hour, be refused or get stuck. What
              // there is to report (skipped rates, nothing to send) is only reported at the end.
              const send = () => deliverLivePrices(lease, deliveries, true);
              const seenPrices = await read.prices();
              const live = await send();
              if (!("kind" in live)) return live;
              liveFirst.prices = { seen: seenPrices, current: live, send };
            }
          }
        } catch (error) {
          return roomTurn.lastSent ? roomsContinued(roomTurn.lastSent) : roomsUnavailable(error);
        }
      }
      if (
        job.input.operationType === "sync_ari" &&
        !job.input.restrictionsOnly &&
        config.advancePublishedOffers
      ) {
        if (!input?.workerId)
          return failure("invalid_state", new Error("Current offer worker lease required."));
        try {
          const result = await config.advancePublishedOffers(
            { jobId: job.jobId, attemptNumber: job.attemptNumber, workerId: input.workerId },
            {
              get: readClosedUpload,
              create: async (request, signal) => {
                if (request.method !== "POST" || request.path !== "/api/v1/rate_plans")
                  throw new Error("Invalid Channex rate creation scope.");
                signal.throwIfAborted();
                return fetcher(new URL(request.path, apiBaseUrl), {
                  method: "POST",
                  headers: { "user-api-key": apiKey, "content-type": "application/json" },
                  body: JSON.stringify(request.body),
                  signal,
                  redirect: "error",
                });
              },
              // VAY-2675: one rate's meals, and nothing else of it. The body sent is rebuilt from the meals alone.
              update: async (request, signal) => {
                const body = request.body as Record<string, unknown> | null;
                const fields = body?.rate_plan as Record<string, unknown> | null | undefined;
                const meals = fields?.meal_type;
                if (
                  request.method !== "PUT" ||
                  !/^\/api\/v1\/rate_plans\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                    request.path,
                  ) ||
                  !body ||
                  typeof body !== "object" ||
                  Object.keys(body).join() !== "rate_plan" ||
                  !fields ||
                  typeof fields !== "object" ||
                  Object.keys(fields).join() !== "meal_type" ||
                  typeof meals !== "string" ||
                  !/^[a-z_]{1,40}$/.test(meals)
                )
                  throw new Error("Invalid Channex rate update scope.");
                signal.throwIfAborted();
                return fetcher(new URL(request.path, apiBaseUrl), {
                  method: "PUT",
                  headers: { "user-api-key": apiKey, "content-type": "application/json" },
                  body: JSON.stringify({ rate_plan: { meal_type: meals } }),
                  signal,
                  redirect: "error",
                });
              },
            },
          );
          if (result.kind === "retained" || result.kind === "receipt_pending") {
            if (result.kind === "receipt_pending") await result.persist();
            return { ok: false, code: "offer_create_retained", attemptId: result.attemptId };
          }
          // VAY-2675: a meals change still open comes back in a minute, without using up the job's tries.
          if (result.kind === "unavailable" && result.reason === "meals_update_pending")
            return {
              ...failure(
                "provider_unavailable",
                new Error("A Channex rate's meals change is still open (meals_update_pending)."),
              ),
              retryAfterMs: 60_000,
              inProgress: true,
            };
          if (result.kind !== "offer_creates_current") {
            const stopped = failure(
              result.kind === "unavailable" &&
                [
                  "creation_reconciliation_required",
                  "creation_batch_pending",
                  // VAY-2675: the meals step lost its lease or met a busy delivery; the next try goes on.
                  "lease_unavailable",
                  "delivery_contention",
                  "meals_update_unavailable",
                  // VAY-2699: a removed or changed new rate retires once its uploads have settled.
                  "ari_send_settling",
                ].includes(result.reason)
                ? "provider_unavailable"
                : "invalid_state",
              // The fixed reason code names the refusing step in the job's last error (VAY-2108).
              new Error(`Published Channex offer creation is unavailable (${result.reason}).`),
            );
            // VAY-2699: waiting for a retired rate's uploads to settle uses up no try.
            return "retryAfterMs" in result && typeof result.retryAfterMs === "number"
              ? { ...stopped, retryAfterMs: result.retryAfterMs, inProgress: true }
              : stopped;
          }
        } catch (error) {
          // VAY-2656: keep the database's cause. A refused privilege or a broken statement (SQLSTATE
          // class 42, e.g. 42501) never passes on a retry, so it fails the job at once; its message
          // names the table or column, never a row's values. Other classes may quote values, so
          // only their SQLSTATE is kept.
          const sqlState = postgresSqlState(error);
          if (sqlState?.startsWith("42"))
            return failure(
              "invalid_state",
              new Error(
                `Channex offer creation refused (SQLSTATE ${sqlState}): ${(error as Error).message}`,
              ),
            );
          // Our own checks of Channex's answer, and a failed read, carry fixed texts: the job names
          // them, so a stopped set-up says why (the pilot's second stop didn't).
          const reason =
            error instanceof ChannexMealSyncError
              ? error.message
              : error instanceof ChannexReadUnavailableError
                ? channexReadReason(error)
                : null;
          return failure(
            "provider_unavailable",
            new Error(
              `Channex offer creation unavailable${sqlState ? ` (SQLSTATE ${sqlState})` : reason ? `: ${reason}` : ""}.`,
            ),
          );
        }
      }
      // VAY-2108: the initial-upload turn starts with the reconcile below (see the loop further on).
      // VAY-2684: free rooms sent first count in the same turn budget.
      const uploadTurnStarted = roomTurn.startedAt ?? uploadPacing.now();
      // Whether a rate may be waiting for activation: its free rooms are then checked afresh.
      let rateWaiting = true;
      if (pricingDelivery && config.reconcileClosedUploads) {
        if (!input?.workerId)
          return failure("invalid_state", new Error("Current worker lease required."));
        try {
          const result = await config.reconcileClosedUploads(
            { jobId: job.jobId, attemptNumber: job.attemptNumber, workerId: input.workerId },
            readClosedUpload,
          );
          if (result.kind !== "pending_uploads_reconciled") {
            const stopped = failure(
              // VAY-2108: an unanswered upload waits for its send to settle, then is sent again.
              result.reason === "reconciliation_batch_pending" ||
                result.reason === "ari_send_settling" ||
                result.reason === "ari_release_contention"
                ? "provider_unavailable"
                : "invalid_state",
              new Error("Saved Channex uploads still require reconciliation."),
            );
            // The release step says when the send settles, so one later turn releases it instead
            // of several quick retries using up the job.
            return result.reason === "ari_send_settling" &&
              "retryAfterMs" in result &&
              typeof result.retryAfterMs === "number"
              ? { ...stopped, retryAfterMs: result.retryAfterMs }
              : stopped;
          }
        } catch (error) {
          // VAY-2108: the job keeps a generic error; this line names the refusing check or SQLSTATE.
          console.warn("Channex closed upload reconciliation failed.", {
            jobId: job.jobId,
            attemptNumber: job.attemptNumber,
            ...reconciliationFailureCause(error),
          });
          // VAY-2622: an upload task Channex is still running waits, as availability does.
          // VAY-2626: so does a failed Channex read, and its HTTP status is kept.
          return {
            ...failure(
              "provider_unavailable",
              error instanceof ChannexReadUnavailableError
                ? error
                : new Error("Channex completion read unavailable."),
            ),
            ...channexTaskPendingRetry(error),
            ...channexReadRetry(error),
          };
        }
      }
      if (pricingDelivery && !job.input.restrictionsOnly && config.dispatchClosedUpload) {
        if (!input?.workerId || !config.reconcileClosedUploads)
          return failure("invalid_state", new Error("Current worker and reconciliation required."));
        const lease = {
          jobId: job.jobId,
          attemptNumber: job.attemptNumber,
          workerId: input.workerId,
        };
        // VAY-2679: how long Channex asks to wait after answering a send with 429.
        const rateLimit: { waitMs: number | null } = { waitMs: null };
        const ports: Parameters<NonNullable<typeof config.dispatchClosedUpload>>[1] = {
          get: readClosedUpload,
          post: async (request, signal) => {
            if (request.method !== "POST" || request.path !== "/api/v1/restrictions")
              throw new Error("Invalid Channex upload scope.");
            signal.throwIfAborted();
            countPriceSend(job.propertyId, uploadPacing.now(), true);
            const response = await fetcher(new URL(request.path, apiBaseUrl), {
              method: "POST",
              headers: { "user-api-key": apiKey, "content-type": "application/json" },
              body: JSON.stringify(request.body),
              signal,
              redirect: "error",
            });
            if (response.status === 429)
              rateLimit.waitMs = channexRateLimitWaitMs(response.headers.get("retry-after"));
            return response;
          },
        };
        const retained = (attemptId: string) => ({
          ok: false as const,
          code: "initial_upload_retained" as const,
          attemptId,
        });
        /** VAY-2679: a batch answered 429 ends the turn; the job waits as long as Channex asks, and
         * the batch goes out again after it (as VAY-2565 does for free rooms). */
        const rateLimited = (sent: { attemptId: string; batch?: boolean }) => {
          if (!sent.batch || rateLimit.waitMs === null) return null;
          console.warn(
            "Channex rate limit answered a batch of first closed prices; the sync waits.",
            {
              jobId: job.jobId,
              attemptNumber: job.attemptNumber,
              propertyId: job.propertyId,
              retryAfterMs: rateLimit.waitMs,
            },
          );
          return { ...retained(sent.attemptId), retryAfterMs: rateLimit.waitMs };
        };
        let result: Awaited<ReturnType<NonNullable<typeof config.dispatchClosedUpload>>>;
        try {
          await leaveRoomForLivePrices(true);
          const live = await liveAgain();
          if (live) return live;
          result = await config.dispatchClosedUpload(lease, ports);
        } catch {
          return failure("provider_unavailable", new Error("Initial Channex upload unavailable."));
        }
        if (result.kind === "retained") {
          const waits = rateLimited(result);
          if (waits) return waits;
          // Unpaced (the default): one upload per turn, reconciled by the next attempt.
          if (uploadPacing.maxSends <= 1) return retained(result.attemptId);
          // VAY-2108: send more plan nights in this turn, each reconciled before the next, as the
          // availability turn does. Once one is sent, anything not ready, an error or a stop ends
          // the turn exactly as one send did before (the next attempt reconciles it), so sending
          // several adds no retries. The limits are checked only after the last send is
          // reconciled; when nothing is left, the next turn finds that and moves on to availability.
          let sentAttemptId = result.attemptId;
          let sentAt = uploadPacing.now();
          // A heartbeat failure after a send ends the turn like any other stop after a send.
          const heartbeat = async () => {
            try {
              await input.onProgress?.();
              return true;
            } catch {
              return false;
            }
          };
          for (let sends = 1; ; ) {
            if (!(await heartbeat())) return retained(sentAttemptId);
            await uploadPacing.sleep(uploadPacing.settleMs);
            try {
              const reconciled = await config.reconcileClosedUploads(lease, readClosedUpload);
              if (reconciled.kind !== "pending_uploads_reconciled") return retained(sentAttemptId);
            } catch (error) {
              console.warn("Channex closed upload reconciliation failed.", {
                jobId: job.jobId,
                attemptNumber: job.attemptNumber,
                ...reconciliationFailureCause(error),
              });
              return retained(sentAttemptId);
            }
            if (!(await heartbeat())) return retained(sentAttemptId);
            if (
              sends >= uploadPacing.maxSends ||
              uploadPacing.now() - uploadTurnStarted >= uploadPacing.turnBudgetMs ||
              uploadPacing.stopping()
            )
              return retained(sentAttemptId);
            // Space restriction POSTs for Channex before the next plan night is claimed.
            await uploadPacing.sleep(
              Math.max(0, sentAt + uploadPacing.spacingMs - uploadPacing.now()),
            );
            // Shutdown may have started during the spacing wait: claim nothing more.
            if (uploadPacing.stopping()) return retained(sentAttemptId);
            let next: Awaited<ReturnType<NonNullable<typeof config.dispatchClosedUpload>>>;
            try {
              // VAY-2684, VAY-2685: a room taken, or a price or stop-sell changed meanwhile reaches
              // Channex before the next closed night.
              await leaveRoomForLivePrices(false);
              const live = await liveAgain();
              if (live)
                // A wait Channex asked for (429) is kept; another failure the next turn names itself.
                return "attemptId" in live ||
                  roomTurn.refused ||
                  ("inProgress" in live && live.inProgress)
                  ? live
                  : retained(sentAttemptId);
              if (uploadPacing.stopping()) return retained(sentAttemptId);
              next = await config.dispatchClosedUpload(lease, ports);
            } catch {
              return retained(sentAttemptId);
            }
            if (next.kind !== "retained") return retained(sentAttemptId);
            const nextWaits = rateLimited(next);
            if (nextWaits) return nextWaits;
            sends++;
            sentAttemptId = next.attemptId;
            sentAt = uploadPacing.now();
          }
        }
        if (result.kind !== "no_closed_upload")
          return failure(
            // VAY-2715: an offer deleted or changed while this turn sent its first nights has left the published
            // prices; the next turn's create step retires its set-up (VAY-2699), so it waits instead of stopping.
            "reason" in result && result.reason === "selection_unavailable"
              ? "provider_unavailable"
              : "invalid_state",
            // The fixed reason code names the refusing check, as for offer creation above.
            new Error(
              `Initial Channex preparation does not complete full sync (${result.reason}).`,
            ),
          );
        rateWaiting = result.waiting !== 0;
      }
      if (pricingDelivery && !job.input.restrictionsOnly) {
        if (Boolean(config.reconcileRoomAvailability) !== Boolean(config.prepareRoomAvailability))
          return failure(
            "invalid_state",
            new Error("Availability dispatch and reconciliation must be configured together."),
          );
        if (config.reconcileRoomAvailability && config.prepareRoomAvailability) {
          if (!input?.workerId)
            return failure(
              "invalid_state",
              new Error("Current availability worker lease required."),
            );
          const lease = {
            jobId: job.jobId,
            attemptNumber: job.attemptNumber,
            workerId: input.workerId,
          };
          try {
            // VAY-2684: a turn that sent free rooms first doesn't scan again unless they changed. A
            // rate that waits for activation does need the fresh pass: activation refuses a count
            // Channex doesn't have, and the job would end on a booking that came in meanwhile.
            const prepared =
              roomsFirst && !rateWaiting
                ? ((await freeRoomsAgain()) ?? roomsFirst.current)
                : await sendFreeRooms(
                    lease,
                    config.reconcileRoomAvailability,
                    config.prepareRoomAvailability,
                  );
            if (!("kind" in prepared))
              return roomsGoFirst && rateWaiting && roomTurn.notReady
                ? {
                    // VAY-2684: a whole upload doesn't end on a calendar saved in this moment.
                    ...failure(
                      "provider_unavailable",
                      new Error("Channex availability waits for the hotel's calendar."),
                    ),
                    retryAfterMs: CALENDAR_SAVE_RETRY_MS,
                  }
                : prepared;
            // Activation and delivery keep their own outcomes.
            if (config.activatePublishedOffers) {
              // VAY-2108: activation rechecks the same nights, from after a Channex cut-off.
              const activated = await config.activatePublishedOffers(lease, {
                availabilityFrom: prepared.from,
              });
              // VAY-2108 D3: after activation, keep every active rate plan current. A target
              // whose configuration or binding changed (D5) does not block the others: the
              // delivery step skips and reports it per target. Only a full sync_ari job
              // delivers; a provisioning job's work ends at activation (0520 guard).
              const changedTarget =
                activated.kind === "unavailable" &&
                (activated.reason === "active_offer_configuration_changed" ||
                  activated.reason === "active_offer_binding_changed");
              if (activated.kind === "all_targets_active" || (changedTarget && deliveries)) {
                if (!deliveries) return { ok: true };
                // VAY-2685: nothing left to send and no rate just activated: the first look stands.
                const live =
                  liveFirst?.prices &&
                  !rateWaiting &&
                  (await liveFirst.read.prices()) === liveFirst.prices.seen
                    ? liveFirst.prices.current
                    : await deliverLivePrices(lease, deliveries);
                if (!("kind" in live)) return live;
                return {
                  ok: true,
                  // Activation's own report stays visible: with a changed sibling, D5 does
                  // not activate the hotel's pending targets either (follow-up in the contract).
                  skippedOfferTargets: changedTarget
                    ? [{ targetId: "activation", reason: activated.reason }, ...live.skipped]
                    : live.skipped,
                };
              }
              if (activated.kind !== "no_targets")
                return failure(
                  // VAY-2684: a room taken after the pass: the next turn sends it, then activates.
                  activated.reason === "target_activation_pending" ||
                    (roomsGoFirst && activated.reason === "room_availability_coverage_unavailable")
                    ? "provider_unavailable"
                    : "invalid_state",
                  new Error("Verified Channex offer activation is unavailable."),
                );
              // VAY-2108 D6: a hotel without published offer targets yet has sent its room
              // availability and has no rates to deliver; the legacy plan has nothing for it.
              // This holds with or without the delivery switch, so an owned hotel's scheduled
              // sync never dead-letters before its first offer.
              return { ok: true };
            }
          } catch (error) {
            return roomTurn.lastSent ? roomsContinued(roomTurn.lastSent) : roomsUnavailable(error);
          }
        } else if (config.dispatchClosedUpload) {
          return failure(
            "invalid_state",
            new Error("Initial Channex preparation does not complete full sync."),
          );
        }
      }
      if (job.input.publishedOffer)
        return failure("invalid_state", new Error("Published offer delivery is incomplete."));
      let plan: ChannexManagementActionPlan;
      try {
        plan = await (preparedPlan ? preparedPlan() : config.plans.plan(job));
      } catch (error) {
        return failure(
          error instanceof ChannexAriMappingMissingError ? "mapping_missing" : "invalid_state",
          error,
        );
      }
      if (plan.inventoryRules) {
        try {
          const currentChannels = await reconcileChannexInventoryRules(
            plan.inventoryRules,
            async (path, method, body) => {
              await input?.onProgress?.();
              const response = await fetcher(new URL(path, `${apiBaseUrl}/`), {
                method,
                headers: { "content-type": "application/json", "user-api-key": apiKey },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(30_000),
              });
              if (!response.ok && !(method === "DELETE" && response.status === 404))
                throw await responseFailure(
                  response,
                  response.headers.get("x-request-id") ?? undefined,
                );
              return response.status === 204 || response.status === 404 ? {} : response.json();
            },
          );
          return {
            ok: true,
            externalPropertyId: plan.externalPropertyId,
            channels: currentChannels
              .map(channelFromProvider)
              .filter((channel): channel is ChannexConnectedChannel => channel !== null),
          };
        } catch (error) {
          if (error && typeof error === "object" && "ok" in error && error.ok === false)
            return error as ChannexManagementProviderFailure;
          return failure(isTimeout(error) ? "timeout" : "provider_unavailable", error);
        }
      }
      if (plan.recoveryChannelId) {
        await input?.onProgress?.();
        const response = await fetcher(
          new URL(`/api/v1/channels/${encodeURIComponent(plan.recoveryChannelId)}`, apiBaseUrl),
          { headers: { "user-api-key": apiKey }, signal: AbortSignal.timeout(30_000) },
        );
        if (!response.ok) return responseFailure(response);
        const body = (await response.json()) as { data?: Record<string, unknown> };
        const channel = (body.data?.attributes ?? body.data) as Record<string, unknown> | undefined;
        if (
          !channel ||
          channel.is_active !== true ||
          !Array.isArray(channel.properties) ||
          !channel.properties.includes(plan.externalPropertyId)
        )
          return failure(
            "invalid_state",
            new Error("Reconnect this channel in channel settings before retrying."),
          );
      }
      let lastRequestId: string | undefined;
      let revisions: unknown[] = [];
      let createdProperty: ChannexManagementProviderSuccess["createdProperty"];
      let externalPropertyId = plan.externalPropertyId;
      let connectionStatus: ChannexManagementProviderSuccess["connectionStatus"];
      let messagingAppInstalled: boolean | undefined;
      const roomTypeMappings = new Map(
        (plan.roomTypeMappings ?? []).map((mapping) => [mapping.roomTypeId, mapping]),
      );
      const externalRoomTypeIds = new Map(
        [...roomTypeMappings].map(([id, mapping]) => [id, mapping.externalRoomTypeId]),
      );
      const ratePlanMappings = new Map(
        (plan.ratePlanMappings ?? []).map((mapping) => [rateKey(mapping), mapping]),
      );
      let channels: ChannexConnectedChannel[] | undefined;
      for (const request of plan.requests) {
        if (
          shouldSkip(
            request,
            externalPropertyId,
            externalRoomTypeIds,
            ratePlanMappings,
            messagingAppInstalled,
          )
        ) {
          continue;
        }
        try {
          await input?.onProgress?.();
          const response = await fetcher(requestUrl(apiBaseUrl, request), {
            method: request.method,
            ...(request.method === "POST" && request.path === "/api/v1/properties"
              ? { redirect: "manual" as const }
              : {}),
            headers: {
              "content-type": "application/json",
              "user-api-key": apiKey,
            },
            body:
              request.body === undefined && !request.resolveBody
                ? undefined
                : JSON.stringify(request.resolveBody?.(externalRoomTypeIds) ?? request.body),
            signal: AbortSignal.timeout(30_000),
          });
          lastRequestId = response.headers.get("x-request-id") ?? lastRequestId;
          if (
            !response.ok &&
            !(response.status === 404 && request.capture?.kind === "property_deleted")
          ) {
            return await responseFailure(response, lastRequestId);
          }
          if (
            plan.verifyRecovery &&
            response.status === 204 &&
            ["/api/v1/availability", "/api/v1/restrictions"].includes(request.path)
          )
            return failure(
              "provider_unavailable",
              new Error("Channex returned no verification evidence."),
            );
          if (response.status !== 204) {
            const responseBody = response.status === 404 ? undefined : await response.json();
            if (
              !plan.verifyRecovery &&
              request.path === "/api/v1/restrictions" &&
              hasAriWarnings(responseBody)
            ) {
              return {
                ok: false,
                code: "provider_rejected",
                message: "Channex rejected one or more ARI values",
                providerRequestId: lastRequestId,
              };
            }
            if (
              plan.verifyRecovery &&
              ["/api/v1/availability", "/api/v1/restrictions"].includes(request.path)
            ) {
              const body = responseBody as { meta?: { warnings?: unknown[] } };
              if (!body?.meta || !Array.isArray(body.meta.warnings) || hasAriWarnings(responseBody))
                return failure(
                  "invalid_payload",
                  new Error(
                    "Channex rejected part of the update. Review rate and availability settings.",
                  ),
                );
              const verified = await verifyAriReadback(
                fetcher,
                apiBaseUrl,
                apiKey,
                request,
                input?.onProgress,
              );
              if (!verified)
                return failure(
                  "provider_unavailable",
                  new Error("Channex has not confirmed the submitted values yet."),
                );
            }
            if (request.path === "/api/v1/booking_revisions/feed") {
              revisions = dataList(responseBody);
            }
            if (request.capture?.kind === "channels") {
              channels = dataList(responseBody)
                .map(channelFromProvider)
                .filter((channel): channel is ChannexConnectedChannel => channel !== null);
            }
            const externalId = capturesSingleId(request.capture) ? dataId(responseBody) : undefined;
            if (request.capture?.kind === "property") {
              externalPropertyId = externalId;
              connectionStatus = "connected";
              const environment =
                new URL(apiBaseUrl).href === "https://staging.channex.io/"
                  ? "staging"
                  : new URL(apiBaseUrl).href === "https://app.channex.io/"
                    ? "production"
                    : null;
              if (
                job.input.operationType === "enable" &&
                request.method === "POST" &&
                request.path === "/api/v1/properties" &&
                response.status === 201 &&
                environment &&
                externalId &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                  externalId,
                )
              ) {
                createdProperty = { environment, externalPropertyId: externalId.toLowerCase() };
              }
            }
            if (request.capture?.kind === "property_list") {
              externalPropertyId = findByTitle(responseBody, request.capture.title)?.id;
              if (externalPropertyId) connectionStatus = "connected";
            }
            if (request.capture?.kind === "property_deleted") {
              externalPropertyId = undefined;
              connectionStatus = "disconnected";
            }
            if (request.capture?.kind === "room_type_list") {
              for (const room of request.capture.rooms) {
                const found = findByTitle(responseBody, room.roomTypeName);
                if (found)
                  addRoomMapping(roomTypeMappings, externalRoomTypeIds, job, room, found.id);
              }
            }
            if (request.capture?.kind === "room_type") {
              addRoomMapping(
                roomTypeMappings,
                externalRoomTypeIds,
                job,
                request.capture,
                externalId!,
              );
            }
            if (request.capture?.kind === "rate_plan_list") {
              for (const rate of request.capture.rates) {
                const externalRoomTypeId =
                  rate.externalRoomTypeId ?? externalRoomTypeIds.get(rate.roomTypeId);
                const found = findRate(responseBody, rate.providerTitle, externalRoomTypeId);
                if (found && externalRoomTypeId) {
                  addRateMapping(ratePlanMappings, job, rate, externalRoomTypeId, found.id);
                }
              }
            }
            if (request.capture?.kind === "rate_plan") {
              const externalRoomTypeId =
                request.capture.externalRoomTypeId ??
                externalRoomTypeIds.get(request.capture.roomTypeId);
              if (!externalRoomTypeId) {
                return failure("invalid_state", new Error("Missing room mapping"));
              }
              addRateMapping(
                ratePlanMappings,
                job,
                request.capture,
                externalRoomTypeId,
                externalId!,
              );
            }
            if (request.capture?.kind === "messaging_list") {
              messagingAppInstalled = dataList(responseBody).some(isMessagingApplication);
            }
            if (request.capture?.kind === "messaging_installed") messagingAppInstalled = true;
          }
          if (request.capture?.kind === "property_deleted") {
            externalPropertyId = undefined;
            connectionStatus = "disconnected";
          }
          if (request.capture?.kind === "messaging_installed") messagingAppInstalled = true;
          await plan.checkpoint?.(
            progress({
              lastRequestId,
              createdProperty,
              externalPropertyId,
              connectionStatus,
              messagingAppInstalled,
              roomTypeMappings,
              ratePlanMappings,
              channels,
            }),
          );
        } catch (error) {
          return failure(isTimeout(error) ? "timeout" : "provider_unavailable", error);
        }
      }
      try {
        const meals = (plan.meals ?? []).map((meal) => {
          const mapping = ratePlanMappings.get(rateKey(meal));
          const externalRatePlanId = meal.externalRatePlanId ?? mapping?.externalRatePlanId;
          const externalRoomTypeId = meal.externalRoomTypeId ?? mapping?.externalRoomTypeId;
          if (!externalRatePlanId || !externalRoomTypeId)
            throw new ChannexMealSyncError("Missing Channex meal rate mapping");
          return { externalRatePlanId, externalRoomTypeId, mealType: meal.mealType };
        });
        await reconcileChannexMeals(externalPropertyId!, meals, async (method, path, body) => {
          await input?.onProgress?.();
          const response = await fetcher(new URL(path, `${apiBaseUrl}/`), {
            method,
            headers: { "content-type": "application/json", "user-api-key": apiKey },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(30_000),
          });
          lastRequestId = response.headers.get("x-request-id") ?? lastRequestId;
          if (!response.ok) throw response;
          return response.status === 204 ? undefined : response.json();
        });
      } catch (error) {
        if (error instanceof Response) return responseFailure(error, lastRequestId);
        return failure(
          error instanceof ChannexMealSyncError
            ? "invalid_state"
            : isTimeout(error)
              ? "timeout"
              : "provider_unavailable",
          error,
        );
      }
      if (plan.bookingRevisionHandoff) {
        try {
          await plan.bookingRevisionHandoff(revisions);
        } catch (error) {
          return failure("provider_unavailable", error);
        }
      }
      return {
        ...progress({
          lastRequestId,
          createdProperty,
          externalPropertyId,
          connectionStatus,
          messagingAppInstalled,
          roomTypeMappings,
          ratePlanMappings,
          channels,
        }),
        ...(plan.verifyRecovery
          ? { alertRecoveryVerified: plan.recoveryScopeCovered !== false }
          : {}),
      };
    },
  };
  return {
    execute: (job, input) =>
      config.plans.withPropertyLock
        ? config.plans.withPropertyLock(job, (plan) => provider.execute(job, input, plan))
        : provider.execute(job, input),
  };
}

async function responseFailure(
  response: Response,
  providerRequestId?: string,
): Promise<ChannexManagementProviderFailure> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      code: "provider_rejected",
      message: `Channex request rejected an HTTP ${response.status} redirect`,
      statusCode: response.status,
      providerRequestId,
    };
  }
  const message = await safeResponseMessage(response);
  const code =
    response.status === 429
      ? "rate_limited"
      : response.status >= 500
        ? "provider_unavailable"
        : response.status === 400 || response.status === 422
          ? "invalid_payload"
          : "provider_rejected";
  return { ok: false, code, message, statusCode: response.status, providerRequestId };
}

async function safeResponseMessage(response: Response): Promise<string> {
  const body = await response.text();
  if (!body) return `Channex request failed with HTTP ${response.status}`;
  try {
    const parsed = JSON.parse(body) as { errors?: unknown };
    return JSON.stringify(parsed.errors ?? parsed).slice(0, 500);
  } catch {
    return body.slice(0, 500);
  }
}

/** A PostgreSQL error's SQLSTATE (node-postgres sets `code`), or null for any other error. The
 * digit tells it from a socket error's five-letter code (EPIPE). */
function postgresSqlState(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? code : null;
}

function failure(
  code: ChannexManagementProviderFailure["code"],
  error: unknown,
): ChannexManagementProviderFailure {
  return {
    ok: false,
    code,
    message: (error instanceof Error ? error.message : "Channex request failed").slice(0, 500),
  };
}

function requestUrl(base: string, request: ChannexRequest): string {
  const url = new URL(request.path, `${base}/`);
  for (const [key, value] of Object.entries(request.query ?? {})) url.searchParams.set(key, value);
  return url.toString();
}

function dataList(value: unknown): unknown[] {
  return value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data)
    ? ((value as { data: unknown[] }).data ?? [])
    : [];
}

function dataId(value: unknown): string {
  const data = value && typeof value === "object" ? (value as { data?: unknown }).data : undefined;
  const id = data && typeof data === "object" ? (data as { id?: unknown }).id : undefined;
  if (typeof id !== "string" || !id) throw new Error("Channex response omitted data.id");
  return id;
}

function capturesSingleId(capture: ChannexRequest["capture"]): boolean {
  return (
    capture?.kind === "property" || capture?.kind === "room_type" || capture?.kind === "rate_plan"
  );
}

function findByTitle(
  value: unknown,
  title: string,
): { id: string; attributes: Record<string, unknown> } | null {
  return (
    dataList(value)
      .map(dataItem)
      .find((item) => item?.attributes.title === title) ?? null
  );
}

function findRate(value: unknown, title: string, roomTypeId?: string) {
  return dataList(value)
    .map(dataItem)
    .find(
      (item) =>
        item?.attributes.title === title &&
        (!roomTypeId ||
          item.attributes.room_type_id === roomTypeId ||
          item.relationships?.room_type === roomTypeId),
    );
}

function dataItem(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string") return null;
  const attributes =
    item.attributes && typeof item.attributes === "object"
      ? (item.attributes as Record<string, unknown>)
      : item;
  const relationships: Record<string, string> = {};
  if (item.relationships && typeof item.relationships === "object") {
    for (const [key, relationship] of Object.entries(
      item.relationships as Record<string, unknown>,
    )) {
      const data =
        relationship && typeof relationship === "object"
          ? (relationship as { data?: unknown }).data
          : null;
      if (data && typeof data === "object" && typeof (data as { id?: unknown }).id === "string") {
        relationships[key] = (data as { id: string }).id;
      }
    }
  }
  return { id: item.id, attributes, relationships };
}

function addRoomMapping(
  mappings: Map<string, ChannexRoomTypeMapping>,
  externalIds: Map<string, string>,
  job: ChannexManagementJob,
  room: { roomTypeId: string; roomTypeName: string },
  externalRoomTypeId: string,
) {
  externalIds.set(room.roomTypeId, externalRoomTypeId);
  mappings.set(room.roomTypeId, {
    mappingId: job.jobId,
    ...room,
    externalRoomTypeId,
    status: "active",
  });
}

function addRateMapping(
  mappings: Map<string, ChannexRatePlanMapping>,
  job: ChannexManagementJob,
  rate: {
    roomTypeId: string;
    ratePlanId: string;
    ratePlanName: string;
    channel: string;
    sellMode: "per_room" | "per_person";
    markupPercent: number;
  },
  externalRoomTypeId: string,
  externalRatePlanId: string,
) {
  mappings.set(rateKey(rate), {
    mappingId: job.jobId,
    roomTypeId: rate.roomTypeId,
    ratePlanId: rate.ratePlanId,
    ratePlanName: rate.ratePlanName,
    channel: rate.channel,
    sellMode: rate.sellMode,
    markupPercent: rate.markupPercent,
    externalRoomTypeId,
    externalRatePlanId,
    status: "active",
  });
}

function rateKey(value: { ratePlanId: string; channel: string }) {
  return `${value.ratePlanId}:${value.channel}`;
}

function shouldSkip(
  request: ChannexRequest,
  externalPropertyId: string | undefined,
  roomTypes: ReadonlyMap<string, string>,
  rates: ReadonlyMap<string, ChannexRatePlanMapping>,
  messagingAppInstalled: boolean | undefined,
) {
  const skip = request.skipIf;
  if (!skip) return false;
  if (skip.kind === "property") return Boolean(externalPropertyId);
  if (skip.kind === "room_type") return roomTypes.has(skip.roomTypeId);
  if (skip.kind === "rate_plan") return rates.has(rateKey(skip));
  return messagingAppInstalled === true;
}

function isMessagingApplication(value: unknown) {
  const item = dataItem(value);
  return item?.attributes.application_code === "channex_messages";
}

function progress(input: {
  lastRequestId?: string;
  createdProperty?: ChannexManagementProviderSuccess["createdProperty"];
  externalPropertyId?: string;
  connectionStatus?: ChannexManagementProviderSuccess["connectionStatus"];
  messagingAppInstalled?: boolean;
  roomTypeMappings: ReadonlyMap<string, ChannexRoomTypeMapping>;
  ratePlanMappings: ReadonlyMap<string, ChannexRatePlanMapping>;
  channels?: ChannexConnectedChannel[];
}): ChannexManagementProviderSuccess {
  return {
    ok: true,
    providerRequestId: input.lastRequestId,
    ...(input.createdProperty ? { createdProperty: input.createdProperty } : {}),
    externalPropertyId: input.externalPropertyId,
    connectionStatus: input.connectionStatus,
    messagingAppInstalled: input.messagingAppInstalled,
    roomTypeMappings: [...input.roomTypeMappings.values()],
    ratePlanMappings: [...input.ratePlanMappings.values()],
    channels: input.channels,
  };
}

function channelFromProvider(value: unknown): ChannexConnectedChannel | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const attributes =
    item.attributes && typeof item.attributes === "object"
      ? (item.attributes as Record<string, unknown>)
      : item;
  const application =
    typeof attributes.channel === "string" ? attributes.channel : attributes.application;
  if (typeof application !== "string") return null;
  const key = canonicalChannel(application);
  const settings =
    attributes.settings &&
    typeof attributes.settings === "object" &&
    !Array.isArray(attributes.settings)
      ? (attributes.settings as Record<string, unknown>)
      : {};
  const mode = settings.booking_amount_settings;
  const channelId = item.id ?? attributes.id;
  return {
    key,
    ...(typeof item.id === "string" ? { externalChannelId: item.id } : {}),
    application,
    title: typeof attributes.title === "string" ? attributes.title : null,
    isActive: attributes.is_active === true,
    ...(key === "airbnb"
      ? {
          airbnbAmountSettings: {
            channelId:
              typeof channelId === "string" &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(channelId)
                ? channelId
                : null,
            bookingAmountMode:
              mode === "Payout Amount" || mode === "Total Paid Amount" ? mode : null,
            deductCoHostPayout:
              typeof settings.cohost_payout_calculations === "boolean"
                ? settings.cohost_payout_calculations
                : null,
          },
        }
      : {}),
  };
}

function canonicalChannel(application: string) {
  const key = application.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  if (key.includes("booking")) return "booking_com";
  if (key.includes("airbnb") || key.includes("abnb")) return "airbnb";
  return key || "other";
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name);
}

/** Loggable cause of a failed reconciliation: our own fixed reason text, or a database SQLSTATE,
 * table and routine. Anything else (provider or value-bearing text) is reported as unclassified. */
function reconciliationFailureCause(error: unknown) {
  const cause = (error ?? {}) as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    table?: unknown;
    routine?: unknown;
  };
  const text = (value: unknown, pattern: RegExp) =>
    typeof value === "string" && pattern.test(value) ? value : undefined;
  return {
    reason: text(cause.message, /^[A-Za-z0-9_ .,()-]{1,120}$/) ?? "unclassified",
    errorName: text(cause.name, /^[A-Za-z]{1,40}$/),
    code: text(cause.code, /^[0-9A-Z]{5}$/),
    table: text(cause.table, /^[a-z0-9_]{1,63}$/),
    routine: text(cause.routine, /^[A-Za-z0-9_]{1,63}$/),
  };
}

function required(value: string, label: string): string {
  if (!value.trim()) throw new Error(`${label} must not be empty`);
  return value;
}

function requiredUrl(value: string): string {
  const url = new URL(required(value, "Channex apiBaseUrl"));
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    throw new Error("Channex apiBaseUrl must use HTTPS");
  }
  return url.toString().replace(/\/$/, "");
}

const channexUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** VAY-2622: the earliest retry after Channex had not finished one of our tasks yet. */
export const CHANNEX_TASK_PENDING_RETRY_MS = 60_000;
/** VAY-2622: how long a task Channex has not finished counts as in progress (no try spent). */
export const CHANNEX_TASK_PENDING_LIMIT_MS = 15 * 60_000;

/**
 * VAY-2622: a Channex task still running is a send in progress. Retry in a minute; while the task
 * is younger than the limit the try is given back, so slow Channex tasks can't use up the job.
 * A task Channex never finishes counts as a normal failure once it is older (or of unknown age).
 */
export function channexTaskPendingRetry(
  error: unknown,
  now = Date.now(),
): Pick<ChannexManagementProviderFailure, "retryAfterMs" | "inProgress"> {
  if (!(error instanceof ChannexAriTaskPendingError)) return {};
  // Channex writes UTC without a zone and with microseconds ("2026-11-30T23:08:49.217085").
  const received = error.receivedAt
    ? Date.parse(`${error.receivedAt.replace(/(\.\d{3})\d+$/, "$1")}Z`)
    : Number.NaN;
  return Number.isFinite(received) && now - received < CHANNEX_TASK_PENDING_LIMIT_MS
    ? { retryAfterMs: CHANNEX_TASK_PENDING_RETRY_MS, inProgress: true }
    : { retryAfterMs: CHANNEX_TASK_PENDING_RETRY_MS };
}

/**
 * VAY-2626: a failed Channex read waits a minute, or longer when Channex's Retry-After asks (at
 * most 15 minutes), instead of the worker's 1-8 s backoff; a shorter Retry-After never brings the
 * fast retries back. It still spends a try, so an outage longer than the job's tries (about five
 * minutes) ends the job; the next change queues a new one.
 */
export const CHANNEX_READ_RETRY_MS = 60_000;
const CHANNEX_READ_RETRY_MAX_MS = 15 * 60_000;

/** VAY-2565: after a 429 on a batch, a hotel waits as a failed read does: at least a minute (the
 * limit counts per minute), longer when Retry-After asks, at most 15 minutes. */
export function channexRateLimitWaitMs(retryAfter: string | null) {
  return Math.min(
    CHANNEX_READ_RETRY_MAX_MS,
    Math.max(CHANNEX_READ_RETRY_MS, channexRetryAfterMs(retryAfter) ?? 0),
  );
}

export function channexReadRetry(
  error: unknown,
): Pick<ChannexManagementProviderFailure, "retryAfterMs" | "statusCode"> {
  if (!(error instanceof ChannexReadUnavailableError)) return {};
  return {
    retryAfterMs: Math.min(
      CHANNEX_READ_RETRY_MAX_MS,
      Math.max(CHANNEX_READ_RETRY_MS, error.retryAfterMs ?? 0),
    ),
    ...(error.statusCode === null ? {} : { statusCode: error.statusCode }),
  };
}

/** A failed read as a fixed code for the job's message: the kind, and the HTTP status if any. */
function channexReadReason(error: ChannexReadUnavailableError) {
  return error.statusCode === null
    ? `channex_read_${error.failure}`
    : `channex_read_${error.failure}; HTTP ${error.statusCode}`;
}

/** VAY-2626: a failed read the sync rides out leaves one line in the log, with its status. */
function logChannexReadRetry(
  job: ChannexManagementJob,
  error: ChannexReadUnavailableError,
  retryAfterMs: number | undefined,
) {
  console.warn("Channex read failed; the sync tries again later.", {
    jobId: job.jobId,
    attemptNumber: job.attemptNumber,
    propertyId: job.propertyId,
    reason: channexReadReason(error),
    retryAfterMs,
  });
}

/** VAY-2622: why an availability turn stopped, for the job's error message (which the PMS reads):
 * fixed reason codes and SQLSTATEs only, never free database text. */
function availabilityErrorReason(error: unknown): string {
  if (error instanceof ChannexAriTaskPendingError) return "channex_task_not_finished";
  if (error instanceof ChannexReadUnavailableError) return channexReadReason(error);
  const cause = reconciliationFailureCause(error);
  const observed = (error as { observedCount?: unknown } | null)?.observedCount;
  return [
    cause.reason,
    cause.code ? `SQLSTATE ${cause.code}` : null,
    typeof observed === "number" || observed === null ? `Channex shows ${String(observed)}` : null,
  ]
    .filter(Boolean)
    .join("; ");
}

/** VAY-2108 D3: delivery outcomes the next turn may clear on its own (contention, a moved lease
 * or publication, a readback that is not final yet); everything else is a state the operator
 * must look at. */
function transientDeliveryReason(reason: string): boolean {
  return [
    "delivery_reconciliation_batch_pending",
    "delivery_task_observation_unavailable",
    "delivery_task_pending",
    "delivery_contention",
    "delivery_stale",
    "delivery_in_flight",
    "lease_unavailable",
    "sources_stale",
    "owner_unavailable",
    "target_unavailable",
    "publication_missing",
  ].includes(reason);
}

/** VAY-2565: the longest availability read, the sync's window (PMS_INVENTORY_HORIZON_MAX_DAYS). */
const AVAILABILITY_READ_MAX_NIGHTS = 366;

function allowedChannexReconciliationRead(url: URL, apiBaseUrl: string): boolean {
  if (url.origin !== new URL(apiBaseUrl).origin || url.hash || url.username || url.password)
    return false;
  if (/^\/api\/v1\/tasks\/[0-9a-f-]{36}$/i.test(url.pathname))
    return url.search === "" && channexUuid.test(url.pathname.slice("/api/v1/tasks/".length));
  if (/^\/api\/v1\/properties\/[0-9a-f-]{36}$/i.test(url.pathname))
    return url.search === "" && channexUuid.test(url.pathname.slice("/api/v1/properties/".length));
  if (/^\/api\/v1\/room_types\/[0-9a-f-]{36}$/i.test(url.pathname))
    return url.search === "" && channexUuid.test(url.pathname.slice("/api/v1/room_types/".length));
  if (/^\/api\/v1\/rate_plans\/[0-9a-f-]{36}$/i.test(url.pathname))
    return url.search === "" && channexUuid.test(url.pathname.slice("/api/v1/rate_plans/".length));
  const params = url.searchParams,
    keys = [...params.keys()].sort(),
    exactKeys = (expected: readonly string[]) =>
      keys.length === expected.length &&
      keys.every((key, index) => key === [...expected].sort()[index]) &&
      expected.every((key) => params.getAll(key).length === 1),
    uuid = (key: string) => channexUuid.test(params.get(key) ?? ""),
    date = (key: string) => validChannexDate(params.get(key));
  if (url.pathname === "/api/v1/rate_plans/options")
    return exactKeys(["filter[property_id]"]) && uuid("filter[property_id]");
  const range = (maxNights: number) => {
    const from = params.get("filter[date][gte]") ?? "",
      through = params.get("filter[date][lte]") ?? "";
    return (
      date("filter[date][gte]") &&
      date("filter[date][lte]") &&
      from <= through &&
      Date.parse(`${through}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) <=
        (maxNights - 1) * 86_400_000
    );
  };
  if (url.pathname === "/api/v1/availability")
    // One night, or (VAY-2565) one read over a batch's nights, within the sync's 366-night window.
    return (
      exactKeys(["filter[property_id]", "filter[date][gte]", "filter[date][lte]"]) &&
      uuid("filter[property_id]") &&
      range(AVAILABILITY_READ_MAX_NIGHTS)
    );
  if (url.pathname !== "/api/v1/restrictions") return false;
  const restrictions = params.get("filter[restrictions]");
  // VAY-2679: one rate option over a batch's nights.
  if (params.has("filter[date][gte]"))
    return (
      exactKeys([
        "filter[property_id]",
        "filter[rate_plan_id]",
        "filter[date][gte]",
        "filter[date][lte]",
        "filter[restrictions]",
      ]) &&
      uuid("filter[property_id]") &&
      uuid("filter[rate_plan_id]") &&
      (restrictions === CHANNEX_INITIAL_ARI_PRICE_FIELDS ||
        restrictions === CHANNEX_INITIAL_ARI_RULE_FIELDS) &&
      range(CHANNEX_INITIAL_ARI_READ_NIGHTS)
    );
  if (restrictions === "rate,stop_sell")
    return (
      exactKeys([
        "filter[property_id]",
        "filter[rate_plan_id]",
        "filter[date]",
        "filter[restrictions]",
      ]) &&
      uuid("filter[property_id]") &&
      uuid("filter[rate_plan_id]") &&
      date("filter[date]")
    );
  return (
    restrictions ===
      "min_stay_arrival,min_stay_through,max_stay,closed_to_arrival,closed_to_departure,stop_sell" &&
    exactKeys(["filter[property_id]", "filter[date]", "filter[restrictions]"]) &&
    uuid("filter[property_id]") &&
    date("filter[date]")
  );
}

function validChannexDate(value: string | null): value is string {
  return Boolean(
    value &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
  );
}

export const channexRequests = {
  findProperty: (title: string): ChannexRequest => ({
    method: "GET",
    path: "/api/v1/properties",
    query: {
      "filter[title]": title,
      "pagination[page]": "1",
      "pagination[limit]": "100",
    },
    capture: { kind: "property_list", title },
  }),
  createProperty: (property: Record<string, unknown>): ChannexRequest => ({
    method: "POST",
    path: "/api/v1/properties",
    body: { property },
    skipIf: { kind: "property" },
    capture: { kind: "property" },
  }),
  updateProperty: (
    externalPropertyId: string,
    property: Record<string, unknown>,
  ): ChannexRequest => ({
    method: "PUT",
    path: `/api/v1/properties/${encodeURIComponent(externalPropertyId)}`,
    body: { property },
  }),
  deleteProperty: (externalPropertyId: string): ChannexRequest => ({
    method: "DELETE",
    path: `/api/v1/properties/${encodeURIComponent(externalPropertyId)}`,
    capture: { kind: "property_deleted" },
  }),
  listRoomTypes: (
    externalPropertyId: string,
    rooms: Array<{ roomTypeId: string; roomTypeName: string }>,
  ): ChannexRequest => ({
    method: "GET",
    path: "/api/v1/room_types",
    query: {
      "filter[property_id]": externalPropertyId,
      ...(rooms[0] ? { "filter[title]": rooms[0].roomTypeName } : {}),
      "pagination[page]": "1",
      "pagination[limit]": "100",
    },
    capture: { kind: "room_type_list", rooms },
  }),
  createRoomType: (input: {
    roomTypeId: string;
    roomTypeName: string;
    roomType: Record<string, unknown>;
  }): ChannexRequest => ({
    method: "POST",
    path: "/api/v1/room_types",
    body: { room_type: input.roomType },
    skipIf: { kind: "room_type", roomTypeId: input.roomTypeId },
    capture: { kind: "room_type", roomTypeId: input.roomTypeId, roomTypeName: input.roomTypeName },
  }),
  createRatePlan: (input: {
    roomTypeId: string;
    ratePlanId: string;
    ratePlanName: string;
    channel: string;
    sellMode: "per_room" | "per_person";
    markupPercent: number;
    externalRoomTypeId?: string;
    ratePlan: Record<string, unknown>;
  }): ChannexRequest => ({
    method: "POST",
    path: "/api/v1/rate_plans",
    resolveBody: (externalRoomTypeIds) => ({
      rate_plan: {
        ...input.ratePlan,
        room_type_id: required(
          input.externalRoomTypeId ?? externalRoomTypeIds.get(input.roomTypeId) ?? "",
          `External room type ${input.roomTypeId}`,
        ),
      },
    }),
    skipIf: { kind: "rate_plan", ratePlanId: input.ratePlanId, channel: input.channel },
    capture: {
      kind: "rate_plan",
      roomTypeId: input.roomTypeId,
      ratePlanId: input.ratePlanId,
      ratePlanName: input.ratePlanName,
      channel: input.channel,
      sellMode: input.sellMode,
      markupPercent: input.markupPercent,
      externalRoomTypeId: input.externalRoomTypeId,
    },
  }),
  listRatePlans: (
    externalPropertyId: string,
    rates: Array<{
      roomTypeId: string;
      ratePlanId: string;
      ratePlanName: string;
      providerTitle: string;
      channel: string;
      sellMode: "per_room" | "per_person";
      markupPercent: number;
      externalRoomTypeId?: string;
    }>,
  ): ChannexRequest => ({
    method: "GET",
    path: "/api/v1/rate_plans",
    query: {
      "filter[property_id]": externalPropertyId,
      ...(rates[0] ? { "filter[title]": rates[0].providerTitle } : {}),
      "pagination[page]": "1",
      "pagination[limit]": "100",
    },
    capture: { kind: "rate_plan_list", rates },
  }),
  availability: (values: unknown[]): ChannexRequest => ({
    method: "POST",
    path: "/api/v1/availability",
    body: { values },
  }),
  restrictions: (values: unknown[]): ChannexRequest => ({
    method: "POST",
    path: "/api/v1/restrictions",
    body: { values },
  }),
  bookingRevisionFeed: (externalPropertyId: string): ChannexRequest => ({
    method: "GET",
    path: "/api/v1/booking_revisions/feed",
    query: { "filter[property_id]": externalPropertyId, "order[inserted_at]": "asc" },
  }),
  listInstalledApplications: (externalPropertyId: string): ChannexRequest => ({
    method: "GET",
    path: "/api/v1/applications/installed",
    query: { "filter[property_id]": externalPropertyId },
    capture: { kind: "messaging_list" },
  }),
  installMessaging: (externalPropertyId: string): ChannexRequest => ({
    method: "POST",
    path: "/api/v1/applications/install",
    body: {
      application_installation: {
        property_id: externalPropertyId,
        application_code: "channex_messages",
      },
    },
    skipIf: { kind: "messaging" },
    capture: { kind: "messaging_installed" },
  }),
  listChannels: (externalPropertyId: string): ChannexRequest => ({
    method: "GET",
    path: "/api/v1/channels",
    query: { "filter[property_id]": externalPropertyId, "pagination[limit]": "100" },
    capture: { kind: "channels" },
  }),
};

function hasAriWarnings(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, item]) =>
      ((key === "warning" || key === "warnings" || key === "errors") &&
        item != null &&
        (typeof item !== "object" || Object.keys(item).length > 0)) ||
      hasAriWarnings(item),
  );
}

async function verifyAriReadback(
  fetcher: typeof fetch,
  base: string,
  apiKey: string,
  request: ChannexRequest,
  progress?: () => Promise<void>,
) {
  const values = (request.body as { values?: Record<string, unknown>[] } | undefined)?.values;
  if (!values?.length) return false;
  const dates = values.flatMap((value) => [String(value.date_from), String(value.date_to)]).sort();
  const url = new URL(request.path, base);
  url.searchParams.set("filter[property_id]", String(values[0]!.property_id));
  url.searchParams.set("filter[date][gte]", dates[0]!);
  url.searchParams.set("filter[date][lte]", dates.at(-1)!);
  const availability = request.path.endsWith("availability");
  const fields = availability
    ? ["availability"]
    : [
        ...new Set(
          values.flatMap((value) =>
            Object.keys(value).filter(
              (key) => !["property_id", "rate_plan_id", "date_from", "date_to"].includes(key),
            ),
          ),
        ),
      ];
  if (!fields.length) return false;
  if (!availability) url.searchParams.set("filter[restrictions]", fields.join(","));
  await progress?.();
  const response = await fetcher(url, {
    headers: { "user-api-key": apiKey },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return false;
  const body = (await response.json()) as { data?: Record<string, Record<string, unknown>> };
  return values.every((value) => {
    if (value.date_from !== value.date_to) return false;
    const actual =
      body.data?.[String(value[availability ? "room_type_id" : "rate_plan_id"])]?.[
        String(value.date_from)
      ];
    return fields
      .filter((field) => field in value)
      .every((field) => {
        const read = availability
          ? actual
          : (actual as Record<string, unknown> | undefined)?.[field];
        const expected = value[field];
        return typeof expected === "boolean"
          ? read === expected
          : read !== null &&
              read !== undefined &&
              typeof read !== "boolean" &&
              Number.isFinite(Number(read)) &&
              Number(read) === Number(expected);
      });
  });
}
