// Registration rules of the AI action registry (VAY-2507).
import type { RequestContext } from "@vayada/backend-auth";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { untrustedTextSchema } from "../guestText/guestText.js";
import { testLimits } from "../limits/limits.fixtures.js";
import { calendarDays } from "./calendarDays.js";
import { ActionDefinitionError, defineRouteAction } from "./defineRouteAction.js";
import {
  AI_ACTIONS,
  aiActionRouteGate,
  assertRegistry,
  CHANGE_ACTIONS,
  INTERNAL_ACTIONS,
  listActionsFor,
  ROUTE_ACTIONS,
  toolDefinition,
} from "./registry.js";
import { runRouteAction } from "./runRouteAction.js";

const base = {
  name: "test_action",
  version: 1,
  description: "A test action that reads something harmless for the tests.",
  route: "GET /api/pms/properties/:propertyId/linked-inventory-groups",
  output: z.object({ propertyId: z.string() }),
  permission: "pms.room_status.read",
  tier: "R1",
  surfaces: ["in_app"],
  reviewedBy: "test",
} as const;

describe("defineRouteAction (VAY-2507)", () => {
  it("builds a strict input from the route's path parameters and the query", () => {
    const action = defineRouteAction({ ...base, query: { limit: z.number().int().max(50) } });
    expect(action.key).toBe("test_action@1");
    expect(action.pathParamNames).toEqual(["propertyId"]);
    expect(action.input.safeParse({ propertyId: crypto.randomUUID(), limit: 5 }).success).toBe(
      true,
    );
    expect(action.input.safeParse({ propertyId: "p1" }).success).toBe(false);
    expect(
      action.input.safeParse({ propertyId: crypto.randomUUID(), extra: "smuggled" }).success,
    ).toBe(false);
  });

  it.each([
    [
      "a change (only GET routes become read actions; changes are change actions)",
      { route: "POST /api/pms/properties/:propertyId/room-blocks" },
    ],
    ["a bad name", { name: "Rooms List" }],
    ["a description with an id", { description: `Rooms of ${crypto.randomUUID()} and more.` }],
    ["no reviewer", { reviewedBy: " " }],
    ["no surface", { surfaces: [] }],
    ["an output that keeps unknown keys", { output: z.looseObject({ a: z.string() }) }],
    ["an output with an unknown value", { output: z.object({ a: z.unknown() }) }],
    ["an output with a record", { output: z.object({ a: z.record(z.string(), z.string()) }) }],
    ["an output with a transform", { output: z.object({ a: z.string().transform((v) => v) }) }],
    [
      "a path parameter without a schema",
      { route: "GET /api/pms/properties/:propertyId/room-types/:roomTypeId" },
    ],
  ])("refuses %s", (_label, overrides) => {
    expect(() => defineRouteAction({ ...base, ...overrides } as never)).toThrow(
      ActionDefinitionError,
    );
  });

  it.each([
    ["guest names", z.object({ items: z.array(z.object({ primaryGuest: z.string() })) })],
    ["contact details", z.object({ email: z.string() })],
    ["money", z.object({ totalAmount: z.string() })],
    ["amounts in minor units", z.object({ offers: z.array(z.object({ unitMinor: z.string() })) })],
    ["payouts", z.object({ payout: z.object({ id: z.string() }) })],
    ["staff names", z.object({ items: z.array(z.object({ assignedToName: z.string() })) })],
    ["booking prices", z.object({ pricing: z.object({ currency: z.string() }) })],
    ["special requests", z.object({ specialRequests: z.string() })],
    ["message text", z.object({ body: z.string() })],
  ])("keeps %s off MCP until the owner turns them on (VAY-2529)", (_label, output) => {
    expect(() => defineRouteAction({ ...base, surfaces: ["mcp"], output })).toThrow(/MCP/);
    expect(() => defineRouteAction({ ...base, surfaces: ["in_app"], output })).not.toThrow();
  });
});

