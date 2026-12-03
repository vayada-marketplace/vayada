/**
 * How much AI work one API task lets in (VAY-2510; decision 206, 2026-12-01). next-api is one
 * small task with small database pools, and AI apps can call in loops, so every AI read passes
 * here before it touches the database:
 *
 * 1. Staff's switches (aiSwitches.ts): off -> `switched_off`.
 * 2. Calls a minute: 30 per connection, 120 per hotel account, 300 for all AI apps over MCP
 *    together -> `rate_limited`, with the seconds until the minute ends. The MCP count is per task,
 *    so during a rolling deploy two tasks let through 600 together (decision 226, 2026-12-03).
 * 3. Calls a day: 1,000 per connection (UTC day). The count starts from the AI action log on the
 *    connection's first call of the day in this task, then runs in memory: no query per call.
 * 4. A slot: at most 3 AI reads run at once in this task, the price reads one at a time in their
 *    own lane (they take the property's inventory lock), each waiting at most 2 s -> `busy`.
 * 5. Around all of it on /mcp: at most 4 requests of AI apps work at once in this task (the
 *    connection check, the person's rights, the call), each waiting at most 2 s -> HTTP 429. The
 *    load test showed why: tool lists, wrong tool names and many first calls at once pass every
 *    count above, and their reads queued in the pool ahead of the PMS pages.
 *
 * Refused calls write no AI action log row (a flood must not become database writes): they are
 * summed per connection and written as one app-log line a minute.
 *
 * The limits are per task. During a rolling deploy two tasks run for a few minutes, so the
 * totals double then (engineering/next-api-database-pooling.md, "AI share").
 */
import { isLoggableUuid } from "../actionLog/actionLog.js";
import type { AiSurface } from "../actions/defineRouteAction.js";
import { createCallLimit } from "../provider/callLimit.js";
import { SWITCH_LOAD_TIMEOUT_MS, withTimeout, type AiSwitches } from "./aiSwitches.js";

export type AiLimitSettings = {
  perConnectionPerMinute: number;
  perConnectionPerDay: number;
  perAccountPerMinute: number;
  /** All AI apps over MCP together, in this task. */
  mcpPerMinute: number;
  /** AI reads running at once in this task. */
  inFlight: number;
  /** Price reads running at once (they also need one of the `inFlight` slots). */
  pricingInFlight: number;
  /** /mcp requests working at once (they hold their place through a call's slot). */
  mcpInFlight: number;
  /** How long a call waits for a slot before it gets `busy`. */
  slotWaitMs: number;
  /** The largest answer handed to the AI, as JSON bytes. */
  maxAnswerBytes: number;
};

/** The starting limits (decision 206; MCP 300 a minute per task, decision 226). */
export const DEFAULT_AI_LIMITS: AiLimitSettings = Object.freeze({
  perConnectionPerMinute: 30,
  perConnectionPerDay: 1_000,
  perAccountPerMinute: 120,
  mcpPerMinute: 300,
  inFlight: 3,
  pricingInFlight: 1,
  mcpInFlight: 4,
  slotWaitMs: 2_000,
  maxAnswerBytes: 64 * 1024,
});

/** Who is calling: the in-app assistant has no connection, so the person counts as one. */
export type AiCaller = {
  surface: AiSurface;
  organizationId: string;
  userId: string;
  /** The MCP connection; null in the app. */
  connectionId: string | null;
};

export type AiRefusal = "switched_off" | "rate_limited" | "unavailable";
export type Admission = { ok: true } | { ok: false; code: AiRefusal; retryAfterSeconds?: number };

/** Which slots a call needs: every read one, a price read also the price lane's. */
export type AiLane = "general" | "pricing";

export type AiCallLimits = {
  readonly settings: AiLimitSettings;
  /** Steps 1 to 3. An admitted call is counted; a refused one only summed for the app log. */
  admit(caller: AiCaller): Promise<Admission>;
  /**
   * Whether admit would refuse this caller now, from memory alone: no query, nothing counted
   * (the switches are re-read only when their 10 s cache ran out). /mcp asks it for each tool
   * call right after the connection check, before the person's rights are resolved, so an AI app
   * over its limits costs one connection read a call; runRouteAction then admits for real. Many
   * first calls at once all pass it: it doesn't hold a burst back.
   */
  precheck(caller: AiCaller): Promise<Admission>;
  /** Step 4: a release function, or null when no slot came free in time. */
  slot(lane: AiLane): Promise<(() => void) | null>;
  /**
   * Step 5, for one /mcp request from before its connection check to its answer: a release
   * function (safe to call twice), or null when no place came free in time. A place not given
   * back within MCP_REQUEST_HOLD_MS is given back then.
   */
  mcpRequest(): Promise<(() => void) | null>;
  /** The switches alone, for listing tools and starting assistant turns. */
  isOn(surface: AiSurface, organizationId: string): Promise<boolean>;
  /** Writes the last refusal summaries and stops the minute timer. */
  close(): void;
};

