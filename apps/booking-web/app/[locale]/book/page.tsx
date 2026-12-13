import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import BookPageClient from "./BookPageClient";

/**
 * VAY-664: The booking checkout page must never be indexed.
 * Enforced at the framework level here so it applies regardless of
 * whether the client component renders a meta tag.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const robots = { index: false, follow: false };
  if (!hasLocale(routing.locales, locale)) return { robots };
  // VAY-2676: the tab's title in the page's language.
  const t = await getTranslations({ locale, namespace: "checkout" });
  return { title: t("pageTitle"), description: t("pageDescription"), robots };
}

export default function BookPage() {
  return <BookPageClient />;
}
