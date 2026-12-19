import type { RequestContext } from "@vayada/backend-auth";
import { injectJson } from "@vayada/backend-test";
import {
  PMS_ROOM_PUBLICATION_CONTRACT_VERSION,
  type AssignRoomTypeMediaCommand,
  type AssignRoomTypeMediaResult,
} from "@vayada/domain-pms";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RoomTypeMediaState } from "./domains/pmsRoomPublicationCommandRepository.js";
import type { GuardedImage } from "./platform/guardedImageFetch.js";
import {
  registerPmsRoomPublicationRoutes,
  type RoomPhotoImports,
} from "./routes/pmsRoomPublication.js";

const propertyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const roomTypeId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const organizationId = "11111111-1111-4111-8111-111111111111";
const actorUserId = "22222222-2222-4222-8222-222222222222";
const existing = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const photo = (n: number) => `https://a0.muscache.com/im/pictures/${n}.jpg`;
const NOW = "2026-12-19T10:00:00.000Z";

describe("photo imports for a new hotel's room type (VAY-2727)", () => {
  let app: ReturnType<typeof Fastify> | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  async function setUp(
    options: {
      current?: RoomTypeMediaState | null;
      fetchImage?: RoomPhotoImports["fetchImage"];
      createMedia?: RoomPhotoImports["createMedia"];
      mediaResult?: AssignRoomTypeMediaResult;
      now?: () => number;
      importedSince?: (organizationId: string, since: Date) => Promise<number>;
      delegation?: unknown;
      permissions?: string[];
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
    const commands: AssignRoomTypeMediaCommand[] = [];
    const assignRoomTypeMedia = vi.fn(async (command: AssignRoomTypeMediaCommand) => {
      commands.push(command);
      return (
        options.mediaResult ?? {
          ok: true as const,
          response: {
            contractVersion: PMS_ROOM_PUBLICATION_CONTRACT_VERSION,
            outcome: "assigned" as const,
            propertyId,
            roomTypeId,
            roomMediaRevision: command.expectedRoomMediaRevision + 1,
            assignments: command.assignments,
            acceptedAt: NOW,
          },
        }
      );
    });
    const current =
      options.current === undefined
        ? {
            roomMediaRevision: 3,
            assignments: [{ mediaObjectId: existing, altText: "Garden view", sortOrder: 0 }],
            legacyPhotos: false,
            maxPhotos: 20,
          }
        : options.current;
    app = Fastify({ logger: false });
    app.decorateRequest("authContext", null);
    app.addHook(
      "onRequest",
      async (request: { headers: Record<string, unknown>; authContext?: unknown }) => {
        if (request.headers.authorization !== "Bearer valid-token") return;
        request.authContext = {
          actor: { internalUserId: actorUserId },
          selectedOrganization: { organizationId, kind: "hotel_group" },
          membership: {
            permissions: options.permissions ?? ["pms.rooms_rates.manage", "pms.rooms_rates.read"],
            propertyAccess: { mode: "all" },
          },
          linkedResources: [
            // An AI request's properties are the account's hotels (delegatedPropertyIds).
            {
              product: "hotel_catalog",
              resourceType: "property",
              resourceId: propertyId,
              relationship: "owner",
              status: "active",
            },
            {
              product: "pms",
              resourceType: "pms_property",
              resourceId: propertyId,
              relationship: "operator",
              status: "active",
            },
          ],
          entitlements: [
            {
              product: "pms",
              key: "property-management",
              status: "active",
              resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
            },
          ],
          ...(options.delegation ? { delegation: options.delegation } : {}),
          audit: { requestId: "r", correlationId: "c", source: "api", receivedAt: NOW },
        } as RequestContext;
      },
    );
    await app.register(registerPmsRoomPublicationRoutes, {
      mediaCommandPort: { assignRoomTypeMedia } as never,
      amenitiesCommandPort: {} as never,
      snapshotPort: {} as never,
      photoImports: {
        fetchImage,
        createMedia,
        mediaReadPort: { readRoomTypeMedia: vi.fn(async () => current) },
        ...(options.now ? { now: options.now } : {}),
        ...(options.importedSince ? { importedSince: options.importedSince } : {}),
      },
    });
    const post = (payload: Record<string, unknown>, key?: string) =>
      injectJson<Record<string, unknown>>(app!, {
        method: "POST",
        url: `/properties/${propertyId}/room-types/${roomTypeId}/photo-imports`,
        headers: {
          authorization: "Bearer valid-token",
          ...(key ? { "idempotency-key": key } : {}),
        },
        payload,
      });
    return { post, fetchImage, createMedia, assignRoomTypeMedia, commands };
  }

  it("adds the photos after the room's own, which keep their alt text, in one media write", async () => {
    const { post, createMedia, commands } = await setUp();
    const response = await post({ expectedRoomMediaRevision: 3, urls: [photo(1), photo(2)] });
    expect(response.statusCode).toBe(200);
    expect(createMedia).toHaveBeenCalledTimes(2);
    expect(createMedia.mock.calls[0]![1]).toMatchObject({
      purpose: "pms.room_type.media",
      propertyId,
      roomTypeId,
      contentType: "image/jpeg",
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      propertyId,
      roomTypeId,
      expectedRoomMediaRevision: 3,
      assignments: [
        { mediaObjectId: existing, altText: "Garden view", sortOrder: 0 },
        { mediaObjectId: "00000000-0000-4000-8000-000000000001", altText: null, sortOrder: 1 },
        { mediaObjectId: "00000000-0000-4000-8000-000000000002", altText: null, sortOrder: 2 },
      ],
    });
    expect(commands[0]).not.toHaveProperty("authorityNarrowing");
    expect(response.body).toEqual({
      propertyId,
      roomTypeId,
      roomMediaRevision: 4,
      imported: [
        { url: photo(1), mediaObjectId: "00000000-0000-4000-8000-000000000001" },
        { url: photo(2), mediaObjectId: "00000000-0000-4000-8000-000000000002" },
      ],
      // For Undo: the room's photos as they were.
      previous: [{ mediaObjectId: existing, altText: "Garden view", sortOrder: 0 }],
    });
  });

  it("a retry with the same key makes the same media write key; another key another", async () => {
    const first = await setUp();
    await first.post({ expectedRoomMediaRevision: 3, urls: [photo(1)] }, "key-1");
    await app!.close();
    const again = await setUp();
    await again.post({ expectedRoomMediaRevision: 3, urls: [photo(1)] }, "key-1");
    await app!.close();
    const other = await setUp();
    await other.post({ expectedRoomMediaRevision: 3, urls: [photo(1)] }, "key-2");
    expect(first.commands[0]!.idempotencyKey).toBe(again.commands[0]!.idempotencyKey);
    expect(first.commands[0]!.idempotencyKey).not.toBe(other.commands[0]!.idempotencyKey);
    expect(first.commands[0]!.idempotencyKey).toMatch(/^room-photo-import:[0-9a-f]{64}$/);
  });

  it("refuses an AI request its limits don't allow before any download", async () => {
    const refused = await setUp({ delegation: { access: "read" } });
    expect(
      (await refused.post({ expectedRoomMediaRevision: 3, urls: [photo(1)] })).statusCode,
    ).toBe(404);
    expect(refused.fetchImage).not.toHaveBeenCalled();
    expect(refused.assignRoomTypeMedia).not.toHaveBeenCalled();
    await app!.close();
    // Allowed: its limits go into the media command, which checks them again.
    const allowed = await setUp({ delegation: { access: "change" } });
    expect(
      (await allowed.post({ expectedRoomMediaRevision: 3, urls: [photo(1)] })).statusCode,
    ).toBe(200);
    expect(allowed.commands[0]).toMatchObject({
      authorityNarrowing: { access: "change", propertyIds: [propertyId] },
    });
  });

  it.each([
    ["a bad request", {}, { expectedRoomMediaRevision: 3, urls: [] }, 400, "invalid_request"],
    [
      "a url twice",
      {},
      { expectedRoomMediaRevision: 3, urls: [photo(1), photo(1)] },
      400,
      "invalid_request",
    ],
    [
      "six urls",
      {},
      { expectedRoomMediaRevision: 3, urls: [1, 2, 3, 4, 5, 6].map(photo) },
      400,
      "invalid_request",
    ],
    [
      "no such room type",
      { current: null },
      { expectedRoomMediaRevision: 3, urls: [photo(1)] },
      404,
      "room_type_not_found",
    ],
    [
      "a stale revision",
      {},
      { expectedRoomMediaRevision: 2, urls: [photo(1)] },
      409,
      "room_media_revision_conflict",
    ],
    [
      "old photos",
      { current: { roomMediaRevision: 3, assignments: [], legacyPhotos: true, maxPhotos: 20 } },
      { expectedRoomMediaRevision: 3, urls: [photo(1)] },
      409,
      "room_has_old_photos",
    ],
    [
      "a full room",
      {
        current: {
          roomMediaRevision: 3,
          assignments: Array.from({ length: 19 }, (_, index) => ({
            mediaObjectId: `eeeeeeee-eeee-4eee-8eee-0000000000${String(index).padStart(2, "0")}`,
            altText: null,
            sortOrder: index,
          })),
          legacyPhotos: false,
          maxPhotos: 20,
        },
      },
      { expectedRoomMediaRevision: 3, urls: [photo(1), photo(2)] },
      422,
      "room_photos_full",
    ],
    [
      "a room at its plan's limit",
      {
        current: {
          roomMediaRevision: 3,
          assignments: [{ mediaObjectId: existing, altText: null, sortOrder: 0 }],
          legacyPhotos: false,
          maxPhotos: 1,
        },
      },
      { expectedRoomMediaRevision: 3, urls: [photo(1)] },
      422,
      "room_photos_full",
    ],
  ] as const)("downloads nothing for %s", async (_name, options, payload, status, code) => {
    const { post, fetchImage, assignRoomTypeMedia } = await setUp(
      options as Parameters<typeof setUp>[0],
    );
    const response = await post(payload as Record<string, unknown>);
    expect(response.statusCode).toBe(status);
    expect(response.body).toMatchObject({ code });
    expect(fetchImage).not.toHaveBeenCalled();
    expect(assignRoomTypeMedia).not.toHaveBeenCalled();
  });

  it("takes Booking Admin's room photo rights: operations rights alone download nothing", async () => {
    const { post, fetchImage, createMedia } = await setUp({
      permissions: ["pms.operations.manage", "pms.operations.read"],
    });
    const response = await post({ expectedRoomMediaRevision: 3, urls: [photo(1)] });
    expect(response.statusCode).toBe(403);
    expect(fetchImage).not.toHaveBeenCalled();
    expect(createMedia).not.toHaveBeenCalled();
  });

  it("adds nothing when any address is refused, and names each refused one", async () => {
    const { post, createMedia, assignRoomTypeMedia } = await setUp({
      fetchImage: async (url) =>
        url === photo(2)
          ? { ok: false, code: "host_not_allowed", message: "Only Airbnb photo addresses." }
          : { ok: true, bytes: JPEG, contentType: "image/jpeg" },
    });
    const response = await post({ expectedRoomMediaRevision: 3, urls: [photo(1), photo(2)] });
    expect(response.statusCode).toBe(422);
    expect(response.body).toMatchObject({
      code: "photo_refused",
      refused: [{ url: photo(2), code: "host_not_allowed" }],
    });
    expect(createMedia).not.toHaveBeenCalled();
    expect(assignRoomTypeMedia).not.toHaveBeenCalled();
  });

  it("shares the account's 100 imported photos a day with the hotel's own", async () => {
    const importedSince = vi.fn(async (_organizationId: string, _since: Date) => 99);
    const { post, fetchImage } = await setUp({ importedSince });
    const response = await post({ expectedRoomMediaRevision: 3, urls: [photo(1), photo(2)] });
    expect(response.statusCode).toBe(429);
    expect(response.body).toMatchObject({ code: "photo_import_daily_limit" });
    expect(String(response.body.message)).toContain("1 are left today");
    expect(fetchImage).not.toHaveBeenCalled();
    expect(importedSince.mock.calls[0]![0]).toBe(organizationId);
  });

  it("stops before a new photo once its time is up, and adds nothing", async () => {
    let clock = 0;
    const { post, assignRoomTypeMedia } = await setUp({
      now: () => clock,
      fetchImage: async () => {
        clock += 41_000;
        return { ok: true, bytes: JPEG, contentType: "image/jpeg" };
      },
    });
    const response = await post({ expectedRoomMediaRevision: 3, urls: [photo(1), photo(2)] });
    expect(response.statusCode).toBe(503);
    expect(response.body).toMatchObject({ code: "photo_import_too_slow" });
    expect(assignRoomTypeMedia).not.toHaveBeenCalled();
  });

  it("passes on the media command's own refusal", async () => {
    const { post } = await setUp({
      mediaResult: {
        ok: false,
        error: {
          code: "room_media_plan_limit_reached",
          plan: "fixed",
          currentCount: 10,
          maxAllowed: 10,
        },
      } as AssignRoomTypeMediaResult,
    });
    const response = await post({ expectedRoomMediaRevision: 3, urls: [photo(1)] });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.body).toMatchObject({ code: "room_media_plan_limit_reached" });
  });
});
