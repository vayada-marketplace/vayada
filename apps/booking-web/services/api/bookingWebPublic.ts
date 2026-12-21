import type { Hotel } from "@/lib/types";

import { bookingWebPublic, isApiNotFound, type ApiRequestInit } from "./client";
import { rememberReadyPhotoSizes } from "@/lib/readyPhotoSizes";

export type BookingWebPublicHotelResponse = {
  /** VAY-2666: the photos' ready sizes, by original-safe address (see lib/readyPhotoSizes). */
  photoVariants?: unknown;
  hotel: {
    propertyId: string;
    slug: string;
    name: string;
    canonicalUrl: string;
    bookingBaseUrl: string;
    customDomainUrl: string | null;
    timezone: string;
    defaultLocale: string;
    supportedLocales: string[];
    defaultCurrency: string;
    supportedCurrencies: string[];
    location: {
      country: string;
      city: string;
      region: string | null;
      latitude: number | null;
      longitude: number | null;
    };
    summary: string | null;
    branding?: {
      logoUrl?: string | null;
      showContactButton?: boolean;
      showLanguageSelector?: boolean;
      showCurrencySelector?: boolean;
      showGalleryButton?: boolean;
      displayCurrencies?: string[];
      displayDefaultCurrency?: string;
      heroImage: string | null;
      heroHeading: string | null;
      heroSubtext: string | null;
      primaryColor: string | null;
      fontPairing: string | null;
    };
    images: Array<{ url: string; alt: string | null }>;
    amenities: string[];
    publicContacts?: Array<{
      type:
        | "phone"
        | "email"
        | "whatsapp"
        | "website"
        | "instagram"
        | "facebook"
        | "tiktok"
        | "youtube"
        | "x";
      value: string;
    }>;
    policies: {
      checkInFrom: string | null;
      checkOutUntil: string | null;
      checkInUntil?: string | null;
      checkOutFrom?: string | null;
      cancellationSummary: string | null;
      termsUrl: string | null;
    };
    capabilities: {
      instantBook: boolean;
      onlinePayment: boolean;
      payAtProperty: boolean;
      promoCodes: boolean;
      bookingDeepLinks: boolean;
    };
    supportedQuoteParameters: {
      minRooms: number;
      maxRooms: number;
      minAdults: number;
      maxAdults: number;
      childrenSupported: boolean;
      adultAgeThreshold?: number;
      supportedCurrencies: string[];
      supportedLocales: string[];
    };
  };
};

export type BookingWebPublicHostResponse = {
  slug: string;
  canonicalUrl: string;
  bookingBaseUrl: string;
  customDomainUrl: string | null;
  shouldRedirect: boolean;
  redirectUrl: string | null;
  redirectStatus: 308 | null;
  hotel: {
    slug: string;
    name: string;
    defaultLocale: string;
    supportedLocales: string[];
  };
};

function serverBookingWebApiUrl(path: string): string {
  const apiOrigin =
    process.env.BOOKING_WEB_API_URL ||
    process.env.NEXT_PUBLIC_BOOKING_WEB_API_URL ||
    "https://api.localhost";
  return new URL(path, apiOrigin).toString();
}

export const bookingWebPublicApi = {
  /** VAY-2462: the stays (their addresses) a live agency page at this address shows, read on the
   * server; null when the API says no live agency page has this address (a hotel's address too).
   * Throws when it can't tell, a 404 from anything but the API itself included. */
  async agencyPageStays(slug: string, init?: ApiRequestInit): Promise<string[] | null> {
    const path = `/api/booking-web/agency-pages/${encodeURIComponent(slug)}`;
    let raw: unknown;
    try {
      raw = await bookingWebPublic.get<unknown>(serverBookingWebApiUrl(path), init);
    } catch (error) {
      if (isApiNotFound(error, "Agency page not found.")) return null;
      throw error;
    }
    const stays = (raw as { stays?: unknown } | null)?.stays;
    if (!Array.isArray(stays)) throw new Error("Unreadable agency page.");
    return stays.flatMap((stay) =>
      stay && typeof stay === "object" && typeof (stay as { slug?: unknown }).slug === "string"
        ? [(stay as { slug: string }).slug]
        : [],
    );
  },

  /** Null when the API says no hotel has this host; throws when it can't tell. */
  async resolveHost(
    host: string,
    init?: ApiRequestInit,
  ): Promise<BookingWebPublicHostResponse | null> {
    const path = `/api/booking-web/hosts/${encodeURIComponent(host)}`;
    try {
      const found = await bookingWebPublic.get<BookingWebPublicHostResponse>(
        typeof window === "undefined" ? serverBookingWebApiUrl(path) : path,
        init,
      );
      if (typeof found?.slug !== "string") throw new Error("Unreadable host answer.");
      return found;
    } catch (error) {
      if (isApiNotFound(error, "Booking Web host not found.")) return null;
      throw error;
    }
  },

  /** VAY-2739: the slug of an offline hotel by its own domain, for its guests' booking lookup. Null
   * when the API says there is none; throws when it can't tell (an older API has no such answer). */
  async resolveOfflineHost(host: string, init?: ApiRequestInit): Promise<string | null> {
    const path = `/api/booking-web/hosts/${encodeURIComponent(host)}/offline`;
    try {
      const found = await bookingWebPublic.get<{ slug?: unknown }>(
        typeof window === "undefined" ? serverBookingWebApiUrl(path) : path,
        init,
      );
      if (typeof found?.slug !== "string") throw new Error("Unreadable host answer.");
      return found.slug;
    } catch (error) {
      if (isApiNotFound(error, "Booking Web host not found.")) return null;
      throw error;
    }
  },

  async getHotel(
    slug: string,
    query: { locale?: string } = {},
  ): Promise<BookingWebPublicHotelResponse> {
    const params = new URLSearchParams();
    if (query.locale) params.set("locale", query.locale);
    const qs = params.toString();
    const response = await bookingWebPublic.get<BookingWebPublicHotelResponse>(
      `/api/booking-web/hotels/${encodeURIComponent(slug)}${qs ? `?${qs}` : ""}`,
    );
    // VAY-2666: the cover's and gallery's ready sizes, for ReadyImage.
    rememberReadyPhotoSizes(response?.photoVariants);
    return response;
  },
};

