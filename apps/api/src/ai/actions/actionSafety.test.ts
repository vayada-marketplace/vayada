// Safety tests generated for every registered AI action (VAY-2507). Each action runs through its
// real route, as a real delegated user, on the fake storage of its fixture:
//   - no forbidden field leaves (planted values, and guest/contact/money keys planted everywhere),
//     and every allow-listed field is really exercised;
//   - no permission is skipped (without the declared key the route itself refuses);
//   - no other hotel: other property of the account for an assigned-only member, other account;
//   - every surface the action lists works, through the app's default delegation gate.
import {
  injectAsDelegate,
  resolveDelegatedChangeContext,
  type PermissionKey,
  type RequestContext,
} from "@vayada/backend-auth";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../../app.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { runDelegatedRead } from "../delegatedRead.js";
import { keepAllowedGuestData } from "../guestData/guestData.js";
import { ACTION_FIXTURES, type ActionFixture } from "./actionFixtures.fixtures.js";
import {
  FORBIDDEN,
  WORLD,
  worldAuthorization,
  worldContext,
  worldIdentity,
} from "./actionTestWorld.fixtures.js";
import { isComposedAction, type AiAction } from "./defineComposedAction.js";
import { allowListPaths, type RouteAction } from "./defineRouteAction.js";
import { AI_ACTIONS, INTERNAL_ACTIONS } from "./registry.js";
import { runBaseRead, runRouteAction } from "./runRouteAction.js";

const apps: ReturnType<typeof buildApp>[] = [];
/** Every runner call writes its log row (VAY-2508); actionLogging.test.ts checks the rows. */
const LOGGED = { log: memoryAiActionLog(), limits: testLimits(), client: "safety_tests" };
afterAll(async () => {
  await Promise.all(apps.map((app) => app.close()));
});

/** Guest, contact and money keys planted at every object level of a real route answer. */
const PLANTED_KEYS = [
  "email",
  "phone",
  "guestName",
  "primaryGuest",
  "passportNumber",
  "documentNumber",
  "totalAmount",
  "balanceAmount",
  "payout",
  "notes",
  "reason",
];

function plantEverywhere(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plantEverywhere);
  if (!value || typeof value !== "object") return value;
  const planted: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) planted[key] = plantEverywhere(child);
  for (const key of PLANTED_KEYS) if (!(key in planted)) planted[key] = FORBIDDEN;
  return planted;
}

/** Every key path present in an answer, written like allowListPaths ("items[].roomNumber"). */
function presentPaths(value: unknown, path = ""): Set<string> {
  const found = new Set<string>();
  if (Array.isArray(value)) {
    for (const item of value) for (const p of presentPaths(item, `${path}[]`)) found.add(p);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      found.add(childPath);
      for (const p of presentPaths(child, childPath)) found.add(p);
    }
  }
  return found;
}

/** A refusal must come from the route, not from the delegation layer. */
function expectRouteRefusal(response: LightMyRequestResponse) {
  expect(response.statusCode).toBe(403);
  expect(response.json().code).not.toBe("delegation_refused");
}

function split(action: RouteAction, input: Record<string, unknown>) {
  const params: Record<string, string> = {};
  const query: Record<string, string> = {};
  for (const [name, value] of Object.entries(input)) {
    if (action.pathParamNames.includes(name)) params[name] = String(value);
    else query[name] = String(value);
  }
  return { params, query };
}

function urlFor(action: RouteAction, fixture: ActionFixture, propertyId: string): string {
  const { query } = split(action, fixture.input(propertyId));
  const text = new URLSearchParams(query).toString();
  return action.routeUrl.replace(/:(propertyId|hotelId)/, propertyId) + (text ? `?${text}` : "");
}

describe("every registered AI action has a fixture (VAY-2507)", () => {
  it("adding an action or an internal read without its safety tests fails", () => {
    expect(ACTION_FIXTURES.map((f) => f.action).sort()).toEqual(
      [...AI_ACTIONS, ...INTERNAL_ACTIONS].map((a) => a.key).sort(),
    );
  });
});

