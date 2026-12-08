import { describe, expect, it, vi } from "vitest";

import type { TokenCheck } from "./connections.js";
import { createMetaGraph } from "./metaGraph.js";
import { createTokenChecks } from "./tokenChecks.js";

/** VAY-2552: the daily token check, on a fake clock, against a fake Meta Graph API. */
const config = {
  appId: "1887432625722338",
  appSecret: "0123456789abcdef0123456789abcdef",
  loginConfigId: "123456789012345",
  redirectUri: "https://next-booking-admin.vayada.com/concierge/connect/callback",
};
const NOW = new Date("2027-01-10T08:00:00Z");
const ENDS = new Date("2027-03-01T00:00:00Z");
const HOTELS = ["22222222-2222-4222-8222-222222222222"];

const connection = (id: string): TokenCheck => ({
  id,
  propertyId: `${id}-hotel`,
  tokenRevision: 3,
  token: { ciphertext: Buffer.from(id), keyArn: "arn:aws:kms:eu-west-1:269416271598:key/test" },
});

/** Meta, as debug_token answers per checked token. */
function fakeMeta(answers: Record<string, { status?: number; data?: Record<string, unknown> }>) {
  const asked: string[] = [];
  const fetch = vi.fn(async (input: URL | string) => {
    const url = new URL(String(input));
    if (url.pathname !== "/v27.0/debug_token") throw new Error(`unexpected ${url.pathname}`);
    const token = url.searchParams.get("input_token")!;
    asked.push(token);
    const answer = answers[token];
    if (!answer) throw new TypeError("fetch failed");
    return new Response(
      JSON.stringify(answer.data ? { data: answer.data } : { error: { code: 2 } }),
      { status: answer.status ?? 200 },
    );
  });
  return { graph: createMetaGraph(config, fetch as unknown as typeof globalThis.fetch), asked };
}

/** `brokenRecord`: the database fails when this connection's answer is stored. */
function fakeConnections(due: TokenCheck[], brokenRecord?: string) {
  const done: string[] = [];
  const claims: unknown[][] = [];
  const connections = {
    async claimTokenChecks(limit: number, now: Date, propertyIds: readonly string[]) {
      claims.push([limit, now, propertyIds]);
      return due.splice(0, limit);
    },
    async recordTokenCheck(held: TokenCheck, ends: Date | null) {
      if (held.id === brokenRecord) throw new Error("connection terminated unexpectedly");
      done.push(`record ${held.id} ${ends?.toISOString() ?? "no date"}`);
    },
    async retryTokenCheck(held: TokenCheck, now: Date) {
      done.push(`retry ${held.id} ${now.toISOString()}`);
    },
    async lose(held: TokenCheck, now: Date) {
      done.push(`lose ${held.id} ${now.toISOString()}`);
      return true;
    },
  };
  return { done, claims, connections };
}

describe("Concierge token check (VAY-2552)", () => {
  it("keeps a working token with Meta's end date, and ends a dead one or one past that date at once", async () => {
    const meta = fakeMeta({
      "token-a": {
        data: {
          app_id: config.appId,
          is_valid: true,
          data_access_expires_at: ENDS.getTime() / 1000,
        },
      },
      "token-b": {
        data: { app_id: config.appId, is_valid: false, error: { code: 190, subcode: 460 } },
      },
      "token-c": { data: { app_id: config.appId, is_valid: true } },
      // Meta still calls it valid, but its data access ended a second ago.
      "token-d": {
        data: {
          app_id: config.appId,
          is_valid: true,
          data_access_expires_at: NOW.getTime() / 1000 - 1,
        },
      },
    });
    const store = fakeConnections([
      connection("a"),
      connection("b"),
      connection("c"),
      connection("d"),
    ]);
    const checks = createTokenChecks({
      connections: store.connections,
      graph: meta.graph,
      openToken: async (held) => `token-${held.id}`,
      propertyIds: HOTELS,
      now: () => NOW,
    });

    expect(await checks.run(20)).toEqual({
      checked: 4,
      retried: 0,
      lostPropertyIds: ["b-hotel", "d-hotel"],
    });
    expect(store.claims).toEqual([[20, NOW, HOTELS]]);
    expect(store.done).toEqual([
      `record a ${ENDS.toISOString()}`,
      `lose b ${NOW.toISOString()}`,
      "record c no date",
      `lose d ${NOW.toISOString()}`,
    ]);
    expect(meta.asked).toEqual(["token-a", "token-b", "token-c", "token-d"]);
  });

  it("tries again in an hour when Meta, the token's key or the database fails, without ending anything", async () => {
    const meta = fakeMeta({
      "token-down": { status: 503 },
      "token-db": { data: { app_id: config.appId, is_valid: true } },
      "token-ok": { data: { app_id: config.appId, is_valid: true } },
    });
    const store = fakeConnections(
      [
        connection("down"),
        connection("offline"),
        connection("kms"),
        connection("db"),
        connection("ok"),
      ],
      "db",
    );
    const checks = createTokenChecks({
      connections: store.connections,
      graph: meta.graph,
      openToken: async (held) => {
        if (held.id === "kms") throw new Error("KMS throttled");
        return `token-${held.id}`;
      },
      propertyIds: HOTELS,
      now: () => NOW,
    });

    expect(await checks.run()).toEqual({ checked: 1, retried: 4, lostPropertyIds: [] });
    expect(store.done).toEqual([
      `retry down ${NOW.toISOString()}`,
      `retry offline ${NOW.toISOString()}`,
      `retry kms ${NOW.toISOString()}`,
      `retry db ${NOW.toISOString()}`,
      "record ok no date",
    ]);
    expect(meta.asked).toEqual(["token-down", "token-offline", "token-db", "token-ok"]);
  });

  it("stops between connections when the worker closes; the rest are due again in an hour", async () => {
    const meta = fakeMeta({ "token-a": { data: { is_valid: true } } });
    const store = fakeConnections([connection("a"), connection("b")]);
    let closing = false;
    const checks = createTokenChecks({
      connections: store.connections,
      graph: meta.graph,
      openToken: async (held) => {
        closing = true;
        return `token-${held.id}`;
      },
      propertyIds: HOTELS,
      now: () => NOW,
    });

    expect(await checks.run(20, () => closing)).toEqual({
      checked: 1,
      retried: 1,
      lostPropertyIds: [],
    });
    expect(meta.asked).toEqual(["token-a"]);
    expect(store.done).toEqual(["record a no date", `retry b ${NOW.toISOString()}`]);
  });
});
