import { describe, expect, it, vi } from "vitest";

import {
  createAiCallLimits,
  DEFAULT_AI_LIMITS,
  MCP_REQUEST_HOLD_MS,
  type AiCaller,
} from "./aiCallLimits.js";
import { createCachedAiSwitches, type AiSwitchRow } from "./aiSwitches.js";
import { ALL_ON } from "./limits.fixtures.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const connection = (id: number, organizationId = ORG): AiCaller => ({
  surface: "mcp",
  organizationId,
  userId: USER,
  connectionId: `44444444-4444-4444-8444-${String(id).padStart(12, "0")}`,
});
const inApp: AiCaller = {
  surface: "in_app",
  organizationId: ORG,
  userId: USER,
  connectionId: null,
};

/** 2026-12-14 09:00:30 UTC: 30 s into a minute. */
const START = Date.UTC(2026, 11, 14, 9, 0, 30);

function limitsAt(
  options: {
    rows?: readonly AiSwitchRow[];
    dailyCount?: (caller: AiCaller, since: Date) => Promise<number>;
    settings?: Parameters<typeof createAiCallLimits>[0]["settings"];
  } = {},
) {
  let now = START;
  const warn = vi.fn();
  const limits = createAiCallLimits({
    switches: createCachedAiSwitches({ load: async () => options.rows ?? ALL_ON, ttlMs: 0 }),
    dailyCount: options.dailyCount ?? (async () => 0),
    settings: options.settings ?? {},
    now: () => now,
    log: { warn },
    summaryEveryMs: 0,
  });
  return {
    limits,
    warn,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function admitMany(
  limits: ReturnType<typeof limitsAt>["limits"],
  caller: AiCaller,
  n: number,
) {
  const results = [];
  for (let i = 0; i < n; i += 1) results.push(await limits.admit(caller));
  return results;
}

describe("AI call limits (VAY-2510)", () => {
  it("start at the limits decided on 2026-12-01", () => {
    expect(DEFAULT_AI_LIMITS).toEqual({
      perConnectionPerMinute: 30,
      perConnectionPerDay: 1_000,
      perAccountPerMinute: 120,
      mcpPerMinute: 600,
      inFlight: 3,
      pricingInFlight: 1,
      mcpInFlight: 4,
      slotWaitMs: 2_000,
      maxAnswerBytes: 65_536,
    });
  });

  it("refuse a call while staff have AI switched off there, before anything is counted", async () => {
    const { limits } = limitsAt({ rows: [{ surface: "all", organizationId: null, state: "on" }] });
    expect(await limits.admit(connection(1))).toEqual({ ok: false, code: "switched_off" });
  });

  it("let 30 calls a minute through per connection, then say when to try again", async () => {
    const { limits, advance } = limitsAt();
    const results = await admitMany(limits, connection(1), 31);
    expect(results.slice(0, 30).every((r) => r.ok)).toBe(true);
    expect(results[30]).toEqual({ ok: false, code: "rate_limited", retryAfterSeconds: 30 });
    // Another connection of the same account still gets through.
    expect(await limits.admit(connection(2))).toEqual({ ok: true });
    advance(30_000);
    expect(await limits.admit(connection(1))).toEqual({ ok: true });
  });

  it("hold one busy account to 120 calls a minute, whatever its connections", async () => {
    const { limits } = limitsAt();
    for (let c = 1; c <= 4; c += 1) await admitMany(limits, connection(c), 30);
    expect(await limits.admit(connection(5))).toMatchObject({ ok: false, code: "rate_limited" });
    expect(await limits.admit({ ...inApp })).toMatchObject({ ok: false, code: "rate_limited" });
    expect(await limits.admit(connection(6, OTHER_ORG))).toEqual({ ok: true });
  });

  it("hold all AI apps together to 600 calls a minute; the app's assistant doesn't count there", async () => {
    const { limits } = limitsAt({ settings: { mcpPerMinute: 3 } });
    await admitMany(limits, connection(1), 2);
    expect(await limits.admit(connection(2, OTHER_ORG))).toEqual({ ok: true });
    expect(await limits.admit(connection(3, OTHER_ORG))).toMatchObject({ code: "rate_limited" });
    expect(await limits.admit(inApp)).toEqual({ ok: true });
  });

  it("count the in-app assistant per person", async () => {
    const { limits } = limitsAt({ settings: { perConnectionPerMinute: 2 } });
    await admitMany(limits, inApp, 2);
    expect(await limits.admit(inApp)).toMatchObject({ code: "rate_limited" });
    expect(
      await limits.admit({ ...inApp, userId: "55555555-5555-4555-8555-555555555555" }),
    ).toEqual({
      ok: true,
    });
  });

  it("hold a connection to 1,000 calls a day, counting what the action log already has", async () => {
    const dailyCount = vi.fn(async (_caller: AiCaller, _since: Date) => 998);
    const { limits, advance } = limitsAt({ dailyCount });
    expect(await limits.admit(connection(1))).toEqual({ ok: true });
    expect(await limits.admit(connection(1))).toEqual({ ok: true });
    const refused = await limits.admit(connection(1));
    expect(refused).toMatchObject({ ok: false, code: "rate_limited" });
    // Until midnight UTC: 14 h 59 min 30 s.
    expect(refused).toMatchObject({ retryAfterSeconds: 14 * 3600 + 59 * 60 + 30 });
    // The log is read once a day per connection, from the start of the UTC day.
    expect(dailyCount).toHaveBeenCalledOnce();
    expect(dailyCount.mock.calls[0]![1]).toEqual(new Date(Date.UTC(2026, 11, 14)));
    advance(15 * 3600 * 1000);
    expect(await limits.admit(connection(1))).toEqual({ ok: true });
    expect(dailyCount).toHaveBeenCalledTimes(2);
  });

  it("read the day's count once even when the first calls arrive together", async () => {
    let release!: (count: number) => void;
    const dailyCount = vi.fn(() => new Promise<number>((resolve) => (release = resolve)));
    const { limits } = limitsAt({ dailyCount, settings: { perConnectionPerDay: 3 } });
    const calls = [1, 2, 3].map(() => limits.admit(connection(1)));
    await vi.waitFor(() => expect(dailyCount).toHaveBeenCalled());
    release(1);
    const results = await Promise.all(calls);
    expect(dailyCount).toHaveBeenCalledOnce();
    expect(results.filter((r) => r.ok)).toHaveLength(2);
  });

  it("refuse as unavailable while the switches can't be read, not as switched off", async () => {
    const limits = createAiCallLimits({
      switches: createCachedAiSwitches({
        load: () => Promise.reject(new Error("pool timeout")),
        ttlMs: 0,
        retryMs: 0,
      }),
      dailyCount: async () => 0,
      summaryEveryMs: 0,
    });
    expect(await limits.admit(connection(1))).toEqual({ ok: false, code: "unavailable" });
  });

  it("refuse as unavailable when the day's count takes longer than 2 s", async () => {
    vi.useFakeTimers();
    try {
      const { limits } = limitsAt({ dailyCount: () => new Promise<number>(() => {}) });
      const refused = limits.admit(connection(1));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await refused).toEqual({ ok: false, code: "unavailable" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuse as unavailable when the day's count can't be read, and read it again next time", async () => {
    const dailyCount = vi
      .fn()
      .mockRejectedValueOnce(new Error("pool timeout"))
      .mockResolvedValue(0);
    const { limits } = limitsAt({ dailyCount });
    expect(await limits.admit(connection(1))).toEqual({ ok: false, code: "unavailable" });
    expect(await limits.admit(connection(1))).toEqual({ ok: true });
  });

  it("precheck from memory alone: no day count read, nothing counted, the same refusals", async () => {
    const dailyCount = vi.fn(async () => 0);
    const { limits } = limitsAt({ dailyCount, settings: { perConnectionPerMinute: 2 } });
    expect(await limits.precheck(connection(1))).toEqual({ ok: true });
    expect(await limits.precheck(connection(1))).toEqual({ ok: true });
    expect(dailyCount).not.toHaveBeenCalled();
    expect(await admitMany(limits, connection(1), 2)).toEqual([{ ok: true }, { ok: true }]);
    expect(await limits.precheck(connection(1))).toMatchObject({ ok: false, code: "rate_limited" });
    expect(await limits.admit(connection(1))).toMatchObject({ ok: false, code: "rate_limited" });
    const off = limitsAt({ rows: [{ surface: "all", organizationId: null, state: "on" }] });
    expect(await off.limits.precheck(connection(2))).toEqual({ ok: false, code: "switched_off" });
  });

  it("write refused calls as one app-log line per connection, never a row each", async () => {
    const { limits, warn } = limitsAt({ settings: { perConnectionPerMinute: 1 } });
    await admitMany(limits, connection(1), 4);
    limits.close();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toEqual({
      aiCallsRefused: {
        surface: "mcp",
        organizationId: ORG,
        connectionId: connection(1).connectionId,
        counts: { rate_limited: 3 },
      },
    });
  });
});

describe("AI call slots (VAY-2510)", () => {
  it("let 3 AI reads run at once; the 4th waits, then gets none", async () => {
    vi.useFakeTimers();
    try {
      const { limits } = limitsAt();
      const held = await Promise.all([1, 2, 3].map(() => limits.slot("general")));
      expect(held.every(Boolean)).toBe(true);
      const fourth = limits.slot("general");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await fourth).toBeNull();
      // A freed slot goes to the next one waiting.
      const fifth = limits.slot("general");
      held[0]!();
      expect(await fifth).toEqual(expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it("let 4 /mcp requests work at once; the 5th waits, then gets none", async () => {
    vi.useFakeTimers();
    try {
      const { limits } = limitsAt();
      const held = await Promise.all([1, 2, 3, 4].map(() => limits.mcpRequest()));
      expect(held.every(Boolean)).toBe(true);
      const fifth = limits.mcpRequest();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await fifth).toBeNull();
      // Apart from the AI reads' slots: a request holding its place can still take one.
      expect(await limits.slot("general")).toEqual(expect.any(Function));
      const sixth = limits.mcpRequest();
      held[0]!();
      expect(await sixth).toEqual(expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it("give a stuck /mcp request's place back after 60 s, and only once", async () => {
    vi.useFakeTimers();
    try {
      const { limits } = limitsAt({ settings: { mcpInFlight: 1 } });
      const stuck = await limits.mcpRequest();
      const next = limits.mcpRequest();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await next).toBeNull();
      await vi.advanceTimersByTimeAsync(MCP_REQUEST_HOLD_MS - 2_000);
      const after = await limits.mcpRequest();
      expect(after).toEqual(expect.any(Function));
      // The stuck request ending late frees nothing more: the place stays taken.
      stuck!();
      const extra = limits.mcpRequest();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await extra).toBeNull();
      after!();
    } finally {
      vi.useRealTimers();
    }
  });

  it("run price reads one at a time, each also holding one of the 3 slots", async () => {
    vi.useFakeTimers();
    try {
      const { limits } = limitsAt();
      const price = await limits.slot("pricing");
      expect(price).toEqual(expect.any(Function));
      const secondPrice = limits.slot("pricing");
      // The price read holds a general slot too: two are left.
      const others = await Promise.all([limits.slot("general"), limits.slot("general")]);
      expect(others.every(Boolean)).toBe(true);
      const third = limits.slot("general");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await secondPrice).toBeNull();
      expect(await third).toBeNull();
      // Released, the price read frees both.
      price!();
      expect(await limits.slot("pricing")).toEqual(expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it("never hold a general slot while a price read waits for its lane", async () => {
    const { limits } = limitsAt({ settings: { inFlight: 2 } });
    const price = await limits.slot("pricing");
    const waiting = limits.slot("pricing");
    // The second price read waits for the lane without taking the last general slot.
    const general = await limits.slot("general");
    expect(general).toEqual(expect.any(Function));
    general!();
    price!();
    expect(await waiting).toEqual(expect.any(Function));
  });

  it("give the lane back when no general slot comes free in time", async () => {
    vi.useFakeTimers();
    try {
      const { limits } = limitsAt({ settings: { inFlight: 1 } });
      const general = await limits.slot("general");
      const price = limits.slot("pricing");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await price).toBeNull();
      general!();
      expect(await limits.slot("pricing")).toEqual(expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });
});
