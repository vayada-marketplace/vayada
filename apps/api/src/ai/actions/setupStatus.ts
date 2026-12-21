// VAY-2724 (AI onboarding from an Airbnb link, VAY-2721): what a hotel's setup still needs before
// its booking page can go live, for an AI app filling in a new hotel. It reads the booking page's
// publication review, the same checks Publish runs, and lists each missing step in the words the
// hotel sees in vayada (the review's own messages). Nothing about guests, bookings or money.
import { z } from "zod";

import { defineComposedAction } from "./defineComposedAction.js";
import { defineRouteAction } from "./defineRouteAction.js";

const blocker = z.object({
  code: z.string(),
  message: z.string(),
  kind: z.string(),
  owningStepId: z.string(),
});

/** The publication review, cut to what is live and what blocks the next Publish. */
export const bookingPublicationReviewRead = defineRouteAction({
  name: "booking_publication_review_read",
  version: 1,
  description: "Internal: whether the booking page is live, and the setup checks for Publish.",
  route: "GET /api/hotel-setup/properties/:propertyId/publications/booking",
  output: z.object({
    activeContentRevisionId: z.string().nullable(),
    /** "waiting_for_switch": guests can't open a published page here yet (not production). */
    publicSite: z.enum(["serving", "waiting_for_switch"]),
    latestOperation: z.object({ status: z.string() }).nullable(),
    readiness: z.object({
      outcome: z.string(),
      status: z.string(),
      groups: z
        .array(
          z.object({
            groupId: z.string(),
            status: z.string(),
            steps: z.array(
              z.object({
                owningStepId: z.string(),
                status: z.string(),
                entities: z.array(z.object({ blockers: z.array(blocker) })),
              }),
            ),
          }),
        )
        .optional(),
    }),
  }),
  permission: "booking.settings.manage",
  tier: "R1",
  surfaces: [],
  internal: true,
  contractVersion: "booking-publication-review.v1",
  mcpReviewedFields: {
    "readiness.groups[].steps[].entities[].blockers[].message":
      "vayada's own setup wording for the hotel (booking launch blocker messages), never guest text",
  },
  reviewedBy: "VAY-2724",
});

type Review = z.infer<typeof bookingPublicationReviewRead.output>;

/** VAY-2742: which photos the hotel's cover and gallery have. */
export const hotelPhotosRead = defineRouteAction({
  name: "hotel_photos_read",
  version: 1,
  description: "Internal: the photos in the hotel's cover and gallery, as ids.",
  route: "GET /api/hotel-setup/properties/:propertyId/steps/present-hotel",
  output: z.object({
    profile: z.object({
      media: z.object({
        coverMediaObjectId: z.string().nullable(),
        galleryMediaObjectIds: z.array(z.string()),
      }),
    }),
  }),
  permission: "hotel_catalog.setup.manage",
  tier: "R1",
  surfaces: [],
  internal: true,
  reviewedBy: "VAY-2742",
});

/** VAY-2742: which photos each active room type has; a blocker says when they couldn't be read. */
export const roomPhotosRead = defineRouteAction({
  name: "room_photos_read",
  version: 1,
  description: "Internal: each active room type's name and its photos, as ids.",
  route: "GET /api/pms/properties/:propertyId/room-publication-snapshot",
  output: z.object({
    rooms: z.array(
      z.object({
        roomTypeId: z.string(),
        facts: z.object({ name: z.string() }),
        media: z.array(z.object({ mediaObjectId: z.string() })),
      }),
    ),
    blockers: z.array(
      z.object({ code: z.string(), affectedEntity: z.object({ entityId: z.string() }) }),
    ),
  }),
  permission: "pms.rooms_rates.read",
  tier: "R1",
  surfaces: [],
  internal: true,
  mcpReviewedFields: {
    "rooms[].facts.name":
      "a room type's name, written by the hotel for its booking page, not guest data",
  },
  reviewedBy: "VAY-2742",
});

type SetupWarning = {
  code: "hotel_photos_missing" | "room_photos_missing";
  message: string;
  roomTypeId: string | null;
};

/** The hotel's warning, when it has neither a cover nor a gallery photo. */
export function hotelPhotoWarnings(answer: z.infer<typeof hotelPhotosRead.output>): SetupWarning[] {
  const { coverMediaObjectId, galleryMediaObjectIds } = answer.profile.media;
  if (coverMediaObjectId !== null || galleryMediaObjectIds.length > 0) return [];
  return [
    {
      code: "hotel_photos_missing",
      message: "The hotel has no photos for guests yet.",
      roomTypeId: null,
    },
  ];
}

