import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, cache: <T extends (...args: never[]) => unknown>(fn: T) => fn };
});
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ host: "booking.alpenrose.example", "x-forwarded-proto": "https" }),
}));

import { fallbackHotelMetadata } from "@/lib/server/publicHotelMetadata";
import PublicHotelLayout, { generateMetadata } from "./layout";

// Every call the page's server code makes to the Booking Web API (next-api).
const apiCalls: string[] = [];

beforeEach(() => {
  apiCalls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      apiCalls.push(new URL(url).pathname);
      if (url.includes("/api/booking-web/hosts/")) {
        return Response.json({ slug: "hotel-alpenrose" });
      }
      return Response.json({
        hotel: {
          slug: "hotel-alpenrose",
          name: "Hotel Alpenrose",
          canonicalUrl: "https://booking.alpenrose.example/en",
          bookingBaseUrl: "https://booking.alpenrose.example",
          customDomainUrl: "https://booking.alpenrose.example",
          location: { country: "DE", city: "Berlin" },
          branding: { heroImage: "hero.webp" },
          images: [],
          policies: { checkInFrom: "15:00", checkOutUntil: "11:00" },
          supportedLocales: ["en", "de"],
        },
      });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

const params = (locale: string) => ({ params: Promise.resolve({ locale }) });

// VAY-2672: scanners probe hotel domains for files such as /.env. A dotted path the middleware
// doesn't answer arrives here with its first part as the page "language".
describe("public hotel layout: an address whose first part isn't a page language", () => {
  it.each([".env", ".git", "wp-login.php", "%2F.env", ".DS_Store", "xx"])(
    "%s answers 404 without calling the Booking Web API",
    async (locale) => {
      await expect(generateMetadata(params(locale))).resolves.toBe(fallbackHotelMetadata);
      await expect(PublicHotelLayout({ children: null, ...params(locale) })).rejects.toMatchObject({
        digest: "NEXT_HTTP_ERROR_FALLBACK;404",
      });
      expect(apiCalls).toEqual([]);
    },
  );

  it("still looks the hotel up for a real page language", async () => {
    const metadata = await generateMetadata(params("de"));
    const layout = await PublicHotelLayout({ children: null, ...params("de") });

    expect(metadata.title).toContain("Hotel Alpenrose");
    // The hotel's structured data (the layout's first child) still gets the hotel.
    expect(layout.props.children[0].props.hotel?.name).toBe("Hotel Alpenrose");
    const lookup = [
      "/api/booking-web/hosts/booking.alpenrose.example",
      "/api/booking-web/hotels/hotel-alpenrose",
    ];
    // The metadata and the layout share one read of each.
    expect(apiCalls).toEqual(lookup);
  });
});
