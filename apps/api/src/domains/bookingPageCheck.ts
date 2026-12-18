import { createHash } from "node:crypto";
import type pg from "pg";

import { hotelAddressSql } from "./activeBookingPublicationGate.js";
import type { PublicSiteLookup } from "./liveBookingPageAddress.js";
import { RESERVED_TEST_CHANNEX_IDS } from "./pricingPublicationFreshness.js";

/** VAY-2718: a live hotel booking page as guests reach it. */
export type LiveBookingPage = Readonly<{
  propertyId: string;
  name: string;
  slug: string;
  /** The page's https origin, the hotel's own domain first. */
  origin: string;
}>;

export type BookingPageProblem = "page_unreachable" | "page_error" | "no_bookable_room";
export type BookingPageResult = Readonly<
  | { page: LiveBookingPage; ok: true }
  | { page: LiveBookingPage; ok: false; problem: BookingPageProblem; detail: string }
>;

/** Every hotel whose booking page the public site serves now. Candidates are the hotels with a
 * published page (setup's active publication or an older public profile); each is confirmed by
 * the public site's own lookup, so a hidden or unpaid page isn't listed. Our test hotels are left
 * out, like in the hourly pricing check. */
export async function listLiveBookingPages(
  pool: Pick<pg.Pool, "query">,
  publicSite: PublicSiteLookup,
): Promise<LiveBookingPage[]> {
  const { rows } = await pool.query<{ property_id: string; slug: string }>(
    `SELECT s.property_id::text AS property_id, s.slug
       FROM hotel_catalog.property_slugs s
      WHERE s.locale IS NULL AND ${hotelAddressSql("s")}
        AND s.property_id IN (
          SELECT property_id FROM distribution.active_public_booking_revision
          UNION SELECT property_id FROM distribution.public_hotel_bookability_profiles
           WHERE profile_status = 'public')
        AND NOT (s.property_id::text = ANY($1::text[]))
        AND NOT EXISTS (SELECT 1 FROM pms.channel_connections c
          WHERE c.property_id = s.property_id AND c.external_property_id = ANY($1::text[]))
      ORDER BY s.property_id, s.purpose = 'canonical' DESC, s.slug`,
    [[...RESERVED_TEST_CHANNEX_IDS]],
  );
  const pages: LiveBookingPage[] = [];
  const seen = new Set<string>();
  for (const { property_id: propertyId, slug } of rows) {
    if (seen.has(propertyId)) continue;
    const hotel = (await publicSite.findProfileBySlug(slug))?.hotel;
    if (hotel?.propertyId !== propertyId) continue;
    const origin = httpsOrigin(hotel.customDomainUrl) ?? httpsOrigin(hotel.bookingBaseUrl);
    if (!origin) continue;
    seen.add(propertyId);
    pages.push({ propertyId, name: hotel.name, slug, origin });
  }
  return pages;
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

/** Arrivals tried in turn, in days from today, for 2 nights and 2 adults: a hotel full on the
 * first dates isn't broken while a later stay has a price. */
export const BOOKING_PAGE_CHECK_ARRIVALS = [21, 35, 49, 70, 100] as const;

const day = (from: Date, days: number) =>
  new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + days))
    .toISOString()
    .slice(0, 10);

/** Opens the page and asks its room prices the way a guest's browser does (the page's own /api),
 * over the internet. Only reads: no quote, no hold, no booking. */
