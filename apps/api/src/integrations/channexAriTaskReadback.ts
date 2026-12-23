import { isDeepStrictEqual } from "node:util";
import { pricingObject } from "@vayada/domain-pms";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Channex's observed UTC task timestamp shape. Retain microseconds for ordering.
function taskTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?$/.exec(value);
  if (!match) return null;
  const time = new Date(`${match[1]}Z`);
  if (!Number.isFinite(time.getTime()) || time.toISOString().slice(0, 19) !== match[1]) return null;
  return `${match[1]}.${(match[2] ?? "").padEnd(6, "0")}`;
}

/** Channex stamps a task's times on more than one server, and their clocks drift apart: Tiga's
 * task 7a4ba565 (2026-12-22) succeeded with received_at about 0.1 s after finished_at, and its
 * delivery could never settle, so every later price send stopped. A time up to this far after
 * finished_at is that drift, not a task that never finished. */
export const CHANNEX_TASK_CLOCK_TOLERANCE_MS = 5_000;

/** True when `time` is later than `finished` by more than the clock tolerance. Both are taskTime()
 * values (UTC, six fraction digits). */
function afterFinish(time: string, finished: string) {
  const micros = (value: string) =>
    Date.parse(`${value.slice(0, 19)}Z`) * 1_000 + Number(value.slice(20));
  return micros(time) - micros(finished) > CHANNEX_TASK_CLOCK_TOLERANCE_MS * 1_000;
}

/** VAY-2622: the task is ours (same id, type and payload) but Channex has not finished it yet.
 * Under load Channex took up to two minutes. Same message as any unproven observation, so every
 * caller still refuses it; the sync worker waits instead of spending the job's tries.
 * `receivedAt` is Channex's own receipt time (UTC, as Channex writes it), when it sent one. */
export class ChannexAriTaskPendingError extends Error {
  constructor(readonly receivedAt: string | null = null) {
    super("ari_task_observation_unavailable");
  }
}

/**
 * VAY-2626: a Channex read (task finish, availability readback) that got no usable answer: an
 * error status (kept, with Channex's Retry-After when it sent one), no answer at all, no answer
 * within the read's time limit, or a body that couldn't be read. The sync worker waits about a
 * minute before its next try, instead of the 1-8 s backoff that dead-lettered Tiga's syncs within
 * two minutes on 2026-12-01.
 */
export type ChannexReadFailure = "http_status" | "no_answer" | "timeout" | "unreadable";

export class ChannexReadUnavailableError extends Error {
  constructor(
    readonly failure: ChannexReadFailure,
    readonly statusCode: number | null = null,
    readonly retryAfterMs: number | null = null,
    message = statusCode === null
      ? "Channex completion read unavailable."
      : `Channex completion read unavailable (HTTP ${statusCode}).`,
  ) {
    super(message);
  }
}

/** A Retry-After header (delay seconds or an IMF date) in milliseconds; null when unreadable. */
export function channexRetryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const value = header.trim();
  if (/^\d{1,6}$/.test(value)) return Number(value) * 1_000;
  // Only the IMF date form: Date.parse reads "-5" or "2" as dates in the past.
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** Historical task finish observation only. Caller owns immutable-receipt
 * provenance, bounded authenticated IO, authority and definitive reconciliation. */
export async function verifyChannexAriTaskFinish(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  return verifyTaskFinish(expected, "Property.UpdateRestrictions", get);
}

/** Availability-task observation with the same immutable payload guarantees. */
export async function verifyChannexAvailabilityTaskFinish(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  return verifyTaskFinish(expected, "Property.UpdateAvailability", get);
}

/** VAY-2352: an availability task that ended, successfully or not. Either way it can no longer
 * change Channex, so a later send of the same room-night cannot be overtaken by it. */
export async function observeChannexAvailabilityTaskEnd(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  return verifyTaskFinish(expected, "Property.UpdateAvailability", get, true);
}

/**
 * VAY-2565: a batched availability task that ended, successfully or not. Its payload must carry a
 * non-empty subset of the batch request's values (each one exactly): Channex may split a batch over
 * several tasks, or leave out a value it dropped with a warning. Each night is then checked on its
 * own, so which values a task carried decides nothing else.
 */