describe.each(ACTION_FIXTURES.map((fixture) => [fixture.action, fixture] as const))(
  "AI action %s",
  (key, fixture: ActionFixture) => {
    const action: AiAction = [...AI_ACTIONS, ...INTERNAL_ACTIONS].find(
      (candidate) => candidate.key === key,
    )!;
    // A combined action (VAY-2509) has no route of its own: its reads are tested as actions or
    // internal reads, and it is tested through the runner. An internal read runs only inside one.
    const route: RouteAction | null = isComposedAction(action) ? null : action;
    const internal = route?.internal === true;
    const granted: PermissionKey[] = [action.permission, ...(fixture.alsoNeeds ?? [])];
    // No `delegation` option: the app's own default gate (the registry) is what is tested.
    const withPermissions = (permissions: readonly PermissionKey[]) => {
      const app = buildApp({
        logger: false,
        ...fixture.appOptions(),
        auth: worldAuthorization(permissions).auth,
      });
      apps.push(app);
      return app;
    };
    const app = withPermissions(granted);
    // Where the action is offered: in the app if it is, else on MCP only (VAY-2527's Inbox reads).
    const surface = action.surfaces.includes("in_app") ? "in_app" : "mcp";
    const as = (userId: string, orgId: string, permissions = granted) =>
      worldContext(userId, orgId, permissions, surface);
    /** The action as an AI runs it: an internal read only as a combined action's part. */
    const run = (target: typeof app, context: RequestContext, input: Record<string, unknown>) =>
      internal
        ? runBaseRead(target, context, route!, input)
        : runRouteAction(target, context, action, input, LOGGED);
    const hasProperty =
      route === null || route.pathParamNames.some((n) => n === "propertyId" || n === "hotelId");
    const raw = async (userId: string, orgId: string, propertyId: string) =>
      injectAsDelegate(app, {
        context: await as(userId, orgId),
        method: "GET",
        routeUrl: route!.routeUrl,
        url: urlFor(route!, fixture, propertyId),
      });

    it("answers the owner, exercises every allow-listed field, and nothing planted leaves", async () => {
      const result = await run(app, await as(WORLD.OWNER, WORLD.ORG_A), fixture.input(WORLD.P1));
      expect(result).toMatchObject({ ok: true });
      expect(JSON.stringify(result)).not.toContain(FORBIDDEN);
      const present = presentPaths((result as { data: unknown }).data);
      // VAY-2529: guest data fields leave only with the owner's opt-in (bookings.test.ts), never
      // without it.
      const guestFields = Object.keys(route?.guestData?.fields ?? {});
      const guarded = (path: string) =>
        guestFields.some((field) => path === field || path.startsWith(`${field}.`));
      expect([...present].filter(guarded)).toEqual([]);
      expect(
        allowListPaths(action.output).filter((path) => !present.has(path) && !guarded(path)),
      ).toEqual([]);
    });

    if (action.surfaces.length > 0) {
      it.each(action.surfaces)("runs on its %s surface", async (surface) => {
        const context = await worldContext(WORLD.OWNER, WORLD.ORG_A, granted, surface);
        const result = await runRouteAction(app, context, action, fixture.input(WORLD.P1), LOGGED);
        expect(result).toMatchObject({ ok: true });
      });
    } else {
      it("is offered on no surface: an AI can't run it on its own", async () => {
        const result = await runRouteAction(
          app,
          await as(WORLD.OWNER, WORLD.ORG_A),
          action,
          fixture.input(WORLD.P1),
          LOGGED,
        );
        expect(result).toMatchObject({ ok: false, error: { code: "not_allowed" } });
      });
    }

    it.skipIf(route === null)(
      "drops guest, contact and money keys planted anywhere in the route's answer",
      async () => {
        const response = await runDelegatedRead(app, {
          context: await as(WORLD.OWNER, WORLD.ORG_A),
          routeUrl: route!.routeUrl,
          ...split(route!, fixture.input(WORLD.P1)),
        });
        expect(response.statusCode).toBe(200);
        // As the runner does it when no guest data kind is on (VAY-2529): tagged paths dropped
        // before the allow-list, then again after it.
        const planted = plantEverywhere(response.body);
        if (route!.guestData) keepAllowedGuestData(planted, route!.guestData.fields, new Set());
        const projected = route!.output.parse(planted);
        if (route!.guestData) keepAllowedGuestData(projected, route!.guestData.fields, new Set());
        expect(JSON.stringify(projected)).not.toContain(FORBIDDEN);
      },
    );

    it.skipIf(route === null)("is written against the route's current contract", async () => {
      if (!route!.contractVersion) return;
      const response = await runDelegatedRead(app, {
        context: await as(WORLD.OWNER, WORLD.ORG_A),
        routeUrl: route!.routeUrl,
        ...split(route!, fixture.input(WORLD.P1)),
      });
      expect((response.body as { contractVersion?: string }).contractVersion).toBe(
        route!.contractVersion,
      );
    });

    it(`${route ? "the route itself refuses" : "it refuses"} a user without ${action.permission}`, async () => {
      const without = granted.filter((permission) => permission !== action.permission);
      const appWithout = withPermissions(without);
      const context = await as(WORLD.OWNER, WORLD.ORG_A, without);
      if (route) {
        expectRouteRefusal(
          await injectAsDelegate(appWithout, {
            context,
            method: "GET",
            routeUrl: route.routeUrl,
            url: urlFor(route, fixture, WORLD.P1),
          }),
        );
      }
      const result = await run(appWithout, context, fixture.input(WORLD.P1));
      expect(result).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    });

    it("answers an assigned-only member for their property only", async () => {
      const member = await as(WORLD.MEMBER, WORLD.ORG_A);
      const own = await run(app, member, fixture.input(WORLD.P1));
      expect(own).toMatchObject({ ok: true });
      if (!hasProperty) {
        expect(fixture.propertyIdsIn!((own as { data: unknown }).data)).toEqual([WORLD.P1]);
        return;
      }
      const other = await run(app, member, fixture.input(WORLD.P2));
      expect(other).toMatchObject({ ok: false, error: { code: "not_allowed" } });
      if (route) expectRouteRefusal(await raw(WORLD.MEMBER, WORLD.ORG_A, WORLD.P2));
    });

    it("never answers for another hotel account", async () => {
      const outsider = await as(WORLD.OTHER, WORLD.ORG_B);
      const result = await run(app, outsider, fixture.input(WORLD.P1));
      if (!hasProperty) {
        expect(result).toMatchObject({ ok: true });
        expect(fixture.propertyIdsIn!((result as { data: unknown }).data)).toEqual([WORLD.P3]);
        return;
      }
      expect(result).toMatchObject({ ok: false, error: { code: "not_allowed" } });
      if (route) expectRouteRefusal(await raw(WORLD.OTHER, WORLD.ORG_B, WORLD.P1));
    });
  },
);

