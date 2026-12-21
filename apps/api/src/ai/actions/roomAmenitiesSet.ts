// VAY-2727 (AI onboarding from an Airbnb link, VAY-2721): a new hotel's room amenities, as the AI
// app maps them from the hotel's own listing. Only vayada's room amenity list (decision
// 2026-12-19: no amenities of the AI's own wording). One save replaces the room type's list; Undo
// sets the list back with the same change, so a room that held the hotel's own wording has none.
// Only while the booking page was never published (setupOnly).
import { ROOM_AMENITY_NAMES, type RoomAmenityKey } from "@vayada/locale-constants";
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const ROOM_AMENITY_KEYS = Object.keys(ROOM_AMENITY_NAMES) as [RoomAmenityKey, ...RoomAmenityKey[]];
/** Only vayada's own keys: the AI never writes the hotel's own wording. */
export const roomAmenityKeys = z
  .array(z.enum(ROOM_AMENITY_KEYS))
  .max(ROOM_AMENITY_KEYS.length)
  .refine((keys) => new Set(keys).size === keys.length, "Each amenity once.");
const REVISION = z.number().int().min(1).max(2147483646);
const SNAPSHOT_ROUTE = "GET /api/pms/properties/:propertyId/room-publication-snapshot";

/** One room type in GET .../room-publication-snapshot, as far as amenities go. */
export const roomAmenitiesOf = (answer: unknown, roomTypeId: string) => {
  const snapshot = z
    .object({
      rooms: z.array(
        z.object({
          roomTypeId: z.string(),
          // Null: never saved yet.
          amenities: z.array(z.string()).nullable(),
          sourceRevisions: z.object({ roomAmenitiesRevision: z.number() }),
        }),
      ),
    })
    .safeParse(answer);
  if (!snapshot.success) return null;
  const room = snapshot.data.rooms.find(
    (each) => each.roomTypeId.toLowerCase() === roomTypeId.toLowerCase(),
  );
  return room
    ? { amenities: room.amenities, revision: room.sourceRevisions.roomAmenitiesRevision }
    : null;
};

/** What an amenities save answers the AI. */
export const roomAmenitiesAnswer = z.object({
  roomAmenities: z.object({
    roomTypeId: z.string(),
    roomAmenitiesRevision: z.number(),
    amenities: z.array(z.string()),
  }),
});

export const roomAmenitiesSet = defineChangeAction({
  name: "room_amenities_set",
  version: 1,
  description:
    "Sets a new hotel's room type amenities (roomTypeId from room_types_list): every one the " +
    "room has, replacing its list. Only from this list (map the listing's names; leave out what has no match): " +
    `${ROOM_AMENITY_KEYS.join(", ")}. Only while the booking page isn't live; a live hotel ` +
    "changes its rooms in vayada.",
  route: "PUT /api/pms/properties/:propertyId/room-types/:roomTypeId/amenities",
  pathParams: { roomTypeId: z.uuid() },
  body: z.strictObject({
    expectedRoomAmenitiesRevision: REVISION,
    amenities: roomAmenityKeys,
  }),
  idempotency: { in: "header" },
  // A person's save meanwhile refuses the change.
  preconditions: ["expectedRoomAmenitiesRevision"],
  currentState: {
    route: SNAPSHOT_ROUTE,
    pick(answer, input) {
      const room = roomAmenitiesOf(answer, String(input.roomTypeId));
      return room ? { expectedRoomAmenitiesRevision: room.revision } : null;
    },
  },
  setupOnly: true,
  authoritySites: ["pms_room_publication_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: roomAmenitiesAnswer,
  surfaces: ["mcp"],
  reviewedBy: "VAY-2727",
});