export async function observeChannexAvailabilityBatchTaskEnd(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  return observeBatchTaskEnd(expected, "Property.UpdateAvailability", get);
}

/** VAY-2679: the same for a batch of a new rate's first closed prices. */
export async function observeChannexInitialAriBatchTaskEnd(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  return observeBatchTaskEnd(expected, "Property.UpdateRestrictions", get);
}

function observeBatchTaskEnd(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  task: "Property.UpdateRestrictions" | "Property.UpdateAvailability",
  get: (method: "GET", path: string) => Promise<unknown>,
) {
  const request = structuredClone(expected.request);
  const values = pricingObject(request) && Array.isArray(request.values) ? request.values : [];
  return verifyTaskFinish(expected, task, get, true, (payload) => {
    if (!pricingObject(payload) || Object.keys(payload).join() !== "values") return false;
    const sent = payload.values;
    return (
      Array.isArray(sent) &&
      sent.length > 0 &&
      sent.every((value) => values.some((requested) => isDeepStrictEqual(value, requested)))
    );
  });
}

async function verifyTaskFinish(
  expected: Readonly<{ taskId: string; externalPropertyId: string; request: unknown }>,
  expectedTask: "Property.UpdateRestrictions" | "Property.UpdateAvailability",
  get: (method: "GET", path: string) => Promise<unknown>,
  acceptUnsuccessful = false,
  payloadMatches: (payload: unknown, request: unknown) => boolean = isDeepStrictEqual,
) {
  const { taskId, externalPropertyId } = expected;
  if (![taskId, externalPropertyId].every((id) => typeof id === "string" && uuid.test(id)))
    throw new Error("ari_task_scope_unavailable");
  const request: unknown = structuredClone(expected.request);
  if (
    !pricingObject(request) ||
    !Array.isArray(request.values) ||
    request.values.length === 0 ||
    request.values.some(
      (value) => !pricingObject(value) || value.property_id !== externalPropertyId,
    )
  )
    throw new Error("ari_task_scope_unavailable");
  const response = await get("GET", `/api/v1/tasks/${taskId}`);
  if (
    !pricingObject(response) ||
    Object.hasOwn(response, "errors") ||
    Object.hasOwn(response, "warnings") ||
    (response.meta !== undefined &&
      (!pricingObject(response.meta) ||
        (response.meta.warnings !== undefined &&
          (!Array.isArray(response.meta.warnings) || response.meta.warnings.length !== 0))))
  )
    throw new Error("ari_task_observation_unavailable");
  const data = response.data;
  if (
    !pricingObject(data) ||
    data.id !== taskId ||
    data.type !== "task" ||
    !pricingObject(data.attributes)
  )
    throw new Error("ari_task_observation_unavailable");
  const value = data.attributes;
  const received = taskTime(value.received_at),
    executed = taskTime(value.executed_at),
    finished = taskTime(value.finished_at);
  // Not finished: no finish time, not reported successful, and no errors so far.
  if (
    value.finished_at === null &&
    value.success !== true &&
    (value.errors === null ||
      value.errors === undefined ||
      (Array.isArray(value.errors) && value.errors.length === 0)) &&
    value.id === taskId &&
    value.task === expectedTask &&
    payloadMatches(value.payload, request)
  )
    throw new ChannexAriTaskPendingError(received ? (value.received_at as string) : null);
  if (
    value.id !== taskId ||
    value.task !== expectedTask ||
    (!acceptUnsuccessful &&
      (value.success !== true || !Array.isArray(value.errors) || value.errors.length !== 0)) ||
    !payloadMatches(value.payload, request) ||
    !received ||
    !executed ||
    !finished ||
    afterFinish(received, finished) ||
    afterFinish(executed, finished)
  )
    throw new Error("ari_task_observation_unavailable");
  return {
    kind: "task_finish_observed" as const,
    taskId,
    externalPropertyId,
    receivedAt: value.received_at as string,
    executedAt: value.executed_at as string,
    finishedAt: value.finished_at as string,
    ...(acceptUnsuccessful ? { success: value.success === true } : {}),
  };
}
