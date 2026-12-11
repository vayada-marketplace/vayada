// The record of every AI change on PostgreSQL (VAY-2524): one row per change, found again by a
// retried tool call, started by exactly one caller, taken over once when its lease runs out, and
// deleted with its retention.
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPgAiActionLogRetentionStore } from "../actionLog/aiActivity.js";
import { MCP_MONEY_CHANGES_PER_DAY } from "../mcp/mcpChangePolicy.js";
import {
  AiChangeCapError,
  AiOperationStoreError,
  canonicalJson,
  createPgAiOperationStore,
  MAX_ATTEMPTS,
  operationBusinessKey,
  PENDING_ANSWER_MS,
  RETRY_JOIN_MS,
  storedArguments,
  UNSCOPED_RETRY_JOIN_MS,
  type ProposedChange,
} from "./operationStore.js";

const URL_ = process.env["TEST_DATABASE_URL"];
const ORG = randomUUID();
const PROPERTY = randomUUID();
const USER = randomUUID();
const T0 = new Date("2026-12-01T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const A = { holder: "task-a", ms: 60_000 };
const B = { holder: "task-b", ms: 60_000 };

let seq = 0;
/** A change in a conversation of its own, so tests don't find each other's rows. */
function change(overrides: Partial<ProposedChange> = {}): ProposedChange {
  return {
    organizationId: ORG,
    propertyId: PROPERTY,
    userId: USER,
    surface: "in_app",
    conversationId: randomUUID(),
    requestScope: "turn-1",
    client: "vayada:pms",
    action: { name: "thread_mark_done", version: 1, group: "ask" },
    arguments: {
      propertyId: PROPERTY,
      threadId: randomUUID(),
      expectedThreadVersion: ++seq,
    },
    ...overrides,
  };
}

const step = (n: number, statusCode = 200) => ({
  step: n,
  requestId: randomUUID(),
  idempotencyKeySha256: "a".repeat(64),
  statusCode,
  at: T0.toISOString(),
});

describe("the business key (VAY-2524)", () => {
  it("is the same for the same change, whatever the key order, and differs otherwise", () => {
    const base = change();
    const reordered = {
      ...base,
      arguments: Object.fromEntries(Object.entries(base.arguments).reverse()),
    };
    expect(operationBusinessKey(reordered)).toBe(operationBusinessKey(base));
    // The request scope only decides whether an ended change joins: never part of the key.
    expect(operationBusinessKey({ ...base, requestScope: "turn-2" })).toBe(
      operationBusinessKey(base),
    );
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}');
    for (const other of [
      { ...base, arguments: { ...base.arguments, expectedThreadVersion: 99 } },
      { ...base, conversationId: randomUUID() },
      { ...base, userId: randomUUID() },
      { ...base, action: { ...base.action, version: 2 } },
    ]) {
      expect(operationBusinessKey(other)).not.toBe(operationBusinessKey(base));
    }
  });

  it("hashes exactly the JSON it stores: dates as text, no undefined members", () => {
    const base = change();
    const day = (date: string) => ({
      ...base,
      arguments: { ...base.arguments, on: new Date(date) },
    });
    expect(operationBusinessKey(day("2026-12-10"))).not.toBe(
      operationBusinessKey(day("2026-12-11")),
    );
    expect(
      operationBusinessKey({ ...base, arguments: { ...base.arguments, reason: undefined } }),
    ).toBe(operationBusinessKey(base));
    expect(() =>
      operationBusinessKey({ ...base, arguments: { ...base.arguments, n: BigInt(1) } }),
    ).toThrow(AiOperationStoreError);
  });

  it("refuses arguments the database would refuse while quoting them", () => {
    for (const bad of [
      { note: "a\u0000b" },
      { note: "half \ud800 pair" },
      { note: "x".repeat(40_000) },
    ]) {
      expect(() => storedArguments({ propertyId: PROPERTY, ...bad })).toThrow(
        AiOperationStoreError,
      );
    }
  });
});

