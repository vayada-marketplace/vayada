// VAY-2510: every AI read passes the task's AI call limits in runRouteAction, the one runner of
// both surfaces. A call refused by a switch or a limit runs nothing and writes no action log row;
// one that found no slot is logged as busy; an answer over the size cap is not handed on.
import type { RequestContext } from "@vayada/backend-auth";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { buildApp } from "../../app.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { ACTION_FIXTURES } from "./actionFixtures.fixtures.js";
import { WORLD, worldAuthorization, worldContext } from "./actionTestWorld.fixtures.js";
import { CALENDAR_MAX_ANSWER_BYTES, CALENDAR_MAX_DAYS, calendarDays } from "./calendarDays.js";
import { defineRouteAction, MAX_LIST_ROWS } from "./defineRouteAction.js";
import { ROUTE_ACTIONS } from "./registry.js";
import { runRouteAction } from "./runRouteAction.js";

const fixture = ACTION_FIXTURES.find((candidate) => candidate.action.startsWith("rooms_list@"))!;
const action = ROUTE_ACTIONS.find((candidate) => candidate.key === fixture.action)!;
const granted = [action.permission, ...(fixture.alsoNeeds ?? [])];
const app = buildApp({
  logger: false,
  ...fixture.appOptions(),
  auth: worldAuthorization(granted).auth,
});
const routeCalls = vi.fn();
app.addHook("preHandler", async () => {
  routeCalls();
});
afterAll(async () => {
  await app.close();
});

const call = async (
  limits: ReturnType<typeof testLimits>,
  surface: "in_app" | "mcp" = "in_app",
  context?: RequestContext,
) => {
  const log = memoryAiActionLog();
  const result = await runRouteAction(
    app,
    context ?? (await worldContext(WORLD.OWNER, WORLD.ORG_A, granted, surface)),
    action,
    fixture.input(WORLD.P1),
    { log, limits, client: "test_app" },
  );
  return { result, rows: log.rows };
};

describe("AI call limits in the runner (VAY-2510)", () => {
  it("runs and logs a call within the limits", async () => {
    const { result, rows } = await call(testLimits());
    expect(result).toMatchObject({ ok: true });
    expect(rows).toHaveLength(1);
  });

  it("refuses a call while staff have AI switched off: nothing runs, no row", async () => {
    routeCalls.mockClear();
    const limits = testLimits({
      rows: [
        { surface: "all", organizationId: null, state: "on" },
        { surface: "in_app", organizationId: null, state: "on" },
        { surface: "mcp", organizationId: null, state: "on" },
        { surface: "all", organizationId: WORLD.ORG_A, state: "off" },
      ],
    });
    const { result, rows } = await call(limits);
    expect(result).toEqual({
      ok: false,
      error: { code: "switched_off", message: "AI is switched off here right now." },
    });
    expect(rows).toEqual([]);
    expect(routeCalls).not.toHaveBeenCalled();
  });

  it("refuses a call over the connection's minute with the seconds to wait: no row", async () => {
    const limits = testLimits({ settings: { perConnectionPerMinute: 1 } });
    expect((await call(limits, "mcp")).result).toMatchObject({ ok: true });
    const { result, rows } = await call(limits, "mcp");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", retryAfterSeconds: expect.any(Number) },
    });
    expect(rows).toEqual([]);
  });

  it("answers busy, and logs it, when no slot comes free in time", async () => {
    const limits = testLimits({ settings: { inFlight: 1, slotWaitMs: 10 } });
    const held = await limits.slot("general");
    routeCalls.mockClear();
    const { result, rows } = await call(limits);
    held!();
    expect(result).toMatchObject({ ok: false, error: { code: "busy" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: "failed", errorCode: "busy" });
    expect(routeCalls).not.toHaveBeenCalled();
  });

  it("frees the slot when the route has answered", async () => {
    const limits = testLimits({ settings: { inFlight: 1, slotWaitMs: 10 } });
    expect((await call(limits)).result).toMatchObject({ ok: true });
    expect((await call(limits)).result).toMatchObject({ ok: true });
  });

  it("doesn't hand on an answer over the size cap, and logs it as refused", async () => {
    const { result, rows } = await call(testLimits({ settings: { maxAnswerBytes: 10 } }));
    expect(result).toMatchObject({ ok: false, error: { code: "too_large" } });
    expect(rows[0]).toMatchObject({ outcome: "refused", errorCode: "too_large" });
  });

  it("lets an action with a larger documented range pass its own size cap", async () => {
    const log = memoryAiActionLog();
    const result = await runRouteAction(
      app,
      await worldContext(WORLD.OWNER, WORLD.ORG_A, granted),
      { ...action, maxAnswerBytes: 1_000_000 },
      fixture.input(WORLD.P1),
      { log, limits: testLimits({ settings: { maxAnswerBytes: 10 } }), client: "test_app" },
    );
    expect(result).toMatchObject({ ok: true });
  });

  it("fits a 62-night calendar of six room types, blocked every night, into its cap", () => {
    const block = {
      blockId: "6f1c2a4e-0000-4000-8000-000000000001",
      roomTypeId: "6f1c2a4e-0000-4000-8000-000000000002",
      roomId: "6f1c2a4e-0000-4000-8000-000000000003",
      startsOn: "2026-12-01",
      endsOn: "2026-12-31",
      blockedCount: 1,
      status: "active",
    };
    const days = Array.from({ length: CALENDAR_MAX_DAYS * 6 }, (_, i) => ({
      stayDate: "2026-12-01",
      roomTypeId: `6f1c2a4e-0000-4000-8000-${String(i % 6).padStart(12, "0")}`,
      totalCount: 12,
      assignedCount: 4,
      occupiedCount: 3,
      blockedCount: 1,
      availableCount: 4,
      status: "limited",
      blocks: [block],
    }));
    const bytes = Buffer.byteLength(
      JSON.stringify(calendarDays.output.parse({ propertyId: WORLD.P1, days })),
    );
    expect(bytes).toBeGreaterThan(64 * 1024);
    expect(bytes).toBeLessThan(CALENDAR_MAX_ANSWER_BYTES);
  });
});

describe("the 50-row rule (VAY-2510)", () => {
  const list = (limit: z.ZodType) =>
    defineRouteAction({
      name: "rooms_page",
      version: 1,
      description: "Lists rooms of one property, one page at a time.",
      route: action.route,
      query: { limit },
      output: z.object({ items: z.array(z.object({ roomId: z.string() })) }),
      permission: action.permission,
      tier: "R1",
      surfaces: ["in_app"],
      reviewedBy: "test",
    });

  it("refuses a list action whose page can pass 50 rows", () => {
    expect(MAX_LIST_ROWS).toBe(50);
    expect(() => list(z.number().int().max(100).optional())).toThrow(/stop at 50 rows/);
    expect(() => list(z.coerce.number().int().optional())).toThrow(/stop at 50 rows/);
    expect(() => list(z.number().int().min(1).max(50).default(20))).not.toThrow();
  });
});
