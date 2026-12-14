import type pg from "pg";

import { hotelAddressSql } from "../domains/activeBookingPublicationGate.js";
import type { PublicHotelProfileRepository } from "../routes/aiHotels.js";

/**
 * VAY-2544: what the rules-first responder reads besides the live stay search: the hotel's today,
 * its booking page (for the offer link) and the guest's name (for "Good news, Anna").
 */
export function createPgRulesSources(
  pool: Pick<pg.Pool, "query">,
  /** The public site's own lookup, which the offer page uses too: what it doesn't show isn't live. */
  publicSite: Pick<PublicHotelProfileRepository, "findProfileBySlug">,
) {
  return {
    /** The hotel's today in its own time zone (UTC without one, or with one Postgres doesn't know). */
    async today(propertyId: string): Promise<string> {
      const { rows } = await pool.query<{ timeZone: string | null }>(
        `SELECT NULLIF(l.timezone, '') AS "timeZone"
           FROM hotel_catalog.property_locations l WHERE l.property_id = $1`,
        [propertyId],
      );
      const timeZone = rows[0]?.timeZone ?? "UTC";
      try {
        return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
      } catch {
        return new Date().toISOString().slice(0, 10);
      }
    },

    /** The hotel's live booking page (its own domain first), where the offer page is; null without
     * a public one. */
    async bookingPage(propertyId: string): Promise<string | null> {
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
    },

    async guestName(conversationId: string): Promise<string | null> {
      const { rows } = await pool.query<{ name: string | null }>(
        "SELECT guest_display_name AS name FROM booking.concierge_conversations WHERE id = $1",
        [conversationId],
      );
      return rows[0]?.name ?? null;
    },
  };
}

function httpsOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}
