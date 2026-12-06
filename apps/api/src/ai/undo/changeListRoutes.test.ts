// The list of AI changes (VAY-2559), on the real auth plugin with the test world's people: who
// sees which changes, the words and Undo of each row, the filters and the pages.
import { randomUUID } from "node:crypto";

import { backendAuthPlugin, createFakeVerifier, type VerifiedSession } from "@vayada/backend-auth";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { WORLD, worldAuthorization, worldIdentity } from "../actions/actionTestWorld.fixtures.js";
import { CardReadError, type CardReader } from "../changes/changeCard.js";
import type { AiChangeListQuery, AiOperation } from "../executor/operationStore.js";
import { registerChangeListRoutes, type AiChangeListAnswer } from "./changeListRoutes.js";

const { OWNER, MEMBER, OTHER, ORG_A, ORG_B, P1, P2, CONVERSATION } = WORLD;
const ORIGIN = "https://pms.example.test";
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const NOW = new Date("2026-12-09T09:40:00Z");

let created = 0;
/** A block the AI made on room 12, done; each new one a minute later than the one before. */
function change(overrides: Partial<AiOperation> = {}): AiOperation {
  created += 1;
  const at = new Date(Date.parse("2026-12-09T08:00:00Z") + created * 60_000).toISOString();
  return {
    id: randomUUID(),
    organizationId: ORG_A,
    propertyId: P1,
    userId: OWNER,
    surface: "in_app",
    connectionId: null,
    conversationId: CONVERSATION,
    requestScope: "turn-1",
    client: "in_app_assistant",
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
    result: {
      propertyId: P1,
      items: [
        {
          blockId: randomUUID(),
          version: "room-block-v1",
          roomTypeId: DELUXE,
          roomId: R12,
          startsOn: "2026-12-12",
          endsOn: "2026-12-14",
          status: "active",
        },
      ],
    },
    errorCode: null,
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    undoesOperationId: null,
    undoState: null,
    ...overrides,
  };
}

