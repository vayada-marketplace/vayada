// The AI load test (VAY-2510 PR2, decision 206). Runs only with AI_LOAD_TEST=1 and a local
// `_test` database, on the cloud worker: never against production, never with real data. AI apps
// call POST /mcp as production wires it (connection check, staff's switch, the person's rights,
// the AI limits, the action log); only the token check is the test's own.
//
//   S0 the normal traffic alone (the baseline): PMS pages, Channex webhooks, Inbox AI buttons
//   S1 plus 60 AI apps in 20 accounts, each at its 30 calls a minute (over the MCP cap)
//   S2 plus 10 AI apps that ignore the limits, 4 calls at a time each
//   S3 price reads and why_not_bookable on one hotel while it publishes new prices back to back
//   S4a the normal traffic split over this task and a second next-api process (a rolling deploy)
//   S4 S4a plus S1's AI apps, split over the two tasks
//   S5 S1's AI apps all making their first call at the same moment (a burst), 30 s
//
// The checks (VAY-2510 acceptance: with the cap reached, booking and webhook routes keep
// answering normally): the PMS pages and the Channex webhook never fail in any run, and their p95
// stays within max(+25%, +20 ms) of S0 in S1, S3 and S5, and of S4a in both tasks of S4 (two
// processes on one machine are slower without AI too). S2's p95 is reported only (decision 226):
// it measures a flood of requests the limits already refuse in about 1 ms, which costs CPU rather
// than database work; a rate limit in front of mcp.vayada.com stops that. AI calls get answers or
// the limits' refusals, never an error, and the limits both serve and refuse; price saves never
// fail; each task stays within its pool budget. The guest booking page's checkout is not in this
// test (it needs a published booking page): it uses the same general pool. The report goes to
// AI_LOAD_REPORT (Markdown and JSON) and stdout.
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_AI_LIMITS } from "../limits/index.js";
import { installPostgresPoolRuntime } from "../../platform/postgresRuntime.js";
import {
  aiConnection,
  aiMix,
  aiProbe,
  buildLoadApp,
  CONNECTIONS_AT_LIMIT,
  loadSettingsFromEnv,
  closedLoop,
  openLoop,
  Recorder,
  spread,
  startSamplers,
  summarize,
  taskTraffic,
  type LoadApp,
  type Traffic,
} from "./loadTask.js";
import {
  assertLocalTestDatabase,
  publishPrices,
  seedLoadWorld,
  type LoadWorld,
} from "./loadWorld.js";

const url = process.env["TEST_DATABASE_URL"];
const enabled = process.env["AI_LOAD_TEST"] === "1" && !!url;
const SECONDS = Number(process.env["AI_LOAD_SECONDS"] ?? 120);
const BURST_SECONDS = Math.min(30, SECONDS);
const HOTELS = Number(process.env["AI_LOAD_HOTELS"] ?? 40);
const BOOKINGS = Number(process.env["AI_LOAD_BOOKINGS"] ?? 300);
const NORMAL_RATE = Number(process.env["AI_LOAD_NORMAL_RATE"] ?? 15);
const WEBHOOK_RATE = 2;
const INBOX_RATE = 0.5;
const REPORT = process.env["AI_LOAD_REPORT"] ?? "/tmp/ai-load-report";
const TODAY = "2026-12-14";
const AT_LIMIT = DEFAULT_AI_LIMITS.perConnectionPerMinute / 60;
/** One task's database connections (engineering/next-api-database-pooling.md). */
const TASK_BUDGET = 19;
/** The test's own sampling pool. */
const ADMIN_CONNECTIONS = 4;
const here = dirname(fileURLToPath(import.meta.url));

type Peaks = Awaited<ReturnType<ReturnType<typeof startSamplers>>>;
type SecondTask = {
  exitCode: number;
  peaks?: { poolConnections: number; poolWaiting: number; waitingSeconds: number };
  routes?: ReturnType<typeof summarize>;
  output?: string;
};
type Scenario = {
  name: string;
  routes: ReturnType<typeof summarize>;
  peaks: Peaks;
  /** The most AI reads that held a slot at once (the cap is DEFAULT_AI_LIMITS.inFlight). */
  aiSlotsPeak: number;
  /** The most /mcp requests working at once (the cap is DEFAULT_AI_LIMITS.mcpInFlight). */
  mcpRequestsPeak: number;
  second?: SecondTask;
};

