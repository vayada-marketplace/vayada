import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, cache: <T extends (...args: never[]) => unknown>(fn: T) => fn };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "booking.alpenrose.example" }),
}));

// The page's providers load the hotel's fonts and data: not what's tested here.
vi.mock("./providers", () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock("@/i18n/IntlProviderClient", () => ({
  default: ({ children }: { children: unknown }) => children,
}));

import LocaleLayout from "./layout";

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

// VAY-2672 / VAY-2164: a dotted address (a scanner's /.env) skips the middleware, so its first
// part arrives here as the language. The plain 404 answers it before any host or hotel lookup;
// the hotel's own 404 page (./not-found.tsx) sits inside this layout and is never reached.
it.each([".env", ".git", "wp-login.php", "xx"])(
  "%s is a plain 404 without calling the Booking Web API",
  async (locale) => {
    await expect(
      LocaleLayout({ children: null, params: Promise.resolve({ locale }) }),
    ).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect(apiCalls).toEqual([]);
  },
);
