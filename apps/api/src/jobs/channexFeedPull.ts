import pg from "pg";
import { createPgProviderWebhookStore } from "../platform/providerWebhooks.js";
import { promotePulledChannexBookingRevision } from "../routes/providerWebhooks.js";
import {
  AVAILABILITY_DRIFT_BUCKET_MS,
  AVAILABILITY_DRIFT_CHECK_JOB,
  checkChannexAvailabilityDrift,
  type AvailabilityDriftResult,
} from "./channexAvailabilityDrift.js";
import { readChannexFeed } from "./channexRevisionFeed.js";
import { channexOwnedIds, type ChannexOwnedIds } from "../channexOwnedHotels.js";

// VAY-2108: the scheduled Channex booking-feed pull for hotels the target owns under the claimed
// scope (engineering/channex-per-hotel-ownership.md). Legacy acknowledges what it pulls, so a hotel
// is owned, and pulled, only after its handover, which requires legacy's disable for it. Pulled
// revisions become ordinary revision_feed ingest jobs; that worker persists and acknowledges them.
// The same loop runs the one-off resync the attach executor queues: the hotel's upcoming bookings,
// which legacy already acknowledged, read from the bookings collection instead of the feed.
// VAY-2623: with claimed ARI on, a hotel's availability drift check (every 15 minutes) runs right
// after its pull succeeds, so a booking Channex already holds is on its way in before the compare.
const QUEUE = "pms.channex.webhooks";
const TYPE = "channex.pull-booking-feed";
const RESYNC_TYPE = "channex.resync-bookings";
const BUCKET_MS = 5 * 60_000;
const PAGE_SIZE = 100;
/** A resync reads at most this many upcoming bookings; a larger hotel needs its own plan. */
const RESYNC_MAX_BOOKINGS = 2_000;
const RESYNC_RETRY_MS = 5 * 60_000;
/** A resync pauses after this long so the 5-minute pulls of the other hotels keep running. */
const RESYNC_BUDGET_MS = 8 * 60_000;
const PRODUCTION_HOST = "app.channex.io";
/** A drift check waiting this long for a booking or sync job is logged (it may never end). */
const DRIFT_WAIT_LOGGED_MS = 60 * 60_000;

type Options = {
  apiBaseUrl: string;
  apiKey: string;
  /** VAY-2654: a fixed list or the live owned set, read each tick. */
  ownedPropertyIds: ChannexOwnedIds;
  excludedIds: readonly string[];
  workerId: string;
  fetch?: typeof fetch;
  now?: () => Date;
  limit?: number;
  signal?: AbortSignal;
  /** Delay between the resync's revision reads (Channex rate limits); tests pass 0. */
  resyncPaceMs?: number;
  /** How long one resync run may take before it pauses and keeps its progress; tests shorten it. */
  resyncBudgetMs?: number;
  /** VAY-2623: run the availability drift check (only while the target sends the hotels' ARI). */
  availabilityDrift?: boolean;
};
type PullJob = {
  id: string;
  type: string;
  propertyId: string;
  providerPropertyId: string;
  bindingGeneration: string;
  attempt: number;
  maxAttempts: number;
  /** Booking ids an earlier, paused run of this resync already queued. */
  done: string[];
};

/**
 * Queues at most one pull per gated hotel and 5-minute bucket (replays are no-ops), cancels
 * older still-pending buckets, reaps pulls a crashed task left running and prunes old rows.
 * Jobs carry the Channex host, so a staging canary and production never take each other's.
 */