describe.skipIf(!URL_)("AI operations on PostgreSQL (VAY-2524)", () => {
  const admin = new pg.Client({ connectionString: URL_ });
  // The pool connects on first use: without a database the suite skips before that.
  const store = createPgAiOperationStore({
    connectionString: URL_ ?? "postgresql://integration-test-disabled",
    max: 6,
  });

  beforeAll(async () => {
    if (!/(^|[_-])test([_-]|$)/i.test(new URL(URL_!).pathname)) {
      throw new Error("Test database required");
    }
    await admin.connect();
    await admin.query(
      `INSERT INTO identity.users (id, email, name, status)
       VALUES ($1::uuid, $2, 'AI change tester', 'active')`,
      [USER, `${USER}@example.test`],
    );
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'AI changes', $2, 'active')`,
      [ORG, `ai-changes-${ORG}`],
    );
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $2, 'AI changes hotel')`,
      [PROPERTY, `ai-changes-${PROPERTY}`],
    );
  });

  afterAll(async () => {
    await store.end();
    await admin.query(`DELETE FROM platform.ai_operations WHERE organization_id = $1::uuid`, [ORG]);
    await admin.query(`DELETE FROM hotel_catalog.properties WHERE id = $1::uuid`, [PROPERTY]);
    await admin.query(`DELETE FROM identity.organizations WHERE id = $1::uuid`, [ORG]);
    await admin.query(`DELETE FROM identity.users WHERE id = $1::uuid`, [USER]);
    await admin.end();
  });

  /** Proposes, starts as A and finishes, for tests about ended changes. */
  async function ended(asked: ProposedChange, outcome: "done" | "failed", withStep = true) {
    const { operation } = await store.propose(asked, T0);
    const started = (await store.start(operation.id, A, at(1_000)))!.operation;
    if (withStep) await store.recordStep(operation.id, started.leaseOwner!, step(1));
    await store.finish(
      operation.id,
      started.leaseOwner!,
      outcome === "done"
        ? { status: "done", result: { ok: 1 } }
        : { status: "failed", errorCode: "x" },
      at(2_000),
    );
    return operation.id;
  }

  it("keeps the versions vayada read beside the ask, out of its business key", async () => {
    // As proposeChange asks: the AI's arguments, and the thread's version vayada read.
    const asked = change({
      arguments: { propertyId: PROPERTY, threadId: randomUUID() },
      versions: { expectedThreadVersion: 4 },
    });
    const first = await store.propose(asked, T0);
    expect(first.created).toBe(true);
    // The run sends them: they are stored with the arguments.
    expect(first.operation.arguments).toEqual({ ...asked.arguments, expectedThreadVersion: 4 });
    expect(first.operation.businessKey).toBe(operationBusinessKey(asked));
    // The same ask, the record unchanged: the same card.
    expect(await store.propose(asked, at(1_000))).toMatchObject({
      operation: { id: first.operation.id },
      created: false,
    });
    // The record moved on before an answer: the old card is about a state that is gone.
    const moved = await store.propose(
      { ...asked, versions: { expectedThreadVersion: 5 } },
      at(2_000),
    );
    expect(moved.created).toBe(true);
    expect(moved.operation.arguments).toMatchObject({ expectedThreadVersion: 5 });
    expect(await store.find(first.operation.id)).toMatchObject({
      status: "closed",
      closeReason: "changed",
    });
    // Once it ran, the record is at its next version: a retry in its turn still finds the change,
    // never a second card for what is already done.
    const token = (await store.start(moved.operation.id, A, at(3_000)))!.operation.leaseOwner!;
    await store.recordStep(moved.operation.id, token, step(1));
    await store.finish(moved.operation.id, token, { status: "done", result: { ok: 1 } }, at(4_000));
    expect(
      await store.propose({ ...asked, versions: { expectedThreadVersion: 6 } }, at(5_000)),
    ).toMatchObject({ operation: { id: moved.operation.id, status: "done" }, created: false });
    // A record the run made go (a block it released) has no version left to read: the retry finds
    // the run itself, never a pending card.
    expect(await store.findRun(asked, at(5_000))).toMatchObject({
      id: moved.operation.id,
      status: "done",
    });
    expect(await store.findRun({ ...asked, requestScope: "turn-2" }, at(5_000))).toBeNull();
    expect(await store.findRun(asked, at(4_000 + RETRY_JOIN_MS + 1))).toBeNull();
    const waiting = change({ arguments: { propertyId: PROPERTY, threadId: randomUUID() } });
    await store.propose(waiting, at(0));
    expect(await store.findRun(waiting, at(1_000))).toBeNull();
    // Versions never stand in for the AI's own arguments.
    await expect(
      store.propose({ ...asked, versions: { threadId: randomUUID() } }, at(6_000)),
    ).rejects.toThrow(AiOperationStoreError);
  });

  it("writes an Ask-first change as pending, waiting 15 minutes or its preview's expiry", async () => {
    const asked = change();
    const { operation, created } = await store.propose(asked, T0);
    expect(created).toBe(true);
    expect(operation).toMatchObject({
      status: "pending",
      group: "ask",
      action: "thread_mark_done",
      surface: "in_app",
      conversationId: asked.conversationId,
      connectionId: null,
      requestScope: "turn-1",
      businessKey: operationBusinessKey(asked),
      arguments: asked.arguments,
      expiresAt: at(PENDING_ANSWER_MS).toISOString(),
      previewSha256: null,
      attempts: 0,
      steps: [],
    });
    const preview = "b".repeat(64);
    expect(
      (await store.propose(change({ previewSha256: preview, expiresInMs: 600_000 }), T0)).operation,
    ).toMatchObject({ previewSha256: preview, expiresAt: at(600_000).toISOString() });
    await expect(store.propose(change({ expiresInMs: PENDING_ANSWER_MS + 1 }), T0)).rejects.toThrow(
      AiOperationStoreError,
    );
  });

  it("refuses arguments for another property", async () => {
    const asked = change();
    await expect(
      store.propose({ ...asked, arguments: { ...asked.arguments, propertyId: randomUUID() } }, T0),
    ).rejects.toThrow(/another property/);
  });

  it("gives a retry the same change; a pending change is joined from any turn", async () => {
    const asked = change();
    const first = await store.propose(asked, T0);
    const again = await store.propose(
      { ...asked, arguments: Object.fromEntries(Object.entries(asked.arguments).reverse()) },
      at(5_000),
    );
    expect(again).toEqual({ operation: first.operation, created: false });
    // A turn cut off by a deploy, asked again: still the one card, never a second.
    expect(await store.propose({ ...asked, requestScope: "turn-2" }, at(6_000))).toEqual({
      operation: first.operation,
      created: false,
    });
  });

  it("asks again when the card's preview changed; a retry without a digest joins", async () => {
    const asked = change({ previewSha256: "c".repeat(64) });
    const first = await store.propose(asked, T0);
    const withoutDigest: ProposedChange = { ...asked };
    delete withoutDigest.previewSha256;
    expect(await store.propose(withoutDigest, at(500))).toEqual({
      operation: first.operation,
      created: false,
    });
    const second = await store.propose({ ...asked, previewSha256: "d".repeat(64) }, at(1_000));
    expect(second.created).toBe(true);
    expect(await store.find(first.operation.id)).toMatchObject({
      status: "closed",
      closeReason: "changed",
    });
  });

  it("writes one change for copies of a tool call sent at once", async () => {
    const asked = change();
    const results = await Promise.all(Array.from({ length: 5 }, () => store.propose(asked, T0)));
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.operation.id)).size).toBe(1);
  });

  it("joins a done change only while retries come, in its turn, so the same request runs again", async () => {
    const asked = change();
    const id = await ended(asked, "done"); // finished at 2 s
    expect(await store.propose(asked, at(2_000 + RETRY_JOIN_MS - 1))).toMatchObject({
      created: false,
      operation: { id, status: "done", result: { ok: 1 } },
    });
    // A new question in a new turn is a new request.
    expect((await store.propose({ ...asked, requestScope: "turn-2" }, at(3_000))).created).toBe(
      true,
    );
    const later = change();
    await ended(later, "done");
    expect((await store.propose(later, at(2_000 + RETRY_JOIN_MS + 1))).created).toBe(true);
  });

  it("counts the retry window from the answer, not from the question", async () => {
    // A Yes in the card's 14th minute, and the resumed turn retrying half a minute later.
    const asked = change();
    const { operation } = await store.propose(asked, T0);
    const token = (await store.start(operation.id, A, at(14 * 60_000)))!.operation.leaseOwner!;
    await store.finish(operation.id, token, { status: "done", result: { ok: 1 } }, at(14 * 60_000));
    expect(await store.propose(asked, at(14.5 * 60_000))).toMatchObject({
      created: false,
      operation: { id: operation.id, status: "done" },
    });
  });

  it("on MCP, joins only quick resends, and asks again once anything else happened", async () => {
    const connectionId = randomUUID();
    const mcp = (extra: Partial<ProposedChange> = {}) =>
      change({
        surface: "mcp",
        conversationId: undefined,
        connectionId,
        requestScope: undefined,
        ...extra,
      });
    const block = mcp();
    const id = await ended(block, "done");
    expect(await store.propose(block, at(2_000 + UNSCOPED_RETRY_JOIN_MS - 1))).toMatchObject({
      created: false,
      operation: { id },
    });
    // Block, release, block again: the release in between makes the second block a new request.
    await store.propose(mcp(), at(3_000));
    expect((await store.propose(block, at(4_000))).created).toBe(true);
    const late = mcp();
    await ended(late, "done");
    expect((await store.propose(late, at(2_000 + UNSCOPED_RETRY_JOIN_MS + 1))).created).toBe(true);
  });

  it("tells a retry about a No; asks again after an expiry or a change", async () => {
    const asked = change();
    const declined = await store.propose(asked, T0);
    await store.closePending(declined.operation.id, "declined", at(1_000));
    expect(await store.propose(asked, at(2_000))).toMatchObject({
      created: false,
      operation: { id: declined.operation.id, closeReason: "declined" },
    });

    const changed = change();
    const stale = await store.propose(changed, T0);
    await store.closePending(stale.operation.id, "changed", at(1_000));
    expect((await store.propose(changed, at(2_000))).created).toBe(true);

    const unanswered = change();
    const old = await store.propose(unanswered, T0);
    const next = await store.propose(unanswered, at(PENDING_ANSWER_MS));
    expect(next.created).toBe(true);
    // The old card was closed when the new one was written: it can never start any more.
    expect(await store.find(old.operation.id)).toMatchObject({
      status: "closed",
      closeReason: "expired",
    });
    expect(await store.start(old.operation.id, A, at(PENDING_ANSWER_MS - 1))).toMatchObject({
      won: false,
      operation: { status: "closed" },
    });
  });

  it("joins a failed change only if it sent a request", async () => {
    const sent = change();
    const id = await ended(sent, "failed", true);
    expect(await store.propose(sent, at(3_000))).toMatchObject({
      created: false,
      operation: { id },
    });
    const refused = change();
    await ended(refused, "failed", false);
    expect((await store.propose(refused, at(3_000))).created).toBe(true);
  });

  it("joins a running change however old, and never holds two live rows of one change", async () => {
    const asked = change();
    const { operation } = await store.propose(asked, T0);
    await store.start(operation.id, A, at(1_000));
    expect(await store.propose(asked, at(10 * RETRY_JOIN_MS))).toMatchObject({
      created: false,
      operation: { id: operation.id, status: "running" },
    });
    await expect(
      admin.query(
        `INSERT INTO platform.ai_operations
           (organization_id, property_id, user_id, surface, conversation_id, client, action,
            action_version, action_group, business_key, arguments, status, expires_at)
         VALUES ($1, $2, $3, 'in_app', $4, 'x', 'thread_mark_done', 1, 'ask', $5, '{}', 'pending',
                 now() + interval '1 minute')`,
        [ORG, PROPERTY, USER, asked.conversationId, operationBusinessKey(asked)],
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("starts a change for exactly one caller: a double click or a second tab joins the run", async () => {
    const { operation } = await store.propose(change(), T0);
    const [first, second] = await Promise.all([
      store.start(operation.id, A, at(1_000)),
      store.start(operation.id, B, at(1_000)),
    ]);
    expect([first?.won, second?.won].filter(Boolean)).toHaveLength(1);
    const winner = first?.won ? first : second;
    const joiner = first?.won ? second : first;
    expect(winner?.operation).toMatchObject({
      status: "running",
      attempts: 1,
      startedAt: at(1_000).toISOString(),
      leaseExpiresAt: at(61_000).toISOString(),
    });
    expect(joiner).toMatchObject({
      won: false,
      // Only the winner holds the lease token.
      operation: { id: operation.id, status: "running", leaseOwner: null },
    });
    expect(winner?.operation.leaseOwner).toMatch(/^task-[ab]:[0-9a-f]{16}$/);
    expect((await store.find(operation.id))?.leaseOwner).toBeNull();
    expect(await store.start(randomUUID(), A, at(1_000))).toBeNull();
  });

  it("closes a change answered after its expiry as expired", async () => {
    const late = await store.propose(change(), T0);
    expect(await store.start(late.operation.id, A, at(PENDING_ANSWER_MS))).toMatchObject({
      won: false,
      operation: { status: "closed", closeReason: "expired" },
    });
    const lateNo = await store.propose(change(), T0);
    expect(
      await store.closePending(lateNo.operation.id, "declined", at(PENDING_ANSWER_MS)),
    ).toMatchObject({ status: "closed", closeReason: "expired" });
    expect(await store.closePending(lateNo.operation.id, "declined", at(1))).toBeNull();
  });

  it("lets only the current lease token renew, record and finish a run", async () => {
    const { operation } = await store.propose(change(), T0);
    const token = (await store.start(operation.id, A, at(1_000)))!.operation.leaseOwner!;
    expect(token).toMatch(/^task-a:[0-9a-f]{16}$/);
    // The same holder name with another token (a second run of the same process) is a stranger.
    const stranger = "task-a:0000000000000000";
    expect(await store.renewLease(operation.id, stranger, 60_000, at(2_000))).toBe(false);
    expect(await store.recordStep(operation.id, stranger, step(1))).toBe(false);
    expect(await store.finish(operation.id, stranger, { status: "done", result: null }, T0)).toBe(
      false,
    );
    expect(await store.renewLease(operation.id, token, 60_000, at(2_000))).toBe(true);
    // A replayed step replaces its record; the cursor never goes back.
    expect(await store.recordStep(operation.id, token, step(1))).toBe(true);
    expect(await store.recordStep(operation.id, token, step(2))).toBe(true);
    expect(await store.recordStep(operation.id, token, step(1, 409))).toBe(true);
    const recorded = await store.find(operation.id);
    expect(recorded?.stepCursor).toBe(2);
    // Kept in step order, the replay's record in place of the first.
    expect(recorded?.steps.map((entry) => [entry.step, entry.statusCode])).toEqual([
      [1, 409],
      [2, 200],
    ]);
    await expect(store.recordStep(operation.id, token, step(21))).rejects.toThrow(
      AiOperationStoreError,
    );
    await expect(
      store.finish(operation.id, token, { status: "failed", errorCode: "Not A Code" }, T0),
    ).rejects.toThrow(AiOperationStoreError);
    // An answer too large to keep is not kept, also one that only grows too large in the table
    // (its JSON text gains a space after every comma); the change still counts as done.
    expect(
      await store.finish(
        operation.id,
        token,
        { status: "done", result: { items: Array.from({ length: 12_000 }, () => 1) } },
        at(3_000),
      ),
    ).toBe(true);
    expect(await store.find(operation.id)).toMatchObject({
      status: "done",
      result: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: at(3_000).toISOString(),
    });
  });

  it("takes over a run whose lease ran out exactly once; the stale worker can't write", async () => {
    const { operation } = await store.propose(change(), T0);
    const stale = (await store.start(operation.id, { holder: "task-a", ms: 1_000 }, T0))!.operation
      .leaseOwner!;
    expect((await store.takeOverExpired(B, at(500), 50)).map((row) => row.id)).not.toContain(
      operation.id,
    );
    const [byB, byC] = await Promise.all([
      store.takeOverExpired(B, at(2_000), 50),
      store.takeOverExpired({ holder: "task-c", ms: 60_000 }, at(2_000), 50),
    ]);
    const takers = [byB, byC].filter((rows) => rows.some((row) => row.id === operation.id));
    expect(takers).toHaveLength(1);
    const taken = takers[0]!.find((row) => row.id === operation.id)!;
    expect(taken).toMatchObject({ status: "running", attempts: 2, id: operation.id });
    expect(taken.leaseOwner).not.toBe(stale);
    // The same id, so the same step keys: the route answers the run's first request again.
    expect(await store.renewLease(operation.id, stale, 60_000, at(2_500))).toBe(false);
    expect(await store.recordStep(operation.id, stale, step(1))).toBe(false);
    expect(
      await store.finish(operation.id, stale, { status: "done", result: null }, at(3_000)),
    ).toBe(false);
    expect(
      await store.finish(
        operation.id,
        taken.leaseOwner!,
        { status: "done", result: {} },
        at(3_000),
      ),
    ).toBe(true);
  });

  it("gives up a run that keeps running out of its lease", async () => {
    const { operation } = await store.propose(change(), T0);
    await store.start(operation.id, { holder: "task-a", ms: 1 }, T0);
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      const taken = await store.takeOverExpired({ holder: "task-b", ms: 1 }, at(attempt * 10), 500);
      expect(taken.find((row) => row.id === operation.id)?.attempts).toBe(attempt);
    }
    const last = await store.takeOverExpired(B, at(1_000), 500);
    expect(last.map((row) => row.id)).not.toContain(operation.id);
    expect(await store.find(operation.id)).toMatchObject({
      status: "failed",
      errorCode: "gave_up",
      attempts: MAX_ATTEMPTS,
      leaseOwner: null,
    });
  });

  it("tells a retry about a run that gave up; a new question asks again", async () => {
    const asked = change();
    const { operation } = await store.propose(asked, T0);
    await store.start(operation.id, { holder: "task-a", ms: 1 }, T0);
    for (let attempt = 2; attempt <= MAX_ATTEMPTS + 1; attempt++) {
      await store.takeOverExpired({ holder: "task-b", ms: 1 }, at(attempt * 10), 500);
    }
    expect((await store.find(operation.id))?.errorCode).toBe("gave_up");
    // Nobody knows whether it changed something: the retry is told, never run again.
    expect(await store.propose(asked, at(1_000))).toMatchObject({
      created: false,
      operation: { id: operation.id, errorCode: "gave_up" },
    });
    // The person checked and asks again in a new turn: a new card.
    expect((await store.propose({ ...asked, requestScope: "turn-9" }, at(2_000))).created).toBe(
      true,
    );
  });

  it("retries both changes of one turn, answered, without asking twice", async () => {
    const conversationId = randomUUID();
    const block = change({ conversationId });
    const note = change({ conversationId });
    const blockId = await ended(block, "done");
    const noteId = await ended(note, "done");
    // The resumed turn retries both: each joins, though the other was asked after it.
    expect(await store.propose(block, at(5_000))).toMatchObject({
      created: false,
      operation: { id: blockId },
    });
    expect(await store.propose(note, at(5_000))).toMatchObject({
      created: false,
      operation: { id: noteId },
    });
    // The resumed turn also asks something new, then retries the block: still the same block.
    await store.propose(change({ conversationId }), at(6_000));
    expect(await store.propose(block, at(7_000))).toMatchObject({
      created: false,
      operation: { id: blockId },
    });
    // The same request from a new turn after that is a new request.
    expect((await store.propose({ ...block, requestScope: "turn-2" }, at(8_000))).created).toBe(
      true,
    );
  });

  it("closes changes nobody answered in time", async () => {
    const { operation } = await store.propose(change(), T0);
    await store.expirePending(at(PENDING_ANSWER_MS - 1), 1_000);
    expect((await store.find(operation.id))?.status).toBe("pending");
    await store.expirePending(at(PENDING_ANSWER_MS), 1_000);
    expect(await store.find(operation.id)).toMatchObject({
      status: "closed",
      closeReason: "expired",
      finishedAt: at(PENDING_ANSWER_MS).toISOString(),
    });
  });

  it("refuses a row whose state doesn't add up, without the row in the error", async () => {
    const { operation } = await store.propose(change(), T0);
    await expect(
      admin.query(`UPDATE platform.ai_operations SET status = 'done' WHERE id = $1::uuid`, [
        operation.id,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      admin.query(
        `UPDATE platform.ai_operations SET connection_id = gen_random_uuid() WHERE id = $1::uuid`,
        [operation.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const secret = "guest wrote: room 12 smells";
    const error = await store
      .propose(change({ client: "not a client", arguments: { propertyId: PROPERTY, secret } }), T0)
      .then(
        () => null,
        (caught: unknown) => caught as AiOperationStoreError,
      );
    expect(error).toBeInstanceOf(AiOperationStoreError);
    expect(error).toMatchObject({ code: "23514" });
    expect(JSON.stringify({ ...error, message: error?.message })).not.toContain(secret);
  });

  it("keeps what Undo sets back beside the ask, and drops it when too large (VAY-2559)", async () => {
    const before = { attentionState: "follow_up", followUpAt: "2026-12-02T09:00:00.000Z" };
    const kept = await store.propose({ ...change(), undoState: before }, T0);
    expect(kept.operation).toMatchObject({ undoState: before, undoesOperationId: null });
    expect((await store.find(kept.operation.id))!.undoState).toEqual(before);
    const large = await store.propose(
      { ...change(), undoState: { reason: "x".repeat(5_000) } },
      T0,
    );
    expect(large.operation.undoState).toBeNull();
    expect((await store.propose(change(), T0)).operation.undoState).toBeNull();
  });

  // VAY-2663 (decision 279a): MCP changes run at once, so an account's places are taken exactly,
  // as each change is recorded: parallel calls can't all take the last one, and a retry isn't new.
  it("records at most 3 money changes a day for an account's AI apps, even sent at once (VAY-2663)", async () => {
    const org = randomUUID();
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'AI money caps', $2, 'active')`,
      [org, `ai-money-caps-${org}`],
    );
    const paid = (extra: Partial<ProposedChange> = {}) =>
      change({
        organizationId: org,
        surface: "mcp",
        conversationId: undefined,
        connectionId: randomUUID(),
        requestScope: undefined,
        client: "claude.ai",
        action: { name: "booking_mark_paid", version: 1, group: "do" },
        arguments: { propertyId: PROPERTY, guestBookingId: randomUUID(), settlementMethod: "cash" },
        ...extra,
      });
    try {
      const five = Array.from({ length: 5 }, () => paid());
      const results = await Promise.allSettled(
        five.map((each, index) => store.startNow(each, index % 2 === 0 ? A : B, T0)),
      );
      const made = results.flatMap((result, index) =>
        result.status === "fulfilled" ? [{ asked: five[index]!, ...result.value }] : [],
      );
      expect(made).toHaveLength(MCP_MONEY_CHANGES_PER_DAY);
      expect(made.every((each) => each.won)).toBe(true);
      for (const result of results.filter((each) => each.status === "rejected"))
        expect((result as PromiseRejectedResult).reason).toBeInstanceOf(AiChangeCapError);
      const stored = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM platform.ai_operations WHERE organization_id = $1::uuid`,
        [org],
      );
      expect(stored.rows[0]).toEqual({ n: MCP_MONEY_CHANGES_PER_DAY });

      // A retry of one of the three gets it back; a run that failed still took its place.
      const first = made[0]!;
      await expect(store.startNow(first.asked, A, at(1_000))).resolves.toMatchObject({
        won: false,
        operation: { id: first.operation.id },
      });
      await store.finish(
        first.operation.id,
        first.operation.leaseOwner!,
        { status: "failed", errorCode: "route_failed" },
        at(2_000),
      );
      await expect(store.startNow(paid(), A, at(3_000))).rejects.toBeInstanceOf(AiChangeCapError);
      // Not counted: a change that stays inside vayada, and the same change asked in the app.
      await expect(
        store.startNow(
          paid({ action: { name: "booking_note_add", version: 1, group: "do" } }),
          A,
          at(4_000),
        ),
      ).resolves.toMatchObject({ won: true });
      await expect(
        store.startNow(
          paid({
            surface: "in_app",
            connectionId: undefined,
            conversationId: randomUUID(),
            requestScope: "turn-1",
          }),
          A,
          at(5_000),
        ),
      ).resolves.toMatchObject({ won: true });
      // A day later the places are free again.
      await expect(store.startNow(paid(), A, at(24 * 60 * 60_000 + 1_000))).resolves.toMatchObject({
        won: true,
      });
    } finally {
      await admin.query(`DELETE FROM platform.ai_operations WHERE organization_id = $1::uuid`, [
        org,
      ]);
      await admin.query(`DELETE FROM identity.organizations WHERE id = $1::uuid`, [org]);
    }
  });

  it("starts a draft at once, without a Yes; a retry joins it, also once done (VAY-2527)", async () => {
    const draft = change({
      action: { name: "inbox_reply_draft_save", version: 1, group: "do" },
      arguments: { propertyId: PROPERTY, threadId: randomUUID(), text: "Your pickup is booked." },
      versions: { expectedThreadVersion: 4 },
    });
    const [first, second] = await Promise.all([
      store.startNow(draft, A, T0),
      store.startNow(draft, B, T0),
    ]);
    expect([first.won, second.won].sort()).toEqual([false, true]);
    const winner = first.won ? first : second;
    expect(second.operation.id).toBe(first.operation.id);
    expect(winner.operation).toMatchObject({
      status: "running",
      group: "do",
      expiresAt: null,
      arguments: { text: "Your pickup is booked.", expectedThreadVersion: 4 },
    });
    expect(winner.operation.leaseOwner).toMatch(/^task-[ab]:/);
    await store.finish(
      winner.operation.id,
      winner.operation.leaseOwner!,
      { status: "done", result: { draftId: randomUUID() } },
      at(1_000),
    );
    // The same tool call again gets the draft it saved; nothing runs twice.
    const retry = await store.startNow(draft, A, at(2_000));
    expect(retry).toMatchObject({
      won: false,
      operation: { id: winner.operation.id, status: "done" },
    });
    // Only a change without a Yes starts so.
    await expect(store.startNow(change(), A, T0)).rejects.toThrow();
  });

  it("never starts a change that asked first: a retry without a Yes joins its card (VAY-2635)", async () => {
    // The first call asked first (the AI app had read guest data); the retry's check says not.
    const asked = change({
      action: { name: "test_just_do", version: 1, group: "ask" },
      arguments: { propertyId: PROPERTY, threadId: randomUUID(), text: "Thanks." },
    });
    const card = await store.propose(asked, T0);
    const retry = await store.startNow(
      { ...asked, action: { ...asked.action, group: "do" } },
      A,
      at(1_000),
    );
    expect(retry).toMatchObject({
      won: false,
      operation: { id: card.operation.id, status: "pending", group: "ask" },
    });
    const rows = await admin.query(
      `SELECT count(*)::int AS n FROM platform.ai_operations WHERE business_key = $1`,
      [card.operation.businessKey],
    );
    expect(rows.rows[0]).toEqual({ n: 1 });
    // A card past its expiry is closed first; then the change may start.
    const late = at(PENDING_ANSWER_MS + 1_000);
    const fresh = await store.startNow(
      { ...asked, action: { ...asked.action, group: "do" } },
      A,
      late,
    );
    expect(fresh.won).toBe(true);
    expect(fresh.operation.id).not.toBe(card.operation.id);
    expect((await store.find(card.operation.id))!.status).toBe("closed");
  });

  it("starts one undo of a done change at a time; a failed one can be tried again (VAY-2559)", async () => {
    const asked = await store.propose(change(), T0);
    const id = asked.operation.id;
    const inverse = {
      userId: USER,
      client: "vayada_app",
      action: { name: "thread_reopen", version: 1 },
      arguments: { propertyId: PROPERTY, threadId: randomUUID(), expectedThreadVersion: 9 },
    };
    // Only a done change undoes.
    await expect(
      store.startUndo({ ...inverse, undoes: asked.operation }, A, at(500)),
    ).rejects.toThrow(AiOperationStoreError);
    const started = await store.start(id, A, at(1_000));
    await store.finish(
      id,
      started!.operation.leaseOwner!,
      { status: "done", result: {} },
      at(2_000),
    );
    const done = (await store.find(id))!;
    expect(await store.findUndo(id)).toBeNull();

    // Two presses at once: one undo, leased to one of them.
    const presses = await Promise.all([
      store.startUndo({ ...inverse, undoes: done }, A, at(3_000)),
      store.startUndo({ ...inverse, undoes: done }, B, at(3_000)),
    ]);
    const winner = presses.find((press) => press.won)!;
    const loser = presses.find((press) => !press.won)!;
    expect(presses.filter((press) => press.won)).toHaveLength(1);
    expect(winner.operation).toMatchObject({
      status: "running",
      group: "do",
      action: "thread_reopen",
      undoesOperationId: id,
      userId: USER,
      client: "vayada_app",
      surface: "in_app",
      conversationId: done.conversationId,
      propertyId: PROPERTY,
      arguments: inverse.arguments,
      attempts: 1,
      startedAt: at(3_000).toISOString(),
    });
    expect(winner.operation.leaseOwner).toMatch(/^task-[ab]:/);
    expect(loser.operation).toMatchObject({ id: winner.operation.id, leaseOwner: null });
    expect((await store.findUndo(id))!.id).toBe(winner.operation.id);

    // Refused (a person changed it since): it changed nothing, so Undo can be pressed again.
    await store.finish(
      winner.operation.id,
      winner.operation.leaseOwner!,
      { status: "failed", errorCode: "thread_version_conflict" },
      at(4_000),
    );
    const retry = await store.startUndo({ ...inverse, undoes: done }, A, at(5_000));
    expect(retry.won).toBe(true);
    expect(retry.operation.id).not.toBe(winner.operation.id);
    expect((await store.findUndo(id))!.id).toBe(retry.operation.id);
    await store.finish(
      retry.operation.id,
      retry.operation.leaseOwner!,
      { status: "done", result: {} },
      at(6_000),
    );
    // Undone: one undo per change.
    const third = await store.startUndo({ ...inverse, undoes: done }, B, at(7_000));
    expect(third).toMatchObject({
      won: false,
      operation: { id: retry.operation.id, status: "done" },
    });
    // The table holds that too, and an undo always runs at once (never asks first).
    await expect(
      admin.query(
        `UPDATE platform.ai_operations SET status = 'done', error_code = NULL WHERE id = $1::uuid`,
        [winner.operation.id],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      admin.query(`UPDATE platform.ai_operations SET action_group = 'ask' WHERE id = $1::uuid`, [
        retry.operation.id,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    // Another API task's clock ran ahead: the refused undo looks newer, but the done one counts
    // (VAY-2559 review), in the list too.
    await admin.query(
      `UPDATE platform.ai_operations SET created_at = created_at + interval '1 hour'
        WHERE id = $1::uuid`,
      [winner.operation.id],
    );
    expect((await store.findUndo(id))!.id).toBe(retry.operation.id);
    const [listed] = await store
      .listChanges({
        organizationId: done.organizationId,
        limit: 50,
      })
      .then((rows) => rows.filter((row) => row.change.id === id));
    expect(listed?.latestUndo?.id).toBe(retry.operation.id);
    // Undo counts nights on the hotel's own calendar: its time zone, from its location.
    expect(await store.propertyTimeZone(done.propertyId)).toBeNull();
    await admin.query(
      `INSERT INTO hotel_catalog.property_locations (property_id, timezone) VALUES ($1, 'Asia/Tokyo')`,
      [done.propertyId],
    );
    expect(await store.propertyTimeZone(done.propertyId)).toBe("Asia/Tokyo");
    await admin.query(`DELETE FROM hotel_catalog.property_locations WHERE property_id = $1`, [
      done.propertyId,
    ]);
    // An undo goes with the change it undoes.
    await admin.query(`DELETE FROM platform.ai_operations WHERE id = $1::uuid`, [id]);
    expect(await store.find(retry.operation.id)).toBeNull();
  });

  it("lists an account's changes newest first, each with its newest undo, page by page (VAY-2559)", async () => {
    const org = randomUUID();
    await admin.query(
      `INSERT INTO identity.organizations (id, kind, name, slug, status)
       VALUES ($1::uuid, 'hotel_group', 'AI change list', $2, 'active')`,
      [org, `ai-change-list-${org}`],
    );
    try {
      const propose = async (ms: number) =>
        (await store.propose(change({ organizationId: org }), at(ms))).operation;
      const finish = async (id: string, ms: number) => {
        const started = (await store.start(id, A, at(ms)))!.operation;
        await store.finish(id, started.leaseOwner!, { status: "done", result: {} }, at(ms + 1));
        return (await store.find(id))!;
      };
      const waiting = await propose(0);
      const done = await finish((await propose(10)).id, 20);
      const undone = await finish((await propose(30)).id, 40);
      const undo = await store.startUndo(
        {
          undoes: undone,
          userId: USER,
          client: "vayada_app",
          action: { name: "thread_reopen", version: 1 },
          arguments: { propertyId: PROPERTY, threadId: randomUUID(), expectedThreadVersion: 3 },
        },
        A,
        at(50),
      );
      // Undone, then redone: the Redo is the undo's own undo.
      await store.finish(
        undo.operation.id,
        undo.operation.leaseOwner!,
        { status: "done", result: {} },
        at(51),
      );
      const redo = await store.startUndo(
        {
          undoes: (await store.find(undo.operation.id))!,
          userId: USER,
          client: "vayada_app",
          action: { name: "thread_mark_done", version: 1 },
          arguments: { propertyId: PROPERTY, threadId: randomUUID(), expectedThreadVersion: 4 },
        },
        A,
        at(60),
      );
      const base = { organizationId: org, limit: 10 };

      const all = await store.listChanges(base);
      // The undo is no row of its own: it is its change's newest undo.
      expect(all.map((row) => [row.change.id, row.latestUndo?.id ?? null])).toEqual([
        [undone.id, undo.operation.id],
        [done.id, null],
        [waiting.id, null],
      ]);
      expect(all.map((row) => row.latestRedo?.id ?? null)).toEqual([redo.operation.id, null, null]);
      // Who it was for, from identity.users (VAY-2559: the owner's list names them).
      expect(all[0]!.person).toEqual({ name: "AI change tester", email: `${USER}@example.test` });
      expect(all[1]!.change).toMatchObject({ status: "done", leaseOwner: null });
      expect(Date.parse(all[1]!.cursor.createdAt)).toBe(at(10).getTime());

      // Page by page, from the exact creation time of the last row.
      const first = await store.listChanges({ ...base, limit: 2 });
      const next = await store.listChanges({ ...base, before: first[1]!.cursor });
      expect(next.map((row) => row.change.id)).toEqual([waiting.id]);

      // Waiting for an answer at a time, or done after one.
      const waitingNow = await store.listChanges({ ...base, only: { waitingAt: at(60_000) } });
      expect(waitingNow.map((row) => row.change.id)).toEqual([waiting.id]);
      expect(
        await store.listChanges({ ...base, only: { waitingAt: at(PENDING_ANSWER_MS) } }),
      ).toEqual([]);
      const doneAfter = await store.listChanges({ ...base, only: { doneAfter: at(30) } });
      expect(doneAfter.map((row) => row.change.id)).toEqual([undone.id]);

      // One person's, one property's, another account's.
      expect(await store.listChanges({ ...base, userId: USER })).toHaveLength(3);
      expect(await store.listChanges({ ...base, userId: randomUUID() })).toEqual([]);
      expect(await store.listChanges({ ...base, propertyId: randomUUID() })).toEqual([]);
      expect(await store.listChanges({ organizationId: randomUUID(), limit: 10 })).toEqual([]);
      await expect(store.listChanges({ ...base, limit: 0 })).rejects.toThrow(AiOperationStoreError);
    } finally {
      await admin.query(`DELETE FROM platform.ai_operations WHERE organization_id = $1::uuid`, [
        org,
      ]);
      await admin.query(`DELETE FROM identity.organizations WHERE id = $1::uuid`, [org]);
    }
  });

  it("goes with its property", async () => {
    const property = randomUUID();
    await admin.query(
      `INSERT INTO hotel_catalog.properties (id, public_id, display_name)
       VALUES ($1::uuid, $2, 'AI changes hotel 2')`,
      [property, `ai-changes-${property}`],
    );
    const asked = change({ propertyId: property });
    const { operation } = await store.propose(
      { ...asked, arguments: { ...asked.arguments, propertyId: property } },
      T0,
    );
    await admin.query(`DELETE FROM hotel_catalog.properties WHERE id = $1::uuid`, [property]);
    expect(await store.find(operation.id)).toBeNull();
  });

  it("deletes changes after 90 days, with the text their arguments carry", async () => {
    const retention = createPgAiActionLogRetentionStore({ connectionString: URL_!, max: 1 });
    const dbNow = (await admin.query<{ now: Date }>("SELECT now()")).rows[0]!.now.getTime();
    const day = 24 * 60 * 60_000;
    const old = await store.propose(change(), new Date(dbNow - 91 * day));
    const recent = await store.propose(change(), new Date(dbNow - 89 * day));
    try {
      // The database is shared with other suites: drain, then check only this suite's rows.
      let purged: number;
      do purged = (await retention.purgeExpiredBatch(new Date(dbNow), 1_000)).operations;
      while (purged > 0);
      expect(await store.find(old.operation.id)).toBeNull();
      expect(await store.find(recent.operation.id)).not.toBeNull();
    } finally {
      await retention.close();
    }
  });
});
