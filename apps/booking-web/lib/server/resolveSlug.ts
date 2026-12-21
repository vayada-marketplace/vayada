import { cache } from "react";

import { publicLookup } from "@/lib/server/publicLookup";
import {
  bookingWebPublicApi,
  type BookingWebPublicHostResponse,
} from "@/services/api/bookingWebPublic";

/**
 * Server-side hostname → hotel-slug resolver. Mirrors the client-edge
 * middleware so the locale layout and generateMetadata can share one
 * implementation.
 *
 * Returns:
 *   - the slug when one can be derived from the host
 *   - `null` when the host has no mapping (caller should render
 *     "Domain not configured" rather than fall back to a placeholder
 *     slug — the storefront previously fell through to `hotel-alpenrose`,
 *     which is the dev seed and 404s in prod, surfacing as a confusing
 *     "Hotel 'hotel-alpenrose' not found" error)
 *   - `undefined` for bare localhost, where the HotelContext does
 *     client-side resolution from `?slug=` / localStorage so a single
 *     dev container can serve any hotel
 */
function normalizeHost(hostname: string): string {
  const normalized = hostname.trim().toLowerCase();
  if (normalized.startsWith("[")) {
    return normalized.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1");
  }
  return normalized.replace(/:\d+$/, "");
}

/** Null when the API says no hotel has this host, undefined when it can't tell. */
const lookupHost = cache(
  async (host: string): Promise<BookingWebPublicHostResponse | null | undefined> => {
    try {
      return await publicLookup(`host:${host}`, (init) =>
        bookingWebPublicApi.resolveHost(host, init),
      );
    } catch {
      return undefined;
    }
  },
);

/** VAY-2739: an offline hotel's own domain still leads to that hotel, whose page says it isn't
 * online and keeps My Booking for its guests. Null when there is none, or it can't tell. */
const lookupOfflineHost = cache(async (host: string): Promise<string | null> => {
  try {
    return await publicLookup(
      `offline-host:${host}`,
      (init) => bookingWebPublicApi.resolveOfflineHost(host, init),
      3_000,
    );
  } catch {
    return null;
  }
});

/** Whether the API itself says no live hotel has this host; false when it couldn't be asked. */
export async function hostHasNoHotel(hostname: string): Promise<boolean> {
  return (await lookupHost(normalizeHost(hostname))) === null;
}

export const resolveSlugFromHost = cache(
  async (hostname: string): Promise<string | null | undefined> =>
    resolveSlugFromHostUncached(hostname),
);

async function resolveSlugFromHostUncached(hostname: string): Promise<string | null | undefined> {
  const host = normalizeHost(hostname);

  if (host.endsWith(".booking.localhost")) {
    const parts = host.split(".");
    const sub = parts.length >= 3 && parts[0] !== "www" && parts[0] !== "booking" ? parts[0] : null;
    return sub || undefined;
  }

  if (host.endsWith(".localhost")) {
    const parts = host.split(".");
    const sub =
      parts.length === 2 && parts[0] !== "www" && parts[0] !== "booking" ? parts[0] : null;
    return sub || undefined;
  }

  const isLocalhost = host === "localhost" || host.startsWith("127.0.0.1") || host === "::1";
  if (isLocalhost) return undefined;

  const isSubdomain =
    host.endsWith(".booking.vayada.com") || host.endsWith(".next-booking.vayada.com");
  if (isSubdomain) {
    const parts = host.split(".");
    const sub = parts.length >= 3 && parts[0] !== "www" ? parts[0] : null;
    return sub || process.env.NEXT_PUBLIC_HOTEL_SLUG || null;
  }

  const found = await lookupHost(host);
  const slug = found === null ? await lookupOfflineHost(host) : found?.slug;
  return slug || process.env.NEXT_PUBLIC_HOTEL_SLUG || null;
}
