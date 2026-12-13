import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next-intl/server", () => ({ getMessages: async () => ({}) }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, cache: <T extends (...args: never[]) => unknown>(fn: T) => fn };
});
// The page's providers load the hotel's fonts and data: not what's tested here.
vi.mock("./[locale]/providers", () => ({ default: () => null }));
vi.mock("@/i18n/IntlProviderClient", () => ({ default: () => null }));
vi.mock("@/components/PageNotFound", () => ({ default: () => null }));

import NotFound from "./not-found";

const apiCalls: string[] = [];
beforeEach(() => {
  apiCalls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      apiCalls.push(String(input instanceof Request ? input.url : input));
      return Response.json({ slug: "hotel-alpenrose" });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const html = async () => renderToStaticMarkup(await NotFound());

// VAY-2672: a dotted address (a scanner's /.env) skips the page middleware, so it has no page
// language: the plain 404, with no lookup at all.
it("keeps a scanner's address on the plain 404, without any lookup", async () => {
  request.headers = new Headers({ host: "booking.alpenrose.example" });
  expect(await html()).toContain("This page could not be found.");
  expect(apiCalls).toEqual([]);
});

// VAY-2164: an address no page has, in a page language, gets the hotel's own page.
it("gives a page-language address the hotel's 404, looking up only the address", async () => {
  request.headers = new Headers({
    host: "booking.alpenrose.example",
    "x-next-intl-locale": "de",
  });
  const page = await html();
  expect(page).toContain('<html lang="de">');
  expect(page).not.toContain("This page could not be found.");
  expect(apiCalls.map((url) => new URL(url).pathname)).toEqual([
    "/api/booking-web/hosts/booking.alpenrose.example",
  ]);
});
