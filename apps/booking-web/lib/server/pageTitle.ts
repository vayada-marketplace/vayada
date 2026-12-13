import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";

type PageParams = { params: Promise<{ locale: string }> };

/** A page's browser tab title in the page's language, beside its other metadata, and without the
 * root layout's English description. An address whose "language" isn't one gets no title: the
 * [locale] layout answers it 404 (VAY-2672). */
export function titledMetadata(
  key: "checkout.pageTitle" | "myBooking.title",
  rest: Metadata = {},
): (props: PageParams) => Promise<Metadata> {
  return async ({ params }) => {
    const { locale } = await params;
    if (!hasLocale(routing.locales, locale)) return rest;
    const t = await getTranslations({ locale });
    return { ...rest, title: t(key), description: null };
  };
}
