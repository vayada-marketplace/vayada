// Who may undo an AI change, and what Undo does (VAY-2559), on the real auth plugin with the test
// world's people: only the person the AI asked, in a vayada app, with the rights the undo needs.
import { randomUUID } from "node:crypto";

import {
  backendAuthPlugin,
  createFakeVerifier,
  type PermissionKey,
  type VerifiedSession,
} from "@vayada/backend-auth";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { WORLD, worldAuthorization, worldIdentity } from "../actions/actionTestWorld.fixtures.js";
import type { AiOperation, ProposedUndo } from "../executor/operationStore.js";
import { undoPlan } from "./undoPlan.js";
import { registerUndoRoutes, undoView, type UndoAnswer } from "./undoRoutes.js";

const { OWNER, MEMBER, ORG_A, P1, CONVERSATION } = WORLD;
const ORIGIN = "https://pms.example.test";
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const BLOCK = "eeeeeeee-0000-4000-8000-000000000009";
const BLOCK_AGAIN = "eeeeeeee-0000-4000-8000-00000000000a";
const NOW = new Date("2026-12-09T09:40:00Z");
const UNTIL = "2026-12-16T09:30:01.000Z";

const blockItem = (overrides: Record<string, unknown> = {}) => ({
  blockId: BLOCK,
  version: "room-block-v1",
  roomTypeId: DELUXE,
  roomId: R12,
  startsOn: "2026-12-12",
  endsOn: "2026-12-14",
  status: "active",
  ...overrides,
});

/** The block the AI made, done 10 minutes ago. */
function made(overrides: Partial<AiOperation> = {}): AiOperation {
  return {
    id: randomUUID(),
    organizationId: ORG_A,
    propertyId: P1,
    userId: OWNER,
    surface: "in_app",
    connectionId: null,
    conversationId: CONVERSATION,
    requestScope: "turn-1",
    client: "vayada:pms",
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
    result: { propertyId: P1, items: [blockItem()] },
    errorCode: null,
    createdAt: "2026-12-09T09:29:00.000Z",
    startedAt: "2026-12-09T09:30:00.000Z",
    finishedAt: "2026-12-09T09:30:01.000Z",
    undoesOperationId: null,
    undoState: null,
    ...overrides,
  };
}

/** The route's answer to what the fake executor runs: the block released, or made again. */
const routeAnswer = (undo: ProposedUndo) =>
  undo.action.name === "room_block_release"
    ? { propertyId: P1, items: [blockItem({ status: "released", version: "room-block-v2" })] }
    : undo.action.name === "room_block_create"
      ? { propertyId: P1, items: [blockItem({ blockId: BLOCK_AGAIN, version: "room-block-v3" })] }
      : null;