export async function checkBookingPage(
  page: LiveBookingPage,
  options: { fetch?: typeof fetch; now?: () => Date; timeoutMs?: number } = {},
): Promise<BookingPageResult> {
  const get = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const request = (url: string) =>
    get(url, {
      headers: { "User-Agent": "VayadaBookingPageCheck/1 (VAY-2718)" },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  try {
    const response = await request(`${page.origin}/`);
    await response.body?.cancel();
    if (!response.ok)
      return { page, ok: false, problem: "page_error", detail: `page answered ${response.status}` };
  } catch (error) {
    return { page, ok: false, problem: "page_unreachable", detail: reason(error) };
  }
  const today = options.now?.() ?? new Date();
  const tried: string[] = [];
  for (const arrival of BOOKING_PAGE_CHECK_ARRIVALS) {
    const checkIn = day(today, arrival);
    const query = new URLSearchParams({
      checkIn,
      checkOut: day(today, arrival + 2),
      adults: "2",
      children: "0",
    });
    let answer: string;
    try {
      const response = await request(
        `${page.origin}/api/booking-web/hotels/${encodeURIComponent(page.slug)}/pricing-offers/stay-prices?${query}`,
      );
      if (response.ok && priced(await response.json())) return { page, ok: true };
      if (response.ok) answer = "no priced room";
      else {
        await response.body?.cancel();
        answer = `prices answered ${response.status}`;
      }
    } catch (error) {
      answer = `prices ${reason(error)}`;
    }
    tried.push(`${checkIn}: ${answer}`);
  }
  return { page, ok: false, problem: "no_bookable_room", detail: tried.join("; ") };
}

function priced(body: unknown): boolean {
  const rooms = (body as { rooms?: unknown } | null)?.rooms;
  return (
    Array.isArray(rooms) &&
    rooms.some(
      (room) =>
        (room as { availability?: unknown }).availability === "available" &&
        Array.isArray((room as { offers?: unknown }).offers) &&
        (room as { offers: { status?: unknown }[] }).offers.some(
          (offer) => offer?.status === "priced",
        ),
    )
  );
}

function reason(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return "timed out";
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? `failed (${code})` : "failed";
}

const PROBLEM_TEXT: Record<BookingPageProblem, string> = {
  page_unreachable: "the page doesn't open",
  page_error: "the page shows an error",
  no_bookable_room: "no room shows a price",
};

const HOUR_MS = 60 * 60 * 1000;

/** One email when a hotel's page breaks and one when it's fixed, at most one per hotel an hour.
 * A page counts as broken after two runs in a row fail, so one slow answer doesn't email. A
 * restart forgets what was sent: a page still broken then is reported once more. */
export function createBookingPageAlert(options: {
  to: string;
  delivery: {
    send(input: {
      to: string;
      subject: string;
      text: string;
      idempotencyKey: string;
      emailProduct?: "platform";
    }): Promise<void>;
  };
  now?: () => Date;
}) {
  const failures = new Map<string, number>();
  const reported = new Map<string, { broken: boolean; at: number }>();
  return async (results: readonly BookingPageResult[]): Promise<boolean> => {
    const now = (options.now?.() ?? new Date()).getTime();
    const broken: Extract<BookingPageResult, { ok: false }>[] = [];
    const fixed: LiveBookingPage[] = [];
    const checked = new Set<string>();
    for (const result of results) {
      const id = result.page.propertyId;
      checked.add(id);
      failures.set(id, result.ok ? 0 : (failures.get(id) ?? 0) + 1);
      const isBroken = !result.ok && (failures.get(id) ?? 0) >= 2;
      const last = reported.get(id);
      const wasBroken = last?.broken ?? false;
      if (isBroken === wasBroken || (last && now - last.at < HOUR_MS)) continue;
      if (!result.ok && isBroken) broken.push(result);
      else if (result.ok) fixed.push(result.page);
    }
    // A page that is no longer live (unpublished on purpose) isn't "fixed": forget it quietly.
    for (const id of [...failures.keys()]) if (!checked.has(id)) failures.delete(id);
    for (const id of [...reported.keys()]) if (!checked.has(id)) reported.delete(id);
    if (broken.length === 0 && fixed.length === 0) return false;
    const lines = [
      ...(broken.length > 0
        ? [
            "Guests can't book on these booking pages:",
            ...broken.map(
              (r) => `- ${r.page.name} (${r.page.origin}): ${PROBLEM_TEXT[r.problem]}. ${r.detail}`,
            ),
            "",
          ]
        : []),
      ...(fixed.length > 0
        ? [
            "These booking pages work again:",
            ...fixed.map((page) => `- ${page.name} (${page.origin})`),
            "",
          ]
        : []),
      "The booking page check opens every live hotel's page every 15 minutes and looks for a room",
      "with a price for 2 adults and 2 nights, trying arrivals 3 to 14 weeks ahead. It never books.",
      "Steps: engineering/booking-page-check-runbook.md in the vayada repository.",
    ];
    const text = lines.join("\n");
    const subject =
      broken.length > 0
        ? `Vayada: ${broken.length} booking page(s) not bookable${fixed.length > 0 ? `, ${fixed.length} fixed` : ""}`
        : `Vayada: ${fixed.length} booking page(s) bookable again`;
    await options.delivery.send({
      to: options.to,
      subject,
      text,
      idempotencyKey: `booking-page-check:${createHash("sha256")
        .update(`${Math.floor(now / HOUR_MS)}\n${text}`)
        .digest("hex")
        .slice(0, 32)}`,
      emailProduct: "platform",
    });
    for (const r of broken) reported.set(r.page.propertyId, { broken: true, at: now });
    for (const page of fixed) reported.set(page.propertyId, { broken: false, at: now });
    return true;
  };
}