describe("reviewed MCP fields", () => {
  it("lets a reviewed path through, with its reason, and refuses a stale one", () => {
    const output = z.object({ hotel: z.object({ displayName: z.string() }) });
    expect(() => defineRouteAction({ ...base, surfaces: ["mcp"], output })).toThrow(/MCP/);
    expect(() =>
      defineRouteAction({
        ...base,
        surfaces: ["mcp"],
        output,
        mcpReviewedFields: { "hotel.displayName": "the property's own public name" },
      }),
    ).not.toThrow();
    expect(() =>
      defineRouteAction({
        ...base,
        surfaces: ["mcp"],
        output,
        mcpReviewedFields: { "hotel.name": "stale" },
      }),
    ).toThrow(/not in the output/);
  });
});

describe("guest data fields (VAY-2529)", () => {
  const guestName = untrustedTextSchema.nullable().optional();
  const project = (body: unknown) => body;

  it("lets a tagged field and everything inside it onto MCP", () => {
    const output = z.object({
      items: z.array(
        z.object({
          id: z.string(),
          guestName,
          finance: z.object({ totalAmount: z.string() }).optional(),
        }),
      ),
    });
    expect(() => defineRouteAction({ ...base, surfaces: ["mcp"], output })).toThrow(/MCP/);
    expect(() =>
      defineRouteAction({
        ...base,
        surfaces: ["mcp"],
        output,
        guestData: {
          fields: { "items[].guestName": "guest_names", "items[].finance": "finance" },
          project,
        },
      }),
    ).not.toThrow();
  });

  it.each([
    [
      "money tagged as contact details",
      { email: z.string(), amount: z.string() },
      "contact_details",
    ],
    ["guest text tagged as finance", { total: z.string(), note: z.string() }, "finance"],
    ["an identity document under any kind", { passportNumber: z.string() }, "contact_details"],
  ] as const)("keeps MCP kind-aware: refuses %s", (_label, inside, kind) => {
    const output = z.object({
      items: z.array(z.object({ id: z.string(), extra: z.object(inside).optional() })),
    });
    expect(() =>
      defineRouteAction({
        ...base,
        surfaces: ["mcp"],
        output,
        guestData: { fields: { "items[].extra": kind }, project },
      }),
    ).toThrow(`as ${kind}`);
  });

  it("keeps MCP kind-aware: refuses contact details tagged as a guest name", () => {
    const output = z.object({ items: z.array(z.object({ id: z.string(), email: guestName })) });
    expect(() =>
      defineRouteAction({
        ...base,
        surfaces: ["mcp"],
        output,
        guestData: { fields: { "items[].email": "guest_names" }, project },
      }),
    ).toThrow("as guest_names");
  });

  it.each([
    [
      "a field that isn't in the output",
      { "items[].guestEmail": "contact_details" },
      /not in the output/,
    ],
    ["a required field", { "items[].phone": "contact_details" }, /optional/],
    ["guest text that isn't marked untrusted", { "items[].note": "guest_text" }, /untrusted/],
    [
      "a guest name that isn't marked untrusted",
      { "items[].plainName": "guest_names" },
      /untrusted/,
    ],
  ] as const)("refuses %s", (_label, fields, problem) => {
    const output = z.object({
      items: z.array(
        z.object({
          phone: z.string(),
          note: z.string().optional(),
          plainName: z.string().optional(),
        }),
      ),
    });
    expect(() => defineRouteAction({ ...base, output, guestData: { fields, project } })).toThrow(
      problem,
    );
  });
});

