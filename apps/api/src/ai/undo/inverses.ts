// How each AI change is undone (VAY-2559; plan 3.6). An undo is the change's inverse: another
// registered change action, run by the one executor through its route as the person who pressed
// Undo. Its request carries the versions the change left behind (from the change's own answer),
// so the route refuses it, in the route's one transaction, if a person changed the record since:
// compare-and-swap, never "the value looks the same". Nothing a person did is overwritten.
//
// Where the change's answer can't say what the record was before (a room's status, a
// conversation's state, a released block's reason), `before` picks it from the answer of the read
// vayada already makes for the change's expected versions when the AI asks (currentState.ts). The
// versions the change carried make that read the state the change replaced.
//
// Redo is an Undo of an Undo, once: the undo's own inverse. What the record was before the undo
// ran is what the change it undid set (`beforeUndo`), and the undo's answer carries the versions
// it left behind, so a person's edit since the undo makes the route refuse the Redo too.
import { z } from "zod";

import { bookingDesignRead } from "../actions/bookingDesignSet.js";
import { presentHotelStep } from "../actions/propertyPresentationSet.js";
import {
  roomAmenitiesAnswer,
  roomAmenitiesOf,
  roomAmenityKeys,
} from "../actions/roomAmenitiesSet.js";
import {
  roomTypeAnswer,
  roomTypeCapacity,
  roomTypeFacts,
  roomTypeSnapshot,
} from "../actions/roomTypeSetup.js";

/** An undo works for 7 days after the change (plan 3.6), and never for nights that have passed. */
export const UNDO_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** What an undo knows about the change it undoes: its operation row. */
export type UndoneChange = {
  /** As stored: the AI's arguments with the versions vayada read. */
  arguments: Readonly<Record<string, unknown>>;
  /** The change's allow-listed answer. */
  result: unknown;
  /** What `before` picked when the AI asked; null if nothing. */
  undoState: Readonly<Record<string, unknown>> | null;
  /** Today on the hotel's own calendar: the first night an undo still restores. */
  today: string;
};

/** For Redo: the change an undo undid (its action as name@version, and its arguments). */
export type UndidChange = {
  action: string;
  arguments: Readonly<Record<string, unknown>>;
};

export type Inverse =
  | { ok: true; action: string; arguments: Record<string, unknown> }
  /** not_undoable: this change has no inverse vayada can run; too_late: its nights have passed. */
  | { ok: false; reason: "not_undoable" | "too_late" };

