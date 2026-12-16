import type pg from "pg";

import type { PublicHotelProfileRepository } from "../routes/aiHotels.js";
import { hotelAddressSql } from "./activeBookingPublicationGate.js";

/** The public site's own lookup, which the booking page uses too: what it doesn't show isn't live. */
export type PublicSiteLookup = Pick<PublicHotelProfileRepository, "findProfileBySlug">;

/**
 * The hotel's live booking page (its own domain first), as the public site serves it; null without
 * a public one. Works for hotels published in setup (active publication) and older public pages
 * alike, because it asks the site's lookup instead of one table (VAY-2554, VAY-2689).
 */
export async function liveBookingPageAddress(
  pool: Pick<pg.Pool, "query">,
  publicSite: PublicSiteLookup,
  propertyId: string,
): Promise<string | null> {
  const { rows } = await pool.query<{ slug: string }>(
    `SELECT s.slug FROM hotel_catalog.property_slugs s
      WHERE s.property_id = $1 AND s.locale IS NULL AND ${hotelAddressSql("s")}
      ORDER BY s.purpose = 'canonical' DESC, s.slug`,
    [propertyId],
  );
  // Between an address change and its republish the page is still live at a former address.
  for (const { slug } of rows) {
    const hotel = (await publicSite.findProfileBySlug(slug))?.hotel;
    if (hotel?.propertyId === propertyId)
      return httpsOrigin(hotel.customDomainUrl) ?? httpsOrigin(hotel.bookingBaseUrl);
  }
  return null;
}

function httpsOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}