export async function enqueueChannexFeedPulls(
  pool: Pick<pg.Pool, "query">,
  input: Pick<Options, "ownedPropertyIds" | "excludedIds" | "apiBaseUrl" | "availabilityDrift"> & {
    now: Date;
  },
): Promise<number> {
  if (!channexOwnedIds(input.ownedPropertyIds).length) return 0;
  let queued = 0;
  for (const [type, bucketMs] of [
    [TYPE, BUCKET_MS],
    ...(input.availabilityDrift
      ? ([[AVAILABILITY_DRIFT_CHECK_JOB, AVAILABILITY_DRIFT_BUCKET_MS]] as const)
      : []),
  ] as const)
    queued += await enqueueBucket(pool, input, type, bucketMs);
  // A resync a crashed task left running gets its next attempt (it has no heartbeat).
  await pool.query(
    `UPDATE platform.jobs SET
       status = CASE WHEN attempts_count < max_attempts THEN 'pending' ELSE 'failed' END,
       run_after = now(),
       finished_at = CASE WHEN attempts_count < max_attempts THEN NULL ELSE now() END,
       locked_at = NULL, locked_by = NULL, updated_at = now(),
       job_metadata = job_metadata || '{"lastErrorCode":"worker_lease_expired"}'::jsonb
     WHERE queue_name = $1 AND job_type = $2 AND status = 'running'
       AND locked_at < now() - interval '2 hours'`,
    [QUEUE, RESYNC_TYPE],
  );
  return queued;
}

/** One kind of bucketed job (feed pull, drift check): queue, cancel stale, reap, prune. */
async function enqueueBucket(
  pool: Pick<pg.Pool, "query">,
  input: Pick<Options, "ownedPropertyIds" | "excludedIds" | "apiBaseUrl"> & { now: Date },
  type: string,
  bucketMs: number,
) {
  const owned = [...channexOwnedIds(input.ownedPropertyIds)];
  const bucket = String(Math.floor(input.now.getTime() / bucketMs));
  const host = new URL(input.apiBaseUrl).host;
  const result = await pool.query(
    `INSERT INTO platform.jobs (job_key, queue_name, job_type, tenant_scope, property_id,
       resource_product, resource_type, resource_id, max_attempts, payload)
     SELECT $1 || ':' || $6 || ':' || c.property_id || ':' || c.binding_generation || ':' || $2,
       $3, $1, 'property', c.property_id, 'pms', 'channex_connection', c.property_id::text, 1,
       jsonb_build_object('propertyId', c.property_id::text, 'providerPropertyId',
         c.external_property_id, 'bindingGeneration', c.binding_generation::text, 'channexHost', $6)
     FROM pms.channel_connections c
     JOIN pms.channel_binding_claims claim ON claim.property_id = c.property_id
       AND claim.provider = c.provider AND claim.external_property_id = c.external_property_id
       AND claim.claim_state = 'active'
     WHERE c.provider = 'channex' AND c.connection_status = 'connected'
       AND c.property_id::text = ANY($4::text[])
       AND NOT (c.property_id::text = ANY($5::text[]) OR lower(c.external_property_id) = ANY($5::text[]))
     ON CONFLICT (queue_name, job_key) DO NOTHING`,
    [type, bucket, QUEUE, owned, [...input.excludedIds], host],
  );
  await pool.query(
    `UPDATE platform.jobs SET status = 'canceled', finished_at = now(), updated_at = now()
     WHERE queue_name = $1 AND job_type = $2 AND property_id::text = ANY($3::text[])
       AND payload->>'channexHost' = $5 AND status = 'pending' AND job_key NOT LIKE '%:' || $4`,
    [QUEUE, type, owned, bucket, host],
  );
  await pool.query(
    `UPDATE platform.jobs SET status = 'failed', finished_at = now(), locked_at = NULL,
       locked_by = NULL, updated_at = now(),
       job_metadata = job_metadata || '{"lastErrorCode":"worker_lease_expired"}'::jsonb
     WHERE queue_name = $1 AND job_type = $2 AND status = 'running'
       AND locked_at < now() - interval '1 hour'`,
    [QUEUE, type],
  );
  await pool.query(
    `DELETE FROM platform.jobs WHERE queue_name = $1 AND job_type = $2
       AND status IN ('succeeded', 'failed', 'canceled') AND finished_at < now() - interval '2 days'`,
    [QUEUE, type],
  );
  return result.rowCount ?? 0;
}

