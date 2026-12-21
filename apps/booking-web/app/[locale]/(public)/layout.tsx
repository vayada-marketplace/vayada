import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { routing } from "@/i18n/routing";
import { getRequestHost } from "@/lib/requestHost";
import { hostHasNoHotel, resolveSlugFromHost } from "@/lib/server/resolveSlug";
import type { PublicHotelUrlPolicy } from "@/lib/server/publicUrls";
import {
  absoluteImages,
  buildPublicHotelMetadata,
  fallbackHotelMetadata,
  fetchPublicHotel,
  offlineHotelMetadata,
  requestProtocol,
  resolveHotelUrlPolicy,
  type PublicHotelMetadata,
} from "@/lib/server/publicHotelMetadata";
import {
  buildPublicAgencyMetadata,
  fetchPublicAgencyPage,
} from "@/lib/server/publicAgencyMetadata";

// VAY-394/VAY-663/VAY-832: public hotel SEO metadata belongs only on
// public listing routes. Checkout routes inherit the minimal root metadata
// plus their noindex child metadata instead of paying for public profile
// lookups during task-focused navigation.
//
// VAY-2672: an address whose first part isn't a page language (/favicon.ico, /info.txt: dotted
// paths the middleware doesn't answer) is a 404, which the [locale] layout answers.
// Next still asks this layout for its metadata and renders it alongside that layout, not after
// it, and every such "language" was a new cache key, so each probe cost a host lookup, a hotel
// fetch and a render. Both check the language first.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return fallbackHotelMetadata;
  const headersList = await headers();
  const hostname = getRequestHost(headersList);
  const slug = await resolveSlugFromHost(hostname);
  if (!slug)
    return slug === null && (await hostHasNoHotel(hostname))
      ? offlineHotelMetadata
      : fallbackHotelMetadata;

  const hotel = await fetchPublicHotel(slug, locale);
  if (!hotel) {
    // VAY-2459: an agency's address: its page title and description.
    const agency = await fetchPublicAgencyPage(slug);
    if (agency)
      return buildPublicAgencyMetadata({
        agency,
        hostname,
        protocol: requestProtocol(headersList),
        locale,
      });
    return hotel === null && agency === null ? offlineHotelMetadata : fallbackHotelMetadata;
  }
  const policy = resolveHotelUrlPolicy(hostname, requestProtocol(headersList), locale, hotel, slug);
  return buildPublicHotelMetadata({ hotel, policy });
}

export default async function PublicHotelLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const headersList = await headers();
  const hostname = getRequestHost(headersList);
  const slug = await resolveSlugFromHost(hostname);
  const hotel = slug ? await fetchPublicHotel(slug, locale) : null;
  const policy = hotel
    ? resolveHotelUrlPolicy(
        hostname,
        requestProtocol(headersList),
        locale,
        hotel,
        slug || hotel.slug || "",
      )
    : null;

  return (
    <>
      <HotelStructuredData hotel={hotel} policy={policy} />
      {children}
    </>
  );
}

function HotelStructuredData({
  hotel,
  policy,
}: {
  hotel: PublicHotelMetadata | null | undefined;
  policy: PublicHotelUrlPolicy | null;
}) {
  if (!hotel || !policy) return null;

  const structuredData = {
    "@context": "https://schema.org",
    "@type": "Hotel",
    "@id": `${policy.jsonLdUrl}#hotel`,
    name: hotel.name,
    description: hotel.description,
    url: policy.jsonLdUrl,
    image: absoluteImages(policy.bookingBaseUrl, [hotel.heroImage, ...(hotel.images || [])]),
    starRating: hotel.starRating ? { "@type": "Rating", ratingValue: hotel.starRating } : undefined,
    address: {
      "@type": "PostalAddress",
      streetAddress: hotel.contact?.address,
      addressLocality: hotel.location,
      addressCountry: hotel.country,
    },
    checkinTime: hotel.checkInTime,
    checkoutTime: hotel.checkOutTime,
  };
  const structuredDataJson = JSON.stringify(structuredData).replace(/</g, "\\u003c");

  return (
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredDataJson }} />
  );
}
