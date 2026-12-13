import { titledMetadata } from "@/lib/server/pageTitle";
import BookPageClient from "./BookPageClient";

/**
 * VAY-664: The booking checkout page must never be indexed.
 * Enforced at the framework level here so it applies regardless of
 * whether the client component renders a meta tag.
 */
export const generateMetadata = titledMetadata("checkout.pageTitle", {
  robots: { index: false, follow: false },
});

export default function BookPage() {
  return <BookPageClient />;
}