/** Queues due pulls, then runs them: the whole feed per job (paged), no acknowledgement here. */
export async function runChannexFeedPulls(connectionString: string, options: Options) {
  const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 5_000 });
  const store = createPgProviderWebhookStore({
    connectionString,
    max: 2,
    channexExcludedIds: options.excludedIds,
  });
  const counters = {
    queued: 0,
    pulled: 0,
    failed: 0,
    revisions: 0,
    resynced: 0,
    resyncFailed: 0,
    driftChecked: 0,
    driftFailed: 0,
  };
  const failures: Array<{ propertyId: string; code: string }> = [];
  /** Drift checks that found a night Channex shows differently, or skipped the hotel. */
  const drift: Array<{ propertyId: string } & AvailabilityDriftResult> = [];
  /** Hotels whose feed held more revisions than one run reads (the rest wait for later runs). */
  const truncated: Array<{ propertyId: string; total: number | null; unpaged: boolean }> = [];
  try {
    counters.queued = await enqueueChannexFeedPulls(pool, {
      ...options,
      now: options.now?.() ?? new Date(),
    });
    for (let index = 0; index < (options.limit ?? 10) && !options.signal?.aborted; index += 1) {
      const job = await claim(pool, options);
      if (!job) break;
      let pulled = false;
      try {
        const feed = await readFeed(pool, job, options);
        if (feed.truncated)
          truncated.push({ propertyId: job.propertyId, total: feed.total, unpaged: feed.unpaged });
        const revisions = feed.revisions;
        // One revision that cannot be queued must not hold back the rest of the hotel's feed.
        const failedRevisionIds: string[] = [];
        for (const revision of revisions)
          await promotePulledChannexBookingRevision({
            store,
            propertyId: job.propertyId,
            providerPropertyId: job.providerPropertyId,
            revision,
          }).catch(() => failedRevisionIds.push(String(revision["id"] ?? "unknown")));
        counters.revisions += revisions.length - failedRevisionIds.length;
        if (failedRevisionIds.length) throw new PullFailure("revision_failed", failedRevisionIds);
        // `truncated` false: the whole feed was read (VAY-2658's go-live check asks for it).
        await finish(pool, job, options, "succeeded", {
          revisions: revisions.length,
          truncated: feed.truncated,
        });
        counters.pulled += 1;
        pulled = true;
      } catch (error) {
        // The next bucket pulls again; a failed pull is recorded, never retried in place.
        const failure = error instanceof PullFailure ? error : new PullFailure("pull_failed");
        await finish(pool, job, options, "failed", {
          lastErrorCode: failure.message,
          ...(failure.revisionIds.length
            ? { failedRevisionIds: failure.revisionIds.slice(0, 20) }
            : {}),
        });
        failures.push({ propertyId: job.propertyId, code: failure.message });
        counters.failed += 1;
      }
      if (pulled && options.availabilityDrift) await runDriftCheck(pool, job.propertyId);
    }
    // One resync per tick: it reads every upcoming booking of the hotel.
    const resync = options.signal?.aborted ? null : await claim(pool, options, RESYNC_TYPE);
    if (resync) {
      try {
        const result = await resyncBookings(pool, store, resync, options);
        await finish(pool, resync, options, "succeeded", result);
        counters.resynced += 1;
      } catch (error) {
        const failure = error instanceof PullFailure ? error : new PullFailure("resync_failed");
        await finish(pool, resync, options, failure.kind, {
          lastErrorCode: failure.message,
          ...failure.metadata,
          ...(failure.details.length ? { failedBookings: failure.details.slice(0, 20) } : {}),
        });
        failures.push({ propertyId: resync.propertyId, code: failure.message });
        counters.resyncFailed += 1;
      }
    }
    return { ...counters, failures, truncated, drift };
  } finally {
    await Promise.all([pool.end(), store.close?.()]);
  }

  async function runDriftCheck(pool: pg.Pool, propertyId: string) {
    const check = options.signal?.aborted
      ? null
      : await claim(pool, options, AVAILABILITY_DRIFT_CHECK_JOB, propertyId);
    if (!check) return;
    try {
      const result = await checkChannexAvailabilityDrift(pool, check, {
        get: (path) => readJson(path, options),
        now: options.now?.() ?? new Date(),
      });
      await finish(pool, check, options, "succeeded", { ...result });
      counters.driftChecked += 1;
      // Skips while a booking or sync is on its way are routine, unless it has waited over an hour;
      // one for an alert with no nights (the whole hotel goes unchecked) is not.
      const longWait =
        result.waitingSince !== undefined &&
        Date.parse(result.waitingSince) <
          (options.now?.() ?? new Date()).getTime() - DRIFT_WAIT_LOGGED_MS;
      if (
        result.more ||
        result.fewer ||
        longWait ||
        result.skipped === "booking_alert_without_nights"
      ) {
        // The log names counts only; the nights themselves stay in the job row.
        const summary: AvailabilityDriftResult = { ...result };
        delete summary.drift;
        drift.push({ propertyId, ...summary });
      }
    } catch (error) {
      // The next 15-minute bucket checks again; a failed check is recorded, never retried in place.
      // Only our own codes reach the job row; a pg error keeps its SQLSTATE, never its text.
      const code =
        error instanceof Error && /^[a-z_]{1,64}$/.test(error.message)
          ? error.message
          : "drift_check_failed";
      const sqlState = (error as { code?: unknown } | null)?.code;
      await finish(pool, check, options, "failed", {
        lastErrorCode: code,
        ...(typeof sqlState === "string" && /^[0-9A-Z]{5}$/.test(sqlState) ? { sqlState } : {}),
      });
      failures.push({ propertyId, code });
      counters.driftFailed += 1;
    }
  }
}

