import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, cache: <T extends (...args: never[]) => unknown>(fn: T) => fn };
});
const HOST = "hotel-alpenrose.next-booking.vayada.com";
let host = HOST;
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host, "x-forwarded-proto": "https" }),
}));

import { generateMetadata } from "@/app/[locale]/(public)/layout";
import sitemap from "@/app/sitemap";
import { fallbackHotelMetadata, offlineHotelMetadata } from "./publicHotelMetadata";
import { forgetPublicLookups, publicLookup } from "./publicLookup";
import { resolveSlugFromHost } from "./resolveSlug";

type Answer = () => Response | Promise<Response>;
const notFound = (message: string) => () =>
  Response.json({ statusCode: 404, error: "Not Found", message }, { status: 404 });
const noHotel = notFound("Booking Web hotel profile not found.");
const noAgency = notFound("Agency page not found.");
const noHost = notFound("Booking Web host not found.");
const liveHotel = () =>
  Response.json({
    hotel: {
      slug: "hotel-alpenrose",
      name: "Hotel Alpenrose",
      canonicalUrl: `https://${HOST}/en`,
      bookingBaseUrl: `https://${HOST}`,
      customDomainUrl: null,
      location: { country: "DE", city: "Berlin" },
      images: [{ url: "https://images.example/1.webp" }],
      policies: { checkInFrom: null, checkOutUntil: null },
      supportedLocales: ["en"],
    },
  });
const liveAgency = () =>
  Response.json({
    version: "agency-page.v1",
    slug: "hotel-alpenrose",
    name: "Alpen Stays",
    page: { title: "Alpen Stays" },
    header: {},
    stays: [],
  });

