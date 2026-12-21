// VAY-2727 (AI onboarding from an Airbnb link, VAY-2721): a new hotel's room type photos, from the
// photo addresses on the hotel's own listing. vayada downloads them (the hotel photos' guard,
// VAY-2726) and adds them after the room's own. Undo puts the room's photos back as they were.
// Only while the booking page was never published (setupOnly).
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const REVISION = z.number().int().min(1).max(2147483646);
const SNAPSHOT_ROUTE = "GET /api/pms/properties/:propertyId/room-publication-snapshot";

/** A room type's photo revision in GET .../room-publication-snapshot; null when not there. */
export function roomMediaRevisionOf(answer: unknown, roomTypeId: string): number | null {
  const snapshot = z
    .object({
      rooms: z.array(
        z.object({
          roomTypeId: z.string(),
          sourceRevisions: z.object({ roomMediaRevision: z.number() }),
        }),
      ),
    })
    .safeParse(answer);
  if (!snapshot.success) return null;
  const room = snapshot.data.rooms.find(
    (each) => each.roomTypeId.toLowerCase() === roomTypeId.toLowerCase(),
  );
  return room ? room.sourceRevisions.roomMediaRevision : null;
}

/** A room's photo, as the import answers what was there and Undo puts back. */
export const roomPhoto = z.object({
  mediaObjectId: z.string(),
  altText: z.string().nullable(),
  sortOrder: z.number(),
});

export const roomPhotosImport = defineChangeAction({
  name: "room_photos_import",
  version: 1,
  description:
    "Adds photos to a new hotel's room type (roomTypeId from room_types_list) from their " +
    "addresses on the hotel's own Airbnb listing (https://a0.muscache.com/... image addresses only; vayada downloads them). 1 to 5 " +
    "`urls` a call, JPEG, PNG or WebP, at most 10 MB each; call again for more (the hotel's " +
    "plan sets how many a room holds, at most 20). They follow the room's own photos. If any " +
    "address is refused, none is added, and each refused one is named. Undo takes back only " +
    "the latest import, until the room's photos change otherwise. Only while the booking page " +
    "isn't live; a live hotel changes its photos in vayada.",
  route: "POST /api/pms/properties/:propertyId/room-types/:roomTypeId/photo-imports",
  pathParams: { roomTypeId: z.uuid() },
  body: z.strictObject({
    expectedRoomMediaRevision: REVISION,
    urls: z.array(z.url().max(2048)).min(1).max(5),
  }),
  idempotency: { in: "header" },
  // A person's change to the room's photos meanwhile refuses the change.
  preconditions: ["expectedRoomMediaRevision"],
  currentState: {
    route: SNAPSHOT_ROUTE,
    pick(answer, input) {
      const revision = roomMediaRevisionOf(answer, String(input.roomTypeId));
      return revision === null ? null : { expectedRoomMediaRevision: revision };
    },
  },
  setupOnly: true,
  authoritySites: ["pms_room_publication_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: z.object({
    roomTypeId: z.string(),
    roomMediaRevision: z.number(),
    imported: z.array(z.object({ url: z.string(), mediaObjectId: z.string() })),
    /** The room's photos before (Undo puts them back). */
    previous: z.array(roomPhoto),
  }),
  mcpReviewedFields: {
    "previous[].altText":
      "a room photo's alt text, written by the hotel or vayada for the booking page, not guest data",
  },
  surfaces: ["mcp"],
  reviewedBy: "VAY-2727",
});

/**
 * The Undo of a room photo import: puts the room's photos back as they were before it, only while
 * nobody changed them since (the revision the import left). Only Undo makes this change.
 */
export const roomMediaRestore = defineChangeAction({
  name: "room_media_restore",
  version: 1,
  description:
    "Puts a new hotel's room type photos back as they were before an AI photo import. Only Undo " +
    "makes this change.",
  route: "PUT /api/pms/properties/:propertyId/room-types/:roomTypeId/media",
  pathParams: { roomTypeId: z.uuid() },
  body: z.strictObject({
    expectedRoomMediaRevision: REVISION,
    assignments: z
      .array(
        z.strictObject({
          mediaObjectId: z.uuid(),
          altText: z.string().max(500).nullable(),
          sortOrder: z.number().int().min(0).max(19),
        }),
      )
      .max(20),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRoomMediaRevision"],
  currentState: {
    route: SNAPSHOT_ROUTE,
    pick(answer, input) {
      const revision = roomMediaRevisionOf(answer, String(input.roomTypeId));
      // Only from the revision the import left: photos changed since stay.
      return revision !== null && revision === input.expectedRoomMediaRevision
        ? { expectedRoomMediaRevision: revision }
        : null;
    },
  },
  setupOnly: true,
  authoritySites: ["pms_room_publication_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: z.object({ roomTypeId: z.string(), roomMediaRevision: z.number() }),
  surfaces: [],
  reviewedBy: "VAY-2727",
});
