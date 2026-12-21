// How an AI asks for a change (VAY-2524): only changes offered on its surface, with valid input,
// on a property and with rights the person has now; a change to a record that exists keeps the
// version vayada reads now, never one from the AI; the ask is one pending operation and one log
// row, and nothing runs.
import { describe, expect, it } from "vitest";

import { memoryAiActionLog } from "../actionLog/memoryActionLog.fixtures.js";
import { WORLD, FORBIDDEN, worldContext } from "../actions/actionTestWorld.fixtures.js";
import { CHANGE_FIXTURES } from "../actions/changeFixtures.fixtures.js";
import { HOTEL_IS_LIVE, type ChangeAction } from "../actions/defineChangeAction.js";
import { CHANGE_ACTIONS } from "../actions/registry.js";
import { roomBlockCreate, roomBlockRelease } from "../actions/roomBlocks.js";
import {
  AiChangeCapError,
  type AiOperation,
  type AiOperationStore,
  type ProposedChange,
} from "../executor/operationStore.js";
import type { ChangeCaps } from "./changeCaps.js";
import type { CurrentState } from "./currentState.js";
import { MCP_GUEST_TEXT_GUARD_MS } from "../mcp/mcpChangePolicy.js";
import {
  AFTER_GUEST_TEXT_MESSAGE,
  createAiChangeProposer,
  FINANCE_OFF_MESSAGE,
  GUEST_DATA_ASK_FIRST_MS,
  type GuestDataReadSince,
  type GuestTextCheck,
} from "./proposeChange.js";

const { OWNER, MEMBER, ORG_A, P1, P2, CONVERSATION } = WORLD;
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const BLOCK = "abababab-0000-4000-8000-000000000001";
const OP = "11111111-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-09T09:40:00Z");
const CALENDAR = ["pms.calendar.manage", "pms.calendar.read"] as const;

const inApp = { ...roomBlockCreate, surfaces: ["in_app"] } as ChangeAction;
const release = { ...roomBlockRelease, surfaces: ["in_app"] } as ChangeAction;
const args = (propertyId: string = P1) => ({
  propertyId,
  roomTypeId: DELUXE,
  roomIds: [R12],
  startsOn: "2026-12-12",
  endsOn: "2026-12-14",
  reason: "  shower repair ",
});

function setUp(
  offered: readonly ChangeAction[] = [inApp, release],
  storeFails = false,
  current: CurrentState | Error = { ok: true, values: { expectedVersion: "3" } },
  ran: AiOperation | null = null,
  caps?: ChangeCaps,
) {
  const proposed: ProposedChange[] = [];
  const reads: unknown[][] = [];
  const runsLookedUp: ProposedChange[] = [];
  const store: Pick<AiOperationStore, "propose" | "findRun"> = {
    async findRun(change) {
      runsLookedUp.push(change);
      return ran;
    },
    async propose(change) {
      if (storeFails) throw new Error("AI operation store query failed (57P01)");
      proposed.push(change);
      return {
        operation: {
          id: OP,
          status: "pending",
          expiresAt: "2026-12-09T09:55:00.000Z",
        } as AiOperation,
        created: true,
      };
    },
  };
  const log = memoryAiActionLog();
  const failures: unknown[] = [];
  const started: ProposedChange[] = [];
  const propose = createAiChangeProposer({
    store,
    log,
    onLogFailure: (error) => failures.push(error),
    async readCurrentState(context, action, input) {
      reads.push([context.delegation?.toolCallId, action.key, input]);
      if (current instanceof Error) throw current;
      return current;
    },
    findAction: (key) => offered.find((action) => action.key === key),
    now: () => NOW,
    // VAY-2663: an MCP change runs at once.
    async startNow(change) {
      started.push(change);
      return { id: OP, status: "done", expiresAt: null } as AiOperation;
    },
    guestTextReadSince: async () => false,
    ...(caps ? { caps } : {}),
  });
  return { propose, proposed, log, failures, reads, runsLookedUp, started };
}