const full: Traffic = {
  seconds: SECONDS,
  today: TODAY,
  normalRate: NORMAL_RATE,
  webhookRate: WEBHOOK_RATE,
  inboxRate: INBOX_RATE,
  aiHotelCount: 0,
  aiPerSecond: AT_LIMIT,
  aiStart: "spread",
};

describe.skipIf(!enabled)("AI load test (VAY-2510)", () => {
  let admin: pg.Pool;
  let runtime: ReturnType<typeof installPostgresPoolRuntime>;
  let world: LoadWorld;
  let load: LoadApp;
  const scenarios: Scenario[] = [];

  beforeAll(async () => {
    assertLocalTestDatabase(url!);
    // S1 and S4 use hotels 0-19, S2 and S5 hotels 20-39: with fewer, a run has no AI apps.
    if (HOTELS < 40) throw new Error(`AI_LOAD_HOTELS must be 40 or more, not ${HOTELS}`);
    // Made before the pool runtime: the test's own sampling connections stay out of its pools.
    admin = new pg.Pool({ connectionString: url, max: ADMIN_CONNECTIONS });
    world = await seedLoadWorld(admin, { hotels: HOTELS, bookings: BOOKINGS, today: TODAY });
    // AI apps are switched off by migration 0559: on for this test database only.
    await admin.query(
      "UPDATE platform.ai_switches SET state = 'on' WHERE surface = 'mcp' AND organization_id IS NULL",
    );
    // Planner statistics for the seeded rows, as a production database has them.
    await admin.query("ANALYZE");
    runtime = installPostgresPoolRuntime(pg);
    load = await buildLoadApp({
      connectionString: url!,
      hotels: world.hotels,
      ...loadSettingsFromEnv(),
    });
  }, 900_000);

  afterAll(async () => {
    await load?.close();
    await runtime?.close();
    await admin?.end();
  });

  async function scenario(name: string, run: (recorder: Recorder) => Promise<unknown>) {
    // The minute limits count per clock minute: start each run in a fresh one, so no run
    // inherits the calls of the one before (a burst refused by S4's full minute, say).
    await new Promise((resolve) => setTimeout(resolve, 61_000 - (Date.now() % 60_000)));
    const recorder = new Recorder();
    // Progress on stderr, so a stalled run shows where it stopped.
    process.stderr.write(`[ai-load] ${new Date().toISOString()} ${name}: started\n`);
    load.startAiSlotPeak();
    const stop = startSamplers(admin, () => runtime.snapshot());
    const result = await run(recorder);
    const peaks = await stop();
    const aiSlotsPeak = load.aiSlotPeak();
    const mcpRequestsPeak = load.mcpRequestPeak();
    const second =
      result && typeof result === "object" && "exitCode" in result
        ? (result as SecondTask)
        : undefined;
    scenarios.push({
      name,
      routes: summarize(recorder.samples),
      peaks,
      aiSlotsPeak,
      mcpRequestsPeak,
      ...(second ? { second } : {}),
    });
    process.stderr.write(
      `[ai-load] ${new Date().toISOString()} ${name}: done, ${recorder.samples.length} samples, ` +
        `event loop max ${peaks.eventLoopDelayMaxMs} ms\n`,
    );
    // Let pools settle between runs.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }

  /** Starts the second task of a rolling deploy, with `traffic` as its share. */
  async function startSecondTask(
    traffic: Traffic,
  ): Promise<{ finished: () => Promise<SecondTask>; kill: () => void }> {
    const worldFile = join(REPORT, "world.json");
    await mkdir(REPORT, { recursive: true });
    await writeFile(worldFile, JSON.stringify(world.hotels));
    const child = spawn(process.execPath, ["--import", "tsx", join(here, "loadTaskCli.ts")], {
      env: { ...process.env, AI_LOAD_WORLD: worldFile, AI_LOAD_TRAFFIC: JSON.stringify(traffic) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    // 'close', not 'exit': the last line of stdout may still be on its way at 'exit'.
    const closed = new Promise<number>((resolve) =>
      child.on("close", (code) => resolve(code ?? 1)),
    );
    // A second task that doesn't finish its run in time is killed, not waited for.
    const kill = setTimeout(() => child.kill("SIGKILL"), (traffic.seconds + 120) * 1000);
    return {
      finished: async () => {
        const exitCode = await closed;
        clearTimeout(kill);
        try {
          return { exitCode, ...JSON.parse(output.trim().split("\n").pop() ?? "{}") };
        } catch {
          return { exitCode, output: output.slice(-2_000) };
        }
      },
      // When this task's own run fails: the second task must not outlive the test.
      kill: () => {
        clearTimeout(kill);
        child.kill("SIGKILL");
      },
    };
  }

  it("runs S0-S5 and every check passes", async () => {
    const traffic = (recorder: Recorder, overrides: Partial<Traffic> = {}) =>
      Promise.all(taskTraffic(load, recorder, world.hotels, { ...full, ...overrides }));

    // Warm-up, not measured: the first queries and the JIT would otherwise slow S0 alone.
    await Promise.all(taskTraffic(load, new Recorder(), world.hotels, { ...full, seconds: 20 }));

    await scenario("S0 baseline", (r) => traffic(r));

    await scenario("S1 AI apps at their limits", (r) => traffic(r, { aiHotelCount: 20 }));

    // Connections 3 and 4: S5's first calls use 0-2 of the same hotels, which stay unused.
    await scenario("S2 AI apps ignoring the limits", (r) =>
      Promise.all([
        traffic(r),
        ...world.hotels.slice(20, 30).flatMap((hotel) => {
          const call = aiConnection(load, r, hotel, CONNECTIONS_AT_LIMIT, aiMix(TODAY));
          const probe = aiProbe(load, r, hotel, CONNECTIONS_AT_LIMIT + 1);
          return [closedLoop(4, SECONDS, () => call()), closedLoop(2, SECONDS, probe)];
        }),
      ]),
    );

    const hot = world.hotels[0]!;
    await scenario("S3 price reads during price saves", async (r) => {
      let revision = 1;
      const priceMix = aiMix(TODAY).filter((entry) =>
        ["pricing_get", "why_not_bookable"].includes(entry.action.name),
      );
      await Promise.all([
        traffic(r),
        // The hotel publishes new prices back to back: the writes that take its inventory lock.
        closedLoop(1, SECONDS, async () => {
          const started = performance.now();
          try {
            revision = await publishPrices(
              load.pool,
              hot,
              world.terms.get(hot.propertyId)!,
              revision,
              String(10_000 + (revision % 50) * 100),
            );
            r.record("price_save", started, "ok");
          } catch (error) {
            r.record(
              "price_save",
              started,
              `error:${(error as { code?: string }).code ?? "unknown"}`,
            );
          }
        }),
        ...[0, 1, 2, 3, 4, 5].map((i) => {
          const call = aiConnection(load, r, hot, i, priceMix);
          return openLoop(AT_LIMIT, SECONDS, (_n, due) => call(due), { phase: spread(i) });
        }),
        closedLoop(3, SECONDS, aiConnection(load, r, hot, 6, priceMix)),
      ]);
    });

    // The load balancer splits the traffic: half to each task, each AI app's calls alternating.
    const half: Partial<Traffic> = {
      normalRate: NORMAL_RATE / 2,
      webhookRate: WEBHOOK_RATE / 2,
      inboxRate: INBOX_RATE / 2,
      aiHotelCount: 20,
      aiPerSecond: AT_LIMIT / 2,
    };
    const deploy = (shares: Partial<Traffic>) => async (r: Recorder) => {
      const second = await startSecondTask({ ...full, ...shares, aiPhaseShift: 0.5 });
      try {
        await traffic(r, shares);
      } catch (error) {
        second.kill();
        throw error;
      }
      return second.finished();
    };
    await scenario("S4a two tasks, no AI (deploy baseline)", deploy({ ...half, aiHotelCount: 0 }));
    await scenario("S4 two tasks (rolling deploy)", deploy(half));

    // Hotels 20-39's connections 0-2, which no run used before: each first call reads its
    // connection's day count from the action log.
    await scenario("S5 AI apps' first calls at once (burst)", (r) =>
      traffic(r, {
        seconds: BURST_SECONDS,
        aiHotelCount: 20,
        aiHotelOffset: 20,
        aiStart: "together",
      }),
    );

    const checks = verdicts(scenarios);
    await mkdir(REPORT, { recursive: true });
    await writeFile(
      join(REPORT, "ai-load-report.json"),
      JSON.stringify({ scenarios, checks }, null, 2),
    );
    const tried = loadSettingsFromEnv();
    const markdown = toMarkdown(
      scenarios,
      checks,
      Object.keys(tried.limits).length || tried.requestsPerMinute
        ? `Tried instead of production's defaults: ${JSON.stringify(tried)}.`
        : "Production's default limits.",
    );
    await writeFile(join(REPORT, "ai-load-report.md"), markdown);
    process.stdout.write(`\n${markdown}\n`);
    expect(scenarios.map((s) => s.name.split(" ")[0])).toEqual([
      "S0",
      "S1",
      "S2",
      "S3",
      "S4a",
      "S4",
      "S5",
    ]);
    expect(
      checks.filter((c) => !c.pass && !c.reportOnly).map((c) => `${c.check}: ${c.detail}`),
    ).toEqual([]);
  }, 3_600_000);
});

const NORMAL = ["bookings_list", "calendar", "prices_tab"];
/** The routes the acceptance names: bookings (the PMS list) and a webhook (Channex). */
const MUST_ANSWER = [...NORMAL, "channex_webhook"];
const AI_ANSWERS = new Set(["ok", "busy", "rate_limited", "grant_limited"]);
/** A tool list, the SDK's "not found" for an unknown tool (either era's form), or HTTP 429. */
const PROBE_ANSWERS = new Set(["ok", "not_found", "rpc_-32602", "grant_limited", "busy"]);

type Routes = ReturnType<typeof summarize>;
/** `reportOnly`: shown in the report, never fails the run (S2's p95, decision 226). */
type Check = { check: string; pass: boolean; detail: string; reportOnly?: boolean };

const failures = (route: Routes[string] | undefined, good: string) =>
  Object.entries(route?.outcomes ?? {})
    .filter(([outcome]) => outcome !== good)
    .reduce((sum, [, count]) => sum + count, 0);

function answered(name: string, routes: Routes, checks: Check[]) {
  for (const route of MUST_ANSWER) {
    const failed = failures(routes[route], "200");
    const skipped = route === "channex_webhook" ? 0 : (routes["normal_pages"]?.count ?? 0);
    checks.push({
      check: `${name}: ${route} always answers 200`,
      pass: (routes[route]?.count ?? 0) > 0 && failed === 0 && skipped === 0,
      detail: `${routes[route]?.count ?? 0} calls, ${failed} not 200, ${skipped} not sent in time`,
    });
  }
  const bad = Object.entries(routes)
    .filter(([route]) => route.startsWith("ai:"))
    .flatMap(([route, r]) =>
      Object.entries(r.outcomes)
        .filter(([outcome]) => !AI_ANSWERS.has(outcome))
        .map(([outcome, count]) => `${route} ${outcome}×${count}`),
    );
  checks.push({
    check: `${name}: AI calls get an answer or the limits' refusal, never an error`,
    pass: bad.length === 0,
    detail: bad.join(", ") || "none",
  });
}

function fast(
  name: string,
  routes: Routes,
  baseline: Routes,
  checks: Check[],
  baselineName = "S0",
  reportOnly = false,
) {
  for (const route of MUST_ANSWER) {
    const base = baseline[route]?.p95 ?? 0;
    const now = routes[route]?.p95 ?? Number.POSITIVE_INFINITY;
    const b = baselineName;
    checks.push({
      check: `${name}: ${route} p95 at most max(${b} +25%, ${b} +20 ms)`,
      pass: now <= Math.max(base * 1.25, base + 20),
      detail: `${now} ms vs ${base} ms`,
      ...(reportOnly ? { reportOnly } : {}),
    });
  }
}

/** How many AI calls of a run got `outcome`. */
const aiOutcomes = (routes: Routes, outcome: string) =>
  Object.entries(routes)
    .filter(([route]) => route.startsWith("ai:"))
    .reduce((sum, [, r]) => sum + (r.outcomes[outcome] ?? 0), 0);

function verdicts(scenarios: Scenario[]): Check[] {
  const run = (id: string) => scenarios.find((s) => s.name.split(" ")[0] === id)!;
  const [s0, s1, s2, s3, s4a, s4, s5] = ["S0", "S1", "S2", "S3", "S4a", "S4", "S5"].map(run) as [
    Scenario,
    Scenario,
    Scenario,
    Scenario,
    Scenario,
    Scenario,
    Scenario,
  ];
  const checks: Check[] = [];
  for (const s of scenarios) {
    answered(s.name, s.routes, checks);
    checks.push({
      check: `${s.name}: the task stays within its ${TASK_BUDGET} database connections`,
      pass: s.peaks.poolConnections <= TASK_BUDGET,
      detail: `${s.peaks.poolConnections} at peak`,
    });
  }
  for (const s of [s1, s3, s5]) fast(s.name, s.routes, s0.routes, checks);
  // Reported only (decision 226): the pages must still always answer 200 (checked above).
  fast(s2.name, s2.routes, s0.routes, checks, "S0", true);

  // The limits must both serve and refuse: a run where nothing was refused proves nothing.
  const expectOutcome = (s: Scenario, outcome: string, what: string) => {
    const count = aiOutcomes(s.routes, outcome);
    checks.push({ check: `${s.name}: ${what}`, pass: count > 0, detail: `${count} ${outcome}` });
  };
  expectOutcome(s1, "ok", "AI calls within the limits are served");
  expectOutcome(s1, "rate_limited", "the MCP calls-a-minute limit refuses the calls over it");
  expectOutcome(s2, "ok", "AI calls within the limits are served");
  expectOutcome(s2, "rate_limited", "calls over a connection's 30 a minute are refused");
  expectOutcome(s2, "grant_limited", "requests over a grant's minute limit are refused (HTTP 429)");
  expectOutcome(s5, "ok", "first calls at once are served");
  checks.push({
    check: `S5: the cap of ${DEFAULT_AI_LIMITS.inFlight} AI reads at once is reached`,
    pass: s5.aiSlotsPeak === DEFAULT_AI_LIMITS.inFlight,
    detail: `${s5.aiSlotsPeak} at peak`,
  });
  checks.push({
    check: `S5: the cap of ${DEFAULT_AI_LIMITS.mcpInFlight} /mcp requests working at once is reached, never passed`,
    pass: s5.mcpRequestsPeak === DEFAULT_AI_LIMITS.mcpInFlight,
    detail: `${s5.mcpRequestsPeak} at peak`,
  });
  const probes = Object.entries(s2.routes).filter(([route]) => route.startsWith("ai_probe:"));
  const badProbes = probes.flatMap(([route, r]) =>
    Object.entries(r.outcomes)
      .filter(([outcome]) => !PROBE_ANSWERS.has(outcome))
      .map(([outcome, count]) => `${route} ${outcome}×${count}`),
  );
  checks.push({
    check: "S2: tool lists and unknown tool names get answers, never an error",
    pass: probes.length === 2 && badProbes.length === 0,
    detail:
      probes.map(([route, r]) => `${route} ${r.count}`).join(", ") +
      (badProbes.length ? `; ${badProbes.join(", ")}` : ""),
  });

  const saves = s3.routes["price_save"];
  const failedSaves = failures(saves, "ok");
  checks.push({
    check: "S3: price saves never fail while AI reads prices",
    pass: !!saves && failedSaves === 0,
    detail: `${saves?.count ?? 0} saves, ${failedSaves} failed, p95 ${saves?.p95 ?? "-"} ms`,
  });

  for (const s of [s4a, s4]) {
    const id = s.name.split(" ")[0]!;
    const second = s.second;
    checks.push({
      check: `${id}: the second task ran to the end`,
      pass: second?.exitCode === 0 && !!second.routes,
      detail: `exit ${second?.exitCode ?? "-"}`,
    });
    if (second?.routes) answered(`${id} second task`, second.routes, checks);
    checks.push({
      check: `${id}: both tasks stay within ${2 * TASK_BUDGET} database connections (+${ADMIN_CONNECTIONS} of the test)`,
      pass:
        s.peaks.dbConnections <= 2 * TASK_BUDGET + ADMIN_CONNECTIONS &&
        (second?.peaks?.poolConnections ?? Number.POSITIVE_INFINITY) <= TASK_BUDGET,
      detail: `${s.peaks.dbConnections} at peak; second task's pool ${second?.peaks?.poolConnections ?? "-"}`,
    });
  }
  // Each task of S4 against the same task without AI.
  fast(s4.name, s4.routes, s4a.routes, checks, "S4a");
  if (s4.second?.routes && s4a.second?.routes)
    fast("S4 second task", s4.second.routes, s4a.second.routes, checks, "S4a");
  else
    checks.push({ check: "S4 second task: compared with S4a", pass: false, detail: "no routes" });
  return checks;
}

function routeTable(routes: Routes) {
  return [
    "| Route | Count | p50 | p95 | p99 | Outcomes |",
    "| --- | --- | --- | --- | --- | --- |",
    ...Object.entries(routes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([name, r]) =>
          `| ${name} | ${r.count} | ${r.p50} | ${r.p95} | ${r.p99} | ${Object.entries(r.outcomes)
            .map(([k, v]) => `${k} ${v}`)
            .join(", ")} |`,
      ),
  ];
}

function toMarkdown(scenarios: Scenario[], checks: Check[], limitsNote: string) {
  const lines = [
    `# AI load test (VAY-2510), ${SECONDS} s per run (S5 ${BURST_SECONDS} s), ${HOTELS} hotels`,
    "",
    `Normal traffic: PMS pages ${NORMAL_RATE}/s, Channex webhooks ${WEBHOOK_RATE}/s, Inbox AI ` +
      `buttons ${INBOX_RATE}/s. Latency counts from when a call was due. ${limitsNote}`,
    "",
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...checks.map(
      (c) =>
        `| ${c.check} | ${c.pass ? "pass" : c.reportOnly ? "over (reported only)" : "FAIL"} | ${c.detail} |`,
    ),
    "",
  ];
  for (const s of scenarios) {
    lines.push(
      `## ${s.name}`,
      "",
      `Peaks: task pool ${s.peaks.poolConnections} connections, ${s.peaks.poolWaiting} waiting; ` +
        `database ${s.peaks.dbConnections} connections, ${s.peaks.lockWaits} lock waits; ` +
        `callers waited for a connection in ${s.peaks.waitingSeconds} of ${s.peaks.runSeconds} s; ` +
        `${s.peaks.dbTransactionsPerSecond} database transactions a second; ` +
        `event loop p99 ${s.peaks.eventLoopDelayP99Ms} ms, max ${s.peaks.eventLoopDelayMaxMs} ms; ` +
        `AI reads at once at most ${s.aiSlotsPeak} of ${DEFAULT_AI_LIMITS.inFlight}, /mcp requests ` +
        `working at once at most ${s.mcpRequestsPeak} of ${DEFAULT_AI_LIMITS.mcpInFlight}.`,
      "",
      ...routeTable(s.routes),
      "",
    );
    if (s.second) {
      lines.push(
        `Second task: exit ${s.second.exitCode}` +
          (s.second.peaks
            ? `, pool ${s.second.peaks.poolConnections} connections, ${s.second.peaks.poolWaiting} waiting, ` +
              `callers waited in ${s.second.peaks.waitingSeconds} s.`
            : "."),
        "",
        ...(s.second.routes ? routeTable(s.second.routes) : ["```", s.second.output ?? "", "```"]),
        "",
      );
    }
  }
  return lines.join("\n");
}