const session = (workosUserId: string, workosOrgId: string, sessionId: string | null) => ({
  workosUserId,
  workosOrgId,
  sessionId,
  expiresAt: Math.floor(Date.now() / 1000) + 3600,
});
const TOKENS = new Map<string, VerifiedSession>([
  ["owner", session(`wos_${OWNER}`, "org_wos_a", "session_owner")],
  ["owner-machine", session(`wos_${OWNER}`, "org_wos_a", null)],
  ["member", session(`wos_${MEMBER}`, "org_wos_a", "session_member")],
  [
    "owner-impersonated",
    { ...session(`wos_${OWNER}`, "org_wos_a", "session_impersonated"), impersonated: true },
  ],
]);
const CALENDAR: PermissionKey[] = ["pms.calendar.manage", "pms.calendar.read"];

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setUp(
  operations: AiOperation[],
  options: {
    permissions?: PermissionKey[];
    /** How the undo it starts ends ("done" unless said). */
    endsAs?: (undo: AiOperation) => AiOperation;
    startFails?: boolean;
    /** The hotel's time zone, as the store reads it from its location. */
    timeZone?: string;
  } = {},
) {
  const rows = new Map(operations.map((row) => [row.id, row]));
  const undos: ProposedUndo[] = [];
  const newestUndo = (id: string) =>
    [...rows.values()]
      .filter((row) => row.undoesOperationId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  app = Fastify({ logger: false });
  await app.register(backendAuthPlugin, {
    verifier: createFakeVerifier(TOKENS),
    repository: worldIdentity,
    authorizationResolver: worldAuthorization(options.permissions ?? CALENDAR).resolver,
  });
  await app.register(registerUndoRoutes, {
    prefix: "/api/ai",
    store: {
      find: async (id) => rows.get(id) ?? null,
      findUndo: async (id) => newestUndo(id),
      propertyTimeZone: async (propertyId) =>
        propertyId === P1 ? (options.timeZone ?? null) : null,
    },
    async startUndo(undo) {
      undos.push(undo);
      if (options.startFails) throw new Error("AI operation store query failed (57P01)");
      const live = newestUndo(undo.undoes.id);
      if (live && (live.status === "running" || live.status === "done")) return live;
      const row = (options.endsAs ?? ((r) => ({ ...r, status: "done" as const })))(
        made({
          id: randomUUID(),
          action: undo.action.name,
          actionVersion: undo.action.version,
          group: "do",
          userId: undo.userId,
          client: undo.client,
          arguments: undo.arguments,
          status: "running",
          result: routeAnswer(undo),
          createdAt: `2026-12-09T09:41:0${undos.length}.000Z`,
          startedAt: NOW.toISOString(),
          finishedAt: NOW.toISOString(),
          undoesOperationId: undo.undoes.id,
        }),
      );
      rows.set(row.id, row);
      return row;
    },
    allowedOrigins: [ORIGIN],
    now: () => NOW,
  });
  await app.ready();
  const headers = (token: string, origin: string | null) => ({
    authorization: `Bearer ${token}`,
    ...(origin ? { origin } : {}),
  });
  return {
    rows,
    undos,
    get: (id: string, token = "owner", origin: string | null = ORIGIN) =>
      app!.inject({
        method: "GET",
        url: `/api/ai/pending-actions/${id}/undo`,
        headers: headers(token, origin),
      }),
    undo: (id: string, token = "owner", origin: string | null = ORIGIN, body?: unknown) =>
      app!.inject({
        method: "POST",
        url: `/api/ai/pending-actions/${id}/undo`,
        headers: headers(token, origin),
        ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
      }),
    redo: (id: string, token = "owner", origin: string | null = ORIGIN, body?: unknown) =>
      app!.inject({
        method: "POST",
        url: `/api/ai/pending-actions/${id}/redo`,
        headers: headers(token, origin),
        ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
      }),
  };
}

describe("Undo of a done AI change (VAY-2559)", () => {
  it("shows Undo on a done change, and runs its inverse once, as the person", async () => {
    const op = made();
    const { get, undo, undos } = await setUp([op]);
    const before = await get(op.id);
    expect(before.statusCode).toBe(200);
    expect(before.json<UndoAnswer>()).toEqual({
      id: op.id,
      undo: { state: "available", until: UNTIL, undoneAt: null },
    });
    const response = await undo(op.id);
    expect(response.statusCode).toBe(200);
    expect(response.json<UndoAnswer>()).toEqual({
      id: op.id,
      undo: {
        state: "undone",
        until: null,
        undoneAt: NOW.toISOString(),
        // Redo: 7 days after the undo.
        redo: { state: "available", until: "2026-12-16T09:40:00.000Z", undoneAt: null },
      },
    });
    // The block's release, at the version the AI's block was made with.
    expect(undos).toEqual([
      {
        undoes: op,
        userId: OWNER,
        client: "vayada_app",
        action: expect.objectContaining({ key: "room_block_release@1" }),
        arguments: { propertyId: P1, blockId: BLOCK, expectedVersion: "room-block-v1" },
      },
    ]);
    // A second press: undone already, nothing runs again.
    const again = await undo(op.id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "already_undone", undo: { state: "undone" } });
    expect(undos).toHaveLength(1);
    expect((await get(op.id)).json()).toMatchObject({ undo: { state: "undone" } });
  });

  it("says when a person changed it since, and lets Undo be pressed again", async () => {
    const op = made();
    const { get, undo, undos } = await setUp([op], {
      endsAs: (row) => ({ ...row, status: "failed", errorCode: "version_conflict" }),
    });
    expect((await undo(op.id)).json()).toMatchObject({
      undo: { state: "changed", until: UNTIL },
    });
    expect((await get(op.id)).json()).toMatchObject({ undo: { state: "changed" } });
    expect((await undo(op.id)).statusCode).toBe(200);
    expect(undos).toHaveLength(2);
  });

  it("counts the nights on the hotel's own calendar", async () => {
    // 09:40 UTC on 9 Dec is still 8 Dec, 23:40, in Honolulu: a block whose last night is the 8th
    // can still be given back there, not by UTC's date.
    const op = made({ result: { propertyId: P1, items: [blockItem({ endsOn: "2026-12-08" })] } });
    const inHonolulu = await setUp([op], { timeZone: "Pacific/Honolulu" });
    expect((await inHonolulu.get(op.id)).json()).toMatchObject({ undo: { state: "available" } });
    await app?.close();
    const inUtc = await setUp([op]);
    expect((await inUtc.get(op.id)).json()).toMatchObject({ undo: { state: "too_late" } });
  });

  it("never starts a second undo after one vayada can't tell went through", async () => {
    const op = made();
    const { get, undo, undos } = await setUp([op], {
      endsAs: (row) => ({ ...row, status: "failed", errorCode: "gave_up" }),
    });
    expect((await undo(op.id)).json()).toMatchObject({ undo: { state: "unsure", until: null } });
    const again = await undo(op.id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "unsure", undo: { state: "unsure", until: null } });
    expect((await get(op.id)).json()).toMatchObject({ undo: { state: "unsure", until: null } });
    expect(undos).toHaveLength(1);
  });

  it("undoes only for the person the AI asked, in their own vayada session", async () => {
    const op = made();
    const { get, undo, undos } = await setUp([op]);
    expect((await undo(op.id, "member")).json()).toMatchObject({ code: "not_your_change" });
    expect((await undo(op.id, "owner-impersonated")).json()).toMatchObject({
      code: "impersonated",
    });
    expect((await undo(op.id, "owner-machine")).json()).toMatchObject({
      code: "first_party_only",
    });
    expect((await undo(op.id, "owner", "https://evil.example.test")).statusCode).toBe(403);
    expect((await undo(op.id, "owner", null)).statusCode).toBe(403);
    expect((await undo(op.id, "owner", ORIGIN, { force: true })).statusCode).toBe(422);
    expect((await undo("not-a-uuid")).statusCode).toBe(404);
    expect((await undo(randomUUID())).statusCode).toBe(404);
    expect(undos).toEqual([]);
    // Staff signed in as the person may look.
    expect((await get(op.id, "owner-impersonated")).statusCode).toBe(200);
    expect((await get(op.id, "member")).json()).toMatchObject({ code: "not_your_change" });
  });

  it("lets the account's owner undo a staff member's change, with the owner's own rights", async () => {
    // MEMBER (a hotel manager) asked; OWNER (the account's owner) presses Undo.
    const theirs = made({ userId: MEMBER });
    const { get, undo, undos } = await setUp([theirs]);
    expect((await get(theirs.id)).json()).toMatchObject({ undo: { state: "available" } });
    const response = await undo(theirs.id);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: theirs.id, undo: { state: "undone" } });
    expect(undos).toHaveLength(1);
    // The undo is the owner's: it runs as them, and the audit names them.
    expect(undos[0]).toMatchObject({ userId: OWNER, client: "vayada_app" });

    // A staff member can't undo the owner's change, nor anyone else's.
    const owners = made();
    const second = await setUp([owners]);
    expect((await second.undo(owners.id, "member")).json()).toMatchObject({
      code: "not_your_change",
    });
    expect(second.undos).toEqual([]);
  });

  it("refuses a change of another account", async () => {
    const op = made({ organizationId: WORLD.ORG_B });
    const { undo, undos } = await setUp([op]);
    expect((await undo(op.id)).json()).toMatchObject({ code: "other_account" });
    expect(undos).toEqual([]);
  });

  it("needs the rights of the inverse change now", async () => {
    const op = made();
    const { undo, undos } = await setUp([op], { permissions: ["pms.calendar.read"] });
    const response = await undo(op.id);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "not_allowed" });
    expect(undos).toEqual([]);
  });

  it("refuses a change that has no Undo, or whose time or nights have passed", async () => {
    const waiting = made({
      status: "pending",
      finishedAt: null,
      expiresAt: "2026-12-09T09:55:00Z",
    });
    const old = made({ finishedAt: "2026-12-02T09:40:00.000Z" });
    const past = made({
      result: { items: [blockItem({ startsOn: "2026-12-01", endsOn: "2026-12-08" })] },
    });
    const { get, undo, undos } = await setUp([waiting, old, past]);
    expect((await undo(waiting.id)).json()).toMatchObject({ code: "not_undoable", undo: null });
    expect((await get(waiting.id)).json()).toEqual({ id: waiting.id, undo: null });
    for (const op of [old, past]) {
      const response = await undo(op.id);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: "too_late",
        undo: { state: "too_late", until: null },
      });
    }
    expect(undos).toEqual([]);
  });

  it("undoes prices that need the charges statement only with it, given by the press (VAY-2641)", async () => {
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
    const statement = prices(true);
    const fixed = prices(false);
    const { get, undo, undos } = await setUp([statement, fixed], {
      permissions: ["pms.rooms_rates.manage", "pms.rooms_rates.read"],
    });
    // The app shows the statement under Undo.
    expect((await get(statement.id)).json<UndoAnswer>()).toEqual({
      id: statement.id,
      undo: {
        state: "available",
        until: UNTIL,
        undoneAt: null,
        what: "prices",
        chargesStatement: true,
      },
    });
    expect((await get(fixed.id)).json<UndoAnswer>()).toEqual({
      id: fixed.id,
      undo: { state: "available", until: UNTIL, undoneAt: null, what: "prices" },
    });
    // Without it, or with anything else, nothing runs.
    const without = await undo(statement.id);
    expect(without.statusCode).toBe(422);
    expect(without.json()).toMatchObject({
      code: "charges_statement_needed",
      undo: { state: "available", chargesStatement: true },
    });
    for (const body of [{ chargesStatement: false }, { chargesStatement: true, force: true }]) {
      const response = await undo(statement.id, "owner", ORIGIN, body);
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ code: "invalid_body" });
    }
    expect(undos).toEqual([]);
    // The press under the statement gives it, for these prices only.
    const pressed = await undo(statement.id, "owner", ORIGIN, { chargesStatement: true });
    expect(pressed.statusCode).toBe(200);
    expect(pressed.json()).toMatchObject({ undo: { state: "undone", redo: null } });
    expect(await undo(fixed.id)).toMatchObject({ statusCode: 200 });
    expect(
      undos.map((each) => [`${each.action.name}@${each.action.version}`, each.arguments]),
    ).toEqual([
      [
        "prices_change_undo@1",
        { propertyId: P1, baseRevision: 7, changeRevision: 8, chargesStatement: true },
      ],
      [
        "prices_change_undo@1",
        { propertyId: P1, baseRevision: 7, changeRevision: 8, chargesStatement: false },
      ],
    ]);
  });

  it("answers 503 without detail when the undo can't start", async () => {
    const op = made();
    const { undo } = await setUp([op], { startFails: true });
    const response = await undo(op.id);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: "unavailable" });
    expect(response.body).not.toContain("57P01");
  });
});

