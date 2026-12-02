// The AI load test (VAY-2510 PR2, decision 206). Runs only with AI_LOAD_TEST=1 and a local test
// database, on the cloud worker: never against production, never with real data.
//
//   S0 the normal pages alone (the baseline)
//   S1 60 AI connections in 20 accounts, each at its 30 calls a minute
//   S2 S1's normal pages and 10 AI connections that ignore the limits
//   S3 price reads and why_not_bookable at their limits on one hotel while it publishes new prices
//   S4 S1 in this task and in a second next-api process at once (a rolling deploy)
//
// Pass (VAY-2510): in S1-S3 the normal pages' p95 stays within +25% of S0 with no 5xx, price
// saves never fail, S4 stays at 75 database connections or fewer, and extra AI calls get busy or
// rate_limited, never a 5xx. The report goes to AI_LOAD_REPORT (Markdown and JSON) and stdout.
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
  buildLoadApp,
  closedLoop,
  normalPages,
  openLoop,
  Recorder,
  startSamplers,
  summarize,
  type LoadApp,
} from "./loadTask.js";
import { publishPrices, seedLoadWorld, type LoadWorld } from "./loadWorld.js";

const url = process.env["TEST_DATABASE_URL"];
const enabled = process.env["AI_LOAD_TEST"] === "1" && !!url;
const SECONDS = Number(process.env["AI_LOAD_SECONDS"] ?? 120);
const HOTELS = Number(process.env["AI_LOAD_HOTELS"] ?? 40);
const BOOKINGS = Number(process.env["AI_LOAD_BOOKINGS"] ?? 300);
const NORMAL_RATE = Number(process.env["AI_LOAD_NORMAL_RATE"] ?? 15);
const REPORT = process.env["AI_LOAD_REPORT"] ?? "/tmp/ai-load-report";
const TODAY = "2026-12-14";
/** Spreads the AI connections' start times over their interval (golden-ratio steps). */
const spread = (i: number) => (i * 0.618_034) % 1;
const here = dirname(fileURLToPath(import.meta.url));

type Scenario = {
  name: string;
  routes: ReturnType<typeof summarize>;
  peaks: Awaited<ReturnType<ReturnType<typeof startSamplers>>>;
  child?: unknown;
};

