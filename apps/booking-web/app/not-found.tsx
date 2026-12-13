import { hasLocale } from "next-intl";
import { getMessages } from "next-intl/server";
import { headers } from "next/headers";

import PageNotFound from "@/components/PageNotFound";
import IntlProviderClient from "@/i18n/IntlProviderClient";
import { routing } from "@/i18n/routing";
import { getRequestHost } from "@/lib/requestHost";
import { resolveSlugFromHost } from "@/lib/server/resolveSlug";
import Providers from "./[locale]/providers";

/**
 * The answer to an address no page has (status 404). VAY-2164 (decision 291): an unknown page in a
 * page language (`/en/nope`, `/de/xyz`, `/my-booking/typo`) gets the hotel's own "We can't find
 * this page". The language comes from the page middleware. The hotel loads in the browser, as on
 * every page; here only the address's hotel is looked up (cached), never fetched.
 *
 * Scanners' addresses never get here with a language (VAY-2672): the middleware answers one that
 * isn't a page language or a page (`/wp-admin`, `/.env`, `/wp-login.php`) with the plain 404 itself
 * (see lib/pageAddress.ts). Any other dotted one (`/favicon.ico`, `/info.txt`) skips the middleware,
 * reaches the [locale] layout with its first part as the "language" and comes here without one: the
 * plain 404, with nothing looked up.
 *
 * A page that has nothing to show (a confirmation without its booking) has the same look from
 * ./[locale]/not-found.tsx.
 */
export default async function NotFound() {
  const headersList = await headers();
  const locale = headersList.get("x-next-intl-locale");
  if (!locale || !hasLocale(routing.locales, locale)) return <PlainNotFound />;
  const slug = await resolveSlugFromHost(getRequestHost(headersList));
  if (slug === null) return <PlainNotFound lang={locale} />;
  const messages = await getMessages({ locale });
  return (
    <html lang={locale}>
      <body className="font-body">
        <IntlProviderClient locale={locale} messages={messages}>
          <Providers locale={locale} slug={slug}>
            <PageNotFound />
          </Providers>
        </IntlProviderClient>
      </body>
    </html>
  );
}

/** Next's own 404 words, for an address that isn't a booking page's. */
function PlainNotFound({ lang = "en" }: { lang?: string }) {
  return (
    <html lang={lang}>
      <body>
        <title>404: This page could not be found.</title>
        <main
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "system-ui, sans-serif",
          }}
        >
          <h1 style={{ fontSize: 24, fontWeight: 500, margin: 0 }}>404</h1>
          <p style={{ margin: "0 0 0 20px", paddingLeft: 20, borderLeft: "1px solid #ccc" }}>
            This page could not be found.
          </p>
        </main>
      </body>
    </html>
  );
}
