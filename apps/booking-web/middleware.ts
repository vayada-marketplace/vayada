import createMiddleware from "next-intl/middleware";
import { NextRequest, NextResponse } from "next/server";
import { routing } from "./i18n/routing";
import { getRequestHost } from "./lib/requestHost";
import { stayNotFoundPage } from "./lib/stayNotFound";
import {
  isConfirmationWithoutBooking,
  pageAddressKind,
  plainNotFoundPage,
} from "./lib/pageAddress";
import { agencyStayPathSlug } from "./lib/stayPath";
import { publicLookup } from "./lib/server/publicLookup";
import {
  getCanonicalHostRedirectUrl,
  isFallbackBookingHost,
  resolvePublicHotelUrls,
} from "./lib/server/publicUrls";
import {
  bookingWebPublicApi,
  type BookingWebPublicHostResponse,
} from "./services/api/bookingWebPublic";

const intlMiddleware = createMiddleware(routing);

function normalizeHost(hostname: string): string {
  const normalized = hostname.trim().toLowerCase();
  if (normalized.startsWith("[")) {
    return normalized.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1");
  }
  return normalized.replace(/:\d+$/, "");
}

function getKnownSubdomainSlug(hostname: string): string | null {
  const host = normalizeHost(hostname);
  const parts = host.split(".");

  if (
    host.endsWith(".booking.vayada.com") ||
    host.endsWith(".next-booking.vayada.com") ||
    host.endsWith(".booking.localhost")
  ) {
    return parts.length >= 3 && parts[0] !== "www" && parts[0] !== "booking" ? parts[0] : null;
  }

  if (host.endsWith(".localhost")) {
    return parts.length === 2 && parts[0] !== "www" && parts[0] !== "booking" ? parts[0] : null;
  }

  return null;
}

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

// The room list, add-on and payment pages of the retired booking flow (VAY-1543 C.2)
// answer a real permanent redirect to the hotel page, where rooms are chosen (VAY-2446),
// so crawlers and other clients without JavaScript see it too. Only the stay carries over.
const retiredBookingPagePath = /^(?:\/([^/]+))?\/(?:rooms|addons|payment)\/?$/;
const stayParams = ["checkIn", "checkOut", "adults", "children", "promoCode"];

async function retiredBookingPageRedirect(request: NextRequest): Promise<NextResponse | null> {
  const match = retiredBookingPagePath.exec(request.nextUrl.pathname);
  if (!match) return null;
  const locale = match[1];
  if (locale !== undefined && !routing.locales.includes(locale as (typeof routing.locales)[number]))
    return null;
  // Never build a redirect on a host Booking does not serve (spoofed forwarded host).
  const origin = await admittedPublicOrigin(request);
  if (!origin) return null;
  let target: URL;
  try {
    target = new URL(
      locale && locale !== routing.defaultLocale ? `/${locale}` : "/",
      `${origin.protocol}//${origin.host}`,
    );
  } catch {
    return null; // A malformed host header: no redirect, the page simply does not exist.
  }
  for (const key of stayParams) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  const redirect = NextResponse.redirect(target, 308);
  // The target follows the request's own host; never let a shared cache keep it.
  redirect.headers.set("Cache-Control", "no-store");
  return redirect;
}

type PublicOrigin = { host: string; hostname: string; protocol: string };

/**
 * The browser-facing host and protocol for redirects built in middleware, or null when the
 * host is not one Booking serves: an unrecognized custom domain, or a loopback name claimed
 * by a non-local request. Next requires an absolute Location in middleware; use the host
 * Booking already uses for canonical-host redirects, not an internal proxy host in
 * request.nextUrl, and never downgrade a public host to HTTP.
 */
async function admittedPublicOrigin(request: NextRequest): Promise<PublicOrigin | null> {
  const host = getRequestHost(request.headers) || request.nextUrl.host;
  const hostname = normalizeHost(host);
  const localHost = isLocalHost(hostname) || hostname.endsWith(".localhost");
  const requestHostname = normalizeHost(request.nextUrl.host);
  const localRequest = isLocalHost(requestHostname) || requestHostname.endsWith(".localhost");
  if (
    (localHost && !localRequest) ||
    (!localHost && !getKnownSubdomainSlug(hostname) && !(await fetchHostResolution(hostname))?.slug)
  ) {
    return null;
  }
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim();
  const protocol = localHost
    ? forwardedProto === "https" || forwardedProto === "http"
      ? `${forwardedProto}:`
      : request.nextUrl.protocol
    : "https:";
  return { host, hostname, protocol };
}

