import type { MetadataRoute } from "next";
import { headers } from "next/headers";

import { routing } from "@/i18n/routing";
import { getRequestHost } from "@/lib/requestHost";
import { publicHotelSitemapEntries } from "@/lib/server/publicUrls";
import { hostHasNoHotel, resolveSlugFromHost } from "@/lib/server/resolveSlug";
import {
  fetchPublicHotel,
  requestProtocol,
  resolveHotelUrlPolicy,
} from "@/lib/server/publicHotelMetadata";

export const dynamic = "force-dynamic";

// VAY-2738: an empty sitemap says the hotel is gone, so only the API's own word may cause one. When
// it can't be asked, search engines get an error and try again later.
const CANT_TELL = "The sitemap's hotel can't be read right now.";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const headersList = await headers();
  const hostname = getRequestHost(headersList);
  const slug = await resolveSlugFromHost(hostname);
  if (!slug) {
    if (slug === null && !(await hostHasNoHotel(hostname))) throw new Error(CANT_TELL);
    return [];
  }

  const hotel = await fetchPublicHotel(slug, routing.defaultLocale);
  if (hotel === undefined) throw new Error(CANT_TELL);
  if (!hotel) return [];

  const policy = resolveHotelUrlPolicy(
    hostname,
    requestProtocol(headersList),
    routing.defaultLocale,
    hotel,
    slug,
  );

  return publicHotelSitemapEntries(policy).map((entry) => ({
    url: entry.url,
    changeFrequency: "daily",
    priority: entry.url === policy.canonicalUrl ? 1 : 0.8,
    alternates: {
      languages: entry.alternates,
    },
  }));
}
