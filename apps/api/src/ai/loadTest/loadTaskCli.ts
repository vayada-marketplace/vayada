// A second next-api task for the load test's rolling-deploy run (VAY-2510 PR2): its own pools and
// AI limits on the same test database, running the normal pages and AI apps at their limits.
// Started by aiLoad.test.ts as `node --import tsx loadTaskCli.ts`; prints its summary as JSON.
import { readFile } from "node:fs/promises";

import pg from "pg";

import { installPostgresPoolRuntime } from "../../platform/postgresRuntime.js";
import {
  aiConnection,
  aiMix,
  buildLoadApp,
  normalPages,
  openLoop,
  Recorder,
  summarize,
} from "./loadTask.js";
import type { LoadHotel } from "./loadWorld.js";

const runtime = installPostgresPoolRuntime(pg);
const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

async function main() {
  const hotels = JSON.parse(await readFile(env("AI_LOAD_WORLD"), "utf8")) as LoadHotel[];
  const seconds = Number(env("AI_LOAD_SECONDS"));
  const today = env("AI_LOAD_TODAY");
  const normalRate = Number(env("AI_LOAD_NORMAL_RATE"));
  const load = await buildLoadApp({ connectionString: env("TEST_DATABASE_URL"), hotels });
  const recorder = new Recorder();
  let peakConnections = 0;
  const sampler = setInterval(() => {
    peakConnections = Math.max(peakConnections, runtime.snapshot().totalConnections);
  }, 100);
  const mix = aiMix(today);
  await Promise.all([
    openLoop(normalRate, seconds, normalPages(load, recorder, hotels, today)),
    ...hotels.slice(0, 20).flatMap((hotel, h) =>
      [0, 1, 2].map((c) => {
        const call = aiConnection(load, recorder, hotel, mix);
        // The same start spread as the first task (aiLoad.test.ts).
        return openLoop(0.5, seconds, () => call(), { phase: ((h * 3 + c) * 0.618_034) % 1 });
      }),
    ),
  ]);
  clearInterval(sampler);
  process.stdout.write(
    `${JSON.stringify({ peakPoolConnections: peakConnections, routes: summarize(recorder.samples) })}\n`,
  );
  await load.close();
  await runtime.close();
}

main().catch((error: unknown) => {
  process.stderr.write(`load task failed: ${String(error)}\n`);
  process.exit(1);
});