describe("an AI asking for a change (VAY-2524)", () => {
  it("records one pending change and one log row, and runs nothing", async () => {
    const { propose, proposed, log, failures } = setUp();
    const context = await worldContext(OWNER, ORG_A, CALENDAR);
    const result = await propose(context, {
      action: "room_block_create@1",
      arguments: args(),
      client: "vayada:pms",
      requestScope: "turn-7",
      externalCallId: "toolu_01",
    });
    expect(result).toEqual({
      ok: true,
      pendingActionId: OP,
      status: "pending",
      expiresAt: "2026-12-09T09:55:00.000Z",
      created: true,
    });
    expect(proposed).toEqual([
      {
        organizationId: ORG_A,
        propertyId: P1,
        userId: OWNER,
        surface: "in_app",
        connectionId: undefined,
        conversationId: CONVERSATION,
        requestScope: "turn-7",
        client: "vayada:pms",
        action: inApp,
        // As checked: the reason trimmed.
        arguments: { ...args(), reason: "shower repair" },
      },
    ]);
    expect(log.rows).toEqual([
      expect.objectContaining({
        action: "room_block_create",
        group: "ask",
        outcome: "ok",
        operationId: OP,
        correlationId: `op_${OP}`,
        propertyId: P1,
        userId: OWNER,
        surface: "in_app",
        conversationId: CONVERSATION,
        recordsChanged: [],
        externalCallId: "toolu_01",
        requestId: context.delegation!.toolCallId,
      }),
    ]);
    // The free-text reason is never logged.
    expect(JSON.stringify(log.rows)).not.toContain("shower");
    expect(failures).toEqual([]);
  });

  it("keeps the version vayada reads now, never one the AI sends (Flamur, 2026-11-24)", async () => {
    const { propose, proposed, log, reads } = setUp();
    const context = await worldContext(OWNER, ORG_A, CALENDAR);
    const result = await propose(context, {
      action: "room_block_release@1",
      arguments: { propertyId: P1, blockId: BLOCK.toUpperCase() },
      client: "vayada:pms",
    });
    expect(result).toMatchObject({ ok: true, pendingActionId: OP });
    // Read once, as this tool call, for the record as the change names it (ids in lower case).
    expect(reads).toEqual([
      [context.delegation!.toolCallId, "room_block_release@1", { propertyId: P1, blockId: BLOCK }],
    ]);
    // The change keeps it beside the AI's arguments (not in the business key): the route and the
    // card compare it.
    expect(proposed[0]).toMatchObject({
      arguments: { propertyId: P1, blockId: BLOCK },
      versions: { expectedVersion: "3" },
    });
    expect(log.rows).toEqual([expect.objectContaining({ outcome: "ok", operationId: OP })]);

    // What the record was before, read with the version, is kept for its Undo (VAY-2559).
    const before = setUp(undefined, false, {
      ok: true,
      values: { expectedVersion: "3" },
      undoState: { status: "active" },
    });
    await before.propose(context, {
      action: "room_block_release@1",
      arguments: { propertyId: P1, blockId: BLOCK },
      client: "vayada:pms",
    });
    expect(before.proposed[0]).toMatchObject({
      versions: { expectedVersion: "3" },
      undoState: { status: "active" },
    });
    expect(proposed[0]).not.toHaveProperty("undoState");

    // A version from the AI is no input at all.
    const sent = setUp();
    expect(
      await sent.propose(context, {
        action: "room_block_release@1",
        arguments: { propertyId: P1, blockId: BLOCK, expectedVersion: "1" },
        client: "vayada:pms",
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(sent.reads).toEqual([]);
    expect(sent.proposed).toEqual([]);

    // Something new has no version to read.
    const created = setUp();
    await created.propose(context, {
      action: "room_block_create@1",
      arguments: args(),
      client: "vayada:pms",
    });
    expect(created.reads).toEqual([]);
    expect(created.proposed).toHaveLength(1);
  });

  it.each([
    [
      "a record that is not there",
      { ok: false, reason: "missing" },
      "not_found",
      "What this change is for is not there any more.",
      "invalid",
    ],
    [
      "a record the person can't read",
      { ok: false, reason: "not_allowed" },
      "not_allowed",
      "You can't make this change on this property.",
      "denied",
    ],
    [
      "a read that can't answer now",
      { ok: false, reason: "unavailable" },
      "unavailable",
      "vayada can't check this change right now. Try again.",
      "failed",
    ],
    [
      "a version of another shape",
      { ok: true, values: { expectedVersion: 3 } },
      "unavailable",
      "vayada can't check this change right now. Try again.",
      "failed",
    ],
    [
      "a read that answers more than the version",
      { ok: true, values: { expectedVersion: "3", blockId: R12 } },
      "unavailable",
      "vayada can't check this change right now. Try again.",
      "failed",
    ],
    [
      "a read without the version",
      { ok: true, values: {} },
      "unavailable",
      "vayada can't check this change right now. Try again.",
      "failed",
    ],
  ] as const)("refuses %s, and keeps nothing", async (_label, current, code, message, outcome) => {
    const { propose, proposed, log } = setUp(undefined, false, current as CurrentState);
    expect(
      await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_release@1",
        arguments: { propertyId: P1, blockId: BLOCK },
        client: "vayada:pms",
      }),
    ).toEqual({ ok: false, error: { code, message } });
    expect(proposed).toEqual([]);
    expect(log.rows).toEqual([expect.objectContaining({ outcome, errorCode: code })]);
  });

  it("gives a retry the run that made its record go (a block it released), never a second card", async () => {
    const done = { id: OP, status: "done", expiresAt: null } as AiOperation;
    const { propose, proposed, log, runsLookedUp } = setUp(
      undefined,
      false,
      { ok: false, reason: "missing" },
      done,
    );
    const context = await worldContext(OWNER, ORG_A, CALENDAR);
    expect(
      await propose(context, {
        action: "room_block_release@1",
        arguments: { propertyId: P1, blockId: BLOCK },
        client: "vayada:pms",
        requestScope: "turn-7",
      }),
    ).toEqual({ ok: true, pendingActionId: OP, status: "done", expiresAt: null, created: false });
    // Looked up by the AI's own ask, in its turn; nothing new is stored.
    expect(runsLookedUp).toEqual([
      expect.objectContaining({
        arguments: { propertyId: P1, blockId: BLOCK },
        requestScope: "turn-7",
        conversationId: CONVERSATION,
      }),
    ]);
    expect(runsLookedUp[0]!.versions).toBeUndefined();
    expect(proposed).toEqual([]);
    expect(log.rows).toEqual([expect.objectContaining({ outcome: "ok", operationId: OP })]);
  });

  it("reads nothing before the person's rights allow the change", async () => {
    const { propose, reads } = setUp();
    // The member may use P1 only.
    const member = await worldContext(MEMBER, ORG_A, CALENDAR);
    expect(
      await propose(member, {
        action: "room_block_release@1",
        arguments: { propertyId: P2, blockId: BLOCK },
        client: "x",
      }),
    ).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(reads).toEqual([]);
  });

  it("logs a read that broke, then throws", async () => {
    const { propose, proposed, log } = setUp(undefined, false, new Error("inject failed"));
    await expect(
      propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_release@1",
        arguments: { propertyId: P1, blockId: BLOCK },
        client: "vayada:pms",
      }),
    ).rejects.toThrow("inject failed");
    expect(log.rows).toEqual([
      expect.objectContaining({ outcome: "failed", errorCode: "read_failed", operationId: null }),
    ]);
    expect(proposed).toEqual([]);
  });

  // VAY-2663 (decision 279a): over MCP it runs at once; in the app the same change asks first.
  it("runs an MCP change at once on the connection, and asks first in the app", async () => {
    const both = { ...roomBlockCreate, surfaces: ["in_app", "mcp"] } as ChangeAction;
    const { propose, proposed, started, log } = setUp([both]);
    const result = await propose(await worldContext(OWNER, ORG_A, CALENDAR, "mcp"), {
      action: "room_block_create@1",
      arguments: args(),
      client: "claude.ai",
    });
    expect(result).toMatchObject({ ok: true, pendingActionId: OP, status: "done", created: true });
    expect(proposed).toEqual([]);
    expect(started[0]).toMatchObject({
      surface: "mcp",
      connectionId: CONVERSATION,
      conversationId: undefined,
      action: { name: "room_block_create", group: "do" },
    });
    expect(log.rows.at(-1)).toMatchObject({ group: "do", outcome: "ok", operationId: OP });

    const inApp = setUp([both]);
    await expect(
      inApp.propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_create@1",
        arguments: args(),
        client: "in_app_assistant",
      }),
    ).resolves.toMatchObject({ ok: true, status: "pending" });
    expect([inApp.proposed.length, inApp.started.length]).toEqual([1, 0]);
  });

  it("offers in the app only the changes made for it: a promo code (VAY-2527), a cancel (VAY-2560)", async () => {
    const inTheApp = CHANGE_ACTIONS.filter((action) => action.surfaces.includes("in_app"));
    expect(inTheApp.map((action) => action.key)).toEqual([
      "promo_code_create@1",
      "booking_cancel@1",
      "booking_dates_change@1",
      "booking_page_publish@1",
    ]);
    const notInTheApp = CHANGE_ACTIONS.filter((action) => !action.surfaces.includes("in_app"));
    const { propose, proposed, log } = setUp(CHANGE_ACTIONS);
    for (const action of notInTheApp) {
      const result = await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: action.key,
        arguments: args(),
        client: "vayada:pms",
      });
      expect(result).toEqual({
        ok: false,
        error: { code: "unknown_action", message: "This change is not available here." },
      });
    }
    expect(proposed).toEqual([]);
    expect(log.rows.map((row) => row.outcome)).toEqual(notInTheApp.map(() => "invalid"));
  });

  it("refuses a promo code past the AI's limits with every reason, and makes no card (VAY-2527)", async () => {
    const { propose, proposed, log, reads } = setUp(CHANGE_ACTIONS);
    const result = await propose(await worldContext(OWNER, ORG_A, ["booking.promos.manage"]), {
      action: "promo_code_create@1",
      arguments: {
        propertyId: P1,
        code: "HALF",
        discountType: "percentage",
        discountValue: "50",
        validUntil: "2027-06-30",
      },
      client: "vayada:booking-admin",
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "outside_limits",
        message: [
          "vayada can't make this code. Codes made by AI can be at most 20% off, need an end " +
            "date at most 90 days away and at most 20 uses.",
          "50% off: at most 20% off.",
          "Ends Wed 30 Jun 2027: at most 90 days away (Tue 9 Mar 2027).",
          "No use limit: it needs one, at most 20 uses.",
          "The person can make this code by hand in Booking Admin › Promos.",
        ].join("\n"),
        limits: [
          "50% off: at most 20% off.",
          "Ends Wed 30 Jun 2027: at most 90 days away (Tue 9 Mar 2027).",
          "No use limit: it needs one, at most 20 uses.",
        ],
      },
    });
    expect(reads).toEqual([]);
    expect(proposed).toEqual([]);
    expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "outside_limits" });
  });

  it("asks for a promo code inside the limits, switched off (VAY-2527)", async () => {
    const { propose, proposed } = setUp(CHANGE_ACTIONS);
    const result = await propose(await worldContext(OWNER, ORG_A, ["booking.promos.manage"]), {
      action: "promo_code_create@1",
      arguments: {
        propertyId: P1,
        code: "WINTER15",
        discountType: "percentage",
        discountValue: "15",
        validUntil: "2027-03-09",
        maxUses: 20,
      },
      client: "vayada:booking-admin",
    });
    expect(result.ok).toBe(true);
    expect(proposed[0]).toMatchObject({
      action: expect.objectContaining({ key: "promo_code_create@1" }),
      arguments: expect.objectContaining({ code: "WINTER15", isActive: false, maxUses: 20 }),
    });
  });

  it("refuses on what vayada read, in its words, and makes no card (VAY-2526)", async () => {
    const limits = ["This is 34 prices. AI can change 30 at once."];
    const { propose, proposed, log, reads } = setUp(undefined, false, {
      ok: false,
      reason: "refused",
      refusal: { code: "outside_limits", message: "vayada can't make this change.", limits },
    });
    const result = await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
      action: "room_block_release@1",
      arguments: { propertyId: P1, blockId: BLOCK },
      client: "vayada:pms",
    });
    expect(result).toEqual({
      ok: false,
      error: { code: "outside_limits", message: "vayada can't make this change.", limits },
    });
    expect(reads).toHaveLength(1);
    expect(proposed).toEqual([]);
    expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "outside_limits" });
    // Nothing to change: invalid input, without limits.
    const nothing = setUp(undefined, false, {
      ok: false,
      reason: "refused",
      refusal: { code: "invalid_input", message: "These nights have already passed." },
    });
    expect(
      await nothing.propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_release@1",
        arguments: { propertyId: P1, blockId: BLOCK },
        client: "vayada:pms",
      }),
    ).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "These nights have already passed." },
    });
    // A retry of an ask that already ran gets that run: its own prices are why nothing would
    // change now.
    const done = { id: OP, status: "done", expiresAt: null } as AiOperation;
    const retry = setUp(
      undefined,
      false,
      {
        ok: false,
        reason: "refused",
        refusal: { code: "invalid_input", message: "Nothing would change." },
      },
      done,
    );
    expect(
      await retry.propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_release@1",
        arguments: { propertyId: P1, blockId: BLOCK },
        client: "vayada:pms",
      }),
    ).toEqual({ ok: true, pendingActionId: OP, status: "done", expiresAt: null, created: false });
    expect(retry.runsLookedUp).toHaveLength(1);
    expect(retry.proposed).toEqual([]);
  });

  it("refuses an AI app's change over its caps before reading anything, and records nothing (VAY-2528)", async () => {
    const onMcp = { ...roomBlockRelease, surfaces: ["mcp"] } as ChangeAction;
    const asked: unknown[][] = [];
    const caps: ChangeCaps = async (change, action, askFirstActions) => {
      asked.push([change.connectionId, action.name, askFirstActions]);
      return { message: "10 changes from this AI app are still waiting for an answer in vayada." };
    };
    const { propose, proposed, log, reads } = setUp([onMcp], false, undefined, null, caps);
    const result = await propose(await worldContext(OWNER, ORG_A, CALENDAR, "mcp"), {
      action: "room_block_release@1",
      arguments: { propertyId: P1, blockId: BLOCK },
      client: "claude.ai",
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "limited",
        message: "10 changes from this AI app are still waiting for an answer in vayada.",
      },
    });
    // Of the registered changes only a check-out (no Undo, VAY-2559), a manual booking
    // (VAY-2525), a promo code (VAY-2527), a bulk price change (VAY-2526), the booking
    // confirmation again, a booking marked paid, a published review response, a message to a
    // guest and an answer to a guest's change request (VAY-2532) always ask first.
    expect(asked).toEqual([
      [
        CONVERSATION,
        "room_block_release",
        [
          "booking_check_out",
          "booking_create",
          "promo_code_create",
          "prices_change",
          "booking_confirmation_email_send",
          "booking_mark_paid",
          "booking_request_accept",
          "review_reply_publish",
          "inbox_message_send",
          "booking_change_accept",
          "booking_change_decline",
          "booking_extras_accept",
          "booking_extras_decline",
          "booking_request_reject",
          "booking_cancel",
          "booking_dates_change",
          "booking_page_publish",
        ],
      ],
    ]);
    expect(reads).toEqual([]);
    expect(proposed).toEqual([]);
    expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "limited" });
  });

  it("refuses an in-app change on MCP, and an unknown one", async () => {
    const { propose, proposed } = setUp();
    const mcp = await worldContext(OWNER, ORG_A, CALENDAR, "mcp");
    for (const action of ["room_block_create@1", "room_block_create@2", "anything"]) {
      expect(await propose(mcp, { action, arguments: args(), client: "claude.ai" })).toMatchObject({
        ok: false,
        error: { code: "unknown_action" },
      });
    }
    expect(proposed).toEqual([]);
  });

  it("refuses invalid input, naming paths, never the values sent", async () => {
    const { propose, proposed, log } = setUp();
    const result = await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
      action: "room_block_create@1",
      arguments: { ...args(), roomIds: [FORBIDDEN], extra: FORBIDDEN },
      client: "vayada:pms",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(JSON.stringify(result)).not.toContain(FORBIDDEN);
    expect(JSON.stringify(log.rows)).not.toContain(FORBIDDEN);
    expect(log.rows).toEqual([expect.objectContaining({ outcome: "invalid", propertyId: null })]);
    expect(proposed).toEqual([]);
  });

  it("refuses a property outside the person's access, and a change their rights don't allow", async () => {
    const { propose, proposed, log } = setUp();
    // The member may use P1 only.
    const member = await worldContext(MEMBER, ORG_A, CALENDAR);
    expect(
      await propose(member, { action: "room_block_create@1", arguments: args(P2), client: "x" }),
    ).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    const reader = await worldContext(OWNER, ORG_A, ["pms.calendar.read"]);
    expect(
      await propose(reader, { action: "room_block_create@1", arguments: args(), client: "x" }),
    ).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(log.rows.map((row) => [row.outcome, row.propertyId])).toEqual([
      ["denied", null],
      ["denied", P1],
    ]);
    expect(proposed).toEqual([]);
  });

  it("refuses nights in the wrong order as invalid input, never as a card that changed", async () => {
    const { propose, proposed } = setUp();
    expect(
      await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_create@1",
        arguments: { ...args(), endsOn: "2026-12-11" },
        client: "vayada:pms",
      }),
    ).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "endsOn: must not be before startsOn" },
    });
    expect(proposed).toEqual([]);
  });

  it("stores ids in lower case, so one change asked in any letter case is one question", async () => {
    const { propose, proposed, log } = setUp();
    const result = await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
      action: "room_block_create@1",
      arguments: {
        ...args(P1.toUpperCase()),
        roomTypeId: DELUXE.toUpperCase(),
        roomIds: [R12.toUpperCase(), R12],
      },
      client: "vayada:pms",
    });
    expect(result.ok).toBe(true);
    expect(proposed[0]).toMatchObject({
      propertyId: P1,
      arguments: { propertyId: P1, roomTypeId: DELUXE, roomIds: [R12, R12] },
    });
    expect(log.rows[0]).toMatchObject({ propertyId: P1, outcome: "ok" });
  });

  it("passes vayada's own preview digest and its shorter expiry to the stored change", async () => {
    const { propose, proposed } = setUp();
    await propose(await worldContext(OWNER, ORG_A, CALENDAR), {
      action: "room_block_create@1",
      arguments: args(),
      client: "vayada:pms",
      previewSha256: "b".repeat(64),
      expiresInMs: 600_000,
    });
    expect(proposed[0]).toMatchObject({ previewSha256: "b".repeat(64), expiresInMs: 600_000 });
  });

  it("logs an ask the store could not keep, then throws", async () => {
    const { propose, log } = setUp([inApp], true);
    await expect(
      propose(await worldContext(OWNER, ORG_A, CALENDAR), {
        action: "room_block_create@1",
        arguments: args(),
        client: "vayada:pms",
      }),
    ).rejects.toThrow("AI operation store query failed");
    expect(log.rows).toEqual([
      expect.objectContaining({ outcome: "failed", errorCode: "store_failed", operationId: null }),
    ]);
  });

  it("needs the tool call's own delegated context", async () => {
    const { propose, proposed } = setUp();
    const context = await worldContext(OWNER, ORG_A, CALENDAR);
    await expect(
      propose({ ...context, delegation: undefined }, { action: "x", arguments: {}, client: "x" }),
    ).rejects.toThrow(TypeError);
    await expect(
      propose(
        { ...context, delegation: { ...context.delegation!, conversationId: undefined } },
        { action: "room_block_create@1", arguments: args(), client: "x" },
      ),
    ).rejects.toThrow(TypeError);
    // The person's own session with a delegation added on: not a tool call.
    for (const own of [
      { ...context, audit: { ...context.audit, source: "web" as const } },
      {
        ...context,
        actor: {
          ...context.actor,
          providerIdentity: { ...context.actor.providerIdentity, sessionId: "session_1" },
        },
      },
    ]) {
      await expect(
        propose(own, { action: "room_block_create@1", arguments: args(), client: "x" }),
      ).rejects.toThrow("proposeChange needs the tool call's delegated context");
    }
    expect(proposed).toEqual([]);
  });
});

