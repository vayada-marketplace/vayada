import type { Page } from "@playwright/test";
import { mockBookingPublication } from "./bookingPublicationMocks";
import { mockSetupChecklistUnavailable } from "./setupChecklistMocks";
import { mockHotelAccountAgreements } from "./hotelAccountAgreementsMocks";
import { createAdaptiveHotelSetupStatusMock } from "./sharedHotelSetupMocks";
import { mockBookingModules } from "./featureHubModuleMocks";
import { mockSinglePropertyAccountBookingPage } from "./accountBookingPageMocks";
import { corsHeaders, fulfillCorsPreflight } from "./cors";

export const BOOKING_ADMIN_HOTEL_ID = "booking_hotel_alpenrose";
export const BOOKING_ADMIN_PROPERTY_ID = "f6853000-0000-4000-8000-000000000001";
export const BOOKING_ADMIN_ORGANIZATION_ID = "org_hotel_group";
export const BOOKING_ADMIN_HOTEL_SLUG = "hotel-alpenrose";
export const BOOKING_ADMIN_ROOMS_PATH = `/api/pms/properties/${BOOKING_ADMIN_HOTEL_ID}/rooms`;
export const BOOKING_ADMIN_ROOM_TYPES_PATH = `/api/pms/properties/${BOOKING_ADMIN_PROPERTY_ID}/room-types`;
export const BOOKING_ADMIN_ADDON_ITEMS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/addon-items`;
export const BOOKING_ADMIN_PROMO_CODES_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/promo-codes`;
export const BOOKING_ADMIN_PROPERTY_LINK_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/property-link`;
export const BOOKING_ADMIN_PROPERTY_PROFILE_PATH = `/api/hotel-setup/properties/${BOOKING_ADMIN_PROPERTY_ID}/profile`;
export const BOOKING_ADMIN_PUBLIC_PROPERTY_PROFILE_PATH = `/api/hotel-setup/properties/${BOOKING_ADMIN_PROPERTY_ID}/public-profile`;
export const BOOKING_ADMIN_PROPERTY_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/property`;
const BOOKING_ADMIN_BOOKING_ACCEPTANCE_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/booking-acceptance`;
export const BOOKING_ADMIN_SAME_DAY_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/same-day-booking`;
export const BOOKING_ADMIN_PUBLIC_BOOKABILITY_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/public-bookability`;
export const BOOKING_ADMIN_ADDON_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/addons`;
export const BOOKING_ADMIN_BENEFITS_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/benefits`;
export const BOOKING_ADMIN_GUEST_FORM_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/guest-form`;
export const BOOKING_ADMIN_LOCALIZATION_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/localization`;
export const BOOKING_ADMIN_LAST_MINUTE_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/last-minute`;
export const BOOKING_ADMIN_ROOM_FILTER_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/room-filters`;
export const BOOKING_ADMIN_DESIGN_SETTINGS_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/settings/design`;
export const BOOKING_ADMIN_CUSTOM_DOMAIN_PATH = `/api/booking/hotels/${BOOKING_ADMIN_HOTEL_ID}/custom-domain`;
export const BOOKING_ADMIN_FINANCE_PAYMENT_SETTINGS_PATH = `/api/finance/properties/${BOOKING_ADMIN_PROPERTY_ID}/payment-settings`;
export const BOOKING_ADMIN_FINANCE_PLAN_STATUS_PATH = `/api/finance/properties/${BOOKING_ADMIN_PROPERTY_ID}/plan-status`;
export const BOOKING_ADMIN_FINANCE_PAYMENT_WINDOWS_PATH = `/api/finance/properties/${BOOKING_ADMIN_PROPERTY_ID}/payment-windows`;

export interface BookingAdminPropertySettingsFixture {
  id: string;
  slug: string;
  property_name?: string;
  phone_number?: string;
  whatsapp_number?: string;
  instagram?: string;
  facebook?: string;
  tiktok?: string;
  youtube?: string;
  default_currency: string;
  time_zone?: string;
  default_language: string;
  supported_currencies: string[];
  supported_languages: string[];
  pay_at_hotel_methods: string[];
  special_requests_enabled: boolean;
  arrival_time_enabled: boolean;
  guest_count_enabled: boolean;
}

export interface BookingAdminAddonSettingsFixture {
  showAddonsStep: boolean;
  groupAddonsByCategory: boolean;
}

