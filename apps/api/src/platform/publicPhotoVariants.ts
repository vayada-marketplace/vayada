import type { QueryResultRow } from "pg";

/**
 * VAY-2666: the media pipeline's ready sizes of the public photos in a booking page response, so the
 * booking pages load the smallest one that fits instead of resizing every photo on their own server.
 *
 * Keyed by the pipeline address the response already carries: almost always a photo's original-safe size,
 * and the large size for an agency page's header. Both kinds of pipeline address hold the photo's media id
 * in the same place (`…/<mediaId>/original_safe/publication-<token>.webp` for a published cover or gallery
 * photo, `…/<mediaId>/<size>/sha256-<checksum>.webp` for an upload), so one indexed read of
 * `platform.media_variants` finds every size, whatever the kind. Sizes are only given when the photo's row
 * for that size has exactly the address the response carries, so a stale or foreign address never gets
 * another photo's sizes. Anything else (another host, an old-system address, sizes not public) is left out,
 * and the page resizes that photo as before.
 */
export type PublicPhotoSize = { url: string; width: number; height: number };
export type PublicPhotoVariants = {
  thumbnail?: PublicPhotoSize;
  large?: PublicPhotoSize;
  originalSafe: PublicPhotoSize;
};
export type PublicPhotoVariantsByUrl = Record<string, PublicPhotoVariants>;

type PhotoVariantQueryable = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[] }>;
};

const PIPELINE_ADDRESS =
  /^https:\/\/[^/?#]+\/(?:[^?#]*\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(original_safe|large)\/[^/?#]+$/;
/** A page carries at most a few dozen photos; more is not a page we render. */
const MAX_PHOTOS = 200;
const MAX_DEPTH = 12;

/** The media id and size of a pipeline original-safe or large address, else null. */
export function pipelinePhotoAddress(
  url: string,
): { mediaObjectId: string; variantName: "original_safe" | "large" } | null {
  const match = PIPELINE_ADDRESS.exec(url);
  return match
    ? { mediaObjectId: match[1]!, variantName: match[2] as "original_safe" | "large" }
    : null;
}

/** Every pipeline original-safe or large address anywhere in a response, once each, in reading order. */
export function collectPipelinePhotoAddresses(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (item: unknown, depth: number) => {
    if (found.size >= MAX_PHOTOS || depth > MAX_DEPTH) return;
    if (typeof item === "string") {
      if (pipelinePhotoAddress(item)) found.add(item);
      return;
    }
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry, depth + 1);
      return;
    }
    if (item && typeof item === "object")
      for (const entry of Object.values(item as Record<string, unknown>)) visit(entry, depth + 1);
  };
  visit(value, 0);
  return [...found];
}

type VariantRow = {
  mediaObjectId: string;
  variantName: string;
  url: string;
  width: number | null;
  height: number | null;
};

/** The ready sizes of these pipeline addresses (see the type's comment). */
export async function readPublicPhotoVariants(
  queryable: PhotoVariantQueryable,
  urls: readonly string[],
): Promise<PublicPhotoVariantsByUrl> {
  const wanted = new Map<string, NonNullable<ReturnType<typeof pipelinePhotoAddress>>>();
  for (const url of urls.slice(0, MAX_PHOTOS)) {
    const address = pipelinePhotoAddress(url);
    if (address) wanted.set(url, address);
  }
  if (wanted.size === 0) return {};
  const { rows } = await queryable.query<VariantRow>(
    `SELECT media_object_id::text AS "mediaObjectId", variant_name AS "variantName",
            public_cdn_url AS url, width_px AS width, height_px AS height
       FROM platform.media_variants
      WHERE media_object_id = ANY($1::uuid[])
        AND visibility = 'public'
        AND variant_name IN ('thumbnail', 'large', 'original_safe')`,
    [[...new Set([...wanted.values()].map((address) => address.mediaObjectId))]],
  );
  const byMedia = new Map<string, Map<string, PublicPhotoSize>>();
  for (const row of rows) {
    const size = photoSize(row);
    if (!size) continue;
    const sizes = byMedia.get(row.mediaObjectId) ?? new Map<string, PublicPhotoSize>();
    sizes.set(row.variantName, size);
    byMedia.set(row.mediaObjectId, sizes);
  }
  const result: PublicPhotoVariantsByUrl = {};
  for (const [url, { mediaObjectId, variantName }] of wanted) {
    const sizes = byMedia.get(mediaObjectId);
    const originalSafe = sizes?.get("original_safe");
    if (!sizes || !originalSafe || sizes.get(variantName)?.url !== url) continue;
    const thumbnail = sizes.get("thumbnail");
    const large = sizes.get("large");
    result[url] = {
      ...(thumbnail ? { thumbnail } : {}),
      ...(large ? { large } : {}),
      originalSafe,
    };
  }
  return result;
}

function photoSize(row: VariantRow): PublicPhotoSize | null {
  const { url, width, height } = row;
  if (typeof url !== "string" || !url.startsWith("https://")) return null;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if ((width as number) <= 0 || (height as number) <= 0) return null;
  return { url, width: width as number, height: height as number };
}
