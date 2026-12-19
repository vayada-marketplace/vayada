// VAY-2727 (AI onboarding from an Airbnb link, VAY-2721): a new hotel's room types and their
// number of rooms, as the AI app reads them from the hotel's own listing. Setup's room routes
// (the ones Booking Admin's setup uses), only while the booking page was never published
// (setupOnly): a live hotel changes its rooms in vayada. Each change has an Undo: a room type
// created is deleted again (only while nothing uses it), facts and room counts are set back.
// Deleting a room type is never the AI's (decision 2026-12-19): only Undo deletes one.
import { z } from "zod";

import {
  PMS_ROOM_BED_TYPE_KEYS,
  PMS_ROOM_CATEGORY_KEYS,
} from "../../domains/pmsRoomFactsVocabulary.js";
import { defineChangeAction } from "./defineChangeAction.js";

const REVISION = z.number().int().min(1).max(2147483646);

/** A room type's facts as the setup routes take them: every field, replaced as a whole. */
export const roomTypeFacts = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000),
    category: z.enum(PMS_ROOM_CATEGORY_KEYS).nullable(),
    occupancy: z.strictObject({
      maxGuests: z.number().int().min(1).max(100),
      maxAdults: z.number().int().min(1).max(100),
      maxChildren: z.number().int().min(0).max(100),
    }),
    beds: z
      .array(
        z.strictObject({
          type: z.enum(PMS_ROOM_BED_TYPE_KEYS),
          quantity: z.number().int().min(1).max(20),
        }),
      )
      .min(1)
      .max(20),
    bedrooms: z.number().int().min(0).max(100).nullable(),
    bathrooms: z.number().positive().max(100).nullable(),
    bathroomType: z.enum(["private", "shared"]),
    size: z
      .strictObject({ value: z.number().positive().max(100_000), unit: z.literal("sqm") })
      .nullable(),
  })
  .refine(
    ({ occupancy }) =>
      occupancy.maxAdults <= occupancy.maxGuests &&
      occupancy.maxChildren <= occupancy.maxGuests &&
      occupancy.maxAdults + occupancy.maxChildren >= occupancy.maxGuests,
    "occupancy: adults and children each at most maxGuests, together at least maxGuests",
  )
  .refine(({ bathroomType, bathrooms }) => bathroomType === "private" || bathrooms === null, {
    message: "bathrooms must be null when the bathroom is shared",
  })
  .refine(({ beds }) => new Set(beds.map((bed) => bed.type)).size === beds.length, {
    message: "each bed type once, with its quantity",
  });

const FACTS_TEXT =
  "`facts` (all fields): `name` (as guests see it), `description` (up to 5000 characters, in " +
  "your own words), `category` (one of " +
  `${PMS_ROOM_CATEGORY_KEYS.join(", ")}, or null), ` +
  "`occupancy` {maxGuests, maxAdults, maxChildren} (adults + children at least maxGuests), " +
  `\`beds\` [{type: ${PMS_ROOM_BED_TYPE_KEYS.join("|")}, quantity}] (each type once), ` +
  "`bedrooms`, `bathrooms` (null when shared), `bathroomType` (private|shared), `size` " +
  "{value, unit: 'sqm'} or null.";

/** A setup room type as the setup routes answer it. */
export const roomTypeSnapshot = z.object({
  roomTypeId: z.string(),
  roomFactsRevision: z.number(),
  facts: z.object({
    name: z.string(),
    description: z.string(),
    category: z.string().nullable(),
    occupancy: z.object({ maxGuests: z.number(), maxAdults: z.number(), maxChildren: z.number() }),
    beds: z.array(z.object({ type: z.string(), quantity: z.number() })),
    bedrooms: z.number().nullable(),
    bathrooms: z.number().nullable(),
    bathroomType: z.string(),
    size: z.object({ value: z.number(), unit: z.string() }).nullable(),
  }),
});

/** What a room type change answers the AI: which room type, at which revision. */
export const roomTypeAnswer = z.object({
  roomType: roomTypeSnapshot.pick({ roomTypeId: true, roomFactsRevision: true }),
});