describe("a reply draft, saved without a Yes (VAY-2527, decision 250)", () => {
  const THREAD = "cdcdcdcd-0000-4000-8000-000000000001";
  const draftOffered = {
    ...CHANGE_ACTIONS.find((action) => action.key === "inbox_reply_draft_save@1")!,
    surfaces: ["in_app"],
  } as ChangeAction;
  const INBOX = ["pms.inbox.reply", "pms.inbox.read"] as const;

  function draftSetUp(startNow?: (change: ProposedChange) => Promise<AiOperation>) {
    const proposed: ProposedChange[] = [];
    const log = memoryAiActionLog();
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return null;
        },
        async propose(change) {
          proposed.push(change);
          throw new Error("a draft is never left waiting for a Yes");
        },
      },
      log,
      onLogFailure: () => {},
      async readCurrentState() {
        return { ok: true, values: { expectedThreadVersion: 4 } };
      },
      findAction: (key) => (key === draftOffered.key ? draftOffered : undefined),
      now: () => NOW,
      ...(startNow ? { startNow } : {}),
    });
    return { propose, proposed, log };
  }
  const ask = { action: "inbox_reply_draft_save@1", client: "vayada:pms", requestScope: "turn-9" };
  const draftArgs = { propertyId: P1, threadId: THREAD, text: "Your pickup is booked for 13:30." };

  it("starts it at once and answers how it ended; nothing waits for a Yes", async () => {
    const started: ProposedChange[] = [];
    const { propose, proposed, log } = draftSetUp(async (change) => {
      started.push(change);
      return { id: OP, status: "done", expiresAt: null } as AiOperation;
    });
    const context = await worldContext(OWNER, ORG_A, INBOX);
    const result = await propose(context, { ...ask, arguments: draftArgs });
    expect(result).toEqual({
      ok: true,
      pendingActionId: OP,
      status: "done",
      expiresAt: null,
      created: true,
    });
    expect(proposed).toEqual([]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      action: draftOffered,
      arguments: { propertyId: P1, threadId: THREAD, text: "Your pickup is booked for 13:30." },
      versions: { expectedThreadVersion: 4 },
    });
    // Logged as a change without a Yes, never with the draft's text.
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]).toMatchObject({ group: "do", outcome: "ok", operationId: OP });
    expect(JSON.stringify(log.rows[0])).not.toContain("pickup");
  });

  it("is offered on MCP only: the app's assistant can't save one", async () => {
    const real = CHANGE_ACTIONS.find((action) => action.key === "inbox_reply_draft_save@1")!;
    const log = memoryAiActionLog();
    const started: ProposedChange[] = [];
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return null;
        },
        async propose() {
          throw new Error("never");
        },
      },
      log,
      onLogFailure: () => {},
      async readCurrentState() {
        return { ok: true, values: { expectedThreadVersion: 4 } };
      },
      findAction: (key) => (key === real.key ? real : undefined),
      now: () => NOW,
      async startNow(change) {
        started.push(change);
        return { id: OP, status: "done", expiresAt: null } as AiOperation;
      },
    });
    const context = await worldContext(OWNER, ORG_A, INBOX);
    await expect(propose(context, { ...ask, arguments: draftArgs })).resolves.toMatchObject({
      ok: false,
      error: { code: "unknown_action" },
    });
    expect(started).toEqual([]);
  });

  it("refuses when vayada can't run it now", async () => {
    const { propose, proposed } = draftSetUp();
    const context = await worldContext(OWNER, ORG_A, INBOX);
    await expect(propose(context, { ...ask, arguments: draftArgs })).resolves.toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    expect(proposed).toEqual([]);
  });
});

