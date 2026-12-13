import { titledMetadata } from "@/lib/server/pageTitle";
import ConciergeOfferPage from "@/components/offer/ConciergeOfferPage";

/**
 * VAY-2543: a guest's personal offer from Concierge. The link's secret is in the address, so the
 * page is never indexed and never sends it on as a referrer.
 */
export const generateMetadata = titledMetadata("checkout.pageTitle", {
  referrer: "no-referrer",
  robots: { index: false, follow: false },
});

export default async function OfferPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ConciergeOfferPage token={token} />;
}