describe("the app's default delegation gate", () => {
  it("refuses a mounted route that is not a registered action's", async () => {
    const fixture = ACTION_FIXTURES.find((f) => f.action === "rooms_list@1")!;
    const app = buildApp({
      logger: false,
      ...fixture.appOptions(),
      auth: worldAuthorization(["pms.room_status.read", "pms.operations.read"]).auth,
    });
    apps.push(app);
    const routeUrl = "/api/pms/properties/:propertyId/linked-inventory-groups";
    const response = await injectAsDelegate(app, {
      context: await worldContext(WORLD.OWNER, WORLD.ORG_A, ["pms.room_status.read"]),
      method: "GET",
      routeUrl,
      url: routeUrl.replace(":propertyId", WORLD.P1),
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      code: "delegation_refused",
      message: expect.stringContaining("not delegable"),
    });
  });

  it("refuses a mounted write route even to an owner's change delegation (VAY-2522)", async () => {
    const fixture = ACTION_FIXTURES.find((f) => f.action === "rooms_list@1")!;
    const permissions: PermissionKey[] = ["pms.inbox.read", "pms.inbox.reply"];
    const app = buildApp({
      logger: false,
      ...fixture.appOptions(),
      auth: worldAuthorization(permissions).auth,
    });
    apps.push(app);
    // Marking an inbox thread read: a write route that is always mounted, and not an action.
    const routeUrl = "/api/pms/properties/:propertyId/messaging/threads/:threadId/read";
    const url = routeUrl
      .replace(":propertyId", WORLD.P1)
      .replace(":threadId", "44444444-4444-4444-8444-444444444444");
    expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).not.toBe(404);
    const context = await resolveDelegatedChangeContext(
      worldIdentity,
      {
        userId: WORLD.OWNER,
        organizationId: WORLD.ORG_A,
        delegation: {
          channel: "in_app",
          conversationId: WORLD.CONVERSATION,
          toolCallId: "call_change_gate",
        },
      },
      { authorizationResolver: worldAuthorization(permissions).resolver },
    );
    const response = await injectAsDelegate(app, {
      context,
      method: "POST",
      routeUrl,
      url,
      body: {},
      idempotencyKey: "op_change_gate:1",
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      code: "delegation_refused",
      message: expect.stringContaining("not delegable (POST"),
    });
  });
});
