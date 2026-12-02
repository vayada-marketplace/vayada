// One next-api task under load (VAY-2510 PR2): the real app (buildApp) on the test database with
// production's pool rules, its normal pages over HTTP and AI reads through runRouteAction as the
// MCP endpoint will call them, with the AI call limits as configured. Used in-process by
// aiLoad.test.ts and as a second process (loadTaskCli.ts) for the rolling-deploy run.
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";

import {
  createFakeVerifier,
  createPgIdentityRepository,
  resolveDelegatedContext,
  type VerifiedSession,
} from "@vayada/backend-auth";
import {
  createAuthorizationResolver,
  createPgEntitlementRepository,
  createPgPropertyAccessRepository,
  createPgRolePermissionRepository,
} from "@vayada/backend-authorization";
import pg from "pg";

import { buildApp } from "../../app.js";
import { createTargetPmsOperationsReadRepository } from "../../domains/pmsOperationsReadModel.js";
import { createReplacementPricingCommands } from "../../domains/replacementPricingCommands.js";
import { createTargetBookingDashboardMetricsReadPort } from "../../platform/bookingDashboard.js";
import { createPgAiActionLog } from "../actionLog/actionLog.js";
import type { AiAction } from "../actions/defineComposedAction.js";
import { findAction } from "../actions/registry.js";
import { admissionError, runRouteAction } from "../actions/runRouteAction.js";
import {
  createAiCallLimits,
  createPgAiSwitches,
  createPgDailyCallCount,
  type AiLimitSettings,
} from "../limits/index.js";
import { createPgAiBudget } from "../usage/budgetGate.js";
import type { LoadHotel } from "./loadWorld.js";

/** A name, a duration and how it ended ("200", "ok", "busy", "rate_limited", "error"...). */
export type Sample = { name: string; ms: number; outcome: string; at: number };

export class Recorder {
  readonly samples: Sample[] = [];
  record(name: string, started: number, outcome: string) {
    const at = performance.now();
    this.samples.push({ name, ms: at - started, outcome, at });
  }
}

/** p50/p95/p99, counts and outcomes per name. */
export function summarize(samples: readonly Sample[]) {
  // Linear: refused calls can leave hundreds of thousands of samples.
  const byName = new Map<string, Sample[]>();
  for (const sample of samples) {
    const list = byName.get(sample.name);
    if (list) list.push(sample);
    else byName.set(sample.name, [sample]);
  }
  const pick = (sorted: number[], q: number) =>
    sorted.length
      ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!)
      : 0;
  return Object.fromEntries(
    [...byName].map(([name, list]) => {
      const ms = list.map((s) => s.ms).sort((a, b) => a - b);
      const outcomes: Record<string, number> = {};
      for (const s of list) outcomes[s.outcome] = (outcomes[s.outcome] ?? 0) + 1;
      return [
        name,
        {
          count: list.length,
          p50: pick(ms, 0.5),
          p95: pick(ms, 0.95),
          p99: pick(ms, 0.99),
          outcomes,
        },
      ];
    }),
  );
}

export type LoadApp = Awaited<ReturnType<typeof buildLoadApp>>;

