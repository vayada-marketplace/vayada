import type { LinkedResource, ProductEntitlement, RequestContext } from "@vayada/backend-auth";
import { injectJson } from "@vayada/backend-test";
import {
  parseReplacePropertyPresentationMediaRequest,
  type HotelCatalogStep1ReadModel,
} from "@vayada/domain-hotels";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "./app.js";
import type { HotelCatalogStep1Repository } from "./domains/hotelCatalogStep1Repository.js";
import type { GuardedImage } from "./platform/guardedImageFetch.js";
import type { HotelPhotoImports } from "./routes/hotelCatalogStep1.js";

const propertyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const organizationId = "11111111-1111-4111-8111-111111111111";
const actorUserId = "22222222-2222-4222-8222-222222222222";
const existing = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const photo = (n: number) => `https://a0.muscache.com/im/pictures/${n}.jpg`;

describe("photo imports for a new hotel's setup (VAY-2726)", () => {
  let app: ReturnType<typeof buildApp> | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  function setUp(
    options: {
      gallery?: string[];
      fetchImage?: HotelPhotoImports["fetchImage"];
      createMedia?: HotelPhotoImports["createMedia"];
      replaceResult?: unknown;
      now?: () => number;
      importedSince?: (organizationId: string, since: Date) => Promise<number>;
      delegation?: unknown;
      assignments?: {
        mediaObjectId: string;
        role: "cover" | "gallery";
        altText: string;
        sortOrder: number;
      }[];
    } = {},
  ) {
    let next = 0;
    const fetchImage = vi.fn(
      options.fetchImage ??
        (async (): Promise<GuardedImage> => ({ ok: true, bytes: JPEG, contentType: "image/jpeg" })),
    );
    const createMedia = vi.fn(
      options.createMedia ??
        (async () => ({
          ok: true as const,
          mediaObjectId: `00000000-0000-4000-8000-00000000000${++next}`,
        })),
    );
    const replacePresentation = vi.fn(
      async () =>
        (options.replaceResult ?? {
          ok: true,
          response: {
            outcome: "updated",
            profileRevision: 8,
            logoAssignment: null,
            presentationAssignments: [],
          },
        }) as never,
    );
    const repository = {
      getState: vi.fn(async () => ({
        readModel: readModel(options.gallery ?? [existing]),
        presentationAssignments: options.assignments ?? [],
      })),
      prepare: vi.fn(),
      save: vi.fn(),
      completeFailure: vi.fn(),
      async close() {},
    } as unknown as HotelCatalogStep1Repository;
    app = buildApp({
      logger: false,
      hotelCatalogStep1: {
        repository,
        mediaCommands: { replacePresentation },
        photoImports: {
          fetchImage,
          createMedia,
          ...(options.now ? { now: options.now } : {}),
          ...(options.importedSince ? { importedSince: options.importedSince } : {}),
        },
      },
    });
    app.decorateRequest("authContext", null);
    app.addHook("onRequest", async (request) => {
      if (request.headers.authorization !== "Bearer valid-token") return;
      request.authContext = {
        actor: { internalUserId: actorUserId },
        selectedOrganization: { organizationId, kind: "hotel_group" },
        membership: {
          permissions: ["hotel_catalog.setup.manage"],
          propertyAccess: { mode: "all" },
        },
        linkedResources: [catalogLink(), pmsLink()],
        entitlements: [pmsEntitlement()],
        ...(options.delegation ? { delegation: options.delegation } : {}),
        audit: {
          requestId: "r",
          correlationId: "c",
          source: "api",
          receivedAt: "2026-12-18T10:00:00.000Z",
        },
      } as RequestContext;
    });
    const post = (payload: Record<string, unknown>, token = "Bearer valid-token") =>
      injectJson<Record<string, unknown>>(app!, {
        method: "POST",
        url: `/api/hotel-setup/properties/${propertyId}/photo-imports`,
        headers: { authorization: token },
        payload,
      });
    return { post, fetchImage, createMedia, replacePresentation };
  }

  it("adds the photos after the gallery and sets the cover, all in one media write", async () => {
    const { post, createMedia, replacePresentation } = setUp();
    const response = await post({
      expectedProfileRevision: 7,
      urls: [photo(1), photo(2), photo(3)],
      coverUrl: photo(2),
    });
    expect(response.statusCode).toBe(200);
    expect(createMedia.mock.calls.map(([, input]) => input.purpose)).toEqual([
      "property.gallery_image",
      "property.hero_image",
      "property.gallery_image",
    ]);
    expect(createMedia).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { internalUserId: actorUserId } }),
      expect.objectContaining({ propertyId, contentType: "image/jpeg", filename: "photo-1.jpg" }),
    );
    expect(response.body).toMatchObject({
      profileRevision: 8,
      media: {
        coverMediaObjectId: "00000000-0000-4000-8000-000000000002",
        galleryMediaObjectIds: [
          existing,
          "00000000-0000-4000-8000-000000000001",
          "00000000-0000-4000-8000-000000000003",
        ],
      },
    });
    expect(replacePresentation).toHaveBeenCalledTimes(1);
    const [command] = replacePresentation.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(command).toMatchObject({
      organizationId,
      propertyId,
      actorUserId,
      expectedProfileRevision: 7,
    });
    expect(command).not.toHaveProperty("authorityNarrowing");
    expect((command.assignments as { role: string }[]).map(({ role }) => role)).toEqual([
      "cover",
      "gallery",
      "gallery",
      "gallery",
    ]);
  });

  it("adds nothing when any address is refused, and names each refused one", async () => {
    const { post, createMedia, replacePresentation } = setUp({
      fetchImage: async (url) =>
        url === photo(2)
          ? {
              ok: false,
              code: "host_not_allowed",
              message: "Photos are taken only from a0.muscache.com.",
            }
          : { ok: true, bytes: JPEG, contentType: "image/jpeg" },
    });
    const response = await post({ expectedProfileRevision: 7, urls: [photo(1), photo(2)] });
    expect(response.statusCode).toBe(422);
    expect(response.body).toMatchObject({
      code: "photo_refused",
      refused: [{ url: photo(2), code: "host_not_allowed" }],
    });
    expect(createMedia).not.toHaveBeenCalled();
    expect(replacePresentation).not.toHaveBeenCalled();
  });

  it("adds nothing when the media pipeline refuses a photo", async () => {
    const { post, replacePresentation } = setUp({
      createMedia: async () => ({
        ok: false,
        code: "media_image_too_large",
        message: "Too many pixels.",
      }),
    });
    const response = await post({ expectedProfileRevision: 7, urls: [photo(1)] });
    expect(response.statusCode).toBe(422);
    expect(response.body).toMatchObject({
      refused: [{ url: photo(1), code: "media_image_too_large" }],
    });
    expect(replacePresentation).not.toHaveBeenCalled();
  });

  it("downloads nothing for a stale revision, a full gallery or a bad request", async () => {
    const stale = setUp();
    expect((await stale.post({ expectedProfileRevision: 6, urls: [photo(1)] })).body).toMatchObject(
      {
        code: "profile_revision_conflict",
        currentProfileRevision: 7,
      },
    );
    expect(stale.fetchImage).not.toHaveBeenCalled();
    await app!.close();

    const full = setUp({
      gallery: Array.from(
        { length: 24 },
        (_, i) => `ffffffff-ffff-4fff-8fff-${String(i).padStart(12, "0")}`,
      ),
    });
    const tooMany = await full.post({ expectedProfileRevision: 7, urls: [photo(1), photo(2)] });
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.body).toMatchObject({ code: "gallery_full" });
    // The cover doesn't take a gallery place.
    expect(
      (
        await full.post({
          expectedProfileRevision: 7,
          urls: [photo(1), photo(2)],
          coverUrl: photo(2),
        })
      ).statusCode,
    ).toBe(200);
    await app!.close();

    const bad = setUp();
    for (const body of [
      { expectedProfileRevision: 7, urls: [] },
      { expectedProfileRevision: 7, urls: [1, 2, 3, 4, 5, 6].map(photo) },
      { expectedProfileRevision: 7, urls: [photo(1), photo(1)] },
      { expectedProfileRevision: 7, urls: [photo(1)], coverUrl: photo(2) },
      { expectedProfileRevision: 7, urls: [photo(1)], extra: true },
    ]) {
      expect((await bad.post(body)).statusCode).toBe(422);
    }
    expect(bad.fetchImage).not.toHaveBeenCalled();
    expect(
      (await bad.post({ expectedProfileRevision: 7, urls: [photo(1)] }, "Bearer nope")).statusCode,
    ).toBe(401);
  });

  it("stops before a new photo once its time is up, and adds nothing", async () => {
    let clock = 0;
    const { post, createMedia, replacePresentation } = setUp({
      now: () => clock,
      createMedia: async () => {
        clock += 30_000;
        return { ok: true, mediaObjectId: "00000000-0000-4000-8000-000000000009" };
      },
    });
    const response = await post({
      expectedProfileRevision: 7,
      urls: [photo(1), photo(2), photo(3)],
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).toMatchObject({ code: "photo_import_too_slow" });
    expect(createMedia).toHaveBeenCalledTimes(2);
    expect(replacePresentation).not.toHaveBeenCalled();
  });

  it("refuses an AI request its limits don't allow before any download", async () => {
    const { post, fetchImage, replacePresentation } = setUp({ delegation: { access: "read" } });
    const response = await post({ expectedProfileRevision: 7, urls: [photo(1)] });
    expect(response.statusCode).toBe(404);
    expect(fetchImage).not.toHaveBeenCalled();
    expect(replacePresentation).not.toHaveBeenCalled();
    await app!.close();
    // Allowed: its limits go into the media write, which checks them again.
    const allowed = setUp({ delegation: { access: "change" } });
    expect((await allowed.post({ expectedProfileRevision: 7, urls: [photo(1)] })).statusCode).toBe(
      200,
    );
    expect((allowed.replacePresentation.mock.calls as unknown[][])[0]![0]).toMatchObject({
      authorityNarrowing: { access: "change", propertyIds: [propertyId] },
    });
  });

  it("keeps the alt text of the photos already there", async () => {
    const { post, replacePresentation } = setUp({
      assignments: [
        { mediaObjectId: existing, role: "gallery", altText: "The pool at dusk", sortOrder: 0 },
      ],
    });
    await post({ expectedProfileRevision: 7, urls: [photo(1)] });
    const [command] = replacePresentation.mock.calls[0] as unknown as [
      { assignments: { mediaObjectId: string; altText: string }[] },
    ];
    expect(command.assignments.map(({ altText }) => altText)).toEqual([
      "The pool at dusk",
      "Hotel Alpenrose gallery photo 2",
    ]);
  });

  it("counts the downloads in its time, and gives each only what is left", async () => {
    let clock = 0;
    const { post, fetchImage, createMedia } = setUp({
      now: () => clock,
      fetchImage: async () => {
        clock += 15_000;
        return { ok: true, bytes: JPEG, contentType: "image/jpeg" };
      },
    });
    const response = await post({
      expectedProfileRevision: 7,
      urls: [photo(1), photo(2), photo(3), photo(4)],
    });
    expect(response.statusCode).toBe(503);
    expect(fetchImage.mock.calls.map(([, timeoutMs]) => timeoutMs)).toEqual([
      15_000, 15_000, 10_000,
    ]);
    expect(createMedia).not.toHaveBeenCalled();
  });

  it("caps an account at 100 imported photos a day, and says what is left (VAY-2726)", async () => {
    let today = 97;
    const importedSince = vi.fn(async () => today);
    const { post, fetchImage } = setUp({ importedSince });
    const refused = await post({
      expectedProfileRevision: 7,
      urls: [photo(1), photo(2), photo(3), photo(4)],
    });
    expect(refused.statusCode).toBe(429);
    expect(refused.body).toMatchObject({
      code: "photo_import_daily_limit",
      message: /3 are left/,
    });
    expect(fetchImage).not.toHaveBeenCalled();
    expect((importedSince.mock.calls as unknown[][])[0]![0]).toBe(organizationId);
    today = 95;
    expect(
      (
        await post({
          expectedProfileRevision: 7,
          urls: [photo(1), photo(2), photo(3), photo(4), photo(5)],
        })
      ).statusCode,
    ).toBe(200);
  });

  it("answers the cover and gallery as they were, in the order the media write takes, for Undo", async () => {
    // Stored with a gap (a cover removed since): Undo's restore must still be a valid save.
    const { post } = setUp({
      assignments: [
        { mediaObjectId: existing, role: "gallery", altText: "The pool at dusk", sortOrder: 4 },
      ],
    });
    const response = await post({ expectedProfileRevision: 7, urls: [photo(1)] });
    expect(response.body.previous).toEqual([
      { mediaObjectId: existing, role: "gallery", altText: "The pool at dusk", sortOrder: 0 },
    ]);
    expect(
      parseReplacePropertyPresentationMediaRequest({
        expectedProfileRevision: 8,
        assignments: response.body.previous,
      }),
    ).not.toBeNull();
  });

  it("passes on the media write's own refusal", async () => {
    const { post } = setUp({
      replaceResult: {
        ok: false,
        error: { code: "profile_revision_conflict", currentRevision: 9 },
      },
    });
    const response = await post({ expectedProfileRevision: 7, urls: [photo(1)] });
    expect(response.statusCode).toBe(409);
    expect(response.body).toMatchObject({ code: "profile_revision_conflict" });
  });
});

function readModel(gallery: string[]): HotelCatalogStep1ReadModel {
  return {
    contractVersion: "hotel-catalog-step1.v1",
    propertyId,
    displayName: "Hotel Alpenrose",
    profileRevision: 7,
    supportedLocales: ["en"],
    profile: {
      locale: "en",
      shortDescription: null,
      publicSlug: "hotel-alpenrose",
      amenities: { reviewed: false, keys: [] },
      media: { coverMediaObjectId: null, galleryMediaObjectIds: gallery },
    },
    baseRevisions: {
      "hotel_catalog.profile": "profile:7",
      "hotel_catalog.media": "profile:7",
      "hotel_catalog.amenities": "profile:7",
    },
  } as HotelCatalogStep1ReadModel;
}

function catalogLink(): LinkedResource {
  return {
    product: "hotel_catalog",
    resourceType: "property",
    resourceId: propertyId,
    relationship: "owner",
    status: "active",
  };
}
function pmsLink(): LinkedResource {
  return {
    product: "pms",
    resourceType: "pms_property",
    resourceId: propertyId,
    relationship: "operator",
    status: "active",
  };
}
function pmsEntitlement(): ProductEntitlement {
  return {
    product: "pms",
    key: "property-management",
    status: "active",
    resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
  };
}
