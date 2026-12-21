// VAY-2515: the MCP endpoint's tools, through the whole app: the sign-in gate, the connection
// check, staff's MCP switch, the registry's read actions on the real route and its log row, in
// both protocol eras (2025 initialize and stateless 2026-07-28), always plain JSON.
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../../app.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { ACTION_FIXTURES } from "../actions/actionFixtures.fixtures.js";
import { WORLD, worldAuthorization } from "../actions/actionTestWorld.fixtures.js";
import { AI_ACTIONS } from "../actions/registry.js";
import type { AiOperation } from "../executor/operationStore.js";
import type { AiCallLimits } from "../limits/aiCallLimits.js";
import { testLimits } from "../limits/limits.fixtures.js";
import type { ConnectionCheck } from "./connections.js";
import type { McpChanges } from "./mcpChanges.js";
import type { McpTokenClaims } from "./mcpToken.js";

const fixture = ACTION_FIXTURES.find((candidate) => candidate.action.startsWith("rooms_list@"))!;
const action = AI_ACTIONS.find((candidate) => candidate.key === fixture.action)!;
const granted = [action.permission, ...(fixture.alsoNeeds ?? [])];
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const RESOURCE = "http://localhost:8787/mcp";
const MODERN = "2026-07-28";
const LEGACY = "2025-11-25";

const claims: McpTokenClaims = {
  subject: WORLD.OWNER,
  workosOrgId: null,
  consentId: "consent_1",
  clientId: CLAUDE,
  expiresAt: 4_102_444_800,
};
const connected: ConnectionCheck = {
  ok: true,
  connection: {
    id: WORLD.CONVERSATION,
    organizationId: WORLD.ORG_A,
    workosOrgId: "org_wos_a",
    userId: WORLD.OWNER,
    clientId: CLAUDE,
  },
};

const apps: { close(): Promise<unknown> }[] = [];
afterAll(async () => {
  await Promise.all(apps.map((app) => app.close()));
});

function mcpApp(
  options: {
    check?: ConnectionCheck;
    limits?: AiCallLimits;
    permissions?: readonly string[];
    requestsPerMinute?: number;
    changes?: McpChanges;
  } = {},
) {
  const log = memoryAiActionLog();
  const check = vi.fn(async () => options.check ?? connected);
  const auth = worldAuthorization((options.permissions ?? granted) as typeof granted).auth;
  // Resolving the person's rights reads their role's permissions.
  const rights = vi.spyOn(auth.rolePermissionRepository, "findPermissionsForRole");
  const app = buildApp({
    logger: false,
    ...fixture.appOptions(),
    auth,
    aiLimits: options.limits ?? testLimits(),
    mcp: {
      resource: RESOURCE,
      authorizationServer: "https://auth.example.test",
      perIpLimitPerMinute: 1_000,
      verify: async () => claims,
      connections: { check },
      actionLog: log,
      ...(options.requestsPerMinute ? { requestsPerMinute: options.requestsPerMinute } : {}),
      ...(options.changes ? { changes: options.changes } : {}),
    },
  });
  apps.push(app);
  const post = (body: object, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        host: "localhost:8787",
        authorization: "Bearer token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      payload: body,
    });
  return { app, post, log, check, rights };
}

/** A 2026-07-28 request: the envelope in `_meta` and the method in the headers. */
const modern = (
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  clientCapabilities: Record<string, unknown> = {},
) => ({
  body: {
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN,
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
        "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
      },
    },
  },
  headers: {
    "mcp-protocol-version": MODERN,
    "mcp-method": method,
    ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
  },
});