/** The app as one next-api task builds it, for the routes the load test uses. */
export async function buildLoadApp(options: {
  connectionString: string;
  hotels: readonly LoadHotel[];
  limits?: Partial<AiLimitSettings>;
}) {
  const { connectionString } = options;
  const sessions = new Map<string, VerifiedSession>(
    options.hotels.map((hotel) => [
      hotel.token,
      {
        workosUserId: hotel.workosUserId,
        workosOrgId: hotel.workosOrgId,
        sessionId: `session-${hotel.token}`,
        expiresAt: Math.floor(Date.now() / 1000) + 24 * 3600,
      },
    ]),
  );
  const identity = createPgIdentityRepository({ connectionString });
  const rolePermissions = createPgRolePermissionRepository({ connectionString });
  const entitlements = createPgEntitlementRepository({ connectionString });
  const propertyAccess = createPgPropertyAccessRepository({ connectionString });
  const authorizationResolver = createAuthorizationResolver(
    rolePermissions,
    entitlements,
    propertyAccess,
  );
  // One general pool as next-api's own (the pool runtime shares it by its settings).
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3_000 });
  const warnings: string[] = [];
  const aiLimits = createAiCallLimits({
    switches: createPgAiSwitches({ pool }),
    dailyCount: createPgDailyCallCount(pool),
    settings: options.limits ?? {},
    log: { warn: (_fields, message) => warnings.push(message) },
  });
  const app = buildApp({
    logger: false,
    auth: {
      verifier: createFakeVerifier(sessions),
      repository: identity,
      rolePermissionRepository: rolePermissions,
      entitlementRepository: entitlements,
      propertyAccessRepository: propertyAccess,
    },
    pmsOperationsRepository: createTargetPmsOperationsReadRepository({ connectionString }),
    replacementPricing: { commands: (context) => createReplacementPricingCommands(pool, context) },
    bookingDashboardMetricsReadPort: createTargetBookingDashboardMetricsReadPort({
      connectionString,
    }),
    bookingPropertyAccessRepository: propertyAccess,
    aiLimits,
  });
  await app.ready();
  const actionLog = createPgAiActionLog({ connectionString: "", pool });
  const budget = createPgAiBudget({ pool, defaultMonthlyLimitMicroUsd: 1_000_000_000_000 });
  return {
    app,
    pool,
    aiLimits,
    warnings,
    /** One AI call as an MCP connection of the hotel's person, as /mcp will make it. */
    async aiCall(hotel: LoadHotel, connectionId: string, action: AiAction, input: unknown) {
      // As /mcp: the limits from memory first, so a call over them costs no query at all.
      const precheck = await aiLimits.precheck({
        surface: "mcp",
        organizationId: hotel.organizationId,
        userId: hotel.userId,
        connectionId,
      });
      if (!precheck.ok) return { ok: false as const, error: admissionError(precheck) };
      const context = await resolveDelegatedContext(
        identity,
        {
          userId: hotel.userId,
          organizationId: hotel.organizationId,
          delegation: { channel: "mcp", connectionId, toolCallId: `load-${randomUUID()}` },
          propertyIds: [hotel.propertyId],
        },
        { authorizationResolver },
      );
      return runRouteAction(app, context, action, input, {
        log: actionLog,
        limits: aiLimits,
        client: "load_test",
      });
    },
    /** An Inbox AI button: its budget reservation, a stub model 5-20 s, its settlement. */
    async inboxAiButton(hotel: LoadHotel, waitMs: number) {
      const reserved = await budget.reserve({
        task: "inbox_draft",
        context: {
          organizationId: hotel.organizationId,
          propertyId: hotel.propertyId,
          userId: hotel.userId,
          surface: "inbox",
          requestId: randomUUID(),
        },
        route: { provider: "bedrock", region: "eu-west-1", model: "load-test-stub" },
        priceTableVersion: "2026-11-20",
        reservedMicroUsd: 5_000,
        holdMs: 60_000,
      } as Parameters<typeof budget.reserve>[0]);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (reserved.ok)
        await budget.settle(reserved.reservationId, { status: "failed", costMicroUsd: 0 });
    },
    async close() {
      aiLimits.close();
      await app.close();
      await pool.end().catch(() => undefined);
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fire` at `perSecond` for `seconds`, open loop: a slow answer never delays the next start
 * (no coordinated omission), but at most `maxOpen` run at once so a stuck run can't pile up.
 */
export async function openLoop(
  perSecond: number,
  seconds: number,
  fire: (n: number) => Promise<void>,
  options: { maxOpen?: number; phase?: number } = {},
) {
  if (perSecond <= 0) return;
  const maxOpen = options.maxOpen ?? 200;
  const interval = 1000 / perSecond;
  const end = performance.now() + seconds * 1000;
  const open = new Set<Promise<void>>();
  let n = 0;
  // phase (0-1): where in its interval this loop starts, so many loops don't all fire at once.
  let next = performance.now() + (options.phase ?? 0) * interval;
  if (next > performance.now()) await sleep(next - performance.now());
  while (performance.now() < end) {
    if (open.size < maxOpen) {
      const run = fire(n++).catch(() => undefined);
      open.add(run);
      void run.finally(() => open.delete(run));
    }
    next += interval;
    const wait = next - performance.now();
    if (wait > 0) await sleep(wait);
  }
  await Promise.all(open);
}

/**
 * Runs `fire` back to back on `workers` workers for `seconds` (an AI app ignoring limits). Each
 * call takes at least `roundTripMs`, a client's round trip: a call refused from memory answers
 * at once, and without the floor the workers would spin and starve the event loop.
 */
export async function closedLoop(
  workers: number,
  seconds: number,
  fire: () => Promise<void>,
  roundTripMs = 20,
) {
  const end = performance.now() + seconds * 1000;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (performance.now() < end) {
        const started = performance.now();
        await fire().catch(() => undefined);
        await sleep(Math.max(0, roundTripMs - (performance.now() - started)));
      }
    }),
  );
}

/** The normal pages: the PMS bookings list, calendar and the Prices tab's read, over HTTP. */
export function normalPages(
  load: LoadApp,
  recorder: Recorder,
  hotels: readonly LoadHotel[],
  today: string,
) {
  const to = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const pages = [
    (h: LoadHotel) => [
      "bookings_list",
      `/api/pms/properties/${h.propertyId}/reservations?limit=50`,
    ],
    (h: LoadHotel) => [
      "calendar",
      `/api/pms/properties/${h.propertyId}/calendar?from=${today}&to=${to}`,
    ],
    (h: LoadHotel) => ["prices_tab", `/api/pms/properties/${h.propertyId}/pricing-v2`],
  ] as const;
  return async (n: number) => {
    const hotel = hotels[n % hotels.length]!;
    const [name, url] = pages[n % pages.length]!(hotel);
    const started = performance.now();
    const response = await load.app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${hotel.token}` },
    });
    recorder.record(name, started, String(response.statusCode));
  };
}

