// Undo's inverses (VAY-2559): for each AI change, the change Undo runs, with the versions the
// change left behind, so a person's edit since makes the route refuse it instead of being
// overwritten. And when there is none: an unknown answer, a change older than 7 days, nights
// that have passed, an undo without its change. Redo: an undo's own inverse, once.
import { describe, expect, it } from "vitest";

import { CHANGE_ACTIONS } from "../actions/registry.js";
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

  it("counts nights on the hotel's own calendar, not on UTC's (VAY-2559 review)", () => {
    const at = (iso: string, timeZone: string | null) => {
      const planned = undoPlan(released, new Date(iso), undefined, null, timeZone);
      return planned.ok ? { action: planned.action.key, arguments: planned.arguments } : planned;
    };
    const released = change(
      "room_block_release@1",
      { blockId: BLOCK, expectedVersion: "room-block-v1" },
      {
        propertyId: P,
        items: [
          block({
            status: "released",
            version: "room-block-v2",
            startsOn: "2026-12-01",
            endsOn: "2026-12-14",
          }),
        ],
      },
    );
    // 02:00 UTC on 11 Dec is still 10 Dec, 21:00, in New York: tonight is blocked again too, where
    // UTC would already start on the 11th.
    expect(at("2026-12-11T02:00:00Z", "America/New_York")).toMatchObject({
      arguments: { startsOn: "2026-12-10" },
    });
    expect(at("2026-12-11T02:00:00Z", null)).toMatchObject({
      arguments: { startsOn: "2026-12-11" },
    });
    // 20:00 UTC on 10 Dec is 05:00 on 11 Dec in Tokyo: last night is not blocked again.
    expect(at("2026-12-10T20:00:00Z", "Asia/Tokyo")).toMatchObject({
      arguments: { startsOn: "2026-12-11" },
    });
    // An unknown time zone counts in UTC.
    expect(at("2026-12-11T02:00:00Z", "Mars/Olympus")).toMatchObject({
      arguments: { startsOn: "2026-12-11" },
    });

    // A block for tonight only can still be released in the evening in New York.
    const tonight = change(
      "room_block_create@1",
      { roomTypeId: ROOM_TYPE, roomIds: [ROOM], startsOn: "2026-12-10", endsOn: "2026-12-10" },
      { propertyId: P, items: [block({ startsOn: "2026-12-10", endsOn: "2026-12-10" })] },
    );
    const evening = new Date("2026-12-11T02:00:00Z");
    expect(undoPlan(tonight, evening, undefined, null, "America/New_York")).toMatchObject({
      ok: true,
    });
    expect(undoPlan(tonight, evening, undefined, null, null)).toEqual({
      ok: false,
      reason: "too_late",
    });
  });

  it("puts back a bulk price change's prices from the revision it published, until its nights pass (VAY-2641)", () => {
    const prices = (args: Record<string, unknown>, result: unknown) =>
      change(
        "prices_change@1",
        {
          from: "2026-12-12",
          through: "2026-12-14",
          change: { kind: "percent", basisPoints: 1000 },
          rounding: "whole",
          expectedRevision: 7,
          planSha256: "a".repeat(64),
          priceCount: 6,
          minStayCount: 0,
          chargesStatement: false,
          ...args,
        },
        result,
      );
    const published = { revision: 8, replayed: false, prices: 6, minStay: 0 };
    expect(plan(prices({}, published))).toMatchObject({
      action: "prices_change_undo@1",
      arguments: { propertyId: P, baseRevision: 7, changeRevision: 8, chargesStatement: false },
    });
    // Its last night has passed (today is 10 Dec): too late.
    expect(plan(prices({ from: "2026-12-01", through: "2026-12-09" }, published))).toEqual({
      ok: false,
      reason: "too_late",
    });
    // No revision it published, or one not after the one it started from: no Undo.
    expect(plan(prices({}, null))).toEqual({ ok: false, reason: "not_undoable" });
    // Prices that needed the person's charges statement: the undo needs it too (decision 273).
    expect(plan(prices({ chargesStatement: true }, published))).toMatchObject({
      action: "prices_change_undo@1",
      arguments: { propertyId: P, baseRevision: 7, changeRevision: 8, chargesStatement: true },
    });
    expect(plan(prices({}, { ...published, revision: 7 }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    // Prices have no Redo: the undo has no inverse.
    expect(undoSpecOf("prices_change_undo@1")).toBeUndefined();
  });

  it("sets a new hotel's summary and amenities back at the profile revision the change left (VAY-2725)", () => {
    const media = { coverMediaObjectId: null, galleryMediaObjectIds: [] };
    const summary = "A quiet villa above the rice fields, ten minutes from the beach.";
    const set = (undoState: Record<string, unknown> | null) =>
      change(
        "property_presentation_set@1",
        {
          expectedProfileRevision: 4,
          locale: "en",
          media,
          shortDescription: `${summary} Now with a pool.`,
          amenities: { reviewed: true, keys: ["wifi", "swimming_pool"] },
        },
        {
          propertyId: P,
          profileRevision: 5,
          profile: {
            locale: "en",
            shortDescription: `${summary} Now with a pool.`,
            amenities: { keys: ["wifi", "swimming_pool"] },
            media,
          },
          outcome: "updated",
        },
        undoState,
      );
    expect(
      plan(set({ shortDescription: summary, amenities: { reviewed: true, keys: ["wifi"] } })),
    ).toMatchObject({
      action: "property_presentation_set@1",
      arguments: {
        propertyId: P,
        expectedProfileRevision: 5,
        locale: "en",
        media,
        shortDescription: summary,
        amenities: { reviewed: true, keys: ["wifi"] },
      },
    });
    // A hotel that had no summary yet: setup needs one, so nothing to go back to.
    expect(plan(set({ shortDescription: null, amenities: { reviewed: false, keys: [] } }))).toEqual(
      { ok: false, reason: "not_undoable" },
    );
    expect(plan(set(null))).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("puts a new hotel's cover and gallery back as they were before its photo import (VAY-2726)", () => {
    const old = "eeeeeeee-0000-4000-8000-0000000000a1";
    const added = "eeeeeeee-0000-4000-8000-0000000000a2";
    const previous = [{ mediaObjectId: old, role: "gallery", altText: "The pool", sortOrder: 0 }];
    const imported = (result: unknown) =>
      change(
        "property_photos_import@1",
        { expectedProfileRevision: 4, urls: ["https://a0.muscache.com/im/pictures/one.jpeg"] },
        result,
      );
    const answer = {
      propertyId: P,
      profileRevision: 5,
      media: { coverMediaObjectId: null, galleryMediaObjectIds: [old, added] },
      imported: [
        {
          url: "https://a0.muscache.com/im/pictures/one.jpeg",
          mediaObjectId: added,
          role: "gallery",
        },
      ],
      previous,
    };
    expect(plan(imported(answer))).toMatchObject({
      action: "property_media_presentation_restore@1",
      arguments: { propertyId: P, expectedProfileRevision: 5, assignments: previous },
    });
    // An empty gallery before: Undo empties it again.
    expect(plan(imported({ ...answer, previous: [] }))).toMatchObject({
      arguments: { assignments: [] },
    });
    // An answer without what was there before has no Undo.
    expect(plan(imported({ ...answer, previous: undefined }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    // The restore has no Undo of its own.
    expect(undoSpecOf("property_media_presentation_restore@1")).toBeUndefined();
  });

  it("deletes a room type the AI added again, at the revision the create left (VAY-2727)", () => {
    const type = "eeeeeeee-0000-4000-8000-0000000000b1";
    const created = (result: unknown) =>
      change("room_type_create@1", { draftRoomId: "ai-double", expectedRevision: 0 }, result);
    expect(plan(created({ roomType: { roomTypeId: type, roomFactsRevision: 1 } }))).toMatchObject({
      action: "room_type_setup_delete@1",
      arguments: { propertyId: P, roomTypeId: type, expectedRevision: 1 },
    });
    expect(plan(created({}))).toEqual({ ok: false, reason: "not_undoable" });
    // The delete is Undo's only: no Redo.
    expect(undoSpecOf("room_type_setup_delete@1")).toBeUndefined();
  });

  it("sets a room type's facts back at the revision the change left (VAY-2727)", () => {
    const type = "eeeeeeee-0000-4000-8000-0000000000b1";
    const facts = {
      name: "Garden double",
      description: "",
      category: null,
      occupancy: { maxGuests: 2, maxAdults: 2, maxChildren: 0 },
      beds: [{ type: "double", quantity: 1 }],
      bedrooms: 1,
      bathrooms: null,
      bathroomType: "shared",
      size: null,
    };
    const updated = (undoState: Record<string, unknown> | null) =>
      change(
        "room_type_update@1",
        { roomTypeId: type, expectedRevision: 3, facts: { ...facts, name: "Garden double+" } },
        { roomType: { roomTypeId: type, roomFactsRevision: 4 } },
        undoState,
      );
    expect(plan(updated({ facts }))).toMatchObject({
      action: "room_type_update@1",
      arguments: { propertyId: P, roomTypeId: type, expectedRevision: 4, facts },
    });
    // Facts the route wouldn't take (or none read) leave no Undo.
    expect(plan(updated({ facts: { ...facts, beds: [] } }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    expect(plan(updated(null))).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("sets a room type's number of rooms back, never to none (VAY-2727)", () => {
    const type = "eeeeeeee-0000-4000-8000-0000000000b1";
    const counted = (undoState: Record<string, unknown> | null) =>
      change(
        "room_count_set@1",
        { roomTypeId: type, expectedRevision: 2, targetActiveUnitCount: 5 },
        { capacity: { activeUnitCount: 5, roomUnitsRevision: 3 }, outcome: "reconciled" },
        undoState,
      );
    expect(plan(counted({ activeUnitCount: 2 }))).toMatchObject({
      action: "room_count_set@1",
      arguments: { propertyId: P, roomTypeId: type, expectedRevision: 3, targetActiveUnitCount: 2 },
    });
    expect(plan(counted({ activeUnitCount: 0 }))).toEqual({ ok: false, reason: "not_undoable" });
    expect(plan(counted(null))).toEqual({ ok: false, reason: "not_undoable" });
    // A room type with no rooms yet: nothing to go back to.
    expect(
      undoSpecOf("room_count_set@1")!.before!({ activeUnitCount: 0, roomUnitsRevision: 0 }, {}),
    ).toBeNull();
  });

  it("puts a room's photos back as the import found them, from the revision it left (VAY-2727)", () => {
    const type = "eeeeeeee-0000-4000-8000-0000000000b1";
    const old = "eeeeeeee-0000-4000-8000-0000000000c1";
    const imported = (result: unknown) =>
      change("room_photos_import@1", { roomTypeId: type, expectedRoomMediaRevision: 3 }, result);
    expect(
      plan(
        imported({
          roomTypeId: type,
          roomMediaRevision: 4,
          imported: [{ url: "https://a0.muscache.com/x.jpg", mediaObjectId: P }],
          previous: [{ mediaObjectId: old.toUpperCase(), altText: "Garden", sortOrder: 0 }],
        }),
      ),
    ).toMatchObject({
      action: "room_media_restore@1",
      arguments: {
        propertyId: P,
        roomTypeId: type,
        expectedRoomMediaRevision: 4,
        assignments: [{ mediaObjectId: old, altText: "Garden", sortOrder: 0 }],
      },
    });
    // A room that had none goes back to none.
    expect(
      plan(imported({ roomTypeId: type, roomMediaRevision: 2, imported: [], previous: [] })),
    ).toMatchObject({ arguments: { expectedRoomMediaRevision: 2, assignments: [] } });
    expect(plan(imported({}))).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("puts the booking page design back, from the revision the change left (VAY-2729)", () => {
    const spec = undoSpecOf("booking_design_set@1")!;
    const design = (revision: number, primaryColor: string, fontPairing: string) => ({
      revision,
      choices: { primaryColor, fontPairing },
    });
    expect(spec.before!(design(1, "#4F46E5", "high-end-serif"), {})).toEqual({
      primaryColor: "#4F46E5",
      fontPairing: "high-end-serif",
    });
    const set = change(
      "booking_design_set@1",
      { primaryColor: "#2D6A4F", fontPairing: "grand-classic", expectedRevision: 1 },
      { outcome: "updated", design: design(2, "#2D6A4F", "grand-classic") },
      { primaryColor: "#4F46E5", fontPairing: "high-end-serif" },
    );
    expect(plan(set)).toMatchObject({
      action: "booking_design_set@1",
      arguments: {
        propertyId: P,
        expectedRevision: 2,
        primaryColor: "#4F46E5",
        fontPairing: "high-end-serif",
      },
    });
    // Redo: the design before the Undo is what the change set.
    expect(
      spec.beforeUndo!({
        action: "booking_design_set@1",
        arguments: { primaryColor: "#2D6A4F", fontPairing: "grand-classic" },
      } as never),
    ).toEqual({ primaryColor: "#2D6A4F", fontPairing: "grand-classic" });
    // Without the design before, no Undo.
    expect(
      plan(
        change(
          "booking_design_set@1",
          {},
          { outcome: "updated", design: design(2, "#2D6A4F", "grand-classic") },
        ),
      ),
    ).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("puts back the Airbnb listing recorded before, or none, from the revision it left (VAY-2729)", () => {
    const recorded = (result: unknown) =>
      change(
        "listing_source_set@1",
        { listingUrl: "https://www.airbnb.com/rooms/222", expectedRevision: 1 },
        result,
      );
    expect(
      plan(recorded({ revision: 2, replayed: false, listingId: "222", previousListingId: "111" })),
    ).toMatchObject({
      action: "listing_source_restore@1",
      arguments: { propertyId: P, expectedRevision: 2, listingId: "111" },
    });
    expect(
      plan(recorded({ revision: 1, replayed: false, listingId: "222", previousListingId: null })),
    ).toMatchObject({ arguments: { expectedRevision: 1, listingId: null } });
    // A replay doesn't know the listing before.
    expect(
      plan(recorded({ revision: 2, replayed: true, listingId: "222", previousListingId: null })),
    ).toEqual({ ok: false, reason: "not_undoable" });
  });

  it("sets a room type's amenities back, none when never saved (VAY-2727)", () => {
    const type = "eeeeeeee-0000-4000-8000-0000000000b1";
    const spec = undoSpecOf("room_amenities_set@1")!;
    const snapshot = (amenities: string[] | null) => ({
      rooms: [
        {
          roomTypeId: type.toUpperCase(),
          amenities,
          sourceRevisions: { roomAmenitiesRevision: 2 },
        },
      ],
    });
    expect(spec.before!(snapshot(["wifi", "balcony"]), { roomTypeId: type })).toEqual({
      amenities: ["wifi", "balcony"],
    });
    expect(spec.before!(snapshot(null), { roomTypeId: type })).toEqual({ amenities: [] });
    // The hotel's own wording: the change can't write it back, so no Undo.
    expect(spec.before!(snapshot(["wifi", "Scooter rental"]), { roomTypeId: type })).toBeNull();
    expect(spec.before!(snapshot(["wifi"]), { roomTypeId: P })).toBeNull();

    const set = (undoState: Record<string, unknown> | null) =>
      change(
        "room_amenities_set@1",
        { roomTypeId: type, expectedRoomAmenitiesRevision: 2, amenities: ["wifi", "safe"] },
        {
          roomAmenities: {
            roomTypeId: type,
            roomAmenitiesRevision: 3,
            amenities: ["wifi", "safe"],
          },
        },
        undoState,
      );
    expect(plan(set({ amenities: ["balcony"] }))).toMatchObject({
      action: "room_amenities_set@1",
      arguments: {
        propertyId: P,
        roomTypeId: type,
        expectedRoomAmenitiesRevision: 3,
        amenities: ["balcony"],
      },
    });
    expect(plan(set({ amenities: ["Scooter rental"] }))).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    expect(plan(set(null))).toEqual({ ok: false, reason: "not_undoable" });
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
      // Only Undo makes these three: their inverse is a Redo.
      "booking_check_in_reverse@1",
      // VAY-2729: a new hotel's booking page design before.
      "booking_design_set@1",
      "booking_note_add@1",
      "booking_note_delete@1",
      "booking_room_move@1",
      // VAY-2527: Undo discards a saved draft.
      "inbox_reply_draft_save@1",
      // VAY-2729: the Airbnb listing recorded before (or none).
      "listing_source_set@1",
      // VAY-2641: the prices a bulk price change set, where they are still as it left them.
      "prices_change@1",
      // VAY-2726: a new hotel's cover and gallery before its photo import.
      "property_photos_import@1",
      // VAY-2725: a new hotel's summary and amenities before.
      "property_presentation_set@1",
      "review_reply_draft_save@1",
      // VAY-2727: a new hotel's room amenities.
      "room_amenities_set@1",
      "room_block_create@1",
      "room_block_release@1",
      "room_block_release_many@1",
      // VAY-2727: a new hotel's room types (an added one is deleted again) and room counts.
      "room_count_set@1",
      // VAY-2727: a new hotel's room photos (put back as they were).
      "room_photos_import@1",
      "room_status_set@1",
      "room_type_create@1",
      "room_type_update@1",
      "thread_follow_up@1",
      "thread_mark_done@1",
      "thread_reopen@1",
    ]);
    expect(undoSpecOf("toString")).toBeUndefined();
    expect(undoSpecOf("booking_note_delete@2")).toBeUndefined();
    // A check-out records the add-ons for good.
    expect(undoSpecOf("booking_check_out@1")).toBeUndefined();
  });

  it("has an Undo for every change an AI is offered that may run without a Yes (Just do it)", () => {
    // Just do it only for a change Undo can take back (decision of 2026-11-22): a change with no
    // inverse always asks first.
    const doWithoutUndo = CHANGE_ACTIONS.filter(
      (action) =>
        action.surfaces.length > 0 &&
        (action.group === "do" || action.groupAfterUndo === "do") &&
        !undoSpecOf(`${action.name}@${action.version}`),
    ).map((action) => `${action.name}@${action.version}`);
    // VAY-2728 (Flamur, 2026-12-20, Q5): a new hotel's first price has no Undo; while the booking
    // page was never published (setup-only, refused once it is live) setting it again replaces
    // it. MCP runs it at once like every change (decision 279a), with the price named back.
    // VAY-2729 (coordinator, 2026-12-20): opening a new hotel's calendar all year has no Undo
    // either; guests see nothing until the booking page is published.
    expect(doWithoutUndo.sort()).toEqual(["calendar_open@1", "prices_set_initial@1"]);
  });

  it("undoes only a done change, for 7 days, on its own property, and an undo only as a Redo", () => {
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
    // An undo without the change it undid (Redo needs it).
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

describe("Redo: the Undo of an undo (VAY-2559)", () => {
  const UNDO = "bbbbbbbb-0000-4000-8000-0000000000aa";
  const NEW_BLOCK = "aaaaaaaa-0000-4000-8000-00000000000a";
  const ROOM_2 = "aaaaaaaa-0000-4000-8000-00000000000b";
  /** The undo of `undid`, done a minute after it, as the store keeps it. */
  const undoOf = (
    undid: AiOperation,
    action: string,
    args: Record<string, unknown>,
    result: unknown,
  ): AiOperation =>
    change(action, args, result, null, {
      id: UNDO,
      group: "do",
      client: "vayada_app",
      undoesOperationId: undid.id,
      createdAt: "2026-12-10T11:01:00.000Z",
      startedAt: "2026-12-10T11:01:00.000Z",
      finishedAt: "2026-12-10T11:01:01.000Z",
    });
  const redo = (undo: AiOperation, undid: AiOperation, now = NOW) => {
    const planned = undoPlan(undo, now, undefined, undid);
    return planned.ok
      ? { action: planned.action.key, arguments: planned.arguments, until: planned.until }
      : planned;
  };

  it("adds an undone note again, as the AI added it", () => {
    const added = change(
      "booking_note_add@1",
      { guestBookingId: BOOKING, body: "Late arrival" },
      { propertyId: P, guestBookingId: BOOKING, note: { noteId: NOTE, createdAt: "x" } },
    );
    const deleted = undoOf(
      added,
      "booking_note_delete@1",
      { guestBookingId: BOOKING, noteId: NOTE, expectedEditedAt: null },
      { propertyId: P, guestBookingId: BOOKING, noteId: NOTE },
    );
    expect(redo(deleted, added)).toEqual({
      action: "booking_note_add@1",
      arguments: { propertyId: P, guestBookingId: BOOKING, body: "Late arrival" },
      // 7 days after the undo.
      until: new Date(Date.parse(deleted.finishedAt!) + UNDO_WINDOW_MS).toISOString(),
    });
  });

  it("blocks the rooms of an undone block again, with its reason, for the nights to come", () => {
    const made = change(
      "room_block_create@1",
      {
        roomTypeId: ROOM_TYPE,
        roomIds: [ROOM],
        startsOn: "2026-12-09",
        endsOn: "2026-12-14",
        reason: "Painting",
      },
      { propertyId: P, items: [block({ startsOn: "2026-12-09" })] },
    );
    const released = undoOf(
      made,
      "room_block_release@1",
      { blockId: BLOCK, expectedVersion: "room-block-v1" },
      { propertyId: P, items: [block({ startsOn: "2026-12-09", status: "released" })] },
    );
    expect(redo(released, made)).toMatchObject({
      action: "room_block_create@1",
      arguments: {
        propertyId: P,
        roomTypeId: ROOM_TYPE,
        roomIds: [ROOM],
        startsOn: "2026-12-10",
        endsOn: "2026-12-14",
        reason: "Painting",
      },
    });

    // Made on several rooms, so undone all at once: all of them again.
    const both = { ...made, arguments: { ...made.arguments, roomIds: [ROOM, ROOM_2] } };
    const rooms = [
      block({ status: "released" }),
      block({ blockId: NEW_BLOCK, roomId: ROOM_2, status: "released" }),
    ];
    const releasedBoth = undoOf(
      both,
      "room_block_release_many@1",
      { blockIds: [BLOCK, NEW_BLOCK], expectedVersions: ["room-block-v1", "room-block-v1"] },
      { propertyId: P, items: rooms },
    );
    expect(redo(releasedBoth, both)).toMatchObject({
      action: "room_block_create@1",
      arguments: { roomIds: [ROOM, ROOM_2], startsOn: "2026-12-12", reason: "Painting" },
    });
    expect(redo(releasedBoth, both, new Date("2026-12-15T00:00:00.000Z"))).toEqual({
      ok: false,
      reason: "too_late",
    });
    // One block still active: the release didn't happen as Redo knows it.
    const partly = { ...releasedBoth, result: { propertyId: P, items: [rooms[0], block()] } };
    expect(redo(partly, both)).toEqual({ ok: false, reason: "not_undoable" });

    // An undone release: the block Undo made, released again at the version Undo made it.
    const releasedByAi = change(
      "room_block_release@1",
      { blockId: BLOCK, expectedVersion: "room-block-v1" },
      { propertyId: P, items: [block({ status: "released" })] },
      { reason: null },
    );
    const madeAgain = undoOf(
      releasedByAi,
      "room_block_create@1",
      { roomTypeId: ROOM_TYPE, roomIds: [ROOM], startsOn: "2026-12-12", endsOn: "2026-12-14" },
      { propertyId: P, items: [block({ blockId: NEW_BLOCK, version: "room-block-v7" })] },
    );
    expect(redo(madeAgain, releasedByAi)).toMatchObject({
      action: "room_block_release@1",
      arguments: { blockId: NEW_BLOCK, expectedVersion: "room-block-v7" },
    });
  });

  it("sets the status the change set again, at the revision Undo left", () => {
    const set = change(
      "room_status_set@1",
      {
        roomTypeId: ROOM_TYPE,
        roomUnitId: ROOM,
        expectedRevision: 3,
        changes: { status: "maintenance" },
      },
      {
        propertyId: P,
        roomTypeId: ROOM_TYPE,
        roomUnitId: ROOM,
        roomUnitsRevision: 4,
        outcome: "updated",
      },
      { status: "available" },
    );
    const back = undoOf(
      set,
      "room_status_set@1",
      {
        roomTypeId: ROOM_TYPE,
        roomUnitId: ROOM,
        expectedRevision: 4,
        changes: { status: "available" },
      },
      {
        propertyId: P,
        roomTypeId: ROOM_TYPE,
        roomUnitId: ROOM,
        roomUnitsRevision: 5,
        outcome: "updated",
      },
    );
    expect(redo(back, set)).toMatchObject({
      action: "room_status_set@1",
      arguments: { expectedRevision: 5, changes: { status: "maintenance" } },
    });
  });

  it("sets the conversation's state the change set again, at the version Undo left", () => {
    const answer = (threadVersion: number) => ({
      propertyId: P,
      threadId: THREAD,
      attentionState: "done",
      followUpAt: null,
      threadVersion,
    });
    const doneByAi = change(
      "thread_mark_done@1",
      { threadId: THREAD, expectedThreadVersion: 7 },
      answer(8),
      { attentionState: "needs_attention", followUpAt: null },
    );
    const reopened = undoOf(
      doneByAi,
      "thread_reopen@1",
      { threadId: THREAD, expectedThreadVersion: 8 },
      answer(9),
    );
    expect(redo(reopened, doneByAi)).toMatchObject({
      action: "thread_mark_done@1",
      arguments: { threadId: THREAD, expectedThreadVersion: 9 },
    });
    const later = "2026-12-12T08:00:00.000Z";
    const setAside = change(
      "thread_follow_up@1",
      { threadId: THREAD, expectedThreadVersion: 7, followUpAt: later },
      answer(8),
      { attentionState: "needs_attention", followUpAt: null },
    );
    expect(redo({ ...reopened, undoesOperationId: setAside.id }, setAside)).toMatchObject({
      action: "thread_follow_up@1",
      arguments: { expectedThreadVersion: 9, followUpAt: later },
    });
  });

  it("moves the booking to the room the move chose again, at the version Undo left", () => {
    const line = (roomId: string, version: string) => ({
      assignmentId: LINE,
      roomTypeId: ROOM_TYPE,
      roomId,
      roomNumber: "12",
      assignmentStatus: "assigned",
      version,
    });
    const moved = change(
      "booking_room_move@1",
      { guestBookingId: BOOKING, assignmentId: LINE, roomId: ROOM, expectedVersion: "v1" },
      { propertyId: P, reservation: { guestBookingId: BOOKING, assignments: [line(ROOM, "v2")] } },
      { roomId: OLD_ROOM },
    );
    const back = undoOf(
      moved,
      "booking_room_move@1",
      { guestBookingId: BOOKING, assignmentId: LINE, roomId: OLD_ROOM, expectedVersion: "v2" },
      {
        propertyId: P,
        reservation: { guestBookingId: BOOKING, assignments: [line(OLD_ROOM, "v3")] },
      },
    );
    expect(redo(back, moved)).toMatchObject({
      action: "booking_room_move@1",
      arguments: { assignmentId: LINE, roomId: ROOM, expectedVersion: "v3" },
    });
  });

  it("checks the guest in again, at the version the Undo left", () => {
    const line = (assignmentStatus: string, version?: string) => ({
      assignmentId: LINE,
      roomTypeId: ROOM_TYPE,
      roomId: ROOM,
      roomNumber: "12",
      assignmentStatus,
      ...(version ? { version } : {}),
    });
    const reservation = (status: string, version?: string) => ({
      propertyId: P,
      reservation: { guestBookingId: BOOKING, assignments: [line(status, version)] },
    });
    const checkedIn = change(
      "booking_check_in@1",
      { guestBookingId: BOOKING, assignmentId: LINE, expectedVersion: "v1" },
      reservation("checked_in", "v2"),
    );
    const takenBack = undoOf(
      checkedIn,
      "booking_check_in_reverse@1",
      { guestBookingId: BOOKING, assignmentId: LINE, expectedVersion: "v2" },
      reservation("assigned", "v3"),
    );
    expect(redo(takenBack, checkedIn)).toMatchObject({
      action: "booking_check_in@1",
      arguments: {
        propertyId: P,
        guestBookingId: BOOKING,
        assignmentId: LINE,
        expectedVersion: "v3",
      },
    });
    // The line isn't as the Undo left it, or the answer has no version: no Redo.
    expect(redo({ ...takenBack, result: reservation("checked_in", "v3") }, checkedIn)).toEqual({
      ok: false,
      reason: "not_undoable",
    });
    expect(redo({ ...takenBack, result: reservation("assigned") }, checkedIn)).toEqual({
      ok: false,
      reason: "not_undoable",
    });
  });

  it("redoes once: only with the change the undo undid, and never a Redo", () => {
    const added = change(
      "booking_note_add@1",
      { guestBookingId: BOOKING, body: "Late arrival" },
      { propertyId: P, guestBookingId: BOOKING, note: { noteId: NOTE, createdAt: "x" } },
    );
    const deleted = undoOf(
      added,
      "booking_note_delete@1",
      { guestBookingId: BOOKING, noteId: NOTE, expectedEditedAt: null },
      { propertyId: P, guestBookingId: BOOKING, noteId: NOTE },
    );
    const notUndoable = { ok: false, reason: "not_undoable" };
    expect(redo(deleted, { ...added, id: UNDO })).toEqual(notUndoable);
    // A Redo (an undo of an undo) has no Undo.
    expect(redo({ ...deleted, undoesOperationId: UNDO }, { ...deleted, id: UNDO })).toEqual(
      notUndoable,
    );
    // The change it undid doesn't say what it set.
    const blank = { ...added, arguments: { propertyId: P, guestBookingId: BOOKING } };
    expect(redo(deleted, blank)).toEqual(notUndoable);
    const late = new Date(Date.parse(deleted.finishedAt!) + UNDO_WINDOW_MS);
    expect(redo(deleted, added, late)).toEqual({ ok: false, reason: "too_late" });
  });
});

describe("Undo of a reply draft (VAY-2527)", () => {
  const THREAD = "cdcdcdcd-0000-4000-8000-000000000001";
  const DRAFT = "cdcdcdcd-0000-4000-8000-0000000000d1";

  it("discards exactly the draft the change saved", () => {
    const saved = change(
      "inbox_reply_draft_save@1",
      { threadId: THREAD, text: "Your pickup is booked.", expectedThreadVersion: 4 },
      {
        propertyId: P,
        threadId: THREAD,
        draftId: DRAFT.toUpperCase(),
        createdAt: "2026-12-07T06:00:00.000Z",
      },
    );
    expect(plan(saved)).toMatchObject({
      action: "inbox_reply_draft_discard@1",
      arguments: { propertyId: P, threadId: THREAD, draftId: DRAFT },
    });
  });

  it("has nothing to discard without the saved draft's id, and a discard has no Redo", () => {
    expect(
      plan(
        change(
          "inbox_reply_draft_save@1",
          { threadId: THREAD, text: "x" },
          { draftId: "not-an-id" },
        ),
      ),
    ).toEqual({ ok: false, reason: "not_undoable" });
    expect(undoSpecOf("inbox_reply_draft_discard@1")).toBeUndefined();
  });

  it("discards exactly the review response draft the change saved", () => {
    const saved = change(
      "review_reply_draft_save@1",
      { reviewId: "dddddddd-0000-4000-8000-0000000000e1", text: "Thank you for staying with us." },
      {
        propertyId: P,
        reviewId: "dddddddd-0000-4000-8000-0000000000e1",
        draftId: DRAFT.toUpperCase(),
        createdAt: "2026-12-07T06:00:00.000Z",
      },
    );
    expect(plan(saved)).toMatchObject({
      action: "review_reply_draft_discard@1",
      arguments: {
        propertyId: P,
        reviewId: "dddddddd-0000-4000-8000-0000000000e1",
        draftId: DRAFT,
      },
    });
    expect(
      plan(change("review_reply_draft_save@1", { reviewId: "r", text: "x" }, { draftId: "x" })),
    ).toEqual({ ok: false, reason: "not_undoable" });
    expect(undoSpecOf("review_reply_draft_discard@1")).toBeUndefined();
  });
});