describe("a change without a Yes after the AI app read guest data (VAY-2635)", () => {
  const THREAD = "cdcdcdcd-0000-4000-8000-000000000002";
  const INBOX = ["pms.inbox.reply", "pms.inbox.read"] as const;
  const draft = {
    ...CHANGE_ACTIONS.find((action) => action.key === "inbox_reply_draft_save@1")!,
    surfaces: ["mcp"],
  } as ChangeAction;
  // No such change exists yet: defineChangeAction allows "do" only for drafts. The gate waits for
  // "Just do it" (Flamur's separate decision), so it is checked with a hand-made one.
  // VAY-2663: an MCP change never asks, so the gate is the app's (in_app) only.
  const justDo = {
    ...draft,
    name: "test_just_do",
    key: "test_just_do@1",
    draft: false,
    surfaces: ["in_app"],
  } as unknown as ChangeAction;

  function setUp(read?: GuestDataReadSince) {
    const proposed: ProposedChange[] = [];
    const started: ProposedChange[] = [];
    const asked: Parameters<GuestDataReadSince>[0][] = [];
    const log = memoryAiActionLog();
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return null;
        },
        async propose(change) {
          proposed.push(change);
          return {
            operation: { id: OP, status: "pending", expiresAt: NOW.toISOString() } as AiOperation,
            created: true,
          };
        },
      },
      log,
      onLogFailure: () => {},
      async readCurrentState() {
        return { ok: true, values: { expectedThreadVersion: 4 } };
      },
      findAction: (key) => [draft, justDo].find((action) => action.key === key),
      now: () => NOW,
      async startNow(change) {
        started.push(change);
        return { id: OP, status: "done", expiresAt: null } as AiOperation;
      },
      ...(read
        ? {
            guestDataReadSince: async (input) => {
              asked.push(input);
              return read(input);
            },
          }
        : {}),
    });
    return { propose, proposed, started, asked, log };
  }
  const args = { propertyId: P1, threadId: THREAD, text: "Your pickup is booked." };
  const call = (key: string) => ({ action: key, client: "claude-code", arguments: args });

  it("asks first after a read of guest data in the same chat, checked on the server", async () => {
    const { propose, proposed, started, asked, log } = setUp(async () => true);
    const context = await worldContext(OWNER, ORG_A, INBOX);
    const result = await propose(context, call("test_just_do@1"));
    expect(result).toMatchObject({ ok: true, status: "pending", created: true });
    expect(started).toEqual([]);
    expect(proposed).toHaveLength(1);
    expect(proposed[0]!.action).toMatchObject({ name: "test_just_do", group: "ask" });
    // It asked about this person's own chat, over the last 24 hours.
    expect(asked).toEqual([
      {
        organizationId: ORG_A,
        userId: OWNER,
        surface: "in_app",
        connectionId: null,
        conversationId: context.delegation!.conversationId,
        since: new Date(NOW.getTime() - GUEST_DATA_ASK_FIRST_MS),
      },
    ]);
    expect(GUEST_DATA_ASK_FIRST_MS).toBe(24 * 60 * 60 * 1000);
    expect(log.rows[0]).toMatchObject({ group: "ask", outcome: "ok", operationId: OP });
  });

  it("runs as designed without such a read: in another chat, for another person, after 24 hours", async () => {
    // The read answers for exactly this chat and window; none of these was marked.
    const { propose, proposed, started, log } = setUp(async () => false);
    const result = await propose(await worldContext(OWNER, ORG_A, INBOX), call("test_just_do@1"));
    expect(result).toMatchObject({ ok: true, status: "done" });
    expect(started).toHaveLength(1);
    expect(proposed).toEqual([]);
    expect(log.rows[0]).toMatchObject({ group: "do", outcome: "ok" });
  });

  it("caps a change that asks first as an ask, and passes the in-app chat to the read", async () => {
    const capped: unknown[][] = [];
    const proposed: ProposedChange[] = [];
    const asked: Parameters<GuestDataReadSince>[0][] = [];
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return null;
        },
        async propose(change) {
          proposed.push(change);
          return {
            operation: { id: OP, status: "pending", expiresAt: NOW.toISOString() } as AiOperation,
            created: true,
          };
        },
      },
      log: memoryAiActionLog(),
      onLogFailure: () => {},
      async readCurrentState() {
        return { ok: true, values: { expectedThreadVersion: 4 } };
      },
      caps: async (...args) => {
        capped.push(args);
        return null;
      },
      findAction: (key) => (key === justDo.key ? { ...justDo, surfaces: ["in_app"] } : undefined),
      now: () => NOW,
      async startNow() {
        throw new Error("never without a Yes here");
      },
      async guestDataReadSince(input) {
        asked.push(input);
        return true;
      },
    });
    const context = await worldContext(OWNER, ORG_A, INBOX);
    await propose(context, { ...call("test_just_do@1"), requestScope: "turn-1" });
    expect(proposed).toHaveLength(1);
    expect(capped[0]![1]).toMatchObject({ name: "test_just_do", groupAfterUndo: "ask" });
    expect(capped[0]![3]).toEqual(["inbox_reply_draft_save", "review_reply_draft_save"]);
    expect(asked[0]).toMatchObject({
      surface: "in_app",
      connectionId: null,
      conversationId: context.delegation!.conversationId,
    });
  });

  it("asks first when it can't tell, and when nothing can tell", async () => {
    for (const read of [
      async () => Promise.reject(new Error("pool exhausted")),
      undefined,
    ] as const) {
      const { propose, proposed, started } = setUp(read);
      await propose(await worldContext(OWNER, ORG_A, INBOX), call("test_just_do@1"));
      expect([proposed.length, started.length]).toEqual([1, 0]);
    }
  });

  it("never makes a draft ask: drafts are saved without a Yes, also after guest text (decision 250)", async () => {
    const { propose, proposed, started, asked } = setUp(async () => true);
    const result = await propose(
      await worldContext(OWNER, ORG_A, INBOX, "mcp"),
      call("inbox_reply_draft_save@1"),
    );
    expect(result).toMatchObject({ ok: true, status: "done" });
    expect([proposed.length, started.length, asked.length]).toEqual([0, 1, 0]);
  });
});