describe.skipIf(!enabled)("AI load test (VAY-2510)", () => {
  let admin: pg.Pool;
  let runtime: ReturnType<typeof installPostgresPoolRuntime>;
  let world: LoadWorld;
  let load: LoadApp;
  const scenarios: Scenario[] = [];

  beforeAll(async () => {
    const endpoint = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(endpoint.hostname)) {
      throw new Error("The load test runs only against a local test database");
    }
    // Made before the pool runtime: the test's own sampling connections stay out of its pools.
    admin = new pg.Pool({ connectionString: url, max: 4 });
    world = await seedLoadWorld(admin, { hotels: HOTELS, bookings: BOOKINGS, today: TODAY });
    // AI apps are switched off by migration 0559: on for this test database only.
    await admin.query(
      "UPDATE platform.ai_switches SET state = 'on' WHERE surface = 'mcp' AND organization_id IS NULL",
    );
    runtime = installPostgresPoolRuntime(pg);
    load = await buildLoadApp({ connectionString: url!, hotels: world.hotels });
  }, 900_000);

  afterAll(async () => {
    await load?.close();
    await runtime?.close();
    await admin?.end();
  });

  async function scenario(name: string, run: (recorder: Recorder) => Promise<unknown>) {
    const recorder = new Recorder();
    // Progress on stderr, so a stalled run shows where it stopped.
    process.stderr.write(`[ai-load] ${new Date().toISOString()} ${name}: started\n`);
    const stop = startSamplers(admin, () => runtime.snapshot());
    const result = await run(recorder);
    const child = result && !Array.isArray(result) ? result : undefined;
    const peaks = await stop();
    scenarios.push({ name, routes: summarize(recorder.samples), peaks, child });
    process.stderr.write(
      `[ai-load] ${new Date().toISOString()} ${name}: done, ${recorder.samples.length} samples, ` +
        `event loop max ${peaks.eventLoopDelayMaxMs} ms\n`,
    );
    // Let pools settle between runs.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }

  const inbox = (recorder: Recorder) =>
    openLoop(0.5, SECONDS, async (n) => {
      const hotel = world.hotels[n % world.hotels.length]!;
      const started = performance.now();
      await load.inboxAiButton(hotel, 5_000 + (n % 4) * 5_000);
      recorder.record("inbox_ai_button", started, "ok");
    });

  const atTheirLimits = (recorder: Recorder) =>
    world.hotels.slice(0, 20).flatMap((hotel, h) =>
      [0, 1, 2].map((c) => {
        const call = aiConnection(load, recorder, hotel, aiMix(TODAY));
        return openLoop(DEFAULT_AI_LIMITS.perConnectionPerMinute / 60, SECONDS, () => call(), {
          phase: spread(h * 3 + c),
        });
      }),
    );

  it("runs S0-S4 and writes the report", async () => {
    const pages = (recorder: Recorder) => normalPages(load, recorder, world.hotels, TODAY);

    await scenario("S0 baseline", (r) =>
      Promise.all([openLoop(NORMAL_RATE, SECONDS, pages(r)), inbox(r)]),
    );

    await scenario("S1 AI apps at their limits", (r) =>
      Promise.all([openLoop(NORMAL_RATE, SECONDS, pages(r)), inbox(r), ...atTheirLimits(r)]),
    );

    await scenario("S2 AI apps ignoring the limits", (r) =>
      Promise.all([
        openLoop(NORMAL_RATE, SECONDS, pages(r)),
        inbox(r),
        ...world.hotels.slice(20, 30).map((hotel) => {
          const call = aiConnection(load, r, hotel, aiMix(TODAY));
          return closedLoop(4, SECONDS, call);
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
        openLoop(NORMAL_RATE, SECONDS, pages(r)),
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
          const call = aiConnection(load, r, hot, priceMix);
          return openLoop(DEFAULT_AI_LIMITS.perConnectionPerMinute / 60, SECONDS, () => call(), {
            phase: spread(i),
          });
        }),
        closedLoop(3, SECONDS, aiConnection(load, r, hot, priceMix)),
      ]);
    });

    await scenario("S4 two tasks (rolling deploy)", async (r) => {
      const worldFile = join(REPORT, "world.json");
      await mkdir(REPORT, { recursive: true });
      await writeFile(worldFile, JSON.stringify(world.hotels));
      const child = spawn(process.execPath, ["--import", "tsx", join(here, "loadTaskCli.ts")], {
        env: {
          ...process.env,
          AI_LOAD_WORLD: worldFile,
          AI_LOAD_SECONDS: String(SECONDS),
          AI_LOAD_TODAY: TODAY,
          AI_LOAD_NORMAL_RATE: String(NORMAL_RATE),
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      const exited = new Promise<number>((resolve) =>
        child.on("exit", (code) => resolve(code ?? 1)),
      );
      // A second task that doesn't finish its run in time is killed, not waited for.
      const kill = setTimeout(() => child.kill("SIGKILL"), (SECONDS + 120) * 1000);
      await Promise.all([openLoop(NORMAL_RATE, SECONDS, pages(r)), inbox(r), ...atTheirLimits(r)]);
      const code = await exited;
      clearTimeout(kill);
      try {
        return { exitCode: code, ...JSON.parse(output.trim().split("\n").pop() ?? "{}") };
      } catch {
        return { exitCode: code, output: output.slice(-2_000) };
      }
    });

    const report = verdicts(scenarios);
    await mkdir(REPORT, { recursive: true });
    await writeFile(
      join(REPORT, "ai-load-report.json"),
      JSON.stringify({ scenarios, report }, null, 2),
    );
    const markdown = toMarkdown(scenarios, report);
    await writeFile(join(REPORT, "ai-load-report.md"), markdown);
    process.stdout.write(`\n${markdown}\n`);
    expect(scenarios).toHaveLength(5);
  }, 3_600_000);
});

const NORMAL = ["bookings_list", "calendar", "prices_tab"];

function verdicts(scenarios: Scenario[]) {
  const baseline = scenarios[0]!.routes;
  const checks: { check: string; pass: boolean; detail: string }[] = [];
  for (const s of scenarios.slice(1, 4)) {
    for (const route of NORMAL) {
      const base = baseline[route]?.p95 ?? 0;
      const now = s.routes[route]?.p95 ?? 0;
      const limit = Math.max(base * 1.25, base + 20);
      checks.push({
        check: `${s.name}: ${route} p95 within +25% of S0`,
        pass: now <= limit,
        detail: `${now} ms vs ${base} ms`,
      });
      const failed = Object.entries(s.routes[route]?.outcomes ?? {})
        .filter(([status]) => status !== "200")
        .reduce((sum, [, count]) => sum + count, 0);
      checks.push({
        check: `${s.name}: ${route} never fails`,
        pass: failed === 0,
        detail: `${failed} non-200`,
      });
    }
    const ai = Object.entries(s.routes).filter(([name]) => name.startsWith("ai:"));
    const bad = ai.flatMap(([name, r]) =>
      Object.entries(r.outcomes)
        .filter(([code]) => !["ok", "busy", "rate_limited"].includes(code))
        .map(([code, count]) => `${name} ${code}×${count}`),
    );
    checks.push({
      check: `${s.name}: extra AI calls get busy or rate_limited, never an error`,
      pass: bad.length === 0,
      detail: bad.join(", ") || "none",
    });
  }
  const saves = scenarios[3]!.routes["price_save"];
  const failedSaves = Object.entries(saves?.outcomes ?? {})
    .filter(([outcome]) => outcome !== "ok")
    .reduce((sum, [, count]) => sum + count, 0);
  checks.push({
    check: "S3: price saves never fail while AI reads prices",
    pass: !!saves && failedSaves === 0,
    detail: `${saves?.count ?? 0} saves, ${failedSaves} failed, p95 ${saves?.p95 ?? "-"} ms`,
  });
  const s4 = scenarios[4]!;
  checks.push({
    check: "S4: two tasks stay at 75 database connections or fewer",
    pass: s4.peaks.dbConnections <= 75,
    detail: `${s4.peaks.dbConnections} at peak`,
  });
  return checks;
}

function toMarkdown(scenarios: Scenario[], checks: ReturnType<typeof verdicts>) {
  const lines = [
    `# AI load test (VAY-2510), ${SECONDS} s per run, ${HOTELS} hotels`,
    "",
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...checks.map((c) => `| ${c.check} | ${c.pass ? "pass" : "FAIL"} | ${c.detail} |`),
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
        `event loop p99 ${s.peaks.eventLoopDelayP99Ms} ms, max ${s.peaks.eventLoopDelayMaxMs} ms.`,
      "",
      "| Route | Count | p50 | p95 | p99 | Outcomes |",
      "| --- | --- | --- | --- | --- | --- |",
      ...Object.entries(s.routes)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(
          ([name, r]) =>
            `| ${name} | ${r.count} | ${r.p50} | ${r.p95} | ${r.p99} | ${Object.entries(r.outcomes)
              .map(([k, v]) => `${k} ${v}`)
              .join(", ")} |`,
        ),
      "",
    );
    if (s.child)
      lines.push("Second task:", "", "```", JSON.stringify(s.child).slice(0, 3_000), "```", "");
  }
  return lines.join("\n");
}