describe("Redo of an undone AI change (VAY-2559)", () => {
  it("redoes an undone change once, as the person, with the undo's versions", async () => {
    const op = made();
    const { get, undo, redo, undos } = await setUp([op]);
    // Nothing undone yet: nothing to redo.
    const early = await redo(op.id);
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ code: "not_undone", undo: { state: "available" } });
    expect((await undo(op.id)).statusCode).toBe(200);
    const response = await redo(op.id);
    expect(response.statusCode).toBe(200);
    expect(response.json<UndoAnswer>()).toEqual({
      id: op.id,
      undo: {
        state: "undone",
        until: null,
        undoneAt: NOW.toISOString(),
        redo: { state: "undone", until: null, undoneAt: NOW.toISOString() },
      },
    });
    // The block made again for its nights, as the person, from the undo the Undo ran.
    expect(undos[1]).toEqual({
      undoes: expect.objectContaining({ undoesOperationId: op.id, status: "done" }),
      userId: OWNER,
      client: "vayada_app",
      action: expect.objectContaining({ key: "room_block_create@1" }),
      arguments: {
        propertyId: P1,
        roomTypeId: DELUXE,
        roomIds: [R12],
        startsOn: "2026-12-12",
        endsOn: "2026-12-14",
      },
    });
    // Once: a second Redo runs nothing, and the change can't be undone again.
    const again = await redo(op.id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({
      code: "already_redone",
      undo: { redo: { state: "undone" } },
    });
    expect((await undo(op.id)).json()).toMatchObject({ code: "already_undone" });
    expect(undos).toHaveLength(2);
    expect((await get(op.id)).json()).toMatchObject({ undo: { redo: { state: "undone" } } });
  });

  it("redoes for the same people as Undo, with an empty body", async () => {
    const op = made();
    const { undo, redo, undos } = await setUp([op]);
    await undo(op.id);
    expect((await redo(op.id, "member")).json()).toMatchObject({ code: "not_your_change" });
    expect((await redo(op.id, "owner-impersonated")).json()).toMatchObject({
      code: "impersonated",
    });
    expect((await redo(op.id, "owner", "https://evil.example.test")).statusCode).toBe(403);
    expect((await redo(op.id, "owner", ORIGIN, { force: true })).statusCode).toBe(422);
    expect(undos).toHaveLength(1);
  });

  it("says when a person changed it since the undo, and lets Redo be pressed again", async () => {
    const op = made();
    const { redo, undo, undos } = await setUp([op], {
      endsAs: (row) =>
        row.action === "room_block_create"
          ? { ...row, status: "failed", errorCode: "rooms_conflict" }
          : { ...row, status: "done" },
    });
    await undo(op.id);
    expect((await redo(op.id)).json()).toMatchObject({
      undo: { state: "undone", redo: { state: "changed", until: "2026-12-16T09:40:00.000Z" } },
    });
    expect((await redo(op.id)).statusCode).toBe(200);
    expect(undos).toHaveLength(3);
  });

  it("never starts a second Redo after one vayada can't tell went through", async () => {
    const op = made();
    const { redo, undo, undos } = await setUp([op], {
      endsAs: (row) =>
        row.undoesOperationId === op.id
          ? { ...row, status: "done" }
          : { ...row, status: "failed", errorCode: "gave_up" },
    });
    expect((await undo(op.id)).statusCode).toBe(200);
    expect((await redo(op.id)).json()).toMatchObject({
      undo: { state: "undone", redo: { state: "unsure", until: null } },
    });
    const again = await redo(op.id);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "unsure" });
    expect(undos).toHaveLength(2);
  });

  it("refuses a Redo whose time has passed", async () => {
    const op = made({ finishedAt: "2026-12-01T09:30:01.000Z" });
    const undone = made({
      action: "room_block_release",
      group: "do",
      undoesOperationId: op.id,
      arguments: { propertyId: P1, blockId: BLOCK, expectedVersion: "room-block-v1" },
      result: { propertyId: P1, items: [blockItem({ status: "released" })] },
      finishedAt: "2026-12-02T09:30:00.000Z",
    });
    const { redo, undos } = await setUp([op, undone]);
    const response = await redo(op.id);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "too_late",
      undo: { state: "undone", redo: { state: "too_late" } },
    });
    expect(undos).toEqual([]);
  });
});