describe("a text to a guest, checked before any card (VAY-2532)", () => {
  const REVIEW = "abababab-0000-4000-8000-0000000000aa";
  const publish = CHANGE_ACTIONS.find((action) => action.key === "review_reply_publish@1")!;
  const INBOX = ["pms.inbox.reply", "pms.inbox.read"] as const;
  const ask = (text: string) => ({
    action: "review_reply_publish@1",
    arguments: { propertyId: P1, reviewId: REVIEW, text },
    client: "claude.ai",
  });

  function textSetUp(
    guestTextCheck?: GuestTextCheck,
    current: CurrentState = { ok: true, values: {} },
    ran: AiOperation | null = null,
  ) {
    const proposed: ProposedChange[] = [];
    const started: ProposedChange[] = [];
    const capped: string[] = [];
    const reads: string[] = [];
    const log = memoryAiActionLog();
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return ran;
        },
        async propose(change) {
          proposed.push(change);
          return {
            operation: { id: OP, status: "pending", expiresAt: null } as AiOperation,
            created: true,
          };
        },
      },
      async startNow(change) {
        started.push(change);
        return { id: OP, status: "done", expiresAt: null } as AiOperation;
      },
      guestTextReadSince: async () => false,
      log,
      onLogFailure: () => {},
      // A new response's read only checks its review (VAY-2532 card A).
      async readCurrentState(_context, action) {
        reads.push(action.key);
        return current;
      },
      findAction: (key) => (key === publish.key ? publish : undefined),
      caps: async (_change, action) => {
        capped.push(action.name);
        return null;
      },
      now: () => NOW,
      ...(guestTextCheck ? { guestTextCheck } : {}),
    });
    return { propose, proposed, started, capped, reads, log };
  }

  it("refuses in vayada's words before the caps and the card, and logs no text", async () => {
    const checked: unknown[] = [];
    const { propose, proposed, capped, log } = textSetUp(async (input) => {
      checked.push(input);
      return "vayada didn't ask: a public review response can't hold links or bank details.";
    });
    const result = await propose(
      await worldContext(OWNER, ORG_A, INBOX, "mcp"),
      ask("Book direct at www.example.com"),
    );
    expect(result).toEqual({
      ok: false,
      error: {
        code: "guest_text",
        message: "vayada didn't ask: a public review response can't hold links or bank details.",
      },
    });
    // A review response is public and belongs to no conversation: every booking counts.
    expect(checked).toEqual([
      { propertyId: P1, threadId: null, texts: ["Book direct at www.example.com"], public: true },
    ]);
    expect(capped).toEqual([]);
    expect(proposed).toEqual([]);
    expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "guest_text" });
    expect(JSON.stringify(log.rows)).not.toContain("example.com");
  });

  it("runs at once over MCP when the text passes, counted against the caps (VAY-2663)", async () => {
    const { propose, proposed, started, capped } = textSetUp(async () => null);
    const result = await propose(
      await worldContext(OWNER, ORG_A, INBOX, "mcp"),
      ask("Thank you, we hope to see you again."),
    );
    expect(result).toMatchObject({ ok: true, pendingActionId: OP, status: "done" });
    expect(capped).toEqual(["review_reply_publish"]);
    expect(proposed).toEqual([]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      action: { key: "review_reply_publish@1", group: "do" },
      arguments: { propertyId: P1, reviewId: REVIEW, text: "Thank you, we hope to see you again." },
    });
    // The review was read to check it; a new response keeps no versions.
    expect(started[0]).not.toHaveProperty("versions");
  });

  it("makes no card for a review that isn't there, has a response, or can't be read", async () => {
    const answered = {
      code: "invalid_input" as const,
      message: "vayada didn't ask: this review already has a response, or one is on its way.",
    };
    for (const [current, error] of [
      [
        { ok: false, reason: "missing" },
        { code: "not_found", message: "What this change is for is not there any more." },
      ],
      [{ ok: false, reason: "refused", refusal: answered }, answered],
      [
        { ok: false, reason: "not_allowed" },
        { code: "not_allowed", message: "You can't make this change on this property." },
      ],
      // A check read gives no values: anything else isn't this change's answer.
      [{ ok: true, values: { expectedVersion: "3" } }, { code: "unavailable" }],
    ] as const) {
      const { propose, proposed, reads } = textSetUp(async () => null, current as CurrentState);
      const result = await propose(
        await worldContext(OWNER, ORG_A, INBOX, "mcp"),
        ask("Thank you, we hope to see you again."),
      );
      expect(result, JSON.stringify(current)).toMatchObject({ ok: false, error });
      expect(reads).toEqual(["review_reply_publish@1"]);
      expect(proposed).toEqual([]);
    }
  });

  it("answers a retry of an ask whose response was published with that run", async () => {
    const { propose, proposed } = textSetUp(
      async () => null,
      {
        ok: false,
        reason: "refused",
        refusal: {
          code: "invalid_input",
          message: "vayada didn't ask: this review already has a response, or one is on its way.",
        },
      },
      { id: OP, status: "done", expiresAt: null } as AiOperation,
    );
    const result = await propose(
      await worldContext(OWNER, ORG_A, INBOX, "mcp"),
      ask("Thank you, we hope to see you again."),
    );
    expect(result).toMatchObject({ ok: true, pendingActionId: OP, status: "done", created: false });
    expect(proposed).toEqual([]);
  });

  it("asks nothing when no check is wired, and logs a check that broke, then throws", async () => {
    const unwired = textSetUp();
    await expect(
      unwired.propose(await worldContext(OWNER, ORG_A, INBOX, "mcp"), ask("Thank you.")),
    ).resolves.toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(unwired.proposed).toEqual([]);

    const broken = textSetUp(async () => {
      throw new Error("guest text read failed (57P01)");
    });
    await expect(
      broken.propose(await worldContext(OWNER, ORG_A, INBOX, "mcp"), ask("Thank you.")),
    ).rejects.toThrow(/57P01/);
    expect(broken.proposed).toEqual([]);
    expect(broken.capped).toEqual([]);
    expect(broken.log.rows.at(-1)).toMatchObject({ outcome: "failed", errorCode: "read_failed" });
  });
});

