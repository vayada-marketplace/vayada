// One next-api task under load (VAY-2510 PR2): the real app (buildApp) on the test database with
// production's pool rules and its wiring of /mcp (connection store, action log pool, AI limits).
// Normal pages, the Channex webhook and AI apps' tool calls all go over HTTP into the app; only
// the token check is the test's own (verifyLoadMcpToken), no WorkOS. Used in-process by
// aiLoad.test.ts and as a second process (loadTaskCli.ts) for the rolling-deploy run.
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";

import {
  createFakeVerifier,
  createPgIdentityRepository,
  type VerifiedSession,
} from "@vayada/backend-auth";
import {
  createPgEntitlementRepository,
  createPgPropertyAccessRepository,
  createPgRolePermissionRepository,
} from "@vayada/backend-authorization";
import pg from "pg";

import { buildApp } from "../../app.js";
import { createPgPmsChannexManagementReadRepository } from "../../domains/pmsChannexManagementReadModel.js";
import { createPmsInboxProductionRuntime } from "../../domains/pmsInboxProductionRuntime.js";
import { createTargetPmsOperationsReadRepository } from "../../domains/pmsOperationsReadModel.js";
import { createReplacementPricingCommands } from "../../domains/replacementPricingCommands.js";
import { createTargetBookingDashboardMetricsReadPort } from "../../platform/bookingDashboard.js";
import { createPgProviderWebhookStore } from "../../platform/providerWebhooks.js";
import type { PmsChannexManagementRoutesOptions } from "../../routes/pmsChannexManagement.js";
import { createPgAiActionLog } from "../actionLog/actionLog.js";
import type { AiAction } from "../actions/defineComposedAction.js";
import { findAction } from "../actions/registry.js";
import { createPgAiConnectionStore } from "../mcp/connections.js";
import {
  createAiCallLimits,
  createPgAiSwitches,
  createPgDailyCallCount,
  type AiCallLimits,
  type AiLimitSettings,
} from "../limits/index.js";
import { createPgAiBudget } from "../usage/budgetGate.js";
import { loadMcpToken, verifyLoadMcpToken, type LoadHotel } from "./loadWorld.js";

/** A name, a duration and how it ended ("200", "ok", "busy", "rate_limited", "error"...). */
export type Sample = { name: string; ms: number; outcome: string; at: number };

export class Recorder {
  readonly samples: Sample[] = [];
  /** `started`: when the call was due (open loops), so a late start counts as waiting. */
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

/**
 * Settings other than production's, to try them under the same load: AI_LOAD_MCP_PER_MINUTE (the
 * MCP calls a minute per task) and AI_LOAD_GRANT_PER_MINUTE (/mcp requests a minute per AI app
 * grant). Both tasks of a rolling deploy read them. Unset or 0, the run uses production's
 * defaults; anything else that isn't a whole number stops the run rather than quietly using them.
 */
export function loadSettingsFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const read = (name: string) => {
    const value = Number(env[name] ?? 0);
    if (!Number.isInteger(value) || value < 0)
      throw new Error(`${name} must be a whole number, not "${env[name]}"`);
    return value;
  };
  const mcpPerMinute = read("AI_LOAD_MCP_PER_MINUTE");
  const requestsPerMinute = read("AI_LOAD_GRANT_PER_MINUTE");
  return {
    limits: mcpPerMinute > 0 ? { mcpPerMinute } : {},
    ...(requestsPerMinute > 0 ? { requestsPerMinute } : {}),
  };
}