export default async function middleware(request: NextRequest) {
  // VAY-2672: an address with a dot only gets here through the junk matchers below (the pages'
  // matcher skips every dot), so it's a file scanners look for and Booking never serves.
  if (request.nextUrl.pathname.includes(".")) return plainNotFoundPage();

  // VAY-2164 / VAY-2672: scanners' addresses (`/wp-admin`, `/admin`, `/xmlrpc`…, hundreds a minute)
  // get the plain 404 here, before any host lookup or layout. An unknown page after an explicit
  // language (`/en/nope`, `/de/xyz`) gets the hotel's own 404 (app/not-found.tsx); for English the
  // language's redirect to `/nope` would make it junk, so it goes there with its language set.
  const addressKind = pageAddressKind(request.nextUrl.pathname);
  if (addressKind === "junk") return plainNotFoundPage();
  if (
    addressKind === "unknown-in-language" &&
    firstLocaleSegment(request.nextUrl.pathname) === routing.defaultLocale
  ) {
    const headers = new Headers(request.headers);
    headers.set("x-next-intl-locale", routing.defaultLocale);
    return NextResponse.next({ request: { headers } });
  }

  const retiredPageRedirect = await retiredBookingPageRedirect(request);
  if (retiredPageRedirect) return retiredPageRedirect;

  const response = intlMiddleware(request);

  // Hostnames are case-insensitive per RFC 1035 §2.3.3 but the backend
  // lookup keys are stored lowercased — normalize here so a stray
  // uppercase Host header still resolves.
  const requestHost = getRequestHost(request.headers);
  const hostname = normalizeHost(requestHost);

  const knownSlug = getKnownSubdomainSlug(hostname);
  let hostResolution: BookingWebPublicHostResponse | null = null;
  let slug = knownSlug;

  if (
    !isLocalHost(hostname) &&
    (knownSlug ||
      (!hostname.includes("localhost") &&
        !hostname.endsWith(".booking.vayada.com") &&
        !hostname.endsWith(".next-booking.vayada.com")))
  ) {
    hostResolution = await fetchHostResolution(hostname);
    slug = hostResolution?.slug || knownSlug;
  }

  if (slug && hostResolution) {
    const canonicalRedirect = resolveCanonicalRedirect(request, hostname, slug, hostResolution);
    if (canonicalRedirect) return canonicalRedirect;
  }

  // VAY-2462: a stay's pages (`/stays/<slug>`, its checkout and bookings) are only on an agency's
  // address, for the stays its live page shows. A page load anywhere else answers 404; navigation
  // inside the app and an address or page that can't be read are left to the page, which says
  // "not online" itself.
  const staySlug = agencyStayPathSlug(request.nextUrl.pathname);
  if (staySlug !== null && slug && isPageLoad(request)) {
    const shown = await addressShowsStay(slug, staySlug);
    if (shown === false)
      return stayNotFoundPage(
        firstLocaleSegment(request.nextUrl.pathname) || routing.defaultLocale,
      );
  }

  // VAY-2677: a confirmation link without its booking has nothing to show. The page itself can only
  // say so once the hotel loaded in the browser, after the answer went out as 200; sent to an
  // address no page has, it's the hotel's 404 (app/not-found.tsx) under the same address.
  // (Next hides from here whether the app itself is navigating: the app then loads the page anew.)
  if (
    isPageLoad(request) &&
    !response.headers.has("location") &&
    isConfirmationWithoutBooking(request.nextUrl)
  ) {
    const locale = firstLocaleSegment(request.nextUrl.pathname) || routing.defaultLocale;
    const headers = new Headers(request.headers);
    headers.set("x-next-intl-locale", locale);
    return NextResponse.rewrite(new URL(`/${locale}/confirmation/without-booking`, request.url), {
      request: { headers },
    });
  }

  // No cookies before the guest's privacy choice (VAY-2223); the hotel comes from the host.
  return response;
}