describe("a change read from a preview (VAY-2532 D2)", () => {
  const BOOKING = "adadadad-0000-4000-8000-000000000001";
  const PREVIEW = "a0a0a0a0-0000-4000-8000-000000000001";
  // VAY-2663: over MCP a change runs at once, so the card's window is the app's (in_app).
  const reject = {
    ...CHANGE_ACTIONS.find((action) => action.key === "booking_request_reject@1")!,
    surfaces: ["in_app"],
  } as ChangeAction;
  const RESERVATIONS = ["pms.reservation.update", "pms.reservation.read"] as const;
  const ask = (guestMessage?: string) => ({
    action: "booking_request_reject@1",
    arguments: {
      propertyId: P1,
      guestBookingId: BOOKING,
      reason: "Room closed for repairs",
      ...(guestMessage ? { guestMessage } : {}),
    },
    client: "claude.ai",
  });

  function previewSetUp(current: CurrentState, expiresInMs?: number) {
    const proposed: ProposedChange[] = [];
    const checked: unknown[] = [];
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return null;
        },
        async propose(change) {
          proposed.push(change);
          return {
            operation: { id: OP, status: "pending", expiresAt: null } as AiOperation,
            created: true,
          };
        },
      },
      log: memoryAiActionLog(),
      onLogFailure: () => {},
      async readCurrentState() {
        return current;
      },
      findAction: (key) => (key === reject.key ? reject : undefined),
      now: () => NOW,
      guestTextCheck: async (input) => {
        checked.push(input);
        return null;
      },
    });
    const run = async (request = ask("We are sorry.")) =>
      propose(await worldContext(OWNER, ORG_A, RESERVATIONS), {
        ...request,
        ...(expiresInMs !== undefined ? { expiresInMs } : {}),
      });
    return { run, proposed, checked };
  }
  const until = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

  it("closes the card a minute before the preview expires, and keeps the preview's id", async () => {
    const { run, proposed, checked } = previewSetUp({
      ok: true,
      values: { previewId: PREVIEW },
      answerBy: until(600_000),
    });
    await expect(run()).resolves.toMatchObject({ ok: true, pendingActionId: OP });
    expect(proposed).toHaveLength(1);
    expect(proposed[0]).toMatchObject({
      arguments: {
        propertyId: P1,
        guestBookingId: BOOKING,
        reason: "Room closed for repairs",
        guestMessage: "We are sorry.",
      },
      versions: { previewId: PREVIEW },
      expiresInMs: 540_000,
    });
    // The message reaches the guest: checked before the card, with every booking counting.
    expect(checked).toEqual([
      { propertyId: P1, threadId: null, texts: ["We are sorry."], public: false },
    ]);
  });

  it("keeps a shorter window it was given, and asks nothing with too little time left", async () => {
    const shorter = previewSetUp(
      { ok: true, values: { previewId: PREVIEW }, answerBy: until(600_000) },
      120_000,
    );
    await shorter.run();
    expect(shorter.proposed[0]?.expiresInMs).toBe(120_000);
    for (const left of [119_999, 60_000, -1]) {
      const late = previewSetUp({
        ok: true,
        values: { previewId: PREVIEW },
        answerBy: until(left),
      });
      await expect(late.run()).resolves.toMatchObject({
        ok: false,
        error: { code: "unavailable" },
      });
      expect(late.proposed, String(left)).toEqual([]);
    }
  });

  it("tells the AI vayada's words when the preview says no", async () => {
    const message = "vayada didn't ask: this stay has already started.";
    const { run, proposed } = previewSetUp({
      ok: false,
      reason: "refused",
      refusal: { code: "invalid_input", message },
    });
    await expect(run()).resolves.toEqual({ ok: false, error: { code: "invalid_input", message } });
    expect(proposed).toEqual([]);
  });
});

