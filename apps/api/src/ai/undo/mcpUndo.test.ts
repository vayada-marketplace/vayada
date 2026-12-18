// undo_change (VAY-2559): an AI app undoes only its own done change, for its own person, with the
// Undo button's checks, and gets the undo's state and nothing else; through the whole /mcp endpoint
// it is offered next to change_status, honestly labelled.
import { randomUUID } from "node:crypto";

import type { PermissionKey } from "@vayada/backend-auth";
import { afterAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../../app.js";
import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { ACTION_FIXTURES } from "../actions/actionFixtures.fixtures.js";
import { WORLD, worldAuthorization, worldContext } from "../actions/actionTestWorld.fixtures.js";
import type { AiOperation, ProposedUndo } from "../executor/operationStore.js";
import { testLimits } from "../limits/limits.fixtures.js";
import type { CheckedConnection } from "../mcp/connections.js";
import type { McpChanges } from "../mcp/mcpChanges.js";
import type { McpTokenClaims } from "../mcp/mcpToken.js";
import { createMcpUndoCalls } from "./mcpUndo.js";

const { OWNER, MEMBER, ORG_A, ORG_B, P1, CONVERSATION } = WORLD;
const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const BLOCK = "eeeeeeee-0000-4000-8000-000000000009";
const NOW = new Date("2026-12-09T09:40:00Z");
const CALENDAR: PermissionKey[] = ["pms.calendar.manage", "pms.calendar.read"];

const BLOCK_ITEM = {
  blockId: BLOCK,
  version: "room-block-v1",
  roomTypeId: DELUXE,
  roomId: R12,
  startsOn: "2026-12-12",
  endsOn: "2026-12-14",
  status: "active",
};

const connection: CheckedConnection = {
  id: CONVERSATION,
  organizationId: ORG_A,
  workosOrgId: "org_wos_a",
  userId: OWNER,
  clientId: CLAUDE,
};

/** The block this AI app made on MCP and the person said yes to, done 10 minutes ago. */
function made(overrides: Partial<AiOperation> = {}): AiOperation {
  return {
    id: randomUUID(),
    organizationId: ORG_A,
    propertyId: P1,
    userId: OWNER,
    surface: "mcp",
    connectionId: CONVERSATION,
    conversationId: null,
    requestScope: "mcp",
    client: CLAUDE,
    action: "room_block_create",
    actionVersion: 1,
    group: "ask",
    businessKey: "key",
    arguments: {
      propertyId: P1,
      roomTypeId: DELUXE,
      roomIds: [R12],
      startsOn: "2026-12-12",
      endsOn: "2026-12-14",
    },
    status: "done",
    closeReason: null,
    expiresAt: null,
    previewSha256: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    attempts: 1,
    stepCursor: 1,
    steps: [],
    result: { propertyId: P1, items: [BLOCK_ITEM] },
    errorCode: null,
    createdAt: "2026-12-09T09:29:00.000Z",
    startedAt: "2026-12-09T09:30:00.000Z",
    finishedAt: "2026-12-09T09:30:01.000Z",
    undoesOperationId: null,
    undoState: null,
    ...overrides,
  };
}

/** Undo's store and executor over `rows`; the undo it starts ends as `endsAs` says (done). */
function undoOver(
  rows: Map<string, AiOperation>,
  endsAs: (undo: AiOperation) => AiOperation = (undo) => ({ ...undo, status: "done" }),
) {
  const newestUndo = (id: string) =>
    [...rows.values()]
      .filter((row) => row.undoesOperationId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  const started: ProposedUndo[] = [];
  return {
    started,
    store: { findUndo: vi.fn(async (id: string) => newestUndo(id)) },
    startUndo: vi.fn(async (undo: ProposedUndo) => {
      started.push(undo);
      const row = endsAs(
        made({
          id: randomUUID(),
          action: undo.action.name,
          actionVersion: undo.action.version,
          group: "do",
          userId: undo.userId,
          client: undo.client,
          arguments: undo.arguments,
          status: "running",
          result: null,
          createdAt: `2026-12-09T09:41:0${started.length}.000Z`,
          finishedAt: NOW.toISOString(),
          undoesOperationId: undo.undoes.id,
        }),
      );
      rows.set(row.id, row);
      return row;
    }),
  };
}

function setUp(
  operations: AiOperation[],
  options: {
    state?: "on" | "off";
    setupState?: "on" | "off";
    endsAs?: Parameters<typeof undoOver>[1];
  } = {},
) {
  const rows = new Map(operations.map((row) => [row.id, row]));
  const undo = undoOver(rows, options.endsAs);
  const changes = {
    find: vi.fn(async (id: string) => rows.get(id) ?? null),
    changesState: vi.fn(async () => options.state ?? "on"),
    ...(options.setupState ? { setupState: vi.fn(async () => options.setupState!) } : {}),
  };
  const log = memoryAiActionLog();
  const calls = createMcpUndoCalls({ changes, undo, limits: testLimits(), log, now: () => NOW });
  const call = async (input: unknown, permissions: PermissionKey[] = CALENDAR) =>
    calls.undo(await worldContext(OWNER, ORG_A, permissions, "mcp"), connection, input, "7");
  return { rows, undo, changes, log, call };
}

describe("undo_change (VAY-2559)", () => {
  it("undoes this AI app's own done change at once, as its person, with the button's inverse", async () => {
    const change = made();
    const { rows, undo, log, call } = setUp([change]);
    const result = await call({ pendingActionId: change.id.toUpperCase() });
    const undone = [...rows.values()].find((row) => row.undoesOperationId === change.id)!;
    expect(result).toEqual({
      ok: true,
      data: {
        pendingActionId: change.id,
        state: "undone",
        undoneAt: NOW.toISOString(),
        message: "Undone: vayada put back what this change changed.",
      },
    });
    expect(undo.started).toEqual([
      {
        undoes: change,
        userId: OWNER,
        client: CLAUDE,
        action: expect.objectContaining({ name: "room_block_release", version: 1 }),
        arguments: { propertyId: P1, blockId: BLOCK, expectedVersion: "room-block-v1" },
      },
    ]);
    // One row for the call: the change's id only, never what the change held.
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({
      action: "undo_change",
      surface: "mcp",
      client: CLAUDE,
      connectionId: CONVERSATION,
      group: "do",
      arguments: { pendingActionId: change.id },
      outcome: "ok",
      operationId: undone.id,
      correlationId: `op_${change.id}`,
      externalCallId: "7",
    });
    expect(JSON.stringify(log.rows[0])).not.toContain(BLOCK);
  });

  it("a second call gets that undo, done or running, and never undoes twice", async () => {
    const change = made();
    const { undo, call } = setUp([change]);
    await call({ pendingActionId: change.id });
    const again = await call({ pendingActionId: change.id });
    expect(again).toMatchObject({ ok: true, data: { state: "undone" } });
    expect(undo.startUndo).toHaveBeenCalledTimes(1);

    const slow = made();
    const running = setUp([slow], { endsAs: (row) => row });
    expect(await running.call({ pendingActionId: slow.id })).toMatchObject({
      ok: true,
      data: { state: "running", undoneAt: null },
    });
    expect(await running.call({ pendingActionId: slow.id })).toMatchObject({
      data: { state: "running" },
    });
    expect(running.undo.startUndo).toHaveBeenCalledTimes(1);
  });

  it("never starts a second undo after one vayada can't tell went through", async () => {
    const change = made();
    const { undo, call } = setUp([change], {
      endsAs: (row) => ({ ...row, status: "failed", errorCode: "gave_up" }),
    });
    expect(await call({ pendingActionId: change.id })).toMatchObject({
      ok: true,
      data: { state: "unsure", undoneAt: null },
    });
    expect(await call({ pendingActionId: change.id })).toMatchObject({
      ok: true,
      data: { state: "unsure" },
    });
    expect(undo.startUndo).toHaveBeenCalledTimes(1);
  });

  it("after a person's Redo in vayada, says redone and undoes nothing", async () => {
    const change = made();
    const { rows, undo, log, call } = setUp([change]);
    await call({ pendingActionId: change.id });
    const undone = [...rows.values()].find((row) => row.undoesOperationId === change.id)!;
    // The person's Redo: the undo of that undo, still running, then done.
    const redo = made({
      id: randomUUID(),
      surface: "in_app",
      connectionId: null,
      conversationId: CONVERSATION,
      status: "running",
      createdAt: "2026-12-09T09:50:00.000Z",
      undoesOperationId: undone.id,
    });
    rows.set(redo.id, redo);
    expect(await call({ pendingActionId: change.id })).toMatchObject({
      data: { state: "undone" },
    });
    rows.set(redo.id, { ...redo, status: "done" });
    expect(await call({ pendingActionId: change.id })).toEqual({
      ok: true,
      data: {
        pendingActionId: change.id,
        state: "redone",
        undoneAt: null,
        message:
          "Not undone: it was undone, and then a person in vayada made the change again. It stands now, and it can't be undone again. Nothing was changed.",
      },
    });
    expect(undo.startUndo).toHaveBeenCalledTimes(1);
    expect(log.rows.at(-1)).toMatchObject({ outcome: "ok", operationId: undone.id });
  });

  it("finds nothing of another AI app, person, account or of the in-app assistant", async () => {
    const others = [
      made({ connectionId: randomUUID() }),
      made({ userId: MEMBER }),
      made({ organizationId: ORG_B }),
      made({ surface: "in_app", connectionId: null, conversationId: CONVERSATION }),
    ];
    const { undo, log, call } = setUp(others);
    for (const other of others) {
      expect(await call({ pendingActionId: other.id })).toEqual({
        ok: false,
        error: { code: "not_found", message: "This AI app made no change with this id." },
      });
    }
    expect(await call({ pendingActionId: "not-an-id" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(undo.startUndo).not.toHaveBeenCalled();
    expect(log.rows.map((row) => [row.outcome, row.errorCode, row.operationId])).toEqual([
      ...others.map(() => ["invalid", "not_found", null]),
      ["invalid", "invalid_input", null],
    ]);
  });

  it("runs nothing for a change too old, not made, or itself an undo", async () => {
    const old = made({ finishedAt: "2026-12-01T09:30:01.000Z" });
    const waiting = made({ status: "pending", finishedAt: null });
    const anUndo = made({ undoesOperationId: randomUUID() });
    const { undo, log, call } = setUp([old, waiting, anUndo]);
    expect(await call({ pendingActionId: old.id })).toMatchObject({
      ok: true,
      data: {
        state: "too_late",
        message: "It's too late to undo this change. Nothing was changed.",
      },
    });
    expect(await call({ pendingActionId: waiting.id })).toMatchObject({
      data: { state: "not_done" },
    });
    expect(await call({ pendingActionId: anUndo.id })).toMatchObject({
      data: { state: "not_undoable" },
    });
    expect(undo.startUndo).not.toHaveBeenCalled();
    expect(log.rows.map((row) => [row.outcome, row.errorCode])).toEqual([
      ["refused", "too_late"],
      ["refused", "not_done"],
      ["refused", "not_undoable"],
    ]);
  });

  it("refuses when the person may not make the undo now", async () => {
    const change = made();
    const { undo, log, call } = setUp([change]);
    expect(await call({ pendingActionId: change.id }, ["pms.calendar.read"])).toEqual({
      ok: false,
      error: {
        code: "not_allowed",
        message: "The person's vayada access doesn't allow undoing this. Nothing was changed.",
      },
    });
    expect(undo.startUndo).not.toHaveBeenCalled();
    expect(log.rows[0]).toMatchObject({ outcome: "denied", errorCode: "not_allowed" });
  });

  it("says so when a person changed it since: it stays as they left it", async () => {
    const change = made();
    const { call } = setUp([change], {
      endsAs: (row) => ({ ...row, status: "failed", errorCode: "block_changed" }),
    });
    expect(await call({ pendingActionId: change.id })).toMatchObject({
      ok: true,
      data: {
        state: "changed",
        undoneAt: null,
        message: expect.stringContaining("Nothing was changed"),
      },
    });
  });

  it("says how many prices came back, and how many a person changed since (VAY-2641)", async () => {
    const change = made({
      action: "prices_change",
      arguments: { propertyId: P1, from: "2026-12-20", through: "2026-12-29", minStayNights: 2 },
      result: { revision: 8 },
    });
    const undone = (kept: number) =>
      made({
        action: "prices_change_undo",
        group: "do",
        arguments: { propertyId: P1, baseRevision: 7, changeRevision: 8, chargesStatement: false },
        result: { revision: 9, replayed: false, restored: 20 - kept, kept, keptCells: [] },
        finishedAt: NOW.toISOString(),
        undoesOperationId: change.id,
      });
    const all = setUp([change, undone(0)]);
    expect(await all.call({ pendingActionId: change.id })).toEqual({
      ok: true,
      data: {
        pendingActionId: change.id,
        state: "undone",
        undoneAt: NOW.toISOString(),
        message:
          "Undone: all 20 prices and minimum stays this change set are back to how they were.",
        prices: { restored: 20, kept: 0 },
      },
    });
    // That undo, never a second one.
    expect(all.undo.startUndo).not.toHaveBeenCalled();
    const some = setUp([change, undone(3)]);
    expect(await some.call({ pendingActionId: change.id })).toMatchObject({
      ok: true,
      data: {
        state: "undone",
        message:
          "Undone: 17 of the 20 prices and minimum stays this change set are back to how they " +
          "were. 3 that a person changed since stay as they set them.",
        prices: { restored: 17, kept: 3 },
      },
    });
    // Counts only: never which rooms, rates or nights.
    expect(JSON.stringify(await some.call({ pendingActionId: change.id }))).not.toContain(
      "keptCells",
    );
    // Other changes carry no counts.
    const block = made();
    const other = setUp([block, made({ group: "do", undoesOperationId: block.id })]);
    expect((await other.call({ pendingActionId: block.id })) as never).not.toHaveProperty(
      "data.prices",
    );
  });

  it("undoes a setup change only while the booking page isn't live (VAY-2725)", async () => {
    const summary = "A quiet villa above the rice fields, ten minutes from the beach.";
    const presentation = () =>
      made({
        action: "property_presentation_set",
        arguments: {
          propertyId: P1,
          expectedProfileRevision: 4,
          locale: "en",
          media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
          shortDescription: `${summary} Now with a pool.`,
          amenities: { reviewed: true, keys: ["wifi", "swimming_pool"] },
        },
        undoState: { shortDescription: summary, amenities: { reviewed: true, keys: ["wifi"] } },
        result: {
          propertyId: P1,
          profileRevision: 5,
          profile: {
            locale: "en",
            shortDescription: `${summary} Now with a pool.`,
            amenities: { keys: ["wifi", "swimming_pool"] },
            media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
          },
          outcome: "updated",
        },
      });
    const SETUP: PermissionKey[] = ["hotel_catalog.setup.manage", "booking.settings.manage"];
    for (const live of [true, null]) {
      const change = presentation();
      const { undo, log, call } = setUp([change]);
      Object.assign(undo, { bookingPageLive: vi.fn(async () => live) });
      expect(await call({ pendingActionId: change.id }, SETUP)).toMatchObject({
        ok: true,
        data: {
          state: "hotel_live",
          message: expect.stringMatching(/^Not undone: this hotel's booking page is live/),
        },
      });
      expect(undo.startUndo).not.toHaveBeenCalled();
      expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "hotel_live" });
    }
    const change = presentation();
    const { undo, call } = setUp([change]);
    Object.assign(undo, { bookingPageLive: vi.fn(async () => false) });
    expect(await call({ pendingActionId: change.id }, SETUP)).toMatchObject({
      ok: true,
      data: { state: "undone" },
    });
    expect(undo.started[0]).toMatchObject({
      action: { name: "property_presentation_set", version: 1 },
      arguments: { expectedProfileRevision: 5, shortDescription: summary },
    });
    // VAY-2725: with staff's changes switch off but MCP on, a setup change is still undone; any
    // other change is not; with MCP off too, nothing is read.
    const offChange = presentation();
    const off = setUp([offChange, made()], { state: "off", setupState: "on" });
    Object.assign(off.undo, { bookingPageLive: vi.fn(async () => false) });
    expect(await off.call({ pendingActionId: offChange.id }, SETUP)).toMatchObject({
      ok: true,
      data: { state: "undone" },
    });
    const other = [...off.rows.values()].find((row) => row.action !== "property_presentation_set")!;
    expect(await off.call({ pendingActionId: other.id })).toMatchObject({
      ok: false,
      error: { code: "switched_off" },
    });
    // ... before anything about it is told or read for its undo.
    expect(off.undo.store.findUndo).not.toHaveBeenCalledWith(other.id);
    const allOffChange = presentation();
    const allOff = setUp([allOffChange], { state: "off", setupState: "off" });
    expect(await allOff.call({ pendingActionId: allOffChange.id }, SETUP)).toMatchObject({
      ok: false,
      error: { code: "switched_off" },
    });
    expect(allOff.changes.find).not.toHaveBeenCalled();
  });

  it("leaves prices that need the charges statement to the person, in vayada (VAY-2641)", async () => {
    const prices = (chargesStatement: boolean) =>
      made({
        action: "prices_change",
        arguments: {
          propertyId: P1,
          from: "2026-12-12",
          through: "2026-12-14",
          change: { kind: "percent", basisPoints: 1000 },
          rounding: "whole",
          expectedRevision: 7,
          planSha256: "a".repeat(64),
          priceCount: 6,
          minStayCount: 0,
          chargesStatement,
        },
        result: { revision: 8, replayed: false, prices: 6, minStay: 0 },
      });
    const RATES: PermissionKey[] = ["pms.rooms_rates.manage", "pms.rooms_rates.read"];
    const statement = prices(true);
    const { undo, log, call } = setUp([statement]);
    expect(await call({ pendingActionId: statement.id }, RATES)).toEqual({
      ok: true,
      data: {
        pendingActionId: statement.id,
        state: "undo_in_vayada",
        undoneAt: null,
        message: expect.stringMatching(
          /^Not undone: this hotel's prices need the person to confirm they include all mandatory taxes and fees, so only the person can undo this change, with Undo in vayada .*Nothing was changed\.$/,
        ),
      },
    });
    expect(undo.startUndo).not.toHaveBeenCalled();
    expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "undo_in_vayada" });
    // At a hotel with a fixed charge policy, the AI app undoes it.
    const fixed = prices(false);
    const other = setUp([fixed]);
    expect(await other.call({ pendingActionId: fixed.id }, RATES)).toMatchObject({
      ok: true,
      data: { state: "undone" },
    });
    expect(other.undo.started.map((each) => each.arguments)).toEqual([
      { propertyId: P1, baseRevision: 7, changeRevision: 8, chargesStatement: false },
    ]);
  });

  it("reads nothing while staff's AI changes switch is off", async () => {
    const change = made();
    const { changes, undo, call } = setUp([change], { state: "off" });
    expect(await call({ pendingActionId: change.id })).toMatchObject({
      ok: false,
      error: { code: "switched_off" },
    });
    expect(changes.find).not.toHaveBeenCalled();
    expect(undo.startUndo).not.toHaveBeenCalled();
  });
});

describe("undo_change on /mcp (VAY-2559)", () => {
  const fixture = ACTION_FIXTURES.find((candidate) => candidate.action.startsWith("rooms_list@"))!;
  const claims: McpTokenClaims = {
    subject: OWNER,
    workosOrgId: null,
    consentId: "consent_1",
    clientId: CLAUDE,
    expiresAt: 4_102_444_800,
  };
  const apps: { close(): Promise<unknown> }[] = [];
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
  });

  function mcpApp(changes: McpChanges, permissions: PermissionKey[] = CALENDAR) {
    const app = buildApp({
      logger: false,
      ...fixture.appOptions(),
      auth: worldAuthorization(permissions).auth,
      aiLimits: testLimits(),
      mcp: {
        resource: "http://localhost:8787/mcp",
        authorizationServer: "https://auth.example.test",
        perIpLimitPerMinute: 1_000,
        verify: async () => claims,
        connections: { check: async () => ({ ok: true as const, connection }) },
        actionLog: memoryAiActionLog(),
        changes,
      },
    });
    apps.push(app);
    return (id: number, method: string, params: Record<string, unknown> = {}) =>
      app.inject({
        method: "POST",
        url: "/mcp",
        headers: {
          host: "localhost:8787",
          authorization: "Bearer token",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
        },
        payload: {
          jsonrpc: "2.0",
          id,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        },
      });
  }

  const changesOver = (rows: Map<string, AiOperation>, withUndo = true): McpChanges => ({
    propose: vi.fn(),
    find: async (id: string) => rows.get(id) ?? null,
    changesState: async () => "on",
    pmsOrigin: "https://next-pms.vayada.com",
    ...(withUndo ? { undo: undoOver(rows) } : {}),
  });
  const names = async (post: ReturnType<typeof mcpApp>) =>
    ((await post(2, "tools/list")).json().result.tools as { name: string }[]).map(
      (tool) => tool.name,
    );

  it("is offered next to change_status, honestly labelled, and undoes the AI app's own change", async () => {
    // Done a minute ago (the endpoint runs on the wall clock), for nights still to come.
    const later = { ...BLOCK_ITEM, startsOn: "2099-01-12", endsOn: "2099-01-14" };
    const change = made({
      finishedAt: new Date(Date.now() - 60_000).toISOString(),
      result: { propertyId: P1, items: [later] },
    });
    const rows = new Map([[change.id, change]]);
    const post = mcpApp(changesOver(rows));
    const tools = (await post(2, "tools/list")).json().result.tools as {
      name: string;
      annotations: Record<string, boolean>;
    }[];
    expect(tools.find((tool) => tool.name === "undo_change")?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    const result = (
      await post(3, "tools/call", {
        name: "undo_change",
        arguments: { pendingActionId: change.id },
      })
    ).json().result;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ pendingActionId: change.id, state: "undone" });
  });

  it("is not offered without Undo, or to a person who may ask for no change", async () => {
    expect(await names(mcpApp(changesOver(new Map(), false)))).not.toContain("undo_change");
    expect(await names(mcpApp(changesOver(new Map()), ["pms.calendar.read"]))).not.toContain(
      "undo_change",
    );
  });
});