/** A browser's (or a crawler's) load of a page, not the app's own navigation or prefetch. */
function isPageLoad(request: NextRequest): boolean {
  return (
    (request.method === "GET" || request.method === "HEAD") &&
    !request.headers.has("rsc") &&
    !request.headers.has("next-router-prefetch")
  );
}

/** Whether this address shows the stay; null when it can't tell. */
async function addressShowsStay(slug: string, staySlug: string): Promise<boolean | null> {
  try {
    const stays = await publicLookup(
      `agency-stays:${slug}`,
      (init) => bookingWebPublicApi.agencyPageStays(slug, init),
      3_000,
    );
    return stays !== null && stays.includes(staySlug);
  } catch {
    return null;
  }
}

async function fetchHostResolution(hostname: string): Promise<BookingWebPublicHostResponse | null> {
  try {
    // One copy per hotel address: a made-up `<hotel>.anything.booking.vayada.com` is the same one.
    const known = getKnownSubdomainSlug(hostname);
    return await publicLookup(known ? `hotel-host:${known}` : `host:${hostname}`, (init) =>
      bookingWebPublicApi.resolveHost(hostname, init),
    );
  } catch {
    return null;
  }
}

function resolveCanonicalRedirect(
  request: NextRequest,
  hostname: string,
  slug: string,
  hostResolution: BookingWebPublicHostResponse,
): NextResponse | null {
  if (!isFallbackBookingHost(hostname)) return null;

  const requestHost = getRequestHost(request.headers) || hostname;
  const policy = resolvePublicHotelUrls({
    requestHost,
    requestProtocol: request.nextUrl.protocol === "http:" ? "http" : "https",
    slug: hostResolution.hotel?.slug || slug,
    locale: firstLocaleSegment(request.nextUrl.pathname) || "en",
    supportedLocales: hostResolution.hotel?.supportedLocales,
    customDomainUrl: hostResolution.customDomainUrl,
  });
  const publicRequestUrl = new URL(request.nextUrl.toString());
  publicRequestUrl.host = requestHost;
  const redirectUrl = getCanonicalHostRedirectUrl(policy, publicRequestUrl);
  return redirectUrl ? NextResponse.redirect(redirectUrl, 308) : null;
}

function firstLocaleSegment(pathname: string): string | null {
  const segment = pathname.split("/").filter(Boolean)[0];
  return routing.locales.includes(segment as (typeof routing.locales)[number]) ? segment : null;
}

// Next reads these at build time, so they must be plain strings.
export const config = {
  matcher: [
    // Pages: every address without a dot.
    "/((?!api|trpc|_next|_vercel|.*\\..*).*)",
    // VAY-2672: files scanners look for, hundreds a minute, answered with the plain 404 before any
    // render. Both skip Next's own files, `/.well-known` and the real API addresses. Hidden files
    // and folders (`/.env`, `/app/.git/config`):
    "/((?!_next|_vercel|\\.well-known(?:/|$)|api/(?:booking-web|hotels|health)(?:/|$))(?:.*/)?\\..*)",
    // and kinds of file Booking never serves: scripts, settings, data and backups, keys and logs.
    // Real files (public/, robots.txt, sitemap.xml) must stay out; middleware.test.ts checks them.
    "/((?!_next|_vercel|\\.well-known(?:/|$)|api/(?:booking-web|hotels|health)(?:/|$)).*\\.(?:php|php5|phtml|asp|aspx|axd|jsp|cgi|pl|py|rb|sh|env|yml|yaml|ini|conf|cfg|config|properties|toml|json|inc|settings|tfstate|tfvars|sql|sqlite|db|dump|bak|backup|old|orig|save|swp|tmp|zip|tar|gz|tgz|bz2|7z|rar|pem|key|crt|pfx|p12|log))",
    // VAY-2713: API addresses Booking doesn't serve (`/api/v1/users`, `/api/graphql`, `/trpc/…`),
    // which the pages' matcher skips, so each one rendered Next's full 404 page. Booking serves only
    // app/api/health and next.config.js's rewrites to the API; middleware.test.ts keeps them out.
    "/(trpc.*|api(?!/(?:booking-web|hotels|health)(?:/|$)).*)",
  ],
};