// VAY-2663 (decision 279a): an AI app's MCP change runs at once from the chat. One guard: after the
// AI app read guest-written text, a change that moves money or reaches a guest is made in vayada.
// Money moves only as vayada read it, named back by the AI app, and up to MCP's ceiling.
describe("an MCP change runs at once (VAY-2663)", () => {
  const BOOKING = "adadadad-0000-4000-8000-000000000002";
  const THREAD = "cdcdcdcd-0000-4000-8000-000000000003";
  const PMS = [
    "pms.reservation.update",
    "pms.reservation.read",
    "pms.inbox.reply",
    "pms.inbox.read",
    "pms.finance.read",
  ] as const;
  const action = (key: string) => CHANGE_ACTIONS.find((each) => each.key === key)!;
  const note = {
    action: "booking_note_add@1",
    arguments: { propertyId: P1, guestBookingId: BOOKING, body: "Late arrival." },
    client: "claude.ai",
  };
  const message = {
    action: "inbox_message_send@1",
    arguments: { propertyId: P1, threadId: THREAD, text: "Your room is ready." },
    client: "claude.ai",
  };
  const markPaid = (confirmAmount?: string) => ({
    action: "booking_mark_paid@1",
    arguments: { propertyId: P1, guestBookingId: BOOKING, settlementMethod: "cash" },
    client: "claude.ai",
    // The account lets AI apps see finance figures, and this person may see them here.
    guestData: ["finance"] as const,
    ...(confirmAmount !== undefined ? { confirmAmount } : {}),
  });
  const balance = (amountDecimal: string, currency = "EUR"): CurrentState => ({
    ok: true,
    values: { expectedBalanceAmount: amountDecimal, expectedCurrency: currency },
    money: { amountDecimal, currency },
  });

  function mcpSetUp(
    current: CurrentState = { ok: true, values: {} },
    guestText: GuestDataReadSince | null = async () => false,
    options: { ran?: AiOperation; startNow?: () => Promise<AiOperation> } = {},
  ) {
    const started: ProposedChange[] = [];
    const reads: string[] = [];
    const asked: Parameters<GuestDataReadSince>[0][] = [];
    const log = memoryAiActionLog();
    const propose = createAiChangeProposer({
      store: {
        async findRun() {
          return options.ran ?? null;
        },
        async propose() {
          throw new Error("an MCP change never asks");
        },
      },
      log,
      onLogFailure: () => {},
      async readCurrentState(_context, each) {
        reads.push(each.key);
        return current;
      },
      findAction: (key) => CHANGE_ACTIONS.find((each) => each.key === key),
      now: () => NOW,
      guestTextCheck: async () => null,
      async startNow(change) {
        started.push(change);
        if (options.startNow) return options.startNow();
        return { id: OP, status: "done", expiresAt: null } as AiOperation;
      },
      ...(guestText
        ? {
            guestTextReadSince: async (input) => {
              asked.push(input);
              return guestText(input);
            },
          }
        : {}),
    });
    const call = async (
      request: Parameters<typeof propose>[1],
      permissions: readonly string[] = PMS,
    ) => propose(await worldContext(OWNER, ORG_A, permissions as typeof PMS, "mcp"), request);
    return { call, started, reads, asked, log };
  }

  // VAY-2727: a setup change that adds something new has nothing else to read; it was let through
  // on a live hotel. Every setup change an AI app is offered, so a new one can't slip through.
  it.each(
    CHANGE_ACTIONS.filter((each) => each.setupOnly && each.surfaces.includes("mcp")).map(
      (each) => each.key,
    ),
  )("refuses %s on a live hotel before it runs", async (key) => {
    const each = action(key);
    const fixture = CHANGE_FIXTURES.find((candidate) => candidate.action === key);
    if (!fixture) throw new Error(`${key} has no change fixture`);
    const input = fixture.input(P1);
    for (const field of each.preconditions) delete input[field];
    const { call, started, reads } = mcpSetUp({
      ok: false,
      reason: "refused",
      refusal: HOTEL_IS_LIVE,
    });
    const permissions = [each.permission, ...(each.alsoNeeds ?? []), "booking.settings.manage"];
    await expect(
      call({ action: key, arguments: input, client: "claude.ai" }, permissions),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: HOTEL_IS_LIVE.code },
    });
    expect(reads).toEqual([key]);
    expect(started).toEqual([]);
  });

  it("runs it at once as a change without a Yes, logged as one", async () => {
    const { call, started, log } = mcpSetUp();
    await expect(call(note)).resolves.toMatchObject({ ok: true, status: "done", created: true });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      surface: "mcp",
      action: { name: "booking_note_add", group: "do" },
    });
    // The registry's own action keeps asking first in the app.
    expect(action("booking_note_add@1").group).toBe("ask");
    expect(log.rows.at(-1)).toMatchObject({ group: "do", outcome: "ok", operationId: OP });
  });

  it("after guest-written text, makes no change that reaches a guest, and still makes one that stays in vayada", async () => {
    const { call, started, reads, asked, log } = mcpSetUp(
      { ok: true, values: {} },
      async () => true,
    );
    await expect(call(message)).resolves.toEqual({
      ok: false,
      error: { code: "after_guest_text", message: AFTER_GUEST_TEXT_MESSAGE },
    });
    expect([started.length, reads.length]).toEqual([0, 0]);
    // Logged as the change it would have been: one without a Yes.
    expect(log.rows.at(-1)).toMatchObject({
      group: "do",
      outcome: "refused",
      errorCode: "after_guest_text",
    });
    // It asked about this AI app's own connection, over the last 24 hours.
    expect(asked[0]).toMatchObject({
      organizationId: ORG_A,
      userId: OWNER,
      surface: "mcp",
      conversationId: null,
      since: new Date(NOW.getTime() - MCP_GUEST_TEXT_GUARD_MS),
    });
    expect(MCP_GUEST_TEXT_GUARD_MS).toBe(24 * 60 * 60 * 1000);

    // A note stays inside vayada: it runs, and the guard isn't even asked.
    const before = asked.length;
    await expect(call(note)).resolves.toMatchObject({ ok: true, status: "done" });
    expect(started).toHaveLength(1);
    expect(asked).toHaveLength(before);
  });

  it("answers a retry of a change that already ran with how it went, also after guest text", async () => {
    const ran = { id: OP, status: "done", expiresAt: null } as AiOperation;
    const { call, started, asked } = mcpSetUp({ ok: true, values: {} }, async () => true, { ran });
    await expect(call(message)).resolves.toMatchObject({
      ok: true,
      pendingActionId: OP,
      status: "done",
      created: false,
    });
    expect([started.length, asked.length]).toEqual([0, 0]);
  });

  it("refuses in the cap's words when the store finds the account's places taken, and logs it", async () => {
    const { call, log } = mcpSetUp(undefined, undefined, {
      startNow: async () => {
        throw new AiChangeCapError("AI apps made 10 changes that reach guests on this account.");
      },
    });
    await expect(call(note)).resolves.toEqual({
      ok: false,
      error: {
        code: "limited",
        message: "AI apps made 10 changes that reach guests on this account.",
      },
    });
    expect(log.rows.at(-1)).toMatchObject({ outcome: "refused", errorCode: "limited" });
    // Any other store failure is still a failure.
    const broken = mcpSetUp(undefined, undefined, {
      startNow: async () => {
        throw new Error("AI operation store query failed (57P01)");
      },
    });
    await expect(broken.call(note)).rejects.toThrow(/57P01/);
    expect(broken.log.rows.at(-1)).toMatchObject({ outcome: "failed", errorCode: "store_failed" });
  });

  it("runs a change read from a preview at once, with time left on the preview", async () => {
    const preview = "a0a0a0a0-0000-4000-8000-000000000009";
    const reject = {
      action: "booking_request_reject@1",
      arguments: { propertyId: P1, guestBookingId: BOOKING, reason: "Room closed for repairs" },
      client: "claude.ai",
    };
    const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
    const fresh = mcpSetUp({ ok: true, values: { previewId: preview }, answerBy: at(600_000) });
    await expect(fresh.call(reject)).resolves.toMatchObject({ ok: true, status: "done" });
    expect(fresh.started[0]).toMatchObject({ versions: { previewId: preview } });
    // Too little time left on the preview: nothing runs.
    const late = mcpSetUp({ ok: true, values: { previewId: preview }, answerBy: at(60_000) });
    await expect(late.call(reject)).resolves.toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    expect(late.started).toEqual([]);
  });

  it("makes no money or guest-facing change when it can't tell whether guest text was read", async () => {
    for (const guestText of [
      async () => Promise.reject(new Error("pool exhausted")),
      null,
    ] as const) {
      const { call, started } = mcpSetUp({ ok: true, values: {} }, guestText);
      await expect(call(message)).resolves.toMatchObject({
        ok: false,
        error: { code: "after_guest_text" },
      });
      expect(started).toEqual([]);
    }
  });

  it("names the money first and changes nothing, then runs with exactly that amount", async () => {
    const first = mcpSetUp(balance("120.00"));
    await expect(first.call(markPaid())).resolves.toEqual({
      ok: false,
      error: {
        code: "confirm_amount",
        message:
          'This change\'s amount is 120.00 EUR. Nothing was changed yet: tell the person, and to go ahead call it again with the same arguments and confirmAmount "120.00 EUR".',
      },
    });
    expect(first.started).toEqual([]);
    expect(first.log.rows.at(-1)).toMatchObject({
      outcome: "refused",
      errorCode: "confirm_amount",
    });

    // The same amount however it is written; the stored change keeps vayada's own amount.
    for (const named of ["120.00 EUR", "120 eur", " 120.0 EUR "]) {
      const again = mcpSetUp(balance("120.00"));
      await expect(again.call(markPaid(named)), named).resolves.toMatchObject({
        ok: true,
        status: "done",
      });
      expect(again.started[0]).toMatchObject({
        arguments: { guestBookingId: BOOKING, settlementMethod: "cash" },
        versions: { expectedBalanceAmount: "120.00", expectedCurrency: "EUR" },
      });
      expect(again.started[0]!.arguments).not.toHaveProperty("confirmAmount");
    }
  });

  it("refuses another amount, and says the amount vayada reads now", async () => {
    for (const named of ["119.99 EUR", "120.00 USD", "120,00 EUR", "all of it"]) {
      const { call, started } = mcpSetUp(balance("120.00"));
      const result = await call(markPaid(named));
      expect(result, named).toMatchObject({ ok: false, error: { code: "confirm_amount" } });
      expect(JSON.stringify(result)).toContain('confirmAmount \\"120.00 EUR\\"');
      expect(started).toEqual([]);
    }
  });

  it("makes money changes over the ceiling, or in a currency without one, in vayada", async () => {
    for (const [amount, currency] of [
      ["500.01", "EUR"],
      ["9000000.01", "IDR"],
      ["100.00", "BRL"],
    ] as const) {
      const { call, started } = mcpSetUp(balance(amount, currency));
      const result = await call(markPaid(`${amount} ${currency}`));
      expect(result, currency).toMatchObject({ ok: false, error: { code: "outside_limits" } });
      expect(JSON.stringify(result)).toContain("Make it in vayada");
      expect(started).toEqual([]);
    }
    for (const [amount, currency] of [
      ["500.00", "EUR"],
      ["9000000.00", "IDR"],
    ] as const) {
      const { call, started } = mcpSetUp(balance(amount, currency));
      await expect(call(markPaid(`${amount} ${currency}`))).resolves.toMatchObject({ ok: true });
      expect(started).toHaveLength(1);
    }
  });

  // VAY-2728: a never-published hotel's first price is named back like money, under the
  // first-price ceiling (1,000 EUR a night); no guest text guard and no finance figures needed.
  describe("a first price (the price mark)", () => {
    const ROOM = "eeeeeeee-0000-4000-8000-00000000000d";
    const RATES = ["pms.rooms_rates.manage", "booking.settings.manage"] as const;
    const setPrice = (pricePerNight: string, confirmAmount?: string) => ({
      action: "prices_set_initial@1",
      arguments: { propertyId: P1, roomTypeId: ROOM, pricePerNight, freeCancellationDays: 7 },
      client: "claude.ai",
      ...(confirmAmount !== undefined ? { confirmAmount } : {}),
    });
    const read = (amountDecimal: string, currency = "EUR"): CurrentState => ({
      ok: true,
      values: { expectedRevision: 0 },
      money: { amountDecimal, currency },
    });

    it("names the price first, then runs with exactly that price", async () => {
      const first = mcpSetUp(read("120"));
      await expect(first.call(setPrice("120"), RATES)).resolves.toMatchObject({
        ok: false,
        error: { code: "confirm_amount" },
      });
      expect(first.started).toEqual([]);
      for (const named of ["119 EUR", "120 USD"]) {
        const { call, started } = mcpSetUp(read("120"));
        await expect(call(setPrice("120", named), RATES), named).resolves.toMatchObject({
          ok: false,
          error: { code: "confirm_amount" },
        });
        expect(started).toEqual([]);
      }
      const again = mcpSetUp(read("120"));
      await expect(again.call(setPrice("120", "120.00 EUR"), RATES)).resolves.toMatchObject({
        ok: true,
        status: "done",
      });
      expect(again.started[0]!.arguments).not.toHaveProperty("confirmAmount");
    });

    it("always names a price, even 0", async () => {
      const { call, started } = mcpSetUp(read("0"));
      await expect(call(setPrice("0"), RATES)).resolves.toMatchObject({
        ok: false,
        error: { code: "confirm_amount" },
      });
      expect(started).toEqual([]);
    });

    it("sets up to 1,000 EUR a night (scaled), not MCP's money ceiling, and no other currency", async () => {
      for (const [amount, currency] of [
        ["1000", "EUR"],
        ["999.99", "EUR"],
        ["18000000", "IDR"],
      ] as const) {
        const { call, started } = mcpSetUp(read(amount, currency));
        await expect(
          call(setPrice(amount, `${amount} ${currency}`), RATES),
          `${amount} ${currency}`,
        ).resolves.toMatchObject({ ok: true });
        expect(started).toHaveLength(1);
      }
      for (const [amount, currency] of [
        ["1000.01", "EUR"],
        ["18000001", "IDR"],
        ["100", "ZAR"],
      ] as const) {
        const { call, started } = mcpSetUp(read(amount, currency));
        const result = await call(setPrice(amount, `${amount} ${currency}`), RATES);
        expect(result, `${amount} ${currency}`).toMatchObject({
          ok: false,
          error: { code: "outside_limits" },
        });
        expect(started).toEqual([]);
      }
    });

    it("needs no finance figures and isn't held back by guest text read", async () => {
      const { call, started } = mcpSetUp(read("120"), async () => true);
      await expect(call(setPrice("120", "120 EUR"), RATES)).resolves.toMatchObject({
        ok: true,
      });
      expect(started).toHaveLength(1);
    });
  });

  it("asks for no amount when the change moves none (a cancel paid at the hotel)", async () => {
    const { call, started } = mcpSetUp(balance("0.00"));
    await expect(call(markPaid())).resolves.toMatchObject({ ok: true, status: "done" });
    expect(started).toHaveLength(1);
  });

  it("names no amount, and changes nothing, where the AI app may not see finance figures", async () => {
    for (const [request, permissions] of [
      // The owner left finance figures off for AI apps.
      [{ ...markPaid("120.00 EUR"), guestData: [] }, PMS],
      [{ ...markPaid(), guestData: ["guest_names"] }, PMS],
      // Finance figures are on, but this person may not see finances here.
      [markPaid("120.00 EUR"), PMS.filter((key) => key !== "pms.finance.read")],
    ] as const) {
      const { call, started, reads, log } = mcpSetUp(balance("120.00"));
      const result = await call(request, permissions);
      expect(result).toEqual({
        ok: false,
        error: { code: "not_allowed", message: FINANCE_OFF_MESSAGE },
      });
      expect(JSON.stringify(result)).not.toContain("120");
      expect([started.length, reads.length]).toEqual([0, 0]);
      expect(log.rows.at(-1)).toMatchObject({ outcome: "denied", errorCode: "not_allowed" });
    }
    // A change that doesn't move money needs no finance figures.
    const { call, started } = mcpSetUp();
    await expect(call(note)).resolves.toMatchObject({ ok: true, status: "done" });
    expect(started).toHaveLength(1);
  });

  it("makes no money change whose amount the read can't show", async () => {
    const { call, started } = mcpSetUp({
      ok: true,
      values: { expectedBalanceAmount: "120.00", expectedCurrency: "EUR" },
    });
    await expect(call(markPaid("120.00 EUR"))).resolves.toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    expect(started).toEqual([]);
  });
});