export interface BookingAdminAddonItemsFixture {
  addonItems: Array<{
    addonItemId: string;
    hotelId: string;
    propertyId: string;
    name: string;
    description: string;
    price: string;
    currency: string;
    category: string;
    imageUrl: string | null;
    duration: string | null;
    pricingModel: string;
    publicVisible: boolean;
    status: string;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }>;
}

export interface BookingAdminPromoCodesFixture {
  promoCodes: Array<{
    promoCodeId: string;
    hotelId: string;
    propertyId: string;
    code: string;
    discountType: string;
    discountValue: string;
    minBookingValue: string | null;
    applicableRoomIds: string[] | null;
    validFrom: string | null;
    validUntil: string | null;
    stayDateFrom: string | null;
    stayDateUntil: string | null;
    isActive: boolean;
    maxUses: number;
    currentUses: number;
    createdAt: string;
    updatedAt: string;
  }>;
}

export interface BookingAdminBenefitsSettingsFixture {
  benefits: string[];
}

export interface BookingAdminGuestFormSettingsFixture {
  specialRequestsEnabled: boolean;
  arrivalTimeEnabled: boolean;
  guestCountEnabled: boolean;
  adultAgeThreshold: number;
  childrenEnabled: boolean;
}

export interface BookingAdminLocalizationSettingsFixture {
  defaultCurrency: string;
  defaultLanguage: string;
  supportedCurrencies: string[];
  supportedLanguages: string[];
}

export interface BookingAdminRoomFilterSettingsFixture {
  bookingFilters: string[];
  customFilters: Record<string, string>;
  filterRooms: Record<string, string[]>;
}

export interface BookingAdminDesignSettingsFixture {
  headerLogo: string;
  headerLogoMediaObjectId: string | null;
  showContactButton: boolean;
  showLanguageSelector: boolean;
  showCurrencySelector: boolean;
  heroImage: string;
  heroHeading: string;
  heroSubtext: string;
  primaryColor: string;
  fontPairing: string;
}

export interface BookingAdminDesignSettingsRequest {
  method: string;
  hotelId: string;
  body: Partial<BookingAdminDesignSettingsFixture> | null;
}

/** The booking design revision guests' colour and font come from (VAY-2318). */
export interface BookingAdminBookingDesignFixture {
  contractVersion: "booking-design.v1";
  propertyId: string;
  revision: number;
  choices: { primaryColor: string; fontPairing: string };
  createdAt: string;
}

export interface BookingAdminBookingDesignRequest {
  method: string;
  body: { expectedRevision: number; primaryColor: string; fontPairing: string } | null;
}

export interface BookingAdminLastMinuteSettingsFixture {
  enabled: boolean;
  stackWithPromo: boolean;
  tiers: Array<{
    daysBeforeMin: number;
    daysBeforeMax: number | null;
    discountPercent: number;
  }>;
  updatedAt: string;
}

export interface BookingAdminCustomDomainFixture {
  hotelId: string;
  propertyId: string;
  configured: boolean;
  domain: string | null;
  status: "not_configured" | "pending" | "verified" | "failed";
  sslStatus: "not_configured" | "pending" | "active" | "failed";
  dnsRecords: Array<{
    type: "CNAME" | "TXT";
    name: string;
    host?: string;
    value: string;
    status: "pending" | "verified" | "failed";
  }>;
  verificationErrors: string[];
  verificationIssue: { code: string; foundTarget: string | null } | null;
  checkedAt: string | null;
  updatedAt: string | null;
}

export interface BookingAdminShellMocksOptions {
  propertySettings?: BookingAdminPropertySettingsFixture;
  customDomain?: BookingAdminCustomDomainFixture;
}

export interface BookingAdminBookingFlowMocksOptions {
  addonItems?: BookingAdminAddonItemsFixture;
  promoCodes?: BookingAdminPromoCodesFixture;
  addonSettings?: BookingAdminAddonSettingsFixture;
  benefitsSettings?: BookingAdminBenefitsSettingsFixture;
  guestFormSettings?: BookingAdminGuestFormSettingsFixture;
  localizationSettings?: BookingAdminLocalizationSettingsFixture;
  lastMinuteSettings?: BookingAdminLastMinuteSettingsFixture;
  roomFilterSettings?: BookingAdminRoomFilterSettingsFixture;
}

export const defaultBookingAdminPropertySettings: BookingAdminPropertySettingsFixture = {
  id: BOOKING_ADMIN_HOTEL_ID,
  slug: BOOKING_ADMIN_HOTEL_SLUG,
  // The API always sends both, "" when none is set.
  phone_number: "",
  whatsapp_number: "",
  default_currency: "EUR",
  time_zone: "Europe/Berlin",
  default_language: "en",
  supported_currencies: [],
  supported_languages: [],
  pay_at_hotel_methods: ["cash", "card"],
  special_requests_enabled: false,
  arrival_time_enabled: false,
  guest_count_enabled: false,
};