/** Calls this connection (or, in the app, this person) made since `since`, from the action log. */
export type DailyCallCount = (caller: AiCaller, since: Date) => Promise<number>;

const MINUTE_MS = 60_000;
/** The longest a /mcp request keeps its place (AI apps wait about 60 s for an answer). */
export const MCP_REQUEST_HOLD_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

type Window = { start: number; count: number };
type Day = { start: number; count: number; seeded?: Promise<void> };
type RefusedSummary = {
  surface: AiSurface;
  organizationId: string;
  connectionId: string | null;
  counts: Partial<Record<AiRefusal, number>>;
};

export function createAiCallLimits(config: {
  switches: AiSwitches;
  dailyCount: DailyCallCount;
  settings?: Partial<AiLimitSettings>;
  now?: () => number;
  log?: { warn(fields: object, message: string): void };
  /** How often refusal summaries are written; 0 writes them only on close (tests). */
  summaryEveryMs?: number;
}): AiCallLimits {
  const settings: AiLimitSettings = Object.freeze({ ...DEFAULT_AI_LIMITS, ...config.settings });
  const now = config.now ?? Date.now;
  const general = createCallLimit(settings.inFlight, settings.slotWaitMs);
  const pricing = createCallLimit(settings.pricingInFlight, settings.slotWaitMs);
  const mcpRequests = createCallLimit(settings.mcpInFlight, settings.slotWaitMs);
  const minutes = new Map<string, Window>();
  const days = new Map<string, Day>();
  const refused = new Map<string, RefusedSummary>();
  let prunedAt = 0;

  const callerKey = (caller: AiCaller) =>
    caller.connectionId
      ? `connection:${caller.connectionId}`
      : `person:${caller.surface}:${caller.organizationId}:${caller.userId}`;

  /** Drops counters of past minutes and days, at most once a minute. */
  function prune(at: number) {
    if (at - prunedAt < MINUTE_MS) return;
    prunedAt = at;
    const minute = at - (at % MINUTE_MS);
    for (const [key, window] of minutes) if (window.start < minute) minutes.delete(key);
    const day = at - (at % DAY_MS);
    for (const [key, entry] of days) if (entry.start < day && !entry.seeded) days.delete(key);
  }

  function refuse(caller: AiCaller, code: AiRefusal, retryAfterSeconds?: number): Admission {
    const key = callerKey(caller);
    const summary = refused.get(key) ?? {
      surface: caller.surface,
      organizationId: caller.organizationId,
      connectionId: caller.connectionId,
      counts: {},
    };
    summary.counts[code] = (summary.counts[code] ?? 0) + 1;
    refused.set(key, summary);
    return retryAfterSeconds === undefined
      ? { ok: false, code }
      : { ok: false, code, retryAfterSeconds };
  }

  function writeSummaries() {
    for (const summary of refused.values()) {
      config.log?.warn({ aiCallsRefused: summary }, "AI calls refused in the last minute");
    }
    refused.clear();
  }
  const timer =
    config.summaryEveryMs === 0
      ? undefined
      : setInterval(writeSummaries, config.summaryEveryMs ?? MINUTE_MS);
  timer?.unref();

  /** The day's counter, started from the action log on its first use in this task. */
  async function dayOf(caller: AiCaller, at: number): Promise<Day> {
    const key = callerKey(caller);
    const start = at - (at % DAY_MS);
    let day = days.get(key);
    if (!day || day.start !== start) {
      const fresh: Day = { start, count: 0 };
      fresh.seeded = withTimeout(
        config.dailyCount(caller, new Date(start)),
        SWITCH_LOAD_TIMEOUT_MS,
        "Counting the day's AI calls",
      ).then(
        (count) => {
          fresh.count += count;
          delete fresh.seeded;
        },
        (error: unknown) => {
          // Not counted yet: the next call reads the log again.
          if (days.get(key) === fresh) days.delete(key);
          throw error;
        },
      );
      days.set(key, fresh);
      day = fresh;
    }
    if (day.seeded) await day.seeded;
    return day;
  }

  /**
   * Steps 1 to 3. Counting (admit) reads the day's count from the log on first use; a precheck
   * only looks at what this task holds in memory, so it costs no query and counts nothing.
   */
  async function decide(caller: AiCaller, count: boolean): Promise<Admission> {
    const switched = await config.switches.state(caller.surface, caller.organizationId);
    // Not readable just now: off, but "try again" rather than "switched off".
    if (switched === "unknown") return refuse(caller, "unavailable");
    if (switched === "off") return refuse(caller, "switched_off");
    let day: Day | undefined;
    if (count) {
      try {
        day = await dayOf(caller, now());
      } catch {
        return refuse(caller, "unavailable");
      }
    } else {
      const known = days.get(callerKey(caller));
      day = known && !known.seeded ? known : undefined;
    }
    // From here on nothing waits, so the checks and the counting see the same numbers.
    const at = now();
    prune(at);
    const minute = at - (at % MINUTE_MS);
    const windows: [string, number][] = [
      [callerKey(caller), settings.perConnectionPerMinute],
      [`account:${caller.organizationId}`, settings.perAccountPerMinute],
    ];
    if (caller.surface === "mcp") windows.push(["mcp", settings.mcpPerMinute]);
    const counters = windows.map(([key, limit]) => {
      let window = minutes.get(key);
      if (!window || window.start !== minute) {
        window = { start: minute, count: 0 };
        if (count) minutes.set(key, window);
      }
      return { window, limit };
    });
    if (counters.some(({ window, limit }) => window.count >= limit)) {
      return refuse(
        caller,
        "rate_limited",
        Math.max(1, Math.ceil((minute + MINUTE_MS - at) / 1000)),
      );
    }
    const dayStart = at - (at % DAY_MS);
    if (day && day.start === dayStart && day.count >= settings.perConnectionPerDay) {
      return refuse(
        caller,
        "rate_limited",
        Math.max(1, Math.ceil((dayStart + DAY_MS - at) / 1000)),
      );
    }
    if (count) {
      for (const { window } of counters) window.count += 1;
      if (day && day.start === dayStart) day.count += 1;
    }
    return { ok: true };
  }

  return {
    settings,

    admit: (caller) => decide(caller, true),
    precheck: (caller) => decide(caller, false),

    async slot(lane) {
      if (lane === "general") return general.acquire();
      // The price lane first, so a price read never holds a general slot while it waits.
      const started = now();
      const releaseLane = await pricing.acquire();
      if (!releaseLane) return null;
      const releaseSlot = await general.acquire(settings.slotWaitMs - (now() - started));
      if (!releaseSlot) {
        releaseLane();
        return null;
      }
      return () => {
        releaseSlot();
        releaseLane();
      };
    },

    async mcpRequest() {
      const release = await mcpRequests.acquire();
      if (!release) return null;
      // A request that never ends gives its place back after the longest an AI app waits for an
      // answer, so a few stuck requests can't close /mcp until the task restarts.
      const stuck = setTimeout(release, MCP_REQUEST_HOLD_MS);
      stuck.unref?.();
      return () => {
        clearTimeout(stuck);
        release();
      };
    },

    isOn: (surface, organizationId) => config.switches.isOn(surface, organizationId),

    close() {
      if (timer) clearInterval(timer);
      writeSummaries();
    },
  };
}

/** The day count from the action log: the account and person's index, then the connection. */
export function createPgDailyCallCount(pool: {
  query<Row extends object>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}): DailyCallCount {
  return async (caller, since) => {
    const { rows } = await pool.query<{ calls: number }>(
      `SELECT count(*)::int AS calls
         FROM platform.ai_tool_calls
        WHERE organization_id = $1::uuid AND user_id = $2::uuid AND occurred_at >= $3
          AND surface = $4
          AND connection_id IS NOT DISTINCT FROM $5::uuid`,
      [
        caller.organizationId,
        caller.userId,
        since,
        caller.surface,
        // The log keeps only a well-formed connection id (runRouteAction's `loggable`).
        isLoggableUuid(caller.connectionId) ? caller.connectionId : null,
      ],
    );
    return rows[0]?.calls ?? 0;
  };
}
