import { routing } from "../i18n/routing";

/**
 * The first part of every page's address on a booking page (app/[locale] and its (public) group),
 * after the language when there is one. English, the default, has no language part. "" is the
 * home page; rooms, addons and payment are retired pages the middleware redirects. A test keeps
 * this list the same as the app's folders.
 */
export const PAGE_ROOTS: ReadonlySet<string> = new Set([
  "",
  "book",
  "booking",
  "confirmation",
  "my-booking",
  "offer",
  "stays",
  "rooms",
  "addons",
  "payment",
]);

const isLanguage = (part: string) => (routing.locales as readonly string[]).includes(part);

/**
 * What an address is, from its first parts only, before any lookup (VAY-2164, VAY-2672):
 * - "page": a page language or one of PAGE_ROOTS, so possibly a page (Next answers the rest);
 * - "unknown-in-language": an explicit page language with an unknown page after it
 *   (`/en/nope`, `/de/xyz`): the hotel's own 404;
 * - "junk": neither, such as scanners' `/wp-admin`, `/admin`, `/xmlrpc`, `/cgi-bin/…`: the plain
 *   404 straight from the middleware, with no host lookup and no layout. Hundreds a minute come in
 *   bursts, and each layout render costs the one small booking pages task real CPU.
 */
export function pageAddressKind(pathname: string): "page" | "unknown-in-language" | "junk" {
  const [first = "", second = ""] = pathname.split("/").filter(Boolean);
  if (isLanguage(first)) return PAGE_ROOTS.has(second) ? "page" : "unknown-in-language";
  return PAGE_ROOTS.has(first) ? "page" : "junk";
}

/** `/confirmation`, a stay's `/stays/<stay>/confirmation` too, without `?booking=` (VAY-2677). */
export function isConfirmationWithoutBooking(url: {
  pathname: string;
  searchParams: URLSearchParams;
}): boolean {
  const parts = url.pathname.split("/").filter(Boolean);
  if (isLanguage(parts[0] ?? "")) parts.shift();
  const page = parts[0] === "stays" ? parts.slice(2) : parts;
  return page.length === 1 && page[0] === "confirmation" && !url.searchParams.get("booking");
}

/** Next's own 404 words, the same bytes for every request: no lookup, no render. */
export function plainNotFoundPage(): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>404: This page could not be found.</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif">
<h1 style="margin:0;font-size:24px;font-weight:500">404</h1>
<p style="margin:0 0 0 20px;padding-left:20px;border-left:1px solid #ccc">This page could not be found.</p>
</body>
</html>
`,
    {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      },
    },
  );
}