export const defaultBookingAdminPropertyProfile = {
  propertyId: BOOKING_ADMIN_PROPERTY_ID,
  profileRevision: 1,
  profile: {
    displayName: "Alpenrose",
    propertyType: "hotel",
    location: {
      streetAddress: "Alpenstrasse 12",
      postalCode: "80331",
      city: "Munich",
      countryCode: "DE",
      timezone: "Europe/Berlin",
      latitude: 48.1372,
      longitude: 11.5756,
      localityPublic: true,
      geoPublic: true,
      mapDisplayMode: "exact",
    },
    contacts: [
      {
        channelType: "email",
        value: "reservations@alpenrose.example",
        purpose: "guest",
        isPublic: false,
      },
    ],
  },
};

export const defaultBookingAdminPublicPropertyProfile = {
  propertyId: BOOKING_ADMIN_PROPERTY_ID,
  profileRevision: 1,
  publicProfile: {
    locale: "en",
    shortDescription: "An independent alpine escape made for memorable direct stays.",
    longDescription: null,
    media: [],
  },
};

const defaultAddonSettings: BookingAdminAddonSettingsFixture = {
  showAddonsStep: true,
  groupAddonsByCategory: true,
};

const defaultAddonItems: BookingAdminAddonItemsFixture = {
  addonItems: [
    {
      addonItemId: "addon_airport_transfer",
      hotelId: BOOKING_ADMIN_HOTEL_ID,
      propertyId: "property_alpenrose",
      name: "Airport transfer",
      description: "Private pickup from the airport.",
      price: "45.00",
      currency: "EUR",
      category: "transport",
      imageUrl: null,
      duration: "45 min",
      pricingModel: "per_stay",
      publicVisible: true,
      status: "active",
      sortOrder: 0,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    },
  ],
};

const defaultPromoCodes: BookingAdminPromoCodesFixture = {
  promoCodes: [
    {
      promoCodeId: "promo_summer20",
      hotelId: BOOKING_ADMIN_HOTEL_ID,
      propertyId: BOOKING_ADMIN_PROPERTY_ID,
      code: "SUMMER20",
      discountType: "percentage",
      discountValue: "20.00",
      minBookingValue: "500.00",
      applicableRoomIds: ["f6853000-0000-4000-8000-000000000010"],
      validFrom: "2026-07-01",
      validUntil: "2026-08-31",
      stayDateFrom: "2026-08-01",
      stayDateUntil: "2026-09-30",
      isActive: true,
      maxUses: 50,
      currentUses: 3,
      createdAt: "2026-06-01T10:00:00.000Z",
      updatedAt: "2026-06-01T10:00:00.000Z",
    },
  ],
};

const defaultBenefitsSettings: BookingAdminBenefitsSettingsFixture = {
  benefits: [],
};

const defaultGuestFormSettings: BookingAdminGuestFormSettingsFixture = {
  specialRequestsEnabled: true,
  arrivalTimeEnabled: false,
  guestCountEnabled: false,
  adultAgeThreshold: 18,
  childrenEnabled: true,
};

const defaultLocalizationSettings: BookingAdminLocalizationSettingsFixture = {
  defaultCurrency: "EUR",
  defaultLanguage: "en",
  supportedCurrencies: [],
  supportedLanguages: [],
};

const defaultRoomFilterSettings: BookingAdminRoomFilterSettingsFixture = {
  bookingFilters: [],
  customFilters: {},
  filterRooms: {},
};

export const defaultBookingAdminDesignSettings: BookingAdminDesignSettingsFixture = {
  headerLogo: "",
  headerLogoMediaObjectId: null,
  showContactButton: true,
  showLanguageSelector: true,
  showCurrencySelector: true,
  heroImage: "/hotel-hero.JPG",
  heroHeading: "Stay above the clouds",
  heroSubtext: "An independent alpine escape made for memorable direct stays.",
  primaryColor: "#2563EB",
  fontPairing: "modern-minimalist",
};

export const BOOKING_ADMIN_BOOKING_DESIGN_PATH = `/api/booking/properties/${BOOKING_ADMIN_PROPERTY_ID}/booking-design`;

