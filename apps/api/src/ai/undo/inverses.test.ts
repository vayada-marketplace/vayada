// Undo's inverses (VAY-2559): for each AI change, the change Undo runs, with the versions the
// change left behind, so a person's edit since makes the route refuse it instead of being
// overwritten. And when there is none: an unknown answer, a change older than 7 days, nights
// that have passed, an undo itself.
import { describe, expect, it } from "vitest";

import type { AiOperation } from "../executor/operationStore.js";
import { UNDO_SPECS, UNDO_WINDOW_MS, undoSpecOf } from "./inverses.js";
import { undoPlan } from "./undoPlan.js";

const P = "aaaaaaaa-0000-4000-8000-000000000001";
const BOOKING = "aaaaaaaa-0000-4000-8000-000000000002";
const NOTE = "aaaaaaaa-0000-4000-8000-000000000003";
const ROOM_TYPE = "aaaaaaaa-0000-4000-8000-000000000004";
const ROOM = "aaaaaaaa-0000-4000-8000-000000000005";
const BLOCK = "aaaaaaaa-0000-4000-8000-000000000006";
const THREAD = "aaaaaaaa-0000-4000-8000-000000000007";
const LINE = "aaaaaaaa-0000-4000-8000-000000000008";
const OLD_ROOM = "aaaaaaaa-0000-4000-8000-000000000009";
const NOW = new Date("2026-12-10T12:00:00.000Z");

/** A done change as the store keeps it. */
function change(
  action: string,
  args: Record<string, unknown>,
  result: unknown,
  undoState: Record<string, unknown> | null = null,
  extra: Partial<AiOperation> = {},
): AiOperation {
  const [name, version] = action.split("@");
  return {
    id: "bbbbbbbb-0000-4000-8000-000000000001",
    organizationId: "bbbbbbbb-0000-4000-8000-000000000002",
    propertyId: P,
    userId: "bbbbbbbb-0000-4000-8000-000000000003",
    surface: "in_app",
    connectionId: null,
    conversationId: "bbbbbbbb-0000-4000-8000-000000000004",
    requestScope: null,
    client: "in_app_assistant",
    action: name!,
    actionVersion: Number(version),
    group: "ask",
    businessKey: "a".repeat(64),
    arguments: { propertyId: P, ...args },
    status: "done",
    closeReason: null,
    expiresAt: null,
    previewSha256: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    attempts: 1,
    stepCursor: 1,
    steps: [],
    result,
    errorCode: null,
    createdAt: "2026-12-10T11:00:00.000Z",
    startedAt: "2026-12-10T11:00:01.000Z",
    finishedAt: "2026-12-10T11:00:02.000Z",
    undoesOperationId: null,
    undoState,
    ...extra,
  };
}

const plan = (op: AiOperation, now = NOW) => {
  const planned = undoPlan(op, now);
  return planned.ok
    ? { action: planned.action.key, arguments: planned.arguments, until: planned.until }
    : planned;
};

const block = (overrides: Record<string, unknown> = {}) => ({
  blockId: BLOCK,
  version: "room-block-v1",
  roomTypeId: ROOM_TYPE,
  roomId: ROOM,
  startsOn: "2026-12-12",
  endsOn: "2026-12-14",
  status: "active",
  ...overrides,
});

