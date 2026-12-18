// VAY-2725 (AI onboarding from an Airbnb link, VAY-2721): a new hotel's summary and amenities,
// as the AI app writes them from the hotel's own listing. One save of setup's "Present your
// hotel" step: the 50-500 summary guests see on the booking page, and the amenity keys. The
// photos and the page language stay as they are (vayada reads them when the AI asks); photos
// have their own tool. Only while the booking page was never published (setupOnly): a live
// hotel changes its text in vayada.
import {
  HOTEL_CATALOG_AMENITIES,
  HOTEL_CATALOG_STEP1_SUMMARY_MAX_LENGTH,
  HOTEL_CATALOG_STEP1_SUMMARY_MIN_LENGTH,
  type HotelCatalogAmenityKey,
} from "@vayada/domain-hotels";
import { z } from "zod";

import { defineChangeAction } from "./defineChangeAction.js";

const AMENITY_KEYS = Object.keys(HOTEL_CATALOG_AMENITIES) as [
  HotelCatalogAmenityKey,
  ...HotelCatalogAmenityKey[],
];
const amenityKey = z.enum(AMENITY_KEYS);
const media = z.object({
  coverMediaObjectId: z.string().nullable(),
  galleryMediaObjectIds: z.array(z.string()),
});

/** The step as GET and PUT .../steps/present-hotel return it. */
export const presentHotelStep = z.object({
  profileRevision: z.number(),
  profile: z.object({
    locale: z.string(),
    shortDescription: z.string().nullable(),
    amenities: z.object({ keys: z.array(z.string()) }),
    media,
  }),
});

const amenityList = AMENITY_KEYS.join(", ");

export const propertyPresentationSet = defineChangeAction({
  name: "property_presentation_set",
  version: 1,
  description:
    "Sets a new hotel's summary and amenities (setup's 'Present your hotel' step). " +
    "`shortDescription`: the text guests read on the booking page, " +
    `${HOTEL_CATALOG_STEP1_SUMMARY_MIN_LENGTH}-${HOTEL_CATALOG_STEP1_SUMMARY_MAX_LENGTH} ` +
    "characters, in your own words from the hotel's own listing or what it told you. " +
    "`amenities.keys`: every amenity it has, only from this list (map the listing's names; " +
    `leave out what has no match): ${amenityList}. ` +
    "Both are replaced: send the current ones you keep. Photos stay as they are. Only while " +
    "the booking page was never published; a live hotel changes this in vayada.",
  route: "PUT /api/hotel-setup/properties/:propertyId/steps/present-hotel",
  body: z.strictObject({
    expectedProfileRevision: z.number().int().min(1).max(2147483646),
    locale: z.string(),
    shortDescription: z
      .string()
      .trim()
      .min(HOTEL_CATALOG_STEP1_SUMMARY_MIN_LENGTH)
      .max(HOTEL_CATALOG_STEP1_SUMMARY_MAX_LENGTH),
    amenities: z.strictObject({
      reviewed: z.literal(true),
      keys: z.array(amenityKey).max(AMENITY_KEYS.length),
    }),
    media: z.strictObject({
      coverMediaObjectId: z.uuid().nullable(),
      galleryMediaObjectIds: z.array(z.uuid()).max(25),
    }),
  }),
  idempotency: { in: "header" },
  // The revision makes a person's save meanwhile refuse the change; the page language and the
  // photos are carried as they are, so the AI's save never changes them.
  preconditions: ["expectedProfileRevision", "locale", "media"],
  currentState: {
    route: "GET /api/hotel-setup/properties/:propertyId/steps/present-hotel",
    pick(answer) {
      const step = presentHotelStep.parse(answer);
      return {
        expectedProfileRevision: step.profileRevision,
        locale: step.profile.locale,
        media: step.profile.media,
      };
    },
  },
  setupOnly: true,
  authoritySites: ["hotel_catalog_setup_scope"],
  group: "ask",
  groupAfterUndo: "do",
  permission: "hotel_catalog.setup.manage",
  output: z.object({
    propertyId: z.string(),
    profileRevision: z.number(),
    profile: z.object({
      locale: z.string(),
      shortDescription: z.string().nullable(),
      amenities: z.object({ keys: z.array(z.string()) }),
      media,
    }),
    outcome: z.enum(["updated", "idempotent_replay"]),
  }),
  surfaces: ["mcp"],
  contractVersion: "hotel-catalog-step1.v1",
  reviewedBy: "VAY-2725",
});