export const roomTypeCreate = defineChangeAction({
  name: "room_type_create",
  version: 1,
  description:
    "Adds a room type to a new hotel (one kind of room guests book, e.g. 'Double room with " +
    "garden view'), from the hotel's own listing or what it told you. `draftRoomId`: an id of " +
    "your own for it, 'ai-' and lowercase letters, digits or '-', not used before in this " +
    `hotel. ${FACTS_TEXT} Then set its number of rooms with room_count_set. Only while the ` +
    "booking page isn't live; a live hotel adds rooms in vayada.",
  route: "POST /api/pms/setup/properties/:propertyId/room-types",
  body: z.strictObject({
    draftRoomId: z.string().regex(/^ai-[a-z0-9-]{1,40}$/),
    expectedRevision: z.literal(0).default(0),
    facts: roomTypeFacts,
  }),
  idempotency: { in: "header" },
  // It adds a room type: nothing to compare with.
  preconditions: [],
  addsNew: true,
  setupOnly: true,
  authoritySites: ["pms_room_facts_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: roomTypeAnswer,
  surfaces: ["mcp"],
  reviewedBy: "VAY-2727",
});

export const roomTypeUpdate = defineChangeAction({
  name: "room_type_update",
  version: 1,
  description:
    "Changes a new hotel's room type. " +
    FACTS_TEXT.replace("(all fields)", "(all fields, replaced: send the ones you keep too)") +
    " Only while the booking page isn't live; a live hotel changes its rooms in vayada.",
  route: "PUT /api/pms/setup/properties/:propertyId/room-types/:roomTypeId",
  pathParams: { roomTypeId: z.uuid() },
  body: z.strictObject({ expectedRevision: REVISION, facts: roomTypeFacts }),
  idempotency: { in: "header" },
  // A person's save meanwhile refuses the change.
  preconditions: ["expectedRevision"],
  currentState: {
    route: "GET /api/pms/setup/properties/:propertyId/room-types/:roomTypeId",
    pick(answer) {
      return { expectedRevision: roomTypeSnapshot.parse(answer).roomFactsRevision };
    },
  },
  setupOnly: true,
  authoritySites: ["pms_room_facts_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: roomTypeAnswer,
  surfaces: ["mcp"],
  reviewedBy: "VAY-2727",
});

/** A room type's number of rooms, as the capacity read answers it. */
export const roomTypeCapacity = z.object({
  activeUnitCount: z.number().int(),
  roomUnitsRevision: z.number().int(),
});

export const roomCountSet = defineChangeAction({
  name: "room_count_set",
  version: 1,
  description:
    "Sets how many rooms of a new hotel's room type there are (1 to 500): guests can book as " +
    "many at once. A whole villa or apartment is 1. Only while the booking page isn't live; a " +
    "live hotel changes its rooms in vayada.",
  route:
    "PUT /api/pms/setup/properties/:propertyId/room-types/:roomTypeId/physical-units/reconcile",
  pathParams: { roomTypeId: z.uuid() },
  body: z.strictObject({
    expectedRevision: z.number().int().min(0).max(2147483646),
    targetActiveUnitCount: z.number().int().min(1).max(500),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision"],
  currentState: {
    route: "GET /api/pms/setup/properties/:propertyId/room-types/:roomTypeId/capacity",
    pick(answer) {
      return { expectedRevision: roomTypeCapacity.parse(answer).roomUnitsRevision };
    },
  },
  setupOnly: true,
  authoritySites: ["pms_physical_room_units"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: z.object({ capacity: roomTypeCapacity, outcome: z.string() }),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2727",
});

/**
 * The Undo of room_type_create (VAY-2727): deletes the room type again at the revision the
 * create left, only while nothing uses it (the route's safe delete refuses otherwise). Only Undo
 * makes this change: deleting a room type is never the AI's (decision 2026-12-19).
 */
export const roomTypeSetupDelete = defineChangeAction({
  name: "room_type_setup_delete",
  version: 1,
  description:
    "Deletes a room type an AI app added to a new hotel, while nothing uses it. Only Undo makes " +
    "this change.",
  route: "DELETE /api/pms/setup/properties/:propertyId/room-types/:roomTypeId",
  pathParams: { roomTypeId: z.uuid() },
  body: z.strictObject({ expectedRevision: REVISION }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision"],
  currentState: {
    route: "GET /api/pms/setup/properties/:propertyId/room-types/:roomTypeId",
    pick(answer, input) {
      const revision = roomTypeSnapshot.parse(answer).roomFactsRevision;
      // Only as the create left it: a room type someone changed since stays.
      return revision === input.expectedRevision ? { expectedRevision: revision } : null;
    },
  },
  setupOnly: true,
  authoritySites: ["pms_room_facts_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.rooms_rates.manage",
  output: z.object({ roomTypeId: z.string(), deletedRevision: z.number() }),
  surfaces: [],
  reviewedBy: "VAY-2727",
});
