// A second next-api task for the load test's rolling-deploy run (VAY-2510 PR2): its own pools and
// AI limits on the same test database, and its share of the traffic (the load balancer splits it
// between the two tasks). Started by aiLoad.test.ts as `node --import tsx loadTaskCli.ts`, with
// the world in AI_LOAD_WORLD and its traffic in AI_LOAD_TRAFFIC; prints its summary as JSON.
import { readFile } from "node:fs/promises";

import pg from "pg";

import { installPostgresPoolRuntime } from "../../platform/postgresRuntime.js";
import {
  buildLoadApp,
  loadSettingsFromEnv,
  Recorder,
  startPoolSampler,
  summarize,
  taskTraffic,
  type Traffic,
} from "./loadTask.js";
import { assertLocalTestDatabase, type LoadHotel } from "./loadWorld.js";

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

async function main() {
  const connectionString = env("TEST_DATABASE_URL");
  assertLocalTestDatabase(connectionString);
  const runtime = installPostgresPoolRuntime(pg);
  const hotels = JSON.parse(await readFile(env("AI_LOAD_WORLD"), "utf8")) as LoadHotel[];
  const traffic = JSON.parse(env("AI_LOAD_TRAFFIC")) as Traffic;
  const load = await buildLoadApp({ connectionString, hotels, ...loadSettingsFromEnv() });
  const recorder = new Recorder();
  const stop = startPoolSampler(() => runtime.snapshot());
  await Promise.all(taskTraffic(load, recorder, hotels, traffic));
  const peaks = stop();
  process.stdout.write(`${JSON.stringify({ peaks, routes: summarize(recorder.samples) })}\n`);
  await load.close();
  await runtime.close();
}

main().catch((error: unknown) => {
  process.stderr.write(`load task failed: ${String(error)}\n`);
  process.exit(1);
});
