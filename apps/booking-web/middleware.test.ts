import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import middleware, { config } from "./middleware";
import { forgetPublicLookups } from "./lib/server/publicLookup";
import { bookingWebPublicApi } from "./services/api/bookingWebPublic";

vi.mock("next-intl/middleware", async () => {
  const { NextResponse } = await import("next/server");
  return { default: () => () => NextResponse.next() };
});
vi.mock("./services/api/bookingWebPublic", () => ({
  bookingWebPublicApi: { resolveHost: vi.fn(), agencyPageStays: vi.fn() },
}));

beforeEach(() => forgetPublicLookups());

describe("Booking Web cookies before the privacy choice", () => {
  beforeEach(() => vi.resetAllMocks());

  // VAY-2223: nothing read the old hotel-slug and 30-day ref cookies; none is set any more.
  it("sets no cookie on a hotel page, with or without a referral code", async () => {
    const host = "hotel-alpenrose.next-booking.vayada.com";
    vi.mocked(bookingWebPublicApi.resolveHost).mockResolvedValue({
      slug: "hotel-alpenrose",
      canonicalUrl: `https://${host}/en`,
      bookingBaseUrl: `https://${host}`,
      customDomainUrl: null,
      shouldRedirect: false,
      redirectUrl: null,
      redirectStatus: null,
      hotel: {
        slug: "hotel-alpenrose",
        name: "Hotel Alpenrose",
        defaultLocale: "en",
        supportedLocales: ["en"],
      },
    });
    for (const path of ["/", "/?ref=FRIEND&checkIn=2026-11-12", "/en/book?ref=FRIEND"]) {
      const response = await middleware(
        new NextRequest(`https://${host}${path}`, { headers: { host } }),
      );
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("Booking Web retired booking pages", () => {
  beforeEach(() => vi.resetAllMocks());

  const host = "hotel-alpenrose.next-booking.vayada.com";

  async function visit(path: string, headers: Record<string, string> = { host }) {
    return middleware(new NextRequest(`https://${host}${path}`, { headers }));
  }

  it("permanently redirects the retired pages to the hotel page, keeping only the stay", async () => {
    const response = await visit(
      "/en/rooms?checkIn=2026-11-12&checkOut=2026-11-14&adults=2&children=1&promoCode=SUMMER20&ref=FRIEND&room=alpine&rateType=flexible",
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      `https://${host}/?checkIn=2026-11-12&checkOut=2026-11-14&adults=2&children=1&promoCode=SUMMER20`,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(bookingWebPublicApi.resolveHost).not.toHaveBeenCalled();
  });

  it("keeps a non-default locale and accepts unprefixed and trailing-slash paths", async () => {
    expect((await visit("/de/payment")).headers.get("location")).toBe(`https://${host}/de`);
    expect((await visit("/addons/")).headers.get("location")).toBe(`https://${host}/`);
    expect((await visit("/payment?checkIn=")).headers.get("location")).toBe(`https://${host}/`);
  });

  it("redirects on the browser-facing host when the proxy reports an internal origin", async () => {
    const response = await middleware(
      new NextRequest("http://10.0.4.12:3000/fr/addons?checkIn=2026-11-12", {
        headers: { host: "10.0.4.12:3000", "x-forwarded-host": host, "x-forwarded-proto": "http" },
      }),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(`https://${host}/fr?checkIn=2026-11-12`);
  });

  it("never redirects to a forwarded host Booking does not serve", async () => {
    const response = await middleware(
      new NextRequest(`https://${host}/rooms?checkIn=2026-11-12`, {
        headers: { host, "x-forwarded-host": "attacker.example" },
      }),
    );
    expect(response.status).not.toBe(308);
    expect(response.headers.get("location")).toBeNull();
    expect(bookingWebPublicApi.resolveHost).toHaveBeenCalledWith("attacker.example", {
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
  });

  it("redirects on a hotel's resolved custom domain", async () => {
    vi.mocked(bookingWebPublicApi.resolveHost).mockResolvedValue({
      slug: "hotel-alpenrose",
      canonicalUrl: "https://book.alpenrose.example/en",
      bookingBaseUrl: "https://book.alpenrose.example",
      customDomainUrl: "https://book.alpenrose.example",
      shouldRedirect: false,
      redirectUrl: null,
      redirectStatus: null,
      hotel: {
        slug: "hotel-alpenrose",
        name: "Hotel Alpenrose",
        defaultLocale: "en",
        supportedLocales: ["en"],
      },
    });
    const response = await middleware(
      new NextRequest("https://book.alpenrose.example/payment", {
        headers: { host: "book.alpenrose.example" },
      }),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://book.alpenrose.example/");
  });

  it("leaves other pages and unknown locales alone", async () => {
    for (const path of ["/en/book", "/en/roomsx", "/xx/rooms", "/en/rooms/alpine", "/"]) {
      const response = await visit(path);
      expect(response.status, path).not.toBe(308);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });
});

describe("Booking Web former hotel addresses (VAY-2295)", () => {
  beforeEach(() => vi.resetAllMocks());

  function resolvesTo(slug: string) {
    vi.mocked(bookingWebPublicApi.resolveHost).mockResolvedValue({
      slug,
      canonicalUrl: `https://${slug}.next-booking.vayada.com/en`,
      bookingBaseUrl: `https://${slug}.next-booking.vayada.com`,
      customDomainUrl: null,
      shouldRedirect: false,
      redirectUrl: null,
      redirectStatus: null,
      hotel: { slug, name: "Hotel Alpenrose", defaultLocale: "en", supportedLocales: ["en", "de"] },
    });
  }

  it("permanently redirects a former address to the hotel's current one, keeping path and query", async () => {
    resolvesTo("alpenrose-lodge");
    const response = await middleware(
      new NextRequest(
        "https://hotel-alpenrose.next-booking.vayada.com/de/book?checkIn=2026-11-12",
        {
          headers: { host: "hotel-alpenrose.next-booking.vayada.com" },
        },
      ),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://alpenrose-lodge.next-booking.vayada.com/de/book?checkIn=2026-11-12",
    );
  });

  // VAY-2738: the API's "none" for a bare name must not become the hotel's answer.
  it("keeps redirecting after someone asked for the hotel's name as a host", async () => {
    vi.mocked(bookingWebPublicApi.resolveHost).mockResolvedValue(null);
    const ask = (host: string) =>
      middleware(new NextRequest(`https://${host}/de/book`, { headers: { host } }));
    await ask("hotel-alpenrose");
    resolvesTo("alpenrose-lodge");
    expect((await ask("hotel-alpenrose.next-booking.vayada.com")).status).toBe(308);
  });

  it("serves the current address in place", async () => {
    resolvesTo("alpenrose-lodge");
    const response = await middleware(
      new NextRequest("https://alpenrose-lodge.next-booking.vayada.com/de/book", {
        headers: { host: "alpenrose-lodge.next-booking.vayada.com" },
      }),
    );
    expect(response.status).not.toBe(308);
    expect(response.headers.get("location")).toBeNull();
  });
});

// VAY-2462: a stay's pages (its page, checkout and bookings) are only on an agency's address, for
// the stays its live page shows; a page load anywhere else answers 404.
describe("Booking Web stay pages on an agency's address", () => {
  beforeEach(() => vi.resetAllMocks());

  const agency = "the-travel-ubud.next-booking.vayada.com";
  const hotel = "hotel-alpenrose.next-booking.vayada.com";
  const load = (host: string, path: string, headers: Record<string, string> = {}) =>
    middleware(new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } }));

  it("serves the stays the agency's live page shows, and answers 404 for others", async () => {
    vi.mocked(bookingWebPublicApi.agencyPageStays).mockResolvedValue([
      "escape-ubud",
      "mertha-ubud",
    ]);
    for (const path of [
      "/stays/escape-ubud?checkIn=2026-12-01",
      "/de/stays/mertha-ubud/book?offer=x",
      "/stays/escape-ubud/booking/VAY-ABC123",
    ])
      expect((await load(agency, path)).status, path).not.toBe(404);
    expect(bookingWebPublicApi.agencyPageStays).toHaveBeenCalledWith(
      "the-travel-ubud",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const response = await load(agency, "/stays/other-hotel/book?offer=x");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    const html = await response.text();
    expect(html).toContain("This booking page isn&#39;t online right now");
    expect(html).toContain('<meta name="robots" content="noindex">');
    // In the address's language.
    expect(await (await load(agency, "/de/stays/other-hotel")).text()).toContain(
      "Diese Buchungsseite ist gerade nicht online",
    );
  });

  it("answers 404 for stay pages on a hotel's address", async () => {
    vi.mocked(bookingWebPublicApi.agencyPageStays).mockResolvedValue(null);
    expect((await load(hotel, "/stays/escape-ubud")).status).toBe(404);
    expect(bookingWebPublicApi.agencyPageStays).toHaveBeenCalledWith(
      "hotel-alpenrose",
      expect.anything(),
    );
  });

  it("leaves it to the page when the agency page can't be read, and for the app's own navigation", async () => {
    vi.mocked(bookingWebPublicApi.agencyPageStays).mockRejectedValue(new Error("unreachable"));
    expect((await load(agency, "/stays/other-hotel")).status).not.toBe(404);
    vi.mocked(bookingWebPublicApi.agencyPageStays).mockClear();
    const navigations: Record<string, string>[] = [
      { rsc: "1" },
      { "next-router-prefetch": "1", rsc: "1" },
    ];
    for (const headers of navigations)
      expect((await load(agency, "/stays/other-hotel", headers)).status).not.toBe(404);
    expect(bookingWebPublicApi.agencyPageStays).not.toHaveBeenCalled();
  });

  it("asks nothing for other pages or on a development host", async () => {
    for (const path of ["/", "/de", "/book?offer=x", "/booking/VAY-ABC123"])
      expect((await load(agency, path)).status, path).not.toBe(404);
    // Not a stay's page either; no page has this address, so it's the plain 404 (VAY-2164).
    expect((await load(agency, "/staying")).status).toBe(404);
    await middleware(
      new NextRequest("http://localhost:3002/stays/other-hotel", {
        headers: { host: "localhost:3002" },
      }),
    );
    expect(bookingWebPublicApi.agencyPageStays).not.toHaveBeenCalled();
  });
});

// VAY-2164 / VAY-2672: scanners probe hotel domains with `/wp-admin`, `/admin` and the like,
// hundreds a minute. They get the plain 404 before any host lookup or layout; an unknown page
// after a real language gets the hotel's own 404 page.
describe("Booking Web addresses that aren't pages", () => {
  beforeEach(() => vi.resetAllMocks());
  const host = "hotel-alpenrose.next-booking.vayada.com";
  const visit = (path: string) =>
    middleware(new NextRequest(`https://${host}${path}`, { headers: { host } }));

  it.each([
    "/wp-admin",
    "/wp-admin/setup-config",
    "/admin",
    "/phpmyadmin",
    "/xmlrpc",
    "/cgi-bin/luci",
    "/nope",
  ])("%s is the plain 404, with no host lookup", async (path) => {
    const response = await visit(path);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("This page could not be found.");
    expect(bookingWebPublicApi.resolveHost).not.toHaveBeenCalled();
    expect(bookingWebPublicApi.agencyPageStays).not.toHaveBeenCalled();
  });

  it("sends an unknown English page to the hotel's 404 with its language, without a redirect", async () => {
    const response = await visit("/en/nope");
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-request-x-next-intl-locale")).toBe("en");
    expect(bookingWebPublicApi.resolveHost).not.toHaveBeenCalled();
  });

  it("leaves real pages and other languages' unknown pages to the page routing", async () => {
    vi.mocked(bookingWebPublicApi.resolveHost).mockResolvedValue(null as never);
    for (const path of ["/book", "/de/gibt-es-nicht", "/my-booking/typo"]) {
      const response = await visit(path);
      expect(response.status).not.toBe(404);
    }
  });

  // VAY-2677: sent to an address no page has, so Next answers it with the hotel's 404.
  it("answers a confirmation link without its booking as a missing page", async () => {
    vi.mocked(bookingWebPublicApi.resolveHost).mockResolvedValue(null as never);
    for (const [path, locale] of [
      ["/confirmation", "en"],
      ["/de/confirmation?token=x", "de"],
    ]) {
      const response = await visit(path!);
      expect(new URL(response.headers.get("x-middleware-rewrite")!).pathname).toBe(
        `/${locale}/confirmation/without-booking`,
      );
      expect(response.headers.get("x-middleware-request-x-next-intl-locale")).toBe(locale);
    }
    const booked = await visit("/confirmation?booking=VAY-1&token=x");
    expect(booked.headers.get("x-middleware-rewrite")).toBeNull();
  });
});

// VAY-2672: addresses with a dot reach the middleware only when they're files scanners look for.
describe("Booking Web files scanners look for", () => {
  beforeEach(() => vi.resetAllMocks());
  const host = "hotel-alpenrose.next-booking.vayada.com";
  const reachesMiddleware = (address: string) =>
    unstable_doesMiddlewareMatch({ config, url: `https://${host}${address}` });

  // Names from the bursts of 6-13 December 2026, and files inside hidden folders.
  it.each([
    "/.env",
    "/.env.production",
    "/.git/config",
    "/.DS_Store",
    "/.bash_history",
    "/.composer-auth.json",
    "/.aws/credentials",
    "/app/.git/config",
    "/backend/.env.production",
    "/api/.env",
    "/api.php",
    "/apikeys.json",
    "/%2F.env",
    "/wp-login.php",
    "/wp-content/plugins/x/info.php",
    "/de/index.php",
    "/book/config.yml",
    "/docker-compose.yml",
    "/config.yaml",
    "/credentials.json",
    "/config.toml",
    "/web.config",
    "/config.php.bak",
    "/terraform.tfstate",
    "/database.sql",
    "/backup.zip",
    "/backup.tar.gz",
    "/server.key",
    "/private.pem",
    "/error.log",
  ])("%s is the plain 404, with no host lookup", async (address) => {
    expect(reachesMiddleware(address)).toBe(true);
    const response = await middleware(
      new NextRequest(`https://${host}${address}`, { headers: { host } }),
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("This page could not be found.");
    expect(bookingWebPublicApi.resolveHost).not.toHaveBeenCalled();
  });

  it("never touches a real file, Next's own files or /.well-known", () => {
    const publicFiles = readdirSync(path.join(__dirname, "public"), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.join("/", path.relative(path.join(__dirname, "public"), entry.parentPath), entry.name),
      );
    expect(publicFiles).toContain("/vayada-logo.png");
    for (const address of [
      ...publicFiles,
      "/robots.txt",
      "/sitemap.xml",
      "/favicon.ico",
      "/apple-touch-icon.png",
      "/.well-known",
      "/.well-known/security.txt",
      "/.well-known/assetlinks.json",
      "/_next/static/chunks/main.js",
      "/_next/static/chunks/data.json",
      "/_next/image",
      "/api/health",
      "/api/booking-web/hosts/booking.hotel.pl",
      "/api/hotels/x.json",
    ])
      expect(reachesMiddleware(address), address).toBe(false);
  });

  it("still runs for every page", () => {
    for (const address of ["/", "/de", "/book", "/de/booking/VAY-1", "/wp-admin"])
      expect(reachesMiddleware(address), address).toBe(true);
  });
});

// VAY-2713: the pages' matcher skips `api` and `trpc`, so these used to render Next's full 404.
describe("Booking Web API addresses it doesn't serve", () => {
  beforeEach(() => vi.resetAllMocks());
  const host = "hotel-alpenrose.next-booking.vayada.com";
  const reachesMiddleware = (address: string) =>
    unstable_doesMiddlewareMatch({ config, url: `https://${host}${address}` });

  it.each([
    "/api",
    "/api/",
    "/api/v1/users",
    "/api/graphql",
    "/api/auth/session",
    "/api/x.html",
    "/api/booking-webhooks",
    "/api/hotel",
    "/api/healthz",
    "/apidocs",
    "/trpc",
    "/trpc/user.list",
    "/trpc/booking-web/x",
  ])("%s is the plain 404, with no host lookup", async (address) => {
    expect(reachesMiddleware(address)).toBe(true);
    for (const method of ["GET", "POST"]) {
      const response = await middleware(
        new NextRequest(`https://${host}${address}`, { method, headers: { host } }),
      );
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("This page could not be found.");
    }
    expect(bookingWebPublicApi.resolveHost).not.toHaveBeenCalled();
  });

  // Every route handler under app/api and every rewrite of an API address to the API must keep
  // reaching Next. A new one that the matcher doesn't leave out fails here.
  it("never touches the API addresses Booking serves", async () => {
    const apiFolder = path.join(__dirname, "app", "api");
    const handlers = readdirSync(apiFolder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /^route\.(?:ts|tsx|js)$/.test(entry.name))
      .map((entry) =>
        path
          .join("/api", path.relative(apiFolder, entry.parentPath))
          .replace(/\[\[?\.\.\.[^\]]+\]\]?/g, "x/y")
          .replace(/\[[^\]]+\]/g, "x"),
      );
    expect(handlers).toEqual(["/api/health"]);

    const nextConfig = createRequire(import.meta.url)("./next.config.js") as {
      rewrites: () => Promise<{ source: string; destination: string }[]>;
    };
    const rewrites = (await nextConfig.rewrites()).filter((rule) =>
      /^\/(?:api|trpc)/.test(rule.source),
    );
    expect(rewrites.map((rule) => rule.source)).toEqual([
      "/api/booking-web/:path*",
      "/api/hotels/:path*",
    ]);
    const rewritten = rewrites.flatMap((rule) => {
      const base = rule.source.replace(/\/:path\*$/, "");
      return [base, `${base}/hosts/booking.hotel.pl`, `${base}/x/y.json`];
    });

    for (const address of [...handlers, ...rewritten])
      expect(reachesMiddleware(address), address).toBe(false);
  });
});
