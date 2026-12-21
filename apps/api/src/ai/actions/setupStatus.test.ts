import { describe, expect, it } from "vitest";

import type { BaseRead } from "./defineComposedAction.js";
import { hotelPhotosRead, missingSteps, roomPhotosRead, setupStatusGet } from "./setupStatus.js";

const blocker = (code: string, kind = "user_fixable", owningStepId = "rooms") => ({
  code,
  kind,
  owningStepId,
  message: `${code} message`,
});

describe("setup_status_get lists what a new hotel still needs (VAY-2724)", () => {
  it("lists each missing step once, in order, and marks the ones nobody acts on", () => {
    const review = {
      activeContentRevisionId: null,
      publicSite: "serving" as const,
      latestOperation: null,
      readiness: {
        outcome: "evaluated",
        status: "blocked",
        groups: [
          {
            groupId: "rooms_rates",
            status: "blocked",
            steps: [
              {
                owningStepId: "rooms",
                status: "blocked",
                entities: [
                  {
                    blockers: [
                      blocker("room_photo_required"),
                      // vayada's own failure is not a step for the hotel: left out.
                      blocker("pricing_snapshot_unavailable", "system_error"),
                    ],
                  },
                  {
                    blockers: [
                      blocker("room_photo_required"),
                      blocker("pricing_rates_placeholder"),
                    ],
                  },
                ],
              },
            ],
          },
          {
            groupId: "present_hotel",
            status: "pending",
            steps: [
              {
                owningStepId: "present_hotel",
                status: "pending",
                entities: [
                  {
                    blockers: [
                      blocker("hotel_public_media_processing", "external_pending", "present_hotel"),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    expect(missingSteps(review)).toEqual([
      {
        step: "rooms",
        code: "room_photo_required",
        message: "room_photo_required message",
        waiting: false,
      },
      {
        step: "rooms",
        code: "pricing_rates_placeholder",
        message: "pricing_rates_placeholder message",
        waiting: false,
      },
      {
        step: "present_hotel",
        code: "hotel_public_media_processing",
        message: "hotel_public_media_processing message",
        waiting: true,
      },
    ]);
  });

  it("has nothing to list when the checks have no groups", () => {
    expect(
      missingSteps({
        activeContentRevisionId: "r1",
        publicSite: "serving",
        latestOperation: null,
        readiness: { outcome: "unavailable", status: "unknown" },
      }),
    ).toEqual([]);
  });
});

describe("setup_status_get warns about missing photos (VAY-2742)", () => {
  const POOL = "eeeeeeee-0000-4000-8000-0000000000a1";
  const GARDEN = "eeeeeeee-0000-4000-8000-0000000000a2";
  const hotelWith = (cover: string | null, gallery: string[] = []) => ({
    profile: { media: { coverMediaObjectId: cover, galleryMediaObjectIds: gallery } },
  });
  const room = (roomTypeId: string, name: string, photos: string[] = []) => ({
    roomTypeId,
    facts: { name },
    media: photos.map((mediaObjectId) => ({ mediaObjectId })),
  });
  const refused = { ok: false as const, error: { code: "not_allowed", message: "no" } };

  /** The status of a hotel that is ready to publish, and which reads it took. */
  async function status(parts: { hotel?: unknown; rooms?: unknown; published?: boolean }) {
    const reads: string[] = [];
    const read: BaseRead = async (action) => {
      reads.push(action.name);
      if (action === hotelPhotosRead)
        return parts.hotel ? { ok: true, data: parts.hotel } : refused;
      if (action === roomPhotosRead) return parts.rooms ? { ok: true, data: parts.rooms } : refused;
      return {
        ok: true,
        data: {
          activeContentRevisionId: parts.published ? "r1" : null,
          publicSite: "serving",
          latestOperation: null,
          readiness: { outcome: "evaluated", status: "ready", groups: [] },
        },
      };
    };
    const answer = await setupStatusGet.run({ propertyId: "p" }, read);
    if (!answer.ok) throw new Error(answer.error.message);
    return { ...setupStatusGet.output.parse(answer.data), reads };
  }

  it("names the hotel and each room type without photos, and stays ready", async () => {
    expect(
      await status({
        hotel: hotelWith(null),
        rooms: { rooms: [room(POOL, "Pool Villa", ["m1"]), room(GARDEN, "Garden")], blockers: [] },
      }),
    ).toMatchObject({
      ready: true,
      missing: [],
      photosChecked: true,
      warnings: [
        {
          code: "hotel_photos_missing",
          message: "The hotel has no photos for guests yet.",
          roomTypeId: null,
        },
        {
          code: "room_photos_missing",
          message: 'The room type "Garden" has no photos for guests yet.',
          roomTypeId: GARDEN,
        },
      ],
    });
  });

  it("has no warning with a cover or a gallery photo and photos in every room", async () => {
    const rooms = { rooms: [room(POOL, "Pool Villa", ["m1"])], blockers: [] };
    for (const hotel of [hotelWith("m2"), hotelWith(null, ["m3"])])
      expect(await status({ hotel, rooms })).toMatchObject({ photosChecked: true, warnings: [] });
  });

  it("says when photos couldn't be read, never that there are none", async () => {
    const unread = {
      rooms: [room(POOL, "Pool Villa"), room(GARDEN, "Garden")],
      blockers: [
        { code: "room_media_unavailable", affectedEntity: { entityId: POOL } },
        { code: "room_units_required", affectedEntity: { entityId: GARDEN } },
      ],
    };
    expect(await status({ hotel: hotelWith("m2"), rooms: unread })).toMatchObject({
      photosChecked: false,
      warnings: [{ code: "room_photos_missing", roomTypeId: GARDEN }],
    });
    // A read that fails hides neither the status nor the other warnings.
    expect(await status({ hotel: hotelWith(null) })).toMatchObject({
      ready: true,
      photosChecked: false,
      warnings: [{ code: "hotel_photos_missing" }],
    });
    expect(await status({ rooms: unread })).toMatchObject({ ready: true, photosChecked: false });
  });

  it("doesn't look at the photos of a hotel that was published", async () => {
    expect(await status({ hotel: hotelWith(null), published: true })).toMatchObject({
      reads: ["booking_publication_review_read"],
      live: true,
      photosChecked: null,
      warnings: [],
    });
  });
});
