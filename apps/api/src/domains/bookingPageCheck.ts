import type pg from "pg";

import { hotelAddressSql } from "./activeBookingPublicationGate.js";
import type { PublicSiteLookup } from "./liveBookingPageAddress.js";
import {
  createMonitoringAlert,
  createMonitoringAlertStore,
  type MonitoredResult,
  type MonitoringAlertStore,
} from "./monitoringAlert.js";
import { TEST_HOTEL_IDS } from "./pricingPublicationFreshness.js";

/** VAY-2718: a live hotel booking page as guests reach it. */
export type LiveBookingPage = Readonly<{
  propertyId: string;
  name: string;
  slug: string;
  /** The page's https origin, the hotel's own domain first. */
  origin: string;
}>;

export type BookingPageProblem =
  | "page_unreachable"
  | "page_error"
  | "prices_error"
  | "no_bookable_room"
  | "pages_not_listed";
export type BookingPageResult = Readonly<
  | { page: LiveBookingPage; ok: true }
  | { page: LiveBookingPage; ok: false; problem: BookingPageProblem; detail: string }
>;

/** Stands for the check itself in results and emails: it fails when no live page can be listed
 * although hotels are published, so an outage of every page can't pass as "nothing to check". */
export const ALL_BOOKING_PAGES: LiveBookingPage = {
  propertyId: "all-booking-pages",
  name: "All booking pages",
  slug: "",
  origin: "https://booking.vayada.com",
};

/** Every hotel whose booking page the public site serves now, and how many hotels have a published
 * page at all. Candidates are the hotels published from the new setup (an active publication);
 * an older public profile without one isn't checked (VAY-2718: three such profiles have no prices
 * and sell nothing). Each is confirmed by the public site's own lookup, so a hidden or unpaid page
 * isn't listed. Our test hotels (TEST_HOTEL_IDS) are left out, like in the hourly pricing check. */
export async function listLiveBookingPages(
  pool: Pick<pg.Pool, "query">,
  publicSite: PublicSiteLookup,
): Promise<{ pages: LiveBookingPage[]; published: number }> {
  const { rows } = await pool.query<{ property_id: string; slug: string }>(
    `SELECT s.property_id::text AS property_id, s.slug
       FROM hotel_catalog.property_slugs s
      WHERE s.locale IS NULL AND ${hotelAddressSql("s")}
        AND s.property_id IN (SELECT property_id FROM distribution.active_public_booking_revision)
        AND NOT (s.property_id::text = ANY($1::text[]))
        AND NOT EXISTS (SELECT 1 FROM pms.channel_connections c
          WHERE c.property_id = s.property_id AND c.external_property_id = ANY($1::text[]))
      ORDER BY s.property_id, s.purpose = 'canonical' DESC, s.slug`,
    [[...TEST_HOTEL_IDS]],
  );
  const pages: LiveBookingPage[] = [];
  const seen = new Set<string>();
  // Between an address change and its republish the page is still live at a former address.
  for (const { property_id: propertyId, slug } of rows) {
    if (seen.has(propertyId)) continue;
    const hotel = (await publicSite.findProfileBySlug(slug))?.hotel;
    if (hotel?.propertyId !== propertyId) continue;
    const origin = httpsOrigin(hotel.customDomainUrl) ?? httpsOrigin(hotel.bookingBaseUrl);
    if (!origin) continue;
    seen.add(propertyId);
    pages.push({ propertyId, name: hotel.name, slug, origin });
  }
  return { pages, published: new Set(rows.map((row) => row.property_id)).size };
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

/** The check's own result for the list: a failed listing, or no live page while hotels are
 * published, is a problem of every page. */
export function listResult(
  listing: { pages: readonly LiveBookingPage[]; published: number } | { error: unknown },
): BookingPageResult {
  if ("error" in listing)
    return {
      page: ALL_BOOKING_PAGES,
      ok: false,
      problem: "pages_not_listed",
      detail: "the check couldn't list the live pages (see the next-api log)",
    };
  if (listing.published > 0 && listing.pages.length === 0)
    return {
      page: ALL_BOOKING_PAGES,
      ok: false,
      problem: "pages_not_listed",
      detail: `none of the ${listing.published} published hotels has a page the public site serves`,
    };
  return { page: ALL_BOOKING_PAGES, ok: true };
}

/** Arrivals tried in turn, in days from today, for 2 nights and 2 adults: a hotel full on the
 * first dates isn't broken while a later stay has a price. */
export const BOOKING_PAGE_CHECK_ARRIVALS = [21, 35, 49, 70, 100] as const;

const day = (from: Date, days: number) =>
  new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + days))
    .toISOString()
    .slice(0, 10);

/** Opens the page and asks its room prices the way a guest's browser does (the page's own /api,
 * one room for the whole party), over the internet. Only reads: no quote, no hold, no booking. */