export const defaultBookingAdminBookingDesign: BookingAdminBookingDesignFixture = {
  contractVersion: "booking-design.v1",
  propertyId: BOOKING_ADMIN_PROPERTY_ID,
  revision: 1,
  choices: { primaryColor: "#0077B6", fontPairing: "modern-minimalist" },
  createdAt: "2026-09-01T10:00:00.000Z",
};

const defaultLastMinuteSettings: BookingAdminLastMinuteSettingsFixture = {
  enabled: false,
  stackWithPromo: false,
  tiers: [],
  updatedAt: "2026-06-22T10:00:00.000Z",
};

export const defaultCustomDomain: BookingAdminCustomDomainFixture = {
  hotelId: BOOKING_ADMIN_HOTEL_ID,
  propertyId: BOOKING_ADMIN_PROPERTY_ID,
  configured: false,
  domain: null,
  status: "not_configured",
  sslStatus: "not_configured",
  dnsRecords: [],
  verificationErrors: [],
  verificationIssue: null,
  checkedAt: null,
  updatedAt: null,
};

export async function mockBookingAdminAuthenticatedSession(
  page: Page,
  hotelIds: string[] = [BOOKING_ADMIN_HOTEL_ID],
): Promise<void> {
  await page.addInitScript(
    ({ hotelId, token }) => {
      const oneHourFromNow = Date.now() + 60 * 60 * 1000;
      window.localStorage.setItem("access_token", token);
      window.localStorage.setItem("token_expires_at", String(oneHourFromNow));
      window.localStorage.setItem("isLoggedIn", "true");
      window.localStorage.setItem("userName", "Booking Owner");
      window.localStorage.setItem("userEmail", "owner@example.com");
      window.localStorage.setItem("userType", "hotel");
      window.localStorage.setItem("isSuperAdmin", "false");
      window.localStorage.setItem("selectedHotelId", hotelId);
      window.localStorage.setItem(
        "user",
        JSON.stringify({
          id: "user_1",
          email: "owner@example.com",
          name: "Booking Owner",
          type: "hotel",
        }),
      );
    },
    {
      hotelId: hotelIds[0] ?? BOOKING_ADMIN_HOTEL_ID,
      token: fakeBookingAdminJwt(hotelIds),
    },
  );
}