export type UndoSpec = {
  /**
   * What the record was before the change, from the answer of the read of its expected versions
   * (null when that answer doesn't have it: the change then has no undo).
   */
  before?(
    answer: unknown,
    input: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> | null;
  /**
   * For Redo, on an undo's action: what the record was before the undo ran, from the change it
   * undid (that change set it). Null when that change doesn't say: the undo then has no Redo.
   */
  beforeUndo?(undid: UndidChange): Record<string, unknown> | null;
  inverse(change: UndoneChange, now: Date): Inverse;
};

const NOT_UNDOABLE = { ok: false, reason: "not_undoable" } as const;
const TOO_LATE = { ok: false, reason: "too_late" } as const;
const run = (action: string, args: Record<string, unknown>): Inverse => ({
  ok: true,
  action,
  arguments: args,
});
const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

const blockItems = z.object({
  items: z.array(
    z.object({
      blockId: z.string(),
      version: z.string(),
      roomTypeId: z.string(),
      roomId: z.string().nullable(),
      startsOn: z.iso.date(),
      endsOn: z.iso.date(),
      status: z.string(),
    }),
  ),
});
const ROOM_STATES = ["available", "maintenance", "out_of_order"] as const;
const roomStatus = z.enum(ROOM_STATES);
const threadAnswer = z.object({ threadVersion: z.number().int() });
const threadBefore = z.object({
  attentionState: z.enum(["needs_attention", "follow_up", "done"]),
  followUpAt: z.string().nullable(),
});
/** A follow-up this close to its time is not set again: it would be due before the undo ran. */
const FOLLOW_UP_MARGIN_MS = 60_000;

/** A room type's facts as the setup route takes them (VAY-2727); null if they aren't valid. */
function factsOf(value: unknown): { facts: z.infer<typeof roomTypeFacts> } | null {
  const facts = roomTypeFacts.safeParse(value);
  return facts.success ? { facts: facts.data } : null;
}

/** What each conversation change sets: the state before an undo of it (Redo). */
function threadSetBy(undid: UndidChange): Record<string, unknown> | null {
  switch (undid.action) {
    case "thread_mark_done@1":
      return { attentionState: "done", followUpAt: null };
    case "thread_reopen@1":
      return { attentionState: "needs_attention", followUpAt: null };
    case "thread_follow_up@1":
      return typeof undid.arguments.followUpAt === "string"
        ? { attentionState: "follow_up", followUpAt: undid.arguments.followUpAt }
        : null;
    default:
      return null;
  }
}

/** The reason a block was made with, for a block made again (Redo of its release). */
const reasonOf = (undid: UndidChange) =>
  undid.action === "room_block_create@1"
    ? { reason: typeof undid.arguments.reason === "string" ? undid.arguments.reason : null }
    : null;

const thread: UndoSpec = {
  beforeUndo: threadSetBy,
  before(answer, input) {
    const parsed = z.object({ thread: threadBefore.extend({ id: z.string() }) }).safeParse(answer);
    if (!parsed.success || !same(parsed.data.thread.id, input.threadId)) return null;
    const { attentionState, followUpAt } = parsed.data.thread;
    return { attentionState, followUpAt };
  },
  inverse(change, now) {
    const after = threadAnswer.safeParse(change.result);
    const before = threadBefore.safeParse(change.undoState);
    if (!after.success || !before.success) return NOT_UNDOABLE;
    const args = {
      propertyId: change.arguments.propertyId,
      threadId: change.arguments.threadId,
      expectedThreadVersion: after.data.threadVersion,
    };
    const { attentionState, followUpAt } = before.data;
    if (attentionState === "done") return run("thread_mark_done@1", args);
    // A follow-up whose time has come is a conversation that needs an answer again (the inbox's
    // follow-up job reopens it then).
    const due = followUpAt ? Date.parse(followUpAt) : Number.NaN;
    if (attentionState === "follow_up" && due > now.getTime() + FOLLOW_UP_MARGIN_MS) {
      return run("thread_follow_up@1", { ...args, followUpAt: new Date(due).toISOString() });
    }
    return run("thread_reopen@1", args);
  },
};

/** The booking's room line a check-in or its Undo changed, as its answer left it. */
function roomLine(change: UndoneChange) {
  const answer = z
    .object({
      reservation: z.object({
        assignments: z.array(
          z.object({
            assignmentId: z.string(),
            assignmentStatus: z.string(),
            version: z.string().min(1).optional(),
          }),
        ),
      }),
    })
    .safeParse(change.result);
  return answer.success
    ? answer.data.reservation.assignments.find((room) =>
        same(room.assignmentId, change.arguments.assignmentId),
      )
    : undefined;
}

/** One per change action (name@version) that can be undone. */
/** A summary and amenity keys setup accepts again, as the change's arguments carry them. */
function presentation(
  shortDescription: unknown,
  amenities: unknown,
): { shortDescription: string; amenities: { reviewed: true; keys: string[] } } | null {
  const keys = z.object({ keys: z.array(z.string()) }).safeParse(amenities);
  if (typeof shortDescription !== "string" || !shortDescription.trim() || !keys.success)
    return null;
  return { shortDescription, amenities: { reviewed: true, keys: keys.data.keys } };
}

/** A booking page design's choices, as booking_design_set takes them (VAY-2729). */
function designChoices(value: unknown): { primaryColor: string; fontPairing: string } | null {
  const choices = bookingDesignRead.shape.choices.safeParse(value);
  return choices.success ? { ...choices.data } : null;
}

export const UNDO_SPECS: Readonly<Record<string, UndoSpec>> = {
  // The note it added, deleted only if nobody edited it since (never edited: null).
  "booking_note_add@1": {
    inverse(change) {
      const answer = z.object({ note: z.object({ noteId: z.string() }) }).safeParse(change.result);
      if (!answer.success) return NOT_UNDOABLE;
      return run("booking_note_delete@1", {
        propertyId: change.arguments.propertyId,
        guestBookingId: change.arguments.guestBookingId,
        noteId: answer.data.note.noteId,
        expectedEditedAt: null,
      });
    },
  },

  // Redo of a note's Undo: the note added again, as the AI added it (a new note). Only Undo
  // deletes a note this way, so this is always a Redo.
  "booking_note_delete@1": {
    beforeUndo(undid) {
      return undid.action === "booking_note_add@1" && typeof undid.arguments.body === "string"
        ? { body: undid.arguments.body }
        : null;
    },
    inverse(change) {
      const deleted = z.object({ noteId: z.string() }).safeParse(change.result);
      const body = change.undoState?.body;
      if (!deleted.success || typeof body !== "string") return NOT_UNDOABLE;
      return run("booking_note_add@1", {
        propertyId: change.arguments.propertyId,
        guestBookingId: change.arguments.guestBookingId,
        body,
      });
    },
  },

  // The booking's room back in the room it was in, at the version the move left. A person's
  // change since (another move, a check-in) changed that version: the route refuses, and if the
  // old room was taken meanwhile it refuses too. A room given to a line that had none has no
  // move back.
  "booking_room_move@1": {
    // Redo: the room the move it undid moved the booking to.
    beforeUndo(undid) {
      return undid.action === "booking_room_move@1" && typeof undid.arguments.roomId === "string"
        ? { roomId: undid.arguments.roomId }
        : null;
    },
    before(answer, input) {
      const reservation = z
        .object({
          item: z.object({
            assignments: z.array(
              z.object({ assignmentId: z.string(), roomId: z.string().nullable() }),
            ),
          }),
        })
        .safeParse(answer);
      if (!reservation.success) return null;
      const line = reservation.data.item.assignments.find((room) =>
        same(room.assignmentId, input.assignmentId),
      );
      return line?.roomId ? { roomId: line.roomId } : null;
    },
    inverse(change) {
      const answer = z
        .object({
          reservation: z.object({
            assignments: z.array(
              z.object({
                assignmentId: z.string(),
                roomId: z.string().nullable(),
                version: z.string().min(1).optional(),
              }),
            ),
          }),
        })
        .safeParse(change.result);
      const line = answer.success
        ? answer.data.reservation.assignments.find((room) =>
            same(room.assignmentId, change.arguments.assignmentId),
          )
        : undefined;
      const before = change.undoState?.roomId;
      if (!line?.version || typeof before !== "string" || same(before, line.roomId)) {
        return NOT_UNDOABLE;
      }
      return run("booking_room_move@1", {
        propertyId: change.arguments.propertyId,
        guestBookingId: change.arguments.guestBookingId,
        assignmentId: line.assignmentId,
        roomId: before,
        expectedVersion: line.version,
      });
    },
  },

  // The check-in taken back at the version it left: the line is assigned again and its check-in
  // record goes. A person's change since (in the house, checked out, moved) changed that version,
  // so the route refuses and what they did stays.
  "booking_check_in@1": {
    inverse(change) {
      const line = roomLine(change);
      if (!line?.version || line.assignmentStatus !== "checked_in") return NOT_UNDOABLE;
      return run("booking_check_in_reverse@1", {
        propertyId: change.arguments.propertyId,
        guestBookingId: change.arguments.guestBookingId,
        assignmentId: line.assignmentId,
        expectedVersion: line.version,
      });
    },
  },

  // Redo of a check-in's Undo: the guest checked in again, at the version the Undo left. Only Undo
  // takes a check-in back this way, so this is always a Redo.
  "booking_check_in_reverse@1": {
    inverse(change) {
      const line = roomLine(change);
      if (!line?.version || line.assignmentStatus !== "assigned") return NOT_UNDOABLE;
      return run("booking_check_in@1", {
        propertyId: change.arguments.propertyId,
        guestBookingId: change.arguments.guestBookingId,
        assignmentId: line.assignmentId,
        expectedVersion: line.version,
      });
    },
  },

  // The blocks it made (one per room), released at the versions it made them with: all of them
  // or none, so a block a person changed since stays, and so do the others.
  "room_block_create@1": {
    inverse(change) {
      const answer = blockItems.safeParse(change.result);
      const blocks = answer.success ? answer.data.items : [];
      if (blocks.length === 0 || blocks.some((block) => block.status !== "active")) {
        return NOT_UNDOABLE;
      }
      if (blocks.every((block) => block.endsOn < change.today)) return TOO_LATE;
      if (blocks.length === 1) {
        return run("room_block_release@1", {
          propertyId: change.arguments.propertyId,
          blockId: blocks[0]!.blockId,
          expectedVersion: blocks[0]!.version,
        });
      }
      return run("room_block_release_many@1", {
        propertyId: change.arguments.propertyId,
        blockIds: blocks.map((block) => block.blockId),
        expectedVersions: blocks.map((block) => block.version),
      });
    },
  },

  // The block it released, made again for the nights still to come, with its reason. A room
  // booked since can't be blocked again: the route refuses, and nothing changes.
  "room_block_release@1": {
    // Redo of a block's Undo: made again with the reason it was made with.
    beforeUndo: reasonOf,
    before(answer, input) {
      const block = z
        .object({
          items: z.array(z.object({ blockId: z.string(), reason: z.string().nullish() })),
        })
        .safeParse(answer);
      if (!block.success) return null;
      const found = block.data.items.find((item) => same(item.blockId, input.blockId));
      return found ? { reason: found.reason ?? null } : null;
    },
    inverse(change) {
      const answer = blockItems.safeParse(change.result);
      const block = answer.success
        ? answer.data.items.find((item) => same(item.blockId, change.arguments.blockId))
        : undefined;
      if (!block?.roomId || block.status !== "released") return NOT_UNDOABLE;
      const today = change.today;
      if (block.endsOn < today) return TOO_LATE;
      const reason = change.undoState?.reason;
      return run("room_block_create@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: block.roomTypeId,
        roomIds: [block.roomId],
        startsOn: block.startsOn < today ? today : block.startsOn,
        endsOn: block.endsOn,
        ...(typeof reason === "string" && reason.trim() ? { reason: reason.trim() } : {}),
      });
    },
  },

  // Redo of the Undo of a block made on several rooms: the same rooms blocked again for the nights
  // still to come, with its reason. Only Undo releases blocks this way, so this is always a Redo.
  "room_block_release_many@1": {
    beforeUndo: reasonOf,
    inverse(change) {
      const answer = blockItems.safeParse(change.result);
      const blocks = answer.success ? answer.data.items : [];
      const [first] = blocks;
      if (
        !first ||
        blocks.some(
          (block) =>
            !block.roomId ||
            block.status !== "released" ||
            block.roomTypeId !== first.roomTypeId ||
            block.startsOn !== first.startsOn ||
            block.endsOn !== first.endsOn,
        )
      ) {
        return NOT_UNDOABLE;
      }
      const today = change.today;
      if (first.endsOn < today) return TOO_LATE;
      const reason = change.undoState?.reason;
      return run("room_block_create@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: first.roomTypeId,
        roomIds: blocks.map((block) => block.roomId),
        startsOn: first.startsOn < today ? today : first.startsOn,
        endsOn: first.endsOn,
        ...(typeof reason === "string" && reason.trim() ? { reason: reason.trim() } : {}),
      });
    },
  },

  // VAY-2641: the prices and minimum stays a bulk price change set, put back where they are still
  // as it left them: from the revision it was planned from to the one it published, both kept
  // for good. Too late once its last night has passed. Prices have no Redo (coordinator,
  // 2026-12-08): its undo has no inverse.
  // Prices without a fixed charge policy need the person's charges statement on every publish:
  // the undo needs it too when the change did (decision 273). Only the Undo button gives it, by
  // the person pressing Undo under the statement; undo_change refuses such an undo.
  "prices_change@1": {
    inverse(change) {
      const base = change.arguments.expectedRevision;
      const published = z.object({ revision: z.number().int() }).safeParse(change.result);
      if (
        typeof base !== "number" ||
        !Number.isSafeInteger(base) ||
        !published.success ||
        published.data.revision <= base
      ) {
        return NOT_UNDOABLE;
      }
      if (typeof change.arguments.through === "string" && change.arguments.through < change.today)
        return TOO_LATE;
      return run("prices_change_undo@1", {
        propertyId: change.arguments.propertyId,
        baseRevision: base,
        changeRevision: published.data.revision,
        chargesStatement: change.arguments.chargesStatement === true,
      });
    },
  },

  // The room's status before, set at the rooms revision the change left (another room of the
  // type changed since: refused, as for a person's edit).
  "room_status_set@1": {
    // Redo: the status the change it undid set.
    beforeUndo(undid) {
      const changes = undid.arguments.changes as { status?: unknown } | undefined;
      const status = roomStatus.safeParse(changes?.status);
      return undid.action === "room_status_set@1" && status.success
        ? { status: status.data }
        : null;
    },
    before(answer, input) {
      const rooms = z
        .object({
          items: z.array(
            z.object({ roomId: z.string(), roomTypeId: z.string(), status: z.string() }),
          ),
        })
        .safeParse(answer);
      if (!rooms.success) return null;
      const room = rooms.data.items.find(
        (item) => same(item.roomId, input.roomUnitId) && same(item.roomTypeId, input.roomTypeId),
      );
      const status = roomStatus.safeParse(room?.status);
      return status.success ? { status: status.data } : null;
    },
    inverse(change) {
      const after = z
        .object({ roomUnitsRevision: z.number().int(), outcome: z.literal("updated") })
        .safeParse(change.result);
      const before = roomStatus.safeParse(change.undoState?.status);
      if (!after.success || !before.success) return NOT_UNDOABLE;
      return run("room_status_set@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: change.arguments.roomTypeId,
        roomUnitId: change.arguments.roomUnitId,
        expectedRevision: after.data.roomUnitsRevision,
        changes: { status: before.data },
      });
    },
  },

  // VAY-2725: the hotel's summary and amenities before, at the profile revision the change left
  // (a person's save since: refused). A hotel that had no summary yet has nothing to go back to:
  // setup needs one, so that first save has no Undo.
  "property_presentation_set@1": {
    beforeUndo(undid) {
      return undid.action === "property_presentation_set@1"
        ? presentation(undid.arguments.shortDescription, undid.arguments.amenities)
        : null;
    },
    before(answer) {
      const step = presentHotelStep.safeParse(answer);
      return step.success
        ? presentation(step.data.profile.shortDescription, step.data.profile.amenities)
        : null;
    },
    inverse(change) {
      const after = presentHotelStep
        .extend({ outcome: z.enum(["updated", "idempotent_replay"]) })
        .safeParse(change.result);
      const before = presentation(change.undoState?.shortDescription, change.undoState?.amenities);
      if (!after.success || !before) return NOT_UNDOABLE;
      return run("property_presentation_set@1", {
        propertyId: change.arguments.propertyId,
        expectedProfileRevision: after.data.profileRevision,
        locale: after.data.profile.locale,
        media: after.data.profile.media,
        ...before,
      });
    },
  },

  // VAY-2726: the cover and gallery as they were before the import (its answer carries them),
  // from the revision it left; a person's save since makes the media write refuse it. The
  // restore has no Undo of its own (no Redo): the AI imports again.
  "property_photos_import@1": {
    inverse(change) {
      const after = z
        .object({
          profileRevision: z.number().int().positive(),
          previous: z
            .array(
              z.object({
                mediaObjectId: z.uuid(),
                role: z.enum(["cover", "gallery"]),
                altText: z.string().nullable(),
                sortOrder: z.number().int().min(0),
              }),
            )
            .max(26),
        })
        .safeParse(change.result);
      if (!after.success) return NOT_UNDOABLE;
      return run("property_media_presentation_restore@1", {
        propertyId: change.arguments.propertyId,
        expectedProfileRevision: after.data.profileRevision,
        assignments: after.data.previous,
      });
    },
  },

  // VAY-2727: a room type an AI added is deleted again at the revision it left (the route's safe
  // delete refuses one in use, or one changed since).
  "room_type_create@1": {
    inverse(change) {
      const created = roomTypeAnswer.safeParse(change.result);
      if (!created.success) return NOT_UNDOABLE;
      return run("room_type_setup_delete@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: created.data.roomType.roomTypeId.toLowerCase(),
        expectedRevision: created.data.roomType.roomFactsRevision,
      });
    },
  },
  // Its facts before, at the revision the change left.
  "room_type_update@1": {
    beforeUndo(undid) {
      return undid.action === "room_type_update@1" ? factsOf(undid.arguments.facts) : null;
    },
    before(answer) {
      const before = roomTypeSnapshot.safeParse(answer);
      return before.success ? factsOf(before.data.facts) : null;
    },
    inverse(change) {
      const after = roomTypeAnswer.safeParse(change.result);
      const before = factsOf(change.undoState?.facts);
      if (!after.success || !before) return NOT_UNDOABLE;
      return run("room_type_update@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: change.arguments.roomTypeId,
        expectedRevision: after.data.roomType.roomFactsRevision,
        ...before,
      });
    },
  },
  // Its number of rooms before, at the rooms revision the change left. A room type that had no
  // rooms yet can't go back to none this way (a room type has at least one): no Undo.
  "room_count_set@1": {
    beforeUndo(undid) {
      const count = undid.arguments.targetActiveUnitCount;
      return undid.action === "room_count_set@1" && typeof count === "number"
        ? { activeUnitCount: count }
        : null;
    },
    before(answer) {
      const before = roomTypeCapacity.safeParse(answer);
      return before.success && before.data.activeUnitCount >= 1
        ? { activeUnitCount: before.data.activeUnitCount }
        : null;
    },
    inverse(change) {
      const after = z.object({ capacity: roomTypeCapacity }).safeParse(change.result);
      const count = change.undoState?.activeUnitCount;
      if (!after.success || typeof count !== "number" || !Number.isInteger(count) || count < 1)
        return NOT_UNDOABLE;
      return run("room_count_set@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: change.arguments.roomTypeId,
        expectedRevision: after.data.capacity.roomUnitsRevision,
        targetActiveUnitCount: count,
      });
    },
  },
  // VAY-2729: the listing recorded before (or none), from the revision the change left. A replay
  // doesn't know the listing before, so it has no Undo.
  "listing_source_set@1": {
    inverse(change) {
      const after = z
        .object({
          revision: z.number().int().positive(),
          replayed: z.literal(false),
          previousListingId: z
            .string()
            .regex(/^[1-9][0-9]{0,24}$/)
            .nullable(),
        })
        .safeParse(change.result);
      if (!after.success) return NOT_UNDOABLE;
      return run("listing_source_restore@1", {
        propertyId: change.arguments.propertyId,
        expectedRevision: after.data.revision,
        listingId: after.data.previousListingId,
      });
    },
  },
  // VAY-2729: the booking page design before (colour and fonts), from the revision the change
  // left; a design changed since refuses it. Its own Undo is the Redo.
  "booking_design_set@1": {
    beforeUndo(undid) {
      return undid.action === "booking_design_set@1"
        ? designChoices({
            primaryColor: undid.arguments.primaryColor,
            fontPairing: undid.arguments.fontPairing,
          })
        : null;
    },
    before(answer) {
      const design = bookingDesignRead.safeParse(answer);
      return design.success ? { ...design.data.choices } : null;
    },
    inverse(change) {
      const after = z.object({ design: bookingDesignRead }).safeParse(change.result);
      const before = designChoices(change.undoState);
      if (!after.success || !before) return NOT_UNDOABLE;
      return run("booking_design_set@1", {
        propertyId: change.arguments.propertyId,
        expectedRevision: after.data.design.revision,
        ...before,
      });
    },
  },
  // A room photo import: the room's photos put back as they were, from the revision it left.
  "room_photos_import@1": {
    inverse(change) {
      const after = z
        .object({
          roomMediaRevision: z.number().int().positive(),
          previous: z
            .array(
              z.object({
                mediaObjectId: z.uuid(),
                altText: z.string().max(500).nullable(),
                sortOrder: z.number().int().min(0),
              }),
            )
            .max(20),
        })
        .safeParse(change.result);
      if (!after.success) return NOT_UNDOABLE;
      return run("room_media_restore@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: change.arguments.roomTypeId,
        expectedRoomMediaRevision: after.data.roomMediaRevision,
        assignments: after.data.previous.map((each, sortOrder) => ({
          mediaObjectId: each.mediaObjectId.toLowerCase(),
          altText: each.altText,
          sortOrder,
        })),
      });
    },
  },
  // A room type's amenities before (none when never saved), at the revision the change left. A
  // room that held the hotel's own wording has no Undo: the change writes vayada's keys only.
  "room_amenities_set@1": {
    beforeUndo(undid) {
      const keys = roomAmenityKeys.safeParse(undid.arguments.amenities);
      return undid.action === "room_amenities_set@1" && keys.success
        ? { amenities: keys.data }
        : null;
    },
    before(answer, input) {
      const room = roomAmenitiesOf(answer, String(input.roomTypeId));
      const keys = roomAmenityKeys.safeParse(room?.amenities ?? []);
      return room && keys.success ? { amenities: keys.data } : null;
    },
    inverse(change) {
      const after = roomAmenitiesAnswer.safeParse(change.result);
      const before = roomAmenityKeys.safeParse(change.undoState?.amenities);
      if (!after.success || !before.success) return NOT_UNDOABLE;
      return run("room_amenities_set@1", {
        propertyId: change.arguments.propertyId,
        roomTypeId: change.arguments.roomTypeId,
        expectedRoomAmenitiesRevision: after.data.roomAmenities.roomAmenitiesRevision,
        amenities: before.data,
      });
    },
  },

  // VAY-2527: Undo discards the response draft the change saved.
  "review_reply_draft_save@1": {
    inverse(change) {
      const saved = z.object({ draftId: z.uuid() }).safeParse(change.result);
      if (!saved.success) return NOT_UNDOABLE;
      return run("review_reply_draft_discard@1", {
        propertyId: change.arguments.propertyId,
        reviewId: change.arguments.reviewId,
        draftId: saved.data.draftId.toLowerCase(),
      });
    },
  },
  // The conversation's state before, at the version the change left.
  // VAY-2527: Undo discards the draft the change saved (one sent or discarded since is not there).
  "inbox_reply_draft_save@1": {
    inverse(change) {
      const saved = z.object({ draftId: z.uuid() }).safeParse(change.result);
      if (!saved.success) return NOT_UNDOABLE;
      return run("inbox_reply_draft_discard@1", {
        propertyId: change.arguments.propertyId,
        threadId: change.arguments.threadId,
        draftId: saved.data.draftId.toLowerCase(),
      });
    },
  },
  "thread_mark_done@1": thread,
  "thread_follow_up@1": thread,
  "thread_reopen@1": thread,
};

export function undoSpecOf(actionKey: string): UndoSpec | undefined {
  return Object.hasOwn(UNDO_SPECS, actionKey) ? UNDO_SPECS[actionKey] : undefined;
}