describe("Undo's inverses (VAY-2559)", () => {
  it("deletes an added note only as it was added: never edited", () => {
    const added = change(
      "booking_note_add@1",
      { guestBookingId: BOOKING, body: "Late arrival" },
      { propertyId: P, guestBookingId: BOOKING, note: { noteId: NOTE, createdAt: "x" } },
    );
    expect(plan(added)).toEqual({
      action: "booking_note_delete@1",
      arguments: { propertyId: P, guestBookingId: BOOKING, noteId: NOTE, expectedEditedAt: null },
      // 7 days after the change.
      until: new Date(Date.parse(added.finishedAt!) + UNDO_WINDOW_MS).toISOString(),
    });
  });

  it("moves a booking's room back at the version the move left, into the room it was in", () => {
    const line = (overrides: Record<string, unknown> = {}) => ({
      assignmentId: LINE.toUpperCase(),
      roomTypeId: ROOM_TYPE,
      roomId: ROOM,
      roomNumber: "12",
      assignmentStatus: "assigned",
      version: "2026-12-10T11:00:02.000Z",
      ...overrides,
    });
    const moved = (lines: unknown[], undoState: Record<string, unknown> | null) =>
      change(
        "booking_room_move@1",
        {
          guestBookingId: BOOKING,
          assignmentId: LINE,
          roomId: ROOM,
          expectedVersion: "2026-12-01T08:00:00.000Z",
        },
        { propertyId: P, reservation: { guestBookingId: BOOKING, assignments: lines } },
        undoState,
      );
    const other = line({ assignmentId: NOTE, roomId: BLOCK, version: "other-line" });
    expect(plan(moved([other, line()], { roomId: OLD_ROOM }))).toMatchObject({
      action: "booking_room_move@1",
      arguments: {
        propertyId: P,
        guestBookingId: BOOKING,
        assignmentId: LINE.toUpperCase(),
        roomId: OLD_ROOM,
        // The version the move left: a person's move or check-in since makes the route refuse.
        expectedVersion: "2026-12-10T11:00:02.000Z",
      },
    });
    // No room before (the move gave the line its first room), no version, no line, or already
    // there: nothing to move back.
    expect(plan(moved([line()], null))).toEqual({ ok: false, reason: "not_undoable" });
    expect(plan(moved([line({ version: undefined })], { roomId: OLD_ROOM }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    expect(plan(moved([other], { roomId: OLD_ROOM }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    expect(plan(moved([line()], { roomId: ROOM.toUpperCase() }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
  });

  it("takes a check-in back at the version the check-in left", () => {
    const line = (overrides: Record<string, unknown> = {}) => ({
      assignmentId: LINE.toUpperCase(),
      roomTypeId: ROOM_TYPE,
      roomId: ROOM,
      roomNumber: "12",
      assignmentStatus: "checked_in",
      version: "2026-12-10T11:00:02.000Z",
      ...overrides,
    });
    const checkedIn = (lines: unknown[]) =>
      change(
        "booking_check_in@1",
        {
          guestBookingId: BOOKING,
          assignmentId: LINE,
          expectedVersion: "2026-12-01T08:00:00.000Z",
        },
        { propertyId: P, reservation: { guestBookingId: BOOKING, assignments: lines } },
      );
    const other = line({ assignmentId: NOTE, assignmentStatus: "canceled", version: "other-line" });
    expect(plan(checkedIn([other, line()]))).toMatchObject({
      action: "booking_check_in_reverse@1",
      arguments: {
        propertyId: P,
        guestBookingId: BOOKING,
        assignmentId: LINE.toUpperCase(),
        // The version the check-in left: a person's change since makes the route refuse.
        expectedVersion: "2026-12-10T11:00:02.000Z",
      },
    });
    // No version, no line, or a line the check-in didn't leave checked in: nothing to take back.
    for (const lines of [
      [line({ version: undefined })],
      [other],
      [line({ assignmentStatus: "assigned" })],
    ]) {
      expect(plan(checkedIn(lines))).toEqual({ ok: false, reason: "not_undoable" });
    }
    expect(
      plan(change("booking_check_in@1", { guestBookingId: BOOKING, assignmentId: LINE }, null)),
    ).toEqual({
      ok: false,
      reason: "not_undoable",
    });
  });

  it("releases a made block at the version it was made, while its nights are to come", () => {
    const made = (items: unknown[]) =>
      change(
        "room_block_create@1",
        { roomTypeId: ROOM_TYPE, roomIds: [ROOM], startsOn: "2026-12-12", endsOn: "2026-12-14" },
        { propertyId: P, items },
      );
    expect(plan(made([block()]))).toMatchObject({
      action: "room_block_release@1",
      arguments: { propertyId: P, blockId: BLOCK, expectedVersion: "room-block-v1" },
    });
    // Its last night already passed: nothing left to give back.
    expect(plan(made([block({ startsOn: "2026-12-01", endsOn: "2026-12-09" })]))).toEqual({
      ok: false,
      reason: "too_late",
    });
    // Tonight is still to come.
    expect(plan(made([block({ startsOn: "2026-12-08", endsOn: "2026-12-10" })]))).toMatchObject({
      action: "room_block_release@1",
    });
    // Several rooms (one block each): released together, each at its version, all or none.
    const other = block({ blockId: NOTE, roomId: BOOKING, version: "room-block-v3" });
    expect(plan(made([block(), other]))).toMatchObject({
      action: "room_block_release_many@1",
      arguments: {
        propertyId: P,
        blockIds: [BLOCK, NOTE],
        expectedVersions: ["room-block-v1", "room-block-v3"],
      },
    });
    // One of them no longer active in the change's own answer: no undo.
    expect(plan(made([block(), { ...other, status: "released" }]))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    expect(plan(made([]))).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("blocks a released room again for the nights to come, with its reason", () => {
    const released = (undoState: Record<string, unknown> | null, overrides = {}) =>
      change(
        "room_block_release@1",
        { blockId: BLOCK, expectedVersion: "room-block-v1" },
        {
          propertyId: P,
          items: [block({ status: "released", version: "room-block-v2", ...overrides })],
        },
        undoState,
      );
    expect(plan(released({ reason: " Painting " }))).toMatchObject({
      action: "room_block_create@1",
      arguments: {
        propertyId: P,
        roomTypeId: ROOM_TYPE,
        roomIds: [ROOM],
        startsOn: "2026-12-12",
        endsOn: "2026-12-14",
        reason: "Painting",
      },
    });
    // A block running since last week: from today on.
    expect(plan(released(null, { startsOn: "2026-12-05" }))).toMatchObject({
      arguments: { startsOn: "2026-12-10", endsOn: "2026-12-14" },
    });
    expect(plan(released(null, { startsOn: "2026-12-05" }))).not.toMatchObject({
      arguments: { reason: expect.anything() },
    });
    expect(plan(released(null, { endsOn: "2026-12-09", startsOn: "2026-12-01" }))).toEqual({
      ok: false,
      reason: "too_late",
    });
    // A block for a count of rooms, not a room: nothing to make again.
    expect(plan(released(null, { roomId: null }))).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("sets a room's status back at the rooms revision the change left", () => {
    const set = (undoState: Record<string, unknown> | null, outcome = "updated") =>
      change(
        "room_status_set@1",
        {
          roomTypeId: ROOM_TYPE,
          roomUnitId: ROOM,
          expectedRevision: 3,
          changes: { status: "maintenance" },
        },
        { propertyId: P, roomTypeId: ROOM_TYPE, roomUnitId: ROOM, roomUnitsRevision: 4, outcome },
        undoState,
      );
    expect(plan(set({ status: "out_of_order" }))).toMatchObject({
      action: "room_status_set@1",
      arguments: {
        propertyId: P,
        roomTypeId: ROOM_TYPE,
        roomUnitId: ROOM,
        expectedRevision: 4,
        changes: { status: "out_of_order" },
      },
    });
    // Nothing known about before, or a state the change can't set: no undo.
    expect(plan(set(null))).toEqual({ ok: false, reason: "not_undoable" });
    expect(plan(set({ status: "retired" }))).toEqual({ ok: false, reason: "not_undoable" });
    expect(plan(set({ status: "available" }, "retired"))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
  });

  it("sets a conversation's state back at the version the change left", () => {
    const answer = {
      propertyId: P,
      threadId: THREAD,
      attentionState: "done",
      followUpAt: null,
      threadVersion: 8,
    };
    const moved = (action: string, undoState: Record<string, unknown> | null) =>
      change(action, { threadId: THREAD, expectedThreadVersion: 7 }, answer, undoState);
    const expected = { propertyId: P, threadId: THREAD, expectedThreadVersion: 8 };
    expect(
      plan(moved("thread_mark_done@1", { attentionState: "needs_attention", followUpAt: null })),
    ).toMatchObject({ action: "thread_reopen@1", arguments: expected });
    expect(
      plan(moved("thread_reopen@1", { attentionState: "done", followUpAt: null })),
    ).toMatchObject({ action: "thread_mark_done@1", arguments: expected });
    // Set aside until a time still to come: set aside again until then.
    expect(
      plan(
        moved("thread_mark_done@1", {
          attentionState: "follow_up",
          followUpAt: "2026-12-11T08:00:00.000Z",
        }),
      ),
    ).toMatchObject({
      action: "thread_follow_up@1",
      arguments: { ...expected, followUpAt: "2026-12-11T08:00:00.000Z" },
    });
    // Its time has come (or is about to): it needs an answer again.
    for (const followUpAt of ["2026-12-10T09:00:00.000Z", "2026-12-10T12:00:30.000Z"]) {
      expect(
        plan(moved("thread_follow_up@1", { attentionState: "follow_up", followUpAt })),
      ).toMatchObject({ action: "thread_reopen@1", arguments: expected });
    }
    expect(plan(moved("thread_reopen@1", null))).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("picks what Undo sets back from the read of the change's versions", () => {
    const room = undoSpecOf("room_status_set@1")!.before!;
    const rooms = {
      items: [
        { roomId: NOTE, roomTypeId: ROOM_TYPE, status: "available" },
        { roomId: ROOM.toUpperCase(), roomTypeId: ROOM_TYPE, status: "maintenance" },
      ],
    };
    expect(room(rooms, { roomUnitId: ROOM, roomTypeId: ROOM_TYPE })).toEqual({
      status: "maintenance",
    });
    expect(room(rooms, { roomUnitId: BLOCK, roomTypeId: ROOM_TYPE })).toBeNull();
    expect(room({ items: "x" }, { roomUnitId: ROOM, roomTypeId: ROOM_TYPE })).toBeNull();

    const thread = undoSpecOf("thread_mark_done@1")!.before!;
    const read = {
      thread: { id: THREAD, version: 3, attentionState: "follow_up", followUpAt: "t", guest: {} },
    };
    expect(thread(read, { threadId: THREAD })).toEqual({
      attentionState: "follow_up",
      followUpAt: "t",
    });
    expect(thread(read, { threadId: ROOM })).toBeNull();

    const blocks = undoSpecOf("room_block_release@1")!.before!;
    expect(blocks({ items: [{ blockId: BLOCK, reason: "Painting" }] }, { blockId: BLOCK })).toEqual(
      { reason: "Painting" },
    );
    expect(blocks({ items: [{ blockId: BLOCK }] }, { blockId: BLOCK })).toEqual({ reason: null });

    const move = undoSpecOf("booking_room_move@1")!.before!;
    const booking = {
      item: {
        assignments: [
          { assignmentId: NOTE, roomId: BLOCK },
          { assignmentId: LINE.toUpperCase(), roomId: OLD_ROOM },
        ],
      },
    };
    expect(move(booking, { assignmentId: LINE })).toEqual({ roomId: OLD_ROOM });
    expect(move(booking, { assignmentId: ROOM })).toBeNull();
    expect(
      move(
        { item: { assignments: [{ assignmentId: LINE, roomId: null }] } },
        { assignmentId: LINE },
      ),
    ).toBeNull();
  });

  it("has an inverse for the first 7 changes, the room move and the check-in, none for others", () => {
    expect(Object.keys(UNDO_SPECS).sort()).toEqual([
      "booking_check_in@1",
      "booking_note_add@1",
      "booking_room_move@1",
      "room_block_create@1",
      "room_block_release@1",
      "room_status_set@1",
      "thread_follow_up@1",
      "thread_mark_done@1",
      "thread_reopen@1",
    ]);
    expect(undoSpecOf("toString")).toBeUndefined();
    expect(undoSpecOf("booking_note_delete@1")).toBeUndefined();
    // Undo's own changes, and a check-out (it records the add-ons for good).
    expect(undoSpecOf("booking_check_in_reverse@1")).toBeUndefined();
    expect(undoSpecOf("booking_check_out@1")).toBeUndefined();
  });

  it("undoes only a done change, for 7 days, on its own property, and not an undo yet", () => {
    const added = change(
      "booking_note_add@1",
      { guestBookingId: BOOKING, body: "x" },
      { note: { noteId: NOTE } },
    );
    expect(plan(added)).toMatchObject({ action: "booking_note_delete@1" });
    for (const status of ["pending", "running", "failed", "closed"] as const) {
      expect(plan({ ...added, status })).toEqual({ ok: false, reason: "not_undoable" });
    }
    const late = new Date(Date.parse(added.finishedAt!) + UNDO_WINDOW_MS);
    expect(plan(added, late)).toEqual({ ok: false, reason: "too_late" });
    expect(plan(added, new Date(late.getTime() - 1))).toMatchObject({
      action: "booking_note_delete@1",
    });
    expect(plan({ ...added, undoesOperationId: added.id })).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    // Arguments naming another property than the change's row never run.
    expect(plan({ ...added, arguments: { ...added.arguments, propertyId: BOOKING } })).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    // An answer of another shape (a result too large to keep is stored as null).
    expect(plan({ ...added, result: null })).toEqual({ ok: false, reason: "not_undoable" });
    // A note id that is no UUID fails the inverse's own input check.
    expect(plan({ ...added, result: { note: { noteId: "note-1" } } })).toEqual({
      ok: false,
      reason: "not_undoable",
    });
  });
});