/** The AI reads an AI app makes, round robin, with inputs for the hotel. */
export function aiMix(today: string) {
  const plus = (days: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return [
    {
      key: "bookings_search@1",
      input: (p: string) => ({ propertyId: p, arrivalFrom: today, arrivalTo: plus(30) }),
    },
    {
      key: "calendar_days@1",
      input: (p: string) => ({ propertyId: p, from: today, to: plus(30) }),
    },
    { key: "briefing_today@1", input: (p: string) => ({ propertyId: p, date: today }) },
    { key: "pricing_get@1", input: (p: string) => ({ propertyId: p, from: today, to: plus(30) }) },
    {
      key: "why_not_bookable@1",
      input: (p: string) => ({ propertyId: p, from: today, to: plus(13) }),
    },
    {
      key: "performance_compare@1",
      input: (p: string) => ({ propertyId: p, from: plus(-30), to: plus(-1) }),
    },
  ].map((entry) => ({ action: findAction(entry.key)!, input: entry.input }));
}

/** Calls of one AI connection, recorded under "ai:<action>" with the result's code. */
export function aiConnection(
  load: LoadApp,
  recorder: Recorder,
  hotel: LoadHotel,
  mix: ReturnType<typeof aiMix>,
) {
  const connectionId = randomUUID();
  let n = 0;
  return async () => {
    const { action, input } = mix[n++ % mix.length]!;
    const started = performance.now();
    try {
      const result = await load.aiCall(hotel, connectionId, action, input(hotel.propertyId));
      recorder.record(`ai:${action.name}`, started, result.ok ? "ok" : result.error.code);
    } catch {
      recorder.record(`ai:${action.name}`, started, "thrown");
    }
  };
}

/** Samples the task's pools, the database's connections and lock waits, and event-loop delay. */
export function startSamplers(
  admin: pg.Pool,
  snapshot: () => { totalConnections: number; waitingRequests: number },
) {
  const peaks = { poolConnections: 0, poolWaiting: 0, dbConnections: 0, lockWaits: 0 };
  // Seconds with callers waiting for a connection: a start-up spike or a steady queue.
  let ticks = 0;
  let waitingTicks = 0;
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const fast = setInterval(() => {
    const s = snapshot();
    ticks += 1;
    if (s.waitingRequests > 0) waitingTicks += 1;
    peaks.poolConnections = Math.max(peaks.poolConnections, s.totalConnections);
    peaks.poolWaiting = Math.max(peaks.poolWaiting, s.waitingRequests);
  }, 100);
  const transactions = () =>
    admin
      .query<{ n: string }>(
        "SELECT (xact_commit + xact_rollback)::text AS n FROM pg_stat_database WHERE datname = current_database()",
      )
      .then(({ rows }) => Number(rows[0]?.n ?? 0))
      .catch(() => Number.NaN);
  const startedAt = performance.now();
  const firstTransactions = transactions();
  let sampling = false;
  const slow = setInterval(() => {
    if (sampling) return;
    sampling = true;
    void admin
      .query<{ connections: number; waits: number }>(
        `SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS connections,
                (SELECT count(*)::int FROM pg_locks WHERE NOT granted) AS waits`,
      )
      .then(({ rows }) => {
        peaks.dbConnections = Math.max(peaks.dbConnections, rows[0]!.connections);
        peaks.lockWaits = Math.max(peaks.lockWaits, rows[0]!.waits);
      })
      .catch(() => undefined)
      .finally(() => {
        sampling = false;
      });
  }, 500);
  return async () => {
    clearInterval(fast);
    clearInterval(slow);
    loop.disable();
    const seconds = (performance.now() - startedAt) / 1000;
    const [first, last] = await Promise.all([firstTransactions, transactions()]);
    return {
      ...peaks,
      waitingSeconds: Math.round(waitingTicks / 10),
      runSeconds: Math.round(ticks / 10),
      dbTransactionsPerSecond: Math.round((last - first) / seconds),
      eventLoopDelayP99Ms: Math.round(loop.percentile(99) / 1e6),
      eventLoopDelayMaxMs: Math.round(loop.max / 1e6),
    };
  };
}
