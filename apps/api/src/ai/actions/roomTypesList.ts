// VAY-2736 (AI onboarding from an Airbnb link, VAY-2721): a property's room types with their ids.
// The setup tools need a room type's id right after room_type_create, and rooms_list can't give it:
// it lists single rooms, and only the ones the hotel confirmed the name of. No prices, no photos.
import { z } from "zod";

import { defineRouteAction } from "./defineRouteAction.js";

export const roomTypesList = defineRouteAction({
  name: "room_types_list",
  version: 1,
  description:
    "Lists the active room types of one property (the kinds of room guests book): each one's " +
    "`roomTypeId`, name and how many rooms it has. A room type is here as soon as it was added, " +
    "also in a new hotel and before it has rooms or prices. Use it for the roomTypeId other " +
    "tools ask for; rooms_list has the single rooms. Use properties_list first to get the " +
    "property id.",
  route: "GET /api/pms/properties/:propertyId/room-types",
  output: z.object({
    propertyId: z.string(),
    items: z.array(
      z.object({
        roomTypeId: z.string(),
        name: z.string(),
        roomCount: z.number(),
      }),
    ),
  }),
  permission: "pms.rooms_rates.read",
  tier: "R1",
  surfaces: ["mcp"],
  contractVersion: "pms-operations.v1",
  mcpReviewedFields: {
    "items[].name": "a room type's name, written by the hotel for its booking page, not guest data",
  },
  reviewedBy: "VAY-2736",
});