const reader = (overrides: Partial<CardReader> = {}): CardReader => ({
  rooms: async () => [
    {
      roomId: R12,
      roomTypeId: DELUXE,
      roomNumber: "12",
      status: "available",
      roomUnitsRevision: 7,
    },
  ],
  roomTypeNames: async () => new Map([[DELUXE, "Deluxe Double"]]),
  roomBlock: async () => null,
  linkedRoomTypeIds: async () => [],
  thread: async () => null,
  booking: async () => null,
  ...overrides,
});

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
  ["other", session(`wos_${OTHER}`, "org_wos_b", "session_other")],
]);

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setUp(operations: AiOperation[], options: { reader?: CardReader } = {}) {
  const queries: AiChangeListQuery[] = [];
  const newestUndo = (id: string) =>
    operations
      .filter((undo) => undo.undoesOperationId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  app = Fastify({ logger: false });
  await app.register(backendAuthPlugin, {
    verifier: createFakeVerifier(TOKENS),
    repository: worldIdentity,
    authorizationResolver: worldAuthorization(["pms.calendar.manage", "pms.calendar.read"])
      .resolver,
  });
  await app.register(registerChangeListRoutes, {
    prefix: "/api/ai",
    root: app,
    // The store's query, in memory: newest first, undos apart.
    store: {
      async listChanges(query) {
        queries.push(query);
        const only = query.only;
        return operations
          .filter(
            (row) =>
              row.organizationId === query.organizationId &&
              !row.undoesOperationId &&
              (!query.userId || row.userId === query.userId) &&
              (!query.propertyId || row.propertyId === query.propertyId) &&
              (!query.before ||
                row.createdAt < query.before.createdAt ||
                (row.createdAt === query.before.createdAt && row.id < query.before.id)) &&
              (!only ||
                ("waitingAt" in only
                  ? row.status === "pending" && Date.parse(row.expiresAt!) > +only.waitingAt
                  : row.status === "done" && Date.parse(row.finishedAt!) > +only.doneAfter)),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
          .slice(0, query.limit)
          .map((row) => ({
            change: row,
            latestUndo: newestUndo(row.id),
            latestRedo:
              newestUndo(row.id)?.status === "done" ? newestUndo(newestUndo(row.id)!.id) : null,
            // The store names people from identity.users; MEMBER has no name, only an email.
            person:
              row.userId === OWNER
                ? { name: "Olivia Owner", email: "owner@example.test" }
                : row.userId === MEMBER
                  ? { name: null, email: "member@example.test" }
                  : null,
            cursor: { createdAt: row.createdAt, id: row.id },
          }));
      },
    },
    allowedOrigins: [ORIGIN],
    reader: () => options.reader ?? reader(),
    now: () => NOW,
  });
  await app.ready();
  const list = (query = "", token = "owner", origin: string | null = ORIGIN) =>
    app!.inject({
      method: "GET",
      url: `/api/ai/changes${query}`,
      headers: { authorization: `Bearer ${token}`, ...(origin ? { origin } : {}) },
    });
  return { list, queries };
}

describe("GET /api/ai/changes (VAY-2559)", () => {
  it("lists the account's changes newest first, in vayada's words, with their Undo", async () => {
    const done = change();
    const waiting = change({
      status: "pending",
      expiresAt: "2026-12-09T09:50:00.000Z",
      startedAt: null,
      finishedAt: null,
      result: null,
    });
    const undone = change();
    const undo = change({
      action: "room_block_release",
      group: "do",
      undoesOperationId: undone.id,
      createdAt: "2026-12-09T09:35:00.000Z",
      finishedAt: "2026-12-09T09:35:01.000Z",
    });
    const { list } = await setUp([done, waiting, undone, undo]);
    const response = await list();
    expect(response.statusCode).toBe(200);
    const body = response.json<AiChangeListAnswer>();
    // The undo is not a row of its own: it shows on the change it undid.
    expect(body.items.map((item) => item.id)).toEqual([undone.id, waiting.id, done.id]);
    expect(body.items[0]).toMatchObject({
      state: "done",
      title: "Blocked room 12 for 3 nights",
      undo: { state: "undone", undoneAt: "2026-12-09T09:35:01.000Z" },
      mine: true,
    });
    expect(body.items[1]).toMatchObject({
      state: "needs_answer",
      title: "Block room 12 for 3 nights",
      answerBy: "2026-12-09T09:50:00.000Z",
      undo: null,
    });
    expect(body.items[2]).toMatchObject({
      title: "Blocked room 12 for 3 nights",
      undo: { state: "available", until: expect.any(String), undoneAt: null },
      surface: "in_app",
      client: "in_app_assistant",
      propertyId: P1,
      userId: OWNER,
      userName: "Olivia Owner",
      appName: null,
      action: "room_block_create",
    });
    expect(body.nextCursor).toBeNull();
    expect(body.owner).toBe(true);
  });

  it("shows an undone change's Redo, and that it was redone", async () => {
    const released = (undid: AiOperation, minutes: number) => {
      const block = (undid.result as { items: { blockId: string }[] }).items[0]!;
      return change({
        action: "room_block_release",
        group: "do",
        undoesOperationId: undid.id,
        arguments: { propertyId: P1, blockId: block.blockId, expectedVersion: "room-block-v1" },
        result: { propertyId: P1, items: [{ ...block, status: "released" }] },
        createdAt: `2026-12-09T09:${minutes}:00.000Z`,
        finishedAt: `2026-12-09T09:${minutes}:01.000Z`,
      });
    };
    const undone = change();
    const undo = released(undone, 30);
    const redone = change();
    const redoneUndo = released(redone, 31);
    const redo = change({
      group: "do",
      undoesOperationId: redoneUndo.id,
      createdAt: "2026-12-09T09:32:00.000Z",
      finishedAt: "2026-12-09T09:32:01.000Z",
    });
    const { list } = await setUp([undone, undo, redone, redoneUndo, redo]);
    const items = (await list()).json<AiChangeListAnswer>().items;
    expect(items.find((item) => item.id === undone.id)?.undo).toMatchObject({
      state: "undone",
      redo: { state: "available", until: "2026-12-16T09:30:01.000Z" },
    });
    expect(items.find((item) => item.id === redone.id)?.undo).toMatchObject({
      state: "undone",
      redo: { state: "undone", undoneAt: "2026-12-09T09:32:01.000Z" },
    });
  });

  it("names the person by name or email, and the AI app a change came from", async () => {
    const claude = change({
      userId: MEMBER,
      surface: "mcp",
      client: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    });
    const unknownApp = change({ surface: "mcp", client: "https://unknown.example.test/app" });
    const unnamed = change({ userId: OTHER });
    const { list } = await setUp([claude, unknownApp, unnamed]);
    const items = (await list()).json<AiChangeListAnswer>().items;
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(claude.id)).toMatchObject({
      userName: "member@example.test",
      appName: "Claude",
    });
    expect(byId.get(unknownApp.id)).toMatchObject({ userName: "Olivia Owner", appName: null });
    expect(byId.get(unnamed.id)).toMatchObject({ userName: null });
    // A staff member's list says they don't own the account.
    expect((await list("", "member")).json<AiChangeListAnswer>().owner).toBe(false);
  });

  it("shows the owner everyone's changes, and everyone else only their own", async () => {
    const mine = change();
    const members = change({ userId: MEMBER });
    const elsewhere = change({ organizationId: ORG_B, userId: OTHER });
    const { list, queries } = await setUp([mine, members, elsewhere]);

    const owner = (await list()).json<AiChangeListAnswer>();
    expect(owner.items.map((item) => [item.id, item.mine])).toEqual([
      [members.id, false],
      [mine.id, true],
    ]);
    expect((await list(`?userId=${MEMBER}`)).json<AiChangeListAnswer>().items).toHaveLength(1);
    // The owner's "Only mine".
    expect(
      (await list("?mine=true")).json<AiChangeListAnswer>().items.map((item) => item.id),
    ).toEqual([mine.id]);
    expect(queries.at(-1)).toMatchObject({ userId: OWNER });
    expect((await list("?mine=yes")).statusCode).toBe(422);

    const member = (await list("", "member")).json<AiChangeListAnswer>();
    expect(member.items.map((item) => item.id)).toEqual([members.id]);
    expect(queries.at(-1)).toMatchObject({ organizationId: ORG_A, userId: MEMBER });
    // Only the owner looks at another person's changes.
    const refused = await list(`?userId=${OWNER}`, "member");
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: "forbidden" });
    expect((await list(`?userId=${MEMBER}`, "member")).statusCode).toBe(200);
  });

  it("answers only the vayada apps, signed in with a person's own login", async () => {
    const { list, queries } = await setUp([change()]);
    for (const response of [
      await list("", "owner", null),
      await list("", "owner", "https://evil.test"),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "first_party_only" });
    }
    expect((await list("", "owner-machine")).json()).toMatchObject({ code: "first_party_only" });
    expect(queries).toHaveLength(0);
  });

  it("narrows to the changes waiting for an answer, or that can still be undone", async () => {
    const waiting = change({
      status: "pending",
      expiresAt: "2026-12-09T09:50:00.000Z",
      finishedAt: null,
    });
    const expired = change({
      status: "pending",
      expiresAt: "2026-12-09T09:30:00.000Z",
      finishedAt: null,
    });
    const recent = change();
    const old = change({ finishedAt: "2026-12-01T09:00:00.000Z" });
    const undone = change();
    const undo = change({ group: "do", undoesOperationId: undone.id });
    const { list, queries } = await setUp([waiting, expired, recent, old, undone, undo]);

    const ids = async (show: string) =>
      (await list(`?show=${show}`)).json<AiChangeListAnswer>().items.map((item) => item.id);
    expect(await ids("waiting")).toEqual([waiting.id]);
    expect(queries.at(-1)!.only).toEqual({ waitingAt: NOW });
    // Done within the 7 days, and not undone yet.
    expect(await ids("undoable")).toEqual([recent.id]);
    expect(queries.at(-1)!.only).toEqual({ doneAfter: new Date("2026-12-02T09:40:00.000Z") });
    expect((await list("?show=mine")).statusCode).toBe(422);
  });

  it("pages with a cursor that continues where the page before stopped", async () => {
    const rows = [change(), change(), change()];
    const { list } = await setUp(rows);
    const first = (await list("?limit=2")).json<AiChangeListAnswer>();
    expect(first.items.map((item) => item.id)).toEqual([rows[2]!.id, rows[1]!.id]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await list(`?limit=2&cursor=${first.nextCursor}`)).json<AiChangeListAnswer>();
    expect(second.items.map((item) => item.id)).toEqual([rows[0]!.id]);
    expect(second.nextCursor).toBeNull();

    for (const bad of [
      "?limit=0",
      "?limit=51",
      "?cursor=nope",
      `?propertyId=${P2}x`,
      "?userId=me",
    ]) {
      expect((await list(bad)).statusCode, bad).toBe(422);
    }
  });

  it("keeps a row without words when its records can't be read now", async () => {
    const row = change();
    const { list } = await setUp([row], {
      reader: reader({
        rooms: async () => {
          throw new CardReadError("not_allowed");
        },
      }),
    });
    const body = (await list()).json<AiChangeListAnswer>();
    expect(body.items).toEqual([
      expect.objectContaining({ id: row.id, title: null, state: "done" }),
    ]);
  });
});