/** One warning per room type without photos. `checked` false: some room's couldn't be read. */
export function roomPhotoWarnings(answer: z.infer<typeof roomPhotosRead.output>): {
  checked: boolean;
  warnings: SetupWarning[];
} {
  const unread = new Set(
    answer.blockers
      .filter(({ code }) => code === "room_media_unavailable")
      .map(({ affectedEntity }) => affectedEntity.entityId),
  );
  return {
    checked: unread.size === 0,
    warnings: answer.rooms
      .filter((room) => room.media.length === 0 && !unread.has(room.roomTypeId))
      .map((room) => ({
        code: "room_photos_missing",
        message: `The room type "${room.facts.name}" has no photos for guests yet.`,
        roomTypeId: room.roomTypeId,
      })),
  };
}

/** Each missing step once, in the review's order: the same code can block several rooms. */
export function missingSteps(review: Review) {
  const seen = new Set<string>();
  const missing: { step: string; code: string; message: string; waiting: boolean }[] = [];
  for (const group of review.readiness.groups ?? [])
    for (const step of group.steps)
      for (const entity of step.entities)
        for (const item of entity.blockers) {
          // vayada's own failure, not a step: the answer says to check again (`checked` false).
          if (item.kind === "system_error") continue;
          const key = `${item.code}\u0000${item.message}`;
          if (seen.has(key)) continue;
          seen.add(key);
          missing.push({
            step: item.owningStepId,
            code: item.code,
            message: item.message,
            // Not the hotel's to fix: photos processing, a payment provider still checking.
            waiting: item.kind === "external_pending",
          });
        }
  return missing;
}

export const setupStatusGet = defineComposedAction({
  name: "setup_status_get",
  // 2: `photosChecked` and `warnings` (VAY-2742).
  version: 2,
  description:
    "Says what one property's setup still needs before its booking page can go live, as the " +
    "checks behind Publish in vayada see it now: `ready` is true when nothing blocks publishing, " +
    "`live` is true when a version of the booking page is online. `missing` lists each open " +
    "step once with the hotel's own wording (`message`), its setup step and a code; `waiting` " +
    "is true for a step nobody needs to act on (e.g. photos still processing). `checked` is " +
    "false when vayada couldn't run the checks right now: try again in a minute. `warnings` " +
    "don't block publishing: before the first publish, they name the hotel and each room type " +
    "without photos. Tell the person and ask for photos. `photosChecked` is false when vayada " +
    "couldn't check all photos (say so), null once published (not checked). Call it after filling in a new hotel to see what is left, and " +
    "before booking_page_publish.",
  input: { propertyId: z.uuid() },
  uses: [bookingPublicationReviewRead, hotelPhotosRead, roomPhotosRead],
  permission: "booking.settings.manage",
  output: z.object({
    propertyId: z.string(),
    checked: z.boolean(),
    ready: z.boolean(),
    live: z.boolean(),
    publishing: z.boolean(),
    missing: z.array(
      z.object({
        step: z.string(),
        code: z.string(),
        message: z.string(),
        waiting: z.boolean(),
      }),
    ),
    photosChecked: z.boolean().nullable(),
    warnings: z.array(
      z.object({
        code: z.enum(["hotel_photos_missing", "room_photos_missing"]),
        message: z.string(),
        roomTypeId: z.string().nullable(),
      }),
    ),
  }),
  tier: "R1",
  surfaces: ["mcp", "in_app"],
  reviewedBy: "VAY-2724",
  mcpReviewedFields: {
    "missing[].message":
      "vayada's own setup wording for the hotel (booking launch blocker messages), never guest text",
    "warnings[].message":
      "vayada's own words with a room type's name, written by the hotel for its booking page",
  },
  async run(input, read) {
    const propertyId = input.propertyId as string;
    const answer = await read(bookingPublicationReviewRead, { propertyId });
    if (!answer.ok) return answer;
    const review = answer.data as Review;
    // "error": a check failed on vayada's side, so the list may be incomplete.
    const checked = review.readiness.outcome === "evaluated" && review.readiness.status !== "error";
    // VAY-2742: only before the first publish. A photo read that fails never hides the rest.
    let photosChecked: boolean | null = null;
    const warnings: SetupWarning[] = [];
    if (review.activeContentRevisionId === null) {
      const hotel = await read(hotelPhotosRead, { propertyId });
      if (hotel.ok)
        warnings.push(...hotelPhotoWarnings(hotel.data as z.infer<typeof hotelPhotosRead.output>));
      const rooms = await read(roomPhotosRead, { propertyId });
      const inRooms = rooms.ok
        ? roomPhotoWarnings(rooms.data as z.infer<typeof roomPhotosRead.output>)
        : { checked: false, warnings: [] };
      warnings.push(...inRooms.warnings);
      photosChecked = hotel.ok && inRooms.checked;
    }
    return {
      ok: true,
      data: {
        propertyId,
        checked,
        ready: checked && review.readiness.status === "ready",
        live: review.activeContentRevisionId !== null && review.publicSite === "serving",
        publishing: ["pending", "unknown"].includes(review.latestOperation?.status ?? ""),
        missing: checked ? missingSteps(review) : [],
        photosChecked,
        warnings,
      },
    };
  },
});
