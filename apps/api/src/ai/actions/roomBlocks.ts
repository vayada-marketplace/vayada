// Blocking rooms for some nights, and releasing a block (VAY-2522, first change batch).
import { z } from "zod";

import { defineChangeAction, sameRecordId } from "./defineChangeAction.js";

const shared = {
  version: 1,
  // The route takes its retry key from the body.
  idempotency: { in: "body", fields: ["commandId", "idempotencyKey"] },
  authoritySites: [],
  group: "ask",
  groupAfterUndo: "do",
  permission: "pms.calendar.manage",
  // The block's own reason text stays out: it is free text the hotel wrote.
  output: z.object({
    propertyId: z.string(),
    items: z.array(
      z.object({
        blockId: z.string(),
        version: z.string(),
        roomTypeId: z.string(),
        roomId: z.string().nullable(),
        startsOn: z.string(),
        endsOn: z.string(),
        status: z.enum(["active", "released", "expired"]),
      }),
    ),
  }),
  surfaces: ["mcp"],
  contractVersion: "pms-operations.v1",
  reviewedBy: "VAY-2522",
} as const;

export const roomBlockCreate = defineChangeAction({
  ...shared,
  name: "room_block_create",
  description:
    "Blocks rooms of one room type of a property from the first to the last night given, so they " +
    "can't be booked. Use rooms_list for the rooms. The person confirms it in vayada before it " +
    "runs.",
  route: "POST /api/pms/properties/:propertyId/room-blocks",
  body: z.strictObject({
    roomTypeId: z.uuid(),
    roomIds: z.array(z.uuid()).min(1).max(100),
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    reason: z.string().trim().max(500).optional(),
  }),
  preconditions: [],
  addsNew: true,
});

const blockList = z.object({
  items: z.array(z.object({ blockId: z.string(), version: z.string(), status: z.string() })),
});

export const roomBlockRelease = defineChangeAction({
  ...shared,
  name: "room_block_release",
  description:
    "Releases one room block of a property, so its rooms can be booked again. The person " +
    "confirms it in vayada before it runs.",
  route: "DELETE /api/pms/properties/:propertyId/room-blocks/:blockId",
  pathParams: { blockId: z.uuid() },
  body: z.strictObject({ expectedVersion: z.string().min(1).max(100) }),
  preconditions: ["expectedVersion"],
  // The block's version, from the property's blocks; a released block has nothing to release.
  currentState: {
    route: "GET /api/pms/properties/:propertyId/room-blocks",
    pick(answer, input) {
      const block = blockList
        .parse(answer)
        .items.find((item) => sameRecordId(item.blockId, input.blockId));
      return block?.status === "active" ? { expectedVersion: block.version } : null;
    },
  },
});

// Several blocks of one room type at once, all or none (VAY-2559). Only Undo makes this change:
// the inverse of a block made on several rooms. No AI is offered it (no surface).
export const roomBlockReleaseMany = defineChangeAction({
  ...shared,
  name: "room_block_release_many",
  description:
    "Releases several room blocks of one room type of a property at once, all or none. Only " +
    "Undo releases blocks this way.",
  // Not on MCP, unlike the other block changes: only Undo makes it.
  surfaces: [],
  route: "POST /api/pms/properties/:propertyId/room-blocks/release",
  // expectedVersions[i] is blockIds[i]'s version.
  body: z.strictObject({
    blockIds: z.array(z.uuid()).min(1).max(100),
    expectedVersions: z.array(z.string().min(1).max(100)).min(1).max(100),
  }),
  preconditions: ["expectedVersions"],
  currentState: {
    route: "GET /api/pms/properties/:propertyId/room-blocks",
    pick(answer, input) {
      const items = blockList.parse(answer).items;
      const ids = Array.isArray(input.blockIds) ? input.blockIds : [];
      const versions: string[] = [];
      for (const id of ids) {
        const block = items.find((item) => sameRecordId(item.blockId, id));
        if (block?.status !== "active") return null;
        versions.push(block.version);
      }
      return versions.length > 0 ? { expectedVersions: versions } : null;
    },
  },
  reviewedBy: "VAY-2559",
});
