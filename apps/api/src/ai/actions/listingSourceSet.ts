// VAY-2729 (AI onboarding from an Airbnb link, VAY-2721; decision 8 of 2026-12-18; coordinator
// 2026-12-20: through this tool, not a connect-page field): the AI app records which Airbnb listing
// a new hotel is set up from, before it imports anything. A listing already set up in vayada (any
// account) is refused, so the same listing can't set up a second hotel. Undo puts back the listing
// before (or none). Only while the booking page was never published (setupOnly).
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const REVISION = z.number().int().min(0).max(2_147_483_646);
const LISTING_ROUTE = "GET /api/hotel-setup/properties/:propertyId/listing-source";

/** The listing-source revision in GET .../listing-source; null when the answer isn't one. */
export function listingSourceRevisionOf(answer: unknown): number | null {
  const read = z.object({ revision: z.number().int().min(0) }).safeParse(answer);
  return read.success ? read.data.revision : null;
}

export const listingSourceSet = defineChangeAction({
  name: "listing_source_set",
  version: 1,
  description:
    "Records the Airbnb listing a new hotel is set up from: listingUrl is the listing's address " +
    "the person gave you (https://www.airbnb.com/rooms/12345678, any Airbnb country site). Call " +
    "it first, before importing anything from the listing. A listing already set up in vayada " +
    "(by any account) is refused: then stop and tell the person, and import nothing. Only while " +
    "the booking page isn't live.",
  route: "PUT /api/hotel-setup/properties/:propertyId/listing-source",
  body: z.strictObject({
    listingUrl: z.url().max(2048),
    expectedRevision: REVISION,
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision"],
  currentState: {
    route: LISTING_ROUTE,
    pick(answer) {
      const revision = listingSourceRevisionOf(answer);
      return revision === null ? null : { expectedRevision: revision };
    },
  },
  setupOnly: true,
  authoritySites: ["property_listing_source_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "hotel_catalog.setup.manage",
  output: z.object({
    revision: z.number(),
    replayed: z.boolean(),
    listingId: z.string().nullable(),
    /** The listing before (Undo puts it back). */
    previousListingId: z.string().nullable(),
  }),
  surfaces: ["mcp"],
  reviewedBy: "VAY-2729",
});

/**
 * The Undo of a recorded listing: puts back the listing before (or none), only while nobody changed
 * it since (the revision the change left). Only Undo makes this change.
 */
export const listingSourceRestore = defineChangeAction({
  name: "listing_source_restore",
  version: 1,
  description:
    "Puts a new hotel's recorded Airbnb listing back as it was before an AI change. Only Undo " +
    "makes this change.",
  route: "PUT /api/hotel-setup/properties/:propertyId/listing-source/restore",
  body: z.strictObject({
    expectedRevision: REVISION,
    listingId: z
      .string()
      .regex(/^[1-9][0-9]{0,24}$/)
      .nullable(),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedRevision"],
  currentState: {
    route: LISTING_ROUTE,
    pick(answer, input) {
      const revision = listingSourceRevisionOf(answer);
      // Only from the revision the change left: a listing changed since stays.
      return revision !== null && revision === input.expectedRevision
        ? { expectedRevision: revision }
        : null;
    },
  },
  setupOnly: true,
  authoritySites: ["property_listing_source_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "hotel_catalog.setup.manage",
  output: z.object({ revision: z.number(), listingId: z.string().nullable() }),
  surfaces: [],
  reviewedBy: "VAY-2729",
});