function publicMapPin(latitude: number | null, longitude: number | null) {
  return typeof latitude === "number" &&
    typeof longitude === "number" &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : undefined;
}

export function toLegacyHotel(data: BookingWebPublicHotelResponse): Hotel {
  const hotel = data.hotel;
  const images = hotel.images.map((image) => image.url).filter(Boolean);
  // A hotel can publish before it has photos (VAY-2247): no Vayada logo as a stand-in, the pages draw a placeholder.
  const heroImage = hotel.branding?.heroImage || images[0] || null;
  const contacts = publicContactValues(hotel.publicContacts);
  // Without the country: the API sends its code ("LK"), which the footer names in the page's language.
  const address = uniqueNonEmpty([hotel.location.city, hotel.location.region]).join(", ");

  return {
    id: hotel.propertyId,
    name: hotel.name,
    slug: hotel.slug,
    canonicalUrl: hotel.canonicalUrl,
    bookingBaseUrl: hotel.bookingBaseUrl,
    customDomainUrl: hotel.customDomainUrl,
    description: hotel.summary || "",
    location: [hotel.location.city, hotel.location.region].filter(Boolean).join(", "),
    country: hotel.location.country,
    starRating: 0,
    currency: hotel.defaultCurrency,
    // Display only: quotes and charges stay in the hotel currency.
    displayCurrencies: hotel.branding?.displayCurrencies ?? [hotel.defaultCurrency],
    // VAY-2390: the guest display currency the hotel picked; guests see it first, as ≈ amounts.
    displayDefaultCurrency: hotel.branding?.displayDefaultCurrency ?? null,
    heroImage,
    images,
    amenities: hotel.amenities,
    checkInTime: hotel.policies.checkInFrom || "",
    checkOutTime: hotel.policies.checkOutUntil || "",
    checkInUntil: hotel.policies.checkInUntil || undefined,
    checkOutFrom: hotel.policies.checkOutFrom || undefined,
    timezone: hotel.timezone,
    mapPin: publicMapPin(hotel.location.latitude, hotel.location.longitude),
    contact: {
      address,
      phone: contacts.phone || "",
      email: contacts.email || "",
      whatsapp: contacts.whatsapp || undefined,
      website: safePublicHttpUrl(contacts.website),
    },
    bookingFilters: [],
    customFilters: {},
    filterRooms: {},
    socialLinks: {
      instagram: safePublicHttpUrl(contacts.instagram),
      facebook: safePublicHttpUrl(contacts.facebook),
      tiktok: safePublicHttpUrl(contacts.tiktok),
      youtube: safePublicHttpUrl(contacts.youtube),
    },
    branding: hotel.branding
      ? {
          logoUrl: hotel.branding.logoUrl || undefined,
          heroImage: hotel.branding.heroImage || undefined,
          heroHeading: hotel.branding.heroHeading || undefined,
          heroSubtext: hotel.branding.heroSubtext || undefined,
          primaryColor: hotel.branding.primaryColor || undefined,
          fontPairing: hotel.branding.fontPairing || undefined,
        }
      : undefined,
    headerSettings: {
      showContactButton: hotel.branding?.showContactButton ?? true,
      showLanguageSelector: hotel.branding?.showLanguageSelector ?? true,
      showCurrencySelector: hotel.branding?.showCurrencySelector ?? true,
      showGalleryButton: hotel.branding?.showGalleryButton ?? true,
    },
    defaultLanguage: hotel.defaultLocale,
    supportedLanguages: hotel.supportedLocales,
    guestTypeSettings: {
      adultAgeThreshold: hotel.supportedQuoteParameters.adultAgeThreshold ?? 18,
      childrenEnabled: hotel.supportedQuoteParameters.childrenSupported,
    },
    instantBook: hotel.capabilities.instantBook,
    promoCodesEnabled: hotel.capabilities.promoCodes,
  };
}

function publicContactValues(
  contacts: BookingWebPublicHotelResponse["hotel"]["publicContacts"],
): Partial<
  Record<
    NonNullable<BookingWebPublicHotelResponse["hotel"]["publicContacts"]>[number]["type"],
    string
  >
> {
  const values: Partial<
    Record<
      NonNullable<BookingWebPublicHotelResponse["hotel"]["publicContacts"]>[number]["type"],
      string
    >
  > = {};
  for (const contact of contacts ?? []) {
    const value = contact.value.trim();
    if (value && !values[contact.type]) values[contact.type] = value;
  }
  return values;
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)),
    ),
  );
}

function safePublicHttpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}