export async function mockBookingAdminShellRoutes(
  page: Page,
  options: BookingAdminShellMocksOptions = {},
): Promise<void> {
  const propertySettings = options.propertySettings ?? defaultBookingAdminPropertySettings;
  let bookingAcceptanceMode: "instant" | "request" = "instant";
  let sameDayEnabled = true;
  let sameDayCutoff: string | null = "18:00";
  // The dashboard's booking page card; specs override it with their own state.
  await mockBookingPublication(page, BOOKING_ADMIN_PROPERTY_ID);
  await mockSetupChecklistUnavailable(page);
  // VAY-2246: an account that accepted its terms and DPA at sign-up, so no banner.
  await mockHotelAccountAgreements(page);
  // Billing and Payments ask who is signed in (VAY-2401). The owner by default, as a context route,
  // so a spec's own page.route for a staff member wins.
  await page.context().route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "booking-admin-owner-membership",
        roleKey: "hotel_owner",
        // The dashboard's setup checklist is only asked for with the setup key (VAY-2614).
        permissions: [
          "booking.settings.manage",
          "finance.billing.manage",
          "hotel_catalog.setup.manage",
        ],
      },
    }),
  );
  // VAY-2547: the menu asks on every page whether Concierge is live. By default Concierge is
  // switched off for Vayada (404), so nothing of it shows; Concierge specs answer with page routes.
  await page.context().route(/\/api\/booking\/hotels\/[^/]+\/concierge\//, (route) => {
    const headers = {
      ...corsHeaders(route),
      "access-control-allow-headers":
        "authorization, content-type, x-vayada-csrf, x-vayada-omit-hotel-context",
    };
    return route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({ status: 404, headers, json: { error: "Not Found" } });
  });
  await page.route("**/api/pms/properties/*/module-activations", (route) =>
    route.fulfill({
      json: {
        hotelId: BOOKING_ADMIN_PROPERTY_ID,
        canManage: true,
        supportedModules: [],
        activeModules: [],
        activations: [],
      },
    }),
  );
  await mockBookingModules(page, BOOKING_ADMIN_PROPERTY_ID);
  // Settings asks whether the account has an agency booking page to set up (VAY-2457): one property, no card.
  await mockSinglePropertyAccountBookingPage(page);
  // Settings asks whether AI apps are open for the account (VAY-2514): not open, so no card.
  await page.route("**/api/ai/settings", (route) =>
    route.fulfill({ json: { connectionsEnabled: true, available: false } }),
  );
  await page.route(/\/api\/pms\/properties\/[^/]+\/navigation-modules$/, (route) =>
    route.fulfill({
      json: {
        hotelId: BOOKING_ADMIN_PROPERTY_ID,
        canManage: true,
        supportedModules: ["inbox", "reviews"],
        activeModules: ["inbox", "reviews"],
        activations: [],
      },
    }),
  );
  await page.route("**/admin/hotels", (route) =>
    route.fulfill({
      json: [
        {
          id: BOOKING_ADMIN_HOTEL_ID,
          name: "Alpenrose",
          slug: BOOKING_ADMIN_HOTEL_SLUG,
        },
      ],
    }),
  );
  await page.route("**/admin/superadmin/hotels", (route) => route.fulfill({ json: [] }));
  await page.route(`**${BOOKING_ADMIN_PROPERTY_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: propertySettings }),
  );
  await page.route(`**${BOOKING_ADMIN_BOOKING_ACCEPTANCE_PATH}*`, async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { acceptanceMode?: unknown };
      if (body.acceptanceMode === "instant" || body.acceptanceMode === "request") {
        bookingAcceptanceMode = body.acceptanceMode;
      }
    }
    await route.fulfill({
      json: {
        contractVersion: "booking-acceptance.v1",
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        acceptanceMode: bookingAcceptanceMode,
        instantBook: bookingAcceptanceMode === "instant",
      },
    });
  });
  await page.route(`**${BOOKING_ADMIN_SAME_DAY_PATH}*`, async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as {
        enabled: boolean;
        cutoffLocalTime: string | null;
      };
      sameDayEnabled = body.enabled;
      sameDayCutoff = body.cutoffLocalTime;
    }
    await route.fulfill({
      json: {
        contractVersion: "same-day-booking-policy.v1",
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        propertyTimeZone: "Europe/Vienna",
        enabled: sameDayEnabled,
        cutoffLocalTime: sameDayCutoff,
        revision: 2,
        updatedAt: "2026-09-01T10:00:00.000Z",
      },
    });
  });
  await page.route(`**${BOOKING_ADMIN_LOCALIZATION_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: defaultLocalizationSettings }),
  );
  await page.route("**/api/booking/hotels/*/settings/design", (route) =>
    route.fulfill({ json: defaultBookingAdminDesignSettings }),
  );
  await page.route(`**${BOOKING_ADMIN_BOOKING_DESIGN_PATH}`, (route) =>
    route.fulfill({ json: defaultBookingAdminBookingDesign }),
  );
  await page.route("**/api/hotel-setup/status**", (route) =>
    route.fulfill({
      json: createAdaptiveHotelSetupStatusMock({
        entryProduct: "booking",
        organizationId: "org_hotel_group",
        organizationDisplayName: "Alpenrose Hotel Group",
        selectedTracks: ["hotel_operations"],
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        publicId: "prop_alpenrose",
        propertyDisplayName: "Alpenrose",
        locationSummary: "Munich, DE",
        entryDecision: {
          propertyId: BOOKING_ADMIN_PROPERTY_ID,
          decision: "enter",
          destinationRouteKey: "booking.workspace",
          reasonCode: null,
        },
      }),
    }),
  );
  await page.route(`**${BOOKING_ADMIN_PROPERTY_LINK_PATH}*`, (route) =>
    route.fulfill({
      json: {
        hotelId: BOOKING_ADMIN_HOTEL_ID,
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        resourceLinks: {
          bookingHotel: true,
          pmsProperty: true,
          financeProperty: true,
        },
      },
    }),
  );
  await page.route(`**${BOOKING_ADMIN_FINANCE_PLAN_STATUS_PATH}*`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "finance-subscriptions.v1",
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        planStatus: {
          plan: "commission",
          status: "commission",
          currency: "EUR",
          activeRoomCount: 3,
          amountMinor: 4_000,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          nextBillingDate: null,
          cancelAtPeriodEnd: false,
          checkoutPending: false,
          customerPortalAvailable: false,
          activatedAt: null,
          updatedAt: "2026-08-11T12:00:00.000Z",
        },
      },
    }),
  );
  await page.route(
    `**/api/finance/properties/${BOOKING_ADMIN_PROPERTY_ID}/bank-transfer-destination`,
    (route) => route.fulfill({ json: { destination: null } }),
  );
  await page.route(`**${BOOKING_ADMIN_FINANCE_PAYMENT_SETTINGS_PATH}`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "finance-route-contracts.v1",
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        paymentSettings: {
          paymentsEnabled: false,
          paymentProvider: "vayada",
          acceptedMethods: ["pay_at_property", "cash"],
          defaultCurrency: "EUR",
          supportedCurrencies: ["EUR"],
          requiresManualReview: false,
          providerAccount: {
            providerAccountId: null,
            provider: null,
            status: "not_configured",
            onboardingStatus: "not_started",
            chargesEnabled: false,
            payoutsEnabled: false,
            capabilities: [],
          },
        },
      },
    }),
  );
  // VAY-2424: Payments reads why card isn't ready once Stripe is connected; ready by default.
  await page.route(
    `**/api/pms/properties/${BOOKING_ADMIN_PROPERTY_ID}/pricing-v2/card-readiness`,
    (route) =>
      route.fulfill({
        json: {
          card: { ready: true, reason: null, charge: "at_booking" },
          deposits: { ready: false },
        },
      }),
  );
  // VAY-2348: no booking windows per way to pay saved yet.
  await page.route(`**${BOOKING_ADMIN_FINANCE_PAYMENT_WINDOWS_PATH}`, (route) =>
    route.fulfill({
      json: { propertyId: BOOKING_ADMIN_PROPERTY_ID, paymentDeadlineHours: 48, windows: {} },
    }),
  );
  await page.route(`**${BOOKING_ADMIN_PROPERTY_PROFILE_PATH}*`, (route) =>
    route.fulfill({ json: defaultBookingAdminPropertyProfile }),
  );
  await page.route(`**${BOOKING_ADMIN_PUBLIC_PROPERTY_PROFILE_PATH}*`, (route) =>
    route.fulfill({ json: defaultBookingAdminPublicPropertyProfile }),
  );
  await page.route(`**${BOOKING_ADMIN_PUBLIC_BOOKABILITY_PATH}*`, (route) =>
    route.fulfill({
      json: {
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        canonicalSlug: BOOKING_ADMIN_HOTEL_SLUG,
        canonicalUrl: `https://${BOOKING_ADMIN_HOTEL_SLUG}.booking.localhost/en`,
        bookingBaseUrl: `https://${BOOKING_ADMIN_HOTEL_SLUG}.booking.localhost`,
        profileStatus: "public",
        freshnessStatus: "fresh",
        missingReadiness: [],
      },
    }),
  );
  await page.route(`**${BOOKING_ADMIN_ROOMS_PATH}*`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "pms-operations.v1",
        propertyId: BOOKING_ADMIN_HOTEL_ID,
        items: [],
        sourceFreshness: {},
      },
    }),
  );
  await page.route(`**${BOOKING_ADMIN_CUSTOM_DOMAIN_PATH}*`, (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 204 })
      : route.fulfill({ json: options.customDomain ?? defaultCustomDomain }),
  );
  await page.route("**/api/booking/properties/*/dashboard/stats**", (route) =>
    route.fulfill({
      json: {
        metrics: {
          current: {
            totalRevenue: { amountDecimal: "0.00", currency: "EUR" },
            bookingCount: 0,
            avgNightlyRate: { amountDecimal: "0.00", currency: "EUR" },
            pageViewCount: 0,
          },
          previous: {
            totalRevenue: { amountDecimal: "0.00", currency: "EUR" },
            bookingCount: 0,
            avgNightlyRate: { amountDecimal: "0.00", currency: "EUR" },
            pageViewCount: 0,
          },
          nextArrivalDate: null,
          liveSinceDate: null,
        },
      },
    }),
  );
  // The in-app assistant (VAY-2519) is switched off, as in production: its routes are not there (404), so
  // the header shows no "Ask AI". A context route, so a spec's own page.route wins.
  await page.context().route(/\/api\/ai\/assistant\//, (route) =>
    route.request().method() === "OPTIONS"
      ? fulfillCorsPreflight(route)
      : route.fulfill({
          status: 404,
          json: { statusCode: 404, code: "not_found", message: "Not found" },
        }),
  );
  // The header's notifications bell (VAY-2349): nothing yet. Specs that need a feed route their own.
  await page.route(
    /\/api\/booking\/properties\/[^/]+\/notifications(\/(read|read-all|unread|done))?(\?[^/]*)?$/,
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              generatedAt: new Date().toISOString(),
              timeZone: "Europe/Berlin",
              items: [],
              syncAlert: null,
              unread: { all: 0, bookings: 0, needsAction: 0, updates: 0 },
              badge: "none",
            },
          })
        : route.fulfill({ status: 204 }),
  );
  // The Details window (VAY-2594): nothing yet.
  await page.route("**/api/booking/properties/*/dashboard/details**", (route) =>
    route.fulfill({
      json: {
        details: {
          pageViewsCountedFrom: null,
          roomTypes: [],
          leadTimes: [],
          canceledBookingCount: 0,
          topBookings: [],
          recentBookings: [],
        },
        bookingsHidden: false,
        canOpenInPms: false,
      },
    }),
  );
  // Page view tracking (VAY-2594): counted, so no amber banner.
  await page.route("**/api/booking/properties/*/dashboard/tracking**", (route) =>
    route.fulfill({
      json: {
        tracking: {
          propertyId: "property-1",
          bookingPageBookingCount: 0,
          pageViewCount: 0,
          trackingMissing: false,
        },
      },
    }),
  );
  // Guest insights (VAY-2594): no guests yet.
  await page.route("**/api/booking/properties/*/dashboard/guests**", (route) =>
    route.fulfill({
      json: {
        guestInsights: {
          guestCount: 0,
          nationalities: [],
          ages: [],
          ageKnownCount: 0,
          stays: [],
          averageNights: null,
          averageLeadDays: null,
        },
      },
    }),
  );
  // Bookings by channel (VAY-2594): nothing yet.
  await page.route("**/api/booking/properties/*/dashboard/channels**", (route) =>
    route.fulfill({ json: { channelMix: { channels: [], directSources: [] } } }),
  );
  await page.route("**/api/booking/properties/*/dashboard/sparklines**", (route) =>
    route.fulfill({ json: { sparklines: { points: [] } } }),
  );
  // The revenue chart (VAY-2594): a day with nothing for every day asked for.
  await page.route("**/api/booking/properties/*/dashboard/revenue-days**", (route) => {
    const url = new URL(route.request().url());
    const days: string[] = [];
    const end = url.searchParams.get("windowEnd") ?? "";
    for (
      let day = new Date(`${url.searchParams.get("windowStart")}T00:00:00Z`);
      day.toISOString().slice(0, 10) <= end && days.length < 90;
      day.setUTCDate(day.getUTCDate() + 1)
    )
      days.push(day.toISOString().slice(0, 10));
    return route.fulfill({
      json: {
        revenueDays: {
          days: days.map((date) => ({
            date,
            revenue: { amountDecimal: "0.00", currency: "EUR" },
            bookingCount: 0,
            otherCurrencyBookingCount: 0,
          })),
        },
      },
    });
  });
  await page.route("**/api/booking/properties/*/dashboard/page-views**", (route) =>
    route.fulfill({
      json: {
        pageViews: {
          timeZone: "Europe/Berlin",
          windowStart: "2026-08-07",
          windowEnd: "2026-08-13",
          previousWindowStart: "2026-07-31",
          previousWindowEnd: "2026-08-06",
          buckets: Array.from({ length: 7 }, (_, index) => ({
            date: `2026-08-${String(index + 7).padStart(2, "0")}`,
            count: 0,
          })),
          previousBuckets: [],
          total: 0,
          previousTotal: 0,
        },
      },
    }),
  );
  // An unanswered dashboard read logs an error, and Next's dev overlay badge then covers the
  // bottom of the sidebar. dashboard-funnel.spec registers its own funnel after these mocks.
  await page.route("**/api/booking/properties/*/dashboard/conversion-funnel**", (route) =>
    route.fulfill({
      json: {
        funnel: {
          steps: [
            "page_visit",
            "rate_selected",
            "details_completed",
            "complete_booking_clicked",
            "payment_authorized",
            "booking_completed",
          ].map((stage) => ({
            stage,
            count: 0,
            previousCount: 0,
            percentOfVisits: null,
            conversionPercent: null,
          })),
          paymentMethods: [],
          biggestDrop: null,
        },
      },
    }),
  );
}

