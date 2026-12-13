import { titledMetadata } from "@/lib/server/pageTitle";
import { notFound } from "next/navigation";

import BookingConfirmationPageClient from "../booking/[reference]/BookingConfirmationPageClient";

export const generateMetadata = titledMetadata("myBooking.title", {
  referrer: "no-referrer",
  robots: {
    index: false,
    follow: false,
  },
});

export default async function PaymentConfirmationPage({
  searchParams,
}: {
  searchParams: Promise<{ booking?: string; email?: string; token?: string }>;
}) {
  const { booking, email, token } = await searchParams;
  if (!booking) notFound();
  return (
    <BookingConfirmationPageClient reference={booking} emailParam={email} tokenParam={token} />
  );
}