/**
 * How a failure ends the job: `attempt` spends one of its attempts (a resync retries while it has
 * one), `deferred` gives it back (the provider or the worker, not the hotel, stopped the run) and
 * `terminal` fails it at once (the binding is gone, or the hotel is too large for this copy).
 */
class PullFailure extends Error {
  constructor(
    code: string,
    readonly revisionIds: string[] = [],
    readonly kind: "attempt" | "deferred" | "terminal" = "attempt",
    readonly details: Array<{ id: string; code: string }> = [],
    readonly metadata: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

async function claim(
  pool: pg.Pool,
  options: Options,
  type = TYPE,
  propertyId: string | null = null,
): Promise<PullJob | null> {
  // Pulls carry the Channex host. The attach executor queues a resync without one: only the
  // production worker takes it (a canary lists production hotels too), and the claim stamps the
  // host so every later attempt stays on it.
  const row = (
    await pool.query<{
      id: string;
      payload: Record<string, unknown>;
      attempt: number;
      maxAttempts: number;
      done: unknown;
    }>(
      `UPDATE platform.jobs SET status = 'running', attempts_count = attempts_count + 1,
         locked_at = now(), locked_by = $3, updated_at = now(),
         payload = payload || jsonb_build_object('channexHost', $5::text)
       WHERE id = (SELECT id FROM platform.jobs WHERE queue_name = $1 AND job_type = $2
         AND status = 'pending' AND run_after <= now() AND property_id::text = ANY($4::text[])
         AND ($8::text IS NULL OR property_id::text = $8::text)
         AND (payload->>'channexHost' = $5::text
           OR ($2::text = $6::text AND payload->>'channexHost' IS NULL AND $5::text = $7::text))
         ORDER BY run_after DESC, created_at DESC FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING id::text, payload, attempts_count::int AS attempt, max_attempts::int AS "maxAttempts",
         COALESCE(job_metadata->'resyncDone', '[]'::jsonb) AS done`,
      [
        QUEUE,
        type,
        options.workerId,
        [...channexOwnedIds(options.ownedPropertyIds)],
        new URL(options.apiBaseUrl).host,
        RESYNC_TYPE,
        PRODUCTION_HOST,
        propertyId,
      ],
    )
  ).rows[0];
  if (!row) return null;
  return {
    id: row.id,
    type,
    propertyId: String(row.payload["propertyId"]),
    providerPropertyId: String(row.payload["providerPropertyId"]),
    bindingGeneration: String(row.payload["bindingGeneration"]),
    attempt: row.attempt,
    maxAttempts: row.maxAttempts,
    done: Array.isArray(row.done) ? row.done.map(String) : [],
  };
}

/** A provider pause or outage is not the hotel's fault: the attempt goes back, the run returns. */
function deferrable(
  error: unknown,
  metadata: Record<string, unknown>,
  details: Array<{ id: string; code: string }> = [],
) {
  return error instanceof PullFailure &&
    ["rate_limited", "provider_unavailable"].includes(error.message)
    ? new PullFailure(error.message, [], "deferred", details, metadata)
    : error;
}

async function assertOwned(pool: pg.Pool, job: PullJob, options: Options) {
  // The binding must still be owned, and be the same binding the job was queued for.
  const owned = await pool.query(
    `SELECT 1 FROM pms.channel_connections c
     JOIN pms.channel_binding_claims claim ON claim.property_id = c.property_id
       AND claim.provider = c.provider AND claim.external_property_id = c.external_property_id
       AND claim.claim_state = 'active'
     WHERE c.property_id = $1::uuid AND c.provider = 'channex' AND c.external_property_id = $2
       AND c.binding_generation::text = $3 AND c.connection_status = 'connected'
       AND NOT (c.property_id::text = ANY($4::text[]) OR lower(c.external_property_id) = ANY($4::text[]))`,
    [job.propertyId, job.providerPropertyId, job.bindingGeneration, [...options.excludedIds]],
  );
  if (!owned.rowCount) throw new PullFailure("connection_not_owned", [], "terminal");
}

/**
 * The switch-day copy: every booking of the hotel still in house or arriving, as its latest
 * revision, queued like a pulled revision. Legacy acknowledged these, so the feed never shows them.
 */
async function resyncBookings(
  pool: pg.Pool,
  store: ReturnType<typeof createPgProviderWebhookStore>,
  job: PullJob,
  options: Options,
) {
  await assertOwned(pool, job, options);
  const started = Date.now();
  // Two days back in UTC covers yesterday's local departures in every hotel timezone.
  const since = new Date((options.now?.() ?? new Date()).getTime() - 48 * 60 * 60_000)
    .toISOString()
    .slice(0, 10);
  const external = job.providerPropertyId.toLowerCase();
  const bookings: Array<{ id: string; revisionId: string }> = [];
  const details: Array<{ id: string; code: string }> = [];
  let skipped = 0;
  let seen = 0;
  for (let page = 1; ; page += 1) {
    const url = new URL("/api/v1/bookings", `${options.apiBaseUrl}/`);
    url.searchParams.set("filter[property_id]", job.providerPropertyId);
    url.searchParams.set("filter[departure_date][gte]", since);
    url.searchParams.set("pagination[page]", String(page));
    url.searchParams.set("pagination[limit]", String(PAGE_SIZE));
    const { data, meta } = await read(url, options).catch((error: unknown) => {
      throw deferrable(error, { seen });
    });
    seen += data.length;
    for (const item of data) {
      const attributes = record(item["attributes"]) ?? {};
      const id = String(item["id"] ?? "");
      // The collection filter is not documented for property_id: refuse another hotel's rows.
      if (String(attributes["property_id"] ?? "").toLowerCase() !== external) {
        skipped += 1;
        continue;
      }
      const revisionId = String(attributes["revision_id"] ?? "");
      if (!revisionId) details.push({ id, code: "booking_without_revision" });
      else bookings.push({ id, revisionId });
    }
    // The collection says how many rows match; a hotel beyond the cap needs its own plan, and
    // the copy must never report success for a part of the list.
    const total = meta && typeof meta["total"] === "number" ? meta["total"] : null;
    const limit = meta && typeof meta["limit"] === "number" ? meta["limit"] : PAGE_SIZE;
    if ((total ?? seen) > RESYNC_MAX_BOOKINGS || seen > RESYNC_MAX_BOOKINGS)
      throw new PullFailure("resync_truncated", [], "terminal", [], { total: total ?? seen });
    if (total !== null ? seen >= total || data.length === 0 : data.length < limit) break;
  }
  // A paused or interrupted run keeps the ids it queued, so the next run skips them.
  const done = new Set(job.done);
  const pending = bookings.filter((booking) => !done.has(booking.id));
  let promoted = 0;
  const progress = () => ({ promoted, seen, resyncDone: [...done] });
  for (const [index, booking] of pending.entries()) {
    if (options.signal?.aborted)
      throw new PullFailure("worker_shutdown", [], "deferred", [], progress());
    if (index > 0 && Date.now() - started > (options.resyncBudgetMs ?? RESYNC_BUDGET_MS))
      throw new PullFailure("resync_paused", [], "deferred", [], progress());
    try {
      const url = new URL(
        `/api/v1/booking_revisions/${encodeURIComponent(booking.revisionId)}`,
        `${options.apiBaseUrl}/`,
      );
      const revision = (await read(url, options, false)).data[0];
      if (!revision) throw new PullFailure("revision_missing");
      await promotePulledChannexBookingRevision({
        store,
        propertyId: job.propertyId,
        providerPropertyId: job.providerPropertyId,
        revision,
      });
      promoted += 1;
      done.add(booking.id);
    } catch (error) {
      const deferred = deferrable(error, progress(), details);
      if (deferred !== error) throw deferred;
      // Only our own codes reach the job row; a store or pg message stays out of it.
      details.push({
        id: booking.id,
        code: error instanceof PullFailure ? error.message : "promotion_failed",
      });
    }
    if (options.resyncPaceMs ?? 100)
      await new Promise((resolve) => setTimeout(resolve, options.resyncPaceMs ?? 100));
  }
  if (details.length)
    throw new PullFailure("booking_failed", [], "attempt", details, {
      bookings: bookings.length,
      promoted,
      skipped,
      resyncDone: [...done],
    });
  return { bookings: bookings.length, promoted: done.size, skipped, resyncDone: [] };
}

async function get(url: URL, options: Options) {
  try {
    const timeout = AbortSignal.timeout(30_000);
    return await (options.fetch ?? fetch)(url, {
      method: "GET",
      headers: { "user-api-key": options.apiKey },
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch {
    throw new PullFailure("provider_unavailable");
  }
}

function failed(response: Response) {
  return new PullFailure(
    response.status === 429
      ? "rate_limited"
      : response.status >= 500
        ? "provider_unavailable"
        : "provider_rejected",
  );
}

/** One Channex GET of a path on the API host (the drift check's reads). */
async function readJson(path: string, options: Options): Promise<unknown> {
  const response = await get(new URL(path, `${options.apiBaseUrl}/`), options);
  if (!response.ok) throw failed(response);
  return response.json().catch(() => {
    throw new PullFailure("invalid_response");
  });
}

/** One Channex GET; `data` is a list (collections) or one object (a single revision). */
async function read(url: URL, options: Options, list = true) {
  const response = await get(url, options);
  if (!list && response.status === 404) throw new PullFailure("revision_missing");
  if (!response.ok) throw failed(response);
  const body = record(await response.json().catch(() => null));
  const data = body?.["data"];
  const items = list ? data : [data];
  if (!Array.isArray(items)) throw new PullFailure("invalid_feed");
  return {
    data: items.filter((item): item is Record<string, unknown> => record(item) !== null),
    meta: record(body?.["meta"]),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function readFeed(pool: pg.Pool, job: PullJob, options: Options) {
  await assertOwned(pool, job, options);
  return readChannexFeed((url) => read(url, options), {
    apiBaseUrl: options.apiBaseUrl,
    providerPropertyId: job.providerPropertyId,
  });
}

async function finish(
  pool: pg.Pool,
  job: PullJob,
  options: Options,
  outcome: "succeeded" | "attempt" | "deferred" | "terminal" | "failed",
  metadata: Record<string, unknown>,
) {
  // Pulls never retry in place (the next bucket pulls again). A resync waits for its next attempt
  // while it has one; a deferred run gives its attempt back; a terminal failure ends it.
  const retries = job.type === RESYNC_TYPE && outcome !== "terminal" && outcome !== "succeeded";
  const again = retries && (outcome === "deferred" || job.attempt < job.maxAttempts);
  const status = outcome === "succeeded" ? "succeeded" : again ? "pending" : "failed";
  await pool.query(
    `UPDATE platform.jobs SET status = $2,
       attempts_count = attempts_count - $7::int,
       run_after = CASE WHEN $5::boolean THEN now() + ($6::bigint * interval '1 millisecond') ELSE run_after END,
       finished_at = CASE WHEN $5::boolean THEN NULL ELSE now() END,
       locked_at = NULL, locked_by = NULL, updated_at = now(), job_metadata = job_metadata || $3::jsonb
     WHERE id = $1::uuid AND locked_by = $4`,
    [
      job.id,
      status,
      JSON.stringify(metadata),
      options.workerId,
      again,
      RESYNC_RETRY_MS,
      outcome === "deferred" ? 1 : 0,
    ],
  );
}
