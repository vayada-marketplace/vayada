import type { ImageLoader } from "next/image";

/**
 * VAY-2666: the media pipeline's ready sizes of the photos on a booking page, so the page loads the
 * smallest one that fits from the image CDN instead of asking this server to resize every photo.
 *
 * The booking API names them next to each response that carries photos (`photoVariants`, keyed by the
 * address the response uses: a photo's original-safe size, or the large one for an agency page's header). The page fetches all of its data in the browser and shows a
 * photo only after the response that carries it arrived, so the services remember the sizes as they read
 * each response and `ReadyImage` looks them up by the photo's address. A photo without sizes is resized
 * as before.
 */
export type ReadyPhotoSize = { url: string; width: number; height: number };
export type ReadyPhotoSizes = {
  thumbnail?: ReadyPhotoSize;
  large?: ReadyPhotoSize;
  originalSafe: ReadyPhotoSize;
};

/** A booking page shows at most a few hundred photos; the oldest are forgotten past this. */
const MAX_REMEMBERED = 1000;
const remembered = new Map<string, ReadyPhotoSizes>();

function size(value: unknown, host: string): ReadyPhotoSize | null {
  if (!value || typeof value !== "object") return null;
  const { url, width, height } = value as Record<string, unknown>;
  if (typeof url !== "string" || !Number.isInteger(width) || !Number.isInteger(height)) return null;
  if ((width as number) <= 0 || (height as number) <= 0) return null;
  try {
    const parsed = new URL(url);
    // Only the photo's own image host, over https: these addresses go straight into the page.
    if (parsed.protocol !== "https:" || parsed.host !== host) return null;
  } catch {
    return null;
  }
  return { url, width: width as number, height: height as number };
}

/** Remembers the sizes a booking API response names (`photoVariants`); anything malformed is skipped. */
export function rememberReadyPhotoSizes(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  for (const [address, entry] of Object.entries(value as Record<string, unknown>)) {
    let host: string;
    try {
      host = new URL(address).host;
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const sizes = entry as Record<string, unknown>;
    const originalSafe = size(sizes.originalSafe, host);
    const thumbnail = size(sizes.thumbnail, host);
    const large = size(sizes.large, host);
    // The address must be one of the photo's own sizes.
    if (!originalSafe || (originalSafe.url !== address && large?.url !== address)) continue;
    remembered.delete(address);
    remembered.set(address, {
      ...(thumbnail ? { thumbnail } : {}),
      ...(large ? { large } : {}),
      originalSafe,
    });
    if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
  }
}

export function readyPhotoSizes(src: unknown): ReadyPhotoSizes | undefined {
  return typeof src === "string" ? remembered.get(src) : undefined;
}

/**
 * Next asks for fixed widths (…, 256, 384, 640, …), each covering a range of real slot widths. A size
 * at least this share of the asked width covers the slot well enough: a small card asking 384 then
 * gets the 320 thumbnail rather than the 1280 large size, stretched at most 1.25 times.
 */
const ENOUGH = 0.8;

/** The smallest ready size wide enough for `width`, else the widest there is. */
export function pickReadyPhotoSize(sizes: ReadyPhotoSizes, width: number): ReadyPhotoSize {
  const ordered = [sizes.thumbnail, sizes.large, sizes.originalSafe]
    .filter((entry): entry is ReadyPhotoSize => !!entry)
    .sort((a, b) => a.width - b.width);
  return ordered.find((entry) => entry.width >= width * ENOUGH) ?? ordered[ordered.length - 1]!;
}

/** A next/image loader that answers each requested width with a ready size: no server resizing. */
export function readyPhotoLoader(sizes: ReadyPhotoSizes): ImageLoader {
  return ({ width }) => pickReadyPhotoSize(sizes, width).url;
}

/** For tests only. */
export function forgetReadyPhotoSizes(): void {
  remembered.clear();
}