export async function mockBookingAdminDesignSettings(
  page: Page,
  initial: BookingAdminDesignSettingsFixture = defaultBookingAdminDesignSettings,
  /** null: the hotel has no booking design yet (the API answers 404 "not configured"). */
  initialDesign: BookingAdminBookingDesignFixture | null = defaultBookingAdminBookingDesign,
): Promise<{
  requests: BookingAdminDesignSettingsRequest[];
  bookingDesignRequests: BookingAdminBookingDesignRequest[];
}> {
  const settings = { ...initial };
  const requests: BookingAdminDesignSettingsRequest[] = [];
  let design = initialDesign;
  const bookingDesignRequests: BookingAdminBookingDesignRequest[] = [];

  await page.route(`**${BOOKING_ADMIN_BOOKING_DESIGN_PATH}`, (route) => {
    const request = route.request();
    if (request.method() !== "PUT") {
      bookingDesignRequests.push({ method: request.method(), body: null });
      return design
        ? route.fulfill({ json: design })
        : route.fulfill({ status: 404, json: { code: "booking_design_not_configured" } });
    }
    const body = request.postDataJSON() as NonNullable<BookingAdminBookingDesignRequest["body"]>;
    bookingDesignRequests.push({ method: "PUT", body });
    const currentRevision = design?.revision ?? 0;
    if (body.expectedRevision !== currentRevision) {
      return route.fulfill({
        status: 409,
        json: { code: "design_revision_conflict", currentRevision },
      });
    }
    design = {
      ...defaultBookingAdminBookingDesign,
      revision: currentRevision + 1,
      choices: { primaryColor: body.primaryColor, fontPairing: body.fontPairing },
      createdAt: "2026-10-23T10:00:00.000Z",
    };
    return route.fulfill({
      status: currentRevision === 0 ? 201 : 200,
      json: { outcome: currentRevision === 0 ? "created" : "updated", design },
    });
  });

  await page.route("**/api/booking/hotels/*/settings/design", (route) => {
    const request = route.request();
    const hotelId = decodeURIComponent(
      new URL(request.url()).pathname.match(/\/hotels\/([^/]+)\/settings\/design$/)?.[1] ?? "",
    );
    const body =
      request.method() === "PATCH"
        ? (request.postDataJSON() as Partial<BookingAdminDesignSettingsFixture>)
        : null;
    requests.push({ method: request.method(), hotelId, body });

    if (body) Object.assign(settings, body);
    return route.fulfill({ json: settings });
  });

  return { requests, bookingDesignRequests };
}