// What is not the API's own "there is none": a gateway's 404, an API without the route, other
// not-found words, failures, and an API that is down or doesn't answer in time.
const cantTell: [string, Answer][] = [
  ["a gateway's 404 page", () => new Response("<html>404</html>", { status: 404 })],
  ["a 404 without words", () => Response.json({}, { status: 404 })],
  ["a 404 with null", () => Response.json(null, { status: 404 })],
  ["a missing route", notFound("Route GET:/api/booking-web/hotels/hotel-alpenrose not found")],
  [
    "500",
    () => Response.json({ message: "Booking Web hotel profile not found." }, { status: 500 }),
  ],
  ["502", () => new Response("Bad gateway", { status: 502 })],
  ["503", () => new Response("", { status: 503 })],
  ["429", () => Response.json({}, { status: 429 })],
  ["an unreadable 200", () => new Response("<html>", { status: 200 })],
  ["a 200 that says something else", () => Response.json({ status: "maintenance" })],
  ["a refused connection", () => Promise.reject(new TypeError("fetch failed"))],
  ["a timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
];

let hotel: Answer, agency: Answer, hostAnswer: Answer, offlineHost: Answer;
let calls = 0;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  forgetPublicLookups();
  calls = 0;
  host = HOST;
  [hotel, agency, hostAnswer, offlineHost] = [liveHotel, noAgency, noHost, noHost];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls += 1;
      if (url.endsWith("/offline")) return offlineHost();
      if (url.includes("/hosts/")) return hostAnswer();
      return url.includes("/agency-pages/") ? agency() : hotel();
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = () => generateMetadata({ params: Promise.resolve({ locale: "en" }) });
const later = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

describe("a hotel's page for search engines and link previews", () => {
  it("goes away within a minute of the hotel going offline, and comes back", async () => {
    expect((await page()).title).toBe("Hotel Alpenrose");
    expect((await sitemap()).map((entry) => entry.url)).toEqual([`https://${HOST}/en`]);

    hotel = noHotel;
    later(59);
    expect((await page()).title).toBe("Hotel Alpenrose");
    later(1);
    expect(await page()).toBe(offlineHotelMetadata);
    expect((await page()).robots).toEqual({ index: false, follow: false });
    expect(await sitemap()).toEqual([]);

    hotel = liveHotel;
    later(60);
    expect((await page()).title).toBe("Hotel Alpenrose");
    expect((await page()).robots).toBeUndefined();
    expect(await sitemap()).toHaveLength(1);
  });

  it.each(cantTell)("stays up through %s, however long it lasts", async (_name, answer) => {
    await page();
    hotel = agency = answer;
    for (let i = 0; i < 20; i++) {
      later(120);
      expect((await page()).title).toBe("Hotel Alpenrose");
      expect(await sitemap()).toHaveLength(1);
    }
    // Back: the API's word counts again at the next try.
    hotel = noHotel;
    agency = noAgency;
    later(30);
    expect(await page()).toBe(offlineHotelMetadata);
  });

  it.each(cantTell)("is never hidden from search engines because of %s", async (_name, answer) => {
    hotel = answer;
    expect(await page()).toBe(fallbackHotelMetadata);
    expect((await page()).robots).toBeUndefined();
    // The sitemap answers an error then, not an empty list.
    await expect(sitemap()).rejects.toThrow();
    // Nor when only the agency page can't be read.
    forgetPublicLookups();
    hotel = noHotel;
    agency = answer;
    expect((await page()).robots).toBeUndefined();
  });

  it("an agency's page goes away the same way", async () => {
    hotel = noHotel;
    agency = liveAgency;
    expect((await page()).title).toBe("Alpen Stays");
    agency = () => new Response("", { status: 503 });
    later(60);
    expect((await page()).title).toBe("Alpen Stays");
    agency = noAgency;
    later(30);
    expect(await page()).toBe(offlineHotelMetadata);
  });
});

describe("a custom domain", () => {
  beforeEach(() => {
    host = "book.alpenrose.example";
    hostAnswer = () => Response.json({ slug: "hotel-alpenrose" });
  });

  it("no longer leads to the hotel within a minute of its removal", async () => {
    expect(await resolveSlugFromHost(host)).toBe("hotel-alpenrose");
    hostAnswer = noHost;
    later(60);
    expect(await resolveSlugFromHost(host)).toBeNull();
    // Search engines are told so on the domain itself.
    expect(await page()).toBe(offlineHotelMetadata);
    expect(await sitemap()).toEqual([]);
  });

  it.each(cantTell)("never says so because of %s", async (_name, answer) => {
    hostAnswer = answer;
    expect(await page()).toBe(fallbackHotelMetadata);
    await expect(sitemap()).rejects.toThrow();
  });

  it.each(cantTell)("keeps leading to it through %s", async (_name, answer) => {
    await resolveSlugFromHost(host);
    hostAnswer = answer;
    later(600);
    expect(await resolveSlugFromHost(host)).toBe("hotel-alpenrose");
  });
});

describe("an offline hotel's own domain (VAY-2739)", () => {
  beforeEach(() => {
    host = "book.alpenrose.example";
    offlineHost = () => Response.json({ slug: "hotel-alpenrose" });
    hotel = noHotel;
  });

  it("still leads to the hotel for its guests, hidden from search engines", async () => {
    expect(await resolveSlugFromHost(host)).toBe("hotel-alpenrose");
    expect(await page()).toBe(offlineHotelMetadata);
    expect(await sitemap()).toEqual([]);
  });

  it("follows the hotel back online, and stops when the domain is removed", async () => {
    await resolveSlugFromHost(host);
    hostAnswer = () => Response.json({ slug: "hotel-alpenrose" });
    offlineHost = noHost;
    hotel = liveHotel;
    later(60);
    expect(await resolveSlugFromHost(host)).toBe("hotel-alpenrose");
    expect((await page()).title).toBe("Hotel Alpenrose");
    hostAnswer = noHost;
    later(60);
    expect(await resolveSlugFromHost(host)).toBeNull();
  });

  // An API without this answer yet ("a missing route") changes nothing: as before VAY-2739.
  it.each(cantTell)("is as an unknown domain because of %s", async (_name, answer) => {
    offlineHost = answer;
    expect(await resolveSlugFromHost(host)).toBeNull();
    expect(await page()).toBe(offlineHotelMetadata);
  });

  it("is asked for only after the API said no live hotel has the domain", async () => {
    hostAnswer = () => new Response("", { status: 503 });
    expect(await resolveSlugFromHost(host)).toBeNull();
    expect(calls).toBe(1);
  });
});

describe("the copies", () => {
  it("ask the API once a minute, once for everyone waiting, and rarely while it fails", async () => {
    await Promise.all([page(), page(), page()]);
    expect(calls).toBe(1);
    later(60);
    hotel = () => new Response("", { status: 503 });
    await Promise.all([page(), page()]);
    expect(calls).toBe(2);
    later(29);
    await page();
    expect(calls).toBe(2);
    later(1);
    await page();
    expect(calls).toBe(3);
  });

  it("make nobody wait long for a slow API, and take its answer when it comes", async () => {
    await publicLookup("k", async () => "old");
    later(60);
    let answer!: (value: string) => void;
    const slow = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    const first = publicLookup("k", slow);
    // Everyone else gets the old copy at once.
    expect(await publicLookup("k", slow)).toBe("old");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await first).toBe("old");
    expect(slow).toHaveBeenCalledOnce();
    answer("new");
    await vi.advanceTimersByTimeAsync(0);
    expect(await publicLookup("k", slow)).toBe("new");
    expect(slow).toHaveBeenCalledOnce();
  });

  it("are shared by separately bundled parts of the server", async () => {
    await publicLookup("k", async () => "copy");
    vi.resetModules();
    const other = await import("./publicLookup");
    expect(other.publicLookup).not.toBe(publicLookup);
    expect(await other.publicLookup("k", async () => "read again")).toBe("copy");
  });

  it("made-up addresses can't push out a live hotel's", async () => {
    await publicLookup("live", async () => "copy");
    for (let i = 0; i < 1_500; i++) await publicLookup(`made-up-${i}`, async () => null);
    const read = vi.fn(async () => "read again");
    expect(await publicLookup("live", read)).toBe("copy");
    expect(read).not.toHaveBeenCalled();
  });
});

// Only these exact words take a page down, so the API must keep saying them.
it("the API still says there is none in the words this app listens for", () => {
  const api = readFileSync(
    path.join(__dirname, "../../../api/src/routes/bookingWebPublic.ts"),
    "utf8",
  );
  for (const words of [
    "Booking Web hotel profile not found.",
    "Booking Web host not found.",
    "Agency page not found.",
  ])
    expect(api).toContain(`createHttpError(404, "${words}")`);
});
