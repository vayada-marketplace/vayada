import type pg from "pg";

/**
 * VAY-2544: what the rules-first responder reads besides the live stay search: the hotel's today,
 * its booking page (for the offer link) and the guest's name (for "Good news, Anna").
 */
export function createPgRulesSources(pool: Pick<pg.Pool, "query">) {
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

    /** The offer page on the hotel's live booking page (its own domain first), in English as
     * Concierge's replies; null without a public booking page. */
    async offerUrl(propertyId: string, token: string): Promise<string | null> {
      const { rows } = await pool.query<{ custom: string | null; base: string | null }>(
        `SELECT profile.custom_domain_url AS custom, profile.booking_base_url AS base
           FROM distribution.public_hotel_bookability_profiles profile
          WHERE profile.property_id = $1
            AND profile.public_visibility = 'public_safe'
            AND profile.profile_status = 'public'
            AND (profile.expires_at IS NULL OR profile.expires_at > now())`,
        [propertyId],
      );
      const origin = httpsOrigin(rows[0]?.custom ?? null) ?? httpsOrigin(rows[0]?.base ?? null);
      return origin ? `${origin}/en/offer/${encodeURIComponent(token)}` : null;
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
