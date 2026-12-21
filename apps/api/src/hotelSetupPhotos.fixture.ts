import { createHash } from "node:crypto";

import { PROPERTY_MEDIA_PUBLIC_VARIANTS } from "@vayada/domain-hotels";
import type pg from "pg";

import type { PlatformMediaServingConfig } from "./platform/mediaServing.js";

/** Test only: a hotel's photos as rows, as the media upload leaves them (no files are stored). */
export const photoServing: PlatformMediaServingConfig = {
  bucketName: "vayada-media-test",
  cdnBaseUrl: "https://cdn.example.test",
  cdnOriginHost: "vayada-media-test.s3.example.test",
  publicPathPrefix: "media",
  publicCacheControl: "public, max-age=31536000, immutable",
  privateDownloadTtlSeconds: 300,
  privateDownloadMaxTtlSeconds: 900,
};

export type PhotoOwner = { organizationId: string; propertyId: string; owner: string };

/** An uploaded photo awaiting publication, as the media upload flow leaves it. */
export async function insertStagedPhoto(admin: pg.Client, objectId: string, scope: PhotoOwner) {
  await insertPhoto(admin, objectId, scope, "private");
}

/** A published photo, as Present your hotel or a room photo upload leaves it. */
export async function insertPublicPhoto(admin: pg.Client, objectId: string, scope: PhotoOwner) {
  await insertPhoto(admin, objectId, scope, "public");
}

const VARIANT_SIZES = {
  original_safe: { widthPx: 1200, heightPx: 800, sizeBytes: 900 },
  large: { widthPx: 1080, heightPx: 720, sizeBytes: 800 },
  thumbnail: { widthPx: 270, heightPx: 180, sizeBytes: 300 },
  blur_preview: { widthPx: 27, heightPx: 18, sizeBytes: 50 },
} as const;

async function insertPhoto(
  admin: pg.Client,
  objectId: string,
  { organizationId, propertyId, owner }: PhotoOwner,
  visibility: "private" | "public",
) {
  const variant = (name: (typeof PROPERTY_MEDIA_PUBLIC_VARIANTS)[number]) => {
    const checksum = createHash("sha256").update(`${objectId}:${name}`).digest("hex");
    const path = `media/${objectId}/${name}/sha256-${checksum}.webp`;
    return {
      name,
      checksum,
      ...VARIANT_SIZES[name],
      storageKey: `${visibility}/${path}`,
      publicUrl: visibility === "public" ? `${photoServing.cdnBaseUrl}/${path}` : null,
    };
  };
  const original = variant("original_safe");
  await admin.query(
    `INSERT INTO platform.media_objects (
       id, bucket, storage_key, storage_kind, visibility, purpose, owner_organization_id,
       property_id, resource_product, resource_type, resource_id, lifecycle_status, content_type,
       width_px, height_px, size_bytes, checksum_sha256, public_approved, created_by_user_id
     ) VALUES ($1, $2, $3, 'vayada_managed', $4, 'property.gallery_image', $5, $6::uuid,
       'hotel_catalog', 'property', $6::text, $7, 'image/webp', $11, $12, $13, $8, $9, $10)`,
    [
      objectId,
      photoServing.bucketName,
      original.storageKey,
      visibility,
      organizationId,
      propertyId,
      visibility === "private" ? "staged" : "active",
      original.checksum,
      visibility === "public",
      owner,
      original.widthPx,
      original.heightPx,
      original.sizeBytes,
    ],
  );
  for (const name of PROPERTY_MEDIA_PUBLIC_VARIANTS) {
    const item = variant(name);
    await admin.query(
      `INSERT INTO platform.media_variants (
         media_object_id, variant_name, visibility, storage_key, content_type,
         width_px, height_px, size_bytes, checksum_sha256, public_cdn_url
       ) VALUES ($1, $2, $3, $4, 'image/webp', $7, $8, $9, $5, $6)`,
      [
        objectId,
        name,
        visibility,
        item.storageKey,
        item.checksum,
        item.publicUrl,
        item.widthPx,
        item.heightPx,
        item.sizeBytes,
      ],
    );
  }
}