describe("undoView", () => {
  it("has no Undo for an undo, nor for a change that didn't happen", () => {
    expect(undoView(made({ undoesOperationId: randomUUID() }), null, NOW)).toBeNull();
    expect(undoView(made({ status: "failed" }), null, NOW)).toBeNull();
  });

  it("says running, unsure or failed from the newest undo", () => {
    const op = made();
    const undo = (overrides: Partial<AiOperation>) =>
      made({ undoesOperationId: op.id, group: "do", ...overrides });
    expect(undoView(op, undo({ status: "running" }), NOW)).toEqual({
      state: "running",
      until: null,
      undoneAt: null,
    });
    expect(undoView(op, undo({ status: "failed", errorCode: "gave_up" }), NOW)?.state).toBe(
      "unsure",
    );
    expect(undoView(op, undo({ status: "failed", errorCode: "route_failed" }), NOW)).toEqual({
      state: "failed",
      until: UNTIL,
      undoneAt: null,
    });
  });

  it("says how many prices an undone price change put back, and which stayed (VAY-2641)", () => {
    const op = made({ action: "prices_change", arguments: { propertyId: P1 } });
    const keptCells = [
      { roomTypeId: DELUXE, offerId: "flex", date: "2026-12-12", kind: "price" as const },
    ];
    const undone = made({
      undoesOperationId: op.id,
      group: "do",
      action: "prices_change_undo",
      result: { revision: 9, replayed: false, restored: 11, kept: 1, keptCells },
    });
    expect(undoView(op, undone, NOW)).toEqual({
      state: "undone",
      until: null,
      undoneAt: undone.finishedAt,
      what: "prices",
      prices: { restored: 11, kept: 1, keptCells },
    });
    // What it set, for the app's words: minimum stays alone, or prices and minimum stays.
    const stays = (priceCount: number) =>
      undoView(
        made({
          action: "prices_change",
          arguments: { propertyId: P1, priceCount, minStayCount: 4 },
        }),
        undone,
        NOW,
      );
    expect(stays(0)).toMatchObject({ what: "min_stays" });
    expect(stays(8)).toMatchObject({ what: "prices_and_min_stays" });
    // Other changes say nothing of prices.
    expect(undoView(made(), null, NOW)).not.toHaveProperty("what");
    // Other undos carry no counts.
    expect(
      undoView(made(), made({ undoesOperationId: op.id, group: "do" }), NOW),
    ).not.toHaveProperty("prices");
    // Prices have no Redo (the card says so): none offered, and none planned.
    expect(undoView(op, undone, NOW, undefined, { redo: null })).toMatchObject({
      state: "undone",
      redo: null,
    });
    expect(undoPlan(undone, NOW, undefined, op)).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("says changed for a record taken or gone since, and too late for a stay that is over", () => {
    const op = made();
    const refused = (errorCode: string) =>
      undoView(
        op,
        made({ undoesOperationId: op.id, group: "do", status: "failed", errorCode }),
        NOW,
      );
    for (const code of [
      "room_unavailable",
      "room_block_not_found",
      "note_not_found",
      "invalid_status_transition",
      "physical_room_protected",
    ]) {
      expect(refused(code), code).toEqual({ state: "changed", until: UNTIL, undoneAt: null });
    }
    expect(refused("stay_ended")).toEqual({ state: "too_late", until: null, undoneAt: null });
    // No second undo after an unsure one: no time to press it until.
    expect(refused("gave_up")).toEqual({ state: "unsure", until: null, undoneAt: null });
  });
});
