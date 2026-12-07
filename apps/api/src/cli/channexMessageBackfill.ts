#!/usr/bin/env node
import pg from "pg";

import {
  applyChannexMessageBackfill,
  ChannexMessageBackfillRefusal,
  parseChannexMessageBackfillArgs,
  planChannexMessageBackfill,
  summarizeChannexMessageBackfillPlan,
} from "../jobs/channexMessageBackfill.js";

// VAY-2605 (decision 264): import the older Booking.com and Airbnb conversations of current and
// upcoming stays into the PMS Inbox, as read. Without --apply it is a dry run: it reads Channex and
// the database only and prints the plan and its SHA-256. With --apply <plan sha256> it re-plans and
// refuses unless the SHA is the same. It runs as the next-api runtime login, like the webhook
// import, and only reads from Channex. Output holds counts only: no names or message text.
// Exit codes: 0 done, 64 refused, 1 failed.
const RUNTIME_LOGIN = "vayada_next_api_runtime";
const CHANNEX_HOSTS = new Set(["https://app.channex.io", "https://staging.channex.io"]);

const print = (line: Record<string, unknown>, stream: NodeJS.WriteStream = process.stdout) =>
  stream.write(`${JSON.stringify(line)}\n`);

async function main(): Promise<number> {
  const args = parseChannexMessageBackfillArgs(process.argv.slice(2));
  const databaseUrl = process.env["TARGET_DATABASE_URL"];
  const apiKey = process.env["CHANNEX_API_KEY"];
  const apiBaseUrl = (process.env["CHANNEX_API_BASE_URL"] ?? "").replace(/\/+$/, "");
  if (!databaseUrl || !apiKey) throw new ChannexMessageBackfillRefusal("environment_missing");
  if (!CHANNEX_HOSTS.has(apiBaseUrl))
    throw new ChannexMessageBackfillRefusal("channex_base_url_not_allowed");

  const source = { apiBaseUrl, apiKey, pauseMs: 300 };
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  try {
    const login = await pool.query<{ login: string }>("SELECT current_user AS login");
    if (login.rows[0]?.login !== RUNTIME_LOGIN)
      throw new ChannexMessageBackfillRefusal("runtime_login_required");
    if (args.applyPlanSha256 === null) {
      const plan = await planChannexMessageBackfill({ pool, source, ...args });
      print({
        planSha256: plan.planSha256,
        applied: false,
        approvalRef: args.approvalRef,
        plan: summarizeChannexMessageBackfillPlan(plan),
      });
      return 0;
    }
    const result = await applyChannexMessageBackfill({
      pool,
      source,
      propertyIds: args.propertyIds,
      departingFrom: args.departingFrom,
      planSha256: args.applyPlanSha256,
      // One line per conversation (the last 8 characters of its Channex id), so a stopped run
      // shows how far it got.
      onProgress: (progress) => print({ progress }),
    });
    print({
      planSha256: args.applyPlanSha256,
      applied: true,
      approvalRef: args.approvalRef,
      result,
    });
    process.stdout.write(
      `CHANNEX_MESSAGE_BACKFILL_COMPLETE planSha256=${args.applyPlanSha256}` +
        ` threadsCreated=${result.threadsCreated} threadsExtended=${result.threadsExtended}` +
        ` messagesInserted=${result.messagesInserted} duplicates=${result.duplicates}\n`,
    );
    return 0;
  } finally {
    await pool.end();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof ChannexMessageBackfillRefusal) {
    print({ status: "REFUSED", code: error.code, ref: error.ref }, process.stderr);
    process.exitCode = 64;
  } else {
    // Error names and codes only: database and provider messages can carry guest data.
    const code = (error as { code?: unknown } | null)?.code;
    print(
      {
        status: "FAILED",
        error: error instanceof Error ? error.name : "unknown",
        code: typeof code === "string" ? code : undefined,
      },
      process.stderr,
    );
    process.exitCode = 1;
  }
}
