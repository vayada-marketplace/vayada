// VAY-2726 (AI onboarding from an Airbnb link, VAY-2721): a new hotel's photos, from the photo
// addresses on the hotel's own listing. vayada downloads each one itself (Airbnb's photo host
// only), makes its sizes and adds it after the gallery, or as the cover. At most 5 a call (each
// is sized at once), 25 in the gallery. Only while the booking page was never published
// (setupOnly). Undo puts the cover and gallery back as they were (propertyMediaPresentationRestore).
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const media = z.object({
  coverMediaObjectId: z.string().nullable(),
  galleryMediaObjectIds: z.array(z.string()),
});

export const propertyPhotosImport = defineChangeAction({
  name: "property_photos_import",
  version: 1,
  description:
    "Adds photos to a new hotel's gallery from their addresses on the hotel's own Airbnb " +
    "listing (https://a0.muscache.com/... image addresses only; vayada downloads them). 1 to 5 " +
    "`urls` a call, JPEG, PNG or WebP, at most 10 MB each; call again for more (25 in the " +
    "gallery). `coverUrl`: one of them, as the booking page's cover photo instead. If any " +
    "address is refused, none is added, and each refused one is named. Undo takes back only " +
    "the latest import, until anything else is saved in the hotel's setup. Only while the " +
    "booking page isn't live; a live hotel changes its photos in vayada.",
  route: "POST /api/hotel-setup/properties/:propertyId/photo-imports",
  body: z.strictObject({
    expectedProfileRevision: z.number().int().min(1).max(2147483646),
    urls: z.array(z.url().max(2048)).min(1).max(5),
    coverUrl: z.url().max(2048).optional(),
  }),
  idempotency: { in: "header" },
  // A person's save meanwhile refuses the change.
  preconditions: ["expectedProfileRevision"],
  currentState: {
    route: "GET /api/hotel-setup/properties/:propertyId/steps/present-hotel",
    pick(answer) {
      const step = z.object({ profileRevision: z.number() }).parse(answer);
      return { expectedProfileRevision: step.profileRevision };
    },
  },
  setupOnly: true,
  authoritySites: ["property_media_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "hotel_catalog.setup.manage",
  output: z.object({
    propertyId: z.string(),
    profileRevision: z.number(),
    media,
    imported: z.array(
      z.object({
        url: z.string(),
        mediaObjectId: z.string(),
        role: z.enum(["cover", "gallery"]),
      }),
    ),
    /** The cover and gallery before (Undo puts them back). */
    previous: z.array(
      z.object({
        mediaObjectId: z.string(),
        role: z.enum(["cover", "gallery"]),
        altText: z.string().nullable(),
        sortOrder: z.number(),
      }),
    ),
  }),
  mcpReviewedFields: {
    "previous[].altText":
      "a hotel photo's alt text, written by the hotel or vayada for the booking page, not guest data",
  },
  surfaces: ["mcp"],
  reviewedBy: "VAY-2726",
});

/**
 * The Undo of a photo import (VAY-2726): puts the cover and gallery back as they were before it,
 * only while nobody changed them since (the profile revision the import left). Only Undo makes
 * this change; no AI is offered it.
 */
export const propertyMediaPresentationRestore = defineChangeAction({
  name: "property_media_presentation_restore",
  version: 1,
  description:
    "Puts a hotel's cover and gallery back as they were before an AI photo import. Only Undo " +
    "makes this change.",
  route: "PUT /api/hotel-setup/properties/:propertyId/media/presentation",
  body: z.strictObject({
    expectedProfileRevision: z.number().int().min(1).max(2147483646),
    assignments: z
      .array(
        z.strictObject({
          mediaObjectId: z.uuid(),
          role: z.enum(["cover", "gallery"]),
          altText: z.string().max(500).nullable(),
          sortOrder: z.number().int().min(0).max(26),
        }),
      )
      .max(26),
  }),
  idempotency: { in: "header" },
  preconditions: ["expectedProfileRevision"],
  currentState: {
    route: "GET /api/hotel-setup/properties/:propertyId/steps/present-hotel",
    pick(answer, input) {
      const step = z.object({ profileRevision: z.number() }).parse(answer);
      // Only from the revision the import left: anything saved since stays.
      return step.profileRevision === input.expectedProfileRevision
        ? { expectedProfileRevision: step.profileRevision }
        : null;
    },
  },
  setupOnly: true,
  authoritySites: ["property_media_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "hotel_catalog.setup.manage",
  output: z.object({
    outcome: z.enum(["updated", "idempotent_replay"]),
    profileRevision: z.number(),
  }),
  surfaces: [],
  reviewedBy: "VAY-2726",
});