function fakeBookingAdminJwt(hotelIds: string[] = [BOOKING_ADMIN_HOTEL_ID]): string {
  return `header.${Buffer.from(
    JSON.stringify({
      org: BOOKING_ADMIN_ORGANIZATION_ID,
      resources: { "booking:booking_hotel": hotelIds },
    }),
  ).toString("base64url")}.signature`;
}

export async function mockBookingAdminBookingFlow(
  page: Page,
  options: BookingAdminBookingFlowMocksOptions = {},
): Promise<void> {
  await mockBookingAdminAuthenticatedSession(page);
  await mockBookingAdminShellRoutes(page);
  await page.route(`**${BOOKING_ADMIN_ADDON_ITEMS_PATH}**`, (route) =>
    route.fulfill({
      json: {
        propertyCurrency: "EUR",
        propertyPlan: { plan: "fixed", limits: { maxAddons: 9 } },
        ...(options.addonItems ?? defaultAddonItems),
      },
    }),
  );
  await page.route(`**${BOOKING_ADMIN_PROMO_CODES_PATH}**`, (route) =>
    route.fulfill({ json: options.promoCodes ?? defaultPromoCodes }),
  );
  await page.route(`**${BOOKING_ADMIN_ROOM_TYPES_PATH}**`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "pms-operations.v1",
        propertyId: BOOKING_ADMIN_PROPERTY_ID,
        items: [
          {
            roomTypeId: "f6853000-0000-4000-8000-000000000010",
            name: "Sea View Suite",
          },
          {
            roomTypeId: "f6853000-0000-4000-8000-000000000011",
            name: "Pool Villa",
          },
        ],
      },
    }),
  );
  await page.route(`**${BOOKING_ADMIN_ADDON_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: options.addonSettings ?? defaultAddonSettings }),
  );
  await page.route(`**${BOOKING_ADMIN_BENEFITS_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: options.benefitsSettings ?? defaultBenefitsSettings }),
  );
  await page.route(`**${BOOKING_ADMIN_GUEST_FORM_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: options.guestFormSettings ?? defaultGuestFormSettings }),
  );
  await page.route(`**${BOOKING_ADMIN_LOCALIZATION_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: options.localizationSettings ?? defaultLocalizationSettings }),
  );
  await page.route(`**${BOOKING_ADMIN_LAST_MINUTE_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: options.lastMinuteSettings ?? defaultLastMinuteSettings }),
  );
  await page.route(`**${BOOKING_ADMIN_ROOM_FILTER_SETTINGS_PATH}*`, (route) =>
    route.fulfill({ json: options.roomFilterSettings ?? defaultRoomFilterSettings }),
  );
}