/** The app as one next-api task builds it, for the routes the load test uses. */
export async function buildLoadApp(options: {
  connectionString: string;
  hotels: readonly LoadHotel[];
  limits?: Partial<AiLimitSettings>;
  /** /mcp requests of one AI app grant a minute (mcpTools' own default when not given). */
  requestsPerMinute?: number;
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
  // One general pool as next-api's own (the pool runtime shares it by its settings).
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3_000 });
  // Production's /mcp wiring (server.ts): the connection store's pool and the action log's
  // max-2 pool, which the pool runtime folds into the same general pool.
  const actionLog = createPgAiActionLog({
    connectionString,
    pool: new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 5_000 }),
  });
  // The PMS Inbox and Channel manager reads, as server.ts wires them (briefing_today reads both).
  // No Channex API reader: the Channel manager page's channel list stays empty.
  const inbox = createPmsInboxProductionRuntime({
    connectionString,
    attachmentMediaAccessEnabled: false,
  });
  const channelManager = createPgPmsChannexManagementReadRepository({ connectionString });
  const warnings: string[] = [];
  const limits = createAiCallLimits({
    switches: createPgAiSwitches({ pool }),
    dailyCount: createPgDailyCallCount(pool),
    settings: options.limits ?? {},
    log: { warn: (_fields, message) => warnings.push(message) },
  });
  // The AI reads holding a slot and the /mcp requests working, and the most of each at once:
  // shows whether the caps (3 and 4) were reached.
  const slots = { inUse: 0, peak: 0 };
  const requests = { inUse: 0, peak: 0 };
  const counted =
    (held: { inUse: number; peak: number }) =>
    (release: (() => void) | null): (() => void) | null => {
      if (!release) return null;
      held.inUse += 1;
      held.peak = Math.max(held.peak, held.inUse);
      let released = false;
      return () => {
        if (!released) held.inUse -= 1;
        released = true;
        release();
      };
    };
  const aiLimits: AiCallLimits = {
    ...limits,
    slot: async (lane) => counted(slots)(await limits.slot(lane)),
    mcpRequest: async () => counted(requests)(await limits.mcpRequest()),
  };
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
    ...inbox.routes,
    pmsChannexManagement: {
      repository: channelManager,
      // Only the Channel manager page's read runs here; no command is sent.
      capabilityModes: {} as PmsChannexManagementRoutesOptions["capabilityModes"],
    },
    replacementPricing: { commands: (context) => createReplacementPricingCommands(pool, context) },
    bookingDashboardMetricsReadPort: createTargetBookingDashboardMetricsReadPort({
      connectionString,
    }),
    bookingPropertyAccessRepository: propertyAccess,
    aiLimits,
    mcp: {
      resource: MCP_RESOURCE,
      authorizationServer: "https://auth.load-test.invalid",
      verify: verifyLoadMcpToken,
      // Every injected request comes from 127.0.0.1: the per-address limit would count them all.
      perIpLimitPerMinute: 1_000_000_000,
      ...(options.requestsPerMinute ? { requestsPerMinute: options.requestsPerMinute } : {}),
      connections: createPgAiConnectionStore({ connectionString }),
      actionLog,
    },
    // Channex's webhook: its receipt row, observe only (no booking promotion).
    providerWebhooks: {
      store: createPgProviderWebhookStore({ connectionString }),
      secrets: { channex: CHANNEX_TOKEN },
      modes: { channex: "observe_only" },
    },
  });
  await app.ready();
  const budget = createPgAiBudget({ pool, defaultMonthlyLimitMicroUsd: 1_000_000_000_000 });
  /** One JSON-RPC message of an AI app over POST /mcp (the stateless 2025 era); its outcome. */
  async function mcpRequest(
    token: string,
    message: { id: number; method: string; params?: object },
  ) {
    const response = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        host: new URL(MCP_RESOURCE).host,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_ERA,
      },
      payload: { jsonrpc: "2.0", ...message },
    });
    return mcpOutcome(response.statusCode, response.body);
  }
  return {
    app,
    pool,
    aiLimits,
    warnings,
    /** The most AI reads that held a slot at once since the last `startAiSlotPeak`. */
    aiSlotPeak: () => slots.peak,
    /** The most /mcp requests working at once since the last `startAiSlotPeak`. */
    mcpRequestPeak: () => requests.peak,
    startAiSlotPeak: () => {
      slots.peak = slots.inUse;
      requests.peak = requests.inUse;
    },
    mcpRequest,
    /** One tools/call of an AI app; its outcome. */
    mcpCall: (token: string, action: AiAction, input: unknown, id: number) =>
      mcpRequest(token, {
        id,
        method: "tools/call",
        params: { name: action.name, arguments: input },
      }),
    /** A Channex booking webhook for the hotel: a new revision each time. */
    async channexWebhook(hotel: LoadHotel) {
      const response = await app.inject({
        method: "POST",
        url: "/webhooks/channex",
        headers: { "content-type": "application/json", "x-vayada-webhook-token": CHANNEX_TOKEN },
        payload: JSON.stringify({
          event: "booking_new",
          property_id: `load-${hotel.propertyId}`,
          payload: { booking_id: randomUUID(), booking_revision_id: randomUUID() },
          timestamp: new Date().toISOString(),
        }),
      });
      return String(response.statusCode);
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
      await inbox.close().catch(() => undefined);
      await channelManager.close?.().catch(() => undefined);
      await pool.end().catch(() => undefined);
    },
  };
}

