"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import HotelHeroImage from "@/components/booking/HotelHeroImage";
import { bookingImageSizes } from "@/components/booking/imageSizes";
import BookingFooter from "@/components/layout/BookingFooter";
import BookingNavigation from "@/components/layout/BookingNavigation";
import { useHotel, useStayPath } from "@/contexts/HotelContext";

/**
 * "We can't find this page" (VAY-2164, decision 291): My Booking's photo header, a short line and
 * the two things a guest most likely wants, the rooms and their booking. Under one of an agency's
 * stays (its address, `/stays/<stay>/…`) this sits above the stay's own hotel, so there is none:
 * the same card without the hotel's header and footer, back to the agency's page. Elsewhere on an
 * agency's address an unknown page is "not online" (HotelContext).
 */
export default function PageNotFound() {
  const { hotel } = useHotel();
  const t = useTranslations("notFound");
  const stayPath = useStayPath();
  const card = (
    <div className="bg-white rounded-2xl border border-gray-200 p-6 text-center">
      {!hotel && <h1 className="mb-2 text-lg font-bold text-gray-900">{t("title")}</h1>}
      <p className="text-sm text-gray-600 mb-6">{t("body")}</p>
      <div className="space-y-4">
        <Link
          href={stayPath("/")}
          className="block w-full py-3 bg-primary-600 text-white font-semibold rounded-full hover:bg-primary-700 transition-colors"
        >
          {t("seeRooms")}
        </Link>
        {hotel && (
          <Link
            href={stayPath("/my-booking")}
            className="block w-full py-3 border border-gray-300 text-gray-700 font-semibold rounded-full hover:bg-gray-50 transition-colors"
          >
            {t("findBooking")}
          </Link>
        )}
      </div>
    </div>
  );
  if (!hotel)
    return (
      <main className="min-h-screen bg-surface flex items-center justify-center px-4">
        <title>{t("title")}</title>
        <div className="w-full max-w-lg">{card}</div>
      </main>
    );
  return (
    <div className="min-h-screen bg-surface flex flex-col">
      <title>{`${t("title")} · ${hotel.name}`}</title>
      <div className="relative h-48 w-full">
        <HotelHeroImage src={hotel.heroImage} alt={hotel.name} sizes={bookingImageSizes.hero} />
        <div className="absolute inset-0 bg-gradient-to-b from-black/40 to-black/60" />
        <BookingNavigation />
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center">
          <h1 className="text-3xl md:text-4xl font-heading italic text-white">{t("title")}</h1>
        </div>
      </div>
      <main className="max-w-lg w-full mx-auto px-4 sm:px-6 lg:px-8 py-12 flex-1">{card}</main>
      <BookingFooter />
    </div>
  );
}