export async function checkBookingPage(
  page: LiveBookingPage,
  options: {
    fetch?: typeof fetch;
    now?: () => Date;
    timeoutMs?: number;
    /** Aborts the remaining requests, e.g. when next-api shuts down. */
    signal?: AbortSignal;
  } = {},
): Promise<BookingPageResult> {
  const get = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const request = (url: string) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    return get(url, {
      headers: { "User-Agent": "VayadaBookingPageCheck/1 (VAY-2718)" },
      redirect: "follow",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  };
  try {
    const response = await request(`${page.origin}/`);
    await response.body?.cancel();
    if (!response.ok)
      return { page, ok: false, problem: "page_error", detail: `page answered ${response.status}` };
  } catch (error) {
    options.signal?.throwIfAborted();
    return { page, ok: false, problem: "page_unreachable", detail: reason(error) };
  }
  const today = options.now?.() ?? new Date();
  const tried: string[] = [];
  let failedReads = 0;
  for (const arrival of BOOKING_PAGE_CHECK_ARRIVALS) {
    const checkIn = day(today, arrival);
    const query = new URLSearchParams({
      checkIn,
      checkOut: day(today, arrival + 2),
      adults: "2",
      children: "0",
      roomAdults: "2",
      roomChildren: "0",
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
        if (response.status >= 500) failedReads += 1;
        answer = `prices answered ${response.status}`;
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      failedReads += 1;
      answer = `prices ${reason(error)}`;
    }
    tried.push(`${checkIn}: ${answer}`);
  }
  // The page's own reason for showing no room (one more read, only for a failing page).
  const why = failedReads > 0 ? undefined : await unavailableReason(request, page);
  return {
    page,
    ok: false,
    problem: failedReads > 0 ? "prices_error" : "no_bookable_room",
    detail: why ? `the page shows no room: ${why}. ${tried.join("; ")}` : tried.join("; "),
  };
}

/** VAY-2718: the reason the page's room list gives when it has no room to sell. */
const UNAVAILABLE_REASONS: Record<string, string> = {
  no_payment_method: "no payment method guests can use",
};

async function unavailableReason(
  request: (url: string) => Promise<Response>,
  page: LiveBookingPage,
): Promise<string | undefined> {
  try {
    const response = await request(
      `${page.origin}/api/booking-web/hotels/${encodeURIComponent(page.slug)}/pricing-offers`,
    );
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const unavailable = ((await response.json()) as { unavailable?: unknown } | null)?.unavailable;
    if (typeof unavailable !== "string" || !/^[a-z_]{1,64}$/.test(unavailable)) return undefined;
    return UNAVAILABLE_REASONS[unavailable] ?? unavailable.replaceAll("_", " ");
  } catch {
    return undefined;
  }
}

const pricedOffer = (offers: unknown) =>
  Array.isArray(offers) &&
  offers.some((offer) => (offer as { status?: unknown } | null)?.status === "priced");

/** A free room with a price, or a room too small for the party priced for part of it (the page
 * then offers a second room for the rest, VAY-2393). */
function priced(body: unknown): boolean {
  const rooms = (body as { rooms?: unknown } | null)?.rooms;
  return (
    Array.isArray(rooms) &&
    rooms.some((room) => {
      const { availability, offers, part } = (room ?? {}) as {
        availability?: unknown;
        offers?: unknown;
        part?: { offers?: unknown };
      };
      return availability === "available" && (pricedOffer(offers) || pricedOffer(part?.offers));
    })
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
  prices_error: "the room prices don't load",
  no_bookable_room: "no room shows a price",
  pages_not_listed: "no booking page is checked",
};

/** Each email is recorded in platform.product_audit_events (VAY-2716's shared rule). */
export const createBookingPageAlertStore = (pool: Pick<pg.Pool, "query">) =>
  createMonitoringAlertStore(pool, { check: "booking_page_check", resourceType: "booking_page" });

/** One email when a page breaks and one when it's fixed, at most one per page an hour. A page
 * counts as broken when 2 of its last 3 runs failed (so one slow answer doesn't email, and a page
 * failing every other run does), and as fixed after 2 good runs in a row. */
export function createBookingPageAlert(options: {
  to: string;
  delivery: Parameters<typeof createMonitoringAlert>[0]["delivery"];
  store: MonitoringAlertStore;
  now?: () => Date;
}) {
  type Result = MonitoredResult & { result: BookingPageResult };
  const alert = createMonitoringAlert<Result>({
    ...options,
    check: "booking_page_check",
    breakAfter: 2,
    outOf: 3,
    fixAfter: 2,
    render({ broken, fixed }) {
      const lines = [
        ...(broken.length > 0
          ? [
              "Guests can't book on these booking pages:",
              ...broken.map(({ result: r }) =>
                r.ok
                  ? `- ${r.page.name} (${r.page.origin})`
                  : `- ${r.page.name} (${r.page.origin}): ${PROBLEM_TEXT[r.problem]}. ${r.detail}`,
              ),
              "",
            ]
          : []),
        ...(fixed.length > 0
          ? [
              "These booking pages work again:",
              ...fixed.map(({ result: r }) => `- ${r.page.name} (${r.page.origin})`),
              "",
            ]
          : []),
        "The booking page check opens every live hotel's page every 15 minutes and looks for a room",
        "with a price for 2 adults and 2 nights, trying arrivals 3 to 14 weeks ahead. It never books.",
        "Steps: engineering/booking-page-check-runbook.md in the vayada repository.",
      ];
      return {
        subject:
          broken.length > 0
            ? `Vayada: ${broken.length} booking page(s) not bookable${fixed.length > 0 ? `, ${fixed.length} fixed` : ""}`
            : `Vayada: ${fixed.length} booking page(s) bookable again`,
        text: lines.join("\n"),
      };
    },
  });
  return (results: readonly BookingPageResult[]) =>
    alert(
      results.map((result) => ({
        key: result.page.propertyId,
        name: result.page.name,
        ok: result.ok,
        result,
      })),
    );
}