describe("MCP tools (VAY-2515)", () => {
  it("serves the 2025 era statelessly as JSON: initialize, the tool list, a logged call", async () => {
    const { post, log } = mcpApp();
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: LEGACY,
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    });
    expect(init.statusCode).toBe(200);
    expect(init.headers["content-type"]).toMatch(/^application\/json/);
    expect(init.headers["mcp-session-id"]).toBeUndefined();
    expect(init.json().result.serverInfo.name).toBe("vayada");

    const list = await post(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { "mcp-protocol-version": LEGACY },
    );
    const tools = list.json().result.tools as {
      name: string;
      annotations: object;
      outputSchema?: object;
    }[];
    expect(tools.map((tool) => tool.name)).toContain(action.name);
    for (const tool of tools) {
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool.outputSchema).toBeDefined();
    }

    const call = await post(
      {
        jsonrpc: "2.0",
        id: "call-3",
        method: "tools/call",
        params: { name: action.name, arguments: fixture.input(WORLD.P1) },
      },
      { "mcp-protocol-version": LEGACY },
    );
    expect(call.statusCode).toBe(200);
    const result = call.json().result;
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    // One action log row: the connection's person and app, the JSON-RPC id joined.
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({
      surface: "mcp",
      client: CLAUDE,
      userId: WORLD.OWNER,
      organizationId: WORLD.ORG_A,
      connectionId: WORLD.CONVERSATION,
      externalCallId: "call-3",
      outcome: "ok",
    });
  });

  it("hands a booking's guest data on only for the kinds the owner turned on (VAY-2529)", async () => {
    const bookings = ACTION_FIXTURES.find((candidate) =>
      candidate.action.startsWith("bookings_get@"),
    )!;
    const call = async (guestData?: ("guest_names" | "finance")[]) => {
      const { post, log } = mcpApp({
        check: {
          ok: true,
          connection: {
            ...(connected as Extract<ConnectionCheck, { ok: true }>).connection,
            ...(guestData ? { guestData } : {}),
          },
        },
        permissions: ["pms.reservation.read", "pms.room_status.read"],
      });
      const calling = modern(1, "tools/call", {
        name: "bookings_get",
        arguments: bookings.input(WORLD.P1),
      });
      const response = await post(calling.body, calling.headers);
      const result = response.json().result;
      expect(result.isError).toBeFalsy();
      return { item: result.structuredContent.item as Record<string, unknown>, row: log.rows[0]! };
    };
    const off = await call();
    expect(off.item).not.toHaveProperty("guestName");
    expect(off.row.sensitive).toBe(false);
    // Finance also needs the person's finance right, which this person lacks.
    const on = await call(["guest_names", "finance"]);
    expect(on.item.guestName).toMatchObject({ untrusted: true, source: "guest_name" });
    expect(on.item).not.toHaveProperty("finance");
    expect(on.row.sensitive).toBe(true);
  });

  it("serves 2026-07-28 statelessly as JSON, with a short private cache on the tool list", async () => {
    const { post, log } = mcpApp();
    const listing = modern(1, "tools/list");
    const list = await post(listing.body, listing.headers);
    expect(list.statusCode).toBe(200);
    expect(list.headers["content-type"]).toMatch(/^application\/json/);
    const listed = list.json().result;
    expect(listed.tools.map((tool: { name: string }) => tool.name)).toContain(action.name);
    expect(listed).toMatchObject({ ttlMs: 60_000, cacheScope: "private" });

    const calling = modern(2, "tools/call", {
      name: action.name,
      arguments: fixture.input(WORLD.P1),
    });
    const call = await post(calling.body, calling.headers);
    expect(call.json().result.structuredContent).toBeDefined();
    expect(log.rows).toHaveLength(1);
  });

  it("starts a new sign-in for an ended connection, and refuses one the account stopped", async () => {
    for (const reason of ["not_connected", "revoked", "expired", "account_mismatch"] as const) {
      const { post } = mcpApp({ check: { ok: false, reason } });
      const refused = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(refused.statusCode).toBe(401);
      expect(refused.headers["www-authenticate"]).toContain('error="invalid_token"');
    }
    for (const reason of ["no_access", "switched_off"] as const) {
      const { post } = mcpApp({ check: { ok: false, reason } });
      const refused = await post({ jsonrpc: "2.0", id: 7, method: "tools/list" });
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ id: 7, error: { data: { reason } } });
    }
  });

  it("answers nothing while staff have MCP off for the account (the test-week gate)", async () => {
    const { post, log } = mcpApp({
      limits: testLimits({
        rows: [
          { surface: "all", organizationId: null, state: "on" },
          { surface: "in_app", organizationId: null, state: "on" },
          { surface: "mcp", organizationId: null, state: "off" },
        ],
      }),
    });
    const refused = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: action.name, arguments: fixture.input(WORLD.P1) },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.data.reason).toBe("not_open");
    expect(log.rows).toEqual([]);
  });

  it("tells the AI app when a limit refuses a call, with the seconds to wait", async () => {
    const { post } = mcpApp({ limits: testLimits({ settings: { perConnectionPerMinute: 1 } }) });
    const call = (id: number) =>
      post(
        {
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: action.name, arguments: fixture.input(WORLD.P1) },
        },
        { "mcp-protocol-version": LEGACY },
      );
    expect((await call(1)).json().result.isError).toBeFalsy();
    const refused = (await call(2)).json().result;
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/^Too many requests\. Try again in \d+ seconds\.$/);
  });

  it("refuses a call over the limits from memory, before the person's rights are read (VAY-2510)", async () => {
    const { post, log, rights } = mcpApp({
      limits: testLimits({ settings: { perConnectionPerMinute: 1 } }),
    });
    const params = { name: action.name, arguments: fixture.input(WORLD.P1) };
    const first = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params },
      { "mcp-protocol-version": LEGACY },
    );
    expect(first.json().result.isError).toBeFalsy();
    expect(log.rows).toHaveLength(1);
    rights.mockClear();
    const legacy = await post(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params },
      { "mcp-protocol-version": LEGACY },
    );
    const current = modern(3, "tools/call", params);
    const answers = [legacy.json(), (await post(current.body, current.headers)).json()];
    for (const answer of answers) {
      expect(answer.result.isError).toBe(true);
      expect(answer.result.content[0].text).toMatch(
        /^Too many requests\. Try again in \d+ seconds\.$/,
      );
    }
    expect(answers.map((answer) => answer.id)).toEqual([2, 3]);
    expect(rights).not.toHaveBeenCalled();
    expect(log.rows).toHaveLength(1);
    // A name /mcp has no tool for isn't decided from memory: the normal path answers it.
    const unknown = await post(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "no_such_tool", arguments: {} },
      },
      { "mcp-protocol-version": LEGACY },
    );
    expect(JSON.stringify(unknown.json())).not.toContain("Too many requests");
    expect(rights).toHaveBeenCalled();
  });

  it("takes one message per request: a batch or a subscription is refused before anything is read", async () => {
    const { post, check } = mcpApp();
    const batch = await post([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ] as unknown as object);
    expect(batch.statusCode).toBe(400);
    expect(batch.json().error.code).toBe(-32600);
    const listen = modern(3, "subscriptions/listen");
    const subscribed = await post(listen.body, listen.headers);
    expect(subscribed.json().error.code).toBe(-32601);
    expect(check).not.toHaveBeenCalled();
  });

  it("checks the connection with the token's own claims, and keeps the answers out of caches", async () => {
    const { post, check } = mcpApp();
    const list = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { "mcp-protocol-version": LEGACY },
    );
    expect(list.headers["cache-control"]).toContain("no-store");
    expect(check).toHaveBeenCalledWith({
      subject: WORLD.OWNER,
      workosOrgId: null,
      clientId: CLAUDE,
      consentId: "consent_1",
    });
  });

  it("offers only what the person's role allows, and runs nothing else", async () => {
    const { post, log } = mcpApp({ permissions: [] });
    const list = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { "mcp-protocol-version": LEGACY },
    );
    // No tools at all: the SDK then offers no tools capability, so the list is "not found".
    expect(list.json().result?.tools ?? []).toEqual([]);
    const call = await post(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: action.name, arguments: fixture.input(WORLD.P1) },
      },
      { "mcp-protocol-version": LEGACY },
    );
    expect(call.json().result?.structuredContent).toBeUndefined();
    expect(log.rows).toEqual([]);
  });

  it("logs a call with bad input as invalid, like every other call", async () => {
    const { post, log } = mcpApp();
    const call = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: action.name, arguments: { unexpected: "x" } },
      },
      { "mcp-protocol-version": LEGACY },
    );
    expect(call.json().result.isError).toBe(true);
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ outcome: "invalid", surface: "mcp" });
  });

  it("never hands the AI app an internal error's own words", async () => {
    const failing: AiCallLimits = {
      ...testLimits(),
      admit: async () => {
        throw new Error("connection to db-internal-7 refused");
      },
    };
    const { post } = mcpApp({ limits: failing });
    const call = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: action.name, arguments: fixture.input(WORLD.P1) },
      },
      { "mcp-protocol-version": LEGACY },
    );
    const text = JSON.stringify(call.json());
    expect(text).toContain("This is unavailable right now.");
    expect(text).not.toContain("db-internal-7");
  });

  it("caps each AI app grant's signed-in requests a minute", async () => {
    const { post } = mcpApp({ requestsPerMinute: 2 });
    const ping = () =>
      post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": LEGACY });
    expect((await ping()).statusCode).toBe(200);
    expect((await ping()).statusCode).toBe(200);
    const third = await ping();
    expect(third.statusCode).toBe(429);
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("lets only so many requests work at once; one more waits, then gets 429 before any read (VAY-2510)", async () => {
    const { post, check } = mcpApp({
      limits: testLimits({ settings: { mcpInFlight: 1, slotWaitMs: 50 } }),
    });
    let letThrough = () => {};
    check.mockImplementationOnce(
      () => new Promise((resolve) => (letThrough = () => resolve(connected))),
    );
    const list = () =>
      post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": LEGACY });
    const working = list();
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    const turnedAway = await list();
    expect(turnedAway.statusCode).toBe(429);
    expect(turnedAway.headers["retry-after"]).toBe("1");
    expect(turnedAway.json()).toEqual({ error: "busy" });
    expect(check).toHaveBeenCalledTimes(1);
    letThrough();
    const tools = (await working).json().result.tools as { name: string }[];
    expect(tools.map((tool) => tool.name)).toContain(action.name);
    // Each request gives its place back, whatever its answer.
    expect((await list()).statusCode).toBe(200);
  });

  it("gives the place back when a request fails or is refused (VAY-2510)", async () => {
    const { post, check } = mcpApp({
      limits: testLimits({ settings: { mcpInFlight: 1, slotWaitMs: 50 } }),
    });
    const list = () =>
      post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": LEGACY });
    check.mockRejectedValueOnce(new Error("connection store down"));
    expect((await list()).statusCode).toBeGreaterThanOrEqual(500);
    check.mockResolvedValueOnce({ ok: false, reason: "no_access" });
    expect((await list()).statusCode).toBe(403);
    // Neither kept the only place.
    expect((await list()).statusCode).toBe(200);
  });

  it("keeps the place while a tool call runs on after the AI app hung up (VAY-2510)", async () => {
    let letThrough = () => {};
    const base = testLimits({ settings: { mcpInFlight: 1, slotWaitMs: 50 } });
    const admit = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<AiCallLimits["admit"]>>>(
          (resolve) => (letThrough = () => resolve({ ok: true })),
        ),
    );
    const { app, post } = mcpApp({ limits: { ...base, admit } });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    // A real socket, so the AI app can hang up in the middle of the call.
    const hungUp = httpRequest({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      headers: {
        host: "localhost:8787",
        authorization: "Bearer token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": LEGACY,
      },
    });
    hungUp.on("error", () => undefined);
    hungUp.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: action.name, arguments: fixture.input(WORLD.P1) },
      }),
    );
    await vi.waitFor(() => expect(admit).toHaveBeenCalledTimes(1));
    hungUp.destroy();
    const list = () =>
      post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-protocol-version": LEGACY });
    // The call still runs: its place is not free yet.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await list()).statusCode).toBe(429);
    letThrough();
    await vi.waitFor(async () => expect((await list()).statusCode).toBe(200));
  });
});

