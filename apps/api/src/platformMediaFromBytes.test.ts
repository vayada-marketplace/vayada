import type { RequestContext } from "@vayada/backend-auth";
import { describe, expect, it, vi } from "vitest";

import {
  createDeterministicPlatformMediaFinalizer,
  createDeterministicPlatformMediaUploadSigner,
  createInMemoryPlatformMediaRepository,
  createPropertyMediaFromBytes,
  type PlatformMediaTargetResolver,
} from "./routes/platformMedia.js";

const propertyId = "00000000-0000-4000-8000-000000000040";
const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const context = {
  actor: { internalUserId: "22222222-2222-4222-8222-222222222222" },
  selectedOrganization: {
    organizationId: "11111111-1111-4111-8111-111111111111",
    kind: "hotel_group",
  },
  membership: { permissions: ["hotel_catalog.setup.manage"] },
  audit: {
    requestId: "r",
    correlationId: "c",
    source: "api",
    receivedAt: "2026-12-18T10:00:00.000Z",
  },
} as unknown as RequestContext;

const targetResolver: PlatformMediaTargetResolver = {
  async resolveTarget({ request, policy }) {
    if (request.resource.resourceId !== propertyId) {
      return {
        ok: false,
        statusCode: 404,
        code: "media_target_not_found",
        message: "No property.",
      };
    }
    return {
      ok: true,
      target: {
        resourceProduct: policy.targetResourceProduct,
        resourceType: policy.targetResourceType,
        resourceId: propertyId,
        propertyId,
      },
    };
  },
};

function options(enabled = true) {
  const repository = createInMemoryPlatformMediaRepository();
  const upload = vi.fn(async () => {});
  return {
    repository,
    upload,
    media: {
      repository,
      targetResolver,
      signer: createDeterministicPlatformMediaUploadSigner(),
      finalizer: createDeterministicPlatformMediaFinalizer(),
      enabledPurposes: enabled
        ? (["property.gallery_image", "property.hero_image", "pms.room_type.media"] as const)
        : [],
      upload,
    },
  };
}

describe("a downloaded photo becomes a finished property photo (VAY-2726)", () => {
  it("runs the browser upload's steps: session, the staged object, the sizes, the rows", async () => {
    const { media, repository, upload } = options();
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const result = await createPropertyMediaFromBytes(media, {
      context,
      purpose: "property.gallery_image",
      propertyId,
      filename: "photo-1.jpg",
      contentType: "image/jpeg",
      bytes,
    });
    expect(result).toMatchObject({ ok: true, mediaObjectId: expect.any(String) });
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({ method: "PUT", uploadUrl: expect.stringContaining("staging") }),
      bytes,
    );
    const [session] = [...repository.sessions.values()];
    expect(session).toMatchObject({
      status: "completed",
      purpose: "property.gallery_image",
      effectiveVisibility: "private",
    });
    expect(session!.files[0]!.mediaId).toBe(result.ok ? result.mediaObjectId : null);
    expect(repository.auditEvents.map(({ action }) => action)).toEqual([
      "platform_media.upload_session.created",
      "platform_media.upload_session.finalized",
    ]);
    expect(repository.auditEvents[0]!.metadata).toMatchObject({ source: "photo_import" });
  });

  it("makes a room type's photo public for its room type, as Booking Admin's are (VAY-2727)", async () => {
    const { media, repository } = options();
    const roomTypeId = "00000000-0000-4000-8000-000000000041";
    const resolve = vi.spyOn(targetResolver, "resolveTarget");
    const result = await createPropertyMediaFromBytes(media, {
      context,
      purpose: "pms.room_type.media",
      propertyId,
      roomTypeId,
      filename: "room-photo-1.jpg",
      contentType: "image/jpeg",
      bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]),
    });
    expect(result).toMatchObject({ ok: true });
    expect(resolve.mock.calls.at(-1)![0].request).toMatchObject({
      purpose: "pms.room_type.media",
      visibility: "public",
      resource: { resourceId: propertyId, targetResourceId: roomTypeId },
    });
    const [session] = [...repository.sessions.values()];
    expect(session).toMatchObject({
      purpose: "pms.room_type.media",
      requestedVisibility: "public",
    });
    resolve.mockRestore();
    // A room's photo needs its room type, and only a room's photo takes one.
    await expect(
      createPropertyMediaFromBytes(media, {
        context,
        purpose: "pms.room_type.media",
        propertyId,
        filename: "x.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.from([0xff, 0xd8]),
      }),
    ).rejects.toThrow();
    await expect(
      createPropertyMediaFromBytes(media, {
        context,
        purpose: "property.gallery_image",
        propertyId,
        roomTypeId,
        filename: "x.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.from([0xff, 0xd8]),
      }),
    ).rejects.toThrow();
  });

  it("refuses an oversize photo, another property and a switched-off purpose before any upload", async () => {
    const big = options();
    expect(
      await createPropertyMediaFromBytes(big.media, {
        context,
        purpose: "property.hero_image",
        propertyId,
        filename: "big.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.alloc(11 * 1024 * 1024),
      }),
    ).toMatchObject({ ok: false });
    const other = options();
    expect(
      await createPropertyMediaFromBytes(other.media, {
        context,
        purpose: "property.gallery_image",
        propertyId: "99999999-9999-4999-8999-999999999999",
        filename: "p.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.from([0xff, 0xd8, 0xff]),
      }),
    ).toMatchObject({ ok: false, code: "media_target_not_found" });
    const off = options(false);
    expect(
      await createPropertyMediaFromBytes(off.media, {
        context,
        purpose: "property.gallery_image",
        propertyId,
        filename: "p.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.from([0xff, 0xd8, 0xff]),
      }),
    ).toMatchObject({ ok: false, code: "media_purpose_unavailable" });
    for (const each of [big, other, off]) expect(each.upload).not.toHaveBeenCalled();
  });

  it("marks its session as a photo import, which the daily cap counts (VAY-2726)", async () => {
    const counted = options();
    const since = new Date(Date.now() - 60_000).toISOString();
    await expect(
      counted.media.repository.countPhotoImportsSince!({ organizationId: ORG, since }),
    ).resolves.toBe(0);
    expect(
      await createPropertyMediaFromBytes(counted.media, {
        context,
        purpose: "property.gallery_image",
        propertyId,
        filename: "p.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.from([0xff, 0xd8, 0xff]),
      }),
    ).toMatchObject({ ok: true });
    await expect(
      counted.media.repository.countPhotoImportsSince!({ organizationId: ORG, since }),
    ).resolves.toBe(1);
    await expect(
      counted.media.repository.countPhotoImportsSince!({ organizationId: OTHER_ORG, since }),
    ).resolves.toBe(0);
  });

  it("answers a failed upload as a refusal, not an error", async () => {
    const failing = options();
    failing.upload.mockRejectedValueOnce(new Error("S3 said 503"));
    expect(
      await createPropertyMediaFromBytes(failing.media, {
        context,
        purpose: "property.gallery_image",
        propertyId,
        filename: "p.jpg",
        contentType: "image/jpeg",
        bytes: Buffer.from([0xff, 0xd8, 0xff]),
      }),
    ).toMatchObject({ ok: false, code: "media_upload_failed" });
  });
});