const MCP_RESOURCE = "http://localhost:8787/mcp";
const MCP_ERA = "2025-11-25";
const CHANNEX_TOKEN = "load-test-channex";

/**
 * What an AI app got: "ok", a refusal of the AI limits ("rate_limited", "busy", also HTTP 429 when
 * no /mcp place came free), the per-grant request limit ("grant_limited", HTTP 429), a refusal of
 * /mcp ("refused:<reason>"), or a failure
 * ("unavailable", "error", "http_<status>", "rpc_<code>"). The texts are runRouteAction's.
 */
export function mcpOutcome(status: number, body: string): string {
  // HTTP 429: the per-grant limit, or every place for /mcp requests taken ("busy").
  if (status === 429) return body.includes('"busy"') ? "busy" : "grant_limited";
  let message: {
    error?: { code?: number; data?: { reason?: string } };
    result?: { isError?: boolean; content?: { text?: string }[] };
  };
  try {
    message = JSON.parse(body);
  } catch {
    return `http_${status}`;
  }
  if (status !== 200)
    return message.error?.data?.reason ? `refused:${message.error.data.reason}` : `http_${status}`;
  if (message.error) return `rpc_${message.error.code ?? "unknown"}`;
  if (!message.result?.isError) return "ok";
  const text = message.result.content?.[0]?.text ?? "";
  if (text.startsWith("Too many requests.")) return "rate_limited";
  if (text.startsWith("Too many AI requests are running")) return "busy";
  if (text.startsWith("This is unavailable right now")) return "unavailable";
  if (text.startsWith("AI is switched off")) return "switched_off";
  // The SDK's answer to a tool name it doesn't offer.
  if (/\bnot found\b/i.test(text)) return "not_found";
  return "error";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fire` at `perSecond` for `seconds`, open loop: a slow answer never delays the next start,
 * and `fire` gets the time each run was due, to time it from there (no coordinated omission). At
 * most `maxOpen` run at once so a stuck run can't pile up; a run not started calls `onSkip`.
 */
export async function openLoop(
  perSecond: number,
  seconds: number,
  fire: (n: number, due: number) => Promise<void>,
  options: { maxOpen?: number; phase?: number; onSkip?: () => void } = {},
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
      const run = fire(n++, next).catch(() => undefined);
      open.add(run);
      void run.finally(() => open.delete(run));
    } else options.onSkip?.();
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
  return async (n: number, due: number) => {
    const hotel = hotels[n % hotels.length]!;
    const [name, url] = pages[n % pages.length]!(hotel);
    try {
      const response = await load.app.inject({
        method: "GET",
        url,
        headers: { authorization: `Bearer ${hotel.token}` },
      });
      recorder.record(name, due, String(response.statusCode));
    } catch {
      // Recorded, never dropped: it counts as "not 200".
      recorder.record(name, due, "thrown");
    }
  };
}

/** Channex booking webhooks, round robin over the hotels, recorded as "channex_webhook". */
export function channexWebhooks(load: LoadApp, recorder: Recorder, hotels: readonly LoadHotel[]) {
  return async (n: number, due: number) => {
    const outcome = await load.channexWebhook(hotels[n % hotels.length]!).catch(() => "thrown");
    recorder.record("channex_webhook", due, outcome);
  };
}

/** The AI reads an AI app makes, round robin, with inputs for the hotel. */
export function aiMix(today: string) {
  const plus = (days: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return [
    {
      key: "bookings_search@2",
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

/**
 * Tool calls of the hotel person's `index`-th MCP connection, recorded under "ai:<action>" with
 * mcpOutcome's outcome. Timed from `due` when an open loop gives it.
 */
export function aiConnection(
  load: LoadApp,
  recorder: Recorder,
  hotel: LoadHotel,
  index: number,
  mix: ReturnType<typeof aiMix>,
) {
  const token = loadMcpToken(hotel, index);
  let n = 0;
  return async (due?: number) => {
    const { action, input } = mix[n++ % mix.length]!;
    const started = due ?? performance.now();
    try {
      const outcome = await load.mcpCall(token, action, input(hotel.propertyId), n);
      recorder.record(`ai:${action.name}`, started, outcome);
    } catch {
      recorder.record(`ai:${action.name}`, started, "thrown");
    }
  };
}

/**
 * An AI app's requests that aren't tool calls the limits count: `tools/list` and a tool name
 * vayada doesn't have, alternately (an agent looping on a wrong name). Each one still costs the
 * connection check and the person's access; only the per-grant 120 a minute bounds them.
 * Recorded under "ai_probe:<kind>".
 */
export function aiProbe(load: LoadApp, recorder: Recorder, hotel: LoadHotel, index: number) {
  const token = loadMcpToken(hotel, index);
  let n = 0;
  return async () => {
    const list = n % 2 === 0;
    const message = list
      ? { id: ++n, method: "tools/list" }
      : { id: ++n, method: "tools/call", params: { name: "bookings_export_all", arguments: {} } };
    const started = performance.now();
    const outcome = await load.mcpRequest(token, message).catch(() => "thrown");
    recorder.record(`ai_probe:${list ? "tools_list" : "unknown_tool"}`, started, outcome);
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

/** Spreads AI connections' start times over their interval (golden-ratio steps). */
export const spread = (i: number) => (i * 0.618_034) % 1;
/** MCP connections per person in the "at their limits" traffic. */
export const CONNECTIONS_AT_LIMIT = 3;

export type Traffic = {
  seconds: number;
  today: string;
  /** Normal pages, Channex webhooks and Inbox AI buttons a second. */
  normalRate: number;
  webhookRate: number;
  inboxRate: number;
  /** The first `aiHotelCount` hotels' people each have CONNECTIONS_AT_LIMIT AI apps calling. */
  aiHotelCount: number;
  /** Calls a second of each AI app (30 a minute is its limit). */
  aiPerSecond: number;
  /** Which hotels the AI apps use: from `aiHotelOffset` on. */
  aiHotelOffset?: number;
  /** Spread over their interval, or every app's first call at the same moment (a burst). */
  aiStart: "spread" | "together";
  /** Shifts the spread by part of an interval: the second task gets the other half of each app. */
  aiPhaseShift?: number;
};

/** A task's share of the traffic; both tasks of a rolling deploy run it. */
export function taskTraffic(
  load: LoadApp,
  recorder: Recorder,
  hotels: readonly LoadHotel[],
  traffic: Traffic,
): Promise<void>[] {
  const { seconds, today } = traffic;
  const mix = aiMix(today);
  const offset = traffic.aiHotelOffset ?? 0;
  const skipped = (name: string) => () => recorder.record(name, performance.now(), "skipped");
  return [
    openLoop(traffic.normalRate, seconds, normalPages(load, recorder, hotels, today), {
      onSkip: skipped("normal_pages"),
    }),
    openLoop(traffic.webhookRate, seconds, channexWebhooks(load, recorder, hotels), {
      onSkip: skipped("channex_webhook"),
    }),
    openLoop(traffic.inboxRate, seconds, async (n, due) => {
      try {
        await load.inboxAiButton(hotels[n % hotels.length]!, 5_000 + (n % 4) * 5_000);
        recorder.record("inbox_ai_button", due, "ok");
      } catch {
        recorder.record("inbox_ai_button", due, "error");
      }
    }),
    ...hotels.slice(offset, offset + traffic.aiHotelCount).flatMap((hotel, h) =>
      Array.from({ length: CONNECTIONS_AT_LIMIT }, (_, c) => {
        const call = aiConnection(load, recorder, hotel, c, mix);
        const phase =
          traffic.aiStart === "together"
            ? 0
            : (spread(h * CONNECTIONS_AT_LIMIT + c) + (traffic.aiPhaseShift ?? 0)) % 1;
        return openLoop(traffic.aiPerSecond, seconds, (_n, due) => call(due), { phase });
      }),
    ),
  ];
}

/** The task's pool peaks alone, for the second task (it has no sampling connection). */
export function startPoolSampler(
  snapshot: () => { totalConnections: number; waitingRequests: number },
) {
  const peaks = { poolConnections: 0, poolWaiting: 0, waitingSeconds: 0 };
  let waitingTicks = 0;
  const timer = setInterval(() => {
    const s = snapshot();
    if (s.waitingRequests > 0) waitingTicks += 1;
    peaks.poolConnections = Math.max(peaks.poolConnections, s.totalConnections);
    peaks.poolWaiting = Math.max(peaks.poolWaiting, s.waitingRequests);
  }, 100);
  return () => {
    clearInterval(timer);
    return { ...peaks, waitingSeconds: Math.round(waitingTicks / 10) };
  };
}