describe("MCP change tools (VAY-2528)", () => {
  const PENDING = "7d2f0c1e-1111-4222-8333-444455556666";
  const ROOM_TYPE = "eeeeeeee-0000-4000-8000-000000000002";
  const ROOM = "eeeeeeee-0000-4000-8000-000000000003";
  const operation = (patch: Partial<AiOperation> = {}): AiOperation =>
    ({
      id: PENDING,
      organizationId: WORLD.ORG_A,
      propertyId: WORLD.P1,
      userId: WORLD.OWNER,
      surface: "mcp",
      connectionId: WORLD.CONVERSATION,
      conversationId: null,
      status: "pending",
      closeReason: null,
      expiresAt: "2099-01-01T00:15:00.000Z",
      errorCode: null,
      ...patch,
    }) as AiOperation;
  const changesFor = (state: "on" | "off" = "on", stored: AiOperation = operation()) => ({
    propose: vi.fn(async () => ({
      ok: true as const,
      pendingActionId: stored.id,
      status: stored.status,
      expiresAt: stored.expiresAt,
      created: true,
    })),
    find: vi.fn(async (id: string) => (id === stored.id ? stored : null)),
    changesState: vi.fn(async () => state),
    pmsOrigin: "https://next-pms.vayada.com",
  });
  const blocks = [...granted, "pms.calendar.manage"];
  const listTools = async (post: ReturnType<typeof mcpApp>["post"]) => {
    const list = modern(2, "tools/list");
    const tools = (await post(list.body, list.headers)).json().result.tools as {
      name: string;
      annotations: Record<string, boolean>;
    }[];
    return tools;
  };

  it("offers the changes the person may make, honestly labelled, plus change_status", async () => {
    const { post } = mcpApp({ permissions: blocks, changes: changesFor() });
    const tools = await listTools(post);
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["room_block_create", "room_block_release"]));
    expect(names).toContain("change_status");
    // Not offered without the route's right.
    expect(names).not.toContain("booking_note_add");
    const create = tools.find((tool) => tool.name === "room_block_create")!;
    // A block reaches the booking channels, so it reaches past vayada (VAY-2663).
    expect(create.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(tools.find((tool) => tool.name === "room_block_release")!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(tools.find((tool) => tool.name === "change_status")!.annotations).toMatchObject({
      readOnlyHint: true,
    });
  });

  // VAY-2725: with staff's changes switch off but MCP on, only a new hotel's setup changes.
  it("offers only setup changes where only MCP is on, and none where that can't be read", async () => {
    const setupAndBlocks = [...blocks, "hotel_catalog.setup.manage", "booking.settings.manage"];
    const offered = async (setupState?: "on" | "off" | "unknown") => {
      const changes = {
        ...changesFor("off"),
        ...(setupState ? { setupState: vi.fn(async () => setupState) } : {}),
      };
      const names = (await listTools(mcpApp({ permissions: setupAndBlocks, changes }).post)).map(
        (tool) => tool.name,
      );
      return names.filter(
        (name) => name === "property_presentation_set" || name.startsWith("room_block_"),
      );
    };
    const all = (
      await listTools(mcpApp({ permissions: setupAndBlocks, changes: changesFor() }).post)
    ).map((tool) => tool.name);
    expect(all).toEqual(expect.arrayContaining(["property_presentation_set", "room_block_create"]));
    expect(await offered("on")).toEqual(["property_presentation_set"]);
    for (const state of ["off", "unknown", undefined] as const)
      expect(await offered(state)).toEqual([]);
  });

  // VAY-2663: each tool says it runs at once; a money change names its amount back first.
  it("lists a money change with confirmAmount and passes the amount beside its arguments", async () => {
    const reservations = [...granted, "pms.reservation.update", "pms.reservation.read"];
    const changes = changesFor();
    changes.propose.mockResolvedValueOnce({
      ok: false,
      error: { code: "confirm_amount", message: "This change moves 120.00 EUR." },
    } as never);
    const { post } = mcpApp({
      permissions: reservations,
      changes,
      check: { ok: true, connection: { ...connected.connection!, guestData: ["finance"] } },
    });
    const list = modern(2, "tools/list");
    const tools = (await post(list.body, list.headers)).json().result.tools as {
      name: string;
      description: string;
      annotations: Record<string, boolean>;
      inputSchema: { properties: Record<string, unknown> };
    }[];
    const paid = tools.find((tool) => tool.name === "booking_mark_paid")!;
    const note = tools.find((tool) => tool.name === "booking_note_add")!;
    expect(paid.description).toContain("makes the change at once in vayada");
    expect(paid.description).toContain("confirmAmount");
    expect(paid.inputSchema.properties).toHaveProperty("confirmAmount");
    expect(note.description).toContain("makes the change at once in vayada");
    expect(note.description).not.toContain("confirmAmount");
    expect(note.inputSchema.properties).not.toHaveProperty("confirmAmount");
    // A note stays inside vayada; recording a payment is money.
    expect(note.annotations.openWorldHint).toBe(false);
    expect(paid.annotations.openWorldHint).toBe(true);
    // Asking again later records money again: only the note claims the same answer.
    expect(note.annotations.idempotentHint).toBe(true);
    expect(paid.annotations.idempotentHint).toBe(false);
    for (const tool of tools) expect(tool.description).not.toMatch(/say Yes there|tap Yes/);

    const ask = (id: number, confirmAmount?: string) =>
      modern(id, "tools/call", {
        name: "booking_mark_paid",
        arguments: {
          propertyId: WORLD.P1,
          guestBookingId: ROOM,
          settlementMethod: "cash",
          ...(confirmAmount ? { confirmAmount } : {}),
        },
      });
    const first = (await post(ask(4).body, ask(4).headers)).json().result;
    expect(first.isError).toBe(true);
    expect(first.content[0].text).toBe("This change moves 120.00 EUR.");
    await post(ask(5, "120.00 EUR").body, ask(5, "120.00 EUR").headers);
    const requests = changes.propose.mock.calls.map(
      (call) => (call as unknown as [unknown, Record<string, unknown>])[1],
    );
    expect(requests[0]).not.toHaveProperty("confirmAmount");
    expect(requests[1]).toMatchObject({
      action: "booking_mark_paid@1",
      confirmAmount: "120.00 EUR",
      arguments: { propertyId: WORLD.P1, guestBookingId: ROOM, settlementMethod: "cash" },
    });
    expect(requests[1]!.arguments).not.toHaveProperty("confirmAmount");
    // The account's guest data switches go with a money change, so vayada names its amount only
    // where finance figures may go to this AI app (VAY-2663).
    expect(requests[0]).toMatchObject({ guestData: ["finance"] });
    expect(requests[1]).toMatchObject({ guestData: ["finance"] });
  });

  it("offers no change tool while staff's changes switch is off, or without AI changes", async () => {
    const off = mcpApp({ permissions: blocks, changes: changesFor("off") });
    const offNames = (await listTools(off.post)).map((tool) => tool.name);
    expect(offNames).not.toContain("room_block_create");
    expect(offNames).not.toContain("change_status");
    // Reads stay.
    expect(offNames).toContain(action.name);
    const without = mcpApp({ permissions: blocks });
    expect((await listTools(without.post)).map((tool) => tool.name)).not.toContain(
      "room_block_create",
    );
  });

  it("offers prices_change only with the Rooms & Rates right, and the AI sends only the request (VAY-2526)", async () => {
    const rates = [...granted, "pms.rooms_rates.manage"];
    const changes = changesFor();
    const { post } = mcpApp({ permissions: rates, changes });
    const tools = (await (async () => {
      const list = modern(2, "tools/list");
      return (await post(list.body, list.headers)).json().result.tools;
    })()) as { name: string; inputSchema: { properties: Record<string, unknown> } }[];
    const prices = tools.find((tool) => tool.name === "prices_change");
    expect(prices).toBeDefined();
    // vayada reads and keeps the exact prices, minimum stays and revision; the AI never sends them.
    expect(Object.keys(prices!.inputSchema.properties).sort()).toEqual(
      [
        "change",
        "from",
        "minStayNights",
        "propertyId",
        "roomTypeIds",
        "rounding",
        "through",
        "weekdays",
      ].sort(),
    );
    const without = mcpApp({ permissions: blocks, changes: changesFor() });
    expect((await listTools(without.post)).map((tool) => tool.name)).not.toContain("prices_change");

    const ask = modern(4, "tools/call", {
      name: "prices_change",
      arguments: {
        propertyId: WORLD.P1,
        from: "2027-01-12",
        through: "2027-01-14",
        change: { kind: "percent", basisPoints: 1000 },
        rounding: "whole",
      },
    });
    const result = (await post(ask.body, ask.headers)).json().result;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ state: "needs_answer" });
    const [, request] = changes.propose.mock.calls[0]! as unknown as [unknown, { action: string }];
    expect(request).toMatchObject({ action: "prices_change@1" });
  });

  it("saves a reply draft without a Yes, says nobody sent it, and offers the Inbox reads (VAY-2527)", async () => {
    const inbox = [...granted, "pms.inbox.read", "pms.inbox.reply"];
    const saved = operation({
      status: "done",
      action: "inbox_reply_draft_save",
      group: "do",
      expiresAt: null,
    });
    const changes = changesFor("on", saved);
    const { post } = mcpApp({ permissions: inbox, changes });
    const tools = await listTools(post);
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(["inbox_reply_draft_save", "inbox_threads_list", "inbox_thread_get"]),
    );
    // Undo's own inverse is never a tool.
    expect(names).not.toContain("inbox_reply_draft_discard");
    expect(tools.find((tool) => tool.name === "inbox_reply_draft_save")!.annotations).toMatchObject(
      {
        readOnlyHint: false,
        destructiveHint: false,
      },
    );
    const ask = modern(6, "tools/call", {
      name: "inbox_reply_draft_save",
      arguments: { propertyId: WORLD.P1, threadId: ROOM, text: "Your pickup is booked for 13:30." },
    });
    const result = (await post(ask.body, ask.headers)).json().result;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      pendingActionId: PENDING,
      state: "done",
      answerUrl: null,
      answerBy: null,
    });
    expect(result.structuredContent.message).toMatch(/^The reply was saved as a draft/);
    expect(result.structuredContent.message).toContain(
      "nothing reaches the guest until they press Send",
    );
    const [, request] = changes.propose.mock.calls[0]! as unknown as [unknown, { action: string }];
    expect(request).toMatchObject({ action: "inbox_reply_draft_save@1" });
    // Without the reply right, no draft tool.
    const readOnly = mcpApp({ permissions: [...granted, "pms.inbox.read"], changes: changesFor() });
    expect((await listTools(readOnly.post)).map((tool) => tool.name)).not.toContain(
      "inbox_reply_draft_save",
    );
  });

  it("saves a review response draft without a Yes, says nothing is published, and offers the review reads (VAY-2527)", async () => {
    const reviews = [...granted, "pms.inbox.read", "pms.inbox.reply"];
    const saved = operation({
      status: "done",
      action: "review_reply_draft_save",
      group: "do",
      expiresAt: null,
    });
    const changes = changesFor("on", saved);
    const { post } = mcpApp({ permissions: reviews, changes });
    const tools = await listTools(post);
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(["review_reply_draft_save", "reviews_list", "review_get"]),
    );
    expect(names).not.toContain("review_reply_draft_discard");
    // VAY-2532: publishing a response asks the person first, with the same rights.
    expect(names).toContain("review_reply_publish");
    expect(
      tools.find((tool) => tool.name === "review_reply_draft_save")!.annotations,
    ).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    const ask = modern(7, "tools/call", {
      name: "review_reply_draft_save",
      arguments: {
        propertyId: WORLD.P1,
        reviewId: "dddddddd-0000-4000-8000-0000000000e1",
        text: "Thank you!",
      },
    });
    const result = (await post(ask.body, ask.headers)).json().result;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      pendingActionId: PENDING,
      state: "done",
      answerUrl: null,
    });
    expect(result.structuredContent.message).toMatch(/^The response was saved as a draft/);
    expect(result.structuredContent.message).toContain(
      "nothing is published until they press Submit response",
    );
    const [, request] = changes.propose.mock.calls[0]! as unknown as [unknown, { action: string }];
    expect(request).toMatchObject({ action: "review_reply_draft_save@1" });
    const readOnly = mcpApp({ permissions: [...granted, "pms.inbox.read"], changes: changesFor() });
    const readOnlyNames = (await listTools(readOnly.post)).map((tool) => tool.name);
    expect(readOnlyNames).not.toContain("review_reply_draft_save");
    expect(readOnlyNames).not.toContain("review_reply_publish");
  });

  it("answers an ask with the one-tap page's link; nothing in the AI app makes it", async () => {
    const changes = changesFor();
    const { post } = mcpApp({ permissions: blocks, changes });
    const ask = modern(3, "tools/call", {
      name: "room_block_create",
      arguments: {
        propertyId: WORLD.P1,
        roomTypeId: ROOM_TYPE,
        roomIds: [ROOM],
        startsOn: "2027-01-12",
        endsOn: "2027-01-14",
      },
    });
    const result = (await post(ask.body, ask.headers)).json().result;
    expect(result.isError).toBeFalsy();
    const link = `https://next-pms.vayada.com/ai/changes/${PENDING}?property=${WORLD.P1}`;
    expect(result.structuredContent).toMatchObject({
      pendingActionId: PENDING,
      state: "needs_answer",
      answerUrl: link,
      answerBy: "2099-01-01T00:15:00.000Z",
    });
    expect(result.content[0].text).toContain(link);
    expect(result.content[0].text).toContain("a yes typed here changes nothing");
    // The proposer got the tool call's own MCP context and the AI app's client id.
    const [context, request] = changes.propose.mock.calls[0]! as unknown as [
      { delegation: { channel: string; connectionId: string } },
      { action: string; client: string; externalCallId: string },
    ];
    expect(context.delegation).toMatchObject({ channel: "mcp", connectionId: WORLD.CONVERSATION });
    expect(request).toMatchObject({
      action: "room_block_create@1",
      client: CLAUDE,
      externalCallId: "3",
    });
  });

  it("asks for nothing once staff switch changes off, and passes a cap on as the AI app's limit", async () => {
    const block = modern(5, "tools/call", {
      name: "room_block_release",
      arguments: { propertyId: WORLD.P1, blockId: ROOM },
    });
    // Listed while on; switched off before the call reaches the tool.
    const switched = changesFor();
    switched.changesState.mockResolvedValueOnce("on").mockResolvedValue("off");
    const off = mcpApp({ permissions: blocks, changes: switched });
    const refused = (await off.post(block.body, block.headers)).json().result;
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe(
      "AI changes are not available for this vayada account right now.",
    );
    expect(switched.propose).not.toHaveBeenCalled();

    const capped = changesFor();
    capped.propose.mockResolvedValueOnce({
      ok: false,
      error: { code: "limited", message: "10 changes from this AI app are still waiting." },
    } as never);
    const { post } = mcpApp({ permissions: blocks, changes: capped });
    const limited = (await post(block.body, block.headers)).json().result;
    expect(limited.isError).toBe(true);
    expect(limited.content[0].text).toBe("10 changes from this AI app are still waiting.");
  });

  it("tells the AI app how its own change ended, and nothing about anyone else's", async () => {
    const done = operation({ status: "done" });
    const { post, log } = mcpApp({ permissions: blocks, changes: changesFor("on", done) });
    const status = modern(4, "tools/call", {
      name: "change_status",
      arguments: { pendingActionId: PENDING.toUpperCase() },
    });
    const result = (await post(status.body, status.headers)).json().result;
    expect(result.structuredContent).toMatchObject({
      pendingActionId: PENDING,
      state: "done",
      answerUrl: null,
    });
    expect(log.rows.at(-1)).toMatchObject({
      action: "change_status",
      outcome: "ok",
      operationId: PENDING,
    });
    const other = mcpApp({
      permissions: blocks,
      changes: changesFor("on", operation({ connectionId: WORLD.ORG_B })),
    });
    const refused = (await other.post(status.body, status.headers)).json().result;
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe("This AI app asked for no change with this id.");
  });

  it("tells the AI app whether a booking page it asked to publish is live yet, never before it is (VAY-2532 F)", async () => {
    const publish = operation({
      status: "done",
      action: "booking_page_publish",
      result: { operationId: "f1f1f1f1-0000-4000-8000-000000000001", status: "pending" },
    });
    const statusOf = async (
      ran: { status: string; completedAt: string | null; failureCode: string | null } | null,
      stored = publish,
    ) => {
      const publication = vi.fn(async () => ran);
      const { post } = mcpApp({
        permissions: blocks,
        changes: { ...changesFor("on", stored), publication },
      });
      const call = modern(4, "tools/call", {
        name: "change_status",
        arguments: { pendingActionId: PENDING },
      });
      const answer = (await post(call.body, call.headers)).json().result.structuredContent;
      return { answer, publication };
    };
    const publishing = await statusOf({ status: "pending", completedAt: null, failureCode: null });
    expect(publishing.answer).toMatchObject({
      state: "done",
      publication: { state: "publishing", at: null, reason: null },
    });
    expect(publishing.answer.message).toMatch(/it is not live yet/);
    // Read as the person it ran for, for that publication only.
    expect(publishing.publication).toHaveBeenCalledWith(
      expect.objectContaining({ userId: WORLD.OWNER, propertyId: WORLD.P1 }),
      "f1f1f1f1-0000-4000-8000-000000000001",
    );
    const live = await statusOf({
      status: "succeeded",
      completedAt: "2026-12-09T14:03:00.000Z",
      failureCode: null,
    });
    expect(live.answer).toMatchObject({
      publication: { state: "live", at: "2026-12-09T14:03:00.000Z" },
    });
    expect(live.answer.message).toMatch(/the booking page is live \(since 2026-12-09T14:03/);
    const failed = await statusOf({
      status: "failed",
      completedAt: null,
      failureCode: "source_content_changed",
    });
    expect(failed.answer).toMatchObject({
      publication: { state: "failed", reason: "the setup changed while it was being published" },
    });
    expect(failed.answer.message).toMatch(/was not published: the setup changed/);
    // vayada can't tell (the publisher couldn't confirm, or the status can't be read): never "live".
    for (const ran of [{ status: "unknown", completedAt: null, failureCode: null }, null]) {
      const unconfirmed = await statusOf(ran);
      expect(unconfirmed.answer.publication).toEqual({
        state: "unconfirmed",
        at: null,
        reason: null,
      });
      expect(unconfirmed.answer.message).toMatch(/can't confirm whether the page is live/);
      expect(unconfirmed.answer.message).not.toMatch(/is live \(/);
    }
    // A change tool's call that joins the done publish (a retry) hears the same, never "Done".
    const joined = vi.fn(async () => ({ status: "pending", completedAt: null, failureCode: null }));
    const retry = mcpApp({
      permissions: [...blocks, "booking.settings.manage"],
      changes: { ...changesFor("on", publish), publication: joined },
    });
    const ask = modern(5, "tools/call", {
      name: "booking_page_publish",
      arguments: { propertyId: WORLD.P1 },
    });
    const asked = (await retry.post(ask.body, ask.headers)).json().result.structuredContent;
    expect(asked).toMatchObject({ state: "done", publication: { state: "publishing" } });
    expect(asked.message).toMatch(/it is not live yet/);
    // Still waiting, or another change: no publication field.
    expect(
      (await statusOf(null, operation({ action: "booking_page_publish" }))).answer,
    ).not.toHaveProperty("publication");
    expect((await statusOf(null, operation({ status: "done" }))).answer).not.toHaveProperty(
      "publication",
    );
  });

  it("tells the AI app when a person undid its change in vayada, or undid it and made it again (VAY-2642)", async () => {
    const done = operation({ status: "done" });
    const undone = operation({
      id: "aaaaaaaa-0000-4000-8000-0000000000a1",
      status: "done",
      undoesOperationId: done.id,
    });
    const redone = operation({
      id: "aaaaaaaa-0000-4000-8000-0000000000a2",
      status: "done",
      undoesOperationId: undone.id,
    });
    const statusWith = async (undos: AiOperation[]) => {
      const changes = {
        ...changesFor("on", done),
        undo: {
          store: {
            findUndo: vi.fn(
              async (id: string) => undos.find((row) => row.undoesOperationId === id) ?? null,
            ),
          },
          startUndo: vi.fn(),
        },
      };
      const { post } = mcpApp({ permissions: blocks, changes });
      const status = modern(4, "tools/call", {
        name: "change_status",
        arguments: { pendingActionId: PENDING },
      });
      return (await post(status.body, status.headers)).json().result.structuredContent;
    };
    expect(await statusWith([])).not.toHaveProperty("undo");
    expect(await statusWith([undone])).toMatchObject({
      state: "done",
      undo: "undone",
      message: expect.stringMatching(/^Done, then undone: .*back to how it was/),
    });
    expect(await statusWith([undone, redone])).toMatchObject({
      state: "done",
      undo: "redone",
      message: expect.stringMatching(/undone, and then a person made it again in vayada/),
    });
    // An undo that changed nothing: the change stands as done.
    expect(
      await statusWith([{ ...undone, status: "failed", errorCode: "route_failed" }]),
    ).not.toHaveProperty("undo");
    // A price change a person undid (VAY-2641): how many prices are back, and how many stayed.
    const pricesUndone = (kept: number) => ({
      ...undone,
      result: { revision: 9, replayed: false, restored: 12 - kept, kept, keptCells: [] },
    });
    expect(await statusWith([pricesUndone(0)])).toMatchObject({
      undo: "undone",
      prices: { restored: 12, kept: 0 },
      message: expect.stringMatching(/back to how it was/),
    });
    expect(await statusWith([pricesUndone(2)])).toMatchObject({
      undo: "undone",
      prices: { restored: 10, kept: 2 },
      message:
        "Done, then undone: vayada made the change, and later it was undone (by a person in vayada or with undo_change). " +
        "10 of the 12 prices it set are back to how they were; 2 that a person changed since stay as " +
        "they set them. Ask again only if the person still wants it.",
    });
    expect(await statusWith([undone])).not.toHaveProperty("prices");
  });

  // VAY-2663 (decision 279a): a change runs at once, also for an AI app that can open links; the
  // answer says how it went and how to undo it.
  it("makes the change at once with no page to open, and says how to undo it", async () => {
    const opensLinks = { elicitation: { url: {} } };
    const args = {
      propertyId: WORLD.P1,
      roomTypeId: ROOM_TYPE,
      roomIds: [ROOM],
      startsOn: "2027-01-12",
      endsOn: "2027-01-14",
    };
    const changes = changesFor(
      "on",
      operation({ status: "done", action: "room_block_create", actionVersion: 1, group: "do" }),
    );
    const { post } = mcpApp({ permissions: blocks, changes });
    const ask = modern(7, "tools/call", { name: "room_block_create", arguments: args }, opensLinks);
    const asked = (await post(ask.body, ask.headers)).json().result;
    expect(asked.resultType).not.toBe("input_required");
    expect(asked).not.toHaveProperty("inputRequests");
    expect(asked.isError).toBeFalsy();
    expect(asked.structuredContent).toMatchObject({
      pendingActionId: PENDING,
      state: "done",
      answerUrl: null,
      answerBy: null,
    });
    expect(asked.structuredContent.message).toBe(
      "Done: vayada made the change. To undo it, call undo_change with this pendingActionId " +
        "within 7 days, or a person can press Undo in vayada (Settings › AI changes).",
    );
    expect(changes.propose).toHaveBeenCalledTimes(1);
  });

  it("answers a call that comes back for a change asked before VAY-2663 with how it stands", async () => {
    const opensLinks = { elicitation: { url: {} } };
    const args = {
      propertyId: WORLD.P1,
      roomTypeId: ROOM_TYPE,
      roomIds: [ROOM],
      startsOn: "2027-01-12",
      endsOn: "2027-01-14",
    };
    const again = modern(
      8,
      "tools/call",
      {
        name: "room_block_create",
        arguments: args,
        inputResponses: { open_vayada: { action: "accept" } },
        requestState: `vayada-change:${PENDING}`,
      },
      opensLinks,
    );
    // The person tapped Yes on the page of an older change; the AI app calls again with its key.
    const done = changesFor("on", operation({ status: "done", action: "room_block_create" }));
    const after = mcpApp({ permissions: blocks, changes: done });
    const resumed = (await after.post(again.body, again.headers)).json().result;
    expect(resumed.structuredContent).toMatchObject({ pendingActionId: PENDING, state: "done" });
    // Nothing asked again.
    expect(done.propose).not.toHaveBeenCalled();

    // A state naming a change of another tool tells nothing.
    const other = changesFor("on", operation({ status: "done", action: "room_block_release" }));
    const forged = mcpApp({ permissions: blocks, changes: other });
    const refused = (await forged.post(again.body, again.headers)).json().result;
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe("This AI app asked for no change with this id.");
  });
});