describe("the registry", () => {
  it("refuses an action on a never-list route at load, from the never list itself", () => {
    const payouts = defineRouteAction({
      ...base,
      name: "payout_destination",
      route: "GET /api/finance/properties/:propertyId/payout-destination",
    });
    expect(() => assertRegistry([payouts])).toThrow(/bank_accounts_and_payouts/);
  });

  it("refuses an action on a deny-listed or not-yet-sorted-as-action route", () => {
    const reservations = defineRouteAction({
      ...base,
      name: "booking_admin_reservations",
      route: "GET /api/booking/hotels/:hotelId/reservations",
    });
    expect(() => assertRegistry([reservations])).toThrow(/data_deny_list/);
    // linked-inventory-groups is "later": it has to leave the classification when it becomes an action.
    expect(() => assertRegistry([defineRouteAction(base)])).toThrow(/later/);
  });

  it("refuses two versions or two copies of one action", () => {
    expect(() => assertRegistry([calendarDays, calendarDays])).toThrow(/twice/);
    const v2 = defineRouteAction({ ...calendarDays, version: 2 });
    expect(() => assertRegistry([calendarDays, v2])).toThrow(/two versions/);
  });

  it("lets the AI run exactly the routes of registered actions", () => {
    // A read whose URL a change action also posts to (VAY-2724: the publication review and
    // booking_page_publish) lets that POST through for the change, not for the read.
    const changeUrls = new Set(
      CHANGE_ACTIONS.filter((change) => change.method === "POST").map((change) => change.routeUrl),
    );
    for (const action of [...ROUTE_ACTIONS, ...INTERNAL_ACTIONS]) {
      expect(aiActionRouteGate.allowsRoute("GET", action.routeUrl)).toBe(true);
      expect(aiActionRouteGate.allowsRoute("POST", action.routeUrl)).toBe(
        changeUrls.has(action.routeUrl),
      );
    }
    expect(
      aiActionRouteGate.allowsRoute(
        "GET",
        "/api/finance/properties/:propertyId/payout-destination",
      ),
    ).toBe(false);
    expect(
      aiActionRouteGate.allowsRoute(
        "GET",
        "/api/pms/properties/:propertyId/linked-inventory-groups",
      ),
    ).toBe(false);
  });

  it("offers an action only to users whose route would let them in, on the delegation's surface", () => {
    const context = (permissions: string[], channel?: "mcp" | "in_app") =>
      ({
        membership: { permissions },
        ...(channel ? { delegation: { channel, toolCallId: "t" } } : {}),
      }) as unknown as RequestContext;
    const names = (permissions: string[], channel?: "mcp" | "in_app") =>
      listActionsFor(context(permissions, channel)).map((action) => action.name);
    expect(names([], "mcp")).toEqual([]);
    // why_not_bookable (VAY-2509) is offered under the calendar's permission; its price part
    // comes back unchecked for a person who may not read prices.
    expect(names(["pms.calendar.read"], "mcp")).toEqual(["calendar_days", "why_not_bookable"]);
    expect(names(["pms.calendar.read"])).toEqual([]);
  });

  it("gives both surfaces one tool definition with a closed input schema", () => {
    for (const action of AI_ACTIONS) {
      const tool = toolDefinition(action);
      expect(tool.name).toBe(action.name);
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.outputSchema).toMatchObject({ type: "object" });
    }
  });

  it("checks input before anything runs: the calendar range is capped at 62 nights", async () => {
    const context = {
      actor: { internalUserId: crypto.randomUUID() },
      selectedOrganization: { organizationId: crypto.randomUUID() },
      membership: { permissions: ["pms.calendar.read"] },
      linkedResources: [],
      audit: { requestId: crypto.randomUUID(), correlationId: "t", source: "agent" },
      delegation: { channel: "in_app", conversationId: crypto.randomUUID(), toolCallId: "t" },
    } as unknown as RequestContext;
    const app = {} as never; // never reached
    const propertyId = crypto.randomUUID();
    const options = { log: memoryAiActionLog(), limits: testLimits(), client: "test" };
    const tooLong = await runRouteAction(
      app,
      context,
      calendarDays,
      {
        propertyId,
        from: "2026-12-01",
        to: "2027-02-15",
      },
      options,
    );
    expect(tooLong).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    const backwards = await runRouteAction(
      app,
      context,
      calendarDays,
      {
        propertyId,
        from: "2026-12-05",
        to: "2026-12-01",
      },
      options,
    );
    expect(backwards).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    const smuggled = await runRouteAction(
      app,
      context,
      calendarDays,
      {
        propertyId,
        from: "2026-12-01",
        to: "2026-12-02",
        hotelId: propertyId,
      },
      options,
    );
    expect(smuggled).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    // Each refused call still wrote its one row (VAY-2508).
    expect(options.log.rows.map((row) => row.outcome)).toEqual(["invalid", "invalid", "invalid"]);
  });
});
